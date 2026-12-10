import { useState } from 'react';
import { Package, Clock, DollarSign } from 'lucide-react';
import { toast } from 'sonner';
import { usePOS } from '../../context/POSContext';
import { PickupController } from '../../controllers/PickupController';
import { fmt } from '../../../lib/currency';
import { friendlyError } from '../../../lib/errors';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '../../components/ui/alert-dialog';
import { Textarea } from '../../components/ui/textarea';

type Confirm = { kind: 'reject' | 'cancel' | 'reapprove'; order: any };

/** Pickup orders on the Tables screen (the one place for them): verify online payments,
 *  Ready → Collect cash / Picked, cancel. Only payers collect cash. */
export function PickupPanel({ orders, total, canPay, onCollectCash }: {
  orders: any[];
  total: (order: any) => number;
  canPay: boolean;
  onCollectCash: (order: any) => void;
}) {
  const { currentUser, setOrders } = usePOS();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [receiptUrl, setReceiptUrl] = useState<string | null>(null);
  const [recheck, setRecheck] = useState<Record<string, string>>({});   // pickup id -> new total after bill_changed
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [reason, setReason] = useState('');
  const actor = { id: currentUser?.id, name: currentUser?.name, branchId: currentUser?.branchId };

  // Run a pickup action then optimistically update local state (realtime reconciles).
  const run = async (id: string, fn: () => Promise<{ success: boolean; error?: string }>, okMsg: string, apply: (orders: any[]) => any[]) => {
    setBusyId(id);
    const res = await fn();
    setBusyId(null);
    const changed = PickupController.billChangedTotal(res.error);
    setRecheck(({ [id]: _, ...rest }) => (changed ? { ...rest, [id]: changed } : rest));
    if (res.success) { toast.success(okMsg); setOrders(prev => apply(prev)); }
    else toast.error(friendlyError(res.error, 'Action failed').replace(/^bill_changed:\s*/, ''));
  };

  const ask = (kind: Confirm['kind'], order: any) => { setReason(''); setConfirm({ kind, order }); };
  const confirmAction = () => {
    if (!confirm) return;
    const { kind, order } = confirm;
    const r = reason.trim() || undefined;
    setConfirm(null);
    if (kind === 'cancel') run(order.id, () => PickupController.cancelOrder(order.id, actor, r), 'Order cancelled', prev => prev.filter(o => o.id !== order.id));
    else if (kind === 'reject') run(order.id, () => PickupController.rejectPayment(order.id, actor, r), 'Payment rejected', prev => prev.map(o => o.id === order.id ? { ...o, paymentStatus: 'rejected' } : o));
    else run(order.id, () => PickupController.approvePayment(order.id, actor), 'Payment re-approved', prev => prev);
  };

  const c = confirm;
  const who = c?.order.customerName || 'The customer';
  const dialog = !c ? null : c.kind === 'reapprove' ? {
    title: 'Confirm the new amount?',
    body: `The bill is now ${recheck[c.order.id]}. Confirm you received ${recheck[c.order.id]} from the customer.`,
    action: `Re-approve ${recheck[c.order.id]}`, danger: false, reason: false,
  } : c.kind === 'cancel' ? {
    title: 'Cancel this pickup order?',
    body: `${who}'s order #${c.order.billNumber ?? '—'} is removed from the kitchen and the customer link stops working.`
      + (c.order.paymentStatus === 'paid' ? ' The customer already paid online: refund them yourself.' : ''),
    action: 'Cancel order', danger: true, reason: true,
  } : {
    title: 'Reject this payment?',
    body: `${who}'s payment receipt is marked as rejected. The order stays open until you cancel it.`,
    action: 'Reject payment', danger: true, reason: true,
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <Package className="size-5 text-orange-600" />
        <h2 className="text-xl font-bold text-gray-900">Pickup Orders</h2>
        <span className="bg-orange-100 text-orange-700 px-2 py-1 rounded-full text-xs font-bold">{orders.length}</span>
      </div>
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3 sm:gap-4">
        {orders.map((order: any) => {
          const isOnline = order.pickupPayType === 'online';
          const pending = isOnline && order.paymentStatus === 'pending_verification';
          const paid = order.paymentStatus === 'paid';
          const canAdvance = !isOnline || paid;
          const busy = busyId === order.id;
          const methodLabel = order.pickupMethod === 'grab' ? 'Grab Express' : order.pickupMethod === 'lalamove' ? 'Lalamove' : 'Self Pickup';
          return (
            <div key={order.id} className="rounded-2xl border-2 border-orange-200 bg-orange-50 p-3 sm:p-4 min-w-0 shadow-sm flex flex-col">
              <div className="flex items-start justify-between mb-2">
                <div className="size-10 bg-orange-200 rounded-xl flex items-center justify-center"><Package className="size-5 text-orange-700" /></div>
                <span className={`text-xs font-bold px-2 py-0.5 rounded-full ${order.pickupStatus === 'ready' ? 'bg-emerald-100 text-emerald-700' : 'bg-blue-100 text-blue-700'}`}>{(order.pickupStatus ?? 'preparing').toUpperCase()}</span>
              </div>
              <p className="font-bold text-gray-900 text-base truncate" dir="auto">{order.customerName || 'Customer'}</p>
              <p className="text-xs text-gray-500 mb-2 flex items-center gap-1 min-w-0 break-all"><Clock className="size-3 shrink-0" /> #{order.billNumber ?? '—'} · {order.customerPhone}</p>
              {/* What was ordered (as on the old Pickup board) */}
              {(order.items ?? []).length > 0 && (
                <div className="bg-white/80 rounded-xl p-2 space-y-1 max-h-28 overflow-y-auto border border-black/5 mb-2">
                  {(order.items ?? []).map((it: any) => (
                    <div key={it.id} className="flex justify-between gap-2 text-xs">
                      <span dir="auto" className="text-gray-700 min-w-0 break-words">{it.quantity}× {it.productName}{it.notes ? <em className="text-gray-500"> — {it.notes}</em> : ''}</span>
                      <span className="text-gray-500 whitespace-nowrap shrink-0">{fmt((it.price ?? 0) * (it.quantity ?? 1))}</span>
                    </div>
                  ))}
                </div>
              )}
              <div className="bg-white/80 rounded-xl p-2.5 space-y-1.5 border border-black/5 mb-2">
                <div className="flex justify-between text-xs"><span className="text-gray-500 flex items-center gap-1"><DollarSign className="size-3" />Total</span><span className="font-bold text-gray-900 whitespace-nowrap">{fmt(total(order))}</span></div>
                <div className="flex justify-between text-xs"><span className="text-gray-500">Method</span><span className="font-medium text-right">{methodLabel}</span></div>
                <div className="flex justify-between text-xs"><span className="text-gray-500">Payment</span>
                  <span className="font-bold">{isOnline ? (paid ? 'Online · Paid' : order.paymentStatus === 'rejected' ? 'Online · Rejected' : 'Online · Verify') : 'Cash'}</span>
                </div>
              </div>

              {/* Online payment verification */}
              {pending && (
                <div className="space-y-1.5 mb-2">
                  {order.paymentReceiptUrl && (
                    <button onClick={() => setReceiptUrl(order.paymentReceiptUrl)} className="w-full min-h-11 py-1.5 rounded-lg bg-gray-100 text-gray-700 text-xs font-bold">View Receipt</button>
                  )}
                  <div className="grid grid-cols-2 gap-1.5">
                    <button disabled={busy} onClick={() => run(order.id, () => PickupController.approvePayment(order.id, actor), 'Payment approved', prev => prev.map(o => o.id === order.id ? { ...o, paymentStatus: 'paid' } : o))} className="min-h-11 py-1.5 rounded-lg bg-emerald-700 text-white text-xs font-bold disabled:opacity-50">Approve</button>
                    <button disabled={busy} onClick={() => ask('reject', order)} className="min-h-11 py-1.5 rounded-lg bg-red-600 text-white text-xs font-bold disabled:opacity-50">Reject</button>
                  </div>
                </div>
              )}

              {/* Status / collection actions */}
              <div className="mt-auto space-y-1.5">
                {isOnline && paid && recheck[order.id] && (
                  <button disabled={busy} onClick={() => ask('reapprove', order)} className="w-full min-h-11 py-2 bg-emerald-700 text-white rounded-xl text-xs font-semibold disabled:opacity-50">Re-approve {recheck[order.id]}</button>
                )}
                {(order.paymentStatus === 'rejected' || (isOnline && paid)) && (
                  <button disabled={busy} onClick={() => ask('cancel', order)} className="w-full min-h-11 py-2 bg-red-600 text-white rounded-xl text-xs font-semibold disabled:opacity-50">Cancel order</button>
                )}
                {canAdvance && order.pickupStatus !== 'ready' && (
                  <button disabled={busy} onClick={() => run(order.id, () => PickupController.setPickupStatus(order.id, 'ready', actor), 'Marked Ready', prev => prev.map(o => o.id === order.id ? { ...o, pickupStatus: 'ready' } : o))} className="w-full min-h-11 py-2 bg-emerald-700 text-white rounded-xl text-xs font-semibold disabled:opacity-50">Mark Ready</button>
                )}
                {/* Unpaid (cash) orders complete through the payment flow, never by Mark Picked. */}
                {canAdvance && order.pickupStatus === 'ready' && !isOnline && (canPay
                  ? <button onClick={() => onCollectCash(order)} className="w-full min-h-11 py-2 bg-orange-700 text-white rounded-xl text-xs font-semibold">Collect Cash</button>
                  : <p className="text-xs text-amber-700 flex items-center gap-1"><Clock className="size-3 shrink-0" /> Not paid yet. The cashier collects payment.</p>)}
                {paid && order.pickupStatus === 'ready' && isOnline && (
                  <button disabled={busy} onClick={() => run(order.id, () => PickupController.markPicked(order.id, actor), 'Order collected', prev => prev.filter(o => o.id !== order.id))} className="w-full min-h-11 py-2 bg-gray-900 text-white rounded-xl text-xs font-semibold disabled:opacity-50">Mark Picked</button>
                )}
              </div>
            </div>
          );
        })}
      </div>

      <AlertDialog open={!!c} onOpenChange={open => { if (!open) setConfirm(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{dialog?.title}</AlertDialogTitle>
            <AlertDialogDescription>{dialog?.body}</AlertDialogDescription>
          </AlertDialogHeader>
          {dialog?.reason && (
            <div className="space-y-1.5">
              <label htmlFor="pickup-confirm-reason" className="text-sm font-medium text-gray-700">Reason (optional)</label>
              <Textarea id="pickup-confirm-reason" value={reason} onChange={e => setReason(e.target.value)} placeholder="e.g. Receipt amount does not match" maxLength={300} />
            </div>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel className="min-h-11">Back</AlertDialogCancel>
            <AlertDialogAction onClick={confirmAction} className={`min-h-11 text-white ${dialog?.danger ? 'bg-red-600 hover:bg-red-700' : 'bg-emerald-700 hover:bg-emerald-800'}`}>
              {dialog?.action}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Pickup receipt viewer */}
      {receiptUrl && (
        <div className="fixed inset-0 z-[120] bg-black/80 flex items-center justify-center p-4" onClick={() => setReceiptUrl(null)}>
          <img src={receiptUrl} alt="Payment receipt" className="max-h-[90dvh] max-w-full object-contain rounded-xl shadow-2xl" onClick={e => e.stopPropagation()} />
        </div>
      )}
    </div>
  );
}
