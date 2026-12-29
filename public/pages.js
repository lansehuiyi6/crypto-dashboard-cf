/** 分页、配色开关、按页加载。所有栏目都还在 DOM 里，只切换显示。 */

const PAGES = ['home', 'radar', 'reversal', 'engine', 'coin', 'money', 'study'];
const LS_COLOR = 'cd:color';
const jobs = [];
const listeners = [];
let coinArg = '';
let started = false;

function parseHash() {
  const [page, arg] = decodeURIComponent(location.hash.slice(1)).split('/');
  return { page: PAGES.includes(page) ? page : 'home', arg: arg || '' };
}

export const currentPage = () => document.body.dataset.page || 'home';

function run(job, force) {
  if (!force && Date.now() - job.at < job.every) return;
  job.at = Date.now();
  Promise.resolve().then(() => job.fn()).catch((e) => console.warn('page job failed', e));
}

/** 只在某一页打开时才跑的加载；离开后暂停，回来时过期就补一次 */
export function pageJob(page, every, fn) {
  const job = { page, every, fn, at: 0 };
  jobs.push(job);
  // 开页之后才登记的，当前页就要用就马上跑，不等下一次 15 秒检查
  if (started && page === currentPage()) run(job);
}

export function runPageJobs(force = false) {
  for (const job of jobs) {
    if (job.page === currentPage()) run(job, force);
    else if (force) job.at = 0;
  }
}

export function onPage(fn) {
  listeners.push(fn);
}

function apply(first = false) {
  const { page, arg } = parseHash();
  const changed = page !== document.body.dataset.page;
  document.body.dataset.page = page;
  if (page === 'coin') coinArg = arg;
  document.querySelectorAll('[data-nav]').forEach((a) => {
    if (a.dataset.nav === page) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
  if (changed && !first) window.scrollTo(0, 0);
  listeners.forEach((fn) => fn(page, coinArg));
  runPageJobs();
}

function applyColor(mode) {
  document.documentElement.dataset.color = mode;
  const btn = document.getElementById('colorBtn');
  if (btn) btn.textContent = mode === 'red-up' ? '红涨绿跌' : '绿涨红跌';
}

export function initPages() {
  let mode = 'green-up';
  try { mode = localStorage.getItem(LS_COLOR) || mode; } catch { /* 隐私模式 */ }
  applyColor(mode);
  document.getElementById('colorBtn')?.addEventListener('click', () => {
    mode = mode === 'red-up' ? 'green-up' : 'red-up';
    applyColor(mode);
    try { localStorage.setItem(LS_COLOR, mode); } catch { /* 隐私模式 */ }
  });
  document.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-jump]');
    if (btn) document.getElementById(btn.dataset.jump)?.scrollIntoView({ block: 'start' });
  });
  window.addEventListener('hashchange', () => apply());
  apply(true);
  started = true;
  setInterval(() => runPageJobs(), 15000);
}
