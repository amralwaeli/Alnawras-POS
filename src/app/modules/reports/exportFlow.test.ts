/** Review findings on loading and exporting: what each export asks for, and what people see when it fails. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const asked: any[][] = [];
let answer: (call: any[]) => any;
vi.mock('../../../lib/supabase', () => {
  const start = (first: any[]) => {
    const call: any[] = [first];
    asked.push(call);
    const q: any = new Proxy({}, { get: (_, n: string) => n === 'then' ? (ok: any) => ok(answer(call)) : (...a: any[]) => { call.push([n, ...a]); return q; } });
    return q;
  };
  return { supabase: { from: (t: string) => start(['from', t]), rpc: (n: string, a: any) => start(['rpc', n, a]) } };
});
const download = vi.fn();
vi.mock('../../../lib/excelReport', async real => ({ ...(await real() as object), downloadExcel: download }));
const share = vi.fn(), write = vi.fn();
vi.mock('@capacitor/filesystem', () => ({ Filesystem: { writeFile: write }, Directory: { Cache: 'CACHE' } }));
vi.mock('@capacitor/share', () => ({ Share: { share } }));

const { shownFor, Shell, Table } = await import('./DetailReports');
const { exportReport } = await import('./exportReport');
const { ReportsController } = await import('../../controllers/ReportsController');
const { loadPart, saveFile } = await import('../../../lib/saveFile');
const { friendlyError } = await import('../../../lib/errors');

beforeEach(() => {
  asked.length = 0;
  vi.clearAllMocks();
  answer = () => ({ data: [], error: null });
  write.mockResolvedValue({ uri: 'file://x' });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('a new period never shows or exports the last one', () => {
  const today = { from: new Date(2026, 11, 17), to: new Date(2026, 11, 18) }, yesterday = { from: new Date(2026, 11, 16), to: new Date(2026, 11, 17) };
  const page = (d: any) => renderToStaticMarkup(createElement(Shell, { d, children: createElement(Table, { title: 'T', file: 'f', cols: [], rows: d.data ?? [] }) } as any));
  it('while it loads there is no data, table or Excel button', () => {
    const d = shownFor({ keys: ['b1', today], data: [1], error: '' }, ['b1', yesterday]);
    expect(d).toEqual({ data: null, loading: true, error: '' });
    expect(page(d)).toContain('Loading');
    expect(page(d)).not.toContain('<button');
  });
  it('after it fails there is only the error', () => {
    const d = shownFor({ keys: ['b1', yesterday], data: null, error: 'No answer' }, ['b1', yesterday]);
    expect(page(d)).toContain('No answer');
    expect(page(d)).not.toMatch(/<button|<table/);
  });
  it('its own answer is shown', () => {
    expect(shownFor({ keys: ['b1', today], data: [1], error: '' }, ['b1', today])).toEqual({ data: [1], loading: false, error: '' });
  });
});

describe('the full export', () => {
  it('asks for every part up to the same moment on the server\'s clock, not the device\'s', async () => {
    vi.useFakeTimers({ now: new Date(2026, 11, 17, 9, 0), toFake: ['Date'] });   // this device is hours behind
    const end = new Date(2026, 11, 17, 15, 30).toISOString();
    answer = c => {
      if (c[0][1] === 'server_time_ms') return { data: Date.parse(end), error: null };
      return { data: c[0][0] === 'rpc' && c[0][1] !== 'get_product_sales' ? {} : [], error: null };
    };
    await exportReport({ branchId: 'b1', range: { from: new Date(2026, 11, 17), to: new Date(2026, 11, 18) }, by: 'A', withExpenses: true, withDelivery: true, step: () => {} });
    const ends = asked.filter(c => c[0][1] !== 'server_time_ms').flatMap(c => c[0][0] === 'rpc' ? [c[0][2].p_to ?? c[0][2].p_date_to] : c.filter(x => x[0] === 'lt').map(x => x[2]));
    expect(ends).toEqual([end, end, end, end, end]);   // summary, products, details, shifts, bills
    expect(asked.find(c => c[0][1] === 'expenses')).toContainEqual(['lte', 'date', '2026-12-17']);
    expect(download).toHaveBeenCalledOnce();
  });
  it('fails, and saves nothing, when the server does not give its time', async () => {
    answer = c => c[0][1] === 'server_time_ms' ? { data: null, error: { message: 'No answer' } } : { data: [], error: null };
    await expect(exportReport({ branchId: 'b1', range: { from: new Date(2026, 11, 17), to: new Date(2026, 11, 18) }, by: 'A', withExpenses: true, withDelivery: true, step: () => {} }))
      .rejects.toMatchObject({ message: 'No answer' });
    expect(asked).toHaveLength(1);
    expect(download).not.toHaveBeenCalled();
  });
  it('lists a bill once when one more is paid between two pages', async () => {
    let bills = Array.from({ length: 1500 }, (_, i) => ({ id: `o${i}`, total: 10, completed_at: '2026-12-17T04:00:00Z' }));
    answer = c => {
      const [, a, b] = c.find(x => x[0] === 'range');
      const data = bills.slice(a, b + 1);
      bills = [{ ...bills[0], id: 'new' }, ...bills];
      return { data, error: null };
    };
    const ids = (await ReportsController.getAllBills('b1', new Date(), new Date(), true)).data!.map(b => b.id);
    expect(ids).toHaveLength(1500);
    expect(new Set(ids).size).toBe(1500);
  });
});

describe('a part of the app that no longer exists after an update', () => {
  const gone = () => Promise.reject(new TypeError('Failed to fetch dynamically imported module: https://x/assets/exceljs-abc.js'));
  const shown = (e: unknown) => friendlyError(e, 'fallback');
  it('online: asks to refresh', async () => {
    vi.stubGlobal('navigator', { onLine: true });
    expect(shown(await loadPart(gone()).catch(e => e))).toBe('A new version is ready. Refresh the page, then export again.');
  });
  it('offline: says there is no internet', async () => {
    vi.stubGlobal('navigator', { onLine: false });
    expect(shown(await loadPart(gone()).catch(e => e))).toMatch(/^No internet connection/);
  });
});

describe('saving in the Android app', () => {
  beforeEach(() => vi.stubGlobal('FileReader', class { result = 'data:x;base64,QUJD'; onloadend = () => {}; readAsDataURL() { this.onloadend(); } }));
  const save = () => saveFile(new Blob(['x']), 'a.xlsx', true).then(() => 'saved', e => friendlyError(e, 'fallback'));
  it('closing the share sheet is fine, any other share error is told', async () => {
    share.mockRejectedValueOnce(new Error('Share canceled'));
    expect(await save()).toBe('saved');
    share.mockRejectedValueOnce(new Error("Can't share while sharing is in progress"));
    expect(await save()).toBe("Can't share while sharing is in progress");
  });
  it('"Update the app" only when this app has no such plugin', async () => {
    write.mockRejectedValueOnce(Object.assign(new Error('"Filesystem" plugin is not implemented on android'), { code: 'UNIMPLEMENTED' }));
    expect(await save()).toMatch(/Update the app/);
    write.mockRejectedValueOnce(new Error('write failed: ENOSPC (No space left on device)'));
    expect(await save()).toMatch(/no space left/);
  });
});

describe('the cashier filter', () => {
  it('matches the name with spaces around it, and nothing else', async () => {
    await ReportsController.getCompletedOrders('b1', new Date(), new Date(), 300, true, { cashier: 'Abu (Ali)' });
    const [, , op, pattern] = asked[0].find(x => x[0] === 'filter')!;
    expect(op).toBe('match');
    for (const [name, yes] of [['Abu (Ali)', true], [' Abu (Ali) ', true], ['Abu Ali', false], ['Abu (Ali) 2', false]] as const) expect(new RegExp(pattern).test(name)).toBe(yes);
  });
});
