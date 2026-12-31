import React, { useState, useEffect } from 'react';
import { Plus, Edit, Trash2, Printer, Wifi, Usb, ChefHat, CheckCircle2, XCircle, Pencil, Search, Loader2, Monitor } from 'lucide-react';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { Label } from '../../components/ui/label';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '../../components/ui/dialog';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from '../../components/ui/alert-dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../components/ui/select';
import { Card, CardContent, CardHeader, CardTitle } from '../../components/ui/card';
import { toast } from 'sonner';
import { usePOS } from '../../context/POSContext';
import { PrintService, findPrinters, findUsbPrinters, seenUsbPrinters, type FoundPrinter, type UsbPrinter } from '../../services/PrintService';
import { isNativeApp } from '../../../lib/platform';
import { isPrintStation, setPrintStation } from '../../services/PrintStation';
import { PrinterController, cachedPrinters } from '../../controllers/PrinterController';
import { friendlyError } from '../../../lib/errors';
import { DeviceService, DeviceStation } from '../../services/DeviceService';
import { loadStations, saveStations } from '../../models/types';
import type { Printer as PrinterType, Station } from '../../models/types';

// ── Badge helper ──────────────────────────────────────────────────────────────

function stationBadgeStyle(color: string) {
  return {
    backgroundColor: color + '22',
    color,
    border: `1px solid ${color}55`,
  };
}

// ── Device Station Binding (which logins this device allows; admin/manager only) ──

function DeviceStationBinding() {
  const currentStation = DeviceService.getStationType();

  const handleStationChange = (val: string) => {
    DeviceService.setStationType(val as DeviceStation);
    toast.success(`Device station updated to ${val.toUpperCase()}`);
    // Force reload to apply new login restrictions
    setTimeout(() => window.location.reload(), 1000);
  };

  return (
    <div className="bg-blue-50 border border-blue-100 rounded-2xl p-4 sm:p-6">
      <div className="flex items-center gap-3 mb-4">
        <div className="p-2 bg-blue-600 text-white rounded-xl">
          <Monitor className="size-5" />
        </div>
        <div>
          <h2 className="text-lg font-bold text-blue-900">Device Station Binding</h2>
          <p className="text-sm text-blue-700">Set the role for this specific hardware device.</p>
        </div>
      </div>
      
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6 items-center">
        <div className="space-y-1">
          <p className="text-sm font-semibold text-blue-900">Current Station: <span className="uppercase text-blue-600">{currentStation}</span></p>
          <p className="text-xs text-blue-600/80">
            {currentStation === 'waiter' ? 'This device only allows Waiter logins.' : 
             currentStation === 'cashier' ? 'This device only allows Cashier/Admin logins.' : 
             'This device is currently unrestricted.'}
          </p>
        </div>
        
        <div className="flex gap-2">
          <Select value={currentStation} onValueChange={handleStationChange}>
            <SelectTrigger className="bg-white border-blue-200">
              <SelectValue placeholder="Assign station role..." />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="unassigned">Unassigned (Unrestricted)</SelectItem>
              <SelectItem value="waiter">Waiter Tablet (Dining Area)</SelectItem>
              <SelectItem value="cashier">Cashier Station (Counter)</SelectItem>
              <SelectItem value="admin">Admin Terminal (Full Access)</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>
    </div>
  );
}

// ── Station Dialog ────────────────────────────────────────────────────────────

const PRESET_COLORS = [
  '#f97316', // orange
  '#22c55e', // green
  '#3b82f6', // blue
  '#a855f7', // purple
  '#ec4899', // pink
  '#ef4444', // red
  '#eab308', // yellow
  '#14b8a6', // teal
  '#64748b', // slate
  '#8b5cf6', // violet
];

