import React, { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { CalendarCheck, MessageCircle, Check, ArrowRight, AlertOctagon, HandCoins, Package, TrendingUp, Landmark } from 'lucide-react';
import { brief as briefApi } from '../lib/api';
import { useQuery } from '../lib/hooks';
import { useAuth } from '../lib/AuthContext';
import { whatsappLink } from '../lib/whatsapp';
import { useToast } from '../lib/ToastContext';
import { BriefData, BriefAction, briefActions, briefHeadline, briefWhatsApp } from '../lib/brief';
import './MondayBrief.scss';

const TONE_ICON: Record<BriefAction['tone'], React.ComponentType<{ size?: number }>> = {
  urgent: AlertOctagon, money: HandCoins, stock: Package, growth: TrendingUp, check: Landmark,
};

const dismissKey = (tenantId: string | undefined, monday: string) => `pb-brief-done:${tenantId ?? ''}:${monday}`;

// Three things to do this week, each with the number behind it. Shown on
// the owner's dashboard from Monday until they tick it off; a new one
// comes the next Monday. Hidden quietly if it can't load: the rest of the
// dashboard matters more.
export default function MondayBrief() {
  const { tenant } = useAuth();
  const q = useQuery<BriefData>(() => briefApi.get(), []);
  const b = q.data;
  const actions = useMemo(() => (b ? briefActions(b) : []), [b]);
  const [done, setDone] = useState(false);
  const toast = useToast();

  if (q.loading && !b) return <BriefSkeleton />;
  if (!b || q.error) return null;
  const key = dismissKey(tenant?.id, b.this_monday);
  if (done || localStorage.getItem(key)) return null;

  const weekOf = new Date(b.week_start + 'T00:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  const weekTo = new Date(b.week_end + 'T00:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  const share = whatsappLink(null, briefWhatsApp(b, actions, tenant?.name, `${window.location.origin}/dashboard`));

  const finish = () => {
    try { localStorage.setItem(key, '1'); } catch { /* private mode: just hide */ }
    setDone(true);
    toast.info('Brief put away. A fresh one comes next Monday.');
  };

  return (
    <section className="mb" aria-labelledby="mb-title">
      <header className="mb-head">
        <span className="mb-badge" aria-hidden="true"><CalendarCheck size={18} /></span>
        <div className="mb-head-text">
          <h2 id="mb-title">Your Monday brief</h2>
          <p>{weekOf} to {weekTo}. {briefHeadline(b)}</p>
        </div>
      </header>

      {actions.length === 0 ? (
        <div className="mb-clear">
          <Check size={18} aria-hidden="true" />
          <span>Nothing urgent this week. No late debts, nothing running out, no bills due. Keep recording every sale and expense.</span>
        </div>
      ) : (
        <ol className="mb-list">
          {actions.map((a, i) => {
            const Icon = TONE_ICON[a.tone];
            return (
              <li key={a.id} className={`mb-item is-${a.tone}`} style={{ animationDelay: `${0.05 * i}s` }}>
                <span className="mb-num" aria-hidden="true">{i + 1}</span>
                <div className="mb-body">
                  <h3><Icon size={15} aria-hidden="true" /> {a.title}</h3>
                  <p>{a.because}</p>
                </div>
                <div className="mb-side">
                  <strong className="mb-figure">{a.figure}</strong>
                  <Link to={a.to} className="mb-cta">{a.cta} <ArrowRight size={13} aria-hidden="true" /></Link>
                </div>
              </li>
            );
          })}
        </ol>
      )}

      <footer className="mb-foot">
        <a className="btn-secondary btn-sm mb-wa" href={share} target="_blank" rel="noopener noreferrer">
          <MessageCircle size={14} aria-hidden="true" /> Send to my WhatsApp
        </a>
        <button type="button" className="btn-ghost btn-sm" onClick={finish}>
          <Check size={14} aria-hidden="true" /> Done for this week
        </button>
      </footer>
    </section>
  );
}

function BriefSkeleton() {
  return (
    <section className="mb mb-skel" aria-label="Loading your Monday brief" role="status">
      <div className="sk sk-title" />
      {[0, 1, 2].map(i => <div key={i} className="sk sk-row" />)}
    </section>
  );
}
