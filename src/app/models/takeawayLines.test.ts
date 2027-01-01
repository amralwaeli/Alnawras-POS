import { describe, it, expect } from 'vitest';
import { clampTakeaway, splitTakeaway, takeawayAddOnBlock } from './takeawayLines';

describe('takeaway cart lines', () => {
  it('clamps t to 0..n', () => {
    expect([clampTakeaway(5, 3), clampTakeaway(-1, 3), clampTakeaway(undefined, 3), clampTakeaway(2, 3)]).toEqual([3, 0, 0, 2]);
  });

  it('splits 1 of 4 into 3 plain + 1 takeaway; all and none stay one line', () => {
    const base = { productId: 'chicken', notes: 'spicy', price: 10 };
    expect(splitTakeaway([{ ...base, quantity: 4, takeawayQty: 1 }])).toEqual([
      { ...base, quantity: 3 }, { ...base, quantity: 1, takeaway: true }]);
    expect(splitTakeaway([{ ...base, quantity: 2, takeawayQty: 2 }])).toEqual([{ ...base, quantity: 2, takeaway: true }]);
    expect(splitTakeaway([{ ...base, quantity: 2, takeawayQty: 0 }, { ...base, quantity: 1 }])).toEqual([
      { ...base, quantity: 2 }, { ...base, quantity: 1 }]);
  });

  it('is idempotent (a resend of already split lines is unchanged) and clamps stale counts', () => {
    const once = splitTakeaway([{ productId: 'x', quantity: 3, takeawayQty: 9 }]);
    expect(once).toEqual([{ productId: 'x', quantity: 3, takeaway: true }]);
    expect(splitTakeaway(once)).toEqual(once);
  });

  it('adds to a takeaway bill only while it is open; waits for the bills to load', () => {
    const open = { orderType: 'takeaway', status: 'open' };
    expect(takeawayAddOnBlock(open, true)).toBeNull();
    expect(takeawayAddOnBlock(undefined, false)).toBeNull();
    expect(takeawayAddOnBlock({ ...open, status: 'completed' }, true)).toMatch(/paid or closed/);
    expect(takeawayAddOnBlock(undefined, true)).toMatch(/paid or closed/);
    expect(takeawayAddOnBlock({ ...open, orderType: 'dine-in' }, true)).toMatch(/paid or closed/);
    expect(takeawayAddOnBlock({ ...open, kitchenHold: true }, true)).toMatch(/waiting for payment/);   // Pay now, 0090
  });
});
