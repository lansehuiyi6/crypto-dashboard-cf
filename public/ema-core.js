/**
 * EMA 纯计算（浏览器 / Worker 共用）
 */
export const STRATEGY_SYMBOLS = {
  BTC: 'BTCUSDT',
  ETH: 'ETHUSDT',
  BNB: 'BNBUSDT',
  SOL: 'SOLUSDT',
  XRP: 'XRPUSDT',
  XAU: 'XAUUSDT',
};

const RSI_PERIOD = 6;
const RSI_MAX = 65;
const RSI_MIN = 30;
const STOP_PCT = 2;
const TAKE_PCT = 4;
export const INTERVAL_MS = {
  '1m': 60 * 1000,
  '5m': 5 * 60 * 1000,
  '15m': 15 * 60 * 1000,
  '1h': 60 * 60 * 1000,
  '4h': 4 * 60 * 60 * 1000,
  '1d': 24 * 60 * 60 * 1000,
  '1w': 7 * 24 * 60 * 60 * 1000,
};
const SETUP_LOOKBACK = { '1m': 20, '5m': 16, '15m': 16, '1h': 12 };
export const LTF_INTERVALS = ['1m', '5m'];
export const EXEC_INTERVALS = ['15m', '1h'];
export const HTF_INTERVALS = ['4h', '1d', '1w'];
export const BOARD_INTERVALS = [...LTF_INTERVALS, ...EXEC_INTERVALS, ...HTF_INTERVALS];

export function resampleLast(points, bucketMs) {
  const buckets = new Map();
  for (const [t, v] of points || []) {
    if (!Number.isFinite(v)) continue;
    const b = Math.floor(Number(t) / bucketMs) * bucketMs;
    buckets.set(b, v);
  }
  return [...buckets.entries()].sort((a, b) => a[0] - b[0]);
}

function forwardFillSeries(points) {
  const sorted = [...(points || [])].sort((a, b) => a[0] - b[0]);
  const out = [];
  let last = null;
  for (const [t, v] of sorted) {
    if (Number.isFinite(v)) last = v;
    if (last != null) out.push([t, last]);
  }
  return out;
}

/** 在时间轴上取 ≤t 的最近市值，减少 CG 采样不对齐导致的空窗 */
function lookupAsOf(sortedPairs, t) {
  if (!sortedPairs.length) return null;
  let lo = 0;
  let hi = sortedPairs.length - 1;
  if (t < sortedPairs[0][0]) return null;
  if (t >= sortedPairs[hi][0]) return sortedPairs[hi][1];
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const mt = sortedPairs[mid][0];
    if (mt === t) return sortedPairs[mid][1];
    if (mt < t) lo = mid + 1;
    else hi = mid - 1;
  }
  return hi >= 0 ? sortedPairs[hi][1] : null;
}

export function toDominanceKlines(tetherMc, btcMc, ethMc, bucketMs, scaleTo) {
  const tR = resampleLast(tetherMc, bucketMs);
  const bR = forwardFillSeries(resampleLast(btcMc, bucketMs));
  const eR = forwardFillSeries(resampleLast(ethMc, bucketMs));
  const rows = [];
  for (const [t, usdt] of tR) {
    const btc = lookupAsOf(bR, t);
    const eth = lookupAsOf(eR, t);
    if (!btc || !eth || !usdt) continue;
    const proxy = (100 * usdt) / (usdt + btc + eth);
    rows.push([t, proxy]);
  }
  if (!rows.length) return [];
  const last = rows[rows.length - 1][1];
  const scale = Number.isFinite(scaleTo) && last > 0 ? scaleTo / last : 1;
  return rows.map(([t, p]) => {
    const c = p * scale;
    return [t, c, c, c, c, 0];
  });
}

function calcEMA(closes, period) {
  if (!closes || closes.length < period) return null;
  const k = 2 / (period + 1);
  let ema = 0;
  for (let i = 0; i < period; i++) ema += closes[i];
  ema /= period;
  const out = new Array(period - 1).fill(null);
  out.push(ema);
  for (let i = period; i < closes.length; i++) {
    ema = closes[i] * k + ema * (1 - k);
    out.push(ema);
  }
  return out;
}

function calcRMA(values, period) {
  if (!values || values.length < period) return null;
  const out = new Array(values.length).fill(null);
  let sum = 0;
  for (let i = 0; i < period; i++) sum += values[i];
  let rma = sum / period;
  out[period - 1] = rma;
  for (let i = period; i < values.length; i++) {
    rma = (rma * (period - 1) + values[i]) / period;
    out[i] = rma;
  }
  return out;
}

function calcRSI(closes, period = RSI_PERIOD) {
  if (!closes || closes.length < period + 2) return null;
  const gains = [];
  const losses = [];
  for (let i = 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    gains.push(Math.max(d, 0));
    losses.push(Math.max(-d, 0));
  }
  const avgG = calcRMA(gains, period);
  const avgL = calcRMA(losses, period);
  if (!avgG || !avgL) return null;
  const rsi = new Array(closes.length).fill(null);
  for (let i = 0; i < avgG.length; i++) {
    const g = avgG[i];
    const l = avgL[i];
    if (g == null || l == null) continue;
    const rs = l === 0 ? 100 : g / l;
    rsi[i + 1] = 100 - 100 / (1 + rs);
  }
  return rsi;
}

function crossedUp(a, b, i) {
  return a[i - 1] != null && b[i - 1] != null && a[i] != null && b[i] != null
    && a[i - 1] <= b[i - 1] && a[i] > b[i];
}

function crossedDown(a, b, i) {
  return a[i - 1] != null && b[i - 1] != null && a[i] != null && b[i] != null
    && a[i - 1] >= b[i - 1] && a[i] < b[i];
}

function findLastCross(fast, slow, from) {
  for (let i = from; i >= 1; i--) {
    if (crossedUp(fast, slow, i)) return { dir: 'up', index: i };
    if (crossedDown(fast, slow, i)) return { dir: 'down', index: i };
  }
  return null;
}

function barMinutes(interval) {
  if (interval === '1m') return 1;
  if (interval === '5m') return 5;
  if (interval === '15m') return 15;
  if (interval === '1h') return 60;
  if (interval === '4h') return 240;
  if (interval === '1d') return 1440;
  if (interval === '1w') return 10080;
  return 60;
}

function formatAgo(barsAgo, interval) {
  if (barsAgo == null) return '--';
  if (barsAgo === 0) return '当前K线';
  const minutes = barsAgo * barMinutes(interval);
  if (minutes < 60) return `${minutes} 分钟前（${barsAgo}根${interval}）`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours < 48) {
    return rest
      ? `${hours}小时${rest}分前（${barsAgo}根${interval}）`
      : `${hours} 小时前（${barsAgo}根${interval}）`;
  }
  const days = Math.floor(hours / 24);
  return `${days} 天前（${barsAgo}根${interval}）`;
}

/** pandas ewm(alpha=…, adjust=False).mean() — first finite value is the seed */
function calcEwmAlpha(values, alpha) {
  if (!values || !values.length) return null;
  const a = Math.min(Math.max(Number(alpha) || 0, 0), 1);
  const out = new Array(values.length).fill(null);
  let prev = null;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (!Number.isFinite(v)) continue;
    if (prev == null) prev = v;
    else prev = a * v + (1 - a) * prev;
    out[i] = prev;
  }
  return out;
}

/** pandas ewm(span=…, adjust=False).mean() */
function calcEwmSpan(values, span) {
  const s = Math.max(Number(span) || 1, 1);
  return calcEwmAlpha(values, 2 / (s + 1));
}

/** pandas ewm(..., min_periods=N)：前 N-1 根输出为空 */
function calcEwmSpanMinPeriods(values, span, minPeriods) {
  const raw = calcEwmSpan(values, span);
  if (!raw) return null;
  const mp = Math.max(intParam(minPeriods, 0), 0);
  if (mp <= 1) return raw;
  const out = raw.slice();
  for (let i = 0; i < Math.min(mp - 1, out.length); i++) out[i] = null;
  return out;
}

function rollingExtremum(values, period, mode) {
  const n = values.length;
  const out = new Array(n).fill(null);
  const p = Math.max(Number(period) || 1, 1);
  for (let i = p - 1; i < n; i++) {
    let ext = mode === 'max' ? -Infinity : Infinity;
    let ok = true;
    for (let j = i - p + 1; j <= i; j++) {
      const v = values[j];
      if (!Number.isFinite(v)) {
        ok = false;
        break;
      }
      ext = mode === 'max' ? Math.max(ext, v) : Math.min(ext, v);
    }
    out[i] = ok ? ext : null;
  }
  return out;
}

function findLastTrue(flags, from) {
  for (let i = from; i >= 0; i--) {
    if (flags[i]) return i;
  }
  return null;
}

/**
 * MACD + KDJ Signal
 * Buy when MACD hist > 0 and DIF > DEA; exit when K, D, J are all above overbought.
 * EWM 对齐 pandas ewm(..., adjust=False)，与看板 EMA 过滤里的 SMA 种子 MACD 不同。
 */
export function evaluateMacdKdjSignal(klines, coin = '', opts = {}) {
  const interval = opts.interval || '1h';
  const macdFast = Math.max(intParam(opts.macd_fast, 12), 1);
  const macdSlow = Math.max(intParam(opts.macd_slow, 26), 1);
  const macdSignal = Math.max(intParam(opts.macd_signal, 9), 1);
  const kdjN = Math.max(intParam(opts.kdj_n, 9), 1);
  const kdjKSmooth = Math.max(intParam(opts.kdj_k_smooth, 3), 1);
  const kdjDSmooth = Math.max(intParam(opts.kdj_d_smooth, 3), 1);
  const overbought = Number.isFinite(Number(opts.overbought)) ? Number(opts.overbought) : 80;

  if (!klines || klines.length < Math.max(macdSlow + macdSignal, kdjN) + 5) return null;

  const n = klines.length;
  const closes = new Array(n);
  const highs = new Array(n);
  const lows = new Array(n);
  const times = new Array(n);
  for (let i = 0; i < n; i++) {
    const k = klines[i];
    times[i] = Array.isArray(k) ? Number(k[0]) : Number(k.t || 0);
    highs[i] = Array.isArray(k) ? Number(k[2]) : Number(k.h);
    lows[i] = Array.isArray(k) ? Number(k[3]) : Number(k.l);
    closes[i] = Array.isArray(k) ? Number(k[4]) : Number(k.c ?? k.close);
  }

  const emaFast = calcEwmSpan(closes, macdFast);
  const emaSlow = calcEwmSpan(closes, macdSlow);
  if (!emaFast || !emaSlow) return null;

  const dif = emaFast.map((v, i) => (v == null || emaSlow[i] == null ? null : v - emaSlow[i]));
  // Seed DEA only after DIF is available: compact then align (matches typical MACD pipeline)
  const firstDif = dif.findIndex((v) => v != null);
  if (firstDif < 0) return null;
  const difCompact = dif.slice(firstDif);
  const deaCompact = calcEwmSpan(difCompact, macdSignal);
  const dea = new Array(n).fill(null);
  if (deaCompact) {
    for (let j = 0; j < deaCompact.length; j++) dea[firstDif + j] = deaCompact[j];
  }
  const hist = dif.map((v, i) => (v == null || dea[i] == null ? null : (v - dea[i]) * 2));

  const lowest = rollingExtremum(lows, kdjN, 'min');
  const highest = rollingExtremum(highs, kdjN, 'max');
  const rsv = new Array(n);
  for (let i = 0; i < n; i++) {
    if (lowest[i] == null || highest[i] == null || !Number.isFinite(closes[i])) {
      rsv[i] = 50; // pandas: NaN.fillna(50) including warmup bars
      continue;
    }
    const range = highest[i] - lowest[i];
    rsv[i] = range === 0 ? 50 : ((closes[i] - lowest[i]) / range) * 100;
  }
  const rsvSeries = rsv;
  const kArr = calcEwmAlpha(rsvSeries, 1 / kdjKSmooth);
  const kForD = (kArr || []).map((v) => (v == null ? NaN : v));
  const dArr = calcEwmAlpha(kForD, 1 / kdjDSmooth);
  const jArr = new Array(n).fill(null);
  for (let i = 0; i < n; i++) {
    if (kArr?.[i] == null || dArr?.[i] == null) continue;
    jArr[i] = 3 * kArr[i] - 2 * dArr[i];
  }

  const buyZone = new Array(n).fill(false);
  const sellZone = new Array(n).fill(false);
  const buyEdge = new Array(n).fill(false);
  const sellEdge = new Array(n).fill(false);
  for (let i = 0; i < n; i++) {
    const bz = hist[i] != null && dif[i] != null && dea[i] != null
      && hist[i] > 0 && dif[i] > dea[i];
    const sz = kArr?.[i] != null && dArr?.[i] != null && jArr[i] != null
      && kArr[i] > overbought && dArr[i] > overbought && jArr[i] > overbought;
    buyZone[i] = !!bz;
    sellZone[i] = !!sz;
    const prevBuy = i > 0 ? buyZone[i - 1] : false;
    const prevSell = i > 0 ? sellZone[i - 1] : false;
    buyEdge[i] = buyZone[i] && !prevBuy;
    sellEdge[i] = sellZone[i] && !prevSell;
  }

  const i = n - 1;
  if (hist[i] == null || dif[i] == null || dea[i] == null || kArr?.[i] == null || dArr?.[i] == null || jArr[i] == null) {
    return null;
  }

  let prevIdx = null;
  for (let j = i - 1; j >= 0; j--) {
    if (hist[j] != null && dif[j] != null && dea[j] != null) {
      prevIdx = j;
      break;
    }
  }
  const histSpark = [];
  for (let j = Math.max(0, n - 16); j < n; j++) {
    if (hist[j] != null) histSpark.push(hist[j]);
  }

  const macdBull = buyZone[i];
  const overboughtNow = sellZone[i];
  let state = 'watch';
  let stateLabel = '观望';
  if (buyEdge[i]) {
    state = 'entry';
    stateLabel = '入场边沿';
  } else if (sellEdge[i]) {
    state = 'exit';
    stateLabel = '离场边沿';
  } else if (overboughtNow) {
    // 超买离场条件优先于 MACD 多头持有（可同时成立）
    state = 'overbought';
    stateLabel = '超买区';
  } else if (macdBull) {
    state = 'hold';
    stateLabel = '多头动能区';
  }

  const lastBuyIdx = findLastTrue(buyEdge, i);
  const lastSellIdx = findLastTrue(sellEdge, i);
  const lastBuy = lastBuyIdx == null ? null : {
    barsAgo: i - lastBuyIdx,
    timeAgoText: formatAgo(i - lastBuyIdx, interval),
    time: times[lastBuyIdx] || null,
    price: lows[lastBuyIdx] * 0.995,
  };
  const lastSell = lastSellIdx == null ? null : {
    barsAgo: i - lastSellIdx,
    timeAgoText: formatAgo(i - lastSellIdx, interval),
    time: times[lastSellIdx] || null,
    price: highs[lastSellIdx] * 1.005,
  };

  return {
    coin,
    interval,
    name: 'MACD + KDJ Signal',
    ready: true,
    macdBull,
    overbought: overboughtNow,
    buyZone: macdBull,
    sellZone: overboughtNow,
    buyEdge: buyEdge[i],
    sellEdge: sellEdge[i],
    state,
    stateLabel,
    dif: dif[i],
    dea: dea[i],
    hist: hist[i],
    histPrev: prevIdx != null ? hist[prevIdx] : null,
    difPrev: prevIdx != null ? dif[prevIdx] : null,
    deaPrev: prevIdx != null ? dea[prevIdx] : null,
    histSpark,
    k: kArr[i],
    d: dArr[i],
    j: jArr[i],
    overboughtLevel: overbought,
    lastBuy,
    lastSell,
    params: {
      macd_fast: macdFast,
      macd_slow: macdSlow,
      macd_signal: macdSignal,
      kdj_n: kdjN,
      kdj_k_smooth: kdjKSmooth,
      kdj_d_smooth: kdjDSmooth,
      overbought,
    },
  };
}

function intParam(v, fallback) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : fallback;
}

function clampInt(v, lo, hi, fallback) {
  const n = intParam(v, fallback);
  if (!Number.isFinite(n)) return fallback;
  if (n < lo) return lo;
  if (n > hi) return hi;
  return n;
}

/**
 * 执行周期 MACD+KDJ + 4h/1d 背景：顺势入场 / 逆势试多 / 离场；1d 只作文案环境。
 */
export function annotateMacdKdjContext(mk, htf4h, htf1d) {
  if (!mk) return null;
  const h4 = htf4h && htf4h.ready ? htf4h : null;
  const d1 = htf1d && htf1d.ready ? htf1d : null;
  const htfBull = !!(h4 && h4.macdBull);
  const htfBear = !!(h4 && !h4.macdBull);
  const htfOb = !!(h4 && h4.overbought);
  const dBull = !!(d1 && d1.macdBull);
  const dOb = !!(d1 && d1.overbought);

  let action = mk.state;
  let actionLabel = mk.stateLabel;
  let bias = 'neutral';
  let reason = '仅看本周期 MACD+KDJ';

  if (mk.buyEdge) {
    if (htfBull) {
      action = 'entry';
      actionLabel = '顺势入场';
      bias = 'with';
      reason = '本周期入场边沿，且 4h MACD 多头（hist>0 且 DIF>DEA）';
    } else if (htfBear) {
      action = 'counter';
      actionLabel = '逆势试多';
      bias = 'against';
      reason = '本周期入场边沿，但 4h MACD 偏空，降权/轻仓';
    } else {
      action = 'entry';
      actionLabel = '入场边沿';
      reason = '本周期入场边沿；4h 背景未就绪';
    }
  } else if (mk.sellEdge) {
    action = 'exit';
    actionLabel = '离场边沿';
    bias = htfOb ? 'with' : 'neutral';
    reason = htfOb
      ? '本周期 KDJ 三线突破超买，4h 亦超买，优先减仓/了结'
      : '本周期 KDJ 三线突破超买（Long Exit），非反手做空';
  } else if (mk.overbought) {
    action = 'overbought';
    actionLabel = '超买区';
    reason = 'KDJ 三线仍在超买，等待离场边沿或回落（优先于 MACD 持有）';
  } else if (mk.buyZone) {
    action = 'hold';
    if (htfBull) {
      actionLabel = '多头动能区·顺势';
      bias = 'with';
      reason = '本周期仍在 MACD 多头区，4h 同向';
    } else if (htfBear) {
      actionLabel = '多头动能区·逆势';
      bias = 'against';
      reason = '本周期仍在 MACD 多头区，但 4h 偏空，留意离场';
    } else {
      actionLabel = '多头动能区';
    }
  }

  const bg4Label = !h4 ? '4h--' : htfOb ? '4h超买' : htfBull ? '4h多头' : '4h空头';
  const bg1Label = !d1 ? '1d--' : dOb ? '1d超买' : dBull ? '1d多头' : '1d空头';
  const envNote = d1
    ? (dOb && dBull ? '日线多头但KDJ超买' : dBull ? '日线多头环境' : '日线空头环境')
    : '日线背景未就绪';

  return {
    ...mk,
    action,
    actionLabel,
    bias,
    reason,
    bg4Label,
    bg1Label,
    envNote,
    htf4h: h4,
    htf1d: d1,
  };
}

function fmtUsd(n, price) {
  if (!Number.isFinite(n)) return '--';
  if (price >= 1000) return '$' + Math.round(n).toLocaleString('en-US');
  if (price >= 100) return '$' + n.toFixed(0);
  if (price >= 1) return '$' + n.toFixed(2);
  return '$' + n.toFixed(4);
}

function fmtPctVal(n) {
  if (!Number.isFinite(n)) return '--';
  return n.toFixed(2) + '%';
}

