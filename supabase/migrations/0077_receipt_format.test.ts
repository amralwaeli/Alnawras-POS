/** Executes 0077 on a real Postgres (see testdb.ts). */
import { describe, it, expect } from 'vitest';
import { makeDb, one } from './testdb';

describe('0077 receipt format', () => {
  it('adds branch_settings.receipt_format, {} by default', async () => {
    const db = await makeDb();
    await db.exec(`
      INSERT INTO organizations(id, name) VALUES ('o', 'O');
      INSERT INTO branches(id, org_id, name) VALUES ('A', 'o', 'A');
      INSERT INTO branch_settings(branch_id) VALUES ('A');`);
    expect(await one(db, `SELECT receipt_format FROM branch_settings WHERE branch_id = 'A'`)).toEqual({});
    expect(await one(db, `SELECT is_nullable FROM information_schema.columns WHERE table_name = 'branch_settings' AND column_name = 'receipt_format'`)).toBe('NO');
  }, 60000);
});
