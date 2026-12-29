/** 「反转」页：15 分钟和 1 小时两套。K 线用异动雷达那一份，不另外请求币安。不进共振、开仓资格和通知 */
import { ago, esc, pct, px, tone } from './overview.js';
import { pageJob } from './pages.js';
import { stripHtml, watchStrips } from './tf-strip.js';
import { scanHourly, scanReversal } from './reversal-core.js';

const DAY = 24 * 3600 * 1000;
const NEW_MS = { m15: 30 * 60 * 1000, h1: 90 * 60 * 1000 };
const state = { m15: [], h1: [], watch: [], board: [], scanned: new Set(), side: 'all', ready: false };
const $ = (id) => document.getElementById(id);
const coinOf = (s) => s.replace(/USDT$/, '');
const hours = (n) => (n * 15 / 60).toFixed(0);
const link = (s) => `<a class="radar-sym" href="https://www.binance.com/zh-CN/futures/${esc(s)}" target="_blank" rel="noopener">${esc(coinOf(s))}</a>`;
const tag = (side, text) => `<span class="strategy-tag ${side > 0 ? 'long' : 'short'}">${text}</span>`;
const ok = (x) => state.side === 'all' || x.side === (state.side === 'long' ? 1 : -1);
const isOpen = (t) => t.state === 'open';
const END = { goal: '止盈', stop: '止损', time: '满 24 小时' };

function openRow(t, key, lines) {
  const fresh = Date.now() - t.at < NEW_MS[key];
  const w = t.side > 0 ? '多' : '空';
  const twin = state[key === 'm15' ? 'h1' : 'm15'].some((x) => isOpen(x) && x.symbol === t.symbol && x.side === t.side);
  return `<article class="radar-row${fresh ? ' is-active' : ''}">
    <div class="radar-row-h">${link(t.symbol)}${tag(t.side, fresh ? `试${w} · 刚触发` : `持${w}中`)}${twin ? `<span class="radar-hits" title="检验里两个周期同向并没有更好">${key === 'm15' ? '1 小时' : '15 分钟'}也在</span>` : ''}<span class="radar-now ${tone(t.move)}" title="从进场价算的盈亏，没扣手续费">${pct(t.move * 100, 1)}</span></div>
    ${stripHtml(t.symbol)}
    ${lines.map((l) => `<p class="radar-when">${l}</p>`).join('')}
  </article>`;
}
const row15 = (t) => openRow(t, 'm15', [
  `${esc(ago(t.at))}触发 · 进场 ${px(t.entry)} · 止损 ${px(t.stop)} · 止盈 ${px(t.goal)}`,
  `之前${t.side > 0 ? '空头' : '多头'}排列约 ${hours(t.ride)} 小时 · 触发那根成交量是均量的 ${t.volX.toFixed(1)} 倍`]);
const row1h = (t) => openRow(t, 'h1', [
  `${esc(ago(t.at))}触发 · 进场 ${px(t.entry)} · 止损 ${px(t.stop)}`,
  `触发前 48 小时 ${pct(t.before * 100, 1)} · 约 ${Math.max(0, Math.ceil((t.until - Date.now()) / 3600e3))} 小时后到期平掉`]);
const doneRow = (t) => `<article class="radar-row"><div class="radar-row-h">${link(t.symbol)}${tag(t.side, t.side > 0 ? '做多' : '做空')}<span class="radar-hits">${END[t.state]}</span><span class="radar-now ${tone(t.move)}">${pct(t.move * 100, 1)}</span></div>
    <p class="radar-when">${esc(ago(t.at))}触发 · ${px(t.entry)} → ${px(t.exit)}</p></article>`;
const watchRow = (w) => `<article class="radar-row"><div class="radar-row-h">${link(w.symbol)}${tag(w.side, w.side > 0 ? '等做多' : '等做空')}</div>
    ${stripHtml(w.symbol)}
    <p class="radar-when">${w.side > 0 ? '空头' : '多头'}排列约 ${hours(w.ride)} 小时，EMA5 快碰到 EMA21，现价 ${px(w.price)}。还没触发</p></article>`;
