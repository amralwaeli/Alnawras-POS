import { arrange, MENU_GRID } from '../../components/MenuRows';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { usePOS } from '../../context/POSContext';
import { useOrders } from '../../context/OrdersContext';
import { useBranch } from '../../context/BranchContext';
import { OrderController } from '../../controllers/OrderController';
import {
  Plus, Minus, ShoppingCart, Layers, X,
  Search, CheckCircle2, ShoppingBag, Utensils, ArrowLeft,
  FileText, Receipt, ChevronDown, Package, Copy, Check, LayoutGrid, Trash2
} from 'lucide-react';
import { ProductImage } from '../../components/ProductImage';
import { createPickupToken } from '../../services/PickupService';
import { DeviceService } from '../../services/DeviceService';
import { PrintService } from '../../services/PrintService';
import { watchPaidPrinting } from '../../services/PrintStation';
import { PaymentModal } from '../shared/PaymentModal';
import { Order, Product, ROLE_PERMISSIONS, permissionsFor, ModifierGroup, SelectedModifier } from '../../models/types';
import { ModifierController } from '../../controllers/ModifierController';
import { ModifierPickerModal } from '../../components/ModifierPickerModal';
import { toast } from 'sonner';
import { choicesText } from '../../models/modifierLines';
import { TakeawayControl } from '../../components/TakeawayControl';
import { takeawaySuffix, takeawayAddOnBlock } from '../../models/takeawayLines';
import { fmt } from '../../../lib/currency';
import { isSoldOut } from '../../models/businessLogic';

interface CartItem {
  id: string;
  productId: string;
  productName: string;
  price: number;
  quantity: number;
  station: 'kitchen' | 'juice' | 'none';
  source: 'existing' | 'new';
  status?: string;
  notes?: string;
  modifiers?: SelectedModifier[];
  /** Dine-in: how many of quantity are packed to take away (sent as their own line). */
  takeawayQty?: number;
  /** A sent line packed to take away. */
  takeaway?: boolean;
}

/** After a Pay now bill was to be taken off again (dropHeldTakeaway's answer): does the cashier's cart stay, and what to tell. */
export function afterDrop(answer: Awaited<ReturnType<typeof OrderController.dropHeldTakeaway>>): { keepCart: boolean; tell?: string } {
  if (answer === 'paid') return { keepCart: false, tell: 'This order is already paid. The kitchen gets it now.' };
  if (answer === 'open') return { keepCart: false, tell: 'Part of this bill is paid. Take the rest from Tables: the kitchen gets the order after that.' };
  if (answer === null) return { keepCart: true, tell: 'No answer from the server, so we could not confirm whether this bill was paid. Check Tables and Reports before you charge or send it again.' };
  return { keepCart: true };
}

