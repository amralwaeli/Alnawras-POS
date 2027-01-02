import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createFakeDb } from '../../test/fakeSupabase';

const h = vi.hoisted(() => ({ db: null as any, rpc: vi.fn() }));
vi.mock('../../lib/supabase', () => ({ supabase: { from: (t: string) => h.db.client.from(t), rpc: h.rpc } }));

import { ProductController } from './ProductController';
import type { User, UserRole } from '../models/types';

const user = (role: UserRole): User => ({
  id: `u-${role}`, name: role, employmentNumber: '1', role, pin: '', email: '',
  status: 'active', branchId: 'b1', createdAt: new Date(),
});

describe('ProductController.getProducts permissions', () => {
  beforeEach(() => {
    h.db = createFakeDb({
      products: [
        { id: 'p1', name: 'Chicken Shawarma', station: 'shawarma', branch_id: 'b1', is_active: true, price: 5 },
        { id: 'p2', name: 'Lemon Juice', station: 'juice', branch_id: 'b1', is_active: true, price: 3 },
      ],
    });
  });

  it.each(['shawarma', 'juice', 'kitchen', 'waiter', 'stock'] as UserRole[])('%s user gets the products', async role => {
    const res = await ProductController.getProducts(user(role));
    expect(res.success).toBe(true);
    if (res.success) expect(res.data.map(p => p.id).sort()).toEqual(['p1', 'p2']);
  });

  it('a role with neither permission (hr) is refused', async () => {
    const res = await ProductController.getProducts(user('hr'));
    expect(res.success).toBe(false);
  });
});

describe('ProductController stock entry', () => {
  const row = (id: string, over = {}) => ({ id, name: id, stock: 12, price: 5, track_stock: true, is_active: true, branch_id: 'b1', ...over });
  beforeEach(() => {
    h.rpc.mockReset().mockResolvedValue({ data: 32, error: null });
    h.db = createFakeDb({ products: [row('cake'), row('dish', { track_stock: false }), row('old', { is_active: false }), row('far', { branch_id: 'b2' })] });
  });

  it('adds through the database, which answers the new stock', async () => {
    expect(await ProductController.addStock('cake', 20, user('stock'))).toEqual({ success: true, data: 32 });
    expect(h.rpc).toHaveBeenCalledExactlyOnceWith('add_item_stock', { p_product_id: 'cake', p_qty: 20 });
    expect(h.db.writes()).toEqual([]);
    h.rpc.mockResolvedValue({ data: null, error: { message: 'No' } });
    expect(await ProductController.addStock('cake', 20, user('stock'))).toEqual({ success: false, error: 'No' });
  });

  it('sets the count, 0 included, and changes nothing but the stock', async () => {
    expect(await ProductController.setStock('cake', 0, user('stock'))).toEqual({ success: true, data: 0 });
    expect(h.db.tables.products[0]).toEqual(row('cake', { stock: 0 }));
  });

  it('refuses items that are not counted, removed or of another branch', async () => {
    for (const id of ['dish', 'old', 'far']) expect((await ProductController.setStock(id, 3, user('stock'))).success).toBe(false);
    expect(h.db.tables.products.map((p: any) => p.stock)).toEqual([12, 12, 12, 12]);
  });

  it('refuses impossible amounts and anyone without the Stock role', async () => {
    for (const n of [0, -1, 1.5, NaN, 10000]) expect((await ProductController.addStock('cake', n, user('stock'))).success).toBe(false);
    for (const n of [-1, 1.5, NaN, 10000]) expect((await ProductController.setStock('cake', n, user('stock'))).success).toBe(false);
    for (const role of ['waiter', 'cashier', 'kitchen'] as UserRole[]) {
      expect((await ProductController.addStock('cake', 1, user(role))).success).toBe(false);
      expect((await ProductController.setStock('cake', 1, user(role))).success).toBe(false);
    }
    expect((await ProductController.updateProduct('cake', { price: 1 }, user('stock'))).success).toBe(false);
    expect(h.rpc).not.toHaveBeenCalled();
    expect(h.db.writes()).toEqual([]);
  });
});
