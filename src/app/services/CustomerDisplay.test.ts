import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const show = vi.fn();
let hasPlugin = true;
vi.mock('@capacitor/core', () => ({
  registerPlugin: () => ({ show: (o: unknown) => show(o) }),
  Capacitor: { isPluginAvailable: () => hasPlugin },
}));
vi.mock('../../lib/platform', () => ({ isNativeApp: () => true }));

import { startCustomerDisplay, setDisplayBrand, showBill, showPaid, billClosed } from './CustomerDisplay';

const last = () => JSON.parse(show.mock.lastCall![0].data);
const bill = {
  items: [{ name: 'شاي', quantity: 2, price: 1.5 }, { name: 'Mandi', quantity: 1, price: 1200 }],
  subtotal: 1203, discount: 3, tax: 72, taxLabel: 'SST', total: 1272,
};

describe('CustomerDisplay', () => {
  beforeEach(() => {
    vi.useFakeTimers(); hasPlugin = true; show.mockReset().mockResolvedValue(undefined);
    const store = new Map<string, string>();
    vi.stubGlobal('sessionStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) });
    startCustomerDisplay();
  });
  afterEach(() => { vi.runAllTimers(); vi.useRealTimers(); });

  it('calls nothing in an older app without the plugin', () => {
    hasPlugin = false;
    setDisplayBrand('Resto'); showBill(bill); showPaid(5); billClosed();
    expect(show).not.toHaveBeenCalled();
  });

  it('calls nothing until someone who takes payments has signed in', () => {
    sessionStorage.setItem('smartpos_customer_display', '');
    setDisplayBrand('Resto'); showBill(bill); showPaid(5); billClosed();
    expect(show).not.toHaveBeenCalled();
    startCustomerDisplay(); vi.advanceTimersByTime(8000);
    expect(last().screen).toBe('welcome');
  });

  it('sends the bill with formatted lines, totals and QR', () => {
    setDisplayBrand('Resto', 'https://x/logo.png');
    showBill({ ...bill, qr: 'https://x/qr.png' });
    expect(last()).toMatchObject({
      screen: 'bill', name: 'Resto', logo: 'https://x/logo.png', total: 'RM 1,272.00', qr: 'https://x/qr.png',
      items: [{ name: 'شاي', qty: 2, price: 'RM 3.00' }, { name: 'Mandi', qty: 1, price: 'RM 1,200.00' }],
      rows: [{ label: 'Subtotal', value: 'RM 1,203.00' }, { label: 'Discount', value: '-RM 3.00' }, { label: 'SST', value: 'RM 72.00' }],
    });
  });

  it('goes back to welcome when the window closes unpaid, without the bill', () => {
    showBill(bill); billClosed();
    expect(last()).toMatchObject({ screen: 'welcome', name: 'Resto' });
    expect(last().items).toBeUndefined();
  });

  it('keeps "Thank you" with the change after the window closes, then welcome', () => {
    showBill(bill); showPaid(28); billClosed();
    expect(last()).toMatchObject({ screen: 'paid', change: 'RM 28.00' });
    vi.advanceTimersByTime(8000);
    expect(last().screen).toBe('welcome');
  });

  it('a new bill during "Thank you" stays, and a late brand does not cover it', () => {
    showPaid(); showBill(bill); vi.advanceTimersByTime(8000); setDisplayBrand('New name');
    expect(last().screen).toBe('bill');
  });

  it('swallows a failing screen', async () => {
    show.mockRejectedValueOnce(new Error('x')); showBill(bill);
    show.mockImplementationOnce(() => { throw new Error('x'); });
    expect(() => showPaid()).not.toThrow();
  });
});
