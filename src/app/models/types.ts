import { DEFAULT_RECEIPT_FORMAT, type ReceiptFormat } from '../../lib/billFormat';
import { DAYS_OFF_PER_MONTH } from '../../lib/daysOff';
import { PAY_DAY } from '../../lib/payPeriod';

// ==================== Shared result envelope ====================

// Discriminated union returned by all async controller methods.
// `error`/`data` are declared on both branches so callers can read `res.error` after `if (!res.success)`
// without strict null checks (which this project does not use) narrowing the union.
export type Result<T> = { success: true; data: T; error?: undefined } | { success: false; error: string; data?: undefined };

// ==================== User & Authentication ====================

export type UserRole = 'admin' | 'cashier' | 'waiter' | 'swaiter' | 'kitchen' | 'hr' | 'juice' | 'shawarma' | 'staff' | 'accounting' | 'manager' | 'supervisor' | 'cancellation' | 'stock'
  /** Extra-only permission (0075), not a job: adds items to a table's bill from the cashier screens. */
  | 'cashier_adding'
  /** Extra-only permission (0088), not a job: adds items to open takeaway bills from Tables. */
  | 'takeaway_addon';

export interface User {
  id: string;
  name: string;
  employmentNumber: string;
  role: UserRole;
  /** Other jobs this person also does (0044); permissions are combined. */
  extraRoles?: UserRole[];
  /** Every role this person works as, fixed at sign-in. `role` is the one whose screens are
   *  showing now (RoleSwitcher); permissions always come from all of them. */
  allRoles?: UserRole[];
  pin: string;
  email: string;
  status: 'active' | 'inactive';
  branchId: string;
  createdAt: Date;
}

export interface Staff extends User {
  hourlyRate?: number;
  position: string;
  hireDate: Date;
}

// ==================== Tables & Orders ====================

export interface Table {
  id: string;
  number: number;
  capacity: number;
  status: 'available' | 'occupied' | 'reserved';
  branchId: string;
  currentOrderId?: string;
  assignedCashierId?: string;
  needsWaiter?: boolean;
  /** Whether customers may currently order from this table's QR code. A waiter
   *  turns this on after seating a party; it's automatically turned back off
   *  once the table's bill is paid. */
  orderingEnabled?: boolean;
}

export interface OrderItem {
  id: string;
  productId: string;
  productName: string;
  quantity: number;
  price: number;
  subtotal: number;
  addedBy: string;
  addedByName: string;
  addedAt: Date;
  station: 'kitchen' | 'juice' | 'shawarma' | 'none';
  status: 'pending' | 'preparing' | 'ready' | 'served' | 'cancelled';
  notes?: string;
  sentToKitchen?: boolean;
  modifiers?: SelectedModifier[];
  cancelledByName?: string;
  cancelReason?: string;
  /** Set once this specific item has been settled via a split payment. */
  paid?: boolean;
  /** Packed to take away on a dine-in bill (migration 0072). */
  takeaway?: boolean;
}

export interface Order {
  id: string;
  tableId: string;
  tableNumber: number;
  items: OrderItem[];
  subtotal: number;
  tax: number;
  discount: number;
  total: number;
  status: 'open' | 'completed' | 'cancelled';
  paymentStatus?: 'unpaid' | 'paid' | 'pending_verification' | 'rejected';
  orderType?: 'dine-in' | 'takeaway' | 'pickup';
  createdAt: Date;
  completedAt?: Date;
  waiters: string[];
  cashierId?: string;
  cashierName?: string;
  paymentMethod?: string;
  billNumber?: string;
  // ── Pickup-order fields (only set when orderType === 'pickup') ──
  pickupMethod?: 'grab' | 'lalamove' | 'self';
  pickupStatus?: 'preparing' | 'ready' | 'picked';
  pickupPayType?: 'cash' | 'online';
  customerName?: string;
  customerPhone?: string;
  customerEmail?: string;
  paymentReceiptUrl?: string;
  /** Set on a bill that other bills were merged into, e.g. "Merged: Table 7 + Table 5". */
  mergedLabel?: string;
  /** A Pay now takeaway (0090): no kitchen gets its items until it is paid in full. */
  kitchenHold?: boolean;
}

// ==================== Products & Inventory ====================

export interface Category {
  id: string;
  name: string;
  description?: string;
  color: string;
  icon?: string;
  displayOrder: number;
  isActive: boolean;
  branchId: string;
  createdAt: Date;
}

export interface Product {
  id: string;
  name: string;
  categoryId?: string;
  category: string;
  price: number;
  stock: number;
  image?: string;
  sku?: string;
  taxRate: number;
  reorderPoint: number;
  /** Stock goes down on each sale and the item can't be sold past 0 (migration 0035). */
  trackStock: boolean;
  branchId: string;
  station: 'kitchen' | 'juice' | 'shawarma' | 'none';
  kitchenStatus: 'available' | 'out-of-stock' | 'finished';
  availabilityStatus: 'available' | 'out-of-stock' | 'finished';
  isActive: boolean;
  createdAt: Date;
  /** Cell in its category's menu grid (Manage Menu → Arrange, migration 0051). */
  menuRow?: number;
  menuPos?: number;
  /** Also prints at these stations, e.g. a shawarma plate at the kitchen for the rice (0053). */
  alsoStations?: string[];
}

