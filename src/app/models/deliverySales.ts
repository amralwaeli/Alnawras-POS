import { localDateStr } from '../../lib/date';

/** Grab and foodpanda sales, typed per shift (migration 0083). The delivery companies settle this money
 *  separately: never add it to revenue, payment methods, expected cash, expenses or total_sales. */
export const DELIVERY_APPS = [{ key: 'grab_sales', label: 'Grab' }, { key: 'foodpanda_sales', label: 'foodpanda' }] as const;
export type DeliveryKey = typeof DELIVERY_APPS[number]['key'];
/** null or missing = not entered; 0 = entered, no sales. */
export type DeliveryAmounts = Partial<Record<DeliveryKey, number | null>>;
/** What is typed in the two boxes; a box nobody touched is missing. */
export type DeliveryTyped = Partial<Record<DeliveryKey, string>>;

export const NOT_ENTERED = 'Not entered';
export const DELIVERY_NOTE = 'Paid separately by Grab and foodpanda. Not included in revenue.';

/** Grab + foodpanda; null when neither was entered. */
export const deliveryTotal = (a: DeliveryAmounts): number | null =>
  a.grab_sales == null && a.foodpanda_sales == null ? null : Number(a.grab_sales ?? 0) + Number(a.foodpanda_sales ?? 0);

/** Every box that was touched (an emptied one = not entered), or the message to show. Never compared with the amount
 *  on this screen: that copy may be old, and the typed amount would be dropped. */
export function deliveryChanges(typed: DeliveryTyped): { changes: DeliveryAmounts } | { error: string } {
  const changes: DeliveryAmounts = {};
  for (const { key, label } of DELIVERY_APPS) {
    const text = typed[key]?.trim();
    if (text === undefined) continue;
    if (text && !/^\d{1,8}(\.\d{0,2})?$/.test(text)) return { error: `Enter the ${label} amount as a number, for example 120.50` };
    changes[key] = text ? Number(text) : null;
  }
  return { changes };
}

export interface DeliveryShift extends DeliveryAmounts { id: string; opened_at: string; user_name: string }
export interface DeliveryDay extends DeliveryAmounts { day: string; total: number | null; shifts: DeliveryShift[] }

const add = (list: DeliveryAmounts[], key: DeliveryKey) =>
  list.reduce<number | null>((sum, a) => (a[key] == null ? sum : (sum ?? 0) + Number(a[key])), null);

/** Added up per app; an app nobody entered stays null. */
export const sumDelivery = (list: DeliveryAmounts[]): DeliveryAmounts =>
  ({ grab_sales: add(list, 'grab_sales'), foodpanda_sales: add(list, 'foodpanda_sales') });

/** One row per local day, newest first. A shift counts on the day it was OPENED: one that ends after midnight is still that day's. */
export function deliveryDays(shifts: DeliveryShift[]): DeliveryDay[] {
  const days = new Map<string, DeliveryShift[]>();
  for (const s of shifts) {
    const day = localDateStr(new Date(s.opened_at));
    days.set(day, [...(days.get(day) ?? []), s]);
  }
  return [...days].sort(([a], [b]) => b.localeCompare(a)).map(([day, list]) => {
    const sums = sumDelivery(list);
    return { day, ...sums, total: deliveryTotal(sums), shifts: list };
  });
}
