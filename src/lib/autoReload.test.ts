/** An update reloads the page by itself only when nothing on it would be lost. */
import { readFileSync } from 'node:fs';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
const printing = vi.fn();
vi.mock('../app/services/PrintStation', () => ({ printWorkPending: () => printing() }));
const queued = vi.fn();
vi.mock('../app/services/OfflineSyncEngine', () => ({ OfflineSyncEngine: { pendingCount: () => queued() } }));
import { CUSTOMER_PAGE, mayReload } from './autoReload';

const MIN = 60_000;
/** A page showing `parts` (selectors as in the rule) and `typed` field values. */
const page = (o: { hash?: string; parts?: string[]; typed?: string[]; tag?: string; focus?: string; hidden?: boolean } = {}) => ({
  visibilityState: o.hidden ? 'hidden' : 'visible',
  activeElement: { tagName: o.focus ?? 'BODY' },
  location: { hash: o.hash ?? '#/tables' },
  querySelector: (s: string) => s.split(', ').find(p => o.parts?.includes(p)) ?? null,
  querySelectorAll: (s: string) => (s.includes(`:not(${o.tag ?? 'input'})`) ? [] : o.typed ?? []).map(value => ({ value })),
}) as any as Document;

beforeEach(() => { vi.useFakeTimers(); printing.mockReturnValue(false); queued.mockReturnValue(0); });
afterEach(() => { vi.useRealTimers(); });
const ago = (min: number) => Date.now() - min * MIN;
// Both reloads (idle, back on the screen) follow the same rule.
const both = (p: Document, min = 5) => [mayReload(ago(min), false, p), mayReload(ago(min), true, p)];

describe('mayReload', () => {
  it('a free till: after 5 minutes without a touch, not before', () => {
    expect(both(page())).toEqual([true, true]);
    expect(both(page(), 4.9)).toEqual([false, false]);
  });

  it.each([
    ['an open window (payment, refund, alert)', { parts: ['.fixed.inset-0'] }],
    ['an unsent staff cart', { parts: ['[title="Remove (not sent)"]'] }],
    ['a menu layout being arranged', { parts: ['[data-cell]'] }],
    ['something typed and not saved (counted cash)', { typed: ['', '350'] }],
    ['a field in use', { focus: 'INPUT' }],
    ['a table QR page', { hash: '#/order/t/abc' }],
    ['a pickup page', { hash: '#/pickup/abc' }],
    ['a page in the background', { hidden: true }],
  ])('waits for %s', (_name, o) => {
    expect(both(page(o), 600)).toEqual([false, false]);
  });

  it('waits for the print station', () => {
    printing.mockReturnValue(true);
    expect(both(page(), 600)).toEqual([false, false]);
  });

  it('waits while a send is still queued on this device', () => {
    queued.mockReturnValue(1);
    expect(both(page(), 600)).toEqual([false, false]);
  });

  it('a dropdown that was changed does not block: it is never empty', () => {
    expect(both(page({ typed: ['cashier'], tag: 'select' }))).toEqual([true, true]);
  });

  it('is asked at times that drift past the 15 s print rounds', () => {
    const every = Number(/reloadIfFree\(\), ([\d_]+)\)/.exec(readFileSync(new URL('../main.tsx', import.meta.url), 'utf8'))![1].replace(/_/g, ''));
    expect(every % 15_000).not.toBe(0);
  });

  it('goes ahead once the typed text is gone', () => {
    expect(both(page({ typed: [''] }))).toEqual([true, true]);
  });

  it('a kitchen screen is watched, not touched: only when it comes back on the screen', () => {
    expect(both(page({ hash: '#/kitchen' }), 600)).toEqual([false, true]);
  });

  it('customers get no update message; staff pages do', () => {
    expect(['#/order/t/abc', '#/order/qr/abc', '#/pickup/abc'].every(h => CUSTOMER_PAGE.test(h))).toBe(true);
    expect(['#/', '#/tables', '#/table/5', '#/takeaway'].some(h => CUSTOMER_PAGE.test(h))).toBe(false);
    // Both messages in main.tsx: the update check, and a new service worker taking over.
    const main = readFileSync(new URL('../main.tsx', import.meta.url), 'utf8');
    expect(main).toMatch(/!running \|\| CUSTOMER_PAGE\.test\(location\.hash\)\) return;/);
    expect(main).toMatch(/!hadController \|\| CUSTOMER_PAGE\.test\(location\.hash\)\) return;/);
  });

  it('the screens still carry what the rule looks for', () => {
    const src = (f: string) => readFileSync(new URL(`../app/modules/${f}`, import.meta.url), 'utf8');
    for (const f of ['menu/CustomerMenuView.tsx', 'tables/QROrderingView.tsx']) expect(src(f)).toContain('title="Remove (not sent)"');
    expect(src('shared/PaymentModal.tsx')).toContain('className="fixed inset-0');
    expect(src('staff/MenuLayoutEditor.tsx')).toContain('data-cell=');
    expect(readFileSync(new URL('../main.tsx', import.meta.url), 'utf8')).toContain('dataset.typed');
  });
});
