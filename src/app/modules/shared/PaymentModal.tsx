/**
 * PaymentModal
 * Extracted from TablesView so it can be reused independently.
 * Handles cash / card / QR / bank / split payment flows + receipt printing.
 */
import { useState, useMemo, useEffect, useRef } from 'react';
import {
  X, Clock, CheckCircle, CreditCard, Banknote, QrCode, Landmark,
  SplitSquareHorizontal, Plus, Minus, Search, UserCheck, Star, Gift,
  ShieldAlert, Users, Check, HandCoins,
  Printer,
} from 'lucide-react';
import { toast } from 'sonner';
import { Capacitor, registerPlugin } from '@capacitor/core';
import { supabase } from '../../../lib/supabase';
import { CURRENCY, fmt, orderTotal } from '../../../lib/currency';
import { DEFAULT_RECEIPT_FORMAT, type ReceiptFormat } from '../../../lib/billFormat';
import { INVOICE_FROM } from '../../../lib/branding';
import { LoyaltyController } from '../../controllers/LoyaltyController';
import { DebtController, DebtAccount, DEBT_KIND_LABEL, DEBT_KIND_PCT } from '../../controllers/DebtController';
import { cachedPrinters, reachablePrinters } from '../../controllers/PrinterController';
import type { Customer, DiscountPreset } from '../../models/types';
import { ROLE_PERMISSIONS, permissionsFor } from '../../models/types';
import { DeviceService } from '../../services/DeviceService';
import { showBill, showPaid, billClosed } from '../../services/CustomerDisplay';
import { PrintService, cleanPrintText, type PrintLine, type ReceiptLine } from '../../services/PrintService';
import { useBranch } from '../../context/BranchContext';
import { BILL_METHODS, METHOD_LABELS, offeredMethods, nextMixMethod, offeredRows, type BillMethod as MixMethod } from '../../models/paymentMethods';
import { useOrders } from '../../context/OrdersContext';
import { computeTax, presetDiscountAmount, splitDue, splitLineQty, withSplitLines, round2, type SplitLine, type GuestDiscount } from '../../../lib/money';
import { mapOrder } from '../../models/mappers';
import { merchantQrUrl } from '../../services/PickupService';
import QRCode from 'qrcode';
import { friendlyError } from '../../../lib/errors';
import { isNativeApp, isStaffPhone } from '../../../lib/platform';
import { choicesText } from '../../models/modifierLines';
import { takeawaySuffix } from '../../models/takeawayLines';
import { formatTime } from '../../../lib/date';

const NO_RECEIPT_PRINTER = 'No receipt printer set up — add one in Printers (station: Receipts)';

// ── Types ─────────────────────────────────────────────────────────────────────
type SimpleMethod = Exclude<MixMethod, 'account'>;
type PaymentMode  = MixMethod | 'mix' | 'split-items';
interface SplitEntry { method: MixMethod; amount: string; }

// ── Helpers ───────────────────────────────────────────────────────────────────
export function calcOrderTotals(order: any) {
  if (!order) return { subtotal: 0, tax: 0, discount: 0, total: 0 };
  const total = orderTotal(order);
  // Voided (cancelled) items stay on the order for the audit trail but are never charged.
  const items: any[] = (order?.items ?? order?.order_items ?? []).filter((i: any) => i.status !== 'cancelled');
  const subtotal = items.reduce((s, i) => s + Number(i.price ?? i.unit_price ?? 0) * Number(i.quantity ?? i.qty ?? 1), 0);
  const tax = Number(order?.tax ?? order?.tax_amount ?? 0);
  const discount = Number(order?.discount ?? order?.discount_amount ?? 0);
  return { subtotal: subtotal > 0 ? subtotal : Number(order?.subtotal ?? 0), tax, discount, total };
}

export function getOrderType(order: any) {
  return order?.order_type ?? order?.orderType ?? 'dine-in';
}

function escapeHtml(v: string) {
  return v.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
}

/** Receipt lines for the thermal printer. `payment` lines are omitted for a bill printed
 *  before payment (then the header says NOT PAID). */
export function buildReceiptLines(o: {
  businessName: string; billNo: string; order: any; cashier: string;
  totals: { subtotal: number; tax: number; discount: number; total: number };
  payment?: PrintLine[];
  /** A line under the header, e.g. SPLIT PAYMENT - PART 2. */
  heading?: string;
  discountLabel?: string;
  /** When the bill was paid (a reprint); default now. */
  at?: Date;
  /** The branch's receipt format (Business Settings); default = the standard receipt. */
  format?: ReceiptFormat;
  /** The invoice "From" text; default the branch's saved one (Business Settings' preview passes its unsaved text). */
  invoiceFrom?: string;
}): ReceiptLine[] {
  const f = o.format ?? DEFAULT_RECEIPT_FORMAT;
  const label = (k: keyof ReceiptFormat['labels']) => cleanPrintText(f.labels[k]);
  const centered = (t: string) => (cleanPrintText(t).trim() ? [{ text: cleanPrintText(t).trim(), align: 'center' as const }] : []);
  const when = (o.at ?? new Date()).toLocaleString('en-GB', { day: '2-digit', month: '2-digit', year: '2-digit', hour: 'numeric', minute: '2-digit', hour12: true });
  const where = o.order.orderType === 'takeaway' ? 'Takeaway' : o.order.orderType === 'pickup' ? 'Pickup' : `${label('table')} ${cleanPrintText(o.order.tableNumber ?? '')}`;
  const items = (o.order.items || []).filter((i: any) => i.status !== 'cancelled');
  const name = cleanPrintText(o.businessName);
  // Address / phone lines from Business Settings' invoice "From" text (its first line is often the name again).
  const from = (o.invoiceFrom ?? INVOICE_FROM).split('\n').map(l => cleanPrintText(l).trim()).filter(Boolean);
  if (from[0]?.toLowerCase() === name.trim().toLowerCase()) from.shift();
  return [
    ...(f.showLogo ? ['logo' as const] : []),
    { text: name.toUpperCase(), style: 'large', align: 'center' },
    ...(f.showAddress ? from.map(text => ({ text, align: 'center' as const })) : []),
    ...centered(f.extraLine),
    ...(o.payment ? [] : [{ text: 'BILL - NOT PAID', style: 'large' as const, align: 'center' as const }]),
    ...(o.heading ? [{ text: o.heading, style: 'bold' as const, align: 'center' as const }] : []),
    'rule',
    { text: label('billNo'), value: o.billNo || '-' },
    { text: label('date'), value: when },
    // A merged bill names every table/takeaway it holds instead of the single Table row.
    o.order.mergedLabel
      ? { text: cleanPrintText(o.order.mergedLabel).toUpperCase(), style: 'bold', align: 'center' }
      : { text: o.order.orderType === 'takeaway' || o.order.orderType === 'pickup' ? label('order') : label('table'), value: where },
    ...PrintService.customerLines(o.order),
    ...(f.showCashier ? [{ text: label('cashier'), value: cleanPrintText(o.cashier || 'N/A') }] : []),
    'rule',
    ...items.flatMap((i: any): PrintLine[] => {
      const name = cleanPrintText(i.productName || i.product_name || 'Item');
      const qty = Number(i.quantity ?? i.qty ?? 1);
      const lineTotal = Number(i.price ?? i.unit_price ?? 0) * qty;
      const shown = choicesText(i.modifiers);
      const mods = shown ? [{ text: `     + ${cleanPrintText(shown)}` }] : [];
      return [{ text: `${qty} x ${name}${takeawaySuffix(i)}`, value: fmt(lineTotal) }, ...mods];
    }),
    'rule',
    { text: label('subtotal'), value: fmt(o.totals.subtotal) },
    ...(f.showZeroTax || o.totals.tax !== 0 ? [{ text: label('tax'), value: fmt(o.totals.tax) }] : []),
    { text: o.discountLabel || label('discount'), value: fmt(o.totals.discount) },
    { text: label('total'), value: fmt(o.totals.total), style: 'large' },
    'rule',
    // "Powered by" is fixed (not in the format) and only on a paid receipt.
    ...(o.payment ? [...o.payment, 'rule' as const, ...centered(f.thankYou), { text: 'Powered by SmartPos', style: 'small' as const, align: 'center' as const }]
                  : centered(f.notPaidNote)),
    ...centered(f.footerNote),
  ];
}

/** The receipt label for a split guest's own discount: "DISCOUNT 10%" or "DISCOUNT RM 5.00" (the amount taken). */
export function guestDiscountLabel(disc: GuestDiscount, discount: number, prefix = DEFAULT_RECEIPT_FORMAT.labels.discount): string | undefined {
  if (!(discount > 0)) return undefined;
  return disc?.kind === 'pct' ? `${prefix} ${round2(disc.value)}%` : `${prefix} ${fmt(discount)}`;
}

/** One split-by-item guest's receipt: only the rows they paid, with the total (`amount`) and this guest's
 *  discount (`discount`) as pay_order_items stored them. Tax = what it charged minus the discounted amount. */
export function splitGuestReceipt(o: {
  businessName: string; billNo: string; order: any; cashier: string;
  rows: any[]; part: number | null; disc: GuestDiscount; discount: number; amount: number;
  tax: { taxEnabled: boolean; taxRate: number; taxInclusive: boolean };
  method: string; received: number | null;
  format?: ReceiptFormat;
}) {
  const subtotal = round2(o.rows.reduce((s, i) => s + Number(i.price ?? 0) * Number(i.quantity ?? 1), 0));
  const net = round2(subtotal - o.discount);
  const tax = o.tax.taxInclusive ? computeTax(o.amount, o.tax.taxEnabled, o.tax.taxRate, true) : round2(o.amount - net);
  const totals = { subtotal, discount: o.discount, tax, total: o.amount };
  const heading = o.part ? `SPLIT PAYMENT - PART ${o.part}` : 'SPLIT PAYMENT';
  const method = o.method.toUpperCase();
  const order = { ...o.order, items: o.rows };
  const lines = buildReceiptLines({
    businessName: o.businessName, billNo: o.billNo, order, cashier: o.cashier, totals, heading, format: o.format,
    discountLabel: guestDiscountLabel(o.disc, o.discount, cleanPrintText((o.format ?? DEFAULT_RECEIPT_FORMAT).labels.discount)),
    payment: [
      { text: 'PAYMENT', value: method },
      ...(o.received != null ? [
        { text: 'RECEIVED', value: fmt(o.received) },
        { text: 'CHANGE', value: fmt(Math.max(0, o.received - o.amount)) },
      ] : []),
    ],
  });
  return { lines, order, totals, summary: `${heading} - ${method}`, billNo: o.billNo };
}
type GuestReceipt = ReturnType<typeof splitGuestReceipt>;

/** The full bill's totals as pay_order_items wrote them when the last guest paid (discount = the guests' sum, 0073); null if not read. */
export function completedOrderTotals(row: any): { subtotal: number; discount: number; tax: number; total: number } | null {
  if (!row || row.total == null) return null;
  return { subtotal: Number(row.subtotal ?? 0), discount: Number(row.discount ?? 0), tax: Number(row.tax ?? 0), total: Number(row.total) };
}

