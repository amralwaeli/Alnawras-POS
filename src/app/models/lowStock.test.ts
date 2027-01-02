import { describe, it, expect } from 'vitest';
import { isLowStock, isSoldOut } from './businessLogic';

describe('low stock (dashboard banner)', () => {
  it('never counts a product that does not track stock', () => {
    expect(isLowStock({ trackStock: false, stock: 0, reorderPoint: 10 })).toBe(false);
  });

  it('counts a tracked product at or under its reorder point', () => {
    expect(isLowStock({ trackStock: true, stock: 10, reorderPoint: 10 })).toBe(true);
    expect(isLowStock({ trackStock: true, stock: 11, reorderPoint: 10 })).toBe(false);
  });

  it('with no reorder point set, warns at 5', () => {
    expect(isLowStock({ trackStock: true, stock: 5, reorderPoint: 0 })).toBe(true);
    expect(isLowStock({ trackStock: true, stock: 6, reorderPoint: 0 })).toBe(false);
  });

  it('a menu of untracked items gives a zero count (banner hidden)', () => {
    const menu = Array.from({ length: 268 }, () => ({ trackStock: false, stock: 0, reorderPoint: 0 }));
    expect(menu.filter(isLowStock).length).toBe(0);
  });
});

it('sold out: only a counted item, at zero or below', () => {
  const at = (trackStock: boolean, stock: number) => isSoldOut({ trackStock, stock });
  expect([at(true, 0), at(true, -1), at(true, 1), at(false, 0)]).toEqual([true, true, false, false]);
});
