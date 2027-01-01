/**
 * PrintService
 * 
 * Handles ESC/POS command generation and direct network printing for LAN printers.
 * This service bypasses the browser print dialog to enable "Silent Printing"
 * on Android and Desktop devices.
 */

import { registerPlugin } from '@capacitor/core';
import { isNativeApp } from '../../lib/platform';
import { shownChoices } from '../models/modifierLines';
import { cleanPrintText } from '../../lib/billFormat';

/** Native socket printing in the Android app (LanPrinterPlugin.java). */
export interface FoundPrinter { ip: string; port: number }
export interface UsbPrinter { address: string; name: string }   // address: "usb:vvvv:pppp"

const LanPrinter = registerPlugin<{
  print(o: { host: string; port: number; data: string }): Promise<void>;
  discover(): Promise<{ printers: FoundPrinter[]; networks: string[] }>;
  listUsb(): Promise<{ printers: UsbPrinter[] }>;
  startStation(): Promise<void>;
  stopStation(): Promise<void>;
}>('LanPrinter');

/** Android app 1.4+: keep the print station running in the background (PrintStationService.java).
 *  An older app has no such method: the station then only works while the app is on screen. */
export const keepStationRunning = (on: boolean) =>
  (on ? LanPrinter.startStation() : LanPrinter.stopStation()).catch(() => {});

/** Android app only: printers answering on port 9100 on the tablet's own network. */
export const findPrinters = () => LanPrinter.discover();

const USB_KEY = 'alnawras_usb_printers';
/** USB printers this device has had plugged in. Kept when unplugged: printing then says so instead of skipping it. */
export function seenUsbPrinters(): string[] {
  try {
    const seen = JSON.parse(localStorage.getItem(USB_KEY) || '[]');
    return Array.isArray(seen) ? seen : [];
  } catch { return []; }
}

/** Android app 1.5+: printers plugged into this device's USB port (an older app rejects with UNIMPLEMENTED). */
export async function findUsbPrinters(): Promise<UsbPrinter[]> {
  const { printers } = await LanPrinter.listUsb();
  try { localStorage.setItem(USB_KEY, JSON.stringify([...new Set([...seenUsbPrinters(), ...printers.map(p => p.address)])])); } catch { /* storage blocked */ }
  return printers;
}

function toBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s);
}

/** Strips control characters from printed data (a crafted name can't cut paper or open the drawer). */
export { cleanPrintText };

export interface PrintJob {
  printerIp: string;
  printerPort: number;
  bytes: Uint8Array; // raw ESC/POS (raster image data has bytes >= 0x80)
}

/**
 * One printed line. Lines with Arabic are drawn as an image (see PrintService.render) because
 * printers can't print Arabic sent as text. `value` is drawn at the opposite edge
 * (prices, totals); 'rule' is a horizontal separator.
 */
export type PrintLine = 'rule' | {
  text: string;
  value?: string;
  /** bold; medium = bold ~25% larger (station ticket notes); large = bold, 1.5x; small = not bold, smaller (printer font B). */
  style?: 'bold' | 'medium' | 'large' | 'small';
  align?: 'left' | 'center' | 'right';
  /** Always drawn (never printer text), bold, as large as fits on one line up to this size in dots at 80 mm (58 mm: 2/3 of it). */
  maxPx?: number;
};

/** The restaurant logo, greyscale and safe to read back (never a tainted canvas). */
let printLogo: HTMLCanvasElement | null = null;
let printLogoUrl = '';

/** A logo made ready for thermal paper (black and white, at most 260 px); null when it can't be read. */
export function loadPrintLogo(url: string): Promise<HTMLCanvasElement | null> {
  if (!url || typeof Image === 'undefined') return Promise.resolve(null);
  return new Promise(done => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onerror = () => done(null);
    img.onload = () => {
      if (!img.naturalWidth) return done(null);
      const box = 260;   // ~45% of 80 mm paper (576 dots)
      const s = Math.min(1, box / img.naturalWidth, box / img.naturalHeight);
      const c = document.createElement('canvas');
      c.width = Math.round(img.naturalWidth * s);
      c.height = Math.round(img.naturalHeight * s);
      const ctx = c.getContext('2d');
      if (!ctx) return done(null);
      ctx.fillStyle = '#fff';   // transparent areas print white
      ctx.fillRect(0, 0, c.width, c.height);
      ctx.drawImage(img, 0, 0, c.width, c.height);
      try {
        // Throws on an image served without CORS; a tainted logo would make every receipt fail.
        const px = ctx.getImageData(0, 0, c.width, c.height);
        // Black and white for thermal paper: any ink (dark red text AND light gold stars) prints
        // black, only the (near-)white background stays white. A plain grey threshold dropped gold.
        for (let i = 0; i < px.data.length; i += 4) {
          const l = (px.data[i] * 299 + px.data[i + 1] * 587 + px.data[i + 2] * 114) / 1000;
          px.data[i] = px.data[i + 1] = px.data[i + 2] = l < 225 ? 0 : 255;
        }
        ctx.putImageData(px, 0, 0);
        done(c);
      } catch { done(null); /* no logo */ }
    };
    img.src = url;
  });
}

