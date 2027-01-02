import { isNativeApp, isStaffPhone } from '../../../lib/platform';
import { useState, useEffect } from 'react';
import { usePOS } from '../../context/POSContext';
import { ShiftController, Shift, openOrdersMessage } from '../../controllers/ShiftController';
import { fmt, CURRENCY } from '../../../lib/currency';
import { toast } from 'sonner';
import { ReportsController, CompletedOrderRow } from '../../controllers/ReportsController';
import { PaidBillsList } from '../reports/PaidBillsList';
import { Clock, Banknote, CheckCircle, AlertCircle, FileText, ArrowRight } from 'lucide-react';
import { friendlyError } from '../../../lib/errors';
import { supabase } from '../../../lib/supabase';
import { formatTime } from '../../../lib/date';
import { ExpenseForm, categoryLabel } from './ExpenseForm';
import { StaffCashForm } from './StaffCashForm';
import { loadStaffCash, owedToStaff, type StaffCash } from '../../controllers/StaffCashController';
import { useBranch } from '../../context/BranchContext';
import { reachablePrinters } from '../../controllers/PrinterController';
import { DELIVERY_APPS, NOT_ENTERED, deliveryChanges, deliveryTotal, type DeliveryAmounts, type DeliveryTyped } from '../../models/deliverySales';
import { DeliveryFields } from '../reports/DeliveryApps';
import { PrintService, cleanPrintText, type PrintLine } from '../../services/PrintService';

/** The printed shift report: sales by payment method, the cash drawer count, and every payment
 *  out of the drawer during the shift (salary advances by employee, purchases). */
