/** Executes 0073 on a real Postgres (see testdb.ts). Tests run in order and share state. */
import { describe, it, expect, beforeAll } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { makeDb, as, one, fails } from './testdb';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const DEV_A = '11111111-1111-1111-1111-111111111111';   // no tax
const DEV_T = '33333333-3333-3333-3333-333333333333';   // 6% exclusive
const DEV_I = '44444444-4444-4444-4444-444444444444';   // 6% inclusive
const DEV = { A: DEV_A, T: DEV_T, I: DEV_I } as const;
type B = keyof typeof DEV;
let db: PGlite;

// An open bill with the given item subtotals (ids <order>-1..n).
const bill = (id: string, branch: B, subs: number[], table = 'NULL') => `
  INSERT INTO orders(id, table_id, table_number, status, order_type, branch_id, subtotal, tax, total)
    VALUES ('${id}', ${table}, 3, 'open', 'dine-in', '${branch}', 0, 0, 0);
  INSERT INTO order_items(id, order_id, product_id, product_name, quantity, price, subtotal, added_by, added_by_name, branch_id, status)
    VALUES ${subs.map((s, i) => `('${id}-${i + 1}', '${id}', 'p', 'P', 1, ${s}, ${s}, 'w', 'W', '${branch}', 'served')`).join(', ')};`;
const ids = (oid: string, items: number[]) => items.map(n => `${oid}-${n}`);

const pay9 = (b: B, oid: string, items: number[], pct: number | null, rm: number | null) =>
  as(db, 'authenticated', DEV[b], async () => (await db.query<any>(
    `SELECT * FROM public.pay_order_items($1, $2, 'cash', NULL, 'c', 'C', $3, $4, $5)`,
    [oid, ids(oid, items), b, pct, rm])).rows[0]);
const pay8 = (b: B, oid: string, items: number[], pct: number | null) =>
  as(db, 'authenticated', DEV[b], async () => (await db.query<any>(
    `SELECT * FROM public.pay_order_items($1, $2, 'cash', NULL, 'c', 'C', $3, $4)`, [oid, ids(oid, items), b, pct])).rows[0]);
const pay7 = (b: B, oid: string, items: number[]) =>
  as(db, 'authenticated', DEV[b], async () => (await db.query<any>(
    `SELECT * FROM public.pay_order_items($1, $2, 'cash', NULL, 'c', 'C', $3)`, [oid, ids(oid, items), b])).rows[0]);
const refuse9 = (oid: string, items: number[], pct: number | null, rm: number | null) =>
  as(db, 'authenticated', DEV_A, () => fails(db,
    `SELECT * FROM public.pay_order_items($1, $2, 'cash', NULL, 'c', 'C', 'A', $3, $4)`, [oid, ids(oid, items), pct, rm]));
// [subtotal, discount, tax, total] and the status
const money = async (id: string) => {
  const o = (await db.query<any>(`SELECT * FROM orders WHERE id = $1`, [id])).rows[0];
  return { status: o.status, m: [o.subtotal, o.discount, o.tax, o.total].map(Number) };
};
const collected = async (id: string) =>
  [Number(await one(db, `SELECT SUM(amount) FROM order_payments WHERE order_id = $1`, [id])),
   Number(await one(db, `SELECT SUM(discount) FROM order_payments WHERE order_id = $1`, [id]))];
const refund = (oid: string, items: number[], b: B = 'A') =>
  as(db, 'authenticated', DEV[b], async () => (await db.query<any>(
    `SELECT public.refund_order($3, $1, $2, 'cash', 'cold', 'u', 'U') AS r`, [oid, ids(oid, items), b])).rows[0].r);
const refuseRefund = (oid: string, items: number[]) =>
  as(db, 'authenticated', DEV_A, () => fails(db,
    `SELECT public.refund_order('A', $1, $2, 'cash', 'cold', 'u', 'U')`, [oid, ids(oid, items)]));

