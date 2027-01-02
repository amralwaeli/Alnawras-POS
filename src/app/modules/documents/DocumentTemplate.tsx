import { forwardRef } from 'react';
import { PAY_TO, INVOICE_ADDRESS, INVOICE_FROM, LOGO_URL, BUSINESS_NAME } from '../../../lib/branding';
import { fmt } from '../../../lib/currency';
import type { DocKind } from '../../hooks/useSavedDocuments';
import { DOC_KIND } from './docKind';

export interface DocumentItem {
  id: string;
  name: string;
  qty: number;
  unitPrice: number;
}

export interface DocumentData {
  to: {
    name: string;
    phone: string;
  };
  number: string;
  date: string;
  items: DocumentItem[];
  subTotal: number;
  discount: number;
  total: number;
  notes: string;
}

interface Props {
  kind: DocKind;
  data: DocumentData;
}


/** The printed A4 quotation or invoice; only the title words differ by kind. */
export const DocumentTemplate = forwardRef<HTMLDivElement, Props>(({ kind, data }, ref) => (
  <div
    ref={ref}
    className="alnawras-pdf-doc"
    style={{
      fontFamily: 'Arial, Helvetica, sans-serif',
      fontSize: '12px',
      lineHeight: 1.4,
      color: '#000',
      background: '#fff',
      width: '210mm',
      minHeight: '297mm',
      margin: '0 auto',
      padding: '10mm 12mm',
      boxSizing: 'border-box',
    }}
  >
    <style>{`
      /* Keep table cell text vertically centred (and nudged down slightly) so
         mixed Latin/Arabic rows line up cleanly. Scoped to this document. */
      .alnawras-pdf-doc td { vertical-align: middle !important; padding-top: 4px !important; padding-bottom: 4px !important; }
      @media print {
        @page { size: A4 portrait; margin: 0; }
        html, body {
          width: 210mm;
          height: 297mm;
          margin: 0 !important;
          padding: 0 !important;
          background: #fff;
          -webkit-print-color-adjust: exact;
          print-color-adjust: exact;
        }
        body > div {
          box-shadow: none !important;
        }
      }
    `}</style>

    {/* ── Title ── */}
    <div style={{ textAlign: 'center', marginBottom: 10 }}>
      <h1 style={{ fontSize: 20, fontWeight: 700, margin: 0 }}>{DOC_KIND[kind].title}</h1>
    </div>

    {/* ── From + Logo ── */}
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '12px', marginBottom: 12 }}>
      <div>
        <p style={{ fontWeight: 700, textDecoration: 'underline', margin: '0 0 4px' }}>From</p>
        {(INVOICE_ADDRESS.trim() || INVOICE_FROM.trim() || BUSINESS_NAME).split('\n').filter(Boolean).map((line, i) => (
          <p key={i} style={{ fontWeight: i === 0 ? 600 : 400, margin: '0 0 2px' }}>{line}</p>
        ))}
      </div>
      {/* The restaurant's own logo (Business Settings), on a white background */}
      {LOGO_URL && (
        <div style={{ width: 130, height: 90, background: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', overflow: 'hidden', flexShrink: 0 }}>
          <img src={LOGO_URL} alt="Logo" style={{ maxWidth: 130, maxHeight: 90, objectFit: 'contain', display: 'block', backgroundColor: '#fff' }} />
        </div>
      )}
    </div>

    {/* ── To + Ref ── */}
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '12px', marginBottom: 10 }}>
      <div>
        <p style={{ fontWeight: 700, textDecoration: 'underline', margin: '0 0 6px' }}>{DOC_KIND[kind].title} To</p>
        <p style={{ fontWeight: 600, margin: '0 0 10px' }}>{data.to.name || ''}</p>
        <p style={{ margin: 0 }}>Phone: {data.to.phone || ''}</p>
      </div>
      <div style={{ textAlign: 'right', paddingTop: 16 }}>
        <p style={{ margin: '0 0 2px' }}>{DOC_KIND[kind].title} No {data.number}</p>
        <p style={{ margin: 0 }}>{DOC_KIND[kind].title} Date {data.date}</p>
      </div>
    </div>

    {/* ── Items Table ── */}
    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11, marginBottom: 10 }}>
      <thead>
        <tr style={{ background: '#f5f5f5' }}>
          <td style={{ border: '1px solid #ccc', padding: '5px 6px', width: 28, textAlign: 'center', fontWeight: 700 }}>No</td>
          <td style={{ border: '1px solid #ccc', padding: '5px 6px', fontWeight: 700 }}>Items</td>
          <td style={{ border: '1px solid #ccc', padding: '5px 6px', width: 50, textAlign: 'center', fontWeight: 700 }}>Qty</td>
          <td style={{ border: '1px solid #ccc', padding: '5px 6px', width: 100, textAlign: 'right', fontWeight: 700 }}>Unit Price</td>
          <td style={{ border: '1px solid #ccc', padding: '5px 6px', width: 100, textAlign: 'right', fontWeight: 700 }}>Total</td>
        </tr>
      </thead>
      <tbody>
        {data.items.map((item, index) => (
          <tr key={item.id}>
            <td style={{ border: '1px solid #ccc', padding: '4px 6px', textAlign: 'center' }}>{index + 1}</td>
            <td style={{ border: '1px solid #ccc', padding: '4px 6px' }}>{item.name}</td>
            <td style={{ border: '1px solid #ccc', padding: '4px 6px', textAlign: 'center' }}>{item.qty}</td>
            <td style={{ border: '1px solid #ccc', padding: '4px 6px', textAlign: 'right' }}>{fmt(item.unitPrice)}</td>
            <td style={{ border: '1px solid #ccc', padding: '4px 6px', textAlign: 'right' }}>{fmt(item.qty * item.unitPrice)}</td>
          </tr>
        ))}
      </tbody>
    </table>

    {/* ── Totals ── */}
    <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 16 }}>
      <table style={{ borderCollapse: 'collapse', fontSize: 11, minWidth: 220 }}>
        <tbody>
          <tr>
            <td style={{ border: '1px solid #ccc', padding: '4px 8px', textAlign: 'right', background: '#fafafa' }}>Sub-Total</td>
            <td style={{ border: '1px solid #ccc', padding: '4px 8px', textAlign: 'right', minWidth: 80 }}>{fmt(data.subTotal)}</td>
          </tr>
          <tr>
            <td style={{ border: '1px solid #ccc', padding: '4px 8px', textAlign: 'right', background: '#fafafa' }}>Discount</td>
            <td style={{ border: '1px solid #ccc', padding: '4px 8px', textAlign: 'right' }}>{fmt(data.discount)}</td>
          </tr>
          <tr>
            <td style={{ border: '1px solid #ccc', padding: '4px 8px', textAlign: 'right', fontWeight: 700, background: '#f0f0f0' }}>Total</td>
            <td style={{ border: '1px solid #ccc', padding: '4px 8px', textAlign: 'right', fontWeight: 700 }}>{fmt(data.total)}</td>
          </tr>
        </tbody>
      </table>
    </div>

    {/* ── Footer ── */}
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', gap: '12px' }}>
      <div style={{ width: '55%' }}>
        <div style={{ marginBottom: 12 }}>
          <p style={{ fontWeight: 700, margin: '0 0 4px' }}>Pay To</p>
          {PAY_TO.split('\n').filter(Boolean).map((line, i) => (
            <p key={i} style={{ margin: '0 0 2px' }}>{line}</p>
          ))}
        </div>
        <div>
          <p style={{ fontWeight: 700, margin: '0 0 4px' }}>Notes / Terms</p>
          <div style={{ border: '1px solid #ccc', padding: 6, minHeight: 60, fontSize: 10, whiteSpace: 'pre-wrap' }}>
            {data.notes}
          </div>
        </div>
      </div>
      <div style={{ width: '36%', textAlign: 'center' }}>
        <p style={{ margin: '0 0 6px', fontSize: 12 }}>TOTAL DUE</p>
        <div style={{ border: '2px solid #333', padding: '10px 16px', background: '#f8f8f8' }}>
          <p style={{ margin: 0, fontSize: 22, fontWeight: 600 }}>{fmt(data.total)}</p>
        </div>
      </div>
    </div>
  </div>
));

DocumentTemplate.displayName = 'DocumentTemplate';
