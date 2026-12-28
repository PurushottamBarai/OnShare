import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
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
