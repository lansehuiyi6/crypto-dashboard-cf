/** 触发 scan.yml。失败就抛出，让 Cloudflare 的 Cron 记录显示失败 */
export async function dispatchScan(env) {
  const token = (env.GITHUB_DISPATCH_TOKEN || '').trim();
  if (!token || !env.GITHUB_REPO) throw new Error('缺少 GITHUB_DISPATCH_TOKEN 或 GITHUB_REPO，无法触发扫描');
  const res = await fetch(`https://api.github.com/repos/${env.GITHUB_REPO}/actions/workflows/scan.yml/dispatches`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'Content-Type': 'application/json',
      'User-Agent': 'crypto-dashboard-cron',
    },
    body: JSON.stringify({ ref: 'main' }),
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) throw new Error(`触发扫描失败：GitHub ${res.status}`);
}
