import { supabase } from '../../lib/supabase';
import { fetchAll } from '../../lib/fetchAll';
import { round2 } from '../../lib/money';
import { fmt } from '../../lib/currency';
import type { User } from '../models/types';

/** Their own money a staff member put in the drawer ('in'), or got back from it ('back') (migration 0092). */
export interface StaffCash {
  id: string;
  kind: 'in' | 'back';
  employee_id: string;
  employee_name: string;
  amount: number;
  note: string | null;
  created_at: string;
}

const COLS = 'id, kind, employee_id, employee_name, amount, note, created_at';
const toStaffCash = (r: any): StaffCash => ({ ...r, amount: Number(r.amount) });

/** Every row of the branch, oldest first: what is owed runs on over shifts. Throws when it can't be read.
 *  shortcut: reads them all, add a per-person total on the server if a branch gets thousands. */
export async function loadStaffCash(branchId: string): Promise<StaffCash[]> {
  const rows = await fetchAll(() => supabase.from('staff_cash').select(COLS).eq('branch_id', branchId).order('created_at').order('id'));
  return rows.map(toStaffCash);
}

/** Saves one row. The form makes the id, so pressing Save again after a lost answer can't record it twice:
 *  the row saved the first time comes back instead, or an error when something else was typed meanwhile. */
export async function addStaffCash(row: Omit<StaffCash, 'created_at'>, user: User): Promise<{ saved?: StaffCash; error?: unknown }> {
  const insert = await supabase.from('staff_cash')
    .insert({ ...row, branch_id: user.branchId, created_by: user.id, created_by_name: user.name }).select(COLS).single();
  if (insert.error?.code !== '23505') return insert.error ? { error: insert.error } : { saved: toStaffCash(insert.data) };
  const { data, error } = await supabase.from('staff_cash').select(COLS).eq('id', row.id).single();
  if (error) return { error };
  const saved = toStaffCash(data);
  if (saved.employee_id === row.employee_id && saved.kind === row.kind && saved.amount === row.amount) return { saved };
  // P0001: friendlyError shows it as written. The name is isolated: an Arabic one must not turn the sentence around.
  return { error: { code: 'P0001', message: `${fmt(saved.amount)} for \u2068${saved.employee_name}\u2069 was already saved. The new one was not. Press Cancel, then enter the new one again.` } };
}

export type OwedToStaff = { employee_id: string; employee_name: string; owed: number };

/** Who is still owed money, by name. From the rows only, so a person whose account is gone is still on it. */
export function owedToStaff(rows: Pick<StaffCash, 'kind' | 'employee_id' | 'employee_name' | 'amount'>[]): OwedToStaff[] {
  const people = new Map<string, OwedToStaff>();
  for (const r of rows) {
    const before = people.get(r.employee_id)?.owed ?? 0;
    people.set(r.employee_id, { employee_id: r.employee_id, employee_name: r.employee_name, owed: round2(before + (r.kind === 'in' ? r.amount : -r.amount)) });
  }
  return [...people.values()].filter(p => p.owed > 0).sort((a, b) => a.employee_name.localeCompare(b.employee_name));
}
