/** 单币页最上面三块：接下来怎么走、资金费率和大户持仓、AI 信号时间线。只展示，不进共振、开仓资格和通知 */
import { initChart, showChart } from './chart-live.js';
import { contractInfo } from './fapi-shared.js';
import { ago, esc, overviewState, pct, px } from './overview.js';
import { LABELS, rate } from './rating-core.js';
import { liqLevels } from './liq-core.js';
import { wallsOf } from './wall-core.js';
import { macdPlays, macdRead } from './macd-core.js';
import { CANDLE_UP, candleRead } from './candle-core.js';
import { digitsOf } from './chart-core.js';
import { HOUR, TFS, crowdNote, leanOf, positionRows, ranges, ratingNote, shortRanges, sideText } from './coin-core.js';
import { START_P, WARMUP, probability, signalFeatures, trackSignals } from './ai-signal-core.js';
import { eventHtml } from './ai-signal-live.js';
import { KLINES, parseBars } from './radar-core.js';

const F = 'https://fapi.binance.com';
const KEEP = 5 * 60 * 1000;
const PAGE = 4;
const cache = new Map(); // symbol → { at, ... }
const walls = new Map(); // symbol → { at, data }，挂单变得快，每分钟更新
const quick = new Map(); // symbol → { at, ratings }，1m / 5m / 15m 单独每分钟更新
const LONG = TFS.filter((t) => !t.short);
const SHORT = TFS.filter((t) => t.short);
const QUICK_KEEP = 50 * 1000;
const QUICK_OLD = 4 * 60 * 1000; // 再旧就不显示，免得把几分钟前的 1 分钟评级当成现在
const $ = (id) => document.getElementById(id);
let now = { coin: '', symbol: '', watched: true };
let onWatch = null;
let tf = '4h';
let more = false;

async function get(path) {
  const res = await fetch(F + path, { signal: AbortSignal.timeout(15000) });
  if (res.ok) return res.json();
  throw Object.assign(new Error(res.status === 400 ? '币安没有这个合约' : res.status === 429 || res.status === 418 ? '币安限频，稍后自动重试' : '币安暂时读不到'), { status: res.status });
}
const quiet = (p) => p.catch(() => null);
const toBars = (raw) => raw.filter((k) => k[6] < Date.now()).map((k) => ({ t: k[0], o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[5] }));

/** 零轴回踩战法走到哪一步；刚走完的（3 根内）也说一声 */
function playOf(b) {
  const { plays, now: cur, end } = macdPlays(b);
  const p = plays.at(-1);
  return { cur, end, last: p && p.type === 'break' && b.length - 1 - p.i < 3 ? { ...p, ago: b.length - 1 - p.i } : null };
}

async function read(symbol) {
  const kl = (i, n) => get(`/fapi/v1/klines?symbol=${encodeURIComponent(symbol)}&interval=${i}&limit=${n}`);
  // 先读一个，没有这个合约就不再发其他请求
  const h1 = await kl('1h', 499);
  const ratio = (name, pick) => quiet(get(`/futures/data/${name}?symbol=${encodeURIComponent(symbol)}&period=1h&limit=26`).then((a) => a.map((x) => ({ t: x.timestamp, v: +x[pick] })).filter((x) => Number.isFinite(x.v))));
  const [h4, d1, m15, prem, past, topPos, topAcc, all, taker, oi, oi15] = await Promise.all([
    quiet(kl('4h', 499)), quiet(kl('1d', 499)), quiet(kl('15m', KLINES)),
    quiet(get(`/fapi/v1/premiumIndex?symbol=${encodeURIComponent(symbol)}`)),
    quiet(get(`/fapi/v1/fundingRate?symbol=${encodeURIComponent(symbol)}&limit=2`)),
    ratio('topLongShortPositionRatio', 'longAccount'), ratio('topLongShortAccountRatio', 'longAccount'),
    ratio('globalLongShortAccountRatio', 'longAccount'), ratio('takerlongshortRatio', 'buySellRatio'),
    ratio('openInterestHist', 'sumOpenInterest'),
    quiet(get(`/futures/data/openInterestHist?symbol=${encodeURIComponent(symbol)}&period=15m&limit=500`)),
  ]);
  const hours = past && past.length === 2 ? Math.min(8, Math.max(1, Math.round((past[1].fundingTime - past[0].fundingTime) / HOUR))) : 8;
  const bars = { '1h': toBars(h1), '4h': h4 && toBars(h4), '1d': d1 && toBars(d1) };
  const m = m15 && parseBars(m15);
  const feats = m && m.length > WARMUP ? signalFeatures(m) : null;
  return {
    at: Date.now(),
    price: +h1.at(-1)[4],
    chg: h1.length > 24 ? (h1.at(-1)[4] / h1.at(-25)[4] - 1) * 100 : null,
    ratings: Object.fromEntries(LONG.map((t) => [t.tf, bars[t.tf] ? rate(bars[t.tf]) : null])),
    ranges: ranges(bars['1h'].map((b) => b.c)),
    rows: positionRows({ funding: prem && prem.nextFundingTime > 0 ? { rate: +prem.lastFundingRate, hours } : null, topPos, topAcc, all, taker, oi }),
    liq: m && oi15 ? liqLevels(m, oi15.map((x) => ({ t: x.timestamp, v: +x.sumOpenInterest }))) : null,
    macd: [['15 分钟', m, 0.25, '15m'], ['1 小时', bars['1h'], 1, '1h'], ['4 小时', bars['4h'], 4, '4h'], ['1 天', bars['1d'], 24, '1d']]
      .map(([name, b, hours, key]) => ({ name, hours, key, r: b && macdRead(b), candles: b ? candleRead(b) : [], play: b && playOf(b) })),
    crowd: crowdNote(topPos, all),
    tracks: feats && trackSignals(symbol, m, feats),
    like: feats && probability(feats.at(-1)),
    noAi: m15 ? (feats ? '' : '上线不久，K 线不够，算不了。') : 'K 线这次没读到，稍后自动重试。',
  };
}

