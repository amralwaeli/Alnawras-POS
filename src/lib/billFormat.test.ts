import { describe, it, expect } from 'vitest';
import { mergeReceiptFormat, DEFAULT_RECEIPT_FORMAT } from './billFormat';

describe('mergeReceiptFormat', () => {
  it('junk or nothing stored gives the defaults', () => {
    for (const raw of [undefined, null, {}, 'x', 42, [], { labels: 'x' }]) expect(mergeReceiptFormat(raw)).toEqual(DEFAULT_RECEIPT_FORMAT);
  });

  it('keeps stored keys of the right type (trimmed) and ignores the rest', () => {
    const f = mergeReceiptFormat({
      showLogo: false, showCashier: 'no', extraLine: '  Halal  ', thankYou: 7, footerNote: 'Wi-Fi: cafe123', other: true,
      labels: { total: ' JUMLAH ', tax: '', billNo: null, extra: 'x' },
    });
    expect(f.showLogo).toBe(false);
    expect(f.showCashier).toBe(true);
    expect(f.extraLine).toBe('Halal');
    expect(f.thankYou).toBe(DEFAULT_RECEIPT_FORMAT.thankYou);
    expect(f.footerNote).toBe('Wi-Fi: cafe123');
    expect(f.labels).toEqual({ ...DEFAULT_RECEIPT_FORMAT.labels, total: 'JUMLAH' });   // an empty label keeps its default
    expect(f).not.toHaveProperty('other');
  });

  it('an emptied optional line stays empty', () => {
    expect(mergeReceiptFormat({ thankYou: '  ', notPaidNote: '' })).toMatchObject({ thankYou: '', notPaidNote: '' });
  });
});

describe('mergeReceiptFormat control characters', () => {
  it('removes them before the empty check', () => {
    const esc = String.fromCharCode(27), nl = String.fromCharCode(10);
    const f = mergeReceiptFormat({ footerNote: esc + nl, labels: { total: esc }, extraLine: 'Ha' + esc + 'lal' });
    expect(f.footerNote).toBe('');
    expect(f.labels.total).toBe(DEFAULT_RECEIPT_FORMAT.labels.total);
    expect(f.extraLine).toBe('Ha lal');
  });
});
