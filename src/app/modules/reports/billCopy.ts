import { fmt } from '../../../lib/currency';
import type { BillDetail } from '../../controllers/ReportsController';
import { buildReceiptLines } from '../shared/PaymentModal';
import type { ReceiptFormat } from '../../../lib/billFormat';

type Row = { text: string; value: string };

export const COPY_HEADING = '*** COPY - NOT A NEW SALE ***';

/** A paid bill's customer receipt again, marked COPY: the server's stored totals, every payment
 *  (a split bill lists each one) and any refunds, in the branch's receipt `format`. */
export function billCopyReceipt(b: BillDetail, businessName: string, format?: ReceiptFormat) {
  const billNo = b.billNumber ?? '';
  const order = {
    orderType: b.orderType, tableNumber: b.tableNumber, mergedLabel: b.mergedLabel, customerName: b.customerName, billNumber: billNo,
    items: b.items.filter(i => !i.cancelled)
      .map(i => ({ productName: i.productName, quantity: i.quantity, price: i.price, subtotal: i.amount, modifiers: i.choices, takeaway: i.takeaway })),
  };
  const totals = { subtotal: b.subtotal, discount: b.discount, tax: b.tax, total: b.total };
  const paid: Row[] = b.payments.length
    ? b.payments.map(p => ({ text: p.method.toUpperCase(), value: fmt(p.amount) }))
    : [{ text: 'PAYMENT', value: (b.paymentMethod ?? '-').toUpperCase() }];
  const refunds: Row[] = b.refunds.map(r => ({ text: `REFUND ${r.method.toUpperCase()}`, value: `-${fmt(r.amount)}` }));
  const lines = buildReceiptLines({
    businessName, billNo, order, cashier: b.cashierName ?? '', totals, heading: COPY_HEADING,
    payment: [...paid, ...refunds], at: b.completedAt ?? undefined, format,
  });
  const summary = [...paid, ...refunds].map(l => `${l.text} ${l.value}`).join(', ');
  return { lines, order, totals, summary, billNo };
}
