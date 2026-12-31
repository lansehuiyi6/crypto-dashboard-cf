/**
 * 首页总览：把各策略已经算好的结果并排放在一张表里。
 * 只读别处的结果，不产生新信号，不改共振 / 开仓资格 / 通知。
 */
import { coinHref, coinLink } from './coin-link.js';
import { scanText } from './scan-live.js';
import { backtestLine, backtestOf, backtestTag } from './backtest.js';
import { evaluateTfForecast } from './ema-core.js';
import { loadView, saveView } from './last-view.js';
import { getPb80Old, getPb80Read } from './pb80-live.js';
import { TYPES, adviceOf } from './radar-core.js';
import { trendLabel } from './trend-core.js';

const COLS = [
  ['scalp', '超短线'],
  ['ltf', '1m / 5m'],
  ['m15', '15m'],
  ['h1', '1h'],
  ['h4', '4h'],
  ['d1', '1d'],
  ['pb80', '回踩 80'],
  ['hl', '聪明钱'],
];
const TFS = [['1w', '1 周'], ['1d', '1 天'], ['4h', '4h'], ['1h', '1h'], ['15m', '15m'], ['5m', '5m'], ['1m', '1m']];

const S = {
  symbols: {}, board: null, scalp: {}, prices: {}, usdtD: null, market: null,
  study: null, hl: null, radar: null, radarNote: '', scalpCoins: [], coin: 'BTC',
};
/** 只读：其他模块取异动、聪明钱的最新结果 */
export const overviewState = S;
let timer = null;
// 上次的结果：新数据没到的格子先用它
let prev = null;
let savedAt = 0;
const seeded = new Set();
const SEED = { market: 'ovStats', usdtD: 'ovUsdtD', study: 'ovStudy', hl: 'ovMoney' };

const $ = (id) => document.getElementById(id);
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[c]));
const word = (d) => (d === 'long' ? '多' : d === 'short' ? '空' : '');

export function px(n) {
  const v = Number(n);
  if (!Number.isFinite(v) || v <= 0) return '--';
  if (v >= 1000) return v.toLocaleString('en-US', { maximumFractionDigits: v >= 10000 ? 0 : 1 });
  if (v >= 1) return v.toFixed(2);
  return v.toPrecision(4);
}

export function pct(n, d = 2) {
  const v = Number(n);
  return n != null && Number.isFinite(v) ? `${v > 0 ? '+' : ''}${v.toFixed(d)}%` : '--';
}

function money(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return '--';
  if (v >= 1e12) return `$${(v / 1e12).toFixed(2)}T`;
  if (v >= 1e9) return `$${(v / 1e9).toFixed(2)}B`;
  if (v >= 1e6) return `$${(v / 1e6).toFixed(1)}M`;
  return `$${(v / 1e3).toFixed(0)}K`;
}

/** 每小时扫一次；超过 2 小时说明至少漏了一轮 */
export const isScanOld = (t) => Number.isFinite(t) && Date.now() - t > 2 * 3600 * 1000;

export function ago(t) {
  const m = Math.max(0, Math.round((Date.now() - t) / 60000));
  if (m < 60) return `${m} 分钟前`;
  const h = Math.floor(m / 60);
  return h < 48 ? `${h} 小时前` : `${Math.floor(h / 24)} 天前`;
}

/** dir 是方向；on=true 表示条件已成立，false 表示还在等 */
const cell = (dir, on, text, tip) => ({ dir, on, text, tip });
const LOADING = cell('', false, '…', '还在读');
const MISS = cell('', false, '没读到', '这次没拿到 K 线，会自动重试');

function scalpCell(v) {
  if (!v || !v.ready) return LOADING;
  const a = v.advice || {};
  if (a.canOpen) return cell(a.cls, true, `试${word(a.cls)}`, a.why);
  const act = v.action || {};
  let dir = '';
  if (act.id === 'A_wait' || act.id === 'B_wait') dir = act.play && act.play.dir;
  else if (act.id === 'bias_only') dir = act.cls;
  return word(dir) ? cell(dir, false, `等${word(dir)}`, a.waitFor || a.why) : cell('', false, '不开', a.title || a.why);
}