function macdStrongThreshold(close) {
  return Math.max(Math.abs(close) * 0.00005, 1e-8);
}

/** 排列顺序 + EMA7/21 最近一次金叉或死叉。不改 trend / 开仓。 */
function describeEmaShape(d7, d21, d56, ema7, ema21, i, interval) {
  const strictLong = d7 > d21 && d21 > d56;
  const strictShort = d7 < d21 && d21 < d56;
  const bothAbove = d7 > d56 && d21 > d56;
  const bothBelow = d7 < d56 && d21 < d56;
  let stack = 'mixed';
  let stackLabel = '均线纠缠';
  let order = '7、21、56 没有排开';
  if (strictLong) {
    stack = 'long';
    stackLabel = '多头排列';
    order = '7>21>56';
  } else if (strictShort) {
    stack = 'short';
    stackLabel = '空头排列';
    order = '7<21<56';
  } else if (bothAbove && d21 > d7) {
    stack = 'long';
    stackLabel = '多头排列';
    order = '21>7>56';
  } else if (bothBelow && d7 > d21) {
    stack = 'short';
    stackLabel = '空头排列';
    order = '21<7<56';
  } else if (d7 > d21) {
    stackLabel = '7在21上';
    order = emaOrderHighToLow(d7, d21, d56);
  } else if (d7 < d21) {
    stackLabel = '7在21下';
    order = emaOrderHighToLow(d7, d21, d56);
  } else {
    order = emaOrderHighToLow(d7, d21, d56);
  }
  const raw = findLastCross(ema7, ema21, i);
  const cross21 = raw ? {
    dir: raw.dir,
    label: raw.dir === 'up' ? '金叉7/21' : '死叉7/21',
    barsAgo: i - raw.index,
    timeAgoText: formatAgo(i - raw.index, interval),
  } : null;
  return { stack, stackLabel, order, cross21 };
}

function partialEmaShape(klines, interval) {
  const closes = (klines || []).map((k) => (Array.isArray(k) ? Number(k[4]) : Number(k.c ?? k.close)));
  if (closes.length < 21) return null;
  const ema7 = calcEMA(closes, 7);
  const ema21 = calcEMA(closes, 21);
  if (!ema7 || !ema21) return null;
  const i = closes.length - 1;
  const d7 = ema7[i];
  const d21 = ema21[i];
  if (d7 == null || d21 == null) return null;
  const raw = findLastCross(ema7, ema21, i);
  const cross21 = raw ? {
    dir: raw.dir,
    label: raw.dir === 'up' ? '金叉7/21' : '死叉7/21',
    barsAgo: i - raw.index,
    timeAgoText: formatAgo(i - raw.index, interval),
  } : null;
  let stackLabel = '均线纠缠';
  let order = '7=21';
  if (d7 > d21) {
    stackLabel = '7在21上';
    order = '7>21';
  } else if (d7 < d21) {
    stackLabel = '7在21下';
    order = '7<21';
  }
  return { stack: 'mixed', stackLabel, order, cross21, note: '56还不够' };
}

function emaOrderHighToLow(d7, d21, d56) {
  const items = [
    { k: '7', v: d7 },
    { k: '21', v: d21 },
    { k: '56', v: d56 },
  ].sort((a, b) => (b.v - a.v) || (a.k < b.k ? -1 : 1));
  let text = items[0].k;
  for (let n = 1; n < items.length; n++) {
    text += (items[n].v === items[n - 1].v ? '=' : '>') + items[n].k;
  }
  return text;
}

export function evaluateEmaTrendStrategy(klines, coin = '', opts = {}) {
  const interval = opts.interval || '1h';
  const valueKind = opts.valueKind || 'usd';
  const inverse = !!opts.inverse;
  const fmtVal = (n, ref) => (valueKind === 'pct' ? fmtPctVal(n) : fmtUsd(n, ref));

  const closes = (klines || []).map((k) => (Array.isArray(k) ? Number(k[4]) : Number(k.c ?? k.close)));
  const times = (klines || []).map((k) => (Array.isArray(k) ? Number(k[0]) : Number(k.t || 0)));
  if (closes.length < 80) return null;

  const ema7 = calcEMA(closes, 7);
  const ema21 = calcEMA(closes, 21);
  const ema56 = calcEMA(closes, 56);
  const rsi = calcRSI(closes, RSI_PERIOD);
  const ema12 = calcEMA(closes, 12);
  const ema26 = calcEMA(closes, 26);
  if (!ema7 || !ema21 || !ema56 || !ema12 || !ema26 || !rsi) return null;

  const dif = ema12.map((v, i) => (v == null || ema26[i] == null ? null : v - ema26[i]));
  const firstDif = dif.findIndex((v) => v != null);
  const difCompact = firstDif >= 0 ? dif.slice(firstDif) : [];
  const deaCompact = calcEMA(difCompact, 9);
  const deaAligned = new Array(dif.length).fill(null);
  if (deaCompact && firstDif >= 0) {
    for (let j = 0; j < deaCompact.length; j++) deaAligned[firstDif + j] = deaCompact[j];
  }

  const i = closes.length - 1;
  const close = closes[i];
  const d7 = ema7[i];
  const d21 = ema21[i];
  const d56 = ema56[i];
  const difNow = dif[i];
  const deaNow = deaAligned[i];
  const rsiNow = rsi[i];
  if ([close, d7, d21, d56, difNow, rsiNow].some((v) => v == null)) return null;

  const macdDiff = Math.abs(difNow - (deaNow ?? 0));
  const macdAboveZero = difNow > 0;
  const macdBelowZero = difNow < 0;
  const strongLong = macdDiff > macdStrongThreshold(close) && difNow > (deaNow ?? 0);
  const strongShort = macdDiff > macdStrongThreshold(close) && difNow < (deaNow ?? 0);
  const emaAllAbove = d7 > d56 && d21 > d56;
  const emaAllBelow = d7 < d56 && d21 < d56;

  const last = findLastCross(ema7, ema56, i);
  const lastSignal = last ? {
    dir: last.dir,
    label: last.dir === 'up' ? '上穿56' : '下穿56',
    barsAgo: i - last.index,
    timeAgoText: formatAgo(i - last.index, interval),
    time: times[last.index] || null,
    price: closes[last.index],
    priceText: fmtVal(closes[last.index], close),
    held: false,
  } : {
    dir: d7 > d56 ? 'up' : 'down',
    label: d7 > d56 ? '上穿后维持' : '下穿后维持',
    barsAgo: null,
    timeAgoText: `近${closes.length}根内未再交叉`,
    time: null,
    price: close,
    priceText: fmtVal(close, close),
    held: true,
  };

  const lookback = SETUP_LOOKBACK[interval] || 12;
  const recentUp = lastSignal && lastSignal.dir === 'up' && lastSignal.barsAgo <= lookback;
  const recentDown = lastSignal && lastSignal.dir === 'down' && lastSignal.barsAgo <= lookback;
  const longSetup = recentUp && close > d56 && macdAboveZero && (strongLong || rsiNow < RSI_MAX);
  const shortSetup = recentDown && close < d56 && macdBelowZero && (strongShort || rsiNow > RSI_MIN);

  let setup = 'watch';
  let setupLabel = '观望';
  if (longSetup && !shortSetup) {
    setup = 'long';
    setupLabel = lastSignal.barsAgo === 0 ? '做多' : `做多（${lastSignal.timeAgoText}上穿）`;
  } else if (shortSetup && !longSetup) {
    setup = 'short';
    setupLabel = lastSignal.barsAgo === 0 ? '做空' : `做空（${lastSignal.timeAgoText}下穿）`;
  }

  let trend = 'mixed';
  let trendLabel = '均线纠缠';
  if (emaAllAbove) {
    trend = 'long';
    trendLabel = '多头排列 7/21>56';
  } else if (emaAllBelow) {
    trend = 'short';
    trendLabel = '空头排列 7/21<56';
  }

  const emaShape = describeEmaShape(d7, d21, d56, ema7, ema21, i, interval);

  const stopLoss = setup === 'short' ? close * (1 + STOP_PCT / 100) : close * (1 - STOP_PCT / 100);
  const takeProfit = setup === 'short' ? close * (1 - TAKE_PCT / 100) : close * (1 + TAKE_PCT / 100);

  let cryptoBias = null;
  let cryptoBiasLabel = null;
  if (inverse && lastSignal) {
    if (lastSignal.dir === 'up') {
      cryptoBias = 'risk-off';
      cryptoBiasLabel = 'USDT.D 上穿 · 对 BTC/ETH 偏空';
    } else {
      cryptoBias = 'risk-on';
      cryptoBiasLabel = 'USDT.D 下穿 · 对 BTC/ETH 偏多';
    }
  }

  return {
    coin,
    interval,
    price: close,
    priceText: fmtVal(close, close),
    ema7: d7,
    ema21: d21,
    ema56: d56,
    rsi6: rsiNow,
    macdDif: difNow,
    macdDea: deaNow,
    macdAboveZero,
    trend,
    trendLabel,
    emaShape,
    setup,
    setupLabel,
    lastSignal,
    filters: {
      macdZero: macdAboveZero,
      rsi6: rsiNow,
      rsiOkLong: rsiNow < RSI_MAX,
      rsiOkShort: rsiNow > RSI_MIN,
      macdStrong: strongLong || strongShort,
    },
    stopLoss,
    takeProfit,
    stopText: fmtVal(stopLoss, close),
    tpText: fmtVal(takeProfit, close),
    inverse,
    cryptoBias,
    cryptoBiasLabel,
    approx: !!opts.approx,
    crossCandidate: !!(recentUp || recentDown),
    crossCandidateLabel: recentUp ? '上穿56候选' : recentDown ? '下穿56候选' : '',
  };
}

function rollingSma(values, period, i) {
  if (i < period - 1) return null;
  let s = 0;
  for (let j = i - period + 1; j <= i; j++) {
    if (!Number.isFinite(values[j])) return null;
    s += values[j];
  }
  return s / period;
}

function barsSinceTrue(flags, i) {
  for (let j = i; j >= 0; j--) {
    if (flags[j]) return i - j;
  }
  return null;
}

/**
 * AlphaTrend：ATR 通道 + MFI 体制过滤。
 * 用作方向开关，不单独当开仓理由。默认 multiplier=1.5（加密比 1.0 少抖）。
 */
export function evaluateAlphaTrend(klines, coin = '', opts = {}) {
  const period = opts.period || 14;
  const multiplier = opts.multiplier == null ? 1.5 : Number(opts.multiplier);
  const interval = opts.interval || '1h';
  if (!klines || klines.length < period + 5) return null;

  const n = klines.length;
  const high = new Array(n);
  const low = new Array(n);
  const close = new Array(n);
  const vol = new Array(n);
  for (let i = 0; i < n; i++) {
    const k = klines[i];
    high[i] = Array.isArray(k) ? Number(k[2]) : Number(k.h);
    low[i] = Array.isArray(k) ? Number(k[3]) : Number(k.l);
    close[i] = Array.isArray(k) ? Number(k[4]) : Number(k.c);
    vol[i] = Array.isArray(k) ? Number(k[5]) : Number(k.v || 0);
  }

  const tr = new Array(n).fill(null);
  const gain = new Array(n).fill(0);
  const loss = new Array(n).fill(0);
  const typical = new Array(n);
  for (let i = 0; i < n; i++) {
    typical[i] = (high[i] + low[i] + close[i]) / 3;
    if (i === 0) {
      tr[i] = high[i] - low[i];
      continue;
    }
    tr[i] = Math.max(high[i] - low[i], Math.abs(high[i] - close[i - 1]), Math.abs(low[i] - close[i - 1]));
    const d = close[i] - close[i - 1];
    gain[i] = Math.max(d, 0);
    loss[i] = Math.max(-d, 0);
  }

  const alpha = new Array(n).fill(null);
  let prevAlpha = null;
  const buyCross = new Array(n).fill(false);
  const sellCross = new Array(n).fill(false);

  for (let i = 0; i < n; i++) {
    const atr = rollingSma(tr, period, i);
    if (atr == null) continue;
    const avgG = rollingSma(gain, period, i);
    const avgL = rollingSma(loss, period, i);
    const rsi = avgL === 0 ? 100 : (avgG == null || avgL == null ? null : 100 - 100 / (1 + avgG / avgL));

    let posMf = 0;
    let negMf = 0;
    let mfiReady = i >= period;
    if (mfiReady) {
      for (let j = i - period + 1; j <= i; j++) {
        if (j === 0) continue;
        const flow = typical[j] * (vol[j] || 0);
        if (typical[j] > typical[j - 1]) posMf += flow;
        else if (typical[j] < typical[j - 1]) negMf += flow;
      }
    }
    const mfi = !mfiReady ? null : (negMf === 0 ? 100 : 100 - 100 / (1 + posMf / negMf));
    const regime = mfi != null ? mfi >= 50 : (rsi != null ? rsi >= 50 : false);

    const upT = low[i] - atr * multiplier;
    const downT = high[i] + atr * multiplier;
    let a;
    if (prevAlpha == null) {
      a = regime ? upT : downT;
    } else if (regime) {
      a = upT < prevAlpha ? prevAlpha : upT;
    } else {
      a = downT > prevAlpha ? prevAlpha : downT;
    }
    alpha[i] = a;
    prevAlpha = a;

    if (i >= 3 && alpha[i - 1] != null && alpha[i - 2] != null && alpha[i - 3] != null) {
      buyCross[i] = alpha[i] > alpha[i - 2] && alpha[i - 1] <= alpha[i - 3];
      sellCross[i] = alpha[i] < alpha[i - 2] && alpha[i - 1] >= alpha[i - 3];
    }
  }

  const i = n - 1;
  if (alpha[i] == null || alpha[i - 2] == null) return null;
  const bull = alpha[i] > alpha[i - 2];
  const bear = alpha[i] < alpha[i - 2];

  const k1 = barsSinceTrue(buyCross, i);
  const k2 = barsSinceTrue(sellCross, i);
  const o1 = i > 0 ? barsSinceTrue(buyCross, i - 1) : null;
  const o2 = i > 0 ? barsSinceTrue(sellCross, i - 1) : null;
  const buyEvent = buyCross[i] && (k2 == null || o1 == null || o1 > k2);
  const sellEvent = sellCross[i] && (k1 == null || o2 == null || o2 > k1);

  let lastBuy = null;
  let lastSell = null;
  for (let j = i; j >= period; j--) {
    if (lastBuy == null && buyCross[j]) lastBuy = i - j;
    if (lastSell == null && sellCross[j]) lastSell = i - j;
    if (lastBuy != null && lastSell != null) break;
  }

  return {
    coin,
    interval,
    multiplier,
    alpha: alpha[i],
    alpha2: alpha[i - 2],
    bull,
    bear,
    color: bull ? 'green' : 'red',
    stateLabel: bull ? 'AT多' : bear ? 'AT空' : 'AT中性',
    buyEvent,
    sellEvent,
    lastBuyAgo: lastBuy,
    lastSellAgo: lastSell,
    lastEventLabel: buyEvent
      ? 'Potential BUY'
      : sellEvent
        ? 'Potential SELL'
        : (lastBuy != null && (lastSell == null || lastBuy < lastSell)
          ? `上次BUY ${formatAgo(lastBuy, interval)}`
          : lastSell != null
            ? `上次SELL ${formatAgo(lastSell, interval)}`
            : '无交叉'),
  };
}

function applyBollWidth(base, at, bb) {
  if (!bb) return base;

  const squeeze = bb.width === 'squeeze';
  const expand = bb.width === 'expand';
  const alignedLong = base.dir === 'long';
  const alignedShort = base.dir === 'short';
  const atLongWait = at && at.bull && base.dir === 'watch';
  const atShortWait = at && at.bear && base.dir === 'watch';

  if (squeeze && (alignedLong || alignedShort)) {
    return {
      dir: 'watch',
      label: '闭口暂缓',
      reason: `${bb.widthLabel}，新趋势多半还没开始，即使 EMA/AT 同向也不追。等突然开口再顺着 ${alignedLong ? '多' : '空'}`,
    };
  }
  if (expand && alignedLong) {
    const walk = bb.walkUpper || bb.zone === 'upper' || bb.zone === 'above';
    return {
      dir: 'long',
      label: '开口共振做多',
      reason: `${bb.widthLabel}像新趋势启动，AT+EMA 同向多${walk ? '，且价格沿上轨' : ''}。顺势不摸头`,
    };
  }
  if (expand && alignedShort) {
    const walk = bb.walkLower || bb.zone === 'lower' || bb.zone === 'below';
    return {
      dir: 'short',
      label: '开口共振做空',
      reason: `${bb.widthLabel}像新趋势启动，AT+EMA 同向空${walk ? '，且价格沿下轨' : ''}。顺势不抄底`,
    };
  }
  if (expand && atLongWait) {
    return {
      dir: 'watch',
      label: '开口·等EMA多',
      reason: `${bb.widthLabel}有利开多，AT 已允许多，还差 EMA 过滤做多`,
    };
  }
  if (expand && atShortWait) {
    return {
      dir: 'watch',
      label: '开口·等EMA空',
      reason: `${bb.widthLabel}有利开空，AT 已允许空，还差 EMA 过滤做空`,
    };
  }
  if (bb.width === 'stable' && (alignedLong || alignedShort)) {
    return {
      ...base,
      label: alignedLong ? '震荡环境做多' : '震荡环境做空',
      reason: `${base.reason}。但${bb.widthLabel}，更像摆动不是新趋势，仓位宜轻，按中轨思路`,
    };
  }
  return base;
}

function applyBollMid(base, at, bb, bm) {
  if (!bm) return base;
  const midLong = bm.setup === 'long';
  const midShort = bm.setup === 'short';
  if (!midLong && !midShort) return base;

  const squeeze = bb && bb.width === 'squeeze';
  const volTxt = Number.isFinite(bm.volRatio) ? `量能 ${bm.volRatio.toFixed(2)}x` : '放量';
  const midNote = `${bm.setupLabel}（${volTxt}），回中轨平、止损 1.5%`;

  if (squeeze) {
    return {
      dir: 'watch',
      label: '闭口暂缓',
      reason: base.label === '闭口暂缓'
        ? `${base.reason}。中轴已触发（${bm.setupLabel}），闭口阶段仍不追`
        : `${bb.widthLabel}，中轴虽给出${bm.setupLabel}，新趋势未开口，不追`,
    };
  }

  const withMid = (dir, label, reason) => ({
    dir,
    label: label.includes('中轴') ? label : `${label}·中轴`,
    reason: `${reason}。${midNote}`,
  });

  if (midLong && base.dir === 'long') {
    return withMid('long', base.label, base.reason);
  }
  if (midShort && base.dir === 'short') {
    return withMid('short', base.label, base.reason);
  }
  if (base.dir === 'long' || base.dir === 'short') {
    return base;
  }

  if (midLong && at && at.bear) {
    return { dir: 'watch', label: '中轴分歧', reason: `中轴做多，但 AlphaTrend ${at.stateLabel}，方向不一致先观望` };
  }
  if (midShort && at && at.bull) {
    return { dir: 'watch', label: '中轴分歧', reason: `中轴做空，但 AlphaTrend ${at.stateLabel}，方向不一致先观望` };
  }

  const emaWait = /等EMA|未过滤/.test(base.label || '');
  if (midLong && at && at.bull && (base.dir === 'watch') && emaWait) {
    return {
      dir: 'long',
      label: '中轴共振做多',
      reason: `中轴开仓触发且 AlphaTrend 允许多。EMA 过滤尚未齐，短线轻仓。${midNote}`,
    };
  }
  if (midShort && at && at.bear && (base.dir === 'watch') && emaWait) {
    return {
      dir: 'short',
      label: '中轴共振做空',
      reason: `中轴开仓触发且 AlphaTrend 允许空。EMA 过滤尚未齐，短线轻仓。${midNote}`,
    };
  }
  if (midLong && at && at.bull && base.dir === 'watch') {
    return {
      dir: 'long',
      label: '中轴共振做多',
      reason: `中轴开仓触发且 AlphaTrend 允许多。${midNote}`,
    };
  }
  if (midShort && at && at.bear && base.dir === 'watch') {
    return {
      dir: 'short',
      label: '中轴共振做空',
      reason: `中轴开仓触发且 AlphaTrend 允许空。${midNote}`,
    };
  }
  if ((midLong || midShort) && !at) {
    return {
      dir: 'watch',
      label: bm.setupLabel,
      reason: `中轴已触发，但 AlphaTrend 未就绪，不当共振开仓。${midNote}`,
    };
  }
  return base;
}

