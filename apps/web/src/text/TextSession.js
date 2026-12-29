import * as Y from 'yjs';
import { createLogger } from '../utils/logger.js';
import { APP_CONFIG } from '../config.js';

const log = createLogger('TextSession');

const MSG_SYNC_STEP_1 = 1;
const MSG_SYNC_STEP_2 = 2;
const MSG_UPDATE = 3;
const MSG_FRAGMENT = 4;
const MSG_RESET = 5;
const MSG_RESET_ACK = 6;
const FRAME_BYTES = 16 * 1024;
const HEADER_BYTES = 10;
const BUFFER_LIMIT = 256 * 1024;
const MAX_SYNC_BYTES = 16 * 1024 * 1024;

export const MAX_TEXT_CHARACTERS = APP_CONFIG.limits.maxTextCharacters;

export class TextSession {
  constructor({ role, onTextChange, onPermissionChange }) {
    this.role = role;
    this.canEdit = role === 'sender';
    this.receiverCanEdit = false;
    this.onTextChange = onTextChange;
    this.onPermissionChange = onPermissionChange;

    this.peers = new Map();
    this.resetId = 0;
    this.initDocument();

    if (typeof window !== 'undefined') {
      window.__activeTextSessions = window.__activeTextSessions || new Set();
      window.__activeTextSessions.add(this);
    }
  }

  initDocument(snapshot) {
    const doc = new Y.Doc();
    if (snapshot) Y.applyUpdate(doc, snapshot);
    this.ydoc?.destroy();
    this.ydoc = doc;
    this.ytext = doc.getText('shared-text');

    this.ytext.observe(() => {
      if (this.onTextChange) {
        this.onTextChange(this.ytext.toString());
      }
    });

    this.ydoc.on('update', (update, origin) => {
      if (this.role === 'sender') {
        this.broadcastUpdate(update, origin);
      } else if (origin === 'local') {
        if (this.canEdit) {
          this.sendToSender(MSG_UPDATE, update);
        }
      }
    });

    if (snapshot) this.onTextChange?.(this.getText());
  }

  getText() {
    return this.ytext.toString();
  }

  insertText(index, text) {
    if (!this.canEdit) return;
    const currentLength = this.ytext.length;
    const allowed = Math.max(0, MAX_TEXT_CHARACTERS - currentLength);
    const toInsert = text.slice(0, allowed);
    if (toInsert.length > 0) {
      this.ydoc.transact(() => {
        this.ytext.insert(index, toInsert);
      }, 'local');
    }
  }

  deleteText(index, length) {
    if (!this.canEdit) return;
    this.ydoc.transact(() => {
      this.ytext.delete(index, length);
    }, 'local');
  }

  replaceText(newText) {
    if (!this.canEdit) return;
    const next = (newText || '').slice(0, MAX_TEXT_CHARACTERS);
    const prev = this.getText();
    if (prev === next) return;
    let start = 0;
    while (start < prev.length && prev[start] === next[start]) start++;
    // Keep a UTF-16 pair together when two emoji share one surrogate.
    if (start && /[\uD800-\uDBFF]/.test(prev[start - 1])) start--;
    let end = prev.length;
    let nextEnd = next.length;
    while (end > start && nextEnd > start && prev[end - 1] === next[nextEnd - 1]) {
      end--;
      nextEnd--;
    }
    if (end < prev.length && /[\uDC00-\uDFFF]/.test(prev[end])) {
      end++;
      nextEnd++;
    }
    this.ydoc.transact(() => {
      if (end > start) this.ytext.delete(start, end - start);
      if (nextEnd > start) this.ytext.insert(start, next.slice(start, nextEnd));
    }, 'local');
  }

  setReceiverCanEdit(allowed) {
    if (this.role !== 'sender') return;
    const canEdit = Boolean(allowed);
    this.receiverCanEdit = canEdit;

    for (const [id, peer] of this.peers) {
      if (!canEdit) {
        peer.incoming = null;
        peer.resetId = (peer.resetId || 0) + 1;
        peer.awaitingReset = true;
        this.sendReset(id, peer);
      }
      if (peer.controlChannel?.readyState === 'open') {
        try {
          peer.controlChannel.send(JSON.stringify({
            type: 'text.canEdit',
            canEdit,
            resetId: peer.resetId,
          }));
        } catch (err) {
          log.warn('Failed to broadcast text edit permission', err);
        }
      }
    }
  }

  sendReset(id, peer) {
    const snapshot = Y.encodeStateAsUpdate(this.ydoc);
    const bytes = new Uint8Array(snapshot.length + 4);
    new DataView(bytes.buffer).setUint32(0, peer.resetId);
    bytes.set(snapshot, 4);
    this.sendToPeer(id, MSG_RESET, bytes);
  }