const cls = (b) => (b > 2 ? 'is-long' : b < 2 ? 'is-short' : '');
function gauge(name, g) {
  // 半圆从左（-1）到右（+1）
  const deg = Math.max(-1, Math.min(1, g.score)) * 90;
  const arc = (i) => {
    const a = (d) => { const r = ((d - 180) * Math.PI) / 180; return `${(60 + 50 * Math.cos(r)).toFixed(1)} ${(60 + 50 * Math.sin(r)).toFixed(1)}`; };
    return `<path class="cg-${i}" d="M${a(i * 36 + 2)} A50 50 0 0 1 ${a(i * 36 + 34)}"/>`;
  };
  return `<div class="cg"><svg viewBox="0 0 120 68" aria-hidden="true">${[0, 1, 2, 3, 4].map(arc).join('')}<line x1="60" y1="60" x2="60" y2="22" transform="rotate(${deg.toFixed(1)} 60 60)"/><circle cx="60" cy="60" r="4"/></svg>
    <small>${name}</small><strong class="${cls(g.bucket)}">${LABELS[g.bucket]}</strong><span>空 ${g.sell} · 中 ${g.flat} · 多 ${g.buy}</span></div>`;
}

const num = (v) => (Math.abs(v) >= 1000 ? v.toLocaleString('en-US', { maximumFractionDigits: 1 }) : Number(v.toPrecision(5)).toString());
const actText = { 1: '多', 0: '中性', '-1': '空' };
const rowsHtml = (rows) => `<table class="cg-table"><tbody>${rows.map((x) => `<tr><td>${esc(x.name)}</td><td>${Number.isFinite(x.value) ? num(x.value) : '—'}</td><td class="${cls(x.act + 2)}">${Number.isFinite(x.value) ? actText[x.act] : '不够算'}</td></tr>`).join('')}</tbody></table>`;

