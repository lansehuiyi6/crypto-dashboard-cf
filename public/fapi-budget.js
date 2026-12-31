/**
 * 币安合约接口按 IP 限额：每分钟 2400。超了会报 429，再硬来会被封一阵。
 * 币安没把「已用额度」开放给网页读，所以这里按每个请求的权重自己数，快满时让后台请求排队，正在看的币优先。
 * 用最近 65 秒滑动累计，不管币安从哪一秒开始算一分钟都不会超。同一浏览器开几个标签页也合在一起数。
 */
const HOST = 'https://fapi.binance.com';
export const SOFT = 1700; // 后台请求用到这里就排队
export const HARD = 2150; // 正在看的币可以用到这里
const SLOT = 5000;
const SPAN = 13; // 13 格 × 5 秒

export function weightOf(url) {
  const u = new URL(url);
  if (u.origin !== HOST || !u.pathname.startsWith('/fapi/')) return 0; // futures/data 是另一套限额
  const q = u.searchParams;
  const n = Number(q.get('limit'));
  if (u.pathname.endsWith('/klines')) return !n ? 5 : n < 100 ? 1 : n < 500 ? 2 : n <= 1000 ? 5 : 10;
  if (u.pathname.endsWith('/ticker/24hr')) return q.has('symbol') ? 1 : 40;
  if (u.pathname.endsWith('/premiumIndex')) return q.has('symbol') ? 1 : 10;
  if (u.pathname.endsWith('/depth')) return !n || n >= 500 ? (n >= 1000 ? 20 : 10) : n >= 100 ? 5 : 2;
  return 1;
}

/** store 里存 { 格号: 权重 }；now 可替换，方便测试 */
export function makeBudget({ now = Date.now, load, save }) {
  const slot = () => Math.floor(now() / SLOT);
  const read = () => {
    const from = slot() - SPAN;
    return Object.fromEntries(Object.entries(load() || {}).filter(([k, v]) => k > from && k <= slot() + 1 && v > 0));
  };
  const used = () => Object.values(read()).reduce((s, v) => s + v, 0);
  return {
    used,
    /** 够用就记上并返回 true */
    take(w, first) {
      if (used() + w > (first ? HARD : SOFT)) return false;
      const s = read();
      s[slot()] = (s[slot()] || 0) + w;
      save(s);
      return true;
    },
    /** 被限流了：这一分钟当作用满 */
    full() { save({ ...read(), [slot()]: HARD }); },
  };
}

const KEY = 'cd:fapi';
let mem = {};
const budget = makeBudget({
  load: () => { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return mem; } },
  save: (s) => { mem = s; try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* 隐私模式：只在本页数 */ } },
});

function isWatching(url) {
  const [page, coin] = location.hash.slice(1).split('/');
  if (page !== 'coin') return false;
  const name = decodeURIComponent(coin || document.querySelector('#coinPicker [aria-current]')?.hash.split('/')[1] || 'BTC').toUpperCase();
  return new URL(url).searchParams.get('symbol') === `${name}USDT`;
}

const queue = [];
let timer = 0;
function pump() {
  timer = 0;
  while (queue.length && budget.take(queue[0].w, false)) queue.shift().go();
  const note = document.getElementById('netNote');
  if (note) note.hidden = !queue.length;
  if (queue.length) timer = setTimeout(pump, 1000);
}

const wait = (w) => new Promise((go) => {
  queue.push({ w, go });
  if (!timer) timer = setTimeout(pump, 1000);
});

/** 替换全局 fetch，只管币安合约，其他地址原样通过 */
export function initBudget(scope = window) {
  const raw = scope.fetch.bind(scope);
  scope.fetch = async (url, opts) => {
    const w = typeof url === 'string' && url.startsWith(HOST) ? weightOf(url) : 0;
    if (!w) return raw(url, opts);
    let o = opts;
    const first = isWatching(url);
    if (!(first || !queue.length) || !budget.take(w, first)) {
      await wait(w);
      // 排队时原来的限时已经在走，轮到时重新计时
      if (opts?.signal) o = { ...opts, signal: AbortSignal.timeout(15000) };
    }
    const res = await raw(url, o);
    if (res.status === 429 || res.status === 418) budget.full();
    return res;
  };
}
if (typeof window !== 'undefined') initBudget();
