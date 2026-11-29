/** Executes 0066 on a real Postgres (see testdb.ts). */
import { describe, it, expect, beforeAll } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { makeDb, as, one } from './testdb';

const DEV_A = '11111111-1111-1111-1111-111111111111';
let db: PGlite;
const send = (items: any[]) => as(db, 'authenticated', DEV_A, async () => (await db.query<any>(
  `SELECT * FROM public.submit_order_items('o1', 'A', 'w1', 'Hameed', $1::jsonb)`, [JSON.stringify(items)])).rows);
const err = async (items: any[]) => { try { await send(items); return null; } catch (e: any) { return e.message as string; } };

beforeAll(async () => {
  db = await makeDb('0066_follow_up_choices.sql');
  await db.exec(`
    INSERT INTO organizations(id, name) VALUES ('o', 'O');
    INSERT INTO branches(id, org_id, name) VALUES ('A', 'o', 'A'), ('B', 'o', 'B');
    INSERT INTO branch_logins(auth_uid, branch_id) VALUES ('${DEV_A}', 'A');
    INSERT INTO products(id, name, category, price, branch_id) VALUES ('set', 'Set Meal', 'Sets', 20, 'A');
    INSERT INTO modifier_groups(id, name, type, branch_id) VALUES ('drink', 'Free drink', 'single', 'A');
    INSERT INTO modifier_groups(id, name, type, branch_id, print_default) VALUES ('ice', 'Ice', 'single', 'A', false), ('sugar', 'Sugar', 'single', 'A', false);
    INSERT INTO modifier_groups(id, name, type, branch_id) VALUES ('other', 'Other', 'single', 'B');
    INSERT INTO modifier_options(id, group_id, name, add_on_price, station, follow_up_group_ids)
      VALUES ('mojito', 'drink', 'Mojito', 0, 'juice', '{ice,sugar,other}'), ('water', 'drink', 'Water', 0, 'juice', '{}');
    INSERT INTO modifier_options(id, group_id, name, add_on_price, is_default) VALUES
      ('ice-n', 'ice', 'Normal', 0, true), ('ice-x', 'ice', 'Extra', 1.5, false),
      ('sug-n', 'sugar', 'Normal', 0, true), ('sug-0', 'sugar', 'No', 0, false), ('b-opt', 'other', 'B opt', -5, false);
    INSERT INTO product_modifier_groups(product_id, group_id) VALUES ('set', 'drink');
    INSERT INTO orders(id, table_number, status, order_type, branch_id, subtotal, tax, total) VALUES ('o1', 3, 'open', 'dine-in', 'A', 0, 0, 0);`);
}, 60000);

describe('0066 follow-up choices', () => {
  it('adds the columns with backward-compatible defaults', async () => {
    expect(await one(db, `SELECT follow_up_group_ids FROM modifier_options WHERE id = 'water'`)).toEqual([]);
    expect(await one(db, `SELECT print_default FROM modifier_groups WHERE id = 'drink'`)).toBe(true);
    expect(await one(db, `SELECT is_nullable FROM information_schema.columns WHERE table_name = 'modifier_options' AND column_name = 'follow_up_group_ids'`)).toBe('NO');
  });

  it('snapshots follow-ups under their drink, the note and hidden defaults, and charges add-ons', async () => {
    const [row] = await send([{ product_id: 'set', quantity: 2, option_ids: ['mojito'],
      follow_ups: [{ option_id: 'ice-x', parent_id: 'mojito' }, { option_id: 'sug-n', parent_id: 'mojito' }],
      option_notes: { mojito: '  no mint please  ' } }]);
    expect(Number(row.price)).toBe(21.5);
    expect(Number(row.subtotal)).toBe(43);
    expect(row.modifiers).toEqual([
      { groupId: 'drink', groupName: 'Free drink', optionId: 'mojito', optionName: 'Mojito', price: 0, note: 'no mint please' },
      { groupId: 'ice', groupName: 'Ice', optionId: 'ice-x', optionName: 'Extra', price: 1.5, parentOptionId: 'mojito' },
      { groupId: 'sugar', groupName: 'Sugar', optionId: 'sug-n', optionName: 'Normal', price: 0, parentOptionId: 'mojito', hideOnTicket: true },
    ]);
  });

  it('leaves an old-app line exactly as before', async () => {
    const [row] = await send([{ product_id: 'set', quantity: 1, option_ids: ['water'] }]);
    expect(row.modifiers).toEqual([{ groupId: 'drink', groupName: 'Free drink', optionId: 'water', optionName: 'Water', price: 0 }]);
  });

  it('refuses follow-ups that do not belong to a chosen option, repeats, and other branches', async () => {
    expect(await err([{ product_id: 'set', option_ids: ['water'], follow_ups: [{ option_id: 'ice-x', parent_id: 'water' }] }])).toMatch(/not offered/);
    expect(await err([{ product_id: 'set', option_ids: ['water'], follow_ups: [{ option_id: 'ice-x', parent_id: 'mojito' }] }])).toMatch(/not offered/);
    expect(await err([{ product_id: 'set', option_ids: ['mojito'], follow_ups: [{ option_id: 'ice-x', parent_id: 'mojito' }, { option_id: 'ice-n', parent_id: 'mojito' }] }])).toMatch(/not offered/);
    expect(await err([{ product_id: 'set', option_ids: ['mojito'], follow_ups: [{ option_id: 'b-opt', parent_id: 'mojito' }] }])).toMatch(/not offered/);
    // Follow-up ids straight in option_ids are refused as before (not linked to the product).
    expect(await err([{ product_id: 'set', option_ids: ['mojito', 'ice-x'] }])).toMatch(/not offered/);
  });
});
