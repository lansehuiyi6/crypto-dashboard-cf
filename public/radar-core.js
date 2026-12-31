/**
 * 异动雷达核心（纯计算，不联网，浏览器和 Node 共用）。
 *
 * 每个币用币安 U 本位 15m K 线 + 15m 持仓量（OI），在「已收盘」的 K 上看最近 1 小时：
 *   move  1h 涨跌 ÷ 该币自己前 2 天的 1h 波动
 *   rvol  1h 成交额 ÷ 该币自己前 2 天的 1h 平均成交额
 *   flow  1h 主动净买入额的 z 值（主动买 − 主动卖，相对前 2 天）
 *   oi    1h 持仓变化 ÷ 该币自己前 2 天的 1h 持仓变化幅度
 * 阈值都相对该币自己，所以大币小币用同一套。
 *
 * 五类名字只描述「发生了什么」，不是开仓方向；明确的建议由 adviceOf 给，依据见第 22 节。2026-11-25 ~ 12-24、成交额前 80 的回测里，
 * 触发后 4 小时波动中位数约为平时的 1.4~1.9 倍（强档 1.5~2.3 倍），但顺方向的比例只有 40%~54%。见 docs/STRATEGIES.md 第 9 节。
 */

export const BAR_MS = 15 * 60 * 1000;
export const FINE_MS = 5 * 60 * 1000; // 两根 15 分钟之间再看两次
export const KLINES = 700;      // 反转和 AI 模拟要看到拿满 24 小时的单，499 根不够
export const W = 4;            // 1 小时
export const BASE = 192;       // 基线 2 天
export const EPISODE = 32;     // 同币同类 8 小时内算同一段异动
export const FOLLOW = 16;      // 战绩统计看触发后 4 小时
export const ACTIVE_BARS = 16; // 最近一次触发在 4 小时内算「进行中」

export const LIMITS = { rvol: 2.5, flow: 1.5, oi: 1.5, move: 1.5 };
export const STRONG = { rvol: 3.5, flow: 2, oi: 2, move: 2 };

// 触发时的处境。阈值来自 2026-11-28 ~ 12-26 的检验，见 docs/STRATEGIES.md 第 14 节
export const W4 = 16;          // 4 小时
export const BTC_SAME = 0.003; // BTC 4 小时同向走了 0.3% 以上，算跟随大盘
export const LATE_FLOW = 1.5;  // 同向主动净买已持续 4 小时，算已经走了一段

// 只有「独立启动」的增仓上攻 / 下杀有单子：下一根开盘进，3 倍 1 小时波动止损，最多拿 12 小时
export const PLAN_STOP = 3;
export const PLAN_HOLD = 48;
export const ENTER_MS = W * BAR_MS; // 触发 1 小时后再进，检验里优势不再明显

export const TYPES = {
  up_open: { label: '增仓上攻', side: 1, text: '放量上涨，主动买盘占优，持仓同步增加，是新资金在推。' },
  dn_open: { label: '增仓下杀', side: -1, text: '放量下跌，主动卖盘占优，持仓同步增加，是新空单在压。' },
  up_cover: { label: '空头回补', side: 1, text: '放量上涨但持仓在降，更像空单平仓推上去的，不是新多进场。' },
  dn_flush: { label: '多头平仓', side: -1, text: '放量下跌且持仓在降，多单离场或被清算。' },
  quiet: { label: '增仓蓄势', side: 0, text: '价格没怎么动，但持仓明显增加、主动单偏向一边，多空在这里对峙。' },
};

export function classify(x, lim = LIMITS) {
  if (!x || x.oz == null) return null;
  if (x.rv > lim.rvol && Math.abs(x.mv) > lim.move) {
    if (x.mv > 0) {
      if (x.oz > lim.oi && x.fz > lim.flow) return 'up_open';
      if (x.oz < -lim.oi) return 'up_cover';
    } else {
      if (x.oz > lim.oi && x.fz < -lim.flow) return 'dn_open';
      if (x.oz < -lim.oi) return 'dn_flush';
    }
  }
  if (Math.abs(x.mv) < 1 && x.rv > 1.5 && x.oz > lim.oi + 0.5 && Math.abs(x.fz) > lim.flow) return 'quiet';
  return null;
}

