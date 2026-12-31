/** Executes 0063 on a real Postgres (see testdb.ts). Tests run in order and share state. */
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import type { PGlite } from '@electric-sql/pglite';
import { makeDb, as, fails, one } from './testdb';

const DEV_A = '11111111-1111-1111-1111-111111111111';
let db: PGlite;

// A: no branch_settings row (defaults, opens 10:00). B: opens 07:00. C: opens 00:30 (reset wraps to 23:30).
const run = (klTime: string) => db.query(`SELECT reset_station_availability($1)`, [`${klTime}+08`]);
const markOut = (...ids: string[]) => db.query(
  `UPDATE products SET kitchen_status = 'out-of-stock', availability_status = 'finished' WHERE id = ANY($1)`, [ids]);
const available = () => db.query<any>(
  `SELECT id FROM products WHERE kitchen_status = 'available' AND availability_status = 'available' ORDER BY id`)
  .then(r => r.rows.map((x: any) => x.id));

beforeAll(async () => {
  db = await makeDb();
  await db.exec(`
    INSERT INTO organizations(id, name) VALUES ('o', 'O');
    INSERT INTO branches(id, org_id, name) VALUES ('A', 'o', 'A'), ('B', 'o', 'B'), ('C', 'o', 'C');
    INSERT INTO branch_logins(auth_uid, branch_id) VALUES ('${DEV_A}', 'A');
    INSERT INTO branch_settings(branch_id, opens_at, availability_reset_on) VALUES
      ('B', '07:00', '2026-11-30'), ('C', '00:30', '2026-12-01');
    INSERT INTO products(id, name, category, price, branch_id) VALUES
      ('a1', 'Tea', 'Drinks', 10, 'A'), ('b1', 'Tea', 'Drinks', 10, 'B'), ('c1', 'Tea', 'Drinks', 10, 'C');
    INSERT INTO shifts(id, user_id, branch_id, status) VALUES ('00000000-0000-0000-0000-00000000000a', 'u1', 'A', 'open');`);
  await markOut('a1', 'b1', 'c1');
}, 60000);

describe('0063 reset_station_availability', () => {
  it('is not callable by anon or authenticated', async () => {
    expect(await as(db, 'anon', null, () => fails(db, `SELECT reset_station_availability()`))).toMatch(/permission denied/);
    expect(await as(db, 'authenticated', DEV_A, () => fails(db, `SELECT reset_station_availability()`))).toMatch(/permission denied/);
  });

  it('a branch with no settings row gets the defaults and its first day counts as done (no mid-day reset)', async () => {
    await run('2026-11-30 12:00');
    expect(await one(db, `SELECT opens_at || '|' || closes_at || '|' || availability_reset_on FROM branch_settings WHERE branch_id = 'A'`))
      .toBe('10:00:00|00:00:00|2026-11-30');
    expect(await available()).toEqual([]);
    await markOut('a1');
  });

  it('before 09:00 KL the 10:00 branch is untouched; the 07:00 branch resets at 06:00', async () => {
    await run('2026-12-01 05:59');
    expect(await available()).toEqual([]);
    await run('2026-12-01 06:00');
    expect(await available()).toEqual(['b1']);
    await run('2026-12-01 08:59');
    expect(await available()).toEqual(['b1']);
  });

  it('resets at 09:00 once; a mark made at 15:00 the same day stays', async () => {
    await run('2026-12-01 09:00');
    expect(await available()).toEqual(['a1', 'b1']);
    await markOut('a1', 'b1');
    await run('2026-12-01 15:00');
    expect(await available()).toEqual([]);
  });

  it('an opening before 01:00 resets from 23:30 the evening before, once', async () => {
    await run('2026-12-01 23:29');
    expect(await available()).toEqual([]);
    await run('2026-12-01 23:30');
    expect(await available()).toEqual(['c1']);
    await markOut('c1');
    await run('2026-12-02 00:30');
    expect(await available()).toEqual([]);
  });

  it('the next day resets again at 09:00', async () => {
    await run('2026-12-02 08:59');
    expect(await available()).toEqual(['b1']);   // B's 06:00 already passed
    await run('2026-12-02 09:00');
    expect(await available()).toEqual(['a1', 'b1']);
  });

  it('closing a shift no longer resets', async () => {
    await markOut('a1');
    await as(db, 'authenticated', DEV_A, () =>
      db.query(`UPDATE shifts SET status = 'closed' WHERE id = '00000000-0000-0000-0000-00000000000a'`));
    expect(await available()).toEqual(['b1']);
  });

  it('a branch device can save its own hours (Business Settings), not another branch\'s', async () => {
    const save = `INSERT INTO branch_settings(branch_id, opens_at, closes_at) VALUES ($1, '17:30', '02:15')
      ON CONFLICT (branch_id) DO UPDATE SET opens_at = EXCLUDED.opens_at, closes_at = EXCLUDED.closes_at`;
    expect(await as(db, 'authenticated', DEV_A, () => fails(db, save, ['A']))).toBeNull();
    expect(await as(db, 'authenticated', DEV_A, () => fails(db, save, ['B']))).toMatch(/row-level security/);
    expect(await one(db, `SELECT opens_at || '|' || closes_at FROM branch_settings WHERE branch_id = 'A'`)).toBe('17:30:00|02:15:00');
  });
});

describe('0063 on apply', () => {
  it("marks today's business day done (marks survive), drops the 0062 trigger, and re-applies cleanly", async () => {
    const fresh = await makeDb('0062_payout_transfer_stock_reset.sql');
    await fresh.exec(`
      INSERT INTO organizations(id, name) VALUES ('o', 'O');
      INSERT INTO branches(id, org_id, name) VALUES ('A', 'o', 'A');
      INSERT INTO products(id, name, category, price, branch_id, kitchen_status) VALUES ('a1', 'Tea', 'Drinks', 10, 'A', 'finished');`);
    const sql = readFileSync(new URL('./0063_daily_availability_reset.sql', import.meta.url), 'utf8');
    await fresh.exec(sql);
    await fresh.exec(sql);
    expect(await one(fresh, `SELECT availability_reset_on = ((now() AT TIME ZONE 'Asia/Kuala_Lumpur') - interval '9 hours')::date
                              FROM branch_settings WHERE branch_id = 'A'`)).toBe(true);
    await fresh.query(`SELECT reset_station_availability()`);
    expect(await one(fresh, `SELECT kitchen_status FROM products WHERE id = 'a1'`)).toBe('finished');
    expect(await one(fresh, `SELECT count(*)::int FROM pg_trigger WHERE tgname = 'shifts_close_resets_availability'`)).toBe(0);
  }, 60000);
});
