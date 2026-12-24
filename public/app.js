import {
  STRATEGY_SYMBOLS,
  evaluateEmaTrendStrategy,
  evaluateMacdKdjSignal,
  evaluateAdx,
  evaluateHtfContext,
  evaluateLtfPulse,
  evaluateTfForecast,
  formatMacdHist,
  enrichBoardLtf,
  annotateMacdKdjContext,
  annotateKeltnerWithHtfAdx,
  attachAlphaTrend,
  toDominanceKlines,
  INTERVAL_MS,
  LTF_INTERVALS,
  EXEC_INTERVALS,
  HTF_INTERVALS,
  BOARD_INTERVALS,
  parseTradeSymbol,
} from './ema-core.js';
import { SCALP_SYMBOLS, evaluateScalp } from './scalp-core.js';
import { initOverview, updateOverview } from './overview.js';
import { currentPage, initPages, onPage, pageJob, runPageJobs } from './pages.js';
import { loadPb80, pb80StripHtml, setPb80Repaint } from './pb80-live.js';
import { loadHlSmartMoney } from './hl-live.js';
import { initRadar, loadRadar } from './radar-live.js';

const KLINE_LIMIT = 160;
const CHANNEL_KLINE_LIMIT = 320;


const COINGECKO_IDS = {
  bitcoin:     { el: 'btc',  name: 'BTC' },
  ethereum:    { el: 'eth',  name: 'ETH' },
  binancecoin: { el: 'bnb',  name: 'BNB' },
  solana:      { el: 'sol',  name: 'SOL' },
  ripple:      { el: 'xrp',  name: 'XRP' },
  dogecoin:    { el: 'doge', name: 'DOGE' },
};

function fmtPrice(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return '--';
  if (n >= 1000) return '$' + n.toLocaleString('en-US', { maximumFractionDigits: 0 });
  if (n >= 1) return '$' + n.toFixed(2);
  if (n >= 0.01) return '$' + n.toFixed(4);
  return '$' + n.toFixed(8);
}

function fmtPct(v) {
  const n = Number(v);
  if (v == null || !Number.isFinite(n)) return '--';
  const sign = n > 0 ? '+' : '';
  return sign + n.toFixed(2) + '%';
}

function fmtUsd(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n === 0) return '-';
  if (n >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
  if (n >= 1e6) return '$' + (n / 1e6).toFixed(2) + 'M';
  if (n >= 1e3) return '$' + (n / 1e3).toFixed(1) + 'K';
  return '$' + n.toFixed(2);
}

function fmtTime(ts) {
  if (!ts) return '-';
  return new Date(Number(ts)).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false });
}

function clockText(ts) {
  return new Date(ts).toLocaleTimeString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false });
}

async function fetchJSON(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error('HTTP ' + res.status);
  return res.json();
}

function setPriceNote(text) {
  const bar = document.getElementById('priceBar');
  if (!bar) return;
  let note = document.getElementById('priceNote');
  if (!text) {
    if (note) note.remove();
    return;
  }
  if (!note) {
    note = document.createElement('div');
    note.id = 'priceNote';
    note.style.cssText = 'grid-column:1/-1;text-align:center;color:var(--text-secondary);font-size:13px;padding:8px;';
    bar.appendChild(note);
  }
  note.textContent = text;
}

function setPriceStamp(meta, extra = '') {
  const el = document.getElementById('priceStamp');
  if (!el) return;
  const srcMap = { binance: '币安实时', coingecko: 'CoinGecko', live: '实时', snapshot: '快照' };
  const src = srcMap[meta?.source] || meta?.source || '';
  const when = meta?.fetchedAt ? fmtTime(meta.fetchedAt) : '';
  const cls = meta?.source === 'snapshot' ? 'src-snap' : 'src-live';
  const bits = [];
  if (src && when) bits.push(`<span class="${cls}">${src} ${when}</span>`);
  else if (when) bits.push(when);
  if (extra) bits.push(extra);
  el.innerHTML = bits.join(' · ') || '';
}

let lastBtcChange = null;

async function fetchBinancePricesClient() {
  const spot = ['BTCUSDT', 'ETHUSDT', 'BNBUSDT', 'SOLUSDT', 'XRPUSDT', 'DOGEUSDT'];
  const map = {
    BTCUSDT: 'bitcoin', ETHUSDT: 'ethereum', BNBUSDT: 'binancecoin',
    SOLUSDT: 'solana', XRPUSDT: 'ripple', DOGEUSDT: 'dogecoin',
  };
  const [list, xau] = await Promise.all([
    fetch('https://api.binance.com/api/v3/ticker/24hr?symbols=' + encodeURIComponent(JSON.stringify(spot))).then((r) => {
      if (!r.ok) throw new Error('ticker ' + r.status);
      return r.json();
    }),
    fetch('https://fapi.binance.com/fapi/v1/ticker/24hr?symbol=XAUUSDT').then((r) => r.ok ? r.json() : null).catch(() => null),
  ]);
  const out = {};
  for (const row of list || []) {
    const id = map[row.symbol];
    if (id) out[id] = { usd: Number(row.lastPrice), usd_24h_change: Number(row.priceChangePercent) };
  }
  if (xau && xau.lastPrice) {
    out.xau = { usd: Number(xau.lastPrice), usd_24h_change: Number(xau.priceChangePercent) };
  }
  if (!out.bitcoin) throw new Error('binance ticker empty');
  out.meta = { source: 'binance', fetchedAt: Date.now() };
  return out;
}

const LS_KLINE = 'cd:kl:';
const LS_USDTD = 'cd:usdtd:v3';
const LS_TEMP_PAIRS = 'cd:ema:temp-pairs';
const LS_PINNED_PAIRS = 'cd:ema:pinned-pairs';
const USDTD_TTL_MS = 30 * 60 * 1000;
const KLINE_STALE_MAX_MS = 30 * 60 * 1000;
const TEMP_PAIR_TTL_MS = 24 * 60 * 60 * 1000;
const TEMP_PAIR_MAX = 8;
const PINNED_PAIR_MAX = 12;

function readJsonList(key) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return [];
    const data = JSON.parse(raw);
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

function writeJsonList(key, list) {
  try {
    localStorage.setItem(key, JSON.stringify(list));
  } catch { /* quota / private mode */ }
}

function readTempPairsRaw() {
  return readJsonList(LS_TEMP_PAIRS);
}

function writeTempPairs(list) {
  writeJsonList(LS_TEMP_PAIRS, list);
}

function writePinnedPairs(list) {
  writeJsonList(LS_PINNED_PAIRS, list);
}

/** @returns {{ coin: string, symbol: string, addedAt: number }[]} */
function listTempPairs() {
  const now = Date.now();
  const pinnedCoins = new Set(listPinnedPairs().map((p) => p.coin));
  const raw = readTempPairsRaw();
  const kept = raw.filter((p) => p
    && typeof p.coin === 'string'
    && typeof p.symbol === 'string'
    && Number.isFinite(p.addedAt)
    && now - p.addedAt < TEMP_PAIR_TTL_MS
    && !STRATEGY_SYMBOLS[p.coin]
    && !pinnedCoins.has(p.coin));
  if (kept.length !== raw.length) writeTempPairs(kept);
  return kept;
}

/** @returns {{ coin: string, symbol: string, pinnedAt: number }[]} */
function listPinnedPairs() {
  const raw = readJsonList(LS_PINNED_PAIRS);
  let dirty = false;
  const kept = [];
  for (const p of raw) {
    if (!p || typeof p.coin !== 'string' || typeof p.symbol !== 'string' || STRATEGY_SYMBOLS[p.coin]) {
      dirty = true;
      continue;
    }
    const pinnedAt = Number.isFinite(p.pinnedAt)
      ? p.pinnedAt
      : (Number.isFinite(p.addedAt) ? p.addedAt : Date.now());
    if (p.pinnedAt !== pinnedAt) dirty = true;
    kept.push({ coin: p.coin, symbol: p.symbol, pinnedAt });
  }
  if (dirty || kept.length !== raw.length) writePinnedPairs(kept);
  return kept;
}

function getTempPairMeta(coin) {
  return listTempPairs().find((p) => p.coin === coin) || null;
}

function getPinnedPairMeta(coin) {
  return listPinnedPairs().find((p) => p.coin === coin) || null;
}

function getExtraWatchPairs() {
  return [...listPinnedPairs(), ...listTempPairs()];
}

function getStrategySymbolMap() {
  const map = { ...STRATEGY_SYMBOLS };
  for (const p of listPinnedPairs()) {
    if (!map[p.coin]) map[p.coin] = p.symbol;
  }
  for (const p of listTempPairs()) {
    if (!map[p.coin]) map[p.coin] = p.symbol;
  }
  return map;
}

function pruneCoinFromBoard(coin) {
  if (!lastEmaBoard || !coin) return;
  for (const tf of BOARD_INTERVALS) {
    if (lastEmaBoard[tf]) delete lastEmaBoard[tf][coin];
  }
  if (lastEmaBoard.adx4h) delete lastEmaBoard.adx4h[coin];
}

function normalizeTempPairInput(raw) {
  return parseTradeSymbol(raw);
}

function formatTempTtl(addedAt) {
  const left = TEMP_PAIR_TTL_MS - (Date.now() - addedAt);
  if (left <= 0) return '即将移除';
  const h = Math.floor(left / (60 * 60 * 1000));
  const m = Math.floor((left % (60 * 60 * 1000)) / (60 * 1000));
  if (h >= 1) return `剩余 ${h}h`;
  return `剩余 ${Math.max(1, m)}m`;
}

function setTempPairMsg(text, kind = '') {
  const el = document.getElementById('emaTempMsg');
  if (!el) return;
  el.textContent = text || '';
  el.classList.remove('ok', 'err');
  if (kind) el.classList.add(kind);
}

function removeTempPair(coin) {
  writeTempPairs(listTempPairs().filter((p) => p.coin !== coin));
  pruneCoinFromBoard(coin);
  if (lastEmaBoard) paintEmaBoard(lastEmaBoard, { immediate: true });
  setTempPairMsg(`${coin} 已移除临时关注`, 'ok');
}

function promoteTempToPinned(coin) {
  if (!coin || STRATEGY_SYMBOLS[coin]) {
    setTempPairMsg(`${coin || ''} 已是系统固定币对`, 'err');
    return;
  }
  const temp = getTempPairMeta(coin);
  const already = getPinnedPairMeta(coin);
  if (already) {
    setTempPairMsg(`${coin} 已在本机常驻`, 'err');
    return;
  }
  if (!temp) {
    setTempPairMsg(`未找到临时币对 ${coin}`, 'err');
    return;
  }
  const pinned = listPinnedPairs();
  if (pinned.length >= PINNED_PAIR_MAX) {
    setTempPairMsg(`本机常驻最多 ${PINNED_PAIR_MAX} 个`, 'err');
    return;
  }
  writeTempPairs(listTempPairs().filter((p) => p.coin !== coin));
  writePinnedPairs([...pinned, { coin: temp.coin, symbol: temp.symbol, pinnedAt: Date.now() }]);
  if (lastEmaBoard) paintEmaBoard(lastEmaBoard, { immediate: true });
  setTempPairMsg(`${coin} 已转本机常驻`, 'ok');
}

function unpinPinnedPair(coin) {
  writePinnedPairs(listPinnedPairs().filter((p) => p.coin !== coin));
  pruneCoinFromBoard(coin);
  if (lastEmaBoard) paintEmaBoard(lastEmaBoard, { immediate: true });
  setTempPairMsg(`${coin} 已取消本机常驻`, 'ok');
}

async function validateBinanceUsdtSymbol(symbol) {
  const lim = 5;
  const makers = [
    (s) => `https://data-api.binance.vision/api/v3/klines?symbol=${s}&interval=1h&limit=${lim}`,
    (s) => `https://api.binance.com/api/v3/klines?symbol=${s}&interval=1h&limit=${lim}`,
    (s) => `https://fapi.binance.com/fapi/v1/klines?symbol=${s}&interval=1h&limit=${lim}`,
  ];
  for (const make of makers) {
    try {
      const res = await fetch(make(symbol));
      if (!res.ok) continue;
      const data = await res.json();
      if (Array.isArray(data) && data.length > 0) return true;
    } catch { /* try next */ }
  }
  return false;
}

async function fetchSymbolIntoBoard(board, coin, symbol, force = false) {
  board.errors = Array.isArray(board.errors) ? board.errors : [];
  board.adx4h = board.adx4h || {};
  for (const interval of BOARD_INTERVALS) {
    board[interval] = board[interval] || {};
  }
  const execJobs = EXEC_INTERVALS.map(async (interval) => {
    try {
      const klines = await getKlinesCached(symbol, interval, force, execKlineLimit(interval));
      const row = rowFromKlines(klines, coin, interval);
      board[interval][coin] = row;
      if (!row) board.errors.push(coin + ' ' + interval + ': 指标不足');
    } catch (e) {
      if (!board[interval][coin]) {
        board[interval][coin] = null;
        board.errors.push(coin + ' ' + interval + ': ' + (e.message || e));
      }
    }
  });
  const htfJobs = HTF_INTERVALS.map(async (interval) => {
    try {
      const klines = await getKlinesCached(symbol, interval, force, htfKlineLimit(interval));
      const mk = htfFromKlines(klines, coin, interval);
      board[interval][coin] = mk;
      if (!mk) board.errors.push(coin + ' ' + interval + ': MACD+KDJ 不足');
      if (interval === '4h') {
        const adx = (mk && mk.adx) || evaluateAdx(klines, { interval: '4h' });
        if (adx) board.adx4h[coin] = adx;
      }
    } catch (e) {
      if (!board[interval][coin]) {
        board[interval][coin] = null;
        board.errors.push(coin + ' ' + interval + ': ' + (e.message || e));
      }
    }
  });
  await Promise.all([...execJobs, ...htfJobs]);
  const ltfJobs = LTF_INTERVALS.map(async (interval) => {
    try {
      const klines = await getKlinesCached(symbol, interval, force, 160);
      const row = ltfFromKlines(klines, coin, interval);
      board[interval][coin] = row;
      if (!row) board.errors.push(coin + ' ' + interval + ': 1m/5m 指标不足');
    } catch (e) {
      if (!board[interval][coin]) {
        board[interval][coin] = null;
        board.errors.push(coin + ' ' + interval + ': ' + (e.message || e));
      }
    }
  });
  await Promise.all(ltfJobs);
  enrichBoardLtf(board, Object.keys(getStrategySymbolMap()));
  board.cached = false;
  board.fetchedAt = Date.now();
}

async function addTempPairFromUi() {
  const input = document.getElementById('emaTempSymbol');
  const btn = document.getElementById('emaTempAddBtn');
  const parsed = normalizeTempPairInput(input && input.value);
  if (!parsed) {
    setTempPairMsg('请输入有效币对，如 DOGE', 'err');
    return;
  }
  if (STRATEGY_SYMBOLS[parsed.coin]) {
    setTempPairMsg(`${parsed.coin} 已是系统固定币对`, 'err');
    return;
  }
  if (getPinnedPairMeta(parsed.coin)) {
    setTempPairMsg(`${parsed.coin} 已在本机常驻`, 'err');
    return;
  }
  const existing = listTempPairs();
  if (existing.some((p) => p.coin === parsed.coin || p.symbol === parsed.symbol)) {
    setTempPairMsg(`${parsed.coin} 已在临时列表`, 'err');
    return;
  }
  if (existing.length >= TEMP_PAIR_MAX) {
    setTempPairMsg(`临时币对最多 ${TEMP_PAIR_MAX} 个`, 'err');
    return;
  }
  if (btn) btn.disabled = true;
  setTempPairMsg(`正在校验 ${parsed.symbol}…`);
  try {
    const ok = await validateBinanceUsdtSymbol(parsed.symbol);
    if (!ok) {
      setTempPairMsg(`币安未找到 ${parsed.symbol}`, 'err');
      return;
    }
    const next = [...listTempPairs(), { coin: parsed.coin, symbol: parsed.symbol, addedAt: Date.now() }];
    writeTempPairs(next);
    if (input) input.value = '';
    setTempPairMsg(`已添加 ${parsed.coin}（24h）`, 'ok');
    location.hash = `coin/${parsed.coin}`;
    const board = lastEmaBoard ? lastEmaBoard : emptyBoard();
    // 立刻画出临时卡，再只拉这一个币对，避免 force 刷新整板
    paintEmaBoard(board, { immediate: true });
    await fetchSymbolIntoBoard(board, parsed.coin, parsed.symbol, true);
    paintEmaBoard(board, { immediate: true, notify: true });
    setEmaNote(board);
    loadPb80({ force: false, symbols: Object.values(getStrategySymbolMap()) }).catch(() => {});
  } catch (e) {
    setTempPairMsg(e.message || '添加失败', 'err');
  } finally {
    if (btn) btn.disabled = false;
  }
}

function setAdviceMsg(text, kind = '') {
  const el = document.getElementById('emaAdviceMsg');
  if (!el) return;
  el.textContent = text || '';
  el.classList.remove('ok', 'err');
  if (kind) el.classList.add(kind);
}

function adviceCell(k, v, s) {
  return `<div class="ema-advice-cell">
    <span class="ema-advice-k">${escText(k)}</span>
    <span class="ema-advice-v">${escText(v)}</span>
    <span class="ema-advice-s">${escText(s || '')}</span>
  </div>`;
}

function renderTradeAdvice(data) {
  const box = document.getElementById('emaAdviceOut');
  if (!box) return;
  if (!data || !data.ok) {
    box.hidden = true;
    box.innerHTML = '';
    return;
  }
  const cls = data.action === 'long' ? 'is-long' : data.action === 'short' ? 'is-short' : 'is-wait';
  const actionText = data.action === 'wait' && data.waitLabel
    ? `${data.actionLabel} · ${data.waitLabel}`
    : (data.size === 'light' ? `${data.actionLabel} · ${data.sizeLabel}` : data.actionLabel);
  const stop = data.stop;
  const tp = (data.targets && data.targets[0]) || null;
  const next = (data.targets && data.targets[1]) || null;
  const stopK = data.planOnly ? '预案止损' : '止损';
  const tpK = data.planOnly ? '预案止盈' : '止盈';
  const stopV = stop ? `${stop.text}  (${stop.pctText})` : '--';
  const stopS = stop ? stop.source : '暂无合适超短线结构';
  const tpV = tp ? `${tp.text}  (${tp.pctText})` : '--';
  const tpS = tp
    ? `${tp.source}${data.rrText && data.rrText !== '--' ? ' · RR ' + data.rrText : ''}`
    : '暂无合适超短线目标';
  const nextLine = next
    ? `<p class="ema-advice-plan">下一目标 ${escText(next.text)} · ${escText(next.source)} (${escText(next.pctText)})</p>`
    : '';
  const miss = data.missing && data.missing.length
    ? `<p class="ema-advice-plan">缺周期：${escText(data.missing.join('、'))}</p>`
    : '';
  const reason = (data.pred && data.pred.reason) || '';
  const jsonText = JSON.stringify(data, null, 2);
  box.hidden = false;
  box.innerHTML = `<article class="ema-advice-card ${cls}">
    <div class="ema-advice-top">
      <span class="ema-advice-sym">${escText(data.symbol)}</span>
      <span class="ema-advice-px">${escText(data.priceText)}</span>
      <span class="strategy-tag ${data.action === 'wait' ? 'watch' : data.action}">${escText(data.badge || '')}</span>
      <span class="ema-advice-action">${escText(actionText)}</span>
    </div>
    <div class="ema-advice-grid">
      ${adviceCell('入场', data.entry ? data.entry.text : data.priceText, '现价参考')}
      ${adviceCell(stopK, stopV, stopS)}
      ${adviceCell(tpK, tpV, tpS)}
    </div>
    ${nextLine}
    <p class="ema-advice-reason">${escText(reason)}</p>
    <p class="ema-advice-plan">${escText(data.planNote || '')}</p>
    ${miss}
    <details class="ema-advice-json">
      <summary>接口原始 JSON</summary>
      <pre>${escText(jsonText)}</pre>
    </details>
  </article>`;
}

async function runTradeAdviceFromUi() {
  const input = document.getElementById('emaAdviceSymbol');
  const btn = document.getElementById('emaAdviceBtn');
  const parsed = parseTradeSymbol(input && input.value);
  if (!parsed) {
    setAdviceMsg('请输入有效币对，如 btcusdt', 'err');
    return;
  }
  if (btn) btn.disabled = true;
  renderTradeAdvice(null);
  setAdviceMsg(`正在分析 ${parsed.symbol}…`);
  try {
    const res = await fetch('/api/trade-advice?symbol=' + encodeURIComponent(parsed.symbol));
    const data = await res.json();
    if (!data || !data.ok) {
      renderTradeAdvice(null);
      setAdviceMsg((data && data.error) || `分析失败 (${res.status})`, 'err');
      return;
    }
    renderTradeAdvice(data);
    const sl = data.stop ? `止损 ${data.stop.text}` : '无止损';
    const tp = data.targets && data.targets[0] ? `止盈 ${data.targets[0].text}` : '无止盈';
    setAdviceMsg(`${data.actionLabel} · ${sl} · ${tp}`, data.action === 'wait' ? '' : 'ok');
  } catch (e) {
    renderTradeAdvice(null);
    setAdviceMsg(e.message || '分析失败', 'err');
  } finally {
    if (btn) btn.disabled = false;
  }
}

function initTradeAdviceUi() {
  const input = document.getElementById('emaAdviceSymbol');
  const btn = document.getElementById('emaAdviceBtn');
  if (btn) btn.addEventListener('click', () => { runTradeAdviceFromUi().catch(() => {}); });
  if (input) {
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        runTradeAdviceFromUi().catch(() => {});
      }
    });
  }
}

function initTempPairUi() {
  const input = document.getElementById('emaTempSymbol');
  const btn = document.getElementById('emaTempAddBtn');
  if (btn) btn.addEventListener('click', () => { addTempPairFromUi().catch(() => {}); });
  if (input) {
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        addTempPairFromUi().catch(() => {});
      }
    });
  }
  const box = document.getElementById('emaCards');
  if (box) {
    box.addEventListener('click', (e) => {
      const promote = e.target.closest('[data-temp-promote]');
      if (promote) {
        e.preventDefault();
        promoteTempToPinned(promote.getAttribute('data-temp-promote'));
        return;
      }
      const unpin = e.target.closest('[data-pinned-remove]');
      if (unpin) {
        e.preventDefault();
        unpinPinnedPair(unpin.getAttribute('data-pinned-remove'));
        return;
      }
      const rem = e.target.closest('[data-temp-remove]');
      if (!rem) return;
      e.preventDefault();
      removeTempPair(rem.getAttribute('data-temp-remove'));
    });
    box.addEventListener('toggle', (e) => {
      const fold = e.target;
      if (!(fold instanceof HTMLDetailsElement)) return;
      const coin = fold.getAttribute('data-sr-fold');
      if (!coin) return;
      if (fold.open) expandedSrCopy.add(coin);
      else expandedSrCopy.delete(coin);
    }, true);
  }
}

function mergeTempRowsIntoBoard(base, client) {
  if (!base) return client;
  if (!client) return base;
  const out = {
    ...base,
    errors: [...(Array.isArray(base.errors) ? base.errors : []), ...(Array.isArray(client.errors) ? client.errors : [])],
    adx4h: { ...(base.adx4h || {}) },
  };
  for (const tf of BOARD_INTERVALS) {
    out[tf] = { ...(base[tf] || {}) };
  }
  for (const p of getExtraWatchPairs()) {
    for (const tf of BOARD_INTERVALS) {
      if (client[tf] && client[tf][p.coin] != null) out[tf][p.coin] = client[tf][p.coin];
    }
    if (client.adx4h && client.adx4h[p.coin] != null) out.adx4h[p.coin] = client.adx4h[p.coin];
  }
  if (client.usdtD && (client.usdtD['1h'] || client.usdtD['15m'])) out.usdtD = client.usdtD;
  return out;
}

