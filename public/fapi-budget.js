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
let back = 0; // 正在路上的后台请求
const cap = () => (location.hash.startsWith('#coin') ? 6 : 16); // 网络慢时后台一次发几十个，会把正在看的币挤到超时
const ready = (x) => (x.first || back < cap()) && (!x.w || budget.take(x.w, x.first));
const start = (x) => { if (!x.first) back += 1; };
function pump() {
  clearTimeout(timer);
  timer = 0;
  while (queue.length && ready(queue[0])) { const x = queue.shift(); start(x); x.go(); }
  const note = document.getElementById('netNote');
  // 只是在等前面的请求回来就不提示，额度快满才提示
  if (note) note.hidden = !queue.length || (!queue[0].first && back >= cap());
  if (queue.length) timer = setTimeout(pump, 1000);
}

/** 正在看的币插到后台请求前面 */
const wait = (x) => new Promise((go) => {
  const at = x.first ? queue.findIndex((q) => !q.first) : -1;
  queue.splice(at < 0 ? queue.length : at, 0, { ...x, go });
  if (!timer) timer = setTimeout(pump, 1000);
});

/** 替换全局 fetch，只管币安合约，其他地址原样通过 */
export function initBudget(scope = window) {
  const raw = scope.fetch.bind(scope);
  scope.fetch = async (url, opts) => {
    if (typeof url !== 'string' || !url.startsWith(HOST)) return raw(url, opts);
    let o = opts;
    const x = { w: weightOf(url), first: isWatching(url) };
    if ((x.first || !queue.length) && ready(x)) start(x);
    else {
      await wait(x);
      // 排队时原来的限时已经在走，轮到时重新计时
      if (opts?.signal) o = { ...opts, signal: AbortSignal.timeout(15000) };
    }
    let open = !x.first;
    const done = () => { if (!open) return; open = false; back -= 1; if (queue.length) pump(); };
    try {
      const res = await raw(url, o);
      if (res.status === 429 || res.status === 418) budget.full();
      if (!res.ok || x.first) { done(); return res; }
      // 内容收完才算走完；没人读内容的，15 秒后放行
      const json = res.json.bind(res);
      res.json = () => json().finally(done);
      setTimeout(done, 15000);
      return res;
    } catch (e) { done(); throw e; }
  };
}
if (typeof window !== 'undefined') initBudget();
