import { useEffect, useRef, useState, useCallback } from 'react';
import QRCode from 'qrcode';
import { Printer, RefreshCw, Clock } from 'lucide-react';
import { toast } from 'sonner';
import { isStaffPhone } from '../../../lib/platform';
import { ensureTableQrToken, rotateTableQrToken, buildGroupOrderUrl } from '../../services/GroupOrderService';

/** QR codes for customer self-ordering, shown and printed from Manage Tables (admin + group ordering on). */

/** One printable sheet per table (same layout as a single print), all in one print window. */
export async function printAllTableQRs(tables: { id: string; number: number }[]) {
  if (isStaffPhone()) { toast.info('Print QR codes from a computer'); return; }   // as printReceipt (PaymentModal)
  // Open first: a window opened after awaits is blocked as a popup.
  const w = window.open('', '', 'width=800,height=600');
  if (!w) { toast.error('Allow pop-ups to print the QR codes'); return; }
  w.document.write('<p style="font-family:system-ui">Preparing QR codes…</p>');
  const sorted = [...tables].sort((x, y) => x.number - y.number);
  const sheets: string[] = [];
  for (const t of sorted) {
    const token = await ensureTableQrToken(t.id);
    if (!token) continue;
    const img = await QRCode.toDataURL(buildGroupOrderUrl(token), { width: 200, margin: 2 });
    sheets.push(`<section><h1>Table ${t.number}</h1><img src="${img}" alt="QR Code" /><p>Scan to view menu and order</p></section>`);
  }
  if (sheets.length < sorted.length) toast.error(`Could not load ${sorted.length - sheets.length} QR code(s)`);
  w.document.open();
  w.document.write(`<html><head><title>Table QR Codes</title><style>
    body { margin: 0; font-family: system-ui, -apple-system, sans-serif; }
    section { height: 100vh; display: flex; flex-direction: column; align-items: center; justify-content: center; page-break-after: always; }
    h1 { font-size: 48px; margin-bottom: 20px; } img { border: 2px solid #000; } p { margin-top: 20px; font-size: 18px; color: #555; }
  </style></head><body onload="window.print()">${sheets.join('')}</body></html>`);
  w.document.close();
}

// ─── Individual QR Card ───────────────────────────────────────────────────────

export function TableQRCard({
  tableNumber,
  tableId,
  branchId,
}: {
  tableNumber: number;
  tableId: string;
  branchId: string;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [token, setToken] = useState<string | null>(null);
  const [url, setUrl] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Load the table's STABLE QR token (reusable across many dining groups).
  const loadToken = useCallback(async () => {
    setLoading(true);
    setError(null);
    const t = await ensureTableQrToken(tableId);
    if (!t) { setError('Could not load QR token'); setLoading(false); return; }
    setToken(t);
    setUrl(buildGroupOrderUrl(t));
    setLoading(false);
  }, [tableId]);

  // Rotate the token — invalidates the old printed QR.
  const regenerate = useCallback(async () => {
    setLoading(true);
    setError(null);
    const t = await rotateTableQrToken(tableId);
    if (!t) { setError('Could not regenerate QR token'); setLoading(false); return; }
    setToken(t);
    setUrl(buildGroupOrderUrl(t));
    setLoading(false);
  }, [tableId]);

  useEffect(() => { void loadToken(); }, [loadToken]);

  // Render QR code whenever the URL changes
  useEffect(() => {
    if (!url || !canvasRef.current) return;
    QRCode.toCanvas(canvasRef.current, url, {
      width: 200,
      margin: 2,
      color: { dark: '#000000', light: '#FFFFFF' },
    });
  }, [url]);

  const handlePrintSingle = () => {
    if (!canvasRef.current) return;
    if (isStaffPhone()) { toast.info('Print QR codes from a computer'); return; }
    const printWindow = window.open('', '', 'width=800,height=600');
    if (!printWindow) return;
    const qrDataUrl = canvasRef.current.toDataURL();
    printWindow.document.write(`
      <html>
        <head>
          <title>Table ${tableNumber} QR Code</title>
          <style>
            body {
              display: flex; flex-direction: column;
              align-items: center; justify-content: center;
              height: 100vh; margin: 0;
              font-family: system-ui, -apple-system, sans-serif;
            }
            h1 { font-size: 48px; margin-bottom: 20px; }
            img { border: 2px solid #000; }
            p { margin-top: 20px; font-size: 18px; color: #555; }
            .token { font-size: 10px; color: #aaa; margin-top: 8px; word-break: break-all; max-width: 220px; text-align: center; }
          </style>
        </head>
        <body>
          <h1>Table ${tableNumber}</h1>
          <img src="${qrDataUrl}" alt="QR Code" />
          <p>Scan to view menu and order</p>
          <p class="token">Token: ${token?.slice(0, 16)}…</p>
        </body>
      </html>
    `);
    printWindow.document.close();
    printWindow.print();
  };

  return (
    <div className="bg-white border-2 rounded-xl p-4 sm:p-6 min-w-0 text-center print:break-inside-avoid shadow-sm">
      <h3 className="font-semibold text-xl mb-4">Table {tableNumber}</h3>

      <div className="flex justify-center mb-4 relative">
        {loading && (
          <div className="absolute inset-0 flex items-center justify-center bg-white/80 rounded-lg z-10">
            <div className="w-6 h-6 border-2 border-orange-500 border-t-transparent rounded-full animate-spin" />
          </div>
        )}
        <canvas ref={canvasRef} className="border-2 border-gray-200 rounded-lg max-w-full h-auto" />
      </div>

      {error && (
        <p className="text-xs text-red-500 mb-3">Error: {error}</p>
      )}

      {/* Token preview — shows only first 16 chars for security */}
      {token && !loading && (
        <div className="flex items-center justify-center gap-1.5 mb-3">
          <Clock className="size-3 text-gray-400" />
          <p className="text-xs text-gray-500 font-mono break-all">
            Token: {token.slice(0, 16)}… · Reusable · Multi-device
          </p>
        </div>
      )}

      <div className="flex flex-wrap gap-2 justify-center">
        <button
          onClick={handlePrintSingle}
          disabled={loading || !!error}
          className="min-h-11 flex items-center gap-2 px-3 py-2 bg-gray-100 rounded-lg hover:bg-gray-200 text-sm font-medium print:hidden disabled:opacity-40"
        >
          <Printer className="size-4" />
          Print
        </button>
        <button
          onClick={regenerate}
          disabled={loading}
          title="Regenerate — this invalidates the old QR code immediately"
          className="min-h-11 flex items-center gap-2 px-3 py-2 bg-orange-50 text-orange-700 rounded-lg hover:bg-orange-100 text-sm font-medium print:hidden disabled:opacity-40"
        >
          <RefreshCw className={`size-4 ${loading ? 'animate-spin' : ''}`} />
          Regenerate
        </button>
      </div>
    </div>
  );
}
