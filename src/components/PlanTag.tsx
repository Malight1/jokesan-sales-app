import React from 'react';
import { Lock } from 'lucide-react';
import { FeatureLock } from '../lib/features';
import './PlanTag.scss';

// Small "Growth" / "Business" / "Not in trial" marker shown before a click,
// so a locked tool is never a surprise.
export default function PlanTag({ lock, tone = 'light', className = '' }: { lock: FeatureLock; tone?: 'light' | 'dark'; className?: string }) {
  const text = lock.trial ? 'Not in trial' : lock.plan;
  return (
    <span className={`plan-tag is-${tone}${lock.trial ? ' is-trial' : ''} ${className}`}
          title={lock.trial ? `On the Business plan. Not part of the free trial.` : `On the ${lock.plan} plan`}>
      <Lock size={10} aria-hidden="true" strokeWidth={2.5} />{text}
      <span className="sr-only">{lock.trial ? ', Business plan only, not in the free trial' : `, on the ${lock.plan} plan`}</span>
    </span>
  );
}
