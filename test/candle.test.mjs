import assert from 'node:assert/strict';
import test from 'node:test';
import { CANDLES, candleEvents, candleRead } from '../public/candle-core.js';
import { macdPlays } from '../public/macd-core.js';

const B = (o, h, l, c) => ({ o, h, l, c });
// 先横盘 70 根，再每根走 1，最后接上要测的几根
const after = (dir, ...tail) => {
  const bars = [];
  for (let i = 0; i < 70; i++) bars.push(i % 2 ? B(100, 100.8, 99.2, 100.5) : B(100.5, 100.8, 99.2, 100));
  let p = 100;
  for (let i = 0; i < 10; i++) { const c = p + dir; bars.push(B(p, Math.max(p, c) + 0.2, Math.min(p, c) - 0.2, c)); p = c; }
  return [...bars, ...tail.map(([o, h, l, c]) => B(p + o, p + h, p + l, p + c))].map((b, t) => ({ ...b, t }));
};
const kinds = (bars) => candleRead(bars, 1).map((e) => e.type);

test('单根和组合形态按位置区分涨跌', () => {
  const pin = [0, 0.1, -2, 0.05];
  assert.ok(kinds(after(-1, pin)).includes('hammer'));
  assert.ok(kinds(after(1, pin)).includes('hanging'));
  const inv = [0, 2, -0.1, -0.05];
  assert.ok(kinds(after(-1, inv)).includes('inv_hammer'));
  assert.ok(kinds(after(1, inv)).includes('star'));
  assert.ok(!kinds(after(1, pin)).includes('hammer') && !kinds(after(1, inv)).includes('inv_hammer')); // 位置不对不算
  assert.ok(kinds(after(-1, [0, 0.1, -0.7, -0.6], [-0.7, 1.4, -0.8, 1.3])).includes('engulf_up'));
  assert.ok(kinds(after(-1, [0, 0.1, -2.1, -2], [-1.2, -0.8, -1.3, -0.9])).includes('harami_up'));
  assert.ok(kinds(after(1, [0, 1.6, -0.1, 1.5], [1.4, 1.5, 1.0, 1.2], [1.2, 2.9, 1.1, 2.8])).includes('sand_up'));
});

test('只报最近几根；M 头收盘破颈线才算；后面的 K 线不改已出现的', () => {
  assert.deepEqual(candleRead(after(-1, [0, 0.1, -2, 0.05], [0, 0.3, -0.1, 0.2], [0.2, 0.5, 0.1, 0.4], [0.4, 0.7, 0.3, 0.6])).filter((e) => e.type === 'hammer'), []);
  const pts = [[0, 100], [70, 100], [85, 115], [97, 106], [110, 115.2], [130, 100]];
  const path = (i) => { const k = pts.findIndex((p) => p[0] > i); const [a, b] = [pts[k - 1], pts[k]]; return a[1] + ((b[1] - a[1]) * (i - a[0])) / (b[0] - a[0]); };
  const bars = Array.from({ length: 129 }, (_, i) => { const o = path(i); const c = path(i + 0.99) + (i % 2 ? 0.05 : -0.05); return { t: i, o, c, h: Math.max(o, c) + 0.3, l: Math.min(o, c) - 0.3 }; });
  const all = candleEvents(bars);
  const top = all.filter((e) => e.type === 'm_top');
  assert.equal(top.length, 1);
  assert.ok(bars[top[0].i].c < top[0].neck && bars[top[0].i - 1].c >= top[0].neck);
  assert.deepEqual(candleEvents(bars.slice(0, 100)), all.filter((e) => e.i < 100));
  for (const e of all) assert.ok(CANDLES[e.type]);
});

test('零轴回踩：回撤不破零轴再创新高才触发，破零轴作废', () => {
  const make = (pts, n) => Array.from({ length: n }, (_, i) => { const k = pts.findIndex((p) => p[0] > i); const [a, b] = [pts[k - 1], pts[k]]; const c = a[1] + ((b[1] - a[1]) * (i - a[0])) / (b[0] - a[0]); return { t: i, h: c * 1.001, l: c * 0.999, c }; });
  const good = make([[0, 110], [130, 100], [170, 130], [178, 127], [200, 140]], 199);
  const { plays } = macdPlays(good);
  const hit = plays.filter((p) => p.type === 'break' && p.side > 0);
  assert.equal(hit.length, 1);
  assert.ok(good[hit[0].i].c > hit[0].peak && hit[0].stop < hit[0].peak);
  const wait = macdPlays(good.slice(0, 178)).now;
  assert.deepEqual([wait.side, wait.stage], [1, 'back']);
  const bad = macdPlays(make([[0, 110], [130, 100], [170, 130], [200, 100], [202, 100]], 200));
  assert.equal(bad.plays.filter((p) => p.type === 'break' && p.side > 0).length, 0);
});

test('Pinbar 注明有没有刺破前低又收回', () => {
  const pin = (low) => candleRead(after(-1, [0, 0.1, low, 0.05]), 1).find((e) => e.type === 'hammer');
  assert.equal(pin(-2).sweep, true);
  const kept = after(-1, [0, 0.1, -2, 0.05]);
  kept.at(-5).l = 80; // 前面有更低的低点，没刺破
  assert.equal(candleRead(kept, 1).find((e) => e.type === 'hammer').sweep, false);
});