function ltfCell(r1, r5) {
  if (r1 === null || r5 === null) return MISS;
  if (!r1 || !r5) return LOADING;
  const d1 = r1.pulse && r1.pulse.dir;
  const d5 = r5.pulse && r5.pulse.dir;
  if (!word(d1)) return cell('', false, '等', '1m 还没有方向');
  if (d1 === d5) return cell(d1, true, word(d1), `1m 和 5m 都偏${word(d1)}`);
  return cell(d1, false, `等${word(d1)}`, `1m 偏${word(d1)}，5m 还没跟上`);
}

function tfCell(row) {
  if (row === null) return MISS;
  if (!row) return LOADING;
  const c = row.combined || {};
  if (word(c.dir)) return cell(c.dir, true, word(c.dir), `${c.label}：${c.reason}`);
  const m = /等EMA(多|空)|^AT(多|空)·/.exec(c.label || '');
  const w = m && (m[1] || m[2]);
  const tip = c.label ? `${c.label}：${c.reason}` : '';
  return w ? cell(w === '多' ? 'long' : 'short', false, `等${w}`, tip) : cell('', false, '等', tip);
}

/** 4h / 1d 是背景：「只做多 / 只做空」算成立，「偏多 / 偏空」只算倾向 */
function bgCell(row) {
  if (row === null) return MISS;
  if (!row) return LOADING;
  const h = row.htf || {};
  const st = h.stance || (row.ready ? (row.macdBull ? 'long-bias' : 'short-bias') : '');
  const dir = st.startsWith('long') ? 'long' : st.startsWith('short') ? 'short' : '';
  const tip = [h.stanceLabel, h.midState, Number.isFinite(h.distPct) ? `距 EMA56 ${pct(h.distPct)}` : '', h.bb && h.bb.label]
    .filter(Boolean).join(' · ');
  if (!dir) return cell('', false, st ? '两边' : '等', tip);
  return st.endsWith('only') ? cell(dir, true, word(dir), tip) : cell(dir, false, `偏${word(dir)}`, tip);
}

function pb80Cell(hit) {
  if (!hit) return LOADING;
  const r = hit.read;
  if (!r) return MISS;
  const dir = r.dir === 1 ? 'long' : r.dir === -1 ? 'short' : '';
  if (r.state === 'entry') return cell(dir, true, `试${word(dir)}`, r.why);
  if (r.state === 'wait') return cell(dir, false, `等${word(dir)}`, r.why);
  return cell('', false, '不开', r.why);
}

function hlCell(coin) {
  const scale = S.hl && S.hl.scale;
  if (!S.hl) return LOADING;
  const c = scale && (scale.coins || []).find((x) => x.label === coin || x.coin === coin);
  if (!c) return cell('', false, '无', '大户在这个币上没有足够大的仓位');
  const tip = `多 ${money(c.longUsd)} / 空 ${money(c.shortUsd)}，按 30 天利润加权`;
  return word(c.lean) ? cell(c.lean, true, word(c.lean), tip) : cell('', false, '均衡', tip);
}