let printLogoLoad: Promise<void> = Promise.resolve();

/** Loads the logo for 'logo' lines ahead of printing (render is synchronous). Empty url clears it.
 *  The same url again keeps the loaded (or loading) logo: nothing can drop it from real receipts. */
export function preloadPrintLogo(url: string | null | undefined): Promise<void> {
  const want = url || '';
  if (want === printLogoUrl) return printLogoLoad;
  printLogoUrl = want;
  printLogo = null;
  printLogoLoad = loadPrintLogo(want).then(c => { if (want === printLogoUrl) printLogo = c; });
  return printLogoLoad;
}

/** Pilot branches: customer receipts (`margin`) print as the picture draw() makes, not as printer text, and station
 *  tickets draw the table / takeaway number and the customer name large and bold (ticketHead). */
let pictureReceipts = false;
let receiptFont = 'sans-serif';   // until (and unless) Arimo has loaded
let receiptFontLoad: Promise<void> | null = null;

/** Loads Arimo (Arial's letter widths; Android has no Arial). Never waited for when printing: a receipt is drawn in
 *  the device's sans-serif until it is there. After a failed load the next receipt tries again. */
export function loadReceiptFont(): Promise<void> {
  if (typeof FontFace === 'undefined') return Promise.resolve();
  return receiptFontLoad ??= Promise.all([
    new FontFace('Arimo', `url(${new URL('../../assets/fonts/arimo-latin-400-normal.woff2', import.meta.url).href})`, { weight: '400' }).load(),
    new FontFace('Arimo', `url(${new URL('../../assets/fonts/arimo-latin-700-normal.woff2', import.meta.url).href})`, { weight: '700' }).load(),
  ]).then(faces => {
    for (const f of faces) document.fonts.add(f);
    receiptFont = 'Arimo, sans-serif';
  }).catch(() => { receiptFontLoad = null; });
}

/** BranchContext: whether this branch is a pilot one. */
export function setPictureReceipts(on: boolean) {
  pictureReceipts = on;
  if (on) void loadReceiptFont();
}

/** Receipt line: also 'logo', the restaurant logo (see preloadPrintLogo), skipped when none is loaded. */
export type ReceiptLine = PrintLine | 'logo';

const RTL_CHARS = /[֐-ࣿיִ-﷿ﹰ-﻿]/;

/**
 * Packs 1-bit pixels (row-major, one array entry per pixel, non-zero = black) into a
 * full ESC/POS job: ESC @, GS v 0 raster bands of at most 255 rows (many printers
 * reject taller ones), three line feeds, then GS V 66 0 (feed to cutter and cut).
 */
export function rasterToEscPos(pixels: Uint8Array, width: number, height: number): Uint8Array {
  return concat([INIT, rasterBands(pixels, width, height), FEED_CUT]);
}

