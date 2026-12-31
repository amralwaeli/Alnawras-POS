/** The modules a till shows when the branch check fails: the last ones read on this device, for this branch only. */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ALL_FEATURES_ON } from '../models/types';

let answer: any;
vi.mock('../../lib/supabase', () => {
  const q: any = { select: () => q, eq: () => q, maybeSingle: async () => answer };
  return { supabase: { from: () => q } };
});
const { BranchController, branchFeatures } = await import('./BranchController');

const store = new Map<string, string>();
const row = (enabled_features: object, more = {}) => ({ data: { id: 'b1', org_id: 'o', name: 'B', status: 'active', enabled_features, ...more }, error: null });
const failed = { data: null, error: { message: 'Failed to fetch' } };
/** What a till on `id` shows after a check that answers `a`. */
const shown = async (a: any, id = 'b1') => { answer = a; return branchFeatures(id, (await BranchController.check(id)).branch); };

beforeEach(() => {
  store.clear();
  vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } });
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('modules after a failed branch check', () => {
  it('are the last ones read on this device, also before the first check answers', async () => {
    await shown(row({ cardPayments: false }));
    expect(await shown(failed)).toEqual({ ...ALL_FEATURES_ON, cardPayments: false });
    expect(branchFeatures('b1', null).cardPayments).toBe(false);
  });
  it('keep a module that is off by default but switched on for this branch', async () => {
    await shown(row({ dynamicQr: true, pilot: true }));
    expect(await shown(failed)).toEqual({ ...ALL_FEATURES_ON, dynamicQr: true, pilot: true });
  });
  it('are never those of another branch', async () => {
    answer = row({ cardPayments: false });
    const other = (await BranchController.check('b1')).branch;
    expect(await shown(failed, 'b2')).toEqual(ALL_FEATURES_ON);
    expect(branchFeatures('b2', other)).toEqual(ALL_FEATURES_ON);
  });
  it('are all on without a usable copy', async () => {
    expect(await shown(failed)).toEqual(ALL_FEATURES_ON);
    await shown(row({ cardPayments: false }));
    const [key] = [...store.keys()];
    for (const bad of ['{oops', 'null', '[]', '"x"', '{"cardPayments":"false","other":false}']) {
      store.set(key, bad);
      expect(await shown(failed)).toEqual(ALL_FEATURES_ON);
    }
  });
  it('a successful check always wins and replaces the copy', async () => {
    await shown(row({ cardPayments: false }));
    expect((await shown(row({ kitchen: false }))).cardPayments).toBe(true);
    expect(await shown(failed)).toEqual({ ...ALL_FEATURES_ON, kitchen: false });
  });
  it('never decides whether the branch may operate', async () => {
    answer = row({ cardPayments: false }, { status: 'suspended' });
    expect(await BranchController.check('b1')).toMatchObject({ allowed: false, reason: 'suspended' });
    answer = failed;
    expect(await BranchController.check('b1')).toEqual({ branch: null, allowed: true });
  });
});
