/**
 * EMA 7/21/56 排列趋势，4 小时（待观察）和 15 分钟（回测亏损）共用一套规则。只看已收盘 K 线。
 * 7/21/56 刚排开时给试多 / 试空，之后一直拿着，排列散开就提示离场。99/169 只显示，不当条件。
 */
const H4 = 4 * 3600 * 1000;
export const M15 = 15 * 60 * 1000;

function ema(values, n) {
  const k = 2 / (n + 1);
  let e = values[0];
  return values.map((v, i) => { e = i ? v * k + e * (1 - k) : v; return e; });
}

/** state：entry 刚排开 / hold 持有中 / exit 刚散开 / none 没有排列 */
export function evaluateEmaTrend(rows, now = Date.now(), barMs = H4) {
  const bars = (rows || []).filter((r) => +r[0] + barMs <= now);
  const n = bars.length;
  if (n < 200) return null;
  const close = bars.map((r) => +r[4]);
  const [e7, e21, e56, e99, e169] = [7, 21, 56, 99, 169].map((p) => ema(close, p));
  const side = (i) => (e7[i] > e21[i] && e21[i] > e56[i] ? 1 : e7[i] < e21[i] && e21[i] < e56[i] ? -1 : 0);
  const i = n - 1;
  const dir = side(i);
  const last = close[i];
  const longLines = [e99, e169].map((e, k) => ({ period: k ? 169 : 99, value: e[i], above: last > e[i] }));
  const base = { dir, longLines, close: last, barTime: +bars[i][0] };
  // 对侧直接翻转也算上一笔离场，但新方向更重要，按新信号显示
  if (!dir) {
    const was = side(i - 1);
    return { ...base, state: was ? 'exit' : 'none', was };
  }
  let start = i;
  while (start > 0 && side(start - 1) === dir) start -= 1;
  // 进场价 = 排开那根收盘后的下一根开盘；刚排开时下一根还没走完，用收盘价代替
  const entry = start < i ? +bars[start + 1][1] : last;
  return { ...base, state: start === i ? 'entry' : 'hold', since: +bars[start][0] + barMs, entry, move: dir * (last / entry - 1), bars: i - start };
}

export function trendLabel(t, note = '待观察') {
  if (!t) return '没读到';
  const w = t.dir === 1 ? '多' : '空';
  if (t.state === 'entry') return `试${w}（${note}）`;
  if (t.state === 'hold') return `持${w}中（${note}）`;
  if (t.state === 'exit') return `${t.was === 1 ? '多' : '空'}单离场`;
  return '不开';
}