/** Sends receipt lines to the branch's receipt (cashier-station) printers. True once at least one took it. */
export async function sendToReceiptPrinters(branchId: string, lines: ReceiptLine[]): Promise<boolean> {
  const printers = reachablePrinters(branchId)
    .filter(p => (p.stations || []).includes('cashier'));
  if (!printers.length) { toast.error(NO_RECEIPT_PRINTER); return false; }
  const results = await Promise.all(printers.map(printer =>
    PrintService.sendToPrinter({ printerIp: printer.ipAddress!, printerPort: printer.port || 9100, bytes: PrintService.render(lines, printer.paperWidth, { margin: true }) })
      .then(res => {
        if (res.success) toast.success('Receipt printed');
        else toast.error(`Receipt printer ${printer.name || printer.ipAddress}: ${res.error}`);
        return res.success;
      }, () => { toast.error(`Receipt printer ${printer.name || printer.ipAddress}: not printed`); return false; })));
  return results.some(Boolean);
}

// ESC p for connector pin 2, then pin 5 (drawers are wired to either). Nothing that feeds or cuts paper.
const DRAWER_PULSE = new Uint8Array([0x1b, 0x70, 0x00, 0x19, 0xfa, 0x1b, 0x70, 0x01, 0x19, 0xfa]);

/** The drawer port of a SUNMI POS (CashDrawerPlugin.java, app 1.7+). Settles within about 3 s. */
const CashDrawer = registerPlugin<{ open(): Promise<void> }>('CashDrawer');
const NO_DRAWER_SERVICE = 'This device has no cash drawer service';   // CashDrawerPlugin.java: not a SUNMI POS

/** Opens the cash drawer: the POS's own drawer port first, else the one wired to the receipt printer(s).
 *  Not awaited by callers and never rejects: the payment is already taken. */
export async function openCashDrawer(branchId: string): Promise<void> {
  let portFailed = false;
  // One toast (same id): the POS port's own reason is not replaced by the printer's.
  const failed = (name = 'the receipt printer') => { if (!portFailed) toast.error(`Cash drawer: no answer from ${name}`, { id: 'cash-drawer' }); };
  // Without the plugin nothing is awaited: the pulse below is then queued before the receipt.
  if (isNativeApp() && Capacitor.isPluginAvailable('CashDrawer')) {
    try { await CashDrawer.open(); return; } catch (e: any) {
      const message = String(e?.message ?? '');
      if (message !== NO_DRAWER_SERVICE) {
        portFailed = true;
        const reason = message.replace(/^(The cash drawer did not open|Cash drawer: (null$)?)/, '').replace(/^The cash drawer service/, 'the drawer service');
        toast.error(`Cash drawer did not open${reason && `: ${reason}`}`, { id: 'cash-drawer' });
      }
    }
  }
  try {
    await Promise.all(reachablePrinters(branchId).filter(p => (p.stations || []).includes('cashier')).map(async printer => {
      const res = await PrintService.sendToPrinter({ printerIp: printer.ipAddress!, printerPort: printer.port || 9100, bytes: DRAWER_PULSE });
      if (!res.success) failed(printer.name || printer.ipAddress);
    }));
  } catch { failed(); }
}

/** Did a whole-bill payment include cash? From pay_order's summary ("CASH", "CARD 5.00 + CASH 7.00"): after a lost reply
 *  the method on screen may not be the one that was paid. */
export const paidInCash = (summary: string, total: number) => total > 0 && /\bCASH\b/.test(summary);

/** The browser print page (no receipt printer): the receipt as the thermal printer draws it (PrintService.preview). */
export function printReceipt(lines: ReceiptLine[], billNo: string) {
  // Opened from the iPhone home screen a print page may stay blank with no way back.
  if (isStaffPhone()) { toast.info('Print it on the cashier tablet'); return false; }
  let src: string;
  try { src = PrintService.preview(lines, 80, { margin: true }); }
  catch { toast.error('Receipt not printed: this browser cannot draw it'); return false; }
  const win = window.open('', '', 'width=420,height=900');
  if (!win) { toast.error('Please allow pop-ups to print receipts'); return false; }
  win.document.write(`<html><head><title>Receipt ${escapeHtml(billNo)}</title><style>
    body{margin:0;background:#fff;}img{display:block;width:72mm;max-width:100%;margin:0 auto;}
    @media print{@page{margin:0;}}
  </style></head><body onload="window.print();window.close();">
    <img src="${src}" alt="Receipt ${escapeHtml(billNo)}" />
  </body></html>`);
  win.document.close();
  return true;
}

// ── CustomerPanel ─────────────────────────────────────────────────────────────
interface CustomerPanelProps {
  branchId: string;
  loyaltyDiscount: number;
  onCustomerChange: (c: Customer | null) => void;
  onRedemptionChange: (discount: number, points: number) => void;
  linkedCustomer: Customer | null;
}

