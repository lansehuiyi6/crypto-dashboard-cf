/**
 * K 线拉取（扫描脚本 / Worker 兜底）
 */
import {
  STRATEGY_SYMBOLS,
  evaluateEmaTrendStrategy,
  evaluateMacdKdjSignal,
  evaluateAdx,
  evaluateHtfContext,
  annotateMacdKdjContext,
  annotateKeltnerWithHtfAdx,
  attachAlphaTrend,
  evaluateLtfPulse,
  annotateLtfPair,
  parseTradeSymbol,
  buildTradeAdvice,
  resampleLast,
  toDominanceKlines,
  INTERVAL_MS,
  EXEC_INTERVALS,
  HTF_INTERVALS,
} from '../public/ema-core.js';
// attachAlphaTrend used for richer USDT.D rows

export { STRATEGY_SYMBOLS, evaluateEmaTrendStrategy, evaluateMacdKdjSignal };

const CG_IDS = {
  BTC: 'bitcoin',
  ETH: 'ethereum',
  BNB: 'binancecoin',
  SOL: 'solana',
  XRP: 'ripple',
  XAU: 'pax-gold',
};
const CG = 'https://api.coingecko.com/api/v3';
const KLINE_LIMIT = 160;
const SYMBOL_ALIASES = {
  XAUUSDT: ['XAUUSDT', 'PAXGUSDT'],
};
const FETCH_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (compatible; CryptoDashboard/1.0)',
  Accept: 'application/json',
};
const BYBIT_INTERVAL = {
  '1m': '1',
  '5m': '5',
  '15m': '15',
  '1h': '60',
  '4h': '240',
  '1d': 'D',
  '1w': 'W',
};
// 日线 / 周线一律用 UTC 0 点、周一开盘，和 Bybit / 币安一致；OKX、Bitget 默认是 UTC+8
const OKX_BAR = {
  '1m': '1m',
  '5m': '5m',
  '15m': '15m',
  '1h': '1H',
  '4h': '4H',
  '1d': '1Dutc',
  '1w': '1Wutc',
};
const BITGET_GRAN = {
  '1m': '1m',
  '5m': '5m',
  '15m': '15m',
  '1h': '1H',
  '4h': '4H',
  '1d': '1Dutc',
  '1w': '1Wutc',
};
const GATE_INTERVAL = {
  '1m': '1m',
  '5m': '5m',
  '15m': '15m',
  '1h': '1h',
  '4h': '4h',
  '1d': '1d',
  '1w': '1w', // 不能用 7d：那是从周四起算的
};
function klineMinBars(interval, opts = {}) {
  if (Number.isFinite(Number(opts.minBars))) return Number(opts.minBars);
  if (interval === '1w') return 40;
  if (interval === '1d') return 50;
  return 80;
}

function usdtBase(symbol) {
  const s = String(symbol || '');
  return s.endsWith('USDT') ? s.slice(0, -4) : s;
}

function toBinanceRows(bars) {
  return bars.map((b) => [
    Number(b.t),
    String(b.o),
    String(b.h),
    String(b.l),
    String(b.c),
    String(b.v),
    Number(b.t),
    String(b.q || 0),
  ]);
}

async function fetchJson(url, timeoutMs = 4000) {
  const ac = typeof AbortSignal !== 'undefined' && AbortSignal.timeout
    ? AbortSignal.timeout(timeoutMs)
    : undefined;
  const res = await fetch(url, { headers: FETCH_HEADERS, signal: ac });
  let data = null;
  try { data = await res.json(); } catch { data = null; }
  return { res, data };
}

/** 交易所正常返回、但根数不够。多半是新币上市太短，和请求失败要分开 */
function shortError(message, n) {
  const e = new Error(message);
  e.shortHistory = n > 0;
  return e;
}

function acceptKlines(data, minBars) {
  return Array.isArray(data) && data.length >= minBars ? data : null;
}

