import { supabase } from './supabase';

/** Shown when SmartPos has switched this tenant off (migration 0082), and on its sign-in. */
export const DEACTIVATED_MESSAGE = "You don't have access. Contact the developer.";
/** Shown when the lock is only from being offline too long. */
export const OFFLINE_MESSAGE = 'No internet for over 3 hours. Connect to continue.';
const KEY = 'smartpos_deactivated';
const OFFLINE_KEY = 'smartpos_offline_since';
const ALIVE_KEY = 'smartpos_alive_at';
/** How long a signed-in device keeps working without an answer from the server. */
export const LEASE_MS = 3 * 60 * 60_000;

/** The server's last answer, kept so a switched-off device stays blocked when it starts offline. */
export function isDeactivated(): boolean {
  try { return localStorage.getItem(KEY) === '1'; } catch { return false; }
}

/** Forgets the answer (signed out: the next sign-in asks again). */
export function forgetDeactivated() {
  try { localStorage.removeItem(KEY); } catch { /* ignore */ }
}

/** True once the app has been USED for 3 hours since the first check the server did not answer (the
 *  app then locks until it answers). Time asleep or closed is skipped (resumeOfflineCount).
 *  shortcut: uses the device clock, so setting it back extends the lease; the server still refuses a switched-off tenant. */
export function leaseExpired(now = Date.now()): boolean {
  try {
    const since = Number(localStorage.getItem(OFFLINE_KEY));
    return !!since && now - since > LEASE_MS;
  } catch { return false; }
}

/** The app is on the screen now (each check, and when it is hidden). */
export function markAlive(now = Date.now()) {
  try { localStorage.setItem(ALIVE_KEY, String(now)); } catch { /* ignore */ }
}

/** At launch and when the app comes back to the screen: the time since it was last alive (asleep,
 *  hidden, closed) is not offline use, so the offline count moves forward by it. */
export function resumeOfflineCount(now = Date.now()) {
  try {
    const since = Number(localStorage.getItem(OFFLINE_KEY));
    const alive = Number(localStorage.getItem(ALIVE_KEY));
    if (since && alive && now > alive) localStorage.setItem(OFFLINE_KEY, String(since + (now - alive)));
  } catch { /* ignore */ }
  markAlive(now);
}

function noteAnswer(answered: boolean) {
  try {
    if (answered) localStorage.removeItem(OFFLINE_KEY);
    else if (!localStorage.getItem(OFFLINE_KEY)) localStorage.setItem(OFFLINE_KEY, String(Date.now()));
  } catch { /* storage blocked */ }
}

/** Asks the server whether this device's tenant is switched off. Any answer from the server ends
 *  the offline count; no answer starts it (if not started) and keeps the last answer. */
export async function checkDeactivated(): Promise<boolean> {
  if (typeof document === 'undefined' || document.visibilityState !== 'hidden') markAlive();
  try {
    const [{ data: sess }, { data, error }] = await Promise.all([
      supabase.auth.getSession(), supabase.rpc('device_tenant_blocked')]);
    // A failed fetch has no code; anything the server says (even an error) has one.
    noteAnswer(!error || !!(error as any).code);
    // Only a signed-in answer counts: anonymously the server always says "not blocked".
    if (!error && sess.session) {
      if (data === true) localStorage.setItem(KEY, '1'); else localStorage.removeItem(KEY);
    }
  } catch { noteAnswer(false); }
  return isDeactivated();
}

/** Supabase Auth refused the sign-in because the login is banned (a switched-off tenant, 0082). */
export const isBannedError = (e: any) => e?.code === 'user_banned' || /banned/i.test(String(e?.message ?? ''));
