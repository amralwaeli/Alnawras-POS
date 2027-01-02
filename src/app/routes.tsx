import { lazy, Suspense } from 'react';
import { createHashRouter, Navigate, Link, useRouteError, useLocation } from 'react-router';
import { homePath } from './homePath';
import { docsPath } from './modules/documents/docKind';
import { menuPath } from './modules/staff/menuTab';
import { employeesPath } from './modules/workforce/workforceNav';
import { Layout } from './components/Layout';
import { usePOS } from './context/POSContext';
import { useBranch } from './context/BranchContext';
import { ROLE_PERMISSIONS, permissionsFor, canOpenTableOrdering, canSetStock, BranchFeatureKey, type User } from './models/types';

function ProtectedRoute({ children, permission, adminOnly, managerToo, feature, allow }: {
  children: React.ReactNode;
  permission?: keyof typeof ROLE_PERMISSIONS['admin'] | (keyof typeof ROLE_PERMISSIONS['admin'])[];   // array: any of them
  adminOnly?: boolean;
  /** With adminOnly: a manager passes too (owner decision: managers run menu/tables/settings). */
  managerToo?: boolean;
  /** Show a "module isn't turned on" page if the branch's super-admin has this module
   *  disabled — blocks direct-URL access to a hidden feature, not just the nav link. */
  feature?: BranchFeatureKey;
  /** Extra check on the signed-in user (e.g. Cashier Adding, which is not a permission flag). */
  allow?: (u: User) => boolean;
}) {
  const { currentUser } = usePOS();
  const { hasFeature } = useBranch();
  if (!currentUser) return <Navigate to="/" replace />;
  if (adminOnly && currentUser.role !== 'admin' && !(managerToo && currentUser.role === 'manager')) return <Navigate to="/" replace />;
  if (permission && ![permission].flat().some(p => permissionsFor(currentUser)?.[p])) return <Navigate to="/" replace />;
  if (feature && !hasFeature(feature)) return <ModuleOff />;
  if (allow && !allow(currentUser)) return <Navigate to="/" replace />;
  return <>{children}</>;
}

// Shown instead of a silent redirect when a module is opened while it's off for the branch.
function ModuleOff() {
  const { currentUser } = usePOS();
  const { pathname } = useLocation();
  // This role's home IS the turned-off page: "Go to home" would just come back here.
  const atHome = pathname === homePath(currentUser?.role).split('?')[0];
  return (
    <div className="flex items-center justify-center h-full min-h-64 p-8 text-center">
      <div className="max-w-sm">
        <p className="text-lg font-bold text-gray-900 mb-2">This module isn't turned on for your branch</p>
        <p className="text-sm text-gray-500 mb-4">Ask your SmartPos administrator to turn it on.</p>
        {!atHome && <Link to="/" className="inline-flex min-h-11 items-center px-4 rounded-xl bg-orange-700 text-white text-sm font-semibold">Go to home</Link>}
      </div>
    </div>
  );
}

// ── Lazy-load each module ─────────────────────────────────────────────────────
const AdminDashboardView     = lazy(() => import('./modules/dashboard').then(m => ({ default: m.AdminDashboardView })));

const TablesView             = lazy(() => import('./modules/tables').then(m => ({ default: m.TablesView })));
const TableManagementView    = lazy(() => import('./modules/tables').then(m => ({ default: m.TableManagementView })));
const QROrderingView         = lazy(() => import('./modules/tables').then(m => ({ default: m.QROrderingView })));
const GroupOrderingView      = lazy(() => import('./modules/tables/GroupOrderingView').then(m => ({ default: m.GroupOrderingView })));

const KitchenView            = lazy(() => import('./modules/kitchen').then(m => ({ default: m.KitchenView })));

const StockView              = lazy(() => import('./modules/stock/StockView').then(m => ({ default: m.StockView })));

const MenuView               = lazy(() => import('./modules/staff').then(m => ({ default: m.MenuView })));
const PrinterManagementView  = lazy(() => import('./modules/staff').then(m => ({ default: m.PrinterManagementView })));

