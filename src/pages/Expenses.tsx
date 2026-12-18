import React, { useEffect, useState } from 'react';
import { Plus, X, Pencil, Ban, Repeat, Pause, Play } from 'lucide-react';
import { expenses as expensesApi, lookups, money as moneyApi, debts, Expense, Lookup, MoneyAccount, RecurringExpense } from '../lib/api';
import { addDays } from '../lib/debts';
import './Expenses.scss';
import { useQuery, useMutation } from '../lib/hooks';
import { useToast } from '../lib/ToastContext';
import { useOpenFromUrl } from '../lib/useOpenFromUrl';
import { useAuth } from '../lib/AuthContext';
import { hasFeature } from '../lib/features';
import { ErrorState } from '../components/DataStates';
import DataTable, { Column, RowAction } from '../components/DataTable';
import ConfirmDialog from '../components/ConfirmDialog';
import NumberInput from '../components/NumberInput';
import Modal from '../components/Modal';
import { prettyDate } from '../lib/invoice';
import StockViews from '../components/StockViews';

const fmt = (n: number) => (Number(n) < 0 ? '-' : '') + '₦' + Math.abs(n || 0).toLocaleString(undefined, { maximumFractionDigits: 2 });

const blankForm = () => ({
  expense_date: new Date().toISOString().split('T')[0],
  expense_type_id: '', description: '', amount: 0, payment_type_id: '', vat_amount: 0, money_account_id: '',
});

const SOURCE_LABEL: Record<string, string> = { till_pay_out: 'From the till', payment_fee: 'Automatic', recurring: 'Repeats' };

