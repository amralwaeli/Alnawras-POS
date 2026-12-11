/** Executes 0082 on a real Postgres (see testdb.ts). Tests run in order and share state. */
import { describe, it, expect, beforeAll } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { makeDb, as, one, fails } from './testdb';

const DEV_A = '11111111-1111-1111-1111-111111111111';   // org o1, branch A
const DEV_B = '22222222-2222-2222-2222-222222222222';   // org o1, branch B
const DEV_C = '33333333-3333-3333-3333-333333333333';   // org o2, branch C
const SA    = '44444444-4444-4444-4444-444444444444';   // super admin (also invited to C: never banned)
const OWN_A = '55555555-5555-5555-5555-555555555555';   // invited to A, already banned in the dashboard
const BAN = '2999-12-31T00:00:00.000Z';
const QR = (b: string) => (b === 'A' ? 'a' : b === 'B' ? 'b' : 'c').repeat(64);
const PK = (b: string) => (b === 'A' ? '1' : b === 'B' ? '2' : '3').repeat(64);
const ITEMS = (b: string) => JSON.stringify([{ product_id: `p${b}`, quantity: 1 }]);
let db: PGlite;
const sessions: Record<string, string> = {};

const anon = <R>(fn: () => Promise<R>) => as(db, 'anon', null, fn);
const dev = <R>(uid: string, fn: () => Promise<R>) => as(db, 'authenticated', uid, fn);
const sa = (sql: string) => dev(SA, () => fails(db, sql));
const seed = (b: string, n: number) => `
  INSERT INTO users(id, name, employment_number, role, pin, email, branch_id) VALUES ('u${b}', 'U', 'E${b}', 'waiter', '${1000 + n}', 'u${b}@x', '${b}');
  INSERT INTO categories(id, name, branch_id) VALUES ('c${b}', 'C', '${b}');
  INSERT INTO products(id, name, category, price, branch_id) VALUES ('p${b}', 'P', 'C', 5, '${b}');
  INSERT INTO modifier_groups(id, name, branch_id) VALUES ('g${b}', 'G', '${b}');
  INSERT INTO modifier_options(id, group_id, name) VALUES ('mo${b}', 'g${b}', 'O');
  INSERT INTO product_modifier_groups(product_id, group_id) VALUES ('p${b}', 'g${b}');
  INSERT INTO tables(id, number, capacity, branch_id, qr_token, ordering_enabled) VALUES ('t${b}', 1, 4, '${b}', '${QR(b)}', true);
  INSERT INTO orders(id, table_number, status, branch_id, order_type, customer_email) VALUES ('o${b}', 1, 'open', '${b}', 'pickup', 'c@x');
  INSERT INTO pickup_tokens(id, token, branch_id, status, active, expires_at) VALUES ('k${b}', '${PK(b)}', '${b}', 'new', true, NOW() + interval '1 day');
  INSERT INTO branch_settings(branch_id) VALUES ('${b}');`;

