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

/** Native socket printing in the Android app (LanPrinterPlugin.java). */
export interface FoundPrinter { ip: string; port: number }

const LanPrinter = registerPlugin<{
  print(o: { host: string; port: number; data: string }): Promise<void>;
  discover(): Promise<{ printers: FoundPrinter[]; networks: string[] }>;
  startStation(): Promise<void>;
  stopStation(): Promise<void>;
}>('LanPrinter');

/** Android app 1.4+: keep the print station running in the background (PrintStationService.java).
 *  An older app has no such method: the station then only works while the app is on screen. */
export const keepStationRunning = (on: boolean) =>
  (on ? LanPrinter.startStation() : LanPrinter.stopStation()).catch(() => {});

/** Android app only: printers answering on port 9100 on the tablet's own network. */
export const findPrinters = () => LanPrinter.discover();

function toBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s);
}

/** Strips control characters from printed data (a crafted name can't cut paper or open the drawer). */
export const cleanPrintText = (v: any) => String(v ?? '').replace(/[\x00-\x1F\x7F]/g, ' ').trimEnd();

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
  /** bold; medium = bold ~25% larger (station ticket notes); large = bold, 1.5x. */
  style?: 'bold' | 'medium' | 'large';
  align?: 'left' | 'center' | 'right';
};

/** The restaurant logo, greyscale and safe to read back (never a tainted canvas). */
let printLogo: HTMLCanvasElement | null = null;
let printLogoUrl = '';

/** Loads the logo for 'logo' lines ahead of printing (render is synchronous). Empty url clears it. */
export function preloadPrintLogo(url: string | null | undefined) {
  printLogoUrl = url || '';
  printLogo = null;
  if (!printLogoUrl || typeof Image === 'undefined') return;
  const want = printLogoUrl;
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.onload = () => {
    if (want !== printLogoUrl || !img.naturalWidth) return;
    const box = 260;   // ~45% of 80 mm paper (576 dots)
    const s = Math.min(1, box / img.naturalWidth, box / img.naturalHeight);
    const c = document.createElement('canvas');
    c.width = Math.round(img.naturalWidth * s);
    c.height = Math.round(img.naturalHeight * s);
    const ctx = c.getContext('2d');
    if (!ctx) return;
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
      printLogo = c;
    } catch { /* no logo */ }
  };
  img.src = want;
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

