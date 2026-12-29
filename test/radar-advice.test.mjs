import test from 'node:test';
import assert from 'node:assert/strict';
import { BAR_MS, PLAN_HOLD, adviceOf, episodes, mergeRows } from '../public/radar-core.js';
import { cellsOf, stripCells } from '../public/tf-strip.js';

// 直接给特征，触发点固定在第 10 根
const run = ({ side = 1, oz = 3, f4 = 0, btc = 0, after = (k) => 100 + k * 0.1, n = 70, rv = 3 } = {}) => {
  const bars = Array.from({ length: n }, (_, i) => {
    const c = i <= 10 ? 100 : after(i - 10);
    const o = i <= 11 ? 100 : after(i - 11);
    return { t: i * BAR_MS, o, c, h: Math.max(o, c), l: Math.min(o, c) };
  });
  const x = { i: 10, t: 11 * BAR_MS, price: 100, mv: side * 2.5, rv, fz: side * 2.5, oz, f4: side * f4, sigma: 0.01, r4: 0.02, net: 1, o4: 0.1, d24: 0 };
  return episodes('XUSDT', bars, [x], new Map([[x.t, { r16: side * btc }]]))[0];
};
const at = (ep, bars) => adviceOf(ep, ep.t + bars * BAR_MS);

test('独立启动：1 小时内试多 / 试空，之后别再追', () => {
  const up = run({ n: 30 });
  assert.deepEqual([at(up, 1).text, at(up, 1).dir, at(up, 1).go], ['试多', 'long', true]);
  assert.deepEqual([at(up, 6).text, at(up, 6).go], ['持多中，别再追', false]);
  assert.equal(up.plan.entry, 100);
  assert.ok(Math.abs(up.plan.stop - 97) < 1e-9);
  const dn = run({ side: -1, n: 30, after: (k) => 100 - k * 0.1 });
  assert.equal(at(dn, 1).text, '试空');
  assert.ok(Math.abs(dn.plan.stop - 103) < 1e-9 && dn.plan.move > 0);
});
test('止损和到期各自结束；跳空按开盘价算', () => {
  const s = run({ after: (k) => 100 - k });
  assert.equal(s.plan.state, 'stop');
  assert.ok(s.plan.move <= -0.03);
  assert.equal(at(s, 20).text, '试多已止损');
  const t = run();
  assert.equal(t.plan.state, 'time');
  assert.ok(Math.abs(t.plan.exit - (100 + PLAN_HOLD * 0.1)) < 1e-9);
});
test('跟随大盘、已持续、平仓类都不给单子', () => {
  const texts = [run({ btc: 0.01 }), run({ f4: 2 }), run({ side: -1, btc: 0.01 }), run({ side: -1, f4: 2 }), run({ oz: -3, rv: 4 }), run({ oz: -1.8 }), run({ side: -1, oz: -3 })]
    .map((e) => { assert.equal(e.plan, null); const a = at(e, 1); assert.equal(a.go, false); assert.equal(a.dir, ''); return a.text; });
  assert.deepEqual(texts, ['别追多', '别追多', '别追空', '不开', '别追多', '不开', '不开']);
});
test('小格：没读到、太新、方向计数', () => {
  const board = { '1m': { X: { pulse: { dir: 'long' } } }, '5m': { X: { pulse: { dir: 'long' } } }, '15m': { X: null }, '1h': { X: { combined: { dir: 'short', label: '共振做空', reason: '' } } }, '4h': { X: null }, '1d': { X: null }, shortHistory: { X: { '1d': true } } };
  const c = cellsOf('X', board);
  assert.deepEqual([c.ltf.text, c.m15.text, c.h1.text, c.h4.text, c.d1.text], ['多', '没读到', '空', '没读到', '太新']);
  assert.match(stripCells(c), /多 1 · 空 1/);
});

test('只补新 K 线：接得上就和整段重读一样，接不上就要求重读', () => {
  const rows = (a, b, v = 0) => Array.from({ length: b - a }, (_, i) => [(a + i) * BAR_MS, v]);
  const t = (r) => r[0];
  assert.deepEqual(mergeRows(rows(0, 700), rows(698, 705), t, 700), rows(5, 705));
  assert.deepEqual(mergeRows(rows(0, 700), rows(700, 702), t, 700), rows(2, 702));
  assert.equal(mergeRows(rows(0, 10), rows(8, 11, 9), t, 700)[8][1], 9); // 重叠部分以新读的为准
  assert.equal(mergeRows(rows(0, 700), rows(701, 705), t, 700), null);
  assert.equal(mergeRows(undefined, rows(0, 5), t, 700), null);
  assert.equal(mergeRows(rows(0, 5), [], t, 700), null);
});
