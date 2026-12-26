import test from 'node:test';
import assert from 'node:assert/strict';
import { backtestLine, backtestOf, backtestTag } from '../public/backtest.js';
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

test('胜率总是和平均盈亏一起出现，没回测的写未知', () => {
  assert.equal(backtestLine('开仓资格'), '历史胜率 41.6% · 扣费后平均每笔 -0.065% · 5,899 笔');
  assert.match(backtestLine('回踩 80'), /78\.3%.*\+0\.015%.*77\.7%/);
  assert.equal(backtestLine('共振'), '还没有回测，胜率未知');
});
