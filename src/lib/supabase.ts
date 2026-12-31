import { createClient } from '@supabase/supabase-js'
import { isNativeApp, isStaffPhone, setStaffPhone, STAFF_PHONE_KEY } from './platform'
import { getSavedServer } from './serverConfig'

// A one-time customer's device uses their own project (lib/serverConfig); everyone else the build's.
const own = typeof window !== 'undefined' ? getSavedServer() : null
const supabaseUrl = own?.url ?? import.meta.env.VITE_SUPABASE_URL
const supabaseAnonKey = own?.key ?? import.meta.env.VITE_SUPABASE_ANON_KEY

if (!supabaseUrl || !supabaseAnonKey) {
  console.error('[Supabase] Missing env vars. Check VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY in .env and rebuild.')
}

// Website: the branch login is the owner/admin session, so it lasts only while
// this tab is open — a later visitor to the link on the same computer must sign in
// again. The installed app keeps its login (tablets stay signed in between shifts), and so
// does a staff phone (lib/platform), where that login only opens the PIN pad.
const web = typeof window !== 'undefined' && !isNativeApp()
/** Website only: drops the stored logins, without asking the server. */
export const forgetLogins = (from?: Storage) => {
  if (!web) return
  try {
    const s = from ?? localStorage
    for (const k of Object.keys(s)) if (/^sb-.+-auth-token/.test(k)) s.removeItem(k)
  } catch { /* storage blocked: nothing remembered */ }
}
// Drop a login remembered by an older version of the site.
if (web && !isStaffPhone()) forgetLogins()

let restarting = false
/** Whether the login this page uses is a staff phone's; null = no login (a customer page, the sign-in screen). */
let staffLogin: boolean | null = null
// Chosen on each call: "staff phone" is picked on the sign-in screen, when the client already exists.
const store = (k: string) => {
  if (!isStaffPhone()) return sessionStorage
  sessionStorage.removeItem(k)   // no owner login left behind on a staff phone
  return localStorage
}
const webStorage = {
  getItem: (k: string) => {
    const v = store(k).getItem(k)
    if (v) staffLogin ??= isStaffPhone()
    return v
  },
  setItem: (k: string, v: string) => {
    if (restarting) return
    store(k).setItem(k, v)
    staffLogin ??= isStaffPhone()
  },
  removeItem: (k: string) => {
    store(k).removeItem(k)
    if (k.endsWith('-auth-token')) staffLogin = null
  },
}

// Staff phone switched on or off in another tab: a page signed in the other way starts again, signed out
// (an owner's tab would stay administrator). localStorage.clear() comes as key null, new value null.
if (web) window.addEventListener('storage', e => {
  if (e.key !== STAFF_PHONE_KEY && e.key !== null) return
  if (staffLogin === null || staffLogin === (e.newValue === '1')) return
  restarting = true
  forgetLogins(sessionStorage)
  window.location.reload()
})

/** Starts staff-phone mode; false when the phone could not save it. */
export function enterStaffPhone(): boolean {
  staffLogin = null
  setStaffPhone(true)
  return isStaffPhone()
}

/** Ends staff-phone mode and drops its login. `restart`: also reloads the page and saves no login until
 *  then, because a token refresh still on its way would be kept as an owner's login. */
export function leaveStaffPhone(restart = false) {
  restarting = restart
  staffLogin = null
  setStaffPhone(false)
  forgetLogins()
  if (restart) window.location.reload()
}

const authOptions = web ? { auth: { storage: webStorage } } : undefined

export const supabase = createClient(
  supabaseUrl ?? 'https://placeholder.supabase.co',
  supabaseAnonKey ?? 'placeholder-key',
  authOptions
)

/** The project this device talks to (a one-time customer's own, or the main one). */
export const currentServerUrl: string = supabaseUrl ?? ''

/** A client for another project that keeps its sign-in where `supabase` would (used to sign in
 *  on a one-time customer's server before switching to it). */
export const clientFor = (url: string, key: string) => createClient(url, key, authOptions)

/** The main SmartPos project, for the email → server lookup (no sign-in kept). */
export const mainServer = own
  ? createClient(import.meta.env.VITE_SUPABASE_URL ?? 'https://placeholder.supabase.co', import.meta.env.VITE_SUPABASE_ANON_KEY ?? 'placeholder-key',
      { auth: { persistSession: false, autoRefreshToken: false } })
  : supabase
