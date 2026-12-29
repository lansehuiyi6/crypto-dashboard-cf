/**
 * 上次看到的首页结果，存在本机，下次打开先显示，新数据到了再逐块换掉。
 * 只用来看：旧结果不算「可以开」，也不发通知（见 overview.js 的 readCoin）。
 */
const CACHE = 'cd-view-v1';
const URL_KEY = '/__view';
export const KEEP_MS = 12 * 3600 * 1000; // 再旧就没有参考价值了
const TFS = ['1m', '5m', '15m', '1h', '4h', '1d', '1w'];

/** 只留首页要画的部分，K 线原始数据不存 */
export function packView(S, now = Date.now()) {
  const b = S.board || {};
  const coins = {};
  for (const [k, r] of Object.entries((S.study && S.study.coins) || {})) {
    const one = (x) => ({ read: x.read, obs: x.obs });
    coins[k] = { zxhy: one(r.zxhy), ronnie: one(r.ronnie), trend: r.trend, trend15: r.trend15, levels: r.levels };
  }
  return {
    at: now,
    board: { ...Object.fromEntries(TFS.map((tf) => [tf, b[tf] || {}])), shortHistory: b.shortHistory },
    scalp: S.scalp, prices: S.prices, usdtD: S.usdtD, market: S.market, hl: S.hl,
    study: S.study && { coins, failed: (S.study.failed || []).map((f) => ({ sym: f.sym })) },
  };
}

export const usable = (v, now = Date.now()) => Boolean(v && v.at > 0 && v.at <= now && now - v.at < KEEP_MS);

export async function saveView(S) {
  try {
    await (await caches.open(CACHE)).put(URL_KEY, new Response(JSON.stringify(packView(S))));
  } catch { /* 隐私模式或空间不够：下次就从空白开始 */ }
}

export async function loadView() {
  try {
    const hit = await (await caches.open(CACHE)).match(URL_KEY);
    const v = hit && await hit.json();
    return usable(v) ? v : null;
  } catch { return null; }
}
