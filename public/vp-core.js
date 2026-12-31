/**
 * 成交量分布（Volume Profile，纯计算）。bars: [{h,l,c,v}]，v 是成交额。
 * 没有逐笔成交，所以把每根 K 线的成交额平均摊在它的最高和最低之间，是近似值；K 线周期越小越准。
 */
export function volumeProfile(bars, rows = 60) {
  const lo = Math.min(...bars.map((b) => b.l));
  const hi = Math.max(...bars.map((b) => b.h));
  if (!bars.length || !(hi > lo)) return null;
  const step = (hi - lo) / rows;
  const at = (p) => Math.min(rows - 1, Math.max(0, Math.floor((p - lo) / step)));
  const vol = new Array(rows).fill(0);
  for (const b of bars) {
    if (!(b.v > 0)) continue;
    const [a, z] = [at(b.l), at(b.h)];
    if (a === z) { vol[a] += b.v; continue; }
    const per = b.v / (b.h - b.l);
    for (let i = a; i <= z; i++) vol[i] += per * Math.max(0, Math.min(b.h, lo + (i + 1) * step) - Math.max(b.l, lo + i * step));
  }
  const sum = vol.reduce((s, v) => s + v, 0);
  if (!(sum > 0)) return null;
  const top = vol.indexOf(Math.max(...vol));
  // 价值区：从最密的一格往两边扩，哪边多先收哪边，直到占 70%
  let [a, z, got] = [top, top, vol[top]];
  while (got < sum * 0.7) {
    const [dn, up] = [a > 0 ? vol[a - 1] : -1, z < rows - 1 ? vol[z + 1] : -1];
    if (up >= dn) { z += 1; got += up; } else { a -= 1; got += dn; }
  }
  return {
    max: vol[top], a, z, top,
    rows: vol.map((v, i) => ({ lo: lo + i * step, hi: lo + (i + 1) * step, v })),
    poc: lo + (top + 0.5) * step, val: lo + a * step, vah: lo + (z + 1) * step,
  };
}
