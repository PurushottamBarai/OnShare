import React from 'react';
import { it, expect, vi } from 'vitest';
import { act, fireEvent, render } from '@testing-library/react';
import { useTransferWarning } from '../src/hooks/useTransferWarning.js';
import DashboardSend from '../src/components/DashboardSend.jsx';
import DashboardReceive from '../src/components/DashboardReceive.jsx';
import DashboardText from '../src/components/DashboardText.jsx';
import { SignalingClient } from '../src/signaling/SignalingClient.js';
import { PeerManager } from '../src/webrtc/PeerManager.js';
import { SenderPipeline } from '../src/transfer/senderPipeline.js';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: key => key }) }));

function ActiveTransfers({ sending, receiving }) {
  useTransferWarning(sending > 0);
  useTransferWarning(receiving);
  return null;
}

it('keeps the leave warning until all active dashboards finish', () => {
  const warned = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
  const { rerender, unmount } = render(<ActiveTransfers sending={2} receiving />);
  expect(warned()).toBe(true);
  rerender(<ActiveTransfers sending={1} receiving={false} />);
  expect(warned()).toBe(true);
  rerender(<ActiveTransfers sending={0} receiving />);
  expect(warned()).toBe(true);
  unmount();
  expect(warned()).toBe(false);
});

it.each([
  ['peer.left', 'removed', 'dashboard.senderCancelled'],
  ['peer.left', 'cancelled', 'dashboard.senderCancelled'],
  ['peer.left', 'failed', 'The sender could not complete the transfer.'],
  ['peer.left', 'disconnected', 'Sender disconnected.'],
  ['session.closed', 'sender_left', 'Sender disconnected.'],
])('handles %s with reason %s while negotiating and ignores a late close', (event, reason, expected) => {
  const connect = vi.spyOn(SignalingClient.prototype, 'connectReceiver').mockImplementation(() => {});
  vi.spyOn(PeerManager.prototype, 'init').mockImplementation(() => {});
  const { container, unmount } = render(<DashboardReceive />);
  try {
    const client = connect.mock.instances[0];
    act(() => client.emit('receiver.matched', { iceServers: [] }));
    act(() => {
      client.emit(event, { reason });
      client.emit('joinClose', {});
    });
    expect(container.textContent).toContain(expected);
    expect(container.textContent.includes('Connection Notice')).toBe(expected !== 'dashboard.senderCancelled');
  } finally {
    unmount();
    vi.restoreAllMocks();
  }
});

it.each(['files', 'text'])('starts a fresh %s session after expiration without a reload', mode => {
  const connect = vi.spyOn(SignalingClient.prototype, 'connectSender').mockImplementation(function () {
    this.socket = { readyState: 1, send: vi.fn(), close: vi.fn() };
  });
  const { container, unmount } = render(mode === 'files' ? <DashboardSend /> : <DashboardText />);
  try {
    if (mode === 'files') {
      fireEvent.change(container.querySelector('input[type="file"]'), { target: { files: [new File(['a'], 'a')] } });
    } else {
      fireEvent.change(container.querySelector('textarea'), { target: { value: 'abc' } });
    }
    fireEvent.change(container.querySelector('input[maxlength="6"]'), { target: { value: '123456' } });
    fireEvent.submit(container.querySelector('form'));
    const first = connect.mock.instances[0];
    act(() => first.emit('session.closed', { reason: 'session_expired' }));
    fireEvent.submit(container.querySelector('form'));
    expect(connect).toHaveBeenCalledTimes(2);
    expect(connect.mock.instances[1].socket.send).toHaveBeenCalledWith(expect.stringContaining('session.addReceiver'));
  } finally {
    unmount();
    vi.restoreAllMocks();
  }
});

