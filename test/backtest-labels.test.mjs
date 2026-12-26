import test from 'node:test';
import assert from 'node:assert/strict';
import { backtestOf, backtestTag } from '../public/backtest.js';
import { missText } from '../public/overview.js';

test('测过的信号标结果，没测过的标未回测', () => {
  assert.equal(backtestOf('开仓资格').text, '回测亏损');
  assert.equal(backtestOf('回踩 80').text, '回测打平');
  assert.equal(backtestOf('Keltner回归').text, '未回测');
  assert.match(backtestTag('超短线'), /回测亏损/);
});
test('首页的可开信号保留方向，并带上回测结果', () => {
  const s = missText({ opens: [{ name: '超短线', act: '试多', text: '限价 1' }] });
  assert.equal(s, '超短线（回测亏损）试多，限价 1');
});
