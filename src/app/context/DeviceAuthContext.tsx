import { createContext, useContext, useEffect, useState, useCallback, useRef, ReactNode } from 'react';
import { supabase } from '../../lib/supabase';
import { DeviceAuthController } from '../controllers/DeviceAuthController';
import { isNativeApp, isStaffDevice, isStaffPhone } from '../../lib/platform';
import { loginFacts } from '../deviceGate';
import { checkDeactivated, forgetDeactivated, leaseExpired, markAlive, resumeOfflineCount } from '../../lib/deactivation';

interface DeviceAuthContextType {
  /** True while the initial session check is in flight. */
  loading: boolean;
  /** True once >=1 branch device account exists (used by the installed app only). */
  deviceGateRequired: boolean;
  /** True when a valid branch session is present on this device. */
  deviceUnlocked: boolean;
  /** The branch id this device is bound to (null if not unlocked). */
  deviceBranchId: string | null;
  /** True when that session was opened on a staff device (the app, a staff phone): PIN pad, never the web admin. */
  staffDevice: boolean;
  /** True when the current session belongs to a super-admin. */
  isSuperAdmin: boolean;
  /** True when SmartPos has switched this login's branch or organization off (0082). */
  deactivated: boolean;
  /** True when this signed-in device has not reached the server for 3 hours. */
  offlineTooLong: boolean;
  signInDevice: (email: string, password: string, staffPhone?: boolean) => Promise<{ success: boolean; role?: 'superadmin' | 'branch'; error?: string }>;
  signOutDevice: () => Promise<void>;
  /** Asks the server again (the offline lock's "Try again"). */
  recheck: () => Promise<void>;
}

const DeviceAuthContext = createContext<DeviceAuthContextType | undefined>(undefined);

export function DeviceAuthProvider({ children }: { children: ReactNode }) {
  const [loading, setLoading] = useState(true);
  const [deviceGateRequired, setDeviceGateRequired] = useState(false);
  const [deviceBranchId, setDeviceBranchId] = useState<string | null>(null);
  const [staffDevice, setStaffDevice] = useState(isStaffDevice);
  const [isSuperAdmin, setIsSuperAdmin] = useState(false);
  const [deactivated, setDeactivated] = useState(false);
  const deactivatedRef = useRef(false);
  deactivatedRef.current = deactivated;
  const [offlineTooLong, setOfflineTooLong] = useState(false);
  const offlineRef = useRef(false);
  offlineRef.current = offlineTooLong;
  const superAdminRef = useRef(false);
  superAdminRef.current = isSuperAdmin;
  const branchRef = useRef<string | null>(null);
  branchRef.current = deviceBranchId;

  // Re-derive session facts on load and on any auth change (sign-in/out here,
  // token refresh, or a sign-out in another tab). Skips the per-session RPCs
  // when there's no session (customer / logged-out) to keep public pages light.
  const evaluate = useCallback(async () => {
    const phoneAtStart = isStaffPhone();
    const required = await DeviceAuthController.isRequired();
    const { session, offline } = await DeviceAuthController.session();
    const signedOut = () => {
      // A staff phone whose login was ended (ban, revoked) must not open offline either.
      if (phoneAtStart) DeviceAuthController.forgetBranch();
      setDeviceGateRequired(required);
      setDeviceBranchId(null);
      setIsSuperAdmin(false);
      // Signed out (a ban also ends the sessions): the sign-in screen, which says so if still banned.
      forgetDeactivated();
      setDeactivated(false);
      setOfflineTooLong(false);
      setLoading(false);
    };
    if (!session && !offline) return signedOut();
    const [branchId, saRes, off] = await Promise.all([
      DeviceAuthController.getDeviceBranch(),
      supabase.rpc('is_current_user_super_admin'),
      checkDeactivated(),
    ]);
    const facts = loginFacts(isNativeApp(), phoneAtStart, isStaffPhone(), saRes.data === true);
    if (facts.refused) {
      await DeviceAuthController.refuseLogin();
      if (window.location.hash.startsWith('#/superadmin')) window.location.hash = '#/';
      return signedOut();
    }
    setDeviceGateRequired(required);
    setDeviceBranchId(branchId);
    setStaffDevice(facts.staffDevice);
    setIsSuperAdmin(saRes.data === true);
    setDeactivated(off);
    setOfflineTooLong(leaseExpired());
    setLoading(false);
  }, []);

  useEffect(() => {
    resumeOfflineCount();   // launch: time closed is not offline use
    void evaluate();
    const { data: sub } = supabase.auth.onAuthStateChange(() => { void evaluate(); });
    // Re-check when the network comes back (an offline launch used the last known branch).
    const onOnline = () => { void evaluate(); };
    window.addEventListener('online', onOnline);
    // Hidden: remember when. Back on the screen: time asleep is skipped, then the server is asked
    // before the offline lock is decided (a device locked offline stays locked until it answers).
    const onVisible = () => {
      if (document.visibilityState === 'hidden') { markAlive(); return; }
      resumeOfflineCount();
      void evaluate();
    };
    document.addEventListener('visibilitychange', onVisible);
    // A tenant switched off (or back on) by SmartPos is noticed within a minute; the database
    // already refuses its requests from the moment it is switched off.
    const poll = setInterval(async () => {
      if (superAdminRef.current || document.hidden) return;   // the panel is never blocked; a hidden tab waits
      if (!branchRef.current && !deactivatedRef.current) return;   // only a signed-in device
      if ((await checkDeactivated()) !== deactivatedRef.current || leaseExpired() !== offlineRef.current) void evaluate();
    }, 60_000);
    return () => { sub.subscription.unsubscribe(); window.removeEventListener('online', onOnline); document.removeEventListener('visibilitychange', onVisible); clearInterval(poll); };
  }, [evaluate]);

  const signInDevice = useCallback(async (email: string, password: string, staffPhone?: boolean) => {
    const res = await DeviceAuthController.signIn(email, password, staffPhone);
    if (res.success) await evaluate();
    return res;
  }, [evaluate]);

  const signOutDevice = useCallback(async () => {
    await DeviceAuthController.signOut();
    await evaluate();
  }, [evaluate]);

  const value: DeviceAuthContextType = {
    loading,
    deviceGateRequired,
    deviceUnlocked: !!deviceBranchId,
    deviceBranchId,
    staffDevice,
    isSuperAdmin,
    deactivated,
    offlineTooLong,
    signInDevice,
    signOutDevice,
    recheck: evaluate,
  };

  return <DeviceAuthContext.Provider value={value}>{children}</DeviceAuthContext.Provider>;
}

export function useDeviceAuth(): DeviceAuthContextType {
  const ctx = useContext(DeviceAuthContext);
  if (!ctx) throw new Error('useDeviceAuth must be used within DeviceAuthProvider');
  return ctx;
}
