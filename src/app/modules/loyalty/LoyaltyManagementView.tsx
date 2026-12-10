import React, { useState, useEffect, useCallback } from 'react';
import {
  Users, Star, Search, Plus, Edit2, Trash2, TrendingUp,
  RotateCcw, ChevronRight, X, ArrowUpCircle, ArrowDownCircle,
  AlertCircle, Gift,
} from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { Label } from '../../components/ui/label';
import { Badge } from '../../components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '../../components/ui/card';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '../../components/ui/dialog';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from '../../components/ui/alert-dialog';
import { Link } from 'react-router';
import { usePOS } from '../../context/POSContext';
import { useBranch } from '../../context/BranchContext';
import { LoyaltyController } from '../../controllers/LoyaltyController';
import type { Customer, LoyaltyTransaction, LoyaltySettings } from '../../models/types';
import { fmt, CURRENCY } from '../../../lib/currency';
import { friendlyError } from '../../../lib/errors';
import { formatDateTime } from '../../../lib/date';

// ── Customer Form Dialog ──────────────────────────────────────────────────────
function CustomerDialog({
  open, customer, branchId, onClose, onSaved,
}: {
  open: boolean;
  customer: Customer | null;
  branchId: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (customer) {
      setName(customer.name);
      setPhone(customer.phone);
      setEmail(customer.email ?? '');
    } else {
      setName(''); setPhone(''); setEmail('');
    }
  }, [customer, open]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !phone.trim()) { toast.error('Name and phone are required'); return; }
    setLoading(true);
    try {
      if (customer) {
        const res = await LoyaltyController.updateCustomer(customer.id, { name: name.trim(), email: email.trim() || undefined });
        if (!res.success) throw new Error(res.error);
        toast.success('Customer updated');
      } else {
        const res = await LoyaltyController.createCustomer({ name: name.trim(), phone: phone.trim(), email: email.trim() || undefined, branchId });
        if (!res.success) throw new Error(res.error);
        toast.success('Customer created');
      }
      onSaved();
      onClose();
    } catch (err: any) {
      toast.error(friendlyError(err, 'Failed to save customer'));
    } finally {
      setLoading(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={v => { if (!v) onClose(); }}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>{customer ? 'Edit Customer' : 'Add Customer'}</DialogTitle>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <Label>Full Name *</Label>
            <Input value={name} onChange={e => setName(e.target.value)} placeholder="Customer name" required />
          </div>
          <div>
            <Label>Phone Number *</Label>
            <Input value={phone} onChange={e => setPhone(e.target.value)} placeholder="+1 555 000 0000" disabled={!!customer} required />
            {customer && <p className="text-xs text-gray-500 mt-1">Phone cannot be changed after creation</p>}
          </div>
          <div>
            <Label>Email (optional)</Label>
            <Input value={email} onChange={e => setEmail(e.target.value)} placeholder="customer@email.com" type="email" />
          </div>
          <div className="flex flex-wrap gap-2 justify-end">
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={loading}>{loading ? 'Saving…' : customer ? 'Update' : 'Add'} Customer</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ── Adjust Points Dialog ──────────────────────────────────────────────────────
function AdjustPointsDialog({
  open, customer, branchId, settings, onClose, onSaved,
}: {
  open: boolean;
  customer: Customer | null;
  branchId: string;
  settings: LoyaltySettings;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [points, setPoints] = useState('');
  const [description, setDescription] = useState('');
  const [loading, setLoading] = useState(false);

  useEffect(() => { if (open) { setPoints(''); setDescription(''); } }, [open]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const pts = parseInt(points);
    if (!pts || !description.trim()) { toast.error('Enter points and a reason'); return; }
    if (!customer) return;
    setLoading(true);
    try {
      const res = await LoyaltyController.adjustPoints({ customerId: customer.id, points: pts, description: description.trim(), branchId });
      if (!res.success) throw new Error(res.error);
      toast.success(`${pts > 0 ? 'Added' : 'Deducted'} ${Math.abs(pts)} ${settings.pointsLabel}`);
      onSaved();
      onClose();
    } catch (err: any) {
      toast.error(friendlyError(err, 'Adjustment failed'));
    } finally {
      setLoading(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={v => { if (!v) onClose(); }}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle className="break-words">Adjust {settings.pointsLabel} — <span dir="auto">{customer?.name}</span></DialogTitle>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="text-center py-2">
            <p className="text-3xl font-bold text-amber-600">{customer?.pointsBalance ?? 0}</p>
            <p className="text-sm text-gray-500">current balance</p>
          </div>
          <div>
            <Label>Points to add (negative to deduct)</Label>
            <Input type="number" value={points} onChange={e => setPoints(e.target.value)} placeholder="e.g. 50 or -25" required />
          </div>
          <div>
            <Label>Reason *</Label>
            <Input value={description} onChange={e => setDescription(e.target.value)} placeholder="e.g. Compensation, correction…" required />
          </div>
          <div className="flex flex-wrap gap-2 justify-end">
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={loading}>{loading ? 'Saving…' : 'Apply Adjustment'}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ── Customer Detail Panel ─────────────────────────────────────────────────────
function CustomerDetail({
  customer, settings, onClose, onEdit, onAdjust,
}: {
  customer: Customer;
  settings: LoyaltySettings;
  onClose: () => void;
  onEdit: () => void;
  onAdjust: () => void;
}) {
  const [transactions, setTransactions] = useState<LoyaltyTransaction[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    LoyaltyController.getTransactions(customer.id, 30).then(res => {
      if (res.success) setTransactions(res.transactions ?? []);
      setLoading(false);
    });
  }, [customer.id]);

  const pointsValue = (customer.pointsBalance / settings.redemptionRate).toFixed(2);

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
      <div className="bg-white rounded-2xl w-full max-w-lg max-h-[90dvh] flex flex-col shadow-2xl">
        <div className="flex items-center justify-between gap-3 px-4 sm:px-6 py-4 border-b">
          <div className="min-w-0">
            <h2 className="font-bold text-lg break-words" dir="auto">{customer.name}</h2>
            <p className="text-sm text-gray-500 break-words">{customer.phone}{customer.email ? ` · ${customer.email}` : ''}</p>
          </div>
          <button onClick={onClose} aria-label="Close" className="shrink-0 size-11 flex items-center justify-center rounded-xl hover:bg-gray-100"><X className="size-5" /></button>
        </div>

        <div className="px-4 sm:px-6 py-4 grid grid-cols-3 gap-2 sm:gap-3 border-b">
          <div className="text-center">
            <p className="text-lg sm:text-2xl font-bold text-amber-600 break-words">{customer.pointsBalance}</p>
            <p className="text-xs text-gray-500">{settings.pointsLabel}</p>
            <p className="text-xs text-gray-500 break-words">≈ {fmt(Number(pointsValue))}</p>
          </div>
          <div className="text-center">
            <p className="text-lg sm:text-2xl font-bold text-gray-800">{customer.totalVisits}</p>
            <p className="text-xs text-gray-500">Visits</p>
          </div>
          <div className="text-center">
            <p className="text-lg sm:text-2xl font-bold text-gray-800 break-words">{fmt(customer.totalSpent)}</p>
            <p className="text-xs text-gray-500">Total Spent</p>
          </div>
        </div>

        <div className="flex flex-wrap gap-2 px-4 sm:px-6 py-3 border-b">
          <Button size="sm" variant="outline" onClick={onEdit} className="flex-1">
            <Edit2 className="size-3.5 mr-1" /> Edit
          </Button>
          <Button size="sm" variant="outline" onClick={onAdjust} className="flex-1">
            <RotateCcw className="size-3.5 mr-1" /> Adjust {settings.pointsLabel}
          </Button>
        </div>

        <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-4">
          <p className="field-label uppercase mb-3">Transaction History</p>
          {loading && <p className="text-sm text-gray-500 text-center py-4">Loading…</p>}
          {!loading && transactions.length === 0 && (
            <p className="text-sm text-gray-500 text-center py-4">No transactions yet</p>
          )}
          <div className="space-y-2">
            {transactions.map(tx => (
              <div key={tx.id} className="flex items-center gap-3 py-2 border-b border-gray-50 last:border-0">
                <div className={`shrink-0 ${tx.type === 'earn' ? 'text-emerald-500' : tx.type === 'redeem' ? 'text-red-400' : 'text-blue-400'}`}>
                  {tx.type === 'earn' ? <ArrowUpCircle className="size-4" /> : tx.type === 'redeem' ? <ArrowDownCircle className="size-4" /> : <RotateCcw className="size-4" />}
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-sm truncate" dir="auto">{tx.description}</p>
                  <p className="text-xs text-gray-500">{formatDateTime(tx.createdAt)}</p>
                </div>
                <span className={`shrink-0 whitespace-nowrap text-sm font-bold ${tx.points > 0 ? 'text-emerald-600' : 'text-red-500'}`}>
                  {tx.points > 0 ? '+' : ''}{tx.points}
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

// ── Main View ─────────────────────────────────────────────────────────────────
export function LoyaltyManagementView() {
  const { currentUser } = usePOS();
  const { settings: branchSettings } = useBranch();
  const branchId = currentUser?.branchId ?? 'branch-1';
  const settings = branchSettings.loyalty;

  const [customers, setCustomers] = useState<Customer[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [selectedCustomer, setSelectedCustomer] = useState<Customer | null>(null);
  const [editingCustomer, setEditingCustomer] = useState<Customer | null>(null);
  const [adjustingCustomer, setAdjustingCustomer] = useState<Customer | null>(null);
  const [isAddOpen, setIsAddOpen] = useState(false);
  const [detailCustomer, setDetailCustomer] = useState<Customer | null>(null);

  const loadCustomers = useCallback(async () => {
    setLoading(true);
    const res = await LoyaltyController.getCustomers(branchId);
    if (res.success) setCustomers(res.customers ?? []);
    else toast.error('Failed to load customers');
    setLoading(false);
  }, [branchId]);

  useEffect(() => { loadCustomers(); }, [loadCustomers]);

  const handleDelete = async (id: string) => {
    const res = await LoyaltyController.deleteCustomer(id);
    if (res.success) { toast.success('Customer deleted'); loadCustomers(); }
    else toast.error(friendlyError(res.error, 'Delete failed'));
  };

  const filtered = customers.filter(c =>
    c.name.toLowerCase().includes(search.toLowerCase()) ||
    c.phone.includes(search)
  );

  const totalPoints = customers.reduce((s, c) => s + c.pointsBalance, 0);
  const totalSpent  = customers.reduce((s, c) => s + c.totalSpent, 0);

  return (
    <div className="p-4 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3 mb-6">
        <div>
          <h1 className="text-2xl font-bold">Loyalty Program</h1>
          <p className="text-gray-500">Manage customers and points. Program settings are in Business Settings.</p>
        </div>
        {!settings.enabled && (
          <Badge className="bg-amber-100 text-amber-700 flex items-center gap-1 whitespace-normal">
            <AlertCircle className="size-3" /> Program disabled — turn it on in <Link to="/business-settings" className="underline">Business Settings</Link>
          </Badge>
        )}
      </div>

      <div className="space-y-4">
          {/* Stats */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <Card>
              <CardContent className="flex items-center gap-3 py-4">
                <Users className="size-8 text-blue-500 shrink-0" />
                <div className="min-w-0">
                  <p className="text-2xl font-bold break-words">{customers.length}</p>
                  <p className="text-xs text-gray-500">Members</p>
                </div>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="flex items-center gap-3 py-4">
                <Star className="size-8 text-amber-500 shrink-0" />
                <div className="min-w-0">
                  <p className="text-2xl font-bold break-words">{totalPoints.toLocaleString()}</p>
                  <p className="text-xs text-gray-500">{settings.pointsLabel} in Circulation</p>
                </div>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="flex items-center gap-3 py-4">
                <TrendingUp className="size-8 text-emerald-500 shrink-0" />
                <div className="min-w-0">
                  <p className="text-2xl font-bold break-words">{fmt(totalSpent)}</p>
                  <p className="text-xs text-gray-500">Member Revenue</p>
                </div>
              </CardContent>
            </Card>
          </div>

          {/* Toolbar */}
          <div className="flex flex-wrap gap-3">
            <div className="relative flex-1 min-w-[12rem]">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-gray-400" />
              <Input className="pl-9" placeholder="Search by name or phone…" value={search} onChange={e => setSearch(e.target.value)} />
            </div>
            <Button onClick={() => setIsAddOpen(true)}>
              <Plus className="size-4 mr-1" /> Add Customer
            </Button>
          </div>

          {/* Customer List */}
          {loading ? (
            <div className="text-center py-12 text-gray-500">Loading customers…</div>
          ) : filtered.length === 0 ? (
            <div className="text-center py-16">
              <Gift className="size-12 text-gray-300 mx-auto mb-3" />
              <p className="font-medium text-gray-600">{search ? 'No customers match your search' : 'No loyalty members yet'}</p>
              {!search && <Button className="mt-3" onClick={() => setIsAddOpen(true)}><Plus className="size-4 mr-1" /> Add First Member</Button>}
            </div>
          ) : (
            <div className="bg-white rounded-xl border overflow-x-auto">
              <table className="w-full min-w-[560px] text-sm">
                <thead className="bg-gray-50 border-b">
                  <tr>
                    <th className="text-left px-4 py-3 font-medium text-gray-600">Customer</th>
                    <th className="text-right px-4 py-3 font-medium text-gray-600">{settings.pointsLabel}</th>
                    <th className="text-right px-4 py-3 font-medium text-gray-600">Visits</th>
                    <th className="text-right px-4 py-3 font-medium text-gray-600">Total Spent</th>
                    <th className="px-4 py-3" />
                  </tr>
                </thead>
                <tbody>
                  {filtered.map(c => (
                    <tr key={c.id} className="border-b last:border-0 hover:bg-gray-50 cursor-pointer" onClick={() => setDetailCustomer(c)}>
                      <td className="px-4 py-3">
                        <p className="font-medium break-words" dir="auto">{c.name}</p>
                        <p className="text-xs text-gray-500">{c.phone}</p>
                      </td>
                      <td className="px-4 py-3 text-right">
                        <span className="font-bold text-amber-600">{c.pointsBalance.toLocaleString()}</span>
                      </td>
                      <td className="px-4 py-3 text-right text-gray-600">{c.totalVisits}</td>
                      <td className="px-4 py-3 text-right font-medium whitespace-nowrap">{fmt(c.totalSpent)}</td>
                      <td className="px-4 py-3">
                        <div className="flex items-center justify-end gap-1" onClick={e => e.stopPropagation()}>
                          <button
                            onClick={() => { setAdjustingCustomer(c); }}
                            className="p-2 rounded-lg text-gray-500 hover:text-amber-600 hover:bg-amber-50"
                            title="Adjust points" aria-label="Adjust points"
                          >
                            <RotateCcw className="size-3.5" />
                          </button>
                          <button
                            onClick={() => setEditingCustomer(c)}
                            className="p-2 rounded-lg text-gray-500 hover:text-blue-600 hover:bg-blue-50"
                            title="Edit" aria-label="Edit"
                          >
                            <Edit2 className="size-3.5" />
                          </button>
                          <AlertDialog>
                            <AlertDialogTrigger asChild>
                              <button className="p-2 rounded-lg text-gray-500 hover:text-red-600 hover:bg-red-50" title="Delete" aria-label="Delete">
                                <Trash2 className="size-3.5" />
                              </button>
                            </AlertDialogTrigger>
                            <AlertDialogContent>
                              <AlertDialogHeader>
                                <AlertDialogTitle>Delete Customer</AlertDialogTitle>
                                <AlertDialogDescription>
                                  Remove {c.name} and all their loyalty history? This cannot be undone.
                                </AlertDialogDescription>
                              </AlertDialogHeader>
                              <AlertDialogFooter>
                                <AlertDialogCancel>Cancel</AlertDialogCancel>
                                <AlertDialogAction onClick={() => handleDelete(c.id)} className="bg-red-600 hover:bg-red-700">Delete</AlertDialogAction>
                              </AlertDialogFooter>
                            </AlertDialogContent>
                          </AlertDialog>
                          <ChevronRight className="size-4 text-gray-300 ml-1" />
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
      </div>

      {/* Dialogs */}
      <CustomerDialog
        open={isAddOpen}
        customer={null}
        branchId={branchId}
        onClose={() => setIsAddOpen(false)}
        onSaved={loadCustomers}
      />
      <CustomerDialog
        open={!!editingCustomer}
        customer={editingCustomer}
        branchId={branchId}
        onClose={() => setEditingCustomer(null)}
        onSaved={loadCustomers}
      />
      <AdjustPointsDialog
        open={!!adjustingCustomer}
        customer={adjustingCustomer}
        branchId={branchId}
        settings={settings}
        onClose={() => setAdjustingCustomer(null)}
        onSaved={loadCustomers}
      />
      {detailCustomer && (
        <CustomerDetail
          customer={detailCustomer}
          settings={settings}
          onClose={() => setDetailCustomer(null)}
          onEdit={() => { setEditingCustomer(detailCustomer); setDetailCustomer(null); }}
          onAdjust={() => { setAdjustingCustomer(detailCustomer); setDetailCustomer(null); }}
        />
      )}
    </div>
  );
}
