import { describe, it, expect } from 'vitest';
import ExcelJS from 'exceljs';
import { buildWorkbook, type XReport } from '../../../lib/excelReport';
import { reportSheets, type ReportData } from './exportReport';
import { round2 } from '../../../lib/money';
import { sampleReport } from './sampleReport.fixture';

const open = async (data: ReportData, extra: Partial<XReport> = {}) => {
  const wb = await buildWorkbook({ business: 'Cedar & Co', report: 'Sales report', dates: '01/12/2026 – 03/12/2026', by: 'Sara', ...reportSheets(data), ...extra });
  const bytes = await wb.xlsx.writeBuffer();
  const back = new ExcelJS.Workbook();
  await back.xlsx.load(bytes as any);
  return back;
};
/** The row whose first cell is `label`. */
const row = (ws: ExcelJS.Worksheet, label: string) => {
  let found: ExcelJS.Row | undefined;
  ws.eachRow(r => { if (!found && r.getCell(1).value === label) found = r; });
  if (!found) throw new Error(`No row "${label}" in ${ws.name}`);
  return found;
};
const result = (c: ExcelJS.Cell) => (c.value as ExcelJS.CellFormulaValue).result;
const formula = (c: ExcelJS.Cell) => (c.value as ExcelJS.CellFormulaValue).formula;

