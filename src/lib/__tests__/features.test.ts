import { lockFor, newOnPlan, upgradeLink, hasFeature, planFor, isPriority, effectivePlan } from '../features';

// Must agree with plan_level()/feature_level() in migration 0052 — the
// database refuses the write either way; this decides what the UI offers.
describe('plan features', () => {
  it('keeps batch and expiry tracking and debt reminders off Free', () => {
    expect(hasFeature('free', 'batch_tracking')).toBe(false);
    expect(hasFeature('free', 'debt_reminders')).toBe(false);
    expect(hasFeature('growth', 'debt_reminders')).toBe(true);
  });

  it('treats an ended trial or a lapsed plan as Free', () => {
    const past = new Date(Date.now() - 86400000).toISOString();
    const future = new Date(Date.now() + 86400000).toISOString();
    expect(effectivePlan({ plan: 'trial', trial_ends_at: past, plan_expires_at: null })).toBe('free');
    expect(effectivePlan({ plan: 'trial', trial_ends_at: future, plan_expires_at: null })).toBe('trial');
    expect(effectivePlan({ plan: 'growth', trial_ends_at: null, plan_expires_at: past })).toBe('free');
    expect(effectivePlan({ plan: 'growth', trial_ends_at: null, plan_expires_at: future })).toBe('growth');
    expect(hasFeature({ plan: 'growth', trial_ends_at: null, plan_expires_at: past }, 'batch_tracking')).toBe(false);
  });

  it('turns batch tracking on from Growth up', () => {
    expect(hasFeature('growth', 'batch_tracking')).toBe(true);
    expect(hasFeature('business', 'batch_tracking')).toBe(true);
    expect(hasFeature('enterprise', 'batch_tracking')).toBe(true);
  });

  it('gives a trial everything except the bank check and the Passport', () => {
    expect(hasFeature('trial', 'batch_tracking')).toBe(true);
    expect(hasFeature('trial', 'auto_payments')).toBe(true);
    expect(hasFeature('trial', 'cash_forecast')).toBe(true);
    expect(hasFeature('trial', 'bank_check')).toBe(false);
    expect(hasFeature('trial', 'passport')).toBe(false);
  });

  it('splits the new tools across plans (0073)', () => {
    expect(hasFeature('free', 'days_left')).toBe(false);
    expect(hasFeature('free', 'weekly_brief')).toBe(false);
    expect(hasFeature('growth', 'days_left')).toBe(true);
    expect(hasFeature('growth', 'weekly_brief')).toBe(true);
    expect(hasFeature('growth', 'cash_forecast')).toBe(false);
    expect(hasFeature('growth', 'bank_check')).toBe(false);
    expect(hasFeature('growth', 'passport')).toBe(false);
    expect(hasFeature('business', 'bank_check')).toBe(true);
    expect(hasFeature('business', 'passport')).toBe(true);
  });

  it('keeps Business features off Growth', () => {
    expect(hasFeature('growth', 'auto_payments')).toBe(false);
    expect(hasFeature('business', 'auto_payments')).toBe(true);
  });

  it('treats an unknown or missing plan as Free', () => {
    expect(hasFeature(undefined, 'batch_tracking')).toBe(false);
    expect(hasFeature('mystery', 'batch_tracking')).toBe(false);
  });

  it('names the cheapest plan that includes a feature', () => {
    expect(planFor('batch_tracking')).toBe('Growth');
    expect(planFor('einvoicing')).toBe('Business');
  });

  it('puts the assistant on Growth and up, not Free (0050)', () => {
    expect(hasFeature('free', 'assistant')).toBe(false);
    expect(hasFeature('growth', 'assistant')).toBe(true);
    expect(planFor('assistant')).toBe('Growth');
  });

  it('puts debt tools on Growth and accounting on Business, with trials getting both (0064)', () => {
    expect(hasFeature('free', 'debt_tools')).toBe(false);
    expect(hasFeature('growth', 'debt_tools')).toBe(true);
    expect(hasFeature('growth', 'accounting')).toBe(false);
    expect(hasFeature('business', 'accounting')).toBe(true);
    expect(hasFeature('trial', 'accounting')).toBe(true);
    expect(planFor('accounting')).toBe('Business');
  });

  it('gives Business and Enterprise priority support only', () => {
    expect(isPriority('business')).toBe(true);
    expect(isPriority('enterprise')).toBe(true);
    expect(isPriority('growth')).toBe(false);
    expect(isPriority('trial')).toBe(false);
    expect(isPriority(undefined)).toBe(false);
  });

  it('says what a locked tool needs, and marks trial-only locks', () => {
    const t = (plan: string) => ({ plan, trial_ends_at: plan === 'trial' ? '2999-01-01' : null, plan_expires_at: plan === 'free' ? null : '2999-01-01' }) as any;
    expect(lockFor(t('business'), 'passport')).toBeNull();
    expect(lockFor(t('growth'), 'passport')).toEqual({ plan: 'Business', trial: false });
    expect(lockFor(t('trial'), 'passport')).toEqual({ plan: 'Business', trial: true });
    expect(lockFor(t('free'), 'weekly_brief')).toEqual({ plan: 'Growth', trial: false });
  });

  it('lists what an upgrade opens and links to the right plan', () => {
    expect(newOnPlan('free', 'growth')).toContain('Monday brief');
    expect(newOnPlan('growth', 'business')).toEqual(expect.arrayContaining(['Cash ahead', 'Financial Passport']));
    expect(newOnPlan('growth', 'business')).not.toContain('Monday brief');
    expect(upgradeLink('passport')).toBe('/settings?tab=billing&plan=business&for=passport');
  });
});
