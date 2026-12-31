/**
 * 首页「其他币的机会」。
 * ValueScan / 异动雷达 / 聪明钱 / 回踩 80 只负责提名，能不能上榜由首页同一套规则决定。
 * 只列顺势的；逆势轻仓只报个数。不进共振，也不发通知。
 */
import { coinLink } from './coin-link.js';
import {
  ago, chip, esc, isCounter, missText, overviewState, pct, px, readCoin, tone, updateOverview,
} from './overview.js';
import { backtestOf } from './backtest.js';
import { allTickers } from './fapi-shared.js';
import { getPb80Entries } from './pb80-live.js';
import { GROUPS, valuescanRows } from './valuescan-live.js';

const MIN_QUOTE_VOL = 10e6; // 和异动雷达同一条线，太薄的盘子止损会滑
const MAX_CANDIDATES = 18;
const MAX_OPEN = 6;
const MAX_NEAR = 3;
const NEAR_GAP = 3;         // 同向比反向至少多几项才算「接近」
const STALE_MS = 5 * 60 * 1000;
const TICKER_MS = 3 * 60 * 1000;
const RADAR_MS = 24 * 3600 * 1000;
// 走势就是 ETH / BTC / SOL 本身，或者是稳定币
const SKIP = new Set(['WBETH', 'WBTC', 'BNSOL', 'BTCDOM', 'USDC', 'FDUSD', 'TUSD', 'USDP', 'USD1', 'USDE', 'EUR']);

let deps = null;
let tickers = new Map();
let tickersAt = 0;
let list = [];
let busy = false;
let note = '';
const reads = new Map();
const LS_LAST = 'cd:picks-last';
let firstDone = false; // 第一轮读完前先显示上次的名单

function lastHtml() {
  try {
    const v = JSON.parse(localStorage.getItem(LS_LAST));
    if (!v || !(Date.now() - v.at < 12 * 3600 * 1000)) return '';
    return `<p class="pk-empty">先显示 ${esc(ago(v.at))}的名单，正在重算，先别照着开。</p><div class="is-prev">${v.html}</div>`;
  } catch { return ''; }
}

const $ = (id) => document.getElementById(id);
const word = (d) => (d === 'long' ? '看涨' : d === 'short' ? '看跌' : '');

async function loadTickers() {
  if (tickers.size && Date.now() - tickersAt < TICKER_MS) return;
  const rows = await allTickers().catch((e) => { throw e.limited ? new Error('币安限频') : e; });
  tickers = new Map(rows.map((t) => [t.symbol, { usd: +t.lastPrice, chg: +t.priceChangePercent, vol: +t.quoteVolume }]));
  tickersAt = Date.now();
}

/** 各来源提名，同一个币合并来源 */
function nominate(vsRows) {
  const map = new Map();
  const add = (coin, name, dir, price) => {
    if (!coin || SKIP.has(coin) || deps.isWatched(coin)) return;
    const t = tickers.get(`${coin}USDT`);
    if (!t || !(t.vol >= MIN_QUOTE_VOL)) return;
    // 同名不同币
    if (price > 0 && Math.abs(t.usd / price - 1) > 0.2) return;
    const hit = map.get(coin) || { coin, symbol: `${coin}USDT`, sources: [] };
    if (!hit.sources.some((s) => s.name === name)) hit.sources.push({ name, dir });
    map.set(coin, hit);
  };
  for (const e of getPb80Entries()) add(e.coin, '回踩 80', e.dir);
  for (const g of GROUPS) {
    for (const r of vsRows.filter((x) => x.groups.includes(g.id))) add(r.coin, `ValueScan ${g.name.slice(0, 2)}`, g.dir, r.price);
  }
  (overviewState.radar || [])
    .filter((e) => e.strong && Date.now() - e.lastT < RADAR_MS)
    .sort((a, b) => b.active - a.active || b.t - a.t)
    .forEach((e) => add(e.symbol.replace(/USDT$/, ''), '异动雷达', '')); // 回测里异动不能提示方向，所以不给方向
  const scale = overviewState.hl && overviewState.hl.scale;
  for (const c of (scale && scale.coins) || []) {
    const coin = String(c.label || c.coin || '').replace(/^k(?=[A-Z])/, '1000');
    if (c.lean === 'long' || c.lean === 'short') add(coin, '聪明钱', c.lean);
  }
  // 被多个来源提到的先读；只影响读的先后，不影响名次（检验里重复提名并不更准）
  return [...map.values()].sort((a, b) => b.sources.length - a.sources.length).slice(0, MAX_CANDIDATES);
}

function judge() {
  const out = { open: [], near: [], counter: [], unread: 0, read: 0 };
  for (const c of list) {
    const hit = reads.get(c.coin);
    if (!hit || Date.now() - hit.at > STALE_MS) { out.unread += 1; continue; }
    const r = { ...readCoin(c.coin, c.symbol, hit.board), sources: c.sources, price: tickers.get(c.symbol) || {} };
    // 五档 K 线缺一档就不下结论；回踩 80 没读到不影响
    if (r.pending.some((n) => n !== '回踩 80')) { out.unread += 1; continue; }
    out.read += 1;
    const trend = r.opens.filter((o) => !isCounter(o, r));
    if (trend.length) {
      const dir = trend[0].dir;
      out.open.push({ ...r, trend, dir, rank: Math.abs(r.nL - r.nS) });
    } else if (r.opens.length) {
      out.counter.push(r);
    } else if (Math.abs(r.nL - r.nS) >= NEAR_GAP) {
      const dir = r.nL > r.nS ? 'long' : 'short';
      // 要说得出具体在等什么，而且等的就是这个方向
      if (!r.f || r.f.side !== dir || /没有可做的结构|布林收口/.test(missText(r))) continue;
      out.near.push({ ...r, dir, rank: Math.abs(r.nL - r.nS) });
    }
  }
  out.open.sort((a, b) => b.rank - a.rank);
  out.near.sort((a, b) => b.rank - a.rank);
  return out;
}

