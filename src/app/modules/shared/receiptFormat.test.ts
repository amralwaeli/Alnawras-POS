import { describe, it, expect, vi, beforeAll } from 'vitest';
vi.mock('../../../lib/supabase', () => ({ supabase: {} }));
import { buildReceiptLines, splitGuestReceipt } from './PaymentModal';
import { setBranding } from '../../../lib/branding';
import { mergeReceiptFormat } from '../../../lib/billFormat';
import { preloadPrintLogo } from '../../services/PrintService';

const at = new Date(2026, 0, 2, 13, 5);
const order = {
  tableNumber: 12,
  items: [
    { productName: 'Chicken Mandi', price: 18, quantity: 2 },
    { productName: 'Mojito', price: 9, quantity: 1, modifiers: [{ optionName: 'Strawberry' }] },
    { productName: 'Gone', price: 5, quantity: 1, status: 'cancelled' },
  ],
};
const totals = { subtotal: 45, tax: 0, discount: 0, total: 45 };
const paid = { businessName: 'Smart Cafe', billNo: '0042', order, cashier: 'Ali', totals, at, payment: [{ text: 'PAYMENT', value: 'CASH' }] };

describe('receipt with the default format (as before the format existed, plus Powered by SmartPos)', () => {
  beforeAll(() => setBranding({ invoiceFrom: 'Smart Cafe\nKarrada St.\n0770 123 4567' }));

  it('paid', () => { expect(buildReceiptLines(paid)).toMatchInlineSnapshot(`
    [
      "logo",
      {
        "align": "center",
        "style": "large",
        "text": "SMART CAFE",
      },
      {
        "align": "center",
        "text": "Karrada St.",
      },
      {
        "align": "center",
        "text": "0770 123 4567",
      },
      "rule",
      {
        "text": "Bill #",
        "value": "0042",
      },
      {
        "text": "Date",
        "value": "02/01/26, 1:05 pm",
      },
      {
        "text": "Table",
        "value": "Table 12",
      },
      {
        "text": "Cashier",
        "value": "Ali",
      },
      "rule",
      {
        "text": "2 x Chicken Mandi",
        "value": "RM 36.00",
      },
      {
        "text": "1 x Mojito",
        "value": "RM 9.00",
      },
      {
        "text": "     + Strawberry",
      },
      "rule",
      {
        "text": "SUBTOTAL",
        "value": "RM 45.00",
      },
      {
        "text": "TAX",
        "value": "RM 0.00",
      },
      {
        "text": "DISCOUNT",
        "value": "RM 0.00",
      },
      {
        "style": "large",
        "text": "TOTAL",
        "value": "RM 45.00",
      },
      "rule",
      {
        "text": "PAYMENT",
        "value": "CASH",
      },
      "rule",
      {
        "align": "center",
        "text": "THANK YOU FOR YOUR VISIT!",
      },
      {
        "align": "center",
        "style": "small",
        "text": "Powered by SmartPos",
      },
    ]
  `); });
  it('not paid, takeaway', () => {
    expect(buildReceiptLines({ ...paid, payment: undefined, order: { ...order, orderType: 'takeaway' } })).toMatchInlineSnapshot(`
      [
        "logo",
        {
          "align": "center",
          "style": "large",
          "text": "SMART CAFE",
        },
        {
          "align": "center",
          "text": "Karrada St.",
        },
        {
          "align": "center",
          "text": "0770 123 4567",
        },
        {
          "align": "center",
          "style": "large",
          "text": "BILL - NOT PAID",
        },
        "rule",
        {
          "text": "Bill #",
          "value": "0042",
        },
        {
          "text": "Date",
          "value": "02/01/26, 1:05 pm",
        },
        {
          "text": "Order",
          "value": "Takeaway",
        },
        {
          "text": "Cashier",
          "value": "Ali",
        },
        "rule",
        {
          "text": "2 x Chicken Mandi",
          "value": "RM 36.00",
        },
        {
          "text": "1 x Mojito",
          "value": "RM 9.00",
        },
        {
          "text": "     + Strawberry",
        },
        "rule",
        {
          "text": "SUBTOTAL",
          "value": "RM 45.00",
        },
        {
          "text": "TAX",
          "value": "RM 0.00",
        },
        {
          "text": "DISCOUNT",
          "value": "RM 0.00",
        },
        {
          "style": "large",
          "text": "TOTAL",
          "value": "RM 45.00",
        },
        "rule",
        {
          "align": "center",
          "text": "Please check your order before paying.",
        },
      ]
    `);
  });
  it('split guest with a % discount', () => {
    expect(splitGuestReceipt({
      businessName: 'Smart Cafe', billNo: '', order, cashier: 'Ali', rows: order.items.slice(0, 1), part: 1,
      disc: { kind: 'pct', value: 10 }, discount: 3.6, amount: 32.4, tax: { taxEnabled: false, taxRate: 0, taxInclusive: false },
      method: 'cash', received: 50,
    }).lines.filter(l => typeof l !== 'object' || l.text !== 'Date')).toMatchInlineSnapshot(`
      [
        "logo",
        {
          "align": "center",
          "style": "large",
          "text": "SMART CAFE",
        },
        {
          "align": "center",
          "text": "Karrada St.",
        },
        {
          "align": "center",
          "text": "0770 123 4567",
        },
        {
          "align": "center",
          "style": "bold",
          "text": "SPLIT PAYMENT - PART 1",
        },
        "rule",
        {
          "text": "Bill #",
          "value": "-",
        },
        {
          "text": "Table",
          "value": "Table 12",
        },
        {
          "text": "Cashier",
          "value": "Ali",
        },
        "rule",
        {
          "text": "2 x Chicken Mandi",
          "value": "RM 36.00",
        },
        "rule",
        {
          "text": "SUBTOTAL",
          "value": "RM 36.00",
        },
        {
          "text": "TAX",
          "value": "RM 0.00",
        },
        {
          "text": "DISCOUNT 10%",
          "value": "RM 3.60",
        },
        {
          "style": "large",
          "text": "TOTAL",
          "value": "RM 32.40",
        },
        "rule",
        {
          "text": "PAYMENT",
          "value": "CASH",
        },
        {
          "text": "RECEIVED",
          "value": "RM 50.00",
        },
        {
          "text": "CHANGE",
          "value": "RM 17.60",
        },
        "rule",
        {
          "align": "center",
          "text": "THANK YOU FOR YOUR VISIT!",
        },
        {
          "align": "center",
          "style": "small",
          "text": "Powered by SmartPos",
        },
      ]
    `);
  });
});

