/** Executes 0086 on a real Postgres (see testdb.ts). Tests run in order and share state. */
import { describe, it, expect, beforeAll } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { makeDb, as, one, fails } from './testdb';

const DEV = { A: '11111111-1111-1111-1111-111111111111', T: '33333333-3333-3333-3333-333333333333' } as const;   // no tax / 6% exclusive
type B = keyof typeof DEV;
const CUSTOMER = '99999999-9999-9999-9999-999999999999';
const SQL = readFileSync(new URL('./0086_free_bills.sql', import.meta.url), 'utf8');
let db: PGlite, before: any[];
let n = 0;
const functions = async () => (await db.query<any>(`
  SELECT p.oid::regprocedure::text AS name, p.prosrc, pg_get_function_result(p.oid) AS result, p.prosecdef, p.proconfig, p.proacl::text AS acl, p.provolatile, p.proowner
    FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace ORDER BY 1`)).rows;

/** An open bill at its own occupied table, one item per price (ids <bill>-0..n). */
async function bill(prices: number[], b: B = 'A', type = 'dine-in'): Promise<string> {
  const id = `o${++n}`;
  await db.exec(`
    INSERT INTO tables(id, number, capacity, branch_id, status, current_order_id, ordering_enabled) VALUES ('t-${id}', ${n}, 4, '${b}', 'occupied', '${id}', true);
    INSERT INTO qr_sessions(id, table_id, active, branch_id) VALUES ('s-${id}', 't-${id}', true, '${b}');
    INSERT INTO orders(id, table_id, table_number, status, order_type, branch_id) VALUES ('${id}', 't-${id}', ${n}, 'open', '${type}', '${b}');`);
  for (const [i, p] of prices.entries()) {
    await db.exec(`INSERT INTO order_items(id, order_id, product_id, product_name, quantity, price, subtotal, added_by, added_by_name, branch_id)
      VALUES ('${id}-${i}', '${id}', 'p1', 'Dish', 1, ${p}, ${p}, 'u', 'U', '${b}');`);
  }
  return id;
}
/** As the till sends it: the default method, no amount, the total on the screen. */
const PAY = `SELECT public.pay_order($1, $2, $3::jsonb, $4, 'u', 'Cashier', $5, $6, $7) AS r`;
const CASH = '[{"method":"cash"}]';
const pay = (o: string, total: number, b: B = 'A', payments = CASH, discount = 0) =>
  as(db, 'authenticated', DEV[b], async () => (await db.query<any>(PAY, [o, b, payments, discount, null, 0, total])).rows[0].r);
const refused = (o: string, total: number) =>
  as(db, 'authenticated', DEV.A, () => fails(db, PAY, [o, 'A', CASH, 0, null, 0, total]));
const ITEMS = `SELECT * FROM public.pay_order_items($1, $2, $3, NULL, 'u', 'Cashier', $4, NULL, NULL)`;
const payItems = (o: string, items: number[], b: B = 'A', method = 'cash') =>
  as(db, 'authenticated', DEV[b], async () => (await db.query<any>(ITEMS, [o, items.map(i => `${o}-${i}`), method, b])).rows[0]);
const state = (o: string) => one(db, `
  SELECT o.status || ' ' || COALESCE(o.payment_status, '-') || ' ' || COALESCE(o.payment_method, '-') || ' ' || o.subtotal || ' ' || o.tax || ' ' || o.total
         || ' | ' || t.status || ' ' || COALESCE(t.current_order_id, '-') || ' ' || t.ordering_enabled || ' ' || s.active
    FROM orders o JOIN tables t ON t.id = 't-' || o.id JOIN qr_sessions s ON s.table_id = t.id WHERE o.id = $1`, [o]);
const FREED = '| available - false false';
const amounts = async (o: string) => (await db.query<any>(`SELECT method, amount::float FROM order_payments WHERE order_id = $1 ORDER BY amount`, [o])).rows;
const report = (fn: string, b: B = 'A') => as(db, 'authenticated', DEV[b], () => one<any>(db, `SELECT public.${fn}('${b}', now() - interval '1 day', now() + interval '1 day', 'UTC')`));

