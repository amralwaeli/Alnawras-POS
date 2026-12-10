import { describe, it, expect } from 'vitest';
import { formatAge, ticketStart } from './ticketAge';

describe('formatAge', () => {
  it('reads as minutes, hours, then days', () => {
    expect(formatAge(-3)).toBe('0m');
    expect(formatAge(45)).toBe('45m');
    expect(formatAge(59.9)).toBe('59m');
    expect(formatAge(60)).toBe('1h 00m');
    expect(formatAge(125)).toBe('2h 05m');
    expect(formatAge(1694)).toBe('1d 4h');
  });
});

describe('ticketStart', () => {
  const opened = '2026-12-08T10:00:00Z';
  it('counts from the newest item still to cook, not the order open time', () => {
    const items = [
      { status: 'ready', addedAt: '2026-12-08T13:10:00Z' },
      { status: 'pending', addedAt: '2026-12-08T13:00:00Z' },
      { status: 'preparing', addedAt: '2026-12-08T12:55:00Z' },
    ];
    expect(ticketStart(opened, items)).toBe(new Date('2026-12-08T13:00:00Z').getTime());
  });
  it('falls back to the newest item, then the order time', () => {
    expect(ticketStart(opened, [{ status: 'ready', addedAt: new Date('2026-12-08T11:00:00Z') }]))
      .toBe(new Date('2026-12-08T11:00:00Z').getTime());
    expect(ticketStart(opened, [{ status: 'pending' }])).toBe(new Date(opened).getTime());
  });
});
