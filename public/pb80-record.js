/**
 * 回踩 80 两版止盈的模拟战绩。只比较，不产生信号，也不下单。
 * 不存服务器：每次用币安历史 K 线重放，换设备结果一样；算完的部分记在本机，下次接着算。
 * 币种固定，不跟成交额名单变，否则后来进榜的币会把战绩变好看。
 */
import { coinLink } from './coin-link.js';
import { setDone } from './done.js';
import { esc, pct, px, tone } from './overview.js';
import {
  D1, H1, H4, M15, dropForming, prepareD1, prepareH1, prepareH4, prepareM15, simulatePair,
} from './pb80-core.js';

const FAPI = 'https://fapi.binance.com';
const COINS = ['BTC', 'ETH', 'BNB', 'SOL', 'XRP', 'DOGE', 'ADA', 'LINK', 'AVAX', 'LTC', 'SUI', 'NEAR'];
const DAY = 24 * 3600 * 1000;
const FEE = 0.0008;
const FROM = Date.UTC(2026, 11, 1);
export const LIVE_FROM = Date.UTC(2026, 11, 27);
const LS_KEY = 'cd:pb80-pair:v2';
const STAKE = 1000;
// 起算点之前多读的根数，让均线和 ADX 稳定下来
const TFS = [['15m', M15, 400], ['1h', H1, 500], ['4h', H4, 300], ['1d', D1, 200]];
const $ = (id) => document.getElementById(id);

async function klines(symbol, tf, ms, from) {
  const out = [];
  let start = from;
  for (;;) {
    const res = await fetch(`${FAPI}/fapi/v1/klines?symbol=${symbol}&interval=${tf}&startTime=${start}&limit=1000`, { signal: AbortSignal.timeout(12000) });
    if (!res.ok) throw new Error(res.status === 429 || res.status === 418 ? '币安限频' : `K 线 ${res.status}`);
    const rows = await res.json();
    out.push(...rows);
    if (rows.length < 1000) return dropForming(out, ms);
    start = rows[rows.length - 1][0] + ms;
  }
}

function readSaved() {
  try { return JSON.parse(localStorage.getItem(LS_KEY)) || {}; } catch { return {}; }
}

async function runCoin(coin, saved) {
  const old = saved[coin];
  const from = old ? old.resume : FROM;
  const got = {};
  for (const [tf, ms, warm] of TFS) got[tf] = await klines(`${coin}USDT`, tf, ms, from - warm * ms);
  const r = simulatePair({
    m15: prepareM15(got['15m']), h1: prepareH1(got['1h']), h4: prepareH4(got['4h']), d1: prepareD1(got['1d']),
  }, { fromTime: from });
  return { resume: r.resume, open: r.open, trades: [...(old ? old.trades : []), ...r.trades] };
}

export function summarize(trades, key) {
  const n = trades.length;
  const sum = trades.reduce((s, t) => s + t[key], 0);
  return { n, win: n ? trades.filter((t) => t[key] > 0).length / n : null, avg: n ? sum / n : null, usd: sum * STAKE };
}

const usd = (v) => `${v > 0 ? '+' : v < 0 ? '-' : ''}$${Math.abs(v).toFixed(1)}`;
const day = (t) => new Date(t).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });

/** 旧版（页面信号现在用的止盈）近 24 小时结束的单，给首页汇总用 */
export const endedOld = (done, now = Date.now()) => Object.entries(done).flatMap(([coin, d]) => d.trades
  .filter((t) => t.ends && now - t.ends.old.exitAt < DAY)
  .map((t) => ({ symbol: `${coin}USDT`, side: t.side, at: t.t, entry: t.entry, ...t.ends.old, move: t.old + FEE })));

