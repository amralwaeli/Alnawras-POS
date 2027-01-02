/** "Not available" from the kitchen: kept until acknowledged on a pilot branch, exactly as released on every other. */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({
  pilot: true, handlers: {} as Record<string, (p: any) => void>, products: [] as any[], user: { role: 'waiter', branchId: 'b' }, setProducts: vi.fn(), menu: [] as any[],
}));
vi.mock('react', async orig => ({
  ...await orig<typeof import('react')>(),
  useEffect: (f: any) => { f(); }, useCallback: (f: any) => f, useRef: (current: any) => ({ current }),
}));
vi.mock('../../lib/supabase', () => {
  const channel: any = { on: (_: string, f: any, cb: any) => { h.handlers[f.table] = cb; return channel; }, subscribe: () => channel };
  const query: any = { select: () => query, eq: () => query, or: async () => ({ data: null }) };
  return { supabase: { channel: () => channel, removeChannel: () => {}, from: () => query } };
});
vi.mock('../controllers/ProductController', () => ({
  ProductController: { getProducts: async () => ({ success: true, data: h.menu }) }, CategoryController: { getCategories: async () => ({ success: false }) },
}));
vi.mock('../controllers/TableController', () => ({ TableController: { getTables: async () => ({ success: false }) } }));
vi.mock('../services/PrintStation', () => ({ needsStation: () => false, wakePrintStation: () => {}, setStaffFeed: () => {} }));
vi.mock('./AuthContext', () => ({ useAuth: () => ({ currentUser: h.user }) }));
vi.mock('./BranchContext', () => ({ useBranch: () => ({ hasFeature: (k: string) => k === 'pilot' && h.pilot }) }));
vi.mock('./OrdersContext', () => ({ useOrders: () => ({ orders: [], setOrders: vi.fn(), setOrdersLoaded: vi.fn(), setLive: vi.fn() }) }));
vi.mock('./TablesContext', () => ({ useTables: () => ({ setTables: vi.fn() }) }));
vi.mock('./CatalogContext', () => ({ useCatalog: () => ({ products: h.products, setProducts: h.setProducts, setCategories: vi.fn() }) }));
vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'hidden' }));
vi.stubGlobal('window', new EventTarget());

import { RealtimeSyncEngine } from './RealtimeSyncEngine';
import { AlertService } from '../services/AlertService';
import { mapProduct } from '../models/mappers';

const row = (on: boolean) => ({ id: 'p1', name: 'Rice', branch_id: 'b', is_active: true, kitchen_status: on ? 'available' : 'out-of-stock', availability_status: on ? 'available' : 'out-of-stock' });
const count = (stock: number, over = {}) => h.handlers.products({ eventType: 'UPDATE', new: { ...row(true), track_stock: true, stock, ...over }, old: { id: 'p1' } });
const change = (on: boolean) => h.handlers.products({ eventType: 'UPDATE', new: row(on), old: { id: 'p1' } });
const showing = () => AlertService.isShowing('stock-p1');
const events: string[] = [];
for (const k of ['push', 'update'] as const) {
  const real = AlertService[k];
  vi.spyOn(AlertService, k).mockImplementation(a => { events.push(`${a.title}: ${a.body}`); real(a); });
}
const said = () => events;
const start = (on: boolean, role = 'waiter') => { h.products = [mapProduct(row(on))]; h.user = { role, branchId: 'b' }; h.menu = []; RealtimeSyncEngine(); };

// setProducts never runs its updater here: a pilot alert must not wait for it.
beforeEach(() => { h.pilot = true; AlertService.dismiss('stock-p1'); events.length = 0; h.setProducts.mockReset(); });

