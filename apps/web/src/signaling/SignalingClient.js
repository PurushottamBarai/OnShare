import { createMessage, parseAndValidateMessage, serializeMessage } from '@onshare/protocol';
import { createLogger } from '../utils/logger.js';
import { APP_CONFIG } from '../config.js';

const log = createLogger('SignalingClient');
const { signaling } = APP_CONFIG;

export class SignalingClient {
  constructor(options = {}) {
    this.baseUrl = options.baseUrl || this.getDefaultSignalingUrl();
    this.role = null;
    this.socket = null;
    this.joinSocket = null;
    this.listeners = new Map();

    this.sessionId = null;
    this.senderToken = null;
    this.iceServers = [];

    this.reconnectAttempts = 0;
    this.maxReconnectAttempts = signaling.maxReconnectAttempts;
    this.reconnectTimer = null;
    this.heartbeatInterval = null;
    this.missedHeartbeats = 0;
    this.isManualClose = false;
    this.pendingMessages = [];
    this.broadcastId = null;
  }

  getDefaultSignalingUrl() {
    if (typeof window === 'undefined') return 'ws://127.0.0.1:8787/ws';
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    if (import.meta.env?.VITE_SIGNALING_URL) {
      return import.meta.env.VITE_SIGNALING_URL;
    }
    if (window.location.port === '3000' || window.location.port === '5173') {
      return `${proto}//127.0.0.1:8787/ws`;
    }
    const host = window.location.host;
    return `${proto}//${host}/ws`;
  }

  on(event, callback) {
    if (!this.listeners.has(event)) {
      this.listeners.set(event, new Set());
    }
    this.listeners.get(event).add(callback);
    return () => this.listeners.get(event)?.delete(callback);
  }

  emit(event, data) {
    const handlers = this.listeners.get(event);
    if (handlers) {
      handlers.forEach(fn => {
        try {
          fn(data);
        } catch (err) {
          log.error('Signaling event listener threw', err, { event });
        }
      });
    }
  }

  onSenderEnd(handler) {
    this.on('session.closed', handler);
    this.on('close', event => {
      if (!this.senderToken || [1000, 1008].includes(event.code)) handler();
    });
    this.on('error', ({ code }) => {
      if (['RECONNECT_FAILED', 'CONNECTION_ERROR', 'UNAUTHORIZED'].includes(code)) handler();
    });
  }

  getWorkerIndex() {
    if (typeof window !== 'undefined') {
      return (
        window.__TEST_WORKER_INDEX__ ||
        new URLSearchParams(window.location.search).get('workerIndex') ||
        (document.cookie.match(/(?:^|;\s*)test_worker_index=([^;]+)/)?.[1]) ||
        ''
      );
    }
    return '';
  }

  connectReceiver(options = {}) {
    this.role = 'receiver';
    this.isManualClose = false;
    const params = new URLSearchParams();
    const workerIndex = this.getWorkerIndex();
    if (workerIndex) {
      params.set('workerIndex', workerIndex);
    }
    if (options.resumeCode && options.resumeToken) {
      params.set('resumeToken', options.resumeToken);
      params.set('resumeCode', options.resumeCode);
    }
    const query = params.toString() ? `?${params.toString()}` : '';
    const url = `${this.baseUrl}/receiver${query}`;
    this.openSocket(url);
  }

  connectSender(options = {}) {
    this.role = 'sender';
    this.isManualClose = false;
    const params = new URLSearchParams();
    if (options.validity) params.set('validity', String(options.validity));
    if (options.mode) params.set('mode', options.mode);
    if (this.sessionId && this.senderToken) {
      params.set('sessionId', this.sessionId);
      params.set('senderToken', this.senderToken);
    }
    const workerIndex = this.getWorkerIndex();
    if (workerIndex) {
      params.set('workerIndex', workerIndex);
    }
    const url = `${this.baseUrl}/session?${params.toString()}`;
    this.openSocket(url);
  }

  openSocket(url) {
    if (this.socket) {
      this.cleanSocket(this.socket);
    }

    try {
      this.socket = new WebSocket(url);
    } catch {
      log.error('Failed to open signaling socket', null, { role: this.role });
      this.emit('error', { code: 'CONNECTION_ERROR', message: 'WebSocket connection failed' });
      return;
    }

    const socket = this.socket;
    socket.addEventListener('open', () => {
      if (this.socket !== socket) return;
      this.startHeartbeat();
      this.emit('open');

      while (this.pendingMessages.length > 0) {
        const raw = this.pendingMessages.shift();
        try {
          this.socket.send(raw);
        } catch (err) {
          log.warn('Failed to flush queued signaling message', err);
        }
      }
    });

    socket.addEventListener('message', (event) => {
      if (this.socket !== socket) return;
      this.handleIncomingMessage(event.data);
    });

    socket.addEventListener('close', (event) => {
      if (this.socket !== socket) return;
      this.stopHeartbeat();
      this.emit('close', event);
      if (!this.isManualClose && this.role === 'sender' && this.senderToken && ![1000, 1008].includes(event.code)) {
        this.scheduleReconnect();
      }
    });

    socket.addEventListener('error', () => {
      if (this.socket !== socket) return;
      log.warn('Signaling socket error', null, { role: this.role });
      this.emit('error', { code: 'SOCKET_ERROR', message: 'WebSocket connection failed' });
    });
  }

