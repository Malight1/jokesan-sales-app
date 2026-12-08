-- 0072: Financial Passport for lenders
--
-- A Passport is a signed, dated snapshot of how the business is doing,
-- built only from records in ProfixBook (sales, bank statements matched
-- line by line, money in and out). The owner sends a lender a link; the
-- lender's page checks the signature, so any change to the figures after
-- issue shows as "changed".
--
--   passport_snapshot()   the figures and the evidence score, worked out now
--   passport_store(...)   called by the passport-issue edge function, which
--                         signs the snapshot text with a key only it holds
--   passport_list()       the owner's issued links, with views
--   passport_revoke(id)   stops a link working
--   passport_lookup(tok)  what the public verify page reads (anyone with
--                         the link; the token is 64 random hex characters)
--
-- Evidence score, out of 100:
--   History           20  months of trading recorded (12 months = full)
--   Complete records  15  share of money received with a payment method
--   Bank-backed       25  share of bank statement lines matched to records
--   Steady sales      15  how even monthly sales are (last 6 months)
--   Margin            10  gross margin (30% or more = full)
--   Collecting debts  10  days to get paid (15 days or less = full, 90+ = none)
--   Clean bank         5  big unexplained bank lines take points off
--
-- Safe loan size: the smaller of 3 months of average free cash, and the
-- loan whose repayment at 4% a month over 6 months stays within 30% of
-- monthly free cash. Free cash = money in less money out over the last
-- 6 months, leaving out transfers between accounts, loans received and
-- money the owner put in.

create table if not exists passports (
  id             uuid primary key default gen_random_uuid(),
  tenant_id      uuid not null default public.current_tenant_id() references tenants(id) on delete cascade,
  token          text not null unique,
  snapshot       jsonb not null,
  snapshot_text  text not null,          -- the exact text that was signed
  hash           text not null,          -- sha-256 of snapshot_text, hex
  signature      text not null,          -- ed25519, base64
  lender_name    text,
  issued_by      uuid references auth.users(id) default auth.uid(),
  issued_at      timestamptz not null default now(),
  expires_at     timestamptz not null,
  revoked_at     timestamptz,
  views          int not null default 0,
  last_viewed_at timestamptz
);
create index if not exists idx_passports_tenant on passports (tenant_id, issued_at desc);
alter table passports enable row level security;
drop policy if exists passports_read on passports;
create policy passports_read on passports for select
  using (tenant_id = public.current_tenant_id() and public.has_role('admin'));

create or replace function public.passport_access()
returns uuid language plpgsql stable security definer set search_path = public as $$
declare v_tenant uuid := public.current_tenant_id();
begin
  if v_tenant is null then raise exception 'No tenant context'; end if;
  perform public.require_feature('passport', 'The Financial Passport');
  if not public.has_role('admin') then
    raise exception 'Only the owner can create a Financial Passport.' using errcode = 'insufficient_privilege';
  end if;
  return v_tenant;
end $$;
revoke execute on function public.passport_access() from public, anon, authenticated;

create or replace function public.passport_snapshot()
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_tenant   uuid := public.passport_access();
  v_today    date := public.shop_today();
  v_t        tenants;
  v_first    date;
  v_months   numeric;
  v_s6 numeric; v_s12 numeric; v_p6 numeric; v_paid6 numeric; v_typed6 numeric;
  v_cv       numeric;
  v_debtors  numeric;
  v_dso      numeric;
  v_lines    int; v_matched int; v_big_open int;
  v_st_n     int; v_st_from date; v_st_to date;
  v_free     numeric;
  v_avg_bal  numeric; v_low_bal numeric;
  v_series   jsonb;
  p_hist numeric; p_rec numeric; p_bank numeric; p_steady numeric; p_margin numeric; p_debt numeric; p_clean numeric;
  v_score    int;
  v_safe     numeric;
  v_rate     numeric := 4;
  v_term     int := 6;
