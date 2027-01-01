import { useState, type ReactNode } from 'react';
import { fmt } from '../../../lib/currency';
import { formatDateTime, formatTime } from '../../../lib/date';
import type { CompletedOrderRow } from '../../controllers/ReportsController';
import { BillDialog } from './BillDialog';
import { billPlace } from './reportColumns';

/** The one paid-bills list (Reports overview, the Shift page, and Paid Bills when accounting is off).
 *  "View" opens the full bill: reprint, and refunds for staff who take payments. */
export function PaidBillsList({ title, orders, loading, error, emptyText, showDate, filters, filtered, note }: {
  title: string;
  orders: CompletedOrderRow[];
  loading: boolean;
  error?: string;
  emptyText: string;
  /** Paid at as date + time (Reports periods); otherwise time only. */
  showDate?: boolean;
  /** Filter controls under the title. */
  filters?: ReactNode;
  /** A filter is on, so the totals above are not about these bills. */
  filtered?: boolean;
  note?: string;
}) {
  const [openBill, setOpenBill] = useState<string | null>(null);
  // Payment methods changed from here, by row: rows loaded again already have the new one.
  const [changed, setChanged] = useState(new Map<CompletedOrderRow, string>());
  return (
    <div className="bg-white rounded-2xl border border-gray-100 overflow-hidden">
      <div className="px-5 py-4 border-b border-gray-100">
        <h2 className="font-semibold text-gray-900">{title}</h2>
        {note && <p className="text-xs text-gray-500 mt-0.5">{note}</p>}
        {orders.length >= 300 && !filtered && <p className="text-xs text-gray-500 mt-0.5">Showing the latest 300 — the totals above include all.</p>}
        {error && <p className="text-sm text-red-600 mt-1" role="alert">{error}</p>}
        {filters}
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[860px]">
          <thead>
            <tr className="bg-gray-50 text-left">
              {['Bill', 'Table / Type', 'Taken by', 'Cashier', 'Payment', 'Total', 'Paid at', ''].map(h => (
                <th key={h} className="field-label px-5 py-3 uppercase whitespace-nowrap">{h}</th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-50">
            {orders.map(o => (
              <tr key={o.id} className="hover:bg-gray-50 transition-colors">
                <td className="px-5 py-3.5 text-sm font-mono text-gray-600">#{o.billNumber ?? '—'}</td>
                <td className="px-5 py-3.5 text-sm font-medium text-gray-900">{billPlace(o)}</td>
                <td className="px-5 py-3.5 text-sm text-gray-600 break-words" dir="auto">{o.takenBy}</td>
                <td className="px-5 py-3.5 text-sm text-gray-600" dir="auto">{o.cashierName ?? '—'}</td>
                <td className="px-5 py-3.5 text-sm text-gray-600">{changed.get(o) ?? o.paymentMethod ?? '—'}</td>
                <td className="px-5 py-3.5 text-sm font-bold text-gray-900 whitespace-nowrap">{fmt(o.total)}</td>
                <td className="px-5 py-3.5 text-sm text-gray-500 whitespace-nowrap">{showDate ? formatDateTime(o.completedAt) : formatTime(o.completedAt)}</td>
                <td className="px-3 py-2">
                  <button onClick={() => setOpenBill(o.id)} aria-label={`View bill ${o.billNumber ?? ''}`}
                    className="min-h-11 text-xs font-semibold px-3 py-2 bg-white border border-gray-200 rounded-xl text-gray-600 hover:bg-gray-50">
                    View
                  </button>
                </td>
              </tr>
            ))}
            {!loading && orders.length === 0 && (
              <tr><td colSpan={8} className="px-5 py-12 text-center text-gray-500 text-sm">{emptyText}</td></tr>
            )}
            {loading && orders.length === 0 && (
              <tr><td colSpan={8} className="px-5 py-12 text-center text-gray-500 text-sm">Loading…</td></tr>
            )}
          </tbody>
        </table>
      </div>
      <BillDialog orderId={openBill} onClose={() => setOpenBill(null)}
        onMethodChanged={(id, method) => setChanged(c => new Map(c).set(orders.find(o => o.id === id)!, method.toUpperCase()))} />
    </div>
  );
}
