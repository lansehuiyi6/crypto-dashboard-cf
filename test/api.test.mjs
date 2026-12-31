import test from 'node:test';
import assert from 'node:assert/strict';
import { readApi } from '../public/api.js';

const ok = (v) => ({ ok: true, status: 200, json: async () => v });
const stuck = (signal) => new Promise((_, no) => { const keep = setInterval(() => {}, 5); signal.addEventListener('abort', () => { clearInterval(keep); no(signal.reason); }); });

test('卡住会超时并重试：没有响应、内容收不完都算', async () => {
  let n = 0;
  assert.equal(await readApi('/x', { waits: [20, 500], get: (u, o) => (n++ ? ok(7) : stuck(o.signal)) }), 7);
  n = 0;
  assert.equal(await readApi('/x', { waits: [20, 500], get: async (u, o) => (n++ ? ok(8) : { ok: true, json: () => stuck(o.signal) }) }), 8);
  await assert.rejects(readApi('/x', { waits: [10, 10], get: (u, o) => stuck(o.signal) }), /读取超时/);
});
test('4xx 不重试，5xx 重试一次', async () => {
  let n = 0;
  await assert.rejects(readApi('/x', { get: async () => { n++; return { ok: false, status: 404 }; } }), /404/);
  assert.equal(n, 1);
  n = 0;
  assert.equal(await readApi('/x', { get: async () => (n++ ? ok(1) : { ok: false, status: 503 }) }), 1);
});
