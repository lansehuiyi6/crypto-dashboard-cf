import assert from 'node:assert/strict';
import test from 'node:test';
import { volumeProfile } from '../public/vp-core.js';
import { wallsOf } from '../public/wall-core.js';

test('成交量分布：总量不变，最密价和价值区正确', () => {
  const bars = [{ h: 110, l: 100, v: 100 }, { h: 106, l: 104, v: 900 }, { h: 120, l: 100, v: 50 }, { h: 105, l: 105, v: 10 }];
  const p = volumeProfile(bars, 40);
  assert.ok(Math.abs(p.rows.reduce((s, r) => s + r.v, 0) - 1060) < 1e-6);
  assert.ok(p.poc > 104 && p.poc < 106);
  assert.ok(p.val >= 103.5 && p.vah <= 106.5 && p.val < p.poc && p.poc < p.vah);
  const inside = p.rows.slice(p.a, p.z + 1).reduce((s, r) => s + r.v, 0);
  assert.ok(inside >= 1060 * 0.7);
  assert.equal(volumeProfile([]), null);
  assert.equal(volumeProfile([{ h: 1, l: 1, v: 5 }]), null);
  assert.equal(volumeProfile([{ h: 2, l: 1, v: 0 }]), null);
});

test('大挂单：两边看一样远，挑出最大的，报最大那笔的价格', () => {
  const bids = Array.from({ length: 200 }, (_, i) => [String(100 - (i + 1) * 0.01), i === 100 ? '500' : '1']);
  const asks = Array.from({ length: 100 }, (_, i) => [String(100 + (i + 1) * 0.01), i === 50 ? '300' : '1']);
  const w = wallsOf({ bids, asks });
  assert.ok(Math.abs(w.far - 1) < 0.01);
  assert.equal(w.sell.list[0].price, 100.51);
  assert.ok(w.sell.list[0].dist > 0);
  assert.equal(w.buy.list.length, 0); // 98.99 超出另一边能看到的范围，不算
  assert.ok(w.buy.sum < 10100);
  assert.equal(wallsOf({ bids: [], asks }), null);
});
