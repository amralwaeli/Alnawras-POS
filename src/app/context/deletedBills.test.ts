/** A bill or item deleted on the server leaves the other screens (pilot branches). */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({ pilot: true, orders: [] as any[], channels: {} as Record<string, { filter: any; cb: (p: any) => void }[]>, cleanups: [] as any[], removed: [] as string[] }));
vi.mock('react', async orig => ({
  ...await orig<typeof import('react')>(),
  useEffect: (f: any) => { h.cleanups.push(f()); }, useCallback: (f: any) => f, useRef: (current: any) => ({ current }),
}));
vi.mock('../../lib/supabase', () => {
  const query: any = { select: () => query, eq: () => query, or: async () => ({ data: null }) };
  return { supabase: {
    channel: (name: string) => {
      const c: any = { name, on: (_: string, filter: any, cb: any) => { (h.channels[name] ??= []).push({ filter, cb }); return c; }, subscribe: () => c };
      return c;
    },
    removeChannel: (c: any) => { h.removed.push(c.name); },
    from: () => query,
  } };
});
vi.mock('../controllers/ProductController', () => ({
  ProductController: { getProducts: async () => ({ success: false }) }, CategoryController: { getCategories: async () => ({ success: false }) },
}));
vi.mock('../controllers/TableController', () => ({ TableController: { getTables: async () => ({ success: false }) } }));
vi.mock('../services/PrintStation', () => ({ needsStation: () => false, wakePrintStation: () => {}, setStaffFeed: () => {} }));
vi.mock('./AuthContext', () => ({ useAuth: () => ({ currentUser: { role: 'waiter', branchId: 'b' } }) }));
vi.mock('./BranchContext', () => ({ useBranch: () => ({ hasFeature: (k: string) => k === 'pilot' && h.pilot }) }));
vi.mock('./OrdersContext', () => ({ useOrders: () => ({ orders: h.orders, setOrders: (f: any) => { h.orders = f(h.orders); }, setOrdersLoaded: vi.fn(), setLive: vi.fn() }) }));
vi.mock('./TablesContext', () => ({ useTables: () => ({ setTables: vi.fn() }) }));
vi.mock('./CatalogContext', () => ({ useCatalog: () => ({ products: [], setProducts: vi.fn(), setCategories: vi.fn() }) }));
vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'hidden' }));
vi.stubGlobal('window', new EventTarget());

import { RealtimeSyncEngine, withoutBill, withoutItem } from './RealtimeSyncEngine';

const bills = () => [{ id: 'o1', total: 5, items: [{ id: 'i1' }, { id: 'i2' }] }, { id: 'o2', total: 0, items: [] }] as any[];
beforeEach(() => { h.pilot = true; h.orders = bills(); h.channels = {}; h.cleanups = []; h.removed = []; });

describe('withoutBill / withoutItem', () => {
  it('remove the bill, or the item from the bill that has it', () => {
    expect(withoutBill(bills(), 'o2').map(o => o.id)).toEqual(['o1']);
    expect(withoutItem(bills(), 'i1')).toEqual([{ id: 'o1', total: 5, items: [{ id: 'i2' }] }, bills()[1]]);
  });

  it("give back the same array for an id this device doesn't have", () => {
    const prev = bills();
    expect(withoutBill(prev, 'x')).toBe(prev);
    expect(withoutItem(prev, 'x')).toBe(prev);
  });
});

describe('the deletions channel', () => {
  it('pilot on: unfiltered, since a deleted row carries only its id; removed on cleanup', () => {
    RealtimeSyncEngine();
    const [orders, items] = h.channels['pos-deletes'];
    expect([orders.filter, items.filter]).toEqual(['orders', 'order_items'].map(table => ({ event: 'DELETE', schema: 'public', table })));
    items.cb({ eventType: 'DELETE', new: {}, old: { id: 'i2' } });
    orders.cb({ eventType: 'DELETE', new: {}, old: { id: 'o2' } });
    expect(h.orders).toEqual([{ id: 'o1', total: 5, items: [{ id: 'i1' }] }]);
    h.cleanups.forEach(f => f?.());
    expect(h.removed).toContain('pos-deletes');
  });

  it('pilot off: no such channel', () => {
    h.pilot = false;
    RealtimeSyncEngine();
    expect(Object.keys(h.channels)).toEqual(['pos-ultra-sync']);
  });
});
