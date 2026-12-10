/** Executes 0079 on a real Postgres (see testdb.ts). Tests run in order and share state. */
import { describe, it, expect, beforeAll } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { makeDb, as, one, fails } from './testdb';

const DEV_A = '11111111-1111-1111-1111-111111111111';
let db: PGlite;
let n = 0;
const asA = <R>(fn: () => Promise<R>) => as(db, 'authenticated', DEV_A, fn);
const SQL9 = `SELECT public.pay_order($1, 'A', '[{"method":"cash"}]'::jsonb, $2, 'u', 'Cashier', NULL, 0, $3)`;
const pay = (o: string, expected: number | null, discount = 0) => asA(() => one<any>(db, SQL9, [o, discount, expected]));
const payErr = (o: string, expected: number | null, discount = 0) => asA(() => fails(db, SQL9, [o, discount, expected]));
const state = async (o: string) => (await db.query<any>(
  `SELECT o.status, o.bill_number, (SELECT count(*)::int FROM order_payments WHERE order_id = o.id) AS payments,
          (SELECT bool_or(paid) FROM order_items WHERE order_id = o.id) AS paid
     FROM orders o WHERE o.id = $1`, [o])).rows[0];

async function bill(...prices: number[]): Promise<string> {
  const id = `o${++n}`;
  await db.exec(`INSERT INTO orders(id, table_number, status, branch_id) VALUES ('${id}', 0, 'open', 'A');`);
  for (const [i, p] of prices.entries()) {
    await db.exec(`INSERT INTO order_items(id, order_id, product_id, product_name, quantity, price, subtotal, added_by, added_by_name, branch_id)
      VALUES ('${id}-${i}', '${id}', 'p1', 'Dish', 1, ${p}, ${p}, 'u', 'U', 'A');`);
  }
  return id;
}

beforeAll(async () => {
  db = await makeDb();
  await db.exec(`
    INSERT INTO organizations(id, name) VALUES ('o', 'O');
    INSERT INTO branches(id, org_id, name) VALUES ('A', 'o', 'A');
    INSERT INTO branch_logins(auth_uid, branch_id) VALUES ('${DEV_A}', 'A');
    INSERT INTO branch_settings(branch_id, tax_enabled, tax_rate, tax_inclusive) VALUES ('A', true, 6, false);
    INSERT INTO products(id, name, category, price, branch_id) VALUES ('p1', 'Dish', 'C', 10, 'A');`);
}, 60000);

describe('0079 pay_order expected total', () => {
  it('pays when the total matches (after discount and tax)', async () => {
    const o = await bill(50);
    // (50 - 5) + 6% = 47.70
    expect(await pay(o, 47.7, 5)).toMatchObject({ subtotal: 50, discount: 5, tax: 2.7, total: 47.7 });
    expect(await state(o)).toMatchObject({ status: 'completed', payments: 1, paid: true });
  });

  it('refuses when an item was added since the till showed the bill, and changes nothing', async () => {
    const o = await bill(50, 5);                       // the till still shows 50 + 6% = 53.00; the bill is 58.30
    expect(await payErr(o, 53)).toMatch(/^bill_changed: The bill changed \(now RM 58\.30\)/);
    expect(await state(o)).toMatchObject({ status: 'open', bill_number: null, payments: 0, paid: false });
    expect(await pay(o, 58.3)).toMatchObject({ total: 58.3 });   // after a refresh it pays
  });

  it('half a cent either way is the same total; more is not', async () => {
    const o = await bill(10);                          // 10.60
    expect(await payErr(o, 10.61)).toMatch(/bill_changed/);
    expect(await pay(o, 10.604)).toMatchObject({ total: 10.6 });
  });

  it('NULL expected total and the old 8-arg call both pay as before', async () => {
    const o = await bill(20, 5);
    expect(await pay(o, null)).toMatchObject({ total: 26.5 });
    const old = await bill(20);
    expect(await asA(() => one<any>(db,
      `SELECT public.pay_order($1, 'A', '[{"method":"card"}]'::jsonb, 0, 'u', 'Cashier', NULL, 0)`, [old])))
      .toMatchObject({ total: 21.2, payment_summary: 'CARD' });
  });

  it('the 9-arg form is for signed-in devices only', async () => {
    const o = await bill(10);
    expect(await as(db, 'anon', null, () => fails(db, SQL9, [o, 0, 10.6]))).toMatch(/permission denied/);
  });
});
