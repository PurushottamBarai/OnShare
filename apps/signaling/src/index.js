/**
 * OnShare Signaling Service (Cloudflare Workers + Durable Objects)
 */

import { OtpRoom } from './otp-room.js';
import { Session } from './session.js';
import { Limiter, checkLimit } from './limiter.js';
import { allocateCode, namespacedKey, hashAddress, getClientIp, lookup } from './utils.js';

async function clientKey(request, ctx, namespace) {
  return namespacedKey(await hashAddress(getClientIp(request, ctx)), namespace);
}

function getWorkerNamespace(request, url, env) {
  if (env.NODE_ENV !== 'test') return 'default';
  return request.headers.get('x-test-worker-index') || url.searchParams.get('workerIndex') || 'default';
}

export { OtpRoom, Session, Limiter };

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (url.pathname.startsWith('/test/') && env.NODE_ENV !== 'test') {
      return new Response('Not Found', { status: 404 });
    }

    switch (url.pathname) {
      case '/health': {
        return Response.json({
          status: 'ok',
          service: 'onshare-signaling',
          timestamp: Date.now(),
        });
      }

      case '/test/expire-code': {
        const code = url.searchParams.get('code');
        if (!code || !env?.OTP_ROOM) {
          return new Response('Missing code', { status: 400 });
        }
        const namespace = getWorkerNamespace(request, url, env);
        const otpKey = namespacedKey(code, namespace);
        const otpStub = lookup(env.OTP_ROOM, otpKey);
        if (!otpStub) return new Response('Not found', { status: 404 });
        return otpStub.fetch(new Request('http://internal/expire'));
      }

      case '/test/reset-limiter': {
        const namespace = getWorkerNamespace(request, url, env);
        if (env?.LIMITER?.clear) {
          env.LIMITER.clear(namespace);
        }
        return Response.json({ success: true, reset: true, namespace });
      }

      case '/ws/receiver': {
        if (request.headers.get('Upgrade') !== 'websocket') {
          return new Response('Expected WebSocket upgrade', { status: 426 });
        }

        const namespace = getWorkerNamespace(request, url, env);
        const limiterKey = await clientKey(request, ctx, namespace);
        const rejection = await checkLimit(env, limiterKey, 'create_code');
        if (rejection) return rejection;

        const resumeCode = url.searchParams.get('resumeCode');
        const resumeToken = url.searchParams.get('resumeToken');
        const targetUrl = new URL(request.url);
        targetUrl.searchParams.set('workerNamespace', namespace);
        targetUrl.searchParams.set('limiterKey', limiterKey);
        if (resumeToken && /^\d{6}$/.test(resumeCode)) {
          const room = lookup(env.OTP_ROOM, namespacedKey(resumeCode, namespace));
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
        const key = await clientKey(request, ctx, namespace);
        if (!isReconnect) {
          const rejection = await checkLimit(env, key, 'create_session');
          if (rejection) return rejection;
        }

        const sessionId = sessionIdParam || `sess_${crypto.randomUUID()}`;
        const targetUrl = new URL(request.url);
        targetUrl.searchParams.set('sessionId', sessionId);
        targetUrl.searchParams.set('role', 'sender');
        targetUrl.searchParams.set('limiterKey', key);
        targetUrl.searchParams.set('workerNamespace', namespace);

        targetUrl.searchParams.set('intent', isReconnect ? 'resume' : 'create');
        const sessionStub = isReconnect ? lookup(env.SESSION, sessionId) : env.SESSION.get(env.SESSION.idFromName(sessionId));
        if (!sessionStub) return new Response('Invalid session credentials', { status: 401 });
        return sessionStub.fetch(new Request(targetUrl.toString(), request));
      }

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