/** board 不传就用首页那份；ValueScan 栏传自己的 */
export function readCoin(coin, symbol, board = S.board) {
  const b = board || {};
  // 只有首页那份才拿上次的结果垫着；old 记下哪些还是旧的
  const back = board === S.board ? prev : null;
  const old = new Set();
  const at = (tf) => {
    const x = b[tf] && b[tf][coin];
    if (x && x.fromCache) old.add(tf);
    if (x !== undefined || !back) return x;
    const y = back.board && back.board[tf] && back.board[tf][coin];
    if (y) old.add(tf);
    return y || undefined;
  };
  let v = S.scalp[coin];
  if (!v && back && back.scalp && back.scalp[coin]) { v = back.scalp[coin]; old.add('scalp'); }
  let pbHit = getPb80Read(symbol);
  if (!pbHit && board === S.board) { pbHit = getPb80Old(symbol); if (pbHit) old.add('pb80'); }
  const cells = {
    scalp: S.scalpCoins.includes(coin) ? scalpCell(v) : cell('', false, '无', '超短线只看固定六个币'),
    ltf: ltfCell(at('1m'), at('5m')),
    m15: tfCell(at('15m')),
    h1: tfCell(at('1h')),
    h4: bgCell(at('4h')),
    d1: bgCell(at('1d')),
    pb80: pb80Cell(pbHit),
    hl: hlCell(coin),
  };
  const f = evaluateTfForecast({
    r1m: at('1m'), r5m: at('5m'), r15: at('15m'), r1h: at('1h'), h4: at('4h'), d1: at('1d'), w1: at('1w'),
    shortHistory: (b.shortHistory && b.shortHistory[coin]) || (back && back.board && back.board.shortHistory && back.board.shortHistory[coin]),
  });
  const oldTf = TFS.some(([tf]) => old.has(tf));
  for (const [k, from] of [['scalp', ['scalp']], ['ltf', ['1m', '5m']], ['m15', ['15m']], ['h1', ['1h']], ['h4', ['4h']], ['d1', ['1d']], ['pb80', ['pb80']]]) {
    if (from.some((x) => old.has(x)) && cells[k] !== LOADING) cells[k] = { ...cells[k], old: true, tip: `上次的结果，正在更新。${cells[k].tip || ''}` };
  }

  // 旧结果一律不算可以开。只有各策略自己说「可以开」才算；聪明钱和单周期方向不算
  const opens = [];
  if (v && !old.has('scalp') && v.advice && v.advice.canOpen) {
    opens.push({ name: '超短线', dir: v.advice.cls, act: `试${word(v.advice.cls)}`, text: `限价 ${px(v.advice.entry)}，止损 ${px(v.advice.stop)}` });
  }
  let stopWait = false;
  if (f && !oldTf && word(f.pred.dir)) {
    const ut = at('1m') && at('1m').ut;
    const has = ut && Number.isFinite(ut.stop) && Number.isFinite(ut.src);
    // 做多时止损线在现价上方（或做空时在下方）就没有止损可用，先不算可开
    stopWait = Boolean(has && (f.pred.dir === 'long' ? ut.stop >= ut.src : ut.stop <= ut.src));
    if (!stopWait) opens.push({ name: '开仓资格', dir: f.pred.dir, act: f.pred.label, text: has ? `止损参考 $${px(ut.stop)}` : '' });
  }
  if (pbHit && !old.has('pb80') && pbHit.read && pbHit.read.state === 'entry') {
    opens.push({ name: '回踩 80', dir: pbHit.read.dir === 1 ? 'long' : 'short', act: pbHit.read.label, text: '下一根 15 分钟开盘进，止损 1.8%' });
  }

  const dirs = Object.values(cells).map((c) => c.dir);
  const nL = dirs.filter((d) => d === 'long').length;
  const nS = dirs.filter((d) => d === 'short').length;
  const pending = [['scalp', '超短线'], ['ltf', '1m/5m'], ['m15', '15m'], ['h1', '1h'], ['h4', '4h'], ['d1', '1d'], ['pb80', '回踩 80']]
    .filter(([k]) => cells[k] === LOADING || cells[k] === MISS).map(([, n]) => n);
  return { coin, symbol, cells, f, v, pb: pbHit && pbHit.read, pbErr: Boolean(pbHit && !pbHit.read), opens, stopWait, nL, nS, pending, old: old.size > 0, price: priceOf(coin) };
}

function priceOf(coin) {
  if (S.prices[coin]) return S.prices[coin];
  const v = S.scalp[coin];
  const row = S.board && S.board['15m'] && S.board['15m'][coin];
  return { usd: (v && v.price) || (row && row.price), chg: null };
}

/** 一句话说还差什么 */
export function missText(r) {
  if (r.opens.length) return r.opens.map((o) => `${o.name}（${backtestOf(o.name).text}）${o.act}${o.text ? `，${o.text}` : ''}`).join('；');
  if (r.old) return '正在更新…';
  if (r.pending.length) return r.pending.length > 3 ? `${r.pending.length} 项还没读到` : `${r.pending.join('、')} 还没读到`;
  const wait = r.v && r.v.advice && r.v.advice.waitFor;
  const level = wait && /1m (收回至|回踩 VWAP|反抽 VWAP|回 VWAP) ([\d,.]+)/.exec(wait);
  if (level) {
    const verb = level[1] === '收回至' ? '收回到' : level[1].replace(' VWAP', '').replace(/^回$/, '回到');
    return `1m ${verb} ${level[2].replace(/[.,]$/, '')}`;
  }
  const p = r.f && r.f.pred;
  if (r.stopWait) return `1m 止损线翻到${r.f.pred.dir === 'long' ? '现价下方' : '现价上方'}`;
  if (p && p.label === '等5m确认') return '5m 跟上 1m';
  if (p && p.label === '等1m触发') return `1m 出现做${word(r.f.side)}触发`;
  if (r.pb && r.pb.state === 'wait') return '15m 回踩 EMA21';
  if (p && p.label === '背景未就绪') return '周线或日线没读到，先不开';
  if (p && p.label === '闭口观望') return '布林收口，等它开口';
  return '没有可做的结构';
}

