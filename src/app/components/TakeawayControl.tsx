import { Minus, Plus, ShoppingBag } from 'lucide-react';
import { clampTakeaway } from '../models/takeawayLines';

/** Dine-in cart line: how much of it is packed to take away (0072). One item: a switch; more: "t of n". */
export function TakeawayControl({ quantity, value, onChange }: { quantity: number; value?: number; onChange: (t: number) => void }) {
  const t = clampTakeaway(value, quantity);
  if (quantity <= 1) {
    return (
      <button type="button" role="switch" aria-checked={t > 0} onClick={() => onChange(t ? 0 : 1)}
        className="flex items-center gap-2 min-h-11 text-xs font-bold text-gray-700">
        <span className={`relative inline-flex h-6 w-10 shrink-0 rounded-full transition-colors ${t ? 'bg-orange-500' : 'bg-gray-300'}`}>
          <span className={`absolute top-0.5 size-5 rounded-full bg-white shadow transition-transform ${t ? 'translate-x-[18px]' : 'translate-x-0.5'}`} />
        </span>
        <ShoppingBag className="size-3.5 text-orange-500" /> Takeaway
      </button>
    );
  }
  return (
    <div className="flex items-center gap-2 text-xs font-bold text-gray-700">
      <ShoppingBag className="size-3.5 text-orange-500 shrink-0" />
      <span className="flex-1 min-w-0">Takeaway: {t} of {quantity}</span>
      <button type="button" onClick={() => onChange(t - 1)} disabled={t <= 0} aria-label="Fewer takeaway"
        className="size-11 flex items-center justify-center rounded-lg bg-white border border-orange-200 text-orange-500 disabled:opacity-40"><Minus className="size-4" strokeWidth={3} /></button>
      <button type="button" onClick={() => onChange(t + 1)} disabled={t >= quantity} aria-label="More takeaway"
        className="size-11 flex items-center justify-center rounded-lg bg-white border border-orange-200 text-orange-500 disabled:opacity-40"><Plus className="size-4" strokeWidth={3} /></button>
    </div>
  );
}
