import { Order, Result, SelectedModifier } from '../models/types';
import { mapOrder } from '../models/mappers';
import { supabase } from '../../lib/supabase';
import { PrintService } from '../services/PrintService';
import { OfflineSyncEngine, isNetworkError, isLateError, withCutoff, serverTimeFor, measureServerClock } from '../services/OfflineSyncEngine';
import { isNativeApp } from '../../lib/platform';
import { toast } from 'sonner';
import { activePrinters, reachablePrinters } from './PrinterController';
import { watchPrinting } from '../services/PrintStation';
import { rpcChoices } from '../models/modifierLines';
import { splitLineQty } from '../../lib/money';
import { splitTakeaway } from '../models/takeawayLines';
import { friendlyError } from '../../lib/errors';

export interface SubmitOrderItem {
  productId: string;
  productName: string;
  quantity: number;
  price: number;
  notes?: string;
  station?: 'kitchen' | 'juice' | 'shawarma' | 'none';
  /** Chosen modifier options for this line; `price` already includes their add-ons. */
  modifiers?: SelectedModifier[];
  /** Dine-in only: how many of `quantity` are packed to take away; submitOrder sends them as their own line (0072). */
  takeawayQty?: number;
  /** This line is packed to take away (set by submitOrder from takeawayQty). */
  takeaway?: boolean;
  /** Send again only: the line's id from the first send, so the server adds it at most once (0035 client_id). */
  lineId?: string;
}

export interface PickupDetails {
  method: 'grab' | 'lalamove' | 'self';
  payType: 'cash' | 'online';
  customerName: string;
  customerPhone: string;
  customerEmail?: string;
  receiptUrl?: string;
  /** 'unpaid' for cash (pay at pickup), 'pending_verification' for online. */
  paymentStatus: 'unpaid' | 'pending_verification';
}

export interface SubmitOrderParams {
  branchId: string;
  orderType: 'dine-in' | 'takeaway' | 'pickup';
  /** Required for dine-in; null/omitted for takeaway & pickup. */
  table?: { id: string; number: number } | null;
  /** Reuse an already-open order if known. */
  existingOrderId?: string | null;
  items: SubmitOrderItem[];
  addedBy: string;
  addedByName: string;
  /** Staff id recorded in waiters[]; omit for guest/QR orders. */
  waiterId?: string;
  /** Present only for pickup orders. */
  pickup?: PickupDetails;
  /** Optional name for a takeaway bill (orders.customer_name); set only when the bill is created. */
  customerName?: string;
  /** The existing bill's number and name as this screen knows them: offline add-on tickets print them. */
  existingBill?: { billNumber?: string | null; customerName?: string | null };
}

/** The app on the shop network waits this long for the whole send (bill number, bill, items), then
 *  queues it and prints the tickets itself. 4 s: a new takeaway is three calls in a row. */
export const SEND_CUTOFF_MS = 4000;
/** The server refuses (saves nothing) a send it finishes later than this before the cutoff (0076), so a
 *  send this device printed itself is not printed by the station too. It is the time the answer has to
 *  come back: only a send saved in time whose answer takes longer than this is printed twice. */
export const SERVER_MARGIN_MS = 1500;

// This app printed straight to a branch printer in the last hour: it is on the printers' network.
const LAN_OK_KEY = 'alnawras_lan_ok_at';
const LAN_OK_MS = 60 * 60_000;
const lanOk = () => { try { return Date.now() - Number(localStorage.getItem(LAN_OK_KEY) || 0) < LAN_OK_MS; } catch { return false; } };
const noteLan = (ok: boolean) => { try { ok ? localStorage.setItem(LAN_OK_KEY, String(Date.now())) : localStorage.removeItem(LAN_OK_KEY); } catch { /* storage blocked */ } };
let probedAt = 0;
/** At most every 10 minutes while not known: opens a connection to a branch printer and sends nothing (prints nothing). */
function probeLan(printer: any) {
  if (Date.now() - probedAt < 10 * 60_000) return;
  probedAt = Date.now();
  void PrintService.sendToPrinter({ printerIp: printer.ipAddress, printerPort: printer.port || 9100, bytes: new Uint8Array() })
    .then(r => { if (r.success) noteLan(true); }, () => {});
}

