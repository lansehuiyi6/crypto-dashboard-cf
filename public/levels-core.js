/**
 * 关键价位（只显示，不产生多空信号）：4 小时波段的斐波那契回调、前一日 / 前一周枢轴、近期高低点。
 * 几种方法落在同一处的合成一档，写明来源。纯计算，浏览器和 Node 共用，只看已收盘 K 线。
 *
 * 思路来自 crypto-analyzer-web。那边的斐波那契取「最近一根小高点」，区间常常只有零点几个百分点；
 * 这里改取近 20 天真正的波段高低点。
 */
const H4 = 4 * 3600 * 1000;
const DAY = 24 * 3600 * 1000;
export const SWING_BARS = 120;      // 20 天
export const MIN_SWING_ATR = 6;     // 波段不到 6 倍 ATR 就算没有波段
export const RATIOS = [0.236, 0.382, 0.5, 0.618, 0.786];

const closed = (rows, barMs, now) => (rows || []).filter((r) => +r[0] + barMs <= now);

export function atrOf(bars, n = 14) {
  if (bars.length < n + 1) return NaN;
  let s = 0;
  for (let i = bars.length - n; i < bars.length; i++) {
    const [, , h, l] = bars[i].map(Number);
    const pc = +bars[i - 1][4];
    s += Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc));
  }
  return s / n;
}

/** 近 20 天最高、最低点里，后出现的那个是波段终点，回调从它往回算 */
export function swingOf(bars, atr = atrOf(bars)) {
  const w = bars.slice(-SWING_BARS);
  if (w.length < SWING_BARS || !(atr > 0)) return null;
  let hi = 0;
  let lo = 0;
  w.forEach((b, i) => {
    if (+b[2] >= +w[hi][2]) hi = i;
    if (+b[3] <= +w[lo][3]) lo = i;
  });
  const high = +w[hi][2];
  const low = +w[lo][3];
  if (hi === lo || high - low < MIN_SWING_ATR * atr) return null;
  const up = hi > lo;
  return { up, high, low, highAt: +w[hi][0], lowAt: +w[lo][0], atr };
}

export function fibLevels(sw, ratios = RATIOS) {
  if (!sw) return [];
  const d = sw.high - sw.low;
  return ratios.map((r) => ({ ratio: r, price: sw.up ? sw.high - d * r : sw.low + d * r }));
}

/** 上一根已收盘 K 的经典枢轴 */
export function pivotOf(bar) {
  if (!bar) return null;
  const [, , h, l, c] = bar.map(Number);
  const p = (h + l + c) / 3;
  return { p, r1: 2 * p - l, s1: 2 * p - h, r2: p + h - l, s2: p - h + l };
}

/** 币安周线从 UTC 周一开始，用日线拼出上一周 */
function lastWeek(days, now) {
  const mon = Math.floor((now / DAY - 4) / 7) * 7 * DAY + 4 * DAY;
  const w = days.filter((d) => +d[0] >= mon - 7 * DAY && +d[0] < mon);
  if (w.length < 7) return null;
  return [0, 0, Math.max(...w.map((d) => +d[2])), Math.min(...w.map((d) => +d[3])), +w.at(-1)[4]];
}

/** 相距不到 0.35 倍 ATR 的合成一档 */
export function cluster(points, gap) {
  const out = [];
  for (const p of [...points].sort((a, b) => a.price - b.price)) {
    const cur = out.at(-1);
    if (cur && p.price - cur.low <= gap) {
      cur.high = p.price;
      cur.names.push(p.name);
      cur.kinds.add(p.kind);
    } else out.push({ low: p.price, high: p.price, names: [p.name], kinds: new Set([p.kind]) });
  }
  return out.map((c) => ({ low: c.low, high: c.high, mid: (c.low + c.high) / 2, names: c.names, n: c.kinds.size }));
}

export function evaluateLevels(h4Rows, dayRows, now = Date.now()) {
  const h4 = closed(h4Rows, H4, now);
  const days = closed(dayRows, DAY, now);
  const atr = atrOf(h4);
  if (!(atr > 0) || h4.length < SWING_BARS) return null;
  const price = +(h4Rows.at(-1)[4]);
  const swing = swingOf(h4, atr);
  const pts = [];
  const add = (v, name, kind) => { if (v > 0) pts.push({ price: v, name, kind }); };
  for (const f of fibLevels(swing)) add(f.price, `斐波 ${(f.ratio * 100).toFixed(1)}%`, 'fib');
  if (swing) {
    add(swing.high, '20 天最高', 'swing');
    add(swing.low, '20 天最低', 'swing');
  }
  const dp = pivotOf(days.at(-1));
  const wp = pivotOf(lastWeek(days, now));
  for (const [q, tag, kind] of [[dp, '日枢轴', 'day'], [wp, '周枢轴', 'week']]) {
    if (!q) continue;
    for (const k of ['p', 'r1', 's1', 'r2', 's2']) add(q[k], k === 'p' ? tag : `${tag} ${k.toUpperCase()}`, kind);
  }
  const all = cluster(pts, atr * 0.35);
  return {
    price,
    atr,
    swing,
    fib: fibLevels(swing),
    supports: all.filter((c) => c.high < price).reverse().slice(0, 3),
    resistances: all.filter((c) => c.low > price).slice(0, 3),
    inside: all.find((c) => c.low <= price && c.high >= price) || null,
  };
}
