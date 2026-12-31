// @vitest-environment node
import { afterAll, beforeAll, expect, it } from 'vitest';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { createStaticHandler } from '../src/http/static.js';

let root;
let serve;
beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'onshare-static-'));
  await mkdir(path.join(root, 'assets'));
  await writeFile(path.join(root, 'index.html'), '<title>Default</title><meta name="description" content="" />');
  for (const file of ['assets/main-abc12345.js', 'favicon.svg', 'manifest.json', 'sitemap.xml']) {
    await writeFile(path.join(root, file), file);
  }
  serve = createStaticHandler({ distDir: root });
});

afterAll(async () => {
  if (root) await rm(root, { recursive: true });
});

async function request(pathname, method = 'GET') {
  const res = new PassThrough();
  const headers = new Headers();
  res.setHeader = (name, value) => headers.set(name, value);
  let body = '';
  res.on('data', chunk => { body += chunk; });
  const handled = await serve({ method }, res, { pathname });
  return { handled, body, headers };
}

it('streams assets and serves the sitemap inline', async () => {
  const result = await request('/sitemap.xml');
  expect(result.body).toBe('sitemap.xml');
  expect(result.headers.get('Content-Disposition')).toBe('inline');
  expect((await request('/favicon.svg')).body).toBe('favicon.svg');
});

it('omits HEAD bodies, preserves SPA routes and ignores writes', async () => {
  expect((await request('/favicon.svg', 'HEAD')).body).toBe('');
  expect((await request('/receive')).body).toContain('Receive Files');
  expect((await request('/receive', 'POST')).handled).toBe(false);
});

it('only gives fingerprinted assets an immutable cache lifetime', async () => {
  for (const file of ['/favicon.svg', '/manifest.json', '/sitemap.xml', '/']) {
    expect((await request(file)).headers.get('Cache-Control')).toBe('no-cache');
  }
  expect((await request('/assets/main-abc12345.js')).headers.get('Cache-Control')).toContain('immutable');
});

it('uses the current file limit and canonical about route before JavaScript runs', async () => {
  expect((await request('/')).body).toContain('up to 40 GB');
  expect((await request('/about-us/')).body).toEqual((await request('/about')).body);
});
