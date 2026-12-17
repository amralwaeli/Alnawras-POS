import { useMemo, useState } from 'react';
import { formatDate, localDateStr } from '../../../lib/date';

export type Period = 'today' | 'yesterday' | 'week' | 'month' | 'lastMonth' | 'custom';
export type Range = { from: Date; to: Date };

/** [from, to) in local time for a period button; custom dates are inclusive days. */
export function periodRange(period: Period, customFrom: string, customTo: string, now = new Date()): Range {
  const day = (add: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + add);
  const month = (add: number) => new Date(now.getFullYear(), now.getMonth() + add, 1);
  if (period === 'today') return { from: day(0), to: day(1) };
  if (period === 'yesterday') return { from: day(-1), to: day(0) };
  if (period === 'week') return { from: day(-6), to: day(1) };
  if (period === 'month') return { from: month(0), to: month(1) };
  if (period === 'lastMonth') return { from: month(-1), to: month(0) };
  return {
    from: customFrom ? new Date(customFrom + 'T00:00:00') : month(0),
    to: customTo ? new Date(customTo + 'T23:59:59.999') : day(1),
  };
}

/** The same calendar time one month earlier (31st falls back to that month's last day). */
function monthBack(d: Date): Date {
  const x = new Date(d);
  x.setDate(1); x.setMonth(x.getMonth() - 1);
  x.setDate(Math.min(d.getDate(), new Date(x.getFullYear(), x.getMonth() + 1, 0).getDate()));
  return x;
}

/** The period before this one, to compare with. A period still running is compared up to the same
 *  time (partial): today so far with yesterday so far, this month so far with the same days of last month. */
export function previousRange(period: Period, { from, to }: Range, now = new Date()): (Range & { partial: boolean }) | null {
  const partial = to > now;
  const end = partial ? now : to;
  if (end <= from) return null;
  if (period === 'month' || period === 'lastMonth') return { from: monthBack(from), to: monthBack(end), partial };
  const dayNo = (d: Date) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 864e5;
  const days = dayNo(new Date(end.getTime() - 1)) - dayNo(from) + 1;
  const back = (d: Date) => { const x = new Date(d); x.setDate(x.getDate() - days); return x; };
  return { from: back(from), to: back(end), partial };
}

/** The line above the cards: which days they are compared with, or that there was nothing to compare with. */
export function comparisonText(prev: Range & { partial: boolean }, hadSales: boolean, withExpenses: boolean): string {
  const days = rangeText(prev), sameTime = prev.partial ? ', up to the same time of day' : '';
  if (!hadSales) return `No sales ${days.includes(' – ') ? `between ${days.replace(' – ', ' and ')}` : `on ${days}`} to compare with${sameTime}.`;
  return `Up and down compared with ${days}${sameTime}.${withExpenses && prev.partial ? ' Expenses have no time of day, so they are compared once the period is over.' : ''}`;
}

/** Change from `before` to `now` in whole percent; null when there is nothing to compare with. */
export const pctChange = (now: number, before: number): number | null =>
  before > 0 ? Math.round(((now - before) / before) * 100) : null;

/** The days a range covers: "17/12/2026" or "11/12/2026 – 17/12/2026". */
export function rangeText({ from, to }: Range): string {
  const a = formatDate(from), b = formatDate(new Date(to.getTime() - 1));
  return a === b ? a : `${a} – ${b}`;
}

/** Why this range can't be reported on, or ''. The server's reports stop at 400 days; a year still being typed ("2" = year 0002) lands here too. */
export function rangeProblem({ from, to }: Range): string {
  if (from >= to) return 'The From date is after the To date. Change one of them to see the report.';
  return to.getTime() - from.getTime() <= 400 * 864e5 ? '' : 'Choose dates about a year apart or less (400 days at most).';
}

/** Full months older than 6 months can be archived (0039): their totals stay, their bills and details don't. */
export function archiveNote({ from }: Range, now = new Date()): string {
  const cut = new Date(now.getFullYear(), now.getMonth() - 6, 1);
  return from < cut ? `Bills from before ${formatDate(cut)} may be archived; archived bills are not included here` : '';
}

export function usePeriod(initial: Period = 'today') {
  const [period, setPeriod] = useState<Period>(initial);
  const [customFrom, setCustomFrom] = useState('');
  const [customTo, setCustomTo] = useState('');
  const today = localDateStr();   // a page left open past midnight moves on to the new day
  const range = useMemo(() => periodRange(period, customFrom, customTo), [period, customFrom, customTo, today]);
  const problem = rangeProblem(range);
  return { period, setPeriod, customFrom, setCustomFrom, customTo, setCustomTo, range, problem, invalid: !!problem };
}

const LABEL: Record<Period, string> = {
  today: 'Today', yesterday: 'Yesterday', week: 'Last 7 Days', month: 'This Month', lastMonth: 'Last Month', custom: 'Custom',
};

/** Period buttons (+ date inputs for Custom), shared by Reports and Accounting. */
export function PeriodPicker({ p }: { p: ReturnType<typeof usePeriod> }) {
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2" role="group" aria-label="Period">
        {(Object.keys(LABEL) as Period[]).map(k => (
          <button
            key={k}
            onClick={() => p.setPeriod(k)}
            aria-pressed={p.period === k}
            className={`min-h-11 px-3.5 py-2 rounded-xl text-xs font-semibold transition-colors ${
              p.period === k ? 'bg-gray-900 text-white' : 'bg-white border border-gray-200 text-gray-600 hover:bg-gray-50'
            }`}
          >
            {LABEL[k]}
          </button>
        ))}
      </div>
      {p.period === 'custom' && (
        <div className="flex flex-wrap items-center gap-2">
          <input type="date" aria-label="From date" value={p.customFrom} onChange={e => p.setCustomFrom(e.target.value)}
            className="min-h-11 min-w-0 flex-1 sm:flex-none border border-input rounded-lg px-3 py-2 text-sm" />
          <span className="text-gray-500 text-sm">to</span>
          <input type="date" aria-label="To date" value={p.customTo} onChange={e => p.setCustomTo(e.target.value)}
            className="min-h-11 min-w-0 flex-1 sm:flex-none border border-input rounded-lg px-3 py-2 text-sm" />
        </div>
      )}
      {p.invalid
        ? <p className="text-sm text-red-600" role="alert">{p.problem}</p>
        : <p className="text-sm text-gray-600">Dates: <b className="font-semibold text-gray-900">{rangeText(p.range)}</b></p>}
    </div>
  );
}