function sourceHtml(r) {
  return r.sources.map((s) => {
    const clash = s.dir && s.dir !== r.dir;
    return `<span class="pk-src${clash ? ' is-clash' : ''}">${esc(s.name)}${clash ? `${word(s.dir)}，方向相反` : ''}</span>`;
  }).join('');
}

function rowHtml(r, near) {
  const against = r.dir === 'long' ? r.nS : r.nL;
  const c = near
    ? { dir: r.dir, on: false, text: r.dir === 'long' ? '等多' : '等空' }
    : { dir: r.dir, on: true, text: r.trend[0].act };
  const info = near ? `还差：${missText(r)}` : r.trend.map((o) => [`${o.name}（${backtestOf(o.name).text}）`, o.text].filter(Boolean).join(' · ')).join('；');
  return `<li>
    <div class="pk-coin"><strong>${coinLink(r.coin)}</strong><small>${px(r.price.usd)} <span class="${tone(r.price.chg)}">${pct(r.price.chg)}</span></small></div>
    ${chip(c)}
    <div class="pk-info"><span>${esc(info)}</span><small>多 ${r.nL} · 空 ${r.nS}${against ? '，仓位要轻' : ''}</small></div>
    <div class="pk-srcs">${sourceHtml(r)}</div>
    <button type="button" class="vs-act" data-pick-add="${esc(r.coin)}" title="加到短线策略看板和下面的对照表，24 小时后自动移除">加临时币对</button>
  </li>`;
}

export function paintPicks() {
  const box = $('ovPicks');
  if (!box || !deps || document.body.dataset.page !== 'home') return;
  const j = judge();
  const open = j.open.slice(0, MAX_OPEN);
  const near = j.near.slice(0, MAX_NEAR);
  let html = '';
  if (open.length) html += `<h3>可以开（顺势）</h3><ul>${open.map((r) => rowHtml(r, false)).join('')}</ul>`;
  if (near.length) html += `<h3>接近，还差条件</h3><ul>${near.map((r) => rowHtml(r, true)).join('')}</ul>`;
  if (html && firstDone) try { localStorage.setItem(LS_LAST, JSON.stringify({ at: Date.now(), html })); } catch { /* 空间不够就不存 */ }
  if (firstDone && !html && j.read && !j.unread) localStorage.removeItem(LS_LAST);
  if (!firstDone && !note) html = lastHtml() || html;
  if (!html) {
    const text = note || (!list.length || !j.read ? '正在读候选币的 K 线…'
      : j.unread ? '已读到的候选币里没有顺势可开的单，其余还在读。' : '候选币里现在没有顺势可开的单。');
    html = `<p class="pk-empty">${esc(text)}</p>`;
  }
  if (box.dataset.html !== html) {
    const active = document.activeElement;
    const key = active && box.contains(active) ? active.dataset.pickAdd : '';
    box.dataset.html = html;
    box.innerHTML = html;
    if (key) [...box.querySelectorAll('[data-pick-add]')].find((b) => b.dataset.pickAdd === key)?.focus({ preventScroll: true });
  }
  const foot = [];
  if (j.read) foot.push(`已查 ${j.read} 个候选币`);
  if (j.unread && j.read) foot.push(`${j.unread} 个没读全`);
  if (j.open.length > MAX_OPEN) foot.push(`另有 ${j.open.length - MAX_OPEN} 个顺势的没列出`);
  if (j.counter.length) foot.push(`${j.counter.length} 个只有逆势轻仓信号，没有列出：${j.counter.map((r) => r.coin).join('、')}`);
  $('ovPicksFoot').textContent = foot.join('；');
}

export async function loadPicks() {
  if (busy || !deps) return;
  busy = true;
  try {
    await loadTickers();
    const vsRows = await valuescanRows().catch(() => []);
    list = nominate(vsRows);
    note = list.length ? '' : '现在没有来源提名新的币。';
    deps.loadPb80(list.map((c) => c.symbol));
    for (const c of list) {
      if (document.body.dataset.page !== 'home') break;
      // 每次用新盘子装，读失败就是缺，不拿旧值顶
      const board = {};
      await deps.readInto(board, c.coin, c.symbol);
      reads.set(c.coin, { board, at: Date.now() });
      paintPicks();
    }
  } catch (e) {
    console.warn('picks failed:', e.message);
    if (!list.length) note = e.message === '币安限频' ? '币安限频，稍后重试。' : '候选币这次没读到，会自动重试。';
  } finally {
    busy = false;
    firstDone = true;
    paintPicks();
  }
}

/** d: { isWatched, readInto, loadPb80, addPair } */
export function initPicks(d) {
  deps = d;
  $('ovPicks')?.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-pick-add]');
    if (!btn) return;
    const coin = btn.dataset.pickAdd;
    btn.disabled = true;
    btn.textContent = '添加中…';
    const err = await deps.addPair(coin, `${coin}USDT`);
    if (!err) list = list.filter((c) => c.coin !== coin);
    $('ovPicks').dataset.html = '';
    paintPicks();
    updateOverview();
    $('ovPicksMsg').textContent = err || `${coin} 已加到下面的对照表，保留 24 小时。`;
  });
}
