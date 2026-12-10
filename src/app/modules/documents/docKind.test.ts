import { describe, it, expect } from 'vitest';
import { docKindFromParam, docsPath, DOC_KIND } from './docKind';

describe('Quotes & Invoices kind switch', () => {
  it('reads the kind from ?kind=, defaulting to invoice', () => {
    expect(docKindFromParam('quotation')).toBe('quotation');
    expect(docKindFromParam('invoice')).toBe('invoice');
    expect(docKindFromParam(null)).toBe('invoice');
    expect(docKindFromParam('nonsense')).toBe('invoice');
  });
  it('round-trips through the page path', () => {
    for (const k of ['quotation', 'invoice'] as const) {
      expect(docKindFromParam(new URLSearchParams(docsPath(k).split('?')[1]).get('kind'))).toBe(k);
    }
  });
  it('keeps the saved-data keys of the old pages, so saved documents still open', () => {
    expect(DOC_KIND.quotation.toKey).toBe('quotationTo');
    expect(DOC_KIND.invoice.toKey).toBe('invoiceTo');
  });
});
