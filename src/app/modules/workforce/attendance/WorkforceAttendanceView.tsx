import { useState, useEffect, useCallback } from 'react';
import { usePOS } from '../../../context/POSContext';
import { HRController } from '../../../controllers/HRController';
import { WorkforceController } from '../../../controllers/WorkforceController';
import { AttendanceLog, EmployeeWithUser } from '../../../models/types';
import { supabase } from '../../../../lib/supabase';
import { downloadExcel } from '../../../../lib/excelReport';
import { ExcelButton } from '../../../components/ExcelButton';
import {
  Clock, UserCheck, AlertCircle, RefreshCw,
  Fingerprint, ExternalLink, UserX, TrendingUp, Users,
  CheckCircle, Search,
} from 'lucide-react';
import { formatDate, formatTime, formatShift } from '../../../../lib/date';

const fmt = formatTime;
const todayStr = () => new Date().toISOString().split('T')[0];

const statusStyle: Record<string, string> = {
  'on-time':    'bg-emerald-100 text-emerald-700',
  late:         'bg-red-100 text-red-700',
  'early-leave':'bg-orange-100 text-orange-700',
  present:      'bg-blue-100 text-blue-700',
  absent:       'bg-gray-100 text-gray-600',
};

function StatCard({ label, value, icon: Icon, colorText, colorBg, colorIcon, pulse = false }: {
  label: string; value: number | string; icon: any;
  colorText: string; colorBg: string; colorIcon: string; pulse?: boolean;
}) {
  return (
    <div className={`${colorBg} rounded-2xl p-4 sm:p-5 border border-black/5 relative overflow-hidden min-w-0`}>
      {pulse && Number(value) > 0 && (
        <span className="absolute top-3 right-3 size-2 rounded-full bg-emerald-400 animate-ping" />
      )}
      <div className={`inline-flex size-10 items-center justify-center rounded-xl ${colorIcon} mb-3`}>
        <Icon className="size-5" />
      </div>
      <p className="text-sm text-gray-500 mb-0.5 truncate">{label}</p>
      <p className={`text-2xl sm:text-3xl font-bold ${colorText}`}>{value}</p>
    </div>
  );
}

/** Same columns, order and values as the old CSV, for anyone who loads it into another program. */
const ATTENDANCE_COLS = ['Employee', 'Employee ID', 'Department', 'Date', 'Scheduled Start', 'Scheduled End',
  'Check In', 'Check Out', 'Late (min)', 'OT (min)', 'Status', 'Method'];

function exportExcel(logs: AttendanceLog[], absentEmps: EmployeeWithUser[], date: string, by: string) {
  const rows = [
    ...logs.map(l => [
      l.fullName, l.employeeId, '', l.logDate, l.scheduledStart, l.scheduledEnd,
      l.checkInTime ? formatTime(l.checkInTime) : '',
      l.checkOutTime ? formatTime(l.checkOutTime) : '',
      l.lateMinutes, l.overtimeMinutes, l.status, l.checkInMethod,
    ]),
    ...absentEmps.map(e => [
      e.fullName, e.employeeId, e.department ?? '', date, e.shiftStart, e.shiftEnd,
      '', '', '', '', 'absent', '',
    ]),
  ];
  return downloadExcel(`attendance-${date}`, {
    report: 'Attendance', dates: formatDate(date), by,
    sheets: [{ name: 'Attendance', tables: [{ title: 'Attendance', rows, cols: ATTENDANCE_COLS.map((label, i) => ({ label, value: r => r[i] })) }] }],
  });
}

