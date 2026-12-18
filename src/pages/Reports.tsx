import React, { useEffect, useState } from 'react';
import { Link, Navigate, useParams } from 'react-router-dom';
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, } from 'recharts';
import { Download, MessageCircle, ArrowLeft, Check, FileSpreadsheet, FileText } from 'lucide-react';
import { sales as salesApi, expenses as expensesApi, finishedGoods as goodsApi, customers as customersApi,
         purchases as purchasesApi, suppliers as suppliersApi, reports as reportsApi, returns as returnsApi, pricing, lookups, stock,
         StockCostRow, money as moneyApi, CashFlow, BalanceSheet } from '../lib/api';
import { CATEGORY_LABEL, naira } from '../lib/money';
import { AGING, agingKey, AgingKey, todayIso } from '../lib/debts';
import { hasFeature } from '../lib/features';
import { useBranches } from '../lib/useBranches';
import { qtyByProduct } from '../lib/branchStock';
import { paymentsBySale, paidByLabel, paidByDetail, methodTotals, matchesMethod, NOT_PAID, OWED, MethodPart } from '../lib/paidBy';
import { useQuery } from '../lib/hooks';
import { useAuth } from '../lib/AuthContext';
import { useToast } from '../lib/ToastContext';
import { whatsappLink, paymentRequestMessage } from '../lib/whatsapp';
import { Loading, ErrorState } from '../components/DataStates';
import DataTable, { Column } from '../components/DataTable';
import { exportReport, exportPack, ExportColumn, ExportDoc } from '../lib/exporters';
import PlanLock from '../components/PlanLock';
import ReportsHome from './ReportsHome';
import { reportById, ReportId } from './reportCatalog';
import './ReportsHome.scss';
import { isRetail, label } from '../retail';
import './Reports.scss';
import { prettyDate } from '../lib/invoice';

const fmt = (n: number) => (Number(n) < 0 ? '-' : '') + '₦' + Math.abs(n || 0).toLocaleString(undefined, { maximumFractionDigits: 0 });
const shortNaira = (v: number) => {
  const a = Math.abs(v);
  return '₦' + (a >= 1e9 ? `${+(v / 1e9).toFixed(1)}b` : a >= 1e6 ? `${+(v / 1e6).toFixed(1)}m` : a >= 1e3 ? `${Math.round(v / 1e3)}k` : Math.round(v));
};
const lateOf = (a: Record<string, number>) => Object.entries(a).reduce((t, [k, v]) => t + (k === 'current' ? 0 : v), 0);

type Tab = ReportId;

// /reports is the list of reports; /reports/:kind is one report (0064).
export default function Reports() {
  const { kind } = useParams();
  const { tenant } = useAuth();
  if (!kind) return <ReportsHome />;
  const def = reportById(kind);
  if (!def || (def.vatOnly && !tenant?.vat_enabled) || (def.tiersOnly && !hasFeature(tenant, 'price_tiers'))) return <Navigate to="/reports" replace />;
  return <ReportView tab={def.id} />;
}

