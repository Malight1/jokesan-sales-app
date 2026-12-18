-- ============================================================
-- 0079: the daily report, for the shop and for each person, and the
-- evening email
--
-- daily_report(day, branch): what was sold, the money that came in and how,
-- money out, tills, cancelled sales, what is running low, and the same day
-- split by staff member. Owner and accounts only.
--
-- Evening email: off until the owner turns it on. The daily-summary Edge
-- Function asks claim_daily_summaries() who is due; each business is handed
-- out once a day. The schedule itself is set up outside this file.
--
-- Run AFTER 0001-0078. Safe to run more than once.
-- ============================================================

alter table tenants add column if not exists daily_email boolean not null default false;
alter table tenants add column if not exists daily_email_hour int not null default 21;
do $$ begin
  alter table tenants add constraint chk_daily_email_hour check (daily_email_hour between 0 and 23);
exception when duplicate_object then null; end $$;

create index if not exists idx_sale_payments_day on sale_payments (tenant_id, payment_date);
create index if not exists idx_sales_orders_day  on sales_orders (tenant_id, transaction_date);

create or replace function public.daily_report_core(p_tenant uuid, p_day date, p_branch uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_out jsonb;
begin
  with s as (
    select so.*, (select coalesce(sum(quantity), 0) from sale_items si where si.sales_order_id = so.id) as qty
      from sales_orders so
     where so.tenant_id = p_tenant and so.transaction_date = p_day and not so.voided
       and so.opening_amount = 0
       and (p_branch is null or so.branch_id = p_branch)
  ),
  r as (
    select sr.* from sale_returns sr
     where sr.tenant_id = p_tenant and sr.return_date = p_day and not sr.voided
       and (p_branch is null or sr.branch_id = p_branch)
  ),
  -- Every naira that came in or went back to a customer, and who took it:
  -- the person whose till it went through, else whoever made the sale.
  pay as (
    select sp.amount_paid as amount, coalesce(pt.name, 'Other') as method, coalesce(pt.method_group, 'other') as grp,
           coalesce(sh.opened_by, so.created_by) as who,
           case when sp.sale_return_id is not null or sp.amount_paid < 0 then 'refund'
                when so.transaction_date < p_day then 'old_debt' else 'sale' end as what,
           so.id as sale_id
      from sale_payments sp join sales_orders so on so.id = sp.sales_order_id
      left join payment_types pt on pt.id = sp.payment_type_id
      left join shifts sh on sh.id = sp.shift_id
     where sp.tenant_id = p_tenant and sp.payment_date = p_day and not so.voided
       and coalesce(sp.reference, '') <> 'STORE_CREDIT'
       and (p_branch is null or so.branch_id = p_branch)
    union all
    select dp.amount, coalesce(pt.name, 'Other'), coalesce(pt.method_group, 'other'), dp.created_by,
           case when dp.amount < 0 then 'refund' else 'deposit' end, null
      from deposit_payments dp join deposits d on d.id = dp.deposit_id
      left join payment_types pt on pt.id = dp.payment_type_id
     where dp.tenant_id = p_tenant and dp.payment_date = p_day and (p_branch is null or d.branch_id = p_branch)
  ),
  credit as (  -- sold today and not paid for by the end of the day
    select s.id, s.created_by, greatest(0, s.total_amount - coalesce((
             select sum(sp.amount_paid) from sale_payments sp
              where sp.sales_order_id = s.id and sp.payment_date <= p_day and sp.sale_return_id is null), 0)) as owed
      from s
  ),
  v as (
    select a.user_id, coalesce(so.total_amount, 0) as total, so.doc_no, a.created_at, so.created_by as seller
      from audit_logs a join sales_orders so on so.id::text = a.entity_id
     where a.tenant_id = p_tenant and a.action = 'void' and a.entity = 'sales_orders'
       and (a.created_at at time zone 'Africa/Lagos')::date = p_day and (p_branch is null or so.branch_id = p_branch)
  ),
  t as (
    select sh.id, sh.opened_by, sh.opened_at, sh.closed_at, sh.status, sh.doc_no, sh.counted_cash, sh.variance,
           case when sh.status = 'closed' then sh.expected else public.shift_expected(sh.id) end as expected
      from shifts sh
     where sh.tenant_id = p_tenant and (p_branch is null or sh.branch_id = p_branch)
       and (sh.opened_at at time zone 'Africa/Lagos')::date <= p_day
       and (case when sh.status = 'closed' then (sh.closed_at at time zone 'Africa/Lagos')::date >= p_day
                 else p_day = public.shop_today() or (sh.opened_at at time zone 'Africa/Lagos')::date = p_day end)
  ),
  ex as (
    select e.* from expenses e
     where e.tenant_id = p_tenant and e.expense_date = p_day and not e.voided and (p_branch is null or e.branch_id = p_branch)
  ),
  adj as (
    select created_by, sum(total_cost) as cost, count(*) as n from stock_adjustments
     where tenant_id = p_tenant and qty_delta < 0 and (created_at at time zone 'Africa/Lagos')::date = p_day
       and (p_branch is null or branch_id = p_branch)
     group by created_by
  ),
  low as (
    select g.name, g.unit, g.min_stock_level as min,
           case when p_branch is null then g.qty_balance
                else coalesce((select sum(qty_remaining) from fg_batches fb where fb.finished_good_id = g.id and fb.branch_id = p_branch), 0) end as qty
      from finished_goods g where g.tenant_id = p_tenant
  ),
  who as (
    select created_by as id from s union select who from pay union select user_id from v
    union select opened_by from t union select created_by from r union select created_by from ex union select created_by from adj
  )
  select jsonb_build_object(
    'day', p_day,
    'sales', jsonb_build_object(
      'count', (select count(*) from s), 'total', (select coalesce(sum(total_amount), 0) from s),
      'items', (select coalesce(sum(qty), 0) from s), 'discount', (select coalesce(sum(discount_total), 0) from s),
      'returns', (select coalesce(sum(total), 0) from r), 'returns_count', (select count(*) from r),
      'profit', (select coalesce(sum(gross_profit), 0) from s) - (select coalesce(sum(subtotal - cogs_reversed), 0) from r),
      'credit', (select coalesce(sum(owed), 0) from credit), 'credit_count', (select count(*) from credit where owed > 0.005)),
    'last_week', (select coalesce(sum(total_amount), 0) from sales_orders so
                   where so.tenant_id = p_tenant and so.transaction_date = p_day - 7 and not so.voided
                     and so.opening_amount = 0 and (p_branch is null or so.branch_id = p_branch)),
    'money_in', jsonb_build_object(
      'total', (select coalesce(sum(amount), 0) from pay where what <> 'refund'),
      'old_debt', (select coalesce(sum(amount), 0) from pay where what = 'old_debt'),
      'deposits', (select coalesce(sum(amount), 0) from pay where what = 'deposit'),
      'refunds', (select coalesce(-sum(amount), 0) from pay where what = 'refund'),
      'methods', coalesce((select jsonb_agg(jsonb_build_object('name', method, 'group', grp, 'amount', amt) order by amt desc)
                             from (select method, grp, sum(amount) as amt from pay where what <> 'refund' group by method, grp) m), '[]'::jsonb)),
    'expenses', jsonb_build_object(
      'total', (select coalesce(sum(amount), 0) from ex),
      'list', coalesce((select jsonb_agg(jsonb_build_object('what', coalesce(nullif(trim(ex.description), ''), et.name, 'Expense'), 'amount', ex.amount,
                                 'who', coalesce(nullif(p.full_name, ''), p.email)) order by ex.amount desc)
                          from ex left join expense_types et on et.id = ex.expense_type_id left join profiles p on p.id = ex.created_by), '[]'::jsonb)),
    'tills', coalesce((select jsonb_agg(jsonb_build_object('id', t.id, 'who', coalesce(nullif(p.full_name, ''), p.email), 'who_id', t.opened_by,
                          'doc_no', t.doc_no, 'status', t.status, 'opened_at', t.opened_at, 'closed_at', t.closed_at,
                          'expected', (t.expected->>'cash')::numeric, 'counted', t.counted_cash, 'variance', t.variance) order by t.opened_at)
                        from t left join profiles p on p.id = t.opened_by), '[]'::jsonb),
    'voids', coalesce((select jsonb_agg(jsonb_build_object('doc_no', v.doc_no, 'total', v.total, 'at', v.created_at,
                          'who', coalesce(nullif(p.full_name, ''), p.email), 'seller', coalesce(nullif(q.full_name, ''), q.email)) order by v.created_at)
                        from v left join profiles p on p.id = v.user_id left join profiles q on q.id = v.seller), '[]'::jsonb),
    'top', coalesce((select jsonb_agg(x) from (
                        select g.name, sum(si.quantity) as qty, sum(si.amount) as amount
                          from sale_items si join s on s.id = si.sales_order_id join finished_goods g on g.id = si.finished_good_id
                         group by g.id, g.name order by sum(si.amount) desc, g.name limit 5) x), '[]'::jsonb),
    'low_count', (select count(*) from low where qty <= min),
    'low', coalesce((select jsonb_agg(x) from (select name, unit, qty from low where qty <= min order by (qty <= 0) desc, qty, name limit 5) x), '[]'::jsonb),
    'owed_total', (select coalesce(sum(balance), 0) from sales_orders where tenant_id = p_tenant and not voided and balance > 0.005
                     and (p_branch is null or branch_id = p_branch)),
    'staff', coalesce((select jsonb_agg(x order by x.sales_total desc, x.name) from (
        select w.id, coalesce(nullif(p.full_name, ''), p.email, 'Former staff') as name, p.role::text as role,
               (select count(*) from s where s.created_by = w.id) as sales_count,
               (select coalesce(sum(total_amount), 0) from s where s.created_by = w.id) as sales_total,
               (select coalesce(sum(qty), 0) from s where s.created_by = w.id) as items,
               (select coalesce(sum(discount_total), 0) from s where s.created_by = w.id) as discount,
               (select min(created_at) from s where s.created_by = w.id) as first_sale,
               (select max(created_at) from s where s.created_by = w.id) as last_sale,
               (select coalesce(sum(owed), 0) from credit c where c.created_by = w.id) as credit,
               (select coalesce(sum(amount), 0) from pay where who = w.id and what <> 'refund') as money_in,
               (select coalesce(sum(amount), 0) from pay where who = w.id and what <> 'refund' and grp = 'cash') as cash,
               (select coalesce(sum(amount), 0) from pay where who = w.id and what <> 'refund' and grp = 'transfer') as transfer,
               (select coalesce(sum(amount), 0) from pay where who = w.id and what <> 'refund' and grp = 'card') as card,
               (select coalesce(sum(amount), 0) from pay where who = w.id and what = 'deposit') as deposits,
               (select coalesce(-sum(amount), 0) from pay where who = w.id and what = 'refund') as refunds,
               (select count(*) from r where r.created_by = w.id) as returns_count,
               (select coalesce(sum(total), 0) from r where r.created_by = w.id) as returns,
               (select count(*) from v where v.user_id = w.id) as voids_count,
               (select coalesce(sum(total), 0) from v where v.user_id = w.id) as voids,
               (select coalesce(sum(amount), 0) from ex where ex.created_by = w.id) as expenses,
               (select coalesce(sum(cost), 0) from adj where adj.created_by = w.id) as stock_removed,
               (select sum(variance) from t where t.opened_by = w.id and t.status = 'closed'
                   and (t.closed_at at time zone 'Africa/Lagos')::date = p_day) as variance,
               (select count(*) from offline_entries o where o.tenant_id = p_tenant and o.sold_by = w.id and o.kind = 'sale'
                   and (o.made_at at time zone 'Africa/Lagos')::date = p_day) as offline_count
          from who w left join profiles p on p.id = w.id
         where w.id is not null) x), '[]'::jsonb)
  ) into v_out;
  return v_out;
end $$;
revoke execute on function public.daily_report_core(uuid, date, uuid) from public, anon, authenticated;

create or replace function public.daily_report(p_day date default null, p_branch uuid default null)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_tenant uuid := public.current_tenant_id();
begin
  if v_tenant is null then raise exception 'No tenant context'; end if;
  if not public.has_role('accounts') then
    raise exception 'Only the owner or accounts can see the daily report.' using errcode = 'insufficient_privilege';
  end if;
  if p_branch is not null and not exists (select 1 from branches where id = p_branch and tenant_id = v_tenant) then
    raise exception 'That branch does not belong to this business.';
  end if;
  return public.daily_report_core(v_tenant, coalesce(p_day, public.shop_today()), p_branch);
end $$;
revoke execute on function public.daily_report(date, uuid) from public, anon;
grant execute on function public.daily_report(date, uuid) to authenticated;

-- ---------- the evening email ----------
create table if not exists daily_email_log (
  tenant_id uuid not null references tenants(id) on delete cascade,
  day       date not null,
  sent_at   timestamptz not null default now(),
  primary key (tenant_id, day)
);
alter table daily_email_log enable row level security;  -- no policies: functions only
revoke all on daily_email_log from public, anon, authenticated;

create or replace function public.set_daily_email(p_on boolean, p_hour int default null)
returns void language plpgsql security definer set search_path = public as $$
begin
  if public.current_role() <> 'admin' then
    raise exception 'Only the owner can change this.' using errcode = 'insufficient_privilege';
  end if;
  if p_on then perform public.require_feature('daily_email', 'The evening email'); end if;
  if p_hour is not null and p_hour not between 0 and 23 then raise exception 'Pick an hour of the day.'; end if;
  update tenants set daily_email = p_on, daily_email_hour = coalesce(p_hour, daily_email_hour) where id = public.current_tenant_id();
end $$;
revoke execute on function public.set_daily_email(boolean, int) from public, anon;
grant execute on function public.set_daily_email(boolean, int) to authenticated;

-- For the Edge Function only: who is due now. Marking and handing out is one
-- step, so two runs at once can't email anyone twice.
create or replace function public.claim_daily_summaries(p_limit int default 25)
returns table (tenant_id uuid, business text, day date, emails text[], report jsonb)
language plpgsql security definer set search_path = public as $$
#variable_conflict use_column
declare v_now timestamp := now() at time zone 'Africa/Lagos'; r record; v_emails text[];
begin
  for r in
    select t.id, t.name from tenants t
     where t.daily_email and t.daily_email_hour <= extract(hour from v_now)
       and t.is_active
       and public.plan_level(public.effective_plan(t.id)) >= public.feature_level('daily_email')
       and not exists (select 1 from daily_email_log l where l.tenant_id = t.id and l.day = v_now::date)
     order by t.id limit p_limit
  loop
    insert into daily_email_log (tenant_id, day) values (r.id, v_now::date) on conflict do nothing;
    if not found then continue; end if;
    select array_agg(p.email) into v_emails from profiles p
     where p.tenant_id = r.id and p.role = 'admin' and p.is_active is not false and p.email is not null;
    if v_emails is null then continue; end if;
    tenant_id := r.id; business := r.name; day := v_now::date; emails := v_emails;
    report := public.daily_report_core(r.id, v_now::date, null);
    return next;
  end loop;
end $$;

-- The email didn't go: let the next run try again.
create or replace function public.release_daily_summary(p_tenant uuid, p_day date)
returns void language sql security definer set search_path = public as $$
  delete from daily_email_log where tenant_id = p_tenant and day = p_day
$$;
revoke execute on function public.claim_daily_summaries(int) from public, anon, authenticated;
revoke execute on function public.release_daily_summary(uuid, date) from public, anon, authenticated;
do $$ begin
  grant execute on function public.claim_daily_summaries(int) to service_role;
  grant execute on function public.release_daily_summary(uuid, date) to service_role;
exception when undefined_object then null; end $$;
