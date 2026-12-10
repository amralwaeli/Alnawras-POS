import type { DocKind } from '../../hooks/useSavedDocuments';

/** Words that differ between a quotation and an invoice; everything else is one page and one template. */
export const DOC_KIND = {
  quotation: { title: 'Quotation', plural: 'quotations', toKey: 'quotationTo', blurb: 'Generate and print professional quotation offers' },
  invoice:   { title: 'Invoice',   plural: 'invoices',   toKey: 'invoiceTo',   blurb: 'Generate and print professional invoices' },
} as const;

/** ?kind= on /quotes-invoices; anything else (or nothing) opens Invoice. */
export function docKindFromParam(p: string | null): DocKind {
  return p === 'quotation' ? 'quotation' : 'invoice';
}

export const docsPath = (kind: DocKind) => `/quotes-invoices?kind=${kind}`;
