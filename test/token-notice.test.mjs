import test from 'node:test';
import assert from 'node:assert/strict';
import { dispatchAndRecord, parseExpiry } from '../src/dispatch-scan.js';
import { tokenNotice } from '../public/token-notice.js';

const DAY = 86400000;
const now = Date.UTC(2027, 2, 1);
const env = { GITHUB_DISPATCH_TOKEN: 'secret-value', GITHUB_REPO: 'a/b' };

test('读得懂 GitHub 的到期时间', () => {
  assert.equal(parseExpiry('2027-03-27 03:00:00 UTC'), Date.UTC(2027, 2, 27, 3));
  assert.equal(parseExpiry('2027-03-27 03:00:00 -0500'), Date.UTC(2027, 2, 27, 8));
  assert.equal(parseExpiry(null), null);
});
test('只在 14 天内、失效或没设置时提醒', () => {
  const s = (left, x) => tokenNotice({ at: now, ok: true, status: 204, expiresAt: now + left * DAY, ...x }, now);
  assert.equal(s(15), '');
  assert.match(s(14), /还有 14 天到期/);
  assert.match(s(0.5), /不到 1 天就到期/);
  assert.match(s(-1, { ok: false, status: 401 }), /已到期/);
  assert.match(s(60, { ok: false, status: 401 }), /失效/);
  assert.equal(s(60, { ok: false, status: 502 }), '');
  assert.match(tokenNotice({ at: now, ok: false, status: 'missing' }, now), /还没设置/);
  assert.equal(tokenNotice({}, now), '');
});
test('成功记下到期日，失败也记下并继续报错，存不进去不影响扫描', async (t) => {
  let res = new Response(null, { status: 204, headers: { 'github-authentication-token-expiration': '2027-03-27 03:00:00 UTC' } });
  t.mock.method(globalThis, 'fetch', async () => res);
  const rows = [];
  const save = async (r) => { rows.push(r); };
  await dispatchAndRecord(env, save);
  assert.equal(rows[0].expiresAt, Date.UTC(2027, 2, 27, 3));
  await dispatchAndRecord(env, async () => { throw new Error('满了'); });
  res = new Response('', { status: 401 });
  await assert.rejects(dispatchAndRecord(env, save), /401/);
  assert.deepEqual([rows[1].ok, rows[1].status], [false, 401]);
  assert.ok(!JSON.stringify(rows).includes('secret-value'));
});
