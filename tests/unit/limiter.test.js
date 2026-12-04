import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Limiter } from '../../apps/signaling/src/limiter.js';

function limiterRequest(path, body) {
  return new Request(`https://limiter.local${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

function record(limiter, type) {
  return limiter.fetch(limiterRequest('/record', { type }));
}

function check(limiter, action) {
  return limiter.fetch(limiterRequest('/check', { action }));
}

describe('Limiter rate-limit edge cases', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('locks after 200 failures and clears the window after ten minutes', async () => {
    const limiter = new Limiter({}, {});

    for (let i = 0; i < 199; i++) {
      await record(limiter, 'failure');
    }
    expect((await check(limiter, 'add_receiver')).status).toBe(200);

    await record(limiter, 'failure');
    const locked = await check(limiter, 'add_receiver');
    expect(locked.status).toBe(429);
    expect(await locked.json()).toMatchObject({ allowed: false, retryAfter: 60 });

    vi.advanceTimersByTime((10 * 60000) + 1);
    const allowed = await check(limiter, 'add_receiver');
    expect(allowed.status).toBe(200);
    expect(await allowed.json()).toEqual({ allowed: true });
  });

  it('escalates repeated lockouts and cleans up failures after the ten-minute window', async () => {
    const limiter = new Limiter({}, {});

    for (let i = 0; i < 200; i++) {
      await record(limiter, 'failure');
    }

    expect((await check(limiter, 'add_receiver')).status).toBe(429);

    vi.advanceTimersByTime(60000);
    const second = await check(limiter, 'add_receiver');
    expect(second.status).toBe(429);
    expect(await second.json()).toMatchObject({ retryAfter: 300 });

    vi.advanceTimersByTime(5 * 60000);
    const third = await check(limiter, 'add_receiver');
    expect(third.status).toBe(429);
    expect(await third.json()).toMatchObject({ retryAfter: 900 });

    vi.advanceTimersByTime(15 * 60000);
    expect((await check(limiter, 'add_receiver')).status).toBe(200);
  });

  it('enforces code and session creation quotas independently', async () => {
    const limiter = new Limiter({}, {});
    limiter.createdCodes = new Array(3000).fill(Date.now());

    const codeLimited = await check(limiter, 'create_code');
    expect(codeLimited.status).toBe(429);
    expect(await codeLimited.json()).toMatchObject({
      error: 'RATE_LIMITED',
      message: 'Code creation rate limit exceeded',
    });

    expect((await check(limiter, 'create_session')).status).toBe(200);

    limiter.createdSessions = new Array(3000).fill(Date.now());
    const sessionLimited = await check(limiter, 'create_session');
    expect(sessionLimited.status).toBe(429);
    expect(await sessionLimited.json()).toMatchObject({
      error: 'RATE_LIMITED',
      message: 'Session creation rate limit exceeded',
    });
  });

  it('resets counters and lockout state', async () => {
    const limiter = new Limiter({}, {});

    for (let i = 0; i < 200; i++) {
      await record(limiter, 'failure');
    }
    expect((await check(limiter, 'add_receiver')).status).toBe(429);

    await limiter.fetch(limiterRequest('/reset'));
    expect(limiter.failedAttempts).toEqual([]);
    expect(limiter.lockedUntil).toBe(0);
    expect((await check(limiter, 'add_receiver')).status).toBe(200);
  });

  it('treats malformed bodies and unknown paths safely', async () => {
    const limiter = new Limiter({}, {});

    const malformedCheck = await limiter.fetch(new Request('https://limiter.local/check', {
      method: 'POST',
      body: '{not-json',
    }));
    expect(malformedCheck.status).toBe(200);
    expect(await malformedCheck.json()).toEqual({ allowed: true });

    const malformedRecord = await limiter.fetch(new Request('https://limiter.local/record', {
      method: 'POST',
      body: '{not-json',
    }));
    expect(await malformedRecord.json()).toEqual({ success: true, count: 0 });

    const missing = await limiter.fetch(new Request('https://limiter.local/unknown'));
    expect(missing.status).toBe(404);
  });
});
