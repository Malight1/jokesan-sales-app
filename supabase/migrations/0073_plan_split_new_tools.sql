-- ============================================================
-- 0073: which plan gets the new tools (owner's decision, 8 Dec 2026)
--
--   Free      Ctrl K search, alerts bell
--   Growth    + days of stock left, reorder list, Monday brief
--   Business  + Cash ahead, bank check with AI, Financial Passport
--   Trial     everything except the bank check and the Passport.
--             A Passport from two weeks of data would mislead a lender,
--             and every bank check costs an AI call.
--
-- Keep in step with src/lib/features.ts.
-- Safe to run more than once.
-- ============================================================

create or replace function public.feature_level(p_feature text)
returns int language sql immutable as $$
  select case p_feature
    when 'batch_tracking'  then 2
    when 'price_tiers'     then 2
    when 'quotes'          then 2
    when 'units'           then 2
    when 'deliveries'      then 2
    when 'purchase_orders' then 2
    when 'smart_reorder'   then 2
    when 'assistant'       then 2
    when 'debt_reminders'  then 2
    when 'debt_tools'      then 2
    when 'days_left'       then 2   -- 0073
    when 'weekly_brief'    then 2   -- 0073
    when 'auto_payments'   then 3
    when 'einvoicing'      then 3
    when 'custom_fields'   then 3
    when 'accounting'      then 3
    when 'cash_forecast'   then 3
    when 'bank_check'      then 3
    when 'passport'        then 3
    else 1 end
$$;

-- Features a free trial does not open, even though a trial counts as Business.
create or replace function public.trial_locked(p_feature text)
returns boolean language sql immutable as $$
  select p_feature in ('bank_check', 'passport')
$$;

create or replace function public.tenant_has_feature(p_feature text)
returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((
    select public.plan_level(p.plan) >= public.feature_level(p_feature)
       and not (p.plan = 'trial' and public.trial_locked(p_feature))
      from (select public.effective_plan(public.current_tenant_id()) as plan) p
  ), false)
$$;

create or replace function public.require_feature(p_feature text, p_label text)
returns void
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.tenant_has_feature(p_feature) then
    if public.effective_plan(public.current_tenant_id()) = 'trial' and public.trial_locked(p_feature) then
      raise exception '% is on the Business plan. It opens when you subscribe, not during the free trial.', p_label
        using errcode = 'insufficient_privilege';
    end if;
    raise exception '% is on the % plan and above. Upgrade under Settings → Billing.',
      p_label,
      case public.feature_level(p_feature) when 3 then 'Business' else 'Growth' end
      using errcode = 'insufficient_privilege';
  end if;
end $$;

-- ------------------------------------------------------------
-- Put a plan check in front of functions from 0068, 0070 and 0071.
-- The original moves to *_core (not callable from the app) and a thin
-- wrapper with the same name and arguments checks the plan first.
-- ------------------------------------------------------------
do $$
begin
  if to_regprocedure('public.product_sales_rate_core(uuid)') is null then
    alter function public.product_sales_rate(uuid) rename to product_sales_rate_core;
  end if;
  if to_regprocedure('public.weekly_brief_core()') is null then
    alter function public.weekly_brief() rename to weekly_brief_core;
  end if;
  if to_regprocedure('public.bank_check_flags_core(uuid)') is null then
    alter function public.bank_check_flags(uuid) rename to bank_check_flags_core;
  end if;
  if to_regprocedure('public.bank_flag_set_core(uuid,text,text)') is null then
    alter function public.bank_flag_set(uuid, text, text) rename to bank_flag_set_core;
  end if;
end $$;

revoke execute on function public.product_sales_rate_core(uuid)          from public, anon, authenticated;
revoke execute on function public.weekly_brief_core()                     from public, anon, authenticated;
revoke execute on function public.bank_check_flags_core(uuid)             from public, anon, authenticated;
revoke execute on function public.bank_flag_set_core(uuid, text, text)    from public, anon, authenticated;

create or replace function public.product_sales_rate(p_branch uuid default null)
returns table (finished_good_id uuid, daily_avg numeric, sold_28 numeric)
language plpgsql stable security definer set search_path = public as $$
begin
  perform public.require_feature('days_left', 'Days of stock left');
  return query select * from public.product_sales_rate_core(p_branch);
end $$;

create or replace function public.weekly_brief()
returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform public.require_feature('weekly_brief', 'The Monday brief');
  return public.weekly_brief_core();
end $$;

create or replace function public.bank_check_flags(p_statement uuid)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform public.require_feature('bank_check', 'The bank check');
  return public.bank_check_flags_core(p_statement);
end $$;

create or replace function public.bank_flag_set(p_statement uuid, p_key text, p_status text)
returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public.require_feature('bank_check', 'The bank check');
  perform public.bank_flag_set_core(p_statement, p_key, p_status);
end $$;

revoke execute on function public.product_sales_rate(uuid)          from public, anon;
revoke execute on function public.weekly_brief()                     from public, anon;
revoke execute on function public.bank_check_flags(uuid)             from public, anon;
revoke execute on function public.bank_flag_set(uuid, text, text)    from public, anon;
grant execute on function public.product_sales_rate(uuid)          to authenticated;
grant execute on function public.weekly_brief()                     to authenticated;
grant execute on function public.bank_check_flags(uuid)             to authenticated;
grant execute on function public.bank_flag_set(uuid, text, text)    to authenticated;
revoke execute on function public.trial_locked(text) from public, anon;
grant execute on function public.trial_locked(text) to authenticated;
