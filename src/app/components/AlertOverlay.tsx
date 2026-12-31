/**
 * AlertOverlay.tsx
 *
 * Full-screen, beeping in-app alert. Mounted once at the app root; renders
 * nothing until an alert is pushed (waiter call / new pickup order). Beeps until
 * a staff member taps Acknowledge.
 */
import { useEffect } from 'react';
import { Bell, Package, Check, Ban, Printer as PrinterIcon, RotateCcw } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { isStaffPhone } from '../../lib/platform';
import { AlertService, useAlerts, startBeeping, stopBeeping, unlockAudio, AppAlert } from '../services/AlertService';

export function AlertOverlay() {
  const alerts = useAlerts();

  // Beep while any alert is active.
  useEffect(() => {
    if (alerts.length > 0) startBeeping(); else stopBeeping();
  }, [alerts.length]);

  // Unlock audio on the first user interaction so the beep can play later.
  useEffect(() => {
    const unlock = () => unlockAudio();
    // iPhones allow sound from the end of a touch, not from pointerdown.
    const unlockPhone = () => { if (isStaffPhone()) unlockAudio(); };
    document.addEventListener('pointerdown', unlock);
    document.addEventListener('touchend', unlockPhone);
    return () => { document.removeEventListener('pointerdown', unlock); document.removeEventListener('touchend', unlockPhone); };
  }, []);

  if (alerts.length === 0) return null;

  const acknowledge = async (a: AppAlert) => {
    // Acknowledging a table call also clears the table's "needs waiter" flag.
    if (a.kind === 'table' && a.tableId) {
      try { await supabase.from('tables').update({ needs_waiter: false }).eq('id', a.tableId); } catch { /* ignore */ }
    }
    AlertService.dismiss(a.id);
  };

  return (
    <div className="fixed inset-0 z-[9999] bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-sm space-y-3 max-h-[90dvh] overflow-y-auto overscroll-contain">
        {alerts.map(a => (
          <div key={a.id} className="bg-white rounded-3xl shadow-2xl p-5 sm:p-6 text-center border-4 border-orange-400 animate-pulse">
            <div className="mx-auto mb-3 size-16 rounded-full bg-orange-100 flex items-center justify-center animate-bounce">
              {a.kind === 'table' ? <Bell className="size-8 text-orange-600" />
                : a.kind === 'item' ? <Ban className="size-8 text-red-600" />
                : a.kind === 'print' ? <PrinterIcon className="size-8 text-red-600" />
                : <Package className="size-8 text-orange-600" />}
            </div>
            <h2 className="text-2xl font-black text-gray-900 break-words" dir="auto">{a.title}</h2>
            <p className="text-gray-600 mt-1 mb-5 break-words whitespace-pre-line" dir="auto">{a.body}</p>
            {a.action ? (
              <>
                <button
                  onClick={a.action.run}
                  className="w-full py-4 bg-red-600 text-white rounded-2xl font-black text-xl flex items-center justify-center gap-2 active:scale-95 hover:bg-red-700 transition-colors"
                >
                  <RotateCcw className="size-6" /> {a.action.label}
                </button>
                <button onClick={() => acknowledge(a)} className="w-full min-h-11 mt-2 text-gray-500 font-semibold">
                  {a.dismissLabel ?? 'Close'}
                </button>
              </>
            ) : (
              <button
                onClick={() => acknowledge(a)}
                className="w-full py-3.5 bg-orange-700 text-white rounded-2xl font-black text-lg flex items-center justify-center gap-2 active:scale-95 hover:bg-orange-800 transition-colors"
              >
                <Check className="size-5" /> Acknowledge
              </button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
