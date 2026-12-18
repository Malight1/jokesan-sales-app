import React, { useEffect, useState } from 'react';
import { Building2, Users, Tags, FlaskConical, Plus, X, Trash2, Send, CreditCard, Check, MapPin, Pencil, Receipt, Copy, Tag, Star, Landmark, Link2, ShieldCheck, ListPlus, Package, FileCheck, MessageCircle, Mail, HelpCircle, Lock, CheckCircle2, Circle, AlertTriangle } from 'lucide-react';
import { whatsappLink } from '../lib/whatsapp';
import ApprovalPinCard from '../components/ApprovalPinCard';
import { useAuth } from '../lib/AuthContext';
import { useSearchParams, Link as RouterLink } from 'react-router-dom';
import PaymentHelp, { HelpTopic } from '../components/PaymentHelp';
import {
  team, tenantApi, lookupsAdmin, lookups, boms, branding, billing, PLANS, ANNUAL_MONTHS_CHARGED, FOUNDING_SPOTS, BillingInterval, MyBilling, PlanUsage, branches as branchesApi, docs,
  materials as materialsApi, finishedGoods as goodsApi, pricing, registers as registersApi, payments as paymentsApi,
  customFieldDefs, compliance, TeamMember, StaffInvite, LookupTable, Lookup, Material, FinishedGood, Branch, PriceList, PriceListItem, CustomerType, Register, IntegrationStatus,
  CustomFieldDef, CustomFieldEntity, EinvoiceReadiness, PaymentProvider, ConnectedProvider,
} from '../lib/api';
import { useQuery, useMutation } from '../lib/hooks';
import { useToast } from '../lib/ToastContext';
import { hasFeature, planFor, effectivePlan, FEATURE_NAME, Feature } from '../lib/features';
import { Loading, ErrorState, Empty } from '../components/DataStates';
import ConfirmDialog from '../components/ConfirmDialog';
import NumberInput from '../components/NumberInput';
import './Settings.scss';
import Modal from '../components/Modal';
import DataTable, { Column } from '../components/DataTable';
import { isRetail, label as bizLabel } from '../retail';

// Where Paystack must send payment notifications for pay links to mark
// invoices paid on their own. Each business pastes it into its own
// Paystack dashboard once (Settings → Payments shows it with a copy button).
const WEBHOOK_URL = `${process.env.REACT_APP_SUPABASE_URL ?? ''}/functions/v1/payments-webhook`;

type Tab = 'business' | 'books' | 'selling' | 'stock' | 'team' | 'branches' | 'billing' | 'payments' | 'types' | 'pricing' | 'recipes' | 'custom_fields' | 'einvoicing';

const GROUPS: { title: string; tabs: { id: Tab; label: string; icon: React.ReactNode }[] }[] = [
  { title: 'Your business', tabs: [
    { id: 'business', label: 'Business', icon: <Building2 size={16} /> },
    { id: 'books', label: 'Tax and books', icon: <Receipt size={16} /> },
    { id: 'branches', label: 'Branches', icon: <MapPin size={16} /> },
    { id: 'team', label: 'Team', icon: <Users size={16} /> },
    { id: 'billing', label: 'Billing', icon: <CreditCard size={16} /> },
  ] },
  { title: 'Selling', tabs: [
    { id: 'selling', label: 'Till and returns', icon: <ShieldCheck size={16} /> },
    { id: 'payments', label: 'Payments', icon: <Landmark size={16} /> },
    { id: 'pricing', label: 'Pricing', icon: <Tag size={16} /> },
  ] },
  { title: 'Stock', tabs: [
    { id: 'stock', label: 'Expiry and reorder', icon: <Package size={16} /> },
    { id: 'recipes', label: 'Recipes', icon: <FlaskConical size={16} /> },
  ] },
  { title: 'Lists and records', tabs: [
    { id: 'types', label: 'Types', icon: <Tags size={16} /> },
    { id: 'custom_fields', label: 'Custom fields', icon: <ListPlus size={16} /> },
    { id: 'einvoicing', label: 'E-invoicing', icon: <FileCheck size={16} /> },
  ] },
];
// These four are one form, saved together; switching between them keeps
// anything typed but not saved yet.
const BUSINESS_TABS: Tab[] = ['business', 'books', 'selling', 'stock'];

const roleOptions = [
  { value: 'admin', label: 'Admin: everything' },
  { value: 'sales', label: 'Sales: orders and customers' },
  { value: 'inventory', label: 'Inventory: stock and production' },
  { value: 'accounts', label: 'Accounts: money and reports' },
  { value: 'cashier', label: 'Cashier: the till only' },
];

// z for a target service level — the database only ever stores and uses
// the raw z number (tenants.reorder_z); this mapping is presentation only.
const SERVICE_LEVELS = [
  { z: 0.84, label: 'A little: less money tied up, may run short' },
  { z: 1.28, label: 'Some' },
  { z: 1.65, label: 'Enough (recommended)' },
  { z: 2.33, label: 'A lot: rarely runs short' },
];

export default function Settings() {
  const { tenant } = useAuth();
  const isMultiBranch = tenant?.type === 'multi_branch';
  // Recipes (BOM) turns raw materials into finished goods — retail buys
  // sellable stock directly (migration 0045) and has no BOM to build.
  const retail = isRetail(tenant);
  const groups = GROUPS.map(g => ({ ...g, tabs: g.tabs.filter(t => (t.id !== 'branches' || isMultiBranch) && (t.id !== 'recipes' || !retail)) }));
  const TABS = groups.flatMap(g => g.tabs);
  // ?tab=payments (etc.) opens a tab directly, e.g. from the till's set-up tip.
  const [params, setParams] = useSearchParams();
  const fromUrl = params.get('tab') as Tab | null;
  // The address decides the section, so links between sections work.
  const tab: Tab = fromUrl && TABS.some(t => t.id === fromUrl) ? fromUrl : 'business';
  const setTab = (t: Tab) => { setParams(t === 'business' ? {} : { tab: t }, { replace: true }); };

  return (
    <div>
      <div className="page-header">
        <div className="page-title"><h1>Settings</h1><p>How {tenant?.name ?? 'your business'} runs on ProfixBook</p></div>
      </div>

      <div className="set-layout">
        <nav className="set-nav" aria-label="Settings sections">
          {groups.map(g => (
            <div key={g.title} className="set-nav-group">
              <p>{g.title}</p>
              {g.tabs.map(t => (
                <button key={t.id} type="button" onClick={() => setTab(t.id)} className={tab === t.id ? 'is-active' : ''}
                        aria-current={tab === t.id ? 'page' : undefined}>
                  {t.icon} {t.label}
                </button>
              ))}
            </div>
          ))}
        </nav>
        <div className="set-pick form-group">
          <label htmlFor="set-section">Section</label>
          <select id="set-section" value={tab} onChange={e => setTab(e.target.value as Tab)}>
            {groups.map(g => (
              <optgroup key={g.title} label={g.title}>
                {g.tabs.map(t => <option key={t.id} value={t.id}>{t.label}</option>)}
              </optgroup>
            ))}
          </select>
        </div>
        <div className="set-body">
      {BUSINESS_TABS.includes(tab) && <BusinessTab section={tab} />}
      {tab === 'team' && <TeamTab isMultiBranch={isMultiBranch} />}
      {tab === 'branches' && isMultiBranch && <BranchesTab />}
      {tab === 'billing' && <BillingTab />}
      {tab === 'payments' && <PaymentsTab />}
      {tab === 'types' && <TypesTab />}
      {tab === 'pricing' && <PricingTab />}
      {tab === 'recipes' && <RecipesTab />}
      {tab === 'custom_fields' && <CustomFieldsTab />}
      {tab === 'einvoicing' && <EinvoicingTab />}
        </div>
      </div>
    </div>
  );
}

