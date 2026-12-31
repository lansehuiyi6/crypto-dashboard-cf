/**
 * ValueScan 免费榜（观察区）：异动看涨 / 机会看涨 / 风险看跌。
 * 每个币旁边并排放本站策略看板对它的读数。只对照，不合并成新信号，不进共振和通知。
 */
import { fold, isOpen as unfolded } from './fold.js';
import { coinLink } from './coin-link.js';
import { ago, chip, esc, pct, px, readCoin, tone } from './overview.js';

const URL_DIRECT = 'https://api.valuescan.ai/api/ai-choose/zones/observation/page';
const TOP = 5;
export const GROUPS = [
  { id: 'FUNDS', name: '异动看涨', dir: 'long' },
  { id: 'CHANCE', name: '机会看涨', dir: 'long' },
  { id: 'RISK', name: '风险看跌', dir: 'short' },
];
const COLS = [['ltf', '1m / 5m'], ['m15', '15m'], ['h1', '1h'], ['h4', '4h'], ['d1', '1d'], ['pb80', '回踩 80']];

let deps = null;
let rows = null;
let fetchedAt = 0;
let failed = false;
let reading = false;
let again = false;
const open = new Set();
const noKline = new Set();
const board = {};

const $ = (id) => document.getElementById(id);
const num = (v) => (v == null || v === '' ? NaN : Number(v));
const symbolOf = (coin) => `${coin}USDT`;

function listOf(json) {
  if (!json || json.code !== 200 || !json.data || !Array.isArray(json.data.list)) throw new Error('ValueScan 返回异常');
  return json.data.list.filter((x) => x && x.symbol).map((x) => ({
    coin: String(x.symbol).toUpperCase(),
    icon: /^https:\/\/static\.valuescan\.io\//.test(x.icon || '') ? x.icon : '',
    groups: Array.isArray(x.boardTypes) && x.boardTypes.length ? x.boardTypes : [x.boardType],
    at: num(x.beginTime),
    from: num(x.beginPrice),
    price: num(x.price),
    chg: num(x.percentChange24h),
    score: num(x.compositeScore),
    up: num(x.gains),
    down: num(x.decline),
  }));
}

async function fetchRows() {
  try {
    const res = await fetch('/api/valuescan/board', { signal: AbortSignal.timeout(12000) });
    if (!res.ok) throw new Error('board ' + res.status);
    const json = await res.json();
    return { list: listOf(json), at: json.fetchedAt || Date.now() };
  } catch {
    // Worker 拿不到时浏览器直接读同一个公开接口
    const res = await fetch(URL_DIRECT, {
      method: 'POST',
      credentials: 'omit',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ page: 1, pageSize: 50 }),
      signal: AbortSignal.timeout(12000),
    });
    return { list: listOf(await res.json()), at: Date.now() };
  }
}

const inGroup = (g) => (rows || []).filter((r) => r.groups.includes(g.id));
// 收起的组不显示，也就不去读它的策略
const shown = (g) => (!unfolded(`vs-${g.id}`) ? [] : open.has(g.id) ? inGroup(g) : inGroup(g).slice(0, TOP));

function when(t) {
  if (!(t > 0)) return '--';
  return new Date(t).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
}

/** 同名不同币：两边现价差两成以上就不引用策略 */
function mismatch(r, read) {
  const p = Number(read.f && ['15m', '1h', '1m', '5m'].map((tf) => read.board[tf] && read.board[tf][r.coin] && read.board[tf][r.coin].price).find((x) => x > 0));
  return p > 0 && r.price > 0 && Math.abs(p / r.price - 1) > 0.2;
}

