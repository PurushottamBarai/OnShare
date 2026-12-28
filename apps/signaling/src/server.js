import http from 'node:http';
import worker from './index.js';
import { DIST_DIR } from './config.js';
import { createLogger } from './logger.js';
import { createRuntimeEnv } from './runtime-env.js';
import { createStaticHandler } from './http/static.js';
import { handleCanonicalRedirect } from './http/canonical.js';
import { handleSitemap } from './http/sitemap.js';
import { handleAnalyticsProxy } from './http/analytics.js';
import { handleFeedback } from './http/feedback.js';
import { handleWorkerRequest } from './http/worker.js';
import { attachWebSocketServer } from './http/websocket.js';

const log = createLogger('SignalingServer');

/**
 * Node.js Standalone Signaling Server (TRD Section 5.2 fallback)
 * Runs the exact same Durable Object logic in-memory with the ws library.
 */
export function createServer(port = 8787) {
  const env = createRuntimeEnv();
  const handleStaticFiles = createStaticHandler({ distDir: DIST_DIR });

  const server = http.createServer(async (req, res) => {
    const protocol = req.socket.encrypted ? 'https' : 'http';
    const host = req.headers.host || `localhost:${port}`;
    const url = new URL(req.url, `${protocol}://${host}`);

    if (handleCanonicalRedirect(req, res, url)) return;
    if (handleSitemap(req, res, url, { distDir: DIST_DIR })) return;
    if (handleAnalyticsProxy(req, res, url)) return;
    if (handleFeedback(req, res, url)) return;

    if (url.pathname.startsWith('/test/') && env.NODE_ENV !== 'test') {
      res.writeHead(404).end();
      return;
    }

    if (url.pathname === '/test/shutdown') {
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      res.end('{}');
      try {
        wss.close();
      } catch (err) {
        log.debug('WebSocket server already closed', err);
      }
      if (typeof server.closeAllConnections === 'function') {
        server.closeAllConnections();
      }
      await new Promise((resolve) => server.close(resolve));
      return;
    }

    const isWorkerEndpoint = url.pathname === '/health' || url.pathname.startsWith('/test/');
    if (!isWorkerEndpoint && handleStaticFiles(req, res, url)) return;

    await handleWorkerRequest(worker, env, req, res, url);
  });

  const wss = attachWebSocketServer(server, { worker, env, port });

  return new Promise((resolve) => {
    server.listen(port, '0.0.0.0', () => {
      globalThis.__signalingServer = server;
      resolve(server);
    });
  });
}

// Auto-run when executed directly
if (process.argv[1]?.endsWith('server.js')) {
  const PORT = process.env.PORT || 8787;
  createServer(PORT).then(() => {
    log.info(`OnShare standalone signaling service running on http://localhost:${PORT}`);
  });
}