export function shiftReportLines(r: {
  businessName: string; openedBy: string; closedBy: string; openedAt: Date; closedAt: Date;
  openingCash: number; countedCash: number; debtCash: number;
  sales: { revenue: number; discount: number; orders: number; byMethod: Record<string, number> };
  /** Drawer pay-outs, plus transfer ones (payment_method 'transfer') that never touched the drawer. */
  paidOut: { category: string; description: string; amount: number; employee_name?: string | null; payment_method?: string | null }[];
  /** Refunds made during the shift; only CASH ones came out of the drawer. */
  refunds?: { bill: string | null; method: string; amount: number; reason: string }[];
  /** Their own money staff put in the drawer, and what they got back from it: neither a sale nor an expense. */
  staffCash?: Pick<StaffCash, 'kind' | 'employee_name' | 'amount' | 'note'>[];
  /** Grab / foodpanda / Shopee sales: printed on their own, never part of the sales or the cash. */
  delivery?: DeliveryAmounts;
}): PrintLine[] {
  const when = (d: Date) => d.toLocaleString('en-GB', { day: '2-digit', month: '2-digit', year: '2-digit', hour: 'numeric', minute: '2-digit', hour12: true });
  const cap = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);
  const cashSales = r.sales.byMethod.cash ?? 0;
  const drawerOut = r.paidOut.filter(e => e.payment_method !== 'transfer');
  const onlineOut = r.paidOut.filter(e => e.payment_method === 'transfer');
  const paidOutTotal = drawerOut.reduce((s, e) => s + e.amount, 0);
  const refunds = r.refunds ?? [];
  const cashRefunds = refunds.filter(f => f.method === 'cash').reduce((s, f) => s + f.amount, 0);
  const staffCash = r.staffCash ?? [];
  const staffSum = (kind: StaffCash['kind']) => staffCash.filter(c => c.kind === kind).reduce((s, c) => s + c.amount, 0);
  const staffIn = staffSum('in'), staffBack = staffSum('back');
  const expected = r.openingCash + cashSales + r.debtCash + staffIn - paidOutTotal - staffBack - cashRefunds;
  const lines: PrintLine[] = [
    { text: cleanPrintText(r.businessName).toUpperCase(), style: 'large', align: 'center' },
    { text: 'SHIFT REPORT', style: 'bold', align: 'center' },
    { text: `Opened by: ${cleanPrintText(r.openedBy)}` },
    ...(r.closedBy !== r.openedBy ? [{ text: `Closed by: ${cleanPrintText(r.closedBy)}` }] : []),
    { text: `Open:  ${when(r.openedAt)}` },
    { text: `Close: ${when(r.closedAt)}` },
    'rule',
    { text: 'SALES', style: 'bold' },
    { text: 'Bills paid', value: String(r.sales.orders) },
    { text: 'Total sales', value: fmt(r.sales.revenue), style: 'bold' },
    ...Object.entries(r.sales.byMethod).map(([m, v]) => ({ text: `  ${cap(m)}`, value: fmt(v) })),
    { text: 'Discounts given', value: fmt(r.sales.discount) },
    'rule',
    { text: 'CASH DRAWER', style: 'bold' },
    { text: 'Opening cash', value: fmt(r.openingCash) },
    { text: '+ Cash sales', value: fmt(cashSales) },
    { text: '+ Debt paid in cash', value: fmt(r.debtCash) },
    ...(staffIn ? [{ text: '+ Paid in by staff', value: fmt(staffIn) }] : []),
    { text: '- Paid out', value: fmt(paidOutTotal) },
    ...(staffBack ? [{ text: '- Paid back to staff', value: fmt(staffBack) }] : []),
    ...(cashRefunds ? [{ text: '- Cash refunds', value: fmt(cashRefunds) }] : []),
    { text: 'Expected cash', value: fmt(expected), style: 'bold' },
    { text: 'Counted cash', value: fmt(r.countedCash), style: 'bold' },
    { text: 'Difference', value: fmt(r.countedCash - expected), style: 'large' },
  ];
  const deliverySum = deliveryTotal(r.delivery ?? {});
  if (deliverySum !== null) {
    lines.push('rule', { text: 'DELIVERY APPS (NOT IN DRAWER)', style: 'bold' },
      ...DELIVERY_APPS.map(a => ({ text: a.label, value: r.delivery![a.key] == null ? NOT_ENTERED : fmt(Number(r.delivery![a.key])) })),
      { text: 'Total delivery apps', value: fmt(deliverySum), style: 'bold' });
  }
  const listPaidOut = (title: string, items: typeof r.paidOut) => {
    if (!items.length) return;
    lines.push('rule', { text: title, style: 'bold' });
    for (const e of items) {
      const who = e.employee_name ? `${cap(e.category)}: ${cleanPrintText(e.employee_name)}` : cap(e.category);
      lines.push({ text: who, value: fmt(e.amount) });
      if (e.description && e.description !== 'Salary / advance') lines.push({ text: `  ${cleanPrintText(e.description)}` });
    }
  };
  listPaidOut('CASH FROM / TO STAFF', staffCash.map(c => ({
    category: c.kind === 'in' ? 'Paid in' : 'Paid back', employee_name: c.employee_name, amount: c.amount, description: c.note ?? '' })));
  listPaidOut('PAID OUT FROM DRAWER', drawerOut);
  listPaidOut('PAID ONLINE (NOT FROM DRAWER)', onlineOut);
  if (onlineOut.length) lines.push({ text: 'Total paid online', value: fmt(onlineOut.reduce((s, e) => s + e.amount, 0)), style: 'bold' });
  if (refunds.length) {
    lines.push('rule', { text: 'REFUNDS', style: 'bold' });
    for (const f of refunds) {
      lines.push({ text: `#${f.bill ?? '-'} ${cap(f.method)}`, value: fmt(f.amount) });
      if (f.reason) lines.push({ text: `  ${cleanPrintText(f.reason).slice(0, 32)}` });
    }
  }
  lines.push('rule');
  return lines;
}

