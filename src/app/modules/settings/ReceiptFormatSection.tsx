import { useDeferredValue, useEffect, useMemo, useState } from 'react';
import { ReceiptText } from 'lucide-react';
import { useBranch } from '../../context/BranchContext';
import { Switch } from '../../components/ui/switch';
import { PrintService, loadPrintLogo, loadReceiptFont } from '../../services/PrintService';
import type { BranchSettings } from '../../models/types';
import { buildReceiptLines } from '../shared/PaymentModal';
import { mergeReceiptFormat, type ReceiptFormat } from '../../../lib/billFormat';
import { computeTax, round2 } from '../../../lib/money';
import { fmt } from '../../../lib/currency';

const SAMPLE_ORDER = {
  tableNumber: 12,
  items: [
    { productName: 'Chicken Mandi', price: 18, quantity: 2 },
    { productName: 'Mojito', price: 9, quantity: 1, modifiers: [{ optionName: 'Strawberry' }] },
    { productName: 'Hummus', price: 7.5, quantity: 1 },
    { productName: 'Arabic Tea', price: 3, quantity: 2, takeaway: true },
  ],
};
const SAMPLE_SUBTOTAL = 58.5;

const LABELS: [keyof ReceiptFormat['labels'], string][] = [
  ['billNo', 'Bill number'], ['date', 'Date'], ['table', 'Table'], ['order', 'Takeaway / pickup'], ['cashier', 'Cashier'],
  ['subtotal', 'Subtotal'], ['tax', 'Tax'], ['discount', 'Discount'], ['total', 'Total'],
];
const SWITCHES: [keyof ReceiptFormat, string][] = [
  ['showLogo', 'Logo'], ['showAddress', 'Address and phone ("From" lines)'], ['showCashier', 'Cashier name'], ['showZeroTax', 'Tax line when the tax is 0'],
];
const TEXTS: [keyof ReceiptFormat, string, string][] = [
  ['extraLine', 'Extra line under the address', 'e.g. Halal / SST No. …'],
  ['thankYou', 'Thank-you line (paid receipt)', ''],
  ['footerNote', 'Last line', 'e.g. Wi-Fi password: …'],
  ['notPaidNote', 'Last line of a bill before payment', ''],
];

const input = 'w-full min-h-11 px-3 py-2 border border-input rounded-xl text-sm';
const seg = (on: boolean) => `flex-1 min-h-11 px-3 rounded-xl border-2 text-xs font-semibold ${on ? 'border-gray-900 bg-gray-50 text-gray-900' : 'border-gray-200 text-gray-500'}`;

/** Business Settings' Receipt card: the branch's printed receipt format with a live picture of it,
 *  drawn from the page's unsaved name, logo and "From" text. */
