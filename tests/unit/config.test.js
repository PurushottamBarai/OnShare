import { describe, it, expect } from 'vitest';
import { STUN_URLS } from '@onshare/protocol';
import { APP_CONFIG } from '../../apps/web/src/config.js';
import { MINUTE_MS, SERVICE_CONFIG } from '../../apps/signaling/src/constants.js';

describe('centralized configuration', () => {
  it('deeply freezes client and server configuration', () => {
    expect(Object.isFrozen(APP_CONFIG)).toBe(true);
    expect(Object.isFrozen(APP_CONFIG.webrtc.defaultIceServers)).toBe(true);
    expect(Object.isFrozen(APP_CONFIG.webrtc.defaultIceServers[0].urls)).toBe(true);
    expect(Object.isFrozen(SERVICE_CONFIG)).toBe(true);
    expect(Object.isFrozen(SERVICE_CONFIG.rateLimit.lockoutDurationsMs)).toBe(true);
    expect(Object.isFrozen(SERVICE_CONFIG.session.validityOptions)).toBe(true);
  });

  it('uses one shared STUN source', () => {
    expect(APP_CONFIG.webrtc.defaultIceServers[0].urls).toBe(STUN_URLS);
    expect(SERVICE_CONFIG.turn.stunUrls).toBe(STUN_URLS);
    expect(MINUTE_MS).toBe(60 * 1000);
  });
});
