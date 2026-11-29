/** Executes 0065 on a real Postgres (see testdb.ts). */
import { describe, it, expect, beforeAll } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { makeDb, as } from './testdb';

const DEV_A = '11111111-1111-1111-1111-111111111111';
let db: PGlite;
const claim = async () => as(db, 'authenticated', DEV_A, async () => (await db.query<any>(`SELECT public.claim_print_jobs('A') AS r`)).rows[0].r);
const send = (order: string) => as(db, 'authenticated', DEV_A, () => db.query(
  `SELECT * FROM public.submit_order_items($1, 'A', 'w1', 'Hameed', $2::jsonb)`,
  [order, JSON.stringify([{ product_id: 'tea', quantity: 1, notes: 'no sugar' }])]));

beforeAll(async () => {
  db = await makeDb();
  await db.exec(`
    INSERT INTO organizations(id, name) VALUES ('o', 'O');
    INSERT INTO branches(id, org_id, name) VALUES ('A', 'o', 'A');
    INSERT INTO branch_logins(auth_uid, branch_id) VALUES ('${DEV_A}', 'A');
    INSERT INTO products(id, name, category, price, branch_id, station) VALUES ('tea', 'Tea', 'Drinks', 2, 'A', 'juice');
    INSERT INTO orders(id, table_number, status, order_type, branch_id, subtotal, tax, total, bill_number, customer_name)
      VALUES ('t1', 0, 'open', 'takeaway', 'A', 0, 0, 0, '0041', 'Abu Ali'),
             ('d1', 5, 'open', 'dine-in', 'A', 0, 0, 0, NULL, NULL);`);
}, 60000);

describe('0065 takeaway customer name', () => {
  it('sends the order customer_name with each item, null when there is none', async () => {
    await send('t1'); await send('d1');
    const r = await claim();
    expect(r.items.find((i: any) => i.order_id === 't1')).toMatchObject({ customer_name: 'Abu Ali', bill_number: '0041', notes: 'no sugar', station: 'juice' });
    expect(r.items.find((i: any) => i.order_id === 'd1')).toMatchObject({ customer_name: null, table_number: 5 });
  });

  it('keeps the name on a later send and on cancel tickets', async () => {
    await send('t1');
    const r = await claim();
    expect(r.items).toHaveLength(1);
    expect(r.items[0]).toMatchObject({ customer_name: 'Abu Ali', add_on: true });
    await db.query(`UPDATE order_items SET printed_at = now() WHERE order_id = 't1'`);
    await db.query(`UPDATE order_items SET status = 'cancelled', cancelled_by_name = 'Ali' WHERE id = $1`, [r.items[0].id]);
    const c = await claim();
    expect(c.cancels[0]).toMatchObject({ customer_name: 'Abu Ali', bill_number: '0041' });
  });
});