function sumOf(r) {
  if (r.nL && r.nS) return ['有分歧', 'mix'];
  if (r.nL) return [r.nL > 1 ? '都偏多' : '偏多', 'long'];
  if (r.nS) return [r.nS > 1 ? '都偏空' : '偏空', 'short'];
  return ['没方向', ''];
}

export const chip = (c) => `<span class="ov-chip${c.dir ? ` is-${c.dir}` : ''}${c.on ? ' is-on' : ''}${c.old ? ' is-prev' : ''}" title="${esc(c.tip || '')}">${esc(c.text)}</span>`;
export const tone = (n) => (n > 0 ? 'rise' : n < 0 ? 'fall' : '');

/** 逆势：策略自己写了「轻仓」（大周期反向），或反向的列不少于同向的列 */
export function isCounter(o, r) {
  const [same, against] = o.dir === 'long' ? [r.nL, r.nS] : [r.nS, r.nL];
  return /轻仓/.test(o.act || '') || against >= same;
}

function paintHead(rows) {
  const opens = rows.flatMap((r) => r.opens.map((o) => ({ ...o, r })));
  const pending = rows.filter((r) => r.pending.length);
  const coins = [...new Set(opens.map((o) => o.r.coin))];
  const withTrend = [...new Set(opens.filter((o) => !isCounter(o, o.r)).map((o) => o.r.coin))];
  let title;
  let text;
  if (opens.length) {
    opens.sort((a, b) => isCounter(a, a.r) - isCounter(b, b.r));
    title = withTrend.length
      ? `关注的币里 ${withTrend.length} 个有顺势的开仓条件`
      : `关注的币没有顺势的单，${coins.length} 个只有逆势轻仓信号`;
    text = '';
  } else if (rows.some((r) => r.old)) {
    title = '先显示上次的结果，正在更新';
    text = `${prev ? `上次看是${ago(prev.at)}。` : ''}变淡的是上次的，更新完才会说现在有没有可开的单。`;
  } else if (pending.length === rows.length) {
    const failed = rows.some((r) => Object.values(r.cells).includes(MISS));
    title = failed ? '行情暂时没读全' : '正在读取行情';
    text = failed ? '币安接口这次没全部返回，会自动重试，先不下结论。' : '各策略算完后，这里会直接说现在有没有可开的单。';
  } else if (pending.length) {
    title = '已读到的策略里没有可开的单';
    text = `${pending.map((r) => r.coin).join('、')} 还有策略没读到，先不下结论。`;
  } else {
    title = '关注的币现在没有可开的单';
    const near = [...rows].sort((a, b) => Math.abs(b.nL - b.nS) - Math.abs(a.nL - a.nS))[0];
    const gap = Math.abs(near.nL - near.nS);
    text = `${rows.length} 个币都还差条件。`
      + (gap > 1 ? `方向最一致的是 ${near.coin}（多 ${near.nL} · 空 ${near.nS}），还差：${missText(near)}。` : '各策略方向也不一致，先等。');
  }
  // 没变就不写，避免读屏反复播报
  if ($('ovTitle').textContent !== title) $('ovTitle').textContent = title;
  if ($('ovText').textContent !== text) $('ovText').textContent = text;
  $('ovText').hidden = !text;
  const list = $('ovOpens');
  const html = opens.map((o) => {
    const against = o.dir === 'long' ? o.r.nS : o.r.nL;
    return `<li><a href="#coin/${encodeURIComponent(o.r.coin)}"><strong>${esc(o.r.coin)}</strong>
      <span class="ov-chip is-${o.dir}${isCounter(o, o.r) ? '' : ' is-on'}">${esc(o.act)}</span>
      <span class="ov-o-info">${esc(o.name)} ${backtestTag(o.name)}${o.text ? ` ${esc(o.text)}` : ''}</span>
      <small>${against ? `${against} 项反向，仓位要轻` : isCounter(o, o.r) ? '大周期反向，仓位要轻' : '没有反向'}</small></a></li>`;
  }).join('');
  if (list.dataset.html !== html) { list.dataset.html = html; list.innerHTML = html; }
  list.hidden = !opens.length;

  const m = S.market || {};
  const sc = S.hl && S.hl.scale;
  const lp = sc && Number.isFinite(sc.longPct) ? Math.round(sc.longPct * 100) : null;
  const share = (v) => (Number.isFinite(Number(v)) && v != null ? `${Number(v).toFixed(2)}%` : '--');
  $('ovStats').innerHTML = [
    ['总市值', money(m.totalMcap)],
    ['BTC 占比', share(m.btcDominance)],
    ['ETH 占比', share(m.ethDominance)],
    ['聪明钱', lp == null ? '--' : lp >= 50 ? `${lp}% 押多` : `${100 - lp}% 押空`],
  ].map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join('');
}

