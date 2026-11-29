/** Executes 0064 on a real Postgres (see testdb.ts). Tests run in order and share state. */
import { describe, it, expect, beforeAll } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { makeDb, as, fails, one } from './testdb';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const DEV_A = '11111111-1111-1111-1111-111111111111';
const DEV_B = '22222222-2222-2222-2222-222222222222';
let db: PGlite;

const move = (dev: string, branch: string, order: string, items: string[], to: string) =>
  as(db, 'authenticated', dev, async () => (await db.query<any>(
    `SELECT public.move_order_items($1, $2, $3, $4, 'Sara') AS r`, [branch, order, items, to])).rows[0].r);
const refuse = (dev: string, branch: string, order: string, items: string[], to: string) =>
  as(db, 'authenticated', dev, () => fails(db, `SELECT public.move_order_items($1, $2, $3, $4, 'Sara')`, [branch, order, items, to]));
const item = (id: string, oid: string, sub: number, extra = `'served', '2026-11-01T10:00:00Z', false`) =>
  `('${id}', '${oid}', 'tea', 'Tea', 1, ${sub}, ${sub}, 'w', 'W', 'A', ${extra})`;
const totals = async (id: string) => {
  const r = (await db.query<any>(`SELECT subtotal, tax, discount, total FROM orders WHERE id = $1`, [id])).rows[0];
  return [Number(r.subtotal), Number(r.tax), Number(r.discount), Number(r.total)];
};

beforeAll(async () => {
  db = await makeDb();
  await db.exec(`
    INSERT INTO organizations(id, name) VALUES ('o', 'O');
    INSERT INTO branches(id, org_id, name) VALUES ('A', 'o', 'A'), ('B', 'o', 'B');
    INSERT INTO branch_logins(auth_uid, branch_id) VALUES ('${DEV_A}', 'A'), ('${DEV_B}', 'B');
    INSERT INTO products(id, name, category, price, branch_id) VALUES ('tea', 'Tea', 'Drinks', 10, 'A');
    INSERT INTO tables(id, number, capacity, branch_id, status, current_order_id)
      VALUES ('t5', 5, 4, 'A', 'occupied', 'o5'), ('t6', 6, 4, 'A', 'available', NULL),
             ('t7', 7, 4, 'A', 'occupied', 'o7'), ('t8', 8, 4, 'A', 'occupied', 'o8'),
             ('t9', 9, 4, 'A', 'available', NULL);
    INSERT INTO orders(id, table_id, table_number, status, order_type, branch_id, subtotal, tax, discount, total, waiters)
      VALUES ('o5', 't5', 5, 'open', 'dine-in', 'A', 60, 0, 3, 60, '["w1"]'),
             ('o7', 't7', 7, 'open', 'dine-in', 'A', 15, 0, 0, 15, '[]'),
             ('o8', 't8', 8, 'open', 'dine-in', 'A', 30, 0, 0, 30, '[]');
    INSERT INTO order_items(id, order_id, product_id, product_name, quantity, price, subtotal, added_by, added_by_name, branch_id, status, printed_at, paid)
      VALUES ${item('a1', 'o5', 10)}, ${item('a2', 'o5', 20, `'pending', NULL, false`)}, ${item('a3', 'o5', 30)},
             ${item('ax', 'o5', 99, `'cancelled', '2026-11-01T10:05:00Z', false`)},
             ${item('b1', 'o7', 15)},
             ${item('p1', 'o8', 10, `'served', '2026-11-01T10:00:00Z', true`)}, ${item('p2', 'o8', 20)};
    INSERT INTO order_payments(id, order_id, amount, method, item_ids, branch_id)
      VALUES ('pay8', 'o8', 10, 'cash', '["p1"]', 'A');
    INSERT INTO order_groups(id, table_id, branch_id, order_id) VALUES ('g5', 't5', 'A', 'o5');`);
}, 60000);

