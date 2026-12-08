-- 0070: the Monday brief
--
-- weekly_brief() gathers the numbers the brief is built from: last week
-- (Monday to Sunday) against the week before, what sold more or less,
-- money owed and due, fast sellers about to run out, and (on plans that
-- have them) the lowest point in Cash ahead and bank lines to check.
--
-- The three actions themselves are chosen in the browser (src/lib/brief.ts)
-- by plain rules, so every action can point at the number it came from.
-- There is no scheduler: the brief is built when the owner opens the app.

create or replace function public.weekly_brief()
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_tenant  uuid := public.current_tenant_id();
  v_today   date := public.shop_today();
  v_mon     date;            -- this week's Monday
  v_last    date;            -- last week's Monday
  v_prev    date;            -- the Monday before that
  v_out     jsonb;
  v_fc      jsonb;
  v_low     numeric;
  v_low_wk  int;
begin
  if v_tenant is null then raise exception 'No tenant context'; end if;
  if not public.has_role('accounts') then
    raise exception 'Only the owner or accounts can see the weekly brief.' using errcode = 'insufficient_privilege';
  end if;

  v_mon  := v_today - ((extract(isodow from v_today)::int) - 1);
  v_last := v_mon - 7;
  v_prev := v_mon - 14;

  with s as (
    select transaction_date d,
           total_amount - coalesce(returned_total, 0) as amt,
           gross_profit - coalesce(returned_profit, 0) as gp
      from sales_orders
     where tenant_id = v_tenant and not voided and transaction_date >= v_prev and transaction_date < v_mon
  ),
  items as (
    select si.finished_good_id, g.name,
           sum(si.amount) filter (where so.transaction_date >= v_last) as rev_last,
           sum(si.amount) filter (where so.transaction_date <  v_last) as rev_prev,
           sum(si.quantity) filter (where so.transaction_date >= v_last) as qty_last
      from sale_items si
      join sales_orders so on so.id = si.sales_order_id
      join finished_goods g on g.id = si.finished_good_id
     where so.tenant_id = v_tenant and not so.voided
       and so.transaction_date >= v_prev and so.transaction_date < v_mon
     group by si.finished_good_id, g.name
  ),
  rate as (
    select sm.product_id, greatest(0, -sum(sm.quantity)) / 28.0 as per_day
      from stock_movements sm
     where sm.tenant_id = v_tenant and sm.product_kind = 'finished_good'
       and sm.movement_type in ('SALE', 'RETURN') and sm.created_at >= now() - interval '28 days'
     group by sm.product_id
    having -sum(sm.quantity) > 0
  ),
  running_out as (
    select g.id, g.name, g.qty_balance as qty, r.per_day,
           floor(greatest(g.qty_balance, 0) / r.per_day) as days_left
      from finished_goods g join rate r on r.product_id = g.id
     where g.tenant_id = v_tenant and greatest(g.qty_balance, 0) / r.per_day <= 7
  )
  select jsonb_build_object(
    'week_start', v_last,
    'week_end', v_mon - 1,
    'this_monday', v_mon,
    'last', jsonb_build_object(
      'sales', coalesce((select sum(amt) from s where d >= v_last), 0),
      'profit', coalesce((select sum(gp) from s where d >= v_last), 0),
      'count', (select count(*) from s where d >= v_last)),
    'prev', jsonb_build_object(
      'sales', coalesce((select sum(amt) from s where d < v_last), 0),
      'profit', coalesce((select sum(gp) from s where d < v_last), 0),
      'count', (select count(*) from s where d < v_last)),
    'top', coalesce((select jsonb_agg(x) from (
        select name, round(coalesce(rev_last, 0), 2) as revenue, round(coalesce(rev_prev, 0), 2) as before
          from items where coalesce(rev_last, 0) > 0
         order by rev_last desc limit 3) x), '[]'::jsonb),
    'fallers', coalesce((select jsonb_agg(x) from (
        select name, round(coalesce(rev_last, 0), 2) as revenue, round(coalesce(rev_prev, 0), 2) as before
          from items where coalesce(rev_prev, 0) > 0 and coalesce(rev_last, 0) < rev_prev * 0.7
         order by (rev_prev - coalesce(rev_last, 0)) desc limit 3) x), '[]'::jsonb),
    'overdue', (
      select jsonb_build_object(
        'total', coalesce(sum(balance), 0),
        'customers', count(distinct coalesce(customer_id::text, id::text)),
        'over_30', coalesce(sum(balance) filter (where v_today - due_date > 30), 0))
        from sales_orders
       where tenant_id = v_tenant and not voided and balance > 0.005
         and due_date is not null and due_date < v_today),
    'bills_week', (
      select jsonb_build_object('total', coalesce(sum(balance), 0), 'count', count(*))
        from purchase_orders
       where tenant_id = v_tenant and not voided and balance > 0.005
         and due_date is not null and due_date <= v_mon + 6),
    'running_out', coalesce((select jsonb_agg(x order by x.days_left, x.per_day desc) from (
        select name, qty, round(per_day, 2) as per_day, days_left from running_out
         order by days_left, per_day desc limit 5) x), '[]'::jsonb),
    'running_out_count', (select count(*) from running_out),
    'expiring', (
      select count(*) from fg_batches
       where tenant_id = v_tenant and qty_remaining > 0 and status = 'available'
         and expiry_date is not null and expiry_date <= v_today + 14)
  ) into v_out;

  if public.tenant_has_feature('accounting') then
    v_out := v_out || jsonb_build_object('bank_lines',
      (select count(*) from bank_statement_lines where tenant_id = v_tenant and status = 'open'));
  end if;

  if public.tenant_has_feature('cash_forecast') then
    begin
      v_fc := public.cash_forecast(13);
      select min((w->>'closing')::numeric) into v_low from jsonb_array_elements(v_fc->'weeks') w;
      select (w->>'week')::int into v_low_wk from jsonb_array_elements(v_fc->'weeks') w
       where (w->>'closing')::numeric = v_low order by (w->>'week')::int limit 1;
      v_out := v_out || jsonb_build_object('cash', jsonb_build_object(
        'start', v_fc->'start_cash', 'lowest', v_low, 'lowest_week', v_low_wk));
    exception when others then null;
    end;
  end if;

  return v_out;
end $$;
grant execute on function public.weekly_brief() to authenticated;
