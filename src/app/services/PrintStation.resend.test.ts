/** Send again / station retry never prints a line twice at a station. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const rpc = vi.fn();
const rows = vi.fn();
vi.mock('../../lib/supabase', () => ({
  supabase: { rpc: (...a: any[]) => rpc(...a), from: () => ({ select: () => ({ in: () => rows() }) }) },
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }));
vi.mock('../controllers/PrinterController', () => ({
  reachablePrinters: () => here,
  activePrinters: () => [...here, ...away],
}));
const network = [
  { id: 'k', name: 'Kitchen', isActive: true, type: 'network', ipAddress: '10.0.0.1', stations: ['kitchen'] },
  { id: 'd', name: 'Drinks', isActive: true, type: 'network', ipAddress: '10.0.0.2', stations: ['juice'] },
];
let here: any[] = network, away: any[] = [];   // away: plugged into another tablet

import { toast } from 'sonner';
import { printClaimed, watchPrinting, notPrintedReason, notPrintedBody, offlineBanner, routeItems } from './PrintStation';
import { PrintService } from './PrintService';
import { AlertService } from './AlertService';

const sent: string[] = [];
let drinksUp = false;
beforeEach(() => {
  rpc.mockReset().mockResolvedValue({ data: null, error: null });
  sent.length = 0;
  vi.spyOn(PrintService, 'render').mockReturnValue(new Uint8Array());
  vi.spyOn(PrintService, 'sendToPrinter').mockImplementation(async j => {
    sent.push(j.printerIp);
    return { success: j.printerIp === '10.0.0.1' || drinksUp };
  });
});
afterEach(() => vi.useRealTimers());

const meal = (created_at: string) => ({
  id: 'item-meal-1', order_id: 'o1', created_at, product_name: 'Family Meal', quantity: 1, station: 'kitchen',
  modifiers: [{ optionId: 'lemon', optionName: 'Lemon Juice' }], option_stations: { lemon: 'juice' }, table_number: 5,
});
const calls = (name: string) => rpc.mock.calls.filter(c => c[0] === name).map(c => c[1]);

describe('print station', () => {
  it('prints the kitchen half of a meal once while its drinks ticket fails, is retried and sent again', async () => {
    drinksUp = false;
    await printClaimed('A', [meal('t1')], []);                   // first send: kitchen ok, drinks down
    expect(calls('release_print_jobs')[0]).toMatchObject({ p_item_ids: ['item-meal-1'], p_error: 'The drinks printer did not get it' });
    expect(calls('confirm_print_jobs')).toEqual([]);
    for (const t of ['t2', 't3', 't4', 't5']) await printClaimed('A', [meal(t)], []);   // station retries / Send again (same id)
    drinksUp = true;                                             // drinks printer back
    await printClaimed('A', [meal('t6')], []);
    expect(sent.filter(ip => ip === '10.0.0.1')).toHaveLength(1);   // kitchen printed it once
    expect(sent.filter(ip => ip === '10.0.0.2')).toHaveLength(6);   // drinks tried each time, printed the last
    expect(calls('confirm_print_jobs')).toEqual([{ p_branch_id: 'A', p_item_ids: ['item-meal-1'] }]);
  });

  it('a line split before it printed (0067: item-a 2, item-b 1) prints 3 once per station, and the retry only the missing station', async () => {
    drinksUp = false;
    const fmt = vi.spyOn(PrintService, 'formatKitchenTicket');
    const lines = [{ ...meal('s1'), id: 'item-a', quantity: 2 }, { ...meal('s1'), id: 'item-b', quantity: 1 }];
    const qty = (station: string) => fmt.mock.calls.filter(c => c[2] === station).map(c => (c[1] as any[]).map(l => [l.quantity, l.ids]));
    await printClaimed('A', lines, []);                                 // kitchen ok, drinks down
    expect(qty('kitchen')).toEqual([[[3, ['item-a', 'item-b']]]]);
    expect(calls('release_print_jobs')).toEqual([{ p_branch_id: 'A', p_item_ids: ['item-a', 'item-b'], p_cancel_ids: [], p_error: 'The drinks printer did not get it' }]);
    fmt.mockClear(); rpc.mockClear(); drinksUp = true;
    await printClaimed('A', lines, []);                                 // retry: the kitchen has both
    expect(qty('kitchen')).toEqual([]);
    expect(qty('juice')).toEqual([[[3, ['item-a', 'item-b']]]]);
    expect(calls('confirm_print_jobs')).toEqual([{ p_branch_id: 'A', p_item_ids: ['item-a', 'item-b'] }]);
    // (a line half printed like this cannot be split any more: 0074)
  });

  it('leaves a printed line out before merging, so only the unprinted quantity prints', () => {
    const tea = (id: string, quantity: number) => ({ id, product_name: 'Tea', quantity, station: 'juice', modifiers: [] });
    const r = routeItems([tea('a', 2), tea('b', 1)], (station, id) => station === 'juice' && id === 'a');
    expect(r.get('juice')!.map(l => [l.quantity, l.ids])).toEqual([[1, ['b']]]);
  });

  it('names every station that did not get an item', () => {
    expect(notPrintedReason(['kitchen', 'juice', 'juice'])).toBe('The kitchen and drinks printers did not get it');
    expect(notPrintedReason(['kitchen', 'juice', 'shawarma'])).toBe('The kitchen, drinks and shawarma printers did not get it');
    expect(notPrintedReason(['bar'])).toBe('The bar printer did not get it');
  });

  it('confirms without printing an item every station already printed (a lost confirm)', async () => {
    drinksUp = true;
    const item = { ...meal('t1'), id: 'item-meal-2' };
    await printClaimed('A', [item], []);
    sent.length = 0;
    await printClaimed('A', [{ ...item, created_at: 't2' }], []);    // claim ran out and came back
    expect(sent).toEqual([]);
    expect(calls('confirm_print_jobs').map(c => c.p_item_ids)).toEqual([['item-meal-2'], ['item-meal-2']]);
  });
});

describe('a USB printer plugged into another tablet', () => {
  const usb = { id: 'u', name: 'Shawarma', isActive: true, type: 'usb', usbPath: 'usb:04b8:0202', stations: ['shawarma'] };
  const wrap = { id: 'wrap-1', order_id: 'o2', created_at: 'w1', product_name: 'Wrap', quantity: 1, station: 'shawarma', table_number: 5 };
  beforeEach(() => { away = [usb]; vi.mocked(toast.error).mockClear(); });
  afterEach(() => { here = network; away = []; });

  it('its ticket prints at the cashier with the banner', async () => {
    here = [{ ...network[0], stations: ['cashier'] }];
    await printClaimed('A', [wrap], []);
    expect(sent).toEqual(['10.0.0.1']);
    expect(vi.mocked(PrintService.render).mock.lastCall![0][0]).toMatchObject({ text: offlineBanner('shawarma') });
    expect(calls('confirm_print_jobs')).toEqual([{ p_branch_id: 'A', p_item_ids: ['wrap-1'] }]);
  });

  it('with no cashier printer its ticket and its cancel go back, unconfirmed, and the station says why', async () => {
    await printClaimed('A', [{ ...wrap, id: 'wrap-2' }], [{ ...wrap, id: 'wrap-3' }]);
    expect(sent).toEqual([]);
    expect(calls('confirm_print_jobs')).toEqual([]);
    expect(calls('release_print_jobs')).toEqual([{ p_branch_id: 'A', p_item_ids: ['wrap-2'], p_cancel_ids: ['wrap-3'], p_error: 'The shawarma printer did not get it' }]);
    expect(toast.error).toHaveBeenCalledWith('Shawarma printer is plugged into another tablet', { id: 'print-elsewhere-shawarma' });
  });
});

describe('NOT PRINTED alert', () => {
  it('sends again once however many times Send again is tapped', async () => {
    vi.useFakeTimers();
    rows.mockResolvedValue({ data: [{ id: 'x1', printed_at: null, print_error: 'The drinks printer did not get it', product_name: 'Fish', quantity: 1 }], error: null });
    rpc.mockResolvedValue({ data: { removed: ['x1'], bill_dropped: false }, error: null });
    const push = vi.spyOn(AlertService, 'push');
    const resend = vi.fn().mockResolvedValue({ success: true });
    watchPrinting({ branchId: 'A', orderId: 'o1', ids: ['x1'], label: 'TABLE 5', dropEmptyBill: false, resend });
    await vi.advanceTimersByTimeAsync(2600);
    expect(push).toHaveBeenCalledTimes(1);
    expect(push.mock.calls[0][0].body).toMatch(/^The drinks printer did not get it, so it was taken off the bill:\n1 x Fish/);
    expect(push.mock.calls[0][0].body).not.toMatch(/kitchen does not have/i);
    const run = push.mock.calls[0][0].action!.run;
    run(); run(); run(); run();
    await vi.advanceTimersByTimeAsync(0);
    expect(resend).toHaveBeenCalledTimes(1);
    expect(resend).toHaveBeenCalledWith(['x1'], false);
  });
});

describe('NOT PRINTED alert body', () => {
  it('lists each item under the reason it was not printed', () => {
    expect(notPrintedBody([
      { name: '1 x Fish', reason: 'The kitchen printer did not get it' },
      { name: '2 x Juice', reason: 'The drinks printer did not get it' },
      { name: '1 x Rice', reason: 'The kitchen printer did not get it' },
    ])).toBe('The kitchen printer did not get it, so it was taken off the bill:\n1 x Fish\n1 x Rice\n\n'
      + 'The drinks printer did not get it, so it was taken off the bill:\n2 x Juice\nCheck the printer, then press Send again.');
    expect(notPrintedBody([{ name: '1 x Fish', reason: '' }]))
      .toBe('The cashier tablet did not print it. The kitchen does not have it, so it was taken off the bill:\n1 x Fish\nCheck the cashier tablet (Print station on), then press Send again.');
  });
});
