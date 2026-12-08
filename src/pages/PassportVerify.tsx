import React, { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { ShieldCheck, ShieldAlert, ShieldX, Clock, Printer, Building2, Fingerprint, Download, RefreshCw } from 'lucide-react';
import { passport, PassportCheck, PassportStatus } from '../lib/api';
import { naira } from '../lib/money';
import BrandMark from '../components/BrandMark';
import PassportReport from '../components/passport/PassportReport';
import '../components/passport/PassportReport.scss';
import './PassportVerify.scss';

const longDate = (d: string) => new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });

const BANNER: Record<Exclude<PassportStatus, 'error' | 'not_found'>, { icon: React.ReactNode; title: string; tone: string }> = {
  valid: { icon: <ShieldCheck size={22} />, title: 'Verified. Unchanged since it was issued.', tone: 'ok' },
  changed: { icon: <ShieldAlert size={22} />, title: 'Warning: these figures have been changed since they were signed.', tone: 'bad' },
  revoked: { icon: <ShieldX size={22} />, title: 'The business has withdrawn this Passport.', tone: 'bad' },
  expired: { icon: <Clock size={22} />, title: 'This Passport has expired.', tone: 'warn' },
};

// Public page a lender opens from the link. No sign-in, read-only.
export default function PassportVerify() {
  const { token = '' } = useParams();
  const [r, setR] = useState<PassportCheck | null>(null);
  const [err, setErr] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    document.title = 'Financial Passport · ProfixBook';
    // Private page: keep it out of search engines.
    const robots = document.createElement('meta');
    robots.name = 'robots'; robots.content = 'noindex, nofollow';
    document.head.appendChild(robots);
    let live = true;
    setR(null); setErr(false);
    if (!/^[0-9a-f]{32,128}$/i.test(token)) { setR({ status: 'not_found' }); return; }
    passport.check(token).then(x => { if (live) setR(x); }, () => { if (live) setErr(true); });
    return () => { live = false; robots.remove(); };
  }, [token, attempt]);

  return (
    <div className="pv">
      <header className="pv-top">
        <a href="/" className="pv-brand"><BrandMark size={28} /> <span>ProfixBook</span></a>
        <span className="pv-kind">Financial Passport</span>
      </header>
      <main className="pv-main">
        {err || r?.status === 'error' ? (
          <Notice title="We couldn't check this Passport just now." body="Your connection or our service had a problem. Try again in a moment.">
            <button className="btn-primary" onClick={() => setAttempt(a => a + 1)}>Try again</button>
          </Notice>
        ) : !r ? <VerifySkeleton />
          : r.status === 'not_found' || !r.snapshot ? (
            <Notice title="This Passport link doesn't exist." body="Check the link was copied in full, or ask the business to send it again." />
          ) : (
            <Body r={r} />
          )}
      </main>
      <footer className="pv-foot">
        Figures come from the business's own sales, payment and bank records kept in ProfixBook. The signature proves they have not been edited since the date shown; it is not an audit.
        <br />The business agreed to share these figures for a loan assessment. Use them only for that, and do not pass them on. <a href="/privacy">Privacy policy</a>
      </footer>
    </div>
  );
}

function Body({ r }: { r: PassportCheck }) {
  const s = r.snapshot!;
  const [busy, setBusy] = useState(false);
  const [pdfErr, setPdfErr] = useState(false);
  const download = async () => {
    setBusy(true); setPdfErr(false);
    try {
      const { generatePassportPdf } = await import('../lib/passportPdf');
      await generatePassportPdf({ snapshot: s, hash: r.hash!, url: window.location.href.split('#')[0], issuedAt: r.issued_at!, expiresAt: r.expires_at!, lenderName: r.lender_name });
    } catch { setPdfErr(true); } finally { setBusy(false); }
  };
  const b = BANNER[r.status as keyof typeof BANNER];
  return (
    <>
      <section className={`pv-banner is-${b.tone}`} role="status">
        <span aria-hidden="true">{b.icon}</span>
        <div>
          <strong>{b.title}</strong>
          <p>
            {r.status === 'valid' && <>Signed on {longDate(r.issued_at!)}. Valid until {longDate(r.expires_at!)}.</>}
            {r.status === 'changed' && <>Do not rely on the figures below. Ask the business for a new link.</>}
            {r.status === 'revoked' && <>Withdrawn on {longDate(r.revoked_at!)}. The figures below are shown for your records only.</>}
            {r.status === 'expired' && <>It ran out on {longDate(r.expires_at!)}. Ask the business for a fresh link with up-to-date figures.</>}
          </p>
        </div>
      </section>

      <section className="pv-biz">
        <span className="pv-biz-icon" aria-hidden="true"><Building2 size={20} /></span>
        <div>
          <h1>{s.business.name}</h1>
          <p>
            {[s.business.rc_number && `RC ${s.business.rc_number.replace(/^\s*RC[\s.:-]*/i, "")}`, s.business.address, `On ProfixBook since ${longDate(s.business.on_profixbook_since)}`].filter(Boolean).join(' · ')}
          </p>
          {r.lender_name && <p className="pv-for">Prepared for {r.lender_name}</p>}
        </div>
        <div className="pv-actions">
          {r.status === 'valid' && r.hash && (
            <button className="btn-primary" onClick={download} disabled={busy} aria-busy={busy}>
              {busy ? <RefreshCw size={15} className="spin" aria-hidden="true" /> : <Download size={15} aria-hidden="true" />} {busy ? 'Preparing PDF…' : 'Download PDF'}
            </button>
          )}
          <button className="btn-secondary" onClick={() => window.print()}><Printer size={15} aria-hidden="true" /> Print</button>
          {pdfErr && <small className="pv-pdf-err" role="alert">Could not make the PDF. Try again or print the page.</small>}
        </div>
      </section>

      <div className={r.status === 'valid' ? '' : 'pv-dim'}>
        <PassportReport s={s} audience="lender" />
      </div>

      <section className="pv-proof">
        <Fingerprint size={16} aria-hidden="true" />
        <div>
          <strong>Fingerprint</strong>
          <code>{r.fingerprint}</code>
          <small>The start of the SHA-256 fingerprint of these figures, signed by ProfixBook. If you print this page, the business can read it back to you to confirm it is the same Passport. Owed by customers at signing: {naira(s.figures.owed_by_customers)}.</small>
        </div>
      </section>
    </>
  );
}

function Notice({ title, body, children }: { title: string; body: string; children?: React.ReactNode }) {
  return (
    <section className="pv-notice">
      <ShieldAlert size={28} aria-hidden="true" />
      <h1>{title}</h1>
      <p>{body}</p>
      {children}
    </section>
  );
}

function VerifySkeleton() {
  return (
    <div className="pv-sk" aria-busy="true" aria-label="Checking the signature">
      <span className="pv-sk-banner" />
      <span className="pv-sk-biz" />
      <span className="pv-sk-hero" />
      <p className="pv-checking">Checking the signature…</p>
    </div>
  );
}
