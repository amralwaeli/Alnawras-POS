import { NavLink, Outlet, Navigate, useLocation } from 'react-router';
import { useState } from 'react';
import {
  ShoppingCart, Package, BarChart3, Users, LogOut, MonitorX, Clock,
  DollarSign, ChefHat, LayoutDashboard, QrCode, Tag, UtensilsCrossed,
  Settings, Fingerprint, ReceiptText, FileText, Printer, Star, Percent,
  ChevronsLeft, ChevronsRight, Menu, X, Building2, CalendarOff,
  ChevronDown, ChevronRight as ChevronRightIcon, Package as PackageIcon, Layers, HandCoins,
} from 'lucide-react';
import { usePOS } from '../context/POSContext';
import { useBranch } from '../context/BranchContext';
import { useDeviceAuth } from '../context/DeviceAuthContext';
import { isNativeApp } from '../../lib/platform';
import { ROLE_PERMISSIONS, permissionsFor, switchableRoles, BranchFeatureKey } from '../models/types';
import { RoleSwitcher } from './RoleSwitcher';

export function Layout() {
  const { currentUser, logout } = usePOS();
  const { hasFeature, businessName, settings } = useBranch();
  const { deviceUnlocked, signOutDevice } = useDeviceAuth();
  const location = useLocation();
  const [collapsed, setCollapsed]     = useState(() => window.innerWidth < 1024);
  const [mobileOpen, setMobileOpen]   = useState(false);
  const [workforceOpen, setWorkforceOpen] = useState(
    () => location.pathname.startsWith('/workforce')
  );
  // A logo URL that fails to load falls back to the generic icon.
  const [brokenLogo, setBrokenLogo] = useState('');
  const logoUrl = settings.logoUrl && settings.logoUrl !== brokenLogo ? settings.logoUrl : '';

  if (!currentUser) return <Navigate to="/" replace />;

  // Roles that run full-screen with no sidebar. Super Waiter is included: it
  // reaches Invoices/Quotations through the in-screen "Options" menu instead.
  const isPOSOnlyRole = ['kitchen', 'juice', 'shawarma', 'cashier', 'waiter', 'swaiter', 'cancellation'].includes(currentUser.role);
  // Full-screen roles move between their screens with these links (waiters: back to the menu from Tables).
  const posLinks: [string, string][] =
    // Waiters move between Menu and Tables with the buttons on those screens.
    currentUser.role === 'cashier' ? [['/tables', 'Tables'], ['/shifts', 'Shift'], ['/paid-bills', 'Paid Bills'], ['/debts', 'Customer Debts'], ['/printers', 'Printers']] : [];
  if (isPOSOnlyRole) {
    // These roles only exist in the installed app, where logout just drops the
    // staff PIN (the device stays bound) — so the next person can PIN in.
    return (
      <div className="h-dvh w-full overflow-hidden flex flex-col bg-gray-900 pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]">
        {/* Phones: name + Switch user on row 1, the cashier links scroll on row 2. */}
        <div className="shrink-0 flex flex-wrap sm:flex-nowrap items-center justify-between gap-x-3 gap-y-1 px-3 sm:px-4 py-1.5 bg-gray-900 text-white">
          <p className="text-sm truncate min-w-0 flex-1 sm:flex-initial">
            <span className="font-semibold" dir="auto">{currentUser.name}</span>
            <span className="text-gray-400 capitalize"> · {currentUser.role}</span>
          </p>
          {posLinks.length > 0 && (
            <nav className="order-last sm:order-none w-full sm:w-auto min-w-0 flex items-center gap-1 overflow-x-auto no-scrollbar">
              {posLinks.map(([to, label]) => (
                <NavLink key={to} to={to}
                  className={({ isActive }) => `min-h-11 px-3 flex items-center rounded-lg text-sm font-semibold whitespace-nowrap ${isActive ? 'bg-white text-gray-900' : 'hover:bg-white/10'}`}>
                  {label}
                </NavLink>
              ))}
            </nav>
          )}
          <div className="shrink-0 flex items-center gap-2">
            <RoleSwitcher className="bg-white/10 hover:bg-white/20 text-white" />
            <button
              onClick={logout}
              className="shrink-0 min-h-11 px-4 rounded-lg bg-white/10 hover:bg-white/20 text-sm font-semibold whitespace-nowrap"
            >
              Switch user
            </button>
          </div>
        </div>
        <div className="flex-1 min-h-0 overflow-y-auto bg-background"><Outlet /></div>
      </div>
    );
  }

  const permissions = permissionsFor(currentUser);

  type NavItem = {
    path: string; label: string; icon: any;
    permission: keyof typeof ROLE_PERMISSIONS['admin'];
    adminOnly?: boolean;
    /** With adminOnly: a manager sees it too. */
    managerToo?: boolean;
    /** Hidden when the branch's super-admin has this feature module disabled. */
    feature?: BranchFeatureKey;
  };

  const allNavItems: NavItem[] = [
    // Admin gets the full analytics dashboard; ordering roles get the menu/ordering UI
    ...(currentUser.role === 'admin' || currentUser.role === 'manager'
      ? [{ path: '/admin-dashboard', label: 'Dashboard',    icon: LayoutDashboard, permission: 'canViewReports' as const }]
      : [{ path: '/dashboard',       label: 'Dashboard',    icon: LayoutDashboard, permission: 'canViewOrderingDashboard' as const }]
    ),
    ...(currentUser.role === 'manager'
      ? [{ path: '/dashboard', label: 'Take Order', icon: ShoppingCart, permission: 'canViewOrderingDashboard' as const }]
      : []),
    { path: '/tables',             label: 'Tables',         icon: ShoppingCart,  permission: 'canViewTables' as const },
    { path: '/pickup-orders',      label: 'Pickup',         icon: PackageIcon,   permission: 'canViewTables' as const, feature: 'pickup' },
    { path: '/kitchen',            label: 'Kitchen',        icon: ChefHat,       permission: 'canManageInventory' as const },
    { path: '/inventory',          label: 'Inventory',      icon: Package,       permission: 'canManageInventory' as const },
    { path: '/reports',            label: 'Reports',        icon: BarChart3,     permission: 'canViewReports' as const, feature: 'reports' },
    { path: '/accounting',         label: 'Accounting',     icon: DollarSign,    permission: 'canManageAccounting' as const, feature: 'accounting' },
    { path: '/table-management',   label: 'Manage Tables',  icon: Settings,      permission: 'canManageInventory' as const, adminOnly: true, managerToo: true },
    { path: '/product-management', label: 'Products',       icon: Package,       permission: 'canManageInventory' as const, adminOnly: true, managerToo: true },
    { path: '/manage-menu',        label: 'Manage Menu',    icon: Tag,           permission: 'canManageInventory' as const, adminOnly: true, managerToo: true },
    { path: '/modifier-groups',    label: 'Modifier Groups', icon: Layers,       permission: 'canManageInventory' as const, adminOnly: true, managerToo: true },
    { path: '/bill-format',        label: 'Bill Format',    icon: ReceiptText,   permission: 'canManageAccounting' as const, adminOnly: true, feature: 'accounting' },
    { path: '/shifts',             label: 'Shifts',         icon: Clock,         permission: 'canManageAccounting' as const, feature: 'accounting' },
    { path: '/printers',           label: 'Printers',       icon: Printer,       permission: 'canProcessPayments' as const },
    { path: '/loyalty',            label: 'Loyalty',        icon: Star,          permission: 'canViewReports' as const, adminOnly: true, feature: 'loyalty' },
    { path: '/debts',              label: 'Customer Debts', icon: HandCoins,     permission: 'canProcessPayments' as const },
    { path: '/business-settings',  label: 'Business Settings', icon: Percent,      permission: 'canManageInventory' as const, adminOnly: true, managerToo: true },
    { path: '/quotations',         label: 'Quotations',     icon: FileText,      permission: 'canManageInvoicesQuotations' as const, feature: 'invoices' },
    { path: '/invoices',           label: 'Invoices',       icon: FileText,      permission: 'canManageInvoicesQuotations' as const, feature: 'invoices' },
    { path: '/table-qr',           label: 'QR Codes',       icon: QrCode,        permission: 'canViewReports' as const, adminOnly: true, feature: 'groupOrdering' },
  ];

  const navItems = allNavItems.filter(item => {
    if (item.adminOnly && currentUser.role !== 'admin' && !(item.managerToo && currentUser.role === 'manager')) return false;
    if (item.feature && !hasFeature(item.feature)) return false;
    return !!permissions[item.permission];
  });

  // Workforce sub-nav items. The whole group hides when the branch's
  // 'workforce' module is off; Biometrics additionally hides when the
  // 'biometrics' module is off.
  const workforceSubItems = [
    { path: '/workforce/employees',  label: 'Employees',  icon: Users,       permission: 'canManageStaff' as const, feature: undefined as BranchFeatureKey | undefined },
    { path: '/workforce/attendance', label: 'Attendance', icon: Clock,       permission: 'canViewAttendance' as const, feature: undefined },
    { path: '/workforce/payroll',    label: 'Payroll',    icon: DollarSign,  permission: 'canManagePayroll' as const, feature: undefined },
    { path: '/workforce/leave',      label: 'Leave',      icon: CalendarOff, permission: 'canManageLeave' as const, feature: undefined },
    { path: '/workforce/biometrics', label: 'Biometrics', icon: Fingerprint, permission: 'canManageStaff' as const, feature: 'biometrics' as BranchFeatureKey },
  ].filter(item => !!permissions[item.permission] && (!item.feature || hasFeature(item.feature)));

  const showWorkforce = hasFeature('workforce') && workforceSubItems.length > 0;

  const initials = currentUser.name.split(' ').map(n => n[0]).join('').toUpperCase();
  const roleColors: Record<string, string> = {
    admin:      'from-violet-500 to-purple-600',
    cashier:    'from-blue-500 to-cyan-600',
    waiter:     'from-emerald-500 to-green-600',
    swaiter:    'from-emerald-600 to-teal-600',
    kitchen:    'from-orange-500 to-amber-600',
    hr:         'from-pink-500 to-rose-600',
    juice:      'from-yellow-500 to-amber-500',
    shawarma:   'from-amber-500 to-orange-600',
    staff:      'from-teal-500 to-cyan-600',
    accounting: 'from-indigo-500 to-blue-600',
  };
  const avatarGradient = roleColors[currentUser.role] ?? 'from-gray-500 to-gray-600';

  const closeMobile = () => setMobileOpen(false);

  const handleDeviceSignOut = async () => {
    if (!confirm('Sign this device out of the branch account? Staff will need the branch email and password to use it again.')) return;
    await signOutDevice();
    logout();
  };

  // On the website the branch login IS the admin session, so logging out must
  // also sign the device out — otherwise it would immediately re-log in as admin.
  // In the installed app, logout just drops the staff PIN; the device stays bound.
  const handleLogout = async () => {
    // On the website the branch/super-admin login IS the session, so Logout must
    // clear it; in the installed app, Logout just drops the staff PIN.
    if (!isNativeApp()) await signOutDevice();
    logout();
  };

  return (
    <div className="h-dvh w-full flex bg-gray-50 overflow-hidden pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]">

      {/* ── MOBILE BACKDROP ── */}
      {mobileOpen && (
        <div
          className="lg:hidden fixed inset-0 bg-black/60 backdrop-blur-sm z-30 transition-opacity"
          onClick={closeMobile}
        />
      )}

      {/* ── SIDEBAR ──
          Mobile: fixed overlay, slides in from left
          Desktop: static, collapsible  */}
      <aside className={`
        flex flex-col bg-gray-900 text-white shrink-0
        fixed lg:static inset-y-0 left-0
        z-40 lg:z-auto
        pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] lg:pt-0 lg:pb-0
        ${collapsed ? 'lg:w-16' : 'lg:w-60'} w-64 max-w-[85vw]
        transition-all duration-200
        ${mobileOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0'}
      `}>
        {/* Brand */}
        <div className="flex items-center gap-3 px-3 py-4 border-b border-white/10">
          {logoUrl ? (
            <img src={logoUrl} alt="" onError={() => setBrokenLogo(logoUrl)}
              className="size-9 rounded-xl bg-white object-contain shrink-0" />
          ) : (
            <div className="size-9 rounded-xl bg-amber-500 flex items-center justify-center shrink-0">
              <UtensilsCrossed className="size-5 text-white" />
            </div>
          )}
          <div className={`flex-1 min-w-0 ${collapsed ? 'lg:hidden' : ''}`}>
            <p className="font-bold text-sm leading-tight line-clamp-2 break-words" dir="auto" title={businessName}>{businessName}</p>
            <p className="text-[11px] text-gray-400 uppercase tracking-wider">Point of Sale</p>
          </div>
          {/* Desktop: collapse toggle */}
          <button
            onClick={() => setCollapsed(!collapsed)}
            title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            aria-expanded={!collapsed}
            className="hidden lg:flex p-2 rounded-md text-gray-300 hover:text-white hover:bg-white/10 transition-colors"
          >
            {collapsed ? <ChevronsRight className="size-4" /> : <ChevronsLeft className="size-4" />}
          </button>
          {/* Mobile: close button */}
          <button
            onClick={closeMobile}
            aria-label="Close menu"
            className="lg:hidden p-3 rounded-md text-gray-300 hover:text-white hover:bg-white/10 transition-colors"
          >
            <X className="size-4" />
          </button>
        </div>

        {/* Nav */}
        <nav className={`flex-1 px-1 py-4 space-y-0.5 overflow-y-auto ${collapsed ? 'lg:text-center' : ''}`}>
          {navItems.map(item => (
            <NavLink
              key={item.path}
              to={item.path}
              title={item.label}
              onClick={closeMobile}
              className={({ isActive }) =>
                `flex items-center gap-3 ${collapsed ? 'lg:justify-center' : 'px-3'} py-2.5 rounded-lg text-sm transition-all ${
                  isActive
                    ? 'bg-amber-500 text-gray-900 font-semibold'
                    : 'text-gray-400 hover:bg-white/8 hover:text-white'
                }`
              }
            >
              <item.icon className="size-4 shrink-0" />
              <span className={collapsed ? 'lg:hidden' : ''}>{item.label}</span>
            </NavLink>
          ))}

          {/* ── Workforce collapsible group ── */}
          {showWorkforce && (
            <div>
              <button
                onClick={() => {
                  setWorkforceOpen(o => !o);
                  if (collapsed) setCollapsed(false);
                }}
                title="Workforce"
                aria-expanded={workforceOpen}
                className={`w-full flex items-center gap-3 ${collapsed ? 'lg:justify-center' : 'px-3'} py-2.5 rounded-lg text-sm transition-all ${
                  location.pathname.startsWith('/workforce')
                    ? 'text-amber-400 bg-white/5'
                    : 'text-gray-400 hover:bg-white/8 hover:text-white'
                }`}
              >
                <Building2 className="size-4 shrink-0" />
                <span className={`flex-1 text-left ${collapsed ? 'lg:hidden' : ''}`}>Workforce</span>
                {!collapsed && (
                  workforceOpen
                    ? <ChevronDown className="size-3.5 shrink-0" />
                    : <ChevronRightIcon className="size-3.5 shrink-0" />
                )}
              </button>

              {workforceOpen && !collapsed && (
                <div className="ml-3 mt-0.5 border-l border-white/10 pl-3 space-y-0.5">
                  {workforceSubItems.map(item => (
                    <NavLink
                      key={item.path}
                      to={item.path}
                      title={item.label}
                      onClick={closeMobile}
                      className={({ isActive }) =>
                        `flex items-center gap-3 px-2 py-2 rounded-lg text-sm transition-all ${
                          isActive
                            ? 'bg-amber-500 text-gray-900 font-semibold'
                            : 'text-gray-400 hover:bg-white/8 hover:text-white'
                        }`
                      }
                    >
                      <item.icon className="size-3.5 shrink-0" />
                      <span>{item.label}</span>
                    </NavLink>
                  ))}
                </div>
              )}

              {/* Collapsed: show sub-icons directly */}
              {workforceOpen && collapsed && (
                <div className="mt-0.5 space-y-0.5">
                  {workforceSubItems.map(item => (
                    <NavLink
                      key={item.path}
                      to={item.path}
                      title={item.label}
                      onClick={closeMobile}
                      className={({ isActive }) =>
                        `flex items-center justify-center py-2 rounded-lg text-sm transition-all ${
                          isActive
                            ? 'bg-amber-500 text-gray-900'
                            : 'text-gray-400 hover:bg-white/8 hover:text-white'
                        }`
                      }
                    >
                      <item.icon className="size-4" />
                    </NavLink>
                  ))}
                </div>
              )}
            </div>
          )}
        </nav>

        {/* User section */}
        <div className="px-3 py-4 border-t border-white/10">
          <div className={`flex items-center gap-3 px-2 py-2 rounded-lg hover:bg-white/5 transition-colors ${collapsed ? 'lg:flex-col lg:px-0' : ''}`}>
            <div className={`size-8 rounded-full bg-gradient-to-br ${avatarGradient} flex items-center justify-center text-white text-xs font-bold shrink-0`}>
              {initials}
            </div>
            <div className={`flex-1 min-w-0 ${collapsed ? 'lg:hidden' : ''}`}>
              <p className="text-sm font-medium text-white truncate">{currentUser.name}</p>
              {switchableRoles(currentUser).length > 1
                ? <RoleSwitcher className="mt-0.5 min-h-9 w-full bg-white/10 text-white text-xs" />
                : <p className="text-xs text-gray-400 capitalize">{currentUser.role}</p>}
            </div>
            <button
              onClick={handleLogout}
              title="Logout"
              aria-label="Logout"
              className="p-1.5 rounded-md text-gray-500 hover:text-white hover:bg-white/10 transition-colors shrink-0"
            >
              <LogOut className="size-4" />
            </button>
          </div>

          {/* App only, admin only: unbind this device from its branch account.
              (On the website, Logout above already signs the device out.) Shown
              only when the device-login gate is active. */}
          {isNativeApp() && currentUser.role === 'admin' && deviceUnlocked && (
            <button
              onClick={handleDeviceSignOut}
              title="Sign this device out of the branch account"
              className={`mt-2 w-full flex items-center gap-2 ${collapsed ? 'lg:justify-center lg:px-0' : 'px-2'} py-2 rounded-lg text-xs font-medium text-gray-400 hover:text-white hover:bg-white/10 transition-colors`}
            >
              <MonitorX className="size-4 shrink-0" />
              <span className={collapsed ? 'lg:hidden' : ''}>Sign out device</span>
            </button>
          )}
          <p className={`mt-3 px-2 text-[11px] text-gray-400 ${collapsed ? 'lg:hidden' : ''}`}>Powered by SmartPos</p>
        </div>
      </aside>

      {/* ── MAIN AREA ── */}
      <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
        {/* Mobile top bar */}
        <div className="lg:hidden shrink-0 z-20 bg-white border-b border-gray-200 px-3 sm:px-4 py-2 flex items-center gap-3">
          <button
            onClick={() => setMobileOpen(true)}
            aria-label="Open menu"
            aria-expanded={mobileOpen}
            className="size-11 flex items-center justify-center rounded-lg text-gray-600 hover:bg-gray-100 active:bg-gray-200 transition-colors shrink-0"
          >
            <Menu className="size-5" />
          </button>
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <div className="size-6 rounded-lg bg-amber-500 flex items-center justify-center shrink-0">
              <UtensilsCrossed className="size-3.5 text-white" />
            </div>
            <span className="font-bold text-sm text-gray-900 truncate" dir="auto">{businessName}</span>
          </div>
          <div className={`size-7 shrink-0 rounded-full bg-gradient-to-br ${avatarGradient} flex items-center justify-center text-white text-xs font-bold`}>
            {initials}
          </div>
        </div>

        {/* Page content */}
        <main className="flex-1 min-h-0 min-w-0 overflow-y-auto">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
