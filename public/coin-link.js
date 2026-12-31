/** 站内所有币名都用它：点了去单币页。跳到别的平台的链接只放在单币页（见 coin-live.js） */
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
export const coinName = (s) => String(s ?? '').replace(/USDT$/, '');
/** Hyperliquid 的 kPEPE 就是币安的 1000PEPE */
const keyOf = (s) => coinName(s).replace(/^k(?=[A-Z])/, '1000').toUpperCase();
export const isCoin = (s) => /^[\p{L}\p{N}]{1,24}$/u.test(keyOf(s));
export const coinHref = (s) => `#coin/${encodeURIComponent(keyOf(s))}`;

/** s 是币名或 XXXUSDT；text 是要显示的字，默认就是币名。认不出的（带冒号的指数之类）只显示文字 */
export function coinLink(s, cls = '', text = coinName(s)) {
  const c = `coin-link${cls ? ` ${cls}` : ''}`;
  return isCoin(s) ? `<a class="${c}" href="${esc(coinHref(s))}" title="看 ${esc(text)} 详情">${esc(text)}</a>` : `<span class="${cls}">${esc(text)}</span>`;
}