/** For a send starting now: when this device stops waiting (its clock) and the server's deadline (the
 *  server's clock), or null (wait for the server as before). Only the app, on the printers' network,
 *  with the server clock measured in the last hour, prints a send itself. */
export function sendCutoff(printers: any[]): { at: number; deadline: number } | null {
  if (!isNativeApp() || !printers.length) return null;
  const at = Date.now() + SEND_CUTOFF_MS;
  const deadline = serverTimeFor(at - SERVER_MARGIN_MS);
  if (!lanOk()) { probeLan(printers[0]); return null; }
  if (deadline == null) { void measureServerClock(); return null; }
  return { at, deadline };
}

// The device picks each line's id (client_id) so an offline replay never adds a line twice.
const newLineId = () => `item-${crypto.randomUUID()}`;
/** The lines as the server adds them (_add_order_items): it looks up names and prices itself. */
const rpcLines = (items: SubmitOrderItem[], lineIds: string[]) => items.map((item, i) => ({
  product_id: item.productId,
  quantity: item.quantity,
  notes: item.notes || null,
  ...rpcChoices(item.modifiers),
  ...(item.takeaway ? { takeaway: true } : {}),
  client_id: lineIds[i],
}));

/** Pay now waits this long for the server: a dead connection must not keep the cashier waiting. */
const HOLD_CUTOFF_MS = 10_000;

/**
 * The single place that persists customer orders. Every order-creation surface
 * (Waiter POS, Table QR Ordering, Admin POS) calls this.
 */