  handleIncomingMessage(rawData) {
    try {
      const msg = parseAndValidateMessage(rawData);

      switch (msg.type) {
        case 'ping':
          this.send('pong', {});
          break;

        case 'pong':
          this.missedHeartbeats = 0;
          break;

        case 'session.created':
          this.reconnectAttempts = 0;
          this.sessionId = msg.payload.sessionId;
          this.senderToken = msg.payload.senderToken;
          this.iceServers = msg.payload.iceServers;
          this.emit('session.created', msg.payload);
          break;

        case 'receiver.created':
          this.emit('receiver.created', msg.payload);
          break;

        case 'session.broadcastCreated':
          if (msg.id !== this.broadcastId) return;
          this.emit('session.broadcastCreated', msg.payload);
          break;

        case 'receiver.matched':
          this.sessionId = msg.payload.sessionId;
          this.iceServers = msg.payload.iceServers;
          this.emit('receiver.matched', msg.payload);
          if (!this.isManualClose) this.joinSession(msg.payload.sessionId, msg.payload.joinToken);
          break;

        case 'session.receiverMatched':
          if (msg.payload.broadcastId && msg.payload.broadcastId !== this.broadcastId) {
            this.removeReceiver(msg.payload.receiverId);
            return;
          }
          if (msg.payload?.iceServers && Array.isArray(msg.payload.iceServers) && msg.payload.iceServers.length > 0) {
            this.iceServers = msg.payload.iceServers;
          }
          this.emit('session.receiverMatched', msg.payload);
          break;

        case 'signal.offer':
        case 'signal.answer':
        case 'signal.ice':
          this.emit('signal', msg);
          break;

        case 'peer.left':
          this.emit('peer.left', msg.payload);
          break;

        case 'session.closed':
          this.isManualClose = true;
          this.senderToken = null;
          this.emit('session.closed', msg.payload);
          break;

        case 'error':
          this.emit('error', msg.payload);
          break;

        default:
          this.emit('message', msg);
      }
    } catch (err) {
      log.error('Failed to parse signaling message', err);
      this.emit('error', { code: 'BAD_MESSAGE', message: err.message });
    }
  }

  joinSession(sessionId, joinToken) {
    if (this.joinSocket) {
      this.cleanSocket(this.joinSocket);
      this.joinSocket = null;
    }
    if (!this.pendingJoinMessages) this.pendingJoinMessages = [];
    const workerIndex = this.getWorkerIndex();
    const workerParam = workerIndex ? `&workerIndex=${workerIndex}` : '';
    const url = `${this.baseUrl}/join?sessionId=${sessionId}&joinToken=${joinToken}${workerParam}`;
    try {
      this.joinSocket = new WebSocket(url);
    } catch {
      log.error('Failed to open join socket', null, { role: this.role });
      this.emit('error', { code: 'CONNECTION_ERROR', message: 'WebSocket connection failed' });
      return;
    }

    const joined = this.joinSocket;
    joined.addEventListener('open', () => {
      if (this.joinSocket !== joined) return;
      while (this.pendingJoinMessages && this.pendingJoinMessages.length > 0) {
        const raw = this.pendingJoinMessages.shift();
        try {
          this.joinSocket.send(raw);
        } catch (err) {
          log.warn('Failed to flush queued join message', err);
        }
      }
      this.emit('joined', { sessionId, joinToken });
    });

    joined.addEventListener('message', (event) => {
      if (this.joinSocket !== joined) return;
      try {
        const msg = parseAndValidateMessage(event.data);
        if (msg.type === 'signal.offer' || msg.type === 'signal.answer' || msg.type === 'signal.ice') {
          this.emit('signal', msg);
        } else if (msg.type === 'peer.left' || msg.type === 'session.closed') {
          this.emit(msg.type, msg.payload);
        } else if (msg.type === 'error') {
          this.emit('error', msg.payload);
        }
      } catch (err) {
        log.error('Failed to parse join signaling message', err);
        this.emit('error', { code: 'BAD_MESSAGE', message: err.message });
      }
    });

    joined.addEventListener('close', (event) => {
      if (this.joinSocket !== joined) return;
      this.joinSocket = null;
      this.emit('joinClose', event);
    });
  }

