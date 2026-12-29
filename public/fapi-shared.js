/** 几个栏目都要的币安合约大表：同时要就合并成一次，ttl 内直接用上次的。调用方不要改返回的内容 */
const held = new Map();

export function sharedFapi(path, ttl) {
  const hit = held.get(path);
  if (hit && Date.now() - hit.at < ttl) return hit.p;
  const p = fetch(`https://fapi.binance.com${path}`, { signal: AbortSignal.timeout(20000) }).then((res) => {
    if (res.ok) return res.json();
    throw Object.assign(new Error(`HTTP ${res.status}`), { limited: res.status === 429 || res.status === 418 });
  });
  const mine = { at: Date.now(), p };
  held.set(path, mine);
  // 失败的不留，下次重新读
  p.catch(() => { if (held.get(path) === mine) held.delete(path); });
  return p;
}
export const allTickers = () => sharedFapi('/fapi/v1/ticker/24hr', 30 * 1000);
export const contractInfo = () => sharedFapi('/fapi/v1/exchangeInfo', 30 * 60 * 1000);