// ─── Super-Waiter Options menu ──────────────────────────────────────────────
// Shown only for the 'swaiter' role inside the ordering screen, giving quick
// access to create an Invoice, a Quotation, or a secure customer Pickup link.
function SwaiterOptions({ compact = false, user }: { compact?: boolean; user?: any }) {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [pickupLink, setPickupLink] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const triggerClass = compact
    ? 'flex items-center gap-1.5 bg-orange-700 text-white px-3 py-2.5 rounded-xl text-xs font-black shadow-sm whitespace-nowrap'
    : 'flex items-center gap-2 bg-orange-700 text-white px-5 py-2.5 rounded-2xl text-sm font-black shadow-sm hover:bg-orange-800 transition-all';

  const handleCreatePickup = async () => {
    if (!user?.branchId) { toast.error('No branch found for this account'); return; }
    setOpen(false);
    setGenerating(true);
    const res = await createPickupToken(user.branchId, user.id, user.name);
    setGenerating(false);
    if ('error' in res) { toast.error('Could not create pickup link'); return; }
    setPickupLink(res.url);
    setCopied(false);
  };

  const copyLink = async () => {
    if (!pickupLink) return;
    try { await navigator.clipboard.writeText(pickupLink); setCopied(true); setTimeout(() => setCopied(false), 2000); }
    catch { toast.error('Copy failed — long-press to copy'); }
  };

  return (
    <div className="relative">
      <button onClick={() => setOpen(v => !v)} disabled={generating} className={triggerClass}>
        <Plus className={compact ? 'size-3.5' : 'size-4'} /> {generating ? 'Creating…' : 'Options'}
        <ChevronDown className={compact ? 'size-3' : 'size-3.5'} />
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-30" onClick={() => setOpen(false)} />
          <div className="absolute left-0 mt-2 w-60 max-w-[calc(100vw-2rem)] bg-white rounded-2xl shadow-2xl border border-gray-100 z-40 overflow-hidden">
            <p className="field-label px-4 pt-3 pb-1 uppercase">Create New</p>
            <button onClick={handleCreatePickup} className="w-full flex items-center gap-3 px-4 py-3 text-sm font-bold text-gray-700 hover:bg-orange-50 text-left">
              <Package className="size-4 text-orange-500 shrink-0" /> Create Pickup Link
            </button>
            <button onClick={() => { setOpen(false); navigate('/tables'); }} className="w-full flex items-center gap-3 px-4 py-3 text-sm font-bold text-gray-700 hover:bg-orange-50 border-t border-gray-50 text-left">
              <Package className="size-4 text-orange-500 shrink-0" /> Pickup Orders (on Tables)
            </button>
            <button onClick={() => { setOpen(false); navigate('/quotes-invoices?kind=invoice'); }} className="w-full flex items-center gap-3 px-4 py-3 text-sm font-bold text-gray-700 hover:bg-orange-50 border-t border-gray-50 text-left">
              <Receipt className="size-4 text-orange-500 shrink-0" /> Invoice
            </button>
            <button onClick={() => { setOpen(false); navigate('/quotes-invoices?kind=quotation'); }} className="w-full flex items-center gap-3 px-4 py-3 text-sm font-bold text-gray-700 hover:bg-orange-50 border-t border-gray-50 text-left">
              <FileText className="size-4 text-orange-500 shrink-0" /> Quotation
            </button>
          </div>
        </>
      )}

      {/* Generated pickup link modal */}
      {pickupLink && (
        <div className="fixed inset-0 z-[120] bg-black/60 flex items-center justify-center p-4" onClick={() => setPickupLink(null)}>
          <div className="bg-white rounded-3xl w-full max-w-md max-h-[90dvh] overflow-y-auto shadow-2xl p-5 sm:p-6" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between gap-2 mb-4">
              <h3 className="text-lg font-black text-gray-900 flex items-center gap-2 min-w-0"><Package className="size-5 shrink-0 text-orange-500" /> Pickup Link Ready</h3>
              <button onClick={() => setPickupLink(null)} aria-label="Close" className="size-11 shrink-0 flex items-center justify-center rounded-lg hover:bg-gray-100"><X className="size-5 text-gray-400" /></button>
            </div>
            <p className="text-sm text-gray-500 mb-3">Send this secure link to the customer. It is single-use and expires after the order is collected.</p>
            <div className="bg-gray-50 border border-gray-200 rounded-xl p-3 text-xs text-gray-700 break-all mb-4">{pickupLink}</div>
            <div className="grid grid-cols-2 gap-2">
              <button onClick={copyLink} className="flex items-center justify-center gap-2 py-3 rounded-xl bg-gray-900 text-white font-bold text-sm">
                {copied ? <><Check className="size-4" /> Copied</> : <><Copy className="size-4" /> Copy</>}
              </button>
              <a href={`https://wa.me/?text=${encodeURIComponent('Order for pickup here: ' + pickupLink)}`} target="_blank" rel="noopener"
                className="flex items-center justify-center gap-2 py-3 rounded-xl bg-emerald-700 text-white font-bold text-sm">
                <ShoppingBag className="size-4" /> WhatsApp
              </a>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export function CustomerMenuView({ takeawayOnly = false }: { takeawayOnly?: boolean } = {}) {
  const navigate = useNavigate();
  const {
    products,
    categories: menuCategories,
    tables,
    orders,
    currentUser,
    refreshData
  } = usePOS();

  // ─── DASHBOARD STATE ────────────────────────────────────────────────────────
  const [cartItems, setCartItems] = useState<CartItem[]>([]);
  const [expandedNotes, setExpandedNotes] = useState<string | null>(null);
  const [modifierMap, setModifierMap] = useState<Record<string, ModifierGroup[]>>({});
  const [picking, setPicking] = useState<Product | null>(null);
  const [selectedCategory, setSelectedCategory] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [showTableOverlay, setShowTableOverlay] = useState(false);
  const [showTableModal, setShowTableModal] = useState(false);
  const [selectedTableId, setSelectedTableId] = useState<string | null>(null);
  const [orderType, setOrderType] = useState<'dine-in' | 'takeaway'>(takeawayOnly ? 'takeaway' : 'dine-in');
  const [isSending, setIsSending] = useState(false);
  const [customerName, setCustomerName] = useState('');
  const [showSuccess, setShowSuccess] = useState(false);
  const [payOrder, setPayOrder] = useState<Order | null>(null);
  const paidId = useRef<string | null>(null);   // the last Pay now bill paid in full
  // The held Pay now bill, until it is paid or the server confirms it gone: dropped before the next one, never two for one cart.
  const heldLeft = useRef<string | null>(null);
  const closedId = useRef<string | null>(null);   // the last bill whose payment window was closed: its payment may still come through
  const holding = useRef(false);   // saving or dropping one. isSending disables the button only after a render: a double tap would save two bills
  const mounted = useRef(true);
  const [mobileView, setMobileView] = useState<'menu' | 'cart'>('menu');
  const [searchParams] = useSearchParams();
  const { ordersLoaded, setOrders } = useOrders();
  const { hasFeature } = useBranch();
  // Tables → Add Items on a takeaway card (/takeaway?order=<id>): add to that bill instead of starting one.
  const addToOrderId = takeawayOnly ? searchParams.get('order') : null;
  const addToOrder = addToOrderId ? orders.find(o => o.id === addToOrderId) : undefined;
  const addOnBlocked = addToOrderId ? takeawayAddOnBlock(addToOrder, ordersLoaded) : null;

  // ─── EFFECTS ───────────────────────────────────────────────────────────────

  // Left with the payment window open (Android Back, another user): as closing it. While `holding`, that call does it.
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (heldLeft.current && !holding.current) void dropHeld(heldLeft.current);
    };
  }, []);

  // The bill was paid or closed (here or on another device): nothing to add to.
  useEffect(() => {
    if (!addOnBlocked) return;
    toast.error(addOnBlocked);
    navigate('/tables');
  }, [addOnBlocked, navigate]);

  // Sync Bill History when an active table (or the takeaway bill being added to) is selected
  useEffect(() => {
    if (!selectedTableId && !addToOrderId) {
      setCartItems(prev => prev.filter(i => i.source === 'new')); // Keep only un-sent items
      return;
    }
    const billId = addToOrderId ?? tables.find(t => t.id === selectedTableId)?.currentOrderId;
    if (!billId) return;

    const order = orders.find(o => o.id === billId);
    if (!order) return;

    const existingItems: CartItem[] = order.items.map(item => ({
      id: item.id,
      productId: item.productId,
      productName: item.productName,
      price: item.price,
      quantity: item.quantity,
      station: item.station as any,
      source: 'existing',
      status: item.status,
      takeaway: item.takeaway,
    }));

    setCartItems(prev => [...existingItems, ...prev.filter(i => i.source === 'new')]);
  }, [selectedTableId, addToOrderId, orders, tables]);

  useEffect(() => {
    if (!products.length) return;
    (async () => {
      setModifierMap(await ModifierController.getGroupsForProducts(products.map(p => p.id)));
    })();
  }, [products]);

  useEffect(() => {
    if (!menuCategories.length) {
      setSelectedCategory('');
      return;
    }

    const sorted = [...menuCategories].sort((a, b) => a.displayOrder - b.displayOrder);
    const hasSelectedCategory = sorted.some(category => category.id === selectedCategory);
    if (!hasSelectedCategory) {
      setSelectedCategory(sorted[0].id);
    }
  }, [menuCategories, selectedCategory]);

  if (!currentUser) return null;

  // ─── COMPUTED ───────────────────────────────────────────────────────────────
  const activeTables = useMemo(() => tables.filter(t => t.currentOrderId || t.status === 'occupied'), [tables]);
  const availableTables = useMemo(() => tables.filter(t => t.status === 'available'), [tables]);

  const sortedCategories = useMemo(
    () => [...menuCategories].filter(c => c.isActive).sort((a, b) => a.displayOrder - b.displayOrder),
    [menuCategories]
  );

  const filteredProducts = useMemo(() => {
    const q = searchQuery.toLowerCase().trim();
    const activeCategory = sortedCategories.find(category => category.id === selectedCategory);
    return products.filter(p => {
      if (!p.isActive) return false;
      // When searching, scan all products regardless of selected tab
      if (q) return p.name.toLowerCase().includes(q);
      // Otherwise filter by selected category tab
      return selectedCategory
        ? p.categoryId === selectedCategory ||
          (!!activeCategory && p.category?.toLowerCase() === activeCategory.name.toLowerCase())
        : false;
    });
  }, [products, sortedCategories, selectedCategory, searchQuery]);
  const menu = useMemo(() => arrange(filteredProducts, !!searchQuery.trim()), [filteredProducts, searchQuery]);

  const selectedTable = tables.find(t => t.id === selectedTableId);
  const takeawayTitle = addToOrderId
    ? `Takeaway #${addToOrder?.billNumber ?? '—'}${addToOrder?.customerName ? ` · ${addToOrder.customerName}` : ''}`
    : 'Takeaway Order';
  const sendLabel = addToOrderId ? 'Add to Bill' : 'Send Takeaway';
  const pilot = hasFeature('pilot');
  const canPayNow = takeawayOnly && !addToOrderId && pilot
    && !!permissionsFor(currentUser)?.canProcessPayments && DeviceService.isAuthorized('payment');
  // Waiters have no sidebar here, so this is their only way to the real Tables screen (QR toggle, move, void).
  const canViewTables = !!permissionsFor(currentUser)?.canViewTables;
  const newItemsOnly = cartItems.filter(i => i.source === 'new');
  // The cart lives only on this screen — warn before leaving with unsent items.
  const goToTables = () => {
    if (newItemsOnly.length > 0 && !confirm(`You have ${newItemsOnly.length} unsent item(s). Leave and lose them?`)) return;
    navigate('/tables');
  };
  const existingItemsOnly = cartItems.filter(i => i.source === 'existing');
  const cartTotal = cartItems.reduce((sum, i) => sum + (i.price * i.quantity), 0);
  const newCount = newItemsOnly.reduce((sum, i) => sum + i.quantity, 0);

  // ─── HANDLERS ───────────────────────────────────────────────────────────────
  const addToCart = (product: Product) => {
    if (modifierMap[product.id]?.length) { setPicking(product); return; }
    setCartItems(prev => {
      const existingNew = prev.find(i => i.productId === product.id && i.source === 'new' && !i.modifiers?.length);
      if (existingNew) return prev.map(i => i.id === existingNew.id ? { ...i, quantity: i.quantity + 1 } : i);
      return [...prev, { id: `new-${Date.now()}`, productId: product.id, productName: product.name, price: product.price, quantity: 1, station: (product.station as any) || 'kitchen', source: 'new' }];
    });
  };

  const addWithModifiers = (product: Product, selected: SelectedModifier[], extra: number) => {
    setCartItems(prev => [...prev, {
      id: `new-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      productId: product.id, productName: product.name, price: product.price + extra,
      quantity: 1, station: (product.station as any) || 'kitchen', source: 'new', modifiers: selected,
    }]);
    setPicking(null);
  };

  const sendItems = () => newItemsOnly.map(i => ({
    productId: i.productId,
    productName: i.productName,
    quantity: i.quantity,
    price: i.price,
    notes: i.notes,
    modifiers: i.modifiers,
    takeawayQty: orderType === 'dine-in' ? i.takeawayQty : undefined,
  }));

  const finishSent = async () => {
    setShowSuccess(false);
    setSelectedTableId(null);
    setCartItems([]);
    setCustomerName('');
    setOrderType(takeawayOnly ? 'takeaway' : 'dine-in');
    await refreshData();
    // In the cashier's takeaway-only flow, return to Tables so the new
    // takeaway appears under "Takeaway Orders" ready for payment.
    if (takeawayOnly) navigate('/tables');
  };

  const payNowPaid = (orderId: string, billNumber?: string) => {
    if (paidId.current === orderId) return;   // closed while paying: the window and the drop both report it
    paidId.current = orderId;
    heldLeft.current = null;
    setOrders(prev => prev.filter(o => o.id !== orderId));
    void watchPaidPrinting({ branchId: currentUser.branchId, orderId, label: PrintService.ticketLabel({ orderType: 'takeaway', billNumber }) });
  };

  const onPayNowPaid = (orderId: string, billNumber: string) => {
    const late = closedId.current === orderId && paidId.current !== orderId;
    payNowPaid(orderId, billNumber);
    if (late && mounted.current) void finishSent();   // its window is gone, so nothing else would clear the paid cart
  };

  /** Takes an unpaid Pay now bill off again. True: the cart can be sent or paid afresh. */
  const dropHeld = async (orderId: string): Promise<boolean> => {
    heldLeft.current = orderId;
    const answer = await OrderController.dropHeldTakeaway(currentUser.branchId, orderId);
    if (paidId.current === orderId) return false;   // its payment came through meanwhile: onPayNowPaid finished the cart
    const { keepCart, tell } = afterDrop(answer);
    if (tell) toast.warning(tell, { id: `held-${orderId}`, duration: 10000 });
    if (answer === null) return false;
    heldLeft.current = null;
    if (keepCart) { setOrders(prev => prev.filter(o => o.id !== orderId)); return true; }
    if (answer === 'paid') payNowPaid(orderId);
    if (mounted.current) await finishSent();   // it would pull the next screen back to Tables
    return false;
  };

  // Pay now: the bill is saved for the payment window, but the kitchen gets it only once it is paid in full (0090).
  const handlePayNow = async () => {
    if (holding.current || newItemsOnly.length === 0) return;
    holding.current = true;
    setIsSending(true);
    try {
      if (heldLeft.current && !await dropHeld(heldLeft.current)) return;
      if (!mounted.current) return;
      const orderId = `order-${crypto.randomUUID()}`;
      heldLeft.current = orderId;
      const res = await OrderController.holdTakeaway(orderId, {
        branchId: currentUser.branchId, items: sendItems(), addedBy: currentUser.id, addedByName: currentUser.name, customerName,
      });
      if (!res.success && !res.unanswered) heldLeft.current = null;   // unanswered: it may have been saved all the same
      if (!mounted.current) { if (heldLeft.current) await dropHeld(orderId); return; }
      if (!res.success) {
        toast.error(`Payment not started, nothing went to the kitchen: ${res.error}`, { duration: 8000 });
        return;
      }
      // All its lines at once: realtime brings them one by one, which the payment window would call a changed bill.
      setOrders(prev => [...prev.filter(o => o.id !== orderId), res.data]);
      setPayOrder(res.data);
    } finally {
      holding.current = false;
      setIsSending(false);
    }
  };

  const closePayNow = async () => {
    const { id } = payOrder!;
    closedId.current = id;
    setPayOrder(null);
    if (paidId.current === id) { await finishSent(); return; }
    holding.current = true;
    setIsSending(true);   // no new send while this one's bill is being taken off
    try { await dropHeld(id); } finally { holding.current = false; setIsSending(false); }
  };

  const handleSendToKitchen = async (targetTableId?: string) => {
    const finalTableId = targetTableId || selectedTableId;
    if (orderType === 'dine-in' && !finalTableId) { setShowTableModal(true); return; }
    if (newItemsOnly.length === 0) return;

    setIsSending(true);
    try {
      // It may be paid with the answer lost: sending now could cook and bill the same order twice.
      // One whose window never opened cannot be, so that one does not hold up sending offline.
      if (heldLeft.current && heldLeft.current === closedId.current && !await dropHeld(heldLeft.current)) return;
      const tableObj = tables.find(t => t.id === finalTableId);

      const result = await OrderController.submitOrder({
        branchId: currentUser.branchId,
        orderType,
        table: orderType === 'dine-in' && tableObj ? { id: tableObj.id, number: tableObj.number } : null,
        existingOrderId: addToOrderId ?? tableObj?.currentOrderId,
        items: sendItems(),
        addedBy: currentUser.id,
        addedByName: currentUser.name,
        waiterId: currentUser.id,
        customerName: orderType === 'takeaway' ? customerName : undefined,
        existingBill: addToOrder ? { billNumber: addToOrder.billNumber, customerName: addToOrder.customerName } : undefined,
      });

      if (!result.success) {
        // The server refuses items on a bill that is no longer open (submit_order_items).
        if (addToOrderId && /not open|not found/i.test(result.error ?? '')) {
          toast.error(takeawayAddOnBlock(undefined, true)!);
          navigate('/tables');
          return;
        }
        toast.error('Failed to send order: ' + result.error);
        return;
      }

      // Sent items leave the cart now, so a second tap during the animation cannot send them again.
      setCartItems(prev => prev.filter(i => i.source !== 'new'));
      if (heldLeft.current) void dropHeld(heldLeft.current);   // sent after all: not also left waiting for payment
      setShowSuccess(true);
      setTimeout(finishSent, 2000);
    } finally {
      setIsSending(false);
    }
  };

  const payNowButton = canPayNow && (
    <button onClick={handlePayNow} disabled={isSending || newItemsOnly.length === 0} className="shrink-0 px-4 rounded-[20px] border-2 border-orange-700 bg-white text-orange-700 font-black text-xs uppercase tracking-wider whitespace-nowrap transition-all active:scale-[0.98] disabled:border-gray-300 disabled:text-gray-600">
      Pay now
    </button>
  );

  return (
    // h-full, not 100dvh: this screen sits inside Layout, whose top bar would otherwise push the cart button off-screen.
    <div className="flex h-full min-h-0 w-full bg-[#EAEEF3] overflow-hidden relative">

      {/* Pilot takeaway: a cart change while it is being saved would be missing from the bill, then cleared with it. */}
      {isSending && canPayNow && <div className="absolute inset-0 z-[90] cursor-wait" />}

      {/* ─── SUCCESS NOTIFICATION ─── */}
      {showSuccess && (
        <div className="fixed inset-0 z-[200] flex items-center justify-center bg-white/10 backdrop-blur-[2px] animate-in fade-in duration-300">
          <div className="bg-orange-700 text-white px-8 py-8 sm:px-12 sm:py-10 rounded-[40px] shadow-2xl flex flex-col items-center gap-4 border-4 border-white animate-in zoom-in">
            <div className="bg-white rounded-full p-4"><CheckCircle2 className="size-12 sm:size-14 text-orange-500" strokeWidth={3} /></div>
            <div className="text-center font-black uppercase tracking-tighter"><h2 className="text-2xl sm:text-3xl leading-none">Order Sent</h2><p className="text-orange-100 text-xs mt-1">Kitchen notified</p></div>
          </div>
        </div>
      )}

      {/* ═══════════════════════════════════════════════════════
          MOBILE LAYOUT  (hidden on lg+)
          Two full-screen panels toggled by mobileView state
      ════════════════════════════════════════════════════════ */}

      {/* ── MOBILE: MENU PANEL ── */}
      <div className={`lg:hidden absolute inset-0 flex flex-col bg-[#EAEEF3] transition-transform duration-300 ${mobileView === 'menu' ? 'translate-x-0' : '-translate-x-full'}`}>
        {/* Top bar */}
        {/* Phones: buttons on row 1, search on its own row; sm+: one row. */}
        <div className="bg-white px-3 py-2.5 flex flex-wrap sm:flex-nowrap items-center gap-2 shadow-sm border-b shrink-0">
          <div className="relative flex-1 min-w-0 basis-full sm:basis-0 order-last sm:order-none">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-gray-400" />
            <input type="text" placeholder="Search menu..." className="w-full pl-9 pr-3 py-2.5 bg-gray-100 rounded-xl text-sm focus:outline-none ring-1 ring-gray-200" value={searchQuery} onChange={e => setSearchQuery(e.target.value)} />
          </div>
          {currentUser.role === 'swaiter' && <SwaiterOptions compact user={currentUser} />}
          {takeawayOnly ? (
            <button onClick={() => navigate('/tables')} className="flex items-center gap-1.5 min-h-11 bg-white border px-3 py-2.5 rounded-xl text-xs font-black text-gray-700 shadow-sm whitespace-nowrap">
              <ArrowLeft className="size-3.5 text-orange-500" /> Tables
            </button>
          ) : (
            <>
              <button onClick={() => setShowTableOverlay(true)} className="flex items-center gap-1.5 min-h-11 bg-white border px-3 py-2.5 rounded-xl text-xs font-black text-gray-700 shadow-sm whitespace-nowrap">
                <Layers className="size-3.5 text-orange-500" /> Open tables ({activeTables.length})
              </button>
              {canViewTables && (
                <button onClick={goToTables} className="flex items-center gap-1.5 min-h-11 bg-white border px-3 py-2.5 rounded-xl text-xs font-black text-gray-700 shadow-sm whitespace-nowrap">
                  <LayoutGrid className="size-3.5 text-orange-500" /> Tables
                </button>
              )}
            </>
          )}
          <div className="text-right border-l pl-2.5 border-gray-100 ml-auto min-w-0 max-w-[40%] sm:max-w-[10rem]">
            <p className="text-xs font-bold text-orange-500 uppercase tracking-widest leading-none mb-0.5">{takeawayOnly ? 'Takeaway' : 'Waiter'}</p>
            <p dir="auto" className="text-xs font-black text-gray-900 leading-none truncate">{currentUser.name}</p>
          </div>
        </div>

        {/* Products grid */}
        <div className="flex-1 min-h-0 overflow-y-auto p-3 custom-scrollbar">
          <div className={`grid ${MENU_GRID} gap-2.5`}>
            {menu.items.map(p => {
              const isAvailable = (p.kitchenStatus || 'available') === 'available' && (p.availabilityStatus || 'available') === 'available' && !(pilot && isSoldOut(p));
              return (
                <div
                  key={p.id}
                  style={menu.style(p.id)}
                  onClick={() => { if (isAvailable) { addToCart(p); } }}
                  className={`rounded-[20px] shadow-sm transition-all border-2 active:scale-95 flex flex-col min-w-0 min-h-[100px] ${
                    isAvailable ? 'bg-white border-transparent cursor-pointer' : 'bg-red-50 border-red-200 cursor-not-allowed opacity-60'
                  }`}
                >
                  {p.image && <ProductImage src={p.image} name={p.name} className="w-full aspect-[16/10] rounded-t-[18px]" />}
                  <div className="p-3 flex flex-col flex-1 justify-between gap-2 relative">
                    {!isAvailable && (
                      <div className="absolute inset-0 flex items-center justify-center z-10 rounded-[20px] bg-red-50/80">
                        <span className="bg-red-600 text-white px-2 py-1 rounded-lg text-xs font-black uppercase tracking-widest shadow-lg">N/A</span>
                      </div>
                    )}
                    <h3 dir="auto" className={`text-sm font-bold leading-snug break-words line-clamp-3 ${isAvailable ? 'text-gray-800' : 'text-red-400'}`}>{p.name}</h3>
                    <div className="mt-auto flex items-center justify-between gap-1">
                      <span className={`text-sm font-black whitespace-nowrap ${isAvailable ? 'text-orange-600' : 'text-red-400'}`}>{fmt(p.price)}</span>
                      {isAvailable && <div className="bg-orange-700 text-white p-1.5 rounded-lg shrink-0"><Plus className="size-3.5" strokeWidth={4} /></div>}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Order bar: in the column (not floating), so it never covers a card's price or + ; always there, so an empty cart can still open the order panel */}
        <button
          onClick={() => setMobileView('cart')}
          className={`shrink-0 w-full min-h-12 flex items-center justify-between gap-3 px-4 py-3 text-sm font-bold ${cartItems.length ? 'bg-orange-700 hover:bg-orange-800 active:bg-orange-800 text-white' : 'bg-gray-100 border-t text-gray-700 hover:bg-gray-200'}`}
        >
          <span className="flex items-center gap-2 min-w-0">
            <ShoppingCart className="size-5 shrink-0" aria-hidden="true" />
            <span className="truncate">{cartItems.length ? <>{newCount > 0 && `${newCount} new · `}Total {fmt(cartTotal)}</> : 'No items'}</span>
          </span>
          <span className="shrink-0 font-black">View order</span>
        </button>

        {/* Category tabs */}
        <div className="bg-white border-t px-2 py-2 flex gap-2 overflow-x-auto no-scrollbar shrink-0">
          {sortedCategories.map(cat => (
            <button key={cat.id} dir="auto" onClick={() => setSelectedCategory(cat.id)} className={`shrink-0 min-h-11 px-5 py-3 rounded-[16px] font-bold whitespace-nowrap transition-all text-sm shadow-sm ${selectedCategory === cat.id ? 'bg-orange-700 text-white shadow-orange-200 -translate-y-0.5' : 'bg-gray-100 text-gray-500'}`}>{cat.name}</button>
          ))}
        </div>

      </div>

      {/* ── MOBILE: CART PANEL ── */}
      <div className={`lg:hidden absolute inset-0 flex flex-col bg-white transition-transform duration-300 ${mobileView === 'cart' ? 'translate-x-0' : 'translate-x-full'}`}>
        {/* Orange header with order type + back button */}
        <div className="bg-orange-700 p-3 relative shrink-0">
          <div className="flex items-center gap-2 mb-2.5">
            <button onClick={() => setMobileView('menu')} aria-label="Back to menu" className="bg-white/20 text-white size-11 shrink-0 flex items-center justify-center rounded-xl hover:bg-white/30 transition-all">
              <svg xmlns="http://www.w3.org/2000/svg" className="size-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={3}><path strokeLinecap="round" strokeLinejoin="round" d="M15 19l-7-7 7-7" /></svg>
            </button>
            <span className="text-white font-black text-sm uppercase tracking-widest flex-1 min-w-0">Order</span>
            {selectedTable && <span className="text-white font-black italic text-base uppercase opacity-90 whitespace-nowrap">Table {selectedTable.number}</span>}
            {selectedTableId && <button onClick={() => setSelectedTableId(null)} aria-label="Clear table" className="bg-white/20 text-white size-11 shrink-0 flex items-center justify-center rounded-xl hover:bg-white/30 transition-all"><X className="size-4" strokeWidth={3} /></button>}
          </div>
          {takeawayOnly ? (
            <div className="flex items-center justify-center gap-2 bg-white text-orange-600 px-3 py-3.5 rounded-[18px] shadow-xl font-black text-xs uppercase tracking-widest">
              <ShoppingBag className="size-4 shrink-0" /> <span dir="auto" className="min-w-0 truncate">{takeawayTitle}</span>
            </div>
          ) : (
            <div className="flex bg-orange-600/30 p-1.5 rounded-[18px] shadow-inner">
              <button onClick={() => { setOrderType('dine-in'); setSelectedTableId(null); }} className={`flex-1 flex items-center justify-center gap-2 py-3.5 [@media(max-height:500px)]:py-2.5 rounded-2xl font-black text-sm uppercase tracking-widest transition-all ${orderType === 'dine-in' ? 'bg-white text-orange-600 shadow-xl' : 'text-white/70'}`}><Utensils className="size-4" /> Dine-In</button>
              <button onClick={() => { setOrderType('takeaway'); setSelectedTableId(null); }} className={`flex-1 flex items-center justify-center gap-2 py-3.5 [@media(max-height:500px)]:py-2.5 rounded-2xl font-black text-sm uppercase tracking-widest transition-all ${orderType === 'takeaway' ? 'bg-white text-orange-600 shadow-xl' : 'text-white/70'}`}><ShoppingBag className="size-4" /> Take-Away</button>
            </div>
          )}
        </div>

        {/* Cart items */}
        <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-5 custom-scrollbar">
          {existingItemsOnly.length > 0 && (
            <div className="space-y-2.5">
              <p className="field-label uppercase px-1 italic">Bill History</p>
              {existingItemsOnly.map(item => (
                <div key={item.id} className="bg-gray-50/80 rounded-2xl p-4 border border-dashed border-gray-200 flex items-center gap-3 opacity-60">
                  <div className="flex-1 min-w-0">
                    <h4 dir="auto" className="font-bold text-gray-800 text-sm leading-tight break-words">{item.productName}{takeawaySuffix(item)}</h4>
                    <p className="field-label mt-0.5 uppercase">Status: {item.status}</p>
                  </div>
                  <div className="bg-gray-200 text-gray-600 px-3 py-1.5 rounded-xl text-xs font-black shrink-0">×{item.quantity}</div>
                </div>
              ))}
            </div>
          )}
          <div className="space-y-2.5">
            <p className="text-xs font-black text-orange-500 uppercase tracking-[0.2em] px-1 italic">New Selection</p>
            {newItemsOnly.length === 0
              ? <div className="h-44 border-4 border-dashed border-gray-100 rounded-[32px] flex flex-col items-center justify-center text-gray-500"><ShoppingCart className="size-10 mb-2 opacity-10" /><span className="text-xs font-bold uppercase tracking-widest">Cart Empty</span></div>
              : newItemsOnly.map(item => (
                  <div key={item.id} className="bg-orange-50/50 rounded-2xl p-3 min-[360px]:p-4 border border-orange-100 shadow-sm space-y-2">
                    <div className="flex items-center gap-2 min-[360px]:gap-3">
                      <div className="flex-1 min-w-0"><h4 dir="auto" className="font-bold text-gray-800 text-sm leading-tight break-words">{item.productName}</h4>{!!item.modifiers?.length && <p dir="auto" className="text-xs text-gray-500 break-words">{choicesText(item.modifiers)}</p>}{orderType === 'dine-in' && !!item.takeawayQty && <p className="text-xs font-bold text-orange-600">Takeaway: {Math.min(item.takeawayQty, item.quantity)} of {item.quantity}</p>}<p className="text-orange-600 font-black text-xs mt-0.5 whitespace-nowrap">{fmt(item.price)}</p></div>
                      <button onClick={() => setCartItems(prev => prev.filter(i => i.id !== item.id))} aria-label="Remove item" title="Remove (not sent)" className="size-11 shrink-0 flex items-center justify-center rounded-xl bg-red-50 text-red-500 hover:bg-red-100"><Trash2 className="size-4" /></button>
                      <div className="flex items-center shrink-0 bg-white rounded-xl border-2 border-orange-100 p-0.5 gap-0.5 shadow-sm">
                        <button onClick={() => setCartItems(prev => prev.map(i => i.id === item.id ? {...i, quantity: Math.max(0, i.quantity - 1), takeawayQty: Math.min(i.takeawayQty ?? 0, i.quantity - 1)} : i).filter(i => i.quantity > 0))} aria-label="Decrease quantity" className="size-11 flex items-center justify-center text-orange-500 hover:bg-orange-50 rounded-lg"><Minus className="size-4" strokeWidth={3} /></button>
                        <span className="font-black text-gray-900 min-w-5 text-center text-sm">{item.quantity}</span>
                        <button onClick={() => setCartItems(prev => prev.map(i => i.id === item.id ? {...i, quantity: i.quantity + 1} : i))} aria-label="Increase quantity" className="size-11 flex items-center justify-center text-orange-500 hover:bg-orange-50 rounded-lg"><Plus className="size-4" strokeWidth={3} /></button>
                      </div>
                    </div>
                    <button onClick={() => setExpandedNotes(expandedNotes === item.id ? null : item.id)} className="text-sm font-semibold tracking-wide text-gray-600 flex items-center gap-1 min-h-9 uppercase">
                      <ChevronDown className={`size-3 transition-transform ${expandedNotes === item.id ? 'rotate-180' : ''}`} /> {item.notes ? 'Edit note' : 'Add note'}{orderType === 'dine-in' ? ' / Takeaway' : ''}
                    </button>
                    {expandedNotes === item.id && (
                      <textarea value={item.notes ?? ''} onChange={e => setCartItems(prev => prev.map(i => i.id === item.id ? { ...i, notes: e.target.value } : i))} placeholder="e.g. No onions, extra spicy…" rows={2} className="w-full text-xs bg-white border border-orange-200 rounded-xl p-2.5 resize-none outline-none focus:ring-2 focus:ring-ring" />
                    )}
                    {expandedNotes === item.id && orderType === 'dine-in' && (
                      <TakeawayControl quantity={item.quantity} value={item.takeawayQty} onChange={t => setCartItems(prev => prev.map(i => i.id === item.id ? { ...i, takeawayQty: t } : i))} />
                    )}
                  </div>
                ))
            }
          </div>
        </div>

        {/* Total + CTA */}
        <div className="p-4 border-t bg-gray-50 pb-4 shrink-0 [@media(max-height:500px)]:py-2">
          <div className="flex justify-between items-end gap-2 mb-4 [@media(max-height:500px)]:mb-2">
            <span className="text-gray-600 font-black text-xs uppercase tracking-[0.2em] italic">Total Due</span>
            <span className="text-2xl font-black text-gray-900 tracking-tighter whitespace-nowrap">{fmt(cartTotal)}</span>
          </div>
          {orderType === 'takeaway' && !addToOrderId && (
            <div className="mb-3">
              <label htmlFor="takeaway-name-mobile" className="field-label block uppercase mb-1">Customer name (optional)</label>
              <input id="takeaway-name-mobile" type="text" dir="auto" maxLength={40} autoComplete="off" value={customerName} onChange={e => setCustomerName(e.target.value)} className="w-full min-h-11 px-3 py-2.5 bg-white border border-input rounded-xl text-sm outline-none focus:ring-2 focus:ring-ring" />
            </div>
          )}
          <div className="flex gap-2">
            <button onClick={() => handleSendToKitchen()} disabled={isSending || newItemsOnly.length === 0} className={`w-full font-black py-4 [@media(max-height:500px)]:py-3 rounded-[20px] shadow-xl transition-all uppercase ${canPayNow ? 'min-w-0 tracking-wider' : 'tracking-[0.2em]'} text-xs flex items-center justify-center gap-2 ${newItemsOnly.length > 0 ? 'bg-orange-700 text-white shadow-orange-200 active:scale-[0.98]' : 'bg-gray-200 text-gray-600'}`}>
              <ShoppingBag className="size-5" /> {isSending ? 'Sending...' : (orderType === 'takeaway' ? sendLabel : (selectedTableId ? 'Confirm Order' : 'Choose Table'))}
            </button>
            {payNowButton}
          </div>
        </div>
      </div>

      {/* ═══════════════════════════════════════════════════════
          DESKTOP LAYOUT  (hidden below lg)
      ════════════════════════════════════════════════════════ */}

      {/* ── DESKTOP: LEFT MENU SECTION ── */}
      <div className="hidden lg:flex flex-1 flex-col min-w-0">
        <div className="bg-white p-4 flex flex-wrap items-center justify-between gap-3 shadow-sm border-b shrink-0">
          <div className="relative flex-1 min-w-[12rem] max-w-96">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-gray-400" />
            <input type="text" placeholder="Search menu..." className="w-full pl-10 pr-4 py-3 bg-gray-100 rounded-2xl text-sm focus:outline-none ring-1 ring-gray-200" value={searchQuery} onChange={e => setSearchQuery(e.target.value)} />
          </div>
          <div className="flex flex-wrap items-center justify-end gap-3 min-w-0">
            {currentUser.role === 'swaiter' && <SwaiterOptions user={currentUser} />}
            {takeawayOnly ? (
              <button onClick={() => navigate('/tables')} className="flex items-center gap-2 min-h-11 whitespace-nowrap bg-white border px-5 py-2.5 rounded-2xl text-sm font-black text-gray-700 hover:bg-gray-50 transition-all shadow-sm">
                <ArrowLeft className="size-4 text-orange-500" /> Back to Tables
              </button>
            ) : (
              <>
                <button onClick={() => setShowTableOverlay(true)} className="flex items-center gap-2 min-h-11 whitespace-nowrap bg-white border px-5 py-2.5 rounded-2xl text-sm font-black text-gray-700 hover:bg-gray-50 transition-all shadow-sm">
                  <Layers className="size-4 text-orange-500" /> Active Tables ({activeTables.length})
                </button>
                {canViewTables && (
                  <button onClick={goToTables} className="flex items-center gap-2 min-h-11 whitespace-nowrap bg-white border px-5 py-2.5 rounded-2xl text-sm font-black text-gray-700 hover:bg-gray-50 transition-all shadow-sm">
                    <LayoutGrid className="size-4 text-orange-500" /> Tables Screen
                  </button>
                )}
              </>
            )}
            <div className="text-right ml-1 border-l pl-4 border-gray-100 min-w-0 max-w-[12rem]">
              <p className="text-xs font-bold text-orange-500 uppercase tracking-widest leading-none mb-1">{takeawayOnly ? 'Takeaway' : 'Waiter'}</p>
              <p dir="auto" className="text-sm font-black text-gray-900 leading-none truncate">{currentUser.name}</p>
            </div>
          </div>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto p-4 custom-scrollbar">
          <div className={`grid ${MENU_GRID} gap-3`}>
            {menu.items.map(p => {
              const isAvailable = (p.kitchenStatus || 'available') === 'available' && (p.availabilityStatus || 'available') === 'available' && !(pilot && isSoldOut(p));
              return (
                <div
                  key={p.id}
                  style={menu.style(p.id)}
                  onClick={() => isAvailable && addToCart(p)}
                  className={`rounded-[24px] shadow-sm transition-all border-2 active:scale-95 group flex flex-col min-w-0 min-h-[120px] ${
                    isAvailable ? 'bg-white border-transparent hover:shadow-md cursor-pointer' : 'bg-red-50 border-red-200 cursor-not-allowed opacity-60'
                  }`}
                >
                  {p.image && <ProductImage src={p.image} name={p.name} className="w-full aspect-[16/10] rounded-t-[22px]" />}
                  <div className="p-4 flex flex-col flex-1 justify-between gap-3 relative">
                    {!isAvailable && (
                      <div className="absolute inset-0 flex items-center justify-center z-10">
                        <span className="bg-red-600 text-white px-3 py-1 rounded-lg text-xs font-black uppercase tracking-widest shadow-lg">Not Available</span>
                      </div>
                    )}
                    <h3 dir="auto" className={`text-sm font-bold leading-snug tracking-tight break-words line-clamp-3 ${isAvailable ? 'text-gray-800' : 'text-red-400'}`}>{p.name}</h3>
                    <div className="mt-auto flex items-center justify-between gap-2">
                      <span className={`font-black whitespace-nowrap ${isAvailable ? 'text-orange-600' : 'text-red-400'}`}>{fmt(p.price)}</span>
                      {isAvailable && <div className="bg-orange-700 text-white p-2 rounded-xl shrink-0"><Plus className="size-4" strokeWidth={4} /></div>}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        <div className="bg-white border-t p-3 flex gap-2 overflow-x-auto no-scrollbar shrink-0">
          {sortedCategories.map(cat => (
            <button key={cat.id} dir="auto" onClick={() => setSelectedCategory(cat.id)} className={`shrink-0 px-6 xl:px-10 py-5 [@media(max-height:700px)]:py-3.5 rounded-[22px] font-bold whitespace-nowrap transition-all text-sm shadow-sm ${selectedCategory === cat.id ? 'bg-orange-700 text-white shadow-orange-200 -translate-y-1' : 'bg-gray-100 text-gray-500'}`}>{cat.name}</button>
          ))}
        </div>
      </div>

      {/* ── DESKTOP: RIGHT SIDEBAR ── */}
      <aside className="hidden lg:flex w-[340px] xl:w-[400px] shrink-0 min-h-0 bg-white border-l flex-col shadow-2xl z-10">
        <div className="p-5 bg-orange-700 relative shrink-0">
          {takeawayOnly ? (
            <div className="flex items-center justify-center gap-2 bg-white text-orange-600 px-3 py-4 rounded-[22px] shadow-xl font-black text-xs uppercase tracking-widest">
              <ShoppingBag className="size-4 shrink-0" /> <span dir="auto" className="min-w-0 truncate">{takeawayTitle}</span>
            </div>
          ) : (
            <div className="flex bg-orange-600/30 p-1.5 rounded-[22px] relative shadow-inner">
              <button onClick={() => { setOrderType('dine-in'); setSelectedTableId(null); }} className={`flex-1 flex items-center justify-center gap-2 py-4 rounded-2xl font-black text-sm uppercase tracking-widest transition-all ${orderType === 'dine-in' ? 'bg-white text-orange-600 shadow-xl' : 'text-white/70'}`}><Utensils className="size-4" /> Dine-In</button>
              <button onClick={() => { setOrderType('takeaway'); setSelectedTableId(null); }} className={`flex-1 flex items-center justify-center gap-2 py-4 rounded-2xl font-black text-sm uppercase tracking-widest transition-all ${orderType === 'takeaway' ? 'bg-white text-orange-600 shadow-xl' : 'text-white/70'}`}><ShoppingBag className="size-4" /> Take-Away</button>
              {selectedTableId && (
                <button onClick={() => setSelectedTableId(null)} className="absolute -right-2 -top-2 bg-white text-orange-600 p-2 rounded-full shadow-2xl border-2 border-orange-100 hover:scale-110 transition-all"><X className="size-4" strokeWidth={4} /></button>
              )}
            </div>
          )}
          {selectedTable && (
            <div className="mt-4 text-center"><span className="text-white font-black italic tracking-tighter text-2xl uppercase opacity-90">Table {selectedTable.number}</span></div>
          )}
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto p-5 space-y-6 custom-scrollbar">
          {existingItemsOnly.length > 0 && (
            <div className="space-y-3">
              <p className="field-label uppercase px-2 italic">Bill History</p>
              {existingItemsOnly.map(item => (
                <div key={item.id} className="bg-gray-50/80 rounded-3xl p-5 border border-dashed border-gray-200 flex items-center gap-4 opacity-60">
                  <div className="flex-1 min-w-0">
                    <h4 dir="auto" className="font-bold text-gray-800 text-sm leading-tight break-words">{item.productName}{takeawaySuffix(item)}</h4>
                    <p className="field-label mt-1 uppercase">Status: {item.status}</p>
                  </div>
                  <div className="bg-gray-200 text-gray-600 px-3 py-1.5 rounded-xl text-xs font-black shrink-0">×{item.quantity}</div>
                </div>
              ))}
            </div>
          )}
          <div className="space-y-3">
            <p className="text-xs font-black text-orange-500 uppercase tracking-[0.2em] px-2 italic">New Selection</p>
            {newItemsOnly.length === 0
              ? <div className="h-48 border-4 border-dashed border-gray-50 rounded-[40px] flex flex-col items-center justify-center text-gray-500 italic"><ShoppingCart className="size-12 mb-3 opacity-10" /><span className="text-sm font-bold uppercase tracking-widest tracking-tighter">Cart Empty</span></div>
              : newItemsOnly.map(item => (
                  <div key={item.id} className="bg-orange-50/50 rounded-3xl p-4 xl:p-5 border border-orange-100 animate-in slide-in-from-right-4 shadow-sm space-y-2">
                    <div className="flex items-center gap-3">
                      <div className="flex-1 min-w-0"><h4 dir="auto" className="font-bold text-gray-800 text-sm leading-tight break-words">{item.productName}</h4>{!!item.modifiers?.length && <p dir="auto" className="text-xs text-gray-500 break-words">{choicesText(item.modifiers)}</p>}{orderType === 'dine-in' && !!item.takeawayQty && <p className="text-xs font-bold text-orange-600">Takeaway: {Math.min(item.takeawayQty, item.quantity)} of {item.quantity}</p>}<p className="text-orange-600 font-black text-xs mt-1 whitespace-nowrap">{fmt(item.price)}</p></div>
                      <button onClick={() => setCartItems(prev => prev.filter(i => i.id !== item.id))} aria-label="Remove item" title="Remove (not sent)" className="size-11 shrink-0 flex items-center justify-center rounded-xl bg-red-50 text-red-500 hover:bg-red-100"><Trash2 className="size-4" /></button>
                      <div className="flex items-center shrink-0 bg-white rounded-2xl border-2 border-orange-100 p-0.5 gap-1 shadow-sm">
                        <button onClick={() => setCartItems(prev => prev.map(i => i.id === item.id ? {...i, quantity: Math.max(0, i.quantity - 1), takeawayQty: Math.min(i.takeawayQty ?? 0, i.quantity - 1)} : i).filter(i => i.quantity > 0))} aria-label="Decrease quantity" className="size-11 flex items-center justify-center text-orange-500 hover:bg-orange-50 rounded-lg"><Minus className="size-4" strokeWidth={3} /></button>
                        <span className="font-black text-gray-900 min-w-5 text-center text-sm">{item.quantity}</span>
                        <button onClick={() => setCartItems(prev => prev.map(i => i.id === item.id ? {...i, quantity: i.quantity + 1} : i))} aria-label="Increase quantity" className="size-11 flex items-center justify-center text-orange-500 hover:bg-orange-50 rounded-lg"><Plus className="size-4" strokeWidth={3} /></button>
                      </div>
                    </div>
                    <button onClick={() => setExpandedNotes(expandedNotes === item.id ? null : item.id)} className="text-sm font-semibold tracking-wide text-gray-600 flex items-center gap-1 min-h-9 uppercase">
                      <ChevronDown className={`size-3 transition-transform ${expandedNotes === item.id ? 'rotate-180' : ''}`} /> {item.notes ? 'Edit note' : 'Add note'}{orderType === 'dine-in' ? ' / Takeaway' : ''}
                    </button>
                    {expandedNotes === item.id && (
                      <textarea value={item.notes ?? ''} onChange={e => setCartItems(prev => prev.map(i => i.id === item.id ? { ...i, notes: e.target.value } : i))} placeholder="e.g. No onions, extra spicy…" rows={2} className="w-full text-xs bg-white border border-orange-200 rounded-xl p-2.5 resize-none outline-none focus:ring-2 focus:ring-ring" />
                    )}
                    {expandedNotes === item.id && orderType === 'dine-in' && (
                      <TakeawayControl quantity={item.quantity} value={item.takeawayQty} onChange={t => setCartItems(prev => prev.map(i => i.id === item.id ? { ...i, takeawayQty: t } : i))} />
                    )}
                  </div>
                ))
            }
          </div>
        </div>

        <div className="p-5 xl:p-8 border-t bg-gray-50 shrink-0">
          <div className="flex justify-between items-end gap-2 mb-6 [@media(max-height:700px)]:mb-3"><span className="text-gray-600 font-black text-xs uppercase tracking-[0.2em] italic leading-none">Total Due</span><span className="text-3xl font-black text-gray-900 leading-none tracking-tighter whitespace-nowrap">{fmt(cartTotal)}</span></div>
          {orderType === 'takeaway' && !addToOrderId && (
            <div className="mb-3">
              <label htmlFor="takeaway-name-desktop" className="field-label block uppercase mb-1">Customer name (optional)</label>
              <input id="takeaway-name-desktop" type="text" dir="auto" maxLength={40} autoComplete="off" value={customerName} onChange={e => setCustomerName(e.target.value)} className="w-full min-h-11 px-3 py-2.5 bg-white border border-input rounded-xl text-sm outline-none focus:ring-2 focus:ring-ring" />
            </div>
          )}
          <div className="flex gap-2">
            <button onClick={() => handleSendToKitchen()} disabled={isSending || newItemsOnly.length === 0} className={`w-full font-black py-5 rounded-[24px] shadow-2xl transition-all uppercase ${canPayNow ? 'min-w-0 tracking-wider' : 'tracking-[0.2em]'} text-xs flex items-center justify-center gap-3 ${newItemsOnly.length > 0 ? 'bg-orange-700 text-white hover:scale-[1.02] shadow-orange-200' : 'bg-gray-200 text-gray-600'}`}>
              <ShoppingBag className="size-5" /> {isSending ? 'Sending...' : (orderType === 'takeaway' ? sendLabel : (selectedTableId ? 'Confirm Order' : 'Choose Table'))}
            </button>
            {payNowButton}
          </div>
        </div>
      </aside>

      {/* ─── MODALS (shared by both layouts) ─── */}
      {!takeawayOnly && showTableModal && (
        <div className="fixed inset-0 z-[101] bg-black/70 backdrop-blur-xl flex items-center justify-center p-4 sm:p-6">
          <div className="bg-white rounded-[32px] sm:rounded-[55px] w-full max-w-4xl p-5 sm:p-12 shadow-2xl flex flex-col max-h-[90dvh]">
            <div className="flex justify-between items-center gap-3 mb-5 sm:mb-10 shrink-0">
              <h2 className="text-2xl min-[400px]:text-3xl sm:text-5xl font-black text-gray-900 tracking-tighter uppercase italic leading-none min-w-0">Select Table</h2>
              <button onClick={() => setShowTableModal(false)} aria-label="Close" className="bg-gray-100 p-3 sm:p-4 rounded-full hover:bg-gray-200 shrink-0"><X className="size-7 sm:size-10 text-gray-400" /></button>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3 sm:gap-8 min-h-0 overflow-y-auto custom-scrollbar pr-2">
              {availableTables.map(t => (
                <button key={t.id} onClick={() => { handleSendToKitchen(t.id); setShowTableModal(false); }} className="p-4 sm:p-10 min-w-0 rounded-[28px] sm:rounded-[45px] border-4 border-emerald-50 bg-emerald-50/30 text-left hover:border-emerald-500 hover:bg-white transition-all shadow-sm active:scale-95">
                  <p className="text-3xl sm:text-4xl font-black text-gray-900 italic leading-none tracking-tighter mb-1 truncate">T-{t.number}</p>
                  <p className="text-xs font-black text-emerald-600 opacity-60 uppercase tracking-widest">Available</p>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {!takeawayOnly && showTableOverlay && (
        <div className="fixed inset-0 z-[100] bg-black/70 backdrop-blur-xl flex items-center justify-center p-4 sm:p-6 animate-in fade-in duration-300">
          <div className="bg-white rounded-[32px] sm:rounded-[55px] w-full max-w-4xl p-5 sm:p-12 shadow-2xl flex flex-col max-h-[90dvh]">
            <div className="flex justify-between items-center gap-3 mb-5 sm:mb-10 shrink-0">
              <div className="min-w-0">
                <h2 className="text-2xl min-[400px]:text-3xl sm:text-5xl font-black text-gray-900 tracking-tighter uppercase italic leading-none">Active Tables</h2>
                <p className="text-gray-600 font-bold uppercase text-xs tracking-[0.3em] mt-2 ml-1">Current Open Bills</p>
              </div>
              <button onClick={() => setShowTableOverlay(false)} aria-label="Close" className="bg-gray-100 p-3 sm:p-4 rounded-full hover:bg-gray-200 shrink-0"><X className="size-7 sm:size-10 text-gray-400" /></button>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3 sm:gap-8 min-h-0 overflow-y-auto custom-scrollbar pr-2">
              {activeTables.map(t => (
                <button key={t.id} onClick={() => { setSelectedTableId(t.id); setOrderType('dine-in'); setShowTableOverlay(false); setMobileView('cart'); }} className="p-4 sm:p-10 min-w-0 rounded-[28px] sm:rounded-[45px] border-4 border-orange-50 bg-orange-50/50 text-left hover:border-orange-500 hover:bg-white transition-all group active:scale-95">
                  <div className="flex items-center justify-between gap-1 mb-4 sm:mb-6"><Utensils className="size-5 sm:size-7 shrink-0 text-orange-500 opacity-40 group-hover:opacity-100" /><span className="bg-orange-700 text-white text-xs px-2.5 py-1 rounded-full font-black tracking-widest uppercase">Ordered</span></div>
                  <p className="text-3xl sm:text-4xl font-black text-gray-800 italic group-hover:text-orange-600 transition-colors leading-none tracking-tighter truncate">T-{t.number}</p>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      <style>{`.no-scrollbar::-webkit-scrollbar { display: none; } .custom-scrollbar::-webkit-scrollbar { width: 4px; } .custom-scrollbar::-webkit-scrollbar-thumb { background: #F97316; border-radius: 10px; } .pb-safe { padding-bottom: max(1rem, env(safe-area-inset-bottom)); }`}</style>

      {picking && (
        <ModifierPickerModal
          productName={picking.name}
          groups={modifierMap[picking.id] ?? []}
          onConfirm={(sel, extra) => addWithModifiers(picking, sel, extra)}
          onClose={() => setPicking(null)}
        />
      )}

      {payOrder && (
        <PaymentModal
          isOpen
          order={payOrder}
          currentUser={currentUser}
          onClose={closePayNow}
          // The window stays for its print prompt and closes through onClose.
          onPaid={onPayNowPaid}
        />
      )}
    </div>
  );
}