  send(type, payload = {}, id = null) {
    const isOtpType = typeof type === 'string' && type.startsWith('receiver.');
    const isReceiverJoined = !isOtpType && this.role === 'receiver' && this.joinSocket && this.joinSocket.readyState !== 2 && this.joinSocket.readyState !== 3;
    const targetWs = isReceiverJoined ? this.joinSocket : this.socket;

    const raw = serializeMessage(type, payload, id);

    if (targetWs && targetWs.readyState === 1) {
      try {
        targetWs.send(raw);
        return true;
      } catch (err) {
        log.warn('Failed to send signaling message', err, { type });
        return false;
      }
    } else if (targetWs && targetWs.readyState === 0) {
      if (isReceiverJoined) {
        if (!this.pendingJoinMessages) this.pendingJoinMessages = [];
        this.pendingJoinMessages.push(raw);
      } else {
        this.pendingMessages.push(raw);
      }
      return true;
    }

    return false;
  }

  addReceiver(code) {
    return this.send('session.addReceiver', { code });
  }

  createBroadcastCode() {
    return this.requestBroadcast('session.createBroadcast');
  }

  regenerateBroadcast() {
    return this.requestBroadcast('session.regenerateBroadcast');
  }

  requestBroadcast(type) {
    const { id } = createMessage(type);
    if (!this.send(type, {}, id)) return false;
    this.broadcastId = id;
    return true;
  }

  invalidateBroadcast() {
    this.broadcastId = null;
    if (this.send('session.invalidateBroadcast', {})) return true;
    // Revoke before accepting matches on a resumed socket.
    if (this.senderToken && !this.isManualClose) {
      this.pendingMessages.push(serializeMessage('session.invalidateBroadcast'));
      return true;
    }
    return false;
  }

  joinBroadcast(code) {
    return this.send('receiver.joinCode', { code });
  }

  sendSignal(type, to, payload) {
    return this.send(type, { to, payload });
  }

  removeReceiver(receiverId, reason) {
    return this.send('session.removeReceiver', { receiverId, reason });
  }

  leaveSession(reason) {
    const socket = this.joinSocket;
    if (!socket || socket.readyState > 1) return;
    if (socket.readyState === 1) {
      this.send('session.leave', { reason });
      return;
    }
    // Cancel can precede the join handshake. Detach this socket so cleanup and
    // the next match cannot close it or receive its late signaling events.
    this.joinSocket = null;
    const timer = setTimeout(() => this.cleanSocket(socket), 5000);
    socket.addEventListener('close', () => clearTimeout(timer), { once: true });
    socket.addEventListener('open', () => {
      try {
        socket.send(serializeMessage('session.leave', { reason }));
      } catch (err) {
        log.debug('Could not notify sender before leaving', err);
      } finally {
        this.cleanSocket(socket);
      }
    }, { once: true });
  }

  regenerateCode() {
    return this.send('receiver.regenerate', {});
  }

  endSession() {
    this.send('session.end', {});
    this.close();
  }

  startHeartbeat() {
    this.stopHeartbeat();
    this.missedHeartbeats = 0;
    this.heartbeatInterval = setInterval(() => {
      if (this.socket?.readyState === 1) {
        if (this.missedHeartbeats >= signaling.maxMissedHeartbeats) {
          this.socket.close();
          return;
        }
        this.missedHeartbeats++;
        this.send('ping', {});
      }
    }, signaling.heartbeatIntervalMs);
    if (this.heartbeatInterval?.unref) this.heartbeatInterval.unref();
  }

  stopHeartbeat() {
    if (this.heartbeatInterval) {
      clearInterval(this.heartbeatInterval);
      this.heartbeatInterval = null;
    }
  }

  scheduleReconnect() {
    if (this.reconnectAttempts >= this.maxReconnectAttempts) {
      this.emit('error', { code: 'RECONNECT_FAILED', message: 'Failed to reconnect after maximum attempts' });
      return;
    }

    const delay = Math.min(
      signaling.reconnectBaseDelayMs * Math.pow(2, this.reconnectAttempts),
      signaling.reconnectMaxDelayMs
    );
    this.reconnectAttempts++;

    this.reconnectTimer = setTimeout(() => {
      if (this.sessionId && this.senderToken) {
        this.connectSender();
      }
    }, delay);
    if (this.reconnectTimer?.unref) this.reconnectTimer.unref();
  }

  cleanSocket(ws) {
    try {
      ws.close();
    } catch {
      log.debug('Failed to close signaling socket');
    }
  }

  close() {
    this.isManualClose = true;
    this.broadcastId = null;
    this.stopHeartbeat();
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.socket) this.cleanSocket(this.socket);
    if (this.joinSocket) this.cleanSocket(this.joinSocket);
    this.socket = null;
    this.joinSocket = null;
    this.pendingMessages = [];
    this.pendingJoinMessages = [];
  }
}
