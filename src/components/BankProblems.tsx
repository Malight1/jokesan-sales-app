import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowRightLeft, Banknote, Copy as CopyIcon, UserRound, ChevronDown, ChevronRight, Check, RotateCcw, Sparkles, ShieldCheck, Search, AlertCircle,
} from 'lucide-react';
import SideSheet from './SideSheet';
import ConfirmDialog from './ConfirmDialog';
import { bank, BankFlag, BankFlagKind } from '../lib/api';
import { useQuery } from '../lib/hooks';
import { useToast } from '../lib/ToastContext';
import { naira } from '../lib/money';
import { fallbackExplanation, splitExplanation } from '../lib/bankFlags';
import './BankProblems.scss';

const KIND: Record<BankFlagKind, { icon: React.ComponentType<{ size?: number }>; label: string }> = {
  transfer_missing: { icon: ArrowRightLeft, label: 'Transfer not in the bank' },
  cash_not_banked: { icon: Banknote, label: 'Cash not banked' },
  paid_twice: { icon: CopyIcon, label: 'Paid twice?' },
  personal_spend: { icon: UserRound, label: 'Looks personal' },
};

const shortDate = (d: string) => new Date(String(d).slice(0, 10) + 'T00:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });

// "Problems we found" on a bank statement (0071). Each one is a question,
// not a verdict: the explanation gives the innocent reasons first, and the
// owner can mark it fine or act on it.
export default function BankProblems({ statementId, onChanged, refreshKey }: { statementId: string; onChanged: () => void; refreshKey?: string }) {
  const toast = useToast();
  // Re-checked whenever lines are matched, added or skipped on the page.
  const q = useQuery<BankFlag[]>(() => bank.flags(statementId), [statementId, refreshKey]);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [showFine, setShowFine] = useState(false);

  const flags = q.data ?? [];
  const live = flags.filter(f => f.status === 'open');
  const fine = flags.filter(f => f.status === 'fine');
  const current = flags.find(f => f.key === openKey) ?? null;

  const act = async (key: string, fn: () => Promise<void>, ok: string) => {
    setBusy(key);
    try { await fn(); toast.success(ok); setOpenKey(null); q.refetch(); onChanged(); }
    catch (e: any) { toast.error(e?.message ?? 'Could not do that. Try again.'); }
    finally { setBusy(null); }
  };

  if (q.loading && !q.data) {
    return (
      <section className="bp" aria-label="Checking for problems" aria-busy="true">
        <div className="bp-head"><Search size={18} aria-hidden="true" /><div><h3>Comparing the statement with your records…</h3></div></div>
        <div className="bp-sk" /><div className="bp-sk" />
      </section>
    );
  }
  if (q.error) return (
    <section className="bp is-error" role="alert">
      <div className="bp-head"><AlertCircle size={18} aria-hidden="true" />
        <div><h3>We couldn't run the bank check</h3><p>Your statement lines are fine. Try the check again in a moment.</p></div>
        <button type="button" className="btn-secondary btn-sm bp-retry" onClick={q.refetch}><RotateCcw size={13} aria-hidden="true" /> Try again</button>
      </div>
    </section>
  );

  return (
    <section className={`bp${live.length === 0 ? ' is-clear' : ''}`} aria-labelledby="bp-title">
      <div className="bp-head">
        {live.length === 0 ? <ShieldCheck size={18} aria-hidden="true" /> : <Search size={18} aria-hidden="true" />}
        <div>
          <h3 id="bp-title">{live.length === 0 ? 'No problems found' : `${live.length} thing${live.length === 1 ? '' : 's'} worth a look`}</h3>
          <p>
            {live.length === 0
              ? 'Transfers, cash deposits, supplier payments and personal spending all look in order on this statement.'
              : 'We compared this statement with your records. Each may have a simple reason, so open it and check before you decide.'}
          </p>
        </div>
      </div>

      {live.length > 0 && (
        <ul className="bp-list">
          {live.map((f, i) => {
            const Icon = KIND[f.kind].icon;
            return (
              <li key={f.key} className={`bp-card is-${f.kind}`} style={{ animationDelay: `${i * 40}ms` }}>
                <button type="button" className="bp-card-head" onClick={() => setOpenKey(f.key)} aria-haspopup="dialog">
                  <span className="bp-ico" aria-hidden="true"><Icon size={16} /></span>
                  <span className="bp-card-text">
                    <span className="bp-kind">{KIND[f.kind].label}</span>
                    <span className="bp-title">{f.title}</span>
                  </span>
                  <span className="bp-amt">{naira(f.amount)}</span>
                  <ChevronRight size={16} className="bp-chev" aria-hidden="true" />
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {fine.length > 0 && (
        <div className="bp-fine">
          <button type="button" className="bp-fine-toggle" onClick={() => setShowFine(s => !s)} aria-expanded={showFine}>
            {fine.length} marked as fine <ChevronDown size={14} className={showFine ? 'is-open' : ''} aria-hidden="true" />
          </button>
          {showFine && (
            <ul className="bp-fine-list">
              {fine.map(f => (
                <li key={f.key}>
                  <span className="bp-fine-text">
                    <span><Check size={14} aria-hidden="true" /> {f.title}, {naira(f.amount)}</span>
                    {f.resolved_by && <small>Marked fine by {f.resolved_by}{f.resolved_at ? ` on ${shortDate(f.resolved_at)}` : ''}</small>}
                  </span>
                  <button type="button" className="btn-ghost btn-sm" disabled={busy === f.key}
                          onClick={() => act(f.key, () => bank.setFlag(statementId, f.key, 'open'), 'Moved back to look at.')}>
                    <RotateCcw size={13} aria-hidden="true" /> Look again
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {current && <FlagSheet key={current.key} f={current} statementId={statementId} busy={busy === current.key} act={act} onClose={() => setOpenKey(null)} />}
    </section>
  );
}

function FlagSheet({ f, statementId, busy, act, onClose }: {
  f: BankFlag; statementId: string; busy: boolean; onClose: () => void;
  act: (key: string, fn: () => Promise<void>, ok: string) => Promise<void>;
}) {
  const Icon = KIND[f.kind].icon;
  const [text, setText] = useState<string | null>(f.explanation);
  const [source, setSource] = useState<'saved' | 'ai' | 'template' | null>(f.explanation ? 'saved' : null);
  const [confirmOwner, setConfirmOwner] = useState(false);

  useEffect(() => {
    if (text) return;
    let alive = true;
    bank.explain(statementId, f.key)
      .then(r => { if (alive) { setText(r.explanation); setSource(r.source); } })
      .catch(() => { if (alive) { setText(fallbackExplanation(f)); setSource('template'); } });
    return () => { alive = false; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const parts = text ? splitExplanation(text) : null;
  const canRecordOwner = f.kind === 'personal_spend' && f.line_id && f.evidence[0]?.recorded_as === 'Not recorded';
  const firstSale = f.kind === 'transfer_missing' ? f.evidence[0]?.sale : null;

  return (
    <>
      <SideSheet width={620} onClose={onClose} icon={<Icon size={20} />}
        title={f.title} subtitle={<>Around {shortDate(f.date)}{f.title.includes(naira(f.amount)) ? null : <>, <strong className="bp-sheet-amt">{naira(f.amount)}</strong></>}</>}
        footer={<>
          {firstSale && <Link className="btn-secondary" to={`/sales?find=${encodeURIComponent(String(firstSale))}`} onClick={onClose}>Open the sale</Link>}
          {canRecordOwner && <button type="button" className="btn-secondary" disabled={busy} onClick={() => setConfirmOwner(true)}>Owner took it</button>}
          <button type="button" className="btn-primary" disabled={busy}
                  onClick={() => act(f.key, () => bank.setFlag(statementId, f.key, 'fine'), 'Marked as fine. You can look again at any time.')}>
            {busy ? <RotateCcw size={15} className="spin" aria-hidden="true" /> : <Check size={15} aria-hidden="true" />} This is fine
          </button>
        </>}>
        <div className={`bp-explain${parts ? '' : ' is-loading'}`} aria-live="polite" aria-busy={!parts}>
          {!parts ? (
            <>
              <p className="bp-thinking"><Sparkles size={14} aria-hidden="true" /> Putting it in plain words…</p>
              <span className="bp-sk-line" /><span className="bp-sk-line w80" /><span className="bp-sk-line w60" />
            </>
          ) : (
            <>
              <p>{parts.body}</p>
              {parts.check && <p className="bp-check"><strong>What to check:</strong> {parts.check}</p>}
              {source === 'ai' || source === 'saved'
                ? <span className="bp-src"><Sparkles size={11} aria-hidden="true" /> Written by ProfixBook AI from the figures below</span>
                : null}
            </>
          )}
        </div>

        <h4 className="bp-ev-h">The figures behind it</h4>
        <Evidence f={f} />
        <p className="bp-note">This is a question, not a verdict. Marking it fine keeps a note of who decided, and you can look again later.</p>
      </SideSheet>

      {confirmOwner && (
        <ConfirmDialog danger={false} title="Record this as the owner taking money?" confirmLabel="Yes, record it" pending={busy}
          onCancel={() => setConfirmOwner(false)}
          onConfirm={() => act(f.key, () => bank.add(f.line_id!, 'owner_out', null, 'Personal, from the bank check'), 'Recorded as the owner taking money.')}
          message={<>{naira(f.amount)} on {shortDate(f.date)} will be recorded as money the owner took out, not a business cost, so your profit stays right. Only do this if it was not a business cost.</>} />
      )}
    </>
  );
}

function Evidence({ f }: { f: BankFlag }) {
  const rows = f.evidence;
  if (rows.length === 0) return null;
  if (f.kind === 'cash_not_banked') {
    return (
      <div className="bp-table-wrap">
        <table className="bp-table">
          <thead><tr><th scope="col">Day</th><th scope="col">Cash taken</th><th scope="col">Spent from till</th><th scope="col">Deposited</th><th scope="col">Not yet banked</th></tr></thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i}>
                <th scope="row">{shortDate(r.date)}</th>
                <td data-label="Cash taken">{naira(r.takings)}</td><td data-label="Spent from till">{naira(r.spent)}</td><td data-label="Deposited">{naira(r.deposited)}</td>
                <td data-label="Not yet banked" className={Number(r.gap) > 0 ? 'is-gap' : ''}>{naira(r.gap)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }
  if (f.kind === 'transfer_missing') {
    return (
      <div className="bp-table-wrap">
        <table className="bp-table">
          <thead><tr><th scope="col">Date</th><th scope="col">Sale</th><th scope="col">Customer</th><th scope="col">Recorded by</th><th scope="col">Amount</th></tr></thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i}>
                <th scope="row">{shortDate(r.date)}</th>
                <td data-label="Sale"><Link to={`/sales?find=${encodeURIComponent(String(r.sale))}`}>{r.sale}</Link></td>
                <td data-label="Customer">{r.customer}</td><td data-label="Recorded by">{r.recorded_by}</td><td data-label="Amount">{naira(r.amount)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }
  return (
    <div className="bp-table-wrap">
      <table className="bp-table">
        <thead><tr><th scope="col">Date</th><th scope="col">Description</th>{f.kind === 'personal_spend' && <th scope="col">Recorded as</th>}<th scope="col">Amount</th></tr></thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>
              <th scope="row">{shortDate(r.date)}</th>
              <td data-label="Description" className="bp-desc">{r.what}{r.reference ? `, ref ${r.reference}` : ''}</td>
              {f.kind === 'personal_spend' && <td data-label="Recorded as">{r.recorded_as}</td>}
              <td data-label="Amount">{naira(r.amount)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
