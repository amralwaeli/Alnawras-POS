/** The payment window opens with no method chosen, and never pays before one is. The real window on a minimal hook runtime. */
import { it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({ slots: [] as any[], at: 0, effects: [] as any[], pilot: true, rpc: [] as any[], scrolled: [] as string[], completes: false, change: [] as number[] }));
vi.mock('react', async orig => {
  const slot = (init: () => any) => { const i = h.at++; if (!(i in h.slots)) h.slots[i] = init(); return i; };
  const changed = (i: number, deps: any[]) => { const was = h.slots[i]?.deps; return !was || deps.some((d, n) => !Object.is(d, was[n])); };
  return {
    ...await orig<typeof import('react')>(),
    useState: (init: any) => { const i = slot(() => typeof init === 'function' ? init() : init); return [h.slots[i], (v: any) => { h.slots[i] = typeof v === 'function' ? v(h.slots[i]) : v; }]; },
    useRef: (current: any) => h.slots[slot(() => ({ current }))],
    useMemo: (f: any, deps: any[]) => { const i = slot(() => null); if (changed(i, deps)) h.slots[i] = { deps, value: f() }; return h.slots[i].value; },
    useEffect: (f: any, deps: any[]) => { const i = slot(() => null); if (changed(i, deps)) { h.slots[i] = { deps }; h.effects.push(f); } },
  };
});
vi.mock('sonner', () => ({ toast: { error: () => {}, warning: () => {}, success: () => {} } }));
vi.mock('qrcode', () => ({ default: { toDataURL: async () => '' } }));
vi.mock('../../services/CustomerDisplay', () => ({ showBill: () => {}, showPaid: (change: number) => { h.change.push(change); }, billClosed: () => {} }));
vi.mock('../../controllers/PrinterController', () => {
  const printers = () => [{ name: 'Front', ipAddress: '10.0.0.5', port: 9100, stations: ['cashier'] }];
  return { cachedPrinters: printers, reachablePrinters: printers };
});
vi.mock('../../context/OrdersContext', () => { const orders: any[] = []; return { useOrders: () => ({ orders, setOrders: () => {} }) }; });
vi.mock('../../context/BranchContext', async () => {
  const { DEFAULT_BRANCH_SETTINGS: settings } = await import('../../models/types');
  return { useBranch: () => ({ settings, businessName: 'Cafe', hasFeature: (k: string) => k === 'pilot' ? h.pilot : k !== 'dynamicQr' }) };
});
vi.mock('../../../lib/supabase', () => {
  const query: any = new Proxy({}, { get: (_, k) => k === 'then' ? (done: any) => done({ data: null, count: 1 }) : () => query });
  return { supabase: {
    from: () => query, channel: () => ({ subscribe: () => {} }), removeChannel: () => {},
    storage: { from: () => ({ getPublicUrl: () => ({ data: { publicUrl: 'qr.png' } }) }) },
    rpc: async (fn: string, args: any) => {
      h.rpc.push([fn, args.p_method ?? args.p_payments]);
      return { error: null, data: fn === 'pay_order'
        ? { bill_number: '7', payment_summary: 'CASH', subtotal: 15, discount: 0, tax: 0, total: 15 }
        : [{ amount: 10, order_completed: h.completes, bill_number: '7' }] };
    },
  } };
});
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} });

import { PaymentModal } from './PaymentModal';
import { PrintService } from '../../services/PrintService';

const item = (id: string, productName: string, price: number, extra = {}) => ({ id, productName, price, quantity: 1, status: 'served', ...extra });
const order = (...items: any[]) => ({ id: 'o', status: 'open', tableNumber: 1, createdAt: new Date(), items });
const twoItems = order(item('a', 'Tea', 5), item('b', 'Rice', 10));
let bill: any;

const text = (n: any): string => Array.isArray(n) ? n.map(text).join('') : n?.props ? text(n.props.children) : typeof n === 'string' || typeof n === 'number' ? String(n) : '';
const all = (n: any): any[] => Array.isArray(n) ? n.flatMap(all) : n?.props ? [n, ...all(n.props.children)] : [];
/** Renders until no effect is left, then puts a scroll spy on every ref'd element. */
const render = () => {
  for (let pass = 0; pass < 20; pass++) {
    h.at = 0;
    const tree = PaymentModal({ isOpen: true, onClose: () => {}, onPaid: () => {}, order: bill, currentUser: { id: 'u', name: 'U', role: 'admin', branchId: 'b' } });
    const run = h.effects.splice(0);
    if (!run.length) {
      const els = all(tree);
      els.filter(e => e.ref).forEach(e => { e.ref.current = { scrollIntoView: () => { h.scrolled.push(text(e)); } }; });
      return els;
    }
    run.forEach(f => f());
  }
  throw new Error('the window never settles');
};
const button = (label: string) => render().filter(e => e.type === 'button' && text(e).startsWith(label)).pop();
const tap = (label: string) => button(label).props.onClick();
const main = () => { const b = render().filter(e => e.type === 'button').pop(); return [text(b), !!b.props.disabled]; };
const cashBox = () => render().some(e => e.type?.name === 'CashChangeRow');

