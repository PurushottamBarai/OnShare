import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import worker, { OtpRoom, Session, Limiter } from '../src/index.js';
import { ERROR_CODES, parseAndValidateMessage, serializeMessage } from '@onshare/protocol';

/**
 * Mock WebSocket pair for Vitest Node / jsdom environment
 */
class MockWebSocket extends EventTarget {
  constructor() {
    super();
    this.readyState = 1; // OPEN
    this.peer = null;
  }

  send(data) {
    if (this.peer && this.peer.readyState === 1) {
      setTimeout(() => {
        this.peer.dispatchEvent(new MessageEvent('message', { data }));
      }, 0);
    }
  }

  close(code = 1000, reason = '') {
    this.readyState = 3; // CLOSED
    if (this.peer) {
      this.peer.readyState = 3;
      setTimeout(() => {
        this.peer.dispatchEvent(new CloseEvent('close', { code, reason }));
      }, 0);
    }
  }
}

function createMockWebSocketPair() {
  const client = new MockWebSocket();
  const server = new MockWebSocket();
  client.peer = server;
  server.peer = client;
  return [client, server];
}

/**
 * Mock Durable Object Namespace
 */
class MockDONamespace {
  constructor(ClassConstructor, env) {
    this.ClassConstructor = ClassConstructor;
    this.instances = new Map();
    this.env = env;
  }

  idFromName(name) {
    return { name, toString: () => name };
  }

  get(id) {
    const key = id.name || id.toString();
    if (!this.instances.has(key)) {
      const state = { id, storage: new Map() };
      this.instances.set(key, new this.ClassConstructor(state, this.env));
    }
    const instance = this.instances.get(key);
    return {
      fetch: (req) => instance.fetch(req),
      instance,
    };
  }
}

/**
 * Helper to wait for a specific message type on a client WebSocket
 */
