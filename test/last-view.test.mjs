import test from 'node:test';
import assert from 'node:assert/strict';
import { KEEP_MS, packView, usable } from '../public/last-view.js';
import { chip, missText, overviewState as S, readCoin } from '../public/overview.js';

const scalp = { ready: true, price: 10, advice: { canOpen: true, cls: 'long', entry: 10, stop: 9, why: 'x' } };

test('太旧、没有时间、来自未来的都不用', () => {
  assert.equal(usable({ at: 1000 }, 1000 + KEEP_MS - 1), true);
  assert.equal(usable({ at: 1000 }, 1000 + KEEP_MS), false);
  assert.equal(usable({ at: 2000 }, 1000), false);
  assert.equal(usable({}), false);
});
test('存的时候去掉 K 线原始数据，读回来还能用', () => {
  const v = JSON.parse(JSON.stringify(packView({
    board: { '1h': { BTC: { combined: { dir: 'long', label: 'a', reason: 'b' } } }, errors: ['x'] }, scalp: { BTC: scalp }, prices: {}, usdtD: null, market: null, hl: null,
    study: { coins: { BTC: { rows: [1, 2, 3], m: {}, zxhy: { m: {}, read: { label: 'r' } }, ronnie: { read: { label: 'q' } } } }, failed: [{ sym: 'XAU', err: new Error('e') }] },
  }, 5)));
  assert.equal(v.at, 5);
  assert.equal(v.study.coins.BTC.rows, undefined);
  assert.equal(v.study.coins.BTC.zxhy.read.label, 'r');
  assert.deepEqual(v.study.failed, [{ sym: 'XAU' }]);
  assert.equal(v.board.errors, undefined);
});
test('过期的 K 线缓存：照常显示方向但标成旧的，不算可以开', () => {
  S.scalpCoins = ['BTC'];
  S.scalp = {};
  const row = { combined: { dir: 'long', label: '共振做多', reason: '' } };
  S.board = { '1h': { BTC: { ...row, fromCache: true } }, '15m': { BTC: row } };
  const r = readCoin('BTC', 'BTCUSDT');
  assert.equal(r.old, true);
  assert.deepEqual([r.cells.h1.text, r.cells.h1.old, Boolean(r.cells.m15.old)], ['多', true, false]);
  assert.match(chip(r.cells.h1), /is-prev/);
  assert.equal(r.opens.length, 0);
  assert.equal(missText(r), '正在更新…');
});
