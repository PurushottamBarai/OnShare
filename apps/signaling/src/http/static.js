import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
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

async function fileExists(file) {
  try {
    return (await stat(file)).isFile();
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return false;
    throw err;
  }
}

export function createStaticHandler({ distDir }) {
  const root = path.resolve(distDir);
  const index = path.join(root, 'index.html');

  return async function handleStaticFiles(req, res, url) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return false;
    const file = path.resolve(root, '.' + url.pathname);
    if (file !== root && !file.startsWith(root + path.sep)) return false;

    try {
      if (file !== index && await fileExists(file)) {
        const ext = path.extname(file).toLowerCase();
        res.setHeader('Content-Type', MIME_TYPES[ext] || 'application/octet-stream');
        if (url.pathname === '/sitemap.xml') res.setHeader('Content-Disposition', 'inline');
        const hashed = /^\/assets\/[^/]+-[\w-]{8}\.[\w]+$/.test(url.pathname);
        const cache = hashed ? 'public, max-age=31536000, immutable' : 'no-cache';
        res.setHeader('Cache-Control', cache);
        if (req.method === 'HEAD') res.end();
        else await pipeline(createReadStream(file), res);
        return true;
      }

      if (url.pathname === '/sitemap.xml' || !(await fileExists(index))) return false;
      const html = req.method === 'HEAD' ? undefined : applyRouteSeo(await readFile(index, 'utf8'), url.pathname);
      res.setHeader('Content-Type', MIME_TYPES['.html']);
      res.setHeader('Cache-Control', 'no-cache');
      res.end(html);
    } catch (err) {
      if (res.destroyed) return true;
      log.error('Could not serve static file', err, { path: url.pathname });
      if (res.headersSent) res.destroy();
      else res.writeHead(500).end();
    }
    return true;
  };
}
