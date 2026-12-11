/**
 * OfflineSyncEngine
 *
 * When a device loses the network while sending items to an open bill, the
 * request is kept here and replayed through the same server function
 * (submit_order_items) once the connection returns — so prices, totals and
 * branch checks are still decided by the server. A replay the server REFUSES
 * (e.g. the bill was paid meanwhile, or a dish was removed) is dropped and the
 * staff are told, instead of retrying forever.
 *
 * A bill STARTED offline travels with its order row (newOrder): the replay
 * creates the bill first, then sends its items. Each line carries the device's
 * own id (client_id), so replaying an entry twice never adds a line twice.
 * A dine-in bill is opened by open_table_bill (0080): if the table got an open
 * bill meanwhile, the replay (and later entries for that bill) go on that bill.
 */
import { supabase } from '../../lib/supabase';
import { toast } from 'sonner';
import { AlertService } from './AlertService';
import { checkDeactivated, isDeactivated, DEACTIVATED_MESSAGE } from '../../lib/deactivation';

interface QueuedItems {
  id: string;
  type: 'order_items';
  timestamp: string;
  orderId: string;
  branchId: string;
  addedBy: string;
  addedByName: string;
  items: { product_id: string; quantity: number; notes: string | null; option_ids: string[]; follow_ups?: { option_id: string; parent_id?: string }[]; option_notes?: Record<string, string>; takeaway?: boolean; client_id?: string; printed?: boolean }[];
  /** The bill this send started (offline, or online and then cut off): the replay creates it if needed
   *  (dine-in: open_table_bill, which may join the table's open bill; else an insert, 23505 if it exists),
   *  and deletes it if it is refused and the bill has no items. */
  newOrder?: Record<string, any>;
  /** client_id -> "2 x Fish", for the alert when the server refuses lines the kitchen already printed. */
  labels?: Record<string, string>;
  /** Sent on the shop network and cut off (not offline): the staff see "Saved to the bill". */
  direct?: boolean;
}

const QUEUE_KEY = 'alnawras_offline_queue';
// This device's id of a queued bill -> the table's open bill the replay joined instead (0080), for its later entries.
const JOINED_KEY = 'alnawras_offline_joined';
const readJoined = (): Record<string, string> => { try { return JSON.parse(localStorage.getItem(JOINED_KEY) || '{}') ?? {}; } catch { return {}; } };
const writeJoined = (j: Record<string, string>) => { try { localStorage.setItem(JOINED_KEY, JSON.stringify(j)); } catch { /* storage full */ } };
let syncing = false;
let syncAgain = false;
// Bills whose lines this device is printing right now: their replay waits for the printed marks.
const printing = new Map<string, number>();
// Called once an entry has reached the server (in memory, this app session only).
const replayed = new Map<string, (entry: QueuedItems) => void>();

// Server clock (server_time_ms, 0076) read at most an hour ago, kept with performance.now() at that moment, so
// it runs on from there and a jump of this device's clock (set by hand, network time) cannot move it. `err` is
// half the round trip of that reading: deadlines are moved that much earlier, so a wrong reading only narrows them.
const CLOCK_MS = 60 * 60_000;
// The wall clock is kept too: performance.now() stops while an Android device sleeps, so when the two
// disagree by more than 2 s the reading is not used (and is read again).
let clock: { server: number; perf: number; wall: number; err: number } | null = null;
let measuring = false;

export async function measureServerClock() {
  if (measuring) return;
  measuring = true;
  try {
    const t0 = performance.now(), w0 = Date.now();
    const { data, error } = await supabase.rpc('server_time_ms');
    const t1 = performance.now(), w1 = Date.now();
    // Only a quick answer is exact enough to set deadlines with.
    if (!error && data != null && t1 - t0 <= 1000) clock = { server: Number(data), perf: (t0 + t1) / 2, wall: (w0 + w1) / 2, err: (t1 - t0) / 2 };
  } catch { /* no network: try again later */ } finally {
    measuring = false;
  }
}

/** `localMs` (this device's clock) on the server's clock, never later than it really is; null if not measured in the last hour. */
export function serverTimeFor(localMs: number): number | null {
  const since = clock ? performance.now() - clock.perf : Infinity;
  // A sleep (performance.now() paused) or a jump of this device's clock since the reading: read it again.
  if (!clock || since > CLOCK_MS || Math.abs(Date.now() - clock.wall - since) > 2000) return null;
  // Only the distance from now uses this device's clock (read twice in a row, so a jump cannot fall between).
  return Math.floor(clock.server + since + (localMs - Date.now()) - clock.err);
}

