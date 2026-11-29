/** Executes 0069 on a real Postgres (see testdb.ts). */
import { describe, it, expect, beforeAll } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { makeDb, as, one } from './testdb';

const DEV_A = '11111111-1111-1111-1111-111111111111';
let db: PGlite;

beforeAll(async () => {
  db = await makeDb('0069_option_ask_note.sql');
  await db.exec(`
    INSERT INTO organizations(id, name) VALUES ('o', 'O');
    INSERT INTO branches(id, org_id, name) VALUES ('A', 'o', 'A');
    INSERT INTO branch_logins(auth_uid, branch_id) VALUES ('${DEV_A}', 'A');
    INSERT INTO products(id, name, category, price, branch_id) VALUES ('set', 'Set Meal', 'Sets', 20, 'A');
    INSERT INTO modifier_groups(id, name, type, branch_id) VALUES ('drink', 'Free drink', 'single', 'A');
    INSERT INTO modifier_options(id, group_id, name, add_on_price, station) VALUES ('water', 'drink', 'Water', 0, 'juice');
    INSERT INTO modifier_options(id, group_id, name, add_on_price, station, ask_note) VALUES ('mojito', 'drink', 'Mojito', 0, 'juice', true);
    INSERT INTO product_modifier_groups(product_id, group_id) VALUES ('set', 'drink');
    INSERT INTO orders(id, table_number, status, order_type, branch_id, subtotal, tax, total) VALUES ('o1', 3, 'open', 'dine-in', 'A', 0, 0, 0);`);
}, 60000);

describe('0069 ask_note', () => {
  it('adds ask_note, NOT NULL, default false', async () => {
    expect(await one(db, `SELECT ask_note FROM modifier_options WHERE id = 'water'`)).toBe(false);
    expect(await one(db, `SELECT ask_note FROM modifier_options WHERE id = 'mojito'`)).toBe(true);
    expect(await one(db, `SELECT is_nullable FROM information_schema.columns WHERE table_name = 'modifier_options' AND column_name = 'ask_note'`)).toBe('NO');
  });

  it('keeps the note of a chosen option that has no follow-ups', async () => {
    const [row] = await as(db, 'authenticated', DEV_A, async () => (await db.query<any>(
      `SELECT * FROM public.submit_order_items('o1', 'A', 'w1', 'Hameed', $1::jsonb)`,
      [JSON.stringify([{ product_id: 'set', option_ids: ['mojito'], option_notes: { mojito: ' less sweet ' } }])])).rows);
    expect(row.modifiers).toEqual([{ groupId: 'drink', groupName: 'Free drink', optionId: 'mojito', optionName: 'Mojito', price: 0, note: 'less sweet' }]);
  });
});
