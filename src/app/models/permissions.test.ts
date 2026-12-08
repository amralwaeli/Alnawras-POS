import { describe, it, expect } from 'vitest';
import { permissionsFor, rolesOf, ROLE_PERMISSIONS, canCashierAddItems, canOpenTableOrdering, switchableRoles, ASSIGNABLE_ROLES, roleLabel } from './types';

describe('combined permissions for people with several jobs', () => {
  it('a cashier who is also HR and accountant gets all three roles\' access', () => {
    const p = permissionsFor({ role: 'cashier', extraRoles: ['hr', 'accounting'] });
    expect(p.canProcessPayments).toBe(true);                                   // cashier
    expect(p.canManageStaff).toBe(ROLE_PERMISSIONS.hr.canManageStaff);         // HR
    expect(p.canManageAccounting).toBe(ROLE_PERMISSIONS.accounting.canManageAccounting);
  });

  it('with no extra roles it is exactly the main role', () => {
    expect(permissionsFor({ role: 'waiter' })).toEqual(ROLE_PERMISSIONS.waiter);
  });

  it('lists each role once', () => {
    expect(rolesOf({ role: 'cashier', extraRoles: ['waiter', 'cashier'] })).toEqual(['cashier', 'waiter']);
  });
});

describe('Cashier Adding (0075)', () => {
  const plain = { role: 'cashier', allRoles: ['cashier'] };
  const adding = { role: 'cashier', allRoles: ['cashier', 'cashier_adding'] };

  it('only a cashier given Cashier Adding gets the table Add Items button and the ordering screen', () => {
    expect(canCashierAddItems(adding)).toBe(true);
    expect(canOpenTableOrdering(adding)).toBe(true);
    expect(canCashierAddItems(plain)).toBe(false);
    expect(canOpenTableOrdering(plain)).toBe(false);
    expect(canCashierAddItems({ role: 'cashier', extraRoles: ['cashier_adding'] })).toBe(true);   // before allRoles is set
  });

  it('grants no other permission: still a cashier in every other way', () => {
    expect(permissionsFor(adding)).toEqual(ROLE_PERMISSIONS.cashier);
  });

  it('the people who used the ordering screen before keep it; back office does not get it', () => {
    for (const role of ['waiter', 'swaiter', 'admin', 'manager', 'supervisor', 'cancellation']) expect(canOpenTableOrdering({ role })).toBe(true);
    for (const role of ['kitchen', 'juice', 'shawarma', 'hr', 'staff', 'accounting']) expect(canOpenTableOrdering({ role })).toBe(false);
  });

  it('is not a switchable job and only an extra role', () => {
    expect(switchableRoles(adding)).toEqual(['cashier']);
    expect(switchableRoles({ role: 'cashier', allRoles: ['cashier', 'waiter', 'cashier_adding'] })).toEqual(['cashier', 'waiter']);
    const meta = ASSIGNABLE_ROLES.find(r => r.value === 'cashier_adding');
    expect(meta?.extraOnly).toBe(true);
    expect(roleLabel('cashier_adding')).toBe('Cashier Adding');
  });
});
