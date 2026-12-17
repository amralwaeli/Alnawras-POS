import { downloadExcel, type XReport, type XSheet, type XSummary } from '../../../lib/excelReport';
import { localDateStr } from '../../../lib/date';
import { supabase } from '../../../lib/supabase';
import { ReportsController as RC, MAX_BILLS, type CompletedOrderRow, type ProductSaleRow, type SalesSummary } from '../../controllers/ReportsController';
import { getExpenses } from '../../controllers/ExpenseController';
import { ShiftController } from '../../controllers/ShiftController';
import type { Expense } from '../../models/types';
import { DELIVERY_APPS, DELIVERY_NOTE, deliveryDays, sumDelivery, type DeliveryShift } from '../../models/deliverySales';
import { categoryLabel } from '../accounting/ExpenseForm';
import { archiveNote, rangeText, type Range } from './period';
import {
  CASHIER_NOTE, billCols, byDayCols, cancelledBillCols, cancelledItemCols, cashierCols, categoryCols, deliveryCols, discountCols,
  expenseCols, productCols, refundCols, toExcel, waiterCols,
} from './reportColumns';

export interface ReportData {
  summary: SalesSummary;
  products: ProductSaleRow[];
  /** get_detail_report's JSON. */
  detail: any;
  bills: CompletedOrderRow[];
  /** null: the viewer may not see expenses, so the workbook has no trace of them. */
  expenses: Expense[] | null;
  /** Shifts opened in the period; null: the branch has no delivery sales to show. */
  delivery?: DeliveryShift[] | null;
  /** Said on the sheets made from the bills in the database, when some of the period's bills are archived. */
  archive?: string;
}

const num = (n: number) => n.toLocaleString('en-US');
/** The server lists at most `shown` rows but counts them all: say so when some are missing. */
const cut = (shown: number, all: number) => (all > shown ? `Only the latest ${num(shown)} of ${num(all)} are listed. Choose a shorter period to list them all.` : undefined);

/** The period's report as workbook sheets: the Reports page plus every bill. Left out: Peak Hours, Tables, "Most cancelled items",
 *  "Cancellations by staff", the daily chart and the comparison with the previous period. */
