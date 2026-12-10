import { useEffect, useState } from 'react';
import { usePOS } from '../../context/POSContext';
import { TrendingUp, TrendingDown, DollarSign, Download, Plus, X } from 'lucide-react';
import { fmt, CURRENCY } from '../../../lib/currency';
import { supabase } from '../../../lib/supabase';
import { downloadCsv } from '../../../lib/csv';
import { toast } from 'sonner';
import { usePeriod, PeriodPicker } from '../reports/period';
import { ReportsController } from '../../controllers/ReportsController';
import { formatDate } from '../../../lib/date';
import { useSearchParams } from 'react-router';
import { ExpenseForm, EXPENSE_CATEGORIES, categoryLabel } from './ExpenseForm';
import { ShiftManagementView } from './ShiftManagementView';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../../components/ui/tabs';

const catColors: Record<string, string> = {
  utilities: 'bg-blue-500', supplies: 'bg-purple-500', rent: 'bg-amber-500',
  salary: 'bg-emerald-500', maintenance: 'bg-orange-500', other: 'bg-gray-400',
};

export function AccountingView() {
  const { expenses, currentUser, setExpenses } = usePOS();
  // Shifts live here as a tab for the back office (the cashier keeps their own Shift page).
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') === 'shifts' ? 'shifts' : 'overview';
  // Revenue and expenses for the SAME chosen period (revenue used to be today's,
  // expenses all-time). Revenue comes from the database by date paid (0033).
  const p = usePeriod('month');
  const [revenue, setRevenue] = useState(0);
  useEffect(() => {
    if (!currentUser?.branchId) return;
    let cancelled = false;
    ReportsController.getSalesSummary(currentUser.branchId, p.range.from, p.range.to).then(r => {
      if (cancelled) return;
      if (r.success) setRevenue(r.data!.revenue); else toast.error(`Could not load revenue: ${r.error}`);
    });
    return () => { cancelled = true; };
  }, [currentUser?.branchId, p.range]);
  const [showModal, setShowModal] = useState(false);

  // ── Load expenses from Supabase on mount ─────────────────────────────────
  useEffect(() => {
    if (!currentUser?.branchId) return;
    supabase
      .from('expenses')
      .select('*')
      .eq('branch_id', currentUser.branchId)
      .order('date', { ascending: false })
      .then(({ data }) => {
        if (data) setExpenses(data.map((e: any) => ({
          id: e.id,
          branchId: e.branch_id,
          category: e.category,
          description: e.description,
          amount: Number(e.amount),
          date: new Date(e.date),
          createdBy: e.created_by,
          createdByName: e.created_by_name,
          status: e.status ?? 'approved',
          receipt: e.receipt,
          employeeId: e.employee_id ?? undefined,
          employeeName: e.employee_name ?? undefined,
          fromDrawer: !!e.from_drawer,
        })));
      });
  }, [currentUser?.branchId]);

  if (!currentUser) return null;

  // ── Totals ────────────────────────────────────────────────────────────────
  const periodExpenses = expenses.filter(e => new Date(e.date) >= p.range.from && new Date(e.date) < p.range.to);
  const totalExpenses = periodExpenses.reduce((s, e) => s + e.amount, 0);
  const totalRevenue  = revenue;
  const netIncome     = totalRevenue - totalExpenses;

  // ── Export CSV: the period chosen at the top, bills fetched from the database ──
  const [exporting, setExporting] = useState(false);
  const exportCSV = async () => {
    setExporting(true);
    const { from, to } = p.range;
    const res = await ReportsController.getCompletedOrders(currentUser.branchId, from, to, 5000);
    setExporting(false);
    if (!res.success) { toast.error(`Export failed: ${res.error}`); return; }
    const rows: string[][] = [['Date', 'Type', 'Description', 'Category', `Amount (${CURRENCY})`]];
    [...res.data!].reverse().forEach(o => rows.push([
      formatDate(o.completedAt),
      'Revenue',
      `Bill #${o.billNumber ?? '-'} - ${o.orderType === 'dine-in' ? `Table ${o.tableNumber}` : o.orderType}`,
      'sales',
      o.total.toFixed(2),
    ]));
    [...periodExpenses]
      .sort((x, y) => new Date(x.date).getTime() - new Date(y.date).getTime())
      .forEach(e => rows.push([formatDate(e.date), 'Expense', e.employeeName ? `${e.employeeName} — ${e.description}` : e.description, e.category, `-${e.amount.toFixed(2)}`]));
    const day = (d: Date) => d.toISOString().split('T')[0];
    downloadCsv(`smartpos-${day(from)}-to-${day(new Date(to.getTime() - 1))}.csv`, rows);
    toast.success(res.data!.length >= 5000 ? 'Report downloaded (first 5000 bills)' : 'Report downloaded');
  };

  return (
    <div className="h-full overflow-y-auto bg-gray-50">
      <div className="p-4 sm:p-6 space-y-4 sm:space-y-6 max-w-5xl">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Accounting</h1>
          <p className="text-gray-500 text-sm mt-0.5">Financial overview, expenses and shifts</p>
        </div>
        <Tabs value={tab} onValueChange={v => setParams(v === 'shifts' ? { tab: 'shifts' } : {}, { replace: true })}>
        <TabsList>
          <TabsTrigger value="overview">Overview</TabsTrigger>
          <TabsTrigger value="shifts">Shifts</TabsTrigger>
        </TabsList>
        <TabsContent value="shifts" className="mt-4">
          <ShiftManagementView />
        </TabsContent>
        <TabsContent value="overview" className="mt-4 space-y-4 sm:space-y-6">
        <PeriodPicker p={p} />

        {/* Summary cards */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div className="bg-emerald-50 rounded-2xl p-5 border border-emerald-100">
            <div className="inline-flex size-10 items-center justify-center rounded-xl bg-emerald-100 text-emerald-600 mb-3"><TrendingUp className="size-5" /></div>
            <p className="text-sm text-gray-500">Total Revenue</p>
            <p className="text-2xl font-bold text-emerald-700 break-words">{fmt(totalRevenue)}</p>
          </div>
          <div className="bg-red-50 rounded-2xl p-5 border border-red-100">
            <div className="inline-flex size-10 items-center justify-center rounded-xl bg-red-100 text-red-600 mb-3"><TrendingDown className="size-5" /></div>
            <p className="text-sm text-gray-500">Total Expenses</p>
            <p className="text-2xl font-bold text-red-700 break-words">{fmt(totalExpenses)}</p>
          </div>
          <div className={`${netIncome >= 0 ? 'bg-blue-50 border-blue-100' : 'bg-red-50 border-red-100'} rounded-2xl p-5 border`}>
            <div className={`inline-flex size-10 items-center justify-center rounded-xl ${netIncome >= 0 ? 'bg-blue-100 text-blue-600' : 'bg-red-100 text-red-600'} mb-3`}><DollarSign className="size-5" /></div>
            <p className="text-sm text-gray-500">Net Income</p>
            <p className={`text-2xl font-bold break-words ${netIncome >= 0 ? 'text-blue-700' : 'text-red-700'}`}>{fmt(netIncome)}</p>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* Expenses list */}
          <div className="bg-white rounded-2xl border border-gray-100 overflow-hidden">
            <div className="px-4 sm:px-5 py-4 border-b border-gray-100 flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-semibold text-gray-900">Recent Expenses</h2>
              <button
                onClick={() => setShowModal(true)}
                className="min-h-11 flex items-center gap-1.5 text-xs font-medium px-3 py-1.5 bg-gray-900 text-white rounded-lg hover:bg-gray-800 transition-colors"
              >
                <Plus className="size-3.5" /> Add
              </button>
            </div>
            <div className="divide-y divide-gray-50">
              {periodExpenses.slice(0, 10).map(e => (
                <div key={e.id} className="px-4 sm:px-5 py-3.5 flex items-center justify-between hover:bg-gray-50 transition-colors">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-gray-900 break-words" dir="auto">
                      {e.employeeName ? `${e.employeeName} — ` : ''}{e.description}
                    </p>
                    <div className="flex flex-wrap items-center gap-2 mt-0.5">
                      <span className={`inline-block size-2 rounded-full ${catColors[e.category] ?? 'bg-gray-400'}`} />
                      <span className="text-xs text-gray-500">{categoryLabel(e.category)}</span>
                      <span className="text-xs text-gray-500">·</span>
                      <span className="text-xs text-gray-500">{formatDate(e.date)}</span>
                    </div>
                  </div>
                  <p className="text-sm font-bold text-red-600 shrink-0 ml-3 whitespace-nowrap">-{fmt(e.amount)}</p>
                </div>
              ))}
              {periodExpenses.length === 0 && (
                <div className="py-12 text-center text-gray-500 text-sm">No expenses in this period</div>
              )}
            </div>
          </div>

          {/* Breakdown */}
          <div className="bg-white rounded-2xl border border-gray-100 overflow-hidden">
            <div className="px-5 py-4 border-b border-gray-100">
              <h2 className="font-semibold text-gray-900">Expense Breakdown</h2>
            </div>
            <div className="p-4 sm:p-5 space-y-4">
              {EXPENSE_CATEGORIES.map(cat => {
                const total = periodExpenses.filter(e => e.category === cat).reduce((s, e) => s + e.amount, 0);
                const pct   = totalExpenses > 0 ? (total / totalExpenses) * 100 : 0;
                return (
                  <div key={cat}>
                    <div className="flex items-center justify-between gap-3 mb-1.5">
                      <div className="flex items-center gap-2">
                        <span className={`inline-block size-2.5 rounded-full ${catColors[cat]}`} />
                        <span className="text-sm font-medium text-gray-700">{categoryLabel(cat)}</span>
                      </div>
                      <span className="text-sm text-gray-500 whitespace-nowrap">{fmt(total)}</span>
                    </div>
                    <div className="w-full bg-gray-100 rounded-full h-1.5">
                      <div className={`${catColors[cat]} h-1.5 rounded-full transition-all duration-500`} style={{ width: `${pct}%` }} />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        {/* Export */}
        <div className="bg-white rounded-2xl border border-gray-100 p-4 sm:p-5">
          <h2 className="font-semibold text-gray-900 mb-1">Export Reports</h2>
          <p className="text-xs text-gray-500 mb-4">Paid bills and expenses for the period chosen at the top</p>
          <button
            onClick={() => void exportCSV()}
            disabled={exporting}
            className="flex items-center gap-3 min-h-11 p-4 border-2 border-gray-100 rounded-xl hover:border-amber-400 hover:bg-amber-50 transition-all text-left group disabled:opacity-50"
          >
            <Download className="size-4 text-gray-500 group-hover:text-amber-600 shrink-0 transition-colors" />
            <span className="text-sm font-semibold text-gray-800">{exporting ? 'Preparing…' : 'Download CSV for the selected period'}</span>
          </button>
        </div>
        </TabsContent>
        </Tabs>
      </div>

      {/* ── Add Expense Modal ── */}
      {showModal && (
        <div
          className="fixed inset-0 bg-black/40 backdrop-blur-sm flex items-center justify-center p-4 z-50"
          onClick={e => e.target === e.currentTarget && setShowModal(false)}
        >
          <div className="bg-white rounded-2xl p-4 sm:p-6 w-full max-w-md max-h-[90dvh] overflow-y-auto shadow-2xl">
            <div className="flex items-center justify-between mb-5">
              <h3 className="font-bold text-lg text-gray-900">Add Expense</h3>
              <button onClick={() => setShowModal(false)} aria-label="Close" className="size-11 -m-1.5 flex items-center justify-center hover:bg-gray-100 rounded-lg transition-colors">
                <X className="size-4" />
              </button>
            </div>

            <ExpenseForm
              defaultCategory="utilities"
              paidByOptions={['drawer', 'other']}
              showDate
              onCancel={() => setShowModal(false)}
              onSaved={e => { setExpenses(prev => [e, ...prev]); toast.success('Expense added'); setShowModal(false); }}
            />
          </div>
        </div>
      )}
    </div>
  );
}