function strategyHtml(r, dir) {
  if (noKline.has(r.coin)) return '<p class="vs-none">币安的 K 线没读到，暂时没有策略读数</p>';
  const src = deps.boardFor(r.coin) || board;
  const read = { ...readCoin(r.coin, symbolOf(r.coin), src), board: src };
  // 合计只数这一行看得见的六列，和首页含超短线、聪明钱的合计不同
  const dirs = COLS.map(([k]) => read.cells[k].dir);
  read.nL = dirs.filter((d) => d === 'long').length;
  read.nS = dirs.filter((d) => d === 'short').length;
  if (mismatch(r, read)) return '<p class="vs-none">币安同名币的价格对不上，可能不是同一个币，不读策略</p>';
  const cells = COLS.map(([k, n]) => {
    let c = read.cells[k];
    if (k === 'pb80' && read.pbErr) c = { dir: '', on: false, text: '无', tip: '币安合约的 K 线没拿到，可能没有这个合约' };
    return `<span class="ov-cell"><em>${n}</em>${chip(c)}</span>`;
  }).join('');
  const label = read.f && read.f.pred && read.f.pred.label;
  const ready = src['1m'] && src['1m'][r.coin];
  const same = dir === 'long' ? read.nL : read.nS;
  const opp = dir === 'long' ? read.nS : read.nL;
  let verdict = '读取中';
  let cls = '';
  if (ready) {
    // 只差一列不算数，不上色
    const gap = same - opp;
    verdict = gap ? `看板${Math.abs(gap) > 1 ? '' : '略'}偏${gap > 0 ? '同向' : '反向'}` : '看板没有偏向';
    if (gap > 1) cls = dir;
    if (gap < -1) cls = dir === 'long' ? 'short' : 'long';
  }
  const tip = ready && read.f ? read.f.pred.reason : '';
  return `<div class="vs-cells">${cells}</div>
    <p class="vs-verdict"><strong class="${cls ? `is-${cls}` : ''}">${verdict}</strong><span>多 ${read.nL} · 空 ${read.nS}</span><span title="${esc(tip)}">开仓资格：${esc(ready ? label : '…')}</span></p>`;
}

function actionHtml(coin) {
  if (noKline.has(coin)) return '';
  return deps.isWatched(coin)
    ? `<a class="vs-act" href="#coin/${encodeURIComponent(coin)}">看详情</a>`
    : `<button type="button" class="vs-act" data-vs-add="${esc(coin)}" title="加到短线策略看板，24 小时后自动移除">加临时币对</button>`;
}

function rowHtml(r, g) {
  const now = r.from > 0 && r.price > 0 ? (r.price / r.from - 1) * 100 : null;
  return `<article class="vs-row">
    <div class="vs-coin">${r.icon ? `<img src="${esc(r.icon)}" alt="" width="28" height="28" loading="lazy">` : ''}<div><strong>${coinLink(r.coin)}</strong><small>${px(r.price)} <span class="${tone(r.chg)}">24h ${pct(r.chg)}</span></small></div></div>
    <dl class="vs-facts">
      <div><dt>首次推送</dt><dd>${esc(when(r.at))}<small>${r.at > 0 ? ago(r.at) : ''}</small></dd></div>
      <div><dt>推送后到现在</dt><dd><span class="${tone(now)}">${pct(now)}</span><small>推送价 ${px(r.from)}</small></dd></div>
      <div><dt>期间最高 / 最低</dt><dd>${Number.isFinite(r.up) ? `+${r.up.toFixed(1)}%` : '--'} / ${Number.isFinite(r.down) ? `-${Math.abs(r.down).toFixed(1)}%` : '--'}</dd></div>
      <div><dt>AI 评分</dt><dd>${Number.isFinite(r.score) ? r.score.toFixed(0) : '--'}</dd></div>
    </dl>
    <div class="vs-strat">${strategyHtml(r, g.dir)}</div>
    <div class="vs-do">${actionHtml(r.coin)}</div>
  </article>`;
}

