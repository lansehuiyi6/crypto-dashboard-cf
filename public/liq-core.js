/**
 * 清算密集区推算（纯计算）。币安不公布谁在哪个价位会爆仓，这里用持仓量增加的时间和价格去推：
 * 每次持仓增加，都当作在当时的价格新开了一批多单和空单，按常见杠杆分到各自的爆仓价；
 * 价格碰到过的就当已经爆掉，持仓减少时按比例去掉。杠杆比例是假设的，所以金额只看相对大小。
 */
const LEV = [[10, 0.3], [25, 0.3], [50, 0.25], [100, 0.15]];
const KEEP_MARGIN = 0.004; // 维持保证金率，按大币的常见档
const MIN = 200; // 至少约 2 天

/** bars：已收盘的 15 分钟 K（t,h,l,c）；oi：[{ t, v }]，t 是时刻，v 是持仓币数 */
export function liqLevels(bars, oi, top = 3) {
  const at = new Map(oi.map((x) => [x.t, x.v]));
  const step = bars.length > 1 ? bars[1].t - bars[0].t : 0;
  const rows = bars.map((b) => ({ ...b, v: at.get(b.t + step) })).filter((b) => b.v > 0);
  if (rows.length < MIN) return null;
  let s = 0;
  for (let i = 1; i < rows.length; i++) s += Math.log(rows[i].c / rows[i - 1].c) ** 2;
  const vol = Math.sqrt((s / (rows.length - 1)) * 16); // 4 小时波动
  const width = Math.min(0.01, Math.max(0.001, vol / 5)); // 每格多宽
  let lots = []; // { side: 1 在上方爆的空单 / -1 在下方爆的多单, p, q }
  for (let i = 1; i < rows.length; i++) {
    const b = rows[i];
    const d = b.v - rows[i - 1].v;
    const k = d < 0 ? b.v / rows[i - 1].v : 1;
    lots = lots.filter((x) => (x.side > 0 ? x.p > b.h : x.p < b.l));
    if (k < 1) for (const x of lots) x.q *= k;
    if (d > 0) {
      for (const [l, w] of LEV) {
        lots.push({ side: -1, p: b.c * (1 - 1 / l + KEEP_MARGIN), q: d * w }, { side: 1, p: b.c * (1 + 1 / l - KEEP_MARGIN), q: d * w });
      }
    }
  }
  const last = rows.at(-1).c;
  const far = Math.min(0.12, Math.max(0.03, vol * 3));
  const pick = (side) => {
    const cells = new Map();
    let sum = 0;
    for (const x of lots) {
      const dist = Math.abs(Math.log(x.p / last));
      if (x.side !== side || dist > far) continue;
      const i = Math.floor(dist / width);
      const c = cells.get(i) || { i, q: 0, pq: 0 };
      c.q += x.q; c.pq += x.q * x.p;
      cells.set(i, c);
      sum += x.q;
    }
    const best = [];
    for (const c of [...cells.values()].sort((a, b) => b.q - a.q)) {
      if (best.length < top && best.every((o) => Math.abs(o.i - c.i) > 1)) best.push(c);
    }
    return { usd: sum * last, list: best.map((c) => ({ price: c.pq / c.q, dist: (c.pq / c.q / last - 1) * 100, usd: c.q * last, share: c.q / rows.at(-1).v })).sort((a, b) => Math.abs(a.dist) - Math.abs(b.dist)) };
  };
  return { last, far: far * 100, up: pick(1), down: pick(-1) };
}