beforeAll(async () => {
  db = await makeDb();
  await db.exec(`
    INSERT INTO organizations(id, name) VALUES ('o', 'O');
    INSERT INTO branches(id, org_id, name) VALUES ('A', 'o', 'A'), ('T', 'o', 'T'), ('I', 'o', 'I');
    INSERT INTO branch_logins(auth_uid, branch_id) VALUES ('${DEV_A}', 'A'), ('${DEV_T}', 'T'), ('${DEV_I}', 'I');
    INSERT INTO products(id, name, category, price, branch_id) VALUES ('p', 'P', 'C', 1, 'A');
    INSERT INTO branch_settings(branch_id, tax_enabled, tax_rate, tax_inclusive)
      VALUES ('A', false, 0, false), ('T', true, 6, false), ('I', true, 6, true);
    INSERT INTO tables(id, number, capacity, branch_id, status, current_order_id)
      VALUES ('t1', 1, 4, 'A', 'occupied', 'mv'), ('t9', 9, 4, 'A', 'available', NULL);
    ${bill('g3', 'A', [20, 30, 15, 10])} ${bill('old', 'A', [15, 26, 40, 14])}
    ${bill('tx', 'T', [15, 26, 40, 14])} ${bill('in', 'I', [15, 26, 40, 14])} ${bill('in0', 'I', [53])}
    ${bill('free', 'A', [12])} ${bill('pct100', 'A', [7, 3])} ${bill('tie', 'A', [9.35, 2.3, 1])} ${bill('ex', 'T', [34.25])}
    ${bill('mv', 'A', [20, 10, 5], "'t1'")} ${bill('rf', 'A', [20, 20])}`);
}, 60000);

