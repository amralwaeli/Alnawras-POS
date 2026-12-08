/** Executes 0076 on a real Postgres (see testdb.ts). */
import { describe, it, expect, beforeAll } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { makeDb, as, fails, one } from './testdb';

const DEV = '11111111-1111-1111-1111-111111111111';
const id = (n: number) => `item-00000000-0000-0000-0000-00000000000${n}`;
let db: PGlite;
const send = (items: any[], deadline: number | null = null) => as(db, 'authenticated', DEV, () => fails(db,
  `SELECT * FROM public.submit_order_items('o1', 'A', 'w1', 'Ali', $1::jsonb, $2)`, [JSON.stringify(items), deadline]));
const claim = () => as(db, 'authenticated', DEV, async () =>
  (await db.query<any>(`SELECT public.claim_print_jobs('A') AS r`)).rows[0].r.items.map((i: any) => i.id));
const nowMs = () => Date.now();
const send2 = (order: string, items: any[]) => as(db, 'authenticated', DEV, () => fails(db,
  `SELECT * FROM public.submit_order_items($1, 'A', 'w2', 'Mona', $2::jsonb)`, [order, JSON.stringify(items)]));

beforeAll(async () => {
  db = await makeDb();
  await db.exec(`
    INSERT INTO organizations(id, name) VALUES ('o', 'O');
    INSERT INTO branches(id, org_id, name) VALUES ('A', 'o', 'A');
    INSERT INTO branch_logins(auth_uid, branch_id) VALUES ('${DEV}', 'A');
    INSERT INTO products(id, name, category, price, branch_id, station, track_stock, stock)
      VALUES ('fish', 'Fish', 'Seafood', 20, 'A', 'kitchen', true, 10);
    INSERT INTO orders(id, table_number, status, order_type, branch_id, subtotal, tax, total)
      VALUES ('o1', 5, 'open', 'dine-in', 'A', 0, 0, 0);`);
}, 60000);

describe('0076 send deadline', () => {
  it('a send that arrives after its deadline saves nothing and says the server time', async () => {
    const err = await send([{ product_id: 'fish', quantity: 2, client_id: id(1) }], nowMs() - 500);
    expect(err).toMatch(/^Sent too late \(server_ms=\d{13}\)$/);
    expect(await one(db, `SELECT count(*)::int FROM order_items`)).toBe(0);
    expect(await one(db, `SELECT stock FROM products WHERE id = 'fish'`)).toBe(10);   // stock not taken
    expect(await one(db, `SELECT total::int FROM orders WHERE id = 'o1'`)).toBe(0);
  });

  it('the queue replay of that send (printed offline, no deadline) is saved printed: the station prints nothing', async () => {
    expect(await send([{ product_id: 'fish', quantity: 2, client_id: id(1), printed: true }])).toBeNull();
    expect(await one(db, `SELECT printed_at IS NOT NULL FROM order_items WHERE id = $1`, [id(1)])).toBe(true);
    expect(await claim()).toEqual([]);
  });

  it('a send within its deadline is saved as before, and the station prints it', async () => {
    expect(await send([{ product_id: 'fish', quantity: 1, client_id: id(2) }], nowMs() + 60_000)).toBeNull();
    expect(await claim()).toEqual([id(2)]);
  });

  it('a slow send saved in time, then the replay of the offline print, marks it printed before the station claims it', async () => {
    expect(await send([{ product_id: 'fish', quantity: 1, client_id: id(3) }], nowMs() + 60_000)).toBeNull();
    expect(await send([{ product_id: 'fish', quantity: 1, client_id: id(3), printed: true }])).toBeNull();   // deduped
    expect(await one(db, `SELECT count(*)::int FROM order_items WHERE id = $1`, [id(3)])).toBe(1);
    expect(await claim()).toEqual([]);
  });

  it('old 5-argument callers still work, and anon cannot call it', async () => {
    expect(await as(db, 'authenticated', DEV, () => fails(db,
      `SELECT * FROM public.submit_order_items('o1', 'A', 'w1', 'Ali', $1::jsonb)`, [JSON.stringify([{ product_id: 'fish', quantity: 1 }])]))).toBeNull();
    expect(await one(db, `SELECT count(*)::int FROM pg_proc WHERE proname = 'submit_order_items'`)).toBe(1);
    expect(await as(db, 'anon', null, () => fails(db, `SELECT * FROM public.submit_order_items('o1', 'A', 'w1', 'Ali', '[]'::jsonb)`))).toMatch(/permission denied/);
  });

  it('server_time_ms is the server clock, for signed-in devices only', async () => {
    const t = Number(await as(db, 'authenticated', DEV, () => one(db, `SELECT public.server_time_ms()`)));
    expect(Math.abs(t - Date.now())).toBeLessThan(5000);
    expect(await as(db, 'anon', null, () => fails(db, `SELECT public.server_time_ms()`))).toMatch(/permission denied/);
  });

  describe('drop_empty_bill', () => {
    const drop = (order: string, branch = 'A') => as(db, 'authenticated', DEV, async () =>
      (await db.query<any>(`SELECT public.drop_empty_bill($1, $2) AS r`, [branch, order])).rows[0].r);
    const bill = (id: string) => db.exec(`INSERT INTO orders(id, table_number, status, order_type, branch_id, subtotal, tax, total, table_id)
      VALUES ('${id}', 9, 'open', 'dine-in', 'A', 0, 0, 0, NULL)`);
    const exists = async (id: string) => (await one(db, `SELECT count(*)::int FROM orders WHERE id = $1`, [id])) === 1;

    it('deletes an empty open bill of the device own branch, nothing else', async () => {
      await bill('e1');
      expect(await as(db, 'authenticated', DEV, () => fails(db, `SELECT public.drop_empty_bill('B', 'e1')`))).toMatch(/not signed in to that branch/);
      expect(await drop('e1')).toBe(true);
      expect(await exists('e1')).toBe(false);
      expect(await drop('o1')).toBe(false);                    // has items
      expect(await exists('o1')).toBe(true);
      await bill('e2');
      await db.exec(`INSERT INTO order_payments(id, order_id, amount, method, branch_id) VALUES ('pay1', 'e2', 0, 'cash', 'A')`);
      expect(await drop('e2')).toBe(false);                    // has a payment
      expect(await as(db, 'anon', null, () => fails(db, `SELECT public.drop_empty_bill('A', 'e2')`))).toMatch(/permission denied/);
    });

    it('items another device adds first keep the bill: the check and delete are one step under the bill lock', async () => {
      await bill('e3');
      // The other device's submit_order_items has committed its line just before this call (it holds the same
      // row lock while adding, so it can only land before or after the whole drop, never between).
      expect(await send2('e3', [{ product_id: 'fish', quantity: 1 }])).toBeNull();
      expect(await drop('e3')).toBe(false);
      expect(await one(db, `SELECT count(*)::int FROM order_items WHERE order_id = 'e3'`)).toBe(1);
    });
  });
});
