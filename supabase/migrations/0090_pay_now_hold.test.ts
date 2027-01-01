/** Executes 0090 on a real Postgres (see testdb.ts). Tests run in order and share state. */
import { describe, it, expect, beforeAll } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { makeDb, as, one, fails } from './testdb';

const DEV_A = '11111111-1111-1111-1111-111111111111', DEV_B = '22222222-2222-2222-2222-222222222222';
const SQL = readFileSync(new URL('./0090_pay_now_hold.sql', import.meta.url), 'utf8');
let db: PGlite;
let n = 0;
const asA = <R>(fn: () => Promise<R>) => as(db, 'authenticated', DEV_A, fn);

const HOLD = `SELECT public.hold_takeaway($1, $2, 'u', 'Cashier', $3, $4::jsonb)`;
const lines = (...l: [string, number][]) => JSON.stringify(l.map(([product_id, quantity]) => ({ product_id, quantity })));
const hold = async (items = lines(['p1', 2], ['p2', 1]), name: string | null = null) => {
  const id = `order-${++n}`;
  return { id, bill: await asA(() => one<any>(db, HOLD, ['A', id, name, items])) };
};
/** An ordinary sent takeaway, as submitOrder saves it. */
const sendNow = async () => {
  const id = `order-${++n}`;
  await asA(() => db.query(`INSERT INTO orders(id, table_number, status, order_type, branch_id, bill_number) VALUES ($1, 0, 'open', 'takeaway', 'A', 'N-1')`, [id]));
  await asA(() => db.query(`SELECT * FROM public.submit_order_items($1, 'A', 'u', 'Cashier', $2::jsonb)`, [id, lines(['p1', 1])]));
  return id;
};
const claim = () => asA(() => one<any>(db, `SELECT public.claim_print_jobs('A')`));
const drop = (id: string) => asA(() => one<string>(db, `SELECT public.drop_held_takeaway('A', $1)`, [id]));
const payAll = (id: string, total: number) => asA(() => one<any>(db, `SELECT public.pay_order($1, 'A', '[{"method":"cash"}]', 0, 'u', 'Cashier', NULL, 0, $2)`, [id, total]));
const payItems = (id: string, items: string[]) => asA(() => db.query(`SELECT * FROM public.pay_order_items($1, $2, 'cash', NULL, 'u', 'Cashier', 'A', NULL, NULL)`, [id, items]));
const itemId = (id: string, product: string) => one<string>(db, `SELECT id FROM order_items WHERE order_id = $1 AND product_id = $2`, [id, product]);
const cancel = async (id: string, product: string) => {
  const item = await itemId(id, product);
  await asA(() => db.query(`SELECT public.void_order_item($1, $2, 'A', NULL, 'u', 'Cashier')`, [item, id]));
};
const held = (id: string) => one<boolean>(db, `SELECT kitchen_hold FROM orders WHERE id = $1`, [id]);
const stock = () => one<number>(db, `SELECT stock FROM products WHERE id = 'p2'`);
const unprinted = (id: string) => one<number>(db, `SELECT count(*)::int FROM order_items WHERE order_id = $1 AND printed_at IS NULL AND print_claimed_at IS NULL`, [id]);

beforeAll(async () => {
  db = await makeDb();
  await db.exec(SQL);   // runs twice
  await db.exec(`
    INSERT INTO organizations(id, name) VALUES ('o', 'O');
    INSERT INTO branches(id, org_id, name, enabled_features) VALUES ('A', 'o', 'A', '{"pilot": true}'), ('B', 'o', 'B', '{"pilot": true}');
    INSERT INTO branch_logins(auth_uid, branch_id) VALUES ('${DEV_A}', 'A'), ('${DEV_B}', 'B');
    INSERT INTO products(id, name, category, price, branch_id, track_stock, stock) VALUES
      ('p1', 'Dish', 'C', 10, 'A', false, 0), ('p2', 'Cake', 'C', 5, 'A', true, 9);`);
}, 60000);

