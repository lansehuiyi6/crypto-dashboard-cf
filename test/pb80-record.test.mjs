import test from 'node:test';
import assert from 'node:assert/strict';
import { D1, H1, H4, M15, prepareD1, prepareH1, prepareH4, prepareM15, simulatePair } from '../public/pb80-core.js';
import { recordHtml, summarize } from '../public/pb80-record.js';
import { observeRead } from '../public/creator-live.js';

// 一路上涨、带小回踩的假行情，足够触发试多
const T0 = Date.UTC(2026, 0, 1);
const price = (t) => 100 * Math.exp((t - T0) / D1 * 0.012 + 0.012 * Math.sin((t - T0) / H1 / 3) + 0.004 * Math.sin((t - T0) / M15));
function rows(ms, from, to) {
  const out = [];
  for (let t = from; t < to; t += ms) {
    const p = [];
    for (let x = t; x <= t + ms; x += M15 / 3) p.push(price(x));
    out.push([t, p[0], Math.max(...p), Math.min(...p), p[p.length - 1], 1]);
  }
  return out;
}
const end = T0 + 80 * D1;
const pack = (to) => ({
  m15: prepareM15(rows(M15, T0 + 60 * D1, to)), h1: prepareH1(rows(H1, T0, to)), h4: prepareH4(rows(H4, T0, to)), d1: prepareD1(rows(D1, T0, to)),
});

test('两版接同一批信号，分两次算和一次算完相同', () => {
  const from = T0 + 65 * D1;
  const full = simulatePair(pack(end), { fromTime: from });
  assert.ok(full.trades.length > 3);
  const a = simulatePair(pack(T0 + 72 * D1), { fromTime: from });
  const b = simulatePair(pack(end), { fromTime: a.resume });
  assert.deepEqual([...a.trades, ...b.trades], full.trades);
});

test('没走完的单不计入战绩，读不到的币会写明', () => {
  const t = Date.UTC(2026, 11, 28);
  const html = recordHtml({ BTC: { trades: [], open: { t, side: 1, entry: 100, old: 0.0052, wide: null } } }, ['ETH']);
  assert.match(html, /持仓中/);
  assert.match(html, /还有 1 个信号没走完/);
  assert.match(html, /没读到：ETH/);
  assert.equal(summarize([], 'old').win, null);
});

test('突破后回踩守住给试多（待观察），没收盘的日 K 不算，黄金不给', () => {
  const day = (i, o, h, l, c) => [i * D1, o, h, l, c, 1];
  const ks = Array.from({ length: 60 }, (_, i) => day(i, 100, 101, 99, 100));
  ks[54] = day(54, 100, 106, 100, 105);
  for (let i = 55; i < 59; i++) ks[i] = day(i, 105, 106, 104, 105);
  ks[59] = day(59, 102, 104, 101, 103.5);
  assert.equal(observeRead('ronnie', 'BTC', ks, 60 * D1).label, '试多（待观察）');
  assert.equal(observeRead('ronnie', 'BTC', ks, 60 * D1 - 1), null);
  assert.equal(observeRead('ronnie', 'XAU', ks, 60 * D1), null);
});
