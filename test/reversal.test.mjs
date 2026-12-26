import test from 'node:test';
import assert from 'node:assert/strict';
import { WARMUP, scanHourly, scanReversal } from '../public/reversal-core.js';

const make = (f, n = 460) => Array.from({ length: n }, (_, i) => {
  const c = f(i);
  const o = i ? f(i - 1) : c;
  return { t: i * 900000, o, c, h: Math.max(o, c) + 0.2, l: Math.min(o, c) - 0.2, q: 1000, buy: 500 };
});
const upThenDown = (i) => (i < 400 ? 100 + i * 0.1 : 140 - (i - 399) * 0.3);

test('长期多头排列后转弱，只给一次试空', () => {
  const { trades } = scanReversal('X', make(upThenDown));
  assert.equal(trades.length, 1);
  assert.equal(trades[0].side, -1);
  assert.ok(trades[0].ride >= 60 && trades[0].at > 400 * 900000);
  assert.equal(trades[0].state, 'goal');
});
test('反过来是试多，盈亏方向正确', () => {
  const { trades } = scanReversal('X', make((i) => 300 - upThenDown(i)));
  assert.equal(trades[0].side, 1);
  assert.ok(trades[0].move > 0);
});
test('排列不够久不触发；K 线不够不算', () => {
  assert.equal(scanReversal('X', make((i) => 100 + Math.sin(i / 6) * 2)).trades.length, 0);
  assert.deepEqual(scanReversal('X', make(upThenDown, WARMUP)), { trades: [], watch: null });
});
test('触发只看当时已收盘的 K，后面的不影响', () => {
  const all = make(upThenDown);
  const t = scanReversal('X', all).trades[0];
  const cut = scanReversal('X', all.slice(0, t.i)).trades[0];
  assert.deepEqual([cut.at, cut.side, cut.state], [t.at, t.side, 'open']);
  assert.ok(cut.stop > cut.entry && cut.goal < cut.entry);
});

test('1 小时：涨超 5% 后转弱给试空，止损在上方，反过来给试多', () => {
  const rise = (i) => (i < 440 ? 100 + i * 0.08 : 135.2 - (i - 439) * 0.16);
  const a = scanHourly('X', make(rise, 480));
  assert.equal(a.length, 1);
  assert.equal(a[0].side, -1);
  assert.ok(a[0].stop > a[0].entry && a[0].at % 3600000 === 0);
  const b = scanHourly('X', make((i) => 260 - rise(i), 480));
  assert.equal(b[0].side, 1);
  assert.ok(b[0].stop < b[0].entry);
});
test('1 小时：K 线中间有缺口就不算', () => {
  const bars = make((i) => (i < 440 ? 100 + i * 0.08 : 135.2 - (i - 439) * 0.16), 481);
  bars.splice(200, 1);
  assert.deepEqual(scanHourly('X', bars), []);
});
