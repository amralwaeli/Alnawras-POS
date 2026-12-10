/** Executes 0080 on a real Postgres (see testdb.ts). PGlite has one connection: "at the same moment" is
 *  two first sends one after the other, each with its own bill id, as two devices make them. */
import { describe, it, expect, beforeAll } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { makeDb, as, fails, one } from './testdb';

const DEV = '11111111-1111-1111-1111-111111111111';
let db: PGlite;
const dev = <R>(fn: () => Promise<R>) => as(db, 'authenticated', DEV, fn);
const open = (table: string, order: string | null, branch = 'A') =>
  dev(() => one<string>(db, `SELECT public.open_table_bill($1, $2, $3, '["w1"]'::jsonb)`, [branch, table, order]));
const send = (order: string, client: string) => dev(() => fails(db,
  `SELECT * FROM public.submit_order_items($1, 'A', 'w1', 'Ali', $2::jsonb)`,
  [order, JSON.stringify([{ product_id: 'fish', quantity: 1, client_id: `item-00000000-0000-0000-0000-00000000000${client}` }])]));
const openBills = (table: string) => db.query<any>(
  `SELECT id FROM orders WHERE table_id = $1 AND status = 'open' ORDER BY id`, [table]).then(r => r.rows.map(x => x.id));
const tableRow = (table: string) => db.query<any>(`SELECT status, current_order_id FROM tables WHERE id = $1`, [table]).then(r => r.rows[0]);
const dineIn = (id: string, table: string) => `INSERT INTO orders(id, table_id, table_number, status, order_type, branch_id, subtotal, tax, total)
  VALUES ('${id}', '${table}', 1, 'open', 'dine-in', 'A', 0, 0, 0)`;

beforeAll(async () => {
  db = await makeDb();
  await db.exec(`
    INSERT INTO organizations(id, name) VALUES ('o', 'O');
    INSERT INTO branches(id, org_id, name) VALUES ('A', 'o', 'A'), ('B', 'o', 'B');
    INSERT INTO branch_logins(auth_uid, branch_id) VALUES ('${DEV}', 'A');
    INSERT INTO products(id, name, category, price, branch_id, station) VALUES ('fish', 'Fish', 'Seafood', 20, 'A', 'kitchen');
    INSERT INTO tables(id, number, capacity, branch_id) VALUES
      ('t1', 1, 4, 'A'), ('t2', 2, 4, 'A'), ('t3', 3, 4, 'A'), ('t4', 4, 4, 'A'), ('t5', 5, 4, 'A'), ('tb', 1, 4, 'B');`);
}, 60000);

