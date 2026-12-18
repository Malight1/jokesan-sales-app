import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, Check, CloudOff, FileDown, Plus, ScanLine, Search, X } from 'lucide-react';
import {
  stockCounts, productGroups, productUnits, finishedGoods, materials, StockCountRow, StockCountView, CountKind, CountStatus,
} from '../lib/api';
import { useAuth } from '../lib/AuthContext';
import { useBranches } from '../lib/useBranches';
import { useMutation, useQuery } from '../lib/hooks';
import { useToast } from '../lib/ToastContext';
import { hasFeature } from '../lib/features';
import { looksOffline } from '../lib/offlineCache';
import { norm } from '../lib/fuzzy';
import { pluralUnit } from '../lib/units';
import { isRetail } from '../retail';
import { PendingCounts, CountedLine, readPending, writePending, settle, summarise } from '../lib/countQueue';
import { exportReport } from '../lib/exporters';
import DataTable, { Column } from '../components/DataTable';
import StockViews from '../components/StockViews';
import BarcodeScanner from '../components/BarcodeScanner';
import ConfirmDialog from '../components/ConfirmDialog';
import Modal from '../components/Modal';
import PlanLock from '../components/PlanLock';
import { Loading, ErrorState } from '../components/DataStates';
import './StockCount.scss';

const naira = (n: number) => '₦' + Number(n || 0).toLocaleString('en-NG', { maximumFractionDigits: 2 });
const qty = (n: number) => Number(n || 0).toLocaleString('en-NG', { maximumFractionDigits: 3 });
const when = (d: string) => new Date(d).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const STATUS: Record<CountStatus, { word: string; tone: string }> = {
  open: { word: 'Counting', tone: 'info' },
  review: { word: 'Waiting for the owner', tone: 'warning' },
  done: { word: 'Stock corrected', tone: 'success' },
  cancelled: { word: 'Cancelled', tone: 'gray' },
};
const Status = ({ s }: { s: CountStatus }) => <span className={`badge-${STATUS[s].tone}`}>{STATUS[s].word}</span>;
const whatOf = (c: { kind: CountKind; group_name: string | null }) => c.group_name ?? (c.kind === 'material' ? 'All raw materials' : 'All products');

export default function StockCount() {
  const { id } = useParams();
  const { tenant } = useAuth();
  if (!hasFeature(tenant, 'stock_count')) {
    return (
      <>
        <div className="page-header"><div className="page-title"><h1>Stock count</h1></div></div>
        <PlanLock feature="stock_count" title="Find out what is missing from your shelves"
                  points={['Staff scan or type what they see', 'You see what is missing and what it is worth', 'One tap corrects your stock']}>
          <p>Staff walk the shelf and count. You get a list of every item that does not match, biggest loss first.</p>
        </PlanLock>
      </>
    );
  }
  return id ? <OneCount key={id} id={id} /> : <CountList />;
}

