import { describe, it, expect } from 'vitest';
import { menuTabFromParam, menuPath } from './menuTab';

describe('Menu page tabs', () => {
  it('opens the asked tab, Products otherwise', () => {
    expect(menuTabFromParam('categories')).toBe('categories');
    expect(menuTabFromParam('modifiers')).toBe('modifiers');
    expect(menuTabFromParam(null)).toBe('products');
    expect(menuTabFromParam('inventory')).toBe('products');
  });
  it('builds the redirect targets of the old pages', () => {
    expect(menuPath('categories')).toBe('/menu?tab=categories');
  });
});
