// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import { clientAddress, toFetchHeaders } from '../src/http/headers.js';
import { getClientIp } from '../src/utils.js';
import { generateIceServers } from '../src/turn.js';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

it('only sends expiring credentials when a temporary provider is configured', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
  const legacy = { EXPRESSTURN_USERNAME: 'fixture', EXPRESSTURN_PASSWORD: 'fixture' };
  const servers = await generateIceServers('session', { ...legacy, TURN_DOMAIN: 'relay.invalid', TURN_SECRET: 'fixture' });
  expect(servers).toHaveLength(2);
  expect(servers[1].username).toEqual((Date.now() / 1000 + 3600) + ':session');
  expect(servers[1].credential).not.toBe('fixture');
  expect((await generateIceServers('session', legacy))[1].username).toBe('fixture');
  expect(await generateIceServers('session', { ...legacy, TURN_REQUIRE_EPHEMERAL: 'true' })).toHaveLength(1);
});

it('discards untrusted IP headers and stops at the first untrusted proxy hop', () => {
  vi.stubEnv('TRUSTED_PROXY_CIDRS', '');
  const req = {
    socket: { remoteAddress: '::ffff:192.0.2.1' },
    headers: { 'x-forwarded-for': '198.51.100.10, 203.0.113.2, 192.0.2.2', 'x-real-ip': '192.0.2.42', 'cf-connecting-ip': '192.0.2.43' },
  };
  expect(clientAddress(req)).toBe('192.0.2.1');
  expect([...toFetchHeaders(req)]).toEqual([]);
  const request = new Request('https://local', { headers: req.headers });
  expect(getClientIp(request)).toBe('unknown');
  vi.stubEnv('TRUSTED_PROXY_CIDRS', '192.0.2.1');
  expect(clientAddress(req)).toBe('192.0.2.2');
  vi.stubEnv('TRUSTED_PROXY_CIDRS', '192.0.2.0/24,2001:db8::/32');
  expect(getClientIp(request, { clientIp: clientAddress(req) })).toBe('203.0.113.2');
  req.socket.remoteAddress = '2001:db8::1';
  expect(clientAddress(req)).toBe('203.0.113.2');
  req.headers['x-forwarded-for'] = '198.51.100.10, invalid';
  expect(clientAddress(req)).toBe('2001:db8::1');
});
