import { describe, it, expect, vi } from 'vitest';
vi.mock('@capacitor/core', () => ({ registerPlugin: () => ({}) }));
vi.mock('../../lib/platform', () => ({ isNativeApp: () => false }));
import { PrintService } from './PrintService';

describe('kitchen ticket label', () => {
  it('names takeaway and pickup orders by their number, never "Table 0"', () => {
    expect(PrintService.ticketLabel({ orderType: 'takeaway', tableNumber: 0, billNumber: '0003' })).toBe('TAKEAWAY #0003');
    expect(PrintService.ticketLabel({ orderType: 'pickup', tableNumber: 0, billNumber: '0007' })).toBe('PICKUP #0007');
    expect(PrintService.ticketLabel({ orderType: 'takeaway', tableNumber: 0, billNumber: null })).toBe('TAKEAWAY');   // made offline
  });
  it('names dine-in orders by table', () => {
    expect(PrintService.ticketLabel({ orderType: 'dine-in', tableNumber: 5 })).toBe('TABLE 5');
  });
});

import { startsRtl } from './PrintService';
describe('print direction for mixed English/Arabic lines', () => {
  it('reads a line that starts in English left to right, an Arabic line right to left', () => {
    expect(startsRtl('2 x Grilled Fish سمك مشوي')).toBe(false);
    expect(startsRtl('     + Bread خبز')).toBe(false);
    expect(startsRtl('سمك مشوي')).toBe(true);
    expect(startsRtl('اختبار الطباعة 123')).toBe(true);
    expect(startsRtl('RM 28.00')).toBe(false);
  });
});

describe('customer name and notes on tickets', () => {
  const takeaway = { orderType: 'takeaway', tableNumber: 0, billNumber: '0041', customerName: ' Abu\nAli ' };
  const item = { quantity: 1, productName: 'Tea', notes: 'بدون سكر', modifiers: [{ optionName: 'Large' }] };
  it('prints the name in bold under the TAKEAWAY label on station and cancel tickets', () => {
    for (const t of [PrintService.formatKitchenTicket(takeaway, [item], 'juice'), PrintService.formatCancelTicket(takeaway, item, 'Ali')]) {
      const i = t.findIndex(l => typeof l === 'object' && l.text === 'TAKEAWAY #0041');
      expect(t[i + 1]).toEqual({ text: 'Abu Ali', style: 'bold', align: 'center' });   // control chars cleaned
    }
  });
  it('prints no name line when there is none', () => {
    const t = PrintService.formatKitchenTicket({ orderType: 'dine-in', tableNumber: 5, customerName: '  ' }, [item], 'kitchen');
    expect(t[2]).toMatchObject({ text: expect.stringMatching(/\d/) });   // the date follows the label
  });
  it('prints notes medium; choices and names keep their style', () => {
    const t = PrintService.formatKitchenTicket(takeaway, [item], 'juice');
    expect(t).toContainEqual({ text: '     *** بدون سكر', style: 'medium' });
    expect(t).toContainEqual({ text: '     + Large', style: 'bold' });
    expect(t).toContainEqual({ text: '1 x Tea', style: 'large' });
  });
});