/** What branch b's device, its staff and its customers can do right now (true = allowed). */
async function access(b: string, uid: string) {
  const rows = (t: string) => dev(uid, () => one<number>(db, `SELECT count(*)::int FROM ${t} WHERE branch_id = $1`, [b]));
  const staffRpc = (sql: string) => dev(uid, () => fails(db, sql));
  const r = {
    branch: await dev(uid, () => one<string | null>(db, 'SELECT public.current_device_branch()')),
    blocked: await dev(uid, () => one<boolean>(db, 'SELECT public.device_tenant_blocked()')),
    orders: await rows('orders'), users: await rows('users'), products: await rows('products'),
    write: await dev(uid, () => fails(db, `INSERT INTO expenses(id, branch_id, description, amount, created_by, created_by_name)
                                           VALUES ('x' || gen_random_uuid(), $1, 'd', 1, 'u', 'U')`, [b])),
    submit: await staffRpc(`SELECT * FROM public.submit_order_items('o${b}', '${b}', 'u', 'U', '${ITEMS(b)}'::jsonb)`),
    pay: await staffRpc(`SELECT public.pay_order('nope', '${b}', '[{"method":"cash"}]'::jsonb, 0, 'u', 'U', NULL, 0)`),
    print: await staffRpc(`SELECT public.claim_print_jobs('${b}')`),
    pin: await dev(uid, () => one<number>(db, `SELECT count(*)::int FROM public.verify_staff_pin($1, 'till')`,
                                           [String(1000 + 'ABC'.indexOf(b) + 1)]).catch(() => 0)),
    menu: await anon(() => one<number>(db, `SELECT count(*)::int FROM products WHERE branch_id = $1`, [b])),
    options: await anon(() => one<number>(db, `SELECT count(*)::int FROM modifier_options WHERE id = $1`, [`mo${b}`])),
    profile: await anon(() => one(db, 'SELECT public.branch_profile($1)', [b])),
    guestState: await anon(() => one(db, 'SELECT public.guest_state($1)', [sessions[b]])),
    callWaiter: await anon(() => one<boolean>(db, 'SELECT public.guest_call_waiter($1)', [sessions[b]])),
    join: await anon(() => one<any>(db, 'SELECT public.guest_join($1)', [QR(b)])),
    pickup: await anon(() => one(db, 'SELECT public.pickup_open($1)', [PK(b)])),
    receipt: await anon(() => one<boolean>(db, 'SELECT public.pickup_receipt_path_ok($1)', [`${PK(b)}/0123456789abcdef.jpg`])),
  };
  await db.exec(`UPDATE guest_sessions SET created_at = created_at - interval '2 minutes'`);   // join rate limit
  return r;
}

const expectOpen = async (b: string, uid: string) => {
  const r = await access(b, uid);
  expect(r.branch).toBe(b);
  expect(r.blocked).toBe(false);
  expect(r.orders).toBeGreaterThan(0);
  expect(r.users).toBe(1);
  expect(r.products).toBe(1);
  expect(r.write).toBeNull();
  expect(r.submit).toBeNull();
  expect(r.pay).toMatch(/not found|Order/i);      // reached the bill lookup: the branch check passed
  expect(r.print).toBeNull();
  expect(r.pin).toBe(1);
  expect(r.menu).toBe(1);
  expect(r.options).toBe(1);
  expect(r.profile).not.toBeNull();
  expect(r.guestState).not.toBeNull();
  expect(r.callWaiter).toBe(true);
  expect(r.join.session_token).toBeTruthy();
  expect(r.pickup).not.toBeNull();
  expect(r.receipt).toBe(true);
};

