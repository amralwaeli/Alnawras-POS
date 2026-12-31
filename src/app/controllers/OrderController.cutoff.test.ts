/** Faster backup printing: a send with no answer by the cutoff is queued and printed over the shop network, once. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const rpc = vi.fn();
const db: any[] = [];
let savedBill: () => Promise<any> = async () => ({ data: null });
vi.mock('../../lib/supabase', () => ({
  supabase: {
    rpc: (...a: any[]) => rpc(...a),
    from: (table: string) => ({
      insert: (row: any) => { db.push(['insert', table, row]); return Promise.resolve({ error: null }); },
      update: (vals: any) => ({ eq: async (_c: string, id: string) => { db.push(['update', table, vals, id]); return { error: null }; } }),
      delete: () => ({ eq: async () => ({ error: null }) }),
      select: () => ({ eq: () => ({ single: () => savedBill() }) }),
    }),
  },
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }));
import { toast } from 'sonner';
let native = true;
vi.mock('../../lib/platform', () => ({ isNativeApp: () => native }));
let list: { here: any[]; branch: any[] } | null = null;         // null: the one network printer
vi.mock('./PrinterController', () => ({
  reachablePrinters: () => list?.here ?? printers,
  activePrinters: () => list?.branch ?? printers,
}));
vi.mock('../services/PrintStation', () => ({ watchPrinting: vi.fn() }));
vi.mock('../services/PrintService', () => ({
  PrintService: { sendToPrinter: vi.fn(), render: () => new Uint8Array(), formatKitchenTicket: () => [], ticketLabel: () => '' },
}));
const store: Record<string, string> = {};
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => { store[k] = v; }, removeItem: (k: string) => { delete store[k]; },
});
vi.stubGlobal('navigator', { onLine: true });

import { OrderController, SEND_CUTOFF_MS, SERVER_MARGIN_MS, sendCutoff } from './OrderController';
import { OfflineSyncEngine, withCutoff, isLateError, isNetworkError, measureServerClock } from '../services/OfflineSyncEngine';
import { PrintService } from '../services/PrintService';
import { watchPrinting } from '../services/PrintStation';

const printers = [{ id: 'k', isActive: true, type: 'network', ipAddress: '10.0.0.1', stations: ['kitchen'] }];
const queue = () => JSON.parse(store['alnawras_offline_queue'] || '[]');
const sends = () => rpc.mock.calls.filter(c => c[0] === 'submit_order_items').map(c => c[1]);
const items = [{ productId: 'fish', productName: 'Fish', quantity: 1, price: 20, station: 'kitchen' as const }, { productId: 'rice', productName: 'Rice', quantity: 2, price: 5, station: 'kitchen' as const }];
const order = (extra: any = {}) => OrderController.submitOrder({
  branchId: 'b1', orderType: 'dine-in', table: { id: 't1', number: 5 }, existingOrderId: 'order-1', items, addedBy: 'w1', addedByName: 'Ali', ...extra,
});
const flush = () => vi.advanceTimersByTimeAsync(0);
let serverAhead = 0;                                            // server clock minus this device's
// The server: answers the clock reading; `submit` decides how a send answers.
let submit: (args: any) => any;
const answer = (v: any) => Promise.resolve(v);
const serve = () => rpc.mockImplementation((fn: string, args: any) =>
  fn === 'server_time_ms' ? answer({ data: Date.now() + serverAhead, error: null })
  : fn === 'submit_order_items' ? submit(args)
  : fn === 'open_table_bill' ? answer({ data: args.p_order_id, error: null })
  : answer({ data: '0042', error: null }));

beforeEach(async () => {
  vi.useFakeTimers();
  native = true;
  list = null;
  serverAhead = 0;
  db.length = 0;
  for (const k of Object.keys(store)) delete store[k];
  store['alnawras_lan_ok_at'] = String(Date.now());           // this app printed on the shop network lately
  rpc.mockReset();
  submit = () => answer({ data: [], error: null });
  serve();
  await measureServerClock();
  rpc.mockClear();
  vi.mocked(PrintService.sendToPrinter).mockReset().mockResolvedValue({ success: true });
  vi.mocked(watchPrinting).mockReset();
  savedBill = async () => ({ data: null });
});
afterEach(() => vi.useRealTimers());

describe('withCutoff / isLateError', () => {
  it('passes an answer before the cutoff, gives an "offline" TypeError at it, and does nothing without one', async () => {
    const now = Date.now();
    await expect(withCutoff(Promise.resolve(1), now + 3000)).resolves.toBe(1);
    const seen = withCutoff(new Promise(r => setTimeout(() => r(2), 5000)), now + 3000).catch(e => e);
    await vi.advanceTimersByTimeAsync(3000);
    const err = await seen;
    expect(err).toBeInstanceOf(TypeError);
    expect(isNetworkError(err)).toBe(true);
    const none = withCutoff(new Promise(r => setTimeout(() => r(3), 5000)), null);
    await vi.advanceTimersByTimeAsync(5000);
    await expect(none).resolves.toBe(3);
  });
  it('knows the server\'s "too late" refusal', () => {
    expect(isLateError({ message: 'Sent too late (server_ms=1700000000000)' })).toBe(true);
    expect(isLateError({ message: 'Fish is not available right now' })).toBe(false);
  });
});

describe('who gets the cutoff', () => {
  // First: the printer check runs at most every 10 minutes per app session.
  it('a phone not known on the shop network waits as before, and checks the printer with an empty connection', async () => {
    delete store['alnawras_lan_ok_at'];
    expect(sendCutoff(printers)).toBeNull();
    await flush();
    expect(vi.mocked(PrintService.sendToPrinter).mock.calls[0][0].bytes).toHaveLength(0);   // prints nothing
    expect(sendCutoff(printers)).not.toBeNull();                 // the printer answered
  });

  it('only the app, on the printers\' network, with a fresh server clock', async () => {
    expect(sendCutoff(printers)).not.toBeNull();
    expect(sendCutoff([])).toBeNull();
    native = false;
    expect(sendCutoff(printers)).toBeNull();                    // a browser never prints directly
    native = true;
    await vi.advanceTimersByTimeAsync(61 * 60_000);             // clock reading and LAN check both an hour old
    expect(sendCutoff(printers)).toBeNull();
  });

  it('a clock not measured yet: no cutoff, and it is measured', async () => {
    await vi.advanceTimersByTimeAsync(61 * 60_000);
    store['alnawras_lan_ok_at'] = String(Date.now());
    expect(sendCutoff(printers)).toBeNull();
    expect(rpc.mock.calls.some(c => c[0] === 'server_time_ms')).toBe(true);
    await flush();
    expect(sendCutoff(printers)).not.toBeNull();
  });

  it('the deadline is on the server clock, however fast this device\'s clock is', async () => {
    serverAhead = -60_000;                                      // this device is a minute fast
    await measureServerClock();
    const cut = sendCutoff(printers)!;
    expect(cut.deadline).toBe(cut.at - SERVER_MARGIN_MS - 60_000);
  });

  it('a jump of this device clock, or a sleep (performance.now() paused), does not move the deadline: the clock is read again', async () => {
    const before = sendCutoff(printers)!;
    vi.setSystemTime(Date.now() + 60_000);                      // the wall clock moved, performance.now() did not
    store['alnawras_lan_ok_at'] = String(Date.now());
    rpc.mockClear();
    expect(sendCutoff(printers)).toBeNull();                    // the reading is not trusted any more
    expect(rpc.mock.calls.some(c => c[0] === 'server_time_ms')).toBe(true);
    await flush();
    const after = sendCutoff(printers)!;                        // read again: on the (fake) server clock = wall clock
    expect(after.deadline).toBe(after.at - SERVER_MARGIN_MS);
    expect(before.deadline).toBe(before.at - SERVER_MARGIN_MS);
  });

  it('a send refused as late reads the server clock again', async () => {
    submit = args => answer(args.p_deadline_ms ? { data: null, error: { message: 'Sent too late (server_ms=1)' } } : { data: [], error: null });
    rpc.mockClear();
    await order();
    expect(rpc.mock.calls.some(c => c[0] === 'server_time_ms')).toBe(true);
  });

  it('a clock reading with a slow answer is not used', async () => {
    await vi.advanceTimersByTimeAsync(61 * 60_000);
    rpc.mockImplementation(() => new Promise(r => setTimeout(() => r({ data: Date.now(), error: null }), 1500)));
    const m = measureServerClock();
    await vi.advanceTimersByTimeAsync(1500);
    await m;
    store['alnawras_lan_ok_at'] = String(Date.now());
    serve();
    expect(sendCutoff(printers)).toBeNull();
  });
});

describe('send with no answer by the cutoff', () => {
  it('slow success after the cutoff: sent once, queued with the same ids, printed once here, replayed as printed', async () => {
    let fetches = 0;
    let late!: (v: any) => void;
    const slow = new Promise(r => { late = r; });
    // The query builder is lazy: every .then() would send it again.
    submit = args => args.p_deadline_ms ? { then: (ok: any, no: any) => { fetches++; return slow.then(ok, no); } } : answer({ data: [], error: null });
    const start = Date.now();
    const res = order();
    await vi.advanceTimersByTimeAsync(SEND_CUTOFF_MS);
    expect((await res).success).toBe(true);
    await flush();
    const [first, replay] = sends();
    expect(first.p_deadline_ms).toBe(start + SEND_CUTOFF_MS - SERVER_MARGIN_MS);
    expect(vi.mocked(PrintService.sendToPrinter)).toHaveBeenCalledTimes(1);   // one kitchen ticket
    expect(replay.p_deadline_ms).toBeUndefined();
    expect(replay.p_items.map((i: any) => i.client_id)).toEqual(first.p_items.map((i: any) => i.client_id));
    expect(replay.p_items.every((i: any) => i.printed === true)).toBe(true);   // saved printed, or marked printed (0076 test)
    expect(queue()).toEqual([]);
    expect(vi.mocked(watchPrinting)).not.toHaveBeenCalled();     // every line printed here: nothing for the station
    late({ data: [], error: null });
    await flush();
    expect(fetches).toBe(1);                                    // the slow send went out once
    expect(vi.mocked(PrintService.sendToPrinter)).toHaveBeenCalledTimes(1);
  });

  it('on 4G: the network print fails, the UI is not held, the replay leaves the lines to the station and watches them', async () => {
    submit = args => args.p_deadline_ms ? new Promise(() => {}) : answer({ data: null, error: { message: 'TypeError: Failed to fetch' } });
    vi.mocked(PrintService.sendToPrinter).mockImplementation(() => new Promise(r => setTimeout(() => r({ success: false }), 10_000)));
    const res = order();
    await vi.advanceTimersByTimeAsync(SEND_CUTOFF_MS);
    expect((await res).success).toBe(true);                     // answered at the cutoff, not after the print
    await vi.advanceTimersByTimeAsync(10_000);
    expect(queue()).toHaveLength(1);                            // server still unreachable: stays queued
    expect(queue()[0].items.some((i: any) => i.printed)).toBe(false);
    expect(sendCutoff(printers)).toBeNull();                    // not on the shop network any more
    submit = () => answer({ data: [], error: null });
    await OfflineSyncEngine.sync();
    expect(queue()).toEqual([]);
    expect(vi.mocked(watchPrinting).mock.calls[0][0]).toMatchObject({ orderId: 'order-1', ids: sends()[0].p_items.map((i: any) => i.client_id) });
  });

  it('a "too late" refusal goes the offline way at once', async () => {
    submit = args => answer(args.p_deadline_ms ? { data: null, error: { message: 'Sent too late (server_ms=1)' } } : { data: [], error: null });
    expect((await order()).success).toBe(true);
    await flush();
    expect(sends()[1].p_items.every((i: any) => i.printed)).toBe(true);
  });

  it('a bill created in time whose items were cut off is queued with its row: the replay opens the same bill, the ticket has the number', async () => {
    let fetches = 0;
    submit = args => args.p_deadline_ms ? { then: () => { fetches++; return new Promise(() => {}); } } : answer({ data: [], error: null });
    const res = order({ existingOrderId: null, orderType: 'takeaway', table: null, customerName: 'Sara' });
    await vi.advanceTimersByTimeAsync(SEND_CUTOFF_MS);
    const out = await res;
    expect(out.data).toMatchObject({ billNumber: '0042', customerName: 'Sara' });
    await flush();
    expect(fetches).toBe(1);
    expect(db.filter(d => d[0] === 'insert').map(d => d[2].id)).toEqual([out.data!.id, out.data!.id]);   // the replay's insert: 23505 on the server
    expect(queue()).toEqual([]);

    db.length = 0;
    submit = args => args.p_deadline_ms ? new Promise(() => {}) : answer({ data: [], error: null });
    const dine = order({ existingOrderId: null, table: { id: 't7', number: 7 } });
    await vi.advanceTimersByTimeAsync(SEND_CUTOFF_MS);
    await dine;
    await flush();
    // The server marks the table when it opens the bill (0080): no separate update; the replay gets the same bill.
    const opens = rpc.mock.calls.filter(c => c[0] === 'open_table_bill').map(c => c[1]);
    expect(opens).toHaveLength(2);
    expect(opens[0]).toEqual({ p_branch_id: 'b1', p_table_id: 't7', p_order_id: (await dine).data!.id, p_waiters: [] });
    expect(opens[1]).toEqual(opens[0]);
    expect(db).toEqual([]);
  });

  it('a first send onto a table another device just opened goes on that bill, and a refused one does not drop it', async () => {
    rpc.mockImplementation((fn: string, args: any) => fn === 'open_table_bill' ? answer({ data: 'order-other', error: null })
      : fn === 'submit_order_items' ? answer({ data: [], error: null }) : answer({ data: Date.now(), error: null }));
    savedBill = async () => ({ data: null });
    const out = await order({ existingOrderId: null, table: { id: 't8', number: 8 } });
    expect(out.data!.id).toBe('order-other');
    expect(sends()[0].p_order_id).toBe('order-other');
    expect(db).toEqual([]);                                     // no insert, no table update from the device

    rpc.mockImplementation((fn: string) => fn === 'open_table_bill' ? answer({ data: 'order-other', error: null })
      : fn === 'submit_order_items' ? answer({ data: null, error: { message: 'Fish is not available right now' } }) : answer({ data: null, error: null }));
    expect((await order({ existingOrderId: null, table: { id: 't8', number: 8 } })).success).toBe(false);
    expect(rpc.mock.calls.some(c => c[0] === 'drop_empty_bill')).toBe(false);
  });

  it('a refused first send drops the bill it opened through drop_empty_bill, never a raw delete', async () => {
    rpc.mockImplementation((fn: string, args: any) => fn === 'open_table_bill' ? answer({ data: args.p_order_id, error: null })
      : fn === 'submit_order_items' ? answer({ data: null, error: { message: 'Fish is not available right now' } }) : answer({ data: null, error: null }));
    expect((await order({ existingOrderId: null, table: { id: 't9', number: 9 } })).success).toBe(false);
    const opened = rpc.mock.calls.find(c => c[0] === 'open_table_bill')![1].p_order_id;
    expect(rpc.mock.calls.find(c => c[0] === 'drop_empty_bill')![1]).toEqual({ p_branch_id: 'b1', p_order_id: opened });
  });
});

describe('offline print, then replay', () => {
  it('a replay that starts while the bill is printing waits for it, so it carries the printed marks', async () => {
    let done!: () => void;
    OfflineSyncEngine.addToQueue({ orderId: 'order-9', branchId: 'b1', addedBy: 'w1', addedByName: 'Ali',
      items: [{ product_id: 'fish', quantity: 1, notes: null, option_ids: [], client_id: 'item-9' }] });
    const printing = OfflineSyncEngine.afterPrint('order-9', new Promise<void>(r => { done = r; }));
    await OfflineSyncEngine.sync();                             // e.g. the 60 s timer or "online"
    expect(sends()).toEqual([]);
    OfflineSyncEngine.markPrinted('order-9', ['item-9']);
    done();
    await printing;
    expect(sends()).toHaveLength(1);
    expect(sends()[0].p_items[0].printed).toBe(true);
    expect(queue()).toEqual([]);
  });

  it('a pass that started before the print finished still sends the printed marks', async () => {
    let first!: (v: any) => void;
    submit = () => new Promise(r => { first = r; });
    OfflineSyncEngine.addToQueue({ orderId: 'order-a', branchId: 'b1', addedBy: 'w1', addedByName: 'Ali', items: [] });
    OfflineSyncEngine.addToQueue({ orderId: 'order-b', branchId: 'b1', addedBy: 'w1', addedByName: 'Ali',
      items: [{ product_id: 'fish', quantity: 1, notes: null, option_ids: [], client_id: 'item-b' }] });
    let done!: () => void;
    const printing = OfflineSyncEngine.afterPrint('order-b', new Promise<void>(r => { done = r; }));
    const pass = OfflineSyncEngine.sync();                      // its snapshot has order-b unmarked
    OfflineSyncEngine.markPrinted('order-b', ['item-b']);
    done();
    await flush();
    submit = () => answer({ data: [], error: null });
    first({ data: [], error: null });
    await pass; await printing;
    expect(sends().find(s => s.p_order_id === 'order-b')!.p_items[0].printed).toBe(true);
  });

  it('a send queued while a replay is running is not lost', async () => {
    let next!: (v: any) => void;
    submit = () => new Promise(r => { next = r; });
    OfflineSyncEngine.addToQueue({ orderId: 'order-a', branchId: 'b1', addedBy: 'w1', addedByName: 'Ali', items: [] });
    const running = OfflineSyncEngine.sync();
    OfflineSyncEngine.addToQueue({ orderId: 'order-b', branchId: 'b1', addedBy: 'w1', addedByName: 'Ali', items: [] });
    void OfflineSyncEngine.sync();                              // asks for one more pass
    next({ data: [], error: null });
    await flush();
    next({ data: [], error: null });
    await running;
    expect(sends().map(s => s.p_order_id)).toEqual(['order-a', 'order-b']);
    expect(queue()).toEqual([]);
  });
});

describe('after the order is saved', () => {
  it('a slow or empty reload of the bill still reports success, with the order as this device knows it', async () => {
    submit = () => answer({ data: [{ id: 'item-s1', product_id: 'fish', product_name: 'Fish', quantity: 1, price: 20, station: 'kitchen' }], error: null });
    savedBill = () => new Promise(() => {});                    // the reload never answers
    const res = order();
    await vi.advanceTimersByTimeAsync(1500);
    const out = await res;
    expect(out.success).toBe(true);
    expect(out.data).toMatchObject({ id: 'order-1', tableNumber: 5, items: [{ id: 'item-s1', productName: 'Fish' }] });
    expect(queue()).toEqual([]);                                // saved: nothing queued
    expect(vi.mocked(watchPrinting)).toHaveBeenCalledTimes(1);  // and watched as online

    savedBill = async () => ({ data: null });                   // the reload answers nothing
    expect((await order()).success).toBe(true);
  });

  it('without a cutoff (e.g. a browser, QR ordering) it waits for the real bill', async () => {
    native = false;
    submit = () => answer({ data: [], error: null });
    let loaded!: (v: any) => void;
    savedBill = () => new Promise(r => { loaded = r; });
    let done = false;
    const res = order().then(r => { done = true; return r; });
    await vi.advanceTimersByTimeAsync(5000);
    expect(done).toBe(false);
    loaded({ data: { id: 'order-1', table_number: 5, order_items: [], total: 99 } });
    expect((await res).success).toBe(true);
  });
});

describe('what the waiter is told', () => {
  it('"Printed directly" only for a send cut off on the shop network, with the id the "Saved to the bill" of the replay replaces', async () => {
    submit = args => args.p_deadline_ms ? new Promise(() => {}) : answer({ data: null, error: { message: 'TypeError: Failed to fetch' } });
    vi.mocked(toast.success).mockClear();
    const res = order();
    await vi.advanceTimersByTimeAsync(SEND_CUTOFF_MS);
    await res; await flush();
    expect(vi.mocked(toast.success).mock.calls).toContainEqual(['Printed directly — saving to the bill…', { id: 'direct-order-1' }]);

    native = false;                                             // no cutoff: the plain offline path
    for (const k of Object.keys(store)) if (k === 'alnawras_offline_queue') delete store[k];
    submit = () => answer({ data: null, error: { message: 'TypeError: Failed to fetch' } });
    vi.mocked(toast.success).mockClear();
    await order(); await flush();
    expect(vi.mocked(toast.success).mock.calls.some(c => /Printed directly/.test(String(c[0])))).toBe(false);
  });
});

describe('USB printers', () => {
  const usb = { id: 'u', isActive: true, type: 'usb', ipAddress: 'usb:04b8:0202', stations: ['kitchen'] };

  it('one plugged into another tablet: this device still watches that its order printed', async () => {
    list = { here: [], branch: [usb] };
    expect((await order()).success).toBe(true);
    expect(watchPrinting).toHaveBeenCalledTimes(1);
    expect(PrintService.sendToPrinter).not.toHaveBeenCalled();
  });

  it('the same for a send made offline, once its replay reached the server', async () => {
    list = { here: [], branch: [usb] };
    submit = () => Promise.reject(new TypeError('Failed to fetch'));
    expect((await order()).success).toBe(true);
    await flush();
    expect(watchPrinting).not.toHaveBeenCalled();
    submit = () => answer({ data: [], error: null });
    await OfflineSyncEngine.sync();
    expect(watchPrinting).toHaveBeenCalledTimes(1);
    expect(vi.mocked(watchPrinting).mock.calls[0][0].ids).toHaveLength(2);
  });

  it('an offline print on one marks the lines printed, but says nothing about the shop network', async () => {
    list = { here: [usb, { ...printers[0], stations: ['juice'] }], branch: [] };
    list.branch = list.here;
    delete store['alnawras_lan_ok_at'];
    vi.mocked(PrintService.sendToPrinter).mockImplementation(async (j: any) => ({ success: j.printerIp === usb.ipAddress }));
    submit = () => Promise.reject(new TypeError('Failed to fetch'));
    expect((await order()).success).toBe(true);
    await flush();
    expect(queue()[0].items.every((i: any) => i.printed)).toBe(true);
    expect(store['alnawras_lan_ok_at']).toBeUndefined();
  });
});
