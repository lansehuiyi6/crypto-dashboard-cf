/** 可收起的块。手机上默认收起，电脑上默认展开；点过之后按你点的来，存在本机 */
const KEY = 'cd:fold';
let saved = {};
try { saved = JSON.parse(localStorage.getItem(KEY)) || {}; } catch { /* 没存过 */ }
export const isPhone = () => typeof matchMedia === 'function' && matchMedia('(max-width: 760px)').matches;
export const isOpen = (key) => saved[key] ?? !isPhone();

export const fold = (key, head, body, cls = '') => `<details class="fold ${cls}" data-fold="${key}"${isOpen(key) ? ' open' : ''}><summary>${head}</summary>${body}</details>`;

if (typeof document !== 'undefined') {
  document.addEventListener('toggle', (e) => {
    const key = e.target.dataset?.fold;
    if (!key || e.target.open === isOpen(key)) return; // 重画时也会触发，状态没变就不管
    saved[key] = e.target.open;
    try { localStorage.setItem(KEY, JSON.stringify(saved)); } catch { /* 隐私模式 */ }
    document.dispatchEvent(new CustomEvent('cd:fold', { detail: key }));
  }, true);
}
