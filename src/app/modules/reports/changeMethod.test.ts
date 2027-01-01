import { describe, it, expect } from 'vitest';
import { changeableMethod } from './changeMethod';

const pay = (method: string, amount = 88) => ({ id: 'p', itemIds: [], method, amount, cashierName: 'Sara', at: new Date() });
const bill = { completedAt: new Date() as Date | null, payments: [pay('cash')], refunds: [] };
const refund = { amount: 5, method: 'cash', reason: 'cold', by: 'Sara', at: new Date() };

describe('changeableMethod', () => {
  it('a bill with one cash, card, QR or bank payment', () => {
    for (const m of ['cash', 'card', 'qr', 'bank']) expect(changeableMethod({ ...bill, payments: [pay(m)] }, 'admin', true)).toBe(m);
  });

  it('only for the admin, and only on a pilot branch', () => {
    for (const role of ['manager', 'cashier', 'supervisor', undefined]) expect(changeableMethod(bill, role, true)).toBeNull();
    expect(changeableMethod(bill, 'admin', false)).toBeNull();
  });

  it('not an open, split, refunded, free or account bill', () => {
    const not = [{ completedAt: null }, { payments: [] }, { payments: [pay('cash'), pay('card')] }, { refunds: [refund] },
      { payments: [pay('cash', 0)] }, { payments: [pay('account')] }];
    for (const o of not) expect(changeableMethod({ ...bill, ...o }, 'admin', true)).toBeNull();
  });
});