export function ShiftManagementView() {
  const { currentUser } = usePOS();
  const { businessName, hasFeature } = useBranch();

  const [currentShift, setCurrentShift] = useState<Shift | null>(null);
  const [loading, setLoading] = useState(true);
  const [cashInput, setCashInput] = useState('');
  const [openOrders, setOpenOrders] = useState<string[]>([]);
  // Kept here, not in the card: the card is off the screen while the shift is ending, and a failed end must not lose them.
  const [delivery, setDelivery] = useState<DeliveryTyped>({});
  const [savingDelivery, setSavingDelivery] = useState(false);

  useEffect(() => {
    if (currentUser) {
      ShiftController.getCurrentShift(currentUser.branchId)
        .then(r => {
          if (r.success) setCurrentShift(r.shift || null);
          setLoading(false);
        });
    }
  }, [currentUser]);

  const handleOpenShift = async () => {
    const cash = parseFloat(cashInput);
    if (isNaN(cash)) return toast.error('Enter valid opening cash');
    
    setLoading(true);
    const res = await ShiftController.openShift({
      userId: currentUser!.id,
      userName: currentUser!.name,
      branchId: currentUser!.branchId,
      openingCash: cash
    });
    setLoading(false);

    if (res.success) {
      setCurrentShift(res.shift!);
      setCashInput('');
      toast.success('Shift opened successfully');
    } else {
      toast.error(friendlyError(res.error));
    }
  };

  const handleSaveDelivery = async () => {
    const r = deliveryChanges(delivery);
    if ('error' in r) return toast.error(r.error);
    setSavingDelivery(true);
    const res = await ShiftController.saveDelivery(currentShift!.id, r.changes, true);
    setSavingDelivery(false);
    if (!res.success) return toast.error(friendlyError({ message: res.error, code: res.code }, 'Could not save the delivery sales'));
    setCurrentShift(res.shift!);
    setDelivery({});
    toast.success('Delivery sales saved');
  };

  const handleEndShift = async () => {
    const cash = parseFloat(cashInput);
    if (isNaN(cash)) return toast.error('Enter valid closing cash');
    const typed = deliveryChanges(delivery);
    if ('error' in typed) return toast.error(typed.error);

    setLoading(true);
    // No closing while a table, takeaway or pickup bill is still open (the server refuses it too, 0078).
    const open = await ShiftController.getOpenOrderLabels(currentUser!.branchId);
    if (!open.success) { setLoading(false); return toast.error(`Could not check open orders: ${friendlyError(open.error)}`); }
    setOpenOrders(open.labels!);
    if (open.labels!.length) { setLoading(false); return toast.error(openOrdersMessage(open.labels!)); }

    // Sales paid during this shift, from the database (the screen's own list only
    // held today's orders). Expected cash counts CASH payments only — card, QR and bank
    // money never enters the drawer.
    // Window end on the server's clock (0076), as the close itself (0078): a wrong tablet clock can't move it.
    const { data: serverMs, error: clockErr } = await supabase.rpc('server_time_ms');
    if (clockErr) { setLoading(false); return toast.error(`Could not total the shift: ${friendlyError(clockErr)}`); }
    const summary = await ReportsController.getSalesSummary(currentUser!.branchId, new Date(currentShift!.opened_at), new Date(Number(serverMs)));
    if (!summary.success) { setLoading(false); return toast.error(`Could not total the shift: ${summary.error}`); }
    // Cash a customer paid towards their debt is in the drawer but is not a sale.
    const { data: debtRows, error: debtErr } = await supabase.from('debt_entries').select('amount')
      .eq('kind', 'payment').eq('method', 'cash').gte('created_at', currentShift!.opened_at);
    // Money paid out of the drawer during the shift (salary advances, small purchases).
    const { data: paidOut, error: expErr } = await supabase.from('expenses')
      .select('category, description, amount, employee_name, payment_method')
      .eq('branch_id', currentUser!.branchId).or('from_drawer.eq.true,payment_method.eq.transfer').gte('created_at', currentShift!.opened_at)
      .order('created_at');
    // Refunds made during the shift (migration 0059); cash ones left the drawer.
    const { data: refundRows, error: refErr } = await supabase.from('refunds')
      .select('amount, method, reason, refunded_by_name, created_at, orders!inner(bill_number, branch_id)')
      .eq('orders.branch_id', currentUser!.branchId).gte('created_at', currentShift!.opened_at)
      .order('created_at');
    // Staff's own money put in the drawer or given back from it during the shift (0092).
    const { data: staffCash, error: staffErr } = !hasFeature('pilot') ? { data: [], error: null } : await supabase.from('staff_cash')
      .select('kind, employee_name, amount, note').eq('branch_id', currentUser!.branchId).gte('created_at', currentShift!.opened_at)
      .order('created_at');
    if (debtErr || expErr || refErr || staffErr) { setLoading(false); return toast.error(`Could not total the shift: ${friendlyError(debtErr ?? expErr ?? refErr ?? staffErr)}`); }

    const res = await ShiftController.endShift(currentShift!.id, cash, summary.data!.revenue, currentUser!.name, typed.changes);
    setLoading(false);

    if (res.success) {
      const endedShift = res.shift!;
      setCurrentShift(null);
      setCashInput('');
      setDelivery({});
      toast.success('Shift ended successfully');
      printShiftReport(shiftReportLines({
        businessName, openedBy: endedShift.user_name, closedBy: currentUser!.name, openedAt: new Date(endedShift.opened_at),
        closedAt: new Date(endedShift.closed_at ?? Date.now()), openingCash: Number(endedShift.opening_cash),
        countedCash: Number(endedShift.closing_cash ?? cash), sales: summary.data!,
        delivery: endedShift,
        debtCash: (debtRows ?? []).reduce((s, r: any) => s + Number(r.amount), 0),
        paidOut: (paidOut ?? []).map((e: any) => ({ ...e, amount: Number(e.amount) })),
        staffCash: (staffCash ?? []).map((c: any) => ({ ...c, amount: Number(c.amount) })),
        refunds: (refundRows ?? []).map((f: any) => ({ bill: f.orders?.bill_number ?? null, method: f.method, amount: Number(f.amount), reason: f.reason ?? '' })),
      }));
    } else {
      if (res.alreadyEnded) {
        const unsaved = DELIVERY_APPS.filter(a => typed.changes[a.key] != null).map(a => `${a.label} ${fmt(typed.changes[a.key]!)}`);
        if (unsaved.length) toast.warning(`Tell the manager to check that the delivery sales were saved: ${unsaved.join(', ')}`, { duration: Infinity });
        setCurrentShift(null); setCashInput(''); setDelivery({});
      }
      // A bill opened between the check above and the close: show the fresh list.
      if (res.error?.startsWith("Can't end the shift")) {
        const again = await ShiftController.getOpenOrderLabels(currentUser!.branchId);
        if (again.success) setOpenOrders(again.labels!);
      }
      toast.error(friendlyError({ code: res.code, message: res.error }));
    }
  };

  /** On the receipt (cashier) printers; on the website or with none set up, the browser's print. */
  const printShiftReport = (lines: PrintLine[]) => {
    const printers = reachablePrinters(currentUser!.branchId)
      .filter(p => (p.stations || []).includes('cashier'));
    const browserPrint = () => {
      const win = window.open('', '', 'width=400,height=600');
      if (!win) return;
      const esc = (t: string) => t.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
      win.document.write(`<html><head><title>Shift Report</title><style>body{font-family:monospace;padding:16px;max-width:360px}
        .r{display:flex;justify-content:space-between;gap:8px;margin:4px 0}.c{justify-content:center}.b{font-weight:bold}hr{border:0;border-top:1px dashed #000}</style></head>
        <body onload="window.print()">${lines.map(l => l === 'rule' ? '<hr>'
          : `<div class="r${l.align === 'center' ? ' c' : ''}${l.style ? ' b' : ''}"><span>${esc(l.text)}</span>${l.value ? `<span>${esc(l.value)}</span>` : ''}</div>`).join('')}</body></html>`);
      win.document.close();
    };
    // As printReceipt (PaymentModal). This report can't be printed again later, so no "print it on the tablet".
    if (isStaffPhone()) return toast.info('Shift report not printed: end the shift on the cashier tablet to print it');
    // In the app a browser page opens Chrome on top of SmartPos: only the receipt printer there.
    if (!isNativeApp()) return browserPrint();
    if (!printers.length) return toast.error('No receipt printer set up — add one in Printers (station: Receipts)');
    for (const p of printers) {
      void PrintService.sendToPrinter({ printerIp: p.ipAddress!, printerPort: p.port || 9100, bytes: PrintService.render(lines, p.paperWidth) })
        .then(r => r.success ? toast.success('Shift report printed') : toast.error(`Receipt printer ${p.name || p.ipAddress}: ${r.error}`));
    }
  };

  if (loading) return <div className="p-8 text-center text-gray-500">Loading shift data...</div>;

  return (
    <div className="max-w-5xl mx-auto p-4 sm:p-6 space-y-6 sm:space-y-8">
    <div className="max-w-2xl mx-auto space-y-6 sm:space-y-8">
      <div className="flex items-center gap-3">
        <div className="size-12 shrink-0 bg-gray-900 rounded-2xl flex items-center justify-center text-white">
          <Clock className="size-6" />
        </div>
        <div>
          <h1 className="text-xl sm:text-2xl font-black text-gray-900 tracking-tight uppercase italic break-words">Shift Management</h1>
          <p className="text-sm text-gray-500 font-medium">Control your cash drawer and shift reports</p>
        </div>
      </div>

      {!currentShift ? (
        <div className="bg-white rounded-[32px] border border-gray-100 p-5 sm:p-8 shadow-sm space-y-6 animate-in fade-in zoom-in duration-500">
          <div className="text-center space-y-2">
            <div className="size-20 bg-emerald-50 rounded-full flex items-center justify-center mx-auto mb-4">
              <Banknote className="size-10 text-emerald-600" />
            </div>
            <h2 className="text-xl font-bold text-gray-900">Open New Shift</h2>
            <p className="text-sm text-gray-500">Enter the starting cash in your drawer to begin.</p>
          </div>
          
          <div className="space-y-4">
            <div className="relative">
              <span className="absolute left-4 top-1/2 -translate-y-1/2 text-gray-500 font-bold">{CURRENCY}</span>
              <input 
                type="number" 
                placeholder="0.00" 
                value={cashInput}
                onChange={e => setCashInput(e.target.value)}
                className={`w-full ${CURRENCY.length > 1 ? 'pl-16' : 'pl-10'} pr-4 py-4 bg-gray-50 border-2 border-transparent focus:border-emerald-500 rounded-2xl text-xl font-bold transition-all outline-none`}
              />
            </div>
            <button 
              onClick={handleOpenShift}
              className="w-full py-4 px-4 bg-emerald-700 text-white rounded-2xl font-black uppercase tracking-wider sm:tracking-widest hover:bg-emerald-800 transition-all flex items-center justify-center gap-2"
            >
              Start Shift <ArrowRight className="size-5" />
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-6">
          <div className="bg-emerald-700 rounded-[32px] p-5 sm:p-8 text-white shadow-lg relative overflow-hidden">
            <div className="absolute top-0 right-0 p-8 opacity-10">
              <CheckCircle className="size-32" />
            </div>
            <div className="relative z-10 space-y-6">
              <div>
                <p className="text-emerald-100 font-bold uppercase tracking-widest text-xs">Active Shift</p>
                <h2 className="text-2xl sm:text-3xl font-black tracking-tight break-words" dir="auto">Opened by {currentShift.user_name}</h2>
              </div>
              <div className="grid grid-cols-1 min-[360px]:grid-cols-2 gap-4 sm:gap-8">
                <div>
                  <p className="text-emerald-100 text-xs font-medium uppercase mb-1">Opened At</p>
                  <p className="text-xl font-bold">{formatTime(currentShift.opened_at)}</p>
                </div>
                <div>
                  <p className="text-emerald-100 text-xs font-medium uppercase mb-1">Opening Cash</p>
                  <p className="text-xl font-bold whitespace-nowrap">{fmt(currentShift.opening_cash)}</p>
                </div>
              </div>
            </div>
          </div>

          <PayOutCard shift={currentShift} />

          {/* The columns are missing until migrations 0083 and 0085 are applied. */}
          {DELIVERY_APPS.every(a => a.key in currentShift) && (
            <div className="bg-white rounded-[32px] border border-gray-100 p-5 sm:p-8 shadow-sm space-y-4">
              <div>
                <h3 className="font-bold text-gray-900">Delivery apps</h3>
                <p className="text-sm text-gray-500">Sales on each app during this shift. Not part of the cash drawer. The delivery companies pay this separately.</p>
              </div>
              <DeliveryFields id="shift" saved={currentShift} typed={delivery} onChange={setDelivery} disabled={savingDelivery} />
              <button type="button" onClick={handleSaveDelivery} disabled={savingDelivery || !Object.keys(delivery).length} className="w-full min-h-11 px-4 rounded-xl bg-gray-900 text-white text-sm font-bold disabled:opacity-50">
                {savingDelivery ? 'Saving…' : 'Save'}
              </button>
            </div>
          )}

          <div className="bg-white rounded-[32px] border border-gray-100 p-5 sm:p-8 shadow-sm space-y-6">
            <div className="flex items-center gap-3 mb-2">
              <AlertCircle className="size-5 text-amber-500" />
              <h3 className="font-bold text-gray-900">End Your Shift</h3>
            </div>
            <p className="text-sm text-gray-500">Count the cash in your drawer and enter the total amount to close the shift and generate a report.</p>

            {openOrders.length > 0 && (
              <div role="alert" className="bg-red-50 border border-red-200 rounded-2xl p-4 text-sm text-red-800 space-y-2">
                <p className="font-bold">Can't end the shift: {openOrders.length === 1 ? '1 order is' : `${openOrders.length} orders are`} still open</p>
                <ul className="list-disc pl-5" dir="auto">{openOrders.map((l, i) => <li key={i}>{l}</li>)}</ul>
                <p>Pay or cancel them first.</p>
              </div>
            )}
            
            <div className="space-y-4">
              <div className="relative">
                <span className="absolute left-4 top-1/2 -translate-y-1/2 text-gray-500 font-bold">{CURRENCY}</span>
                <input 
                  type="number" 
                  placeholder="Total Closing Cash" 
                  value={cashInput}
                  onChange={e => setCashInput(e.target.value)}
                  className={`w-full ${CURRENCY.length > 1 ? 'pl-16' : 'pl-10'} pr-4 py-4 bg-gray-50 border-2 border-transparent focus:border-red-500 rounded-2xl text-xl font-bold transition-all outline-none`}
                />
              </div>
              <button 
                onClick={handleEndShift}
                disabled={savingDelivery}
                className="w-full py-4 px-4 bg-gray-900 text-white rounded-2xl font-black uppercase tracking-wider sm:tracking-widest text-center hover:bg-black transition-all flex items-center justify-center gap-2"
              >
                End Shift & Print Report <FileText className="size-5" />
              </button>
            </div>
          </div>
        </div>
      )}
    </div>

      <ShiftBills shift={currentShift} />
    </div>
  );
}