export function ReceiptFormatSection({ settings, onChange }: {
  settings: BranchSettings;
  onChange: (f: ReceiptFormat) => void;
}) {
  const value = settings.receiptFormat;
  const { branch, hasFeature } = useBranch();
  const picture = hasFeature('pilot');
  const [fontReady, setFontReady] = useState(false);   // draws the picture again in the receipt font
  useEffect(() => { if (picture) void loadReceiptFont().then(() => setFontReady(true)); }, [picture]);
  const [paper, setPaper] = useState<58 | 80>(80);
  const [paid, setPaid] = useState(true);
  // Its own copy of the logo: the printing one (preloadPrintLogo) stays the saved logo.
  const [logo, setLogo] = useState<HTMLCanvasElement | null>(null);
  useEffect(() => {
    let on = true;
    void loadPrintLogo(settings.logoUrl).then(c => { if (on) setLogo(c); });
    return () => { on = false; };
  }, [settings.logoUrl]);

  // Typing stays quick on slow tablets: the picture follows when there is time.
  const deferred = useDeferredValue(settings);
  const preview = useMemo(() => {
    const s = deferred;
    const t = computeTax(SAMPLE_SUBTOTAL, s.taxEnabled, s.taxRate, s.taxInclusive);
    const total = s.taxInclusive ? SAMPLE_SUBTOTAL : round2(SAMPLE_SUBTOTAL + t);
    const received = Math.max(60, Math.ceil(total / 10) * 10);
    try {
      return PrintService.preview(buildReceiptLines({
        businessName: s.businessName.trim() || branch?.name || 'Restaurant', invoiceFrom: s.invoiceFrom,
        billNo: '0042', order: SAMPLE_ORDER, cashier: 'Ali', format: mergeReceiptFormat(s.receiptFormat),
        totals: { subtotal: SAMPLE_SUBTOTAL, tax: t, discount: 0, total },
        payment: paid ? [
          { text: 'PAYMENT', value: 'CASH' },
          { text: 'RECEIVED', value: fmt(received) },
          { text: 'CHANGE', value: fmt(received - total) },
        ] : undefined,
      }), paper, { logo, margin: true, picture });
    } catch { return ''; }
  }, [deferred, paper, paid, logo, branch?.name, picture, fontReady]);

  const set = (patch: Partial<ReceiptFormat>) => onChange({ ...value, ...patch });

  return (
    <div className="bg-white rounded-2xl border border-gray-100 overflow-hidden">
      <div className="px-5 py-4 border-b border-gray-100 flex items-center gap-2">
        <ReceiptText className="size-4 text-gray-500" />
        <h2 className="font-semibold text-gray-900">Receipt</h2>
      </div>
      <div className="p-4 sm:p-5 grid grid-cols-1 lg:grid-cols-[1fr_22rem] gap-5">
        <div className="space-y-4 min-w-0">
          <p className="text-xs text-gray-500">What the cashier printers print on every receipt at this branch. The name, logo and address come from Restaurant above (the picture shows them before you save).</p>
          <div className="space-y-1">
            {SWITCHES.map(([k, label]) => (
              <div key={k} className="flex items-center justify-between gap-3 min-h-11">
                <label htmlFor={`rf-${k}`} className="text-sm font-medium text-gray-700 cursor-pointer">{label}</label>
                <Switch id={`rf-${k}`} checked={value[k] as boolean} onCheckedChange={v => set({ [k]: v })} />
              </div>
            ))}
          </div>
          {TEXTS.map(([k, label, placeholder]) => (
            <div key={k}>
              <label htmlFor={`rf-${k}`} className="block text-xs font-medium text-gray-500 mb-1">{label}</label>
              <input id={`rf-${k}`} value={value[k] as string} maxLength={120} placeholder={placeholder} dir="auto"
                onChange={e => set({ [k]: e.target.value })} className={input} />
            </div>
          ))}
          <fieldset>
            <legend className="block text-xs font-medium text-gray-500 mb-2">Words on the receipt</legend>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {LABELS.map(([k, label]) => (
                <div key={k}>
                  <label htmlFor={`rf-l-${k}`} className="block text-xs text-gray-500 mb-1">{label}</label>
                  <input id={`rf-l-${k}`} value={value.labels[k]} maxLength={40} dir="auto"
                    onChange={e => set({ labels: { ...value.labels, [k]: e.target.value } })} className={input} />
                </div>
              ))}
            </div>
          </fieldset>
        </div>

        <div className="space-y-3 lg:sticky lg:top-4 self-start w-full">
          <div className="flex gap-2" role="group" aria-label="Paper width">
            {([80, 58] as const).map(w => (
              <button key={w} type="button" aria-pressed={paper === w} onClick={() => setPaper(w)} className={seg(paper === w)}>{w} mm</button>
            ))}
          </div>
          <div className="flex gap-2" role="group" aria-label="Receipt kind">
            <button type="button" aria-pressed={paid} onClick={() => setPaid(true)} className={seg(paid)}>Paid</button>
            <button type="button" aria-pressed={!paid} onClick={() => setPaid(false)} className={seg(!paid)}>Not paid</button>
          </div>
          <div className="rounded-xl border border-gray-200 bg-gray-50 p-3">
            {preview
              ? <img src={preview} alt="Receipt preview" className="mx-auto bg-white shadow-sm" style={{ width: paper === 58 ? '67%' : '100%', maxWidth: paper === 58 ? 384 : 576 }} />
              : <p className="text-xs text-gray-500 text-center py-8">Preview not available on this device.</p>}
          </div>
          <p className="text-xs text-gray-500">{picture ? 'The receipt prints as this picture. Letters may look slightly different on a tablet that has not loaded the receipt font yet, and in Arabic.' : 'The printer prints English text in its own font, so letters may look slightly different. The layout is the same.'}</p>
        </div>
      </div>
    </div>
  );
}