async function fetchBinanceKlines(sym, interval, limit, minBars) {
  // 新币常只有 U 本位合约，没有现货。先 fapi，现货 400 不代表合约没有。
  const urls = [
    `https://fapi.binance.com/fapi/v1/klines?symbol=${sym}&interval=${interval}&limit=${limit}`,
    `https://data-api.binance.vision/api/v3/klines?symbol=${sym}&interval=${interval}&limit=${limit}`,
    `https://api.binance.com/api/v3/klines?symbol=${sym}&interval=${interval}&limit=${limit}`,
  ];
  let lastErr = null;
  for (const url of urls) {
    try {
      const { res, data } = await fetchJson(url);
      if (!res.ok) {
        lastErr = new Error(`klines ${sym} ${res.status}`);
        continue;
      }
      const rows = acceptKlines(data, minBars);
      if (rows) return rows;
      lastErr = new Error(`klines ${sym} short ${Array.isArray(data) ? data.length : 0}`);
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error(`klines ${sym} failed`);
}

async function fetchBybitKlines(sym, interval, limit, minBars) {
  const iv = BYBIT_INTERVAL[interval];
  if (!iv) throw new Error(`bybit interval ${interval}`);
  const n = Math.min(Math.max(limit, minBars), 1000);
  let lastErr = null;
  for (const category of ['linear', 'spot']) {
    const url = `https://api.bybit.com/v5/market/kline?category=${category}&symbol=${sym}&interval=${iv}&limit=${n}`;
    try {
      const { res, data } = await fetchJson(url);
      if (!res.ok) {
        lastErr = new Error(`bybit ${sym} ${res.status}`);
        continue;
      }
      if (data && Number(data.retCode) !== 0) {
        lastErr = new Error(`bybit ${sym} ${data.retMsg || data.retCode}`);
        if (Number(data.retCode) === 10001) continue;
        continue;
      }
      const list = data && data.result && Array.isArray(data.result.list) ? data.result.list : [];
      if (list.length < minBars) {
        lastErr = shortError(`bybit ${sym} short ${list.length}`, list.length);
        continue;
      }
      const oldest = list.slice().reverse();
      return toBinanceRows(oldest.map((row) => ({
        t: Number(row[0]),
        o: row[1],
        h: row[2],
        l: row[3],
        c: row[4],
        v: row[5],
        q: row[6],
      })));
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error(`bybit ${sym} failed`);
}

async function fetchOkxKlines(sym, interval, limit, minBars) {
  const bar = OKX_BAR[interval];
  if (!bar) throw new Error(`okx interval ${interval}`);
  const n = Math.min(Math.max(limit, minBars), 300);
  const base = usdtBase(sym);
  let lastErr = null;
  for (const inst of [`${base}-USDT-SWAP`, `${base}-USDT`]) {
    const url = `https://www.okx.com/api/v5/market/candles?instId=${inst}&bar=${bar}&limit=${n}`;
    try {
      const { res, data } = await fetchJson(url);
      if (!res.ok) {
        lastErr = new Error(`okx ${inst} ${res.status}`);
        continue;
      }
      const list = data && data.code === '0' && Array.isArray(data.data) ? data.data : [];
      if (list.length < minBars) {
        lastErr = shortError(`okx ${inst} short ${list.length}`, list.length);
        continue;
      }
      const oldest = list.slice().reverse();
      return toBinanceRows(oldest.map((row) => ({
        t: Number(row[0]),
        o: row[1],
        h: row[2],
        l: row[3],
        c: row[4],
        v: row[5],
        q: row[6],
      })));
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error(`okx ${sym} failed`);
}

async function fetchBitgetKlines(sym, interval, limit, minBars) {
  const gran = BITGET_GRAN[interval];
  if (!gran) throw new Error(`bitget interval ${interval}`);
  const n = Math.min(Math.max(limit, minBars), 1000);
  let lastErr = null;
  const mixUrl = `https://api.bitget.com/api/v2/mix/market/candles?symbol=${sym}&productType=USDT-FUTURES&granularity=${gran}&limit=${n}`;
  try {
    const { res, data } = await fetchJson(mixUrl);
    if (!res.ok) {
      lastErr = new Error(`bitget ${sym} ${res.status}`);
    } else if (!data || data.code !== '00000') {
      lastErr = new Error(`bitget ${sym} ${data && data.msg ? data.msg : 'fail'}`);
    } else {
      const list = Array.isArray(data.data) ? data.data : [];
      if (list.length >= minBars) {
        return toBinanceRows(list.map((row) => ({
          t: Number(row[0]),
          o: row[1],
          h: row[2],
          l: row[3],
          c: row[4],
          v: row[5],
          q: row[6],
        })));
      }
      // Bitget 只回最近约 90 天，周线对老币也只有 13 根，不能据此认定是新币
      lastErr = new Error(`bitget ${sym} short ${list.length}`);
    }
  } catch (e) {
    lastErr = e;
  }
  throw lastErr || new Error(`bitget ${sym} failed`);
}

async function fetchGateKlines(sym, interval, limit, minBars) {
  const iv = GATE_INTERVAL[interval];
  if (!iv) throw new Error(`gate interval ${interval}`);
  const n = Math.min(Math.max(limit, minBars), 1000);
  const contract = `${usdtBase(sym)}_USDT`;
  const url = `https://api.gateio.ws/api/v4/futures/usdt/candlesticks?contract=${contract}&interval=${iv}&limit=${n}`;
  const { res, data } = await fetchJson(url);
  if (!res.ok) throw new Error(`gate ${contract} ${res.status}`);
  if (!Array.isArray(data) || data.length < minBars) {
    throw shortError(`gate ${contract} short ${Array.isArray(data) ? data.length : 0}`, Array.isArray(data) ? data.length : 0);
  }
  return toBinanceRows(data.map((row) => {
    const t = Number(row.t);
    return {
      t: t < 1e12 ? t * 1000 : t,
      o: row.o,
      h: row.h,
      l: row.l,
      c: row.c,
      v: row.v,
      q: row.sum,
    };
  }));
}

export async function fetchKlines(symbol, interval = '1h', limit = KLINE_LIMIT, opts = {}) {
  const symbols = SYMBOL_ALIASES[symbol] || [symbol];
  const minBars = klineMinBars(interval, opts);
  // Cloudflare 常拦币安。Bybit 覆盖主流；Bitget/Gate 覆盖 IDOL 这类只有合约的新币。
  const sources = [fetchBybitKlines, fetchBitgetKlines, fetchGateKlines, fetchOkxKlines, fetchBinanceKlines];
  let lastErr = null;
  let shortHistory = false;
  for (const sym of symbols) {
    for (const load of sources) {
      try {
        return await load(sym, interval, limit, minBars);
      } catch (e) {
        lastErr = e;
        if (e && e.shortHistory) shortHistory = true;
      }
    }
  }
  const err = lastErr || new Error(`klines ${symbol} failed`);
  err.shortHistory = shortHistory;
  throw err;
}

async function fetchCgKlines(coin, interval) {
  const id = CG_IDS[coin];
  if (!id) throw new Error(`no cg id for ${coin}`);
  const days = interval === '15m' ? 1 : 7;
  const data = await fetchCgChart(id, days);
  const sampled = resampleLast(data.prices || [], INTERVAL_MS[interval] || INTERVAL_MS['1h']);
  if (sampled.length < 80) throw new Error(`cg ${coin} ${interval} short ${sampled.length}`);
  return sampled.map(([t, p]) => [t, p, p, p, p, 0]);
}

function enrichBoardKeltnerAdx(board) {
  for (const coin of Object.keys(STRATEGY_SYMBOLS)) {
    const row15 = board['15m'] && board['15m'][coin];
    const row1h = board['1h'] && board['1h'][coin];
    const adx1h = row1h && row1h.adx;
    const adx4h = board.adx4h && board.adx4h[coin];
    if (row15 && row15.keltner) {
      row15.keltner = annotateKeltnerWithHtfAdx(row15.keltner, {
        filterAdx: adx1h,
        filterTf: '1h',
        bgAdx: adx4h,
        bgTf: '4h',
        localAdx: row15.adx,
        localTf: '15m',
      });
    }
    if (row1h && row1h.keltner) {
      row1h.keltner = annotateKeltnerWithHtfAdx(row1h.keltner, {
        filterAdx: adx4h || adx1h,
        filterTf: adx4h ? '4h' : '1h',
        bgAdx: null,
        bgTf: null,
        localAdx: row1h.adx,
        localTf: '1h',
      });
    }
  }
}

function enrichBoardMacdKdj(board) {
  for (const tf of EXEC_INTERVALS) {
    for (const coin of Object.keys(STRATEGY_SYMBOLS)) {
      const row = board[tf] && board[tf][coin];
      if (!row || !row.macdKdj) continue;
      row.macdKdjView = annotateMacdKdjContext(row.macdKdj, board['4h']?.[coin], board['1d']?.[coin]);
    }
  }
  enrichBoardKeltnerAdx(board);
  return board;
}

export function normalizeBoard(raw) {
  const empty = {
    '1m': {},
    '5m': {},
    '15m': {},
    '1h': {},
    '4h': {},
    '1d': {},
    '1w': {},
    adx4h: {},
    usdtD: { '15m': null, '1h': null },
  };
  if (!raw || typeof raw !== 'object') return empty;
  if (raw['15m'] || raw['1h'] || raw['4h'] || raw['1d'] || raw['1w'] || raw['1m'] || raw['5m'] || raw.usdtD) {
    const out = {
      '1m': raw['1m'] && typeof raw['1m'] === 'object' ? raw['1m'] : {},
      '5m': raw['5m'] && typeof raw['5m'] === 'object' ? raw['5m'] : {},
      '15m': raw['15m'] && typeof raw['15m'] === 'object' ? raw['15m'] : {},
      '1h': raw['1h'] && typeof raw['1h'] === 'object' ? raw['1h'] : {},
      '4h': raw['4h'] && typeof raw['4h'] === 'object' ? raw['4h'] : {},
      '1d': raw['1d'] && typeof raw['1d'] === 'object' ? raw['1d'] : {},
      '1w': raw['1w'] && typeof raw['1w'] === 'object' ? raw['1w'] : {},
      adx4h: raw.adx4h && typeof raw.adx4h === 'object' ? raw.adx4h : {},
      usdtD: raw.usdtD && typeof raw.usdtD === 'object' ? raw.usdtD : empty.usdtD,
      errors: raw.errors || [],
    };
    return enrichBoardMacdKdj(out);
  }
  const h1 = {};
  for (const coin of Object.keys(STRATEGY_SYMBOLS)) {
    if (raw[coin] && raw[coin].lastSignal) h1[coin] = raw[coin];
  }
  return { ...empty, '1h': h1, errors: [] };
}

export function boardHasRows(board) {
  const b = normalizeBoard(board);
  for (const tf of EXEC_INTERVALS) {
    for (const row of Object.values(b[tf] || {})) {
      if (row && row.lastSignal) return true;
    }
  }
  if (b.usdtD?.['1h']?.lastSignal || b.usdtD?.['15m']?.lastSignal) return true;
  return false;
}

function mergeBoards(live, cached) {
  const a = normalizeBoard(live);
  const b = normalizeBoard(cached);
  const out = {
    '1m': { ...b['1m'] },
    '5m': { ...b['5m'] },
    '15m': { ...b['15m'] },
    '1h': { ...b['1h'] },
    '4h': { ...b['4h'] },
    '1d': { ...b['1d'] },
    '1w': { ...b['1w'] },
    adx4h: { ...(b.adx4h || {}) },
    usdtD: { ...b.usdtD },
    errors: a.errors || [],
  };
  for (const tf of EXEC_INTERVALS) {
    for (const [coin, row] of Object.entries(a[tf] || {})) {
      if (row && row.lastSignal) out[tf][coin] = row;
    }
  }
  for (const tf of HTF_INTERVALS) {
    for (const [coin, row] of Object.entries(a[tf] || {})) {
      if (row && row.ready) out[tf][coin] = row;
    }
  }
  for (const [coin, adx] of Object.entries(a.adx4h || {})) {
    if (adx) out.adx4h[coin] = adx;
  }
  if (a.usdtD?.['1h']?.lastSignal) out.usdtD['1h'] = a.usdtD['1h'];
  if (a.usdtD?.['15m']?.lastSignal) out.usdtD['15m'] = a.usdtD['15m'];
  return enrichBoardMacdKdj(out);
}

async function fetchCgChart(id, days) {
  const url = `${CG}/coins/${id}/market_chart?vs_currency=usd&days=${days}`;
  const res = await fetch(url, { headers: FETCH_HEADERS });
  if (!res.ok) throw new Error(`coingecko ${id} ${res.status}`);
  return res.json();
}

const BTC_CIRCULATING = 19.85e6;
const ETH_CIRCULATING = 120.7e6;

async function fetchUsdtCircUsdLlama() {
  const res = await fetch('https://stablecoins.llama.fi/stablecoincharts/all?stablecoin=1', { headers: FETCH_HEADERS });
  if (!res.ok) throw new Error(`llama usdt ${res.status}`);
  const arr = await res.json();
  const last = Array.isArray(arr) ? arr[arr.length - 1] : null;
  const v = Number(last?.totalCirculatingUSD?.peggedUSD ?? last?.totalCirculating?.peggedUSD);
  if (!Number.isFinite(v) || v <= 0) throw new Error('llama usdt bad');
  return v;
}

function lookupPxAsOf(sortedPairs, t) {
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

function dominanceFromBinance(btcKlines, ethKlines, usdtMc, scaleTo) {
  const ethSeries = (ethKlines || [])
    .map((k) => [Number(k[0]), Number(k[4])])
    .filter(([t, px]) => Number.isFinite(t) && Number.isFinite(px) && px > 0)
    .sort((a, b) => a[0] - b[0]);
  const rows = [];
  for (const k of btcKlines || []) {
    const t = Number(k[0]);
    const btcPx = Number(k[4]);
    const ethPx = lookupPxAsOf(ethSeries, t);
    if (!Number.isFinite(btcPx) || !Number.isFinite(ethPx) || btcPx <= 0 || ethPx <= 0) continue;
    const proxy = (100 * usdtMc) / (usdtMc + btcPx * BTC_CIRCULATING + ethPx * ETH_CIRCULATING);
    rows.push([t, proxy, proxy, proxy, proxy, 0]);
  }
  if (!rows.length) return [];
  if (Number.isFinite(scaleTo) && scaleTo > 0) {
    const last = rows[rows.length - 1][4];
    if (last > 0) {
      const s = scaleTo / last;
      return rows.map((r) => {
        const c = r[4] * s;
        return [r[0], c, c, c, c, 0];
      });
    }
  }
  return rows;
}

export async function fetchUsdtDStrategies(liveUsdtD = null) {
  const out = { '15m': null, '1h': null };

  // 主路径：币安 K 线 + Llama USDT 流通（避开 CG 429）
  try {
    const usdtMc = await fetchUsdtCircUsdLlama();
    const [btc1h, eth1h, btc15, eth15] = await Promise.all([
      fetchKlines('BTCUSDT', '1h', 160),
      fetchKlines('ETHUSDT', '1h', 160),
      fetchKlines('BTCUSDT', '15m', 160),
      fetchKlines('ETHUSDT', '15m', 160),
    ]);
    const k1h = dominanceFromBinance(btc1h, eth1h, usdtMc, liveUsdtD);
    const k15 = dominanceFromBinance(btc15, eth15, usdtMc, liveUsdtD);
    const row1h = evaluateEmaTrendStrategy(k1h, 'USDT.D', {
      interval: '1h', valueKind: 'pct', inverse: true, approx: true,
    });
    const row15 = evaluateEmaTrendStrategy(k15, 'USDT.D', {
      interval: '15m', valueKind: 'pct', inverse: true, approx: true,
    });
    out['1h'] = row1h ? attachAlphaTrend(row1h, k1h, { interval: '1h' }) : null;
    out['15m'] = row15 ? attachAlphaTrend(row15, k15, { interval: '15m' }) : null;
    if (out['1h'] || out['15m']) return out;
  } catch { /* fall through to CG */ }

  try {
    const [t14, b14, e14] = await Promise.all([
      fetchCgChart('tether', 14),
      fetchCgChart('bitcoin', 14),
      fetchCgChart('ethereum', 14),
    ]);
    const k1h = toDominanceKlines(t14.market_caps, b14.market_caps, e14.market_caps, INTERVAL_MS['1h'], liveUsdtD);
    const row1h = evaluateEmaTrendStrategy(k1h, 'USDT.D', {
      interval: '1h',
      valueKind: 'pct',
      inverse: true,
      approx: true,
    });
    out['1h'] = row1h ? attachAlphaTrend(row1h, k1h, { interval: '1h' }) : null;

    const k15 = toDominanceKlines(t14.market_caps, b14.market_caps, e14.market_caps, INTERVAL_MS['15m'], liveUsdtD);
    const row15 = evaluateEmaTrendStrategy(k15, 'USDT.D', {
      interval: '15m',
      valueKind: 'pct',
      inverse: true,
      approx: true,
    });
    out['15m'] = row15 ? attachAlphaTrend(row15, k15, { interval: '15m' }) : null;
  } catch { /* keep null */ }

  return out;
}

export async function fetchStrategyBoard(liveUsdtD = null, opts = {}) {
  const includeUsdtD = opts.includeUsdtD !== false;
  const intervals = opts.intervals || [...EXEC_INTERVALS, ...HTF_INTERVALS];
  const board = {
    '1m': {},
    '5m': {},
    '15m': {},
    '1h': {},
    '4h': {},
    '1d': {},
    '1w': {},
    adx4h: {},
    usdtD: { '15m': null, '1h': null },
    errors: [],
  };
  const jobs = [];
  for (const interval of intervals) {
    const isHtf = HTF_INTERVALS.includes(interval);
    for (const [coin, symbol] of Object.entries(STRATEGY_SYMBOLS)) {
      jobs.push((async () => {
        try {
          let klines;
          try {
            klines = await fetchKlines(symbol, interval, (interval === '1h' || interval === '4h') ? 320 : KLINE_LIMIT);
          } catch {
            if (isHtf) throw new Error('htf needs binance klines');
            klines = await fetchCgKlines(coin, interval);
          }
          if (isHtf) {
            board[interval][coin] = evaluateHtfContext(klines, coin, { interval });
            if (!board[interval][coin]) board.errors.push(`${coin} ${interval}: MACD+KDJ 不足`);
            if (interval === '4h') {
              const adx = (board[interval][coin] && board[interval][coin].adx)
                || evaluateAdx(klines, { interval: '4h' });
              if (adx) board.adx4h[coin] = adx;
            }
          } else {
            const row = evaluateEmaTrendStrategy(klines, coin, { interval });
            board[interval][coin] = row ? attachAlphaTrend(row, klines, { interval }) : null;
            if (!board[interval][coin]) board.errors.push(`${coin} ${interval}: 指标不足`);
          }
        } catch (e) {
          board[interval][coin] = null;
          board.errors.push(`${coin} ${interval}: ${e.message || e}`);
        }
      })());
    }
  }
  if (includeUsdtD) {
    jobs.push((async () => {
      board.usdtD = await fetchUsdtDStrategies(liveUsdtD);
    })());
  }
  await Promise.all(jobs);
  return enrichBoardMacdKdj(board);
}

const ADVICE_LIMITS = {
  '1m': 160,
  '5m': 160,
  '15m': 160,
  '1h': 320,
  '4h': 320,
  '1d': 120,
  '1w': 100,
};

function rowOrNull(fn) {
  try {
    return fn();
  } catch {
    return null;
  }
}

/** 任意 USDT 币对：拉 1m–1w，按开仓资格给出超短线做多/做空/等待 + 止盈止损。 */
export async function analyzeOneSymbol(raw) {
  const parsed = parseTradeSymbol(raw);
  if (!parsed) {
    return { ok: false, status: 400, error: '请输入有效币对，如 btcusdt 或 BTC' };
  }
  const { coin, symbol } = parsed;
  const fetchErrors = [];
  const shortHistory = {};
  const fetchOne = async (interval) => {
    try {
      return await fetchKlines(symbol, interval, ADVICE_LIMITS[interval], {
        minBars: klineMinBars(interval),
      });
    } catch (e) {
      if (e && e.shortHistory) shortHistory[interval] = true;
      fetchErrors.push(`${interval}: ${e && e.message ? e.message : e}`);
      return null;
    }
  };

  let [k1m, k5m, k15, k1h, k4h, k1d, k1w] = await Promise.all([
    fetchOne('1m'),
    fetchOne('5m'),
    fetchOne('15m'),
    fetchOne('1h'),
    fetchOne('4h'),
    fetchOne('1d'),
    fetchOne('1w'),
  ]);

  if (!k1m && !k5m && !k15 && !k1h && !k4h && !k1d) {
    return {
      ok: false,
      status: 404,
      coin,
      symbol,
      error: `行情源暂不可用（${symbol}）。已尝试 Bybit/Bitget/Gate/OKX/币安。`,
      detail: fetchErrors,
    };
  }

  // 周线 / 日线决定能不能开，偶发失败时再试一次
  if (!k1d && !shortHistory['1d']) k1d = await fetchOne('1d');
  if (!k1w && !shortHistory['1w']) k1w = await fetchOne('1w');

  let r1m = k1m ? rowOrNull(() => evaluateLtfPulse(k1m, coin, { interval: '1m' })) : null;
  let r5m = k5m ? rowOrNull(() => evaluateLtfPulse(k5m, coin, { interval: '5m' })) : null;
  const pair = annotateLtfPair(r1m, r5m);
  r1m = pair.row1m;
  r5m = pair.row5m;

  const row15 = k15 ? rowOrNull(() => evaluateEmaTrendStrategy(k15, coin, { interval: '15m' })) : null;
  const r15 = row15 ? rowOrNull(() => attachAlphaTrend(row15, k15, { interval: '15m' })) : null;
  const row1h = k1h ? rowOrNull(() => evaluateEmaTrendStrategy(k1h, coin, { interval: '1h' })) : null;
  const r1h = row1h ? rowOrNull(() => attachAlphaTrend(row1h, k1h, { interval: '1h' })) : null;
  const h4 = k4h ? rowOrNull(() => evaluateHtfContext(k4h, coin, { interval: '4h' })) : null;
  const d1 = k1d ? rowOrNull(() => evaluateHtfContext(k1d, coin, { interval: '1d' })) : null;
  const w1 = k1w ? rowOrNull(() => evaluateHtfContext(k1w, coin, { interval: '1w' })) : null;

  if (r15 && r15.keltner) {
    r15.keltner = annotateKeltnerWithHtfAdx(r15.keltner, {
      filterAdx: r1h && r1h.adx,
      filterTf: '1h',
      bgAdx: h4 && h4.adx,
      bgTf: '4h',
      localAdx: r15.adx,
      localTf: '15m',
    });
  }
  if (r1h && r1h.keltner) {
    r1h.keltner = annotateKeltnerWithHtfAdx(r1h.keltner, {
      filterAdx: (h4 && h4.adx) || r1h.adx,
      filterTf: h4 && h4.adx ? '4h' : '1h',
      bgAdx: null,
      bgTf: null,
      localAdx: r1h.adx,
      localTf: '1h',
    });
  }

  const missing = [];
  if (!r1m) missing.push('1m');
  if (!r5m) missing.push('5m');
  if (!r15) missing.push('15m');
  if (!r1h) missing.push('1h');
  if (!h4) missing.push('4h');
  if (!d1) missing.push('1d');
  if (!w1) missing.push('1w');

  const advice = buildTradeAdvice({ coin, symbol, r1m, r5m, r15, r1h, h4, d1, w1, missing, shortHistory });
  if (!advice.ok) return { ...advice, status: 422 };
  return advice;
}

export { mergeBoards, parseTradeSymbol };
