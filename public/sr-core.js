/** K 线图上的布林线和压力 / 支撑线（纯计算）。bars: [{t,o,h,l,c}]，从旧到新。检验见 docs/STRATEGIES.md 第 33 节 */

/** 布林线(20,2)：中轨是 20 根均价，上下轨是 ±2 倍标准差 */
export function bollOf(c, n = 20, k = 2) {
  const [mid, up, low] = [0, 0, 0].map(() => new Float64Array(c.length).fill(NaN));
  for (let i = n - 1; i < c.length; i++) {
    let s = 0;
    for (let x = i - n + 1; x <= i; x++) s += c[x];
    const m = s / n;
    let q = 0;
    for (let x = i - n + 1; x <= i; x++) q += (c[x] - m) ** 2;
    const w = k * Math.sqrt(q / n);
    mid[i] = m; up[i] = m + w; low[i] = m - w;
  }
  return { mid, up, low };
}

const SIDE = 5; // 左右各 5 根都没有更高 / 更低，才算一个拐点
export const LOOK = 300; // 看最近 300 根

export function atrOf(bars, n = 50) {
  const from = Math.max(1, bars.length - n);
  let s = 0;
  for (let i = from; i < bars.length; i++) s += Math.max(bars[i].h, bars[i - 1].c) - Math.min(bars[i].l, bars[i - 1].c);
  return s / (bars.length - from);
}

/**
 * 压力 / 支撑：把最近的高低拐点里价格相近的（相差不到半个平均波幅）合成一条，拐点越多越强。
 * 只用已收盘的 K 线。返回现价上下各最多 top 条，至少有 min 个拐点。
 */
export function srLevels(bars, { top = 2, min = 3 } = {}) {
  const b = bars.slice(-LOOK);
  if (b.length < 60) return [];
  const atr = atrOf(b);
  const last = b.at(-1).c;
  const pts = [];
  for (let i = SIDE; i < b.length - SIDE; i++) {
    let hi = true;
    let lo = true;
    for (let x = i - SIDE; x <= i + SIDE; x++) {
      if (b[x].h > b[i].h) hi = false;
      if (b[x].l < b[i].l) lo = false;
    }
    if (hi) pts.push(b[i].h);
    if (lo) pts.push(b[i].l);
  }
  pts.sort((x, y) => x - y);
  const groups = [];
  for (const p of pts) {
    const g = groups.at(-1);
    if (g && p - g[0] <= atr / 2) g.push(p); else groups.push([p]);
  }
  const all = groups.filter((g) => g.length >= min).map((g) => ({ price: g.reduce((s, v) => s + v, 0) / g.length, n: g.length }));
  const near = (side) => all.filter((x) => (x.price - last) * side > atr / 4)
    .sort((x, y) => Math.abs(x.price - last) - Math.abs(y.price - last)).slice(0, top).map((x) => ({ ...x, side }));
  return [...near(1), ...near(-1)];
}
