import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateEmaTrend, trendLabel } from '../public/trend-core.js';
import { trendText } from '../public/overview.js';

const H4 = 4 * 3600 * 1000;
const rowsOf = (closes) => closes.map((c, i) => [i * H4, i ? closes[i - 1] : c, c, c, c, 1]);
// 先跌后涨再跌：会依次出现 排开 → 持有 → 散开
const path = [...Array(300).keys()].map((i) => 200 - i * 0.2);
for (let i = 0; i < 80; i++) path.push(path.at(-1) * 1.01);
for (let i = 0; i < 30; i++) path.push(path.at(-1) * 0.985);
const rows = rowsOf(path);
const at = (n) => evaluateEmaTrend(rows.slice(0, n), n * H4);

test('排开给试多，之后持有，散开提示离场', () => {
  const states = [];
  for (let n = 301; n <= rows.length; n++) { const t = at(n); if (t.dir !== -1 || states.length) states.push([n, t]); }
  const entry = states.find(([, t]) => t.state === 'entry' && t.dir === 1);
  assert.equal(trendLabel(entry[1]), '试多（待观察）');
  const next = at(entry[0] + 1);
  assert.equal(next.state, 'hold');
  assert.equal(next.entry, rows[entry[0]][1]);
  const exit = states.find(([n, t]) => n > entry[0] && t.state === 'exit');
  assert.equal(trendLabel(exit[1]), '多单离场');
});
test('没收盘的 4 小时不参与，根数不够不下结论', () => {
  const n = 340;
  assert.deepEqual(evaluateEmaTrend(rows.slice(0, n + 1), (n + 1) * H4 - 1), at(n));
  assert.equal(at(150), null);
  assert.match(trendText(null, 'BTC'), /没读到/);
});
