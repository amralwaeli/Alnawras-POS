import { describe, it, expect, vi } from 'vitest';
vi.mock('../../lib/supabase', () => ({ supabase: {} }));
import { takenByNames, cashierNames, fillDiscountCashiers } from './ReportsController';

describe('cashierNames', () => {
  it('joins distinct payment cashiers, null when none', () => {
    expect(cashierNames([{ cashier_name: 'sara' }, { cashier_name: 'omar' }, { cashier_name: 'sara' }])).toBe('sara, omar');
    expect(cashierNames([{ cashier_name: null }])).toBeNull();
    expect(cashierNames(undefined)).toBeNull();
  });
});

describe('takenByNames', () => {
  it('lists distinct live adders, skipping cancelled items', () => {
    expect(takenByNames([
      { added_by_name: 'wadeea', status: 'served' }, { added_by_name: 'waqar', status: 'ready' },
      { added_by_name: 'wadeea', status: 'served' }, { added_by_name: 'ali', status: 'cancelled' },
    ])).toBe('wadeea, waqar');
  });
  it('falls back to Guest / QR when nobody is named', () => {
    expect(takenByNames([])).toBe('Guest / QR');
    expect(takenByNames(null)).toBe('Guest / QR');
    expect(takenByNames([{ added_by_name: ' ', status: 'served' }])).toBe('Guest / QR');
  });
});

describe('fillDiscountCashiers', () => {
  it('names the payment cashiers of the same bill, matched on bill number and paid-at time', () => {
    const list = [
      { bill: '0007', at: '2026-12-10T10:00:00.123456+00:00', cashier: null, discount: 5 },
      { bill: '0007', at: '2026-12-09T09:00:00+00:00', cashier: null, discount: 2 },  // same number, another day
      { bill: '0008', at: '2026-12-10T11:00:00+00:00', cashier: null, discount: 1 },  // no payment rows found
    ];
    const orders = [
      { bill_number: '0007', completed_at: '2026-12-10T10:00:00.123456+00:00', order_payments: [{ cashier_name: 'sara' }, { cashier_name: 'omar' }] },
      { bill_number: '0007', completed_at: '2026-12-09T09:00:00+00:00', order_payments: [{ cashier_name: 'ali' }] },
    ];
    expect(fillDiscountCashiers(list, orders).map(r => r.cashier)).toEqual(['sara, omar', 'ali', null]);
  });
  it('keeps the list as is when the lookup failed', () => {
    expect(fillDiscountCashiers([{ bill: '1', at: '2026-12-10T10:00:00Z', cashier: null }], null)[0].cashier).toBeNull();
  });
});
