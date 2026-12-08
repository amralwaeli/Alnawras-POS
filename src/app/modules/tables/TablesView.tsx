import { useState, useMemo } from 'react';
import { usePOS } from '../../context/POSContext';
import { useBranch } from '../../context/BranchContext';
import { useNavigate } from 'react-router';
import { supabase } from '../../../lib/supabase';
import { fmt, orderTotal } from '../../../lib/currency';
import { UtensilsCrossed, Users, DollarSign, Clock, ShoppingBag, Package, ArrowLeftRight, X, QrCode, Merge, Plus, Minus } from 'lucide-react';
import { afterCancelQty, splitLineQty } from '../../../lib/money';
import { toast } from 'sonner';
import { ROLE_PERMISSIONS, permissionsFor, canCashierAddItems } from '../../models/types';
import { PaymentModal } from '../shared/PaymentModal';
import { PickupController } from '../../controllers/PickupController';
import { TableController } from '../../controllers/TableController';
import { friendlyError } from '../../../lib/errors';
import { OrderController } from '../../controllers/OrderController';
import { choicesText } from '../../models/modifierLines';
import { takeawaySuffix } from '../../models/takeawayLines';

// ─── Move Table modal ───────────────────────────────────────────────────────
// Step 1 ticks the items (all by default), step 2 picks a free table.
// itemIds null = the whole table moves (move_order_to_table); else only those items (move_order_items).
function MoveTableModal({ items, tables, onMove, onClose }: {
  items: any[]; tables: any[]; onMove: (toTableId: string, itemIds: string[] | null) => Promise<void>; onClose: () => void;
}) {
  const available = tables.filter(t => t.status === 'available');
  const movable = items.filter(i => !i.paid && i.status !== 'cancelled');
  const [ticked, setTicked] = useState<Set<string>>(() => new Set(movable.map(i => i.id)));
  const [pickTable, setPickTable] = useState(items.length === 0); // an empty bill just moves
  const [busy, setBusy] = useState(false);
  const allTicked = ticked.size === movable.length;
  // Paid items stay on the old bill, so it can only be a whole move when none are paid.
  const wholeTable = allTicked && !items.some(i => i.paid);

  const toggle = (id: string) => setTicked(prev => {
    const next = new Set(prev);
    if (!next.delete(id)) next.add(id);
    return next;
  });
  const move = async (toTableId: string) => {
    setBusy(true);
    await onMove(toTableId, wholeTable ? null : [...ticked]);
    setBusy(false);
  };

  return (
    <div className="fixed inset-0 bg-black/50 z-[110] flex items-center justify-center p-4" onClick={busy ? undefined : onClose}>
      <div className="bg-white rounded-2xl w-full max-w-sm shadow-2xl" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between px-5 py-4 border-b">
          <h3 className="font-bold text-gray-900">{pickTable ? 'Move to Table' : 'Items to move'}</h3>
          <button onClick={onClose} disabled={busy} aria-label="Close" className="size-11 -mr-2 flex items-center justify-center rounded-lg hover:bg-gray-100 disabled:opacity-50"><X className="size-4 text-gray-400" /></button>
        </div>
        <div className="p-4 max-h-[60dvh] overflow-y-auto">
          {!pickTable ? (
            <div className="space-y-3">
              <label className="flex items-center gap-3 min-h-11 px-3 rounded-xl bg-gray-50 text-sm font-semibold text-gray-900">
                <input
                  type="checkbox"
                  checked={allTicked && movable.length > 0}
                  disabled={movable.length === 0}
                  onChange={() => setTicked(allTicked ? new Set() : new Set(movable.map(i => i.id)))}
                  className="size-5 accent-emerald-600"
                />
                <span className="flex-1">All items</span>
                <span className="text-xs text-gray-500">{`${ticked.size} of ${movable.length}`}</span>
              </label>
              <ul className="space-y-2">
                {items.map(item => {
                  const locked = item.paid || item.status === 'cancelled';
                  return (
                    <li key={item.id}>
                      <label className={`flex items-center gap-3 rounded-xl border border-gray-100 p-2.5 ${locked ? 'opacity-50' : 'cursor-pointer'}`}>
                        <input
                          type="checkbox"
                          checked={ticked.has(item.id)}
                          disabled={locked}
                          onChange={() => toggle(item.id)}
                          className="size-5 accent-emerald-600"
                        />
                        <div className="flex-1 min-w-0">
                          <p dir="auto" className={`text-sm font-semibold text-gray-900 break-words ${item.status === 'cancelled' ? 'line-through' : ''}`}>{`${item.quantity} x ${item.productName}${takeawaySuffix(item)}`}</p>
                          {!!item.modifiers?.length && (
                            <p dir="auto" className="text-[11px] text-gray-500 break-words">{choicesText(item.modifiers)}</p>
                          )}
                          {locked && <p className="text-[11px] text-gray-500">{item.paid ? 'Paid' : 'Cancelled'}</p>}
                        </div>
                        <span className="text-sm font-semibold text-gray-900 whitespace-nowrap">{fmt(item.subtotal)}</span>
                      </label>
                    </li>
                  );
                })}
              </ul>
              <button
                onClick={() => setPickTable(true)}
                disabled={ticked.size === 0}
                className="w-full min-h-11 py-2 bg-emerald-600 text-white rounded-xl text-xs font-semibold hover:bg-emerald-700 transition-colors disabled:opacity-50"
              >
                {ticked.size === 0 ? 'Tick at least one item' : 'Next'}
              </button>
            </div>
          ) : available.length === 0 ? (
            <p className="text-sm text-gray-400 text-center py-8">No available tables to move to.</p>
          ) : (
            <>
              {!wholeTable && (
                <p className="text-xs text-gray-500 mb-3">{`${ticked.size} ${ticked.size === 1 ? 'item moves' : 'items move'} to a new bill. The rest stays on this table.`}</p>
              )}
              <div className="grid grid-cols-3 min-[400px]:grid-cols-4 gap-2">
                {available.map(t => (
                  <button
                    key={t.id}
                    onClick={() => void move(t.id)}
                    disabled={busy}
                    className="min-h-11 py-3 rounded-xl border-2 border-gray-100 hover:border-emerald-400 hover:bg-emerald-50 font-bold text-gray-700 text-sm transition-colors disabled:opacity-50"
                  >
                    {t.number}
                  </button>
                ))}
              </div>
            </>
          )}
          {pickTable && items.length > 0 && (
            <button onClick={() => setPickTable(false)} disabled={busy} className="mt-3 w-full min-h-11 py-2 bg-white border border-gray-200 text-gray-600 rounded-xl text-xs font-semibold hover:bg-gray-50 disabled:opacity-50">
              Back
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

// ─── Merge bills modal ──────────────────────────────────────────────────────
type MergeBill = { orderId: string; label: string; total: number; hasPaid: boolean };
const PARTLY_PAID_MSG = 'A bill that is partly paid cannot be merged — finish the split first';

function MergeBillsModal({ from, bills, currentUser, onClose }: { from: MergeBill; bills: MergeBill[]; currentUser: any; onClose: () => void }) {
  const [into, setInto] = useState<MergeBill | null>(null);
  const [busy, setBusy] = useState(false);
  const others = bills.filter(b => b.orderId !== from.orderId);

  const handleMerge = async () => {
    if (!into) return;
    setBusy(true);
    const res = await TableController.mergeOrders(currentUser.branchId, from.orderId, into.orderId, currentUser.name);
    setBusy(false);
    if (!res.success) { toast.error(friendlyError(res.error, 'Could not merge the bills')); return; }
    toast.success('Bills merged');
    onClose(); // tables/orders refresh via realtime
  };

  return (
    <div className="fixed inset-0 bg-black/50 z-[110] flex items-center justify-center p-4" onClick={busy ? undefined : onClose}>
      <div className="bg-white rounded-2xl w-full max-w-sm shadow-2xl" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between px-5 py-4 border-b">
          <h3 className="font-bold text-gray-900">{`Merge ${from.label} into…`}</h3>
          <button onClick={onClose} disabled={busy} aria-label="Close" className="size-11 -mr-2 flex items-center justify-center rounded-lg hover:bg-gray-100 disabled:opacity-50"><X className="size-4 text-gray-400" /></button>
        </div>
        <div className="p-4 max-h-[60dvh] overflow-y-auto">
          {from.hasPaid ? (
            <p className="text-sm text-red-600 text-center py-8">{PARTLY_PAID_MSG}</p>
          ) : into ? (
            <div className="space-y-3">
              {into.hasPaid ? (
                <p className="text-sm text-red-600">{PARTLY_PAID_MSG}</p>
              ) : (
                <p className="text-sm font-semibold text-gray-900">{`All items of ${from.label} will move into ${into.label}'s bill. ${from.label} will be free.`}</p>
              )}
              <div className="flex gap-2">
                <button onClick={() => setInto(null)} disabled={busy} className="flex-1 min-h-11 py-2 bg-white border border-gray-200 text-gray-600 rounded-xl text-xs font-semibold hover:bg-gray-50 disabled:opacity-50">
                  Back
                </button>
                {!into.hasPaid && (
                  <button onClick={() => void handleMerge()} disabled={busy} className="flex-1 min-h-11 py-2 bg-emerald-600 text-white rounded-xl text-xs font-semibold hover:bg-emerald-700 transition-colors disabled:opacity-50">
                    {busy ? 'Merging…' : 'Confirm'}
                  </button>
                )}
              </div>
            </div>
          ) : others.length === 0 ? (
            <p className="text-sm text-gray-400 text-center py-8">No other open bills to merge into.</p>
          ) : (
            <ul className="space-y-2">
              {others.map(b => (
                <li key={b.orderId}>
                  <button
                    onClick={() => setInto(b)}
                    className="w-full min-h-11 px-3 py-2 rounded-xl border-2 border-gray-100 hover:border-emerald-400 hover:bg-emerald-50 flex items-center justify-between gap-3 text-sm transition-colors"
                  >
                    <span className="font-bold text-gray-700">{b.label}</span>
                    <span className="font-semibold text-gray-900 whitespace-nowrap">{fmt(b.total)}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}

// ─── Cancel takeaway items modal ────────────────────────────────────────────
// The cancel ticket prints at the item's station through the print station; nothing to print here.
function CancelTakeawayItemsModal({ order, currentUser, onClose }: { order: any; currentUser: any; onClose: () => void }) {
  const [items, setItems] = useState<any[]>(() => (order.items ?? []).filter((i: any) => i.status !== 'cancelled' && !i.paid));
  const [confirming, setConfirming] = useState<any>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [qty, setQty] = useState(1);   // how many of the line to cancel (starts at all)
  const n = Number(confirming?.quantity ?? 1);

  const handleCancel = async () => {
    if (!confirming) return;
    setBusy(true);
    const res = await OrderController.voidItemQty(confirming.id, n, qty, order.id, reason.trim() || undefined, { id: currentUser.id, name: currentUser.name }, currentUser.branchId);
    setBusy(false);
    if (!res.success) {
      if (res.keptId) {   // split went through, the void did not: the bill now has two lines
        setItems(prev => afterCancelQty(prev, confirming.id, qty, res.keptId));
        setConfirming(null);
        setReason('');
      }
      toast.error(friendlyError(res.error, 'Could not cancel the item'));
      return;
    }
    toast.success('Item cancelled — the kitchen has been notified');
    const remaining = afterCancelQty(items, confirming.id, qty);
    setItems(remaining);
    setConfirming(null);
    setReason('');
    if (remaining.length === 0) onClose();
  };

  return (
    <div className="fixed inset-0 bg-black/50 z-[110] flex items-center justify-center p-4" onClick={busy ? undefined : onClose}>
      <div className="bg-white rounded-2xl w-full max-w-sm shadow-2xl" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between px-5 py-4 border-b">
          <h3 className="font-bold text-gray-900">{`Takeaway #${order.billNumber ?? '—'} — cancel items`}</h3>
          <button onClick={onClose} disabled={busy} aria-label="Close" className="size-11 -mr-2 flex items-center justify-center rounded-lg hover:bg-gray-100 disabled:opacity-50"><X className="size-4 text-gray-400" /></button>
        </div>
        <div className="p-4 max-h-[60dvh] overflow-y-auto">
          {confirming ? (
            <div className="space-y-3">
              <p dir="auto" className="text-sm font-semibold text-gray-900 break-words">{`Cancel ${qty} x ${confirming.productName}?`}</p>
              {n > 1 && (
                <div className="flex items-center justify-center gap-3">
                  <button onClick={() => setQty(q => splitLineQty(n, q - 1))} disabled={busy || qty <= 1} aria-label="Cancel one less"
                    className="size-11 rounded-xl border border-gray-200 flex items-center justify-center text-gray-700 disabled:opacity-40">
                    <Minus className="size-4" />
                  </button>
                  <span aria-live="polite" className="min-w-14 text-center text-base font-bold text-gray-900">{qty}/{n}</span>
                  <button onClick={() => setQty(q => splitLineQty(n, q + 1))} disabled={busy || qty >= n} aria-label="Cancel one more"
                    className="size-11 rounded-xl border border-gray-200 flex items-center justify-center text-gray-700 disabled:opacity-40">
                    <Plus className="size-4" />
                  </button>
                </div>
              )}
              <label className="block text-xs text-gray-500">
                Reason (optional)
                <input
                  value={reason}
                  onChange={e => setReason(e.target.value)}
                  disabled={busy}
                  dir="auto"
                  className="mt-1 w-full min-h-11 px-3 rounded-xl border border-gray-200 text-sm text-gray-900 focus:outline-none focus:border-red-400"
                />
              </label>
              <div className="flex gap-2">
                <button onClick={() => { setConfirming(null); setReason(''); }} disabled={busy} className="flex-1 min-h-11 py-2 bg-white border border-gray-200 text-gray-600 rounded-xl text-xs font-semibold hover:bg-gray-50 disabled:opacity-50">
                  Back
                </button>
                <button onClick={() => void handleCancel()} disabled={busy} className="flex-1 min-h-11 py-2 bg-red-600 text-white rounded-xl text-xs font-semibold hover:bg-red-700 transition-colors disabled:opacity-50">
                  {busy ? 'Cancelling…' : 'Confirm cancel'}
                </button>
              </div>
            </div>
          ) : items.length === 0 ? (
            <p className="text-sm text-gray-400 text-center py-8">No items to cancel.</p>
          ) : (
            <ul className="space-y-2">
              {items.map(item => (
                <li key={item.id} className="flex items-center gap-3 rounded-xl border border-gray-100 p-2.5">
                  <div className="flex-1 min-w-0">
                    <p dir="auto" className="text-sm font-semibold text-gray-900 break-words">{`${item.quantity} x ${item.productName}${takeawaySuffix(item)}`}</p>
                    {!!item.modifiers?.length && (
                      <p dir="auto" className="text-[11px] text-gray-500 break-words">{choicesText(item.modifiers)}</p>
                    )}
                  </div>
                  <button onClick={() => { setConfirming(item); setQty(Number(item.quantity ?? 1)); }} disabled={busy} className="min-h-11 px-4 bg-red-600 text-white rounded-xl text-xs font-semibold hover:bg-red-700 transition-colors disabled:opacity-50">
                    Cancel
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}

// ─── Constants ────────────────────────────────────────────────────────────────

const statusConfig = {
  available: { label: 'Available', dot: 'bg-emerald-500', card: 'border-gray-100 bg-white hover:border-emerald-200', badge: 'bg-emerald-50 text-emerald-700' },
  occupied:  { label: 'Occupied',  dot: 'bg-blue-500',    card: 'border-blue-200 bg-blue-50/40 hover:border-blue-300', badge: 'bg-blue-50 text-blue-700' },
  reserved:  { label: 'Reserved',  dot: 'bg-amber-500',   card: 'border-amber-200 bg-amber-50/40', badge: 'bg-amber-50 text-amber-700' },
};

// ─── Helpers ──────────────────────────────────────────────────────────────────

function calcOrderTotals(order: any) {
  if (!order) return { subtotal: 0, tax: 0, discount: 0, total: 0 };
  
  const total = orderTotal(order);
  const items: any[] = order?.items ?? order?.order_items ?? [];
  const subtotal = items.reduce((s, i) => {
    const price = Number(i.price ?? i.unit_price ?? 0);
    const qty = Number(i.quantity ?? i.qty ?? 1);
    return s + (price * qty);
  }, 0);
  
  const tax = Number(order?.tax ?? order?.tax_amount ?? 0);
  const discount = Number(order?.discount ?? order?.discount_amount ?? 0);
  
  return { 
    subtotal: subtotal > 0 ? subtotal : Number(order?.subtotal ?? 0), 
    tax, 
    discount, 
    total 
  };
}

function getOrderType(order: any) {
  return order?.order_type ?? order?.orderType ?? 'dine-in';
}

// ─── Component ────────────────────────────────────────────────────────────────
export function TablesView() {
  const { tables, orders, currentUser, setOrders, setTables } = usePOS();
  const { hasFeature } = useBranch();
  const navigate = useNavigate();

  const [selectedOrder, setSelectedOrder] = useState<any>(null);
  const [pickupBusy, setPickupBusy] = useState<string | null>(null);
  const [receiptUrl, setReceiptUrl] = useState<string | null>(null);
  const [movingTable, setMovingTable] = useState<{ orderId: string; fromTableId: string; fromNumber: number } | null>(null);
  const [cancellingOrder, setCancellingOrder] = useState<any>(null);
  const [mergingFrom, setMergingFrom] = useState<string | null>(null);

  const handleMoveTable = async (toTableId: string, itemIds: string[] | null) => {
    if (!movingTable) return;
    if (itemIds) {
      // Some items only: a new bill on the target; tables/orders refresh via realtime.
      const part = await TableController.moveOrderItems(movingTable.orderId, itemIds, toTableId, currentUser!);
      if (!part.success) { toast.error(friendlyError(part.error, 'Could not move the items')); return; }
      const toNumber = tables.find(t => t.id === toTableId)?.number ?? '?';
      toast.success(`Moved ${part.data.moved_items} ${part.data.moved_items === 1 ? 'item' : 'items'} from Table ${movingTable.fromNumber} to Table ${toNumber}`);
      setMovingTable(null);
      return;
    }
    const res = await TableController.transferOrder(movingTable.orderId, movingTable.fromTableId, toTableId, currentUser!);
    if (res.success) {
      const toTable = tables.find(t => t.id === toTableId);
      toast.success(`Moved from Table ${movingTable.fromNumber} to Table ${toTable?.number ?? '?'}`);
      setTables(prev => prev.map(t => {
        if (t.id === toTableId) return { ...t, status: 'occupied', currentOrderId: movingTable.orderId };
        if (t.id === movingTable.fromTableId) return { ...t, status: 'available', currentOrderId: undefined };
        return t;
      }));
      setOrders(prev => prev.map(o =>
        o.id === movingTable.orderId ? { ...o, tableId: toTableId, tableNumber: toTable?.number ?? o.tableNumber } : o
      ));
      setMovingTable(null);
    } else {
      toast.error(friendlyError(res.error, 'Failed to move table'));
    }
  };

  const handleToggleOrdering = async (table: any) => {
    const next = !table.orderingEnabled;
    const res = await TableController.setOrderingEnabled(table.id, next, currentUser!);
    if (res.success) {
      setTables(prev => prev.map(t => t.id === table.id ? { ...t, orderingEnabled: next } : t));
      toast.success(next ? `QR ordering enabled for Table ${table.number}` : `QR ordering disabled for Table ${table.number}`);
    } else {
      toast.error(friendlyError(res.error, 'Failed to update ordering status'));
    }
  };

  // Run a pickup action then optimistically update local state (realtime reconciles).
  const runPickup = async (
    id: string,
    fn: () => Promise<{ success: boolean; error?: string }>,
    okMsg: string,
    apply: (orders: any[]) => any[],
  ) => {
    setPickupBusy(id);
    const res = await fn();
    setPickupBusy(null);
    if (res.success) { toast.success(okMsg); setOrders(prev => apply(prev)); }
    else toast.error(friendlyError(res.error, 'Action failed'));
  };

  const handlePaid = async (orderId: string, _billNo: string, _summary: string) => {
    // 1. Update local state
    setOrders(prev => prev.filter(o => o.id !== orderId));

    setTables(prev => prev.map(t =>
      t.currentOrderId === orderId
        ? { ...t, status: 'available', currentOrderId: undefined }
        : t
    ));
    // Don't unmount PaymentModal here: it still has to show the print-receipt prompt; its onClose clears selectedOrder.

    // The server already freed the table, closed the guest party and QR session,
    // and (pickup) marked the order collected — pay_order / pay_order_items.
  };

  if (!currentUser) return null;
  // Who may take payment is the permission matrix's call, not a role name
  // (admin on the website and managers were locked out of takeaway/pickup).
  const canPay = permissionsFor(currentUser)?.canProcessPayments;
  const canCancelItems = permissionsFor(currentUser)?.canVoidSentItems;
  // Waiters add items; so does anyone given Cashier Adding, without switching role (admin has View Menu).
  const canAddItems = ['waiter', 'swaiter'].includes(currentUser.role) || (canCashierAddItems(currentUser) && currentUser.role !== 'admin');

  const getOrder = (tableId: string) => {
    const t = tables.find(t => t.id === tableId);
    if (!t?.currentOrderId) return null;
    return orders.find(o => o.id === t.currentOrderId) ?? null;
  };

  // Cashiers see available tables too, so they can switch QR ordering on for a party that was just seated.
  const getFilteredTables = () => tables;

  // Memoize takeaway orders to ensure it updates when orders change
  const takeawayOrders = useMemo(() =>
    orders.filter(o => getOrderType(o) === 'takeaway' && o.status === 'open'),
    [orders]
  );

  // All active pickup orders (managed inline on this page).
  const pickupOrders = useMemo(() =>
    orders.filter(o => getOrderType(o) === 'pickup' && o.status === 'open'),
    [orders]
  );

  // Owner's rule: only cashier, manager and admin merge bills.
  const canMerge = ['cashier', 'admin', 'manager'].includes(currentUser.role);
  const toMergeBill = (o: any, label: string): MergeBill => ({
    orderId: o.id, label, total: calcOrderTotals(o).total, hasPaid: (o.items ?? []).some((i: any) => i.paid),
  });
  // Every open bill on screen: occupied tables first, then takeaway orders.
  const openBills: MergeBill[] = [
    ...tables.flatMap(t => { const o = getOrder(t.id); return o ? [toMergeBill(o, `Table ${t.number}`)] : []; }),
    ...takeawayOrders.map(o => toMergeBill(o, `Takeaway #${o.billNumber ?? '—'}`)),
  ];
  const mergeFromBill = openBills.find(b => b.orderId === mergingFrom);
  const mergeButton = (orderId: string) => canMerge && (
    <button
      onClick={() => setMergingFrom(orderId)}
      className="w-full min-h-11 py-2 bg-white border border-gray-200 text-gray-600 rounded-xl text-xs font-semibold hover:bg-gray-50 transition-colors flex items-center justify-center gap-1.5"
    >
      <Merge className="size-3.5" /> Merge
    </button>
  );

  const filteredTables = getFilteredTables();
  const available = filteredTables.filter(t => t.status === 'available').length;
  // Ready to Bill includes both occupied tables AND open takeaway orders
  const occupied  = filteredTables.filter(t => t.status === 'occupied').length + takeawayOrders.length;

  const openOrderModal = async (tableId: string) => {
    try {
      const table = tables.find(t => t.id === tableId);
      const localOrder = getOrder(tableId);

      if (localOrder && localOrder.items?.length > 0) {
        setSelectedOrder({ ...localOrder, tableId, tableNumber: table?.number });
        return;
      }

      const orderItemsSelect = `id, order_id, product_id, product_name, quantity, price, subtotal, status, added_by_name, created_at, paid`;

      let data: any = null;
      let error: any = null;

      if (table?.currentOrderId) {
        const result = await supabase
          .from('orders')
          .select(`*, order_items (${orderItemsSelect})`)
          .eq('id', table.currentOrderId)
          .eq('branch_id', currentUser.branchId)
          .single();
        data = result.data;
        error = result.error;
      }

      // Fallback: find any open order for this table by table_id
      if (!data) {
        const result = await supabase
          .from('orders')
          .select(`*, order_items (${orderItemsSelect})`)
          .eq('table_id', tableId)
          .eq('status', 'open')
          .eq('branch_id', currentUser.branchId)
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle();
        data = result.data;
        error = result.error;
      }

      if (error) {
        console.error('[openOrderModal] Supabase fetch error:', error);
        toast.error('Failed to load bill: ' + error.message);
        return;
      }

      if (!data) {
        console.warn('[openOrderModal] No data returned from Supabase');
        console.warn('[openOrderModal] The table references order:', table.currentOrderId, 'which does not exist');
        
        // Clear the invalid order reference from the table
        await supabase
          .from('tables')
          .update({ current_order_id: null })
          .eq('id', tableId);
        
        setTables(prev => prev.map(t => 
          t.id === tableId ? { ...t, currentOrderId: undefined } : t
        ));
        
        toast.error('The bill for this table no longer exists. Reference has been cleared.');
        return;
      }

      const normalizedOrder = {
        id: data.id,
        tableId: data.table_id || tableId,
        tableNumber: data.table_number || table?.number || '-',
        status: data.status,
        subtotal: Number(data.subtotal || 0),
        tax: Number(data.tax || 0),
        discount: Number(data.discount || 0),
        total: Number(data.total || 0),
        createdAt: data.created_at ? new Date(data.created_at) : new Date(),
        completedAt: data.completed_at ? new Date(data.completed_at) : undefined,
        paymentMethod: data.payment_method,
        cashierId: data.cashier_id,
        cashierName: data.cashier_name,
        orderType: getOrderType(data),
        order_type: getOrderType(data),
        billNumber: data.bill_number,
        mergedLabel: data.merged_label ?? undefined,
        items: (data.order_items || []).map((item: any) => ({
          id: item.id,
          orderId: item.order_id,
          productId: item.product_id,
          productName: item.product_name || 'Item',
          quantity: Number(item.quantity || 1),
          price: Number(item.price || 0),
          subtotal: Number(item.subtotal || 0),
          status: item.status || 'pending',
          addedByName: item.added_by_name || 'Unknown',
          addedAt: item.created_at ? new Date(item.created_at) : new Date(),
          paid: item.paid ?? false,
          takeaway: item.takeaway ?? false,
        })),
      };

      setOrders(prev => {
        const exists = prev.some(o => o.id === normalizedOrder.id);
        return exists
          ? prev.map(o => o.id === normalizedOrder.id ? normalizedOrder : o)
          : [...prev, normalizedOrder];
      });

      setSelectedOrder(normalizedOrder);
    } catch (err: any) {
      console.error('[openOrderModal] Unexpected error:', err);
      toast.error('Unable to open bill. Please try again.');
    }
  };

  const openTakeawayOrderModal = async (order: any) => {
    try {
      // If order is already in local state with items, use it
      const localOrder = orders.find(o => o.id === order.id);
      if (localOrder && localOrder.items?.length > 0) {
        setSelectedOrder({ ...localOrder, tableId: null, tableNumber: 'Takeaway' });
        return;
      }

      // Fetch from Supabase
      const { data, error } = await supabase
        .from('orders')
        .select(`
          *,
          order_items (
            id,
            order_id,
            product_id,
            product_name,
            quantity,
            price,
            subtotal,
            status,
            added_by_name,
            created_at,
            paid
          )
        `)
        .eq('id', order.id)
        .eq('branch_id', currentUser.branchId)
        .single();

      if (error) {
        console.error('[openTakeawayOrderModal] Supabase fetch error:', error);
        toast.error('Failed to load order: ' + error.message);
        return;
      }

      if (!data) {
        toast.error('Order not found');
        return;
      }

      const normalizedOrder = {
        id: data.id,
        tableId: null,
        tableNumber: 'Takeaway',
        status: data.status,
        subtotal: Number(data.subtotal || 0),
        tax: Number(data.tax || 0),
        discount: Number(data.discount || 0),
        total: Number(data.total || 0),
        createdAt: data.created_at ? new Date(data.created_at) : new Date(),
        completedAt: data.completed_at ? new Date(data.completed_at) : undefined,
        paymentMethod: data.payment_method,
        cashierId: data.cashier_id,
        cashierName: data.cashier_name,
        orderType: getOrderType(data),
        order_type: getOrderType(data),
        billNumber: data.bill_number,
        mergedLabel: data.merged_label ?? undefined,
        items: (data.order_items || []).map((item: any) => ({
          id: item.id,
          orderId: item.order_id,
          productId: item.product_id,
          productName: item.product_name || 'Item',
          quantity: Number(item.quantity || 1),
          price: Number(item.price || 0),
          subtotal: Number(item.subtotal || 0),
          status: item.status || 'pending',
          addedByName: item.added_by_name || 'Unknown',
          addedAt: item.created_at ? new Date(item.created_at) : new Date(),
          paid: item.paid ?? false,
          takeaway: item.takeaway ?? false,
        })),
      };

      setOrders(prev => {
        const exists = prev.some(o => o.id === normalizedOrder.id);
        return exists
          ? prev.map(o => o.id === normalizedOrder.id ? normalizedOrder : o)
          : [...prev, normalizedOrder];
      });

      setSelectedOrder(normalizedOrder);
    } catch (err: any) {
      console.error('[openTakeawayOrderModal] Unexpected error:', err);
      toast.error('Unable to open order. Please try again.');
    }
  };

  return (
    <div className="h-full overflow-y-auto bg-gray-50">
      <div className="p-4 sm:p-6 space-y-6 max-w-7xl">
        {/* Header */}
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold text-gray-900">Tables</h1>
            <p className="text-gray-500 text-sm mt-0.5">
              Live table status — updates in real time
            </p>
          </div>
          <div className="flex flex-wrap gap-2 sm:gap-3 items-stretch">
            {(currentUser.role === 'waiter' || currentUser.role === 'swaiter') && (
              <button
                onClick={() => navigate('/dashboard')}
                className="w-full sm:w-auto justify-center min-h-11 flex items-center gap-2 bg-orange-500 text-white rounded-xl px-4 sm:px-5 font-semibold text-sm whitespace-nowrap shadow-sm active:bg-orange-600 transition-colors"
              >
                <UtensilsCrossed className="size-4" /> Menu
              </button>
            )}
            {(currentUser.role === 'cashier' || currentUser.role === 'admin') && (
              <button
                onClick={() => navigate('/takeaway')}
                className="w-full sm:w-auto justify-center min-h-11 flex items-center gap-2 bg-purple-600 text-white rounded-xl px-4 sm:px-5 font-semibold text-sm whitespace-nowrap shadow-sm hover:bg-purple-700 transition-colors"
              >
                <ShoppingBag className="size-4" /> New Takeaway
              </button>
            )}
            {(
              <div className="flex-1 sm:flex-none text-center bg-white rounded-xl px-4 sm:px-5 py-2 sm:py-3 border border-gray-100 shadow-sm">
                <p className="text-2xl font-bold text-emerald-600">{available}</p>
                <p className="text-xs text-gray-400">Available</p>
              </div>
            )}
            <div className="flex-1 sm:flex-none text-center bg-white rounded-xl px-4 sm:px-5 py-2 sm:py-3 border border-gray-100 shadow-sm">
              <p className="text-2xl font-bold text-blue-600">{occupied}</p>
              <p className="text-xs text-gray-400">{currentUser.role === 'cashier' ? 'Ready to Bill' : 'Occupied'}</p>
            </div>
          </div>
        </div>

        {/* Takeaway Orders Section - Only for Cashier */}
        {(canPay || canCancelItems) && takeawayOrders.length > 0 && (
          <div className="space-y-4">
            <div className="flex items-center gap-3">
              <ShoppingBag className="size-5 text-purple-600" />
              <h2 className="text-xl font-bold text-gray-900">Takeaway Orders</h2>
              <span className="bg-purple-100 text-purple-700 px-2 py-1 rounded-full text-xs font-bold">{takeawayOrders.length}</span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3 sm:gap-4">
              {takeawayOrders.map(order => {
                const { total } = calcOrderTotals(order);
                const pendingItems = order?.items?.filter((i: any) => i.status === 'pending').length ?? 0;

                return (
                  <div key={order.id} className="rounded-2xl border-2 border-purple-200 bg-purple-50 p-3 sm:p-4 min-w-0 cursor-pointer transition-all shadow-sm hover:border-purple-300 hover:shadow-md">
                    <div className="flex items-start justify-between mb-3">
                      <div className="size-10 bg-purple-200 rounded-xl flex items-center justify-center">
                        <ShoppingBag className="size-5 text-purple-700" />
                      </div>
                      <div className="flex flex-col items-end gap-1">
                        <span className="inline-flex items-center gap-1.5 text-xs font-medium px-2 py-1 rounded-full bg-purple-100 text-purple-700">
                          <span className="size-1.5 rounded-full bg-purple-500" />
                          Takeaway
                        </span>
                        {pendingItems > 0 && (
                          <span className="text-xs bg-red-500 text-white px-1.5 py-0.5 rounded-full font-bold animate-pulse">
                            {pendingItems} new
                          </span>
                        )}
                      </div>
                    </div>
                    <div>
                      <p className="font-bold text-gray-900 text-lg">
                        {`Takeaway #${order.billNumber ?? '—'}`}
                      </p>
                      {order.customerName && <p className="text-sm font-semibold text-gray-800 break-words" dir="auto">{order.customerName}</p>}
                      {order.mergedLabel && <p className="mt-1 mb-1 inline-block max-w-full break-words rounded-lg bg-violet-100 px-2 py-1 text-[11px] font-bold text-violet-700">{order.mergedLabel}</p>}
                      <p className="text-xs text-gray-400 mb-3 flex items-center gap-1">
                        <Clock className="size-3" /> {order.createdAt ? new Date(order.createdAt).toLocaleTimeString() : '—'}
                      </p>
                    </div>
                    <div className="space-y-2">
                      <div className="bg-white/80 rounded-xl p-2.5 space-y-1.5 border border-black/5">
                        <div className="flex justify-between text-xs">
                          <span className="text-gray-500">Items</span>
                          <span className="font-medium">{order.items?.length ?? 0}</span>
                        </div>
                        <div className="flex justify-between text-xs">
                          <span className="text-gray-500 flex items-center gap-1"><DollarSign className="size-3" />Total</span>
                          <span className="font-bold text-gray-900 whitespace-nowrap">{fmt(total)}</span>
                        </div>
                      </div>
                      {canPay && (
                        <button
                          onClick={() => openTakeawayOrderModal(order)}
                          className="w-full min-h-11 py-2 bg-purple-600 text-white rounded-xl text-xs font-semibold hover:bg-purple-700 transition-colors"
                        >
                          Process Payment
                        </button>
                      )}
                      {/* Same roles as New Takeaway; adds to this bill like a table's add-on. */}
                      {(currentUser.role === 'cashier' || currentUser.role === 'admin') && (
                        <button
                          onClick={() => navigate(`/takeaway?order=${encodeURIComponent(order.id)}`)}
                          className="w-full min-h-11 py-2 bg-white border border-purple-300 text-purple-700 rounded-xl text-xs font-semibold hover:bg-purple-100 transition-colors"
                        >
                          Add Items
                        </button>
                      )}
                      {canCancelItems && (
                        <button onClick={() => setCancellingOrder(order)} className="w-full min-h-11 py-2 bg-red-600 text-white rounded-xl text-xs font-semibold hover:bg-red-700 transition-colors">
                          Cancel Items
                        </button>
                      )}
                      {mergeButton(order.id)}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Pickup Orders — full inline management for the Cashier */}
        {canPay && pickupOrders.length > 0 && (
          <div className="space-y-4">
            <div className="flex items-center gap-3">
              <Package className="size-5 text-orange-600" />
              <h2 className="text-xl font-bold text-gray-900">Pickup Orders</h2>
              <span className="bg-orange-100 text-orange-700 px-2 py-1 rounded-full text-xs font-bold">{pickupOrders.length}</span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3 sm:gap-4">
              {pickupOrders.map((order: any) => {
                const { total } = calcOrderTotals(order);
                const actor = { id: currentUser?.id, name: currentUser?.name, branchId: currentUser?.branchId };
                const isOnline = order.pickupPayType === 'online';
                const pending = isOnline && order.paymentStatus === 'pending_verification';
                const paid = order.paymentStatus === 'paid';
                const canAdvance = !isOnline || paid;
                const busy = pickupBusy === order.id;
                const methodLabel = order.pickupMethod === 'grab' ? 'Grab Express' : order.pickupMethod === 'lalamove' ? 'Lalamove' : 'Self Pickup';
                return (
                  <div key={order.id} className="rounded-2xl border-2 border-orange-200 bg-orange-50 p-3 sm:p-4 min-w-0 shadow-sm flex flex-col">
                    <div className="flex items-start justify-between mb-2">
                      <div className="size-10 bg-orange-200 rounded-xl flex items-center justify-center"><Package className="size-5 text-orange-700" /></div>
                      <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${order.pickupStatus === 'ready' ? 'bg-emerald-100 text-emerald-700' : 'bg-blue-100 text-blue-700'}`}>{(order.pickupStatus ?? 'preparing').toUpperCase()}</span>
                    </div>
                    <p className="font-bold text-gray-900 text-base truncate" dir="auto">{order.customerName || 'Customer'}</p>
                    <p className="text-xs text-gray-400 mb-2 flex items-center gap-1 min-w-0 break-all"><Clock className="size-3 shrink-0" /> #{order.billNumber ?? '—'} · {order.customerPhone}</p>
                    <div className="bg-white/80 rounded-xl p-2.5 space-y-1.5 border border-black/5 mb-2">
                      <div className="flex justify-between text-xs"><span className="text-gray-500">Items</span><span className="font-medium">{order.items?.length ?? 0}</span></div>
                      <div className="flex justify-between text-xs"><span className="text-gray-500 flex items-center gap-1"><DollarSign className="size-3" />Total</span><span className="font-bold text-gray-900 whitespace-nowrap">{fmt(total)}</span></div>
                      <div className="flex justify-between text-xs"><span className="text-gray-500">Method</span><span className="font-medium text-right">{methodLabel}</span></div>
                      <div className="flex justify-between text-xs"><span className="text-gray-500">Payment</span>
                        <span className="font-bold">{isOnline ? (order.paymentStatus === 'paid' ? 'Online · Paid' : order.paymentStatus === 'rejected' ? 'Online · Rejected' : 'Online · Verify') : 'Cash'}</span>
                      </div>
                    </div>

                    {/* Online payment verification */}
                    {pending && (
                      <div className="space-y-1.5 mb-2">
                        {order.paymentReceiptUrl && (
                          <button onClick={() => setReceiptUrl(order.paymentReceiptUrl)} className="w-full min-h-11 py-1.5 rounded-lg bg-gray-100 text-gray-700 text-xs font-bold">View Receipt</button>
                        )}
                        <div className="grid grid-cols-2 gap-1.5">
                          <button disabled={busy} onClick={() => runPickup(order.id, () => PickupController.approvePayment(order.id, actor), 'Payment approved', prev => prev.map(o => o.id === order.id ? { ...o, paymentStatus: 'paid' } : o))} className="min-h-11 py-1.5 rounded-lg bg-emerald-500 text-white text-xs font-bold disabled:opacity-50">Approve</button>
                          <button disabled={busy} onClick={() => confirm('Reject this payment? The order stays open until you cancel it.') && runPickup(order.id, () => PickupController.rejectPayment(order.id, actor), 'Payment rejected', prev => prev.map(o => o.id === order.id ? { ...o, paymentStatus: 'rejected' } : o))} className="min-h-11 py-1.5 rounded-lg bg-red-500 text-white text-xs font-bold disabled:opacity-50">Reject</button>
                        </div>
                      </div>
                    )}

                    {/* Status / collection actions */}
                    <div className="mt-auto space-y-1.5">
                      {order.paymentStatus === 'rejected' && (
                        <button disabled={busy} onClick={() => confirm('Cancel this pickup order? It is removed from the kitchen and the customer link stops working.') && runPickup(order.id, () => PickupController.cancelOrder(order.id, actor), 'Order cancelled', prev => prev.filter(o => o.id !== order.id))} className="w-full min-h-11 py-2 bg-red-600 text-white rounded-xl text-xs font-semibold disabled:opacity-50">Cancel order</button>
                      )}
                      {canAdvance && order.pickupStatus !== 'ready' && (
                        <button disabled={busy} onClick={() => runPickup(order.id, () => PickupController.setPickupStatus(order.id, 'ready', actor), 'Marked Ready', prev => prev.map(o => o.id === order.id ? { ...o, pickupStatus: 'ready' } : o))} className="w-full min-h-11 py-2 bg-emerald-600 text-white rounded-xl text-xs font-semibold disabled:opacity-50">Mark Ready</button>
                      )}
                      {canAdvance && order.pickupStatus === 'ready' && !isOnline && (
                        <button onClick={() => setSelectedOrder({ ...order, tableId: null, tableNumber: 'Pickup' })} className="w-full min-h-11 py-2 bg-orange-600 text-white rounded-xl text-xs font-semibold">Collect Cash</button>
                      )}
                      {canAdvance && order.pickupStatus === 'ready' && isOnline && (
                        <button disabled={busy} onClick={() => runPickup(order.id, () => PickupController.markPicked(order.id, actor), 'Order collected', prev => prev.filter(o => o.id !== order.id))} className="w-full min-h-11 py-2 bg-gray-900 text-white rounded-xl text-xs font-semibold disabled:opacity-50">Mark Picked</button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Pickup receipt viewer */}
        {receiptUrl && (
          <div className="fixed inset-0 z-[120] bg-black/80 flex items-center justify-center p-4" onClick={() => setReceiptUrl(null)}>
            <img src={receiptUrl} alt="Payment receipt" className="max-h-[90dvh] max-w-full rounded-xl shadow-2xl" onClick={e => e.stopPropagation()} />
          </div>
        )}

        {/* Table Grid */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3 sm:gap-4">
          {filteredTables.map(table => {
            const order = getOrder(table.id);
            const cfg = statusConfig[table.status];
            const pendingItems = order?.items?.filter((i: any) => i.status === 'pending').length ?? 0;
            const { total } = calcOrderTotals(order);
            
            const hasOrderWithItems = order && order.items?.length > 0;
            
            return (
              <div key={table.id} className={`rounded-2xl border-2 p-3 sm:p-4 min-w-0 cursor-pointer transition-all shadow-sm ${cfg.card}`}>
                <div className="flex items-start justify-between mb-3">
                  <div className="size-10 bg-gray-100 rounded-xl flex items-center justify-center">
                    <UtensilsCrossed className="size-5 text-gray-600" />
                  </div>
                  <div className="flex flex-col items-end gap-1">
                    <span className={`inline-flex items-center gap-1.5 text-xs font-medium px-2 py-1 rounded-full ${cfg.badge}`}>
                      <span className={`size-1.5 rounded-full ${cfg.dot}`} />
                      {cfg.label}
                    </span>
                    {pendingItems > 0 && (
                      <span className="text-xs bg-red-500 text-white px-1.5 py-0.5 rounded-full font-bold animate-pulse">
                        {pendingItems} new
                      </span>
                    )}
                    {table.needsWaiter && (
                      <span className="text-xs bg-amber-100 text-amber-800 px-1.5 py-0.5 rounded-full font-bold">
                        Waiter call
                      </span>
                    )}
                  </div>
                </div>
                <p className="font-bold text-gray-900 text-lg">Table {table.number}</p>
                {order?.mergedLabel && <p className="mt-1 mb-1 inline-block max-w-full break-words rounded-lg bg-violet-100 px-2 py-1 text-[11px] font-bold text-violet-700">{order.mergedLabel}</p>}
                <p className="text-xs text-gray-400 mb-2 flex items-center gap-1">
                  <Users className="size-3" /> {table.capacity} seats
                </p>
                {/* Hidden when QR ordering is switched off for this restaurant (super-admin). */}
                {hasFeature('groupOrdering') && ['cashier', 'waiter', 'swaiter', 'admin'].includes(currentUser.role) && (
                  <button
                    onClick={() => void handleToggleOrdering(table)}
                    className={`w-full mb-3 flex items-center justify-center gap-1.5 min-h-11 py-1.5 rounded-lg text-xs font-bold transition-colors ${
                      table.orderingEnabled
                        ? 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                        : 'bg-gray-100 text-gray-500 hover:bg-gray-200'
                    }`}
                  >
                    <QrCode className="size-3" />
                    QR Ordering: {table.orderingEnabled ? 'On' : 'Off'}
                  </button>
                )}
                {order ? (
                  <div className="space-y-2">
                    <div className="bg-white/80 rounded-xl p-2.5 space-y-1.5 border border-black/5">
                      <div className="flex justify-between text-xs">
                        <span className="text-gray-500">Items</span>
                        <span className="font-medium">{order.items?.length ?? 0}</span>
                      </div>
                      <div className="flex justify-between text-xs">
                        <span className="text-gray-500 flex items-center gap-1"><DollarSign className="size-3" />Total</span>
                        <span className="font-bold text-gray-900 whitespace-nowrap">{fmt(total)}</span>
                      </div>
                    </div>
                    {canPay && (
                      <button 
                        onClick={() => void openOrderModal(table.id)} 
                        className="w-full min-h-11 py-2 bg-emerald-600 text-white rounded-xl text-xs font-semibold hover:bg-emerald-700 transition-colors"
                      >
                        {hasOrderWithItems ? 'Process Payment' : 'Open Bill'}
                      </button>
                    )}
                    {canAddItems && (
                      <button onClick={() => navigate(`/table/${table.id}`)} className="w-full min-h-11 py-2 bg-blue-600 text-white rounded-xl text-xs font-semibold hover:bg-blue-700 transition-colors">
                        Add Items
                      </button>
                    )}
                    {currentUser.role === 'admin' && (
                      <button onClick={() => navigate(`/table/${table.id}`)} className="w-full min-h-11 py-2 bg-gray-700 text-white rounded-xl text-xs font-semibold hover:bg-gray-800 transition-colors">
                        View Menu
                      </button>
                    )}
                    {canCancelItems && !['waiter', 'swaiter', 'admin'].includes(currentUser.role) && (
                      <button onClick={() => navigate(`/table/${table.id}`)} className="w-full min-h-11 py-2 bg-red-600 text-white rounded-xl text-xs font-semibold hover:bg-red-700 transition-colors">
                        Cancel Items
                      </button>
                    )}
                    {['cashier', 'waiter', 'swaiter', 'admin'].includes(currentUser.role) && table.currentOrderId && (
                      <button
                        onClick={() => setMovingTable({ orderId: table.currentOrderId!, fromTableId: table.id, fromNumber: table.number })}
                        className="w-full min-h-11 py-2 bg-white border border-gray-200 text-gray-600 rounded-xl text-xs font-semibold hover:bg-gray-50 transition-colors flex items-center justify-center gap-1.5"
                      >
                        <ArrowLeftRight className="size-3.5" /> Move Table
                      </button>
                    )}
                    {mergeButton(order.id)}
                  </div>
                ) : (
                  <>
                    {currentUser.role === 'cashier' && table.status === 'occupied' && (
                      <button
                        onClick={() => void openOrderModal(table.id)}
                        className="w-full min-h-11 py-2 bg-emerald-600 text-white rounded-xl text-xs font-semibold hover:bg-emerald-700 transition-colors mt-1"
                      >
                        Open Bill
                      </button>
                    )}
                    {(currentUser.role === 'waiter' || currentUser.role === 'swaiter' || currentUser.role === 'admin' || currentUser.role === 'manager') && (
                      <button onClick={() => navigate(`/table/${table.id}`)} className="w-full min-h-11 py-2 bg-gray-900 text-white rounded-xl text-xs font-semibold hover:bg-gray-800 transition-colors mt-1">
                        Start Order
                      </button>
                    )}
                  </>
                )}
              </div>
            );
          })}
        </div>

        {filteredTables.length === 0 && (
          <div className="flex flex-col items-center justify-center h-64 text-gray-400 gap-3">
            <UtensilsCrossed className="size-12 opacity-30" />
            <p className="text-sm text-center">
              {currentUser.role === 'admin' ? 'No tables found — add tables in Manage Tables' : 'No tables set up yet — ask an admin'}
            </p>
          </div>
        )}
      </div>

      {/* ── Move Table modal ────────────────────────────────────────────────── */}
      {movingTable && (
        <MoveTableModal
          items={orders.find(o => o.id === movingTable.orderId)?.items ?? []}
          tables={tables}
          onMove={handleMoveTable}
          onClose={() => setMovingTable(null)}
        />
      )}

      {mergeFromBill && (
        <MergeBillsModal
          from={mergeFromBill}
          bills={openBills}
          currentUser={currentUser}
          onClose={() => setMergingFrom(null)}
        />
      )}

      {cancellingOrder && (
        <CancelTakeawayItemsModal
          order={cancellingOrder}
          currentUser={currentUser}
          onClose={() => setCancellingOrder(null)}
        />
      )}

      {/* ── Payment Modal (shared, includes loyalty panel) ─────────────────── */}
      {selectedOrder && (
        <PaymentModal
          isOpen={!!selectedOrder}
          order={selectedOrder}
          currentUser={currentUser}
          onClose={() => setSelectedOrder(null)}
          onPaid={handlePaid}
        />
      )}
    </div>
  );
}
