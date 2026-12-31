import { ERROR_CODES } from '@onshare/protocol';
import { SERVICE_CONFIG } from './constants.js';
import { checkLimit, recordCodeFailure, rejectionPayload } from './limiter.js';
import { lookup, namespacedKey, readJsonObject, sendWsMessage } from './utils.js';

// A replacement socket gets a fresh local window. The address quota persists.
export function createBroadcastJoin(room, socket, limiterKey) {
  const limits = SERVICE_CONFIG.session;
  let attempts = [];
  let joining = false;
  const waiting = () => room.receiverSocket === socket && room.roomState === 'WAITING'
    && Date.now() < room.expiresAt;

  return async function join({ id, payload }) {
    if (!waiting()) return;
    const now = Date.now();
    attempts = attempts.filter(t => t > now - limits.failedCodeWindowMs);
    if (joining || attempts.length >= limits.maxFailedCodeAttempts) {
      sendWsMessage(socket, 'error', { code: ERROR_CODES.RATE_LIMITED, message: 'Too many attempts' }, id);
      return;
    }
    attempts.push(now);
    joining = true;
    try {
      const result = await requestJoin(room, limiterKey, payload.code, waiting);
      if (!waiting() || !result) return;
      if (result.error) {
        sendWsMessage(socket, 'error', result.error, id);
        return;
      }
      room.roomState = 'MATCHED';
      clearTimeout(room.expiryTimeout);
      sendWsMessage(socket, 'receiver.matched', result.match, id);
    } finally {
      joining = false;
    }
  };
}

async function requestJoin({ env, workerNamespace }, limiterKey, code, waiting) {
  const rejection = await checkLimit(env, limiterKey, 'join_broadcast');
  if (rejection) return { error: await rejectionPayload(rejection) };
  if (!waiting()) return;

  const target = lookup(env.OTP_ROOM, namespacedKey(code, workerNamespace));
  const response = await target?.fetch(new Request('http://internal/join-broadcast'));
  const data = response ? await readJsonObject(response) : {};
  if (!response?.ok || !data.success) {
    if (response && ![400, 404, 410].includes(response.status)) {
      return { error: await rejectionPayload(response) };
    }
    await recordCodeFailure(env, limiterKey);
    return { error: {
      code: data.error || ERROR_CODES.OTP_INVALID,
      message: data.message || 'Invalid or expired code',
    } };
  }

  if (!waiting()) return;
  const { sessionId, joinToken, receiverId, iceServers = [] } = data;
  const session = lookup(env.SESSION, sessionId);
  const registration = await session?.fetch(new Request('http://internal/join-broadcast-receiver', {
    method: 'POST',
    body: JSON.stringify({ receiverId, joinToken, code, iceServers }),
  }));
  if (registration?.status >= 500) return { error: await rejectionPayload(registration) };
  if (!registration?.ok || !(await readJsonObject(registration)).success) {
    return { error: {
      code: registration?.status === 429 ? ERROR_CODES.SESSION_FULL : ERROR_CODES.SESSION_EXPIRED,
      message: 'Broadcast full or unavailable',
    } };
  }
  return { match: { sessionId, joinToken, iceServers } };
}
