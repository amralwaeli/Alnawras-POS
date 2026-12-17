import type { BranchFeatureKey } from './types';

/** Ways a bill can be paid or refunded, in the order the till shows them; 'account' = a customer debt account (migration 0036). */
export const BILL_METHODS = ['cash', 'card', 'qr', 'bank', 'account'] as const;
export type BillMethod = typeof BILL_METHODS[number];
export const METHOD_LABELS: Record<BillMethod, string> = { cash: 'Cash', card: 'Card', qr: 'QR', bank: 'Bank', account: 'Account' };

/** Methods the super admin can switch off per branch. */
const MODULES: Record<string, BranchFeatureKey | undefined> = { card: 'cardPayments', bank: 'bankPayments' };

/** The methods to choose from: not those whose module is off, unless the bill was `paidBy` them (so it can be refunded). */
export const offeredMethods = <T extends string>(
  methods: readonly T[], hasFeature: (key: BranchFeatureKey) => boolean, paidBy: (string | null | undefined)[] = [],
): T[] => methods.filter(m => {
  const key = MODULES[m];
  return !key || hasFeature(key) || paidBy.some(p => p?.toLowerCase() === m);
});

/** The chosen method while it is still offered, else none: never another one the person did not pick. */
export const stillOffered = <T extends string>(chosen: T, methods: T[]): T | '' => methods.includes(chosen) ? chosen : '';

/** The method a new row of a mixed payment starts with: the first one not used yet. */
export const nextMixMethod = <T extends string>(used: T[], methods: T[]): T | undefined => methods.find(m => !used.includes(m));

/** The mixed payment's rows after a method was switched off: its rows go, and one empty row always stays. */
export const offeredRows = <R extends { method: string; amount: string }>(rows: R[], methods: string[]): (R | { method: 'cash'; amount: string })[] => {
  const left = rows.filter(r => methods.includes(r.method));
  return left.length ? left : [{ method: 'cash', amount: '' }];
};
