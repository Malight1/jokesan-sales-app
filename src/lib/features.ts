// Which plan unlocks which feature. Mirrors plan_level()/feature_level() in
// migration 0052 — the database is the authority and refuses the write
// anyway; this lets the UI show "upgrade" instead of a broken button.
import type { Tenant } from './AuthContext';

export type Feature =
  | 'batch_tracking'
  | 'price_tiers'
  | 'quotes'
  | 'units'
  | 'deliveries'
  | 'purchase_orders'
  | 'smart_reorder'
  | 'auto_payments'
  | 'einvoicing'
  | 'assistant'
  | 'debt_reminders'
  | 'custom_fields'
  | 'debt_tools'    // 0064: aging, statements, write-offs, opening debts, repeats, due dates
  | 'accounting'    // 0064: Bank & Cash, cash flow, balance sheet, statement checking, closed books
  | 'cash_forecast' // 0069: Cash ahead, 13 weeks with what-ifs
  | 'bank_check'    // 0071: problems found on bank statements, explained
  | 'passport'      // 0072: Financial Passport for lenders
  | 'days_left'     // 0073: days of stock left on Products
  | 'weekly_brief' // 0073: Monday brief
  | 'stock_count'  // 0077
  | 'deposits'     // 0078: pay small small, collect when finished
  | 'daily_email'; // 0079: the evening summary by email

const PLAN_LEVEL: Record<string, number> = {
  free: 1,
  starter: 1, // legacy, moved to Growth by 0052
  growth: 2,
  business: 3,
  enterprise: 4,
  trial: 3, // a trial gets everything so people can try it
};

const FEATURE_LEVEL: Record<Feature, number> = {
  batch_tracking: 2,
  price_tiers: 2,
  quotes: 2,
  units: 2,
  deliveries: 2,
  purchase_orders: 2,
  smart_reorder: 2,
  assistant: 2,
  debt_reminders: 2,
  auto_payments: 3,
  einvoicing: 3,
  custom_fields: 3,
  debt_tools: 2,
  accounting: 3,
  cash_forecast: 3,
  bank_check: 3,
  passport: 3,
  days_left: 2,
  weekly_brief: 2,
  stock_count: 2,
  deposits: 2,
  daily_email: 2,
};

// A free trial counts as Business but does not open these (0073): a Passport
// from two weeks of data would mislead a lender, and each bank check costs
// an AI call. Mirrors trial_locked() in the database.
const TRIAL_LOCKED: Feature[] = ['bank_check', 'passport'];
export const isTrialLocked = (feature: Feature) => TRIAL_LOCKED.includes(feature);

type PlanTenant = Pick<Tenant, 'plan' | 'trial_ends_at' | 'plan_expires_at'>;

/**
 * The plan a business is really on right now. Mirrors effective_plan() in
 * 0052: once a trial ends or a paid period runs out, it's on Free until
 * it pays again.
 */
export function effectivePlan(tenant: PlanTenant | null | undefined): string {
  if (!tenant) return 'free';
  const now = Date.now();
  const past = (iso: string | null) => !!iso && new Date(iso).getTime() <= now;
  if (tenant.plan === 'trial' && past(tenant.trial_ends_at)) return 'free';
  if (tenant.plan !== 'trial' && tenant.plan !== 'free' && past(tenant.plan_expires_at)) return 'free';
  return tenant.plan;
}

/** Pass the tenant (preferred, so a lapsed plan counts as Free) or a plan id. */
export function hasFeature(planOrTenant: PlanTenant | string | null | undefined, feature: Feature): boolean {
  const plan = typeof planOrTenant === 'object' && planOrTenant !== null ? effectivePlan(planOrTenant) : planOrTenant;
  if (plan === 'trial' && isTrialLocked(feature)) return false;
  return (PLAN_LEVEL[plan ?? ''] ?? 1) >= FEATURE_LEVEL[feature];
}

/** The cheapest plan that includes a feature, by the name customers see. */
export function planFor(feature: Feature): 'Growth' | 'Business' {
  return FEATURE_LEVEL[feature] >= 3 ? 'Business' : 'Growth';
}

/** Plans whose support tickets are answered first (platform_tickets() sorts them up). */
export function isPriority(plan: string | null | undefined): boolean {
  return plan === 'business' || plan === 'enterprise';
}


/** What a locked feature needs, or null when it's open. */
export interface FeatureLock { plan: 'Growth' | 'Business'; trial: boolean }
export function lockFor(tenant: PlanTenant | null | undefined, feature: Feature): FeatureLock | null {
  if (hasFeature(tenant, feature)) return null;
  return { plan: planFor(feature), trial: effectivePlan(tenant) === 'trial' && isTrialLocked(feature) };
}

/** Sidebar and Ctrl K pages that belong to a plan. */
export const ROUTE_FEATURE: Record<string, Feature> = {
  '/assistant': 'assistant',
  '/quotes': 'quotes',
  '/stock-count': 'stock_count',
  '/deposits': 'deposits',
  '/deliveries': 'deliveries',
  '/money': 'accounting',
  '/passport': 'passport',
  '/reports/cash-ahead': 'cash_forecast',
};

/** Names owners see, for upgrade messages. */
export const FEATURE_NAME: Partial<Record<Feature, string>> = {
  assistant: 'Ask ProfixBook',
  quotes: 'Quotes',
  deliveries: 'Delivery notes',
  batch_tracking: 'Batches and expiry',
  purchase_orders: 'Purchase orders',
  smart_reorder: 'Reorder suggestions',
  debt_reminders: 'Debt reminders',
  days_left: 'Days of stock left',
  weekly_brief: 'Monday brief',
  stock_count: 'Stock count',
  deposits: 'Customer deposits',
  daily_email: 'Evening summary by email',
  accounting: 'Bank & Cash',
  cash_forecast: 'Cash ahead',
  bank_check: 'Bank check',
  passport: 'Financial Passport',
  auto_payments: 'Self-confirming Paystack payments',
};

/** Headline tools a plan opens that the one below it doesn't, for the upgrade toast. */
export function newOnPlan(fromPlan: string, toPlan: string): string[] {
  const from = PLAN_LEVEL[fromPlan] ?? 1, to = PLAN_LEVEL[toPlan] ?? 1;
  return (Object.keys(FEATURE_NAME) as Feature[])
    .filter(f => FEATURE_LEVEL[f] > from && FEATURE_LEVEL[f] <= to && !(toPlan === 'trial' && isTrialLocked(f)))
    .map(f => FEATURE_NAME[f]!);
}

/** Where an owner goes to unlock a feature: Billing with the right plan picked. */
export function upgradeLink(feature: Feature): string {
  return `/settings?tab=billing&plan=${planFor(feature).toLowerCase()}&for=${feature}`;
}

export const planLevel = (plan: string | null | undefined) => PLAN_LEVEL[plan ?? ''] ?? 1;