function CustomerPanel({ branchId, loyaltyDiscount, onCustomerChange, onRedemptionChange, linkedCustomer }: CustomerPanelProps) {
  const [phone, setPhone] = useState('');
  const [searching, setSearching] = useState(false);
  const [addMode, setAddMode] = useState(false);
  const [newName, setNewName] = useState('');
  const { settings: branchSettings, businessName } = useBranch();
  const settings = branchSettings.loyalty;

  const search = async () => {
    if (!phone.trim()) return;
    setSearching(true);
    const res = await LoyaltyController.findByPhone(phone.trim(), branchId);
    setSearching(false);
    if (!res.success) { toast.error('Lookup failed'); return; }
    if (res.customer) {
      onCustomerChange(res.customer);
      setAddMode(false);
    } else {
      toast.info('Customer not found — add them?');
      setAddMode(true);
    }
  };

  const addNew = async () => {
    if (!newName.trim() || !phone.trim()) return;
    setSearching(true);
    const res = await LoyaltyController.createCustomer({ name: newName.trim(), phone: phone.trim(), branchId });
    setSearching(false);
    if (!res.success) { toast.error(friendlyError(res.error, 'Failed to add')); return; }
    onCustomerChange(res.customer!);
    setAddMode(false);
    toast.success('Customer added to loyalty program');
  };

  const unlink = () => {
    onCustomerChange(null);
    onRedemptionChange(0, 0);
    setPhone('');
    setAddMode(false);
    setNewName('');
  };

  const maxPoints = linkedCustomer ? Math.min(linkedCustomer.pointsBalance, Math.floor(linkedCustomer.pointsBalance / settings.minimumRedemption) * settings.minimumRedemption) : 0;
  const canRedeem = linkedCustomer && linkedCustomer.pointsBalance >= settings.minimumRedemption;

  if (!settings.enabled) return null;

  return (
    <div className="border rounded-xl overflow-hidden">
      <div className="flex items-center gap-2 px-3 py-2 bg-amber-50 border-b border-amber-100">
        <Star className="size-3.5 text-amber-500 shrink-0" />
        <p className="text-xs font-semibold text-amber-700">Loyalty — {settings.pointsLabel}</p>
      </div>

      {!linkedCustomer ? (
        <div className="p-3 space-y-2">
          {!addMode ? (
            <div className="flex gap-2">
              <input
                type="tel"
                placeholder="Phone number…"
                value={phone}
                onChange={e => setPhone(e.target.value)}
                onKeyDown={e => e.key === 'Enter' && search()}
                className="flex-1 text-sm border rounded-lg px-3 py-2 focus:outline-none focus:border-ring"
              />
              <button
                onClick={search}
                disabled={searching || !phone.trim()}
                className="px-3 py-2 bg-orange-700 text-white rounded-lg text-xs font-medium hover:bg-orange-800 disabled:opacity-40 disabled:bg-gray-400 flex items-center gap-1"
              >
                <Search className="size-3.5" />
                {searching ? '…' : 'Find'}
              </button>
            </div>
          ) : (
            <div className="space-y-2">
              <p className="text-xs text-gray-500">New customer — enter their name to register:</p>
              <input
                type="text"
                placeholder="Customer name"
                value={newName}
                onChange={e => setNewName(e.target.value)}
                className="w-full text-sm border rounded-lg px-3 py-2 focus:outline-none focus:border-ring"
              />
              <div className="flex gap-2">
                <button onClick={() => setAddMode(false)} className="flex-1 py-2 text-xs text-gray-600 border rounded-lg hover:bg-gray-50">Back</button>
                <button onClick={addNew} disabled={searching || !newName.trim()} className="flex-1 py-2 text-xs bg-orange-700 text-white rounded-lg hover:bg-orange-800 disabled:opacity-40 disabled:bg-gray-400">
                  {searching ? 'Adding…' : 'Add & Link'}
                </button>
              </div>
            </div>
          )}
        </div>
      ) : (
        <div className="p-3 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <UserCheck className="size-4 text-emerald-500" />
              <div className="min-w-0">
                <p className="text-sm font-semibold break-words" dir="auto">{linkedCustomer.name}</p>
                <p className="text-xs text-gray-500">{linkedCustomer.phone}</p>
              </div>
            </div>
            <button onClick={unlink} className="text-xs text-gray-500 hover:text-red-500 px-2 py-1 rounded">Unlink</button>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 bg-amber-50 rounded-lg px-3 py-2">
            <div className="flex items-center gap-1.5">
              <Gift className="size-3.5 text-amber-500" />
              <span className="text-sm font-bold text-amber-700">{linkedCustomer.pointsBalance.toLocaleString()}</span>
              <span className="text-xs text-amber-600">{settings.pointsLabel}</span>
            </div>
            {canRedeem && loyaltyDiscount === 0 ? (
              <button
                onClick={() => onRedemptionChange(
                  round2(maxPoints / settings.redemptionRate),   // as pay_order's round(…, 2)
                  maxPoints
                )}
                className="text-xs bg-orange-700 text-white px-2.5 py-1 rounded-lg hover:bg-orange-800"
              >
                Redeem All
              </button>
            ) : loyaltyDiscount > 0 ? (
              <div className="flex items-center gap-2">
                <span className="text-xs font-semibold text-emerald-600">−{fmt(loyaltyDiscount)} applied</span>
                <button onClick={() => onRedemptionChange(0, 0)} className="text-xs text-gray-500 hover:text-red-500">✕</button>
              </div>
            ) : (
              <span className="text-xs text-gray-500">Need {settings.minimumRedemption} to redeem</span>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

// ── CashChangeRow ─────────────────────────────────────────────────────────────
// Controlled by the parent so the entered amount drives both validation and the
// printed receipt (change due). Leaving it blank means "exact cash" (no change).
function CashChangeRow({ total, value, onChange }: { total: number; value: string; onChange: (v: string) => void }) {
  const change = Math.max(0, (parseFloat(value) || 0) - total);
  return (
    <div className="flex items-center gap-3 bg-emerald-50 rounded-xl p-3 border border-emerald-100">
      <div className="flex-1 min-w-0">
        <p className="text-xs text-emerald-700 mb-1 font-medium">Cash received</p>
        <div className="relative">
          <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-xs text-gray-500">{CURRENCY}</span>
          <input type="number" min={total} step="0.50" placeholder={total.toFixed(2)} value={value}
            onChange={e => onChange(e.target.value)}
            className="w-full pl-9 pr-2 py-2 text-sm border border-emerald-200 rounded-lg bg-white focus:outline-none focus:border-emerald-400" />
        </div>
      </div>
      {change > 0 && (
        <div className="text-right shrink-0">
          <p className="text-xs text-emerald-600 font-medium">Change</p>
          <p className="text-lg font-bold text-emerald-700 whitespace-nowrap">{fmt(change)}</p>
        </div>
      )}
    </div>
  );
}

// ── Item status badge colours ─────────────────────────────────────────────────
const itemStatusColors: Record<string, string> = {
  pending:   'bg-gray-100 text-gray-600',
  preparing: 'bg-amber-100 text-amber-700',
  ready:     'bg-emerald-100 text-emerald-700',
  served:    'bg-blue-100 text-blue-700',
};

// ── Main Component ────────────────────────────────────────────────────────────
interface PaymentModalProps {
  isOpen: boolean;
  onClose: () => void;
  order: any;
  onPaid: (orderId: string, billNo: string, method: string) => void;
  currentUser: any;
}

export function PaymentModal({ isOpen, onClose, order, onPaid, currentUser }: PaymentModalProps) {
  // No method is chosen for the cashier, so a payment can't be completed by mistake.
  const [paymentMode, setPaymentMode] = useState<PaymentMode | null>(null);
  const [splits, setSplits] = useState<SplitEntry[]>([
    { method: 'cash', amount: '' }
  ]);
  const [processing, setProcessing] = useState(false);
  const [showPrint, setShowPrint] = useState(false);
  const [lastBillNo, setLastBillNo] = useState('');
  const [lastSummary, setLastSummary] = useState('');
  // Final money breakdown snapshot for the receipt (order prop isn't re-fetched).
  const [lastTotals, setLastTotals] = useState<{ subtotal: number; discount: number; tax: number; total: number } | null>(null);
  // Own copy of the paid order: the parent drops it from the open-orders list while the print prompt is still showing.
  const [receiptOrder, setReceiptOrder] = useState<any>(null);
  const [lanPrinted, setLanPrinted] = useState(false);
  const [lastReceiptLines, setLastReceiptLines] = useState<ReceiptLine[] | null>(null);
  
  const [linkedCustomer, setLinkedCustomer] = useState<Customer | null>(null);
  const [loyaltyDiscount, setLoyaltyDiscount] = useState(0);
  const [loyaltyPointsToRedeem, setLoyaltyPointsToRedeem] = useState(0);
  const [amountReceived, setAmountReceived] = useState('');
  // "On account": the customer pays later (Customer Debts).
  const [debtAccounts, setDebtAccounts] = useState<DebtAccount[] | null>(null);
  const [debtAccountId, setDebtAccountId] = useState<string | null>(null);
  const [debtSearch, setDebtSearch] = useState('');
  const [newDebtName, setNewDebtName] = useState('');
  const [newDebtPhone, setNewDebtPhone] = useState('');
  // Tenant-admin-configured tax + quick-discount presets for this branch.
  const { settings: branchSettings, businessName, hasFeature } = useBranch();
  // The applied preset itself, not its RM amount, so a % keeps following the live bill.
  const [appliedPreset, setAppliedPreset] = useState<DiscountPreset | null>(null);
  const appliedPresetId = appliedPreset?.id ?? null;
  // The subtotal the cashier last saw; another device changing the items shows a notice.
  const [seenSubtotal, setSeenSubtotal] = useState<number | null>(null);
  // A whole-bill payment whose reply was lost (network): a retry's "already paid" may be our own payment.
  const lostReply = useRef<string | null>(null);

  // ── Split-by-item payment state ("everyone pays for what they ate") ──────
  const [splitSelected, setSplitSelected] = useState<Set<string>>(new Set());
  // Units chosen per selected line (missing = the whole line); fewer than all splits the line at Pay.
  const [splitQty, setSplitQty] = useState<Record<string, number>>({});
  // Lines split here, shown until the live bill (realtime) carries them.
  const [splitLines, setSplitLines] = useState<SplitLine[]>([]);
  const { orders: liveOrders, setOrders } = useOrders();
  const [splitMethod, setSplitMethod] = useState<SimpleMethod | null>(null);
  const [splitAmountReceived, setSplitAmountReceived] = useState('');
  const [paidItemIds, setPaidItemIds] = useState<Set<string>>(new Set());
  const [splitProcessing, setSplitProcessing] = useState(false);
  // This guest's own discount (% or RM); back to none after each payment.
  const [discOpen, setDiscOpen] = useState(false);
  const [discKind, setDiscKind] = useState<'pct' | 'rm'>('pct');
  const [discText, setDiscText] = useState('');
  // The receipt prompt for the guest who just paid; closing it goes back to the split screen.
  const [guestReceipt, setGuestReceipt] = useState<GuestReceipt | null>(null);
  // The static payment QR picture failed to load (none uploaded): checked again on each open.
  const [staticQrMissing, setStaticQrMissing] = useState(false);
  const methodsRef = useRef<HTMLDivElement>(null);
  const splitMethodsRef = useRef<HTMLDivElement>(null);

  const loyaltySettings = branchSettings.loyalty;
  const methods = offeredMethods(BILL_METHODS, hasFeature);

  // Reset the modal to a clean state whenever a new order is opened, so values
  // from a previous bill (cash received, split, loyalty, print prompt) never leak.
  useEffect(() => {
    if (!isOpen) return;
    setPaymentMode(null);
    setSplits([{ method: 'cash', amount: '' }]);
    setAmountReceived('');
    setShowPrint(false);
    setLanPrinted(false);
    setLastReceiptLines(null);
    setGuestReceipt(null);
    setStaticQrMissing(false);
    setLinkedCustomer(null);
    setLoyaltyDiscount(0);
    setLoyaltyPointsToRedeem(0);
    setSplitSelected(new Set());
    setSplitQty({});
    setSplitLines([]);
    setSplitMethod(null);
    setSplitAmountReceived('');
    setPaidItemIds(new Set());
    setDiscOpen(false);
    setDiscKind('pct');
    setDiscText('');
    setAppliedPreset(null);
    setSeenSubtotal(null);
    setDebtAccountId(null);
    setDebtSearch('');
    setDebtAccounts(null);
  }, [order?.id, isOpen]);

  // Card or Bank switched off while this window is open: whatever was on it has to be chosen again.
  useEffect(() => {
    const isOff = (m: PaymentMode | null) => BILL_METHODS.some(x => x === m) && !methods.some(x => x === m);
    const inUse = paymentMode === 'split-items' ? [splitMethod] : paymentMode === 'mix' ? splits.map(s => s.method) : [paymentMode];
    const lost = inUse.find(isOff);
    if (lost && isOpen && !showPrint && !processing && !splitProcessing) {
      toast.warning(`${METHOD_LABELS[lost as MixMethod]} payments were turned off. Choose another method.`);
    }
    setPaymentMode(m => isOff(m) ? null : m);
    setSplitMethod(m => isOff(m) ? null : m);
    setSplits(rows => rows.some(r => isOff(r.method)) ? offeredRows(rows, methods) : rows);
  }, [methods.join()]);

  // A Mix row only counts once it has an amount: a 0 row is dropped before paying (the server would give no discount).
  const usesAccount = paymentMode === 'account' || (paymentMode === 'mix' && splits.some(s => s.method === 'account' && Number(s.amount) > 0));
  const loadDebtAccounts = () => DebtController.list(currentUser.branchId).then(res => {
    if (res.success) setDebtAccounts(res.data.filter(a => a.isActive));
    else toast.error(friendlyError(res.error, 'Could not load customer accounts'));
  });
  useEffect(() => { if (isOpen && usesAccount && debtAccounts === null) loadDebtAccounts(); }, [isOpen, usesAccount]);

  const createDebtAccount = async () => {
    if (!newDebtName.trim()) { toast.error('Enter the customer name'); return; }
    const res = await DebtController.save(currentUser.branchId, { name: newDebtName, phone: newDebtPhone, terms: 'flexible' });
    if (!res.success) { toast.error(friendlyError(res.error, 'Could not create the account')); return; }
    setNewDebtName(''); setNewDebtPhone('');
    await loadDebtAccounts();
    setDebtAccountId(res.data.id);
  };

  // Items still owed on this bill — already-paid (via a prior split) or
  // voided items drop out as soon as they're settled.
  // The bill's items as they are now: the live copy (other tablets, splits) over the snapshot the modal opened with.
  const liveOrder = liveOrders.find(o => o.id === order?.id);
  const billItems = useMemo(
    () => withSplitLines(((liveOrder?.items?.length ? liveOrder.items : order?.items) ?? []) as any[], splitLines),
    [liveOrder, order, splitLines]);
  const unpaidItems = useMemo(
    () => billItems.filter(i => !paidItemIds.has(i.id) && !i.paid && i.status !== 'cancelled'),
    [billItems, paidItemIds]
  );
  const splitSelectedTotal = useMemo(
    () => unpaidItems.filter(i => splitSelected.has(i.id))
      .reduce((s, i) => s + Number(i.price ?? 0) * splitLineQty(i.quantity ?? 1, splitQty[i.id]), 0),
    [unpaidItems, splitSelected, splitQty]
  );
  // Once any item is paid (in this window or before), whole-order payment modes
  // are no longer safe — they'd re-charge items another guest already paid for.
  const lockedToSplit = paidItemIds.size > 0 || billItems.some(i => i.paid && i.status !== 'cancelled');
  const guestDisc: GuestDiscount = Number(discText) > 0 ? { kind: discKind, value: Number(discText) } : null;
  // What the selected guest actually pays — same as pay_order_items: their own discount off first, then exclusive branch tax.
  const { discount: splitSelectedDisc, tax: splitSelectedTax, due: splitSelectedDue } = useMemo(
    () => splitDue(splitSelectedTotal, guestDisc, branchSettings.taxEnabled, branchSettings.taxRate, branchSettings.taxInclusive),
    [splitSelectedTotal, discKind, discText, branchSettings]
  );
  // What is still owed on the bill before any guest's discount (each guest's share is rounded separately).
  const { tax: splitLeftTax, due: splitLeftDue } = useMemo(
    () => splitDue(unpaidItems.reduce((s, i) => s + Number(i.price ?? 0) * Number(i.quantity ?? 1), 0), null,
      branchSettings.taxEnabled, branchSettings.taxRate, branchSettings.taxInclusive),
    [unpaidItems, branchSettings]
  );

  // Totals, receipt and customer monitor follow the live bill too: pay_order charges what the server has now.
  const billOrder = liveOrder?.items?.length ? liveOrder : order;
  const baseTotals = useMemo(() => calcOrderTotals(billOrder), [billOrder]);
  const presetDiscount = appliedPreset ? presetDiscountAmount(baseTotals.subtotal, appliedPreset) : 0;
  useEffect(() => {
    if (isOpen && seenSubtotal === null && baseTotals.subtotal > 0) setSeenSubtotal(round2(baseTotals.subtotal));
  }, [isOpen, seenSubtotal, baseTotals.subtotal]);
  const billChanged = seenSubtotal !== null && round2(baseTotals.subtotal) !== seenSubtotal;
  // A staff/student account's % replaces every other discount — as pay_order does (migration 0071).
  const debtAccount = usesAccount ? debtAccounts?.find(a => a.id === debtAccountId) : undefined;
  const accountPct = debtAccount ? DEBT_KIND_PCT[debtAccount.kind] : 0;
  const accountDiscountLabel = debtAccount && accountPct > 0 ? `${DEBT_KIND_LABEL[debtAccount.kind]} discount ${accountPct}%` : '';
  const totals = useMemo(() => {
    const discount = accountPct > 0
      ? Math.round(Math.round(baseTotals.subtotal * 100) * accountPct / 100) / 100   // whole cents, as Postgres round()
      : round2(baseTotals.discount + loyaltyDiscount + presetDiscount);
    const net = Math.max(0, baseTotals.subtotal - discount);
    const tax = computeTax(net, branchSettings.taxEnabled, branchSettings.taxRate, branchSettings.taxInclusive);
    // Inclusive tax is already inside the net amount; exclusive tax adds on top.
    const total = branchSettings.taxInclusive ? net : net + tax;
    return { subtotal: baseTotals.subtotal, discount, tax, total };
  }, [baseTotals, loyaltyDiscount, presetDiscount, branchSettings, accountPct]);

  // Apply / clear a one-tap discount preset (Student 10%, etc.).
  const applyPreset = (preset: DiscountPreset) => {
    setAppliedPreset(appliedPresetId === preset.id ? null : preset);
  };

  // A bill for the customer to check before paying (current items, discount and total).
  const printBill = () => {
    if (!order || !currentUser) return;
    const billNo = order.billNumber ?? '';
    const printers = reachablePrinters(currentUser.branchId)
      .filter(p => (p.stations || []).includes('cashier'));
    const lines = buildReceiptLines({ businessName, billNo, order: billOrder, cashier: currentUser.name, totals, format: branchSettings.receiptFormat });
    if (!printers.length) {
      // In the app window.open would push Chrome over SmartPos.
      if (isNativeApp()) toast.error(NO_RECEIPT_PRINTER);
      else printReceipt(lines, billNo);
      return;
    }
    for (const printer of printers) {
      void PrintService.sendToPrinter({ printerIp: printer.ipAddress!, printerPort: printer.port || 9100, bytes: PrintService.render(lines, printer.paperWidth, { margin: true }) })
        .then(res => res.success ? toast.success('Bill printed') : toast.error(`Receipt printer ${printer.name || printer.ipAddress}: ${res.error}`));
    }
  };

  // A one-off discount typed by the cashier (RM amount or %), applied like a preset.
  const [customValue, setCustomValue] = useState('');
  const [customType, setCustomType] = useState<'fixed' | 'percentage'>('fixed');
  const applyCustom = () => {
    const value = Math.min(Number(customValue) || 0, customType === 'percentage' ? 100 : Infinity);
    if (!(value > 0)) { toast.error('Enter a discount above 0'); return; }
    setAppliedPreset({ id: 'custom', label: 'Discount', type: customType, value });
  };
  
  useEffect(() => {
    if (lockedToSplit && paymentMode !== 'split-items') setPaymentMode('split-items');
  }, [lockedToSplit, paymentMode]);

  // Preset discounts are whole-order only. Clear any applied preset when the
  // cashier switches to split-by-item so the (ignored-by-the-RPC) discount
  // can't silently show in the summary while not affecting what guests pay.
  useEffect(() => {
    if (paymentMode === 'split-items' && (appliedPreset || loyaltyPointsToRedeem > 0)) {
      setAppliedPreset(null);
      // Points can't be redeemed in split mode either (they'd be taken with no discount).
      setLoyaltyDiscount(0);
      setLoyaltyPointsToRedeem(0);
    }
  }, [paymentMode, appliedPreset, loyaltyPointsToRedeem]);

  const splitTotal = splits.reduce((s, e) => s + (parseFloat(e.amount) || 0), 0);
  
  const handleRedemptionChange = (discount: number, points: number) => {
    setLoyaltyDiscount(discount);
    setLoyaltyPointsToRedeem(points);
  };

  // Dynamic Payment QR off: the branch's static payment QR picture (the same one pickup customers pay to).
  const staticQrUrl = order && paymentMode === 'qr' && !hasFeature('dynamicQr') ? merchantQrUrl(currentUser.branchId) : null;
  // Pilot: a guest who splits by item and pays by QR sees that picture too, on the customer's screen only, once
  // their items are picked (before that the screen shows all that is left to pay).
  const splitQrUrl = order && paymentMode === 'split-items' && splitMethod === 'qr' && unpaidItems.some(i => splitSelected.has(i.id))
    && hasFeature('pilot') && !hasFeature('dynamicQr') ? merchantQrUrl(currentUser.branchId) : null;
  // Drawn locally — the order id and total used to be sent to a third-party QR service.
  const payQrText = order && paymentMode === 'qr' && !staticQrUrl ? `SMARTPOS-PAY-${order.id}-${totals.total}` : null;

  // ── Customer Monitor Sync ──────────────────────────────────────────────────
  useEffect(() => {
    if (!order || !isOpen) return;
    const channel = supabase.channel(DeviceService.customerMonitorChannel(currentUser.branchId));
    channel.subscribe(async (status) => {
      if (status === 'SUBSCRIBED') {
        await channel.send({
          type: 'broadcast',
          event: 'update-bill',
          payload: {
            order: { ...billOrder, discount: totals.discount, tax: totals.tax, total: totals.total },
            paymentQR: payQrText,
            // A flag only: the monitor builds the picture URL from its own branch.
            paymentQRStatic: !!staticQrUrl && !staticQrMissing,
          }
        });
      }
    });
    return () => { supabase.removeChannel(channel); };
  }, [billOrder, isOpen, paymentMode, totals.total, totals.tax, totals.discount, staticQrUrl, staticQrMissing]);

  const [payQrImage, setPayQrImage] = useState<string | null>(null);
  useEffect(() => {
    if (!payQrText) { setPayQrImage(null); return; }
    QRCode.toDataURL(payQrText, { width: 150, margin: 1 }).then(setPayQrImage, () => setPayQrImage(null));
  }, [payQrText]);

  // The Android POS's customer-facing screen. Split by item: the chosen items, else all that is still unpaid.
  // Not while paying or on the print prompt: "Thank you" is showing there.
  const settling = processing || splitProcessing || showPrint || !!guestReceipt;
  useEffect(() => {
    if (!order || !isOpen || settling) return;
    const split = paymentMode === 'split-items';
    const picked = split ? unpaidItems.filter(i => splitSelected.has(i.id)) : [];
    const rows = picked.length ? picked : unpaidItems;
    showBill({
      items: rows.map(i => ({
        name: i.productName || i.product_name || 'Item', price: Number(i.price ?? 0),
        quantity: picked.length ? splitLineQty(i.quantity ?? 1, splitQty[i.id]) : Number(i.quantity ?? 1),
      })),
      ...(!split ? totals
        : picked.length ? { subtotal: splitSelectedTotal, discount: splitSelectedDisc, tax: splitSelectedTax, total: splitSelectedDue }
        : { subtotal: rows.reduce((s, i) => s + Number(i.price ?? 0) * Number(i.quantity ?? 1), 0), discount: 0, tax: splitLeftTax, total: splitLeftDue }),
      taxLabel: `${branchSettings.taxLabel}${branchSettings.taxInclusive ? ' (incl.)' : ''}`,
      qr: staticQrUrl ? (staticQrMissing ? null : staticQrUrl) : splitQrUrl ?? payQrImage,
    });
  }, [isOpen, settling, paymentMode, unpaidItems, splitSelected, splitQty, totals, splitSelectedDisc, splitSelectedDue, staticQrUrl, staticQrMissing, splitQrUrl, payQrImage]);
  useEffect(() => isOpen ? billClosed : undefined, [isOpen]);

  if (!isOpen) return null;

  // SECURITY: Check if this device is authorized to handle payments
  const isAuthorized = DeviceService.isAuthorized('payment');

  const splitRemain = Math.max(0, totals.total - splitTotal);
  const splitExact  = Math.abs(totals.total - splitTotal) < 0.005;

  const updateSplit = (idx: number, field: keyof SplitEntry, value: string) =>
    setSplits(prev => prev.map((e, i) => i === idx ? { ...e, [field]: value } : e));

  const addSplitRow = () => {
    if (splits.length >= 3) return;
    const next = nextMixMethod(splits.map(s => s.method), methods);
    if (next) setSplits(prev => [...prev, { method: next, amount: '' }]);
  };

  const methodBtn = (mode: PaymentMode, active: string) =>
    `min-w-0 min-h-11 flex flex-wrap items-center justify-center gap-1.5 px-1 py-2.5 rounded-xl border-2 text-xs font-semibold transition-colors
    ${paymentMode === mode ? `${active} shadow-sm` : 'border-gray-200 hover:border-gray-300 text-gray-700'}`;

  // Shared tail for any payment path that just completed the WHOLE order:
  // notify the customer-facing monitor, hand back to the parent, and prompt to
  // print. `server` is pay_order's result (whole-bill path): the server already
  // did loyalty and its totals are the real ones. Without it (the last split of
  // a split bill) we only earn points — redemption is not offered in split mode.
  const finalizeCompletedOrder = async (
    billNo: string, summary: string,
    server?: { subtotal: number; discount: number; tax: number; total: number; pointsEarned: number },
    // Last split guest: their receipt, shown with the full bill, and the bill's totals as the server stored them.
    split?: { guest: GuestReceipt; totals: { subtotal: number; discount: number; tax: number; total: number } | null },
  ) => {
    if (server) {
      if (server.pointsEarned > 0 && linkedCustomer) {
        toast.success(`+${server.pointsEarned} ${loyaltySettings.pointsLabel} earned for ${linkedCustomer.name}`);
      }
    } else if (linkedCustomer && loyaltySettings.enabled) {
      // A split bill earns on what its guests actually paid (the server's total); unread → no points rather than wrong ones.
      const spent = split ? split.totals?.total ?? 0 : totals.total;
      const pointsEarned = Math.floor(spent * loyaltySettings.pointsPerDollar);
      if (pointsEarned > 0) {
        await LoyaltyController.earnPoints({
          customerId: linkedCustomer.id,
          orderId: order.id,
          points: pointsEarned,
          amountSpent: spent,
          branchId: currentUser.branchId,
        });
        toast.success(`+${pointsEarned} ${loyaltySettings.pointsLabel} earned for ${linkedCustomer.name}`);
      }
    }

    setLastBillNo(billNo);
    setLastSummary(summary);
    setLastTotals(server
      ? { subtotal: server.subtotal, discount: server.discount, tax: server.tax, total: server.total }
      : split?.totals ?? { subtotal: totals.subtotal, discount: totals.discount, tax: totals.tax, total: totals.total });
    if (split) setGuestReceipt(split.guest);   // same render as setShowPrint below: no guest-only prompt in between
    setReceiptOrder(billOrder);

    // Notify customer monitor of success (one-shot). Remove the channel after
    // sending so a completed payment doesn't leak a realtime subscription
    // every time — hundreds would otherwise accumulate over a shift.
    const successCh = supabase.channel(DeviceService.customerMonitorChannel(currentUser.branchId));
    successCh.subscribe(async (status) => {
      if (status === 'SUBSCRIBED') {
        await successCh.send({ type: 'broadcast', event: 'payment-success', payload: {} });
        void supabase.removeChannel(successCh);
      }
    });

    onPaid(order.id, billNo, summary);
    setShowPrint(true);
  };

  const handlePayment = async () => {
    if (!order || !paymentMode) return;
    if (order.status === 'completed') { toast.error('This bill has already been paid'); return; }
    // Defence-in-depth: once part of the bill is paid by item, the whole-order
    // path must not run (it would re-charge already-settled items).
    if (lockedToSplit) { toast.error('This bill is partially paid — continue by item'); return; }
    if (paymentMode === 'mix' && !splitExact) { toast.error(`Split must total exactly ${fmt(totals.total)}`); return; }
    if (usesAccount && !debtAccountId) { toast.error('Choose the customer account'); return; }
    if (billChanged) { toast.error(`The bill changed: new total ${fmt(totals.total)}. Check it, then tap OK.`); return; }

    // Validate cash received. A blank field means the customer paid the exact
    // amount (no change), so only block when a value is entered that is too low.
    if (paymentMode === 'cash' && amountReceived.trim() !== '') {
      const received = parseFloat(amountReceived);
      if (isNaN(received) || received < totals.total) {
        toast.error(`Insufficient amount. Total is ${fmt(totals.total)}`);
        return;
      }
    }

    // pay_order's result (or the paid bill as stored) -> receipt, onPaid, print prompt.
    const finishPaid = async (r: any) => {
      const billNo = String(r.bill_number);
      const summary = String(r.payment_summary);
      const paid = {
        subtotal: Number(r.subtotal), discount: Number(r.discount), tax: Number(r.tax),
        total: Number(r.total), pointsEarned: Number(r.points_earned ?? 0),
      };

      // Before the print prompt: jobs to one printer run in order, so the drawer does not wait for a receipt staff then print.
      if (hasFeature('pilot') && paidInCash(summary, paid.total)) void openCashDrawer(currentUser.branchId);

      // ── Dispatch LAN Receipt Printing ──
      try {
        const printers: any[] = cachedPrinters(currentUser.branchId);
        if (printers.length) {
          const cashierPrinters = reachablePrinters(currentUser.branchId).filter(p => (p.stations || []).includes('cashier'));

          const receipt = buildReceiptLines({
            businessName, billNo, order: billOrder, cashier: currentUser?.name || '', totals: paid, format: branchSettings.receiptFormat,
            payment: [
              { text: 'PAYMENT', value: summary },
              ...(paymentMode === 'cash' && amountReceived.trim() !== '' ? [
                { text: 'RECEIVED', value: fmt(parseFloat(amountReceived)) },
                { text: 'CHANGE', value: fmt(Math.max(0, parseFloat(amountReceived) - paid.total)) },
              ] : []),
            ],
          });
          setLastReceiptLines(receipt);

          // Pilot: on paper only when staff press Print bill or Print Receipt.
          if (!hasFeature('pilot')) for (const printer of cashierPrinters) {
            // Not awaited: a switched-off printer must not hold up the till.
            void PrintService.sendToPrinter({
              printerIp: printer.ipAddress!,
              printerPort: printer.port || 9100,
              bytes: PrintService.render(receipt, printer.paperWidth, { margin: true }),
            }).then(res => {
              if (res.success) setLanPrinted(true);
              else toast.error(`Receipt printer ${printer.name || printer.ipAddress}: ${res.error}`);
            });
          }
        }
      } catch (printErr) {
        console.warn('[ReceiptPrint] LAN Printing failed', printErr);
      }

      toast.success(`Payment of ${fmt(paid.total)} processed via ${summary}`);
      showPaid(paymentMode === 'cash' ? (parseFloat(amountReceived) || 0) - paid.total : 0);
      await finalizeCompletedOrder(billNo, summary, paid);
    };

    setProcessing(true);
    let r: any = null;   // pay_order's result; finishPaid runs outside the try so its own errors never look like a lost reply
    try {
      // One locked server transaction (migration 0033): refuses a bill that was
      // already paid, computes the totals itself, redeems/earns loyalty, writes
      // the payment rows and frees the table.
      const payments = paymentMode === 'mix'
        ? splits.filter(sp => parseFloat(sp.amount) > 0).map(sp => ({
            method: sp.method, amount: parseFloat(sp.amount),
            ...(sp.method === 'account' ? { account_id: debtAccountId } : {}),
          }))
        : [{ method: paymentMode, ...(paymentMode === 'account' ? { account_id: debtAccountId } : {}) }];
      const useLoyalty = !!linkedCustomer && loyaltySettings.enabled;
      const { data, error: payErr } = await supabase.rpc('pay_order', {
        p_order_id: order.id,
        p_branch_id: currentUser.branchId,
        p_payments: payments,
        p_discount: round2(baseTotals.discount + presetDiscount),   // whole cents, the same the screen used
        p_cashier_id: currentUser.id,
        p_cashier_name: currentUser.name,
        p_customer_id: useLoyalty ? linkedCustomer!.id : null,
        p_redeem_points: useLoyalty && accountPct === 0 ? loyaltyPointsToRedeem : 0,   // the server skips points on an account discount
        p_expected_total: round2(totals.total),   // 0079: refused if the bill changed since this screen showed it
      });
      if (payErr) throw payErr;
      r = data;
    } catch (err: any) {
      let handled = false;
      // No reply (e.g. the connection dropped) may still mean pay_order committed.
      // A retry after a lost reply gets "already paid" for its own payment, so check again then too.
      if (!err?.code || lostReply.current === order.id) {
        const { data: o } = await supabase.from('orders')
          .select('status, bill_number, payment_method, subtotal, discount, tax, total, order_payments(cashier_id, created_at)')
          .eq('id', order.id).maybeSingle();
        if (o?.status === 'completed') {
          handled = true;
          lostReply.current = null;
          // Ours only if this cashier took a payment on it in the last few minutes.
          const ours = (o.order_payments ?? []).some((p: any) =>
            p.cashier_id === currentUser.id && Date.now() - new Date(p.created_at).getTime() < 10 * 60_000);
          if (ours) r = { ...o, payment_summary: o.payment_method };
          else { toast.error('This bill was already paid on another device'); onClose(); }
        } else if (!err?.code) lostReply.current = order.id;
      }
      if (!handled) {
        toast.error(friendlyError(err, 'Payment failed. Please try again.').replace(/^bill_changed:\s*/, ''));
        void refreshBill();   // e.g. the bill changed on another device: show its new total
      }
    }
    if (!r) { setProcessing(false); return; }
    lostReply.current = null;
    // The bill is paid by now: a failure here must not offer to pay again.
    try { await finishPaid(r); } catch (e) { console.error('[Payment] paid, but finishing the screen failed', e); } finally { setProcessing(false); }
  };

  // The bill as the server has it now, so the next guest sees what is really left (another tablet may have paid).
  const refreshBill = async () => {
    const { data } = await supabase.from('orders').select('*, order_items(*)').eq('id', order.id).maybeSingle();
    if (!data) return;
    const fresh = mapOrder(data);
    setOrders(prev => prev.some(o => o.id === fresh.id) ? prev.map(o => o.id === fresh.id ? fresh : o) : [...prev, fresh]);
  };

  // ── Split-by-item payment: settle a subset of the bill's items ───────────
  const handleSplitPay = async () => {
    if (splitSelected.size === 0) { toast.error('Select at least one item to pay for'); return; }
    if (!splitMethod) { toast.error('Choose a payment method'); return; }
    if (guestDisc?.kind === 'pct' && guestDisc.value > 100) { toast.error('The discount must be 100% or less'); return; }
    if (guestDisc?.kind === 'rm' && round2(guestDisc.value) > round2(splitSelectedTotal)) {
      toast.error(`The discount can't be more than this guest's items (${fmt(splitSelectedTotal)})`);
      return;
    }
    if (splitMethod === 'cash' && splitAmountReceived.trim() !== '') {
      const received = parseFloat(splitAmountReceived);
      if (isNaN(received) || received < splitSelectedDue) {
        toast.error(`Insufficient amount. Due is ${fmt(splitSelectedDue)}`);
        return;
      }
    }

    setSplitProcessing(true);
    let didSplit = false;
    try {
      // Part of a line ("1 of 4"): cut those units off into their own line (0067), then pay that line.
      const payIds: string[] = [];
      const paidRows: any[] = [];   // what this guest paid, for their receipt
      for (const item of unpaidItems.filter(i => splitSelected.has(i.id))) {
        const n = splitLineQty(item.quantity ?? 1);
        const qty = splitLineQty(n, splitQty[item.id]);
        if (qty >= n) { payIds.push(item.id); paidRows.push(item); continue; }
        const { data: newId, error: splitErr } = await supabase.rpc('split_order_item', {
          p_branch_id: currentUser.branchId, p_order_id: order.id, p_item_id: item.id, p_qty: qty,
        });
        if (splitErr) throw splitErr;
        didSplit = true;
        const price = Number(item.price ?? 0);
        const row = { ...item, id: newId as string, quantity: qty, subtotal: round2(price * qty), paid: false };
        setSplitLines(prev => [...prev, { fromId: item.id, fromQty: n, row }]);
        payIds.push(newId as string);
        paidRows.push(row);
      }
      if (payIds.length === 0) { toast.error('Select at least one item to pay for'); return; }

      const { data, error } = await supabase.rpc('pay_order_items', {
        p_order_id: order.id,
        p_item_ids: payIds,
        p_method: splitMethod,
        p_amount_received: splitMethod === 'cash' && splitAmountReceived.trim() !== '' ? parseFloat(splitAmountReceived) : null,
        p_cashier_id: currentUser.id,
        p_cashier_name: currentUser.name,
        p_branch_id: currentUser.branchId,
        // This guest's own discount only (0073): a % or an RM amount, never both.
        p_discount_pct: guestDisc?.kind === 'pct' ? round2(guestDisc.value) : null,
        p_discount_amount: guestDisc?.kind === 'rm' ? round2(guestDisc.value) : null,
      });
      if (error) throw error;
      const row = Array.isArray(data) ? data[0] : data;
      const received = splitMethod === 'cash' && splitAmountReceived.trim() !== '' ? parseFloat(splitAmountReceived) : null;
      if (hasFeature('pilot') && splitMethod === 'cash' && Number(row.amount) > 0) void openCashDrawer(currentUser.branchId);

      setPaidItemIds(prev => new Set([...prev, ...payIds]));
      toast.success(`Paid ${fmt(Number(row.amount))} via ${splitMethod.toUpperCase()}`);
      showPaid((received ?? 0) - Number(row.amount));
      setSplitSelected(new Set());
      setSplitQty({});
      setSplitAmountReceived('');
      setSplitMethod(null);   // the next guest's method is chosen too
      setDiscOpen(false); setDiscKind('pct'); setDiscText('');   // the next guest starts with no discount

      // Part N = this bill's payment count (also right after a reopen or another till); unknown → no number.
      // The bill's final totals (0058 writes them on the completing payment) feed the full-bill receipt.
      const [{ count }, done] = await Promise.all([
        supabase.from('order_payments').select('id', { count: 'exact', head: true }).eq('order_id', order.id),
        row.order_completed
          ? supabase.from('orders').select('subtotal, discount, tax, total').eq('id', order.id).maybeSingle()
          : Promise.resolve({ data: null }),
        row.order_completed ? undefined : refreshBill(),
      ]);
      const guest = splitGuestReceipt({
        businessName, billNo: row.order_completed ? String(row.bill_number ?? '') : '', order, cashier: currentUser.name,
        rows: paidRows, part: count || null, disc: guestDisc, discount: Number(row.discount ?? 0), amount: Number(row.amount),
        tax: branchSettings, method: splitMethod, received, format: branchSettings.receiptFormat,
      });

      if (row.order_completed) {
        await finalizeCompletedOrder(row.bill_number, 'Split Payment', undefined, { guest, totals: completedOrderTotals(done.data) });
      } else {
        setGuestReceipt(guest);
      }
    } catch (err: any) {
      toast.error(friendlyError(err, 'Payment failed. Please try again.'));
      // A line was split but not paid: the bill is right and shows both lines; pick again from them.
      if (didSplit) { setSplitSelected(new Set()); setSplitQty({}); }
      void refreshBill();   // e.g. another tablet paid one of these items first
    } finally {
      setSplitProcessing(false);
    }
  };

  // "Print again": in the app, re-send the paid receipt to the receipt printer instead of opening a browser page.
  // `guest`: one split guest's receipt instead of the whole bill.
  // Resolves true once at least one printer took it (or the browser print page opened).
  const reprintReceipt = async (guest?: GuestReceipt): Promise<boolean> => {
    // A split-by-item payment builds no receipt at payment: build it from the paid bill.
    const lines = guest?.lines ?? lastReceiptLines ?? buildReceiptLines({
      businessName, billNo: lastBillNo, order: receiptOrder ?? order, cashier: currentUser.name,
      totals: lastTotals ?? totals, payment: [{ text: 'PAYMENT', value: lastSummary }], format: branchSettings.receiptFormat,
    });
    if (!isNativeApp()) return printReceipt(lines, guest?.billNo ?? lastBillNo);
    return sendToReceiptPrinters(currentUser.branchId, lines);
  };

  // ── Print prompt ─────────────────────────────────────────────────────────
  // A split guest who did not finish the bill: printing or skipping goes back to the split screen.
  const guestOnly = !!guestReceipt && !showPrint;
  const closePrompt = guestOnly ? () => setGuestReceipt(null) : onClose;
  if (showPrint || guestReceipt) {
    return (
      <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50 p-2 sm:p-4">
        <div className="bg-white rounded-2xl w-full max-w-md max-h-[calc(100dvh-1rem)] sm:max-h-[90dvh] overflow-y-auto overscroll-contain shadow-2xl">
          <div className="flex items-center justify-between gap-2 px-4 sm:px-6 py-4 border-b">
            <div className="min-w-0">
              <h2 className="font-bold text-lg">{guestOnly ? 'Guest Paid' : 'Payment Completed'}</h2>
              <p className="text-xs text-gray-500 mt-0.5 break-all">{guestOnly ? guestReceipt!.summary : `Bill #${lastBillNo}`}</p>
            </div>
            <button onClick={closePrompt} aria-label="Close" className="p-3 -mr-1 shrink-0 rounded-xl hover:bg-gray-100"><X className="size-5" /></button>
          </div>
          <div className="px-4 sm:px-6 py-6 sm:py-8 text-center space-y-4">
            <div className="mx-auto w-16 h-16 bg-emerald-100 rounded-full flex items-center justify-center">
              <CheckCircle className="size-8 text-emerald-600" />
            </div>
            <div>
              <p className="text-lg font-semibold text-gray-900">{guestOnly ? `${fmt(guestReceipt!.totals.total)} paid` : 'Payment Successful!'}</p>
              <p className="text-sm text-gray-500 mt-1">{guestOnly ? 'Print a receipt for this guest?' : lanPrinted ? 'Receipt sent to the printer.' : 'Would you like to print a receipt?'}</p>
            </div>
          </div>
          <div className="px-4 sm:px-6 py-4 border-t space-y-3">
            {guestReceipt && (
              // Back to the split screen only once it printed (else retry or Skip); the last guest stays here for the full bill.
              <button onClick={async () => { if (await reprintReceipt(guestReceipt) && guestOnly) setGuestReceipt(null); }}
                className="w-full py-3 bg-emerald-700 text-white rounded-xl font-semibold hover:bg-emerald-800 transition-colors flex items-center justify-center gap-2">
                <Printer className="size-5" />
                {guestOnly ? 'Print Receipt' : "Print this guest's receipt"}
              </button>
            )}
            {showPrint && (
              <button onClick={() => { void reprintReceipt(); onClose(); }}
                className={`w-full py-3 rounded-xl font-semibold transition-colors flex items-center justify-center gap-2 ${guestReceipt ? 'border-2 border-emerald-600 text-emerald-700 hover:bg-emerald-50' : 'bg-emerald-700 text-white hover:bg-emerald-800'}`}>
                <svg xmlns="http://www.w3.org/2000/svg" className="size-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><polyline points="6 9 6 2 18 2 18 9"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="6" y="14" width="12" height="8"/></svg>
                {guestReceipt ? 'Print full bill' : lanPrinted ? 'Print again' : 'Print Receipt'}
              </button>
            )}
            <button onClick={closePrompt} className="w-full py-3 bg-gray-100 text-gray-700 rounded-xl font-semibold hover:bg-gray-200 transition-colors">{lanPrinted || (guestReceipt && !guestOnly) ? 'Done' : 'Skip Printing'}</button>
          </div>
        </div>
      </div>
    );
  }

  const canTakePayment = permissionsFor(currentUser)?.canProcessPayments && order.status !== 'completed';
  const needsMethod = !processing && !splitProcessing && (paymentMode === 'split-items' ? splitSelected.size > 0 && !splitMethod : !paymentMode);
  // The method buttons are often below the fold.
  const showMethods = () => (paymentMode === 'split-items' ? splitMethodsRef : methodsRef).current?.scrollIntoView({ behavior: 'smooth', block: 'center' });

  // ── Payment modal ─────────────────────────────────────────────────────────
  // Header and the Complete Payment button stay put; everything between scrolls,
  // so the button is always reachable on a phone (portrait or landscape).
  return (
    <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50 p-2 sm:p-4">
      <div className="bg-white rounded-2xl w-full max-w-lg max-h-[calc(100dvh-1rem)] sm:max-h-[90dvh] flex flex-col overflow-hidden shadow-2xl">
        {!isAuthorized ? (
          <div className="p-6 sm:p-12 text-center overflow-y-auto">
            <div className="size-16 bg-red-50 text-red-500 rounded-full flex items-center justify-center mx-auto mb-4">
              <ShieldAlert className="size-8" />
            </div>
            <h3 className="text-lg font-bold text-gray-900 mb-2">Unauthorized Device</h3>
            <p className="text-sm text-gray-500 mb-6">
              Payments can only be processed at the **Cashier Station**. This device is restricted to ordering only.
            </p>
            <button onClick={onClose} className="w-full py-3 bg-gray-100 text-gray-600 rounded-xl font-semibold">
              Close
            </button>
          </div>
        ) : (
          <>
            <div className="shrink-0 flex items-center justify-between gap-2 px-4 sm:px-6 py-3 sm:py-4 border-b">
              <div className="min-w-0">
                <h2 className="font-bold text-lg truncate">{getOrderType(order) === 'takeaway' ? 'Takeaway Order' : getOrderType(order) === 'pickup' ? 'Pickup Order' : `Table ${order.tableNumber}`}</h2>
                {order.mergedLabel && <p className="text-xs font-bold text-violet-700 break-words">{order.mergedLabel}</p>}
                <p className="text-xs text-gray-500 flex items-center gap-1 mt-0.5">
                  <Clock className="size-3" />
                  {order.billNumber ? `Bill #${order.billNumber} • ` : ''}
                  {formatTime(order.createdAt)}
                </p>
              </div>
              <button onClick={onClose} aria-label="Close" className="p-3 -mr-1 shrink-0 rounded-xl hover:bg-gray-100"><X className="size-5" /></button>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain">
            <div className="px-4 sm:px-6 py-4 space-y-2">
              {billItems.length === 0 ? (
                <p className="text-center text-gray-500 py-8">No items in this order</p>
              ) : billItems.map((item: any) => {
                const isPaid = item.status !== 'cancelled' && (item.paid || paidItemIds.has(item.id));
                return (
                <div key={item.id} className={`flex items-center justify-between gap-2 py-2.5 border-b border-gray-50 last:border-0 ${isPaid || item.status === 'cancelled' ? 'opacity-50' : ''}`}>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium truncate" dir="auto">{item.productName || item.product_name}{takeawaySuffix(item)}</p>
                    {Array.isArray(item.modifiers) && item.modifiers.length > 0 && (
                      <p className="text-xs text-gray-500 truncate" dir="auto">{choicesText(item.modifiers)}</p>
                    )}
                    <p className="text-xs text-gray-500 truncate">by {item.addedByName || item.added_by_name}</p>
                  </div>
                  <div className="flex items-center gap-2 sm:gap-3 flex-shrink-0">
                    {isPaid ? (
                      <span className="text-xs px-2 py-0.5 rounded-full font-medium bg-emerald-50 text-emerald-700">Paid</span>
                    ) : (
                      <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${itemStatusColors[item.status] ?? 'bg-gray-100 text-gray-600'}`}>{item.status}</span>
                    )}
                    <span className="text-xs text-gray-500 w-6 text-center">×{item.quantity}</span>
                    <span className={`text-sm font-semibold min-w-20 sm:min-w-24 text-right whitespace-nowrap ${item.status === 'cancelled' ? 'line-through' : ''}`}>{fmt((item.price ?? 0) * (item.quantity ?? 1))}</span>
                  </div>
                </div>
                );
              })}
            </div>

            <div className="px-4 sm:px-6 py-3 border-t bg-gray-50 space-y-1 [&>div]:gap-3 [&>div>span:last-child]:whitespace-nowrap">
              <div className="flex justify-between text-sm text-gray-500"><span>Subtotal</span><span>{fmt(totals.subtotal)}</span></div>
              {accountPct > 0 ? <div className="flex justify-between text-sm text-emerald-600"><span>{accountDiscountLabel}</span><span>−{fmt(totals.discount)}</span></div> : <>
              {baseTotals.discount > 0 && <div className="flex justify-between text-sm text-emerald-600"><span>Discount</span><span>−{fmt(baseTotals.discount)}</span></div>}
              {presetDiscount > 0 && <div className="flex justify-between text-sm text-emerald-600"><span className="min-w-0 break-words" dir="auto">{branchSettings.discountPresets.find(p => p.id === appliedPresetId)?.label ?? 'Discount'}</span><span>−{fmt(presetDiscount)}</span></div>}
              {loyaltyDiscount > 0 && <div className="flex justify-between text-sm text-amber-600"><span className="min-w-0 break-words">⭐ {loyaltySettings.pointsLabel} Redemption</span><span>−{fmt(loyaltyDiscount)}</span></div>}
              </>}
              {totals.tax > 0 && <div className="flex justify-between text-sm text-gray-500"><span className="min-w-0 break-words">{branchSettings.taxLabel}{branchSettings.taxInclusive ? ' (incl.)' : ` (${branchSettings.taxRate}%)`}</span><span>{fmt(totals.tax)}</span></div>}
              <div className="flex justify-between text-lg font-bold pt-2 border-t"><span>Total</span><span>{fmt(totals.total)}</span></div>
              {lockedToSplit && <div className="flex justify-between text-sm font-bold text-pink-700"><span>Left to pay</span><span>{fmt(splitLeftDue)}</span></div>}
              {billChanged && paymentMode !== 'split-items' && (
                <div role="alert" className="flex items-center justify-between rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm font-bold text-amber-800">
                  <span className="min-w-0">The bill changed: new total {fmt(totals.total)}</span>
                  <button type="button" onClick={() => setSeenSubtotal(round2(baseTotals.subtotal))}
                    className="shrink-0 min-h-10 px-4 rounded-lg bg-amber-600 text-white text-xs font-bold">OK</button>
                </div>
              )}
            </div>

            {canTakePayment && (
              <div className="px-4 sm:px-6 py-4 border-t space-y-3">
                <CustomerPanel
                  branchId={currentUser.branchId}
                  linkedCustomer={linkedCustomer}
                  loyaltyDiscount={loyaltyDiscount}
                  onCustomerChange={setLinkedCustomer}
                  onRedemptionChange={handleRedemptionChange}
                />

                {/* Quick discounts — one-tap presets the tenant admin configured
                    (e.g. Student 10%). Not available on split-by-item (per-guest). */}
                {branchSettings.discountPresets.length > 0 && paymentMode !== 'split-items' && (
                  <div>
                    <p className="text-sm font-semibold text-gray-700 mb-1.5">Quick Discount</p>
                    <div className="flex flex-wrap gap-2">
                      {branchSettings.discountPresets.map(preset => {
                        const active = appliedPresetId === preset.id;
                        return (
                          <button
                            key={preset.id}
                            onClick={() => applyPreset(preset)}
                            dir="auto"
                            className={`min-h-10 max-w-full break-words px-3 py-1.5 rounded-xl border-2 text-xs font-semibold transition-all ${
                              active ? 'border-emerald-500 bg-emerald-50 text-emerald-700' : 'border-gray-200 text-gray-700 hover:border-gray-300'
                            }`}
                          >
                            {preset.label} · {preset.type === 'percentage' ? `${preset.value}%` : fmt(preset.value)}
                            {active && ' ✓'}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {paymentMode !== 'split-items' && (
                  <div>
                    <p className="text-sm font-semibold text-gray-700 mb-1.5">Discount</p>
                    <div className="flex flex-wrap items-center gap-2">
                      <input value={customValue} onChange={e => setCustomValue(e.target.value)} inputMode="decimal" placeholder="0"
                        aria-label="Discount amount" disabled={appliedPresetId === 'custom'}
                        className="w-24 min-h-10 px-3 rounded-xl border-2 border-input text-sm focus:outline-none focus:border-emerald-500 disabled:bg-gray-50" />
                      <div className="flex rounded-xl border-2 border-gray-200 overflow-hidden" role="radiogroup" aria-label="Discount type">
                        {(['fixed', 'percentage'] as const).map(t => (
                          <button key={t} type="button" role="radio" aria-checked={customType === t} disabled={appliedPresetId === 'custom'}
                            onClick={() => setCustomType(t)}
                            className={`min-h-10 px-3 text-xs font-bold ${customType === t ? 'bg-gray-900 text-white' : 'text-gray-600'}`}>
                            {t === 'fixed' ? CURRENCY : '%'}
                          </button>
                        ))}
                      </div>
                      {appliedPresetId === 'custom' ? (
                        <button type="button" onClick={() => setAppliedPreset(null)}
                          className="min-h-10 px-3 rounded-xl border-2 border-red-200 text-xs font-bold text-red-600">Remove</button>
                      ) : (
                        <button type="button" onClick={applyCustom}
                          className="min-h-10 px-3 rounded-xl border-2 border-emerald-500 text-xs font-bold text-emerald-700">Apply</button>
                      )}
                    </div>
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-x-2">
                  <p className="text-sm font-semibold text-gray-700">Payment Method</p>
                  {lockedToSplit && <p className="text-xs font-semibold text-pink-600">Partially paid — continue by item</p>}
                </div>
                {/* Card and Bank both on: seven buttons, always 4 + 3. Fewer: one row from tablet width, rows of three on a phone. The last row stretches to fill. */}
                <div ref={methodsRef} className={`flex flex-wrap gap-2 *:grow ${methods.length === BILL_METHODS.length ? '*:basis-[22%]' : '*:basis-[30%] sm:*:basis-0'}`}>
                  <button onClick={() => setPaymentMode('cash')} aria-pressed={paymentMode === 'cash'} disabled={lockedToSplit} className={`${methodBtn('cash', 'border-emerald-500 bg-emerald-50 text-emerald-700')} disabled:opacity-30 disabled:cursor-not-allowed`}><Banknote className="size-4" />Cash</button>
                  {methods.includes('card') && <button onClick={() => setPaymentMode('card')} aria-pressed={paymentMode === 'card'} disabled={lockedToSplit} className={`${methodBtn('card', 'border-blue-500 bg-blue-50 text-blue-700')} disabled:opacity-30 disabled:cursor-not-allowed`}><CreditCard className="size-4" />Card</button>}
                  <button onClick={() => setPaymentMode('qr')} aria-pressed={paymentMode === 'qr'} disabled={lockedToSplit} className={`${methodBtn('qr', 'border-violet-500 bg-violet-50 text-violet-700')} disabled:opacity-30 disabled:cursor-not-allowed`}><QrCode className="size-4" />QR</button>
                  {methods.includes('bank') && <button onClick={() => setPaymentMode('bank')} aria-pressed={paymentMode === 'bank'} disabled={lockedToSplit} className={`${methodBtn('bank', 'border-sky-500 bg-sky-50 text-sky-700')} disabled:opacity-30 disabled:cursor-not-allowed`}><Landmark className="size-4" />Bank</button>}
                  <button onClick={() => setPaymentMode('account')} aria-pressed={paymentMode === 'account'} disabled={lockedToSplit} className={`${methodBtn('account', 'border-amber-500 bg-amber-50 text-amber-700')} disabled:opacity-30 disabled:cursor-not-allowed`}><HandCoins className="size-4" />Account</button>
                  <button onClick={() => setPaymentMode('mix')} aria-pressed={paymentMode === 'mix'} disabled={lockedToSplit} className={`${methodBtn('mix', 'border-orange-500 bg-orange-50 text-orange-700')} disabled:opacity-30 disabled:cursor-not-allowed`}><SplitSquareHorizontal className="size-4" />Mix</button>
                  <button onClick={() => setPaymentMode('split-items')} aria-pressed={paymentMode === 'split-items'} className={methodBtn('split-items', 'border-pink-500 bg-pink-50 text-pink-700')}><Users className="size-4" />Split</button>
                </div>

                {paymentMode === 'cash' && <CashChangeRow total={totals.total} value={amountReceived} onChange={setAmountReceived} />}

                {paymentMode === 'qr' && (
                  <div className="bg-violet-50 rounded-xl p-4 border border-violet-100 flex flex-col items-center text-center space-y-3 animate-in fade-in zoom-in duration-300">
                    {staticQrUrl && staticQrMissing
                      // Still selectable: the customer may scan a printed QR and the cashier records it.
                      ? <p role="status" className="text-xs font-semibold text-violet-700">No payment QR set — add it in Business Settings</p>
                      : <div className="bg-white p-2 rounded-lg shadow-sm border border-violet-100">
                          <img
                            src={staticQrUrl ?? payQrImage ?? undefined}
                            alt="Payment QR"
                            className="size-32 object-contain"
                            onError={staticQrUrl ? () => setStaticQrMissing(true) : undefined}
                          />
                        </div>}
                    <div>
                      <p className="text-xs font-bold text-violet-700 uppercase tracking-tight">Scan to Pay</p>
                      <p className="text-xs text-violet-600/70 break-words">{staticQrUrl ? `Scan the QR to pay ${fmt(totals.total)}` : `Dynamic QR generated for ${fmt(totals.total)}`}</p>
                    </div>
                  </div>
                )}

                {paymentMode === 'mix' && (
                  <div className="space-y-2 bg-orange-50 rounded-xl p-3 border border-orange-100">
                    <div className="flex items-center justify-between gap-2 text-xs mb-1">
                      <span className="font-medium text-orange-800">Split Payment</span>
                      <span className={`font-semibold text-right ${splitExact ? 'text-emerald-600' : splitRemain > 0 ? 'text-amber-600' : 'text-red-500'}`}>
                        {splitExact ? '✓ Balanced' : splitRemain > 0 ? `${fmt(splitRemain)} remaining` : `${fmt(splitTotal - totals.total)} over`}
                      </span>
                    </div>
                    {splits.map((entry, idx) => (
                      <div key={idx} className="flex items-center gap-2">
                        <select value={entry.method} onChange={e => updateSplit(idx, 'method', e.target.value as MixMethod)}
                          className="flex-none w-24 min-h-10 text-xs border border-orange-200 rounded-lg px-2 py-2 bg-white focus:outline-none" disabled={processing}>
                          {methods.map(m => (
                            <option key={m} value={m} disabled={splits.some((s,i) => i !== idx && s.method === m)}>
                              {{ cash: '💵', card: '💳', qr: '📱', bank: '🏦', account: '🧾' }[m]} {METHOD_LABELS[m]}
                            </option>
                          ))}
                        </select>
                        <div className="flex-1 min-w-0 relative">
                          <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-xs text-gray-500">{CURRENCY}</span>
                          <input type="number" min="0" step="0.01" placeholder="0.00" value={entry.amount}
                            onChange={e => updateSplit(idx, 'amount', e.target.value)}
                            className="w-full min-h-10 pl-9 pr-2 py-2 text-sm border border-orange-200 rounded-lg bg-white focus:outline-none focus:border-ring" disabled={processing} />
                        </div>
                        {splits.length > 1 && (
                          <button onClick={() => setSplits(prev => prev.filter((_, i) => i !== idx))} aria-label="Remove payment row" className="p-2.5 shrink-0 text-red-400 hover:bg-red-50 rounded-lg transition-colors">
                            <Minus className="size-4" />
                          </button>
                        )}
                      </div>
                    ))}
                    {splits.length < 3 && !splitExact && (
                      <button onClick={addSplitRow} className="w-full py-2 border border-dashed border-orange-300 rounded-lg text-orange-600 text-xs font-medium hover:bg-orange-100/50 flex items-center justify-center gap-1.5 transition-colors">
                        <Plus className="size-3.5" /> Add Payment Method
                      </button>
                    )}
                  </div>
                )}

                {usesAccount && (
                  <div className="space-y-2 bg-amber-50 rounded-xl p-3 border border-amber-100">
                    <p className="text-xs font-medium text-amber-800">Put on the account of — the customer pays later</p>
                    <div className="relative">
                      <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 size-3.5 text-gray-400" />
                      <input value={debtSearch} onChange={e => setDebtSearch(e.target.value)} placeholder="Search name or phone"
                        className="w-full pl-8 pr-2 py-2 text-sm border border-amber-200 rounded-lg bg-white focus:outline-none" />
                    </div>
                    <div className="max-h-40 overflow-y-auto space-y-1">
                      {debtAccounts === null && <p className="text-xs text-gray-500 py-2">Loading…</p>}
                      {debtAccounts?.filter(a => `${a.name} ${a.phone ?? ''}`.toLowerCase().includes(debtSearch.toLowerCase())).map(a => (
                        <button key={a.id} type="button" onClick={() => setDebtAccountId(a.id)}
                          className={`w-full min-h-11 flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 px-3 py-2 rounded-lg border text-left text-sm ${debtAccountId === a.id ? 'border-amber-500 bg-white shadow-sm' : 'border-transparent hover:bg-white/70'}`}>
                          <span className="truncate min-w-0 max-w-full"><span className="font-semibold" dir="auto">{a.name}</span>{DEBT_KIND_PCT[a.kind] > 0 ? <span className="ml-1 text-xs text-violet-700">({DEBT_KIND_LABEL[a.kind]} {DEBT_KIND_PCT[a.kind]}%)</span> : null}{a.phone ? <span className="text-gray-500"> · {a.phone}</span> : null}</span>
                          <span className={`ml-auto text-right text-xs ${a.overdue ? 'text-red-600 font-semibold' : 'text-gray-600'}`}>
                            owes {fmt(a.balance)}{a.creditLimit != null ? ` / ${fmt(a.creditLimit)}` : ''}{a.overdue ? ' · overdue' : ''}
                          </span>
                        </button>
                      ))}
                      {debtAccounts?.length === 0 && <p className="text-xs text-gray-500 py-2">No customer accounts yet — add one below.</p>}
                    </div>
                    {accountPct > 0 && (
                      <p className="text-sm font-semibold text-emerald-700 bg-white rounded-lg border border-emerald-200 px-3 py-2">
                        {accountDiscountLabel} — new total {fmt(totals.total)} (replaces any other discount)
                      </p>
                    )}
                    <div className="flex flex-wrap gap-2 pt-1">
                      <input value={newDebtName} onChange={e => setNewDebtName(e.target.value)} placeholder="New customer name" dir="auto"
                        className="flex-1 min-w-[10rem] px-2 py-2 text-sm border border-amber-200 rounded-lg bg-white focus:outline-none" />
                      <input value={newDebtPhone} onChange={e => setNewDebtPhone(e.target.value)} placeholder="Phone"
                        className="flex-1 min-w-0 sm:flex-none w-28 px-2 py-2 text-sm border border-amber-200 rounded-lg bg-white focus:outline-none" />
                      <button type="button" onClick={createDebtAccount}
                        className="min-h-10 px-3 rounded-lg bg-orange-700 text-white text-xs font-semibold hover:bg-orange-800">Add</button>
                    </div>
                  </div>
                )}

                {paymentMode === 'split-items' && (
                  <div className="space-y-2 bg-pink-50 rounded-xl p-3 border border-pink-100">
                    <div className="flex items-center justify-between gap-2 text-xs mb-1">
                      <span className="font-medium text-pink-800">Select what this guest is paying for</span>
                      <span className="font-semibold text-pink-600 shrink-0 whitespace-nowrap">{unpaidItems.length} item{unpaidItems.length !== 1 ? 's' : ''} left</span>
                    </div>

                    {unpaidItems.length === 0 ? (
                      <p className="text-xs text-pink-600 py-3 text-center">Everything on this bill has been paid.</p>
                    ) : (
                      <div className="space-y-1.5 max-h-48 overflow-y-auto pr-1">
                        {unpaidItems.map(item => {
                          const checked = splitSelected.has(item.id);
                          const n = splitLineQty(item.quantity ?? 1);
                          const qty = checked ? splitLineQty(n, splitQty[item.id]) : n;
                          const step = (d: number) => setSplitQty(prev => ({ ...prev, [item.id]: splitLineQty(n, qty + d) }));
                          return (
                            <div key={item.id}
                              className={`w-full flex items-center gap-2 pr-2 rounded-lg border transition-colors ${
                                checked ? 'bg-pink-100 border-pink-300' : 'bg-white border-pink-100 hover:border-pink-200'
                              }`}>
                              <button
                                onClick={() => setSplitSelected(prev => {
                                  const next = new Set(prev);
                                  next.has(item.id) ? next.delete(item.id) : next.add(item.id);
                                  return next;
                                })}
                                className="flex-1 min-w-0 flex items-center gap-2.5 pl-3 py-2 text-left"
                              >
                                <span className={`size-4 rounded flex items-center justify-center border-2 flex-shrink-0 ${checked ? 'bg-pink-600 border-pink-600' : 'border-gray-300'}`}>
                                  {checked && <Check className="size-3 text-white" strokeWidth={3} />}
                                </span>
                                <span className="flex-1 min-w-0 text-xs font-medium text-gray-800 truncate" dir="auto">{item.productName || item.product_name}{takeawaySuffix(item)} ×{item.quantity}</span>
                                <span className="text-xs font-bold text-gray-900 shrink-0 whitespace-nowrap">{fmt(Number(item.price ?? 0) * qty)}</span>
                              </button>
                              {checked && n > 1 && (
                                <div className="flex items-center gap-1 shrink-0">
                                  <button onClick={() => step(-1)} disabled={qty <= 1} aria-label="Pay one less"
                                    className="size-7 rounded-md border border-pink-300 bg-white flex items-center justify-center text-pink-700 disabled:opacity-40">
                                    <Minus className="size-3" />
                                  </button>
                                  <span className="min-w-8 text-center text-xs font-bold text-pink-800">{qty}/{n}</span>
                                  <button onClick={() => step(1)} disabled={qty >= n} aria-label="Pay one more"
                                    className="size-7 rounded-md border border-pink-300 bg-white flex items-center justify-center text-pink-700 disabled:opacity-40">
                                    <Plus className="size-3" />
                                  </button>
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}

                    {splitSelected.size > 0 && (
                      <>
                        <div ref={splitMethodsRef} className="grid grid-flow-col auto-cols-fr gap-1.5 pt-1">
                          {methods.filter(m => m !== 'account').map(m => (
                            <button key={m} onClick={() => setSplitMethod(m)} aria-pressed={splitMethod === m}
                              className={`min-h-10 py-1.5 rounded-lg text-sm font-bold border transition-colors ${
                                splitMethod === m ? 'bg-pink-600 border-pink-600 text-white' : 'bg-white border-pink-200 text-pink-700'
                              }`}>
                              {METHOD_LABELS[m]}
                            </button>
                          ))}
                        </div>
                        {splitMethod === 'cash' && (
                          <CashChangeRow total={splitSelectedDue} value={splitAmountReceived} onChange={setSplitAmountReceived} />
                        )}
                        {/* This guest's own discount: applies only to the items ticked now. */}
                        {!discOpen ? (
                          <button type="button" onClick={() => setDiscOpen(true)}
                            className="w-full min-h-10 rounded-lg border border-dashed border-pink-300 bg-white text-xs font-semibold text-pink-700 hover:bg-pink-50">
                            {guestDisc ? 'Change discount for this guest' : 'Discount for this guest'}
                          </button>
                        ) : (
                          <div className="bg-white rounded-lg border border-pink-100 p-2.5 space-y-1.5">
                            <p className="text-xs font-semibold text-pink-800">Discount for this guest</p>
                            <div className="flex flex-wrap items-center gap-1.5">
                              {[5, 10, 20].map(v => {
                                const active = discKind === 'pct' && Number(discText) === v;
                                return (
                                  <button key={v} type="button" aria-pressed={active}
                                    onClick={() => { setDiscKind('pct'); setDiscText(active ? '' : String(v)); }}
                                    className={`min-h-10 px-3 rounded-lg border text-xs font-semibold ${active ? 'border-pink-600 bg-pink-600 text-white' : 'border-pink-200 text-pink-700'}`}>
                                    {v}%
                                  </button>
                                );
                              })}
                              {branchSettings.discountPresets.filter(p => p.value > 0).map(preset => {
                                const kind = preset.type === 'percentage' ? 'pct' : 'rm';
                                const active = discKind === kind && Number(discText) === preset.value;
                                return (
                                  <button key={preset.id} type="button" dir="auto" aria-pressed={active}
                                    onClick={() => { setDiscKind(kind); setDiscText(active ? '' : String(preset.value)); }}
                                    className={`min-h-10 max-w-full break-words px-3 rounded-lg border text-xs font-semibold ${active ? 'border-pink-600 bg-pink-600 text-white' : 'border-pink-200 text-pink-700'}`}>
                                    {preset.label} · {kind === 'pct' ? `${preset.value}%` : fmt(preset.value)}
                                  </button>
                                );
                              })}
                              <div className="flex items-center gap-1">
                                <div role="group" aria-label="Discount type" className="flex rounded-lg border border-pink-200 overflow-hidden">
                                  {(['rm', 'pct'] as const).map(k => (
                                    <button key={k} type="button" aria-pressed={discKind === k} onClick={() => setDiscKind(k)}
                                      className={`min-h-10 px-2.5 text-xs font-semibold ${discKind === k ? 'bg-pink-600 text-white' : 'bg-white text-pink-700'}`}>
                                      {k === 'rm' ? CURRENCY : '%'}
                                    </button>
                                  ))}
                                </div>
                                <input type="number" min="0" max={discKind === 'pct' ? 100 : undefined} step="any" inputMode="decimal" placeholder="0"
                                  value={discText} onChange={e => setDiscText(e.target.value)}
                                  aria-label={discKind === 'pct' ? 'Discount percent for this guest' : `Discount amount in ${CURRENCY} for this guest`}
                                  className="w-20 min-h-10 px-2 rounded-lg border border-pink-200 text-sm focus:outline-none focus:border-pink-400" />
                              </div>
                              {guestDisc && (
                                <button type="button" onClick={() => setDiscText('')}
                                  className="min-h-10 px-2 text-xs font-semibold text-gray-500 hover:text-gray-800">No discount</button>
                              )}
                            </div>
                            {guestDisc?.kind === 'rm' && round2(guestDisc.value) > round2(splitSelectedTotal) && (
                              <p className="text-xs font-semibold text-red-600">At most {fmt(splitSelectedTotal)} — this guest's items</p>
                            )}
                            {guestDisc?.kind === 'pct' && guestDisc.value > 100 && (
                              <p className="text-xs font-semibold text-red-600">At most 100%</p>
                            )}
                          </div>
                        )}
                        <div className="pt-1 text-sm space-y-0.5">
                          <div className="flex justify-between items-center">
                            <span className="text-pink-700 font-medium">Subtotal</span>
                            <span className="text-gray-600 whitespace-nowrap">{fmt(splitSelectedTotal)}</span>
                          </div>
                          {splitSelectedDisc > 0 && (
                            <div className="flex justify-between items-center text-xs text-emerald-600">
                              <span>{guestDisc?.kind === 'pct' ? `Discount ${round2(guestDisc.value)}%` : 'Discount'}</span>
                              <span className="whitespace-nowrap">−{fmt(splitSelectedDisc)}</span>
                            </div>
                          )}
                          {splitSelectedTax > 0 && (
                            <div className="flex justify-between items-center text-xs text-gray-500">
                              <span>{branchSettings.taxLabel}{branchSettings.taxInclusive ? ' (incl.)' : ` (${branchSettings.taxRate}%)`}</span>
                              <span>{fmt(splitSelectedTax)}</span>
                            </div>
                          )}
                          <div className="flex justify-between items-center font-bold text-gray-900">
                            <span>Due now</span>
                            <span className="whitespace-nowrap">{fmt(splitSelectedDue)}</span>
                          </div>
                        </div>
                      </>
                    )}
                  </div>
                )}
              </div>
            )}
            </div>

            {canTakePayment && (
              <div className="shrink-0 px-4 sm:px-6 py-3 sm:py-4 border-t bg-white flex gap-2">
                <button type="button" onClick={printBill} disabled={processing}
                  className="shrink-0 min-h-12 px-4 rounded-2xl border-2 border-gray-200 text-gray-800 font-bold hover:bg-gray-50 flex items-center gap-2 disabled:opacity-50">
                  <Printer className="size-4" /> <span className="hidden min-[380px]:inline">Print Bill</span>
                </button>
                <button
                  onClick={needsMethod ? showMethods : paymentMode === 'split-items' ? handleSplitPay : handlePayment}
                  disabled={
                    paymentMode === 'split-items'
                      ? (splitProcessing || splitSelected.size === 0)
                      : (processing || (paymentMode === 'mix' && !splitExact) || (usesAccount && !debtAccountId))
                  }
                  className={`flex-1 min-w-0 min-h-12 py-3 sm:py-4 px-3 ${needsMethod ? 'bg-gray-200 text-gray-800 hover:bg-gray-300' : 'bg-orange-700 text-white hover:bg-orange-800 shadow-lg shadow-black/10'} rounded-2xl font-bold transition-all flex flex-wrap items-center justify-center gap-x-2 text-center disabled:opacity-50 disabled:bg-gray-400`}
                >
                  {needsMethod ? (
                    <>Choose payment method • {fmt(paymentMode === 'split-items' ? splitSelectedDue : totals.total)}</>
                  ) : paymentMode === 'split-items' ? (
                    splitProcessing ? (
                      <span className="size-5 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                    ) : (
                      <>Pay Selected • {fmt(splitSelectedDue)}</>
                    )
                  ) : processing ? (
                    <span className="size-5 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                  ) : (
                    <>Complete Payment • {fmt(totals.total)}</>
                  )}
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
