import { describe, it, expect, vi, beforeEach } from 'vitest';

const calls: any[] = [];
let answer: any;
vi.mock('../../lib/supabase', () => {
  const q: any = new Proxy({}, {
    get: (_, name: string) => name === 'then'
      ? (ok: any) => ok(answer)
      : (...args: any[]) => { calls.push([name, ...args]); return q; },
  });
  return { supabase: { from: () => q } };
});
const { deliveryChanges, deliveryDays, deliveryTotal, sumDelivery } = await import('./deliverySales');
const { ShiftController } = await import('../controllers/ShiftController');

beforeEach(() => { calls.length = 0; answer = { data: { id: 's' }, error: null }; });
const sent = () => calls.find(c => c[0] === 'update')![1];

describe('typed delivery amounts', () => {
  it('every touched box is sent, whatever this screen had saved, and no other; 0 is an amount, an emptied box is not entered', () => {
    expect(deliveryChanges({})).toEqual({ changes: {} });
    expect(deliveryChanges({ grab_sales: '0' })).toEqual({ changes: { grab_sales: 0 } });
    expect(deliveryChanges({ grab_sales: ' 120.5 ', foodpanda_sales: '' })).toEqual({ changes: { grab_sales: 120.5, foodpanda_sales: null } });
  });
  it('refuses anything that is not a plain amount', () => {
    for (const t of ['-5', 'abc', '1,200', '1.234', '1e5', 'NaN', '.', '123456789']) expect(deliveryChanges({ foodpanda_sales: t })).toHaveProperty('error');
  });
});

describe('adding up', () => {
  it('not entered is not 0', () => {
    expect(deliveryTotal({})).toBeNull();
    expect(deliveryTotal({ grab_sales: 0, foodpanda_sales: null })).toBe(0);
    expect(sumDelivery([{ grab_sales: null, foodpanda_sales: 0 }, { grab_sales: null, foodpanda_sales: 3 }])).toEqual({ grab_sales: null, foodpanda_sales: 3, shopee_sales: null });
    expect(deliveryTotal({ grab_sales: 1, foodpanda_sales: null, shopee_sales: 2.5 })).toBe(3.5);
  });
  it('a shift counts on the local day it was opened, also when it ends after midnight', () => {
    const at = (d: number, h: number) => new Date(2026, 11, d, h, 30).toISOString();
    const shift = (id: string, opened_at: string, grab: number | null) => ({ id, opened_at, user_name: 'A', grab_sales: grab, foodpanda_sales: null, closed_at: at(17, 1) });
    const days = deliveryDays([shift('a', at(15, 0), 5), shift('b', at(16, 10), 10), shift('c', at(16, 23), 20), shift('d', at(17, 10), null)]);
    expect(days.map(d => [d.day, d.grab_sales, d.foodpanda_sales, d.total, d.shifts.length])).toEqual([
      ['2026-12-17', null, null, null, 1], ['2026-12-16', 30, null, 30, 2], ['2026-12-15', 5, null, 5, 1]]);
  });
});

describe('ShiftController', () => {
  it('ending a shift saves unsaved amounts in the same update, and total_sales stays the till revenue', async () => {
    await ShiftController.endShift('s', 50, 900, 'Nadia', { grab_sales: 120.5 });
    expect(calls.filter(c => c[0] === 'update')).toHaveLength(1);
    expect(sent()).toMatchObject({ status: 'closed', closing_cash: 50, total_sales: 900, grab_sales: 120.5 });
    expect(sent()).not.toHaveProperty('foodpanda_sales');
  });
  it('nothing typed: the new columns are not sent, so it works before the migration', async () => {
    await ShiftController.endShift('s', 50, 900, 'Nadia');
    expect(Object.keys(sent())).toEqual(['closed_at', 'closing_cash', 'total_sales', 'closed_by_name', 'status']);
  });
  it('the shift screen saves only while the shift is open; Reports may correct it later', async () => {
    await ShiftController.saveDelivery('s', { grab_sales: 1 }, true);
    expect(calls).toContainEqual(['eq', 'status', 'open']);
    calls.length = 0;
    await ShiftController.saveDelivery('s', { grab_sales: 1 });
    expect(calls).not.toContainEqual(['eq', 'status', 'open']);
    answer = { data: null, error: null };
    expect((await ShiftController.saveDelivery('s', { grab_sales: 1 }, true)).error).toMatch(/already ended/);
  });
  it('before the migration there is nothing to show; other errors are errors', async () => {
    const load = () => ShiftController.getDeliverySales('b', new Date(2026, 11, 1), new Date(2026, 11, 2));
    answer = { data: null, error: { code: '42703', message: 'column shifts.grab_sales does not exist' } };
    expect(await load()).toEqual({ success: true, data: null });
    answer = { data: null, error: { code: '500', message: 'boom' } };
    expect(await load()).toEqual({ success: false, error: 'boom' });
  });
});
