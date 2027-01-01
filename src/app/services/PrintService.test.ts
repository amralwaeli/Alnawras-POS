import { describe, it, expect, vi, afterEach } from 'vitest';
import { createHash } from 'node:crypto';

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

import { buildEscPos, drainMs, loadReceiptFont, PrintService, receiptToEscPos, setPictureReceipts, type ReceiptLine } from './PrintService';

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

describe('buildEscPos small style and receipt margin', () => {
  const textOf = (out: Uint8Array) => Array.from(out);

  it('a small line prints in font B (64 columns on 80 mm), not bold, then back to font A', () => {
    const out = buildEscPos([{ text: 'Powered by SmartPos', style: 'small', align: 'center' }, { text: 'after' }], 80, draw);
    expect(has(out, [0x1b, 0x61, 1, 0x1d, 0x21, 0x00, 0x1b, 0x45, 0, 0x1b, 0x4d, 0x01, ...ascii('Powered by SmartPos'), 0x0a, 0x1b, 0x4d, 0x00])).toBe(true);
    expect(has(out, GS_V_0)).toBe(false);
    // 63 font-B columns fit as text; a 64-character word is drawn.
    expect(has(buildEscPos([{ text: 'x'.repeat(63), style: 'small' }], 80, draw), GS_V_0)).toBe(false);
    expect(has(buildEscPos([{ text: 'x'.repeat(64), style: 'small' }], 80, draw), GS_V_0)).toBe(true);
  });

  it('margin: left rows start after one space, label/value rows and rules are one column narrower', () => {
    const row = (w: 58 | 80, margin: boolean) => {
      const out = textOf(buildEscPos([{ text: 'Total', value: '12.50' }], w, draw, margin));
      const at = out.indexOf(0x54) - (margin ? 1 : 0);
      return String.fromCharCode(...out.slice(at, out.indexOf(0x0a, at)));
    };
    expect(row(80, true)).toBe(' Total' + ' '.repeat(46 - 10) + '12.50');
    expect(row(58, true)).toBe(' Total' + ' '.repeat(30 - 10) + '12.50');
    expect(row(80, false)).toBe('Total' + ' '.repeat(47 - 10) + '12.50');
    const rule = buildEscPos(['rule'], 80, draw, true);
    expect(has(rule, [0x1b, 0x45, 0, 0x20, ...ascii('-'.repeat(46)), 0x0a])).toBe(true);
  });

  it('margin: a double-width row keeps 23 columns, indented by one normal-size space; centred rows are not indented', () => {
    const out = buildEscPos([{ text: 'TOTAL', value: 'RM 58.50', style: 'large' }, { text: 'SMART CAFE', style: 'large', align: 'center' }], 80, draw, true);
    expect(has(out, [0x1d, 0x21, 0x00, 0x1b, 0x4d, 0x00, 0x20, 0x1d, 0x21, 0x11, 0x1b, 0x4d, 0x00, ...ascii('TOTAL' + ' '.repeat(23 - 13) + 'RM 58.50'), 0x0a])).toBe(true);
    expect(has(out, [0x1b, 0x45, 1, ...ascii('SMART CAFE'), 0x0a])).toBe(true);
  });
});

describe('draw margin (customer receipts)', () => {
  // A stand-in canvas: records where text and rule dashes go; text is 10 px per character.
  const calls: { op: string; x: number }[] = [];
  const fakeCanvas = () => {
    const c: any = { width: 0, height: 0 };
    c.getContext = () => ({
      measureText: (t: string) => ({ width: t.length * 10 }),
      fillRect: (x: number) => calls.push({ op: 'rect', x }),
      fillText: (_t: string, x: number) => calls.push({ op: 'text', x }),
      drawImage: () => {},
      getImageData: () => ({ data: new Uint8ClampedArray(c.width * c.height * 4).fill(255) }),
    });
    return c;
  };
  const drawn = (margin: boolean) => {
    vi.stubGlobal('document', { createElement: fakeCanvas });
    calls.length = 0;
    const r = (PrintService as any).draw([{ text: 'شاورما' }, 'rule', { text: 'Total', value: '12.50' }], 80, null, margin);
    vi.unstubAllGlobals();
    return { height: r.height, texts: calls.filter(c => c.op === 'text').map(c => c.x), firstDash: calls.filter(c => c.op === 'rect')[1]?.x };
  };

  it('moves text and rules in from the sides only: the band is as tall as without the margin', () => {
    const plain = drawn(false), wide = drawn(true);
    expect(wide.height).toBe(plain.height);
    expect(plain.texts).toEqual([572, 4, 572]);   // Arabic from the right edge; label left, value right
    expect(wide.texts).toEqual([560, 16, 560]);
    expect([plain.firstDash, wide.firstDash]).toEqual([4, 16]);
  });
});

