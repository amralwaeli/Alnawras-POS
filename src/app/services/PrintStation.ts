import { supabase } from '../../lib/supabase';
import { toast } from 'sonner';
import { isNativeApp } from '../../lib/platform';
import { PrintService, keepStationRunning, type PrintLine } from './PrintService';
import { activePrinters, reachablePrinters } from '../controllers/PrinterController';
import { AlertService } from './AlertService';
import { followUpName } from '../models/modifierLines';

/**
 * Print station (migration 0048). Waiter phones and customer QR orders can be on any
 * internet; the printers only answer on the restaurant's own network. The one device
 * on that network with "Print station" on (the cashier tablet) prints every kitchen,
 * drinks and cancel ticket: it claims what is waiting, prints it, and gives back what
 * a printer refused so it is tried again on the next round.
 */
const KEY = 'alnawras_print_station';
const POLL_MS = 15_000;

let running: { branchId: string; stop: () => void } | null = null;
let busy = false;
let again = false;
let watching = 0;   // sends whose tickets watchPrinting is still checking
let wakeTimer: ReturnType<typeof setTimeout> | undefined;
// The branch whose order_items feed RealtimeSyncEngine has live (a staff member is signed in).
let staffFeed: string | null = null;
let ownFeed: ReturnType<typeof supabase.channel> | null = null;
let feedNo = 0;
// A cancel ticket no printer took is not tried again for 15 s (as claim_print_jobs does for items with a print error).
const RETRY_MS = 15_000;
const cancelFailedAt = new Map<string, number>();
const coolingOff = (id: string) => (cancelFailedAt.get(id) ?? 0) > Date.now() - RETRY_MS;
// Confirms and give-backs that did not reach the server (id -> branch), sent again at the start of the next
// round. A claimed cancel has no lease: if its give-back were dropped, its ticket would never print.
const unconfirmed = new Map<string, string>();
const unreleased = new Map<string, string>();
const owed = (m: Map<string, string>, branchId: string) => [...m].filter(([, b]) => b === branchId).map(([id]) => id);

/** A round is running, an answer is still owed to the server, or a send is being checked: a reload would lose it. */
export const printWorkPending = () => busy || watching > 0 || unconfirmed.size > 0 || unreleased.size > 0;

const failedCall = (res: any) => !!res?.error;

export const isPrintStation = () => {
  try { return localStorage.getItem(KEY) === '1'; } catch { return false; }
};

export function setPrintStation(on: boolean, branchId: string | null) {
  try { on ? localStorage.setItem(KEY, '1') : localStorage.removeItem(KEY); } catch { /* storage blocked */ }
  if (on && branchId) startPrintStation(branchId); else stopPrintStation();
}

/** A change that gives the station work: a new unclaimed item, or a cancel of a printed one (a DELETE has no row). */
export const needsStation = (row: any) => !!row?.id && (row.status === 'cancelled'
  ? !!row.printed_at && !row.cancel_printed_at && !coolingOff(row.id)
  : !row.printed_at && !row.print_claimed_at);

/** New or cancelled items wake the station at once: one round at most 300 ms after the first change
 *  of a burst (later changes in it do not push it back); the timers catch anything realtime missed. */
export function wakePrintStation(branchId: string) {
  if (running?.branchId !== branchId || wakeTimer) return;
  wakeTimer = setTimeout(() => { wakeTimer = undefined; void runOnce(branchId); }, 300);
}

/** RealtimeSyncEngine says whether its order_items feed is live (and for which branch): the station
 *  rides on it, and only listens on its own while no staff member is signed in (PIN pad showing). */
