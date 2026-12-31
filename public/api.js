/**
 * 读本站接口。偶尔会遇到连接卡住、一直收不完整，浏览器不会自己放弃，页面就停在「正在读取」。
 * 所以限时：第一次 8 秒，不行再试一次，给 15 秒。只用于读取，重试没有副作用。
 */
export async function readApi(url, { waits = [8000, 15000], get = fetch, ...opts } = {}) {
  let err;
  for (const ms of waits) {
    try {
      const res = await get(url, { ...opts, signal: AbortSignal.timeout(ms) });
      if (!res.ok) {
        err = new Error(`HTTP ${res.status}`);
        if (res.status < 500) break;
        continue;
      }
      return await res.json(); // 收内容也算在限时里
    } catch (e) {
      err = e.name === 'TimeoutError' || e.name === 'AbortError' ? new Error('读取超时') : e;
    }
  }
  throw err;
}