export function WorkforceAttendanceView() {
  const { currentUser } = usePOS();
  const [logs, setLogs]             = useState<AttendanceLog[]>([]);
  const [employees, setEmployees]   = useState<EmployeeWithUser[]>([]);
  const [filterDate, setFilterDate] = useState(todayStr());
  const [search, setSearch]         = useState('');
  const [loading, setLoading]       = useState(true);
  const [lastUpdate, setLastUpdate] = useState(new Date());
  const [showAbsent, setShowAbsent] = useState(true);

  const loadData = useCallback(async () => {
    setLoading(true);
    const [logsRes, empsRes] = await Promise.all([
      HRController.getAttendanceLogs({ date: filterDate }),
      WorkforceController.getEmployees({ status: 'active' }),
    ]);
    if (logsRes.success && logsRes.data) setLogs(logsRes.data);
    if (empsRes.success) setEmployees(empsRes.data);
    setLastUpdate(new Date());
    setLoading(false);
  }, [filterDate]);

  useEffect(() => { loadData(); }, [loadData]);

  // Realtime subscription
  useEffect(() => {
    const channel = supabase
      .channel('workforce-attendance-view')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'attendance_logs' }, () => {
        loadData();
      })
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  }, [loadData]);

  const isToday       = filterDate === todayStr();
  const checkedInIds  = new Set(logs.map(l => l.employeeId));
  const absentEmps    = employees.filter(e => !checkedInIds.has(e.employeeId));
  const presentLogs   = logs.filter(l => l.checkInTime);
  const lateLogs      = logs.filter(l => l.lateMinutes > 0);
  const onTimeLogs    = presentLogs.filter(l => l.lateMinutes === 0);
  const checkedOutLogs = logs.filter(l => l.checkOutTime);

  // Build dept map for log rows
  const empDeptMap = new Map<string, string>(employees.map(e => [e.employeeId, e.department ?? '']));

  const filteredLogs   = logs.filter(l =>
    l.fullName.toLowerCase().includes(search.toLowerCase()) ||
    l.employeeId.toLowerCase().includes(search.toLowerCase())
  );
  const filteredAbsent = absentEmps.filter(e =>
    e.fullName.toLowerCase().includes(search.toLowerCase()) ||
    e.employeeId.toLowerCase().includes(search.toLowerCase())
  );

  return (
    <div className="p-4 sm:p-6 space-y-4 sm:space-y-6">
      {/* Header */}
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Attendance</h1>
          <div className="flex flex-wrap items-center gap-2 mt-0.5">
            <p className="text-gray-500 text-sm">
              {new Date(filterDate + 'T12:00:00').toLocaleDateString('en-US', {
                weekday: 'long', year: 'numeric', month: 'long', day: 'numeric',
              })}
            </p>
            {isToday && (
              <span className="flex items-center gap-1 text-xs text-emerald-600 font-medium bg-emerald-50 px-2 py-0.5 rounded-full">
                <span className="size-1.5 bg-emerald-500 rounded-full animate-pulse" />
                Live
              </span>
            )}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <a
            href="#/fingerprint-checkin"
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-center gap-2 px-4 py-2 min-h-11 bg-orange-700 text-white rounded-xl text-sm font-medium hover:bg-orange-800 transition-colors shadow-sm"
          >
            <Fingerprint className="size-4" /> Open Kiosk
            <ExternalLink className="size-3.5 opacity-70" />
          </a>
          <ExcelButton run={() => exportExcel(logs, absentEmps, filterDate, currentUser?.name ?? '')} label="Export Excel" />
        </div>
      </div>

      {/* Stats */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3 sm:gap-4">
        <StatCard label="Total Employees" value={employees.length} icon={Users}
          colorText="text-gray-700" colorBg="bg-white" colorIcon="bg-gray-100 text-gray-500" />
        <StatCard label="Present" value={presentLogs.length} icon={UserCheck}
          colorText="text-emerald-700" colorBg="bg-emerald-50" colorIcon="bg-emerald-100 text-emerald-600" pulse={isToday} />
        <StatCard label="On Time" value={onTimeLogs.length} icon={CheckCircle}
          colorText="text-blue-700" colorBg="bg-blue-50" colorIcon="bg-blue-100 text-blue-600" />
        <StatCard label="Late" value={lateLogs.length} icon={AlertCircle}
          colorText={lateLogs.length > 0 ? 'text-red-700' : 'text-gray-500'}
          colorBg={lateLogs.length > 0 ? 'bg-red-50' : 'bg-gray-50'}
          colorIcon={lateLogs.length > 0 ? 'bg-red-100 text-red-600' : 'bg-gray-100 text-gray-400'} />
        <StatCard label="Absent" value={absentEmps.length} icon={UserX}
          colorText={absentEmps.length > 0 ? 'text-orange-700' : 'text-gray-500'}
          colorBg={absentEmps.length > 0 ? 'bg-orange-50' : 'bg-gray-50'}
          colorIcon={absentEmps.length > 0 ? 'bg-orange-100 text-orange-600' : 'bg-gray-100 text-gray-400'} />
      </div>

      {/* Filters */}
      <div className="flex items-center gap-3 flex-wrap">
        <div className="relative flex-1 basis-full sm:basis-auto min-w-0 sm:min-w-52">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-gray-400" />
          <input
            type="text"
            placeholder="Search employee…"
            dir="auto"
            value={search}
            onChange={e => setSearch(e.target.value)}
            className="w-full min-h-11 pl-9 pr-3 py-2.5 border border-input rounded-xl text-sm bg-white focus:outline-none focus:ring-2 focus:ring-ring"
          />
        </div>
        <input
          type="date"
          value={filterDate}
          onChange={e => setFilterDate(e.target.value)}
          className="min-h-11 min-w-0 px-3 py-2.5 border border-input rounded-xl text-sm bg-white focus:outline-none focus:ring-2 focus:ring-ring"
        />
        <button
          onClick={() => setShowAbsent(s => !s)}
          className={`min-h-11 px-3 py-2.5 rounded-xl text-sm border transition-colors ${
            showAbsent ? 'bg-orange-50 border-orange-200 text-orange-700' : 'bg-white border-gray-200 text-gray-500'
          }`}
        >
          {showAbsent ? 'Hide Absent' : 'Show Absent'}
        </button>
        <button onClick={loadData} aria-label="Refresh" className="flex items-center justify-center min-h-11 min-w-11 p-2.5 border border-gray-200 rounded-xl hover:bg-gray-50 transition-colors bg-white">
          <RefreshCw className={`size-4 text-gray-500 ${loading ? 'animate-spin' : ''}`} />
        </button>
        <span className="text-xs text-gray-500">Updated {fmt(lastUpdate)}</span>
      </div>

      {/* Table */}
      <div className="bg-white rounded-2xl border border-gray-100 overflow-hidden shadow-sm">
        <div className="px-4 sm:px-5 py-4 border-b border-gray-100 flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-semibold text-gray-900">
            Attendance Log
            <span className="ml-2 text-sm font-normal text-gray-500">
              {filteredLogs.length} present{showAbsent && filteredAbsent.length > 0 ? `, ${filteredAbsent.length} absent` : ''}
            </span>
          </h2>
          {isToday && (
            <div className="flex items-center gap-1.5 text-xs text-emerald-600">
              <span className="size-2 bg-emerald-500 rounded-full animate-pulse" />
              Realtime sync active
            </div>
          )}
        </div>

        {loading ? (
          <div className="py-20 text-center">
            <RefreshCw className="size-6 text-gray-300 animate-spin mx-auto mb-3" />
            <p className="text-sm text-gray-500">Loading attendance…</p>
          </div>
        ) : filteredLogs.length === 0 && (!showAbsent || filteredAbsent.length === 0) ? (
          <div className="py-20 text-center">
            <Clock className="size-10 text-gray-200 mx-auto mb-3" />
            <p className="text-sm text-gray-500">No attendance records for this date</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[52rem]">
              <thead>
                <tr className="bg-gray-50 text-left">
                  {['Employee', 'Department', 'Shift', 'Check In', 'Check Out', 'Late', 'Overtime', 'Status'].map(h => (
                    <th key={h} className="field-label px-5 py-3 uppercase whitespace-nowrap">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-50">
                {filteredLogs.map(log => (
                  <tr key={log.id} className="hover:bg-gray-50/80 transition-colors">
                    <td className="px-5 py-3.5">
                      <div className="flex items-center gap-3">
                        <div className="size-9 rounded-full bg-gradient-to-br from-amber-400 to-orange-500 flex items-center justify-center text-white text-xs font-bold shrink-0">
                          {log.fullName.split(' ').map(n => n[0]).join('').slice(0, 2)}
                        </div>
                        <div className="min-w-0">
                          <p dir="auto" className="font-medium text-sm text-gray-900 truncate max-w-[12rem]">{log.fullName}</p>
                          <p className="text-xs text-gray-500">{log.employeeId}</p>
                        </div>
                      </div>
                    </td>
                    <td dir="auto" className="px-5 py-3.5 text-sm text-gray-500">
                      {empDeptMap.get(log.employeeId) || '—'}
                    </td>
                    <td className="px-5 py-3.5 text-sm text-gray-500 whitespace-nowrap">{formatShift(log.scheduledStart, log.scheduledEnd)}</td>
                    <td className="px-5 py-3.5 text-sm font-medium text-gray-800 whitespace-nowrap">{fmt(log.checkInTime)}</td>
                    <td className="px-5 py-3.5 text-sm text-gray-600 whitespace-nowrap">{fmt(log.checkOutTime)}</td>
                    <td className="px-5 py-3.5 text-sm">
                      {log.lateMinutes > 0
                        ? <span className="text-red-600 font-semibold">{log.lateMinutes}m</span>
                        : <span className="text-gray-500">—</span>}
                    </td>
                    <td className="px-5 py-3.5 text-sm">
                      {log.overtimeMinutes > 0
                        ? <span className="text-blue-600 font-medium">+{log.overtimeMinutes}m</span>
                        : <span className="text-gray-500">—</span>}
                    </td>
                    <td className="px-5 py-3.5">
                      <div className="flex items-center gap-1.5">
                        <span className={`whitespace-nowrap px-2.5 py-1 rounded-full text-xs font-medium ${statusStyle[log.status] ?? 'bg-gray-100 text-gray-600'}`}>
                          {log.status.replace('-', ' ')}
                        </span>
                        {log.checkInMethod === 'fingerprint' && (
                          <Fingerprint className="size-3.5 text-amber-500" aria-label="Fingerprint" />
                        )}
                      </div>
                    </td>
                  </tr>
                ))}

                {showAbsent && filteredAbsent.map(emp => (
                  <tr key={emp.id} className="hover:bg-red-50/30 transition-colors">
                    <td className="px-5 py-3.5">
                      <div className="flex items-center gap-3">
                        <div className="size-9 rounded-full bg-gray-200 flex items-center justify-center text-gray-500 text-xs font-bold shrink-0">
                          {emp.fullName.split(' ').map(n => n[0]).join('').slice(0, 2)}
                        </div>
                        <div className="min-w-0">
                          <p dir="auto" className="font-medium text-sm text-gray-600 truncate max-w-[12rem]">{emp.fullName}</p>
                          <p className="text-xs text-gray-500">{emp.employeeId}</p>
                        </div>
                      </div>
                    </td>
                    <td dir="auto" className="px-5 py-3.5 text-sm text-gray-500">{emp.department ?? '—'}</td>
                    <td className="px-5 py-3.5 text-sm text-gray-500 whitespace-nowrap">{formatShift(emp.shiftStart, emp.shiftEnd)}</td>
                    <td colSpan={4} className="px-5 py-3.5 text-sm text-red-400 font-medium italic">Not yet checked in</td>
                    <td className="px-5 py-3.5">
                      <span className="px-2.5 py-1 rounded-full text-xs font-medium bg-red-100 text-red-600">absent</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Summary strip */}
      {logs.length > 0 && (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3 sm:gap-4">
          {[
            { label: 'Attendance Rate', value: employees.length > 0 ? `${Math.round((presentLogs.length / employees.length) * 100)}%` : '—', sub: `${presentLogs.length} of ${employees.length}`, icon: TrendingUp, color: 'text-blue-600', bg: 'bg-blue-50' },
            { label: 'Checked Out',     value: checkedOutLogs.length, sub: `${presentLogs.length - checkedOutLogs.length} still on shift`, icon: CheckCircle, color: 'text-emerald-600', bg: 'bg-emerald-50' },
            { label: 'Total Late Mins', value: `${lateLogs.reduce((s, l) => s + l.lateMinutes, 0)}m`, sub: `across ${lateLogs.length} employees`, icon: AlertCircle, color: 'text-red-600', bg: 'bg-red-50' },
            { label: 'Total Overtime',  value: `${logs.reduce((s, l) => s + l.overtimeMinutes, 0)}m`, sub: `across ${logs.filter(l => l.overtimeMinutes > 0).length} employees`, icon: Clock, color: 'text-purple-600', bg: 'bg-purple-50' },
          ].map(s => (
            <div key={s.label} className={`${s.bg} rounded-xl p-4 border border-black/5 min-w-0`}>
              <s.icon className={`size-5 ${s.color} mb-2`} />
              <p className="text-xs text-gray-500">{s.label}</p>
              <p className={`text-xl font-bold ${s.color}`}>{s.value}</p>
              <p className="text-xs text-gray-500 mt-0.5">{s.sub}</p>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
