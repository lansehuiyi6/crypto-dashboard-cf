import test from 'node:test';
import assert from 'node:assert/strict';
import { liqLevels } from '../public/liq-core.js';
import { liqList } from '../src/hl-smart-money.js';

const STEP = 9e5;
const flat = (n) => Array.from({ length: n }, (_, i) => ({ t: i * STEP, c: 100 + (i % 2) * 0.1, h: 100.2, l: 99.9 }));
const oiOf = (bars, f) => bars.map((b, i) => ({ t: b.t + STEP, v: f(i) }));

test('持仓增加的价位推出上下爆仓点；已经碰到的去掉', () => {
  const bars = flat(300);
  const r = liqLevels(bars, oiOf(bars, (i) => (i < 150 ? 1000 : 2000)));
  assert.ok(r.up.list.every((x) => x.dist > 0) && r.down.list.every((x) => x.dist < 0));
  assert.ok(Math.abs(r.down.list[0].price - 100 * (1 - 0.01 + 0.004)) < 0.2);
  bars[200].l = 97; // 跌到 97：100 倍和 50 倍的多单都爆了，上方不受影响
  const s = liqLevels(bars, oiOf(bars, (i) => (i < 150 ? 1000 : 2000)));
  assert.ok(s.down.list.every((x) => x.price < 97));
  assert.equal(s.up.list.length, r.up.list.length);
});
test('持仓减少按比例去掉；数据不够不给', () => {
  const bars = flat(300);
  const full = liqLevels(bars, oiOf(bars, (i) => (i < 150 ? 1000 : 2000)));
  const half = liqLevels(bars, oiOf(bars, (i) => (i < 150 ? 1000 : i < 250 ? 2000 : 1000)));
  assert.ok(Math.abs(half.up.usd / full.up.usd - 0.5) < 0.01);
  assert.equal(liqLevels(bars.slice(0, 100), oiOf(bars, () => 1)), null);
});
test('真实爆仓价：太远、太小的不要，不带地址', () => {
  const p = (o) => ({ coin: 'BTC', side: 'long', usd: 1e6, szi: 10, liq: 9e4, ...o });
  const out = liqList([{ addr: '0xabc', positions: [p(), p({ liq: 5e4 }), p({ usd: 5e4, szi: 0.5 }), p({ liq: null })] }, { ok: false }]);
  assert.deepEqual(out, [{ c: 'BTC', s: 1, u: 1e6, p: 9e4 }]);
});
