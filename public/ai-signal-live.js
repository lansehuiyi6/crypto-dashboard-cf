/** 异动页「AI 信号模拟」时间线。K 线直接用异动雷达那一份，不另外请求币安。不进共振、开仓资格和通知 */
import { esc, pct, px, ago, tone } from './overview.js';
import { trackSignals } from './ai-signal-core.js';

const DAY = 24 * 3600 * 1000;
const PAGE = 12;
const state = { tracks: [], at: 0, kind: 'all', coin: '', more: false };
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

function eventHtml({ track, e }) {
  const { title, body } = eventText(track, e);
  const coin = coinOf(track.symbol);
  return `<li class="ai-ev${Date.now() - e.t < 3600e3 ? ' is-new' : ''}">
    <time datetime="${new Date(e.t).toISOString()}">${esc(clock(e.t))}</time>
    <h4>${esc(title)}</h4>
    <p>${esc(body)}</p>
    <div class="ai-tags"><button type="button" class="ai-tag is-coin" data-ai-coin="${esc(track.symbol)}" title="只看 ${esc(coin)} 的时间线">${esc(coin)}</button>${KINDS[e.kind][1].map(([t, c]) => `<span class="ai-tag is-${c}">${t}</span>`).join('')}<span class="ai-tag">合约</span></div>
  </li>`;
}

function trackHtml(t) {
  const last = t.events.at(-1);
  const label = KINDS[last.kind][1][0][0];
  return `<button type="button" class="ai-track" data-ai-coin="${esc(t.symbol)}" aria-pressed="${state.coin === t.symbol}">
    <strong>${esc(coinOf(t.symbol))}</strong><span class="${tone(t.now)}">${pct(t.now * 100, 1)}</span>
    <small>${esc(ago(t.at))}开始 · 最新：${label}</small></button>`;
}

function paint() {
  const box = $('aiSignalBody');
  if (!box) return;
  const live = state.tracks.filter((t) => !t.end).sort((a, b) => b.at - a.at);
  const match = FILTERS.find(([k]) => k === state.kind)[2];
  const all = state.tracks.filter((t) => !state.coin || t.symbol === state.coin)
    .flatMap((track) => track.events.filter((e) => match(e.kind)).map((e) => ({ track, e })))
    .sort((a, b) => b.e.t - a.e.t || b.track.events.indexOf(b.e) - a.track.events.indexOf(a.e));
  const list = state.more ? all : all.slice(0, PAGE);
  box.innerHTML = `
    <h3>正在追踪 <small>${live.length} 个 · 百分比是开始追踪到现在的涨跌</small></h3>
    <p class="radar-when">从成交额前 80 的合约里选：资金和量价像 ValueScan 会推送的就开始追踪，约 8 小时没有新动静或跌 5% 就移出。按开始时间排列，不代表看好程度。</p>
    <div class="ai-tracks">${live.map(trackHtml).join('') || '<p class="pk-empty">现在没有正在追踪的币。</p>'}</div>
    <div class="signal-tabs">${FILTERS.map(([k, n]) => `<button type="button" class="tab-btn${state.kind === k ? ' active' : ''}" data-ai-kind="${k}">${n}</button>`).join('')}${state.coin ? `<button type="button" class="tab-btn active" data-ai-coin="">只看 ${esc(coinOf(state.coin))} ×</button>` : ''}</div>
    <ol class="ai-line">${list.map(eventHtml).join('') || '<li class="ai-none">近 24 小时没有这类信号。</li>'}</ol>
    ${all.length > PAGE ? `<button type="button" class="tab-btn" data-ai-more>${state.more ? '收起' : `再看 ${all.length - PAGE} 条`}</button>` : ''}`;
}

/** 雷达每轮读完后调用。byCoin: Map<symbol, bars> */
export function updateAiSignals(byCoin) {
  const now = Date.now();
  state.tracks = [...byCoin].flatMap(([symbol, bars]) => trackSignals(symbol, bars))
    .map((t) => ({ ...t, events: t.events.filter((e) => now - e.t < DAY) }))
    .filter((t) => t.events.length);
  state.at = now;
  const badge = $('aiSignalBadge');
  if (badge) badge.textContent = `${byCoin.size} 个合约 · ${clock(now)} 更新`;
  paint();
}

export function initAiSignals() {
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
