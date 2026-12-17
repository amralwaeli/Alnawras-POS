import { describe, it, expect } from 'vitest';
import { localDateStr } from '../../../lib/date';
import { periodRange, previousRange, comparisonText, rangeProblem, archiveNote, pctChange, rangeText, type Period } from './period';

const now = new Date(2026, 11, 17, 15, 30);   // 17 Dec 2026, 3:30 PM
const range = (p: Period, a = '', b = '') => periodRange(p, a, b, now);
const days = (r: { from: Date; to: Date } | null) => r && [localDateStr(r.from), localDateStr(new Date(r.to.getTime() - 1))];

describe('report periods', () => {
  it('cover the right days, and Last 7 Days is 7 days including today', () => {
    expect(days(range('today'))).toEqual(['2026-12-17', '2026-12-17']);
    expect(days(range('yesterday'))).toEqual(['2026-12-16', '2026-12-16']);
    expect(days(range('week'))).toEqual(['2026-12-11', '2026-12-17']);
    expect(days(range('month'))).toEqual(['2026-12-01', '2026-12-31']);
    expect(days(range('lastMonth'))).toEqual(['2026-11-01', '2026-11-30']);
    expect(days(range('custom', '2026-12-03', '2026-12-05'))).toEqual(['2026-12-03', '2026-12-05']);
    expect(days(range('custom', '2026-12-03'))).toEqual(['2026-12-03', '2026-12-17']);
  });
  it('last month in January is December', () => {
    expect(days(periodRange('lastMonth', '', '', new Date(2027, 0, 5)))).toEqual(['2026-12-01', '2026-12-31']);
  });
  it('a range over 400 days is refused, such as a year still being typed', () => {
    expect(rangeProblem(range('custom', '0002-12-01'))).toMatch(/400 days/);
    expect(rangeProblem(range('custom', '2026-12-01', '9999-12-01'))).toMatch(/400 days/);
    expect(rangeProblem(range('custom', '2026-12-05', '2026-12-03'))).toMatch(/after the To date/);
    expect(rangeProblem(range('custom', '2025-12-18', '2026-12-17'))).toBe('');
    for (const p of ['today', 'yesterday', 'week', 'month', 'lastMonth'] as const) expect(rangeProblem(range(p))).toBe('');
  });
  it('mentions the archive only for months that can be archived', () => {
    expect(archiveNote(range('custom', '2026-05-31'), now)).toMatch(/before 01\/06\/2026/);
    expect(archiveNote(range('custom', '2026-06-01'), now)).toBe('');
  });
  it('shows the dates covered', () => {
    expect(rangeText(range('today'))).toBe('17/12/2026');
    expect(rangeText(range('week'))).toBe('11/12/2026 – 17/12/2026');
  });
});

describe('the period compared with', () => {
  const prev = (p: Period, a = '', b = '') => previousRange(p, range(p, a, b), now);
  it('a finished period: the same length just before', () => {
    expect(days(prev('yesterday'))).toEqual(['2026-12-15', '2026-12-15']);
    expect(days(prev('lastMonth'))).toEqual(['2026-10-01', '2026-10-31']);
    expect(days(prev('custom', '2026-12-03', '2026-12-05'))).toEqual(['2026-11-30', '2026-12-02']);
    expect(prev('yesterday')!.partial).toBe(false);
  });
  it('a running period: only up to the same time', () => {
    expect(prev('today')).toEqual({ from: new Date(2026, 11, 16), to: new Date(2026, 11, 16, 15, 30), partial: true });
    expect(prev('week')).toEqual({ from: new Date(2026, 11, 4), to: new Date(2026, 11, 10, 15, 30), partial: true });
    expect(prev('month')).toEqual({ from: new Date(2026, 10, 1), to: new Date(2026, 10, 17, 15, 30), partial: true });
  });
  it('the 31st falls back to the end of a shorter month', () => {
    const d = new Date(2026, 11, 31, 10);
    expect(previousRange('month', periodRange('month', '', '', d), d)!.to).toEqual(new Date(2026, 10, 30, 10));
  });
  it('is named by its dates', () => {
    expect(comparisonText(prev('yesterday')!, true, true)).toBe('Up and down compared with 15/12/2026.');
    expect(comparisonText(prev('today')!, true, false)).toBe('Up and down compared with 16/12/2026, up to the same time of day.');
    expect(comparisonText(prev('today')!, true, true)).toContain('Expenses have no time of day');
  });
  it('without bills, the line says there is nothing to compare with', () => {
    expect(comparisonText(prev('lastMonth')!, false, true)).toBe('No sales between 01/10/2026 and 31/10/2026 to compare with.');
    expect(comparisonText(prev('yesterday')!, false, true)).toBe('No sales on 15/12/2026 to compare with.');
    expect(comparisonText(prev('month')!, false, true)).toBe('No sales between 01/11/2026 and 17/11/2026 to compare with, up to the same time of day.');
  });
  it('nothing for a period that has not started', () => {
    expect(prev('custom', '2027-01-01', '2027-01-05')).toBeNull();
  });
});

describe('pctChange', () => {
  it('gives whole percent up or down, and null when there was nothing before', () => {
    expect(pctChange(150, 100)).toBe(50);
    expect(pctChange(75, 100)).toBe(-25);
    expect(pctChange(10, 0)).toBeNull();
    expect(pctChange(10, -5)).toBeNull();
  });
});
