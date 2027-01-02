import { useState } from 'react';
import { toast } from 'sonner';
import { usePOS } from '../../context/POSContext';
import { addStaffCash, type OwedToStaff } from '../../controllers/StaffCashController';
import { CURRENCY, fmt } from '../../../lib/currency';
import { friendlyError } from '../../../lib/errors';
import { round2 } from '../../../lib/money';
import { payableStaff, input, label } from './ExpenseForm';

/** A staff member puts their own money in the drawer or, with `back`, gets it back. */
export function StaffCashForm({ back, onDone }: {
  back?: OwedToStaff;
  /** After every try. One that failed may still have been saved (its answer was lost), so read the list again. */
  onDone: (saved: boolean) => void;
}) {
  const { currentUser, users } = usePOS();
  const staff = payableStaff(users);
  const [id] = useState(() => `scash-${crypto.randomUUID()}`);   // one per form: see addStaffCash
  const [employeeId, setEmployeeId] = useState('');
  const [amount, setAmount] = useState(back ? back.owed.toFixed(2) : '');
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);

  const save = async () => {
    if (!currentUser || saving) return;
    const person = back ?? staff.filter(u => u.id === employeeId).map(u => ({ employee_id: u.id, employee_name: u.name }))[0];
    if (!person) return toast.error('Choose the employee');
    const value = round2(parseFloat(amount));
    if (!(value > 0 && value <= 1_000_000)) return toast.error('Enter a valid amount');
    if (back && value > back.owed) return toast.error(`Only ${fmt(back.owed)} is still owed`);
    setSaving(true);
    const { saved, error } = await addStaffCash({
      id, kind: back ? 'back' : 'in', employee_id: person.employee_id, employee_name: person.employee_name, amount: value, note: note.trim() || null,
    }, currentUser);
    setSaving(false);
    onDone(!!saved);
    if (!saved) return toast.error(friendlyError(error, 'Could not save. Try again.'));
    toast.success(`${back ? 'Pay back' : 'Pay in'} recorded: ${fmt(saved.amount)}`);
  };

  return (
    <div className="space-y-3">
      {!back && (
        <div>
          <label htmlFor="sc-emp" className={label}>Employee</label>
          <select id="sc-emp" value={employeeId} onChange={e => setEmployeeId(e.target.value)} className={input}>
            <option value="">Choose the employee…</option>
            {staff.map(u => <option key={u.id} value={u.id}>{u.name}</option>)}
          </select>
        </div>
      )}
      <div>
        <label htmlFor="sc-amt" className={label}>Amount ({CURRENCY})</label>
        <input id="sc-amt" type="number" inputMode="decimal" min="0.01" max={back?.owed} step="0.01" placeholder="0.00" value={amount}
          onChange={e => setAmount(e.target.value)} className={input} />
      </div>
      {!back && (
        <div>
          <label htmlFor="sc-note" className={label}>Note (optional)</label>
          <input id="sc-note" type="text" dir="auto" maxLength={300} value={note} onChange={e => setNote(e.target.value)} className={input} />
        </div>
      )}
      <p className="text-xs text-gray-500">{back ? 'Take this cash from the drawer.' : 'Put this cash in the drawer. The restaurant owes it to the employee until you pay it back.'}</p>
      <button type="button" onClick={save} disabled={saving} className="w-full min-h-11 rounded-xl bg-emerald-700 text-white text-sm font-bold disabled:opacity-50">
        {saving ? 'Saving…' : back ? 'Confirm pay back' : 'Save'}
      </button>
    </div>
  );
}
