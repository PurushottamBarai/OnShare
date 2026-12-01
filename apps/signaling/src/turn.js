/**
 * STUN / TURN Credential Generation (TRD Section 6)
 * Generates short-lived credentials (1 hour) using HMAC-SHA1
 */

export async function generateIceServers(userId, env = {}) {
  const stunServers = [
    'stun:stun.l.google.com:19302',
    'stun:stun1.l.google.com:19302',
    'stun:stun2.l.google.com:19302',
    'stun:stun.cloudflare.com:3478',
    'stun:stun.nextcloud.com:443',
    'stun:stun.sipgate.net:3478',
  ];

  const servers = [{ urls: stunServers }];

  // Dedicated Primary TURN: ExpressTURN (credentials MUST come from env / secrets)
  const expressUsername = env.EXPRESSTURN_USERNAME;
  const expressPassword = env.EXPRESSTURN_PASSWORD;
  const expressUrls = (env.EXPRESSTURN_URLS || '')
    .split(',')
    .map((url) => url.trim())
    .filter(Boolean);

  if (expressUsername && expressPassword) {
    servers.push({
      urls: expressUrls.length > 0 ? expressUrls : [
        'turn:free.expressturn.com:3478?transport=udp',
        'turn:free.expressturn.com:3478?transport=tcp',
      ],
      username: expressUsername,
      credential: expressPassword,
    });
  } else if (expressUsername || expressPassword) {
    console.warn(
      '[turn] Incomplete ExpressTURN configuration: both EXPRESSTURN_USERNAME and EXPRESSTURN_PASSWORD are required.'
    );
  }

  if (env.TURN_DOMAIN && env.TURN_SECRET) {
    // Custom HMAC-SHA1 TURN provider (recommended: coturn REST API)
    const expiry = Math.floor(Date.now() / 1000) + 3600;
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
