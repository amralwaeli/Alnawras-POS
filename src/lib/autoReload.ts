import { OfflineSyncEngine } from '../app/services/OfflineSyncEngine';
import { printWorkPending } from '../app/services/PrintStation';

const IDLE_MS = 5 * 60_000;
// A customer's cart, or their "Order placed", is only on that page; the next scan opens the new build.
export const CUSTOMER_PAGE = /^#\/(order|pickup)\//;
// Watched, not touched: on a staff device a reload ends at the PIN pad, and nobody would see the next order.
const WATCHED_SCREEN = /^#\/(kitchen|customer-monitor|fingerprint-checkin)/;
// An open window (every one has a full-screen backdrop: payment, refund, alert), an item in a staff cart
// not sent yet (its remove button), the menu layout being arranged.
const IN_USE = '.fixed.inset-0, [role="dialog"], [title="Remove (not sent)"], [data-cell]';
// Typed (marked in main.tsx) and still on the page. Text left in a search box does not count, nor a dropdown: it is never empty.
const TYPED = '[data-typed]:not(select):not([placeholder^="Search"])';

/** May the page reload itself for an update now, without losing anything? A person's "Update now" does not ask. */
export function mayReload(lastTouch: number, backOnScreen: boolean, doc: Document = document): boolean {
  return Date.now() - lastTouch >= IDLE_MS
    && doc.visibilityState === 'visible'
    && !['INPUT', 'TEXTAREA', 'SELECT'].includes(doc.activeElement?.tagName ?? '')
    && !CUSTOMER_PAGE.test(doc.location.hash)
    && (backOnScreen || !WATCHED_SCREEN.test(doc.location.hash))
    && !doc.querySelector(IN_USE)
    && ![...doc.querySelectorAll<HTMLInputElement>(TYPED)].some(field => field.value)
    // Sends still waiting for the internet are saved, but the check that they print after it is only in memory.
    && OfflineSyncEngine.pendingCount() === 0
    && !printWorkPending();
}