export function recordHtml(done, failed) {
  const all = Object.entries(done).flatMap(([coin, d]) => d.trades.map((t) => ({ ...t, coin }))).sort((a, b) => b.t - a.t);
  const open = Object.entries(done).filter(([, d]) => d.open).map(([coin, d]) => ({ ...d.open, coin }));
  const row = (name, list, key, ver) => {
    const s = summarize(list, key);
    return `<tr><td>${name}</td><td>${ver}</td><td>${s.n}</td><td>${s.n ? `${(s.win * 100).toFixed(0)}%` : '--'}</td>
      <td class="${tone(s.avg)}">${s.n ? pct(s.avg * 100) : '--'}</td><td class="${tone(s.usd)}">${s.n ? usd(s.usd) : '--'}</td></tr>`;
  };
  const live = all.filter((t) => t.t >= LIVE_FROM);
  const past = all.filter((t) => t.t < LIVE_FROM);
  const today = (name, key) => {
    const s = summarize(all.filter((t) => t.ends && Date.now() - t.ends[key].exitAt < DAY), key);
    if (!s.n) return `${name}没有`;
    const win = Math.round(s.win * s.n);
    return `${name}赚 ${win} · 亏 ${s.n - win}，平均 <span class="${tone(s.avg)}">${pct(s.avg * 100)}</span>`;
  };
  const ended = (t) => (t.ends ? day(Math.max(t.ends.old.exitAt, t.ends.wide.exitAt)) : '--');
  const cell = (v) => (v == null ? '<td>持仓中</td>' : `<td class="${tone(v)}">${pct(v * 100)}</td>`);
  const recent = [...open, ...all].slice(0, 10).map((t) => `<tr><td>${coinLink(t.coin)}</td><td>${t.side === 1 ? '试多' : '试空'}</td><td>${day(t.t)}</td><td>${ended(t)}</td><td>${px(t.entry)}</td>${cell(t.old)}${cell(t.wide)}</tr>`).join('');
  return `<h3>两版止盈模拟战绩</h3>
    <p>同一个信号两版各记一笔，两笔都结束才接下一个，所以笔数相同。固定看 ${COINS.length} 个币，已扣 0.08% 来回手续费，未计资金费。累计按每笔 ${STAKE} 美元仓位算。</p>
    <p><strong>24 小时内已结束：</strong>${today('旧版', 'old')}；${today('新版', 'wide')}。只算两版都走完的信号。</p>
    <div class="pb80-rec-scroll"><table><thead><tr><th>时段（按进场时间）</th><th>版本</th><th>笔数</th><th>胜率</th><th>平均每笔</th><th>累计</th></tr></thead><tbody>
      ${row('12/27 起，新数据', live, 'old', '旧版')}${row('12/27 起，新数据', live, 'wide', '新版')}
      ${row('12/1 到 12/26，回看', past, 'old', '旧版')}${row('12/1 到 12/26，回看', past, 'wide', '新版')}
    </tbody></table></div>
    <p>要不要换新版，看「新数据」那两行。每月大约 90 笔，头两三个月只够看出新版有没有明显变差，还不能证明它更好。${open.length ? `还有 ${open.length} 个信号没走完，不计入上表。` : ''}${failed.length ? `这次没读到：${failed.map(esc).join('、')}，战绩不完整。` : ''}</p>
    ${recent ? `<div class="pb80-rec-scroll"><table><thead><tr><th>最近信号</th><th>方向</th><th>进场时间</th><th>都结束于</th><th>进场价</th><th>旧版</th><th>新版</th></tr></thead><tbody>${recent}</tbody></table></div>` : ''}`;
}

let busy = false;
let ranAt = 0;

export async function loadPb80Record() {
  const box = $('pb80Record');
  // 首页和异动页都会叫它，刚算过就不重来
  if (!box || busy || Date.now() - ranAt < 10 * 60000) return;
  busy = true;
  const saved = readSaved();
  const done = {};
  const failed = [];
  try {
    const queue = [...COINS];
    await Promise.all([0, 1].map(async () => {
      while (queue.length) {
        const coin = queue.shift();
        try { done[coin] = await runCoin(coin, saved); } catch (e) {
          console.warn('pb80 record', coin, e.message);
          failed.push(coin);
          if (saved[coin]) done[coin] = saved[coin];
        }
      }
    }));
    try { localStorage.setItem(LS_KEY, JSON.stringify({ ...saved, ...done })); } catch { /* 隐私模式：下次从头算 */ }
    if (!failed.length) ranAt = Date.now();
    if (Object.keys(done).length) setDone('pb80', endedOld(done));
    box.innerHTML = Object.keys(done).length ? recordHtml(done, failed)
      : '<h3>两版止盈模拟战绩</h3><p>币安 K 线这次没读到，15 分钟后自动重试。</p>';
  } finally {
    busy = false;
  }
}
