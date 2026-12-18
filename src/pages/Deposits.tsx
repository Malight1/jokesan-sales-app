import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Plus, Printer, Trash2, X } from 'lucide-react';
import {
  deposits as api, customers as customersApi, customFieldDefs, finishedGoods, lookups, pricing, stock,
  Customer, CustomFieldDef, Deposit, FinishedGood, Lookup,
} from '../lib/api';
import { useAuth } from '../lib/AuthContext';
import { useBranches } from '../lib/useBranches';
import { useMutation, useQuery } from '../lib/hooks';
import { useToast } from '../lib/ToastContext';
import { hasFeature } from '../lib/features';
import { newRef } from '../lib/offlineQueue';
import { qtyByProduct } from '../lib/branchStock';
import { resolvePriceLocal } from '../lib/pricing';
import { todayIso } from '../lib/batches';
import { printReceipt } from '../lib/receipt';
import DataTable, { Column } from '../components/DataTable';
import StockViews from '../components/StockViews';
import SearchSelect from '../components/SearchSelect';
import NumberInput from '../components/NumberInput';
import { DocTotals } from '../components/DocParts';
import ApprovalModal from '../components/ApprovalModal';
import Modal from '../components/Modal';
import PlanLock from '../components/PlanLock';
import { ErrorState, Loading } from '../components/DataStates';
import './Deposits.scss';

const naira = (n: number) => '₦' + Number(n || 0).toLocaleString('en-NG', { maximumFractionDigits: 2 });
const r2 = (n: number) => Math.round(n * 100) / 100;
const when = (d: string) => new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const NEEDS_APPROVAL = /manager'?s? pin/i;
const nameOf = (c?: Customer) => (c ? `${c.first_name ?? ''} ${c.last_name ?? ''}`.trim() || c.company_store || 'Customer' : 'Customer');
const left = (d: Deposit) => r2(Number(d.total) - Number(d.paid));
const isReady = (d: Deposit) => d.status === 'open' && left(d) <= 0;
const isLate = (d: Deposit) => d.status === 'open' && !isReady(d) && !!d.collect_by && d.collect_by < todayIso();
const itemsLine = (d: Deposit) => d.items.map(i => `${Number(i.quantity).toLocaleString()} × ${i.name}`).join(', ');

function Badge({ d }: { d: Deposit }) {
  if (d.status === 'collected') return <span className="badge-gray">Collected</span>;
  if (d.status === 'cancelled') return <span className="badge-gray">Cancelled</span>;
  if (isReady(d)) return <span className="badge-success">Ready to collect</span>;
  return isLate(d) ? <span className="badge-danger">Past its date</span> : <span className="badge-primary">Still paying</span>;
}
const Bar = ({ d }: { d: Deposit }) => (
  <span className="dep-bar" role="img" aria-label={`${naira(d.paid)} of ${naira(d.total)} paid`}><i style={{ width: `${Math.min(100, (Number(d.paid) / Number(d.total)) * 100)}%` }} /></span>
);

type View = 'open' | 'ready' | 'collected' | 'cancelled';

export default function Deposits() {
  const { tenant } = useAuth();
  if (!hasFeature(tenant, 'deposits')) {
    return (
      <>
        <div className="page-header"><div className="page-title"><h1>Deposits</h1></div></div>
        <PlanLock feature="deposits" title="Let customers pay small small"
                  points={['Take a first payment and keep the goods aside', 'See what each customer has left to pay', 'It becomes a sale when they collect']}>
          <p>Someone pays for an item bit by bit and takes it home when they finish. You never lose track of who has paid what.</p>
        </PlanLock>
      </>
    );
  }
  return <DepositList />;
}

