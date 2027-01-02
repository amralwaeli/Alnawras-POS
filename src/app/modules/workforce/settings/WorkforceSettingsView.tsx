import { useEffect, useState } from 'react';
import { Loader2, Save } from 'lucide-react';
import { toast } from 'sonner';
import { usePOS } from '../../../context/POSContext';
import { useBranch } from '../../../context/BranchContext';
import { SettingsController } from '../../../controllers/SettingsController';
import { friendlyError } from '../../../../lib/errors';

const digits = (v: string) => v.replace(/\D/g, '').slice(0, 2);
const field = 'w-full min-h-11 px-3 py-2 border border-input rounded-xl text-sm';

/** The branch's monthly days off and its salary day (branch_settings, migration 0091). */
export function WorkforceSettingsView() {
  const { currentUser } = usePOS();
  const { reloadSettings } = useBranch();
  const [daysOff, setDaysOff] = useState('');
  const [payDay, setPayDay] = useState('');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [saving, setSaving] = useState(false);
  const branchId = currentUser?.branchId;

  const load = async () => {
    if (!branchId) return;
    setLoading(true);
    setLoadError('');
    try {
      const s = await SettingsController.loadSettings(branchId);
      setDaysOff(String(s.daysOffPerMonth));
      setPayDay(String(s.payDay));
    } catch (err) { setLoadError(friendlyError(err, 'Could not load the settings.')); }
    finally { setLoading(false); }
  };
  useEffect(() => { void load(); }, [branchId]);

  const daysOffOk = daysOff !== '' && Number(daysOff) <= 31;
  const payDayOk = Number(payDay) >= 1 && Number(payDay) <= 28;

  const save = async () => {
    if (!daysOffOk) { toast.error('Days off per month must be from 0 to 31'); return; }
    if (!payDayOk) { toast.error('Salary day must be from 1 to 28'); return; }
    setSaving(true);
    const res = await SettingsController.saveWorkforceSettings(branchId, { daysOffPerMonth: Number(daysOff), payDay: Number(payDay) });
    setSaving(false);
    if (res.success) { toast.success('Settings saved'); reloadSettings(); }
    else toast.error(friendlyError(res.error, 'Failed to save'));
  };

  if (loading) return <div className="flex items-center justify-center py-16"><Loader2 className="size-8 text-gray-400 animate-spin" /></div>;

  // No form without the saved settings: Save would write other values over them.
  if (loadError) {
    return (
      <div role="alert" className="flex flex-col items-center gap-3 p-6 py-16 text-center">
        <p className="text-sm text-gray-700">{loadError}</p>
        <button onClick={load} className="min-h-11 px-5 py-2.5 bg-orange-700 text-white rounded-xl font-semibold text-sm hover:bg-orange-800">Try again</button>
      </div>
    );
  }

  return (
    <div className="p-4 sm:p-6 max-w-2xl space-y-4 sm:space-y-6">
      <h1 className="text-2xl font-bold text-gray-900">Workforce Settings</h1>
      <form onSubmit={e => { e.preventDefault(); void save(); }} className="bg-white rounded-2xl border border-gray-100 p-4 sm:p-5 space-y-5">
        <div>
          <label htmlFor="ws-days" className="block text-sm font-medium text-gray-700 mb-1">Days off per month</label>
          <input id="ws-days" inputMode="numeric" value={daysOff} onChange={e => setDaysOff(digits(e.target.value))} aria-describedby="ws-days-help" aria-invalid={!daysOffOk} className={field} />
          <p id="ws-days-help" className="mt-1.5 text-xs text-gray-500">
            {daysOffOk ? 'Each employee can take this many days off a month. Extra days are deducted from their salary.' : 'Enter a number from 0 to 31.'}
          </p>
        </div>
        <div>
          <label htmlFor="ws-pay" className="block text-sm font-medium text-gray-700 mb-1">Salary day</label>
          <input id="ws-pay" inputMode="numeric" value={payDay} onChange={e => setPayDay(digits(e.target.value))} aria-describedby="ws-pay-help" aria-invalid={!payDayOk} className={field} />
          <p id="ws-pay-help" className="mt-1.5 text-xs text-gray-500">
            {payDayOk ? `The day of the next month you hand over the salary. Work from 1–31 Jan is paid on ${Number(payDay)} Feb.` : 'Enter a day from 1 to 28.'}
          </p>
        </div>
        <button type="submit" disabled={saving}
          className="min-h-11 px-5 py-2.5 inline-flex items-center gap-2 bg-orange-700 hover:bg-orange-800 text-white rounded-xl font-semibold text-sm disabled:opacity-60">
          {saving ? <Loader2 className="size-4 animate-spin" /> : <Save className="size-4" />} Save
        </button>
        <p className="text-xs text-gray-500">Applies when payroll is calculated. Approved and paid months do not change.</p>
      </form>
    </div>
  );
}
