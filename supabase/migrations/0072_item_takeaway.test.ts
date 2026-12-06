/** Executes 0072 on a real Postgres (see testdb.ts). Tests run in order and share state. */
import { describe, it, expect, beforeAll } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { makeDb, as, one } from './testdb';

const DEV_A = '11111111-1111-1111-1111-111111111111';
let db: PGlite;
const send = (items: any[]) => as(db, 'authenticated', DEV_A, async () => (await db.query<any>(
  `SELECT * FROM public.submit_order_items('o1', 'A', 'w1', 'Hameed', $1::jsonb)`, [JSON.stringify(items)])).rows);
const claim = () => as(db, 'authenticated', DEV_A, async () => (await db.query<any>(`SELECT public.claim_print_jobs('A') AS r`)).rows[0].r);
const flag = (id: string) => one<boolean>(db, `SELECT takeaway FROM order_items WHERE id = $1`, [id]);

beforeAll(async () => {
  db = await makeDb();
  await db.exec(`
    INSERT INTO organizations(id, name) VALUES ('o', 'O');
    INSERT INTO branches(id, org_id, name) VALUES ('A', 'o', 'A');
    INSERT INTO branch_logins(auth_uid, branch_id) VALUES ('${DEV_A}', 'A');
    INSERT INTO products(id, name, category, price, branch_id) VALUES ('chicken', 'Chicken', 'Mains', 10, 'A');
    INSERT INTO orders(id, table_number, status, order_type, branch_id, subtotal, tax, total)
      VALUES ('o1', 4, 'open', 'dine-in', 'A', 0, 0, 0);`);
}, 60000);

describe('0072 item takeaway', () => {
  it('stores the flag at the same price; an old payload (or a non-true value) stores false', async () => {
    const rows = await send([
      { product_id: 'chicken', quantity: 3, client_id: 'item-00000000-0000-0000-0000-000000000001' },
      { product_id: 'chicken', quantity: 1, takeaway: true, client_id: 'item-00000000-0000-0000-0000-000000000002' },
      { product_id: 'chicken', quantity: 1, takeaway: 'yes', client_id: 'item-00000000-0000-0000-0000-000000000003' },
    ]);
    expect(rows.map(r => Number(r.price))).toEqual([10, 10, 10]);
    expect(await flag('item-00000000-0000-0000-0000-000000000001')).toBe(false);
    expect(await flag('item-00000000-0000-0000-0000-000000000002')).toBe(true);
    expect(await flag('item-00000000-0000-0000-0000-000000000003')).toBe(false);
    expect(Number(await one(db, `SELECT total FROM orders WHERE id = 'o1'`))).toBe(50);
    expect(await one(db, `SELECT is_nullable FROM information_schema.columns WHERE table_name = 'order_items' AND column_name = 'takeaway'`)).toBe('NO');
  });

  it('claim_print_jobs returns takeaway on item rows', async () => {
    const r = await claim();
    // One insert = one created_at, so the claim's order among these rows is not fixed.
    expect(r.items.map((i: any) => `${i.quantity}:${i.takeaway}`).sort()).toEqual(['1:false', '1:true', '3:false']);
  });

  it('split_order_item keeps the flag on both halves', async () => {
    await db.exec(`UPDATE order_items SET printed_at = now(), print_claimed_at = NULL;
                   UPDATE order_items SET quantity = 2, subtotal = 20 WHERE id = 'item-00000000-0000-0000-0000-000000000002'`);
    const id = await as(db, 'authenticated', DEV_A, async () => (await db.query<any>(
      `SELECT public.split_order_item('A', 'o1', 'item-00000000-0000-0000-0000-000000000002', 1) AS r`)).rows[0].r as string);
    expect([await flag(id), await flag('item-00000000-0000-0000-0000-000000000002')]).toEqual([true, true]);
  });

  it('a cancelled takeaway line carries it on the cancel ticket', async () => {
    await db.exec(`UPDATE order_items SET status = 'cancelled', cancelled_by_name = 'Ali' WHERE id = 'item-00000000-0000-0000-0000-000000000002'`);
    const r = await claim();
    expect(r.cancels).toEqual([expect.objectContaining({ id: 'item-00000000-0000-0000-0000-000000000002', takeaway: true })]);
  });
});