// The same day next month, or the month's last day if it is shorter.
const nextMonth = (iso: string) => {
  const [y, m, d] = iso.split('-').map(Number);
  const last = new Date(y, m + 1, 0).getDate();
  const nm = m === 12 ? 1 : m + 1; const ny = m === 12 ? y + 1 : y;
  return `${ny}-${String(nm).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`;
};
const ordinal = (n: number) => n + (n % 10 === 1 && n !== 11 ? 'st' : n % 10 === 2 && n !== 12 ? 'nd' : n % 10 === 3 && n !== 13 ? 'rd' : 'th');
const prettyDay = (d: string) => new Date(d + 'T00:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });

export default function Expenses() {
  const toast = useToast();
  const { tenant } = useAuth();
  const { data: rows, loading, error, refetch } = useQuery<Expense[]>(() => expensesApi.list(), []);
  const { data: expTypes } = useQuery<Lookup[]>(() => lookups.expenseTypes(), []);
  const { data: payTypes } = useQuery<Lookup[]>(() => lookups.paymentTypes(), []);
  // Which account paid (0061). Optional: the payment method decides otherwise.
  const debtTools = hasFeature(tenant, 'debt_tools');
  const accounting = hasFeature(tenant, 'accounting');
  const { data: moneyAccounts } = useQuery<MoneyAccount[]>(() => moneyApi.accounts().catch(() => []), []);
  const createMut = useMutation(expensesApi.create);
  const updateMut = useMutation((id: string, e: Partial<Expense>) => expensesApi.update(id, e));
  const voidMut = useMutation(expensesApi.void);

  const [showModal, setShowModal] = useState(false);
  const [editRow, setEditRow] = useState<Expense | null>(null);
  const [voidRow, setVoidRow] = useState<Expense | null>(null);
  const [typeView, setTypeView] = useState('all');
  const [form, setForm] = useState(blankForm());
  // Repeat expenses (migration 0062): made on their dates when the page opens.
  const [repeat, setRepeat] = useState<'' | 'monthly' | 'weekly'>('');
  const recurringQ = useQuery<RecurringExpense[]>(() => debts.recurring().catch(() => []), []);
  useEffect(() => {
    debts.runRecurring().then(n => {
      if (n > 0) { toast.success(`${n} repeat expense${n === 1 ? '' : 's'} added for ${n === 1 ? 'its' : 'their'} date.`); refetch(); recurringQ.refetch(); }
    }).catch(() => { /* not set up yet */ });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const toggleRecurring = async (r: RecurringExpense) => {
    try {
      await debts.saveRecurring({ id: r.id, is_active: !r.is_active });
      toast.success(r.is_active ? `${r.description} paused.` : `${r.description} will repeat again.`);
      recurringQ.refetch();
    } catch (e: any) { toast.error(e?.message ?? 'Could not change it.'); }
  };

  // Default to this month: an all-time total only ever grows and tells the
  // owner nothing. "All time" is still one tap away.
  const thisMonth = new Date().toISOString().slice(0, 7);
  const [month, setMonth] = useState<string>(thisMonth);
  const months = Array.from(new Set([thisMonth, ...(rows ?? []).map(e => e.expense_date.slice(0, 7))])).sort().reverse();
  const shown = month === 'all' ? rows : (rows ?? []).filter(e => e.expense_date.startsWith(month));
  // Voided expenses stay on the list (crossed out) but never count.
  const shownTotal = (shown ?? []).filter(e => !e.voided).reduce((s, e) => s + Number(e.amount || 0), 0);
  // The VAT field is offered to VAT-registered businesses, or when editing
  // an expense that already has VAT on it.
  const showVat = !!tenant?.vat_enabled || Number(form.vat_amount) > 0;
  const monthLabel = (m: string) => new Date(m + '-01T00:00:00').toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });
  const typeName = (id: string | null) => expTypes?.find(t => t.id === id)?.name ?? 'Not set';
  const payName = (id: string | null) => payTypes?.find(t => t.id === id)?.name ?? 'Not set';

  const openCreate = () => { setEditRow(null); setForm(blankForm()); setRepeat(''); setShowModal(true); };
  useOpenFromUrl('new-expense', openCreate);
  const openEdit = (x: Expense) => {
    setEditRow(x);
    setForm({
      expense_date: x.expense_date, expense_type_id: x.expense_type_id ?? '',
      description: x.description ?? '', amount: x.amount, payment_type_id: x.payment_type_id ?? '',
      vat_amount: Number(x.vat_amount ?? 0), money_account_id: x.money_account_id ?? '',
    });
    setShowModal(true);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (form.amount <= 0) { toast.error('Enter an amount greater than zero.'); return; }
    if (form.vat_amount < 0 || form.vat_amount > form.amount) { toast.error('The VAT has to be part of the amount, so it can\u2019t be more than it.'); return; }
    const payload = { ...form, vat_amount: Number(form.vat_amount) || 0, expense_type_id: form.expense_type_id || null, payment_type_id: form.payment_type_id || null,
      money_account_id: form.money_account_id || null };
    const res = editRow ? await updateMut.mutate(editRow.id, payload) : await createMut.mutate(payload);
    if (res && !editRow && repeat) {
      try {
        await debts.saveRecurring({
          description: form.description.trim() || expTypes?.find(t => t.id === form.expense_type_id)?.name || 'Repeat expense',
          amount: form.amount, expense_type_id: form.expense_type_id || null, payment_type_id: form.payment_type_id || null,
          money_account_id: form.money_account_id || null, branch_id: (res as Expense).branch_id ?? null, frequency: repeat,
          anchor_day: repeat === 'monthly' ? Number(form.expense_date.slice(8, 10)) : null,
          next_date: repeat === 'monthly' ? nextMonth(form.expense_date) : addDays(form.expense_date, 7),
        });
        recurringQ.refetch();
      } catch (err: any) {
        toast.error(`Expense saved, but it won't repeat: ${err?.message ?? 'unknown error'}`);
      }
    }
    if (res) {
      toast.success(editRow ? 'Expense updated.' : repeat ? `Expense logged. It will repeat every ${repeat === 'monthly' ? 'month' : 'week'}.` : 'Expense logged.');
      setShowModal(false);
      setForm(blankForm());
      setEditRow(null);
      refetch();
    } else {
      toast.error((editRow ? updateMut.error : createMut.error) ?? 'Something went wrong.');
    }
  };

  const handleVoid = async () => {
    if (!voidRow) return;
    const res = await voidMut.mutate(voidRow.id);
    if (res !== null) {
      toast.success('Expense voided. It stays on the list but no longer counts.');
      refetch();
    } else {
      toast.error(voidMut.error ?? 'Could not void that expense.');
    }
    setVoidRow(null);
  };

  const columns: Column<Expense>[] = [
    { key: 'expense_date', header: 'Date', value: e => e.expense_date, render: (r: any) => <span className="nowrap">{prettyDate(r.expense_date)}</span> },
    { key: 'description', header: 'What for', value: e => e.description ?? '',
      render: e => (
        <span className="item-cell">
          <strong className={e.voided ? 'strike' : undefined}>{e.description || typeName(e.expense_type_id)}</strong>
          <small>
            {typeName(e.expense_type_id)}
            {e.voided ? ' · Voided' : e.source && SOURCE_LABEL[e.source] ? ` · ${SOURCE_LABEL[e.source]}` : ''}
          </small>
        </span>
      ) },
    { key: 'amount', header: 'Amount', align: 'right', value: e => e.amount,
      render: e => (
        <span className={e.voided ? 'strike' : undefined}>
          <strong>{fmt(e.amount)}</strong>
          {Number(e.vat_amount) > 0 && <small className="exp-vat">incl. VAT {fmt(Number(e.vat_amount))}</small>}
        </span>
      ) },
    { key: 'payment', header: 'Paid by', value: e => payName(e.payment_type_id) },
  ];

  const rowActions: RowAction<Expense>[] = [
    { icon: <Pencil size={15} />, label: 'Edit', onClick: openEdit, show: e => !e.voided },
    { icon: <Ban size={15} />, label: 'Void', onClick: setVoidRow, variant: 'danger', show: e => !e.voided },
  ];

  // Where the money went this month: one view per kind of cost, biggest first.
  const byType = new Map<string, { n: number; total: number }>();
  for (const e of (shown ?? []).filter(x => !x.voided)) {
    const k = typeName(e.expense_type_id) || 'Other';
    const cur = byType.get(k) ?? { n: 0, total: 0 };
    byType.set(k, { n: cur.n + 1, total: cur.total + Number(e.amount || 0) });
  }
  const typeViews = [
    { key: 'all', label: 'All', count: (shown ?? []).length },
    ...Array.from(byType.entries()).sort((a, b) => b[1].total - a[1].total).slice(0, 6)
      .map(([k, v]) => ({ key: k, label: `${k} ${fmt(v.total)}`, count: v.n })),
  ];
  const typeShown = typeView === 'all' ? shown : (shown ?? []).filter(e => (typeName(e.expense_type_id) || 'Other') === typeView);

  const pending = createMut.pending || updateMut.pending;
  const formError = editRow ? updateMut.error : createMut.error;

  return (
    <div>
      <div className="page-header">
        <div className="page-title">
          <h1>Expenses</h1>
          <p>{month === 'all' ? `${fmt(shownTotal)} spent in total` : `${fmt(shownTotal)} spent in ${monthLabel(month)}`}</p>
        </div>
        <button className="btn-primary" onClick={openCreate} data-tour="exp-new"><Plus size={16} /> Log Expense</button>
      </div>

      {debtTools && (recurringQ.data ?? []).length > 0 && (
        <section className="exp-repeats" aria-label="Repeat expenses">
          <h3><Repeat size={15} aria-hidden="true" /> Repeat expenses</h3>
          <ul>
            {(recurringQ.data ?? []).map(r => (
              <li key={r.id} className={r.is_active ? undefined : 'is-paused'}>
                <div>
                  <strong>{r.description}</strong>
                  <span>
                    {fmt(r.amount)} every {r.frequency === 'monthly' ? `month on the ${ordinal(r.anchor_day ?? Number(r.next_date.slice(8, 10)))}` : 'week'}
                    {r.is_active ? ` · next ${prettyDay(r.next_date)}` : ' · paused'}
                  </span>
                </div>
                <button type="button" className="btn-ghost btn-sm" onClick={() => toggleRecurring(r)}>
                  {r.is_active ? <><Pause size={13} /> Pause</> : <><Play size={13} /> Resume</>}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <DataTable
        columns={columns}
        rows={rows ? typeShown ?? [] : null}
        views={byType.size > 1 ? <StockViews views={typeViews} value={typeView} onChange={setTypeView} label="Show expenses by kind" /> : null}
        onRowClick={e => { if (!e.voided) openEdit(e); }}
        rowLabel={e => `Edit ${e.description || 'expense'}`}
        mobileRow={e => (
          <>
            <span className="dt-m-main">
              <strong className={e.voided ? 'strike' : undefined}>{e.description || typeName(e.expense_type_id)}</strong>
              <small>{typeName(e.expense_type_id)} · {prettyDate(e.expense_date)}{e.voided ? ' · Voided' : ''}</small>
            </span>
            <span className="dt-m-side">
              <strong className={`tabular${e.voided ? ' strike' : ''}`}>{fmt(e.amount)}</strong>
              <small>{payName(e.payment_type_id)}</small>
            </span>
          </>
        )}
        loading={loading}
        toolbarExtra={
          <select className="input-sm" value={month} onChange={e => { setMonth(e.target.value); setTypeView('all'); }} aria-label="Show expenses for">
            {months.map(m => <option key={m} value={m}>{monthLabel(m)}</option>)}
            <option value="all">All time</option>
          </select>
        }
        error={error}
        onRetry={refetch}
        getRowKey={e => e.id}
        searchKeys={[e => e.description ?? '', e => typeName(e.expense_type_id)]}
        searchPlaceholder="Search expenses…"
        exportName="expenses"
        exportTitle="Expenses"
        rowActions={rowActions}
        emptyMessage={month === 'all' || (rows ?? []).length === 0
          ? 'No expenses yet. Log rent, fuel, salaries and other running costs here so your profit report shows what you really made.'
          : `No expenses logged in ${monthLabel(month)}.`}
      />

      {showModal && (
        <Modal onClose={() => setShowModal(false)} page="form" maxWidth={880}>
            <div className="modal-header">
              <h2>{editRow ? 'Edit Expense' : 'Log Expense'}</h2>
              <button className="close-btn" onClick={() => setShowModal(false)} aria-label="Close"><X size={18} /></button>
            </div>
            <form onSubmit={handleSubmit}>
              <div className="modal-body">
                {formError && <ErrorState message={formError} />}
                <div className="grid-2">
                  <div className="form-group">
                    <label>Date</label>
                    <input type="date" value={form.expense_date} onChange={e => setForm(f => ({ ...f, expense_date: e.target.value }))} required />
                  </div>
                  <div className="form-group">
                    <label>Type</label>
                    <select value={form.expense_type_id} onChange={e => setForm(f => ({ ...f, expense_type_id: e.target.value }))}>
                      <option value="">Select</option>
                      {expTypes?.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
                    </select>
                  </div>
                </div>
                <div className="form-group"><label>Description</label><input value={form.description} onChange={e => setForm(f => ({ ...f, description: e.target.value }))} /></div>
                <div className="grid-2">
                  <div className="form-group"><label>Amount paid (₦)</label><NumberInput value={form.amount} onChange={v => setForm(f => ({ ...f, amount: v }))} required /></div>
                  <div className="form-group">
                    <label>Payment Method</label>
                    <select value={form.payment_type_id} onChange={e => setForm(f => ({ ...f, payment_type_id: e.target.value }))}>
                      <option value="">Select</option>
                      {payTypes?.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                    </select>
                  </div>
                </div>
                {accounting && (moneyAccounts ?? []).length > 0 && (
                  <div className="form-group">
                    <label htmlFor="exp-from">Paid from</label>
                    <select id="exp-from" value={form.money_account_id} onChange={e => setForm(f => ({ ...f, money_account_id: e.target.value }))}>
                      <option value="">Based on the payment method</option>
                      {(moneyAccounts ?? []).map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
                    </select>
                  </div>
                )}
                {!editRow && debtTools && (
                  <div className="form-group">
                    <label htmlFor="exp-repeat">Repeat</label>
                    <select id="exp-repeat" value={repeat} onChange={e => setRepeat(e.target.value as any)}>
                      <option value="">Just this once</option>
                      <option value="monthly">Every month, on this date</option>
                      <option value="weekly">Every week</option>
                    </select>
                    {repeat && <small style={{ color: '#64748b', fontSize: '0.75rem' }}>For rent, salaries, diesel and the like. ProfixBook logs it on each date for you. You can pause it any time.</small>}
                  </div>
                )}
                {showVat && (
                  <div className="form-group">
                    <label htmlFor="exp-vat">VAT included in that amount (₦)</label>
                    <NumberInput id="exp-vat" value={form.vat_amount} onChange={v => setForm(f => ({ ...f, vat_amount: v }))} />
                    <small style={{ color: '#64748b', fontSize: '0.75rem' }}>
                      Only if the receipt shows VAT you can claim back. Leave it at 0 otherwise.
                    </small>
                  </div>
                )}
              </div>
              <div className="modal-footer">
                <button type="button" className="btn-secondary" onClick={() => setShowModal(false)}>Cancel</button>
                <button type="submit" className="btn-primary" disabled={pending}>
                  {pending ? 'Saving…' : editRow ? 'Update Expense' : 'Save Expense'}
                </button>
              </div>
            </form>
        </Modal>
      )}

      {voidRow && (
        <ConfirmDialog
          title="Void expense"
          message={<>Void this {fmt(voidRow.amount)} expense ({voidRow.description || typeName(voidRow.expense_type_id)})? It stays on the list, crossed out, and stops counting in your profit. A void can't be undone.</>}
          confirmLabel="Void expense"
          pending={voidMut.pending}
          onConfirm={handleVoid}
          onCancel={() => setVoidRow(null)}
        />
      )}
    </div>
  );
}
