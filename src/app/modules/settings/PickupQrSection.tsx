import { useState } from 'react';
import { QrCode, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { uploadMerchantQr, merchantQrUrl } from '../../services/PickupService';
import { validateUpload, IMAGE_TYPES, MB } from '../../../lib/upload';
import { friendlyError } from '../../../lib/errors';

/** The branch's static payment QR: pickup customers pay to it, and the till shows it when Dynamic Payment QR is off. Uploads at once, not with Save. */
export function PickupQrSection({ branchId }: { branchId: string }) {
  const [uploading, setUploading] = useState(false);
  const [missing, setMissing] = useState(false);
  const [version, setVersion] = useState(0);

  const upload = async (file: File) => {
    const verr = validateUpload(file, IMAGE_TYPES, 5 * MB);
    if (verr) { toast.error(verr); return; }
    setUploading(true);
    const res = await uploadMerchantQr(branchId, file);
    setUploading(false);
    if ('url' in res) { toast.success('Payment QR set'); setMissing(false); setVersion(v => v + 1); }
    else if (res.alreadyExists) toast.error('A payment QR is already set. To replace it, ask the system administrator to remove the old one first.');
    else toast.error(friendlyError(res.error, 'QR upload failed'));
  };

  return (
    <div className="bg-white rounded-2xl border border-gray-100 overflow-hidden">
      <div className="px-5 py-4 border-b border-gray-100 flex items-center gap-2">
        <QrCode className="size-4 text-gray-500" />
        <h2 className="font-semibold text-gray-900">Payment QR</h2>
      </div>
      <div className="p-4 sm:p-5 flex flex-wrap items-center gap-4">
        <div className="size-24 rounded-xl border border-gray-200 bg-white flex items-center justify-center overflow-hidden">
          {missing
            ? <span className="text-xs text-gray-500 text-center px-1">No QR set</span>
            : <img key={version} src={`${merchantQrUrl(branchId)}${version ? `?v=${version}` : ''}`} alt="Payment QR" onError={() => setMissing(true)} className="max-w-full max-h-full object-contain" />}
        </div>
        <div className="space-y-2 min-w-0 flex-1">
          <p className="text-xs text-gray-500">Customers scan this QR to pay: pickup orders online, and at the till when Dynamic Payment QR is off. It saves as soon as you choose the image.</p>
          {missing && (
            <label className="min-h-11 inline-flex items-center gap-2 px-4 rounded-xl border border-gray-200 bg-white text-sm font-medium text-gray-700 hover:bg-gray-50 cursor-pointer">
              {uploading ? <Loader2 className="size-4 animate-spin" /> : <QrCode className="size-4" />}
              {uploading ? 'Uploading…' : 'Upload payment QR'}
              <input type="file" accept="image/*" className="sr-only" disabled={uploading}
                onChange={e => { const f = e.target.files?.[0]; if (f) void upload(f); e.target.value = ''; }} />
            </label>
          )}
          {!missing && <p className="text-xs text-gray-500">To replace it, ask the system administrator to remove the old one first.</p>}
        </div>
      </div>
    </div>
  );
}
