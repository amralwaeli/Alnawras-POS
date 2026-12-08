/** Executes 0075 on a real Postgres (see testdb.ts). */
import { describe, it, expect, beforeAll } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { makeDb, fails } from './testdb';

let db: PGlite;
beforeAll(async () => {
  db = await makeDb();
  await db.exec(`INSERT INTO organizations(id, name) VALUES ('o', 'O');
    INSERT INTO branches(id, org_id, name) VALUES ('A', 'o', 'A');
    INSERT INTO users(id, name, employment_number, role, pin, email, branch_id) VALUES ('c', 'C', 'E1', 'cashier', '1234', 'c@x', 'A');`);
}, 60000);

describe('0075 cashier_adding role', () => {
  it('is accepted as an extra role only, never as the main role', async () => {
    expect(await fails(db, `UPDATE users SET extra_roles = '{cashier_adding,waiter}' WHERE id = 'c'`)).toBeNull();
    expect(await fails(db, `UPDATE users SET role = 'cashier_adding' WHERE id = 'c'`)).toMatch(/users_role_check/);
    expect(await fails(db, `UPDATE users SET extra_roles = '{admin}' WHERE id = 'c'`)).toMatch(/users_extra_roles_valid/);
  });

  it('the employees HR record takes it as an extra role too', async () => {
    const def = (await db.query<any>(`SELECT pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conname = 'employees_extra_roles_valid'`)).rows[0].d;
    expect(def).toContain('cashier_adding');
    expect(def).not.toContain('admin');
  });
});
