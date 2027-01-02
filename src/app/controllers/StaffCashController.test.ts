import { describe, it, expect, vi } from 'vitest';

const h = vi.hoisted(() => ({ insert: null as any, stored: null as any }));
vi.mock('../../lib/supabase', () => ({ supabase: { from: () => ({
  insert: () => ({ select: () => ({ single: async () => h.insert }) }),
  select: () => ({ eq: () => ({ single: async () => h.stored }) }),
}) } }));

import { addStaffCash, owedToStaff } from './StaffCashController';
import { friendlyError } from '../../lib/errors';

const row = { id: 's1', kind: 'in' as const, employee_id: 'u1', employee_name: 'Staff One', amount: 60, note: null };
const user = { id: 'c1', name: 'Cashier', branchId: 'b1' } as any;

describe('staff cash', () => {
  const duplicate = { data: null, error: { code: '23505', message: 'duplicate key' } };

  it('a retry of a saved row counts as saved', async () => {
    h.insert = duplicate;
    h.stored = { data: { ...row, amount: '60.00' }, error: null };
    expect(await addStaffCash(row, user)).toEqual({ saved: row });
  });

  it.each([{ amount: '50.00' }, { employee_id: 'u2' }, { kind: 'back' }])('a retry with something else typed is refused, and says what was saved: %o', async other => {
    h.insert = duplicate;
    h.stored = { data: { ...row, amount: '60.00', ...other }, error: null };
    const res = await addStaffCash(row, user);
    expect(res.saved).toBeUndefined();
    expect(friendlyError(res.error, 'GENERIC')).toBe(`RM ${other.amount ?? '60.00'} for \u2068Staff One\u2069 was already saved. The new one was not. Press Cancel, then enter the new one again.`);
  });

  it('a retry that cannot read the saved row is not counted as saved', async () => {
    h.insert = duplicate;
    h.stored = { data: null, error: { message: 'Failed to fetch' } };
    expect(await addStaffCash(row, user)).toEqual({ error: h.stored.error });
  });

  it('a refusal is an error, with the words of the database', async () => {
    h.insert = { data: null, error: { code: 'P0001', message: 'Only 0.00 is still owed to Staff One.' } };
    expect(await addStaffCash(row, user)).toEqual({ error: h.insert.error });
  });

  it('owed: per person, in whole cents, only those above zero', () => {
    const r = (kind: 'in' | 'back', employee_id: string, amount: number) => ({ kind, employee_id, employee_name: `Staff ${employee_id}`, amount });
    expect(owedToStaff([r('in', '2', 0.1), r('in', '1', 50), r('in', '2', 0.2), r('back', '1', 50), r('back', '2', 0.1), r('in', '3', 0.3), r('back', '3', 0.1), r('back', '3', 0.2)]))
      .toEqual([{ employee_id: '2', employee_name: 'Staff 2', owed: 0.2 }]);
  });
});