const SEED = `
  INSERT INTO organizations(id, name) VALUES ('o', 'O');
  INSERT INTO branches(id, org_id, name) VALUES ('A', 'o', 'A'), ('T', 'o', 'T');
  INSERT INTO branch_logins(auth_uid, branch_id) VALUES ('${DEV.A}', 'A'), ('${DEV.T}', 'T');
  INSERT INTO branch_settings(branch_id, tax_enabled, tax_rate, tax_inclusive) VALUES ('A', false, 0, false), ('T', true, 6, false);
  INSERT INTO customers(id, name, phone, branch_id, points_balance) VALUES ('${CUSTOMER}', 'C', '1', 'A', 500);
  INSERT INTO debt_accounts(id, branch_id, name, kind) VALUES ('d1', 'A', 'N', 'normal'), ('d2', 'A', 'S', 'staff');
  INSERT INTO products(id, name, category, price, branch_id) VALUES ('p1', 'Dish', 'C', 10, 'A');`;
/** Every branch's switch; null = the key is not there. */
const pilot = (v: boolean | null) => db.exec(
  `UPDATE branches SET enabled_features = (enabled_features - 'pilot') ${v === null ? '' : `|| '{"pilot": ${v}}'`}`);

/** Many kinds of bills paid on `on`: every answer or error text, then every row of every table (random ids and times masked). */
async function payEverything(on: PGlite) {
  db = on; n = 0;
  const out: any[] = [];
  const call = (b: B, sql: string, params: any[]) => as(db, 'authenticated', DEV[b], async () => {
    try { out.push((await db.query<any>(sql, params)).rows); } catch (e: any) { out.push(e.message); }
  });
  const acct = (id: string) => `[{"method":"account","account_id":"${id}"}]`;
  const whole: [number[], B, string, number, string | null, number, number | null][] = [
    // prices, branch, payments, discount, customer, points, expected total
    [[], 'A', CASH, 0, null, 0, 0], [[0], 'A', CASH, 0, null, 0, 0], [[0, 0], 'T', CASH, 0, null, 0, null], [[0], 'A', '[]', 5, null, 0, 0],
    [[0], 'A', CASH, 0, CUSTOMER, 200, 0], [[0], 'A', acct('d1'), 0, null, 0, 0], [[0], 'A', acct('d2'), 0, null, 0, 0], [[-5], 'A', CASH, 0, null, 0, -5],
    [[10], 'A', CASH, 0, null, 0, 10], [[10, 0], 'A', '[{"method":"card"}]', 0, null, 0, 10], [[10, 4.35], 'T', CASH, 1.5, null, 0, null],
    [[10], 'A', CASH, 10, null, 0, 0], [[10], 'T', '[]', 99, null, 0, 0], [[10], 'A', CASH, 0, null, 0, 9], [[10], 'A', '[]', 0, null, 0, 10],
    [[10, 5], 'A', '[{"method":"cash","amount":5},{"method":"bank","amount":10}]', 0, null, 0, 15], [[10], 'A', '[{"method":"cash","amount":4}]', 0, null, 0, 10],
    [[10], 'A', acct('d1'), 0, null, 0, 10], [[10, 0], 'A', acct('d2'), 3, CUSTOMER, 100, 5], [[10], 'A', acct('none'), 0, null, 0, 10],
    [[20], 'A', CASH, 0, CUSTOMER, 200, 18], [[20], 'A', CASH, 0, CUSTOMER, 0, 20], [[20], 'A', CASH, 0, CUSTOMER, 5000, null], [[1], 'A', CASH, 0, CUSTOMER, 100, 0],
  ];
  for (const [prices, b, payments, discount, customer, points, expected] of whole) {
    const o = await bill(prices, b);
    await call(b, PAY, [o, b, payments, discount, customer, points, expected]);
    await call(b, `SELECT public.pay_order($1, $2, $3::jsonb, $4, 'u', 'Cashier', $5, $6) AS r`, [o, b, payments, discount, customer, points]);   // 8-arg; or "already paid"
  }
  const split: [number[], B, [number[], string, number | null, number | null][]][] = [
    // prices, branch, guests: items, method, their %, their RM
    [[0], 'A', [[[0], 'cash', null, null]]], [[0, 10], 'A', [[[0], 'cash', null, null], [[1], 'cash', null, null], [[0], 'card', 10, null]]],
    [[0, 10], 'T', [[[0, 1], 'qr', null, null]]], [[10, 20, 5], 'T', [[[0], 'cash', 10, null], [[1], 'bank', null, 5], [[2], 'card', null, null]]],
    [[10, 5], 'A', [[[0], 'cash', 100, null], [[0], 'cash', null, null], [[1], 'cash', null, 99]]], [[10], 'A', [[[], 'cash', null, null], [[0], 'cash', 5, 5]]],
  ];
  for (const [prices, b, guests] of split) {
    const o = await bill(prices, b);
    for (const [items, method, pct, rm] of guests) {
      await call(b, `SELECT * FROM public.pay_order_items($1, $2, $3, NULL, 'u', 'Cashier', $4, $5, $6)`, [o, items.map(i => `${o}-${i}`), method, b, pct, rm]);
    }
    await call(b, PAY, [o, b, CASH, 0, null, 0, null]);   // partly paid, already paid or refused
  }
  const pickup = await bill([0], 'A', 'pickup');
  await db.exec(`UPDATE orders SET payment_status = 'paid', approved_total = 0 WHERE id = '${pickup}'`);
  await call('A', `SELECT public.pickup_mark_picked($1, 'A', 'u', 'U')`, [pickup]);

  const tables = (await db.query<any>(`SELECT table_name t FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY 1`)).rows;
  const mask = (s: string) => s.replace(/opay-\w+/g, 'opay').replace(/\d{4}-\d\d-\d\d[T ][\d:.]+(\+[\d:]+|Z)?/g, 'time')
    .replace(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, u => u === CUSTOMER ? u : 'uuid');
  const rows: Record<string, string[]> = {};
  for (const { t } of tables) rows[t] = (await db.query<any>(`SELECT to_jsonb(x)::text j FROM public."${t}" x`)).rows.map(r => mask(r.j)).sort();
  return { answers: out.map(a => mask(JSON.stringify(a))), rows };
}

