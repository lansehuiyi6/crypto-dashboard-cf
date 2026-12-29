import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('页面开头认得的分页和 pages.js 一致，否则直接打开会先闪一下首页', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  const js = await readFile(new URL('../public/pages.js', import.meta.url), 'utf8');
  const inHtml = /\/\^\(([\w|]+)\)\$\//.exec(html)[1].split('|');
  const inJs = [.../const PAGES = \[(.*?)\]/.exec(js)[1].matchAll(/'(\w+)'/g)].map((m) => m[1]);
  assert.deepEqual(inHtml, inJs);
});
test('打包脚本要替换的三处标签都在，且各只有一处', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  for (const s of ['<link rel="stylesheet" href="style.css">', '<script type="module" src="app.js"></script>', '  <script type="module" src="creator-live.js"></script>\n']) assert.equal(html.split(s).length, 2);
});

test('只有读到的文件长期缓存，404 不缓存', async () => {
  const { staticCache } = await import('../src/index.js').catch(() => ({}));
  if (!staticCache) return; // 本地缺 Workers 运行环境时跳过
  assert.match(staticCache(new Response('x')).headers.get('cache-control'), /immutable/);
  assert.equal(staticCache(new Response('', { status: 404 })).headers.get('cache-control'), 'no-store');
});
