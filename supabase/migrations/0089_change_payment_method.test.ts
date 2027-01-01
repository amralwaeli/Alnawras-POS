/** Executes 0089 on a real Postgres (see testdb.ts). Tests run in order and share state. */
import { describe, it, expect, beforeAll } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { friendlyError } from '../../src/lib/errors';
import { makeDb, as, one, fails } from './testdb';

const DEV_A = '11111111-1111-1111-1111-111111111111', DEV_B = '22222222-2222-2222-2222-222222222222';
const SQL = readFileSync(new URL('./0089_change_payment_method.sql', import.meta.url), 'utf8');
let db: PGlite;
let n = 0;
const asA = <R>(fn: () => Promise<R>) => as(db, 'authenticated', DEV_A, fn);

/** A bill of `items` 10.00 dishes on branch A, paid with `payments` (null = left open). */
async function bill(payments: object[] | null, items = 1): Promise<string> {
  const id = `o${++n}`;
  await db.exec(`INSERT INTO orders(id, table_number, status, branch_id) VALUES ('${id}', 0, 'open', 'A');`);
  for (let i = 0; i < items; i++) {
    await db.exec(`INSERT INTO order_items(id, order_id, product_id, product_name, quantity, price, subtotal, added_by, added_by_name, branch_id)
      VALUES ('${id}-${i}', '${id}', 'p1', 'Dish', 1, 10, 10, 'u', 'U', 'A');`);
  }
  if (payments) await asA(() => db.query(`SELECT public.pay_order($1, 'A', $2::jsonb, 0, 'u', 'Cashier', NULL, 0, $3)`, [id, JSON.stringify(payments), items * 10]));
  return id;
}
const CHANGE = `SELECT public.change_payment_method($1, $2, $3, $4, $5, 'Owner')`;
const change = (o: string, from = 'cash', to = 'qr', actor = 'boss') => asA(() => one(db, CHANGE, ['A', o, from, to, actor]));
/** The refusal, which the app shows as written. */
const refused = async (o: string, from = 'cash', to: string | null = 'qr', actor: string | null = 'boss') => {
  const msg = await asA(() => fails(db, CHANGE, ['A', o, from, to, actor]));
  expect(friendlyError(msg, 'GENERIC')).toBe(msg ?? 'GENERIC');
  return msg;
};
const methods = (o: string) => one(db, `SELECT string_agg(o.payment_method || '/' || p.method, ' ') FROM orders o JOIN order_payments p ON p.order_id = o.id WHERE o.id = $1`, [o]);
const log = async (o: string) => (await db.query<any>(`SELECT p.id = c.payment_id AS same_payment, c.branch_id, from_method, to_method, c.amount::float, changed_by_id, changed_by_name
  FROM payment_method_changes c JOIN order_payments p ON p.order_id = c.order_id WHERE c.order_id = $1`, [o])).rows;
const byMethod = () => asA(() => one<any>(db, `SELECT public.get_sales_summary('A', now() - interval '1 day', now() + interval '1 day', 'UTC')->'by_method'`));

beforeAll(async () => {
  db = await makeDb();
  await db.exec(`REVOKE ALL ON payment_method_changes FROM authenticated`);   // testdb grants it by default, new projects do not
  await db.exec(SQL);   // runs twice
  await db.exec(`
    INSERT INTO organizations(id, name) VALUES ('o', 'O');
    INSERT INTO branches(id, org_id, name, enabled_features) VALUES ('A', 'o', 'A', '{"pilot": true}'), ('B', 'o', 'B', '{"pilot": true}');
    INSERT INTO branch_logins(auth_uid, branch_id) VALUES ('${DEV_A}', 'A'), ('${DEV_B}', 'B');
    INSERT INTO products(id, name, category, price, branch_id) VALUES ('p1', 'Dish', 'C', 10, 'A');
    INSERT INTO debt_accounts(id, branch_id, name) VALUES ('acc', 'A', 'Customer');
    INSERT INTO users(id, name, employment_number, role, pin, email, branch_id) VALUES
      ('boss', 'Owner', 'E1', 'admin', '1001', 'e1@x', 'A'), ('mgr', 'M', 'E2', 'manager', '1002', 'e2@x', 'A'),
      ('till', 'C', 'E3', 'cashier', '1003', 'e3@x', 'A'), ('boss-b', 'B', 'E4', 'admin', '1004', 'e4@x', 'B');
    INSERT INTO shifts(user_id, user_name, branch_id, opening_cash, status, opened_at) VALUES ('till', 'C', 'A', 0, 'open', now() - interval '1 hour');`);
}, 60000);

