/**
 * Takeaway part of a dine-in cart line (migration 0072): "4 x Chicken, 1 takeaway".
 * The cart keeps one line with takeawayQty; on send it becomes up to two lines.
 */

/** 0 ≤ t ≤ n, whole numbers. */
export const clampTakeaway = (t: number | undefined, n: number) =>
  Math.max(0, Math.min(Math.floor(t ?? 0), n));

/** n−t plain + t with takeaway: true; t = n is one takeaway line. Lines already split pass through. */
export function splitTakeaway<T extends { quantity: number; takeawayQty?: number; takeaway?: boolean }>(items: T[]): T[] {
  return items.flatMap(({ takeawayQty, ...rest }) => {
    const it = rest as T;
    const t = clampTakeaway(takeawayQty, it.quantity);
    if (!t) return [it];
    if (t >= it.quantity) return [{ ...it, takeaway: true }];
    return [{ ...it, quantity: it.quantity - t }, { ...it, quantity: t, takeaway: true }];
  });
}

/** " (Takeaway)" after an item name on bills, receipts and the table screen. */
export const takeawaySuffix = (item: { takeaway?: boolean }) => (item.takeaway ? ' (Takeaway)' : '');
