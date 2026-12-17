/** Ways a bill can be paid, in the order the till shows them; 'account' = a customer debt account (migration 0036). */
export const BILL_METHODS = ['cash', 'card', 'qr', 'account'] as const;

/** The methods to choose from: no card where the branch's Card Payments module is off. */
export const offeredMethods = <T extends string>(methods: readonly T[], card: boolean): T[] =>
  methods.filter(m => card || m !== 'card');

/** The chosen method while it is still offered, else none: never another one the person did not pick. */
export const stillOffered = <T extends string>(chosen: T, methods: T[]): T | '' => methods.includes(chosen) ? chosen : '';

/** The method a new row of a mixed payment starts with: the first one not used yet. */
export const nextMixMethod = <T extends string>(used: T[], methods: T[]): T | undefined => methods.find(m => !used.includes(m));

/** The mixed payment's rows after Card was switched off: its rows go, and one empty row always stays. */
export const withoutCardRows = <R extends { method: string; amount: string }>(rows: R[]): (R | { method: 'cash'; amount: string })[] => {
  const left = rows.filter(r => r.method !== 'card');
  return left.length ? left : [{ method: 'cash', amount: '' }];
};
