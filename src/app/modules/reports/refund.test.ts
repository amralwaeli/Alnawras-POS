import { describe, it, expect } from 'vitest';
import { refundEstimate } from './refund';

const items = [
  { id: 'a', amount: 30, cancelled: false, refundId: null },
  { id: 'b', amount: 10, cancelled: false, refundId: null },
  { id: 'c', amount: 50, cancelled: true, refundId: null },
];

describe('refundEstimate', () => {
  it('whole bill = total minus what was already refunded', () => {
    expect(refundEstimate(36, 0, items, null)).toBe(36);
    expect(refundEstimate(36, 27, items, null)).toBe(9);
  });

  it('chosen items get their share of the bill total (after discount/tax), ignoring cancelled items', () => {
    expect(refundEstimate(36, 0, items, ['a'])).toBe(27);       // 36 x 30/40
    expect(refundEstimate(10, 0, items, ['b'])).toBe(2.5);
    expect(refundEstimate(10, 0, items, [])).toBe(0);
  });

  it('the last items refunded take exactly what is left', () => {
    const half = items.map(i => i.id === 'a' ? { ...i, refundId: 'r1' } : i);
    expect(refundEstimate(10, 7.49, half, ['b'])).toBe(2.51);
  });

  // Split bills (0073): each item gives back what its own guest's payment took for it, as refund_order does.
  const it_ = (id: string, amount: number, paymentId: string) => ({ id, amount, cancelled: false, refundId: null, paymentId });
  it('mixed discounts: A paid 18 for 20 (10% off), B paid 20 — not 19 / 19', () => {
    const its = [it_('a', 20, 'p1'), it_('b', 20, 'p2')];
    const pays = [{ id: 'p1', amount: 18, itemIds: ['a'] }, { id: 'p2', amount: 20, itemIds: ['b'] }];
    expect(refundEstimate(38, 0, its, ['a'], pays)).toBe(18);
    expect(refundEstimate(38, 0, its, ['b'], pays)).toBe(20);
  });

  it('100% off: the free item refunds 0, the paid one what was paid (not 12.50)', () => {
    const its = [it_('f', 12, 'p1'), it_('b', 20, 'p2')];
    const pays = [{ id: 'p1', amount: 0, itemIds: ['f'] }, { id: 'p2', amount: 20, itemIds: ['b'] }];
    expect(refundEstimate(20, 0, its, ['f'], pays)).toBe(0);
    expect(refundEstimate(20, 0, its, ['b'], pays)).toBe(20);
  });

  it('exclusive tax, part of a multi-item payment, one rounding, the last takes what is left (as the 0073 SQL test)', () => {
    const its = [it_('a', 15, 'p1'), it_('b', 26, 'p1'), it_('c', 40, 'p2'), it_('d', 14, 'p2')];
    const pays = [{ id: 'p1', amount: 39.11, itemIds: ['a', 'b'] }, { id: 'p2', amount: 53, itemIds: ['c', 'd'] },
                  { id: 'cash', amount: 1, itemIds: [] }];
    expect(refundEstimate(92.11, 0, its, ['a'], pays)).toBe(14.31);         // 39.11 x 15/41
    expect(refundEstimate(92.11, 0, its, ['a', 'c'], pays)).toBe(53.57);    // 14.3085 + 39.2593, rounded once
    const done = its.map(i => i.id === 'a' || i.id === 'c' ? { ...i, refundId: 'r' } : i);
    expect(refundEstimate(92.11, 53.57, done, ['b', 'd'], pays)).toBe(38.54);
  });

  it('whole-bill payments (item_ids empty) keep the share of the total', () => {
    const its = [it_('a', 30, 'p1'), it_('b', 10, 'p1')];
    expect(refundEstimate(36, 0, its, ['a'], [{ id: 'p1', amount: 20, itemIds: [] }])).toBe(27);
  });
});
