/**
 * 各信号的回测结论，只用来在页面上标注，不参与任何判断。
 * 有新回测时只改这里。没列出的信号一律显示「未回测」。
 */
const RESULTS = {
  超短线: { text: '回测亏损', kind: 'loss', tip: '6 个币约 115 天、6,188 笔，扣 0.08% 来回手续费后平均每笔 -0.089%' },
  开仓资格: { text: '回测亏损', kind: 'loss', tip: '5 个币 2026-10-01 到 12-25 隔天抽样、5,899 笔，扣费后平均每笔 -0.065%' },
  '回踩 80': { text: '回测打平', kind: 'flat', tip: '12 个币 2025-06 到 2026-12、2,031 笔，胜率 78.3%，扣费后平均每笔 +0.015%，不能确定是真优势' },
  博主读盘: { text: '回测亏损', kind: 'loss', tip: '6 个币加黄金，持有 3 天：zxhy189 1,512 笔平均 -1.50%，Ronnie 1,262 笔平均 -1.42%，已扣费' },
};
const NONE = { text: '未回测', kind: 'none', tip: '这个信号还没有单独回测过' };

export const backtestOf = (name) => RESULTS[name] || NONE;

export function backtestTag(name) {
  const b = backtestOf(name);
  return `<span class="bt-tag is-${b.kind}" title="${b.tip}">${b.text}</span>`;
}

/** 静态标题上的 <span data-bt="名字"></span> 由这里填 */
export function paintBacktestTags(root = document) {
  root.querySelectorAll('[data-bt]').forEach((el) => { el.innerHTML = backtestTag(el.dataset.bt); });
}