export function setStaffFeed(branchId: string | null) {
  staffFeed = branchId;
  const want = running && staffFeed !== running.branchId ? running.branchId : null;
  if (ownFeed && !want) { void supabase.removeChannel(ownFeed); ownFeed = null; }
  if (want && !ownFeed) {
    // A new topic each time: the channel just removed may still be closing under the old one.
    ownFeed = supabase.channel(`print-station-${want}-${++feedNo}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'order_items', filter: `branch_id=eq.${want}` },
        (p: any) => { if (needsStation(p.new)) wakePrintStation(want); })
      .subscribe();
  }
}

export function startPrintStation(branchId: string) {
  if (!isNativeApp() || !isPrintStation()) return;
  if (running?.branchId === branchId) return;
  stopPrintStation();
  const soon = () => wakePrintStation(branchId);
  const timer = setInterval(() => void runOnce(branchId), POLL_MS);
  window.addEventListener('online', soon);
  // In the background Android pauses this page's timers: the app's service calls this every 5 s.
  (window as any).__smartposStationTick = () => void runOnce(branchId);
  void keepStationRunning(true);
  running = {
    branchId,
    stop: () => {
      clearTimeout(wakeTimer); wakeTimer = undefined; clearInterval(timer); window.removeEventListener('online', soon);
      delete (window as any).__smartposStationTick;
      void keepStationRunning(false);
    },
  };
  setStaffFeed(staffFeed);
  void runOnce(branchId);
}

export function stopPrintStation() {
  running?.stop();
  running = null;
  setStaffFeed(staffFeed);
}

/** One station round at a time: a wake during a round runs exactly one more round after it. */
async function runOnce(branchId: string) {
  if (busy) { again = true; return; }
  busy = true;
  try {
    do {
      again = false;
      if (!navigator.onLine) return;
      await settleOwed(branchId);
      const { data, error } = await supabase.rpc('claim_print_jobs', { p_branch_id: branchId });
      if (error || !data) return;
      await printClaimed(branchId, data.items ?? [], data.cancels ?? []);
    } while (again && running?.branchId === branchId);   // stopped or switched branch: no more rounds
  } finally {
    busy = false;
  }
}

/**
 * The ticket lines each station gets for one send: an item at its own station and at every
 * "also print at" station; a choice with its own station (e.g. the free juice of a family
 * meal) as a line of its own there, saying which item it is for (migration 0053).
 */
export function routeItems(items: any[], printedAt?: (station: string, id: string) => boolean): Map<string, any[]> {
  const out = new Map<string, any[]>();
  // A line a station already printed is left out before merging, so only what it has not printed prints.
  const add = (station: string, line: any) => { if (!printedAt?.(station, line.id)) out.set(station, [...(out.get(station) ?? []), line]); };
  for (const it of items) {
    const main = it.station || 'kitchen';
    const here = new Set([main, ...(it.also ?? [])]);
    // "Don't print the default" choices (Normal ice) never print (migration 0066).
    const mods: any[] = (Array.isArray(it.modifiers) ? it.modifiers : []).filter((m: any) => !m.hideOnTicket);
    const elsewhere = (m: any) => {
      if (m.parentOptionId) return null;                       // a follow-up goes where its choice goes
      const s = it.option_stations?.[m.optionId]; return s && !here.has(s) ? s : null;
    };
    const away = new Set(mods.filter(m => elsewhere(m)).map(m => m.optionId));
    // A choice made at another station is left off this item's ticket with its follow-ups (saves paper; staff match by bill number).
    const own = { ...it, modifiers: mods.filter(m => !elsewhere(m) && !away.has(m.parentOptionId)) };
    for (const s of here) add(s, own);
    for (const m of mods) {
      const s = elsewhere(m);
      if (s) add(s, {
        id: it.id, product_name: m.optionName, quantity: it.quantity, added_by_name: it.added_by_name, takeaway: it.takeaway,
        // Its Ice/Sugar print as this line's choices, its note as the line's note.
        modifiers: mods.filter(f => f.parentOptionId === m.optionId).map(({ parentOptionId: _p, ...f }) => ({ ...f, optionName: followUpName(f) })),
        ...(m.note ? { notes: m.note } : {}),
      });
    }
  }
  // Lines that would print the same (name, choices, notes, takeaway) become one "7 x Lemon Juice" row.
  for (const [station, lines] of out) {
    const merged = new Map<string, any>();
    for (const l of lines) {
      const key = JSON.stringify([l.product_name || l.productName, (l.modifiers ?? []).map((m: any) => [m.optionName || m.option_name, m.note || '', m.parentOptionId || '']), l.notes || '', !!l.takeaway]);
      const m = merged.get(key);
      if (!m) merged.set(key, { ...l, ids: [l.id] });
      else { m.quantity = Number(m.quantity) + Number(l.quantity); if (!m.ids.includes(l.id)) m.ids.push(l.id); }
    }
    out.set(station, [...merged.values()]);
  }
  return out;
}

type Job = { ids: string[]; cancel: boolean; station: string; ticket: PrintLine[] };

/** `station|item id` -> when this device printed it there. A line is never printed twice at a station:
 *  not on the station's own retry (the meal printed, its drinks ticket failed), not when Send again
 *  brings the same line back (same id), not when a confirm was lost and the claim ran out. */
const printedHere = new Map<string, number>();
// shortcut: memory only, so a station restarted between a print and its retry can print once more; upgrade to a per-station column if that shows up.

const stationsOf = (p: { stations?: string[] | null }) => (p.stations?.length ? p.stations : ['kitchen']);
const STATION_NAMES: Record<string, string> = { kitchen: 'KITCHEN', juice: 'DRINKS', shawarma: 'SHAWARMA' };  // as formatKitchenTicket

const stationName = (station: string) => {
  const n = STATION_NAMES[station] || station.toUpperCase();
  return n.charAt(0) + n.slice(1).toLowerCase();
};

/** First line of a ticket printed at the cashier because its station's printer did not take it. */
export const offlineBanner = (station: string) =>
  `*** ${stationName(station).toUpperCase()} PRINTER OFFLINE — take to ${stationName(station)} ***`;

/** Cashier printers to try for a ticket its station did not print; printers of that station already had their try. */
export function fallbackTargets<P extends { stations?: string[] | null }>(station: string, printers: P[]): P[] {
  if (station === 'cashier') return [];
  return printers.filter(p => stationsOf(p).includes('cashier') && !stationsOf(p).includes(station));
}

/** Sends again the confirms and give-backs that did not reach the server. Only before a claim: a give-back
 *  whose answer was lost may have landed, and repeated after the next claim it would free that claim. */
async function settleOwed(branchId: string) {
  const c = owed(unconfirmed, branchId);
  if (c.length && !failedCall(await supabase.rpc('confirm_print_jobs', { p_branch_id: branchId, p_item_ids: c }))) c.forEach(id => unconfirmed.delete(id));
  const r = owed(unreleased, branchId);
  if (r.length && !failedCall(await supabase.rpc('release_print_jobs', { p_branch_id: branchId, p_item_ids: [], p_cancel_ids: r }))) r.forEach(id => unreleased.delete(id));
}

export async function printClaimed(branchId: string, items: any[], cancels: any[]) {
  // A cancel no printer took in the last 15 s goes straight back, untried.
  const later = cancels.filter(c => coolingOff(c.id)).map(c => c.id as string);
  cancels = cancels.filter(c => !coolingOff(c.id));
  if (!items.length && !cancels.length && !later.length) return;
  const label = (r: any) => ({ orderType: r.order_type, tableNumber: r.table_number, billNumber: r.bill_number, customerName: r.customer_name });

  // One ticket per send (same bill, same moment) per station; one per cancelled item and station.
  const sends = new Map<string, any[]>();
  for (const it of items) sends.set(`${it.order_id}|${it.created_at}`, [...(sends.get(`${it.order_id}|${it.created_at}`) ?? []), it]);
  const jobs: Job[] = [
    ...[...sends.values()].flatMap(g => [...routeItems(g, (station, id) => printedHere.has(`${station}|${id}`))].map(([station, lines]) => ({
      ids: [...new Set(lines.flatMap(l => l.ids ?? [l.id]))] as string[], cancel: false, station,
      ticket: PrintService.formatKitchenTicket(label(g[0]), lines, station, g[0].add_on),
    }))),
    ...cancels.flatMap(c => [...new Set([c.station || 'kitchen', ...(c.also ?? [])])].map(station => ({
      ids: [c.id], cancel: true, station,
      ticket: PrintService.formatCancelTicket(label(c), c, c.by || '', c.reason || undefined),
    }))),
  ];

  const printers = reachablePrinters(branchId);
  // For `covered` below. A USB printer on another tablet counts too: its tickets go to the cashier or back, never
  // confirmed unprinted. Read now: the list can be refreshed while the tickets are being sent.
  const all = activePrinters(branchId);
  const printedOk = new Set<Job>();
  // Printers in parallel, one job at a time per printer (most take a single connection).
  await Promise.all(printers.map(async p => {
    for (const job of jobs.filter(j => stationsOf(p).includes(j.station))) {
      const res = await PrintService.sendToPrinter({ printerIp: p.ipAddress!, printerPort: p.port || 9100, bytes: PrintService.render(job.ticket, p.paperWidth) });
      if (res.success) printedOk.add(job);
      else {
        toast.error(`Printer ${p.name || p.ipAddress} not reachable — will retry`, { id: `print-station-${p.id}` });
      }
    }
  }));

  // A ticket counts as printed when any printer of its station took it; a station with no
  // printer has nothing to print (e.g. a kitchen screen). The rest go back, with the reason
  // the waiter sees, and are tried again on the next round.
  // An item printed on several tickets is printed only when all of them printed.
  const covered = (j: Job) => all.some(p => stationsOf(p).includes(j.station));

  // A station printer that did not take its ticket (e.g. the shawarma printer dropped off
  // the network): print it at the cashier with a banner saying where to take it.
  // One ticket at a time, first cashier printer that takes it; rare, so speed does not matter.
  for (const job of jobs.filter(j => covered(j) && !printedOk.has(j))) {
    const ticket: PrintLine[] = [{ text: offlineBanner(job.station), style: 'bold', align: 'center' }, ...job.ticket];
    for (const p of fallbackTargets(job.station, printers)) {
      const res = await PrintService.sendToPrinter({ printerIp: p.ipAddress!, printerPort: p.port || 9100, bytes: PrintService.render(ticket, p.paperWidth) });
      if (!res.success) continue;
      printedOk.add(job);
      toast.warning(`${stationName(job.station)} printer offline — printed at ${p.name || p.ipAddress}`, { id: `print-fallback-${job.station}-${p.id}` });
      break;
    }
  }
  const now = Date.now();
  for (const [k, t] of printedHere) if (t < now - 12 * 3600_000) printedHere.delete(k);   // claims only go back 12 hours
  for (const j of printedOk) if (!j.cancel) for (const id of j.ids) printedHere.set(`${j.station}|${id}`, now);
  const failed = jobs.filter(j => covered(j) && !printedOk.has(j));
  for (const { station } of failed) if (!printers.some(p => stationsOf(p).includes(station))) {
    toast.error(`${stationName(station)} printer is plugged into another tablet`, { id: `print-elsewhere-${station}` });
  }
  for (const [k, t] of cancelFailedAt) if (t < now - RETRY_MS) cancelFailedAt.delete(k);
  for (const j of failed) if (j.cancel) for (const id of j.ids) cancelFailedAt.set(id, now);
  const failedItems = new Set(failed.filter(j => !j.cancel).flatMap(j => j.ids));
  // From the claimed items, not the jobs: an item every station already printed has no job left.
  const done = [...new Set(items.map(i => i.id as string))].filter(id => !failedItems.has(id));
  if (done.length && failedCall(await supabase.rpc('confirm_print_jobs', { p_branch_id: branchId, p_item_ids: done }))) {
    done.forEach(id => unconfirmed.set(id, branchId));
  }
  if (failed.length || later.length) {
    // Each item goes back with the stations that did not get it: the waiter's alert names them.
    const failedAt = new Map<string, string[]>();
    for (const j of failed) if (!j.cancel) for (const id of j.ids) failedAt.set(id, [...(failedAt.get(id) ?? []), j.station]);
    const byError = new Map<string, string[]>();
    for (const [id, st] of failedAt) { const e = notPrintedReason(st); byError.set(e, [...(byError.get(e) ?? []), id]); }
    const groups = byError.size ? [...byError] : [['Printer did not print', []] as [string, string[]]];
    for (const [i, [error, ids]] of groups.entries()) {
      const cancelIds = i ? [] : [...new Set([...failed.filter(j => j.cancel).flatMap(j => j.ids), ...later])];
      const res = await supabase.rpc('release_print_jobs', { p_branch_id: branchId, p_item_ids: ids, p_error: error, p_cancel_ids: cancelIds });
      // An item not given back is claimed again when its lease runs out; a cancel has no lease.
      if (failedCall(res)) cancelIds.forEach(id => unreleased.set(id, branchId));
    }
  }
}

/** "The drinks printer did not get it", "The kitchen, drinks and shawarma printers did not get it". */
export function notPrintedReason(stations: string[]) {
  const names = [...new Set(stations)].map(s => stationName(s).toLowerCase());
  const list = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0];
  return `The ${list} printer${names.length > 1 ? 's' : ''} did not get it`;
}

/**
 * On the phone that sent the order: checks that its kitchen tickets really printed. Items
 * whose ticket did not print (a printer refused it, or nothing printed it in 25 seconds,
 * e.g. the cashier tablet is off) are taken off the bill (migration 0050), and a beeping
 * full-screen alert says NOT PRINTED with Send again (adds the same lines back as a new send).
 * Items a station is printing right now are left alone and checked again.
 */
export function watchPrinting(o: {
  branchId: string; orderId: string; ids: string[]; label: string; dropEmptyBill: boolean;
  resend: (removedIds: string[], billDropped: boolean) => Promise<{ success: boolean; error?: string }>;
}) {
  const started = Date.now();
  let pending = [...o.ids];
  watching++;
  const check = async () => {
    const { data, error } = await supabase.from('order_items')
      .select('id, printed_at, print_error, product_name, quantity').in('id', pending);
    if (!error) {
      const unprinted = (data ?? []).filter((r: any) => !r.printed_at);
      pending = unprinted.map((r: any) => r.id);
      if (!pending.length) return;                       // all printed
      if (unprinted.some((r: any) => r.print_error) || Date.now() - started > 25_000) {
        const { data: w, error: wErr } = await supabase.rpc('withdraw_unprinted_items', {
          p_branch_id: o.branchId, p_order_id: o.orderId, p_item_ids: pending, p_drop_empty_bill: o.dropEmptyBill,
        });
        const removed: string[] = wErr ? [] : (w?.removed ?? []);
        if (removed.length) {
          const gone = unprinted.filter((r: any) => removed.includes(r.id));
          showNotPrinted(o, removed, !!w?.bill_dropped,
            gone.map((r: any) => ({ name: `${r.quantity} x ${r.product_name}`, reason: r.print_error || '' })));
          pending = pending.filter(id => !removed.includes(id));
        }
      }
    }
    if (pending.length && Date.now() - started < 30 * 60_000) return setTimeout(run, error ? 5000 : 3000);
  };
  // Counted until no further check is coming, also when one throws.
  const run = async () => {
    let next: unknown;
    try { next = await check(); } finally { if (!next) watching--; }
  };
  setTimeout(run, 2500);
}

/**
 * On the device that took the payment of a Pay now bill (0090): its tickets print only now. The food is paid, so
 * nothing is taken off the bill: the same alert says what the kitchen does not have yet, and goes when it prints.
 */
export async function watchPaidPrinting(o: { branchId: string; orderId: string; label: string }) {
  if (!activePrinters(o.branchId).length) return;
  const started = Date.now();
  const id = `print-${o.orderId}`;
  let told = false;
  watching++;
  try {
    for (let wait = 2500; Date.now() - started < 30 * 60_000; wait = 3000) {
      await new Promise(r => setTimeout(r, wait));
      const { data, error } = await supabase.from('order_items')
        .select('id, printed_at, print_error, product_name, quantity').eq('order_id', o.orderId).neq('status', 'cancelled');
      if (error) continue;
      const unprinted = (data ?? []).filter((r: any) => !r.printed_at);
      if (!unprinted.length) { AlertService.dismiss(id); return; }
      if (!told && !unprinted.some((r: any) => r.print_error) && Date.now() - started <= 25_000) continue;
      const alert = {
        id, kind: 'print' as const, title: `${o.label} — NOT PRINTED`,
        body: paidNotPrintedBody(unprinted.map((r: any) => ({ name: `${r.quantity} x ${r.product_name}`, reason: r.print_error || '' }))),
      };
      if (told) AlertService.update(alert); else AlertService.push(alert);   // update: nothing once staff acknowledged it
      told = true;
    }
  } finally { watching--; }
}

/** The alert's text for a bill that is already paid: nothing was removed and there is nothing to send again. */
export function paidNotPrintedBody(lines: { name: string; reason: string }[]) {
  const reasons = [...new Set(lines.map(l => l.reason || 'The cashier tablet did not print it'))];
  return `${reasons.join('. ')}:\n${lines.map(l => l.name).join('\n')}\n\n`
    + 'This bill is PAID, so the items stay on it. The cashier tablet (Print station on) keeps trying. Check the printer, and tell the kitchen now.';
}

/** Each line under its own reason: only the stations a reason names are missing it (a meal's kitchen ticket may have printed). */
export function notPrintedBody(lines: { name: string; reason: string }[]) {
  const byReason = new Map<string, string[]>();
  for (const l of lines) byReason.set(l.reason, [...(byReason.get(l.reason) ?? []), l.name]);
  const check = [[...byReason.keys()].some(r => r) && 'printer', byReason.has('') && 'cashier tablet (Print station on)'].filter(Boolean);
  return [...byReason].map(([reason, names]) =>
    `${reason ? `${reason}, so it was taken off the bill:` : 'The cashier tablet did not print it. The kitchen does not have it, so it was taken off the bill:'}\n${names.join('\n')}`,
  ).join('\n\n') + `\nCheck the ${check.join(' and the ')}, then press Send again.`;
}

function showNotPrinted(o: Parameters<typeof watchPrinting>[0], removed: string[], billDropped: boolean, lines: { name: string; reason: string }[]) {
  const id = `print-${removed[0]}`;
  let tapped = false;
  AlertService.push({
    id, kind: 'print', title: `${o.label} — NOT PRINTED`,
    body: notPrintedBody(lines),
    action: {
      label: 'Send again',
      run: async () => {
        if (tapped) return;                              // one send per alert, however often it is tapped
        tapped = true;
        AlertService.dismiss(id);
        const res = await o.resend(removed, billDropped);
        if (res.success) toast.success('Sent again');
        else { toast.error(`Not sent: ${res.error}`); showNotPrinted(o, removed, billDropped, lines); }
      },
    },
    dismissLabel: "Don't send",
  });
}
