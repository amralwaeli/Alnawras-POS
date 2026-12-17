import { useState } from 'react';
import { toast } from 'sonner';
import { ShiftController } from '../../controllers/ShiftController';
import {
  DELIVERY_APPS, DELIVERY_NOTE, NOT_ENTERED, deliveryChanges, deliveryDays, deliveryTotal, sumDelivery,
  type DeliveryAmounts, type DeliveryDay, type DeliveryShift, type DeliveryTyped,
} from '../../models/deliverySales';
import { CURRENCY, fmt } from '../../../lib/currency';
import { formatDate, formatTime } from '../../../lib/date';
import { friendlyError } from '../../../lib/errors';
import { TableExcel, useReport } from './DetailReports';
import { deliveryCols } from './reportColumns';
import type { Range } from './period';

const amount = (v: number | null | undefined) => (v == null ? NOT_ENTERED : fmt(Number(v)));

/** The two money boxes: on the shift screen, and when correcting a past day in Reports. */
export function DeliveryFields({ id, saved, typed, onChange, disabled }: {
  id: string; saved: DeliveryAmounts; typed: DeliveryTyped; onChange: (t: DeliveryTyped) => void; disabled?: boolean;
}) {
  return (
    <div className="grid grid-cols-1 min-[360px]:grid-cols-2 gap-3">
      {DELIVERY_APPS.map(({ key, label }) => (
        <div key={key}>
          <label htmlFor={`${id}-${key}`} className="block text-sm font-medium text-gray-700 mb-1">{label} ({CURRENCY})</label>
          <input id={`${id}-${key}`} type="text" inputMode="decimal" autoComplete="off" maxLength={12} placeholder={NOT_ENTERED} disabled={disabled}
            value={typed[key] ?? (saved[key] == null ? '' : Number(saved[key]).toFixed(2))} onChange={e => onChange({ ...typed, [key]: e.target.value })}
            className="w-full min-h-11 px-3 border border-input rounded-xl text-sm bg-white focus:outline-none focus:ring-2 focus:ring-gray-900" />
        </div>
      ))}
    </div>
  );
}

/** Fill in or correct one day; a day with several shifts shows each one. */
function EditDay({ day, onSaved, onCancel }: { day: DeliveryDay; onSaved: () => void; onCancel: () => void }) {
  const [typed, setTyped] = useState<Record<string, DeliveryTyped>>({});
  const [saving, setSaving] = useState(false);
  const save = async () => {
    const work: { id: string; changes: DeliveryAmounts }[] = [];
    for (const s of day.shifts) {
      const r = deliveryChanges(typed[s.id] ?? {});
      if ('error' in r) return toast.error(r.error);
      if (Object.keys(r.changes).length) work.push({ id: s.id, changes: r.changes });
    }
    setSaving(true);
    for (const w of work) {
      const res = await ShiftController.saveDelivery(w.id, w.changes);
      if (!res.success) { setSaving(false); return toast.error(friendlyError({ message: res.error, code: res.code }, 'Could not save the delivery sales')); }
    }
    setSaving(false);
    if (work.length) toast.success('Delivery sales saved');
    onSaved();
  };
  return (
    <div className="mt-3 space-y-3">
      {day.shifts.map(s => (
        <div key={s.id} className="space-y-2">
          {day.shifts.length > 1 && <p className="text-xs text-gray-600" dir="auto">Shift opened {formatTime(s.opened_at)} by {s.user_name}</p>}
          <DeliveryFields id={s.id} saved={s} typed={typed[s.id] ?? {}} disabled={saving} onChange={t => setTyped({ ...typed, [s.id]: t })} />
        </div>
      ))}
      <div className="flex gap-3">
        <button type="button" onClick={onCancel} disabled={saving} className="flex-1 sm:flex-none sm:px-6 min-h-11 border border-gray-200 rounded-xl text-sm font-medium bg-white hover:bg-gray-50">Cancel</button>
        <button type="button" onClick={save} disabled={saving} className="flex-1 sm:flex-none sm:px-6 min-h-11 rounded-xl bg-gray-900 text-white text-sm font-bold disabled:opacity-50">{saving ? 'Saving…' : 'Save'}</button>
      </div>
    </div>
  );
}

/** Grab and foodpanda sales of the period, apart from the restaurant's own numbers. With `list`, also day by day.
 *  Shows nothing while the database has no place for them (before migration 0083). */
export function DeliveryApps({ branchId, range, title, list, canEdit, refresh }: {
  branchId: string; range: Range; title: string; list?: boolean; canEdit?: boolean;
  /** Reads again whenever this changes. */
  refresh?: unknown;
}) {
  const [editing, setEditing] = useState('');
  const [saved, setSaved] = useState(0);
  const { data: shifts, error } = useReport<DeliveryShift[]>(() => ShiftController.getDeliverySales(branchId, range.from, range.to),
    [branchId, range], 'Could not load the delivery sales', `${refresh}|${saved}`);

  if (error) return <p className="text-sm text-red-600" role="alert">{error}</p>;
  if (!shifts) return null;
  const days = deliveryDays(shifts), sums = sumDelivery(shifts);
  return (
    <section aria-label={title} className="rounded-2xl border-2 border-dashed border-gray-300 p-4 sm:p-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="font-semibold text-gray-900">{title}</h2>
          <p className="text-sm text-gray-600">{DELIVERY_NOTE}</p>
        </div>
        {list && <TableExcel title="Delivery apps" note={DELIVERY_NOTE} file="delivery-apps" cols={deliveryCols} rows={days} />}
      </div>
      <dl className="grid grid-cols-1 min-[360px]:grid-cols-2 sm:grid-cols-3 gap-3">
        {[...DELIVERY_APPS.map(a => ({ label: a.label as string, value: sums[a.key] })), { label: 'Total', value: deliveryTotal(sums) }].map(x => (
          <div key={x.label} className="bg-white rounded-xl border border-gray-200 p-3 min-w-0 last:col-span-full sm:last:col-span-1">
            <dt className="text-xs text-gray-600">{x.label}</dt>
            <dd className={`font-bold break-words ${x.value == null ? 'text-sm text-gray-600 mt-1' : 'text-lg text-gray-900'}`}>{amount(x.value)}</dd>
          </div>
        ))}
      </dl>
      {list && (days.length === 0 ? <p className="text-sm text-gray-600">No shifts in this period.</p> : (
        <ul className="bg-white rounded-xl border border-gray-200 divide-y divide-gray-100">
          {days.map(d => (
            <li key={d.day} className="px-3 py-2">
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0 text-sm sm:flex sm:flex-wrap sm:items-baseline sm:gap-x-6">
                  <b className="block sm:inline text-gray-900">{formatDate(d.day)}</b>
                  {DELIVERY_APPS.map(a => <span key={a.key} className="block sm:inline text-gray-600">{a.label}: {amount(d[a.key])}</span>)}
                  {d.total != null && <span className="block sm:inline font-semibold text-gray-900">Total: {fmt(d.total)}</span>}
                </div>
                {canEdit && editing !== d.day && (
                  <button type="button" onClick={() => setEditing(d.day)} aria-label={`Edit the delivery sales of ${formatDate(d.day)}`}
                    className="shrink-0 min-h-11 px-4 rounded-xl border border-gray-200 text-sm font-semibold text-gray-700 hover:bg-gray-50">Edit</button>
                )}
              </div>
              {editing === d.day && <EditDay day={d} onCancel={() => setEditing('')} onSaved={() => { setEditing(''); setSaved(n => n + 1); }} />}
            </li>
          ))}
        </ul>
      ))}
    </section>
  );
}
