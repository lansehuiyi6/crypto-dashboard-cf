/**
 * EMA 反转扫描（纯计算）。来自用户的「EMA趋势逆转策略」，15 分钟、只看已收盘 K 线。
 *   EMA5/21/55 连续排列至少 60 根后，EMA5 反向穿过 EMA21：多头排列后做空，空头排列后做多。
 *   止损 1.5 倍 ATR，止盈 3 倍 ATR，ATR 用上一根的（跟着变，和原脚本一样）。
 * 原脚本的箭头条件（多头排列同时又死叉）互相矛盾，永远不出现，没有搬。
 * 回测约打平，见 docs/STRATEGIES.md 第 18 节。
 */
export const BAR = 15 * 60 * 1000;
export const RIDE = 60;
export const WARMUP = 300; // EMA55 和 60 根排列都要先稳定
const STOP_ATR = 1.5;
const GOAL_ATR = 3;

function ema(a, n) {
  const k = 2 / (n + 1);
  let e = a[0];
  return a.map((x, i) => (e = i ? x * k + e * (1 - k) : x));
}

/** bars: radar-core 的 parseBars 结果（{t,o,h,l,c,q}）。返回 { trades, watch } */
export function scanReversal(symbol, bars) {
  const n = bars.length;
  if (n <= WARMUP) return { trades: [], watch: null };
  const c = bars.map((b) => b.c);
  const e5 = ema(c, 5);
  const e21 = ema(c, 21);
  const e55 = ema(c, 55);
  const atr = ema(bars.map((b, i) => (i ? Math.max(b.h - b.l, Math.abs(b.h - c[i - 1]), Math.abs(b.l - c[i - 1])) : b.h - b.l)), 14);
  const trades = [];
  let up = 0;
  let dn = 0;
  let p = null;
  for (let i = 0; i < n; i++) {
    const b = bars[i];
    if (p && i >= p.i) {
      const stop = p.entry - p.side * atr[i - 1] * STOP_ATR;
      const goal = p.entry + p.side * atr[i - 1] * GOAL_ATR;
      const hitStop = p.side > 0 ? b.l <= stop : b.h >= stop;
      const hitGoal = p.side > 0 ? b.h >= goal : b.l <= goal;
      // 同一根两边都碰到，按先止损算
      if (hitStop || hitGoal) {
        p.exit = hitStop ? (p.side > 0 ? Math.min(b.o, stop) : Math.max(b.o, stop)) : goal;
        p.state = hitStop ? 'stop' : 'goal';
        p.exitAt = b.t + BAR;
        p = null;
      }
    }
    const death = i > 0 && e5[i - 1] >= e21[i - 1] && e5[i] < e21[i];
    const golden = i > 0 && e5[i - 1] <= e21[i - 1] && e5[i] > e21[i];
    if (i >= WARMUP && !p && ((death && up >= RIDE) || (golden && dn >= RIDE))) {
      const next = bars[i + 1];
      p = {
        symbol, side: death ? -1 : 1, i: i + 1, at: b.t + BAR, ride: death ? up : dn,
        entry: next ? next.o : b.c, state: 'open',
        volX: b.q / (bars.slice(i - 19, i + 1).reduce((s, x) => s + x.q, 0) / 20),
      };
      trades.push(p);
    }
    up = e5[i] > e21[i] && e21[i] > e55[i] ? up + 1 : 0;
    dn = e5[i] < e21[i] && e21[i] < e55[i] ? dn + 1 : 0;
  }
  const z = n - 1;
  if (p) {
    p.stop = p.entry - p.side * atr[z] * STOP_ATR;
    p.goal = p.entry + p.side * atr[z] * GOAL_ATR;
  }
  for (const t of trades) t.move = t.side * ((t.state === 'open' ? c[z] : t.exit) / t.entry - 1);
  // 排列够久、两条线贴到 0.25 倍 ATR 以内且还在靠拢：下一两根可能触发
  const ride = Math.max(up, dn);
  const gap = Math.abs(e5[z] - e21[z]) / atr[z];
  const before = Math.abs(e5[z - 1] - e21[z - 1]) / atr[z - 1];
  const near = !p && ride >= RIDE && gap < 0.25 && gap < before;
  return { trades, watch: near ? { symbol, side: up ? -1 : 1, ride, gap, price: c[z] } : null };
}
