import { describe, it, expect, vi } from 'vitest';
import * as Y from 'yjs';
import { TextSession } from '../src/text/TextSession.js';

// Mock WebRTC DataChannel
class MockDataChannel {
  constructor(name) {
    this.name = name;
    this.readyState = 'open';
    this.binaryType = 'arraybuffer';
    this.peer = null;
    this.onmessage = null;
  }

  send(data) {
    if (this.peer && this.peer.onmessage) {
      setTimeout(() => {
        this.peer.onmessage({ data });
      }, 0);
    }
  }
}

function createChannelPair(name) {
  const c1 = new MockDataChannel(name);
  const c2 = new MockDataChannel(name);
  c1.peer = c2;
  c2.peer = c1;
  return [c1, c2];
}

describe('Live Text Sharing via Yjs (TRD Section 8 & PRD Section 7.5)', () => {
  it('discards edits that crossed a revoke and syncs the next permitted edit', async () => {
    const sender = new TextSession({ role: 'sender' });
    const receiver = new TextSession({ role: 'receiver' });
    const [out, input] = createChannelPair('text');
    const [control, remote] = createChannelPair('control');
    sender.setReceiverCanEdit(true);
    sender.replaceText('base');
    sender.addPeer('r', out, control, () => 128);
    receiver.addPeer('s', input, remote);
    await vi.waitFor(() => expect(receiver.canEdit).toBe(true));
    const held = [];
    const intercept = vi.spyOn(input, 'send').mockImplementation(msg => held.push(msg));
    receiver.replaceText('base-stale');
    out.bufferedAmount = 1000000;
    sender.setReceiverCanEdit(false);
    sender.setReceiverCanEdit(true);
    await vi.waitFor(() => expect(receiver.canEdit).toBe(false));
    intercept.mockRestore();
    for (const msg of held) sender.handleIncomingBinary('r', msg);
    expect(sender.getText()).toBe('base');
    out.bufferedAmount = 0;
    await vi.waitFor(() => expect(receiver.canEdit).toBe(true));
    expect(receiver.getText()).toBe('base');
    receiver.replaceText('base-new');
    await vi.waitFor(() => expect(sender.getText()).toBe('base-new'));
    sender.destroy();
    receiver.destroy();
  });

  it('synchronizes text from sender to receiver in real-time', async () => {
    let receiverText = '';
    const sender = new TextSession({ role: 'sender' });
    const receiver = new TextSession({
      role: 'receiver',
      onTextChange: (t) => { receiverText = t; },
    });

    const [senderTextCh, receiverTextCh] = createChannelPair('text');
    const [senderCtrlCh, receiverCtrlCh] = createChannelPair('control');

    sender.addPeer('recv-1', senderTextCh, senderCtrlCh);
    receiver.addPeer('sender', receiverTextCh, receiverCtrlCh);

    // Sender inserts text
    sender.replaceText('Hello from sender!');

    // Wait for async message delivery
    await new Promise(r => setTimeout(r, 20));

    expect(receiverText).toBe('Hello from sender!');
    expect(receiver.getText()).toBe('Hello from sender!');
  });

  it('allows receiver edits when permitted, and merges concurrently', async () => {
    let senderText = '';
    const sender = new TextSession({
      role: 'sender',
      onTextChange: (t) => { senderText = t; },
    });
    const receiver = new TextSession({ role: 'receiver' });

    const [senderTextCh, receiverTextCh] = createChannelPair('text');
    const [senderCtrlCh, receiverCtrlCh] = createChannelPair('control');

    sender.addPeer('recv-1', senderTextCh, senderCtrlCh);
    receiver.addPeer('sender', receiverTextCh, receiverCtrlCh);

    // Initial state
    sender.replaceText('Start');
    await new Promise(r => setTimeout(r, 20));

    // Receiver allowed to edit
    sender.setReceiverCanEdit(true);
    await new Promise(r => setTimeout(r, 20));
    receiver.insertText(5, ' and Finish');
    await new Promise(r => setTimeout(r, 20));

    expect(sender.getText()).toBe('Start and Finish');
    expect(senderText).toBe('Start and Finish');
  });

  it('enforces sender edit toggle at hub: rejects receiver updates when editing disabled', async () => {
    const sender = new TextSession({ role: 'sender' });
    const receiver = new TextSession({ role: 'receiver' });

    const [senderTextCh, receiverTextCh] = createChannelPair('text');
    const [senderCtrlCh, receiverCtrlCh] = createChannelPair('control');

    sender.addPeer('recv-1', senderTextCh, senderCtrlCh);
    receiver.addPeer('sender', receiverTextCh, receiverCtrlCh);

    sender.replaceText('Initial content');
    await new Promise(r => setTimeout(r, 20));

    // Sender turns editing off
    sender.setReceiverCanEdit(false);
    expect(sender.canEdit).toBe(true);

    // Malicious or desynced receiver tries to insert text
    receiver.canEdit = true;
    receiver.insertText(0, 'Hacked: ');
    await new Promise(r => setTimeout(r, 20));

    const snapshot = Y.encodeStateAsUpdate(receiver.ydoc);
    sender.handleIncomingBinary('recv-1', new Uint8Array([2, ...snapshot]));
    sender.handleControlMessage({ type: 'text.canEdit', canEdit: true });
    expect(sender.receiverCanEdit).toBe(false);
    // Hub rejected update
    expect(sender.getText()).toBe('Initial content');
  });

  it('emits a small edit for a change in the middle of a large document and preserves emoji', () => {
    const session = new TextSession({ role: 'sender' });
    const half = 'a'.repeat(200000);
    session.replaceText(half + '\u{1f600}' + half);
    const update = vi.fn();
    session.ydoc.on('update', update);
    const next = half + '\u{1f601}' + half;
    session.replaceText(next);
    expect(session.getText()).toBe(next);
    expect(update.mock.calls[0][0].length).toBeLessThan(128);
  });

  it('chunks large updates, waits for drain, retries and resynchronizes after a gap', async () => {
    const sender = new TextSession({ role: 'sender' });
    const receiver = new TextSession({ role: 'receiver' });
    const [out, input] = createChannelPair('text');
    sender.addPeer('r', out, null, () => 4096);
    receiver.addPeer('sender', input, null);
    await new Promise(resolve => setTimeout(resolve, 20));
    out.bufferedAmount = 1000000;
    const send = vi.spyOn(out, 'send').mockImplementationOnce(() => { throw new Error('busy'); })
      .mockImplementationOnce(() => {}); // simulate a missing first fragment
    const value = 'abc'.repeat(40000);
    sender.replaceText(value);
    expect(send).not.toHaveBeenCalled();
    out.bufferedAmount = 0;
    await vi.waitFor(() => expect(receiver.getText()).toBe(value), { timeout: 3000 });
    expect(send.mock.calls.every(([msg]) => msg.length <= 4096)).toBe(true);
    expect(send.mock.calls.length).toBeGreaterThan(30);
  });

  it('provides full text state to later joiner (PRD TX-6)', async () => {
    const sender = new TextSession({ role: 'sender' });
    sender.replaceText('Document created before receiver connected');

    let laterReceiverText = '';
    const laterReceiver = new TextSession({
      role: 'receiver',
      onTextChange: (t) => { laterReceiverText = t; },
    });

    const [senderTextCh, receiverTextCh] = createChannelPair('text');
    const [senderCtrlCh, receiverCtrlCh] = createChannelPair('control');

    sender.addPeer('late-recv', senderTextCh, senderCtrlCh);
    laterReceiver.addPeer('sender', receiverTextCh, receiverCtrlCh);

    // Wait for sync exchange
    await new Promise(r => setTimeout(r, 50));

    expect(laterReceiver.getText()).toBe('Document created before receiver connected');
    expect(laterReceiverText).toBe('Document created before receiver connected');
  });
});
