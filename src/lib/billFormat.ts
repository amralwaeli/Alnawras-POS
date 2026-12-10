// lib/billFormat.ts
// Presentation options for the browser-printed receipt, saved per device.
// The restaurant name and logo are NOT here: they always come from Business Settings (branch settings).

export interface BillFormatSettings {
  branchTagline: string;
  headerNote: string;
  cashierLabel: string;
  registerLabel: string;
  subtotalLabel: string;
  discountLabel: string;
  taxLabel: string;
  totalLabel: string;
  thankYouMessage: string;
  footerNote: string;
  showLogo: boolean;
  showTimestamp: boolean;
  showCashierName: boolean;
}

export const defaultBillFormatSettings: BillFormatSettings = {
  branchTagline: '',
  headerNote: 'Dine-in Order',
  cashierLabel: 'Served by',
  registerLabel: 'Register #1',
  subtotalLabel: 'Subtotal',
  discountLabel: 'Discount',
  taxLabel: 'Tax',
  totalLabel: 'Total',
  thankYouMessage: 'Thank you! Visit us again soon.',
  footerNote: 'Receipt generated electronically',
  showLogo: true,
  showTimestamp: true,
  showCashierName: true,
};

/** The old template tagline, saved on every device that edited any field; it is not the restaurant's own text. */
const OLD_DEFAULT_TAGLINE = 'Fresh • Fast • Friendly';

let cachedSettings: BillFormatSettings | null = null;

export function loadBillFormatSettings(): BillFormatSettings {
  if (cachedSettings) return cachedSettings;
  try {
    const stored = localStorage.getItem('billFormatSettings');
    if (stored) {
      // Older saves also hold restaurantName / logoUrl (now from Business Settings): dropped here.
      const { restaurantName, logoUrl, ...parsed } = JSON.parse(stored);
      if (parsed.branchTagline === OLD_DEFAULT_TAGLINE) parsed.branchTagline = '';
      cachedSettings = { ...defaultBillFormatSettings, ...parsed };
      return cachedSettings;
    }
  } catch (err) {
    console.warn('Failed to load bill format settings from localStorage:', err);
  }
  cachedSettings = defaultBillFormatSettings;
  return cachedSettings;
}

export function saveBillFormatSettings(settings: Partial<BillFormatSettings>): void {
  try {
    const current = { ...defaultBillFormatSettings, ...settings };
    localStorage.setItem('billFormatSettings', JSON.stringify(current));
    localStorage.removeItem('billFormatLogo'); // the old per-device logo; the logo is Business Settings' now
    cachedSettings = current;
  } catch (err) {
    console.error('Failed to save bill format settings:', err);
  }
}
export function resetBillFormatSettings(): void {
  try {
    localStorage.removeItem('billFormatSettings');
    localStorage.removeItem('billFormatLogo');
    cachedSettings = null;
  } catch (err) {
    console.warn('Failed to reset bill format settings:', err);
  }
}