describe('item availability alerts, pilot on', () => {
  it('off: told; on again before a tap: still there, saying so; off again: said again', () => {
    start(true);
    change(false); expect(showing()).toBe(true);
    change(true); expect(showing()).toBe(true);
    change(false);
    expect(said()).toEqual(['Rice: Not available now', 'Rice: Available again', 'Rice: Not available now']);
  });

  it('the state update itself has no side effect, however often React runs it', () => {
    start(true);
    change(false);
    const updater = h.setProducts.mock.calls[0][0];
    AlertService.dismiss('stock-p1');                      // acknowledged before React got to it
    expect(updater(h.products)).toEqual([expect.objectContaining({ id: 'p1', kitchenStatus: 'out-of-stock' })]);
    updater(h.products);
    expect(showing()).toBe(false);
  });

  it('two quick changes after a tap are not missed: on and off again is a new alert', () => {
    start(false);
    change(false); change(true);
    expect(said()).toEqual([]);                           // already off, then on with no open alert: silent
    change(false);
    expect(said()).toEqual(['Rice: Not available now']);
  });

  it('a counted item: told when it reaches zero and when it is back, not at any other count', () => {
    start(true);
    count(2); count(1);
    expect(said()).toEqual([]);
    count(0);
    expect(said()).toEqual(['Rice: Not available now']);
    count(5);
    expect(said()).toEqual(['Rice: Not available now', 'Rice: Available again']);
    AlertService.dismiss('stock-p1'); events.length = 0;
    count(4); count(0, { track_stock: false });            // not counted: 0 means nothing
    expect(said()).toEqual([]);
  });

  it('a counted item at zero that the kitchen turns off and on stays off', () => {
    start(true);
    count(0);
    AlertService.dismiss('stock-p1');
    count(0, { kitchen_status: 'out-of-stock' }); count(0);
    expect(said()).toEqual(['Rice: Not available now']);
  });

  it('not for the kitchen', () => {
    start(true, 'kitchen');
    change(false);
    expect(showing()).toBe(false);
  });

  it('a reload after a gap updates an open line, and starts no new alert', async () => {
    start(true);
    change(false);
    h.menu = [mapProduct(row(true))]; RealtimeSyncEngine(); await vi.waitFor(() => expect(said()).toContain('Rice: Available again'));
    AlertService.dismiss('stock-p1'); events.length = 0; h.setProducts.mockClear();
    h.menu = [mapProduct(row(false))]; RealtimeSyncEngine(); await vi.waitFor(() => expect(h.setProducts).toHaveBeenCalled());
    expect(said()).toEqual([]);
  });
});

describe('pilot off: as released', () => {
  const card = () => AlertService.isShowing('item-p1');
  /** One change from the kitchen, applied to the menu by React; what happened to the card. */
  const step = (on: boolean) => {
    change(on);
    h.products = h.setProducts.mock.calls.slice(-1)[0][0](h.products);
    return card();
  };
  beforeEach(() => { h.pilot = false; AlertService.dismiss('item-p1'); });

  it('the card comes with "not available", with the same words, and goes by itself with "available"', () => {
    start(true);
    expect([step(false), step(false), step(true), step(true), step(false)]).toEqual([true, true, false, false, true]);
    expect(said()).toEqual(Array(2).fill('Item Finished: Rice is not available now (kitchen)'));
    AlertService.dismiss('item-p1');                      // acknowledged: no new card until it was available again
    expect([step(false), step(true), step(false)]).toEqual([false, false, true]);
    expect(showing()).toBe(false);                        // never the pilot window
  });

  it('a counted item at zero gives no alert', () => {
    start(true);
    count(0);
    h.setProducts.mock.calls.slice(-1)[0][0](h.products);
    expect([card(), showing()]).toEqual([false, false]);
  });

  it('a reload changes no card, and the kitchen gets none', async () => {
    start(true);
    step(false);
    h.menu = [mapProduct(row(true))]; h.setProducts.mockClear();
    RealtimeSyncEngine(); await vi.waitFor(() => expect(h.setProducts).toHaveBeenCalled());
    expect(card()).toBe(true);
    AlertService.dismiss('item-p1');
    start(true, 'kitchen');
    expect(step(false)).toBe(false);
  });
});