// A failed fetch (no network) vs. the server answering "no".
export const isNetworkError = (e: any) =>
  !navigator.onLine || e?.name === 'TypeError' || /fetch|network/i.test(String(e?.message ?? ''));

/** The server refused a send that reached it after its deadline (0076): nothing was saved. */
export const isLateError = (e: any) => /Sent too late/.test(String(e?.message ?? ''));

/** The call's answer, or at `cutoff` (epoch ms) a TypeError, which the senders treat as "offline".
 *  No cutoff: the call as it is. The call itself carries on; the caller may watch it. */
export function withCutoff<T>(call: PromiseLike<T>, cutoff: number | null): Promise<T> {
  if (cutoff == null) return Promise.resolve(call);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new TypeError('Server did not answer in time')), Math.max(0, cutoff - Date.now()));
  });
  return Promise.race([Promise.resolve(call), late]).finally(() => clearTimeout(timer));
}

function readQueue(): QueuedItems[] {
  try {
    const all = JSON.parse(localStorage.getItem(QUEUE_KEY) || '[]');
    // Entries from the old format wrote rows directly with client prices; they cannot be replayed safely.
    return Array.isArray(all) ? all.filter((q: any) => q?.type === 'order_items') : [];
  } catch { return []; }
}

/** Deletes a refused replay's bill if it is still empty: checked and deleted in one step on the server
 *  (drop_empty_bill, 0076), so items another device adds meanwhile are never wiped with it. */
async function dropIfEmpty(branchId: string, orderId: string) {
  await supabase.rpc('drop_empty_bill', { p_branch_id: branchId, p_order_id: orderId });
}

function writeQueue(q: QueuedItems[]) {
  try { localStorage.setItem(QUEUE_KEY, JSON.stringify(q)); } catch { /* storage full / private mode */ }
}

export class OfflineSyncEngine {
  /** Returns the entry's id. */
  static addToQueue(entry: Omit<QueuedItems, 'id' | 'type' | 'timestamp'>): string {
    const q = readQueue();
    const id = crypto.randomUUID();
    q.push({ ...entry, id, type: 'order_items', timestamp: new Date().toISOString() });
    writeQueue(q);
    return id;
  }

  /** `cb` runs once the entry has reached the server (with its printed marks). */
  static onReplayed(entryId: string, cb: (entry: QueuedItems) => void) { replayed.set(entryId, cb); }

  /** Lines this device printed itself while offline: the server marks them printed on replay,
   *  so the print station doesn't print them again (migration 0048). */
  static markPrinted(orderId: string, clientIds: string[]) {
    const ids = new Set(clientIds);
    writeQueue(readQueue().map(q => q.orderId !== orderId ? q
      : { ...q, items: q.items.map(i => (i.client_id && ids.has(i.client_id) ? { ...i, printed: true } : i)) }));
  }

  /** Replays the queue once `print` (this device printing the bill's lines) is done, so the
   *  replay carries the printed marks and the print station does not print them again. */
  static async afterPrint(orderId: string, print: Promise<unknown>) {
    printing.set(orderId, (printing.get(orderId) ?? 0) + 1);
    try { await print; } catch { /* a failed print leaves its lines unmarked: the station prints them */ }
    finally { const n = (printing.get(orderId) ?? 1) - 1; if (n) printing.set(orderId, n); else printing.delete(orderId); }
    await OfflineSyncEngine.sync();
  }

  static pendingCount(): number { return readQueue().length; }

  /** Order rows of bills started offline and not yet on the server. */
  static queuedNewOrders(): Record<string, any>[] {
    return readQueue().flatMap(q => (q.newOrder ? [q.newOrder] : []));
  }

  static async sync() {
    // A tenant SmartPos switched off keeps its queue until it is switched back on.
    if (!navigator.onLine || isDeactivated()) return;
    if (syncing) { syncAgain = true; return; }       // one more pass after this one, for entries added meanwhile
    syncing = true;
    try {
      do {
        syncAgain = false;
        await OfflineSyncEngine.syncOnce();
      } while (syncAgain && navigator.onLine);
    } finally {
      syncing = false;
    }
  }

