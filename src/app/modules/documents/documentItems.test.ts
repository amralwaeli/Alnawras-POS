/** The quote/invoice item rows: a tap picks a product (a scroll doesn't), and Add Item puts the new row first. The real form on a minimal hook runtime. */
import { it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({ slots: [] as any[], at: 0, effects: [] as any[], focused: [] as string[] }));
vi.mock('react', async orig => {
  const slot = (init: () => any) => { const i = h.at++; if (!(i in h.slots)) h.slots[i] = init(); return i; };
  return {
    ...await orig<typeof import('react')>(),
    useState: (init: any) => { const i = slot(() => typeof init === 'function' ? init() : init); return [h.slots[i], (v: any) => { h.slots[i] = typeof v === 'function' ? v(h.slots[i]) : v; }]; },
    useRef: (current: any) => h.slots[slot(() => ({ current }))],
    useEffect: (f: any) => { slot(() => { h.effects.push(f); return null; }); },
  };
});
vi.mock('react-dom', () => ({ flushSync: (f: any) => { f(); rows(); }, createPortal: () => null }));
vi.mock('react-router', () => ({ useNavigate: () => () => {}, useSearchParams: () => [new URLSearchParams(), () => {}] }));
vi.mock('sonner', () => ({ toast: { error: () => {} } }));
vi.mock('../../context/POSContext', () => ({ usePOS: () => ({ currentUser: { branchId: 'b', role: 'admin' } }) }));
vi.mock('../../hooks/useSavedDocuments', () => ({ useSavedDocuments: () => ({ isSaved: () => false, recent: [] }), SavedDocumentsList: () => null }));
vi.mock('../../../lib/documentPdf', () => ({ exportElementAsPdf: () => {}, preferGeneratedPdf: () => false }));
vi.mock('../../../lib/supabase', () => {
  const data = Array.from({ length: 12 }, (_, n) => ({ id: `p${n}`, name: `Rice ${n}`, price: n + 1 }));
  const query: any = new Proxy({}, { get: (_, k) => k === 'then' ? (done: any) => done({ data }) : () => query });
  return { supabase: { from: () => query } };
});
vi.stubGlobal('document', { body: {} });

import { DocumentsView } from './DocumentsView';
import { DocumentTemplate } from './DocumentTemplate';

const text = (n: any): string => Array.isArray(n) ? n.map(text).join('') : n?.props ? text(n.props.children) : typeof n === 'string' || typeof n === 'number' ? String(n) : '';
const all = (n: any): any[] => Array.isArray(n) ? n.flatMap(all) : n?.props ? [n, ...all(n.props.children)] : [];
/** Renders the form, then puts a focus spy on the ref'd description field. */
const render = () => {
  h.at = 0;
  const editor = (DocumentsView() as any).props.children;
  const els = all(editor.type(editor.props));
  els.filter(e => e.type === 'input' && e.ref).forEach(e => { e.ref.current = { focus: () => { h.focused.push(e.props.value); } }; });
  return els;
};
const rows = () => render().filter(e => e.props.placeholder === 'Item description');
const options = () => render().filter(e => e.type === 'button' && text(e).startsWith('Rice'));
const addItem = () => render().find(e => e.type === 'button' && text(e).includes('Add Item')).props.onClick();
const printed = () => render().find(e => e.type === DocumentTemplate).props.data.items.map((i: any) => [i.name, i.unitPrice]);

beforeEach(() => {
  Object.assign(h, { slots: [], effects: [], focused: [] });
  render();
  h.effects.splice(0).forEach(f => f());
  rows()[0].props.onChange({ target: { value: 'rice' } });
});

it('lists every match; touching one picks nothing, tapping it picks the name and price', () => {
  expect(options()).toHaveLength(12);
  options()[11].props.onPointerDown?.({ preventDefault: () => {} });
  expect(printed()).toEqual([['rice', 0]]);
  options()[11].props.onClick();
  expect(printed()).toEqual([['Rice 11', 12]]);
  expect(options()).toHaveLength(0);
});

it('Add Item puts an empty row first with the cursor in it, and keeps the others in order', () => {
  options()[0].props.onClick();
  addItem();
  expect(rows().map(r => r.props.value)).toEqual(['', 'Rice 0']);
  expect(h.focused).toEqual(['']);
  rows()[0].props.onChange({ target: { value: 'Tea' } });
  addItem();
  expect(rows().map(r => r.props.value)).toEqual(['', 'Tea', 'Rice 0']);
  expect(printed()).toEqual([['Tea', 0], ['Rice 0', 1]]);
});

it("leaving one row's field doesn't close the list just opened on another", () => {
  vi.useFakeTimers();
  addItem();
  rows()[1].props.onBlur();
  rows()[0].props.onChange({ target: { value: 'rice' } });
  vi.advanceTimersByTime(300);
  expect(options()).toHaveLength(12);
  rows()[0].props.onBlur();
  vi.advanceTimersByTime(300);
  expect(options()).toHaveLength(0);
  vi.useRealTimers();
});