// ── Modifiers ──────────────────────────────────────────────────────────────
export interface ModifierOption {
  id: string;
  groupId: string;
  name: string;
  addOnPrice: number;
  isDefault: boolean;
  displayOrder: number;
  /** Station that makes this choice when it isn't the item's own (e.g. a free juice → drinks). */
  station?: string | null;
  /** After this choice, also ask these groups (e.g. a free drink → Ice, Sugar); migration 0066. */
  followUpGroupIds?: string[];
  /** After this choice, ask for a short note (e.g. a free drink); migration 0069. */
  askNote?: boolean;
  /** Those groups, loaded for ordering surfaces (ModifierController.getGroupsForProducts). */
  followUpGroups?: ModifierGroup[];
}

export interface ModifierGroup {
  id: string;
  name: string;
  /** 'single' → pick exactly one (radio); 'multiple' → pick many (checkbox). */
  type: 'single' | 'multiple';
  branchId: string;
  isActive: boolean;
  /** false = the default choice ("Normal ice") is not printed on tickets (migration 0066). */
  printDefault?: boolean;
  options: ModifierOption[];
  /** Ids of products this group is linked to (loaded on demand). */
  productIds?: string[];
  /** Convenience count for list views. */
  linkedProductCount?: number;
  createdAt: Date;
}

/** A modifier option chosen on a specific order line (snapshot). */
export interface SelectedModifier {
  groupId: string;
  groupName: string;
  optionId: string;
  optionName: string;
  /** Add-on price at the time of ordering. */
  price: number;
  /** A follow-up choice (e.g. Less ice) of this chosen option (migration 0066). */
  parentOptionId?: string;
  /** The waiter's note for this choice (e.g. the free drink). */
  note?: string;
  /** A default of a "don't print the default" group: left off tickets. */
  hideOnTicket?: boolean;
}

export interface ProductImportData {
  name: string;
  category?: string;
  price?: number;
  stock?: number;
  image?: string;
  sku?: string;
  taxRate?: number;
  reorderPoint?: number;
}

export interface InventoryItem {
  id: string;
  productId: string;
  productName: string;
  branchId: string;
  currentStock: number;
  reorderPoint: number;
  lastUpdated: Date;
  notes?: string;
}

// ==================== Attendance & Expenses ====================

export interface Attendance {
  id: string;
  userId: string;
  userName: string;
  branchId: string;
  checkIn: Date;
  checkOut?: Date;
  hoursWorked?: number;
  status: 'present' | 'absent' | 'late' | 'half-day';
  notes?: string;
}

export interface Expense {
  id: string;
  branchId: string;
  category: string;
  description: string;
  amount: number;
  date: Date;
  createdBy: string;
  createdByName: string;
  receipt?: string;
  status: 'pending' | 'approved' | 'rejected';
  /** Salary / cash advance paid to this employee (migration 0054). */
  employeeId?: string;
  employeeName?: string;
  /** Paid out of the cash drawer: the shift report takes it off the expected cash. */
  fromDrawer?: boolean;
  /** 'cash' | 'transfer' (migration 0062); empty on older rows. */
  paymentMethod?: string;
}

// ==================== Multi-tenant: Organizations & Branches ====================

/** The set of feature modules that can be toggled on/off per branch by the
 *  super-admin. Absent key = enabled (fail-open for older rows), except dynamicQr and pilot. */
export interface BranchFeatures {
  loyalty: boolean;
  workforce: boolean;
  biometrics: boolean;
  invoices: boolean;
  pickup: boolean;
  groupOrdering: boolean;
  reports: boolean;
  accounting: boolean;
  /** The kitchen tickets tab (KDS board) on the Kitchen page: tickets still print when it's off. */
  kitchen: boolean;
  /** The till draws a QR per bill; off = it shows the branch's static payment QR picture (the pickup one). */
  dynamicQr: boolean;
  /** Card as a payment method; off = cashiers can't choose it (old card bills can still be refunded to a card). */
  cardPayments: boolean;
  /** Bank as a payment method, switched off the same way as Card. */
  bankPayments: boolean;
  /** This branch gets new behaviour first; off = it works as released. */
  pilot: boolean;
}

export type BranchFeatureKey = keyof BranchFeatures;

/** The default: all on, but pilot and dynamicQr. No bank app can pay the QR it draws, so the uploaded picture shows unless it is switched on. */
export const ALL_FEATURES_ON: BranchFeatures = {
  loyalty: true, workforce: true, biometrics: true, invoices: true,
  pickup: true, groupOrdering: true, reports: true, accounting: true,
  kitchen: true, dynamicQr: false, cardPayments: true, bankPayments: true,
  pilot: false,
};