/** 顶部的扫描时间，每一页都看得到，所以不跟着首页一起画 */
function paintScanAge() {
  const at = S.hl && (S.hl.fetchedAt || S.hl.asOf);
  const fresh = $('scanAge');
  if (fresh) {
    const t = at ? new Date(at).getTime() : NaN;
    fresh.textContent = scanText(S.scan, Number.isFinite(t) ? ago(t) : '');
    fresh.classList.toggle('is-old', isScanOld(t));
  }
}

function paintUsdtD() {
  const u = S.usdtD;
  const one = (tf, name) => {
    const r = u && u[tf];
    if (!r || !r.lastSignal) return `<div class="ov-ud-tf"><dt>${name}</dt><dd>${u ? '数据不够' : '还在读'}</dd></div>`;
    const ls = r.lastSignal;
    const rsi = Number.isFinite(r.rsi6) ? r.rsi6.toFixed(0) : '--';
    const at = r.alpha ? (r.alpha.bull ? '偏多' : r.alpha.bear ? '偏空' : '中性') : '--';
    return `<div class="ov-ud-tf"><dt>${name}</dt><dd>${esc(r.trendLabel || '--')}，${esc((ls.timeAgoText || '').replace(/（.*?）/, ''))}${esc(ls.dir === 'up' ? '上穿' : '下穿')} EMA56
      <small>MACD 在 0 轴${r.macdAboveZero ? '上' : '下'} · RSI6 ${rsi} · AlphaTrend ${at}</small></dd></div>`;
  };
  const h1 = u && u['1h'];
  const m15 = u && u['15m'];
  const dir = (r) => (r && r.cryptoBias === 'risk-on' ? 'long' : r && r.cryptoBias === 'risk-off' ? 'short' : '');
  const a = dir(h1);
  const b = dir(m15);
  let label = '等数据';
  let cls = '';
  if (a && b && a !== b) label = `1 小时偏${word(a)}，15 分钟偏${word(b)}`;
  else if (a || b) { cls = a || b; label = `对 BTC/ETH 偏${word(cls)}`; }
  const rsi = h1 && h1.rsi6;
  let text = 'USDT 占比通常和 BTC/ETH 反着走。';
  if (cls === 'long') text = `占比下降，资金在离开稳定币。${rsi < 20 ? '但 1 小时 RSI6 已超卖，占比可能反弹。' : ''}`;
  if (cls === 'short') text = `占比上升，资金在躲进稳定币。${rsi > 80 ? '但 1 小时 RSI6 已超买，占比可能回落。' : ''}`;
  const now = S.market && S.market.usdtDominance;
  $('ovUsdtD').innerHTML = `<div class="ov-ud-main">
      <div class="ov-ud-h"><h2>USDT.D</h2><strong class="ov-ud-px">${Number.isFinite(Number(now)) && now != null ? `${Number(now).toFixed(2)}%` : (h1 && esc(h1.priceText)) || '--'}</strong><strong class="${cls ? `is-${cls}` : ''}">${label}</strong></div>
      <p>${text}</p>
    </div><dl>${one('1h', '1 小时')}${one('15m', '15 分钟')}</dl>`;
}