function waitForMessage(ws, type, timeout = 2000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Timeout waiting for message type "${type}"`));
    }, timeout);

    const onMessage = (event) => {
      try {
        const msg = parseAndValidateMessage(event.data);
        if (msg.type === type) {
          clearTimeout(timer);
          ws.removeEventListener('message', onMessage);
          resolve(msg);
        }
      } catch {
        // ignore other messages
      }
    };

    ws.addEventListener('message', onMessage);
  });
}

describe('Signaling Service Integration Flows (TRD Section 15)', () => {
  let env;

  beforeEach(() => {
    env = {
      createWebSocketPair: createMockWebSocketPair,
      TURN_SECRET: 'test-turn-secret',
      TURN_DOMAIN: 'turn.test.local',
    };
    env.OTP_ROOM = new MockDONamespace(OtpRoom, env);
    env.SESSION = new MockDONamespace(Session, env);
    env.LIMITER = new MockDONamespace(Limiter, env);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const open = path => worker.fetch(new Request('https://signaling.local/ws/' + path, {
    headers: { Upgrade: 'websocket', 'x-test-worker-index': 'spoofed' },
  }), env);

  it.each(['receiver', 'session'])('preserves limiter capacity status for %s', async path => {
    env.LIMITER.get = () => ({ fetch: async () => Response.json({ error: 'Service busy' }, { status: 503 }) });
    expect((await open(path)).status).toBe(503);
  });

  it('excludes test controls and client namespaces by default', async () => {
    for (const path of ['reset-limiter', 'expire-code', 'shutdown']) {
      expect((await worker.fetch(new Request('https://local/test/' + path), env)).status).toBe(404);
    }
    await open('session?workerIndex=1');
    await open('receiver?workerIndex=2');
    expect(env.LIMITER.instances.size).toBe(1);
    expect([...env.OTP_ROOM.instances.keys()][0]).toMatch(/^\d{6}$/);
    env.NODE_ENV = 'test';
    expect((await worker.fetch(new Request('https://local/test/reset-limiter'), env)).status).toBe(200);
  });

  it('requires a real session and token and charges concurrent new sessions atomically', async () => {
    const ws = (await open('session')).webSocket;
    const { sessionId } = (await waitForMessage(ws, 'session.created')).payload;
    for (const query of ['sessionId=' + sessionId, 'sessionId=' + sessionId + '&senderToken=bad',
      'sessionId=fake&senderToken=fake&intent=create', 'senderToken=bad']) {
      expect((await open('session?' + query)).status).toBe(401);
    }
    expect(env.SESSION.instances.get(sessionId).senderSocket).toBe(ws.peer);
    const limiter = [...env.LIMITER.instances.values()][0];
    limiter.createdSessions = new Array(2999).fill(Date.now());
    expect((await Promise.all([open('session'), open('session')])).map(r => r.status).sort()).toEqual([101, 429]);
  });

  it('never replaces the waiting receiver with only the OTP or a wrong token', async () => {
    const ws = (await open('receiver')).webSocket;
    const { code, resumeToken } = (await waitForMessage(ws, 'receiver.created')).payload;
    expect(resumeToken).toHaveLength(36);
    for (const suffix of ['', '&resumeToken=wrong']) {
      const other = (await open('receiver?resumeCode=' + code + suffix)).webSocket;
      expect((await waitForMessage(other, 'receiver.created')).payload.code).not.toBe(code);
      expect(env.OTP_ROOM.instances.get(code).receiverSocket).toBe(ws.peer);
    }
  });

  const post = (path, data) => new Request('http://internal/' + path, { method: 'POST', body: JSON.stringify(data) });

  it('allows one direct claim, rejects broadcast collisions and isolates join modes', async () => {
    const ws = (await open('receiver')).webSocket;
    const { code } = (await waitForMessage(ws, 'receiver.created')).payload;
    const room = env.OTP_ROOM.instances.get(code);
    expect((await room.fetch(post('register-broadcast', { code, sessionId: 'other' }))).status).toBe(409);
    expect((await room.fetch(post('join-broadcast', {}))).ok).toBe(false);
    const results = await Promise.all(['one', 'two'].map(sessionId => room.fetch(post('consume', { sessionId }))));
    expect(results.filter(r => r.ok)).toHaveLength(1);
    const broadcast = new OtpRoom({}, env);
    const claims = await Promise.all(['one', 'two'].map(sessionId => broadcast.fetch(post('register-broadcast', { code, sessionId }))));
    expect(claims.filter(r => r.ok)).toHaveLength(1);
    expect((await broadcast.fetch(post('consume', { sessionId: 'other' }))).ok).toBe(false);
  });

  it('limits broadcast attempts on the socket and charges the IP atomically', async () => {
    const ws = (await open('receiver')).webSocket;
    const { code } = (await waitForMessage(ws, 'receiver.created')).payload;
    for (let i = 0; i < 6; i++) {
      ws.send(serializeMessage('receiver.joinCode', { code }));
      const error = await waitForMessage(ws, 'error');
      expect(error.payload.code).toBe(i < 5 ? 'OTP_INVALID' : 'RATE_LIMITED');
    }
    const limiter = [...env.LIMITER.instances.values()][0];
    expect(limiter.broadcastAttempts).toHaveLength(5);
    expect(limiter.failedAttempts).toHaveLength(5);
    limiter.broadcastAttempts = Array(49).fill(Date.now());
    const checks = await Promise.all([1, 2].map(() => limiter.fetch(post('check', { action: 'join_broadcast' }))));
    expect(checks.filter(r => r.ok)).toHaveLength(1);
  });

  it('retires old sockets, ignores stale events, and refuses terminal credentials', async () => {
    const first = (await open('session')).webSocket;
    const { sessionId, senderToken } = (await waitForMessage(first, 'session.created')).payload;
    const path = 'session?sessionId=' + sessionId + '&senderToken=' + senderToken;
    const second = (await open(path)).webSocket;
    await waitForMessage(second, 'session.created');
    const session = env.SESSION.instances.get(sessionId);
    expect(first.readyState).toBe(3);
    first.peer.dispatchEvent(new Event('close'));
    first.peer.dispatchEvent(new MessageEvent('message', { data: serializeMessage('session.end') }));
    expect(session.senderSocket).toBe(second.peer);
    expect(session.sessionState).toBe('ACTIVE');
    session.reserveReceiver('r', 'token');
    const join = 'join?sessionId=' + sessionId + '&joinToken=token';
    const old = (await open(join)).webSocket;
    const current = (await open(join)).webSocket;
    expect(old.readyState).toBe(3);
    old.peer.dispatchEvent(new Event('close'));
    expect(session.receivers.get('r').socket).toBe(current.peer);
    session.closeSession();
    expect(session.senderToken).toBeNull();
    expect((await open(path)).status).toBe(401);
    expect(session.sessionState).toBe('CLOSED');
  });

  it('resets the previous broadcast owner and ICE when reusing a room', async () => {
    const room = new OtpRoom({}, env);
    await room.fetch(post('register-broadcast', { code: '111111', sessionId: 'old', iceServers: [{}] }));
    room.expiresAt = Date.now() - 1;
    await room.fetch(new Request('https://local/ws/receiver?code=111111', { headers: { Upgrade: 'websocket' } }));
    expect(room.isBroadcast).toBe(false);
    expect(room.broadcastSessionId).toBeNull();
    expect(room.broadcastIceServers).toEqual([]);
    expect((await room.fetch(post('consume', { sessionId: 'new' }))).ok).toBe(true);
  });

  it('reports full broadcast registration as an error without matching the receiver', async () => {
    const sender = (await open('session')).webSocket;
    const { sessionId } = (await waitForMessage(sender, 'session.created')).payload;
    sender.send(serializeMessage('session.createBroadcast'));
    const { code } = (await waitForMessage(sender, 'session.broadcastCreated')).payload;
    env.SESSION.instances.get(sessionId).maxBroadcastReceivers = 0;
    const ws = (await open('receiver')).webSocket;
    const { code: own } = (await waitForMessage(ws, 'receiver.created')).payload;
    ws.send(serializeMessage('receiver.joinCode', { code }));
    expect((await waitForMessage(ws, 'error')).payload.code).toBe('SESSION_FULL');
    expect(env.OTP_ROOM.instances.get(own).roomState).toBe('WAITING');
  });

  it('charges failed direct codes to the verified address and checks existing sessions', async () => {
    const ws = (await open('session?limiterKey=untrusted')).webSocket;
    await waitForMessage(ws, 'session.created');
    const [limiter] = env.LIMITER.instances.values();
    limiter.failedAttempts = Array(199).fill(Date.now());
    for (const expected of ['OTP_INVALID', 'RATE_LIMITED']) {
      ws.send(serializeMessage('session.addReceiver', { code: '000000' }));
      expect((await waitForMessage(ws, 'error')).payload.code).toBe(expected);
    }
    expect(limiter.failedAttempts).toHaveLength(200);
    expect(env.LIMITER.instances.size).toBe(1);
    expect((await open('session')).status).toBe(429);
  });

  it('rejects new joins exactly at the deadline, even before the timer runs', async () => {
    const ws = (await open('session')).webSocket;
    const { sessionId } = (await waitForMessage(ws, 'session.created')).payload;
    const session = env.SESSION.instances.get(sessionId);
    const deadline = Date.now() + 1000;
    session.joiningExpiresAt = deadline;
    vi.spyOn(Date, 'now').mockReturnValue(deadline);
    for (const [type, payload] of [['session.addReceiver', { code: '123456' }], ['session.createBroadcast', {}]]) {
      ws.send(serializeMessage(type, payload));
      expect((await waitForMessage(ws, 'error')).payload.code).toBe('SESSION_EXPIRED');
    }
  });

  it('reserves direct capacity and attempt budget across concurrent calls', async () => {
    const sender = (await open('session')).webSocket;
    const { sessionId } = (await waitForMessage(sender, 'session.created')).payload;
    const session = env.SESSION.instances.get(sessionId);
    session.maxReceivers = 1;
    const attempts = [session.handleAddReceiver('000000'), session.handleAddReceiver('000001')];
    expect(session.pendingDirect).toBe(1);
    await Promise.all(attempts);
    session.maxReceivers = 10;
    await Promise.all(Array.from({ length: 10 }, () => session.handleAddReceiver('000002')));
    expect(session.failedCodeAttempts).toHaveLength(5);
    expect(session.pendingDirect).toBe(0);
  });

  it('expires unclaimed reservations and removes queued signals on explicit removal', async () => {
    vi.useFakeTimers();
    const session = new Session({}, env);
    for (const id of ['expired', 'removed']) {
      session.reserveReceiver(id, id);
      session.pendingSignals.set(id, [{}]);
    }
    await session.handleSenderMessage({ type: 'session.removeReceiver', payload: { receiverId: 'removed' } });
    expect([...session.pendingSignals.keys()]).toEqual(['expired']);
    vi.advanceTimersByTime(60000);
    expect(session.receivers.size).toBe(0);
    expect(session.pendingSignals.size).toBe(0);
  });

  it('delivers cancellation once if the sender stops before the join socket opens', async () => {
    const session = new Session({}, env);
    session.sessionState = 'ACTIVE';
    session.sessionId = 'session';
    session.reserveReceiver('early', 'ticket');
    await session.handleSenderMessage({
      type: 'session.removeReceiver', payload: { receiverId: 'early', reason: 'cancelled' },
    });
    expect(session.receivers.size).toBe(0);
    const [client, server] = createMockWebSocketPair();
    const result = waitForMessage(client, 'peer.left');
    await session.setupReceiverSocket(server, 'session', 'ticket');
    expect((await result).payload).toEqual({ peerId: 'early', reason: 'cancelled' });
    expect(session.cancelledJoins.size).toBe(0);
  });

  it('forwards the leave reason for only the receiver that left', async () => {
    const session = new Session({}, env);
    session.sessionState = 'ACTIVE';
    session.sessionId = 'session';
    const [sender, senderServer] = createMockWebSocketPair();
    session.senderSocket = senderServer;
    session.reserveReceiver('first', 'first-ticket');
    session.reserveReceiver('second', 'second-ticket');
    const [client, server] = createMockWebSocketPair();
    await session.setupReceiverSocket(server, 'session', 'first-ticket');
    const left = waitForMessage(sender, 'peer.left');
    client.send(serializeMessage('session.leave', { reason: 'cancelled' }));
    expect((await left).payload).toEqual({ peerId: 'first', reason: 'cancelled' });
    expect([...session.receivers.keys()]).toEqual(['second']);
    session.closeSession();
  });

  // 1. MATCH FLOW (TRD 2.1 & 5.1)
  it('covers MATCH flow: receiver gets code, sender enters code, receiver matches and joins, signals relay', async () => {
    // A. Receiver connects to /ws/receiver
    const receiverReq = new Request('https://signaling.local/ws/receiver', {
      headers: { Upgrade: 'websocket', 'x-forwarded-for': '1.2.3.4' },
    });
    const receiverRes = await worker.fetch(receiverReq, env);
    expect(receiverRes.status).toBe(101);
    const receiverWs = receiverRes.webSocket;

    // Receiver should receive receiver.created with 6-digit code
    const createdMsg = await waitForMessage(receiverWs, 'receiver.created');
    const { code } = createdMsg.payload;
    expect(code).toMatch(/^\d{6}$/);

    // B. Sender connects to /ws/session
    const senderReq = new Request('https://signaling.local/ws/session?validity=30&mode=files', {
      headers: { Upgrade: 'websocket', 'x-forwarded-for': '5.6.7.8' },
    });
    const senderRes = await worker.fetch(senderReq, env);
    expect(senderRes.status).toBe(101);
    const senderWs = senderRes.webSocket;

    // Sender should receive session.created with sessionId and time-limited ICE servers
    const sessionCreatedMsg = await waitForMessage(senderWs, 'session.created');
    const { sessionId, senderToken, iceServers } = sessionCreatedMsg.payload;
    expect(sessionId).toBeDefined();
    expect(senderToken).toBeDefined();
    expect(iceServers.length).toBeGreaterThanOrEqual(2);

    // C. Sender adds receiver by entering the code
    senderWs.send(serializeMessage('session.addReceiver', { code }));

    // Receiver receives receiver.matched with joinToken and iceServers
    const matchedMsg = await waitForMessage(receiverWs, 'receiver.matched');
    expect(matchedMsg.payload.sessionId).toBe(sessionId);
    expect(matchedMsg.payload.joinToken).toBeDefined();
    expect(matchedMsg.payload.iceServers.length).toBeGreaterThanOrEqual(2);

    // Sender receives session.receiverMatched with receiverId
    const senderMatchedMsg = await waitForMessage(senderWs, 'session.receiverMatched');
    const { receiverId } = senderMatchedMsg.payload;
    expect(receiverId).toMatch(/^recv_/);

    // D. Receiver opens second WebSocket to join session
    const joinReq = new Request(`https://signaling.local/ws/join?sessionId=${sessionId}&joinToken=${matchedMsg.payload.joinToken}`, {
      headers: { Upgrade: 'websocket' },
    });
    const joinRes = await worker.fetch(joinReq, env);
    expect(joinRes.status).toBe(101);
    const joinedReceiverWs = joinRes.webSocket;

    // E. Verify WebRTC signaling relay between sender and receiver
    senderWs.send(serializeMessage('signal.offer', {
      to: receiverId,
      payload: { sdp: 'mock-offer-sdp' },
    }));

    const receivedOffer = await waitForMessage(joinedReceiverWs, 'signal.offer');
    expect(receivedOffer.payload.payload).toEqual({ sdp: 'mock-offer-sdp' });

    joinedReceiverWs.send(serializeMessage('signal.answer', {
      to: 'sender',
      payload: { sdp: 'mock-answer-sdp' },
    }));

    const receivedAnswer = await waitForMessage(senderWs, 'signal.answer');
    expect(receivedAnswer.payload.payload).toEqual({ sdp: 'mock-answer-sdp' });
  });

  // 2. WRONG CODE FLOW (TRD 4.2 & 15)
  it('covers WRONG CODE flow: invalid code triggers error, 5 failures lock entry per session', async () => {
    const senderReq = new Request('https://signaling.local/ws/session', {
      headers: { Upgrade: 'websocket', 'x-forwarded-for': '9.9.9.9' },
    });
    const senderRes = await worker.fetch(senderReq, env);
    const senderWs = senderRes.webSocket;
    await waitForMessage(senderWs, 'session.created');

    // Attempt invalid codes 4 times -> should return OTP_INVALID error
    for (let i = 0; i < 4; i++) {
      senderWs.send(serializeMessage('session.addReceiver', { code: '000000' }));
      const err = await waitForMessage(senderWs, 'error');
      expect(err.payload.code).toBe(ERROR_CODES.OTP_INVALID);
    }

    // 5th attempt triggers RATE_LIMITED lockout for 60 seconds (TRD 4.2)
    senderWs.send(serializeMessage('session.addReceiver', { code: '000000' }));
    const lockErr = await waitForMessage(senderWs, 'error');
    expect(lockErr.payload.code).toBe(ERROR_CODES.RATE_LIMITED);
    expect(lockErr.payload.retryAfter).toBe(60);
  });

  // 3. EXPIRY FLOW (TRD 4.1, 4.4 & 15)
  it('covers EXPIRY flow: expired code is rejected and informs sender', async () => {
    // Create receiver
    const receiverReq = new Request('https://signaling.local/ws/receiver', {
      headers: { Upgrade: 'websocket' },
    });
    const receiverRes = await worker.fetch(receiverReq, env);
    const receiverWs = receiverRes.webSocket;
    const createdMsg = await waitForMessage(receiverWs, 'receiver.created');
    const { code } = createdMsg.payload;

    // Simulate expiration of the OTP code (TRD 4.1: past 10 minutes)
    const otpStub = env.OTP_ROOM.get(env.OTP_ROOM.idFromName(code));
    otpStub.instance.expiresAt = Date.now() - 1000;

    // Sender connects and tries to claim the expired code
    const senderReq = new Request('https://signaling.local/ws/session', {
      headers: { Upgrade: 'websocket' },
    });
    const senderRes = await worker.fetch(senderReq, env);
    const senderWs = senderRes.webSocket;
    await waitForMessage(senderWs, 'session.created');

    senderWs.send(serializeMessage('session.addReceiver', { code }));
    const errorMsg = await waitForMessage(senderWs, 'error');
    expect(errorMsg.payload.code).toBe(ERROR_CODES.OTP_EXPIRED);
  });

  it('covers EXPIRY flow: preserves active transfers when joining window expires, closing only after receivers finish', async () => {
    // 1. Create receiver
    const receiverReq = new Request('https://signaling.local/ws/receiver', {
      headers: { Upgrade: 'websocket' },
    });
    const receiverRes = await worker.fetch(receiverReq, env);
    const receiverWs = receiverRes.webSocket;
    const createdMsg = await waitForMessage(receiverWs, 'receiver.created');
    const { code } = createdMsg.payload;

    // 2. Sender connects with validity=2
    const senderReq = new Request('https://signaling.local/ws/session?validity=2', {
      headers: { Upgrade: 'websocket' },
    });
    const senderRes = await worker.fetch(senderReq, env);
    const senderWs = senderRes.webSocket;
    const { sessionId } = (await waitForMessage(senderWs, 'session.created')).payload;

    // 3. Sender adds receiver
    senderWs.send(serializeMessage('session.addReceiver', { code }));
    const receiverMatched = await waitForMessage(receiverWs, 'receiver.matched');
    const { joinToken } = receiverMatched.payload;

    const matchedMsg = await waitForMessage(senderWs, 'session.receiverMatched');
    expect(matchedMsg.payload.receiverId).toBeDefined();

    // 4. Receiver joins session socket
    const joinReq = new Request(`https://signaling.local/ws/join?sessionId=${sessionId}&joinToken=${joinToken}`, {
      headers: { Upgrade: 'websocket' },
    });
    const joinRes = await worker.fetch(joinReq, env);
    const joinedReceiverWs = joinRes.webSocket;

    // Verify session has active receiver
    const sessionStub = env.SESSION.get(env.SESSION.idFromName(sessionId));
    const sessionInstance = sessionStub.instance;
    expect(sessionInstance.hasActiveReceivers()).toBe(true);

    // 5. Simulate joining window timeout firing while receiver is actively transferring
    await sessionInstance.handleJoiningTimeout();

    // Joining is expired, but session is NOT closed because active receiver is still transferring!
    expect(sessionInstance.isJoiningExpired).toBe(true);
    expect(sessionInstance.sessionState).toBe('ACTIVE');

    // 6. Receiver finishes transfer and disconnects
    joinedReceiverWs.close();

    // Now all active receivers have finished, so session closes cleanly
    await new Promise(r => setTimeout(r, 50));
    expect(sessionInstance.sessionState).toBe('CLOSED');
  });

  // 4. RECONNECT FLOW (TRD 4.4 & 15)
  it('covers RECONNECT flow: sender disconnects and reclaims session within 60s grace period', async () => {
    // Sender creates session
    const senderReq1 = new Request('https://signaling.local/ws/session', {
      headers: { Upgrade: 'websocket' },
    });
    const senderRes1 = await worker.fetch(senderReq1, env);
    const senderWs1 = senderRes1.webSocket;
    const { sessionId, senderToken } = (await waitForMessage(senderWs1, 'session.created')).payload;

    // Sender closes socket (simulating temporary disconnect or network drop)
    senderWs1.close();

    // Sender reconnects within 60-second grace period presenting sessionId and senderToken
    const reconnectReq = new Request(
      `https://signaling.local/ws/session?sessionId=${sessionId}&senderToken=${senderToken}`,
      { headers: { Upgrade: 'websocket' } }
    );
    const reconnectRes = await worker.fetch(reconnectReq, env);
    expect(reconnectRes.status).toBe(101);
    const senderWs2 = reconnectRes.webSocket;

    const reconnectedMsg = await waitForMessage(senderWs2, 'session.created');
    expect(reconnectedMsg.payload.sessionId).toBe(sessionId);
    expect(reconnectedMsg.payload.senderToken).toBe(senderToken);

    // Verify session remains functional
    senderWs2.send(serializeMessage('ping', {}));
    const pong = await waitForMessage(senderWs2, 'pong');
    expect(pong.type).toBe('pong');
  });

  // 5. SESSION CLOSE FLOW (TRD 4.3, 7.6 & 15)
  it('covers SESSION CLOSE flow: sender ending session cleanly closes joined receivers', async () => {
    // Setup matched session
    const receiverReq = new Request('https://signaling.local/ws/receiver', {
      headers: { Upgrade: 'websocket' },
    });
    const receiverRes = await worker.fetch(receiverReq, env);
    const receiverWs = receiverRes.webSocket;
    const { code } = (await waitForMessage(receiverWs, 'receiver.created')).payload;

    const senderReq = new Request('https://signaling.local/ws/session', {
      headers: { Upgrade: 'websocket' },
    });
    const senderRes = await worker.fetch(senderReq, env);
    const senderWs = senderRes.webSocket;
    const { sessionId } = (await waitForMessage(senderWs, 'session.created')).payload;

    senderWs.send(serializeMessage('session.addReceiver', { code }));
    const { joinToken } = (await waitForMessage(receiverWs, 'receiver.matched')).payload;

    const joinReq = new Request(`https://signaling.local/ws/join?sessionId=${sessionId}&joinToken=${joinToken}`, {
      headers: { Upgrade: 'websocket' },
    });
    const joinedReceiverWs = (await worker.fetch(joinReq, env)).webSocket;

    // Sender sends session.end
    senderWs.send(serializeMessage('session.end', {}));

    // Joined receiver should receive session.closed
    const closedMsg = await waitForMessage(joinedReceiverWs, 'session.closed');
    expect(closedMsg.payload.reason).toBe('sender_ended');
  });

  // 6. CAPS FLOW (TRD 4.2 & 15)
  it('covers CAPS flow: enforces maximum 10 receivers per session', async () => {
    const senderReq = new Request('https://signaling.local/ws/session', {
      headers: { Upgrade: 'websocket' },
    });
    const senderRes = await worker.fetch(senderReq, env);
    const senderWs = senderRes.webSocket;
    await waitForMessage(senderWs, 'session.created');

    // Simulate 10 receivers matched
    for (let i = 0; i < 10; i++) {
      const recvReq = new Request('https://signaling.local/ws/receiver', {
        headers: { Upgrade: 'websocket' },
      });
      const recvRes = await worker.fetch(recvReq, env);
      const { code } = (await waitForMessage(recvRes.webSocket, 'receiver.created')).payload;

      senderWs.send(serializeMessage('session.addReceiver', { code }));
      await waitForMessage(senderWs, 'session.receiverMatched');
    }

    // 11th receiver attempt must be rejected with SESSION_FULL
    const extraRecvReq = new Request('https://signaling.local/ws/receiver', {
      headers: { Upgrade: 'websocket' },
    });
    const extraRecvRes = await worker.fetch(extraRecvReq, env);
    const { code: extraCode } = (await waitForMessage(extraRecvRes.webSocket, 'receiver.created')).payload;

    senderWs.send(serializeMessage('session.addReceiver', { code: extraCode }));
    const capErr = await waitForMessage(senderWs, 'error');
    expect(capErr.payload.code).toBe(ERROR_CODES.SESSION_FULL);
  });

  // 7. OTP RESUME FLOW
  it('preserves receiver OTP code across disconnects and reloads with a resume token', async () => {
    // 1. Initial receiver connects
    const recvReq1 = new Request('https://signaling.local/ws/receiver', {
      headers: { Upgrade: 'websocket' },
    });
    const recvRes1 = await worker.fetch(recvReq1, env);
    const recvWs1 = recvRes1.webSocket;
    const { code: originalCode, expiresAt: originalExpiresAt, resumeToken } = (await waitForMessage(recvWs1, 'receiver.created')).payload;

    // Simulate page refresh / tab reload (close old socket)
    recvWs1.close();

    // 2. Receiver reconnects with resumeCode
    const recvReq2 = new Request(`https://signaling.local/ws/receiver?resumeCode=${originalCode}&resumeToken=${resumeToken}`, {
      headers: { Upgrade: 'websocket' },
    });
    const recvRes2 = await worker.fetch(recvReq2, env);
    const recvWs2 = recvRes2.webSocket;
    const { code: resumedCode, expiresAt: resumedExpiresAt } = (await waitForMessage(recvWs2, 'receiver.created')).payload;

    expect(resumedCode).toBe(originalCode);
    expect(resumedExpiresAt).toBe(originalExpiresAt);
  });

  // 8. BROADCAST MODE FLOW
  it('covers BROADCAST flow: sender creates broadcast code and receivers join using receiver.joinCode', async () => {
    // 1. Sender creates session
    const senderReq = new Request('https://signaling.local/ws/session', {
      headers: { Upgrade: 'websocket' },
    });
    const senderRes = await worker.fetch(senderReq, env);
    const senderWs = senderRes.webSocket;
    const { sessionId } = (await waitForMessage(senderWs, 'session.created')).payload;

    // 2. Sender requests broadcast code
    senderWs.send(serializeMessage('session.createBroadcast', {}));
    const broadcastMsg = await waitForMessage(senderWs, 'session.broadcastCreated');
    expect(broadcastMsg.payload.code).toBeDefined();
    expect(broadcastMsg.payload.code).toMatch(/^\d{6}$/);
    expect(broadcastMsg.payload.sessionId).toBe(sessionId);

    const broadcastCode = broadcastMsg.payload.code;

    // 3. First receiver connects and joins via broadcast code
    const recvReq1 = new Request('https://signaling.local/ws/receiver', {
      headers: { Upgrade: 'websocket' },
    });
    const recvRes1 = await worker.fetch(recvReq1, env);
    const recvWs1 = recvRes1.webSocket;
    await waitForMessage(recvWs1, 'receiver.created');

    const senderMatchPromise1 = waitForMessage(senderWs, 'session.receiverMatched');
    const recvMatchPromise1 = waitForMessage(recvWs1, 'receiver.matched');
    recvWs1.send(serializeMessage('receiver.joinCode', { code: broadcastCode }));

    const [senderMatched1, match1] = await Promise.all([senderMatchPromise1, recvMatchPromise1]);
    expect(match1.payload.sessionId).toBe(sessionId);
    expect(match1.payload.joinToken).toBeDefined();
    expect(senderMatched1.payload.receiverId).toBeDefined();

    // 4. Second receiver also joins via the same broadcast code
    const recvReq2 = new Request('https://signaling.local/ws/receiver', {
      headers: { Upgrade: 'websocket' },
    });
    const recvRes2 = await worker.fetch(recvReq2, env);
    const recvWs2 = recvRes2.webSocket;
    await waitForMessage(recvWs2, 'receiver.created');

    const senderMatchPromise2 = waitForMessage(senderWs, 'session.receiverMatched');
    const recvMatchPromise2 = waitForMessage(recvWs2, 'receiver.matched');
    recvWs2.send(serializeMessage('receiver.joinCode', { code: broadcastCode }));

    const [senderMatched2, match2] = await Promise.all([senderMatchPromise2, recvMatchPromise2]);
    expect(match2.payload.sessionId).toBe(sessionId);
    expect(match2.payload.joinToken).toBeDefined();
    expect(match2.payload.joinToken).not.toBe(match1.payload.joinToken);
    expect(senderMatched2.payload.receiverId).toBeDefined();
  });

  it('covers BROADCAST REGENERATE flow: regenerating code creates fresh code and invalidates old code', async () => {
    // 1. Sender connects and creates broadcast code
    const senderReq = new Request('https://signaling.local/ws/session?mode=files', {
      headers: { Upgrade: 'websocket' },
    });
    const senderRes = await worker.fetch(senderReq, env);
    const senderWs = senderRes.webSocket;
    const { sessionId } = (await waitForMessage(senderWs, 'session.created')).payload;

    senderWs.send(serializeMessage('session.createBroadcast', {}));
    const createdMsg1 = await waitForMessage(senderWs, 'session.broadcastCreated');
    const oldCode = createdMsg1.payload.code;

    // 2. First receiver joins via oldCode
    const recvReq1 = new Request('https://signaling.local/ws/receiver', {
      headers: { Upgrade: 'websocket' },
    });
    const recvRes1 = await worker.fetch(recvReq1, env);
    const recvWs1 = recvRes1.webSocket;
    await waitForMessage(recvWs1, 'receiver.created');

    const senderMatchPromise = waitForMessage(senderWs, 'session.receiverMatched');
    const recvMatchPromise = waitForMessage(recvWs1, 'receiver.matched');
    recvWs1.send(serializeMessage('receiver.joinCode', { code: oldCode }));
    await Promise.all([senderMatchPromise, recvMatchPromise]);

    // 3. Sender regenerates broadcast code
    senderWs.send(serializeMessage('session.regenerateBroadcast', {}));
    const createdMsg2 = await waitForMessage(senderWs, 'session.broadcastCreated');
    const newCode = createdMsg2.payload.code;
    expect(newCode).toBeDefined();
    expect(newCode).not.toBe(oldCode);

    // 4. Joining with oldCode is now rejected
    const recvReqOld = new Request('https://signaling.local/ws/receiver', {
      headers: { Upgrade: 'websocket' },
    });
    const recvResOld = await worker.fetch(recvReqOld, env);
    const recvWsOld = recvResOld.webSocket;
    await waitForMessage(recvWsOld, 'receiver.created');

    recvWsOld.send(serializeMessage('receiver.joinCode', { code: oldCode }));
    const oldCodeError = await waitForMessage(recvWsOld, 'error');
    expect(oldCodeError.payload.code).toBe(ERROR_CODES.OTP_EXPIRED);

    // 5. Joining with newCode succeeds
    const recvReqNew = new Request('https://signaling.local/ws/receiver', {
      headers: { Upgrade: 'websocket' },
    });
    const recvResNew = await worker.fetch(recvReqNew, env);
    const recvWsNew = recvResNew.webSocket;
    await waitForMessage(recvWsNew, 'receiver.created');

    const senderMatchPromise2 = waitForMessage(senderWs, 'session.receiverMatched');
    const recvMatchPromise2 = waitForMessage(recvWsNew, 'receiver.matched');
    recvWsNew.send(serializeMessage('receiver.joinCode', { code: newCode }));
    const [, matchNew] = await Promise.all([senderMatchPromise2, recvMatchPromise2]);
    expect(matchNew.payload.sessionId).toBe(sessionId);
  });

  it('covers BROADCAST CAP flow: enforces maximum 50 receivers per session', async () => {
    const senderReq = new Request('https://signaling.local/ws/session?mode=files', {
      headers: { Upgrade: 'websocket' },
    });
    const senderRes = await worker.fetch(senderReq, env);
    const senderWs = senderRes.webSocket;
    const { sessionId } = (await waitForMessage(senderWs, 'session.created')).payload;

    senderWs.send(serializeMessage('session.createBroadcast', {}));
    const { code } = (await waitForMessage(senderWs, 'session.broadcastCreated')).payload;

    // Simulate 50 active receivers already joined
    const sessionStub = env.SESSION.get(env.SESSION.idFromName(sessionId));
    for (let i = 0; i < 50; i++) {
      sessionStub.instance.receivers.set(`mock_recv_${i}`, {
        joinToken: `token_${i}`,
        socket: null,
        state: 'WAITING_ACCEPT',
      });
    }

    // 51st receiver attempts to join
    const res51 = await sessionStub.fetch(new Request('http://internal/join-broadcast-receiver', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        code,
        receiverId: 'mock_recv_51',
        joinToken: 'token_51',
      }),
    }));

    expect(res51.status).toBe(429);
    const body51 = await res51.json();
    expect(body51.success).toBe(false);
    expect(body51.error).toContain('max 50');
  });
});
