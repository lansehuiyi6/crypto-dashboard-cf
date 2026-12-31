/**
 * 技术评级（纯计算）：按 TradingView 公开说明的 26 个指标和买卖规则自己算，不读它的数据。
 * 15 个均线类 + 11 个震荡类，各自取平均，再合成 -1 到 +1。
 * 它描述现在的走势，不等于预测；检验结果见 docs/STRATEGIES.md 第 25 节。
 */
const nan = (n) => new Float64Array(n).fill(NaN);
const get = (bars, k) => Float64Array.from(bars, (b) => b[k]);

export function sma(x, n) {
  const out = nan(x.length);
  let s = 0;
  let from = 0;
  while (from < x.length && !Number.isFinite(x[from])) from += 1;
  for (let i = from; i < x.length; i++) {
    s += x[i];
    if (i - from >= n) s -= x[i - n];
    if (i - from >= n - 1) out[i] = s / n;
  }
  return out;
}
function smooth(x, n, a) {
  const out = nan(x.length);
  const seed = sma(x, n);
  let v = NaN;
  for (let i = 0; i < x.length; i++) {
    v = Number.isFinite(v) ? a * x[i] + (1 - a) * v : seed[i];
    out[i] = v;
  }
  return out;
}
export const ema = (x, n) => smooth(x, n, 2 / (n + 1));
const rma = (x, n) => smooth(x, n, 1 / n);
function wma(x, n) {
  const out = nan(x.length);
  for (let i = n - 1; i < x.length; i++) {
    let s = 0;
    for (let j = 0; j < n; j++) s += x[i - j] * (n - j);
    out[i] = s / ((n * (n + 1)) / 2);
  }
  return out;
}
function roll(x, n, max) {
  const out = nan(x.length);
  for (let i = n - 1; i < x.length; i++) {
    let v = x[i];
    for (let j = i - n + 1; j < i; j++) if (max ? x[j] > v : x[j] < v || !Number.isFinite(x[j])) v = x[j];
    out[i] = v;
  }
  return out;
}
const zip = (a, b, f) => a.map((v, i) => f(v, b[i]));

export function rsi(c, n = 14) {
  const up = c.map((v, i) => (i ? Math.max(v - c[i - 1], 0) : NaN));
  const dn = c.map((v, i) => (i ? Math.max(c[i - 1] - v, 0) : NaN));
  return zip(rma(up, n), rma(dn, n), (u, d) => (d === 0 ? 100 : 100 - 100 / (1 + u / d)));
}
function stoch(src, hi, lo, n) {
  const H = roll(hi, n, true);
  const L = roll(lo, n, false);
  return src.map((v, i) => (H[i] > L[i] ? (100 * (v - L[i])) / (H[i] - L[i]) : Number.isFinite(H[i]) ? 50 : NaN));
}

