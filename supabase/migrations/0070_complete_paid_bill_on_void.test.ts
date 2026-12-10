/** Executes 0070 on a real Postgres (see testdb.ts). Tests run in order and share state. */
import { describe, it, expect, beforeAll } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { makeDb, as, fails, one } from './testdb';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const DEV_A = '11111111-1111-1111-1111-111111111111';
let db: PGlite;

const voidItem = (item: string, order: string) =>
  as(db, 'authenticated', DEV_A, () =>
    db.query(`SELECT public.void_order_item($1, $2, 'A', 'wrong', 'u1', 'Sara')`, [item, order]));
const pay = (order: string, items: string[], pct: number | null) =>
  as(db, 'authenticated', DEV_A, async () => (await db.query<any>(
    `SELECT * FROM public.pay_order_items($1, $2, 'cash', NULL, 'c', 'C', 'A', $3)`, [order, items, pct])).rows[0]);
const item = (id: string, oid: string, sub: number, status = 'served', paid = false) =>
  `('${id}', '${oid}', 'tea', 'Tea', 1, ${sub}, ${sub}, 'w', 'W', 'A', '${status}', ${paid})`;
const order = (id: string) =>
  db.query<any>(`SELECT status, payment_status, payment_method, bill_number, subtotal, tax, discount, total
                 FROM orders WHERE id = $1`, [id]).then(r => r.rows[0]);
const money = async (id: string) => {
  const o = await order(id);
  return [Number(o.subtotal), Number(o.tax), Number(o.discount), Number(o.total)];
};
const table = (id: string) =>
  db.query<any>(`SELECT status, current_order_id FROM tables WHERE id = $1`, [id]).then(r => r.rows[0]);

beforeAll(async () => {
  db = await makeDb();
  await db.exec(`
    INSERT INTO organizations(id, name) VALUES ('o', 'O');
    INSERT INTO branches(id, org_id, name) VALUES ('A', 'o', 'A');
    INSERT INTO branch_logins(auth_uid, branch_id) VALUES ('${DEV_A}', 'A');
    INSERT INTO products(id, name, category, price, branch_id) VALUES ('tea', 'Tea', 'Drinks', 10, 'A');
    INSERT INTO tables(id, number, capacity, branch_id, status, current_order_id, ordering_enabled)
      VALUES ('t15', 15, 4, 'A', 'occupied', 'b15', true), ('t2', 2, 4, 'A', 'occupied', 'o2', false),
             ('t3', 3, 4, 'A', 'occupied', 'o3', false), ('t4', 4, 4, 'A', 'occupied', 'stuck', false),
             ('t5', 5, 4, 'A', 'occupied', 'normal', false), ('t6', 6, 4, 'A', 'occupied', 'live6', false),
             ('t7', 7, 4, 'A', 'available', NULL, false);
    INSERT INTO orders(id, table_id, table_number, status, order_type, branch_id, subtotal, total)
      VALUES ('b15', 't15', 15, 'open', 'dine-in', 'A', 60, 60), ('o2', 't2', 2, 'open', 'dine-in', 'A', 30, 30),
             ('o3', 't3', 3, 'open', 'dine-in', 'A', 10, 10), ('normal', 't5', 5, 'open', 'dine-in', 'A', 20, 20),
             ('live6', 't6', 6, 'open', 'dine-in', 'A', 10, 10);
    -- already stuck as on prod (Belad Table 15): all live items paid at 10% off, the 6th voided
    INSERT INTO orders(id, table_id, table_number, status, order_type, branch_id, subtotal, total, split_discount_pct)
      VALUES ('stuck', 't4', 4, 'open', 'dine-in', 'A', 48, 48, 10),
             ('ghost', 't7', 7, 'open', 'dine-in', 'A', 10, 10, 0);   -- no table points at it (not on t6: 0080)
    INSERT INTO order_items(id, order_id, product_id, product_name, quantity, price, subtotal, added_by, added_by_name, branch_id, status, paid)
      VALUES ${item('i1', 'b15', 10)}, ${item('i2', 'b15', 10)}, ${item('i3', 'b15', 10)},
             ${item('i4', 'b15', 10)}, ${item('i5', 'b15', 8)}, ${item('i6', 'b15', 12)},
             ${item('j1', 'o2', 10)}, ${item('j2', 'o2', 10)}, ${item('j3', 'o2', 10)},
             ${item('k1', 'o3', 10)},
             ${item('s1', 'stuck', 20, 'served', true)}, ${item('s2', 'stuck', 28, 'served', true)},
             ${item('s3', 'stuck', 12, 'cancelled')},
             ${item('n1', 'normal', 10, 'served', true)}, ${item('n2', 'normal', 10)},
             ${item('g1', 'ghost', 10, 'served', true)}, ${item('l1', 'live6', 10)};
    INSERT INTO order_payments(id, order_id, amount, method, item_ids, branch_id)
      VALUES ('ps1', 'stuck', 18.00, 'cash', '["s1"]', 'A'), ('ps2', 'stuck', 25.20, 'card', '["s2"]', 'A'),
             ('pn1', 'normal', 10, 'cash', '["n1"]', 'A'), ('pg1', 'ghost', 10, 'cash', '["g1"]', 'A');
    INSERT INTO order_groups(id, table_id, branch_id, order_id) VALUES ('g15', 't15', 'A', 'b15'), ('g6', 't6', 'A', 'live6');
    INSERT INTO guest_sessions(id, group_id, table_id, branch_id, token) VALUES ('gs15', 'g15', 't15', 'A', 'tok15');
    INSERT INTO qr_sessions(id, table_id, branch_id) VALUES ('q15', 't15', 'A');`);
}, 60000);

