import { describe, it, expect } from 'vitest';
import { round2, computeTax, presetDiscountAmount, taxInclusiveDue, splitDue, splitLineQty, withSplitLines, afterCancelQty } from './money';
import type { DiscountPreset } from '../app/models/types';

describe('round2', () => {
  it('rounds to two decimals', () => {
    expect(round2(1.005)).toBe(1.01);
    expect(round2(2.344)).toBe(2.34);
    expect(round2(10)).toBe(10);
  });

  it('rounds a half cent up like Postgres round(), despite float error', () => {
    expect(round2(9.35 * 0.9)).toBe(8.42);     // 8.415 is 8.41499… as a float
    expect(round2(2.3 * 0.95)).toBe(2.19);     // 2.185
    expect(round2(-1.005)).toBe(-1.01);        // away from zero, as Postgres
  });
});

describe('computeTax', () => {
  it('is zero when tax is disabled or rate/amount non-positive', () => {
    expect(computeTax(100, false, 6, false)).toBe(0);
    expect(computeTax(100, true, 0, false)).toBe(0);
    expect(computeTax(0, true, 6, false)).toBe(0);
    expect(computeTax(-5, true, 6, false)).toBe(0);
  });

  it('adds exclusive tax on top of the amount', () => {
    expect(computeTax(100, true, 6, false)).toBe(6);
    expect(computeTax(50, true, 10, false)).toBe(5);
    expect(computeTax(33.33, true, 6, false)).toBe(2); // 1.9998 → 2.00
  });

  it('backs inclusive tax out of the amount', () => {
    // 106 inclusive of 6% → tax portion is 6
    expect(computeTax(106, true, 6, true)).toBe(6);
    // 110 inclusive of 10% → tax portion is 10
    expect(computeTax(110, true, 10, true)).toBe(10);
  });
});

describe('presetDiscountAmount', () => {
  const pct = (v: number): DiscountPreset => ({ id: 'd', label: 'Student', type: 'percentage', value: v });
  const fixed = (v: number): DiscountPreset => ({ id: 'd', label: 'Staff', type: 'fixed', value: v });

  it('takes a percentage of the subtotal', () => {
    expect(presetDiscountAmount(100, pct(10))).toBe(10);
    expect(presetDiscountAmount(49.99, pct(10))).toBe(5); // 4.999 → 5.00
  });

  it('takes a fixed amount, capped at the subtotal', () => {
    expect(presetDiscountAmount(100, fixed(15))).toBe(15);
    expect(presetDiscountAmount(10, fixed(15))).toBe(10); // never discounts below zero
  });

  it('rounds a typed amount to whole cents, as pay_order does', () => {
    expect(presetDiscountAmount(100, fixed(1.005))).toBe(1.01);
    expect(presetDiscountAmount(100, fixed(2.344))).toBe(2.34);
  });

  it('is zero for a non-positive subtotal or value', () => {
    expect(presetDiscountAmount(0, pct(10))).toBe(0);
    expect(presetDiscountAmount(100, pct(0))).toBe(0);
    expect(presetDiscountAmount(100, fixed(0))).toBe(0);
  });
});

describe('taxInclusiveDue', () => {
  it('adds exclusive tax to what the guest owes', () => {
    expect(taxInclusiveDue(100, true, 6, false)).toBe(106);
    expect(taxInclusiveDue(50, true, 10, false)).toBe(55);
  });

  it('leaves the amount unchanged when tax is inclusive (already in the price)', () => {
    expect(taxInclusiveDue(106, true, 6, true)).toBe(106);
  });

  it('equals the amount when tax is disabled', () => {
    expect(taxInclusiveDue(100, false, 6, false)).toBe(100);
  });
});

