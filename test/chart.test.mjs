import test from 'node:test';
import assert from 'node:assert/strict';
import { digitsOf, indicatorsOf, kdjOf, macdOf, mergeBars } from '../public/chart-core.js';

const near = (a, b, e = 1e-9) => assert.ok(Math.abs(a - b) < e, `${a} ≠ ${b}`);
const bar = (t, c, h = c, l = c) => ({ t, o: c, h, l, c });

test('KDJ 和手算一致', () => {
  const bars = Array.from({ length: 10 }, (_, i) => bar(i, i + 1, i + 2, i));
  const { k, d, j } = kdjOf(bars);
  assert.ok(Number.isNaN(k[7]));
  // 第 9 根：最高 10、最低 0、收 9 → RSV 90
  near(k[8], (2 * 50 + 90) / 3);
  near(d[8], (2 * 50 + k[8]) / 3);
  near(j[8], 3 * k[8] - 2 * d[8]);
  near(k[9], (2 * k[8] + 90) / 3);
});
test('价格一动不动时 KDJ 不出错，RSI、MACD 也有值', () => {
  const x = indicatorsOf(Array.from({ length: 80 }, (_, i) => bar(i, 5)));
  near(x.kdj.k[79], 50);
  near(x.macd.hist[79], 0);
  assert.ok(Number.isFinite(x.rsi[79]));
});
test('MACD：第 26 根有快线，第 34 根才有慢线；匀速涨时柱趋近 0', () => {
  const m = macdOf(Float64Array.from({ length: 200 }, (_, i) => 100 + i));
  assert.ok(Number.isNaN(m.dif[24]) && Number.isFinite(m.dif[25]));
  assert.ok(Number.isNaN(m.dea[32]) && Number.isFinite(m.dea[33]));
  near(m.dif[199], 7, 1e-3);
  near(m.hist[199], 0, 1e-3);
});
test('合并：同一根用新的，补在前面的也排好', () => {
  assert.deepEqual(mergeBars([bar(2, 1), bar(3, 1)], [bar(3, 9), bar(4, 1), bar(1, 1)]).map((b) => [b.t, b.c]), [[1, 1], [2, 1], [3, 9], [4, 1]]);
});
test('小数位跟着价格走', () => {
  assert.deepEqual([51000, 1646, 4.4, 0.06317, 0.004012].map(digitsOf), [0, 1, 4, 6, 7]);
});

test('布林线：中轨是均价，上下轨对称；不够 20 根不画', async () => {
  const { bollOf } = await import('../public/sr-core.js');
  const c = Array.from({ length: 30 }, (_, i) => 100 + (i % 2));
  const { mid, up, low } = bollOf(c);
  assert.ok(Number.isNaN(mid[18]) && mid[19] === 100.5);
  assert.ok(Math.abs(up[25] - 101.5) < 1e-9 && Math.abs(low[25] - 99.5) < 1e-9);
});
test('压力 / 支撑：反复到过的高低点合成一条，现价上方是压力、下方是支撑', async () => {
  const { srLevels } = await import('../public/sr-core.js');
  const bars = Array.from({ length: 205 }, (_, i) => { const c = 100 + 5 * Math.sin((i * Math.PI) / 20); return { t: i, o: c, h: c + 0.2, l: c - 0.2, c }; });
  const r = srLevels(bars);
  const up = r.find((x) => x.side > 0);
  const dn = r.find((x) => x.side < 0);
  assert.ok(Math.abs(up.price - 105.2) < 0.1 && up.n >= 4);
  assert.ok(Math.abs(dn.price - 94.8) < 0.1 && dn.n >= 4);
  assert.deepEqual(srLevels(bars.slice(0, 40)), []);
});
