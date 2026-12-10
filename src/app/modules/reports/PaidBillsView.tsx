import { useEffect, useState } from 'react';
import { usePOS } from '../../context/POSContext';
import { friendlyError } from '../../../lib/errors';
import { ReportsController, CompletedOrderRow } from '../../controllers/ReportsController';
import { PaidBillsList } from './PaidBillsList';

/** Today's paid bills for cashiers (who can't open Reports), so they can view and refund them.
 *  With the accounting module on, /paid-bills goes to the Shift page, which lists them instead. */
export function PaidBillsView() {
  const { currentUser } = usePOS();
  const [orders, setOrders] = useState<CompletedOrderRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const branchId = currentUser?.branchId;

  useEffect(() => {
    if (!branchId) return;
    let cancelled = false;
    const from = new Date(); from.setHours(0, 0, 0, 0);
    ReportsController.getCompletedOrders(branchId, from, new Date(), 300, true).then(res => {
      if (cancelled) return;
      if (res.success) { setOrders(res.data!); setError(''); } else setError(friendlyError(res.error, 'Could not load the bills'));
      setLoading(false);
    });
    return () => { cancelled = true; };
  }, [branchId]);

  if (!currentUser) return null;
  return (
    <div className="h-full overflow-y-auto bg-gray-50">
      <div className="p-4 sm:p-6 space-y-4 max-w-5xl">
        <h1 className="text-2xl font-bold text-gray-900">Paid bills today</h1>
        <PaidBillsList title="Bills" orders={orders} loading={loading} error={error} emptyText="No bills paid today" />
      </div>
    </div>
  );
}
