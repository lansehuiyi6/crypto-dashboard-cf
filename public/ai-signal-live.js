/** 异动页「AI 信号模拟」时间线。K 线直接用异动雷达那一份，不另外请求币安。不进共振、开仓资格和通知 */
import { coinHref, coinLink } from './coin-link.js';
import { esc, pct, px, ago, tone } from './overview.js';
import { START_P, WARMUP, probability, signalFeatures, trackSignals } from './ai-signal-core.js';
import { fold, isPhone } from './fold.js';
import { doneSum, endedToday, setDone } from './done.js';
import { KLINES, parseBars } from './radar-core.js';

const DAY = 24 * 3600 * 1000;
const pageSize = () => (isPhone() ? 5 : 12);
const state = { tracks: [], at: 0, kind: 'all', coin: '', more: false, byCoin: new Map(), extra: new Map() };
const $ = (id) => document.getElementById(id);
const coinOf = (s) => s.replace(/USDT$/, '');

const usd = (v) => {
  const a = Math.abs(v);
  return `${v < 0 ? '流出' : '流入'} $${a >= 1e8 ? `${(a / 1e8).toFixed(2)} 亿` : a >= 1e4 ? `${(a / 1e4).toFixed(0)} 万` : a.toFixed(0)}`;
};

// 标签的颜色：up 偏多的动静，warn 该收手了，end 结束
const KINDS = {
  'alpha-first': ['资金活跃，首次出现 Alpha 特征', [['Alpha 首次', 'mark'], ['异常活跃', 'up']]],
  alpha: ['合约资金再次异常活跃', [['Alpha', 'mark'], ['异常活跃', 'up']]],
  'short-first': ['合约资金出现短线异动', [['短线异动', 'info'], ['首次异动', 'mark']]],
  short: ['合约资金又一次短线异动', [['短线异动', 'info']]],
  'fomo-first': ['急涨放量，首次出现 FOMO 特征', [['FOMO 首次', 'mark']]],
  fomo: ['交易量激增，追涨情绪升温', [['FOMO', 'mark']]],
  gain: ['', [['上涨止盈', 'up']]],
  weak: ['约 2 小时没有新的资金动静，注意保护本金', [['保护本金', 'warn']]],
  end: ['本轮追踪结束', [['追踪结束', 'end']]],
};
// 状态的颜色故意不用红绿：红绿留给涨跌，状态本身不代表之后会涨还是会跌
const GROUPS = { live: '资金活跃', fomo: 'FOMO', gain: '上涨止盈', weak: '保护本金' };
const GROUP_OF = { 'alpha-first': 'live', alpha: 'live', 'short-first': 'live', short: 'live', 'fomo-first': 'fomo', fomo: 'fomo', gain: 'gain', weak: 'weak', end: 'end' };
export const groupOf = (t) => GROUP_OF[t.events.at(-1).kind];
/** 还有动静的在前，保护本金的在后；同一组里最近有动静的在前 */
export const sortLive = (tracks) => [...tracks].sort((a, b) => (groupOf(a) === 'weak') - (groupOf(b) === 'weak') || b.events.at(-1).t - a.events.at(-1).t || a.symbol.localeCompare(b.symbol));

const FILTERS = [
  ['all', '全部', () => true],
  ['start', '首次异动', (k) => k === 'alpha-first' || k === 'short-first'],
  ['active', '活跃 / FOMO', (k) => ['alpha', 'short', 'fomo', 'fomo-first'].includes(k)],
  ['exit', '止盈 / 减弱 / 结束', (k) => ['gain', 'weak', 'end'].includes(k)],
];

export function eventText(track, e) {
  const coin = coinOf(track.symbol);
  const since = e.price / track.price - 1;
  const [title] = KINDS[e.kind];
  const head = e.kind === 'gain' ? `开始追踪后最高涨幅超过 ${Math.round(e.gain * 100)}%，注意移动止盈` : title;
  const first = e.kind.endsWith('-first') && e.t === track.at;
  const body = [
    `现报 $${px(e.price)}`,
    `24 小时 ${pct(e.d24 * 100, 1)}`,
    first ? '' : `比开始追踪 ${pct(since * 100, 1)}`,
    e.kind === 'end' ? e.why : e.kind === 'gain' || e.kind === 'weak' ? '' : `合约主动买卖 1 小时净${usd(e.net1h)}，24 小时净${usd(e.net24h)}`,
  ].filter(Boolean).join('，');
  return { title: `${coin} ${head}`, body: `${body}。` };
}

const clock = (t) => new Date(t).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });

/** 一轮的开头那条，标上这一轮现在的状态；中途的提醒不标 */
export function statusHtml(track, e) {
  if (e.t !== track.at || (e.kind !== 'alpha-first' && e.kind !== 'short-first')) return '';
  const move = track.end ? track.exit / track.price - 1 : track.now;
  return `<span class="ai-state${track.end ? '' : ' is-live'}" title="从开始追踪的价格算到${track.end ? '追踪结束' : '现在'}">${track.end ? '已结束' : '还在追踪'} <b class="${tone(move)}">${pct(move * 100, 1)}</b></span>`;
}