describe('0089 change payment method', () => {
  it('changes the bill and its payment, logs who did it, leaves other bills alone, and the totals follow', async () => {
    const o = await bill([{ method: 'cash' }], 2), other = await bill([{ method: 'cash' }]);
    expect(await byMethod()).toEqual({ cash: 30 });
    expect(await change(o)).toBe('qr');
    expect([await methods(o), await methods(other)]).toEqual(['QR/qr', 'CASH/cash']);
    expect(await byMethod()).toEqual({ cash: 10, qr: 20 });
    expect(await log(o)).toEqual([{ same_payment: true, branch_id: 'A', from_method: 'cash', to_method: 'qr', amount: 20, changed_by_id: 'boss', changed_by_name: 'Owner' }]);
    expect(await log(other)).toEqual([]);
  });

  it('the website administrator may do it too, and a bill can be changed again', async () => {
    const o = await bill([{ method: 'card' }]);
    await change(o, 'card', 'bank', 'web-admin-A');
    await change(o, 'bank', 'cash');
    expect(await methods(o)).toBe('CASH/cash');
    expect((await log(o)).length).toBe(2);
  });

  it('a bill paid by item with one payment gets the method in place of "split"', async () => {
    const o = await bill(null);
    await asA(() => db.query(`SELECT * FROM public.pay_order_items($1, $2, 'cash', NULL, 'u', 'Cashier', 'A', NULL, NULL)`, [o, [`${o}-0`]]));
    expect(await methods(o)).toBe('split/cash');
    await change(o);
    expect(await methods(o)).toBe('QR/qr');
  });

  it('the log is read by its own branch only and written by no device', async () => {
    const may = (p: string) => one(db, `SELECT has_table_privilege('authenticated', 'public.payment_method_changes', $1)`, [p]);
    expect(await may('SELECT')).toBe(true);
    for (const p of ['INSERT', 'UPDATE', 'DELETE']) expect(await may(p)).toBe(false);
    const count = () => one(db, `SELECT count(*)::int FROM payment_method_changes`);
    expect(await asA(count)).toBe(4);
    expect(await as(db, 'authenticated', DEV_B, count)).toBe(0);
    expect(await asA(() => fails(db, `DELETE FROM payment_method_changes`))).toMatch(/permission denied/);
    expect(await as(db, 'anon', null, () => fails(db, `SELECT 1 FROM payment_method_changes`))).toMatch(/permission denied/);
    expect(await as(db, 'anon', null, () => fails(db, CHANGE, ['A', 'o1', 'qr', 'cash', 'boss']))).toMatch(/permission denied/);
  });

  it('only the admin of this branch, on its own device', async () => {
    const o = await bill([{ method: 'cash' }]);
    for (const who of ['mgr', 'till', 'boss-b', 'web-admin-B', 'nobody', null]) expect(await refused(o, 'cash', 'qr', who)).toMatch(/Only the admin/);
    expect(await as(db, 'authenticated', DEV_B, () => fails(db, CHANGE, ['A', o, 'cash', 'qr', 'boss']))).toMatch(/not signed in to that branch/);
    expect(await as(db, 'authenticated', DEV_B, () => fails(db, CHANGE, ['B', o, 'cash', 'qr', 'boss-b']))).toMatch(/Only a paid bill/);
    expect(await methods(o)).toBe('CASH/cash');
  });

  it('refuses an open bill, two payments, a refunded bill and a customer account', async () => {
    expect(await refused(await bill(null))).toMatch(/Only a paid bill/);
    expect(await refused(await bill([{ method: 'cash', amount: 4 }, { method: 'card', amount: 6 }]))).toMatch(/one payment/);
    const back = await bill([{ method: 'cash' }], 2);
    await asA(() => db.query(`SELECT public.refund_order('A', $1, $2, 'cash', 'Cold', 'u', 'Cashier')`, [back, [`${back}-0`]]));
    expect(await refused(back)).toMatch(/was refunded/);
    expect(await refused(await bill([{ method: 'account', account_id: 'acc' }]), 'account')).toMatch(/customer account/);
  });

  it('refuses the same or an unknown method, and a bill that is no longer what the screen showed', async () => {
    const o = await bill([{ method: 'cash' }]);
    for (const to of ['cash', 'account', 'QR', 'cheque', null]) expect(await refused(o, 'cash', to)).toMatch(/Choose another payment method/);
    expect(await refused(o, 'card')).toBe('This bill was changed meanwhile. Open it again.');
    expect(await methods(o)).toBe('CASH/cash');
  });

  it('refuses without the pilot switch', async () => {
    const o = await bill([{ method: 'cash' }]);
    for (const features of ['{}', '{"pilot": false}']) {
      await db.query(`UPDATE branches SET enabled_features = $1 WHERE id = 'A'`, [features]);
      expect(await refused(o)).toMatch(/not switched on/);
    }
    await db.exec(`UPDATE branches SET enabled_features = '{"pilot": true}' WHERE id = 'A'`);
  });

  it('refuses a bill paid before this shift, and any bill once the shift is closed', async () => {
    const o = await bill([{ method: 'cash' }]);
    const closed = "This bill's shift is already closed, so its payment method can no longer be changed.";
    await db.exec(`UPDATE order_payments SET created_at = now() - interval '2 hours' WHERE order_id = '${o}'`);
    expect(await refused(o)).toBe(closed);
    await db.exec(`UPDATE order_payments SET created_at = now() WHERE order_id = '${o}'; UPDATE orders SET status = 'cancelled' WHERE status = 'open'; UPDATE shifts SET status = 'closed'`);
    expect(await refused(o)).toBe(closed);
    await db.exec(`INSERT INTO shifts(user_id, user_name, branch_id, opening_cash, status, opened_at) VALUES ('till', 'C', 'A', 0, 'open', now() + interval '1 second')`);
    expect(await refused(o)).toBe(closed);
    expect([await methods(o), await log(o)]).toEqual(['CASH/cash', []]);
  });
});