export function combineEmaAlpha(ema, at, bb, bollMid) {
  if (!ema) return null;

  let base;
  if (!at) {
    base = {
      dir: ema.setup === 'long' ? 'long' : ema.setup === 'short' ? 'short' : 'watch',
      label: ema.setupLabel || '观望',
      reason: 'AlphaTrend 未就绪，仅看 EMA 过滤开仓',
    };
  } else if (at.bull && ema.setup === 'long') {
    base = { dir: 'long', label: '共振做多', reason: 'AlphaTrend 允许多 + EMA 过滤做多' };
  } else if (at.bear && ema.setup === 'short') {
    base = { dir: 'short', label: '共振做空', reason: 'AlphaTrend 允许空 + EMA 过滤做空' };
  } else if (at.bull && ema.setup === 'short') {
    base = { dir: 'watch', label: '分歧观望', reason: 'AT 只允许多，但 EMA 过滤给出做空' };
  } else if (at.bear && ema.setup === 'long') {
    base = { dir: 'watch', label: '分歧观望', reason: 'AT 只允许空，但 EMA 过滤给出做多' };
  } else if (at.bull && ema.crossCandidate && ema.lastSignal?.dir === 'up') {
    base = { dir: 'watch', label: 'AT多·上穿未过滤', reason: '有上穿56，但 MACD/RSI 未过，不能当开仓' };
  } else if (at.bear && ema.crossCandidate && ema.lastSignal?.dir === 'down') {
    base = { dir: 'watch', label: 'AT空·下穿未过滤', reason: '有下穿56，但 MACD/RSI 未过，不能当开仓' };
  } else if (at.bull) {
    base = { dir: 'watch', label: 'AT多·等EMA', reason: '只允许做多，等 EMA 过滤做多' };
  } else if (at.bear) {
    base = { dir: 'watch', label: 'AT空·等EMA', reason: '只允许做空，等 EMA 过滤做空' };
  } else {
    base = { dir: 'watch', label: '观望', reason: 'AlphaTrend 未给出方向' };
  }

  const gated = applyBollWidth(base, at, bb);
  return applyBollMid(gated, at, bb, bollMid || ema.bollMid);
}

/**
 * 布林带 BB(20, 2)：带宽看开口/闭口/震荡，%B 看上轨/中轨/下轨。
 * 成熟用法：闭口蓄势等方向；开口顺势不摸头；宽度稳定时上轨高抛、下轨低吸。
 */
export function evaluateBollinger(klines, coin = '', opts = {}) {
  const period = opts.bbPeriod || 20;
  const k = opts.bbK == null ? 2 : Number(opts.bbK);
  const interval = opts.interval || '1h';
  if (!klines || klines.length < period + 8) return null;

  const closes = klines.map((row) => (Array.isArray(row) ? Number(row[4]) : Number(row.c)));
  const n = closes.length;
  const mid = new Array(n).fill(null);
  const upper = new Array(n).fill(null);
  const lower = new Array(n).fill(null);
  const bw = new Array(n).fill(null);
  const pctB = new Array(n).fill(null);

  for (let i = period - 1; i < n; i++) {
    let sum = 0;
    for (let j = i - period + 1; j <= i; j++) sum += closes[j];
    const m = sum / period;
    let v = 0;
    for (let j = i - period + 1; j <= i; j++) v += (closes[j] - m) ** 2;
    const sd = Math.sqrt(v / period);
    const u = m + k * sd;
    const l = m - k * sd;
    mid[i] = m;
    upper[i] = u;
    lower[i] = l;
    bw[i] = m > 0 ? (u - l) / m : null;
    pctB[i] = u !== l ? (closes[i] - l) / (u - l) : 0.5;
  }

  const i = n - 1;
  if (bw[i] == null || pctB[i] == null) return null;

  const look = Math.min(20, n - period);
  const hist = [];
  for (let j = i - look + 1; j <= i; j++) {
    if (bw[j] != null) hist.push(bw[j]);
  }
  const sorted = hist.slice().sort((a, b) => a - b);
  const q20 = sorted[Math.max(0, Math.floor(sorted.length * 0.2) - 1)] ?? bw[i];
  const q80 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.8))] ?? bw[i];
  const bw3 = bw[i - 3];
  const bw5 = bw[i - 5];
  const ch3 = bw3 ? bw[i] / bw3 - 1 : 0;
  const ch5 = bw5 ? bw[i] / bw5 - 1 : 0;

  let width = 'stable';
  let widthLabel = '宽度稳定（震荡）';
  if (bw[i] <= q20 && ch3 <= -0.08) {
    width = 'squeeze';
    widthLabel = '突然闭口';
  } else if (bw[i] <= q20) {
    width = 'squeeze';
    widthLabel = '闭口收窄';
  } else if (ch3 >= 0.18 && bw3 != null && bw3 <= q80) {
    width = 'expand';
    widthLabel = '突然开口';
  } else if (ch5 >= 0.12) {
    width = 'expand';
    widthLabel = '开口扩大';
  } else if (ch5 <= -0.12) {
    width = 'squeeze';
    widthLabel = '持续收口';
  } else if (Math.abs(ch5) < 0.08) {
    width = 'stable';
    widthLabel = '宽度稳定（震荡）';
  } else {
    width = 'stable';
    widthLabel = '带宽温和变化';
  }

  const p = pctB[i];
  let zone = 'mid';
  let zoneLabel = '中轨';
  if (p > 1.05) { zone = 'above'; zoneLabel = '上轨外'; }
  else if (p >= 0.85) { zone = 'upper'; zoneLabel = '贴上轨'; }
  else if (p >= 0.6) { zone = 'upperMid'; zoneLabel = '中上'; }
  else if (p > 0.4) { zone = 'mid'; zoneLabel = '中轨'; }
  else if (p > 0.15) { zone = 'lowerMid'; zoneLabel = '中下'; }
  else if (p >= 0) { zone = 'lower'; zoneLabel = '贴下轨'; }
  else { zone = 'below'; zoneLabel = '下轨外'; }

  const walkN = 3;
  let walkUpper = true;
  let walkLower = true;
  for (let j = i - walkN + 1; j <= i; j++) {
    if (pctB[j] == null || pctB[j] < 0.8) walkUpper = false;
    if (pctB[j] == null || pctB[j] > 0.2) walkLower = false;
  }

  const flipLook = Math.min(
    interval === '1m' ? 90 : interval === '5m' ? 48 : 24,
    Math.max(8, n - period),
  );
  let minP = Infinity;
  let maxP = -Infinity;
  let minJ = i;
  let maxJ = i;
  for (let j = i - flipLook + 1; j <= i; j++) {
    if (pctB[j] == null) continue;
    if (pctB[j] < minP) { minP = pctB[j]; minJ = j; }
    if (pctB[j] > maxP) { maxP = pctB[j]; maxJ = j; }
  }
  let flip = null;
  if (Number.isFinite(minP) && Number.isFinite(maxP) && minP <= 0.18 && maxP >= 0.82) {
    if (minJ < maxJ && p >= 0.55) flip = 'up';
    else if (maxJ < minJ && p <= 0.45) flip = 'down';
  }

  let recentSqueeze = false;
  for (let j = i - 8; j <= i - 2; j++) {
    if (j >= 0 && bw[j] != null && bw[j] <= q20) recentSqueeze = true;
  }
  const squeezeEnd = width === 'expand' && recentSqueeze;
  const expandEnd = (bw[i] >= q80 && ch3 <= -0.08)
    || (ch5 >= 0.08 && ch3 <= -0.06 && bw[i] >= q20);

  const prevP = pctB[i - 1];
  const reclaimLower = prevP != null && prevP < 0.08 && p >= 0.08 && closes[i] >= lower[i];
  const loseUpper = prevP != null && prevP > 0.92 && p <= 0.92;

  let hint = '';
  if (width === 'squeeze' && (zone === 'mid' || zone === 'upperMid' || zone === 'lowerMid')) {
    hint = '闭口蓄势，等开口方向，先不追';
  } else if (width === 'squeeze' && (zone === 'upper' || zone === 'above')) {
    hint = '闭口摸上轨，假突破风险大';
  } else if (width === 'squeeze' && (zone === 'lower' || zone === 'below')) {
    hint = '闭口探下轨，假跌破风险大';
  } else if (width === 'expand' && walkUpper) {
    hint = '开口沿上轨，顺势不摸头';
  } else if (width === 'expand' && walkLower) {
    hint = '开口沿下轨，顺势不抄底';
  } else if (width === 'expand' && (zone === 'upper' || zone === 'above')) {
    hint = '开口偏上，趋势跟随，回中轨再考虑多';
  } else if (width === 'expand' && (zone === 'lower' || zone === 'below')) {
    hint = '开口偏下，趋势跟随，反抽中轨再考虑空';
  } else if (width === 'stable' && (zone === 'upper' || zone === 'above')) {
    hint = '震荡上轨，可高抛等回中轨';
  } else if (width === 'stable' && (zone === 'lower' || zone === 'below')) {
    hint = '震荡下轨，可低吸等回中轨';
  } else if (width === 'stable') {
    hint = '带宽稳定，按中轨摆动高抛低吸';
  } else {
    hint = '观察开口方向';
  }
  if (flip === 'up') hint = 'K线从下沿走到上沿，短线反弹多。' + hint;
  else if (flip === 'down') hint = 'K线从上沿打到下沿，短线回落空。' + hint;
  if (expandEnd) hint = '阔口结束。' + hint;
  else if (squeezeEnd) hint = '收口结束、开始开口。' + hint;

  let pathLabel = '';
  if (flip === 'up') pathLabel = '下沿走到上沿↑';
  else if (flip === 'down') pathLabel = '上沿走到下沿↓';
  else if (expandEnd) pathLabel = '阔口结束';
  else if (squeezeEnd) pathLabel = '收口结束·开口';

  return {
    coin,
    interval,
    period,
    k,
    mid: mid[i],
    upper: upper[i],
    lower: lower[i],
    bandwidth: bw[i],
    bandwidthPct: bw[i] * 100,
    pctB: p,
    width,
    widthLabel,
    zone,
    zoneLabel,
    walkUpper,
    walkLower,
    flip,
    squeezeEnd,
    expandEnd,
    reclaimLower,
    loseUpper,
    pathLabel,
    hint,
    label: `${widthLabel} · ${zoneLabel}${pathLabel ? ' · ' + pathLabel : ''}`,
  };
}

/**
 * BOLL 中轴短线：中轨分界 + EMA6/12 + 快线斜率 + 放量阳/阴线。
 * 斜率按价格归一：(ema6-ema6[5])/5/close 对比 0.0009，多币种可比较。
 * 平仓脚本：跌回中轨下平多 / 升回中轨上平空；止损 1.5%。
 */
export function evaluateBollMidStrategy(klines, coin = '', opts = {}) {
  const interval = opts.interval || '1h';
  const slopeLen = 5;
  const slopeTh = opts.slopeThreshold == null ? 0.0009 : Number(opts.slopeThreshold);
  const volMult = opts.volMultiplier == null ? 1.4 : Number(opts.volMultiplier);
  const volMaLen = 15;
  if (!klines || klines.length < 40) return null;

  const n = klines.length;
  const open = klines.map((k) => (Array.isArray(k) ? Number(k[1]) : Number(k.o)));
  const high = klines.map((k) => (Array.isArray(k) ? Number(k[2]) : Number(k.h)));
  const low = klines.map((k) => (Array.isArray(k) ? Number(k[3]) : Number(k.l)));
  const close = klines.map((k) => (Array.isArray(k) ? Number(k[4]) : Number(k.c)));
  const vol = klines.map((k) => (Array.isArray(k) ? Number(k[5]) : Number(k.v || 0)));

  const emaF = calcEMA(close, 6);
  const emaS = calcEMA(close, 12);
  if (!emaF || !emaS) return null;

  const tr = new Array(n).fill(null);
  for (let i = 0; i < n; i++) {
    if (i === 0) tr[i] = high[i] - low[i];
    else tr[i] = Math.max(high[i] - low[i], Math.abs(high[i] - close[i - 1]), Math.abs(low[i] - close[i - 1]));
  }

  const longFlags = new Array(n).fill(false);
  const shortFlags = new Array(n).fill(false);

  for (let i = 20; i < n; i++) {
    let sum = 0;
    for (let j = i - 19; j <= i; j++) sum += close[j];
    const mid = sum / 20;
    if (emaF[i] == null || emaS[i] == null || emaF[i - slopeLen] == null) continue;
    const slopeAbs = (emaF[i] - emaF[i - slopeLen]) / slopeLen;
    const slopeRel = close[i] > 0 ? slopeAbs / close[i] : 0;
    let volMa = 0;
    for (let j = i - volMaLen + 1; j <= i; j++) volMa += vol[j];
    volMa /= volMaLen;
    const volBreak = volMa > 0 && vol[i] > volMa * volMult;
    const bullBar = close[i] > open[i];
    const bearBar = close[i] < open[i];
    longFlags[i] = close[i] > mid && emaF[i] > emaS[i] && slopeRel > slopeTh && volBreak && bullBar;
    shortFlags[i] = close[i] < mid && emaF[i] < emaS[i] && slopeRel < -slopeTh && volBreak && bearBar;
  }

  const i = n - 1;
  let mid = null;
  {
    let sum = 0;
    for (let j = i - 19; j <= i; j++) sum += close[j];
    mid = sum / 20;
  }
  const above = close[i] > mid;
  const slopeAbs = (emaF[i] - emaF[i - slopeLen]) / slopeLen;
  const slopeRel = close[i] > 0 ? slopeAbs / close[i] : 0;
  let volMa = 0;
  for (let j = i - volMaLen + 1; j <= i; j++) volMa += vol[j];
  volMa /= volMaLen;
  const volRatio = volMa > 0 ? vol[i] / volMa : 0;

  let atrNow = null;
  let atrMax = null;
  if (i >= 14) {
    let s = 0;
    for (let j = i - 13; j <= i; j++) s += tr[j];
    atrNow = s / 14;
    atrMax = atrNow;
    for (let j = i - 14; j <= i; j++) {
      if (j < 13) continue;
      let a = 0;
      for (let t = j - 13; t <= j; t++) a += tr[t];
      a /= 14;
      if (a > atrMax) atrMax = a;
    }
  }
  const squeezeRatio = atrNow && atrMax ? atrNow / atrMax : null;

  let lastLong = null;
  let lastShort = null;
  for (let j = i; j >= 20; j--) {
    if (lastLong == null && longFlags[j]) lastLong = i - j;
    if (lastShort == null && shortFlags[j]) lastShort = i - j;
    if (lastLong != null && lastShort != null) break;
  }

  const longNow = longFlags[i];
  const shortNow = shortFlags[i];
  let setup = 'watch';
  let setupLabel = above ? '中轴观望·做多未齐' : '中轴观望·做空未齐';
  if (longNow) { setup = 'long'; setupLabel = '中轴做多'; }
  else if (shortNow) { setup = 'short'; setupLabel = '中轴做空'; }

  const missing = [];
  if (above) {
    if (!(emaF[i] > emaS[i])) missing.push('EMA6未在12上');
    if (!(slopeRel > slopeTh)) missing.push('快线斜率不够');
    if (!(volRatio > volMult)) missing.push(`量能 ${volRatio.toFixed(2)}x < ${volMult}x`);
    if (!(close[i] > open[i])) missing.push('非阳线');
  } else {
    if (!(emaF[i] < emaS[i])) missing.push('EMA6未在12下');
    if (!(slopeRel < -slopeTh)) missing.push('快线斜率不够');
    if (!(volRatio > volMult)) missing.push(`量能 ${volRatio.toFixed(2)}x < ${volMult}x`);
    if (!(close[i] < open[i])) missing.push('非阴线');
  }

  const lastLabel = lastLong != null && (lastShort == null || lastLong <= lastShort)
    ? `上次做多 ${formatAgo(lastLong, interval)}`
    : lastShort != null
      ? `上次做空 ${formatAgo(lastShort, interval)}`
      : '尚无中轴开仓';

  const exitHint = above ? '多单：跌回中轨下考虑平' : '空单：升回中轨上考虑平';

  return {
    coin,
    interval,
    setup,
    setupLabel,
    aboveMid: above,
    mid,
    ema6: emaF[i],
    ema12: emaS[i],
    slopeRel,
    volRatio,
    volBreak: volRatio > volMult,
    squeezeRatio,
    longNow,
    shortNow,
    lastLongAgo: lastLong,
    lastShortAgo: lastShort,
    lastLabel,
    missing: setup === 'watch' ? missing : [],
    exitHint,
    stopPct: 1.5,
    hint: longNow
      ? `中轨上+EMA6/12多头+放量阳线，中轴做多。止损 1.5%，${exitHint}`
      : shortNow
        ? `中轨下+EMA6/12空头+放量阴线，中轴做空。止损 1.5%，${exitHint}`
        : `中轴未开仓（${missing.slice(0, 2).join('，') || '条件未齐'}）。${exitHint}`,
  };
}

/**
 * Wilder ADX：判断单边(趋势) vs 震荡。
 * ADX 高 → 单边，均值回归（Keltner）容易逆势挨打；ADX 低 → 震荡，回归更友好。
 */
export function evaluateAdx(klines, opts = {}) {
  const period = Math.max(intParam(opts.adx_period ?? opts.period, 14), 2);
  if (!klines || klines.length < period * 2 + 2) return null;

  const n = klines.length;
  const high = new Array(n);
  const low = new Array(n);
  const close = new Array(n);
  for (let i = 0; i < n; i++) {
    const k = klines[i];
    high[i] = Array.isArray(k) ? Number(k[2]) : Number(k.h);
    low[i] = Array.isArray(k) ? Number(k[3]) : Number(k.l);
    close[i] = Array.isArray(k) ? Number(k[4]) : Number(k.c ?? k.close);
  }

  const tr = new Array(n).fill(null);
  const plusDm = new Array(n).fill(0);
  const minusDm = new Array(n).fill(0);
  tr[0] = high[0] - low[0];
  for (let i = 1; i < n; i++) {
    const up = high[i] - high[i - 1];
    const down = low[i - 1] - low[i];
    plusDm[i] = up > down && up > 0 ? up : 0;
    minusDm[i] = down > up && down > 0 ? down : 0;
    tr[i] = Math.max(
      high[i] - low[i],
      Math.abs(high[i] - close[i - 1]),
      Math.abs(low[i] - close[i - 1]),
    );
  }

  const atr = calcRMA(tr, period);
  const smPlus = calcRMA(plusDm, period);
  const smMinus = calcRMA(minusDm, period);
  if (!atr || !smPlus || !smMinus) return null;

  const dx = new Array(n).fill(null);
  const plusDi = new Array(n).fill(null);
  const minusDi = new Array(n).fill(null);
  for (let i = 0; i < n; i++) {
    if (atr[i] == null || smPlus[i] == null || smMinus[i] == null || atr[i] === 0) continue;
    const pdi = (100 * smPlus[i]) / atr[i];
    const mdi = (100 * smMinus[i]) / atr[i];
    plusDi[i] = pdi;
    minusDi[i] = mdi;
    const sum = pdi + mdi;
    dx[i] = sum === 0 ? 0 : (100 * Math.abs(pdi - mdi)) / sum;
  }

  // DX 前段多为 null，RMA 需从首个有效 DX 起算：把 null 当跳过，压缩对齐
  const firstDx = dx.findIndex((v) => v != null);
  if (firstDx < 0) return null;
  const dxCompact = dx.slice(firstDx);
  const adxCompact = calcRMA(dxCompact, period);
  const adx = new Array(n).fill(null);
  if (adxCompact) {
    for (let j = 0; j < adxCompact.length; j++) adx[firstDx + j] = adxCompact[j];
  }

  const i = n - 1;
  const adxNow = adx[i];
  const pdiNow = plusDi[i];
  const mdiNow = minusDi[i];
  if (adxNow == null) return null;

  const trendStrong = Number(opts.adx_trend ?? 25);
  const rangeMax = Number(opts.adx_range ?? 20);
  let regime = 'mixed';
  let regimeLabel = '过渡';
  if (adxNow >= trendStrong) {
    regime = 'trend';
    regimeLabel = '单边';
  } else if (adxNow < rangeMax) {
    regime = 'range';
    regimeLabel = '震荡';
  }

  return {
    period,
    adx: adxNow,
    plusDi: pdiNow,
    minusDi: mdiNow,
    regime,
    regimeLabel,
    trendStrong,
    rangeMax,
    hostileToReversion: regime === 'trend',
    friendlyToReversion: regime === 'range',
    diBias: pdiNow != null && mdiNow != null
      ? (pdiNow > mdiNow ? 'bull' : pdiNow < mdiNow ? 'bear' : 'flat')
      : null,
  };
}

