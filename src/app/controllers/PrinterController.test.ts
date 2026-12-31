import { describe, it, expect, vi, beforeEach } from 'vitest';

const print = vi.fn(async (_o: any) => {});
let plugged: { address: string; name: string }[] = [];
vi.mock('@capacitor/core', () => ({ registerPlugin: () => ({ print: (o: any) => print(o), listUsb: async () => ({ printers: plugged }) }) }));
let staffPhone = false;
vi.mock('../../lib/platform', () => ({ isNativeApp: () => true, isStaffPhone: () => staffPhone }));
vi.mock('../../lib/supabase', () => ({ supabase: {} }));
const store: Record<string, string> = {};
vi.stubGlobal('localStorage', { getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => { store[k] = v; } });

import { activePrinters, reachablePrinters } from './PrinterController';
import { PrintService, findUsbPrinters } from '../services/PrintService';

const USB = 'usb:04b8:0202';
const net = { id: 'n', branchId: 'b1', type: 'network', ipAddress: '10.0.0.1', port: 9100, isActive: true, stations: ['kitchen'] };
const usb = { id: 'u', branchId: 'b1', type: 'usb', usbPath: USB, isActive: true, stations: ['cashier'] };

beforeEach(() => {
  for (const k of Object.keys(store)) delete store[k];
  store.alnawras_printers = JSON.stringify([net, { ...net, id: 'off', isActive: false }, usb, { ...usb, id: 'off-usb', isActive: false }]);
  plugged = [{ address: USB, name: 'Receipt printer' }];
});

describe('reachablePrinters', () => {
  it('a typed USB path from an older version ("COM3") is no printer, here or in the branch', () => {
    store.alnawras_printers = JSON.stringify([net, usb, { ...usb, id: 'old', usbPath: 'COM3' }]);
    store.alnawras_usb_printers = JSON.stringify(['COM3']);
    expect(activePrinters('b1')).toEqual([net, usb]);
    expect(reachablePrinters('b1')).toEqual([net]);
  });

  it('leaves out a USB printer never plugged into this device, and inactive ones', () => {
    expect(reachablePrinters('b1')).toEqual([net]);
  });

  it('is empty on a staff phone, where the branch still has printers', () => {
    staffPhone = true;
    expect(reachablePrinters('b1')).toEqual([]);
    expect(activePrinters('b1')).toEqual([net, usb]);
    staffPhone = false;
  });

  it('has a USB printer seen here, also after it is unplugged, and its tickets go to the USB address', async () => {
    await findUsbPrinters();
    plugged = [];
    await findUsbPrinters();
    const printers = reachablePrinters('b1');
    expect(printers).toEqual([net, { ...usb, ipAddress: USB }]);
    const res = await PrintService.sendToPrinter({ printerIp: printers[1].ipAddress!, printerPort: printers[1].port || 9100, bytes: new Uint8Array([1]) });
    expect(res).toEqual({ success: true });
    expect(print).toHaveBeenCalledWith(expect.objectContaining({ host: USB }));
  });
});