const send = vi.spyOn(PrintService, 'sendToPrinter').mockResolvedValue({ success: true });
/** What went to the receipt printer: the drawer's pulse is 10 bytes, a receipt far more. */
const printed = () => send.mock.calls.map(([j]) => j.bytes.length === 10 ? 'drawer' : 'receipt');

beforeEach(() => { Object.assign(h, { slots: [], effects: [], pilot: true, rpc: [], scrolled: [], completes: false, change: [] }); bill = twoItems; send.mockClear(); });

it.each([true, false])('pilot %s: opens with no method; the button shows the methods and pays nothing until one is chosen', async pilot => {
  h.pilot = pilot;
  expect(main()).toEqual(['Choose payment method • RM 15.00', false]);
  expect(render().some(e => e.props['aria-pressed'] === true)).toBe(false);
  expect(cashBox()).toBe(false);
  await tap('Choose payment method');
  expect(h.scrolled).toEqual(['CashCardQRBankAccountMixSplit']);
  expect(h.rpc).toEqual([]);
  tap('Cash');
  expect(button('Cash').props['aria-pressed']).toBe(true);
  expect(cashBox()).toBe(true);
  await tap('Complete Payment');
  expect(h.rpc).toEqual([['pay_order', [{ method: 'cash' }]]]);
  expect(printed()).toEqual([pilot ? 'drawer' : 'receipt']);   // off: the receipt still prints by itself
});

it('the branch switch changing while the window is open keeps the chosen method', () => {
  tap('QR');
  h.pilot = false;
  expect(main()[0]).toBe('Complete Payment • RM 15.00');
  expect(button('QR').props['aria-pressed']).toBe(true);
});

it('split by item: every guest chooses a method', async () => {
  tap('Split');
  expect(main()).toEqual(['Pay Selected • RM 0.00', true]);
  tap('Rice');
  expect(main()).toEqual(['Choose payment method • RM 10.00', false]);
  await tap('Choose payment method');
  expect(h.scrolled).toEqual(['CashCardQRBank']);
  expect(h.rpc).toEqual([]);
  tap('QR');   // the last QR button: the split one
  expect(button('QR').props['aria-pressed']).toBe(true);
  await tap('Pay Selected');
  expect(h.rpc).toEqual([['pay_order_items', 'qr']]);
  tap('Skip Printing');
  tap('Tea');
  expect(main()).toEqual(['Choose payment method • RM 5.00', false]);
});

it.each([true, false])('pilot %s: the last guest of a partly paid bill pays cash: drawer on pilot, change and receipt as paid', async pilot => {
  Object.assign(h, { pilot, completes: true });
  bill = order(item('a', 'Tea', 5, { paid: true }), item('b', 'Rice', 10));
  expect(main()).toEqual(['Pay Selected • RM 0.00', true]);   // opens on Split
  tap('Rice');
  expect(main()).toEqual(['Choose payment method • RM 10.00', false]);
  tap('Cash');
  render().find(e => e.type?.name === 'CashChangeRow').props.onChange('20');
  await tap('Pay Selected');
  expect(h.rpc).toEqual([['pay_order_items', 'cash']]);
  expect(h.change).toEqual([10]);
  expect(printed()).toEqual(pilot ? ['drawer'] : []);
  const receipt = h.slots.find(s => s?.summary);
  expect(receipt.summary).toBe('SPLIT PAYMENT - PART 1 - CASH');
  expect(receipt.lines).toEqual(expect.arrayContaining([{ text: 'RECEIVED', value: 'RM 20.00' }, { text: 'CHANGE', value: 'RM 10.00' }]));
  expect(button("Print this guest's receipt")).toBeTruthy();
});

it('a free bill closes once a method is chosen', async () => {
  bill = order(item('a', 'Water', 0));
  expect(main()).toEqual(['Choose payment method • RM 0.00', false]);
  tap('Cash');
  await tap('Complete Payment');
  expect(h.rpc).toHaveLength(1);
});
