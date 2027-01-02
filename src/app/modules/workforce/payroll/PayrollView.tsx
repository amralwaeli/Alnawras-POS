import { useState, useEffect } from 'react';
import { DollarSign, RefreshCw, TrendingUp, CheckCircle } from 'lucide-react';
import { usePOS } from '../../../context/POSContext';
import { useBranch } from '../../../context/BranchContext';
import { HRController } from '../../../controllers/HRController';
import { WorkforceController } from '../../../controllers/WorkforceController';
import { PayrollSummary, EmployeeWithUser, ROLE_PERMISSIONS, permissionsFor } from '../../../models/types';
import { downloadExcel } from '../../../../lib/excelReport';
import { ExcelButton } from '../../../components/ExcelButton';
import { friendlyError } from '../../../../lib/errors';
import { payPeriodLabel } from '../../../../lib/payPeriod';

const cur = (n: number) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function PayrollView() {
  const { currentUser } = usePOS();
  const { payDay } = useBranch().settings;
  const now  = new Date();
  const [month, setMonth]       = useState(now.getMonth() + 1);
  const [year, setYear]         = useState(now.getFullYear());
  const [payroll, setPayroll]   = useState<PayrollSummary[]>([]);
  const [loading, setLoading]   = useState(false);
  const [computing, setComputing] = useState('');
  const [error, setError]       = useState('');

  const load = async () => {
    setLoading(true);
    const r = await HRController.getPayroll(month, year, currentUser?.branchId);
    if (r.success) setPayroll(r.data ?? []);
    else setError(r.error ?? 'Failed to load payroll');
    setLoading(false);
  };

  useEffect(() => { load(); }, [month, year]);

  const computeAll = async () => {
    if (!currentUser) return;
    setError('');
    const empResult = await WorkforceController.getEmployees({ status: 'active' });
    if (!empResult.success) { setError(friendlyError(empResult.error)); return; }

    const failed: string[] = [];
    for (const emp of empResult.data) {
      setComputing(emp.fullName);
      const r = await HRController.computePayroll(emp.employeeId, month, year, currentUser.id);
      // An approved or paid month is refused on purpose; anything else leaves the old figures standing, so say it.
      if (!r.success && !payroll.some(p => p.employeeId === emp.employeeId && p.month === month && p.year === year && p.status !== 'draft')) failed.push(`${emp.fullName}: ${friendlyError(r.error)}`);
    }
    if (failed.length) setError(`Payroll was not calculated for ${failed.length} of ${empResult.data.length} employees. ${failed.join(' · ')}`);
    setComputing('');
    load();
  };

  const approvePayroll = async (id: string) => {
    if (!currentUser) return;
    await HRController.approvePayroll(id, currentUser.id);
    load();
  };

  // Same columns and order as the old CSV, for anyone who loads it into another program.
  const exportExcel = () => {
    const money = (label: string, value: (p: PayrollSummary) => unknown) => ({ label, value, type: 'money' as const, total: true as const });
    return downloadExcel(`payroll-${year}-${String(month).padStart(2, '0')}`, {
      report: 'Payroll', dates: `${monthName} ${year}`, by: currentUser?.name ?? '',
      sheets: [{ name: 'Payroll', tables: [{ title: 'Payroll', note: `Advances ${payPeriodLabel(year, month, payDay)}`, rows: payroll, cols: [
        { label: 'Employee', value: p => p.fullName },
        money('Base Salary', p => p.monthlySalary),
        { label: 'Present', value: p => p.presentDays },
        { label: 'Absent', value: p => p.absentDays },
        { label: 'Late (min)', value: p => p.totalLateMinutes },
        { label: 'OT (min)', value: p => p.totalOvertimeMinutes },
        money('Deduction', p => p.lateDeduction),
        { label: 'Days Off', value: p => p.daysOff },
        money('Days Off Deduction', p => p.daysOffDeduction),
        money('Advances', p => p.salaryAdvances),
        money('OT Bonus', p => p.overtimeBonus),
        money('Net Salary', p => p.netSalary),
        { label: 'Status', value: p => p.status },
      ] }] }],
    });
  };

  const totalNet   = payroll.reduce((s, p) => s + p.netSalary, 0);
  const totalBase  = payroll.reduce((s, p) => s + p.monthlySalary, 0);
  const approved   = payroll.filter(p => p.status !== 'draft').length;
  const monthName  = new Date(year, month - 1).toLocaleString('en-US', { month: 'long' });

  const canManage  = !!currentUser && !!permissionsFor(currentUser)?.canManagePayroll;

  return (
    <div className="p-4 sm:p-6 space-y-4 sm:space-y-6">
      {/* Header */}
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Payroll</h1>
          <p className="text-sm text-gray-500 mt-0.5">{monthName} {year} · Advances {payPeriodLabel(year, month, payDay)}</p>
        </div>
        <div className="flex items-center gap-3 flex-wrap">
          <select value={month} onChange={e => setMonth(Number(e.target.value))}
            className="min-h-11 min-w-0 px-3 py-2.5 border border-input rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-ring bg-white">
            {Array.from({ length: 12 }, (_, i) => (
              <option key={i + 1} value={i + 1}>{new Date(2000, i).toLocaleString('en-US', { month: 'long' })}</option>
            ))}
          </select>
          <input type="number" value={year} min={2020} max={2099}
            onChange={e => setYear(Number(e.target.value))}
            className="w-24 min-h-11 px-3 py-2.5 border border-input rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-ring" />
          {canManage && (
            <button onClick={computeAll} disabled={!!computing || loading}
              className="flex items-center gap-2 px-4 py-2.5 min-h-11 bg-orange-700 text-white rounded-xl text-sm font-medium hover:bg-orange-800 disabled:opacity-50 disabled:bg-gray-400 transition-colors">
              {computing ? <RefreshCw className="size-4 animate-spin" /> : <TrendingUp className="size-4" />}
              Compute All
            </button>
          )}
          {payroll.length > 0 && (
            <ExcelButton run={exportExcel} />
          )}
        </div>
      </div>

      {computing && (
        <div dir="auto" className="flex items-center gap-2 px-4 py-3 bg-amber-50 border border-amber-200 rounded-xl text-sm text-amber-700 break-words">
          <RefreshCw className="size-4 animate-spin shrink-0" /> Computing payroll for {computing}…
        </div>
      )}

      {error && (
        <div className="px-4 py-3 bg-red-50 border border-red-200 rounded-xl text-sm text-red-700">{error}</div>
      )}

      {/* Summary cards */}
      {payroll.length > 0 && (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 sm:gap-4">
          {[
            { label: 'Total Base', value: `${cur(totalBase)}`, icon: DollarSign, color: 'bg-blue-50 text-blue-600' },
            { label: 'Total Net Payroll', value: `${cur(totalNet)}`, icon: TrendingUp, color: 'bg-emerald-50 text-emerald-600' },
            { label: 'Approved', value: `${approved}/${payroll.length}`, icon: CheckCircle, color: 'bg-amber-50 text-amber-600' },
          ].map(card => (
            <div key={card.label} className="bg-white rounded-2xl border border-gray-100 shadow-sm p-4 sm:p-5 min-w-0">
              <div className="flex items-center justify-between gap-2 mb-3">
                <p className="field-label uppercase">{card.label}</p>
                <div className={`size-9 shrink-0 rounded-xl flex items-center justify-center ${card.color}`}>
                  <card.icon className="size-4" />
                </div>
              </div>
              <p className="text-xl font-bold text-gray-900 whitespace-nowrap">{card.value}</p>
            </div>
          ))}
        </div>
      )}

      {/* Table */}
      <div className="bg-white rounded-2xl border border-gray-100 shadow-sm overflow-hidden">
        {loading ? (
          <div className="flex items-center justify-center py-16">
            <RefreshCw className="size-6 text-amber-500 animate-spin" />
          </div>
        ) : payroll.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-16 text-center px-6">
            <div className="size-14 rounded-2xl bg-gray-50 flex items-center justify-center mb-4">
              <DollarSign className="size-7 text-gray-300" />
            </div>
            <p className="font-medium text-gray-900">No payroll computed</p>
            <p className="text-sm text-gray-500 mt-1">{canManage ? 'Click "Compute All" to generate payroll for' : 'Payroll has not been computed yet for'} {monthName} {year}.</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[72rem]">
              <thead>
                <tr className="border-b border-gray-100">
                  {['Employee', 'Base', 'Present', 'Absent', 'Late (m)', 'OT (m)', 'Deduction', 'Days off', 'Advances', 'OT Bonus', 'Net Pay', 'Status', ''].map(h => (
                    <th key={h} className="field-label text-left px-4 py-3.5 uppercase whitespace-nowrap">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-50">
                {payroll.map(p => (
                  <tr key={p.id} className="hover:bg-gray-50 transition-colors">
                    <td dir="auto" className="px-4 py-3.5 text-sm font-medium text-gray-900 max-w-[14rem] break-words">{p.fullName}</td>
                    <td className="px-4 py-3.5 text-sm text-gray-600 whitespace-nowrap">{cur(p.monthlySalary)}</td>
                    <td className="px-4 py-3.5 text-sm text-emerald-600 font-medium">{p.presentDays}</td>
                    <td className="px-4 py-3.5 text-sm text-red-600 font-medium">{p.absentDays}</td>
                    <td className="px-4 py-3.5 text-sm text-amber-600">{p.totalLateMinutes}</td>
                    <td className="px-4 py-3.5 text-sm text-blue-600">{p.totalOvertimeMinutes}</td>
                    <td className="px-4 py-3.5 text-sm text-red-600 whitespace-nowrap">-{cur(p.lateDeduction)}</td>
                    <td className="px-4 py-3.5 text-sm text-gray-600 whitespace-nowrap">{p.daysOff}{p.daysOffDeduction > 0 && <span className="text-red-600"> (−{p.daysOffDeduction.toFixed(2)})</span>}</td>
                    <td className="px-4 py-3.5 text-sm text-red-600 whitespace-nowrap">-{cur(p.salaryAdvances)}</td>
                    <td className="px-4 py-3.5 text-sm text-emerald-600 whitespace-nowrap">+{cur(p.overtimeBonus)}</td>
                    <td className="px-4 py-3.5 text-sm font-bold text-gray-900 whitespace-nowrap"><span className={p.netSalary < 0 ? 'text-red-600' : undefined}>{cur(p.netSalary)}</span></td>
                    <td className="px-4 py-3.5">
                      <span className={`px-2.5 py-1 rounded-full text-xs font-medium ${
                        p.status === 'paid'     ? 'bg-emerald-100 text-emerald-700' :
                        p.status === 'approved' ? 'bg-blue-100 text-blue-700' :
                                                  'bg-gray-100 text-gray-500'
                      }`}>
                        {p.status.charAt(0).toUpperCase() + p.status.slice(1)}
                      </span>
                    </td>
                    <td className="px-4 py-3.5">
                      {canManage && p.status === 'draft' && (
                        <button
                          onClick={() => approvePayroll(p.id)}
                          className="text-xs text-blue-600 hover:text-blue-800 font-medium pointer-coarse:min-h-11 pointer-coarse:px-2"
                        >
                          Approve
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="border-t border-gray-200 bg-gray-50">
                  <td colSpan={9} className="px-4 py-3 text-sm font-semibold text-gray-700 text-right whitespace-nowrap">Total Net Payroll:</td>
                  <td className="px-4 py-3 text-base font-bold text-gray-900 whitespace-nowrap">{cur(totalNet)}</td>
                  <td colSpan={2} />
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
