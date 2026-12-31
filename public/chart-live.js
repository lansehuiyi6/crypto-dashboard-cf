/** 单币页 K 线图：TradingView 开源图表库 + 币安合约 K 线，指标自己算。看得见时每 5 秒更新最后一根 */
import { EMAS, digitsOf, indicatorsOf, mergeBars } from './chart-core.js';
import { srLevels } from './sr-core.js';
import { NAMES, NOTABLE, macdEvents } from './macd-core.js';
import { volumeProfile } from './vp-core.js';
import { vpPrimitive } from './vp-draw.js';

const TFS = [['1m', '1 分钟', 6e4], ['5m', '5 分钟', 3e5], ['15m', '15 分钟', 9e5], ['1h', '1 小时', 36e5], ['4h', '4 小时', 144e5], ['1d', '1 天', 864e5], ['1w', '1 周', 6048e5]];
const PARTS = [['ema', 'EMA'], ['boll', '布林线'], ['sr', '压力 / 支撑'], ['vp', '成交量分布'], ['macd', 'MACD'], ['kdj', 'KDJ'], ['rsi', 'RSI']];
const LS = 'cd:chart';
const N = 499;
const MAX = 3000;
const ZONE = 8 * 3600; // 图表库只认 UTC，时间整体加 8 小时就是北京时间，日期分界也对
const ON_MAIN = ['ema', 'boll', 'sr', 'vp']; // 画在 K 线上的，其余各占一格
const BOLL = '#8b949e';
const SR = { 1: ['#f0883e', '压力'], '-1': ['#39c5cf', '支撑'] }; // 不用红绿，免得和涨跌混
const LINES = ['#e3b341', '#58a6ff', '#bc8cff'];
const $ = (id) => document.getElementById(id);

const saved = (() => { try { return JSON.parse(localStorage.getItem(LS)) || {}; } catch { return {}; } })();
const st = {
  symbol: '', tf: TFS.some(([k]) => k === saved.tf) ? saved.tf : '15m',
  on: Object.fromEntries(PARTS.map(([k]) => [k, saved.on?.[k] !== false])),
  bars: [], ind: null, sr: [], seen: false, ended: false, turn: 0, older: false, at: null,
  vp: null, range: null, pick: null, // range：自己选的那段 [起, 止]；pick：正在选，null 是没在选
  // at：鼠标指着的那根
};
let lib = null;
let ui = null; // { chart, main, set:[[series, 取值]] }

