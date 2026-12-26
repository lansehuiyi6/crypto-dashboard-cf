import test from 'node:test';
import assert from 'node:assert/strict';
import { WARMUP, scanReversal } from '../public/reversal-core.js';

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
