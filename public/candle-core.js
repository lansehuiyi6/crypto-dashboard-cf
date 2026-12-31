/**
 * 常见 K 线形态（纯计算）。bars: [{t,o,h,l,c}] 从旧到新，只传已收盘的。检验见 docs/STRATEGIES.md 第 37 节。
 * 单根和几根的组合先看前面 10 根是涨上来还是跌下来的，位置不对不算。
 */
const WARM = 60;
const TREND = 10;
const SIDE = 5; // 双顶双底：左右各 5 根确认一个拐点
export const CANDLES = {
  hammer: ['锤子线', 1], inv_hammer: ['倒锤线', 1], star: ['射击之星', -1], hanging: ['上吊线', -1],
  engulf_up: ['看涨吞没', 1], engulf_dn: ['看跌吞没', -1], harami_up: ['看涨子母线', 1], harami_dn: ['看跌子母线', -1],
  morning: ['早晨之星', 1], evening: ['黄昏之星', -1], sand_up: ['两阳夹一阴', 1], sand_dn: ['两阴夹一阳', -1],
  three_up: ['红三兵', 1], three_dn: ['三只乌鸦', -1], m_top: ['M 头', -1], w_bot: ['W 底', 1],
};

export function candleEvents(bars) {
  const out = [];
  const n = bars.length;
  const tr = new Float64Array(n + 1);
  const body = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) {
    const p = i ? bars[i - 1].c : bars[i].o;
    tr[i + 1] = tr[i] + Math.max(bars[i].h, p) - Math.min(bars[i].l, p);
    body[i + 1] = body[i] + Math.abs(bars[i].c - bars[i].o);
  }
  const piv = { 1: [], '-1': [] };
  for (let i = WARM; i < n; i++) {
    const add = (type, extra) => out.push({ type, i, t: bars[i].t, ...extra });
    const atr = (tr[i] - tr[i - 50]) / 50; // 都不含当前这根
    const avg = (body[i] - body[i - 50]) / 50;
    if (!(atr > 0) || !(avg > 0)) continue;
    const trend = (k) => { const m = (bars[i - k].c - bars[i - k - TREND].c) / atr; return m >= 1.5 ? 1 : m <= -1.5 ? -1 : 0; };
    const [a, b, c] = [bars[i - 2], bars[i - 1], bars[i]];
    const B = (x) => x.c - x.o;
    const S = (x) => Math.abs(B(x));
    const top = (x) => Math.max(x.o, x.c);
    const low = (x) => Math.min(x.o, x.c);

    const range = c.h - c.l;
    const [up, dn] = [c.h - top(c), low(c) - c.l];
    if (range >= atr * 0.8 && S(c) <= range / 3) {
      const t = trend(1);
      if (dn >= S(c) * 2 && dn >= range * 0.55 && up <= range * 0.15) { if (t < 0) add('hammer'); if (t > 0) add('hanging'); }
      if (up >= S(c) * 2 && up >= range * 0.55 && dn <= range * 0.15) { if (t < 0) add('inv_hammer'); if (t > 0) add('star'); }
    }
    if (B(b) * B(c) < 0) {
      const t = trend(1); // 前一根也算进走势里
      if (S(c) > avg && S(b) > avg * 0.3 && S(c) > S(b) && top(c) >= top(b) && low(c) <= low(b)) { if (t < 0 && B(c) > 0) add('engulf_up'); if (t > 0 && B(c) < 0) add('engulf_dn'); }
      if (S(b) > avg * 1.5 && S(c) < S(b) * 0.5 && top(c) <= top(b) && low(c) >= low(b)) { if (t < 0 && B(b) < 0) add('harami_up'); if (t > 0 && B(b) > 0) add('harami_dn'); }
    }
    if (S(a) > avg * 1.2 && S(c) > avg && S(b) < S(a) * 0.4) {
      const mid = (a.o + a.c) / 2;
      if (B(a) < 0 && B(c) > 0 && c.c > mid && trend(2) < 0) add('morning');
      if (B(a) > 0 && B(c) < 0 && c.c < mid && trend(2) > 0) add('evening');
      if (B(a) > 0 && B(b) < 0 && B(c) > 0 && c.c > a.c) add('sand_up');
      if (B(a) < 0 && B(b) > 0 && B(c) < 0 && c.c < a.c) add('sand_dn');
    }
    for (const s of [1, -1]) if ([a, b, c].every((x) => s * B(x) > avg * 0.8 && (s > 0 ? x.h - x.c : x.c - x.l) < S(x) * 0.5) && s * (b.c - a.c) > 0 && s * (c.c - b.c) > 0) add(s > 0 ? 'three_up' : 'three_dn');

    // M 头 / W 底：两个差不多高的顶，收盘跌破中间的低点（颈线）才算
    const p = i - SIDE;
    for (const s of [1, -1]) {
      const v = (j) => (s > 0 ? bars[j].h : -bars[j].l);
      let ok = true;
      for (let j = p - SIDE; ok && j <= i; j++) if (j !== p && (v(j) > v(p) || (v(j) === v(p) && j < p))) ok = false;
      if (ok) { piv[s].push({ j: p, v: v(p) }); if (piv[s].length > 2) piv[s].shift(); }
      if (piv[s].length < 2) continue;
      const [x, y] = piv[s];
      if (y.used || y.j - x.j < 8 || y.j - x.j > 60 || i - y.j > 30 || Math.abs(x.v - y.v) > atr) continue;
      let neck = Infinity;
      for (let j = x.j; j <= y.j; j++) neck = Math.min(neck, s > 0 ? bars[j].l : -bars[j].h);
      if (Math.min(x.v, y.v) - neck < atr * 2) continue;
      if (s * c.c < neck) { y.used = true; add(s > 0 ? 'm_top' : 'w_bot', { from: x.j, to: y.j, neck: s * neck }); }
    }
  }
  return out;
}
