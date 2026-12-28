/**
 * OnShare Signaling Service (Cloudflare Workers + Durable Objects)
 * Plain JavaScript (ES2022+) per TRD Sections 3, 4, 5, 6
 */

import { OtpRoom } from './otp-room.js';
import { Session } from './session.js';
import { Limiter } from './limiter.js';
import { allocateCode, hashAddress, getClientIp, lookup } from './utils.js';
import { createLogger } from './logger.js';

const log = createLogger('SignalingWorker');

function getWorkerNamespace(request, url, env) {
  if (env.NODE_ENV !== 'test') return 'default';
  return request.headers.get('x-test-worker-index') || url.searchParams.get('workerIndex') || 'default';
}

function getOtpKey(code, namespace) {
  return namespace && namespace !== 'default' ? `${namespace}:${code}` : code;
}

function getLimiterKey(ipHash, namespace) {
  return namespace && namespace !== 'default' ? `${namespace}:${ipHash}` : ipHash;
}

export { OtpRoom, Session, Limiter };

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (url.pathname.startsWith('/test/') && env.NODE_ENV !== 'test') {
      return new Response('Not Found', { status: 404 });
    }

    // Plain switch on the URL path (TRD section 5.1 - no Express)
    switch (url.pathname) {
      // 1. Health check route
      case '/health': {
        return Response.json({
          status: 'ok',
          service: 'onshare-signaling',
          timestamp: Date.now(),
        });
      }

      // Testing helper: expire an active code
      case '/test/expire-code': {
        const code = url.searchParams.get('code');
        if (!code || !env?.OTP_ROOM) {
          return new Response('Missing code', { status: 400 });
        }
        const namespace = getWorkerNamespace(request, url, env);
        const otpKey = getOtpKey(code, namespace);
        const otpStub = lookup(env.OTP_ROOM, otpKey);
        if (!otpStub) return new Response('Not found', { status: 404 });
        return otpStub.fetch(new Request('http://internal/expire'));
      }

      // Testing helper: reset rate limiter state
      case '/test/reset-limiter': {
        const namespace = getWorkerNamespace(request, url, env);
        if (env?.LIMITER?.clear) {
          env.LIMITER.clear(namespace);
        }
        return Response.json({ success: true, reset: true, namespace });
      }

      // 2. Receiver WebSocket connection (generates and binds 6-digit code)
      case '/ws/receiver': {
        if (request.headers.get('Upgrade') !== 'websocket') {
          return new Response('Expected WebSocket upgrade', { status: 426 });
        }

        const namespace = getWorkerNamespace(request, url, env);
        // Network address rate limit check (TRD 4.2)
        const ip = getClientIp(request, ctx);
        const ipHash = await hashAddress(ip);
        const limiterKey = getLimiterKey(ipHash, namespace);

        if (env?.LIMITER) {
          const limiterStub = env.LIMITER.get(env.LIMITER.idFromName(limiterKey));
          const checkRes = await limiterStub.fetch(new Request('http://internal/check', {
            method: 'POST',
            body: JSON.stringify({ action: 'create_code' }),
          }));

          if (!checkRes.ok) {
            const err = await checkRes.json().catch((parseErr) => { log.warn('Failed to parse limiter response', parseErr); return {}; });
            return Response.json(err, { status: 429 });
          }
        }

        // Check if client requested resuming an existing active code (e.g. page refresh)
        const resumeCode = url.searchParams.get('resumeCode');
        const resumeToken = url.searchParams.get('resumeToken');
        const targetUrl = new URL(request.url);
        targetUrl.searchParams.set('workerNamespace', namespace);
        targetUrl.searchParams.set('limiterKey', limiterKey);
        if (resumeToken && /^\d{6}$/.test(resumeCode)) {
          const room = lookup(env.OTP_ROOM, getOtpKey(resumeCode, namespace));
          if (room) {
            targetUrl.searchParams.set('code', resumeCode);
            const response = await room.fetch(new Request(targetUrl, request));
            if (response.status === 101) return response;
          }
        }
        targetUrl.searchParams.delete('resumeCode');
        targetUrl.searchParams.delete('resumeToken');
        const { response } = await allocateCode(env.OTP_ROOM, namespace, (room, code) => {
          targetUrl.searchParams.set('code', code);
          return room.fetch(new Request(targetUrl, request));
        });
        return response;
      }

      // 3. Sender WebSocket connection (creates or reclaims session)
      case '/ws/session': {
        if (request.headers.get('Upgrade') !== 'websocket') {
          return new Response('Expected WebSocket upgrade', { status: 426 });
        }

        const namespace = getWorkerNamespace(request, url, env);
        const sessionIdParam = url.searchParams.get('sessionId');
        const senderToken = url.searchParams.get('senderToken');
        const isReconnect = url.searchParams.has('sessionId') || url.searchParams.has('senderToken');
        if (isReconnect && (!sessionIdParam || !senderToken)) {
          return new Response('Invalid session credentials', { status: 401 });
        }

        // Rate check only on new sessions
        if (!isReconnect && env?.LIMITER) {
          const ip = getClientIp(request, ctx);
          const ipHash = await hashAddress(ip);
          const limiterKey = getLimiterKey(ipHash, namespace);
          const limiterStub = env.LIMITER.get(env.LIMITER.idFromName(limiterKey));
          const checkRes = await limiterStub.fetch(new Request('http://internal/check', {
            method: 'POST',
            body: JSON.stringify({ action: 'create_session' }),
          }));

          if (!checkRes.ok) {
            const err = await checkRes.json().catch((parseErr) => { log.warn('Failed to parse limiter response', parseErr); return {}; });
            return Response.json(err, { status: 429 });
          }
        }

        const sessionId = sessionIdParam || `sess_${crypto.randomUUID()}`;
        const targetUrl = new URL(request.url);
        targetUrl.searchParams.set('sessionId', sessionId);
        targetUrl.searchParams.set('role', 'sender');
        targetUrl.searchParams.set('workerNamespace', namespace);

        targetUrl.searchParams.set('intent', isReconnect ? 'resume' : 'create');
        const sessionStub = isReconnect ? lookup(env.SESSION, sessionId) : env.SESSION.get(env.SESSION.idFromName(sessionId));
        if (!sessionStub) return new Response('Invalid session credentials', { status: 401 });
        return sessionStub.fetch(new Request(targetUrl.toString(), request));
      }

      // 4. Receiver join WebSocket connection (after match)
      case '/ws/join': {
        if (request.headers.get('Upgrade') !== 'websocket') {
          return new Response('Expected WebSocket upgrade', { status: 426 });
        }

        const sessionId = url.searchParams.get('sessionId');
        const joinToken = url.searchParams.get('joinToken');

        if (!sessionId || !joinToken) {
          return new Response('Missing sessionId or joinToken', { status: 400 });
        }

        const targetUrl = new URL(request.url);
        targetUrl.searchParams.set('role', 'receiver');

        const sessionStub = lookup(env.SESSION, sessionId);
        if (!sessionStub) return new Response('Invalid session', { status: 401 });
        return sessionStub.fetch(new Request(targetUrl.toString(), request));
      }

      default:
        return new Response('OnShare Signaling Service', { status: 200 });
    }
  }
};
