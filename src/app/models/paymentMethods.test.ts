import { describe, it, expect } from 'vitest';
import { BILL_METHODS, offeredMethods, nextMixMethod, stillOffered, offeredRows } from './paymentMethods';
import type { BranchFeatureKey } from './types';

const offered = (off: BranchFeatureKey[], paidBy?: (string | null)[]) => offeredMethods(BILL_METHODS, k => !off.includes(k), paidBy);
const all = offered([]), noCard = offered(['cardPayments']), noBank = offered(['bankPayments']), neither = offered(['cardPayments', 'bankPayments']);

describe('payment methods of a branch', () => {
  it('offers Card and Bank only where their module is on', () => {
    expect(all).toEqual(['cash', 'card', 'qr', 'bank', 'account']);
    expect(noCard).toEqual(['cash', 'qr', 'bank', 'account']);
    expect(noBank).toEqual(['cash', 'card', 'qr', 'account']);
    expect(neither).toEqual(['cash', 'qr', 'account']);
    expect(offeredMethods(['cash', 'card', 'qr', 'transfer'], () => false)).toEqual(['cash', 'qr', 'transfer']);   // Customer Debts
  });
  it('a refund can always go back to what the bill was paid with', () => {
    expect(offered(['cardPayments', 'bankPayments'], ['BANK'])).toEqual(noCard);
    expect(offered(['cardPayments', 'bankPayments'], [null, 'cash', 'card'])).toEqual(noBank);
    expect(offered(['cardPayments', 'bankPayments'], ['CASH'])).toEqual(neither);
  });
  it('a new mixed payment row takes the next unused method, never one that is off', () => {
    expect(nextMixMethod(['cash'], all)).toBe('card');
    expect(nextMixMethod(['cash', 'card', 'qr'], all)).toBe('bank');
    expect(nextMixMethod(['cash', 'qr'], noCard)).toBe('bank');
    expect(nextMixMethod(['cash'], neither)).toBe('qr');
    expect(nextMixMethod(['cash', 'qr'], neither)).toBe('account');
    expect(nextMixMethod(['cash', 'qr', 'account'], neither)).toBeUndefined();
  });
  it('a chosen method that is no longer offered is cleared, never turned into Cash', () => {
    expect(stillOffered('card', all)).toBe('card');
    expect(stillOffered('card', noCard)).toBe('');
    expect(stillOffered('bank', noBank)).toBe('');
    expect(stillOffered('bank', noCard)).toBe('bank');
  });
  it('switching a method off mid-payment drops only its row', () => {
    const cash = { method: 'cash', amount: '10' }, card = { method: 'card', amount: '5' }, bank = { method: 'bank', amount: '7' };
    expect(offeredRows([cash, card, bank], noCard)).toEqual([cash, bank]);
    expect(offeredRows([cash, card, bank], neither)).toEqual([cash]);
    expect(offeredRows([bank], noBank)).toEqual([{ method: 'cash', amount: '' }]);
  });
});
