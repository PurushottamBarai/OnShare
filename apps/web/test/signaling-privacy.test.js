import { expect, it, vi } from 'vitest';
import { SignalingClient } from '../src/signaling/SignalingClient.js';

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