  private static async syncOnce() {
    const snapshot = readQueue();
    const remaining: QueuedItems[] = [];
    for (const snap of snapshot) {
      // As stored now, not as at the start of this pass: printed marks may have been added meanwhile.
      const item = readQueue().find(q => q.id === snap.id);
      if (!item) continue;
      // Keep queue order per bill: later items must not race ahead of the entry that creates their bill.
      // A bill this device is still printing waits too, so its replay carries the printed marks.
      if (printing.has(item.orderId) || remaining.some(r => r.orderId === item.orderId)) { remaining.push(item); continue; }
      let billId = readJoined()[item.orderId] ?? item.orderId;
      try {
        if (item.newOrder?.order_type === 'dine-in' && item.newOrder.table_id) {
          // Same bill if it exists (an earlier attempt), else the table's open bill, else this one (0080).
          const { data, error } = await supabase.rpc('open_table_bill', {
            p_branch_id: item.branchId, p_table_id: item.newOrder.table_id, p_order_id: item.orderId,
            p_waiters: item.newOrder.waiters ?? [],
          });
          if (error) throw error;
          billId = data as string;
          // Always as the server says now: a joined bill paid before a retry leaves this one created instead.
          const { [item.orderId]: _old, ...others } = readJoined();
          writeJoined(billId !== item.orderId ? { ...others, [item.orderId]: billId } : others);
        } else if (item.newOrder) {
          if (item.newOrder.order_type !== 'dine-in' && !item.newOrder.bill_number) {
            const { data, error } = await supabase.rpc('next_bill_number', {
              p_branch_id: item.branchId, p_order_type: item.newOrder.order_type,
            });
            if (error) throw error;
            // Stored on the entry, so a retry reuses this number instead of taking another.
            item.newOrder.bill_number = String(data);
          }
          const { error } = await supabase.from('orders').insert(item.newOrder);
          // 23505: an earlier attempt already created this bill.
          if (error && error.code !== '23505') throw error;
        }
        const { error } = await supabase.rpc('submit_order_items', {
          p_order_id: billId, p_branch_id: item.branchId,
          p_added_by: item.addedBy, p_added_by_name: item.addedByName, p_items: item.items,
        });
        if (error) throw error;
        toast.success(item.direct ? 'Saved to the bill' : 'Items sent while offline have now reached the kitchen and the bill.',
          item.direct ? { id: `direct-${item.orderId}` } : undefined);
        replayed.get(item.id)?.({ ...item, orderId: billId });
        replayed.delete(item.id);
      } catch (err: any) {
        // Refused because SmartPos switched the tenant off (0082): kept, never dropped.
        if (isNetworkError(err) || String(err?.message).includes(DEACTIVATED_MESSAGE) || await checkDeactivated()) { remaining.push(item); continue; }
        // A bill this send started is deleted if it has no items, as the online path does (also one
        // created online before the cutoff, or by a late insert that landed).
        // Not a bill another device opened at the table, which this replay only joined.
        if (item.newOrder && billId === item.orderId) await dropIfEmpty(item.branchId, item.orderId);
        const cooked = item.items.filter(i => i.printed);
        if (cooked.length) {
          // The kitchen has the tickets and may be cooking: this must not vanish like a toast.
          AlertService.push({
            id: `not-on-bill-${item.id}`, kind: 'print', title: 'NOT ON THE BILL',
            body: `The kitchen already printed these, but they are NOT on the bill — tell the cashier. Do not re-send.\n`
              + cooked.map(i => item.labels?.[i.client_id ?? ''] ?? `${i.quantity} x ${i.product_id}`).join('\n')
              + `\n(${err?.message ?? 'Refused'})`,
          });
        } else {
          toast.error(`Items sent while offline could not be added: ${err?.message}. Please re-enter them.`, { duration: 15000 });
        }
        replayed.delete(item.id);
      }
    }
    // Written against the queue as it is now: entries added, or marked printed, while this ran are kept.
    const kept = new Map(remaining.map(r => [r.id, r]));
    const seen = new Set(snapshot.map(q => q.id));
    const queue = readQueue().flatMap(q => !seen.has(q.id) ? [q] : kept.has(q.id) ? [{ ...q, newOrder: kept.get(q.id)!.newOrder }] : []);
    writeQueue(queue);
    // Joined bills no entry is waiting for any more are forgotten.
    const joined = readJoined();
    if (Object.keys(joined).length) writeJoined(Object.fromEntries(Object.entries(joined).filter(([id]) => queue.some(q => q.orderId === id))));
  }

  static start() {
    window.addEventListener('online', () => void OfflineSyncEngine.sync());
    setInterval(() => void OfflineSyncEngine.sync(), 60000);
    void OfflineSyncEngine.sync();
    // Half the hour a reading is trusted, so there is always a fresh one (fails quietly until signed in).
    setInterval(() => void measureServerClock(), CLOCK_MS / 2);
    void measureServerClock();
  }
}
