import { Capacitor } from '@capacitor/core';

/**
 * True when the app is running inside the installed native shell (the Android
 * APK / Capacitor WebView), false when it's opened in a plain web browser.
 *
 * Used to split the login flow: the website (browser) signs in with the branch
 * email+password and goes straight to the tenant admin dashboard, while the
 * installed app uses that same email+password to bind the device and then asks
 * staff for their PIN. Falls back to `false` (browser behaviour) if the
 * Capacitor bridge isn't present for any reason.
 */
export function isNativeApp(): boolean {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

export const STAFF_PHONE_KEY = 'smartpos_staff_phone';

/** An iPhone/iPad using the website as the app does: signed in once to the branch, then a PIN per person. */
export function isStaffPhone(): boolean {
  try { return !isNativeApp() && localStorage.getItem(STAFF_PHONE_KEY) === '1'; } catch { return false; }
}

export function setStaffPhone(on: boolean) {
  try { on ? localStorage.setItem(STAFF_PHONE_KEY, '1') : localStorage.removeItem(STAFF_PHONE_KEY); } catch { /* storage blocked */ }
}

/** A device bound to a branch, where staff sign in with their PIN (never the web admin). */
export const isStaffDevice = () => isNativeApp() || isStaffPhone();

// Only Safari's engine has navigator.standalone; touch points leave a Mac out.
const iosStandalone = (): boolean | undefined =>
  !isNativeApp() && navigator.maxTouchPoints > 0 ? (navigator as any).standalone : undefined;
/** Opened from the icon on an iPhone/iPad home screen. */
export const onIosHomeScreen = () => iosStandalone() === true;
/** An iPhone/iPad browser tab. */
export const inIosBrowser = () => iosStandalone() === false;
