/**
 * Business-date helpers.
 *
 * Attendance and payroll reason about *calendar days* at the branch. The app
 * runs in a single business timezone, so the browser's LOCAL date is the
 * business date. `new Date().toISOString()` is UTC and rolls the date over
 * early for east-of-UTC zones (e.g. a 00:30 local check-in in UTC+8 lands on
 * the previous UTC day), which silently mis-attributes the day and then feeds
 * wrong present/absent counts into payroll. Use these instead.
 */

/** Local calendar-date string (YYYY-MM-DD) in the branch/browser timezone. */
export function localDateStr(d: Date = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** First and last local calendar dates of a month (1-based month). */
export function monthDateRange(year: number, month: number): { start: string; end: string } {
  const start = `${year}-${String(month).padStart(2, '0')}-01`;
  // Day 0 of the next month is the last day of this month, in local time.
  const end = localDateStr(new Date(year, month, 0));
  return { start, end };
}

// ── Display formatting: one style on every screen. Never use these for values sent to the server. ──

type DateIn = Date | string | number | null | undefined;
const EMPTY = '—';
const pad2 = (n: number) => String(n).padStart(2, '0');

export function toDate(d: DateIn): Date | null {
  if (d === null || d === undefined || d === '') return null;
  // A bare "YYYY-MM-DD" is a local calendar day; new Date() would read it as UTC midnight.
  const day = typeof d === 'string' && /^(\d{4})-(\d{2})-(\d{2})$/.exec(d);
  const out = day ? new Date(+day[1], +day[2] - 1, +day[3]) : new Date(d);
  return isNaN(out.getTime()) ? null : out;
}

const clock12 = (h: number, m: number) => `${h % 12 || 12}:${pad2(m)} ${h < 12 ? 'AM' : 'PM'}`;

/** "08/12/2026" (day/month/year), or "—". */
export function formatDate(d: DateIn): string {
  const x = toDate(d);
  return x ? `${pad2(x.getDate())}/${pad2(x.getMonth() + 1)}/${x.getFullYear()}` : EMPTY;
}

/** "4:04 PM" (no seconds), or "—". */
export function formatTime(d: DateIn): string {
  const x = toDate(d);
  return x ? clock12(x.getHours(), x.getMinutes()) : EMPTY;
}

/** "08/12/2026 4:04 PM", or "—". */
export function formatDateTime(d: DateIn): string {
  const x = toDate(d);
  return x ? `${formatDate(x)} ${formatTime(x)}` : EMPTY;
}

/** A database time of day ("23:00:00" or "23:00") as "11:00 PM"; "—" when empty or unreadable. */
export function formatClock(t: string | null | undefined): string {
  const m = /^(\d{1,2}):(\d{2})/.exec(t ?? '');
  return m && +m[1] < 24 ? clock12(+m[1], +m[2]) : EMPTY;
}

/** A shift "11:00 AM – 11:00 PM"; "—" when no shift is set (empty, or 00:00 to 00:00). */
export function formatShift(start: string | null | undefined, end: string | null | undefined): string {
  const unset = (t: string | null | undefined) => !t || /^0?0:00(:00)?$/.test(t);
  return unset(start) && unset(end) ? EMPTY : `${formatClock(start)} – ${formatClock(end)}`;
}