export class OrderController {
  static async submitOrder(params: SubmitOrderParams): Promise<Result<Order>> {
    // "4 x Chicken, 1 takeaway" goes as 3 + 1 lines; the resend below gets the split lines back.
    params = { ...params, items: splitTakeaway(params.items) };
    try {
      if (params.items.length === 0) {
        return { success: false, error: 'Cannot submit an empty order.' };
      }

      let orderId = params.existingOrderId || undefined;
      const branchId = params.branchId;

      if (params.orderType === 'dine-in' && !params.table) {
        return { success: false, error: 'Table selection is required for dine-in orders.' };
      }

      // A bill started offline exists only in this device's queue: further rounds
      // for that table go on the same bill, and wait in the queue behind it.
      const queuedOrders = OfflineSyncEngine.queuedNewOrders();
      if (!orderId && params.table) orderId = queuedOrders.find(o => o.table_id === params.table!.id)?.id;
      const billIsQueued = !!orderId && queuedOrders.some(o => o.id === orderId);
      let newOrderRow: any = null;
      // The bill this call created on the server (it then also goes in the queue entry, see below).
      let createdRow: any = null;
      // The server opened the table's bill (0080): it marked the table, and may have joined a bill already open there.
      let opened = false, joined = false;
      const printers = reachablePrinters(branchId);
      // Network ones only: a USB printer answering says nothing about being on the printers' network.
      const cut = sendCutoff(printers.filter(p => p.type === 'network'));
      const cutoff = cut?.at ?? null;

      // ── Create the order if one does not already exist ─────────────────────
      if (!orderId) {
        orderId = `order-${crypto.randomUUID()}`;

        const orderRow: any = {
          id: orderId,
          table_id: params.table?.id || null,
          // orders.table_number is NOT NULL in the schema, so takeaway/pickup
          // orders (which have no table) must use 0 as a sentinel rather than null.
          table_number: params.table?.number ?? 0,
          status: 'open',
          order_type: params.orderType,
          branch_id: branchId,
          waiters: params.waiterId ? [params.waiterId] : [],
          bill_number: null,
          subtotal: 0,
          tax: 0,
          total: 0,
        };

        // Untrusted free text: trimmed and capped; printing cleans control characters.
        const takeawayName = params.orderType === 'takeaway' ? (params.customerName ?? '').trim().slice(0, 40) : '';
        if (takeawayName) orderRow.customer_name = takeawayName;

        // Pickup-specific fields (customer info, chosen method, payment state).
        if (params.pickup) {
          orderRow.pickup_method   = params.pickup.method;
          orderRow.pickup_status   = 'preparing';
          orderRow.pickup_pay_type = params.pickup.payType;
          orderRow.customer_name   = params.pickup.customerName;
          orderRow.customer_phone  = params.pickup.customerPhone;
          orderRow.customer_email  = params.pickup.customerEmail || null;
          orderRow.payment_status  = params.pickup.paymentStatus;
          orderRow.payment_receipt_url = params.pickup.receiptUrl || null;
        }

        try {
          if (!navigator.onLine) throw new TypeError('Offline');
          // takeaway & pickup get a bill number on creation (no table to key off).
          if (params.orderType !== 'dine-in') {
            orderRow.bill_number = await withCutoff(this.nextBillNumber(branchId, params.orderType), cutoff);
          }
          if (params.orderType === 'dine-in') {
            // One open bill per table (0080): under the table's lock the server joins its open bill, else creates
            // this one, and marks the table. A late answer is harmless: the queue's replay gets the same bill.
            const { data: billId, error: billErr } = await withCutoff(supabase.rpc('open_table_bill', {
              p_branch_id: branchId, p_table_id: params.table!.id, p_order_id: orderId, p_waiters: orderRow.waiters,
            }), cutoff);
            if (billErr) throw billErr;
            opened = true;
            joined = billId !== orderId;
            orderId = billId as string;
            if (!joined) createdRow = orderRow;
          } else {
            // A bill inserted late is harmless: the queue's insert then gets 23505 and carries on.
            const { error: orderError } = await withCutoff(supabase.from('orders').insert(orderRow), cutoff);
            if (orderError) throw orderError;
            createdRow = orderRow;
          }
        } catch (createErr) {
          if (!isNetworkError(createErr)) throw createErr;
          // No network: the queue creates this bill (and its bill number) on replay.
          newOrderRow = orderRow;
        }
      }

      // ── Re-price + insert items SERVER-SIDE (migration 0022) ────────────────
      // The RPC ignores the client's prices entirely: it looks each line up from
      // `products` and each modifier from `modifier_options`, inserts the items
      // with those authoritative values, and rewrites the order total. This is
      // what stops a customer on the public QR/pickup page posting an item at an
      // arbitrary price. `rows` (client-priced) is kept ONLY as the offline
      // fallback (own-staff, reconciled on sync) and offline printing source.
      const lineIds = params.items.map(item => item.lineId ?? newLineId());
      const rpcItems = rpcLines(params.items, lineIds);

      const rows = params.items.map((item, i) => ({
        id: lineIds[i],
        order_id: orderId,
        product_id: item.productId,
        product_name: item.productName,
        quantity: item.quantity,
        price: item.price,
        subtotal: item.price * item.quantity,
        notes: item.notes || null,
        modifiers: item.modifiers ?? [],
        status: 'pending',
        added_by: params.addedBy,
        added_by_name: params.addedByName,
        station: item.station ?? 'kitchen',
        branch_id: branchId,
        takeaway: !!item.takeaway,
      }));

      // Joined another device's open bill: these items are an addition to it, and it is not this send's to drop.
      const createdNewOrder = !params.existingOrderId && !joined;
      let finalOrder: any = null;
      let printItems: any[] = rows;
      let sentOnline = false;
      let queuedEntry: string | null = null;
      // The order as this device knows it (camelCase copies too, for screens that list the items). A server
      // bill's number/name may not be fetchable: from the bill row this send made, else the caller (existingBill).
      const localOrder = (items: any[], bill: any) => ({
        id: orderId, tableNumber: params.table?.number || 0, orderType: params.orderType,
        billNumber: bill?.bill_number ?? params.existingBill?.billNumber ?? null,
        customerName: (bill ?? queuedOrders.find(o => o.id === orderId))?.customer_name ?? params.existingBill?.customerName ?? undefined,
        items: items.map(r => ({ ...r, productId: r.product_id, productName: r.product_name })),
      });
      let rpcCall: Promise<any> | null = null;
      try {
        // A bill not on the server yet cannot take items directly: straight to the queue.
        if (newOrderRow || billIsQueued) throw new TypeError('Bill is queued offline');
        // A real promise: the query builder is lazy and would send again on every .then().
        rpcCall = Promise.resolve(supabase.rpc('submit_order_items', {
          p_order_id: orderId,
          p_branch_id: branchId,
          p_added_by: params.addedBy,
          p_added_by_name: params.addedByName,
          p_items: rpcItems,
          ...(cut ? { p_deadline_ms: cut.deadline } : {}),
        }));
        const { data: priced, error: rpcErr } = await withCutoff(rpcCall, cutoff);
        if (rpcErr) throw rpcErr;

        // Print the SERVER-priced items (product_name → productName for the ticket).
        printItems = (priced ?? []).map((r: any) => ({ ...r, productName: r.product_name }));
        sentOnline = true;

        // The order is saved: these two get 1.5 s, then the screen gets the order as this device knows it.
        // Only with a cutoff: a screen without one (e.g. QR ordering) waits for the real bill and its total.
        const after = cut ? Date.now() + 1500 : null;
        // A bill opened by open_table_bill already has its table marked, in the same transaction.
        if (params.table?.id && !opened) {
          await withCutoff(supabase.from('tables')
            .update({ status: 'occupied', current_order_id: orderId })
            .eq('id', params.table.id), after).catch(() => {});
        }

        const saved = await withCutoff(supabase.from('orders').select('*, order_items(*)').eq('id', orderId).single(), after)
          .then(r => r.data, () => null);
        finalOrder = saved ? mapOrder(saved) : localOrder(printItems, createdRow);
      } catch (dbErr: any) {
        // Only queue offline when the device is genuinely offline. An ONLINE
        // failure (e.g. the RPC rejected an unavailable product) is a real error
        // to surface — not something to silently queue as if it succeeded.
        // A send the server refused as late, or one that did not answer by the cutoff, saved nothing
        // that the station prints: it goes the offline way too.
        // Refused as late: this device's reading of the server clock may be off, read it again.
        if (isLateError(dbErr)) void measureServerClock();
        if (!isNetworkError(dbErr) && !isLateError(dbErr)) {
          console.error('[OrderController] submit_order_items failed', dbErr);
          if (createdNewOrder) {
            // Drop the empty order row we created a moment ago so a failed submit doesn't leave a phantom
            // open order/occupied table behind: only if still empty, checked and deleted in one step (0076).
            await supabase.rpc('drop_empty_bill', { p_branch_id: branchId, p_order_id: orderId });
          }
          return { success: false, error: dbErr?.message || 'Failed to submit order.' };
        }
        console.warn('[OrderController] Offline detected, queuing order locally', dbErr);
        // Replayed through the same server function later (server prices, branch check).
        // A bill this call created on the server goes with the entry too: the replay's insert gets 23505
        // and carries on, and the replay marks the table occupied (else it shows free and gets a 2nd bill).
        const billRow = newOrderRow ?? createdRow;
        queuedEntry = OfflineSyncEngine.addToQueue({
          orderId, branchId, addedBy: params.addedBy, addedByName: params.addedByName, items: rpcItems,
          newOrder: billRow ?? undefined,
          // For the alert if the server refuses lines the kitchen already has, and the wording on Wi-Fi.
          labels: Object.fromEntries(rows.map(r => [r.id, `${r.quantity} x ${r.product_name}`])),
          ...(cut ? { direct: true } : {}),
        });
        finalOrder = localOrder(rows, billRow);
        printItems = rows;
        // The send still on its way answers later: the network works, so replay now (it adds nothing
        // twice: same line ids). A late success is reconciled by that replay's printed marks.
        rpcCall?.then(r => { if (isLateError(r?.error)) void measureServerClock(); void OfflineSyncEngine.sync(); }, () => {});
      }

      if (!finalOrder) return { success: false, error: 'Failed to process order.' };

      // Items that do not print are taken off the bill; Send again sends them again (on the same bill if it is still there).
      // `bill`: the server's bill, which a queued bill's replay may have joined (another device's open bill, 0080).
      const watch = (ids: string[], bill = orderId!) => watchPrinting({
        branchId, orderId: bill, ids, label: PrintService.ticketLabel(finalOrder), dropEmptyBill: createdNewOrder && bill === orderId,
        // The same line ids: a second Send again, or one for lines still on the bill, adds nothing.
        resend: (removed, billDropped) => OrderController.submitOrder({
          ...params,
          items: params.items.map((item, i) => ({ ...item, lineId: lineIds[i] })).filter(item => removed.includes(item.lineId)),
          existingOrderId: billDropped ? null : bill,
        }),
      });
      if (sentOnline) {
        // Online, the print station (the cashier tablet on the printers' network, migration 0048)
        // prints the tickets, so this phone can be on any internet.
        if (activePrinters(branchId).length) watch(lineIds);
      } else if (activePrinters(branchId).length) {
        // Once the queue has sent it, the lines this device did not print are the station's: watched as online.
        // shortcut: in memory, so a replay after the app restarted is not watched; upgrade by storing the watch in the entry.
        if (queuedEntry) OfflineSyncEngine.onReplayed(queuedEntry, e => {
          const ids = e.items.filter(i => !i.printed && i.client_id).map(i => i.client_id!);
          if (ids.length) watch(ids, e.orderId);
        });
        // Offline: no station can see this order yet, so print straight to the printers when this
        // device can reach them. The replay waits for this print, so it tells the server which lines are already printed.
        void OfflineSyncEngine.afterPrint(orderId!, OrderController.printOffline(orderId!, printers, finalOrder, printItems, !createdNewOrder, !!cut));
      }

      return { success: true, data: finalOrder };
    } catch (err: any) {
      console.error('[OrderController.submitOrder]', err);
      return { success: false, error: err?.message || 'Failed to submit order.' };
    }
  }

