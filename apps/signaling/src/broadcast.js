import { ERROR_CODES } from '@onshare/protocol';
import { allocateCode, lookup, namespacedKey, readJsonObject, sendWsMessage } from './utils.js';
import { generateIceServers } from './turn.js';
import { createLogger } from './logger.js';

const log = createLogger('Broadcast');

export class Broadcast {
  constructor(session) {
    this.session = session;
    this.code = null;
    this.id = null;
    this.revision = 0;
  }

  async registerReceiver(request) {
    const body = await readJsonObject(request);
    const { receiverId, joinToken } = body;
    if (!receiverId || !joinToken) {
      return Response.json({ success: false, error: 'Missing receiverId or joinToken' }, { status: 400 });
    }
    if (!this.session.canJoin() || !this.session.senderSocket || !this.code || body.code !== this.code) {
      return Response.json({ success: false, error: 'Broadcast joining window has expired' }, { status: 410 });
    }
    if (this.session.receivers.size + this.session.pendingDirect >= this.session.maxBroadcastReceivers) {
      await this.expire();
      return Response.json({
        success: false,
        error: `Broadcast session full (max ${this.session.maxBroadcastReceivers} receivers reached)`,
      }, { status: 429 });
    }
    this.session.reserveReceiver(receiverId, joinToken);
    sendWsMessage(this.session.senderSocket, 'session.receiverMatched', {
      receiverId, iceServers: body.iceServers, broadcastId: this.id,
    });
    return Response.json({ success: true });
  }

  async create(msgId) {
    if (!this.session.canJoin()) {
      sendWsMessage(this.session.senderSocket, 'error', {
        code: ERROR_CODES.SESSION_EXPIRED,
        message: 'Session is not active',
      }, msgId);
      return;
    }

    if (!this.session.env?.OTP_ROOM) {
      sendWsMessage(this.session.senderSocket, 'error', {
        code: ERROR_CODES.INTERNAL_ERROR,
        message: 'OTP service unavailable',
      }, msgId);
      return;
    }

    const revision = ++this.revision;
    const sender = this.session.senderSocket;
    const iceServers = await generateIceServers(this.session.sessionId, this.session.env);
    if (revision !== this.revision || this.session.senderSocket !== sender) return;
    const expiresAt = this.session.joiningExpiresAt;
    const { code, response: registerRes } = await allocateCode(this.session.env.OTP_ROOM, this.session.workerNamespace, (room, candidate) =>
      room.fetch(new Request('http://internal/register-broadcast', {
        method: 'POST',
        body: JSON.stringify({ code: candidate, sessionId: this.session.sessionId, iceServers, expiresAt }),
      })));

    if (revision !== this.revision || this.session.senderSocket !== sender || !this.session.canJoin()) {
      if (registerRes.ok) await this.retire(code);
      return;
    }
    if (!registerRes.ok) {
      sendWsMessage(this.session.senderSocket, 'error', {
        code: ERROR_CODES.INTERNAL_ERROR,
        message: 'Failed to create broadcast room',
      }, msgId);
      return;
    }

    if (this.code) void this.retire(this.code);
    this.code = code;
    this.id = msgId;

    sendWsMessage(this.session.senderSocket, 'session.broadcastCreated', {
      code,
      sessionId: this.session.sessionId,
      expiresAt,
    }, msgId);
  }

  async retire(code) {
    const key = namespacedKey(code, this.session.workerNamespace);
    try {
      const room = lookup(this.session.env.OTP_ROOM, key);
      await room?.fetch(new Request('http://internal/expire', { method: 'POST', headers: { 'x-owner': this.session.sessionId } }));
    } catch (err) {
      log.warn('Failed to expire broadcast OTP room', err);
    }
  }

  async expire() {
    this.revision++;
    const code = this.code;
    this.code = null;
    this.id = null;
    if (code) await this.retire(code);
  }

  async regenerate(msgId) {
    if (this.session.sessionState !== 'ACTIVE') {
      sendWsMessage(this.session.senderSocket, 'error', {
        code: ERROR_CODES.SESSION_EXPIRED,
        message: 'Session is not active',
      }, msgId);
      return;
    }

    const sender = this.session.senderSocket;
    // 1. Expire old broadcast code in OTP room so no new receiver can use it
    const revision = this.revision + 1;
    await this.expire();

    // A subsequent invalidate must win even if retiring the old code took time.
    if (this.session.senderSocket === sender && this.revision === revision) {
      await this.create(msgId);
    }
  }
}