/** Human labels for the super-admin feature toggles. */
export const FEATURE_LABELS: Record<BranchFeatureKey, string> = {
  loyalty: 'Loyalty Program',
  workforce: 'Workforce / HR',
  biometrics: 'Biometric Attendance',
  invoices: 'Invoices & Quotations',
  pickup: 'Pickup Ordering',
  groupOrdering: 'Group QR Ordering',
  reports: 'Reports',
  accounting: 'Accounting',
  kitchen: 'Kitchen Tickets Screen',
  dynamicQr: 'Dynamic Payment QR',
  cardPayments: 'Card Payments',
  bankPayments: 'Bank Payments',
  pilot: 'Gets new fixes first',
};

export interface Organization {
  id: string;
  name: string;
  ownerName?: string;
  ownerEmail?: string;
  ownerPhone?: string;
  status: 'active' | 'suspended';
  createdAt: Date;
}

/** A one-tap discount the cashier can apply at payment, e.g. "Student" 10%.
 *  Configured per-branch by the tenant's own admin. */
export interface DiscountPreset {
  id: string;
  label: string;
  type: 'percentage' | 'fixed';
  value: number;
}

/** Per-branch business settings the tenant admin controls (tax + quick
 *  discounts). Stored in the DB per branch (migration 0020) so every device at
 *  the branch agrees. */
export interface BranchSettings {
  taxEnabled: boolean;
  /** Percentage, e.g. 6 = 6%. */
  taxRate: number;
  taxLabel: string;
  /** true = menu prices already include tax; false = tax added on top. */
  taxInclusive: boolean;
  discountPresets: DiscountPreset[];
  /** Loyalty program config (was per-device localStorage; now per branch). */
  loyalty: LoyaltySettings;
  /** Restaurant name shown on screens and receipts (empty = the branch name). */
  businessName: string;
  /** Currency symbol shown before amounts, e.g. RM. */
  currency: string;
  /** Owner's WhatsApp number for kitchen ingredient requests (digits, with country code). */
  kitchenWhatsapp: string;
  /** Bank / payee lines printed under "Pay To" on invoices and quotations. */
  payTo: string;
  /** Address lines on receipts, and the "From" lines on invoices and quotations while invoiceAddress is empty. */
  invoiceFrom: string;
  /** "From" lines on invoices and quotations: name (+ reg. no.), address, phone, email (migration 0092). */
  invoiceAddress: string;
  /** Logo on invoices and quotations (https image address; empty = no logo). */
  logoUrl: string;
  /** The printed customer receipt's labels and optional lines (migration 0077). */
  receiptFormat: ReceiptFormat;
  /** Opening and closing time, 'HH:MM' (migration 0063). Closing may be after midnight, so earlier than opening. */
  opensAt: string;
  closesAt: string;
  /** Days off an employee can take a month before they cost salary (migration 0091). Saved from Workforce, not Business Settings. */
  daysOffPerMonth: number;
  /** Day of the next month the salary is handed over, 1-28 (migration 0091). Saved from Workforce too. */
  payDay: number;
}

export const DEFAULT_BRANCH_SETTINGS: BranchSettings = {
  taxEnabled: false,
  taxRate: 0,
  taxLabel: 'Tax',
  taxInclusive: false,
  discountPresets: [],
  businessName: '',
  currency: 'RM',
  kitchenWhatsapp: '',
  payTo: '',
  invoiceFrom: '',
  invoiceAddress: '',
  logoUrl: '',
  receiptFormat: DEFAULT_RECEIPT_FORMAT,
  opensAt: '10:00',   // the column defaults (0063)
  closesAt: '00:00',
  daysOffPerMonth: DAYS_OFF_PER_MONTH,
  payDay: PAY_DAY,
  // Inlined (not the DEFAULT_LOYALTY_SETTINGS const, which is declared later in
  // this module — referencing it here would hit the temporal dead zone).
  loyalty: {
    enabled: true,
    pointsPerDollar: 1,
    redemptionRate: 100,
    minimumRedemption: 100,
    pointsLabel: 'Points',
  },
};

/** A billable restaurant location. `id` is the value used as `branch_id`
 *  across every other table. */
export interface Branch {
  id: string;
  orgId: string;
  name: string;
  contractStart?: string;
  contractEnd?: string;
  status: 'active' | 'suspended' | 'expired';
  features: BranchFeatures;
  createdAt: Date;
}

// ==================== Analytics ====================

export interface SalesAnalytics {
  totalRevenue: number;
  totalOrders: number;
  averageOrderValue: number;
  itemsSold: number;
  topProducts: {
    productId: string;
    productName: string;
    quantitySold: number;
    revenue: number;
  }[];
  revenueByDay: {
    date: string;
    revenue: number;
    orders: number;
  }[];
  revenueByCategory: {
    category: string;
    revenue: number;
    percentage: number;
  }[];
  paymentMethodBreakdown: {
    method: string;
    count: number;
    totalAmount: number;
    percentage: number;
  }[];
}

