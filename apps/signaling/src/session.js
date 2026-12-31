import { checkLimit, recordCodeFailure, rejectionPayload } from './limiter.js';
import { parseAndValidateMessage, ERROR_CODES } from '@onshare/protocol';
import { sendWsMessage, createWebSocketResponse, allocateCode, namespacedKey, lookup } from './utils.js';
import { generateIceServers } from './turn.js';
import { createLogger } from './logger.js';
import { MINUTE_MS, SERVICE_CONFIG } from './constants.js';

const log = createLogger('Session');
const { session } = SERVICE_CONFIG;

/**
 * Session Durable Object (TRD Section 4.3, 4.4, 5.1)
 * Holds sender socket and joined receiver sockets.
 * Relays SDP/ICE, manages caps, enforces session rate limits and timers.
 */
export class Session {
  constructor(state, env) {
    this.state = state;
    this.env = env;

    this.sessionId = null;
    this.senderToken = null;
    this.senderSocket = null;
    this.mode = 'files'; // 'files' | 'text'
    this.sessionState = 'CREATED'; // 'CREATED' | 'ACTIVE' | 'CLOSING' | 'CLOSED'

    // Receivers map: receiverId -> { joinToken, socket, state, matchedAt }
    this.receivers = new Map();
    this.cancelledJoins = new Map();
    this.pendingDirect = 0;

    // Session-level failed code attempts: max 5 per minute (TRD section 4.2)
    this.failedCodeAttempts = [];
    this.sessionLockoutUntil = 0;

    // Caps
    this.maxReceivers = session.maxReceivers; // Default cap 10, hard cap 20 (TRD 4.2)
    this.maxBroadcastReceivers = session.maxBroadcastReceivers; // Broadcast max 50 receivers

    // Timers
    this.validityMinutes = session.defaultValidityMinutes; // Default 60 minutes
    this.sessionTimeout = null;
    this.senderGraceTimeout = null;
    this.safetyTimeout = null;
    this.isJoiningExpired = false;
    this.joiningExpiresAt = 0;

    // Broadcast Mode
    this.broadcastCode = null;
    this.broadcastExpiresAt = 0;
    this.broadcastRevision = 0;

    // Buffer for early signaling messages (offers/ICE) arriving before receiver joins socket
    this.pendingSignals = new Map(); // receiverId -> Array<{ type, payload, id }>
  }

  canEvict() {
    return this.sessionState === 'CLOSED' || this.sessionState === 'CREATED';
  }

  async fetch(request) {
    const url = new URL(request.url);

    // Internal HTTP endpoint: inspect session status (useful for health and tests)
    if (url.pathname === '/status') {
      return Response.json({
        sessionId: this.sessionId,
        sessionState: this.sessionState,
        mode: this.mode,
        receiverCount: this.receivers.size,
        hasSender: !!this.senderSocket,
      });
    }

    // Internal HTTP endpoint: Broadcast receiver joined via OTP room
    if (url.pathname === '/join-broadcast-receiver') {
      const body = await request.json().catch((err) => {
        log.debug('Failed to parse session request body; using empty object', err);
        return {};
      });
      const { receiverId, joinToken } = body;
      if (!receiverId || !joinToken) {
        return Response.json({ success: false, error: 'Missing receiverId or joinToken' }, { status: 400 });
      }
      if (this.sessionState !== 'ACTIVE' || !this.senderSocket || !this.broadcastCode ||
          body.code !== this.broadcastCode || this.isJoiningExpired || Date.now() >= this.broadcastExpiresAt ||
          Date.now() >= this.joiningExpiresAt) {
        return Response.json({ success: false, error: 'Broadcast joining window has expired' }, { status: 410 });
      }
      if (this.receivers.size + this.pendingDirect >= this.maxBroadcastReceivers) {
        await this.expireBroadcastCode();
        return Response.json({
          success: false,
          error: `Broadcast session full (max ${this.maxBroadcastReceivers} receivers reached)`,
        }, { status: 429 });
      }
      this.reserveReceiver(receiverId, joinToken);
      sendWsMessage(this.senderSocket, 'session.receiverMatched', {
        receiverId, iceServers: body.iceServers, broadcastId: this.broadcastId,
      });
      return Response.json({ success: true });
    }

    // WebSocket upgrade
    if (request.headers.get('Upgrade') === 'websocket') {
      return this.handleWebSocketUpgrade(request);
    }

    return new Response('Not Found', { status: 404 });
  }

