/** Executes 0067 on a real Postgres (see testdb.ts). Tests run in order and share state. */
import { describe, it, expect, beforeAll } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { makeDb, as, fails, one } from './testdb';

const DEV_A = '11111111-1111-1111-1111-111111111111';
const DEV_B = '22222222-2222-2222-2222-222222222222';
let db: PGlite;

const split = (dev: string, branch: string, order: string, item: string, qty: number) =>
  as(db, 'authenticated', dev, async () => (await db.query<any>(
    `SELECT public.split_order_item($1, $2, $3, $4) AS r`, [branch, order, item, qty])).rows[0].r as string);
const refuse = (dev: string, branch: string, order: string, item: string, qty: number) =>
  as(db, 'authenticated', dev, () => fails(db, `SELECT public.split_order_item($1, $2, $3, $4)`, [branch, order, item, qty]));
const pay = (ids: string[]) =>
  as(db, 'authenticated', DEV_A, async () => (await db.query<any>(
    `SELECT * FROM public.pay_order_items('o1', $1, 'cash', NULL, 'c', 'C', 'A', NULL)`, [ids])).rows[0]);
const row = async (id: string) => (await db.query<any>(`SELECT * FROM order_items WHERE id = $1`, [id])).rows[0];
const COPIED = ['order_id', 'product_id', 'product_name', 'price', 'added_by', 'added_by_name', 'status', 'notes',
  'station', 'branch_id', 'created_at', 'modifiers', 'printed_at', 'print_claimed_at', 'stock_taken', 'paid'];

beforeAll(async () => {
  db = await makeDb();
  await db.exec(`
    INSERT INTO organizations(id, name) VALUES ('o', 'O');
    INSERT INTO branches(id, org_id, name) VALUES ('A', 'o', 'A'), ('B', 'o', 'B');
    INSERT INTO branch_logins(auth_uid, branch_id) VALUES ('${DEV_A}', 'A'), ('${DEV_B}', 'B');
    INSERT INTO products(id, name, category, price, branch_id, track_stock, stock)
      VALUES ('juice', 'Apple Juice', 'Drinks', 3.35, 'A', true, 10);
    INSERT INTO orders(id, table_number, status, order_type, branch_id, subtotal, tax, total)
      VALUES ('o1', 1, 'open', 'dine-in', 'A', 15.4, 0, 15.4), ('o2', 2, 'completed', 'dine-in', 'A', 6.7, 0, 6.7);
    INSERT INTO order_items(id, order_id, product_id, product_name, quantity, price, subtotal, added_by, added_by_name,
                            branch_id, status, notes, station, modifiers, printed_at, created_at, stock_taken, paid)
      VALUES ('j4', 'o1', 'juice', 'Apple Juice', 4, 3.35, 13.4, 'w', 'W', 'A', 'served', 'no ice', 'bar',
              '[{"name":"Large","price":0.5}]', '2026-11-01T10:01:00Z', '2026-11-01T10:00:00Z', true, false),
             ('t1', 'o1', NULL, 'Tea', 1, 2, 2, 'w', 'W', 'A', 'served', NULL, 'bar', '[]', now(), now(), false, false),
             ('x3', 'o1', NULL, 'Cake', 3, 5, 15, 'w', 'W', 'A', 'cancelled', NULL, 'bar', '[]', now(), now(), false, false),
             ('p3', 'o1', NULL, 'Water', 3, 1, 3, 'w', 'W', 'A', 'served', NULL, 'bar', '[]', now(), now(), false, true),
             ('q3', 'o2', NULL, 'Water', 3, 1, 3, 'w', 'W', 'A', 'served', NULL, 'bar', '[]', now(), now(), false, false),
             ('c3', 'o1', NULL, 'Soup', 3, 4, 12, 'w', 'W', 'A', 'pending', NULL, 'kitchen', '[]', NULL, now(), false, false);
    UPDATE order_items SET print_claimed_at = now() WHERE id = 'c3';`);
}, 60000);

