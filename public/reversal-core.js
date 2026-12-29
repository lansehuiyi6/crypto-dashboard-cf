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

const HOUR = 3600 * 1000;
const H_STOP_ATR = 3;
const H_HOLD = 24;
const H_FIRST = 96; // 往前要看 48 小时，EMA56 也要先走一段

function toHours(bars) {
  const out = [];
  for (let i = bars.findIndex((b) => b.t % HOUR === 0); i >= 0 && i + 3 < bars.length; i += 4) {
    const g = bars.slice(i, i + 4);
    if (g[0].t % HOUR || g[3].t - g[0].t !== 3 * BAR) return []; // 缺 K 线就不算
    out.push({ t: g[0].t, o: g[0].o, c: g[3].c, h: Math.max(...g.map((b) => b.h)), l: Math.min(...g.map((b) => b.l)) });
  }
  return out;
}

/**
 * 1 小时「涨势 / 跌势反转」，条件和 signal-engine.js 的 detectTrendReversal / detectBottomReversal 相同，
 * 但用 15 分钟 K 线拼出已收盘的小时线，每小时整点后就能算。
 * 出场是检验里选的：3 倍 ATR 止损（进场时定死），最多拿 24 小时。
 */
export function scanHourly(symbol, bars) {
  const hs = toHours(bars);
  const n = hs.length;
  if (n <= H_FIRST) return [];
  const c = hs.map((b) => b.c);
  const a = ema(c, 5);
  const b = ema(c, 21);
  const d = ema(c, 56);
  const atr = ema(hs.map((x, i) => (i ? Math.max(x.h - x.l, Math.abs(x.h - c[i - 1]), Math.abs(x.l - c[i - 1])) : x.h - x.l)), 14);
  const match = (i, s) => {
    const g = (x, y) => (s < 0 ? x > y : x < y); // 试空看的是之前多头排列
    const lined = (j) => g(a[j], b[j]) && g(b[j], d[j]);
    const move = -s * (c[i] / c[i - 48] - 1);
    return (lined(i - 24) || lined(i - 48)) && g(b[i], a[i]) && g(b[i], d[i])
      && (!g(b[i - 12], a[i - 12]) || !g(b[i - 6], a[i - 6])) && move >= 0.05;
  };
  const trades = [];
  for (const side of [1, -1]) {
    let seen = match(H_FIRST, side) ? H_FIRST : -99; // 一开始就成立的不知道何时触发，不列
    for (let i = H_FIRST + 1; i < n; i++) {
      if (!match(i, side)) continue;
      const fresh = i - seen > 12;
      seen = i;
      if (!fresh) continue;
      const entry = hs[i + 1] ? hs[i + 1].o : c[i];
      const t = { symbol, side, at: hs[i].t + HOUR, entry, stop: entry - side * atr[i] * H_STOP_ATR, state: 'open', before: c[i] / c[i - 48] - 1 };
      t.until = t.at + H_HOLD * HOUR;
      for (let j = i + 1; j < n && t.state === 'open'; j++) {
        const x = hs[j];
        if (side > 0 ? x.l <= t.stop : x.h >= t.stop) {
          t.state = 'stop';
          t.exit = side > 0 ? Math.min(x.o, t.stop) : Math.max(x.o, t.stop);
        } else if (j - i >= H_HOLD) {
          t.state = 'time';
          t.exit = x.c;
        }
        if (t.state !== 'open') t.exitAt = x.t + HOUR;
      }
      t.move = side * ((t.state === 'open' ? bars.at(-1).c : t.exit) / entry - 1);
      trades.push(t);
    }
  }
  return trades;
}