function DepositList() {
  const { data, loading, error, refetch } = useQuery<Deposit[]>(() => api.list(), []);
  const custQ = useQuery<Customer[]>(() => customersApi.list(), [], { cacheKey: 'pos-customers' });
  const payQ = useQuery<Lookup[]>(() => lookups.paymentTypes(), [], { cacheKey: 'pos-payment-types' });
  const { multi, nameOf: branchName } = useBranches();
  const [view, setView] = useState<View>('open');
  const [openId, setOpenId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const byId = useMemo(() => new Map((custQ.data ?? []).map(c => [c.id, c])), [custQ.data]);
  const list = data ?? [];
  const test: Record<View, (d: Deposit) => boolean> = {
    open: d => d.status === 'open' && !isReady(d), ready: isReady, collected: d => d.status === 'collected', cancelled: d => d.status === 'cancelled',
  };
  const n = (v: View) => list.filter(test[v]).length;
  const holding = list.filter(d => d.status === 'open').reduce((t, d) => t + Number(d.paid), 0);
  const current = list.find(d => d.id === openId);
  const who = (d: Deposit) => nameOf(byId.get(d.customer_id));

  const columns: Column<Deposit>[] = [
    { key: 'customer', header: 'Customer', value: who, render: d => <span className="dep-two"><strong>{who(d)}</strong><small>{d.doc_no}{multi ? `, ${branchName(d.branch_id)}` : ''}</small></span> },
    { key: 'items', header: 'Paying for', value: itemsLine, render: d => <span className="dep-items">{itemsLine(d)}</span> },
    { key: 'paid', header: 'Paid', value: d => Number(d.paid), render: d => <span className="dep-paid"><span>{naira(d.paid)} of {naira(d.total)}</span><Bar d={d} /></span> },
    { key: 'left', header: 'Left to pay', align: 'right', value: left, render: d => d.status === 'open' ? <strong>{naira(left(d))}</strong> : '' },
    { key: 'collect_by', header: 'Collect by', value: d => d.collect_by ?? '', render: d => d.collect_by ? when(d.collect_by) : <span className="dep-dim">No date</span> },
    { key: 'status', header: 'Status', value: d => d.status, render: d => <Badge d={d} /> },
  ];
  return (
    <div className="deposits">
      <div className="page-header">
        <div className="page-title"><h1>Deposits</h1>
          <p>{holding > 0 ? `You are holding ${naira(holding)} for goods customers have not collected.` : 'Customers who pay small small and collect when they finish.'}</p></div>
        <button className="btn-primary" onClick={() => setAdding(true)} data-tour="deposit-new"><Plus size={16} /> New deposit</button>
      </div>
      <DataTable
        columns={columns} rows={loading && !data ? null : list.filter(test[view])} loading={loading && !data} error={error} onRetry={refetch} getRowKey={d => d.id}
        views={data ? <StockViews value={view} onChange={k => setView(k as View)} label="Show deposits" views={[
          { key: 'open', label: 'Still paying', count: n('open') }, { key: 'ready', label: 'Ready to collect', count: n('ready') },
          { key: 'collected', label: 'Collected', count: n('collected') }, ...(n('cancelled') ? [{ key: 'cancelled', label: 'Cancelled', count: n('cancelled') }] : [])]} /> : null}
        searchKeys={[who, d => d.doc_no, itemsLine, d => byId.get(d.customer_id)?.phone ?? '']} searchPlaceholder="Search by customer, item or number"
        onRowClick={d => setOpenId(d.id)} rowLabel={d => `Open the deposit for ${who(d)}`} exportName="deposits" exportTitle="Customer deposits"
        mobileRow={d => (
          <>
            <span className="dt-m-main"><strong>{who(d)}</strong><small>{itemsLine(d)}</small><Bar d={d} /></span>
            <span className="dt-m-side"><strong>{d.status === 'open' && !isReady(d) ? `${naira(left(d))} left` : naira(d.total)}</strong><Badge d={d} /></span>
          </>
        )}
        emptyMessage={view === 'open' ? 'Nobody is paying for anything right now.' : view === 'ready' ? 'Nothing is waiting to be collected.' : 'Nothing here.'}
        emptyAction={view === 'open' && !list.length ? <button className="btn-primary" onClick={() => setAdding(true)}>Take a deposit</button> : undefined}
      />
      {adding && <NewDeposit customers={custQ.data ?? []} payTypes={payQ.data ?? []} onCustomer={c => custQ.setData(p => [c, ...(p ?? [])])}
                             onClose={() => setAdding(false)} onDone={async id => { setAdding(false); setView('open'); await refetch(); setOpenId(id); }} />}
      {current && <OneDeposit d={current} customer={byId.get(current.customer_id)} payTypes={payQ.data ?? []} onClose={() => setOpenId(null)} onChanged={refetch} />}
    </div>
  );
}

// Real money only; and no unconfirmed transfers for a cashier where the owner forbids them.
function useMoneyTypes(payTypes: Lookup[]) {
  const { tenant, profile } = useAuth();
  const noTransfer = profile?.role === 'cashier' && !!tenant?.require_confirmed_transfer;
  return useMemo(() => payTypes.filter(p => !/credit/i.test(p.name) && !(noTransfer && /transfer/i.test(p.name)))
    .sort((a, b) => Number(/cash/i.test(b.name)) - Number(/cash/i.test(a.name))), [payTypes, noTransfer]);
}

// -------------------------------------------------------------- a new one
interface Line { productId: string; qty: number; price: number }
const blank: Line = { productId: '', qty: 1, price: 0 };

function NewDeposit({ customers, payTypes, onCustomer, onClose, onDone }: {
  customers: Customer[]; payTypes: Lookup[]; onCustomer: (c: Customer) => void; onClose: () => void; onDone: (id: string) => void;
}) {
  const toast = useToast();
  const { tenant } = useAuth();
  const { myBranchId } = useBranches();
  const types = useMoneyTypes(payTypes);
  const goodsQ = useQuery<FinishedGood[]>(() => finishedGoods.list(), [], { cacheKey: 'pos-goods' });
  const freeQ = useQuery(async () => {
    const [levels, kept] = await Promise.all([stock.levels(myBranchId), api.reserved(myBranchId)]);
    const m = qtyByProduct(levels.filter(l => l.product_kind === 'finished_good'), myBranchId, 'sellable');
    kept.forEach(k => m.set(k.finished_good_id, (m.get(k.finished_good_id) ?? 0) - Number(k.qty)));
    return m;
  }, [myBranchId]);
  const tiers = hasFeature(tenant, 'price_tiers');
  const priceQ = useQuery(async () => {
    if (!tiers) return null;
    const [lists, items, customerTypes] = await Promise.all([pricing.lists(), pricing.allItems(), pricing.customerTypes()]);
    return { items, customerTypes, defaultListId: lists.find(l => l.is_default && l.is_active)?.id ?? null };
  }, [tiers]);
  const fieldsQ = useQuery<CustomFieldDef[]>(() => customFieldDefs.forEntity('customer').catch(() => []), [], { cacheKey: 'pos-customer-fields' });
  const required = (fieldsQ.data ?? []).filter(f => f.required);

  const [customerId, setCustomerId] = useState('');
  const [fresh, setFresh] = useState<{ name: string; phone: string; fields: Record<string, string> } | null>(null);
  const [lines, setLines] = useState<Line[]>([blank]);
  const [amount, setAmount] = useState(0);
  const [typeId, setTypeId] = useState('');
  const [reference, setReference] = useState('');
  const [collectBy, setCollectBy] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [approve, setApprove] = useState(false);
  const [ref] = useState(newRef);
  useEffect(() => { if (!typeId && types[0]) setTypeId(types[0].id); }, [types, typeId]);

  const goods = goodsQ.data ?? [];
  const listPrice = (pid: string, qty: number, cust: string) => {
    const g = goods.find(x => x.id === pid);
    if (!g) return 0;
    return priceQ.data ? resolvePriceLocal(pid, qty, cust || null,
      { priceListItems: priceQ.data.items, defaultListId: priceQ.data.defaultListId, customers, customerTypes: priceQ.data.customerTypes }, g.selling_price) : g.selling_price;
  };
  const setLine = (i: number, patch: Partial<Line>) => setLines(ls => ls.map((l, j) => j === i ? { ...l, ...patch } : l));
  const picked = lines.filter(l => l.productId);
  const subtotal = r2(picked.reduce((t, l) => t + l.qty * l.price, 0));
  const vatRate = tenant?.vat_enabled ? Number(tenant.vat_rate) : 0;
  const vat = r2(subtotal * vatRate / 100);
  const total = r2(subtotal + vat);
  const blocker = !customerId && !fresh ? 'Choose the customer' : fresh && !fresh.name.trim() ? 'Type their name'
    : fresh && required.some(f => !(fresh.fields[f.key] ?? '').trim()) ? `${required.find(f => !(fresh.fields[f.key] ?? '').trim())!.label} is needed`
    : !picked.length ? 'Choose what they are paying for' : picked.some(l => !(l.qty > 0)) ? 'Enter how many' : !(subtotal > 0) ? 'Enter the price'
    : !(amount > 0) ? 'Enter what they are paying today' : amount > total ? 'That is more than the full price' : !typeId ? 'Choose how they are paying' : null;

  const submit = async (approval?: { userId: string; pin: string }) => {
    if (blocker || busy) return;
    setBusy(true); setError(null);
    try {
      let cid = customerId;
      if (fresh) {
        const [first, ...rest] = fresh.name.trim().split(/\s+/);
        const c = await customersApi.create({
          first_name: first, last_name: rest.join(' ') || null, phone: fresh.phone.trim() || null,
          ...(required.length ? { custom_fields: Object.fromEntries(required.map(f => [f.key, f.type === 'number' ? Number(fresh.fields[f.key]) : fresh.fields[f.key].trim()])) } : {}),
        });
        cid = c.id; onCustomer(c); setCustomerId(c.id); setFresh(null);
      }
      const id = await api.create({
        customerId: cid, items: picked.map(l => ({ finished_good_id: l.productId, quantity: l.qty, unit_price: l.price })),
        amount, paymentTypeId: typeId, reference: reference.trim(), collectBy, note: note.trim(), branchId: myBranchId, approval, ref,
      });
      toast.success(amount >= total ? 'Fully paid. They can collect it now.' : `${naira(amount)} received. ${naira(total - amount)} left to pay.`);
      onDone(id);
    } catch (e: any) {
      const m = e?.message ?? 'Could not save this deposit.';
      if (NEEDS_APPROVAL.test(m) && !approval) setApprove(true); else setError(m);
    } finally { setBusy(false); }
  };

  return (
    <>
      <Modal onClose={onClose} page="form">
        <div className="modal-header"><h2>New deposit</h2><button className="close-btn" onClick={onClose} aria-label="Close"><X size={18} /></button></div>
        <form onSubmit={e => { e.preventDefault(); void submit(); }}>
          <div className="modal-body">
            {error && !approve && <ErrorState message={error} />}
            {fresh ? (
              <>
                <div className="grid-2">
                  <div className="form-group"><label htmlFor="dep-name">Customer's name</label><input id="dep-name" autoFocus value={fresh.name} onChange={e => setFresh({ ...fresh, name: e.target.value })} /></div>
                  <div className="form-group"><label htmlFor="dep-phone">Phone number</label><input id="dep-phone" inputMode="tel" value={fresh.phone} onChange={e => setFresh({ ...fresh, phone: e.target.value })} /></div>
                  {required.map(f => (
                    <div className="form-group" key={f.key}><label htmlFor={`dep-${f.key}`}>{f.label}</label>
                      <input id={`dep-${f.key}`} inputMode={f.type === 'number' ? 'decimal' : undefined} value={fresh.fields[f.key] ?? ''} onChange={e => setFresh({ ...fresh, fields: { ...fresh.fields, [f.key]: e.target.value } })} /></div>
                  ))}
                </div>
                <button type="button" className="btn-ghost btn-sm" onClick={() => setFresh(null)}>Choose from your customers instead</button>
              </>
            ) : (
              <div className="form-group">
                <label htmlFor="dep-customer">Customer</label>
                <SearchSelect id="dep-customer" value={customerId} noun="customer" placeholder="Choose the customer" searchPlaceholder="Search name or phone"
                              onChange={v => { setCustomerId(v); setLines(ls => ls.map(l => l.productId ? { ...l, price: listPrice(l.productId, l.qty, v) } : l)); }}
                              options={customers.map(c => ({ value: c.id, label: nameOf(c), hint: c.phone }))}
                              createLabel={q => (q ? `Add "${q}" as a new customer` : 'Add a new customer')} onCreate={q => setFresh({ name: q, phone: '', fields: {} })} />
              </div>
            )}

            <h3 className="doc-section-title">What they are paying for</h3>
            <div className="doc-lines">
              <div className="doc-line doc-line-head" aria-hidden="true"><span>Product</span><span>Qty</span><span>Price (₦)</span><span className="r">Amount</span><span /></div>
              {lines.map((l, i) => {
                const free = l.productId && freeQ.data ? Math.max(freeQ.data.get(l.productId) ?? 0, 0) : null;
                return (
                  <div key={i} className="doc-line">
                    <div className="dl-product">
                      <SearchSelect aria-label={`Product, line ${i + 1}`} value={l.productId} noun="product" placeholder="Choose a product" searchPlaceholder="Search products"
                                    onChange={v => setLine(i, { productId: v, price: listPrice(v, l.qty || 1, customerId) })}
                                    options={goods.filter(g => g.id === l.productId || !lines.some(x => x.productId === g.id)).map(g => ({ value: g.id, label: g.name, hint: naira(g.selling_price) }))} />
                      {free !== null && <small className={`dl-hint${free < l.qty ? ' is-bad' : ''}`}>{free < l.qty ? `Only ${free} free to keep aside. Get more before they finish paying.` : `${free} free to keep aside`}</small>}
                    </div>
                    <NumberInput aria-label={`Quantity, line ${i + 1}`} value={l.qty} onChange={v => setLine(i, { qty: v, ...(l.price === listPrice(l.productId, l.qty || 1, customerId) ? { price: listPrice(l.productId, v || 1, customerId) } : {}) })} />
                    <NumberInput aria-label={`Price, line ${i + 1}`} placeholder="Price" value={l.price} onChange={v => setLine(i, { price: v })} />
                    <span className="dl-amount">{naira(l.qty * l.price)}</span>
                    {lines.length > 1 ? <button type="button" className="dl-remove" onClick={() => setLines(ls => ls.filter((_, j) => j !== i))} aria-label={`Remove line ${i + 1}`}><Trash2 size={15} /></button> : <span />}
                  </div>
                );
              })}
            </div>
            <button type="button" className="btn-ghost btn-sm" onClick={() => setLines(ls => [...ls, blank])}><Plus size={14} /> Add another product</button>
            <DocTotals rows={[vatRate > 0 && { label: 'Subtotal', value: naira(subtotal) }, vatRate > 0 && { label: `VAT (${vatRate}%)`, value: naira(vat) }]}
                       total={{ label: 'Full price', value: naira(total), tone: 'accent' }}
                       after={[amount > 0 && amount <= total && { label: 'Left to pay after today', value: naira(total - amount) }]} />

            <h3 className="doc-section-title">First payment</h3>
            <div className="grid-2">
              <div className="form-group"><label htmlFor="dep-amount">How much today (₦)</label><NumberInput id="dep-amount" value={amount} placeholder="0" onChange={setAmount} /></div>
              <div className="form-group"><label htmlFor="dep-type">How they are paying</label>
                <select id="dep-type" value={typeId} onChange={e => setTypeId(e.target.value)}>{types.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}</select></div>
              <div className="form-group"><label htmlFor="dep-by">Collect by (optional)</label><input id="dep-by" type="date" min={todayIso()} value={collectBy} onChange={e => setCollectBy(e.target.value)} /></div>
              <div className="form-group"><label htmlFor="dep-ref">Transfer reference (optional)</label><input id="dep-ref" value={reference} onChange={e => setReference(e.target.value)} /></div>
            </div>
            <div className="form-group"><label htmlFor="dep-note">Note (optional)</label><input id="dep-note" value={note} maxLength={200} onChange={e => setNote(e.target.value)} placeholder="e.g. Wants the blue one" /></div>
            <p className="dep-help">The goods are kept aside and the price stays as agreed today. It becomes a sale when they collect.</p>
          </div>
          <div className="modal-footer">
            <button type="button" className="btn-secondary" onClick={onClose}>Cancel</button>
            <button type="submit" className="btn-primary" disabled={busy || !!blocker}>{busy ? 'Saving…' : blocker ?? `Take ${naira(amount)}`}</button>
          </div>
        </form>
      </Modal>
      {approve && <ApprovalModal pending={busy} error={error} onCancel={() => { setApprove(false); setError(null); }} onApprove={(userId, pin) => submit({ userId, pin })} />}
    </>
  );
}

// ---------------------------------------------------------- one customer's deposit
function OneDeposit({ d, customer, payTypes, onClose, onChanged }: {
  d: Deposit; customer?: Customer; payTypes: Lookup[]; onClose: () => void; onChanged: () => Promise<void>;
}) {
  const toast = useToast();
  const { tenant, profile } = useAuth();
  const paysQ = useQuery(() => api.payments(d.id), [d.id, d.paid]);
  const [step, setStep] = useState<'view' | 'pay' | 'cancel'>('view');
  const types = useMoneyTypes(payTypes);
  const typeName = (id: string | null) => payTypes.find(p => p.id === id)?.name ?? 'Payment';
  const canCancel = profile?.role === 'admin' || profile?.role === 'accounts';
  const collectMut = useMutation(api.collect);
  const who = nameOf(customer);
  const rest = left(d);
  const collect = async () => {
    if ((await collectMut.mutate(d.id)) !== null) { toast.success(`${who} has collected. It is now in your sales.`); await onChanged(); }
  };
  const print = () => printReceipt({
    companyName: tenant?.name ?? '', logoUrl: tenant?.logo_url, companyAddress: tenant?.address, tin: tenant?.tin, invoiceNo: d.doc_no, date: new Date(), customerName: who, deposit: true,
    items: d.items.map(i => ({ name: i.name, qty: Number(i.quantity), unitPrice: Number(i.unit_price), amount: Number(i.quantity) * Number(i.unit_price) })),
    ...(Number(d.vat_amount) > 0 ? { subtotal: Number(d.subtotal), vatAmount: Number(d.vat_amount), vatRate: Number(d.vat_rate) } : {}),
    total: Number(d.total), paid: Number(d.paid), balance: rest,
    payments: (paysQ.data ?? []).map(p => ({ name: `${typeName(p.payment_type_id)}, ${when(p.payment_date)}`, amount: Number(p.amount) })),
  });

  if (step === 'pay') return <PayDeposit d={d} who={who} types={types} onClose={() => setStep('view')} onDone={async () => { await onChanged(); setStep('view'); }} />;
  if (step === 'cancel') return <CancelDeposit d={d} who={who} types={types} onClose={() => setStep('view')} onDone={async () => { await onChanged(); setStep('view'); }} />;
  return (
    <Modal onClose={onClose} maxWidth={540}>
      <div className="modal-header"><h2>{who}<span className="modal-sub">{d.doc_no}, started {when(d.created_at)}</span></h2><button className="close-btn" onClick={onClose} aria-label="Close"><X size={18} /></button></div>
      <div className="modal-body">
        {collectMut.error && <ErrorState message={collectMut.error} />}
        <div className="dep-sum">
          <div><span>{d.status === 'cancelled' ? 'Was paid' : rest > 0 && d.status === 'open' ? 'Left to pay' : 'Fully paid'}</span><strong>{naira(rest > 0 && d.status === 'open' ? rest : d.paid)}</strong></div>
          <Badge d={d} /><Bar d={d} /><p>{naira(d.paid)} paid of {naira(d.total)}{d.collect_by ? `. Collect by ${when(d.collect_by)}` : ''}</p>
        </div>
        <h3 className="doc-section-title">Goods kept aside</h3>
        <ul className="dep-list">{d.items.map(i => <li key={i.finished_good_id}><span>{i.name}<small>{Number(i.quantity).toLocaleString()} at {naira(i.unit_price)}</small></span><strong>{naira(Number(i.quantity) * Number(i.unit_price))}</strong></li>)}
          {Number(d.vat_amount) > 0 && <li><span>VAT ({Number(d.vat_rate)}%)</span><strong>{naira(d.vat_amount)}</strong></li>}</ul>
        <h3 className="doc-section-title">Payments</h3>
        {paysQ.error ? <ErrorState message={paysQ.error} onRetry={paysQ.refetch} /> : !paysQ.data ? <Loading label="Loading payments" /> : (
          <ul className="dep-list">{paysQ.data.map(p => <li key={p.id}><span>{when(p.payment_date)}<small>{Number(p.amount) < 0 ? 'Paid back, ' : ''}{typeName(p.payment_type_id)}{p.reference && Number(p.amount) > 0 ? `, ${p.reference}` : ''}</small></span><strong>{Number(p.amount) < 0 ? '-' : ''}{naira(Math.abs(p.amount))}</strong></li>)}</ul>
        )}
        {d.note && <p className="dep-help">{d.note}</p>}
        {d.close_note && <p className="dep-help">Cancelled: {d.close_note}</p>}
        {d.status === 'collected' && profile?.role !== 'cashier' && <Link to="/sales" className="rv-more">See it in your sales</Link>}
        {canCancel && d.status === 'open' && <button type="button" className="btn-ghost btn-sm text-danger dep-cancel" onClick={() => setStep('cancel')}>Cancel this deposit</button>}
      </div>
      <div className="modal-footer">
        <button type="button" className="btn-secondary" onClick={print} disabled={!paysQ.data}><Printer size={16} /> Print slip</button>
        {d.status === 'open' && (rest > 0
          ? <button type="button" className="btn-primary" onClick={() => setStep('pay')}>Add a payment</button>
          : <button type="button" className="btn-primary" onClick={collect} disabled={collectMut.pending}>{collectMut.pending ? 'Saving…' : 'They have collected it'}</button>)}
      </div>
    </Modal>
  );
}

function PayDeposit({ d, who, types, onClose, onDone }: { d: Deposit; who: string; types: Lookup[]; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const rest = left(d);
  const [amount, setAmount] = useState(0);
  const [typeId, setTypeId] = useState(types[0]?.id ?? '');
  const [reference, setReference] = useState('');
  const [ref] = useState(newRef);
  const mut = useMutation(api.pay);
  const over = amount > rest;
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!(amount > 0) || over) return;
    if ((await mut.mutate(d.id, amount, typeId, reference.trim(), ref)) !== null) {
      toast.success(amount >= rest ? `${who} has finished paying. They can collect it now.` : `${naira(amount)} received. ${naira(rest - amount)} left to pay.`);
      onDone();
    }
  };
  return (
    <Modal onClose={onClose} maxWidth={420}>
      <div className="modal-header"><h2>Add a payment</h2><button className="close-btn" onClick={onClose} aria-label="Close"><X size={18} /></button></div>
      <form onSubmit={submit}>
        <div className="modal-body">
          {mut.error && <ErrorState message={mut.error} />}
          <div className="dep-left"><span>{who} has left to pay</span><strong>{naira(rest)}</strong></div>
          <div className="form-group"><label htmlFor="dp-amount">How much today (₦)</label><NumberInput id="dp-amount" autoFocus value={amount} placeholder="0" onChange={setAmount} />
            <div className="dep-quick"><button type="button" className={amount === rest ? 'is-on' : ''} onClick={() => setAmount(rest)}>All of it ({naira(rest)})</button></div></div>
          <div className="grid-2">
            <div className="form-group"><label htmlFor="dp-type">How they are paying</label><select id="dp-type" value={typeId} onChange={e => setTypeId(e.target.value)}>{types.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}</select></div>
            <div className="form-group"><label htmlFor="dp-ref">Reference (optional)</label><input id="dp-ref" value={reference} onChange={e => setReference(e.target.value)} /></div>
          </div>
        </div>
        <div className="modal-footer"><button type="button" className="btn-secondary" onClick={onClose}>Back</button>
          <button type="submit" className="btn-primary" disabled={mut.pending || !(amount > 0) || over}>{mut.pending ? 'Saving…' : over ? `Only ${naira(rest)} is left` : amount > 0 ? `Take ${naira(amount)}` : 'Enter an amount'}</button></div>
      </form>
    </Modal>
  );
}