/** Bills paid today and during the open shift (the cashier's Paid Bills list lives here). */
function ShiftBills({ shift }: { shift: Shift | null }) {
  const { currentUser } = usePOS();
  const [orders, setOrders] = useState<CompletedOrderRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const branchId = currentUser?.branchId;
  useEffect(() => {
    if (!branchId) return;
    let cancelled = false;
    // From midnight, or from the shift's start if it opened yesterday: never less than the old Paid Bills page.
    const from = new Date(); from.setHours(0, 0, 0, 0);
    if (shift && new Date(shift.opened_at) < from) from.setTime(new Date(shift.opened_at).getTime());
    setLoading(true);
    ReportsController.getCompletedOrders(branchId, from, new Date(), 300, true).then(res => {
      if (cancelled) return;
      if (res.success) { setOrders(res.data!); setError(''); } else setError(friendlyError(res.error, 'Could not load the bills'));
      setLoading(false);
    });
    return () => { cancelled = true; };
  }, [branchId, shift?.id]);
  return <PaidBillsList title={shift ? 'Bills this shift and today' : 'Bills paid today'} orders={orders} loading={loading} error={error} emptyText="No bills paid yet" />;
}

/** Money paid out during the shift: salary advances (by employee) and small purchases, either
 *  cash from the drawer (the shift report subtracts it) or an online transfer (listed only).
 *  Pilot: also staff's own money put in the drawer, and what each of them is still owed. */
