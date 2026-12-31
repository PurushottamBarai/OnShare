// @vitest-environment node
import { describe, it, expect, vi, afterEach } from 'vitest';
import { Readable } from 'node:stream';
import { InMemoryDONamespace } from '../src/in-memory-do.js';
import { Session, OtpRoom, Limiter } from '../src/index.js';
import { InternalSocket, attachWebSocketServer } from '../src/http/websocket.js';
import { handleFeedback } from '../src/http/feedback.js';
import { MAX_MESSAGE_SIZE } from '@onshare/protocol';

describe('signaling resource limits', () => {
  it.each([Session, OtpRoom, Limiter])('bounds and evicts %s records without allocating on lookup', async Class => {
    const ns = new InMemoryDONamespace(Class, {}, 1);
    const id = ns.idFromName('one');
    expect(ns.lookup(id)).toBeNull();
    expect(ns.instances.size).toBe(0);
    const { instance } = ns.get(id);
    instance.lastAccess = 0;
    expect((await ns.get(ns.idFromName('two')).fetch()).status).toBe(503);
    ns.sweep();
    expect(ns.instances.size).toBe(0);
  });

  it.each([401, 429, 400, 503])('reports a %i worker rejection and explicitly closes the upgrade', async status => {
    const server = { on: vi.fn() };
    const worker = { fetch: vi.fn().mockResolvedValue(Response.json({ retryAfter: 7 }, { status })) };
    const wss = attachWebSocketServer(server, { worker, env: {}, port: 8787 });
    const ws = { readyState: 1, send: vi.fn(), close: vi.fn(), on: vi.fn() };
    vi.spyOn(wss, 'handleUpgrade').mockImplementation((req, socket, head, callback) => callback(ws));
    server.on.mock.calls[0][1]({ headers: {}, url: '/ws/session' }, {}, null);
    await vi.waitFor(() => expect(ws.close).toHaveBeenCalledWith(status === 503 ? 1013 : 1008, 'Connection rejected'));
    expect(JSON.parse(ws.send.mock.calls[0][0]).type).toBe('error');
    if (status === 503) expect(JSON.parse(ws.send.mock.calls[0][0]).payload.code).toBe('INTERNAL_ERROR');
    wss.close();
  });

  it('limits transport payloads and both message queues', async () => {
    const wss = attachWebSocketServer({ on: vi.fn() }, {});
    expect(wss.options.maxPayload).toBe(MAX_MESSAGE_SIZE);
    wss.close();
    const socket = new InternalSocket();
    for (let i = 0; i < 65; i++) socket.dispatchMessage(new Event('message'));
    expect(socket.readyState).toBe(3);
    expect(socket.messageQueue).toHaveLength(0);
    const session = new Session({}, {});
    session.receivers.set('r', { socket: null });
    const sender = { close: vi.fn() };
    for (let i = 0; i < 65; i++) await session.handleSenderMessage({ type: 'signal.ice', payload: { to: 'r' } }, sender);
    expect(sender.close).toHaveBeenCalled();
    expect(session.pendingSignals.get('r')).toHaveLength(64);
  });
});

let address = 0;
function submit(body, ip = String(++address)) {
  const req = Readable.from([Buffer.from(body)]);
  Object.assign(req, { method: 'POST', headers: {}, socket: { remoteAddress: '192.0.2.' + (ip === 'same' ? 200 : ip) } });
  return new Promise(resolve => {
    const res = {
      writeHead(status) { this.status = status; },
      end(data) { this.writableEnded = true; resolve({ status: this.status, ...JSON.parse(data) }); },
    };
    handleFeedback(req, res, { pathname: '/api/feedback' });
  });
}

describe('feedback', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

  it('bounds streamed bodies, validates fields and limits submissions per address', async () => {
    expect((await submit('x'.repeat(16385))).status).toBe(413);
    for (const body of [{ message: ' ' }, { message: 123 }, { message: 'x', email: 'bad' }]) {
      expect((await submit(JSON.stringify(body))).status).toBe(400);
    }
    for (let i = 0; i < 5; i++) expect((await submit('{}', 'same')).status).toBe(400);
    expect((await submit('{}', 'same')).status).toBe(429);
  });

  it('never claims delivery without a successful provider response', async () => {
    const body = '{"message":"hello"}';
    vi.stubEnv('RESEND_API_KEY', '');
    expect(await submit(body)).toMatchObject({ status: 503, success: false });
    vi.stubEnv('RESEND_API_KEY', 'dummy');
    vi.stubEnv('FEEDBACK_RECEIVER_EMAIL', '');
    expect(await submit(body)).toMatchObject({ status: 503, success: false });
    vi.stubEnv('FEEDBACK_RECEIVER_EMAIL', 'feedback@example.com');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce({ ok: false })
      .mockRejectedValueOnce(new Error('network')).mockRejectedValueOnce({ name: 'TimeoutError' }));
    for (const status of [502, 502, 504]) {
      expect(await submit(body)).toMatchObject({ status, success: false });
    }
  });

  it('applies a deadline to outbound mail', async () => {
    vi.stubEnv('RESEND_API_KEY', 'dummy');
    vi.stubEnv('FEEDBACK_RECEIVER_EMAIL', 'feedback@example.com');
    const send = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', send);
    expect((await submit('{"message":"ok"}')).success).toBe(true);
    expect(JSON.parse(send.mock.calls[0][1].body).to).toEqual(['feedback@example.com']);
    expect(send.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
  });
});
