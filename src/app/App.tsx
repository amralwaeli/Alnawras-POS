import { useEffect, useState } from 'react';
import { RouterProvider } from 'react-router';
import { POSProvider, usePOS } from './context/POSContext';
import { DeviceAuthProvider, useDeviceAuth } from './context/DeviceAuthContext';
import { router } from './routes';
import { LoginView, DeviceLoginView } from './modules/auth';
import { AlertOverlay } from './components/AlertOverlay';
import { isNativeApp } from '../lib/platform';
import { startPrintStation, stopPrintStation } from './services/PrintStation';
import { User } from './models/types';
import { Toaster } from 'sonner';
import { ShieldAlert } from 'lucide-react';
import { DEACTIVATED_MESSAGE, OFFLINE_MESSAGE } from '../lib/deactivation';

// Routes that bypass the staff PIN login: customer QR/pickup pages, and the
// super-admin panel (which uses its own separate Supabase Auth login).
// '#/table/' is NOT public: it is the staff "Add Items" page and wrote orders with no token.
const PUBLIC_HASH_PREFIXES = ['#/order/', '#/pickup/', '#/superadmin', '#/set-password'];

function isPublicRoute(): boolean {
  return PUBLIC_HASH_PREFIXES.some(prefix => window.location.hash.startsWith(prefix));
}

/** On the website, the branch email+password IS the tenant's admin login, so a
 *  successful device sign-in becomes an admin session directly (no PIN pad). */
function makeDeviceAdmin(branchId: string): User {
  return {
    id: `web-admin-${branchId}`,
    name: 'Administrator',
    employmentNumber: '',
    role: 'admin',
    pin: '',
    email: '',
    status: 'active',
    branchId,
    createdAt: new Date(),
  };
}

function NeutralLoader() {
  return (
    <div style={{
      height: '100vh', display: 'flex', alignItems: 'center',
      justifyContent: 'center', background: '#f8fafc',
    }}>
      <div style={{ textAlign: 'center' }}>
        <div style={{
          width: 40, height: 40, border: '3px solid #f59e0b',
          borderTopColor: 'transparent', borderRadius: '50%',
          animation: 'spin 0.8s linear infinite', margin: '0 auto 12px',
        }} />
        <style>{`@keyframes spin { to { transform: rotate(360deg); } }`}</style>
        <p style={{ color: '#64748b', fontSize: 14, fontWeight: 600 }}>Loading…</p>
      </div>
    </div>
  );
}

/** SmartPos switched this tenant off, or the device has been offline for 3 hours: nothing behind
 *  it is usable until the server says otherwise (queued orders are kept). */
function DeactivatedView({ offline, onSignOut, onRetry }: { offline: boolean; onSignOut: () => void; onRetry: () => void }) {
  return (
    <div className="min-h-dvh flex items-center justify-center bg-[#0B0E14] p-4">
      <div role="alert" className="w-full max-w-sm bg-[#161B22] border border-gray-800 rounded-2xl p-6 text-center space-y-4">
        <ShieldAlert className="size-10 text-orange-500 mx-auto" aria-hidden />
        <h1 className="text-lg font-black text-white">{offline ? OFFLINE_MESSAGE : DEACTIVATED_MESSAGE}</h1>
        {/* Offline only: signing out would wipe the offline PINs, so it just asks the server again. */}
        <button onClick={offline ? onRetry : onSignOut} className="w-full min-h-11 rounded-xl border border-gray-700 text-gray-300 text-sm">
          {offline ? 'Try again' : 'Sign out'}
        </button>
      </div>
    </div>
  );
}

function AppContent() {
  const { currentUser, authLoading, setCurrentUser } = usePOS();
  const { loading: deviceLoading, deviceUnlocked, deviceBranchId, isSuperAdmin, deactivated, offlineTooLong, signOutDevice, recheck } = useDeviceAuth();
  // The customer display keeps showing while offline; a switched-off tenant is locked everywhere.
  const locked = deactivated || (offlineTooLong && !window.location.hash.startsWith('#/customer-monitor'));
  const [, bumpOnHashChange] = useState(0);

  // Re-render on hash changes so a programmatic redirect (e.g. to the super-admin
  // panel below) re-evaluates the public-route check.
  useEffect(() => {
    const onHash = () => bumpOnHashChange(n => n + 1);
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  // Locked: sign the staff out, which stops live updates (the print station stops with the branch).
  useEffect(() => { if (locked) setCurrentUser(null); }, [locked, setCurrentUser]);

  // The cashier tablet with "Print station" on prints every order, also while
  // the PIN pad is showing (it only needs the branch sign-in).
  useEffect(() => {
    if (!deviceUnlocked || !deviceBranchId) return;
    startPrintStation(deviceBranchId);
    return stopPrintStation;
  }, [deviceUnlocked, deviceBranchId]);

  // WEB: the branch email+password is the tenant admin — once the branch session
  // is present, log straight in as admin (the website never shows the PIN pad),
  // and land on the admin dashboard rather than a leftover staff-kiosk route
  // (#/check-in / #/fingerprint-checkin only belong in the installed app).
  useEffect(() => {
    if (isNativeApp()) return;
    if (currentUser || !deviceUnlocked || !deviceBranchId) return;
    setCurrentUser(makeDeviceAdmin(deviceBranchId));
    const hash = window.location.hash;
    if (hash.startsWith('#/check-in') || hash.startsWith('#/fingerprint-checkin')) {
      window.location.hash = '#/';
    }
  }, [currentUser, deviceUnlocked, deviceBranchId, setCurrentUser]);

  // A signed-in super-admin belongs in the super-admin panel — send them there
  // from wherever they land (they log in from the same email+password screen).
  useEffect(() => {
    if (isSuperAdmin && !isPublicRoute()) window.location.hash = '#/superadmin';
  }, [isSuperAdmin]);

  const publicRoute = isPublicRoute();

  // While auth is initializing, show a neutral loader (prevents a login flash
  // when a customer scans a QR).
  if (authLoading) return <NeutralLoader />;

  // Customer QR/pickup pages, the super-admin panel, and set-password bypass the
  // staff gates entirely.
  if (!publicRoute) {
    if (deviceLoading) return <NeutralLoader />;
    if (locked) return <DeactivatedView offline={!deactivated} onSignOut={() => void signOutDevice()} onRetry={() => void recheck()} />;

    // A super-admin session is being redirected to the panel (effect above).
    if (isSuperAdmin) return <NeutralLoader />;

    if (!isNativeApp()) {
      // WEBSITE: email + password is the default front door — no PIN here, and
      // it's always shown until a branch session exists (super-admins log in here too).
      if (!deviceUnlocked) return <DeviceLoginView />;
      if (!currentUser) return <NeutralLoader />; // the web-admin effect is signing in
    } else {
      // INSTALLED APP: branch email+password (dormant until provisioned) then PIN.
      // Always required: with row-level security every staff request needs the branch session.
      if (!deviceUnlocked) return <DeviceLoginView />;
      if (!currentUser) return <LoginView onLoginSuccess={() => {}} />;
    }
  }

  return <RouterProvider router={router} />;
}

export default function App() {
  return (
    <DeviceAuthProvider>
      <POSProvider>
        <AppContent />
        <AlertOverlay />
        {/* Every toast() in the app renders through this — without it they are all silent. */}
        <Toaster position="top-center" richColors closeButton />
      </POSProvider>
    </DeviceAuthProvider>
  );
}
