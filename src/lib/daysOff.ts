import { round2 } from './money';

/** The allowance until a branch sets its own (Workforce, Settings). */
export const DAYS_OFF_PER_MONTH = 2;

/** Days off above the monthly allowance are deducted at the daily rate (salary / 30). */
export function daysOffDeduction(daysOff: number, monthlySalary: number, allowed: number): { extraDays: number; deduction: number } {
  const extraDays = Math.max(0, daysOff - allowed);
  return { extraDays, deduction: round2((extraDays * monthlySalary) / 30) };
}