describe('0073 per-guest split discount', () => {
  it('three guests: 10%, RM 5, none — each pays their own; totals equal what was collected', async () => {
    const a = await pay9('A', 'g3', [1], 10, null);
    expect([Number(a.amount), Number(a.discount), a.order_completed]).toEqual([18, 2, false]);
    const b = await pay9('A', 'g3', [2], null, 5);
    expect([Number(b.amount), Number(b.discount)]).toEqual([25, 5]);
    const c = await pay9('A', 'g3', [3, 4], null, null);
    expect([Number(c.amount), Number(c.discount), c.order_completed]).toEqual([25, 0, true]);
    expect(c.bill_number).toBeTruthy();
    expect(await money('g3')).toEqual({ status: 'completed', m: [75, 7, 0, 68] });
    expect(await collected('g3')).toEqual([68, 7]);
    expect(await one(db, `SELECT split_discount_pct FROM orders WHERE id = 'g3'`)).toBe('0.00');   // not used any more
  });

  it('refuses both kinds at once, a negative amount and a % over 100; nothing is paid', async () => {
    expect(await refuse9('free', [1], 10, 1)).toMatch('Give a discount % or an amount, not both');
    expect(await refuse9('free', [1], null, -1)).toMatch('Discount cannot be negative');
    expect(await refuse9('free', [1], 101, null)).toMatch('Discount must be between 0 and 100%');
    expect(await one(db, `SELECT COUNT(*)::int FROM order_payments WHERE order_id = 'free'`)).toBe(0);
  });

  it('an RM amount is capped at the guest items; 100% is free; the bill completes at 0', async () => {
    const r = await pay9('A', 'free', [1], null, 99);
    expect([Number(r.amount), Number(r.discount), r.order_completed]).toEqual([0, 12, true]);
    expect(await money('free')).toEqual({ status: 'completed', m: [12, 12, 0, 0] });
    expect(Number((await pay9('A', 'pct100', [1], 100, null)).amount)).toBe(0);
    expect(Number((await pay9('A', 'pct100', [2], null, null)).amount)).toBe(3);
    expect(await money('pct100')).toEqual({ status: 'completed', m: [10, 7, 0, 3] });
  });

  it('old tablets: 8-arg is this payment’s % (a different one per guest is fine), 7-arg has none', async () => {
    const a = await pay8('A', 'old', [1, 2], 10);
    expect(Object.keys(a)).toEqual(['payment_id', 'amount', 'order_completed', 'bill_number']);
    expect(Number(a.amount)).toBe(36.9);
    expect(Number((await pay8('A', 'old', [3], 20)).amount)).toBe(32);
    const c = await pay7('A', 'old', [4]);
    expect(Object.keys(c)).toEqual(['payment_id', 'amount', 'order_completed', 'bill_number']);
    expect([Number(c.amount), c.order_completed]).toEqual([14, true]);
    expect(await money('old')).toEqual({ status: 'completed', m: [95, 12.1, 0, 82.9] });
  });

  it('half cents round as the screen does (9.35 at 10% → 8.42, 2.30 at 5% → 2.19)', async () => {
    expect(Number((await pay9('A', 'tie', [1], 10, null)).amount)).toBe(8.42);
    expect(Number((await pay9('A', 'tie', [2], 5, null)).amount)).toBe(2.19);
    expect(Number((await pay9('T', 'ex', [1], null, null)).amount)).toBe(36.31);   // 34.25 + 6%
  });

  it('exclusive tax on each guest’s discounted items; subtotal - discount + tax = total', async () => {
    expect(Number((await pay9('T', 'tx', [1, 2], 10, null)).amount)).toBe(39.11);  // 36.90 + 6%
    expect(Number((await pay9('T', 'tx', [3, 4], null, 4)).amount)).toBe(53);      // 50.00 + 6%
    const { status, m: [sub, disc, tax, total] } = await money('tx');
    expect([status, sub, disc, tax, total]).toEqual(['completed', 95, 8.1, 5.21, 92.11]);
    expect(Math.round((sub - disc + tax) * 100) / 100).toBe(total);
    expect((await collected('tx'))[0]).toBe(92.11);
  });

  it('inclusive tax: gross subtotal - discount = total, tax inside; no discount stores as before', async () => {
    expect(Number((await pay9('I', 'in', [1, 2], 10, null)).amount)).toBe(36.9);
    expect(Number((await pay9('I', 'in', [3, 4], null, null)).amount)).toBe(54);
    expect(await money('in')).toEqual({ status: 'completed', m: [95, 4.1, 5.15, 90.9] });  // 90.9 - 90.9/1.06
    await pay9('I', 'in0', [1], null, null);
    expect(await money('in0')).toEqual({ status: 'completed', m: [50, 0, 3, 53] });
  });

  it('move no longer carries a %: moved items pay full price; the source completes with its own discount', async () => {
    await db.exec(`UPDATE orders SET split_discount_pct = 10 WHERE id = 'mv'`);   // as a 0058 bill
    await pay9('A', 'mv', [1], 10, null);                                        // 20 → 18
    const r = await as(db, 'authenticated', DEV_A, async () => (await db.query<any>(
      `SELECT public.move_order_items('A', 'mv', ARRAY['mv-2','mv-3'], 't9', 'Sara') AS r`)).rows[0].r);
    expect(r.from_completed).toBe(true);
    expect(await money('mv')).toEqual({ status: 'completed', m: [20, 2, 0, 18] });
    expect(await one(db, `SELECT split_discount_pct FROM orders WHERE id = $1`, [r.new_order_id])).toBe('0.00');
    const p = await as(db, 'authenticated', DEV_A, async () => (await db.query<any>(
      `SELECT * FROM public.pay_order_items($1, ARRAY['mv-2','mv-3'], 'cash', NULL, 'c', 'C', 'A')`, [r.new_order_id])).rows[0]);
    expect([Number(p.amount), p.order_completed]).toEqual([15, true]);
  });

  it('a refund of a discounted guest’s item gives back what that guest paid for it', async () => {
    await pay9('A', 'rf', [1], 10, null);   // 18
    await pay9('A', 'rf', [2], null, null); // 20
    expect(await money('rf')).toEqual({ status: 'completed', m: [40, 2, 0, 38] });
    expect(Number((await refund('rf', [1])).amount)).toBe(18);   // 0059 gave 38 * 20/40 = 19
    expect(Number((await refund('rf', [2])).amount)).toBe(20);   // the last refund: what is left
  });

  it('exclusive tax, mixed discounts: each item gives back its own payment’s share (part of a multi-item payment too)', async () => {
    // tx: guest 1 paid 39.11 for 15 + 26 at 10%; guest 2 paid 53.00 for 40 + 14 with RM 4 off
    expect(Number((await refund('tx', [1], 'T')).amount)).toBe(14.31);   // 39.11 x 15/41
    expect(Number((await refund('tx', [3], 'T')).amount)).toBe(39.26);   // 53 x 40/54
    expect(Number((await refund('tx', [2, 4], 'T')).amount)).toBe(38.54); // the last: 92.11 - 14.31 - 39.26
  });

  it('a 100%-off item alone refunds nothing (refused); the paid one gives back what was paid', async () => {
    // pct100: 7 free (100%), 3 paid in full
    expect(await refuseRefund('pct100', [1])).toMatch('Nothing left to refund');
    expect(Number((await refund('pct100', [2])).amount)).toBe(3);
  });

  it('internals are not callable, and the migration is idempotent', async () => {
    expect(await as(db, 'authenticated', DEV_A, () => fails(db,
      `SELECT * FROM public._pay_order_items_impl('g3', ARRAY['x'], 'cash', NULL, 'c', 'C', 'A', NULL, NULL)`))).toMatch(/permission denied/);
    expect(await as(db, 'anon', null, () => fails(db,
      `SELECT * FROM public.pay_order_items('g3', ARRAY['x'], 'cash', NULL, 'c', 'C', 'A', NULL, NULL)`))).toMatch(/permission denied/);
    // an open bill part-paid at a 0058 bill % before 0073: the migration records that payment's discount
    await db.exec(`
      INSERT INTO orders(id, table_number, status, order_type, branch_id, subtotal, tax, total, split_discount_pct)
        VALUES ('bf', 3, 'open', 'dine-in', 'A', 63, 0, 63, 10);
      INSERT INTO order_items(id, order_id, product_id, product_name, quantity, price, subtotal, added_by, added_by_name, branch_id, status, paid, payment_id)
        VALUES ('bf-1', 'bf', 'p', 'P', 1, 15, 15, 'w', 'W', 'A', 'served', true, 'pbf'),
               ('bf-2', 'bf', 'p', 'P', 1, 26, 26, 'w', 'W', 'A', 'served', true, 'pbf'),
               ('bf-3', 'bf', 'p', 'P', 1, 10, 10, 'w', 'W', 'A', 'served', false, NULL),
               ('bf-4', 'bf', 'p', 'P', 1, 12, 12, 'w', 'W', 'A', 'served', false, NULL);
      INSERT INTO order_payments(id, order_id, amount, method, item_ids, branch_id)
        VALUES ('pbf', 'bf', 36.9, 'cash', '["bf-1","bf-2"]', 'A');`);
    const sql = readFileSync(fileURLToPath(new URL('./0073_split_guest_discount.sql', import.meta.url)), 'utf8');
    await expect(db.exec(sql)).resolves.toBeTruthy();
    expect(await collected('g3')).toEqual([68, 7]);
    expect(Number(await one(db, `SELECT discount FROM order_payments WHERE id = 'pbf'`))).toBe(4.1);
    // a new 0073 payment with no discount on that bill: re-running the migration leaves it at 0
    const p3 = await pay9('A', 'bf', [3], null, null);
    await expect(db.exec(sql)).resolves.toBeTruthy();
    expect(Number(await one(db, `SELECT discount FROM order_payments WHERE id = $1`, [p3.payment_id]))).toBe(0);
    expect(Number(await one(db, `SELECT discount FROM order_payments WHERE id = 'pbf'`))).toBe(4.1);
    await pay9('A', 'bf', [4], null, null);
    expect(await money('bf')).toEqual({ status: 'completed', m: [63, 4.1, 0, 58.9] });
  });
});
