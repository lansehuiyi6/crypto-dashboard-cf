/** 把成交量分布画在 K 线图上（lightweight-charts 的 primitive）。read() 返回 { profile, from, to }，from 为空时贴右边画 */
const IN = 'rgba(88, 166, 255, 0.55)'; // 价值区
const OUT = 'rgba(139, 148, 158, 0.4)';
const TOP = 'rgba(230, 237, 243, 0.75)';

export function vpPrimitive(read) {
  let env = null;
  const renderer = {
    draw(target) {
      const d = env && read();
      if (!d?.profile) return;
      target.useMediaCoordinateSpace(({ context: c, mediaSize: { width, height } }) => {
        const ts = env.chart.timeScale();
        const { profile: p } = d;
        let [left, right] = [0, width];
        if (d.from != null) {
          left = ts.timeToCoordinate(d.from) ?? 0;
          right = ts.timeToCoordinate(d.to) ?? width;
          c.fillStyle = 'rgba(88, 166, 255, 0.06)';
          c.fillRect(left, 0, right - left, height);
        }
        const full = d.from != null ? Math.max(50, (right - left) * 0.4) : width * 0.22;
        p.rows.forEach((r, i) => {
          const [y1, y2] = [env.series.priceToCoordinate(r.hi), env.series.priceToCoordinate(r.lo)];
          if (y1 == null || y2 == null || !r.v) return;
          const w = (r.v / p.max) * full;
          c.fillStyle = i === p.top ? TOP : i >= p.a && i <= p.z ? IN : OUT;
          c.fillRect(d.from != null ? left : width - w, y1, w, Math.max(1, y2 - y1 - 1));
        });
      });
    },
  };
  const views = [{ zOrder: () => 'bottom', renderer: () => renderer }];
  return {
    attached(p) { env = p; },
    detached() { env = null; },
    paneViews: () => views,
    updateAllViews() {},
    refresh() { env?.requestUpdate(); },
  };
}
