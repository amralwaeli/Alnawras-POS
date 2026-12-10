import {
  ShoppingCart, BarChart3, DollarSign, ChefHat, LayoutDashboard,
  FileText, Printer, Star, Settings, Package, HandCoins, LayoutGrid, TableProperties,
} from 'lucide-react';
import type { RolePermissions, BranchFeatureKey, UserRole } from '../models/types';

export type NavItem = {
  path: string; label: string; icon: typeof Package;
  permission: keyof RolePermissions;
  adminOnly?: boolean;
  /** With adminOnly: a manager sees it too. */
  managerToo?: boolean;
  /** Hidden when the branch's super-admin has this feature module disabled. */
  feature?: BranchFeatureKey;
};
export type NavGroupName = 'Sell' | 'Menu' | 'Money' | 'People' | 'Setup';
export type NavGroup = { label: NavGroupName; items: NavItem[]; /** The Workforce sub-menu goes in this group. */ workforce?: boolean };

/** The sidebar, in its five groups. Each item keeps the gating of the route it opens. */
export function adminNavGroups(role: UserRole | string): NavGroup[] {
  const backOffice = role === 'admin' || role === 'manager';
  return [
    { label: 'Sell', items: [
      // Admin gets the full analytics dashboard; ordering roles get the menu/ordering UI
      backOffice
        ? { path: '/admin-dashboard', label: 'Dashboard', icon: LayoutDashboard, permission: 'canViewReports' }
        : { path: '/dashboard',       label: 'Dashboard', icon: LayoutDashboard, permission: 'canViewOrderingDashboard' },
      ...(role === 'manager' ? [{ path: '/dashboard', label: 'Take Order', icon: ShoppingCart, permission: 'canViewOrderingDashboard' as const }] : []),
      { path: '/tables',        label: 'Tables',  icon: LayoutGrid,  permission: 'canViewTables' },
      { path: '/kitchen',       label: 'Kitchen', icon: ChefHat,     permission: 'canManageInventory' },
    ] },
    { label: 'Menu', items: [
      // Products | Categories & order | Modifiers, one page
      { path: '/menu', label: 'Menu', icon: Package, permission: 'canManageInventory', adminOnly: true, managerToo: true },
    ] },
    { label: 'Money', items: [
      { path: '/accounting',      label: 'Accounting',        icon: DollarSign, permission: 'canManageAccounting', feature: 'accounting' },
      { path: '/reports',         label: 'Reports',           icon: BarChart3,  permission: 'canViewReports', feature: 'reports' },
      { path: '/debts',           label: 'Customer Debts',    icon: HandCoins,  permission: 'canProcessPayments' },
      { path: '/quotes-invoices', label: 'Quotes & Invoices', icon: FileText,   permission: 'canManageInvoicesQuotations', feature: 'invoices' },
    ] },
    { label: 'People', workforce: true, items: [
      { path: '/loyalty', label: 'Loyalty', icon: Star, permission: 'canViewReports', adminOnly: true, feature: 'loyalty' },
    ] },
    { label: 'Setup', items: [
      { path: '/business-settings', label: 'Business Settings',  icon: Settings,        permission: 'canManageInventory', adminOnly: true, managerToo: true },
      { path: '/printers',          label: 'Printers & Devices', icon: Printer,         permission: 'canProcessPayments' },
      { path: '/table-management',  label: 'Manage Tables',      icon: TableProperties, permission: 'canManageInventory', adminOnly: true, managerToo: true },
    ] },
  ];
}

/** The groups this user sees: items filtered like their routes, empty groups dropped. */
export function visibleNavGroups(
  role: UserRole | string,
  perms: RolePermissions,
  hasFeature: (f: BranchFeatureKey) => boolean,
  showWorkforce: boolean,
): NavGroup[] {
  return adminNavGroups(role)
    .map(g => ({
      ...g,
      workforce: !!g.workforce && showWorkforce,
      items: g.items.filter(item => {
        if (item.adminOnly && role !== 'admin' && !(item.managerToo && role === 'manager')) return false;
        if (item.feature && !hasFeature(item.feature)) return false;
        return !!perms[item.permission];
      }),
    }))
    .filter(g => g.items.length > 0 || g.workforce);
}