const boardRow = (b) => `<article class="radar-row"><div class="radar-row-h"><strong>${esc(b.symbol)}</strong>${tag(b.side, b.side > 0 ? '跌势反转' : '涨势反转')}<span class="radar-now ${tone(b.h24)}" title="24 小时涨跌">${Number.isFinite(b.h24) ? pct(b.h24, 1) : '--'}</span></div>
    ${stripHtml(`${b.symbol}USDT`)}
    <p class="radar-when">约 ${b.agoH} 小时内触发 · 现价 ${px(b.price)}</p></article>`;

const panel = (name, list, row, none) => `<div class="panel"><div class="panel-header"><h2>${name}</h2><span class="panel-count">${list.length}</span></div>
    <div class="panel-body">${list.map(row).join('') || `<div class="empty">${none}</div>`}</div></div>`;
function doneTitle(name, list) {
  if (!list.length) return name;
  const win = list.filter((t) => t.move > 0).length;
  return `${name} · 赚 ${win} / 亏 ${list.length - win}`;
}

function paint() {
  if (!$('emaRevBody') || !state.ready) return;
  const newest = (a, b) => b.at - a.at;
  const open = (k) => state[k].filter((t) => isOpen(t) && ok(t)).sort(newest);
  const done = (k) => state[k].filter((t) => !isOpen(t) && Date.now() - t.at < DAY && ok(t)).sort(newest);
  const watch = state.watch.filter(ok).sort((a, b) => a.gap - b.gap);
  const board = state.board.filter((b) => ok(b) && !state.scanned.has(b.symbol));
  $('revTabs').innerHTML = [['all', '全部'], ['long', '只看做多'], ['short', '只看做空']]
    .map(([k, n]) => `<button type="button" class="tab-btn${state.side === k ? ' active' : ''}" data-rev-side="${k}">${n}</button>`).join('');
  const d15 = done('m15');
  const d1 = done('h1');
  $('emaRevBody').innerHTML = `<div class="rev-grid">${panel('符合条件，持有中', open('m15'), row15, '现在没有符合的币')}${panel('快要触发', watch, watchRow, '没有接近的币')}${panel(doneTitle('24 小时内已结束', d15), d15, doneRow, '没有')}</div>`;
  $('hourRevBody').innerHTML = `<div class="rev-grid">${panel('符合条件，持有中', open('h1'), row1h, '现在没有符合的币')}${panel('其他大市值币', board, boardRow, '没有')}${panel(doneTitle('近一天已结束', d1), d1, doneRow, '没有')}</div>`;
  watchStrips('emaRevBody');
  watchStrips('hourRevBody');
}

/** 雷达每轮读完后调用。byCoin: Map<symbol, bars> */
export function updateReversal(byCoin) {
  const all = [...byCoin].map(([s, bars]) => scanReversal(s, bars));
  state.m15 = all.flatMap((r) => r.trades);
  state.watch = all.map((r) => r.watch).filter(Boolean);
  state.h1 = [...byCoin].flatMap(([s, bars]) => scanHourly(s, bars));
  state.scanned = new Set([...byCoin.keys()].map((s) => coinOf(s).replace(/^1000+/, '')));
  state.ready = true;
  for (const id of ['emaRevBadge', 'hourRevBadge']) if ($(id)) $(id).textContent = `${byCoin.size} 个合约`;
  paint();
}

/** 定时扫描里市值前 50 的反转：只补成交额前 80 没覆盖到的币 */
export async function loadReversalBoard() {
  const read = async (filter, side, key) => {
    const res = await fetch(`/api/signals?filter=${filter}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return ((await res.json()).signals || []).filter((s) => s[key])
      .map((s) => ({ symbol: s.symbol, side, price: s.price, h24: s.changes?.h24, agoH: Math.max(1, s[key].crossedAgoHours) }));
  };
  state.board = (await Promise.all([read('reversal', -1, 'reversal'), read('bottomReversal', 1, 'bottomReversal')])).flat();
  paint();
}

export function initReversal() {
  $('revTabs')?.addEventListener('click', (e) => {
    const b = e.target.closest('[data-rev-side]');
    if (!b) return;
    state.side = b.dataset.revSide;
    paint();
  });
  pageJob('reversal', 300000, loadReversalBoard);
}