function outlookHtml(d) {
  const t = TFS.find((x) => x.tf === tf);
  const q = quick.get(now.symbol);
  const all = { ...d.ratings, ...(q && Date.now() - q.at < QUICK_OLD ? q.ratings : {}) };
  const r = all[tf];
  const lean = leanOf(LONG.map((x) => d.ratings[x.tf]));
  const near = q && Date.now() - q.at < QUICK_OLD ? q.ranges : [];
  const deg = (v) => (Math.abs(v) < 1 ? 2 : 1);
  const span = [...near, ...d.ranges].map((x) => `<li><small>未来 ${x.name}</small><strong>${px(x.lo)} ～ ${px(x.hi)}</strong><span>${x.down.toFixed(deg(x.down))}% ～ +${x.pct.toFixed(deg(x.pct))}%</span><span class="co-half">一半时候在 ${px(x.half.lo)} ～ ${px(x.half.hi)}</span></li>`).join('');
  return `<p class="co-lean"><strong class="${lean?.dir === 'up' ? 'is-long' : lean?.dir === 'down' ? 'is-short' : ''}">${lean ? lean.text : 'K 线不够，判断不了'}</strong><span>看 1 小时、4 小时和 1 天。这是现在的走势，不是预测。检验过 45 个币近 2 年，接下来涨还是跌，这些指标分不出来，别只凭它开单。${now.coin === 'XAU' ? '黄金没有单独检验过。' : ''}</span></p>
    <h3>价格大概会落在哪里</h3>
    ${span ? `<ul class="co-span">${span}</ul><p class="radar-when">大字是约 80% 的时候会落在的范围，下面是更窄、但只有一半把握的范围。说的是到时间那一刻的价格，中途可能碰到更远。15 分钟和 1 小时用 16 个币 120 天检验，4 小时和 24 小时用 45 个币近 2 年。行情突然变剧烈、新币会更不准。只说幅度，不说方向。</p>` : '<p class="radar-when">上线不满 7 天，算不了。</p>'}
    <h3>技术评级</h3>
    <div class="co-tfs" role="group" aria-label="评级周期">${TFS.map((x) => `<button type="button" class="tab-btn${x.tf === tf ? ' active' : ''}" aria-pressed="${x.tf === tf}" data-co-tf="${x.tf}">${x.name}<b class="${all[x.tf] ? cls(all[x.tf].bucket) : ''}">${all[x.tf] ? LABELS[all[x.tf].bucket] : '…'}</b></button>`).join('')}</div>
    ${r ? `<div class="cg-row">${gauge('震荡指标', r.osc)}${gauge('综合', r)}${gauge('均线', r.ma)}</div>
    <p class="co-hist">${esc(ratingNote(t, r))}。</p>
    <details class="ema-board-help" data-co-open="rows"><summary>看 26 个指标</summary><div class="cg-lists"><div><h4>震荡指标</h4>${rowsHtml(r.rows.filter((x) => x.group === 'osc'))}</div><div><h4>均线</h4>${rowsHtml(r.rows.filter((x) => x.group === 'ma'))}</div></div>
    <p class="radar-when">按 TradingView 公开的规则自己算，用已经收盘的 K 线；它用正在走的这一根，所以数字会略有不同。<a href="https://www.tradingview.com/symbols/${encodeURIComponent(now.symbol)}.P/technicals/?exchange=BINANCE" target="_blank" rel="noopener">去 TradingView 对照</a></p></details>`
    : `<p class="radar-when">${t.short && !q ? '正在读这个周期的 K 线…' : '这个周期的 K 线没读到或不够，稍后自动重试。'}</p>`}`;
}

const bar = (v) => `<i class="co-bar" aria-hidden="true"><b style="width:${(v * 100).toFixed(1)}%"></b></i>`;
function hlRow() {
  const sc = overviewState.hl && overviewState.hl.scale;
  if (!sc) return '';
  const hit = (sc.coins || []).find((x) => x.coin === now.coin || x.coin === `k${now.coin.replace(/^1000/, '')}`);
  const name = '<strong>聪明钱<small>Hyperliquid 盈利榜</small></strong>';
  if (!hit) return `<li>${name}<span>—</span><p>盈利榜前 300 名在这个币上没有足够大的仓位</p></li>`;
  const sum = hit.longUsd + hit.shortUsd;
  const w = sum ? hit.longUsd / sum : 0.5;
  const m = (v) => (v >= 1e8 ? `$${(v / 1e8).toFixed(2)} 亿` : `$${Math.round(v / 1e4).toLocaleString('en-US')} 万`);
  return `<li>${name}<span class="${w >= 0.55 ? 'is-long' : w <= 0.45 ? 'is-short' : ''}">${sideText(w)}<small>${hit.nLong} 人做多 · ${hit.nShort} 人做空</small></span><p>${bar(w)}多单 ${m(hit.longUsd)}，空单 ${m(hit.shortUsd)}，约每小时更新</p></li>`;
}

