import { fmt } from '../../../lib/currency';
import { formatDate, formatDateTime } from '../../../lib/date';
import type { XCol, XTable, XType } from '../../../lib/excelReport';
import type { CompletedOrderRow, ProductSaleRow } from '../../controllers/ReportsController';
import type { Expense } from '../../models/types';
import { DELIVERY_APPS, NOT_ENTERED, type DeliveryDay } from '../../models/deliverySales';
import { PAID_BY_LABEL, categoryLabel, paidByOf } from '../accounting/ExpenseForm';

/** One report column, shown on screen (`get`) and written to Excel (`xl` when the real value differs from the text). */
export interface Col {
  label: string;
  get: (r: any) => string | number;
  xl?: (r: any) => unknown;
  type?: XType;
  total?: XCol['total'];
  bar?: boolean;
  right?: boolean;
}

const n = Number;
export const money = (label: string, of: string | ((r: any) => number), o: Partial<Col> = {}): Col => {
  const v = typeof of === 'string' ? (r: any) => n(r[of]) : of;
  return { label, get: r => fmt(v(r)), xl: v, type: 'money', right: true, total: true, ...o };
};
export const count = (label: string, key: string): Col => ({ label, get: r => n(r[key]), type: 'number', right: true, total: true });
const when = (label: string, key = 'at'): Col => ({ label, get: r => formatDateTime(r[key]), xl: r => r[key], type: 'datetime' });
const bill: Col = { label: 'Bill', get: r => `#${r.bill ?? '—'}` };
const place = (r: any) => r.type === 'takeaway' ? 'Takeaway' : r.type === 'pickup' ? 'Pickup' : `Table ${r.table}`;
const where: Col = { label: 'Table / type', get: place };

export const byDayCols: Col[] = [
  { label: 'Day', get: r => formatDate(r.day), xl: r => r.day, type: 'date' },
  count('Bills', 'orders'),
  money('Revenue', 'revenue', { bar: true }),
  money('Average bill', r => n(r.revenue) / Math.max(1, n(r.orders)), { total: [2, 1] }),
];
export const productCols: Col[] = [
  { label: 'Product', get: (r: ProductSaleRow) => r.productName },
  count('Units sold', 'unitsSold'),
  money('Revenue', 'revenue', { bar: true }),
  money('Average price', r => r.unitsSold > 0 ? r.revenue / r.unitsSold : 0, { total: [2, 1] }),
];
export const categoryCols: Col[] = [
  { label: 'Category', get: r => r.category },
  count('Items sold', 'units'),
  money('Sales', 'revenue', { bar: true }),
];
export const waiterCols: Col[] = [
  { label: 'Staff', get: r => r.name },
  { ...count('Bills', 'bills'), total: undefined },   // two people can serve one bill, so these don't add up
  count('Items', 'items'),
  money('Sales', 'revenue'),
];
export const CASHIER_NOTE = 'By payment date; includes part-payments on open bills';
export const cashierCols: Col[] = [
  { label: 'Cashier', get: r => r.name },
  count('Payments', 'payments'),
  money('Amount', 'amount'),
];
export const discountCols: Col[] = [
  when('Paid at'), bill, where,
  { label: 'Cashier', get: r => r.cashier ?? '—' },
  money('Discount', 'discount'),
  money('Bill total', 'total'),
];
export const cancelledItemCols: Col[] = [
  when('When'),
  { label: 'Item', get: r => r.product },
  count('Qty', 'units'),
  money('Value', 'value'),
  // No bill column here, so an order without a table says which bill it was.
  { label: 'Table / type', get: r => place(r) + (r.bill && /takeaway|pickup/.test(r.type) ? ` #${r.bill}` : '') },
  { label: 'Ordered by', get: r => r.ordered_by ?? '—' },
  { label: 'Cancelled by', get: r => r.by ?? '—' },
  { label: 'Reason', get: r => r.reason ?? '—' },
];
export const cancelledBillCols: Col[] = [when('Opened'), bill, where, money('Total', 'total')];
export const refundCols: Col[] = [
  when('When'), bill, where,
  { label: 'Items', get: r => Array.isArray(r.items) ? r.items.join(', ') : (r.items ?? '—') },
  money('Amount', 'amount'),
  { label: 'Method', get: r => String(r.method ?? '—').toUpperCase() },
  { label: 'By', get: r => r.by ?? '—' },
  { label: 'Reason', get: r => r.reason ?? '—' },
];
export const expenseCols: Col[] = [
  { label: 'Date', get: (e: Expense) => formatDate(e.date), xl: e => e.date, type: 'date' },
  { label: 'Category', get: e => categoryLabel(e.category) },
  { label: 'Description', get: e => e.description },
  { label: 'Paid to', get: e => e.employeeName ?? '—' },
  { label: 'Paid from', get: e => PAID_BY_LABEL[paidByOf(e)] },
  money('Amount', 'amount'),
  { label: 'Recorded by', get: e => e.createdByName || '—' },
];
const entered = (label: string, of: (d: DeliveryDay) => number | null | undefined): Col =>
  money(label, d => Number(of(d) ?? 0), { get: d => of(d) == null ? NOT_ENTERED : fmt(Number(of(d))), xl: d => of(d) ?? NOT_ENTERED });
export const deliveryCols: Col[] = [
  { label: 'Date', get: (d: DeliveryDay) => formatDate(d.day), xl: d => d.day, type: 'date' },
  ...DELIVERY_APPS.map(a => entered(a.label, d => d[a.key])),
  entered('Total', d => d.total),
];
export const billPlace = (o: CompletedOrderRow) => o.mergedLabel ?? (o.orderType === 'dine-in' ? `Table ${o.tableNumber}` : o.orderType.charAt(0).toUpperCase() + o.orderType.slice(1));
export const billCols: Col[] = [
  when('Paid at', 'completedAt'),
  { label: 'Bill', get: (o: CompletedOrderRow) => `#${o.billNumber ?? '—'}` },
  { label: 'Table / type', get: billPlace },
  { label: 'Taken by', get: o => o.takenBy },
  { label: 'Cashier', get: o => o.cashierName ?? '—' },
  { label: 'Payment', get: o => o.paymentMethod ?? '—' },
  money('Discount', 'discount'),
  money('Tax', 'tax'),
  money('Total', 'total'),
];

/** The same table for Excel. */
export const toExcel = (title: string, cols: Col[], rows: any[], note?: string): XTable => ({
  title, note, rows, cols: cols.map(c => ({ label: c.label, value: c.xl ?? c.get, type: c.type, total: c.total, bar: c.bar })),
});
