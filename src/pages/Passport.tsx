import React, { useState } from 'react';
import {
  Stamp, Copy, Check, RefreshCw, Link2, Ban, ShieldCheck, Lightbulb, Eye, EyeOff, ExternalLink, ChevronRight, Send, Download, FileText,
} from 'lucide-react';
import { passport, passportLink, PassportIssued, PassportSnapshot } from '../lib/api';
import { useQuery } from '../lib/hooks';
import { useAuth } from '../lib/AuthContext';
import { useToast } from '../lib/ToastContext';
import { hasFeature } from '../lib/features';
import { naira } from '../lib/money';
import { ErrorState } from '../components/DataStates';
import PlanLock from '../components/PlanLock';
import SideSheet from '../components/SideSheet';
import ConfirmDialog from '../components/ConfirmDialog';
import PassportReport from '../components/passport/PassportReport';
import { passportTips } from '../lib/passportTips';
import './Passport.scss';

const day = (d: string) => new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const dayTime = (d: string) => new Date(d).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

export function linkState(p: PassportIssued, now = Date.now()): 'live' | 'revoked' | 'expired' {
  if (p.revoked_at) return 'revoked';
  if (new Date(p.expires_at).getTime() < now) return 'expired';
  return 'live';
}

// Downloads the official PDF of one issued link: the exact signed copy,
// with its QR code and fingerprint.
function DownloadPdfButton({ id, primary }: { id: string; primary?: boolean }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try {
      const [row, { generatePassportPdf }] = await Promise.all([passport.signed(id), import('../lib/passportPdf')]);
      await generatePassportPdf({ snapshot: row.snapshot, hash: row.hash, url: passportLink(row.token), issuedAt: row.issued_at, expiresAt: row.expires_at, lenderName: row.lender_name });
    } catch (e: any) {
      toast.error(e?.message ? `Could not make the PDF: ${e.message}` : 'Could not make the PDF. Try again.');
    } finally { setBusy(false); }
  };
  return (
    <button type="button" className={primary ? 'btn-primary' : 'btn-secondary'} onClick={run} disabled={busy} aria-busy={busy}>
      {busy ? <RefreshCw size={15} className="spin" aria-hidden="true" /> : <Download size={15} aria-hidden="true" />} {busy ? 'Preparing PDF…' : 'Download PDF'}
    </button>
  );
}

// Inside a sheet the button itself says "Copied", so no toast covers the
// sheet's close button; only a failure is announced.
async function copyText(text: string, toast: ReturnType<typeof useToast>) {
  try { await navigator.clipboard.writeText(text); return true; }
  catch { toast.error('Could not copy. Select the link and copy it.'); return false; }
}

function CopyButton({ text }: { text: string }) {
  const toast = useToast();
  const [done, setDone] = useState(false);
  return (
    <button type="button" className="btn-secondary" aria-live="polite"
            onClick={async () => { if (await copyText(text, toast)) { setDone(true); setTimeout(() => setDone(false), 1800); } }}>
      {done ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />} {done ? 'Copied' : 'Copy'}
    </button>
  );
}