async function klines(symbol, tf, extra = `&limit=${N}`) {
  const res = await fetch(`https://fapi.binance.com/fapi/v1/klines?symbol=${encodeURIComponent(symbol)}&interval=${tf}${extra}`, { signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw Object.assign(new Error('HTTP'), { status: res.status });
  return (await res.json()).map((k) => ({ t: k[0], o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[7] }));
}
const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const note = (text) => { $('coinChartMsg').textContent = text; };

function drop() {
  ui?.chart.remove();
  ui = null;
}

/** 换币、换周期、开关指标、换配色都整个重建，最省事也不会残留 */
function build() {
  drop();
  const box = $('coinChart');
  const [rise, fall] = [css('--rise'), css('--fall')];
  const panes = PARTS.filter(([k]) => !ON_MAIN.includes(k) && st.on[k]).map(([k]) => k);
  box.style.height = `${340 + panes.length * 105}px`;
  const digits = digitsOf(st.bars.at(-1).c);
  const price = { type: 'price', precision: digits, minMove: 1 / 10 ** digits };
  const chart = lib.createChart(box, {
    autoSize: true,
    layout: { background: { color: 'transparent' }, textColor: css('--text-secondary'), fontSize: 12, panes: { separatorColor: css('--border-color'), separatorHoverColor: css('--border-hover') } },
    grid: { vertLines: { color: '#1c222b' }, horzLines: { color: '#1c222b' } },
    crosshair: { mode: 0 },
    rightPriceScale: { borderColor: css('--border-color') },
    timeScale: { borderColor: css('--border-color'), timeVisible: !['1d', '1w'].includes(st.tf), secondsVisible: false, rightOffset: 4 },
    localization: { locale: 'zh-CN', dateFormat: 'yyyy-MM-dd' },
    // 滚轮留给页面上下滚动；缩放用按钮、双指或拖坐标轴
    handleScroll: { mouseWheel: false, vertTouchDrag: false },
    handleScale: { mouseWheel: false },
  });
  const main = chart.addSeries(lib.CandlestickSeries, { upColor: rise, downColor: fall, wickUpColor: rise, wickDownColor: fall, borderVisible: false, priceFormat: price });
  const set = [];
  const line = (color, pane, get, opt = {}) => set.push([chart.addSeries(lib.LineSeries, { color, lineWidth: 1, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false, ...opt }, pane), get]);
  if (st.on.ema) EMAS.forEach((_, i) => line(LINES[i], 0, (d) => d.ema[i], { priceFormat: price }));
  if (st.on.boll) ['up', 'mid', 'low'].forEach((x) => line(BOLL, 0, (d) => d.boll[x], { priceFormat: price, lineStyle: x === 'mid' ? 2 : 0 }));
  panes.forEach((k, i) => {
    const p = i + 1;
    if (k === 'macd') {
      const f = { priceFormat: { type: 'price', precision: Math.min(10, digits + 1), minMove: 1 / 10 ** Math.min(10, digits + 1) } };
      set.push([chart.addSeries(lib.HistogramSeries, { priceLineVisible: false, lastValueVisible: false, ...f }, p), (d) => d.macd.hist, (v) => (v >= 0 ? rise : fall)]);
      line(LINES[0], p, (d) => d.macd.dif, f);
      line(LINES[1], p, (d) => d.macd.dea, f);
    } else {
      const f = { priceFormat: { type: 'price', precision: 1, minMove: 0.1 } };
      if (k === 'kdj') ['k', 'd', 'j'].forEach((x, n) => line(LINES[n], p, (d) => d.kdj[x], f));
      else line(LINES[2], p, (d) => d.rsi, f);
      const guide = set.at(-1)[0];
      for (const v of k === 'kdj' ? [20, 80] : [30, 70]) guide.createPriceLine({ price: v, color: '#484f58', lineWidth: 1, lineStyle: 2, axisLabelVisible: false });
    }
  });
  chart.panes().forEach((p, i) => p.setStretchFactor(i ? 1 : 3.2));
  ui = { chart, main, set, sr: [], srKey: '', vp: null, poc: null };
  if (st.on.vp) {
    const time = (t) => t / 1000 + ZONE;
    ui.vp = vpPrimitive(() => st.vp && { profile: st.vp, ...(st.range ? { from: time(st.range[0]), to: time(st.range[1]) } : {}) });
    main.attachPrimitive(ui.vp);
  }
  if (st.on.macd) ui.marks = lib.createSeriesMarkers(main, []);
  chart.subscribeClick(pickBar);
  chart.subscribeCrosshairMove((e) => { st.at = e.point && e.time != null ? e.time : null; legend(); });
  chart.timeScale().subscribeVisibleLogicalRangeChange((r) => { if (r && r.from < 15) loadOlder(); if (!st.range) drawVp(); });
  fill();
  chart.timeScale().setVisibleLogicalRange({ from: st.bars.length - Math.min(st.bars.length, box.clientWidth < 600 ? 60 : 140), to: st.bars.length + 4 });
}

function fill() {
  st.ind = indicatorsOf(st.bars);
  const time = st.bars.map((b) => b.t / 1000 + ZONE);
  ui.main.setData(st.bars.map((b, i) => ({ time: time[i], open: b.o, high: b.h, low: b.l, close: b.c })));
  for (const [series, get, color] of ui.set) {
    const v = get(st.ind);
    series.setData(time.map((t, i) => (Number.isFinite(v[i]) ? { time: t, value: v[i], ...(color ? { color: color(v[i]) } : {}) } : { time: t })));
  }
  drawSr();
  drawMacd();
  drawVp();
  legend();
}

/** 压力 / 支撑只看已收盘的 K 线，收一根才重算 */
function drawSr() {
  if (!st.on.sr) return;
  const closed = st.bars.slice(0, -1);
  const key = `${closed.length}|${closed.at(-1)?.t}`;
  if (key === ui.srKey) return;
  ui.srKey = key;
  ui.sr.forEach((x) => ui.main.removePriceLine(x));
  st.sr = srLevels(closed);
  ui.sr = st.sr.map((x) => ui.main.createPriceLine({ price: x.price, color: SR[x.side][0], lineWidth: 1, lineStyle: 2, axisLabelVisible: true, title: `${SR[x.side][1]} ${x.n} 次` }));
}

/** MACD 形态标在确认的那根 K 线上，不往回挪，免得看着像提前知道；普通的金叉死叉太多，不标 */
function drawMacd() {
  if (!ui.marks) return;
  const closed = st.bars.slice(0, -1);
  const key = `${closed.length}|${closed.at(-1)?.t}`;
  if (key === ui.macdKey) return;
  ui.macdKey = key;
  ui.marks.setMarkers(macdEvents(closed).events.filter((e) => NOTABLE.includes(e.type)).map((e) => {
    const [name, side] = NAMES[e.type];
    return { time: e.t / 1000 + ZONE, position: side < 0 ? 'aboveBar' : 'belowBar', shape: side < 0 ? 'arrowDown' : 'arrowUp', color: SR[-side][0], text: name.replace(/^水[上下]|双线/, ''), size: 0.8 };
  }));
}

/** 成交量分布：选了一段就算那一段，没选就算屏幕上看得见的 */
function drawVp() {
  if (!ui?.vp) return;
  const seen = ui.chart.timeScale().getVisibleLogicalRange();
  const part = st.range ? st.bars.filter((b) => b.t >= st.range[0] && b.t <= st.range[1])
    : seen ? st.bars.slice(Math.max(0, Math.ceil(seen.from)), Math.max(0, Math.floor(seen.to) + 1)) : [];
  st.vp = part.length ? volumeProfile(part) : null;
  if (!st.vp) { if (ui.poc) ui.main.removePriceLine(ui.poc); ui.poc = null; } else {
    const opt = { price: st.vp.poc, color: '#c9d1d9', lineWidth: 1, lineStyle: 0, axisLabelVisible: true, title: '成交最多' };
    if (ui.poc) ui.poc.applyOptions(opt); else ui.poc = ui.main.createPriceLine(opt);
  }
  ui.vp.refresh();
  if (st.ind) legend();
}

/** 固定区间：点两根 K 线，先后不限 */
function pickBar(e) {
  if (!st.pick || e.logical == null) return;
  const b = st.bars[Math.max(0, Math.min(st.bars.length - 1, Math.round(e.logical)))];
  st.pick.push(b.t);
  if (st.pick.length === 1) { note('再点一下另一头的 K 线。'); return; }
  if (st.pick[0] === st.pick[1]) { st.pick.pop(); note('两头不能是同一根，再点一下另一头。'); return; }
  st.range = [...st.pick].sort((a, c) => a - c);
  st.pick = null;
  note('');
  bar();
  drawVp();
}

/** 上方那几行读数：鼠标指着哪根就显示哪根，平时是最新一根 */
function legend() {
  const at = st.at == null ? -1 : st.bars.findIndex((b) => b.t / 1000 + ZONE === st.at);
  const i = at < 0 ? st.bars.length - 1 : at;
  const b = st.bars[i];
  if (!b || !st.ind) return;
  const n = digitsOf(b.c);
  const f = (v, d) => (Number.isFinite(v) ? v.toFixed(d) : '--');
  const one = (name, v, d, color) => `<span style="color:${color}">${name} ${f(v, d)}</span>`;
  const { ema, macd, kdj, rsi, boll } = st.ind;
  const rows = [`开 ${f(b.o, n)}　高 ${f(b.h, n)}　低 ${f(b.l, n)}　收 ${f(b.c, n)}　<span class="${b.c >= b.o ? 'is-rise' : 'is-fall'}">${b.c >= b.o ? '+' : ''}${((b.c / b.o - 1) * 100).toFixed(2)}%</span>`];
  if (st.on.ema) rows.push(EMAS.map((x, k) => one(`EMA${x}`, ema[k][i], n, LINES[k])).join(''));
  if (st.on.boll) rows.push(one('布林 上', boll.up[i], n, BOLL) + one('中', boll.mid[i], n, BOLL) + one('下', boll.low[i], n, BOLL));
  if (st.on.sr) rows.push(st.sr.length ? [...st.sr].sort((a, c) => c.price - a.price).map((x) => one(SR[x.side][1], x.price, n, SR[x.side][0])).join('') : '<span>附近没有压力 / 支撑</span>');
  if (st.on.vp && st.vp) rows.push(`<span>成交量分布（${st.range ? '选的那段' : '屏幕上这段'}）</span>` + one('成交最多', st.vp.poc, n, '#c9d1d9') + `<span style="color:${LINES[1]}">七成成交在 ${f(st.vp.val, n)} ～ ${f(st.vp.vah, n)}</span>`);
  if (st.on.macd) rows.push(one('MACD 快线', macd.dif[i], n + 1, LINES[0]) + one('慢线', macd.dea[i], n + 1, LINES[1]) + `<span>柱 ${f(macd.hist[i], n + 1)}</span>`);
  if (st.on.kdj) rows.push(['k', 'd', 'j'].map((x, k) => one(x.toUpperCase(), kdj[x][i], 1, LINES[k])).join(''));
  if (st.on.rsi) rows.push(one('RSI14', rsi[i], 1, LINES[2]));
  $('coinChartLegend').innerHTML = rows.map((r) => `<div>${r}</div>`).join('');
}

async function load() {
  const { symbol, tf } = st;
  const turn = ++st.turn;
  st.bars = [];
  st.at = null;
  st.ended = false;
  st.vp = null;
  if (st.range || st.pick) { st.range = null; st.pick = null; bar(); }
  drop();
  $('coinChartLegend').innerHTML = '';
  if (!symbol) return;
  note('正在读 K 线…');
  try {
    const [mod, bars] = await Promise.all([lib || import('./chart-lib.js'), klines(symbol, tf)]);
    lib = mod;
    if (turn !== st.turn) return; // 读的时候又换了币或周期
    if (bars.length < 2) { note('上线不久，K 线不够。'); return; }
    st.bars = bars;
    st.ended = bars.length < N;
    note('');
    build();
  } catch (e) {
    if (turn !== st.turn) return;
    if (!e.status && e.name !== 'TimeoutError') console.warn('chart', symbol, e);
    note(e.status === 400 ? '币安没有这个合约，没有图。' : 'K 线图没读到，稍后自动重试。');
  }
}

/** 往左拖到头时补更早的 */
async function loadOlder() {
  if (st.older || st.ended || st.bars.length >= MAX || !ui) return;
  st.older = true;
  const { turn } = st;
  try {
    const old = await klines(st.symbol, st.tf, `&limit=${N}&endTime=${st.bars[0].t - 1}`);
    if (turn !== st.turn || !ui) return;
    st.ended = old.length < N;
    if (!old.length) return;
    const view = ui.chart.timeScale().getVisibleRange();
    st.bars = mergeBars(old, st.bars);
    fill();
    if (view) ui.chart.timeScale().setVisibleRange(view);
  } catch { /* 再拖一次会重试 */ } finally { st.older = false; }
}

const active = () => st.symbol && st.seen && !document.hidden && document.body.dataset.page === 'coin';
let ticking = false;
let failedAt = 0;
async function tick() {
  if (!active() || ticking) return;
  const { turn } = st;
  if (!st.bars.length) {
    if (/重试/.test($('coinChartMsg').textContent) && Date.now() - failedAt > 30000) { failedAt = Date.now(); load(); }
    return;
  }
  ticking = true;
  try {
    // 离开页面久了会缺几根，缺多少补多少
    const ms = TFS.find(([k]) => k === st.tf)[2];
    const gap = Math.ceil((Date.now() - st.bars.at(-1).t) / ms) + 1;
    if (gap >= N) { ticking = false; load(); return; }
    const fresh = await klines(st.symbol, st.tf, `&limit=${Math.max(2, gap)}`);
    if (turn !== st.turn || !ui) return;
    st.bars = mergeBars(st.bars, fresh);
    fill();
  } catch { /* 下一轮再试 */ } finally { ticking = false; }
}

function bar() {
  const btn = (attr, k, name, on) => `<button type="button" class="tab-btn${on ? ' active' : ''}" aria-pressed="${on}" data-${attr}="${k}">${name}</button>`;
  const pick = st.on.vp ? `<button type="button" class="tab-btn${st.range || st.pick ? ' active' : ''}" data-ch-pick>${st.pick ? '取消选择' : st.range ? '取消固定区间' : '选固定区间'}</button>` : '';
  const x = [...$('coinChartBar').children].map((el) => el.scrollLeft); // 手机上横着滑过的位置
  $('coinChartBar').innerHTML = `<div class="signal-tabs" role="group" aria-label="K 线周期">${TFS.map(([k, n]) => btn('ch-tf', k, n, k === st.tf)).join('')}</div>
    <div class="signal-tabs" role="group" aria-label="指标和缩放">${PARTS.map(([k, n]) => btn('ch-on', k, n, st.on[k]) + (k === 'vp' ? pick : '')).join('')}<button type="button" class="tab-btn" data-ch-zoom="0.7" aria-label="放大">＋</button><button type="button" class="tab-btn" data-ch-zoom="1.4" aria-label="缩小">－</button><button type="button" class="tab-btn" data-ch-now>回到最新</button></div>`;
  [...$('coinChartBar').children].forEach((el, i) => { el.scrollLeft = x[i] || 0; });
}

export function showChart(symbol) {
  if (symbol === st.symbol) return;
  st.symbol = symbol;
  load();
}

export function initChart() {
  const box = $('coinChart');
  if (!box) return;
  bar();
  $('coinChartBar').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    const { chTf, chOn, chZoom } = b.dataset;
    if (chZoom || 'chNow' in b.dataset) {
      const ts = ui?.chart.timeScale();
      const r = ts?.getVisibleLogicalRange();
      if (!r) return;
      if (!chZoom) ts.scrollToRealTime();
      else ts.setVisibleLogicalRange({ from: r.to - Math.max(15, (r.to - r.from) * chZoom), to: r.to });
      return;
    }
    if ('chPick' in b.dataset) {
      if (!ui) return;
      const off = st.pick || st.range;
      st.range = null;
      st.pick = off ? null : [];
      note(off ? '' : '点一下起点的 K 线，再点一下终点。');
      bar();
      drawVp();
      $('coinChartBar').querySelector('[data-ch-pick]')?.focus({ preventScroll: true });
      return;
    }
    if (chOn === 'vp' && (st.range || st.pick)) { st.range = null; st.pick = null; note(''); }
    if (chTf) st.tf = chTf;
    else st.on[chOn] = !st.on[chOn];
    try { localStorage.setItem(LS, JSON.stringify({ tf: st.tf, on: st.on })); } catch { /* 隐私模式 */ }
    bar();
    $('coinChartBar').querySelector(chTf ? `[data-ch-tf="${chTf}"]` : `[data-ch-on="${chOn}"]`)?.focus({ preventScroll: true });
    if (chTf) load();
    else if (ui) {
      const view = ui.chart.timeScale().getVisibleLogicalRange();
      build();
      if (view) ui.chart.timeScale().setVisibleLogicalRange(view);
    }
  });
  new IntersectionObserver((list) => { st.seen = list.at(-1).isIntersecting; if (st.seen) tick(); }).observe(box);
  // 右上角换涨跌配色时跟着换
  new MutationObserver(() => { if (ui) build(); }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-color'] });
  setInterval(tick, 5000);
}
