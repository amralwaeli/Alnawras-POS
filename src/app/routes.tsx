import { lazy, Suspense } from 'react';
import { createHashRouter, Navigate, useRouteError } from 'react-router';
import { Layout } from './components/Layout';
import { usePOS } from './context/POSContext';
import { useBranch } from './context/BranchContext';
import { ROLE_PERMISSIONS, permissionsFor, canOpenTableOrdering, BranchFeatureKey, type User } from './models/types';

function ProtectedRoute({ children, permission, adminOnly, managerToo, feature, allow }: {
  children: React.ReactNode;
  permission?: keyof typeof ROLE_PERMISSIONS['admin'] | (keyof typeof ROLE_PERMISSIONS['admin'])[];   // array: any of them
  adminOnly?: boolean;
  /** With adminOnly: a manager passes too (owner decision: managers run menu/tables/settings). */
  managerToo?: boolean;
  /** Redirect home if the branch's super-admin has this module disabled —
   *  blocks direct-URL access to a hidden feature, not just the nav link. */
  feature?: BranchFeatureKey;
  /** Extra check on the signed-in user (e.g. Cashier Adding, which is not a permission flag). */
  allow?: (u: User) => boolean;
}) {
  const { currentUser } = usePOS();
  const { hasFeature } = useBranch();
  if (!currentUser) return <Navigate to="/" replace />;
  if (adminOnly && currentUser.role !== 'admin' && !(managerToo && currentUser.role === 'manager')) return <Navigate to="/" replace />;
  if (permission && ![permission].flat().some(p => permissionsFor(currentUser)?.[p])) return <Navigate to="/" replace />;
  if (feature && !hasFeature(feature)) return <Navigate to="/" replace />;
  if (allow && !allow(currentUser)) return <Navigate to="/" replace />;
  return <>{children}</>;
}

// ── Lazy-load each module ─────────────────────────────────────────────────────
const AdminDashboardView     = lazy(() => import('./modules/dashboard').then(m => ({ default: m.AdminDashboardView })));

const TablesView             = lazy(() => import('./modules/tables').then(m => ({ default: m.TablesView })));
const TableManagementView    = lazy(() => import('./modules/tables').then(m => ({ default: m.TableManagementView })));
const QROrderingView         = lazy(() => import('./modules/tables').then(m => ({ default: m.QROrderingView })));
const GroupOrderingView      = lazy(() => import('./modules/tables/GroupOrderingView').then(m => ({ default: m.GroupOrderingView })));
const TableQRView            = lazy(() => import('./modules/tables').then(m => ({ default: m.TableQRView })));

const KitchenView            = lazy(() => import('./modules/kitchen').then(m => ({ default: m.KitchenView })));

const InventoryView          = lazy(() => import('./modules/inventory').then(m => ({ default: m.InventoryView })));

const ProductManagementView  = lazy(() => import('./modules/staff').then(m => ({ default: m.ProductManagementView })));
const CategoryManagementView = lazy(() => import('./modules/staff').then(m => ({ default: m.CategoryManagementView })));
const ModifierManagementView = lazy(() => import('./modules/staff').then(m => ({ default: m.ModifierManagementView })));
const PrinterManagementView  = lazy(() => import('./modules/staff').then(m => ({ default: m.PrinterManagementView })));

// ── Workforce module ──────────────────────────────────────────────────────────
const WorkforceLayout        = lazy(() => import('./modules/workforce').then(m => ({ default: m.WorkforceLayout })));
const EmployeesView          = lazy(() => import('./modules/workforce').then(m => ({ default: m.EmployeesView })));
const EmployeeProfileView    = lazy(() => import('./modules/workforce').then(m => ({ default: m.EmployeeProfileView })));
const WorkforceAttendanceView = lazy(() => import('./modules/workforce').then(m => ({ default: m.WorkforceAttendanceView })));
const PayrollView            = lazy(() => import('./modules/workforce').then(m => ({ default: m.PayrollView })));
const LeaveManagementView    = lazy(() => import('./modules/workforce').then(m => ({ default: m.LeaveManagementView })));
const BiometricsView         = lazy(() => import('./modules/workforce').then(m => ({ default: m.BiometricsView })));
const PerformanceView        = lazy(() => import('./modules/workforce').then(m => ({ default: m.PerformanceView })));

// ── Fingerprint kiosk (standalone, no layout) ────────────────────────────────
const FingerprintCheckInView = lazy(() => import('./modules/hr').then(m => ({ default: m.FingerprintCheckInView })));

const ReportsView            = lazy(() => import('./modules/reports').then(m => ({ default: m.ReportsView })));
const PaidBillsView          = lazy(() => import('./modules/reports/PaidBillsView').then(m => ({ default: m.PaidBillsView })));

const AccountingView         = lazy(() => import('./modules/accounting').then(m => ({ default: m.AccountingView })));
const BillFormatView         = lazy(() => import('./modules/accounting').then(m => ({ default: m.BillFormatView })));
const ShiftManagementView    = lazy(() => import('./modules/accounting/ShiftManagementView').then(m => ({ default: m.ShiftManagementView })));
const QuotationsView         = lazy(() => import('./modules/quotations').then(m => ({ default: m.QuotationsView })));
const InvoicesView           = lazy(() => import('./modules/invoices').then(m => ({ default: m.InvoicesView })));

