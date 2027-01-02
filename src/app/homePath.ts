/** Where each role lands after sign-in ("/" redirects here). Back-office roles never see the ordering menu. */
const HOME: Record<string, string> = {
  admin: '/admin-dashboard',
  cashier: '/tables',
  waiter: '/dashboard',          // ordering menu
  swaiter: '/dashboard',         // super waiter: same landing as waiter
  kitchen: '/kitchen',
  cancellation: '/tables',       // opens a table to cancel items
  juice: '/kitchen',
  shawarma: '/kitchen',
  stock: '/stock',
  manager: '/admin-dashboard',
  supervisor: '/reports',
  accounting: '/accounting',
  hr: '/workforce/employees',
  staff: '/quotes-invoices?kind=invoice',   // Quotes & Invoices, on the Invoice side
};

export function homePath(role: string | undefined): string {
  return (role && HOME[role]) || '/admin-dashboard';
}
