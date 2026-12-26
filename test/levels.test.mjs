import test from 'node:test';
import assert from 'node:assert/strict';
import { cluster, evaluateLevels, fibLevels, pivotOf, swingOf } from '../public/levels-core.js';

const H4 = 4 * 3600 * 1000;
const row = (i, c, step = H4) => [i * step, c, c + 0.5, c - 0.5, c];
// 先涨 100 -> 200，再回到 170
const up = Array.from({ length: 140 }, (_, i) => row(i, i < 110 ? 100 + (i * 100) / 109 : 200 - (i - 109)));

test('波段取真正的高低点，涨势从高点往回算', () => {
  const s = swingOf(up);
  assert.equal(s.up, true);
  assert.equal(s.high, 200.5);
  const f = fibLevels(s);
  assert.ok(Math.abs(f[2].price - (s.high + s.low) / 2) < 1e-9);
  assert.ok(f[0].price > f[4].price);
});
test('跌势的反弹位从低点往上算', () => {
  const s = swingOf(up.map(([t, , , , c]) => [t, 300 - c, 300 - c + 0.5, 300 - c - 0.5, 300 - c]));
  assert.equal(s.up, false);
  assert.ok(fibLevels(s)[0].price < fibLevels(s)[4].price);
});
test('没有波动就不画斐波那契', () => {
  assert.equal(swingOf(Array.from({ length: 140 }, (_, i) => row(i, 100 + (i % 2) * 0.2))), null);
});
test('枢轴和合并', () => {
  assert.equal(pivotOf([0, 0, 12, 6, 9]).p, 9);
  const c = cluster([{ price: 10, name: 'a', kind: 'fib' }, { price: 10.2, name: 'b', kind: 'day' }, { price: 12, name: 'c', kind: 'fib' }], 0.3);
  assert.deepEqual(c.map((x) => x.n), [2, 1]);
});
test('支撑在现价下、阻力在现价上，按远近排；没收盘的 K 不参与', () => {
  const days = Array.from({ length: 20 }, (_, i) => row(i, 150 + i, 6 * H4));
  const now = 140 * H4;
  const v = evaluateLevels([...up, [now, 170, 999, 1, 170]], days, now + 1);
  assert.equal(v.price, 170);
  assert.ok(v.swing.high < 300);
  assert.ok(v.supports.every((c) => c.high < 170) && v.resistances.every((c) => c.low > 170));
  assert.ok(v.supports[0].mid > v.supports.at(-1).mid && v.resistances[0].mid < v.resistances.at(-1).mid);
});