  async handleWebSocketUpgrade(request) {
    const url = new URL(request.url);
    const role = url.searchParams.get('role'); // 'sender' or 'receiver'
    const sessionId = url.searchParams.get('sessionId');
    const senderToken = url.searchParams.get('senderToken');
    const joinToken = url.searchParams.get('joinToken');

    if (role === 'sender') {
      const creating = url.searchParams.get('intent') === 'create';
      const authorized = creating
        ? this.sessionState === 'CREATED' && !this.sessionId && !senderToken
        : this.sessionState === 'ACTIVE' && this.sessionId === sessionId && senderToken && senderToken === this.senderToken;
      if (!authorized) return new Response('Invalid session credentials', { status: 401 });
    }

    // Platform WebSocket pair creation
    let client, server;
    if (this.env?.createWebSocketPair) {
      const pair = this.env.createWebSocketPair();
      client = pair[0];
      server = pair[1];
    } else if (typeof WebSocketPair !== 'undefined') {
      const pair = new WebSocketPair();
      client = pair[0];
      server = pair[1];
    } else {
      return new Response('WebSocketPair not supported', { status: 500 });
    }

    if (server.accept) {
      server.accept();
    }

    if (role === 'sender') {
      await this.setupSenderSocket(server, sessionId, url);
    } else if (role === 'receiver') {
      await this.setupReceiverSocket(server, sessionId, joinToken);
    } else {
      server.close(1008, 'Unknown role');
      return new Response('Invalid role', { status: 400 });
    }

    return createWebSocketResponse(client);
  }

  async setupSenderSocket(serverWs, sessionId, url) {
    this.limiterKey = url.searchParams.get('limiterKey');
    if (this.sessionId) {
      // Reconnected successfully
      if (this.senderGraceTimeout) {
        clearTimeout(this.senderGraceTimeout);
        this.senderGraceTimeout = null;
      }
      const old = this.senderSocket;
      this.senderSocket = serverWs;
      old?.close(1000, 'Replaced');
    } else {
      this.sessionId = sessionId;
      this.workerNamespace = url.searchParams.get('workerNamespace') || 'default';
      this.senderToken = crypto.randomUUID();
      this.senderSocket = serverWs;
      this.sessionState = 'ACTIVE';

      // Parse optional validity & mode from query
      const validityParam = Number(url.searchParams.get('validity'));
      if (validityParam && session.validityOptions.includes(validityParam)) {
        this.validityMinutes = validityParam;
      }
      this.joiningExpiresAt = Date.now() + this.validityMinutes * MINUTE_MS;
      const modeParam = url.searchParams.get('mode');
      if (modeParam === 'text' || modeParam === 'files') {
        this.mode = modeParam;
      }

      // Schedule session joining window expiry timer
      if (this.sessionTimeout) clearTimeout(this.sessionTimeout);
      this.sessionTimeout = setTimeout(() => {
        this.handleJoiningTimeout();
      }, this.validityMinutes * MINUTE_MS);
      this.sessionTimeout.unref?.();
    }

    serverWs.addEventListener('message', async (event) => {
      if (this.senderSocket !== serverWs || this.sessionState !== 'ACTIVE') return;
      try {
        const msg = parseAndValidateMessage(event.data);
        await this.handleSenderMessage(msg, serverWs);
      } catch (err) {
        log.warn('Failed to handle sender message', err, { sessionId: this.sessionId });
        sendWsMessage(serverWs, 'error', {
          code: ERROR_CODES.BAD_MESSAGE,
          message: err.message || 'Malformed message',
        });
      }
    });

    serverWs.addEventListener('close', () => {
      if (this.senderSocket !== serverWs) return;
      this.senderSocket = null;
      if (this.sessionState !== 'CLOSED') {
        // Start 60-second grace period for reconnect (TRD section 4.4)
        if (this.senderGraceTimeout) clearTimeout(this.senderGraceTimeout);
        this.senderGraceTimeout = setTimeout(() => {
          if (!this.senderSocket) {
            this.closeSession('sender_left');
          }
        }, session.senderGraceMs);
        this.senderGraceTimeout.unref?.();
      }
    });

    const iceServers = await generateIceServers(this.sessionId, this.env);
    if (this.senderSocket !== serverWs) return;
    sendWsMessage(serverWs, 'session.created', {
      sessionId: this.sessionId,
      senderToken: this.senderToken,
      iceServers,
    });
  }

