/** 单币页「现在什么情况、接下来可能怎么走」的计算和说明（纯计算）。检验见 docs/STRATEGIES.md 第 25 节 */
import { LABELS } from './rating-core.js';

export const HOUR = 3600 * 1000;
// 出现某个评级之后，过一段时间价格更高的比例；base 是不看评级时的比例。
// 1h 以上：45 个币近 2 年。1m：16 个币 30 天，5m：16 个币 120 天，15m：137 个合约 68 天
export const TFS = [
  { tf: '1m', name: '1 分钟', short: true, ahead: '15 分钟', base: 46.6, win: [51.7, 48.6, 46.9, 44.4, 41.6], avg: [0.010, -0.002, -0.007, -0.004, -0.011] },
  { tf: '5m', name: '5 分钟', short: true, ahead: '1 小时', base: 48.0, win: [51.7, 49.7, 48.5, 46.1, 43.9], avg: [-0.004, -0.006, -0.001, -0.006, -0.010] },
  { tf: '15m', name: '15 分钟', short: true, ahead: '4 小时', base: 46.2, win: [48.3, 47.7, 45.8, 44.6, 42.4], avg: [-0.039, -0.010, -0.043, -0.019, 0.083] },
  { tf: '1h', name: '1 小时', ahead: '4 小时', base: 47.7, win: [50.9, 49.0, 47.0, 45.5, 47.1], avg: [-0.01, -0.02, -0.02, -0.03, 0.09] },
  { tf: '4h', name: '4 小时', ahead: '24 小时', base: 47.0, win: [49.7, 48.9, 44.2, 44.5, 46.3], avg: [-0.16, 0.00, -0.23, -0.07, 0.39] },
  { tf: '1d', name: '1 天', ahead: '3 天', base: 42.9, win: [52.1, 41.7, 39.9, 42.3, 40.8], avg: [0.59, -0.80, -0.60, -0.05, 1.05] },
];
// 倍数用前一半历史定、后一半检验（docs/STRATEGIES.md 第 25、31 节）。k 是 80% 区间，half 是 50% 区间；n 是多少根
const LONG_SPAN = [{ name: '4 小时', n: 4, k: 1.101, half: 0.521 }, { name: '24 小时', n: 24, k: 1.198, half: 0.579 }];
const SHORT_SPAN = [{ name: '15 分钟', n: 3, k: 1.077, half: 0.521 }, { name: '1 小时', n: 12, k: 1.066, half: 0.511 }];
export const LOOKBACK = 168;
const SHORT_BACK = [24, 144, 480]; // 2、12、40 小时的 5 分钟 K，三段平均：既跟得上刚变剧烈的时候，又不会太跳

function spans(closes, backs, list) {
  if (closes.length <= Math.max(...backs)) return [];
  const last = closes.at(-1);
  const meanSq = (n) => {
    const c = closes.slice(-n - 1);
    let s = 0;
    for (let i = 1; i < c.length; i++) s += Math.log(c[i] / c[i - 1]) ** 2;
    return s / n;
  };
  const vol = Math.sqrt(backs.reduce((s, n) => s + meanSq(n), 0) / backs.length);
  const range = (w) => ({ lo: last * Math.exp(-w), hi: last * Math.exp(w), pct: (Math.exp(w) - 1) * 100, down: (Math.exp(-w) - 1) * 100 });
  return list.map(({ name, n, k, half }) => ({ name, ...range(k * vol * Math.sqrt(n)), half: range(half * vol * Math.sqrt(n)) }));
}

/** 未来 4 小时、24 小时。closes 是已收盘的 1 小时收盘价 */
export const ranges = (closes) => spans(closes, [LOOKBACK], LONG_SPAN);
/** 未来 15 分钟、1 小时。closes 是已收盘的 5 分钟收盘价 */
export const shortRanges = (closes) => spans(closes, SHORT_BACK, SHORT_SPAN);

/** 几个周期的评级合成一句「现在偏哪边」；周期之间打架就直说 */
export function leanOf(list) {
  const b = list.filter(Boolean).map((x) => x.bucket - 2);
  if (!b.length) return null;
  const up = b.filter((x) => x > 0).length;
  const dn = b.filter((x) => x < 0).length;
  if (up && dn) return { dir: '', text: '各周期方向不一致' };
  if (up > b.length / 2) return { dir: 'up', text: '现在偏多' };
  if (dn > b.length / 2) return { dir: 'down', text: '现在偏空' };
  return { dir: '', text: '现在没有明显方向' };
}

