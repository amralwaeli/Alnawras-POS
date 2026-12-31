/** The website's administrator (App.tsx makeDeviceAdmin): this, then the branch id. */
export const WEB_ADMIN_ID = 'web-admin-';

/** What stands in front of the staff screens. Only an ordinary website login becomes the web admin:
 *  on a staff device (the installed app, a staff phone) the branch login opens the PIN pad, also over a web admin left from before. */
export function deviceGate(staffDevice: boolean, unlocked: boolean, userId: string | undefined): 'sign-in' | 'pin' | 'web-admin' | null {
  if (!unlocked) return 'sign-in';
  if (userId && !(staffDevice && userId.startsWith(WEB_ADMIN_ID))) return null;
  return staffDevice ? 'pin' : 'web-admin';
}

/** What a login may do on this device. Staff phone read before and after the server was asked: changed or
 *  lost meanwhile, it still counts as one. There a super-admin login is refused (it would stay signed in). */
export function loginFacts(native: boolean, phoneBefore: boolean, phoneAfter: boolean, superAdmin: boolean) {
  const phone = phoneBefore || phoneAfter;
  return { staffDevice: native || phone, refused: phone && superAdmin };
}
