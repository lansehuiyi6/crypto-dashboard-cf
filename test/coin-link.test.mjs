import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { coinHref, coinLink, isCoin } from '../public/coin-link.js';

test('币名统一去单币页，合约名和 Hyperliquid 写法都认', () => {
  assert.equal(coinHref('BTCUSDT'), '#coin/BTC');
  assert.equal(coinHref('kPEPE'), '#coin/1000PEPE');
  assert.equal(coinHref('KAITO'), '#coin/KAITO');
  assert.equal(coinHref('币安人生USDT'), `#coin/${encodeURIComponent('币安人生')}`);
  assert.match(coinLink('ETHUSDT', 'x'), /class="coin-link x" href="#coin\/ETH"[^>]*>ETH</);
});
test('认不出的只显示文字，内容会转义', () => {
  assert.equal(isCoin('xyz:GOLD'), false);
  assert.ok(!coinLink('xyz:GOLD').includes('<a'));
  assert.ok(!coinLink('"><img src=x>').includes('<img'));
});
test('只有单币页可以跳到别的平台；钱包地址不是币，除外', () => {
  const allow = new Set(['coin-live.js']);
  for (const f of fs.readdirSync('public').filter((x) => /\.(js|html)$/.test(x) && !allow.has(x))) {
    const bad = fs.readFileSync(`public/${f}`, 'utf8').split('\n').filter((l) => l.includes('target="_blank"') && !l.includes('hl-addr'));
    assert.deepEqual(bad, [], f);
  }
});
test('脚本启动时要绑定的元素，页面里都在，id 也不重复', () => {
  const html = fs.readFileSync('public/index.html', 'utf8');
  const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(new Set(ids).size, ids.length);
  const need = [...fs.readFileSync('public/app.js', 'utf8').matchAll(/^document\.getElementById\('([^']+)'\)/gm)].map((m) => m[1]);
  assert.ok(need.length > 3);
  assert.deepEqual(need.filter((id) => !ids.includes(id)), []);
});