describe('0067 split one line by quantity', () => {
  it('splits 1 of 4 into a copy; subtotals add up, print state and stock unchanged', async () => {
    const before = await row('j4');
    const id = await split(DEV_A, 'A', 'o1', 'j4', 1);
    const orig = await row('j4'); const copy = await row(id);
    expect([orig.quantity, Number(orig.subtotal)]).toEqual([3, 10.05]);
    expect([copy.quantity, Number(copy.subtotal)]).toEqual([1, 3.35]);
    for (const c of COPIED) { expect(copy[c]).toEqual(before[c]); expect(orig[c]).toEqual(before[c]); }
    expect(await one(db, `SELECT stock FROM products WHERE id = 'juice'`)).toBe(10);
    expect(Number(await one(db, `SELECT total FROM orders WHERE id = 'o1'`))).toBe(15.4);
  });

  it('the new line pays alone through pay_order_items; the rest stays owed', async () => {
    const id = (await db.query<any>(`SELECT id FROM order_items WHERE order_id = 'o1' AND quantity = 1 AND product_id = 'juice'`)).rows[0].id;
    const r = await pay([id]);
    expect([Number(r.amount), r.order_completed]).toEqual([3.35, false]);
    expect((await row('j4')).paid).toBe(false);
    const r2 = await pay(['j4', 't1']);
    expect([Number(r2.amount), r2.order_completed]).toEqual([12.05, false]);   // c3 still owed
    expect(Number(await one(db, `SELECT total FROM orders WHERE id = 'o1'`))).toBe(15.4);
    expect(Number(await one(db, `SELECT SUM(quantity) FROM order_items WHERE product_id = 'juice'`))).toBe(4);
  });

  it('refuses qty out of range, paid/cancelled lines, closed bills, printing lines and other branches', async () => {
    await db.exec(`UPDATE orders SET status = 'open' WHERE id = 'o1';
                   UPDATE order_items SET paid = false WHERE id IN ('j4', 't1')`);
    expect(await refuse(DEV_A, 'A', 'o1', 'j4', 3)).toMatch(/between 1 and 2/);
    expect(await refuse(DEV_A, 'A', 'o1', 'j4', 0)).toMatch(/between 1 and 2/);
    expect(await refuse(DEV_A, 'A', 'o1', 't1', 1)).toMatch(/between 1 and 0/);
    expect(await refuse(DEV_A, 'A', 'o1', 'p3', 1)).toMatch(/already paid or cancelled/);
    expect(await refuse(DEV_A, 'A', 'o1', 'x3', 1)).toMatch(/already paid or cancelled/);
    expect(await refuse(DEV_A, 'A', 'o2', 'q3', 1)).toMatch(/already been paid/);
    expect(await refuse(DEV_A, 'A', 'o1', 'q3', 1)).toMatch(/not on this bill/);
    expect(await refuse(DEV_A, 'A', 'o1', 'c3', 1)).toMatch(/printing/);
    expect(await refuse(DEV_B, 'B', 'o1', 'j4', 1)).toMatch(/Order not found/);
    expect(await refuse(DEV_B, 'A', 'o1', 'j4', 1)).not.toBeNull();
    expect(await as(db, 'anon', null, () => fails(db, `SELECT public.split_order_item('A', 'o1', 'j4', 1)`))).toMatch(/permission/);
    expect((await row('j4')).quantity).toBe(3);
  });

  it('a dead print claim does not block (same staleness as claim_print_jobs)', async () => {
    // A failed ticket (print_error) is refused however old its claim since 0074 (part may have printed).
    await db.exec(`UPDATE order_items SET print_claimed_at = now() - interval '20 seconds', print_error = 'offline' WHERE id = 'c3'`);
    expect(await refuse(DEV_A, 'A', 'o1', 'c3', 1)).toMatch(/still printing/);
    await db.exec(`UPDATE order_items SET print_claimed_at = now() - interval '3 minutes', print_error = NULL WHERE id = 'c3'`);
    expect(await split(DEV_A, 'A', 'o1', 'c3', 1)).toMatch(/^item-/);
    expect(await split(DEV_A, 'A', 'o1', 'c3', 1)).toMatch(/^item-/);
    expect((await row('c3')).quantity).toBe(1);
  });
});
