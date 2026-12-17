import { useState } from 'react';
import { Download } from 'lucide-react';
import { toast } from 'sonner';
import { friendlyError } from '../../lib/errors';

/** Export to Excel: shows progress, ignores second clicks while it works, and says when it failed. */
export function ExcelButton({ run, disabled, label = 'Excel', className = 'border border-gray-200 bg-white text-gray-700 hover:bg-gray-50' }: {
  /** Reports what it is doing through `step`. */
  run: (step: (text: string) => void) => Promise<void>;
  disabled?: boolean;
  label?: string;
  className?: string;
}) {
  const [busy, setBusy] = useState('');
  const start = async () => {
    setBusy('Preparing…');
    try { await run(setBusy); }
    catch (e) { console.error('[export]', e); toast.error(friendlyError(e, 'The Excel file could not be made. Check the connection, refresh the page and try again.')); }
    finally { setBusy(''); }
  };
  return (
    <button type="button" onClick={start} disabled={disabled || !!busy} aria-live="polite"
      className={`min-h-11 inline-flex items-center justify-center gap-2 px-4 rounded-xl text-sm font-semibold whitespace-nowrap disabled:opacity-50 ${className}`}>
      <Download className="size-4" aria-hidden="true" /> {busy || label}
    </button>
  );
}
