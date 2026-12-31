/**
 * 异动雷达页面栏。浏览器直连币安 U 本位，历史从 K 线回补，不依赖定时扫描。
 * 独立栏：不写进共振 / 开仓资格 / 通知。
 */
import { fold } from './fold.js';
import { coinLink } from './coin-link.js';
import {
  BAR_MS, KLINES, TYPES, adviceOf, episodes, features, freshRecord, mergeRows, normalMove, parseBars, trackRecord,
  ENTER_MS, FINE_MS, fineFeatures,
} from './radar-core.js';
import { currentPage, pageJob } from './pages.js';
import { backtestLine, backtestTag } from './backtest.js';
import { doneRow, doneSum, endedToday, holdLine, setDone } from './done.js';
import { allTickers, contractInfo } from './fapi-shared.js';
import { stripHtml, watchStrips } from './tf-strip.js';
import { updateOverview } from './overview.js';
import { initReversal, updateReversal } from './reversal-live.js';
import { initAiSignals, updateAiSignals } from './ai-signal-live.js';
import { GROUPS, valuescanRows } from './valuescan-live.js';

const FAPI = 'https://fapi.binance.com';
const TOP_N = 80;
const MIN_QUOTE_VOL = 10e6;
const LIMIT = 499;              // 持仓量最多给 500 条，雷达只用这一段
const SETTLE_MS = 75 * 1000;    // 收盘后等 OI 快照落库
const FINE_SETTLE = 100 * 1000; // 5 分钟的快照稍慢一点
const SHOW_MS = 24 * 3600 * 1000;
const FUNDING_HOT = 0.0005;     // 单期 0.05%
const EXCLUDE = new Set([
  'USDCUSDT', 'FDUSDUSDT', 'TUSDUSDT', 'USDPUSDT', 'USD1USDT', 'EURUSDT', 'BUSDUSDT', 'BTCDOMUSDT',
]);

