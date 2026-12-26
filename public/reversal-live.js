/** 异动页「EMA 反转扫描」。K 线用异动雷达那一份，不另外请求币安。不进共振、开仓资格和通知 */
import { ago, esc, pct, px, tone } from './overview.js';
import { scanReversal } from './reversal-core.js';

const DAY = 24 * 3600 * 1000;
const NEW_MS = 30 * 60 * 1000;
const state = { trades: [], watch: [], side: 'all' };
const $ = (id) => document.getElementById(id);
const coinOf = (s) => s.replace(/USDT$/, '');
const hours = (n) => (n * 15 / 60).toFixed(0);
const link = (s) => `<a class="radar-sym" href="https://www.binance.com/zh-CN/futures/${esc(s)}" target="_blank" rel="noopener">${esc(coinOf(s))}</a>`;
const tag = (side, text) => `<span class="strategy-tag ${side > 0 ? 'long' : 'short'}">${text}</span>`;

function openRow(t) {
  const fresh = Date.now() - t.at < NEW_MS;
  const w = t.side > 0 ? '多' : '空';
  return `<article class="radar-row${fresh ? ' is-active' : ''}">
    <div class="radar-row-h">${link(t.symbol)}${tag(t.side, fresh ? `试${w} · 刚触发` : `持${w}中`)}<span class="radar-now ${tone(t.move)}" title="从进场价算的盈亏，没扣手续费">${pct(t.move * 100, 1)}</span></div>
    <p class="radar-when">${esc(ago(t.at))}触发 · 进场 ${px(t.entry)} · 止损 ${px(t.stop)} · 止盈 ${px(t.goal)}</p>
    <p class="radar-meter">之前${t.side > 0 ? '空头' : '多头'}排列约 ${hours(t.ride)} 小时 · 触发那根成交量是均量的 ${t.volX.toFixed(1)} 倍</p>
  </article>`;
}
const doneRow = (t) => `<article class="radar-row"><div class="radar-row-h">${link(t.symbol)}${tag(t.side, t.side > 0 ? '做多' : '做空')}<span class="radar-hits">${t.state === 'goal' ? '止盈' : '止损'}</span><span class="radar-now ${tone(t.move)}">${pct(t.move * 100, 1)}</span></div>
    <p class="radar-when">${esc(ago(t.at))}触发 · ${px(t.entry)} → ${px(t.exit)}</p></article>`;
const watchRow = (w) => `<article class="radar-row"><div class="radar-row-h">${link(w.symbol)}${tag(w.side, w.side > 0 ? '等做多' : '等做空')}</div>
    <p class="radar-when">${w.side > 0 ? '空头' : '多头'}排列约 ${hours(w.ride)} 小时，EMA5 快碰到 EMA21，现价 ${px(w.price)}。还没触发</p></article>`;

function paint() {
  const box = $('emaRevBody');
  if (!box) return;
  const ok = (x) => state.side === 'all' || x.side === (state.side === 'long' ? 1 : -1);
  const open = state.trades.filter((t) => t.state === 'open' && ok(t)).sort((a, b) => b.at - a.at);
  const done = state.trades.filter((t) => t.state !== 'open' && Date.now() - t.at < DAY && ok(t)).sort((a, b) => b.at - a.at);
  const watch = state.watch.filter(ok).sort((a, b) => a.gap - b.gap);
  const panel = (name, list, row, none) => `<div class="panel"><div class="panel-header"><h2>${name}</h2><span class="panel-count">${list.length}</span></div>
    <div class="panel-body">${list.map(row).join('') || `<div class="empty">${none}</div>`}</div></div>`;
  const win = done.filter((t) => t.state === 'goal').length;
  box.innerHTML = `<div class="signal-tabs">${[['all', '全部'], ['long', '只看做多'], ['short', '只看做空']].map(([k, n]) => `<button type="button" class="tab-btn${state.side === k ? ' active' : ''}" data-rev-side="${k}">${n}</button>`).join('')}</div>
    <div class="rev-grid">${panel('符合条件，持有中', open, openRow, '现在没有符合的币')}${panel('快要触发', watch, watchRow, '没有接近的币')}${panel(`24 小时内已结束${done.length ? ` · 止盈 ${win} / 止损 ${done.length - win}` : ''}`, done, doneRow, '没有')}</div>`;
}

/** 雷达每轮读完后调用。byCoin: Map<symbol, bars> */
export function updateReversal(byCoin) {
  const all = [...byCoin].map(([s, bars]) => scanReversal(s, bars));
  state.trades = all.flatMap((r) => r.trades);
  state.watch = all.map((r) => r.watch).filter(Boolean);
  const badge = $('emaRevBadge');
  if (badge) badge.textContent = `${byCoin.size} 个合约 · 15 分钟`;
  paint();
}

export function initReversal() {
  $('emaRevBody')?.addEventListener('click', (e) => {
    const b = e.target.closest('[data-rev-side]');
    if (!b) return;
    state.side = b.dataset.revSide;
    paint();
  });
}
