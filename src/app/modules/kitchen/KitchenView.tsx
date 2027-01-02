import { useState, useEffect, useMemo, useRef, useReducer } from 'react';
import { useOrders } from '../../context/OrdersContext';
import { supabase } from '../../../lib/supabase';
import { usePOS } from '../../context/POSContext';
import { useBranch } from '../../context/BranchContext';
import { CheckCircle2, Clock4, ChefHat, Bell, Search, Wifi, ShoppingCart } from 'lucide-react';
import { toast } from 'sonner';
import { IngredientOrdersTab } from './IngredientOrdersTab';
import { loadStations, type Product } from '../../models/types';
import { isSoldOut } from '../../models/businessLogic';
import { shownChoices } from '../../models/modifierLines';
import { formatAge, ticketStart } from './ticketAge';

// Which station's items this screen shows (per device): the kitchen tablet sees only
// kitchen items, a drinks-bar screen only drinks. Matches the product's station.
const STATION_KEY = 'alnawras_kds_station';
const savedStation = () => { try { return localStorage.getItem(STATION_KEY) || 'kitchen'; } catch { return 'kitchen'; } };

type KitchenStatus = 'available' | 'out-of-stock' | 'finished';

const STATUS_FLOW: Record<string, string> = {
  pending: 'ready',
  preparing: 'ready',
  ready: 'served',
};

// White button text only on backgrounds with >= 4.5:1 contrast (emerald-700 / blue-700).
const STATUS_STYLE: Record<string, { badge: string; btn: string; label: string }> = {
  pending:   { badge: 'bg-gray-800 text-amber-400 border-amber-900/50',           btn: 'bg-emerald-700 hover:bg-emerald-800 text-white', label: 'Mark Ready' },
  ready:     { badge: 'bg-emerald-900/30 text-emerald-300 border-emerald-700/50', btn: 'bg-blue-700 hover:bg-blue-800 text-white',       label: 'Mark Served' },
  served:    { badge: 'bg-blue-900/20 text-blue-400 border-blue-900/30',          btn: '',                                               label: 'Done' },
};

