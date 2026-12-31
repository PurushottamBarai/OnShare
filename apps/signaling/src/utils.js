import { SERVICE_CONFIG } from './constants.js';
import { serializeMessage } from '@onshare/protocol';
import { createLogger } from './logger.js';

const log = createLogger('SignalingUtils');
let hasLoggedResponseShim = false;

/**
 * Generate 6 decimal digits with cryptographically secure rejection sampling (TRD 4.1)
 * Leading zeros allowed ('000000' - '999999').
 */
export function generate6DigitCode() {
  const range = 1_000_000;
  // Maximum multiple of 1,000,000 less than 2^32
  const limit = Math.floor(0x100000000 / range) * range;
  const buffer = new Uint32Array(1);

  while (true) {
    crypto.getRandomValues(buffer);
    if (buffer[0] < limit) {
      const codeNum = buffer[0] % range;
      return codeNum.toString().padStart(6, '0');
    }
  }
}

/**
 * Hash client IP address with salt (TRD 4.2 & 5.4)
 */
export async function hashAddress(address, salt = 'onshare-salt-v1') {
  const encoder = new TextEncoder();
  const data = encoder.encode((address || 'unknown') + salt);
  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(hashBuffer))
    .map(b => b.toString(16).padStart(2, '0'))
    .join('');
}

// The Node adapter supplies the verified socket/proxy address out of band.
// Native Workers receive cf-connecting-ip at the Cloudflare edge.
export function getClientIp(request, context) {
  return context?.clientIp || (request.cf && request.headers.get('cf-connecting-ip')) || 'unknown';
}

export function acceptSocketPair(env) {
  const pair = env?.createWebSocketPair
    ? env.createWebSocketPair()
    : typeof WebSocketPair !== 'undefined' ? new WebSocketPair() : null;
  if (!pair) return null;
  pair[1].accept?.();
  return { client: pair[0], server: pair[1] };
}

export function closeSocket(socket, ...args) {
  try {
    socket?.close(...args);
  } catch (err) {
    log.debug('Socket close failed', err);
  }
}

/**
 * Send JSON protocol message over WebSocket safely
 */
export function sendWsMessage(ws, type, payload = {}, id = null) {
  if (!ws || ws.readyState !== 1 /* OPEN */) {
    return false;
  }
  try {
    const raw = serializeMessage(type, payload, id);
    ws.send(raw);
    return true;
  } catch (err) {
    log.warn('Failed to send WebSocket message', err, { type });
    return false;
  }
}



/**
 * Platform-independent WebSocket 101 Switching Protocols response creator
 */
export function createWebSocketResponse(clientWebSocket) {
  try {
    return new Response(null, {
      status: 101,
      webSocket: clientWebSocket,
    });
  } catch (err) {
    // Node.js native Response limits status to 200..599, whereas Cloudflare Workers supports 101
    if (!hasLoggedResponseShim) {
      hasLoggedResponseShim = true;
      log.debug('Native Response rejected status 101; using compatibility shim', err);
    }
    const res = new Response(null, { status: 200 });
    Object.defineProperty(res, 'status', { value: 101 });
    res.webSocket = clientWebSocket;
    return res;
  }
}


export async function readJsonObject(source) {
  try {
    const value = await source.json();
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch (err) {
    log.debug('Invalid internal JSON', err);
  }
  return {};
}

export function namespacedKey(value, namespace) {
  return namespace && namespace !== 'default' ? namespace + ':' + value : value;
}

export function lookup(namespace, name) {
  const id = namespace.idFromName(name);
  return namespace.lookup ? namespace.lookup(id) : namespace.get(id);
}

export async function allocateCode(rooms, namespace, claim) {
  for (let i = 0; i < SERVICE_CONFIG.app.codeAllocationAttempts; i++) {
    const code = generate6DigitCode();
    const key = namespacedKey(code, namespace);
    const response = await claim(rooms.get(rooms.idFromName(key)), code);
    if (response.status !== 409) return { code, response };
  }
  return { response: new Response('No available code', { status: 503 }) };
}
