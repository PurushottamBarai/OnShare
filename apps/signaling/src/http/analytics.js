import https from 'node:https';
import { createLogger } from '../logger.js';

const log = createLogger('AnalyticsProxy');

const GA_SCRIPT_URL = 'https://www.googletagmanager.com/gtag/js?id=G-77T9MNGB02';

export function handleAnalyticsProxy(req, res, url) {
  if (url.pathname === '/analytics/gtag.js') {
    https.get(GA_SCRIPT_URL, (proxyRes) => {
      res.statusCode = proxyRes.statusCode || 200;
      res.setHeader('Content-Type', 'application/javascript; charset=UTF-8');
      res.setHeader('Cache-Control', 'public, max-age=7200');
      proxyRes.pipe(res);
    }).on('error', (err) => {
      log.warn('Failed to proxy analytics script', err);
      res.statusCode = 502;
      res.end('/* analytics proxy error */');
    });
    return true;
  }

  if (url.pathname === '/analytics/collect' || url.pathname === '/analytics/g/collect') {
    const gaUrl = `https://www.google-analytics.com/g/collect${url.search}`;
    const clientIp = req.headers['x-forwarded-for'] || req.socket.remoteAddress || '';
    const options = {
      method: req.method,
      headers: {
        'user-agent': req.headers['user-agent'] || '',
        'x-forwarded-for': clientIp,
        'content-type': req.headers['content-type'] || 'text/plain',
      }
    };

    const proxyReq = https.request(gaUrl, options, (proxyRes) => {
      res.statusCode = proxyRes.statusCode || 204;
      res.end();
    });

    proxyReq.on('error', (err) => {
      log.debug('Failed to proxy analytics event', err);
      res.statusCode = 204;
      res.end();
    });

    req.pipe(proxyReq);
    return true;
  }

  return false;
}
