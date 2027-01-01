/** Pay now (takeaway screen, 0090) when a payment or an answer comes late: the real screen on a minimal hook runtime, with a fake server. */
import { it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({ slots: [] as any[], at: 0, cleanups: [] as any[], calls: [] as string[], drop: null as any, hold: null as any, went: [] as string[], toasts: [] as string[] }));
vi.mock('react', async orig => {
  const slot = (init: () => any) => { const i = h.at++; if (!(i in h.slots)) h.slots[i] = init(); return i; };
  return {
    ...await orig<typeof import('react')>(),
    useState: (init: any) => { const i = slot(() => typeof init === 'function' ? init() : init); return [h.slots[i], (v: any) => { h.slots[i] = typeof v === 'function' ? v(h.slots[i]) : v; }]; },
    useRef: (current: any) => h.slots[slot(() => ({ current }))],
    useMemo: (f: any) => f(),
    useEffect: (f: any, deps: any[]) => { const i = slot(() => null); if (!deps.length && !h.slots[i]) { h.slots[i] = true; h.cleanups.push(f()); } },
  };
});
vi.mock('react-router', () => ({ useNavigate: () => (to: string) => { h.went.push(to); }, useSearchParams: () => [new URLSearchParams()] }));
vi.mock('sonner', () => { const say = (t: string) => { h.toasts.push(t); }; return { toast: { error: say, warning: say, success: say, info: say } }; });
vi.mock('../../../lib/supabase', () => ({ supabase: {} }));
vi.mock('../../context/POSContext', () => ({ usePOS: () => ({ products: [], categories: [], tables: [], orders: [], currentUser: { id: 'u', name: 'U', role: 'admin', branchId: 'b' }, refreshData: async () => {} }) }));
vi.mock('../../context/OrdersContext', () => ({ useOrders: () => ({ ordersLoaded: true, setOrders: () => {} }) }));
vi.mock('../../context/BranchContext', () => ({ useBranch: () => ({ hasFeature: () => true }) }));
vi.mock('../../services/PrintStation', () => ({ watchPaidPrinting: async () => { h.calls.push('watch'); } }));
vi.mock('../../controllers/OrderController', () => ({ OrderController: {
  holdTakeaway: async (id: string) => { h.calls.push('hold'); return h.hold ?? { success: true, data: { id } }; },
  dropHeldTakeaway: () => { h.calls.push('drop'); return h.drop; },
  submitOrder: async () => { h.calls.push('send'); return { success: true, data: {} }; },
} }));
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} });

import { CustomerMenuView } from './CustomerMenuView';
import { PaymentModal } from '../shared/PaymentModal';

const line = { id: 'new-1', productId: 'tea', productName: 'Tea', price: 3, quantity: 1, source: 'new' };
const render = () => { h.at = 0; return CustomerMenuView({ takeawayOnly: true }) as any; };
const all = (n: any): any[] => Array.isArray(n) ? n.flatMap(all) : n?.props ? [n, ...all(n.props.children)] : [];
const text = (n: any): string => Array.isArray(n) ? n.map(text).join('') : typeof n === 'string' ? n : n?.props ? text(n.props.children) : '';
const tap = (label: string) => all(render()).find(e => e.type === 'button' && text(e).includes(label)).props.onClick();
const modal = () => all(render()).find(e => e.type === PaymentModal)?.props;
const cart = () => h.slots.find(s => Array.isArray(s) && (s.length === 0 || s[0]?.source));
const settle = () => new Promise(r => setTimeout(r, 0));
/** Pay now, then the window closed; its drop gets `answer`. */
const openAndClose = async (answer: any) => { await tap('Pay now'); const m = modal(); h.drop = answer; const closing = m.onClose(); return { m, closing }; };

beforeEach(() => {
  Object.assign(h, { slots: [], cleanups: [], calls: [], drop: Promise.resolve('dropped'), hold: null, went: [], toasts: [] });
  render();
  h.slots[h.slots.findIndex(s => Array.isArray(s))] = [line];
});

it('closed with no answer: Send asks about the bill first, and sends nothing until it is really gone', async () => {
  const { closing } = await openAndClose(Promise.resolve(null));
  await closing;
  expect(cart()).toEqual([line]);
  h.calls = [];
  await tap('Send Takeaway');
  expect(h.calls).toEqual(['drop']);
  expect(h.toasts[h.toasts.length - 1]).toMatch(/could not confirm whether this bill was paid/);
  h.drop = Promise.resolve('gone');
  await tap('Send Takeaway');
  expect(h.calls).toEqual(['drop', 'drop', 'send']);
});

it.each(['paid', 'open'])('closed with no answer, then the bill turns out %s: Send sends nothing and clears the cart', async answer => {
  const { closing } = await openAndClose(Promise.resolve(null));
  await closing;
  h.calls = [];
  h.drop = Promise.resolve(answer);
  await tap('Send Takeaway');
  expect(h.calls).toEqual(answer === 'paid' ? ['drop', 'watch'] : ['drop']);
  expect([cart(), h.went]).toEqual([[], ['/tables']]);
});

it('only the saving went unanswered: no window opened, so Send is not held up', async () => {
  h.hold = { success: false, unanswered: true, error: 'No internet' };
  await tap('Pay now');
  h.drop = Promise.resolve(null);
  h.calls = [];
  await tap('Send Takeaway');
  expect(h.calls).toEqual(['send', 'drop']);
});

it('the payment comes through while the drop waits, or after it gave up: finished once as paid', async () => {
  for (const late of [false, true]) {
    h.slots[h.slots.findIndex(s => Array.isArray(s))] = [line];
    Object.assign(h, { calls: [], went: [], toasts: [], drop: Promise.resolve('dropped') });
    let giveUp!: (v: null) => void;
    const { m, closing } = await openAndClose(new Promise(r => { giveUp = r; }));
    if (late) { giveUp(null); await closing; }
    m.onPaid(m.order.id, '7', 'CASH');
    if (!late) { giveUp(null); await closing; }
    await settle();
    expect(h.calls).toEqual(['hold', 'drop', 'watch']);
    expect([cart(), h.went]).toEqual([[], ['/tables']]);
    expect(h.toasts).toHaveLength(late ? 1 : 0);
  }
});

it.each([false, true])('left with the window open, paid: %s', async paid => {
  await tap('Pay now');
  const m = modal();
  if (paid) m.onPaid(m.order.id, '7', 'CASH');
  h.cleanups.forEach(f => f?.());
  await settle();
  expect([h.calls, h.went]).toEqual([['hold', paid ? 'watch' : 'drop'], []]);
});
