/** Pay now (takeaway screen): which sent takeaways can be paid at once, and with which lines and amount. */
import { describe, it, expect, vi, beforeEach } from 'vitest';
vi.mock('../../../lib/supabase', () => ({ supabase: {} }));
import { payNowBill } from './CustomerMenuView';
import { calcOrderTotals, buildReceiptLines } from '../shared/PaymentModal';
import { OfflineSyncEngine } from '../../services/OfflineSyncEngine';

const store = new Map<string, string>();
vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) });
beforeEach(() => store.clear());

// submitOrder's own copy of the bill (localOrder): no status, no totals, database field names on the lines.
const line = (id: string, name: string, price: number, quantity: number) =>
  ({ id, product_id: 'p', product_name: name, productId: 'p', productName: name, price, quantity, subtotal: price * quantity, status: 'pending' });
const local: any = {
  id: 'o1', tableNumber: 0, orderType: 'takeaway', billNumber: 'TA-7', customerName: 'Guest One',
  items: [line('a', 'Tea', 2.5, 2), line('b', 'Rice', 10, 1)],
};

describe('payNowBill', () => {
  it('a takeaway that only waits in the queue cannot be paid yet', () => {
    OfflineSyncEngine.addToQueue({ orderId: 'o1', branchId: 'b', addedBy: 'u', addedByName: 'U', items: [], newOrder: { id: 'o1' } });
    expect(payNowBill(local)).toBeNull();
  });

  it('the saved bill goes to the payment window as it is', () => {
    const saved: any = { ...local, status: 'open', total: 15 };
    expect(payNowBill(saved)).toBe(saved);
  });

  it('the local copy (reading the bill back timed out) has every line, the amount, and the receipt details', () => {
    const bill = payNowBill(local)!;
    const totals = calcOrderTotals(bill);
    expect(bill.status).toBe('open');
    expect(totals).toMatchObject({ subtotal: 15, total: 15 });
    const text = JSON.stringify(buildReceiptLines({ businessName: 'Cafe', billNo: bill.billNumber!, order: bill, cashier: 'U', totals, payment: [] }));
    for (const t of ['TA-7', '"Takeaway"', 'Guest One', '2 x Tea', '1 x Rice']) expect(text).toContain(t);
  });
});
