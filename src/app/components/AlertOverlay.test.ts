/** The availability window (pilot branches), the cards as released, and a sound that ends with the overlay. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const h = vi.hoisted(() => ({ effects: [] as (() => undefined | (() => void))[] }));
// No DOM here: the effects are collected and run by hand.
vi.mock('react', async orig => ({ ...await orig<typeof import('react')>(), useEffect: (f: any) => { h.effects.push(f); } }));
vi.mock('../../lib/supabase', () => ({ supabase: {} }));
import { AlertOverlay } from './AlertOverlay';
import { AlertService, type AppAlert } from '../services/AlertService';

let sounds = 0;
class FakeAudio {
  state = 'running';
  currentTime = 0;
  createGain() { return { gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {} }; }
  createOscillator() { return { frequency: {}, connect() {}, start() { sounds++; }, stop() {} }; }
}
vi.stubGlobal('window', { AudioContext: FakeAudio });

let tree: any;
const render = () => { h.effects.length = 0; return renderToStaticMarkup(createElement(() => (tree = AlertOverlay()))); };
/** The onClick of each button on the overlay, top to bottom. */
const buttons = (n: any): (() => void)[] => Array.isArray(n) ? n.flatMap(x => buttons(x))
  : n?.props ? [...(n.type === 'button' ? [n.props.onClick] : []), ...buttons(n.props.children)] : [];
const line = (i: number, back = false): AppAlert => ({ id: `stock-${i}`, kind: 'stock', title: `Dish ${i}`, body: back ? 'Available again' : 'Not available now', back });
const card: AppAlert = { id: 'item-0', kind: 'item', title: 'Item Finished', body: 'Dish 0 is not available now (kitchen)' };
const call: AppAlert = { id: 'table-5', kind: 'table', title: 'Table Calling', body: 'Table 5 needs a waiter', tableId: '5' };
const all = ['table-5', 'item-0', ...Array.from({ length: 8 }, (_, i) => `stock-${i}`)];

beforeEach(() => { vi.useFakeTimers(); sounds = 0; });
afterEach(() => { all.forEach(AlertService.dismiss); vi.advanceTimersByTime(2000); vi.useRealTimers(); });

describe('the availability window (pilot)', () => {
  it('8 items share one window that keeps still, with one Acknowledge for all of them', () => {
    for (let i = 0; i < 8; i++) AlertService.push(line(i));
    const html = render();
    expect(html.match(/Acknowledge/g)).toHaveLength(1);
    for (let i = 0; i < 8; i++) expect(html).toContain(`Dish ${i}`);
    expect(html).not.toMatch(/animate-|dvh/);
    expect(html).toMatch(/class="fixed inset-0 /);        // lib/autoReload waits for an open alert by these
    buttons(tree)[0]();
    expect(render()).toBe('');
  });

  it('available again before a tap: the same line says so, and it stays', () => {
    AlertService.push(line(0)); AlertService.push(line(1)); AlertService.update(line(0, true));
    const html = render();
    expect(html.match(/<li/g)).toHaveLength(2);
    expect(html.indexOf('Available again')).toBeLessThan(html.indexOf('Dish 1'));
  });

  it.each(['onPointerDown', 'onTouchMove', 'onWheel'])('can be tapped and scrolled while a dialog is open, without closing the dialog: %s', on => {
    AlertService.push(line(0));
    expect(render()).toContain('pointer-events-auto');
    const stopPropagation = vi.fn();
    vi.stubGlobal('document', { body: { style: { pointerEvents: 'none' } } });
    tree.props[on]({ stopPropagation });
    vi.stubGlobal('document', { body: { style: { pointerEvents: '' } } });
    tree.props[on]({ stopPropagation });
    expect(stopPropagation).toHaveBeenCalledTimes(1);
    AlertService.dismiss('stock-0'); AlertService.push(card);   // the released cards: untouched
    render();
    vi.stubGlobal('document', { body: { style: { pointerEvents: 'none' } } });
    tree.props[on]({ stopPropagation });
    vi.stubGlobal('document', undefined);
    expect(stopPropagation).toHaveBeenCalledTimes(1);
  });

  it('a table call keeps its own card and button next to it', () => {
    AlertService.push(line(0)); AlertService.push(call);
    expect(render()).toContain('Table 5 needs a waiter');
    expect(buttons(tree)).toHaveLength(2);
    buttons(tree)[1]();                                   // the window's button
    expect(all.filter(AlertService.isShowing)).toEqual(['table-5']);
  });
});

describe('without the window (every other branch)', () => {
  it('a card per alert, laid out as released', () => {
    AlertService.push(card); AlertService.push(call);
    const html = render();
    expect(html.startsWith('<div class="fixed inset-0 z-[9999] bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">'
      + '<div class="w-full max-w-sm space-y-3 max-h-[90dvh] overflow-y-auto overscroll-contain"><div class="bg-white rounded-3xl shadow-2xl p-5 sm:p-6 text-center border-4 border-orange-400 animate-pulse">')).toBe(true);
    expect(html).toContain('Item Finished');
    expect(html.match(/Acknowledge/g)).toHaveLength(2);
    expect(html).not.toContain('Availability changed');
  });

  it('a second push of an alert already showing changes nothing', () => {
    AlertService.push(card); AlertService.push({ ...card, body: 'other' });
    expect(render()).not.toContain('other');
  });
});

describe('the sound', () => {
  /** Mounts the overlay: runs its effects; the result unmounts it. */
  const mount = () => {
    vi.stubGlobal('document', { addEventListener() {}, removeEventListener() {} });
    render();
    const cleanups = h.effects.map(f => f());
    return () => cleanups.forEach(f => f?.());
  };
  it('ends when the overlay goes without a tap (crash screen)', () => {
    AlertService.push(card);
    const unmount = mount();
    vi.advanceTimersByTime(3300);
    expect(sounds).toBe(4);
    unmount();                                            // the alert itself is still open
    vi.advanceTimersByTime(60_000);
    expect(sounds).toBe(4);
  });

  it('is silent while no alert is left, also if the overlay missed that, and sounds for the next one', () => {
    AlertService.push(card);
    mount();
    AlertService.dismiss(card.id);                         // no effect runs
    vi.advanceTimersByTime(60_000);
    expect(sounds).toBe(1);
    AlertService.push(call);
    vi.advanceTimersByTime(1100);
    expect(sounds).toBe(2);
  });
});
