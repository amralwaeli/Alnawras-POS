// lib/billFormat.ts
// The branch's receipt format (branch_settings.receipt_format, migration 0077), edited in Business Settings.
// The defaults print exactly the receipt printed before the format existed.
// The restaurant name, logo and address are NOT here: they come from Business Settings' own fields.

/** Strips control characters from printed data (a crafted name can't cut paper or open the drawer). */
export const cleanPrintText = (v: any) => String(v ?? '').replace(/[\x00-\x1F\x7F]/g, ' ').trimEnd();

export interface ReceiptFormat {
  showLogo: boolean;
  /** The address / phone lines from the invoice "From" text. */
  showAddress: boolean;
  /** An optional line under the address, e.g. "Halal" or an SST number. */
  extraLine: string;
  labels: {
    billNo: string; date: string; table: string;
    /** The takeaway / pickup row's label. */
    order: string;
    cashier: string; subtotal: string; tax: string; discount: string; total: string;
  };
  showCashier: boolean;
  /** false = no TAX row when the tax is 0. */
  showZeroTax: boolean;
  thankYou: string;
  /** An optional line after the thank-you, e.g. the Wi-Fi password. */
  footerNote: string;
  /** Printed at the end of a bill printed before payment. */
  notPaidNote: string;
}

export const DEFAULT_RECEIPT_FORMAT: ReceiptFormat = {
  showLogo: true,
  showAddress: true,
  extraLine: '',
  labels: {
    billNo: 'Bill #', date: 'Date', table: 'Table', order: 'Order', cashier: 'Cashier',
    subtotal: 'SUBTOTAL', tax: 'TAX', discount: 'DISCOUNT', total: 'TOTAL',
  },
  showCashier: true,
  showZeroTax: true,
  thankYou: 'THANK YOU FOR YOUR VISIT!',
  footerNote: '',
  notPaidNote: 'Please check your order before paying.',
};

/** Stored keys of the right type over the defaults (text cleaned and trimmed; an empty label keeps its default); anything else is ignored. */
export function mergeReceiptFormat(raw: unknown): ReceiptFormat {
  const r: any = raw && typeof raw === 'object' ? raw : {};
  const pick = <T extends object>(defaults: T, src: any, emptyIsDefault = false): T => {
    const out: any = { ...defaults };
    for (const k of Object.keys(defaults) as (keyof T)[]) {
      const d = defaults[k], v = src?.[k];
      if (typeof d === 'boolean' && typeof v === 'boolean') out[k] = v;
      else if (typeof d === 'string' && typeof v === 'string') out[k] = cleanPrintText(v).trim() || (emptyIsDefault ? d : '');
    }
    return out;
  };
  return {
    ...pick(DEFAULT_RECEIPT_FORMAT, r),
    labels: pick(DEFAULT_RECEIPT_FORMAT.labels, r.labels && typeof r.labels === 'object' ? r.labels : {}, true),
  };
}

// The old per-device Bill Format page's saves; the format is per branch now.
try { localStorage.removeItem('billFormatSettings'); localStorage.removeItem('billFormatLogo'); } catch { /* no storage */ }
