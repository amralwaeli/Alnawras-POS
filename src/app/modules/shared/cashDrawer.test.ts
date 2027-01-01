import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
const { printers, error, open, app } = vi.hoisted(() => ({ printers: vi.fn(), error: vi.fn(), open: vi.fn(), app: { native: false, plugin: false } }));
vi.mock('@capacitor/core', () => ({
  registerPlugin: () => ({ open }),
  Capacitor: { isNativePlatform: () => app.native, isPluginAvailable: () => app.plugin },
}));
vi.mock('../../../lib/supabase', () => ({ supabase: {} }));
vi.mock('sonner', () => ({ toast: { error } }));
vi.mock('../../controllers/PrinterController', () => ({ cachedPrinters: printers, reachablePrinters: printers }));
import { openCashDrawer, paidInCash } from './PaymentModal';
import { PrintService } from '../../services/PrintService';

const PULSE = [0x1b, 0x70, 0x00, 0x19, 0xfa, 0x1b, 0x70, 0x01, 0x19, 0xfa];
const cashier = { name: 'Front', ipAddress: '10.0.0.5', port: 9100, stations: ['cashier'] };

describe('cash drawer', () => {
  beforeEach(() => { app.native = app.plugin = false; open.mockReset(); error.mockClear(); printers.mockReturnValue([cashier, { name: 'Grill', ipAddress: '10.0.0.6', stations: ['grill'] }, { name: 'Spare', ipAddress: '10.0.0.7' }]); });
  afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

  it('sends only the two pulses, and only to receipt printers', async () => {
    const send = vi.spyOn(PrintService, 'sendToPrinter').mockResolvedValue({ success: true });
    await openCashDrawer('b1');
    expect(send.mock.calls.map(([j]) => [j.printerIp, j.printerPort, [...j.bytes]])).toEqual([['10.0.0.5', 9100, PULSE]]);
    expect(error).not.toHaveBeenCalled();
  });

  it('a failure is one toast, never an error for the payment', async () => {
    const send = vi.spyOn(PrintService, 'sendToPrinter').mockResolvedValue({ success: false, error: 'off' });
    await openCashDrawer('b1');
    send.mockRejectedValue(new Error('bridge'));
    await openCashDrawer('b1');
    printers.mockImplementation(() => { throw new Error('storage'); });
    await openCashDrawer('b1');
    expect(error.mock.calls.map(c => c[1])).toEqual(Array(3).fill({ id: 'cash-drawer' }));
  });

  it('no receipt printer: nothing sent, no toast', async () => {
    const send = vi.spyOn(PrintService, 'sendToPrinter');
    printers.mockReturnValue([]);
    await openCashDrawer('b1');
    expect(send).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });

  it.each([true, false])('the receipt queued right after it is still sent, 0.3 s later at most (drawer job ok: %s)', async ok => {
    vi.useFakeTimers();
    const attempt = vi.spyOn(PrintService as any, 'attemptPrint').mockResolvedValueOnce({ success: ok }).mockResolvedValue({ success: true });
    void openCashDrawer('b1');
    const receipt = PrintService.sendToPrinter({ printerIp: '10.0.0.5', printerPort: 9100, bytes: new Uint8Array(3) });
    await vi.advanceTimersByTimeAsync(0);
    expect([...(attempt.mock.calls[0][0] as any).bytes]).toEqual(PULSE);
    await vi.advanceTimersByTimeAsync(300);
    expect(attempt).toHaveBeenCalledTimes(2);
    expect(await receipt).toEqual({ success: true });
    await vi.advanceTimersByTimeAsync(300);   // empties the printer's queue for the next case
  });

  it('the POS\'s own drawer port opened it: nothing goes to the printer', async () => {
    app.native = app.plugin = true;
    open.mockResolvedValue(undefined);
    const send = vi.spyOn(PrintService, 'sendToPrinter');
    await openCashDrawer('b1');
    expect(open).toHaveBeenCalledTimes(1);
    expect(send).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });

  it('not a SUNMI POS: one pulse to the receipt printer, a toast only when that fails too', async () => {
    app.native = app.plugin = true;
    open.mockRejectedValue(new Error('This device has no cash drawer service'));
    const send = vi.spyOn(PrintService, 'sendToPrinter').mockResolvedValue({ success: true });
    await openCashDrawer('b1');
    expect(send.mock.calls.map(([j]) => [...j.bytes])).toEqual([PULSE]);
    expect(error).not.toHaveBeenCalled();
    send.mockResolvedValue({ success: false, error: 'off' });
    await openCashDrawer('b1');
    expect(error).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['The cash drawer service did not answer', 'Cash drawer did not open: the drawer service did not answer'],
    ['Cash drawer: this model does not support this method!', 'Cash drawer did not open: this model does not support this method!'],
    ['The cash drawer did not open', 'Cash drawer did not open'],
    ['Cash drawer: null', 'Cash drawer did not open'],
  ])('a SUNMI port that failed (%s): its reason is the one toast, whatever the printer does', async (message, text) => {
    app.native = app.plugin = true;
    open.mockRejectedValue(new Error(message));
    const send = vi.spyOn(PrintService, 'sendToPrinter').mockResolvedValue({ success: true });
    await openCashDrawer('b1');
    send.mockResolvedValue({ success: false, error: 'off' });
    await openCashDrawer('b1');
    expect(send.mock.calls.map(([j]) => [...j.bytes])).toEqual([PULSE, PULSE]);
    printers.mockReturnValue([]);
    await openCashDrawer('b1');
    expect(error.mock.calls).toEqual(Array(3).fill([text, { id: 'cash-drawer' }]));
  });

  it.each([[false, true], [true, false]])('browser or older app (native %s, plugin %s): the pulse is queued at once, before the receipt', (native, plugin) => {
    Object.assign(app, { native, plugin });
    const send = vi.spyOn(PrintService, 'sendToPrinter').mockResolvedValue({ success: true });
    void openCashDrawer('b1');
    expect(send).toHaveBeenCalledTimes(1);
    expect(open).not.toHaveBeenCalled();
  });

  it('opens for cash, alone or in a mix, not for other methods or a free bill', () => {
    expect(paidInCash('CASH', 12)).toBe(true);
    expect(paidInCash('CARD 5.00 + CASH 7.00', 12)).toBe(true);
    expect(paidInCash('CARD 5.00 + QR 7.00', 12)).toBe(false);
    for (const s of ['QR', 'CARD', 'BANK', 'ACCOUNT', 'Split Payment']) expect(paidInCash(s, 12)).toBe(false);
    expect(paidInCash('CASH', 0)).toBe(false);
  });
});
