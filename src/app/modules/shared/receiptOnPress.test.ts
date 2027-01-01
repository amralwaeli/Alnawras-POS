/** Pilot branches: a whole-bill payment keeps the paid receipt for the button, and sends it to no printer by itself. */
import { readFileSync } from 'node:fs';
import { it, expect } from 'vitest';

it('after a payment the receipt is always kept, and sent by itself only with pilot off', () => {
  const src = readFileSync(new URL('./PaymentModal.tsx', import.meta.url), 'utf8');
  const finishPaid = src.slice(src.indexOf('const finishPaid ='), src.indexOf('await finalizeCompletedOrder(billNo, summary, paid)'));
  expect(finishPaid.match(/sendToPrinter\(|sendToReceiptPrinters\(|printReceipt\(/g)).toHaveLength(1);
  expect(finishPaid).toMatch(/\n {10}setLastReceiptLines\(receipt\);\s+\/\/.*\s+if \(!hasFeature\('pilot'\)\) for \(const printer of cashierPrinters\) \{\s+\/\/.*\s+void PrintService\.sendToPrinter\(/);
});
