import { describe, it, expect, beforeEach, vi } from 'vitest';
import { deviceGate, loginFacts, WEB_ADMIN_ID } from '../deviceGate';

// Like the browser's: stored items are the store's own keys, the methods are not.
const makeStore = () => Object.defineProperties({} as Record<string, any>, {
  getItem: { value(k: string) { return k in this ? this[k] : null; } },
  setItem: { value(k: string, v: string) { this[k] = String(v); } },
  removeItem: { value(k: string) { delete this[k]; } },
});
const LOGIN = 'sb-abcdefghijklmnopqrst-auth-token';
const FLAG = 'smartpos_staff_phone';
let local: Record<string, any>, tab: Record<string, any>;
const reload = vi.fn();
let otherTab: (e: { key: string | null; newValue: string | null }) => void;   // a storage change made in another tab

// The server: what it answers, by the end of the address.
let answers: Record<string, () => Response>;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const login = () => json({ access_token: 'a.b.c', refresh_token: 'r', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: 'u' } });

/** Opens the page: fresh code on the storage as it is. */
async function open() {
  vi.resetModules();
  const { DeviceAuthController } = await import('./DeviceAuthController');
  const { supabase } = await import('../../lib/supabase');
  const { isStaffDevice } = await import('../../lib/platform');
  const session = async () => (await supabase.auth.getSession()).data.session;
  return { device: DeviceAuthController, supabase, isStaffDevice, session };
}

beforeEach(() => {
  local = makeStore(); tab = makeStore();
  reload.mockReset();
  vi.stubGlobal('localStorage', local);
  vi.stubGlobal('sessionStorage', tab);
  vi.stubGlobal('window', { location: { reload }, addEventListener: (name: string, f: any) => { if (name === 'storage') otherTab = f; } });
  vi.stubEnv('VITE_SUPABASE_URL', 'https://abcdefghijklmnopqrst.supabase.co');
  vi.stubEnv('VITE_SUPABASE_ANON_KEY', 'anon-key');
  answers = {
    find_server: () => json([]), token: login, logout: () => json({}),
    is_current_user_super_admin: () => json(false), current_device_branch: () => json('A'), device_tenant_blocked: () => json(false),
  };
  vi.stubGlobal('fetch', vi.fn(async (url: any) => answers[new URL(String(url)).pathname.split('/').pop()!]()));
});

vi.setConfig({ testTimeout: 30_000 });   // each test loads the page's code again

