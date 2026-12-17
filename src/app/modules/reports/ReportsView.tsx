import { useMemo, useRef, useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import { DollarSign, ShoppingCart, Package, TrendingUp, TrendingDown, Wallet, ArrowUpDown, Search } from 'lucide-react';
import { usePOS } from '../../context/POSContext';
import { useBranch } from '../../context/BranchContext';
import { permissionsFor } from '../../models/types';
import { BILL_METHODS, offeredMethods } from '../../models/paymentMethods';
import { fmt } from '../../../lib/currency';
import { friendlyError } from '../../../lib/errors';
import { formatDate, localDateStr } from '../../../lib/date';
import { ReportsController as RC, billNumberForms, type BillFilter, type CompletedOrderRow, type ProductSaleRow, type SalesSummary } from '../../controllers/ReportsController';
import { ExcelButton } from '../../components/ExcelButton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../../components/ui/tabs';
import { usePeriod, PeriodPicker, previousRange, comparisonText, pctChange, rangeText, archiveNote, type Period, type Range } from './period';
import { PaidBillsList } from './PaidBillsList';
import { CategoriesTab, HoursTab, StaffTab, TablesTab, DiscountsTab, CancellationsTab, Shell, Table, TableExcel, ReportRange, useReport, type TabProps } from './DetailReports';
import { ExpensesTab } from './ExpensesTab';
import { byDayCols, productCols } from './reportColumns';
import { exportReport } from './exportReport';
import { DeliveryApps } from './DeliveryApps';

type SortKey = 'unitsSold' | 'revenue';

function ProductPerformanceTab({ branchId, range }: TabProps) {
  const d = useReport<ProductSaleRow[]>(() => RC.getProductSales(branchId, range.from, range.to), [branchId, range], 'Failed to load product sales');
  const rows = d.data ?? [];
  const [sortKey, setSortKey] = useState<SortKey>('unitsSold');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');

  const sorted = useMemo(() => {
    const copy = [...rows];
    copy.sort((a, b) => (a[sortKey] - b[sortKey]) * (sortDir === 'asc' ? 1 : -1));
    return copy;
  }, [d.data, sortKey, sortDir]);

  const totalUnits = rows.reduce((s, r) => s + r.unitsSold, 0);
  const totalRevenue = rows.reduce((s, r) => s + r.revenue, 0);

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) setSortDir(d => d === 'asc' ? 'desc' : 'asc');
    else { setSortKey(key); setSortDir('desc'); }
  };

  return (
    <Shell d={d}>
      <div className="flex justify-end">
        <TableExcel title="Products sold" file="product-sales" cols={productCols} rows={sorted} />
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 sm:gap-4">
        <div className="bg-amber-50 rounded-2xl p-5 border border-amber-100">
          <p className="text-sm text-gray-500">Products Sold</p>
          <p className="text-xl sm:text-2xl font-bold text-amber-700">{rows.length}</p>
        </div>
        <div className="bg-blue-50 rounded-2xl p-5 border border-blue-100">
          <p className="text-sm text-gray-500">Total Units</p>
          <p className="text-xl sm:text-2xl font-bold text-blue-700">{totalUnits}</p>
        </div>
        <div className="bg-emerald-50 rounded-2xl p-5 border border-emerald-100 col-span-2 sm:col-span-1">
          <p className="text-sm text-gray-500">Total Revenue</p>
          <p className="text-xl sm:text-2xl font-bold text-emerald-700 break-words">{fmt(totalRevenue)}</p>
        </div>
      </div>

      <div className="bg-white rounded-2xl border border-gray-100 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[520px]">
            <thead>
              <tr className="bg-gray-50 text-left">
                <th className="field-label px-5 py-3 uppercase">Product</th>
                <th className="field-label px-5 py-3 uppercase">
                  <button onClick={() => toggleSort('unitsSold')} className="flex items-center gap-1 hover:text-gray-600">
                    Units Sold <ArrowUpDown className="size-3" />
                  </button>
                </th>
                <th className="field-label px-5 py-3 uppercase">
                  <button onClick={() => toggleSort('revenue')} className="flex items-center gap-1 hover:text-gray-600">
                    Revenue <ArrowUpDown className="size-3" />
                  </button>
                </th>
                <th className="field-label px-5 py-3 uppercase">Avg Price</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-50">
              {sorted.length === 0 ? (
                <tr><td colSpan={4} className="px-5 py-12 text-center text-gray-500 text-sm">No sales in this period</td></tr>
              ) : sorted.map(r => (
                <tr key={r.productId} className="hover:bg-gray-50 transition-colors">
                  <td className="px-5 py-3.5 text-sm font-medium text-gray-900 break-words" dir="auto">{r.productName}</td>
                  <td className="px-5 py-3.5 text-sm text-gray-600">{r.unitsSold}</td>
                  <td className="px-5 py-3.5 text-sm font-bold text-gray-900 whitespace-nowrap">{fmt(r.revenue)}</td>
                  <td className="px-5 py-3.5 text-sm text-gray-500 whitespace-nowrap">{fmt(r.unitsSold > 0 ? r.revenue / r.unitsSold : 0)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </Shell>
  );
}

/** The headline figures of one period. Refunds lower sales on the day they are made; the RPC's revenue stays gross. */
function figures(s: SalesSummary) {
  const net = s.revenue - s.refunds;
  return { net, expenses: s.expenses, after: net - s.expenses, orders: s.orders, tax: s.tax, items: s.items, average: s.revenue / Math.max(1, s.orders), discount: s.discount };
}

/** Up or down against the previous period. `good`: which direction is good news (0 = neither). */
function Change({ now, before, good, money }: { now: number; before: number; good: 1 | 0 | -1; money: boolean }) {
  const c = now === before ? 0 : pctChange(now, before);
  if (c === null) return <p className="mt-1 text-xs text-gray-600">Before: {money ? fmt(before) : before}</p>;
  const tone = !c || !good ? 'text-gray-600' : c * good > 0 ? 'text-emerald-700' : 'text-red-700';
  return <p className={`mt-1 text-xs font-semibold ${tone}`}>{!c ? 'No change' : <><span aria-hidden="true">{c > 0 ? '\u25B2' : '\u25BC'}</span> {Math.abs(c)}% {c > 0 ? 'up' : 'down'}</>}</p>;
}

/** The period's headline numbers: Reports overview, and today's on the admin dashboard.
 *  Reports adds the change against `previous`, and expenses for those who may see them. Expenses have a
 *  date but no time, so they can't be cut "up to the same time": a running period compares only the sales.
 *  A previous period without bills compares nothing, except the expenses it had. */
export function OverviewNumbers({ summary, loading, previous, withExpenses }: {
  summary: SalesSummary | null; loading?: boolean; previous?: { summary: SalesSummary; partial: boolean } | null;
  /** Reports: may this person see expenses? Left out on the admin dashboard, which shows them as a small line. */
  withExpenses?: boolean;
}) {
  const { hasFeature } = useBranch();
  if (!summary) return <p className="py-6 text-sm text-gray-600" role="status">{loading ? 'Loading…' : 'Could not load the numbers. Check the connection and refresh the page.'}</p>;
  const now = figures(summary);
  // Every method the branch offers, in the payment window's order, then whatever else the period has money in or out by.
  const stored = Object.keys({ ...summary.byMethod, ...summary.refundsByMethod });
  const methods = [...new Set<string>([...offeredMethods(BILL_METHODS, hasFeature, stored), ...stored])];
  const before = previous && figures(previous.summary);
  const compared = (key: keyof ReturnType<typeof figures>) => !!before
    && !(previous.partial && (key === 'expenses' || key === 'after'))
    && (before.orders > 0 || (key === 'expenses' && before.expenses > 0));
  const kpis = ([
    { key: 'net',      label: 'Revenue',        money: true,  good: 1,  icon: DollarSign,   bg: 'bg-emerald-50', ic: 'bg-emerald-100 text-emerald-600', vc: 'text-emerald-700' },
    { key: 'expenses', label: 'Expenses',       money: true,  good: -1, icon: TrendingDown, bg: 'bg-red-50',     ic: 'bg-red-100 text-red-600',         vc: 'text-red-700' },
    { key: 'after',    label: 'After Expenses', money: true,  good: 1,  icon: Wallet,       bg: 'bg-sky-50',     ic: 'bg-sky-100 text-sky-600',         vc: now.after < 0 ? 'text-red-700' : 'text-sky-700' },
    { key: 'orders',   label: 'Bills Paid',     money: false, good: 1,  icon: ShoppingCart, bg: 'bg-blue-50',    ic: 'bg-blue-100 text-blue-600',       vc: 'text-blue-700' },
    { key: 'tax',      label: 'Tax Collected',  money: true,  good: 0,  icon: TrendingUp,   bg: 'bg-purple-50',  ic: 'bg-purple-100 text-purple-600',   vc: 'text-purple-700' },
    { key: 'items',    label: 'Items Sold',     money: false, good: 1,  icon: Package,      bg: 'bg-amber-50',   ic: 'bg-amber-100 text-amber-600',     vc: 'text-amber-700' },
    { key: 'average',  label: 'Average Bill',   money: true,  good: 1,  icon: DollarSign,   bg: 'bg-teal-50',    ic: 'bg-teal-100 text-teal-600',       vc: 'text-teal-700' },
    { key: 'discount', label: 'Discounts',      money: true,  good: -1, icon: TrendingUp,   bg: 'bg-rose-50',    ic: 'bg-rose-100 text-rose-600',       vc: 'text-rose-700' },
  ] as const).filter(k => withExpenses || (k.key !== 'expenses' && k.key !== 'after'));

  return (
    <>
      <div className={`grid grid-cols-2 lg:grid-cols-3 ${withExpenses ? 'xl:grid-cols-4' : ''} gap-3 sm:gap-4`}>
        {kpis.map(s => (
          <div key={s.label} className={`${s.bg} rounded-2xl p-4 sm:p-5 border border-black/5 min-w-0`}>
            <div className={`inline-flex size-10 items-center justify-center rounded-xl ${s.ic} mb-3`}><s.icon className="size-5" /></div>
            <p className="text-sm text-gray-500 mb-0.5">{s.label}</p>
            <p className={`text-xl sm:text-2xl font-bold break-words ${s.vc}`}>{s.money ? fmt(now[s.key]) : now[s.key]}</p>
            {compared(s.key) && <Change now={now[s.key]} before={before![s.key]} good={s.good} money={s.money} />}
          </div>
        ))}
      </div>
      {withExpenses && <p className="text-xs text-gray-600">After Expenses is revenue minus the recorded expenses. It is not full profit: salaries not paid yet and stock cost are not taken off.</p>}
      <div className="flex flex-wrap gap-2 text-sm text-gray-600">
        {methods.map(m => (
          <span key={m} className="bg-white border border-gray-100 rounded-xl px-3 py-1.5"><b className="uppercase">{m}</b> {fmt((summary.byMethod[m] ?? 0) - (summary.refundsByMethod[m] ?? 0))}</span>
        ))}
        {summary.refunds > 0 && <span className="bg-red-50 border border-red-100 text-red-700 rounded-xl px-3 py-1.5">Refunds −{fmt(summary.refunds)}</span>}
        {summary.discount > 0 && <span className="bg-white border border-gray-100 rounded-xl px-3 py-1.5">Discounts {fmt(summary.discount)}</span>}
      </div>

      {Object.keys(summary.byType).length > 0 && (
        <div className="flex flex-wrap gap-2 text-sm text-gray-600">
          {Object.entries(summary.byType).map(([t, c]) => (
            <span key={t} className="bg-white border border-gray-100 rounded-xl px-3 py-1.5 capitalize"><b>{t}</b> {Number(c)} bills</span>
          ))}
          {withExpenses === undefined && summary.expenses > 0 && <span className="bg-white border border-gray-100 rounded-xl px-3 py-1.5">Expenses {fmt(summary.expenses)}</span>}
        </div>
      )}
    </>
  );
}

/** One bar per day of the period, days without sales included. The table under it has the same numbers. */
function DayChart({ byDay, range }: { byDay: SalesSummary['byDay']; range: Range }) {
  const sales = new Map(byDay.map(d => [d.day, d.revenue]));
  const days: { day: string; revenue: number }[] = [];
  const end = Math.min(range.to.getTime(), Date.now());
  for (const d = new Date(range.from); d.getTime() < end; d.setDate(d.getDate() + 1)) {
    const day = localDateStr(d);
    days.push({ day, revenue: sales.get(day) ?? 0 });
  }
  if (days.length < 2 || !byDay.length) return null;
  const best = days.reduce((a, b) => (b.revenue > a.revenue ? b : a));
  return (
    <figure className="bg-white rounded-2xl border border-gray-100 p-4 sm:p-5">
      <figcaption className="flex flex-wrap justify-between gap-x-4 gap-y-1 mb-3">
        <span className="font-semibold text-gray-900">Daily sales</span>
        <span className="text-sm text-gray-600">Best day: {formatDate(best.day)} · <b className="whitespace-nowrap">{fmt(best.revenue)}</b></span>
      </figcaption>
      <div aria-hidden="true">
        <div className={`flex items-end h-36 border-b border-gray-200 ${days.length > 62 ? '' : 'gap-0.5'}`}>
          {days.map(d => (
            <div key={d.day} title={`${formatDate(d.day)}: ${fmt(d.revenue)}`} className="group flex-1 h-full flex items-end justify-center">
              <div className="w-full max-w-10 rounded-t bg-emerald-600 group-hover:bg-emerald-800" style={{ height: `${(d.revenue / Math.max(best.revenue, 0.01)) * 100}%` }} />
            </div>
          ))}
        </div>
        <div className="flex justify-between text-xs text-gray-500 mt-1"><span>{formatDate(days[0].day)}</span><span>{formatDate(days[days.length - 1].day)}</span></div>
      </div>
    </figure>
  );
}

const select = 'min-h-11 px-3 border border-gray-200 rounded-xl text-sm bg-white';

/** The period's paid bills. Filters run in the database, so they cover the whole period, not only the bills loaded. */
function PeriodBills({ branchId, range, summary }: TabProps & { summary: SalesSummary | null }) {
  const { users } = usePOS();
  const [filter, setFilter] = useState<BillFilter>({});
  const [cashiers, setCashiers] = useState<string[]>([]);
  const { data, loading, error } = useReport<CompletedOrderRow[]>(async () => {
    const o = await RC.getCompletedOrders(branchId, range.from, range.to, 300, true, filter);
    // Cashiers who are no longer on the staff list still show up here.
    setCashiers(c => [...new Set([...c, ...(o.data ?? []).flatMap(b => b.cashierName?.split(', ') ?? [])])]);
    return o;
  }, [branchId, range, filter], 'Could not load the bills');
  const orders = data ?? [];

  const names = [...new Set([...users.filter(u => permissionsFor(u).canProcessPayments).map(u => u.name.trim()), ...cashiers])].sort((a, b) => a.localeCompare(b));
  // Keep a chosen value listed even when the new period has none of it.
  const options = (counts: Record<string, number> | undefined, chosen?: string) => [...new Set([...Object.keys(counts ?? {}), ...(chosen ? [chosen] : [])])];
  const pick = (key: keyof BillFilter) => ({
    value: filter[key] ?? '', className: select,
    onChange: (e: { target: { value: string } }) => setFilter({ ...filter, [key]: e.target.value || undefined }),
  });
  const active = !!(filter.method || filter.orderType || filter.cashier);

  return (
    <PaidBillsList title="Paid Bills" orders={orders} loading={loading} error={error} showDate
      emptyText={error ? '—' : active ? 'No bills match these filters' : 'No bills paid in this period'} filtered={active} note={archiveNote(range)}
      filters={
        <div className="flex flex-wrap items-center gap-2 mt-3">
          <select aria-label="Payment method" {...pick('method')}>
            <option value="">All payments</option>
            {options(summary?.byMethod, filter.method).map(m => <option key={m} value={m}>{m.toUpperCase()}</option>)}
          </select>
          <select aria-label="Order type" {...pick('orderType')}>
            <option value="">All order types</option>
            {options(summary?.byType, filter.orderType).map(t => <option key={t} value={t}>{t.charAt(0).toUpperCase() + t.slice(1)}</option>)}
          </select>
          <select aria-label="Cashier" {...pick('cashier')}>
            <option value="">All cashiers</option>
            {names.map(c => <option key={c} value={c}>{c}</option>)}
          </select>
          {active && (
            <>
              <button type="button" onClick={() => setFilter({})} className="min-h-11 px-3 text-sm font-semibold text-gray-700 underline">Clear filters</button>
              <span className="text-sm text-gray-600" role="status">
                {loading ? 'Loading…' : error ? '' : orders.length >= 300 ? 'More than 300 bills may match; the latest 300 are listed'
                  : `${orders.length} bills · ${fmt(orders.reduce((s, o) => s + o.total, 0))}`}
              </span>
            </>
          )}
        </div>
      } />
  );
}

function OverviewTab({ branchId, range, period, withExpenses, withDelivery }: TabProps & { period: Period; withExpenses: boolean; withDelivery: boolean }) {
  const d = useReport(async () => {
    const prev = previousRange(period, range);
    const [s, b] = await Promise.all([
      RC.getSalesSummary(branchId, range.from, range.to),
      prev && RC.getSalesSummary(branchId, prev.from, prev.to),
    ]);
    return { success: s.success, error: s.error, data: s.data && {
      summary: s.data, previous: prev && b?.data ? { summary: b.data, partial: prev.partial } : null,   // the comparison is extra: without it the numbers still show
      comparison: prev && b?.data ? comparisonText(prev, b.data.orders > 0, withExpenses) : '',
    } };
  }, [branchId, range], 'Could not load the report');
  const data = d.data;

  return (
    <div className="space-y-6">
      <Shell d={d}>
        {data?.comparison && <p className="text-sm text-gray-600">{data.comparison}</p>}
        <OverviewNumbers summary={data?.summary ?? null} previous={data?.previous} withExpenses={withExpenses} />
        <DayChart byDay={data?.summary.byDay ?? []} range={range} />
        <Table title="Sales by day" note="Before refunds" file="sales-by-day" rows={data?.summary.byDay ?? []} cols={byDayCols} />
      </Shell>

      {withDelivery && <DeliveryApps branchId={branchId} range={range} title="Delivery apps" list canEdit={withExpenses} />}

      <PeriodBills branchId={branchId} range={range} summary={data?.summary ?? null} />
    </div>
  );
}

const TABS = [
  ['overview', 'Overview'], ['expenses', 'Expenses'], ['products', 'Products'], ['categories', 'Categories'], ['hours', 'Peak Hours'],
  ['staff', 'Staff'], ['tables', 'Tables'], ['discounts', 'Discounts'], ['cancellations', 'Cancellations'],
];

export function ReportsView() {
  const { currentUser } = usePOS();
  const { hasFeature } = useBranch();
  const p = usePeriod('today');
  const [tab, setTab] = useState('overview');
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<{ number: string; orders: CompletedOrderRow[]; loading: boolean; error?: string } | null>(null);
  const search = useRef(0);   // only the latest search may show its answer
  if (!currentUser) return null;

  // Same rule as the Accounting page: managers and supervisors open Reports but not the expense details.
  const withExpenses = permissionsFor(currentUser).canManageAccounting && hasFeature('accounting');
  const withDelivery = hasFeature('accounting');   // typed on the Shift screen, which is part of that module
  const props = { branchId: currentUser.branchId, range: p.range };

  const clear = () => { search.current++; setQuery(''); setFound(null); };
  const find = async (e: FormEvent) => {
    e.preventDefault();
    if (!query.trim()) return clear();
    const forms = billNumberForms(query);
    if (!forms) return toast.error('A bill number has digits only, for example 1452');
    const n = ++search.current;
    setFound({ number: forms[0], orders: [], loading: true });
    const res = await RC.findBills(currentUser.branchId, forms);
    if (n !== search.current) return;
    setFound({ number: forms[0], orders: res.data ?? [], loading: false, error: res.success ? undefined : friendlyError(res.error, 'Could not search the bills') });
  };

  return (
    <div className="h-full overflow-y-auto bg-gray-50">
      <div className="p-4 sm:p-6 space-y-6 max-w-5xl">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold text-gray-900">Reports</h1>
            <p className="text-gray-500 text-sm mt-0.5">Sales by the date bills were paid</p>
          </div>
          <form onSubmit={find} role="search" className="flex gap-2 w-full sm:w-auto">
            <div className="relative flex-1 sm:w-56 sm:flex-none">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-gray-500" aria-hidden="true" />
              <input value={query} onChange={e => setQuery(e.target.value)} inputMode="numeric" enterKeyHint="search" maxLength={12}
                aria-label="Bill number, any date" placeholder="Bill number, any date"
                className="w-full min-h-11 pl-9 pr-3 border border-gray-200 rounded-xl text-sm bg-white" />
            </div>
            <button type="submit" className="min-h-11 px-4 rounded-xl bg-gray-900 text-white text-sm font-semibold">Find</button>
            {found && <button type="button" onClick={clear} className="min-h-11 px-4 rounded-xl bg-white border border-gray-200 text-sm font-semibold text-gray-700">Clear</button>}
          </form>
        </div>

        {found ? (
          <PaidBillsList title={`Bill #${found.number}, all dates`} orders={found.orders} loading={found.loading} error={found.error} showDate
            emptyText={found.error ? '—' : 'No bill with that number'} />
        ) : (
          <ReportRange.Provider value={p.range}>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <PeriodPicker p={p} />
              <ExcelButton label="Export Excel" disabled={p.invalid} className="bg-orange-700 text-white hover:bg-orange-800"
                run={step => exportReport({ ...props, by: currentUser.name, withExpenses, withDelivery, step })} />
            </div>
            {!p.invalid && (
              <Tabs value={tab} onValueChange={setTab}>
                {/* Wraps onto more lines, so no report is hidden off the edge of a small screen. */}
                <TabsList className="h-auto w-full sm:w-fit flex-wrap justify-start">
                  {TABS.filter(([v]) => withExpenses || v !== 'expenses').map(([v, label]) => (
                    <TabsTrigger key={v} value={v} className="flex-none h-auto min-h-11 px-3">{label}</TabsTrigger>
                  ))}
                </TabsList>

                <TabsContent value="overview" className="mt-4"><OverviewTab {...props} period={p.period} withExpenses={withExpenses} withDelivery={withDelivery} /></TabsContent>
                {withExpenses && <TabsContent value="expenses" className="mt-4"><ExpensesTab {...props} /></TabsContent>}
                <TabsContent value="products" className="mt-4"><ProductPerformanceTab {...props} /></TabsContent>
                <TabsContent value="categories" className="mt-4"><CategoriesTab {...props} /></TabsContent>
                <TabsContent value="hours" className="mt-4"><HoursTab {...props} /></TabsContent>
                <TabsContent value="staff" className="mt-4"><StaffTab {...props} /></TabsContent>
                <TabsContent value="tables" className="mt-4"><TablesTab {...props} /></TabsContent>
                <TabsContent value="discounts" className="mt-4"><DiscountsTab {...props} /></TabsContent>
                <TabsContent value="cancellations" className="mt-4"><CancellationsTab {...props} /></TabsContent>
              </Tabs>
            )}
          </ReportRange.Provider>
        )}
      </div>
    </div>
  );
}