function ReportView({ tab }: { tab: Tab }) {
  const { tenant } = useAuth();
  const toast = useToast();
  const retail = isRetail(tenant);
  const tiersEnabled = hasFeature(tenant, 'price_tiers');
  const def = reportById(tab)!;
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  // Periods are picked by name; the two date boxes only show on request.
  const [customDates, setCustomDates] = useState(false);
  const [presetId, setPresetId] = useState('');
  // '' = every branch. Only offered to multi-branch companies.
  const [branch, setBranch] = useState('');
  // How the Sales tab's trend chart buckets rows — From/To only narrows
  // which rows are included, this decides how they're grouped.
  const [period, setPeriod] = useState<'day' | 'month' | 'year'>('month');
  // Sales report: show only sales paid a certain way ('' = all).
  const [payFilter, setPayFilter] = useState('');
  const { multi, active, nameOf } = useBranches();
  // The accountant pack covers the whole business, last month unless changed.
  useEffect(() => {
    if (tab !== 'accountant') return;
    setBranch('');
    if (!from && !to) { const [pf, pt] = PRESETS[1].range(); setFrom(pf); setTo(pt); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);

  const salesQ = useQuery(() => salesApi.list(), []);
  const expQ = useQuery(() => expensesApi.list(), []);
  const goodsQ = useQuery(() => goodsApi.list(), []);
  const custQ = useQuery(() => customersApi.list(), []);
  const expTypesQ = useQuery(() => lookups.expenseTypes(), []);
  const payTypesQ = useQuery(() => lookups.paymentTypes(), []);
  // How each sale was paid. Best-effort: if it can't load, the report still works.
  const salePayQ = useQuery(() => salesApi.payments().catch(() => []), []);
  const purchQ = useQuery(() => purchasesApi.list(), []);
  const suppQ = useQuery(() => suppliersApi.list(), []);
  // Aggregated server-side, so it re-runs when the date range changes.
  const prodProfitQ = useQuery(() => reportsApi.productProfitability(from, to, branch || null), [from, to, branch]);
  // Netted by the return's OWN date (migration 0023), so this can differ
  // from what the Sales tab shows for the same range.
  const returnsQ = useQuery(() => returnsApi.byProduct(from, to, branch || null), [from, to, branch]);
  // Returns are taken off on the day they happened (0055), like the
  // dashboard, so a return in October doesn't rewrite September.
  const returnTotalsQ = useQuery(() => returnsApi.totalsByDay(from, to, branch || null), [from, to, branch]);
  const discountsQ = useQuery(() => tiersEnabled ? pricing.discountReport(from, to, branch || null) : Promise.resolve([]), [from, to, branch, tiersEnabled]);
  // Per-branch quantities for the Stock tab when a branch is chosen.
  const levelsQ = useQuery(() => stock.levels(null), []);
  // Stock losses, till short/over and store credit owed (0060).
  const extrasQ = useQuery(() => reportsApi.extras(from, to, branch || null).catch(() => null), [from, to, branch]);
  // Money that actually moved, by account and by kind (0061).
  const cashQ = useQuery<CashFlow | null>(() => moneyApi.cashFlow(from || null, to || null).catch(() => null), [from, to]);
  // What the business owns and owes right now (0063).
  const bsQ = useQuery<BalanceSheet | null>(() => reportsApi.balanceSheet().catch(() => null), []);
  // What stock on hand cost, per item (0060).
  const stockCostQ = useQuery(() => reportsApi.stockValue(branch || null).catch(() => [] as StockCostRow[]), [branch]);

  const loading = salesQ.loading || expQ.loading || goodsQ.loading || returnTotalsQ.loading;
  const error = salesQ.error || expQ.error || goodsQ.error || returnTotalsQ.error;

  const inRange = (d: string | null) => {
    if (!d) return true;
    if (from && d < from) return false;
    if (to && d > to) return false;
    return true;
  };

  const inBranch = (b: string | null | undefined) => !branch || b === branch;

  // Voided sales are excluded from every report.
  const sales = (salesQ.data ?? []).filter(s => !s.voided && inRange(s.transaction_date) && inBranch(s.branch_id));
  // How each sale was paid (cash, transfer, POS, or several), from its payments.
  const methodName = (id: string | null) => (payTypesQ.data ?? []).find(p => p.id === id)?.name ?? 'Other';
  const paidBy = React.useMemo(() => paymentsBySale(salePayQ.data ?? [], methodName),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [salePayQ.data, payTypesQ.data]);
  const payTotals = methodTotals(sales, paidBy);
  const salesShown = payFilter ? sales.filter(s => matchesMethod(paidBy.get(s.id), payFilter, s.balance)) : sales;
  // Voided expenses never count (0060).
  const expenses = (expQ.data ?? []).filter(e => !e.voided && inRange(e.expense_date) && inBranch(e.branch_id));
  // Debts are "as of" the To date: every unpaid invoice up to then, however
  // old. A From date must not hide a customer who has owed since August.
  const upTo = (d: string | null) => !d || !to || d <= to;
  const salesOwing = (salesQ.data ?? []).filter(s => !s.voided && s.balance > 0 && upTo(s.transaction_date) && inBranch(s.branch_id));
  // With a branch chosen, stock is what THAT branch holds, not the company total.
  const branchQty = qtyByProduct((levelsQ.data ?? []).filter(l => l.product_kind === 'finished_good'), branch);
  const goods = (goodsQ.data ?? []).map(g => branch ? { ...g, qty_balance: branchQty.get(g.id) ?? 0 } : g);

  // Revenue is before VAT: VAT is the government's money, and gross
  // profit (which the engine already works out without VAT) has to equal
  // revenue minus cost of goods on the P&L.
  const returnDays = returnTotalsQ.data ?? [];
  const exVat = (t: { total_amount: number; vat_amount?: number | null }) => (t.total_amount || 0) - (t.vat_amount || 0);
  const grossSales = sales.reduce((s, t) => s + exVat(t), 0);
  const returnsExVat = returnDays.reduce((s, r) => s + Number(r.subtotal || 0), 0);
  const totalSales = grossSales - returnsExVat;
  const totalCogs = sales.reduce((s, t) => s + (t.cogs || 0), 0)
    - returnDays.reduce((s, r) => s + Number(r.cogs_reversed || 0), 0);
  const grossProfit = totalSales - totalCogs;
  const vatCollected = sales.reduce((s, t) => s + (t.vat_amount || 0), 0)
    - returnDays.reduce((s, r) => s + Number(r.vat_amount || 0), 0);
  const totalOutstanding = salesOwing.reduce((s, t) => s + (t.balance || 0), 0);
  // VAT you can claim back on a receipt isn't a cost.
  const expenseCost = (e: { amount: number; vat_amount?: number }) => (e.amount || 0) - Number(e.vat_amount || 0);
  const totalExpenses = expenses.reduce((s, e) => s + expenseCost(e), 0);
  const extras = extrasQ.data;
  const stockLoss = Number(extras?.stock_loss || 0);
  // Positive = the tills came up short overall.
  const tillShort = Number(extras?.till_short || 0) - Number(extras?.till_over || 0);
  const badDebts = Number(extras?.bad_debts || 0);
  const netProfit = grossProfit - totalExpenses - stockLoss - tillShort - badDebts;
  const costRows = stockCostQ.data ?? [];
  const costOf = new Map(costRows.filter(r => r.product_kind === 'finished_good').map(r => [r.product_id, Number(r.value_at_cost || 0)]));
  const stockValue = goods.reduce((s, g) => s + (costOf.get(g.id) ?? 0), 0);
  const stockAtPrice = goods.reduce((s, g) => s + g.selling_price * Math.max(0, g.qty_balance), 0);
  const materialsAtCost = costRows.filter(r => r.product_kind === 'material').reduce((s, r) => s + Number(r.value_at_cost || 0), 0);

  // Sales vs expenses, bucketed by day, month or year — sorted on a
  // zero-padded ISO-shaped key so it's chronological regardless of how the
  // label itself is localized (a plain localized string like "22 Sep"
  // doesn't sort correctly, especially once a range crosses a year).
  const periodBucket = (dateStr: string): { key: string; label: string } => {
    const d = new Date(dateStr);
    if (period === 'day') {
      return { key: dateStr, label: d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' }) };
    }
    if (period === 'year') {
      const y = String(d.getFullYear());
      return { key: y, label: y };
    }
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    return { key, label: d.toLocaleDateString('en-US', { month: 'short', year: '2-digit' }) };
  };
  const periodMap: Record<string, { label: string; sales: number; expenses: number }> = {};
  sales.forEach(s => {
    if (!s.transaction_date) return;
    const { key, label } = periodBucket(s.transaction_date);
    periodMap[key] = periodMap[key] || { label, sales: 0, expenses: 0 };
    periodMap[key].sales += exVat(s);
  });
  returnDays.forEach(r => {
    const { key, label } = periodBucket(r.return_date);
    periodMap[key] = periodMap[key] || { label, sales: 0, expenses: 0 };
    periodMap[key].sales -= Number(r.subtotal || 0);
  });
  expenses.forEach(e => {
    if (!e.expense_date) return;
    const { key, label } = periodBucket(e.expense_date);
    periodMap[key] = periodMap[key] || { label, sales: 0, expenses: 0 };
    periodMap[key].expenses += expenseCost(e);
  });
  const monthlySales = Object.entries(periodMap)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, v]) => ({ month: v.label, sales: v.sales, expenses: v.expenses }));

  // Expense by type
  const typeName = (id: string | null) => expTypesQ.data?.find(t => t.id === id)?.name ?? 'Other';
  const expTypeMap: Record<string, number> = {};
  expenses.forEach(e => { const n = typeName(e.expense_type_id); expTypeMap[n] = (expTypeMap[n] || 0) + expenseCost(e); });
  const expenseByType = Object.entries(expTypeMap).map(([name, value]) => ({ name, value }));
  const expenseBars = [...expenseByType].sort((a, b) => b.value - a.value);

  // Debtors: customers with outstanding balances
  const custName = (id: string | null) => {
    const c = custQ.data?.find(x => x.id === id);
    return c ? `${c.first_name ?? ''} ${c.last_name ?? ''}`.trim() || c.company_store || 'Unknown' : 'Walk-in';
  };
  // How late each debt is, on the To date (0062). An invoice without a due
  // date was due the day it was made.
  const asOf = to || todayIso();
  const emptyAging = () => Object.fromEntries(AGING.map(b => [b.key, 0])) as Record<AgingKey, number>;
  type Debtor = { id: string | null; name: string; phone: string | null; total: number; paid: number; balance: number; count: number; aging: Record<AgingKey, number> };
  const debtorMap: Record<string, Debtor> = {};
  const debtAging = emptyAging();
  salesOwing.forEach(s => {
    const key = s.customer_id ?? 'walkin';
    const phone = custQ.data?.find(c => c.id === s.customer_id)?.phone ?? null;
    debtorMap[key] = debtorMap[key] || { id: s.customer_id, name: custName(s.customer_id), phone, total: 0, paid: 0, balance: 0, count: 0, aging: emptyAging() };
    const bucket = agingKey(s.due_date ?? s.transaction_date, asOf);
    debtorMap[key].aging[bucket] += s.balance;
    debtAging[bucket] += s.balance;
    debtorMap[key].total += s.total_amount + Number(s.opening_amount || 0);
    debtorMap[key].paid += s.amount_paid;
    debtorMap[key].balance += s.balance;
    debtorMap[key].count += 1;
  });
  const debtors = Object.values(debtorMap).sort((a, b) => b.balance - a.balance);

  // Creditors: suppliers we still owe. Same shape as debtors, other direction.
  const suppName = (id: string | null) => {
    const x = suppQ.data?.find(v => v.id === id);
    return x ? `${x.first_name ?? ''} ${x.last_name ?? ''}`.trim() || x.company_store || 'Unknown' : 'No supplier';
  };
  const purchases = (purchQ.data ?? []).filter(pu => !pu.voided && inRange(pu.purchase_date) && inBranch(pu.branch_id));
  const purchasesOwing = (purchQ.data ?? []).filter(pu => !pu.voided && pu.balance > 0 && upTo(pu.purchase_date) && inBranch(pu.branch_id));
  type Creditor = { key: string; name: string; total: number; paid: number; balance: number; count: number; aging: Record<AgingKey, number> };
  const creditorMap: Record<string, Creditor> = {};
  const billAging = emptyAging();
  purchasesOwing.forEach(pu => {
    const key = pu.supplier_id ?? 'none';
    creditorMap[key] = creditorMap[key] || { key, name: suppName(pu.supplier_id), total: 0, paid: 0, balance: 0, count: 0, aging: emptyAging() };
    const bucket = agingKey(pu.due_date ?? pu.purchase_date, asOf);
    creditorMap[key].aging[bucket] += pu.balance;
    billAging[bucket] += pu.balance;
    creditorMap[key].total += pu.total_amount + Number(pu.opening_amount || 0);
    creditorMap[key].paid += pu.total_paid;
    creditorMap[key].balance += pu.balance;
    creditorMap[key].count += 1;
  });
  const creditors = Object.values(creditorMap).sort((a, b) => b.balance - a.balance);
  const totalOwed = creditors.reduce((sum, c) => sum + c.balance, 0);

  const asOfLabel = to ? `up to ${prettyDate(to)}` : 'up to today';

  // VAT by month: charged on sales (less returns) against VAT paid to
  // suppliers and on expenses that can be claimed back.
  const vatMonths: Record<string, { month: string; sales: number; purchases: number; expenses: number }> = {};
  const vatRow = (d: string) => {
    const k = d.slice(0, 7);
    return (vatMonths[k] = vatMonths[k] || { month: k, sales: 0, purchases: 0, expenses: 0 });
  };
  sales.forEach(t => { if (t.transaction_date && t.vat_amount) vatRow(t.transaction_date).sales += Number(t.vat_amount); });
  returnDays.forEach(r => { if (Number(r.vat_amount || 0)) vatRow(r.return_date).sales -= Number(r.vat_amount); });
  purchases.forEach(pu => { if (Number(pu.vat_amount || 0)) vatRow(pu.purchase_date).purchases += Number(pu.vat_amount); });
  expenses.forEach(e => { if (Number(e.vat_amount || 0)) vatRow(e.expense_date).expenses += Number(e.vat_amount); });
  const vatRows = Object.values(vatMonths).sort((a, b) => b.month.localeCompare(a.month))
    .map(r => ({ ...r, due: r.sales - r.purchases - r.expenses }));
  const vatDueTotal = vatRows.reduce((s, r) => s + r.due, 0);
  const monthName = (m: string) => new Date(m + '-01T00:00:00').toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });

  const cash = cashQ.data;
  const cashCats = (cash?.categories ?? []).filter(c => c.category !== 'transfer');
  const cashIn = cashCats.filter(c => Number(c.money_in) > 0).map(c => ({ label: CATEGORY_LABEL[c.category] ?? c.category, value: Number(c.money_in) }))
    .sort((a, b) => b.value - a.value);
  const cashOut = cashCats.filter(c => Number(c.money_out) > 0).map(c => ({ label: CATEGORY_LABEL[c.category] ?? c.category, value: Number(c.money_out) }))
    .sort((a, b) => b.value - a.value);
  const cashInTotal = cashIn.reduce((s, r) => s + r.value, 0);
  const cashOutTotal = cashOut.reduce((s, r) => s + r.value, 0);
  const movedBetween = Number((cash?.categories ?? []).find(c => c.category === 'transfer')?.money_in || 0);
  const cashAccounts = (cash?.accounts ?? []).filter(a => a.is_active || Number(a.movements) > 0);
  const cashAccountCols: Column<any>[] = [
    { key: 'name', header: 'Account', value: r => r.name, render: r => <strong>{r.name}</strong> },
    { key: 'start', header: 'At the start', align: 'right', value: r => Number(r.start), render: r => naira(r.start) },
    { key: 'money_in', header: 'In', align: 'right', value: r => Number(r.money_in), render: r => naira(r.money_in) },
    { key: 'money_out', header: 'Out', align: 'right', value: r => Number(r.money_out), render: r => naira(r.money_out) },
    { key: 'closing', header: 'At the end', align: 'right', value: r => Number(r.closing), render: r => <strong>{naira(r.closing)}</strong> },
  ];

  const productProfit = prodProfitQ.data ?? [];
  const productRevenue = productProfit.reduce((sum, r) => sum + Number(r.total_revenue || 0), 0);
  const bestProduct = [...productProfit].sort((a, b) => Number(b.profit) - Number(a.profit))[0];
  const productProfitTotal = productProfit.reduce((sum, r) => sum + Number(r.profit || 0), 0);

  const remindDebtor = async (d: { id: string | null; name: string; phone: string | null; balance: number }) => {
    if (!hasFeature(tenant, 'debt_reminders')) {
      toast.info('WhatsApp debt reminders are on the Growth plan and above. Upgrade under Settings → Billing.');
      return;
    }
    const message = paymentRequestMessage({
      businessName: tenant?.name ?? 'us', customerName: d.name, total: d.balance, bank: tenant?.bank_details,
    });
    window.open(whatsappLink(d.phone, message), '_blank');
    if (d.id) await customersApi.markReminded(d.id);
  };

  // ---- Table column definitions (DataTable gives each one search, sort and paging) ----
  const salesCols: Column<any>[] = [
    { key: 'transaction_date', header: 'Date', value: r => r.transaction_date, render: (r: any) => <span className="nowrap">{prettyDate(r.transaction_date)}</span> },
    { key: 'customer', header: 'Customer', value: r => custName(r.customer_id) },
    { key: 'paid_by', header: 'Paid by', value: r => paidByLabel(paidBy.get(r.id)),
      render: r => <PaidBy parts={paidBy.get(r.id)} loading={salePayQ.loading} /> },
    ...(multi && !branch ? [{ key: 'branch', header: 'Branch', value: (r: any) => nameOf(r.branch_id) } as Column<any>] : []),
    { key: 'total_amount', header: 'Total', align: 'right', value: r => r.total_amount, render: r => <strong>{fmt(r.total_amount)}</strong> },
    { key: 'balance', header: 'Still owed', align: 'right', value: r => r.balance,
      render: r => r.balance > 0 ? <strong className="text-danger">{fmt(r.balance)}</strong> : <span className="rv-nil">{fmt(0)}</span> },
    { key: 'gross_profit', header: 'Profit', align: 'right', value: r => r.gross_profit,
      render: r => <span className={r.gross_profit < 0 ? 'text-danger' : undefined}>{fmt(r.gross_profit)}</span> },
  ];

  const expenseCols: Column<any>[] = [
    { key: 'expense_date', header: 'Date', value: r => r.expense_date, render: (r: any) => <span className="nowrap">{prettyDate(r.expense_date)}</span> },
    { key: 'type', header: 'Type', value: r => typeName(r.expense_type_id) },
    { key: 'description', header: 'Description', value: r => r.description ?? '' },
    { key: 'amount', header: 'Amount', align: 'right', value: r => r.amount, render: r => <strong>{fmt(r.amount)}</strong> },
  ];

  const stockCols: Column<any>[] = [
    { key: 'name', header: 'Product', value: r => r.name, render: r => <strong>{r.name}</strong> },
    { key: 'qty_balance', header: 'Qty', align: 'right', value: r => r.qty_balance, render: r => r.qty_balance.toLocaleString() },
    { key: 'cost_value', header: 'Value at cost', align: 'right', value: r => costOf.get(r.id) ?? 0,
      render: r => <strong>{fmt(costOf.get(r.id) ?? 0)}</strong> },
    { key: 'price_value', header: 'At selling price', align: 'right', value: r => r.selling_price * Math.max(0, r.qty_balance),
      render: r => fmt(r.selling_price * Math.max(0, r.qty_balance)) },
  ];

  const vatCols: Column<any>[] = [
    { key: 'month', header: 'Month', value: r => r.month, render: r => <strong>{monthName(r.month)}</strong> },
    { key: 'sales', header: 'VAT charged on sales', align: 'right', value: r => r.sales, render: r => fmt(r.sales) },
    { key: 'purchases', header: 'VAT paid to suppliers', align: 'right', value: r => r.purchases, render: r => fmt(r.purchases) },
    { key: 'expenses', header: 'VAT on expenses', align: 'right', value: r => r.expenses, render: r => fmt(r.expenses) },
    { key: 'due', header: 'VAT to pay', align: 'right', value: r => r.due,
      render: r => r.due < 0
        ? <strong className="text-success">{fmt(-r.due)} to claim back</strong>
        : <strong>{fmt(r.due)}</strong> },
  ];

  const AGING_SHORT: Record<AgingKey, string> = { current: 'Not due', d30: '1-30 days', d60: '31-60 days', d90: '61-90 days', over: 'Over 90 days' };
  const agingCols: Column<any>[] = AGING.map(b => ({
    key: b.key, header: AGING_SHORT[b.key], align: 'right' as const, value: (r: any) => r.aging[b.key],
    render: (r: any) => r.aging[b.key] > 0
      ? <span className={`aging-cell is-${b.key}`}>{fmt(r.aging[b.key])}</span>
      : <span className="rv-nil">-</span>,
  }));
  const debtorCols: Column<any>[] = [
    { key: 'name', header: 'Customer', value: r => r.name, render: r => <strong>{r.name}</strong> },
    { key: 'count', header: 'Invoices', align: 'right', value: r => r.count },
    ...agingCols,
    { key: 'balance', header: 'Owed', align: 'right', value: r => r.balance,
      render: r => <strong className="text-danger">{fmt(r.balance)}</strong> },
    { key: 'remind', header: '', sortable: false, align: 'right', value: () => '',
      render: r => (
        <button className="btn-secondary btn-sm" onClick={() => remindDebtor(r)} title="Send WhatsApp payment reminder">
          <MessageCircle size={14} /> Remind
        </button>
      ) },
  ];

  const creditorCols: Column<any>[] = [
    { key: 'name', header: 'Supplier', value: r => r.name, render: r => <strong>{r.name}</strong> },
    { key: 'count', header: 'Bills', align: 'right', value: r => r.count },
    ...agingCols,
    { key: 'balance', header: 'Owed', align: 'right', value: r => r.balance,
      render: r => <strong>{fmt(r.balance)}</strong> },
  ];

  const productCols: Column<any>[] = [
    { key: 'product_name', header: 'Product', value: r => r.product_name, render: r => <strong>{r.product_name}</strong> },
    { key: 'qty_sold', header: 'Qty sold', align: 'right', value: r => Number(r.qty_sold), render: r => Number(r.qty_sold).toLocaleString() },
    { key: 'total_revenue', header: 'Sold for', align: 'right', value: r => Number(r.total_revenue), render: r => fmt(Number(r.total_revenue)) },
    { key: 'total_cogs', header: 'Cost', align: 'right', value: r => Number(r.total_cogs), render: r => fmt(Number(r.total_cogs)) },
    { key: 'profit', header: 'Profit', align: 'right', value: r => Number(r.profit),
      render: r => <strong className={Number(r.profit) < 0 ? 'text-danger' : undefined}>{fmt(Number(r.profit))}</strong> },
    { key: 'margin_pct', header: 'Margin', align: 'right', value: r => Number(r.margin_pct),
      render: r => <span className={Number(r.margin_pct) >= 20 ? 'badge-success' : Number(r.margin_pct) > 0 ? 'badge-warning' : 'badge-danger'}>
        {Number(r.margin_pct).toFixed(1)}%
      </span> },
  ];

  const returnsData = returnsQ.data ?? [];
  const returnedValue = returnsData.reduce((s, r) => s + Number(r.value_returned || 0), 0);
  const returnedLoss = returnsData.reduce((s, r) => s + Number(r.loss_value || 0), 0);
  const returnCols: Column<any>[] = [
    { key: 'product_name', header: 'Product', value: r => r.product_name, render: r => <strong>{r.product_name}</strong> },
    { key: 'qty_returned', header: 'Qty returned', align: 'right', value: r => Number(r.qty_returned), render: r => Number(r.qty_returned).toLocaleString() },
    { key: 'value_returned', header: 'Value', align: 'right', value: r => Number(r.value_returned), render: r => fmt(Number(r.value_returned)) },
    { key: 'resellable_qty', header: 'Back on the shelf', align: 'right', value: r => Number(r.resellable_qty), render: r => Number(r.resellable_qty).toLocaleString() },
    { key: 'loss_value', header: 'Thrown away', align: 'right', value: r => Number(r.loss_value),
      render: r => Number(r.loss_value) > 0 ? <strong className="text-danger">{fmt(Number(r.loss_value))}</strong> : <span className="rv-nil">{fmt(0)}</span> },
  ];

  const discountsData = discountsQ.data ?? [];
  const discountedValue = discountsData.reduce((s, r) => s + Number(r.discount_value || 0), 0);
  const discountCols: Column<any>[] = [
    { key: 'reason', header: 'Reason', value: r => r.reason, render: r => <strong>{r.reason}</strong> },
    { key: 'line_count', header: 'Times', align: 'right', value: r => Number(r.line_count), render: r => Number(r.line_count).toLocaleString() },
    { key: 'qty', header: 'Qty', align: 'right', value: r => Number(r.qty), render: r => Number(r.qty).toLocaleString() },
    { key: 'discount_value', header: 'Given away', align: 'right', value: r => Number(r.discount_value),
      render: r => <strong>{fmt(Number(r.discount_value))}</strong> },
  ];

  // ---- Exports per tab ----
  // Each export carries the business name, the dates and branch it covers,
  // the same breakdown as the screen, and a Total row (lib/exporters).
  const prettyDay = (d: string) => new Date(d + 'T00:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  const periodText = from || to
    ? `${from ? prettyDay(from) : 'The start'} to ${to ? prettyDay(to) : 'today'}`
    : 'All dates';
  const branchText = branch ? nameOf(branch) : (multi ? 'All branches' : '');
  const subtitle = [periodText, branchText].filter(Boolean).join(' · ');
  const asOfText = [`Unpaid ${to ? `as of ${prettyDay(to)}` : 'today'}, however old`, branchText].filter(Boolean).join(' · ');
  const STATUS: Record<string, string> = { full: 'Paid', part: 'Part paid', unpaid: 'Unpaid' };
  const payTypeName = (id: string | null) => payTypesQ.data?.find(t => t.id === id)?.name ?? '';
  const M = (header: string, value: (r: any) => any, total = true): ExportColumn<any> => ({ header, value, money: true, total });

  // Balance sheet: owns, owes, and the owner's share (the difference).
  const bs = bsQ.data;
  type BsRow = { label: string; value: number; note?: string; indent?: boolean; sub?: boolean };
  const bsOwns: BsRow[] = bs ? [
    ...bs.accounts.map(a => ({ label: a.name, value: Number(a.balance), note: a.checked_to ? `Checked against the bank to ${prettyDay(a.checked_to)}` : undefined, indent: true })),
    { label: 'Cash and bank', value: Number(bs.cash_total), sub: true },
    { label: 'Stock, at what it cost you', value: Number(bs.stock) },
    { label: `Customers owe you${bs.debtor_count ? ` (${bs.debtor_count})` : ''}`, value: Number(bs.debtors) },
    ...(Number(bs.vat_net) < 0 ? [{ label: 'VAT to claim back', value: -Number(bs.vat_net) }] : []),
  ] : [];
  const bsOwnsTotal = bs ? Number(bs.cash_total) + Number(bs.stock) + Number(bs.debtors) + Math.max(0, -Number(bs.vat_net)) : 0;
  const bsOwes = bs ? [
    { label: `You owe suppliers${bs.creditor_count ? ` (${bs.creditor_count})` : ''}`, value: Number(bs.creditors) },
    ...(Number(bs.vat_net) > 0 ? [{ label: 'VAT owed to the tax office', value: Number(bs.vat_net) }] : []),
    { label: 'Store credit customers can spend', value: Number(bs.store_credit) },
    ...(Number(bs.deposits || 0) > 0 ? [{ label: 'Deposits from customers who have not collected', value: Number(bs.deposits) }] : []),
    { label: 'Loans still to pay back', value: Number(bs.loans) },
  ] : [];
  const bsOwesTotal = bsOwes.reduce((s, r) => s + r.value, 0);
  const bsEquity = bsOwnsTotal - bsOwesTotal;
  const bsOwnerNet = bs ? Number(bs.owner_in) - Number(bs.owner_out) : 0;

  const buildDoc = (t: Tab): ExportDoc => {
    const base = { business: tenant?.name ?? undefined, subtitle };
    let docSpec: ExportDoc;

    if (t === 'pnl') {
      const lines = [
        ...(returnsExVat !== 0 ? [
          { item: 'Sales (before VAT)', amount: grossSales },
          { item: 'Less returns', amount: -returnsExVat },
        ] : []),
        { item: 'Revenue', amount: totalSales, strong: true },
        { item: 'Cost of goods sold', amount: -totalCogs },
        { item: 'Gross profit', amount: grossProfit, strong: true },
        ...[...expenseByType].sort((a, b) => b.value - a.value).map(e => ({ item: `Expenses: ${e.name}`, amount: -e.value })),
        { item: 'Total expenses', amount: -totalExpenses, strong: true },
        ...(stockLoss !== 0 ? [{ item: 'Stock written off or lost (at cost)', amount: -stockLoss }] : []),
        ...(tillShort !== 0 ? [{ item: tillShort > 0 ? 'Till cash short' : 'Till cash over', amount: -tillShort }] : []),
        ...(badDebts !== 0 ? [{ item: 'Bad debts written off', amount: -badDebts }] : []),
        { item: 'Net profit', amount: netProfit, strong: true },
      ];
      docSpec = { ...base, name: 'profit-and-loss', title: 'Profit & Loss',
        // A statement, not a list: subtotals are lines of their own, so no Total row.
        tables: [{ columns: [{ header: '', value: r => r.item }, M('Amount', r => r.amount, false)], rows: lines, strong: (r: any) => !!r.strong }],
        notes: [
          'Amounts in brackets reduce profit.',
          ...(vatCollected !== 0 ? [`VAT collected in this period: ₦${vatCollected.toLocaleString('en-NG', { maximumFractionDigits: 2 })}. It is owed to the tax office, so it is not counted as revenue.`] : []),
        ] };
    } else if (t === 'cashflow') {
      docSpec = { ...base, name: 'cash-flow', title: 'Cash flow', tables: [
        { heading: 'Money in', columns: [{ header: 'Kind', value: r => r.label }, M('Amount', r => r.value)], rows: cashIn, totalLabel: 'Total money in' },
        { heading: 'Money out', columns: [{ header: 'Kind', value: r => r.label }, M('Amount', r => r.value)], rows: cashOut, totalLabel: 'Total money out' },
        { heading: 'By account', columns: [
            { header: 'Account', value: r => r.name },
            M('At the start', r => Number(r.start)), M('In', r => Number(r.money_in)), M('Out', r => Number(r.money_out)), M('At the end', r => Number(r.closing)),
          ], rows: cashAccounts },
      ], notes: [
        `Net change: ₦${(cashInTotal - cashOutTotal).toLocaleString('en-NG', { maximumFractionDigits: 2 })} (money in less money out).`,
        ...(movedBetween > 0 ? [`₦${movedBetween.toLocaleString('en-NG', { maximumFractionDigits: 2 })} was moved between your own accounts. It is shown in each account but left out of money in and money out.`] : []),
      ] };
    } else if (t === 'balance') {
      const row = (label: string, value: number, strong = false) => ({ label, value, strong });
      docSpec = { ...base, subtitle: `As of ${prettyDay(bs?.as_of ?? todayIso())}, whole business`, name: 'balance-sheet', title: 'Balance sheet', tables: [
        { heading: 'What the business owns', columns: [{ header: '', value: r => r.label }, M('Amount', r => r.value, false)],
          rows: [...bsOwns.map(r => row(r.indent ? `   ${r.label}` : r.label, r.value, !!r.sub)), row('Total owned', bsOwnsTotal, true)], strong: (r: any) => r.strong },
        { heading: 'What the business owes', columns: [{ header: '', value: r => r.label }, M('Amount', r => r.value, false)],
          rows: [...bsOwes.map(r => row(r.label, r.value)), row('Total owed', bsOwesTotal, true)], strong: (r: any) => r.strong },
        { heading: 'The owner\'s share', columns: [{ header: '', value: r => r.label }, M('Amount', r => r.value, false)],
          rows: [
            row('Money the owner put in, less what they took out', bsOwnerNet),
            row('Profit kept in the business, and starting balances', bsEquity - bsOwnerNet),
            row('Owner\'s share (owned less owed)', bsEquity, true),
          ], strong: (r: any) => r.strong },
      ], notes: [
        'This is a snapshot of right now. The date and branch filters don\'t change it.',
        'Stock is counted at what it cost you, not what it sells for.',
      ] };
    } else if (t === 'sales') {
      docSpec = { ...base, name: 'sales-report', title: 'Sales', tables: [{ columns: [
        { header: 'Invoice', value: r => r.doc_no ?? '' },
        { header: 'Date', value: r => r.transaction_date },
        { header: 'Customer', value: r => custName(r.customer_id) },
        ...(multi && !branch ? [{ header: 'Branch', value: (r: any) => nameOf(r.branch_id) } as ExportColumn<any>] : []),
        { header: 'Paid by', value: r => paidByDetail(paidBy.get(r.id), fmt) },
        M('Before VAT', r => exVat(r)), M('VAT', r => Number(r.vat_amount || 0)), M('Total', r => r.total_amount),
        M('Paid', r => r.amount_paid), M('Balance', r => r.balance), M('Cost of goods', r => r.cogs), M('Profit', r => r.gross_profit),
        { header: 'Status', value: r => STATUS[r.payment_status] ?? r.payment_status },
      ], rows: salesShown }, {
        heading: 'How these sales were paid',
        columns: [{ header: 'Method', value: r => r.name }, { header: 'Sales', value: r => r.sales, align: 'right' }, M('Amount', r => r.amount, false)],
        rows: [...payTotals.methods, ...(payTotals.owed > 0 ? [{ name: 'Still owed', sales: payTotals.owedSales, amount: payTotals.owed }] : [])],
      }],
      notes: returnsExVat !== 0 ? [`Returns in this period took ₦${returnsExVat.toLocaleString('en-NG', { maximumFractionDigits: 2 })} (before VAT) off sales. See the Returns report.`] : undefined };
    } else if (t === 'expenses') {
      const byType = Object.values(expenses.reduce<Record<string, { name: string; count: number; amount: number; vat: number }>>((m, e) => {
        const n = typeName(e.expense_type_id);
        m[n] = m[n] || { name: n, count: 0, amount: 0, vat: 0 };
        m[n].count += 1; m[n].amount += Number(e.amount || 0); m[n].vat += Number(e.vat_amount || 0);
        return m;
      }, {})).sort((a, b) => b.amount - a.amount);
      docSpec = { ...base, name: 'expenses-report', title: 'Expenses', tables: [
        { heading: 'By type', columns: [
            { header: 'Type', value: r => r.name }, { header: 'Count', value: r => r.count, total: true, align: 'right' },
            M('Amount', r => r.amount), M('VAT included', r => r.vat), M('Cost (without VAT)', r => r.amount - r.vat),
          ], rows: byType },
        { heading: 'Every expense', columns: [
            { header: 'Date', value: r => r.expense_date }, { header: 'Type', value: r => typeName(r.expense_type_id) },
            { header: 'Description', value: r => r.description ?? '' },
            ...(multi && !branch ? [{ header: 'Branch', value: (r: any) => nameOf(r.branch_id) } as ExportColumn<any>] : []),
            { header: 'Paid by', value: r => payTypeName(r.payment_type_id) },
            M('Amount', r => r.amount), M('VAT included', r => Number(r.vat_amount || 0)),
          ], rows: expenses },
      ], notes: ['Voided expenses are left out.'] };
    } else if (t === 'stock') {
      const materials = (levelsQ.data ?? []).filter(l => l.product_kind === 'material' && (!branch || l.branch_id === branch));
      const matRows = Object.values(materials.reduce<Record<string, { id: string; name: string; unit: string | null; qty: number }>>((m, l) => {
        m[l.product_id] = m[l.product_id] || { id: l.product_id, name: l.name, unit: l.unit, qty: 0 };
        m[l.product_id].qty += Number(l.qty || 0);
        return m;
      }, {})).filter(r => r.qty !== 0);
      const matCost = new Map(costRows.filter(r => r.product_kind === 'material').map(r => [r.product_id, Number(r.value_at_cost || 0)]));
      docSpec = { ...base, subtitle: [`On hand ${prettyDay(new Date().toISOString().slice(0, 10))}`, branchText].filter(Boolean).join(' · '),
        name: 'stock-report', title: 'Stock value', tables: [
        { heading: label(retail, 'Finished goods', 'Products'), columns: [
            { header: 'Product', value: r => r.name }, { header: 'Qty', value: r => r.qty_balance, align: 'right' },
            M('Value at cost', r => costOf.get(r.id) ?? 0), M('Selling price', r => r.selling_price, false),
            M('At selling price', r => r.selling_price * Math.max(0, r.qty_balance)),
          ], rows: goods },
        ...(matRows.length ? [{ heading: 'Raw materials', columns: [
            { header: 'Material', value: (r: any) => r.name }, { header: 'Qty', value: (r: any) => r.qty, align: 'right' as const },
            { header: 'Unit', value: (r: any) => r.unit ?? '' }, M('Value at cost', (r: any) => matCost.get(r.id) ?? 0),
          ], rows: matRows }] : []),
      ], notes: ['Value at cost is what the stock on hand cost you (first in, first out). That is the figure an accountant uses.'] };
    } else if (t === 'debtors') {
      docSpec = { ...base, subtitle: asOfText, name: 'debtors-report', title: 'Owed to you', tables: [{ columns: [
        { header: 'Customer', value: r => r.name }, { header: 'Phone', value: r => r.phone ?? '' },
        { header: 'Invoices', value: r => r.count, total: true, align: 'right' },
        M('Invoiced', r => r.total), M('Paid', r => r.paid),
        ...AGING.map(b => M(AGING_SHORT[b.key], (r: any) => r.aging[b.key])),
        M('Owed', r => r.balance),
      ], rows: debtors }],
      notes: Number(extras?.store_credit_owed || 0) > 0
        ? [`You also owe ${extras?.store_credit_customers} customer(s) ₦${Number(extras?.store_credit_owed).toLocaleString('en-NG', { maximumFractionDigits: 2 })} in store credit.`] : undefined };
    } else if (t === 'creditors') {
      docSpec = { ...base, subtitle: asOfText, name: 'creditors-report', title: 'You owe suppliers', tables: [{ columns: [
        { header: 'Supplier', value: r => r.name }, { header: 'Bills', value: r => r.count, total: true, align: 'right' },
        M('Billed', r => r.total), M('Paid', r => r.paid),
        ...AGING.map(b => M(AGING_SHORT[b.key], (r: any) => r.aging[b.key])),
        M('Owed', r => r.balance),
      ], rows: creditors }] };
    } else if (t === 'products') {
      docSpec = { ...base, name: 'product-profitability', title: 'Product profit', tables: [{ columns: [
        { header: 'Product', value: r => r.product_name }, { header: 'Qty sold', value: r => Number(r.qty_sold), align: 'right' },
        M('Revenue', r => Number(r.total_revenue)), M('Cost of goods', r => Number(r.total_cogs)), M('Gross profit', r => Number(r.profit)),
        { header: 'Margin %', value: r => r.margin_pct === null || r.margin_pct === undefined ? '' : Number(r.margin_pct), align: 'right' },
      ], rows: productProfit }],
      notes: productRevenue > 0 ? [`Overall margin: ${((productProfitTotal / productRevenue) * 100).toFixed(1)}%.`] : undefined };
    } else if (t === 'returns') {
      docSpec = { ...base, name: 'returns-report', title: 'Returns', tables: [{ columns: [
        { header: 'Product', value: r => r.product_name }, { header: 'Qty returned', value: r => Number(r.qty_returned), align: 'right' },
        { header: 'Put back for sale', value: r => Number(r.resellable_qty), align: 'right' },
        M('Value returned', r => Number(r.value_returned)), M('Written off', r => Number(r.loss_value)),
      ], rows: returnsData }] };
    } else if (t === 'vat') {
      docSpec = { ...base, name: 'vat-report', title: 'VAT', tables: [{ columns: [
        { header: 'Month', value: r => monthName(r.month) },
        M('VAT charged on sales', r => r.sales), M('VAT paid to suppliers', r => r.purchases), M('VAT on expenses', r => r.expenses), M('VAT to pay', r => r.due),
      ], rows: vatRows }],
      notes: ['A negative "VAT to pay" is VAT you can claim back.', ...(tenant?.tin ? [`TIN: ${tenant.tin}`] : [])] };
    } else {
      docSpec = { ...base, name: 'discounts-report', title: 'Discounts', tables: [{ columns: [
        { header: 'Reason', value: r => r.reason }, { header: 'Lines', value: r => r.line_count, total: true, align: 'right' },
        { header: 'Qty', value: r => r.qty, align: 'right' }, M('Discount given', r => r.discount_value),
      ], rows: discountsData }] };
    }

    return docSpec;
  };

  const doExport = async (kind: 'xlsx' | 'pdf') => {
    try {
      await exportReport(kind, buildDoc(tab));
    } catch {
      toast.error('Could not build the export file. Please try again.');
    }
  };

  // ---- Accountant pack (0064) ----
  const purchasesDoc = (): ExportDoc => ({
    business: tenant?.name ?? undefined, subtitle, name: 'purchases', title: 'Purchases',
    tables: [{ columns: [
      { header: 'Bill', value: r => r.doc_no ?? '' },
      { header: 'Date', value: r => r.purchase_date },
      { header: 'Supplier', value: r => suppName(r.supplier_id) },
      M('Total', r => r.total_amount), M('VAT', r => Number(r.vat_amount || 0)),
      M('Paid', r => r.total_paid), M('Balance', r => r.balance),
    ], rows: purchases }],
    notes: ['Voided purchases are left out.'],
  });
  const [packing, setPacking] = useState<'xlsx' | 'pdf' | null>(null);
  const downloadPack = async (kind: 'xlsx' | 'pdf') => {
    if (!from || !to) { toast.error('Choose the dates first.'); return; }
    setPacking(kind);
    try {
      const lines = await moneyApi.ledgerRange(from, to);
      const acctName = new Map((cash?.accounts ?? []).map(a => [a.id, a.name]));
      const movements: ExportDoc = {
        business: tenant?.name ?? undefined, subtitle, name: 'money-movements', title: 'Money movements',
        tables: [{ columns: [
          { header: 'Date', value: (r: any) => r.entry_date },
          { header: 'Account', value: (r: any) => acctName.get(r.account_id) ?? '' },
          { header: 'Kind', value: (r: any) => CATEGORY_LABEL[r.category] ?? r.category },
          { header: 'What', value: (r: any) => r.description ?? '' },
          M('In', (r: any) => (r.amount > 0 ? Number(r.amount) : 0)), M('Out', (r: any) => (r.amount < 0 ? -Number(r.amount) : 0)),
        ], rows: lines }],
        notes: ['Every naira in and out of each cash drawer, bank account and wallet. Money moved between your own accounts shows twice: out of one, into the other.'],
      };
      const parts: ExportDoc[] = [
        buildDoc('pnl'), buildDoc('balance'), buildDoc('cashflow'),
        ...(tenant?.vat_enabled || vatRows.length ? [buildDoc('vat')] : []),
        buildDoc('sales'), purchasesDoc(), buildDoc('expenses'),
        buildDoc('debtors'), buildDoc('creditors'), buildDoc('stock'), movements,
      ];
      const cover: ExportDoc = {
        business: tenant?.name ?? undefined, subtitle: periodText, name: 'cover', title: 'Accountant pack',
        tables: [
          { heading: 'The business', columns: [{ header: '', value: (r: any) => r.k }, { header: '', value: (r: any) => r.v }], rows: [
            { k: 'Name', v: tenant?.name ?? '' },
            ...(tenant?.tin ? [{ k: 'TIN', v: tenant.tin }] : []),
            { k: 'Period', v: periodText },
            { k: 'VAT registered', v: tenant?.vat_enabled ? `Yes, ${tenant?.vat_rate ?? ''}%` : 'No' },
          ] },
          { heading: 'What is in this file', columns: [{ header: 'Sheet', value: (r: any) => r.title }, { header: 'Covers', value: (r: any) => r.subtitle ?? '' }], rows: parts },
        ],
        notes: [
          'Revenue and costs are shown before VAT. VAT collected is owed to the tax office and is not income.',
          'Stock and cost of goods sold use first in, first out (FIFO) at what the stock cost.',
          'Profit counts a sale when it is made; cash flow counts money on the day it moved.',
          'Debtors and creditors are what was still unpaid on the last day of the period. The balance sheet and stock are as of the day this pack was made.',
          'Prepared with ProfixBook.',
        ],
      };
      const slug = (tenant?.name ?? 'business').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
      await exportPack(kind, `${slug}-accountant-pack-${from}-to-${to}`, `${tenant?.name ?? ''} · Accountant pack · ${periodText}`, [cover, ...parts]);
      toast.success(kind === 'xlsx' ? 'Excel pack downloaded.' : 'PDF pack downloaded.');
    } catch (e: any) {
      toast.error(e?.message ?? 'Could not build the pack. Please try again.');
    } finally {
      setPacking(null);
    }
  };

  if (loading) return <Loading shape="dashboard" label="Building reports" />;
  if (error) return <ErrorState message={error} onRetry={() => { salesQ.refetch(); expQ.refetch(); goodsQ.refetch(); }} />;

  const locked = !!def.feature && !hasFeature(tenant, def.feature);
  const header = (
    <>
      <Link to="/reports" className="rv-back"><ArrowLeft size={14} aria-hidden="true" /> All reports</Link>
      <div className="page-header">
        <div className="page-title">
          <h1>{def.title}</h1>
          <p>{def.question}</p>
        </div>
        {!locked && tab !== 'accountant' && (
          <div className="rv-actions">
            <button className="btn-secondary" onClick={() => doExport('xlsx')}><Download size={15} /> Excel</button>
            <button className="btn-secondary" onClick={() => doExport('pdf')}><Download size={15} /> PDF</button>
          </div>
        )}
      </div>
    </>
  );
  if (locked) return (
    <div>
      {header}
      <PlanLock feature={def.feature!} title={def.title} preview="report">
        <p>{LOCK_TEXT[tab] ?? def.question}</p>
      </PlanLock>
    </div>
  );

  return (
    <div>
      {header}

      {(def.filter !== 'none' || (def.branch && multi)) && tab !== 'accountant' && (
        <div className="rv-filters">
          {def.filter === 'dates' && (
            <div className="rv-presets" role="group" aria-label="Period">
              <button type="button" className={!customDates && !from && !to ? 'is-on' : ''} aria-pressed={!customDates && !from && !to}
                      onClick={() => { setCustomDates(false); setFrom(''); setTo(''); }}>All time</button>
              {[TODAY, ...PRESETS.filter(x => x.id !== 'last-quarter' && x.id !== 'last-year')].map(pr => {
                const [pf, pt] = pr.range();
                const on = !customDates && presetId === pr.id && from === pf && to === pt;
                return (
                  <button key={pr.id} type="button" className={on ? 'is-on' : ''} aria-pressed={on}
                          onClick={() => { setCustomDates(false); setPresetId(pr.id); setFrom(pf); setTo(pt); }}>{pr.label}</button>
                );
              })}
              <button type="button" className={customDates ? 'is-on' : ''} aria-pressed={customDates} onClick={() => setCustomDates(true)}>Choose dates</button>
            </div>
          )}
          {def.filter === 'dates' && customDates && (
            <div className="rv-dates">
              <div className="form-group">
                <label htmlFor="rv-from">From</label>
                <input id="rv-from" type="date" value={from} max={to || undefined} onChange={e => setFrom(e.target.value)} />
              </div>
              <div className="form-group">
                <label htmlFor="rv-to">To</label>
                <input id="rv-to" type="date" value={to} min={from || undefined} onChange={e => setTo(e.target.value)} />
              </div>
            </div>
          )}
          {def.filter === 'asof' && (
            <div className="form-group">
              <label htmlFor="rv-asof">Unpaid as of</label>
              <input id="rv-asof" type="date" value={to || todayIso()} onChange={e => setTo(e.target.value)} />
            </div>
          )}
          {def.branch && multi && (
            <div className="form-group">
              <label htmlFor="rv-branch">Branch</label>
              <select id="rv-branch" value={branch} onChange={e => setBranch(e.target.value)}>
                <option value="">All branches</option>
                {active.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
              </select>
            </div>
          )}
          {def.filter === 'asof' && to && (
            <button className="btn-ghost btn-sm" onClick={() => setTo('')}>Back to today</button>
          )}
        </div>
      )}

      {tab === 'accountant' && (
        <div className="card ap-card">
          <div className="ap-period">
            <h3>Which period?</h3>
            <div className="rv-presets" role="group" aria-label="Period">
              {PRESETS.map(pr => {
                const [pf, pt] = pr.range();
                return (
                  <button key={pr.id} type="button" className={from === pf && to === pt ? 'is-on' : ''} aria-pressed={from === pf && to === pt}
                          onClick={() => { setFrom(pf); setTo(pt); }}>{pr.label}</button>
                );
              })}
            </div>
            <div className="ap-dates">
              <div className="form-group">
                <label htmlFor="ap-from">From</label>
                <input id="ap-from" type="date" value={from} max={to || undefined} onChange={e => setFrom(e.target.value)} />
              </div>
              <div className="form-group">
                <label htmlFor="ap-to">To</label>
                <input id="ap-to" type="date" value={to} min={from || undefined} onChange={e => setTo(e.target.value)} />
              </div>
            </div>
          </div>
          <div className="ap-contents">
            <h3>What's inside</h3>
            <ul>
              {[
                'A cover page with your business details and how the figures are worked out',
                'Profit & Loss for the period',
                'Balance sheet: what you own and owe',
                'Cash flow, by kind and by account',
                ...(tenant?.vat_enabled || vatRows.length ? ['VAT by month'] : []),
                `Every sale (${sales.length})`,
                `Every purchase (${purchases.length})`,
                `Every expense (${expenses.length}), and totals by type`,
                'Debtors and creditors, by how late',
                'Stock value at cost',
                'Every movement in each bank, cash and wallet account',
              ].map(item => <li key={item}><Check size={14} aria-hidden="true" /> {item}</li>)}
            </ul>
          </div>
          <div className="ap-download">
            <button type="button" className="btn-primary" onClick={() => downloadPack('xlsx')} disabled={!!packing || !from || !to}>
              <FileSpreadsheet size={16} aria-hidden="true" /> {packing === 'xlsx' ? 'Building…' : 'Download Excel pack'}
            </button>
            <button type="button" className="btn-secondary" onClick={() => downloadPack('pdf')} disabled={!!packing || !from || !to}>
              <FileText size={16} aria-hidden="true" /> {packing === 'pdf' ? 'Building…' : 'Download PDF'}
            </button>
            <p>Excel has one sheet for each part, so your accountant can work with the numbers. Send the file to them by email.</p>
          </div>
        </div>
      )}

      {tab === 'pnl' && (
        <>
          <div className={`rv-answer${netProfit < 0 ? ' is-neg' : ''}`}>
            <div>
              <span>{netProfit < 0 ? 'You lost' : 'You made'}</span>
              <strong>{fmt(Math.abs(netProfit))}</strong>
            </div>
            <p>
              {totalSales <= 0 ? 'No sales in this period, so only costs are counted.'
                : netProfit < 0 ? <>You sold {fmt(totalSales)}, but your costs came to {fmt(totalSales - netProfit)}.</>
                : <>You sold {fmt(totalSales)}. After every cost, you keep {fmt((netProfit / totalSales) * 100)} of every ₦100.</>}
            </p>
          </div>
          <div className="pl-grid">
            <div className="card">
              <h3 className="rv-h3">How it adds up</h3>
              {[
                ...(returnsExVat !== 0 ? [
                  { label: 'Sales (before VAT)', value: grossSales },
                  { label: 'Less returns', value: -returnsExVat },
                ] : []),
                { label: 'What you sold', value: totalSales, strong: returnsExVat !== 0 },
                { label: 'What those goods cost you', value: -totalCogs },
                { label: 'Gross profit', value: grossProfit, strong: true },
                { label: 'Running costs', value: -totalExpenses },
                ...(stockLoss !== 0 ? [{ label: 'Stock written off or lost (at cost)', value: -stockLoss }] : []),
                ...(tillShort !== 0 ? [{ label: tillShort > 0 ? 'Till cash short' : 'Till cash over', value: -tillShort }] : []),
                ...(badDebts !== 0 ? [{ label: 'Bad debts written off', value: -badDebts }] : []),
                { label: 'Net profit', value: netProfit, strong: true, final: true },
              ].map(row => (
                <div key={row.label} className={`cf-row${row.final ? ' cf-total' : ''}${row.strong ? ' is-strong' : ''}`}>
                  <span>{row.label}</span>
                  <span className={row.strong && row.value < 0 ? 'text-danger' : undefined}>
                    {row.value < 0 ? `(${fmt(Math.abs(row.value))})` : fmt(row.value)}
                  </span>
                </div>
              ))}
              {stockLoss !== 0 && (
                <p className="rv-small">
                  Stock was taken off without a sale {extras?.stock_loss_count} time{extras?.stock_loss_count === 1 ? '' : 's'} in this period (expired, damaged, or a stock count came up short). It is counted at what it cost you.
                </p>
              )}
              {vatCollected !== 0 && (
                <p className="rv-small">
                  VAT collected in this period: <strong>{fmt(vatCollected)}</strong>. It is owed to the tax office, so it isn't counted as a sale.
                </p>
              )}
            </div>
            <div className="card">
              <h3 className="rv-h3">Where running costs went</h3>
              {expenseBars.length === 0 ? <p className="rv-small">No expenses in this period.</p> : <ShareBars rows={expenseBars.slice(0, 8)} total={totalExpenses} />}
              {expenseBars.length > 0 && <Link to="/reports/expenses" className="rv-more">See every expense</Link>}
            </div>
          </div>
        </>
      )}

      {tab === 'cashflow' && (
        <div className="card">
          <p className="rv-intro">
            Money that actually came in and went out, on the day it moved. Profit is different: a sale counts as profit when you make it,
            even if the customer hasn't paid yet, and the stock you buy only counts when it sells.{multi && branch ? ' This report covers every branch.' : ''}
          </p>
          {cashQ.loading && !cash ? <Loading label="Adding up money in and out…" /> : !cash ? (
            <p className="rv-small">The cash flow report isn't available yet.</p>
          ) : (
            <>
              <div className="cf-grid">
                <div>
                  <h4 className="cf-title">Money in</h4>
                  {cashIn.length === 0 ? <p className="cf-empty">Nothing came in.</p> : cashIn.map(r => (
                    <div key={r.label} className="cf-row"><span>{r.label}</span><span>{naira(r.value)}</span></div>
                  ))}
                  <div className="cf-row cf-total"><span>Total in</span><span>{naira(cashInTotal)}</span></div>
                </div>
                <div>
                  <h4 className="cf-title">Money out</h4>
                  {cashOut.length === 0 ? <p className="cf-empty">Nothing went out.</p> : cashOut.map(r => (
                    <div key={r.label} className="cf-row"><span>{r.label}</span><span>{naira(r.value)}</span></div>
                  ))}
                  <div className="cf-row cf-total"><span>Total out</span><span>{naira(cashOutTotal)}</span></div>
                </div>
              </div>
              <div className={`cf-net${cashInTotal - cashOutTotal < 0 ? ' is-neg' : ''}`}>
                <span>{cashInTotal - cashOutTotal >= 0 ? 'You have more money than at the start' : 'You have less money than at the start'}</span>
                <strong>{naira(cashInTotal - cashOutTotal)}</strong>
              </div>
              {movedBetween > 0 && (
                <p className="rv-small">
                  {naira(movedBetween)} was moved between your own accounts. That isn't money in or out, so it's left out of the totals.
                </p>
              )}
              <h4 className="cf-title is-next">By account</h4>
              <DataTable
                columns={cashAccountCols}
                rows={cashAccounts}
                getRowKey={r => r.id}
                searchKeys={[r => r.name]}
                searchPlaceholder="Search accounts…"
                emptyMessage="No money accounts yet."
                mobileRow={r => <MRow title={r.name} sub={`${naira(r.money_in)} in, ${naira(r.money_out)} out`} value={naira(r.closing)} note="at the end" />}
              />
            </>
          )}
        </div>
      )}

      {tab === 'balance' && (
        <div className="card">
          <p className="bs-intro">
            What the business owns and what it owes, right now{bs ? `, ${prettyDay(bs.as_of)}` : ''}. The difference is the owner's share.
            Banks ask for this when you apply for a loan.
          </p>
          {bsQ.loading && !bs ? <Loading label="Adding up what you own and owe…" /> : !bs ? (
            <p className="rv-small">The balance sheet isn't available yet.</p>
          ) : (
            <>
              <div className="cf-grid">
                <div>
                  <h4 className="cf-title">What the business owns</h4>
                  {bsOwns.map(r => (
                    <div key={r.label} className={`cf-row${r.indent ? ' bs-indent' : ''}${r.sub ? ' bs-sub' : ''}`}>
                      <span>{r.label}{r.note && <small className="bs-note">{r.note}</small>}</span>
                      <span className={r.value < 0 ? 'bs-neg' : undefined}>{naira(r.value)}</span>
                    </div>
                  ))}
                  <div className="cf-row cf-total"><span>Total owned</span><span>{naira(bsOwnsTotal)}</span></div>
                </div>
                <div>
                  <h4 className="cf-title">What the business owes</h4>
                  {bsOwes.map(r => (
                    <div key={r.label} className="cf-row"><span>{r.label}</span><span>{naira(r.value)}</span></div>
                  ))}
                  <div className="cf-row cf-total"><span>Total owed</span><span>{naira(bsOwesTotal)}</span></div>
                </div>
              </div>
              <div className={`bs-equity${bsEquity < 0 ? ' is-neg' : ''}`}>
                <div className="bs-equity-main">
                  <span>{bsEquity >= 0 ? 'Owner\'s share: owned less owed' : 'The business owes more than it owns'}</span>
                  <strong>{naira(bsEquity)}</strong>
                </div>
                <div className="cf-row"><span>Money the owner put in, less what they took out</span><span>{naira(bsOwnerNet)}</span></div>
                <div className="cf-row"><span>Profit kept in the business, and starting balances</span><span>{naira(bsEquity - bsOwnerNet)}</span></div>
              </div>
              <p className="bs-foot">
                Stock is counted at what it cost you, not what it sells for. Starting balances are what your accounts held, and what
                customers and suppliers owed, when you started using ProfixBook.
                {Number(bs.vat_paid) > 0 && <> VAT owed is after {naira(Number(bs.vat_paid))} you recorded as paid to the tax office.</>}
              </p>
            </>
          )}
        </div>
      )}

      {tab === 'sales' && (
        <>
        <Figures items={[
          { label: 'Sold', value: fmt(totalSales), sub: `${sales.length.toLocaleString()} sale${sales.length === 1 ? '' : 's'}${returnsExVat ? ', after returns' : ''}` },
          { label: 'Gross profit', value: fmt(grossProfit), sub: totalSales > 0 ? `${((grossProfit / totalSales) * 100).toFixed(0)}% of sales` : undefined, tone: grossProfit < 0 ? 'bad' : undefined },
          { label: 'Average sale', value: fmt(sales.length ? totalSales / sales.length : 0) },
        ]} />
        <div className="card rv-chart">
          <div className="rv-chart-head">
            <h3>Sales and expenses by {period}</h3>
            <div className="seg" role="group" aria-label="Group the chart by">
              {(['day', 'month', 'year'] as const).map(p => (
                <button key={p} type="button" className={period === p ? 'is-on' : ''} aria-pressed={period === p} onClick={() => setPeriod(p)}>
                  {p === 'day' ? 'Day' : p === 'month' ? 'Month' : 'Year'}
                </button>
              ))}
            </div>
          </div>
          {monthlySales.length === 0 ? <p className="rv-small">Nothing recorded in this period.</p> : (
            <>
              <ul className="rv-legend" aria-hidden="true"><li><i className="is-sales" /> Sales</li><li><i /> Expenses</li></ul>
              <ResponsiveContainer width="100%" height={260}>
                <BarChart data={monthlySales} margin={{ top: 4, right: 4, left: 0, bottom: 0 }} barGap={4}>
                  <CartesianGrid vertical={false} stroke="#f1f5f9" />
                  <XAxis dataKey="month" tick={{ fontSize: 12, fill: '#64748b' }} axisLine={false} tickLine={false} />
                  <YAxis width={56} tickFormatter={shortNaira} tick={{ fontSize: 12, fill: '#64748b' }} axisLine={false} tickLine={false} />
                  <Tooltip formatter={(v: any) => fmt(v)} cursor={{ fill: '#f8fafc' }} />
                  <Bar dataKey="sales" name="Sales" fill="#2563eb" radius={[4, 4, 0, 0]} maxBarSize={44} isAnimationActive={false} />
                  <Bar dataKey="expenses" name="Expenses" fill="#94a3b8" radius={[4, 4, 0, 0]} maxBarSize={44} isAnimationActive={false} />
                </BarChart>
              </ResponsiveContainer>
            </>
          )}
        </div>
        <div className="card">
          <section className="pm-strip" aria-labelledby="pm-title">
            <div className="pm-head">
              <h3 id="pm-title">How these sales were paid</h3>
              <p>Money received on the sales in this period, including payments made later. Tap one to show only those sales.</p>
            </div>
            {salePayQ.loading ? <div className="pm-skel" role="status" aria-label="Loading payment methods" /> : (
              <div className="pm-list" role="group" aria-label="Filter sales by payment method">
                <button type="button" className="pm-item" aria-pressed={payFilter === ''} onClick={() => setPayFilter('')}>
                  <span className="pm-name">All sales</span>
                  <strong>{fmt(sales.reduce((t, s) => t + (s.total_amount || 0), 0))}</strong>
                  <small>{sales.length} sale{sales.length === 1 ? '' : 's'}</small>
                </button>
                {payTotals.methods.map(m => (
                  <button type="button" key={m.name} className="pm-item" aria-pressed={payFilter === m.name} onClick={() => setPayFilter(f => f === m.name ? '' : m.name)}>
                    <span className="pm-name">{m.name}</span>
                    <strong>{fmt(m.amount)}</strong>
                    <small>{m.sales} sale{m.sales === 1 ? '' : 's'}</small>
                  </button>
                ))}
                {payTotals.owed > 0 && (
                  <button type="button" className="pm-item is-owed" aria-pressed={payFilter === OWED} onClick={() => setPayFilter(f => f === OWED ? '' : OWED)}>
                    <span className="pm-name">Still owed</span>
                    <strong>{fmt(payTotals.owed)}</strong>
                    <small>{payTotals.owedSales} sale{payTotals.owedSales === 1 ? '' : 's'}</small>
                  </button>
                )}
              </div>
            )}
          </section>
          <DataTable
            columns={salesCols}
            rows={salesShown}
            getRowKey={r => r.id}
            searchKeys={[r => custName(r.customer_id), r => r.transaction_date ?? '', r => r.payment_status ?? '', r => paidByLabel(paidBy.get(r.id))]}
            searchPlaceholder="Search by customer, date, status or payment…"
            emptyMessage={payFilter ? 'No sales in this period were paid that way.' : 'No sales in this period.'}
            mobileRow={r => (
              <MRow title={custName(r.customer_id)} sub={`${prettyDate(r.transaction_date)} · ${paidByLabel(paidBy.get(r.id))}`}
                    value={fmt(r.total_amount)} note={r.balance > 0 ? `${fmt(r.balance)} owed` : `${fmt(r.gross_profit)} profit`} tone={r.balance > 0 ? 'bad' : undefined} />
            )}
          />
        </div>
        </>
      )}

      {tab === 'expenses' && (
        <>
          <Figures items={[
            { label: 'Spent', value: fmt(totalExpenses), sub: `${expenses.length.toLocaleString()} expense${expenses.length === 1 ? '' : 's'}` },
            ...(expenseBars[0] ? [{ label: 'Biggest cost', value: expenseBars[0].name, sub: `${fmt(expenseBars[0].value)}, ${Math.round((expenseBars[0].value / (totalExpenses || 1)) * 100)}% of spending` }] : []),
          ]} />
          {expenseBars.length > 0 && (
            <div className="card rv-chart">
              <h3 className="rv-h3">Where the money went</h3>
              <ShareBars rows={expenseBars} total={totalExpenses} />
            </div>
          )}
          <div className="card">
            <h3 className="rv-h3">Every expense</h3>
            <DataTable
              columns={expenseCols}
              rows={expenses}
              getRowKey={e => e.id}
              searchKeys={[e => typeName(e.expense_type_id), e => e.description ?? '', e => e.expense_date ?? '']}
              searchPlaceholder="Search by type, description or date…"
              emptyMessage="No expenses in this period."
              mobileRow={e => <MRow title={e.description || typeName(e.expense_type_id)} sub={`${typeName(e.expense_type_id)} · ${prettyDate(e.expense_date)}`} value={fmt(e.amount)} />}
            />
          </div>
        </>
      )}

      {tab === 'stock' && (
        <>
        <Figures items={[
          { label: 'What it cost you', value: fmt(stockValue), sub: branch ? `At ${nameOf(branch)}` : `${goods.filter(g => g.qty_balance > 0).length.toLocaleString()} products in stock` },
          { label: 'At today\'s prices', value: fmt(stockAtPrice), sub: 'If you sold all of it' },
          { label: 'Profit in it', value: fmt(stockAtPrice - stockValue), sub: 'Before running costs' },
          ...(materialsAtCost > 0 ? [{ label: 'Raw materials', value: fmt(materialsAtCost), sub: 'At cost' }] : []),
        ]} />
        <div className="card">
          <DataTable
            columns={stockCols}
            rows={goods}
            getRowKey={g => g.id}
            searchKeys={[g => g.name]}
            searchPlaceholder="Search products…"
            emptyMessage={label(retail, 'No finished goods yet.', 'No products yet.')}
            mobileRow={g => <MRow title={g.name} sub={`${g.qty_balance.toLocaleString()} in stock`} value={fmt(costOf.get(g.id) ?? 0)} note={`${fmt(g.selling_price * Math.max(0, g.qty_balance))} to sell`} />}
          />
        </div>
        </>
      )}

      {tab === 'debtors' && (
        <div className="card">
          <div className="rv-total"><span>Owed to you</span><strong>{fmt(totalOutstanding)}</strong></div>
          <p className="rv-intro">
            Every unpaid invoice dated {asOfLabel}, however old.
            {Number(extras?.store_credit_owed || 0) > 0 && <> You also owe {extras?.store_credit_customers} customer{extras?.store_credit_customers === 1 ? '' : 's'} {fmt(Number(extras?.store_credit_owed))} in store credit.</>}
          </p>
          <AgingStrip aging={debtAging} />
          <DataTable
            columns={debtorCols}
            rows={debtors}
            getRowKey={d => d.id ?? 'walkin'}
            searchKeys={[d => d.name]}
            searchPlaceholder="Search customers…"
            emptyMessage="Nobody owes you anything right now."
            mobileRow={d => (
              <>
                <span className="dt-m-main"><strong>{d.name}</strong><small>{d.count} invoice{d.count === 1 ? '' : 's'}{lateOf(d.aging) > 0 ? ` · ${fmt(lateOf(d.aging))} late` : ' · not due yet'}</small></span>
                <span className="dt-m-side"><strong className="tabular text-danger">{fmt(d.balance)}</strong>
                  <button type="button" className="btn-secondary btn-sm" onClick={() => remindDebtor(d)}><MessageCircle size={14} aria-hidden="true" /> Remind</button></span>
              </>
            )}
          />
        </div>
      )}

      {tab === 'creditors' && (
        <div className="card">
          <div className="rv-total"><span>You owe suppliers</span><strong>{fmt(totalOwed)}</strong></div>
          <p className="rv-intro">Every unpaid bill dated {asOfLabel}, however old.</p>
          <AgingStrip aging={billAging} />
          <DataTable
            columns={creditorCols}
            rows={creditors}
            getRowKey={c => c.key}
            searchKeys={[c => c.name]}
            searchPlaceholder="Search suppliers…"
            emptyMessage="You don't owe any supplier right now."
            mobileRow={c => <MRow title={c.name} sub={`${c.count} bill${c.count === 1 ? '' : 's'}`} value={fmt(c.balance)} note={lateOf(c.aging) > 0 ? `${fmt(lateOf(c.aging))} late` : 'not due yet'} tone={lateOf(c.aging) > 0 ? 'bad' : undefined} />}
          />
        </div>
      )}

      {tab === 'products' && (
        <>
          {productProfit.length > 0 && <Figures items={[
            { label: 'Sold', value: fmt(productRevenue), sub: `${productProfit.length} product${productProfit.length !== 1 ? 's' : ''}` },
            { label: 'Gross profit', value: fmt(productProfitTotal), sub: productRevenue > 0 ? `${((productProfitTotal / productRevenue) * 100).toFixed(1)}% of sales` : undefined, tone: productProfitTotal < 0 ? 'bad' : undefined },
            { label: 'Best earner', value: bestProduct.product_name, sub: `${fmt(Number(bestProduct.profit))} profit` },
          ]} />}
        <div className="card">
          <p className="rv-intro">Profit is the selling price less what those exact goods cost you.</p>
          <DataTable
            columns={productCols}
            rows={productProfit}
            getRowKey={r => r.fg_id}
            loading={prodProfitQ.loading}
            error={prodProfitQ.error}
            onRetry={prodProfitQ.refetch}
            searchKeys={[r => r.product_name]}
            searchPlaceholder="Search products…"
            emptyMessage="No sales in this period yet."
            mobileRow={r => <MRow title={r.product_name} sub={`${Number(r.qty_sold).toLocaleString()} sold for ${fmt(Number(r.total_revenue))}`} value={fmt(Number(r.profit))} note={`${Number(r.margin_pct).toFixed(1)}% margin`} tone={Number(r.profit) < 0 ? 'bad' : undefined} />}
          />
        </div>
        </>
      )}

      {tab === 'returns' && (
        <>
          {returnsData.length > 0 && <Figures items={[
            { label: 'Returned', value: fmt(returnedValue), sub: `${returnsData.length} product${returnsData.length !== 1 ? 's' : ''}` },
            { label: 'Thrown away', value: fmt(returnedLoss), sub: 'Came back damaged or expired', tone: returnedLoss > 0 ? 'bad' : undefined },
          ]} />}
        <div className="card">
          <p className="rv-intro">Counted on the day the goods came back, not the day they were sold.</p>
          <DataTable
            columns={returnCols}
            rows={returnsData}
            getRowKey={r => r.fg_id}
            loading={returnsQ.loading}
            error={returnsQ.error}
            onRetry={returnsQ.refetch}
            searchKeys={[r => r.product_name]}
            searchPlaceholder="Search products…"
            emptyMessage="No returns in this period."
            mobileRow={r => <MRow title={r.product_name} sub={`${Number(r.qty_returned).toLocaleString()} returned, ${Number(r.resellable_qty).toLocaleString()} back on the shelf`} value={fmt(Number(r.value_returned))} note={Number(r.loss_value) > 0 ? `${fmt(Number(r.loss_value))} lost` : undefined} tone="bad" />}
          />
        </div>
        </>
      )}

      {tab === 'discounts' && (
        <>
          {discountsData.length > 0 && <Figures items={[
            { label: 'Given away', value: fmt(discountedValue), sub: totalSales > 0 ? `${((discountedValue / totalSales) * 100).toFixed(1)}% of sales` : undefined },
            { label: 'Reasons used', value: String(discountsData.length) },
          ]} />}
        <div className="card">
          <p className="rv-intro">Grouped by the reason given when the item was discounted. A discount taken off a whole sale isn't listed here.</p>
          <DataTable
            columns={discountCols}
            rows={discountsData}
            getRowKey={r => r.reason}
            loading={discountsQ.loading}
            error={discountsQ.error}
            onRetry={discountsQ.refetch}
            searchKeys={[r => r.reason]}
            searchPlaceholder="Search reasons…"
            emptyMessage="No discounts given in this period."
            mobileRow={r => <MRow title={r.reason} sub={`${Number(r.line_count).toLocaleString()} time${Number(r.line_count) === 1 ? '' : 's'}, ${Number(r.qty).toLocaleString()} items`} value={fmt(Number(r.discount_value))} />}
          />
        </div>
        </>
      )}

      {tab === 'vat' && (
        <>
          {vatRows.length > 0 && <Figures items={[
            { label: 'Charged to customers', value: fmt(vatRows.reduce((t, r) => t + r.sales, 0)) },
            { label: 'Paid by you', value: fmt(vatRows.reduce((t, r) => t + r.purchases + r.expenses, 0)), sub: 'To suppliers and on expenses' },
            vatDueTotal >= 0 ? { label: 'VAT to pay', value: fmt(vatDueTotal), sub: 'To the tax office' } : { label: 'VAT to claim back', value: fmt(-vatDueTotal), tone: 'good' as const },
          ]} />}
        <div className="card">
          <p className="rv-intro">Add a supplier's VAT on the purchase, and an expense's VAT when you log it, so it is counted here.</p>
          <DataTable
            columns={vatCols}
            rows={vatRows}
            getRowKey={r => r.month}
            searchKeys={[r => monthName(r.month)]}
            searchPlaceholder="Search months…"
            emptyMessage="No VAT in this period."
            mobileRow={r => <MRow title={monthName(r.month)} sub={`${fmt(r.sales)} charged, ${fmt(r.purchases + r.expenses)} paid`} value={fmt(Math.abs(r.due))} note={r.due < 0 ? 'to claim back' : 'to pay'} />}
          />
        </div>
        </>
      )}
    </div>
  );
}

// Owed, split by how late it is (0062). Late buckets are amber, then red.
function AgingStrip({ aging }: { aging: Record<AgingKey, number> }) {
  const total = AGING.reduce((sum, b) => sum + aging[b.key], 0);
  if (total <= 0) return null;
  return (
    <dl className="aging-strip">
      {AGING.map(b => (
        <div key={b.key} className={`aging-${b.key}${aging[b.key] > 0 ? '' : ' is-zero'}`}>
          <dt>{b.label}</dt>
          <dd>{'\u20a6' + Math.round(aging[b.key]).toLocaleString('en-NG')}</dd>
        </div>
      ))}
    </dl>
  );
}

// Named periods, shared by every dated report and the accountant pack.
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const TODAY = { id: 'today', label: 'Today', range: (): [string, string] => { const n = iso(new Date()); return [n, n]; } };
const PRESETS: { id: string; label: string; range: () => [string, string] }[] = [
  { id: 'this-month', label: 'This month', range: () => { const n = new Date(); return [iso(new Date(n.getFullYear(), n.getMonth(), 1)), iso(n)]; } },
  { id: 'last-month', label: 'Last month', range: () => { const n = new Date(); return [iso(new Date(n.getFullYear(), n.getMonth() - 1, 1)), iso(new Date(n.getFullYear(), n.getMonth(), 0))]; } },
  { id: 'this-quarter', label: 'This quarter', range: () => { const n = new Date(); const q = Math.floor(n.getMonth() / 3) * 3; return [iso(new Date(n.getFullYear(), q, 1)), iso(n)]; } },
  { id: 'last-quarter', label: 'Last quarter', range: () => { const n = new Date(); const q = Math.floor(n.getMonth() / 3) * 3; return [iso(new Date(n.getFullYear(), q - 3, 1)), iso(new Date(n.getFullYear(), q, 0))]; } },
  { id: 'this-year', label: 'This year', range: () => { const n = new Date(); return [iso(new Date(n.getFullYear(), 0, 1)), iso(n)]; } },
  { id: 'last-year', label: 'Last year', range: () => { const y = new Date().getFullYear() - 1; return [`${y}-01-01`, `${y}-12-31`]; } },
];

// What a locked report would show, for the upgrade panel.
const LOCK_TEXT: Partial<Record<Tab, string>> = {
  cashflow: 'Money that actually came in and went out, by kind and by account. It answers "I made a profit, so where is the money?"',
  balance: 'What the business owns (cash, bank, stock, what customers owe) against what it owes, and the owner\'s share. Banks ask for this when you apply for a loan.',
  debtors: 'Every customer who owes you, split by how late they are: not due, 1-30 days, 31-60, 61-90 and over 90 days.',
  creditors: 'Every supplier you owe, split by how late each bill is, so you know what to pay first.',
  accountant: 'One Excel file with everything your accountant needs for a month, quarter or year: profit and loss, balance sheet, cash flow, VAT, every sale, purchase and expense, debts and stock, and every bank and cash movement.',
};

/** "Paid by" cell: one chip per method; split payments show each part. */
function PaidBy({ parts, loading }: { parts?: MethodPart[]; loading: boolean }) {
  if (loading) return <span className="pm-chip is-loading" aria-label="Loading">&nbsp;</span>;
  if (!parts || parts.length === 0) return <span className="pm-chip is-none">{NOT_PAID}</span>;
  return (
    <span className="pm-chips" title={parts.length > 1 ? parts.map(p => `${p.name}: ₦${p.amount.toLocaleString('en-NG')}`).join(', ') : undefined}>
      {parts.map(p => <span key={p.name} className="pm-chip">{p.name}</span>)}
    </span>
  );
}

// The two or three numbers that answer the report's question.
function Figures({ items }: { items: { label: string; value: string; sub?: string; tone?: 'good' | 'bad' }[] }) {
  return (
    <div className="stat-cards">
      {items.map(i => (
        <div key={i.label} className="stat-card">
          <div className="stat-label">{i.label}</div>
          <div className={`stat-value${i.tone === 'bad' ? ' text-danger' : i.tone === 'good' ? ' text-success' : ''}`}>{i.value}</div>
          {i.sub && <div className="stat-sub">{i.sub}</div>}
        </div>
      ))}
    </div>
  );
}

// A list of amounts with a bar for each one's share, biggest first.
function ShareBars({ rows, total }: { rows: { name: string; value: number }[]; total: number }) {
  const top = Math.max(...rows.map(r => r.value), 1);
  return (
    <ul className="sh-bars">
      {rows.map(r => (
        <li key={r.name}>
          <span className="sh-name">{r.name}</span>
          <span className="sh-val"><strong>{fmt(r.value)}</strong><small>{total > 0 ? Math.round((r.value / total) * 100) : 0}%</small></span>
          <span className="sh-track" aria-hidden="true"><i style={{ width: `${Math.max(0, (r.value / top) * 100)}%` }} /></span>
        </li>
      ))}
    </ul>
  );
}

// One row of a report table on a phone.
function MRow({ title, sub, value, note, tone }: { title: string; sub?: string; value: string; note?: string; tone?: 'bad' }) {
  return (
    <>
      <span className="dt-m-main"><strong>{title}</strong>{sub && <small>{sub}</small>}</span>
      <span className="dt-m-side"><strong className="tabular">{value}</strong>{note && <small className={tone === 'bad' ? 'text-danger' : undefined}>{note}</small>}</span>
    </>
  );
}
