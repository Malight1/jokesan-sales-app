import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, X } from 'lucide-react';
import { offline, OfflineGap, OfflineSale } from '../lib/api';
import { useAuth } from '../lib/AuthContext';
import { useQuery } from '../lib/hooks';
import { useToast } from '../lib/ToastContext';
import DataTable, { Column } from '../components/DataTable';
import StockViews from '../components/StockViews';
import Modal from '../components/Modal';
import './OfflineSales.scss';

const naira = (n: number) => '₦' + Number(n || 0).toLocaleString('en-NG', { maximumFractionDigits: 2 });
const when = (d: string) => new Date(d).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

// How long it sat on the device, in words.
export function waited(made: string, received: string): string {
  const mins = Math.max(0, Math.round((+new Date(received) - +new Date(made)) / 60000));
  if (mins < 1) return 'straight away';
  if (mins < 60) return `${mins} min later`;
  if (mins < 48 * 60) { const h = Math.round(mins / 60); return `${h} hour${h === 1 ? '' : 's'} later`; }
  return `${Math.round(mins / 1440)} days later`;
}
// A day on one device is long enough to ask about.
const isLate = (r: OfflineSale) => +new Date(r.received_at) - +new Date(r.made_at) > 24 * 3600_000;

const STATUS: Record<OfflineSale['status'], { word: string; tone: string }> = {
  posted: { word: 'Recorded', tone: 'success' },
  review: { word: 'To check', tone: 'warning' },
  dismissed: { word: 'Left out', tone: 'gray' },
};
const Badge = ({ r }: { r: OfflineSale }) => <span className={`badge-${STATUS[r.status].tone}`}>{STATUS[r.status].word}</span>;

type View = 'all' | OfflineSale['status'];