describe('the Excel report', () => {
  const data = sampleReport(3);
  const { summary: s } = data;
  const net = s.revenue - s.refunds, spent = data.expenses!.reduce((a, e) => a + e.amount, 0);

  it('has every sheet, and no trace of expenses without the permission', async () => {
    const all = ['Summary', 'Sales by day', 'Products', 'Categories', 'Bills', 'Expenses', 'Delivery apps', 'Staff and cashiers', 'Discounts & cancellations'];
    expect((await open(data)).worksheets.map(w => w.name)).toEqual(all);
    const hidden = await open({ ...data, expenses: null });
    expect(hidden.worksheets.map(w => w.name)).toEqual(all.filter(n => n !== 'Expenses'));
    const text = JSON.stringify(hidden.getWorksheet('Summary')!.getSheetValues());
    expect(text).not.toMatch(/expenses/i);
  });

  it('totals are formulas whose stored result is what the page shows', async () => {
    const wb = await open(data);
    const sum = wb.getWorksheet('Summary')!;
    expect(result(row(sum, 'Net sales').getCell(3))).toBeCloseTo(net, 2);
    expect(result(row(sum, 'Total expenses').getCell(3))).toBeCloseTo(spent, 2);
    expect(result(row(sum, 'After expenses').getCell(3))).toBeCloseTo(net - spent, 2);
    expect(formula(row(sum, 'Net sales').getCell(3))).toMatch(/^SUM\(/);

    const day = row(wb.getWorksheet('Sales by day')!, 'Total');
    expect(result(day.getCell(3))).toBeCloseTo(s.revenue, 2);
    expect(result(day.getCell(2))).toBe(s.orders);
    expect(result(day.getCell(4))).toBeCloseTo(s.revenue / s.orders, 2);
    const bills = row(wb.getWorksheet('Bills')!, 'Total');
    expect(result(bills.getCell(9))).toBeCloseTo(s.revenue, 2);
    expect(result(bills.getCell(7))).toBeCloseTo(s.discount, 2);
    expect(result(row(wb.getWorksheet('Expenses')!, 'Total').getCell(6))).toBeCloseTo(spent, 2);
  });

  it('keeps Grab, foodpanda and Shopee in their own sheet and block, in no other figure', async () => {
    const wb = await open(data), without = await open({ ...data, delivery: null });
    const [d1, , d3] = data.delivery!, total = d1.grab_sales! + d1.foodpanda_sales! + d1.shopee_sales! + d3.grab_sales!;
    const ws = wb.getWorksheet('Delivery apps')!;
    expect([5, 6, 7].map(r => [2, 3, 4, 5].map(c => ws.getCell(r, c).value))).toEqual([   // newest day first; 0 and "Not entered" differ
      [d3.grab_sales, 0, 0, d3.grab_sales], ['Not entered', 'Not entered', 'Not entered', 'Not entered'],
      [d1.grab_sales, d1.foodpanda_sales, d1.shopee_sales, round2(d1.grab_sales! + d1.foodpanda_sales! + d1.shopee_sales!)]]);
    expect(result(row(ws, 'Total').getCell(5))).toBeCloseTo(total, 2);

    const sum = wb.getWorksheet('Summary')!, plain = without.getWorksheet('Summary')!;
    expect(result(row(sum, 'Total delivery apps').getCell(3))).toBeCloseTo(total, 2);
    expect(row(sum, 'Delivery apps (not included in revenue)')).toBeTruthy();
    for (const label of ['Net sales', 'Total expenses', 'After expenses']) expect(row(sum, label).getCell(3).value).toEqual(row(plain, label).getCell(3).value);
    expect(without.worksheets.map(w => w.name)).not.toContain('Delivery apps');
    expect(JSON.stringify(plain.getSheetValues())).not.toMatch(/delivery/i);
  });

  it('totals say "Not entered" where nobody entered an amount, and stay formulas where someone did', async () => {
    const shifts = (grab: number | null) => data.delivery!.map(x => ({ ...x, grab_sales: grab, foodpanda_sales: null, shopee_sales: null }));
    const none = await open({ ...data, delivery: shifts(null) }), some = await open({ ...data, delivery: shifts(5) });
    const total = (wb: ExcelJS.Workbook) => row(wb.getWorksheet('Delivery apps')!, 'Total');
    const block = (wb: ExcelJS.Workbook) => row(wb.getWorksheet('Summary')!, 'Total delivery apps').getCell(3);
    expect([2, 3, 4, 5].map(c => total(none).getCell(c).value)).toEqual(['Not entered', 'Not entered', 'Not entered', 'Not entered']);
    expect(block(none).value).toBe('Not entered');
    expect([3, 4].map(c => total(some).getCell(c).value)).toEqual(['Not entered', 'Not entered']);
    const sums = [total(some).getCell(2), total(some).getCell(5), block(some)];
    expect(sums.map(result)).toEqual([15, 15, 15]);
    for (const c of sums) expect(formula(c)).toMatch(/^SU/);
  });

  it('writes real numbers and real dates, in local time', async () => {
    const ws = (await open(data)).getWorksheet('Bills')!;
    const first = ws.getRow(5), b = data.bills[0];
    expect(first.getCell(9).value).toBe(b.total);
    expect(first.getCell(9).numFmt).toContain('#,##0.00');
    const at = first.getCell(1).value as Date;
    expect(at).toBeInstanceOf(Date);
    expect([at.getUTCDate(), at.getUTCHours(), at.getUTCMinutes()]).toEqual([b.completedAt.getDate(), b.completedAt.getHours(), b.completedAt.getMinutes()]);
  });

  it('keeps formula-looking text as text, and Arabic as it is', async () => {
    const tricky = sampleReport(1);
    tricky.products = [{ productId: '1', productName: '=1+1', unitsSold: 1, revenue: 5 }, { productId: '2', productName: 'مندي لحم', unitsSold: 1, revenue: 4 },
      { productId: '3', productName: '@SUM(A1)', unitsSold: 1, revenue: 3 }];
    const ws = (await open(tricky)).getWorksheet('Products')!;
    expect([5, 6, 7].map(r => ws.getCell(r, 1).value)).toEqual(['=1+1', 'مندي لحم', '@SUM(A1)']);
    expect(ws.getCell(5, 1).type).toBe(ExcelJS.ValueType.String);
  });

  it('cuts text at the longest a cell can hold', async () => {
    const long = sampleReport(1);
    long.expenses![0].description = 'x'.repeat(40_000);
    expect(String((await open(long)).getWorksheet('Expenses')!.getCell(5, 3).value)).toHaveLength(32_767);
  });

  it('names the archive on the sheets that leave archived bills out, only when some are missing', async () => {
    const note = (wb: ExcelJS.Workbook) => String(wb.getWorksheet('Categories')!.getCell(3, 1).value);
    expect(note(await open({ ...data, archive: 'ARCHIVED' }))).not.toContain('ARCHIVED');
    expect(note(await open({ ...data, archive: 'ARCHIVED', bills: data.bills.slice(1) }))).toContain('ARCHIVED');
  });

  it('says so when a sheet is empty or the bills are cut short', async () => {
    const empty = sampleReport(1);
    const wb = await open({ ...empty, products: [], bills: empty.bills.slice(0, 2) });
    expect(wb.getWorksheet('Products')!.getCell(5, 1).value).toBe('Nothing in this period');
    expect(wb.getWorksheet('Bills')!.getCell(3, 1).value).toMatch(/^2 of \d+ bills are listed/);
  });

  it('is ready to filter and print', async () => {
    const ws = (await open(data)).getWorksheet('Bills')!;
    expect(ws.autoFilter).toBeTruthy();
    expect(ws.views[0]).toMatchObject({ state: 'frozen', ySplit: 4, showGridLines: false });
    expect(ws.pageSetup).toMatchObject({ paperSize: 9, orientation: 'landscape', fitToWidth: 1, fitToHeight: 0, printTitlesRow: '1:4' });
    expect(ws.headerFooter.oddFooter).toContain('Cedar && Co');
  });
});
