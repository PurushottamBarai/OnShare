import { z } from 'zod';

/**
 * Maximum message size in bytes (TRD section 5.3)
 */
export const MAX_MESSAGE_SIZE = 16 * 1024; // 16 KB

/**
 * Shared public STUN servers used when a direct ICE candidate path is available.
 */
export const STUN_URLS = Object.freeze([
  'stun:stun.l.google.com:19302',
  'stun:stun1.l.google.com:19302',
  'stun:stun2.l.google.com:19302',
  'stun:stun.cloudflare.com:3478',
  'stun:stun.nextcloud.com:443',
  'stun:stun.sipgate.net:3478',
]);

/**
 * Standard Error Codes (TRD section 5.3 & 12)
 */
export const ERROR_CODES = {
  OTP_INVALID: 'OTP_INVALID',
  OTP_EXPIRED: 'OTP_EXPIRED',
  RATE_LIMITED: 'RATE_LIMITED',
  SESSION_FULL: 'SESSION_FULL',
  SESSION_EXPIRED: 'SESSION_EXPIRED',
  BAD_MESSAGE: 'BAD_MESSAGE',
  UNAUTHORIZED: 'UNAUTHORIZED',
  PEER_UNREACHABLE: 'PEER_UNREACHABLE',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
};

/**
 * IceServer schema
 */
export const IceServerSchema = z.object({
  urls: z.union([z.string(), z.array(z.string())]),
  username: z.string().optional(),
  credential: z.string().optional(),
});

/**
 * Base Message Envelope Schema
 * JSON over WebSocket: { v, type, id, payload }
 */
export const EnvelopeSchema = z.object({
  v: z.literal(1).default(1),
  type: z.string().min(1),
  id: z.string().min(1),
  payload: z.record(z.unknown()).default({}),
});

/**
 * Individual message payload schemas
 */
export const ReceiverCreatePayloadSchema = z.object({});

export const ReceiverCreatedPayloadSchema = z.object({
  resumeToken: z.string().uuid().optional(),
  code: z.string().length(6),
  expiresAt: z.number(),
});

export const ReceiverRegeneratePayloadSchema = z.object({});

export const SessionCreatePayloadSchema = z.object({
  validity: z.number().optional(),
  mode: z.enum(['files', 'text']).default('files'),
});

export const SessionCreatedPayloadSchema = z.object({
  sessionId: z.string().min(1),
  senderToken: z.string().min(1),
  iceServers: z.array(IceServerSchema),
});

export const SessionAddReceiverPayloadSchema = z.object({
  code: z.string().length(6),
});

export const SessionReceiverMatchedPayloadSchema = z.object({
  receiverId: z.string().min(1),
  broadcastId: z.string().optional(),
});

export const ReceiverMatchedPayloadSchema = z.object({
  sessionId: z.string().min(1),
  joinToken: z.string().min(1),
  iceServers: z.array(IceServerSchema),
});

export const ReceiverJoinPayloadSchema = z.object({
  sessionId: z.string().min(1),
  joinToken: z.string().min(1),
});

export const SignalPayloadSchema = z.object({
  to: z.string().min(1),
  from: z.string().optional(),
  payload: z.unknown(),
});

export const SessionRemoveReceiverPayloadSchema = z.object({
  receiverId: z.string().min(1),
  reason: z.enum(['cancelled', 'failed']).optional(),
});

export const SessionLeavePayloadSchema = z.object({
  reason: z.enum(['cancelled', 'declined', 'failed']),
});

export const SessionEndPayloadSchema = z.object({});

export const PeerLeftPayloadSchema = z.object({
  peerId: z.string().optional(),
  reason: z.string().optional(),
});

export const SessionClosedPayloadSchema = z.object({
  reason: z.string(),
});

export const ErrorPayloadSchema = z.object({
  code: z.string(),
  message: z.string().optional(),
  retryAfter: z.number().optional(),
});

export const HeartbeatPayloadSchema = z.object({});

export const SessionCreateBroadcastPayloadSchema = z.object({});
export const SessionRegenerateBroadcastPayloadSchema = z.object({});
export const SessionInvalidateBroadcastPayloadSchema = z.object({});
export const SessionBroadcastCreatedPayloadSchema = z.object({
  code: z.string().length(6),
  sessionId: z.string().optional(),
  expiresAt: z.number().optional(),
});
export const ReceiverJoinCodePayloadSchema = z.object({
  code: z.string().length(6),
});

/**
 * Mapping of message types to payload schemas
 */
export const PAYLOAD_SCHEMAS = {
  'receiver.create': ReceiverCreatePayloadSchema,
  'receiver.created': ReceiverCreatedPayloadSchema,
  'receiver.regenerate': ReceiverRegeneratePayloadSchema,
  'receiver.joinCode': ReceiverJoinCodePayloadSchema,
  'session.create': SessionCreatePayloadSchema,
  'session.created': SessionCreatedPayloadSchema,
  'session.createBroadcast': SessionCreateBroadcastPayloadSchema,
  'session.regenerateBroadcast': SessionRegenerateBroadcastPayloadSchema,
  'session.invalidateBroadcast': SessionInvalidateBroadcastPayloadSchema,
  'session.broadcastCreated': SessionBroadcastCreatedPayloadSchema,
  'session.addReceiver': SessionAddReceiverPayloadSchema,
  'session.receiverMatched': SessionReceiverMatchedPayloadSchema,
  'receiver.matched': ReceiverMatchedPayloadSchema,
  'receiver.join': ReceiverJoinPayloadSchema,
  'signal.offer': SignalPayloadSchema,
  'signal.answer': SignalPayloadSchema,
  'signal.ice': SignalPayloadSchema,
  'session.removeReceiver': SessionRemoveReceiverPayloadSchema,
  'session.leave': SessionLeavePayloadSchema,
  'session.end': SessionEndPayloadSchema,
  'peer.left': PeerLeftPayloadSchema,
  'session.closed': SessionClosedPayloadSchema,
  'error': ErrorPayloadSchema,
  'ping': HeartbeatPayloadSchema,
  'pong': HeartbeatPayloadSchema,
};

/**
 * Helper to construct an envelope message
 */
const generateMessageId = () => {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return `msg_${globalThis.crypto.randomUUID()}`;
  }
  return `msg_${Date.now()}_${Math.random().toString(36).slice(2)}`;
};

export function createMessage(type, payload = {}, id = null) {
  return {
    v: 1,
    type,
    id: id || generateMessageId(),
    payload,
  };
}

/**
 * Helper to serialize a message to JSON string
 */
export function serializeMessage(type, payload = {}, id = null) {
  const msg = createMessage(type, payload, id);
  return JSON.stringify(msg);
}

/**
 * Helper to parse and validate incoming raw message string or JSON
 */
export function parseAndValidateMessage(raw) {
  const rawText = typeof raw === 'string' ? raw : JSON.stringify(raw ?? {});
  if (new TextEncoder().encode(rawText).length > MAX_MESSAGE_SIZE) {
    throw new Error(`Message exceeds maximum size of ${MAX_MESSAGE_SIZE} bytes`);
  }

  let parsed = raw;
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new Error('Message is not valid JSON');
    }
  }

  const envelope = EnvelopeSchema.parse(parsed);
  if (!Object.prototype.hasOwnProperty.call(PAYLOAD_SCHEMAS, envelope.type)) {
    throw new Error(`Unknown message type: ${envelope.type}`);
  }

  const schema = PAYLOAD_SCHEMAS[envelope.type];
  const validPayload = schema.parse(envelope.payload);
  return {
    ...envelope,
    payload: validPayload,
  };
}
