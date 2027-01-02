import { describe, it, expect, vi } from 'vitest';
vi.mock('../../../lib/supabase', () => ({ supabase: {} }));
import { shiftReportLines } from './ShiftManagementView';

const value = (lines: any[], text: string) => lines.find(l => l !== 'rule' && l.text === text)?.value;

describe('shift report', () => {
  const lines = shiftReportLines({
    businessName: 'Belad', openedBy: 'Wadeea', closedBy: 'Senan', openedAt: new Date(), closedAt: new Date(),
    openingCash: 500, countedCash: 1100, debtCash: 20,
    sales: { revenue: 900, discount: 10, orders: 12, byMethod: { cash: 700, card: 200 } },
    paidOut: [
      { category: 'salary', description: 'Salary / advance', amount: 100, employee_name: 'Hameed' },
      { category: 'supplies', description: 'Gas', amount: 30 },
    ],
  });

  it('names who opened the shift, and who closed it only when someone else did', () => {
    expect(lines.some((l: any) => l.text === 'Opened by: Wadeea')).toBe(true);
    expect(lines.some((l: any) => l.text === 'Closed by: Senan')).toBe(true);
    const same = shiftReportLines({ businessName: 'B', openedBy: 'Senan', closedBy: 'Senan', openedAt: new Date(), closedAt: new Date(),
      openingCash: 0, countedCash: 0, debtCash: 0, sales: { revenue: 0, discount: 0, orders: 0, byMethod: {} }, paidOut: [] });
    expect(same.some((l: any) => l.text?.startsWith('Closed by'))).toBe(false);
  });

  it('takes money paid out of the drawer off the expected cash', () => {
    expect(value(lines, 'Expected cash')).toBe('RM 1,090.00');   // 500 + 700 + 20 - 130
    expect(value(lines, 'Difference')).toBe('RM 10.00');
  });

  it('lists each advance under the employee and sales by payment method', () => {
    expect(value(lines, 'Salary: Hameed')).toBe('RM 100.00');
    expect(value(lines, 'Supplies')).toBe('RM 30.00');
    expect(lines.some((l: any) => l.text === '  Gas')).toBe(true);
    expect(value(lines, '  Card')).toBe('RM 200.00');
    expect(value(lines, 'Bills paid')).toBe('12');
  });

  it('bank sales and refunds have their own lines and never change the expected cash', () => {
    const report = (bank: boolean) => shiftReportLines({
      businessName: 'B', openedBy: 'A', closedBy: 'A', openedAt: new Date(), closedAt: new Date(), openingCash: 100, countedCash: 200, debtCash: 0, paidOut: [],
      sales: { revenue: bank ? 350 : 100, discount: 0, orders: 2, byMethod: { cash: 100, ...(bank ? { bank: 250 } : {}) } },
      refunds: bank ? [{ bill: '7', method: 'bank', amount: 40, reason: 'Cold' }] : [],
    });
    expect(value(report(true), '  Bank')).toBe('RM 250.00');
    expect(value(report(true), '#7 Bank')).toBe('RM 40.00');
    for (const l of ['Expected cash', 'Difference', '+ Cash sales']) expect(value(report(true), l)).toBe(value(report(false), l));
    expect(value(report(true), 'Expected cash')).toBe('RM 200.00');
    expect(report(false).some((l: any) => /bank/i.test(l.text ?? ''))).toBe(false);
  });

  it('lists online-transfer pay-outs without taking them off the expected cash', () => {
    const online = shiftReportLines({
      businessName: 'B', openedBy: 'A', closedBy: 'A', openedAt: new Date(), closedAt: new Date(),
      openingCash: 100, countedCash: 170, debtCash: 0, sales: { revenue: 100, discount: 0, orders: 1, byMethod: { cash: 100 } },
      paidOut: [{ category: 'supplies', description: 'Gas', amount: 30, payment_method: 'cash' },
        { category: 'supplies', description: 'Meat supplier', amount: 250, payment_method: 'transfer' }],
    });
    expect(value(online, 'Expected cash')).toBe('RM 170.00');   // 100 + 100 - 30 cash; the 250 transfer not
    expect(value(online, '- Paid out')).toBe('RM 30.00');
    expect(online.some((l: any) => l.text === 'PAID ONLINE (NOT FROM DRAWER)')).toBe(true);
    expect(online.some((l: any) => l.text === '  Meat supplier')).toBe(true);
    expect(value(online, 'Total paid online')).toBe('RM 250.00');
  });

  it('prints Grab, foodpanda and Shopee apart, only when entered, and they change nothing above them', () => {
    const report = (delivery?: object) => shiftReportLines({
      businessName: 'B', openedBy: 'A', closedBy: 'A', openedAt: new Date(2026, 11, 1, 9), closedAt: new Date(2026, 11, 1, 23),
      openingCash: 100, countedCash: 190, debtCash: 0, sales: { revenue: 100, discount: 0, orders: 1, byMethod: { cash: 100 } }, paidOut: [], delivery,
    });
    const without = report(), above = without.slice(0, -1), withApps = report({ grab_sales: 400.5, foodpanda_sales: null, shopee_sales: 20 });
    expect(withApps.slice(0, above.length)).toEqual(above);   // expected cash, difference and sales included
    expect(withApps.slice(above.length)).toEqual(['rule', { text: 'DELIVERY APPS (NOT IN DRAWER)', style: 'bold' },
      { text: 'Grab', value: 'RM 400.50' }, { text: 'foodpanda', value: 'Not entered' }, { text: 'Shopee', value: 'RM 20.00' }, { text: 'Total delivery apps', value: 'RM 420.50', style: 'bold' }, 'rule']);
    expect(report({ grab_sales: null, foodpanda_sales: null })).toEqual(without);
    expect(value(report({ grab_sales: 0, foodpanda_sales: 0 }), 'Total delivery apps')).toBe('RM 0.00');
  });

  it('adds what staff paid in, takes off what they got back, and is unchanged without either', () => {
    const report = (staffCash?: any[]) => shiftReportLines({
      businessName: 'B', openedBy: 'A', closedBy: 'A', openedAt: new Date(2026, 11, 1, 9), closedAt: new Date(2026, 11, 1, 23), staffCash,
      openingCash: 100, countedCash: 230, debtCash: 0, sales: { revenue: 100, discount: 0, orders: 1, byMethod: { cash: 100 } }, paidOut: [],
    });
    const r = report([{ kind: 'in', employee_name: 'Staff One', amount: 50, note: 'No change left' }, { kind: 'back', employee_name: 'Staff Two', amount: 20, note: null }]);
    expect(value(r, '+ Paid in by staff')).toBe('RM 50.00');
    expect(value(r, '- Paid back to staff')).toBe('RM 20.00');
    expect(value(r, 'Expected cash')).toBe('RM 230.00');   // 100 + 100 + 50 - 20
    expect(r.slice(r.findIndex((l: any) => l.text === 'CASH FROM / TO STAFF'))).toEqual([{ text: 'CASH FROM / TO STAFF', style: 'bold' },
      { text: 'Paid in: Staff One', value: 'RM 50.00' }, { text: '  No change left' }, { text: 'Paid back: Staff Two', value: 'RM 20.00' }, 'rule']);
    expect(report([])).toEqual(report());
    expect(report().some((l: any) => /staff/i.test(l.text ?? ''))).toBe(false);
    expect(report([{ kind: 'in', employee_name: 'Staff One', amount: 5 }]).some((l: any) => l.text === '- Paid back to staff')).toBe(false);
  });

  it('takes cash refunds off the expected cash, not card refunds, and lists every refund', () => {
    const withRefunds = shiftReportLines({
      businessName: 'B', openedBy: 'A', closedBy: 'A', openedAt: new Date(), closedAt: new Date(),
      openingCash: 100, countedCash: 190, debtCash: 0, sales: { revenue: 150, discount: 0, orders: 2, byMethod: { cash: 100, card: 50 } }, paidOut: [],
      refunds: [{ bill: '12', method: 'cash', amount: 10, reason: 'Cold food' }, { bill: '13', method: 'card', amount: 25, reason: 'Wrong item' }],
    });
    expect(value(withRefunds, 'Expected cash')).toBe('RM 190.00');   // 100 + 100 - 10 cash refund (card refund not)
    expect(value(withRefunds, '- Cash refunds')).toBe('RM 10.00');
    expect(value(withRefunds, '#12 Cash')).toBe('RM 10.00');
    expect(value(withRefunds, '#13 Card')).toBe('RM 25.00');
    expect(withRefunds.some((l: any) => l.text === '  Cold food')).toBe(true);
  });
});
