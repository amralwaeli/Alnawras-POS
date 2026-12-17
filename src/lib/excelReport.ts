/**
 * The one place the app writes Excel files. Takes plain data, gives a styled, print-ready .xlsx:
 * real numbers and dates, totals as formulas with their result stored (so they also show in
 * Protected View and phone viewers). exceljs is large, so it loads only when someone exports.
 */
import type { Cell, Workbook, Worksheet } from 'exceljs';
import { BUSINESS_NAME, LOGO_URL } from './branding';
import { CURRENCY } from './currency';
import { formatDateTime, toDate } from './date';
import { round2 } from './money';
import { isNativeApp } from './platform';
import { loadPart, saveFile } from './saveFile';

export type XType = 'money' | 'number' | 'date' | 'datetime';
export interface XCol {
  label: string;
  value: (row: any) => unknown;
  /** Left out: text, or a plain number. */
  type?: XType;
  /** true = added up in the total row; [a, b] = total of column a / total of column b (averages). */
  total?: true | [number, number];
  /** Bars inside the cells, sized by value. */
  bar?: boolean;
}
export interface XTable { title: string; note?: string; cols: XCol[]; rows: any[] }
export interface XSheet { name: string; tables: XTable[] }

/** The Summary sheet. Amounts are what the Reports page shows. */
export interface XSummary {
  gross: number; refunds: number; bills: number; items: number; tax: number; discounts: number;
  /** null: the viewer may not see expenses. */
  expenses: { label: string; count: number; amount: number }[] | null;
  byMethod: { label: string; amount: number }[];
  /** amount is null when the bills could not all be loaded; the share is then by number of bills. */
  byType: { label: string; count: number; amount: number | null }[];
  /** Sales on delivery apps, settled outside the restaurant: a block of its own, in no other figure. amount null = not entered. */
  delivery?: { note: string; rows: { label: string; amount: number | null }[] };
}
export interface XReport {
  report: string; dates: string; by: string;
  summary?: XSummary;
  sheets: XSheet[];
  business?: string;
  logo?: { base64: string; width: number; height: number } | null;
}

const DARK = 'FF292524', ORANGE = 'FFC2410C', PEACH = 'FFFED7AA', SOFT = 'FFFFEDD5', ZEBRA = 'FFFFF7ED', BAR = 'FFFDBA74', LINE = 'FFE7E5E4', GREY = 'FF57534E', WHITE = 'FFFFFFFF';
const EMPTY = 'Nothing in this period';

const fill = (argb: string) => ({ type: 'pattern' as const, pattern: 'solid' as const, fgColor: { argb } });
const font = (o: object = {}) => ({ name: 'Calibri', size: 11, ...o });
/** "_)" leaves a little room after the number: LibreOffice sometimes drops a right indent. */
const numFmt = (type?: XType) => {
  const cur = `"${CURRENCY.replace(/"/g, '')} "`;
  return type === 'money' ? `${cur}#,##0.00_)_);[Red]-${cur}#,##0.00_)_)` : type === 'number' ? '#,##0_)_)' : type === 'date' ? 'dd/mm/yyyy' : type === 'datetime' ? 'dd/mm/yyyy h:mm AM/PM' : 'General';
};
const letter = (n: number): string => (n > 26 ? letter(Math.floor((n - 1) / 26)) : '') + String.fromCharCode(65 + (n - 1) % 26);

/** What goes in the cell. exceljs writes a Date's UTC clock, so local time is moved there first. */
function cellValue(v: unknown, type?: XType): string | number | Date | null {
  if (v === null || v === undefined || v === '' || v === '—') return null;
  if (type === 'date' || type === 'datetime') {
    const d = toDate(v as Date | string);
    return d && new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), ...(type === 'datetime' ? [d.getHours(), d.getMinutes(), d.getSeconds()] : [])));
  }
  if (type) return typeof v === 'string' && isNaN(Number(v)) ? v : round2(Number(v) || 0);   // words such as "Not entered" stay words
  return typeof v === 'number' ? v : String(v).slice(0, 32_767);   // Excel's limit for one cell; a string is always stored as text, so "=1+1" never runs
}

/** Roughly how many characters the cell needs. */
const textLength = (v: ReturnType<typeof cellValue>, type?: XType) =>
  v === null ? 0 : type === 'money' ? CURRENCY.length + 4 + (Number(v)).toLocaleString('en-US', { minimumFractionDigits: 2 }).length
    : type === 'datetime' ? 20 : type === 'date' ? 11 : String(v).length;

