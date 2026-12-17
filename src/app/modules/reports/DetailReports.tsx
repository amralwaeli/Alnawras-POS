import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { usePOS } from '../../context/POSContext';
import { ExcelButton } from '../../components/ExcelButton';
import { fmt } from '../../../lib/currency';
import { downloadExcel } from '../../../lib/excelReport';
import { friendlyError } from '../../../lib/errors';
import { localDateStr } from '../../../lib/date';
import { ReportsController } from '../../controllers/ReportsController';
import { archiveNote, rangeText, type Range } from './period';
import {
  CASHIER_NOTE, cancelledBillCols, cancelledItemCols, cashierCols, categoryCols, count, discountCols, money, refundCols, toExcel, waiterCols, type Col,
} from './reportColumns';

/** Every report tab shows the one period chosen above the tabs. */
export type TabProps = { branchId: string; range: Range };
/** That period, for the heading and name of the Excel files. */
export const ReportRange = createContext<Range | null>(null);

type Loaded<T> = { keys: unknown[]; data: T | null; error: string };
/** What may be shown for `keys`: only the answer loaded for exactly them, never another period's. */
export function shownFor<T>(got: Loaded<T> | null, keys: unknown[]): { data: T | null; loading: boolean; error: string } {
  const mine = got?.keys.every((k, i) => Object.is(k, keys[i])) ? got : null;
  return { data: mine?.data ?? null, loading: !mine, error: mine?.error ?? '' };
}

/** Loads a report part for `keys` (branch, period, filters). While it loads or after it fails there is no data,
 *  so old numbers can't be read or exported under new dates. `refresh` reads again and keeps what is shown meanwhile. */
export function useReport<T>(load: () => Promise<{ success: boolean; data?: T | null; error?: string }>, keys: unknown[], failed: string, refresh?: unknown) {
  const [got, setGot] = useState<Loaded<T> | null>(null);
  useEffect(() => {
    let cancelled = false;
    load().then(r => {
      if (!cancelled) setGot(r.success ? { keys, data: r.data ?? null, error: '' } : { keys, data: null, error: friendlyError(r.error, failed) });
    });
    return () => { cancelled = true; };
  }, [...keys, refresh]);
  return shownFor<T>(got, keys);
}

/** The detailed report sections (migration 0047), one tab each, sharing this loader. */
const useDetail = (branchId: string, range: Range) =>
  useReport<any>(() => ReportsController.getDetailReport(branchId, range.from, range.to), [branchId, range], 'Could not load the report');

/** One table as an Excel file, styled like the full report. */
export function TableExcel({ title, note, cols, rows, file }: { title: string; note?: string; cols: Col[]; rows: any[]; file: string }) {
  const { currentUser } = usePOS();
  const range = useContext(ReportRange);
  return (
    <ExcelButton disabled={!rows.length} run={() => downloadExcel(`${file}-${localDateStr(range?.from)}${range ? `-to-${localDateStr(new Date(range.to.getTime() - 1))}` : ''}`, {
      report: title, dates: range ? rangeText(range) : '', by: currentUser?.name ?? '', sheets: [{ name: title, tables: [toExcel(title, cols, rows, note)] }],
    })} />
  );
}

