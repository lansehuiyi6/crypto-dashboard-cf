/**
 * MACD 形态（纯计算）。bars: [{t,h,l,c}] 从旧到新，只传已收盘的。检验见 docs/STRATEGIES.md 第 36 节。
 * 水上 / 水下：快线（DIF）在零轴上方 / 下方。高位 / 低位：离零轴的距离在最近 200 根里排前 20%。
 */
import { macdOf } from './chart-core.js';

const WARM = 120; // 头上这些根 EMA 还没稳
const LOOK = 200;
const SIDE = 3; // 左右各 3 根都没有更高 / 更低才算拐点，所以背离要晚 3 根才能确认
const [NEAR, FAR] = [8, 60]; // 两个拐点隔多远才拿来比
export const NAMES = {
  dead_high: ['水上高位死叉', -1], dead_up: ['水上死叉', -1], dead_low: ['水下死叉', -1],
  gold_low: ['水下低位金叉', 1], gold_down: ['水下金叉', 1], gold_up: ['水上金叉', 1],
  zero_dn: ['双线跌破零轴', -1], zero_up: ['双线站上零轴', 1],
  top_div: ['顶背离', -1], bot_div: ['底背离', 1],
};

export function macdEvents(bars) {
  const { dif, dea } = macdOf(Float64Array.from(bars, (b) => b.c));
  const out = [];
  const add = (type, i, extra) => out.push({ type, i, t: bars[i].t, ...extra });
  let side = 0; // 双线上次一起待在哪一边
  const last = { 1: null, '-1': null };
  for (let i = 1; i < bars.length; i++) {
    const both = dif[i] > 0 && dea[i] > 0 ? 1 : dif[i] < 0 && dea[i] < 0 ? -1 : 0;
    const flip = both && side && both !== side;
    if (both) side = both;
    if (i < WARM) continue;
    if (flip) add(both > 0 ? 'zero_up' : 'zero_dn', i);
    const [a, b] = [dif[i - 1] - dea[i - 1], dif[i] - dea[i]];
    if (a >= 0 !== b >= 0) {
      let n = 0;
      let less = 0;
      for (let j = Math.max(WARM >> 1, i - LOOK); j < i; j++) { n += 1; if (Math.abs(dif[j]) / bars[j].c < Math.abs(dif[i]) / bars[i].c) less += 1; }
      const far = less / n >= 0.8;
      if (b < 0) add(dif[i] > 0 ? (far ? 'dead_high' : 'dead_up') : 'dead_low', i);
      else add(dif[i] < 0 ? (far ? 'gold_low' : 'gold_down') : 'gold_up', i);
    }
    // 背离：价格的拐点更极端，快线却没跟上，而且两次都在零轴同一边
    const p = i - SIDE;
    for (const s of [1, -1]) {
      const v = (j) => (s > 0 ? bars[j].h : -bars[j].l);
      let ok = p >= SIDE;
      for (let j = p - SIDE; ok && j <= i; j++) if (j !== p && (v(j) > v(p) || (v(j) === v(p) && j < p))) ok = false;
      if (!ok) continue;
      const o = last[s];
      if (o != null && p - o >= NEAR && p - o <= FAR && v(p) > v(o) && s * dif[p] > 0 && s * dif[o] > 0 && s * dif[p] < s * dif[o] * 0.9) add(s > 0 ? 'top_div' : 'bot_div', i, { from: o, to: p });
      // 新拐点更极端，或旧的太远了，才换掉参照点
      if (o == null || p - o > FAR || v(p) > v(o)) last[s] = p;
    }
  }
  return { events: out, dif, dea };
}

/** 这一刻的状态：在零轴哪边、快线在慢线哪边、几根前交叉的，以及最近 LOOK_BACK 根里值得看的形态 */
export const LOOK_BACK = 60;
export const NOTABLE = ['dead_high', 'gold_low', 'zero_dn', 'zero_up', 'top_div', 'bot_div'];
export function macdRead(bars) {
  if (bars.length < WARM + 2) return null;
  const { events, dif, dea } = macdEvents(bars);
  const i = bars.length - 1;
  const cross = events.findLast((e) => /^(dead|gold)/.test(e.type));
  return {
    zone: dif[i] > 0 && dea[i] > 0 ? 1 : dif[i] < 0 && dea[i] < 0 ? -1 : 0,
    over: dif[i] >= dea[i],
    cross: cross ? { name: NAMES[cross.type][0], ago: i - cross.i } : null,
    list: events.filter((e) => NOTABLE.includes(e.type) && i - e.i < LOOK_BACK).reverse().slice(0, 3)
      .map((e) => ({ type: e.type, name: NAMES[e.type][0], side: NAMES[e.type][1], ago: i - e.i })),
  };
}