const INIT = [0x1b, 0x40];
const FEED_CUT = [0x0a, 0x0a, 0x0a, 0x1d, 0x56, 0x42, 0x00];
const concat = (parts: ArrayLike<number>[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};

/** A whole receipt image as a job. Gaps of 8 or more blank rows are sent one byte wide, the rest only as wide as
 *  its ink: about half of the full image's bytes, so a slow printer keeps up. */
export function receiptToEscPos(pixels: Uint8Array, width: number, height: number): Uint8Array {
  const ink = (y: number) => pixels.subarray(y * width, (y + 1) * width).lastIndexOf(1) + 1;
  const parts: ArrayLike<number>[] = [INIT];
  for (let y0 = 0; y0 < height;) {
    let y1 = y0, w = 1, blank = 0;
    while (y1 < height && !ink(y1)) y1++;
    if (y1 - y0 < 8) {   // not a gap: the ink up to the next one
      for (; y1 < height && blank < 8; y1++) { const i = ink(y1); w = Math.max(w, i); blank = i ? 0 : blank + 1; }
      if (blank === 8) y1 -= 8;
    }
    parts.push(rasterBands(pixels.subarray(y0 * width), Math.ceil(w / 8) * 8, y1 - y0, width));
    y0 = y1;
  }
  return concat([...parts, FEED_CUT]);
}

/** GS v 0 raster bands (at most 255 rows each) for 1-bit pixels, without init or cut. `stride`: pixels per row in `pixels`, when more than `width`. */
export function rasterBands(pixels: Uint8Array, width: number, height: number, stride = width): Uint8Array {
  const wb = Math.ceil(width / 8);
  const bands = Math.ceil(height / 255);
  const out = new Uint8Array(bands * 8 + wb * height);
  let o = 0;
  for (let y0 = 0; y0 < height; y0 += 255) {
    const rows = Math.min(255, height - y0);
    out.set([0x1d, 0x76, 0x30, 0x00, wb & 0xff, wb >> 8, rows, 0], o); o += 8;
    for (let y = y0; y < y0 + rows; y++) {
      for (let x = 0; x < width; x++) {
        if (pixels[y * stride + x]) out[o + (x >> 3)] |= 0x80 >> (x & 7);
      }
      o += wb;
    }
  }
  return out;
}

/** 'hybrid': plain-ASCII lines as printer text, Arabic lines and the logo as small image bands.
 *  'image': the whole ticket as one image (the old way); switch back here if a printer misbehaves. */
export const PRINT_MODE: 'hybrid' | 'image' = 'hybrid';

/** Printer-font text only for plain ASCII (code pages differ between printers); the rest is drawn. */
const isPrinterText = (s: string) => /^[\x20-\x7E]*$/.test(s);
// Dates from toLocaleString can carry (narrow) no-break spaces.
const asciiSpaces = (s: string) => s.replace(/[  ]/g, ' ');

/** Greedy word wrap to `cols` characters, keeping leading spaces (indents); a row is longer only when one word is. */
function wrapCols(text: string, cols: number): string[] {
  const out: string[] = [];
  let cur = '';
  for (const tok of text.split(/(?<= )/)) {
    if (cur.trim() && (cur + tok).trimEnd().length > cols) { out.push(cur.trimEnd()); cur = tok; }
    else cur += tok;
  }
  out.push(cur.trimEnd());
  return out;
}

/**
 * The ESC/POS job for a ticket in hybrid mode: plain-ASCII lines as printer text (font A:
 * 48 columns on 80 mm, 32 on 58 mm, half that in double width; one column is left free so
 * printers that wrap a full line don't add a blank one), every run of other lines (Arabic,
 * the logo, a line that would not fit as text) as one image band drawn by `draw` (the
 * canvas renderer; injected for tests). Small lines use font B (9 dots wide: 64 / 42 columns).
 * `margin` (customer receipts): one blank column at each edge. Left-aligned rows start after a
 * font-A space and right-aligned ones end with one; the free last column is the right margin.
 * Spaces, not GS L / GS W: those depend on each printer's motion units and can clip image bands.
 */
export function buildEscPos(
  lines: ReceiptLine[], paperWidth: 58 | 80,
  draw: (run: ReceiptLine[]) => { pixels: Uint8Array; width: number; height: number },
  margin = false,
): Uint8Array {
  const cols = paperWidth === 58 ? 32 : 48;
  const colsB = paperWidth === 58 ? 42 : 64;
  const m = margin ? 1 : 0;
  // Double width fits as before: indent + 2 x (cols/2 - 1) is still within cols - 1.
  const widthFor = (style?: string) => style === 'large' ? cols / 2 - 1 : style === 'small' ? colsB - 1 - 2 * m : cols - 1 - m;
  // Pin font A and the USA character set: a printer left in another mode would misprint text.
  const parts: ArrayLike<number>[] = [INIT, [0x1b, 0x4d, 0x00, 0x1b, 0x52, 0x00]];
  const enc = (s: string) => Array.from(s, c => c.charCodeAt(0));
  let run: ReceiptLine[] = [];
  const flush = () => {
    if (!run.length) return;
    const { pixels, width, height } = draw(run);
    parts.push([0x1b, 0x61, 0x00], rasterBands(pixels, width, height));
    run = [];
  };
  for (const raw of lines) {
    const l = raw === 'rule' || raw === 'logo' ? raw : { ...raw, text: asciiSpaces(raw.text), value: raw.value && asciiSpaces(raw.value) };
    const w = widthFor(l !== 'rule' && l !== 'logo' ? l.style : undefined);
    // Drawn instead: not printer text, a label/value row that needs more than one line, or text
    // with a word (or indent + word) wider than the paper (text mode would split it mid-word).
    if (l === 'logo' || (l !== 'rule' && (l.maxPx || !isPrinterText(l.text) || !isPrinterText(l.value ?? '')
      || (l.value ? l.text.trimEnd().length + 1 + l.value.length > w : wrapCols(l.text, w).some(r => r.length > w))))) { run.push(raw); continue; }
    flush();
    if (l === 'rule') { parts.push([0x1b, 0x61, 0x00, 0x1d, 0x21, 0x00, 0x1b, 0x45, 0x00], enc(' '.repeat(m) + '-'.repeat(w)), [0x0a]); continue; }
    // large = double width + height, medium = double height, both bold like the drawn ticket.
    const size = l.style === 'large' ? 0x11 : l.style === 'medium' ? 0x01 : 0x00;
    const align = l.align === 'center' ? 1 : l.align === 'right' ? 2 : 0;
    const value = l.value ?? '';
    const text = l.text.trimEnd();
    // A label/value row is one padded line, value at the opposite edge (on the left for right-aligned text).
    const pad = () => ' '.repeat(w - text.length - value.length);
    const rows = value ? [align === 2 ? value + pad() + text : text + pad() + value] : wrapCols(l.text, w);
    const small = l.style === 'small';
    parts.push([0x1b, 0x61, align, 0x1d, 0x21, size, 0x1b, 0x45, l.style && !small ? 1 : 0], small ? [0x1b, 0x4d, 0x01] : []);
    // The margin space is always one font-A, normal-size column (12 dots), whatever the row's size or font.
    const space = !m || align === 1 ? [] : size || small ? [0x1d, 0x21, 0x00, 0x1b, 0x4d, 0x00, 0x20, 0x1d, 0x21, size, 0x1b, 0x4d, small ? 1 : 0] : [0x20];
    for (const r of rows) parts.push(align === 0 ? space : [], enc(r), align === 2 ? space : [], [0x0a]);
    if (small) parts.push([0x1b, 0x4d, 0x00]);
  }
  flush();
  parts.push([0x1b, 0x61, 0x00, 0x1d, 0x21, 0x00, 0x1b, 0x45, 0x00], FEED_CUT);
  return concat(parts);
}

/** How long a printer needs to print `bytes` after the socket closes (the app's write only fills
 *  the network buffer): ~11 KB/s (a cheap printer's 115200-baud internal link), between 0.3 s and 8 s. The next job
 *  to that printer waits this long. `cap`: more than 8 s for a long receipt picture (pilot). */
export const drainMs = (bytes: number, cap = 8000) => Math.min(cap, Math.max(300, (bytes / 11000) * 1000));

/** Greedy word wrap; keeps leading spaces (indents). shortcut: a single word wider than the paper is clipped, fine for menu names. */
/** Right-to-left only when the FIRST letter is Arabic/Hebrew (the usual rule for mixed text):
 *  "2 x Grilled Fish سمك مشوي" reads left to right; an Arabic-only line right to left. */
export function startsRtl(text: string): boolean {
  const first = /[A-Za-z\u00C0-\u024F\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/.exec(text);
  return !!first && RTL_CHARS.test(first[0]);
}

function wrap(ctx: CanvasRenderingContext2D, text: string, max: number): string[] {
  const out: string[] = [];
  let cur = '';
  for (const tok of text.split(/(?<= )/)) {
    if (cur.trim() && ctx.measureText((cur + tok).trimEnd()).width > max) { out.push(cur.trimEnd()); cur = tok; }
    else cur += tok;
  }
  out.push(cur.trimEnd());
  return out;
}

/** A space into every word wider than `max`, so wrap() never leaves a word that runs off the paper. */
function splitLongWords(ctx: CanvasRenderingContext2D, text: string, max: number): string {
  return text.split(' ').map(word => {
    let out = '', part = '';
    for (const c of word) {
      if (part && ctx.measureText(part + c).width > max) { out += part + ' '; part = c; } else part += c;
    }
    return out + part;
  }).join(' ');
}

// A printer that accepts the connection but never takes the ticket must not freeze the print station.
const PRINT_TIMEOUT_MS = 10_000;
// Receipt pictures (pilot), by their bytes: only these get the longer times below, kitchen tickets never do.
const pictureJobs = new WeakSet<Uint8Array>();
const jobDrainMs = (b: Uint8Array) => drainMs(b.length, pictureJobs.has(b) ? 20_000 : undefined);
// A picture: connecting (up to 4 s) + 1.5 x its printing time, so a slow printer is not reported as failed and then
// prints anyway. Up to 44 KB that is still 10 s.
const sendLimitMs = (b: Uint8Array) => pictureJobs.has(b) ? Math.max(PRINT_TIMEOUT_MS, 4000 + 1.5 * jobDrainMs(b)) : PRINT_TIMEOUT_MS;
// Printers (ip:port) with a timed-out send still running. A slow printer still prints that ticket
// later, so a retry or fallback sent to it meanwhile would come out twice.
const busyPrinters = new Set<string>();
// Last queued send per printer (ip:port): sends to one printer run one at a time (receipt and
// kitchen ticket share the cashier printer, which takes a single connection).
const printerQueue = new Map<string, Promise<void>>();
const BUSY = { success: false, error: 'Printer is still busy with the last ticket' };

export class PrintService {
  /** Sends a print job after earlier sends to the same printer settle; each send settles within
   *  sendLimitMs of starting (a late native result is ignored). While an earlier timed-out
   *  send to that printer is still unfinished, fails at once without sending. */
  static sendToPrinter(job: PrintJob): Promise<{ success: boolean; error?: string }> {
    const key = `${job.printerIp}:${job.printerPort || 9100}`;
    if (busyPrinters.has(key)) return Promise.resolve(BUSY);
    const run = (printerQueue.get(key) ?? Promise.resolve())
      .then(() => (busyPrinters.has(key) ? BUSY : PrintService.sendNow(job, key)));
    // After a successful send the printer is still printing what it buffered: the next job to it
    // waits (a plain timer, so it can't hang). Two streams at once print image bytes as garbage.
    const tail = run.then(r => r.success ? new Promise<void>(ok => setTimeout(ok, jobDrainMs(job.bytes))) : undefined, () => {});
    printerQueue.set(key, tail);
    void tail.then(() => { if (printerQueue.get(key) === tail) printerQueue.delete(key); });
    return run;
  }

  private static sendNow(job: PrintJob, key: string): Promise<{ success: boolean; error?: string }> {
    let settled = false;
    const attempt = PrintService.attemptPrint(job).finally(() => { settled = true; busyPrinters.delete(key); });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<{ success: boolean; error?: string }>(resolve => {
      timer = setTimeout(() => {
        if (!settled) busyPrinters.add(key);
        resolve({ success: false, error: 'Printer did not answer in time' });
      }, sendLimitMs(job.bytes));
    });
    return Promise.race([attempt, timeout]).finally(() => clearTimeout(timer));
  }

  /**
   * Sends a print job to a LAN printer via a local relay or direct fetch if allowed.
   * Note: Most browsers block direct TCP/UDP. For a "Best" setup, we use a
   * lightweight local relay or the Android WebView Bridge.
   */
  private static async attemptPrint(job: PrintJob): Promise<{ success: boolean; error?: string }> {
    console.log(`[PrintService] Sending job to ${job.printerIp}:${job.printerPort}`);
    
    // 1. The Android app sends the ticket straight to the printer's IP (port 9100).
    if (isNativeApp()) {
      try {
        await LanPrinter.print({ host: job.printerIp, port: job.printerPort || 9100, data: toBase64(job.bytes) });
        return { success: true };
      } catch (err: any) {
        // An app installed before this feature has no LanPrinter: fall through to the relay.
        if (err?.code !== 'UNIMPLEMENTED' && !/not implemented/i.test(String(err?.message))) {
          return { success: false, error: err?.message || 'Printer not reachable' };
        }
      }
    }

    try {

      // 2. Fallback: Use the AlnawrasPOS Print Proxy running on the Cashier device
      // We use the local network IP of your Cashier device here.
      const cashierIp = 'localhost'; // Change this to the Cashier's IP for tablet access
      const relayUrl = `http://${cashierIp}:3001/print`; 
      
      // Convert the bytes to a hex string the print proxy can turn back into bytes.
      const hex = Array.from(job.bytes, b => b.toString(16).padStart(2, '0')).join('');
      const payload = {
        ip: job.printerIp,
        port: job.printerPort,
        data: hex
      };

      const response = await fetch(relayUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      if (response.ok) return { success: true };
      throw new Error('Relay unreachable');
    } catch (err) {
      console.warn('[PrintService] Direct LAN print failed, falling back to browser print', err);
      return { success: false, error: 'Hardware bridge not found' };
    }
  }

  /** The ESC/POS job for a ticket (see PRINT_MODE). Browser/WebView only (needs a DOM). */
  /** `margin`: customer receipts keep a blank edge on both sides (see buildEscPos). */
  static render(lines: ReceiptLine[], paperWidth: 58 | 80 = 80, { margin = false } = {}): Uint8Array {
    if (margin && pictureReceipts) {
      try {
        const { pixels, width, height } = PrintService.draw(lines, paperWidth, undefined, true, true);
        const job = receiptToEscPos(pixels, width, height);
        pictureJobs.add(job);
        return job;
      } catch (err) {
        console.warn('[PrintService] Receipt picture failed, printing it as text', err);
        lines = lines.filter(l => l !== 'logo');   // the logo needs drawing too
      }
    }
    if (PRINT_MODE === 'image') {
      const { pixels, width, height } = PrintService.draw(lines, paperWidth, undefined, margin);
      return rasterToEscPos(pixels, width, height);
    }
    // No logo loaded: skip the line rather than print an empty band.
    const job = (ls: ReceiptLine[]) => buildEscPos(printLogo ? ls : ls.filter(l => l !== 'logo'), paperWidth, run => PrintService.draw(run, paperWidth, undefined, margin), margin);
    try {
      return job(lines);
    } catch (err) {
      if (!lines.some(l => typeof l === 'object' && l.maxPx)) throw err;
      console.warn('[PrintService] Large ticket lines failed, printing them as text', err);
      return job(lines.map(l => typeof l === 'object' ? { ...l, maxPx: undefined } : l));
    }
  }

  /** The ticket for the screen or the browser print page: draw()'s 1-bit pixels as a PNG data URL.
   *  `logo`: a logo from loadPrintLogo instead of the printing one (Business Settings' unsaved logo); `margin` as render.
   *  `picture`: Business Settings passes the branch's switch itself, so its picture follows it at once. */
  static preview(lines: ReceiptLine[], paperWidth: 58 | 80 = 80, { logo, margin = false, picture = margin && pictureReceipts }: { logo?: HTMLCanvasElement | null; margin?: boolean; picture?: boolean } = {}): string {
    const { pixels, width, height } = PrintService.draw(lines, paperWidth, logo, margin, picture);
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas is not available for printing');
    const img = ctx.createImageData(width, height);
    for (let i = 0; i < pixels.length; i++) {
      const v = pixels[i] ? 0 : 255;
      img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = v;
      img.data[i * 4 + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
    return canvas.toDataURL('image/png');
  }

  /**
   * Draws lines on a canvas at the paper width (80 mm = 576 dots, 58 mm = 384) as 1-bit
   * pixels. The browser shapes Arabic and lays out right-to-left text, which the
   * printer's own text mode can't.
   * `picture` (pilot receipts): Arimo, clear size steps (name > TOTAL > rows > address > "Powered by"), the same gap
   * above and below every dashed line, air under the name and above TOTAL, choices close under their item, and a value
   * that does not fit beside its label goes below it.
   */
  private static draw(lines: ReceiptLine[], paperWidth: 58 | 80 = 80, logo: HTMLCanvasElement | null = printLogo, margin = false, picture = false): { pixels: Uint8Array; width: number; height: number } {
    const width = paperWidth === 58 ? 384 : 576;
    // 58 mm stays at 20 px, not 16: smaller Arabic is hard to read on thermal paper.
    const [smallPx, normalPx, mediumPx, largePx] = picture ? (paperWidth === 58 ? [16, 20, 23, 23] : [18, 24, 28, 28]) : paperWidth === 58 ? [16, 20, 25, 30] : [18, 24, 30, 36];
    // picture only: address lines; the name on one line down to nameMin, else on as few balanced lines as it needs.
    const [addressPx, nameMin, nameMax] = paperWidth === 58 ? [18, 27, 34] : [21, 32, 44];
    // margin: one printer column (12 dots) more at each side, as buildEscPos's margin; top and bottom stay 4.
    const pad = picture ? 8 : 4, edge = margin ? 16 : pad, max = width - edge * 2, gap = 12, ruleH = picture ? normalPx : 14;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas is not available for printing');

    // Layout pass: wrap every line to the paper width and total the height.
    type Row = { text: string; value?: string; font: string; px: number; h: number; mid: number; indent: number; align: 'left' | 'center' | 'right'; rtl: boolean };
    const rows: (Row | 'rule' | 'logo' | number)[] = [];   // number: blank dots
    const logoS = logo ? Math.min(1, (width * 0.45) / logo.width) : 0;
    const logoH = logo ? Math.round(logo.height * logoS) + gap : 0;
    let height = pad * 2;
    if (picture) void loadReceiptFont();   // tried again here when it could not load before
    const nameLine = picture ? lines.find(l => l !== 'logo') : undefined;
    for (const l of lines) {
      if (l === 'rule') { rows.push('rule'); height += ruleH; continue; }
      if (l === 'logo') { if (logo) { rows.push('logo'); height += logoH; } continue; }
      const isName = l === nameLine && l.style === 'large';
      const big = (l.maxPx ?? 0) * width / 576;
      // Lines sized to fit: [smallest before it wraps, largest].
      const fit = big ? [Math.round(big * 0.6), big] : isName ? [nameMin, nameMax] : null;
      let px = l.style === 'large' ? largePx : l.style === 'medium' ? mediumPx : l.style === 'small' ? smallPx : normalPx;
      if (picture && !l.style && !rows.includes('rule')) px = addressPx;
      const fontAt = (n: number) => `${l.style && l.style !== 'small' ? 'bold ' : ''}${n}px ${picture || big ? receiptFont : 'sans-serif'}`;
      const widthOf = (t: string) => ctx.measureText(t).width;
      const choice = picture && /^ {2,}\S/.test(l.text);
      // A choice stays on the left under its item, also in Arabic ("1 x ..." reads left to right).
      const rtl = startsRtl(l.text) && !choice;
      // Arabic lines read right-to-left from the right edge unless explicitly centered.
      const align = l.align === 'center' ? 'center' : rtl ? 'right' : (l.align ?? 'left');
      ctx.font = fontAt(fit ? fit[0] : px);
      const valueW = l.value ? widthOf(l.value) + gap : 0;
      // picture: more rows of a long item or choice start under its name ("2 x ", "     + ").
      const lead = picture && align === 'left' ? /^(\d+ x | +\+ )/.exec(l.text)?.[0] ?? '' : '';
      const indent = lead ? widthOf(lead) : 0;
      const label = picture || big ? splitLongWords(ctx, l.text.slice(lead.length), max - indent) : l.text;
      let texts = wrap(ctx, label, Math.max(max / 3, max - valueW - indent));
      const below = picture && !!l.value && widthOf(texts[0]) > max - valueW - indent;
      if (below) texts = wrap(ctx, label, max - indent);
      if (fit) {
        let w = max;   // the narrowest width with the same number of lines: no long line over a short one
        while (w > 8 && wrap(ctx, label, w - 8).length === texts.length) w -= 8;
        texts = wrap(ctx, label, w);
        px = Math.min(Math.floor(fit[1]), Math.floor(fit[0] * max / Math.max(...texts.map(widthOf))));
      }
      const font = fontAt(px);
      ctx.font = font;
      const h = Math.round(px * (big ? 1.2 : !picture ? 1.35 : choice ? 1.25 : 1.42));
      const mid = choice ? px / 2 : h / 2;
      const space = (dots: number) => { rows.push(dots); height += dots; };
      if (picture && l.style === 'large' && !isName) space(8);
      texts.forEach((text, i) => {
        rows.push({ text: i ? text : lead + text, value: i === 0 && !below ? l.value : undefined, font, px, h, mid, indent: i ? indent : 0, align, rtl });
        height += h;
      });
      if (below) for (const text of wrap(ctx, splitLongWords(ctx, l.value!, max), max)) {
        rows.push({ text, font, px, h, mid, indent: 0, align: align === 'right' ? 'left' : 'right', rtl: startsRtl(text) });
        height += h;
      }
      if (isName) space(10);
      if (big) space(8);
    }

    // Draw pass (resizing the canvas resets the context state).
    canvas.height = height;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = '#000';
    ctx.textBaseline = picture ? 'alphabetic' : 'middle';
    // picture: capitals and digits (0.716 em high) centred on the row's middle, the same in every font.
    const textY = (r: Row) => picture ? Math.round(y + r.mid + r.px * 0.358) : y + r.mid;
    let y = pad;
    for (const r of rows) {
      if (typeof r === 'number') { y += r; continue; }
      if (r === 'logo') {
        const w = Math.round(logo!.width * logoS);
        ctx.drawImage(logo!, Math.round((width - w) / 2), y, w, logoH - gap);
        y += logoH; continue;
      }
      if (r === 'rule') { for (let x = edge; x < width - edge; x += 10) ctx.fillRect(x, y + ruleH / 2 - 1, 6, 2); y += ruleH; continue; }   // dashed
      ctx.font = r.font;
      ctx.direction = r.rtl ? 'rtl' : 'ltr';
      ctx.textAlign = r.align;
      ctx.fillText(r.text, r.align === 'center' ? width / 2 : r.align === 'right' ? width - edge : edge + r.indent, textY(r));
      if (r.value) {
        const onLeft = r.align === 'right';
        ctx.direction = startsRtl(r.value) ? 'rtl' : 'ltr';
        ctx.textAlign = onLeft ? 'left' : 'right';
        ctx.fillText(r.value, onLeft ? edge : width - edge, textY(r));
      }
      y += r.h;
    }

    // Threshold to 1-bit. Text is grey-on-white, so the red channel is enough; 160
    // (not 128) keeps anti-aliased edges, so thin strokes don't fade on thermal paper.
    const { data } = ctx.getImageData(0, 0, width, height);
    const pixels = new Uint8Array(width * height);
    for (let i = 0; i < pixels.length; i++) pixels[i] = data[i * 4] < 160 ? 1 : 0;
    return { pixels, width, height };
  }

  /** Test page for the Printers screen's Test button: `await PrintService.sendToPrinter(PrintService.testPage(printer))`. */
  static testPage(printer: { name: string; ipAddress?: string; port?: number; paperWidth?: 58 | 80 }): PrintJob {
    return {
      printerIp: printer.ipAddress ?? '',
      printerPort: printer.port || 9100,
      bytes: PrintService.render([
        { text: 'TEST PRINT', style: 'large', align: 'center' },
        { text: cleanPrintText(printer.name), align: 'center' },
        { text: new Date().toLocaleString(), align: 'center' },
        'rule',
        { text: 'اختبار الطباعة', style: 'large' },
        { text: '2x شاورما دجاج', value: '5,000' },
      ], printer.paperWidth),
    };
  }

  /**
   * Formats a kitchen ticket as print lines (draw with PrintService.render)
   */
  /** "TAKEAWAY #0003", "PICKUP #0007" or "TABLE 5". Takeaway/pickup get their number when
   *  created (a bill made offline gets it on sync); a dine-in bill only at payment. */
  static ticketLabel(order: { orderType?: string; tableNumber?: number; billNumber?: string | null }): string {
    const no = order.billNumber ? ` #${cleanPrintText(order.billNumber)}` : '';
    if (order.orderType === 'takeaway') return `TAKEAWAY${no}`;
    if (order.orderType === 'pickup') return `PICKUP${no}`;
    return `TABLE ${order.tableNumber ?? '?'}${no}`;
  }

  /** Bold customer-name line printed under the order label, when the order has one. */
  static customerLines(order: { customerName?: string | null }): PrintLine[] {
    const name = cleanPrintText(order.customerName).trim();
    return name ? [{ text: name, style: 'bold', align: 'center' }] : [];
  }

  /** The number and the customer name on a station ticket; pilot branches draw them large. */
  private static ticketHead(order: any, numberPx = 76): PrintLine[] {
    const number = { text: PrintService.ticketLabel(order), style: 'large' as const, align: 'center' as const };
    const name = PrintService.customerLines(order);
    if (!pictureReceipts) return [number, ...name];
    return [{ ...number, maxPx: numberPx }, ...name.map(l => l === 'rule' ? l : { ...l, maxPx: 48 })];
  }

  /** An item's choices under it: hidden defaults left out, follow-ups and a choice's note indented under it. */
  static choiceLines(mods: unknown): PrintLine[] {
    return shownChoices(mods).flatMap((c): PrintLine[] => [
      { text: `     + ${cleanPrintText(c.name)}`, style: 'bold' },
      ...c.followUps.map(f => ({ text: `         + ${cleanPrintText(f)}`, style: 'bold' as const })),
      ...(c.note ? [{ text: `         *** ${cleanPrintText(c.note)}`, style: 'medium' as const }] : []),
    ]);
  }

  /** Under an item packed to take away on a dine-in bill (0072); a takeaway bill says so in its header. */
  static takeawayLines(item: { takeaway?: boolean }): PrintLine[] {
    return item.takeaway ? [{ text: '     *** TAKEAWAY ***', style: 'medium' }] : [];
  }

  /** Printed at the item's station when an item is cancelled after it was sent. */
  static formatCancelTicket(order: any, item: any, by: string, reason?: string): PrintLine[] {
    const when = new Date().toLocaleString('en-GB', { day: '2-digit', month: '2-digit', year: '2-digit', hour: 'numeric', minute: '2-digit', hour12: true });
    const clean = cleanPrintText;
    const lines: PrintLine[] = [
      // Pilot: larger than the number under it, so it never reads as a new order (the stars would make it smaller).
      pictureReceipts ? { text: 'CANCELLED', style: 'large', align: 'center', maxPx: 76 } : { text: '*** CANCELLED ***', style: 'large', align: 'center' },
      ...PrintService.ticketHead(order, 60),
      { text: when, align: 'left' },
      { text: `By: ${clean(by)}`, align: 'left' },
      'rule',
      { text: `${clean(item.quantity)} x ${clean(item.product_name || item.productName || 'Item')}`, style: 'large' },
    ];
    lines.push(...PrintService.choiceLines(item.modifiers), ...PrintService.takeawayLines(item));
    if (reason) lines.push({ text: `Reason: ${clean(reason)}`, style: 'bold' });
    lines.push({ text: 'DO NOT PREPARE', style: 'large', align: 'center' }, 'rule');
    return lines;
  }

  static formatKitchenTicket(order: any, newItems: any[], stationName: string, addOn = false): PrintLine[] {
    // English date/time whatever the tablet's language (an Arabic tablet printed "٧:٤٦ م").
    const when = new Date().toLocaleString('en-GB', { day: '2-digit', month: '2-digit', year: '2-digit', hour: 'numeric', minute: '2-digit', hour12: true });
    const stationDisplayNames: Record<string, string> = { kitchen: 'KITCHEN', juice: 'DRINKS', shawarma: 'SHAWARMA' };
    const title = stationDisplayNames[stationName] || stationName.toUpperCase();
    const type = order.orderType === 'takeaway' ? 'Takeaway' : order.orderType === 'pickup' ? 'Pickup' : 'Dine in';
    // Strip control characters from untrusted values (names, notes, choices).
    const clean = cleanPrintText;
    const staff = [...new Set(newItems.map(i => clean(i.added_by_name || i.addedByName || '')).filter(Boolean))].join(', ');

    const lines: PrintLine[] = [
      { text: `${title} TICKET`, align: 'center' },
      ...PrintService.ticketHead(order),
      // More items for a table that already ordered: the kitchen adds them to that table's food.
      ...(addOn ? [{ text: '*** ADD ON ***', style: 'large' as const, align: 'center' as const }] : []),
      { text: when, align: 'left' },
      ...(staff ? [{ text: staff, align: 'left' as const }] : []),
      'rule',
      { text: type, style: 'bold', align: 'center' },
      'rule',
    ];

    newItems.forEach(item => {
      const name = clean(item.productName || item.product_name || 'Item');
      lines.push({ text: `${clean(item.quantity)} x ${name}`, style: 'large' });
      lines.push(...PrintService.choiceLines(item.modifiers || item.modifiers_json));
      if (item.notes) lines.push({ text: `     *** ${clean(item.notes)}`, style: 'medium' });
      lines.push(...PrintService.takeawayLines(item));
    });
    lines.push('rule');

    return lines;
  }
}
