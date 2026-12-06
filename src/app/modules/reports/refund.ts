import { round2 } from '../../../lib/money';

/** What a refund should come to — the same formula as the refund_order RPC (0059, priced per payment by 0073):
 *  the whole remaining bill, or chosen items that are the last ones left, = total − refunded so far.
 *  Otherwise each chosen item gives back what its own split payment took for it
 *  (payment amount × item / that payment's items); an item no split payment lists (whole-bill pay)
 *  gets its share of the bill total by subtotal of all non-cancelled items. One rounding, capped at what is left. */
export function refundEstimate(
  total: number,
  refundedSoFar: number,
  items: { id: string; amount: number; cancelled: boolean; refundId: string | null; paymentId?: string | null }[],
  chosen: string[] | null,
  payments: { id?: string; amount: number; itemIds?: string[] }[] = [],
): number {
  const remaining = round2(total - refundedSoFar);
  const live = items.filter(i => !i.cancelled);
  const left = live.filter(i => !i.refundId);
  if (chosen === null || (left.length > 0 && left.every(i => chosen.includes(i.id)))) return Math.max(0, remaining);
  const all = live.reduce((s, i) => s + i.amount, 0);
  const raw = left.filter(i => chosen.includes(i.id)).reduce((s, i) => {
    const p = payments.find(p => p.id != null && p.id === i.paymentId && p.itemIds?.includes(i.id));
    const paySub = p ? live.filter(x => x.paymentId === p.id).reduce((t, x) => t + x.amount, 0) : 0;
    return s + (p ? (paySub > 0 ? p.amount * i.amount / paySub : 0) : all > 0 ? total * i.amount / all : 0);
  }, 0);
  return Math.min(remaining, round2(raw));
}
