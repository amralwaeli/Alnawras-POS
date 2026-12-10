import { Star } from 'lucide-react';
import type { LoyaltySettings } from '../../models/types';
import { fmt, CURRENCY } from '../../../lib/currency';

const inputCls = 'w-full min-h-11 px-3 py-2 border border-input rounded-xl text-sm';

/** Loyalty program settings, saved with Business Settings' Save (moved from the Loyalty page). */
export function LoyaltySettingsSection({ value: l, onChange }: { value: LoyaltySettings; onChange: (l: LoyaltySettings) => void }) {
  const set = (patch: Partial<LoyaltySettings>) => onChange({ ...l, ...patch });
  const label = l.pointsLabel.toLowerCase();

  return (
    <div className="bg-white rounded-2xl border border-gray-100 overflow-hidden">
      <div className="px-5 py-4 border-b border-gray-100 flex items-center gap-2">
        <Star className="size-4 text-gray-500" />
        <h2 className="font-semibold text-gray-900">Loyalty</h2>
      </div>
      <div className="p-4 sm:p-5 space-y-4">
        <label className="flex items-center justify-between gap-3 min-h-11">
          <span>
            <span className="block text-sm font-medium text-gray-700">Loyalty program on</span>
            <span className="block text-xs text-gray-500">Cashiers will see the customer lookup at checkout</span>
          </span>
          <input type="checkbox" checked={l.enabled} onChange={e => set({ enabled: e.target.checked })}
            className="size-5 rounded border-input text-gray-900 focus:ring-gray-800" />
        </label>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label htmlFor="bs-loy-label" className="block text-xs font-medium text-gray-500 mb-1">Points label</label>
            <input id="bs-loy-label" value={l.pointsLabel} onChange={e => set({ pointsLabel: e.target.value })}
              placeholder="Points, Stars, Coins…" className={inputCls} />
            <p className="text-xs text-gray-500 mt-1">What to call the points on screens</p>
          </div>
          <div>
            <label htmlFor="bs-loy-earn" className="block text-xs font-medium text-gray-500 mb-1">{l.pointsLabel} earned per {CURRENCY} 1 spent</label>
            <input id="bs-loy-earn" type="number" min="0.1" step="0.1" value={l.pointsPerDollar}
              onChange={e => set({ pointsPerDollar: parseFloat(e.target.value) || 1 })} className={inputCls} />
            <p className="text-xs text-gray-500 mt-1">Customer earns {l.pointsPerDollar} {label} for every {CURRENCY} 1 spent</p>
          </div>
          <div>
            <label htmlFor="bs-loy-rate" className="block text-xs font-medium text-gray-500 mb-1">{l.pointsLabel} needed for {CURRENCY} 1 discount</label>
            <input id="bs-loy-rate" type="number" min="1" step="1" value={l.redemptionRate}
              onChange={e => set({ redemptionRate: parseInt(e.target.value) || 100 })} className={inputCls} />
            <p className="text-xs text-gray-500 mt-1">{l.redemptionRate} {label} = {CURRENCY} 1 discount (1 point ≈ {CURRENCY} {(1 / l.redemptionRate).toFixed(3)})</p>
          </div>
          <div>
            <label htmlFor="bs-loy-min" className="block text-xs font-medium text-gray-500 mb-1">Minimum {label} to redeem</label>
            <input id="bs-loy-min" type="number" min="0" step="10" value={l.minimumRedemption}
              onChange={e => set({ minimumRedemption: parseInt(e.target.value) || 0 })} className={inputCls} />
            <p className="text-xs text-gray-500 mt-1">Customer needs at least {l.minimumRedemption} {label} (≈ {fmt(l.minimumRedemption / l.redemptionRate)}) to redeem</p>
          </div>
        </div>
      </div>
    </div>
  );
}
