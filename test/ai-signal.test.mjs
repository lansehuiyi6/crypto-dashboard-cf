import test from 'node:test';
import assert from 'node:assert/strict';
import { BAR, WARMUP, probability, signalFeatures, trackSignals } from '../public/ai-signal-core.js';
import { FEATURES, TREES } from '../public/ai-signal-model.js';
import { eventHtml, eventText, groupOf, sortLive, statusHtml, trackHtml } from '../public/ai-signal-live.js';

const bar = (i, c, buy = 0.5, q = 1e5) => ({ t: i * BAR, c, h: c * 1.001, l: c * 0.999, q, buy: q * buy });
// 有一点起伏的平静行情，避免波动为 0
const calm = (n) => Array.from({ length: n }, (_, i) => bar(i, 100 + Math.sin(i / 3) * 0.2, 0.5 + Math.sin(i) * 0.03));

test('预热不够时不出信号，特征不缺项', () => {
  assert.deepEqual(signalFeatures(calm(WARMUP)), []);
  const f = signalFeatures(calm(499));
  assert.equal(f.length, 499 - WARMUP);
  assert.ok(FEATURES.every((k) => Number.isFinite(f.at(-1)[k])));
  assert.ok(TREES.every((t) => t.length % 4 === 0));
});
test('平静时不触发；不看后面的 K 线', () => {
  assert.equal(trackSignals('XUSDT', calm(499)).length, 0);
  const a = signalFeatures(calm(480)).at(-1);
  const b = signalFeatures(calm(499)).find((x) => x.i === a.i);
  assert.equal(probability(a), probability(b));
});

/** 用假特征驱动流程：首根强行触发，其余给定价格和是否活跃 */
function run(prices, active = () => false, symbol = 'XUSDT') {
  const bars = prices.map((c, i) => bar(i, c));
  const hot = { net_z_1h: 5 };
  const start = HOT;
  const feats = prices.map((_, i) => ({ ...(i === 0 ? start : COLD), ...(active(i) ? hot : {}), i, ret_24h: 0, net24h: 1, net1h: 1 }));
  return trackSignals(symbol, bars, feats);
}
// 从模型里走出概率最高 / 最低的特征点：逐项贪心，够用来驱动流程
const search = (dir) => {
  const x = Object.fromEntries(FEATURES.map((k) => [k, 0]));
  const cand = {};
  for (const t of TREES) for (let k = 0; k < t.length; k += 4) if (t[k] >= 0) (cand[FEATURES[t[k]]] ??= new Set()).add(t[k + 1]);
  for (let r = 0; r < 2; r++) {
    for (const k of FEATURES) {
      let best = probability(x);
      for (const v of cand[k] || []) for (const w of [v - 1e-6, v + 1e-6]) {
        const p = probability({ ...x, [k]: w });
        if ((p - best) * dir > 0) { best = p; x[k] = w; }
      }
    }
  }
  return x;
};
const HOT = search(1);
const COLD = { ...search(-1), ret_15m: 0, net_z_1h: 0 };

test('没有新动静：约 2 小时提醒，约 8 小时结束', () => {
  const [t] = run(Array(60).fill(100));
  assert.deepEqual(t.events.filter((e) => !e.kind.startsWith('fomo')).map((e) => [e.kind, e.t / BAR - 1]), [['alpha-first', 0], ['weak', 8], ['end', 32]]);
});
test('有新动静会重新计时', () => {
  const [t] = run(Array(60).fill(100), (i) => i === 20);
  assert.equal(t.events.at(-1).t / BAR - 1, 52);
});
test('跌 5% 提前结束，8 小时内不重新开始', () => {
  const r = run([100, 99, 94.9, ...Array(20).fill(95)]);
  assert.equal(r.length, 1);
  assert.match(r[0].events.at(-1).why, /5%/);
});
test('止盈按档提醒，一次跳几档只报最高；BTC 多一档 2%', () => {
  const gains = (r) => r[0].events.filter((e) => e.kind === 'gain').map((e) => e.gain);
  assert.deepEqual(gains(run([100, 103, 106, 106, 140])), [0.05, 0.3]);
  assert.deepEqual(gains(run([100, 160])), [0.5]);
  assert.deepEqual(gains(run([100, 103], undefined, 'BTCUSDT')), [0.02]);
});
test('文字写清价格和流入流出', () => {
  const tr = { symbol: 'CHIPUSDT', at: 0, price: 1 };
  const x = eventText(tr, { kind: 'short-first', t: 0, price: 1, d24: 0.1, net1h: 2.5e6, net24h: -1.2e8 });
  assert.match(x.title, /^CHIP 合约资金出现短线异动/);
  assert.match(x.body, /1 小时净流入 \$250 万，24 小时净流出 \$1.20 亿/);
});
test('只有一轮的开头标还在追踪 / 已结束，结束的按结束价算', () => {
  const text = (t, i = 0) => statusHtml(t, t.events[i]).replace(/<[^>]+>/g, '');
  const [live] = run([100, 101, 102]);
  assert.equal(text(live), '还在追踪 +2.0%');
  const [done] = run([100, 99, 94, 120]);
  assert.equal(text(done), '已结束 -6.0%');
  assert.equal(text(done, done.events.length - 1), '');
});

test('追踪卡按状态分组：保护本金排后面，其余按最近动静排；每条都带币名', () => {
  const mk = (symbol, kind, t) => ({ symbol, at: 1, price: 1, now: 0.01, events: [{ kind, t, price: 1, d24: 0, net1h: 1, net24h: 1 }] });
  const list = [mk('AUSDT', 'weak', 9), mk('BUSDT', 'alpha', 3), mk('CUSDT', 'gain', 5), mk('DUSDT', 'weak', 10)];
  assert.deepEqual(sortLive(list).map((t) => t.symbol[0]), ['C', 'B', 'D', 'A']);
  assert.deepEqual(list.map(groupOf), ['weak', 'live', 'gain', 'weak']);
  assert.match(trackHtml(list[1]), /st-live/);
  assert.match(eventHtml({ track: list[0], e: list[0].events[0] }), /#coin\/A"/);
});
