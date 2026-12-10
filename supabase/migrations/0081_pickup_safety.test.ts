/** Executes 0081 on a real Postgres (see testdb.ts). Tests run in order and share state. */
import { describe, it, expect, beforeAll } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { makeDb, as, one, fails } from './testdb';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const DEV_A = '11111111-1111-1111-1111-111111111111';   // branch A, 6% exclusive tax
const DEV_B = '22222222-2222-2222-2222-222222222222';
const TK = (c: string) => c.repeat(64);                    // pickup link tokens
const RURL = (name: string) => `https://x.supabase.co/storage/v1/object/public/pickup-receipts/${name}`;
const RNAME = (tok: string, n = 0) => `${tok}/${String(n).repeat(16)}.jpg`;
let db: PGlite;

const anon = <R>(fn: () => Promise<R>) => as(db, 'anon', null, fn);
const upload = (name: string) =>
  anon(() => fails(db, `INSERT INTO storage.objects(bucket_id, name) VALUES ('pickup-receipts', $1)`, [name]));
const submit = (tok: string, details: any, items: any[] = [{ product_id: 'p', quantity: 2 }]) =>
  anon(() => fails(db, 'SELECT public.pickup_submit($1, $2::jsonb, $3::jsonb)',
    [tok, JSON.stringify({ customerName: 'Ali', customerPhone: '0123456789', method: 'self', payType: 'cash', ...details }), JSON.stringify(items)]));
const orderOf = (tok: string) => one<string>(db, `SELECT order_id FROM pickup_tokens WHERE token = $1`, [tok]);
const markPicked = (oid: string, dev = DEV_A, branch = 'A') =>
  as(db, 'authenticated', dev, () => fails(db, `SELECT public.pickup_mark_picked($1, $2, 'c', 'Cashier')`, [oid, branch]));
const order = async (oid: string) => (await db.query<any>(`SELECT * FROM orders WHERE id = $1`, [oid])).rows[0];
const token = async (tok: string) => (await db.query<any>(`SELECT active, status FROM pickup_tokens WHERE token = $1`, [tok])).rows[0];

beforeAll(async () => {
  db = await makeDb();
  await db.exec(`
    INSERT INTO organizations(id, name) VALUES ('o', 'O');
    INSERT INTO branches(id, org_id, name) VALUES ('A', 'o', 'A'), ('B', 'o', 'B');
    INSERT INTO branch_logins(auth_uid, branch_id) VALUES ('${DEV_A}', 'A'), ('${DEV_B}', 'B');
    INSERT INTO products(id, name, category, price, branch_id) VALUES ('p', 'P', 'C', 10, 'A');
    INSERT INTO branch_settings(branch_id, tax_enabled, tax_rate, tax_inclusive) VALUES ('A', true, 6, false);
    INSERT INTO pickup_tokens(id, token, branch_id, status, active, expires_at) VALUES
      ('k1', '${TK('1')}', 'A', 'new', true, NOW() + interval '1 day'),
      ('k2', '${TK('2')}', 'A', 'new', true, NOW() + interval '1 day'),
      ('k3', '${TK('3')}', 'A', 'new', true, NOW() + interval '1 day'),
      ('k4', '${TK('4')}', 'A', 'new', true, NOW() + interval '1 day'),
      ('k5', '${TK('5')}', 'A', 'new', true, NOW() + interval '1 day'),
      ('kx', '${TK('a')}', 'A', 'new', true, NOW() - interval '1 hour');
  `);
}, 60000);

