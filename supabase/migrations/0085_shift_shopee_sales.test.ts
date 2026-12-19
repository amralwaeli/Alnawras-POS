/** Executes 0085 on a real Postgres (see testdb.ts). Tests run in order and share state. */
import { describe, it, expect, beforeAll } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { makeDb, as, fails, one } from './testdb';

const DEV_A = '11111111-1111-1111-1111-111111111111';
const A = '00000000-0000-0000-0000-00000000000a', B = '00000000-0000-0000-0000-00000000000b';
let db: PGlite;

const device = <T>(fn: () => Promise<T>) => as(db, 'authenticated', DEV_A, fn);
const amounts = (id: string) => one<string>(db, `SELECT COALESCE(shopee_sales::text, '-') || '|' || COALESCE(grab_sales::text, '-') FROM shifts WHERE id = $1`, [id]);

beforeAll(async () => {
  db = await makeDb();   // 0001 up to 0085
  await db.exec(`
    INSERT INTO organizations(id, name) VALUES ('o', 'O');
    INSERT INTO branches(id, org_id, name) VALUES ('A', 'o', 'A'), ('B', 'o', 'B');
    INSERT INTO branch_logins(auth_uid, branch_id) VALUES ('${DEV_A}', 'A');
    INSERT INTO products(id, name, category, price, branch_id) VALUES ('tea', 'Tea', 'Drinks', 10, 'A');
    INSERT INTO shifts(id, user_id, branch_id, status) VALUES ('${A}', 'u1', 'A', 'open'), ('${B}', 'u2', 'B', 'open');
    INSERT INTO orders(id, table_number, status, order_type, branch_id, bill_number, subtotal, total) VALUES ('tk', 0, 'open', 'takeaway', 'A', '1042', 10, 10);
    INSERT INTO order_items(id, order_id, product_id, product_name, quantity, price, subtotal, added_by, added_by_name, branch_id, status)
      VALUES ('i1', 'tk', 'tea', 'Tea', 1, 10, 10, 'w', 'W', 'A', 'served');`);
}, 60000);

describe('0085 Shopee sales on the shift', () => {
  it('starts empty, and the device can save, set to 0 and clear them', async () => {
    expect(await amounts(A)).toBe('-|-');
    expect(await device(() => fails(db, `UPDATE shifts SET shopee_sales = 120.5, grab_sales = 0 WHERE id = $1`, [A]))).toBeNull();
    expect(await amounts(A)).toBe('120.50|0.00');
    expect(await device(() => fails(db, `UPDATE shifts SET grab_sales = NULL WHERE id = $1`, [A]))).toBeNull();
    expect(await amounts(A)).toBe('120.50|-');
  });

  it.each(['-0.01', `'NaN'`, `'Infinity'`])('refuses %s', async v => {
    expect(await device(() => fails(db, `UPDATE shifts SET shopee_sales = ${v} WHERE id = $1`, [A]))).not.toBeNull();
    expect(await device(() => fails(db, `UPDATE shifts SET shopee_sales = ${v} WHERE id = $1`, [A]))).not.toBeNull();
    expect(await amounts(A)).toBe('120.50|-');
  });

  it('another branch can neither be read nor changed; signed-out visitors get nothing', async () => {
    await db.query(`UPDATE shifts SET shopee_sales = 77 WHERE id = $1`, [B]);
    await device(() => db.query(`UPDATE shifts SET shopee_sales = 1 WHERE id = $1`, [B]));
    expect(await amounts(B)).toBe('77.00|-');
    expect(await device(async () => (await db.query(`SELECT shopee_sales FROM shifts WHERE branch_id = 'B'`)).rows)).toEqual([]);
    expect(await as(db, 'anon', null, () => fails(db, `SELECT shopee_sales FROM shifts`))).toMatch(/permission denied/);
  });

  it('the close trigger (0078) still refuses open orders, and the refused close keeps the old amounts', async () => {
    const close = () => device(() => fails(db, `UPDATE shifts SET status = 'closed', closing_cash = 5, grab_sales = 40 WHERE id = $1`, [A]));
    expect(await close()).toMatch(/Can't end the shift: 1 order is still open/);
    expect(await amounts(A)).toBe('120.50|-');
    await db.exec(`UPDATE orders SET status = 'completed' WHERE id = 'tk'`);
    expect(await close()).toBeNull();
    expect(await amounts(A)).toBe('120.50|40.00');
  });

  it('can be corrected on a closed shift without touching its closing time or cash', async () => {
    const row = () => one<string>(db, `SELECT closed_at::text || closing_cash::text || status FROM shifts WHERE id = $1`, [A]);
    const before = await row();
    expect(await device(() => fails(db, `UPDATE shifts SET shopee_sales = 130 WHERE id = $1`, [A]))).toBeNull();
    expect(await amounts(A)).toBe('130.00|40.00');
    expect(await row()).toBe(before);
  });

  it('never reaches the sales summary', async () => {
    const summary = () => device(() => one(db, `SELECT get_sales_summary('A', now() - interval '1 day', now() + interval '1 day', 'UTC')::text`));
    const before = await summary();
    await db.query(`UPDATE shifts SET shopee_sales = 9999 WHERE id = $1`, [A]);
    expect(await summary()).toBe(before);
  });

  it('can be applied twice', async () => {
    await db.exec(readFileSync(new URL('./0085_shift_shopee_sales.sql', import.meta.url), 'utf8'));
    expect(await amounts(A)).toBe('9999.00|40.00');
  });
});