// ==================== Permissions ====================

export interface RolePermissions {
  canViewTables: boolean;
  canAddOrders: boolean;
  canProcessPayments: boolean;
  canManageInventory: boolean;
  canViewReports: boolean;
  canViewOrderingDashboard: boolean; // Controls access to the menu/ordering UI
  canManageStaff: boolean;
  canManageAccounting: boolean;
  canExportReports: boolean;
  canImportProducts: boolean;
  canViewAttendance: boolean;
  canCheckIn: boolean;
  canManageInvoicesQuotations: boolean;
  canManagePayroll: boolean;
  canManageLeave: boolean;
  canViewOwnAttendance: boolean;
  /** Void/cancel an order item that's already been sent to the kitchen. */
  canVoidSentItems: boolean;
}

export const ROLE_PERMISSIONS: Record<UserRole, RolePermissions> = {
  admin: {
    canVoidSentItems: true,
    canViewTables: true,
    canAddOrders: true,
    canProcessPayments: true,
    canManageInventory: true,
    canViewReports: true,
    canViewOrderingDashboard: true,
    canManageStaff: true,
    canManageAccounting: true,
    canExportReports: true,
    canImportProducts: true,
    canViewAttendance: true,
    canCheckIn: true,
    canManageInvoicesQuotations: true,
    canManagePayroll: true,
    canManageLeave: true,
    canViewOwnAttendance: true,
  },
  cashier: {
    canVoidSentItems: false,
    canViewTables: true,
    canAddOrders: false,
    canProcessPayments: true,
    canManageInventory: false,
    canViewReports: false,
    canViewOrderingDashboard: false,
    canManageStaff: false,
    canManageAccounting: false,
    canExportReports: false,
    canImportProducts: false,
    canViewAttendance: false,
    canCheckIn: true,
    canManageInvoicesQuotations: false,
    canManagePayroll: false,
    canManageLeave: false,
    canViewOwnAttendance: true,
  },
  waiter: {
    canVoidSentItems: false,
    canViewTables: true,
    canAddOrders: true,
    canProcessPayments: false,
    canManageInventory: false,
    canViewReports: false,
    canViewOrderingDashboard: true,
    canManageStaff: false,
    canManageAccounting: false,
    canExportReports: false,
    canImportProducts: false,
    canViewAttendance: false,
    canCheckIn: true,
    canManageInvoicesQuotations: false,
    canManagePayroll: false,
    canManageLeave: false,
    canViewOwnAttendance: true,
  },
  // Super Waiter — a normal waiter that can ALSO manage invoices & quotations.
  swaiter: {
    // Cancelling sent items needs the Cancellation role (as main or extra role).
    canVoidSentItems: false,
    canViewTables: true,
    canAddOrders: true,
    canProcessPayments: false,
    canManageInventory: false,
    canViewReports: false,
    canViewOrderingDashboard: true,
    canManageStaff: false,
    canManageAccounting: false,
    canExportReports: false,
    canImportProducts: false,
    canViewAttendance: false,
    canCheckIn: true,
    canManageInvoicesQuotations: true,
    canManagePayroll: false,
    canManageLeave: false,
    canViewOwnAttendance: true,
  },
  kitchen: {
    canVoidSentItems: false,
    canViewTables: false,
    canAddOrders: false,
    canProcessPayments: false,
    canManageInventory: true,
    canViewReports: false,
    canViewOrderingDashboard: false,
    canManageStaff: false,
    canManageAccounting: false,
    canExportReports: false,
    canImportProducts: false,
    canViewAttendance: false,
    canCheckIn: true,
    canManageInvoicesQuotations: false,
    canManagePayroll: false,
    canManageLeave: false,
    canViewOwnAttendance: true,
  },
  juice: {
    canVoidSentItems: false,
    canViewTables: false,
    canAddOrders: false,
    canProcessPayments: false,
    canManageInventory: true,
    canViewReports: false,
    canViewOrderingDashboard: false,
    canManageStaff: false,
    canManageAccounting: false,
    canExportReports: false,
    canImportProducts: false,
    canViewAttendance: false,
    canCheckIn: true,
    canManageInvoicesQuotations: false,
    canManagePayroll: false,
    canManageLeave: false,
    canViewOwnAttendance: true,
  },
  shawarma: {
    canVoidSentItems: false,
    canViewTables: false,
    canAddOrders: false,
    canProcessPayments: false,
    canManageInventory: true,
    canViewReports: false,
    canViewOrderingDashboard: false,
    canManageStaff: false,
    canManageAccounting: false,
    canExportReports: false,
    canImportProducts: false,
    canViewAttendance: false,
    canCheckIn: true,
    canManageInvoicesQuotations: false,
    canManagePayroll: false,
    canManageLeave: false,
    canViewOwnAttendance: true,
  },
  hr: {
    canVoidSentItems: false,
    canViewTables: false,
    canAddOrders: false,
    canProcessPayments: false,
    canManageInventory: false,
    canViewReports: false,
    canViewOrderingDashboard: false,
    canManageStaff: true,
    canManageAccounting: false,
    canExportReports: true,
    canImportProducts: false,
    canViewAttendance: true,
    canCheckIn: true,
    canManageInvoicesQuotations: false,
    canManagePayroll: true,
    canManageLeave: true,
    canViewOwnAttendance: true,
  },
  manager: {
    canVoidSentItems: false,
    canViewTables: true,
    canAddOrders: true,
    canProcessPayments: true,
    canManageInventory: true,
    canViewReports: true,
    canViewOrderingDashboard: true,
    canManageStaff: true,
    canManageAccounting: false,
    canExportReports: true,
    canImportProducts: false,
    canViewAttendance: true,
    canCheckIn: true,
    canManageInvoicesQuotations: true,
    canManagePayroll: false,
    canManageLeave: true,
    canViewOwnAttendance: true,
  },
  supervisor: {
    canVoidSentItems: false,
    canViewTables: true,
    canAddOrders: true,
    canProcessPayments: false,
    canManageInventory: true,
    canViewReports: true,
    canViewOrderingDashboard: true,
    canManageStaff: false,
    canManageAccounting: false,
    canExportReports: false,
    canImportProducts: false,
    canViewAttendance: true,
    canCheckIn: true,
    canManageInvoicesQuotations: false,
    canManagePayroll: false,
    canManageLeave: false,
    canViewOwnAttendance: true,
  },
  staff: {
    canVoidSentItems: false,
    canViewTables: false,
    canAddOrders: false,
    canProcessPayments: false,
    canManageInventory: false,
    canViewReports: false,
    canViewOrderingDashboard: false,
    canManageStaff: false,
    canManageAccounting: false,
    canExportReports: false,
    canImportProducts: false,
    canViewAttendance: false,
    canCheckIn: true,
    canManageInvoicesQuotations: true,
    canManagePayroll: false,
    canManageLeave: false,
    canViewOwnAttendance: true,
  },
  // Cancels items customers no longer want (only role besides admin that may).
  cancellation: {
    canVoidSentItems: true,
    canViewTables: true,
    canAddOrders: false,
    canProcessPayments: false,
    canManageInventory: false,
    canViewReports: false,
    canViewOrderingDashboard: false,
    canManageStaff: false,
    canManageAccounting: false,
    canExportReports: false,
    canImportProducts: false,
    canViewAttendance: false,
    canCheckIn: true,
    canManageInvoicesQuotations: false,
    canManagePayroll: false,
    canManageLeave: false,
    canViewOwnAttendance: true,
  },
  // Counts the tracked items on /stock. canSetStock() opens that page; nothing else is granted.
  stock: {
    canVoidSentItems: false,
    canViewTables: false,
    canAddOrders: false,
    canProcessPayments: false,
    canManageInventory: false,
    canViewReports: false,
    canViewOrderingDashboard: false,
    canManageStaff: false,
    canManageAccounting: false,
    canExportReports: false,
    canImportProducts: false,
    canViewAttendance: false,
    canCheckIn: true,
    canManageInvoicesQuotations: false,
    canManagePayroll: false,
    canManageLeave: false,
    canViewOwnAttendance: true,
  },
  // A permission, not a job: grants nothing here. canCashierAddItems() reads it directly.
  cashier_adding: {
    canVoidSentItems: false,
    canViewTables: false,
    canAddOrders: false,
    canProcessPayments: false,
    canManageInventory: false,
    canViewReports: false,
    canViewOrderingDashboard: false,
    canManageStaff: false,
    canManageAccounting: false,
    canExportReports: false,
    canImportProducts: false,
    canViewAttendance: false,
    canCheckIn: false,
    canManageInvoicesQuotations: false,
    canManagePayroll: false,
    canManageLeave: false,
    canViewOwnAttendance: false,
  },
  // Also a permission, not a job: only lets its holder reach Tables. canAddToTakeaway() gives the button.
  takeaway_addon: {
    canVoidSentItems: false,
    canViewTables: true,
    canAddOrders: false,
    canProcessPayments: false,
    canManageInventory: false,
    canViewReports: false,
    canViewOrderingDashboard: false,
    canManageStaff: false,
    canManageAccounting: false,
    canExportReports: false,
    canImportProducts: false,
    canViewAttendance: false,
    canCheckIn: false,
    canManageInvoicesQuotations: false,
    canManagePayroll: false,
    canManageLeave: false,
    canViewOwnAttendance: false,
  },
  accounting: {
    canVoidSentItems: false,
    canViewTables: false,
    canAddOrders: false,
    canProcessPayments: false,
    canManageInventory: false,
    canViewReports: true,
    canViewOrderingDashboard: false,
    canManageStaff: false,
    canManageAccounting: true,
    canExportReports: true,
    canImportProducts: false,
    canViewAttendance: false,
    canCheckIn: true,
    canManageInvoicesQuotations: true,
    canManagePayroll: true,
    canManageLeave: true,
    canViewOwnAttendance: true,
  },
};