/** 每个指标：[组, 名字, 数值数组, 第 i 根的动作 1 / 0 / -1] */
function indicators(bars) {
  const c = get(bars, 'c');
  const h = get(bars, 'h');
  const l = get(bars, 'l');
  const v = get(bars, 'v');
  const side = (buy, sell) => (buy ? 1 : sell ? -1 : 0);
  const list = [];
  const byMa = (name, ma) => list.push(['ma', name, ma, (i) => side(c[i] > ma[i], c[i] < ma[i])]);
  for (const n of [10, 20, 30, 50, 100, 200]) {
    byMa(`EMA ${n}`, ema(c, n));
    byMa(`SMA ${n}`, sma(c, n));
  }
  const mid = (n) => zip(roll(h, n, true), roll(l, n, false), (a, b) => (a + b) / 2);
  const conv = mid(9);
  const base = mid(26);
  const lead1 = zip(conv, base, (a, b) => (a + b) / 2);
  const lead2 = mid(52);
  list.push(['ma', '一目均衡基准线', base, (i) => side(
    lead1[i] > lead2[i] && c[i] > lead1[i] && c[i] < base[i] && c[i - 1] < conv[i] && c[i] > conv[i],
    lead2[i] > lead1[i] && c[i] < lead2[i] && c[i] > base[i] && c[i - 1] > conv[i] && c[i] < conv[i],
  )]);
  byMa('VWMA 20', zip(sma(zip(c, v, (a, b) => a * b), 20), sma(v, 20), (a, b) => a / b));
  byMa('Hull 9', wma(zip(wma(c, 4), wma(c, 9), (a, b) => 2 * a - b), 3).map((x) => x));

  const trend = ema(c, 50);
  const r = rsi(c);
  list.push(['osc', 'RSI 14', r, (i) => side(r[i] < 30 && r[i] > r[i - 1], r[i] > 70 && r[i] < r[i - 1])]);
  const cross = (k, d, i) => side(k[i] < 20 && d[i] < 20 && k[i] > d[i] && k[i - 1] < d[i - 1], k[i] > 80 && d[i] > 80 && k[i] < d[i] && k[i - 1] > d[i - 1]);
  const k = sma(stoch(c, h, l, 14), 3);
  const d = sma(k, 3);
  list.push(['osc', '随机指标 %K', k, (i) => cross(k, d, i)]);
  const tp = c.map((x, i) => (x + h[i] + l[i]) / 3);
  const m = sma(tp, 20);
  const cci = tp.map((x, i) => {
    if (!Number.isFinite(m[i])) return NaN;
    let dev = 0;
    for (let j = 0; j < 20; j++) dev += Math.abs(tp[i - j] - m[i]);
    return dev ? (x - m[i]) / (0.015 * (dev / 20)) : 0;
  });
  list.push(['osc', 'CCI 20', cci, (i) => side(cci[i] < -100 && cci[i] > cci[i - 1], cci[i] > 100 && cci[i] < cci[i - 1])]);
  const tr = c.map((x, i) => (i ? Math.max(h[i] - l[i], Math.abs(h[i] - c[i - 1]), Math.abs(l[i] - c[i - 1])) : NaN));
  const up = h.map((x, i) => { const u = x - h[i - 1]; const w = l[i - 1] - l[i]; return i ? (u > w && u > 0 ? u : 0) : NaN; });
  const dn = l.map((x, i) => { const u = h[i] - h[i - 1]; const w = l[i - 1] - x; return i ? (w > u && w > 0 ? w : 0) : NaN; });
  const atr = rma(tr, 14);
  const pdi = zip(rma(up, 14), atr, (a, b) => (100 * a) / b);
  const mdi = zip(rma(dn, 14), atr, (a, b) => (100 * a) / b);
  const adx = rma(zip(pdi, mdi, (a, b) => (100 * Math.abs(a - b)) / (a + b || 1)), 14);
  list.push(['osc', 'ADX 14', adx, (i) => side(
    adx[i] > 20 && pdi[i - 1] < mdi[i - 1] && pdi[i] > mdi[i],
    adx[i] > 20 && pdi[i - 1] > mdi[i - 1] && pdi[i] < mdi[i],
  )]);
  const hl = zip(h, l, (a, b) => (a + b) / 2);
  const ao = zip(sma(hl, 5), sma(hl, 34), (a, b) => a - b);
  list.push(['osc', '动量震荡 AO', ao, (i) => side(
    (ao[i] > 0 && ao[i - 1] <= 0) || (ao[i] > 0 && ao[i - 1] > 0 && ao[i] > ao[i - 1] && ao[i - 2] > ao[i - 1]),
    (ao[i] < 0 && ao[i - 1] >= 0) || (ao[i] < 0 && ao[i - 1] < 0 && ao[i] < ao[i - 1] && ao[i - 2] < ao[i - 1]),
  )]);
  const mom = c.map((x, i) => (i >= 10 ? x - c[i - 10] : NaN));
  list.push(['osc', '动量 10', mom, (i) => side(mom[i] > mom[i - 1], mom[i] < mom[i - 1])]);
  const macd = zip(ema(c, 12), ema(c, 26), (a, b) => a - b);
  const sig = ema(macd, 9);
  list.push(['osc', 'MACD 12 26', macd, (i) => side(macd[i] > sig[i], macd[i] < sig[i])]);
  const sk = sma(stoch(r, r, r, 14), 3);
  const sd = sma(sk, 3);
  list.push(['osc', '随机 RSI', sk, (i) => { const x = cross(sk, sd, i); return side(x > 0 && c[i] < trend[i], x < 0 && c[i] > trend[i]); }]);
  const wr = stoch(c, h, l, 14).map((x) => x - 100);
  list.push(['osc', '威廉 %R 14', wr, (i) => side(wr[i] < -80 && wr[i] > wr[i - 1], wr[i] > -20 && wr[i] < wr[i - 1])]);
  const e13 = ema(c, 13);
  const bull = zip(h, e13, (a, b) => a - b);
  const bear = zip(l, e13, (a, b) => a - b);
  list.push(['osc', '多空力度', zip(bull, bear, (a, b) => a + b), (i) => side(
    c[i] > trend[i] && bear[i] < 0 && bear[i] > bear[i - 1],
    c[i] < trend[i] && bull[i] > 0 && bull[i] < bull[i - 1],
  )]);
  const bp = c.map((x, i) => (i ? x - Math.min(l[i], c[i - 1]) : NaN));
  const avg = (n) => zip(sma(bp, n), sma(tr, n), (a, b) => (b ? a / b : 0.5));
  const [a7, a14, a28] = [avg(7), avg(14), avg(28)];
  const uo = a7.map((x, i) => (100 * (4 * x + 2 * a14[i] + a28[i])) / 7);
  list.push(['osc', '终极震荡', uo, (i) => side(uo[i] > 70, uo[i] < 30)]);
  return list;
}

const mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0);
export const LABELS = ['强烈看空', '看空', '中性', '看多', '强烈看多'];
export const bucketOf = (s) => (s > 0.5 ? 4 : s > 0.1 ? 3 : s >= -0.1 ? 2 : s >= -0.5 ? 1 : 0);
export const MIN_BARS = 60; // 再少大多数指标都算不出

function groupOf(rows) {
  const ok = rows.filter((x) => Number.isFinite(x.value));
  const score = mean(ok.map((x) => x.act));
  const n = (a) => ok.filter((x) => x.act === a).length;
  return { score, bucket: bucketOf(score), buy: n(1), flat: n(0), sell: n(-1) };
}

/** bars: [{t,o,h,l,c,v}]，最后一根就是要评的那根；调用方决定要不要去掉没收盘的 */
export function rate(bars) {
  if (bars.length < MIN_BARS) return null;
  const i = bars.length - 1;
  const rows = indicators(bars).map(([group, name, value, act]) => ({ group, name, value: value[i], act: act(i) }));
  const ma = groupOf(rows.filter((x) => x.group === 'ma'));
  const osc = groupOf(rows.filter((x) => x.group === 'osc'));
  const score = (ma.score + osc.score) / 2;
  return { score, bucket: bucketOf(score), buy: ma.buy + osc.buy, flat: ma.flat + osc.flat, sell: ma.sell + osc.sell, ma, osc, rows };
}

/** 回测用：每一根收盘时的 [合成, 均线, 震荡] */
export function rateSeries(bars, from = 220) {
  const list = indicators(bars);
  const out = [];
  for (let i = from; i < bars.length; i++) {
    const part = (g) => mean(list.filter((x) => x[0] === g && Number.isFinite(x[2][i])).map((x) => x[3](i)));
    const m = part('ma');
    const o = part('osc');
    out.push({ i, all: (m + o) / 2, ma: m, osc: o });
  }
  return out;
}
