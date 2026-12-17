import React from 'react';
import { Link } from 'react-router-dom';
import { Check, Lock } from 'lucide-react';
import { useAuth } from '../lib/AuthContext';
import { Feature, lockFor, planFor, upgradeLink } from '../lib/features';
import PlanPreview, { PreviewKind } from './PlanPreview';
import PlanTag from './PlanTag';
import './PlanLock.scss';

interface Props {
  feature: Feature;
  title: string;
  children: React.ReactNode;
  /** Up to three short things it does. */
  points?: string[];
  /** A sample screen shown blurred behind the card. Leave out inside a page. */
  preview?: PreviewKind;
}

// Shown in place of a tool the business's plan doesn't include. A preview of
// the real screen sits behind a plain card that says what it does and how to
// get it, so it reads as an invitation, not a dead end. Nothing is lost by
// being on a lower plan.
export default function PlanLock({ feature, title, children, points, preview }: Props) {
  const { profile, tenant } = useAuth();
  const lock = lockFor(tenant, feature) ?? { plan: planFor(feature), trial: false };
  const isOwner = profile?.role === 'admin';

  const card = (
    <div className="plan-lock-card">
      <div className="plan-lock-top">
        <span className="plan-lock-icon" aria-hidden="true"><Lock size={16} /></span>
        <PlanTag lock={lock} />
      </div>
      <h2>{title}</h2>
      <div className="plan-lock-text">{children}</div>
      {points && points.length > 0 && (
        <ul className="plan-lock-points">
          {points.slice(0, 3).map(p => <li key={p}><Check size={14} aria-hidden="true" /> {p}</li>)}
        </ul>
      )}
      {lock.trial && <p className="plan-lock-trial">Not part of the free trial. It opens as soon as you subscribe to Business.</p>}
      {isOwner ? (
        <div className="plan-lock-actions">
          <Link to={upgradeLink(feature)} className="btn-primary">Get {lock.plan}</Link>
          <Link to="/settings?tab=billing" className="plan-lock-compare">Compare plans</Link>
        </div>
      ) : (
        <p className="plan-lock-ask">Ask the business owner to move to {lock.plan} under Settings, Billing.</p>
      )}
    </div>
  );

  if (!preview) {
    return <section className="plan-lock is-inline" aria-label={`${title}, on the ${lock.plan} plan`}>{card}</section>;
  }
  return (
    <section className="plan-lock has-preview" aria-label={`${title}, on the ${lock.plan} plan`}>
      <div className="plan-lock-preview" aria-hidden="true">
        <PlanPreview kind={preview} />
      </div>
      {card}
    </section>
  );
}

/** One line for a small spot (a modal, a form) where a whole panel is too much. */
export function PlanNote({ children }: { children: React.ReactNode }) {
  return <p className="plan-note"><Lock size={13} aria-hidden="true" /> <span>{children}</span></p>;
}