/**
 * Dual Keltner Reversion 5-Line
 * 外轨刺破武装 → 内轨回踩入场 → 中轨止盈 / 外轨止损；不参与共振合成。
 * 注：脚本参数 inner 倍数 > outer，内轨实际离中轴更远。
 */
export function evaluateDualKeltnerReversion(klines, coin = '', opts = {}) {
  const interval = opts.interval || '1h';
  const kcLength = Math.max(intParam(opts.kc_length, 88), 2);
  const atrMultOuter = Number.isFinite(Number(opts.atr_mult_outer)) ? Number(opts.atr_mult_outer) : 2.8125;
  const atrMultInner = Number.isFinite(Number(opts.atr_mult_inner)) ? Number(opts.atr_mult_inner) : 3.375;
  const setupExpiry = Math.max(intParam(opts.setup_expiry, 20), 1);
  const adx = opts.adx || evaluateAdx(klines, opts);

  if (!klines || klines.length < kcLength + 5) return null;

  const n = klines.length;
  const closes = new Array(n);
  const highs = new Array(n);
  const lows = new Array(n);
  const times = new Array(n);
  for (let i = 0; i < n; i++) {
    const k = klines[i];
    times[i] = Array.isArray(k) ? Number(k[0]) : Number(k.t || 0);
    highs[i] = Array.isArray(k) ? Number(k[2]) : Number(k.h);
    lows[i] = Array.isArray(k) ? Number(k[3]) : Number(k.l);
    closes[i] = Array.isArray(k) ? Number(k[4]) : Number(k.c ?? k.close);
  }

  const tr = new Array(n).fill(null);
  for (let i = 0; i < n; i++) {
    if (i === 0) {
      tr[i] = highs[i] - lows[i];
      continue;
    }
    tr[i] = Math.max(
      highs[i] - lows[i],
      Math.abs(highs[i] - closes[i - 1]),
      Math.abs(lows[i] - closes[i - 1]),
    );
  }

  const midline = calcEwmSpanMinPeriods(closes, kcLength, kcLength);
  const atr = calcEwmSpanMinPeriods(tr, kcLength, kcLength);
  if (!midline || !atr) return null;

  const outerUpper = new Array(n).fill(null);
  const innerUpper = new Array(n).fill(null);
  const innerLower = new Array(n).fill(null);
  const outerLower = new Array(n).fill(null);
  const valid = new Array(n).fill(false);
  for (let i = 0; i < n; i++) {
    if (midline[i] == null || atr[i] == null) continue;
    outerUpper[i] = midline[i] + atr[i] * atrMultOuter;
    innerUpper[i] = midline[i] + atr[i] * atrMultInner;
    innerLower[i] = midline[i] - atr[i] * atrMultInner;
    outerLower[i] = midline[i] - atr[i] * atrMultOuter;
    valid[i] = true;
  }

  const longEntry = new Array(n).fill(false);
  const shortEntry = new Array(n).fill(false);
  const longTp = new Array(n).fill(false);
  const longSl = new Array(n).fill(false);
  const shortTp = new Array(n).fill(false);
  const shortSl = new Array(n).fill(false);
  const armedLongFlags = new Array(n).fill(false);
  const armedShortFlags = new Array(n).fill(false);
  const armLongEdge = new Array(n).fill(false);
  const armShortEdge = new Array(n).fill(false);

  let state = 0;
  let armedLong = false;
  let armedShort = false;
  let armedLongBars = 0;
  let armedShortBars = 0;

  for (let i = 0; i < n; i++) {
    if (!valid[i]) continue;

    if (state === 1) {
      if (highs[i] >= midline[i]) {
        longTp[i] = true;
        state = 0;
        armedLong = false;
        armedShort = false;
        armedLongBars = 0;
        armedShortBars = 0;
      } else if (lows[i] <= outerLower[i]) {
        longSl[i] = true;
        state = 0;
        armedLong = false;
        armedShort = false;
        armedLongBars = 0;
        armedShortBars = 0;
      }
      continue;
    }

    if (state === -1) {
      if (lows[i] <= midline[i]) {
        shortTp[i] = true;
        state = 0;
        armedLong = false;
        armedShort = false;
        armedLongBars = 0;
        armedShortBars = 0;
      } else if (highs[i] >= outerUpper[i]) {
        shortSl[i] = true;
        state = 0;
        armedLong = false;
        armedShort = false;
        armedLongBars = 0;
        armedShortBars = 0;
      }
      continue;
    }

    const prevClose = i > 0 ? closes[i - 1] : null;
    const ouPrev = i > 0 ? outerUpper[i - 1] : null;
    const olPrev = i > 0 ? outerLower[i - 1] : null;

    const crossBelowOuterLower = olPrev != null && prevClose != null
      && lows[i] < outerLower[i] && prevClose >= olPrev;
    const crossAboveOuterUpper = ouPrev != null && prevClose != null
      && highs[i] > outerUpper[i] && prevClose <= ouPrev;

    if (crossBelowOuterLower) {
      armedLong = true;
      armedLongBars = 0;
      armedShort = false;
      armedShortBars = 0;
      armLongEdge[i] = true;
    }
    if (crossAboveOuterUpper) {
      armedShort = true;
      armedShortBars = 0;
      armedLong = false;
      armedLongBars = 0;
      armShortEdge[i] = true;
    }

    if (armedLong) {
      armedLongFlags[i] = true;
      armedLongBars += 1;
      if (highs[i] >= innerLower[i]) {
        longEntry[i] = true;
        state = 1;
        armedLong = false;
        armedShort = false;
        armedLongBars = 0;
        armedShortBars = 0;
        continue;
      }
      if (armedLongBars > setupExpiry) {
        armedLong = false;
        armedLongBars = 0;
      }
    }

    if (armedShort) {
      armedShortFlags[i] = true;
      armedShortBars += 1;
      if (lows[i] <= innerUpper[i]) {
        shortEntry[i] = true;
        state = -1;
        armedShort = false;
        armedLong = false;
        armedShortBars = 0;
        armedLongBars = 0;
        continue;
      }
      if (armedShortBars > setupExpiry) {
        armedShort = false;
        armedShortBars = 0;
      }
    }
  }

  const i = n - 1;
  if (!valid[i]) return null;

  const hostile = !!(adx && adx.hostileToReversion);
  const friendly = !!(adx && adx.friendlyToReversion);

  // 信号页语义：强调武装/入场/止盈止损事件；「行程中」= 入场后尚未 TP/SL，不是账户持仓
  let phase = 'idle';
  let stateLabel = '观望';
  let signalKind = 'idle';
  let dir = 'watch';
  if (longEntry[i]) {
    phase = 'long_entry';
    stateLabel = '多入场信号';
    signalKind = 'entry';
    dir = 'long';
  } else if (shortEntry[i]) {
    phase = 'short_entry';
    stateLabel = '空入场信号';
    signalKind = 'entry';
    dir = 'short';
  } else if (longTp[i]) {
    phase = 'long_tp';
    stateLabel = '多止盈信号';
    signalKind = 'tp';
    dir = 'long';
  } else if (longSl[i]) {
    phase = 'long_sl';
    stateLabel = '多止损信号';
    signalKind = 'sl';
    dir = 'short';
  } else if (shortTp[i]) {
    phase = 'short_tp';
    stateLabel = '空止盈信号';
    signalKind = 'tp';
    dir = 'short';
  } else if (shortSl[i]) {
    phase = 'short_sl';
    stateLabel = '空止损信号';
    signalKind = 'sl';
    dir = 'long';
  } else if (state === 1) {
    phase = 'in_long';
    stateLabel = '多入场后·等止盈';
    signalKind = 'active';
    dir = 'long';
  } else if (state === -1) {
    phase = 'in_short';
    stateLabel = '空入场后·等止盈';
    signalKind = 'active';
    dir = 'short';
  } else if (armedLongFlags[i] || armedLong) {
    phase = 'armed_long';
    stateLabel = armLongEdge[i]
      ? `武装多信号·剩${Math.max(setupExpiry - armedLongBars, 0)}根`
      : `武装多·等入场·剩${Math.max(setupExpiry - armedLongBars, 0)}根`;
    signalKind = armLongEdge[i] ? 'arm' : 'armed';
    dir = 'long';
  } else if (armedShortFlags[i] || armedShort) {
    phase = 'armed_short';
    stateLabel = armShortEdge[i]
      ? `武装空信号·剩${Math.max(setupExpiry - armedShortBars, 0)}根`
      : `武装空·等入场·剩${Math.max(setupExpiry - armedShortBars, 0)}根`;
    signalKind = armShortEdge[i] ? 'arm' : 'armed';
    dir = 'short';
  }

  let confidence = 'normal';
  let regimeNote = adx
    ? `ADX${adx.adx.toFixed(0)} ${adx.regimeLabel}`
    : 'ADX未就绪';
  if (hostile) {
    confidence = 'low';
    regimeNote = `${regimeNote}：单边市回归策略易逆势挨打`;
    if (phase !== 'idle') stateLabel = `${stateLabel}·单边慎用`;
  } else if (friendly && phase !== 'idle') {
    confidence = 'high';
    stateLabel = `${stateLabel}·震荡友好`;
    regimeNote = `${regimeNote}：震荡环境更适合回归`;
  }

  const lastLongEntryIdx = findLastTrue(longEntry, i);
  const lastShortEntryIdx = findLastTrue(shortEntry, i);
  const lastArmLongIdx = findLastTrue(armLongEdge, i);
  const lastArmShortIdx = findLastTrue(armShortEdge, i);
  const lastLongTpIdx = findLastTrue(longTp, i);
  const lastLongSlIdx = findLastTrue(longSl, i);
  const lastShortTpIdx = findLastTrue(shortTp, i);
  const lastShortSlIdx = findLastTrue(shortSl, i);

  let edge = '';
  if (armLongEdge[i] || armShortEdge[i]) edge = 'arm';
  else if (longEntry[i] || shortEntry[i]) edge = 'entry';
  else if (longTp[i] || shortTp[i]) edge = 'tp';
  else if (longSl[i] || shortSl[i]) edge = 'sl';

  const mkEvent = (idx) => (idx == null ? null : {
    barsAgo: i - idx,
    timeAgoText: formatAgo(i - idx, interval),
  });

  return {
    coin,
    interval,
    name: 'Dual Keltner Reversion 5-Line',
    ready: true,
    phase,
    stateLabel,
    signalKind,
    dir,
    confidence,
    edge,
    position: state,
    armedLong: !!(armedLongFlags[i] || armedLong),
    armedShort: !!(armedShortFlags[i] || armedShort),
    armLongEdge: armLongEdge[i],
    armShortEdge: armShortEdge[i],
    armedLongBars,
    armedShortBars,
    longEntry: longEntry[i],
    shortEntry: shortEntry[i],
    longTp: longTp[i],
    longSl: longSl[i],
    shortTp: shortTp[i],
    shortSl: shortSl[i],
    midline: midline[i],
    outerUpper: outerUpper[i],
    innerUpper: innerUpper[i],
    innerLower: innerLower[i],
    outerLower: outerLower[i],
    adx,
    regimeNote,
    params: {
      kc_length: kcLength,
      atr_mult_outer: atrMultOuter,
      atr_mult_inner: atrMultInner,
      setup_expiry: setupExpiry,
    },
    lastArmLong: mkEvent(lastArmLongIdx),
    lastArmShort: mkEvent(lastArmShortIdx),
    lastLongEntry: mkEvent(lastLongEntryIdx),
    lastShortEntry: mkEvent(lastShortEntryIdx),
    lastLongTp: mkEvent(lastLongTpIdx),
    lastLongSl: mkEvent(lastLongSlIdx),
    lastShortTp: mkEvent(lastShortTpIdx),
    lastShortSl: mkEvent(lastShortSlIdx),
    hint: '', // annotate 时用 advice 覆盖
  };
}

function buildKeltnerAdvice(kc, confidence, hostile, friendly) {
  const phase = kc.phase || 'idle';
  const mid = Number.isFinite(kc.midline) ? kc.midline : null;
  const ou = Number.isFinite(kc.outerUpper) ? kc.outerUpper : null;
  const ol = Number.isFinite(kc.outerLower) ? kc.outerLower : null;
  const iu = Number.isFinite(kc.innerUpper) ? kc.innerUpper : null;
  const il = Number.isFinite(kc.innerLower) ? kc.innerLower : null;
  const fmt = (v) => (v == null ? '--' : (Math.abs(v) >= 1000 ? Math.round(v).toLocaleString('en-US') : v.toFixed(2)));
  const entryAgo = kc.lastLongEntry?.timeAgoText || kc.lastShortEntry?.timeAgoText || '';

  // 信号页：推荐的是「事件信号」，不是账户持仓状态
  if (phase === 'idle') {
    return {
      adviceDir: 'watch',
      advice: '暂无 KC 信号。关注下一笔：外轨刺破→武装信号，再等内轨回踩→入场信号。',
    };
  }
  if (phase === 'long_tp' || phase === 'short_tp') {
    return {
      adviceDir: 'exit',
      advice: '止盈信号：中轨触及。若曾按入场信号开过仓，现在是了结信号；未开仓则忽略，勿追。',
    };
  }
  if (phase === 'long_sl' || phase === 'short_sl') {
    return {
      adviceDir: 'exit',
      advice: '止损信号：外轨再次击穿。若曾按入场信号开过仓，现在是离场信号；然后重新等武装。',
    };
  }
  if (hostile || confidence === 'low') {
    if (phase === 'armed_long' || phase === 'long_entry') {
      return {
        adviceDir: 'skip',
        advice: `有多向武装/入场信号，但高周期偏单边：信号页建议忽略或仅极轻仓记录；止损参考外下 ${fmt(ol)}。`,
      };
    }
    if (phase === 'armed_short' || phase === 'short_entry') {
      return {
        adviceDir: 'skip',
        advice: `有空向武装/入场信号，但高周期偏单边：信号页建议忽略或仅极轻仓记录；止损参考外上 ${fmt(ou)}。`,
      };
    }
    if (phase === 'in_long' || phase === 'in_short') {
      return {
        adviceDir: 'reduce',
        advice: `入场信号仍有效（尚未 TP/SL），但环境转差：未开仓不要追；若已按信号开过，优先减仓/收紧。`,
      };
    }
  }
  if (phase === 'armed_long') {
    return {
      adviceDir: 'long',
      advice: `武装多信号有效：还不是入场。等价格回踩触及内下 ${fmt(il)} 才会出「多入场信号」。预案：入场后止盈中轨 ${fmt(mid)}，止损外下 ${fmt(ol)}。`,
    };
  }
  if (phase === 'armed_short') {
    return {
      adviceDir: 'short',
      advice: `武装空信号有效：还不是入场。等价格回抽触及内上 ${fmt(iu)} 才会出「空入场信号」。预案：入场后止盈中轨 ${fmt(mid)}，止损外上 ${fmt(ou)}。`,
    };
  }
  if (phase === 'long_entry') {
    return {
      adviceDir: 'long',
      advice: `多入场信号（当前K）：可按信号轻仓开多。目标中轨 ${fmt(mid)}，止损外下 ${fmt(ol)}。`,
    };
  }
  if (phase === 'short_entry') {
    return {
      adviceDir: 'short',
      advice: `空入场信号（当前K）：可按信号轻仓开空。目标中轨 ${fmt(mid)}，止损外上 ${fmt(ou)}。`,
    };
  }
  if (phase === 'in_long') {
    return {
      adviceDir: 'watch',
      advice: `多入场信号已出现${entryAgo ? '（' + entryAgo + '）' : ''}，目前处于「入场后未平」区间（不是账户持仓）。未开仓勿追；已开仓则等中轨 ${fmt(mid)} 止盈 / 外下 ${fmt(ol)} 止损信号。`,
    };
  }
  if (phase === 'in_short') {
    return {
      adviceDir: 'watch',
      advice: `空入场信号已出现${entryAgo ? '（' + entryAgo + '）' : ''}，目前处于「入场后未平」区间（不是账户持仓）。未开仓勿追；已开仓则等中轨 ${fmt(mid)} 止盈 / 外上 ${fmt(ou)} 止损信号。`,
    };
  }
  return { adviceDir: 'watch', advice: '观望，等待武装/入场/止盈/止损信号。' };
}

/**
 * 用更高周期 ADX 给 Keltner 定「单边/震荡」过滤。
 * 15m 执行 → 过滤看 1h，背景看 4h；
 * 1h 执行 → 过滤看 4h，本周期 1h ADX 作对照（不再重复显示一遍 1h）。
 */
export function annotateKeltnerWithHtfAdx(kc, opts = {}) {
  if (!kc || !kc.ready) return kc;
  const filterAdx = opts.filterAdx || null;
  const filterTf = opts.filterTf || '';
  const bgAdx = opts.bgAdx || null;
  const bgTf = opts.bgTf || '';
  const localAdx = opts.localAdx || kc.adx || null;

  const primary = filterAdx || localAdx;
  const hostile = !!(primary && primary.hostileToReversion);
  const friendly = !!(primary && primary.friendlyToReversion);
  const phase = kc.phase || 'idle';

  let stateLabel = String(kc.stateLabel || '观望')
    .replace(/·单边慎用$/g, '')
    .replace(/·震荡友好$/g, '')
    .replace(/·大周期单边$/g, '');
  let confidence = 'normal';
  const bits = [];
  if (primary && filterTf) {
    bits.push(`过滤 ${filterTf} ADX${primary.adx.toFixed(0)} ${primary.regimeLabel}`);
  } else if (primary) {
    bits.push(`ADX${primary.adx.toFixed(0)} ${primary.regimeLabel}`);
  } else {
    bits.push('ADX过滤未就绪');
  }
  if (localAdx && filterTf && filterAdx) {
    bits.push(`本周期 ADX${localAdx.adx.toFixed(0)} ${localAdx.regimeLabel}`);
  }
  // 背景仅在与过滤/本周期不同时展示，避免 1h 行重复「本周期 + 1h」
  if (bgAdx && bgTf && bgTf !== filterTf && !(localAdx && bgTf === (opts.localTf || ''))) {
    bits.push(`背景 ${bgTf} ADX${bgAdx.adx.toFixed(0)} ${bgAdx.regimeLabel}`);
  }

  let regimeNote = bits.join(' · ');
  if (hostile) {
    confidence = 'low';
    regimeNote += '：高周期偏单边，回归易逆势挨打';
    if (phase !== 'idle') stateLabel = `${stateLabel}·单边慎用`;
  } else if (friendly && phase !== 'idle') {
    confidence = 'high';
    stateLabel = `${stateLabel}·震荡友好`;
    regimeNote += '：高周期偏震荡，回归更友好';
  } else if (!hostile && bgAdx && bgAdx.hostileToReversion && phase !== 'idle') {
    confidence = 'low';
    stateLabel = `${stateLabel}·大周期单边`;
    regimeNote += '：过滤周期尚可，但更大周期偏单边，宜降权';
  }

  const { advice, adviceDir } = buildKeltnerAdvice(kc, confidence, hostile, friendly);
  const hintBase = advice;

  return {
    ...kc,
    adx: primary || localAdx,
    localAdx,
    filterAdx,
    filterTf,
    bgAdx,
    bgTf,
    confidence,
    stateLabel,
    regimeNote,
    advice,
    adviceDir,
    hint: `${hintBase}（${regimeNote}）`,
  };
}

