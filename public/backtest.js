/**
 * 各信号的回测结论，只用来在页面上标注，不参与任何判断。
 * 有新回测时只改这里。没列出的信号一律显示「未回测」。
 */
const RESULTS = {
  超短线: { text: '回测亏损', kind: 'loss', win: 47.1, avg: -0.089, n: 6188, tip: '6 个币约 115 天、6,188 笔，扣 0.08% 来回手续费后平均每笔 -0.089%' },
  开仓资格: { text: '回测亏损', kind: 'loss', win: 41.6, avg: -0.065, n: 5899, tip: '5 个币 2026-10-01 到 12-25 隔天抽样、5,899 笔，扣费后平均每笔 -0.065%' },
  '回踩 80': { text: '回测打平', kind: 'flat', win: 78.3, avg: 0.015, n: 2031, note: '胜率要过 77.7% 才不亏', tip: '12 个币 2025-06 到 2026-12、2,031 笔，胜率 78.3%，扣费后平均每笔 +0.015%，不能确定是真优势' },
  博主读盘: { text: '回测亏损', kind: 'loss', tip: '6 个币加黄金，持有 3 天：zxhy189 1,512 笔平均 -1.50%，Ronnie 1,262 笔平均 -1.42%，已扣费' },
  'zxhy189 模拟': { text: '回测亏损', kind: 'loss', win: 44.2, avg: -1.50, n: 1512, note: '持有 3 天', tip: '' },
  'Ronnie 模拟': { text: '回测亏损', kind: 'loss', win: 44.5, avg: -1.42, n: 1262, note: '持有 3 天', tip: '' },
  支阻互换: { text: '待观察', kind: 'none', win: 60.8, avg: 0.46, n: 120, note: '持有 5 天，2021 年及以前是亏的', tip: '' },
  '4h EMA 趋势': { text: '待观察', kind: 'none', win: 31, avg: 1.11, n: 3524, note: '要拿到排列散开；2024 年以来平均 +0.43%，还不能排除运气', tip: '6 个币，2017 年至今，已扣手续费和估算的资金费。去掉最好的 1% 后只剩 +0.12%。黄金没有回测' },
  '15m EMA 趋势': { text: '回测亏损', kind: 'loss', win: 26.3, avg: -0.072, n: 23303, note: '要拿到排列散开；只做和 4h 同向的也没有改善', tip: '12 个币，2025-06 到 2026-12，已扣手续费和估算的资金费。黄金没有回测' },
  'AI 信号模拟': { text: '待观察', kind: 'none', win: 44.3, avg: 0.26, n: 429, note: '持有 4 小时，误差范围包含亏损；拿 24 小时平均 -0.67%', tip: '检验期 2026-12-07 到 12-26，137 个合约，扣 0.08% 手续费' },
  自有引擎: { text: '不能判断涨跌', kind: 'none', tip: '137 个合约约 37 天的近似检验：62–74 分的币 3 天后上涨的占 41.8%，35–44 分的占 50.6%，分高没有涨得更好。成交量和市值两项按中性值算，75 分以上没有样本' },
  '1h 反转': { text: '待观察', kind: 'none', win: 49.4, avg: 0.57, n: 2472, note: '3 倍 ATR 止损、最多拿 24 小时；出场是试过几种后挑的，实际多半会差一些', tip: '12 个币 2025-06 以来 730 笔平均 +0.50%（误差 -0.13% 到 +1.14%），另外 125 个合约近 2 个月 1,742 笔平均 +0.60%（-0.11% 到 +1.34%），已扣 0.08% 手续费，没扣资金费' },
  'EMA 反转': { text: '回测打平', kind: 'flat', win: 33.3, avg: -0.041, n: 1386, note: '止盈是止损的 2 倍，胜率约三成多是正常的；误差范围有赚有亏', tip: '137 个合约，2026-10-23 到 12-26，已扣 0.08% 手续费。另 12 个币 2025-06 以来 969 笔平均 -0.018%' },
  异动试多: { text: '待观察', kind: 'none', win: 37.0, avg: 3.47, n: 154, note: '靠少数大涨撑着，去掉最好的 5 笔只剩 +0.09%', tip: '137 个合约，2026-10-24 到 12-26，3 倍 1 小时波动止损、最多拿 12 小时，已扣 0.08% 手续费，没扣资金费。误差范围 +0.16% 到 +7.43%' },
  异动试空: { text: '待观察', kind: 'none', win: 49.2, avg: 2.25, n: 65, note: '只有 65 笔，去掉最好的 5 笔变成 -0.14%', tip: '137 个合约，2026-10-24 到 12-26，3 倍 1 小时波动止损、最多拿 12 小时，已扣 0.08% 手续费，没扣资金费。误差范围 +0.24% 到 +4.56%' },
  技术评级: { text: '不能判断涨跌', kind: 'none', tip: '45 个币近 2 年：4 小时「强烈看多」之后 24 小时上涨的占 46.3%，平时 47.0%。1～15 分钟的更反着来，但差距不够付手续费' },
  资金费率: { text: '不能判断涨跌', kind: 'none', tip: '44 个币近 2 年：常见费率范围内，之后 24 小时上涨的占 46%～49%，平时 47.0%。大户持仓只有近 30 天数据，误差很大' },
  清算密集区: { text: '不能判断涨跌', kind: 'none', tip: '16 个币 120 天：24 小时内碰到最密的点的占 35.1%，碰到反方向同样距离的点也是 35.1%；哪边清算多也看不出涨跌' },
  关键价位: { text: '只作参考', kind: 'none', tip: '12 个币 4 小时 K 线检验：碰到斐波那契位后先反弹的占 47.4%，随便取的比例位占 48.0%，没有区别' },
  突破回踩: { text: '待观察', kind: 'none', win: 52.9, avg: 1.94, n: 242, note: '持有 5 天，2025 年 10 月以来是亏的', tip: '' },
};
const NONE = { text: '未回测', kind: 'none', tip: '这个信号还没有单独回测过' };

export const backtestOf = (name) => RESULTS[name] || NONE;

export function backtestTag(name) {
  const b = backtestOf(name);
  return `<span class="bt-tag is-${b.kind}" title="${b.tip}">${b.text}</span>`;
}

/** 详情里的一行：胜率一定和平均盈亏放在一起，单看胜率会误导 */
export function backtestLine(name) {
  const b = backtestOf(name);
  if (!Number.isFinite(b.win)) return '还没有回测，胜率未知';
  const avg = `${b.avg > 0 ? '+' : ''}${b.avg.toFixed(Math.abs(b.avg) < 0.1 ? 3 : 2)}%`;
  return `历史胜率 ${b.win.toFixed(1)}% · 扣费后平均每笔 ${avg} · ${b.n.toLocaleString('en-US')} 笔${b.note ? ` · ${b.note}` : ''}`;
}

/** 静态标题上的 <span data-bt="名字"></span> 由这里填 */
export function paintBacktestTags(root = document) {
  root.querySelectorAll('[data-bt]').forEach((el) => { el.innerHTML = backtestTag(el.dataset.bt); });
  root.querySelectorAll('[data-bt-line]').forEach((el) => { el.textContent = backtestLine(el.dataset.btLine); });
}
