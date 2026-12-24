/** Runs the real function on a real Postgres (PGlite); only the network and Supabase Auth are faked. */
import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { makeDb, as, one } from '../../migrations/testdb';
import { MIGRATIONS } from './migrations';

const h = vi.hoisted(() => ({ db: null as any, fail: '' }));
const failing = (step: string) => h.fail === step && { data: null, error: { message: `${step} is down` } };

vi.mock('https://esm.sh/@supabase/supabase-js@2.39.3', () => {
  const run = async (sql: string, params: any[]) => {
    try { return { data: (await h.db.query(sql, params)).rows, error: null }; }
    catch (e: any) { return { data: null, error: { message: e.message } }; }
  };
  const saveUser = async (step: string, sql: string, params: any[]) => {
    const r = failing(step) || await run(`${sql} RETURNING id`, params);
    if (h.fail === `${step} reply`) return { data: null, error: { message: 'timeout' } };
    return r.error ? r : { data: { user: r.data[0] }, error: null };
  };
  return {
    createClient: () => ({
      rpc: async () => ({ data: true, error: null }),
      from: (table: string) => ({
        select: (cols: string) => ({
          eq: async (col: string, v: string) => failing('register read') || run(`SELECT ${cols} FROM ${table} WHERE ${col} = $1`, [v]),
        }),
        upsert: async (row: any, o?: { onConflict: string }) => {
          const k = Object.keys(row);
          return run(`INSERT INTO ${table}(${k}) VALUES (${k.map((_, i) => `$${i + 1}`)}) ON CONFLICT (${o?.onConflict ?? 'id'})
            DO UPDATE SET ${k.map(c => `${c} = EXCLUDED.${c}`)}`, Object.values(row));
        },
      }),
      auth: { admin: {
        createUser: (u: any) => saveUser('create user', 'INSERT INTO auth.users(id, email, password) VALUES ($1, $2, $3)', [randomUUID(), u.email, u.password]),
        updateUserById: (id: string, u: any) => saveUser('update user', 'UPDATE auth.users SET email = $2, password = $3 WHERE id = $1', [id, u.email, u.password]),
      } },
    }),
  };
});

let db: PGlite;
let handler: (req: Request) => Promise<Response>;
const NAME = `Ali's "Grill"`;
const setup = async (email = 'a@b.co') => (await handler(new Request('http://x', { method: 'POST', body: JSON.stringify({
  tenantName: NAME, email, projectUrl: 'https://abcdefghijklmnopqrst.supabase.co', accessToken: 'x'.repeat(30) }) }))).json();
const passwordOf = (email: string) => one<string>(db, 'SELECT password FROM auth.users WHERE email = $1', [email]);
/** `step` fails: a table refuses new rows, or one of the faked calls answers with an error. */
const breakStep = async (step: string) => {
  h.fail = step;
  if (/^[a-z_]+$/.test(step)) await db.exec(`CREATE TRIGGER zz_boom BEFORE INSERT ON ${step} FOR EACH ROW EXECUTE FUNCTION zz_boom()`);
};
const repair = async () => {
  if (/^[a-z_]+$/.test(h.fail)) await db.exec(`DROP TRIGGER zz_boom ON ${h.fail}`);
  h.fail = '';
};
const expectOneRestaurant = async (email: string) => {
  expect((await db.query(`SELECT o.name AS org, b.name AS branch, l.email, u.email AS user_email, s.business_name, t.email AS registered
    FROM organizations o JOIN branches b ON b.org_id = o.id LEFT JOIN branch_logins l ON l.branch_id = b.id
    LEFT JOIN auth.users u ON u.id::text = l.auth_uid LEFT JOIN branch_settings s ON s.branch_id = b.id
    CROSS JOIN onetime_tenants t WHERE o.id <> 'org-default'`)).rows)
    .toEqual([{ org: NAME, branch: NAME, email, user_email: email, business_name: NAME, registered: email }]);
  // 2 organizations: this one and 0018's placeholder.
  expect(await one(db, `SELECT (SELECT count(*) FROM organizations) || '/' || (SELECT count(*) FROM branch_logins)`)).toBe('2/1');
};

