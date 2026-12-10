import { isNativeApp } from '../../../lib/platform';
import { useState, useEffect } from 'react';
import { usePOS } from '../../context/POSContext';
import { ShiftController, Shift } from '../../controllers/ShiftController';
import { fmt, CURRENCY } from '../../../lib/currency';
import { toast } from 'sonner';
import { ReportsController } from '../../controllers/ReportsController';
import { Clock, Banknote, CheckCircle, AlertCircle, FileText, ArrowRight } from 'lucide-react';
import { friendlyError } from '../../../lib/errors';
import { supabase } from '../../../lib/supabase';
import { localDateStr, formatTime } from '../../../lib/date';
import { addExpense } from '../../controllers/ExpenseController';
import { useBranch } from '../../context/BranchContext';
import { cachedPrinters } from '../../controllers/PrinterController';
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
}): PrintLine[] {
  const when = (d: Date) => d.toLocaleString('en-GB', { day: '2-digit', month: '2-digit', year: '2-digit', hour: 'numeric', minute: '2-digit', hour12: true });
  const cap = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);
  const cashSales = r.sales.byMethod.cash ?? 0;
  const drawerOut = r.paidOut.filter(e => e.payment_method !== 'transfer');
  const onlineOut = r.paidOut.filter(e => e.payment_method === 'transfer');
  const paidOutTotal = drawerOut.reduce((s, e) => s + e.amount, 0);
  const refunds = r.refunds ?? [];
  const cashRefunds = refunds.filter(f => f.method === 'cash').reduce((s, f) => s + f.amount, 0);
  const expected = r.openingCash + cashSales + r.debtCash - paidOutTotal - cashRefunds;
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
    { text: '- Paid out', value: fmt(paidOutTotal) },
    ...(cashRefunds ? [{ text: '- Cash refunds', value: fmt(cashRefunds) }] : []),
    { text: 'Expected cash', value: fmt(expected), style: 'bold' },
    { text: 'Counted cash', value: fmt(r.countedCash), style: 'bold' },
    { text: 'Difference', value: fmt(r.countedCash - expected), style: 'large' },
  ];
  const listPaidOut = (title: string, items: typeof r.paidOut) => {
    if (!items.length) return;
    lines.push('rule', { text: title, style: 'bold' });
    for (const e of items) {
      const who = e.employee_name ? `${cap(e.category)}: ${cleanPrintText(e.employee_name)}` : cap(e.category);
      lines.push({ text: who, value: fmt(e.amount) });
      if (e.description && e.description !== 'Salary / advance') lines.push({ text: `  ${cleanPrintText(e.description)}` });
    }
  };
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
  const { businessName } = useBranch();

  const [currentShift, setCurrentShift] = useState<Shift | null>(null);
  const [loading, setLoading] = useState(true);
  const [cashInput, setCashInput] = useState('');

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

  const handleEndShift = async () => {
    const cash = parseFloat(cashInput);
    if (isNaN(cash)) return toast.error('Enter valid closing cash');

    // Sales paid during this shift, from the database (the screen's own list only
    // held today's orders). Expected cash counts CASH payments only — card and QR
    // money never enters the drawer.
    setLoading(true);
    const summary = await ReportsController.getSalesSummary(currentUser!.branchId, new Date(currentShift!.opened_at), new Date());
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
    if (debtErr || expErr || refErr) { setLoading(false); return toast.error(`Could not total the shift: ${friendlyError(debtErr ?? expErr ?? refErr)}`); }

    const res = await ShiftController.endShift(currentShift!.id, cash, summary.data!.revenue, currentUser!.name);
    setLoading(false);

    if (res.success) {
      const endedShift = res.shift!;
      setCurrentShift(null);
      setCashInput('');
      toast.success('Shift ended successfully');
      printShiftReport(shiftReportLines({
        businessName, openedBy: endedShift.user_name, closedBy: currentUser!.name, openedAt: new Date(endedShift.opened_at),
        closedAt: new Date(endedShift.closed_at ?? Date.now()), openingCash: Number(endedShift.opening_cash),
        countedCash: Number(endedShift.closing_cash ?? cash), sales: summary.data!,
        debtCash: (debtRows ?? []).reduce((s, r: any) => s + Number(r.amount), 0),
        paidOut: (paidOut ?? []).map((e: any) => ({ ...e, amount: Number(e.amount) })),
        refunds: (refundRows ?? []).map((f: any) => ({ bill: f.orders?.bill_number ?? null, method: f.method, amount: Number(f.amount), reason: f.reason ?? '' })),
      }));
    } else {
      toast.error(friendlyError(res.error));
    }
  };

  /** On the receipt (cashier) printers; on the website or with none set up, the browser's print. */
  const printShiftReport = (lines: PrintLine[]) => {
    const printers = cachedPrinters(currentUser!.branchId)
      .filter(p => p.isActive && p.type === 'network' && p.ipAddress && (p.stations || []).includes('cashier'));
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
    <div className="max-w-2xl mx-auto p-4 sm:p-6 space-y-6 sm:space-y-8">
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

          <div className="bg-white rounded-[32px] border border-gray-100 p-5 sm:p-8 shadow-sm space-y-6">
            <div className="flex items-center gap-3 mb-2">
              <AlertCircle className="size-5 text-amber-500" />
              <h3 className="font-bold text-gray-900">End Your Shift</h3>
            </div>
            <p className="text-sm text-gray-500">Count the cash in your drawer and enter the total amount to close the shift and generate a report.</p>
            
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
                className="w-full py-4 px-4 bg-gray-900 text-white rounded-2xl font-black uppercase tracking-wider sm:tracking-widest text-center hover:bg-black transition-all flex items-center justify-center gap-2"
              >
                End Shift & Print Report <FileText className="size-5" />
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/** Money paid out during the shift: salary advances (by employee) and small purchases, either
 *  cash from the drawer (the shift report subtracts it) or an online transfer (listed only). */
function PayOutCard({ shift }: { shift: Shift }) {
  const { currentUser, users } = usePOS();
  const staff = users.filter(u => u.status === 'active' && u.role !== 'admin').sort((a, b) => a.name.localeCompare(b.name));
  const [list, setList] = useState<{ id: string; category: string; description: string; amount: number; employee_name?: string | null; payment_method?: string | null }[]>([]);
  const [open, setOpen] = useState(false);
  const blank = { category: 'salary', employeeId: '', amount: '', note: '', method: 'cash' as 'cash' | 'transfer' };
  const [form, setForm] = useState(blank);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    supabase.from('expenses').select('id, category, description, amount, employee_name, payment_method')
      .eq('branch_id', shift.branch_id).or('from_drawer.eq.true,payment_method.eq.transfer').gte('created_at', shift.opened_at).order('created_at')
      .then(({ data }) => setList((data ?? []).map((e: any) => ({ ...e, amount: Number(e.amount) }))));
  }, [shift.id]);

  const save = async () => {
    const employee = form.category === 'salary' ? staff.find(u => u.id === form.employeeId) : undefined;
    if (form.category === 'salary' && !employee) return toast.error('Choose the employee');
    const amount = parseFloat(form.amount);
    if (!(amount > 0)) return toast.error('Enter a valid amount');
    const description = form.note.trim() || (employee ? 'Salary / advance' : '');
    if (!description) return toast.error('Write what the money was for');
    setSaving(true);
    const res = await addExpense({
      category: form.category, description, amount, date: localDateStr(new Date()),
      employee: employee && { id: employee.id, name: employee.name },
      fromDrawer: form.method === 'cash', paymentMethod: form.method,
    }, currentUser!);
    setSaving(false);
    if (!res.success) return toast.error(friendlyError(res.error));
    setList(l => [...l, { id: res.expense!.id, category: form.category, description, amount, employee_name: employee?.name, payment_method: form.method }]);
    setForm(blank);
    setOpen(false);
    toast.success('Paid out recorded');
  };

  const input = 'w-full min-h-11 px-3 border border-gray-200 rounded-xl text-sm bg-white';
  return (
    <div className="bg-white rounded-[32px] border border-gray-100 p-5 sm:p-8 shadow-sm space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-bold text-gray-900">Paid out</h3>
        <button onClick={() => setOpen(o => !o)} className="min-h-11 px-4 rounded-xl bg-gray-900 text-white text-sm font-bold">
          {open ? 'Cancel' : 'Pay out'}
        </button>
      </div>
      {open && (
        <div className="space-y-3">
          <select value={form.category} onChange={e => setForm(f => ({ ...f, category: e.target.value }))} className={input} aria-label="Type">
            <option value="salary">Salary / advance</option>
            <option value="supplies">Supplies</option>
            <option value="maintenance">Maintenance</option>
            <option value="other">Other</option>
          </select>
          {form.category === 'salary' && (
            <select value={form.employeeId} onChange={e => setForm(f => ({ ...f, employeeId: e.target.value }))} className={input} aria-label="Employee">
              <option value="">Choose the employee…</option>
              {staff.map(u => <option key={u.id} value={u.id}>{u.name}</option>)}
            </select>
          )}
          <input type="number" inputMode="decimal" min="0.01" step="0.01" placeholder={`Amount (${CURRENCY})`} value={form.amount}
            onChange={e => setForm(f => ({ ...f, amount: e.target.value }))} className={input} />
          <input type="text" placeholder={form.category === 'salary' ? 'Note (optional)' : 'What was it for?'} value={form.note}
            onChange={e => setForm(f => ({ ...f, note: e.target.value }))} className={input} />
          <div role="group" aria-label="Paid by" className="grid grid-cols-2 gap-2">
            {([['cash', 'Cash from drawer'], ['transfer', 'Online transfer']] as const).map(([m, label]) => (
              <button key={m} type="button" aria-pressed={form.method === m} onClick={() => setForm(f => ({ ...f, method: m }))}
                className={`min-h-11 px-3 rounded-xl text-sm font-bold border ${form.method === m ? 'bg-gray-900 text-white border-gray-900' : 'bg-white text-gray-700 border-gray-200'}`}>
                {label}
              </button>
            ))}
          </div>
          <button onClick={save} disabled={saving} className="w-full min-h-11 rounded-xl bg-emerald-700 text-white font-bold disabled:opacity-50">
            {saving ? 'Saving…' : 'Save'}
          </button>
        </div>
      )}
      {list.length === 0 ? <p className="text-sm text-gray-500">Nothing paid out this shift.</p> : (
        <div className="divide-y divide-gray-100">
          {list.map(e => (
            <div key={e.id} className="py-2 flex justify-between gap-3 text-sm">
              <span className="min-w-0 break-words" dir="auto">
                <b className="capitalize">{e.category}</b>{e.employee_name ? `: ${e.employee_name}` : ''}
                {e.description !== 'Salary / advance' && <span className="text-gray-500"> — {e.description}</span>}
                {e.payment_method === 'transfer' && <span className="ml-2 px-1.5 py-0.5 rounded-md bg-sky-50 text-sky-700 text-xs font-bold">Online</span>}
              </span>
              <span className="shrink-0 font-bold">{fmt(e.amount)}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
