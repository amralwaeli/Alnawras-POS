import { describe, it, expect } from 'vitest';
import type { BillDetail } from '../../controllers/ReportsController';
import { billCopyReceipt, COPY_HEADING } from './billCopy';

const item = (o: Partial<BillDetail['items'][number]>): BillDetail['items'][number] => ({
  id: 'x', refundId: null, paymentId: null, productName: 'Tea', quantity: 1, price: 5, amount: 5, modifiers: '',
  addedBy: null, cancelled: false, cancelledBy: null, cancelReason: null, takeaway: false, choices: [], ...o,
});

const bill: BillDetail = {
  billNumber: '1042', tableNumber: 7, orderType: 'dine-in', completedAt: new Date(2026, 11, 5, 13, 30),
  paymentMethod: 'SPLIT', cashierName: 'Sara', customerName: 'Ali',
  subtotal: 20, discount: 2, tax: 1.08, total: 19.08,
  items: [
    item({ id: 'a', productName: 'Chicken', quantity: 2, price: 7.5, amount: 15, takeaway: true }),
    item({ id: 'b', refundId: 'r1' }),
    item({ id: 'c', productName: 'Voided', cancelled: true }),
  ],
  payments: [
    { id: 'p1', itemIds: [], method: 'cash', amount: 10, cashierName: 'Sara', at: new Date() },
    { id: 'p2', itemIds: [], method: 'card', amount: 9.08, cashierName: 'Sara', at: new Date() },
  ],
  refunds: [{ amount: 4.77, method: 'cash', reason: 'cold', by: 'Sara', at: new Date() }],
  methodChanges: [],
};

const text = (lines: any[]) => lines.filter(l => typeof l === 'object').map(l => l.value ? `${l.text} | ${l.value}` : l.text);

describe('billCopyReceipt', () => {
  it('prints the stored totals, every payment and refund, marked COPY near the top', () => {
    const { lines, totals, summary, billNo } = billCopyReceipt(bill, 'SmartPos Cafe');
    const t = text(lines);
    expect(t.indexOf(COPY_HEADING)).toBeLessThan(t.findIndex(l => l.startsWith('Bill #')));
    expect(billNo).toBe('1042');
    expect(totals).toEqual({ subtotal: 20, discount: 2, tax: 1.08, total: 19.08 });
    expect(t).toEqual(expect.arrayContaining([
      'Bill # | 1042', 'Table | Table 7', 'Ali', 'Cashier | Sara',
      expect.stringMatching(/^2 x Chicken \(Takeaway\) \| .*15\.00$/),
      expect.stringMatching(/^1 x Tea \| .*5\.00$/),
      expect.stringMatching(/^TOTAL \| .*19\.08$/),
      expect.stringMatching(/^CASH \| .*10\.00$/),
      expect.stringMatching(/^CARD \| .*9\.08$/),
      expect.stringMatching(/^REFUND CASH \| -.*4\.77$/),
    ]));
    expect(t.some(l => l.includes('Voided'))).toBe(false);
    expect(t.find(l => l.startsWith('Date'))).toContain('05/12/26');
    expect(summary).toMatch(/^CASH .*10\.00, CARD .*9\.08, REFUND CASH -.*4\.77$/);
  });

  it('falls back to the bill payment method when no payment rows were stored', () => {
    const t = text(billCopyReceipt({ ...bill, payments: [], refunds: [], paymentMethod: 'qr' }, 'X').lines);
    expect(t).toContain('PAYMENT | QR');
  });
});