function positionHtml(d) {
  const rows = d.rows.map((x) => `<li><strong>${x.name}</strong><span class="${x.dir === 'up' ? 'is-long' : x.dir === 'down' ? 'is-short' : x.tone === 'warn' ? 'is-warn' : ''}">${x.value}<small>${x.sub}</small></span><p>${x.share == null ? '' : bar(x.share)}${x.read}</p></li>`).join('');
  return `${d.crowd ? `<p class="co-hist">${d.crowd}</p>` : ''}<ul class="co-pos">${rows}${hlRow()}</ul>
    ${rows ? '' : '<p class="radar-when">币安这几项这次没读到，稍后自动重试。</p>'}
    <details class="ema-board-help" data-co-open="pos"><summary>能不能用来预测涨跌</summary><div class="ema-board-desc">
      <p><strong>资金费率：</strong>检验了 44 个币近 2 年。常见范围内，之后 24 小时上涨的占 46%～49%，平时 47%，没有区别。低于 -0.05% 时占 43.5%，也没有出现"空头太挤所以反弹"。高于 0.03% 只有 54 次，之后多半下跌，次数太少，只当提醒。</p>
      <p><strong>大户持仓、人数和主动买卖：</strong>币安只给近 30 天，检验的误差很大，看不出能预测涨跌。</p>
      <p><strong>聪明钱：</strong>还没有积累历史，没有检验过。</p>
      <p>把评级、资金费率、涨跌幅和波动一起交给模型，在没见过的 360 天里猜对 52%～54%，和一直猜"跌"差不多。</p>
    </div></details>`;
}

const span = (n, hours) => { const h = n * hours; return n === 0 ? '刚收盘的这根' : h < 1 ? `${Math.round(h * 60)} 分钟前` : h < 48 ? `${Number(h.toFixed(1))} 小时前` : `${Math.round(h / 24)} 天前`; };
const AFTER = { '15m': '4 小时', '1h': '24 小时', '4h': '24 小时', '1d': '3 天' };
function candleText({ candles, key, hours }) {
  if (!candles.length) return '最近 3 根没有常见形态。';
  const up = CANDLE_UP[key];
  return `${candles.map((x) => `<b class="${x.side > 0 ? 'is-long' : 'is-short'}">${x.name}</b>（${span(x.ago, hours)}${x.sweep ? `，刺破近 20 根${x.side > 0 ? '低' : '高'}点又收回` : ''}，书上看${x.side > 0 ? '涨' : '跌'}；${up[x.type] == null ? '检验次数太少' : `检验里 ${AFTER[key]}后上涨占 ${up[x.type]}%，平时 ${up.base}%`}）`).join('、')}。`;
}
function playText({ play, hours }) {
  const { cur, last, end } = play;
  const long = (x) => x.side > 0;
  const done = last ? `<b class="${long(last) ? 'is-long' : 'is-short'}">${long(last) ? '回踩后突破前高' : '反抽后跌破前低'}</b>（${span(last.ago, hours)}，前${long(last) ? '高' : '低'} ${px(last.peak)}，回撤${long(last) ? '低' : '高'}点 ${px(last.stop)}）。` : '';
  if (!cur) return done || (!end ? '最近没有出现过。' : end.why === 'break' ? `这一轮已经${long(end) ? '突破过前高' : '跌破过前低'}，不再算，等双线下次换边。` : `快线${long(end) ? '跌破' : '站上'}了零轴，这一轮作废。`);
  if (cur.stage === 'run') return `${done}双线在零轴${long(cur) ? '上' : '下'}方，还没${long(cur) ? '回撤' : '反抽'}。`;
  return `${done}正在${long(cur) ? '回撤，快线没跌破零轴' : '反抽，快线没站上零轴'}${cur.again ? `，已经再次${long(cur) ? '金叉' : '死叉'}` : ''}。收盘${long(cur) ? '站上' : '跌破'} ${px(cur.peak)} 算突破；快线${long(cur) ? '跌破' : '站上'}零轴就作废。`;
}