describe('0070 complete a fully paid bill on void', () => {
  it('split-pay 5 items at 10% off, void the 6th: completed, table freed, total = payments', async () => {
    expect((await pay('b15', ['i1', 'i2'], 10)).order_completed).toBe(false);
    expect((await pay('b15', ['i3', 'i4', 'i5'], 10)).order_completed).toBe(false);
    expect(Number(await one(db, `SELECT SUM(amount) FROM order_payments WHERE order_id = 'b15'`))).toBe(43.2);
    await voidItem('i6', 'b15');
    const o = await order('b15');
    expect([o.status, o.payment_status, o.payment_method]).toEqual(['completed', 'paid', 'split']);
    expect(o.bill_number).toBeTruthy();
    expect(await money('b15')).toEqual([48, 0, 4.8, 43.2]);
    expect(await table('t15')).toEqual({ status: 'available', current_order_id: null });
    expect(await one(db, `SELECT ordering_enabled FROM tables WHERE id = 't15'`)).toBe(false);
    expect(await one(db, `SELECT status FROM order_groups WHERE id = 'g15'`)).toBe('closed');
    expect(await one(db, `SELECT status FROM guest_sessions WHERE id = 'gs15'`)).toBe('closed');
    expect(await one(db, `SELECT active FROM qr_sessions WHERE id = 'q15'`)).toBe(false);
  });

  it('voiding when another unpaid item remains keeps the bill open', async () => {
    await pay('o2', ['j1'], null);
    await voidItem('j2', 'o2');
    expect((await order('o2')).status).toBe('open');
    expect(await table('t2')).toEqual({ status: 'occupied', current_order_id: 'o2' });
  });

  it('voiding the only item of an unpaid bill still cancels it (0061)', async () => {
    await voidItem('k1', 'o3');
    expect((await order('o3')).status).toBe('cancelled');
    expect(await table('t3')).toEqual({ status: 'available', current_order_id: null });
  });

  it('the helper is internal', async () => {
    for (const role of ['anon', 'authenticated'] as const)
      expect(await as(db, role, DEV_A, () => fails(db, `SELECT public._complete_bill_if_all_paid('stuck')`)))
        .toMatch(/permission denied/);
  });

  it('the cleanup (re-running the migration) completes the stuck bill and leaves others alone', async () => {
    const sql = readFileSync(fileURLToPath(new URL('./0070_complete_paid_bill_on_void.sql', import.meta.url)), 'utf8');
    await expect(db.exec(sql)).resolves.toBeTruthy();
    const s = await order('stuck');
    expect([s.status, s.payment_status]).toEqual(['completed', 'paid']);
    expect(s.bill_number).toBeTruthy();
    expect(await money('stuck')).toEqual([48, 0, 4.8, 43.2]);
    expect(await table('t4')).toEqual({ status: 'available', current_order_id: null });
    expect((await order('normal')).status).toBe('open');
    expect(await table('t5')).toEqual({ status: 'occupied', current_order_id: 'normal' });
    // ghost: no table points at it, so it is left alone; t6's live bill keeps its table and party
    expect((await order('ghost')).status).toBe('open');
    expect(await table('t6')).toEqual({ status: 'occupied', current_order_id: 'live6' });
    expect(await one(db, `SELECT status FROM order_groups WHERE id = 'g6'`)).toBe('active');
    expect((await order('o2')).status).toBe('open');
  });
});
