import { AsyncLocalStorage } from 'node:async_hooks';
import { WebSocketServer, WebSocket } from 'ws';
import { createLogger } from '../logger.js';
import { toFetchHeaders } from './headers.js';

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
    if (!this.hasMessageListener) {
      this.messageQueue.push(event);
    } else {
      this.dispatchEvent(event);
    }
  }

  send(data) {
    if (!this.peer) return;
    if (this.peer.readyState === WebSocket.OPEN) {
      try {
        this.peer.send(data);
      } catch (err) {
        log.debug('Failed to send on closing internal socket', err);
      }
    } else if (this.peer.readyState === WebSocket.CONNECTING) {
      this.peer.once('open', () => {
        try {
          this.peer.send(data);
        } catch (err) {
          log.debug('Failed to send on internal socket after open', err);
        }
      });
    }
  }

  close(code = 1000, reason = '') {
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
  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (req, socket, head) => {
    wss.handleUpgrade(req, socket, head, (ws) => {
      const protocol = req.headers['x-forwarded-proto'] || 'http';
      const host = req.headers.host || `localhost:${port}`;
      const url = new URL(req.url, `${protocol}://${host}`);

      const serverSide = new InternalSocket();
      serverSide.peer = ws;

      ws.on('message', (data) => {
        const text = typeof data === 'string' ? data : data.toString();
        serverSide.dispatchMessage(new MessageEventImpl('message', { data: text }));
      });

      ws.on('close', (code, reason) => {
        serverSide.readyState = 3;
        serverSide.dispatchEvent(new CloseEventImpl('close', { code, reason: reason?.toString() }));
      });

      ws.on('error', (err) => {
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
          await worker.fetch(workerReq, env);
        } catch (err) {
          log.error('WebSocket worker handler failed', err, { path: url.pathname });
          ws.close(1011, 'Internal Server Error');
        }
      });
    });
  });

  return wss;
}