begin
  select * into v_t from tenants where id = v_tenant;

  select min(transaction_date) into v_first from sales_orders where tenant_id = v_tenant and not voided;
  v_months := case when v_first is null then 0 else least(24, (v_today - v_first) / 30.44) end;

  select coalesce(sum(total_amount - returned_total) filter (where transaction_date > v_today - 182), 0),
         coalesce(sum(total_amount - returned_total) filter (where transaction_date > v_today - 365), 0),
         coalesce(sum(gross_profit - returned_profit) filter (where transaction_date > v_today - 182), 0)
    into v_s6, v_s12, v_p6
    from sales_orders where tenant_id = v_tenant and not voided;

  select coalesce(sum(sp.amount_paid), 0), coalesce(sum(sp.amount_paid) filter (where sp.payment_type_id is not null), 0)
    into v_paid6, v_typed6
    from sale_payments sp join sales_orders so on so.id = sp.sales_order_id
   where so.tenant_id = v_tenant and not so.voided and sp.amount_paid > 0
     and sp.payment_date > v_today - 182 and coalesce(sp.reference, '') <> 'STORE_CREDIT';

  -- Monthly sales for the last 12 months (oldest first), and how even the
  -- last 6 are (coefficient of variation).
  with m as (
    select gs::date as month from generate_series(date_trunc('month', v_today) - interval '11 months', date_trunc('month', v_today), interval '1 month') gs
  ), s as (
    select date_trunc('month', transaction_date)::date as month, sum(total_amount - returned_total) as sales
      from sales_orders where tenant_id = v_tenant and not voided and transaction_date >= date_trunc('month', v_today) - interval '11 months'
     group by 1
  )
  select jsonb_agg(jsonb_build_object('month', to_char(m.month, 'YYYY-MM'), 'sales', coalesce(s.sales, 0)) order by m.month)
    into v_series
    from m left join s on s.month = m.month;
  select case when avg(x.sales) > 0 then stddev_pop(x.sales) / avg(x.sales) end into v_cv
    from (select (e->>'sales')::numeric as sales, row_number() over () as rn from jsonb_array_elements(v_series) e) x
   where x.rn between 6 and 11;  -- the 6 full months before this one

  select coalesce(sum(balance), 0) into v_debtors
    from sales_orders where tenant_id = v_tenant and not voided and balance > 0.005;
  v_dso := case when v_s6 > 0 then v_debtors / (v_s6 / 182.0) end;

  select count(*), count(*) filter (where l.status = 'matched'),
         count(*) filter (where l.status = 'open' and abs(l.amount) >= 50000),
         count(distinct l.statement_id), min(s.period_from), max(s.period_to)
    into v_lines, v_matched, v_big_open, v_st_n, v_st_from, v_st_to
    from bank_statement_lines l join bank_statements s on s.id = l.statement_id
   where l.tenant_id = v_tenant and l.line_date > v_today - 182;

  select coalesce(sum(g.amount), 0) / 6.0 into v_free
    from money_ledger g join money_accounts a on a.id = g.account_id
   where g.tenant_id = v_tenant and g.entry_date > v_today - 182 and g.entry_date <= v_today
     and (a.opening_date is null or g.entry_date >= a.opening_date)
     and g.category not in ('opening', 'transfer', 'owner_in', 'loan_in');

  -- Daily balance over the last 90 days.
  with d as (select gs::date d from generate_series(v_today - 89, v_today, interval '1 day') gs),
  bal as (
    select d.d, (select coalesce(sum(g.amount), 0) from money_ledger g join money_accounts a on a.id = g.account_id
                  where g.tenant_id = v_tenant and g.entry_date <= d.d
                    and (a.opening_date is null or g.entry_date >= a.opening_date)) as b
      from d
  )
  select avg(b), min(b) into v_avg_bal, v_low_bal from bal;

  p_hist   := round(least(v_months / 12.0, 1) * 20, 1);
  p_rec    := round(case when v_paid6 > 0 then v_typed6 / v_paid6 else 0 end * 15, 1);
  p_bank   := round(case when v_lines > 0 then v_matched::numeric / v_lines else 0 end * 25, 1);
  p_steady := round(case when v_cv is null then 0 else greatest(0, 1 - least(v_cv, 1)) end * 15, 1);
  p_margin := round(case when v_s6 > 0 then greatest(0, least((v_p6 / v_s6) / 0.30, 1)) else 0 end * 10, 1);
  p_debt   := round(case when v_dso is null then 0 when v_dso <= 15 then 10 when v_dso >= 90 then 0 else (90 - v_dso) / 75.0 * 10 end, 1);
  p_clean  := case when v_lines = 0 then 0 else greatest(0, 5 - v_big_open) end;
  v_score  := round(p_hist + p_rec + p_bank + p_steady + p_margin + p_debt + p_clean);

  v_safe := case when v_free <= 0 then 0
                 else least(3 * v_free, (0.30 * v_free) / (1.0 / v_term + v_rate / 100.0)) end;
  v_safe := floor(v_safe / 10000) * 10000;

  return jsonb_build_object(
    'version', 1,
    'tenant_id', v_tenant,
    'business', jsonb_build_object('name', v_t.name, 'rc_number', v_t.rc_number, 'address', v_t.address,
                                   'type', v_t.business_type, 'on_profixbook_since', v_t.created_at::date),
    'as_of', v_today,
    'score', v_score,
    'band', case when v_score >= 80 then 'Strong' when v_score >= 60 then 'Good' when v_score >= 40 then 'Fair' else 'Building' end,
    'parts', jsonb_build_array(
      jsonb_build_object('key', 'history', 'label', 'Trading history', 'points', p_hist, 'max', 20,
        'detail', format('%s months of sales recorded', floor(v_months))),
      jsonb_build_object('key', 'records', 'label', 'Complete records', 'points', p_rec, 'max', 15,
        'detail', format('%s%% of money received has how it was paid', case when v_paid6 > 0 then round(v_typed6 / v_paid6 * 100) else 0 end)),
      jsonb_build_object('key', 'bank', 'label', 'Backed by the bank', 'points', p_bank, 'max', 25,
        'detail', case when v_lines = 0 then 'No bank statements checked yet'
                       else format('%s of %s bank lines match the records', v_matched, v_lines) end),
      jsonb_build_object('key', 'steady', 'label', 'Steady sales', 'points', p_steady, 'max', 15,
        'detail', case when v_cv is null then 'Not enough months yet'
                       else format('Monthly sales vary by about %s%%', round(v_cv * 100)) end),
      jsonb_build_object('key', 'margin', 'label', 'Margin', 'points', p_margin, 'max', 10,
        'detail', format('Keeps %s%% of each sale as gross profit', case when v_s6 > 0 then round(v_p6 / v_s6 * 100) else 0 end)),
      jsonb_build_object('key', 'debts', 'label', 'Collecting debts', 'points', p_debt, 'max', 10,
        'detail', case when v_dso is null then 'No sales in 6 months' else format('Customers pay in about %s days', round(v_dso)) end),
      jsonb_build_object('key', 'clean', 'label', 'Clean bank record', 'points', p_clean, 'max', 5,
        'detail', case when v_lines = 0 then 'No bank statements checked yet'
                       when v_big_open = 0 then 'No large bank lines left unexplained'
                       else format('%s large bank line%s not explained', v_big_open, case when v_big_open = 1 then '' else 's' end) end)),
    'figures', jsonb_build_object(
      'sales_6m', round(v_s6, 2), 'sales_12m', round(v_s12, 2),
      'gross_margin_pct', case when v_s6 > 0 then round(v_p6 / v_s6 * 100, 1) end,
      'avg_balance_90d', round(coalesce(v_avg_bal, 0), 2), 'lowest_balance_90d', round(coalesce(v_low_bal, 0), 2),
      'free_cash_month', round(v_free, 2),
      'owed_by_customers', round(v_debtors, 2),
      'months_of_data', floor(v_months)),
    'monthly_sales', v_series,
    'bank', jsonb_build_object('statements', v_st_n, 'lines', v_lines, 'matched', v_matched,
                               'from', v_st_from, 'to', v_st_to),
    'safe_loan', jsonb_build_object('amount', v_safe, 'months', v_term, 'rate_pct', v_rate,
                                    'monthly_payment', case when v_safe > 0 then round(v_safe / v_term + v_safe * v_rate / 100, 2) else 0 end)
  );
