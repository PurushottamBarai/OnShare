import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { APP_CONFIG } from '../../apps/web/src/config.js';
import { PeerManager } from '../../apps/web/src/webrtc/PeerManager.js';

function createChannel() {
  return {
    readyState: 'open',
    send: vi.fn(),
    close: vi.fn(),
  };
}

function createPeer({ connectionState = 'failed' } = {}) {
  return {
    connectionState,
    remoteDescription: { type: 'offer', sdp: 'remote' },
    signalingState: 'stable',
    restartIce: vi.fn(),
    createOffer: vi.fn().mockResolvedValue({ type: 'offer', sdp: 'restarted' }),
    setLocalDescription: vi.fn().mockResolvedValue(),
    close: vi.fn(),
  };
}

function createSignalingClient() {
  return { sendSignal: vi.fn() };
}

describe('PeerManager resilience', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const deadline = APP_CONFIG.webrtc.negotiationTimeoutMs;

  function installPeer(pc) {
    pc.createDataChannel = vi.fn(label => ({ ...createChannel(), readyState: 'connecting', label }));
    vi.stubGlobal('RTCPeerConnection', vi.fn(() => pc));
  }

  it('times out a connected peer still missing its manifest and clears retries', async () => {
    const pc = createPeer({ connectionState: 'connected' });
    installPeer(pc);
    const onStateChange = vi.fn();
    const pm = new PeerManager({ role: 'receiver', onStateChange });
    await pm.init();
    pc.onconnectionstatechange();
    pc.ondatachannel({ channel: { ...createChannel(), label: 'control' } });
    await vi.advanceTimersByTimeAsync(deadline - 1);
    expect(onStateChange).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(onStateChange).toHaveBeenCalledWith('FAILED', expect.stringMatching(/timed out/));
    expect(vi.getTimerCount()).toBe(0);
    pm.close();
  });

  it.each(['files', 'text'])('waits for the correct %s channel and never times out user acceptance', async mode => {
    const pc = createPeer({ connectionState: 'connected' });
    installPeer(pc);
    const onManifest = vi.fn();
    const pm = new PeerManager({ role: 'receiver', onManifest });
    await pm.init();
    const control = { ...createChannel(), label: 'control' };
    pc.ondatachannel({ channel: control });
    pc.ondatachannel({ channel: { ...createChannel(), label: mode === 'text' ? 'data' : 'text' } });
    const manifest = { type: 'manifest', mode, transferId: 'current' };
    control.onmessage({ data: JSON.stringify(manifest) });
    const required = { ...createChannel(), label: mode === 'text' ? 'text' : 'data', readyState: 'connecting' };
    pc.ondatachannel({ channel: required });
    expect(onManifest).not.toHaveBeenCalled();
    expect(control.send).not.toHaveBeenCalledWith(expect.stringContaining('manifest_ack'));
    required.readyState = 'open';
    required.onopen();
    expect(onManifest).toHaveBeenCalledOnce();
    expect(control.send).toHaveBeenCalledWith(expect.stringContaining('manifest_ack'));
    await vi.advanceTimersByTimeAsync(deadline * 2);
    expect(pm.state).toBe('WAITING_ACCEPT');
    expect(pm.acceptTransfer()).toBe(true);
    pm.close();
  });

  it('cleans up before the control channel opens and ignores a late offer', async () => {
    const pc = createPeer({ connectionState: 'connecting' });
    installPeer(pc);
    let finish;
    pc.createOffer.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    const signalingClient = createSignalingClient();
    const onStateChange = vi.fn();
    const pm = new PeerManager({ role: 'sender', signalingClient, onStateChange });
    const pending = pm.init({ transferId: 'pending' });
    pm.pendingCandidates.push({});
    pm.declineTransfer();
    finish({ type: 'offer', sdp: 'late' });
    await pending;
    await vi.advanceTimersByTimeAsync(deadline * 2);
    expect(pc.close).toHaveBeenCalledOnce();
    expect(pm.pendingCandidates).toHaveLength(0);
    expect(pc.setLocalDescription).not.toHaveBeenCalled();
    expect(signalingClient.sendSignal).not.toHaveBeenCalled();
    expect(onStateChange).toHaveBeenCalledOnce();
    expect(onStateChange).toHaveBeenCalledWith('DECLINED', null);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('releases a cancelled peer immediately and bounds the wait for the final notice', async () => {
    const onStateChange = vi.fn();
    const pm = new PeerManager({ role: 'sender', onStateChange });
    const pc = pm.pc = createPeer();
    const control = pm.controlChannel = createChannel();
    pm.manifestToSend = { transferId: 'file' };
    pm.notifyTransferEnd('cancel');
    pm.close(true);
    expect(JSON.parse(control.send.mock.calls[0][0])).toEqual({ type: 'cancel', transferId: 'file' });
    expect(pm.pc).toBeNull();
    expect(pc.close).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2000);
    expect(pc.close).toHaveBeenCalledOnce();
    expect(onStateChange).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('distinguishes cancellation, decline and an actual failure for the current transfer', () => {
    const pm = new PeerManager({ role: 'sender', onStateChange: vi.fn() });
    const control = pm.controlChannel = createChannel();
    pm.setupControlChannel(control, { transferId: 'file' });
    const receive = (type, transferId, reason) => control.onmessage({ data: JSON.stringify({ type, transferId, reason }) });
    receive('cancel', 'old');
    receive('decline', 'old');
    expect(pm.state).toBe('WAITING_ACCEPT');
    receive('cancel', 'file', 'failed');
    expect(pm.state).toBe('FAILED');
    pm.close();
  });

  it('fails promptly when the initial offer is rejected', async () => {
    const pc = createPeer({ connectionState: 'connecting' });
    installPeer(pc);
    pc.createOffer.mockRejectedValue(new Error('offer failed'));
    const pm = new PeerManager({ role: 'sender', signalingClient: createSignalingClient() });
    await pm.init({ transferId: 'failed-offer' });
    expect(pm.state).toBe('FAILED');
    expect(vi.getTimerCount()).toBe(0);
    pm.close();
  });

  it('bounds recovery even when the ICE restart promise never resolves', async () => {
    const pm = new PeerManager({ role: 'sender', signalingClient: createSignalingClient() });
    const pc = createPeer();
    pc.createOffer.mockReturnValue(new Promise(() => {}));
    pm.pc = pc;
    pm.handleConnectionStateChange();
    await vi.advanceTimersByTimeAsync(deadline);
    expect(pc.restartIce).toHaveBeenCalledOnce();
    expect(pm.state).toBe('FAILED');
    expect(vi.getTimerCount()).toBe(0);
    pm.close();
  });

  it('requires acceptance of the latest file selection', () => {
    const pm = new PeerManager({ role: 'sender', peerId: 'receiver' });
    const channel = pm.controlChannel = createChannel();
    pm.setupControlChannel(channel, { transferId: 'old' });
    pm.sendManifest({ transferId: 'new' });
    const accept = transferId => channel.onmessage({ data: JSON.stringify({ type: 'accept', transferId }) });
    accept('old');
    expect(pm.state).toBe('WAITING_ACCEPT');
    accept('new');
    expect(pm.state).toBe('ACCEPTED');
    channel.onmessage({ data: JSON.stringify({ type: 'complete' }) });
    expect(pm.state).toBe('ACCEPTED');
    pm.close();
  });

  it('retries manifest delivery with exponential backoff and stops after acknowledgement', async () => {
    const signalingClient = createSignalingClient();
    const pm = new PeerManager({ peerId: 'recv-1', role: 'sender', signalingClient });
    const channel = createChannel();

    pm.controlChannel = channel;
    pm.setupControlChannel(channel, { files: [{ name: 'a.txt', size: 3 }], totalSize: 3 });

    expect(channel.send).toHaveBeenCalledTimes(1);
    expect(pm.state).toBe('WAITING_ACCEPT');

    await vi.advanceTimersByTimeAsync(799);
    expect(channel.send).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1);
    expect(channel.send).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(1599);
    expect(channel.send).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(1);
    expect(channel.send).toHaveBeenCalledTimes(3);

    channel.onmessage({ data: JSON.stringify({ type: 'manifest_ack' }) });
    await vi.advanceTimersByTimeAsync(30000);
    expect(channel.send).toHaveBeenCalledTimes(3);

    pm.close();
  });

  it('stops manifest resends once the retry budget is exhausted', async () => {
    const pm = new PeerManager({
      peerId: 'recv-2',
      role: 'sender',
      signalingClient: createSignalingClient(),
    });
    const channel = createChannel();

    pm.controlChannel = channel;
    pm.setupControlChannel(channel, { files: [{ name: 'a.txt', size: 3 }], totalSize: 3 });

    await vi.advanceTimersByTimeAsync(20000);

    // 1 initial send plus 5 backoff retries.
    expect(channel.send).toHaveBeenCalledTimes(6);
    expect(pm.manifestRetryTimer).toBeNull();

    pm.close();
  });

  it('waits out the disconnect grace period before restarting ICE', async () => {
    const signalingClient = createSignalingClient();
    const pm = new PeerManager({ peerId: 'recv-7', role: 'sender', signalingClient });
    const pc = createPeer({ connectionState: 'disconnected' });

    pm.pc = pc;
    pm.connectionPhase = 'connected';
    pm.handleConnectionStateChange();

    expect(pm.connectionPhase).toBe('unstable');

    await vi.advanceTimersByTimeAsync(4999);
    expect(signalingClient.sendSignal).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(pc.restartIce).toHaveBeenCalledTimes(1);
    expect(pc.createOffer).toHaveBeenCalledWith({ iceRestart: true });
    expect(pc.setLocalDescription).toHaveBeenCalled();
    expect(signalingClient.sendSignal).toHaveBeenCalledWith(
      'signal.offer',
      'recv-7',
      expect.objectContaining({ sdp: 'restarted' }),
    );

    pc.connectionState = 'connected';
    pm.handleConnectionStateChange();
    expect(pm.connectionPhase).toBe('connected');
    expect(pm.recoveryAttempts).toBe(0);
    expect(pm.recoveryTimer).toBeNull();

    pm.close();
  });

  it('fails after the ICE restart recovery budget is exhausted', async () => {
    const onStateChange = vi.fn();
    const pm = new PeerManager({
      peerId: 'recv-8',
      role: 'sender',
      signalingClient: createSignalingClient(),
      onStateChange,
    });
    const pc = createPeer({ connectionState: 'failed' });
    pc.createOffer.mockRejectedValue(new Error('no viable ICE candidate'));

    pm.pc = pc;
    pm.connectionPhase = 'connected';
    pm.handleConnectionStateChange();

    await vi.advanceTimersByTimeAsync(0);
    expect(pc.createOffer).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(4000);
    expect(pc.createOffer).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(8000);
    expect(pc.createOffer).toHaveBeenCalledTimes(3);

    await vi.advanceTimersByTimeAsync(8000);
    expect(pm.connectionPhase).toBe('failed');
    expect(pm.state).toBe('FAILED');
    expect(onStateChange).toHaveBeenCalledWith('FAILED', 'Connection could not be recovered');

    pm.close();
  });
});