function macdHtml(d) {
  const rows = d.macd.map((x0) => {
    const { name, hours, r } = x0;
    if (!r) return `<li><strong>${name}</strong><span>—</span><p>K 线没读到或不够，算不了。</p></li>`;
    const zone = r.zone > 0 ? '水上' : r.zone < 0 ? '水下' : '正在穿零轴';
    const list = r.list.map((x) => `<b class="${x.side > 0 ? 'is-long' : 'is-short'}">${x.name}</b>（${span(x.ago, hours)}）`).join('、');
    return `<li><strong>${name}</strong><span class="${cls(r.zone + 2)}">${zone}<small>快线在慢线${r.over ? '上' : '下'}面</small></span><p><em>MACD</em>${r.cross ? `上次交叉：${r.cross.name}（${span(r.cross.ago, hours)}）。` : ''}${list ? `最近的形态：${list}` : '最近 60 根没有特别的形态。'}<br><em>零轴回踩</em>${playText(x0)}<br><em>K 线</em>${candleText(x0)}</p></li>`;
  }).join('');
  const top = d.macd[1].r?.list.find((x) => x.type === 'top_div' && x.ago < 24);
  return `${top ? `<p class="co-hist"><strong class="is-short">1 小时顶背离，${span(top.ago, 1)}确认。</strong>检验里出现后 24 小时上涨的占 39.6%，平时 46.6%。偏向下跌，但优势很小，待观察。</p>` : ''}<ul class="co-pos">${rows}</ul>
    <details class="ema-board-help" data-co-open="macd"><summary>这些是什么意思，准不准</summary><div class="ema-board-desc">
      <p><strong>只看已经收盘的 K 线。</strong>K 线形态只列最近 3 根里刚出现的。</p>
      <p><strong>零轴回踩战法：</strong>双线站上零轴，回撤时快线不破零轴，收盘再突破前高就做多；做空相反。<strong>检验下来不能照着开单：</strong>1 小时做多 2,509 次，止损放回撤低点，赚到 1 倍止损就走（只吃一口），胜率 46.7%，扣手续费平均 -0.46%；随机时间进场是 46.9% 和 -0.38%，没有区别。拿到死叉再走平均 +0.13%，误差范围 -0.15% 到 +0.40%。15 分钟做多也是亏的。4 小时做多拿到死叉平均 +1.05%，但误差范围 -0.29% 到 +2.65%，还不能算有效。</p>
      <p><strong>K 线形态：</strong>16 种形态检验了 128 组，绝大多数和平时没有稳定区别。锤子线之后上涨的次数略多，但两年分成四段，1 小时上两段赚、两段亏。</p>
      <p><strong>Pinbar：</strong>就是长影线、小实体。跌下来之后的长下影叫锤子线，涨上去之后的长上影叫射击之星。单独检验过"刺破近 20 根低点又收回"：1 小时上 5,315 次，24 小时后上涨占 50.2%，平时 46.6%，做多扣手续费平均 +0.11%，误差范围 -0.34% 到 +0.59%。看跌的扣费后平均是亏的。</p>
      <p><strong>水上 / 水下：</strong>快线和慢线都在零轴上方 / 下方。<strong>高位死叉 / 低位金叉：</strong>交叉时离零轴的距离，在最近 200 根里排前 20%。</p>
      <p><strong>顶背离：</strong>价格创了更高的高点，快线却比上次低一成以上。底背离相反。要等右边再走 3 根才能确认，所以会晚一点出现。</p>
      <p><strong>检验：</strong>1 小时、4 小时和 1 天用 45 个币近 2 年，15 分钟用 16 个币 120 天，10 种形态各看两个时长，一共 80 组。<strong>绝大多数和平时没有区别</strong>，包括高位死叉、双线跌破零轴和底背离。高位死叉在 1 小时上，之后 4 小时平均反而略涨。</p>
      <p><strong>只有 1 小时顶背离有点苗头：</strong>3,007 次，做空拿 24 小时，扣手续费平均 +0.36%，误差范围 -0.07% 到 +0.85%，没设止损，也没算资金费。换 6 种参数方向都一样，但 4 小时周期上没有。</p>
    </div></details>`;
}

