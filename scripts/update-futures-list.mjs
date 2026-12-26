/** 更新 src/futures-snapshot.js。要在能访问币安合约接口的电脑上跑 */
import { readFileSync, writeFileSync } from 'node:fs';

const file = new URL('../src/futures-snapshot.js', import.meta.url);
const res = await fetch('https://fapi.binance.com/fapi/v1/exchangeInfo');
if (!res.ok) throw new Error(`币安返回 ${res.status}`);
const { symbols } = await res.json();
const bases = [...new Set(symbols.filter((s) => s.status === 'TRADING' && s.quoteAsset === 'USDT'
  && s.contractType === 'PERPETUAL' && s.underlyingType === 'COIN'
  && !(s.underlyingSubType || []).includes('TradFi')).map((s) => s.baseAsset.toUpperCase()))].sort();
if (bases.length < 100) throw new Error('名单太短，不更新');
const date = new Date().toISOString().slice(0, 10);
writeFileSync(file, readFileSync(file, 'utf8')
  .replace(/SNAPSHOT_DATE = .*;/, `SNAPSHOT_DATE = '${date}';`)
  .replace(/SNAPSHOT_BASES = .*;/, () => `SNAPSHOT_BASES = ${JSON.stringify(bases.join(' '))}.split(' ');`));
console.log(`${bases.length} 个合约，${date}`);