describe('receipt uploads', () => {
  it('limits the bucket to 2 MB images', async () => {
    const b = (await db.query<any>(`SELECT file_size_limit, allowed_mime_types FROM storage.buckets WHERE id = 'pickup-receipts'`)).rows[0];
    expect(Number(b.file_size_limit)).toBe(2097152);
    expect(b.allowed_mime_types).toEqual(['image/jpeg', 'image/png', 'image/webp']);
  });

  it('takes a file only under an open link', async () => {
    expect(await upload(RNAME(TK('1')))).toBeNull();
    for (const bad of ['mine.png', `${TK('1').slice(0, 16)}-0123456789abcdef.jpg`, `${TK('1')}/0123456789abcdef.pdf`,
                       `${TK('9')}/0123456789abcdef.jpg`, `${TK('a')}/0123456789abcdef.jpg`, `${TK('1')}/../x.jpg`]) {
      expect(await upload(bad), bad).toMatch(/row-level security/);
    }
  });

  it('takes at most 5 files per link', async () => {
    for (let n = 1; n < 5; n++) expect(await upload(RNAME(TK('1'), n))).toBeNull();
    expect(await upload(RNAME(TK('1'), 5))).toMatch(/row-level security/);
  });
});

describe('pickup_submit', () => {
  it("refuses another link's receipt and oversized orders", async () => {
    expect(await upload(RNAME(TK('3')))).toBeNull();
    expect(await submit(TK('2'), { payType: 'online', receiptUrl: RURL(RNAME(TK('3'))) })).toMatch(/Invalid receipt/);
    expect(await submit(TK('2'), {}, Array.from({ length: 31 }, () => ({ product_id: 'p', quantity: 1 })))).toMatch(/too large/);
    expect(await submit(TK('2'), {}, [{ product_id: 'p', quantity: 60 }, { product_id: 'p', quantity: 41 }])).toMatch(/too large/);
  });

  it('places an online order with its own receipt; the link then takes no more files', async () => {
    expect(await submit(TK('1'), { payType: 'online', receiptUrl: RURL(RNAME(TK('1'))) })).toBeNull();
    expect((await order(await orderOf(TK('1')))).payment_status).toBe('pending_verification');
    expect(await upload(RNAME(TK('3'), 7))).toBeNull();   // link 3 still open
    expect(await submit(TK('3'), { payType: 'online', receiptUrl: RURL(RNAME(TK('3'))) })).toBeNull();
    // used links are closed to uploads (tested on a link with room left)
    await db.exec(`DELETE FROM storage.objects WHERE name LIKE '${TK('1')}/%' AND name <> '${RNAME(TK('1'))}'`);
    expect(await upload(RNAME(TK('1'), 8))).toMatch(/row-level security/);
  });
});

const rpc = (sql: string, params: any[], dev: string | null = DEV_A) =>
  dev ? as(db, 'authenticated', dev, () => fails(db, sql, params)) : anon(() => fails(db, sql, params));
const approve = (oid: string, dev = DEV_A, branch = 'A') =>
  rpc(`SELECT public.approve_pickup_payment($1, $2, 'u1', 'Manager')`, [oid, branch], dev);
const reject = (oid: string) => rpc(`SELECT public.reject_pickup_payment($1, 'A', 'u1', 'Manager', 'blurry')`, [oid]);

