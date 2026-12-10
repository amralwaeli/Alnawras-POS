/** Ticket age on the kitchen screen: "45m", "2h 05m", "1d 4h". */
export function formatAge(minutes: number): string {
  const m = Math.max(0, Math.floor(minutes));
  if (m < 60) return `${m}m`;
  if (m < 1440) return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
  return `${Math.floor(m / 1440)}d ${Math.floor((m % 1440) / 60)}h`;
}

/** When a ticket's clock starts: the newest item still to cook (pending/preparing), else the
 *  newest item shown, else the order's open time. A dessert added to a 3 h table is fresh. */
export function ticketStart(
  orderCreatedAt: Date | string,
  items: { status: string; addedAt?: Date | string }[],
): number {
  const t = (d?: Date | string) => (d ? new Date(d).getTime() : NaN);
  const newest = (list: typeof items) => Math.max(...list.map(i => t(i.addedAt)).filter(Number.isFinite));
  const cooking = newest(items.filter(i => i.status === 'pending' || i.status === 'preparing'));
  if (Number.isFinite(cooking)) return cooking;
  const any = newest(items);
  return Number.isFinite(any) ? any : t(orderCreatedAt);
}
