import { describe, it, expect, beforeEach, vi } from 'vitest';

const rpc = vi.fn();
vi.mock('./supabase', () => ({ supabase: { rpc: (...a: any[]) => rpc(...a) } }));
import { checkDeactivated, isDeactivated } from './deactivation';

// Node has no localStorage: a tiny in-memory one.
const mem = new Map<string, string>();
(globalThis as any).localStorage = {
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => { mem.set(k, v); },
  removeItem: (k: string) => { mem.delete(k); },
};
beforeEach(() => { mem.clear(); rpc.mockReset(); });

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
