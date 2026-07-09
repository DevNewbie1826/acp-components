/**
 * Format a message `timestamp` (epoch milliseconds) as a stable,
 * locale-aware time string.
 *
 * Unlike the relative `time.*` keys, the result never ticks minute-by-minute:
 * it renders a fixed clock time for today's messages and adds a short date
 * once the message is no longer on the current calendar day. The locale tag
 * (e.g. `en-US`, `ko-KR`, `zh-CN`) drives `Intl.DateTimeFormat` so the output
 * is correct for each supported locale without per-locale templates.
 *
 * Falls back to `en-US` if `Intl` rejects the requested locale tag.
 */
export function formatMessageTimestamp(
  timestamp: number,
  locale: string | undefined,
): string {
  if (!timestamp || !Number.isFinite(timestamp)) return '';
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return '';

  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();

  const options: Intl.DateTimeFormatOptions = sameDay
    ? { hour: '2-digit', minute: '2-digit' }
    : { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' };

  try {
    return new Intl.DateTimeFormat(locale || 'en-US', options).format(date);
  } catch {
    return new Intl.DateTimeFormat('en-US', options).format(date);
  }
}