export function paintValuescan() {
  const box = $('vsBoard');
  if (!box || !deps || document.body.dataset.page !== 'radar') return;
  const badge = $('vsBadge');
  if (!rows) {
    box.innerHTML = `<div class="empty">${failed ? 'ValueScan 这次没读到，会自动重试' : '正在读取…'}</div>`;
    if (badge) badge.textContent = failed ? '没读到' : '等待加载';
    return;
  }
  if (badge) badge.textContent = `${rows.length} 个币 · ${failed ? '刷新失败，' : ''}${ago(fetchedAt)}读取`;
  const active = document.activeElement;
  const key = active && box.contains(active) ? [active.dataset.vsMore, active.dataset.vsAdd] : null;
  box.innerHTML = GROUPS.map((g) => {
    const all = inGroup(g);
    const more = all.length > TOP
      ? `<button type="button" class="vs-more" data-vs-more="${g.id}" aria-expanded="${open.has(g.id)}">${open.has(g.id) ? `只看前 ${TOP} 个` : `显示全部 ${all.length} 个`}</button>` : '';
    return fold(`vs-${g.id}`, `<span class="is-${g.dir}">${g.name}</span> <small>${all.length} 个</small>`,
      `${all.length ? shown(g).map((r) => rowHtml(r, g)).join('') : '<p class="vs-none">免费榜里现在没有</p>'}${more}`, 'vs-group');
  }).join('');
  if (key) {
    const el = key[0] ? box.querySelector(`[data-vs-more="${key[0]}"]`)
      : [...box.querySelectorAll('[data-vs-add]')].find((b) => b.dataset.vsAdd === key[1]);
    el?.focus({ preventScroll: true });
  }
}

/** 只读当前显示出来的币；已在看板里的直接用看板的结果 */
async function readStrategies() {
  if (reading) { again = true; return; }
  reading = true;
  try {
    const coins = [...new Set(GROUPS.flatMap(shown).map((r) => r.coin))];
    deps.loadPb80(coins.map(symbolOf));
    for (const coin of coins.filter((c) => !deps.boardFor(c))) {
      if (document.body.dataset.page !== 'radar') break;
      await deps.readInto(board, coin, symbolOf(coin));
      const got = Object.values(board).some((tf) => tf && !Array.isArray(tf) && tf[coin]);
      if (got) noKline.delete(coin); else noKline.add(coin);
      paintValuescan();
    }
  } finally {
    reading = false;
    if (again) { again = false; readStrategies().catch(() => {}); }
  }
}

let readAt = 0;
async function refreshRows() {
  const got = await fetchRows();
  rows = got.list;
  fetchedAt = got.at;
  readAt = Date.now();
  failed = false;
}

/** 首页选币用：3 分钟内读过就直接给 */
export async function valuescanRows() {
  if (!rows || Date.now() - readAt > 180000) await refreshRows();
  return rows;
}

export async function loadValuescan() {
  try {
    await refreshRows();
  } catch (e) {
    console.warn('ValueScan fetch failed:', e.message);
    failed = true;
  }
  paintValuescan();
  if (rows) await readStrategies();
}

/** d: { boardFor, isWatched, readInto, loadPb80, addPair } */
export function initValuescan(d) {
  deps = d;
  $('vsBoard')?.addEventListener('click', async (e) => {
    const more = e.target.closest('[data-vs-more]');
    if (more) {
      const id = more.dataset.vsMore;
      if (open.has(id)) open.delete(id); else open.add(id);
      paintValuescan();
      readStrategies().catch(() => {});
      return;
    }
    const add = e.target.closest('[data-vs-add]');
    if (!add) return;
    const coin = add.dataset.vsAdd;
    add.disabled = true;
    add.textContent = '添加中…';
    const err = await deps.addPair(coin, symbolOf(coin));
    paintValuescan();
    const msg = $('vsMsg');
    if (msg) msg.textContent = err || `${coin} 已加入短线策略看板，保留 24 小时。`;
  });
}

if (typeof document !== 'undefined') {
  document.addEventListener('cd:fold', (e) => {
    if (!String(e.detail).startsWith('vs-') || !rows) return;
    paintValuescan();
    if (unfolded(e.detail)) readStrategies();
  });
}
