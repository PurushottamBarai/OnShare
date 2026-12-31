import { parseAndValidateMessage, ERROR_CODES } from '@onshare/protocol';
import { closeSocket, sendWsMessage } from './utils.js';
import { SERVICE_CONFIG } from './constants.js';
import { createLogger } from './logger.js';

const log = createLogger('ReceiverSocket');

export function relayToReceiver(session, serverWs, msg) {
  const { to, payload } = msg.payload;
  const receiver = session.receivers.get(to);
  if (!receiver) {
    sendWsMessage(serverWs, 'error', {
      code: ERROR_CODES.PEER_UNREACHABLE,
      message: 'Receiver ' + to + ' is not reachable',
    }, msg.id);
    return;
  }
  const signal = { to, from: 'sender', payload };
  if (receiver.socket) {
    sendWsMessage(receiver.socket, msg.type, signal, msg.id);
    return;
  }

  // Offers and ICE can arrive before the receiver opens its session socket.
  const pending = session.pendingSignals.get(to) || [];
  if (pending.length >= SERVICE_CONFIG.session.maxPendingSignals) {
    closeSocket(serverWs, 1008, 'Too many pending signals');
    return;
  }
  pending.push({ type: msg.type, payload: signal, id: msg.id });
  session.pendingSignals.set(to, pending);
}

export function attachReceiver(session, serverWs, sessionId, joinToken) {
  const cancelled = session.cancelledJoins.get(joinToken);
  if (cancelled && sessionId === session.sessionId && cancelled.expiresAt > Date.now()) {
    session.cancelledJoins.delete(joinToken);
    sendWsMessage(serverWs, 'peer.left', cancelled.payload);
    closeSocket(serverWs);
    return;
  }
  const [matchedReceiverId, matchedEntry] = [...session.receivers].find(
    ([, entry]) => entry.joinToken === joinToken
  ) || [];

  if (!matchedEntry || session.sessionState !== 'ACTIVE' || sessionId !== session.sessionId) {
    sendWsMessage(serverWs, 'error', {
      code: ERROR_CODES.UNAUTHORIZED,
      message: 'Invalid join token',
    });
    closeSocket(serverWs);
    return;
  }

  // Link receiver socket
  clearTimeout(matchedEntry.timer);
  const old = matchedEntry.socket;
  matchedEntry.socket = serverWs;
  closeSocket(old, 1000, 'Replaced');

  // Flush any pending signals buffered for this receiver
  const pending = session.pendingSignals.get(matchedReceiverId);
  if (pending && pending.length > 0) {
    for (const p of pending) {
      sendWsMessage(serverWs, p.type, p.payload, p.id);
    }
    session.pendingSignals.delete(matchedReceiverId);
  }

  const isCurrent = () => session.receivers.get(matchedReceiverId) === matchedEntry && matchedEntry.socket === serverWs;
  serverWs.addEventListener('message', (event) => {
    if (!isCurrent() || session.sessionState !== 'ACTIVE') return;
    try {
      const msg = parseAndValidateMessage(event.data);

      switch (msg.type) {
        case 'session.leave':
          session.releaseReceiver(matchedReceiverId, msg.payload.reason);
          closeSocket(serverWs);
          break;

        case 'ping':
          sendWsMessage(serverWs, 'pong', {}, msg.id);
          break;

        case 'signal.offer':
        case 'signal.answer':
        case 'signal.ice': {
          // Forward signal to sender
          if (session.senderSocket) {
            sendWsMessage(session.senderSocket, msg.type, {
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
        sessionId: session.sessionId,
        receiverId: matchedReceiverId,
      });
      sendWsMessage(serverWs, 'error', {
        code: ERROR_CODES.BAD_MESSAGE,
        message: err.message || 'Malformed message',
      });
    }
  });

  serverWs.addEventListener('close', () => {
    if (isCurrent()) session.releaseReceiver(matchedReceiverId, 'disconnected');
  });
}
