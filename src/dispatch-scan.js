/** GitHub 每次响应都带 token 到期时间，如 "2027-03-27 03:00:00 UTC" 或 "... -0500"；永不过期的没有这一项 */
export function parseExpiry(text) {
  const m = /^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d) (UTC|[+-]\d{4})$/.exec(String(text || '').trim());
  if (!m) return null;
  const zone = m[3] === 'UTC' ? 'Z' : `${m[3].slice(0, 3)}:${m[3].slice(3)}`;
  const t = Date.parse(`${m[1]}T${m[2]}${zone}`);
  return Number.isFinite(t) ? t : null;
}

function fail(message, status) {
  const err = new Error(message);
  err.status = status;
  return err;
}

/** 触发 scan.yml，返回 token 到期时间。失败就抛出，让 Cloudflare 的 Cron 记录显示失败 */
export async function dispatchScan(env) {
  const token = (env.GITHUB_DISPATCH_TOKEN || '').trim();
  if (!token || !env.GITHUB_REPO) throw fail('缺少 GITHUB_DISPATCH_TOKEN 或 GITHUB_REPO，无法触发扫描', 'missing');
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
  if (!res.ok) throw fail(`触发扫描失败：GitHub ${res.status}`, res.status);
  return { expiresAt: parseExpiry(res.headers.get('github-authentication-token-expiration')) };
}

/** 触发并记下结果，页面据此提醒换 token。save 失败不影响扫描 */
export async function dispatchAndRecord(env, save) {
  const keep = (row) => save({ at: Date.now(), ...row }).catch((e) => console.warn('[scan-status] save failed', e.message));
  try {
    const { expiresAt } = await dispatchScan(env);
    await keep({ ok: true, status: 204, expiresAt });
  } catch (e) {
    await keep({ ok: false, status: e.status || 'network' });
    throw e;
  }
}
