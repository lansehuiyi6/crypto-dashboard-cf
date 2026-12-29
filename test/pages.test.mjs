import test from 'node:test';
import assert from 'node:assert/strict';

test('开页后才登记的任务：当前页马上跑，别的页不跑', async () => {
  const el = { textContent: '', addEventListener() {}, setAttribute() {}, removeAttribute() {}, dataset: {} };
  globalThis.location = { hash: '#home' };
  globalThis.document = { body: { dataset: { page: 'home' } }, documentElement: el, getElementById: () => el, querySelectorAll: () => [], addEventListener() {} };
  globalThis.window = { addEventListener() {}, scrollTo() {} };
  const real = globalThis.setInterval;
  globalThis.setInterval = () => 0;
  const { initPages, pageJob } = await import('../public/pages.js');
  const ran = [];
  pageJob('home', 1000, () => ran.push('早登记'));
  assert.equal(ran.length, 0);
  initPages();
  pageJob('home', 1000, () => ran.push('晚登记'));
  pageJob('radar', 1000, () => ran.push('别的页'));
  await new Promise((r) => setTimeout(r, 5));
  globalThis.setInterval = real;
  assert.deepEqual(ran, ['早登记', '晚登记']);
});