/** All roles a person works as: their main role plus any extra roles (0044). */
export const rolesOf = (u: { role: string; extraRoles?: string[]; allRoles?: string[] }): UserRole[] =>
  (u.allRoles?.length ? u.allRoles : [u.role, ...(u.extraRoles ?? [])]).filter((r, i, all) => all.indexOf(r) === i) as UserRole[];

/** Permissions for everything a person works as: each one is granted if ANY of their roles has it. */
export function permissionsFor(u: { role: string; extraRoles?: string[]; allRoles?: string[] }): RolePermissions {
  const sets = rolesOf(u).map(r => ROLE_PERMISSIONS[r]).filter(Boolean);
  const base = { ...(ROLE_PERMISSIONS[u.role as UserRole] ?? ROLE_PERMISSIONS.staff) };
  for (const k of Object.keys(base) as (keyof RolePermissions)[]) (base as any)[k] = sets.some(p => p[k]);
  return base;
}

/** Cashier Adding (0075): may add items to a table's open bill without switching to waiter. */
export const canCashierAddItems = (u: { role: string; extraRoles?: string[]; allRoles?: string[] }): boolean =>
  rolesOf(u).includes('cashier_adding');

/** Who may add items to an open takeaway bill from Tables: cashier, admin, or anyone given Takeaway Add-on (0088). */
export const canAddToTakeaway = (u: { role: string; extraRoles?: string[]; allRoles?: string[] }): boolean =>
  u.role === 'cashier' || u.role === 'admin' || rolesOf(u).includes('takeaway_addon');

