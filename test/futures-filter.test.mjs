import test from 'node:test';
import assert from 'node:assert/strict';
import { hasUsdtMFutures, snapshotBases } from '../src/binance-futures.js';

test('备用名单：有合约的留下，稳定币和没有合约的去掉', () => {
  const b = snapshotBases();
  for (const s of ['BTC', 'ETH', 'PEPE', '币安人生']) assert.ok(hasUsdtMFutures(s, b), s);
  for (const s of ['USDC', 'USDE', 'CRVUSD', 'BTSE', 'GUSD', '']) assert.ok(!hasUsdtMFutures(s, b), s);
});