describe('splitDue', () => {
  const noTax = [false, 0, false] as const;
  it('takes the guest % off their items before tax, rounding the net as the server', () => {
    expect(splitDue(41, { kind: 'pct', value: 10 }, ...noTax)).toEqual({ discount: 4.1, net: 36.9, tax: 0, due: 36.9 });
    expect(splitDue(9.35, { kind: 'pct', value: 10 }, ...noTax).due).toBe(8.42);
    expect(splitDue(2.3, { kind: 'pct', value: 5 }, ...noTax).due).toBe(2.19);
    expect(splitDue(12, { kind: 'pct', value: 100 }, ...noTax)).toEqual({ discount: 12, net: 0, tax: 0, due: 0 });
  });

  it('takes an RM amount off, never more than the items', () => {
    expect(splitDue(30, { kind: 'rm', value: 5 }, ...noTax)).toEqual({ discount: 5, net: 25, tax: 0, due: 25 });
    expect(splitDue(12, { kind: 'rm', value: 99 }, ...noTax)).toEqual({ discount: 12, net: 0, tax: 0, due: 0 });
  });

  it('adds exclusive tax on the discounted amount', () => {
    expect(splitDue(41, { kind: 'pct', value: 10 }, true, 6, false)).toEqual({ discount: 4.1, net: 36.9, tax: 2.21, due: 39.11 });
    expect(splitDue(54, { kind: 'rm', value: 4 }, true, 6, false).due).toBe(53);
    expect(splitDue(34.25, null, true, 6, false)).toEqual({ discount: 0, net: 34.25, tax: 2.06, due: 36.31 });
  });

  it('keeps inclusive tax inside the due', () => {
    expect(splitDue(41, { kind: 'pct', value: 10 }, true, 6, true)).toEqual({ discount: 4.1, net: 36.9, tax: 2.09, due: 36.9 });
  });

  it('is the plain tax-inclusive due with no discount', () => {
    expect(splitDue(50, null, true, 10, false).due).toBe(55);
  });
});

describe('splitLineQty', () => {
  it('defaults to the whole line and clamps a chosen count to 1..quantity', () => {
    expect(splitLineQty(4)).toBe(4);
    expect(splitLineQty(4, 1)).toBe(1);
    expect(splitLineQty(4, 0)).toBe(1);
    expect(splitLineQty(4, 9)).toBe(4);
    expect(splitLineQty(3, 4)).toBe(3);   // the line shrank (another tablet paid part of it)
  });
});

describe('withSplitLines', () => {
  const juice = { id: 'j', quantity: 4, price: 3.35, subtotal: 13.4, paid: false };
  const split = { fromId: 'j', fromQty: 4, row: { ...juice, id: 'n', quantity: 1, subtotal: 3.35 } };

  it('shrinks the original and adds the new line before the live bill shows the split', () => {
    expect(withSplitLines([juice], [split]).map(i => [i.id, i.quantity, i.subtotal])).toEqual([['j', 3, 10.05], ['n', 1, 3.35]]);
  });
  it('changes nothing once the live bill carries the split (or only half of it)', () => {
    const live = [{ ...juice, quantity: 3, subtotal: 10.05 }, { ...split.row }];
    expect(withSplitLines(live, [split])).toEqual(live);
    expect(withSplitLines([juice, split.row], [split]).map(i => i.quantity)).toEqual([3, 1]);   // INSERT arrived, UPDATE not yet
    expect(withSplitLines([{ ...juice, quantity: 3 }], [split]).map(i => i.id)).toEqual(['j', 'n']); // UPDATE arrived, INSERT not yet
  });
  it('a second split of the same line applies on top of the first', () => {
    const second = { fromId: 'j', fromQty: 3, row: { ...juice, id: 'm', quantity: 2, subtotal: 6.7 } };
    expect(withSplitLines([juice], [split, second]).map(i => [i.id, i.quantity])).toEqual([['j', 1], ['n', 1], ['m', 2]]);
  });
});

describe('afterCancelQty', () => {
  const items = [{ id: 'a', quantity: 4, name: 'tea' }, { id: 'b', quantity: 1, name: 'cake' }];

  it('drops the line when all of it is cancelled', () => {
    expect(afterCancelQty(items, 'a', 4)).toEqual([items[1]]);
    expect(afterCancelQty(items, 'b', 1)).toEqual([items[0]]);
  });
  it('keeps the rest when part of it is cancelled', () => {
    expect(afterCancelQty(items, 'a', 1)).toEqual([{ id: 'a', quantity: 3, name: 'tea' }, items[1]]);
  });
  it('shows the cut-off units as their own line when the split worked but the void did not', () => {
    expect(afterCancelQty(items, 'a', 3, 'n')).toEqual([
      { id: 'a', quantity: 1, name: 'tea' }, { id: 'n', quantity: 3, name: 'tea' }, items[1],
    ]);
  });
});
