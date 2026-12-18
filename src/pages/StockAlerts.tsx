import React, { useMemo, useState } from 'react';
import { ShoppingCart, FlaskConical, X, Edit2, Search, Repeat, Layers, CheckCircle2 } from 'lucide-react';
import StockViews from '../components/StockViews';
import { useNavigate } from 'react-router-dom';
import { materials as materialsApi, finishedGoods as goodsApi, stock, batches as batchesApi, StockLevel, ExpiryOverview, ExpiryItem } from '../lib/api';
import { sellable } from '../lib/branchStock';
import { expiryLabel, BATCH_STATUS } from '../lib/batches';
import { useQuery, useMutation } from '../lib/hooks';
import { useToast } from '../lib/ToastContext';
import { useAuth } from '../lib/AuthContext';
import { useBranches } from '../lib/useBranches';
import { canAccess } from '../lib/permissions';
import { Loading, ErrorState } from '../components/DataStates';
import NumberInput from '../components/NumberInput';
import { isRetail, label } from '../retail';
import './StockAlerts.scss';
import Modal from '../components/Modal';
import { pluralUnit } from '../lib/units';

type EditTarget = { kind: 'material' | 'finished_good'; id: string; name: string; value: number };

const num = (n: number) => Number(n || 0).toLocaleString();
const pct = (qty: number, min: number) => Math.min(100, Math.round((qty / (min || 1)) * 100));

