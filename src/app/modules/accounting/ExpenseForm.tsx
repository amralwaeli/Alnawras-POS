import { useState } from 'react';
import { toast } from 'sonner';
import { usePOS } from '../../context/POSContext';
import { addExpense } from '../../controllers/ExpenseController';
import type { Expense, User } from '../../models/types';
import { CURRENCY } from '../../../lib/currency';
import { localDateStr } from '../../../lib/date';
import { friendlyError } from '../../../lib/errors';

/** The one expense form: Accounting "Add expense" and the shift's "Pay out". */
export const EXPENSE_CATEGORIES = ['salary', 'supplies', 'maintenance', 'utilities', 'rent', 'other'] as const;
const CATEGORY_LABEL: Record<string, string> = { salary: 'Salary / advance' };
export const categoryLabel = (c: string) => CATEGORY_LABEL[c] ?? c.charAt(0).toUpperCase() + c.slice(1);

/** How it was paid. The shift report lists both, and takes only drawer pay-outs off the expected cash. */
export type PaidBy = 'drawer' | 'transfer';
export const PAID_BY_LABEL: Record<PaidBy, string> = { drawer: 'Cash from drawer', transfer: 'Online transfer' };

/** The same for a saved expense. An old one with no way of paying counts as a transfer, so the two always add up to the total. */
export const paidByOf = (e: Pick<Expense, 'fromDrawer'>): PaidBy => (e.fromDrawer ? 'drawer' : 'transfer');

export type ExpenseFormValues = { category: string; employeeId: string; amount: string; description: string; date: string; paidBy: PaidBy };
type ExpenseInput = Parameters<typeof addExpense>[0];

/** Form → what addExpense saves, or the message to show. */
export function expenseInput(f: ExpenseFormValues, staff: { id: string; name: string }[]): { input: ExpenseInput } | { error: string } {
  const employee = f.category === 'salary' ? staff.find(u => u.id === f.employeeId) : undefined;
  if (f.category === 'salary' && !employee) return { error: 'Choose the employee' };
  const amount = parseFloat(f.amount);
  if (!(amount > 0)) return { error: 'Enter a valid amount' };
  // A salary / advance needs no description: the employee's name says who it was for.
  const description = f.description.trim() || (employee ? 'Salary / advance' : '');
  if (!description) return { error: 'Write what the money was for' };
  if (!f.date) return { error: 'Choose the date' };
  return { input: {
    category: f.category, description, amount, date: f.date,
    employee: employee && { id: employee.id, name: employee.name },
    fromDrawer: f.paidBy === 'drawer',
    paymentMethod: f.paidBy === 'drawer' ? 'cash' : 'transfer',
  } };
}

/** Who can be chosen: active staff without the admins, by name. */
export const payableStaff = (users: User[]) => users.filter(u => u.status === 'active' && u.role !== 'admin').sort((a, b) => a.name.localeCompare(b.name));

export const input = 'w-full min-h-11 px-3 border border-input rounded-xl text-sm bg-white focus:outline-none focus:ring-2 focus:ring-gray-900';
export const label = 'block text-sm font-medium text-gray-700 mb-1';

export function ExpenseForm({ defaultCategory, showDate, onSaved, onCancel }: {
  defaultCategory: string;
  /** Off: dated today (a shift pay-out happens now). */
  showDate?: boolean;
  onSaved: (e: Expense, paymentMethod?: 'cash' | 'transfer') => void;
  onCancel?: () => void;
}) {
  const { currentUser, users } = usePOS();
  const staff = payableStaff(users);
  const [f, setF] = useState<ExpenseFormValues>({
    category: defaultCategory, employeeId: '', amount: '', description: '', date: localDateStr(new Date()), paidBy: 'drawer',
  });
  const [saving, setSaving] = useState(false);
  const set = (patch: Partial<ExpenseFormValues>) => setF(prev => ({ ...prev, ...patch }));

  const save = async () => {
    if (!currentUser || saving) return;
    const r = expenseInput(showDate ? f : { ...f, date: localDateStr(new Date()) }, staff);
    if ('error' in r) return toast.error(r.error);
    setSaving(true);
    const res = await addExpense(r.input, currentUser);
    setSaving(false);
    if (!res.success) return toast.error(friendlyError(res.error, 'Failed to save expense'));
    onSaved(res.expense!, r.input.paymentMethod);
  };

  return (
    <div className="space-y-3">
      <div>
        <label htmlFor="exp-cat" className={label}>Type</label>
        <select id="exp-cat" value={f.category} onChange={e => set({ category: e.target.value })} className={input}>
          {EXPENSE_CATEGORIES.map(c => <option key={c} value={c}>{categoryLabel(c)}</option>)}
        </select>
      </div>
      {f.category === 'salary' && (
        <div>
          <label htmlFor="exp-emp" className={label}>Employee</label>
          <select id="exp-emp" value={f.employeeId} onChange={e => set({ employeeId: e.target.value })} className={input}>
            <option value="">Choose the employee…</option>
            {staff.map(u => <option key={u.id} value={u.id}>{u.name}</option>)}
          </select>
        </div>
      )}
      <div className={showDate ? 'grid grid-cols-1 sm:grid-cols-2 gap-3' : ''}>
        <div>
          <label htmlFor="exp-amt" className={label}>Amount ({CURRENCY})</label>
          <input id="exp-amt" type="number" inputMode="decimal" min="0.01" step="0.01" placeholder="0.00" value={f.amount}
            onChange={e => set({ amount: e.target.value })} className={input} />
        </div>
        {showDate && (
          <div>
            <label htmlFor="exp-date" className={label}>Date</label>
            <input id="exp-date" type="date" value={f.date} onChange={e => set({ date: e.target.value })} className={input} />
          </div>
        )}
      </div>
      <div>
        <label htmlFor="exp-desc" className={label}>{f.category === 'salary' ? 'Note (optional)' : 'What was it for?'}</label>
        <input id="exp-desc" type="text" dir="auto" value={f.description} placeholder={f.category === 'salary' ? '' : 'e.g. Electricity bill'}
          onChange={e => set({ description: e.target.value })} className={input} />
      </div>
      <div role="group" aria-label="Paid by" className="grid gap-2 grid-cols-2">
        {(Object.keys(PAID_BY_LABEL) as PaidBy[]).map(m => (
          <button key={m} type="button" aria-pressed={f.paidBy === m} onClick={() => set({ paidBy: m })}
            className={`min-h-11 px-3 rounded-xl text-sm font-bold border ${f.paidBy === m ? 'bg-gray-900 text-white border-gray-900' : 'bg-white text-gray-700 border-gray-200'}`}>
            {PAID_BY_LABEL[m]}
          </button>
        ))}
      </div>
      <p className="text-xs text-gray-500">Cash from the drawer comes off the shift's expected cash; a transfer is listed on the shift report.</p>
      <div className="flex gap-3 pt-1">
        {onCancel && (
          <button type="button" onClick={onCancel} className="flex-1 min-h-11 border border-gray-200 rounded-xl text-sm font-medium hover:bg-gray-50">Cancel</button>
        )}
        <button type="button" onClick={save} disabled={saving} className="flex-1 min-h-11 rounded-xl bg-emerald-700 text-white text-sm font-bold disabled:opacity-50">
          {saving ? 'Saving…' : 'Save'}
        </button>
      </div>
    </div>
  );
}
