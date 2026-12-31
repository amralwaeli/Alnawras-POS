/**
 * The cashier POS's second, customer-facing screen (Android app 1.6+): CustomerDisplayPlugin.java shows
 * public/customer-screen.html there and hands it what is sent here. In a browser, in an older app and
 * without a second screen all of this does nothing, and it never throws: a payment must not notice it.
 */
import { Capacitor, registerPlugin } from '@capacitor/core';
import { isNativeApp } from '../../lib/platform';
import { fmt } from '../../lib/currency';

const CustomerDisplay = registerPlugin<{ show(o: { data: string }): Promise<void> }>('CustomerDisplay');

const THANKS_MS = 8000;
const STARTED_KEY = 'smartpos_customer_display';
// A new number each time the app starts: the page then reloads itself, so a new release replaces it too.
const session = Date.now();
let brand = { name: '', logo: '' };
let screen: 'welcome' | 'bill' | 'paid' = 'welcome';
let thanks: ReturnType<typeof setTimeout> | undefined;

function send(next: typeof screen, data: object = {}) {
  clearTimeout(thanks);
  screen = next;
  try {
    if (!sessionStorage.getItem(STARTED_KEY) || !isNativeApp() || !Capacitor.isPluginAvailable('CustomerDisplay')) return;
    CustomerDisplay.show({ data: JSON.stringify({ session, screen, ...brand, ...data }) }).catch(() => {});
  } catch { /* the customer's screen is only an extra */ }
}

/** Someone who takes payments signed in on this device: use its second screen from now on. Kept for the
 *  session, so after a reload the first welcome still clears a bill left on that screen. */
export function startCustomerDisplay() {
  try { sessionStorage.setItem(STARTED_KEY, '1'); } catch { /* storage blocked: the screen stays as it is */ }
}

/** The restaurant on the welcome page. No name (signed out, still loading) keeps the last one. */
export function setDisplayBrand(name?: string, logo?: string) {
  if (name) brand = { name, logo: logo ?? '' };
  if (screen === 'welcome') send('welcome');
}

export function showBill(b: {
  items: { name: string; quantity: number; price: number }[];
  subtotal: number; discount: number; tax: number; taxLabel: string; total: number;
  /** Payment QR picture: an https or data: URL. */
  qr?: string | null;
}) {
  send('bill', {
    items: b.items.map(i => ({ name: i.name, qty: i.quantity, price: fmt(i.price * i.quantity) })),
    rows: b.discount > 0 || b.tax > 0 ? [
      { label: 'Subtotal', value: fmt(b.subtotal) },
      ...(b.discount > 0 ? [{ label: 'Discount', value: fmt(-b.discount) }] : []),
      ...(b.tax > 0 ? [{ label: b.taxLabel, value: fmt(b.tax) }] : []),
    ] : [],
    total: fmt(b.total),
    qr: b.qr ?? '',
  });
}

/** "Thank you" for a few seconds, then the welcome page. */
export function showPaid(change = 0) {
  send('paid', { change: change >= 0.005 ? fmt(change) : '' });
  thanks = setTimeout(() => send('welcome'), THANKS_MS);
}

/** The payment window closed: back to the welcome page (a "Thank you" stays its few seconds). */
export function billClosed() {
  if (screen === 'bill') send('welcome');
}
