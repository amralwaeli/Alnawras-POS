import { createContext, useContext, useEffect, useMemo, useState, useCallback, ReactNode } from 'react';
import { User, Branch, BranchFeatures, BranchFeatureKey, BranchSettings, DEFAULT_BRANCH_SETTINGS, permissionsFor } from '../models/types';
import { BranchController, BranchAccess, branchFeatures } from '../controllers/BranchController';
import { SettingsController } from '../controllers/SettingsController';
import { setCurrency } from '../../lib/currency';
import { setBranding } from '../../lib/branding';
import { preloadPrintLogo, setPictureReceipts } from '../services/PrintService';
import { setDisplayBrand, startCustomerDisplay } from '../services/CustomerDisplay';
import { DeviceService } from '../services/DeviceService';

interface BranchContextType {
  branch: Branch | null;
  features: BranchFeatures;
  /** True when this branch may operate (active + contract not expired). */
  allowed: boolean;
  reason?: BranchAccess['reason'];
  loading: boolean;
  hasFeature: (key: BranchFeatureKey) => boolean;
  /** Tenant-admin-configured tax + quick-discount presets for this branch. */
  settings: BranchSettings;
  /** Re-fetch settings after the admin edits them. */
  reloadSettings: () => void;
  /** The restaurant's display name (settings, else the branch name). */
  businessName: string;
}

const BranchContext = createContext<BranchContextType | undefined>(undefined);

// How often to re-check contract/suspension while a session is live, so an
// expiry that rolls over mid-shift auto-locks without needing a reload.
const RECHECK_MS = 5 * 60 * 1000;

export function BranchProvider({ children, currentUser }: { children: ReactNode; currentUser: User | null }) {
  const [access, setAccess] = useState<BranchAccess>({ branch: null, allowed: true });
  const [settings, setSettings] = useState<BranchSettings>(DEFAULT_BRANCH_SETTINGS);
  const [loading, setLoading] = useState(false);

  const refresh = useCallback(async (branchId: string) => {
    const a = await BranchController.check(branchId);
    // A failed lookup (internet gone) keeps this branch's last known name and modules.
    setAccess(prev => a.branch || a.reason || prev.branch?.id !== branchId ? a : { ...a, branch: prev.branch });
    setLoading(false);
  }, []);

  const loadSettings = useCallback(async (branchId: string) => {
    setSettings(await SettingsController.getSettings(branchId));
  }, []);

  const reloadSettings = useCallback(() => {
    if (currentUser?.branchId) void loadSettings(currentUser.branchId);
  }, [currentUser?.branchId, loadSettings]);

  useEffect(() => {
    if (!currentUser?.branchId) {
      setAccess({ branch: null, allowed: true });
      setSettings(DEFAULT_BRANCH_SETTINGS);
      return;
    }
    setLoading(true);
    void refresh(currentUser.branchId);
    void loadSettings(currentUser.branchId);
    const t = setInterval(() => { void refresh(currentUser.branchId); }, RECHECK_MS);
    // Back online: check again once the connection has settled, not up to 5 minutes later.
    let soon: ReturnType<typeof setTimeout> | undefined;
    const onOnline = () => { clearTimeout(soon); soon = setTimeout(() => { void refresh(currentUser.branchId); }, 2000); };
    window.addEventListener('online', onOnline);
    return () => { clearInterval(t); clearTimeout(soon); window.removeEventListener('online', onOnline); };
  }, [currentUser?.branchId, refresh, loadSettings]);

  // Features fail open: an unregistered/legacy branch (no row) keeps every
  // module visible, so this never hides features from a single-tenant install
  // that hasn't onboarded onto the branches registry yet. A failed check (internet
  // gone) shows the modules last read on this device, so a switched-off one doesn't come back.
  const features = useMemo(() => branchFeatures(currentUser?.branchId, access.branch), [currentUser?.branchId, access]);
  const knownName = settings.businessName || access.branch?.name;
  const businessName = knownName || 'Restaurant';
  // Non-React code (receipt text, invoice template, fmt) reads these.
  useEffect(() => {
    setCurrency(settings.currency);
    setBranding({ businessName, payTo: settings.payTo, invoiceFrom: settings.invoiceFrom, invoiceAddress: settings.invoiceAddress, logoUrl: settings.logoUrl });
  }, [settings.currency, settings.payTo, settings.invoiceFrom, settings.invoiceAddress, settings.logoUrl, businessName]);
  useEffect(() => { preloadPrintLogo(settings.logoUrl); }, [settings.logoUrl]);
  useEffect(() => { setPictureReceipts(features.pilot); }, [features.pilot]);
  useEffect(() => {
    // Only a till: a kitchen tablet on a TV keeps showing its orders there.
    if (currentUser && permissionsFor(currentUser)?.canProcessPayments && DeviceService.isAuthorized('payment')) startCustomerDisplay();
    setDisplayBrand(knownName, settings.logoUrl);
  }, [currentUser, knownName, settings.logoUrl]);

  const value: BranchContextType = {
    branch: access.branch,
    features,
    allowed: access.allowed,
    reason: access.reason,
    loading,
    hasFeature: (key) => features[key] !== false,
    settings,
    reloadSettings,
    businessName,
  };

  return <BranchContext.Provider value={value}>{children}</BranchContext.Provider>;
}

export function useBranch(): BranchContextType {
  const ctx = useContext(BranchContext);
  if (!ctx) throw new Error('useBranch must be used within BranchProvider');
  return ctx;
}