const expectClosed = async (b: string, uid: string) => {
  const r = await access(b, uid);
  expect(r.branch).toBeNull();
  expect(r.blocked).toBe(true);
  expect([r.orders, r.users, r.products]).toEqual([0, 0, 0]);
  expect(r.write).toMatch(/row-level security/);
  for (const e of [r.submit, r.pay, r.print]) expect(e).toMatch(/You don't have access\. Contact the developer\./);
  expect(r.pin).toBe(0);
  expect([r.menu, r.options]).toEqual([0, 0]);
  expect(r.profile).toBeNull();
  expect(r.guestState).toBeNull();
  expect(r.callWaiter).toBe(false);
  expect(r.join).toEqual({ closed: true });
  expect(r.pickup).toBeNull();
  expect(r.receipt).toBe(false);
  expect(await anon(() => fails(db, 'SELECT public.guest_submit($1, $2::jsonb)', [sessions[b], ITEMS(b)]))).toMatch(/session has ended/);
  expect(await anon(() => fails(db, 'SELECT public.pickup_submit($1, $2::jsonb, $3::jsonb)', [PK(b),
    JSON.stringify({ customerName: 'Ali', customerPhone: '0123456789', method: 'self', payType: 'cash' }), ITEMS(b)]))).toMatch(/not available/);
  expect(await dev(uid, () => fails(db, `SELECT public.claim_pickup_ready_email('o${b}')`))).toMatch(/not signed in/);
};

const total = () => one<number>(db, `SELECT (SELECT count(*) FROM orders) + (SELECT count(*) FROM order_items)
  + (SELECT count(*) FROM users) + (SELECT count(*) FROM products) + (SELECT count(*) FROM guest_sessions)`);

beforeAll(async () => {
  db = await makeDb();
  await db.exec(`
    INSERT INTO organizations(id, name) VALUES ('o1', 'One'), ('o2', 'Two');
    INSERT INTO branches(id, org_id, name) VALUES ('A', 'o1', 'A'), ('B', 'o1', 'B'), ('C', 'o2', 'C');
    INSERT INTO branch_logins(auth_uid, branch_id) VALUES ('${DEV_A}', 'A'), ('${DEV_B}', 'B'), ('${DEV_C}', 'C');
    INSERT INTO super_admins(auth_uid) VALUES ('${SA}');
    INSERT INTO tenant_invites(token, auth_uid, branch_id, expires_at) VALUES ('i1', '${SA}', 'C', NOW()), ('i2', '${OWN_A}', 'A', NOW());
    INSERT INTO auth.users(id) VALUES ('${DEV_A}'), ('${DEV_B}'), ('${DEV_C}'), ('${SA}');
    INSERT INTO auth.users(id, banned_until) VALUES ('${OWN_A}', '2030-01-01');
    ${seed('A', 1)} ${seed('B', 2)} ${seed('C', 3)}`);
  for (const b of ['A', 'B', 'C']) {
    sessions[b] = (await anon(() => one<any>(db, 'SELECT public.guest_join($1)', [QR(b)]))).session_token;
  }
}, 60000);

describe('tenant deactivation', () => {
  it('active branches work for devices, staff and customers', async () => {
    await expectOpen('A', DEV_A);
    await expectOpen('B', DEV_B);
    await expectOpen('C', DEV_C);
  });

  it('a suspended branch loses all access; its sister branch does not', async () => {
    const before = await total();
    expect(await sa(`UPDATE branches SET status = 'suspended' WHERE id = 'A'`)).toBeNull();
    await expectClosed('A', DEV_A);
    await expectOpen('B', DEV_B);
    expect(await total()).toBe(before + 2);     // B's submit + guest join; nothing of A's was removed
  });

  it('the super admin still reads and reactivates it', async () => {
    expect(await dev(SA, () => one(db, `SELECT status FROM branches WHERE id = 'A'`))).toBe('suspended');
    expect(await dev(SA, () => one(db, `SELECT count(*)::int FROM organizations WHERE id IN ('o1', 'o2')`))).toBe(2);
    expect(await dev(SA, () => one(db, 'SELECT public.is_current_user_super_admin()'))).toBe(true);
    expect(await anon(() => fails(db, `SELECT public._branch_is_active('A')`))).toMatch(/permission denied/);
    expect(await sa(`UPDATE branches SET status = 'active' WHERE id = 'A'`)).toBeNull();
    await expectOpen('A', DEV_A);                // same device token, same guest session
  });

  it("an expired branch is closed too", async () => {
    expect(await sa(`UPDATE branches SET status = 'expired' WHERE id = 'B'`)).toBeNull();
    await expectClosed('B', DEV_B);
    expect(await sa(`UPDATE branches SET status = 'active' WHERE id = 'B'`)).toBeNull();
    await expectOpen('B', DEV_B);
  });

  it('a suspended organization closes all its branches, and only them', async () => {
    expect(await sa(`UPDATE organizations SET status = 'suspended' WHERE id = 'o1'`)).toBeNull();
    await expectClosed('A', DEV_A);
    await expectClosed('B', DEV_B);
    await expectOpen('C', DEV_C);
    expect(await sa(`UPDATE organizations SET status = 'active' WHERE id = 'o1'`)).toBeNull();
    await expectOpen('A', DEV_A);
    await expectOpen('B', DEV_B);
  });

  it('a device of a closed tenant cannot switch it back on', async () => {
    expect(await sa(`UPDATE branches SET status = 'suspended' WHERE id = 'C'`)).toBeNull();
    await dev(DEV_C, () => fails(db, `UPDATE branches SET status = 'active' WHERE id = 'C'`));
    await dev(DEV_C, () => fails(db, `UPDATE organizations SET status = 'active' WHERE id = 'o2'`));
    expect(await one(db, `SELECT status FROM branches WHERE id = 'C'`)).toBe('suspended');
  });
});

describe('sign-in bans', () => {
  const bans = async () => Object.fromEntries((await db.query<any>(`SELECT id::text, banned_until FROM auth.users`)).rows
    .map(r => [r.id, r.banned_until ? new Date(r.banned_until).toISOString() : null]));
  const login = async (uid: string) => {
    const s = await one<string>(db, `INSERT INTO auth.sessions(user_id) VALUES ($1) RETURNING id::text`, [uid]);
    await db.query(`INSERT INTO auth.refresh_tokens(user_id, session_id) VALUES ($1, $2)`, [uid, s]);
  };
  const sessions = (uid: string) => one<number>(db,
    `SELECT (SELECT count(*) FROM auth.sessions WHERE user_id = $1) + (SELECT count(*) FROM auth.refresh_tokens WHERE user_id = $1::text)`, [uid]);

  it("bans a switched-off tenant's logins (C is off from above), never the super admin or an active tenant", async () => {
    const b = await bans();
    expect(b[DEV_C]).toBe(BAN);
    expect([b[DEV_A], b[DEV_B], b[SA]]).toEqual([null, null, null]);
    expect(b[OWN_A]).toBe('2030-01-01T00:00:00.000Z');
  });

  it('switching a branch off bans its logins and ends their sessions; on again lifts only that ban', async () => {
    await login(DEV_A); await login(DEV_B);
    expect(await sa(`UPDATE branches SET status = 'suspended' WHERE id = 'A'`)).toBeNull();
    let b = await bans();
    expect(b[DEV_A]).toBe(BAN);
    expect(b[OWN_A]).toBe('2030-01-01T00:00:00.000Z');      // a dashboard ban is kept as it was
    expect(b[DEV_B]).toBeNull();
    expect(await sessions(DEV_A)).toBe(0);
    expect(await sessions(DEV_B)).toBe(2);
    await one(db, 'SELECT public._sync_tenant_bans()');      // idempotent
    expect(await bans()).toEqual(b);
    expect(await sa(`UPDATE branches SET status = 'active' WHERE id = 'A'`)).toBeNull();
    b = await bans();
    expect(b[DEV_A]).toBeNull();
    expect(b[OWN_A]).toBe('2030-01-01T00:00:00.000Z');
  });

  it("an organization switched off bans all its branches' logins, and on again lifts them", async () => {
    expect(await sa(`UPDATE organizations SET status = 'suspended' WHERE id = 'o1'`)).toBeNull();
    expect((await bans())[DEV_A]).toBe(BAN);
    expect((await bans())[DEV_B]).toBe(BAN);
    expect(await sessions(DEV_B)).toBe(0);
    expect(await sa(`UPDATE organizations SET status = 'active' WHERE id = 'o1'`)).toBeNull();
    expect([(await bans())[DEV_A], (await bans())[DEV_B], (await bans())[SA]]).toEqual([null, null, null]);
  });

  it('lifts our ban from any login no switched-off tenant still needs', async () => {
    await db.exec(`UPDATE auth.users SET banned_until = '${BAN}' WHERE id IN ('${SA}', '${DEV_A}')`);
    await one(db, 'SELECT public._sync_tenant_bans()');
    const b = await bans();
    expect([b[SA], b[DEV_A]]).toEqual([null, null]);
    expect(b[DEV_C]).toBe(BAN);                                // C is still off
  });

  it('nobody but the database can call the ban functions', async () => {
    for (const f of ['_sync_tenant_bans()', '_tenant_logins()']) {
      expect(await dev(DEV_A, () => fails(db, `SELECT public.${f}`))).toMatch(/permission denied/);
      expect(await dev(SA, () => fails(db, `SELECT public.${f}`))).toMatch(/permission denied/);
    }
  });
});
