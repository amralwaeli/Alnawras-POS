/** Executes 0071 on a real Postgres (see testdb.ts). Tests run in order and share state. */
import { describe, it, expect, beforeAll } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { makeDb, as, one, fails } from './testdb';

const DEV_A = '11111111-1111-1111-1111-111111111111';
let db: PGlite;
let n = 0;
const asA = <R>(fn: () => Promise<R>) => as(db, 'authenticated', DEV_A, fn);
const SQL = `SELECT public.pay_order($1, 'A', $2::jsonb, $3, 'u', 'Cashier', NULL, 0)`;
const pay = (order: string, payments: any[], discount = 0) =>
  asA(() => one<any>(db, SQL, [order, JSON.stringify(payments), discount]));
const payErr = (order: string, payments: any[], discount = 0) =>
  asA(() => fails(db, SQL, [order, JSON.stringify(payments), discount]));
const charged = (o: string) => one<number>(db, `SELECT SUM(amount)::float FROM debt_entries WHERE order_id = $1 AND kind = 'charge'`, [o]);
const paidRows = (o: string) => one<number>(db, `SELECT SUM(amount)::float FROM order_payments WHERE order_id = $1`, [o]);
const orderRow = async (o: string) => (await db.query<any>(
  `SELECT subtotal::float, discount::float, tax::float, total::float FROM orders WHERE id = $1`, [o])).rows[0];
const tax = (enabled: boolean, inclusive = false) =>
  db.exec(`UPDATE branch_settings SET tax_enabled = ${enabled}, tax_rate = 6, tax_inclusive = ${inclusive} WHERE branch_id = 'A'`);

async function bill(total: number): Promise<string> {
  const id = `o${++n}`;
  await db.exec(`INSERT INTO orders(id, table_number, status, branch_id) VALUES ('${id}', 0, 'open', 'A');
    INSERT INTO order_items(id, order_id, product_id, product_name, quantity, price, subtotal, added_by, added_by_name, branch_id)
      VALUES ('${id}-1', '${id}', 'p1', 'Dish', 1, ${total}, ${total}, 'u', 'U', 'A');`);
  return id;
}

beforeAll(async () => {
  db = await makeDb();
  await db.exec(`
    INSERT INTO organizations(id, name) VALUES ('o', 'O');
    INSERT INTO branches(id, org_id, name) VALUES ('A', 'o', 'A');
    INSERT INTO branch_logins(auth_uid, branch_id) VALUES ('${DEV_A}', 'A');
    INSERT INTO branch_settings(branch_id, tax_enabled, tax_rate, tax_inclusive) VALUES ('A', false, 0, false);
    INSERT INTO products(id, name, category, price, branch_id) VALUES ('p1', 'Dish', 'C', 10, 'A');
    INSERT INTO debt_accounts(id, branch_id, name, kind) VALUES
      ('staff', 'A', 'Staff', 'staff'), ('stud', 'A', 'Student', 'student'), ('norm', 'A', 'Normal', 'normal');`);
}, 60000);

describe('0071 account kinds', () => {
  it('kind defaults to normal and only takes the three kinds; one place holds the %', async () => {
    await db.exec(`INSERT INTO debt_accounts(id, branch_id, name) VALUES ('plain', 'A', 'Plain')`);
    expect(await one(db, `SELECT kind FROM debt_accounts WHERE id = 'plain'`)).toBe('normal');
    expect(await fails(db, `UPDATE debt_accounts SET kind = 'vip' WHERE id = 'plain'`)).toMatch(/kind_check/);
    expect(await one(db, `SELECT array_agg(public.debt_account_discount_pct(k)::int) FROM unnest(ARRAY['staff','student','normal']) k`))
      .toEqual([50, 10, 0]);
    const rows = await asA(async () => (await db.query<any>(`SELECT id, kind FROM public.debt_account_summary('A')`)).rows);
    expect(rows.find(r => r.id === 'staff').kind).toBe('staff');
  });

  it('staff: 50% off, replacing the 10% already on the bill (RM 20 -> RM 10)', async () => {
    const o = await bill(20);
    const r = await pay(o, [{ method: 'account', account_id: 'staff' }], 2);
    expect(r).toMatchObject({ discount: 10, total: 10, payment_summary: 'ACCOUNT', account_discount_pct: 50 });
    expect(await charged(o)).toBe(10);
    expect(await paidRows(o)).toBe(10);
    expect(await orderRow(o)).toEqual({ subtotal: 20, discount: 10, tax: 0, total: 10 });
  });

  it('student: 10% off', async () => {
    const o = await bill(20);
    expect(await pay(o, [{ method: 'account', account_id: 'stud' }])).toMatchObject({ discount: 2, total: 18 });
    expect(await charged(o)).toBe(18);
  });

  it('normal: unchanged (the till discount stays)', async () => {
    const o = await bill(20);
    expect(await pay(o, [{ method: 'account', account_id: 'norm' }], 2)).toMatchObject({ discount: 2, total: 18, account_discount_pct: 0 });
    expect(await charged(o)).toBe(18);
  });

  it('an old tablet sending the full amount still ends discounted', async () => {
    const o = await bill(20);
    expect(await pay(o, [{ method: 'account', account_id: 'staff', amount: 20 }])).toMatchObject({ total: 10 });
    expect(await charged(o)).toBe(10);
    const m = await bill(30);                          // old mix: cash 10 + account 20 of RM 30 -> account pays 5
    const r = await pay(m, [{ method: 'cash', amount: 10 }, { method: 'account', account_id: 'staff', amount: 20 }]);
    expect(r).toMatchObject({ total: 15, payment_summary: 'CASH 10.00 + ACCOUNT 5.00' });
    expect(await charged(m)).toBe(5);
    const big = await bill(10);                        // cash alone covers the discounted bill: refused, bill stays open
    expect(await payErr(big, [{ method: 'cash', amount: 8 }, { method: 'account', account_id: 'staff', amount: 2 }]))
      .toMatch(/only 5/);
    expect(await one(db, `SELECT status FROM orders WHERE id = $1`, [big])).toBe('open');
  });

  it('tax exclusive: 50% off the items, then 6% on top', async () => {
    await tax(true, false);
    const o = await bill(100);
    expect(await pay(o, [{ method: 'account', account_id: 'staff', amount: 106 }], 10)).toMatchObject({ discount: 50, tax: 3, total: 53 });
    expect(await charged(o)).toBe(53);
    expect(await orderRow(o)).toEqual({ subtotal: 100, discount: 50, tax: 3, total: 53 });
  });

  it('tax inclusive: 10% off, tax inside the total', async () => {
    await tax(true, true);
    const o = await bill(106);
    expect(await pay(o, [{ method: 'account', account_id: 'stud' }])).toMatchObject({ discount: 10.6, tax: 5.4, total: 95.4 });
    expect(await charged(o)).toBe(95.4);
    await tax(false);
  });

  it('refunding a discounted account bill returns the discounted amount to the account', async () => {
    const o = await bill(40);
    await pay(o, [{ method: 'account', account_id: 'staff' }]);
    const before = await one<number>(db, `SELECT public._debt_balance('staff')::float`);
    const r = await asA(() => one<any>(db, `SELECT public.refund_order('A', $1, NULL, 'account', 'Wrong dish', 'c1', 'Sara')`, [o]));
    expect(Number(r.amount)).toBe(20);
    expect(await one<number>(db, `SELECT public._debt_balance('staff')::float`)).toBe(before - 20);
  });
});