// ── Workforce module ──────────────────────────────────────────────────────────
const WorkforceLayout        = lazy(() => import('./modules/workforce').then(m => ({ default: m.WorkforceLayout })));
const EmployeesView          = lazy(() => import('./modules/workforce').then(m => ({ default: m.EmployeesView })));
const EmployeeProfileView    = lazy(() => import('./modules/workforce').then(m => ({ default: m.EmployeeProfileView })));
const WorkforceAttendanceView = lazy(() => import('./modules/workforce').then(m => ({ default: m.WorkforceAttendanceView })));
const PayrollView            = lazy(() => import('./modules/workforce').then(m => ({ default: m.PayrollView })));
const LeaveManagementView    = lazy(() => import('./modules/workforce').then(m => ({ default: m.LeaveManagementView })));
const WorkforceSettingsView  = lazy(() => import('./modules/workforce').then(m => ({ default: m.WorkforceSettingsView })));

// ── Fingerprint kiosk (standalone, no layout) ────────────────────────────────
const FingerprintCheckInView = lazy(() => import('./modules/hr').then(m => ({ default: m.FingerprintCheckInView })));

const ReportsView            = lazy(() => import('./modules/reports').then(m => ({ default: m.ReportsView })));
const PaidBillsView          = lazy(() => import('./modules/reports/PaidBillsView').then(m => ({ default: m.PaidBillsView })));

const AccountingView         = lazy(() => import('./modules/accounting').then(m => ({ default: m.AccountingView })));
const ShiftManagementView    = lazy(() => import('./modules/accounting/ShiftManagementView').then(m => ({ default: m.ShiftManagementView })));
const DocumentsView          = lazy(() => import('./modules/documents').then(m => ({ default: m.DocumentsView })));

const PickupOrderingView     = lazy(() => import('./modules/pickup/PickupOrderingView').then(m => ({ default: m.PickupOrderingView })));
const SetPasswordView        = lazy(() => import('./modules/auth').then(m => ({ default: m.SetPasswordView })));
const CustomerMenuView       = lazy(() => import('./modules/menu').then(m => ({ default: m.CustomerMenuView })));
const LoyaltyManagementView  = lazy(() => import('./modules/loyalty').then(m => ({ default: m.LoyaltyManagementView })));
const DebtAccountsView       = lazy(() => import('./modules/debts').then(m => ({ default: m.DebtAccountsView })));
const BusinessSettingsView   = lazy(() => import('./modules/settings').then(m => ({ default: m.BusinessSettingsView })));
const CustomerMonitorView    = lazy(() => import('./modules/shared/CustomerMonitorView').then(m => ({ default: m.CustomerMonitorView })));

// ── Super-admin panel (signs in through the one shared email+password screen) ──
const SuperAdminPanelView    = lazy(() => import('./modules/superadmin').then(m => ({ default: m.SuperAdminPanelView })));

// Paid bills are listed on the Shift page; without the accounting module (no Shift page) they keep their own page.
function PaidBillsRoute() {
  const { hasFeature } = useBranch();
  return hasFeature('accounting') ? <Navigate to="/shifts" replace /> : <PaidBillsView />;
}

// ── Loading fallback ──────────────────────────────────────────────────────────
function PageLoader() {
  return (
    <div className="flex items-center justify-center h-full min-h-64">
      <div className="flex flex-col items-center gap-3">
        <div className="w-8 h-8 border-2 border-orange-600 border-t-transparent rounded-full animate-spin" />
        <p className="text-sm text-gray-500 font-bold uppercase tracking-widest">Loading POS...</p>
      </div>
    </div>
  );
}

function Lazy({ children }: { children: React.ReactNode }) {
  return <Suspense fallback={<PageLoader />}>{children}</Suspense>;
}

// ── Role-aware landing page ───────────────────────────────────────────────────
function LandingPage() {
  const { currentUser } = usePOS();
  if (!currentUser) return <Navigate to="/" replace />;

  return <Navigate to={homePath(currentUser.role)} replace />;
}

// Route-level error boundary: a render crash or a stale lazy-chunk failure
// (e.g. right after a deploy) shows a recoverable screen instead of a blank app.
function RouteError() {
  const err = useRouteError();
  console.error('[Route error]', err);
  return (
    <div className="min-h-screen flex items-center justify-center p-8 text-center bg-gray-50">
      <div className="max-w-sm">
        <p className="text-lg font-bold text-gray-900 mb-2">Something went wrong</p>
        <p className="text-sm text-gray-500 mb-4">This screen failed to load. If the app was just updated, a refresh usually fixes it.</p>
        <button onClick={() => window.location.reload()} className="px-4 py-2 rounded-xl bg-orange-700 text-white text-sm font-semibold">Reload</button>
      </div>
    </div>
  );
}