/** 币安原始 K 线 -> 只留已收盘的 */
export function parseBars(raw, now = Date.now(), step = BAR_MS) {
  const out = [];
  for (const k of raw || []) {
    const b = { t: +k[0], o: +k[1], c: +k[4], h: +k[2], l: +k[3], q: +k[7], buy: +k[10] };
    if (!(b.c > 0) || !Number.isFinite(b.q) || b.t + step > now) continue;
    out.push(b);
  }
  return out;
}

/**
 * 把新读的几行接到上次存的后面。同一时间以新读的为准，只留最后 keep 行。
 * 中间接不上（隔太久、缺行）返回 null，调用方要整段重读。
 */
export function mergeRows(old, fresh, timeOf, keep, step = BAR_MS) {
  if (!old?.length || !fresh?.length) return null;
  const from = timeOf(fresh[0]);
  if (from > timeOf(old.at(-1)) + step) return null;
  return [...old.filter((r) => timeOf(r) < from), ...fresh].slice(-keep);
}

function prefix(n, fn) {
  const s = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) s[i + 1] = s[i] + fn(i);
  return s;
}

/** 每根已收盘 K 的特征。基线窗口不含正在评估的这 1 小时。 */
export function features(bars, oiHist) {
  const n = bars.length;
  const first = BASE + 2 * W;
  if (n <= first) return [];
  const oiAt = new Map((oiHist || []).map((r) => [+r.timestamp, +r.sumOpenInterest]));
  // OI 时间戳 T 是 T 时刻的快照，对应收盘于 T 的那根 K
  const oi = bars.map((b) => oiAt.get(b.t + BAR_MS) || null);
  const ret = bars.map((b, i) => (i ? b.c / bars[i - 1].c - 1 : 0));
  const net = bars.map((b) => 2 * b.buy - b.q);
  const pq = prefix(n, (i) => bars[i].q);
  const pn = prefix(n, (i) => net[i]);
  const sumQ = (i) => pq[i + 1] - pq[Math.max(0, i + 1 - W)];
  const sumN = (i) => pn[i + 1] - pn[Math.max(0, i + 1 - W)];
  const oiChg = (i) => (i >= W && oi[i] && oi[i - W] ? oi[i] / oi[i - W] - 1 : null);
  const pr2 = prefix(n, (i) => ret[i] ** 2);
  const pf = prefix(n, sumN);
  const pf2 = prefix(n, (i) => sumN(i) ** 2);
  const sumN4 = (i) => pn[i + 1] - pn[Math.max(0, i + 1 - W4)];
  const pg = prefix(n, sumN4);
  const pg2 = prefix(n, (i) => sumN4(i) ** 2);
  const po2 = prefix(n, (i) => (oiChg(i) || 0) ** 2);
  const poN = prefix(n, (i) => (oiChg(i) == null ? 0 : 1));

  const out = [];
  for (let i = first; i < n; i++) {
    const e = i - W + 1;
    const s = e - BASE;
    const sigma = Math.sqrt((pr2[e] - pr2[s]) / BASE) * Math.sqrt(W);
    const meanQ = ((pq[e] - pq[s]) / BASE) * W;
    const mf = (pf[e] - pf[s]) / BASE;
    const sf = Math.sqrt(Math.max(0, (pf2[e] - pf2[s]) / BASE - mf * mf));
    const oN = poN[e] - poN[s];
    const so = oN >= BASE / 2 ? Math.sqrt((po2[e] - po2[s]) / oN) : 0;
    const o4 = oiChg(i);
    const r4 = bars[i].c / bars[i - W].c - 1;
    // 4 小时净买的基线到这 4 小时开始前为止，同样取 2 天
    const e4 = i - W4 + 1;
    const s4 = Math.max(W4, e4 - BASE);
    const n4 = e4 - s4;
    const mg = (pg[e4] - pg[s4]) / n4;
    const sg = Math.sqrt(Math.max(0, (pg2[e4] - pg2[s4]) / n4 - mg * mg));
    if (!(sigma > 0) || !(meanQ > 0) || !(sf > 0)) continue;
    out.push({
      i,
      t: bars[i].t + BAR_MS,
      price: bars[i].c,
      r4,
      mv: r4 / sigma,
      rv: sumQ(i) / meanQ,
      net: sumN(i),
      fz: sumN(i) / sf,
      o4,
      oz: o4 == null || !(so > 0) ? null : o4 / so,
      sigma,
      f4: sg > 0 ? sumN4(i) / sg : null,
      r16: bars[i].c / bars[i - W4].c - 1,
      d24: i >= 96 ? bars[i].c / bars[i - 96].c - 1 : null,
      base: { meanQ, sf, so, sg },
    });
  }
  return out;
}