function paintTable(rows) {
  const head = `<div class="ov-row ov-row-head" role="row"><span role="columnheader">币种</span>${COLS.map(([, n]) => `<span role="columnheader">${n}${backtestTag(n)}</span>`).join('')}<span role="columnheader">合计</span><span role="columnheader">还差什么</span></div>`;
  $('ovTable').innerHTML = head + rows.map((r) => {
    const [sum, cls] = sumOf(r);
    const on = r.coin === S.coin;
    const chg = r.price.chg;
    return `<div class="ov-row${on ? ' is-picked' : ''}" role="row" data-ov-coin="${esc(r.coin)}">
      <span class="ov-coin" role="rowheader"><a class="coin-link" href="${coinHref(r.coin)}" title="看 ${esc(r.coin)} 详情"><strong>${esc(r.coin)}</strong><span class="ov-px">${px(r.price.usd)}<small class="${tone(chg)}">${chg == null ? '' : pct(chg)}</small></span></a></span>
      ${COLS.map(([k, n]) => `<span class="ov-cell" role="cell"><em>${n}</em>${chip(r.cells[k])}</span>`).join('')}
      <span class="ov-sum" role="cell"><strong class="${cls ? `is-${cls}` : ''}">${sum}</strong><small>多 ${r.nL} · 空 ${r.nS}</small></span>
      <span class="ov-miss${r.opens.length ? ' is-open' : ''}" role="cell"><em>${r.opens.length ? '可开' : '还差'}</em>${esc(missText(r))}<button type="button" class="ov-more-btn" data-ov-coin="${esc(r.coin)}" aria-pressed="${on}">依据</button></span>
    </div>`;
  }).join('');
}

function tfDir(f, tf) {
  const part = f && (f.votes || '').split(' · ').find((x) => x.startsWith(tf));
  const text = part ? part.slice(tf.length) : '--';
  const dir = /两边|走弱|中性|观望/.test(text) ? '' : text.includes('多') ? 'long' : text.includes('空') ? 'short' : '';
  return { text, dir };
}

function paintDetail(rows) {
  const r = rows.find((x) => x.coin === S.coin) || rows[0];
  if (!r) return;
  const a = (r.v && r.v.advice) || {};
  const lines = [
    ['超短线', r.cells.scalp, a.canOpen ? a.why : a.waitFor || a.why],
    ['开仓资格', { dir: r.f && r.f.pred.dir !== 'watch' ? r.f.pred.dir : '', on: true, text: r.f ? r.f.pred.label : '…' }, r.f && r.f.pred.reason],
    ['15m', r.cells.m15, r.cells.m15.tip],
    ['1h', r.cells.h1, r.cells.h1.tip],
    ['4h', r.cells.h4, r.cells.h4.tip],
    ['1d', r.cells.d1, r.cells.d1.tip],
    ['回踩 80', r.cells.pb80, r.cells.pb80.tip],
    ['聪明钱', r.cells.hl, r.cells.hl.tip],
  ];
  $('ovDetail').innerHTML = `<div class="ov-d-h"><h2>${esc(r.coin)} 的依据</h2><a class="ov-more" href="#coin/${esc(r.coin)}">看 ${esc(r.coin)} 全部指标</a></div>
    <div class="ov-tfs" role="group" aria-label="从大周期到小周期">${TFS.map(([k, n]) => {
    const d = tfDir(r.f, k);
    return `<div class="ov-tf${d.dir ? ` is-${d.dir}` : ''}"><span>${n}</span><strong>${esc(d.text)}</strong></div>`;
  }).join('')}</div>
    <ul class="ov-why">${lines.map(([n, c, t]) => `<li><strong>${n}</strong>${chip(c)}<span>${backtestTag(n)} ${esc(t || '')}${backtestOf(n).win ? `<small class="bt-line">${backtestLine(n)}</small>` : ''}</span></li>`).join('')}</ul>
    ${r.f && r.f.meta ? `<p class="ov-meta">${esc(r.f.meta)}</p>` : ''}${levelLine(r.coin)}`;
}

const SIGNAL_DIR = { long: 'long', short: 'short' };