/** Who may set the stock of tracked items (/stock): the Stock role (0091), admin and manager. */
export const canSetStock = (u: { role: string; extraRoles?: string[]; allRoles?: string[] }): boolean =>
  rolesOf(u).some(r => ['stock', 'admin', 'manager'].includes(r));

/** Who may open the staff table ordering screen (/table/:id): order takers, item cancellers, Cashier Adding. */
export function canOpenTableOrdering(u: { role: string; extraRoles?: string[]; allRoles?: string[] }): boolean {
  const p = permissionsFor(u);
  return p.canAddOrders || p.canVoidSentItems || canCashierAddItems(u);
}

/** Roles the RoleSwitcher offers: extra-only permissions (Cashier Adding) have no screens of their own. */
export const switchableRoles = (u: { role: string; extraRoles?: string[]; allRoles?: string[] }): UserRole[] =>
  rolesOf(u).filter(r => !ROLE_META.find(m => m.value === r)?.extraOnly);

// ==================== Role Catalog (single source of truth) ====================
// Every screen (Add Employee form, filters, role badges) MUST read role labels,
// colours and the assignable list from here so they never drift apart again.

export interface RoleMeta {
  value: UserRole;
  label: string;
  /** Tailwind classes for the role badge pill. */
  badgeClass: string;
  /** Whether this role can be assigned to staff via the HR form (admin is not). */
  assignable: boolean;
  /** Only ever given on top of a main role (a permission, not a job). */
  extraOnly?: boolean;
}

// Ordered from most to least privileged for nice dropdowns.
export const ROLE_META: RoleMeta[] = [
  { value: 'admin',      label: 'Admin',        badgeClass: 'bg-gray-800 text-white',        assignable: false },
  { value: 'manager',    label: 'Manager',      badgeClass: 'bg-violet-100 text-violet-700', assignable: true },
  { value: 'supervisor', label: 'Supervisor',   badgeClass: 'bg-cyan-100 text-cyan-700',     assignable: true },
  { value: 'cashier',    label: 'Cashier',      badgeClass: 'bg-blue-100 text-blue-700',     assignable: true },
  { value: 'waiter',     label: 'Waiter',       badgeClass: 'bg-emerald-100 text-emerald-700', assignable: true },
  { value: 'swaiter',    label: 'Super Waiter', badgeClass: 'bg-emerald-200 text-emerald-900', assignable: true },
  { value: 'kitchen',    label: 'Kitchen',      badgeClass: 'bg-orange-100 text-orange-700',  assignable: true },
  { value: 'juice',      label: 'Juice Bar',    badgeClass: 'bg-yellow-100 text-yellow-700',  assignable: true },
  { value: 'shawarma',   label: 'Shawarma',     badgeClass: 'bg-amber-100 text-amber-800',    assignable: true },
  { value: 'accounting', label: 'Accountant',   badgeClass: 'bg-indigo-100 text-indigo-700',  assignable: true },
  { value: 'hr',         label: 'HR',           badgeClass: 'bg-pink-100 text-pink-700',      assignable: true },
  { value: 'staff',      label: 'Staff',        badgeClass: 'bg-teal-100 text-teal-700',      assignable: true },
  { value: 'cancellation', label: 'Cancellation', badgeClass: 'bg-red-100 text-red-700',   assignable: true },
  { value: 'stock',      label: 'Stock',        badgeClass: 'bg-lime-100 text-lime-800',      assignable: true },
  { value: 'cashier_adding', label: 'Cashier Adding', badgeClass: 'bg-sky-100 text-sky-700', assignable: true, extraOnly: true },
  { value: 'takeaway_addon', label: 'Takeaway Add-on', badgeClass: 'bg-purple-100 text-purple-700', assignable: true, extraOnly: true },
];

