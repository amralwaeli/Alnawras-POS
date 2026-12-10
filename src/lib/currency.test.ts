import { describe, it, expect } from 'vitest';
import { orderTotal, fmt } from './currency';

describe('orderTotal', () => {
  it('never charges for a voided (cancelled) item', () => {
    const order = { total: 0, items: [
      { price: 10, quantity: 2, status: 'served' },
      { price: 7, quantity: 1, status: 'cancelled' },
    ] };
    expect(orderTotal(order)).toBe(20);
  });
});

describe('fmt', () => {
  it('groups thousands with exactly 2 decimals', () => {
    expect(fmt(48031.5)).toBe('RM 48,031.50');
    expect(fmt(1234567.891)).toBe('RM 1,234,567.89');
    expect(fmt(0)).toBe('RM 0.00');
    expect(fmt(999.999)).toBe('RM 1,000.00');
  });
  it('puts the minus before the currency, and never shows -0', () => {
    expect(fmt(-50)).toBe('-RM 50.00');
    expect(fmt(-1234.5)).toBe('-RM 1,234.50');
    expect(fmt(-0.001)).toBe('RM 0.00');
  });
  it('rounds a half cent up like the server', () => {
    expect(fmt(8.415)).toBe('RM 8.42');
  });
});