export function trendText(t, coin, tf = '4 小时') {
  if (!t) return `${tf} K 线这次没读到，会自动重试。`;
  const lines = t.longLines.map((l) => `EMA${l.period} ${px(l.value)}（价格在${l.above ? '上' : '下'}）`).join('，');
  const w = t.dir === 1 ? '多头' : '空头';
  const head = t.state === 'entry' ? `7/21/56 刚排成${w}。`
    : t.state === 'hold' ? `${w}排列已 ${ago(t.since).replace('前', '')}，从 ${px(t.entry)} 起${t.move >= 0 ? '浮盈' : '浮亏'} ${pct(t.move * 100, 1)}。散开才离场，中途追进没有回测过。`
      : t.state === 'exit' ? '7/21/56 刚散开，按规则离场。' : '7/21/56 没有排开。';
  return `${head}${lines}。${coin === 'XAU' ? '黄金没有回测。' : ''}`;
}

export const levelText = (c) => (c.high / c.low - 1 < 0.001 ? px(c.mid) : `${px(c.low)}–${px(c.high)}`);

/** 首页依据里的一行：最近的支撑和阻力 */
function levelLine(coin) {
  const v = S.study && S.study.coins[coin] && S.study.coins[coin].levels;
  if (!v) return '';
  const one = (name, c) => (c ? `${name} ${levelText(c)}（${pct((c.mid / v.price - 1) * 100, 1)}，${c.names.join('、')}）` : `${name}没有`);
  return `<p class="ov-meta">关键价位（只作参考）：${esc(`${one('下方', v.supports[0])}；${one('上方', v.resistances[0])}`)}</p>`;
}

/** 趋势的三种颜色：刚排开实底，持有中描边，其余不上色 */
export function trendChip(t, note) {
  const dir = t && t.dir ? (t.dir === 1 ? 'long' : 'short') : '';
  return chip({ dir, on: Boolean(t && t.state === 'entry'), text: trendLabel(t, note) });
}

/** 研究页两位博主的结论 + 4h、15m 趋势。只展示，不进上面的多空合计，也不算可开 */
function paintStudy(rows) {
  const box = $('ovStudy');
  if (!box) return;
  const st = S.study;
  if (!st) { box.innerHTML = '<p class="pk-empty">正在读日线、4 小时和 15 分钟…</p>'; return; }
  const one = (name, r) => {
    const { read, obs } = r;
    return `<div class="ov-st-c"><em>${name}</em><div>${chip({ dir: SIGNAL_DIR[read.signal] || '', on: Boolean(SIGNAL_DIR[read.signal]), text: read.label })}${obs ? chip({ dir: obs.signal, on: false, text: obs.label }) : ''}</div>
      <p>${esc(read.why)}</p>${obs ? `<p>${esc(obs.why)}</p>` : ''}</div>`;
  };
  const head = ['zxhy189 模拟', 'Ronnie 模拟', '4h EMA 趋势', '15m EMA 趋势'].map((n) => `<div><strong>${n}</strong> ${backtestTag(n)}<small class="bt-line">${backtestLine(n)}</small></div>`).join('');
  box.innerHTML = `<div class="ov-st-row ov-st-head"><div></div>${head}</div>` + rows.map(({ coin }) => {
    const r = st.coins[coin];
    if (!r) {
      const failed = st.failed.some((f) => f.sym === coin);
      return `<div class="ov-st-row"><strong>${coinLink(coin)}</strong><p class="ov-st-none">${failed ? '这次没读到，会自动重试。' : '研究页没有覆盖这个币。'}</p></div>`;
    }
    return `<div class="ov-st-row"><strong>${coinLink(coin)}</strong>${one('zxhy189', r.zxhy)}${one('Ronnie', r.ronnie)}
      <div class="ov-st-c"><em>4h 趋势</em><div>${trendChip(r.trend)}</div><p>${esc(trendText(r.trend, coin))}</p></div>
      <div class="ov-st-c"><em>15m 趋势</em><div>${trendChip(r.trend15, '回测亏损')}</div><p>${esc(trendText(r.trend15, coin, '15 分钟'))}</p></div></div>`;
  }).join('');
}

