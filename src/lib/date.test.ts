import { describe, it, expect } from 'vitest';
import { localDateStr, monthDateRange } from './date';

describe('localDateStr', () => {
  it('formats the local calendar date, zero-padded', () => {
    // Construct with local Y/M/D so the assertion is timezone-independent.
    expect(localDateStr(new Date(2024, 0, 5))).toBe('2024-01-05');   // 5 Jan
    expect(localDateStr(new Date(2024, 11, 31))).toBe('2024-12-31'); // 31 Dec
  });

  it('uses the LOCAL day even just after local midnight (the bug UTC caused)', () => {
    // 00:30 local on 2 July — must be 2 July, not 1 July (which toISOString
    // would give for any east-of-UTC zone).
    expect(localDateStr(new Date(2024, 6, 2, 0, 30))).toBe('2024-07-02');
  });
});

describe('monthDateRange', () => {
  it('spans the first to the last local day of the month', () => {
    expect(monthDateRange(2024, 2)).toEqual({ start: '2024-02-01', end: '2024-02-29' }); // leap
    expect(monthDateRange(2023, 2)).toEqual({ start: '2023-02-01', end: '2023-02-28' });
    expect(monthDateRange(2024, 12)).toEqual({ start: '2024-12-01', end: '2024-12-31' });
    expect(monthDateRange(2024, 4)).toEqual({ start: '2024-04-01', end: '2024-04-30' });
  });
});

import { formatDate, formatTime, formatDateTime, formatClock, formatShift } from './date';

describe('display formatting', () => {
  const d = new Date(2026, 11, 8, 16, 4, 59);
  it('formats dates day/month/year and times without seconds', () => {
    expect(formatDate(d)).toBe('08/12/2026');
    expect(formatTime(d)).toBe('4:04 PM');
    expect(formatTime(new Date(2026, 0, 1, 0, 5))).toBe('12:05 AM');
    expect(formatTime(new Date(2026, 0, 1, 12, 0))).toBe('12:00 PM');
    expect(formatDateTime(d)).toBe('08/12/2026 4:04 PM');
  });
  it('reads a bare YYYY-MM-DD as that local day, and shows a dash for nothing', () => {
    expect(formatDate('2026-12-08')).toBe('08/12/2026');
    expect(formatDate(null)).toBe('—');
    expect(formatTime('not a date')).toBe('—');
    expect(formatDateTime(undefined)).toBe('—');
  });
  it('formats database clock times and shifts', () => {
    expect(formatClock('11:00:00')).toBe('11:00 AM');
    expect(formatClock('23:30')).toBe('11:30 PM');
    expect(formatClock('00:00:00')).toBe('12:00 AM');
    expect(formatClock('')).toBe('—');
    expect(formatClock(null)).toBe('—');
    expect(formatShift('11:00:00', '23:00:00')).toBe('11:00 AM – 11:00 PM');
    expect(formatShift('00:00:00', '00:00:00')).toBe('—');
    expect(formatShift('', null)).toBe('—');
    expect(formatShift('00:00:00', '06:00:00')).toBe('12:00 AM – 6:00 AM');
  });
});
