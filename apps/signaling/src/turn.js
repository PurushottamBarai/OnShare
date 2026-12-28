/**
 * STUN / TURN Credential Generation (TRD Section 6)
 * Generates short-lived credentials (1 hour) using HMAC-SHA1
 */
import { SERVICE_CONFIG } from './constants.js';
import { createLogger } from './logger.js';

const log = createLogger('Turn');
const { turn } = SERVICE_CONFIG;

export async function generateIceServers(userId, env = {}) {
  const servers = [{ urls: turn.stunUrls }];

  // Never expose reusable credentials alongside REST credentials.
  const temporary = Boolean(env.TURN_DOMAIN && env.TURN_SECRET);
  const allowStatic = !temporary && env.TURN_REQUIRE_EPHEMERAL !== 'true';
  const expressUsername = env.EXPRESSTURN_USERNAME;
  const expressPassword = env.EXPRESSTURN_PASSWORD;
  const expressUrls = (env.EXPRESSTURN_URLS || '')
    .split(',')
    .map((url) => url.trim())
    .filter(Boolean);

  if (allowStatic && expressUsername && expressPassword) {
    servers.push({
      urls: expressUrls.length > 0 ? expressUrls : turn.expressTurnUrls,
      username: expressUsername,
      credential: expressPassword,
    });
  } else if (allowStatic && (expressUsername || expressPassword)) {
    log.warn('Incomplete ExpressTURN configuration: both EXPRESSTURN_USERNAME and EXPRESSTURN_PASSWORD are required.');
  }

  if (temporary) {
    // Custom HMAC-SHA1 TURN provider (recommended: coturn REST API)
    const expiry = Math.floor(Date.now() / 1000) + turn.credentialTtlSeconds;
    const username = `${expiry}:${userId}`;

    const encoder = new TextEncoder();
    const key = await crypto.subtle.importKey(
      'raw',
      encoder.encode(env.TURN_SECRET),
      { name: 'HMAC', hash: 'SHA-1' },
      false,
      ['sign']
    );

    const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(username));
    const credential = btoa(String.fromCharCode(...new Uint8Array(signature)));

    servers.push({
      urls: [
        `turn:${env.TURN_DOMAIN}:3478?transport=udp`,
        `turn:${env.TURN_DOMAIN}:3478?transport=tcp`,
        `turns:${env.TURN_DOMAIN}:443?transport=tcp`
      ],
      username,
      credential,
    });
  }

  return servers;
}