describe('0090 pay now hold', () => {
  it('saves the takeaway with its items, without a bill number, and no station gets it', async () => {
    const { id, bill } = await hold(undefined, `  ${'N'.repeat(50)} `);
    expect(bill).toMatchObject({ id, status: 'open', order_type: 'takeaway', table_number: 0, bill_number: null, kitchen_hold: true, customer_name: 'N'.repeat(40), waiters: ['u'], total: 25 });
    expect(bill.order_items.map((i: any) => [i.product_name, i.quantity]).sort()).toEqual([['Cake', 1], ['Dish', 2]]);
    expect(await stock()).toBe(8);
    expect(await claim()).toEqual({ items: [], cancels: [] });
    expect(await unprinted(id)).toBe(2);
    expect(await drop(id)).toBe('dropped');
  });

  it('paid in full: the station gets everything as one new order, with the bill number and the name', async () => {
    const { id } = await hold(undefined, 'Guest One');
    await db.exec(`UPDATE order_items SET created_at = now() - interval '13 hours' WHERE order_id = '${id}'`);   // left open overnight
    const paid = await payAll(id, 25);
    expect(paid.bill_number).toBeTruthy();
    expect(await held(id)).toBe(false);
    const { items } = await claim();
    expect(items.map((i: any) => i.product_name).sort()).toEqual(['Cake', 'Dish']);
    for (const i of items) expect(i).toMatchObject({ order_id: id, order_type: 'takeaway', bill_number: paid.bill_number, customer_name: 'Guest One', add_on: false, created_at: items[0].created_at });
    expect((await claim()).items).toEqual([]);   // the lease still holds
  });

  it('a Pay now that is given up burns no bill number', async () => {
    const first = await payAll((await hold()).id, 25);
    await drop((await hold()).id);
    const second = await payAll((await hold()).id, 25);
    expect(Number(second.bill_number)).toBe(Number(first.bill_number) + 1);
    await claim();
  });

  it('paid by item: part of it, also part of one line, keeps the hold; the last part ends it', async () => {
    const { id } = await hold();
    const dish = (await itemId(id, 'p1'))!;
    const part = await asA(() => one<string>(db, `SELECT public.split_order_item('A', $1, $2, 1)`, [id, dish]));
    await payItems(id, [part!]);
    expect([await held(id), (await claim()).items]).toEqual([true, []]);
    expect(await drop(id)).toBe('open');
    await payItems(id, [dish, (await itemId(id, 'p2'))!]);
    const { items } = await claim();
    expect(items.length).toBe(3);
    expect(items[0].bill_number).toBeTruthy();
    expect(await held(id)).toBe(false);
  });

  it('cancelling the last unpaid item completes the bill and ends the hold; the cancelled item never prints', async () => {
    const { id } = await hold();
    await payItems(id, [(await itemId(id, 'p1'))!]);
    await cancel(id, 'p2');
    expect(await claim()).toMatchObject({ items: [{ product_name: 'Dish' }], cancels: [] });
    expect(await claim()).toEqual({ items: [], cancels: [] });
  });

  it('an item cancelled while held is not marked as printed, and a bill with all items cancelled is gone', async () => {
    const { id } = await hold(lines(['p1', 1]));
    await cancel(id, 'p1');
    expect(await claim()).toEqual({ items: [], cancels: [] });
    expect(await unprinted(id)).toBe(1);
    expect(await drop(id)).toBe('gone');
  });

  it('dropping gives the stock back; only an unpaid held bill of this branch is dropped', async () => {
    const before = await stock();
    const { id } = await hold(lines(['p2', 3]));
    expect(await stock()).toBe(before! - 3);
    const asB = (branch: string) => as(db, 'authenticated', DEV_B, () => db.query(`SELECT public.drop_held_takeaway($1, $2) AS r`, [branch, id]).then(r => (r.rows[0] as any).r, e => e.message));
    expect(await asB('A')).toMatch(/not signed in to that branch/);
    expect(await asB('B')).toBe('gone');
    expect(await drop(id)).toBe('dropped');
    expect([await stock(), await one(db, `SELECT count(*)::int FROM orders WHERE id = $1`, [id])]).toEqual([before, 0]);
    expect(await drop(id)).toBe('gone');

    const full = (await hold(lines(['p1', 1]))).id;
    await payAll(full, 10);
    expect(await drop(full)).toBe('paid');
    await claim();
    const sent = await sendNow();
    expect(await drop(sent)).toBe('open');
    expect(await one(db, `SELECT count(*)::int FROM orders WHERE id IN ($1, $2)`, [full, sent])).toBe(2);
  });

  it('an ordinary takeaway is claimed at once, next to a held one', async () => {
    await claim();
    const { id } = await hold(), sent = await sendNow();
    expect((await claim()).items.map((i: any) => [i.order_id, i.bill_number])).toEqual([[sent, 'N-1']]);
    await drop(id);
  });

  it('a refused item leaves no bill behind', async () => {
    const msg = await asA(() => fails(db, HOLD, ['A', 'order-bad', null, lines(['p1', 1], ['p2', 99])]));
    expect(msg).toMatch(/Only \d+ Cake left/);
    expect(await one(db, `SELECT count(*)::int FROM orders WHERE id = 'order-bad'`)).toBe(0);
  });

  it('refuses without the pilot switch, for another branch and for a customer phone', async () => {
    const args = ['A', 'order-no', null, lines(['p1', 1])];
    expect(await as(db, 'authenticated', DEV_B, () => fails(db, HOLD, args))).toMatch(/not signed in to that branch/);
    expect(await as(db, 'anon', null, () => fails(db, HOLD, args))).toMatch(/permission denied/);
    expect(await as(db, 'anon', null, () => fails(db, `SELECT public.drop_held_takeaway('A', 'x')`))).toMatch(/permission denied/);
    for (const features of ['{}', '{"pilot": false}']) {
      await db.query(`UPDATE branches SET enabled_features = $1 WHERE id = 'A'`, [features]);
      expect(await asA(() => fails(db, HOLD, args))).toMatch(/not switched on/);
    }
  });
});