const texts = (lines: any[]) => lines.filter(l => typeof l === 'object').map(l => l.text);
const fmtWith = (patch: any) => mergeReceiptFormat({ ...patch });

describe('receipt with a branch format', () => {
  beforeAll(() => setBranding({ invoiceFrom: 'Karrada St.' }));

  it('toggles hide their lines', () => {
    const lines = buildReceiptLines({ ...paid, format: fmtWith({ showLogo: false, showAddress: false, showCashier: false, showZeroTax: false }) });
    expect(lines).not.toContain('logo');
    expect(texts(lines)).not.toContain('Karrada St.');
    expect(texts(lines)).not.toContain('Cashier');
    expect(texts(lines)).not.toContain('TAX');
  });

  it('a tax above 0 prints even with the zero-tax line off', () => {
    const lines = buildReceiptLines({ ...paid, totals: { ...totals, tax: 2.7 }, format: fmtWith({ showZeroTax: false }) });
    expect(texts(lines)).toContain('TAX');
  });

  it('custom labels and optional lines appear (control characters removed)', () => {
    const format = fmtWith({
      extraLine: 'Halal', footerNote: 'Wi-Fi: cafe123', thankYou: 'Terima kasih!',
      labels: { billNo: 'Resit', date: 'Tarikh', table: 'Meja', cashier: 'Juruwang', subtotal: 'Jumlah kecil', tax: 'SST', discount: 'Diskaun', total: 'JUMLAH\x1b' },
    });
    const lines = buildReceiptLines({ ...paid, format });
    expect(lines).toContainEqual({ text: 'Halal', align: 'center' });
    expect(lines).toContainEqual({ text: 'Meja', value: 'Meja 12' });
    expect(texts(lines)).toEqual(expect.arrayContaining(['Resit', 'Tarikh', 'Juruwang', 'Jumlah kecil', 'SST', 'Diskaun', 'JUMLAH']));
    expect(texts(lines).slice(-3)).toEqual(['Terima kasih!', 'Powered by SmartPos', 'Wi-Fi: cafe123']);
    const unpaid = buildReceiptLines({ ...paid, payment: undefined, order: { ...order, orderType: 'pickup' }, format: fmtWith({ notPaidNote: 'Semak dulu', labels: { order: 'Pesanan' } }) });
    expect(unpaid).toContainEqual({ text: 'Pesanan', value: 'Pickup' });
    expect(texts(unpaid).slice(-1)).toEqual(['Semak dulu']);
  });

  it("a split guest's discount uses the discount label", () => {
    const r = splitGuestReceipt({
      businessName: 'Smart Cafe', billNo: '', order, cashier: 'Ali', rows: order.items.slice(0, 1), part: 1,
      disc: { kind: 'pct', value: 10 }, discount: 3.6, amount: 32.4, tax: { taxEnabled: false, taxRate: 0, taxInclusive: false },
      method: 'cash', received: null, format: fmtWith({ labels: { discount: 'Diskaun' } }),
    });
    expect(texts(r.lines)).toContain('Diskaun 10%');
  });
});

describe('receipt preview inputs', () => {
  it('uses the given "From" text over the saved one', () => {
    setBranding({ invoiceFrom: 'Saved St.' });
    const lines = buildReceiptLines({ ...paid, invoiceFrom: 'Unsaved Rd.' });
    expect(texts(lines)).toContain('Unsaved Rd.');
    expect(texts(lines)).not.toContain('Saved St.');
  });

  it('asking for the same logo again keeps the one loaded or loading', () => {
    const first = preloadPrintLogo('https://example.test/logo.png');
    expect(preloadPrintLogo('https://example.test/logo.png')).toBe(first);
    expect(preloadPrintLogo('')).not.toBe(first);
  });
});

describe('Powered by SmartPos', () => {
  it('is on a paid receipt even with the thank-you line emptied, never on a bill before payment', () => {
    const line = { text: 'Powered by SmartPos', style: 'small', align: 'center' };
    expect(buildReceiptLines({ ...paid, format: mergeReceiptFormat({ thankYou: '' }) })).toContainEqual(line);
    expect(buildReceiptLines({ ...paid, payment: undefined })).not.toContainEqual(line);
  });
});