export const router = createHashRouter([
  {
    path: '/',
    Component: Layout,
    errorElement: <RouteError />,
    children: [
      { index: true, element: <Lazy><LandingPage /></Lazy> },

      // ── Dashboard ──
      { path: 'dashboard',           element: <Lazy><ProtectedRoute permission="canViewOrderingDashboard"><CustomerMenuView /></ProtectedRoute></Lazy> },
      { path: 'admin-dashboard',     element: <Lazy><ProtectedRoute permission="canViewReports"><AdminDashboardView /></ProtectedRoute></Lazy> },

      // ── Tables ──
      { path: 'tables',              element: <Lazy><ProtectedRoute permission="canViewTables"><TablesView /></ProtectedRoute></Lazy> },
      { path: 'table-management',    element: <Lazy><ProtectedRoute adminOnly managerToo><TableManagementView /></ProtectedRoute></Lazy> },

      // ── Takeaway ordering (cashier-accessible, takeaway-only) ──
      { path: 'takeaway',            element: <Lazy><ProtectedRoute permission="canViewTables"><CustomerMenuView takeawayOnly /></ProtectedRoute></Lazy> },

      // ── Pickup orders: managed on Tables now (the payment QR upload is in Business Settings) ──
      { path: 'pickup-orders',       element: <Navigate to="/tables" replace /> },

      // ── Menu / Products ──
      // One Menu page; the old pages open their tab.
      { path: 'menu',                element: <Lazy><ProtectedRoute adminOnly managerToo><MenuView /></ProtectedRoute></Lazy> },
      { path: 'product-management',  element: <Navigate to={menuPath('products')} replace /> },
      { path: 'manage-menu',         element: <Navigate to={menuPath('categories')} replace /> },
      { path: 'modifier-groups',     element: <Navigate to={menuPath('modifiers')} replace /> },
      { path: 'category-management', element: <Navigate to={menuPath('categories')} replace /> },
      { path: 'printers',            element: <Lazy><ProtectedRoute permission="canProcessPayments"><PrinterManagementView /></ProtectedRoute></Lazy> },

      // ── Kitchen ──
      { path: 'kitchen',             element: <Lazy><ProtectedRoute permission="canManageInventory"><KitchenView /></ProtectedRoute></Lazy> },

      // ── Stock: counts of the items with Track stock on ──
      { path: 'stock',               element: <Lazy><ProtectedRoute allow={canSetStock}><StockView /></ProtectedRoute></Lazy> },

      // ── Inventory: availability and stock are shown on Products (switched on the Kitchen screen) ──
      { path: 'inventory',           element: <Navigate to={menuPath('products')} replace /> },

      // ── Reports ──
      { path: 'reports',             element: <Lazy><ProtectedRoute permission="canViewReports" feature="reports"><ReportsView /></ProtectedRoute></Lazy> },
      { path: 'paid-bills',          element: <Lazy><ProtectedRoute permission="canProcessPayments"><PaidBillsRoute /></ProtectedRoute></Lazy> },

      // ── Accounting ──
      { path: 'accounting',          element: <Lazy><ProtectedRoute permission="canManageAccounting" feature="accounting"><AccountingView /></ProtectedRoute></Lazy> },
      { path: 'bill-format',         element: <Navigate to="/business-settings" replace /> },   // old links: the receipt format is in Business Settings now
      { path: 'shifts',              element: <Lazy><ProtectedRoute permission={['canManageAccounting', 'canProcessPayments']} feature="accounting"><ShiftManagementView /></ProtectedRoute></Lazy> },
      { path: 'quotes-invoices', element: <Lazy><ProtectedRoute permission="canManageInvoicesQuotations" feature="invoices"><DocumentsView /></ProtectedRoute></Lazy> },
      { path: 'quotations', element: <Navigate to={docsPath('quotation')} replace /> },   // old links: one Quotes & Invoices page now
      { path: 'invoices',   element: <Navigate to={docsPath('invoice')} replace /> },

      // ── Workforce (unified module) ──
      {
        path: 'workforce',
        element: (
          <Lazy>
            <ProtectedRoute feature="workforce">
              <WorkforceLayout />
            </ProtectedRoute>
          </Lazy>
        ),
        children: [
          { index: true, element: <Navigate to="employees" replace /> },
          { path: 'employees',  element: <Lazy><ProtectedRoute permission="canManageStaff"><EmployeesView /></ProtectedRoute></Lazy> },
          { path: 'employees/:employeeId', element: <Lazy><ProtectedRoute permission="canManageStaff"><EmployeeProfileView /></ProtectedRoute></Lazy> },
          { path: 'attendance', element: <Lazy><ProtectedRoute permission="canViewAttendance"><WorkforceAttendanceView /></ProtectedRoute></Lazy> },
          { path: 'payroll',    element: <Lazy><ProtectedRoute permission="canManagePayroll"><PayrollView /></ProtectedRoute></Lazy> },
          { path: 'leave',      element: <Lazy><ProtectedRoute permission="canManageLeave"><LeaveManagementView /></ProtectedRoute></Lazy> },
          { path: 'settings',   element: <Lazy><ProtectedRoute permission="canManagePayroll"><WorkforceSettingsView /></ProtectedRoute></Lazy> },
          // Folded into Employees; the biometrics module switch still shows "module off" on the old link.
          { path: 'biometrics', element: <ProtectedRoute permission="canManageStaff" feature="biometrics"><Navigate to={employeesPath('fingerprints')} replace /></ProtectedRoute> },
          { path: 'performance', element: <ProtectedRoute permission="canManageStaff"><Navigate to={employeesPath('performance')} replace /></ProtectedRoute> },
        ],
      },

      // ── Legacy redirects (keep old bookmarks working) ──
      { path: 'staff',      element: <Navigate to="/workforce/employees" replace /> },
      { path: 'hr-panel',   element: <Navigate to="/workforce/employees" replace /> },
      { path: 'attendance', element: <Navigate to="/workforce/attendance" replace /> },

      // ── Loyalty ──
      { path: 'loyalty',             element: <Lazy><ProtectedRoute adminOnly feature="loyalty"><LoyaltyManagementView /></ProtectedRoute></Lazy> },

      // ── Customer debts (pay-later accounts) ──
      { path: 'debts',               element: <Lazy><ProtectedRoute permission="canProcessPayments"><DebtAccountsView /></ProtectedRoute></Lazy> },

      // ── Tax & Discounts (tenant admin) ──
      { path: 'business-settings',   element: <Lazy><ProtectedRoute adminOnly managerToo><BusinessSettingsView /></ProtectedRoute></Lazy> },

      // ── QR codes: a QR button per table and "Print all QR codes" on Manage Tables ──
      { path: 'table-qr',            element: <Navigate to="/table-management" replace /> },
    ],
  },
  { path: '/check-in',            element: <Navigate to="/" replace /> },
  { path: '/set-password',        element: <Lazy><SetPasswordView /></Lazy> },
  { path: '/fingerprint-checkin', element: <Lazy><FingerprintCheckInView /></Lazy> },

  // ── Secure QR ordering (legacy single-session) — token-based ──
  { path: '/order/qr/:token',     element: <Lazy><GroupOrderingView /></Lazy> },

  // ── Group ordering — stable table token, multi-device, no table ID in URL ──
  { path: '/order/t/:qrToken',    element: <Lazy><GroupOrderingView /></Lazy> },

  // ── Pickup ordering — public, token-gated customer page ──
  { path: '/pickup/:token',       element: <Lazy><PickupOrderingView /></Lazy> },

  // ── Legacy QR routes — kept for backward compatibility ──
  // Staff only (App.tsx signs in first): order takers, item cancellers and Cashier Adding.
  { path: '/table/:tableId',      element: <Lazy><ProtectedRoute allow={canOpenTableOrdering}><QROrderingView /></ProtectedRoute></Lazy> },

  { path: '/customer-monitor',    element: <Lazy><CustomerMonitorView /></Lazy> },

  // ── Super-admin panel — there is only ONE sign-in screen (the root "/"),
  //     which routes a super-admin session here automatically (see App.tsx).
  //     The old separate super-admin login screen is retired; redirect any
  //     stale bookmark/link straight to the shared login. ──
  { path: '/superadmin/login',    element: <Navigate to="/" replace /> },
  { path: '/superadmin',          element: <Lazy><SuperAdminPanelView /></Lazy> },
]);