/**
 * 在两根 15 分钟之间补上 5 分钟的检查点：最近 1 小时 / 4 小时用 5 分钟数据算，
 * 「平时」沿用刚收盘那根 15 分钟的（平时是 2 天的平均，差几分钟没有区别）。
 * i 带小数，表示落在两根之间。只有 5 分钟数据够长的那一段（约 37 小时）有。
 */
export function fineFeatures(bars, feats, fine, fineOi) {
  if (!fine?.length || !feats.length) return feats;
  const at = new Map(feats.map((x) => [x.t, x]));
  const oiAt = new Map((fineOi || []).map((r) => [+r.timestamp, +r.sumOpenInterest]));
  const n = fine.length;
  const pq = prefix(n, (i) => fine[i].q);
  const pn = prefix(n, (i) => 2 * fine[i].buy - fine[i].q);
  const [H1, H4] = [W * 3, W4 * 3];
  const add = [];
  for (let j = H4; j < n; j++) {
    const t = fine[j].t + FINE_MS;
    const x = t % BAR_MS ? at.get(t - (t % BAR_MS)) : null;
    if (!x || fine[j].t - fine[j - H4].t !== H4 * FINE_MS) continue; // 中间缺了几根的不算
    const { meanQ, sf, so, sg } = x.base;
    const price = fine[j].c;
    const [now, was] = [oiAt.get(t), oiAt.get(t - H1 * FINE_MS)];
    const r4 = price / fine[j - H1].c - 1;
    const net = pn[j + 1] - pn[j + 1 - H1];
    const o4 = now && was ? now / was - 1 : null;
    add.push({
      i: x.i + (t - x.t) / BAR_MS, t, price, r4,
      mv: r4 / x.sigma,
      rv: (pq[j + 1] - pq[j + 1 - H1]) / meanQ,
      net,
      fz: net / sf,
      o4,
      oz: o4 == null || !(so > 0) ? null : o4 / so,
      sigma: x.sigma,
      f4: sg > 0 ? (pn[j + 1] - pn[j + 1 - H4]) / sg : null,
      r16: price / fine[j - H4].c - 1,
      d24: x.i >= 96 ? price / bars[x.i - 96].c - 1 : null,
    });
  }
  return [...feats, ...add].sort((a, b) => a.t - b.t);
}

