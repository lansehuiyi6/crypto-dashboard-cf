import test from 'node:test';
import assert from 'node:assert/strict';
import { BAR_MS, FINE_MS, PLAN_HOLD, adviceOf, episodes, features, fineFeatures, mergeRows } from '../public/radar-core.js';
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

test('5 分钟检查点：能提前发现，重算结果不变，没有 5 分钟数据时和原来一样', () => {
  const N = 260 * 3;
  const hot = N - 7; // 最后一段突然放量上涨、持仓增加
  const fine = [];
  let c = 100;
  for (let i = 0; i < N; i++) {
    const o = c;
    c *= 1 + (i % 2 ? 0.0004 : -0.0004) + (i >= hot ? 0.004 : 0);
    const q = 1000 * (i >= hot ? 12 : 1 + (i % 5) / 10);
    fine.push({ t: i * FINE_MS, o, c, h: Math.max(o, c), l: Math.min(o, c), q, buy: q * (i >= hot ? 0.8 : 0.5 + 0.25 * Math.sin(i / 20)) });
  }
  const oi = fine.map((b, i) => ({ timestamp: b.t + FINE_MS, sumOpenInterest: 1000 * (1 + (i % 7) * 0.0005) * (i >= hot ? 1 + (i - hot + 1) * 0.01 : 1) }));
  const bars = [];
  for (let i = 0; i + 3 <= N; i += 3) { const x = fine.slice(i, i + 3); bars.push({ t: x[0].t, o: x[0].o, c: x[2].c, h: Math.max(...x.map((b) => b.h)), l: Math.min(...x.map((b) => b.l)), q: x.reduce((s, b) => s + b.q, 0), buy: x.reduce((s, b) => s + b.buy, 0) }); }
  const flat = (list) => new Map(list.map((x) => [x.t, { r16: 0 }]));
  const feats = features(bars, oi);
  const slow = episodes('XUSDT', bars, feats, flat(feats)).filter((e) => e.type === 'up_open');
  const mixed = fineFeatures(bars, feats, fine, oi);
  const fast = episodes('XUSDT', bars, mixed, flat(mixed), fine).filter((e) => e.type === 'up_open');
  assert.equal(slow.length, 1);
  assert.equal(fast.length, 1);
  assert.ok(fast[0].t < slow[0].t && fast[0].t % BAR_MS !== 0);
  assert.ok(fast[0].plan && fast[0].plan.entry === fine.find((b) => b.t === fast[0].t).o);
  // 少给最后一根 15 分钟（还没收完），同一个触发点仍然在，进场价也不变
  const part = fine.filter((b) => b.t < fast[0].t + FINE_MS);
  const early = bars.filter((b) => b.t + BAR_MS <= part.at(-1).t + FINE_MS);
  const ef = features(early, oi);
  const em = fineFeatures(early, ef, part, oi);
  const live = episodes('XUSDT', early, em, flat(em), part).filter((e) => e.type === 'up_open');
  assert.deepEqual([live[0].t, live[0].plan.entry], [fast[0].t, fast[0].plan.entry]);
  assert.deepEqual(fineFeatures(bars, feats, [], []), feats);
});
