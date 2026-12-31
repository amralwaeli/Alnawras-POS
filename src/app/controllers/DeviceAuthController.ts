import { isAuthRetryableFetchError, type Session } from '@supabase/supabase-js';
import { supabase, mainServer, currentServerUrl, clientFor, enterStaffPhone, leaveStaffPhone, forgetLogins } from '../../lib/supabase';
import { switchServer } from '../../lib/serverConfig';
import { projectRef } from '../../lib/license';
import { isStaffDevice, isStaffPhone } from '../../lib/platform';
import { clearOfflinePins } from '../../lib/offlinePins';
import { checkDeactivated, forgetDeactivated, isDeactivated, isBannedError, DEACTIVATED_MESSAGE } from '../../lib/deactivation';

/**
 * DeviceAuthController — the branch/terminal login layer.
 *
 * A device signs in ONCE with a branch email+password (a real Supabase Auth
 * account, separate from staff PINs). That session persists on the device until
 * an admin signs it out; staff then PIN in on top of it. This is the front half
 * of the multi-tenant auth model — it establishes the real session that the
 * later RLS step (1D) keys tenant isolation on. See migration 0024.
 *
 * The whole layer is DORMANT until at least one branch device account is
 * provisioned: `isRequired()` returns false (or fails open on any error, e.g.
 * the migration not yet applied), and the app skips the gate entirely.
 */
// Last branch this device was confirmed for. Only a UI hint for when the
// network is down — the database still checks every request.
const BRANCH_KEY = 'alnawras_device_branch';
const lastBranch = () => { try { return localStorage.getItem(BRANCH_KEY); } catch { return null; } };
const rememberBranch = (b: string) => { try { localStorage.setItem(BRANCH_KEY, b); } catch { /* ignore */ } };
// Leaving the branch also forgets every offline staff PIN kept on this device.
const forgetBranch = () => { try { localStorage.removeItem(BRANCH_KEY); } catch { /* ignore */ } clearOfflinePins(); };

export class DeviceAuthController {
  static forgetBranch = forgetBranch;

  /** Signs a login out that may not be used here, also when the server can't be told. */
  static async refuseLogin(): Promise<void> {
    await supabase.auth.signOut({ scope: 'local' });
    forgetLogins();
  }

  /** signInBranch, on a phone staff will share when `staffPhone`: set before the login is saved, so it
   *  is never kept as an owner's, and undone if the sign-in fails. */
  static async signIn(email: string, password: string, staffPhone = false): ReturnType<typeof DeviceAuthController.signInBranch> {
    const undo = staffPhone && !isStaffPhone();
    if (undo && !enterStaffPhone()) return { success: false, error: 'This device could not save the setting.' };
    let ok = false;
    try {
      const res = await DeviceAuthController.signInBranch(email, password);
      ok = res.success;
      return res;
    } finally {
      // A switched-off tenant may stay signed in, behind the block screen (see signInBranch).
      if (undo && !ok && !isDeactivated()) leaveStaffPhone();
    }
  }

  /** Sign the device into a branch account. Rejects any Supabase account that
   *  isn't a registered device login (e.g. a super-admin), signing it back out
   *  so a stray session can't half-unlock the device. */
  private static async signInBranch(email: string, password: string): Promise<{ success: boolean; role?: 'superadmin' | 'branch'; error?: string }> {
    // A one-time customer's email lives on their own server: sign in there, then switch to it.
    // (If the lookup can't be made, e.g. offline, sign in on the current server as before.)
    const { data: found } = await mainServer.rpc('find_server', { p_email: email.trim() }).then(r => r, () => ({ data: null }));
    const target = Array.isArray(found) ? found[0] : null;
    if (target?.project_url && target.project_url !== currentServerUrl) {
      const there = clientFor(target.project_url, target.anon_key);
      const { error: err } = await there.auth.signInWithPassword({ email: email.trim(), password });
      if (err) return { success: false, error: isBannedError(err) ? DEACTIVATED_MESSAGE : err.message };
      const res = switchServer({ url: target.project_url, key: target.anon_key }, projectRef(target.project_url));
      if (!res.ok) { await there.auth.signOut({ scope: 'local' }); return { success: false, error: res.error }; }
      window.location.reload();   // start again on the customer's server, already signed in
      return { success: true, role: 'branch' };
    }

    const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
    // A switched-off tenant's logins are banned in Supabase Auth (0082).
    if (error) return { success: false, error: isBannedError(error) ? DEACTIVATED_MESSAGE : error.message };

    // Super-admins log in from the same screen and are routed to the panel.
    const { data: isSA } = await supabase.rpc('is_current_user_super_admin');
    if (isSA === true) {
      if (!isStaffPhone()) return { success: true, role: 'superadmin' };
      await DeviceAuthController.refuseLogin();
      return { success: false, error: "This login can't be used on a staff phone. Use it in Safari instead." };
    }

    // Otherwise the account must be a branch/tenant login.
    const branchId = await DeviceAuthController.getDeviceBranch();
    if (branchId) return { success: true, role: 'branch' };
    // Normally a switched-off tenant's login is banned and fails above. If the ban could not be
    // applied (0082 logs a warning), the database still refuses it: kept signed in, the app shows
    // the block screen and resumes by itself once the tenant is switched back on.
    if (await checkDeactivated()) return { success: false, error: DEACTIVATED_MESSAGE };

    await DeviceAuthController.refuseLogin();
    return { success: false, error: 'This account is not set up to log in here.' };
  }

  /** Sign the device out of its branch account (admin action). */
  static async signOut(): Promise<void> {
    // 'local': the default ('global') would revoke the branch login on EVERY tablet
    // and the website at their next token refresh, because they share one account.
    await supabase.auth.signOut({ scope: 'local' });
    forgetBranch();
    forgetDeactivated();
    if (isStaffPhone()) leaveStaffPhone(true);
  }

  /** Is the device-login gate active (has any branch device account been set up)?
   *  Fails OPEN (false = dormant) so a missing migration / RPC never blocks the
   *  app — the gate simply stays off until it's genuinely provisioned. */
  static async isRequired(): Promise<boolean> {
    const { data, error } = await supabase.rpc('device_login_required');
    if (error) return false;
    return data === true;
  }

  /** The session, and whether a staff device is signed in but offline: its token expired and could not be
   *  refreshed for lack of network (the stored session is kept). Staff devices only — on the website no
   *  session means signed out (it would be admin). */
  static async session(): Promise<{ session: Session | null; offline: boolean }> {
    const { data, error } = await supabase.auth.getSession();
    const offline = !data.session && isStaffDevice() && !!lastBranch()
      && (!navigator.onLine || isAuthRetryableFetchError(error));
    return { session: data.session, offline };
  }

  /** The branch id for the currently signed-in device account, or null if the
   *  current session isn't a registered device login (no session / super-admin). */
  static async getDeviceBranch(): Promise<string | null> {
    const { session, offline } = await DeviceAuthController.session();
    if (!session) return offline ? lastBranch() : (forgetBranch(), null);
    const { data, error } = await supabase.rpc('current_device_branch');
    // A network/server hiccup is not an answer: keep the tablet usable.
    if (error) return lastBranch();
    const branch = typeof data === 'string' && data.length > 0 ? data : null;
    if (branch) rememberBranch(branch); else forgetBranch();
    return branch;
  }
}
