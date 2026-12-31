/** Instant pickup: a realtime change wakes the station within 300 ms; a wake during a round runs one more round, never two at once. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const rpc = vi.fn();
const from = vi.fn();
const channels: string[] = [];
vi.mock('../../lib/supabase', () => ({
  supabase: {
    rpc: (...a: any[]) => rpc(...a),
    from: () => ({ select: () => ({ in: () => from() }) }),
    channel: (name: string) => { channels.push(name); const c: any = { on: () => c, subscribe: () => c, name }; return c; },
    removeChannel: async (c: any) => { channels.splice(channels.indexOf(c.name), 1); },
  },
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }));
vi.mock('../../lib/platform', () => ({ isNativeApp: () => true }));
vi.mock('../controllers/PrinterController', () => ({
  reachablePrinters: () => printers,
  activePrinters: () => printers,
}));
const printers = [{ id: 'k', name: 'Kitchen', isActive: true, type: 'network', ipAddress: '10.0.0.1', stations: ['kitchen'] }];
vi.mock('./PrintService', () => ({
  keepStationRunning: async () => {},
  PrintService: { render: () => new Uint8Array(), formatKitchenTicket: (_l: any, lines: any[]) => lines, formatCancelTicket: () => [], sendToPrinter: vi.fn() },
}));
vi.stubGlobal('localStorage', { getItem: () => '1', setItem: () => {}, removeItem: () => {} });
vi.stubGlobal('navigator', { onLine: true });
vi.stubGlobal('window', { addEventListener: () => {}, removeEventListener: () => {} });

import { needsStation, wakePrintStation, startPrintStation, stopPrintStation, setStaffFeed, printClaimed, printWorkPending, watchPrinting } from './PrintStation';
import { PrintService } from './PrintService';

const item = (id: string) => ({ id, order_id: 'o1', created_at: id, product_name: 'Fish', quantity: 1, station: 'kitchen', table_number: 5 });

describe('needsStation', () => {
  it('wakes on a new unclaimed item or a cancel of a printed one, not on the station\'s own claim/confirm', () => {
    expect(needsStation({ id: 'i', status: 'pending' })).toBe(true);
    expect(needsStation({ id: 'i', status: 'pending', print_claimed_at: 't' })).toBe(false);
    expect(needsStation({ id: 'i', status: 'pending', printed_at: 't' })).toBe(false);
    expect(needsStation({ id: 'i', status: 'cancelled', printed_at: 't' })).toBe(true);
    expect(needsStation({ id: 'i', status: 'cancelled', printed_at: 't', cancel_printed_at: 't' })).toBe(false);
    expect(needsStation({ id: 'i', status: 'cancelled' })).toBe(false);  // never printed: nothing to cancel
    expect(needsStation({})).toBe(false);                                // DELETE: payload.new is {}
    expect(needsStation(undefined)).toBe(false);
  });
});

describe('instant pickup', () => {
  let queue: any[][];
  let inFlight = 0, maxInFlight = 0;
  beforeEach(() => {
    vi.useFakeTimers();
    channels.length = 0;
    queue = [];
    inFlight = maxInFlight = 0;
    rpc.mockReset().mockImplementation(async (fn: string) => {
      if (fn !== 'claim_print_jobs') return { data: null, error: null };
      inFlight++; maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise(r => setTimeout(r, 1000));                          // a slow claim: the round is still running
      inFlight--;
      return { data: { items: queue.shift() ?? [], cancels: [] }, error: null };
    });
    vi.mocked(PrintService.sendToPrinter).mockReset().mockResolvedValue({ success: true });
  });
  afterEach(() => { stopPrintStation(); setStaffFeed(null); vi.useRealTimers(); });

  const claims = () => rpc.mock.calls.filter(c => c[0] === 'claim_print_jobs').length;

  it('rides on the staff feed when it is live, and listens itself only while it is not (PIN pad)', async () => {
    setStaffFeed('A');
    startPrintStation('A');
    expect(channels).toEqual([]);
    setStaffFeed(null);
    expect(channels).toHaveLength(1);
    setStaffFeed('A');
    expect(channels).toEqual([]);
    setStaffFeed(null);
    const again = channels[0];
    setStaffFeed('A'); setStaffFeed(null);
    expect(channels[0]).not.toBe(again);                   // a new topic each time, never a closing channel's
    await vi.advanceTimersByTimeAsync(2000);               // let its first round finish
  });

  it('a wake during a running round queues exactly one more round, and nothing prints twice', async () => {
    setStaffFeed('A');
    queue.push([item('i1')]);
    startPrintStation('A');                                // round 1 starts at once (claim in flight)
    queue.push([item('i2')]);
    for (let n = 0; n < 5; n++) wakePrintStation('A');      // several realtime events arrive during round 1
    await vi.advanceTimersByTimeAsync(300);                // debounced: one wake, and round 1 is still busy
    expect(claims()).toBe(1);
    wakePrintStation('A');
    await vi.advanceTimersByTimeAsync(5000);
    expect(maxInFlight).toBe(1);                           // never two rounds at once
    expect(claims()).toBe(2);                              // the wakes became exactly one follow-up round
    const printed = vi.mocked(PrintService.sendToPrinter).mock.calls.length;
    expect(printed).toBe(2);                               // i1 once, i2 once
    expect(rpc.mock.calls.filter(c => c[0] === 'confirm_print_jobs').map(c => c[1].p_item_ids)).toEqual([['i1'], ['i2']]);
  });

  it('printWorkPending: an update reload waits while a round runs, not between rounds', async () => {
    expect(printWorkPending()).toBe(false);
    startPrintStation('A');
    expect(printWorkPending()).toBe(true);                 // claimed: a cancel claimed now has no lease
    await vi.advanceTimersByTimeAsync(2000);
    expect(printWorkPending()).toBe(false);
  });

  it('printWorkPending: also until a send is known to be printed', async () => {
    from.mockResolvedValueOnce({ data: [{ id: 'i1', printed_at: null }], error: null })
      .mockResolvedValueOnce({ data: [{ id: 'i1', printed_at: 't' }], error: null });
    watchPrinting({ branchId: 'A', orderId: 'o1', ids: ['i1'], label: 'Table 5', dropEmptyBill: false, resend: vi.fn() });
    await vi.advanceTimersByTimeAsync(3000);
    expect(printWorkPending()).toBe(true);                 // checked once, not printed yet
    await vi.advanceTimersByTimeAsync(3000);
    expect(printWorkPending()).toBe(false);
  });

  it('printWorkPending: a check that throws ends the watch, so the till can still update', async () => {
    const timers = vi.spyOn(globalThis, 'setTimeout');
    from.mockRejectedValueOnce(new Error('broken answer'));
    watchPrinting({ branchId: 'A', orderId: 'o1', ids: ['i1'], label: 'Table 5', dropEmptyBill: false, resend: vi.fn() });
    const firstCheck = timers.mock.calls[0][0] as () => Promise<void>;
    timers.mockRestore();
    vi.clearAllTimers();                                   // run it here, to see its error
    expect(printWorkPending()).toBe(true);
    await expect(firstCheck()).rejects.toThrow('broken answer');
    expect(printWorkPending()).toBe(false);
  });

  it('a wake for another branch, or with the station off, does nothing', async () => {
    wakePrintStation('A');
    await vi.advanceTimersByTimeAsync(1000);
    expect(claims()).toBe(0);
    setStaffFeed('A');
    startPrintStation('A');
    await vi.advanceTimersByTimeAsync(2000);
    wakePrintStation('B');
    await vi.advanceTimersByTimeAsync(2000);
    expect(claims()).toBe(1);
  });

  it('runs at most 300 ms after the FIRST change of a burst; later changes do not push it back', async () => {
    setStaffFeed('A');
    startPrintStation('A');
    await vi.advanceTimersByTimeAsync(2000);               // first round done
    wakePrintStation('A');
    for (let t = 0; t < 4; t++) { await vi.advanceTimersByTimeAsync(100); wakePrintStation('A'); }
    expect(claims()).toBe(2);                              // ran at 300 ms although changes kept coming
    await vi.advanceTimersByTimeAsync(3000);
  });
});

describe('a cancel ticket no printer takes', () => {
  beforeEach(() => {
    rpc.mockReset().mockResolvedValue({ data: null, error: null });
    vi.mocked(PrintService.sendToPrinter).mockReset().mockResolvedValue({ success: false });
  });
  const cancel = { id: 'c1', station: 'kitchen', product_name: 'Fish', quantity: 1, table_number: 5 };
  const released = () => rpc.mock.calls.filter(c => c[0] === 'release_print_jobs').map(c => c[1].p_cancel_ids);

  it('goes back, and for 15 s is neither tried again nor wakes the station', async () => {
    vi.useFakeTimers();
    await printClaimed('A', [], [cancel]);
    expect(vi.mocked(PrintService.sendToPrinter)).toHaveBeenCalledTimes(1);
    expect(needsStation({ ...cancel, status: 'cancelled', printed_at: 't' })).toBe(false);   // its release does not wake
    await printClaimed('A', [], [cancel]);                 // the next poll claims it again
    expect(vi.mocked(PrintService.sendToPrinter)).toHaveBeenCalledTimes(1);                   // not tried
    expect(released()).toEqual([['c1'], ['c1']]);          // but given back, so it is not lost
    await vi.advanceTimersByTimeAsync(15_001);
    expect(needsStation({ ...cancel, status: 'cancelled', printed_at: 't' })).toBe(true);
    await printClaimed('A', [], [cancel]);
    expect(vi.mocked(PrintService.sendToPrinter)).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });

  // One station round: retries what is owed, claims (`claimed`), prints.
  const round = async () => {
    setStaffFeed('A'); startPrintStation('A');
    await vi.advanceTimersByTimeAsync(0);
    stopPrintStation(); setStaffFeed(null);
  };
  const names = () => rpc.mock.calls.map(c => c[0]);

  it('a give-back that does not reach the server is sent again at the next round, BEFORE its claim', async () => {
    vi.useFakeTimers();
    const c2 = { ...cancel, id: 'c2' };
    let claimed: any[] = [];
    let releases = 0;
    rpc.mockImplementation(async (fn: string) => fn === 'claim_print_jobs' ? { data: { items: [], cancels: claimed }, error: null }
      : fn === 'release_print_jobs' && ++releases === 1 ? { data: null, error: { message: 'TypeError: Failed to fetch' } }
      : { data: null, error: null });
    await printClaimed('A', [], [c2]);                     // printer refuses; the give-back's answer is lost (it may have landed)
    expect(released()).toEqual([['c2']]);
    await vi.advanceTimersByTimeAsync(15_001);             // back-off over, printer back
    vi.mocked(PrintService.sendToPrinter).mockResolvedValue({ success: true });
    claimed = [c2];                                        // it had landed: the next claim gets the cancel again
    rpc.mockClear();
    await round();
    expect(names()).toEqual(['release_print_jobs', 'claim_print_jobs']);   // retried first, never after the claim
    expect(vi.mocked(PrintService.sendToPrinter)).toHaveBeenCalledTimes(2);   // the refused try, then printed once
    claimed = [];
    rpc.mockClear();
    await round();
    expect(names()).toEqual(['claim_print_jobs']);         // nothing owed any more
    vi.useRealTimers();
  });

  it('a confirm that does not reach the server is sent again at the next round, before its claim', async () => {
    vi.useFakeTimers();
    vi.mocked(PrintService.sendToPrinter).mockResolvedValue({ success: true });
    const confirms = () => rpc.mock.calls.filter(c => c[0] === 'confirm_print_jobs').map(c => c[1].p_item_ids);
    rpc.mockImplementation(async (fn: string) => fn === 'claim_print_jobs' ? { data: { items: [], cancels: [] }, error: null }
      : fn === 'confirm_print_jobs' && confirms().length === 1 ? { data: null, error: { message: 'TypeError: Failed to fetch' } }
      : { data: null, error: null });
    await printClaimed('A', [item('i9')], []);
    await round();
    expect(confirms()).toEqual([['i9'], ['i9']]);
    expect(names().slice(-2)).toEqual(['confirm_print_jobs', 'claim_print_jobs']);
    vi.useRealTimers();
  });
});

describe('the again loop', () => {
  it('stops when the station is stopped during a round', async () => {
    vi.useFakeTimers();
    rpc.mockReset().mockImplementation(async (fn: string) => {
      if (fn !== 'claim_print_jobs') return { data: null, error: null };
      await new Promise(r => setTimeout(r, 1000));
      return { data: { items: [], cancels: [] }, error: null };
    });
    setStaffFeed('A');
    startPrintStation('A');
    (globalThis as any).window.__smartposStationTick?.();   // a tick during the round asks for one more
    stopPrintStation();
    await vi.advanceTimersByTimeAsync(5000);
    expect(rpc.mock.calls.filter(c => c[0] === 'claim_print_jobs')).toHaveLength(1);
    setStaffFeed(null);
    vi.useRealTimers();
  });
});