describe('payment fields', () => {
  it('the API roles cannot set them directly', async () => {
    const oid = await orderOf(TK('1'));
    for (const set of [`payment_status = 'paid'`, `approved_total = 1`, `ready_email_sent_at = NOW()`, `customer_email = 'x@y.co'`]) {
      expect(await rpc(`UPDATE orders SET ${set} WHERE id = $1`, [oid]), set).toMatch(/latest app version/);
    }
    await rpc(`UPDATE orders SET payment_status = 'paid' WHERE id = $1`, [oid], null);   // anon: no row is touched
    expect((await order(oid)).payment_status).toBe('pending_verification');
    expect(await rpc(`INSERT INTO orders(id, table_number, status, order_type, branch_id, payment_status)
                      VALUES ('fake', 0, 'open', 'pickup', 'A', 'paid')`, [])).toMatch(/latest app version/);
    expect(await rpc(`UPDATE orders SET pickup_status = 'ready' WHERE id = $1`, [oid])).toBeNull();   // other columns as before
    await db.exec(`UPDATE orders SET pickup_status = 'preparing' WHERE id = '${oid}'`);
  });

  it('approve and reject work only from pending_verification, online pickups, own branch', async () => {
    const oid = await orderOf(TK('1'));
    expect(await approve(oid, DEV_B, 'A')).toMatch(/not signed in/);
    expect(await approve(oid, DEV_B, 'B')).toMatch(/not found/);
    expect(await reject(await orderOf(TK('3')))).toBeNull();
    expect((await order(await orderOf(TK('3')))).payment_status).toBe('rejected');
    expect(await approve(await orderOf(TK('3')))).toMatch(/not waiting/);
    expect(await approve(oid)).toBeNull();
    expect(await reject(oid)).toMatch(/not waiting/);
    const o = await order(oid);
    expect([o.payment_status, Number(o.approved_total)]).toEqual(['paid', 21.2]);   // 2 x 10 + 6% tax
    expect(Number(await one(db, `SELECT details->>'approved_total' FROM audit_logs WHERE action = 'pickup.payment_approved' AND entity_id = $1`, [oid]))).toBe(21.2);
  });
});

describe('Mark Picked', () => {
  it('refuses an unapproved pickup and another branch', async () => {
    expect(await markPicked(await orderOf(TK('3')))).toMatch(/not confirmed/);   // rejected
    const oid = await orderOf(TK('1'));
    expect(await markPicked(oid, DEV_B, 'A')).toMatch(/not signed in/);
    expect(await markPicked(oid, DEV_B, 'B')).toMatch(/not found/);
    expect((await order(oid)).status).toBe('open');
  });

  it('a direct table update cannot complete an unpaid pickup', async () => {
    const oid = await orderOf(TK('1'));
    const err = await as(db, 'authenticated', DEV_A, () =>
      fails(db, `UPDATE orders SET status = 'completed', pickup_status = 'picked' WHERE id = $1`, [oid]));
    expect(err).toMatch(/Take the payment/);
  });

  it('refuses a bill changed after approval until it is re-approved', async () => {
    const oid = await orderOf(TK('1'));
    const approvedTotal = async () => Number((await order(oid)).approved_total);
    await db.exec(`INSERT INTO order_items(id, order_id, product_id, product_name, quantity, price, subtotal, added_by, added_by_name, branch_id, status)
                   VALUES ('extra', '${oid}', 'p', 'P', 1, 10, 10, 'w', 'W', 'A', 'pending')`);
    expect(await markPicked(oid)).toMatch(/bill_changed: The bill changed \(now RM 31\.80\)/);
    expect(Number(await one(db, `SELECT COUNT(*) FROM order_payments WHERE order_id = $1`, [oid]))).toBe(0);
    expect(await approve(oid)).toBeNull();                      // staff re-check: still paid, new total
    expect([(await order(oid)).payment_status, await approvedTotal()]).toEqual(['paid', 31.8]);
    expect(await one(db, `SELECT details->>'previous_total' FROM audit_logs WHERE action = 'pickup.payment_rechecked' AND entity_id = $1`, [oid])).toBe('21.20');
    await db.exec(`DELETE FROM order_items WHERE id = 'extra'`);
    expect(await markPicked(oid)).toMatch(/bill_changed/);
    expect(await approve(oid)).toBeNull();
    expect(await approvedTotal()).toBe(21.2);
  });

  it('completes an approved online pickup with a QR payment row and the real tax', async () => {
    const oid = await orderOf(TK('1'));
    expect(await markPicked(oid)).toBeNull();
    const o = await order(oid);
    expect([o.status, o.pickup_status, o.payment_status]).toEqual(['completed', 'picked', 'paid']);
    expect([o.subtotal, o.tax, o.total].map(Number)).toEqual([20, 1.2, 21.2]);
    const pays = (await db.query<any>(`SELECT method, amount, cashier_name FROM order_payments WHERE order_id = $1`, [oid])).rows;
    expect(pays.map(p => [p.method, Number(p.amount), p.cashier_name])).toEqual([['qr', 21.2, 'Cashier']]);
    expect(await token(TK('1'))).toEqual({ active: false, status: 'completed' });
    expect(await markPicked(oid)).toMatch(/already closed/);
    expect(await approve(oid)).toMatch(/not waiting/);
  });

  it('refuses an unpaid cash pickup (it is paid at the till) and approving it', async () => {
    expect(await submit(TK('4'), {})).toBeNull();
    expect(await markPicked(await orderOf(TK('4')))).toMatch(/not confirmed/);
    expect(await approve(await orderOf(TK('4')))).toMatch(/not found/);
  });
});