export function attachAlphaTrend(ema, klines, opts = {}) {
  if (!ema) return null;
  const at = evaluateAlphaTrend(klines, ema.coin, opts);
  ema.alpha = at;
  ema.bb = evaluateBollinger(klines, ema.coin, opts);
  ema.bollMid = evaluateBollMidStrategy(klines, ema.coin, opts);
  ema.macdKdj = evaluateMacdKdjSignal(klines, ema.coin, opts);
  ema.adx = evaluateAdx(klines, opts);
  // 先用本周期 ADX 算出状态机；看板 enrich 时再叠高周期过滤
  ema.keltner = evaluateDualKeltnerReversion(klines, ema.coin, { ...opts, adx: ema.adx });
  ema.combined = combineEmaAlpha(ema, at, ema.bb, ema.bollMid);
  ema.volume = evaluateVolumePulse(klines, { interval: opts.interval || '1h', volMaLen: 15 });
  ema.sr = evaluatePivotSr(klines, opts);
  const tf = opts.interval || '1h';
  if (tf === '1h' && ema.coin !== 'USDT.D') {
    ema.srChannels = evaluateSrChannels(klines, { ...opts, interval: tf });
  }
  // 迷你走势：最近收盘（用于卡片火花线，不删指标信息）
  const closes = (klines || []).map((k) => (Array.isArray(k) ? Number(k[4]) : Number(k.c ?? k.close)));
  ema.spark = closes.filter((v) => Number.isFinite(v)).slice(-48);
  return ema;
}

function distPctToEma56(close, ema56) {
  if (!Number.isFinite(close) || !Number.isFinite(ema56) || ema56 === 0) return null;
  return (close / ema56 - 1) * 100;
}

function htfMidState(ema, bb, distPct) {
  if (!ema || distPct == null) {
    return { midKind: 'neutral', midState: '中性' };
  }
  const z = bb && bb.zone;
  if (distPct >= 1.2 && (z === 'upper' || z === 'above' || (bb && bb.walkUpper)) && ema.trend === 'long') {
    return { midKind: 'strong', midState: '强势多' };
  }
  if (distPct <= -1.2 && (z === 'lower' || z === 'below' || (bb && bb.walkLower))) {
    return { midKind: 'oversold', midState: '超跌偏空' };
  }
  if (ema.trend === 'long' && (distPct < 0.35 || z === 'mid' || z === 'lowerMid' || z === 'lower')) {
    return { midKind: 'weakening', midState: '多头走弱' };
  }
  if (ema.trend === 'short' && distPct < 0) {
    return { midKind: 'weak', midState: '偏弱空' };
  }
  if (ema.trend === 'long') return { midKind: 'firm', midState: '偏强多' };
  if (ema.trend === 'short') return { midKind: 'soft', midState: '偏空' };
  return { midKind: 'neutral', midState: '中性' };
}

function klineVol(row) {
  if (!row) return null;
  if (Array.isArray(row)) {
    const base = Number(row[5]);
    const quote = Number(row[7]);
    return { base, quote };
  }
  return { base: Number(row.v || row.volume), quote: Number(row.q || row.quoteVolume) };
}

function klineOC(row) {
  if (!row) return null;
  if (Array.isArray(row)) return { o: Number(row[1]), c: Number(row[4]) };
  return { o: Number(row.o ?? row.open), c: Number(row.c ?? row.close) };
}

function barDirFromKline(row, prev) {
  const cur = klineOC(row);
  if (!cur || !Number.isFinite(cur.o) || !Number.isFinite(cur.c)) return 'flat';
  if (cur.c > cur.o) return 'up';
  if (cur.c < cur.o) return 'down';
  const p = klineOC(prev);
  if (p && Number.isFinite(p.c)) {
    if (cur.c > p.c) return 'up';
    if (cur.c < p.c) return 'down';
  }
  return 'flat';
}

/**
 * 成交量：上一根已收盘 vs 前 N 根均量。不另拉接口，用 K 线自带量。
 * 标签带阳/阴方向：放量上涨、缩量下跌。
 */
export function evaluateVolumePulse(klines, opts = {}) {
  const period = Math.max(intParam(opts.volMaLen, 20), 4);
  const interval = opts.interval || '1h';
  if (!klines || klines.length < period + 2) return null;
  const n = klines.length;
  const closed = n - 2;
  if (closed < 1) return null;
  let sum = 0;
  let cnt = 0;
  const from = Math.max(0, closed - period);
  for (let j = from; j < closed; j++) {
    const v = klineVol(klines[j]);
    if (v && Number.isFinite(v.base) && v.base > 0) {
      sum += v.base;
      cnt += 1;
    }
  }
  const ma = cnt ? sum / cnt : null;
  const closedV = klineVol(klines[closed]);
  const nowV = klineVol(klines[n - 1]);
  const volClosed = closedV && Number.isFinite(closedV.base) ? closedV.base : null;
  const volNow = nowV && Number.isFinite(nowV.base) ? nowV.base : null;
  const quoteClosed = closedV && Number.isFinite(closedV.quote) ? closedV.quote : null;
  const ratio = ma > 0 && volClosed != null ? volClosed / ma : null;
  const barDir = barDirFromKline(klines[closed], klines[closed - 1]);
  const dirWord = barDir === 'up' ? '上涨' : barDir === 'down' ? '下跌' : '';
  let kind = 'avg';
  let baseLabel = '均量';
  if (ratio != null) {
    if (ratio >= 1.4) { kind = 'high'; baseLabel = '放量'; }
    else if (ratio >= 1.15) { kind = 'high'; baseLabel = '温和放量'; }
    else if (ratio <= 0.6) { kind = 'low'; baseLabel = '缩量'; }
    else if (ratio <= 0.85) { kind = 'low'; baseLabel = '略缩'; }
  }
  const label = dirWord ? `${baseLabel}${dirWord}` : baseLabel;
  return {
    interval,
    period,
    volClosed,
    volNow,
    volMa: ma,
    quoteClosed,
    ratio,
    kind,
    barDir,
    dirWord,
    baseLabel,
    label,
  };
}

function barOHLCV(row) {
  if (!row) return null;
  if (Array.isArray(row)) {
    return { o: Number(row[1]), h: Number(row[2]), l: Number(row[3]), c: Number(row[4]), v: Number(row[5]) };
  }
  return {
    o: Number(row.o ?? row.open),
    h: Number(row.h ?? row.high),
    l: Number(row.l ?? row.low),
    c: Number(row.c ?? row.close),
    v: Number(row.v ?? row.volume),
  };
}

function emaSpan(values, span) {
  const out = new Array(values.length);
  if (!values.length) return out;
  const k = 2 / (span + 1);
  let e = values[0];
  out[0] = e;
  for (let i = 1; i < values.length; i++) {
    e = values[i] * k + e * (1 - k);
    out[i] = e;
  }
  return out;
}

/**
 * 图上那套结构位。EMA10/30 只做过滤，左右各 15 根确认拐点。
 * 量能振荡 = 100 * (量 EMA5 − 量 EMA10) / 量 EMA10，超过 20 才叫爆量。
 * 只读已经收盘的 K 线，不改开仓。
 */
export function evaluatePivotSr(klines, opts = {}) {
  const left = Math.max(1, intParam(opts.leftBars, 15));
  const right = Math.max(1, intParam(opts.rightBars, 15));
  const fastP = Math.max(2, intParam(opts.fastPeriod, 10));
  const slowP = Math.max(fastP + 1, intParam(opts.slowPeriod, 30));
  const volTh = Number.isFinite(Number(opts.volumeThreshold)) ? Number(opts.volumeThreshold) : 20;
  const useEma = opts.useEmaFilter !== false;
  const bars = [];
  for (const row of klines || []) {
    const b = barOHLCV(row);
    if (!b || ![b.o, b.h, b.l, b.c].every(Number.isFinite)) continue;
    bars.push(b);
  }
  const n = bars.length;
  const i = n - 2;
  if (i < left + right + 2) return null;
  const closes = bars.map((b) => b.c);
  const vols = bars.map((b) => (Number.isFinite(b.v) && b.v > 0 ? b.v : 0));
  const emaFast = emaSpan(closes, fastP);
  const emaSlow = emaSpan(closes, slowP);
  const volShort = emaSpan(vols, 5);
  const volLong = emaSpan(vols, 10);
  const pivotHighAt = new Array(n).fill(null);
  const pivotLowAt = new Array(n).fill(null);
  for (let t = left + right; t <= i; t++) {
    const p = t - right;
    let leftHigh = -Infinity;
    let leftLow = Infinity;
    for (let k = p - left; k < p; k++) {
      if (bars[k].h > leftHigh) leftHigh = bars[k].h;
      if (bars[k].l < leftLow) leftLow = bars[k].l;
    }
    let rightHigh = -Infinity;
    let rightLow = Infinity;
    for (let k = p + 1; k <= t; k++) {
      if (bars[k].h > rightHigh) rightHigh = bars[k].h;
      if (bars[k].l < rightLow) rightLow = bars[k].l;
    }
    if (bars[p].h >= leftHigh && bars[p].h > rightHigh) pivotHighAt[t] = bars[p].h;
    if (bars[p].l <= leftLow && bars[p].l < rightLow) pivotLowAt[t] = bars[p].l;
  }
  const useHigh = new Array(n).fill(null);
  const useLow = new Array(n).fill(null);
  let hh = null;
  let ll = null;
  for (let t = 0; t < n; t++) {
    useHigh[t] = hh;
    useLow[t] = ll;
    if (pivotHighAt[t] != null) hh = pivotHighAt[t];
    if (pivotLowAt[t] != null) ll = pivotLowAt[t];
  }
  const prev = i - 1;
  const sup = useLow[i];
  const res = useHigh[i];
  const supPrev = useLow[prev];
  const resPrev = useHigh[prev];
  const c = bars[i].c;
  const cPrev = bars[prev].c;
  const o = bars[i].o;
  const h = bars[i].h;
  const l = bars[i].l;
  const longE = volLong[i];
  const volOsc = longE ? (100 * (volShort[i] - longE)) / longE : null;
  const volumeBurst = volOsc != null && volOsc > volTh;
  const bull = emaFast[i] > emaSlow[i];
  const bear = emaFast[i] < emaSlow[i];
  const golden = bull && emaFast[prev] <= emaSlow[prev];
  const death = bear && emaFast[prev] >= emaSlow[prev];
  const bullWick = (o - l) > (c - o);
  const bearWick = (o - c) < (h - o);
  const crossOver = res != null && resPrev != null && c > res && cPrev <= resPrev;
  const crossUnder = sup != null && supPrev != null && c < sup && cPrev >= supPrev;
  const supportBreak = crossUnder && !bearWick && volumeBurst && (!useEma || bear);
  const resistanceBreak = crossOver && !bullWick && volumeBurst && (!useEma || bull);

  function ageOf(arr) {
    for (let k = i - 1; k >= 0; k--) {
      if (arr[k] != null) return i - (k - right);
    }
    return null;
  }
  const supportAge = sup == null ? null : ageOf(pivotLowAt);
  const resistanceAge = res == null ? null : ageOf(pivotHighAt);
  const dist = (level) => (level ? ((c / level) - 1) * 100 : null);

  let supportState = 'none';
  if (sup != null) {
    if (supportBreak) supportState = 'broke-burst';
    else if (crossUnder && bearWick) supportState = 'wick';
    else if (crossUnder) supportState = 'broke';
    else if (c < sup) supportState = 'failed';
    else supportState = 'hold';
  }
  let resistanceState = 'none';
  if (res != null) {
    if (resistanceBreak) resistanceState = 'broke-burst';
    else if (crossOver && bullWick) resistanceState = 'wick';
    else if (crossOver) resistanceState = 'broke';
    else if (c > res) resistanceState = 'cleared';
    else resistanceState = 'hold';
  }

  const supportLabel = {
    none: '无支撑',
    hold: '支撑有效',
    wick: '影线扫支撑',
    broke: '收盘跌破',
    'broke-burst': '爆量跌破',
    failed: '支撑已破',
  }[supportState];
  const resistanceLabel = {
    none: '无阻力',
    hold: '阻力未破',
    wick: '影线试阻力',
    broke: '收盘突破',
    'broke-burst': '爆量突破',
    cleared: '阻力已破',
  }[resistanceState];

  return {
    support: sup,
    resistance: res,
    supportDist: dist(sup),
    resistanceDist: dist(res),
    supportAge,
    resistanceAge,
    supportState,
    resistanceState,
    supportLabel,
    resistanceLabel,
    volOsc,
    volumeBurst,
    volumeLabel: volOsc == null ? '量能不够算' : volumeBurst ? '爆量' : '量能未到爆量',
    trend: bull ? 'long' : bear ? 'short' : 'flat',
    trendLabel: bull ? 'EMA10 在 EMA30 上' : bear ? 'EMA10 在 EMA30 下' : 'EMA10 贴着 EMA30',
    cross: golden ? 'golden' : death ? 'death' : null,
    close: c,
  };
}

function channelRoleOf(high, low, close) {
  if (high > close && low > close) return 'res';
  if (high < close && low < close) return 'sup';
  return 'inside';
}

function fmtChannelBand(n) {
  if (!Number.isFinite(n)) return '--';
  if (Math.abs(n) >= 1000) return Math.round(n).toLocaleString('en-US');
  if (Math.abs(n) >= 1) return n.toFixed(2);
  return n.toFixed(4);
}

function fmtChannelRange(low, high) {
  if (!Number.isFinite(low) && !Number.isFinite(high)) return '--';
  if (!Number.isFinite(low)) return fmtChannelBand(high);
  if (!Number.isFinite(high)) return fmtChannelBand(low);
  const span = Math.abs(high - low);
  const ref = Math.max(Math.abs(high), Math.abs(low), 1);
  if (span / ref < 1e-5) return fmtChannelBand(high);
  return `${fmtChannelBand(low)}–${fmtChannelBand(high)}`;
}

/**
 * LonesomeTheBlue 拐点通道。1h / 4h 用：把邻近已确认拐点收成带，
 * 按触摸密度取最强的几条。只给结构和开仓资格软项，不改共振。
 */
export function evaluateSrChannels(klines, opts = {}) {
  const prd = clampInt(opts.prd, 4, 30, 10);
  const widthPct = clampInt(opts.ChannelW ?? opts.channelW, 1, 8, 5);
  const minStrength = Math.max(1, intParam(opts.minstrength ?? opts.minStrength, 1));
  const maxChannels = clampInt(opts.maxnumsr ?? opts.maxChannels, 1, 10, 6);
  const loopback = clampInt(opts.loopback, 100, 400, 290);
  const interval = opts.interval || '1h';
  const bars = [];
  for (const row of klines || []) {
    const b = barOHLCV(row);
    if (!b || ![b.h, b.l, b.c].every(Number.isFinite)) continue;
    bars.push(b);
  }
  const n = bars.length;
  if (n < prd * 2 + 5) return null;

  const highs = bars.map((b) => b.h);
  const lows = bars.map((b) => b.l);
  const closes = bars.map((b) => b.c);

  const pivotHighs = new Array(n).fill(null);
  const pivotLows = new Array(n).fill(null);
  for (let confirmation = prd * 2; confirmation < n; confirmation++) {
    const p = confirmation - prd;
    let leftHigh = -Infinity;
    let leftLow = Infinity;
    let rightHigh = -Infinity;
    let rightLow = Infinity;
    let ok = Number.isFinite(highs[p]) && Number.isFinite(lows[p]);
    for (let k = p - prd; k < p && ok; k++) {
      if (!Number.isFinite(highs[k]) || !Number.isFinite(lows[k])) { ok = false; break; }
      if (highs[k] > leftHigh) leftHigh = highs[k];
      if (lows[k] < leftLow) leftLow = lows[k];
    }
    for (let k = p + 1; k <= confirmation && ok; k++) {
      if (!Number.isFinite(highs[k]) || !Number.isFinite(lows[k])) { ok = false; break; }
      if (highs[k] > rightHigh) rightHigh = highs[k];
      if (lows[k] < rightLow) rightLow = lows[k];
    }
    if (!ok) continue;
    if (highs[p] >= leftHigh && highs[p] > rightHigh) pivotHighs[confirmation] = highs[p];
    if (lows[p] <= leftLow && lows[p] < rightLow) pivotLows[confirmation] = lows[p];
  }

  const widthAt = new Array(n);
  for (let i = 0; i < n; i++) {
    const from = Math.max(0, i - 299);
    let mx = -Infinity;
    let mn = Infinity;
    for (let j = from; j <= i; j++) {
      if (highs[j] > mx) mx = highs[j];
      if (lows[j] < mn) mn = lows[j];
    }
    widthAt[i] = Number.isFinite(mx) && Number.isFinite(mn) ? (mx - mn) * widthPct / 100 : 0;
  }

  const pivotValues = [];
  const pivotLocations = [];
  let srLevels = Array.from({ length: 10 }, () => [0, 0]);
  let lastResBreak = -1;
  let lastSupBreak = -1;

  for (let i = 0; i < n; i++) {
    const ph = pivotHighs[i];
    const pl = pivotLows[i];
    const hasHigh = ph != null && ph !== 0;
    const hasLow = pl != null && pl !== 0;
    if (hasHigh || hasLow) {
      pivotValues.unshift(hasHigh ? ph : pl);
      pivotLocations.unshift(i);
      while (pivotLocations.length && i - pivotLocations[pivotLocations.length - 1] > loopback) {
        pivotLocations.pop();
        pivotValues.pop();
      }

      const width = widthAt[i];
      const candidates = [];
      for (let s = 0; s < pivotValues.length; s++) {
        let channelLow = pivotValues[s];
        let channelHigh = pivotValues[s];
        let strength = 0;
        for (let t = 0; t < pivotValues.length; t++) {
          const pv = pivotValues[t];
          const proposed = pv <= channelHigh ? channelHigh - pv : pv - channelLow;
          if (proposed <= width) {
            if (pv <= channelHigh) channelLow = Math.min(channelLow, pv);
            else channelHigh = Math.max(channelHigh, pv);
            strength += 20;
          }
        }
        candidates.push([strength, channelHigh, channelLow]);
      }

      const firstBar = Math.max(0, i - loopback);
      for (const cand of candidates) {
        const chHigh = cand[1];
        const chLow = cand[2];
        let touches = 0;
        for (let j = firstBar; j <= i; j++) {
          const hiIn = highs[j] <= chHigh && highs[j] >= chLow;
          const loIn = lows[j] <= chHigh && lows[j] >= chLow;
          if (hiIn || loIn) touches += 1;
        }
        cand[0] += touches;
      }

      srLevels = Array.from({ length: 10 }, () => [0, 0]);
      const strengths = new Array(10).fill(0);
      let selectedCount = 0;
      for (let sel = 0; sel < candidates.length; sel++) {
        let bestStrength = -1;
        let bestIndex = -1;
        const floor = minStrength * 20;
        for (let ci = 0; ci < candidates.length; ci++) {
          const strength = candidates[ci][0];
          if (strength > bestStrength && strength >= floor) {
            bestStrength = strength;
            bestIndex = ci;
          }
        }
        if (bestIndex < 0) break;
        const chosen = candidates[bestIndex];
        const selectedHigh = chosen[1];
        const selectedLow = chosen[2];
        srLevels[selectedCount] = [selectedHigh, selectedLow];
        strengths[selectedCount] = chosen[0];
        for (const cand of candidates) {
          const upperInside = cand[1] <= selectedHigh && cand[1] >= selectedLow;
          const lowerInside = cand[2] <= selectedHigh && cand[2] >= selectedLow;
          if (upperInside || lowerInside) cand[0] = -1;
        }
        selectedCount += 1;
        if (selectedCount >= 10) break;
      }

      for (let x = 0; x < 9; x++) {
        for (let y = x + 1; y < 10; y++) {
          if (strengths[y] > strengths[x]) {
            const ts = strengths[x];
            strengths[x] = strengths[y];
            strengths[y] = ts;
            const tl = srLevels[x];
            srLevels[x] = srLevels[y];
            srLevels[y] = tl;
          }
        }
      }
    }

    const currentClose = closes[i];
    let insideAny = false;
    for (let c = 0; c < maxChannels; c++) {
      const [chHigh, chLow] = srLevels[c];
      if (chHigh === 0) continue;
      if (currentClose <= chHigh && currentClose >= chLow) {
        insideAny = true;
        break;
      }
    }
    if (i > 0 && !insideAny) {
      const prevClose = closes[i - 1];
      for (let c = 0; c < maxChannels; c++) {
        const [chHigh, chLow] = srLevels[c];
        if (chHigh === 0) continue;
        if (prevClose <= chHigh && currentClose > chHigh) lastResBreak = i;
        if (prevClose >= chLow && currentClose < chLow) lastSupBreak = i;
      }
    }
  }

  const live = n - 1;
  const closed = n >= 2 ? n - 2 : live;
  const close = closes[live];
  const channels = [];
  let insideChannel = null;
  let nearestSup = null;
  let nearestRes = null;
  for (let c = 0; c < maxChannels; c++) {
    const [high, low] = srLevels[c];
    if (high === 0 || !Number.isFinite(high) || !Number.isFinite(low)) continue;
    const role = channelRoleOf(high, low, close);
    const item = { high, low, role };
    channels.push(item);
    if (role === 'inside' && !insideChannel) insideChannel = item;
    if (role === 'sup') {
      if (!nearestSup || high > nearestSup.high) nearestSup = item;
    }
    if (role === 'res') {
      if (!nearestRes || low < nearestRes.low) nearestRes = item;
    }
  }
  if (nearestSup) {
    nearestSup = {
      ...nearestSup,
      dist: nearestSup.high ? (close / nearestSup.high - 1) * 100 : null,
    };
  }
  if (nearestRes) {
    nearestRes = {
      ...nearestRes,
      dist: nearestRes.low ? (close / nearestRes.low - 1) * 100 : null,
    };
  }
  const resBrokenAgo = lastResBreak >= 0 && lastResBreak <= closed ? closed - lastResBreak : null;
  const supBrokenAgo = lastSupBreak >= 0 && lastSupBreak <= closed ? closed - lastSupBreak : null;

  return {
    ready: true,
    interval,
    close,
    channels,
    inside: !!insideChannel,
    insideChannel,
    nearestSup,
    nearestRes,
    resBroken: lastResBreak === closed,
    supBroken: lastSupBreak === closed,
    resBrokenAgo,
    supBrokenAgo,
  };
}

