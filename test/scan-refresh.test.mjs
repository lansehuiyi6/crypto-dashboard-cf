import test from 'node:test';
import assert from 'node:assert/strict';
import { DAILY_MAX, countExtra, cronCanSkip, refuseReason, scanView } from '../src/scan-refresh.js';
import { scanText } from '../public/scan-live.js';

const now = Date.UTC(2026, 11, 27, 12);
const ago = (m) => now - m * 60000;

test('数据超过 30 分钟才补扫', () => {
  assert.equal(refuseReason({ dataAt: ago(29), at: ago(40), ok: true }, now), 'fresh');
  assert.equal(refuseReason({ dataAt: ago(31), at: ago(40), ok: true }, now), '');
  assert.equal(refuseReason({}, now), '');
});
test('正在扫、刚失败过、没设 token 时都不重复触发', () => {
  assert.equal(refuseReason({ dataAt: ago(60), at: ago(3), ok: true }, now), 'running');
  assert.equal(refuseReason({ dataAt: ago(60), at: ago(3), ok: false, status: 502 }, now), 'cooldown');
  assert.equal(refuseReason({ dataAt: ago(60), at: ago(40), ok: false, status: 'missing' }, now), 'missing');
});
test('每天有上限，第二天重新算', () => {
  const s = { dataAt: ago(60), at: ago(60), ok: true, extra: { day: '2026-12-27', n: DAILY_MAX } };
  assert.equal(refuseReason(s, now), 'daily-limit');
  assert.equal(refuseReason(s, now + 86400000), '');
  assert.deepEqual(countExtra(s.extra, now + 86400000), { day: '2026-12-28', n: 1 });
  assert.ok((24 + DAILY_MAX) * 2050 < 100000 * 0.8, '最多也只用到每日写入额度的八成以内');
});
test('新数据到了就不再算正在更新；扫太久也不一直转圈', () => {
  assert.equal(scanView({ at: ago(6), ok: true, dataAt: ago(1) }, now).running, false);
  assert.equal(scanView({ at: ago(16), ok: true, dataAt: ago(60) }, now).running, false);
  assert.equal(scanView({ at: ago(6), ok: true, dataAt: ago(60) }, now).running, true);
});
test('刚补扫过，整点那次跳过', () => {
  assert.equal(cronCanSkip({ at: ago(10), ok: true }, now), true);
  assert.equal(cronCanSkip({ at: ago(10), ok: false }, now), false);
  assert.equal(cronCanSkip({ at: ago(60), ok: true }, now), false);
});
test('更新时写明先显示旧数据', () => {
  assert.equal(scanText({ running: true }, '50 分钟前'), '正在更新，约 6 分钟；先显示 50 分钟前 的数据');
  assert.equal(scanText({ running: false }, '5 分钟前'), '扫描数据 5 分钟前');
});