  /**
   * Pay now (0090): saves a takeaway that no kitchen gets until it is paid in full. The caller picks the bill's id,
   * to drop it later. `unanswered`: no reply, so the bill may still have been saved; else a refusal saved nothing.
   */
  static async holdTakeaway(orderId: string, params: Pick<SubmitOrderParams, 'branchId' | 'items' | 'addedBy' | 'addedByName' | 'customerName'>): Promise<Result<Order> & { unanswered?: boolean }> {
    const items = splitTakeaway(params.items);
    try {
      const { data, error } = await withCutoff(supabase.rpc('hold_takeaway', {
        p_branch_id: params.branchId, p_order_id: orderId, p_added_by: params.addedBy, p_added_by_name: params.addedByName,
        p_customer_name: params.customerName ?? null, p_items: rpcLines(items, items.map(newLineId)),
      }), Date.now() + HOLD_CUTOFF_MS);
      if (error) throw error;
      return { success: true, data: mapOrder(data) };
    } catch (err: any) {
      return { success: false, error: friendlyError(err), unanswered: !err?.code };
    }
  }

  /** The Pay now window closed unpaid: deletes the held bill (0090 says what each answer means). Null: no answer, try again. */
  static async dropHeldTakeaway(branchId: string, orderId: string): Promise<'dropped' | 'gone' | 'paid' | 'open' | null> {
    try {
      const { data, error } = await withCutoff(supabase.rpc('drop_held_takeaway', { p_branch_id: branchId, p_order_id: orderId }), Date.now() + HOLD_CUTOFF_MS);
      return error ? null : data;
    } catch { return null; }
  }