function classifySrChannelCheck(ch, side) {
  if (!ch || !ch.ready) {
    return { pass: null, detail: '未就绪', hard: false };
  }
  const tf = ch.interval || '1h';
  if (!ch.channels || !ch.channels.length) {
    return { pass: null, detail: `${tf} 还没有通道`, hard: false };
  }
  const fmt = (band) => fmtChannelRange(band.low, band.high);
  const justRes = ch.resBroken || (ch.resBrokenAgo != null && ch.resBrokenAgo <= 2);
  const justSup = ch.supBroken || (ch.supBrokenAgo != null && ch.supBrokenAgo <= 2);

  if (ch.inside && ch.insideChannel) {
    const ic = ch.insideChannel;
    const width = ic.high - ic.low;
    const pos = width > 0 ? (ch.close - ic.low) / width : 0.5;
    const place = pos <= 0.45 ? '近下沿' : pos >= 0.55 ? '近上沿' : '通道中部';
    const detail = `${tf} 价在通道内 ${fmt(ic)} · ${place}`;
    if (side === 'long') {
      if (pos <= 0.45) return { pass: true, detail: `${detail} · 踩着支撑带`, hard: false };
      if (pos >= 0.55) return { pass: false, detail: `${detail} · 卡在阻力带`, hard: false };
      return { pass: null, detail: `${detail} · 等回踩通道`, hard: false };
    }
    if (pos >= 0.55) return { pass: true, detail: `${detail} · 顶着阻力带`, hard: false };
    if (pos <= 0.45) return { pass: false, detail: `${detail} · 卡在支撑带`, hard: false };
    return { pass: null, detail: `${detail} · 等回踩通道`, hard: false };
  }

  if (justRes) {
    const d = `${tf} 刚试破阻力`;
    if (side === 'long') return { pass: true, detail: d, hard: false };
    return { pass: false, detail: d, hard: false };
  }
  if (justSup) {
    const d = `${tf} 刚试破支撑`;
    if (side === 'short') return { pass: true, detail: d, hard: false };
    return { pass: false, detail: d, hard: false };
  }

  const bits = [];
  if (ch.nearestSup) bits.push(`支撑带 ${fmt(ch.nearestSup)}`);
  if (ch.nearestRes) bits.push(`阻力带 ${fmt(ch.nearestRes)}`);
  const mid = bits.length ? bits.join(' · ') : '两带之间';
  return { pass: null, detail: `${tf} ${mid} · 等回踩通道`, hard: false };
}

/**
 * UT Bot：Wilder ATR(10)×1.0 递归跟踪止损。
 * 1m 上穿/下穿可作触发补充；止损价给预测文案。不进共振，不替换 AlphaTrend。
 */
export function evaluateUtBot(klines, opts = {}) {
  const a = Number.isFinite(Number(opts.a)) ? Number(opts.a) : 1.0;
  const period = Math.max(1, intParam(opts.c, 10));
  const interval = opts.interval || '1m';
  const bars = [];
  for (const row of klines || []) {
    const b = barOHLCV(row);
    if (!b || ![b.h, b.l, b.c].every(Number.isFinite)) continue;
    bars.push(b);
  }
  const n = bars.length;
  if (n < period + 3) return null;

  const tr = new Array(n);
  const src = new Array(n);
  for (let i = 0; i < n; i++) {
    src[i] = bars[i].c;
    if (i === 0) {
      tr[i] = bars[i].h - bars[i].l;
    } else {
      tr[i] = Math.max(
        bars[i].h - bars[i].l,
        Math.abs(bars[i].h - bars[i - 1].c),
        Math.abs(bars[i].l - bars[i - 1].c),
      );
    }
  }
  const atr = calcRMA(tr, period);
  if (!atr) return null;

  const stop = new Array(n).fill(null);
  let prevStop = null;
  let prevSrc = null;
  for (let i = 0; i < n; i++) {
    const loss = atr[i] == null ? null : a * atr[i];
    const cur = src[i];
    const ref = prevStop == null ? 0 : prevStop;
    let curStop = null;
    if (loss != null && Number.isFinite(cur) && Number.isFinite(loss)) {
      if (cur > ref && prevSrc != null && prevSrc > ref) {
        curStop = Math.max(ref, cur - loss);
      } else if (cur < ref && prevSrc != null && prevSrc < ref) {
        curStop = Math.min(ref, cur + loss);
      } else if (cur > ref) {
        curStop = cur - loss;
      } else {
        curStop = cur + loss;
      }
    }
    stop[i] = curStop;
    prevStop = curStop;
    prevSrc = cur;
  }

  const i = n - 1;
  const prev = i - 1;
  const s = stop[i];
  const px = src[i];
  if (s == null || !Number.isFinite(px)) return null;
  const buyEvent = prev >= 0 && stop[prev] != null && px > s && src[prev] <= stop[prev];
  const sellEvent = prev >= 0 && stop[prev] != null && s > px && stop[prev] <= src[prev];

  let lastBuy = null;
  let lastSell = null;
  for (let j = i; j >= 1; j--) {
    if (stop[j] == null || stop[j - 1] == null) continue;
    const buy = src[j] > stop[j] && src[j - 1] <= stop[j - 1];
    const sell = stop[j] > src[j] && stop[j - 1] <= src[j - 1];
    if (lastBuy == null && buy) lastBuy = i - j;
    if (lastSell == null && sell) lastSell = i - j;
    if (lastBuy != null && lastSell != null) break;
  }

  const dir = px > s ? 'long' : px < s ? 'short' : 'watch';
  const lastFlip = lastBuy != null && (lastSell == null || lastBuy < lastSell)
    ? 'buy'
    : lastSell != null ? 'sell' : null;
  const lastFlipAgo = lastFlip === 'buy' ? lastBuy : lastFlip === 'sell' ? lastSell : null;

  return {
    ready: true,
    interval,
    a,
    period,
    stop: s,
    stopText: fmtUsd(s, px),
    src: px,
    dir,
    buyEvent,
    sellEvent,
    lastBuyAgo: lastBuy,
    lastSellAgo: lastSell,
    lastFlip,
    lastFlipAgo,
  };
}

export function formatMacdHist(h) {
  if (!Number.isFinite(h)) return '--';
  const a = Math.abs(h);
  let body;
  if (a >= 100) body = a.toFixed(0);
  else if (a >= 10) body = a.toFixed(1);
  else if (a >= 1) body = a.toFixed(2);
  else body = a.toPrecision(3);
  if (h > 0) return '+' + body;
  if (h < 0) return '-' + body;
  return body;
}

function histText(h) {
  return formatMacdHist(h);
}

function weeklyMacdBiasFromMk(mk) {
  const closed = Number.isFinite(mk && mk.histPrev) ? mk.histPrev : (mk && mk.hist);
  const forming = mk && mk.hist;
  let bias = 'watch';
  let biasLabel = '周线持平';
  let stance = 'both';
  let stanceLabel = '两边都做';
  if (closed > 0) {
    bias = 'long';
    biasLabel = '偏多';
    stance = 'long-only';
    stanceLabel = '偏多·只开多';
  } else if (closed < 0) {
    bias = 'short';
    biasLabel = '偏空';
    stance = 'short-only';
    stanceLabel = '偏空·只开空';
  }
  return {
    closedHist: closed,
    formingHist: forming,
    closedDif: mk && mk.difPrev,
    formingDif: mk && mk.dif,
    bias,
    biasLabel,
    stance,
    stanceLabel,
    histSpark: mk && mk.histSpark,
  };
}

function htfStance(ema, mk, adx) {
  const trendAdx = adx && adx.regime === 'trend';
  const rangeAdx = adx && adx.regime === 'range';
  const macdBull = !!(mk && mk.macdBull);
  if (trendAdx && ema && ema.trend === 'long' && macdBull) {
    return { stance: 'long-only', stanceLabel: '只做多' };
  }
  if (trendAdx && ema && ema.trend === 'short' && !macdBull) {
    return { stance: 'short-only', stanceLabel: '只做空' };
  }
  if (rangeAdx) {
    return { stance: 'both', stanceLabel: '震荡·两边都做' };
  }
  if (ema && ema.trend === 'long' && macdBull) {
    return { stance: 'long-bias', stanceLabel: '偏多' };
  }
  if (ema && ema.trend === 'short' && !macdBull) {
    return { stance: 'short-bias', stanceLabel: '偏空' };
  }
  return { stance: 'both', stanceLabel: '两边都做' };
}

/**
 * 4h / 1d / 1w 背景：在 MACD+KDJ 上叠 EMA56 距离、布林、ADX，定只做多/只做空/两边都做。
 * 不删 MK 原字段。
 */
export function evaluateHtfContext(klines, coin = '', opts = {}) {
  const interval = opts.interval || '4h';
  const mk = evaluateMacdKdjSignal(klines, coin, opts);
  if (!mk) return null;
  const ema = evaluateEmaTrendStrategy(klines, coin, opts);
  const bb = evaluateBollinger(klines, coin, opts);
  const adx = evaluateAdx(klines, opts);
  const distPct = ema ? distPctToEma56(ema.price, ema.ema56) : null;
  const mid = htfMidState(ema, bb, distPct);
  const vol = evaluateVolumePulse(klines, { interval, volMaLen: 20 });
  const sr = evaluatePivotSr(klines, opts);
  let st = htfStance(ema, mk, adx);
  let weeklyMacd = null;
  if (interval === '1w') {
    weeklyMacd = weeklyMacdBiasFromMk(mk);
    st = { stance: weeklyMacd.stance, stanceLabel: weeklyMacd.stanceLabel };
  }
  mk.htf = {
    interval,
    distPct,
    ...mid,
    ...st,
    emaTrend: ema ? ema.trend : null,
    emaTrendLabel: ema ? ema.trendLabel : '',
    emaShape: ema ? ema.emaShape : partialEmaShape(klines, interval),
    price: ema ? ema.price : null,
    ema56: ema ? ema.ema56 : null,
    bb,
    adx,
    weeklyMacd,
    volume: vol,
  };
  mk.adx = adx;
  mk.volume = vol;
  mk.sr = sr;
  if (interval === '4h') {
    mk.srChannels = evaluateSrChannels(klines, { ...opts, interval });
  }
  mk.weeklyMacd = weeklyMacd;
  return mk;
}

function goldCrossFromKlines(klines, interval) {
  const closes = (klines || []).map((k) => (Array.isArray(k) ? Number(k[4]) : Number(k.c ?? k.close)));
  const ema7 = calcEMA(closes, 7);
  const ema21 = calcEMA(closes, 21);
  const ema56 = calcEMA(closes, 56);
  if (!ema7 || !ema21) return { closes, ema7, ema21, ema56, last21: null, closeCross56: null };
  const i = closes.length - 1;
  const last21 = findLastCross(ema7, ema21, i);
  let closeCross56 = null;
  if (ema56 && i > 0 && ema56[i] != null && ema56[i - 1] != null) {
    if (closes[i - 1] <= ema56[i - 1] && closes[i] > ema56[i]) closeCross56 = 'up';
    else if (closes[i - 1] >= ema56[i - 1] && closes[i] < ema56[i]) closeCross56 = 'down';
  }
  return { closes, ema7, ema21, ema56, last21, closeCross56, index: i };
}

function buildLtfPulse(interval, ema, bb, gold, closeCross56, distPct, ut) {
  const is1m = interval === '1m';
  const goldLook = is1m ? 45 : 18;
  const goldUp = !!(gold && gold.dir === 'up' && gold.barsAgo != null && gold.barsAgo <= goldLook);
  const goldDn = !!(gold && gold.dir === 'down' && gold.barsAgo != null && gold.barsAgo <= goldLook);
  const flipUp = !!(bb && bb.flip === 'up');
  const flipDn = !!(bb && bb.flip === 'down');
  const expandEnd = !!(bb && bb.expandEnd);
  const squeezeEnd = !!(bb && bb.squeezeEnd);
  const reclaim = !!(bb && bb.reclaimLower);
  const rejectUp = !!(bb && bb.loseUpper);
  const standAbove56 = !!(ema && Number.isFinite(ema.price) && Number.isFinite(ema.ema56) && ema.price > ema.ema56);

  let dir = 'watch';
  let kind = 'idle';
  let label = '观望';
  const reasons = [];

  if (flipUp && goldUp) {
    dir = 'long';
    kind = 'rebound';
    label = '反弹多·金叉';
    reasons.push(`金叉后 K 线从布林下沿走到上沿，短线反弹多（${gold.timeAgoText}）`);
  } else if (flipUp) {
    dir = 'long';
    kind = 'rebound';
    label = '反弹多·下沿走到上沿';
    reasons.push('价格从布林下沿扫到上沿，短线反弹多');
  } else if (flipDn && goldDn) {
    dir = 'short';
    kind = 'dump';
    label = '回落空·死叉';
    reasons.push(`死叉后 K 线从上沿打到下沿，短线回落空（${gold.timeAgoText}）`);
  } else if (flipDn) {
    dir = 'short';
    kind = 'dump';
    label = '回落空·上沿走到下沿';
    reasons.push('价格从布林上沿扫到下沿，短线回落空');
  } else if (closeCross56 === 'up') {
    dir = 'long';
    kind = 'trigger';
    label = reclaim ? '触发多·向上反穿并站回下轨' : '触发多·收盘向上反穿EMA56';
    reasons.push(reclaim ? '收盘向上反穿 EMA56，并站回布林下轨，可作开多时点' : '收盘向上反穿 EMA56，短线触发多');
  } else if (closeCross56 === 'down') {
    dir = 'short';
    kind = 'trigger';
    label = '触发空·收盘向下跌破EMA56';
    reasons.push('收盘向下跌破 EMA56，短线触发空/多单止盈时点');
  } else if (reclaim && standAbove56) {
    dir = 'long';
    kind = 'trigger';
    label = '触发多·站回下轨';
    reasons.push('站回布林下轨，短线可作开多或空单止盈时点');
  } else if (rejectUp) {
    dir = 'short';
    kind = 'trigger';
    label = '触发空·上轨回落';
    reasons.push('从上轨回落，短线减多/看回中轨');
  } else if (standAbove56 && ema.trend === 'long') {
    dir = 'long';
    kind = 'bias';
    label = '站上EMA56·偏多';
    reasons.push('价格在 EMA56 上方，7/21 多头排列');
  } else if (!standAbove56 && ema && ema.trend === 'short') {
    dir = 'short';
    kind = 'bias';
    label = 'EMA56下方·偏空';
    reasons.push('价格在 EMA56 下方，7/21 空头排列');
  } else if (goldUp) {
    dir = 'long';
    kind = 'bias';
    label = '金叉后·偏多';
    reasons.push(`7/21 金叉（${gold.timeAgoText}），等收盘站稳或布林确认`);
  } else if (goldDn) {
    dir = 'short';
    kind = 'bias';
    label = '死叉后·偏空';
    reasons.push(`7/21 死叉（${gold.timeAgoText}）`);
  }

  if (ut) {
    if (ut.buyEvent && dir === 'long' && (kind === 'trigger' || kind === 'rebound')) {
      reasons.push('UT 同步上穿止损');
    } else if (ut.sellEvent && dir === 'short' && (kind === 'trigger' || kind === 'dump')) {
      reasons.push('UT 同步下穿止损');
    } else if (is1m && (kind === 'bias' || kind === 'idle') && ut.buyEvent) {
      dir = 'long';
      kind = 'trigger';
      label = '触发多·UT上穿止损';
      reasons.unshift('收盘价上穿 ATR 跟踪止损，短线触发多');
    } else if (is1m && (kind === 'bias' || kind === 'idle') && ut.sellEvent) {
      dir = 'short';
      kind = 'trigger';
      label = '触发空·UT下穿止损';
      reasons.unshift('收盘价下穿 ATR 跟踪止损，短线触发空/多单止盈时点');
    }
  }

  if (expandEnd) reasons.push('布林阔口结束，波动从极端回到收敛，不宜追突破');
  if (squeezeEnd) reasons.push('布林收口结束、开始开口，等方向确认');
  if (is1m && (kind === 'trigger' || kind === 'rebound')) {
    reasons.push('1m 只作触发，需 5m 跟上再动手');
  }

  return {
    role: is1m ? 'trigger' : 'confirm',
    dir,
    kind,
    label,
    baseLabel: label,
    reason: reasons.join('。') || (is1m ? '等待收盘向上反穿 EMA56 或站回下轨' : '等待跟上 1m 方向'),
    baseReason: reasons.join('。') || (is1m ? '等待收盘向上反穿 EMA56 或站回下轨' : '等待跟上 1m 方向'),
    goldUp,
    goldDn,
    flipUp,
    flipDn,
    expandEnd,
    squeezeEnd,
    reclaim,
    closeCross56,
    standAbove56,
    distPct,
    awaitConfirm: false,
  };
}