end $$;
grant execute on function public.passport_snapshot() to authenticated;

-- Data protection: a Passport shares the business's figures with a third
-- party, so it is only made on the owner's explicit consent (p_consent),
-- and that consent is written to the audit log with the lender's name.
-- Links are deleted 90 days after they expire or are stopped
-- (passport_purge_old), so lenders' copies don't stay readable forever.
drop function if exists public.passport_store(text, text, text, text, int);
create or replace function public.passport_purge_old(p_tenant uuid)
returns void language sql security definer set search_path = public as $$
  delete from passports
   where tenant_id = p_tenant
     and least(coalesce(revoked_at, expires_at), expires_at) < now() - interval '90 days';
$$;
revoke all on function public.passport_purge_old(uuid) from public, anon, authenticated;

create or replace function public.passport_store(p_text text, p_hash text, p_signature text, p_lender text default null, p_days int default 30, p_consent boolean default false)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_tenant uuid := public.passport_access();
  v_snap   jsonb;
  v_token  text := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
  v_exp    timestamptz := now() + make_interval(days => least(greatest(coalesce(p_days, 30), 1), 90));
  v_id     uuid;
begin
  if p_consent is not true then
    raise exception 'Please confirm you agree to share these figures with the lender.';
  end if;
  perform public.passport_purge_old(v_tenant);
  begin
    v_snap := p_text::jsonb;
  exception when others then
    raise exception 'That snapshot isn''t valid.';
  end;
  if (v_snap->>'tenant_id')::uuid is distinct from v_tenant then
    raise exception 'That snapshot belongs to another business.';
  end if;
  if coalesce(p_hash, '') !~ '^[0-9a-f]{64}$' or coalesce(p_signature, '') = '' then
    raise exception 'The snapshot must be signed.';
  end if;
  insert into passports (tenant_id, token, snapshot, snapshot_text, hash, signature, lender_name, expires_at)
  values (v_tenant, v_token, v_snap, p_text, p_hash, p_signature, nullif(left(trim(coalesce(p_lender, '')), 80), ''), v_exp)
  returning id into v_id;
  perform public.log_audit('passport_issued', 'passports', v_id::text,
    jsonb_build_object('lender', nullif(left(trim(coalesce(p_lender, '')), 80), ''), 'score', v_snap->'score',
                       'consent', true, 'expires_at', v_exp));
  return jsonb_build_object('id', v_id, 'token', v_token, 'expires_at', v_exp);