/** Roles that can be picked when creating/editing an employee (everything but admin). */
export const ASSIGNABLE_ROLES = ROLE_META.filter(r => r.assignable);

/** Roles that can be someone's main job (the Role dropdown and the role filter). */
export const MAIN_ROLES = ROLE_META.filter(r => !r.extraOnly);

export const ROLE_LABELS: Record<string, string> =
  Object.fromEntries(ROLE_META.map(r => [r.value, r.label]));

export const ROLE_BADGE_CLASSES: Record<string, string> =
  Object.fromEntries(ROLE_META.map(r => [r.value, r.badgeClass]));

export function roleLabel(role: string): string {
  return ROLE_LABELS[role] ?? role;
}

// ==================== HR & Fingerprint Attendance ====================

export interface Employee {
  id: string;
  userId?: string;
  employeeId: string;
  employeeNumber?: string;
  fullName: string;
  email?: string;
  phone?: string;
  role: string;
  extraRoles?: string[];
  department?: string;
  hireDate?: string;
  monthlySalary: number;
  shiftStart: string; // "HH:MM"
  shiftEnd: string;   // "HH:MM"
  earlyCheckinMinutes: number;
  lateCheckoutMinutes: number;
  status: 'active' | 'inactive';
  avatarUrl?: string;
  notes?: string;
  branchId: string;
  createdAt: Date;
  updatedAt: Date;
  hasFingerprint?: boolean;
}

// Unified view: employee + their user account data + live attendance snapshot
export interface EmployeeWithUser extends Employee {
  pin?: string;
  todayStatus?: 'present' | 'absent' | 'not-checked-in';
  todayCheckIn?: Date;
  todayCheckOut?: Date;
}

// Input for creating a new employee (creates both users + employees rows atomically)
export interface CreateEmployeeInput {
  fullName: string;
  email: string;
  phone?: string;
  role: Exclude<UserRole, 'admin'>;
  extraRoles?: Exclude<UserRole, 'admin'>[];
  department?: string;
  pin: string;
  monthlySalary: number;
  shiftStart: string;
  shiftEnd: string;
  hireDate: string;
  branchId: string;
  notes?: string;
}

export type EmployeeFilters = {
  status?: 'active' | 'inactive' | 'all';
  role?: string;
  department?: string;
  search?: string;
};

export interface LeaveRequest {
  id: string;
  employeeId: string;
  employeeName?: string;
  leaveType: 'annual' | 'sick' | 'unpaid' | 'emergency' | 'other' | 'day_off';
  startDate: string;
  endDate: string;
  daysCount: number;
  reason?: string;
  status: 'pending' | 'approved' | 'rejected';
  reviewedBy?: string;
  reviewedAt?: Date;
  branchId: string;
  createdAt: Date;
}

export type LeaveFilters = {
  employeeId?: string;
  status?: 'pending' | 'approved' | 'rejected' | 'all';
  month?: number;
  year?: number;
};

export interface EmployeeFingerprint {
  id: string;
  employeeId: string;
  templateData: string;  // AES-encrypted, Base64
  templateHash: string;  // SHA-256 for fast matching
  fingerIndex: number;
  qualityScore: number;
  isActive: boolean;
  enrolledBy: string;
  enrolledAt: Date;
}

export interface AttendanceLog {
  id: string;
  employeeId: string;
  fullName: string;
  logDate: string;          // "YYYY-MM-DD"
  checkInTime?: Date;
  checkOutTime?: Date;
  scheduledStart: string;   // "HH:MM"
  scheduledEnd: string;
  lateMinutes: number;
  earlyLeaveMinutes: number;
  overtimeMinutes: number;
  status: 'present' | 'absent' | 'late' | 'on-time' | 'early-leave';
  checkInMethod: 'fingerprint' | 'manual' | 'pin';
  checkOutMethod?: 'fingerprint' | 'manual' | 'pin';
  notes?: string;
  branchId: string;
}

export interface PayrollSummary {
  id: string;
  employeeId: string;
  fullName: string;
  month: number;
  year: number;
  monthlySalary: number;
  workingDays: number;
  presentDays: number;
  absentDays: number;
  totalLateMinutes: number;
  totalOvertimeMinutes: number;
  lateDeduction: number;
  overtimeBonus: number;
  salaryAdvances: number;
  daysOff: number;
  daysOffDeduction: number;
  netSalary: number;
  status: 'draft' | 'approved' | 'paid';
  approvedBy?: string;
  approvedAt?: Date;
  branchId: string;
  createdAt: Date;
}