const usd = (v) => (v >= 1e8 ? `$${(v / 1e8).toFixed(2)} 亿` : `$${Math.max(1, Math.round(v / 1e4)).toLocaleString('en-US')} 万`);
function liqHtml(d) {
  const L = d.liq;
  const max = L ? Math.max(...[...L.up.list, ...L.down.list].map((x) => x.usd), 1) : 1;
  const side = (g, name, who) => `<div><h3>${name} <small>${who}</small></h3>${g.list.length
    ? `<ul class="co-liq">${g.list.map((x) => `<li><strong>${px(x.price)}</strong><span>${pct(x.dist, 1)}</span><i aria-hidden="true"><b style="width:${((x.usd / max) * 100).toFixed(0)}%"></b></i><small>约 ${usd(x.usd)}</small></li>`).join('')}</ul>` : '<p class="radar-when">附近没有明显的密集区。</p>'}</div>`;
  const hl = overviewState.hl;
  const kilo = /^1000/.test(now.coin); // Hyperliquid 的 kPEPE 就是币安的 1000PEPE
  const real = d.price > 0 && hl && Array.isArray(hl.liqs) ? hl.liqs.filter((x) => x.c === now.coin || (kilo && x.c === `k${now.coin.slice(4)}`))
    .map((x) => ({ ...x, dist: (x.p / d.price - 1) * 100 }))
    // 已经被价格越过的，是快照之后的变化，不再列
    .filter((x) => (x.s > 0 ? x.dist < 0 : x.dist > 0)) : null;
  const near = (s) => real.filter((x) => x.s === s).sort((a, b) => Math.abs(a.dist) - Math.abs(b.dist)).slice(0, 3)
    .map((x) => `<li><strong>${px(x.p)}</strong><span>${pct(x.dist, 1)}</span><small>${s > 0 ? '多单' : '空单'} ${usd(x.u)}</small></li>`).join('');
  return `${L ? `<div class="co-liqs">${side(L.down, '下方', '跌到这里，多单容易爆仓')}${side(L.up, '上方', '涨到这里，空单容易爆仓')}</div>
    <p class="radar-when">只列现价上下 ${L.far.toFixed(0)}% 以内。这是推算的，不是交易所公布的：用近 5 天币安持仓增加时的价格，按 10～100 倍杠杆推出爆仓价。金额主要看相对大小。</p>`
    : '<p class="radar-when">持仓数据没读到，或上线不满 2 天，算不了。</p>'}
    <h3>大户的真实爆仓价 <small>Hyperliquid 盈利榜前 300 名，现价上下约 25% 以内</small></h3>
    ${real == null ? '<p class="radar-when">等下一次每小时扫描。</p>' : real.length ? `<ul class="co-liq is-real">${near(1)}${near(-1)}</ul><p class="radar-when">约每小时更新。他们加减仓或补保证金后，价格会变。</p>` : '<p class="radar-when">这个币附近现在没有。多数大户杠杆低，爆仓价离现价很远。</p>'}
    <details class="ema-board-help" data-co-open="liq"><summary>能不能用来开单</summary><div class="ema-board-desc">
      <p><strong>不会把价格吸过去：</strong>用 16 个币 120 天检验，24 小时内碰到最密的那个点的占 35.1%，碰到反方向同样距离的点也是 35.1%。</p>
      <p><strong>看不出涨跌：</strong>上方清算明显更多时，之后 24 小时上涨的占 42.6%，下方更多时占 48.6%，平时 45.8%，差别都在误差范围内。</p>
      <p><strong>碰到以后也没有规律：</strong>之后 1 小时继续走还是回头，平均差不到 0.1%。</p>
      <p>可以用来提醒自己：止损别正好放在密集区上，那里可能突然加速、滑点变大。这一点没有单独检验。</p>
    </div></details>`;
}

function wallHtml() {
  const hit = walls.get(now.symbol);
  if (!hit) return '<p class="radar-when">正在读…</p>';
  if (!hit.data) return '<p class="radar-when">挂单这次没读到，稍后自动重试。</p>';
  const W = hit.data;
  const max = Math.max(...[...W.buy.list, ...W.sell.list].map((x) => x.usd), 1);
  const price = (p) => (p >= 1000 ? px(p) : p.toFixed(digitsOf(p)));
  const side = (g, name, who) => `<div><h3>${name} <small>${who}，合计 ${usd(g.sum)}</small></h3>${g.list.length
    ? `<ul class="co-liq">${g.list.map((x) => `<li><strong>${price(x.price)}</strong><span>${pct(x.dist, Math.abs(x.dist) < 1 ? 2 : 1)}</span><i aria-hidden="true"><b style="width:${((x.usd / max) * 100).toFixed(0)}%"></b></i><small>${usd(x.usd)}</small></li>`).join('')}</ul>` : '<p class="radar-when">没有特别大的。</p>'}</div>`;
  return `<div class="co-liqs is-wall">${side(W.buy, '下方买单', '等着买的')}${side(W.sell, '上方卖单', '等着卖的')}</div>
    <p class="radar-when">${Date.now() - hit.at < 60000 ? '刚刚' : ago(hit.at)}读的，每分钟更新。币安只公开最近的 1000 档，这个币只够看现价上下 ${W.far.toFixed(W.far < 1 ? 2 : 1)}%${W.far < 1 ? '，范围很窄，更远的大单看不到' : ''}。价格相近的合在一起算，只列比平常大 2 倍以上的。</p>
    <details class="ema-board-help" data-co-open="wall"><summary>能不能用来开单</summary><div class="ema-board-desc">
      <p><strong>不能只凭它开单：</strong>用 16 个币 57 天检验上下 0.2%、1%、5% 内的买卖挂单总量。只有 1% 这一档在 15 分钟内有一点偏向：买单明显更多时上涨的占 48.5%，卖单明显更多时占 45.0%，平时 46.4%，平均涨跌不到 0.02%，不够付手续费。1 小时和 4 小时后基本看不出区别。</p>
      <p><strong>大单随时能撤：</strong>有人会挂出来吓人，价格靠近就撤掉。单个大单能不能挡住价格，没有历史数据，没检验过。</p>
      <p>这里是还没成交的挂单。别人已经开的仓是什么价，币安不公开。</p>
    </div></details>`;
}

