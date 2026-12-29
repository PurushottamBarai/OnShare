import { expect, it, vi } from 'vitest';
import { SignalingClient } from '../src/signaling/SignalingClient.js';
import { serializeMessage } from '@onshare/protocol';

it('ignores retired broadcast responses and removes late matches without affecting direct matches', () => {
  const client = new SignalingClient();
  const sent = [];
  client.socket = { readyState: 1, send: raw => sent.push(JSON.parse(raw)) };
  const created = vi.fn();
  const matched = vi.fn();
  client.on('session.broadcastCreated', created);
  client.on('session.receiverMatched', matched);
  client.createBroadcastCode();
  const old = sent[0].id;
  client.invalidateBroadcast();
  expect(sent[1].type).toBe('session.invalidateBroadcast');
  client.createBroadcastCode();
  const current = sent[2].id;
  client.handleIncomingMessage(serializeMessage('session.broadcastCreated', { code: '123456' }, old));
  client.handleIncomingMessage(serializeMessage('session.receiverMatched', { receiverId: 'late', broadcastId: old }));
  expect(created).not.toHaveBeenCalled();
  expect(matched).not.toHaveBeenCalled();
  expect(sent.at(-1)).toMatchObject({ type: 'session.removeReceiver', payload: { receiverId: 'late' } });
  client.handleIncomingMessage(serializeMessage('session.broadcastCreated', { code: '654321' }, current));
  client.handleIncomingMessage(serializeMessage('session.receiverMatched', { receiverId: 'direct' }));
  expect(created).toHaveBeenCalledWith({ code: '654321' });
  expect(matched).toHaveBeenCalledWith({ receiverId: 'direct' });
});

it('keeps signaling query credentials out of console, reporter and connection errors', () => {
  const log = vi.fn();
  const reporter = vi.fn();
  const error = vi.fn();
  window.__onshareErrorReporter = reporter;
  vi.spyOn(console, 'error').mockImplementation(log);
  vi.spyOn(console, 'warn').mockImplementation(log);
  try {
    const client = new SignalingClient();
    client.on('error', error);
    client.sessionId = 'example';
    client.senderToken = 'private-test-value';
    vi.stubGlobal('WebSocket', class {
      constructor(url) { throw new Error(url); }
    });
    client.connectSender();
    client.joinSession('example', 'private-test-value');
    vi.stubGlobal('WebSocket', class extends EventTarget {});
    client.connectReceiver({ resumeCode: '123456', resumeToken: 'private-test-value' });
    client.socket.dispatchEvent(new ErrorEvent('error', { message: 'private-test-value' }));
    for (const output of [log, reporter, error]) {
      expect(output).toHaveBeenCalledTimes(3);
      expect(JSON.stringify(output.mock.calls)).not.toMatch(/private-test-value|senderToken|resumeToken|joinToken/);
    }
  } finally {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    delete window.__onshareErrorReporter;
  }
});
