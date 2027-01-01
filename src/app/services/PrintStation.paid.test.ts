/** A paid Pay now bill (0090) whose kitchen ticket does not print: the device that took the payment says so, and removes nothing. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const rpc = vi.fn();
let rows: any[] = [];
const filters: any[] = [];
vi.mock('../../lib/supabase', () => {
  const q: any = { select: () => q, eq: (...a: any[]) => { filters.push(a); return q; }, neq: async () => ({ data: rows, error: null }) };
  return { supabase: { rpc: (...a: any[]) => rpc(...a), from: () => q } };
});
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }));
let printers: any[] = [{ id: 'k' }];
vi.mock('../controllers/PrinterController', () => ({ reachablePrinters: () => printers, activePrinters: () => printers }));

import { watchPaidPrinting, printWorkPending } from './PrintStation';
import { AlertService } from './AlertService';

const row = (extra: any = {}) => ({ id: 'i1', product_name: 'Fish', quantity: 2, printed_at: null, print_error: null, ...extra });
const watch = () => void watchPaidPrinting({ branchId: 'A', orderId: 'o1', label: 'TAKEAWAY #7' });
const push = vi.spyOn(AlertService, 'push');
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const shown = () => AlertService.isShowing('print-o1');
beforeEach(() => { vi.useFakeTimers(); push.mockClear(); rpc.mockClear(); filters.length = 0; printers = [{ id: 'k' }]; rows = [row()]; });
afterEach(() => { expect(rpc).not.toHaveBeenCalled(); vi.useRealTimers(); });   // it never takes items off

describe('watchPaidPrinting', () => {
  it('printed: no alert, and the watch ends', async () => {
    watch();
    await wait(2500);
    rows = [row({ printed_at: 't' })];
    await wait(3000);
    expect(push).not.toHaveBeenCalled();
    expect(printWorkPending()).toBe(false);
    expect(filters[0]).toEqual(['order_id', 'o1']);
  });

  it('a printer error shows at once, without Send again, and goes when it prints', async () => {
    rows = [row({ print_error: 'The kitchen printer did not get it' })];
    watch();
    await wait(2500);
    const alert = push.mock.calls[0][0];
    expect(alert.title).toBe('TAKEAWAY #7 — NOT PRINTED');
    expect(alert.body).toMatch(/^The kitchen printer did not get it:\n2 x Fish\n\nThis bill is PAID/);
    expect(alert.action).toBeUndefined();
    rows = [row({ printed_at: 't' })];
    await wait(3000);
    expect(shown()).toBe(false);
    expect(printWorkPending()).toBe(false);
  });

  it('nothing printed it in 25 seconds: told once, not again after staff acknowledged it', async () => {
    watch();
    await wait(24_000);
    expect(push).not.toHaveBeenCalled();
    await wait(6000);
    expect(push.mock.calls[0][0].body).toMatch(/^The cashier tablet did not print it:/);
    AlertService.dismiss('print-o1');
    await wait(60_000);
    expect([push.mock.calls.length, shown()]).toEqual([1, false]);
    await wait(30 * 60_000);
    expect(printWorkPending()).toBe(false);
  });

  it('a branch without printers has nothing to watch', () => {
    printers = [];
    watch();
    expect(printWorkPending()).toBe(false);
  });
});
