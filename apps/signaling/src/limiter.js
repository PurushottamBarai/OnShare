/**
 * Limiter Durable Object (TRD Section 4.2 & 5.1)
 * Tracks rate limits and failed attempts per hashed network address
 */
import { readJsonObject } from './utils.js';
import { SERVICE_CONFIG } from './constants.js';

const { rateLimit } = SERVICE_CONFIG;

export async function checkLimit(env, key, action) {
  if (!env.LIMITER) return null;
  const limiter = env.LIMITER.get(env.LIMITER.idFromName(key));
  const response = await limiter.fetch(new Request('http://internal/check', {
    method: 'POST',
    body: JSON.stringify({ action }),
  }));
  return response.ok ? null : response;
}

export async function recordCodeFailure(env, key) {
  if (!env.LIMITER || !key) return;
  const limiter = env.LIMITER.get(env.LIMITER.idFromName(key));
  await limiter.fetch(new Request('http://internal/record', {
    method: 'POST',
    body: JSON.stringify({ type: 'failure' }),
  }));
}

export async function rejectionPayload(response) {
  if (response.status >= 500) {
    return { code: 'INTERNAL_ERROR', message: 'Service busy. Please try again later.' };
  }
  if (response.status === 429) {
    const details = await readJsonObject(response);
    return { code: 'RATE_LIMITED', message: 'Too many requests', retryAfter: details.retryAfter };
  }
  return { code: response.status === 401 ? 'UNAUTHORIZED' : 'BAD_MESSAGE', message: 'Connection rejected' };
}

function limited(retryAfter, message) {
  return Response.json({ allowed: false, error: 'RATE_LIMITED', retryAfter, message }, { status: 429 });
}

export class Limiter {
  constructor() {
    this.reset();
  }

  reset() {
    this.lastAccess = Date.now();
    this.broadcastAttempts = [];
    this.failedAttempts = [];
    this.createdCodes = [];
    this.createdSessions = [];
    this.lockedUntil = 0;
    this.lockoutCount = 0;
  }

  canEvict(now) {
    return now >= this.lockedUntil && now - this.lastAccess >= rateLimit.windowMs;
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/reset') {
      this.reset();
      return Response.json({ success: true });
    }
    if (!['/check', '/record'].includes(url.pathname)) {
      return new Response('Not Found', { status: 404 });
    }

    // Do not yield between checking and charging the sliding window.
    const body = await readJsonObject(request);
    const now = Date.now();
    this.lastAccess = now;
    const cutoff = now - rateLimit.windowMs;
    this.failedAttempts = this.failedAttempts.filter(t => t > cutoff);

    if (url.pathname === '/record') {
      if (body.type === 'failure' && this.lockedUntil <= now) {
        this.failedAttempts.push(now);
        if (this.failedAttempts.length >= rateLimit.maxFailures) this.applyLockout(now);
      }
      return Response.json({ success: true, count: this.failedAttempts.length });
    }
    return this.check(body.action, now, cutoff);
  }

  check(action, now, cutoff) {
    if (this.lockedUntil <= now && this.failedAttempts.length >= rateLimit.maxFailures) {
      this.applyLockout(now);
    }
    if (this.lockedUntil > now) {
      return limited(Math.ceil((this.lockedUntil - now) / 1000));
    }
    if (action === 'join_broadcast') {
      this.broadcastAttempts = this.broadcastAttempts.filter(t => t > cutoff);
      if (this.broadcastAttempts.length >= rateLimit.maxBroadcastAttempts) {
        return limited(Math.ceil((this.broadcastAttempts[0] - cutoff) / 1000));
      }
      this.broadcastAttempts.push(now);
    }
    if (action === 'create_code' || action === 'create_session') {
      const code = action === 'create_code';
      const key = code ? 'createdCodes' : 'createdSessions';
      this[key] = this[key].filter(t => t > cutoff);
      if (this[key].length >= rateLimit.maxCreationsPerWindow) {
        const label = code ? 'Code' : 'Session';
        return limited(rateLimit.quotaRetryAfterSeconds, label + ' creation rate limit exceeded');
      }
      this[key].push(now);
    }
    return Response.json({ allowed: true });
  }

  applyLockout(now) {
    this.lockoutCount++;
    // Escalating lockout: 1 min, 5 min, 15 min...
    const durations = rateLimit.lockoutDurationsMs;
    const duration = durations[Math.min(this.lockoutCount - 1, durations.length - 1)];
    this.lockedUntil = now + duration;
  }
}