  /**
   * Void a single item that's already been sent to the kitchen (e.g. a
   * mis-order or a guest changed their mind). Only allowed while the parent
   * order is still open — an item on an already-paid bill can't be voided
   * here. Recomputes the order's subtotal/total excluding cancelled items,
   * the same way submitOrder does when items are added.
   */
  static async voidItem(
    itemId: string,
    orderId: string,
    reason: string | undefined,
    actor: { id: string; name: string },
    branchId: string,
  ): Promise<Result<void>> {
    // Server checks (migration 0033): bill still open, item not paid or already
    // voided; marks it cancelled with who/why and recomputes the bill.
    const { error } = await supabase.rpc('void_order_item', {
      p_item_id: itemId, p_order_id: orderId, p_branch_id: branchId,
      p_reason: reason ?? null, p_actor_id: actor.id, p_actor_name: actor.name,
    });
    if (error) return { success: false, error: error.message };
    // The print station prints the CANCELLED ticket at the item's station (migration 0048).
    return { success: true, data: undefined };
  }

  /**
   * Cancel `qty` of a line of `quantity`: all of it is a plain voidItem; part of it cuts those
   * units off into their own line (split_order_item, 0067) and voids that line, so the kitchen's
   * CANCELLED ticket shows only them. `keptId`: the split worked but the void did not — the bill
   * now has that extra line (still correct, just two lines).
   */
  static async voidItemQty(
    itemId: string, quantity: number, qty: number, orderId: string,
    reason: string | undefined, actor: { id: string; name: string }, branchId: string,
  ): Promise<Result<void> & { keptId?: string }> {
    const n = splitLineQty(quantity);
    const k = splitLineQty(n, qty);
    if (k >= n) return this.voidItem(itemId, orderId, reason, actor, branchId);
    const { data: newId, error } = await supabase.rpc('split_order_item', {
      p_branch_id: branchId, p_order_id: orderId, p_item_id: itemId, p_qty: k,
    });
    if (error) {
      return { success: false, error: /printing/i.test(error.message) ? 'This item is printing — try again in a few seconds'
        // another tablet already paid or cancelled part of this line: this screen's quantity is old
        : /choose between/i.test(error.message) ? 'This item changed on another device — close and reopen the bill'
        : error.message };
    }
    const res = await this.voidItem(newId as string, orderId, reason, actor, branchId);
    return res.success ? res : { ...res, keptId: newId as string };
  }