/** GS v 0 raster bands (at most 255 rows each) for 1-bit pixels, without init or cut. */
export function rasterBands(pixels: Uint8Array, width: number, height: number): Uint8Array {
  const wb = Math.ceil(width / 8);
  const bands = Math.ceil(height / 255);
  const out = new Uint8Array(bands * 8 + wb * height);
  let o = 0;
  for (let y0 = 0; y0 < height; y0 += 255) {
    const rows = Math.min(255, height - y0);
    out.set([0x1d, 0x76, 0x30, 0x00, wb & 0xff, wb >> 8, rows, 0], o); o += 8;
    for (let y = y0; y < y0 + rows; y++) {
      for (let x = 0; x < width; x++) {
        if (pixels[y * width + x]) out[o + (x >> 3)] |= 0x80 >> (x & 7);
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
 * canvas renderer; injected for tests).
 */
export function buildEscPos(
  lines: ReceiptLine[], paperWidth: 58 | 80,
  draw: (run: ReceiptLine[]) => { pixels: Uint8Array; width: number; height: number },
): Uint8Array {
  const cols = paperWidth === 58 ? 32 : 48;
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
    const w = (l !== 'rule' && l !== 'logo' && l.style === 'large' ? cols / 2 : cols) - 1;
    // Drawn instead: not printer text, a label/value row that needs more than one line, or text
    // with a word (or indent + word) wider than the paper (text mode would split it mid-word).
    if (l === 'logo' || (l !== 'rule' && (!isPrinterText(l.text) || !isPrinterText(l.value ?? '')
      || (l.value ? l.text.trimEnd().length + 1 + l.value.length > w : wrapCols(l.text, w).some(r => r.length > w))))) { run.push(raw); continue; }
    flush();
    if (l === 'rule') { parts.push([0x1b, 0x61, 0x00, 0x1d, 0x21, 0x00, 0x1b, 0x45, 0x00], enc('-'.repeat(w)), [0x0a]); continue; }
    // large = double width + height, medium = double height, both bold like the drawn ticket.
    const size = l.style === 'large' ? 0x11 : l.style === 'medium' ? 0x01 : 0x00;
    const align = l.align === 'center' ? 1 : l.align === 'right' ? 2 : 0;
    const value = l.value ?? '';
    const text = l.text.trimEnd();
    // A label/value row is one padded line, value at the opposite edge (on the left for right-aligned text).
    const pad = () => ' '.repeat(w - text.length - value.length);
    const rows = value ? [align === 2 ? value + pad() + text : text + pad() + value] : wrapCols(l.text, w);
    parts.push([0x1b, 0x61, align, 0x1d, 0x21, size, 0x1b, 0x45, l.style ? 1 : 0]);
    for (const r of rows) parts.push(enc(r), [0x0a]);
  }
  flush();
  parts.push([0x1b, 0x61, 0x00, 0x1d, 0x21, 0x00, 0x1b, 0x45, 0x00], FEED_CUT);
  return concat(parts);
}

/** How long a printer needs to print `bytes` after the socket closes (the app's write only fills
 *  the network buffer): ~11 KB/s (a cheap printer's 115200-baud internal link), between 0.3 s and 8 s. The next job
 *  to that printer waits this long. */
export const drainMs = (bytes: number) => Math.min(8000, Math.max(300, (bytes / 11000) * 1000));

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

// A printer that accepts the connection but never takes the ticket must not freeze the print station.
const PRINT_TIMEOUT_MS = 10_000;
// Printers (ip:port) with a timed-out send still running. A slow printer still prints that ticket
// later, so a retry or fallback sent to it meanwhile would come out twice.
const busyPrinters = new Set<string>();
// Last queued send per printer (ip:port): sends to one printer run one at a time (receipt and
// kitchen ticket share the cashier printer, which takes a single connection).
const printerQueue = new Map<string, Promise<void>>();
const BUSY = { success: false, error: 'Printer is still busy with the last ticket' };

export class PrintService {
  /** Sends a print job after earlier sends to the same printer settle; each send settles within
   *  PRINT_TIMEOUT_MS of starting (a late native result is ignored). While an earlier timed-out
   *  send to that printer is still unfinished, fails at once without sending. */
  static sendToPrinter(job: PrintJob): Promise<{ success: boolean; error?: string }> {
    const key = `${job.printerIp}:${job.printerPort || 9100}`;
    if (busyPrinters.has(key)) return Promise.resolve(BUSY);
    const run = (printerQueue.get(key) ?? Promise.resolve())
      .then(() => (busyPrinters.has(key) ? BUSY : PrintService.sendNow(job, key)));
    // After a successful send the printer is still printing what it buffered: the next job to it
    // waits (a plain timer, so it can't hang). Two streams at once print image bytes as garbage.
    const tail = run.then(r => r.success ? new Promise<void>(ok => setTimeout(ok, drainMs(job.bytes.length))) : undefined, () => {});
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
      }, PRINT_TIMEOUT_MS);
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
  static render(lines: ReceiptLine[], paperWidth: 58 | 80 = 80): Uint8Array {
    if (PRINT_MODE === 'image') {
      const { pixels, width, height } = PrintService.draw(lines, paperWidth);
      return rasterToEscPos(pixels, width, height);
    }
    // No logo loaded: skip the line rather than print an empty band.
    return buildEscPos(printLogo ? lines : lines.filter(l => l !== 'logo'), paperWidth, run => PrintService.draw(run, paperWidth));
  }

  /**
   * Draws lines on a canvas at the paper width (80 mm = 576 dots, 58 mm = 384) as 1-bit
   * pixels. The browser shapes Arabic and lays out right-to-left text, which the
   * printer's own text mode can't.
   */
  private static draw(lines: ReceiptLine[], paperWidth: 58 | 80 = 80): { pixels: Uint8Array; width: number; height: number } {
    const width = paperWidth === 58 ? 384 : 576;
    // 58 mm stays at 20 px, not 16: smaller Arabic is hard to read on thermal paper.
    const [normalPx, mediumPx, largePx] = paperWidth === 58 ? [20, 25, 30] : [24, 30, 36];
    const pad = 4, max = width - pad * 2, gap = 12, ruleH = 14;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas is not available for printing');

    // Layout pass: wrap every line to the paper width and total the height.
    type Row = { text: string; value?: string; font: string; h: number; align: 'left' | 'center' | 'right'; rtl: boolean };
    const rows: (Row | 'rule' | 'logo')[] = [];
    const logo = printLogo;
    const logoS = logo ? Math.min(1, (width * 0.45) / logo.width) : 0;
    const logoH = logo ? Math.round(logo.height * logoS) + gap : 0;
    let height = pad * 2;
    for (const l of lines) {
      if (l === 'rule') { rows.push('rule'); height += ruleH; continue; }
      if (l === 'logo') { if (logo) { rows.push('logo'); height += logoH; } continue; }
      const px = l.style === 'large' ? largePx : l.style === 'medium' ? mediumPx : normalPx;
      const font = `${l.style ? 'bold ' : ''}${px}px sans-serif`;
      const rtl = startsRtl(l.text);
      // Arabic lines read right-to-left from the right edge unless explicitly centered.
      const align = l.align === 'center' ? 'center' : rtl ? 'right' : (l.align ?? 'left');
      ctx.font = font;
      const valueW = l.value ? ctx.measureText(l.value).width + gap : 0;
      const h = Math.round(px * 1.35);
      wrap(ctx, l.text, Math.max(max / 3, max - valueW)).forEach((text, i) => {
        rows.push({ text, value: i === 0 ? l.value : undefined, font, h, align, rtl });
        height += h;
      });
    }

    // Draw pass (resizing the canvas resets the context state).
    canvas.height = height;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = '#000';
    ctx.textBaseline = 'middle';
    let y = pad;
    for (const r of rows) {
      if (r === 'logo') {
        const w = Math.round(logo!.width * logoS);
        ctx.drawImage(logo!, Math.round((width - w) / 2), y, w, logoH - gap);
        y += logoH; continue;
      }
      if (r === 'rule') { for (let x = pad; x < width - pad; x += 10) ctx.fillRect(x, y + ruleH / 2 - 1, 6, 2); y += ruleH; continue; }   // dashed
      ctx.font = r.font;
      ctx.direction = r.rtl ? 'rtl' : 'ltr';
      ctx.textAlign = r.align;
      ctx.fillText(r.text, r.align === 'center' ? width / 2 : r.align === 'right' ? width - pad : pad, y + r.h / 2);
      if (r.value) {
        const onLeft = r.align === 'right';
        ctx.direction = startsRtl(r.value) ? 'rtl' : 'ltr';
        ctx.textAlign = onLeft ? 'left' : 'right';
        ctx.fillText(r.value, onLeft ? pad : width - pad, y + r.h / 2);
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
      { text: '*** CANCELLED ***', style: 'large', align: 'center' },
      { text: PrintService.ticketLabel(order), style: 'large', align: 'center' },
      ...PrintService.customerLines(order),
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
      { text: PrintService.ticketLabel(order), style: 'large', align: 'center' },
      ...PrintService.customerLines(order),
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
