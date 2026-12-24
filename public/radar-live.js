/**
 * 异动雷达页面栏。浏览器直连币安 U 本位，历史从 K 线回补，不依赖定时扫描。
 * 独立栏：不写进共振 / 开仓资格 / 通知。
 */
import {
  BAR_MS, TYPES, episodes, features, normalMove, parseBars, trackRecord,
} from './radar-core.js';
import { updateOverview } from './overview.js';

const FAPI = 'https://fapi.binance.com';
const TOP_N = 80;
const MIN_QUOTE_VOL = 10e6;
const LIMIT = 499;              // K 线 499 根以内权重最低
const SETTLE_MS = 75 * 1000;    // 收盘后等 OI 快照落库
const SHOW_MS = 24 * 3600 * 1000;
const FUNDING_HOT = 0.0005;     // 单期 0.05%
const EXCLUDE = new Set([
  'USDCUSDT', 'FDUSDUSDT', 'TUSDUSDT', 'USDPUSDT', 'USD1USDT', 'EURUSDT', 'BUSDUSDT', 'BTCDOMUSDT',
]);

const state = {
  eps: [], record: null, loadedBar: 0, scanned: 0, failed: 0, noOi: 0,
  funding: new Map(), universe: null, universeAt: 0, filter: 'all', strong: true,
};
let busy = false;

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[c]));
const coinOf = (s) => s.replace(/USDT$/, '');
const pct = (v, d = 1) => (Number.isFinite(v) ? `${v > 0 ? '+' : ''}${(v * 100).toFixed(d)}%` : '--');
const tone = (v) => (v > 0 ? 'up' : v < 0 ? 'down' : '');

function px(n) {
  if (!Number.isFinite(n)) return '--';
  if (n >= 1000) return n.toFixed(1);
  if (n >= 1) return n.toFixed(3);
  return n.toPrecision(4);
}

function usd(n) {
  const a = Math.abs(n);
  const s = n < 0 ? '−' : '+';
  if (a >= 1e6) return `${s}$${(a / 1e6).toFixed(1)}M`;
  return `${s}$${(a / 1e3).toFixed(0)}K`;
}

function clock(t) {
  return new Date(t).toLocaleString('zh-CN', {
    timeZone: 'Asia/Shanghai', hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  });
}

function ago(t) {
  const m = Math.max(0, Math.round((Date.now() - t) / 60000));
  if (m < 60) return `${m} 分钟前`;
  return `${Math.floor(m / 60)} 小时 ${m % 60} 分前`;
}

async function getJson(path) {
  for (let i = 0; ; i++) {
    const res = await fetch(FAPI + path, { signal: AbortSignal.timeout(15000) });
    if (res.ok) return res.json();
    // 限频就停手，不硬重试，避免把 IP 打进封禁
    if (res.status === 429 || res.status === 418) throw Object.assign(new Error('币安限频'), { limited: true });
    if (i >= 1) throw new Error(`HTTP ${res.status}`);
    await new Promise((r) => setTimeout(r, 800));
  }
}

async function loadUniverse() {
  if (!state.universe || Date.now() - state.universeAt > 6 * 3600 * 1000) {
    const info = await getJson('/fapi/v1/exchangeInfo');
    state.universe = new Set(info.symbols.filter((s) => s.status === 'TRADING'
      && s.contractType === 'PERPETUAL' && s.quoteAsset === 'USDT' && s.underlyingType === 'COIN'
      && !(s.underlyingSubType || []).includes('TradFi') && !EXCLUDE.has(s.symbol)).map((s) => s.symbol));
    state.universeAt = Date.now();
  }
  const [tickers, premium] = await Promise.all([
    getJson('/fapi/v1/ticker/24hr'),
    getJson('/fapi/v1/premiumIndex').catch(() => []),
  ]);
  state.funding = new Map(premium.map((p) => [p.symbol, +p.lastFundingRate]));
  const top = tickers
    .filter((t) => state.universe.has(t.symbol) && +t.quoteVolume >= MIN_QUOTE_VOL)
    .sort((a, b) => b.quoteVolume - a.quoteVolume)
    .slice(0, TOP_N)
    .map((t) => t.symbol);
  return ['BTCUSDT', ...top.filter((s) => s !== 'BTCUSDT')];
}

