/** The "From" lines of an invoice: the invoice address, else the receipt address, else the restaurant's name. */
import { it, expect } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { setBranding } from '../../../lib/branding';
import { DocumentTemplate } from './DocumentTemplate';

const data = { to: { name: 'Customer', phone: '' }, number: '1', date: '1/1/2027', items: [], subTotal: 0, discount: 0, total: 0, notes: '' };
const from = () => {
  const html = renderToStaticMarkup(createElement(DocumentTemplate, { kind: 'invoice', data }));
  return [...html.split('>From</p>')[1].split('</div>')[0].matchAll(/<p[^>]*>([^<]*)<\/p>/g)].map(m => m[1]);
};

it('falls back in that order, one line each', () => {
  setBranding({ businessName: 'Cafe', invoiceFrom: '', invoiceAddress: '' });
  expect(from()).toEqual(['Cafe']);
  setBranding({ invoiceFrom: 'Receipt St.\nPhone 1' });
  expect(from()).toEqual(['Receipt St.', 'Phone 1']);
  setBranding({ invoiceAddress: 'Cafe Ltd (1234)\nInvoice St.\nPhone 2' });
  expect(from()).toEqual(['Cafe Ltd (1234)', 'Invoice St.', 'Phone 2']);
  setBranding({ invoiceAddress: null });
  expect(from()).toEqual(['Receipt St.', 'Phone 1']);
});
