import { Users, Clock, DollarSign, CalendarOff, Fingerprint, TrendingUp } from 'lucide-react';
import type { RolePermissions, BranchFeatureKey } from '../../models/types';

/** The one Workforce page list: the sidebar group and the tab bar both build from it. */
export const WORKFORCE_NAV: { path: string; label: string; icon: typeof Users; permission: keyof RolePermissions; feature?: BranchFeatureKey }[] = [
  { path: '/workforce/employees',   label: 'Employees',   icon: Users,       permission: 'canManageStaff' },
  { path: '/workforce/attendance',  label: 'Attendance',  icon: Clock,       permission: 'canViewAttendance' },
  { path: '/workforce/payroll',     label: 'Payroll',     icon: DollarSign,  permission: 'canManagePayroll' },
  { path: '/workforce/leave',       label: 'Leave',       icon: CalendarOff, permission: 'canManageLeave' },
  { path: '/workforce/performance', label: 'Performance', icon: TrendingUp,  permission: 'canManageStaff' },
  { path: '/workforce/biometrics',  label: 'Biometrics',  icon: Fingerprint, permission: 'canManageStaff', feature: 'biometrics' },
];

/** Pages this user may open with the branch's modules as they are (same checks as the routes). */
export function visibleWorkforceNav(perms: RolePermissions, hasFeature: (f: BranchFeatureKey) => boolean) {
  return WORKFORCE_NAV.filter(item => !!perms[item.permission] && (!item.feature || hasFeature(item.feature)));
}
