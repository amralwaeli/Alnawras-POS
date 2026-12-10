/** Executes 0078 on a real Postgres (see testdb.ts). Tests run in order and share state. */
import { describe, it, expect, beforeAll } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { makeDb, as, fails, one } from './testdb';

const DEV_A = '11111111-1111-1111-1111-111111111111';
const SHIFT_A = '00000000-0000-0000-0000-00000000000a';
const SHIFT_B = '00000000-0000-0000-0000-00000000000b';
let db: PGlite;

const close = (shift: string) => as(db, 'authenticated', DEV_A, () =>
  fails(db, `UPDATE shifts SET status = 'closed', closed_at = now() WHERE id = $1`, [shift]));
const setStatus = (id: string, status: string) => db.query(`UPDATE orders SET status = $2 WHERE id = $1`, [id, status]);
const item = (id: string, oid: string, branch: string, paid = false, status = 'served') =>
  `('${id}', '${oid}', 'tea', 'Tea', 1, 10, 10, 'w', 'W', '${branch}', '${status}', ${paid})`;
const labels = (branch: string) => as(db, 'authenticated', DEV_A, async () =>
  (await db.query<any>(`SELECT public.open_order_labels($1) AS l`, [branch])).rows[0].l);

beforeAll(async () => {
  db = await makeDb();
  await db.exec(`
    INSERT INTO organizations(id, name) VALUES ('o', 'O');
    INSERT INTO branches(id, org_id, name) VALUES ('A', 'o', 'A'), ('B', 'o', 'B');
    INSERT INTO branch_logins(auth_uid, branch_id) VALUES ('${DEV_A}', 'A');
    INSERT INTO products(id, name, category, price, branch_id) VALUES ('tea', 'Tea', 'Drinks', 10, 'A');
    INSERT INTO tables(id, number, capacity, branch_id, status, current_order_id)
      VALUES ('t5', 5, 4, 'A', 'occupied', 'dine5'), ('t7', 7, 4, 'A', 'occupied', 'split7');
    INSERT INTO orders(id, table_id, table_number, status, order_type, branch_id, bill_number, subtotal, total) VALUES
      ('dine5',  't5', 5, 'open', 'dine-in',  'A', NULL,   10, 10),
      ('tk1042', NULL, 0, 'open', 'takeaway', 'A', '1042', 10, 10),
      ('split7', 't7', 7, 'cancelled', 'dine-in', 'A', NULL, 20, 20),
      ('empty',  NULL, 0, 'open', 'takeaway', 'A', '1043',  0,  0),
      ('otherB', NULL, 0, 'open', 'takeaway', 'B', '9',    10, 10),
      -- no table points at it: nobody can reach it from the tables screen
      ('orphan', NULL, 9, 'open', 'dine-in',  'A', NULL,   10, 10),
      -- every item voided, no money: nothing to settle
      ('voided', NULL, 0, 'open', 'takeaway', 'A', '1044',  0,  0),
      -- every item voided but money taken: still to settle (opened in a test below)
      ('voidpaid', NULL, 0, 'cancelled', 'takeaway', 'A', '1045', 0, 0);
    INSERT INTO order_items(id, order_id, product_id, product_name, quantity, price, subtotal, added_by, added_by_name, branch_id, status, paid)
      VALUES ${item('d1', 'dine5', 'A')}, ${item('k1', 'tk1042', 'A')},
             ${item('s1', 'split7', 'A', true)}, ${item('s2', 'split7', 'A')}, ${item('b1', 'otherB', 'B')},
             ${item('o1', 'orphan', 'A')}, ${item('v1', 'voided', 'A', false, 'cancelled')},
             ${item('vp1', 'voidpaid', 'A', true, 'cancelled')};
    INSERT INTO order_payments(id, order_id, amount, method, item_ids, branch_id)
      VALUES ('ps1', 'split7', 10, 'cash', '["s1"]', 'A'), ('pvp', 'voidpaid', 10, 'cash', '["vp1"]', 'A');
    INSERT INTO shifts(id, user_id, branch_id, status) VALUES ('${SHIFT_A}', 'u1', 'A', 'open'), ('${SHIFT_B}', 'u2', 'B', 'open');`);
}, 60000);