function aiHtml(d) {
  if (!d.tracks) return `<p class="radar-when">${d.noAi}</p>`;
  const live = d.tracks.find((t) => !t.end);
  const list = d.tracks.flatMap((track) => track.events.map((e) => ({ track, e })))
    .sort((a, b) => b.e.t - a.e.t || b.track.events.indexOf(b.e) - a.track.events.indexOf(a.e));
  const head = live
    ? `正在追踪：${esc(ago(live.at))}开始，起始价 ${px(live.price)}，到现在 <span class="${live.now >= 0 ? 'is-long' : 'is-short'}">${pct(live.now * 100, 1)}</span>`
    : list.length ? '近 3 天有过信号，已经结束' : '近 3 天没有触发过信号';
  return `<p class="co-hist">${head}。现在和 ValueScan 会推送的样子的相似度 ${(d.like * 100).toFixed(1)}%，到 ${(START_P * 100).toFixed(1)}% 才开始追踪；这不是上涨概率。</p>
    ${list.length ? `<ol class="ai-line">${(more ? list : list.slice(0, PAGE)).map((x) => eventHtml(x, false)).join('')}</ol>` : ''}
    ${list.length > PAGE ? `<button type="button" class="tab-btn" data-co-more>${more ? '收起' : `再看 ${list.length - PAGE} 条`}</button>` : ''}`;
}

export function paintCoin() {
  const box = $('coinTop');
  if (!box || document.body.dataset.page !== 'coin') return;
  box.hidden = !now.symbol;
  if (!now.symbol) return;
  const hit = cache.get(now.symbol);
  $('coinTopName').textContent = now.coin;
  $('coinTopPrice').innerHTML = hit && hit.at ? `${px(hit.price)}${hit.chg == null ? '' : ` <small class="${hit.chg >= 0 ? 'is-rise' : 'is-fall'}">24 小时 ${pct(hit.chg)}</small>`}` : '';
  $('coinWatch').hidden = now.watched || Boolean(hit && hit.none);
  const s = encodeURIComponent(now.symbol);
  $('coinOut').innerHTML = hit && hit.none ? '' : [['币安合约', `https://www.binance.com/zh-CN/futures/${s}`], ['TradingView 图表', `https://www.tradingview.com/chart/?symbol=BINANCE:${s}.P`], ['ValueScan', 'https://www.valuescan.io/AIGEMs']]
    .map(([n, u]) => `<a href="${u}" target="_blank" rel="noopener">${n} ↗</a>`).join('');
  const badge = $('coinTopBadge');
  const parts = [['coinMacd', macdHtml], ['coinOutlook', outlookHtml], ['coinPosition', positionHtml], ['coinAi', aiHtml], ['coinLiq', liqHtml], ['coinWall', wallHtml]];
  if (!hit || !hit.at) {
    badge.textContent = hit && hit.error ? '没读到' : '正在读…';
    for (const [id] of parts) $(id).innerHTML = `<p class="radar-when">${hit && hit.error ? esc(hit.error) : '正在读…'}</p>`;
    return;
  }
  badge.textContent = `${ago(hit.at)}更新${hit.error ? `，${hit.error}` : ''} · 1～15 分钟评级每分钟刷新，其余每 5 分钟；只展示，不进共振和通知`;
  const focus = box.contains(document.activeElement) && document.activeElement.dataset.coTf;
  const open = new Set([...box.querySelectorAll('details[open]')].map((x) => x.dataset.coOpen));
  for (const [id, html] of parts) $(id).innerHTML = html(hit);
  box.querySelectorAll('details').forEach((x) => { x.open = open.has(x.dataset.coOpen); });
  if (focus) box.querySelector(`[data-co-tf="${focus}"]`)?.focus({ preventScroll: true });
}

