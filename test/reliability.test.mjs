import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateTfForecast } from '../public/ema-core.js';
import { fetchKlines, analyzeOneSymbol } from '../src/ema-strategy.js';
import { assembleMarketSignals } from '../src/market-signals.js';
import { dispatchScan } from '../src/dispatch-scan.js';

const long = { combined: { dir: 'long', label: '多' }, bb: { width: 'steady', label: '稳' } };
const htf = (stance) => ({ ready: true, macdBull: true, hist: 1, htf: { stance, midKind: 'neutral' } });
const base = {
  r1m: { pulse: { dir: 'long', kind: 'trigger' }, combined: { label: '触发多' } },
  r5m: { pulse: { dir: 'long', confirm: 'long' }, combined: { label: '跟上' } },
  r15: long, r1h: long, h4: htf('both'), d1: htf('both'), w1: htf('long-only'),
};
const label = (x) => evaluateTfForecast({ ...base, ...x }).pred;

test('周线和日线齐全时照常给出方向', () => assert.equal(label({}).label, '试多'));
test('周线或日线没读到时不开', () => {
  for (const x of [{ w1: null }, { d1: null }]) {
    assert.deepEqual([label(x).dir, label(x).label], ['watch', '背景未就绪']);
  }
});
test('新币上市太短时放行并写明', () => {
  const p = label({ w1: null, shortHistory: { '1w': true } });
  assert.equal(p.dir, 'long');
  assert.match(p.reason, /没有周线限制/);
});

// 模拟交易所：handler(host, url) 返回 JSON 或抛错
function stub(t, handler) {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    const url = new URL(String(input));
    calls.push({ url, init });
    const body = handler(url);
    if (body instanceof Response) return body;
    return Response.json(body);
  });
  return calls;
}
const bybit = (n) => ({ retCode: 0, result: { list: Array.from({ length: n }, (_, i) => [String((n - i) * 6e4), '1', '1.1', '0.9', '1', '5', '5']) } });

test('备用交易所的日线周线用 UTC、周一开盘', async (t) => {
  const calls = stub(t, () => ({}));
  await assert.rejects(fetchKlines('BTCUSDT', '1w', 100));
  await assert.rejects(fetchKlines('BTCUSDT', '1d', 120));
  const of = (host, key) => [...new Set(calls.filter((c) => c.url.host.includes(host)).map((c) => c.url.searchParams.get(key)))];
  assert.deepEqual(of('bitget', 'granularity'), ['1Wutc', '1Dutc']);
  assert.deepEqual(of('okx', 'bar'), ['1Wutc', '1Dutc']);
  assert.deepEqual(of('gateio', 'interval'), ['1w', '1d']);
});
test('Bitget 周线短不算新币，Bybit 短才算', async (t) => {
  let host = 'bitget';
  stub(t, (u) => {
    if (u.host.includes('bitget') && host === 'bitget') return { code: '00000', data: Array(13).fill([1, 1, 1, 1, 1, 1, 1]) };
    if (u.host.includes('bybit') && host === 'bybit') return bybit(13);
    return new Response('{}', { status: 500 });
  });
  await assert.rejects(fetchKlines('BTCUSDT', '1w', 100), (e) => e.shortHistory === false);
  host = 'bybit';
  await assert.rejects(fetchKlines('NEWUSDT', '1w', 100), (e) => e.shortHistory === true);
});
test('周线第一次失败会重试', async (t) => {
  let weekly = 0;
  stub(t, (u) => {
    if (!u.host.includes('bybit')) return new Response('{}', { status: 500 });
    const w = u.searchParams.get('interval') === 'W';
    if (w && ++weekly <= 2) return new Response('{}', { status: 500 }); // 第一轮 linear + spot
    return bybit(Number(u.searchParams.get('limit')));
  });
  const r = await analyzeOneSymbol('btcusdt');
  assert.equal(r.ok, true);
  assert.deepEqual(r.missing, []);
});

test('接口不再返回写死的旧行情', () => {
  assert.deepEqual(Object.keys(assembleMarketSignals()).sort(), ['tradingSignals', 'updated']);
});
test('定时任务触发 GitHub 扫描，失败会抛出', async (t) => {
  let status = 204;
  const calls = stub(t, () => new Response(null, { status }));
  const env = { GITHUB_REPO: 'a/b', GITHUB_DISPATCH_TOKEN: 'x' };
  await dispatchScan(env);
  assert.equal(calls[0].url.pathname, '/repos/a/b/actions/workflows/scan.yml/dispatches');
  status = 401;
  await assert.rejects(dispatchScan(env), /401/);
  await assert.rejects(dispatchScan({}), /GITHUB_DISPATCH_TOKEN/);
});
