import { Users, Clock, DollarSign, CalendarOff, Settings } from 'lucide-react';
import type { RolePermissions, BranchFeatureKey } from '../../models/types';

/** The one Workforce page list: the sidebar group and the tab bar both build from it. */
export const WORKFORCE_NAV: { path: string; label: string; icon: typeof Users; permission: keyof RolePermissions; feature?: BranchFeatureKey }[] = [
  { path: '/workforce/employees',   label: 'Employees',   icon: Users,       permission: 'canManageStaff' },
  { path: '/workforce/attendance',  label: 'Attendance',  icon: Clock,       permission: 'canViewAttendance' },
  { path: '/workforce/payroll',     label: 'Payroll',     icon: DollarSign,  permission: 'canManagePayroll' },
  { path: '/workforce/leave',       label: 'Leave',       icon: CalendarOff, permission: 'canManageLeave' },
  { path: '/workforce/settings',    label: 'Settings',    icon: Settings,    permission: 'canManagePayroll' },
];

/** Pages this user may open with the branch's modules as they are (same checks as the routes). */
export function visibleWorkforceNav(perms: RolePermissions, hasFeature: (f: BranchFeatureKey) => boolean) {
  return WORKFORCE_NAV.filter(item => !!perms[item.permission] && (!item.feature || hasFeature(item.feature)));
}

/** Views inside Employees (?view=): Performance and Fingerprints used to be their own tabs, same permission. */
export const EMPLOYEE_VIEWS: { id: 'team' | 'performance' | 'fingerprints'; label: string; feature?: BranchFeatureKey }[] = [
  { id: 'team',         label: 'Team' },
  { id: 'performance',  label: 'Performance' },
  { id: 'fingerprints', label: 'Fingerprints', feature: 'biometrics' },
];
export type EmployeeView = typeof EMPLOYEE_VIEWS[number]['id'];

export function visibleEmployeeViews(hasFeature: (f: BranchFeatureKey) => boolean) {
  return EMPLOYEE_VIEWS.filter(v => !v.feature || hasFeature(v.feature));
}
/** Unknown views, and Fingerprints with the biometrics module off, open the team list. */
export function employeeViewFromParam(p: string | null, hasFeature: (f: BranchFeatureKey) => boolean): EmployeeView {
  return visibleEmployeeViews(hasFeature).find(v => v.id === p)?.id ?? 'team';
}
export const employeesPath = (view: EmployeeView) => `/workforce/employees?view=${view}`;
