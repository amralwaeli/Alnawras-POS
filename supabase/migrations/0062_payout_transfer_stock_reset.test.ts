/** Executes 0062 on a real Postgres (see testdb.ts). Tests run in order and share state. */
import { describe, it, expect, beforeAll } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { makeDb, as, fails, one } from './testdb';

const DEV_A = '11111111-1111-1111-1111-111111111111';
let db: PGlite;

const asA = <T>(fn: () => Promise<T>) => as(db, 'authenticated', DEV_A, fn);
const setShift = (id: string, status: string) =>
  asA(() => db.query(`UPDATE shifts SET status = $2 WHERE id = $1`, [id, status]));
const statuses = () =>
  db.query<any>(`SELECT id, kitchen_status k, availability_status a FROM products ORDER BY id`).then(r => r.rows);
const markOut = () => db.exec(`
  UPDATE products SET kitchen_status = 'out-of-stock', availability_status = 'out-of-stock' WHERE id IN ('a1', 'b1');
  UPDATE products SET kitchen_status = 'finished' WHERE id = 'a2';`);
const expense = (id: string, method: string | null) => asA(() => fails(db,
  `INSERT INTO expenses(id, branch_id, description, amount, created_by, created_by_name, from_drawer, payment_method)
   VALUES ($1, 'A', 'pay-out', 5, 'u1', 'Sara', false, $2)`, [id, method]));

beforeAll(async () => {
  db = await makeDb('0062_payout_transfer_stock_reset.sql');
  await db.exec(`
    INSERT INTO organizations(id, name) VALUES ('o', 'O');
    INSERT INTO branches(id, org_id, name) VALUES ('A', 'o', 'A'), ('B', 'o', 'B');
    INSERT INTO branch_logins(auth_uid, branch_id) VALUES ('${DEV_A}', 'A');
    INSERT INTO products(id, name, category, price, branch_id) VALUES
      ('a1', 'Tea', 'Drinks', 10, 'A'), ('a2', 'Juice', 'Drinks', 10, 'A'), ('a3', 'Wrap', 'Food', 10, 'A'),
      ('b1', 'Tea', 'Drinks', 10, 'B');
    INSERT INTO shifts(id, user_id, branch_id, status) VALUES
      ('00000000-0000-0000-0000-00000000000a', 'u1', 'A', 'open'),
      ('00000000-0000-0000-0000-00000000000c', 'u1', 'A', 'closed');`);
  await markOut();
}, 60000);

const OPEN = '00000000-0000-0000-0000-00000000000a';
const CLOSED = '00000000-0000-0000-0000-00000000000c';

describe('0062 shift close resets availability', () => {
  it('an update that does not close (open -> open, closed -> closed) resets nothing', async () => {
    const before = await statuses();
    await setShift(OPEN, 'open');
    await setShift(CLOSED, 'closed');
    expect(await statuses()).toEqual(before);
  });

  it("closing a shift resets that branch's unavailable products, not another branch's", async () => {
    await setShift(OPEN, 'closed');
    expect(await statuses()).toEqual([
      { id: 'a1', k: 'available', a: 'available' },
      { id: 'a2', k: 'available', a: 'available' },
      { id: 'a3', k: 'available', a: 'available' },
      { id: 'b1', k: 'out-of-stock', a: 'out-of-stock' },
    ]);
  });

  it('an already-closed shift updated again does not reset', async () => {
    await markOut();
    await asA(() => db.query(`UPDATE shifts SET closing_cash = 1 WHERE id = $1`, [OPEN]));
    expect(await one(db, `SELECT kitchen_status FROM products WHERE id = 'a1'`)).toBe('out-of-stock');
  });
});

describe('0062 expenses.payment_method', () => {
  it("accepts 'transfer' and NULL, refuses 'card'", async () => {
    expect(await expense('e1', 'transfer')).toBeNull();
    expect(await expense('e2', null)).toBeNull();
    expect(await expense('e3', 'card')).toMatch(/check constraint/);
    expect(await one(db, `SELECT payment_method FROM expenses WHERE id = 'e1'`)).toBe('transfer');
  });
});
