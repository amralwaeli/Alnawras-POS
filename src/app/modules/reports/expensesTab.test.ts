import { describe, it, expect } from 'vitest';
import { toExpense } from '../../controllers/ExpenseController';
import { expenseTotals } from './ExpensesTab';

const row = (category: string, amount: string, from_drawer: boolean, payment_method: string | null) =>
  toExpense({ id: category + amount, branch_id: 'b1', category, description: 'x', amount, date: '2026-12-10', from_drawer, payment_method });

describe('expense totals', () => {
  it('adds up by category (biggest first) and by how it was paid', () => {
    const t = expenseTotals([
      row('supplies', '30.00', true, null),        // drawer, saved before payment_method existed
      row('rent', '500.00', false, 'transfer'),
      row('supplies', '20.50', false, null),       // old, no way of paying: counts as a transfer
      row('supplies', '9.50', true, 'cash'),
    ]);
    expect(t.total).toBe(560);
    expect(t.byPaid).toEqual({ drawer: 39.5, transfer: 520.5 });
    expect(t.byCategory).toEqual([{ category: 'rent', amount: 500 }, { category: 'supplies', amount: 60 }]);
  });
  it('is zero for no expenses', () => {
    expect(expenseTotals([])).toEqual({ total: 0, byCategory: [], byPaid: { drawer: 0, transfer: 0 } });
  });
});
