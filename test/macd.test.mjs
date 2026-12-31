import assert from 'node:assert/strict';
import test from 'node:test';
import { macdEvents, macdRead } from '../public/macd-core.js';

const make = (f, n) => Array.from({ length: n }, (_, i) => { const c = f(i); return { t: i, o: c, h: c * 1.001, l: c * 0.999, c }; });
const wave = make((i) => 100 + 10 * Math.sin(i / 15) + 2 * Math.sin(i / 4), 600);

test('交叉、穿零轴的方向和位置对得上', () => {
  const { events, dif, dea } = macdEvents(wave);
  const kinds = new Set(events.map((e) => e.type));
  for (const k of ['zero_up', 'zero_dn']) assert.ok(kinds.has(k), k);
  for (const e of events) {
    const over = dif[e.i] - dea[e.i];
    if (/^dead/.test(e.type)) assert.ok(over < 0);
    if (/^gold/.test(e.type)) assert.ok(over >= 0);
    if (/^dead_(high|up)|^gold_up/.test(e.type)) assert.ok(dif[e.i] > 0);
    if (e.type === 'zero_dn') assert.ok(dif[e.i] < 0 && dea[e.i] < 0);
  }
  const z = events.filter((e) => /^zero/.test(e.type)).map((e) => e.type);
  z.slice(1).forEach((x, i) => assert.notEqual(x, z[i])); // 上下交替，不重复报
});

test('顶背离：第二个高点更高、涨得更慢才算；底背离是镜像；只用已有的 K 线', () => {
  const pts = [[0, 100], [150, 100], [165, 120], [180, 114], [200, 122], [215, 112], [260, 110]];
  const path = (i) => { const k = pts.findIndex((p) => p[0] > i); if (k < 0) return pts.at(-1)[1]; const [a, b] = [pts[k - 1], pts[k]]; return a[1] + ((b[1] - a[1]) * (i - a[0])) / (b[0] - a[0]); };
  const up = make(path, 260);
  const top = macdEvents(up).events.filter((e) => e.type === 'top_div');
  assert.equal(top.length, 1);
  assert.deepEqual([top[0].from, top[0].to, top[0].i], [165, 200, 203]);
  assert.ok(macdEvents(make((i) => 200 - path(i), 260)).events.some((e) => e.type === 'bot_div'));
  // 后面的 K 线不会改动已经出现过的形态
  const all = macdEvents(wave).events.filter((e) => e.i < 400);
  assert.deepEqual(macdEvents(wave.slice(0, 400)).events, all);
});

test('当前状态：K 线不够时不给，够了给出零轴位置', () => {
  assert.equal(macdRead(wave.slice(0, 100)), null);
  const r = macdRead(make((i) => 100 * 1.002 ** i, 300));
  assert.equal(r.zone, 1);
});