describe('0080 one open bill per table', () => {
  it('two first sends for one table end in one bill with both rounds, and the table points at it', async () => {
    expect(await open('t1', 'order-w1')).toBe('order-w1');
    expect(await tableRow('t1')).toEqual({ status: 'occupied', current_order_id: 'order-w1' });
    expect(await open('t1', 'order-w2')).toBe('order-w1');          // the second waiter joins the first one's bill
    expect(await send('order-w1', '1')).toBeNull();
    expect(await send('order-w1', '2')).toBeNull();
    expect(await openBills('t1')).toEqual(['order-w1']);
    expect(await one(db, `SELECT count(*)::int FROM order_items WHERE order_id = 'order-w1'`)).toBe(2);
    expect(await one(db, `SELECT waiters FROM orders WHERE id = 'order-w1'`)).toEqual(['w1']);
  });

  it('a queue replay of a bill it already created gets that bill again', async () => {
    expect(await open('t1', 'order-w1')).toBe('order-w1');
    expect(await openBills('t1')).toEqual(['order-w1']);
  });

  it('an offline bill replaying onto a table opened online meanwhile joins the open bill', async () => {
    await db.exec(dineIn('order-online', 't2'));                     // opened online, table pointer not set (older app)
    expect(await open('t2', 'order-offline')).toBe('order-online');
    expect(await send('order-online', '3')).toBeNull();
    expect(await openBills('t2')).toEqual(['order-online']);
    expect(await tableRow('t2')).toEqual({ status: 'occupied', current_order_id: 'order-online' });   // put right
  });

  it('once the bill is paid, the next first send opens a new one', async () => {
    await db.exec(`UPDATE orders SET status = 'completed' WHERE id = 'order-online'`);
    expect(await open('t2', 'order-next')).toBe('order-next');
    expect(await openBills('t2')).toEqual(['order-next']);
  });

  it('the database refuses a second open dine-in bill on a table, with a clear message for older apps', async () => {
    await db.exec(dineIn('order-x', 't3'));
    const err = await dev(() => fails(db, `INSERT INTO orders(id, table_id, table_number, status, order_type, branch_id, waiters, subtotal, tax, total)
      VALUES ('order-y', 't3', 3, 'open', 'dine-in', 'A', '[]', 0, 0, 0)`));
    expect(err).toBe('Table 3 already has an open bill. Refresh the tables and send again.');
    expect(await fails(db, `ALTER TABLE orders DISABLE TRIGGER orders_one_open_bill_per_table`)).toBeNull();
    expect(await fails(db, dineIn('order-y', 't3'))).toMatch(/orders_one_open_bill_per_table/);   // the index itself
    await db.exec(`ALTER TABLE orders ENABLE TRIGGER orders_one_open_bill_per_table`);
    await db.exec(`${dineIn('order-z', 't4')}; UPDATE orders SET status = 'completed' WHERE id = 'order-z'`);
    expect(await fails(db, `UPDATE orders SET status = 'open' WHERE id = 'order-z'`)).toBeNull();   // t4 has no other open bill
    expect(await fails(db, `UPDATE orders SET table_id = 't3' WHERE id = 'order-z'`)).toMatch(/Table 1 already has an open bill/);
  });

  it('takeaways and pickups are not affected', async () => {
    for (const [id, type] of [['tk1', 'takeaway'], ['tk2', 'takeaway'], ['pk1', 'pickup'], ['pk2', 'pickup']]) {
      expect(await fails(db, `INSERT INTO orders(id, table_id, table_number, status, order_type, branch_id, subtotal, tax, total)
        VALUES ('${id}', NULL, 0, 'open', '${type}', 'A', 0, 0, 0)`)).toBeNull();
    }
  });

  it('QR ordering joins the staff bill the same way, even with the table pointer gone stale', async () => {
    const qr = '5'.repeat(64);
    await db.exec(`UPDATE tables SET qr_token = '${qr}', ordering_enabled = true WHERE id = 't5'`);
    expect(await open('t5', 'order-staff')).toBe('order-staff');
    await db.exec(`UPDATE tables SET current_order_id = NULL WHERE id = 't5'`);
    const anon = <R>(fn: () => Promise<R>) => as(db, 'anon', null, fn);
    const g = await anon(() => one<any>(db, 'SELECT public.guest_join($1)', [qr]));
    const s = await anon(() => one<any>(db, 'SELECT public.guest_submit($1, $2::jsonb)',
      [g.session_token, JSON.stringify([{ product_id: 'fish', quantity: 1 }])]));
    expect(s.order_id).toBe('order-staff');
    expect(await openBills('t5')).toEqual(['order-staff']);
    expect(await tableRow('t5')).toEqual({ status: 'occupied', current_order_id: 'order-staff' });
  });

  it('only for a signed-in device of the table branch', async () => {
    expect(await dev(() => fails(db, `SELECT public.open_table_bill('B', 'tb', 'order-b', '[]'::jsonb)`))).toMatch(/not signed in to that branch/);
    expect(await dev(() => fails(db, `SELECT public.open_table_bill('A', 'tb', 'order-b', '[]'::jsonb)`))).toMatch(/Table not found/);
    expect(await as(db, 'anon', null, () => fails(db, `SELECT public.open_table_bill('A', 't1', 'o', '[]'::jsonb)`))).toMatch(/permission denied/);
    expect(await dev(() => fails(db, `SELECT public._open_table_bill('A', 't1', 'o', '[]'::jsonb)`))).toMatch(/permission denied/);
  });

  it('stops, changing nothing, when a table already has two open bills', async () => {
    const fresh = await makeDb('0079_zzz');
    await fresh.exec(`
      INSERT INTO organizations(id, name) VALUES ('o', 'O'); INSERT INTO branches(id, org_id, name) VALUES ('A', 'o', 'A');
      INSERT INTO tables(id, number, capacity, branch_id) VALUES ('t1', 1, 4, 'A');
      ${dineIn('d1', 't1')}; ${dineIn('d2', 't1')};`);
    const sql = readFileSync(fileURLToPath(new URL('./0080_one_open_bill_per_table.sql', import.meta.url)), 'utf8');
    const run = (d: PGlite) => d.exec(sql).then(() => null, (e: any) => String(e.message));
    expect(await run(fresh)).toMatch(/more than one open bill.*table t1 \(#1\): d1, d2/);
    expect(await one(fresh, `SELECT count(*)::int FROM pg_indexes WHERE indexname = 'orders_one_open_bill_per_table'`)).toBe(0);
    expect(await one(fresh, `SELECT count(*)::int FROM orders`)).toBe(2);
    // Idempotent: on a clean database it runs twice.
    expect(await run(db)).toBeNull();
  }, 60000);
});