async function readSymbol(symbol) {
  const [raw, oi] = await Promise.all([
    getJson(`/fapi/v1/klines?symbol=${symbol}&interval=15m&limit=${LIMIT}`),
    getJson(`/futures/data/openInterestHist?symbol=${symbol}&period=15m&limit=${LIMIT}`),
  ]);
  const bars = parseBars(raw);
  return { bars, feats: features(bars, oi) };
}

function flags(ep) {
  const out = [];
  if (ep.withBtc) out.push(['跟随大盘', '同一时间 BTC 也在同向大幅波动，不是这个币自己的事']);
  if (ep.side > 0 && ep.d24 > 0.15) out.push(['触发前已大涨', `触发时 24h 已 ${pct(ep.d24)}，追进去的位置不好`]);
  if (ep.side < 0 && ep.d24 < -0.15) out.push(['触发前已大跌', `触发时 24h 已 ${pct(ep.d24)}`]);
  const f = state.funding.get(ep.symbol);
  if (f >= FUNDING_HOT) out.push([`多头付费 ${pct(f, 3)}`, '当前资金费率偏高，多头拥挤']);
  if (f <= -FUNDING_HOT) out.push([`空头付费 ${pct(f, 3)}`, '当前资金费率偏负，空头拥挤']);
  return out;
}

function rowHtml(ep) {
  const type = TYPES[ep.type];
  const cls = ep.side > 0 ? 'long' : ep.side < 0 ? 'short' : 'watch';
  const fl = flags(ep).map(([t, tip]) => `<span class="radar-flag" title="${esc(tip)}">${esc(t)}</span>`).join('');
  return `<article class="radar-row${ep.active ? ' is-active' : ''}">
    <div class="radar-row-h">
      <a class="radar-sym" href="https://www.binance.com/zh-CN/futures/${esc(ep.symbol)}" target="_blank" rel="noopener">${esc(coinOf(ep.symbol))}</a>
      <span class="strategy-tag ${cls}" title="${esc(type.text)}">${type.label}${ep.strong ? ' · 强' : ''}</span>
      ${ep.hits > 1 ? `<span class="radar-hits" title="这一段里反复触发的次数">×${ep.hits}</span>` : ''}
      <span class="radar-now ${tone(ep.now)}" title="现价相对首次触发价">${pct(ep.now)}</span>
    </div>
    <p class="radar-when">首次 ${esc(clock(ep.t))}（${esc(ago(ep.t))}）@ ${esc(px(ep.price))} · 之后最高 ${pct(ep.maxUp)} / 最低 ${pct(ep.maxDn)}</p>
    <p class="radar-meter">触发时 1h：价 ${pct(ep.r4)} · 成交 ${ep.rv.toFixed(1)}× · 主动净买 ${usd(ep.net)} · 持仓 ${pct(ep.o4)}</p>
    ${fl ? `<div class="radar-flags">${fl}</div>` : ''}
  </article>`;
}

function recordHtml() {
  if (!state.record) return '';
  const cells = Object.entries(state.record).map(([k, r]) => {
    const body = r.n < 5
      ? `样本 ${r.n}，太少`
      : `${r.n} 次 · 波动 ${r.moveX.toFixed(1)}×${r.follow == null ? '' : ` · 顺方向 ${Math.round(r.follow * 100)}%`}`;
    return `<div class="radar-rec"><b>${TYPES[k].label}</b><span>${body}</span></div>`;
  }).join('');
  return `<div class="radar-recs">${cells}</div>
    <p class="radar-note">近 3 天触发满 4 小时的实际结果。「波动」是触发后 4 小时涨跌幅相对该币平时的倍数；「顺方向」在 50% 上下就说明它不能当方向信号用。</p>`;
}

