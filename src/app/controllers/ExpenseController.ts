import { supabase } from '../../lib/supabase';
import { fetchAll } from '../../lib/fetchAll';
import { localDateStr } from '../../lib/date';
import type { Expense, User } from '../models/types';

export const toExpense = (e: any): Expense => ({
  id: e.id,
  branchId: e.branch_id,
  category: e.category,
  description: e.description,
  amount: Number(e.amount),
  date: new Date(e.date),
  createdBy: e.created_by,
  createdByName: e.created_by_name,
  status: e.status ?? 'approved',
  receipt: e.receipt,
  employeeId: e.employee_id ?? undefined,
  employeeName: e.employee_name ?? undefined,
  fromDrawer: !!e.from_drawer,
  paymentMethod: e.payment_method ?? undefined,
});

/** Every expense dated in [from, to), newest first: the rows get_sales_summary adds up
 *  (whole local days, any status), so this list always totals the Overview number. */
export async function getExpenses(branchId: string, from: Date, to: Date): Promise<{ success: boolean; data?: Expense[]; error?: string }> {
  try {
    const rows = await fetchAll(() => supabase.from('expenses').select('*').eq('branch_id', branchId)
      .gte('date', localDateStr(from)).lte('date', localDateStr(new Date(to.getTime() - 1)))
      .order('date', { ascending: false }).order('id'));
    return { success: true, data: rows.map(toExpense) };
  } catch (err: any) {
    return { success: false, error: err?.message };
  }
}

/** Saves one expense (Accounting screen, and the cashier's "Pay out from drawer"). */
export async function addExpense(
  input: { category: string; description: string; amount: number; date: string; employee?: { id: string; name: string }; fromDrawer: boolean; paymentMethod?: 'cash' | 'transfer' },
  user: User,
): Promise<{ success: boolean; expense?: Expense; error?: string }> {
  const id = `exp-${crypto.randomUUID()}`;
  const { error } = await supabase.from('expenses').insert([{
    id,
    branch_id: user.branchId,
    category: input.category,
    description: input.description,
    amount: input.amount,
    date: input.date,
    created_by: user.id,
    created_by_name: user.name,
    status: 'approved',
    employee_id: input.employee?.id ?? null,
    employee_name: input.employee?.name ?? null,
    from_drawer: input.fromDrawer,
    ...(input.paymentMethod && { payment_method: input.paymentMethod }),
  }]);
  if (error) return { success: false, error: error.message };
  return {
    success: true,
    expense: {
      id, branchId: user.branchId, category: input.category, description: input.description, amount: input.amount,
      date: new Date(input.date), createdBy: user.id, createdByName: user.name, status: 'approved',
      employeeId: input.employee?.id, employeeName: input.employee?.name, fromDrawer: input.fromDrawer, paymentMethod: input.paymentMethod,
    },
  };
}