export default function OfflineSales() {
  const { profile } = useAuth();
  const isOwner = profile?.role === 'admin';
  const { data, loading, error, refetch } = useQuery(
    () => Promise.all([offline.list(), offline.gaps()]).then(([list, gaps]) => ({ list: list ?? [], gaps: gaps ?? [] })), []);
  // Sales land here without a refresh.
  useEffect(() => {
    const t = window.setInterval(() => { if (document.visibilityState === 'visible' && navigator.onLine) void refetch(); }, 20_000);
    return () => window.clearInterval(t);
  }, [refetch]);
  const [view, setView] = useState<View>('all');
  const [open, setOpen] = useState<OfflineSale | null>(null);
  const [gap, setGap] = useState<OfflineGap | null>(null);

  const list = data?.list ?? [];
  const gaps = data?.gaps ?? [];
  const count = (s: OfflineSale['status']) => list.filter(r => r.status === s).length;
  const shown = view === 'all' ? list : list.filter(r => r.status === view);
  const settled = () => { setOpen(null); setGap(null); refetch(); };

  const columns: Column<OfflineSale>[] = [
    { key: 'made_at', header: 'Sold', value: r => r.made_at, render: r => <span className="os-nowrap">{when(r.made_at)}</span> },
    { key: 'sold_by', header: 'Sold by', value: r => r.sold_by, render: r => <strong>{r.sold_by}</strong> },
    { key: 'what', header: 'Sale', value: r => r.doc_no ?? r.label ?? '', render: r => (
      <span className="os-what"><span>{r.doc_no ?? (r.kind === 'payment' ? 'Payment on a sale' : 'Not recorded')}</span><small>{itemsLine(r)}</small></span>) },
    { key: 'amount', header: 'Amount', align: 'right', money: true, value: r => Number(r.amount), render: r => <strong className="tabular">{naira(r.amount)}</strong> },
    { key: 'received_at', header: 'Reached you', value: r => r.received_at, render: r => (
      <span className="os-what"><span className={isLate(r) ? 'os-late' : undefined}>{waited(r.made_at, r.received_at)}</span><small>{when(r.received_at)}</small></span>) },
    { key: 'status', header: 'Status', value: r => STATUS[r.status].word, render: r => <Badge r={r} /> },
  ];

  return (
    <div className="offline-sales">
      <div className="page-header">
        <div className="page-title">
          <h1>Offline sales</h1>
          <p>Sales made without internet come to you by themselves the moment that device is back online, whoever is signed in on it. Until then they are only on the device, so they can't show here yet.</p>
        </div>
      </div>

      {gaps.length > 0 && (
        <section className="os-missing" aria-labelledby="os-missing-h">
          <h2 id="os-missing-h"><AlertTriangle size={18} aria-hidden="true" /> {gaps.length === 1 ? 'One offline sale never reached you' : `${gaps.length} offline sales never reached you`}</h2>
          <p>Each offline sale gets a number on the device it was made on. A number listed here was used, but its sale didn't arrive. Ask the person, and compare your stock.</p>
          <ul>
            {gaps.map(g => (
              <li key={`${g.device}-${g.seq}`}>
                <span>
                  <strong>Number {g.seq}</strong> on the device {g.seller ?? 'a colleague'} used,{' '}
                  {g.before_at ? `between ${when(g.before_at)} and ${when(g.after_at)}` : `before ${when(g.after_at)}`}
                </span>
                {isOwner && <button type="button" className="btn-secondary btn-sm" onClick={() => setGap(g)}>Settle</button>}
              </li>
            ))}
          </ul>
        </section>
      )}

      <DataTable
        columns={columns}
        rows={data ? shown : null}
        loading={loading && !data}
        error={data ? null : error}
        onRetry={refetch}
        getRowKey={r => r.id}
        onRowClick={setOpen}
        rowLabel={r => `${naira(r.amount)} sold by ${r.sold_by}, ${STATUS[r.status].word}`}
        searchKeys={[r => r.sold_by, r => r.doc_no ?? '', r => r.customer ?? '', r => itemsLine(r)]}
        searchPlaceholder="Search by seller, invoice or product…"
        exportName="offline-sales"
        exportTitle="Offline sales"
        views={list.length > 0 && (
          <StockViews value={view} onChange={k => setView(k as View)} label="Show offline sales" views={[
            { key: 'all', label: 'All', count: list.length },
            { key: 'review', label: 'To check', count: count('review'), tone: 'warn' },
            { key: 'posted', label: 'Recorded', count: count('posted') },
            { key: 'dismissed', label: 'Left out', count: count('dismissed') },
          ]} />
        )}
        mobileRow={r => (
          <>
            <span className="dt-m-main"><strong>{r.sold_by}</strong><small>{when(r.made_at)} · {r.doc_no ?? itemsLine(r)}</small></span>
            <span className="dt-m-side"><strong className="tabular">{naira(r.amount)}</strong>{r.status === 'posted' ? <small>Recorded</small> : <Badge r={r} />}</span>
          </>
        )}
        emptyMessage={list.length > 0 ? 'None in this list.' : 'No offline sales yet. When the internet drops and your staff keep selling, every sale shows here.'}
      />

      {open && <EntryDialog row={open} isOwner={isOwner} onClose={() => setOpen(null)} onSettled={settled} />}
      {gap && <GapDialog gap={gap} onClose={() => setGap(null)} onSettled={settled} />}
    </div>
  );
}

function itemsLine(r: OfflineSale): string {
  const items = r.items ?? [];
  if (!items.length) return r.kind === 'payment' ? 'Payment' : r.label ?? '';
  return `${items[0].qty} ${items[0].name}${items.length > 1 ? ` and ${items.length - 1} more` : ''}`;
}