function StationDialog({
  open,
  station,
  onClose,
  onSave,
}: {
  open: boolean;
  station: Station | null;
  onClose: () => void;
  onSave: (s: Station) => void;
}) {
  const [name, setName]   = useState('');
  const [color, setColor] = useState(PRESET_COLORS[2]);

  useEffect(() => {
    if (open) {
      setName(station?.name ?? '');
      setColor(station?.color ?? PRESET_COLORS[2]);
    }
  }, [open, station]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) { toast.error('Station name is required'); return; }
    onSave({
      id: station?.id ?? name.trim().toLowerCase().replace(/\s+/g, '-') + '-' + Date.now(),
      name: name.trim(),
      color,
      isBuiltIn: station?.isBuiltIn ?? false,
    });
    onClose();
  };

  return (
    <Dialog open={open} onOpenChange={v => { if (!v) onClose(); }}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>{station ? 'Edit Station' : 'Add Station'}</DialogTitle>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <Label htmlFor="station-name">Station Name</Label>
            <Input
              id="station-name"
              placeholder="e.g. Grill, Bar, Pastry…"
              value={name}
              onChange={e => setName(e.target.value)}
              disabled={station?.isBuiltIn}
              required
            />
            {station?.isBuiltIn && (
              <p className="text-xs text-gray-500 mt-1">Built-in station name cannot be changed</p>
            )}
          </div>

          <div>
            <Label>Badge Color</Label>
            <div className="flex flex-wrap gap-2 mt-2">
              {PRESET_COLORS.map(c => (
                <button
                  key={c}
                  type="button"
                  onClick={() => setColor(c)}
                  className="size-7 rounded-full border-2 transition-transform hover:scale-110"
                  style={{
                    backgroundColor: c,
                    borderColor: color === c ? '#000' : 'transparent',
                    outline: color === c ? `2px solid ${c}` : 'none',
                    outlineOffset: '2px',
                  }}
                />
              ))}
              <input
                type="color"
                value={color}
                onChange={e => setColor(e.target.value)}
                className="size-7 rounded-full border border-input cursor-pointer"
                title="Custom color"
              />
            </div>
            <div className="mt-3 flex items-center gap-2">
              <span className="text-xs text-gray-500">Preview:</span>
              <span
                className="text-xs font-semibold px-2 py-0.5 rounded-full min-w-0 break-words"
                style={stationBadgeStyle(color)}
                dir="auto"
              >
                {name || 'Station'}
              </span>
            </div>
          </div>

          <div className="flex flex-wrap gap-2 justify-end pt-2">
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit">{station ? 'Update' : 'Add'} Station</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ── Printer Dialog ────────────────────────────────────────────────────────────

const USB_HINT = 'USB printers are added from the "Printers found" list, on the tablet they are plugged into.';

const emptyPrinterForm = {
  name: '',
  type: 'network' as 'network' | 'usb',
  ipAddress: '',
  port: '9100',
  usbPath: '',
  paperWidth: '80',
  stations: [] as string[],
  isActive: true,
};

function PrinterDialog({
  open,
  printer,
  prefill,
  stations,
  onClose,
  onSave,
}: {
  open: boolean;
  printer: PrinterType | null;
  prefill?: Partial<typeof emptyPrinterForm>;
  stations: Station[];
  onClose: () => void;
  onSave: (p: Omit<PrinterType, 'id' | 'branchId' | 'createdAt'> & { id?: string }) => void;
}) {
  const [form, setForm] = useState({ ...emptyPrinterForm });

  useEffect(() => {
    if (open) {
      setForm(printer ? {
        name: printer.name,
        type: printer.type,
        ipAddress: printer.ipAddress ?? '',
        port: printer.port?.toString() ?? '9100',
        usbPath: printer.usbPath ?? '',
        paperWidth: String(printer.paperWidth ?? 80),
        stations: printer.stations,
        isActive: printer.isActive,
      } : { ...emptyPrinterForm, ...prefill });
    }
  }, [open, printer, prefill]);

  const toggleStation = (stationId: string) =>
    setForm(prev => ({
      ...prev,
      stations: prev.stations.includes(stationId)
        ? prev.stations.filter(s => s !== stationId)
        : [...prev.stations, stationId],
    }));

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.name.trim()) { toast.error('Printer name is required'); return; }
    if (form.type === 'network' && !form.ipAddress.trim()) { toast.error('IP address is required'); return; }
    if (form.type === 'usb' && !form.usbPath.trim()) { toast.error(USB_HINT); return; }
    onSave({
      id: printer?.id,
      name: form.name.trim(),
      type: form.type,
      ipAddress: form.type === 'network' ? form.ipAddress.trim() : undefined,
      port: form.type === 'network' ? parseInt(form.port) || 9100 : undefined,
      usbPath: form.type === 'usb' ? form.usbPath.trim() : undefined,
      paperWidth: form.paperWidth === '58' ? 58 : 80,
      stations: form.stations,
      isActive: form.isActive,
    });
    onClose();
  };

  return (
    <Dialog open={open} onOpenChange={v => { if (!v) onClose(); }}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{printer ? 'Edit Printer' : 'Add Printer'}</DialogTitle>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <Label htmlFor="printer-name">Printer Name</Label>
            <Input
              id="printer-name"
              placeholder="e.g. Kitchen Epson TM-T20"
              value={form.name}
              onChange={e => setForm(p => ({ ...p, name: e.target.value }))}
              required
            />
          </div>

          <div>
            <Label>Connection Type</Label>
            <Select value={form.type} onValueChange={(v: 'network' | 'usb') => setForm(p => ({ ...p, type: v }))}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="network">
                  <div className="flex items-center gap-2"><Wifi className="size-3.5" /> Network (IP)</div>
                </SelectItem>
                <SelectItem value="usb">
                  <div className="flex items-center gap-2"><Usb className="size-3.5" /> USB</div>
                </SelectItem>
              </SelectContent>
            </Select>
          </div>

          {form.type === 'network' ? (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="sm:col-span-2">
                <Label htmlFor="printer-ip">IP Address</Label>
                <Input id="printer-ip" placeholder="192.168.1.100" value={form.ipAddress}
                  onChange={e => setForm(p => ({ ...p, ipAddress: e.target.value }))} />
              </div>
              <div>
                <Label htmlFor="printer-port">Port</Label>
                <Input id="printer-port" type="number" value={form.port}
                  onChange={e => setForm(p => ({ ...p, port: e.target.value }))} />
              </div>
            </div>
          ) : form.usbPath ? (
            <div>
              <Label htmlFor="printer-usb">USB address</Label>
              <Input id="printer-usb" value={form.usbPath} readOnly />
            </div>
          ) : (
            <p className="text-sm text-gray-600">{USB_HINT}</p>
          )}

          <div>
            <Label>Paper width</Label>
            <Select value={form.paperWidth} onValueChange={(v: string) => setForm(p => ({ ...p, paperWidth: v }))}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="80">80 mm (most kitchen and receipt printers)</SelectItem>
                <SelectItem value="58">58 mm (small printers)</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div>
            <Label>Assigned Stations</Label>
            <p className="text-xs text-gray-500 mb-2">Orders from these stations will be sent to this printer</p>
            {stations.length === 0 ? (
              <p className="text-xs text-amber-600 italic">No stations defined yet — add stations first</p>
            ) : (
              <div className="flex flex-col gap-2 max-h-48 overflow-y-auto">
                {stations.map(s => (
                  <label
                    key={s.id}
                    className={`flex items-center gap-3 p-3 rounded-lg border cursor-pointer transition-colors ${
                      form.stations.includes(s.id) ? 'border-orange-400 bg-orange-50' : 'border-gray-200 hover:border-gray-300'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={form.stations.includes(s.id)}
                      onChange={() => toggleStation(s.id)}
                      className="accent-orange-500"
                    />
                    <ChefHat className="size-4 text-gray-400 shrink-0" />
                    <span className="text-sm font-medium flex-1 min-w-0 break-words" dir="auto">{s.name}</span>
                    <span
                      className="text-xs font-semibold px-2 py-0.5 rounded-full shrink-0 max-w-[40%] truncate"
                      style={stationBadgeStyle(s.color)}
                    >
                      {s.id}
                    </span>
                  </label>
                ))}
              </div>
            )}
          </div>

          <div className="flex flex-wrap justify-end gap-2 pt-2">
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit">{printer ? 'Update' : 'Add'} Printer</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ── Main View ─────────────────────────────────────────────────────────────────

export function PrinterManagementView() {
  const { currentUser } = usePOS();
  const branchId = currentUser?.branchId ?? 'branch-1';

  const [station, setStation] = useState(isPrintStation);
  const [stations, setStations] = useState<Station[]>(() => loadStations());
  const [printers, setPrinters] = useState<PrinterType[]>(() => cachedPrinters(branchId));

  const [stationDialogOpen, setStationDialogOpen] = useState(false);
  const [editingStation, setEditingStation]        = useState<Station | null>(null);

  const [printerDialogOpen, setPrinterDialogOpen] = useState(false);
  const [editingPrinter, setEditingPrinter]        = useState<PrinterType | null>(null);

  useEffect(() => { saveStations(stations); }, [stations]);
  // Shared by every device of the branch (database); this device's copy until it loads.
  useEffect(() => { PrinterController.load(branchId).then(setPrinters); }, [branchId]);

  // Android app: look for printers in the USB port and on the tablet's network as soon as the screen opens.
  const [usbFound, setUsbFound] = useState<UsbPrinter[] | 'old app' | null>(null);
  const [found, setFound] = useState<{ printers: FoundPrinter[]; networks: string[] } | null>(null);
  const [scanning, setScanning] = useState(false);
  const [prefill, setPrefill] = useState<Partial<typeof emptyPrinterForm> | undefined>();
  const scan = async () => {
    setScanning(true);
    // Not awaited: USB answers at once, the network search takes seconds.
    findUsbPrinters().then(setUsbFound, (err: any) => {
      if (err?.code === 'UNIMPLEMENTED') setUsbFound('old app');
      else toast.error(friendlyError(err, 'Could not check the USB port'));
    });
    try { setFound(await findPrinters()); }
    catch (err: any) {
      // An app installed before this feature has no scan: ask for the new APK.
      toast.error(err?.code === 'UNIMPLEMENTED' ? 'Install the latest app to search for printers' : friendlyError(err, 'Could not search the network'));
    }
    finally { setScanning(false); }
  };
  useEffect(() => { if (isNativeApp()) scan(); }, []);

  // ── Station handlers ──────────────────────────────────────────────────────

  const handleSaveStation = (s: Station) => {
    setStations(prev => {
      const exists = prev.find(x => x.id === s.id);
      return exists ? prev.map(x => x.id === s.id ? s : x) : [...prev, s];
    });
    toast.success(editingStation ? 'Station updated' : 'Station added');
    setEditingStation(null);
  };

  const handleDeleteStation = (id: string) => {
    setStations(prev => prev.filter(s => s.id !== id));
    // Remove this station from any printer that had it assigned
    printers.filter(p => p.stations.includes(id))
      .forEach(p => persist({ ...p, stations: p.stations.filter(s => s !== id) }));
    toast.success('Station removed');
  };

  // ── Printer handlers ──────────────────────────────────────────────────────

  /** Saves one printer for the whole branch, then shows it. */
  const persist = async (p: PrinterType, okMessage?: string) => {
    const res = await PrinterController.save(p);
    if (!res.success) { toast.error(friendlyError(res.error, 'Could not save the printer')); return; }
    setPrinters(prev => prev.some(x => x.id === res.data.id) ? prev.map(x => x.id === res.data.id ? res.data : x) : [...prev, res.data]);
    if (okMessage) toast.success(okMessage);
  };

  const handleSavePrinter = (data: Omit<PrinterType, 'id' | 'branchId' | 'createdAt'> & { id?: string }) => {
    const existing = data.id ? printers.find(p => p.id === data.id) : undefined;
    persist(existing
      ? { ...existing, ...data, id: existing.id }
      : { ...data, id: crypto.randomUUID(), branchId, createdAt: new Date().toISOString() } as PrinterType,
      existing ? 'Printer updated' : 'Printer added');
    setEditingPrinter(null);
  };

  const handleDeletePrinter = async (id: string) => {
    const res = await PrinterController.remove(branchId, id);
    if (!res.success) { toast.error(friendlyError(res.error, 'Could not remove the printer')); return; }
    setPrinters(prev => prev.filter(p => p.id !== id));
    toast.success('Printer removed');
  };

  const toggleActive = (id: string) => {
    const p = printers.find(x => x.id === id);
    if (p) persist({ ...p, isActive: !p.isActive });
  };

  const stationById = (id: string) => stations.find(s => s.id === id);

  const usbHere = seenUsbPrinters();
  const foundRows = [
    ...(Array.isArray(usbFound) ? usbFound : []).map(u => ({
      address: u.address, port: 9100, label: `${u.name} (USB)`,
      added: printers.find(p => p.type === 'usb' && p.usbPath === u.address),
      prefill: { type: 'usb' as const, usbPath: u.address, name: u.name, stations: ['cashier'] },
    })),
    ...(found && !scanning ? found.printers : []).map(fp => ({
      address: fp.ip, port: fp.port, label: fp.ip,
      added: printers.find(p => p.type === 'network' && p.ipAddress === fp.ip),
      prefill: { ipAddress: fp.ip },
    })),
  ];

  return (
    <div className="p-4 sm:p-6 space-y-8">
      <div>
        <h1 className="text-2xl font-bold">Printers &amp; Devices</h1>
        <p className="text-gray-600">Manage preparation stations, assign printers to them, and set what this device is for</p>
      </div>

      {/* Was on Manage Tables (admin/manager only); the page itself is open to cashiers too. */}
      {(currentUser?.role === 'admin' || currentUser?.role === 'manager') && <DeviceStationBinding />}

      {/* The one device on the printers' network prints every order, from phones on any internet. */}
      {isNativeApp() && (
        <Card className={station ? 'border-emerald-300 bg-emerald-50' : 'border-amber-300 bg-amber-50'}>
          <CardContent className="py-4 px-4 flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0 flex-1">
              <p className="font-semibold">Print station: {station ? 'ON' : 'OFF'}</p>
              <p className="text-sm text-gray-600">
                Switch this on for the cashier tablet connected to the printers. It prints every kitchen, drinks and
                cancel ticket, from waiters and customers on any internet. Keep the app open on this tablet.
              </p>
            </div>
            <Button
              role="switch" aria-checked={station}
              variant={station ? 'outline' : 'default'}
              className="min-h-11"
              onClick={() => { setPrintStation(!station, branchId); setStation(!station); toast.success(station ? 'Print station off' : 'This device now prints all orders'); }}
            >
              {station ? 'Turn off' : 'Turn on'}
            </Button>
          </CardContent>
        </Card>
      )}

      {/* ── Stations ───────────────────────────────────────────────────────── */}
      <section>
        <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
          <div>
            <h2 className="text-lg font-semibold">Stations</h2>
            <p className="text-sm text-gray-500">Define where orders are prepared</p>
          </div>
          <Button size="sm" onClick={() => { setEditingStation(null); setStationDialogOpen(true); }}>
            <Plus className="size-4 mr-1" /> Add Station
          </Button>
        </div>

        {stations.length === 0 ? (
          <div className="text-center py-8 border-2 border-dashed rounded-xl">
            <ChefHat className="size-8 text-gray-300 mx-auto mb-2" />
            <p className="text-sm text-gray-500">No stations yet — add your first one</p>
          </div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
            {stations.map(s => {
              const assignedPrinters = printers.filter(p => p.isActive && p.stations.includes(s.id));
              return (
                <Card key={s.id} className="relative">
                  <CardContent className="py-4 px-4">
                    <div className="flex items-start justify-between gap-2 mb-2">
                      <span
                        className="text-xs font-semibold px-2 py-0.5 rounded-full min-w-0 break-words"
                        style={stationBadgeStyle(s.color)}
                        dir="auto"
                      >
                        {s.name}
                      </span>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          onClick={() => { setEditingStation(s); setStationDialogOpen(true); }}
                          className="p-2 rounded text-gray-500 hover:text-blue-500 hover:bg-blue-50 transition-colors"
                          title="Edit station"
                          aria-label="Edit station"
                        >
                          <Pencil className="size-3.5" />
                        </button>
                        {!s.isBuiltIn && (
                          <AlertDialog>
                            <AlertDialogTrigger asChild>
                              <button className="p-2 rounded text-gray-500 hover:text-red-500 hover:bg-red-50 transition-colors" title="Delete station" aria-label="Delete station">
                                <Trash2 className="size-3.5" />
                              </button>
                            </AlertDialogTrigger>
                            <AlertDialogContent>
                              <AlertDialogHeader>
                                <AlertDialogTitle>Delete Station</AlertDialogTitle>
                                <AlertDialogDescription>
                                  Remove "{s.name}"? It will also be unassigned from all printers.
                                </AlertDialogDescription>
                              </AlertDialogHeader>
                              <AlertDialogFooter>
                                <AlertDialogCancel>Cancel</AlertDialogCancel>
                                <AlertDialogAction onClick={() => handleDeleteStation(s.id)} className="bg-red-600 hover:bg-red-700">
                                  Delete
                                </AlertDialogAction>
                              </AlertDialogFooter>
                            </AlertDialogContent>
                          </AlertDialog>
                        )}
                      </div>
                    </div>
                    {assignedPrinters.length > 0
                      ? <p className="text-xs text-gray-500 truncate">{assignedPrinters.map(p => p.name).join(', ')}</p>
                      : <p className="text-xs text-amber-500">No printer assigned</p>
                    }
                    {s.isBuiltIn && (
                      <p className="text-xs text-gray-500 mt-1">Built-in</p>
                    )}
                  </CardContent>
                </Card>
              );
            })}
          </div>
        )}
      </section>

      {/* ── Printers ───────────────────────────────────────────────────────── */}
      <section>
        <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
          <div>
            <h2 className="text-lg font-semibold">Printers</h2>
            <p className="text-sm text-gray-500">Connect printers and assign them to stations</p>
          </div>
          <Button size="sm" onClick={() => { setEditingPrinter(null); setPrefill(undefined); setPrinterDialogOpen(true); }}>
            <Plus className="size-4 mr-1" /> Add Printer
          </Button>
        </div>

        {isNativeApp() ? (
          <div className="mb-4 rounded-xl border border-blue-100 bg-blue-50/50 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-medium text-sm flex items-center gap-2">
                <Search className="size-4 text-blue-600" /> Printers found
                {found && found.networks.length > 0 && <span className="text-xs font-normal text-gray-500">({found.networks.join(', ')})</span>}
              </p>
              <Button size="sm" variant="outline" onClick={scan} disabled={scanning}>
                {scanning ? <Loader2 className="size-3.5 mr-1 animate-spin" /> : <Search className="size-3.5 mr-1" />}
                {scanning ? 'Searching…' : 'Search again'}
              </Button>
            </div>
            {foundRows.length > 0 && (
              <ul className="mt-3 divide-y divide-blue-100">
                {foundRows.map(row => (
                  <li key={row.address} className="flex flex-wrap items-center justify-between gap-2 py-2">
                    <span className="font-mono text-sm break-words min-w-0">{row.label}</span>
                    <div className="flex gap-2">
                      <Button size="sm" variant="outline" onClick={async () => {
                        const res = await PrintService.sendToPrinter(PrintService.testPage({ name: row.label, ipAddress: row.address, port: row.port }));
                        if (res.success) toast.success(`Sent a test page to ${row.label}`);
                        else toast.error(res.error || 'Printer not reachable');
                      }}>
                        <Printer className="size-3.5 mr-1" /> Test
                      </Button>
                      {row.added ? (
                        <span className="text-xs font-semibold text-emerald-700 bg-emerald-50 rounded-md px-2 py-1.5 self-center">Added as {row.added.name}</span>
                      ) : (
                        <Button size="sm" onClick={() => { setEditingPrinter(null); setPrefill(row.prefill); setPrinterDialogOpen(true); }}>
                          <Plus className="size-3.5 mr-1" /> Add
                        </Button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
            {usbFound === 'old app'
              ? <p className="text-xs text-gray-500 mt-2">To find USB printers, install app 1.5 on this tablet.</p>
              : usbFound?.length === 0 && <p className="text-sm text-gray-600 mt-2">No USB printer is plugged into this tablet.</p>}
            {found && !scanning && (
              found.networks.length === 0 ? (
                <p className="text-sm text-gray-600 mt-2">This tablet is not connected to a network. Plug in the Ethernet cable or join the Wi-Fi, then search again.</p>
              ) : found.printers.length === 0 && (
                <p className="text-sm text-gray-600 mt-2">No network printers found. Check each printer is switched on and plugged into the same network, then search again.</p>
              )
            )}
          </div>
        ) : (
          <p className="mb-4 text-xs text-gray-500">Printers are found automatically in the Android app on the cashier tablet.</p>
        )}

        {printers.length === 0 ? (
          <div className="text-center py-12 border-2 border-dashed rounded-xl">
            <Printer className="size-10 text-gray-300 mx-auto mb-3" />
            <p className="font-medium text-gray-500 mb-1">No printers configured</p>
            <p className="text-sm text-gray-500 mb-4">Add a printer and assign it to a station</p>
            <Button size="sm" onClick={() => { setEditingPrinter(null); setPrefill(undefined); setPrinterDialogOpen(true); }}>
              <Plus className="size-4 mr-1" /> Add Printer
            </Button>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {printers.map(printer => (
              <Card key={printer.id} className={printer.isActive ? '' : 'opacity-60'}>
                <CardHeader className="pb-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      {printer.type === 'network'
                        ? <Wifi className="size-4 text-blue-500 shrink-0" />
                        : <Usb className="size-4 text-purple-500 shrink-0" />
                      }
                      <CardTitle className="text-base break-words min-w-0" dir="auto">{printer.name}</CardTitle>
                    </div>
                    <button onClick={() => toggleActive(printer.id)} title={printer.isActive ? 'Disable' : 'Enable'} aria-label={printer.isActive ? 'Disable' : 'Enable'} className="shrink-0 p-2 -m-2">
                      {printer.isActive
                        ? <CheckCircle2 className="size-4 text-emerald-500" />
                        : <XCircle className="size-4 text-gray-400" />
                      }
                    </button>
                  </div>
                </CardHeader>
                <CardContent className="space-y-3">
                  <p className="text-sm text-gray-500 break-all">
                    {printer.type === 'network'
                      ? `${printer.ipAddress}:${printer.port}`
                      : `USB — ${printer.usbPath}`
                    }
                  </p>

                  <div>
                    <p className="field-label uppercase mb-1.5">Stations</p>
                    <div className="flex flex-wrap gap-1.5">
                      {printer.stations.length === 0
                        ? <span className="text-xs text-gray-500 italic">None assigned</span>
                        : printer.stations.map(sid => {
                            const st = stationById(sid);
                            return (
                              <span
                                key={sid}
                                className="text-xs font-semibold px-2 py-0.5 rounded-full"
                                style={stationBadgeStyle(st?.color ?? '#64748b')}
                              >
                                {st?.name ?? sid}
                              </span>
                            );
                          })
                      }
                    </div>
                  </div>

                  <div className="flex flex-wrap gap-2 pt-1">
                    {printer.type === 'usb' && !usbHere.includes(printer.usbPath ?? '') ? (
                      <span className="text-xs text-gray-500 self-center">Plugged into another tablet</span>
                    ) : (
                      <Button size="sm" variant="outline" onClick={async () => {
                        const res = await PrintService.sendToPrinter(PrintService.testPage(printer.type === 'usb' ? { ...printer, ipAddress: printer.usbPath } : printer));
                        if (res.success) toast.success(`Sent a test page to ${printer.name}`);
                        else toast.error(res.error || 'Printer not reachable');
                      }}>
                        <Printer className="size-3.5 mr-1" /> Test
                      </Button>
                    )}
                    <Button size="sm" variant="outline" onClick={() => { setEditingPrinter(printer); setPrefill(undefined); setPrinterDialogOpen(true); }} className="flex-1">
                      <Edit className="size-3.5 mr-1" /> Edit
                    </Button>
                    <AlertDialog>
                      <AlertDialogTrigger asChild>
                        <Button size="sm" variant="outline" className="text-red-600 hover:text-red-700" aria-label="Remove printer">
                          <Trash2 className="size-3.5" />
                        </Button>
                      </AlertDialogTrigger>
                      <AlertDialogContent>
                        <AlertDialogHeader>
                          <AlertDialogTitle>Remove Printer</AlertDialogTitle>
                          <AlertDialogDescription>Remove "{printer.name}"? This cannot be undone.</AlertDialogDescription>
                        </AlertDialogHeader>
                        <AlertDialogFooter>
                          <AlertDialogCancel>Cancel</AlertDialogCancel>
                          <AlertDialogAction onClick={() => handleDeletePrinter(printer.id)} className="bg-red-600 hover:bg-red-700">Remove</AlertDialogAction>
                        </AlertDialogFooter>
                      </AlertDialogContent>
                    </AlertDialog>
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>
        )}
      </section>

      {/* ── Dialogs ─────────────────────────────────────────────────────────── */}
      <StationDialog
        open={stationDialogOpen}
        station={editingStation}
        onClose={() => { setStationDialogOpen(false); setEditingStation(null); }}
        onSave={handleSaveStation}
      />
      <PrinterDialog
        open={printerDialogOpen}
        printer={editingPrinter}
        prefill={prefill}
        stations={stations}
        onClose={() => { setPrinterDialogOpen(false); setEditingPrinter(null); }}
        onSave={handleSavePrinter}
      />
    </div>
  );
}