describe('ready email claim', () => {
  it('a device of the branch claims a ready pickup once', async () => {
    expect(await submit(TK('5'), { customerEmail: 'ali@example.com' })).toBeNull();
    const oid = await orderOf(TK('5'));
    const claim = (dev: string | null) => (dev ? as(db, 'authenticated', dev, () => one<any>(db, `SELECT public.claim_pickup_ready_email($1)`, [oid]))
                                                : anon(() => fails(db, `SELECT public.claim_pickup_ready_email($1)`, [oid])));
    expect(await claim(DEV_A)).toBeNull();                       // not ready yet
    await db.exec(`UPDATE orders SET pickup_status = 'ready' WHERE id = '${oid}'`);
    expect(await claim(DEV_B)).toBeNull();                       // another branch
    expect(await claim(null)).toMatch(/permission denied/);
    expect(await claim(DEV_A)).toMatchObject({ customer_email: 'ali@example.com', customer_name: 'Ali' });
    expect(await claim(DEV_A)).toBeNull();                       // once
  });
});

describe('merge and split', () => {
  it('refuses to merge a bill with any online payment state', async () => {
    const paid = await orderOf(TK('3'));
    const cash = await orderOf(TK('4'));
    const merge = (from: string, into: string) => as(db, 'authenticated', DEV_A, () =>
      fails(db, `SELECT public.merge_orders('A', $1, $2, 'M')`, [from, into]));
    for (const st of ['pending_verification', 'paid', 'rejected']) {
      await db.exec(`UPDATE orders SET payment_status = '${st}' WHERE id = '${paid}'`);
      expect(await merge(paid, cash)).toMatch(/online payment/);
      expect(await merge(cash, paid)).toMatch(/online payment/);
    }
  });

  it('a pickup paid by item is marked picked and its link closes', async () => {
    const oid = await orderOf(TK('4'));
    const items = (await db.query<any>(`SELECT id FROM order_items WHERE order_id = $1`, [oid])).rows.map(r => r.id);
    await as(db, 'authenticated', DEV_A, () =>
      db.query(`SELECT * FROM public.pay_order_items($1, $2, 'cash', NULL, 'c', 'C', 'A')`, [oid, items]));
    const o = await order(oid);
    expect([o.status, o.pickup_status]).toEqual(['completed', 'picked']);
    expect(await token(TK('4'))).toEqual({ active: false, status: 'completed' });
  });

  it('a paid online pickup can still be cancelled by the device', async () => {
    const oid = await orderOf(TK('3'));
    await db.exec(`UPDATE orders SET payment_status = 'paid' WHERE id = '${oid}'`);
    expect(await rpc(`UPDATE orders SET status = 'cancelled' WHERE id = $1`, [oid])).toBeNull();
    expect(await rpc(`UPDATE pickup_tokens SET active = false, status = 'expired' WHERE order_id = $1`, [oid])).toBeNull();
    expect([(await order(oid)).status, (await order(oid)).payment_status]).toEqual(['cancelled', 'paid']);
  });
});

it('is idempotent', async () => {
  const sql = readFileSync(fileURLToPath(new URL('./0081_pickup_safety.sql', import.meta.url)), 'utf8');
  await expect(db.exec(sql)).resolves.toBeTruthy();
});
