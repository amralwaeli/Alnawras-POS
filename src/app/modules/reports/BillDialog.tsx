import { useEffect, useRef, useState } from 'react';
import { Printer } from 'lucide-react';
import { toast } from 'sonner';
import { usePOS } from '../../context/POSContext';
import { permissionsFor } from '../../models/types';
import { fmt } from '../../../lib/currency';
import { friendlyError } from '../../../lib/errors';
import { ReportsController as RC, BillDetail } from '../../controllers/ReportsController';
import { ShiftController } from '../../controllers/ShiftController';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '../../components/ui/dialog';
import { refundEstimate } from './refund';
import { changeableMethod } from './changeMethod';
import { billCopyReceipt } from './billCopy';
import { printReceipt, sendToReceiptPrinters } from '../shared/PaymentModal';
import { useBranch } from '../../context/BranchContext';
import { isNativeApp } from '../../../lib/platform';
import { formatDateTime } from '../../../lib/date';
import { BILL_METHODS, METHOD_LABELS, offeredMethods, stillOffered, type BillMethod } from '../../models/paymentMethods';

const time = formatDateTime;   // bills from any day open here

/** Full bill (items, who added / cancelled them, payments, refunds), fetched only when opened.
 *  Staff who take payments can refund the whole bill or chosen items from here; the admin can correct its payment method. */
