import test from 'node:test';
import assert from 'node:assert/strict';
import { bucketOf, ema, rate, rateSeries, rsi, sma } from '../public/rating-core.js';
import { HOUR, TFS, crowdNote, leanOf, positionRows, ranges, ratingNote, shortRanges } from '../public/coin-core.js';

const walk = (n, step, seed = 7) => {
  let c = 100; let s = seed;
  return Array.from({ length: n }, (_, i) => {
    s = (s * 16807) % 2147483647;
    const o = c;
    c *= 1 + step + (s / 2147483647 - 0.5) * 0.01;
    return { t: i * HOUR, o, h: Math.max(o, c) * 1.002, l: Math.min(o, c) * 0.998, c, v: 1000 + (s % 500) };
  });
};

test('基础指标和手算一致', () => {
  assert.deepEqual([...sma(Float64Array.from([1, 2, 3, 4]), 2)].slice(1), [1.5, 2.5, 3.5]);
  assert.deepEqual([...ema(Float64Array.from([1, 2, 3, 6]), 3)].slice(2), [2, 4]);
  // 书上的例子（Wilder RSI），第 15 个收盘对应约 70.5
  const c = [44.34, 44.09, 44.15, 43.61, 44.33, 44.83, 45.10, 45.42, 45.84, 46.08, 45.89, 46.03, 45.61, 46.28, 46.28];
  assert.ok(Math.abs(rsi(Float64Array.from(c))[14] - 70.46) < 0.1);
});
test('一共 26 项，单边涨的均线全看多，单边跌的全看空', () => {
  const up = rate(walk(300, 0.01));
  assert.equal(up.rows.length, 26);
  assert.equal(up.rows.filter((x) => x.group === 'ma').length, 15);
  assert.equal(up.buy + up.flat + up.sell, 26);
  assert.ok(up.ma.buy >= 13 && up.ma.bucket === 4);
  const dn = rate(walk(300, -0.01));
  assert.ok(dn.ma.sell >= 13 && dn.ma.bucket === 0);
});
test('回测用的序列和页面用的单点一致，不偷看后面的 K 线', () => {
  const bars = walk(320, 0.0005, 99);
  const all = rateSeries(bars);
  for (const i of [230, 260, 319]) {
    const one = rate(bars.slice(0, i + 1));
    assert.ok(Math.abs(all.find((x) => x.i === i).all - one.score) < 1e-9);
  }
});
test('K 线太少不评；分档边界', () => {
  assert.equal(rate(walk(30, 0)), null);
  assert.deepEqual([-0.6, -0.5, -0.1, 0, 0.1, 0.11, 0.5, 0.51].map(bucketOf), [0, 1, 2, 2, 2, 3, 3, 4]);
});
test('区间：波动越大越宽，24 小时比 4 小时宽，历史不够不给', () => {
  const [a, b] = ranges(walk(200, 0).map((x) => x.c));
  assert.ok(a.lo < b.hi && b.pct > a.pct && a.lo > b.lo);
  assert.ok(b.down < 0 && b.down > -b.pct); // 跌幅比涨幅小，不能写成对称的 ±
  assert.deepEqual(ranges([1, 2, 3]), []);
});
test('周期打架时不说偏多偏空', () => {
  const r = (b) => ({ bucket: b });
  assert.equal(leanOf([r(4), r(3), r(3)]).dir, 'up');
  assert.equal(leanOf([r(0), r(1), r(2)]).dir, 'down');
  assert.equal(leanOf([r(4), r(1), r(3)]).dir, '');
  assert.equal(leanOf([r(3), r(2), r(2)]).dir, '');
  assert.equal(leanOf([null, null]), null);
  const by = (tf) => TFS.find((x) => x.tf === tf);
  assert.match(ratingNote(by('4h'), r(4)), /强烈看多.*46\.3%.*47\.0%/);
  assert.match(ratingNote(by('1m'), r(4)), /15 分钟上涨的占 41\.6%.*-0\.011%.*手续费/);
  assert.deepEqual(TFS.map((x) => x.tf), ['1m', '5m', '15m', '1h', '4h', '1d']);
});
test('持仓读数：费率折算到 8 小时再判断，缺哪项就不显示哪项', () => {
  const two = (a, b) => [{ t: 0, v: a }, { t: 24 * HOUR, v: b }];
  const rows = positionRows({ funding: { rate: 0.0001, hours: 1 }, topPos: two(0.5, 0.6), all: two(0.5, 0.4), taker: null, oi: two(100, 90) });
  assert.deepEqual(rows.map((x) => x.key), ['funding', 'topPos', 'all', 'oi']);
  assert.equal(rows[0].tone, 'warn'); // 每小时 0.01% 等于 8 小时 0.08%
  assert.match(rows[1].sub, /\+10\.0/);
  assert.equal(rows[2].value, '空 60.0%');
  assert.match(rows[3].value, /-10\.0%/);
  assert.match(crowdNote(two(0.5, 0.6), two(0.5, 0.4)), /相反/);
  assert.equal(crowdNote(null, two(1, 1)), '');
});

test('15 分钟和 1 小时的区间：越短越窄，一半把握的更窄，K 线不够就不给', () => {
  const c = Array.from({ length: 498 }, (_, i) => 100 * (1 + 0.001 * (i % 2)));
  const [m15, h1] = shortRanges(c);
  assert.equal(m15.name, '15 分钟');
  assert.ok(m15.pct < h1.pct && m15.half.pct < m15.pct && h1.half.pct < h1.pct);
  assert.ok(Math.abs(m15.pct - 1.077 * Math.sqrt(3) * 0.1) < 0.002);
  assert.ok(m15.lo < m15.half.lo && m15.half.lo < c.at(-1) && c.at(-1) < m15.half.hi);
  assert.deepEqual(shortRanges(c.slice(-480)), []);
});