  addPeer(peerId, textChannel, controlChannel, maxMessageSize = () => FRAME_BYTES) {
    this.removePeer(peerId);
    const connection = { textChannel, controlChannel, maxMessageSize, queue: [], queued: 0, retries: 0 };
    this.peers.set(peerId, connection);

    textChannel.binaryType = 'arraybuffer';
    textChannel.onmessage = (event) => {
      if (this.peers.get(peerId) !== connection) return;
      try {
        this.handleIncomingBinary(peerId, new Uint8Array(event.data));
      } catch {
        this.requestSync(peerId);
      }
    };

    if (controlChannel) {
      const onMsg = (event) => {
        try {
          const data = JSON.parse(event.data);
          this.handleControlMessage(data);
        } catch (err) {
          log.warn('Failed to parse text control message', err);
        }
      };
      connection.onControl = onMsg;
      if (typeof controlChannel.addEventListener === 'function') {
        controlChannel.addEventListener('message', onMsg);
      } else {
        controlChannel.onmessage = onMsg;
      }
    }

    if (this.role === 'sender') {
      const sendInitialState = () => {
        const fullState = Y.encodeStateAsUpdate(this.ydoc);
        if (fullState.byteLength > 0) {
          this.sendToPeer(peerId, MSG_SYNC_STEP_2, fullState);
        }

        if (controlChannel?.readyState === 'open') {
          try {
            controlChannel.send(JSON.stringify({
              type: 'text.canEdit',
              canEdit: this.receiverCanEdit,
              resetId: connection.resetId,
            }));
          } catch (err) {
            log.warn('Failed to send initial text permission state', err);
          }
        }
      };

      if (textChannel.readyState === 'open') {
        sendInitialState();
      } else {
        textChannel.addEventListener('open', sendInitialState);
      }
    } else {
      const sendInitialState = () => {
        const sv = Y.encodeStateVector(this.ydoc);
        this.sendToPeer(peerId, MSG_SYNC_STEP_1, sv);
      };
      
      if (textChannel.readyState === 'open') {
        sendInitialState();
      } else {
        textChannel.addEventListener('open', sendInitialState);
      }
    }
  }

  removePeer(peerId) {
    const peer = this.peers.get(peerId);
    if (!peer) return;
    clearTimeout(peer.timer);
    clearTimeout(peer.syncTimer);
    peer.textChannel.onmessage = null;
    peer.controlChannel?.removeEventListener?.('message', peer.onControl);
    if (peer.controlChannel?.onmessage === peer.onControl && peer.controlChannel) peer.controlChannel.onmessage = null;
    this.peers.delete(peerId);
  }

  handleIncomingBinary(peerId, uint8) {
    if (!uint8 || uint8.byteLength < 1) return;

    const msgType = uint8[0];
    const payload = uint8.subarray(1);
    const peer = this.peers.get(peerId);
    if (!peer) return;
    if (msgType === MSG_FRAGMENT) {
      if (uint8.length < HEADER_BYTES + 1 || uint8.length > FRAME_BYTES) return this.requestSync(peerId);
      const view = new DataView(uint8.buffer, uint8.byteOffset, HEADER_BYTES);
      const type = uint8[1];
      const size = view.getUint32(2);
      const offset = view.getUint32(6);
      const part = uint8.subarray(HEADER_BYTES);
      if (![MSG_SYNC_STEP_1, MSG_SYNC_STEP_2, MSG_UPDATE, MSG_RESET].includes(type) ||
          size > MAX_SYNC_BYTES || offset + part.length > size) return this.requestSync(peerId);
      if (this.role === 'sender' && type !== MSG_SYNC_STEP_1 &&
          (type === MSG_RESET || !this.receiverCanEdit || peer.awaitingReset)) return;
      if (!offset) {
        peer.incoming = { type, size, used: 0, bytes: new Uint8Array(size + 1) };
        peer.incoming.bytes[0] = type;
      }
      const incoming = peer.incoming;
      if (!incoming || type !== incoming.type || size !== incoming.size || incoming.used !== offset) {
        return this.requestSync(peerId);
      }
      incoming.bytes.set(part, 1 + offset);
      incoming.used += part.length;
      if (incoming.used === size) {
        peer.incoming = null;
        this.handleIncomingBinary(peerId, incoming.bytes);
      }
      return;
    }

    switch (msgType) {
      // The ordered text channel places the acknowledgement after every stale
      // edit, even when the control channel has already granted editing again.
      case MSG_RESET: {
        if (this.role !== 'receiver' || payload.length < 5) return;
        const id = new DataView(payload.buffer, payload.byteOffset, 4).getUint32(0);
        if (id <= this.resetId) return;
        this.initDocument(payload.subarray(4));
        this.resetId = id;
        peer.queue.length = 0;
        peer.queued = 0;
        peer.resync = false;
        peer.incoming = null;
        this.sendToPeer(peerId, MSG_RESET_ACK, payload.slice(0, 4));
        this.updatePermission();
        break;
      }
      case MSG_RESET_ACK: {
        if (this.role === 'sender' && payload.length === 4 &&
            new DataView(payload.buffer, payload.byteOffset, 4).getUint32(0) === peer.resetId) {
          peer.awaitingReset = false;
        }
        break;
      }
      case MSG_SYNC_STEP_1: {
        if (peer.awaitingReset) this.sendReset(peerId, peer);
        else this.sendToPeer(peerId, MSG_SYNC_STEP_2, Y.encodeStateAsUpdate(this.ydoc, payload));
        
        if (this.role === 'sender') {
          const peer = this.peers.get(peerId);
          if (peer?.controlChannel?.readyState === 'open') {
            try {
              peer.controlChannel.send(JSON.stringify({
                type: 'text.canEdit',
                canEdit: this.receiverCanEdit,
                resetId: peer.resetId,
              }));
            } catch (err) {
              log.warn('Failed to send text permission state after sync', err);
            }
          }
        }
        break;
      }

      case MSG_SYNC_STEP_2:
      case MSG_UPDATE: {
        if (msgType === MSG_SYNC_STEP_2) {
          clearTimeout(peer.syncTimer);
          peer.syncTimer = null;
        }
        if (this.role === 'sender') {
          if (!this.receiverCanEdit || peer.awaitingReset) {
            return;
          }
          Y.applyUpdate(this.ydoc, payload, peerId);
        } else {
          Y.applyUpdate(this.ydoc, payload, 'hub');
        }
        break;
      }
    }
  }

