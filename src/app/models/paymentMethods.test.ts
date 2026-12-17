import { describe, it, expect } from 'vitest';
import { BILL_METHODS, offeredMethods, nextMixMethod, stillOffered, withoutCardRows } from './paymentMethods';

const on = offeredMethods(BILL_METHODS, true), off = offeredMethods(BILL_METHODS, false);

describe('payment methods of a branch', () => {
  it('offers Card only where Card Payments is on', () => {
    expect(on).toEqual(['cash', 'card', 'qr', 'account']);
    expect(off).toEqual(['cash', 'qr', 'account']);
    expect(offeredMethods(['cash', 'card', 'qr', 'transfer'], false)).toEqual(['cash', 'qr', 'transfer']);
  });
  it('a new mixed payment row takes the next unused method, never Card where it is off', () => {
    expect(nextMixMethod(['cash'], on)).toBe('card');
    expect(nextMixMethod(['cash'], off)).toBe('qr');
    expect(nextMixMethod(['cash', 'qr'], off)).toBe('account');
    expect(nextMixMethod(['cash', 'qr', 'account'], off)).toBeUndefined();
  });
  it('a chosen method that is no longer offered is cleared, never turned into Cash', () => {
    expect(stillOffered('card', on)).toBe('card');
    expect(stillOffered('card', off)).toBe('');
    expect(stillOffered('qr', off)).toBe('qr');
  });
  it('switching Card off mid-payment drops only the card row', () => {
    const cash = { method: 'cash', amount: '10' }, card = { method: 'card', amount: '5' };
    expect(withoutCardRows([cash, card])).toEqual([cash]);
    expect(withoutCardRows([card])).toEqual([{ method: 'cash', amount: '' }]);
  });
});
