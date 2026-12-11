import { supabase } from './supabase';

/** Shown when SmartPos has switched this tenant off (migration 0082). */
export const DEACTIVATED_MESSAGE = 'This account has been deactivated. Contact SmartPos support.';
const KEY = 'smartpos_deactivated';

/** The server's last answer, kept so a switched-off device stays blocked when it starts offline. */
export function isDeactivated(): boolean {
  try { return localStorage.getItem(KEY) === '1'; } catch { return false; }
}

/** Asks the server whether this device's tenant is switched off. No answer (offline, or the
 *  server without 0082) keeps the last one. */
export async function checkDeactivated(): Promise<boolean> {
  try {
    const { data, error } = await supabase.rpc('device_tenant_blocked');
    if (!error) {
      if (data === true) localStorage.setItem(KEY, '1'); else localStorage.removeItem(KEY);
    }
  } catch { /* offline or storage blocked: keep the last answer */ }
  return isDeactivated();
}
