import { SignalStore, getStore } from './store.js';
import { dispatchAndRecord } from './dispatch-scan.js';
import { cronCanSkip } from './scan-refresh.js';
import { assembleMarketSignals } from './market-signals.js';
import { fetchBinancePrices, fetchGlobalOverview, inverseHint } from './live-market.js';
import { fetchStrategyBoard, fetchUsdtDStrategies, normalizeBoard, boardHasRows, mergeBoards, analyzeOneSymbol } from './ema-strategy.js';

export { SignalStore };

const VS_PAGE_URL = 'https://www.valuescan.io';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

function json(data, status = 200, extraHeaders = null) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...cors,
      ...(extraHeaders || {}),
    },
  });
}

async function proxyValuescan(endpoint) {
  const body = JSON.stringify({ page: 1, pageSize: 50 });
  try {
    const res = await fetch(`https://api.valuescan.io/api${endpoint}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: VS_PAGE_URL,
        Referer: VS_PAGE_URL + '/',
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
        Accept: 'application/json',
      },
      body,
    });
    const text = await res.text();
    return new Response(text, {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        ...cors,
      },
    });
  } catch (e) {
    return json({ error: e.message }, 502);
  }
}

const VS_BOARD_URL = 'https://api.valuescan.ai/api/ai-choose/zones/observation/page';

/** ValueScan 新版公开榜单（观察区，免登录可见）。缓存 5 分钟；上游失败时一小时内的旧数据仍可用，带读取时间 */
async function valuescanBoard(ctx) {
  const cache = caches.default;
  const key = new Request(VS_BOARD_URL, { method: 'GET' });
  const hit = await cache.match(key);
  const old = hit ? await hit.json().catch(() => null) : null;
  if (old && Date.now() - old.fetchedAt < 5 * 60 * 1000) return json(old);
  try {
    const res = await fetch(VS_BOARD_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ page: 1, pageSize: 50 }),
      signal: AbortSignal.timeout(8000),
    });
    const data = await res.json();
    if (data?.code !== 200 || !Array.isArray(data.data?.list)) throw new Error('ValueScan ' + (data?.code || res.status));
    const out = { code: 200, data: data.data, fetchedAt: Date.now() };
    ctx.waitUntil(cache.put(key, json(out, 200, { 'Cache-Control': 'public, max-age=3600' })));
    return json(out);
  } catch (e) {
    return old ? json(old) : json({ error: e.message }, 502);
  }
}

const saveScanStatus = (env) => (row) => getStore(env).fetch('https://do/scan-status', {
  method: 'POST',
  body: JSON.stringify(row),
});

function isUpstreamRateLimit(res, parsed) {
  if (!res.ok) return true;
  if (!parsed || typeof parsed !== 'object') return false;
  return parsed.status?.error_code === 429
    || /rate limit/i.test(String(parsed.status?.error_message || parsed.error || ''));
}

async function proxyGet(url, ctx) {
  const cache = caches.default;
  const cacheKey = new Request(url, { method: 'GET' });
  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; CryptoDashboard/1.0)',
        Accept: 'application/json',
      },
    });
    const text = await res.text();
    let parsed = null;
    try { parsed = JSON.parse(text); } catch { /* not json */ }

    if (isUpstreamRateLimit(res, parsed)) {
      const cached = await cache.match(cacheKey);
      if (cached) {
        const headers = new Headers(cached.headers);
        headers.set('X-Cache', 'HIT-STALE');
        return new Response(cached.body, { status: 200, headers });
      }
      return json({ error: parsed?.status?.error_message || parsed?.error || 'rate limited' }, 429);
    }

    const out = new Response(text, {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'public, max-age=60',
        ...cors,
      },
    });
    if (ctx) ctx.waitUntil(cache.put(cacheKey, out.clone()));
    return out;
  } catch (e) {
    const cached = await cache.match(cacheKey);
    if (cached) return cached;
    return json({ error: e.message }, 502);
  }
}

async function authorize(request, env) {
  const expected = (env.CRON_SECRET || '').trim();
  if (!expected) return false;
  const hdr = request.headers.get('Authorization') || '';
  const token = (hdr.startsWith('Bearer ') ? hdr.slice(7) : hdr).trim();
  const enc = new TextEncoder();
  const a = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(token)));
  const b = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(expected)));
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

async function readSnapshot(env) {
  const stub = getStore(env);
  const res = await stub.fetch('https://do/snapshot');
  return res.json();
}

async function handleApi(request, env, ctx) {
  const url = new URL(request.url);
  const pathname = url.pathname;

  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: cors });
  }

  if (pathname === '/api/ingest' && request.method === 'POST') {
    if (!(await authorize(request, env))) {
      return json({ error: 'unauthorized' }, 401);
    }
    const stub = getStore(env);
    return stub.fetch('https://do/ingest', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: await request.text(),
    });
  }

  if (pathname === '/api/scan-refresh') {
    if (request.method !== 'POST') return json({ error: 'POST only' }, 405);
    const claim = await (await getStore(env).fetch('https://do/scan-claim')).json();
    if (!claim.go) return json(claim);
    try {
      await dispatchAndRecord(env, saveScanStatus(env));
      return json(claim);
    } catch {
      return json({ go: false, reason: 'failed', dataAt: claim.dataAt, running: false }, 502);
    }
  }
  if (pathname === '/api/scan-status') return getStore(env).fetch('https://do/scan-status');
  if (pathname === '/api/valuescan/board') return valuescanBoard(ctx);
  if (pathname === '/api/valuescan/long') {
    const snap = await readSnapshot(env);
    if (snap.valuescan?.data?.long) return json(snap.valuescan.data.long);
    return proxyValuescan('/chance/getChangeCoinPage');
  }
  if (pathname === '/api/valuescan/short') {
    const snap = await readSnapshot(env);
    if (snap.valuescan?.data?.short) return json(snap.valuescan.data.short);
    return proxyValuescan('/chance/getChangeCoinRiskPage');
  }
  if (pathname === '/api/valuescan/alert') {
    const snap = await readSnapshot(env);
    if (snap.valuescan?.data?.alert) return json(snap.valuescan.data.alert);
    return proxyValuescan('/chance/getFundsMovementPage');
  }

  if (pathname === '/api/coingecko/prices') {
    try {
      const live = await fetchBinancePrices();
      if (live.bitcoin) {
        return json({ ...live, meta: { source: 'binance', fetchedAt: Date.now() } });
      }
    } catch { /* fall through */ }

    const ids = url.searchParams.get('ids') || 'bitcoin,ethereum,binancecoin,solana,ripple,dogecoin';
    const liveCg = await proxyGet(
      `https://api.coingecko.com/api/v3/simple/price?ids=${ids}&vs_currencies=usd&include_24hr_change=true`,
      ctx,
    );
    const cgData = await liveCg.clone().json().catch(() => null);
    if (cgData?.bitcoin && !cgData.status && !cgData.error) {
      return json({ ...cgData, meta: { source: 'coingecko', fetchedAt: Date.now() } });
    }

    const snap = await readSnapshot(env);
    if (snap.prices?.data?.bitcoin && !snap.prices.data.error && !snap.prices.data.status) {
      return json({
        ...snap.prices.data,
        meta: { source: 'snapshot', fetchedAt: snap.prices.timestamp || Date.now() },
      });
    }
    return liveCg;
  }

  if (pathname === '/api/gold/spot') {
    const live = await proxyGet('https://xaus.com/api/v1/spot', ctx);
    const liveData = await live.clone().json().catch(() => null);
    if (liveData?.spot_usd_oz) {
      return json({ ...liveData, meta: { source: 'live', fetchedAt: Date.now() } });
    }
    const snap = await readSnapshot(env);
    if (snap.gold?.data?.spot_usd_oz) {
      return json({
        ...snap.gold.data,
        meta: { source: 'snapshot', fetchedAt: snap.gold.timestamp || Date.now() },
      });
    }
    return live;
  }

  if (pathname === '/api/overview') {
    const snap = await readSnapshot(env);
    let overview = null;
    let source = 'snapshot';
    try {
      overview = await fetchGlobalOverview(snap.global?.data || null);
      source = 'live';
    } catch {
      overview = snap.global?.data || null;
    }
    if (!overview) return json({ error: 'overview unavailable' }, 502);
    const btcCh = snap.prices?.data?.bitcoin?.usd_24h_change;
    return json({
      ...overview,
      inverse: inverseHint(overview, btcCh),
      source,
      fetchedAt: overview.updatedAt || Date.now(),
    });
  }

  if (pathname === '/api/signals') {
    const stub = getStore(env);
    const qs = url.searchParams.toString();
    const res = await stub.fetch(`https://do/signals?${qs}`);
    const data = await res.json();
    return json(data, res.status);
  }

  if (pathname === '/api/signals/history') {
    const stub = getStore(env);
    return stub.fetch('https://do/history');
  }

  if (pathname === '/api/signals/trending') {
    const stub = getStore(env);
    return stub.fetch('https://do/trending');
  }

  if (pathname === '/api/ema-strategy') {
    const snap = await readSnapshot(env);
    const cached = normalizeBoard(snap.strategies?.data);
    const usdtD = snap.global?.data?.usdtDominance;
    let liveUsdt = null;
    try {
      liveUsdt = await fetchUsdtDStrategies(usdtD);
    } catch (e) {
      console.warn('[ema-strategy] usdtD failed', e.message);
    }
    try {
      const live = await fetchStrategyBoard(usdtD, {
        includeUsdtD: false,
        intervals: ['15m', '1h', '4h', '1d', '1w'],
      });
      if (liveUsdt) live.usdtD = liveUsdt;
      const merged = mergeBoards(live, cached);
      if (liveUsdt && (liveUsdt['1h'] || liveUsdt['15m'])) merged.usdtD = liveUsdt;
      if (boardHasRows(merged)) {
        return json({
          ...merged,
          source: boardHasRows(live) ? 'live' : 'snapshot',
          fetchedAt: Date.now(),
        });
      }
    } catch (e) {
      console.warn('[ema-strategy] live failed', e.message);
    }
    if (boardHasRows(cached) || (liveUsdt && (liveUsdt['1h'] || liveUsdt['15m']))) {
      return json({
        ...cached,
        usdtD: liveUsdt || cached.usdtD,
        source: 'snapshot',
        fetchedAt: snap.strategies?.timestamp || Date.now(),
      });
    }
    return json({
      ...cached,
      usdtD: liveUsdt || cached.usdtD,
      source: 'empty',
      fetchedAt: Date.now(),
      errors: cached.errors || ['币安 K 线暂不可用，等待扫描写入'],
    });
  }

  if (pathname === '/api/trade-advice' || pathname.startsWith('/api/trade-advice/')) {
    if (request.method !== 'GET' && request.method !== 'POST') {
      return json({ ok: false, error: 'method not allowed' }, 405);
    }
    let raw = '';
    const m = pathname.match(/^\/api\/trade-advice\/([^/]+)$/);
    if (m) {
      try { raw = decodeURIComponent(m[1]); } catch { raw = m[1]; }
    }
    if (!raw) raw = url.searchParams.get('symbol') || url.searchParams.get('pair') || '';
    if (!raw && request.method === 'POST') {
      const body = await request.json().catch(() => null);
      if (body && typeof body === 'object') raw = body.symbol || body.pair || '';
    }
    if (!String(raw).trim()) {
      return json({ ok: false, error: '请输入币对，如 btcusdt' }, 400);
    }
    try {
      const result = await analyzeOneSymbol(raw);
      if (!result.ok) {
        const status = result.status || 422;
        const body = { ...result };
        delete body.status;
        return json(body, status);
      }
      return json(result, 200, { 'Cache-Control': 'public, max-age=15' });
    } catch (e) {
      return json({ ok: false, error: e.message || '分析失败' }, e.status || 502);
    }
  }

  if (pathname === '/api/hl-smart-money') {
    const snap = await readSnapshot(env);
    const packed = snap.hlSmartMoney;
    const data = packed?.data;
    if (data && (data.scale || (Array.isArray(data.events) && data.events.length))) {
      return json({
        ...data,
        source: 'snapshot',
        fetchedAt: packed.timestamp || data.asOf || Date.now(),
      }, 200, { 'Cache-Control': 'public, max-age=60' });
    }
    return json({
      ok: true,
      source: 'empty',
      scale: null,
      events: [],
      fetchedAt: Date.now(),
      hint: '等待定时扫描写入 Hyperliquid 聪明钱快照',
    }, 200, { 'Cache-Control': 'public, max-age=15' });
  }

  if (pathname === '/api/market-signals') {
    const snap = await readSnapshot(env);
    let prices = snap.prices?.data || {};
    let gold = snap.gold?.data || null;
    try {
      const live = await fetchBinancePrices();
      if (live.bitcoin) prices = { ...prices, ...live };
    } catch { /* keep snapshot prices */ }
    const board = snap.strategies?.data || {};
    return json(assembleMarketSignals({
      majors: snap.majors?.data || {},
      prices,
      gold,
      strategies: board,
    }));
  }

  return json({ error: 'Not Found' }, 404);
}

/** 文件名带指纹，读到了可以一直缓存；没读到（刚发布、节点还没同步）绝不能缓存 */
export function staticCache(res) {
  const out = new Response(res.body, res);
  out.headers.set('Cache-Control', res.ok || res.status === 304 ? 'public, max-age=31536000, immutable' : 'no-store');
  return out;
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) {
      return handleApi(request, env, ctx);
    }
    const res = await env.ASSETS.fetch(request);
    return url.pathname.startsWith('/static/') ? staticCache(res) : res;
  },

  // Worker 不自己扫（免费档 CPU 和子请求不够），只负责准时叫醒 GitHub Actions
  async scheduled(event, env) {
    const last = await getStore(env).fetch('https://do/scan-status').then((r) => r.json()).catch(() => ({}));
    if (cronCanSkip(last)) return;
    await dispatchAndRecord(env, saveScanStatus(env));
  },
};
