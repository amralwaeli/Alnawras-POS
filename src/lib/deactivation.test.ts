import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const rpc = vi.fn();
let session: any = { user: {} };
vi.mock('./supabase', () => ({ supabase: {
  rpc: (...a: any[]) => rpc(...a),
  auth: { getSession: async () => ({ data: { session } }) },
} }));
import { checkDeactivated, isDeactivated, leaseExpired, markAlive, resumeOfflineCount, isBannedError, DEACTIVATED_MESSAGE, OFFLINE_MESSAGE } from './deactivation';

// Node has no localStorage: a tiny in-memory one.
const mem = new Map<string, string>();
(globalThis as any).localStorage = {
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => { mem.set(k, v); },
  removeItem: (k: string) => { mem.delete(k); },
};
beforeEach(() => { mem.clear(); rpc.mockReset(); session = { user: {} }; });

describe('tenant deactivation flag', () => {
  it("follows the server's answer", async () => {
    rpc.mockResolvedValue({ data: true, error: null });
    expect(await checkDeactivated()).toBe(true);
    expect(isDeactivated()).toBe(true);
    rpc.mockResolvedValue({ data: false, error: null });
    expect(await checkDeactivated()).toBe(false);
    expect(rpc).toHaveBeenCalledWith('device_tenant_blocked');
  });

  it('keeps the last answer when the server cannot be asked', async () => {
    rpc.mockResolvedValue({ data: true, error: null });
    await checkDeactivated();
    rpc.mockResolvedValue({ data: null, error: { message: 'Failed to fetch' } });
    expect(await checkDeactivated()).toBe(true);
    rpc.mockRejectedValue(new TypeError('Failed to fetch'));
    expect(await checkDeactivated()).toBe(true);
    mem.clear();
    expect(await checkDeactivated()).toBe(false);   // never told: not blocked
  });
});

describe('offline lease', () => {
  const H = 60 * 60_000;
  const answer = () => rpc.mockResolvedValue({ data: false, error: null });
  const noAnswer = () => rpc.mockResolvedValue({ data: null, error: { message: 'TypeError: Failed to fetch', code: '' } });
  afterEach(() => vi.useRealTimers());

  it('never locks on launch, nor after sleep and one failed check', async () => {
    vi.useFakeTimers();
    expect(leaseExpired()).toBe(false);                         // nothing stored yet
    answer(); await checkDeactivated();
    vi.setSystemTime(Date.now() + 10 * H);                      // asleep / closed for 10 hours
    noAnswer(); await checkDeactivated();
    expect(leaseExpired()).toBe(false);
  });

  it('locks 3 hours after the first unanswered check, and any answer unlocks', async () => {
    vi.useFakeTimers();
    noAnswer(); await checkDeactivated();
    vi.setSystemTime(Date.now() + 2 * H);
    await checkDeactivated();                                   // still offline: counted from the first failure
    expect(leaseExpired()).toBe(false);
    vi.setSystemTime(Date.now() + H + 1000);
    expect(leaseExpired()).toBe(true);
    rejectOnce(); await checkDeactivated();                     // a thrown fetch is no answer either
    expect(leaseExpired()).toBe(true);
    rpc.mockResolvedValue({ data: null, error: { message: 'function not found', code: 'PGRST202' } });
    await checkDeactivated();                                   // the server answered (even an error)
    expect(leaseExpired()).toBe(false);
  });

  const sleep = (h: number) => { markAlive(); vi.setSystemTime(Date.now() + h * H); resumeOfflineCount(); };

  it('overnight sleep with Wi-Fi down in the morning does not lock; the next answer clears it', async () => {
    vi.useFakeTimers();
    noAnswer(); await checkDeactivated();                       // Wi-Fi dropped last night
    sleep(9);                                                   // overnight
    await checkDeactivated();                                   // morning, still down
    expect(leaseExpired()).toBe(false);
    answer(); await checkDeactivated();
    expect(leaseExpired()).toBe(false);
    expect(localStorage.getItem('smartpos_offline_since')).toBeNull();
  });

  it('3 hours of offline use spread across several sleeps locks', async () => {
    vi.useFakeTimers();
    noAnswer(); await checkDeactivated();
    for (let i = 0; i < 3; i++) {
      vi.setSystemTime(Date.now() + H - 60_000); await checkDeactivated();   // ~1 hour in use
      sleep(5);
    }
    expect(leaseExpired()).toBe(false);                         // 2h57m of use
    vi.setSystemTime(Date.now() + 4 * 60_000); await checkDeactivated();
    expect(leaseExpired()).toBe(true);
  });

  it('a device locked offline stays locked after a wake until the server answers', async () => {
    vi.useFakeTimers();
    noAnswer(); await checkDeactivated();
    vi.setSystemTime(Date.now() + 3 * H + 1000); await checkDeactivated();
    expect(leaseExpired()).toBe(true);
    sleep(8);
    await checkDeactivated();
    expect(leaseExpired()).toBe(true);
    answer(); await checkDeactivated();
    expect(leaseExpired()).toBe(false);
  });

  it('an anonymous answer never clears the switched-off flag', async () => {
    rpc.mockResolvedValue({ data: true, error: null });
    await checkDeactivated();
    session = null;
    rpc.mockResolvedValue({ data: false, error: null });
    expect(await checkDeactivated()).toBe(true);
    expect(leaseExpired()).toBe(false);                         // it still counts as an answer
  });

  it('recovers when the tenant is switched back on', async () => {
    rpc.mockResolvedValue({ data: true, error: null });
    expect(await checkDeactivated()).toBe(true);
    answer();
    expect(await checkDeactivated()).toBe(false);
    expect(isDeactivated()).toBe(false);
  });
  const rejectOnce = () => rpc.mockRejectedValueOnce(new TypeError('Failed to fetch'));
});

describe('sign-in message', () => {
  it('is the exact owner wording, and banned sign-ins are recognised', () => {
    expect(DEACTIVATED_MESSAGE).toBe("You don't have access. Contact the developer.");
    expect(OFFLINE_MESSAGE).toBe('No internet for over 3 hours. Connect to continue.');
    expect(isBannedError({ code: 'user_banned', message: 'User is banned' })).toBe(true);
    expect(isBannedError({ message: 'User is banned' })).toBe(true);
    expect(isBannedError({ code: 'invalid_credentials', message: 'Invalid login credentials' })).toBe(false);
  });
});
