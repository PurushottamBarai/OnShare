export function handleCanonicalRedirect(req, res, url) {
  const hostname = (req.headers.host || '').toLowerCase().split(':')[0];
  const canonicalHost = (process.env.CANONICAL_HOST || '')
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\/+$/, '');
  const isLocalHost = hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1';

  if (!canonicalHost || isLocalHost || hostname === canonicalHost) {
    return false;
  }

  if (url.pathname === '/robots.txt') {
    res.statusCode = 200;
    res.setHeader('Content-Type', 'text/plain');
    res.end('User-agent: *\nDisallow: /\n');
    return true;
  }

  res.statusCode = 301;
  res.setHeader('Location', `https://${canonicalHost}${req.url}`);
  res.end();
  return true;
}