export const ratingNote = (t, r) => `历史上 ${t.name}「${LABELS[r.bucket]}」之后 ${t.ahead}上涨的占 ${t.win[r.bucket].toFixed(1)}%，平时 ${t.base.toFixed(1)}%；平均涨跌 ${t.avg[r.bucket] > 0 ? '+' : ''}${t.avg[r.bucket].toFixed(t.short ? 3 : 2)}%${t.short ? '，不算手续费。来回手续费约 0.08%，跟着做或反着做都不够付' : ''}`;

/** 哪边多就写哪边 */
export const sideText = (w, up = '多', dn = '空') => (w >= 0.5 ? `${up} ${(w * 100).toFixed(1)}%` : `${dn} ${((1 - w) * 100).toFixed(1)}%`);

const at = (rows, t) => { let v = null; for (const x of rows) if (x.t <= t) v = x; return v; };
const pp = (v) => `${v > 0 ? '+' : ''}${(v * 100).toFixed(1)}`;

/** 币安持仓四项和持仓量 → 每行一个读数。rows 都是 {t,v}，t 从旧到新 */
export function positionRows({ funding, topPos, topAcc, all, taker, oi }) {
  const out = [];
  if (funding) {
    const r = funding.rate * 100;
    const eight = (r * 8) / funding.hours;
    const tone = eight >= 0.03 ? 'warn' : eight <= -0.05 ? 'warn' : '';
    out.push({
      key: 'funding', name: '资金费率', value: `${r > 0 ? '+' : ''}${r.toFixed(4)}%`, sub: `每 ${funding.hours} 小时收一次`,
      dir: '', tone,
      read: eight >= 0.03 ? '很高，做多的人很挤，持多要付较多费用' : eight <= -0.05 ? '很低，做空的人很挤，持空要付较多费用'
        : r > 0 ? '多头付给空头，在正常范围' : r < 0 ? '空头付给多头，做空的人稍多' : '多空都不用付',
    });
  }
  const share = (key, name, rows, who) => {
    if (!rows || !rows.length) return;
    const now = rows.at(-1);
    const old = at(rows, now.t - 24 * HOUR);
    const d = old ? now.v - old.v : null;
    const mood = now.v >= 0.55 ? '偏多' : now.v <= 0.45 ? '偏空' : '多空接近';
    const move = d == null ? '' : d >= 0.02 ? '，24 小时在往多的方向调' : d <= -0.02 ? '，24 小时在往空的方向调' : '，24 小时变化不大';
    out.push({ key, name, value: sideText(now.v), sub: d == null ? '' : `做多的 24 小时 ${pp(d)} 个百分点`, share: now.v, dir: now.v >= 0.55 ? 'up' : now.v <= 0.45 ? 'down' : '', read: `${who}${mood}${move}` });
  };
  share('topPos', '大户持仓', topPos, '按仓位大小算，大户');
  share('topAcc', '大户人数', topAcc, '按账户数算，大户');
  share('all', '全部账户', all, '按账户数算，所有人');
  if (taker && taker.length) {
    const v = taker.at(-1).v;
    const w = v / (1 + v);
    out.push({ key: 'taker', name: '主动买卖', value: sideText(w, '买', '卖'), sub: '最近一个完整小时', share: w, dir: w >= 0.53 ? 'up' : w <= 0.47 ? 'down' : '', read: w >= 0.53 ? '主动买的更急' : w <= 0.47 ? '主动卖的更急' : '买卖差不多' });
  }
  if (oi && oi.length) {
    const now = oi.at(-1);
    const old = at(oi, now.t - 24 * HOUR);
    if (old) {
      const d = now.v / old.v - 1;
      out.push({ key: 'oi', name: '合约持仓量', value: `${pp(d)}%`, sub: '24 小时变化', dir: '', read: d >= 0.05 ? '有新资金进场，波动可能变大' : d <= -0.05 ? '有人在平仓离场' : '变化不大' });
    }
  }
  return out;
}

/** 大户和散户站在相反两边时单独说一句 */
export function crowdNote(topPos, all) {
  if (!topPos?.length || !all?.length) return '';
  const a = topPos.at(-1).v;
  const b = all.at(-1).v;
  if (a >= 0.55 && b <= 0.45) return '大户偏多，散户偏空，两边相反。';
  if (a <= 0.45 && b >= 0.55) return '大户偏空，散户偏多，两边相反。';
  return '';
}
