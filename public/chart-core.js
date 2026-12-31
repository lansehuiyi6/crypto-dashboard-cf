/** 单币页 K 线图用的指标（纯计算）。bars: [{t,o,h,l,c}]，从旧到新 */
import { ema, rsi } from './rating-core.js';
import { bollOf } from './sr-core.js';

export const EMAS = [7, 21, 56]; // 和站内其他地方同一组

/** MACD(12,26,9)，柱 = DIF - DEA，和 TradingView、币安一样不乘 2 */
export function macdOf(c) {
  const fast = ema(c, 12);
  const slow = ema(c, 26);
  const dif = fast.map((v, i) => v - slow[i]);
  const dea = ema(dif, 9);
  return { dif, dea, hist: dif.map((v, i) => v - dea[i]) };
}

/** KDJ(9,3,3)：K、D 从 50 起步，J = 3K - 2D */
export function kdjOf(bars, n = 9) {
  const len = bars.length;
  const [k, d, j] = [0, 0, 0].map(() => new Float64Array(len).fill(NaN));
  let K = 50;
  let D = 50;
  for (let i = n - 1; i < len; i++) {
    let hi = -Infinity;
    let lo = Infinity;
    for (let x = i - n + 1; x <= i; x++) { hi = Math.max(hi, bars[x].h); lo = Math.min(lo, bars[x].l); }
    const rsv = hi > lo ? ((bars[i].c - lo) / (hi - lo)) * 100 : 50;
    K = (2 * K + rsv) / 3;
    D = (2 * D + K) / 3;
    k[i] = K; d[i] = D; j[i] = 3 * K - 2 * D;
  }
  return { k, d, j };
}

export function indicatorsOf(bars) {
  const c = Float64Array.from(bars, (b) => b.c);
  return { ema: EMAS.map((n) => ema(c, n)), macd: macdOf(c), rsi: rsi(c, 14), boll: bollOf(c), kdj: kdjOf(bars) };
}

/** 合并新旧 K 线：同一根用新的，按时间排好 */
export function mergeBars(old, fresh) {
  if (!old.length) return fresh;
  const m = new Map(old.map((b) => [b.t, b]));
  for (const b of fresh) m.set(b.t, b);
  return [...m.values()].sort((a, b) => a.t - b.t);
}

/** 价格要显示几位小数：大约留 5 位有效数字 */
export const digitsOf = (p) => (p > 0 ? Math.min(10, Math.max(0, 4 - Math.floor(Math.log10(p)))) : 2);