/**
 * 1m 触发 / 5m 确认。不算 AT / 中轴 / Keltner，避免 1m 噪音改写共振。
 */
export function evaluateLtfPulse(klines, coin = '', opts = {}) {
  const interval = opts.interval || '1m';
  const ema = evaluateEmaTrendStrategy(klines, coin, opts);
  if (!ema) return null;
  const bb = evaluateBollinger(klines, coin, opts);
  const adx = evaluateAdx(klines, opts);
  const mk = evaluateMacdKdjSignal(klines, coin, opts);
  const g = goldCrossFromKlines(klines, interval);
  const i = g.index;
  let gold = null;
  if (g.last21) {
    gold = {
      dir: g.last21.dir,
      label: g.last21.dir === 'up' ? '金叉7/21' : '死叉7/21',
      barsAgo: i - g.last21.index,
      timeAgoText: formatAgo(i - g.last21.index, interval),
    };
  }
  const distPct = distPctToEma56(ema.price, ema.ema56);
  const ut = evaluateUtBot(klines, { interval });
  const pulse = buildLtfPulse(interval, ema, bb, gold, g.closeCross56, distPct, ut);
  ema.bb = bb;
  ema.adx = adx;
  ema.macdKdj = mk;
  ema.goldCross = gold;
  ema.ut = ut;
  ema.pulse = pulse;
  ema.combined = { dir: pulse.dir, label: pulse.label, reason: pulse.reason };
  const closes = g.closes.filter((v) => Number.isFinite(v));
  ema.spark = closes.slice(-48);
  ema.volume = evaluateVolumePulse(klines, { interval, volMaLen: 20 });
  ema.ltf = true;
  return ema;
}

/** 5m 是否跟上 1m；幂等，可重复 enrich。 */
export function annotateLtfPair(row1m, row5m) {
  if (!row1m || !row1m.pulse) return { row1m, row5m };
  const d1 = row1m.pulse.dir;
  const p1 = row1m.pulse;
  p1.awaitConfirm = false;
  row1m.combined = { dir: p1.dir, label: p1.baseLabel, reason: p1.baseReason };

  if (!row5m || !row5m.pulse) return { row1m, row5m };
  const d5 = row5m.pulse.dir;
  let confirm = 'watch';
  let confirmLabel = row5m.pulse.baseLabel || '观望';
  let confirmReason = row5m.pulse.baseReason || '等待跟上 1m 方向';

  if (d1 === 'long' || d1 === 'short') {
    const word = d1 === 'long' ? '多' : '空';
    if (d5 === d1) {
      confirm = d1;
      confirmLabel = d1 === 'long' ? '跟上·偏多' : '跟上·偏空';
      confirmReason = `5m 方向与 1m ${word}一致，可作确认`;
    } else if (d5 === 'watch') {
      confirm = 'watch';
      confirmLabel = `尚未跟上·等5m${word}`;
      confirmReason = `1m 已偏${word}，5m 还没跟上`;
      p1.awaitConfirm = true;
    } else {
      confirm = 'watch';
      confirmLabel = `方向不一致·1m${word}/5m${d5 === 'long' ? '多' : '空'}`;
      confirmReason = `1m 偏${word}，5m 反向偏${d5 === 'long' ? '多' : '空'}，降权`;
      p1.awaitConfirm = true;
    }
  }

  row5m.pulse = { ...row5m.pulse, confirm, confirmLabel, confirmReason };
  row5m.combined = { dir: confirm === 'watch' ? (d5 === 'long' || d5 === 'short' ? d5 : 'watch') : confirm, label: confirmLabel, reason: confirmReason };

  if (p1.awaitConfirm && (p1.kind === 'trigger' || p1.kind === 'rebound')) {
    row1m.combined = {
      dir: p1.dir,
      label: `${p1.baseLabel}·等5m`,
      reason: `${p1.baseReason}；等 5m 跟上再动手`,
    };
  }
  return { row1m, row5m };
}

export function enrichBoardLtf(board, coins) {
  if (!board) return board;
  const keys = coins || Object.keys(STRATEGY_SYMBOLS);
  for (const coin of keys) {
    const r1 = board['1m'] && board['1m'][coin];
    const r5 = board['5m'] && board['5m'][coin];
    if (!r1 && !r5) continue;
    const next = annotateLtfPair(r1, r5);
    if (next.row1m) board['1m'][coin] = next.row1m;
    if (next.row5m) board['5m'][coin] = next.row5m;
  }
  return board;
}

function execDir(row) {
  const d = row && row.combined && row.combined.dir;
  if (d === 'long' || d === 'short') return d;
  if (row && row.alpha && row.alpha.bull) return 'long';
  if (row && row.alpha && row.alpha.bear) return 'short';
  return 'watch';
}

function ltfDir(row) {
  const d = row && row.pulse && row.pulse.dir;
  if (d === 'long' || d === 'short') return d;
  return 'watch';
}

function htfStanceOf(row) {
  if (row && row.htf && row.htf.stance) return row.htf.stance;
  if (!row || !row.ready) return null;
  return row.macdBull ? 'long-bias' : 'short-bias';
}

function htfMidOf(row) {
  return (row && row.htf && row.htf.midKind) || null;
}

function voteFromStance(stance) {
  if (stance === 'long-only' || stance === 'long-bias') return 'long';
  if (stance === 'short-only' || stance === 'short-bias') return 'short';
  return 'watch';
}

function fmtPctSigned(n, digits = 2) {
  if (!Number.isFinite(n)) return '--';
  const sign = n > 0 ? '+' : '';
  return sign + n.toFixed(digits) + '%';
}

function stanceAllows(stance, dir) {
  if (!stance) return { pass: null, hard: false, detail: '未就绪' };
  if (stance === 'both') return { pass: true, hard: false, detail: '两边都做' };
  if (stance === 'long-only') {
    return dir === 'long'
      ? { pass: true, hard: false, detail: '只做多' }
      : { pass: false, hard: true, detail: '只做多' };
  }
  if (stance === 'short-only') {
    return dir === 'short'
      ? { pass: true, hard: false, detail: '只做空' }
      : { pass: false, hard: true, detail: '只做空' };
  }
  if (stance === 'long-bias') {
    return dir === 'long'
      ? { pass: true, hard: false, detail: '偏多' }
      : { pass: false, hard: false, detail: '偏多' };
  }
  if (stance === 'short-bias') {
    return dir === 'short'
      ? { pass: true, hard: false, detail: '偏空' }
      : { pass: false, hard: false, detail: '偏空' };
  }
  return { pass: true, hard: false, detail: '两边都做' };
}

function mkHistText(row) {
  if (!row || !Number.isFinite(row.hist)) return 'Hist --';
  return `柱 ${formatMacdHist(row.hist)}`;
}

/**
 * 多周期对照 → 开仓资格清单 + 预测。不改写共振。
 */
export function evaluateTfForecast(input) {
  const { r1m, r5m, r15, r1h, h4, d1, w1, shortHistory } = input || {};
  const hasCore = !!(r15 || r1h || d1 || h4);
  if (!hasCore) return null;

  const d1m = ltfDir(r1m);
  const d5m = ltfDir(r5m);
  const d15 = execDir(r15);
  const d1h = execDir(r1h);
  const stW = htfStanceOf(w1);
  const stD = htfStanceOf(d1);
  const st4 = htfStanceOf(h4);
  const vW = voteFromStance(stW);
  const vD = voteFromStance(stD);
  const v4 = voteFromStance(st4);
  const mid4 = htfMidOf(h4);
  const pulse1 = r1m && r1m.pulse;
  const confirm5 = r5m && r5m.pulse && r5m.pulse.confirm;

  let longVotes = 0;
  let shortVotes = 0;
  const addVote = (d) => {
    if (d === 'long') longVotes += 1;
    else if (d === 'short') shortVotes += 1;
  };
  addVote(vW);
  addVote(vD);
  addVote(v4);
  addVote(d1h);
  addVote(d15);
  addVote(d5m);
  addVote(d1m);
  if (mid4 === 'oversold') longVotes += 1;
  if (mid4 === 'strong' || mid4 === 'firm') longVotes += 1;
  if (mid4 === 'weak' || mid4 === 'soft' || mid4 === 'weakening') shortVotes += 1;

  const reboundLong = d1m === 'long' && (pulse1 && (pulse1.kind === 'rebound' || pulse1.kind === 'trigger'))
    && (mid4 === 'oversold' || mid4 === 'weak' || vD === 'short' || v4 === 'short');
  const dumpShort = d1m === 'short' && (pulse1 && (pulse1.kind === 'dump' || pulse1.kind === 'trigger'))
    && (mid4 === 'strong' || mid4 === 'firm' || vD === 'long' || v4 === 'long');

  let side = 'watch';
  let badge = '震荡观望';
  if (reboundLong) {
    side = 'long';
    badge = '反弹多';
  } else if (dumpShort) {
    side = 'short';
    badge = '回落空';
  } else if (d1m !== 'watch' && (d5m === d1m || confirm5 === d1m) && (d1h === d1m || d15 === d1m || vD === d1m)) {
    side = d1m;
    badge = (vD === d1m && (mid4 === 'strong' || mid4 === 'firm' || mid4 === 'weak' || mid4 === 'soft'))
      ? (d1m === 'long' ? '强多' : '强空')
      : (d1m === 'long' ? '偏多' : '偏空');
  } else if (d1h !== 'watch' && (vD === d1h || v4 === d1h)) {
    side = d1h;
    badge = d1h === 'long' ? '偏多' : '偏空';
  } else if (longVotes > shortVotes + 1) {
    side = 'long';
    badge = '偏多';
  } else if (shortVotes > longVotes + 1) {
    side = 'short';
    badge = '偏空';
  } else {
    side = longVotes >= shortVotes ? 'long' : 'short';
    badge = side === 'long' ? '震荡偏多' : '震荡偏空';
  }

  const dirWord = side === 'long' ? '多' : '空';
  const checks = [];
  const push = (id, name, pass, detail, hard = false) => {
    checks.push({ id, name, pass, detail: detail || '', hard: !!hard });
  };

  const aW = stanceAllows(stW, side);
  const wMacd = w1 && (w1.weeklyMacd || (w1.htf && w1.htf.weeklyMacd));
  const wVol = w1 && (w1.volume || (w1.htf && w1.htf.volume));
  let wDetail = aW.detail;
  if (wMacd) {
    wDetail = `上周柱 ${histText(wMacd.closedHist)} · ${wMacd.stanceLabel}`;
    if (Number.isFinite(wMacd.formingHist)) wDetail += ` · 本周柱 ${histText(wMacd.formingHist)}未收`;
  }
  if (wVol && wVol.label) {
    wDetail += ` · 周量${wVol.label}${Number.isFinite(wVol.ratio) ? ' ' + wVol.ratio.toFixed(2) + 'x' : ''}`;
  }
  push('1w', '1w 周线MACD', aW.pass, wDetail, aW.hard);
  const aD = stanceAllows(stD, side);
  const dDetail = d1
    ? `${aD.detail} · ${d1.macdBull ? '日线多头' : '日线空头'} · ${mkHistText(d1)}`
    : '未就绪';
  push('1d', '1d 环境允许', aD.pass, dDetail, aD.hard);

  let midPass = null;
  let midDetail = '未就绪';
  let midHard = false;
  if (h4 && h4.htf) {
    const dist = Number.isFinite(h4.htf.distPct) ? `距EMA56 ${fmtPctSigned(h4.htf.distPct)}` : '';
    const zone = h4.htf.bb ? h4.htf.bb.zoneLabel : '';
    midDetail = [h4.htf.midState, dist, zone, mkHistText(h4)].filter(Boolean).join(' · ');
    if (side === 'long') {
      midPass = mid4 === 'oversold' || mid4 === 'weakening' || mid4 === 'firm' || mid4 === 'strong' || mid4 === 'neutral';
      if (mid4 === 'weak' || mid4 === 'soft') midPass = reboundLong;
    } else {
      midPass = mid4 === 'strong' || mid4 === 'firm' || mid4 === 'weakening' || mid4 === 'weak' || mid4 === 'soft' || mid4 === 'neutral';
      if (mid4 === 'oversold') midPass = dumpShort;
    }
  }
  push('4h', '4h 中期配合', midPass, midDetail, midHard);

  const h1Label = r1h && r1h.combined ? r1h.combined.label : '未就绪';
  const h1Pass = !r1h ? null : d1h === side ? true : d1h === 'watch' ? false : (reboundLong || dumpShort);
  push('1h', '1h 结构同向', h1Pass, d1h === 'watch' ? `${h1Label}` : `${side === d1h ? '同向' : '反向'} · ${h1Label}`);

  const chSrc = (r1h && r1h.srChannels) || (h4 && h4.srChannels) || null;
  const chQ = classifySrChannelCheck(chSrc, side);
  push('srch', '结构通道', chQ.pass, chQ.detail, false);

  const m15Label = r15 && r15.combined ? r15.combined.label : '未就绪';
  let m15Pass = !r15 ? null : d15 === side;
  if (r15 && d15 === 'watch' && r15.bb) {
    const z = r15.bb.zone;
    if (side === 'long' && (z === 'lower' || z === 'below' || z === 'lowerMid' || r15.bb.reclaimLower)) m15Pass = true;
    if (side === 'short' && (z === 'upper' || z === 'above' || z === 'upperMid' || r15.bb.loseUpper)) m15Pass = true;
  }
  const m15Detail = r15 && r15.bb
    ? `${d15 === 'watch' ? '无方向' : (d15 === side ? '同向' : '反向')} · ${r15.bb.label}`
    : m15Label;
  push('15m', '15m 结构', m15Pass, m15Detail);

  const p5Pass = !r5m ? null
    : (confirm5 === side || d5m === side);
  const p5Label = r5m && r5m.combined ? r5m.combined.label : '未就绪';
  push('5m', '5m 跟上 1m', p5Pass, p5Label);

  const t1Pass = !r1m ? null
    : d1m === side && pulse1 && (pulse1.kind === 'trigger' || pulse1.kind === 'rebound' || pulse1.kind === 'dump' || pulse1.kind === 'bias');
  const t1HardNeed = pulse1 && (pulse1.kind === 'trigger' || pulse1.kind === 'rebound' || pulse1.kind === 'dump');
  const t1Label = r1m && r1m.combined ? r1m.combined.label : '未就绪';
  push('1m', '1m 触发', t1Pass, t1Label);

  const bbRow = r15 || r1h;
  let bbPass = null;
  let bbDetail = '未就绪';
  if (bbRow && bbRow.bb) {
    bbDetail = bbRow.bb.label;
    if (bbRow.bb.width === 'squeeze') {
      bbPass = false;
      bbDetail = `${bbRow.bb.widthLabel} · 闭口不追`;
    } else {
      bbPass = true;
      if (bbRow.bb.expandEnd) bbDetail += ' · 阔口结束';
      if (bbRow.bb.squeezeEnd) bbDetail += ' · 收口结束开口';
    }
  }
  push('bb', '布林可动手', bbPass, bbDetail);

  let alignPass = null;
  let alignDetail = '未就绪';
  if (r1m || r1h) {
    if (d1h === 'watch' && d1m === 'watch') {
      alignPass = false;
      alignDetail = '1h/1m 都无方向';
    } else if (d1h === 'watch') {
      alignPass = false;
      alignDetail = `1h 无方向，1m ${d1m === 'long' ? '多' : d1m === 'short' ? '空' : '平'}`;
    } else if (d1m === 'watch') {
      alignPass = false;
      alignDetail = `1h ${d1h === 'long' ? '多' : '空'}，1m 未触发`;
    } else if (d1h === d1m) {
      alignPass = true;
      alignDetail = `顺势 ${d1m === 'long' ? '多' : '空'}`;
    } else if (reboundLong || dumpShort) {
      alignPass = true;
      alignDetail = d1m === 'long' ? '1h空/1m多 · 逆势反弹多' : '1h多/1m空 · 逆势回落空';
    } else {
      alignPass = false;
      alignDetail = `1h ${d1h === 'long' ? '多' : '空'} vs 1m ${d1m === 'long' ? '多' : '空'}`;
    }
  }
  push('align', '周期对齐', alignPass, alignDetail);

  const failed = checks.filter((c) => c.pass === false).map((c) => c.name);
  const hardBlock = checks.some((c) => c.pass === false && c.hard);
  const passN = checks.filter((c) => c.pass === true).length;
  const knownN = checks.filter((c) => c.pass === true || c.pass === false).length;
  const trigOk = t1Pass === true && t1HardNeed;
  const confOk = p5Pass === true;
  const bbOk = bbPass !== false;

  let predDir = 'watch';
  let predLabel = '观望';
  let predReason = '多周期尚未对齐，先不当开仓。';

  if (side === 'watch') {
    predLabel = '观望';
    predReason = '多空票数接近，当震荡处理。';
  } else if (trigOk && confOk && bbOk && !hardBlock && h1Pass) {
    predDir = side;
    predLabel = side === 'long' ? '试多' : '试空';
    predReason = `1m 触发且 5m 跟上，${dirWord}向结构同向。`;
    if (badge === '反弹多' || badge === '回落空') {
      predLabel = side === 'long' ? '轻仓试多' : '轻仓试空';
      predReason = badge === '反弹多'
        ? '大周期偏空/超跌，1m 反弹多只作轻仓或空单止盈。'
        : '大周期偏多，1m 回落空只作轻仓或多单止盈。';
    }
  } else if (trigOk && confOk && (reboundLong || dumpShort)) {
    predDir = side;
    predLabel = side === 'long' ? '轻仓试多' : '轻仓试空';
    predReason = hardBlock
      ? `背景${aW.detail || aD.detail}，1m 形态只能轻仓。`
      : (reboundLong ? '超跌/空头背景下的 1m 反弹多。' : '强势/多头背景下的 1m 回落空。');
  } else if (trigOk && !confOk) {
    predLabel = '等5m确认';
    predReason = `1m 已偏${dirWord}，等 5m 跟上再动手。`;
  } else if (!trigOk && (h1Pass || m15Pass) && (aD.pass || aW.pass) && !hardBlock) {
    predLabel = '等1m触发';
    predReason = side === 'long'
      ? '大周期允许做多，等 1m 收盘向上反穿 EMA56 或站回布林。'
      : '大周期允许做空，等 1m 收盘向下跌破 EMA56 或从上轨回落。';
  } else if (bbPass === false) {
    predLabel = '闭口观望';
    predReason = '布林收口，即使方向对也不追。';
  } else if (hardBlock) {
    predLabel = '方向受限';
    predReason = `背景${stD === 'long-only' || stW === 'long-only' ? '只做多' : '只做空'}，反向单不做。`;
  }

  // 周线 / 日线没读到时，「只做多 / 只做空」无从判断，不能当成没有限制。
  // 例外：新币上市太短，本来就算不出来（shortHistory），照旧放行但写明。
  const short = shortHistory || {};
  const unread = [!stW && !short['1w'] ? '周线' : '', !stD && !short['1d'] ? '日线' : ''].filter(Boolean);
  const tooNew = [!stW && short['1w'] ? '周线' : '', !stD && short['1d'] ? '日线' : ''].filter(Boolean);
  if (predDir !== 'watch' && unread.length) {
    predDir = 'watch';
    predLabel = '背景未就绪';
    predReason = `${unread.join('、')}没读到，无法确认大周期是否允许，先不开。`;
  } else if (predDir !== 'watch' && tooNew.length) {
    predReason += ` 上市时间短，没有${tooNew.join('、')}限制可参考。`;
  }

  const trying = /试多|试空/.test(predLabel);
  if (trying && chQ) {
    if (chQ.pass === false) {
      predReason += side === 'long' ? ' 现价卡在阻力带，仓位宜轻。' : ' 现价卡在支撑带，仓位宜轻。';
    } else if (chQ.pass === null && /等回踩通道/.test(chQ.detail || '')) {
      predReason += ' 现价在通道之间，等回踩通道。';
    }
  }
  const ut1 = r1m && r1m.ut;
  if (trying && ut1 && ut1.stopText) {
    predReason += ` 1m UT止损 ${ut1.stopText}。`;
  }

  const distSrc = r15 || r1h || r1m;
  const distPct = distSrc && Number.isFinite(distSrc.price) && Number.isFinite(distSrc.ema56)
    ? (distSrc.price / distSrc.ema56 - 1) * 100
    : (h4 && h4.htf && h4.htf.distPct);
  const adxSrc = (r1h && r1h.adx) || (h4 && (h4.htf && h4.htf.adx || h4.adx));
  const bbSrc = (r15 && r15.bb) || (r1h && r1h.bb);
  const volSrc = (r15 && r15.volume) || (r1h && r1h.volume) || (r5m && r5m.volume);
  const metaBits = [
    Number.isFinite(distPct) ? `dist ${fmtPctSigned(distPct)}` : null,
    adxSrc && Number.isFinite(adxSrc.adx) ? `ADX ${adxSrc.adx.toFixed(1)}` : null,
    bbSrc && Number.isFinite(bbSrc.bandwidthPct) ? `带宽 ${bbSrc.bandwidthPct.toFixed(2)}%` : null,
    bbSrc && Number.isFinite(bbSrc.pctB) ? `布林位置 ${(bbSrc.pctB * 100).toFixed(0)}%` : null,
    volSrc && volSrc.label
      ? `量 ${volSrc.label}${Number.isFinite(volSrc.ratio) ? ' ' + volSrc.ratio.toFixed(2) + 'x' : ''}`
      : null,
    wMacd && Number.isFinite(wMacd.closedHist) ? `周柱 ${histText(wMacd.closedHist)}` : null,
    ut1 && ut1.stopText ? `UT止损 ${ut1.stopText}` : null,
  ].filter(Boolean);

  const mark = (d, stance) => {
    if (stance === 'both') return '两边';
    if (d === 'long') return '多';
    if (d === 'short') return '空';
    return '观望';
  };
  const voteBits = [
    w1 ? `1w${mark(vW, stW)}` : null,
    d1 ? `1d${mark(vD, stD)}` : null,
    h4 ? `4h${h4.htf && h4.htf.midState ? h4.htf.midState : mark(v4, st4)}` : null,
    r1h ? `1h${mark(d1h)}` : null,
    r15 ? `15m${mark(d15)}` : null,
    r5m ? `5m${mark(d5m)}` : null,
    r1m ? `1m${mark(d1m)}` : null,
  ].filter(Boolean);

  return {
    ready: true,
    side,
    badge,
    badgeDir: side === 'watch' ? 'watch' : side,
    meta: metaBits.join(' · '),
    votes: voteBits.join(' · '),
    checks,
    failed,
    passN,
    knownN,
    pred: { dir: predDir, label: predLabel, reason: predReason },
    rebound: reboundLong,
    dump: dumpShort,
  };
}