/** Dark business band, then the report name on a lighter band. */
function bands(ws: Worksheet, business: string, subtitle: string, lastCol: number, big: boolean) {
  ([[1, business, DARK, WHITE, big ? 22 : 16, big ? 48 : 30], [2, subtitle, PEACH, DARK, big ? 14 : 12, big ? 26 : 22]] as const).forEach(([r, text, bg, ink, size, height]) => {
    ws.mergeCells(r, 1, r, lastCol);
    const c = ws.getCell(r, 1);
    c.value = text;
    c.font = font({ size, bold: true, color: { argb: ink } });
    c.fill = fill(bg);
    c.alignment = { vertical: 'middle', horizontal: 'left', indent: 1, shrinkToFit: true };
    ws.getRow(r).height = height;
  });
}

function pageSetup(ws: Worksheet, business: string, dates: string, o: { landscape: boolean; titles: string; onePage?: boolean }) {
  ws.pageSetup = {
    paperSize: 9, orientation: o.landscape ? 'landscape' : 'portrait', fitToPage: true, fitToWidth: 1, fitToHeight: o.onePage ? 1 : 0, horizontalCentered: true,
    margins: { left: 0.4, right: 0.4, top: 0.5, bottom: 0.7, header: 0.3, footer: 0.3 }, printTitlesRow: o.titles,
  };
  const plain = (s: string) => s.replace(/&/g, '&&');
  ws.headerFooter.oddFooter = `&L${plain(business)}&CPage &P of &N&R${plain(dates)}`;
}

const paint = (c: Cell, o: { bg?: string; ink?: string; bold?: boolean }) => {
  if (o.bg) c.fill = fill(o.bg);
  c.font = font({ bold: o.bold, color: { argb: o.ink ?? DARK } });
};

/** Header, rows and total row from `at`; returns the next free row. */
function writeTable(ws: Worksheet, t: XTable, at: number, lastCol: number, widths: number[], filtered: boolean): number {
  t.cols.forEach((c, i) => {
    const cell = ws.getCell(at, i + 1);
    cell.value = c.label;
    paint(cell, { bg: SOFT, bold: true });
    cell.border = { bottom: { style: 'medium', color: { argb: ORANGE } } };
    cell.alignment = { vertical: 'middle', wrapText: true, horizontal: c.type === 'money' || c.type === 'number' ? 'right' : 'left', indent: 1 };
    widths[i] = Math.max(widths[i] ?? 0, c.bar ? 28 : 0, c.label.length + (filtered ? 7 : 4));
  });
  ws.getRow(at).height = 24;
  if (!t.rows.length) {
    ws.mergeCells(at + 1, 1, at + 1, lastCol);
    const c = ws.getCell(at + 1, 1);
    c.value = EMPTY;
    c.font = font({ italic: true, color: { argb: GREY } });
    c.alignment = { horizontal: 'center', vertical: 'middle' };
    ws.getRow(at + 1).height = 30;
    return at + 2;
  }

  const first = at + 1, last = at + t.rows.length;
  const sums = t.cols.map(() => 0);
  const words: (string | null)[] = t.cols.map(() => '');   // what a column says instead of any number ("Not entered"); null once it has one
  t.rows.forEach((r, n) => t.cols.forEach((c, i) => {
    const cell = ws.getCell(first + n, i + 1);
    const v = cellValue(c.value(r), c.type);
    cell.value = v;
    cell.numFmt = numFmt(c.type);
    paint(cell, n % 2 ? { bg: ZEBRA } : {});
    cell.border = { bottom: { style: 'hair', color: { argb: LINE } } };
    cell.alignment = { vertical: 'middle', wrapText: !c.type, horizontal: typeof v === 'number' || c.type === 'money' ? 'right' : 'left', indent: c.type && typeof v === 'number' ? 0 : 1 };
    if (typeof v === 'number') { sums[i] += v; words[i] = null; }
    else if (words[i] === '' && typeof v === 'string') words[i] = v;
    widths[i] = Math.max(widths[i], textLength(v, c.type) + 4);
  }));
  if (filtered) ws.autoFilter = { from: { row: at, column: 1 }, to: { row: last, column: t.cols.length } };

  t.cols.forEach((c, i) => {
    if (!c.bar) return;
    ws.addConditionalFormatting({
      ref: `${letter(i + 1)}${first}:${letter(i + 1)}${last}`,
      rules: [{ type: 'dataBar', priority: 1, cfvo: [{ type: 'num', value: 0 }, { type: 'max' }], color: { argb: BAR }, gradient: false } as any],
    });
  });

  if (!t.cols.some(c => c.total)) return last + 1;
  const end = last + 1;
  t.cols.forEach((c, i) => {
    const cell = ws.getCell(end, i + 1);
    if (i === 0) cell.value = 'Total';
    if (c.total === true && words[i]) cell.value = words[i];
    else if (c.total === true) {
      const range = `${letter(i + 1)}${first}:${letter(i + 1)}${last}`;
      // With a filter on, SUBTOTAL adds up the rows still showing.
      cell.value = { formula: filtered ? `SUBTOTAL(109,${range})` : `SUM(${range})`, result: round2(sums[i]) };
    } else if (c.total) {
      const [a, b] = c.total;
      cell.value = { formula: `IF(${letter(b + 1)}${end}=0,0,${letter(a + 1)}${end}/${letter(b + 1)}${end})`, result: sums[b] ? round2(sums[a] / sums[b]) : 0 };
    }
    cell.numFmt = numFmt(c.type).replace('[Red]', '');   // red on orange can't be read
    paint(cell, { bg: ORANGE, ink: WHITE, bold: true });
    cell.alignment = { vertical: 'middle', horizontal: i === 0 ? 'left' : 'right', indent: i ? 0 : 1 };
    widths[i] = Math.max(widths[i], c.total ? textLength(round2(sums[i]), c.type) + 5 : 0);
  });
  ws.getRow(end).height = 22;
  return end + 1;
}