export function BillDialog({ orderId, onClose, onMethodChanged }: {
  orderId: string | null; onClose: () => void; onMethodChanged?: (orderId: string, method: BillMethod) => void;
}) {
  const { currentUser } = usePOS();
  const canRefund = !!currentUser && permissionsFor(currentUser).canProcessPayments;
  const [bill, setBill] = useState<BillDetail | null>(null);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const [refunding, setRefunding] = useState(false);
  const [whole, setWhole] = useState(true);
  const [chosen, setChosen] = useState<string[]>([]);
  const [method, setMethod] = useState<BillMethod>('cash');
  const [reason, setReason] = useState('');
  const [changing, setChanging] = useState(false);
  const [newMethod, setNewMethod] = useState<BillMethod | ''>('');
  const [shiftStart, setShiftStart] = useState<Date | null>(null);
  const [saving, setSaving] = useState(false);
  const [printing, setPrinting] = useState(false);
  const { businessName, settings, hasFeature } = useBranch();
  const opener = useRef<Element | null>(null);

  useEffect(() => {
    if (!orderId) return;
    let cancelled = false;
    setBill(null); setError(''); setRefunding(false); setChanging(false);
    RC.getBillDetail(orderId).then(res => {
      if (cancelled) return;
      if (res.success) setBill(res.data!); else setError(friendlyError(res.error, 'Could not load the bill'));
    });
    return () => { cancelled = true; };
  }, [orderId, reload]);

  const b = bill;
  const refunded = b ? b.refunds.reduce((s, r) => s + r.amount, 0) : 0;
  const left = b ? b.items.filter(i => !i.cancelled && !i.refundId) : [];
  // Only a paid bill can be refunded (the dashboard also opens open bills here).
  const canStillRefund = canRefund && !!b && !!b.completedAt && left.length > 0 && b.total - refunded > 0.005;
  const estimate = b ? refundEstimate(b.total, refunded, b.items, whole ? null : chosen, b.payments) : 0;

  // Card or Bank switched off: a bill that was paid with it can still be refunded to it.
  const methods = offeredMethods(BILL_METHODS, hasFeature, b ? [b.paymentMethod, ...b.payments.map(p => p.method)] : []);
  const refundBy = stillOffered(method, methods);

  const recorded = b && changeableMethod(b, currentUser?.role, hasFeature('pilot'));
  useEffect(() => {
    setShiftStart(null);
    if (!recorded) return;
    let cancelled = false;
    ShiftController.getCurrentShift(currentUser!.branchId).then(r => {
      if (!cancelled && r.shift) setShiftStart(new Date(r.shift.opened_at));
    });
    return () => { cancelled = true; };
  }, [bill, recorded]);
  const canChangeMethod = !!recorded && !!shiftStart && b!.payments[0].at >= shiftStart;
  const otherMethods = offeredMethods(BILL_METHODS, hasFeature).filter(m => m !== 'account' && m !== recorded);
  const changeTo = stillOffered<BillMethod | ''>(newMethod, otherMethods);

  const saveMethod = async () => {
    if (!recorded || !changeTo) return;
    setSaving(true);
    const res = await RC.changePaymentMethod({
      branchId: currentUser!.branchId, orderId: orderId!, from: recorded, to: changeTo, actorId: currentUser!.id, actorName: currentUser!.name,
    });
    setSaving(false);
    if (!res.success) return toast.error(friendlyError(res.error));
    toast.success(`Payment method changed to ${METHOD_LABELS[changeTo]}`);
    onMethodChanged?.(orderId!, changeTo);
    setReload(n => n + 1);
  };

  const startRefund = () => {
    const pm = (b?.paymentMethod ?? '').toLowerCase();   // pay_order stores 'CASH', 'CARD', ...
    setMethod(BILL_METHODS.find(m => m === pm) ?? 'cash');   // 'split' bills default to cash
    setWhole(true); setChosen([]); setReason(''); setRefunding(true);
  };

  const confirm = async () => {
    if (!whole && !chosen.length) return toast.error('Choose the items to refund');
    if (!refundBy) return toast.error('Choose a method');
    if (!reason.trim()) return toast.error('Write the reason for the refund');
    setSaving(true);
    const res = await RC.refundBill({
      branchId: currentUser!.branchId, orderId: orderId!, itemIds: whole ? null : chosen, method: refundBy,
      reason: reason.trim(), actorId: currentUser!.id, actorName: currentUser!.name,
    });
    setSaving(false);
    if (!res.success) return toast.error(friendlyError(res.error));
    toast.success(`Refunded ${fmt(res.data!.amount)}`);
    setReload(n => n + 1);
  };

  // A copy of the customer receipt: the receipt printer in the app, the browser print page on the web (as Payment's "Print again").
  const printCopy = async () => {
    if (!b || !currentUser) return;
    const copy = billCopyReceipt(b, businessName, settings.receiptFormat);
    if (!isNativeApp()) { printReceipt(copy.lines, copy.billNo); return; }
    setPrinting(true);
    try { await sendToReceiptPrinters(currentUser.branchId, copy.lines); }
    catch { toast.error('Receipt not printed'); }
    finally { setPrinting(false); }
  };

  const input = 'w-full min-h-11 px-3 border border-gray-200 rounded-xl text-sm bg-white';
  return (
    <Dialog open={!!orderId} onOpenChange={o => { if (!o) onClose(); }}>
      {/* Opened without a DialogTrigger, so hand focus back to the button (maybe in another dialog) ourselves. */}
      <DialogContent className="p-4 sm:p-6 max-h-[90vh] overflow-y-auto"
        onOpenAutoFocus={() => { opener.current = document.activeElement; }}
        onCloseAutoFocus={e => { e.preventDefault(); (opener.current as HTMLElement | null)?.focus(); }}>
        <DialogHeader>
          <DialogTitle className="text-base pr-6">
            {b ? `Bill #${b.billNumber ?? '—'} · ${b.mergedLabel ?? (b.orderType === 'dine-in' ? `Table ${b.tableNumber}` : b.orderType)}${b.completedAt ? ` · paid ${time(b.completedAt)}` : ''}` : 'Bill'}
          </DialogTitle>
        </DialogHeader>
        {error ? <p className="text-sm text-red-600" role="alert">{error}</p> : !b ? <p className="text-sm text-gray-500">Loading…</p> : refunding ? (
          <div className="space-y-4 text-sm min-w-0">
            <fieldset className="space-y-2">
              <legend className="field-label uppercase mb-1">Refund</legend>
              {([[true, 'Whole bill'], [false, 'Chosen items']] as const).map(([v, label]) => (
                <label key={label} className="flex items-center gap-2 min-h-11 cursor-pointer">
                  <input type="radio" name="refund-scope" checked={whole === v} onChange={() => setWhole(v)} className="size-4" />
                  {label}
                </label>
              ))}
            </fieldset>
            {!whole && (
              <ul className="divide-y divide-gray-100 border border-gray-100 rounded-xl">
                {left.map(i => (
                  <li key={i.id}>
                    <label className="flex items-center gap-3 px-3 min-h-11 cursor-pointer">
                      <input type="checkbox" className="size-4" checked={chosen.includes(i.id)}
                        onChange={e => setChosen(c => e.target.checked ? [...c, i.id] : c.filter(x => x !== i.id))} />
                      <span className="flex-1 min-w-0 break-words" dir="auto">{i.quantity} x {i.productName}</span>
                      <span className="whitespace-nowrap">{fmt(i.amount)}</span>
                    </label>
                  </li>
                ))}
              </ul>
            )}
            <label className="block space-y-1">
              <span className="text-gray-600">Money given back by</span>
              <select value={refundBy} onChange={e => setMethod(e.target.value as BillMethod)} className={input}>
                {!refundBy && <option value="" disabled>Choose a method</option>}
                {methods.map(m => <option key={m} value={m}>{METHOD_LABELS[m]}</option>)}
              </select>
            </label>
            <label className="block space-y-1">
              <span className="text-gray-600">Reason (required)</span>
              <input type="text" value={reason} onChange={e => setReason(e.target.value)} className={input} dir="auto" required />
            </label>
            <p className="flex justify-between font-bold text-gray-900"><span>Refund about</span><span className="whitespace-nowrap">{fmt(estimate)}</span></p>
            <div className="flex gap-2">
              <button onClick={() => setRefunding(false)} disabled={saving}
                className="flex-1 min-h-11 rounded-xl border border-gray-200 font-semibold text-gray-700 hover:bg-gray-50">Back</button>
              <button onClick={confirm} disabled={saving || !refundBy || estimate <= 0}
                className="flex-1 min-h-11 rounded-xl bg-red-600 text-white font-bold hover:bg-red-700 disabled:opacity-50">
                {saving ? 'Refunding…' : 'Confirm refund'}
              </button>
            </div>
          </div>
        ) : changing && recorded ? (
          <div className="space-y-4 text-sm min-w-0">
            <p className="text-gray-600">Recorded as <b className="uppercase">{recorded}</b> · <span className="whitespace-nowrap">{fmt(b.payments[0].amount)}</span></p>
            <fieldset className="space-y-2">
              <legend className="field-label uppercase mb-1">Change payment method to</legend>
              {otherMethods.map(m => (
                <label key={m} className="flex items-center gap-2 min-h-11 cursor-pointer">
                  <input type="radio" name="new-method" checked={changeTo === m} onChange={() => setNewMethod(m)} className="size-4" />
                  {METHOD_LABELS[m]}
                </label>
              ))}
            </fieldset>
            <div className="flex gap-2">
              <button onClick={() => setChanging(false)} disabled={saving}
                className="flex-1 min-h-11 rounded-xl border border-gray-200 font-semibold text-gray-700 hover:bg-gray-50">Back</button>
              <button onClick={saveMethod} disabled={saving || !changeTo}
                className="flex-1 min-h-11 rounded-xl bg-gray-900 text-white font-bold hover:bg-black disabled:opacity-50">
                {saving ? 'Saving…' : 'Save change'}
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-4 text-sm min-w-0">
            <p className="text-gray-600">Cashier <b dir="auto">{b.cashierName ?? '—'}</b> · <span className="uppercase">{b.paymentMethod ?? '—'}</span></p>
            <ul className="divide-y divide-gray-100">
              {b.items.map(i => {
                const off = i.cancelled || !!i.refundId;
                return (
                  <li key={i.id} className={`py-2 flex justify-between gap-3 ${off ? 'text-gray-500' : 'text-gray-900'}`}>
                    <div className="min-w-0">
                      <p className={`font-medium break-words ${off ? 'line-through' : ''}`} dir="auto">{i.quantity} x {i.productName}</p>
                      {i.modifiers && <p className="text-xs text-gray-500 break-words" dir="auto">{i.modifiers}</p>}
                      <p className="text-xs text-gray-500" dir="auto">by {i.addedBy ?? 'Guest / QR'}</p>
                      {i.cancelled && <p className="text-xs" dir="auto">Cancelled{i.cancelledBy ? ` by ${i.cancelledBy}` : ''}{i.cancelReason ? ` — ${i.cancelReason}` : ''}</p>}
                      {i.refundId && <p className="text-xs font-semibold text-red-600">Refunded</p>}
                    </div>
                    <span className={`whitespace-nowrap ${off ? 'line-through' : 'font-semibold'}`}>{fmt(i.amount)}</span>
                  </li>
                );
              })}
            </ul>
            <dl className="space-y-1 border-t border-gray-100 pt-3">
              {([['Subtotal', b.subtotal], ['Discount', -b.discount], ['Tax', b.tax]] as const).map(([k, v]) => (
                <div key={k} className="flex justify-between text-gray-600"><dt>{k}</dt><dd className="whitespace-nowrap">{fmt(v)}</dd></div>
              ))}
              <div className="flex justify-between font-bold text-gray-900"><dt>Total</dt><dd className="whitespace-nowrap">{fmt(b.total)}</dd></div>
            </dl>
            {b.payments.length > 0 && (
              <div className="border-t border-gray-100 pt-3">
                <p className="field-label uppercase mb-1">Payments</p>
                <ul className="space-y-1">
                  {b.payments.map((p, n) => (
                    <li key={n} className="flex justify-between gap-3 text-gray-600">
                      <span className="min-w-0 break-words"><b className="uppercase">{p.method}</b> · <span dir="auto">{p.cashierName ?? '—'}</span> · {time(p.at)}</span>
                      <span className="whitespace-nowrap font-semibold text-gray-900">{fmt(p.amount)}</span>
                    </li>
                  ))}
                </ul>
                {b.methodChanges.map((c, n) => (
                  <p key={n} className="mt-1 text-xs text-gray-500 break-words">Changed from <span className="uppercase">{c.from}</span> to <span className="uppercase">{c.to}</span> by <span dir="auto">{c.by ?? '—'}</span> · {time(c.at)}</p>
                ))}
              </div>
            )}
            {b.refunds.length > 0 && (
              <div className="border-t border-gray-100 pt-3">
                <p className="text-xs font-semibold text-red-600 uppercase tracking-wide mb-1">Refunds</p>
                <ul className="space-y-1">
                  {b.refunds.map((r, n) => (
                    <li key={n} className="flex justify-between gap-3 text-gray-600">
                      <span className="min-w-0 break-words"><b className="uppercase">{r.method}</b> · <span dir="auto">{r.by ?? '—'}</span> · {time(r.at)}
                        {r.reason && <span className="block text-xs" dir="auto">{r.reason}</span>}</span>
                      <span className="whitespace-nowrap font-semibold text-red-600">−{fmt(r.amount)}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <button onClick={printCopy} disabled={printing}
              className="w-full min-h-11 rounded-xl border border-gray-200 font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-50 flex items-center justify-center gap-2">
              <Printer className="size-4" aria-hidden="true" />{printing ? 'Printing…' : 'Print receipt'}
            </button>
            {canChangeMethod && (
              <button onClick={() => { setNewMethod(''); setChanging(true); }}
                className="w-full min-h-11 rounded-xl border border-gray-200 font-semibold text-gray-700 hover:bg-gray-50">Change payment method</button>
            )}
            {canStillRefund && (
              <button onClick={startRefund} className="w-full min-h-11 rounded-xl bg-red-600 text-white font-bold hover:bg-red-700">Refund</button>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