// ---------------------------------------------------------------- all counts
function CountList() {
  const { profile } = useAuth();
  const navigate = useNavigate();
  const canCount = profile?.role !== 'accounts';
  const seesValue = profile?.role === 'admin' || profile?.role === 'accounts';
  const { multi } = useBranches();
  const { data, loading, error, refetch } = useQuery(() => stockCounts.list(), []);
  const [starting, setStarting] = useState(false);
  const rows = data ?? [];
  const live = rows.filter(r => r.status === 'open' || r.status === 'review');
  const found = (r: StockCountRow) => r.status === 'open' || !r.items ? <span className="sc-dim">Not finished</span>
    : Number(r.short_value) > 0 ? <strong className="sc-bad">{naira(Number(r.short_value))}</strong> : 'Nothing';

  const columns: Column<StockCountRow>[] = [
    { key: 'started_at', header: 'Started', value: r => r.started_at, render: r => <span className="sc-two"><strong>{when(r.started_at)}</strong><small>{r.doc_no}</small></span> },
    { key: 'what', header: 'What was counted', value: r => whatOf(r), render: r => <span className="sc-two"><span>{whatOf(r)}</span>{multi && <small>{r.branch_name}</small>}</span> },
    { key: 'started_by', header: 'Started by', value: r => r.started_by ?? '' },
    { key: 'items', header: 'Items counted', align: 'right', value: r => r.items },
    ...(seesValue ? [{ key: 'short_value', header: 'Worth of missing stock', align: 'right' as const, value: (r: StockCountRow) => Number(r.short_value ?? 0), render: found }] : []),
    { key: 'status', header: 'Status', value: r => STATUS[r.status].word, render: r => <Status s={r.status} /> },
  ];

  return (
    <div className="stock-count">
      <div className="page-header">
        <div className="page-title">
          <h1>Stock count</h1>
          <p>Count what is on the shelf and see what does not match the app.</p>
        </div>
        {canCount && <button className="btn-primary" onClick={() => setStarting(true)} data-tour="count-start"><Plus size={16} /> Start a count</button>}
      </div>
      {live.map(c => (
        <div className="sc-live" key={c.id}>
          <div>
            <strong>{c.status === 'open' ? 'Count going on' : 'Count finished'}: {whatOf(c)}</strong>
            <span>{c.items} item{c.items === 1 ? '' : 's'} counted{multi ? ` at ${c.branch_name}` : ''}, started by {c.started_by ?? 'someone'} on {when(c.started_at)}</span>
          </div>
          <Link className="btn-primary btn-sm" to={`/stock-count/${c.id}`}>
            {c.status === 'open' ? (canCount ? 'Keep counting' : 'Open') : profile?.role === 'admin' ? 'See what is missing' : 'Open'}
          </Link>
        </div>
      ))}
      <DataTable
        columns={columns} rows={loading && !data ? null : rows} loading={loading && !data} error={error} onRetry={refetch}
        getRowKey={r => r.id} searchKeys={[r => r.doc_no, r => whatOf(r), r => r.started_by ?? '']} searchPlaceholder="Search counts"
        exportName="stock-counts" exportTitle="Stock counts" onRowClick={r => navigate(`/stock-count/${r.id}`)} rowLabel={r => `Open count ${r.doc_no}`}
        mobileRow={r => (
          <>
            <span className="dt-m-main"><strong>{whatOf(r)}</strong><small>{when(r.started_at)}, {r.items} item{r.items === 1 ? '' : 's'}</small></span>
            <span className="dt-m-side">{seesValue && r.status !== 'open' && Number(r.short_value) > 0 && <strong className="sc-bad">{naira(Number(r.short_value))}</strong>}<Status s={r.status} /></span>
          </>
        )}
        emptyMessage="No stock counts yet."
        emptyAction={canCount ? <button className="btn-primary" onClick={() => setStarting(true)}>Start the first one</button> : undefined}
      />
      {starting && <StartCount onClose={() => setStarting(false)} onStarted={cid => navigate(`/stock-count/${cid}`)} />}
    </div>
  );
}

function StartCount({ onClose, onStarted }: { onClose: () => void; onStarted: (id: string) => void }) {
  const { profile, tenant } = useAuth();
  const maker = !isRetail(tenant);
  const { multi, active, myBranchId } = useBranches();
  const groupsQ = useQuery(() => productGroups.list(), []);
  const [kind, setKind] = useState<CountKind>('finished_good');
  const [group, setGroup] = useState('');
  const [branch, setBranch] = useState(myBranchId ?? '');
  const startMut = useMutation(stockCounts.start);
  const groups = groupsQ.data ?? [];
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const id = await startMut.mutate(kind, kind === 'finished_good' && group ? group : null, branch || null);
    if (id) onStarted(id);
  };
  return (
    <Modal onClose={onClose} maxWidth={440}>
      <div className="modal-header"><h2>Start a count</h2><button className="close-btn" onClick={onClose} aria-label="Close"><X size={18} /></button></div>
      <form onSubmit={submit}>
        <div className="modal-body">
          {startMut.error && <ErrorState message={startMut.error} />}
          {maker && (
            <div className="form-group">
              <label htmlFor="sc-kind">What are you counting?</label>
              <select id="sc-kind" value={kind} onChange={e => setKind(e.target.value as CountKind)}>
                <option value="finished_good">Finished goods</option><option value="material">Raw materials</option>
              </select>
            </div>
          )}
          {kind === 'finished_good' && (
            <div className="form-group">
              <label htmlFor="sc-group">Which products?</label>
              <select id="sc-group" value={group} onChange={e => setGroup(e.target.value)}>
                <option value="">All products</option>
                {groups.map(g => <option key={g.id} value={g.id}>{g.name}</option>)}
              </select>
              <small className="form-hint">{groups.length ? 'Counting one group at a time is easier than the whole shop.' : 'Put products in groups to count one shelf at a time.'}</small>
            </div>
          )}
          {multi && profile?.role === 'admin' && active.length > 1 && (
            <div className="form-group">
              <label htmlFor="sc-branch">Which branch?</label>
              <select id="sc-branch" value={branch} onChange={e => setBranch(e.target.value)}>{active.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}</select>
            </div>
          )}
          <p className="sc-note">You can keep selling while you count. Nothing in your stock changes until the owner says so.</p>
        </div>
        <div className="modal-footer">
          <button type="button" className="btn-secondary" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn-primary" disabled={startMut.pending}>{startMut.pending ? 'Starting…' : 'Start counting'}</button>
        </div>
      </form>
    </Modal>
  );
}