function addListSheet(wb: Workbook, s: XSheet, r: XReport & { business: string }) {
  const ws = wb.addWorksheet(s.name.replace(/[\\/*?:[\]]/g, '-').slice(0, 31));
  const single = s.tables.length === 1;
  const lastCol = Math.max(...s.tables.map(t => t.cols.length));
  const widths: number[] = [];
  bands(ws, r.business, `${single ? s.tables[0].title : s.name}  ·  ${r.dates}`, lastCol, false);

  const line = (row: number, text: string, o: object) => {
    ws.mergeCells(row, 1, row, lastCol);
    const c = ws.getCell(row, 1);
    c.value = text;
    c.font = font(o);
    c.alignment = { horizontal: 'left', vertical: 'middle', wrapText: true, indent: 1 };
    return c;
  };
  let at = 4;
  if (single) {
    line(3, s.tables[0].note ?? '', { size: 10, italic: true, color: { argb: GREY } });
    if ((s.tables[0].note ?? '').length > 90) ws.getRow(3).height = 28;
    writeTable(ws, s.tables[0], at, lastCol, widths, s.tables[0].rows.length > 0);
  } else {
    for (const t of s.tables) {
      line(at, t.title, { size: 13, bold: true, color: { argb: ORANGE } });
      if (t.note) line(++at, t.note, { size: 10, italic: true, color: { argb: GREY } });
      at = writeTable(ws, t, at + 1, lastCol, widths, false) + 1;
    }
  }
  const wide = widths.map(w => Math.min(42, Math.max(11, w)));
  const spare = 70 - wide.reduce((a, b) => a + b, 0);   // a two-column list still fills a page
  if (spare > 0) wide[0] += Math.min(spare, 30);
  wide.forEach((w, i) => { ws.getColumn(i + 1).width = w; });
  ws.views = [{ showGridLines: false, state: 'frozen', ySplit: single ? 4 : 2 }];
  pageSetup(ws, r.business, r.dates, { landscape: lastCol >= 7, titles: single ? '1:4' : '1:2' });
}

/** A sectioned statement: label, number, amount, share. */
function addSummarySheet(wb: Workbook, s: XSummary, r: XReport & { business: string }) {
  const ws = wb.addWorksheet('Summary');
  [46, 14, 24, 18].forEach((w, i) => { ws.getColumn(i + 1).width = w; });
  bands(ws, r.business, r.report, 4, true);
  if (r.logo) {
    const h = 54, w = Math.min(150, h * r.logo.width / r.logo.height);
    ws.addImage(wb.addImage({ base64: r.logo.base64, extension: 'png' }), { tl: { col: 0.06, row: 0.08 }, ext: { width: w, height: h } } as any);
    ws.getCell(1, 1).alignment = { vertical: 'middle', horizontal: 'left', indent: Math.ceil(w / 8) + 1, shrinkToFit: true };
  }
  let at = 4;
  for (const [k, v] of [['Dates covered', r.dates], ['Generated at', formatDateTime(new Date())], ['Generated by', r.by]]) {
    const a = ws.getCell(at, 1), b = ws.getCell(at, 2);
    ws.mergeCells(at, 2, at, 4);
    a.value = k; b.value = v;
    paint(a, { bg: DARK, ink: WHITE, bold: true }); paint(b, { bold: true });
    a.alignment = b.alignment = { horizontal: 'left', indent: 1, vertical: 'middle' };
    b.border = { bottom: { style: 'thin', color: { argb: LINE } } };
    ws.getRow(at++).height = 20;
  }

  type Num = number | { formula: string; result: number } | null;
  const row = (label: string, count: Num, amount: Num | string, share: Num, o: { bg?: string; ink?: string; bold?: boolean; amountType?: XType } = {}) => {
    const type = o.amountType ?? 'money';
    [label, count, amount, share].forEach((v, i) => {
      const c = ws.getCell(at, i + 1);
      c.value = v as any;
      c.numFmt = i === 1 ? numFmt('number') : i === 2 ? (o.ink ? numFmt(type).replace('[Red]', '') : numFmt(type)) : i === 3 ? '0.0%_)_);-0.0%_)_)' : 'General';
      paint(c, o);
      c.alignment = { vertical: 'middle', horizontal: i ? 'right' : 'left', indent: i ? 0 : o.bold ? 1 : 2, wrapText: !i };
      if (!o.bg) c.border = { bottom: { style: 'hair', color: { argb: LINE } } };
    });
    ws.getRow(at).height = 20;
    return at++;
  };
  const section = (title: string, count = '', amount = '', share = '') => {
    at++;
    [title, count, amount, share].forEach((v, i) => {
      const c = ws.getCell(at, i + 1);
      c.value = v;
      paint(c, { bg: SOFT, bold: true });
      c.border = { bottom: { style: 'medium', color: { argb: ORANGE } } };
      c.alignment = { vertical: 'middle', horizontal: i ? 'right' : 'left', indent: 1 };
    });
    ws.getRow(at++).height = 22;
  };
  const total = { bg: ORANGE, ink: WHITE, bold: true };
  const ratio = (cell: string, of: string, a: number, b: number) => ({ formula: `IF(${of}=0,0,${cell}/${of})`, result: b ? a / b : 0 });
  const sum = (col: string, from: number, to: number, result: number) => ({ formula: `SUM(${col}${from}:${col}${to})`, result: round2(result) });
  const note = (text: string) => {
    ws.mergeCells(at, 1, at, 4);
    const c = ws.getCell(at, 1);
    c.value = text;
    c.font = font({ size: 10, italic: true, color: { argb: GREY } });
    c.alignment = { wrapText: true, horizontal: 'left', vertical: 'middle', indent: 1 };
    ws.getRow(at++).height = 28;
  };

  const net = round2(s.gross - s.refunds);
  section('Sales', 'Bills', 'Amount', '% of net sales');
  const netRow = at + 2;
  row('Gross sales', s.bills, s.gross, ratio(`C${at}`, `C$${netRow}`, s.gross, net));
  row('Refunds', null, s.refunds ? -s.refunds : 0, ratio(`C${at}`, `C$${netRow}`, -s.refunds, net));
  row('Net sales', null, sum('C', netRow - 2, netRow - 1, net), ratio(`C${at}`, `C$${netRow}`, net, net), total);

  section('For information', '', '', '');
  row('Tax (already inside sales)', null, s.tax, null);
  row('Discounts given (already taken off)', null, s.discounts, null);
  row('Items sold', null, s.items, null, { amountType: 'number' });
  row('Average bill', null, { formula: `IF(B${netRow - 2}=0,0,C${netRow - 2}/B${netRow - 2})`, result: s.bills ? round2(s.gross / s.bills) : 0 }, null);

  if (s.expenses) {
    const spent = round2(s.expenses.reduce((a, e) => a + e.amount, 0));
    section('Expenses', 'Entries', 'Amount', '% of net sales');
    const first = at;
    for (const e of s.expenses) row(e.label, e.count, e.amount, ratio(`C${at}`, `C$${netRow}`, e.amount, net));
    if (!s.expenses.length) row(EMPTY, null, 0, null);
    const spentRow = row('Total expenses', sum('B', first, at - 1, s.expenses.reduce((a, e) => a + e.count, 0)), sum('C', first, at - 1, spent), ratio(`C${at}`, `C$${netRow}`, spent, net), total);
    at++;
    const after = round2(net - spent);
    row('After expenses', null, { formula: `C${netRow}-C${spentRow}`, result: after }, ratio(`C${at}`, `C$${netRow}`, after, net), { bg: DARK, ink: WHITE, bold: true });
    note('Net sales minus the recorded expenses. This is not full profit: salaries not paid yet and stock cost are not taken off.');
  }

  const split = (title: string, rows: { label: string; count?: number; amount: number | null }[]) => {
    const byCount = rows.some(x => x.amount === null), counted = rows.some(x => x.count !== undefined);
    const col = byCount ? 'B' : 'C';
    const of = (x: typeof rows[number]) => (byCount ? x.count ?? 0 : x.amount ?? 0);
    const all = rows.reduce((a, x) => a + of(x), 0), bills = rows.reduce((a, x) => a + (x.count ?? 0), 0);
    section(title, counted ? 'Bills' : '', byCount ? '' : 'Amount', byCount ? '% of bills' : '% of total');
    const first = at, end = at + rows.length;
    if (!rows.length) { row(EMPTY, null, null, null); return; }
    for (const x of rows) row(x.label, x.count ?? null, x.amount, ratio(`${col}${at}`, `${col}$${end}`, of(x), all));
    row('Total', counted ? sum('B', first, end - 1, bills) : null, byCount ? null : sum('C', first, end - 1, all), ratio(`${col}${end}`, `${col}$${end}`, all, all), total);
  };
  split('Sales by payment method (after refunds)', s.byMethod);
  split('Sales by order type (before refunds)', s.byType);

  if (s.delivery) {
    section('Delivery apps (not included in revenue)', '', 'Amount');
    const first = at;
    for (const x of s.delivery.rows) row(x.label, null, x.amount ?? 'Not entered', null);
    const entered = s.delivery.rows.some(x => x.amount !== null);
    row('Total delivery apps', null, entered ? sum('C', first, at - 1, s.delivery.rows.reduce((a, x) => a + (x.amount ?? 0), 0)) : 'Not entered', null, { bg: PEACH, bold: true });
    note(s.delivery.note);
  }

  ws.views = [{ showGridLines: false, state: 'frozen', ySplit: 2 }];
  pageSetup(ws, r.business, r.dates, { landscape: false, titles: '1:2', onePage: true });
}

export async function buildWorkbook(report: XReport): Promise<Workbook> {
  const mod: any = await loadPart(import('exceljs'));
  const wb: Workbook = new (mod.default ?? mod).Workbook();
  const r = { ...report, business: report.business ?? BUSINESS_NAME };
  wb.creator = r.business;
  wb.created = new Date();
  if (r.summary) addSummarySheet(wb, r.summary, r);
  for (const s of r.sheets) addListSheet(wb, s, r);
  return wb;
}

/** The restaurant logo as a PNG on white; null when there is none or it can't be read (the report goes out without it). */
function loadLogo(url: string): Promise<XReport['logo']> {
  if (!url) return Promise.resolve(null);
  return new Promise(done => {
    setTimeout(() => done(null), 8000);
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onerror = () => done(null);
    img.onload = () => {
      try {
        const s = Math.min(1, 320 / Math.max(img.naturalWidth, img.naturalHeight)), pad = 8;
        const c = document.createElement('canvas');
        c.width = Math.round(img.naturalWidth * s) + pad * 2;
        c.height = Math.round(img.naturalHeight * s) + pad * 2;
        const ctx = c.getContext('2d')!;
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, c.width, c.height);
        ctx.drawImage(img, pad, pad, c.width - pad * 2, c.height - pad * 2);
        done({ base64: c.toDataURL('image/png'), width: c.width, height: c.height });
      } catch { done(null); }
    };
    img.src = url;
  });
}

/** Builds the workbook and gives it to the person (download, or the share sheet in the Android app). */
export async function downloadExcel(filename: string, report: XReport): Promise<void> {
  const wb = await buildWorkbook({ ...report, logo: report.summary ? await loadLogo(LOGO_URL) : null });
  const blob = new Blob([await wb.xlsx.writeBuffer()], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  await saveFile(blob, `${filename}.xlsx`, isNativeApp());
}
