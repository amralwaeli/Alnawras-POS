import { describe, it, expect } from 'vitest';
import { visibleWorkforceNav } from './workforceNav';
import { ROLE_PERMISSIONS } from '../../models/types';

const labels = (items: { label: string }[]) => items.map(i => i.label);

describe('Workforce tabs', () => {
  it('admin with every module on sees all six, Performance included', () => {
    expect(labels(visibleWorkforceNav(ROLE_PERMISSIONS.admin, () => true)))
      .toEqual(['Employees', 'Attendance', 'Payroll', 'Leave', 'Performance', 'Biometrics']);
  });

  it('hides Biometrics when the biometrics module is off', () => {
    const items = visibleWorkforceNav(ROLE_PERMISSIONS.admin, f => f !== 'biometrics');
    expect(labels(items)).not.toContain('Biometrics');
    expect(labels(items)).toContain('Performance');
  });

  it('hides tabs the role has no permission for', () => {
    const perms = { ...ROLE_PERMISSIONS.admin, canManagePayroll: false, canManageStaff: false };
    expect(labels(visibleWorkforceNav(perms, () => true))).toEqual(['Attendance', 'Leave']);
  });
});
