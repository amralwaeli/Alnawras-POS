/**
 * Pure money helpers — tax, preset discounts, and split-payment dues.
 *
 * Extracted from PaymentModal so the arithmetic that decides what a customer
 * pays is (a) in one place, (b) unit-testable in isolation, and (c) reusable by
 * the receipt/report paths. No React, no Supabase — just numbers in, numbers
 * out. All amounts are in the branch currency's major unit (e.g. RM), rounded
 * to 2 decimals at the boundary.
 */

import type { DiscountPreset } from '../app/models/types';

/**
 * Round to whole cents, half away from zero — as Postgres round(x, 2) does. toFixed(8) first drops the
 * float error (8.415 is stored as 8.41499…), so a half cent always rounds up and the screen matches the server.
 */
export function round2(n: number): number {
  return Math.sign(n) * Math.round(+(Math.abs(n) * 100).toFixed(8)) / 100;
}

/**
 * Tax on a post-discount amount for the given branch tax settings.
 *  - exclusive (taxInclusive=false): tax is added on top → rate% of the amount.
 *  - inclusive (taxInclusive=true): the amount already contains tax → back it out.
 * Returns 0 when tax is off, the rate is non-positive, or the amount is ≤ 0.
 */
export function computeTax(
  netAmount: number,
  taxEnabled: boolean,
  taxRate: number,
  taxInclusive: boolean,
): number {
  if (!taxEnabled || taxRate <= 0 || netAmount <= 0) return 0;
  const raw = taxInclusive
    ? netAmount - netAmount / (1 + taxRate / 100)
    : netAmount * (taxRate / 100);
  return round2(raw);
}

/**
 * The discount amount a one-tap preset applies to a subtotal. A percentage
 * preset takes rate% of the subtotal; a fixed preset takes its value but never
 * more than the subtotal (can't discount below zero).
 */
export function presetDiscountAmount(subtotal: number, preset: DiscountPreset): number {
  if (subtotal <= 0 || preset.value <= 0) return 0;
  return preset.type === 'percentage'
    ? round2(subtotal * (preset.value / 100))
    : round2(Math.min(preset.value, subtotal));   // whole cents, as pay_order rounds the discount
}

/**
 * What a guest actually owes for a selected pre-tax amount, matching what the
 * split-payment RPC charges: exclusive tax is added on top; inclusive tax is
 * already in the amount, so the due equals the amount.
 */
export function taxInclusiveDue(
  netAmount: number,
  taxEnabled: boolean,
  taxRate: number,
  taxInclusive: boolean,
): number {
  const tax = computeTax(netAmount, taxEnabled, taxRate, taxInclusive);
  return taxInclusive ? netAmount : round2(netAmount + tax);
}

/** One split guest's own discount: a % of their items, or an RM amount. */
export type GuestDiscount = { kind: 'pct' | 'rm'; value: number } | null;

/**
 * What one split-by-item guest owes, as pay_order_items (0073) charges it: the guest's own
 * discount comes off their items (a % rounds the net, as 0058 did; RM is capped at the items),
 * then tax is applied exactly as taxInclusiveDue does.
 */
export function splitDue(
  subtotal: number,
  disc: GuestDiscount,
  taxEnabled: boolean,
  taxRate: number,
  taxInclusive: boolean,
): { discount: number; net: number; tax: number; due: number } {
  const net = !disc ? round2(subtotal)
    : disc.kind === 'pct' ? round2(subtotal * (1 - Math.min(Math.max(round2(disc.value), 0), 100) / 100))
    : round2(subtotal - Math.min(Math.max(round2(disc.value), 0), subtotal));
  const due = taxInclusiveDue(net, taxEnabled, taxRate, taxInclusive);
  const tax = taxInclusive ? computeTax(net, taxEnabled, taxRate, true) : round2(due - net);
  return { discount: round2(subtotal - net), net, tax, due };
}

/** Split-by-item: how many units of a line this guest pays — all by default, else 1..quantity. */
export function splitLineQty(quantity: number, chosen?: number): number {
  const n = Math.max(1, Math.floor(Number(quantity) || 1));
  return chosen == null ? n : Math.min(Math.max(1, Math.floor(chosen)), n);
}

/**
 * The items left on screen after cancelling `qty` of line `id`: all of it drops the line, part of it
 * leaves the rest; `keptId` (split done, void failed) adds the cut-off units back as their own line.
 */
export function afterCancelQty<T extends { id: string; quantity: number }>(items: T[], id: string, qty: number, keptId?: string): T[] {
  return items.flatMap(i => {
    if (i.id !== id) return [i];
    const n = splitLineQty(i.quantity);
    const k = splitLineQty(n, qty);
    if (k >= n) return [];
    return keptId ? [{ ...i, quantity: n - k }, { ...i, id: keptId, quantity: k }] : [{ ...i, quantity: n - k }];
  });
}

/** A line this device split (split_order_item, 0067): `row` is the new line cut off a line of `fromQty`. */
export interface SplitLine { fromId: string; fromQty: number; row: { id: string; quantity: number; price: number } }

/**
 * The bill's items with this device's splits applied until the live copy shows them:
 * the original shrinks only while it still has its old quantity, the new line is added
 * only while it is missing, so a live update that already carries a split changes nothing.
 */
export function withSplitLines<T extends { id: string; quantity?: number; price?: number; subtotal?: number }>(
  items: T[], splits: SplitLine[],
): T[] {
  let out = items;
  for (const s of splits) {   // in split order, so a second split of the same line applies on top
    const left = s.fromQty - s.row.quantity;
    out = out.map(i => i.id === s.fromId && Number(i.quantity) === s.fromQty
      ? { ...i, quantity: left, subtotal: round2(Number(i.price ?? 0) * left) } : i);
    if (!out.some(i => i.id === s.row.id)) out = [...out, s.row as unknown as T];
  }
  return out;
}
