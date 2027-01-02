/** Executes 0092 on a real Postgres (see testdb.ts). Tests run in order and share state. */
import { describe, it, expect, beforeAll } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { makeDb, as, one, fails } from './testdb';

const DEV_A = '11111111-1111-1111-1111-111111111111', DEV_B = '22222222-2222-2222-2222-222222222222';
const SQL = readFileSync(new URL('./0092_invoice_address_staff_cash.sql', import.meta.url), 'utf8');
let db: PGlite;
const ADD = `INSERT INTO staff_cash(id, branch_id, employee_id, employee_name, kind, amount, note, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, '2020-01-01')`;
/** The refusal, or null when it was saved. */
const add = (id: string, kind: string, amount: number | string, o: { who?: string; branch?: string; dev?: string; name?: string; note?: string } = {}) =>
  as(db, 'authenticated', o.dev ?? DEV_A, () => fails(db, ADD, [id, o.branch ?? 'A', o.who ?? 'u1', o.name ?? 'Person One', kind, amount, o.note ?? null]));
const count = () => one<number>(db, `SELECT count(*)::int FROM staff_cash`);

beforeAll(async () => {
  db = await makeDb();
  await db.exec(SQL);   // runs twice
  await db.exec(`
    INSERT INTO organizations(id, name) VALUES ('o', 'O');
    INSERT INTO branches(id, org_id, name) VALUES ('A', 'o', 'A'), ('B', 'o', 'B');
    INSERT INTO branch_logins(auth_uid, branch_id) VALUES ('${DEV_A}', 'A'), ('${DEV_B}', 'B');
    INSERT INTO branch_settings(branch_id) VALUES ('A');
    INSERT INTO users(id, name, employment_number, role, pin, email, branch_id) VALUES
      ('u1', 'Person One', 'E1', 'cashier', '1234', 'u1@x', 'A'), ('u2', 'Person Two', 'E2', 'waiter', '1235', 'u2@x', 'A'), ('u3', 'Person Three', 'E3', 'waiter', '1236', 'u3@x', 'B');`);
}, 60000);

describe('0092 invoice address', () => {
  it('keeps its line breaks, and at most 1000 letters', async () => {
    const set = (v: string) => as(db, 'authenticated', DEV_A, () => fails(db, `UPDATE branch_settings SET invoice_address = $1 WHERE branch_id = 'A'`, [v]));
    expect(await set('Cafe A\nStreet 1\nPhone: 1')).toBeNull();
    expect(await one(db, `SELECT invoice_address FROM branch_settings WHERE branch_id = 'A'`)).toBe('Cafe A\nStreet 1\nPhone: 1');
    expect(await set('x'.repeat(1001))).toMatch(/invoice_address_len/);
  });
});

describe('0092 staff cash', () => {
  it('is added and read by the branch, with the time of the server', async () => {
    expect(await add('a1', 'in', 50, { note: 'Change was short' })).toBeNull();
    expect(await as(db, 'authenticated', DEV_A, () => one(db, `SELECT amount FROM staff_cash WHERE created_at > now() - interval '1 hour'`))).toBe('50.00');
  });

  it('is hidden from another branch, which cannot write into this one or name its staff', async () => {
    expect(await as(db, 'authenticated', DEV_B, () => one(db, `SELECT count(*)::int FROM staff_cash`))).toBe(0);
    expect(await add('b1', 'in', 5, { dev: DEV_B })).toMatch(/row-level security/);
    expect(await add('b2', 'in', 5, { dev: DEV_B, branch: 'B' })).toMatch(/row-level security/);   // u1 works in A
    expect(await add('b3', 'back', 5, { dev: DEV_B })).toMatch(/Only 0\.00/);
    expect(await add('b4', 'in', 5, { dev: DEV_B, branch: 'B', who: 'u3' })).toBeNull();
    expect(await add('a2', 'in', 5, { who: 'nobody' })).toMatch(/row-level security/);
  });

  it('refuses anyone not signed in, and a switched-off branch', async () => {
    for (const sql of ['SELECT * FROM staff_cash', `INSERT INTO staff_cash(id, branch_id, employee_id, employee_name, kind, amount) VALUES ('n', 'A', 'u1', 'P', 'in', 1)`])
      expect(await as(db, 'anon', null, () => fails(db, sql))).toMatch(/permission denied/);
    await db.exec(`UPDATE branches SET status = 'suspended' WHERE id = 'A'`);
    expect(await as(db, 'authenticated', DEV_A, () => one(db, `SELECT count(*)::int FROM staff_cash`))).toBe(0);
    expect(await add('off', 'in', 5)).toMatch(/row-level security/);
    await db.exec(`UPDATE branches SET status = 'active' WHERE id = 'A'`);
  });

  it('is never changed or deleted by the app', async () => {
    for (const sql of [`UPDATE staff_cash SET amount = 1`, 'DELETE FROM staff_cash', 'TRUNCATE staff_cash'])
      expect(await as(db, 'authenticated', DEV_A, () => fails(db, sql))).toMatch(/permission denied/);
  });

  it('refuses an impossible amount, kind or name', async () => {
    const before = await count();
    for (const amount of [0, -5, 0.004, 1000000.01, 'NaN']) expect(await add('bad', 'in', amount)).toMatch(/amount_check/);
    expect(await add('bad', 'out', 5)).toMatch(/kind_check/);
    expect(await add('bad', 'in', 5, { name: ' ' })).toMatch(/employee_name_check/);
    expect(await count()).toBe(before);
  });

  it('gives back no more than that person is owed', async () => {
    expect(await add('k1', 'back', 50.01)).toBe('Only 50.00 is still owed to Person One.');
    expect(await add('k2', 'back', 1, { who: 'u2', name: 'Person Two' })).toBe('Only 0.00 is still owed to Person Two.');
    expect(await add('k3', 'back', 20)).toBeNull();
    expect(await add('k4', 'back', 30.01)).toMatch(/Only 30\.00/);
  });

  it('the same id is saved once: also a pay back that left nothing owed', async () => {
    await db.exec(`DELETE FROM users WHERE id = 'u1'`);   // the account is gone: still payable
    expect(await add('k5', 'back', 30)).toBeNull();
    expect(await add('k5', 'back', 30)).toMatch(/duplicate key/);
    expect(await add('a1', 'in', 50, { who: 'u2' })).toMatch(/duplicate key/);
    expect(await add('k6', 'back', 0.01)).toMatch(/Only 0\.00/);
  });

  it('two tills paying the same person back wait for each other', async () => {
    await add('a3', 'in', 10, { who: 'u2', name: 'Person Two' });
    const locks = () => one<number>(db, `SELECT count(*)::int FROM pg_locks WHERE locktype = 'advisory'`);
    await db.exec('BEGIN');
    await db.query(ADD, ['k7', 'A', 'u2', 'Person Two', 'back', 10, null]);
    expect(await locks()).toBe(1);   // held until this pay back is saved, so the next one counts it
    await db.exec('ROLLBACK');
    expect(await locks()).toBe(0);
  });
});