// ----------------------------------------------------------------- one count
function OneCount({ id }: { id: string }) {
  const { profile } = useAuth();
  const q = useQuery(() => stockCounts.view(id), [id], { cacheKey: `count-${id}` });
  const c = q.data;
  return (
    <div className="stock-count">
      <Link to="/stock-count" className="rv-back"><ArrowLeft size={14} aria-hidden="true" /> All counts</Link>
      {!c ? (q.error ? <ErrorState message={q.error} onRetry={q.refetch} /> : <Loading label="Opening the count" />)
        : c.status === 'open' && profile?.role !== 'accounts' ? <Counting c={c} reload={q.refetch} />
        : <Result c={c} reload={q.refetch} />}
    </div>
  );
}

const STEP = 50;

function Counting({ c, reload }: { c: StockCountView; reload: () => Promise<void> }) {
  const toast = useToast();
  const navigate = useNavigate();
  const { profile } = useAuth();
  const { multi } = useBranches();
  const isOwner = profile?.role === 'admin';
  const itemsQ = useQuery(async () => {
    const [list, units] = await Promise.all([c.kind === 'material' ? materials.list() : finishedGoods.list(), productUnits.list().catch(() => [])]);
    return {
      items: (list as { id: string; name: string; unit: string | null; barcode: string | null; group_id?: string | null }[])
        .filter(i => !c.group_id || i.group_id === c.group_id)
        .map(i => ({ id: i.id, name: i.name, unit: i.unit, barcode: i.barcode, key: norm(i.name) })),
      units: units.filter(u => u.product_kind === c.kind && u.barcode),
    };
  }, [c.id], { cacheKey: `count-items-${c.id}` });

  const [pending, setPending] = useState<PendingCounts>(() => readPending(c.id));
  const [saved, setSaved] = useState<PendingCounts>({});       // accepted since the page was loaded
  const pendingRef = useRef(pending);
  const keep = useCallback((next: PendingCounts) => { pendingRef.current = next; writePending(c.id, next); setPending(next); }, [c.id]);
  const sending = useRef(false);
  const flush = useCallback(async (): Promise<boolean> => {
    if (sending.current) return false;
    sending.current = true;
    try {
      for (let first = Object.entries(pendingRef.current)[0]; first; first = Object.entries(pendingRef.current)[0]) {
        const [pid, n] = first;
        try {
          await stockCounts.save(c.id, pid, n);
        } catch (e: any) {
          if (looksOffline(e)) return false;
          // The server said no: the count was closed, or the product is gone.
          toast.error(e?.message ?? 'That count could not be saved.');
          keep(settle(pendingRef.current, pid, n));
          void reload();
          continue;
        }
        setSaved(s => ({ ...s, [pid]: n }));
        keep(settle(pendingRef.current, pid, n));
      }
      return true;
    } finally { sending.current = false; }
  }, [c.id, keep, reload, toast]);
  useEffect(() => {
    void flush();
    const go = () => { void flush(); };
    const t = window.setInterval(go, 10_000);
    window.addEventListener('online', go);
    return () => { window.clearInterval(t); window.removeEventListener('online', go); };
  }, [flush]);

  const counted = useMemo(() => {
    const m = new Map(c.lines.map(l => [l.product_id, Number(l.counted)]));
    for (const src of [saved, pending]) for (const [k, v] of Object.entries(src)) { if (v === null) m.delete(k); else m.set(k, v); }
    return m;
  }, [c.lines, saved, pending]);
  const waiting = Object.keys(pending).length;

  const [view, setView] = useState<'left' | 'done' | 'all'>('left');
  const [search, setSearch] = useState('');
  const [limit, setLimit] = useState(STEP);
  const [scan, setScan] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);   // just scanned: shown alone with its box ready
  const [ask, setAsk] = useState<'finish' | 'cancel' | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const items = useMemo(() => itemsQ.data?.items ?? [], [itemsQ.data]);
  const done = items.filter(i => counted.has(i.id)).length;
  const words = norm(search).split(/\s+/).filter(Boolean);
  const shown = picked ? items.filter(i => i.id === picked)
    : words.length ? items.filter(i => words.every(w => i.key.includes(w)) || i.barcode === search.trim())
    : items.filter(i => view === 'all' || counted.has(i.id) === (view === 'done'));

  const focusRow = (pid: string) => window.setTimeout(() => document.getElementById(`sc-in-${pid}`)?.focus(), 0);
  const byCode = (code: string) => {
    const hit = items.find(i => i.barcode === code) ?? items.find(i => i.id === itemsQ.data?.units.find(u => u.barcode === code)?.product_id);
    if (!hit) return false;
    setPicked(hit.id); setSearch(hit.name); focusRow(hit.id);
    return true;
  };
  const onSearchKey = (e: React.KeyboardEvent) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const code = search.trim();
    if (!code) return;
    if (byCode(code)) return;
    if (/^\d{6,}$/.test(code)) { toast.error(c.group_name ? `No ${c.group_name} product has barcode ${code}.` : `Nothing has barcode ${code}.`); searchRef.current?.select(); return; }
    if (shown[0]) focusRow(shown[0].id);
  };
  const clear = () => { setSearch(''); setPicked(null); };
  const save = (pid: string, n: number | null, next: boolean) => {
    keep({ ...pendingRef.current, [pid]: n });
    void flush();
    if (next) { clear(); searchRef.current?.focus(); }
  };

  const finishMut = useMutation(stockCounts.submit);
  const cancelMut = useMutation(stockCounts.cancel);
  const finish = async () => {
    if (!(await flush()) || Object.keys(pendingRef.current).length) { toast.error('Some counts have not been sent yet. Check your internet and try again.'); return; }
    const ok = await finishMut.mutate(c.id);
    setAsk(null);
    if (ok !== null) { toast.success(isOwner ? 'Here is what the count found.' : 'Sent to the owner.'); await reload(); }
  };
  const cancel = async () => {
    const ok = await cancelMut.mutate(c.id);
    setAsk(null);
    if (ok !== null) { writePending(c.id, {}); toast.success('Count cancelled. Your stock has not changed.'); navigate('/stock-count'); }
  };
  useEffect(() => { const m = finishMut.error ?? cancelMut.error; if (m) toast.error(m); }, [finishMut.error, cancelMut.error, toast]);

  const left = items.length - done;
  return (
    <>
      <div className="page-header">
        <div className="page-title"><h1>{whatOf(c)}</h1><p>{c.doc_no}{multi ? `, ${c.branch_name}` : ''}. Scan an item or find it, then type how many you see.</p></div>
        <div className="sc-head-actions">
          {(isOwner || c.mine) && <button className="btn-secondary" onClick={() => setAsk('cancel')}>Cancel count</button>}
          <button className="btn-primary" onClick={() => setAsk('finish')} disabled={counted.size === 0}>{isOwner ? 'Finish counting' : 'Send to the owner'}</button>
        </div>
      </div>
      <div className="sc-progress">
        <span role="progressbar" aria-valuemin={0} aria-valuemax={items.length} aria-valuenow={done} aria-label="Items counted"><i style={{ width: `${items.length ? (done / items.length) * 100 : 0}%` }} /></span>
        <p><strong>{done.toLocaleString()} of {items.length.toLocaleString()}</strong> counted
          {waiting > 0 && <em><CloudOff size={14} aria-hidden="true" /> {waiting} saved on this device, waiting for internet</em>}</p>
      </div>

      <div className="sc-find">
        <label>
          <Search size={18} aria-hidden="true" /><span className="sr-only">Scan or search for an item</span>
          <input ref={searchRef} value={search} onChange={e => { setSearch(e.target.value); setPicked(null); setLimit(STEP); }} onKeyDown={onSearchKey}
                 onFocus={e => e.currentTarget.select()} placeholder="Scan a barcode or type a name" autoComplete="off" />
          {search && <button type="button" onClick={() => { clear(); searchRef.current?.focus(); }} aria-label="Clear"><X size={16} /></button>}
        </label>
        <button type="button" className="btn-secondary" onClick={() => setScan(true)}><ScanLine size={18} aria-hidden="true" /> Scan</button>
      </div>
      {!search && (
        <StockViews value={view} onChange={k => { setView(k as typeof view); setLimit(STEP); }} label="Show items"
                    views={[{ key: 'left', label: 'Still to count', count: left }, { key: 'done', label: 'Counted', count: done }, { key: 'all', label: 'All', count: items.length }]} />
      )}

      {itemsQ.loading && !itemsQ.data ? <Loading label="Loading your items" />
        : itemsQ.error ? <ErrorState message={itemsQ.error} onRetry={itemsQ.refetch} />
        : shown.length === 0 ? (
          <div className="sc-empty">
            {search ? <p>Nothing matches "{search.trim()}"{c.group_name ? ` in ${c.group_name}` : ''}.</p>
              : view === 'left' && items.length ? <><Check size={26} aria-hidden="true" /><p>Everything has been counted.</p></>
              : <p>{items.length ? 'Nothing counted yet.' : 'There is nothing to count here.'}</p>}
          </div>
        ) : (
          <ul className="sc-list">
            {shown.slice(0, limit).map(i => <CountRow key={i.id} item={i} counted={counted.get(i.id)} waiting={i.id in pending} onSave={(n, next) => save(i.id, n, next)} />)}
          </ul>
        )}
      {shown.length > limit && <button className="btn-secondary sc-more" onClick={() => setLimit(l => l + STEP)}>Show more ({(shown.length - limit).toLocaleString()} left)</button>}

      {scan && <BarcodeScanner onClose={() => setScan(false)} onScan={code => { setScan(false); if (!byCode(code)) toast.error(`Nothing here has barcode ${code}.`); }} />}
      {ask === 'finish' && (
        <ConfirmDialog danger={false} title={isOwner ? 'Finish counting?' : 'Send this count to the owner?'} pending={finishMut.pending}
          confirmLabel={isOwner ? 'Finish' : 'Send'} onCancel={() => setAsk(null)} onConfirm={finish}
          message={<>{left > 0 ? <><strong>{left.toLocaleString()} item{left === 1 ? ' has' : 's have'} not been counted.</strong> {left === 1 ? 'It' : 'They'} will be left as {left === 1 ? 'it is' : 'they are'}. If something is gone from the shelf, count it as 0 first. </> : 'Everything has been counted. '}
            {isOwner ? 'Next you will see what does not match.' : 'You won\'t be able to change it after this.'}</>} />
      )}
      {ask === 'cancel' && (
        <ConfirmDialog title="Cancel this count?" pending={cancelMut.pending} confirmLabel="Cancel count" onCancel={() => setAsk(null)} onConfirm={cancel}
          message={<>The {counted.size} item{counted.size === 1 ? '' : 's'} counted so far will not be used. Your stock stays as it is.</>} />
      )}
    </>
  );
}