it('stops an accepted transfer on peer cancellation, releases the slot and ends a late-created session', () => {
  const gtag = vi.fn();
  vi.stubGlobal('gtag', gtag);
  const connect = vi.spyOn(SignalingClient.prototype, 'connectSender').mockImplementation(() => {});
  const end = vi.spyOn(SignalingClient.prototype, 'endSession');
  const remove = vi.spyOn(SignalingClient.prototype, 'removeReceiver');
  const init = vi.spyOn(PeerManager.prototype, 'init').mockImplementation(function (manifest) {
    this.manifestToSend = manifest;
    this.controlChannel = Object.assign(new EventTarget(), { readyState: 'open', close: vi.fn(), send: vi.fn() });
    this.setupControlChannel(this.controlChannel, manifest);
  });
  vi.spyOn(SenderPipeline.prototype, 'start').mockImplementation(() => {});
  const cancel = vi.spyOn(SenderPipeline.prototype, 'cancel');
  const { container, unmount, getByText } = render(<DashboardSend />);
  try {
    fireEvent.change(container.querySelector('input[type="file"]'), { target: { files: [new File(['a'], 'a')] } });
    expect(connect).not.toHaveBeenCalled();
    fireEvent.click(getByText('2min'));
    fireEvent.change(container.querySelector('input[maxlength="6"]'), { target: { value: '123456' } });
    fireEvent.submit(container.querySelector('form'));
    expect(connect).toHaveBeenCalledWith({ mode: 'files', validity: 2 });
    const client = connect.mock.instances[0];
    act(() => client.emit('session.receiverMatched', { receiverId: 'receiver' }));
    const pm = init.mock.instances[0];
    const event = type => ({ data: JSON.stringify({ type, transferId: pm.manifestToSend.transferId }) });
    act(() => pm.controlChannel.onmessage(event('accept')));
    const warned = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
    expect(warned()).toBe(true);
    act(() => pm.controlChannel.onmessage(event('cancel')));
    expect(warned()).toBe(false);
    expect(container.querySelector('[role="status"]').textContent).toContain('dashboard.receiverCancelled');
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(cancel).toHaveBeenCalled();
    expect(remove).toHaveBeenCalledWith('receiver');
    expect(pm.isClosing).toBe(true);
    act(() => client.emit('session.receiverMatched', { receiverId: 'another' }));
    act(() => init.mock.instances[1].failConnection('Negotiation timed out.'));
    expect(container.querySelector('[role="alert"]').textContent).toContain('Negotiation timed out.');
    expect(container.textContent).not.toContain('Receiver (ther)0%');
    unmount();
    expect(end).toHaveBeenCalled();
    expect(gtag.mock.calls).toEqual([['event', 'transfer_started'], ['event', 'transfer_cancelled']]);
  } finally {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  }
});

it.each(['files', 'text'])('counts accepted %s connections once per recipient without sharing content', mode => {
  const gtag = vi.fn();
  vi.stubGlobal('gtag', gtag);
  const connect = vi.spyOn(SignalingClient.prototype, 'connectSender').mockImplementation(() => {});
  const init = vi.spyOn(PeerManager.prototype, 'init').mockImplementation(function (manifest) {
    this.manifestToSend = manifest;
    this.controlChannel = Object.assign(new EventTarget(), { readyState: 'open', close: vi.fn(), send: vi.fn() });
    this.setupControlChannel(this.controlChannel, manifest);
  });
  const start = vi.spyOn(SenderPipeline.prototype, 'start').mockImplementation(() => {});
  const { container, unmount } = render(mode === 'files' ? <DashboardSend /> : <DashboardText />);
  try {
    if (mode === 'files') {
      fireEvent.change(container.querySelector('input[type="file"]'), { target: { files: [new File(['private'], 'secret')] } });
    } else {
      fireEvent.change(container.querySelector('textarea'), { target: { value: 'private' } });
    }
    fireEvent.change(container.querySelector('input[maxlength="6"]'), { target: { value: '123456' } });
    fireEvent.submit(container.querySelector('form'));
    const client = connect.mock.instances[0];
    for (const receiverId of ['first', 'second']) {
      act(() => client.emit('session.receiverMatched', { receiverId }));
      const pm = init.mock.instances.at(-1);
      const accept = { data: JSON.stringify({ type: 'accept', transferId: pm.manifestToSend.transferId }) };
      act(() => {
        pm.controlChannel.onmessage(accept);
        pm.controlChannel.onmessage(accept);
      });
    }
    if (mode === 'files') {
      act(() => {
        start.mock.instances[0].onComplete();
        client.emit('peer.left', { peerId: 'first' });
        start.mock.instances[1].onError(new Error('private'));
        client.emit('peer.left', { peerId: 'second', reason: 'failed' });
      });
    }
    const names = mode === 'files'
      ? ['transfer_started', 'transfer_started', 'transfer_completed', 'transfer_failed']
      : ['live_text_connected', 'live_text_connected'];
    expect(gtag.mock.calls).toEqual(names.map(name => ['event', name]));
  } finally {
    unmount();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  }
});
