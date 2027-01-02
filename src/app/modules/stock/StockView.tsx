import { useState } from 'react';
import { Package, Search } from 'lucide-react';
import { toast } from 'sonner';
import { usePOS } from '../../context/POSContext';
import { useOrders } from '../../context/OrdersContext';
import { ProductController } from '../../controllers/ProductController';
import { Product } from '../../models/types';
import { friendlyError } from '../../../lib/errors';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '../../components/ui/dialog';

/** The items the admin chose to count (Track stock on the product): add what came today, or correct the count. */
export function StockView() {
  const { products } = usePOS();
  const { ordersLoaded } = useOrders();
  const [search, setSearch] = useState('');
  const [openId, setOpenId] = useState<string | null>(null);

  const counted = products.filter(p => p.trackStock);
  const q = search.trim().toLowerCase();
  const shown = counted.filter(p => p.name.toLowerCase().includes(q) || p.category?.toLowerCase().includes(q));
  const open = counted.find(p => p.id === openId);

  return (
    <div className="p-4 sm:p-6 max-w-5xl mx-auto space-y-4">
      <div>
        <h1 className="text-2xl font-bold text-gray-900">Stock</h1>
        <p className="text-sm text-gray-500 mt-0.5">Tap an item to add what came today or correct its count.</p>
      </div>

      {counted.length === 0 ? (
        <div className="bg-white rounded-2xl border border-gray-100 py-16 px-6 text-center">
          <Package className="size-10 mx-auto mb-3 text-gray-300" aria-hidden />
          <p className="text-sm text-gray-600">
            {products.length > 0 ? 'No items are counted yet. The admin turns on Track stock for an item in Menu, Products.'
              : !ordersLoaded && navigator.onLine ? 'Loading items…'   // the menu loads together with the bills
              : 'Items did not load. Check the connection.'}
          </p>
        </div>
      ) : (
        <>
          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-gray-400" aria-hidden />
            <input type="search" dir="auto" value={search} onChange={e => setSearch(e.target.value)} placeholder="Search items…" aria-label="Search items"
              className="w-full min-h-11 pl-9 pr-3 py-2 border border-input rounded-xl text-sm bg-white focus:outline-none focus:ring-2 focus:ring-ring" />
          </div>
          {shown.length === 0 && <p className="py-10 text-center text-sm text-gray-500">No item matches your search.</p>}
          <ul className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {shown.map(p => (
              <li key={p.id}>
                <button onClick={() => setOpenId(p.id)}
                  className="w-full h-full min-h-16 flex items-center justify-between gap-3 p-4 bg-white rounded-2xl border border-gray-200 text-left hover:bg-gray-50 active:bg-gray-100 transition-colors">
                  <span className="min-w-0">
                    <span dir="auto" className="block font-semibold text-gray-900 break-words">{p.name}</span>
                    <span dir="auto" className="block text-xs text-gray-500 break-words">{p.category}</span>
                  </span>
                  <span className="shrink-0 text-right">
                    <span className={`block text-2xl font-bold ${p.stock > 0 ? 'text-gray-900' : 'text-red-600'}`}>{p.stock}</span>
                    <span className={`block text-xs ${p.stock > 0 ? 'text-gray-500' : 'font-semibold text-red-600'}`}>{p.stock > 0 ? 'in stock' : 'Sold out'}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </>
      )}

      {open && <StockDialog key={open.id} item={open} onClose={() => setOpenId(null)} />}
    </div>
  );
}

function StockDialog({ item, onClose }: { item: Product; onClose: () => void }) {
  const { currentUser, setProducts } = usePOS();
  const [text, setText] = useState('');
  const [saving, setSaving] = useState(false);
  const n = text === '' ? null : Number(text);

  const save = async (add: boolean) => {
    if (saving || n === null || (add && n < 1)) return;
    setSaving(true);
    const res = add ? await ProductController.addStock(item.id, n, currentUser) : await ProductController.setStock(item.id, n, currentUser);
    setSaving(false);
    // An answer lost on the way may still have been added: adding again blindly would count it twice.
    if (!res.success) { toast.error(friendlyError(res.error) + (add ? ' Check the count before you add again.' : '')); return; }
    setProducts(prev => prev.map(p => p.id === item.id ? { ...p, stock: res.data } : p));
    const name = `\u2068${item.name}\u2069`;   // isolated: an Arabic name must not turn the sum around
    toast.success(add ? `${name}: ${res.data - n} + ${n} = ${res.data}` : `${name}: ${res.data}`);
    onClose();
  };

  return (
    <Dialog open onOpenChange={v => { if (!v) onClose(); }}>
      <DialogContent className="max-w-sm [&>*]:min-w-0">
        <DialogHeader>
          <DialogTitle dir="auto" className="pr-6 leading-snug break-words">{item.name}</DialogTitle>
          <DialogDescription>In stock now: <strong className="text-gray-900">{item.stock}</strong></DialogDescription>
        </DialogHeader>
        <form onSubmit={e => { e.preventDefault(); void save(true); }} className="space-y-3">
          <div>
            <label htmlFor="stock-amount" className="block text-sm font-medium text-gray-700 mb-1">Number</label>
            <input id="stock-amount" autoFocus autoComplete="off" inputMode="numeric" maxLength={4} value={text} onChange={e => setText(e.target.value.replace(/\D/g, ''))}
              className="w-full min-h-12 px-3 py-2 border border-input rounded-xl text-xl font-bold text-center bg-white focus:outline-none focus:ring-2 focus:ring-ring" />
          </div>
          <button type="submit" disabled={saving || !(n >= 1)}
            className="w-full min-h-12 px-4 py-2 rounded-xl bg-orange-700 hover:bg-orange-800 text-white font-semibold disabled:opacity-60 disabled:bg-gray-400">
            {saving ? 'Saving…' : 'Add to stock'}
            {n >= 1 && <span className="block text-xs font-normal">{item.stock} + {n} = {item.stock + n}</span>}
          </button>
          <button type="button" onClick={() => save(false)} disabled={saving || n === null}
            className="w-full min-h-11 px-4 py-2 rounded-xl border border-gray-200 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-60">
            Set as count
            {n !== null && <span className="block text-xs font-normal text-gray-500">{item.stock} becomes {n}</span>}
          </button>
        </form>
      </DialogContent>
    </Dialog>
  );
}
