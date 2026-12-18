import { DailyReportData, DayStaff } from './api';
import type { ExportDoc, ExportColumn } from './exporters';

export const ROLE_WORD: Record<string, string> = { admin: 'Owner', sales: 'Sales', inventory: 'Inventory', accounts: 'Accounts', cashier: 'Cashier' };
export const longDay = (iso: string) => new Date(`${iso}T00:00:00`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
export const clock = (ts: string) => new Date(ts).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

/** "12% more than last Friday", or nothing when there is nothing to compare. */
export function versusLastWeek(day: string, now: number, then: number): { text: string; up: boolean } | null {
  if (!(then > 0)) return null;
  const weekday = new Date(`${day}T00:00:00`).toLocaleDateString('en-GB', { weekday: 'long' });
  const pct = Math.round(((now - then) / then) * 100);
  if (pct === 0) return { text: `Same as last ${weekday}`, up: true };
  return { text: `${Math.abs(pct).toLocaleString()}% ${pct > 0 ? 'more' : 'less'} than last ${weekday}`, up: pct > 0 };
}

export const shortOver = (n: number | null) => (n === null ? '' : n === 0 ? 'Balanced' : n < 0 ? 'Short' : 'Over');

const two = (heading: string, rows: { k: string; v: number | string }[]) => ({
  heading, rows, columns: [{ header: '', value: (r: any) => r.k }, { header: '', value: (r: any) => r.v, money: true, align: 'right' as const }] as ExportColumn<any>[],
});

/** The whole shop's day, ready to print or open in Excel. */
export function shopDoc(d: DailyReportData, business: string | undefined, where: string): ExportDoc {
  return {
    name: `daily-report-${d.day}`, title: 'Daily report', business, subtitle: [longDay(d.day), where].filter(Boolean).join(', '),
    tables: [
      two('The day', [
        { k: `Sales (${d.sales.count})`, v: d.sales.total }, { k: 'Goods returned', v: -d.sales.returns || 0 }, { k: 'Profit on what was sold', v: d.sales.profit },
        { k: 'Expenses', v: d.expenses.total }, { k: 'Sold on credit', v: d.sales.credit }, { k: 'Discounts given', v: d.sales.discount },
        { k: 'All money customers owe you now', v: d.owed_total },
      ]),
      { heading: 'Money received', columns: [{ header: 'How', value: r => r.name }, { header: 'Amount', value: r => r.amount, money: true, total: true }], rows: d.money_in.methods },
      ...(d.tills.length ? [{ heading: 'Tills', rows: d.tills, columns: [
        { header: 'Who', value: (t: any) => t.who ?? '' }, { header: 'Opened', value: (t: any) => clock(t.opened_at) },
        { header: 'Closed', value: (t: any) => (t.closed_at ? clock(t.closed_at) : 'Still open') },
        { header: 'Cash expected', value: (t: any) => t.expected, money: true }, { header: 'Cash counted', value: (t: any) => t.counted, money: true },
        { header: 'Short or over', value: (t: any) => t.variance, money: true },
      ] }] : []),
      ...(d.staff.length ? [{ heading: 'Each staff member', rows: d.staff, columns: [
        { header: 'Name', value: (s: DayStaff) => s.name }, { header: 'Sales', value: (s: DayStaff) => s.sales_count, align: 'right' as const, total: true },
        { header: 'Sold', value: (s: DayStaff) => s.sales_total, money: true, total: true }, { header: 'Received', value: (s: DayStaff) => s.money_in, money: true, total: true },
        { header: 'On credit', value: (s: DayStaff) => s.credit, money: true, total: true }, { header: 'Till', value: (s: DayStaff) => s.variance, money: true },
      ] }] : []),
      ...(d.expenses.list.length ? [{ heading: 'Expenses', rows: d.expenses.list, columns: [
        { header: 'What', value: (e: any) => e.what }, { header: 'Recorded by', value: (e: any) => e.who ?? '' }, { header: 'Amount', value: (e: any) => e.amount, money: true, total: true }] }] : []),
      ...(d.voids.length ? [{ heading: 'Cancelled sales', rows: d.voids, columns: [
        { header: 'Invoice', value: (v: any) => v.doc_no ?? '' }, { header: 'Cancelled by', value: (v: any) => v.who ?? '' }, { header: 'Amount', value: (v: any) => v.total, money: true, total: true }] }] : []),
      ...(d.top.length ? [{ heading: 'Best sellers', rows: d.top, columns: [
        { header: 'Product', value: (t: any) => t.name }, { header: 'Quantity', value: (t: any) => Number(t.qty), align: 'right' as const }, { header: 'Sold', value: (t: any) => t.amount, money: true }] }] : []),
    ],
    notes: [d.low_count ? `${d.low_count} product${d.low_count === 1 ? ' is' : 's are'} running low or finished.` : 'Nothing is running low.'],
  };
}

/** What one person did, as label and figure. Zero lines are left out, apart from sales and money. */
export function staffLines(s: DayStaff): { label: string; value: number; count?: number; money: boolean; bad?: boolean }[] {
  return [
    { label: 'Sales made', value: s.sales_total, count: s.sales_count, money: true },
    { label: 'Money received', value: s.money_in, money: true },
    { label: 'Cash', value: s.cash, money: true }, { label: 'Transfer', value: s.transfer, money: true }, { label: 'Card', value: s.card, money: true },
    { label: 'Deposits taken', value: s.deposits, money: true },
    { label: 'Sold on credit', value: s.credit, money: true }, { label: 'Discounts given', value: s.discount, money: true },
    { label: 'Goods returned', value: s.returns, count: s.returns_count, money: true, bad: true }, { label: 'Money given back', value: s.refunds, money: true, bad: true },
    { label: 'Sales cancelled', value: s.voids, count: s.voids_count, money: true, bad: true },
    { label: 'Expenses recorded', value: s.expenses, money: true }, { label: 'Stock taken off by hand, at cost', value: s.stock_removed, money: true, bad: true },
    { label: 'Sales made offline', value: s.offline_count, money: false },
  ].filter((l, i) => i < 2 || Number(l.value) !== 0);
}

export function staffDoc(d: DailyReportData, s: DayStaff, business: string | undefined, where: string): ExportDoc {
  const tills = d.tills.filter(t => t.who_id === s.id);
  return {
    name: `daily-report-${s.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${d.day}`, title: `${s.name}: daily report`, business,
    subtitle: [longDay(d.day), where, ROLE_WORD[s.role ?? ''] ?? ''].filter(Boolean).join(', '),
    tables: [
      two('What they did', staffLines(s).filter(l => l.money).map(l => ({ k: l.count ? `${l.label} (${l.count})` : l.label, v: Number(l.value) }))),
      ...(tills.length ? [{ heading: 'Their till', rows: tills, columns: [
        { header: 'Opened', value: (t: any) => clock(t.opened_at) }, { header: 'Closed', value: (t: any) => (t.closed_at ? clock(t.closed_at) : 'Still open') },
        { header: 'Cash expected', value: (t: any) => t.expected, money: true }, { header: 'Cash counted', value: (t: any) => t.counted, money: true },
        { header: 'Short or over', value: (t: any) => t.variance, money: true }] }] : []),
    ],
    notes: [
      ...(s.first_sale && s.last_sale ? [`First sale at ${clock(s.first_sale)}, last at ${clock(s.last_sale)}.`] : ['No sales made.']),
      ...(s.offline_count ? [`${s.offline_count} of their sales were made without internet.`] : []),
    ],
  };
}