function paint() {
  const list = $('radarList');
  if (!list) return;
  const recent = state.eps.filter((e) => Date.now() - e.lastT < SHOW_MS && (!state.strong || e.strong));
  const count = (k) => (k === 'all' ? recent.length : recent.filter((e) => e.type === k).length);
  $('radarTabs').innerHTML = [['all', '全部'], ...Object.entries(TYPES).map(([k, v]) => [k, v.label])]
    .map(([k, label]) => `<button type="button" class="tab-btn${state.filter === k ? ' active' : ''}" data-radar="${k}">${label} ${count(k)}</button>`)
    .join('') + `<button type="button" class="tab-btn${state.strong ? ' active' : ''}" data-radar-strong>只看强</button>`;
  const shown = recent
    .filter((e) => state.filter === 'all' || e.type === state.filter)
    .sort((a, b) => b.active - a.active || b.t - a.t);
  const act = shown.filter((e) => e.active);
  const old = shown.filter((e) => !e.active);
  list.innerHTML = `
    <div class="panel"><div class="panel-header"><h2>进行中</h2><span class="panel-count">${act.length}</span></div>
      <div class="panel-body">${act.map(rowHtml).join('') || '<div class="empty">最近 4 小时没有触发</div>'}</div></div>
    <div class="panel"><div class="panel-header"><h2>24 小时内已过</h2><span class="panel-count">${old.length}</span></div>
      <div class="panel-body">${old.map(rowHtml).join('') || '<div class="empty">没有</div>'}</div></div>`;
  $('radarRecord').innerHTML = recordHtml();
  updateOverview({ radar: state.eps });
}

/** 只在出现新的已收盘 15m K 后才重新拉一轮 */
export async function loadRadar(force = false) {
  const list = $('radarList');
  if (!list || busy) return;
  const bar = Math.floor((Date.now() - SETTLE_MS) / BAR_MS);
  if (!force && bar === state.loadedBar) { if (state.record) paint(); return; }
  busy = true;
  const badge = $('radarBadge');
  try {
    badge.textContent = '正在读合约名单…';
    const symbols = await loadUniverse();
    const eps = [];
    const normals = {};
    let btcFeat = null;
    let done = 0;
    let failed = 0;
    let noOi = 0;
    let limited = false;
    const one = async (symbol) => {
      try {
        const { bars, feats } = await readSymbol(symbol);
        if (symbol === 'BTCUSDT') btcFeat = new Map(feats.map((x) => [x.t, x]));
        if (feats.length && feats.every((x) => x.oz == null)) noOi += 1;
        normals[symbol] = normalMove(bars);
        eps.push(...episodes(symbol, bars, feats, btcFeat));
      } catch (e) {
        failed += 1;
        if (e.limited) limited = true;
      }
      done += 1;
      badge.textContent = `扫描中 ${done}/${symbols.length}`;
    };
    await one(symbols[0]);
    let next = 1;
    await Promise.all(Array.from({ length: 4 }, async () => {
      while (next < symbols.length && !limited) await one(symbols[next++]);
    }));
    if (limited || failed > symbols.length / 2) {
      // 半套数据会让人误以为市场很安静，宁可保留上一轮
      badge.textContent = limited ? '币安限频，稍后重试' : '多数币没拉到，稍后重试';
      if (!state.record) {
        list.innerHTML = '<div class="empty">这一轮数据不完整，没有显示。</div>';
        updateOverview({ radarNote: badge.textContent });
      }
      return;
    }
    Object.assign(state, {
      eps, record: trackRecord(eps, normals), loadedBar: bar, scanned: symbols.length - failed, failed, noOi,
    });
    paint();
    badge.textContent = `${state.scanned} 个合约 · ${clock(bar * BAR_MS)} 收盘`
      + (failed ? ` · ${failed} 个失败` : '') + (noOi ? ` · ${noOi} 个缺持仓数据` : '');
  } catch (e) {
    badge.textContent = e.limited ? '币安限频，稍后重试' : '这轮没读到';
    if (!state.record) {
      list.innerHTML = `<div class="empty">异动雷达加载失败：${esc(e.message)}</div>`;
      updateOverview({ radarNote: badge.textContent });
    }
  } finally {
    busy = false;
  }
}

export function initRadar() {
  const tabs = $('radarTabs');
  if (!tabs) return;
  tabs.addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;
    if (btn.dataset.radar) state.filter = btn.dataset.radar;
    else state.strong = !state.strong;
    paint();
  });
  // 让出首屏给价格和策略卡
  setTimeout(() => loadRadar().catch(() => {}), 4000);
  setInterval(() => loadRadar().catch(() => {}), 60000);
}