// Alerts are per branch now: 40 bottles in the company means nothing to the
// Abuja shop if all 40 are in Lagos. Staff see their own branch; admin and
// accounts see every branch, labelled.
export default function StockAlerts() {
  const navigate = useNavigate();
  const toast = useToast();
  const { profile, tenant } = useAuth();
  const retail = isRetail(tenant);
  const role = profile?.role;
  // Everyone can see what's short; only admin/inventory may change a
  // reorder level, matching the stock-table write policy.
  const canEditStock = role === 'admin' || role === 'inventory';
  const seeAll = role === 'admin' || role === 'accounts';
  const { multi, myBranchId, myBranchName } = useBranches();

  const levelsQ = useQuery<StockLevel[]>(() => stock.levels(seeAll ? null : myBranchId), [seeAll, myBranchId]);
  // Expired, expiring and held batches (0022). A database that hasn't run
  // the migration just has no expiry section.
  const expiryQ = useQuery<ExpiryOverview | null>(() => batchesApi.expiry().catch(() => null), []);
  const saveMat = useMutation(materialsApi.setMinLevel);
  const saveGood = useMutation(goodsApi.setMinLevel);

  const [editItem, setEditItem] = useState<EditTarget | null>(null);
  const [search, setSearch] = useState('');
  const [view, setView] = useState('all');

  const showBranch = multi && seeAll;
  const q = search.trim().toLowerCase();
  const rows = useMemo(
    () => (levelsQ.data ?? []).filter(l =>
      !q || l.name.toLowerCase().includes(q) || (showBranch && l.branch_name.toLowerCase().includes(q))),
    [levelsQ.data, q, showBranch],
  );

  // Judged on what can be SOLD: a shelf of expired soap is out of stock.
  const isOut = (l: StockLevel) => sellable(l) <= 0;
  const isLow = (l: StockLevel) => sellable(l) > 0 && sellable(l) <= Number(l.min_level);
  // One list, most urgent first, with quick views instead of four boxes of
  // half-empty cards: out of stock, then running low, then batches.
  const outs = rows.filter(isOut).sort((x, y) => Number(x.product_kind === 'material') - Number(y.product_kind === 'material'));
  const lows = rows.filter(isLow).sort((x, y) => sellable(x) / (Number(x.min_level) || 1) - sellable(y) / (Number(y.min_level) || 1));
  const expiryItems: ExpiryItem[] = (expiryQ.data?.items ?? []).filter(i =>
    !q || i.name.toLowerCase().includes(q) || (i.batch_no ?? '').toLowerCase().includes(q)
    || (showBranch && i.branch.toLowerCase().includes(q)));
  const totalAlerts = outs.length + lows.length + expiryItems.length;
  const VIEWS = [
    { key: 'all', label: 'All alerts', count: totalAlerts },
    { key: 'out', label: 'Out of stock', count: outs.length, tone: 'danger' as const },
    { key: 'low', label: 'Running low', count: lows.length, tone: 'warn' as const },
    ...(expiryQ.data ? [{ key: 'expiry', label: 'Expiry', count: expiryItems.length, tone: 'danger' as const }] : []),
  ];
  const show = (k: string) => view === 'all' || view === k;
  const kindName = (l: StockLevel) => l.product_kind === 'material' ? 'Raw material' : label(retail, 'Finished good', 'Product');

  const scope = !multi ? '' : seeAll ? ' across all branches' : ` at ${myBranchName}`;

  const saveMinLevel = async () => {
    if (!editItem) return;
    const res = editItem.kind === 'material'
      ? await saveMat.mutate(editItem.id, editItem.value)
      : await saveGood.mutate(editItem.id, editItem.value);
    if (res !== null) {
      toast.success('Warning level saved.');
      setEditItem(null);
      levelsQ.refetch();
    } else {
      toast.error('Could not update level.');
    }
  };

  const row = (l: StockLevel) => {
    const out = isOut(l);
    const unit = l.unit ?? '';
    const have = sellable(l);
    const min = Number(l.min_level);
    const extra = Number(l.qty) - have;
    const buy = l.product_kind === 'finished_good' && !retail
      ? canAccess(role, '/production') && (
          <button className="btn-primary btn-sm" onClick={() => navigate('/production')}><FlaskConical size={14} /> Make more</button>)
      : canAccess(role, '/purchases') && (
          <button className="btn-primary btn-sm"
                  onClick={() => navigate(l.product_kind === 'finished_good' ? `/purchases?restock=${l.product_id}` : '/purchases')}>
            <ShoppingCart size={14} /> Buy more
          </button>);
    return (
      <li className={`sa-row ${out ? 'is-out' : 'is-low'}`} key={`${l.branch_id}:${l.product_id}`}>
        <span className="sa-dot" aria-hidden="true" />
        <div className="sa-item">
          <strong>{l.name}</strong>
          {(!retail || showBranch) && <small>{[retail ? '' : kindName(l), showBranch ? l.branch_name : ''].filter(Boolean).join(' · ')}</small>}
        </div>
        <div className="sa-level">
          <div className="sa-figure">
            <strong>{out ? 'Out of stock' : `${num(have)} left`}</strong>
            <span>warns at {num(min)} {pluralUnit(unit, min)}</span>
          </div>
          <div className="sa-bar" aria-hidden="true"><i style={{ width: `${out ? 0 : pct(have, min)}%` }} /></div>
          {extra > 0 && <small className="sa-note">{num(extra)} more {pluralUnit(unit, extra)} expired or on hold</small>}
        </div>
        <div className="sa-actions">
          {canEditStock && (
            <button className="btn-ghost btn-sm" aria-label={`Change when ${l.name} warns`}
                    onClick={() => setEditItem({ kind: l.product_kind, id: l.product_id, name: l.name, value: min })}>
              <Edit2 size={14} /> Warn level
            </button>
          )}
          {multi && canAccess(role, '/transfers') && (
            <button className="btn-secondary btn-sm" onClick={() => navigate('/transfers')}><Repeat size={14} /> Transfer</button>
          )}
          {buy}
        </div>
      </li>
    );
  };

  const expiryRow = (i: ExpiryItem) => {
    const held = i.status !== 'available';
    const expired = !held && (i.days_left ?? 1) < 0;
    return (
      <li className={`sa-row ${held || expired ? 'is-out' : 'is-low'}`} key={i.batch_id}>
        <span className="sa-dot" aria-hidden="true" />
        <div className="sa-item">
          <strong>{i.name}</strong>
          <small>{i.batch_no ? `Batch ${i.batch_no}` : 'Unnumbered stock'}{showBranch ? ` · ${i.branch}` : ''}</small>
        </div>
        <div className="sa-level">
          <div className="sa-figure">
            <strong>{held ? BATCH_STATUS[i.status] ?? 'On hold' : expiryLabel(i.expiry_date)}</strong>
            <span>{num(i.qty)} {pluralUnit(i.unit ?? '', Number(i.qty))}</span>
          </div>
          <small className="sa-note is-plain">
            {held ? 'Not for sale at any branch.' : expired ? 'Take it off the shelf. The till won’t sell it.' : 'Sell or move this batch first.'}
          </small>
        </div>
        <div className="sa-actions">
          {canAccess(role, '/batches') && (
            <button className="btn-secondary btn-sm" onClick={() => navigate('/batches')}><Layers size={14} /> Open batches</button>
          )}
        </div>
      </li>
    );
  };

  const sections = [
    { key: 'out', title: 'Out of stock', items: outs.map(row) },
    { key: 'low', title: 'Running low', items: lows.map(row) },
    { key: 'expiry', title: 'Expired, expiring or on hold', items: expiryItems.map(expiryRow) },
  ].filter(sct => show(sct.key) && sct.items.length > 0);

  return (
    <div className="stock-alerts-page">
      <div className="page-header">
        <div className="page-title">
          <h1>Stock Alerts</h1>
          <p>{levelsQ.loading ? ' ' : totalAlerts === 0
            ? `All stock levels are healthy${scope}`
            : `${totalAlerts} item${totalAlerts !== 1 ? 's' : ''} need attention${scope}`}</p>
        </div>
        <div className="dt-search sa-search">
          <Search size={15} />
          <input aria-label="Search stock alerts" value={search} onChange={e => setSearch(e.target.value)}
                 placeholder={showBranch ? 'Search items or branches…' : 'Search items…'} />
        </div>
      </div>

      {levelsQ.loading && <Loading shape="table" label="Checking stock levels…" />}
      {levelsQ.error && <ErrorState message={levelsQ.error} onRetry={levelsQ.refetch} />}

      {!levelsQ.loading && !levelsQ.error && totalAlerts > 0 && (
        <StockViews views={VIEWS} value={view} onChange={setView} label="Show alerts" />
      )}

      {!levelsQ.loading && !levelsQ.error && (totalAlerts === 0 || sections.length === 0) && (
        <div className="card empty-card">
          {q ? <Search size={28} aria-hidden="true" /> : <CheckCircle2 size={28} aria-hidden="true" />}
          <h3>{q ? 'No matches' : 'Nothing needs attention'}</h3>
          <p>{q
            ? <>Nothing matching “{search}” needs attention. <button className="link-inline" onClick={() => setSearch('')}>Clear search</button></>
            : `No low stock, out-of-stock or expiring items${scope} right now.`}</p>
        </div>
      )}

      {sections.map(sct => (
        <section className="sa-section" key={sct.key} aria-labelledby={`sa-${sct.key}`}>
          <h2 id={`sa-${sct.key}`}>{sct.title} <span>{sct.items.length}</span></h2>
          <ul className="sa-list">{sct.items}</ul>
        </section>
      ))}

      {editItem && (
        <Modal onClose={() => setEditItem(null)} maxWidth={360}>
            <div className="modal-header">
              <h2>When should {editItem.name} warn you?</h2>
              <button className="close-btn" onClick={() => setEditItem(null)} aria-label="Close"><X size={18} /></button>
            </div>
            <div className="modal-body">
              <div className="form-group">
                <label htmlFor="sa-min">Warn me when stock is at or below</label>
                <NumberInput id="sa-min" value={editItem.value} onChange={v => setEditItem(ei => ei ? { ...ei, value: v } : ei)} />
                <small className="form-hint">
                  It shows here and on the dashboard once stock falls to this number{multi ? ', at every branch' : ''}.
                </small>
              </div>
            </div>
            <div className="modal-footer">
              <button className="btn-secondary" onClick={() => setEditItem(null)}>Cancel</button>
              <button className="btn-primary" onClick={saveMinLevel} disabled={saveMat.pending || saveGood.pending}>
                {(saveMat.pending || saveGood.pending) ? 'Saving…' : 'Save'}
              </button>
            </div>
        </Modal>
      )}
    </div>
  );
}