describe('staff phone sign-in', () => {
  it('the ordinary website keeps its login for the tab only, and drops a remembered one at start', async () => {
    local['sb-old-auth-token'] = 'x';
    let page = await open();
    expect(local['sb-old-auth-token']).toBeUndefined();
    expect((await page.device.signIn('a@b.c', 'pw')).success).toBe(true);
    expect(LOGIN in tab).toBe(true);
    expect(LOGIN in local).toBe(false);
    page = await open();
    expect(await page.session()).not.toBeNull();   // same tab, reloaded
    expect(page.isStaffDevice()).toBe(false);
    await page.device.signOut();
    expect(LOGIN in tab).toBe(false);
    expect(reload).not.toHaveBeenCalled();
  });

  it('a staff phone keeps its login after a restart, and is still a staff device', async () => {
    tab[LOGIN] = 'an owner login left in this tab';
    let page = await open();
    expect((await page.device.signIn('a@b.c', 'pw', true)).success).toBe(true);
    expect(LOGIN in tab).toBe(false);
    tab = makeStore(); vi.stubGlobal('sessionStorage', tab);   // app closed
    page = await open();
    expect(await page.session()).not.toBeNull();
    expect(page.isStaffDevice()).toBe(true);
  });

  it('with the setting lost but the login still stored, it is signed out', async () => {
    await (await open()).device.signIn('a@b.c', 'pw', true);
    delete local[FLAG];
    const page = await open();
    expect(await page.session()).toBeNull();
    expect(LOGIN in local).toBe(false);
  });

  it('a failed sign-in and a super-admin login leave neither the setting nor a login', async () => {
    const { device } = await open();
    answers.token = () => json({ code: 'invalid_credentials', message: 'Invalid login credentials' }, 400);
    expect((await device.signIn('a@b.c', 'bad', true)).success).toBe(false);
    expect(FLAG in local).toBe(false);

    answers.token = login;
    answers.is_current_user_super_admin = () => json(true);
    answers.logout = () => { throw new TypeError('Failed to fetch'); };   // even if the server can't be told
    expect((await device.signIn('sa@b.c', 'pw', true)).error).toMatch(/Safari/);
    expect(Object.keys(local)).toEqual([]);
    expect(Object.keys(tab)).toEqual([]);
    expect((await device.signIn('sa@b.c', 'pw')).role).toBe('superadmin');   // as on the website
  });

  it('does not sign in when the setting cannot be saved (it would be the web admin)', async () => {
    const { device } = await open();
    vi.stubGlobal('localStorage', Object.create(local, { setItem: { value: () => { throw new Error('storage full'); } } }));
    expect((await device.signIn('a@b.c', 'pw', true)).success).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('signing the device out clears the setting, the login and the offline PINs, also with no internet', async () => {
    const { device, supabase, session } = await open();
    await device.signIn('a@b.c', 'pw', true);
    local.alnawras_offline_pins = '{}';
    answers.logout = () => { throw new TypeError('Failed to fetch'); };
    await device.signOut();
    expect(Object.keys(local)).toEqual([]);
    expect(reload).toHaveBeenCalledTimes(1);
    // A login that arrives after it, before the page has restarted, is not kept.
    await supabase.auth.signInWithPassword({ email: 'a@b.c', password: 'pw' });
    expect(await session()).toBeNull();
    expect(Object.keys(tab)).toEqual([]);
  });
});

describe('staff phone, other ways in', () => {
  it('a phone already set up for staff keeps no super-admin login, also with no internet for the sign-out', async () => {
    local[FLAG] = '1';
    const { device, session } = await open();
    answers.is_current_user_super_admin = () => json(true);
    answers.logout = () => { throw new TypeError('Failed to fetch'); };
    expect((await device.signIn('sa@b.c', 'pw', true)).success).toBe(false);
    expect(await session()).toBeNull();
    expect(Object.keys(local)).toEqual([FLAG]);   // still a staff phone
  });

  it("signs in on a customer's own server, stays signed in after the restart, and signs out", async () => {
    const own = 'zzzzzzzzzzzzzzzzzzzz';
    answers.find_server = () => json([{ project_url: `https://${own}.supabase.co`, anon_key: 'own-server-anon-key-1' }]);
    let page = await open();
    expect((await page.device.signIn('a@b.c', 'pw', true)).success).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(Object.keys(local).filter(k => k.startsWith('sb-'))).toEqual([`sb-${own}-auth-token`]);
    page = await open();
    expect(await page.session()).not.toBeNull();
    expect(page.isStaffDevice()).toBe(true);
    await page.device.signOut();
    expect(Object.keys(local)).toEqual(['smartpos_server']);
    expect(Object.keys(tab)).toEqual([]);
  });

  it("an owner login left in a tab is dropped, and does not return after the phone is signed out", async () => {
    await (await open()).device.signIn('a@b.c', 'pw');   // owner, in this tab
    local[FLAG] = '1';
    let page = await open();
    expect(await page.session()).toBeNull();
    await page.device.signOut();
    page = await open();
    expect(page.isStaffDevice()).toBe(false);
    expect(await page.session()).toBeNull();
  });

  it("an owner's open tab restarts signed out when the phone is set up for staff in another one", async () => {
    let page = await open();
    await page.device.signIn('a@b.c', 'pw');
    local[FLAG] = '1';
    otherTab({ key: FLAG, newValue: '1' });
    expect(reload).toHaveBeenCalledTimes(1);
    expect(Object.keys(tab)).toEqual([]);
    page = await open();   // no second restart
    await page.session();
    otherTab({ key: FLAG, newValue: '1' });
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('also when that owner signed in after a refused staff sign-in whose sign-out failed', async () => {
    const { device } = await open();
    answers.is_current_user_super_admin = () => json(true);
    answers.logout = () => { throw new TypeError('Failed to fetch'); };
    await device.signIn('sa@b.c', 'pw', true);
    answers.is_current_user_super_admin = () => json(false);
    await device.signIn('a@b.c', 'pw');
    otherTab({ key: FLAG, newValue: '1' });
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('a staff page restarts when another tab signs the phone out or clears the storage', async () => {
    for (const key of [FLAG, null]) {
      reload.mockReset();
      await (await open()).device.signIn('a@b.c', 'pw', true);
      for (const k of Object.keys(local)) delete local[k];
      otherTab({ key, newValue: null });
      expect(reload).toHaveBeenCalledTimes(1);
    }
  });

  it('nothing else restarts a page: a customer page, or an owner when storage is cleared or other keys change', async () => {
    let page = await open();
    await page.session();
    otherTab({ key: FLAG, newValue: '1' });
    otherTab({ key: null, newValue: null });
    page = await open();
    await page.device.signIn('a@b.c', 'pw');
    otherTab({ key: null, newValue: null });
    otherTab({ key: 'alnawras_printers', newValue: '1' });
    expect(reload).not.toHaveBeenCalled();
    expect(await page.session()).not.toBeNull();
  });
});

describe('loginFacts', () => {
  it('is a staff device, with no super-admin, if it was a staff phone before or after asking the server', () => {
    for (const [before, after] of [[true, true], [true, false], [false, true]]) {
      expect(loginFacts(false, before, after, false)).toEqual({ staffDevice: true, refused: false });
      expect(loginFacts(false, before, after, true)).toEqual({ staffDevice: true, refused: true });
    }
  });

  it('leaves the website and the installed app as they are', () => {
    expect(loginFacts(false, false, false, true)).toEqual({ staffDevice: false, refused: false });
    expect(loginFacts(true, false, false, true)).toEqual({ staffDevice: true, refused: false });
  });
});

describe('deviceGate', () => {
  it('never makes a staff device the web admin', () => {
    for (const unlocked of [true, false]) for (const user of ['ali', undefined]) {
      expect(deviceGate(true, unlocked, user)).not.toBe('web-admin');
    }
    expect(deviceGate(true, false, undefined)).toBe('sign-in');
    expect(deviceGate(true, true, undefined)).toBe('pin');
    expect(deviceGate(true, true, 'ali')).toBeNull();
  });

  it('a web admin left from before gets the PIN pad on a staff device, and stays signed in on the website', () => {
    expect(deviceGate(true, true, `${WEB_ADMIN_ID}A`)).toBe('pin');
    expect(deviceGate(false, true, `${WEB_ADMIN_ID}A`)).toBeNull();
  });

  it('the website goes from the sign-in screen to the web admin', () => {
    expect(deviceGate(false, false, `${WEB_ADMIN_ID}A`)).toBe('sign-in');
    expect(deviceGate(false, true, undefined)).toBe('web-admin');
  });
});
