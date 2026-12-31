import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const print = vi.fn();
vi.mock('@capacitor/core', () => ({ registerPlugin: () => ({ print: (o: unknown) => print(o) }) }));
vi.mock('../../lib/platform', () => ({ isNativeApp: () => true }));

import { PrintService, setPictureReceipts } from './PrintService';

const job = { printerIp: '10.0.0.5', printerPort: 9100, bytes: new Uint8Array([0x1b, 0x40]) };
const other = { ...job, printerIp: '10.0.0.6' };
const deferred = () => { let resolve!: () => void; const p = new Promise<void>(r => { resolve = r; }); return { p, resolve }; };

describe('PrintService.sendToPrinter timeout', () => {
  beforeEach(() => { vi.useFakeTimers(); print.mockReset(); });
  // Let every printer's drain hold run out, so the next test starts with idle printers.
  afterEach(async () => { await vi.runAllTimersAsync(); vi.useRealTimers(); });

  it('sends to one printer one after the other, and both print', async () => {
    const a = deferred(), b = deferred();
    print.mockReturnValueOnce(a.p).mockReturnValueOnce(b.p);
    const r1 = PrintService.sendToPrinter(job), r2 = PrintService.sendToPrinter(job);
    await vi.advanceTimersByTimeAsync(0);
    expect(print).toHaveBeenCalledTimes(1);   // second waits for the first
    a.resolve();
    await expect(r1).resolves.toEqual({ success: true });   // the caller does not wait for the hold
    await vi.advanceTimersByTimeAsync(299);
    expect(print).toHaveBeenCalledTimes(1);   // the printer is still printing the first ticket
    await vi.advanceTimersByTimeAsync(1);
    expect(print).toHaveBeenCalledTimes(2);
    b.resolve();
    await expect(r1).resolves.toEqual({ success: true });
    await expect(r2).resolves.toEqual({ success: true });
  });

  it('sends to different printers at the same time', async () => {
    const a = deferred(), b = deferred();
    print.mockReturnValueOnce(a.p).mockReturnValueOnce(b.p);
    const r1 = PrintService.sendToPrinter(job), r2 = PrintService.sendToPrinter(other);
    await vi.advanceTimersByTimeAsync(0);
    expect(print).toHaveBeenCalledTimes(2);
    a.resolve(); b.resolve();
    await expect(Promise.all([r1, r2])).resolves.toEqual([{ success: true }, { success: true }]);
  });

  it('gives up on a hung printer, refuses new sends to it until the old one settles', async () => {
    const hung = deferred();
    print.mockReturnValueOnce(hung.p);
    const res = PrintService.sendToPrinter(job);
    await vi.advanceTimersByTimeAsync(10_000);
    await expect(res).resolves.toEqual({ success: false, error: 'Printer did not answer in time' });

    // Still writing the old ticket: no second connection (it would print twice).
    await expect(PrintService.sendToPrinter(job)).resolves.toEqual({ success: false, error: 'Printer is still busy with the last ticket' });
    expect(print).toHaveBeenCalledTimes(1);

    hung.resolve();
    await vi.advanceTimersByTimeAsync(0);
    print.mockResolvedValueOnce(undefined);
    await expect(PrintService.sendToPrinter(job)).resolves.toEqual({ success: true });
    expect(print).toHaveBeenCalledTimes(2);
  });

  it('succeeds when the printer answers quickly, and clears the timer', async () => {
    print.mockResolvedValue(undefined);
    await expect(PrintService.sendToPrinter(job)).resolves.toEqual({ success: true });
    expect(vi.getTimerCount()).toBe(1);   // only the drain hold
    await vi.advanceTimersByTimeAsync(300);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('holds longer for a bigger ticket, and not at all after a failed send', async () => {
    print.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('refused')).mockResolvedValue(undefined);
    const big = { ...job, bytes: new Uint8Array(33_000) };   // ~3 s to print
    await PrintService.sendToPrinter(big);
    const next = PrintService.sendToPrinter(job);
    await vi.advanceTimersByTimeAsync(2999);
    expect(print).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await expect(next).resolves.toEqual({ success: false, error: 'refused' });
    const after = PrintService.sendToPrinter(job);
    await vi.advanceTimersByTimeAsync(0);
    expect(print).toHaveBeenCalledTimes(3);   // no hold after the failure
    await expect(after).resolves.toEqual({ success: true });
  });

  it('pilot: a long receipt picture gets connecting + its printing time; a normal one and kitchen tickets keep 10 s', async () => {
    const ctx = { measureText: () => ({ width: 10 }), fillRect: () => {}, fillText: () => {}, getImageData: (_x: number, _y: number, w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }) };
    vi.stubGlobal('document', { createElement: () => ({ getContext: () => ctx }) });
    setPictureReceipts(true);
    const receipt = (n: number) => PrintService.render(Array(n).fill({ text: 'x' }), 80, { margin: true });
    const long = receipt(38), normal = receipt(18);   // solid black: 72 bytes a row
    setPictureReceipts(false);
    vi.unstubAllGlobals();
    expect([Math.round(long.length / 1000), Math.round(normal.length / 1000)]).toEqual([88, 42]);
    for (const [bytes, limit, hold] of [[long, 16_024, 8016], [normal, 10_000, 3825], [new Uint8Array(long), 10_000, 8000]] as const) {
      const hung = deferred();
      print.mockReset().mockReturnValueOnce(hung.p).mockResolvedValue(undefined);
      let done = false;
      const res = PrintService.sendToPrinter({ ...job, bytes }).finally(() => { done = true; });
      await vi.advanceTimersByTimeAsync(limit - 20);
      expect(done).toBe(false);
      await vi.advanceTimersByTimeAsync(40);
      await expect(res).resolves.toEqual({ success: false, error: 'Printer did not answer in time' });
      hung.resolve();
      await vi.advanceTimersByTimeAsync(0);
      await PrintService.sendToPrinter({ ...job, bytes });
      void PrintService.sendToPrinter(job);
      await vi.advanceTimersByTimeAsync(hold - 20);
      expect(print).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(40);
      expect(print).toHaveBeenCalledTimes(3);
      await vi.runAllTimersAsync();
    }
  });
});
