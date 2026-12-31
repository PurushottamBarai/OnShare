import { createBroadcastJoin } from './broadcast-join.js';
import { parseAndValidateMessage, ERROR_CODES } from '@onshare/protocol';
import { acceptSocketPair, closeSocket, readJsonObject, sendWsMessage, createWebSocketResponse } from './utils.js';
import { createLogger } from './logger.js';
import { SERVICE_CONFIG } from './constants.js';

const log = createLogger('OtpRoom');
const { otp } = SERVICE_CONFIG;

/**
 * OtpRoom Durable Object (TRD Section 4.1 & 5.1)
 * Named by the 6-digit code.
 * Holds the waiting receiver's socket, handles expiry, and coordinates atomic consumption.
 */
export class OtpRoom {
  constructor(state, env) {
    this.state = state;
    this.env = env;

    this.receiverSocket = null;
    this.code = null;
    this.expiresAt = 0;
    this.roomState = 'IDLE'; // 'IDLE' | 'WAITING' | 'MATCHED' | 'EXPIRED' | 'CANCELLED'
    this.receiverId = null;
    this.expiryTimeout = null;
    this.disconnectTimeout = null;

    // Broadcast room support
    this.isBroadcast = false;
    this.broadcastSessionId = null;
    this.broadcastIceServers = [];
    this.workerNamespace = 'default';
  }

  canEvict(now) {
    return ['CANCELLED', 'EXPIRED', 'MATCHED'].includes(this.roomState) || now >= this.expiresAt;
  }

  dispose() {
    clearTimeout(this.expiryTimeout);
    clearTimeout(this.disconnectTimeout);
    this.roomState = 'EXPIRED';
    closeSocket(this.receiverSocket);
    this.receiverSocket = null;
  }

  claim(code) {
    if (this.expiresAt > Date.now() && !['EXPIRED', 'CANCELLED', 'IDLE'].includes(this.roomState)) return false;
    clearTimeout(this.expiryTimeout);
    clearTimeout(this.disconnectTimeout);
    const old = this.receiverSocket;
    this.receiverSocket = null;
    closeSocket(old);
    this.receiverId = this.resumeToken = this.broadcastSessionId = null;
    this.broadcastIceServers = [];
    this.isBroadcast = false;
    this.code = code;
    this.roomState = 'WAITING';
    return true;
  }

  async fetch(request) {
    const url = new URL(request.url);

    if (url.pathname === '/expire') {
      const owner = request.headers.get('x-owner');
      if (owner && owner !== this.broadcastSessionId) return new Response(null, { status: 409 });
      this.roomState = 'EXPIRED';
      this.expiresAt = Date.now() - 1000;
      if (this.receiverSocket) {
        sendWsMessage(this.receiverSocket, 'error', {
          code: ERROR_CODES.OTP_EXPIRED,
          message: 'Code has expired',
        });
      }
      return Response.json({ success: true, expired: true });
    }

    // 1c. Internal HTTP endpoint: Register broadcast room created by sender
    if (url.pathname === '/register-broadcast') {
      const body = await readJsonObject(request);
      if (!this.claim(body.code)) return new Response(null, { status: 409 });
      this.isBroadcast = true;
      this.code = body.code;
      this.broadcastSessionId = body.sessionId;
      this.broadcastIceServers = body.iceServers || [];
      this.roomState = 'WAITING';
      this.expiresAt = body.expiresAt || (Date.now() + otp.defaultBroadcastExpiryMs);
      return Response.json({ success: true });
    }

    // 2. Internal HTTP endpoint: Session consumes code
    if (url.pathname === '/consume' || url.pathname === '/join-broadcast') {
      // Read first so there is no yield between the live checks and MATCHED.
      const broadcast = url.pathname === '/join-broadcast';
      const body = broadcast ? {} : await readJsonObject(request);
      const now = Date.now();

      if (this.roomState === 'EXPIRED' || (this.expiresAt && now > this.expiresAt)) {
        this.roomState = 'EXPIRED';
        if (this.receiverSocket) {
          sendWsMessage(this.receiverSocket, 'error', {
            code: ERROR_CODES.OTP_EXPIRED,
            message: 'Code has expired',
          });
        }
        return Response.json({
          success: false,
          error: ERROR_CODES.OTP_EXPIRED,
          message: 'Code has expired',
        }, { status: 410 });
      }

      if (broadcast !== this.isBroadcast || this.roomState !== 'WAITING') {
        return Response.json({ success: false, error: ERROR_CODES.OTP_INVALID }, { status: 400 });
      }
      if (broadcast) {
        // Multi-use broadcast code: generate a new joinToken and receiverId each time
        const joinToken = crypto.randomUUID();
        const receiverId = `recv_${crypto.randomUUID().slice(0, 8)}`;
        return Response.json({
          success: true,
          receiverId,
          joinToken,
          sessionId: this.broadcastSessionId,
          iceServers: this.broadcastIceServers,
          isBroadcast: true,
        });
      }

      if (this.roomState !== 'WAITING' || !this.receiverSocket) {
        return Response.json({
          success: false,
          error: ERROR_CODES.OTP_INVALID,
          message: 'Code is not active or has already been used',
        }, { status: 400 });
      }

      const { sessionId, iceServers } = body;

      if (!sessionId) {
        return Response.json({
          success: false,
          error: ERROR_CODES.BAD_MESSAGE,
          message: 'Missing sessionId',
        }, { status: 400 });
      }

      // Mark matched atomically (single use)
      this.roomState = 'MATCHED';
      if (this.expiryTimeout) {
        clearTimeout(this.expiryTimeout);
        this.expiryTimeout = null;
      }

      const joinToken = crypto.randomUUID();
      const receiverId = this.receiverId || `recv_${crypto.randomUUID().slice(0, 8)}`;

      // Tell the waiting receiver it has matched
      sendWsMessage(this.receiverSocket, 'receiver.matched', {
        sessionId,
        joinToken,
        iceServers: iceServers || [],
      });

      return Response.json({
        success: true,
        receiverId,
        joinToken,
      });
    }

    // 3. WebSocket connection for the waiting receiver
    if (request.headers.get('Upgrade') === 'websocket') {
      return this.handleReceiverWebSocket(request);
    }

    return new Response('Not Found', { status: 404 });
  }

