/** 打开页面时补扫一次。要不要扫由服务器定；更新期间照常显示上一次的数据，扫完自动换上新的 */
const POLL_MS = 45 * 1000;
let started = false;

const ask = (path, method) => fetch(path, { method, signal: AbortSignal.timeout(15000) }).then((r) => r.json());

/** 顶部「扫描数据」那一句 */
export function scanText(scan, ageText) {
  if (scan && scan.running) return `正在更新，约 6 分钟${ageText ? `；先显示 ${ageText} 的数据` : ''}`;
  return ageText ? `扫描数据 ${ageText}` : '';
}

export async function refreshOnOpen({ onState, onFresh }) {
  if (started) return;
  started = true;
  let scan;
  try {
    scan = await ask('/api/scan-refresh', 'POST');
  } catch { return; /* 没连上就维持原样，整点还会扫 */ }
  onState(scan);
  const before = scan.dataAt || 0;
  while (scan.running) {
    await new Promise((r) => setTimeout(r, POLL_MS));
    try { scan = await ask('/api/scan-status', 'GET'); } catch { continue; }
    onState(scan);
    if (scan.dataAt > before) { onFresh(); return; }
  }
}