// 80 mm: receipt bytes, receipt picture, kitchen ticket bytes; then the same for 58 mm.
const RELEASED = ['cb7493f0470aed92', '36ca1bc345f2f75e', 'fe70e52e01141f43', '5c9a75c8ea9597a4', '537ed237f93bc0da', '607fcd9ef4751874'];

describe('customer receipts: as released, and as a picture (pilot)', () => {
  // A stand-in canvas: text is half its size wide per character; every fillText is one ink row of that width.
  const ops: { t: string; x: number; y: number; font: string }[] = [];
  const canvas = () => {
    const c: any = { width: 0, height: 0 };
    const ctx: any = {
      font: '',
      measureText: (t: string) => ({ width: t.length * Number(/(\d+)px/.exec(ctx.font)![1]) / 2 }),
      fillRect: () => {}, drawImage: () => {},
      fillText: (t: string, x: number, y: number) => ops.push({ t, x, y, font: ctx.font }),
      getImageData: () => {
        const data = new Uint8ClampedArray(c.width * c.height * 4).fill(255);
        for (const o of ops) data.fill(0, Math.floor(o.y) * c.width * 4, (Math.floor(o.y) * c.width + 100) * 4);
        return { data };
      },
    };
    c.getContext = () => ctx;
    return c;
  };
  const receipt: ReceiptLine[] = [
    'logo', { text: 'GOLDEN HARVEST GRILL HOUSE', style: 'large', align: 'center' }, { text: '12 Sample Road', align: 'center' }, 'rule',
    { text: 'Bill #', value: '0042' }, 'rule',
    { text: '2 x Chicken Mandi', value: 'RM 36.00' }, { text: '1 x Mojito موهيتو', value: 'RM 9.00' }, { text: '     + فراولة' }, 'rule',
    { text: 'DISCOUNT', value: 'RM 0.00' }, { text: 'TOTAL', value: 'RM 45.00', style: 'large' }, 'rule',
    { text: 'Powered by SmartPos', style: 'small', align: 'center' },
  ];
  const kitchen = () => PrintService.formatKitchenTicket({ tableNumber: 5 }, [{ quantity: 2, productName: 'Shawarma شاورما', notes: 'no pickles' }], 'kitchen').filter(l => l === 'rule' || !/\d\d:|:\d\d/.test(l.text));
  const sha = (b: Uint8Array | string) => createHash('sha256').update(b).digest('hex').slice(0, 16);
  const run = <T,>(f: () => T): T => {
    ops.length = 0;
    vi.stubGlobal('document', { createElement: canvas });
    try { return f(); } finally { vi.unstubAllGlobals(); }
  };
  const draw = (picture: boolean, w: 58 | 80 = 80, lines = receipt) => run(() => (PrintService as any).draw(lines, w, null, true, picture));
  afterEach(() => setPictureReceipts(false));

  it('pilot off: the bytes and the picture are the ones of the last release (hashes made with that code)', () => {
    const got = ([80, 58] as const).flatMap(w => [
      sha(run(() => PrintService.render(receipt, w, { margin: true }))),
      (draw(false, w), sha(JSON.stringify(ops))),
      sha(run(() => PrintService.render(kitchen(), w))),
    ]);
    expect(got).toEqual(RELEASED);
  });

  it('pilot on: customer receipts change; a kitchen ticket without the large lines keeps its bytes', () => {
    const lines = kitchen();
    setPictureReceipts(true);
    expect(sha(run(() => PrintService.render(lines, 80)))).toBe(RELEASED[2]);
    expect(sha(run(() => PrintService.render(receipt, 80, { margin: true })))).not.toBe(RELEASED[0]);
  });

  const sizes = () => ops.map(o => Number(/(\d+)px/.exec(o.font)![1]));
  const NAMES = ['GOLDEN HARVEST GRILL HOUSE', 'AMMAN', 'MOMMAWWMOMMAWWMOMMAWWMOMMAWWMOMMAWWMOMMAWW', 'THE EXTREMELY LONG RESTAURANT NAME OF SOMEWHERE FAMILY DINING', 'مطعم الحصاد الذهبي'];

  it.each([80, 58] as const)('pilot on, %i mm: the paper is the picture, with clear size steps and even gaps', w => {
    setPictureReceipts(true);
    const { pixels, width, height } = draw(true, w);
    const at = (t: string) => ops.findIndex(o => o.t.startsWith(t)), px = sizes(), y = (t: string) => ops[at(t)].y - px[at(t)] * 0.358;   // middle of the capitals
    expect(['12 Sample', 'Bill #', 'TOTAL', 'RM 45.00', 'Powered'].map(t => px[at(t)])).toEqual(w === 80 ? [21, 24, 28, 28, 18] : [18, 20, 23, 23, 16]);
    expect(px[at('GOLDEN')]).toBeGreaterThanOrEqual(w === 80 ? 32 : 27);
    const row = w === 80 ? 34 : 28, rule = w === 80 ? 24 : 20;
    expect(y('2 x Chicken') - y('Bill #')).toBeCloseTo(row + rule, 0);        // a dashed line between two rows
    expect(y('     +') - y('1 x Mojito')).toBeLessThan(row);                  // a choice is closer to its item than two rows are
    expect(ops[at('     +')].x).toBe(ops[at('1 x Mojito')].x);
    expect(y('TOTAL') - y('DISCOUNT')).toBeGreaterThan(row + 8);
    expect(run(() => PrintService.render(receipt, w, { margin: true }))).toEqual(receiptToEscPos(pixels, width, height));
  });

  it.each([80, 58] as const)('pilot on, %i mm: a name of any length is whole, on the paper, larger than TOTAL, in lines of similar length', w => {
    for (const text of NAMES) {
      draw(true, w, [{ text, style: 'large', align: 'center' }]);
      expect(ops.map(o => o.t).join('').replace(/ /g, '')).toBe(text.replace(/ /g, ''));
      ops.forEach((o, i) => {
        expect(o.t.length * sizes()[i] / 2).toBeLessThanOrEqual((w === 80 ? 576 : 384) - 32);
        expect(sizes()[i]).toBeGreaterThanOrEqual(w === 80 ? 32 : 27);
      });
    }
    draw(true, 58, [{ text: NAMES[0], style: 'large' }]);
    expect(ops.map(o => o.t)).toEqual(['GOLDEN HARVEST GRILL HOUSE']);
    draw(true, 58, [{ text: NAMES[0] + 'S', style: 'large' }]);
    expect(ops.map(o => o.t)).toEqual(['GOLDEN HARVEST', 'GRILL HOUSES']);   // not one word alone below
  });

  it('pilot on: when the picture cannot be made, the receipt still prints as text, without the logo', () => {
    setPictureReceipts(true);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const lines = receipt.filter(l => typeof l !== 'object' || !/[^\x20-\x7E]/.test(l.text));
    vi.stubGlobal('document', { createElement: () => { throw new Error('no canvas'); } });
    try {
      const job = PrintService.render(lines, 80, { margin: true });
      expect(job).toEqual(buildEscPos(lines.filter(l => l !== 'logo'), 80, () => { throw new Error('drawn'); }, true));
      expect(new TextDecoder().decode(job)).toContain('TOTAL');
    } finally { vi.unstubAllGlobals(); vi.restoreAllMocks(); }
  });

  const station = (customerName: string, pilot = true) => {
    setPictureReceipts(pilot);
    const order = { orderType: 'takeaway', billNumber: '0022', customerName }, item = { quantity: 1, productName: 'Vimto' };
    return [PrintService.formatKitchenTicket(order, [item], 'juice'), PrintService.formatCancelTicket(order, item, 'Staff')];
  };

  it('pilot off: station tickets keep the printer-text number and the bold name', () => {
    for (const t of station('Sami', false)) {
      const i = t.findIndex(l => l !== 'rule' && l.text === 'TAKEAWAY #0022');
      expect(t.slice(i, i + 2)).toEqual([{ text: 'TAKEAWAY #0022', style: 'large', align: 'center' }, { text: 'Sami', style: 'bold', align: 'center' }]);
    }
  });

  it.each([80, 58] as const)('pilot on, %i mm: station tickets draw the number and the name in bold, number > name > item', w => {
    const job = run(() => PrintService.render(station('Sami سامي')[0], w));
    expect(ops.map(o => o.t)).toEqual(['TAKEAWAY #0022', 'Sami سامي']);   // one line each; the rest is printer text
    expect(ops.every(o => o.font.startsWith('bold '))).toBe(true);
    expect(sizes()).toEqual(w === 80 ? [76, 48] : [50, 32]);
    expect(sizes()[1]).toBeGreaterThan(w === 80 ? 36 : 30);   // an item, when drawn
    expect(count(job, GS_V_0)).toBe(1);
    expect(new TextDecoder().decode(job)).toContain('1 x Vimto');
  });

  it.each([80, 58] as const)('pilot on, %i mm: on a cancel ticket CANCELLED is the largest line, above the number', w => {
    run(() => PrintService.render(station('Sami سامي')[1], w));
    expect(ops.map(o => o.t)).toEqual(['CANCELLED', 'TAKEAWAY #0022', 'Sami سامي']);   // one line each
    expect(sizes()).toEqual(w === 80 ? [76, 60, 48] : [50, 40, 32]);
    expect(station('Sami', false)[1][0]).toEqual({ text: '*** CANCELLED ***', style: 'large', align: 'center' });
  });

  it.each([80, 58] as const)('pilot on, %i mm: a long name shrinks, then wraps, and is never cut off', w => {
    const names: [string, number][] = [['Sample Customer Name 1234', 1], ['Sample Customer With A Long Family Name X', 2], ['W'.repeat(40), 2]];
    for (const [name, rows] of names) {
      run(() => PrintService.render(station(name)[0], w));
      const got = ops.slice(1);
      expect(got).toHaveLength(rows);
      expect(got.map(o => o.t).join('').replace(/ /g, '')).toBe(name.replace(/ /g, ''));
      got.forEach((o, i) => {
        expect(o.t.length * sizes()[i + 1] / 2).toBeLessThanOrEqual((w === 80 ? 576 : 384) - 8);
        expect(sizes()[i + 1]).toBeGreaterThanOrEqual(w === 80 ? 29 : 19);
      });
    }
  });

  it('pilot on: when drawing fails, a plain ticket prints as on other branches', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubGlobal('document', { createElement: () => { throw new Error('no canvas'); } });
    try {
      const [t] = station('Sami'), [off] = station('Sami', false);
      expect(PrintService.render(t)).toEqual(PrintService.render(off));
      expect(() => PrintService.render(station('سامي')[0])).toThrow('no canvas');   // Arabic needs drawing, as before
    } finally { vi.unstubAllGlobals(); vi.restoreAllMocks(); }
  });

  it.each([80, 58] as const)('pilot on, %i mm: a value never prints over its label or off the paper', w => {
    const max = (w === 80 ? 576 : 384) - 32, px = w === 80 ? 24 : 20;
    const rows: [string, string][] = [['PAYMENT', 'CASH 20.00 + CARD 25.00'], ['PAYMENT', 'CASH 120.00 + CARD 100.00 + QR 25.00'], ['Cashier', 'Muhammad Abdul Rahman'], ['دفع', 'CASH 120.00 + CARD 100.00 + QR 25.00']];
    for (const [text, value] of rows) {
      const { height } = draw(true, w, ['rule', { text, value }]);
      const ys = [...new Set(ops.map(o => o.y))], byY = ys.map(y => ops.filter(o => o.y === y));
      for (const row of byY) expect(row.reduce((n, o) => n + o.t.length * px / 2, (row.length - 1) * 12)).toBeLessThanOrEqual(max);
      expect(ops.map(o => o.t).join(' ')).toBe(`${text} ${value}`);
      expect(height).toBe(16 + px + byY.length * Math.round(px * 1.42));
      if ((text.length + value.length) * px / 2 + 12 <= max) expect(byY.length).toBe(1);
      else expect(ops[1].x).toBe(text === 'دفع' ? 16 : max + 16);   // below, at the value's own edge
    }
  });

  it('a receipt job holds every pixel, in fewer bytes, and nothing but images, feeds and the cut', () => {
    const width = 576, height = 700, px = new Uint8Array(width * height);
    for (const [x, y] of [[0, 0], [575, 3], [40, 5], [9, 300], [200, 560], [3, 699]]) px[y * width + x] = 1;
    const job = receiptToEscPos(px, width, height), back = new Uint8Array(width * height);
    let i = 2, y = 0;
    while (job[i] === 0x1d && job[i + 1] === 0x76) {
      const wb = job[i + 4], rows = job[i + 6];
      for (let r = 0; r < rows; r++, y++) for (let x = 0; x < wb * 8; x++) if (job[i + 8 + r * wb + (x >> 3)] & (0x80 >> (x & 7))) back[y * width + x] = 1;
      i += 8 + wb * rows;
    }
    expect(y).toBe(height);
    expect(back).toEqual(px);
    expect(Array.from(job.slice(0, 2))).toEqual([0x1b, 0x40]);
    expect(Array.from(job.slice(i))).toEqual([0x0a, 0x0a, 0x0a, 0x1d, 0x56, 0x42, 0x00]);
    expect(job.length).toBeLessThan(rasterToEscPos(px, width, height).length / 10);
  });

  it('a font that cannot load never stops a receipt: it is drawn in sans-serif, and the next one tries again', async () => {
    const load = vi.fn(() => Promise.reject(new Error('offline')));
    vi.stubGlobal('FontFace', class { load = load; });
    await loadReceiptFont();
    vi.stubGlobal('FontFace', class { load = load; });
    setPictureReceipts(true);
    await loadReceiptFont();
    expect(load).toHaveBeenCalledTimes(4);
    expect(run(() => PrintService.render(receipt, 80, { margin: true })).length).toBeGreaterThan(100);
    expect(ops[0].font).toMatch(/px sans-serif$/);
  });
});
