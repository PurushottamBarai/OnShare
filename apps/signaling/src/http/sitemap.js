import fs from 'node:fs';
import path from 'node:path';

export function handleSitemap(req, res, url, { distDir }) {
  if (url.pathname !== '/sitemap.xml') {
    return false;
  }

  const sitemapPath = path.join(distDir, 'sitemap.xml');
  if (!fs.existsSync(sitemapPath)) {
    return false;
  }

  res.statusCode = 200;
  res.setHeader('Content-Type', 'text/xml; charset=utf-8');
  res.setHeader('Content-Disposition', 'inline');
  res.setHeader('Cache-Control', 'no-cache');
  res.end(fs.readFileSync(sitemapPath));
  return true;
}