describe('0064 move order items', () => {
  it('moves two items of table 5 to free table 6 on a new bill; print state unchanged', async () => {
    const before = await db.query<any>(`SELECT id, printed_at, status, paid FROM order_items ORDER BY id`);
    const r = await move(DEV_A, 'A', 'o5', ['a1', 'a2'], 't6');
    expect(r).toMatchObject({ moved_items: 2, from_completed: false });
    const nid = r.new_order_id;
    expect((await db.query<any>(`SELECT id FROM order_items WHERE order_id = $1 ORDER BY id`, [nid])).rows.map(x => x.id))
      .toEqual(['a1', 'a2']);
    expect((await db.query<any>(`SELECT id FROM order_items WHERE order_id = 'o5' ORDER BY id`)).rows.map(x => x.id))
      .toEqual(['a3', 'ax']);
    expect(await totals(nid)).toEqual([30, 0, 0, 30]);
    expect(await totals('o5')).toEqual([30, 0, 3, 30]);
    const n = (await db.query<any>(`SELECT table_id, table_number, status, order_type, branch_id, waiters, bill_number FROM orders WHERE id = $1`, [nid])).rows[0];
    expect(n).toEqual({ table_id: 't6', table_number: 6, status: 'open', order_type: 'dine-in', branch_id: 'A', waiters: ['w1'], bill_number: null });
    expect((await db.query<any>(`SELECT status, current_order_id FROM tables WHERE id = 't6'`)).rows[0])
      .toEqual({ status: 'occupied', current_order_id: nid });
    expect((await db.query<any>(`SELECT status, current_order_id FROM tables WHERE id = 't5'`)).rows[0])
      .toEqual({ status: 'occupied', current_order_id: 'o5' });
    expect(await one(db, `SELECT status FROM order_groups WHERE id = 'g5'`)).toBe('active');
    expect((await db.query<any>(`SELECT id, printed_at, status, paid FROM order_items ORDER BY id`)).rows).toEqual(before.rows);
    expect(await one(db, `SELECT details->>'from' FROM audit_logs WHERE action = 'order.items_moved'`)).toBe('o5');
  });

  it('refuses paid, cancelled, foreign and no items, and emptying the bill', async () => {
    expect(await refuse(DEV_A, 'A', 'o8', ['p1'], 't9')).toMatch('already paid, cancelled or are not on this bill');
    expect(await refuse(DEV_A, 'A', 'o5', ['ax'], 't9')).toMatch('already paid, cancelled');
    expect(await refuse(DEV_A, 'A', 'o5', ['b1'], 't9')).toMatch('not on this bill');
    expect(await refuse(DEV_A, 'A', 'o5', [], 't9')).toMatch('Tick at least one item');
    expect(await refuse(DEV_A, 'A', 'o5', ['a3'], 't9')).toMatch('use Move Table to move the whole table');
    expect(await one(db, `SELECT status FROM tables WHERE id = 't9'`)).toBe('available');
  });

  it('refuses an occupied target and another branch', async () => {
    expect(await refuse(DEV_A, 'A', 'o7', ['b1'], 't5')).toMatch('That table is not free any more');
    expect(await refuse(DEV_B, 'A', 'o8', ['p2'], 't9')).toMatch(/not signed in to that branch/);
    expect(await refuse(DEV_B, 'B', 'o8', ['p2'], 't9')).toMatch('Target table not found');
    expect(await as(db, 'anon', null, () => fails(db, `SELECT public.move_order_items('A', 'o8', '{p2}', 't9', 'x')`)))
      .toMatch(/permission denied/);
    expect(await one(db, `SELECT order_id FROM order_items WHERE id = 'p2'`)).toBe('o8');
  });

  it('moving every unpaid item of a split bill completes the paid part and frees its table', async () => {
    const r = await move(DEV_A, 'A', 'o8', ['p2'], 't9');
    expect(r).toMatchObject({ moved_items: 1, from_completed: true });
    const o8 = (await db.query<any>(`SELECT status, payment_status, bill_number FROM orders WHERE id = 'o8'`)).rows[0];
    expect(o8.status).toBe('completed');
    expect(o8.payment_status).toBe('paid');
    expect(o8.bill_number).toBeTruthy();
    expect(await totals('o8')).toEqual([10, 0, 0, 10]);
    expect(await totals(r.new_order_id)).toEqual([20, 0, 0, 20]);
    expect((await db.query<any>(`SELECT status, current_order_id FROM tables WHERE id = 't8'`)).rows[0])
      .toEqual({ status: 'available', current_order_id: null });
    expect(await one(db, `SELECT current_order_id FROM tables WHERE id = 't9'`)).toBe(r.new_order_id);
  });

  it('the migration is idempotent', async () => {
    const sql = readFileSync(fileURLToPath(new URL('./0064_move_order_items.sql', import.meta.url)), 'utf8');
    await expect(db.exec(sql)).resolves.toBeTruthy();
  });
});
