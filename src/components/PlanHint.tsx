import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { X, CalendarCheck, Lock } from 'lucide-react';
import { useAuth } from '../lib/AuthContext';
import { Feature, lockFor, upgradeLink } from '../lib/features';
import PlanTag from './PlanTag';
import './PlanHint.scss';

const seenKey = (tenantId: string, feature: Feature) => `pfb-hint-off:${tenantId}:${feature}`;

// One quiet mention of a tool that lives inside a page (the Monday brief on
// the Dashboard, days left on Products). Owner only; never shown again once
// dismissed. Staff, who can't upgrade, never see it.
export function BriefTeaser() {
  const { tenant, profile } = useAuth();
  const lock = lockFor(tenant, 'weekly_brief');
  const [hidden, setHidden] = useState(() => !!tenant && localStorage.getItem(seenKey(tenant.id, 'weekly_brief')) === '1');
  if (!tenant || !lock || hidden || profile?.role !== 'admin') return null;
  const dismiss = () => { localStorage.setItem(seenKey(tenant.id, 'weekly_brief'), '1'); setHidden(true); };
  return (
    <aside className="plan-hint-card" aria-label="Monday brief, on the Growth plan">
      <span className="plan-hint-ico" aria-hidden="true"><CalendarCheck size={18} /></span>
      <div className="plan-hint-body">
        <div className="plan-hint-head"><strong>Monday brief</strong><PlanTag lock={lock} /></div>
        <p>Every week, the three things worth doing first, with the number behind each.</p>
        <p className="plan-hint-sample" aria-hidden="true">e.g. Chase ₦184,000 from 3 customers who are over 30 days late</p>
      </div>
      <div className="plan-hint-actions">
        <Link to={upgradeLink('weekly_brief')} className="btn-secondary btn-sm">See {lock.plan}</Link>
        <button type="button" className="plan-hint-x" onClick={dismiss} aria-label="Hide this for good"><X size={16} /></button>
      </div>
    </aside>
  );
}

/** A small chip for a page header: "Days left · Growth". */
export function PlanChip({ feature, label, tip }: { feature: Feature; label: string; tip: string }) {
  const { tenant, profile } = useAuth();
  const lock = lockFor(tenant, feature);
  if (!lock || profile?.role !== 'admin') return null;
  return (
    <Link to={upgradeLink(feature)} className="plan-chip" title={tip}>
      <Lock size={12} aria-hidden="true" />
      <span>{label}</span>
      <span className="plan-chip-plan">{lock.trial ? 'Not in trial' : lock.plan}</span>
      <span className="plan-chip-tip" role="tooltip">{tip}</span>
    </Link>
  );
}