// One item: type a number and press Enter. Counted already? Type to replace it,
// or add what was found in another place.
function CountRow({ item, counted, waiting, onSave }: {
  item: { id: string; name: string; unit: string | null; barcode: string | null }; counted: number | undefined; waiting: boolean;
  onSave: (n: number | null, next: boolean) => void;
}) {
  const [text, setText] = useState(counted === undefined ? '' : String(counted));
  const [adding, setAdding] = useState(false);
  useEffect(() => { if (!adding) setText(counted === undefined ? '' : String(counted)); }, [counted, adding]);
  const commit = (next: boolean) => {
    const raw = text.trim().replace(/,/g, '');
    const n = raw === '' ? null : Number(raw);
    if (n !== null && (!Number.isFinite(n) || n < 0)) { setText(counted === undefined ? '' : String(counted)); return; }
    if (adding) {
      setAdding(false);
      if (n) onSave(Math.round(((counted ?? 0) + n) * 1000) / 1000, next);
      return;
    }
    if (n === (counted ?? null)) { if (next && n !== null) onSave(n, true); return; }
    onSave(n, next);
  };
  return (
    <li className={counted !== undefined ? 'is-done' : ''}>
      <span className="sc-name"><strong>{item.name}</strong>
        <small>{adding ? `${qty(counted ?? 0)} counted. Type how many more you found.` : waiting ? 'Saved on this device' : item.barcode ?? (item.unit ? `per ${item.unit}` : '')}</small></span>
      {counted !== undefined && !adding && (
        <button type="button" className="sc-add" onClick={() => { setText(''); setAdding(true); window.setTimeout(() => document.getElementById(`sc-in-${item.id}`)?.focus(), 0); }}>Found more</button>
      )}
      <label>
        <span className="sr-only">{adding ? `How many more of ${item.name}` : `How many ${item.name}`}</span>
        <input id={`sc-in-${item.id}`} type="text" inputMode="decimal" autoComplete="off" placeholder={adding ? '+' : 'Count'} value={text}
               onChange={e => setText(e.target.value.replace(/[^\d.,]/g, ''))} onFocus={e => e.currentTarget.select()}
               onBlur={() => commit(false)} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); commit(true); } if (e.key === 'Escape') { setAdding(false); setText(counted === undefined ? '' : String(counted)); } }} />
        {item.unit && <em>{item.unit}</em>}
      </label>
    </li>
  );
}