/** 触发之后的每一根：触发点落在两根 15 分钟之间时，先用 5 分钟接上；末尾没收完的那根也用 5 分钟补 */
function pathAfter(ep, bars, fine) {
  const k = Math.floor(ep.i);
  const whole = ep.i === k;
  const from = whole ? k + 1 : k + 2;
  const joint = bars[k].t + (whole ? 1 : 2) * BAR_MS;
  const end = Math.max(joint, bars.at(-1).t + BAR_MS);
  const small = (test) => fine.filter(test).map((b) => ({ ...b, end: b.t + FINE_MS }));
  return [
    ...(whole ? [] : small((b) => b.t >= ep.t && b.t < joint)),
    ...bars.slice(from).map((b) => ({ ...b, end: b.t + BAR_MS })),
    ...small((b) => b.t >= end),
  ];
}

/**
 * 把触发点合并成「一段异动」。首次触发价是重点：之后的涨跌都从它算。
 * @param btcFeat Map<t, feature>，用来标记「跟随大盘」
 */
export function episodes(symbol, bars, feats, btcFeat = null, fine = []) {
  const open = {};
  const list = [];
  for (const x of feats) {
    const type = classify(x);
    if (!type) continue;
    const strong = classify(x, STRONG) === type;
    const cur = open[type];
    if (cur && x.i - cur.i < EPISODE) {
      cur.strong = cur.strong || strong;
      if (x.i - cur.lastHit >= W) { cur.hits += 1; cur.lastHit = x.i; }
      cur.lastI = x.i;
      cur.lastT = x.t;
      continue;
    }
    const btc = btcFeat?.get(x.t);
    const side = TYPES[type].side;
    const withBtc = !!(btc && side && symbol !== 'BTCUSDT' && btc.r16 * side > BTC_SAME);
    const late = !!(side && x.f4 != null && x.f4 * side > LATE_FLOW);
    const ep = {
      symbol, type, side, strong, strong0: strong, hits: 1,
      i: x.i, lastHit: x.i, lastI: x.i,
      t: x.t, lastT: x.t,
      price: x.price, r4: x.r4, rv: x.rv, net: x.net, o4: x.o4, d24: x.d24, sigma: x.sigma,
      withBtc,
      late,
      // 不靠大盘、也不是走了一段才触发的
      fresh: !!(btc && side && x.f4 != null && symbol !== 'BTCUSDT' && !withBtc && !late),
    };
    open[type] = ep;
    list.push(ep);
  }
  const last = bars.length - 1;
  for (const ep of list) {
    const path = pathAfter(ep, bars, fine);
    let hi = ep.price;
    let lo = ep.price;
    for (const b of path) {
      if (b.h > hi) hi = b.h;
      if (b.l < lo) lo = b.l;
    }
    ep.now = (path.at(-1)?.c ?? ep.price) / ep.price - 1;
    ep.maxUp = hi / ep.price - 1;
    ep.maxDn = lo / ep.price - 1;
    ep.active = last - ep.lastI < ACTIVE_BARS;
    ep.plan = planOf(ep, path);
    ep.after = ep.i + FOLLOW <= last ? bars[Math.floor(ep.i) + FOLLOW].c / ep.price - 1 : null;
  }
  return list;
}

function planOf(ep, path) {
  if (!ep.fresh || (ep.type !== 'up_open' && ep.type !== 'dn_open')) return null;
  const { side } = ep;
  const entry = path[0] ? path[0].o : ep.price;
  const stop = entry * (1 - side * PLAN_STOP * ep.sigma);
  const p = { entry, stop, state: 'open', until: ep.t + PLAN_HOLD * BAR_MS, exit: null, exitAt: null };
  for (const b of path) {
    if (side > 0 ? b.l <= stop : b.h >= stop) {
      p.state = 'stop';
      p.exit = side > 0 ? Math.min(b.o, stop) : Math.max(b.o, stop);
    } else if (b.end >= p.until) {
      p.state = 'time';
      p.exit = b.c;
    }
    if (p.state !== 'open') { p.exitAt = b.end; break; }
  }
  p.move = side * ((p.exit ?? path.at(-1)?.c ?? entry) / entry - 1);
  return p;
}

/**
 * 每条异动的明确建议。go=true 只在触发后 1 小时内；其余「不开 / 别追」都没有单子。
 * @returns {{ text, dir, go, why }}
 */