function PayOutCard({ shift }: { shift: Shift }) {
  const pilot = useBranch().hasFeature('pilot');
  const [list, setList] = useState<{ id: string; category: string; description: string; amount: number; employee_name?: string | null; payment_method?: string | null }[]>([]);
  // The one open form: 'out', 'in', or the id of the employee being paid back.
  const [open, setOpen] = useState('');
  const toggle = (form: string) => setOpen(o => o === form ? '' : form);
  const [staffCash, setStaffCash] = useState<StaffCash[]>([]);
  const [staffError, setStaffError] = useState('');
  const loadStaff = () => {
    if (!pilot) return;
    loadStaffCash(shift.branch_id).then(rows => { setStaffCash(rows); setStaffError(''); })
      .catch(err => setStaffError(friendlyError(err, 'Could not load what staff paid in.')));
  };
  useEffect(loadStaff, [shift.id, pilot]);
  const staffDone = (saved: boolean) => { loadStaff(); if (saved) setOpen(''); };
  const owed = owedToStaff(staffCash);
  const thisShift = staffCash.filter(c => new Date(c.created_at) >= new Date(shift.opened_at));

  useEffect(() => {
    supabase.from('expenses').select('id, category, description, amount, employee_name, payment_method')
      .eq('branch_id', shift.branch_id).or('from_drawer.eq.true,payment_method.eq.transfer').gte('created_at', shift.opened_at).order('created_at')
      .then(({ data }) => setList((data ?? []).map((e: any) => ({ ...e, amount: Number(e.amount) }))));
  }, [shift.id]);

  return (
    <div className="bg-white rounded-[32px] border border-gray-100 p-5 sm:p-8 shadow-sm space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-bold text-gray-900">Paid out</h3>
        <div className="flex flex-wrap gap-2">
          {pilot && (
            <button onClick={() => toggle('in')} className="min-h-11 px-4 rounded-xl bg-gray-900 text-white text-sm font-bold">
              {open === 'in' ? 'Cancel' : 'Pay in'}
            </button>
          )}
          <button onClick={() => toggle('out')} className="min-h-11 px-4 rounded-xl bg-gray-900 text-white text-sm font-bold">
            {open === 'out' ? 'Cancel' : 'Pay out'}
          </button>
        </div>
      </div>
      {open === 'in' && <StaffCashForm onDone={staffDone} />}
      {open === 'out' && (
        <ExpenseForm
          defaultCategory="salary"
          onSaved={(e, method) => {
            setList(l => [...l, { id: e.id, category: e.category, description: e.description, amount: e.amount, employee_name: e.employeeName, payment_method: method }]);
            setOpen('');
            toast.success('Paid out recorded');
          }}
        />
      )}
      {list.length === 0 ? <p className="text-sm text-gray-500">Nothing paid out this shift.</p> : (
        <div className="divide-y divide-gray-100">
          {list.map(e => (
            <div key={e.id} className="py-2 flex justify-between gap-3 text-sm">
              <span className="min-w-0 break-words" dir="auto">
                <b>{categoryLabel(e.category)}</b>{e.employee_name ? `: ${e.employee_name}` : ''}
                {e.description !== 'Salary / advance' && <span className="text-gray-500"> — {e.description}</span>}
                {e.payment_method === 'transfer' && <span className="ml-2 px-1.5 py-0.5 rounded-md bg-sky-50 text-sky-700 text-xs font-bold">Online</span>}
              </span>
              <span className="shrink-0 font-bold">{fmt(e.amount)}</span>
            </div>
          ))}
        </div>
      )}
      {staffError && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-2 text-sm text-red-700">
          <span>{staffError}</span>
          <button onClick={loadStaff} className="min-h-11 px-4 rounded-xl border border-gray-200 font-bold text-gray-700">Try again</button>
        </div>
      )}
      {(['in', 'back'] as const).filter(kind => thisShift.some(c => c.kind === kind)).map(kind => (
        <div key={kind}>
          <h4 className="text-sm font-bold text-gray-900">{kind === 'in' ? 'Paid in by staff' : 'Paid back to staff'}</h4>
          <div className="divide-y divide-gray-100">
            {thisShift.filter(c => c.kind === kind).map(c => (
              <div key={c.id} className="py-2 flex justify-between gap-3 text-sm">
                <span className="min-w-0 break-words" dir="auto"><b>{c.employee_name}</b>{c.note && <span className="text-gray-500"> — {c.note}</span>}</span>
                <span className="shrink-0 font-bold">{fmt(c.amount)}</span>
              </div>
            ))}
          </div>
        </div>
      ))}
      {owed.length > 0 && (
        <div>
          <h4 className="text-sm font-bold text-gray-900">Owed to staff</h4>
          <div className="divide-y divide-gray-100">
            {owed.map(p => (
              <div key={p.employee_id} className="py-2 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-sm">
                  <b className="min-w-0 break-words" dir="auto">{p.employee_name}</b>
                  <span className="ml-auto flex items-center gap-3">
                    <b>{fmt(p.owed)}</b>
                    <button onClick={() => toggle(p.employee_id)} className="min-h-11 px-4 rounded-xl border border-gray-200 font-bold text-gray-700 hover:bg-gray-50">
                      {open === p.employee_id ? 'Cancel' : 'Pay back'}
                    </button>
                  </span>
                </div>
                {open === p.employee_id && <StaffCashForm back={p} onDone={staffDone} />}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