/** 把 btc / btcusdt / BTC-USDT 收成 { coin, symbol }，规则与看板临时币对相同。 */
export function parseTradeSymbol(raw) {
  let s = String(raw || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!s) return null;
  if (s.endsWith('USD') && !s.endsWith('USDT')) s += 'T';
  if (!s.endsWith('USDT')) s += 'USDT';
  const coin = s.slice(0, -4);
  if (!coin || coin.length < 2 || coin.length > 15) return null;
  if (!/^[A-Z0-9]+$/.test(coin)) return null;
  return { coin, symbol: s };
}

function fmtAdvicePx(n, ref) {
  if (!Number.isFinite(n)) return '--';
  const p = Number.isFinite(ref) ? Math.abs(ref) : Math.abs(n);
  if (p >= 1000) return Math.round(n).toLocaleString('en-US');
  if (p >= 100) return n.toFixed(2);
  if (p >= 1) return n.toFixed(4);
  return n.toFixed(6);
}

function round4(n) {
  return Math.round(n * 10000) / 10000;
}

function pickAdvicePrice(r1m, r5m, r15, r1h, h4) {
  const rows = [r1m, r5m, r15, r1h, h4];
  for (const row of rows) {
    const p = row && Number.isFinite(row.price) ? row.price
      : (row && row.htf && Number.isFinite(row.htf.price) ? row.htf.price : null);
    if (Number.isFinite(p) && p > 0) return p;
  }
  return null;
}

function mapAdviceAction(pred) {
  const label = (pred && pred.label) || '观望';
  if (/试多/.test(label)) {
    return { action: 'long', actionLabel: '做多', light: /轻仓/.test(label) };
  }
  if (/试空/.test(label)) {
    return { action: 'short', actionLabel: '做空', light: /轻仓/.test(label) };
  }
  return { action: 'wait', actionLabel: '等待', light: false, waitLabel: label };
}

function pushAdviceLevel(list, price, source, tf, rank, use) {
  if (!Number.isFinite(price) || price <= 0) return;
  list.push({ price, source, tf, rank: rank || 0, use: use || 'both' });
}

function levelFitsSide(lv, side, asStop) {
  const use = lv.use || 'both';
  if (use === 'both') return true;
  if (asStop) return side === 'long' ? use === 'sup' : use === 'res';
  return side === 'long' ? use === 'res' : use === 'sup';
}

function collectAdviceLevels(rows, price) {
  const stops = [];
  const targets = [];
  const r1m = rows.r1m;
  const r15 = rows.r15;
  const r1h = rows.r1h;
  const h4 = rows.h4;

  const ut = r1m && r1m.ut;
  if (ut && Number.isFinite(ut.stop)) {
    pushAdviceLevel(stops, ut.stop, '1m UT跟踪止损', '1m', 100, 'both');
  }

  const takeSr = (sr, tf, rank) => {
    if (!sr) return;
    pushAdviceLevel(stops, sr.support, `${tf} 支撑`, tf, rank, 'sup');
    pushAdviceLevel(targets, sr.support, `${tf} 支撑`, tf, rank, 'sup');
    pushAdviceLevel(stops, sr.resistance, `${tf} 阻力`, tf, rank, 'res');
    pushAdviceLevel(targets, sr.resistance, `${tf} 阻力`, tf, rank, 'res');
  };
  takeSr(r15 && r15.sr, '15m', 92);
  takeSr(r1h && r1h.sr, '1h', 66);
  takeSr(h4 && h4.sr, '4h', 42);

  const takeCh = (ch, tf, rank) => {
    if (!ch || !ch.ready) return;
    if (ch.insideChannel) {
      pushAdviceLevel(stops, ch.insideChannel.low, `${tf} 通道下沿`, tf, rank, 'sup');
      pushAdviceLevel(targets, ch.insideChannel.low, `${tf} 通道下沿`, tf, rank, 'sup');
      pushAdviceLevel(stops, ch.insideChannel.high, `${tf} 通道上沿`, tf, rank, 'res');
      pushAdviceLevel(targets, ch.insideChannel.high, `${tf} 通道上沿`, tf, rank, 'res');
    }
    if (ch.nearestSup) {
      pushAdviceLevel(stops, ch.nearestSup.low, `${tf} 支撑带下沿`, tf, rank, 'sup');
      pushAdviceLevel(targets, ch.nearestSup.high, `${tf} 支撑带上沿`, tf, rank - 2, 'sup');
    }
    if (ch.nearestRes) {
      pushAdviceLevel(targets, ch.nearestRes.low, `${tf} 阻力带下沿`, tf, rank, 'res');
      pushAdviceLevel(stops, ch.nearestRes.high, `${tf} 阻力带上沿`, tf, rank - 2, 'res');
    }
  };
  takeCh(r1h && r1h.srChannels, '1h', 64);
  takeCh(h4 && h4.srChannels, '4h', 40);

  const takeBb = (bb, tf, midRank, railRank) => {
    if (!bb) return;
    pushAdviceLevel(targets, bb.mid, `${tf} 布林中轨`, tf, midRank, 'both');
    pushAdviceLevel(stops, bb.mid, `${tf} 布林中轨`, tf, midRank - 8, 'both');
    pushAdviceLevel(targets, bb.upper, `${tf} 布林上轨`, tf, railRank, 'res');
    pushAdviceLevel(stops, bb.upper, `${tf} 布林上轨`, tf, railRank, 'res');
    pushAdviceLevel(targets, bb.lower, `${tf} 布林下轨`, tf, railRank, 'sup');
    pushAdviceLevel(stops, bb.lower, `${tf} 布林下轨`, tf, railRank, 'sup');
  };
  takeBb(r15 && r15.bb, '15m', 88, 82);
  takeBb(r1h && r1h.bb, '1h', 58, 54);

  const takeKc = (kc, tf) => {
    if (!kc || !kc.ready) return;
    pushAdviceLevel(targets, kc.midline, `${tf} KC中轨`, tf, tf === '15m' ? 78 : 56, 'both');
    pushAdviceLevel(stops, kc.outerLower, `${tf} KC外下轨`, tf, tf === '15m' ? 74 : 52, 'sup');
    pushAdviceLevel(stops, kc.outerUpper, `${tf} KC外上轨`, tf, tf === '15m' ? 74 : 52, 'res');
  };
  takeKc(r15 && r15.keltner, '15m');
  takeKc(r1h && r1h.keltner, '1h');

  if (Number.isFinite(price)) {
    const midStopLong = price * (1 - 1.5 / 100);
    const midStopShort = price * (1 + 1.5 / 100);
    pushAdviceLevel(stops, midStopLong, '15m 中轴1.5%', '15m', 70);
    pushAdviceLevel(stops, midStopShort, '15m 中轴1.5%', '15m', 70);
    pushAdviceLevel(stops, price * (1 - STOP_PCT / 100), `EMA止损 ${STOP_PCT}%`, '1m', 28);
    pushAdviceLevel(stops, price * (1 + STOP_PCT / 100), `EMA止损 ${STOP_PCT}%`, '1m', 28);
    pushAdviceLevel(targets, price * (1 + TAKE_PCT / 100), `EMA止盈 ${TAKE_PCT}%`, '1m', 22);
    pushAdviceLevel(targets, price * (1 - TAKE_PCT / 100), `EMA止盈 ${TAKE_PCT}%`, '1m', 22);
  }

  return { stops, targets };
}

function dedupeAdviceLevels(list, price) {
  const sorted = list.slice().sort((a, b) => {
    if (b.rank !== a.rank) return b.rank - a.rank;
    return Math.abs(a.price - price) - Math.abs(b.price - price);
  });
  const out = [];
  for (const item of sorted) {
    const near = out.find((x) => Math.abs(x.price / item.price - 1) < 0.0006);
    if (near) continue;
    out.push(item);
  }
  return out;
}

function packAdviceLevel(item, ref, extra = {}) {
  const pct = ((item.price / ref) - 1) * 100;
  return {
    price: item.price,
    text: fmtAdvicePx(item.price, ref),
    source: item.source,
    tf: item.tf,
    pct: round4(pct),
    pctText: fmtPctSigned(pct),
    ...extra,
  };
}

function nearer(a, b, price) {
  return Math.abs(a.price - price) - Math.abs(b.price - price);
}

function pickStopForSide(levels, price, side) {
  const minPct = 0.08;
  const maxPct = 2.5;
  const wantBelow = side === 'long';
  const pool = levels.filter((lv) => {
    if (!levelFitsSide(lv, side, true)) return false;
    if (wantBelow ? !(lv.price < price) : !(lv.price > price)) return false;
    const d = Math.abs(lv.price / price - 1) * 100;
    return d >= minPct;
  });
  const scalp = pool.filter((lv) => Math.abs(lv.price / price - 1) * 100 <= maxPct);
  const use = scalp.length ? scalp : pool;
  if (!use.length) return null;
  const ut = use.find((lv) => lv.tf === '1m' && /UT/.test(lv.source));
  if (ut) return ut;
  const tf15 = use.filter((lv) => lv.tf === '15m').sort((a, b) => nearer(a, b, price));
  if (tf15[0]) return tf15[0];
  const tf1h = use.filter((lv) => lv.tf === '1h').sort((a, b) => nearer(a, b, price));
  if (tf1h[0]) return tf1h[0];
  return use.slice().sort((a, b) => {
    if (b.rank !== a.rank) return b.rank - a.rank;
    return nearer(a, b, price);
  })[0];
}

function pickTargetsForSide(levels, price, side) {
  const minPct = 0.08;
  const maxPct = 3.0;
  const wantAbove = side === 'long';
  const pool = levels.filter((lv) => {
    if (!levelFitsSide(lv, side, false)) return false;
    if (wantAbove ? !(lv.price > price) : !(lv.price < price)) return false;
    const d = Math.abs(lv.price / price - 1) * 100;
    return d >= minPct;
  }).sort((a, b) => nearer(a, b, price));
  const scalp = pool.filter((lv) => Math.abs(lv.price / price - 1) * 100 <= maxPct);
  const near15 = scalp.filter((lv) => lv.tf === '15m');
  const near1h = scalp.filter((lv) => lv.tf === '1h');
  const primary = near15[0] || near1h[0] || scalp[0] || pool[0] || null;
  const rest = pool.filter((lv) => {
    if (!primary) return true;
    if (Math.abs(lv.price / primary.price - 1) < 0.0006) return false;
    if (side === 'long') return lv.price > primary.price;
    return lv.price < primary.price;
  });
  const nextNear = rest.filter((lv) => lv.tf === '15m' || lv.tf === '1h');
  const next = nextNear[0] || rest[0] || null;
  const stretch = rest.find((lv) => lv !== next && (lv.tf === '4h' || /EMA止盈/.test(lv.source))) || rest[1] || null;
  return { primary, next, stretch };
}

/**
 * 超短线建议：方向跟开仓资格，止盈止损跟 1m UT + 15m/1h 结构。
 * 不改 combineEmaAlpha / 共振。
 */
export function buildTradeAdvice(input) {
  const { coin, symbol, r1m, r5m, r15, r1h, h4, d1, w1, missing, shortHistory } = input || {};
  const forecast = evaluateTfForecast({ r1m, r5m, r15, r1h, h4, d1, w1, shortHistory });
  const price = pickAdvicePrice(r1m, r5m, r15, r1h, h4);
  if (!forecast || !Number.isFinite(price)) {
    return {
      ok: false,
      coin: coin || '',
      symbol: symbol || '',
      error: 'K 线不足，无法按开仓资格分析',
      missing: missing || [],
    };
  }

  const mapped = mapAdviceAction(forecast.pred);
  const planSide = mapped.action === 'wait'
    ? (forecast.side === 'long' || forecast.side === 'short' ? forecast.side : null)
    : mapped.action;
  const chCheck = (forecast.checks || []).find((c) => c.id === 'srch');
  const light = mapped.light || (mapped.action !== 'wait' && chCheck && chCheck.pass === false);
  const size = mapped.action === 'wait' ? 'none' : (light ? 'light' : 'normal');
  const sizeLabel = mapped.action === 'wait' ? '不开仓' : (light ? '轻仓' : '标准');

  const raw = collectAdviceLevels({ r1m, r15, r1h, h4 }, price);
  const stopLevels = dedupeAdviceLevels(raw.stops, price);
  const targetLevels = dedupeAdviceLevels(raw.targets, price);

  let stop = null;
  let targetPick = { primary: null, next: null, stretch: null };
  if (planSide === 'long' || planSide === 'short') {
    stop = pickStopForSide(stopLevels, price, planSide);
    targetPick = pickTargetsForSide(targetLevels, price, planSide);
  }

  const packedStop = stop ? packAdviceLevel(stop, price, { role: 'primary' }) : null;
  const packedTargets = [];
  if (targetPick.primary) packedTargets.push(packAdviceLevel(targetPick.primary, price, { role: 'primary' }));
  if (targetPick.next) packedTargets.push(packAdviceLevel(targetPick.next, price, { role: 'next' }));
  if (targetPick.stretch) packedTargets.push(packAdviceLevel(targetPick.stretch, price, { role: 'stretch' }));

  let rr = null;
  if (packedStop && packedTargets[0]) {
    const risk = Math.abs(price - packedStop.price);
    const reward = Math.abs(packedTargets[0].price - price);
    if (risk > 0) rr = round4(reward / risk);
  }

  const knownN = forecast.knownN || 0;
  const passN = forecast.passN || 0;
  let confidence = knownN ? passN / knownN : 0;
  if (mapped.action === 'wait') confidence = Math.min(confidence, 0.45);
  if (light) confidence = Math.min(confidence, 0.6);
  if (mapped.action !== 'wait' && !light) confidence = Math.max(confidence, 0.55);
  confidence = round4(Math.max(0, Math.min(1, confidence)));

  const entry = {
    price,
    text: fmtAdvicePx(price, price),
    note: '现价参考，市价想象，看板不下单',
  };

  const miss = Array.isArray(missing) ? missing.filter(Boolean) : [];
  const horizonNote = '超短线：1m 触发、5m 确认、15m 结构；1h 近端结构；4h/1d/1w 只作背景。';
  const planNote = mapped.action === 'wait'
    ? (planSide === 'long'
      ? '当前等待，下面为止盈止损预案（若之后按偏多动手）。'
      : planSide === 'short'
        ? '当前等待，下面为止盈止损预案（若之后按偏空动手）。'
        : '当前等待，方向未明，先不当开仓。')
    : (mapped.action === 'long' ? '按做多给出止盈止损。' : '按做空给出止盈止损。');

  const adviceBits = [mapped.actionLabel];
  if (mapped.action === 'wait' && mapped.waitLabel) adviceBits.push(mapped.waitLabel);
  else if (light) adviceBits.push(sizeLabel);
  if (packedStop) adviceBits.push(`止损 ${packedStop.text}`);
  if (packedTargets[0]) adviceBits.push(`止盈 ${packedTargets[0].text}`);
  const advice = adviceBits.join(' · ');

  return {
    ok: true,
    coin,
    symbol,
    advice,
    horizon: 'scalp',
    horizonLabel: '超短线',
    horizonNote,
    price,
    priceText: fmtAdvicePx(price, price),
    action: mapped.action,
    actionLabel: mapped.actionLabel,
    waitLabel: mapped.waitLabel || null,
    size,
    sizeLabel,
    light,
    confidence,
    badge: forecast.badge,
    pred: forecast.pred,
    entry,
    stop: packedStop,
    targets: packedTargets,
    rr,
    rrText: rr == null ? '--' : rr.toFixed(2),
    planOnly: mapped.action === 'wait',
    planSide,
    planNote,
    forecast: {
      side: forecast.side,
      badge: forecast.badge,
      votes: forecast.votes,
      meta: forecast.meta,
      passN: forecast.passN,
      knownN: forecast.knownN,
      failed: forecast.failed,
      checks: forecast.checks,
      rebound: forecast.rebound,
      dump: forecast.dump,
    },
    missing: miss,
    disclaimer: '看板分析，不下单。' + horizonNote,
    fetchedAt: Date.now(),
  };
}

