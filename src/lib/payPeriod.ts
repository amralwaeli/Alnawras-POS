import { monthDateRange } from './date';

// shortcut: same pay day for every restaurant, make it a branch setting if one pays on another day
export const PAY_DAY = 7;

/**
 * Payroll month M (1-based) deducts the salary advances dated in that calendar month (1st to last day,
 * local business dates, the same range as attendance and days off) and is paid on PAY_DAY of M+1.
 */
export function payPeriodForPayroll(year: number, month: number): { from: string; to: string; payday: Date; label: string } {
  const { start, end } = monthDateRange(year, month);
  // Date rolls month 12 into January
  return { from: start, to: end, payday: new Date(year, month, PAY_DAY), label: payPeriodLabel(year, month) };
}

/** The payroll month `today` (local date) falls in. */
export function currentPayPeriod(today: Date): ReturnType<typeof payPeriodForPayroll> {
  return payPeriodForPayroll(today.getFullYear(), today.getMonth() + 1);
}

const mon = (d: Date) => d.toLocaleString('en-US', { month: 'short' });

/** "1–30 Nov, deducted on 7 Dec" for payroll month M. */
export function payPeriodLabel(year: number, month: number): string {
  const last = new Date(year, month, 0);
  return `1–${last.getDate()} ${mon(last)}, deducted on ${PAY_DAY} ${mon(new Date(year, month, PAY_DAY))}`;
}