const state = {
  old: 0, eps: [], record: null, loadedBar: 0, scanned: 0, failed: 0, noOi: 0,
  funding: new Map(), universe: null, universeAt: 0, filter: 'all', strong: true, vs: null,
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
    const info = await contractInfo();
    state.universe = new Set(info.symbols.filter((s) => s.status === 'TRADING'
      && s.contractType === 'PERPETUAL' && s.quoteAsset === 'USDT' && s.underlyingType === 'COIN'
      && !(s.underlyingSubType || []).includes('TradFi') && !EXCLUDE.has(s.symbol)).map((s) => s.symbol));
    state.universeAt = Date.now();
  }
  const [tickers, premium] = await Promise.all([
    allTickers(),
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

// 上次读到的存在本机：同一根 15 分钟里重开直接用，隔了几根就只补那几根。
// 整段重读一次约 4 MB、用掉币安每分钟限额的两成，不能每次都来
const CACHE = 'cd-radar-v1';
const CACHE_URL = '/__radar';
const MAX_GAP = 90; // 补的根数不到 100 时，请求权重最低
let kept = new Map();
// 5 分钟的那份单独存：symbol -> { k: 精简后的 K 线, oi }，约 41 小时
const FINE_URL = '/__radar5';
let fine = new Map();
let fineBar = 0;
let base = new Map(); // 15 分钟那套算好的，5 分钟更新时不重算

async function restore() {
  try {
    const hit = await (await caches.open(CACHE)).match(CACHE_URL);
    const saved = hit && await hit.json();
    return saved ? { bar: saved.bar, rows: new Map(saved.rows) } : { bar: 0, rows: new Map() };
  } catch { return { bar: 0, rows: new Map() }; }
}
async function keep(bar) {
  const rows = [...kept];
  try {
    await (await caches.open(CACHE)).put(CACHE_URL, new Response(JSON.stringify({ bar, rows })));
  } catch { /* 隐私模式或空间不够：下次重新读 */ }
}

async function fetchRows(symbol, klines, ois) {
  const [raw, oi] = await Promise.all([
    getJson(`/fapi/v1/klines?symbol=${symbol}&interval=15m&limit=${klines}`),
    getJson(`/futures/data/openInterestHist?symbol=${symbol}&period=15m&limit=${ois}`),
  ]);
  // 只留此刻已收盘的，否则存下来再用时，没走完的那根会被当成已收盘
  const now = Date.now();
  return {
    raw: raw.filter((k) => +k[0] + BAR_MS <= now),
    oi: oi.map((r) => ({ timestamp: +r.timestamp, sumOpenInterest: r.sumOpenInterest })),
  };
}

async function fetchSymbol(symbol, old, gap) {
  if (old && gap <= MAX_GAP) {
    const add = await fetchRows(symbol, gap + 3, gap + 4);
    const raw = mergeRows(old.raw, add.raw, (k) => +k[0], KLINES);
    const oi = mergeRows(old.oi, add.oi, (r) => r.timestamp, LIMIT);
    if (raw && oi) return { raw, oi };
  }
  return fetchRows(symbol, KLINES, LIMIT);
}

async function readSymbol(symbol, saved, bar, force) {
  const old = saved.rows.get(symbol);
  const gap = bar - saved.bar;
  const got = old && !gap && !force ? old : await fetchSymbol(symbol, old, gap);
  kept.set(symbol, got);
  return analyze(got);
}

async function restoreFine() {
  try {
    const hit = await (await caches.open(CACHE)).match(FINE_URL);
    const saved = hit && await hit.json();
    if (saved && !fine.size) { fine = new Map(saved.rows); fineBar = saved.bar; }
  } catch { /* 没有就重新读 */ }
}
async function keepFine() {
  try {
    await (await caches.open(CACHE)).put(FINE_URL, new Response(JSON.stringify({ bar: fineBar, rows: [...fine] })));
  } catch { /* 同上 */ }
}

async function fetchFine(symbol, bar) {
  const old = fine.get(symbol);
  const gap = old ? bar - Math.floor(old.k.at(-1)[0] / FINE_MS) - 1 : Infinity;
  const read = async (n) => {
    const [raw, oi] = await Promise.all([
      getJson(`/fapi/v1/klines?symbol=${symbol}&interval=5m&limit=${n}`),
      getJson(`/futures/data/openInterestHist?symbol=${symbol}&period=5m&limit=${n}`),
    ]);
    return {
      k: parseBars(raw, Date.now(), FINE_MS).map((b) => [b.t, b.o, b.h, b.l, b.c, b.q, b.buy]),
      oi: oi.map((r) => [+r.timestamp, +r.sumOpenInterest]),
    };
  };
  if (gap <= MAX_GAP) {
    const add = await read(Math.max(0, gap) + 5);
    const k = mergeRows(old.k, add.k, (r) => r[0], LIMIT, FINE_MS);
    const oi = mergeRows(old.oi, add.oi, (r) => r[0], LIMIT, FINE_MS);
    if (k && oi) return { k, oi };
  }
  return read(LIMIT);
}

/** 用手上的 15 分钟和 5 分钟数据算出全部异动 */
function allEpisodes() {
  const read = (symbol) => {
    const { bars, feats } = base.get(symbol);
    const f = fine.get(symbol);
    const small = f ? f.k.map(([t, o, h, l, c, q, buy]) => ({ t, o, h, l, c, q, buy })) : [];
    return { bars, small, feats: f ? fineFeatures(bars, feats, small, f.oi.map(([timestamp, sumOpenInterest]) => ({ timestamp, sumOpenInterest }))) : feats };
  };
  if (!base.has('BTCUSDT')) return [];
  const btcFeat = new Map(read('BTCUSDT').feats.map((x) => [x.t, x]));
  return [...base.keys()].flatMap((symbol) => {
    const { bars, small, feats } = read(symbol);
    return episodes(symbol, bars, feats, btcFeat, small);
  });
}

const recordOf = (eps) => trackRecord(eps, Object.fromEntries([...base].map(([s, x]) => [s, x.normal])));

/** 两根 15 分钟之间的更新：每个币只补几根 5 分钟，请求很小 */
async function loadFine() {
  const bar = Math.floor((Date.now() - FINE_SETTLE) / FINE_MS);
  if (bar === fineBar && [...base.keys()].every((s) => fine.has(s))) return;
  const symbols = [...base.keys()];
  let next = 0;
  let stop = false;
  await Promise.all(Array.from({ length: 8 }, async () => {
    while (next < symbols.length && !stop) {
      const symbol = symbols[next++];
      try { fine.set(symbol, await fetchFine(symbol, bar)); } catch (e) { if (e.limited) stop = true; }
    }
  }));
  if (stop) return; // 限频：留着上一轮的，下次再补
  for (const s of fine.keys()) if (!base.has(s)) fine.delete(s);
  fineBar = bar;
  const eps = allEpisodes();
  Object.assign(state, { eps, record: recordOf(eps) });
  paint();
  badgeText();
  setTimeout(keepFine, 1000);
}

function badgeText() {
  $('radarBadge').textContent = `${state.scanned} 个合约 · ${clock(Math.max(state.loadedBar * BAR_MS, fineBar * FINE_MS))} 收盘`
    + (state.failed ? ` · ${state.failed} 个失败` : '') + (state.noOi ? ` · ${state.noOi} 个缺持仓数据` : '');
}

function analyze({ raw, oi }) {
  const long = parseBars(raw);
  const bars = long.slice(1 - LIMIT);
  return { long, bars, feats: features(bars, oi) };
}

function flags(ep) {
  const out = [];
  if (ep.withBtc) out.push(['跟随大盘', 'BTC 最近 4 小时也在同向走。检验里这类触发后更容易走回头路']);
  if (ep.late) out.push([ep.side > 0 ? '买盘已持续 4 小时' : '卖盘已持续 4 小时', '同方向的主动单早就开始了，触发时已经走了一段']);
  if (ep.side > 0 && ep.d24 > 0.15) out.push(['触发前已大涨', `触发时 24h 已 ${pct(ep.d24)}，追进去的位置不好`]);
  if (ep.side < 0 && ep.d24 < -0.15) out.push(['触发前已大跌', `触发时 24h 已 ${pct(ep.d24)}`]);
  const f = state.funding.get(ep.symbol);
  if (f >= FUNDING_HOT) out.push([`多头付费 ${pct(f, 3)}`, '当前资金费率偏高，多头拥挤']);
  if (f <= -FUNDING_HOT) out.push([`空头付费 ${pct(f, 3)}`, '当前资金费率偏负，空头拥挤']);
  return out;
}

const isOpen = (ep) => ep.plan?.state === 'open';
const isDone = (ep) => Boolean(ep.plan && ep.plan.state !== 'open');
const PLAN_END = { stop: '止损', time: '满 12 小时' };
const asDone = (e) => ({ symbol: e.symbol, side: e.side, at: e.t, ...e.plan, end: PLAN_END[e.plan.state] });
const planName = (ep) => (ep.side > 0 ? '异动试多' : '异动试空');

function adviceHtml(ep) {
  const a = adviceOf(ep);
  const p = ep.plan;
  const line = p ? `${isOpen(ep) ? holdLine({ ...p, side: ep.side }) : ''}<p class="radar-when">${isOpen(ep) ? '' : `进场 ${esc(px(p.entry))} · `}止损 ${esc(px(p.stop))} · ${p.state === 'open' ? `最晚 ${esc(clock(p.until))} 平掉` : `出场 ${esc(px(p.exit))}`} · 盈亏 <span class="${tone(p.move)}">${pct(p.move)}</span></p>` : '';
  return `<p class="radar-advice"><strong>建议</strong><span class="strategy-tag ${a.dir || 'watch'}">${esc(a.text)}</span>${p ? backtestTag(planName(ep)) : ''}<span>${esc(a.why)}</span></p>${line}`;
}

function rowHtml(ep) {
  const type = TYPES[ep.type];
  const fl = (ep.fresh ? '<span class="radar-flag is-fresh" title="BTC 没有同向带动，同方向的主动单也是刚开始">独立启动</span>' : '')
    + flags(ep).map(([t, tip]) => `<span class="radar-flag" title="${esc(tip)}">${esc(t)}</span>`).join('');
  return `<article class="radar-row${ep.active ? ' is-active' : ''}">
    <div class="radar-row-h">
      ${coinLink(ep.symbol, 'radar-sym')}
      <span class="strategy-tag watch" title="${esc(type.text)}">${type.label}${ep.strong ? ' · 强' : ''}</span>
      ${ep.hits > 1 ? `<span class="radar-hits" title="这一段里反复触发的次数">×${ep.hits}</span>` : ''}
      <span class="radar-now ${tone(ep.now)}" title="现价相对首次触发价">${pct(ep.now)}</span>
    </div>
    ${adviceHtml(ep)}
    ${stripHtml(ep.symbol)}
    <p class="radar-when">首次 ${esc(clock(ep.t))}（${esc(ago(ep.t))}）@ ${esc(px(ep.price))} · 之后最高 ${pct(ep.maxUp)} / 最低 ${pct(ep.maxDn)}</p>
    <p class="radar-meter">触发时 1h：价 ${pct(ep.r4)} · 成交 ${ep.rv.toFixed(1)}× · 主动净买 ${usd(ep.net)} · 持仓 ${pct(ep.o4)}</p>
    ${fl ? `<div class="radar-flags">${fl}</div>` : ''}
  </article>`;
}

/** 24 小时内的雷达异动，和 ValueScan 免费榜现在还在追踪的币，有哪些是同一个 */
function overlapHtml() {
  if (!state.vs) return '';
  const rows = [];
  for (const r of state.vs) {
    const eps = state.eps.filter((e) => [`${r.coin}USDT`, `1000${r.coin}USDT`].includes(e.symbol) && Date.now() - e.lastT < SHOW_MS);
    if (!eps.length) continue;
    const ep = eps.sort((a, b) => b.t - a.t)[0];
    const g = GROUPS.find((x) => r.groups.includes(x.id));
    if (g) rows.push({ r, ep, g });
  }
  const note = '<p class="radar-note">重复不等于更可信：检验 11/28 到 12/26 的数据，雷达上涨类异动出现前 4 小时内 ValueScan 也推过异动看涨的有 65 次，12 小时后继续涨的占 29%；ValueScan 没推过的 683 次占 44%。两边都亮更像已经热起来了，别因此加仓。</p>';
  if (!rows.length) return `<div class="radar-both"><h3>和 ValueScan 重复的币</h3><p>现在没有。</p></div>`;
  const items = rows.sort((a, b) => b.ep.t - a.ep.t).map(({ r, ep, g }) => {
    const side = ep.side > 0 ? 'long' : ep.side < 0 ? 'short' : '';
    const match = !side ? '雷达没有方向' : side === g.dir ? '方向相同' : '方向相反';
    const first = r.at > 0 && Math.abs(ep.t - r.at) > BAR_MS ? (ep.t < r.at ? '雷达先出现' : 'ValueScan 先出现') : '几乎同时';
    return `<li><strong>${coinLink(ep.symbol, '', r.coin)}</strong><span class="strategy-tag watch">${TYPES[ep.type].label}</span>
      <span>雷达 ${esc(ago(ep.t))}</span><span>ValueScan ${esc(g.name)} ${r.at > 0 ? esc(ago(r.at)) : ''}</span><small>${match} · ${first}</small></li>`;
  }).join('');
  return fold('radar-both', `和 ValueScan 重复的币 <small>${rows.length} 个</small>`, `<div class="radar-both"><ul>${items}</ul>${note}</div>`);
}

function recordHtml() {
  if (!state.record) return '';
  const cells = Object.entries(state.record).map(([k, r]) => {
    const body = r.n < 5
      ? `样本 ${r.n}，太少`
      : `${r.n} 次 · 波动 ${r.moveX.toFixed(1)}×${r.follow == null ? '' : ` · 顺方向 ${Math.round(r.follow * 100)}%`}`;
    return `<div class="radar-rec"><b>${TYPES[k].label}</b><span>${body}</span></div>`;
  }).join('');
  const fr = freshRecord(state.eps);
  const one = (name, x) => `${name} ${x.n} 次${x.n >= 10 ? `，顺方向 ${Math.round(x.follow * 100)}%` : '，样本太少'}`;
  return fold('radar-rec', '近 3 天各类异动的实际结果', `<div class="radar-recs">${cells}</div>
    <p class="radar-note">${one('独立启动', fr.fresh)}；${one('其余', fr.rest)}。</p>
    <p class="radar-note">近 3 天触发满 4 小时的实际结果。「波动」是触发后 4 小时涨跌幅相对该币平时的倍数；「顺方向」在 50% 上下就说明它不能当方向信号用。</p>`);
}

/** 1 小时内没有新的：说清楚是市场安静，不是没更新 */
function quietText(match) {
  const day = state.eps.filter((e) => match(e, state.filter) && Date.now() - e.t < SHOW_MS);
  const last = day.reduce((t, e) => Math.max(t, e.t), 0);
  return `最近 1 小时没有新触发${last ? `，上一次是 ${ago(last)}` : ''}。过去 24 小时一共 ${day.length} 次。每 5 分钟检查一次，有了会出现在这里。`;
}

function paint() {
  const list = $('radarList');
  if (!list) return;
  const recent = state.eps.filter((e) => Date.now() - e.lastT < SHOW_MS && (!state.strong || e.strong || e.plan));
  // 有单子的不管强弱都列；试多 / 试空只数还没结束的
  const match = (e, k) => k === 'all' || (k === 'go_long' ? isOpen(e) && e.side > 0 : k === 'go_short' ? isOpen(e) && e.side < 0 : e.type === k);
  // 结束的单单独一块，不再混在「已过」里
  const ended = endedToday(state.eps.filter(isDone).map(asDone));
  setDone('radar', ended);
  const kept = new Set(ended.map((t) => `${t.symbol}${t.side}${t.at}`));
  const endedEps = state.eps.filter((e) => isDone(e) && kept.has(`${e.symbol}${e.side}${e.t}`));
  const pool = [...new Set([...recent, ...endedEps])];
  const count = (k) => pool.filter((e) => match(e, k)).length;
  $('radarTabs').innerHTML = [['all', '全部'], ['go_long', '试多'], ['go_short', '试空'], ...Object.entries(TYPES).map(([k, v]) => [k, v.label])]
    .map(([k, label]) => `<button type="button" class="tab-btn${state.filter === k ? ' active' : ''}" data-radar="${k}">${label} ${count(k)}</button>`)
    .join('') + `<button type="button" class="tab-btn${state.strong ? ' active' : ''}" data-radar-strong title="有试多 / 试空的始终显示">只看强</button>`;
  const shown = recent
    .filter((e) => match(e, state.filter))
    .sort((a, b) => adviceOf(b).go - adviceOf(a).go || isOpen(b) - isOpen(a) || b.active - a.active || b.fresh - a.fresh || b.t - a.t);
  // 刚触发的单独放最上面，不管强不强都列，免得被一堆持有中的压在下面
  const isNew = (e) => !isDone(e) && Date.now() - e.t <= ENTER_MS;
  const news = state.eps.filter((e) => isNew(e) && match(e, state.filter)).sort((a, b) => adviceOf(b).go - adviceOf(a).go || b.t - a.t);
  const act = shown.filter((e) => !isDone(e) && !isNew(e) && (e.active || isOpen(e)));
  const old = shown.filter((e) => !isDone(e) && !isNew(e) && !e.active && !isOpen(e));
  const done = endedToday(endedEps.filter((e) => match(e, state.filter) || state.filter === (e.side > 0 ? 'go_long' : 'go_short')).map(asDone));
  list.innerHTML = `
    <div class="panel done-panel"><div class="panel-header"><h2>刚触发（1 小时内）</h2><span class="panel-count">${news.length}</span></div>
      <div class="panel-body">${news.length ? `<div class="done-grid">${news.map(rowHtml).join('')}</div>` : `<div class="empty">${quietText(match)}</div>`}</div></div>
    <div class="panel"><div class="panel-header"><h2>持有中 / 4 小时内</h2><span class="panel-count">${act.length}</span></div>
      <div class="panel-body">${act.map(rowHtml).join('') || `<div class="empty">${state.filter.startsWith('go_') ? '现在没有符合的币' : '1 到 4 小时前没有触发'}</div>`}</div></div>
    ${fold('radar-old', `<span class="panel-header"><b>24 小时内已过</b><span class="panel-count">${old.length}</span></span>`,
    `<div class="panel-body">${old.map(rowHtml).join('') || '<div class="empty">没有</div>'}</div>`, 'panel')}
    ${fold('radar-done', `<span class="panel-header"><b>试多 / 试空，24 小时内已结束</b><span class="panel-count">${done.length}</span></span>`,
    `<div class="panel-body">${doneSum(done)}<div class="done-grid">${done.map(doneRow).join('') || '<div class="empty">没有</div>'}</div></div>`, 'panel done-panel')}`;
  $('radarStats').textContent = `试多：${backtestLine('异动试多')}。试空：${backtestLine('异动试空')}。`;
  watchStrips('radarList');
  $('radarBoth').innerHTML = overlapHtml();
  $('radarRecord').innerHTML = recordHtml();
  updateOverview({ radar: state.eps });
}

const BADGES = ['radarBadge', 'aiSignalBadge', 'emaRevBadge', 'hourRevBadge'];
function markOld(bar) {
  document.body.toggleAttribute('data-radar-old', Boolean(bar));
  if (bar) for (const id of BADGES) if ($(id)) $(id).textContent = `先显示 ${clock(bar * BAR_MS)} 的结果，正在更新`;
}

/** 打开页面时先用本机存的那份算一遍，不等网络；超过 12 小时的不用 */
let first = null;
function showSaved() {
  first ||= Promise.all([restore(), restoreFine()]).then(([saved]) => {
    const gap = Math.floor((Date.now() - SETTLE_MS) / BAR_MS) - saved.bar;
    if (state.record || !saved.rows.has('BTCUSDT') || gap > 48) return saved;
    const byCoin = new Map();
    base = new Map();
    for (const symbol of saved.rows.keys()) {
      const { long, bars, feats } = analyze(saved.rows.get(symbol));
      byCoin.set(symbol, long);
      base.set(symbol, { bars, feats, normal: normalMove(bars) });
    }
    const eps = allEpisodes();
    Object.assign(state, { eps, record: recordOf(eps), old: saved.bar });
    paint();
    updateAiSignals(byCoin);
    updateReversal(byCoin);
    markOld(saved.bar);
    return saved;
  }).catch((e) => { console.warn('radar saved', e); return { bar: 0, rows: new Map() }; });
  return first;
}

/** 出现新的已收盘 15 分钟 K 就整轮更新；中间每 5 分钟补一次小的 */
export async function loadRadar(force = false) {
  const list = $('radarList');
  if (!list || busy) return;
  const bar = Math.floor((Date.now() - SETTLE_MS) / BAR_MS);
  if (!force && bar === state.loadedBar) {
    busy = true;
    try {
      const was = fineBar;
      await loadFine();
      if (fineBar === was && state.record) paint();
    } finally { busy = false; }
    return;
  }
  busy = true;
  const badge = $('radarBadge');
  try {
    if (!state.old) badge.textContent = '正在读合约名单…';
    // 第一次用刚才已经读出来的那份，之后每轮重新读
    const [symbols, saved] = await Promise.all([loadUniverse(), state.loadedBar ? restore() : showSaved()]);
    kept = new Map();
    const fresh = new Map();
    const byCoin = new Map();
    let done = 0;
    let failed = 0;
    let noOi = 0;
    let limited = false;
    const one = async (symbol) => {
      try {
        const { long, bars, feats } = await readSymbol(symbol, saved, bar, force);
        if (feats.length && feats.every((x) => x.oz == null)) noOi += 1;
        byCoin.set(symbol, long);
        fresh.set(symbol, { bars, feats, normal: normalMove(bars) });
      } catch (e) {
        failed += 1;
        if (e instanceof ReferenceError || e instanceof TypeError) console.warn('radar', symbol, e);
        if (e.limited) limited = true;
      }
      done += 1;
      badge.textContent = `${state.old ? `先显示 ${clock(state.old * BAR_MS)} 的结果，` : ''}扫描中 ${done}/${symbols.length}`;
    };
    await one(symbols[0]);
    // 只补几根时每个请求都很小，可以多开几路
    const lanes = saved.rows.size && bar - saved.bar <= MAX_GAP ? 16 : 8;
    let next = 1;
    await Promise.all(Array.from({ length: lanes }, async () => {
      while (next < symbols.length && !limited) await one(symbols[next++]);
    }));
    if (limited || failed > symbols.length / 2) {
      // 半套数据会让人误以为市场很安静，宁可保留上一轮
      badge.textContent = (limited ? '币安限频，稍后重试' : '多数币没拉到，稍后重试') + (state.old ? `，现在显示的是 ${clock(state.old * BAR_MS)} 的结果` : '');
      if (!state.record) {
        list.innerHTML = '<div class="empty">这一轮数据不完整，没有显示。</div>';
        updateOverview({ radarNote: badge.textContent });
      }
      return;
    }
    base = fresh;
    const eps = allEpisodes();
    Object.assign(state, {
      eps, record: recordOf(eps), loadedBar: bar, old: 0, scanned: symbols.length - failed, failed, noOi,
    });
    markOld(0);
    paint();
    updateAiSignals(byCoin);
    updateReversal(byCoin);
    badgeText();
    setTimeout(() => loadRadar().catch(() => {}), 0); // 接着读 5 分钟那份，不等下一轮
    if (bar !== saved.bar || [...kept.keys()].some((s) => !saved.rows.has(s))) setTimeout(() => keep(bar), 1000);
  } catch (e) {
    badge.textContent = (e.limited ? '币安限频，稍后重试' : '这轮没读到') + (state.old ? `，现在显示的是 ${clock(state.old * BAR_MS)} 的结果` : '');
    if (!state.record) {
      list.innerHTML = `<div class="empty">异动雷达加载失败：${esc(e.message)}</div>`;
      updateOverview({ radarNote: badge.textContent });
    }
  } finally {
    busy = false;
  }
}

async function loadOverlap() {
  try {
    state.vs = await valuescanRows();
    if (state.record) $('radarBoth').innerHTML = overlapHtml();
  } catch { /* ValueScan 没读到就不显示这一块 */ }
}

export function initRadar() {
  initAiSignals();
  initReversal();
  const tabs = $('radarTabs');
  if (!tabs) return;
  tabs.addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;
    if (btn.dataset.radar) state.filter = btn.dataset.radar;
    else state.strong = !state.strong;
    paint();
  });
  setTimeout(showSaved, 0);
  // 首页先让价格和策略表读；直接打开异动、反转页就马上开始
  setTimeout(() => loadRadar().catch(() => {}), ['radar', 'reversal'].includes(currentPage()) ? 0 : 1500);
  setInterval(() => loadRadar().catch(() => {}), 30000);
  pageJob('radar', 180000, loadOverlap);
}
