import { describe, it, expect } from 'vitest';
import { homePath } from './homePath';

describe('homePath', () => {
  it('sends each role to its own landing page', () => {
    expect(homePath('supervisor')).toBe('/reports');
    expect(homePath('hr')).toBe('/workforce/employees');
    expect(homePath('waiter')).toBe('/dashboard');
    expect(homePath('stock')).toBe('/stock');
    expect(homePath('staff')).toBe('/quotes-invoices?kind=invoice');
  });
  it('falls back to the admin dashboard for an unknown role', () => {
    expect(homePath('someone-new')).toBe('/admin-dashboard');
    expect(homePath(undefined)).toBe('/admin-dashboard');
  });
});
