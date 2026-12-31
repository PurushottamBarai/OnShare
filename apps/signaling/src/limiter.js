/**
 * Limiter Durable Object (TRD Section 4.2 & 5.1)
 * Tracks rate limits and failed attempts per hashed network address
 */
import { createLogger } from './logger.js';
import { SERVICE_CONFIG } from './constants.js';

const log = createLogger('Limiter');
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
    const details = await response.json().catch(() => ({}));
    return { code: 'RATE_LIMITED', message: 'Too many requests', retryAfter: details.retryAfter };
  }
  return { code: response.status === 401 ? 'UNAUTHORIZED' : 'BAD_MESSAGE', message: 'Connection rejected' };
}

export class Limiter {
  constructor(state, env) {
    this.state = state;
    this.env = env;

    // In-memory sliding windows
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
    const now = Date.now();
    this.lastAccess = now;

    // Clean up expired entries (10 min window)
    const tenMinAgo = now - rateLimit.windowMs;
    this.failedAttempts = this.failedAttempts.filter(t => t > tenMinAgo);
    this.createdCodes = this.createdCodes.filter(t => t > tenMinAgo);
    this.createdSessions = this.createdSessions.filter(t => t > tenMinAgo);

    if (url.pathname === '/check') {
      const { action } = await request.json().catch((err) => { log.debug('Failed to parse limiter check body; using empty object', err); return {}; });

      // Check active lockout
      if (this.lockedUntil > now) {
        const retryAfter = Math.ceil((this.lockedUntil - now) / 1000);
        return Response.json({
          allowed: false,
          error: 'RATE_LIMITED',
          retryAfter,
        }, { status: 429 });
      }

      // Check failed attempts (max 200 per 10 min)
      if (this.failedAttempts.length >= rateLimit.maxFailures) {
        this.applyLockout(now);
        const retryAfter = Math.ceil((this.lockedUntil - now) / 1000);
        return Response.json({
          allowed: false,
          error: 'RATE_LIMITED',
          retryAfter,
        }, { status: 429 });
      }

      // Check creation quotas (max 3000 per 10 min)
      if (action === 'create_code' && this.createdCodes.length >= rateLimit.maxCreationsPerWindow) {
        return Response.json({
          allowed: false,
          error: 'RATE_LIMITED',
          message: 'Code creation rate limit exceeded',
          retryAfter: rateLimit.quotaRetryAfterSeconds,
        }, { status: 429 });
      }

      if (action === 'create_session' && this.createdSessions.length >= rateLimit.maxCreationsPerWindow) {
        return Response.json({
          allowed: false,
          error: 'RATE_LIMITED',
          message: 'Session creation rate limit exceeded',
          retryAfter: rateLimit.quotaRetryAfterSeconds,
        }, { status: 429 });
      }

      if (action === 'join_broadcast') {
        this.broadcastAttempts = this.broadcastAttempts.filter(t => t > tenMinAgo);
        if (this.broadcastAttempts.length >= rateLimit.maxBroadcastAttempts) {
          return Response.json({ error: 'RATE_LIMITED' }, { status: 429 });
        }
        this.broadcastAttempts.push(now);
      }

      // Charge the same turn that checks the quota, before another request can run.
      if (action === 'create_code') this.createdCodes.push(now);
      if (action === 'create_session') this.createdSessions.push(now);
      return Response.json({ allowed: true });
    }

    if (url.pathname === '/record') {
      const { type } = await request.json().catch((err) => { log.debug('Failed to parse limiter record body; using empty object', err); return {}; });
      if (type === 'failure') {
        this.failedAttempts.push(now);
        if (this.failedAttempts.length >= rateLimit.maxFailures) {
          this.applyLockout(now);
        }
      } else if (type === 'create_code') {
        this.createdCodes.push(now);
      } else if (type === 'create_session') {
        this.createdSessions.push(now);
      }
      return Response.json({ success: true, count: this.failedAttempts.length });
    }

    if (url.pathname === '/reset') {
      this.broadcastAttempts = [];
      this.failedAttempts = [];
      this.createdCodes = [];
      this.createdSessions = [];
      this.lockedUntil = 0;
      this.lockoutCount = 0;
      return Response.json({ success: true });
    }

    return new Response('Not Found', { status: 404 });
  }

  applyLockout(now) {
    this.lockoutCount++;
    // Escalating lockout: 1 min, 5 min, 15 min...
    const durations = rateLimit.lockoutDurationsMs;
    const duration = durations[Math.min(this.lockoutCount - 1, durations.length - 1)];
    this.lockedUntil = now + duration;
  }
}
