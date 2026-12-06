import { describe, it, expect, vi } from 'vitest';

vi.mock('@capacitor/core', () => ({ registerPlugin: () => ({}) }));
vi.mock('../../lib/platform', () => ({ isNativeApp: () => false }));

import { rasterToEscPos } from './PrintService';

describe('rasterToEscPos', () => {
  it('packs pixels MSB-first and wraps them in init, GS v 0, feed and cut', () => {
    // 10 x 2 image: row 0 = first and last pixel black, row 1 = pixel 8 black.
    const px = new Uint8Array(20);
    px[0] = 1; px[9] = 1; px[18] = 1;
    const out = Array.from(rasterToEscPos(px, 10, 2));
    expect(out.slice(0, 2)).toEqual([0x1b, 0x40]);
    expect(out.slice(2, 10)).toEqual([0x1d, 0x76, 0x30, 0x00, 2, 0, 2, 0]); // 2 bytes wide, 2 rows
    expect(out.slice(10, 14)).toEqual([0x80, 0x40, 0x00, 0x80]);
    expect(out.slice(14)).toEqual([0x0a, 0x0a, 0x0a, 0x1d, 0x56, 0x42, 0x00]);
  });

  it('splits tall images into bands of at most 255 rows', () => {
    const width = 576, height = 600; // 72 bytes per row -> bands of 255, 255, 90
    const out = rasterToEscPos(new Uint8Array(width * height), width, height);
    expect(out.length).toBe(2 + 3 * 8 + 72 * height + 7);
    const headerAt = (o: number) => Array.from(out.slice(o, o + 8));
    expect(headerAt(2)).toEqual([0x1d, 0x76, 0x30, 0x00, 72, 0, 255, 0]);
    expect(headerAt(2 + 8 + 72 * 255)).toEqual([0x1d, 0x76, 0x30, 0x00, 72, 0, 255, 0]);
    expect(headerAt(2 + 2 * (8 + 72 * 255))).toEqual([0x1d, 0x76, 0x30, 0x00, 72, 0, 90, 0]);
  });
});

import { buildEscPos, drainMs, PrintService, type ReceiptLine } from './PrintService';

// Stand-in for the canvas: the same row heights as PrintService.draw (80 mm), no wrapping.
const draw = (run: ReceiptLine[]) => {
  const h = run.reduce((n, l) => n + (l === 'rule' ? 14 : l === 'logo' ? 130 : l.style === 'large' ? 49 : l.style === 'medium' ? 41 : 32), 8);
  return { pixels: new Uint8Array(576 * h), width: 576, height: h };
};
const has = (out: Uint8Array, seq: number[]) => Array.from(out).join(',').includes(seq.join(','));
const count = (out: Uint8Array, seq: number[]) => Array.from(out).join(',').split(seq.join(',')).length - 1;
const GS_V_0 = [0x1d, 0x76, 0x30, 0x00];
const ascii = (s: string) => Array.from(s, c => c.charCodeAt(0));

