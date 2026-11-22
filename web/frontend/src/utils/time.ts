/**
 * 工位端时间显示。
 *
 * EADAF 返回的是 UTC ISO 字符串（如 2026-11-01T00:10:00.000Z），不能直接显示。
 * - 当天：按「多久以前」显示，如 刚刚 / 3分钟前 / 2小时12分钟前；
 * - 不是当天：按本地时间显示，如 2026-11-01 08:10。
 */

const pad2 = (value: number): string => String(value).padStart(2, '0');

export function formatOpTime(value?: string | null): string {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;

  const now = new Date();
  const isToday =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();

  if (isToday) {
    const minutes = Math.max(0, Math.floor((now.getTime() - date.getTime()) / 60000));
    if (minutes < 1) return '刚刚';
    if (minutes < 60) return `${minutes}分钟前`;
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    return rest > 0 ? `${hours}小时${rest}分钟前` : `${hours}小时前`;
  }

  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(
    date.getHours(),
  )}:${pad2(date.getMinutes())}`;
}