/** A titled table with an Excel download; long names wrap, wide tables scroll sideways on phones. */
export function Table({ title, note, cols, rows, file, empty = 'Nothing in this period' }: {
  title: string; note?: string; cols: Col[]; rows: any[]; file: string; empty?: string;
}) {
  return (
    <div className="bg-white rounded-2xl border border-gray-100 overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 sm:px-5 py-3 border-b border-gray-100">
        <div className="min-w-0">
          <h2 className="font-semibold text-gray-900">{title}</h2>
          {note && <p className="text-xs text-gray-500 mt-0.5">{note}</p>}
        </div>
        <TableExcel title={title} note={note} cols={cols} rows={rows} file={file} />
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[520px]">
          <thead>
            <tr className="bg-gray-50 text-left">
              {cols.map(c => <th key={c.label} className={`px-4 sm:px-5 py-2.5 text-xs font-semibold text-gray-500 uppercase tracking-wide whitespace-nowrap ${c.right ? 'text-right' : ''}`}>{c.label}</th>)}
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-50">
            {rows.map((r, i) => (
              <tr key={i} className="hover:bg-gray-50">
                {cols.map(c => <td key={c.label} dir="auto" className={`px-4 sm:px-5 py-2.5 text-sm text-gray-800 ${c.right ? 'text-right whitespace-nowrap font-semibold' : 'break-words'}`}>{c.get(r)}</td>)}
              </tr>
            ))}
            {!rows.length && <tr><td colSpan={cols.length} className="px-5 py-10 text-center text-sm text-gray-500">{empty}</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** The error, or "Loading…", or the content: tables and their Excel buttons exist only with their data. */
export function Shell({ d, children }: { d: ReturnType<typeof shownFor<unknown>>; children: ReactNode }) {
  if (d.error) return <p className="text-sm text-red-600" role="alert">{d.error}</p>;
  if (!d.data) return <p className="py-10 text-center text-sm text-gray-600" role="status">Loading…</p>;
  return <div className="space-y-5">{children}</div>;
}

/** A table made from the bills still in the database: says so when the period reaches back to months that may be archived. */
function DetailTable({ note, ...t }: Parameters<typeof Table>[0]) {
  const range = useContext(ReportRange);
  return <Table {...t} note={[note, range && archiveNote(range)].filter(Boolean).join('. ') || undefined} />;
}

export function Stat({ label, value, tone = 'text-gray-900' }: { label: string; value: ReactNode; tone?: string }) {
  return (
    <div className="bg-white rounded-2xl border border-gray-100 p-4 min-w-0">
      <p className="text-xs text-gray-500">{label}</p>
      <p className={`text-xl font-bold mt-0.5 break-words ${tone}`}>{value}</p>
    </div>
  );
}

/** Horizontal bars (share of the biggest value) for quick reading. */
export function Bars({ rows, label, value, format }: { rows: any[]; label: (r: any) => string; value: (r: any) => number; format: (n: number) => string }) {
  const max = Math.max(1, ...rows.map(value));
  return (
    <div className="bg-white rounded-2xl border border-gray-100 p-4 space-y-2">
      {rows.map((r, i) => (
        <div key={i} className="grid grid-cols-[6rem_1fr_auto] sm:grid-cols-[9rem_1fr_auto] items-center gap-2 text-sm">
          <span className="truncate text-gray-600" dir="auto">{label(r)}</span>
          <div className="h-3 rounded-full bg-gray-100 overflow-hidden"><div className="h-full rounded-full bg-orange-500" style={{ width: `${(value(r) / max) * 100}%` }} /></div>
          <span className="font-semibold text-gray-800 whitespace-nowrap">{format(value(r))}</span>
        </div>
      ))}
      {!rows.length && <p className="text-sm text-gray-500 text-center py-6">Nothing in this period</p>}
    </div>
  );
}

const n = Number;

export function CategoriesTab({ branchId, range }: TabProps) {
  const d = useDetail(branchId, range);
  const rows = d.data?.by_category ?? [];
  return (
    <Shell d={d}>
      <Bars rows={rows} label={r => r.category} value={r => n(r.revenue)} format={fmt} />
      <DetailTable title="Sales by category" note="Item sales before tax and discounts" file="sales-by-category" rows={rows} cols={categoryCols} />
    </Shell>
  );
}

export function HoursTab({ branchId, range }: TabProps) {
  const d = useDetail(branchId, range);
  const rows = d.data?.by_hour ?? [];
  const label = (h: number) => `${((h + 11) % 12) + 1} ${h < 12 ? 'am' : 'pm'}`;
  const busiest = [...rows].sort((a, b) => n(b.orders) - n(a.orders))[0];
  return (
    <Shell d={d}>
      {busiest && <p className="text-sm text-gray-600">Busiest hour: <b>{label(n(busiest.hour))}</b> ({n(busiest.orders)} bills, {fmt(n(busiest.revenue))})</p>}
      <Bars rows={rows} label={r => label(n(r.hour))} value={r => n(r.revenue)} format={fmt} />
      <DetailTable title="Sales by hour" note="When bills were paid" file="sales-by-hour" rows={rows} cols={[
        { label: 'Hour', get: r => label(n(r.hour)) },
        count('Bills', 'orders'),
        money('Revenue', 'revenue', { bar: true }),
        money('Average bill', r => n(r.revenue) / Math.max(1, n(r.orders)), { total: [2, 1] }),
      ]} />
    </Shell>
  );
}

export function StaffTab({ branchId, range }: TabProps) {
  const d = useDetail(branchId, range);
  return (
    <Shell d={d}>
      <DetailTable title="Sales by waiter / staff" note="Items each person added to bills that were paid" file="sales-by-staff" rows={d.data?.by_waiter ?? []} cols={waiterCols} />
      <DetailTable title="Payments taken by cashier" note={CASHIER_NOTE} file="payments-by-cashier" rows={d.data?.by_cashier ?? []} cols={cashierCols} />
    </Shell>
  );
}

export function TablesTab({ branchId, range }: TabProps) {
  const d = useDetail(branchId, range);
  return (
    <Shell d={d}>
      <DetailTable title="Sales by table" note="Dine-in bills paid" file="sales-by-table" rows={d.data?.by_table ?? []} cols={[
        { label: 'Table', get: r => `Table ${r.table}` },
        count('Bills', 'bills'),
        money('Revenue', 'revenue', { bar: true }),
        money('Average bill', r => n(r.revenue) / Math.max(1, n(r.bills)), { total: [2, 1] }),
      ]} />
    </Shell>
  );
}

export function DiscountsTab({ branchId, range }: TabProps) {
  const d = useDetail(branchId, range);
  const x = d.data?.discounts;
  return (
    <Shell d={d}>
      <div className="grid grid-cols-2 gap-3">
        <Stat label="Bills with a discount" value={n(x?.bills ?? 0)} />
        <Stat label="Total discount given" value={fmt(n(x?.total ?? 0))} tone="text-emerald-700" />
      </div>
      <DetailTable title="Discounted bills" file="discounts" rows={x?.list ?? []} cols={discountCols} />
    </Shell>
  );
}

export function CancellationsTab({ branchId, range }: TabProps) {
  const d = useDetail(branchId, range);
  const c = d.data?.cancellations;
  return (
    <Shell d={d}>
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <Stat label="Items cancelled" value={n(c?.units ?? 0)} tone="text-red-600" />
        <Stat label="Value cancelled" value={fmt(n(c?.value ?? 0))} tone="text-red-600" />
        <Stat label="Whole bills cancelled" value={n(c?.bills ?? 0)} />
        <Stat label="Value of those bills" value={fmt(n(c?.bills_value ?? 0))} />
      </div>
      <DetailTable title="Cancelled items" note="Items cancelled after they were sent to the kitchen" file="cancelled-items" rows={c?.list ?? []} cols={cancelledItemCols} />
      <div className="grid lg:grid-cols-2 gap-5">
        <DetailTable title="Most cancelled items" file="cancelled-by-item" rows={c?.by_item ?? []} cols={[
          { label: 'Item', get: r => r.name },
          count('Qty', 'units'),
          money('Value', 'value'),
        ]} />
        <DetailTable title="Cancellations by staff" file="cancelled-by-staff" rows={c?.by_staff ?? []} cols={[
          { label: 'Cancelled by', get: r => r.name },
          count('Items', 'items'),
          money('Value', 'value'),
        ]} />
      </div>
      <DetailTable title="Cancelled bills" file="cancelled-bills" rows={c?.bill_list ?? []} cols={cancelledBillCols} />
      <DetailTable title="Refunds" note={`${n(d.data?.refunds?.count ?? 0)} refunds · ${fmt(n(d.data?.refunds?.total ?? 0))}`} file="refunds" rows={d.data?.refunds?.list ?? []} cols={refundCols} />
    </Shell>
  );
}
