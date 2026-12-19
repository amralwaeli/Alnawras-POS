import type { ReportData } from './exportReport';
import type { CompletedOrderRow } from '../../controllers/ReportsController';
import { toExpense } from '../../controllers/ExpenseController';
import { localDateStr } from '../../../lib/date';
import { round2 } from '../../../lib/money';

/** Made-up sales for tests and the sample workbook: `days` days from 1 Dec 2026, every total adding up. */
export function sampleReport(days: number): ReportData {
  let seed = 7;
  const rnd = (n: number) => { seed = (seed * 16807) % 2147483647; return seed % n; };
  const pick = <T,>(a: T[]) => a[rnd(a.length)];
  const menu: [string, string, number][] = [
    ['مندي لحم / Lamb Mandi', 'Mandi', 32], ['Chicken Mandi', 'Mandi', 19.5], ['Haneeth', 'Mandi', 36], ['Mixed Grill Family Platter (4 to 6 people) with rice, salad and two sauces', 'Grill', 118],
    ['Shish Tawook', 'Grill', 22], ['شاورما دجاج', 'Shawarma', 11.5], ['Beef Shawarma', 'Shawarma', 13], ['Fattoush', 'Salads', 12], ['Hummus', 'Starters', 10],
    ['Lentil Soup', 'Starters', 8], ['Kunafa', 'Desserts', 16], ['Mint Lemonade', 'Drinks', 9.5], ['Adeni Tea', 'Drinks', 4.5], ['Mineral Water', 'Drinks', 2.5],
  ];
  const staff = ['Ahmad', 'Siti', 'يوسف علي', 'Kumar'], cashiers = ['Nadia', 'Farid'];
  const bills: (CompletedOrderRow & { method: string })[] = [];
  const sold = new Map<string, { units: number; revenue: number }>(), byWaiter = new Map<string, { bills: number; items: number; revenue: number }>();
  let items = 0;
  for (let d = 1; d <= days; d++) for (let k = 0, per = 14 + rnd(12); k < per; k++) {
    const waiter = pick(staff);
    const w = byWaiter.get(waiter) ?? { bills: 0, items: 0, revenue: 0 };
    let sub = 0;
    for (let i = 0; i < 2 + rnd(4); i++) {
      const [name, , price] = pick(menu), q = 1 + rnd(3), x = sold.get(name) ?? { units: 0, revenue: 0 };
      sold.set(name, { units: x.units + q, revenue: x.revenue + q * price });
      sub += q * price; items += q; w.items += q; w.revenue += q * price;
    }
    byWaiter.set(waiter, { ...w, bills: w.bills + 1 });
    const discount = rnd(9) === 0 ? round2(sub * 0.1) : 0, tax = round2((sub - discount) * 0.06);
    const orderType = pick(['dine-in', 'dine-in', 'dine-in', 'takeaway', 'pickup']), method = pick(['cash', 'cash', 'card', 'qr']);
    bills.push({
      id: `o${bills.length}`, billNumber: String(900 + bills.length).padStart(4, '0'), tableNumber: orderType === 'dine-in' ? 1 + rnd(18) : 0, orderType,
      total: round2(sub - discount + tax), tax, discount, paymentMethod: method.toUpperCase(), method,
      completedAt: new Date(2026, 11, d, 11 + Math.floor((k * 12) / per), rnd(60)), cashierName: pick(cashiers), takenBy: waiter,
    });
  }
  bills.reverse();
  const total = (list: typeof bills) => round2(list.reduce((a, b) => a + b.total, 0));
  const group = (key: (b: typeof bills[number]) => string) => [...new Set(bills.map(key))].map(k => [k, bills.filter(b => key(b) === k)] as const);
  const refund = bills[3];
  // Day 2: entered nothing. Day 3: Grab only, foodpanda and Shopee 0. Each shift ends after midnight, and counts on the day it opened.
  const delivery = Array.from({ length: days }, (_, i) => ({
    id: `s${i}`, opened_at: new Date(2026, 11, i + 1, 10, 30).toISOString(), user_name: pick(cashiers),
    grab_sales: i === 1 ? null : round2(180 + rnd(26000) / 100), foodpanda_sales: i === 1 ? null : i === 2 ? 0 : round2(90 + rnd(18000) / 100), shopee_sales: i === 1 ? null : i === 2 ? 0 : 55.5,
  }));
  return {
    summary: {
      revenue: total(bills), tax: round2(bills.reduce((a, b) => a + b.tax, 0)), discount: round2(bills.reduce((a, b) => a + b.discount, 0)), orders: bills.length, items,
      expenses: 0, refunds: refund.total, refundsByMethod: { [refund.method]: refund.total },
      byMethod: Object.fromEntries(group(b => b.method).map(([k, l]) => [k, total(l)])),
      byType: Object.fromEntries(group(b => b.orderType).map(([k, l]) => [k, l.length])),
      byDay: group(b => localDateStr(b.completedAt)).map(([day, l]) => ({ day, revenue: total(l), orders: l.length })).reverse(),
    },
    products: [...sold].map(([productName, x], i) => ({ productId: `p${i}`, productName, unitsSold: x.units, revenue: round2(x.revenue) })),
    bills,
    delivery,
    detail: {
      by_category: [...new Set(menu.map(m => m[1]))].map(category => {
        const of = menu.filter(m => m[1] === category).map(m => sold.get(m[0]) ?? { units: 0, revenue: 0 });
        return { category, units: of.reduce((a, x) => a + x.units, 0), revenue: round2(of.reduce((a, x) => a + x.revenue, 0)) };
      }).sort((a, b) => b.revenue - a.revenue),
      by_waiter: [...byWaiter].map(([name, x]) => ({ name, ...x, revenue: round2(x.revenue) })),
      by_cashier: cashiers.map(name => ({ name, payments: bills.filter(b => b.cashierName === name).length, amount: total(bills.filter(b => b.cashierName === name)) })),
      cancellations: {
        items: 2, units: 3, value: 43.5, bills: 1,
        list: [{ at: '2026-12-01T13:20:00', product: 'Fattoush', units: 2, value: 24, table: 4, type: 'dine-in', bill: '0905', by: 'Nadia', reason: 'Customer changed their mind before it was cooked', ordered_by: 'Siti' },
          { at: '2026-12-01T12:05:00', product: 'Chicken Mandi', units: 1, value: 19.5, table: 9, type: 'dine-in', bill: '0902', by: 'Nadia', reason: 'خطأ في الطلب', ordered_by: 'يوسف علي' }],
        bill_list: [{ at: '2026-12-01T19:40:00', bill: '0911', table: 2, type: 'dine-in', total: 37.1 }],
      },
      refunds: { count: 1, total: refund.total, list: [{ at: '2026-12-01T20:10:00', bill: refund.billNumber, table: refund.tableNumber, type: refund.orderType, amount: refund.total, method: refund.method, reason: 'Cold food', by: 'Nadia', items: ['Hummus', 'Beef Shawarma'] }] },
    },
    expenses: ([['2026-12-01', 'rent', 'Shop rent', '1800', false, 'transfer'], ['2026-12-01', 'supplies', 'Vegetables from the morning market', '240.60', true, 'cash'],
      ['2026-12-01', 'salary', 'Salary / advance', '300', true, 'cash', 'يوسف علي'], ['2026-12-01', 'utilities', 'Electricity bill', '415.25', false, null],
      ['2026-12-01', 'maintenance', 'Fridge repair', '180', false, 'transfer'], ['2026-12-01', 'supplies', 'Gas cylinders', '96', true, 'cash']] as const)
      .map(([date, category, description, amount, from_drawer, payment_method, employee_name], i) =>
        toExpense({ id: `e${i}`, branch_id: 'b1', category, description, amount, date, from_drawer, payment_method, employee_name, created_by: 'u1', created_by_name: 'Nadia' })),
  };
}
