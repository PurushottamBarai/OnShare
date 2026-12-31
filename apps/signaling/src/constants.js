import { STUN_URLS } from '@onshare/protocol';

export const MINUTE_MS = 60 * 1000;

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.values(value).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
}

export const SERVICE_CONFIG = deepFreeze({
  resources: {
    maxEntries: 10000,
    sweepIntervalMs: MINUTE_MS,
  },
  app: {
    feedbackMaxBytes: 16 * 1024,
    feedbackMaxAttempts: 5,
    feedbackTimeoutMs: 10000,
    codeAllocationAttempts: 5,
    feedbackNameMaxLength: 100,
    feedbackMessageMaxLength: 2000,
    feedbackEmailMaxLength: 120,
  },
  rateLimit: {
    windowMs: 10 * MINUTE_MS,
    maxBroadcastAttempts: 50,
    maxFailures: 200,
    maxCreationsPerWindow: 3000,
    quotaRetryAfterSeconds: 60,
    lockoutDurationsMs: [MINUTE_MS, 5 * MINUTE_MS, 15 * MINUTE_MS],
  },
  session: {
    maxPendingSignals: 64,
    maxReceivers: 10,
    maxBroadcastReceivers: 50,
    defaultValidityMinutes: 60,
    validityOptions: [2, 5, 10, 30, 60],
    failedCodeWindowMs: MINUTE_MS,
    maxFailedCodeAttempts: 5,
    failedCodeLockoutMs: MINUTE_MS,
    failedCodeRetryAfterSeconds: 60,
    reservationMs: MINUTE_MS,
    senderGraceMs: MINUTE_MS,
    safetyBackstopMs: 120 * MINUTE_MS,
  },
  otp: {
    defaultBroadcastExpiryMs: 30 * MINUTE_MS,
    receiverValidityMs: 10 * MINUTE_MS,
    minExpiryMs: 1000,
    disconnectGraceMs: MINUTE_MS,
  },
  turn: {
    credentialTtlSeconds: 3600,
    stunUrls: STUN_URLS,
    expressTurnUrls: [
      'turn:free.expressturn.com:3478?transport=udp',
      'turn:free.expressturn.com:3478?transport=tcp',
    ],
  },
});