function EntryDialog({ row: r, isOwner, onClose, onSettled }: { row: OfflineSale; isOwner: boolean; onClose: () => void; onSettled: () => void }) {
  const toast = useToast();
  const [leaving, setLeaving] = useState(false);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const run = async (work: () => Promise<unknown>, done: string) => {
    setBusy(true); setErr(null);
    try { await work(); toast.success(done); onSettled(); }
    catch (e: any) { setErr(e?.message ?? 'Could not save that. Try again.'); }
    finally { setBusy(false); }
  };
  const different = r.recorded != null && Math.abs(Number(r.recorded) - Number(r.amount)) >= 1;

  return (
    <Modal onClose={onClose} maxWidth={560}>
      <div className="modal-header">
        <h2>{naira(r.amount)} {r.kind === 'sale' ? 'sale' : 'payment'} by {r.sold_by}</h2>
        <button className="close-btn" onClick={onClose} aria-label="Close"><X size={18} /></button>
      </div>
      <div className="modal-body">
        {r.status === 'review' && (
          <div className="alert alert-warning"><span><strong>This sale reached you, but it could not go into your books by itself.</strong> {r.reason}</span></div>
        )}
        {r.note && <div className="alert alert-info"><span>{r.note}</span></div>}
        {different && <div className="alert alert-warning"><span>The till showed {naira(r.amount)}, but the sale was recorded as {naira(Number(r.recorded))}.</span></div>}

        <dl className="os-facts">
          <div><dt>Sold</dt><dd>{when(r.made_at)}</dd></div>
          <div><dt>Reached you</dt><dd>{when(r.received_at)} ({waited(r.made_at, r.received_at)})</dd></div>
          <div><dt>Signed in when it was sent</dt><dd>{r.sent_by ?? 'Nobody'}</dd></div>
          <div><dt>Customer</dt><dd>{r.customer ?? 'Walk-in'}</dd></div>
          <div><dt>Paid by</dt><dd>{r.paid_by ?? 'Not said'}</dd></div>
          <div><dt>Status</dt><dd><Badge r={r} /></dd></div>
          {r.decided_by && r.decided_at && <div className="is-wide"><dt>Settled by</dt><dd>{r.decided_by}, {when(r.decided_at)}{r.decision_note ? `. "${r.decision_note}"` : ''}</dd></div>}
        </dl>

        {r.items && r.items.length > 0 && (
          <ul className="os-items">
            {r.items.map((i, n) => (
              <li key={n}><span>{i.name}</span><span className="tabular">{i.qty} × {naira(i.price)}</span><strong className="tabular">{naira(i.qty * i.price)}</strong></li>
            ))}
          </ul>
        )}

        {leaving && (
          <div className="form-group">
            <label htmlFor="os-note">Why is this sale not being recorded?</label>
            <textarea id="os-note" rows={2} value={note} onChange={e => setNote(e.target.value)} autoFocus placeholder="For example: entered twice by mistake" />
          </div>
        )}
        {err && <div className="alert alert-danger" role="alert"><span>{err}</span></div>}
      </div>
      <div className="modal-footer">
        {r.status === 'posted' && r.sale_id && <Link className="btn-secondary" to={`/sales?open=${r.sale_id}`}>Open the sale</Link>}
        {isOwner && r.status === 'review' && !leaving && (
          <>
            <button type="button" className="btn-secondary" disabled={busy} onClick={() => setLeaving(true)}>Leave it out</button>
            <button type="button" className="btn-primary" disabled={busy} onClick={() => run(() => offline.record(r.id), 'Sale recorded.')}>{busy ? 'Recording…' : 'Record this sale'}</button>
          </>
        )}
        {isOwner && r.status === 'review' && leaving && (
          <>
            <button type="button" className="btn-secondary" disabled={busy} onClick={() => setLeaving(false)}>Back</button>
            <button type="button" className="btn-danger" disabled={busy || note.trim().length < 3} onClick={() => run(() => offline.dismiss(r.id, note), 'Left out. It stays on this list with your reason.')}>{busy ? 'Saving…' : 'Leave it out'}</button>
          </>
        )}
        {(r.status !== 'review' || !isOwner) && <button type="button" className="btn-primary" onClick={onClose}>Close</button>}
      </div>
    </Modal>
  );
}

function GapDialog({ gap, onClose, onSettled }: { gap: OfflineGap; onClose: () => void; onSettled: () => void }) {
  const toast = useToast();
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setErr(null);
    try { await offline.settleGap(gap.device, gap.seq, note); toast.success('Settled. Your note is in the audit log.'); onSettled(); }
    catch (x: any) { setErr(x?.message ?? 'Could not save that. Try again.'); }
    finally { setBusy(false); }
  };
  return (
    <Modal onClose={onClose} maxWidth={440}>
      <form onSubmit={save}>
        <div className="modal-header">
          <h2>What happened to this sale?</h2>
          <button type="button" className="close-btn" onClick={onClose} aria-label="Close"><X size={18} /></button>
        </div>
        <div className="modal-body">
          <div className="form-group">
            <label htmlFor="os-gap">What you found out</label>
            <textarea id="os-gap" rows={3} value={note} onChange={e => setNote(e.target.value)} autoFocus placeholder="For example: the phone was reset before it connected, sale entered again by hand" />
          </div>
          {err && <div className="alert alert-danger" role="alert"><span>{err}</span></div>}
        </div>
        <div className="modal-footer">
          <button type="button" className="btn-secondary" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn-primary" disabled={busy || note.trim().length < 3}>{busy ? 'Saving…' : 'Settle'}</button>
        </div>
      </form>
    </Modal>
  );
}