beforeAll(async () => {
  h.db = db = await makeDb(MIGRATIONS[MIGRATIONS.length - 1].name);
  await db.exec(`
    ALTER TABLE auth.users ADD COLUMN password text, ADD COLUMN last_sign_in_at timestamptz, ADD UNIQUE (email);
    CREATE FUNCTION zz_boom() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION '% is down', TG_TABLE_NAME; END $$;
    CREATE SCHEMA smartpos_admin; CREATE TABLE smartpos_admin.migrations (name text PRIMARY KEY, applied_at timestamptz DEFAULT now());
    INSERT INTO smartpos_admin.migrations(name) VALUES ${MIGRATIONS.map(m => `('${m.name}')`)};`);
  const env: Record<string, string> = {
    SUPABASE_URL: 'https://main.supabase.co', SUPABASE_ANON_KEY: 'a', SUPABASE_SERVICE_ROLE_KEY: 's',
    LICENSE_PRIVATE_KEY: generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64'),
  };
  vi.stubGlobal('Deno', { env: { get: (k: string) => env[k] }, serve: (f: typeof handler) => { handler = f; } });
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (url.endsWith('/api-keys')) return Response.json([{ name: 'anon', api_key: 'A' }, { name: 'service_role', api_key: 'S' }]);
    if (!url.endsWith('/database/query')) return Response.json({});
    const { query } = JSON.parse(init.body as string);
    if (h.fail === 'sign-in read' && /LEFT JOIN public.branch_logins/.test(query)) return new Response('down', { status: 500 });
    try { return Response.json((await db.exec(query)).at(-1)?.rows ?? []); }
    catch (e: any) { return new Response(e.message, { status: 400 }); }
  });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  await import('./index');
}, 60_000);

beforeEach(() => db.exec(`DELETE FROM onetime_tenants; DELETE FROM smartpos_license; DELETE FROM branch_logins; DELETE FROM auth.users;
  DELETE FROM branch_settings; DELETE FROM branches WHERE id <> 'branch-1'; DELETE FROM organizations WHERE id <> 'org-default';`));

describe('one-time customer setup', () => {
  it('sets up an empty project, and a second run keeps the password', async () => {
    const first = await setup();
    expect(first).toMatchObject({ success: true, warnings: [] });
    expect(await passwordOf('a@b.co')).toBe(first.tempPassword);
    await expectOneRestaurant('a@b.co');
    const uid = await one<string>(db, 'SELECT auth_uid FROM branch_logins');
    await as(db, 'authenticated', uid, async () =>
      expect(await one(db, 'SELECT public.branch_profile(public.current_device_branch())')).toMatchObject({ business_name: NAME }));

    expect(await setup()).toMatchObject({ success: true, tempPassword: null, warnings: [expect.stringMatching(/were kept/)] });
    expect(await passwordOf('a@b.co')).toBe(first.tempPassword);
    await expectOneRestaurant('a@b.co');
  });

  const steps = ['sign-in read', 'create user', 'create user reply', 'organizations', 'branches', 'branch_logins',
    'branch_settings', 'smartpos_license', 'onetime_tenants'];
  it.each(steps.flatMap(s => [[s, 'a@b.co'], [s, 'right@b.co']]))('recovers when "%s" fails once, rerun with %s', async (step, email) => {
    await breakStep(step);
    const failed = await setup().finally(repair);
    expect(failed.success).toBe(false);
    const again = await setup(email);
    expect(again).toMatchObject({ success: true, tempPassword: expect.any(String), warnings: [] });
    expect(await passwordOf(email)).toBe(again.tempPassword);
    await expectOneRestaurant(email);
    expect((await setup(email)).tempPassword).toBeNull();       // registered now
    expect(await passwordOf(email)).toBe(again.tempPassword);
  });

  it('recovers when changing the half-made sign-in fails too, or that user was deleted', async () => {
    await breakStep('onetime_tenants'); await setup().finally(repair);
    await breakStep('update user'); expect((await setup().finally(repair)).success).toBe(false);
    await db.exec('DELETE FROM auth.users');
    expect(await setup()).toMatchObject({ success: true, tempPassword: expect.any(String) });
    await expectOneRestaurant('a@b.co');
  });

  it('never changes a password in use: register unreadable, or the project missing from it', async () => {
    const { tempPassword } = await setup();
    await breakStep('register read');
    expect((await setup().finally(repair)).error).toMatch(/checking the register/);
    expect((await setup('other@b.co')).error).toMatch(/already registered/);
    await db.exec(`DELETE FROM onetime_tenants; UPDATE auth.users SET last_sign_in_at = now()`);
    expect((await setup()).error).toMatch(/already has a sign-in in use/);
    expect(await passwordOf('a@b.co')).toBe(tempPassword);
  });

  it.each([['no branch login yet', false], ['a half-made setup under another email', true]])(
    'never changes the password of a signed-in user with the typed email: %s', async (_, halfMade) => {
      if (halfMade) { await breakStep('onetime_tenants'); await setup().finally(repair); }
      await db.query(`INSERT INTO auth.users(id, email, password, last_sign_in_at) VALUES ($1, 'used@b.co', 'theirs', now())`, [randomUUID()]);
      expect((await setup('used@b.co')).error).toMatch(/already has a sign-in in use/);
      expect(await passwordOf('used@b.co')).toBe('theirs');
    });
});
