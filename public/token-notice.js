/** 每小时扫描用的 GitHub token：快到期或已失效时，在页面顶部提醒 */
const DAY = 24 * 3600 * 1000;
const WARN_DAYS = 14;
const HOW = '到 GitHub 的 Fine-grained tokens 里点开它，选 Regenerate token，再在项目目录运行 npx wrangler secret put GITHUB_DISPATCH_TOKEN 粘贴新的。换好后最多一小时，提醒自动消失。';

/** 返回要显示的文字；不用提醒时返回空 */
export function tokenNotice(s, now = Date.now()) {
  if (!s || !s.at) return '';
  const left = Number.isFinite(s.expiresAt) ? s.expiresAt - now : null;
  if (s.status === 'missing') return '还没设置扫描 token，数据现在约每 6 小时才更新一次。在项目目录运行 npx wrangler secret put GITHUB_DISPATCH_TOKEN。';
  if (left != null && left <= 0) return `扫描 token 已到期，数据现在约每 6 小时才更新一次。${HOW}`;
  if (!s.ok && [401, 403, 404].includes(s.status)) return `扫描 token 失效或权限不对（GitHub ${s.status}），数据现在约每 6 小时才更新一次。${HOW}`;
  if (left != null && left <= WARN_DAYS * DAY) {
    const date = new Date(s.expiresAt).toLocaleDateString('zh-CN', { timeZone: 'Asia/Shanghai', year: 'numeric', month: 'long', day: 'numeric' });
    const days = Math.floor(left / DAY);
    return `扫描 token ${days ? `还有 ${days} 天` : '不到 1 天就'}到期（${date}）。${HOW}`;
  }
  return '';
}

export async function loadTokenNotice() {
  const box = document.getElementById('tokenNotice');
  if (!box) return;
  try {
    const res = await fetch('/api/scan-status', { signal: AbortSignal.timeout(8000) });
    if (!res.ok) return;
    const text = tokenNotice(await res.json());
    box.textContent = text;
    box.hidden = !text;
  } catch { /* 读不到就不提醒，数据时间那里仍会显示过旧 */ }
}
