import { BlockList, isIP } from 'node:net';
import { createLogger } from '../logger.js';

const log = createLogger('ProxyHeaders');

function normalize(address) {
  const value = address?.trim().toLowerCase() || '';
  if (value.startsWith('::ffff:') && isIP(value.slice(7)) === 4) return value.slice(7);
  if (isIP(value) === 6 && !value.includes('%')) return new URL('http://[' + value + ']').hostname.slice(1, -1);
  return isIP(value) === 4 ? value : '';
}

export function trustedProxies(config = '') {
  const list = new BlockList();
  for (const item of config.split(',').map(s => s.trim()).filter(Boolean)) {
    const [ip, bits, ...rest] = item.split('/');
    const family = isIP(ip);
    const type = family === 6 ? 'ipv6' : 'ipv4';
    if (!family || rest.length || (bits !== undefined && !/^\d+$/.test(bits))) {
      throw new Error('Invalid TRUSTED_PROXY_CIDRS entry');
    }
    if (bits === undefined) list.addAddress(ip, type);
    else list.addSubnet(ip, Number(bits), type);
  }
  return address => Boolean(address) && list.check(address, isIP(address) === 6 ? 'ipv6' : 'ipv4');
}

let cachedConfig;
let trusted;
export function clientAddress(req) {
  const config = process.env.TRUSTED_PROXY_CIDRS || '';
  if (config !== cachedConfig) {
    try {
      trusted = trustedProxies(config);
    } catch {
      log.warn('Invalid TRUSTED_PROXY_CIDRS. Ignoring all forwarded addresses.');
      trusted = () => false;
    }
    cachedConfig = config;
  }
  let current = normalize(req.socket?.remoteAddress);
  // Walk from the actual socket to the first untrusted hop. Never select a
  // caller-supplied leftmost value just because the nearest proxy is trusted.
  const chain = String(req.headers['x-forwarded-for'] || '').split(',');
  for (let i = chain.length - 1; i >= 0 && trusted(current); i--) {
    const next = normalize(chain[i]);
    if (!next) break;
    current = next;
  }
  return current || 'unknown';
}

export function toFetchHeaders(req, overrides = {}) {
  const headers = new Headers();

  for (const [key, value] of Object.entries(req.headers)) {
    if (!value || ['x-forwarded-for', 'x-real-ip', 'cf-connecting-ip', 'forwarded'].includes(key.toLowerCase())) continue;
    if (Array.isArray(value)) {
      value.forEach((item) => headers.append(key, item));
    } else {
      headers.set(key, value);
    }
  }

  for (const [key, value] of Object.entries(overrides)) {
    headers.set(key, value);
  }

  return headers;
}
