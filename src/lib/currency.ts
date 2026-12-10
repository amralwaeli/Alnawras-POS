import { round2 } from './money';

/** Shown before every amount. Per branch (branch_settings.currency), set on load. */
export let CURRENCY = 'RM';
export function setCurrency(c: string | null | undefined) { if (c && c.trim()) CURRENCY = c.trim(); }

/** Compute the real order total from items (DB total may be 0 if items were
 *  inserted directly without updating the orders row). */
export function orderTotal(order: any): number {
  const dbTotal = Number(order?.total ?? 0);
  if (dbTotal > 0) return dbTotal;
  return (order?.items ?? []).filter((i: any) => i.status !== 'cancelled').reduce(
    (s: number, i: any) => s + Number(i.price ?? 0) * Number(i.quantity ?? 1),
    0
  );
}

export function orderSubtotal(order: any): number {
  const db = Number(order?.subtotal ?? 0);
  if (db > 0) return db;
  return orderTotal(order);
}

const GROUPED = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** "RM 48,031.50"; a negative is "-RM 50.00" (plain hyphen, so thermal printers print it as text). */
export function fmt(amount: number): string {
  const n = round2(Number(amount) || 0);
  return `${n < 0 ? '-' : ''}${CURRENCY} ${GROUPED.format(Math.abs(n))}`;
}
