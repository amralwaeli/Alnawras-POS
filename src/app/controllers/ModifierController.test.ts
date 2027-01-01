/** Saving a modifier group: on a pilot branch an option keeps its id while its name stays, elsewhere as released. */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createFakeDb } from '../../test/fakeSupabase';

const h = vi.hoisted(() => ({ db: null as any }));
vi.mock('../../lib/supabase', () => ({ supabase: { from: (t: string) => h.db.client.from(t) } }));

import { ModifierController } from './ModifierController';

const opt = (id: string, name: string, group_id = 'g1') => ({ id, name, group_id, add_on_price: 1, created_at: '2026-01-01' });
const save = (options: [string, number][], keep?: boolean) => ModifierController.updateGroup('g1', {
  name: 'Size', type: 'single', branchId: 'b1', productIds: [], options: options.map(([name, addOnPrice]) => ({ name, addOnPrice, isDefault: false })),
}, keep);
const saved = () => h.db.tables.modifier_options.filter((o: any) => o.group_id === 'g1');
const writes = () => h.db.writes().filter((l: any) => l.table === 'modifier_options').map((l: any) => l.op);

beforeEach(() => {
  h.db = createFakeDb({
    modifier_groups: [{ id: 'g1', name: 'Size', type: 'single', branch_id: 'b1' }],
    modifier_options: [opt('s', 'Small'), opt('l', ' Large '), opt('other', 'Small', 'g2')],
  });
});

describe('updateGroup, pilot on', () => {
  it('the same name keeps its id with the new price, in any row; the rest of its row stays', async () => {
    expect((await save([['Large', 5], ['Small ', 2]], true)).success).toBe(true);
    expect(saved()).toEqual([
      expect.objectContaining({ id: 's', name: 'Small', add_on_price: 2, display_order: 1, created_at: '2026-01-01' }),
      expect.objectContaining({ id: 'l', name: 'Large', add_on_price: 5, display_order: 0, created_at: '2026-01-01' }),
    ]);
  });

  it('a renamed option gets a new id, a removed one goes, and other groups are not touched', async () => {
    await save([['Medium', 1]], true);
    expect(saved()).toHaveLength(1);
    expect(['s', 'l', 'other']).not.toContain(saved()[0].id);
    expect(h.db.tables.modifier_options.some((o: any) => o.id === 'other')).toBe(true);
    expect(writes()).toEqual(['upsert', 'delete']);        // never a moment without options
  });

  it('two options with one name do not share an id', async () => {
    await save([['Small', 1], ['Small', 2]], true);
    expect(saved().map((o: any) => o.add_on_price)).toEqual([1, 2]);
    expect(saved()[0].id).toBe('s');
    expect(saved()[1].id).not.toBe('s');
  });

  it.each(['select', 'upsert', 'delete'] as const)('a failed %s is reported', async op => {
    h.db.failOn('modifier_options', op, 'no');
    expect(await save([['Small', 1]], true)).toEqual({ success: false, error: 'no' });
  });
});

it('pilot off: every option is deleted and inserted with a new id, as released', async () => {
  expect((await save([['Small', 2]])).success).toBe(true);
  expect(writes()).toEqual(['delete', 'insert']);
  expect(saved()).toHaveLength(1);
  expect(saved()[0].id).not.toBe('s');
});
