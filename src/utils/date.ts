export function formatDateKey(date: Date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function addDaysToDateKey(baseDate: Date, offsetDays: number): string {
  const next = new Date(baseDate);
  next.setDate(next.getDate() + offsetDays);
  return formatDateKey(next);
}

export function createId(prefix: string): string {
  const rand =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID().slice(0, 8)
      : Math.random().toString(36).slice(2, 10);
  return `${prefix}_${Date.now().toString(36)}_${rand}`;
}

export function formatTimeOnly(ts?: number | null): string {
  if (!ts || !Number.isFinite(ts)) return '';
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

export function formatDateTime(ts?: number | null, includeYear = false): string {
  if (!ts || !Number.isFinite(ts)) return '';
  const d = new Date(ts);
  const now = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  if (includeYear || y !== now.getFullYear()) {
    return `${y}-${m}-${day} ${hh}:${mm}`;
  }
  return `${m}-${day} ${hh}:${mm}`;
}

export function formatRelativeTime(ts?: number | null): string {
  if (!ts || !Number.isFinite(ts)) return '';
  const diffMs = Date.now() - ts;
  if (diffMs < 0) return formatDateTime(ts);
  const diffMin = Math.floor(diffMs / 60000);
  if (diffMin < 1) return '刚刚';
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return `${diffHours} 小时前`;
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays === 1) return `昨天 ${formatTimeOnly(ts)}`;
  if (diffDays < 7) return `${diffDays} 天前`;
  return formatDateTime(ts);
}

export function formatDurationMinutes(seconds?: number | null): string {
  const secs = Math.max(0, Math.floor(seconds ?? 0));
  if (secs === 0) return '0 分钟';
  if (secs < 60) return '不足 1 分钟';
  const totalMins = Math.round(secs / 60);
  if (totalMins < 60) return `${totalMins} 分钟`;
  const hours = Math.floor(totalMins / 60);
  const mins = totalMins % 60;
  return mins > 0 ? `${hours} 小时 ${mins} 分钟` : `${hours} 小时`;
}