  /** Offline order: kitchen tickets straight from this device (only works on the printers'
   *  network). Lines whose station printed are marked in the offline queue as printed. */
  private static async printOffline(orderId: string, printers: any[], order: any, items: any[], addOn: boolean, direct: boolean) {
    const byStation: Record<string, any[]> = {};
    for (const it of items) (byStation[it.station || 'kitchen'] ??= []).push(it);
    const printed: string[] = [];
    let tried = false, lan = false;                 // network printers only: a USB one says nothing about the network
    await Promise.all(Object.entries(byStation).map(async ([station, stationItems]) => {
      let ok = false;
      for (const p of printers.filter(p => (p.stations?.length ? p.stations : ['kitchen']).includes(station))) {
        const res = await PrintService.sendToPrinter({
          printerIp: p.ipAddress, printerPort: p.port || 9100,
          bytes: PrintService.render(PrintService.formatKitchenTicket(order, stationItems, station, addOn), p.paperWidth),
        });
        ok ||= res.success;
        if (p.type === 'network') { tried = true; lan ||= res.success; }
      }
      if (ok) printed.push(...stationItems.map(i => i.id));
    }));
    if (tried) noteLan(lan);         // e.g. a phone gone onto 4G stops using the cutoff
    if (printed.length) {
      OfflineSyncEngine.markPrinted(orderId, printed);
      // A send cut off on the shop network; the replay's "Saved to the bill" replaces this (same id).
      if (direct) toast.success('Printed directly — saving to the bill…', { id: `direct-${orderId}` });
    }
  }

  /** Next zero-padded bill number for a branch, per order type. Uses the atomic
   *  server-side counter (migration 0021) so two concurrent orders can never
   *  receive the same number, instead of the old racy MAX(bill_number)+1. */
  private static async nextBillNumber(branchId: string, orderType: string = 'takeaway'): Promise<string> {
    const { data, error } = await supabase.rpc('next_bill_number', {
      p_branch_id: branchId,
      p_order_type: orderType,
    });
    if (error) throw error;
    return String(data);
  }
}