describe('buildEscPos (hybrid tickets)', () => {
  it('prints an ASCII-only ticket as text, no image, same init and cut', () => {
    const out = buildEscPos([{ text: 'TABLE 5', style: 'large', align: 'center' }, 'rule', { text: '2 x Burger' }], 80, draw);
    expect(has(out, GS_V_0)).toBe(false);
    expect(Array.from(out.slice(0, 8))).toEqual([0x1b, 0x40, 0x1b, 0x4d, 0x00, 0x1b, 0x52, 0x00]);   // init, font A, USA set
    expect(Array.from(out.slice(-7))).toEqual([0x0a, 0x0a, 0x0a, 0x1d, 0x56, 0x42, 0x00]);
    expect(has(out, [0x1b, 0x61, 1, 0x1d, 0x21, 0x11, 0x1b, 0x45, 1, ...ascii('TABLE 5'), 0x0a])).toBe(true);   // large = GS ! 0x11, centered
    expect(has(out, [0x1b, 0x45, 0, ...ascii('-'.repeat(47)), 0x0a])).toBe(true);   // one column left free
  });

  it('leaves the image job byte-identical (no font or character-set commands)', () => {
    expect(Array.from(rasterToEscPos(new Uint8Array(16), 8, 2)))
      .toEqual([0x1b, 0x40, 0x1d, 0x76, 0x30, 0x00, 1, 0, 2, 0, 0, 0, 0x0a, 0x0a, 0x0a, 0x1d, 0x56, 0x42, 0x00]);
  });

  it('draws an Arabic line (and a run of them) as exactly one image band', () => {
    const one = buildEscPos([{ text: 'KITCHEN' }, { text: '2x شاورما دجاج' }, { text: 'end' }], 80, draw);
    expect(count(one, GS_V_0)).toBe(1);
    const run = vi.fn(draw);
    const two = buildEscPos([{ text: 'شاورما' }, { text: 'Juice', value: 'عصير' }, 'logo', { text: 'x' }], 80, run);
    expect(count(two, GS_V_0)).toBe(1);
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0][0]).toHaveLength(3);
  });

  it('pads a label/value row to one column less than the width (47 on 80 mm, 31 on 58 mm, half in double width)', () => {
    const row = (w: 58 | 80, style?: 'large') => {
      const out = Array.from(buildEscPos([{ text: 'Total', value: '12.50', style }], w, draw));
      const at = out.indexOf(0x54);   // 'T'
      return String.fromCharCode(...out.slice(at, out.indexOf(0x0a, at)));
    };
    expect(row(80)).toBe('Total' + ' '.repeat(47 - 10) + '12.50');
    expect(row(58)).toBe('Total' + ' '.repeat(31 - 10) + '12.50');
    expect(row(80, 'large')).toHaveLength(23);
    expect(row(58, 'large')).toBe('Total' + ' '.repeat(15 - 10) + '12.50');
  });

  it('draws a label/value row that does not fit on one line, never splitting the label', () => {
    const drawn = (lines: ReceiptLine[], w: 58 | 80) => count(buildEscPos(lines, w, draw), GS_V_0);
    // 58 mm large: 15 columns; "Difference RM -12.50" needs 20.
    expect(drawn([{ text: 'Difference', value: 'RM -12.50', style: 'large' }], 58)).toBe(1);
    expect(drawn([{ text: 'Due', value: 'RM 12.50', style: 'large' }], 58)).toBe(0);   // 12
    // 80 mm large: 23 columns.
    expect(drawn([{ text: 'Difference', value: 'RM -12.50', style: 'large' }], 80)).toBe(0);   // 20
    expect(drawn([{ text: 'Cash difference today', value: 'RM -1,212.50', style: 'large' }], 80)).toBe(1);   // 35
    // Normal style: 31 / 47 columns; a valued row never wraps.
    const long = { text: 'Discount for staff meal and family', value: 'RM -12.50' };   // 44
    expect(drawn([long], 58)).toBe(1);
    expect(drawn([long], 80)).toBe(0);
    expect(drawn([{ ...long, text: long.text + ' guests' }], 80)).toBe(1);   // 51
    // A word wider than the line (no value) is drawn too, not split mid-word.
    expect(drawn([{ text: 'CHICKENSHAWARMAPLATE', style: 'large' }], 58)).toBe(1);
    expect(drawn([{ text: 'CHICKENSHAWARMAPLATE', style: 'large' }], 80)).toBe(0);
  });

  it('wraps long text by words within the columns', () => {
    const out = Array.from(buildEscPos([{ text: 'one two three four five six seven eight nine ten', style: 'large' }], 80, draw));
    const text = String.fromCharCode(...out.filter(b => b >= 0x20 && b < 0x7f || b === 0x0a));
    expect(text).toContain('one two three four five\nsix seven eight nine\nten\n');   // 23 columns
  });

  it('a typical Belad kitchen ticket (bilingual item names) is at least 30% smaller than the full image', () => {
    const lines = PrintService.formatKitchenTicket({ orderType: 'dine_in', tableNumber: 12, customerName: 'Ahmad' }, [
      { quantity: 2, productName: 'Chicken Shawarma شاورما دجاج', added_by_name: 'Sara', notes: 'no pickles' },
      { quantity: 1, productName: 'Meat Shawarma شاورما لحم', added_by_name: 'Sara' },
      { quantity: 3, productName: 'Falafel فلافل', added_by_name: 'Sara', takeaway: true },
      { quantity: 1, productName: 'Hummus حمص', added_by_name: 'Sara' },
      { quantity: 2, productName: 'Fattoush فتوش', added_by_name: 'Sara', notes: 'extra lemon' },
    ], 'kitchen');
    const full = draw(lines);
    const image = rasterToEscPos(full.pixels, full.width, full.height).length;
    const hybrid = buildEscPos(lines, 80, draw).length;
    expect(hybrid).toBeLessThan(image * 0.7);
  });
});

describe('drainMs', () => {
  it('holds ~1 s per 11 KB, at least 0.3 s, at most 8 s', () => {
    expect(drainMs(2)).toBe(300);
    expect(drainMs(33_000)).toBe(3000);
    expect(drainMs(1_000_000)).toBe(8000);
  });
});
