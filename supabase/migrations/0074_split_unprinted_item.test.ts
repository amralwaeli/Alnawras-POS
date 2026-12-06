/** Executes 0074 on a real Postgres (see testdb.ts). */
import { describe, it, expect, beforeAll } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { makeDb, as, fails } from './testdb';

const DEV_A = '11111111-1111-1111-1111-111111111111';
let db: PGlite;
const split = (item: string, qty: number) => as(db, 'authenticated', DEV_A, async () =>
  (await db.query<any>(`SELECT public.split_order_item('A', 'o1', $1, $2) AS r`, [item, qty])).rows[0].r as string);
const refuse = (item: string, qty: number) => as(db, 'authenticated', DEV_A, () =>
  fails(db, `SELECT public.split_order_item('A', 'o1', $1, $2)`, [item, qty]));

beforeAll(async () => {
  db = await makeDb();
  await db.exec(`
    INSERT INTO organizations(id, name) VALUES ('o', 'O');
    INSERT INTO branches(id, org_id, name) VALUES ('A', 'o', 'A');
    INSERT INTO branch_logins(auth_uid, branch_id) VALUES ('${DEV_A}', 'A');
    INSERT INTO orders(id, table_number, status, order_type, branch_id, subtotal, tax, total)
      VALUES ('o1', 1, 'open', 'dine-in', 'A', 30, 0, 30);
    INSERT INTO order_items(id, order_id, product_id, product_name, quantity, price, subtotal, added_by, added_by_name,
                            branch_id, status, station, modifiers, printed_at, print_claimed_at, print_error)
      VALUES ('half', 'o1', NULL, 'Family Meal', 3, 5, 15, 'w', 'W', 'A', 'pending', 'kitchen', '[]', NULL,
              now() - interval '1 minute', 'The drinks printer did not get it'),
             ('done', 'o1', NULL, 'Family Meal', 3, 5, 15, 'w', 'W', 'A', 'pending', 'kitchen', '[]', now(), now(), NULL);`);
}, 60000);

describe('0074 split_order_item', () => {
  it('refuses to split a line that printed at some stations and failed at others', async () => {
    expect(await refuse('half', 1)).toMatch(/still printing — try again in a moment/);
    expect((await db.query<any>(`SELECT count(*)::int AS n FROM order_items`)).rows[0].n).toBe(2);
  });

  it('still splits a printed line (as 0067)', async () => {
    const id = await split('done', 1);
    const rows = (await db.query<any>(`SELECT id, quantity FROM order_items WHERE id IN ('done', $1) ORDER BY quantity`, [id])).rows;
    expect(rows.map(r => r.quantity)).toEqual([1, 2]);
  });

  it('splits it once the ticket printed', async () => {
    await db.exec(`UPDATE order_items SET printed_at = now(), print_error = NULL WHERE id = 'half'`);
    expect(await split('half', 1)).toMatch(/^item-/);
  });
});