function lsGet(key, maxAgeMs) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const o = JSON.parse(raw);
    if (!o || typeof o.ts !== 'number' || o.data == null) return null;
    if (Date.now() - o.ts > maxAgeMs) return null;
    return o.data;
  } catch {
    return null;
  }
}

function lsSet(key, data) {
  try {
    localStorage.setItem(key, JSON.stringify({ ts: Date.now(), data }));
  } catch { /* quota / private mode */ }
}

const LS_NOTIFY_PREF = 'cd:notify:pref';
const LS_NOTIFY_STATE = 'cd:notify:state';
const LS_NOTIFY_SENT = 'cd:notify:sent';
const NOTIFY_COOLDOWN_MS = 30 * 60 * 1000;
const NOTIFY_SENT_MAX_AGE_MS = 24 * 60 * 60 * 1000;

function defaultNotifyPref() {
  return {
    enabled: false,
    // 默认只推真正可执行/了结边沿；武装可选
    kinds: {
      combined: true,   // 共振开仓
      mid: false,       // 中轴默认关，减少噪音
      mk: true,         // MK 入场/离场边沿
      keltner: true,    // KC 入场/止盈/止损（武装另控）
      keltnerArm: false,
    },
  };
}

function readNotifyPref() {
  try {
    const raw = localStorage.getItem(LS_NOTIFY_PREF);
    if (!raw) return defaultNotifyPref();
    const o = JSON.parse(raw);
    return { ...defaultNotifyPref(), ...(o && typeof o === 'object' ? o : {}) };
  } catch {
    return defaultNotifyPref();
  }
}

function writeNotifyPref(pref) {
  try {
    localStorage.setItem(LS_NOTIFY_PREF, JSON.stringify(pref));
  } catch { /* ignore */ }
}

function notifySupported() {
  return typeof window !== 'undefined' && 'Notification' in window;
}

function notifyPermission() {
  if (!notifySupported()) return 'unsupported';
  return Notification.permission; // granted | denied | default
}

function canNotify() {
  const pref = readNotifyPref();
  return !!(pref.enabled && notifySupported() && Notification.permission === 'granted');
}

function readNotifyMap(key) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return {};
    const o = JSON.parse(raw);
    return o && typeof o === 'object' ? o : {};
  } catch {
    return {};
  }
}

function writeNotifyMap(key, map) {
  try {
    localStorage.setItem(key, JSON.stringify(map));
  } catch { /* ignore */ }
}

function pruneNotifySent(sent) {
  const now = Date.now();
  const out = {};
  for (const [k, ts] of Object.entries(sent || {})) {
    if (Number.isFinite(ts) && now - ts < NOTIFY_SENT_MAX_AGE_MS) out[k] = ts;
  }
  return out;
}

function isActionCombined(label, dir) {
  if (dir !== 'long' && dir !== 'short') return false;
  const s = String(label || '');
  // 只认明确开仓类标签，避免「做多」字样误触
  return /(开口)?共振做多|(开口)?共振做空|中轴共振做多|中轴共振做空|震荡环境做多|震荡环境做空/.test(s)
    || (/共振/.test(s) && /做多|做空/.test(s) && !/暂缓|分歧|等EMA|未过滤/.test(s));
}

function notifyKindsEnabled() {
  const pref = readNotifyPref();
  return { ...defaultNotifyPref().kinds, ...(pref.kinds || {}) };
}

function alertAllowedByPref(evKind, edge) {
  const kinds = notifyKindsEnabled();
  if (evKind === 'combined') return !!kinds.combined;
  if (evKind === 'mid') return !!kinds.mid;
  if (evKind === 'mk') return !!kinds.mk;
  if (evKind === 'keltner') {
    if (edge === 'arm') return !!kinds.keltnerArm;
    return !!kinds.keltner;
  }
  return true;
}

function snapshotEmaAlerts(board) {
  const out = {};
  if (!board) return out;
  for (const tf of EXEC_INTERVALS) {
    for (const coin of Object.keys(getStrategySymbolMap())) {
      const row = board[tf] && board[tf][coin];
      if (!row) continue;
      const c = row.combined || {};
      const mk = row.macdKdjView || row.macdKdj || {};
      const bm = row.bollMid || {};
      const kc = row.keltner || {};
      out[`${coin}|${tf}|combined`] = {
        kind: 'combined',
        coin,
        tf,
        dir: c.dir || 'watch',
        label: c.label || '观望',
        reason: c.reason || '',
        active: isActionCombined(c.label, c.dir),
      };
      out[`${coin}|${tf}|mk`] = {
        kind: 'mk',
        coin,
        tf,
        dir: mk.action === 'exit' || mk.action === 'overbought' ? 'short'
          : mk.action === 'entry' || (mk.action === 'hold' && mk.bias === 'with') ? 'long'
            : 'watch',
        label: mk.actionLabel || mk.stateLabel || '观望',
        reason: mk.reason || '',
        // 只认真正边沿，避免「动能区」被当成持仓结束噪音
        active: !!(mk.buyEdge || mk.sellEdge),
        edge: mk.buyEdge ? 'entry' : mk.sellEdge ? 'exit' : '',
      };
      out[`${coin}|${tf}|mid`] = {
        kind: 'mid',
        coin,
        tf,
        dir: bm.setup === 'long' || bm.setup === 'short' ? bm.setup : 'watch',
        label: bm.setupLabel || '中轴观望',
        reason: bm.hint || '',
        active: bm.setup === 'long' || bm.setup === 'short',
      };
      out[`${coin}|${tf}|keltner`] = {
        kind: 'keltner',
        coin,
        tf,
        dir: kc.dir || 'watch',
        label: kc.stateLabel || 'Keltner观望',
        reason: kc.advice || kc.hint || kc.regimeNote || '',
        // 通知聚焦事件边沿：武装/入场/止盈/止损；「入场后未平」不刷通知
        active: !!(kc.armLongEdge || kc.armShortEdge
          || kc.longEntry || kc.shortEntry
          || kc.longTp || kc.longSl || kc.shortTp || kc.shortSl),
        edge: kc.edge || '',
      };
    }
  }
  return out;
}

function notifyKindTitle(kind) {
  if (kind === 'combined') return '共振/合成';
  if (kind === 'mk') return 'MACD+KDJ';
  if (kind === 'mid') return '中轴';
  if (kind === 'keltner') return 'Keltner回归';
  return '策略';
}

function shouldEmitAlert(prev, next) {
  // 新 key（首屏增量加载）只建基线，不弹窗
  if (!prev || !next) return null;
  // 不再推「结束」类噪音；只推 active 边沿出现/切换
  if (!next.active) return null;
  if (!alertAllowedByPref(next.kind, next.edge)) return null;
  const changed = !prev.active
    || prev.label !== next.label
    || prev.dir !== next.dir
    || prev.edge !== next.edge;
  if (!changed) return null;
  const edgeTxt = next.edge === 'arm'
    ? '武装'
    : next.edge === 'entry'
      ? '入场'
      : next.edge === 'exit'
        ? '离场'
        : next.edge === 'tp'
          ? '止盈'
          : next.edge === 'sl'
            ? '止损'
            : next.kind === 'combined'
              ? '开仓'
              : '';
  return {
    title: `${next.coin} ${next.tf} · ${notifyKindTitle(next.kind)}${edgeTxt ? ' ' + edgeTxt : ''}`,
    body: `${next.label}${next.reason ? ' — ' + next.reason : ''}`,
    tag: `${next.coin}-${next.tf}-${next.kind}`,
    fingerprint: `${next.coin}|${next.tf}|${next.kind}|${next.label}|${next.edge || ''}`,
  };
}

function showBrowserNotification(title, body, tag) {
  if (!canNotify()) return false;
  try {
    const n = new Notification(title, {
      body: body || '',
      tag: tag || undefined,
      renotify: true,
      silent: false,
    });
    n.onclick = () => {
      try { window.focus(); } catch { /* ignore */ }
      n.close();
    };
    return true;
  } catch (e) {
    console.warn('Notification failed', e.message || e);
    return false;
  }
}

function processEmaNotifications(board, { bootstrap = false } = {}) {
  const nextMap = snapshotEmaAlerts(board);
  const prevMap = readNotifyMap(LS_NOTIFY_STATE);
  const hasPrev = Object.keys(prevMap).length > 0;

  if (bootstrap || !hasPrev) {
    writeNotifyMap(LS_NOTIFY_STATE, nextMap);
    return;
  }
  if (!canNotify()) {
    writeNotifyMap(LS_NOTIFY_STATE, nextMap);
    return;
  }

  let sent = pruneNotifySent(readNotifyMap(LS_NOTIFY_SENT));
  const now = Date.now();
  const events = [];
  for (const [key, next] of Object.entries(nextMap)) {
    const prev = prevMap[key];
    const ev = shouldEmitAlert(prev, next);
    if (!ev) continue;
    const last = sent[ev.fingerprint];
    if (Number.isFinite(last) && now - last < NOTIFY_COOLDOWN_MS) continue;
    events.push(ev);
  }

  // 同一次刷新最多弹 3 条，避免刷屏
  for (const ev of events.slice(0, 3)) {
    if (showBrowserNotification(ev.title, ev.body, ev.tag)) {
      sent[ev.fingerprint] = now;
    }
  }
  writeNotifyMap(LS_NOTIFY_SENT, sent);
  writeNotifyMap(LS_NOTIFY_STATE, nextMap);
}

function updateNotifyUi() {
  const btn = document.getElementById('emaNotifyToggle');
  const testBtn = document.getElementById('emaNotifyTest');
  const status = document.getElementById('emaNotifyStatus');
  if (!btn || !status) return;
  const pref = readNotifyPref();
  const perm = notifyPermission();

  if (perm === 'unsupported') {
    btn.disabled = true;
    btn.textContent = '通知不可用';
    btn.classList.remove('on');
    if (testBtn) testBtn.hidden = true;
    status.textContent = '当前浏览器不支持 Notification';
    return;
  }

  btn.disabled = false;
  if (perm === 'denied') {
    btn.classList.remove('on');
    btn.textContent = '通知已被禁用';
    if (testBtn) testBtn.hidden = true;
    status.textContent = '请在浏览器站点设置里允许通知';
    return;
  }

  const armWrap = document.getElementById('emaNotifyArmWrap');
  const armChk = document.getElementById('emaNotifyArm');
  const kinds = notifyKindsEnabled();
  if (armChk) armChk.checked = !!kinds.keltnerArm;

  if (pref.enabled && perm === 'granted') {
    btn.classList.add('on');
    btn.textContent = '通知已开启';
    if (testBtn) testBtn.hidden = false;
    if (armWrap) armWrap.hidden = false;
    status.textContent = `默认：共振开仓 / MK出入 / KC入场止盈止损${kinds.keltnerArm ? ' / 武装' : ''} · 需保持页面开启`;
  } else {
    btn.classList.remove('on');
    btn.textContent = '开启浏览器通知';
    if (testBtn) testBtn.hidden = true;
    if (armWrap) armWrap.hidden = true;
    status.textContent = perm === 'default' ? '点击授权后，重要信号变化会弹窗提醒' : '已授权，点击开启提醒';
  }
}

async function toggleEmaNotify() {
  if (!notifySupported()) {
    updateNotifyUi();
    return;
  }
  const pref = readNotifyPref();
  if (Notification.permission === 'denied') {
    updateNotifyUi();
    return;
  }
  if (Notification.permission !== 'granted') {
    const res = await Notification.requestPermission();
    if (res !== 'granted') {
      writeNotifyPref({ ...pref, enabled: false });
      updateNotifyUi();
      return;
    }
    writeNotifyPref({ ...pref, enabled: true, kinds: { ...defaultNotifyPref().kinds, ...(pref.kinds || {}) } });
    if (lastEmaBoard) processEmaNotifications(lastEmaBoard, { bootstrap: true });
    showBrowserNotification('短线策略通知已开启', '默认提醒：共振开仓、MK 出入、KC 入场/止盈/止损（武装需另开）', 'ema-notify-on');
    updateNotifyUi();
    return;
  }
  const enabled = !pref.enabled;
  writeNotifyPref({ ...pref, enabled, kinds: { ...defaultNotifyPref().kinds, ...(pref.kinds || {}) } });
  if (enabled) {
    if (lastEmaBoard) processEmaNotifications(lastEmaBoard, { bootstrap: true });
    showBrowserNotification('短线策略通知已开启', '默认提醒：共振开仓、MK 出入、KC 入场/止盈/止损（武装需另开）', 'ema-notify-on');
  }
  updateNotifyUi();
}

function toggleNotifyArm() {
  const pref = readNotifyPref();
  const armChk = document.getElementById('emaNotifyArm');
  const kinds = { ...defaultNotifyPref().kinds, ...(pref.kinds || {}) };
  kinds.keltnerArm = !!(armChk && armChk.checked);
  writeNotifyPref({ ...pref, kinds });
  updateNotifyUi();
}

function testEmaNotify() {
  if (!canNotify()) {
    updateNotifyUi();
    return;
  }
  showBrowserNotification('测试通知', '浏览器通知工作正常。策略变化时会用同样方式提醒。', 'ema-notify-test');
}

function initEmaNotifyUi() {
  const btn = document.getElementById('emaNotifyToggle');
  const testBtn = document.getElementById('emaNotifyTest');
  const armChk = document.getElementById('emaNotifyArm');
  if (btn) btn.addEventListener('click', () => { toggleEmaNotify().catch(() => updateNotifyUi()); });
  if (testBtn) testBtn.addEventListener('click', testEmaNotify);
  if (armChk) armChk.addEventListener('change', toggleNotifyArm);
  updateNotifyUi();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') updateNotifyUi();
  });
}

function klineFreshMs(interval) {
  if (interval === '1m') return 25 * 1000;
  if (interval === '5m') return 55 * 1000;
  if (interval === '15m') return 90 * 1000;
  if (interval === '1h') return 4 * 60 * 1000;
  if (interval === '4h') return 20 * 60 * 1000;
  if (interval === '1d') return 2 * 60 * 60 * 1000;
  if (interval === '1w') return 6 * 60 * 60 * 1000;
  return 4 * 60 * 1000;
}

function execKlineLimit(interval) {
  if (interval === '1h') return CHANNEL_KLINE_LIMIT;
  return KLINE_LIMIT;
}

function htfKlineLimit(interval) {
  if (interval === '1w') return 100;
  if (interval === '1d') return 120;
  if (interval === '4h') return CHANNEL_KLINE_LIMIT;
  return 140;
}

function klineMinBars(interval, limit) {
  if (interval === '1w') return 36;
  if (interval === '1d') return 60;
  return Math.min(80, Math.max(40, Number(limit) || 80));
}

function emptyBoard() {
  return {
    '1m': {},
    '5m': {},
    '15m': {},
    '1h': {},
    '4h': {},
    '1d': {},
    '1w': {},
    adx4h: {},
    usdtD: {},
    source: 'browser',
    fetchedAt: Date.now(),
    errors: [],
    cached: false,
  };
}

function rowFromKlines(klines, coin, interval) {
  const row = evaluateEmaTrendStrategy(klines, coin, { interval });
  return row ? attachAlphaTrend(row, klines, { interval }) : null;
}

function macdKdjFromKlines(klines, coin, interval) {
  return evaluateMacdKdjSignal(klines, coin, { interval });
}

function htfFromKlines(klines, coin, interval) {
  return evaluateHtfContext(klines, coin, { interval });
}

function ltfFromKlines(klines, coin, interval) {
  return evaluateLtfPulse(klines, coin, { interval });
}

function enrichBoardMacdKdj(board) {
  for (const tf of EXEC_INTERVALS) {
    for (const coin of Object.keys(getStrategySymbolMap())) {
      const row = board[tf] && board[tf][coin];
      if (!row || !row.macdKdj) continue;
      row.macdKdjView = annotateMacdKdjContext(row.macdKdj, board['4h']?.[coin], board['1d']?.[coin]);
    }
  }
  enrichBoardKeltnerAdx(board);
  enrichBoardLtf(board, Object.keys(getStrategySymbolMap()));
}

