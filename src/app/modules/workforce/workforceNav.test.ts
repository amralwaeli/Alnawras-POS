import { describe, it, expect } from 'vitest';
import { visibleWorkforceNav, visibleEmployeeViews, employeeViewFromParam } from './workforceNav';
import { ROLE_PERMISSIONS } from '../../models/types';

const labels = (items: { label: string }[]) => items.map(i => i.label);

describe('Workforce tabs', () => {
  it('admin with every module on sees five tabs', () => {
    expect(labels(visibleWorkforceNav(ROLE_PERMISSIONS.admin, () => true)))
      .toEqual(['Employees', 'Attendance', 'Payroll', 'Leave', 'Settings']);
  });

  it('hides tabs the role has no permission for', () => {
    const perms = { ...ROLE_PERMISSIONS.admin, canManagePayroll: false, canManageStaff: false };
    expect(labels(visibleWorkforceNav(perms, () => true))).toEqual(['Attendance', 'Leave']);
  });
});

describe('Employees views (Performance and Fingerprints moved here)', () => {
  it('shows Fingerprints only with the biometrics module on', () => {
    expect(labels(visibleEmployeeViews(() => true))).toEqual(['Team', 'Performance', 'Fingerprints']);
    expect(labels(visibleEmployeeViews(f => f !== 'biometrics'))).toEqual(['Team', 'Performance']);
  });

  it('falls back to the team list for unknown or switched-off views', () => {
    expect(employeeViewFromParam('performance', () => true)).toBe('performance');
    expect(employeeViewFromParam('fingerprints', () => true)).toBe('fingerprints');
    expect(employeeViewFromParam('fingerprints', f => f !== 'biometrics')).toBe('team');
    expect(employeeViewFromParam(null, () => true)).toBe('team');
    expect(employeeViewFromParam('nope', () => true)).toBe('team');
  });
});