function paintRadar() {
  const box = $('ovRadar');
  if (!S.radar) { box.innerHTML = `<li class="ov-empty">${esc(S.radarNote || '还在扫描 80 个合约…')}</li>`; return; }
  const list = S.radar.filter((e) => (e.strong || e.plan?.state === 'open') && Date.now() - e.lastT < 24 * 3600 * 1000)
    .sort((a, b) => adviceOf(b).go - adviceOf(a).go || b.active - a.active || b.t - a.t).slice(0, 6);
  box.innerHTML = list.map((e) => {
    const a = adviceOf(e);
    const info = [a.dir ? `${a.text}（待观察）` : a.text, ago(e.t), `成交 ${e.rv.toFixed(1)} 倍`, Number.isFinite(e.o4) ? `持仓 ${pct(e.o4 * 100, 1)}` : '', e.withBtc ? '跟随大盘' : '']
      .filter(Boolean).join(' · ');
    return `<li><strong>${coinLink(e.symbol)}</strong><span>${esc(TYPES[e.type].label)}</span><small>${esc(info)}</small><span class="ov-after"><small>触发后</small><strong class="${tone(e.now)}">${pct(e.now * 100, 1)}</strong></span></li>`;
  }).join('') || '<li class="ov-empty">24 小时内没有强异动</li>';
}

function paintMoney() {
  const sc = S.hl && S.hl.scale;
  const box = $('ovMoney');
  if (!sc) { box.innerHTML = `<li class="ov-empty">${S.hl ? '还没有快照' : '还在读'}</li>`; return; }
  $('ovMoneyNote').textContent = `${sc.withPos || 0} 个有仓地址 · 按名义仓位`;
  box.innerHTML = (sc.coins || []).slice(0, 5).map((c) => {
    const all = (Number(c.longUsd) || 0) + (Number(c.shortUsd) || 0);
    const w = all ? (c.longUsd / all) * 100 : 50;
    return `<li><div><strong>${coinLink(c.coin, '', c.label)}</strong><span>多 ${money(c.longUsd)} · 空 ${money(c.shortUsd)}</span></div><div class="ov-bar" aria-hidden="true"><i style="width:${w.toFixed(1)}%"></i><i></i></div></li>`;
  }).join('') || '<li class="ov-empty">没有足够大的仓位</li>';
}

function paint() {
  timer = null;
  paintScanAge();
  if (!$('ovTable') || document.body.dataset.page !== 'home') return;
  const rows = Object.entries(S.symbols).map(([coin, symbol]) => readCoin(coin, symbol));
  if (!rows.some((r) => r.coin === S.coin) && rows[0]) S.coin = rows[0].coin;
  const focused = document.activeElement && document.activeElement.dataset && document.activeElement.dataset.ovCoin;
  paintHead(rows);
  paintUsdtD();
  paintTable(rows);
  paintDetail(rows);
  paintStudy(rows);
  paintRadar();
  paintMoney();
  for (const [k, id] of Object.entries(SEED)) $(id)?.classList.toggle('is-prev', seeded.has(k));
  // 全部是新数据了才存，免得把旧的再存一遍
  if (rows.length && !seeded.size && S.study && rows.every((r) => !r.old && !r.pending.length) && Date.now() - savedAt > 60000) {
    savedAt = Date.now();
    saveView(S);
  }
  // 整表重画后把键盘焦点还给原来那一行
  if (focused) $('ovTable').querySelector(`button[data-ov-coin="${focused}"]`)?.focus({ preventScroll: true });
}

/** 各数据源算完后调用；同一批更新只画一次 */
export function updateOverview(patch = {}) {
  Object.assign(S, patch);
  Object.keys(patch).forEach((k) => seeded.delete(k));
  if (!timer) timer = setTimeout(paint, 150);
}

/** 读出上次的结果垫底。已经到了的新数据不动 */
async function showPrevious() {
  const v = await loadView();
  if (!v) return;
  prev = v;
  try {
    Object.entries(S.symbols).forEach(([coin, symbol]) => missText(readCoin(coin, symbol)));
  } catch (e) { prev = null; console.warn('上次的结果读不懂，不用', e); return; }
  for (const k of [...Object.keys(SEED), 'prices']) {
    const empty = !S[k] || (k === 'prices' && !Object.keys(S[k]).length);
    if (empty && v[k]) { S[k] = v[k]; seeded.add(k); }
  }
  updateOverview();
}

export function initOverview() {
  showPrevious();
  $('ovTable')?.addEventListener('click', (e) => {
    const row = e.target.closest('[data-ov-coin]');
    if (!row || e.target.closest('a')) return; // 点币名去单币页，点其余地方看依据
    S.coin = row.dataset.ovCoin;
    paint();
    // 手机上依据在整张表下面，点了要能看到
    if (window.matchMedia('(max-width: 760px)').matches) $('ovDetail').scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  updateOverview();
}
