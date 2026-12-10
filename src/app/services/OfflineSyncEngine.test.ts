import { describe, it, expect, vi, beforeEach } from 'vitest';

// A fake server: records calls; each test sets how it answers.
const calls: any[] = [];
const server = {
  rpc: vi.fn(async (_fn: string, _args: any): Promise<any> => ({ data: null, error: null })),
  insert: vi.fn(async (_row: any): Promise<any> => ({ error: null })),
};
vi.mock('../../lib/supabase', () => ({
  supabase: {
    rpc: (fn: string, args: any) => { calls.push(['rpc', fn, args]); return server.rpc(fn, args); },
    from: (table: string) => ({
      insert: (row: any) => { calls.push(['insert', table, { ...row }]); return server.insert(row); },
      update: (vals: any) => ({ eq: async (_c: string, id: string) => { calls.push(['update', table, vals, id]); return { error: null }; } }),
      delete: () => ({ eq: async (_c: string, id: string) => { calls.push(['delete', table, id]); return { error: null }; } }),
    }),
  },
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { OfflineSyncEngine } from './OfflineSyncEngine';
import { AlertService } from './AlertService';
import { toast } from 'sonner';

const store: Record<string, string> = {};
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store[k] ?? null,
  setItem: (k: string, v: string) => { store[k] = v; },
});
vi.stubGlobal('navigator', { onLine: true });

const item = { product_id: 'p1', quantity: 1, notes: null, option_ids: [], client_id: 'item-00000000-0000-0000-0000-000000000001' };
const base = { branchId: 'b1', addedBy: 'u1', addedByName: 'Ali', items: [item] };
const netErr = { message: 'TypeError: Failed to fetch' };

beforeEach(() => {
  calls.length = 0;
  for (const k of Object.keys(store)) delete store[k];
  server.rpc.mockImplementation(async (fn: string, args: any) => ({ data: fn === 'next_bill_number' ? '0042' : fn === 'open_table_bill' ? args.p_order_id : [], error: null }));
  server.insert.mockImplementation(async () => ({ error: null }));
});

describe('OfflineSyncEngine replay', () => {
  it('opens a dine-in bill on the server (which marks the table), then sends its items', async () => {
    OfflineSyncEngine.addToQueue({ ...base, orderId: 'order-1', newOrder: { id: 'order-1', table_id: 't5', order_type: 'dine-in', waiters: ['u1'] } });
    await OfflineSyncEngine.sync();
    expect(calls.map(c => c.slice(0, 2).join(':'))).toEqual(['rpc:open_table_bill', 'rpc:submit_order_items']);
    expect(calls[0][2]).toEqual({ p_branch_id: 'b1', p_table_id: 't5', p_order_id: 'order-1', p_waiters: ['u1'] });
    expect(calls[1][2].p_items[0].client_id).toBe(item.client_id);
    expect(OfflineSyncEngine.pendingCount()).toBe(0);
  });

  it('a bill replaying onto a table opened meanwhile goes on that bill, with the entries behind it, and is never dropped', async () => {
    OfflineSyncEngine.addToQueue({ ...base, orderId: 'order-off', newOrder: { id: 'order-off', table_id: 't5', order_type: 'dine-in' } });
    const second = OfflineSyncEngine.addToQueue({ ...base, orderId: 'order-off' });
    let seen: any = null;
    OfflineSyncEngine.onReplayed(second, e => { seen = e.orderId; });
    // The first entry is sent, the second is cut off: it waits, and later still goes on the joined bill.
    let n = 0;
    server.rpc.mockImplementation(async (fn: string) => fn === 'open_table_bill' ? { data: 'order-online', error: null }
      : ++n === 2 ? { data: null, error: netErr } : { data: [], error: null });
    await OfflineSyncEngine.sync();
    expect(OfflineSyncEngine.pendingCount()).toBe(1);
    await OfflineSyncEngine.sync();
    expect(calls.filter(c => c[1] === 'submit_order_items').map(c => c[2].p_order_id)).toEqual(['order-online', 'order-online', 'order-online']);
    expect(seen).toBe('order-online');                          // the print watch looks at the joined bill
    expect(OfflineSyncEngine.pendingCount()).toBe(0);
    expect(store['alnawras_offline_joined']).toBe('{}');        // forgotten once nothing waits for it

    calls.length = 0;
    server.rpc.mockImplementation(async (fn: string) => fn === 'open_table_bill' ? { data: 'order-online', error: null }
      : { data: null, error: { message: 'Fish is not available right now' } });
    OfflineSyncEngine.addToQueue({ ...base, orderId: 'order-off2', newOrder: { id: 'order-off2', table_id: 't5', order_type: 'dine-in' } });
    await OfflineSyncEngine.sync();
    expect(calls.some(c => c[1] === 'drop_empty_bill')).toBe(false);   // another device's bill
  });

  it('gets a takeaway bill number before inserting the bill', async () => {
    OfflineSyncEngine.addToQueue({ ...base, orderId: 'order-2', newOrder: { id: 'order-2', table_id: null, order_type: 'takeaway', bill_number: null } });
    await OfflineSyncEngine.sync();
    expect(calls[0]).toEqual(['rpc', 'next_bill_number', { p_branch_id: 'b1', p_order_type: 'takeaway' }]);
    expect(calls[1][2].bill_number).toBe('0042');
    expect(calls.some(c => c[0] === 'update')).toBe(false);
  });

  it('a retry that creates its own bill (the joined one was paid meanwhile) sends the later rounds there, not to the paid bill', async () => {
    // 1st pass: joins order-y, then the send is cut off.
    server.rpc.mockImplementation(async (fn: string) => fn === 'open_table_bill' ? { data: 'order-y', error: null } : { data: null, error: netErr });
    OfflineSyncEngine.addToQueue({ ...base, orderId: 'order-x', newOrder: { id: 'order-x', table_id: 't5', order_type: 'dine-in' } });
    OfflineSyncEngine.addToQueue({ ...base, orderId: 'order-x' });
    await OfflineSyncEngine.sync();
    expect(JSON.parse(store['alnawras_offline_joined'])).toEqual({ 'order-x': 'order-y' });
    // order-y is paid; the retry creates order-x itself.
    calls.length = 0;
    server.rpc.mockImplementation(async (fn: string, args: any) => ({ data: fn === 'open_table_bill' ? args.p_order_id : [], error: null }));
    await OfflineSyncEngine.sync();
    expect(calls.filter(c => c[1] === 'submit_order_items').map(c => c[2].p_order_id)).toEqual(['order-x', 'order-x']);
    expect(OfflineSyncEngine.pendingCount()).toBe(0);
  });

  it('carries on when a takeaway bill already exists (23505 from an earlier attempt)', async () => {
    server.insert.mockImplementation(async () => ({ error: { code: '23505', message: 'duplicate key' } }));
    OfflineSyncEngine.addToQueue({ ...base, orderId: 'order-3', newOrder: { id: 'order-3', table_id: null, order_type: 'takeaway', bill_number: '0007' } });
    await OfflineSyncEngine.sync();
    expect(calls.map(c => c[1])).toEqual(['orders', 'submit_order_items']);
    expect(OfflineSyncEngine.pendingCount()).toBe(0);
  });

  it('keeps the entry (and its bill number) on a network error, and later items for that bill wait behind it', async () => {
    OfflineSyncEngine.addToQueue({ ...base, orderId: 'order-4', newOrder: { id: 'order-4', table_id: null, order_type: 'takeaway' } });
    OfflineSyncEngine.addToQueue({ ...base, orderId: 'order-4' });
    server.insert.mockImplementation(async () => ({ error: netErr }));
    await OfflineSyncEngine.sync();
    expect(OfflineSyncEngine.pendingCount()).toBe(2);
    expect(calls.filter(c => c[1] === 'submit_order_items')).toHaveLength(0);
    expect(OfflineSyncEngine.queuedNewOrders()[0].bill_number).toBe('0042');

    calls.length = 0;
    server.insert.mockImplementation(async () => ({ error: null }));
    await OfflineSyncEngine.sync();
    expect(calls.filter(c => c[1] === 'next_bill_number')).toHaveLength(0); // number reused, not re-taken
    expect(calls.filter(c => c[1] === 'submit_order_items')).toHaveLength(2);
    expect(OfflineSyncEngine.pendingCount()).toBe(0);
  });

  it('drops a refused entry and removes the empty bill it just created', async () => {
    server.rpc.mockImplementation(async (fn: string, args: any) => fn === 'open_table_bill' ? { data: args.p_order_id, error: null }
      : { data: null, error: { message: 'Only 2 Mandi left' } });
    OfflineSyncEngine.addToQueue({ ...base, orderId: 'order-5', newOrder: { id: 'order-5', table_id: 't2', order_type: 'dine-in' } });
    await OfflineSyncEngine.sync();
    expect(calls[calls.length - 1]).toEqual(['rpc', 'drop_empty_bill', { p_branch_id: 'b1', p_order_id: 'order-5' }]);   // the server deletes it only if still empty (0076)
    expect(calls.some(c => c[0] === 'update')).toBe(false);
    expect(OfflineSyncEngine.pendingCount()).toBe(0);
  });

  it('still replays old entries that have no newOrder', async () => {
    store['alnawras_offline_queue'] = JSON.stringify([{ id: 'x', type: 'order_items', timestamp: '', orderId: 'order-6', ...base, items: [{ product_id: 'p1', quantity: 2, notes: null, option_ids: [] }] }]);
    await OfflineSyncEngine.sync();
    expect(calls.map(c => c[1])).toEqual(['submit_order_items']);
    expect(OfflineSyncEngine.pendingCount()).toBe(0);
  });

  it('a refused replay of lines the kitchen already printed raises a lasting alert listing them (not a toast)', async () => {
    server.rpc.mockImplementation(async () => ({ data: null, error: { message: 'Cannot add items to a bill that is not open' } }));
    OfflineSyncEngine.addToQueue({ ...base, orderId: 'order-7', items: [{ ...item, printed: true }], labels: { [item.client_id]: '2 x Fish' } });
    const id = JSON.parse(store['alnawras_offline_queue'])[0].id;
    vi.mocked(toast.error).mockClear();
    await OfflineSyncEngine.sync();
    expect(AlertService.isShowing(`not-on-bill-${id}`)).toBe(true);
    expect(vi.mocked(toast.error)).not.toHaveBeenCalled();
    expect(OfflineSyncEngine.pendingCount()).toBe(0);
  });

  it('a refused replay deletes the bill this send started even if it already existed (made online, or a late insert), when empty', async () => {
    server.rpc.mockImplementation(async (fn: string, args: any) => fn === 'open_table_bill' ? { data: args.p_order_id, error: null }
      : { data: null, error: { message: 'Fish is not available right now' } });
    OfflineSyncEngine.addToQueue({ ...base, orderId: 'order-8', newOrder: { id: 'order-8', table_id: 't3', order_type: 'dine-in' } });
    await OfflineSyncEngine.sync();
    expect(calls[calls.length - 1]).toEqual(['rpc', 'drop_empty_bill', { p_branch_id: 'b1', p_order_id: 'order-8' }]);
  });

  it('but not a bill this send did not start, and never with a separate check and delete', async () => {
    server.rpc.mockImplementation(async () => ({ data: null, error: { message: 'Fish is not available right now' } }));
    OfflineSyncEngine.addToQueue({ ...base, orderId: 'order-11' });
    await OfflineSyncEngine.sync();
    expect(calls.some(c => c[1] === 'drop_empty_bill' || c[0] === 'delete')).toBe(false);
  });

  it('a send cut off on the shop network says "Saved to the bill" when it lands', async () => {
    vi.mocked(toast.success).mockClear();
    OfflineSyncEngine.addToQueue({ ...base, orderId: 'order-12', direct: true });
    await OfflineSyncEngine.sync();
    expect(vi.mocked(toast.success).mock.calls[0][0]).toBe('Saved to the bill');
  });
});
