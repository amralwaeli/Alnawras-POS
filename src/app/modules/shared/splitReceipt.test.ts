import { describe, it, expect, vi } from 'vitest';
vi.mock('../../../lib/supabase', () => ({ supabase: {} }));
import { splitGuestReceipt, completedOrderTotals } from './PaymentModal';
import { setBranding } from '../../../lib/branding';
import { fmt } from '../../../lib/currency';

const noTax = { taxEnabled: false, taxRate: 0, taxInclusive: false };
const base = {
  businessName: 'Smart Cafe', billNo: '', cashier: 'Ali', order: { id: 'o1', tableNumber: 4, items: [{ id: 'x', productName: 'Not paid', price: 99, quantity: 1 }] },
  rows: [{ id: 'a', productName: 'Tea', price: 2, quantity: 1 }, { id: 'b2', productName: 'Burger', price: 10, quantity: 1 }],
  part: 2, disc: null, discount: 0, amount: 12, tax: noTax, method: 'cash', received: null,
};
const text = (lines: any[]) => lines.filter(l => typeof l === 'object').map(l => l.text);
const row = (lines: any[], t: string) => lines.find(l => typeof l === 'object' && l.text === t);

describe('split guest receipt', () => {
  setBranding({ invoiceFrom: '' });

  it('lists only the rows this guest paid (a part of a line shows its own qty), with the part heading and logo', () => {
    const r = splitGuestReceipt(base);
    expect(r.lines[0]).toBe('logo');
    expect(text(r.lines)).toContain('SPLIT PAYMENT - PART 2');
    expect(text(r.lines)).toEqual(expect.arrayContaining(['1 x Tea', '1 x Burger']));
    expect(text(r.lines)).not.toContain('1 x Not paid');
    expect(row(r.lines, 'Table')).toEqual({ text: 'Table', value: 'Table 4' });
    expect(row(r.lines, 'Bill #')).toEqual({ text: 'Bill #', value: '-' });
    expect(r.summary).toBe('SPLIT PAYMENT - PART 2 - CASH');
  });

  it("this guest's % discount (the server's amount) comes off first, tax is what the server charged above it", () => {
    // 12 - 10% = 10.80; 8% exclusive → server charged 11.66
    const r = splitGuestReceipt({ ...base, disc: { kind: 'pct', value: 10 }, discount: 1.2, amount: 11.66, tax: { taxEnabled: true, taxRate: 8, taxInclusive: false } });
    expect(r.totals).toEqual({ subtotal: 12, discount: 1.2, tax: 0.86, total: 11.66 });
    expect(row(r.lines, 'DISCOUNT 10%')).toEqual({ text: 'DISCOUNT 10%', value: fmt(1.2) });
    expect(row(r.lines, 'TOTAL')?.value).toBe(fmt(11.66));
  });

  it('an RM discount prints the amount the server took', () => {
    const r = splitGuestReceipt({ ...base, disc: { kind: 'rm', value: 5 }, discount: 5, amount: 7 });
    expect(r.totals).toEqual({ subtotal: 12, discount: 5, tax: 0, total: 7 });
    expect(row(r.lines, `DISCOUNT ${fmt(5)}`)).toEqual({ text: `DISCOUNT ${fmt(5)}`, value: fmt(5) });
  });

  it('inclusive tax sits inside the amount paid', () => {
    const r = splitGuestReceipt({ ...base, amount: 12, tax: { taxEnabled: true, taxRate: 20, taxInclusive: true } });
    expect(r.totals).toEqual({ subtotal: 12, discount: 0, tax: 2, total: 12 });
    expect(row(r.lines, 'DISCOUNT')).toBeTruthy();
  });

  it('cash received prints change; the last guest carries the bill number; no count → no part number', () => {
    const r = splitGuestReceipt({ ...base, received: 20, billNo: '0042', part: null });
    expect(row(r.lines, 'RECEIVED')?.value).toBe(fmt(20));
    expect(row(r.lines, 'CHANGE')?.value).toBe(fmt(8));
    expect(row(r.lines, 'Bill #')?.value).toBe('0042');
    expect(text(r.lines)).toContain('SPLIT PAYMENT');
  });
});

describe('full bill after the last split guest', () => {
  it("uses the orders row the server wrote (the guests' discounts summed), not the modal's whole-bill totals", () => {
    expect(completedOrderTotals({ subtotal: '24.00', discount: '2.40', tax: '1.73', total: '23.33' }))
      .toEqual({ subtotal: 24, discount: 2.4, tax: 1.73, total: 23.33 });
  });
  it('null when the row could not be read, so the receipt falls back', () => {
    expect(completedOrderTotals(null)).toBeNull();
    expect(completedOrderTotals({})).toBeNull();
  });
});
