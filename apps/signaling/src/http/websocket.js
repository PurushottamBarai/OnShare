import { sendWsMessage } from '../utils.js';
import { MAX_MESSAGE_SIZE } from '@onshare/protocol';
import { SERVICE_CONFIG } from '../constants.js';
import { AsyncLocalStorage } from 'node:async_hooks';
import { WebSocketServer, WebSocket } from 'ws';
import { createLogger } from '../logger.js';
import { clientAddress, toFetchHeaders } from './headers.js';

const log = createLogger('WebSocketServer');

export const socketStorage = new AsyncLocalStorage();

class SafeMessageEvent extends Event {
  constructor(type, init = {}) {
    super(type);
    this.data = init.data;
  }
}

const MessageEventImpl = typeof MessageEvent !== 'undefined' ? MessageEvent : SafeMessageEvent;

class SafeCloseEvent extends Event {
  constructor(type, init = {}) {
    super(type);
    this.code = init.code || 1000;
    this.reason = init.reason || '';
  }
}

const CloseEventImpl = typeof CloseEvent !== 'undefined' ? CloseEvent : SafeCloseEvent;

export class InternalSocket extends EventTarget {
  constructor() {
    super();
    this.readyState = 1; // OPEN
    this.peer = null;
    this.messageQueue = [];
    this.hasMessageListener = false;
  }

  addEventListener(type, listener, options) {
    super.addEventListener(type, listener, options);
    if (type === 'message') {
      this.hasMessageListener = true;
      while (this.messageQueue.length > 0) {
        const event = this.messageQueue.shift();
        super.dispatchEvent(event);
      }
    }
  }

  dispatchMessage(event) {
    if (this.readyState !== WebSocket.OPEN) return;
    if (!this.hasMessageListener) {
      if (this.messageQueue.length >= SERVICE_CONFIG.session.maxPendingSignals) {
        this.close(1008, 'Too many queued messages');
        return;
      }
      this.messageQueue.push(event);
    } else {
      this.dispatchEvent(event);
    }
  }

  send(data) {
    if (!this.peer || this.readyState !== WebSocket.OPEN) return;
    if (this.peer.bufferedAmount > MAX_MESSAGE_SIZE * SERVICE_CONFIG.session.maxPendingSignals) {
      this.close(1008, 'Slow client');
      return;
    }
    if (this.peer.readyState === WebSocket.OPEN) {
      try {
        this.peer.send(data);
      } catch (err) {
        log.debug('Failed to send on closing internal socket', err);
      }
    }
  }

  close(code = 1000, reason = '') {
    if (this.readyState === 3) return;
    this.messageQueue.length = 0;
    this.readyState = 3;
    if (this.peer && this.peer.readyState === WebSocket.OPEN) {
      try {
        this.peer.close(code, reason);
      } catch (err) {
        log.debug('Failed to close internal socket', err, { code, reason });
      }
    }
    this.dispatchEvent(new CloseEventImpl('close', { code, reason }));
  }
}

export function attachWebSocketServer(server, { worker, env, port }) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_SIZE });

  server.on('upgrade', (req, socket, head) => {
    wss.handleUpgrade(req, socket, head, (ws) => {
      const protocol = req.socket?.encrypted ? 'https' : 'http';
      const host = req.headers.host || `localhost:${port}`;
      const url = new URL(req.url, `${protocol}://${host}`);

      const serverSide = new InternalSocket();
      serverSide.peer = ws;

      ws.on('message', (data) => {
        const text = typeof data === 'string' ? data : data.toString();
        serverSide.dispatchMessage(new MessageEventImpl('message', { data: text }));
      });

      ws.on('close', (code, reason) => {
        if (serverSide.readyState === 3) return;
        serverSide.readyState = 3;
        serverSide.dispatchEvent(new CloseEventImpl('close', { code, reason: reason?.toString() }));
      });

      ws.on('error', (err) => {
        if (serverSide.readyState === 3) return;
        log.warn('WebSocket transport error', err);
        serverSide.readyState = 3;
        serverSide.dispatchEvent(new CloseEventImpl('close', { code: 1006, reason: 'Abnormal Closure' }));
      });

      const workerReq = new Request(url.toString(), {
        method: 'GET',
        headers: toFetchHeaders(req, { Upgrade: 'websocket' }),
      });

      socketStorage.run({ serverSide }, async () => {
        try {
          const response = await worker.fetch(workerReq, env, { clientIp: clientAddress(req) });
          if (response.status !== 101 && serverSide.readyState === WebSocket.OPEN) {
            const limited = response.status === 429;
            const details = limited ? await response.json().catch(() => ({})) : {};
            sendWsMessage(serverSide, 'error', {
              code: limited ? 'RATE_LIMITED' : response.status === 401 ? 'UNAUTHORIZED' : 'BAD_MESSAGE',
              message: limited ? 'Too many requests' : 'Connection rejected',
              retryAfter: details.retryAfter,
            });
            serverSide.close(1008, 'Connection rejected');
          }
        } catch (err) {
          log.error('WebSocket worker handler failed', err, { path: url.pathname });
          ws.close(1011, 'Internal Server Error');
        }
      });
    });
  });

  return wss;
}