describe('0078 a shift cannot close with open orders', () => {
  it('blocked by an open table order and an open takeaway, both listed', async () => {
    expect(await close(SHIFT_A)).toBe(
      "Can't end the shift: 2 orders are still open — Table 5, Takeaway #1042. Pay or cancel them first.");
    expect(await one(db, `SELECT status FROM shifts WHERE id = $1`, [SHIFT_A])).toBe('open');
  });

  it('blocked by an open takeaway alone', async () => {
    await setStatus('dine5', 'completed');
    expect(await close(SHIFT_A)).toBe("Can't end the shift: 1 order is still open — Takeaway #1042. Pay or cancel them first.");
  });

  it('blocked by a part-paid split bill', async () => {
    await setStatus('tk1042', 'cancelled');
    await setStatus('split7', 'open');
    expect(await close(SHIFT_A)).toMatch(/^Can't end the shift: 1 order is still open — Table 7\./);
  });

  it('a bill whose items are all voided still blocks if money was taken on it', async () => {
    await setStatus('split7', 'completed');
    await setStatus('voidpaid', 'open');
    expect(await close(SHIFT_A)).toBe("Can't end the shift: 1 order is still open — Takeaway #1045. Pay or cancel them first.");
    expect(await labels('A')).toEqual(['Takeaway #1045']);
    await setStatus('voidpaid', 'cancelled');
  });

  it('the app reads the same list, for its own branch only', async () => {
    expect(await labels('A')).toEqual([]);
    expect(await as(db, 'authenticated', DEV_A, () => fails(db, `SELECT public.open_order_labels('B')`))).not.toBeNull();
    expect(await as(db, 'anon', null, () => fails(db, `SELECT public.open_order_labels('A')`))).toMatch(/permission denied/);
  });

  it('allowed once every bill is paid or cancelled; empty, all-voided, table-less dine-in and other-branch bills do not block', async () => {
    expect(await close(SHIFT_A)).toBeNull();
    expect(await one(db, `SELECT status FROM shifts WHERE id = $1`, [SHIFT_A])).toBe('closed');
  });

  it('closed_at is the server time, not the time the device sent', async () => {
    const SHIFT_C = '00000000-0000-0000-0000-00000000000c';
    await db.query(`INSERT INTO shifts(id, user_id, branch_id, status) VALUES ($1, 'u1', 'A', 'open')`, [SHIFT_C]);
    await db.query(`UPDATE shifts SET status = 'closed', closed_at = '2000-01-01' WHERE id = $1`, [SHIFT_C]);
    expect(await one(db, `SELECT closed_at > now() - interval '1 minute' FROM shifts WHERE id = $1`, [SHIFT_C])).toBe(true);
  });

  it('a shift already closed cannot be closed again (second device); its cash and time stay', async () => {
    const before = await one(db, `SELECT closed_at::text FROM shifts WHERE id = $1`, [SHIFT_A]);
    expect(await as(db, 'authenticated', DEV_A, () =>
      fails(db, `UPDATE shifts SET status = 'closed', closing_cash = 1, closed_at = '2000-01-01' WHERE id = $1`, [SHIFT_A])))
      .toBe('This shift was already ended on another device');
    expect(await one(db, `SELECT closed_at::text || '|' || COALESCE(closing_cash::text, '-') FROM shifts WHERE id = $1`, [SHIFT_A]))
      .toBe(`${before}|-`);
  });

  it('the other branch is still held by its own open bill; other shift edits are not', async () => {
    expect(await fails(db, `UPDATE shifts SET status = 'closed' WHERE id = $1`, [SHIFT_B])).toMatch(/Takeaway #9\b/);
    expect(await fails(db, `UPDATE shifts SET opening_cash = 50 WHERE id = $1`, [SHIFT_B])).toBeNull();
  });

  it('the trigger function is not callable directly', async () => {
    expect(await as(db, 'authenticated', DEV_A, () =>
      fails(db, `SELECT public._shift_close_requires_no_open_orders()`))).toMatch(/permission denied|trigger/);
  });
});