const busy = new Set();
export async function loadCoin() {
  const { symbol } = now;
  const old = cache.get(symbol);
  if (!symbol || busy.has(symbol) || (old && old.at && Date.now() - old.at < KEEP)) return;
  busy.add(symbol);
  try {
    cache.set(symbol, await read(symbol));
  } catch (e) {
    if (!e.status && !(e instanceof TypeError) && e.name !== 'TimeoutError') console.warn('coin', symbol, e);
    cache.set(symbol, { ...old, none: e.status === 400 && !(old && old.at), error: e.status ? e.message : '币安暂时读不到，稍后自动重试' });
  } finally {
    busy.delete(symbol);
    if (now.symbol === symbol) paintCoin();
  }
}

const wallBusy = new Set();
async function loadWall() {
  const { symbol } = now;
  if (!symbol || !cache.get(symbol)?.at || wallBusy.has(symbol) || Date.now() - (walls.get(symbol)?.at || 0) < QUICK_KEEP) return;
  wallBusy.add(symbol);
  try {
    const raw = await quiet(get(`/fapi/v1/depth?symbol=${encodeURIComponent(symbol)}&limit=1000`));
    // 这次没读到：4 分钟内的旧数据还留着，再旧就不显示
    const old = walls.get(symbol);
    if (raw) walls.set(symbol, { at: Date.now(), data: wallsOf(raw) });
    else if (!old || Date.now() - old.at > QUICK_OLD) walls.set(symbol, { at: 0, data: null });
  } finally {
    wallBusy.delete(symbol);
    if (now.symbol === symbol) paintCoin();
  }
}

const quickBusy = new Set();
export async function loadQuick() {
  loadWall();
  const { symbol } = now;
  const old = quick.get(symbol);
  // 合约不存在的不读
  if (!symbol || !cache.get(symbol)?.at || quickBusy.has(symbol) || (old && Date.now() - old.at < QUICK_KEEP)) return;
  quickBusy.add(symbol);
  try {
    const got = await Promise.all(SHORT.map((t) => quiet(get(`/fapi/v1/klines?symbol=${encodeURIComponent(symbol)}&interval=${t.tf}&limit=499`))));
    const five = got[SHORT.findIndex((t) => t.tf === '5m')];
    if (got.some(Boolean)) quick.set(symbol, { at: Date.now(), ratings: Object.fromEntries(SHORT.map((t, i) => [t.tf, got[i] && rate(toBars(got[i]))])), ranges: five ? shortRanges(toBars(five).map((b) => b.c)) : [] });
  } finally {
    quickBusy.delete(symbol);
    if (now.symbol === symbol) paintCoin();
  }
}

/** 切换币种时调用；symbol 为空（看全部）就收起 */
export function showCoin(coin, symbol, watched = true) {
  if (coin !== now.coin) { more = false; $('coinWatchMsg').textContent = ''; }
  now = { coin, symbol: symbol || '', watched };
  paintCoin();
  showChart(now.symbol);
  loadCoin().then(loadQuick);
}

/** 不在关注列表里的币：查它在币安合约里叫什么（PEPE 实际是 1000PEPE）。查不到名单就按原名试 */
export async function resolveCoin(coin) {
  try {
    const live = new Set((await contractInfo()).symbols.filter((x) => x.status === 'TRADING').map((x) => x.symbol));
    return ['', '1000', '1000000'].map((p) => p + coin).find((c) => live.has(`${c}USDT`)) || coin;
  } catch { return coin; }
}

export function initCoin(d) {
  initChart();
  onWatch = d.watch;
  $('coinWatch')?.addEventListener('click', async () => {
    const { coin, symbol } = now;
    $('coinWatch').disabled = true;
    $('coinWatchMsg').textContent = '正在加入…';
    const err = await onWatch(coin, symbol);
    $('coinWatch').disabled = false;
    if (now.coin === coin) $('coinWatchMsg').textContent = err || '已加入，首页也会显示，24 小时后自动移除';
  });
  $('coinGo')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const input = $('coinGoInput');
    const name = input.value.trim().toUpperCase().replace(/[^\p{L}\p{N}]/gu, '').replace(/USDT$/, '');
    if (!name) return;
    input.value = '';
    location.hash = `coin/${encodeURIComponent(name)}`;
  });
  $('coinTop')?.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.coTf) tf = b.dataset.coTf;
    else if ('coMore' in b.dataset) more = !more;
    else return;
    const key = b.dataset.coTf ? `[data-co-tf="${tf}"]` : '[data-co-more]';
    paintCoin();
    $('coinTop').querySelector(key)?.focus({ preventScroll: true });
  });
}
