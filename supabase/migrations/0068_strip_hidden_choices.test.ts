/** Executes 0068 on a real Postgres (see testdb.ts). */
import { describe, it, expect, beforeAll } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { makeDb, as } from './testdb';

const DEV_A = '11111111-1111-1111-1111-111111111111';
let db: PGlite;
// The saved rows (what tickets, screens and receipts read), not the function's return value.
const send = async (items: any[]) => {
  const rows = await as(db, 'authenticated', DEV_A, async () => (await db.query<any>(
    `SELECT * FROM public.submit_order_items('o1', 'A', 'w1', 'Hameed', $1::jsonb)`, [JSON.stringify(items)])).rows);
  return (await db.query<any>(`SELECT id, modifiers FROM order_items WHERE id = ANY($1::text[])`, [rows.map(r => r.id)])).rows;
};

beforeAll(async () => {
  db = await makeDb();
  await db.exec(`
    INSERT INTO organizations(id, name) VALUES ('o', 'O');
    INSERT INTO branches(id, org_id, name) VALUES ('A', 'o', 'A');
    INSERT INTO branch_logins(auth_uid, branch_id) VALUES ('${DEV_A}', 'A');
    INSERT INTO products(id, name, category, price, branch_id, station) VALUES
      ('set', 'Set Meal', 'Sets', 20, 'A', 'kitchen'), ('juice', 'Apple Juice', 'Juice', 6, 'A', 'juice');
    INSERT INTO modifier_groups(id, name, type, branch_id) VALUES ('drink', 'Free drink', 'single', 'A'), ('rice', 'Rice', 'single', 'A');
    INSERT INTO modifier_groups(id, name, type, branch_id, print_default) VALUES ('ice', 'Ice', 'single', 'A', false), ('sugar', 'Sugar', 'single', 'A', false);
    INSERT INTO modifier_options(id, group_id, name, add_on_price, station, follow_up_group_ids)
      VALUES ('mojito', 'drink', 'Mojito', 0, 'juice', '{ice,sugar}');
    INSERT INTO modifier_options(id, group_id, name, add_on_price, is_default) VALUES
      ('ice-n', 'ice', 'Normal ice', 0, true), ('ice-l', 'ice', 'Less ice', 0, false),
      ('sug-n', 'sugar', 'Normal sugar', 0, true), ('sug-0', 'sugar', 'No sugar', 0, false),
      ('rice-m', 'rice', 'Mandy', 0, true);
    INSERT INTO product_modifier_groups(product_id, group_id) VALUES
      ('set', 'drink'), ('set', 'rice'), ('juice', 'ice'), ('juice', 'sugar');
    INSERT INTO orders(id, table_number, status, order_type, branch_id, subtotal, tax, total) VALUES ('o1', 3, 'open', 'dine-in', 'A', 0, 0, 0);`);
}, 60000);

const names = (row: any) => row.modifiers.map((m: any) => m.optionName);

describe('0068 strip hidden default choices', () => {
  it('a plain standalone drink keeps no "Normal" choices', async () => {
    const [row] = await send([{ product_id: 'juice', quantity: 4, option_ids: ['ice-n', 'sug-n'] }]);
    expect(row.modifiers).toEqual([]);
  });

  it('keeps the non-normal choice and drops the normal one', async () => {
    const [row] = await send([{ product_id: 'juice', quantity: 1, option_ids: ['ice-l', 'sug-n'] }]);
    expect(names(row)).toEqual(['Less ice']);
  });

  it('a set drink keeps the drink, its non-normal follow-up and its note; other groups keep their default', async () => {
    const [row] = await send([{ product_id: 'set', quantity: 1, option_ids: ['mojito', 'rice-m'],
      follow_ups: [{ option_id: 'ice-n', parent_id: 'mojito' }, { option_id: 'sug-0', parent_id: 'mojito' }],
      option_notes: { mojito: 'no mint' } }]);
    expect(names(row).sort()).toEqual(['Mandy', 'Mojito', 'No sugar']);
    expect(row.modifiers.find((m: any) => m.optionId === 'mojito').note).toBe('no mint');
    expect(row.modifiers.find((m: any) => m.optionId === 'sug-0').parentOptionId).toBe('mojito');
  });

  it('leaves snapshots without the flag alone (old apps, other groups)', async () => {
    await db.exec(`INSERT INTO order_items(id, order_id, branch_id, product_id, product_name, quantity, price, subtotal, modifiers, added_by, added_by_name)
      VALUES ('raw', 'o1', 'A', 'juice', 'Apple Juice', 1, 6, 6, '[{"optionId":"x","optionName":"Normal ice","price":0}]', 'w1', 'Hameed')`);
    const r = await db.query<any>(`SELECT modifiers FROM order_items WHERE id = 'raw'`);
    expect(r.rows[0].modifiers).toEqual([{ optionId: 'x', optionName: 'Normal ice', price: 0 }]);
  });
});