export function KitchenView() {
  const { products, currentUser, updateProduct, setProducts, orders: allOrders, setOrders } = usePOS();
  // A Pay now bill (0090) is not the kitchen's before it is paid: no ticket, no beep.
  const orders = useMemo(() => allOrders.filter(o => !o.kitchenHold), [allOrders]);
  // Kitchen / Juice Bar / Shawarma staff: only their station's inventory (their tickets print).
  const myStation = ({ kitchen: 'kitchen', juice: 'juice', shawarma: 'shawarma' } as Record<string, string>)[currentUser?.role ?? ''];
  // The tickets board: not for station staff (their tickets print), nor when the super admin turned it off for the branch.
  const { hasFeature } = useBranch();
  const showTickets = !myStation && hasFeature('kitchen');
  const [pickedTab, setTab]       = useState<'orders' | 'products' | 'order-request'>(showTickets ? 'orders' : 'products');
  // Branch features load after the first render: never stay on a hidden Tickets tab.
  const tab = pickedTab === 'orders' && !showTickets ? 'products' : pickedTab;
  const [newAlert, setNewAlert]   = useState(false);
  const [inventorySearch, setInventorySearch] = useState('');
  const [pickedStation, setStation] = useState(savedStation);
  const station = myStation ?? pickedStation;
  const stations = useMemo(() => loadStations().filter(s => s.id !== 'cashier'), []);
  const chooseStation = (id: string) => { setStation(id); try { localStorage.setItem(STATION_KEY, id); } catch { /* ignore */ } };
  const forHere = (i: { station?: string }) => station === 'all' || (i.station || 'kitchen') === station;
  const { ordersLoaded, live } = useOrders();
  const [online, setOnline] = useState(navigator.onLine);
  const connected = online && live;
  // Ticket ages ("12m", red after 15 min) must keep counting in a quiet kitchen.
  const [, tick] = useReducer((x: number) => x + 1, 0);
  useEffect(() => { const t = setInterval(tick, 30_000); return () => clearInterval(t); }, []);

  // Tickets come from the shared, realtime-patched order list (RealtimeSyncEngine), so the
  // kitchen screen downloads nothing itself. It used to re-download every open order with
  // all its items on each change plus every 30 s — the largest data user in the app.
  const tickets = useMemo(() => orders
    .filter(o => o.status === 'open')
    .sort((x, y) => new Date(x.createdAt).getTime() - new Date(y.createdAt).getTime())
    .map(o => {
      const shown = (o.items || []).filter(i => i.status !== 'served' && i.status !== 'cancelled' && forHere(i));
      return {
        id: o.id, order_type: o.orderType, table_number: o.tableNumber,
        // The clock follows the newest dish still to cook, so a late add-on is fresh (and can go Late).
        started_at: ticketStart(o.createdAt, shown),
        items: shown.map(i => ({ id: i.id, product_name: i.productName, quantity: i.quantity, status: i.status, notes: i.notes, modifiers: i.modifiers, takeaway: i.takeaway })),
      };
    })
    .filter(o => o.items.length > 0), [orders, station]);

  useEffect(() => {
    const on = () => setOnline(true), off = () => setOnline(false);
    window.addEventListener('online', on); window.addEventListener('offline', off);
    return () => { window.removeEventListener('online', on); window.removeEventListener('offline', off); };
  }, []);

  // New-item and cancelled-item alerts: compare each update with the previous one.
  // The first successful load is what's already there, not new orders.
  const seen = useRef<Map<string, string> | null>(null);
  useEffect(() => {
    if (!ordersLoaded) return;
    const now = new Map<string, string>();
    for (const o of orders) for (const i of o.items || []) now.set(i.id, i.status);
    const prev = seen.current;
    seen.current = now;
    if (!prev) return;
    let added = false;
    for (const o of orders) for (const i of o.items || []) {
      const before = prev.get(i.id);
      if (!forHere(i)) continue;   // drinks don't beep on the kitchen screen
      if (before === undefined && o.status === 'open' && i.status === 'pending') added = true;
      if (i.status === 'cancelled' && before !== undefined && before !== 'cancelled') {
        const label = o.orderType === 'pickup' ? 'Pickup' : o.orderType === 'takeaway' ? 'Takeaway' : `Table ${o.tableNumber ?? '?'}`;
        toast.error(`Item cancelled — ${i.productName} (${label})`, {
          duration: 6000, style: { background: '#dc2626', color: '#fff', fontWeight: 700 },
        });
      }
    }
    if (added && showTickets) {   // no beep without the tickets board (station staff get printed tickets)
      setNewAlert(true);
      new Audio('/notification.mp3').play().catch(() => {});
      setTimeout(() => setNewAlert(false), 5000);
      toast('New order item!', { style: { background: '#f97316', color: '#fff', fontWeight: 700 } });
    }
  }, [orders, ordersLoaded, station]);

  // silent: the ticket's "All ready" shows one toast for all its items instead of one each.
  // 'done' = this screen changed it; 'stale' = another screen already had (nothing changed here).
  const advanceItem = async (itemId: string, currentStatus: string, silent = false): Promise<'done' | 'stale' | 'error'> => {
    const next = STATUS_FLOW[currentStatus];
    if (!next) return 'stale';
    const setStatus = (status: string) => setOrders(prev => prev.map(o => ({
      ...o, items: (o.items || []).map(i => i.id === itemId ? { ...i, status: status as any } : i),
    })));
    setStatus(next);   // shows at once; the realtime update confirms it on every device
    // Status guard: a stale screen must not move a served item back to ready.
    const { data, error } = await supabase.from('order_items').update({ status: next })
      .eq('id', itemId).eq('status', currentStatus).select('id');
    if (error) { setStatus(currentStatus); if (!silent) toast.error('Update failed — check the connection'); return 'error'; }
    if (!data?.length) {
      // Someone else changed it first: show what the database really has.
      const { data: row } = await supabase.from('order_items').select('status').eq('id', itemId).maybeSingle();
      setStatus(row?.status ?? currentStatus);
      if (!silent) toast('Already changed on another screen');
      return 'stale';
    }
    if (next === 'ready' && !silent) toast.success('Item ready for pickup!');
    return 'done';
  };

  const [readying, setReadying] = useState<ReadonlySet<string>>(new Set());
  const markAllReady = async (ticketId: string, items: { id: string; status: string }[]) => {
    setReadying(s => new Set(s).add(ticketId));
    const results = await Promise.all(items.map(i => advanceItem(i.id, i.status, true)));
    setReadying(s => { const n = new Set(s); n.delete(ticketId); return n; });
    const done = results.filter(r => r === 'done').length;
    const failed = results.filter(r => r === 'error').length;
    const items_ = (n: number) => `${n} item${n === 1 ? '' : 's'}`;
    if (failed) toast.error(`${items_(failed)} did not update — check the connection${done ? ` (${items_(done)} marked ready)` : ''}`);
    else if (!done) toast('Nothing changed — already marked on another screen');
    else if (done < items.length) toast.success(`${items_(done)} marked ready — the rest were already changed`);
    else toast.success(`Ticket ready for pickup! (${items_(done)})`);
  };

  const toggleAvailability = async (id: string, isAvailable: boolean) => {
    const newStatus = isAvailable ? 'out-of-stock' : 'available';
    // Optimistic update — both fields so waiter & QR menus reflect change immediately
    setProducts(prev => prev.map(p =>
      p.id === id ? { ...p, kitchenStatus: newStatus as any, availabilityStatus: newStatus as any } : p
    ));
    await updateProduct(id, { availabilityStatus: newStatus as any });
    toast.success(`Product marked as ${isAvailable ? 'unavailable' : 'available'}`);
  };

  const filteredProducts = useMemo(() => {
    const mine = products.filter(forHere);
    if (!inventorySearch.trim()) return mine;
    const q = inventorySearch.toLowerCase();
    return mine.filter(p => p.name.toLowerCase().includes(q) || p.category.toLowerCase().includes(q));
  }, [products, inventorySearch, station]);

  const soldOutHere = (p: Product) => hasFeature('pilot') && isSoldOut(p);
  const availableHere = (p: Product) => (p.kitchenStatus || 'available') === 'available' && !soldOutHere(p);
  const available = filteredProducts.filter(availableHere).length;
  const counts = { available, unavailable: filteredProducts.length - available };

  if (!currentUser) return null;

  return (
    <div className="h-full flex flex-col bg-[#0B0E14] text-white overflow-hidden">

      <header className="shrink-0 min-h-20 bg-[#161B22] border-b border-white/[0.06] px-4 sm:px-8 py-3 flex flex-wrap items-center justify-between gap-3 shadow-2xl z-10">
        <div className="flex items-center gap-3 sm:gap-4 min-w-0">
          <div className="size-10 sm:size-12 shrink-0 bg-orange-700 rounded-2xl flex items-center justify-center shadow-lg shadow-orange-500/25">
            <ChefHat className="size-7 text-white" />
          </div>
          <div className="min-w-0">
            <h1 className="text-xl sm:text-2xl font-black tracking-tighter uppercase italic truncate">
              {myStation ? (stations.find(s => s.id === myStation)?.name ?? myStation) : 'Kitchen Display'}
            </h1>
            <div className="flex flex-wrap items-center gap-x-2 mt-0.5">
              <p className="text-orange-500 text-xs font-bold uppercase tracking-[0.2em]">Live Monitoring</p>
              <span className={`flex items-center gap-1 text-xs font-bold ${connected ? 'text-emerald-400' : 'text-red-400'}`}>
                <Wifi className="size-3" />{connected ? 'Connected' : 'Reconnecting…'}
              </span>
            </div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 sm:gap-4 max-w-full">
          {newAlert && showTickets && (
            <div className="flex items-center gap-2 bg-orange-700 text-white px-4 sm:px-6 py-2.5 rounded-full font-black text-sm whitespace-nowrap motion-safe:animate-bounce shadow-lg shadow-orange-500/30">
              <Bell className="size-4" /> NEW ORDER
            </div>
          )}
          {!myStation && <label className="flex items-center gap-2 text-xs font-black uppercase tracking-widest text-gray-400">
            Station
            <select value={station} onChange={e => chooseStation(e.target.value)} aria-label="Station shown on this screen"
              className="min-h-11 bg-[#0B0E14] border border-white/[0.1] rounded-xl px-3 text-xs font-bold text-white normal-case tracking-normal">
              {stations.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
              <option value="all">All stations</option>
            </select>
          </label>}
          <div className="flex max-w-full overflow-x-auto no-scrollbar bg-[#0B0E14] rounded-2xl p-1.5 border border-white/[0.06]">
            {showTickets && <button onClick={() => setTab('orders')}
              className={`min-h-11 shrink-0 whitespace-nowrap px-3 sm:px-6 py-2.5 rounded-xl text-xs font-black uppercase tracking-widest transition-all ${tab === 'orders' ? 'bg-orange-700 text-white shadow-lg' : 'text-gray-400 hover:text-white'}`}>
              Tickets ({tickets.length})
            </button>}
            <button onClick={() => setTab('products')}
              className={`min-h-11 shrink-0 whitespace-nowrap px-3 sm:px-6 py-2.5 rounded-xl text-xs font-black uppercase tracking-widest transition-all ${tab === 'products' ? 'bg-orange-700 text-white shadow-lg' : 'text-gray-400 hover:text-white'}`}>
              Inventory
            </button>
            <button onClick={() => setTab('order-request')}
              className={`flex items-center gap-1.5 min-h-11 shrink-0 whitespace-nowrap px-3 sm:px-6 py-2.5 rounded-xl text-xs font-black uppercase tracking-widest transition-all ${tab === 'order-request' ? 'bg-orange-700 text-white shadow-lg' : 'text-gray-400 hover:text-white'}`}>
              <ShoppingCart className="size-3.5" /> Order
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 min-h-0 overflow-y-auto p-3 sm:p-6 lg:p-8 kitchen-scroll">
        {tab === 'order-request' ? (
          <IngredientOrdersTab currentUser={currentUser} />
        ) : tab === 'orders' ? (
          // Never say "Kitchen Clear" unless the orders loaded and updates are arriving.
          (!ordersLoaded || !connected) && tickets.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center gap-4 text-center">
              <p className="text-xl font-bold text-gray-300">{!online ? 'No internet connection' : !ordersLoaded ? 'Loading orders…' : 'Reconnecting…'}</p>
              <p className="text-base text-gray-400">Orders may be waiting. They appear as soon as the connection is back.</p>
            </div>
          ) : tickets.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-gray-700">
              <div className="bg-gray-900/50 p-10 rounded-[50px] mb-6">
                <CheckCircle2 className="size-24 opacity-10" />
              </div>
              <h2 className="text-2xl font-bold uppercase tracking-widest opacity-20">Kitchen Clear</h2>
              <p className="text-gray-400 text-sm mt-2">All orders complete</p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4 sm:gap-6">
              {tickets.map(ticket => {
                const age = Math.floor((Date.now() - ticket.started_at) / 60000);
                // Over ~3 h it is almost surely forgotten, not late: muted and labelled, not alarming.
                const isStale = age >= 180;
                const isUrgent = age >= 15 && !isStale;
                const isTakeaway = ticket.order_type === 'takeaway';
                const isPickup = ticket.order_type === 'pickup';
                const offPrem = isTakeaway || isPickup;
                const toReady = ticket.items.filter(i => i.status === 'pending' || i.status === 'preparing');
                const busy = readying.has(ticket.id);
                return (
                  <div key={ticket.id} className={`flex flex-col rounded-[32px] border-b-8 overflow-hidden shadow-2xl transition-all duration-300 ${
                    isStale ? 'bg-[#161B22] border-gray-600' : isUrgent ? 'bg-red-950/20 border-red-600' : offPrem ? 'bg-[#161B22] border-purple-500' : 'bg-[#161B22] border-orange-500'
                  }`}>
                    <div className="p-4 sm:p-5 flex flex-wrap items-center justify-between gap-2 border-b border-white/5 bg-white/[0.03]">
                      <div className="flex items-center gap-3 min-w-0">
                        <div className={`size-10 shrink-0 rounded-xl flex items-center justify-center font-black text-lg shadow-inner ${
                          offPrem ? 'bg-purple-600' : isStale ? 'bg-gray-600' : isUrgent ? 'bg-red-600' : 'bg-orange-700'
                        }`}>{isPickup ? '📦' : isTakeaway ? '🛍️' : ticket.table_number}</div>
                        <span className="min-w-0 truncate font-black text-xl tracking-tighter italic uppercase whitespace-nowrap">
                          {isPickup ? 'Pickup' : isTakeaway ? 'Takeaway' : `Table ${ticket.table_number}`}
                        </span>
                      </div>
                      <div className={`shrink-0 flex items-center gap-1.5 px-3 py-1 rounded-full text-sm font-black uppercase tracking-wide ${
                        isStale ? 'bg-gray-700 text-gray-200'
                          : isUrgent ? 'bg-red-600 text-white motion-safe:animate-pulse'
                          : age >= 10 ? 'bg-amber-500 text-gray-950' : 'bg-gray-800 text-gray-300'
                      }`}>
                        <Clock4 className="size-4" aria-hidden />
                        {isStale ? 'Stale · ' : isUrgent ? 'Late · ' : ''}{formatAge(age)}
                      </div>
                      {toReady.length > 0 && (
                        <button onClick={() => markAllReady(ticket.id, toReady)} disabled={busy}
                          className="w-full min-h-12 px-4 rounded-xl bg-emerald-700 hover:bg-emerald-800 disabled:opacity-60 disabled:cursor-wait text-white text-base font-black uppercase tracking-wider transition-all active:scale-95">
                          {busy ? 'Marking…' : 'All ready'}
                        </button>
                      )}
                    </div>
                    <div className="flex-1 p-4 sm:p-5 space-y-3">
                      {ticket.items.map((item: any) => {
                        const style = STATUS_STYLE[item.status] || STATUS_STYLE.pending;
                        return (
                          <div key={item.id} className="bg-[#0B0E14] border border-white/[0.06] rounded-2xl p-4 flex flex-col gap-3">
                            <div className="flex justify-between items-start gap-2">
                              <div className="flex-1 min-w-0">
                                <p className="text-xl font-bold leading-tight break-words" dir="auto">{item.product_name}</p>
                                {item.takeaway && (
                                  <span className="mt-1 inline-block text-xs font-black uppercase tracking-wider text-orange-300 bg-orange-500/15 border border-orange-900/40 rounded-md px-1.5 py-0.5">Takeaway</span>
                                )}
                                {shownChoices(item.modifiers).length > 0 && (
                                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                                    {shownChoices(item.modifiers).map((c, idx) => (
                                      <span key={idx} dir="auto" className="text-lg leading-snug font-bold text-cyan-300 break-words bg-cyan-500/10 border border-cyan-900/40 rounded-md px-2 py-0.5">
                                        {c.name}
                                        {/* the free drink's Ice/Sugar and note, under it */}
                                        {c.followUps.map(f => <span key={f} className="block pl-2 text-cyan-200/80">+ {f}</span>)}
                                        {c.note && <span className="block pl-2 text-amber-400">"{c.note}"</span>}
                                      </span>
                                    ))}
                                  </div>
                                )}
                                <span className={`inline-block mt-2 px-2 py-0.5 rounded-lg border text-xs font-black uppercase tracking-widest ${style.badge}`}>{item.status}</span>
                              </div>
                              <span className="text-2xl font-black text-orange-500 ml-2 leading-none shrink-0 whitespace-nowrap">×{item.quantity}</span>
                            </div>
                            {item.notes && (
                              <div className="rounded-lg border-2 border-amber-400 bg-amber-950 px-3 py-2">
                                <p className="text-xs font-black uppercase tracking-widest text-amber-300">Note</p>
                                <p dir="auto" className="text-lg font-bold leading-snug text-amber-50 break-words">{item.notes}</p>
                              </div>
                            )}
                            {item.status !== 'served' && (
                              <button onClick={() => advanceItem(item.id, item.status)}
                                className={`w-full min-h-12 py-3 rounded-xl font-black text-base uppercase tracking-wider shadow-lg transition-all active:scale-95 ${style.btn}`}>
                                {style.label}
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          )
        ) : (
          <div className="max-w-4xl mx-auto bg-[#161B22] rounded-3xl sm:rounded-[40px] border border-white/[0.06] overflow-hidden shadow-2xl">
            <div className="p-4 sm:p-6 border-b border-white/[0.06] bg-white/[0.02]">
              <div className="relative">
                <Search className="absolute left-4 top-1/2 -translate-y-1/2 size-5 text-gray-500" />
                <input type="text" placeholder="Search products…" value={inventorySearch}
                  onChange={e => setInventorySearch(e.target.value)}
                  className="w-full pl-12 pr-4 py-4 bg-[#0B0E14] border-2 border-white/[0.08] rounded-2xl text-white placeholder:text-gray-600 focus:outline-none focus:border-orange-500 transition-all" />
              </div>
            </div>
            <div className="grid grid-cols-2 divide-x divide-white/[0.06] bg-white/[0.02] p-5 sm:p-8 border-b border-white/[0.06]">
              <div className="text-center">
                <p className="text-4xl sm:text-5xl font-black italic tracking-tighter text-emerald-400">{counts.available}</p>
                <p className="text-xs font-bold text-gray-400 uppercase tracking-widest mt-2">Available</p>
              </div>
              <div className="text-center">
                <p className="text-4xl sm:text-5xl font-black italic tracking-tighter text-red-400">{counts.unavailable}</p>
                <p className="text-xs font-bold text-gray-400 uppercase tracking-widest mt-2">Unavailable</p>
              </div>
            </div>
            <div className="divide-y divide-white/[0.04] max-h-[60dvh] overflow-y-auto kitchen-scroll">
              {filteredProducts.length === 0 ? (
                <div className="text-center py-16 text-gray-400"><p className="text-lg font-bold">No products found</p></div>
              ) : filteredProducts.map(p => {
                const isAvailable = availableHere(p);
                const soldOut = soldOutHere(p);
                return (
                  <div key={p.id} className={`flex items-center justify-between gap-3 px-4 sm:px-8 py-4 sm:py-5 transition-colors ${!isAvailable ? 'bg-red-950/20' : 'hover:bg-white/[0.02]'}`}>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                        <p dir="auto" className={`text-lg font-bold break-words min-w-0 ${!isAvailable ? 'text-red-400' : 'text-white'}`}>{p.name}</p>
                        {!isAvailable && <span className="px-2 py-0.5 bg-red-600 text-white text-xs font-black uppercase tracking-widest rounded-lg">Unavailable</span>}
                      </div>
                      <p className="text-xs font-bold text-gray-400 uppercase tracking-widest mt-1">{p.category}</p>
                      {soldOut && <p className="text-sm text-gray-400 mt-1">None left. The count is changed in Stock.</p>}
                    </div>
                    <button onClick={() => toggleAvailability(p.id, isAvailable)} disabled={soldOut}
                      className={`shrink-0 px-4 sm:px-6 py-3 rounded-xl text-xs font-black uppercase tracking-widest border-2 transition-all active:scale-95 ${
                        soldOut ? 'bg-gray-800 border-gray-700 text-gray-300 cursor-not-allowed' : isAvailable ? 'bg-emerald-600 border-emerald-600 text-white hover:bg-emerald-700' : 'bg-red-600 border-red-600 text-white hover:bg-red-700'
                      }`}>
                      {soldOut ? 'Sold out' : isAvailable ? 'Available' : 'Unavailable'}
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </main>
      <style>{`.kitchen-scroll::-webkit-scrollbar{width:5px}.kitchen-scroll::-webkit-scrollbar-thumb{background:#1F2937;border-radius:10px}`}</style>
    </div>
  );
}