export function adviceOf(ep, now = Date.now()) {
  const w = ep.side > 0 ? '多' : '空';
  const dir = ep.side > 0 ? 'long' : 'short';
  if (ep.plan) {
    if (ep.plan.state === 'stop') return { text: `试${w}已止损`, dir: '', go: false, why: '这一笔已经碰到止损，结束了。' };
    if (ep.plan.state === 'time') return { text: `试${w}已到期`, dir: '', go: false, why: '已满 12 小时，按规则平掉。' };
    if (now - ep.t <= ENTER_MS) return { text: `试${w}`, dir, go: true, why: `新仓位在推${ep.side > 0 ? '涨' : '跌'}，BTC 没有带动，刚开始。` };
    return { text: `持${w}中，别再追`, dir, go: false, why: '触发已超过 1 小时，检验里这时再进没有明显优势。' };
  }
  if (ep.type === 'up_open') {
    return ep.withBtc || ep.late
      ? { text: '别追多', dir: '', go: false, why: `${ep.withBtc ? '是跟着 BTC 涨的' : '买盘已经持续 4 小时'}，检验里追进去约四分之三亏。也不要因此做空。` }
      : { text: '不开', dir: '', go: false, why: '判断不了是不是独立启动。' };
  }
  if (ep.type === 'dn_open') {
    return ep.withBtc
      ? { text: '别追空', dir: '', go: false, why: '是跟着 BTC 跌的，检验里追空平均亏。' }
      : { text: '不开', dir: '', go: false, why: ep.late ? '卖盘已经持续 4 小时，做多做空都没有优势。' : '判断不了是不是独立启动。' };
  }
  if (ep.type === 'up_cover') {
    return ep.strong0
      ? { text: '别追多', dir: '', go: false, why: '是空单平仓推上去的，检验里 12 小时后还涨的只有约四分之一。' }
      : { text: '不开', dir: '', go: false, why: '是空单平仓推上去的，之后涨跌没有规律。' };
  }
  if (ep.type === 'dn_flush') return { text: '不开', dir: '', go: false, why: '是多单离场，检验里抄底和追空都没有稳定优势。' };
  return { text: '不开，等方向', dir: '', go: false, why: '价格没动，检验里做多、做空、等突破再进都没有稳定优势。' };
}

function median(a) {
  if (!a.length) return null;
  const s = [...a].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** 该币平时 4 小时涨跌幅的中位数，战绩里做对照 */
export function normalMove(bars) {
  const a = [];
  for (let i = BASE; i + FOLLOW < bars.length; i += 4) {
    a.push(Math.abs(bars[i + FOLLOW].c / bars[i].c - 1));
  }
  return median(a);
}

/** 各类异动触发 4 小时后的实际结果。normals: { symbol: 平时幅度 } */
export function trackRecord(eps, normals) {
  const out = {};
  for (const type of Object.keys(TYPES)) {
    const done = eps.filter((e) => e.type === type && e.after != null);
    const ratios = done.map((e) => Math.abs(e.after) / normals[e.symbol]).filter(Number.isFinite);
    const sided = done.filter((e) => e.side);
    out[type] = {
      n: done.length,
      moveX: median(ratios),
      follow: sided.length ? sided.filter((e) => e.after * e.side > 0).length / sided.length : null,
    };
  }
  return out;
}

/** 独立启动和其余有方向的异动，4 小时后顺着触发方向的各占多少 */
export function freshRecord(eps) {
  const done = eps.filter((e) => e.side && e.after != null && e.symbol !== 'BTCUSDT');
  const rate = (list) => ({
    n: list.length,
    follow: list.length ? list.filter((e) => e.after * e.side > 0).length / list.length : null,
  });
  return { fresh: rate(done.filter((e) => e.fresh)), rest: rate(done.filter((e) => !e.fresh)) };
}