function CancelDeposit({ d, who, types, onClose, onDone }: { d: Deposit; who: string; types: Lookup[]; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [how, setHow] = useState<'refund' | 'credit'>('refund');
  const [typeId, setTypeId] = useState(types[0]?.id ?? '');
  const [note, setNote] = useState('');
  const mut = useMutation(api.cancel);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if ((await mut.mutate(d.id, how, how === 'refund' ? typeId : null, note.trim())) !== null) {
      toast.success(how === 'refund' ? `Cancelled. Give ${who} ${naira(d.paid)} back.` : `Cancelled. ${who} has ${naira(d.paid)} to spend.`);
      onDone();
    }
  };
  return (
    <Modal onClose={onClose} maxWidth={440}>
      <div className="modal-header"><h2>Cancel this deposit</h2><button className="close-btn" onClick={onClose} aria-label="Close"><X size={18} /></button></div>
      <form onSubmit={submit}>
        <div className="modal-body">
          {mut.error && <ErrorState message={mut.error} />}
          <p className="dep-help is-top">{who} has paid {naira(d.paid)}. The goods go back on sale.</p>
          <fieldset className="dep-how"><legend>What happens to their money?</legend>
            <label><input type="radio" name="how" checked={how === 'refund'} onChange={() => setHow('refund')} /><span>Give it back<small>You return {naira(d.paid)} to them today</small></span></label>
            <label><input type="radio" name="how" checked={how === 'credit'} onChange={() => setHow('credit')} /><span>Keep it as store credit<small>They can spend it on something else later</small></span></label>
          </fieldset>
          {how === 'refund' && <div className="form-group"><label htmlFor="dc-type">Give it back by</label><select id="dc-type" value={typeId} onChange={e => setTypeId(e.target.value)}>{types.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}</select></div>}
          <div className="form-group"><label htmlFor="dc-note">Why is it being cancelled?</label><input id="dc-note" value={note} maxLength={200} onChange={e => setNote(e.target.value)} required /></div>
        </div>
        <div className="modal-footer"><button type="button" className="btn-secondary" onClick={onClose}>Back</button>
          <button type="submit" className="btn-danger" disabled={mut.pending || !note.trim()}>{mut.pending ? 'Saving…' : 'Cancel deposit'}</button></div>
      </form>
    </Modal>
  );
}