  reserveReceiver(receiverId, joinToken) {
    const entry = { joinToken, socket: null, state: 'CONNECTING', matchedAt: Date.now() };
    this.receivers.set(receiverId, entry);
    entry.timer = setTimeout(() => {
      if (this.receivers.get(receiverId) === entry && !entry.socket) this.releaseReceiver(receiverId, 'timeout');
    }, session.reservationMs);
    entry.timer.unref?.();
  }

  releaseReceiver(receiverId, reason, bySender = false) {
    const entry = this.receivers.get(receiverId);
    if (!entry) return;
    this.receivers.delete(receiverId);
    this.pendingSignals.delete(receiverId);
    clearTimeout(entry.timer);
    const payload = { peerId: receiverId, reason };
    if (bySender) {
      // A sender can cancel between matching and the receiver opening /join.
      // Release the slot now, but let that join token retrieve the notice once.
      if (!entry.socket && reason === 'cancelled') {
        if (this.cancelledJoins.size >= this.maxBroadcastReceivers) {
          this.cancelledJoins.delete(this.cancelledJoins.keys().next().value);
        }
        this.cancelledJoins.set(entry.joinToken, { payload, expiresAt: Date.now() + session.reservationMs });
      }
      sendWsMessage(entry.socket, 'peer.left', payload);
      entry.socket?.close();
    } else {
      sendWsMessage(this.senderSocket, 'peer.left', payload);
    }
    if (this.isJoiningExpired && !this.hasActiveReceivers()) this.closeSession('session_expired');
  }

  async handleSenderMessage(msg, serverWs) {
    switch (msg.type) {
      case 'ping':
        sendWsMessage(serverWs, 'pong', {}, msg.id);
        break;

      case 'session.addReceiver': {
        const { code } = msg.payload;
        await this.handleAddReceiver(code, msg.id);
        break;
      }

      case 'session.createBroadcast': {
        await this.handleCreateBroadcast(msg.id);
        break;
      }

      case 'session.regenerateBroadcast': {
        await this.handleRegenerateBroadcast(msg.id);
        break;
      }

      case 'session.invalidateBroadcast': {
        await this.expireBroadcastCode();
        break;
      }

      case 'signal.offer':
      case 'signal.answer':
      case 'signal.ice': {
        const { to, payload } = msg.payload;
        const receiver = this.receivers.get(to);
        if (receiver) {
          const signalPayload = {
            to,
            from: 'sender',
            payload,
          };
          if (receiver.socket) {
            sendWsMessage(receiver.socket, msg.type, signalPayload, msg.id);
          } else {
            // Buffer early signal until receiver connects to /ws/join
            if (!this.pendingSignals.has(to)) {
              this.pendingSignals.set(to, []);
            }
            if (this.pendingSignals.get(to).length >= session.maxPendingSignals) {
              serverWs.close(1008, 'Too many pending signals');
              return;
            }
            this.pendingSignals.get(to).push({
              type: msg.type,
              payload: signalPayload,
              id: msg.id,
            });
          }
        } else {
          sendWsMessage(serverWs, 'error', {
            code: ERROR_CODES.PEER_UNREACHABLE,
            message: `Receiver ${to} is not reachable`,
          }, msg.id);
        }
        break;
      }

      case 'session.removeReceiver': {
        this.releaseReceiver(msg.payload.receiverId, msg.payload.reason || 'removed', true);
        break;
      }

      case 'session.end': {
        this.closeSession('sender_ended');
        break;
      }

      default:
        sendWsMessage(serverWs, 'error', {
          code: ERROR_CODES.BAD_MESSAGE,
          message: `Unhandled message type: ${msg.type}`,
        }, msg.id);
    }
  }