// ==================== Performance (extends HR; see migration 0026) ====================
// Observations reference an EXISTING employee via employees.employee_id. They
// are advisory only: never read by payroll, never trigger disciplinary action.

export type ObservationSource = 'ai_cctv' | 'manager' | 'customer';
export type ObservationCategory =
  | 'service_response'     // seconds
  | 'table_attendance'
  | 'table_cleaning'       // minutes
  | 'customer_complaint'
  | 'customer_compliment'
  | 'manager_evaluation'   // rating 1..5
  | 'other';
export type ObservationReviewStatus = 'pending' | 'verified' | 'corrected' | 'dismissed';

export interface PerformanceObservation {
  id: string;
  /** employees.employee_id; undefined = AI could not reliably identify anyone. */
  employeeId?: string;
  /** The AI's attribution before a manager corrected it (audit trail). */
  originalEmployeeId?: string;
  branchId: string;
  source: ObservationSource;
  category: ObservationCategory;
  observedAt: Date;
  metricValue?: number;
  metricUnit?: 'seconds' | 'minutes' | 'rating' | 'count';
  summary: string;
  evidence?: Record<string, unknown>;
  confidence?: number;
  reviewStatus: ObservationReviewStatus;
  reviewedBy?: string;
  reviewedAt?: Date;
  reviewNote?: string;
  createdBy?: string;
  createdAt: Date;
}

export interface ShiftRule {
  id: string;
  employeeId: string;
  effectiveDate: string;
  shiftStart: string;
  shiftEnd: string;
  earlyCheckinMinutes: number;
  lateCheckoutMinutes: number;
  createdBy: string;
}

// Fingerprint scanner status
export type ScannerStatus = 'disconnected' | 'ready' | 'scanning' | 'processing' | 'error';

// ==================== Loyalty Program ====================

export interface Customer {
  id: string;
  name: string;
  phone: string;
  email?: string;
  pointsBalance: number;
  totalSpent: number;
  totalVisits: number;
  branchId: string;
  createdAt: string;
}

export interface LoyaltyTransaction {
  id: string;
  customerId: string;
  customerName: string;
  orderId?: string;
  type: 'earn' | 'redeem' | 'adjust';
  points: number;
  description: string;
  branchId: string;
  createdAt: string;
}

export interface LoyaltySettings {
  enabled: boolean;
  pointsPerDollar: number;
  redemptionRate: number;
  minimumRedemption: number;
  pointsLabel: string;
}

export const DEFAULT_LOYALTY_SETTINGS: LoyaltySettings = {
  enabled: true,
  pointsPerDollar: 1,
  redemptionRate: 100,
  minimumRedemption: 100,
  pointsLabel: 'Points',
};

export function loadLoyaltySettings(): LoyaltySettings {
  try {
    const raw = localStorage.getItem('alnawras_loyalty_settings');
    if (!raw) return { ...DEFAULT_LOYALTY_SETTINGS };
    return { ...DEFAULT_LOYALTY_SETTINGS, ...JSON.parse(raw) };
  } catch {
    return { ...DEFAULT_LOYALTY_SETTINGS };
  }
}

export function saveLoyaltySettings(s: LoyaltySettings) {
  localStorage.setItem('alnawras_loyalty_settings', JSON.stringify(s));
}

// ==================== Printers ====================

export type PrinterStation = string;

export interface Station {
  id: string;
  name: string;
  color: string;
  isBuiltIn: boolean;
}

export const DEFAULT_STATIONS: Station[] = [
  { id: 'kitchen', name: 'Kitchen',  color: '#f97316', isBuiltIn: true },
  { id: 'juice',   name: 'Juice Bar', color: '#22c55e', isBuiltIn: true },
  { id: 'shawarma', name: 'Shawarma', color: '#eab308', isBuiltIn: true },
  // Receipts print on printers assigned to this one (PaymentModal).
  { id: 'cashier', name: 'Receipts (Cashier)', color: '#3b82f6', isBuiltIn: true },
];

export function loadStations(): Station[] {
  try {
    const raw = localStorage.getItem('alnawras_stations');
    if (!raw) return [...DEFAULT_STATIONS];
    const saved: Station[] = JSON.parse(raw);
    // Built-ins added later (shawarma, receipts) appear on devices that saved stations before.
    return [...saved, ...DEFAULT_STATIONS.filter(d => !saved.some(s => s.id === d.id))];
  } catch {
    return [...DEFAULT_STATIONS];
  }
}

export function saveStations(stations: Station[]) {
  localStorage.setItem('alnawras_stations', JSON.stringify(stations));
}

export interface Printer {
  id: string;
  name: string;
  type: 'network' | 'usb';
  ipAddress?: string;
  port?: number;
  usbPath?: string;
  /** Paper roll width in mm (58 or 80); sets the printed image width. */
  paperWidth?: 58 | 80;
  stations: PrinterStation[];
  isActive: boolean;
  branchId: string;
  createdAt: string;
}