end $$;
grant execute on function public.passport_store(text, text, text, text, int, boolean) to authenticated;

create or replace function public.passport_list()
returns jsonb language plpgsql volatile security definer set search_path = public as $$
declare v_tenant uuid := public.passport_access();
begin
  perform public.passport_purge_old(v_tenant);
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', id, 'token', token, 'lender_name', lender_name, 'score', snapshot->'score', 'band', snapshot->'band',
      'safe_loan', snapshot->'safe_loan'->'amount', 'issued_at', issued_at, 'expires_at', expires_at,
      'revoked_at', revoked_at, 'views', views, 'last_viewed_at', last_viewed_at) order by issued_at desc)
      from passports where tenant_id = v_tenant), '[]'::jsonb);
end $$;
grant execute on function public.passport_list() to authenticated;

create or replace function public.passport_revoke(p_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare v_tenant uuid := public.passport_access();
begin
  update passports set revoked_at = coalesce(revoked_at, now()) where id = p_id and tenant_id = v_tenant;
  if not found then raise exception 'Passport not found.'; end if;
  perform public.log_audit('passport_revoked', 'passports', p_id::text, '{}'::jsonb);
end $$;
grant execute on function public.passport_revoke(uuid) to authenticated;

-- Only the passport-verify edge function reads this, with the service key.
-- Not callable from a browser: the raw row carries the business's internal
-- id, which the edge function strips before it answers the lender.
-- Only the exact token finds a row; every read of a live link is counted.
create or replace function public.passport_lookup(p_token text)
returns jsonb language plpgsql volatile security definer set search_path = public as $$
declare r passports;
begin
  if coalesce(p_token, '') !~ '^[0-9a-f]{64}$' then return null; end if;
  select * into r from passports where token = p_token;
  if not found then return null; end if;
  if r.revoked_at is null and r.expires_at > now() then
    update passports set views = views + 1, last_viewed_at = now() where id = r.id;
  end if;
  return jsonb_build_object(
    'snapshot_text', r.snapshot_text, 'hash', r.hash, 'signature', r.signature,
    'lender_name', r.lender_name, 'issued_at', r.issued_at, 'expires_at', r.expires_at, 'revoked_at', r.revoked_at);
end $$;
revoke all on function public.passport_lookup(text) from public, anon, authenticated;
grant execute on function public.passport_lookup(text) to service_role;
