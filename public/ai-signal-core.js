/**
 * 模拟「异动看涨」追踪（纯计算，浏览器和 Node 共用）。
 *
 * 从 ValueScan 免登录可看的历史推送反推，不是它的公式，也不读它的付费或近 8 小时内容。
 * 首次推送由提升树判断，之后的提醒按历史里量出来的时间和幅度规则走。
 * 只说明「像不像它会推送的样子」，不代表会涨。检验结果见 docs/STRATEGIES.md 第 15 节。
 */
import { BASE, FEATURES, TREES } from './ai-signal-model.js';

export const BAR = 15 * 60 * 1000;
export const WARMUP = 384;          // 前面的 K 线只用来算基线
export const START_P = 0.136;       // 在检验期之前的数据上选定
const RESTART = 32;                 // 同一个币 8 小时内不重复开始
const WEAK = 8;                     // 约 2 小时没有新动静：提醒保护本金（原站 125 分钟）
const END = 32;                     // 约 8 小时没有新动静：结束（原站 485 分钟）
const STOP = -0.05;                 // 比起始价低 5%：提前结束
const LADDER = [0.05, 0.3, 0.5, 1, 2, 3];
const LADDER_BIG = [0.02, ...LADDER];
const BIG = new Set(['BTCUSDT', 'ETHUSDT']);

const pre = (a) => { const s = new Float64Array(a.length + 1); a.forEach((v, i) => { s[i + 1] = s[i] + v; }); return s; };
const signedLog = (v) => Math.sign(v) * Math.log10(1 + Math.abs(v) / 1e3);

/** bars: radar-core 的 parseBars 结果（{t,c,h,l,q,buy}，只有已收盘的） */
export function signalFeatures(bars) {
  const n = bars.length;
  if (n <= WARMUP) return [];
  const net = bars.map((b) => 2 * b.buy - b.q);
  const r = bars.map((b, i) => (i ? Math.log(b.c / bars[i - 1].c) : 0));
  const pn = pre(net);
  const pq = pre(bars.map((b) => b.q));
  const pr = pre(r);
  const pr2 = pre(r.map((v) => v * v));
  const sum = (p, i, w) => p[i + 1] - p[i + 1 - w];
  const TF = [['15m', 1], ['1h', 4], ['4h', 16], ['24h', 96]];
  // 各窗口净买额的滚动和，再取它自己前 2 天的波动
  const roll = TF.map(([, w]) => bars.map((_, i) => (i + 1 >= w ? sum(pn, i, w) : 0)));
  const p1 = roll.map(pre);
  const p2 = roll.map((a) => pre(a.map((v) => v * v)));
  const out = [];
  for (let i = WARMUP; i < n; i++) {
    const f = {};
    const sig = Math.sqrt(sum(pr2, i - 4, 192) / 192);
    TF.forEach(([k, w], j) => {
      const e = i - w + 1;
      const mu = (p1[j][e] - p1[j][e - 192]) / 192;
      const sd = Math.sqrt(Math.max(1e-18, (p2[j][e] - p2[j][e - 192]) / 192 - mu * mu));
      const N = roll[j][i];
      const Q = sum(pq, i, w);
      const R = sum(pr, i, w);
      f[`net_z_${k}`] = N / sd;
      f[`rv_${k}`] = Math.log(Q / ((sum(pq, i - w, 192) / 192) * w));
      f[`imb_${k}`] = N / Q;
      f[`mv_${k}`] = R / (sig * Math.sqrt(w));
      f[`ret_${k}`] = R;
      f[`usd_${k}`] = signedLog(N);
    });
    let hi = 0;
    for (let j = i - 95; j <= i; j++) hi = Math.max(hi, bars[j].h);
    let top = -Infinity;
    for (let j = i - 192; j < i; j++) top = Math.max(top, roll[1][j]);
    let run = 0;
    for (let j = i - 7; j <= i; j++) run += net[j] > 0 ? 1 : 0;
    const b = bars[i];
    f.near_hi = b.c / hi - 1;
    f.size = Math.log10(sum(pq, i, 96));
    f.new_hi_net = roll[1][i] / top;
    f.wick = (b.h - b.c) / (b.h > b.l ? b.h - b.l : 1);
    f.run = run;
    f.i = i;
    f.net1h = roll[1][i];
    f.net24h = roll[3][i];
    out.push(f);
  }
  return out;
}