const PickupOrderingView     = lazy(() => import('./modules/pickup/PickupOrderingView').then(m => ({ default: m.PickupOrderingView })));
const PickupBoardView         = lazy(() => import('./modules/pickup/PickupBoardView').then(m => ({ default: m.PickupBoardView })));
const SetPasswordView        = lazy(() => import('./modules/auth').then(m => ({ default: m.SetPasswordView })));
const CustomerMenuView       = lazy(() => import('./modules/menu').then(m => ({ default: m.CustomerMenuView })));
const LoyaltyManagementView  = lazy(() => import('./modules/loyalty').then(m => ({ default: m.LoyaltyManagementView })));
const DebtAccountsView       = lazy(() => import('./modules/debts').then(m => ({ default: m.DebtAccountsView })));
const BusinessSettingsView   = lazy(() => import('./modules/settings').then(m => ({ default: m.BusinessSettingsView })));
const CustomerMonitorView    = lazy(() => import('./modules/shared/CustomerMonitorView').then(m => ({ default: m.CustomerMonitorView })));

// ── Super-admin panel (signs in through the one shared email+password screen) ──
const SuperAdminPanelView    = lazy(() => import('./modules/superadmin').then(m => ({ default: m.SuperAdminPanelView })));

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

  switch (currentUser.role) {
    // ── POS / Floor roles ──────────────────────────────────────────────────
    case 'admin':      return <Navigate to="/admin-dashboard" replace />;
    case 'cashier':    return <Navigate to="/tables" replace />;
    case 'waiter':     return <Navigate to="/dashboard" replace />;   // ordering menu
    case 'swaiter':    return <Navigate to="/dashboard" replace />;   // super waiter — same landing as waiter
    case 'kitchen':    return <Navigate to="/kitchen" replace />;
    case 'cancellation': return <Navigate to="/tables" replace />;   // opens a table to cancel items
    case 'juice':      return <Navigate to="/kitchen" replace />;
    case 'shawarma':   return <Navigate to="/kitchen" replace />;

    // ── Management roles ───────────────────────────────────────────────────
    case 'manager':    return <Navigate to="/admin-dashboard" replace />;
    case 'supervisor': return <Navigate to="/reports" replace />;

    // ── Back-office roles — NEVER see the ordering menu ───────────────────
    case 'accounting': return <Navigate to="/accounting" replace />;
    case 'hr':         return <Navigate to="/workforce/employees" replace />;
    case 'staff':      return <Navigate to="/invoices" replace />;

    default:           return <Navigate to="/admin-dashboard" replace />;
  }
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
        <button onClick={() => window.location.reload()} className="px-4 py-2 rounded-xl bg-orange-500 text-white text-sm font-semibold">Reload</button>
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

      // ── Pickup orders board (cashier / admin / super-waiter) ──
      { path: 'pickup-orders',       element: <Lazy><ProtectedRoute permission="canViewTables" feature="pickup"><PickupBoardView /></ProtectedRoute></Lazy> },

      // ── Menu / Products ──
      { path: 'product-management',  element: <Lazy><ProtectedRoute adminOnly managerToo><ProductManagementView /></ProtectedRoute></Lazy> },
      { path: 'manage-menu',         element: <Lazy><ProtectedRoute adminOnly managerToo><CategoryManagementView /></ProtectedRoute></Lazy> },
      { path: 'modifier-groups',     element: <Lazy><ProtectedRoute adminOnly managerToo><ModifierManagementView /></ProtectedRoute></Lazy> },
      { path: 'category-management', element: <Navigate to="/manage-menu" replace /> },
      { path: 'printers',            element: <Lazy><ProtectedRoute permission="canProcessPayments"><PrinterManagementView /></ProtectedRoute></Lazy> },

      // ── Kitchen ──
      { path: 'kitchen',             element: <Lazy><ProtectedRoute permission="canManageInventory"><KitchenView /></ProtectedRoute></Lazy> },

      // ── Inventory ──
      { path: 'inventory',           element: <Lazy><ProtectedRoute permission="canManageInventory"><InventoryView /></ProtectedRoute></Lazy> },

      // ── Reports ──
      { path: 'reports',             element: <Lazy><ProtectedRoute permission="canViewReports" feature="reports"><ReportsView /></ProtectedRoute></Lazy> },
      { path: 'paid-bills',          element: <Lazy><ProtectedRoute permission="canProcessPayments"><PaidBillsView /></ProtectedRoute></Lazy> },

      // ── Accounting ──
      { path: 'accounting',          element: <Lazy><ProtectedRoute permission="canManageAccounting" feature="accounting"><AccountingView /></ProtectedRoute></Lazy> },
      { path: 'bill-format',         element: <Lazy><ProtectedRoute permission="canManageAccounting" feature="accounting"><BillFormatView /></ProtectedRoute></Lazy> },
      { path: 'shifts',              element: <Lazy><ProtectedRoute permission={['canManageAccounting', 'canProcessPayments']} feature="accounting"><ShiftManagementView /></ProtectedRoute></Lazy> },
      { path: 'quotations', element: <Lazy><ProtectedRoute permission="canManageInvoicesQuotations" feature="invoices"><QuotationsView /></ProtectedRoute></Lazy> },
      { path: 'invoices',   element: <Lazy><ProtectedRoute permission="canManageInvoicesQuotations" feature="invoices"><InvoicesView /></ProtectedRoute></Lazy> },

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
          { path: 'biometrics', element: <Lazy><ProtectedRoute permission="canManageStaff" feature="biometrics"><BiometricsView /></ProtectedRoute></Lazy> },
          { path: 'performance', element: <Lazy><ProtectedRoute permission="canManageStaff"><PerformanceView /></ProtectedRoute></Lazy> },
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

      // ── QR ──
      { path: 'table-qr',            element: <Lazy><ProtectedRoute adminOnly feature="groupOrdering"><TableQRView /></ProtectedRoute></Lazy> },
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
