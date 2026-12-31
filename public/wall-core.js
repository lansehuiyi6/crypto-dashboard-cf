/**
 * 合约挂单墙（纯计算）。depth 是币安 /fapi/v1/depth 的回包，最多 1000 档，流动性好的币只够看很近的一段。
 * 把价格相近的挂单合成一格，挑每边金额最大的几格。
 */
const nice = (x) => { const p = 10 ** Math.floor(Math.log10(x)); return [1, 2, 5, 10].find((m) => m * p >= x * 0.999999) * p; };

export function wallsOf(depth, top = 3) {
  const read = (list) => (list || []).map(([p, q]) => [+p, +p * +q]).filter(([p, u]) => p > 0 && u > 0);
  const [bids, asks] = [read(depth.bids), read(depth.asks)];
  if (!bids.length || !asks.length) return null;
  const mid = (bids[0][0] + asks[0][0]) / 2;
  const span = Math.min(mid - bids.at(-1)[0], asks.at(-1)[0] - mid);
  if (!(span > 0)) return null;
  const step = nice(span / 40);
  const side = (list) => {
    const m = new Map();
    let sum = 0;
    for (const [p, u] of list) {
      if (Math.abs(p - mid) > span * 1.000001) continue; // 两边看一样远才能比多少
      const k = Math.floor(p / step + 1e-9);
      const g = m.get(k) || { usd: 0, price: p, best: 0 };
      g.usd += u;
      if (u > g.best) { g.best = u; g.price = p; } // 用这一格里最大那笔的价格
      m.set(k, g);
      sum += u;
    }
    const all = [...m.values()].map((g) => g.usd).sort((a, b) => a - b);
    const usual = all[all.length >> 1] || 0;
    return {
      sum,
      list: [...m.values()].map((g) => ({ price: g.price, usd: g.usd, times: usual ? g.usd / usual : 0, dist: (g.price / mid - 1) * 100 }))
        .filter((g) => g.times >= 2).sort((a, b) => b.usd - a.usd).slice(0, top),
    };
  };
  return { mid, far: (span / mid) * 100, buy: side(bids), sell: side(asks) };
}
