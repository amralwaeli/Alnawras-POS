import { useState, useEffect, useCallback } from 'react';
import { Fingerprint, RefreshCw, XCircle, CheckCircle, Search, ExternalLink } from 'lucide-react';
import { usePOS } from '../../../context/POSContext';
import { WorkforceController } from '../../../controllers/WorkforceController';
import { HRController } from '../../../controllers/HRController';
import { FingerprintScanner } from '../../../services/FingerprintScanner';
import { EmployeeWithUser } from '../../../models/types';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '../../../components/ui/alert-dialog';

// ─── Fingerprint Enrollment Modal ────────────────────────────────────────────
function FingerprintEnrollModal({
  employee,
  enrolledBy,
  onClose,
  onDone,
}: {
  employee: EmployeeWithUser;
  enrolledBy: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const REQUIRED = 3;
  const [phase, setPhase]         = useState<'connect' | 'scan' | 'confirm' | 'saving' | 'done' | 'error'>('connect');
  const [scanCount, setScanCount] = useState(0);
  const [templates, setTemplates] = useState<string[]>([]);
  const [quality, setQuality]     = useState(0);
  const [errorMsg, setErrorMsg]   = useState('');
  const [deviceName, setDeviceName] = useState('');

  const connect = async () => {
    const res = await FingerprintScanner.connect();
    setDeviceName(res.deviceName || 'Demo Mode');
    setPhase('scan');
  };

  const doScan = async () => {
    const result = await FingerprintScanner.simulateCapture(employee.employeeId + scanCount);
    if (result.success && result.template) {
      const newTemplates = [...templates, result.template];
      setTemplates(newTemplates);
      setQuality(result.quality || 0);
      const next = scanCount + 1;
      setScanCount(next);
      if (next >= REQUIRED) setPhase('confirm');
    } else {
      setErrorMsg(result.error || 'Scan failed');
      setPhase('error');
    }
  };

  const save = async () => {
    setPhase('saving');
    const res = await HRController.enrollFingerprint(
      employee.employeeId,
      templates[templates.length - 1],
      0,
      quality,
      enrolledBy
    );
    if (res.success) {
      setPhase('done');
      setTimeout(() => onDone(), 1800);
    } else {
      setErrorMsg(res.error || 'Failed to save');
      setPhase('error');
    }
  };

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-3 sm:p-4">
      <div className="bg-white rounded-2xl w-full max-w-md shadow-2xl p-5 sm:p-6 max-h-[90dvh] overflow-y-auto overscroll-contain">
        <div className="flex items-center justify-between gap-3 mb-6">
          <h2 className="font-bold text-gray-900">Enroll Fingerprint</h2>
          <button onClick={onClose} aria-label="Close" className="p-1.5 pointer-coarse:p-3 shrink-0 rounded-lg hover:bg-gray-100">
            <XCircle className="size-5 text-gray-400" />
          </button>
        </div>

        <div className="text-center space-y-5">
          <div className={`mx-auto size-20 rounded-2xl flex items-center justify-center ${
            phase === 'done' ? 'bg-emerald-50' : phase === 'error' ? 'bg-red-50' : 'bg-amber-50'
          }`}>
            <Fingerprint className={`size-10 ${
              phase === 'done' ? 'text-emerald-500' : phase === 'error' ? 'text-red-500' : 'text-amber-500'
            } ${phase === 'scan' ? 'animate-pulse' : ''}`} />
          </div>

          <div>
            <p dir="auto" className="font-semibold text-gray-900 break-words">{employee.fullName}</p>
            <p className="text-sm text-gray-500">{employee.employeeId}</p>
          </div>

          {/* Progress dots */}
          <div className="flex justify-center gap-2">
            {Array.from({ length: REQUIRED }, (_, i) => (
              <div key={i} className={`size-4 rounded-full border-2 transition-all ${
                i < scanCount ? 'bg-amber-500 border-amber-500' : 'border-gray-300'
              }`} />
            ))}
          </div>

          {/* Phase messages */}
          {phase === 'connect' && (
            <>
              <p className="text-sm text-gray-600">Connect a fingerprint scanner or use demo mode to enroll.</p>
              <button onClick={connect}
                className="w-full py-3 bg-orange-700 text-white rounded-xl font-medium hover:bg-orange-800 transition-colors">
                Connect Scanner / Demo Mode
              </button>
            </>
          )}

          {phase === 'scan' && scanCount < REQUIRED && (
            <>
              <p className="text-sm text-gray-600">
                Scan {scanCount + 1} of {REQUIRED} — {deviceName && `(${deviceName})`}
              </p>
              <button onClick={doScan}
                className="w-full py-3 bg-orange-700 text-white rounded-xl font-medium hover:bg-orange-800 transition-colors">
                Scan Finger
              </button>
            </>
          )}

          {phase === 'confirm' && (
            <>
              <p className="text-sm text-gray-600">All {REQUIRED} scans captured. Quality: <strong>{quality}%</strong></p>
              <button onClick={save}
                className="w-full py-3 bg-emerald-700 text-white rounded-xl font-medium hover:bg-emerald-800 transition-colors">
                Save Enrollment
              </button>
            </>
          )}

          {phase === 'saving' && (
            <p className="text-sm text-gray-600 flex items-center justify-center gap-2">
              <RefreshCw className="size-4 animate-spin" /> Saving…
            </p>
          )}

          {phase === 'done' && (
            <p className="text-sm text-emerald-600 flex items-center justify-center gap-2">
              <CheckCircle className="size-5" /> Fingerprint enrolled successfully!
            </p>
          )}

          {phase === 'error' && (
            <>
              <p className="text-sm text-red-600">{errorMsg}</p>
              <button onClick={() => { setPhase('scan'); setScanCount(0); setTemplates([]); }}
                className="w-full py-2.5 border border-gray-200 text-gray-700 rounded-xl text-sm hover:bg-gray-50 transition-colors">
                Try Again
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

// ─── Employees → Fingerprints (was the Biometrics tab) ─────────────────────────
export function BiometricsView() {
  const { currentUser } = usePOS();
  const [employees, setEmployees]     = useState<EmployeeWithUser[]>([]);
  const [loading, setLoading]         = useState(true);
  const [search, setSearch]           = useState('');
  const [enrollTarget, setEnrollTarget] = useState<EmployeeWithUser | null>(null);
  const [removeTarget, setRemoveTarget] = useState<EmployeeWithUser | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    const r = await WorkforceController.getEmployees({ status: 'active' });
    if (r.success) setEmployees(r.data);
    setLoading(false);
  }, []);

  useEffect(() => { load(); }, [load]);

  const handleDeleteFP = async (emp: EmployeeWithUser) => {
    await HRController.deleteFingerprint(emp.employeeId);
    load();
  };

  const filtered = employees.filter(e =>
    e.fullName.toLowerCase().includes(search.toLowerCase()) ||
    (e.employeeNumber ?? '').toLowerCase().includes(search.toLowerCase())
  );

  const enrolled  = employees.filter(e => e.hasFingerprint).length;
  const pending   = employees.length - enrolled;

  return (
    <div className="space-y-4 sm:space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-2xl font-bold text-gray-900">Fingerprints</h2>
          <p className="text-sm text-gray-500 mt-0.5">
            {enrolled} enrolled · {pending} pending
          </p>
        </div>
        <a
          href="#/fingerprint-checkin"
          target="_blank"
          rel="noopener noreferrer"
          className="flex items-center gap-2 px-4 py-2.5 min-h-11 bg-orange-700 text-white text-sm font-medium rounded-xl hover:bg-orange-800 transition-colors"
        >
          <ExternalLink className="size-4" /> Open Kiosk
        </a>
      </div>

      {/* Stats */}
      <div className="grid grid-cols-2 gap-3 sm:gap-4">
        {[
          { label: 'Enrolled',     value: enrolled, color: 'bg-emerald-50 text-emerald-600', icon: CheckCircle },
          { label: 'Not Enrolled', value: pending,  color: 'bg-gray-50 text-gray-400',       icon: Fingerprint },
        ].map(s => (
          <div key={s.label} className="bg-white rounded-2xl border border-gray-100 shadow-sm p-4 sm:p-5 min-w-0">
            <div className="flex items-center justify-between gap-2 mb-3">
              <p className="field-label uppercase min-w-0">{s.label}</p>
              <div className={`size-9 shrink-0 rounded-xl flex items-center justify-center ${s.color}`}>
                <s.icon className="size-4" />
              </div>
            </div>
            <p className="text-2xl font-bold text-gray-900">{s.value}</p>
          </div>
        ))}
      </div>

      {/* Search */}
      <div className="relative">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-gray-400" />
        <input
          type="text"
          dir="auto"
          value={search}
          onChange={e => setSearch(e.target.value)}
          placeholder="Search employees…"
          className="w-full min-h-11 pl-9 pr-3 py-2.5 border border-input rounded-xl text-sm bg-white focus:outline-none focus:ring-2 focus:ring-ring"
        />
      </div>

      {/* List */}
      <div className="bg-white rounded-2xl border border-gray-100 shadow-sm overflow-hidden">
        {loading ? (
          <div className="flex items-center justify-center py-16">
            <RefreshCw className="size-6 text-amber-500 animate-spin" />
          </div>
        ) : (
          <div className="divide-y divide-gray-50">
            {filtered.map(emp => (
              <div key={emp.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 sm:px-5 py-4 hover:bg-gray-50 transition-colors">
                <div className={`size-10 rounded-xl flex items-center justify-center shrink-0 ${
                  emp.hasFingerprint ? 'bg-emerald-100' : 'bg-gray-100'
                }`}>
                  <Fingerprint className={`size-5 ${emp.hasFingerprint ? 'text-emerald-600' : 'text-gray-400'}`} />
                </div>
                <div className="flex-1 min-w-[9rem]">
                  <p dir="auto" className="text-sm font-medium text-gray-900 break-words">{emp.fullName}</p>
                  <p className="text-xs text-gray-500 break-words">{emp.employeeNumber ?? emp.employeeId} · {emp.role}</p>
                </div>
                <div className="flex items-center gap-2 ml-auto">
                  {emp.hasFingerprint ? (
                    <>
                      <span className="whitespace-nowrap text-xs font-medium text-emerald-600 bg-emerald-50 px-2.5 py-1 rounded-full">Enrolled</span>
                      <button
                        onClick={() => setEnrollTarget(emp)}
                        className="text-xs text-gray-500 hover:text-amber-600 px-2.5 py-1 pointer-coarse:py-3 rounded-lg hover:bg-amber-50 transition-colors"
                      >
                        Re-enroll
                      </button>
                      <button
                        onClick={() => setRemoveTarget(emp)}
                        className="p-1.5 pointer-coarse:p-3 rounded-lg text-gray-500 hover:text-red-600 hover:bg-red-50 transition-colors"
                        title="Remove fingerprint"
                      >
                        <XCircle className="size-4" />
                      </button>
                    </>
                  ) : (
                    <button
                      onClick={() => setEnrollTarget(emp)}
                      className="flex items-center gap-1.5 text-xs font-medium text-amber-600 bg-amber-50 hover:bg-amber-100 px-3 py-1.5 pointer-coarse:py-3 rounded-xl transition-colors"
                    >
                      <Fingerprint className="size-3.5" /> Enroll
                    </button>
                  )}
                </div>
              </div>
            ))}
            {filtered.length === 0 && (
              <div className="py-12 text-center text-sm text-gray-500">No employees found.</div>
            )}
          </div>
        )}
      </div>

      <AlertDialog open={!!removeTarget} onOpenChange={open => { if (!open) setRemoveTarget(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove fingerprint?</AlertDialogTitle>
            <AlertDialogDescription>{removeTarget?.fullName} can no longer clock in with a fingerprint until it is enrolled again.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="min-h-11">Back</AlertDialogCancel>
            <AlertDialogAction className="min-h-11 bg-red-600 hover:bg-red-700 text-white" onClick={() => { if (removeTarget) void handleDeleteFP(removeTarget); setRemoveTarget(null); }}>Remove</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {enrollTarget && currentUser && (
        <FingerprintEnrollModal
          employee={enrollTarget}
          enrolledBy={currentUser.id}
          onClose={() => setEnrollTarget(null)}
          onDone={() => { setEnrollTarget(null); load(); }}
        />
      )}
    </div>
  );
}
