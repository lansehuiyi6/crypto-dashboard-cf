import test from 'node:test';
import assert from 'node:assert/strict';
import { cardHtml, doneStats, doneSum, endedToday, holdLine } from '../public/done.js';
import { endedOld } from '../public/pb80-record.js';
import { scanHourly } from '../public/reversal-core.js';

const H = 3600e3;
const now = 1000 * H;
const t = (x) => ({ symbol: 'AUSDT', side: 1, at: now - 30 * H, exitAt: now - 2 * H, entry: 1, exit: 1, move: 0.01, end: '止损', ...x });

test('按结束时间筛：触发很久但刚结束的要列，结束超过一天和没结束的不列', () => {
  const r = endedToday([t(), t({ exitAt: now - 25 * H }), t({ exitAt: null }), t({ exitAt: now - H, symbol: 'BUSDT' })], now);
  assert.deepEqual(r.map((x) => x.symbol), ['BUSDT', 'AUSDT']);
});
test('平均和输赢都扣手续费，没有单时不编数字', () => {
  const s = doneStats([t({ move: 0.0005 }), t({ move: 0.03, symbol: 'BUSDT' }), t({ move: -0.02, symbol: 'CUSDT' })]);
  assert.deepEqual([s.win, s.loss, s.best.symbol, s.worst.symbol], [1, 2, 'BUSDT', 'CUSDT']);
  assert.ok(Math.abs(s.avg - (0.0105 / 3 - 0.0008)) < 1e-12);
  assert.ok(Math.abs(s.rest - (-0.0195 / 2 - 0.0008)) < 1e-12);
  assert.equal(doneStats([t()]).rest, null);
  assert.equal(doneStats([]), null);
  assert.equal(doneSum([]), '');
  const card = ['m15', '15 分钟反转', 'EMA 反转', 'reversal'];
  assert.match(cardHtml(card, undefined), /还在算/);
  assert.match(cardHtml(card, []), /没有结束的单/);
});
test('1 小时反转拿满 24 小时，结束时间正好晚 24 小时', () => {
  // 先涨 120 小时，再缓慢转弱
  const f = (i) => (i < 480 ? 100 + i * 0.1 : 148 - (i - 480) * 0.02);
  const bars = Array.from({ length: 700 }, (_, i) => ({ t: i * 9e5, o: i ? f(i - 1) : f(0), c: f(i), h: Math.max(f(i), f(Math.max(0, i - 1))) + 0.3, l: Math.min(f(i), f(Math.max(0, i - 1))) - 0.3 }));
  const x = scanHourly('X', bars).find((y) => y.state === 'time');
  assert.ok(x);
  assert.equal(x.exitAt - x.at, 24 * H);
});
test('回踩 80 旧版：换回扣费前的盈亏，没有结束时间的旧记录不列', () => {
  const r = endedOld({ BTC: { trades: [{ t: now - 3 * H, side: -1, entry: 100, old: 0.0052, ends: { old: { exitAt: now - H, exit: 99 } } }, { t: now, side: 1, entry: 1, old: 0.1 }] } }, now);
  assert.equal(r.length, 1);
  assert.ok(Math.abs(r[0].move - 0.006) < 1e-12);
});
test('持有价和现价：做空涨了就是亏', () => {
  const text = (x) => holdLine(x).replace(/<[^>]+>/g, '');
  assert.equal(text({ entry: 100, side: -1, move: -0.05 }), '持有价 100.00 → 现价 105.00');
  assert.equal(text({ entry: 100, side: 1, move: -0.05 }), '持有价 100.00 → 现价 95.00');
});