// ============================================================
// Branches — multi_branch tenants only
// ============================================================
function BranchesTab() {
  const toast = useToast();
  const branchesQ = useQuery<Branch[]>(() => branchesApi.list(), []);
  const createMut = useMutation((b: { name: string; address?: string | null }) => branchesApi.create(b));
  const updateMut = useMutation((id: string, b: Partial<Branch>) => branchesApi.update(id, b));
  const activeMut = useMutation((id: string, on: boolean) => branchesApi.setActive(id, on));

  // Registers/tills (migration 0026) — "Main till" is created automatically
  // for every branch; this is only for a branch that runs more than one.
  const registersQ = useQuery<Register[]>(() => registersApi.list(), []);
  const createRegMut = useMutation((name: string, branchId: string) => registersApi.create(name, branchId));
  const regActiveMut = useMutation((id: string, on: boolean) => registersApi.setActive(id, on));
  const [showRegModal, setShowRegModal] = useState(false);
  const [regName, setRegName] = useState('');
  const [regBranch, setRegBranch] = useState('');

  const branchName = (id: string) => branchesQ.data?.find(b => b.id === id)?.name ?? 'Not set';

  const openAddRegister = () => { setRegName(''); setRegBranch(branchesQ.data?.[0]?.id ?? ''); setShowRegModal(true); };
  const submitRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!regBranch) { toast.error('Pick a branch.'); return; }
    const res = await createRegMut.mutate(regName.trim(), regBranch);
    if (res) { toast.success('Till added.'); setShowRegModal(false); registersQ.refetch(); }
    else toast.error(createRegMut.error ?? 'Failed.');
  };
  const toggleRegister = async (r: Register) => {
    const res = await regActiveMut.mutate(r.id, !r.is_active);
    if (res !== null) { toast.success(`${r.name} ${r.is_active ? 'deactivated' : 'reactivated'}.`); registersQ.refetch(); }
    else toast.error(regActiveMut.error ?? 'Failed.');
  };

  const [showModal, setShowModal] = useState(false);
  const [editRow, setEditRow] = useState<Branch | null>(null);
  const [name, setName] = useState('');
  const [address, setAddress] = useState('');

  const openCreate = () => { setEditRow(null); setName(''); setAddress(''); setShowModal(true); };
  const openEdit = (b: Branch) => { setEditRow(b); setName(b.name); setAddress(b.address ?? ''); setShowModal(true); };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = editRow
      ? await updateMut.mutate(editRow.id, { name: name.trim(), address: address.trim() || null })
      : await createMut.mutate({ name: name.trim(), address: address.trim() || null });
    if (res) {
      toast.success(editRow ? 'Branch updated.' : 'Branch created.');
      setShowModal(false);
      branchesQ.refetch();
    } else {
      toast.error((editRow ? updateMut.error : createMut.error) ?? 'Failed.');
    }
  };

  const toggle = async (b: Branch) => {
    const res = await activeMut.mutate(b.id, !b.is_active);
    if (res !== null) { toast.success(`${b.name} ${b.is_active ? 'deactivated' : 'reactivated'}.`); branchesQ.refetch(); }
    else toast.error(activeMut.error ?? 'Failed.');
  };

  const branchCols: Column<Branch>[] = [
    { key: 'name', header: 'Name', value: b => b.name, render: b => <strong>{b.name}</strong> },
    { key: 'address', header: 'Address', value: b => b.address || '' },
    { key: 'is_active', header: 'Status', value: b => (b.is_active ? 'Active' : 'Inactive'),
      render: b => b.is_active ? <span className="badge-success">Active</span> : <span className="badge-danger">Inactive</span> },
    { key: 'actions', header: 'Actions', sortable: false, align: 'right', value: () => '',
      render: b => (
        <>
          <button className="btn-ghost btn-sm" onClick={() => openEdit(b)} title="Edit" aria-label={`Edit ${b.name}`}><Pencil size={13} /></button>
          <button className="btn-ghost btn-sm" style={{ color: b.is_active ? '#dc2626' : '#16a34a' }} onClick={() => toggle(b)}>
            {b.is_active ? 'Deactivate' : 'Reactivate'}
          </button>
        </>
      ) },
  ];

  if (branchesQ.loading) return <Loading label="Loading branches…" />;
  if (branchesQ.error) return <ErrorState message={branchesQ.error} onRetry={branchesQ.refetch} />;

  return (
    <div>
      <div className="section-toolbar">
        <p className="section-toolbar-count">{branchesQ.data?.length ?? 0} branch{(branchesQ.data?.length ?? 0) !== 1 ? 'es' : ''}</p>
        <button className="btn-primary" onClick={openCreate}><Plus size={16} /> Add Branch</button>
      </div>

      <div className="alert alert-info" style={{ fontSize: '0.8rem', marginBottom: '1rem' }}>
        New sales/purchases/production are recorded under the branch each staff member is assigned to (see the Team tab). Assign staff to a branch so their records land in the right place.
      </div>

      <DataTable
        columns={branchCols}
        rows={branchesQ.data ?? []}
        getRowKey={b => b.id}
        searchKeys={[b => b.name, b => b.address ?? '']}
        searchPlaceholder="Search branches…"
        emptyMessage="No branches yet."
      />

      <div className="section-toolbar" style={{ marginTop: '1.5rem' }}>
        <p className="section-toolbar-count">Tills. Every branch already has a "Main till". Add another only if a branch runs more than one.</p>
        <button className="btn-secondary" onClick={openAddRegister}><Plus size={16} /> Add till</button>
      </div>
      {!registersQ.loading && (
        <DataTable
          columns={[
            { key: 'name', header: 'Name', value: r => r.name, render: r => <strong>{r.name}</strong> },
            { key: 'branch', header: 'Branch', value: r => branchName(r.branch_id) },
            { key: 'is_active', header: 'Status', value: r => (r.is_active ? 'Active' : 'Inactive'),
              render: r => r.is_active ? <span className="badge-success">Active</span> : <span className="badge-danger">Inactive</span> },
            { key: 'actions', header: 'Actions', sortable: false, align: 'right', value: () => '',
              render: r => (
                <button className="btn-ghost btn-sm" style={{ color: r.is_active ? '#dc2626' : '#16a34a' }} onClick={() => toggleRegister(r)}>
                  {r.is_active ? 'Deactivate' : 'Reactivate'}
                </button>
              ) },
          ] as Column<Register>[]}
          rows={registersQ.data ?? []}
          getRowKey={r => r.id}
          searchKeys={[r => r.name]}
          searchPlaceholder="Search tills…"
          emptyMessage="No tills yet."
        />
      )}

      {showRegModal && (
        <Modal onClose={() => setShowRegModal(false)} maxWidth={380}>
          <div className="modal-header">
            <h2>Add a till</h2>
            <button className="close-btn" onClick={() => setShowRegModal(false)} aria-label="Close"><X size={18} /></button>
          </div>
          <form onSubmit={submitRegister}>
            <div className="modal-body">
              <div className="form-group">
                <label>Branch</label>
                <select value={regBranch} onChange={e => setRegBranch(e.target.value)}>
                  {(branchesQ.data ?? []).map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
                </select>
              </div>
              <div className="form-group">
                <label>Till name</label>
                <input value={regName} onChange={e => setRegName(e.target.value)} required placeholder="e.g. Counter 2" />
              </div>
            </div>
            <div className="modal-footer">
              <button type="button" className="btn-secondary" onClick={() => setShowRegModal(false)}>Cancel</button>
              <button type="submit" className="btn-primary" disabled={createRegMut.pending}>
                {createRegMut.pending ? 'Saving…' : 'Save'}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {showModal && (
        <Modal onClose={() => setShowModal(false)} maxWidth={400}>
            <div className="modal-header">
              <h2>{editRow ? 'Edit Branch' : 'Add Branch'}</h2>
              <button className="close-btn" onClick={() => setShowModal(false)} aria-label="Close"><X size={18} /></button>
            </div>
            <form onSubmit={submit}>
              <div className="modal-body">
                <div className="form-group"><label>Branch Name</label><input value={name} onChange={e => setName(e.target.value)} required placeholder="e.g. Lagos, Abuja Warehouse…" /></div>
                <div className="form-group"><label>Address</label><input value={address} onChange={e => setAddress(e.target.value)} /></div>
              </div>
              <div className="modal-footer">
                <button type="button" className="btn-secondary" onClick={() => setShowModal(false)}>Cancel</button>
                <button type="submit" className="btn-primary" disabled={createMut.pending || updateMut.pending}>
                  {createMut.pending || updateMut.pending ? 'Saving…' : editRow ? 'Update' : 'Save'}
                </button>
              </div>
            </form>
        </Modal>
      )}
    </div>
  );
}

// ============================================================
// Billing — Paystack subscription
// ============================================================
declare global { interface Window { PaystackPop?: any; } }

// Paystack's inline script used to load in index.html on every page,
// render-blocking the landing page for a library only this tab needs.
// Now it loads the first time someone opens Billing.
function loadPaystack(): Promise<void> {
  if (window.PaystackPop) return Promise.resolve();
  const existing = document.getElementById('paystack-js');
  if (existing) return new Promise(res => existing.addEventListener('load', () => res(), { once: true }));
  return new Promise((res, rej) => {
    const el = document.createElement('script');
    el.src = 'https://js.paystack.co/v1/inline.js';
    el.async = true;
    // Not a data- attribute: Paystack reads any of those as "embed me in a
    // form" and throws when there isn't one.
    el.id = 'paystack-js';
    el.onload = () => res();
    el.onerror = () => rej(new Error('Could not load Paystack'));
    document.head.appendChild(el);
  });
}

function BillingTab() {
  const toast = useToast();
  const { tenant, profile, refresh } = useAuth();
  const [busy, setBusy] = useState<string | null>(null);
  const [period, setPeriod] = useState<BillingInterval>('monthly');
  const mine = useQuery<MyBilling>(() => billing.mine(), [tenant?.plan, tenant?.plan_expires_at]);
  useEffect(() => { loadPaystack().catch(() => {}); }, []);
  // Arrived from a locked tool: point at the plan that opens it.
  const [billParams] = useSearchParams();
  const wantPlan = billParams.get('plan');
  const wantFor = FEATURE_NAME[billParams.get('for') as Feature] ?? null;
  useEffect(() => {
    if (!wantPlan) return;
    const t = window.setTimeout(() => document.getElementById(`plan-card-${wantPlan}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 250);
    return () => window.clearTimeout(t);
  }, [wantPlan]);

  const pubKey = process.env.REACT_APP_PAYSTACK_PUBLIC_KEY;
  const testMode = !!pubKey?.startsWith('pk_test');
  // What they last paid for (or 'trial'), and what they're on right now:
  // a trial that ended or a plan that lapsed is Free.
  const currentPlan = tenant?.plan ?? 'trial';
  const onPlan = effectivePlan(tenant);
  const usage = useQuery<PlanUsage>(() => billing.usage(), [onPlan]);
  const trialEnds = tenant?.trial_ends_at ? new Date(tenant.trial_ends_at) : null;
  const planExpires = tenant?.plan_expires_at ? new Date(tenant.plan_expires_at) : null;
  const trialDaysLeft = trialEnds ? Math.max(0, Math.ceil((trialEnds.getTime() - Date.now()) / 86400000)) : 0;
  const paidAndCurrent = currentPlan !== 'trial' && !!planExpires && planExpires.getTime() > Date.now();
  const founding = mine.data?.founding_number ?? null;
  const spotsLeft = mine.data?.spots_left ?? null;

  // What this business pays per month: its founding price if it has one,
  // otherwise today's list price. The server checks the same thing.
  const monthly = (planId: string, fallback: number) => mine.data?.prices?.[planId as keyof MyBilling['prices']] ?? fallback;
  const charge = (m: number) => period === 'annual' ? m * ANNUAL_MONTHS_CHARGED : m;

  const subscribe = (planId: string, amount: number) => {
    if (!pubKey) { toast.error('Paystack key not configured.'); return; }
    if (!window.PaystackPop) { loadPaystack().catch(() => {}); toast.error('Payment is still loading. Try again in a second.'); return; }
    if (!profile?.email) { toast.error('No email on your account.'); return; }

    setBusy(planId);
    const handler = window.PaystackPop.setup({
      key: pubKey,
      email: profile.email,
      amount: amount * 100, // kobo
      currency: 'NGN',
      ref: `PFB-${planId}-${period}-${Date.now()}`,
      // tenant_id lets the server refuse a reference paid by someone else.
      metadata: { plan: planId, interval: period, tenant_id: tenant?.id },
      callback: (resp: any) => {
        billing.verify(resp.reference, planId, period).then(r => {
          if (r.success) {
            toast.success(r.expires ? `Paid. Your plan now runs until ${new Date(r.expires).toLocaleDateString('en-GB')}.` : 'Subscription active.');
            refresh();
            mine.refetch();
          } else toast.error(r.error ?? 'We could not confirm that payment. If you were charged, contact support with the reference.');
          setBusy(null);
        });
      },
      onClose: () => { setBusy(null); toast.info('Payment cancelled.'); },
    });
    handler.openIframe();
  };

  return (
    <div>
      <div className="card set-card">
        <h3 className="rv-h3">Your plan</h3>
        <div style={{ display: 'flex', alignItems: 'center', gap: '1rem', flexWrap: 'wrap' }}>
          <span className="badge-primary" style={{ fontSize: '0.9rem', padding: '0.35rem 0.8rem', textTransform: 'capitalize' }}>{onPlan}</span>
          {onPlan === 'trial' && trialEnds && (
            <span style={{ fontSize: '0.875rem', color: trialDaysLeft <= 3 ? '#dc2626' : '#64748b' }}>
              {trialDaysLeft} day{trialDaysLeft !== 1 ? 's' : ''} left in your free trial. After that you move to Free unless you choose a plan.
            </span>
          )}
          {onPlan === 'free' && currentPlan === 'trial' && (
            <span style={{ fontSize: '0.875rem', color: '#64748b' }}>Your trial has ended.</span>
          )}
          {planExpires && currentPlan !== 'trial' && currentPlan !== 'free' && (
            <span style={{ fontSize: '0.875rem', color: planExpires.getTime() < Date.now() ? '#dc2626' : '#64748b' }}>
              {planExpires.getTime() < Date.now() ? `Your ${currentPlan} plan ended` : 'Paid until'} {planExpires.toLocaleDateString('en-GB')}
            </span>
          )}
        </div>
        {onPlan === 'free' && usage.data && usage.data.product_limit !== null && usage.data.sales_limit !== null && (
          <p style={{ fontSize: '0.85rem', color: '#475569', marginTop: '0.75rem' }}>
            This month: {usage.data.sales_this_month} of {usage.data.sales_limit} sales. Products: {usage.data.products} of {usage.data.product_limit}
            {usage.data.materials > 0 && <>, raw materials: {usage.data.materials} of {usage.data.product_limit}</>}.
          </p>
        )}
        {founding !== null ? (
          <p className="billing-founding" style={{ marginTop: '0.75rem' }}>
            <Star size={14} aria-hidden="true" /> Founding customer #{founding}. Your price is locked in for life.
          </p>
        ) : spotsLeft !== null && spotsLeft > 0 ? (
          <p className="billing-founding" style={{ marginTop: '0.75rem' }}>
            <Star size={14} aria-hidden="true" /> {spotsLeft} of {FOUNDING_SPOTS} founding spots left. Pay now and keep today's price for life, even when prices go up.
          </p>
        ) : null}
        {paidAndCurrent && (
          <p style={{ fontSize: '0.8rem', color: '#64748b', marginTop: '0.6rem' }}>
            Paying again before {planExpires!.toLocaleDateString('en-GB')} adds the time on to the end, so you never lose days you've paid for.
          </p>
        )}
      </div>

      <div role="group" aria-label="Billing period" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '0.4rem', marginBottom: '1rem' }}>
        <button type="button" aria-pressed={period === 'monthly'} className={`${period === 'monthly' ? 'btn-primary' : 'btn-secondary'} btn-sm`}
                onClick={() => setPeriod('monthly')}>Monthly</button>
        <button type="button" aria-pressed={period === 'annual'} className={`${period === 'annual' ? 'btn-primary' : 'btn-secondary'} btn-sm`}
                onClick={() => setPeriod('annual')}>Yearly</button>
        <span style={{ fontSize: '0.8rem', color: '#16a34a', fontWeight: 600 }}>Pay yearly and get 2 months free</span>
      </div>

      <div className="grid-3" style={{ alignItems: 'stretch' }}>
        {PLANS.map(p => {
          const active = onPlan === p.id;
          const m = monthly(p.id, p.price);
          const amount = charge(m);
          return (
            <div key={p.id} id={`plan-card-${p.id}`} className={`card${wantPlan === p.id && !active ? ' plan-card-wanted' : ''}`} style={{ display: 'flex', flexDirection: 'column', border: active ? '2px solid #2563eb' : undefined }}>
              {wantPlan === p.id && !active && wantFor && <span className="plan-card-opens">Opens {wantFor}</span>}
              <h3>{p.name}{active && <span className="badge-primary" style={{ marginLeft: 8, fontSize: '0.7rem' }}>Your plan</span>}</h3>
              <p style={{ color: '#94a3b8', fontSize: '0.8rem', marginBottom: '0.5rem' }}>{p.blurb}</p>
              <div style={{ fontSize: '1.6rem', fontWeight: 700, color: '#0f172a' }}>
                ₦{amount.toLocaleString()}<span style={{ fontSize: '0.8rem', fontWeight: 400, color: '#94a3b8' }}>{p.price === 0 ? ' for ever' : period === 'annual' ? '/year' : '/mo'}</span>
              </div>
              {period === 'annual' && p.price > 0 && (
                <p style={{ fontSize: '0.78rem', color: '#64748b', marginTop: 2 }}>
                  12 months for the price of {ANNUAL_MONTHS_CHARGED}. You save ₦{(m * 12 - amount).toLocaleString()}.
                </p>
              )}
              <ul style={{ listStyle: 'none', margin: '0.9rem 0', padding: 0, display: 'flex', flexDirection: 'column', gap: '0.4rem', flex: 1 }}>
                {p.features.map(f => (
                  <li key={f} style={{ display: 'flex', alignItems: 'flex-start', gap: 6, fontSize: '0.82rem', color: '#475569' }}>
                    <Check size={14} color="#16a34a" style={{ marginTop: 2, flexShrink: 0 }} /> {f}
                  </li>
                ))}
              </ul>
              {p.price === 0 ? (
                <p style={{ fontSize: '0.8rem', color: '#64748b', textAlign: 'center' }}>
                  {active ? 'You are on Free.' : 'Where you land if a paid plan or trial ends. Nothing is deleted.'}
                </p>
              ) : (
                <button className={active ? 'btn-secondary' : 'btn-primary'} disabled={busy !== null}
                  onClick={() => subscribe(p.id, amount)}>
                  {busy === p.id ? 'Opening…' : `${active ? 'Renew' : paidAndCurrent ? 'Switch to ' + p.name : 'Subscribe'} ₦${amount.toLocaleString()}`}
                </button>
              )}
            </div>
          );
        })}
      </div>

      <p style={{ fontSize: '0.78rem', color: '#94a3b8', marginTop: '1rem', textAlign: 'center' }}>
        Secure payment by Paystack. ProfixBook never sees your card details.
        {testMode && ' Test mode: use card 4084 0840 8408 4081, any future date, CVV 408.'}
      </p>
    </div>
  );
}

// ============================================================
// Payments — connect the business's OWN Paystack account so a transfer
// can confirm itself (migration 0027, Phase 5a). Money never passes
// through ProfixBook; this only stores the key (in Supabase Vault, via the
// payments-connect Edge Function) and lets Sales generate "Pay now" links.
// ============================================================
const PROVIDERS: { id: PaymentProvider; name: string; short: string; blurb: string; soon?: boolean }[] = [
  { id: 'monnify', name: 'Moniepoint', short: 'MP', blurb: 'Through Monnify, Moniepoint\'s payment service. Customers pay by transfer, card or USSD into your Moniepoint business account.' },
  { id: 'paystack', name: 'Paystack', short: 'PS', blurb: 'Customers pay by card, transfer or USSD into your Paystack account.' },
  { id: 'opay', name: 'OPay', short: 'OP', blurb: 'Customers pay with their OPay app, a bank transfer or a card into your OPay business account.' },
];

function PaymentsTab() {
  const toast = useToast();
  const statusQ = useQuery<IntegrationStatus>(() => paymentsApi.integrationStatus(), []);
  const { tenant } = useAuth();
  const [connectingTo, setConnectingTo] = useState<PaymentProvider | null>(null);
  const [disconnecting, setDisconnecting] = useState<PaymentProvider | null>(null);
  const [busy, setBusy] = useState(false);
  const [help, setHelp] = useState<HelpTopic | null>(null);
  // Business plan feature: say so BEFORE anyone fetches their keys.
  const allowed = hasFeature(tenant, 'auto_payments');

  if (statusQ.loading) return <Loading label="Checking your payment connections…" />;
  if (statusQ.error) return <ErrorState message={statusQ.error} onRetry={statusQ.refetch} />;

  // A database without 0057 reports one Paystack connection the old way.
  const connected: ConnectedProvider[] = statusQ.data?.providers
    ?? (statusQ.data?.connected ? [{ provider: 'paystack', status: 'live', is_default: true, public_key: statusQ.data.public_key, last_verified_at: statusQ.data.last_verified_at }] : []);
  const conn = (id: PaymentProvider) => connected.find(c => c.provider === id);

  const copyWebhook = async () => {
    try { await navigator.clipboard.writeText(WEBHOOK_URL); toast.success('Webhook URL copied.'); }
    catch { toast.error('Could not copy. Press and hold the link to copy it.'); }
  };

  const makeDefault = async (id: PaymentProvider) => {
    setBusy(true);
    try { await paymentsApi.setDefault(id); toast.success(`${PROVIDERS.find(p => p.id === id)?.name} is now the default.`); statusQ.refetch(); }
    catch (e: any) { toast.error(e.message ?? 'Could not change the default.'); }
    finally { setBusy(false); }
  };

  const confirmDisconnect = async () => {
    if (!disconnecting) return;
    setBusy(true);
    try { await paymentsApi.disconnect(disconnecting); toast.success('Disconnected.'); statusQ.refetch(); }
    catch (e: any) { toast.error(e.message ?? 'Could not disconnect.'); }
    finally { setBusy(false); setDisconnecting(null); }
  };

  return (
    <div>
      <div className="card pay-intro">
        <div className="pay-intro-head">
          <h3><Landmark size={18} /> Get paid online, confirmed automatically</h3>
          <button type="button" className="btn-ghost btn-sm" onClick={() => setHelp('overview')}><HelpCircle size={15} /> How it works</button>
        </div>
        <p>
          Connect the payment accounts you already use. When a customer pays an invoice through a pay link, the money goes straight
          into your own account and the invoice marks itself paid. No bank alert to check, and a fake screenshot can't fool it.
          ProfixBook never holds your money.
        </p>
        <p className="pay-intro-tip">You can connect more than one, for example Moniepoint and Paystack. The one marked <strong>Default</strong> is used unless you choose another.</p>
      </div>

      {!allowed && (
        <div className="card pay-plan">
          <Lock size={18} aria-hidden="true" />
          <div>
            <strong>Online payments are on the {planFor('auto_payments')} plan.</strong>
            <p>Upgrade first, then come back here to connect Moniepoint, OPay or Paystack. You can read the guides now to see what you'll need.</p>
          </div>
          <RouterLink className="btn-primary btn-sm" to="/settings?tab=billing" onClick={() => window.scrollTo(0, 0)}>See plans</RouterLink>
        </div>
      )}

      <div className="pay-grid">
        {PROVIDERS.map(p => {
          const c = conn(p.id);
          return (
            <div key={p.id} className={`card pay-card${c?.is_default ? ' is-default' : ''}${p.soon ? ' is-soon' : ''}`}>
              <div className="pay-card-head">
                <button type="button" className="help-icon-btn pay-help" onClick={() => setHelp(p.id)} aria-label={`How to connect ${p.name}`} title={`How to connect ${p.name}`}>
                  <HelpCircle size={16} />
                </button>
                <span className={`pay-mark pay-mark-${p.id}`} aria-hidden="true">{p.short}</span>
                <div className="pay-card-title">
                  <h3>{p.name}</h3>
                  {c ? (
                    <span className="pay-badges">
                      <span className="badge-success">Connected</span>
                      {c.is_default && <span className="badge-primary">Default</span>}
                      {c.environment === 'sandbox' && <span className="badge-warning">Test mode</span>}
                    </span>
                  ) : p.soon ? <span className="badge-gray">Coming soon</span> : <span className="badge-gray">Not connected</span>}
                </div>
              </div>
              <p className="pay-blurb">{p.blurb}</p>
              {c?.public_key && <p className="pay-meta">Key {c.public_key}{c.contract_code ? ` · Contract ${c.contract_code}` : ''}</p>}
              {c && (
                <ul className="pay-checklist" aria-label={`${p.name} setup`}>
                  <li className="is-done"><CheckCircle2 size={14} aria-hidden="true" /> Keys checked with {p.name}</li>
                  {p.id === 'opay' ? (
                    <li className="is-done"><CheckCircle2 size={14} aria-hidden="true" /> No webhook needed</li>
                  ) : c.webhook_seen_at ? (
                    <li className="is-done"><CheckCircle2 size={14} aria-hidden="true" /> Webhook working (last {new Date(c.webhook_seen_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })})</li>
                  ) : (
                    <li className="is-todo">
                      <Circle size={14} aria-hidden="true" /> Add the webhook URL in {p.id === 'monnify' ? 'Monnify' : 'Paystack'}
                      <button type="button" className="link-inline" onClick={() => setHelp(p.id)}>How?</button>
                      <small>Ticks itself after the first payment comes through.</small>
                    </li>
                  )}
                  {c.environment === 'sandbox' && (
                    <li className="is-warn"><AlertTriangle size={14} aria-hidden="true" /> <span>Test mode: no real money moves. Update to live keys when you're ready.</span></li>
                  )}
                  {(c.payments_count ?? 0) > 0 && (
                    <li className="is-done"><CheckCircle2 size={14} aria-hidden="true" /> {c.payments_count} {c.payments_count === 1 ? 'payment' : 'payments'} received</li>
                  )}
                </ul>
              )}

              {!p.soon && (
                <div className="pay-actions">
                  {!c && allowed && <button type="button" className="btn-primary btn-sm" onClick={() => setConnectingTo(p.id)}>Connect {p.name}</button>}
                  {!c && <button type="button" className="btn-ghost btn-sm" onClick={() => setHelp(p.id)}><HelpCircle size={13} /> What do I need?</button>}
                  {c && !c.is_default && <button type="button" className="btn-secondary btn-sm" disabled={busy} onClick={() => makeDefault(p.id)}><Star size={13} /> Make default</button>}
                  {c && <button type="button" className="btn-ghost btn-sm" onClick={() => setConnectingTo(p.id)}>Update keys</button>}
                  {c && <button type="button" className="btn-ghost btn-sm pay-danger" onClick={() => setDisconnecting(p.id)}>Disconnect</button>}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {connected.length > 0 && <TillTransferRule />}

      <div className="card" style={{ marginTop: '1.25rem' }}>
        <h3 style={{ marginBottom: '0.75rem', display: 'flex', alignItems: 'center', gap: 8 }}>
          <Link2 size={18} color="#2563eb" /> One more step for each account you connect
        </h3>
        <p style={{ fontSize: '0.85rem', color: '#475569', lineHeight: 1.55, marginBottom: '0.75rem' }}>
          Paste this <strong>webhook URL</strong> into the provider's dashboard. Without it, the provider can't tell ProfixBook that a customer has paid.
        </p>
        <div className="invite-share-link" style={{ marginBottom: '0.75rem' }}>
          <input readOnly value={WEBHOOK_URL} aria-label="Webhook URL" onFocus={e => e.currentTarget.select()} />
          <button type="button" className="btn-secondary btn-sm" onClick={copyWebhook}><Copy size={14} /> Copy</button>
        </div>
        <ul className="pay-steps">
          <li><strong>Moniepoint (Monnify):</strong> Monnify dashboard → Developer → Webhook URLs → <em>Transaction Completion</em>.</li>
          <li><strong>Paystack:</strong> Paystack dashboard → Settings → API Keys &amp; Webhooks → <em>Webhook URL</em>.</li>
          <li><strong>OPay:</strong> nothing to paste. ProfixBook tells OPay where to send each confirmation.</li>
          <li>Then, on an unpaid invoice (Sales Orders, or a customer's account under Customers), tap <strong>Pay link</strong>. It opens WhatsApp with the link ready to send.</li>
        </ul>
      </div>

      {help && (
        <PaymentHelp topic={help} webhookUrl={WEBHOOK_URL} onClose={() => setHelp(null)}
          onConnect={allowed && help !== 'overview' && help !== 'till' && !conn(help as PaymentProvider)
            ? () => { const t = help as PaymentProvider; setHelp(null); setConnectingTo(t); } : undefined} />
      )}

      {connectingTo && (
        <ConnectProviderModal provider={connectingTo} onClose={() => setConnectingTo(null)}
          onDone={() => { setConnectingTo(null); statusQ.refetch(); }} />
      )}
      {disconnecting && (
        <ConfirmDialog
          title="Disconnect payment account"
          message={<>Disconnect <strong>{PROVIDERS.find(p => p.id === disconnecting)?.name}</strong>? New pay links won't use it. Payments already received stay recorded.</>}
          confirmLabel="Disconnect"
          pending={busy}
          onConfirm={confirmDisconnect}
          onCancel={() => setDisconnecting(null)}
        />
      )}
    </div>
  );
}

// At the till: cashiers must take transfers through confirmed "Pay by
// transfer" (migration 0058). The database enforces it too.
function TillTransferRule() {
  const toast = useToast();
  const { tenant, refresh } = useAuth();
  const [saving, setSaving] = useState(false);
  if (!tenant || tenant.require_confirmed_transfer === undefined) return null;
  const on = !!tenant.require_confirmed_transfer;
  const toggle = async () => {
    setSaving(true);
    try {
      await tenantApi.update(tenant.id, { require_confirmed_transfer: !on });
      await refresh();
      toast.success(!on ? 'Cashiers now have to use Pay by transfer for transfers.' : 'Cashiers can record transfers without confirmation again.');
    } catch (e: any) { toast.error(e.message ?? 'Could not save.'); }
    finally { setSaving(false); }
  };
  return (
    <div className="card" style={{ marginTop: '1.25rem' }}>
      <h3 style={{ marginBottom: '0.4rem', display: 'flex', alignItems: 'center', gap: 8 }}>
        <ShieldCheck size={18} color="#2563eb" /> Pay by transfer at the till
      </h3>
      <p style={{ fontSize: '0.85rem', color: '#475569', lineHeight: 1.55, marginBottom: '0.75rem' }}>
        At the till, <strong>Pay by transfer</strong> shows the customer an account number (or a QR code) for that sale, and the sale
        completes only when your provider confirms the money arrived. A fake transfer screenshot can't get past it.
      </p>
      <label style={{ display: 'flex', alignItems: 'flex-start', gap: 8, fontSize: '0.85rem', cursor: 'pointer' }}>
        <input type="checkbox" checked={on} onChange={toggle} disabled={saving} style={{ width: 'auto', marginTop: 3 }} />
        <span>
          Cashiers must use Pay by transfer for every transfer
          <small className="setting-hint">Hides the plain "Transfer" button from cashiers, so a transfer can only be recorded once the money is confirmed. Cash and card still work as normal.</small>
        </span>
      </label>
    </div>
  );
}

function ConnectProviderModal({ provider, onClose, onDone }: { provider: PaymentProvider; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [keys, setKeys] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement>) => setKeys(v => ({ ...v, [k]: e.target.value }));
  const name = PROVIDERS.find(p => p.id === provider)?.name ?? provider;

  const fields = provider === 'opay'
    ? [
        { k: 'publicKey', label: 'Public key', ph: 'OPAYPUB…', secret: false },
        { k: 'secretKey', label: 'Secret key', ph: 'OPAYPRV…', secret: true },
        { k: 'merchantId', label: 'Merchant ID', ph: 'e.g. 256612345678901', secret: false },
      ]
    : provider === 'monnify'
    ? [
        { k: 'apiKey', label: 'API key', ph: 'MK_PROD_… (or MK_TEST_… to try it first)', secret: false },
        { k: 'secretKey', label: 'Secret key', ph: 'From the same page', secret: true },
        { k: 'contractCode', label: 'Contract code', ph: 'e.g. 1234567890', secret: false },
      ]
    : [
        { k: 'secretKey', label: 'Secret key', ph: 'sk_live_… or sk_test_…', secret: true },
        { k: 'publicKey', label: 'Public key', ph: 'pk_live_… or pk_test_…', secret: false },
      ];
  const [environment, setEnvironment] = useState<'live' | 'sandbox'>('live');
  const [showGuide, setShowGuide] = useState(false);
  const ready = fields.every(f => (keys[f.k] ?? '').trim());

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ready) { toast.error('Fill in every field.'); return; }
    setSaving(true);
    const trimmed = Object.fromEntries(Object.entries(keys).map(([k, v]) => [k, v.trim()]));
    const res = await paymentsApi.connect(provider, provider === 'opay' ? { ...trimmed, environment } : trimmed);
    setSaving(false);
    if (res.error) { toast.error(res.error); return; }
    toast.success(`${name} connected. Invoices can now get a pay link.`);
    onDone();
  };

  return (
    <>
    {showGuide && <PaymentHelp topic={provider} webhookUrl={WEBHOOK_URL} onClose={() => setShowGuide(false)} />}
    <Modal onClose={onClose} maxWidth={460}>
      <div className="modal-header">
        <h2>Connect {name}</h2>
        <button className="close-btn" onClick={onClose} aria-label="Close"><X size={18} /></button>
      </div>
      <form onSubmit={submit}>
        <div className="modal-body">
          <p className="setting-hint" style={{ marginTop: 0, marginBottom: '1rem' }}>
            {provider === 'monnify'
              ? 'Find these in your Monnify dashboard under Developer → API Keys & Contracts. You need a Monnify business account (Moniepoint\'s payment service) first.'
              : provider === 'opay'
              ? 'Find these in your OPay Business dashboard under Developer → API Keys & Webhooks. You need an OPay merchant account first.'
              : 'Find these in your Paystack dashboard under Settings → API Keys & Webhooks.'}
            {' '}Your secret key is checked once, then locked away. Nobody at ProfixBook can read it.
            {' '}<button type="button" className="link-inline" onClick={() => setShowGuide(true)}>Step-by-step guide</button>
          </p>
          {provider === 'opay' && (
            <div className="form-group">
              <label htmlFor="pk-env">Keys are for</label>
              <select id="pk-env" value={environment} onChange={e => setEnvironment(e.target.value as 'live' | 'sandbox')}>
                <option value="live">Real payments (live keys)</option>
                <option value="sandbox">Testing (sandbox keys)</option>
              </select>
            </div>
          )}
          {fields.map(f => (
            <div className="form-group" key={f.k}>
              <label htmlFor={`pk-${f.k}`}>{f.label}</label>
              <input id={`pk-${f.k}`} type={f.secret ? 'password' : 'text'} autoComplete="off" value={keys[f.k] ?? ''} onChange={set(f.k)} placeholder={f.ph} />
            </div>
          ))}
        </div>
        <div className="modal-footer">
          <button type="button" className="btn-secondary" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn-primary" disabled={saving || !ready}>{saving ? 'Checking the keys…' : `Connect ${name}`}</button>
        </div>
      </form>
    </Modal>
    </>
  );
}

// ============================================================
// Business & Profile
// ============================================================
function BusinessTab({ section }: { section: Tab }) {
  const toast = useToast();
  const { tenant, refresh } = useAuth();
  const isMultiBranch = tenant?.type === 'multi_branch';
  const [name, setName] = useState(tenant?.name ?? '');
  const [currency, setCurrency] = useState(tenant?.currency ?? 'NGN');
  const [vatEnabled, setVatEnabled] = useState(tenant?.vat_enabled ?? false);
  const [vatRate, setVatRate] = useState(tenant?.vat_rate ?? 7.5);
  const [tin, setTin] = useState(tenant?.tin ?? '');
  // Books closed up to a date (migration 0060). Only offered once the
  // database has the column.
  const hasBooksClosed = tenant?.books_closed_until !== undefined;
  const [booksClosed, setBooksClosed] = useState(tenant?.books_closed_until ?? '');
  // Usual payment terms for invoices (migration 0062).
  const hasTerms = tenant?.payment_terms_days !== undefined;
  const [terms, setTerms] = useState(tenant?.payment_terms_days == null ? '' : String(tenant.payment_terms_days));
  const yesterday = (() => { const d = new Date(); d.setDate(d.getDate() - 1); return d.toISOString().slice(0, 10); })();
  // E-invoicing (NRS) readiness (migration 0035, Phase 7c).
  const hasEinvoiceFields = tenant?.rc_number !== undefined;
  const [rcNumber, setRcNumber] = useState(tenant?.rc_number ?? '');
  const [bizAddress, setBizAddress] = useState(tenant?.address ?? '');
  // Invoice numbering and expiry settings (migrations 0021/0022). Only
  // offered once the database has them.
  const hasExpirySettings = tenant?.expiry_warning_days !== undefined;
  const [warnDays, setWarnDays] = useState(tenant?.expiry_warning_days ?? 60);
  const [allowExpired, setAllowExpired] = useState(!!tenant?.allow_expired_sale);
  // How far a cashier may go with a return (migration 0024).
  const hasReturnPolicy = tenant?.cashier_returns !== undefined;
  const [cashierReturns, setCashierReturns] = useState<'none' | 'same_day_own' | 'any'>(tenant?.cashier_returns ?? 'same_day_own');
  // Shifts and cash-up (migration 0026).
  const hasShiftRules = tenant?.shift_rules !== undefined;
  const [tillRequired, setTillRequired] = useState(!!tenant?.shift_rules?.required_for?.includes('sales'));
  const [varianceAlert, setVarianceAlert] = useState(tenant?.shift_rules?.variance_alert ?? 1000);
  const [payOutLimit, setPayOutLimit] = useState(tenant?.shift_rules?.pay_out_limit ?? 5000);
  // Printed on a proforma invoice only (migration 0028, Phase 6a).
  const hasBankDetails = tenant?.bank_details !== undefined;
  const [bankName, setBankName] = useState(tenant?.bank_details?.bank_name ?? '');
  const [bankAccountName, setBankAccountName] = useState(tenant?.bank_details?.account_name ?? '');
  const [bankAccountNumber, setBankAccountNumber] = useState(tenant?.bank_details?.account_number ?? '');
  // Smart reorder suggestions (migration 0034, Phase 7a).
  const hasReorderSettings = tenant?.reorder_z !== undefined;
  const [reorderZ, setReorderZ] = useState(tenant?.reorder_z ?? 1.65);
  const [reorderCoverDays, setReorderCoverDays] = useState(tenant?.reorder_cover_days ?? 14);
  const [reorderDefaultLead, setReorderDefaultLead] = useState(tenant?.reorder_default_lead_days ?? 7);
  // The business code at the front of every document number (0051).
  const codeQ = useQuery<string | null>(() => docs.code().catch(() => null), []);
  const [docCode, setDocCode] = useState<string | null>(null);
  const shownCode = docCode ?? codeQ.data ?? '';

  const saveBiz = useMutation((id: string, patch: any) => tenantApi.update(id, patch));
  const [uploadingLogo, setUploadingLogo] = useState(false);

  const uploadLogo = async (file: File) => {
    if (!tenant) return;
    setUploadingLogo(true);
    try {
      const url = await branding.uploadLogo(tenant.id, file);
      await tenantApi.update(tenant.id, { logo_url: url });
      toast.success('Logo uploaded. It will appear on your invoices.');
      refresh();
    } catch (e: any) {
      toast.error(e.message ?? 'Logo upload failed.');
    } finally {
      setUploadingLogo(false);
    }
  };

  const submitBusiness = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!tenant) return;
    if (!name.trim()) { toast.error('Enter your business name.'); return; }
    const days = Math.round(Number(warnDays) || 0);
    if (hasExpirySettings && (days < 1 || days > 730)) { toast.error('Expiry warning must be between 1 and 730 days.'); return; }
    if (hasBooksClosed && booksClosed && booksClosed > yesterday) { toast.error('Close the books up to yesterday at the latest.'); return; }
    const res = await saveBiz.mutate(tenant.id, {
      name: name.trim(), currency, vat_enabled: vatEnabled, vat_rate: Number(vatRate) || 0, tin: tin.trim() || null,
      ...(hasBooksClosed ? { books_closed_until: booksClosed || null } : {}),
      ...(hasTerms ? { payment_terms_days: terms === '' ? null : Math.min(365, Number(terms)) } : {}),
      ...(hasExpirySettings ? { expiry_warning_days: days, allow_expired_sale: allowExpired } : {}),
      ...(hasReturnPolicy ? { cashier_returns: cashierReturns } : {}),
      ...(hasShiftRules ? {
        shift_rules: {
          required_for: tillRequired ? ['sales'] : [],
          blind_count: tenant?.shift_rules?.blind_count ?? true,
          variance_alert: Number(varianceAlert) || 0,
          pay_out_limit: Number(payOutLimit) || 0,
        },
      } : {}),
      ...(hasBankDetails ? {
        bank_details: { bank_name: bankName.trim(), account_name: bankAccountName.trim(), account_number: bankAccountNumber.trim() },
      } : {}),
      ...(hasReorderSettings ? {
        reorder_z: Number(reorderZ) || 1.65,
        reorder_cover_days: Math.round(Number(reorderCoverDays) || 14),
        reorder_default_lead_days: Math.round(Number(reorderDefaultLead) || 7),
      } : {}),
      ...(hasEinvoiceFields ? { rc_number: rcNumber.trim() || null, address: bizAddress.trim() || null } : {}),
    });
    if (res === null) { toast.error(saveBiz.error ?? 'Update failed.'); return; }
    if (docCode !== null && docCode.trim() && docCode.trim() !== codeQ.data) {
      try {
        await docs.setCode(docCode.trim());
        setDocCode(null);
        codeQ.refetch();
      } catch (err: any) {
        toast.error(`Settings saved, but the business code wasn't: ${err?.message ?? 'unknown error'}`);
        refresh();
        return;
      }
    }
    toast.success('Settings saved.');
    refresh();
  };

  const taxNote = vatEnabled ? `${vatRate}% is added to what you sell and shown on invoices.` : 'Only turn this on if you are registered for VAT.';

  return (
    <form onSubmit={submitBusiness} className="set-form" noValidate>
      {section === 'business' && (
        <>
          <SetCard title="Business details" hint="Printed at the top of every invoice, receipt and quote.">
            <div className="set-logo">
              <div className="set-logo-box">
                {tenant?.logo_url ? <img src={tenant.logo_url} alt="Your logo" /> : <span>No logo</span>}
              </div>
              <label className="btn-secondary btn-sm set-upload">
                {uploadingLogo ? 'Uploading…' : tenant?.logo_url ? 'Change logo' : 'Upload logo'}
                <input type="file" accept="image/png,image/jpeg" className="sr-only" disabled={uploadingLogo}
                  onChange={e => { const f = e.target.files?.[0]; if (f) uploadLogo(f); }} />
              </label>
              <small className="form-hint">PNG or JPG. Saved as soon as you pick it.</small>
            </div>
            <div className="grid-2">
              <div className="form-group">
                <label htmlFor="biz-name">Business name</label>
                <input id="biz-name" value={name} onChange={e => setName(e.target.value)} required />
              </div>
              <div className="form-group">
                <label htmlFor="biz-currency">Currency</label>
                <select id="biz-currency" value={currency} onChange={e => setCurrency(e.target.value)}>
                  <option value="NGN">₦ Nigerian Naira (NGN)</option>
                  <option value="GHS">₵ Ghanaian Cedi (GHS)</option>
                  <option value="KES">KSh Kenyan Shilling (KES)</option>
                  <option value="USD">$ US Dollar (USD)</option>
                </select>
              </div>
            </div>
            {hasEinvoiceFields && (
              <div className="form-group">
                <label htmlFor="biz-address">Address</label>
                <input id="biz-address" value={bizAddress} onChange={e => setBizAddress(e.target.value)} placeholder="Street, city, state" />
              </div>
            )}
          </SetCard>

          {hasBankDetails && (
            <SetCard title="Bank account customers pay into" hint="Shown on quotes, on invoices that still have a balance, and in payment requests.">
              <div className="grid-2">
                <div className="form-group">
                  <label htmlFor="biz-bank">Bank</label>
                  <input id="biz-bank" value={bankName} onChange={e => setBankName(e.target.value)} placeholder="e.g. Access Bank" />
                </div>
                <div className="form-group">
                  <label htmlFor="biz-acct">Account number</label>
                  <input id="biz-acct" value={bankAccountNumber} inputMode="numeric" maxLength={14} onChange={e => setBankAccountNumber(e.target.value)} />
                </div>
              </div>
              <div className="form-group">
                <label htmlFor="biz-acct-name">Account name</label>
                <input id="biz-acct-name" value={bankAccountName} onChange={e => setBankAccountName(e.target.value)} />
              </div>
            </SetCard>
          )}

          {((!codeQ.loading && codeQ.data) || (hasTerms && hasFeature(tenant, 'debt_tools'))) && (
            <SetCard title="Invoices">
              <div className="grid-2">
                {!codeQ.loading && codeQ.data && (
                  <div className="form-group">
                    <label htmlFor="doc-code">Business code</label>
                    <input id="doc-code" value={shownCode} maxLength={6}
                           onChange={e => setDocCode(e.target.value.replace(/[^A-Za-z0-9]/g, '').toUpperCase())} />
                    <small className="form-hint">
                      2 to 6 letters or numbers at the front of each invoice number, like {shownCode || codeQ.data}-INV-000123. Numbers already issued never change.
                    </small>
                  </div>
                )}
                {hasTerms && hasFeature(tenant, 'debt_tools') && (
                  <div className="form-group">
                    <label htmlFor="pay-terms">Days customers have to pay</label>
                    <input id="pay-terms" inputMode="numeric" value={terms} placeholder="0 (pay straight away)"
                           onChange={e => setTerms(e.target.value.replace(/[^\d]/g, '').slice(0, 3))} />
                    <small className="form-hint">Sets the due date on each invoice, unless the customer has their own terms.</small>
                  </div>
                )}
              </div>
            </SetCard>
          )}
          <p className="set-aside">Looking for your name or password? They are on <RouterLink to="/profile">My Profile</RouterLink>.</p>
        </>
      )}

      {section === 'books' && (
        <>
          <SetCard title="VAT and tax numbers">
            <Toggle checked={vatEnabled} onChange={setVatEnabled} label="Charge VAT on sales" hint={taxNote} />
            {vatEnabled && (
              <div className="form-group set-narrow">
                <label htmlFor="vat-rate">VAT rate (%)</label>
                <NumberInput id="vat-rate" value={vatRate} onChange={setVatRate} />
              </div>
            )}
            <div className="grid-2">
              <div className="form-group">
                <label htmlFor="biz-tin">Tax number (TIN)</label>
                <input id="biz-tin" value={tin} onChange={e => setTin(e.target.value)} placeholder="e.g. 01234567-0001" />
                <small className="form-hint">Shown on your invoices.</small>
              </div>
              {hasEinvoiceFields && (
                <div className="form-group">
                  <label htmlFor="biz-rc">CAC number (RC)</label>
                  <input id="biz-rc" value={rcNumber} onChange={e => setRcNumber(e.target.value)} placeholder="e.g. RC1234567" />
                </div>
              )}
            </div>
          </SetCard>
          {hasBooksClosed && hasFeature(tenant, 'accounting') && (
            <SetCard title="Close finished months" hint="Once your VAT is filed or your accountant has the figures, close the month so the numbers can't change.">
              <div className="form-group set-narrow">
                <label htmlFor="books-closed">Books closed up to</label>
                <input id="books-closed" type="date" value={booksClosed} max={yesterday} onChange={e => setBooksClosed(e.target.value)} />
              </div>
              <small className="form-hint">
                Nobody can add, change or void anything dated on or before this day. Clear the date to open the books again. Every change is in the activity log.
              </small>
            </SetCard>
          )}
        </>
      )}

      {section === 'selling' && (
        <>
          {hasShiftRules && (
            <SetCard title="Opening and closing the till">
              <Toggle checked={tillRequired} onChange={setTillRequired} label="Staff must open the till before selling"
                hint={<>They count the cash drawer at the start and end of a shift, and ProfixBook shows if any money is short. This applies to admins too.
                  {isMultiBranch ? ' Add a till for each branch under Branches first.' : ''}</>} />
              {tillRequired && (
                <div className="grid-2">
                  <div className="form-group">
                    <label htmlFor="variance-alert">Warn me if cash is off by more than (₦)</label>
                    <NumberInput id="variance-alert" value={varianceAlert} onChange={setVarianceAlert} />
                  </div>
                  <div className="form-group">
                    <label htmlFor="payout-limit">Ask for a manager PIN to pay out more than (₦)</label>
                    <NumberInput id="payout-limit" value={payOutLimit} onChange={setPayOutLimit} />
                  </div>
                </div>
              )}
            </SetCard>
          )}
          {hasReturnPolicy && (
            <SetCard title="Returns" hint="A return puts the goods back in stock and gives the customer their money or store credit. Admins and accounts can always do returns.">
              <div className="form-group">
                <label htmlFor="cashier-returns">What cashiers can return</label>
                <select id="cashier-returns" value={cashierReturns} onChange={e => setCashierReturns(e.target.value as typeof cashierReturns)}>
                  <option value="same_day_own">Their own sales, same day (recommended)</option>
                  <option value="any">Any sale, from any day</option>
                  <option value="none">Nothing, only admin or accounts</option>
                </select>
              </div>
            </SetCard>
          )}
        </>
      )}

      {section === 'stock' && (
        <>
          {hasExpirySettings && (
            <SetCard title="Expiry dates">
              <div className="form-group set-narrow">
                <label htmlFor="warn-days">Warn me this many days before</label>
                <NumberInput id="warn-days" value={warnDays} onChange={setWarnDays} />
              </div>
              <Toggle checked={allowExpired} onChange={setAllowExpired} label="Let the till sell expired stock"
                hint="Not recommended. NAFDAC can sanction the sale of expired products." />
            </SetCard>
          )}
          {hasReorderSettings && (
            <SetCard title="Reorder suggestions" hint="How ProfixBook works out when to buy again, and how much.">
              <div className="form-group">
                <label htmlFor="reorder-z">How much spare stock to keep</label>
                <select id="reorder-z" value={reorderZ} onChange={e => setReorderZ(Number(e.target.value))}>
                  {SERVICE_LEVELS.map(l => <option key={l.z} value={l.z}>{l.label}</option>)}
                </select>
              </div>
              <div className="grid-2">
                <div className="form-group">
                  <label htmlFor="reorder-cover">Days each order should last</label>
                  <NumberInput id="reorder-cover" value={reorderCoverDays} onChange={setReorderCoverDays} />
                </div>
                <div className="form-group">
                  <label htmlFor="reorder-lead">Days a supplier usually takes</label>
                  <NumberInput id="reorder-lead" value={reorderDefaultLead} onChange={setReorderDefaultLead} />
                  <small className="form-hint">Used until ProfixBook has learned it from a supplier's real deliveries.</small>
                </div>
              </div>
            </SetCard>
          )}
        </>
      )}

      <div className="set-save">
        <button className="btn-primary" type="submit" disabled={saveBiz.pending}>
          {saveBiz.pending ? 'Saving…' : 'Save changes'}
        </button>
      </div>
    </form>
  );
}

function SetCard({ title, hint, children }: { title: string; hint?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="card set-card">
      <h3>{title}</h3>
      {hint && <p className="set-hint">{hint}</p>}
      {children}
    </section>
  );
}

function Toggle({ checked, onChange, label, hint }: { checked: boolean; onChange: (on: boolean) => void; label: string; hint?: React.ReactNode }) {
  return (
    <label className="set-toggle">
      <span><strong>{label}</strong>{hint && <small>{hint}</small>}</span>
      <input type="checkbox" role="switch" checked={checked} onChange={e => onChange(e.target.checked)} />
      <i aria-hidden="true" />
    </label>
  );
}

// ============================================================
// Team — members, roles, invites
// ============================================================
const ROLE_NAME: Record<string, string> = { admin: 'Admin', sales: 'Sales', inventory: 'Inventory', accounts: 'Accounts', cashier: 'Cashier (till only)' };

// What the admin sends on WhatsApp. The link does all the work: the
// teammate opens it, picks a password and is inside the business. No
// email has to arrive, and no "Create Account" form to get wrong (0053).
function inviteMessage(link: string, role: string, tenantName: string): string {
  return `Hello! You've been added to *${tenantName}* on ProfixBook as ${ROLE_NAME[role] ?? role}.\n\n` +
    `Tap this link to set your password and join:\n${link}\n\n` +
    `Please don't use "Create Account" on the sign-in page, that makes a separate business.`;
}

async function copyToClipboard(text: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true; } catch { return false; }
}

export function TeamTab({ isMultiBranch }: { isMultiBranch: boolean }) {
  const toast = useToast();
  const { profile, tenant } = useAuth();
  const membersQ = useQuery<TeamMember[]>(() => team.members(), []);
  const invitesQ = useQuery<StaffInvite[]>(() => team.invites(), []);
  const branchesQ = useQuery<Branch[]>(() => branchesApi.list(), [], { cacheKey: 'settings-branches' });

  const roleMut = useMutation((id: string, role: string) => team.setRole(id, role));
  const activeMut = useMutation((id: string, on: boolean) => team.setActive(id, on));
  const branchMut = useMutation((id: string, branchId: string | null) => team.setBranch(id, branchId));
  const inviteMut = useMutation((email: string, role: string, branchId: string | null) => team.invite(email, role, branchId));
  const revokeMut = useMutation(team.revokeInvite);

  const [showInvite, setShowInvite] = useState(false);
  const [invEmail, setInvEmail] = useState('');
  const [invRole, setInvRole] = useState('sales');
  const [invBranch, setInvBranch] = useState('');
  const [deactivating, setDeactivating] = useState<TeamMember | null>(null);
  const [revoking, setRevoking] = useState<StaffInvite | null>(null);
  const [sharing, setSharing] = useState<StaffInvite | null>(null);
  // A freshly created invite is emailed straight away; re-sharing an old
  // one from Pending Invites only emails if the admin taps "Send email".
  const [sharingFresh, setSharingFresh] = useState(false);

  const branchName = (id: string | null) => branchesQ.data?.find(b => b.id === id)?.name ?? 'Not set';

  const changeRole = async (m: TeamMember, role: string) => {
    const res = await roleMut.mutate(m.id, role);
    if (res !== null) { toast.success(`${m.full_name ?? m.email} is now ${role}.`); membersQ.refetch(); }
    else toast.error(roleMut.error ?? 'Role change failed.');
  };

  const changeBranch = async (m: TeamMember, branchId: string) => {
    const res = await branchMut.mutate(m.id, branchId || null);
    if (res !== null) { toast.success(`${m.full_name ?? m.email} moved to ${branchName(branchId)}.`); membersQ.refetch(); }
    else toast.error(branchMut.error ?? 'Failed.');
  };

  const confirmDeactivate = async () => {
    if (!deactivating) return;
    const res = await activeMut.mutate(deactivating.id, false);
    if (res !== null) { toast.success('User deactivated.'); membersQ.refetch(); }
    else toast.error(activeMut.error ?? 'Failed.');
    setDeactivating(null);
  };

  const reactivate = async (m: TeamMember) => {
    const res = await activeMut.mutate(m.id, true);
    if (res !== null) { toast.success('User reactivated.'); membersQ.refetch(); }
    else toast.error(activeMut.error ?? 'Failed.');
  };

  const sendInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    const email = invEmail.trim().toLowerCase();
    if (!email) return;

    const alreadyMember = membersQ.data?.some(m => (m.email ?? '').toLowerCase() === email);
    if (alreadyMember) { toast.error('That email already belongs to someone on your team.'); return; }

    // Inviting the same person again means "send it again", not an error.
    const existing = invitesQ.data?.find(i => i.email.toLowerCase() === email);
    if (existing) {
      setShowInvite(false); setInvEmail('');
      toast.info(`${email} was already invited. Sending their join link again.`);
      setSharingFresh(true);
      setSharing(existing);
      return;
    }

    const res = await inviteMut.mutate(email, invRole, invBranch || null);
    if (res) {
      setShowInvite(false); setInvEmail(''); setInvRole('sales'); setInvBranch('');
      invitesQ.refetch();
      setSharingFresh(true);
      setSharing(res);
    } else {
      const msg = inviteMut.error ?? '';
      toast.error(msg.includes('duplicate key') || msg.includes('idx_invites_unique_pending')
        ? 'There is already a pending invite for that email.' : msg || 'Invite failed.');
    }
  };

  const confirmRevoke = async () => {
    if (!revoking) return;
    const res = await revokeMut.mutate(revoking.id);
    if (res !== null) { toast.success('Invite revoked.'); invitesQ.refetch(); }
    else toast.error(revokeMut.error ?? 'Failed.');
    setRevoking(null);
  };

  const memberCols: Column<TeamMember>[] = [
    { key: 'full_name', header: 'Name', value: m => m.full_name ?? '',
      render: m => (
        <>
          <strong>{m.full_name || m.email || 'Team member'}</strong>
          {m.id === profile?.id && <span className="badge-primary" style={{ marginLeft: 8 }}>You</span>}
          <RouterLink className="team-day" to={`/reports/daily?staff=${m.id}`}>See their day</RouterLink>
        </>
      ) },
    { key: 'email', header: 'Email', value: m => m.email ?? '' },
    { key: 'role', header: 'Role', value: m => m.role,
      render: m => (
        <select className="input-sm" value={m.role} disabled={m.id === profile?.id} onChange={e => changeRole(m, e.target.value)}
          aria-label={`Role for ${m.full_name || m.email || 'team member'}`}>
          {roleOptions.map(r => <option key={r.value} value={r.value}>{ROLE_NAME[r.value]}</option>)}
        </select>
      ) },
    ...(isMultiBranch ? [{
      key: 'branch_id', header: 'Branch',
      value: (m: TeamMember) => branchesQ.data?.find(b => b.id === m.branch_id)?.name ?? '',
      render: (m: TeamMember) => (
        <select className="input-sm" value={m.branch_id ?? ''} onChange={e => e.target.value && changeBranch(m, e.target.value)}
          aria-label={`Branch for ${m.full_name || m.email || 'team member'}`}>
          {/* No "none": since 0020 a cashier or storekeeper without a branch can't record anything. */}
          {!m.branch_id && <option value="">Choose a branch…</option>}
          {branchesQ.data?.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
        </select>
      ),
    } as Column<TeamMember>] : []),
    { key: 'is_active', header: 'Status', value: m => (m.is_active ? 'Active' : 'Deactivated'),
      render: m => m.is_active ? <span className="badge-success">Active</span> : <span className="badge-danger">Deactivated</span> },
    { key: 'actions', header: 'Actions', sortable: false, align: 'right', value: () => '',
      render: m => m.id === profile?.id ? null : (m.is_active
        ? <button className="btn-ghost btn-sm" style={{ color: '#dc2626' }} onClick={() => setDeactivating(m)}>Deactivate</button>
        : <button className="btn-ghost btn-sm" onClick={() => reactivate(m)}>Reactivate</button>) },
  ];

  const inviteCols: Column<StaffInvite>[] = [
    { key: 'email', header: 'Email', value: inv => inv.email, render: inv => <strong>{inv.email}</strong> },
    { key: 'role', header: 'Role', value: inv => inv.role, render: inv => <span className="badge-gray">{ROLE_NAME[inv.role] ?? inv.role}</span> },
    { key: 'created_at', header: 'Invited', value: inv => inv.created_at,
      render: inv => Date.now() - new Date(inv.created_at).getTime() > 7 * 86400000
        ? <span title="Invite links last 7 days. Cancel this one and invite them again.">
            {new Date(inv.created_at).toLocaleDateString('en-GB')} · <span className="badge-warning">Expired</span>
          </span>
        : new Date(inv.created_at).toLocaleDateString('en-GB') },
    { key: 'actions', header: '', sortable: false, align: 'right', value: () => '',
      render: inv => (
        <>
          <button className="btn-secondary btn-sm" onClick={() => { setSharingFresh(false); setSharing(inv); }}><Send size={13} /> Share link</button>{' '}
          <button className="btn-ghost btn-sm" style={{ color: '#dc2626' }} onClick={() => setRevoking(inv)}><Trash2 size={14} /> Revoke</button>
        </>
      ) },
  ];

  if (membersQ.loading) return <Loading label="Loading team…" />;
  if (membersQ.error) return <ErrorState message={membersQ.error} onRetry={membersQ.refetch} />;

  return (
    <div>
      <div className="section-toolbar">
        <p className="section-toolbar-count">
          {membersQ.data?.length ?? 0} member{(membersQ.data?.length ?? 0) !== 1 ? 's' : ''}
        </p>
        <button className="btn-primary" onClick={() => setShowInvite(true)}><Plus size={16} /> Invite someone</button>
      </div>

      <div style={{ marginBottom: '1.5rem' }}>
        <DataTable
          columns={memberCols}
          rows={membersQ.data ?? []}
          getRowKey={m => m.id}
          searchKeys={[m => m.full_name ?? '', m => m.email ?? '', m => m.role]}
          searchPlaceholder="Search by name, email or role…"
          mobileRow={m => (
            <>
              <span className="dt-m-main">
                <strong>{m.full_name || m.email || 'Team member'}{m.id === profile?.id ? ' (you)' : ''}</strong>
                <small>{m.email}</small>
                <RouterLink className="team-day" to={`/reports/daily?staff=${m.id}`}>See their day</RouterLink>
                {isMultiBranch && (
                  <select className="input-sm" value={m.branch_id ?? ''} onChange={e => e.target.value && changeBranch(m, e.target.value)}
                    aria-label={`Branch for ${m.full_name || m.email || 'team member'}`}>
                    {!m.branch_id && <option value="">Choose a branch…</option>}
                    {branchesQ.data?.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
                  </select>
                )}
              </span>
              <span className="dt-m-side">
                {m.id === profile?.id ? <span className="badge-gray">{ROLE_NAME[m.role] ?? m.role}</span> : (
                  <>
                    <select className="input-sm" value={m.role} onChange={e => changeRole(m, e.target.value)}
                      aria-label={`Role for ${m.full_name || m.email || 'team member'}`}>
                      {roleOptions.map(o => <option key={o.value} value={o.value}>{ROLE_NAME[o.value]}</option>)}
                    </select>
                    {m.is_active
                      ? <button type="button" className="btn-ghost btn-sm text-danger" onClick={() => setDeactivating(m)}>Deactivate</button>
                      : <button type="button" className="btn-ghost btn-sm" onClick={() => reactivate(m)}>Reactivate</button>}
                  </>
                )}
              </span>
            </>
          )}
          emptyMessage="No team members yet."
        />
      </div>

      <h3 className="set-sub">Waiting to join</h3>
      {(invitesQ.data?.length ?? 0) === 0 ? (
        <Empty message="Nobody is waiting to join." />
      ) : (
        <div>
          <DataTable
            columns={inviteCols}
            rows={invitesQ.data ?? []}
            getRowKey={inv => inv.id}
            searchKeys={[inv => inv.email, inv => inv.role]}
            searchPlaceholder="Search invites…"
            emptyMessage="No pending invites."
          />
        </div>
      )}

      {showInvite && (
        <Modal onClose={() => setShowInvite(false)} maxWidth={420}>
            <div className="modal-header">
              <h2>Invite someone</h2>
              <button className="close-btn" onClick={() => setShowInvite(false)} aria-label="Close"><X size={18} /></button>
            </div>
            <form onSubmit={sendInvite}>
              <div className="modal-body">
                {inviteMut.error && <ErrorState message={inviteMut.error} />}
                <div className="form-group">
                  <label>Email</label>
                  <input type="email" value={invEmail} onChange={e => setInvEmail(e.target.value)} required placeholder="staff@company.com" />
                </div>
                <div className="form-group">
                  <label>Role</label>
                  <select value={invRole} onChange={e => setInvRole(e.target.value)}>
                    {roleOptions.map(r => <option key={r.value} value={r.value}>{r.label}</option>)}
                  </select>
                  {invRole === 'cashier' && (
                    <small className="setting-hint">
                      They only get the till. They must open the till before selling, credit they give is shown to you under Till watch on the dashboard, and every return needs your PIN (or a sales lead's or accounts').
                    </small>
                  )}
                </div>
                {isMultiBranch && (
                  <div className="form-group">
                    <label>Branch</label>
                    <select value={invBranch} onChange={e => setInvBranch(e.target.value)}>
                      <option value="">Company default branch</option>
                      {branchesQ.data?.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
                    </select>
                  </div>
                )}
                <div className="alert alert-info" style={{ fontSize: '0.8rem' }}>
                  We'll email them a join link and give you the same link to send on WhatsApp. They open it, choose a password, and they're in with this role.
                </div>
              </div>
              <div className="modal-footer">
                <button type="button" className="btn-secondary" onClick={() => setShowInvite(false)}>Cancel</button>
                <button type="submit" className="btn-primary" disabled={inviteMut.pending}>
                  <Send size={14} /> {inviteMut.pending ? 'Creating…' : 'Create invite link'}
                </button>
              </div>
            </form>
        </Modal>
      )}

      {sharing && (
        <InviteShareModal invite={sharing} tenantName={tenant?.name ?? 'our business'} autoEmail={sharingFresh} onClose={() => setSharing(null)} />
      )}

      {deactivating && (
        <ConfirmDialog
          title="Deactivate User"
          message={<>Deactivate <strong>{deactivating.full_name ?? deactivating.email}</strong>? They will be locked out of the app immediately. You can reactivate them anytime.</>}
          confirmLabel="Deactivate"
          pending={activeMut.pending}
          onConfirm={confirmDeactivate}
          onCancel={() => setDeactivating(null)}
        />
      )}

      {revoking && (
        <ConfirmDialog
          title="Revoke Invite"
          message={<>Cancel the invite for <strong>{revoking.email}</strong>? Their join link will stop working. You can invite them again later.</>}
          confirmLabel="Revoke"
          pending={revokeMut.pending}
          onConfirm={confirmRevoke}
          onCancel={() => setRevoking(null)}
        />
      )}
    </div>
  );
}

// After an invite is created (or from a pending invite's "Share link"):
// the one link the teammate needs, with WhatsApp first because that's how
// staff are reached in practice.
function InviteShareModal({ invite, tenantName, autoEmail, onClose }: {
  invite: StaffInvite; tenantName: string; autoEmail: boolean; onClose: () => void;
}) {
  const toast = useToast();
  const link = team.inviteLink(invite.id);
  const message = inviteMessage(link, invite.role, tenantName);
  // What actually happened to the email, never assumed.
  const [email, setEmail] = useState<{ state: 'idle' | 'sending' | 'sent' | 'failed'; error?: string }>({ state: autoEmail ? 'sending' : 'idle' });

  const sendEmail = React.useCallback(async () => {
    setEmail({ state: 'sending' });
    const res = await team.emailInvite(invite.id);
    if (res.success) setEmail({ state: 'sent' });
    else setEmail({ state: 'failed', error: res.error });
  }, [invite.id]);

  useEffect(() => { if (autoEmail) sendEmail(); }, [autoEmail, sendEmail]);

  const copy = async (text: string, what: string) => {
    const ok = await copyToClipboard(text);
    toast[ok ? 'success' : 'error'](ok ? `${what} copied.` : 'Could not copy. Press and hold the link to copy it.');
  };

  return (
    <Modal onClose={onClose} maxWidth={460}>
      <div className="modal-header">
        <h2>Send the join link</h2>
        <button className="close-btn" onClick={onClose} aria-label="Close"><X size={18} /></button>
      </div>
      <div className="modal-body">
        <p className="invite-share-lead">
          For <strong>{invite.email}</strong>. When they open the link, they choose a password and join as {ROLE_NAME[invite.role] ?? invite.role}.
        </p>

        <div className={`invite-email-status is-${email.state}`} role="status" aria-live="polite">
          <Mail size={16} aria-hidden="true" />
          <div>
            {email.state === 'idle' && <span>Email the link to {invite.email}, or send it on WhatsApp below.</span>}
            {email.state === 'sending' && <span>Sending the email to {invite.email}…</span>}
            {email.state === 'sent' && <span><strong>Email sent</strong> to {invite.email}. Ask them to check spam if it isn't in their inbox in a few minutes.</span>}
            {email.state === 'failed' && <span><strong>The email did not send.</strong> {email.error} Send the link on WhatsApp instead.</span>}
          </div>
          {(email.state === 'idle' || email.state === 'failed') && (
            <button type="button" className="btn-secondary btn-sm" onClick={sendEmail}>{email.state === 'failed' ? 'Try again' : 'Send email'}</button>
          )}
        </div>

        <div className="invite-share-actions">
          <a className="btn-primary" href={whatsappLink(null, message)} target="_blank" rel="noreferrer">
            <MessageCircle size={16} /> Send on WhatsApp
          </a>
        </div>
        <p className="invite-share-note" style={{ marginTop: '0.4rem', marginBottom: '1rem' }}>
          Opens WhatsApp with the message written for you. Pick your staff member and tap send.
        </p>

        <div className="invite-share-link">
          <input readOnly value={link} aria-label="Join link" onFocus={e => e.currentTarget.select()} />
          <button type="button" className="btn-secondary btn-sm" onClick={() => copy(link, 'Link')}><Copy size={14} /> Copy link</button>
        </div>
        <button type="button" className="btn-ghost btn-sm" onClick={() => copy(message, 'Message')}><Copy size={14} /> Copy full message (for SMS)</button>
        <p className="invite-share-note">The link works once. If they lose it, open Pending Invites and tap Share link again.</p>
      </div>
      <div className="modal-footer">
        <button type="button" className="btn-secondary" onClick={onClose}>Done</button>
      </div>
    </Modal>
  );
}

// ============================================================
// Types — payment / expense / customer lookups
// ============================================================
function TypesTab() {
  return (
    <div className="grid-3 lookup-grid" style={{ alignItems: 'start' }}>
      <LookupCard
        title="Payment types" noun="payment" hint="How customers pay you"
        icon={<CreditCard size={16} />} table="payment_types" fetcher={lookups.paymentTypes}
      />
      <LookupCard
        title="Expense types" noun="expense" hint="What you spend money on"
        icon={<Receipt size={16} />} table="expense_types" fetcher={lookups.expenseTypes}
      />
      <LookupCard
        title="Customer types" noun="customer" hint="Groups like Retail or Wholesale"
        icon={<Users size={16} />} table="customer_types" fetcher={lookups.customerTypes}
      />
    </div>
  );
}

function LookupRow({ row, onRename, onDelete }: {
  row: Lookup; onRename: (id: string, newName: string) => Promise<boolean>; onDelete: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(row.name);
  const [saving, setSaving] = useState(false);

  const startEdit = () => { setValue(row.name); setEditing(true); };
  const cancel = () => { setValue(row.name); setEditing(false); };

  const save = async () => {
    const trimmed = value.trim();
    if (!trimmed || trimmed === row.name) { cancel(); return; }
    setSaving(true);
    const ok = await onRename(row.id, trimmed);
    setSaving(false);
    if (ok) setEditing(false); else setValue(row.name);
  };

  if (editing) {
    return (
      <div className="lookup-row editing">
        <input
          autoFocus
          value={value}
          disabled={saving}
          onChange={e => setValue(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') save(); if (e.key === 'Escape') cancel(); }}
        />
        <div className="lookup-row-actions">
          <button className="lookup-action save" onClick={save} disabled={saving} title="Save" aria-label={`Save ${row.name}`}>
            <Check size={14} />
          </button>
          <button className="lookup-action" onClick={cancel} disabled={saving} title="Cancel" aria-label="Cancel">
            <X size={14} />
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="lookup-row">
      <span>{row.name}</span>
      <div className="lookup-row-actions">
        <button className="lookup-action" onClick={startEdit} title="Rename" aria-label={`Rename ${row.name}`}>
          <Pencil size={13} />
        </button>
        <button className="lookup-action danger" onClick={onDelete} title="Remove" aria-label={`Remove ${row.name}`}>
          <Trash2 size={13} />
        </button>
      </div>
    </div>
  );
}

function LookupCard({ title, noun, hint, icon, table, fetcher }: {
  title: string; noun: string; hint: string; icon: React.ReactNode; table: LookupTable; fetcher: () => Promise<Lookup[]>;
}) {
  const toast = useToast();
  const q = useQuery<Lookup[]>(fetcher, []);
  const addMut = useMutation((name: string) => lookupsAdmin.add(table, name));
  const editMut = useMutation((id: string, newName: string) => lookupsAdmin.rename(table, id, newName));
  const delMut = useMutation((id: string) => lookupsAdmin.remove(table, id));
  const [name, setName] = useState('');
  const [toDelete, setToDelete] = useState<Lookup | null>(null);

  const rename = async (id: string, newName: string) => {
    const res = await editMut.mutate(id, newName);
    if (res !== null) { toast.success('Renamed.'); q.refetch(); return true; }
    toast.error(editMut.error ?? 'Rename failed.');
    return false;
  };

  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    const res = await addMut.mutate(name.trim());
    if (res !== null) { toast.success(`${name.trim()} added.`); setName(''); q.refetch(); }
    else toast.error(addMut.error ?? 'Add failed.');
  };

  const confirmRemove = async () => {
    if (!toDelete) return;
    const res = await delMut.mutate(toDelete.id);
    if (res !== null) { toast.success(`${toDelete.name} removed.`); q.refetch(); }
    else {
      const msg = delMut.error ?? '';
      toast.error(msg.includes('violates') || msg.includes('foreign key')
        ? `"${toDelete.name}" is used by existing records, so it can't be removed.` : msg || 'Remove failed.');
    }
    setToDelete(null);
  };

  const rows = q.data ?? [];

  return (
    <div className="card lookup-card">
      <div className="lookup-head">
        <div className="lookup-icon">{icon}</div>
        <div className="lookup-heading">
          <h3>{title}</h3>
          <p>{hint}</p>
        </div>
        {!q.loading && <span className="lookup-count">{rows.length}</span>}
      </div>

      {q.loading ? <Loading /> : (
        <>
          <div className="lookup-list">
            {rows.length === 0 ? (
              <div className="lookup-empty">No {noun} types yet. Add your first below.</div>
            ) : rows.map(row => (
              <LookupRow key={row.id} row={row} onRename={rename} onDelete={() => setToDelete(row)} />
            ))}
          </div>
          <form onSubmit={add} className="lookup-add">
            <input value={name} onChange={e => setName(e.target.value)} placeholder={`New ${noun} type`} aria-label={`New ${noun} type`} />
            <button className="btn-primary" type="submit" disabled={addMut.pending || !name.trim()} aria-label={`Add ${noun} type`}>
              <Plus size={15} />
            </button>
          </form>
        </>
      )}

      {toDelete && (
        <ConfirmDialog
          title="Remove type"
          message={<>Remove <strong>{toDelete.name}</strong>? This can't be undone.</>}
          confirmLabel="Remove"
          pending={delMut.pending}
          onConfirm={confirmRemove}
          onCancel={() => setToDelete(null)}
        />
      )}
    </div>
  );
}

// ============================================================
// Recipes — BOM editor per finished good
// ============================================================
function RecipesTab() {
  const toast = useToast();
  const goodsQ = useQuery<FinishedGood[]>(() => goodsApi.list(), []);
  const matsQ = useQuery<Material[]>(() => materialsApi.list(), []);
  const [productId, setProductId] = useState('');
  const [yieldQty, setYieldQty] = useState(50);
  const [items, setItems] = useState<{ material_id: string; quantity: number; unit: string }[]>([]);
  const [loadingBom, setLoadingBom] = useState(false);
  const saveMut = useMutation((pid: string, y: number, its: any[]) => boms.upsert(pid, y, its));

  const loadRecipe = async (pid: string) => {
    setProductId(pid);
    if (!pid) { setItems([]); return; }
    setLoadingBom(true);
    try {
      const bom = await boms.forProduct(pid);
      if (bom && bom.bom_items?.length) {
        setYieldQty(bom.yield_qty ?? 50);
        setItems(bom.bom_items.map((it: any) => ({ material_id: it.material_id, quantity: Number(it.quantity), unit: it.unit ?? '' })));
      } else {
        setYieldQty(50);
        setItems([{ material_id: '', quantity: 0, unit: '' }]);
      }
    } catch (e: any) {
      toast.error(e.message ?? 'Could not load recipe.');
    } finally {
      setLoadingBom(false);
    }
  };

  const save = async () => {
    if (!productId) { toast.error('Pick a product first.'); return; }
    const valid = items.filter(i => i.material_id && i.quantity > 0);
    if (valid.length === 0) { toast.error('Add at least one material with a quantity.'); return; }
    if (yieldQty <= 0) { toast.error('Yield must be greater than zero.'); return; }
    const res = await saveMut.mutate(productId, yieldQty, valid);
    if (res !== null) toast.success('Recipe saved. Production will fill in from it.');
    else toast.error(saveMut.error ?? 'Save failed.');
  };

  return (
    <div className="card" style={{ maxWidth: 720 }}>
      <h3>Product Recipe (Bill of Materials)</h3>
      <p style={{ color: '#64748b', fontSize: '0.85rem', marginBottom: '1rem' }}>
        Define what goes into one batch of a product. Production runs auto-fill from this and scale to any batch size.
      </p>

      <div className="grid-2">
        <div className="form-group">
          <label>Product</label>
          <select value={productId} onChange={e => loadRecipe(e.target.value)}>
            <option value="">Choose a product</option>
            {goodsQ.data?.map(g => <option key={g.id} value={g.id}>{g.name}</option>)}
          </select>
        </div>
        <div className="form-group">
          <label>Batch Yield (units this recipe makes)</label>
          <NumberInput value={yieldQty} onChange={setYieldQty} />
        </div>
      </div>

      {loadingBom && <Loading label="Loading recipe…" />}

      {productId && !loadingBom && (
        <>
          <p style={{ fontSize: '0.875rem', fontWeight: 600, color: '#475569', margin: '0.5rem 0' }}>Materials per batch</p>
          {items.map((it, idx) => (
            <div key={idx} style={{ display: 'grid', gridTemplateColumns: '2fr 1fr 1fr auto', gap: '0.5rem', alignItems: 'flex-end', marginBottom: '0.5rem' }}>
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label>Material</label>
                <select value={it.material_id} onChange={e => setItems(arr => arr.map((x, i) => i === idx ? { ...x, material_id: e.target.value } : x))}>
                  <option value="">Choose one</option>
                  {matsQ.data?.map(m => <option key={m.id} value={m.id}>{m.name}{m.unit ? ` (${m.unit})` : ''}</option>)}
                </select>
              </div>
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label>Qty</label>
                <NumberInput value={it.quantity} onChange={v => setItems(arr => arr.map((x, i) => i === idx ? { ...x, quantity: v } : x))} />
              </div>
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label>Unit</label>
                <input value={it.unit} onChange={e => setItems(arr => arr.map((x, i) => i === idx ? { ...x, unit: e.target.value } : x))} placeholder="kg, L…" />
              </div>
              <button type="button" onClick={() => setItems(arr => arr.filter((_, i) => i !== idx))}
                style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#dc2626', padding: '0.5rem' }} title="Remove ingredient" aria-label="Remove this ingredient"><X size={14} /></button>
            </div>
          ))}
          <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: '0.75rem' }}>
            <button type="button" className="btn-ghost btn-sm" onClick={() => setItems(arr => [...arr, { material_id: '', quantity: 0, unit: '' }])}>
              <Plus size={14} /> Add material
            </button>
            <button className="btn-primary" onClick={save} disabled={saveMut.pending}>
              {saveMut.pending ? 'Saving…' : 'Save Recipe'}
            </button>
          </div>
        </>
      )}
    </div>
  );
}

// ============================================================
// Pricing — price lists, quantity breaks, customer-type assignment,
// and an admin's own manager-approval PIN (migration 0025)
// ============================================================
function PricingTab() {
  const toast = useToast();
  const { tenant } = useAuth();
  const tiersEnabled = hasFeature(tenant, 'price_tiers');

  const listsQ = useQuery<PriceList[]>(() => pricing.lists(), []);
  const itemsQ = useQuery<PriceListItem[]>(() => pricing.allItems(), []);
  const goodsQ = useQuery<FinishedGood[]>(() => goodsApi.list(), []);
  const typesQ = useQuery<CustomerType[]>(() => pricing.customerTypes(), []);

  const [selectedList, setSelectedList] = useState('');
  const [newListName, setNewListName] = useState('');
  const [deleteList, setDeleteListState] = useState<PriceList | null>(null);
  const createMut = useMutation(pricing.createList);
  const removeMut = useMutation(pricing.removeList);

  const lists = listsQ.data ?? [];
  useEffect(() => {
    if (!selectedList && listsQ.data && listsQ.data.length > 0) setSelectedList(listsQ.data[0].id);
  }, [listsQ.data, selectedList]);

  const reload = () => { listsQ.refetch(); itemsQ.refetch(); };

  const addList = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newListName.trim()) return;
    const res = await createMut.mutate(newListName.trim());
    if (res) { toast.success(`${res.name} added.`); setNewListName(''); setSelectedList(res.id); reload(); }
    else toast.error(createMut.error ?? 'Could not add that list. Price lists need the Growth plan or above.');
  };

  const makeDefault = async (l: PriceList) => {
    await pricing.setDefault(l.id);
    toast.success(`${l.name} is now the default price list.`);
    reload();
  };
  const toggleActive = async (l: PriceList) => {
    await pricing.setActive(l.id, !l.is_active);
    reload();
  };
  const confirmDeleteList = async () => {
    if (!deleteList) return;
    const res = await removeMut.mutate(deleteList.id);
    if (res !== null) {
      toast.success(`${deleteList.name} removed.`);
      if (selectedList === deleteList.id) setSelectedList('');
      reload();
    } else {
      const msg = removeMut.error ?? '';
      toast.error(msg.includes('violates') || msg.includes('foreign key')
        ? `${deleteList.name} is used by a customer or customer type, so it can't be removed.` : msg || 'Remove failed.');
    }
    setDeleteListState(null);
  };

  const setTypeList = async (typeId: string, priceListId: string) => {
    await pricing.setCustomerTypeList(typeId, priceListId || null);
    toast.success('Saved.');
    typesQ.refetch();
  };

  if (!tiersEnabled) {
    return (
      <div className="card" style={{ maxWidth: 520, textAlign: 'center', padding: '2.5rem 1.5rem' }}>
        <Tag size={26} color="#2563eb" style={{ marginBottom: '0.5rem' }} />
        <h3>Price lists and quantity breaks</h3>
        <p style={{ color: '#64748b', fontSize: '0.875rem' }}>
          Set up retail, wholesale and distributor prices, with breaks like "12+ at ₦2,400", on
          the {planFor('price_tiers')} plan and above.
        </p>
      </div>
    );
  }

  return (
    <div>
      <div className="card lookup-card" style={{ marginBottom: '1.25rem' }}>
        <div className="lookup-head">
          <div className="lookup-icon"><Tag size={17} /></div>
          <div className="lookup-heading">
            <h3>Price lists</h3>
            <p>Different prices for different buyers, e.g. Retail, Wholesale, Distributor. A customer with no list of their own pays the default list (marked with a star), or your normal selling price if there is no default.</p>
          </div>
          {lists.length > 0 && <span className="lookup-count">{lists.length}</span>}
        </div>
        {listsQ.loading ? <Loading /> : lists.length === 0 ? (
          <p className="lookup-empty">No price lists yet. Type a name below, e.g. Wholesale, and tap Add.</p>
        ) : (
          <div className="lookup-list">
            {lists.map(l => (
              <div key={l.id} className="lookup-row" style={{ opacity: l.is_active ? 1 : 0.55 }}>
                <button type="button" onClick={() => setSelectedList(l.id)}
                        style={{ background: 'none', border: 'none', cursor: 'pointer', textAlign: 'left', flex: 1, padding: 0,
                                 fontWeight: selectedList === l.id ? 700 : 400, color: selectedList === l.id ? '#2563eb' : 'inherit' }}>
                  {l.name}{!l.is_active && ' (inactive)'}
                </button>
                {l.is_default && <span className="badge-primary" style={{ marginRight: 8 }}>Default</span>}
                <div className="lookup-row-actions">
                  {!l.is_default && (
                    <button className="lookup-action" onClick={() => makeDefault(l)} title="Make default" aria-label={`Make ${l.name} the default`}>
                      <Star size={13} />
                    </button>
                  )}
                  <button className="lookup-action" onClick={() => toggleActive(l)} title={l.is_active ? 'Deactivate' : 'Activate'}>
                    {l.is_active ? <X size={13} /> : <Check size={13} />}
                  </button>
                  <button className="lookup-action danger" onClick={() => setDeleteListState(l)} title="Remove" aria-label={`Remove ${l.name}`}>
                    <Trash2 size={13} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
        <form onSubmit={addList} className="lookup-add">
          <input value={newListName} onChange={e => setNewListName(e.target.value)} placeholder="New list name, e.g. Wholesale" aria-label="New price list name" />
          <button className="btn-primary lookup-add-wide" type="submit" disabled={createMut.pending || !newListName.trim()}>
            <Plus size={15} /> Add
          </button>
        </form>
      </div>

      {selectedList && (
        <div className="card set-card">
          <h3>Prices on {lists.find(l => l.id === selectedList)?.name}</h3>
          <p className="set-hint">Type a price and tap away to save. Leave it empty to charge the normal selling price.</p>
          {goodsQ.loading ? <Loading /> : (
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', fontSize: '0.85rem', borderCollapse: 'collapse' }}>
                <thead>
                  <tr style={{ textAlign: 'left', color: '#64748b' }}>
                    <th style={{ padding: '0.4rem 0' }}>Product</th><th>Normal price</th><th>Price on this list</th>
                  </tr>
                </thead>
                <tbody>
                  {(goodsQ.data ?? []).map(g => (
                    <PriceRow key={g.id} good={g} priceListId={selectedList}
                              current={itemsQ.data?.find(i => i.price_list_id === selectedList && i.finished_good_id === g.id && i.min_qty === 1)?.price ?? null}
                              onSaved={() => itemsQ.refetch()} />
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      <div className="card set-card">
        <h3>Which list each customer type pays</h3>
        <p className="set-hint">
          Everyone in a customer type gets that list's prices. You can still give one customer their own list on their record under Customers.
        </p>
        {(typesQ.data ?? []).length === 0 ? (
          <p className="set-hint">No customer types yet. Add some, e.g. Corporate and Private, under Types.</p>
        ) : (
          <div className="type-list-rows">
            {(typesQ.data ?? []).map(t => (
              <div key={t.id} className="type-list-row">
                <span>{t.name}</span>
                <select value={t.price_list_id ?? ''} onChange={e => setTypeList(t.id, e.target.value)} aria-label={`Price list for ${t.name}`}>
                  <option value="">{lists.find(l => l.is_default) ? `Default (${lists.find(l => l.is_default)?.name})` : 'Normal selling price'}</option>
                  {lists.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}
                </select>
              </div>
            ))}
          </div>
        )}
      </div>

      <ApprovalPinCard />

      {deleteList && (
        <ConfirmDialog
          title="Remove Price List"
          message={<>Remove <strong>{deleteList.name}</strong>? Customers or customer types using it will fall back to the default list.</>}
          confirmLabel="Remove"
          pending={removeMut.pending}
          onConfirm={confirmDeleteList}
          onCancel={() => setDeleteListState(null)}
        />
      )}
    </div>
  );
}

function PriceRow({ good, priceListId, current, onSaved }: {
  good: FinishedGood; priceListId: string; current: number | null; onSaved: () => void;
}) {
  const toast = useToast();
  const [value, setValue] = useState(current ?? 0);
  const [dirty, setDirty] = useState(false);
  const saveMut = useMutation(pricing.setPrice);
  const clearMut = useMutation(pricing.clearPrice);

  useEffect(() => { if (!dirty) setValue(current ?? 0); }, [current, dirty]);

  const commit = async () => {
    if (!dirty) return;
    setDirty(false);
    if (value <= 0) {
      if (current === null) return;
      const res = await clearMut.mutate(priceListId, good.id);
      if (res !== null) onSaved(); else toast.error(clearMut.error ?? 'Could not clear that price.');
      return;
    }
    if (value === current) return;
    const res = await saveMut.mutate(priceListId, good.id, value);
    if (res !== null) onSaved(); else toast.error(saveMut.error ?? 'Could not save that price.');
  };

  return (
    <tr style={{ borderTop: '1px solid #f1f5f9' }}>
      <td style={{ padding: '0.4rem 0' }}>{good.name}</td>
      <td style={{ color: '#94a3b8' }}>₦{good.selling_price.toLocaleString()}</td>
      <td style={{ maxWidth: 140 }}>
        <NumberInput value={value} onChange={v => { setValue(v); setDirty(true); }}
                     onBlur={commit} placeholder="Same as selling price" />
      </td>
    </tr>
  );
}

// ============================================================
// CUSTOM FIELDS (migration 0032, Phase 6e)
// ============================================================
const ENTITY_LABEL: Record<CustomFieldEntity, string> = {
  customer: 'Customers', supplier: 'Suppliers', finished_good: 'Finished Goods', material: 'Materials', sale: 'Sales',
};
const ENTITY_ORDER: CustomFieldEntity[] = ['customer', 'supplier', 'finished_good', 'material', 'sale'];

function CustomFieldsTab() {
  const toast = useToast();
  const { tenant } = useAuth();
  const retail = isRetail(tenant);
  // Retail has no materials, and "Finished Goods" reads as "Products" here
  // too (src/retail/labels) — computed locally since ENTITY_LABEL/ORDER
  // are module-level constants with no tenant to ask.
  const entityOrder = retail ? ENTITY_ORDER.filter(e => e !== 'material') : ENTITY_ORDER;
  const entityLabel = (e: CustomFieldEntity) => e === 'finished_good' ? bizLabel(retail, 'Finished Goods', 'Products') : ENTITY_LABEL[e];
  const enabled = hasFeature(tenant, 'custom_fields');
  const { data: defs, loading, refetch } = useQuery<CustomFieldDef[]>(() => customFieldDefs.list(), []);
  const createMut = useMutation(customFieldDefs.create);
  const removeMut = useMutation(customFieldDefs.remove);

  const [entity, setEntity] = useState<CustomFieldEntity>('customer');
  const [label, setLabel] = useState('');
  const [type, setType] = useState<CustomFieldDef['type']>('text');
  const [options, setOptions] = useState('');
  const [required, setRequired] = useState(false);
  const [showOnInvoice, setShowOnInvoice] = useState(false);
  const [deleteDef, setDeleteDef] = useState<CustomFieldDef | null>(null);

  const resetForm = () => { setEntity('customer'); setLabel(''); setType('text'); setOptions(''); setRequired(false); setShowOnInvoice(false); };

  const addField = async (e: React.FormEvent) => {
    e.preventDefault();
    const slug = label.trim().toLowerCase().replace(/[^a-z0-9_]/g, '_').replace(/^[^a-z]+/, '');
    if (!slug) { toast.error('Give the field a name that starts with a letter.'); return; }
    if (type === 'select' && !options.trim()) { toast.error('List at least one option, separated by commas.'); return; }
    const res = await createMut.mutate({
      entity, key: slug, label: label.trim(), type,
      options: type === 'select' ? options.split(',').map(o => o.trim()).filter(Boolean) : null,
      required, show_on_invoice: entity === 'sale' ? showOnInvoice : false,
    });
    if (res) { toast.success(`${res.label} added.`); resetForm(); refetch(); }
    else toast.error(createMut.error ?? 'Could not add that field. Is there already one with this name?');
  };

  const confirmDelete = async () => {
    if (!deleteDef) return;
    const res = await removeMut.mutate(deleteDef.id);
    if (res !== null) { toast.success(`${deleteDef.label} removed.`); refetch(); }
    else toast.error(removeMut.error ?? 'Could not remove it.');
    setDeleteDef(null);
  };

  if (!enabled) {
    return (
      <div className="card" style={{ maxWidth: 520, textAlign: 'center', padding: '2.5rem 1.5rem' }}>
        <ListPlus size={26} color="#2563eb" style={{ marginBottom: '0.5rem' }} />
        <h3>Custom fields</h3>
        <p style={{ color: '#64748b', fontSize: '0.875rem' }}>
          Keep details ProfixBook doesn't have a box for, like a shelf position or a delivery reference, on
          customers, suppliers, products and sales. On the {planFor('custom_fields')} plan and above.
        </p>
      </div>
    );
  }

  return (
    <div>
      <div className="card set-card">
        <h3>Add a field</h3>
        <p className="set-hint">
          Keep a detail ProfixBook doesn't have a box for. It shows on the form straight away.
        </p>
        <form onSubmit={addField}>
          <div className="grid-2">
            <div className="form-group">
              <label htmlFor="cf-on">Add it to</label>
              <select id="cf-on" value={entity} onChange={e => setEntity(e.target.value as CustomFieldEntity)}>
                {entityOrder.map(en => <option key={en} value={en}>{entityLabel(en)}</option>)}
              </select>
            </div>
            <div className="form-group">
              <label htmlFor="cf-name">Name</label>
              <input id="cf-name" value={label} onChange={e => setLabel(e.target.value)} placeholder="e.g. Shelf position" />
            </div>
          </div>
          <div className="form-group">
            <label htmlFor="cf-type">What people fill in</label>
            <select id="cf-type" value={type} onChange={e => setType(e.target.value as CustomFieldDef['type'])}>
              <option value="text">Text</option>
              <option value="number">Number</option>
              <option value="date">Date</option>
              <option value="select">Choose from a list</option>
            </select>
          </div>
          {type === 'select' && (
            <div className="form-group">
              <label htmlFor="cf-opts">Choices, separated by commas</label>
              <input id="cf-opts" value={options} onChange={e => setOptions(e.target.value)} placeholder="e.g. Bronze, Silver, Gold" />
            </div>
          )}
          <div style={{ display: 'flex', gap: '1.5rem', marginBottom: '1rem' }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: '0.85rem', cursor: 'pointer' }}>
              <input type="checkbox" style={{ width: 'auto' }} checked={required} onChange={e => setRequired(e.target.checked)} />
              Required{entity === 'sale' ? ' (only checked when filled in from the sale detail screen)' : ''}
            </label>
            {entity === 'sale' && (
              <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: '0.85rem', cursor: 'pointer' }}>
                <input type="checkbox" style={{ width: 'auto' }} checked={showOnInvoice} onChange={e => setShowOnInvoice(e.target.checked)} />
                Show on invoice
              </label>
            )}
          </div>
          <button className="btn-primary" type="submit" disabled={createMut.pending}>
            <Plus size={15} /> Add field
          </button>
        </form>
      </div>

      {loading ? <Loading /> : ENTITY_ORDER.map(en => {
        const rows = (defs ?? []).filter(d => d.entity === en);
        if (rows.length === 0) return null;
        return (
          <div className="card" key={en} style={{ marginBottom: '1.25rem' }}>
            <h3>{entityLabel(en)}</h3>
            <div className="lookup-list">
              {rows.map(d => (
                <div key={d.id} className="lookup-row">
                  <span style={{ flex: 1 }}>
                    <strong>{d.label}</strong>
                    <span style={{ color: '#94a3b8', fontSize: '0.78rem' }}> · {({ text: 'Text', number: 'Number', date: 'Date', select: 'List' } as Record<string, string>)[d.type]}{d.required ? ' · required' : ''}{d.show_on_invoice ? ' · on invoice' : ''}</span>
                    {d.type === 'select' && d.options && (
                      <span style={{ color: '#94a3b8', fontSize: '0.78rem' }}> ({d.options.join(', ')})</span>
                    )}
                  </span>
                  <div className="lookup-row-actions">
                    <button className="lookup-action danger" onClick={() => setDeleteDef(d)} title="Remove" aria-label={`Remove ${d.label}`}>
                      <Trash2 size={13} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        );
      })}
      {(defs ?? []).length === 0 && !loading && (
        <p style={{ color: '#94a3b8', fontSize: '0.85rem' }}>No custom fields yet.</p>
      )}

      {deleteDef && (
        <ConfirmDialog
          title="Remove Custom Field"
          message={<>Remove <strong>{deleteDef.label}</strong>? What people already typed in it is cleared from every record, and it disappears from every form.</>}
          confirmLabel="Remove"
          pending={removeMut.pending}
          onConfirm={confirmDelete}
          onCancel={() => setDeleteDef(null)}
        />
      )}
    </div>
  );
}

// ============================================================
// E-INVOICING (NRS) READINESS (migration 0035, Phase 7c)
// ============================================================
function EinvoicingTab() {
  const { tenant } = useAuth();
  const retail = isRetail(tenant);
  const enabled = hasFeature(tenant, 'einvoicing');
  const { data, loading, error, refetch } = useQuery<EinvoiceReadiness>(() => compliance.einvoiceReadiness(), []);

  if (!enabled) {
    return (
      <div className="card" style={{ maxWidth: 520, textAlign: 'center', padding: '2.5rem 1.5rem' }}>
        <ShieldCheck size={26} color="#2563eb" style={{ marginBottom: '0.5rem' }} />
        <h3>E-invoicing readiness</h3>
        <p style={{ color: '#64748b', fontSize: '0.875rem' }}>
          See which business details Nigeria's e-invoicing rules will ask for, well before the deadline.
          On the {planFor('einvoicing')} plan and above.
        </p>
      </div>
    );
  }

  if (loading) return <Loading />;
  if (error) return <ErrorState message={error} onRetry={refetch} />;
  if (!data) return <ErrorState message="Your e-invoicing details didn't load." onRetry={refetch} />;

  const pct = data.overall_percent;
  const rows = [
    { ok: data.business.tin, label: 'Your tax number (TIN)', fix: 'Settings, Tax and books', to: '/settings?tab=books' },
    { ok: data.business.rc_number, label: 'Your CAC number (RC)', fix: 'Settings, Tax and books', to: '/settings?tab=books' },
    { ok: data.business.address, label: 'Your business address', fix: 'Settings, Business', to: '/settings' },
    { ok: data.products.ready >= data.products.total, label: 'Tax category and code on each product', count: `${data.products.ready} of ${data.products.total}`,
      fix: bizLabel(retail, 'Finished Goods', 'Inventory'), to: '/finished-goods' },
    { ok: data.customers_b2b.ready >= data.customers_b2b.total, label: 'Tax number for each business customer', count: `${data.customers_b2b.ready} of ${data.customers_b2b.total}`,
      fix: 'Customers', to: '/customers' },
  ];

  return (
    <div className="set-form">
      <SetCard title="Getting ready for e-invoicing"
        hint="Nigeria is bringing in electronic invoices: large businesses first, everyone else from July 2027, enforced from January 2028. These are the details it will ask for.">
        <div className="ei-score" role="img" aria-label={`${pct}% ready`}>
          <strong>{pct}%</strong><span>ready</span>
          <div><i style={{ width: `${pct}%` }} /></div>
        </div>
        <ul className="ei-list">
          {rows.map(row => (
            <li key={row.label} className={row.ok ? 'is-ok' : ''}>
              {row.ok ? <Check size={16} aria-hidden="true" /> : <X size={16} aria-hidden="true" />}
              <span>{row.label}<small>{row.count ? `${row.count} done` : row.ok ? 'On file' : `Goes in ${row.fix}`}</small></span>
              {row.ok ? <small>Done</small> : <RouterLink to={row.to} aria-label={`${row.label}: add in ${row.fix}`}>Add</RouterLink>}
            </li>
          ))}
        </ul>
      </SetCard>
      <SetCard title="What happens next">
        <p className="set-hint">
          Invoices will be sent through a provider approved by the tax office, which gives each one a reference number and a QR code.
          ProfixBook isn't connected to a provider yet. Your invoices already have numbers in order, and corrections are made with a
          return or credit note, never by editing.
        </p>
      </SetCard>
    </div>
  );
}
