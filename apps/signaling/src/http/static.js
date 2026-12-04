import fs from 'node:fs';
import path from 'node:path';
import { createLogger } from '../logger.js';
import { applyRouteSeo } from './seo.js';

const log = createLogger('StaticFiles');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.xml': 'text/xml; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.webp': 'image/webp',
};

export function createStaticHandler({ distDir }) {
  return function handleStaticFiles(req, res, url) {
    if (fs.existsSync(distDir) === false || (req.method !== 'GET' && req.method !== 'HEAD')) {
      return false;
    }

    const sanitizedPath = path.normalize(url.pathname).replace(/^(\.\.[/\\])+/, '');
    const filePath = path.join(distDir, sanitizedPath);

    if (!filePath.startsWith(distDir)) {
      return false;
    }

    try {
      const stat = fs.existsSync(filePath) ? fs.statSync(filePath) : null;
      if (stat && stat.isFile()) {
        const ext = path.extname(filePath).toLowerCase();
        res.statusCode = 200;
        res.setHeader('Content-Type', MIME_TYPES[ext] || 'application/octet-stream');
        res.removeHeader('Content-Disposition');
        if (ext !== '.html' && ext !== '.xml' && ext !== '.txt') {
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        } else {
          res.setHeader('Cache-Control', 'no-cache');
        }
        res.end(fs.readFileSync(filePath));
        return true;
      }

      const indexPath = path.join(distDir, 'index.html');
      if (fs.existsSync(indexPath)) {
        const html = applyRouteSeo(fs.readFileSync(indexPath, 'utf-8'), url.pathname);
        res.statusCode = 200;
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache');
        res.end(html);
        return true;
      }
    } catch (err) {
      log.error('Failed to serve static asset; falling back to worker handler', err, {
        path: url.pathname,
      });
    }

    return false;
  };
}
