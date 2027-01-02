import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { payPeriodForPayroll, currentPayPeriod, payPeriodLabel } from './payPeriod';

describe('payPeriodForPayroll (calendar month, paid on the 7th of the next)', () => {
  it.each([
    [2026, 11, '2026-11-01', '2026-11-30', '2026-12-07'],
    [2026, 12, '2026-12-01', '2026-12-31', '2027-01-07'],   // year rollover
    [2027, 2, '2027-02-01', '2027-02-28', '2027-03-07'],
    [2028, 2, '2028-02-01', '2028-02-29', '2028-03-07'],    // leap year
    [2027, 1, '2027-01-01', '2027-01-31', '2027-02-07'],
  ])('%i-%i', (y, m, from, to, payday) => {
    const p = payPeriodForPayroll(y, m, 7);
    expect({ from: p.from, to: p.to }).toEqual({ from, to });
    const d = p.payday;
    expect(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`).toBe(payday);
  });
});

describe('currentPayPeriod', () => {
  it.each([
    [new Date(2026, 10, 28), '2026-11-01', '2026-11-30'],
    [new Date(2026, 10, 30, 23, 59), '2026-11-01', '2026-11-30'],
    [new Date(2026, 11, 1), '2026-12-01', '2026-12-31'],    // Dec 1 advance belongs to December
    [new Date(2026, 11, 7), '2026-12-01', '2026-12-31'],    // payday of November is still December's period
    [new Date(2026, 11, 31, 23, 59), '2026-12-01', '2026-12-31'],
    [new Date(2027, 0, 3), '2027-01-01', '2027-01-31'],
  ])('%s', (today, from, to) => {
    const p = currentPayPeriod(today, 7);
    expect({ from: p.from, to: p.to }).toEqual({ from, to });
    expect(p.payday.getDate()).toBe(7);
  });
});

describe('in Asia/Kuala_Lumpur (UTC+8)', () => {
  let tz: string | undefined;
  beforeAll(() => { tz = process.env.TZ; process.env.TZ = 'Asia/Kuala_Lumpur'; });
  afterAll(() => { if (tz === undefined) delete process.env.TZ; else process.env.TZ = tz; });

  it('00:30 local on 1 Dec (still 30 Nov in UTC) is December', () => {
    const p = currentPayPeriod(new Date('2026-11-30T16:30:00Z'), 7);
    expect({ from: p.from, to: p.to }).toEqual({ from: '2026-12-01', to: '2026-12-31' });
  });
  it('23:30 local on 30 Nov is November', () => {
    const p = currentPayPeriod(new Date('2026-11-30T15:30:00Z'), 7);
    expect({ from: p.from, to: p.to }).toEqual({ from: '2026-11-01', to: '2026-11-30' });
  });
});

describe('payPeriodLabel', () => {
  it('names the month range and the payday', () => {
    expect(payPeriodLabel(2026, 11, 7)).toBe('1–30 Nov, deducted on 7 Dec');
    expect(payPeriodLabel(2026, 12, 7)).toBe('1–31 Dec, deducted on 7 Jan');
    expect(payPeriodLabel(2027, 2, 7)).toBe('1–28 Feb, deducted on 7 Mar');
    expect(currentPayPeriod(new Date(2026, 11, 3), 7).label).toBe('1–31 Dec, deducted on 7 Jan');
  });
  it('uses the salary day the branch set; the month counted stays the same', () => {
    const dec = payPeriodForPayroll(2026, 12, 5);
    expect(dec).toMatchObject({ from: '2026-12-01', to: '2026-12-31', label: '1–31 Dec, deducted on 5 Jan' });
    expect(dec.payday).toEqual(new Date(2027, 0, 5));
    expect(payPeriodForPayroll(2027, 1, 28).payday).toEqual(new Date(2027, 1, 28));
  });
});