export function eventHtml({ track, e }, withCoin = true) {
  const { title, body } = eventText(track, e);
  const coin = coinOf(track.symbol);
  return `<li class="ai-ev st-${GROUP_OF[e.kind]}">
    <time datetime="${new Date(e.t).toISOString()}">${esc(clock(e.t))}</time>
    <h4>${esc(title)}${statusHtml(track, e)}</h4>
    <p>${esc(body)}</p>
    <div class="ai-tags">${withCoin ? `${coinLink(track.symbol, 'ai-tag is-coin')}` : ''}${KINDS[e.kind][1].map(([t, c]) => `<span class="ai-tag is-${c}">${t}</span>`).join('')}<span class="ai-tag">合约</span></div>
  </li>`;
}

export function trackHtml(t) {
  const last = t.events.at(-1);
  const label = KINDS[last.kind][1][0][0];
  return `<a class="ai-track st-${groupOf(t)}" href="${coinHref(t.symbol)}">
    <strong>${esc(coinOf(t.symbol))}</strong><span class="${tone(t.now)}">${pct(t.now * 100, 1)}</span>
    <small><b class="ai-st">${label}</b> ${esc(ago(last.t))}</small><small>${esc(ago(t.at))}开始追踪</small></a>`;
}

const doneOf = (t) => ({ ...t, side: 1, entry: t.price, exitAt: t.end, move: t.exit / t.price - 1 });
const doneHtml = (t) => `<a class="ai-track" href="${coinHref(t.symbol)}">
    <strong>${esc(coinOf(t.symbol))}</strong><span class="${tone(t.move)}">${pct(t.move * 100, 1)}</span>
    <small>${esc(ago(t.exitAt))}结束 · ${/5%/.test(t.events.at(-1).why) ? '跌了 5%' : '8 小时没动静'}</small><small>${px(t.entry)} → ${px(t.exit)}</small></a>`;

/** 选中一个币时的说明：在不在追踪、现在离触发还差多少 */
function coinHtml() {
  const bars = state.byCoin.get(state.coin) || state.extra.get(state.coin);
  if (!bars) return '';
  const coin = esc(coinOf(state.coin));
  if (bars.length <= WARMUP) return `<div class="ai-one"><strong>${coin}</strong> 上线不久，K 线不够，算不了。</div>`;
  const like = (probability(signalFeatures(bars).at(-1)) * 100).toFixed(1);
  const mine = state.tracks.filter((t) => t.symbol === state.coin);
  const live = mine.find((t) => !t.end);
  const now = live
    ? `正在追踪：${esc(ago(live.at))}开始，起始价 ${px(live.price)}，到现在 <span class="${tone(live.now)}">${pct(live.now * 100, 1)}</span>`
    : mine.length ? '近 24 小时有过信号，已经结束' : '近 24 小时没有触发过信号';
  return `<div class="ai-one"><strong>${coin}</strong> 现价 ${px(bars.at(-1).c)} · ${now}。<br>现在和 ValueScan 会推送的样子的相似度 ${like}%，到 ${(START_P * 100).toFixed(1)}% 才会开始追踪。这不是上涨概率。</div>`;
}

async function readExtra(symbol) {
  const res = await fetch(`https://fapi.binance.com/fapi/v1/klines?symbol=${encodeURIComponent(symbol)}&interval=15m&limit=${KLINES}`, { signal: AbortSignal.timeout(15000) });
  if (res.status === 400) throw new Error('币安没有这个合约');
  if (!res.ok) throw new Error('币安暂时读不到，稍后再试');
  return parseBars(await res.json());
}

const recent = (tracks) => tracks.map((t) => ({ ...t, events: t.events.filter((e) => Date.now() - e.t < DAY) }))
  .filter((t) => t.events.length);

function rebuild() {
  state.tracks = recent([...state.byCoin, ...state.extra].flatMap(([s, bars]) => trackSignals(s, bars)));
}

async function pickCoin(text) {
  const msg = $('aiPickMsg');
  const raw = text.trim().toUpperCase().replace(/[^\p{L}\p{N}]/gu, '').replace(/USDT$/, '');
  msg.textContent = '';
  let symbol = '';
  if (raw) {
    symbol = [`${raw}USDT`, `1000${raw}USDT`].find((s) => state.byCoin.has(s)) || `${raw}USDT`;
    if (!state.byCoin.has(symbol)) {
      msg.textContent = '正在读…';
      try {
        const bars = await readExtra(symbol);
        state.extra = new Map([[symbol, bars]]);
        rebuild();
        msg.textContent = '不在成交额前 80，单独读取';
      } catch (e) {
        msg.textContent = e.name === 'TimeoutError' || e instanceof TypeError ? '币安暂时读不到，稍后再试' : e.message;
        return;
      }
    }
  }
  state.coin = symbol;
  state.kind = 'all';
  state.more = false;
  paint();
}

