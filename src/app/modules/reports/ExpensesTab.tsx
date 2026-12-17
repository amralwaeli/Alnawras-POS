import { useEffect, useState } from 'react';
import { fmt } from '../../../lib/currency';
import { getExpenses } from '../../controllers/ExpenseController';
import type { Expense } from '../../models/types';
import { PAID_BY_LABEL, categoryLabel, paidByOf, type PaidBy } from '../accounting/ExpenseForm';
import { Bars, Shell, Stat, Table, useReport, type TabProps } from './DetailReports';
import { expenseCols } from './reportColumns';

/** Total, total per category (biggest first) and total per way of paying. */
export function expenseTotals(list: Expense[]) {
  const byCategory: Record<string, number> = {};
  const byPaid: Record<PaidBy, number> = { drawer: 0, transfer: 0 };
  let total = 0;
  for (const e of list) {
    total += e.amount;
    byCategory[e.category] = (byCategory[e.category] ?? 0) + e.amount;
    byPaid[paidByOf(e)] += e.amount;
  }
  return {
    total, byPaid,
    byCategory: Object.entries(byCategory).map(([category, amount]) => ({ category, amount })).sort((a, b) => b.amount - a.amount),
  };
}

export function ExpensesTab({ branchId, range }: TabProps) {
  const d = useReport(() => getExpenses(branchId, range.from, range.to), [branchId, range], 'Could not load the expenses');
  const list = d.data ?? [];
  const [category, setCategory] = useState('');
  const [paidBy, setPaidBy] = useState('');

  useEffect(() => setCategory(''), [branchId, range]);

  const t = expenseTotals(list);
  const shown = list.filter(e => (!category || e.category === category) && (!paidBy || paidByOf(e) === paidBy));
  const select = 'min-h-11 px-3 border border-gray-200 rounded-xl text-sm bg-white';

  return (
    <Shell d={d}>
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <Stat label="Total expenses" value={fmt(t.total)} tone="text-red-700" />
        <Stat label="Number of expenses" value={list.length} />
        {(Object.keys(PAID_BY_LABEL) as PaidBy[]).map(k => <Stat key={k} label={PAID_BY_LABEL[k]} value={fmt(t.byPaid[k])} />)}
      </div>
      <Bars rows={t.byCategory} label={r => categoryLabel(r.category)} value={r => r.amount} format={fmt} />
      <div className="flex flex-wrap gap-2">
        <select aria-label="Category" value={category} onChange={e => setCategory(e.target.value)} className={select}>
          <option value="">All categories</option>
          {t.byCategory.map(c => <option key={c.category} value={c.category}>{categoryLabel(c.category)}</option>)}
        </select>
        <select aria-label="Paid from" value={paidBy} onChange={e => setPaidBy(e.target.value)} className={select}>
          <option value="">All ways of paying</option>
          {(Object.keys(PAID_BY_LABEL) as PaidBy[]).map(k => <option key={k} value={k}>{PAID_BY_LABEL[k]}</option>)}
        </select>
      </div>
      <Table title="Expenses" note={`Showing ${shown.length} of ${list.length} · ${fmt(expenseTotals(shown).total)}`} file="expenses" rows={shown}
        empty={list.length ? 'No expenses match these filters' : 'No expenses in this period'} cols={expenseCols} />
    </Shell>
  );
}