beforeAll(async () => {
  db = await makeDb('0085_shift_shopee_sales.sql');
  await db.exec(SEED);
  before = await functions();
}, 60000);

describe('0086 free bills', () => {
  it('without it, a free bill can be closed neither whole nor by item', async () => {
    const o = await bill([0]);
    expect(await refused(o, 0)).toMatch(/Nothing to pay on this bill/);
    await expect(payItems(o, [0])).rejects.toThrow(/Nothing to pay/);
  });

  it('changes two functions only, not their results, security, search_path or grants; runs twice', async () => {
    await db.exec(SQL);
    await db.exec(SQL);
    const after = await functions();
    expect(after.filter((f, i) => f.prosrc !== before[i]?.prosrc).map(f => f.name.split('(')[0])).toEqual(['_pay_order_items_impl', 'pay_order']);
    const rest = (rows: any[]) => rows.map(({ prosrc, ...f }) => f);
    expect(rest(after)).toEqual(rest(before));
  });

  it.each([null, false])('switch %s: a free bill is still refused with the same words', async v => {
    await pilot(v);
    const o = await bill([0]);
    expect(await refused(o, 0)).toBe('Nothing to pay on this bill');
    await expect(payItems(o, [0])).rejects.toThrow(/^Nothing to pay$/);
    expect(await state(o)).toMatch(/^open .* \| occupied/);
  });

  it('the switch is read only for an amount of 0', async () => {
    const paid = await bill([10], 'T'), split = await bill([10], 'T'), free = await bill([0]);
    await db.exec('ALTER TABLE branches RENAME COLUMN enabled_features TO gone');
    expect((await pay(paid, 10.6, 'T')).total).toBe(10.6);
    expect((await payItems(split, [0], 'T')).order_completed).toBe(true);
    expect(await refused(free, 0)).toMatch(/enabled_features does not exist/);
    await db.exec('ALTER TABLE branches RENAME COLUMN gone TO enabled_features');
  });

  it('switch on for one branch: the other one still refuses', async () => {
    await db.exec(`UPDATE branches SET enabled_features = enabled_features || '{"pilot": true}' WHERE id = 'T'`);
    const a = await bill([0]), t = await bill([0], 'T');
    expect(await refused(a, 0)).toBe('Nothing to pay on this bill');
    expect((await pay(t, 0, 'T')).payment_summary).toBe('NO CHARGE');
    await pilot(true);   // both, for the tests below
  });

  it('a free bill closes as NO CHARGE with a bill number and no payment row; the table is freed', async () => {
    const o = await bill([0, 0]);
    expect(await pay(o, 0)).toMatchObject({ payment_summary: 'NO CHARGE', total: 0, tax: 0, bill_number: '0001' });
    expect(await state(o)).toBe(`completed paid NO CHARGE 0.00 0.00 0.00 ${FREED}`);
    expect(await one(db, `SELECT bool_and(paid) FROM order_items WHERE order_id = $1`, [o])).toBe(true);
    expect(await amounts(o)).toEqual([]);
    expect(await refused(o, 0)).toMatch(/already been paid/);
    const mix = await bill([0]), disc = await bill([0]), tax = await bill([0], 'T');
    await pay(mix, 0, 'A', '[]');
    await pay(disc, 0, 'A', CASH, 5);
    await pay(tax, 0, 'T');
    for (const x of [mix, disc, tax]) expect(await state(x)).toBe(`completed paid NO CHARGE 0.00 0.00 0.00 ${FREED}`);
  });

  it('is refused with no active item, and when a priced item was added meanwhile', async () => {
    const empty = await bill([]), voided = await bill([0]), added = await bill([0, 5]);
    await db.exec(`UPDATE order_items SET status = 'cancelled' WHERE order_id = '${voided}'`);
    expect(await refused(empty, 0)).toMatch(/Nothing to pay on this bill/);
    expect(await refused(voided, 0)).toMatch(/Nothing to pay on this bill/);
    expect(await refused(added, 0)).toMatch(/bill_changed: The bill changed \(now RM 5.00\)/);
    for (const x of [empty, voided, added]) expect(await state(x)).toMatch(/^open .* \| occupied/);
  });

  it('takes no loyalty points for a free bill', async () => {
    const o = await bill([0]);
    const r = await as(db, 'authenticated', DEV.A, async () => (await db.query<any>(PAY, [o, 'A', CASH, 0, CUSTOMER, 200, 0])).rows[0].r);
    expect(r).toMatchObject({ payment_summary: 'NO CHARGE', points_redeemed: 0, points_earned: 0 });
    expect(await one(db, `SELECT points_balance FROM customers WHERE id = $1`, [CUSTOMER])).toBe(500);
  });

  it('by item: free items paid first, last, together or alone always finish the bill', async () => {
    const first = await bill([0, 10]), last = await bill([0, 10]), both = await bill([0, 10], 'T'), alone = await bill([0, 0]);
    expect(await payItems(first, [0])).toMatchObject({ amount: '0.00', order_completed: false });
    expect(await payItems(first, [1])).toMatchObject({ amount: '10.00', order_completed: true });
    expect((await payItems(last, [1])).order_completed).toBe(false);
    expect(await payItems(last, [0])).toMatchObject({ amount: '0.00', order_completed: true });
    expect(await payItems(both, [0, 1], 'T')).toMatchObject({ amount: '10.60', order_completed: true });
    await payItems(alone, [0]);
    expect((await payItems(alone, [1])).order_completed).toBe(true);
    for (const x of [first, last]) {
      expect(await state(x)).toBe(`completed paid split 10.00 0.00 10.00 ${FREED}`);
      expect(await amounts(x)).toEqual([{ method: 'cash', amount: 0 }, { method: 'cash', amount: 10 }]);
    }
    expect(await state(both)).toBe(`completed paid split 10.00 0.60 10.60 ${FREED}`);
    expect(await state(alone)).toBe(`completed paid split 0.00 0.00 0.00 ${FREED}`);
  });

  it('a free item paid by item, then the rest cancelled: the bill still closes', async () => {
    const o = await bill([0, 10]);
    await payItems(o, [0]);
    await as(db, 'authenticated', DEV.A, () => db.query(`SELECT public.void_order_item($1, $2, 'A', 'x', 'u', 'U')`, [`${o}-1`, o]));
    expect(await state(o)).toBe(`completed paid split 0.00 0.00 0.00 ${FREED}`);
  });

  it('a refund gives back what was paid; there is nothing to refund on a free item or bill', async () => {
    const o = await bill([0, 10, 4]), free = await bill([0]);
    await payItems(o, [0]);
    await payItems(o, [1, 2]);
    await pay(free, 0);
    const REFUND = `SELECT public.refund_order('A', $1, $2, 'cash', 'Cold', 'u', 'U') AS r`;
    const refund = (id: string, ids: string[] | null) => as(db, 'authenticated', DEV.A, async () => (await db.query<any>(REFUND, [id, ids])).rows[0].r.amount);
    await expect(refund(o, [`${o}-0`])).rejects.toThrow(/Nothing left to refund/);
    await expect(refund(free, null)).rejects.toThrow(/Nothing left to refund/);
    expect(await refund(o, [`${o}-1`])).toBe(10);
    expect(await refund(o, null)).toBe(4);
  });

  it('a pickup of free items can be marked picked', async () => {
    const o = await bill([0], 'A', 'pickup');
    await db.exec(`UPDATE orders SET payment_status = 'paid', approved_total = 0 WHERE id = '${o}'`);
    await as(db, 'authenticated', DEV.A, () => db.query(`SELECT public.pickup_mark_picked($1, 'A', 'u', 'U')`, [o]));
    expect(await one(db, `SELECT status || ' ' || pickup_status || ' ' || payment_method FROM orders WHERE id = $1`, [o])).toBe('completed picked NO CHARGE');
  });

  it('bills above 0 are paid as before, and the reports add up', async () => {
    const taxed = await bill([10, 0], 'T'), whole = await bill([10, 0]);
    expect(await pay(taxed, 10.6, 'T')).toMatchObject({ payment_summary: 'CASH', subtotal: 10, tax: 0.6, total: 10.6 });
    expect(await pay(whole, 10, 'A', '[{"method":"card"}]')).toMatchObject({ payment_summary: 'CARD', total: 10 });
    expect(await amounts(whole)).toEqual([{ method: 'card', amount: 10 }]);
    const s = await report('get_sales_summary');
    expect(s.by_method).toEqual({ cash: 34, card: 10 });
    expect(s.revenue).toBe(44);
    expect((await report('get_detail_report')).by_cashier[0].amount).toBe(44);
    expect((await report('get_sales_summary', 'T')).by_method).toEqual({ cash: 42.4 });
  });
});

describe('0086 with the switch absent', () => {
  it('answers and stores exactly what 0085 does, for free, discounted, taxed, account, loyalty, split and pickup bills', async () => {
    const run = async (withIt: boolean, on = false) => {
      db = await makeDb('0085_shift_shopee_sales.sql');
      await db.exec(SEED);
      if (withIt) await db.exec(SQL);
      if (on) await pilot(true);
      return payEverything(db);
    };
    const was = await run(false);
    expect(was.answers.length).toBeGreaterThan(60);
    expect(was.rows.order_payments.length).toBeGreaterThan(15);
    expect(await run(true)).toEqual(was);
    expect((await run(true, true)).answers).not.toEqual(was.answers);   // the comparison does see the switch
  }, 60000);
});
