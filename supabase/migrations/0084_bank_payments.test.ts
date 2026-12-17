/** Executes 0084 on a real Postgres (see testdb.ts). Tests run in order and share state. */
import { describe, it, expect, beforeAll } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { makeDb, as, one, fails } from './testdb';

const DEV_A = '11111111-1111-1111-1111-111111111111';
const SQL = readFileSync(new URL('./0084_bank_payments.sql', import.meta.url), 'utf8');
let db: PGlite, before: any[];
let n = 0;
const asA = <R>(fn: () => Promise<R>) => as(db, 'authenticated', DEV_A, fn);
const functions = async () => (await db.query<any>(`
  SELECT p.oid::regprocedure::text AS name, replace(p.prosrc, chr(13), '') AS prosrc, p.prosecdef, p.proconfig, p.proacl::text AS acl, p.provolatile, p.proowner
    FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace ORDER BY 1`)).rows;

/** An open bill with one 10.00 item per entry. */
async function bill(items: number): Promise<string> {
  const id = `o${++n}`;
  await db.exec(`INSERT INTO orders(id, table_number, status, branch_id) VALUES ('${id}', 0, 'open', 'A');`);
  for (let i = 0; i < items; i++) {
    await db.exec(`INSERT INTO order_items(id, order_id, product_id, product_name, quantity, price, subtotal, added_by, added_by_name, branch_id)
      VALUES ('${id}-${i}', '${id}', 'p1', 'Dish', 1, 10, 10, 'u', 'U', 'A');`);
  }
  return id;
}
const PAY = `SELECT public.pay_order($1, 'A', $2::jsonb, 0, 'u', 'Cashier', NULL, 0, $3)`;
const REFUND = `SELECT public.refund_order('A', $1, $2, $3, 'Cold', 'u', 'Cashier')`;
const payments = async (o: string) => (await db.query<any>(`SELECT method, amount::float FROM order_payments WHERE order_id = $1 ORDER BY amount`, [o])).rows;
const stored = (o: string) => one(db, `SELECT status || ' ' || payment_method FROM orders WHERE id = $1`, [o]);
const summary = () => asA(() => one<any>(db, `SELECT public.get_sales_summary('A', now() - interval '1 day', now() + interval '1 day', 'UTC')`));

beforeAll(async () => {
  db = await makeDb('0083_shift_delivery_sales.sql');
  await db.exec(`
    INSERT INTO organizations(id, name) VALUES ('o', 'O');
    INSERT INTO branches(id, org_id, name) VALUES ('A', 'o', 'A');
    INSERT INTO branch_logins(auth_uid, branch_id) VALUES ('${DEV_A}', 'A');
    INSERT INTO products(id, name, category, price, branch_id) VALUES ('p1', 'Dish', 'C', 10, 'A');`);
  before = await functions();
}, 60000);

describe('0084 bank payments', () => {
  it('without it, a bank payment is refused and the bill stays open', async () => {
    const o = await bill(1);
    expect(await asA(() => fails(db, PAY, [o, '[{"method":"bank"}]', 10]))).toMatch(/Unknown payment method bank/);
    expect(await one(db, `SELECT status FROM orders WHERE id = $1`, [o])).toBe('open');
  });

  it('changes only the method lists: same functions, code, security, search_path and grants; runs twice', async () => {
    await db.exec(SQL);
    await db.exec(SQL);
    const same = (s: string) => s.replace("'qr', 'bank', 'account'", "'qr', 'account'").replace(/cash, card, QR or bank/g, 'cash, card or QR');
    const after = await functions();
    expect(after.filter((f, i) => f.prosrc !== before[i]?.prosrc).map(f => f.name.split('(')[0])).toEqual(['pay_order', 'refund_order']);
    expect(after.map(f => ({ ...f, prosrc: same(f.prosrc) }))).toEqual(before);
  });

  it('pays a whole bill, one guest\'s items and part of a mixed bill by bank', async () => {
    const whole = await bill(1), split = await bill(2), mixed = await bill(3);
    await asA(() => db.query(PAY, [whole, '[{"method":"bank"}]', 10]));
    expect([await stored(whole), await payments(whole)]).toEqual(['completed BANK', [{ method: 'bank', amount: 10 }]]);

    for (const [i, m] of ['bank', 'cash'].entries()) {
      await asA(() => db.query(`SELECT * FROM public.pay_order_items($1, $2, $3, NULL, 'u', 'Cashier', 'A', NULL, NULL)`, [split, [`${split}-${i}`], m]));
    }
    expect((await payments(split)).map(p => p.method).sort()).toEqual(['bank', 'cash']);
    expect(await one(db, `SELECT status FROM orders WHERE id = $1`, [split])).toBe('completed');

    await asA(() => db.query(PAY, [mixed, '[{"method":"cash","amount":12},{"method":"bank","amount":18}]', 30]));
    expect([await stored(mixed), await payments(mixed)]).toEqual(['completed CASH 12.00 + BANK 18.00', [{ method: 'cash', amount: 12 }, { method: 'bank', amount: 18 }]]);
  });

  it('bank is a total of its own; the cash total, which the drawer is counted against, has none of it', async () => {
    expect((await summary()).by_method).toEqual({ cash: 22, bank: 38 });
    const o = await bill(4);
    await asA(() => db.query(PAY, [o, '[{"method":"bank"}]', 40]));
    expect((await summary()).by_method).toEqual({ cash: 22, bank: 78 });
    await asA(() => db.query(REFUND, [o, [`${o}-0`], 'bank']));
    const s = await summary();
    expect([s.by_method, s.refunds_by_method]).toEqual([{ cash: 22, bank: 78 }, { bank: 10 }]);
  });

  it('the other methods still work, and an unknown one is still refused', async () => {
    const o = await bill(1);
    expect(await asA(() => fails(db, PAY, [o, '[{"method":"cheque"}]', 10]))).toMatch(/Unknown payment method cheque/);
    await asA(() => db.query(PAY, [o, '[{"method":"card"}]', 10]));
    expect(await asA(() => fails(db, REFUND, [o, null, 'cheque']))).toMatch(/Invalid refund method/);
    expect(await fails(db, `INSERT INTO refunds(id, branch_id, order_id, item_ids, amount, method, reason) VALUES ('x', 'A', '${o}', '{}', 1, 'cheque', 'r')`)).toMatch(/refunds_method_check/);
    expect(await asA(() => fails(db, REFUND, [o, null, 'qr']))).toBeNull();
  });
});
