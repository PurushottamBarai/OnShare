import { STUN_URLS } from '@onshare/protocol';

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.values(value).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
}

export const APP_CONFIG = deepFreeze({
  signaling: {
    pendingLeaveTimeoutMs: 5000,
    heartbeatIntervalMs: 20 * 1000,
    maxMissedHeartbeats: 2,
    maxReconnectAttempts: 5,
    reconnectBaseDelayMs: 1000,
    reconnectMaxDelayMs: 10000,
    defaultRetryAfterSeconds: 60,
  },
  webrtc: {
    defaultIceServers: [
      {
        urls: STUN_URLS,
      },
    ],
    closeFlushMs: 1500,
    negotiationTimeoutMs: 30000,
    disconnectGraceMs: 5000,
    maxRecoveryAttempts: 3,
    recoveryBaseDelayMs: 2000,
    recoveryMaxDelayMs: 8000,
    maxManifestAttempts: 5,
    manifestRetryBaseMs: 800,
    manifestRetryMaxMs: 8000,
  },
  transfer: {
    receiptGraceMs: 5000,
    chunkSize: 64 * 1024,
    blockReadSize: 1024 * 1024,
    progressThrottleMs: 200,
    maxWriteBatchBytes: 1024 * 1024,
    ackBatchBytes: 512 * 1024,
    bufferLowWaterMark: 2 * 1024 * 1024,
    bufferHighWaterMark: 4 * 1024 * 1024,
    maxMemoryDownloadBytes: 128 * 1024 * 1024,
    maxUnacknowledgedBytes: 4 * 1024 * 1024,
    acknowledgementTimeoutMs: 60000,
    bufferDrainPollMs: 15,
    objectUrlRevokeDelayMs: 1000,
  },
  limits: {
    maxSingleFileBytes: 40 * 1024 * 1024 * 1024,
    maxZipTotalBytes: 4 * 1024 * 1024 * 1024,
    maxTextCharacters: 500000,
  },
  text: { syncRetryMs: 1000 },
  ui: {
    messageTimeoutMs: 15000,
    copiedFeedbackMs: 2000,
    joinTimeoutMs: 10000,
    lockoutTickMs: 1000,
  },
});