function enrichBoardKeltnerAdx(board) {
  if (!board) return;
  for (const coin of Object.keys(getStrategySymbolMap())) {
    const row15 = board['15m'] && board['15m'][coin];
    const row1h = board['1h'] && board['1h'][coin];
    const adx1h = row1h && row1h.adx;
    const adx4h = board.adx4h && board.adx4h[coin];

    if (row15 && row15.keltner) {
      // 15m 执行：过滤看 1h，背景看 4h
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
      // 1h 执行：过滤看 4h；本周期 1h ADX 作对照（不再把 1h 再当背景重复显示）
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

function hydrateBoardFromCache(board) {
  let hits = 0;
  for (const tf of BOARD_INTERVALS) board[tf] = board[tf] || {};
  for (const [coin, symbol] of Object.entries(getStrategySymbolMap())) {
    for (const interval of EXEC_INTERVALS) {
      const cached = lsGet(LS_KLINE + symbol + ':' + interval, KLINE_STALE_MAX_MS);
      if (!cached) continue;
      try {
        const row = rowFromKlines(cached, coin, interval);
        if (row) {
          board[interval][coin] = row;
          hits += 1;
        }
      } catch { /* ignore bad cache */ }
    }
    for (const interval of HTF_INTERVALS) {
      const maxAge = interval === '1w' ? 24 * 60 * 60 * 1000
        : interval === '1d' ? 6 * 60 * 60 * 1000
          : 2 * 60 * 60 * 1000;
      const cached = lsGet(LS_KLINE + symbol + ':' + interval, maxAge);
      if (!cached) continue;
      try {
        const mk = htfFromKlines(cached, coin, interval);
        if (mk) {
          board[interval][coin] = mk;
          hits += 1;
        }
        if (interval === '4h') {
          const adx = (mk && mk.adx) || evaluateAdx(cached, { interval: '4h' });
          if (adx) board.adx4h[coin] = adx;
        }
      } catch { /* ignore */ }
    }
    for (const interval of LTF_INTERVALS) {
      const cached = lsGet(LS_KLINE + symbol + ':' + interval, KLINE_STALE_MAX_MS);
      if (!cached) continue;
      try {
        const row = ltfFromKlines(cached, coin, interval);
        if (row) {
          board[interval][coin] = row;
          hits += 1;
        }
      } catch { /* ignore */ }
    }
  }
  enrichBoardMacdKdj(board);
  const usdtd = lsGet(LS_USDTD, 60 * 60 * 1000);
  if (usdtd) board.usdtD = usdtd;
  if (hits) board.cached = true;
  return hits;
}

const KLINE_NET_CONCURRENCY = 4;
let klineNetInflight = 0;
const klineNetWaiters = [];
let klineBackoffUntil = 0;

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function noteKlineRateLimit(ms = 1600) {
  klineBackoffUntil = Math.max(klineBackoffUntil, Date.now() + ms);
}

async function withKlineNetSlot(fn) {
  while (klineNetInflight >= KLINE_NET_CONCURRENCY) {
    await new Promise((r) => klineNetWaiters.push(r));
  }
  klineNetInflight += 1;
  try {
    const wait = klineBackoffUntil - Date.now();
    if (wait > 0) await sleep(wait);
    return await fn();
  } finally {
    klineNetInflight -= 1;
    const next = klineNetWaiters.shift();
    if (next) next();
  }
}

async function mapPoolClient(items, concurrency, fn) {
  const list = Array.isArray(items) ? items : [];
  const results = new Array(list.length);
  if (!list.length) return results;
  let next = 0;
  async function worker() {
    while (next < list.length) {
      const idx = next++;
      results[idx] = await fn(list[idx], idx);
    }
  }
  const n = Math.min(Math.max(1, concurrency), Math.max(1, list.length));
  await Promise.all(Array.from({ length: n }, () => worker()));
  return results;
}

async function fetchKlinesClient(symbol, interval, limit = KLINE_LIMIT) {
  const aliases = symbol === 'XAUUSDT' ? ['XAUUSDT', 'PAXGUSDT'] : [symbol];
  const lim = Math.max(Number(limit) || KLINE_LIMIT, 100);
  const hosts = [
    (s) => `https://data-api.binance.vision/api/v3/klines?symbol=${s}&interval=${interval}&limit=${lim}`,
    (s) => `https://api.binance.com/api/v3/klines?symbol=${s}&interval=${interval}&limit=${lim}`,
    (s) => `https://fapi.binance.com/fapi/v1/klines?symbol=${s}&interval=${interval}&limit=${lim}`,
  ];
  let lastErr = null;
  for (const sym of aliases) {
    for (const make of hosts) {
      try {
        const res = await fetch(make(sym), { signal: AbortSignal.timeout(8000) });
        if (res.status === 429 || res.status === 418) {
          noteKlineRateLimit();
          lastErr = new Error('klines 429');
          await sleep(1600);
          continue;
        }
        if (!res.ok) {
          lastErr = new Error('klines ' + res.status);
          continue;
        }
        const data = await res.json();
        if (Array.isArray(data) && data.length >= klineMinBars(interval, lim)) return data;
        lastErr = new Error('klines short');
      } catch (e) {
        lastErr = e;
      }
    }
  }
  throw lastErr || new Error('klines ' + symbol);
}

async function getKlinesCached(symbol, interval, force, limit = KLINE_LIMIT) {
  const key = LS_KLINE + symbol + ':' + interval;
  if (!force) {
    const hit = lsGet(key, klineFreshMs(interval));
    if (hit) return hit;
  }
  const klines = await withKlineNetSlot(() => fetchKlinesClient(symbol, interval, limit));
  lsSet(key, klines);
  return klines;
}

async function fetchCgMcaps(id, days) {
  const res = await fetch(`https://api.coingecko.com/api/v3/coins/${id}/market_chart?vs_currency=usd&days=${days}`);
  if (!res.ok) throw new Error('cg ' + id + ' ' + res.status);
  const data = await res.json();
  return data.market_caps || [];
}

const BTC_CIRCULATING = 19.85e6;
const ETH_CIRCULATING = 120.7e6;

function lookupPriceAsOf(sortedPairs, t) {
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

async function fetchUsdtCircUsd() {
  const res = await fetch('https://stablecoins.llama.fi/stablecoincharts/all?stablecoin=1');
  if (!res.ok) throw new Error('llama usdt ' + res.status);
  const arr = await res.json();
  if (!Array.isArray(arr) || !arr.length) throw new Error('llama usdt empty');
  const last = arr[arr.length - 1];
  const v = Number(last?.totalCirculatingUSD?.peggedUSD ?? last?.totalCirculating?.peggedUSD);
  if (!Number.isFinite(v) || v <= 0) throw new Error('llama usdt bad value');
  return v;
}

/** 用币安 BTC/ETH K 线 + USDT 流通市值构造 USDT.D 代理序列（不依赖 CoinGecko） */
function dominanceKlinesFromBinance(btcKlines, ethKlines, usdtMc, scaleTo) {
  // ETH 用 as-of 对齐，避免 15m 开盘时间偶发错位导致整列被跳过
  const ethSeries = (ethKlines || [])
    .map((k) => [Number(k[0]), Number(k[4])])
    .filter(([t, px]) => Number.isFinite(t) && Number.isFinite(px) && px > 0)
    .sort((a, b) => a[0] - b[0]);
  const rows = [];
  for (const k of btcKlines || []) {
    const t = Number(k[0]);
    const btcPx = Number(k[4]);
    const ethPx = lookupPriceAsOf(ethSeries, t);
    if (!Number.isFinite(btcPx) || !Number.isFinite(ethPx) || btcPx <= 0 || ethPx <= 0) continue;
    const btcMc = btcPx * BTC_CIRCULATING;
    const ethMc = ethPx * ETH_CIRCULATING;
    const proxy = (100 * usdtMc) / (usdtMc + btcMc + ethMc);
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

function buildUsdtDRow(klines, interval) {
  const row = evaluateEmaTrendStrategy(klines, 'USDT.D', {
    interval, valueKind: 'pct', inverse: true, approx: true,
  });
  return row ? attachAlphaTrend(row, klines, { interval }) : null;
}

async function fetchUsdtDFromBinanceProxy(scaleTo) {
  const usdtMc = await fetchUsdtCircUsd();
  const [btc1h, eth1h, btc15, eth15] = await Promise.all([
    fetchKlinesClient('BTCUSDT', '1h', 160),
    fetchKlinesClient('ETHUSDT', '1h', 160),
    fetchKlinesClient('BTCUSDT', '15m', 160),
    fetchKlinesClient('ETHUSDT', '15m', 160),
  ]);
  const k1h = dominanceKlinesFromBinance(btc1h, eth1h, usdtMc, scaleTo);
  const k15 = dominanceKlinesFromBinance(btc15, eth15, usdtMc, scaleTo);
  return {
    '1h': buildUsdtDRow(k1h, '1h'),
    '15m': buildUsdtDRow(k15, '15m'),
    meta: {
      source: 'Binance BTC/ETH + Llama USDT 流通市值代理',
      scaleTo: Number.isFinite(scaleTo) ? scaleTo : null,
      bars1h: k1h.length,
      bars15: k15.length,
      usdtMc,
    },
    error: '',
  };
}

async function fetchUsdtDInBrowser() {
  const out = { '15m': null, '1h': null, meta: {}, error: '' };
  let scaleTo = null;
  try {
    const ov = await fetchJSON('/api/overview');
    scaleTo = Number(ov?.usdtDominance);
  } catch { /* ignore */ }
  if (!Number.isFinite(scaleTo)) {
    try {
      const g = await fetch('https://api.coingecko.com/api/v3/global').then((r) => r.json());
      scaleTo = Number(g?.data?.market_cap_percentage?.usdt);
    } catch { /* optional scale */ }
  }
  if (Number.isFinite(scaleTo)) out.meta.scaleTo = scaleTo;

  // 主路径：币安代理（稳定，不受 CG 429 影响）
  try {
    const proxied = await fetchUsdtDFromBinanceProxy(scaleTo);
    if (proxied['1h'] || proxied['15m']) return proxied;
    out.error = '币安代理序列不足以计算 EMA';
  } catch (err) {
    out.error = '币安/Llama 代理失败：' + (err.message || err);
  }

  // 次路径：CoinGecko 14 天市值（可能限流）
  try {
    const [t, b, e] = await Promise.all([
      fetchCgMcaps('tether', 14),
      fetchCgMcaps('bitcoin', 14),
      fetchCgMcaps('ethereum', 14),
    ]);
    const k1h = toDominanceKlines(t, b, e, INTERVAL_MS['1h'], scaleTo);
    const k15 = toDominanceKlines(t, b, e, INTERVAL_MS['15m'], scaleTo);
    out['1h'] = buildUsdtDRow(k1h, '1h');
    out['15m'] = buildUsdtDRow(k15, '15m');
    out.meta.source = 'CoinGecko market_chart 14d';
    out.meta.bars1h = k1h.length;
    out.meta.bars15 = k15.length;
    if (out['1h'] || out['15m']) out.error = '';
  } catch (err) {
    out.error = (out.error ? out.error + '；' : '') + 'CoinGecko：' + (err.message || err);
  }
  return out;
}

function boardHasClientRows(board) {
  if (!board) return false;
  return ['15m', '1h'].some((tf) => Object.values(board[tf] || {}).some((row) => row && row.lastSignal));
}

async function fetchCoinGeckoPrices() {
  try {
    let data;
    try {
      data = await fetchBinancePricesClient();
    } catch {
      const ids = Object.keys(COINGECKO_IDS).join(',');
      data = await fetchJSON(`/api/coingecko/prices?ids=${ids}`);
    }
    if (data.status?.error_code || data.error || !data.bitcoin) {
      throw new Error(data.status?.error_message || data.error || '价格数据为空');
    }
    for (const [id, info] of Object.entries(COINGECKO_IDS)) {
      const item = data[id];
      if (!item) continue;
      const priceEl = document.getElementById(info.el + 'Price');
      const changeEl = document.getElementById(info.el + 'Change');
      if (priceEl) priceEl.textContent = fmtPrice(item.usd);
      if (changeEl) {
        const ch = item.usd_24h_change || 0;
        changeEl.textContent = fmtPct(ch);
        changeEl.className = 'coin-change ' + (ch >= 0 ? 'up' : 'down');
      }
    }
    lastBtcChange = data.bitcoin?.usd_24h_change;
    const prices = {};
    for (const [id, info] of Object.entries(COINGECKO_IDS)) {
      if (data[id]) prices[info.name] = { usd: data[id].usd, chg: data[id].usd_24h_change };
    }
    if (data.xau?.usd) prices.XAU = { usd: data.xau.usd, chg: data.xau.usd_24h_change };
    updateOverview({ prices });
    if (data.xau?.usd) {
      const priceEl = document.getElementById('xauPrice');
      const changeEl = document.getElementById('xauChange');
      if (priceEl) priceEl.textContent = '$' + Number(data.xau.usd).toLocaleString('en-US', { maximumFractionDigits: 1 });
      if (changeEl && data.xau.usd_24h_change != null) {
        const ch = data.xau.usd_24h_change;
        changeEl.textContent = fmtPct(ch);
        changeEl.className = 'coin-change ' + (ch >= 0 ? 'up' : 'down');
      }
    }
    setPriceNote('');
    setPriceStamp(data.meta);
    const header = document.getElementById('lastUpdate');
    if (header && data.meta?.fetchedAt) {
      header.textContent = (data.meta.source === 'binance' ? '行情 ' : '备用行情 ') + clockText(data.meta.fetchedAt);
    }
  } catch (e) {
    console.warn('Price fetch failed:', e.message);
    setPriceNote('实时价格暂不可用，稍后会自动重试');
  }
}

async function fetchGoldPrice() {
  try {
    const data = await fetchJSON('/api/gold/spot');
    const priceEl = document.getElementById('xauPrice');
    const changeEl = document.getElementById('xauChange');

    if (priceEl && data.spot_usd_oz && changeEl && changeEl.textContent === '') {
      priceEl.textContent = '$' + Number(data.spot_usd_oz).toLocaleString('en-US', { maximumFractionDigits: 1 });
      changeEl.textContent = '黄金现货';
      changeEl.className = 'coin-change up';
    }

    // Render gold detail bar
    const bar = document.getElementById('goldBar');
    if (bar && data.spot_usd_oz) {
      const items = [
        { label: 'XAU/USD', value: '$' + Number(data.spot_usd_oz).toLocaleString('en-US', { maximumFractionDigits: 1 }) },
        { label: 'Silver', value: '$' + Number(data.silver_usd_oz).toFixed(2) },
        { label: 'Gold/Silver', value: Number(data.gold_silver_ratio).toFixed(2) },
        { label: 'BTC/Gold', value: Number(data.btc_gold_oz).toFixed(2) + ' oz' },
        { label: 'PAXG', value: '$' + Number(data.paxg_usd).toLocaleString('en-US', { maximumFractionDigits: 1 }) },
        { label: 'BTC mcap/Gold mcap', value: Number(data.btc_vs_gold_mcap_pct).toFixed(2) + '%' },
      ];
      bar.innerHTML = items.map(i => `<div class="gold-stat"><span class="gold-stat-label">${i.label}</span><span class="gold-stat-value">${i.value}</span></div>`).join('');
    }
  } catch (e) {
    console.warn('Gold price fetch failed:', e.message);
  }
}

function fmtMcap(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return '--';
  if (n >= 1e12) return '$' + (n / 1e12).toFixed(2) + 'T';
  if (n >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
  return fmtUsd(n);
}

function emaCrossHtml(ls) {
  if (!ls) return '<span class="ema-muted">尚无穿越</span>';
  const cls = ls.dir === 'up' ? 'ema-up' : 'ema-down';
  const ago = ls.timeAgoText ? `<span class="ema-muted"> · ${ls.timeAgoText}</span>` : '';
  return `<span class="ema-cross ${cls}">${ls.label}</span>${ago}`;
}

function emaFilterText(row) {
  if (!row) return '--';
  const rsi = Number.isFinite(row.rsi6) ? row.rsi6.toFixed(0) : '--';
  const macd = row.macdAboveZero ? 'MACD>0' : 'MACD<0';
  const tagCls = row.setup === 'long' ? 'long' : row.setup === 'short' ? 'short' : 'watch';
  return `<span class="strategy-tag ${tagCls}">${row.setupLabel}</span><span class="ema-meta">${macd} · RSI6 ${rsi}</span>`;
}

function alphaHtml(at) {
  if (!at) return '<span class="strategy-tag watch">--</span>';
  const cls = at.bull ? 'long' : at.bear ? 'short' : 'watch';
  const ev = at.lastEventLabel ? `<span class="ema-meta">${at.lastEventLabel}</span>` : '';
  return `<span class="strategy-tag ${cls}">${at.stateLabel}</span>${ev}`;
}

function combinedHtml(row) {
  const c = row && row.combined;
  if (!c) return '<span class="strategy-tag watch">--</span>';
  const cls = c.dir === 'long' ? 'long' : c.dir === 'short' ? 'short' : 'watch';
  return `<span class="strategy-tag ${cls}">${c.label}</span>`;
}

function combinedDir(row) {
  const d = row && row.combined && row.combined.dir;
  return d === 'long' || d === 'short' ? d : 'watch';
}

function bbHtml(bb) {
  if (!bb) return '<span class="strategy-tag watch">--</span>';
  const cls = bb.width === 'expand'
    ? (bb.zone === 'lower' || bb.zone === 'below' ? 'short' : 'long')
    : 'watch';
  return `<span class="strategy-tag ${cls}" title="${escAttr(bb.hint || '')}">${bb.label}</span>`;
}

function bollMidHtml(bm) {
  if (!bm) return '<span class="strategy-tag watch">--</span>';
  const cls = bm.setup === 'long' ? 'long' : bm.setup === 'short' ? 'short' : 'watch';
  const last = bm.lastLabel ? `<span class="ema-meta">${bm.lastLabel}</span>` : '';
  return `<span class="strategy-tag ${cls}" title="${escAttr(bm.hint || '')}">${bm.setupLabel}</span>${last}`;
}

function macdKdjActionClass(view) {
  if (!view) return 'watch';
  if (view.action === 'entry') return 'long';
  if (view.action === 'exit' || view.action === 'overbought') return 'short';
  if (view.action === 'counter') return 'watch';
  if (view.action === 'hold' && view.bias === 'with') return 'long';
  if (view.action === 'hold' && view.bias === 'against') return 'watch';
  return 'watch';
}

function macdKdjHtml(view) {
  if (!view) return '<span class="strategy-tag watch">--</span>';
  const cls = macdKdjActionClass(view);
  const hist = formatMacdHist(view.hist);
  const k = Number.isFinite(view.k) ? view.k.toFixed(0) : '--';
  const d = Number.isFinite(view.d) ? view.d.toFixed(0) : '--';
  const j = Number.isFinite(view.j) ? view.j.toFixed(0) : '--';
  const edge = view.buyEdge && view.lastBuy
    ? ` · 买 ${view.lastBuy.timeAgoText}`
    : view.sellEdge && view.lastSell
      ? ` · 卖 ${view.lastSell.timeAgoText}`
      : '';
  return `<span class="strategy-tag ${cls}" title="${escAttr(view.reason || '')}">${view.actionLabel}</span><span class="ema-meta">Hist ${hist} · KDJ ${k}/${d}/${j}${edge}</span>`;
}

function keltnerTagClass(kc) {
  if (!kc) return 'watch';
  if (kc.confidence === 'low') return 'watch';
  if (kc.dir === 'long') return 'long';
  if (kc.dir === 'short') return 'short';
  return 'watch';
}

function keltnerAdviceClass(dir) {
  if (dir === 'long') return 'long';
  if (dir === 'short') return 'short';
  if (dir === 'hold') return 'long';
  if (dir === 'exit' || dir === 'reduce' || dir === 'skip') return 'watch';
  return 'watch';
}

function keltnerSignalChips(kc) {
  if (!kc || !kc.ready) return '';
  const chips = [];
  if (kc.armLongEdge) chips.push('<span class="strategy-tag long">武装多</span>');
  if (kc.armShortEdge) chips.push('<span class="strategy-tag short">武装空</span>');
  if (kc.longEntry) chips.push('<span class="strategy-tag long">多入场</span>');
  if (kc.shortEntry) chips.push('<span class="strategy-tag short">空入场</span>');
  if (kc.longTp) chips.push('<span class="strategy-tag long">多止盈</span>');
  if (kc.shortTp) chips.push('<span class="strategy-tag short">空止盈</span>');
  if (kc.longSl) chips.push('<span class="strategy-tag watch">多止损</span>');
  if (kc.shortSl) chips.push('<span class="strategy-tag watch">空止损</span>');
  if (!chips.length && kc.signalKind === 'armed' && kc.armedLong) {
    chips.push('<span class="strategy-tag long">武装多·等入场</span>');
  }
  if (!chips.length && kc.signalKind === 'armed' && kc.armedShort) {
    chips.push('<span class="strategy-tag short">武装空·等入场</span>');
  }
  if (!chips.length && kc.signalKind === 'active' && kc.phase === 'in_long') {
    const ago = kc.lastLongEntry?.timeAgoText ? ` · ${kc.lastLongEntry.timeAgoText}` : '';
    chips.push(`<span class="strategy-tag long">多入场后未平${ago}</span>`);
  }
  if (!chips.length && kc.signalKind === 'active' && kc.phase === 'in_short') {
    const ago = kc.lastShortEntry?.timeAgoText ? ` · ${kc.lastShortEntry.timeAgoText}` : '';
    chips.push(`<span class="strategy-tag short">空入场后未平${ago}</span>`);
  }
  if (!chips.length) chips.push('<span class="strategy-tag watch">无事件</span>');
  return `<div class="kc-signals">${chips.join('')}</div>`;
}

function keltnerHtml(kc) {
  if (!kc || !kc.ready) return '<span class="strategy-tag watch">--</span>';
  const cls = keltnerTagClass(kc);
  const filter = kc.filterAdx && kc.filterTf
    ? `过滤 ${kc.filterTf} ADX${kc.filterAdx.adx.toFixed(0)} ${kc.filterAdx.regimeLabel}`
    : (kc.adx && Number.isFinite(kc.adx.adx)
      ? `ADX${kc.adx.adx.toFixed(0)} ${kc.adx.regimeLabel}`
      : 'ADX--');
  const local = kc.localAdx && kc.filterTf
    ? `本周期 ${kc.localAdx.adx.toFixed(0)} ${kc.localAdx.regimeLabel}`
    : '';
  const bg = kc.bgAdx && kc.bgTf
    ? `背景 ${kc.bgTf} ADX${kc.bgAdx.adx.toFixed(0)} ${kc.bgAdx.regimeLabel}`
    : '';
  const mid = Number.isFinite(kc.midline) ? fmtBand(kc.midline) : '--';
  const ou = Number.isFinite(kc.outerUpper) ? fmtBand(kc.outerUpper) : '--';
  const ol = Number.isFinite(kc.outerLower) ? fmtBand(kc.outerLower) : '--';
  const iu = Number.isFinite(kc.innerUpper) ? fmtBand(kc.innerUpper) : '--';
  const il = Number.isFinite(kc.innerLower) ? fmtBand(kc.innerLower) : '--';
  const adxTitle = [filter, local, bg].filter(Boolean).join(' · ');
  // 信息保留：主行看事件+状态；ADX/轨道放次行（不删）
  const advice = kc.advice
    ? `<div class="ema-hint kc-advice"><span class="strategy-tag ${keltnerAdviceClass(kc.adviceDir)}">建议</span> ${kc.advice}</div>`
    : '';
  return `${keltnerSignalChips(kc)}
    <div class="kc-main"><span class="strategy-tag ${cls}" title="${escAttr(kc.hint || '')}">${kc.stateLabel}</span></div>
    <div class="ema-meta kc-meta" title="${escAttr(adxTitle)}">${filter}${local ? ' · ' + local : ''}${bg ? ' · ' + bg : ''}</div>
    <div class="ema-meta kc-meta">中 ${mid} · 内 ${il}/${iu} · 外 ${ol}/${ou}</div>
    ${advice}`;
}

function sparklineSvg(values, tone = 'up') {
  const pts = (values || []).filter((v) => Number.isFinite(v));
  if (pts.length < 2) return '';
  const w = 72;
  const h = 22;
  const min = Math.min(...pts);
  const max = Math.max(...pts);
  const span = max - min || 1;
  const path = pts.map((v, i) => {
    const x = (i / (pts.length - 1)) * w;
    const y = h - ((v - min) / span) * (h - 2) - 1;
    return `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(' ');
  const stroke = tone === 'down' ? 'var(--short)' : 'var(--long)';
  return `<svg class="sparkline" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" aria-hidden="true"><path d="${path}" fill="none" style="stroke:${stroke}" stroke-width="1.5" /></svg>`;
}

function htfChipClass(row, fallback) {
  if (!row) return 'watch';
  const wb = row.weeklyMacd || (row.htf && row.htf.weeklyMacd);
  if (wb && wb.bias === 'long') return 'long';
  if (wb && wb.bias === 'short') return 'short';
  const st = row.htf && row.htf.stance;
  if (st === 'long-only' || st === 'long-bias') return 'long';
  if (st === 'short-only' || st === 'short-bias') return 'short';
  const mid = row.htf && row.htf.midKind;
  if (mid === 'strong' || mid === 'firm') return 'long';
  if (mid === 'oversold' || mid === 'weak' || mid === 'soft') return 'short';
  if (row.overbought) return 'short';
  if (row.macdBull) return 'long';
  return fallback || 'watch';
}

function macdBarsHtml(spark) {
  const arr = (spark || []).filter((v) => Number.isFinite(v));
  if (arr.length < 4) return '';
  const max = Math.max(...arr.map((v) => Math.abs(v)), 1e-12);
  const last = arr.length - 1;
  const bars = arr.map((h, i) => {
    const px = Math.max(2, Math.round((Math.abs(h) / max) * 10));
    const forming = i === last;
    const closed = i === last - 1;
    const cls = (h >= 0 ? 'up' : 'dn') + (forming ? ' is-open' : '') + (closed ? ' is-closed' : '');
    return `<i class="macd-bar ${cls}" style="height:${px}px"></i>`;
  }).join('');
  return `<span class="macd-bars" title="MACD(12,26,9) 柱：加粗为上一根已收盘，半透明为本周期未收">${bars}</span>`;
}

function volHtml(vol) {
  if (!vol || !vol.label) return '<span class="ema-muted">量 --</span>';
  const cls = vol.barDir === 'up' ? 'long' : vol.barDir === 'down' ? 'short' : 'watch';
  const rx = Number.isFinite(vol.ratio) ? vol.ratio.toFixed(2) + 'x' : '--';
  return `<span class="strategy-tag ${cls}">${vol.label}</span><span class="ema-meta">${rx}</span>`;
}

function fmtDistPct(n) {
  if (!Number.isFinite(n)) return '--';
  const sign = n > 0 ? '+' : '';
  return sign + n.toFixed(2) + '%';
}

function htfMkTail(row) {
  const hist = formatMacdHist(row.hist);
  const k = Number.isFinite(row.k) ? row.k.toFixed(0) : '--';
  const d = Number.isFinite(row.d) ? row.d.toFixed(0) : '--';
  const j = Number.isFinite(row.j) ? row.j.toFixed(0) : '--';
  return `Hist ${hist} · KDJ ${k}/${d}/${j}`;
}

function macdKdjBgHtml(board, coin) {
  const h4 = board && board['4h'] && board['4h'][coin];
  const d1 = board && board['1d'] && board['1d'][coin];
  const w1 = board && board['1w'] && board['1w'][coin];
  const h4h = h4 && h4.htf;
  const d1h = d1 && d1.htf;
  const w1h = w1 && w1.htf;

  let label4;
  if (!h4) label4 = '4h 背景未就绪';
  else {
    const mid = h4h && h4h.midState ? h4h.midState : (h4.overbought ? '超买' : h4.macdBull ? '多头' : '空头');
    const dist = h4h && Number.isFinite(h4h.distPct) ? `距EMA56 ${fmtDistPct(h4h.distPct)}` : '';
    const zone = h4h && h4h.bb ? h4h.bb.zoneLabel : '';
    const hv = h4.volume || (h4h && h4h.volume);
    const vol = hv && hv.label
      ? `量${hv.label}${Number.isFinite(hv.ratio) ? ' ' + hv.ratio.toFixed(2) + 'x' : ''}`
      : '';
    const burst = h4.sr && h4.sr.volumeBurst ? '爆量' : '';
    const shape = h4h && h4h.emaShape ? emaShapeHtml(h4h.emaShape) : '';
    label4 = [shape, `4h ${mid}`, dist, zone, vol, burst, htfMkTail(h4)].filter(Boolean).join(' · ');
  }

  let label1;
  if (!d1) label1 = '1d 背景未就绪';
  else {
    const mk = d1.overbought ? '1d 超买' : d1.macdBull ? '1d 多头' : '1d 空头';
    const env = d1.overbought && d1.macdBull ? '日线多头但KDJ超买' : d1.macdBull ? '日线多头环境' : '日线空头环境';
    const stance = d1h && d1h.stanceLabel ? d1h.stanceLabel : '';
    const adx = d1h && d1h.adx ? `ADX${d1h.adx.adx.toFixed(0)}${d1h.adx.regimeLabel}` : '';
    const shape = d1h && d1h.emaShape ? emaShapeHtml(d1h.emaShape) : (d1h && d1h.emaTrendLabel ? escText(d1h.emaTrendLabel) : '');
    label1 = [shape, mk, stance, env, adx].filter(Boolean).join(' · ');
  }

  let labelW = '';
  let wBars = '';
  if (w1) {
    const wb = w1.weeklyMacd || (w1h && w1h.weeklyMacd);
    const wv = w1.volume || (w1h && w1h.volume);
    if (wb) {
      const closed = Number.isFinite(wb.closedHist) ? `上周柱 ${formatMacdHist(wb.closedHist)}` : '上周柱 --';
      const forming = Number.isFinite(wb.formingHist) ? `本周柱 ${formatMacdHist(wb.formingHist)}未收` : '';
      const vol = wv && wv.label
        ? `周量${wv.label}${Number.isFinite(wv.ratio) ? ' ' + wv.ratio.toFixed(2) + 'x' : ''}`
        : '';
      const shape = w1h && w1h.emaShape ? emaShapeHtml(w1h.emaShape) : '';
      labelW = [shape, `1w ${wb.stanceLabel}`, closed, forming, vol].filter(Boolean).join(' · ');
      wBars = macdBarsHtml(wb.histSpark);
    } else {
      const mk = w1.overbought ? '1w 超买' : w1.macdBull ? '1w 多头' : '1w 空头';
      const stance = w1h && w1h.stanceLabel ? w1h.stanceLabel : '';
      const adx = w1h && w1h.adx ? `ADX${w1h.adx.adx.toFixed(0)}${w1h.adx.regimeLabel}` : '';
      const shape = w1h && w1h.emaShape ? emaShapeHtml(w1h.emaShape) : '';
      labelW = [shape, mk, stance, adx].filter(Boolean).join(' · ');
      wBars = macdBarsHtml(w1.histSpark);
    }
  }

  const chips = [
    w1 ? `<span class="ema-chip ${htfChipClass(w1)}" title="1w 先看 EMA7/21/56 排列和 7/21 金叉或死叉，方向仍用上一根已收盘周K的 MACD 柱">${labelW}${wBars}</span>` : '',
    `<span class="ema-chip ${htfChipClass(d1)}" title="1d 先看排列和 7/21 金叉或死叉，再看趋势还是震荡">${label1}</span>`,
    `<span class="ema-chip ${htfChipClass(h4)}" title="4h 先看排列和 7/21 金叉或死叉，再看强势多/多头走弱/超跌偏空">${label4}</span>`,
  ].filter(Boolean).join('');

  return `<div class="ema-chip-row" aria-label="大周期背景">
    <span class="ema-chip-label">背景</span>
    ${chips}
  </div>`;
}

function fmtBand(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return '--';
  if (n >= 1000) return n.toLocaleString('en-US', { maximumFractionDigits: 0 });
  if (n >= 1) return n.toFixed(2);
  return n.toFixed(4);
}

function bbRailsHtml(bb) {
  if (!bb) return '';
  return `<div class="bb-rails">
    <span class="rail-up">上 ${fmtBand(bb.upper)}</span>
    <span class="rail-mid">中 ${fmtBand(bb.mid)}</span>
    <span class="rail-dn">下 ${fmtBand(bb.lower)}</span>
    <span class="rail-pb">%B ${Number.isFinite(bb.pctB) ? bb.pctB.toFixed(2) : '--'}</span>
  </div>`;
}

function escAttr(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;');
}

function escText(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function emaShapeHtml(shape) {
  if (!shape) return '<span class="ema-muted">形态未算</span>';
  const cls = shape.stack === 'long' ? 'long' : shape.stack === 'short' ? 'short' : 'watch';
  const order = shape.order ? `<span class="ema-meta">${escText(shape.order)}</span>` : '';
  const cross = shape.cross21
    ? goldCrossHtml(shape.cross21)
    : '<span class="ema-muted">近期未见 7/21 金叉/死叉</span>';
  const note = shape.note ? `<span class="ema-muted">${escText(shape.note)}</span>` : '';
  return [
    `<span class="strategy-tag ${cls}">${escText(shape.stackLabel)}</span>`,
    order,
    cross,
    note,
  ].filter(Boolean).join('<span class="ema-meta"> · </span>');
}

function emaMetric(label, valueHtml) {
  return `<div class="ema-metric"><span class="ema-metric-k">${label}</span><span class="ema-metric-v">${valueHtml}</span></div>`;
}

function tfRoleLabel(tf) {
  if (tf === '1m') return '触发';
  if (tf === '5m') return '确认';
  if (tf === '15m' || tf === '1h') return '结构';
  if (tf === '4h') return '中期';
  if (tf === '1d' || tf === '1w') return '背景';
  return '';
}

function goldCrossHtml(g) {
  if (!g) return '<span class="ema-muted">未见金叉/死叉</span>';
  const cls = g.dir === 'up' ? 'ema-up' : 'ema-down';
  const ago = g.timeAgoText ? `<span class="ema-muted"> · ${g.timeAgoText}</span>` : '';
  return `<span class="ema-cross ${cls}">${g.label}</span>${ago}`;
}

function ema56PosHtml(row) {
  if (!row || !Number.isFinite(row.price) || !Number.isFinite(row.ema56)) {
    return '<span class="ema-muted">--</span>';
  }
  const pulse = row.pulse || {};
  const above = row.price > row.ema56;
  const dist = distPctToEma56Safe(row.price, row.ema56);
  const cross = pulse.closeCross56 === 'up'
    ? '收盘向上反穿'
    : pulse.closeCross56 === 'down'
      ? '收盘向下跌破'
      : (above ? '站上EMA56' : 'EMA56下方');
  const cls = pulse.closeCross56 === 'up' || (above && !pulse.closeCross56) ? 'long' : 'short';
  return `<span class="strategy-tag ${cls}">${cross}</span><span class="ema-meta">距EMA56 ${fmtDistPct(dist)}</span>`;
}

function distPctToEma56Safe(close, ema56) {
  if (!Number.isFinite(close) || !Number.isFinite(ema56) || ema56 === 0) return null;
  return (close / ema56 - 1) * 100;
}

function renderLtfCol(tf, row) {
  const role = tfRoleLabel(tf);
  if (!row || !row.lastSignal) {
    return `<div class="ema-tf-col ema-ltf-col is-empty"><div class="ema-tf-head"><span class="ema-tf-id"><span class="ema-tf">${tf}</span><span class="ema-role">${role}</span></span></div><div class="ema-empty">K线未返回</div></div>`;
  }
  const dir = combinedDir(row);
  const c = row.combined;
  const reason = c && c.reason ? `<div class="ema-hint">${c.reason}</div>` : '';
  const mk = row.macdKdj;
  const mkLine = mk
    ? `<span class="ema-meta">Hist ${formatMacdHist(mk.hist)} · KDJ ${Number.isFinite(mk.k) ? mk.k.toFixed(0) : '--'}/${Number.isFinite(mk.d) ? mk.d.toFixed(0) : '--'}/${Number.isFinite(mk.j) ? mk.j.toFixed(0) : '--'}</span>`
    : '';
  return `<div class="ema-tf-col ema-ltf-col dir-${dir}">
    <div class="ema-tf-head">
      <span class="ema-tf-id"><span class="ema-tf">${tf}</span><span class="ema-role">${role}</span></span>
      <span class="ema-tf-head-right">
        ${combinedHtml(row)}
        ${tf === '1m' && row.ut ? utHtml(row.ut) : ''}
      </span>
    </div>
    ${reason}
    <div class="ema-metrics">
      ${emaMetric('形态', emaShapeHtml(row.emaShape))}
      ${emaMetric('穿越', emaCrossHtml(row.lastSignal))}
      ${emaMetric('分界', ema56PosHtml(row))}
      ${emaMetric('布林', bbHtml(row.bb))}
      ${row.bb ? emaMetric('轨道', bbRailsHtml(row.bb)) : ''}
      ${mk ? emaMetric('MK', mkLine) : ''}
      ${row.volume ? emaMetric('量', volHtml(row.volume)) : ''}
    </div>
  </div>`;
}

function utHtml(ut) {
  if (!ut || !ut.ready) return '<span class="strategy-tag watch">--</span>';
  const cls = ut.buyEvent || (ut.dir === 'long' && !ut.sellEvent)
    ? 'long'
    : ut.sellEvent || ut.dir === 'short' ? 'short' : 'watch';
  let tag = 'UT平';
  if (ut.buyEvent) tag = 'UT上穿';
  else if (ut.sellEvent) tag = 'UT下穿';
  else if (ut.dir === 'long') tag = 'UT多';
  else if (ut.dir === 'short') tag = 'UT空';
  const stop = ut.stopText || srPx(ut.stop);
  const ago = Number.isFinite(ut.lastFlipAgo) && !ut.buyEvent && !ut.sellEvent
    ? `上次${ut.lastFlip === 'buy' ? '上穿' : '下穿'} ${ut.lastFlipAgo} 根前`
    : '';
  return `<span class="strategy-tag ${cls}" title="${escAttr(ago)}">${tag}</span><span class="ema-meta">止损 ${stop}</span>`;
}

function renderEmaTfCol(tf, row) {
  const role = tfRoleLabel(tf);
  if (!row || !row.lastSignal) {
    return `<div class="ema-tf-col is-empty"><div class="ema-tf-head"><span class="ema-tf-id"><span class="ema-tf">${tf}</span>${role ? `<span class="ema-role">${role}</span>` : ''}</span></div><div class="ema-empty">K线未返回</div></div>`;
  }
  const ls = row.lastSignal;
  const c = row.combined;
  const mk = row.macdKdjView || row.macdKdj;
  const kc = row.keltner;
  const dir = combinedDir(row);
  const reason = c && c.reason ? `<div class="ema-hint">${c.reason}</div>` : '';
  const mkHint = mk && mk.reason ? `<div class="ema-hint">${mk.reason}</div>` : '';
  const bbHint = row.bb && row.bb.hint ? `<div class="ema-hint">${row.bb.hint}</div>` : '';
  const midHint = row.bollMid && row.bollMid.hint ? `<div class="ema-hint">${row.bollMid.hint}</div>` : '';
  // KC 建议已在 keltnerHtml 内完整展示，避免再重复贴一遍 hint
  return `<div class="ema-tf-col dir-${dir}">
    <div class="ema-tf-head">
      <span class="ema-tf-id"><span class="ema-tf">${tf}</span>${role ? `<span class="ema-role">${role}</span>` : ''}</span>
      ${combinedHtml(row)}
    </div>
    ${reason}
    <div class="ema-metrics">
      ${emaMetric('形态', emaShapeHtml(row.emaShape))}
      ${emaMetric('穿越', emaCrossHtml(ls))}
      ${emaMetric('过滤', emaFilterText(row))}
      ${emaMetric('AT', alphaHtml(row.alpha))}
      ${emaMetric('布林', bbHtml(row.bb))}
      ${row.bb ? emaMetric('轨道', bbRailsHtml(row.bb)) : ''}
      ${emaMetric('中轴', bollMidHtml(row.bollMid))}
      ${emaMetric('MK', macdKdjHtml(mk))}
      ${emaMetric('KC', keltnerHtml(kc))}
      ${row.volume ? emaMetric('量', volHtml(row.volume) + (row.sr && row.sr.volumeBurst ? '<span class="strategy-tag burst">爆量</span>' : '')) : ''}
    </div>
    ${mkHint}${bbHint}${midHint}
  </div>`;
}

function renderQualPanel(data, coin) {
  const forecast = evaluateTfForecast({
    r1m: data && data['1m'] && data['1m'][coin],
    r5m: data && data['5m'] && data['5m'][coin],
    r15: data && data['15m'] && data['15m'][coin],
    r1h: data && data['1h'] && data['1h'][coin],
    h4: data && data['4h'] && data['4h'][coin],
    d1: data && data['1d'] && data['1d'][coin],
    w1: data && data['1w'] && data['1w'][coin],
  });
  if (!forecast) return '';
  const badgeCls = forecast.badgeDir === 'long' ? 'long' : forecast.badgeDir === 'short' ? 'short' : 'watch';
  const predCls = forecast.pred.dir === 'long' ? 'long' : forecast.pred.dir === 'short' ? 'short' : 'watch';
  const rows = (forecast.checks || []).map((c) => {
    const mark = c.pass === true ? '✓' : c.pass === false ? '✕' : '–';
    const st = c.pass === true ? 'is-pass' : c.pass === false ? 'is-fail' : 'is-skip';
    return `<div class="ema-qual-row ${st}">
      <span class="ema-qual-mark" aria-hidden="true">${mark}</span>
      <span class="ema-qual-name">${c.name}</span>
      <span class="ema-qual-val">${c.detail || ''}</span>
    </div>`;
  }).join('');
  const fail = forecast.failed && forecast.failed.length
    ? `<div class="ema-qual-miss">未通过：${forecast.failed.join('、')}</div>`
    : `<div class="ema-qual-miss is-ok">清单已通过 ${forecast.passN} 项</div>`;
  return `<div class="ema-qual" aria-label="开仓资格">
    <div class="ema-qual-head">
      <span class="ema-qual-kicker">开仓资格</span>
      <span class="strategy-tag ${badgeCls}">${forecast.badge}</span>
      ${macdBarsHtml(data && data['1w'] && data['1w'][coin] && (data['1w'][coin].histSpark || (data['1w'][coin].weeklyMacd && data['1w'][coin].weeklyMacd.histSpark)))}
      <span class="ema-qual-votes">${forecast.votes || ''}</span>
    </div>
    ${forecast.meta ? `<div class="ema-qual-meta">${forecast.meta}</div>` : ''}
    <div class="ema-qual-list">${rows}</div>
    <div class="ema-qual-pred">
      <span class="strategy-tag ${predCls}">预测 ${forecast.pred.label}</span>
      <span class="ema-qual-reason">${forecast.pred.reason}</span>
    </div>
    ${fail}
  </div>`;
}

function srPx(n) {
  return fmtBand(n);
}

function srBandText(low, high) {
  if (!Number.isFinite(low) && !Number.isFinite(high)) return '--';
  if (!Number.isFinite(low)) return srPx(high);
  if (!Number.isFinite(high)) return srPx(low);
  const span = Math.abs(high - low);
  const ref = Math.max(Math.abs(high), Math.abs(low), 1);
  if (span / ref < 1e-5) return srPx(high);
  return `${srPx(low)}–${srPx(high)}`;
}

function srPlace(n) {
  if (!Number.isFinite(n)) return '';
  const abs = Math.abs(n).toFixed(2) + '%';
  return n >= 0 ? `上方 ${abs}` : `下方 ${abs}`;
}

function srDist(n) {
  if (!Number.isFinite(n)) return '';
  return (n >= 0 ? '↑' : '↓') + Math.abs(n).toFixed(2) + '%';
}

function srPiece(cls, label, px, dist, age, title) {
  const bits = [`<span class="strategy-tag ${cls}">${label}</span>`];
  if (px) bits.push(`<span class="sr-px">${px}</span>`);
  if (dist) bits.push(`<span class="sr-dist">${dist}</span>`);
  if (age) bits.push(`<span class="sr-age">${age}</span>`);
  return `<span class="sr-piece"${title ? ` title="${escAttr(title)}"` : ''}>${bits.join('')}</span>`;
}

function srAgeText(n) {
  return Number.isFinite(n) ? `，这个点在 ${n} 根前` : '';
}

function srPivotLines(sr) {
  if (!sr) return ['K 线还不够确认拐点。'];
  return [
    sr.support == null
      ? '支撑还没确认。'
      : `支撑 ${srPx(sr.support)} · 现价在${srPlace(sr.supportDist)}${srAgeText(sr.supportAge)}`,
    sr.resistance == null
      ? '阻力还没确认。'
      : `阻力 ${srPx(sr.resistance)} · 现价在${srPlace(sr.resistanceDist)}${srAgeText(sr.resistanceAge)}`,
  ];
}

function srStateClass(sr) {
  const supCls = (sr.supportState === 'broke' || sr.supportState === 'broke-burst' || sr.supportState === 'failed')
    ? 'short'
    : sr.supportState === 'hold' ? 'long' : 'watch';
  const resCls = (sr.resistanceState === 'broke' || sr.resistanceState === 'broke-burst' || sr.resistanceState === 'cleared')
    ? 'long'
    : 'watch';
  return { supCls, resCls };
}

function srHeadHtml(tf, sr) {
  if (!sr) {
    return `<div class="sr-tf-h"><span class="ema-tf">${tf}</span><span class="ema-muted">K 线还不够确认拐点</span></div>`;
  }
  const { supCls, resCls } = srStateClass(sr);
  const osc = Number.isFinite(sr.volOsc) ? `${sr.volOsc > 0 ? '+' : ''}${sr.volOsc.toFixed(0)}` : '--';
  const burst = sr.volumeBurst
    ? `<span class="strategy-tag burst">爆量 ${osc}</span>`
    : `<span class="strategy-tag watch">${sr.volumeLabel} ${osc}</span>`;
  const cross = sr.cross === 'golden'
    ? '<span class="strategy-tag long">EMA10/30 金叉</span>'
    : sr.cross === 'death'
      ? '<span class="strategy-tag short">EMA10/30 死叉</span>'
      : `<span class="ema-meta">${sr.trendLabel}</span>`;
  return `<div class="sr-tf-h"><span class="ema-tf">${tf}</span><span class="strategy-tag ${supCls}">${sr.supportLabel}</span><span class="strategy-tag ${resCls}">${sr.resistanceLabel}</span>${burst}${cross}</div>`;
}

function renderSrTf(tf, sr, ch) {
  if (!sr) {
    return `<div class="sr-tf">${srHeadHtml(tf, sr)}${renderSrChannelLine(ch)}</div>`;
  }
  const { supCls, resCls } = srStateClass(sr);
  const [supLine, resLine] = srPivotLines(sr);
  const supAge = Number.isFinite(sr.supportAge) ? `${sr.supportAge}根` : '';
  const resAge = Number.isFinite(sr.resistanceAge) ? `${sr.resistanceAge}根` : '';
  return `<div class="sr-tf">
    ${srHeadHtml(tf, sr)}
    <div class="sr-line"><span class="sr-k">点</span>${srPiece(supCls, '支撑', sr.support == null ? '--' : srPx(sr.support), srDist(sr.supportDist), supAge, supLine)}${srPiece(resCls, '阻力', sr.resistance == null ? '--' : srPx(sr.resistance), srDist(sr.resistanceDist), resAge, resLine)}</div>
    ${renderSrChannelLine(ch)}
  </div>`;
}

function renderSrChannelLine(ch) {
  if (!ch) return '';
  if (!ch.ready || !ch.channels || !ch.channels.length) {
    return '<div class="sr-line"><span class="sr-k">带</span><span class="ema-muted">拐点还没聚成通道</span></div>';
  }
  const bits = [];
  if (ch.inside && ch.insideChannel) {
    const ic = ch.insideChannel;
    const width = ic.high - ic.low;
    const pos = width > 0 ? (ch.close - ic.low) / width : 0.5;
    const place = pos <= 0.45 ? '近下沿' : pos >= 0.55 ? '近上沿' : '通道中部';
    const copy = `价在通道内 ${srBandText(ic.low, ic.high)} · ${place}`;
    bits.push(srPiece('watch', '价在通道内', srBandText(ic.low, ic.high), place, '', copy));
  }
  if (ch.nearestSup) {
    const copy = `支撑带 ${srBandText(ch.nearestSup.low, ch.nearestSup.high)} · 现价在${srPlace(ch.nearestSup.dist)}`;
    bits.push(srPiece('long', '支撑带', srBandText(ch.nearestSup.low, ch.nearestSup.high), srDist(ch.nearestSup.dist), '', copy));
  }
  if (ch.nearestRes) {
    const copy = `阻力带 ${srBandText(ch.nearestRes.low, ch.nearestRes.high)} · 现价在${srPlace(ch.nearestRes.dist)}`;
    bits.push(srPiece('short', '阻力带', srBandText(ch.nearestRes.low, ch.nearestRes.high), srDist(ch.nearestRes.dist), '', copy));
  }
  const recentRes = ch.resBroken || (ch.resBrokenAgo != null && ch.resBrokenAgo <= 2);
  const recentSup = ch.supBroken || (ch.supBrokenAgo != null && ch.supBrokenAgo <= 2);
  if (recentRes) {
    const when = ch.resBroken ? '上一根收盘穿出上沿' : `${ch.resBrokenAgo} 根前收盘穿出上沿`;
    const copy = `${when}，无量确认。`;
    bits.push(srPiece('long', '通道试破阻力', '', ch.resBroken ? '上根' : `${ch.resBrokenAgo}根前`, '', copy));
  }
  if (recentSup) {
    const when = ch.supBroken ? '上一根收盘穿出下沿' : `${ch.supBrokenAgo} 根前收盘穿出下沿`;
    const copy = `${when}，无量确认。`;
    bits.push(srPiece('short', '通道试破支撑', '', ch.supBroken ? '上根' : `${ch.supBrokenAgo}根前`, '', copy));
  }
  return `<div class="sr-line"><span class="sr-k">带</span>${bits.join('')}</div>`;
}

function renderSrCopyChannels(ch) {
  if (!ch) return '';
  if (!ch.ready || !ch.channels || !ch.channels.length) {
    return '<p class="sr-ch">拐点还没聚成通道。</p>';
  }
  const bits = [];
  if (ch.inside && ch.insideChannel) {
    const ic = ch.insideChannel;
    const width = ic.high - ic.low;
    const pos = width > 0 ? (ch.close - ic.low) / width : 0.5;
    const place = pos <= 0.45 ? '近下沿' : pos >= 0.55 ? '近上沿' : '通道中部';
    bits.push(`<p class="sr-ch"><span class="strategy-tag watch">价在通道内</span> ${srBandText(ic.low, ic.high)} · ${place}</p>`);
  }
  if (ch.nearestSup) {
    bits.push(`<p class="sr-ch"><span class="strategy-tag long">支撑带</span> ${srBandText(ch.nearestSup.low, ch.nearestSup.high)} · 现价在${srPlace(ch.nearestSup.dist)}</p>`);
  }
  if (ch.nearestRes) {
    bits.push(`<p class="sr-ch"><span class="strategy-tag short">阻力带</span> ${srBandText(ch.nearestRes.low, ch.nearestRes.high)} · 现价在${srPlace(ch.nearestRes.dist)}</p>`);
  }
  const recentRes = ch.resBroken || (ch.resBrokenAgo != null && ch.resBrokenAgo <= 2);
  const recentSup = ch.supBroken || (ch.supBrokenAgo != null && ch.supBrokenAgo <= 2);
  if (recentRes) {
    const when = ch.resBroken ? '上一根收盘穿出上沿' : `${ch.resBrokenAgo} 根前收盘穿出上沿`;
    bits.push(`<p class="sr-ch"><span class="strategy-tag long">通道试破阻力</span> ${when}，无量确认。</p>`);
  }
  if (recentSup) {
    const when = ch.supBroken ? '上一根收盘穿出下沿' : `${ch.supBrokenAgo} 根前收盘穿出下沿`;
    bits.push(`<p class="sr-ch"><span class="strategy-tag short">通道试破支撑</span> ${when}，无量确认。</p>`);
  }
  return bits.join('');
}

function renderSrCopyTf(tf, sr, ch) {
  const lines = srPivotLines(sr).map((line) => `<p>${line}</p>`).join('');
  return `<div class="sr-copy-tf">${srHeadHtml(tf, sr)}${lines}${renderSrCopyChannels(ch)}</div>`;
}

const expandedSrCopy = new Set();
const SR_NOTE = '1 小时、4 小时各看最近一个已确认拐点，并叠拐点通道。爆量要量能振荡超过 20。通道试破只看收盘。只显示，不开单。';

function renderSrPanel(data, coin) {
  const h1 = data && data['1h'] && data['1h'][coin];
  const h4 = data && data['4h'] && data['4h'][coin];
  const open = expandedSrCopy.has(coin);
  return `<div class="sr-box" aria-label="1小时和4小时结构位">
    <div class="sr-head"><span class="ema-chip-label">结构位</span><span class="sr-note">拐点 + 通道 · 爆量&gt;20 · 只显示</span></div>
    ${renderSrTf('1h', h1 && h1.sr, h1 && h1.srChannels)}
    ${renderSrTf('4h', h4 && h4.sr, h4 && h4.srChannels)}
    <details class="sr-fold"${open ? ' open' : ''} data-sr-fold="${escAttr(coin)}">
      <summary>原文</summary>
      <div class="sr-fold-body">
        <p class="sr-note">${SR_NOTE}</p>
        ${renderSrCopyTf('1h', h1 && h1.sr, h1 && h1.srChannels)}
        ${renderSrCopyTf('4h', h4 && h4.sr, h4 && h4.srChannels)}
      </div>
    </details>
  </div>`;
}

function renderOneEmaCard(data, coin, kind = 'fixed', meta = null) {
  const r1m = data && data['1m'] && data['1m'][coin];
  const r5m = data && data['5m'] && data['5m'][coin];
  const r15 = data && data['15m'] && data['15m'][coin];
  const r1h = data && data['1h'] && data['1h'][coin];
  const px = (r15 && r15.priceText) || (r1h && r1h.priceText) || (r1m && r1m.priceText) || '';
  const d15 = combinedDir(r15);
  const d1h = combinedDir(r1h);
  const accent = d15 === d1h && d15 !== 'watch' ? d15 : (d1h !== 'watch' ? d1h : d15);
  const spark = sparklineSvg((r1h && r1h.spark) || (r15 && r15.spark), accent === 'short' ? 'down' : 'up');
  const safeCoin = escAttr(coin);
  let titleExtra = '';
  let cardClass = `ema-coin-card accent-${accent}`;
  if (kind === 'temp') {
    cardClass += ' is-temp';
    titleExtra = `<span class="ema-temp-badge">临时</span>
      <span class="ema-temp-ttl">${formatTempTtl(meta && meta.addedAt)}</span>
      <button type="button" class="ema-pin-btn" data-temp-promote="${safeCoin}" title="转为本机常驻">转常驻</button>
      <button type="button" class="ema-temp-remove" data-temp-remove="${safeCoin}" title="移除临时币对" aria-label="移除 ${safeCoin}">×</button>`;
  } else if (kind === 'pinned') {
    cardClass += ' is-pinned';
    titleExtra = `<span class="ema-pinned-badge">本机</span>
      <button type="button" class="ema-unpin-btn" data-pinned-remove="${safeCoin}" title="取消本机常驻">取消常驻</button>`;
  }
  return `<article class="${cardClass}">
    <div class="ema-coin-head">
      <div class="ema-coin-id">
        <div class="ema-coin-title-row">
          <h3>${coin}</h3>
          ${titleExtra}
        </div>
        <div class="ema-coin-price-row">
          ${px ? `<div class="ema-coin-price">${px}</div>` : ''}
          ${spark}
        </div>
      </div>
      <div class="ema-summary">
        <div class="ema-summary-item"><span class="ema-tf">1m</span>${combinedHtml(r1m)}</div>
        <div class="ema-summary-item"><span class="ema-tf">5m</span>${combinedHtml(r5m)}</div>
        <div class="ema-summary-item"><span class="ema-tf">15m</span>${combinedHtml(r15)}</div>
        <div class="ema-summary-item"><span class="ema-tf">1h</span>${combinedHtml(r1h)}</div>
      </div>
    </div>
    ${macdKdjBgHtml(data, coin)}
    ${renderSrPanel(data, coin)}
    ${renderQualPanel(data, coin)}
    ${pb80StripHtml(getStrategySymbolMap()[coin])}
    <div class="ema-tf-stack">
      <div class="ema-tf-cols ema-ltf-cols">
        ${renderLtfCol('1m', r1m)}
        ${renderLtfCol('5m', r5m)}
      </div>
      <div class="ema-tf-cols">
        ${renderEmaTfCol('15m', r15)}
        ${renderEmaTfCol('1h', r1h)}
      </div>
    </div>
  </article>`;
}

// 「单币详情」当前看哪个币；ALL = 全部并排
let coinView = 'BTC';
const inCoinView = (coin) => coinView === 'ALL' || coin === coinView;

function renderCoinPicker() {
  const box = document.getElementById('coinPicker');
  if (!box) return;
  const coins = Object.keys(getStrategySymbolMap());
  if (coinView !== 'ALL' && !coins.includes(coinView)) coinView = coins[0];
  const html = [...coins, 'ALL'].map((c) => `<a href="#coin/${escAttr(c)}"${c === coinView ? ' aria-current="true"' : ''}>${c === 'ALL' ? '全部' : escText(c)}</a>`).join('');
  if (box.dataset.html === html) return;
  box.dataset.html = html;
  box.innerHTML = html;
}

function renderCoinPage() {
  renderCoinPicker();
  document.body.dataset.coinView = coinView === 'ALL' ? 'all' : 'one';
  if (lastEmaBoard) renderEmaCards(lastEmaBoard);
  renderScalpBoard();
  renderShortSignalCards();
}

function renderEmaCards(data) {
  const box = document.getElementById('emaCards');
  if (!box || currentPage() !== 'coin') return;
  renderCoinPicker();
  const fixed = Object.keys(STRATEGY_SYMBOLS).filter(inCoinView);
  const pinned = listPinnedPairs().filter((p) => inCoinView(p.coin));
  const temps = listTempPairs().filter((p) => inCoinView(p.coin));
  const fixedHtml = fixed.map((coin) => renderOneEmaCard(data, coin, 'fixed')).join('');
  const pinnedHtml = pinned.map((p) => renderOneEmaCard(data, p.coin, 'pinned', p)).join('');
  const tempHtml = temps.map((p) => renderOneEmaCard(data, p.coin, 'temp', p)).join('');
  const pinnedSection = pinned.length
    ? `<div class="ema-section-head ema-section-pinned">本机常驻 <span class="ema-section-note">无过期 · 仅本机 · 可取消</span></div>
       <div class="ema-cards ema-cards-pinned">${pinnedHtml}</div>`
    : '';
  const tempSection = temps.length
    ? `<div class="ema-section-head">临时关注 <span class="ema-section-note">虚线卡片 · 24h 后自动移除 · 可转常驻</span></div>
       <div class="ema-cards ema-cards-temp">${tempHtml}</div>`
    : '';
  box.innerHTML = `${fixedHtml ? `<div class="ema-cards">${fixedHtml}</div>` : ''}${pinnedSection}${tempSection}`;
}

let paintBoardTimer = null;
let paintNotifyAfter = false;
let lastUsdtDView = null;

function paintEmaBoard(data, opts = {}) {
  if (data) enrichBoardMacdKdj(data);
  lastEmaBoard = data;
  if (opts.notify) paintNotifyAfter = true;

  const flush = () => {
    paintBoardTimer = null;
    const board = lastEmaBoard;
    renderEmaCards(board);
    renderShortSignalCards();
    updateOverview({ board, symbols: getStrategySymbolMap() });
    // 策略板刷新时不要用空 usdtD 把上方分析刷掉
    const usdt = board && board.usdtD && (board.usdtD['1h'] || board.usdtD['15m'])
      ? board.usdtD
      : lastUsdtDView;
    if (usdt) renderUsdtDBox(usdt);
    if (opts.immediateNotify || paintNotifyAfter) {
      processEmaNotifications(board);
      paintNotifyAfter = false;
    }
  };

  if (opts.immediate) {
    if (paintBoardTimer) {
      clearTimeout(paintBoardTimer);
      paintBoardTimer = null;
    }
    flush();
    return;
  }
  if (paintBoardTimer) return;
  paintBoardTimer = setTimeout(flush, 400);
}

function renderUsdtDBox(usdtD) {
  const el = document.getElementById('usdtDBox');
  if (!el) return;
  if (!usdtD || (!usdtD['1h'] && !usdtD['15m'])) {
    el.innerHTML = `<h3>USDT.D（稳定币市值占比）短线分析</h3>
      <div class="usdt-d-note">暂无可用序列。正在用币安 BTC/ETH + Llama USDT 流通重建；可点刷新重试。USDT.D 与 BTC/ETH 多为反向。</div>`;
    return;
  }
  lastUsdtDView = usdtD;
  updateOverview({ usdtD });
  const meta = usdtD.meta || {};
  const cards = ['1h', '15m'].map((tf) => {
    const row = usdtD[tf];
    if (!row || !row.lastSignal) {
      return `<div class="usdt-d-card">
        <div class="usdt-d-tf">${tf}</div>
        <div class="usdt-d-empty">本周期暂无有效序列（对齐后仍 &lt; 80 根或指标未就绪）</div>
      </div>`;
    }
    const ls = row.lastSignal;
    const comb = row.combined;
    const at = row.alpha;
    const spark = sparklineSvg(row.spark, ls && ls.dir === 'up' ? 'down' : 'up');
    return `<div class="usdt-d-card">
      <div class="usdt-d-card-h">
        <span class="usdt-d-tf">${tf}</span>
        ${spark}
        <span class="usdt-d-px">${row.priceText || '--'}</span>
      </div>
      <div class="usdt-d-line">${row.trendLabel || '--'} · ${ls ? ls.label + ' ' + (ls.timeAgoText || '') : '尚无穿越'}</div>
      <div class="usdt-d-line">过滤 ${emaFilterText(row)}</div>
      <div class="usdt-d-line">AT ${alphaHtml(at)} · 合成 ${combinedHtml(row)}</div>
      <div class="usdt-d-line bias">${row.cryptoBiasLabel || '偏多/偏空待定（看穿越方向）'}</div>
      ${comb && comb.reason ? `<div class="usdt-d-hint">${comb.reason}</div>` : ''}
      ${at && at.lastEventLabel ? `<div class="usdt-d-hint">AT事件：${at.lastEventLabel}</div>` : ''}
    </div>`;
  }).join('');
  el.innerHTML = `
    <h3>USDT.D（稳定币市值占比）短线分析</h3>
    <div class="usdt-d-grid">${cards}</div>
    <div class="usdt-d-note">
      币安无 USDT.D 合约：用 USDT 流通市值 / (BTC+ETH+USDT) 代理${Number.isFinite(meta.scaleTo) ? `，并校准到全球占比约 ${Number(meta.scaleTo).toFixed(2)}%` : ''}。
      <strong>读法：</strong>USDT.D 上穿 EMA56 ≈ 资金进稳定币，对 BTC/ETH 偏空；下穿相反。
      ${meta.source ? `数据源：${meta.source}` : ''}
      ${meta.bars1h != null ? `· 1h ${meta.bars1h} 根` : ''}
      ${meta.bars15 != null ? `· 15m ${meta.bars15} 根` : ''}
      ${usdtD.error ? `· 备注：${usdtD.error}` : ''}
    </div>
  `;
}

function emaBoardFilled(data) {
  if (!data) return 0;
  let n = 0;
  for (const tf of ['15m', '1h']) {
    for (const row of Object.values(data[tf] || {})) {
      if (row && row.lastSignal) n += 1;
    }
  }
  return n;
}

function setEmaNote(data) {
  const note = document.getElementById('emaBoardNote');
  if (!note) return;
  const filled = emaBoardFilled(data);
  const src = data && data.cached && data.source === 'browser'
    ? '本地缓存 · 后台刷新币安'
    : data && data.source === 'browser' ? '浏览器直连币安'
    : data && data.source === 'live' ? 'Worker 拉取'
    : data && data.source === 'snapshot' ? '扫描快照'
    : '无K线';
  const when = data && data.fetchedAt ? fmtTime(data.fetchedAt) : '';
  const err = Array.isArray(data && data.errors) && data.errors.length
    ? data.errors.slice(0, 3).join('；')
    : '';
  note.textContent = filled
    ? `${src} ${when}`
    : `K线拉取失败${err ? '：' + err : '。Worker 访问币安被拦时，等 GitHub Actions 扫描写入后再刷新。'}`;
}

function usdtDReady(data) {
  if (!data) return false;
  const a = data['1h'];
  const b = data['15m'];
  // 需要至少一周期有完整 enrich（含 alpha），避免旧缓存只有裸 EMA
  return [a, b].some((row) => row && row.lastSignal && row.alpha && row.combined);
}

async function loadUsdtD(board, force) {
  if (!force) {
    const hit = lsGet(LS_USDTD, USDTD_TTL_MS);
    if (usdtDReady(hit)) {
      board.usdtD = hit;
      renderUsdtDBox(hit);
      return;
    }
  }

  // 1) 浏览器币安代理（主路径，稳定）
  try {
    const data = await fetchUsdtDInBrowser();
    if (usdtDReady(data) || (data && (data['1h'] || data['15m']))) {
      board.usdtD = data;
      if (usdtDReady(data)) lsSet(LS_USDTD, data);
      renderUsdtDBox(data);
      if (usdtDReady(data)) return;
    }
  } catch (e) {
    console.warn('USDT.D browser path failed', e.message || e);
  }

  // 2) Worker 兜底
  try {
    const snap = await fetchJSON('/api/ema-strategy');
    if (snap && snap.usdtD && (snap.usdtD['1h'] || snap.usdtD['15m'])) {
      const data = {
        ...snap.usdtD,
        meta: { ...(snap.usdtD.meta || {}), source: snap.source ? `Worker(${snap.source})` : 'Worker' },
      };
      board.usdtD = data;
      if (usdtDReady(data)) lsSet(LS_USDTD, data);
      renderUsdtDBox(data);
      return;
    }
  } catch (e) {
    console.warn('USDT.D worker fallback miss', e.message || e);
  }

  board.errors.push('USDT.D: 浏览器与 Worker 均未拿到有效序列');
  if (!board.usdtD || (!board.usdtD['1h'] && !board.usdtD['15m'])) renderUsdtDBox(null);
}

async function loadEmaStrategy(force = false) {
  const note = document.getElementById('emaBoardNote');
  const board = emptyBoard();
  const symbols = getStrategySymbolMap();
  // USDT.D 独立在策略看板上方，尽早并行加载
  const usdtPromise = loadUsdtD(board, force);
  const cachedHits = hydrateBoardFromCache(board);
  if (cachedHits) {
    paintEmaBoard(board, { immediate: true, notify: true });
    setEmaNote(board);
  }

  try {
    const execJobs = EXEC_INTERVALS.flatMap((interval) =>
      Object.entries(symbols).map(async ([coin, symbol]) => {
        try {
          const klines = await getKlinesCached(symbol, interval, force, execKlineLimit(interval));
          const row = rowFromKlines(klines, coin, interval);
          board[interval][coin] = row;
          if (!row) board.errors.push(coin + ' ' + interval + ': 指标不足');
          board.cached = false;
          board.fetchedAt = Date.now();
          paintEmaBoard(board); // 节流中间态，不每次推通知
        } catch (e) {
          if (!board[interval][coin]) {
            board[interval][coin] = null;
            board.errors.push(coin + ' ' + interval + ': ' + (e.message || e));
          }
        }
      }),
    );
    const htfJobs = HTF_INTERVALS.flatMap((interval) =>
      Object.entries(symbols).map(async ([coin, symbol]) => {
        try {
          // 4h/1d 用不那么长的序列即可
          const klines = await getKlinesCached(symbol, interval, force, htfKlineLimit(interval));
          const mk = htfFromKlines(klines, coin, interval);
          board[interval][coin] = mk;
          if (!mk) board.errors.push(coin + ' ' + interval + ': MACD+KDJ 不足');
          if (interval === '4h') {
            const adx = (mk && mk.adx) || evaluateAdx(klines, { interval: '4h' });
            if (adx) board.adx4h[coin] = adx;
          }
          board.cached = false;
          board.fetchedAt = Date.now();
          paintEmaBoard(board);
        } catch (e) {
          if (!board[interval][coin]) {
            board[interval][coin] = null;
            board.errors.push(coin + ' ' + interval + ': ' + (e.message || e));
          }
        }
      }),
    );
    const execDone = Promise.all(execJobs);
    const htfDone = Promise.all(htfJobs);
    await execDone;
    paintEmaBoard(board, { immediate: true });

    const ltfJobs = LTF_INTERVALS.flatMap((interval) =>
      Object.entries(symbols).map(async ([coin, symbol]) => {
        try {
          const klines = await getKlinesCached(symbol, interval, force, 160);
          const row = ltfFromKlines(klines, coin, interval);
          board[interval][coin] = row;
          if (!row) board.errors.push(coin + ' ' + interval + ': 指标不足');
          board.cached = false;
          board.fetchedAt = Date.now();
          paintEmaBoard(board);
        } catch (e) {
          if (!board[interval][coin]) {
            board[interval][coin] = null;
            board.errors.push(coin + ' ' + interval + ': ' + (e.message || e));
          }
        }
      }),
    );
    await Promise.all([htfDone, Promise.all(ltfJobs)]);
    paintEmaBoard(board, { immediate: true, notify: true });

    if (!boardHasClientRows(board)) {
      try {
        const fallback = await fetchJSON('/api/ema-strategy');
        const merged = mergeTempRowsIntoBoard(fallback, board);
        paintEmaBoard(merged, { immediate: true, notify: true });
        setEmaNote(merged);
      } catch (e) {
        console.warn('browser klines fallback to worker', e.message);
        setEmaNote(board);
      }
    } else {
      setEmaNote(board);
    }
  } catch (e) {
    console.warn('EMA strategy fetch failed:', e.message);
    const box = document.getElementById('emaCards');
    if (box && !cachedHits) box.innerHTML = '<div class="empty">EMA 策略接口失败，稍后重试</div>';
    if (note) note.textContent = e.message || 'fetch failed';
  }

  await usdtPromise;
}

// ============================================================
//  超短线方向单（价 + OI + 资金费 + 1m CVD/针）
// ============================================================

const LS_SCALP_META = 'cd:sc:';
const SCALP_META_MS = 70 * 1000;
const SCALP_DEPTH_MS = 12 * 1000;
let lastScalpViews = {};
const expandedScalpCoins = new Set();
const scalpDepthMem = new Map();

function scalpBias15(coin) {
  const row = lastEmaBoard && lastEmaBoard['15m'] && lastEmaBoard['15m'][coin];
  return combinedDir(row);
}

function fmtNotional(n) {
  const v = Number(n);
  if (!Number.isFinite(v) || v <= 0) return '--';
  if (v >= 1e6) return '$' + (v / 1e6).toFixed(2) + 'M';
  if (v >= 1e3) return '$' + (v / 1e3).toFixed(0) + 'K';
  return '$' + v.toFixed(0);
}

function fmtFundingRate(rate) {
  const n = Number(rate);
  if (!Number.isFinite(n)) return '--';
  return (n * 100).toFixed(4) + '%';
}

function fundingCountdown(ts) {
  const t = Number(ts);
  if (!Number.isFinite(t) || t <= 0) return '';
  const ms = t - Date.now();
  if (ms <= 0) return '即将结算';
  const m = Math.round(ms / 60000);
  if (m >= 60) return Math.floor(m / 60) + 'h' + (m % 60) + 'm';
  return m + 'm';
}

function signedPct(n, digits = 2) {
  if (!Number.isFinite(n)) return '--';
  const sign = n > 0 ? '+' : '';
  return sign + n.toFixed(digits) + '%';
}

async function fetchFapiJson(path) {
  const url = 'https://fapi.binance.com' + path;
  return withKlineNetSlot(async () => {
    const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (res.status === 429 || res.status === 418) {
      noteKlineRateLimit();
      throw new Error('fapi 429');
    }
    if (!res.ok) throw new Error('fapi ' + res.status);
    return res.json();
  });
}

async function fetchScalpKlines(symbol, force = false) {
  return getKlinesCached(symbol, '1m', force, 160);
}

async function fetchScalpMeta(symbol, force = false) {
  const key = LS_SCALP_META + symbol;
  if (!force) {
    const hit = lsGet(key, SCALP_META_MS);
    if (hit) return hit;
  }
  const [prem, oiHist] = await Promise.all([
    fetchFapiJson(`/fapi/v1/premiumIndex?symbol=${symbol}`),
    fetchFapiJson(`/futures/data/openInterestHist?symbol=${symbol}&period=5m&limit=24`),
  ]);
  const lastOi = Array.isArray(oiHist) && oiHist.length
    ? Number(oiHist[oiHist.length - 1].sumOpenInterest)
    : null;
  const meta = {
    fundingRate: Number(prem && prem.lastFundingRate),
    nextFundingTime: Number(prem && prem.nextFundingTime),
    markPrice: Number(prem && prem.markPrice),
    oiHist: Array.isArray(oiHist) ? oiHist : [],
    oiNow: lastOi,
  };
  lsSet(key, meta);
  return meta;
}

async function fetchScalpDepth(symbol, force = false) {
  const now = Date.now();
  const mem = scalpDepthMem.get(symbol);
  if (!force && mem && now - mem.ts < SCALP_DEPTH_MS) return mem.data;
  const data = await fetchFapiJson(`/fapi/v1/depth?symbol=${symbol}&limit=10`);
  scalpDepthMem.set(symbol, { ts: now, data });
  return data;
}

function renderScalpAdvice(view) {
  const a = view.advice || {};
  const rows = a.canOpen
    ? `<div class="scalp-advice-rows">
        <div><span>入场</span>限价 ${fmtPrice(a.entry)}</div>
        <div><span>止损</span>${fmtPrice(a.stop)}${Number.isFinite(a.stopPct) ? ` · ${a.stopPct.toFixed(2)}%` : ''}</div>
        <div><span>止盈</span>1:1 ${fmtPrice(a.tp1)} · 1:1.5 ${fmtPrice(a.tp15)}</div>
      </div>
      <div class="ema-muted">${a.leverage || ''} · ${a.risk || ''} · ${a.order || ''} · ${a.hold || ''}</div>`
    : `<div class="scalp-advice-wait">${a.waitFor || a.why || '先不开。'}</div>
      <div class="ema-muted">${a.order || '现在不挂单'}</div>`;
  return `<div class="scalp-advice">
    <div class="scalp-advice-kicker">开单建议</div>
    <div class="scalp-advice-title"><span class="strategy-tag ${a.cls || 'watch'}">${a.title || '观望，不开'}</span>${a.style ? `<span class="ema-muted">${a.style}</span>` : ''}</div>
    ${rows}
    ${a.canOpen && a.why ? `<div class="ema-hint">${a.why}</div>` : ''}
  </div>`;
}

function renderScalpCard(view) {
  const coin = view.coin;
  const open = expandedScalpCoins.has(coin);
  const q = view.quad || {};
  const act = view.action || {};
  const play = act.play || {};
  const depth = view.depth || {};
  const advice = view.advice || {};
  const biasCls = view.bias15 === 'long' ? 'long' : view.bias15 === 'short' ? 'short' : 'watch';
  const biasLab = view.bias15 === 'long' ? '15m 偏多' : view.bias15 === 'short' ? '15m 偏空' : '15m 走平';
  const spark = sparklineSvg(view.cvdSpark, advice.cls === 'short' ? 'down' : 'up');
  const fundAnn = Number.isFinite(view.fundingAnn) ? view.fundingAnn.toFixed(0) + '%' : '--';
  const spread = Number.isFinite(depth.spreadBps) ? depth.spreadBps.toFixed(2) + 'bp' : '--';
  const accent = advice.cls || act.cls || 'watch';
  const detail = open ? `
    <div class="scalp-detail">
      <div class="ema-hint">${q.hint || ''}</div>
      <div class="ema-hint">${act.hint || play.reason || ''}</div>
      <div class="scalp-cvd"><span class="ema-muted">CVD</span>${spark}</div>
      <div class="ema-muted">点差 ${spread} · 买5 ${fmtNotional(depth.bidNotional)} / 卖5 ${fmtNotional(depth.askNotional)} · 下期资金费 ${fundingCountdown(view.nextFundingTime)}</div>
      <div class="ema-muted">清算带为 1m 长针近似，不是热力图。须条件单；看板不下单。</div>
    </div>` : '';
  return `<article class="scalp-card accent-${accent}${open ? ' is-open' : ''}${advice.canOpen ? ' has-entry' : ''}" data-scalp-coin="${escAttr(coin)}">
    <button type="button" class="scalp-toggle" data-scalp-expand="${escAttr(coin)}" aria-expanded="${open ? 'true' : 'false'}">
      <div class="scalp-head">
        <div>
          <div class="scalp-coin">${coin}</div>
          <div class="scalp-px">${fmtPrice(view.price)}</div>
        </div>
        <div class="scalp-tags">
          <span class="strategy-tag ${biasCls}">${biasLab}</span>
          <span class="strategy-tag ${q.cls || 'watch'}">${q.tag || '--'}</span>
        </div>
      </div>
      <div class="scalp-metrics">
        <span>价 ${signedPct(view.pricePct)}</span>
        <span>OI ${signedPct(view.oiPct)}</span>
        <span>费率 ${fmtFundingRate(view.fundingRate)} <span class="ema-muted">年化 ${fundAnn}</span></span>
      </div>
      ${renderScalpAdvice(view)}
      <div class="scalp-action">
        <span class="strategy-tag ${act.cls || 'watch'}">${act.label || '观望'}</span>
        <span class="sig-strat-caret">${open ? '收起结构' : '怎么看'}</span>
      </div>
    </button>
    ${detail}
  </article>`;
}

function renderScalpBoard() {
  updateOverview({ scalp: lastScalpViews });
  const box = document.getElementById('scalpCards');
  if (!box || currentPage() !== 'coin') return;
  const coins = Object.keys(SCALP_SYMBOLS).filter(inCoinView);
  if (!coins.length) {
    box.innerHTML = `<div class="empty">超短线方向单只看 ${Object.keys(SCALP_SYMBOLS).join('、')}，不含 ${escText(coinView)}。</div>`;
    return;
  }
  const views = coins.map((c) => lastScalpViews[c]).filter(Boolean);
  if (!views.length) {
    box.innerHTML = '<div class="empty">正在拉 1m / OI / 资金费...</div>';
    return;
  }
  box.innerHTML = views.map(renderScalpCard).join('');
}

function setScalpNote(text) {
  const el = document.getElementById('scalpBoardNote');
  if (el) el.textContent = text || '';
}

async function loadOneScalp(coin, symbol, force, wantMeta) {
  const klines1m = await fetchScalpKlines(symbol, force);
  let meta = lsGet(LS_SCALP_META + symbol, SCALP_META_MS);
  if (wantMeta || !meta) {
    try { meta = await fetchScalpMeta(symbol, force); }
    catch (e) { if (!meta) throw e; }
  }
  let depth = null;
  try { depth = await fetchScalpDepth(symbol, force); }
  catch { depth = null; }
  return evaluateScalp({
    coin,
    symbol,
    klines1m,
    oiHist: meta && meta.oiHist,
    oiNow: meta && meta.oiNow,
    fundingRate: meta && meta.fundingRate,
    nextFundingTime: meta && meta.nextFundingTime,
    bias15: scalpBias15(coin),
    depth,
  });
}

async function loadScalpBoard(force = false, withMeta = false) {
  const note = [];
  const coins = Object.entries(SCALP_SYMBOLS);
  await mapPoolClient(coins, 3, async ([coin, symbol]) => {
    try {
      const view = await loadOneScalp(coin, symbol, force, withMeta);
      lastScalpViews[coin] = view;
      renderScalpBoard();
    } catch (e) {
      note.push(coin + ': ' + (e.message || e));
    }
  });
  const n = Object.keys(lastScalpViews).length;
  setScalpNote(n
    ? `浏览器直连币安合约 · ${n}/6 · 1m 约 20s 刷新 · OI/费率约 70s${note.length ? ' · ' + note.join('；') : ''}`
    : (note.join('；') || '合约 OI/费率接口不可用（访问受限时超短线栏会空）'));
}

document.getElementById('scalpCards')?.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-scalp-expand]');
  if (!btn) return;
  const coin = btn.dataset.scalpExpand;
  if (expandedScalpCoins.has(coin)) expandedScalpCoins.delete(coin);
  else expandedScalpCoins.add(coin);
  renderScalpBoard();
});

async function fetchOverview() {
  try {
    const ov = await fetchJSON('/api/overview');
    const usdt = ov.usdtDominance;
    updateOverview({ market: ov });
    const delta = ov.usdtDelta;
    const pct = (v) => (Number.isFinite(Number(v)) ? Number(v).toFixed(2) + '%' : '--');
    const deltaText = Number.isFinite(delta)
      ? `<span class="coin-change ${delta >= 0 ? 'up' : 'down'}">${delta >= 0 ? '+' : ''}${delta.toFixed(2)}</span>`
      : '';
    const hint = ov.inverse?.text || 'USDT.D 与 BTC/ETH 多为反向';
    document.getElementById('marketStats').innerHTML = `
      <span class="stat">总市值 ${fmtMcap(ov.totalMcap)}</span>
      <span class="stat">BTC.D ${pct(ov.btcDominance)}</span>
      <span class="stat">ETH.D ${pct(ov.ethDominance)}</span>
      <span class="stat stat-usdt">USDT.D ${pct(usdt)} ${deltaText}</span>
      <span class="stat stat-hint">${hint}</span>
    `;
  } catch (e) {
    console.warn('Overview fetch failed:', e.message);
  }
}

async function fetchValuescan(type) {
  try {
    const data = await fetchJSON(`/api/valuescan/${type}`);
    if (data.code !== 200 || !data.data) return [];
    return data.data.list || [];
  } catch (e) {
    console.warn(`ValueScan ${type} fetch failed:`, e.message);
    return null;
  }
}

/** ValueScan 的 gains 是入榜以来的「最高」涨幅，不是现在的涨幅，两个分开写 */
function vsSinceText(from, price, maxGain) {
  const a = Number(from);
  const b = Number(price);
  if (!(a > 0) || !(b > 0)) return '';
  const max = Number(maxGain);
  return `自 ${fmtPrice(a)} 现 ${fmtPct((b / a - 1) * 100)}${max > 0 ? `（最高 ${fmtPct(max)}）` : ''}`;
}

function vsAgeText(ts) {
  const h = (Date.now() - Number(ts)) / 3600000;
  if (!Number(ts) || !Number.isFinite(h)) return '';
  if (h < 1) return '1 小时内更新';
  return h < 48 ? `${Math.floor(h)} 小时前更新` : `${Math.floor(h / 24)} 天前更新`;
}

function renderLongShortItem(item, isLong) {
  const ranking = item.percentChangeRanking || {};
  const ch24 = ranking.percentChange24h && Number(ranking.percentChange24h.change);
  const ch7d = ranking.percentChange7d && Number(ranking.percentChange7d.change);
  const ch1h = ranking.percentChange1h && Number(ranking.percentChange1h.change);

  const badges = [];
  if (item.score !== undefined && item.score !== '') {
    badges.push(`<span class="badge badge-score">评分 ${item.score}</span>`);
  }
  if (item.fomo) badges.push(`<span class="badge badge-fomo">FOMO</span>`);
  if (item.observe) badges.push(`<span class="badge badge-observe">观察</span>`);
  if (item.bullishRatio !== undefined && item.bullishRatio !== null) {
    const bull = (Number(item.bullishRatio) * 100).toFixed(0);
    const bear = (Number(item.bearishRatio || 0) * 100).toFixed(0);
    if (Number(item.bullishRatio) > 0) {
      badges.push(`<span class="badge badge-bull">看涨 ${bull}%</span>`);
    }
    if (Number(item.bearishRatio || 0) > 0) {
      badges.push(`<span class="badge badge-bear">看跌 ${bear}%</span>`);
    }
  }

  const changeClass = ch24 >= 0 ? 'up' : 'down';
  const changeText = fmtPct(ch24);

  const subInfo = [];
  if (item.marketCapRanking) subInfo.push(`市值排名 #${item.marketCapRanking}`);
  if (ch1h !== undefined && Number.isFinite(ch1h)) subInfo.push(`1h ${fmtPct(ch1h)}`);
  if (ch7d !== undefined && Number.isFinite(ch7d)) subInfo.push(`7d ${fmtPct(ch7d)}`);
  const since = vsSinceText(item.oldPrice, item.price, isLong ? item.gains : 0);
  if (since) subInfo.push(since);
  if (item.decline) subInfo.push(`最大回撤 ${Number(item.decline).toFixed(2)}%`);
  const age = vsAgeText(item.latestMessage?.updateTime);
  if (age) subInfo.push(age);

  const latestMsg = item.latestMessage;
  if (latestMsg && latestMsg.predictType) {
    const predictions = { 16: '趋势看涨', 17: '趋势看跌', 1: '短线看涨', 2: '短线看跌' };
    const pred = predictions[latestMsg.predictType];
    if (pred) subInfo.push(pred);
  }

  const href = `https://www.valuescan.io/token?keyword=${item.keyword}`;

  return `
    <a href="${href}" target="_blank" class="token-item">
      <img class="token-icon" src="${item.icon || ''}" alt="" onerror="this.style.display='none'">
      <div class="token-info">
        <div class="token-symbol">${item.symbol || '?'}</div>
        <div class="token-price">${fmtPrice(item.price)} ${subInfo.length ? '· ' + subInfo.join(' · ') : ''}</div>
      </div>
      <div class="token-meta">
        <div class="token-change ${changeClass}">${changeText}</div>
        <div class="token-badges">${badges.join('')}</div>
      </div>
    </a>`;
}

function renderAlertItem(item) {
  const ch24 = Number(item.percentChange24h);
  const badges = [];
  if (item.alpha) badges.push(`<span class="badge badge-alpha">Alpha</span>`);
  if (item.fomo) badges.push(`<span class="badge badge-fomo">FOMO</span>`);
  if (item.fomoEscalation) badges.push(`<span class="badge badge-fomo">FOMO升级</span>`);
  if (item.observe) badges.push(`<span class="badge badge-observe">观察</span>`);
  if (item.bullishRatio !== undefined && item.bullishRatio !== null) {
    const bull = (Number(item.bullishRatio) * 100).toFixed(0);
    badges.push(`<span class="badge badge-bull">看涨 ${bull}%</span>`);
  }

  const changeClass = ch24 >= 0 ? 'up' : 'down';

  const subInfo = [];
  if (item.number24h !== undefined && item.number24h !== null) {
    subInfo.push(`24h异动 ${item.number24h}次`);
  }
  if (item.numberNot24h !== undefined && item.numberNot24h !== null) {
    subInfo.push(`非24h ${item.numberNot24h}次`);
  }
  subInfo.push(`市值 ${fmtUsd(item.marketCap)}`);

  const latest = item.latestMessage;
  if (latest && latest.extField) {
    const ext = latest.extField;
    if (ext.fiveTradeAmountChange) {
      subInfo.push(`5min额变 ${fmtUsd(ext.fiveTradeAmountChange)}`);
    }
    if (ext.tradeAmount24H) {
      subInfo.push(`24h额 ${fmtUsd(ext.tradeAmount24H)}`);
    }
  }

  const gainsText = vsSinceText(item.beginPrice, item.price, item.gains);
  const age = vsAgeText(item.updateTime);
  if (age) subInfo.push(age);

  const href = `https://www.valuescan.io/token?keyword=${item.keyword}`;

  return `
    <a href="${href}" target="_blank" class="token-item">
      <img class="token-icon" src="${item.icon || ''}" alt="" onerror="this.style.display='none'">
      <div class="token-info">
        <div class="token-symbol">${item.symbol || '?'}</div>
        <div class="token-price">${fmtPrice(item.price)} ${gainsText ? '· ' + gainsText : ''}</div>
        <div class="token-price" style="margin-top:2px;">${subInfo.join(' · ')}</div>
      </div>
      <div class="token-meta">
        <div class="token-change ${changeClass}">${fmtPct(ch24)}</div>
        <div class="token-badges">${badges.join('')}</div>
      </div>
    </a>`;
}

function renderTokenList(containerId, items, type) {
  const container = document.getElementById(containerId);
  if (items === null) {
    container.innerHTML = '<div class="empty">获取失败,请稍后刷新</div>';
    return;
  }
  if (!items.length) {
    container.innerHTML = '<div class="empty">暂无数据</div>';
    return;
  }
  const renderer = type === 'alert' ? renderAlertItem : (item) => renderLongShortItem(item, type === 'long');
  container.innerHTML = items.map(renderer).join('');
}

async function loadValuescanData() {
  const [longItems, shortItems, alertItems] = await Promise.all([
    fetchValuescan('long'),
    fetchValuescan('short'),
    fetchValuescan('alert'),
  ]);

  renderTokenList('longList', longItems, 'long');
  renderTokenList('shortList', shortItems, 'short');
  renderTokenList('alertList', alertItems, 'alert');

  document.getElementById('longCount').textContent = longItems ? longItems.length : '--';
  document.getElementById('shortCount').textContent = shortItems ? shortItems.length : '--';
  document.getElementById('alertCount').textContent = alertItems ? alertItems.length : '--';
}

let lastShortSignals = [];
let lastEmaBoard = null;

function stratKeyFromCoin(coin) {
  if (!coin) return '';
  if (String(coin).indexOf('XAU') === 0) return 'XAU';
  return coin;
}

function scBlock(title, body) {
  if (!body) return '';
  return `<div class="sc-block"><div class="sc-block-h">${title}</div><div class="sc-block-b">${body}</div></div>`;
}

function clientEssayHtml(tfLabel, ema, s1, r1) {
  if (!ema) {
    return scBlock('状态', `${tfLabel} K 线还没到位。先按现价观察，支撑看 ${s1 || '--'}，阻力看 ${r1 || '--'}，不要追单。`);
  }
  const ls = ema.lastSignal;
  let cross = '未见有效的 EMA7 穿越 EMA56。';
  if (ls) {
    cross = ls.held
      ? `EMA7 相对 EMA56 处于「${ls.label}」（${ls.timeAgoText}），价格仍在分界线${ls.dir === 'up' ? '上方' : '下方'}。`
      : `最近一次信号是 ${ls.label}，发生在${ls.timeAgoText}，当时价 ${ls.priceText}。`;
  }
  const macd = ema.macdAboveZero ? 'MACD 在 0 轴上方，多头动能还在。' : 'MACD 在 0 轴下方，空头动能占优。';
  let rsi = 'RSI 数据不足。';
  if (Number.isFinite(Number(ema.rsi6))) {
    const v = Number(ema.rsi6);
    if (v >= 70) rsi = `RSI6 在 ${v.toFixed(0)}，短线超买，不宜追多。`;
    else if (v >= 65) rsi = `RSI6 在 ${v.toFixed(0)}，接近超买，多单要等回踩。`;
    else if (v <= 30) rsi = `RSI6 在 ${v.toFixed(0)}，短线超卖，不宜追空。`;
    else if (v <= 35) rsi = `RSI6 在 ${v.toFixed(0)}，动能偏低，空单需谨慎。`;
    else rsi = `RSI6 在 ${v.toFixed(0)}，未到极端区。`;
  }
  const align = ema.trendLabel || '均线纠缠';
  let action;
  if (ema.setup === 'long') {
    action = `开仓过滤已满足，可在 ${s1} 一带轻仓试多，止损参考 ${ema.stopText}，第一目标 ${r1}，延伸 ${ema.tpText}。`;
  } else if (ema.setup === 'short') {
    action = `开仓过滤已满足，反弹 ${r1} 遇阻可轻仓试空，止损参考 ${ema.stopText}，目标看 ${s1} / ${ema.tpText}。`;
  } else {
    action = `穿越、MACD 同向、RSI 不极端尚未同时成立，这个周期先观望：多等回踩 ${s1}，空等反抽 ${r1}。`;
  }

  const at = ema.alpha;
  const bb = ema.bb;
  const bm = ema.bollMid;
  const mk = ema.macdKdjView || ema.macdKdj;
  const kc = ema.keltner;
  const comb = ema.combined;

  // 信息完整保留；顺序改成先看结论/事件，细节在后，减少「读完才知道怎么做」
  const parts = [];
  if (comb) {
    parts.push(scBlock('合成', `<span class="strategy-tag ${comb.dir === 'long' ? 'long' : comb.dir === 'short' ? 'short' : 'watch'}">${comb.label}</span> ${comb.reason || ''}`));
  }
  parts.push(scBlock('操作', action));
  if (mk) {
    const mkLabel = mk.actionLabel || mk.stateLabel || '观望';
    parts.push(scBlock('MK', `${mkLabel}${mk.reason ? '。' + mk.reason : ''}`));
  }
  if (kc && kc.ready) {
    const sig = kc.signalKind === 'arm' || kc.armLongEdge || kc.armShortEdge
      ? '当前事件：武装'
      : kc.signalKind === 'entry' || kc.longEntry || kc.shortEntry
        ? '当前事件：入场'
        : kc.signalKind === 'tp'
          ? '当前事件：止盈'
          : kc.signalKind === 'sl'
            ? '当前事件：止损'
            : kc.signalKind === 'active'
              ? '当前：入场后未平（非账户持仓）'
              : kc.signalKind === 'armed'
                ? '当前：武装中·等入场'
                : '当前：无事件';
    parts.push(scBlock('KC', `<div>${sig} · ${kc.stateLabel}</div><div>${kc.advice || ''}</div><div class="sc-block-meta">${kc.regimeNote || ''}</div>`));
  }
  parts.push(scBlock('趋势', `${tfLabel}目前是${align}。${cross}`));
  parts.push(scBlock('过滤', `${macd}${rsi}`));
  if (at) {
    parts.push(scBlock('AT', `AlphaTrend ${at.stateLabel}${at.lastEventLabel ? '，' + at.lastEventLabel : ''}。`));
  }
  if (bb) {
    parts.push(scBlock('布林', `${bb.widthLabel}，价格${bb.zoneLabel}（%B ${Number.isFinite(bb.pctB) ? bb.pctB.toFixed(2) : '--'}）。${bb.hint || ''}`));
  }
  if (bm) {
    parts.push(scBlock('中轴', bm.hint || bm.setupLabel || '--'));
  }
  return parts.join('');
}

function extraShortSignalFromBoard(coin, kind) {
  const e15 = lastEmaBoard && lastEmaBoard['15m'] && lastEmaBoard['15m'][coin];
  const e1h = lastEmaBoard && lastEmaBoard['1h'] && lastEmaBoard['1h'][coin];
  if (!e15 && !e1h) return null;
  const d15 = combinedDir(e15);
  const d1h = combinedDir(e1h);
  const bias = d1h !== 'watch' ? d1h : d15;
  const tag = kind === 'pinned' ? '本机' : '临时';
  const biasLabel = bias === 'long' ? `偏多（${tag}）` : bias === 'short' ? `偏空（${tag}）` : `观望（${tag}）`;
  const stop = (e15 && e15.stopText) || (e1h && e1h.stopText) || '--';
  const tp = (e15 && e15.tpText) || (e1h && e1h.tpText) || '--';
  const comb = (e1h && e1h.combined) || (e15 && e15.combined);
  const play = comb && comb.reason
    ? comb.reason
    : `${tag}币对：按看板 15m/1h 合成与分层信号操作，点位仅供参考。`;
  return {
    coin,
    temporary: kind === 'temp',
    pinned: kind === 'pinned',
    bias: biasLabel,
    color: bias === 'long' ? 'blue' : bias === 'short' ? 'amber' : 'gray',
    priceText: (e15 && e15.priceText) || (e1h && e1h.priceText) || '--',
    changeText: '',
    change24h: 0,
    support: stop,
    resistance: tp,
    strategy: play,
    ema15: e15,
    ema1h: e1h,
  };
}

const expandedShortCoins = new Set();

function shortSignalStance(s, e15, e1h) {
  const d15 = combinedDir(e15);
  const d1h = combinedDir(e1h);
  const raw = String(s.bias || '');
  let stance = 'watch';
  let actionLabel = '先观望';
  if (d15 === 'long' && d1h === 'long') {
    stance = 'long';
    actionLabel = '可开多';
  } else if (d15 === 'short' && d1h === 'short') {
    stance = 'short';
    actionLabel = '可开空';
  } else if (d15 === 'long' && d1h === 'watch') {
    stance = 'long';
    actionLabel = '偏多·轻仓';
  } else if (d15 === 'short' && d1h === 'watch') {
    stance = 'short';
    actionLabel = '偏空·轻仓';
  } else if (d15 === 'watch' && d1h === 'long') {
    stance = 'watch';
    actionLabel = '1h偏多·等15m';
  } else if (d15 === 'watch' && d1h === 'short') {
    stance = 'watch';
    actionLabel = '1h偏空·等15m';
  } else if ((d15 === 'long' && d1h === 'short') || (d15 === 'short' && d1h === 'long')) {
    stance = 'watch';
    actionLabel = '分歧·不开';
  } else if (/不宜追|注意回撤/.test(raw)) {
    actionLabel = '偏多·不宜追';
  } else if (/回踩不破可试多|冲高回落/.test(raw)) {
    actionLabel = '回踩不破可试多';
    stance = 'watch';
  } else if (/震荡/.test(raw)) {
    actionLabel = '震荡·勿追单边';
  } else if (/偏空|偏弱/.test(raw)) {
    actionLabel = '偏空·先观望';
  } else if (/多头|偏多/.test(raw)) {
    actionLabel = '偏多·等合成确认';
  }
  const s1 = (s.support || '').split(' -> ')[0] || '--';
  const r1 = (s.resistance || '').split(' -> ')[0] || '--';
  const l15 = (e15 && e15.combined && e15.combined.label) || '—';
  const l1h = (e1h && e1h.combined && e1h.combined.label) || '—';
  let preview;
  if (stance === 'long') {
    preview = `15m ${l15} · 1h ${l1h}。轻仓试多，支撑 ${s1}，止损放支撑外侧，目标 ${r1}。`;
  } else if (stance === 'short') {
    preview = `15m ${l15} · 1h ${l1h}。轻仓试空，阻力 ${r1}，止损放阻力外侧，目标 ${s1}。`;
  } else if (actionLabel.indexOf('震荡') >= 0) {
    preview = `15m ${l15} · 1h ${l1h}。震荡里高抛低吸，不要当单边可开多/可开空。`;
  } else {
    preview = `15m ${l15} · 1h ${l1h}。合成未同向，先观望：多等回踩 ${s1}，空等反抽 ${r1}。`;
  }
  return { stance, actionLabel, preview, d15, d1h };
}

function collectShortSignalsForRender() {
  const fixed = lastShortSignals || [];
  const pinned = listPinnedPairs()
    .map((p) => extraShortSignalFromBoard(p.coin, 'pinned'))
    .filter(Boolean);
  const temps = listTempPairs()
    .map((p) => extraShortSignalFromBoard(p.coin, 'temp'))
    .filter(Boolean);
  return [...fixed, ...pinned, ...temps];
}

function renderShortSignalCards() {
  const box = document.getElementById('signalList');
  if (!box || currentPage() !== 'coin') return;
  const signals = collectShortSignalsForRender().filter((s) => inCoinView(stratKeyFromCoin(s.coin)));
  if (!signals.length) {
    box.innerHTML = '<div class="empty">等待价格快照后生成点位</div>';
    return;
  }
  box.innerHTML = signals.map(s => {
    const k = stratKeyFromCoin(s.coin);
    const e15 = (lastEmaBoard && lastEmaBoard['15m'] && lastEmaBoard['15m'][k]) || s.ema15;
    const e1h = (lastEmaBoard && lastEmaBoard['1h'] && lastEmaBoard['1h'][k]) || s.ema1h;
    const s1 = (s.support || '').split(' -> ')[0];
    const r1 = (s.resistance || '').split(' -> ')[0];
    const st = shortSignalStance(s, e15, e1h);
    const open = expandedShortCoins.has(s.coin);
    const a15 = open ? clientEssayHtml('15 分钟', e15, s1, r1) : '';
    const a1h = open ? clientEssayHtml('1 小时', e1h, s1, r1) : '';
    const chClass = Number(s.change24h) >= 0 ? 'up' : 'down';
    const ls15 = e15 && e15.lastSignal;
    const ls1h = e1h && e1h.lastSignal;
    const kindBadge = s.temporary
      ? '<span class="sc-temp-badge">临时</span>'
      : s.pinned
        ? '<span class="sc-pinned-badge">本机</span>'
        : '';
    const kindClass = s.temporary ? ' is-temp' : s.pinned ? ' is-pinned' : '';
    const tone = st.stance === 'long' ? 'sig-long' : st.stance === 'short' ? 'sig-short' : 'sig-watch';
    const playTone = st.stance === 'long' ? 'is-long' : st.stance === 'short' ? 'is-short' : 'is-watch';
    const details = open ? `
        <div class="sc-tf-grid">
          <div class="sc-tf">
            <div class="sc-tf-h"><span class="ema-tf">15m</span>${emaCrossHtml(ls15)}</div>
            <div class="sc-essay">${a15}</div>
          </div>
          <div class="sc-tf">
            <div class="sc-tf-h"><span class="ema-tf">1h</span>${emaCrossHtml(ls1h)}</div>
            <div class="sc-essay">${a1h}</div>
          </div>
        </div>` : '';
    return `
      <div class="signal-card ${tone}${kindClass}${open ? ' is-open' : ''}" data-short-coin="${escAttr(s.coin)}">
        <div class="sc-top">
          <div>
            <div class="sc-name">${s.coin}${kindBadge}</div>
            <div class="sc-bias">
              <span class="strategy-tag ${st.stance === 'long' ? 'long' : st.stance === 'short' ? 'short' : 'watch'}">${st.actionLabel}</span>
              <span class="sc-bias-sub">行情 ${s.bias || '--'}</span>
            </div>
          </div>
          <div class="sc-px">
            <div class="sc-price">${s.priceText || '--'}</div>
            <div class="sc-chg ${chClass}">${s.changeText || ''}</div>
          </div>
        </div>
        <div class="sc-sr">
          <div class="sc-sr-item"><span>支撑</span>${s.support || '--'}</div>
          <div class="sc-sr-item"><span>阻力</span>${s.resistance || '--'}</div>
        </div>
        <div class="sc-play ${playTone}">
          <div class="sc-kicker">操作要点</div>
          <div class="sc-play-tags">
            <span class="ema-summary-item"><span class="ema-tf">15m</span>${combinedHtml(e15)}</span>
            <span class="ema-summary-item"><span class="ema-tf">1h</span>${combinedHtml(e1h)}</span>
          </div>
          <div class="sc-play-preview">${st.preview}</div>
          <div class="sc-play-full">${s.strategy || ''}</div>
        </div>
        <button type="button" class="sc-expand" data-short-expand="${escAttr(s.coin)}" aria-expanded="${open ? 'true' : 'false'}">
          ${open ? '收起 15m/1h 详情' : '查看 15m/1h 详情'}
        </button>
        ${details}
      </div>`;
  }).join('');
}

document.getElementById('signalList')?.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-short-expand]');
  if (!btn) return;
  const coin = btn.dataset.shortExpand;
  if (expandedShortCoins.has(coin)) expandedShortCoins.delete(coin);
  else expandedShortCoins.add(coin);
  renderShortSignalCards();
});

async function loadMarketSignals() {
  try {
    const data = await fetchJSON('/api/market-signals');
    lastShortSignals = data.tradingSignals || [];
    renderShortSignalCards();

  } catch (e) {
    console.warn('Market signals fetch failed:', e.message);
  }
}

// ============================================================
//  自有信号引擎
// ============================================================

let currentSignalFilter = 'all';
let currentStageFilter = '';
let currentSignalType = ''; // 强烈买入/建议买入/值得关注等点击筛选
let currentStrategyDir = ''; // 15m_long | 15m_short | 1h_long | 1h_short | resonance | watch
let lastSignalData = null;
const SIGNAL_STRAT_BULL_N = 25;
const SIGNAL_STRAT_BEAR_N = 25;
const signalStrategyByKey = new Map();
const signalBinanceSymbol = new Map();
const expandedSignalKeys = new Set();
let strategyLoadGen = 0;

// 信号类型 -> 评分范围映射
const SIGNAL_TYPE_RANGES = {
  strongBuy: { min: 75, max: 100 },
  buy:       { min: 62, max: 74 },
  watch:     { min: 55, max: 61 },
  neutral:   { min: 45, max: 54 },
  caution:   { min: 35, max: 44 },
  riskAlert: { min: 0,  max: 34 },
};

function signalCacheKey(sig) {
  return String(sig?.id || sig?.symbol || '').toLowerCase();
}

function signalCoin(sig) {
  return String(sig?.symbol || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function signalSymbolCandidates(coin) {
  const b = String(coin || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!b) return [];
  const out = [];
  const add = (s) => { if (s && !out.includes(s)) out.push(s); };
  const map = getStrategySymbolMap();
  if (map[b]) add(map[b]);
  add(b + 'USDT');
  if (!b.startsWith('1000') && !b.startsWith('1M')) {
    add('1000' + b + 'USDT');
    add('10000' + b + 'USDT');
    add('1M' + b + 'USDT');
    add('1000000' + b + 'USDT');
  }
  return out;
}

function overlayFromBoard(coin) {
  const k = stratKeyFromCoin(coin);
  const board = lastEmaBoard;
  if (!board) return null;
  const r15 = board['15m'] && board['15m'][k];
  const r1h = board['1h'] && board['1h'][k];
  if (!r15 && !r1h) return null;
  const map = getStrategySymbolMap();
  return {
    symbol: map[k] || (k + 'USDT'),
    r15: r15 || null,
    r1h: r1h || null,
    r4h: board['4h'] && board['4h'][k],
    r1d: board['1d'] && board['1d'][k],
    r1w: board['1w'] && board['1w'][k],
    adx4h: board.adx4h && board.adx4h[k],
    detailsReady: !!(board['4h'] && board['4h'][k]),
  };
}

function pickAutoloadSignals(signals) {
  const list = Array.isArray(signals) ? signals : [];
  if (list.length <= SIGNAL_STRAT_BULL_N) return list.slice();
  const bull = list
    .filter((s) => (s.scores?.composite ?? 0) >= 55)
    .sort((a, b) => (b.scores?.composite || 0) - (a.scores?.composite || 0))
    .slice(0, SIGNAL_STRAT_BULL_N);
  const bear = list
    .filter((s) => (s.scores?.composite ?? 0) <= 45)
    .sort((a, b) => (a.scores?.composite || 0) - (b.scores?.composite || 0))
    .slice(0, SIGNAL_STRAT_BEAR_N);
  const seen = new Set();
  const out = [];
  for (const s of [...bull, ...bear]) {
    const k = signalCacheKey(s);
    if (!k || seen.has(k)) continue;
    seen.add(k);
    out.push(s);
  }
  return out;
}

function strategyDirOf(entry) {
  const d15 = combinedDir(entry && entry.r15);
  const d1h = combinedDir(entry && entry.r1h);
  return { d15, d1h, resonance: d15 === d1h && d15 !== 'watch' };
}

function matchesStrategyDir(entry, dirFilter) {
  if (!dirFilter) return true;
  if (!entry || entry.status !== 'ready') return false;
  const { d15, d1h, resonance } = strategyDirOf(entry);
  if (dirFilter === '15m_long') return d15 === 'long';
  if (dirFilter === '15m_short') return d15 === 'short';
  if (dirFilter === '1h_long') return d1h === 'long';
  if (dirFilter === '1h_short') return d1h === 'short';
  if (dirFilter === 'resonance') return resonance;
  if (dirFilter === 'watch') return d15 === 'watch' && d1h === 'watch';
  return true;
}

function findSignalByKey(key) {
  const list = lastSignalData?.signals || [];
  return list.find((s) => signalCacheKey(s) === key) || null;
}

function enrichSignalOverlay(entry) {
  if (!entry) return;
  if (entry.r15 && entry.r15.macdKdj) {
    entry.r15.macdKdjView = annotateMacdKdjContext(entry.r15.macdKdj, entry.r4h, entry.r1d);
  }
  if (entry.r1h && entry.r1h.macdKdj) {
    entry.r1h.macdKdjView = annotateMacdKdjContext(entry.r1h.macdKdj, entry.r4h, entry.r1d);
  }
  if (entry.r15 && entry.r15.keltner) {
    entry.r15.keltner = annotateKeltnerWithHtfAdx(entry.r15.keltner, {
      filterAdx: entry.r1h && entry.r1h.adx,
      filterTf: '1h',
      bgAdx: entry.adx4h,
      bgTf: '4h',
      localAdx: entry.r15.adx,
      localTf: '15m',
    });
  }
  if (entry.r1h && entry.r1h.keltner) {
    entry.r1h.keltner = annotateKeltnerWithHtfAdx(entry.r1h.keltner, {
      filterAdx: entry.adx4h || (entry.r1h && entry.r1h.adx),
      filterTf: entry.adx4h ? '4h' : '1h',
      bgAdx: null,
      bgTf: null,
      localAdx: entry.r1h.adx,
      localTf: '1h',
    });
  }
}

async function loadSignalStrategyCompact(sig) {
  const coin = signalCoin(sig);
  const fromBoard = overlayFromBoard(coin);
  if (fromBoard && fromBoard.r15 && fromBoard.r1h) {
    if (fromBoard.symbol) signalBinanceSymbol.set(coin, fromBoard.symbol);
    return fromBoard;
  }

  let symbol = signalBinanceSymbol.get(coin);
  if (symbol === '') throw new Error('no binance pair');

  let r15 = fromBoard && fromBoard.r15;
  if (!symbol) {
    for (const cand of signalSymbolCandidates(coin)) {
      try {
        const k15 = await getKlinesCached(cand, '15m', false);
        r15 = rowFromKlines(k15, coin, '15m');
        if (r15) {
          symbol = cand;
          signalBinanceSymbol.set(coin, cand);
          break;
        }
      } catch { /* next alias / host */ }
    }
  } else if (!r15) {
    const k15 = await getKlinesCached(symbol, '15m', false);
    r15 = rowFromKlines(k15, coin, '15m');
  }

  if (!symbol) {
    signalBinanceSymbol.set(coin, '');
    throw new Error('no binance pair');
  }

  let r1h = fromBoard && fromBoard.r1h;
  if (!r1h) {
    const k1h = await getKlinesCached(symbol, '1h', false, execKlineLimit('1h'));
    r1h = rowFromKlines(k1h, coin, '1h');
  }
  if (!r15 && !r1h) throw new Error('指标不足');
  return { symbol, r15, r1h, r4h: fromBoard && fromBoard.r4h, r1d: fromBoard && fromBoard.r1d, r1w: fromBoard && fromBoard.r1w, adx4h: fromBoard && fromBoard.adx4h, detailsReady: !!(fromBoard && fromBoard.detailsReady) };
}

async function loadSignalStrategyDetails(entry) {
  if (!entry || entry.detailsReady) return;
  if (entry.detailsPromise) return entry.detailsPromise;
  entry.detailsPromise = (async () => {
    const symbol = entry.symbol;
    const coin = entry.coin;
    if (!symbol) throw new Error('no symbol');
    try {
      const k4h = await getKlinesCached(symbol, '4h', false, htfKlineLimit('4h'));
      entry.r4h = htfFromKlines(k4h, coin, '4h');
      const adx = (entry.r4h && entry.r4h.adx) || evaluateAdx(k4h, { interval: '4h' });
      if (adx) entry.adx4h = adx;
    } catch { /* 4h 可选 */ }
    try {
      const k1d = await getKlinesCached(symbol, '1d', false, 120);
      entry.r1d = htfFromKlines(k1d, coin, '1d');
    } catch { /* 1d 可选 */ }
    enrichSignalOverlay(entry);
    entry.detailsReady = true;
  })();
  try {
    await entry.detailsPromise;
  } finally {
    entry.detailsPromise = null;
  }
}

function ensureSignalStrategy(sig, opts = {}) {
  const key = signalCacheKey(sig);
  let entry = signalStrategyByKey.get(key);
  if (!entry || entry.status === 'idle' || (entry.status === 'error' && opts.retry)) {
    entry = {
      status: 'loading',
      key,
      coin: signalCoin(sig),
      promise: null,
    };
    signalStrategyByKey.set(key, entry);
    entry.promise = loadSignalStrategyCompact(sig).then((loaded) => {
      Object.assign(entry, loaded, { status: 'ready' });
      if (entry.r4h || entry.r1d) enrichSignalOverlay(entry);
      return entry;
    }).catch((e) => {
      entry.status = 'error';
      entry.error = e.message || 'load failed';
      return entry;
    });
  }
  const wait = entry.promise || Promise.resolve(entry);
  return wait.then(async (ent) => {
    if (opts.details && ent.status === 'ready') await loadSignalStrategyDetails(ent);
    return ent;
  });
}

function renderSignalStrategyDetails(entry) {
  if (!entry || entry.status !== 'ready') return '';
  if (!entry.detailsReady) {
    return '<div class="sig-strat-details"><div class="loading">加载策略详情…</div></div>';
  }
  const board = { '4h': {}, '1d': {}, '1w': {} };
  if (entry.r4h) board['4h'][entry.coin] = entry.r4h;
  if (entry.r1d) board['1d'][entry.coin] = entry.r1d;
  if (entry.r1w) board['1w'][entry.coin] = entry.r1w;
  return `<div class="sig-strat-details">
    ${macdKdjBgHtml(board, entry.coin)}
    <div class="ema-tf-cols">
      ${renderEmaTfCol('15m', entry.r15)}
      ${renderEmaTfCol('1h', entry.r1h)}
    </div>
  </div>`;
}

function renderSignalStrategyStrip(sig, entry, expanded) {
  const key = signalCacheKey(sig);
  if (!entry || entry.status === 'loading') {
    return `<div class="sig-strat" data-sig-key="${escAttr(key)}">
      <span class="sig-strat-kicker">开单确认</span>
      <span class="ema-muted">${entry && entry.status === 'loading' ? '加载 15m/1h…' : '排队加载…'}</span>
    </div>`;
  }
  if (entry.status === 'idle') {
    return `<div class="sig-strat" data-sig-key="${escAttr(key)}">
      <span class="sig-strat-kicker">开单确认</span>
      <button type="button" class="sig-strat-load" data-sig-load="${escAttr(key)}">点击加载</button>
      <span class="ema-muted">未自动加载（看涨/看跌各前 ${SIGNAL_STRAT_BULL_N}）</span>
    </div>`;
  }
  if (entry.status === 'error') {
    return `<div class="sig-strat" data-sig-key="${escAttr(key)}">
      <span class="sig-strat-kicker">开单确认</span>
      <span class="ema-muted">未拿到 K 线</span>
      <button type="button" class="sig-strat-load" data-sig-load="${escAttr(key)}">重试</button>
    </div>`;
  }
  const { resonance } = strategyDirOf(entry);
  return `<div class="sig-strat ${expanded ? 'is-open' : ''}" data-sig-key="${escAttr(key)}">
    <button type="button" class="sig-strat-toggle" data-sig-expand="${escAttr(key)}" aria-expanded="${expanded ? 'true' : 'false'}">
      <span class="sig-strat-kicker">开单确认</span>
      <span class="ema-summary-item"><span class="ema-tf">15m</span>${combinedHtml(entry.r15)}</span>
      <span class="ema-summary-item"><span class="ema-tf">1h</span>${combinedHtml(entry.r1h)}</span>
      ${resonance ? '<span class="strategy-tag long">共振</span>' : ''}
      <span class="sig-strat-caret">${expanded ? '收起详情' : '详情'}</span>
    </button>
    ${expanded ? renderSignalStrategyDetails(entry) : ''}
  </div>`;
}

function patchSignalStrategyStrip(key) {
  const card = document.querySelector(`.signal-card-item[data-sig-key="${CSS.escape(key)}"]`);
  if (!card) return;
  const mount = card.querySelector('.sig-strat-mount');
  if (!mount) return;
  const sig = findSignalByKey(key);
  if (!sig) return;
  mount.innerHTML = renderSignalStrategyStrip(sig, signalStrategyByKey.get(key), expandedSignalKeys.has(key));
}

function visibleOwnSignals() {
  const list = lastSignalData?.signals || [];
  if (!currentStrategyDir) return list;
  return list.filter((s) => matchesStrategyDir(signalStrategyByKey.get(signalCacheKey(s)), currentStrategyDir));
}

function renderSignalCardsList() {
  const cardsEl = document.getElementById('signalCards');
  if (!cardsEl || !lastSignalData) return;
  const list = visibleOwnSignals();
  if (!list.length) {
    cardsEl.innerHTML = currentStrategyDir
      ? '<div class="empty">该开单方向下暂无已加载信号。默认只自动加载看涨/看跌各前 25；可点卡片「点击加载」，或再点一次该筛选看全部已加载结果。</div>'
      : '<div class="empty">该筛选条件下暂无信号</div>';
    return;
  }
  cardsEl.innerHTML = list.map((sig) => renderSignalCard(sig)).join('');
}

function strategyFilterCounts(signals) {
  const counts = {
    '15m_long': 0, '15m_short': 0, '1h_long': 0, '1h_short': 0, resonance: 0, watch: 0, ready: 0, loading: 0, idle: 0, error: 0,
  };
  for (const sig of signals || []) {
    const entry = signalStrategyByKey.get(signalCacheKey(sig));
    if (!entry || entry.status === 'idle') { counts.idle += 1; continue; }
    if (entry.status === 'loading') { counts.loading += 1; continue; }
    if (entry.status !== 'ready') { counts.error += 1; continue; }
    counts.ready += 1;
    const { d15, d1h, resonance } = strategyDirOf(entry);
    if (d15 === 'long') counts['15m_long'] += 1;
    if (d15 === 'short') counts['15m_short'] += 1;
    if (d1h === 'long') counts['1h_long'] += 1;
    if (d1h === 'short') counts['1h_short'] += 1;
    if (resonance) counts.resonance += 1;
    if (d15 === 'watch' && d1h === 'watch') counts.watch += 1;
  }
  return counts;
}

function updateStrategyFilterBar() {
  const el = document.getElementById('signalStratFilters');
  if (!el || !lastSignalData) return;
  const signals = lastSignalData.signals || [];
  if (!signals.length) {
    el.hidden = true;
    el.innerHTML = '';
    return;
  }
  el.hidden = false;
  const c = strategyFilterCounts(signals);
  const chip = (key, label, num) => {
    const active = currentStrategyDir === key ? 'active' : '';
    return `<button type="button" class="tab-btn ${active}" data-strat-dir="${key}">${label} ${num}</button>`;
  };
  el.innerHTML = `
    <div class="sig-strat-bar-head">
      <span class="sig-strat-kicker">开单过滤</span>
      <span class="ema-muted">已加载 ${c.ready}/${signals.length} · 默认看涨/看跌各前 ${SIGNAL_STRAT_BULL_N} · 点方向筛选会补齐当前列表 · 15m+1h · 点卡片展开详情</span>
    </div>
    <div class="sig-strat-chips">
      ${chip('15m_long', '15m 多', c['15m_long'])}
      ${chip('15m_short', '15m 空', c['15m_short'])}
      ${chip('1h_long', '1h 多', c['1h_long'])}
      ${chip('1h_short', '1h 空', c['1h_short'])}
      ${chip('resonance', '共振', c.resonance)}
      ${chip('watch', '观望', c.watch)}
    </div>`;
}

function afterStrategyEntryUpdate(key) {
  if (currentStrategyDir) renderSignalCardsList();
  else patchSignalStrategyStrip(key);
  updateStrategyFilterBar();
}

async function loadStrategiesForSignals(signals, gen, onlyAutoload) {
  const list = Array.isArray(signals) ? signals : [];
  const targets = onlyAutoload ? pickAutoloadSignals(list) : list;
  const targetKeys = new Set(targets.map(signalCacheKey));
  for (const sig of list) {
    const key = signalCacheKey(sig);
    if (!key) continue;
    const cur = signalStrategyByKey.get(key);
    if (!targetKeys.has(key) && !cur) {
      signalStrategyByKey.set(key, { status: 'idle', key, coin: signalCoin(sig) });
    }
  }
  renderSignalCardsList();
  updateStrategyFilterBar();
  await mapPoolClient(targets, 6, async (sig) => {
    if (gen !== strategyLoadGen) return;
    const key = signalCacheKey(sig);
    await ensureSignalStrategy(sig);
    if (gen !== strategyLoadGen) return;
    afterStrategyEntryUpdate(key);
  });
  if (gen === strategyLoadGen) updateStrategyFilterBar();
}

async function toggleSignalStrategyDetails(key) {
  if (expandedSignalKeys.has(key)) {
    expandedSignalKeys.delete(key);
    patchSignalStrategyStrip(key);
    return;
  }
  expandedSignalKeys.add(key);
  patchSignalStrategyStrip(key);
  const sig = findSignalByKey(key);
  if (!sig) return;
  await ensureSignalStrategy(sig, { details: true, retry: true });
  patchSignalStrategyStrip(key);
}

async function loadOneSignalStrategy(key, retry) {
  const sig = findSignalByKey(key);
  if (!sig) return;
  const entry = signalStrategyByKey.get(key);
  if (entry) entry.status = 'loading';
  patchSignalStrategyStrip(key);
  await ensureSignalStrategy(sig, { retry: !!retry });
  afterStrategyEntryUpdate(key);
}

async function onStrategyDirClick(dirKey) {
  currentStrategyDir = currentStrategyDir === dirKey ? '' : dirKey;
  renderSignalCardsList();
  updateStrategyFilterBar();
  if (!currentStrategyDir || !lastSignalData?.signals?.length) return;
  const gen = strategyLoadGen;
  await loadStrategiesForSignals(lastSignalData.signals, gen, false);
}

// 折叠按钮
document.getElementById('collapseBtn').addEventListener('click', () => {
  const section = document.getElementById('signalEngineSection');
  section.classList.toggle('collapsed');
});

function scheduleRetry(fn, key) {
  if (scheduleRetry._pending?.[key]) return;
  scheduleRetry._pending = scheduleRetry._pending || {};
  scheduleRetry._pending[key] = setTimeout(() => {
    scheduleRetry._pending[key] = null;
    fn();
  }, 4000);
}

async function loadOwnSignals(filter, stage) {
  if (filter) currentSignalFilter = filter;
  if (stage !== undefined) currentStageFilter = stage;
  const summaryEl = document.getElementById('signalSummary');
  const cardsEl = document.getElementById('signalCards');

  if (!lastSignalData) {
    summaryEl.innerHTML = '<div class="loading">等待定时扫描结果... (GitHub Actions 约每 15 分钟更新)</div>';
    cardsEl.innerHTML = '';
  }

  try {
    let url = `/api/signals?filter=${currentSignalFilter}`;
    if (currentStageFilter) url += `&stage=${currentStageFilter}`;
    if (currentSignalType) url += `&signalType=${currentSignalType}`;
    const data = await fetchJSON(url);

    if (data.scanning && !data.summary) {
      const label = data.progress?.label || '等待定时扫描结果';
      summaryEl.innerHTML = `<div class="loading">${label}</div>`;
      cardsEl.innerHTML = '';
      scheduleRetry(() => loadOwnSignals(), 'own');
      return;
    }

    lastSignalData = data;
    if (data.scanning) scheduleRetry(() => loadOwnSignals(), 'own');

    if (data.error) {
      summaryEl.innerHTML = `<div class="empty">信号引擎错误: ${data.error}</div>`;
      return;
    }

    if (!data.summary) {
      summaryEl.innerHTML = '<div class="empty">暂无数据</div>';
      return;
    }

    // 渲染统计摘要
    const s = data.summary;
    const cacheTag = data.cached ? '<span class="cache-tag">缓存</span>' : '<span class="cache-tag live">实时</span>';

    // 可点击的统计项 (data-type 属性用于筛选)
    function clickableStat(num, label, typeKey, color) {
      const active = currentSignalType === typeKey ? 'active' : '';
      return `<div class="signal-stat-item clickable ${active}" data-type="${typeKey}" title="点击筛选${label}">
        <span class="signal-stat-num" style="color:${color};">${num}</span>
        <span class="signal-stat-label">${label}</span>
      </div>`;
    }

    function clickableStageStat(num, label, stageKey, color) {
      const active = currentStageFilter === stageKey ? 'active' : '';
      return `<div class="signal-stat-item clickable ${active}" data-stage="${stageKey}" title="点击筛选${label}">
        <span class="signal-stat-num" style="color:${color};">${num}</span>
        <span class="signal-stat-label">${label}</span>
      </div>`;
    }

    function clickableFilterStat(num, label, filterKey, color) {
      const active = currentSignalFilter === filterKey && !currentStageFilter && !currentSignalType ? 'active' : '';
      return `<div class="signal-stat-item clickable ${active}" data-filter="${filterKey}" title="点击筛选${label}">
        <span class="signal-stat-num" style="color:${color};">${num}</span>
        <span class="signal-stat-label">${label}</span>
      </div>`;
    }

    // 生命周期统计
    let lifecycleStats = '';
    if (data.historyStats) {
      const hs = data.historyStats;
      const ss = hs.stageStats || {};
      lifecycleStats = `
        <div class="signal-stat-divider"></div>
        <div class="signal-stat-item">
          <span class="signal-stat-num" style="color:#00e676;">${hs.totalTracked}</span>
          <span class="signal-stat-label">追踪中</span>
        </div>
        ${clickableStageStat(ss.emerging || 0, '初始阶段', 'initial', '#00e676')}
        ${clickableStageStat(ss.active || 0, '活跃阶段', 'active', '#76ff03')}
        ${clickableStageStat(ss.fading || 0, '衰减中', 'fading', '#ff9800')}
        ${clickableStageStat(ss.extended || 0, '行情扩展', 'extended', '#ff5252')}
        <div class="signal-stat-item">
          <span class="signal-stat-num" style="color:#d500f9;">${hs.scanCount}</span>
          <span class="signal-stat-label">扫描次数</span>
        </div>
      `;
    }

    summaryEl.innerHTML = `
      ${clickableStat(s.strongBuy, '强烈买入', 'strongBuy', '#00e676')}
      ${clickableStat(s.buy, '建议买入', 'buy', '#76ff03')}
      ${clickableStat(s.watch, '值得关注', 'watch', '#ffd54f')}
      ${clickableStat(s.neutral, '中性', 'neutral', '#b0bec5')}
      ${clickableStat(s.caution, '谨慎', 'caution', '#ff9800')}
      ${clickableStat(s.riskAlert, '风险预警', 'riskAlert', '#ff5252')}
      <div class="signal-stat-divider"></div>
      ${clickableFilterStat(s.fomoCount, 'FOMO', 'fomo', '#e040fb')}
      ${clickableFilterStat(s.fundMovementBullish, '放量上涨', 'fundInflow', '#00e676')}
      ${clickableFilterStat(s.fundMovementBearish, '放量下跌', 'fundOutflow', '#ff5252')}
      ${lifecycleStats}
      <div class="signal-stat-divider"></div>
      <div class="signal-stat-item">
        <span class="signal-stat-num">${s.totalScanned}</span>
        <span class="signal-stat-label">扫描总数</span>
      </div>
      <div class="signal-stat-item">
        <span class="signal-stat-num">${data.signals.length}</span>
        <span class="signal-stat-label">当前显示</span>
      </div>
      ${cacheTag}
      ${data.futuresOnly
        ? `<span class="cache-tag live">币安U本位 ${data.futuresPairCount || ''}</span>`
        : '<span class="cache-tag">合约列表暂不可用，未过滤</span>'}
    `;

    function syncSignalTabs() {
      const tabs = document.querySelectorAll('#signalTabs .tab-btn');
      tabs.forEach((b) => b.classList.remove('active'));
      if (currentStageFilter) {
        const stageTab = document.querySelector(`#signalTabs .tab-btn[data-stage="${currentStageFilter}"]`);
        if (stageTab) stageTab.classList.add('active');
        return;
      }
      const filterTab = document.querySelector(`#signalTabs .tab-btn[data-filter="${currentSignalFilter}"]:not([data-stage])`);
      if (filterTab) filterTab.classList.add('active');
    }

    // 绑定可点击统计项事件
    summaryEl.querySelectorAll('.signal-stat-item.clickable').forEach(el => {
      el.addEventListener('click', () => {
        if (el.dataset.stage) {
          const stageKey = el.dataset.stage;
          currentSignalType = '';
          currentSignalFilter = 'all';
          currentStrategyDir = '';
          currentStageFilter = currentStageFilter === stageKey ? '' : stageKey;
          syncSignalTabs();
          loadOwnSignals();
          return;
        }
        if (el.dataset.filter) {
          const filterKey = el.dataset.filter;
          currentSignalType = '';
          currentStageFilter = '';
          currentStrategyDir = '';
          currentSignalFilter = currentSignalFilter === filterKey ? 'all' : filterKey;
          syncSignalTabs();
          loadOwnSignals();
          return;
        }
        const typeKey = el.dataset.type;
        if (currentSignalType === typeKey) {
          currentSignalType = '';
        } else {
          currentSignalType = typeKey;
        }
        summaryEl.querySelectorAll('.signal-stat-item.clickable[data-type]').forEach(e => e.classList.remove('active'));
        if (currentSignalType) {
          const activeEl = summaryEl.querySelector(`[data-type="${currentSignalType}"]`);
          if (activeEl) activeEl.classList.add('active');
        }
        loadOwnSignals();
      });
    });

    strategyLoadGen += 1;
    const gen = strategyLoadGen;
    renderSignalCardsList();
    updateStrategyFilterBar();
    loadStrategiesForSignals(data.signals || [], gen, !currentStrategyDir).catch((e) => {
      console.warn('strategy overlay', e.message || e);
    });
  } catch (e) {
    console.warn('Signal engine fetch failed:', e.message);
    summaryEl.innerHTML = `<div class="empty">信号引擎加载失败: ${e.message}</div>`;
  }
}

function renderSignalCard(sig) {
  const sc = sig.scores;
  const signal = sig.signal;
  const ch = sig.changes;
  const fm = sig.fundMovement;
  const fomo = sig.fomo;
  const bb = sig.bullBearRatio;
  const lc = sig.lifecycle;

  // 评分条颜色
  const scoreColor = signal.color;

  // 子评分条
  function scoreBar(label, value) {
    const w = Math.max(0, Math.min(100, value));
    const c = w >= 65 ? '#00e676' : w >= 50 ? '#ffd54f' : '#ff5252';
    return `
      <div class="sub-score">
        <span class="sub-score-label">${label}</span>
        <div class="sub-score-bar"><div class="sub-score-fill" style="width:${w}%;background:${c};"></div></div>
        <span class="sub-score-val">${value}</span>
      </div>`;
  }

  // 涨跌幅标签
  function changeTag(label, val) {
    if (val == null) return '';
    const cls = val >= 0 ? 'up' : 'down';
    return `<span class="tf-change ${cls}">${label} ${fmtPct(val)}</span>`;
  }

  // FOMO 标签
  let fomoBadge = '';
  if (fomo.fomo) {
    const levelText = fomo.level === 'extreme' ? 'FOMO 极端' : fomo.level === 'high' ? 'FOMO 高' : 'FOMO';
    const levelColor = fomo.level === 'extreme' ? '#ff1744' : fomo.level === 'high' ? '#ff5722' : '#ff9800';
    fomoBadge = `<span class="signal-badge" style="background:${levelColor};color:#fff;">${levelText}</span>`;
  }

  // 资金异动标签
  let fmBadge = '';
  if (fm.type !== 'none') {
    const fmText = fm.type === 'bullish' ? '放量上涨' : '放量下跌';
    const fmColor = fm.type === 'bullish' ? '#00c853' : '#d50000';
    const volInfo = fm.ratio > 0 ? ` (${fm.ratio}x均量)` : '';
    fmBadge = `<span class="signal-badge" style="background:${fmColor};color:#fff;">${fmText}${volInfo}</span>`;
  }

  // 生命周期信息
  let lifecycleBar = '';
  if (lc) {
    const stageBadge = `<span class="lc-stage" style="background:${lc.combinedStageColor || lc.stageColor};color:#fff;">${lc.combinedStageLabel || lc.stageLabel}</span>`;
    const ageBadge = `<span class="lc-age" title="信号首次出现时间">⏱ ${lc.ageLabel}</span>`;
    
    let trendBadge = '';
    if (lc.scoreTrend === 'rising') trendBadge = `<span class="lc-trend lc-trend-up">↑ 评分上升 ${lc.scoreChange > 0 ? '+' + lc.scoreChange : ''}</span>`;
    else if (lc.scoreTrend === 'falling') trendBadge = `<span class="lc-trend lc-trend-down">↓ 评分下降 ${lc.scoreChange}</span>`;
    else if (lc.scoreTrend === 'new') trendBadge = `<span class="lc-trend lc-trend-new">🆕 首次发现</span>`;
    else trendBadge = `<span class="lc-trend lc-trend-stable">→ 评分稳定</span>`;

    let techBadge = '';
    if (lc.techStageLabel) {
      techBadge = `<span class="lc-tech" style="color:${lc.techStageColor};">${lc.techStageLabel}</span>`;
    }

    // 涨幅幅度标签 (新增)
    let magnitudeBadge = '';
    if (lc.magnitudeLabel) {
      magnitudeBadge = `<span class="lc-magnitude" style="color:${lc.magnitudeColor};border:1px solid ${lc.magnitudeColor}33;">${lc.magnitudeLabel}</span>`;
    }

    // ValueScan 交叉引用标签 (新增)
    let vsBadge = '';
    if (lc.vsGains != null) {
      const vsPct = lc.vsGains > 0 ? '+' : '';
      vsBadge = `<span class="lc-vs" title="ValueScan 信号以来涨幅">VS ${vsPct}${lc.vsGains.toFixed(1)}%</span>`;
    }

    let priceSinceBadge = '';
    if (lc.hasHistory && lc.priceChangeSinceStart !== 0) {
      const pcls = lc.priceChangeSinceStart > 0 ? 'up' : 'down';
      priceSinceBadge = `<span class="lc-price-since ${pcls}">信号以来 ${fmtPct(lc.priceChangeSinceStart)}</span>`;
    }

    let peakBadge = '';
    if (lc.hasHistory && lc.scoreFromPeak < -3) {
      peakBadge = `<span class="lc-peak">距峰值 ${lc.scoreFromPeak}</span>`;
    }

    lifecycleBar = `<div class="signal-card-lifecycle">${stageBadge}${ageBadge}${trendBadge}${techBadge}${magnitudeBadge}${vsBadge}${priceSinceBadge}${peakBadge}</div>`;
  }

  // 看涨/看跌比率条
  const bullPct = Math.round(bb.bullish * 100);
  const bearPct = Math.round(bb.bearish * 100);

  const href = `https://www.coingecko.com/en/coins/${sig.id}`;
  const key = signalCacheKey(sig);
  const stratEntry = signalStrategyByKey.get(key);
  const expanded = expandedSignalKeys.has(key);

  return `
    <article class="signal-card-item" data-sig-key="${escAttr(key)}" style="border-left-color:${scoreColor};">
      <div class="signal-card-top">
        <div class="signal-card-id">
          ${sig.image ? `<img class="signal-token-icon" src="${sig.image}" alt="" onerror="this.style.display='none'">` : ''}
          <div>
            <a class="signal-token-symbol" href="${href}" target="_blank" rel="noopener">${sig.symbol || '?'}</a>
            <div class="signal-token-name">${sig.name || ''}</div>
          </div>
        </div>
        <div class="signal-card-price">
          <div class="signal-price-val">${fmtPrice(sig.price)}</div>
          <div class="signal-mcap-rank">#${sig.marketCapRank || '-'} · ${fmtUsd(sig.marketCap)}</div>
        </div>
      </div>

      ${lifecycleBar}

      <div class="signal-card-score">
        <div class="score-main">
          <div class="score-circle" style="border-color:${scoreColor};">
            <span class="score-num" style="color:${scoreColor};">${sc.composite}</span>
          </div>
          <div class="score-label">
            <span class="signal-label" style="color:${scoreColor};">${signal.icon} ${signal.labelCn}</span>
            <span class="signal-desc">${signal.desc}</span>
          </div>
        </div>
        <div class="score-subs">
          ${scoreBar('动量', sc.momentum)}
          ${scoreBar('趋势一致性', sc.consistency)}
          ${scoreBar('成交量', sc.volume)}
          ${scoreBar('市值位置', sc.marketPosition)}
        </div>
      </div>

      <div class="signal-card-changes">
        ${changeTag('1h', ch.h1)}
        ${changeTag('24h', ch.h24)}
        ${changeTag('7d', ch.d7)}
        ${changeTag('30d', ch.d30)}
      </div>

      <div class="signal-card-bottom">
        <div class="signal-bb-ratio">
          <span class="bb-label">多空比</span>
          <div class="bb-bar">
            <div class="bb-bull" style="width:${bullPct}%;"></div>
            <div class="bb-bear" style="width:${bearPct}%;"></div>
          </div>
          <span class="bb-text">多 ${bullPct}% / 空 ${bearPct}%</span>
        </div>
        <div class="signal-badges">${fomoBadge}${fmBadge}</div>
        <div class="signal-vol-info">24h量 ${fmtUsd(sig.volume24h)}</div>
      </div>
      <div class="sig-strat-mount">${renderSignalStrategyStrip(sig, stratEntry, expanded)}</div>
    </article>`;
}

// Tab 切换
document.getElementById('signalTabs').addEventListener('click', (e) => {
  const btn = e.target.closest('.tab-btn');
  if (!btn) return;
  document.querySelectorAll('#signalTabs .tab-btn').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
  const filter = btn.dataset.filter || 'all';
  const stage = btn.dataset.stage || '';
  currentSignalType = '';
  currentStrategyDir = '';
  loadOwnSignals(filter, stage);
});

document.getElementById('signalStratFilters').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-strat-dir]');
  if (!btn) return;
  onStrategyDirClick(btn.dataset.stratDir);
});

document.getElementById('signalCards').addEventListener('click', (e) => {
  const loadBtn = e.target.closest('[data-sig-load]');
  if (loadBtn) {
    e.preventDefault();
    e.stopPropagation();
    loadOneSignalStrategy(loadBtn.dataset.sigLoad, true);
    return;
  }
  const exp = e.target.closest('[data-sig-expand]');
  if (exp) {
    e.preventDefault();
    e.stopPropagation();
    toggleSignalStrategyDetails(exp.dataset.sigExpand);
  }
});

function updateTimestamp() {
  const now = new Date().toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false });
  document.getElementById('lastUpdate').textContent = '更新于 ' + now;
}

function refreshAll(force = false) {
  fetchCoinGeckoPrices();
  loadEmaStrategy(force);
  loadScalpBoard(force, true);
  fetchOverview();
  runPageJobs(force);
  loadPb80({ force, symbols: Object.values(getStrategySymbolMap()) }).catch(() => {});
  loadHlSmartMoney().catch(() => {});
}

document.getElementById('refreshBtn').addEventListener('click', () => {
  lastSignalData = null; // 强制刷新信号
  refreshAll(true);
  loadRadar(true).catch(() => {});
});

initEmaNotifyUi();
initTempPairUi();
initTradeAdviceUi();
initRadar();
setPb80Repaint(() => {
  if (lastEmaBoard) renderEmaCards(lastEmaBoard);
  updateOverview();
});
// 只在对应分页打开时才拉，首页不为它们等
pageJob('radar', 180000, loadValuescanData);
pageJob('radar', 300000, () => loadOwnSignals());
pageJob('radar', 300000, loadReversalSignals);
pageJob('radar', 300000, loadBottomReversalSignals);
pageJob('coin', 300000, loadMarketSignals);
pageJob('money', 60000, fetchGoldPrice);
pageJob('study', 60000, () => window.loadCreatorStudy?.());
onPage((page, arg) => {
  if (page === 'home') updateOverview();
  if (page === 'coin') {
    coinView = (arg || coinView).toUpperCase();
    renderCoinPage();
  }
});
updateOverview({ symbols: getStrategySymbolMap(), scalpCoins: Object.keys(SCALP_SYMBOLS) });
initOverview();
setTimeout(() => { // 等本文件下面的 let 都初始化完
  initPages();
  refreshAll();
}, 0);
setInterval(() => {
  loadPb80({ force: false, symbols: Object.values(getStrategySymbolMap()) }).catch(() => {});
}, 180000);
setInterval(() => { loadHlSmartMoney().catch(() => {}); }, 120000);
setInterval(fetchCoinGeckoPrices, 30000);
setInterval(fetchOverview, 60000);
setInterval(() => loadEmaStrategy(false), 60000);
setInterval(() => loadScalpBoard(false, false), 20000);
setInterval(() => loadScalpBoard(false, true), 75000);

// ============================================================
//  涨势反转信号
// ============================================================

let lastReversalData = null;

/**
 * 格式化数字为简短显示
 */
function fmtShort(n) {
  if (n == null || isNaN(n)) return '--';
  if (Math.abs(n) >= 1e9) return (n / 1e9).toFixed(2) + 'B';
  if (Math.abs(n) >= 1e6) return (n / 1e6).toFixed(2) + 'M';
  if (Math.abs(n) >= 1e3) return (n / 1e3).toFixed(2) + 'K';
  if (Math.abs(n) >= 1) return n.toFixed(4);
  return n.toFixed(8);
}

/**
 * 渲染单张反转卡片
 */
function renderReversalCard(sig) {
  const r = sig.reversal;
  if (!r) return '';

  const h1Class = sig.changes.h1 > 0 ? 'up' : (sig.changes.h1 < 0 ? 'down' : 'flat');
  const h24Class = sig.changes.h24 > 0 ? 'up' : (sig.changes.h24 < 0 ? 'down' : 'flat');
  const d7Class = sig.changes.d7 > 0 ? 'up' : (sig.changes.d7 < 0 ? 'down' : 'flat');

  // EMA 状态: 死叉后 EMA5 < EMA21, 但 EMA21 > EMA56
  const ema5Class = r.ema5 < r.ema21 ? 'reversal-ema-val-crossed' : 'reversal-ema-val-above';
  const ema21Class = r.ema21 > r.ema56 ? 'reversal-ema-val-above' : 'reversal-ema-val-crossed';

  return `
    <div class="reversal-card">
      <div class="reversal-card-head">
        <div>
          <div class="reversal-card-symbol">${sig.symbol}</div>
          <div class="reversal-card-name">${sig.name || ''}</div>
        </div>
        <div class="reversal-strength" title="反转强度 (0-100)">
          <span class="reversal-strength-num">${r.strength}</span>
          <span class="reversal-strength-label">强度</span>
        </div>
      </div>

      <div class="reversal-ema-row">
        <div class="reversal-ema-item">
          <div class="reversal-ema-name">EMA5</div>
          <div class="reversal-ema-val ${ema5Class}">$${fmtShort(r.ema5)}</div>
        </div>
        <div class="reversal-ema-item">
          <div class="reversal-ema-name">EMA21</div>
          <div class="reversal-ema-val ${ema21Class}">$${fmtShort(r.ema21)}</div>
        </div>
        <div class="reversal-ema-item">
          <div class="reversal-ema-name">EMA56</div>
          <div class="reversal-ema-val">$${fmtShort(r.ema56)}</div>
        </div>
      </div>

      <div class="reversal-row">
        <span class="reversal-label">死叉幅度</span>
        <span class="reversal-value reversal-value-down">${fmtPct(-r.crossGap)}</span>
      </div>
      <div class="reversal-row">
        <span class="reversal-label">死叉发生</span>
        <span class="reversal-value">${r.crossedAgoHours === 0 ? '刚刚' : r.crossedAgoHours + 'h 前'}</span>
      </div>
      <div class="reversal-row">
        <span class="reversal-label">距峰值回落</span>
        <span class="reversal-value reversal-value-down">${fmtPct(-r.drawdownFromPeak)}</span>
      </div>
      <div class="reversal-row">
        <span class="reversal-label">7日峰值</span>
        <span class="reversal-value">$${fmtShort(r.peakPrice)}</span>
      </div>
      <div class="reversal-row">
        <span class="reversal-label">当前价</span>
        <span class="reversal-value">$${fmtShort(sig.price)}</span>
      </div>
      <div class="reversal-row">
        <span class="reversal-label">市值</span>
        <span class="reversal-value">$${fmtShort(sig.marketCap)} (排名 ${sig.marketCapRank || '--'})</span>
      </div>

      <div class="reversal-footer">
        <span class="reversal-price-change ${h1Class}">1h ${fmtPct(sig.changes.h1)}</span>
        <span class="reversal-price-change ${h24Class}">24h ${fmtPct(sig.changes.h24)}</span>
        <span class="reversal-price-change ${d7Class}">7d ${fmtPct(sig.changes.d7)}</span>
      </div>
    </div>
  `;
}

/**
 * 加载涨势反转信号
 */
async function loadReversalSignals() {
  const cardsEl = document.getElementById('reversalCards');
  if (!cardsEl) return;

  try {
    const data = await fetchJSON('/api/signals?filter=reversal');
    lastReversalData = data;

    if (data.scanning && !data.summary) {
      const label = data.progress?.label || '正在扫描 1h EMA 死叉信号';
      cardsEl.innerHTML = `<div class="loading">${label}...</div>`;
      scheduleRetry(() => loadReversalSignals(), 'reversal');
      return;
    }
    if (data.scanning) scheduleRetry(() => loadReversalSignals(), 'reversal');

    if (data.error) {
      cardsEl.innerHTML = `<div class="empty">反转信号错误: ${data.error}</div>`;
      return;
    }

    if (!data.signals || !data.signals.length) {
      cardsEl.innerHTML = '<div class="empty">当前没有检测到涨势反转信号 — 市场普遍处于健康状态 ✨</div>';
      return;
    }

    cardsEl.innerHTML = data.signals.map(renderReversalCard).join('');
  } catch (e) {
    cardsEl.innerHTML = `<div class="empty">反转信号加载失败: ${e.message}</div>`;
  }
}

// ============================================================
//  跌势反转信号 (Bottom Reversal)
// ============================================================

let lastBottomReversalData = null;

/**
 * 渲染单张跌势反转卡片
 */
function renderBottomReversalCard(sig) {
  const r = sig.bottomReversal;
  if (!r) return '';

  const h1Class = sig.changes.h1 > 0 ? 'up' : (sig.changes.h1 < 0 ? 'down' : 'flat');
  const h24Class = sig.changes.h24 > 0 ? 'up' : (sig.changes.h24 < 0 ? 'down' : 'flat');
  const d7Class = sig.changes.d7 > 0 ? 'up' : (sig.changes.d7 < 0 ? 'down' : 'flat');

  // EMA 状态: 金叉后 EMA5 > EMA21, 但 EMA21 < EMA56
  // 在跌势反转 section 中: crossed = 金叉上穿 (绿色), above = 仍在下方 (红色)
  const ema5Class = r.ema5 > r.ema21 ? 'reversal-ema-val-crossed' : 'reversal-ema-val-above';
  const ema21Class = r.ema21 < r.ema56 ? 'reversal-ema-val-above' : 'reversal-ema-val-crossed';

  return `
    <div class="reversal-card">
      <div class="reversal-card-head">
        <div>
          <div class="reversal-card-symbol">${sig.symbol}</div>
          <div class="reversal-card-name">${sig.name || ''}</div>
        </div>
        <div class="reversal-strength" title="反转强度 (0-100)">
          <span class="reversal-strength-num">${r.strength}</span>
          <span class="reversal-strength-label">强度</span>
        </div>
      </div>

      <div class="reversal-ema-row">
        <div class="reversal-ema-item">
          <div class="reversal-ema-name">EMA5</div>
          <div class="reversal-ema-val ${ema5Class}">$${fmtShort(r.ema5)}</div>
        </div>
        <div class="reversal-ema-item">
          <div class="reversal-ema-name">EMA21</div>
          <div class="reversal-ema-val ${ema21Class}">$${fmtShort(r.ema21)}</div>
        </div>
        <div class="reversal-ema-item">
          <div class="reversal-ema-name">EMA56</div>
          <div class="reversal-ema-val">$${fmtShort(r.ema56)}</div>
        </div>
      </div>

      <div class="reversal-row">
        <span class="reversal-label">金叉幅度</span>
        <span class="reversal-value reversal-value-up">${fmtPct(r.crossGap)}</span>
      </div>
      <div class="reversal-row">
        <span class="reversal-label">金叉发生</span>
        <span class="reversal-value">${r.crossedAgoHours === 0 ? '刚刚' : r.crossedAgoHours + 'h 前'}</span>
      </div>
      <div class="reversal-row">
        <span class="reversal-label">距谷底反弹</span>
        <span class="reversal-value reversal-value-up">${fmtPct(r.bounceFromTrough)}</span>
      </div>
      <div class="reversal-row">
        <span class="reversal-label">7日谷底</span>
        <span class="reversal-value">$${fmtShort(r.troughPrice)}</span>
      </div>
      <div class="reversal-row">
        <span class="reversal-label">当前价</span>
        <span class="reversal-value">$${fmtShort(sig.price)}</span>
      </div>
      <div class="reversal-row">
        <span class="reversal-label">市值</span>
        <span class="reversal-value">$${fmtShort(sig.marketCap)} (排名 ${sig.marketCapRank || '--'})</span>
      </div>

      <div class="reversal-footer">
        <span class="reversal-price-change ${h1Class}">1h ${fmtPct(sig.changes.h1)}</span>
        <span class="reversal-price-change ${h24Class}">24h ${fmtPct(sig.changes.h24)}</span>
        <span class="reversal-price-change ${d7Class}">7d ${fmtPct(sig.changes.d7)}</span>
      </div>
    </div>
  `;
}

/**
 * 加载跌势反转信号
 */
async function loadBottomReversalSignals() {
  const cardsEl = document.getElementById('bottomReversalCards');
  if (!cardsEl) return;

  try {
    const data = await fetchJSON('/api/signals?filter=bottomReversal');
    lastBottomReversalData = data;

    if (data.scanning && !data.summary) {
      const label = data.progress?.label || '正在扫描 1h EMA 金叉信号';
      cardsEl.innerHTML = `<div class="loading">${label}...</div>`;
      scheduleRetry(() => loadBottomReversalSignals(), 'bottom');
      return;
    }
    if (data.scanning) scheduleRetry(() => loadBottomReversalSignals(), 'bottom');

    if (data.error) {
      cardsEl.innerHTML = `<div class="empty">跌势反转信号错误: ${data.error}</div>`;
      return;
    }

    if (!data.signals || !data.signals.length) {
      cardsEl.innerHTML = '<div class="empty">当前没有检测到跌势反转信号 — 市场尚未出现底部金叉 📊</div>';
      return;
    }

    cardsEl.innerHTML = data.signals.map(renderBottomReversalCard).join('');
  } catch (e) {
    cardsEl.innerHTML = `<div class="empty">跌势反转信号加载失败: ${e.message}</div>`;
  }
}
