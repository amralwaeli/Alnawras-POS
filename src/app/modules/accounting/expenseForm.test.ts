import { describe, it, expect } from 'vitest';
import { expenseInput, type ExpenseFormValues } from './ExpenseForm';

const staff = [{ id: 'u1', name: 'Ali' }];
const base: ExpenseFormValues = { category: 'supplies', employeeId: '', amount: '12.5', description: 'Gas', date: '2026-12-10', paidBy: 'drawer' };
const ok = (f: Partial<ExpenseFormValues>) => {
  const r = expenseInput({ ...base, ...f }, staff);
  if ('error' in r) throw new Error(r.error);
  return r.input;
};

describe('the one expense form', () => {
  it('cash from the drawer: on the shift report and off expected cash', () => {
    expect(ok({})).toMatchObject({ fromDrawer: true, paymentMethod: 'cash', amount: 12.5, date: '2026-12-10' });
  });
  it('online transfer: listed on the shift report, not from the drawer', () => {
    expect(ok({ paidBy: 'transfer' })).toMatchObject({ fromDrawer: false, paymentMethod: 'transfer' });
  });
  it('not from the drawer (Accounting): neither, so it stays off the shift report', () => {
    const i = ok({ paidBy: 'other' });
    expect(i.fromDrawer).toBe(false);
    expect(i.paymentMethod).toBeUndefined();
  });
  it('a salary / advance needs the employee, and no description', () => {
    expect(expenseInput({ ...base, category: 'salary', description: '' }, staff)).toEqual({ error: 'Choose the employee' });
    expect(ok({ category: 'salary', employeeId: 'u1', description: '' })).toMatchObject({
      description: 'Salary / advance', employee: { id: 'u1', name: 'Ali' },
    });
  });
  it('refuses a missing amount or description', () => {
    expect(expenseInput({ ...base, amount: '0' }, staff)).toEqual({ error: 'Enter a valid amount' });
    expect(expenseInput({ ...base, description: '  ' }, staff)).toEqual({ error: 'Write what the money was for' });
  });
});
