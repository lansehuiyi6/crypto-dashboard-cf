/**
 * 异动、反转两页每个币下面那一行小号多周期状态。读法和首页同一套（readCoin），
 * 但 K 线固定用币安合约。只读屏幕上看得见的币，避免一次拉几百个请求。
 */
import { chip, readCoin } from './overview.js';

const COLS = [['ltf', '1m/5m'], ['m15', '15m'], ['h1', '1h'], ['h4', '4h'], ['d1', '1d']];
const FRESH_MS = 3 * 60 * 1000;
const AT_ONCE = 2;
const reads = new Map();      // symbol -> { at, cells }
const visible = new Map();    // 容器 id -> Set<元素>
const observers = new Map();
const queue = [];
let running = 0;
let readInto = null;

/** 一行里的格子和合计；cells 为空表示还没读到 */
export function stripCells(cells) {
  const list = COLS.map(([k, n]) => [n, (cells && cells[k]) || { dir: '', on: false, text: '…', tip: '还在读' }]);
  const count = (d) => list.filter(([, c]) => c.dir === d).length;
  return `${list.map(([n, c]) => `<span class="tf-cell"><em>${n}</em>${chip(c)}</span>`).join('')}<small>多 ${count('long')} · 空 ${count('short')}</small>`;
}

export const stripHtml = (symbol) => `<div class="tf-strip" data-tf="${symbol}">${stripCells(reads.get(symbol)?.cells)}</div>`;

/** 上市太短、算不出的周期写「太新」，不要写成没读到 */
export function cellsOf(symbol, board) {
  const { cells } = readCoin(symbol, symbol, board);
  const short = (board.shortHistory && board.shortHistory[symbol]) || {};
  for (const [k, tf] of [['h4', '4h'], ['d1', '1d']]) {
    if (short[tf]) cells[k] = { dir: '', on: false, text: '太新', tip: '上市时间短，K 线不够算' };
  }
  return cells;
}

function pump() {
  while (running < AT_ONCE && queue.length) {
    const symbol = queue.shift();
    // 排队时已经滚走的不读
    if (![...visible.values()].some((s) => [...s].some((el) => el.dataset.tf === symbol))) continue;
    running += 1;
    const board = {};
    readInto(board, symbol, symbol).catch(() => {}).then(() => {
      reads.set(symbol, { at: Date.now(), cells: cellsOf(symbol, board) });
      const html = stripCells(reads.get(symbol).cells);
      document.querySelectorAll('[data-tf]').forEach((el) => { if (el.dataset.tf === symbol) el.innerHTML = html; });
      running -= 1;
      pump();
    });
  }
}

function want(el) {
  const symbol = el.dataset.tf;
  if (!readInto || document.hidden || queue.includes(symbol)) return;
  const hit = reads.get(symbol);
  if (hit && Date.now() - hit.at < FRESH_MS) return;
  queue.push(symbol);
  pump();
}

/** 容器重画后调用 */
export function watchStrips(id) {
  const box = document.getElementById(id);
  if (!box || typeof IntersectionObserver === 'undefined') return;
  observers.get(id)?.disconnect();
  const seen = new Set();
  visible.set(id, seen);
  const io = new IntersectionObserver((entries) => {
    for (const e of entries) {
      if (e.isIntersecting) { seen.add(e.target); want(e.target); } else seen.delete(e.target);
    }
  });
  observers.set(id, io);
  box.querySelectorAll('[data-tf]').forEach((el) => io.observe(el));
}

/** read(board, coin, symbol)：把各周期读进 board */
export function initStrips(read) {
  readInto = read;
  setInterval(() => { for (const s of visible.values()) s.forEach(want); }, 60000);
}
