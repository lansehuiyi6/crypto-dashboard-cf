import test from 'node:test';
import assert from 'node:assert/strict';
import { HARD, SOFT, makeBudget, weightOf } from '../public/fapi-budget.js';

const F = 'https://fapi.binance.com';
test('权重按币安的规则算，别的地址不算', () => {
  const k = (n) => weightOf(`${F}/fapi/v1/klines?symbol=BTCUSDT&interval=1m&limit=${n}`);
  assert.deepEqual([99, 100, 499, 500, 1000, 1500].map(k), [1, 2, 2, 5, 5, 10]);
  assert.equal(weightOf(`${F}/fapi/v1/ticker/24hr`), 40);
  assert.equal(weightOf(`${F}/futures/data/openInterestHist?symbol=BTCUSDT`), 0);
  assert.equal(weightOf('https://data-api.binance.vision/api/v3/klines?limit=500'), 0);
});
test('后台用到软上限就停，正在看的还能用；任何一个整分钟都不会超', () => {
  let t = 1e12, s = {};
  const b = makeBudget({ now: () => t, load: () => s, save: (x) => { s = x; } });
  const log = [];
  for (let i = 0; i < 1800; i++, t += 100) for (let j = 0; j < 9; j++) if (b.take(5, j === 0)) log.push([t, 5]);
  for (let from = 1e12; from < t - 6e4; from += 700) assert.ok(log.filter(([x]) => x >= from && x < from + 6e4).length * 5 <= HARD);
  s = {};
  while (b.take(5, false));
  assert.equal(b.used(), SOFT);
  assert.ok(b.take(5, true));
  t += 66000;
  assert.equal(b.used(), 0);
  b.full();
  assert.equal(b.take(1, true), false);
});