export default function Passport() {
  const { tenant, profile } = useAuth();
  const allowed = hasFeature(tenant, 'passport') && profile?.role === 'admin';
  const snapQ = useQuery<PassportSnapshot | null>(() => (allowed ? passport.preview() : Promise.resolve(null)), [allowed]);
  const listQ = useQuery<PassportIssued[]>(() => (allowed ? passport.list() : Promise.resolve([])), [allowed]);
  const [sending, setSending] = useState(false);
  const [detail, setDetail] = useState<PassportIssued | null>(null);

  const header = (
    <div className="page-header">
      <div className="page-title">
        <h1>Financial Passport</h1>
        <p>An official, signed record of how your business is doing, to send with a loan application.</p>
      </div>
      {allowed && snapQ.data && (
        <div className="pport-head-actions">
          <button className="btn-secondary" onClick={() => { snapQ.refetch(); listQ.refetch(); }} disabled={snapQ.loading} aria-label="Refresh the figures">
            <RefreshCw size={15} className={snapQ.loading ? 'spin' : ''} aria-hidden="true" /> <span className="hide-sm">Refresh</span>
          </button>
          <button className="btn-primary" onClick={() => setSending(true)}>
            <Send size={15} aria-hidden="true" /> Send to a lender
          </button>
        </div>
      )}
    </div>
  );

  if (!hasFeature(tenant, 'passport')) return (
    <div className="pport">
      {header}
      <PlanLock feature="passport" title="Show a lender what your records prove" preview="passport"
        points={['An evidence score and a safe loan size', 'A signed PDF to attach to your loan application', 'A QR code lenders scan to check nothing was changed']}>
        <p>Turn the sales and bank records you already keep into an official Financial Passport.</p>
      </PlanLock>
    </div>
  );
  if (profile?.role !== 'admin') return (
    <div className="pport">{header}<ErrorState message="Only the business owner can see and send the Financial Passport." /></div>
  );
  if (snapQ.error) return <div className="pport">{header}<ErrorState message={snapQ.error} onRetry={snapQ.refetch} /></div>;
  const s = snapQ.data;
  if (!s) return <div className="pport">{header}<PassportSkeleton /></div>;

  const tips = passportTips(s);
  return (
    <div className="pport">
      {header}
      <div className="pport-grid">
        <div className="pport-main">
          <PassportReport s={s} audience="owner" />
        </div>
        <aside className="pport-side">
          <section className="pport-card pport-sees" aria-labelledby="pport-sees-h">
            <h3 id="pport-sees-h"><Eye size={16} aria-hidden="true" /> What a lender sees</h3>
            <ul className="pport-checks">
              <li><Check size={14} aria-hidden="true" /> This score, its parts and the safe loan size</li>
              <li><Check size={14} aria-hidden="true" /> Sales by month and the six key figures</li>
              <li><Check size={14} aria-hidden="true" /> Your business name, RC number and address</li>
            </ul>
            <p className="pport-not"><EyeOff size={14} aria-hidden="true" /> Never your customers, staff, stock or prices.</p>
          </section>
          {tips.length > 0 && (
            <section className="pport-card pport-tips" aria-labelledby="pport-tips-h">
              <h3 id="pport-tips-h"><Lightbulb size={16} aria-hidden="true" /> Raise your score</h3>
              <ul>{tips.map(t => <li key={t}>{t}</li>)}</ul>
            </section>
          )}
        </aside>
      </div>
      <IssuedLinks q={listQ} onOpen={setDetail} onSend={() => setSending(true)} />

      {sending && <SendSheet s={s} onClose={() => setSending(false)} onIssued={listQ.refetch} />}
      {detail && <LinkSheet p={detail} onClose={() => setDetail(null)}
                            onStopped={() => { setDetail(null); listQ.refetch(); }} />}
    </div>
  );
}