function paint() {
  const box = $('aiSignalBody');
  if (!box) return;
  const live = state.tracks.filter((t) => !t.end && state.byCoin.has(t.symbol));
  const count = (g) => live.filter((t) => groupOf(t) === g).length;
  const done = endedToday(state.tracks.filter((t) => t.end && state.byCoin.has(t.symbol)).map(doneOf));
  const match = FILTERS.find(([k]) => k === state.kind)[2];
  const all = state.tracks.filter((t) => !state.coin || t.symbol === state.coin)
    .filter((t) => state.coin || state.byCoin.has(t.symbol))
    .flatMap((track) => track.events.filter((e) => match(e.kind)).map((e) => ({ track, e })))
    .sort((a, b) => b.e.t - a.e.t || b.track.events.indexOf(b.e) - a.track.events.indexOf(a.e));
  const PAGE = pageSize();
  const list = state.more ? all : all.slice(0, PAGE);
  const sorted = sortLive(live);
  const busy = sorted.filter((t) => groupOf(t) !== 'weak');
  const weak = sorted.filter((t) => groupOf(t) === 'weak');
  box.innerHTML = `
    <h3>正在追踪 <small>${live.length} 个 · 百分比是开始追踪到现在的涨跌</small></h3>
    <p class="radar-when">从成交额前 80 的合约里选：资金和量价像 ValueScan 会推送的就开始追踪，约 8 小时没有新动静或跌 5% 就移出。</p>
    <p class="ai-key">${Object.entries(GROUPS).map(([g, n]) => `<span class="st-${g}"><b class="ai-st">${n}</b> ${count(g)}</span>`).join('')}<small>颜色只表示最近一条是什么，不代表接下来涨跌。保护本金 = 约 2 小时没有新的资金动静，排在后面。</small></p>
    <div class="ai-tracks">${busy.map(trackHtml).join('') || `<p class="pk-empty">${live.length ? '现在都是保护本金。' : '现在没有正在追踪的币。'}</p>`}</div>
    ${weak.length ? fold('ai-weak', `保护本金 <small>${weak.length} 个</small>`, `<div class="ai-tracks">${weak.map(trackHtml).join('')}</div>`) : ''}
    ${fold('ai-done', `24 小时内已结束 <small>${done.length} 个 · 按开始追踪时做多、追踪结束时平掉算</small>`, `${doneSum(done)}<div class="ai-tracks is-done">${done.map(doneHtml).join('') || '<p class="pk-empty">没有。</p>'}</div>`)}
    ${coinHtml()}<div class="signal-tabs">${FILTERS.map(([k, n]) => `<button type="button" class="tab-btn${state.kind === k ? ' active' : ''}" data-ai-kind="${k}">${n}</button>`).join('')}${state.coin ? `<button type="button" class="tab-btn active" data-ai-coin="">只看 ${esc(coinOf(state.coin))} ×</button>` : ''}</div>
    <ol class="ai-line">${list.map((x) => eventHtml(x)).join('') || '<li class="ai-none">近 24 小时没有这类信号。</li>'}</ol>
    ${all.length > PAGE ? `<button type="button" class="tab-btn" data-ai-more>${state.more ? '收起' : `再看 ${all.length - PAGE} 条`}</button>` : ''}`;
}

/** 雷达每轮读完后调用。byCoin: Map<symbol, bars> */
export function updateAiSignals(byCoin) {
  const now = Date.now();
  state.byCoin = byCoin;
  const list = $('aiPickList');
  if (list) list.innerHTML = [...byCoin.keys()].map((s) => `<option value="${esc(coinOf(s))}"></option>`).join('');
  const old = state.extra;
  state.extra = new Map();
  rebuild();
  // 正在看的币不在前 80 里：跟着每轮一起更新，读不到就先留旧的
  if (state.coin && !byCoin.has(state.coin)) {
    const symbol = state.coin;
    if (old.has(symbol)) { state.extra = old; rebuild(); }
    readExtra(symbol).then((bars) => {
      if (state.coin !== symbol) return;
      state.extra = new Map([[symbol, bars]]);
      rebuild();
      paint();
    }).catch(() => {});
  }
  state.at = now;
  setDone('ai', endedToday(state.tracks.filter((t) => t.end && byCoin.has(t.symbol)).map(doneOf)));
  const badge = $('aiSignalBadge');
  if (badge) badge.textContent = `${byCoin.size} 个合约 · ${clock(now)} 更新`;
  paint();
}

export function initAiSignals() {
  $('aiPick')?.addEventListener('submit', (e) => {
    e.preventDefault();
    if (state.at) pickCoin($('aiPickCoin').value);
    else $('aiPickMsg').textContent = '合约还在读，稍等几秒';
  });
  const box = $('aiSignalBody');
  if (!box) return;
  box.addEventListener('click', (ev) => {
    const b = ev.target.closest('button');
    if (!b) return;
    if (b.dataset.aiKind) state.kind = b.dataset.aiKind;
    else if ('aiMore' in b.dataset) state.more = !state.more;
    else if ('aiCoin' in b.dataset) { state.coin = state.coin === b.dataset.aiCoin ? '' : b.dataset.aiCoin; state.more = false; }
    paint();
  });
}
