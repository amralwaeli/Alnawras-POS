import { describe, it, expect, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
vi.mock('../../../lib/supabase', () => ({ supabase: {} }));
import { OverviewNumbers } from './ReportsView';

const sales = (over: object) => ({ revenue: 100, tax: 0, discount: 0, orders: 2, items: 2, expenses: 0, refunds: 0, refundsByMethod: {}, byMethod: {}, byType: {}, byDay: [], ...over });
/** Card label -> the comparison under it ('' = none). */
const cards = (partial: boolean, before: object = { revenue: 50, expenses: 4417 }) => {
  const html = renderToStaticMarkup(createElement(OverviewNumbers, {
    summary: sales({}) as any, loading: false, withExpenses: true,
    previous: { summary: sales(before) as any, partial },
  }));
  return (label: string) => html.split(`>${label}</p>`)[1].split('<p')[2]?.replace(/^[^>]*>/, '').split('</div>')[0].replace(/<[^>]*>/g, '').trim() ?? '';
};

describe('the overview numbers', () => {
  const html = (props: any) => renderToStaticMarkup(createElement(OverviewNumbers, props));
  it('no data: no cards, not RM 0.00', () => {
    expect(html({ summary: null, loading: true })).toContain('Loading');
    expect(html({ summary: null })).toContain('Could not load');
    expect(html({ summary: null })).not.toContain('RM');
  });
  it('expenses stay hidden in Reports without the permission; the admin dashboard keeps its line', () => {
    const summary = sales({ expenses: 77, byType: { 'dine-in': 1 } });
    expect(html({ summary, withExpenses: false })).not.toMatch(/Expenses/);
    expect(html({ summary })).toContain('Expenses RM 77.00');
  });
});

describe('comparison on the Reports cards', () => {
  it('a running period compares sales, but never expenses against part of a day', () => {
    const of = cards(true);
    expect(of('Revenue')).toBe('\u25B2 100% up');
    expect(of('Expenses')).not.toMatch(/Before|%|change/);
    expect(of('After Expenses')).not.toMatch(/Before|%|change/);
  });
  it('a finished period compares both', () => {
    const of = cards(false);
    expect(of('Expenses')).toBe('\u25BC 100% down');
    expect(of('After Expenses')).toBe('Before: -RM 4,367.00');
  });
  it('a previous period without bills compares nothing, except the expenses it had', () => {
    const none = { revenue: 0, orders: 0, items: 0 }, labels = ['Revenue', 'After Expenses', 'Bills Paid', 'Tax Collected', 'Items Sold', 'Average Bill', 'Discounts'];
    for (const partial of [true, false]) for (const label of [...labels, 'Expenses']) expect(cards(partial, none)(label)).not.toMatch(/Before|%|change/);
    const spent = { ...none, expenses: 40 };
    for (const label of labels) expect(cards(false, spent)(label)).not.toMatch(/Before|%|change/);
    expect(cards(false, spent)('Expenses')).toBe('\u25BC 100% down');
    expect(cards(true, spent)('Expenses')).not.toMatch(/Before|%|change/);
  });
});
