/**
 * 各栏「24 小时内已结束」共用的统计、列表行和首页汇总。只展示模拟结果，不产生信号。
 * 每笔：{ symbol, side, at, exitAt, entry, exit, move, end }。move 是按币价算的盈亏，不含杠杆和手续费。
 */
import { backtestTag } from './backtest.js';
import { ago, esc, pct, px, tone } from './overview.js';

const DAY = 24 * 3600 * 1000;
const FEE = 0.0008;
const coinOf = (s) => s.replace(/USDT$/, '');
const $ = (id) => document.getElementById(id);

/** 一律按结束时间筛。按触发时间筛会漏掉拿得久的单，只剩很快止损的 */
export const endedToday = (list, now = Date.now()) => list
  .filter((t) => t.exitAt && now - t.exitAt < DAY).sort((a, b) => b.exitAt - a.exitAt);

export function doneStats(list) {
  if (!list.length) return null;
  const net = list.map((t) => t.move - FEE);
  const win = net.filter((v) => v > 0).length;
  const sorted = [...list].sort((a, b) => b.move - a.move);
  // 一两笔暴涨会把平均撑得很好看，所以同时给去掉最好一笔后的平均
  const rest = list.length >= 3 ? (net.reduce((s, v) => s + v, 0) - (sorted[0].move - FEE)) / (list.length - 1) : null;
  return { rest, n: list.length, win, loss: list.length - win, avg: net.reduce((s, v) => s + v, 0) / list.length, best: sorted[0], worst: sorted.at(-1) };
}

const restText = (s) => (s.rest == null ? '' : `，去掉最好一笔 <span class="${tone(s.rest)}">${pct(s.rest * 100)}</span>`);

export function doneSum(list) {
  const s = doneStats(list);
  if (!s) return '';
  return `<p class="done-sum">赚 ${s.win} · 亏 ${s.loss} · 扣费后平均 <span class="${tone(s.avg)}">${pct(s.avg * 100)}</span>${restText(s)}<small>下面每笔按币价算，没算杠杆和手续费</small></p>`;
}

/** 持有中的单：持有价就是模拟进场价，现价由盈亏反推，和右上角的百分比一定对得上 */
export const holdLine = (t) => `<p class="hold-line">持有价 <strong>${px(t.entry)}</strong> → 现价 <strong>${px(t.entry * (1 + t.side * t.move))}</strong></p>`;

export const doneRow = (t) => `<article class="radar-row"><div class="radar-row-h"><a class="radar-sym" href="https://www.binance.com/zh-CN/futures/${esc(t.symbol)}" target="_blank" rel="noopener">${esc(coinOf(t.symbol))}</a><span class="strategy-tag ${t.side > 0 ? 'long' : 'short'}">${t.side > 0 ? '做多' : '做空'}</span><span class="radar-hits">${esc(t.end)}</span><span class="radar-now ${tone(t.move)}">${pct(t.move * 100, 1)}</span></div>
    <p class="radar-when">${esc(ago(t.at))}触发，${esc(ago(t.exitAt))}结束 · ${px(t.entry)} → ${px(t.exit)}</p></article>`;

const CARDS = [
  ['radar', '异动试多 / 试空', '异动试多', 'radar'],
  ['m15', '15 分钟反转', 'EMA 反转', 'reversal'],
  ['h1', '1 小时反转', '1h 反转', 'reversal'],
  ['pb80', '回踩 80', '回踩 80', 'radar'],
  ['ai', 'AI 信号模拟', 'AI 信号模拟', 'radar'],
];
const latest = {};

export function cardHtml([key, name, bt, page], list) {
  const s = list && doneStats(list);
  const one = (t) => `${esc(coinOf(t.symbol))} <span class="${tone(t.move)}">${pct(t.move * 100, 1)}</span>`;
  const body = !list ? '<p>还在算…</p>' : !s ? '<p>24 小时内没有结束的单</p>'
    : `<p class="done-main"><strong>赚 ${s.win} · 亏 ${s.loss}</strong><span class="${tone(s.avg)}">平均 ${pct(s.avg * 100)}</span></p>
      ${s.rest == null ? '' : `<p>去掉最好一笔 <span class="${tone(s.rest)}">${pct(s.rest * 100)}</span></p>`}
      <p>${s.n > 1 ? `最好 ${one(s.best)}<br>最差 ${one(s.worst)}` : one(s.best)}</p>`;
  return `<a class="done-card" href="#${page}" data-done="${key}"><h3>${name} ${backtestTag(bt)}</h3>${body}</a>`;
}

/** 各栏算完后交来近 24 小时结束的单，首页跟着更新 */
export function setDone(key, list) {
  latest[key] = list;
  const box = $('ovDone');
  if (!box) return;
  const html = CARDS.map((c) => cardHtml(c, latest[c[0]])).join('');
  if (box.dataset.html !== html) { box.dataset.html = html; box.innerHTML = html; }
}
