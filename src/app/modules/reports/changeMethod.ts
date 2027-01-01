import type { BillDetail } from '../../controllers/ReportsController';
import { BILL_METHODS, type BillMethod } from '../../models/paymentMethods';

/** The method this bill was paid by, when the admin may correct it on a pilot branch, else null: same rule as
 *  the change_payment_method RPC (0089), which also needs the bill's shift to be still open. */
export function changeableMethod(b: Pick<BillDetail, 'completedAt' | 'payments' | 'refunds'>, role: string | undefined, pilot: boolean): BillMethod | null {
  if (role !== 'admin' || !pilot || !b.completedAt || b.payments.length !== 1 || b.refunds.length || !(b.payments[0].amount > 0)) return null;
  return BILL_METHODS.find(m => m !== 'account' && m === b.payments[0].method) ?? null;
}
