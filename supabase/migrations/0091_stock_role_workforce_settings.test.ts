/** Executes 0091 on a real Postgres (see testdb.ts). Tests run in order and share state. */
import { describe, it, expect, beforeAll } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { friendlyError } from '../../src/lib/errors';
import { makeDb, as, one, fails } from './testdb';

const DEV_A = '11111111-1111-1111-1111-111111111111', DEV_B = '22222222-2222-2222-2222-222222222222';
const SQL = readFileSync(new URL('./0091_stock_role_workforce_settings.sql', import.meta.url), 'utf8');
let db: PGlite;
const ADD = `SELECT public.add_item_stock($1, $2)`;
const add = (id: string, qty: number) => as(db, 'authenticated', DEV_A, () => one<number>(db, ADD, [id, qty]));
/** The refusal, which the app shows as written. */
const refused = async (id: string, qty: number | null, dev = DEV_A) => {
  const msg = await as(db, 'authenticated', dev, () => fails(db, ADD, [id, qty]));
  expect(friendlyError(msg, 'GENERIC')).toBe(msg ?? 'GENERIC');
  return msg;
};
const stock = (id: string) => one<number>(db, `SELECT stock FROM products WHERE id = $1`, [id]);

beforeAll(async () => {
  db = await makeDb();
  await db.exec(SQL);   // runs twice
  await db.exec(`
    INSERT INTO organizations(id, name) VALUES ('o', 'O');
    INSERT INTO branches(id, org_id, name) VALUES ('A', 'o', 'A'), ('B', 'o', 'B');
    INSERT INTO branch_logins(auth_uid, branch_id) VALUES ('${DEV_A}', 'A'), ('${DEV_B}', 'B');
    INSERT INTO branch_settings(branch_id) VALUES ('A') ON CONFLICT DO NOTHING;
    INSERT INTO users(id, name, employment_number, role, pin, email, branch_id) VALUES ('c', 'C', 'E1', 'cashier', '1234', 'c@x', 'A');
    INSERT INTO products(id, name, category, price, branch_id, track_stock, stock, is_active) VALUES
      ('cake', 'Cake', 'C', 5, 'A', true, 12, true), ('dish', 'Dish', 'C', 5, 'A', false, 0, true), ('old', 'Old', 'C', 5, 'A', true, 1, false);`);
}, 60000);

describe('0091 stock role', () => {
  it('is accepted as a main role and as an extra role; the lists still refuse anything else', async () => {
    expect(await fails(db, `UPDATE users SET extra_roles = '{stock,takeaway_addon,cashier_adding}' WHERE id = 'c'`)).toBeNull();
    expect(await fails(db, `UPDATE users SET role = 'stock', extra_roles = '{}' WHERE id = 'c'`)).toBeNull();
    for (const r of ['admin', 'cashier', 'waiter', 'swaiter', 'kitchen', 'hr', 'juice', 'shawarma', 'staff', 'accounting', 'manager', 'supervisor', 'cancellation'])
      expect(await fails(db, `UPDATE users SET role = $1 WHERE id = 'c'`, [r])).toBeNull();
    expect(await fails(db, `UPDATE users SET role = 'takeaway_addon' WHERE id = 'c'`)).toMatch(/users_role_check/);
    expect(await fails(db, `UPDATE users SET extra_roles = '{admin}' WHERE id = 'c'`)).toMatch(/users_extra_roles_valid/);
    const hr = await one<string>(db, `SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname = 'employees_extra_roles_valid'`);
    for (const r of ['stock', 'takeaway_addon', 'cashier_adding']) expect(hr).toContain(`'${r}'`);
    expect(hr).not.toContain('admin');
  });
});

describe('0091 workforce settings', () => {
  it('start at 2 days off and the 7th, and take only possible values', async () => {
    const set = (sql: string) => as(db, 'authenticated', DEV_A, () => fails(db, `UPDATE branch_settings SET ${sql} WHERE branch_id = 'A'`));
    const read = () => one(db, `SELECT days_off_per_month || '/' || pay_day FROM branch_settings WHERE branch_id = 'A'`);
    expect(await read()).toBe('2/7');
    for (const bad of ['days_off_per_month = -1', 'days_off_per_month = 32', 'pay_day = 0', 'pay_day = 29']) expect(await set(bad)).toMatch(/check constraint/);
    for (const ok of ['days_off_per_month = 31', 'pay_day = 28', 'pay_day = 1, days_off_per_month = 0']) expect(await set(ok)).toBeNull();
    expect(await read()).toBe('0/1');
  });
});

describe('0091 add_item_stock', () => {
  it('adds to what is there now and returns the new stock', async () => {
    expect(await add('cake', 20)).toBe(32);
    await db.exec(`UPDATE products SET stock = stock - 2 WHERE id = 'cake'`);   // sold meanwhile
    expect(await add('cake', 1)).toBe(31);
  });

  it('refuses an item that is not counted, a removed one and an impossible amount', async () => {
    for (const id of ['dish', 'old', 'nope']) expect(await refused(id, 5)).toMatch(/not counted/);
    for (const qty of [0, -3, 10000, null]) expect(await refused('cake', qty)).toMatch(/whole number/);
    expect([await stock('cake'), await stock('dish'), await stock('old')]).toEqual([31, 0, 1]);
  });

  it('refuses another branch and anyone not signed in', async () => {
    expect(await refused('cake', 5, DEV_B)).toMatch(/not counted/);
    expect(await as(db, 'anon', null, () => fails(db, ADD, ['cake', 5]))).toMatch(/permission denied/);
    expect(await stock('cake')).toBe(31);
  });
});