  async handleAddReceiver(code, msgId) {
    const now = Date.now();

    // 1. Check session state and joining window
    if (this.sessionState !== 'ACTIVE' || this.isJoiningExpired || (this.joiningExpiresAt && now > this.joiningExpiresAt)) {
      sendWsMessage(this.senderSocket, 'error', {
        code: ERROR_CODES.SESSION_EXPIRED,
        message: 'Session joining window has expired',
      }, msgId);
      return;
    }

    // 2. Check failed code rate limit: max 5 per minute per session (TRD 4.2)
    const oneMinAgo = now - session.failedCodeWindowMs;
    this.failedCodeAttempts = this.failedCodeAttempts.filter(t => t > oneMinAgo);

    if (this.sessionLockoutUntil > now) {
      const retryAfter = Math.ceil((this.sessionLockoutUntil - now) / 1000);
      sendWsMessage(this.senderSocket, 'error', {
        code: ERROR_CODES.RATE_LIMITED,
        message: 'Too many failed code attempts. Session locked temporarily.',
        retryAfter,
      }, msgId);
      return;
    }

    if (this.failedCodeAttempts.length + this.pendingDirect >= session.maxFailedCodeAttempts) {
      sendWsMessage(this.senderSocket, 'error', {
        code: ERROR_CODES.RATE_LIMITED,
        message: `Too many failed code attempts. Please wait ${session.failedCodeRetryAfterSeconds} seconds.`,
        retryAfter: session.failedCodeRetryAfterSeconds,
      }, msgId);
      return;
    }

    // 3. Check receiver cap: max 10 per session (TRD 4.2)
    if (this.receivers.size + this.pendingDirect >= this.maxReceivers) {
      sendWsMessage(this.senderSocket, 'error', {
        code: ERROR_CODES.SESSION_FULL,
        message: `Maximum receivers (${this.maxReceivers}) reached for this session`,
      }, msgId);
      return;
    }

    // 4. Contact OtpRoom to consume the code (TRD 5.1)
    if (!this.env?.OTP_ROOM) {
      sendWsMessage(this.senderSocket, 'error', {
        code: ERROR_CODES.OTP_INVALID,
        message: 'OTP Room service not available',
      }, msgId);
      return;
    }

    this.pendingDirect++;
    try {
      await this.consumeDirect(code, msgId, now, this.senderSocket);
    } finally {
      this.pendingDirect--;
    }
  }