export function probability(f) {
  const x = FEATURES.map((k) => f[k]);
  if (!x.every(Number.isFinite)) return 0;
  let s = BASE;
  for (const t of TREES) {
    let k = 0;
    while (t[k * 4] >= 0) k = x[t[k * 4]] <= t[k * 4 + 1] ? t[k * 4 + 2] : t[k * 4 + 3];
    s += t[k * 4 + 1];
  }
  return 1 / (1 + Math.exp(-s));
}

const isFomo = (f) => f.ret_15m > 0.02 && f.usd_1h > 2.39 && f.rv_15m > 0.7;
const isActive = (f) => f.net_z_1h > 2;

/** 返回这个币的每一段追踪：{ symbol, at, price, events:[{t,kind,price,...}], end } */
export function trackSignals(symbol, bars, feats = signalFeatures(bars)) {
  const tracks = [];
  let cur = null;
  let lastStart = -Infinity;
  const ladder = BIG.has(symbol) ? LADDER_BIG : LADDER;
  for (const f of feats) {
    const b = bars[f.i];
    const t = b.t + BAR;
    const base = { t, price: b.c, d24: Math.exp(f.ret_24h) - 1, net1h: f.net1h, net24h: f.net24h };
    if (!cur) {
      if (f.i - lastStart < RESTART) continue;
      const p = probability(f);
      if (p < START_P) continue;
      lastStart = f.i;
      cur = { symbol, at: t, price: b.c, p, max: 0, step: 0, active: f.i, weak: 0, fomo: isFomo(f), events: [] };
      cur.events.push({ ...base, kind: f.net24h > 0 ? 'alpha-first' : 'short-first' });
      if (cur.fomo) cur.events.push({ ...base, kind: 'fomo-first' });
      tracks.push(cur);
      continue;
    }
    const up = b.h / cur.price - 1;
    const now = b.c / cur.price - 1;
    cur.max = Math.max(cur.max, up);
    let hit = cur.step;
    while (hit < ladder.length && cur.max >= ladder[hit]) hit += 1;
    if (hit > cur.step) {
      cur.step = hit;
      cur.events.push({ ...base, kind: 'gain', gain: ladder[hit - 1] });
    }
    if (now <= STOP) {
      cur.events.push({ ...base, kind: 'end', why: '比开始时低了 5%' });
      cur.end = t;
      cur.exit = b.c;
      cur = null;
      continue;
    }
    const fomo = isFomo(f);
    if (fomo || isActive(f)) {
      // 连着几根都活跃只记第一根，隔半小时以上才再提醒
      if (f.i - cur.active > 2 || (fomo && !cur.fomo)) {
        const kind = fomo ? (cur.fomo ? 'fomo' : 'fomo-first') : f.net24h > 0 ? 'alpha' : 'short';
        cur.events.push({ ...base, kind });
      }
      cur.fomo = cur.fomo || fomo;
      cur.active = f.i;
      cur.weak = 0;
      continue;
    }
    const idle = f.i - cur.active;
    if (idle >= END) {
      cur.events.push({ ...base, kind: 'end', why: '约 8 小时没有新动静' });
      cur.end = t;
      cur.exit = b.c;
      cur = null;
    } else if (idle >= WEAK * (cur.weak + 1)) {
      cur.weak += 1;
      if (cur.weak === 1) cur.events.push({ ...base, kind: 'weak' });
    }
  }
  const last = bars.at(-1);
  for (const x of tracks) x.now = last.c / x.price - 1;
  return tracks;
}