function SendSheet({ s, onClose, onIssued }: { s: PassportSnapshot; onClose: () => void; onIssued: () => void }) {
  const [lender, setLender] = useState('');
  const [days, setDays] = useState(30);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [consent, setConsent] = useState(false);
  const [issued, setIssued] = useState<{ id: string; url: string; expires: string; lender: string } | null>(null);
  const issue = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!consent) { setErr('Tick the box to confirm you agree to share these figures.'); return; }
    setBusy(true); setErr(null);
    try {
      const r = await passport.issue(lender.trim() || null, days, true);
      setIssued({ id: r.id, url: passportLink(r.token), expires: r.expires_at, lender: lender.trim() });
      onIssued();
    } catch (ex: any) {
      setErr(ex?.message ?? 'Could not make the link. Check your connection and try again.');
    } finally { setBusy(false); }
  };

  if (issued) {
    return (
      <SideSheet title="Your Passport is ready" subtitle={`Signed today. Works until ${day(issued.expires)}.`} icon={<ShieldCheck size={20} />} onClose={onClose}
        footer={<><button className="btn-secondary" onClick={onClose}>Done</button><DownloadPdfButton id={issued.id} primary /></>}>
        <div className="pport-done">
          <span className="pport-done-tick" aria-hidden="true"><Check size={26} /></span>
          <p>Download the PDF and send it to {issued.lender || 'the lender'} with your loan application. It carries a QR code and link they can use to check that nothing was changed.</p>
        </div>
        <div className="pport-doc" aria-hidden="true">
          <FileText size={22} />
          <div><strong>Financial Passport (PDF)</strong><span>2 pages, A4, with QR check code</span></div>
        </div>
        <div className="pport-field">
          <span>Check link</span>
          <div className="pport-copyrow">
            <input readOnly value={issued.url} onFocus={e => e.currentTarget.select()} aria-label="Passport check link" />
            <CopyButton text={issued.url} />
          </div>
          <small>Printed on the PDF too. Share it on its own only if the lender asks for a link.</small>
        </div>
        <a className="pport-open" href={issued.url} target="_blank" rel="noreferrer"><ExternalLink size={14} aria-hidden="true" /> See the check page</a>
      </SideSheet>
    );
  }

  return (
    <SideSheet title="Send to a lender" subtitle="We freeze today's figures, sign them and make a PDF for you to send." icon={<Stamp size={20} />} onClose={onClose}
      footer={<><button type="button" className="btn-secondary" onClick={onClose} disabled={busy}>Cancel</button>
        <button type="submit" form="pport-send-form" className="btn-primary" disabled={busy}>
          {busy ? <><RefreshCw size={15} className="spin" aria-hidden="true" /> Signing…</> : <><Stamp size={15} aria-hidden="true" /> Sign the Passport</>}
        </button></>}>
      <form id="pport-send-form" onSubmit={issue} noValidate>
        <div className="pport-summary">
          <div><span>Evidence score</span><strong>{s.score}<small>/100</small></strong></div>
          <div><span>Safe loan size</span><strong>{s.safe_loan.amount > 0 ? naira(s.safe_loan.amount) : 'Not yet'}</strong></div>
        </div>
        <label className="pport-field">
          <span>Lender's name <em>(optional)</em></span>
          <input value={lender} onChange={e => setLender(e.target.value)} placeholder="For example, Moniepoint" maxLength={80} autoComplete="organization" aria-describedby="pport-lender-help" />
          <small id="pport-lender-help">Printed on the Passport as "Prepared for…".</small>
        </label>
        <fieldset className="pport-days">
          <legend>How long the link works</legend>
          {[14, 30, 60].map(d => (
            <label key={d} className={days === d ? 'is-on' : ''}>
              <input type="radio" name="pport-days" checked={days === d} onChange={() => setDays(d)} /> {d} days
            </label>
          ))}
        </fieldset>
        <label className={`pport-consent${err && !consent ? ' is-err' : ''}`}>
          <input type="checkbox" checked={consent} onChange={e => { setConsent(e.target.checked); if (e.target.checked) setErr(null); }} />
          <span>I agree to share these figures and my business name, RC number and address with {lender.trim() || 'this lender'} so they can assess a loan.</span>
        </label>
        <p className="pport-help">You can stop the Passport at any time. It ends by itself after the days you pick, and we delete it 90 days after that.</p>
        {err && <p className="pport-err" role="alert">{err}</p>}
      </form>
    </SideSheet>
  );
}