  handleReceiverWebSocket(request) {
    const url = new URL(request.url);
    const code = url.searchParams.get('code') || this.code;
    const resuming = url.searchParams.has('resumeCode');
    if (resuming) {
      if (this.isBroadcast || !['WAITING', 'DISCONNECTED'].includes(this.roomState) ||
          this.expiresAt <= Date.now() || !this.resumeToken || this.resumeToken !== url.searchParams.get('resumeToken')) {
        return new Response('Invalid resume token', { status: 401 });
      }
    } else if (!this.claim(code)) {
      return new Response('Occupied', { status: 409 });
    }
    const ns = url.searchParams.get('workerNamespace');
    if (ns) this.workerNamespace = ns;

    const pair = acceptSocketPair(this.env);
    if (!pair) return new Response('WebSocketPair not supported', { status: 500 });
    const { client, server } = pair;

    this.setupReceiverSocket(server, code, resuming, url.searchParams.get('limiterKey'));

    return createWebSocketResponse(client);
  }

  setupReceiverSocket(serverWs, code, isResuming, limiterKey) {
    if (this.disconnectTimeout) {
      clearTimeout(this.disconnectTimeout);
      this.disconnectTimeout = null;
    }

    // If there was an existing receiver socket, clean it up
    const previous = this.receiverSocket;
    this.receiverSocket = serverWs;
    if (previous && previous !== serverWs) {
      closeSocket(previous);
    }

    const now = Date.now();
    if (!isResuming) this.resumeToken = crypto.randomUUID();

    this.code = code;
    this.roomState = 'WAITING';
    if (!this.receiverId || !isResuming) {
      this.receiverId = `recv_${crypto.randomUUID().slice(0, 8)}`;
    }

    // 10 minutes validity - retain remaining time if resuming, otherwise set new 10 min
    if (!isResuming || !this.expiresAt) {
      this.expiresAt = now + otp.receiverValidityMs;
    }

    // Send receiver.created
    sendWsMessage(serverWs, 'receiver.created', {
      code: this.code,
      resumeToken: this.resumeToken,
      expiresAt: this.expiresAt,
    });

    // Schedule expiry timer
    if (this.expiryTimeout) {
      clearTimeout(this.expiryTimeout);
    }
    const remainingMs = Math.max(otp.minExpiryMs, this.expiresAt - now);
    this.expiryTimeout = setTimeout(() => {
      if (this.roomState === 'WAITING' || this.roomState === 'DISCONNECTED') {
        this.roomState = 'EXPIRED';
        sendWsMessage(this.receiverSocket, 'error', {
          code: ERROR_CODES.OTP_EXPIRED,
          message: 'Receiver code expired after 10 minutes',
        });
        closeSocket(this.receiverSocket);
      }
    }, remainingMs);
    this.expiryTimeout?.unref?.();

    const joinBroadcast = createBroadcastJoin(this, serverWs, limiterKey);
    serverWs.addEventListener('message', async (event) => {
      try {
        if (serverWs !== this.receiverSocket) return;
        const msg = parseAndValidateMessage(event.data);

        switch (msg.type) {
          case 'ping':
            sendWsMessage(serverWs, 'pong', {}, msg.id);
            break;

          case 'receiver.regenerate':
            // Invalidate old code and notify caller
            this.roomState = 'CANCELLED';
            if (this.expiryTimeout) {
              clearTimeout(this.expiryTimeout);
              this.expiryTimeout = null;
            }
            if (this.disconnectTimeout) {
              clearTimeout(this.disconnectTimeout);
              this.disconnectTimeout = null;
            }
            sendWsMessage(serverWs, 'error', {
              code: 'CODE_REGENERATED',
              message: 'Code invalidated; create a new receiver code',
            });
            break;

          case 'receiver.joinCode':
            await joinBroadcast(msg);
            break;

          default:
            // Unexpected messages on OTP socket
            sendWsMessage(serverWs, 'error', {
              code: ERROR_CODES.BAD_MESSAGE,
              message: `Unexpected message type in OtpRoom: ${msg.type}`,
            }, msg.id);
        }
      } catch (err) {
        log.warn('Failed to handle OTP room message', err, { code: this.code });
        sendWsMessage(serverWs, 'error', {
          code: ERROR_CODES.BAD_MESSAGE,
          message: err.message || 'Malformed message',
        });

      }
    });

    serverWs.addEventListener('close', () => {
      if (this.receiverSocket === serverWs) {
        this.receiverSocket = null;
        if (this.roomState === 'WAITING') {
          this.roomState = 'DISCONNECTED';
          if (this.disconnectTimeout) {
            clearTimeout(this.disconnectTimeout);
          }
          this.disconnectTimeout = setTimeout(() => {
            if (this.roomState === 'DISCONNECTED') {
              this.roomState = 'CANCELLED';
              if (this.expiryTimeout) {
                clearTimeout(this.expiryTimeout);
                this.expiryTimeout = null;
              }
            }
          }, otp.disconnectGraceMs);
          this.disconnectTimeout?.unref?.();
        }
      }
    });
  }
}
