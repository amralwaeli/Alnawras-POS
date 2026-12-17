import { describe, it, expect, vi, beforeEach } from 'vitest';

const calls: any[] = [];
let pages: any[][] = [];
vi.mock('../../lib/supabase', () => {
  const q: any = new Proxy({}, {
    get: (_, name: string) => name === 'then'
      ? (ok: any) => ok({ data: pages.shift() ?? [], error: null })
      : (...args: any[]) => { calls.push([name, ...args]); return q; },
  });
  return { supabase: { from: (t: string) => { calls.push(['from', t]); return q; } } };
});
const { billNumberForms, ReportsController, MAX_BILLS } = await import('./ReportsController');

beforeEach(() => { calls.length = 0; pages = []; });

describe('billNumberForms', () => {
  it('finds the stored zero-padded number however it is typed', () => {
    for (const typed of ['519', '0519', '#519', ' # 0519 ']) expect(billNumberForms(typed)).toEqual(expect.arrayContaining(['519', '0519']));
    expect(billNumberForms('#1452')).toEqual(['1452']);
    expect(billNumberForms('00519')).toContain('00519');
    expect(billNumberForms('0')).toEqual(['0', '0000']);
  });
  it('refuses anything that is not a number', () => {
    for (const typed of ['', '#', '12a', '1,2', '1)or(id.gt.0', '-5', '1.5']) expect(billNumberForms(typed)).toBeNull();
  });
});

describe('paid bill queries', () => {
  it('search: this branch, paid bills only, any date', async () => {
    await ReportsController.findBills('b1', ['519', '0519']);
    expect(calls).toContainEqual(['eq', 'branch_id', 'b1']);
    expect(calls).toContainEqual(['eq', 'status', 'completed']);
    expect(calls).toContainEqual(['in', 'bill_number', ['519', '0519']]);
    expect(calls.some(c => c[0] === 'gte')).toBe(false);
  });
  it('filters go to the database, so a capped list never hides a match', async () => {
    await ReportsController.getCompletedOrders('b1', new Date(), new Date(), 300, true, { method: 'cash', orderType: 'takeaway', cashier: 'Sara' });
    expect(calls).toContainEqual(['eq', 'wanted.method', 'cash']);
    expect(calls).toContainEqual(['filter', 'wanted.cashier_name', 'match', '^\\s*Sara\\s*$']);
    expect(calls).toContainEqual(['eq', 'order_type', 'takeaway']);
    expect(calls.find(c => c[0] === 'select')![1]).toContain('wanted:order_payments!inner(id)');
  });
  it('exports read every page, up to the cap', async () => {
    let seq = 0;
    const page = (n: number) => Array.from({ length: n }, () => ({ id: `${seq++}`, total: 1 }));
    pages = [page(1000), page(1000), page(5)];
    expect((await ReportsController.getAllBills('b1', new Date(), new Date(), true)).data).toHaveLength(2005);
    pages = Array.from({ length: 20 }, () => page(1000));
    expect((await ReportsController.getAllBills('b1', new Date(), new Date(), true)).data).toHaveLength(MAX_BILLS);
  });
});
