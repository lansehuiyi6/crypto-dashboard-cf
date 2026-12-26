/**
 * 打开页面时的补扫。只有服务器能决定要不要扫：网址是公开的，前端的限制挡不住别人。
 * 每次扫描约写 2050 行，免费档每天 10 万行：整点 24 次约 4.9 万，补扫上限 12 次约 2.5 万。
 */
const MIN = 60 * 1000;
export const STALE_MS = 30 * MIN;    // 数据超过 30 分钟才补
export const GAP_MS = 25 * MIN;      // 两次触发至少隔 25 分钟，失败也算，避免反复敲 GitHub
export const RUN_MS = 15 * MIN;      // 触发后 15 分钟还没新数据，不再显示「正在更新」
export const DAILY_MAX = 12;

const dayOf = (now) => new Date(now).toISOString().slice(0, 10); // 和 Cloudflare 额度一样按 UTC 算天

/** s: { at, ok, dataAt, extra: { day, n } } */
export function scanView(s, now = Date.now()) {
  const dataAt = s.dataAt || null;
  const running = !!(s.ok && s.at && now - s.at < RUN_MS && !(dataAt > s.at));
  return { dataAt, running, startedAt: running ? s.at : null };
}

/** 返回 '' 表示可以扫，否则是不扫的原因 */
export function refuseReason(s, now = Date.now()) {
  if (scanView(s, now).running) return 'running';
  if (s.dataAt && now - s.dataAt < STALE_MS) return 'fresh';
  if (s.at && now - s.at < GAP_MS) return 'cooldown';
  if (s.status === 'missing') return 'missing';
  if (s.extra?.day === dayOf(now) && s.extra.n >= DAILY_MAX) return 'daily-limit';
  return '';
}

export function countExtra(extra, now = Date.now()) {
  const day = dayOf(now);
  return { day, n: extra?.day === day ? extra.n + 1 : 1 };
}

/** 整点触发前看一眼：刚补扫过就跳过这一次，省写入 */
export const cronCanSkip = (s, now = Date.now()) => !!(s.ok && s.at && now - s.at < GAP_MS);
