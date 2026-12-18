import React, { useMemo, useState } from 'react';
import { CheckCircle2, ChevronRight, X } from 'lucide-react';
import { platform, AppErrorRow } from '../../lib/api';
import { useQuery } from '../../lib/hooks';
import { useToast } from '../../lib/ToastContext';
import { Loading, ErrorState } from '../../components/DataStates';
import PlatformGate from '../../components/PlatformGate';
import Modal from '../../components/Modal';
import { ago } from '../../components/SupportConversation';
import '../Support.scss';

const KIND: Record<AppErrorRow['kind'], string> = {
  crash: 'Page stopped working',
  script: 'Something failed on the page',
  server: 'The server sent back a fault',
};
const plural = (n: number, one: string, many: string) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
const who = (e: AppErrorRow) => e.businesses.length === 0 ? 'Someone signed out'
  : e.businesses.length === 1 ? e.businesses[0] : `${e.businesses[0]} and ${plural(e.businesses.length - 1, 'other', 'others')}`;

export default function PlatformErrors() {
  return <PlatformGate><ErrorsPanel /></PlatformGate>;
}

function ErrorsPanel() {
  const toast = useToast();
  const { data: rows, loading, error, refetch } = useQuery<AppErrorRow[]>(() => platform.appErrors(), []);
  const [view, setView] = useState<'open' | 'fixed'>('open');
  const [openRow, setOpenRow] = useState<AppErrorRow | null>(null);
  const [saving, setSaving] = useState(false);

  const groups = useMemo(() => ({
    open: (rows ?? []).filter(r => r.status === 'open'),
    fixed: (rows ?? []).filter(r => r.status === 'fixed'),
  }), [rows]);

  const setFixed = async (row: AppErrorRow) => {
    setSaving(true);
    try {
      await platform.setErrorFixed(row.id, row.status === 'open');
      toast.success(row.status === 'open' ? 'Marked as fixed. It opens again if it comes back.' : 'Opened again.');
      setOpenRow(null);
      refetch();
    } catch (e: any) {
      toast.error(e?.message ?? 'Could not save that.');
    } finally { setSaving(false); }
  };

  return (
    <div>
      <div className="page-header">
        <div className="page-title">
          <h1>App errors</h1>
          <p>{!rows ? ' ' : groups.open.length === 0 ? 'Nothing is broken that we know of.'
            : `${plural(groups.open.length, 'problem', 'problems')} to look at, newest first.`}</p>
        </div>
      </div>

      {loading && !rows && <Loading label="Loading errors…" />}
      {error && <ErrorState message={error} onRetry={refetch} />}

      {!error && rows && (
        <>
          <div className="sp-toolbar">
            <div className="sp-tabs" role="tablist" aria-label="Which errors">
              {(['open', 'fixed'] as const).map(v => (
                <button key={v} role="tab" aria-selected={view === v} className={view === v ? 'is-on' : ''} onClick={() => setView(v)}>
                  {v === 'open' ? 'To look at' : 'Fixed'} <span className="sp-count">{groups[v].length}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="sp-inbox">
            {groups[view].length === 0 ? (
              <div className="sp-inbox-empty">
                {view === 'open' ? <><CheckCircle2 size={28} /><strong>All clear</strong>New errors show here as they happen.</> : 'Nothing marked as fixed yet.'}
              </div>
            ) : groups[view].map(e => (
              <button key={e.id} type="button" className="sp-row sp-row-button" onClick={() => setOpenRow(e)}>
                <span className="sp-row-main">
                  <span className="sp-row-top"><span className="sp-row-subject">{e.message}</span></span>
                  <span className="sp-row-sub">{who(e)}{` · ${e.page || '/'} · ${KIND[e.kind]}`}</span>
                </span>
                <span className="sp-row-side">
                  <strong>{plural(e.times, 'time', 'times')}</strong>
                  <span>{ago(e.last_seen)}</span>
                </span>
                <ChevronRight size={16} aria-hidden="true" />
              </button>
            ))}
          </div>
        </>
      )}

      {openRow && (
        <Modal onClose={() => setOpenRow(null)} maxWidth={680}>
          <div className="modal-header">
            <h2>{KIND[openRow.kind]}</h2>
            <button className="close-btn" onClick={() => setOpenRow(null)} aria-label="Close"><X size={18} /></button>
          </div>
          <div className="modal-body">
            <p className="ae-message">{openRow.message}</p>
            <dl className="ae-facts">
              <div><dt>Page</dt><dd>{openRow.page || '/'}</dd></div>
              <div><dt>Happened</dt><dd>{plural(openRow.times, 'time', 'times')}</dd></div>
              <div><dt>First seen</dt><dd>{new Date(openRow.first_seen).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}</dd></div>
              <div><dt>Last seen</dt><dd>{new Date(openRow.last_seen).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}</dd></div>
              <div><dt>Last device</dt><dd>{openRow.device || 'Not known'}</dd></div>
              <div><dt>App release</dt><dd>{openRow.app_version || 'Not known'}</dd></div>
              <div className="is-wide"><dt>Businesses</dt><dd>{openRow.businesses.length ? openRow.businesses.join(', ') : 'Nobody was signed in'}</dd></div>
            </dl>
            {openRow.stack && <pre className="ae-stack" tabIndex={0} aria-label="Where in the code">{openRow.stack}</pre>}
          </div>
          <div className="modal-footer">
            <button type="button" className="btn-secondary" onClick={() => setOpenRow(null)}>Close</button>
            <button type="button" className="btn-primary" disabled={saving} onClick={() => setFixed(openRow)}>
              {saving ? 'Saving…' : openRow.status === 'open' ? 'Mark as fixed' : 'Open again'}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
