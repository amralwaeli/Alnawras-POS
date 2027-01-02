import { useState } from 'react';
import { X, Loader2, AlertCircle } from 'lucide-react';
import { WorkforceController } from '../../../controllers/WorkforceController';
import { Employee, CreateEmployeeInput, UserRole, ASSIGNABLE_ROLES } from '../../../models/types';
import { useBranch } from '../../../context/BranchContext';
import { friendlyError } from '../../../../lib/errors';

interface Props {
  initial?: Employee;
  branchId: string;
  onSave: (employee: Employee) => void;
  onClose: () => void;
}

export function EmployeeFormModal({ initial, branchId, onSave, onClose }: Props) {
  const isEdit = !!initial;
  const { hasFeature } = useBranch();
  // Newer roles: pilot branches first, and anyone who already has one.
  const roles = ASSIGNABLE_ROLES.filter(r => !['takeaway_addon', 'stock'].includes(r.value) || hasFeature('pilot')
    || initial?.role === r.value || !!initial?.extraRoles?.includes(r.value));

  const [form, setForm] = useState<CreateEmployeeInput>({
    fullName:      initial?.fullName  ?? '',
    email:         initial?.email     ?? '',
    phone:         initial?.phone     ?? '',
    role:          (initial?.role as Exclude<UserRole, 'admin'>) ?? 'waiter',
    extraRoles:    (initial?.extraRoles ?? []) as Exclude<UserRole, 'admin'>[],
    pin:           '',
    monthlySalary: initial?.monthlySalary ?? 0,
    shiftStart:    initial?.shiftStart ?? '09:00',
    shiftEnd:      initial?.shiftEnd   ?? '18:00',
    hireDate:      initial?.hireDate   ?? new Date().toISOString().split('T')[0],
    branchId,
    notes:         initial?.notes ?? '',
  });

  const [loading, setLoading] = useState(false);
  const [error, setError]     = useState('');

  const set = (key: keyof CreateEmployeeInput, value: any) =>
    setForm(f => ({ ...f, [key]: value }));

  const handleSave = async () => {
    if (!form.fullName.trim())  { setError('Full name is required'); return; }
    if (!form.email.trim())     { setError('Email is required'); return; }
    if (!isEdit && !form.pin.trim()) { setError('PIN is required'); return; }
    // The login pad accepts exactly 4 digits — anything else can never log in.
    if (form.pin && !/^\d{4}$/.test(form.pin)) { setError('PIN must be exactly 4 digits'); return; }

    setLoading(true);
    setError('');

    try {
      if (isEdit && initial) {
        const result = await WorkforceController.updateEmployee(initial.employeeId, form);
        if (!result.success) { setError(friendlyError(result.error)); return; }
        onSave(result.data);
      } else {
        const result = await WorkforceController.createEmployee(form);
        if (!result.success) { setError(friendlyError(result.error)); return; }
        onSave(result.data);
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-3 sm:p-4">
      <div className="bg-white rounded-2xl w-full max-w-2xl shadow-2xl max-h-[90dvh] flex flex-col min-w-0">

        {/* Header */}
        <div className="px-4 sm:px-6 py-4 border-b border-gray-100 flex items-center justify-between gap-3 shrink-0">
          <div>
            <h2 className="font-bold text-gray-900 text-lg">
              {isEdit ? 'Edit Employee' : 'Add Employee'}
            </h2>
            {!isEdit && (
              <p className="text-xs text-gray-500 mt-0.5">
                Creates a POS login account and HR record automatically.
              </p>
            )}
          </div>
          <button onClick={onClose} aria-label="Close" className="p-1.5 pointer-coarse:p-3 shrink-0 rounded-lg hover:bg-gray-100 transition-colors">
            <X className="size-5 text-gray-400" />
          </button>
        </div>

        {/* Body */}
        <div className="px-4 sm:px-6 py-5 overflow-y-auto overscroll-contain flex-1 min-h-0">
          {error && (
            <div className="mb-4 flex items-start gap-2 bg-red-50 border border-red-200 rounded-xl px-4 py-3">
              <AlertCircle className="size-4 text-red-500 mt-0.5 shrink-0" />
              <p className="text-sm text-red-700">{error}</p>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">

            {/* Full Name */}
            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-gray-500 mb-1">Full Name *</label>
              <input
                type="text"
                dir="auto"
                value={form.fullName}
                onChange={e => set('fullName', e.target.value)}
                placeholder="e.g. Ahmed Al-Salem"
                className="w-full px-3 py-2.5 border border-input rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-ring"
              />
            </div>

            {/* Email */}
            <div>
              <label className="block text-xs font-medium text-gray-500 mb-1">Email *</label>
              <input
                type="email"
                value={form.email}
                onChange={e => set('email', e.target.value)}
                placeholder="ahmed@restaurant.com"
                className="w-full px-3 py-2.5 border border-input rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-ring"
              />
            </div>

            {/* Phone */}
            <div>
              <label className="block text-xs font-medium text-gray-500 mb-1">Phone</label>
              <input
                type="tel"
                value={form.phone ?? ''}
                onChange={e => set('phone', e.target.value)}
                placeholder="+966 50 000 0000"
                className="w-full px-3 py-2.5 border border-input rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-ring"
              />
            </div>

            {/* Role */}
            <div>
              <label className="block text-xs font-medium text-gray-500 mb-1">Role *</label>
              <select
                value={form.role}
                onChange={e => set('role', e.target.value as Exclude<UserRole, 'admin'>)}
                className="w-full px-3 py-2.5 border border-input rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-ring bg-white"
              >
                {roles.filter(r => !r.extraOnly).map(r => (
                  <option key={r.value} value={r.value}>{r.label}</option>
                ))}
              </select>
            </div>

            {/* Extra roles: the same person can do several jobs; they get every role's access. */}
            <div className="sm:col-span-2">
              <p className="block text-xs font-medium text-gray-500 mb-1">Also works as (optional)</p>
              <div className="flex flex-wrap gap-2">
                {roles.filter(r => r.value !== form.role).map(r => {
                  const on = form.extraRoles?.includes(r.value as Exclude<UserRole, 'admin'>) ?? false;
                  return (
                    <label key={r.value} className={`min-h-10 inline-flex items-center gap-2 px-3 rounded-xl border text-sm cursor-pointer ${on ? 'border-amber-500 bg-amber-50 text-amber-800' : 'border-gray-200 text-gray-600'}`}>
                      <input type="checkbox" checked={on} className="accent-amber-500"
                        onChange={() => set('extraRoles', on
                          ? (form.extraRoles ?? []).filter(x => x !== r.value)
                          : [...(form.extraRoles ?? []), r.value])} />
                      {r.label}
                    </label>
                  );
                })}
              </div>
            </div>

            {/* PIN — required on create; on edit, fill it in only to reset it */}
            {(
              <div>
                <label className="block text-xs font-medium text-gray-500 mb-1">{isEdit ? 'New PIN (leave blank to keep)' : 'PIN * (4 digits)'}</label>
                <input
                  type="password"
                  inputMode="numeric"
                  maxLength={4}
                  value={form.pin}
                  onChange={e => set('pin', e.target.value.replace(/\D/g, ''))}
                  placeholder="••••"
                  className="w-full px-3 py-2.5 border border-input rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-ring"
                />
              </div>
            )}

            {/* Monthly Salary */}
            <div>
              <label className="block text-xs font-medium text-gray-500 mb-1">Monthly Salary</label>
              <input
                type="number"
                min={0}
                value={form.monthlySalary}
                onChange={e => set('monthlySalary', Number(e.target.value))}
                className="w-full px-3 py-2.5 border border-input rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-ring"
              />
            </div>

            {/* Hire Date */}
            <div>
              <label className="block text-xs font-medium text-gray-500 mb-1">Hire Date</label>
              <input
                type="date"
                value={form.hireDate}
                onChange={e => set('hireDate', e.target.value)}
                className="w-full px-3 py-2.5 border border-input rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-ring"
              />
            </div>

            {/* Shift Start */}
            <div>
              <label className="block text-xs font-medium text-gray-500 mb-1">Shift Start</label>
              <input
                type="time"
                value={form.shiftStart}
                onChange={e => set('shiftStart', e.target.value)}
                className="w-full px-3 py-2.5 border border-input rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-ring"
              />
            </div>

            {/* Shift End */}
            <div>
              <label className="block text-xs font-medium text-gray-500 mb-1">Shift End</label>
              <input
                type="time"
                value={form.shiftEnd}
                onChange={e => set('shiftEnd', e.target.value)}
                className="w-full px-3 py-2.5 border border-input rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-ring"
              />
            </div>

            {/* Notes */}
            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-gray-500 mb-1">Notes</label>
              <textarea
                dir="auto"
                value={form.notes ?? ''}
                onChange={e => set('notes', e.target.value)}
                rows={2}
                placeholder="Optional notes about this employee"
                className="w-full px-3 py-2.5 border border-input rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-ring resize-none"
              />
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="px-4 sm:px-6 py-4 border-t border-gray-100 flex flex-wrap items-center justify-end gap-3 shrink-0">
          <button
            onClick={onClose}
            className="px-4 py-2 min-h-11 text-sm rounded-xl border border-gray-200 text-gray-700 hover:bg-gray-50 transition-colors"
          >
            Cancel
          </button>
          <button
            onClick={handleSave}
            disabled={loading}
            className="px-5 py-2 min-h-11 text-sm rounded-xl bg-orange-700 text-white font-medium hover:bg-orange-800 transition-colors disabled:opacity-60 disabled:bg-gray-400 flex items-center gap-2"
          >
            {loading && <Loader2 className="size-4 animate-spin" />}
            {isEdit ? 'Save Changes' : 'Create Employee'}
          </button>
        </div>
      </div>
    </div>
  );
}