// ------------------------------------------------------- what the count found
function Result({ c, reload }: { c: StockCountView; reload: () => Promise<void> }) {
  const toast = useToast();
  const { profile, tenant } = useAuth();
  const { multi } = useBranches();
  const isOwner = profile?.role === 'admin';
  const s = useMemo(() => summarise(c.lines), [c.lines]);
  const [skip, setSkip] = useState<Set<string>>(new Set());
  const [ask, setAsk] = useState(false);
  const finishMut = useMutation(stockCounts.finish);
  const backMut = useMutation(stockCounts.reopen);
  const cancelMut = useMutation(stockCounts.cancel);
  useEffect(() => { const m = finishMut.error ?? backMut.error ?? cancelMut.error; if (m) toast.error(m); }, [finishMut.error, backMut.error, cancelMut.error, toast]);
  const deciding = c.status === 'review' && isOwner;
  const wrong = [...s.short, ...s.over];
  const toFix = wrong.filter(l => !skip.has(l.product_id)).length;
  const line = `${c.doc_no}, ${whatOf(c).toLowerCase()}${multi ? ` at ${c.branch_name}` : ''}, counted by ${c.submitted_by ?? c.started_by ?? 'staff'}`;

  const finish = async () => {
    const r = await finishMut.mutate(c.id, Array.from(skip));
    setAsk(false);
    if (r) { toast.success(r.corrected ? `Stock corrected for ${r.corrected} item${r.corrected === 1 ? '' : 's'}.` : 'Count closed. Nothing needed correcting.'); await reload(); }
  };
  const act = async (fn: () => Promise<unknown>, msg: string) => { if ((await fn()) !== null) { toast.success(msg); await reload(); } };
  const download = (kind: 'pdf' | 'xlsx') => exportReport(kind, {
    name: `stock-count-${c.doc_no}`, title: 'Stock count', business: tenant?.name, subtitle: `${line}, ${when(c.submitted_at ?? c.started_at)}`,
    tables: [
      ...[{ h: 'Missing', ls: s.short }, { h: 'More than expected', ls: s.over }].filter(t => t.ls.length).map(t => ({
        heading: t.h, rows: t.ls, columns: [
          { header: 'Item', value: (l: CountedLine) => l.name },
          { header: 'App says', align: 'right' as const, value: (l: CountedLine) => Number(l.expected) },
          { header: 'Counted', align: 'right' as const, value: (l: CountedLine) => l.counted },
          { header: 'Difference', align: 'right' as const, value: (l: CountedLine) => Math.abs(l.counted - Number(l.expected)) },
          { header: 'Worth', money: true, total: true, value: (l: CountedLine) => Math.abs(l.counted - Number(l.expected)) * Number(l.unit_cost) },
        ],
      })),
    ],
    notes: [`${s.match} of ${c.lines.length} items matched. Worth is what the stock cost you.`],
  }).catch(() => toast.error('Could not make the file. Please try again.'));

  if (!c.sees_expected) {
    return (
      <>
        <div className="page-header"><div className="page-title"><h1>{whatOf(c)}</h1><p>{line}</p></div><Status s={c.status} /></div>
        <p className="sc-note">{c.status === 'review' ? 'The owner is checking this count.' : c.status === 'done' ? 'The owner has checked this count and corrected the stock.' : 'This count was cancelled.'}</p>
        <ul className="sc-list is-read">{c.lines.map(l => <li key={l.product_id}><span className="sc-name"><strong>{l.name}</strong></span><b>{qty(l.counted)} <em>{pluralUnit(l.unit, l.counted)}</em></b></li>)}</ul>
      </>
    );
  }

  const table = (title: string, ls: CountedLine[], bad: boolean) => ls.length > 0 && (
    <section className="sc-found">
      <h2>{title}</h2>
      <table>
        <thead><tr><th>Item</th><th className="r">App says</th><th className="r">Counted</th><th className="r">{bad ? 'Missing' : 'Extra'}</th><th className="r">Worth</th>{deciding && <th className="r">Correct it</th>}</tr></thead>
        <tbody>
          {ls.map(l => {
            const diff = Math.abs(l.counted - Number(l.expected));
            return (
              <tr key={l.product_id} className={skip.has(l.product_id) ? 'is-skipped' : ''}>
                <td><strong>{l.name}</strong>{c.status === 'done' && !l.applied && <small>Left as it was</small>}</td>
                <td className="r" data-label="App says">{qty(Number(l.expected))}</td>
                <td className="r" data-label="Counted">{qty(l.counted)}</td>
                <td className={`r${bad ? ' sc-bad' : ''}`} data-label={bad ? 'Missing' : 'Extra'}>{qty(diff)} {pluralUnit(l.unit, diff)}</td>
                <td className="r" data-label="Worth">{naira(diff * Number(l.unit_cost))}</td>
                {deciding && (
                  <td className="r" data-label="Correct it">
                    <input type="checkbox" checked={!skip.has(l.product_id)} aria-label={`Correct ${l.name}`}
                           onChange={() => setSkip(o => { const n = new Set(o); if (n.has(l.product_id)) n.delete(l.product_id); else n.add(l.product_id); return n; })} />
                  </td>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );

  return (
    <>
      <div className="page-header">
        <div className="page-title"><h1>{whatOf(c)}</h1><p>{line}</p></div>
        <div className="sc-head-actions">
          {c.lines.length > 0 && <>
            <button className="btn-secondary" onClick={() => download('pdf')}><FileDown size={16} /> PDF</button>
            <button className="btn-secondary" onClick={() => download('xlsx')}><FileDown size={16} /> Excel</button>
          </>}
          {deciding ? <button className="btn-primary" onClick={() => setAsk(true)}>{toFix ? 'Correct my stock' : 'Close this count'}</button> : <Status s={c.status} />}
        </div>
      </div>
      {c.status === 'open' && <p className="sc-note">Counting is still going on. These are the items counted so far.</p>}
      <dl className="sc-totals">
        <div className={s.shortValue > 0 ? 'is-bad' : ''}><dt>Missing stock is worth</dt><dd>{naira(s.shortValue)}</dd><span>{s.short.length} item{s.short.length === 1 ? '' : 's'} short</span></div>
        <div><dt>Extra stock is worth</dt><dd>{naira(s.overValue)}</dd><span>{s.over.length} item{s.over.length === 1 ? '' : 's'} over</span></div>
        <div><dt>Matched</dt><dd>{s.match.toLocaleString()}</dd><span>of {c.lines.length.toLocaleString()} counted</span></div>
      </dl>
      {table('Missing', s.short, true)}
      {table('More than the app says', s.over, false)}
      {wrong.length === 0 && <div className="sc-empty"><Check size={26} aria-hidden="true" /><p>Everything counted matches the app.</p></div>}
      <p className="sc-note">Worth is what the stock cost you. Extra stock is often a delivery or a batch that was not recorded.</p>
      {deciding && (
        <div className="sc-foot">
          <button className="btn-secondary" disabled={backMut.pending} onClick={() => act(() => backMut.mutate(c.id), 'Sent back. Staff can count again.')}>Send back to count again</button>
          <button className="btn-ghost text-danger" disabled={cancelMut.pending} onClick={() => act(() => cancelMut.mutate(c.id), 'Count cancelled. Your stock has not changed.')}>Cancel this count</button>
        </div>
      )}
      {ask && (
        <ConfirmDialog danger={false} title={toFix ? 'Correct your stock?' : 'Close this count?'} confirmLabel={toFix ? 'Correct stock' : 'Close count'} pending={finishMut.pending}
          onCancel={() => setAsk(false)} onConfirm={finish}
          message={toFix ? <>{toFix} item{toFix === 1 ? '' : 's'} will change to what was counted. Anything sold since then is allowed for. Missing stock shows as a loss in your profit report.</> : 'Nothing in your stock will change.'} />
      )}
    </>
  );
}