function LinkSheet({ p, onClose, onStopped }: { p: PassportIssued; onClose: () => void; onStopped: () => void }) {
  const toast = useToast();
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const st = linkState(p);
  const url = passportLink(p.token);

  const stop = async () => {
    setBusy(true);
    try { await passport.revoke(p.id); toast.success('Passport stopped. Checks now show it was withdrawn.'); onStopped(); }
    catch (e: any) { toast.error(e?.message ?? 'Could not stop the link.'); setBusy(false); setConfirm(false); }
  };

  return (
    <>
      <SideSheet title={p.lender_name || 'Lender not named'} subtitle={`Sent ${day(p.issued_at)}`} icon={<Link2 size={20} />} onClose={onClose}
        footer={st === 'live'
          ? <><button className="btn-danger" onClick={() => setConfirm(true)}><Ban size={15} aria-hidden="true" /> Stop this Passport</button>
              <DownloadPdfButton id={p.id} primary /></>
          : <button className="btn-secondary" onClick={onClose}>Close</button>}>
        <span className={`pport-pill is-${st}`}>{st === 'live' ? `Live until ${day(p.expires_at)}` : st === 'revoked' ? `Stopped ${day(p.revoked_at!)}` : `Expired ${day(p.expires_at)}`}</span>
        <dl className="pport-dl">
          <div><dt>Score when sent</dt><dd>{p.score}/100 <small>{p.band}</small></dd></div>
          <div><dt>Safe loan shown</dt><dd>{naira(p.safe_loan)}</dd></div>
          <div><dt>Checked by the lender</dt><dd>{p.views === 0 ? 'Not yet' : `${p.views} time${p.views === 1 ? '' : 's'}`}</dd></div>
          <div><dt>Last checked</dt><dd>{p.last_viewed_at ? dayTime(p.last_viewed_at) : '-'}</dd></div>
        </dl>
        {st === 'live' && (
          <div className="pport-field">
            <span>Check link</span>
            <div className="pport-copyrow">
              <input readOnly value={url} onFocus={e => e.currentTarget.select()} aria-label="Passport check link" />
              <CopyButton text={url} />
            </div>
          </div>
        )}
        <a className="pport-open" href={url} target="_blank" rel="noreferrer"><ExternalLink size={14} aria-hidden="true" /> See the check page</a>
        <p className="pport-help pport-frozen">The figures are frozen as they were on {day(p.issued_at)}. To share newer figures, sign a new Passport.</p>
      </SideSheet>
      {confirm && (
         <ConfirmDialog title="Stop this Passport?" confirmLabel="Stop it" pending={busy} onConfirm={stop} onCancel={() => setConfirm(false)}
          message={<>Anyone who checks this Passport, on the PDF or the link, will see that you withdrew it. This can't be undone, but you can sign a new one at any time.</>} />
      )}
    </>
  );
}

function IssuedLinks({ q, onOpen, onSend }: {
  q: { data: PassportIssued[] | null; loading: boolean; error: string | null; refetch: () => void };
  onOpen: (p: PassportIssued) => void; onSend: () => void;
}) {
  const rows = q.data ?? [];
  return (
    <section className="pport-card pport-links" aria-labelledby="pport-links-h">
      <h3 id="pport-links-h">Passports you have signed</h3>
      {q.error ? <ErrorState message={q.error} onRetry={q.refetch} />
        : q.loading && !q.data ? <div className="pport-sk-rows" aria-busy="true">{[0, 1].map(i => <span key={i} className="sk sk-row" />)}</div>
        : rows.length === 0 ? (
          <div className="pport-empty">
            <span className="pport-empty-icon" aria-hidden="true"><Stamp size={22} /></span>
            <p><strong>No Passports yet</strong>When a lender asks for proof of your business, sign a Passport and send them the PDF.</p>
            <button className="btn-secondary" onClick={onSend}><Stamp size={15} aria-hidden="true" /> Sign your first Passport</button>
          </div>
        ) : (
          <ul className="pport-rows">
            {rows.map(p => {
              const st = linkState(p);
              return (
                <li key={p.id}>
                  <button type="button" className="pport-row" onClick={() => onOpen(p)}>
                    <span className="pport-row-main">
                      <strong>{p.lender_name || 'Lender not named'}</strong>
                      <small>Sent {day(p.issued_at)} · score {p.score}</small>
                    </span>
                    <span className="pport-row-views">{p.views === 0 ? 'Not checked yet' : `Checked ${p.views}×`}</span>
                    <span className={`pport-pill is-${st}`}>{st === 'live' ? `Live until ${day(p.expires_at)}` : st === 'revoked' ? 'Stopped' : 'Expired'}</span>
                    <ChevronRight size={16} className="pport-row-chev" aria-hidden="true" />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
    </section>
  );
}

function PassportSkeleton() {
  return (
    <div className="pport-grid" aria-busy="true" aria-label="Loading your Passport">
      <div className="pport-main">
        <div className="pport-card pport-sk-hero"><span className="sk sk-ring" /><div><span className="sk sk-line w40" /><span className="sk sk-line w70" /><span className="sk sk-block" /></div></div>
        <div className="pport-sk-figs">{[0, 1, 2, 3, 4, 5].map(i => <span key={i} className="sk sk-fig" />)}</div>
      </div>
      <aside className="pport-side"><div className="pport-card"><span className="sk sk-line w40" /><span className="sk sk-block" /><span className="sk sk-line w70" /></div></aside>
    </div>
  );
}
