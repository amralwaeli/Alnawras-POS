/** Pay now (takeaway screen, 0090): what is saved before the payment window, what the window shows, and what closing it does. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
const rpc = vi.fn();
vi.mock('../../../lib/supabase', () => ({ supabase: { rpc: (...a: any[]) => rpc(...a) } }));
import { afterDrop } from './CustomerMenuView';
import { calcOrderTotals, buildReceiptLines } from '../shared/PaymentModal';
import { OrderController } from '../../controllers/OrderController';

vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} });
beforeEach(() => { rpc.mockReset(); });
afterEach(() => { vi.useRealTimers(); });

const cart = [
  { productId: 'tea', productName: 'Tea', price: 2.5, quantity: 2, modifiers: [{ groupId: 'g', groupName: 'Ice', optionId: 'o', optionName: 'Less ice', price: 0 }] },
  { productId: 'rice', productName: 'Rice', price: 10, quantity: 3, notes: 'no salt', takeawayQty: 1 },
];
const hold = () => OrderController.holdTakeaway('order-1', { branchId: 'b', items: cart, addedBy: 'u', addedByName: 'U', customerName: 'Guest One' });
const item = (id: string, product_name: string, price: number, quantity: number) => ({ id, product_id: 'p', product_name, price, quantity, subtotal: price * quantity, status: 'pending' });
const saved = {
  id: 'order-1', status: 'open', order_type: 'takeaway', table_number: 0, bill_number: null, customer_name: 'Guest One', total: 35, kitchen_hold: true,
  order_items: [item('a', 'Tea', 2.5, 2), item('b', 'Rice', 10, 3)],
};

describe('holdTakeaway', () => {
  it('sends the cart as submitOrder does: one call, choices, notes, split lines, its own line ids', async () => {
    rpc.mockResolvedValue({ data: saved, error: null });
    await hold();
    expect(rpc).toHaveBeenCalledTimes(1);
    const [fn, args] = rpc.mock.calls[0];
    expect(fn).toBe('hold_takeaway');
    expect(args).toMatchObject({ p_branch_id: 'b', p_order_id: 'order-1', p_added_by: 'u', p_added_by_name: 'U', p_customer_name: 'Guest One' });
    const line = { product_id: 'rice', notes: 'no salt', option_ids: [], client_id: expect.stringMatching(/^item-[0-9a-f-]{36}$/) };
    expect(args.p_items).toMatchObject([{ product_id: 'tea', quantity: 2, notes: null, option_ids: ['o'] }, { ...line, quantity: 2 }, { ...line, quantity: 1, takeaway: true }]);
    expect(new Set(args.p_items.map((i: any) => i.client_id)).size).toBe(3);
  });

  it('the saved bill has its lines and amount; before payment it prints as not paid, without a number', async () => {
    rpc.mockResolvedValue({ data: saved, error: null });
    const bill = (await hold()).data!;
    const totals = calcOrderTotals(bill);
    expect(bill).toMatchObject({ status: 'open', kitchenHold: true });
    expect(totals).toMatchObject({ subtotal: 35, total: 35 });
    const text = JSON.stringify(buildReceiptLines({ businessName: 'Cafe', billNo: bill.billNumber ?? '', order: bill, cashier: 'U', totals }));
    for (const t of ['BILL - NOT PAID', '"value":"-"', '"Takeaway"', 'Guest One', '2 x Tea', '3 x Rice']) expect(text).toContain(t);
  });

  it('a refusal saved nothing; without an answer the bill may be there', async () => {
    rpc.mockResolvedValue({ data: null, error: { code: 'P0001', message: 'Only 1 Cake left' } });
    expect(await hold()).toMatchObject({ success: false, error: 'Only 1 Cake left', unanswered: false });
    rpc.mockResolvedValue({ data: null, error: { code: '', message: 'TypeError: Failed to fetch' } });
    expect(await hold()).toMatchObject({ success: false, error: expect.stringMatching(/No internet/), unanswered: true });
    vi.useFakeTimers();
    rpc.mockReturnValue(new Promise(() => {}));
    const late = hold();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await late).toMatchObject({ success: false, unanswered: true });
  });
});

describe('closing the window unpaid', () => {
  it('the cart stays only when nothing is paid, and the cashier is told whenever the bill is not simply gone', async () => {
    const close = async (data: any, error: any = null) => {
      rpc.mockResolvedValue({ data, error });
      return afterDrop(await OrderController.dropHeldTakeaway('b', 'order-1'));
    };
    expect(await close('dropped')).toEqual({ keepCart: true });
    expect(await close('gone')).toEqual({ keepCart: true });
    expect(await close('paid')).toMatchObject({ keepCart: false, tell: expect.stringMatching(/already paid/) });
    expect(await close('open')).toMatchObject({ keepCart: false, tell: expect.stringMatching(/rest from Tables/) });
    expect(await close(null, { code: '', message: 'TypeError: Failed to fetch' })).toMatchObject({ keepCart: true, tell: expect.stringMatching(/could not confirm whether this bill was paid.*before you charge or send/) });
  });
});
