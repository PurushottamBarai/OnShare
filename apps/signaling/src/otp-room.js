import { parseAndValidateMessage, ERROR_CODES } from '@onshare/protocol';
import { sendWsMessage, createWebSocketResponse } from './utils.js';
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
    this.workerNamespace = (typeof process !== 'undefined' && process.env?.TEST_WORKER_INDEX) || 'default';
  }

  async fetch(request) {
    const url = new URL(request.url);

    // 1. Internal HTTP endpoint: Check if code is available for allocation
    if (url.pathname === '/claim-check') {
      const now = Date.now();
      const isAvailable = (
        this.roomState === 'IDLE' ||
        this.roomState === 'CANCELLED' ||
        this.roomState === 'EXPIRED' ||
        (this.expiresAt && now > this.expiresAt)
      );
      return Response.json({ available: isAvailable });
    }

    // 1b. Internal HTTP endpoint: Check if code can be resumed
    if (url.pathname === '/resume-check') {
      const now = Date.now();
      const canResume = (
        (this.roomState === 'WAITING' || this.roomState === 'IDLE' || this.roomState === 'DISCONNECTED') &&
        (this.expiresAt ? now < this.expiresAt : true)
      );
      return Response.json({ canResume, expiresAt: this.expiresAt });
    }

    if (url.pathname === '/expire') {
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
      const body = await request.json().catch((err) => { log.debug('Failed to parse OTP request body; using empty object', err); return {}; });
      this.isBroadcast = true;
      this.code = body.code;
      this.broadcastSessionId = body.sessionId;
      this.broadcastIceServers = body.iceServers || [];
      this.roomState = 'WAITING';
      this.expiresAt = body.expiresAt || (Date.now() + otp.defaultBroadcastExpiryMs);
      return Response.json({ success: true });
    }

    // 2. Internal HTTP endpoint: Session consumes code
    if (url.pathname === '/consume') {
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

      if (this.isBroadcast) {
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

      const body = await request.json().catch((err) => { log.debug('Failed to parse OTP request body; using empty object', err); return {}; });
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
    const ns = url.searchParams.get('workerNamespace');
    if (ns) this.workerNamespace = ns;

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

    this.setupReceiverSocket(server, code);

    return createWebSocketResponse(client);
  }

  setupReceiverSocket(serverWs, code) {
    if (this.disconnectTimeout) {
      clearTimeout(this.disconnectTimeout);
      this.disconnectTimeout = null;
    }

    // If there was an existing receiver socket, clean it up
    if (this.receiverSocket && this.receiverSocket !== serverWs) {
      try {
        this.receiverSocket.close();
      } catch (err) {
        log.debug('Failed to close previous receiver socket', err);
      }
    }

    const now = Date.now();
    const isResuming = (this.code === code && this.expiresAt > now);

    this.receiverSocket = serverWs;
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
        try {
          this.receiverSocket?.close();
        } catch (err) {
          log.debug('Failed to close expired receiver socket', err);
        }
      }
    }, remainingMs);
    this.expiryTimeout?.unref?.();

    serverWs.addEventListener('message', async (event) => {
      try {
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

          case 'receiver.joinCode': {
            const targetCode = msg.payload?.code;
            if (!targetCode) {
              sendWsMessage(serverWs, 'error', {
                code: ERROR_CODES.BAD_MESSAGE,
                message: 'Missing code',
              }, msg.id);
              break;
            }

            const namespace = this.workerNamespace || 'default';
            const otpKey = namespace !== 'default' ? `${namespace}:${targetCode}` : targetCode;
            const targetOtpStub = this.env?.OTP_ROOM?.get(this.env.OTP_ROOM.idFromName(otpKey));

            if (!targetOtpStub) {
              sendWsMessage(serverWs, 'error', {
                code: ERROR_CODES.OTP_INVALID,
                message: 'OTP service unavailable',
              }, msg.id);
              break;
            }

            const consumeRes = await targetOtpStub.fetch(new Request('http://internal/consume', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                sessionId: 'lookup',
              }),
            }));

            const consumeData = await consumeRes.json().catch((err) => { log.warn('Failed to parse OTP consume response', err); return {}; });

            if (!consumeRes.ok || !consumeData.success) {
              sendWsMessage(serverWs, 'error', {
                code: consumeData.error || ERROR_CODES.OTP_INVALID,
                message: consumeData.message || 'Invalid or expired code',
              }, msg.id);
              break;
            }

            const { sessionId, joinToken, receiverId, iceServers } = consumeData;

            // Notify target session that a receiver joined
            const sessionStub = this.env?.SESSION?.get(this.env.SESSION.idFromName(sessionId));
            if (sessionStub) {
              await sessionStub.fetch(new Request('http://internal/join-broadcast-receiver', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ receiverId, joinToken }),
              })).catch((err) => { log.error('Failed to notify session of broadcast receiver join', err, { sessionId }); });
            }

            sendWsMessage(serverWs, 'receiver.matched', {
              sessionId,
              joinToken,
              iceServers: iceServers || [],
            }, msg.id);
            break;
          }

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