  requestSync(peerId) {
    const peer = this.peers.get(peerId);
    if (!peer) return;
    peer.incoming = null;
    if (peer.syncTimer) return;
    peer.syncTimer = setTimeout(() => { peer.syncTimer = null; }, 1000);
    this.sendToPeer(peerId, MSG_SYNC_STEP_1, Y.encodeStateVector(this.ydoc));
  }

  sendToPeer(peerId, type, payload) {
    const peer = this.peers.get(peerId);
    if (peer?.textChannel.readyState !== 'open') return;
    if (payload.length > MAX_SYNC_BYTES) {
      log.warn('Text sync exceeds reassembly limit');
      peer.textChannel.close?.();
      return;
    }
    if (peer.queued + payload.length > MAX_SYNC_BYTES || peer.queue.length >= 128) {
      // Replace a backlog with the current document once the channel drains.
      peer.queue.length = 0;
      peer.queued = 0;
      peer.resync = true;
    }
    if (!peer.resync) {
      peer.queue.push({ type, payload, offset: 0 });
      peer.queued += payload.length;
    }
    this.drain(peerId, peer);
  }

  drain(peerId, peer) {
    const channel = peer.textChannel;
    if (peer.timer || channel.readyState !== 'open' || this.peers.get(peerId) !== peer) return;
    const later = () => {
      peer.timer = setTimeout(() => {
        peer.timer = null;
        this.drain(peerId, peer);
      }, 25);
    };
    while (peer.queue.length || peer.resync) {
      if (channel.bufferedAmount > BUFFER_LIMIT) return later();
      if (peer.resync) {
        peer.resync = false;
        if (peer.awaitingReset) return this.sendReset(peerId, peer);
        this.sendToPeer(peerId, MSG_SYNC_STEP_2, Y.encodeStateAsUpdate(this.ydoc));
        return;
      }
      const item = peer.queue[0];
      const { type, payload, offset } = item;
      const limit = Math.min(FRAME_BYTES, peer.maxMessageSize() || FRAME_BYTES);
      if (limit <= HEADER_BYTES) {
        channel.close?.();
        return;
      }
      const fragmented = payload.length + 1 > limit;
      const header = fragmented ? HEADER_BYTES : 1;
      const part = payload.subarray(offset, offset + limit - header);
      const msg = new Uint8Array(header + part.length);
      msg[0] = fragmented ? MSG_FRAGMENT : type;
      if (fragmented) {
        msg[1] = type;
        const view = new DataView(msg.buffer);
        view.setUint32(2, payload.length);
        view.setUint32(6, offset);
      }
      msg.set(part, header);
      try {
        channel.send(msg);
        peer.retries = 0;
      } catch {
        if (++peer.retries > 5) {
          log.warn('Text channel repeatedly failed to send');
          channel.close?.();
          return;
        }
        // Reliable ordered delivery lets us retry this exact fragment.
        return later();
      }
      item.offset += part.length;
      if (item.offset === payload.length) {
        peer.queue.shift();
        peer.queued -= payload.length;
      }
    }
  }

  broadcastUpdate(update, origin) {
    for (const id of this.peers.keys()) {
      if (id !== origin) this.sendToPeer(id, MSG_UPDATE, update);
    }
  }

  sendToSender(msgType, payload) {
    for (const [id, peer] of this.peers) {
      if (peer.textChannel.readyState === 'open') {
        this.sendToPeer(id, msgType, payload);
        break;
      }
    }
  }

  handleControlMessage(data) {
    if (this.role === 'receiver' && data.type === 'text.canEdit') {
      this.permission = data;
      this.updatePermission();
    }
  }

  updatePermission() {
    this.canEdit = Boolean(this.permission?.canEdit) && (this.permission.resetId || 0) === this.resetId;
    this.onPermissionChange?.(this.canEdit);
  }

  destroy() {
    if (typeof window !== 'undefined' && window.__activeTextSessions) {
      window.__activeTextSessions.delete(this);
    }
    this.ydoc.destroy();
    for (const id of this.peers.keys()) this.removePeer(id);
  }
}