export function reportSheets({ summary: s, products, detail: d, bills, expenses, delivery, archive }: ReportData): { summary: XSummary; sheets: XSheet[] } {
  const complete = bills.length >= s.orders;
  const billNote = complete ? undefined
    : bills.length >= MAX_BILLS ? cut(bills.length, s.orders)
      : `${num(bills.length)} of ${num(s.orders)} bills are listed. The older ones are archived; their totals are still in Summary and Sales by day.`;

  const left = complete ? '' : archive;
  const notes = (...list: (string | undefined)[]) => list.filter(Boolean).join('. ') || undefined;

  const spent = new Map<string, { count: number; amount: number }>();
  for (const e of expenses ?? []) {
    const x = spent.get(e.category) ?? { count: 0, amount: 0 };
    spent.set(e.category, { count: x.count + 1, amount: x.amount + e.amount });
  }
  const methods = [...new Set([...Object.keys(s.byMethod), ...Object.keys(s.refundsByMethod)])];

  const sheet = (name: string, ...tables: XSheet['tables']): XSheet => ({ name, tables });
  const c = d?.cancellations, list = (x: any) => (x ?? []) as any[];
  const refunds = list(d?.refunds?.list), dropped = list(c?.bill_list), voided = list(c?.list);
  const discounted = bills.filter(b => b.discount > 0)
    .map(b => ({ at: b.completedAt, bill: b.billNumber, type: b.orderType, table: b.tableNumber, cashier: b.cashierName, discount: b.discount, total: b.total }));

  const apps = sumDelivery(delivery ?? []);
  return {
    summary: {
      delivery: delivery ? { note: DELIVERY_NOTE, rows: DELIVERY_APPS.map(a => ({ label: a.label, amount: apps[a.key] ?? null })) } : undefined,
      gross: s.revenue, refunds: s.refunds, bills: s.orders, items: s.items, tax: s.tax, discounts: s.discount,
      expenses: expenses && [...spent].map(([k, v]) => ({ label: categoryLabel(k), ...v })).sort((a, b) => b.amount - a.amount),
      byMethod: methods.map(m => ({ label: m.toUpperCase(), amount: (s.byMethod[m] ?? 0) - (s.refundsByMethod[m] ?? 0) })).sort((a, b) => b.amount - a.amount),
      byType: Object.entries(s.byType).map(([t, count]) => ({
        label: t.charAt(0).toUpperCase() + t.slice(1), count,
        amount: complete ? bills.reduce((sum, b) => sum + (b.orderType === t ? b.total : 0), 0) : null,
      })).sort((a, b) => b.count - a.count),
    },
    sheets: [
      sheet('Sales by day', toExcel('Sales by day', byDayCols, s.byDay, 'Before refunds')),
      sheet('Products', toExcel('Products sold', productCols, [...products].sort((a, b) => b.revenue - a.revenue), 'Item sales before tax and discounts')),
      sheet('Categories', toExcel('Sales by category', categoryCols, list(d?.by_category), notes('Item sales before tax and discounts', left))),
      sheet('Bills', toExcel('Paid bills', billCols, bills, billNote)),
      ...(expenses ? [sheet('Expenses', toExcel('Expenses', expenseCols, expenses))] : []),
      ...(delivery ? [sheet('Delivery apps', toExcel('Delivery apps', deliveryCols, deliveryDays(delivery), DELIVERY_NOTE))] : []),
      sheet('Staff and cashiers',
        toExcel('Sales by waiter / staff', waiterCols, list(d?.by_waiter), notes('Items each person added to bills that were paid', left)),
        toExcel('Payments taken by cashier', cashierCols, list(d?.by_cashier), notes(CASHIER_NOTE, left))),
      sheet('Discounts & cancellations',
        toExcel('Discounted bills', discountCols, discounted, billNote),
        toExcel('Cancelled items', cancelledItemCols, voided, notes(cut(voided.length, Number(c?.items ?? 0)), left)),
        toExcel('Cancelled bills', cancelledBillCols, dropped, notes(cut(dropped.length, Number(c?.bills ?? 0)), left)),
        toExcel('Refunds', refundCols, refunds, notes(cut(refunds.length, Number(d?.refunds?.count ?? 0)), left))),
    ],
  };
}

/** Loads the whole period and saves it as one Excel workbook, every part up to the same moment. Throws when any part fails: never half a report. */
export async function exportReport({ branchId, range, by, withExpenses, withDelivery, step }: {
  branchId: string; range: Range; by: string; withExpenses: boolean; withDelivery: boolean; step: (text: string) => void;
}): Promise<void> {
  const ok = <T,>(r: { success: boolean; data?: T; error?: string }): T => { if (!r.success) throw new Error(r.error); return r.data!; };
  step('Loading…');
  // One end for every part: a bill paid while this runs is in none of them. On the server's clock (0076), as the shift close.
  const { data: serverMs, error: clockErr } = await supabase.rpc('server_time_ms');
  if (clockErr) throw clockErr;
  const to = new Date(Math.max(range.from.getTime(), Math.min(range.to.getTime(), Number(serverMs))));
  const [summary, products, detail, expenses, delivery] = await Promise.all([
    RC.getSalesSummary(branchId, range.from, to).then(ok),
    RC.getProductSales(branchId, range.from, to).then(ok),
    RC.getDetailReport(branchId, range.from, to).then(ok),
    // Expenses have a date but no time: the whole period, like the page (one dated later this month counts there too).
    withExpenses ? getExpenses(branchId, range.from, range.to).then(ok) : null,
    withDelivery ? ShiftController.getDeliverySales(branchId, range.from, to).then(ok) : null,
  ]);
  const bills = ok(await RC.getAllBills(branchId, range.from, to, true, n => step(`Loading bills ${num(n)}…`)));
  step('Writing the file…');
  const report: XReport = { report: 'Sales report', dates: rangeText(range), by, ...reportSheets({ summary, products, detail, bills, expenses, delivery, archive: archiveNote(range) }) };
  await downloadExcel(`report-${localDateStr(range.from)}-to-${localDateStr(new Date(range.to.getTime() - 1))}`, report);
}
