import { monthDateRange } from './date';

/** The salary day until a branch sets its own (Workforce, Settings). */
export const PAY_DAY = 7;

/**
 * Payroll month M (1-based) deducts the salary advances dated in that calendar month (1st to last day,
 * local business dates, the same range as attendance and days off) and is paid on day `payDay` (1-28) of M+1.
 */
export function payPeriodForPayroll(year: number, month: number, payDay: number): { from: string; to: string; payday: Date; label: string } {
  const { start, end } = monthDateRange(year, month);
  // Date rolls month 12 into January
  return { from: start, to: end, payday: new Date(year, month, payDay), label: payPeriodLabel(year, month, payDay) };
}

/** The payroll month `today` (local date) falls in. */
export function currentPayPeriod(today: Date, payDay: number): ReturnType<typeof payPeriodForPayroll> {
  return payPeriodForPayroll(today.getFullYear(), today.getMonth() + 1, payDay);
}

const mon = (d: Date) => d.toLocaleString('en-US', { month: 'short' });

/** "1–30 Nov, deducted on 7 Dec" for payroll month M. */
export function payPeriodLabel(year: number, month: number, payDay: number): string {
  const last = new Date(year, month, 0);
  return `1–${last.getDate()} ${mon(last)}, deducted on ${payDay} ${mon(new Date(year, month, payDay))}`;
}
