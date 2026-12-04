import { createLogger } from '../logger.js';
import { toFetchHeaders } from './headers.js';

const log = createLogger('WorkerHttp');

export async function handleWorkerRequest(worker, env, req, res, url) {
  const workerReq = new Request(url.toString(), {
    method: req.method,
    headers: toFetchHeaders(req),
  });

  try {
    const workerRes = await worker.fetch(workerReq, env);
    res.statusCode = workerRes.status;
    workerRes.headers.forEach((value, key) => {
      res.setHeader(key, value);
    });
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    const body = await workerRes.arrayBuffer();
    res.end(Buffer.from(body));
  } catch (err) {
    log.error('Worker request handler failed', err, { path: url.pathname, method: req.method });
    res.statusCode = 500;
    res.end('Internal Server Error');
  }
}