  async consumeDirect(code, msgId, now, sender) {
    const key = this.limiterKey;
    const rejection = await checkLimit(this.env, key, 'add_receiver');
    if (rejection) {
      sendWsMessage(sender, 'error', await rejectionPayload(rejection), msgId);
      return;
    }
    const iceServers = await generateIceServers(this.sessionId, this.env);
    if (this.senderSocket !== sender || this.sessionState !== 'ACTIVE' || Date.now() >= this.joiningExpiresAt) return;
    const otpKey = namespacedKey(code, this.workerNamespace);
    const otpStub = lookup(this.env.OTP_ROOM, otpKey);

    const consumeResponse = otpStub ? await otpStub.fetch(new Request('http://internal/consume', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sessionId: this.sessionId,
        iceServers,
      }),
    })) : Response.json({ success: false }, { status: 404 });

    const result = await consumeResponse.json().catch((err) => {
      log.warn('Failed to parse OTP consume response', err, { sessionId: this.sessionId });
      return {};
    });

    if (this.sessionState !== 'ACTIVE' || this.senderSocket !== sender) return;
    if (!consumeResponse.ok || !result.success) {
      if (![400, 404, 410].includes(consumeResponse.status)) {
        sendWsMessage(sender, 'error', await rejectionPayload(consumeResponse), msgId);
        return;
      }
      this.failedCodeAttempts.push(now);
      await recordCodeFailure(this.env, key);
      if (this.senderSocket !== sender || this.sessionState !== 'ACTIVE') return;
      if (this.failedCodeAttempts.length >= session.maxFailedCodeAttempts) {
        this.sessionLockoutUntil = now + session.failedCodeLockoutMs;
        sendWsMessage(this.senderSocket, 'error', {
          code: ERROR_CODES.RATE_LIMITED,
          message: 'Too many failed code attempts. Session locked temporarily.',
          retryAfter: session.failedCodeRetryAfterSeconds,
        }, msgId);
        return;
      }
      sendWsMessage(this.senderSocket, 'error', {
        code: result.error || ERROR_CODES.OTP_INVALID,
        message: result.message || 'Invalid or expired code',
      }, msgId);
      return;
    }

    // 5. Code matched! Register receiver in session
    const { receiverId, joinToken } = result;
    this.reserveReceiver(receiverId, joinToken);

    // Notify sender of match with consistent iceServers
    sendWsMessage(this.senderSocket, 'session.receiverMatched', {
      receiverId,
      iceServers,
    }, msgId);
  }

  async handleCreateBroadcast(msgId) {
    if (this.sessionState !== 'ACTIVE' || this.isJoiningExpired || Date.now() >= this.joiningExpiresAt) {
      sendWsMessage(this.senderSocket, 'error', {
        code: ERROR_CODES.SESSION_EXPIRED,
        message: 'Session is not active',
      }, msgId);
      return;
    }

    if (!this.env?.OTP_ROOM) {
      sendWsMessage(this.senderSocket, 'error', {
        code: ERROR_CODES.INTERNAL_ERROR,
        message: 'OTP service unavailable',
      }, msgId);
      return;
    }

    const revision = ++this.broadcastRevision;
    const sender = this.senderSocket;
    const iceServers = await generateIceServers(this.sessionId, this.env);
    if (revision !== this.broadcastRevision || this.senderSocket !== sender) return;
    const expiresAt = this.joiningExpiresAt;
    const { code, response: registerRes } = await allocateCode(this.env.OTP_ROOM, this.workerNamespace, (room, candidate) =>
      room.fetch(new Request('http://internal/register-broadcast', {
        method: 'POST',
        body: JSON.stringify({ code: candidate, sessionId: this.sessionId, iceServers, expiresAt }),
      })));

    if (revision !== this.broadcastRevision || this.senderSocket !== sender || this.sessionState !== 'ACTIVE') {
      if (registerRes.ok) await this.retireBroadcast(code);
      return;
    }
    if (!registerRes.ok) {
      sendWsMessage(this.senderSocket, 'error', {
        code: ERROR_CODES.INTERNAL_ERROR,
        message: 'Failed to create broadcast room',
      }, msgId);
      return;
    }

    if (this.broadcastCode) void this.retireBroadcast(this.broadcastCode);
    this.broadcastCode = code;
    this.broadcastId = msgId;
    this.broadcastExpiresAt = expiresAt;

    sendWsMessage(this.senderSocket, 'session.broadcastCreated', {
      code,
      sessionId: this.sessionId,
      expiresAt,
    }, msgId);
  }

  async setupReceiverSocket(serverWs, sessionId, joinToken) {
    const cancelled = this.cancelledJoins.get(joinToken);
    if (cancelled && sessionId === this.sessionId && cancelled.expiresAt > Date.now()) {
      this.cancelledJoins.delete(joinToken);
      sendWsMessage(serverWs, 'peer.left', cancelled.payload);
      serverWs.close();
      return;
    }
    // Find receiver entry by joinToken
    let matchedReceiverId = null;
    let matchedEntry = null;

    for (const [rId, entry] of this.receivers.entries()) {
      if (entry.joinToken === joinToken) {
        matchedReceiverId = rId;
        matchedEntry = entry;
        break;
      }
    }

    if (!matchedEntry || this.sessionState !== 'ACTIVE' || sessionId !== this.sessionId) {
      sendWsMessage(serverWs, 'error', {
        code: ERROR_CODES.UNAUTHORIZED,
        message: 'Invalid join token',
      });
      serverWs.close();
      return;
    }

    // Link receiver socket
    clearTimeout(matchedEntry.timer);
    const old = matchedEntry.socket;
    matchedEntry.socket = serverWs;
    old?.close(1000, 'Replaced');
    matchedEntry.state = 'WAITING_ACCEPT';

    // Flush any pending signals buffered for this receiver
    const pending = this.pendingSignals.get(matchedReceiverId);
    if (pending && pending.length > 0) {
      for (const p of pending) {
        sendWsMessage(serverWs, p.type, p.payload, p.id);
      }
      this.pendingSignals.delete(matchedReceiverId);
    }

    const isCurrent = () => this.receivers.get(matchedReceiverId) === matchedEntry && matchedEntry.socket === serverWs;
    serverWs.addEventListener('message', (event) => {
      if (!isCurrent() || this.sessionState !== 'ACTIVE') return;
      try {
        const msg = parseAndValidateMessage(event.data);

        switch (msg.type) {
          case 'session.leave':
            this.releaseReceiver(matchedReceiverId, msg.payload.reason);
            serverWs.close();
            break;

          case 'ping':
            sendWsMessage(serverWs, 'pong', {}, msg.id);
            break;

          case 'signal.offer':
          case 'signal.answer':
          case 'signal.ice': {
            // Forward signal to sender
            if (this.senderSocket) {
              sendWsMessage(this.senderSocket, msg.type, {
                to: 'sender',
                from: matchedReceiverId,
                payload: msg.payload.payload,
              }, msg.id);
            }
            break;
          }

          default:
            sendWsMessage(serverWs, 'error', {
              code: ERROR_CODES.BAD_MESSAGE,
              message: `Unhandled receiver message: ${msg.type}`,
            }, msg.id);
        }
      } catch (err) {
        log.warn('Failed to handle receiver message', err, {
          sessionId: this.sessionId,
          receiverId: matchedReceiverId,
        });
        sendWsMessage(serverWs, 'error', {
          code: ERROR_CODES.BAD_MESSAGE,
          message: err.message || 'Malformed message',
        });
      }
    });

    serverWs.addEventListener('close', () => {
      if (isCurrent()) this.releaseReceiver(matchedReceiverId, 'disconnected');
    });
  }

  hasActiveReceivers() {
    for (const [, entry] of this.receivers.entries()) {
      if (entry.socket && entry.socket.readyState === 1) {
        return true;
      }
      if (entry.state === 'CONNECTING' || entry.state === 'WAITING_ACCEPT') {
        return true;
      }
    }
    return false;
  }

  async retireBroadcast(code) {
    const key = namespacedKey(code, this.workerNamespace);
    try {
      const room = lookup(this.env.OTP_ROOM, key);
      await room?.fetch(new Request('http://internal/expire', { method: 'POST', headers: { 'x-owner': this.sessionId } }));
    } catch (err) {
      log.warn('Failed to expire broadcast OTP room', err);
    }
  }

  async expireBroadcastCode() {
    this.broadcastRevision++;
    const code = this.broadcastCode;
    this.broadcastCode = null;
    this.broadcastId = null;
    if (code) await this.retireBroadcast(code);
  }

  async handleRegenerateBroadcast(msgId) {
    if (this.sessionState !== 'ACTIVE') {
      sendWsMessage(this.senderSocket, 'error', {
        code: ERROR_CODES.SESSION_EXPIRED,
        message: 'Session is not active',
      }, msgId);
      return;
    }

    const sender = this.senderSocket;
    // 1. Expire old broadcast code in OTP room so no new receiver can use it
    const revision = this.broadcastRevision + 1;
    await this.expireBroadcastCode();

    // A subsequent invalidate must win even if retiring the old code took time.
    if (this.senderSocket === sender && this.broadcastRevision === revision) {
      await this.handleCreateBroadcast(msgId);
    }
  }

  async handleJoiningTimeout() {
    this.isJoiningExpired = true;

    // Expire broadcast room in OTP_ROOM so no new receivers can use code
    await this.expireBroadcastCode();

    // If there are still active receivers transferring, keep session alive
    if (this.hasActiveReceivers()) {
      // Set safety backstop timer (120 minutes) to prevent leaks if connections hang
      if (this.safetyTimeout) clearTimeout(this.safetyTimeout);
      this.safetyTimeout = setTimeout(() => {
        this.closeSession('session_expired');
      }, session.safetyBackstopMs);
      this.safetyTimeout?.unref?.();
    } else {
      this.closeSession('session_expired');
    }
  }

  closeSession(reason = 'closed') {
    if (this.sessionState === 'CLOSED') return;
    this.sessionState = 'CLOSED';
    this.senderToken = null;
    this.isJoiningExpired = true;
    void this.expireBroadcastCode();

    if (this.sessionTimeout) {
      clearTimeout(this.sessionTimeout);
      this.sessionTimeout = null;
    }
    if (this.senderGraceTimeout) {
      clearTimeout(this.senderGraceTimeout);
      this.senderGraceTimeout = null;
    }
    if (this.safetyTimeout) {
      clearTimeout(this.safetyTimeout);
      this.safetyTimeout = null;
    }

    // Notify sender
    if (this.senderSocket) {
      sendWsMessage(this.senderSocket, 'session.closed', { reason });
      try {
        this.senderSocket.close();
      } catch (err) {
        log.debug('Failed to close sender socket', err, { sessionId: this.sessionId });
      }
      this.senderSocket = null;
    }

    // Notify all receivers
    for (const [, entry] of this.receivers.entries()) {
      clearTimeout(entry.timer);
      if (entry.socket) {
        sendWsMessage(entry.socket, 'session.closed', { reason });
        try {
          entry.socket.close();
        } catch (err) {
          log.debug('Failed to close receiver socket during session close', err, {
            sessionId: this.sessionId,
          });
        }
      }
    }
    this.receivers.clear();
    this.cancelledJoins.clear();
    this.pendingSignals.clear();
  }
}
