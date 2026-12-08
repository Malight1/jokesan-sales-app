-- 0069: 13-week cash forecast ("Cash ahead")
--
-- cash_forecast(p_weeks) looks forward week by week from today. Every
-- number comes from the business's own records, and the method is simple
-- enough to explain on screen:
--
--   Start     money in every account today (as on the balance sheet).
--   In        sales paid for on the day (the weekly average of the last
--             8 weeks), plus customer debts in the week they fall due.
--             Debts already late: we assume half comes in, spread over
--             the next 4 weeks.
--   Out       repeat expenses on their dates, supplier bills on their due
--             dates (late ones in week 1), open purchase orders when they
--             are expected (week 2 if no date), and the weekly average of
--             other spending: stock paid for on the day, one-off expenses,
--             till pay-outs and money the owner took out.
--
-- The "can I afford it?" what-ifs (a loan, a hire, a big buy, a price
-- rise) are worked out in the browser on top of these weekly rows, so
-- trying ideas costs no extra calls.
--
-- Bank & Cash balances are a Business plan feature (0064), so this is too.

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
    when 'auto_payments'   then 3
    when 'einvoicing'      then 3
    when 'custom_fields'   then 3
    when 'debt_tools'      then 2
    when 'accounting'      then 3
    when 'cash_forecast'   then 3   -- 0069
    when 'bank_check'      then 3   -- 0071
    when 'passport'        then 3   -- 0072
    else 1 end
$$;

create or replace function public.cash_forecast(p_weeks int default 13)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_tenant   uuid := public.current_tenant_id();
  v_today    date := public.shop_today();
  v_weeks    int := least(greatest(coalesce(p_weeks, 13), 1), 26);
  v_hist_from date := v_today - 56;
  v_first    date;
  v_hist_w   numeric;
  v_start    numeric;
  v_sales_w  numeric;
  v_stock_w  numeric;
  v_exp_w    numeric;
  v_owner_w  numeric;
  v_late     numeric;
  v_rows     jsonb := '[]'::jsonb;
  v_bal      numeric;
  i          int;
  ws         date;
  we         date;
  r_sales    numeric; r_debts numeric; r_rec numeric; r_bills numeric; r_orders numeric; r_other numeric;
  v_in       numeric; v_out numeric;
begin
  if v_tenant is null then raise exception 'No tenant context'; end if;
  perform public.require_feature('cash_forecast', 'Cash ahead');
  if not public.has_role('accounts') then
    raise exception 'Only the owner or accounts can see this.' using errcode = 'insufficient_privilege';
  end if;

  -- Money in every account today.
  select coalesce(sum(g.amount), 0) into v_start
    from money_ledger g join money_accounts a on a.id = g.account_id
   where g.tenant_id = v_tenant and g.entry_date <= v_today
     and (a.opening_date is null or g.entry_date >= a.opening_date);

  -- How many weeks of history to average over (up to 8).
  select min(g.entry_date) into v_first
    from money_ledger g where g.tenant_id = v_tenant and g.category <> 'opening';
  v_hist_w := case when v_first is null then 1
                   else least(8, greatest(1, ceil((v_today - greatest(v_first, v_hist_from))::numeric / 7))) end;

  -- Sales paid for on the day.
  select coalesce(sum(g.amount), 0) / v_hist_w into v_sales_w
    from money_ledger g
    join sale_payments sp on g.source_table = 'sale_payments' and sp.id = g.source_id
    join sales_orders so on so.id = sp.sales_order_id
   where g.tenant_id = v_tenant and g.entry_date > v_hist_from and g.entry_date < v_today
     and g.category in ('customer_payment', 'refund')
     and sp.payment_date = so.transaction_date;

  -- Stock paid for on the day it was bought.
  select coalesce(-sum(g.amount), 0) / v_hist_w into v_stock_w
    from money_ledger g
    join purchase_payments pp on g.source_table = 'purchase_payments' and pp.id = g.source_id
    join purchase_orders po on po.id = pp.purchase_order_id
   where g.tenant_id = v_tenant and g.entry_date > v_hist_from and g.entry_date < v_today
     and g.category = 'supplier_payment'
     and pp.payment_date = po.purchase_date;

  -- One-off expenses and till pay-outs (repeats are counted on their dates).
  select coalesce(-sum(g.amount), 0) / v_hist_w into v_exp_w
    from money_ledger g
    left join expenses e on g.source_table = 'expenses' and e.id = g.source_id
   where g.tenant_id = v_tenant and g.entry_date > v_hist_from and g.entry_date < v_today
     and ((g.category = 'expense' and coalesce(e.source, '') <> 'recurring') or g.category = 'till_pay_out')
     and g.amount < 0;

  select coalesce(-sum(g.amount), 0) / v_hist_w into v_owner_w
    from money_ledger g
   where g.tenant_id = v_tenant and g.entry_date > v_hist_from and g.entry_date < v_today
     and g.category = 'owner_out' and g.amount < 0;

  -- Debts already late: half of it, over 4 weeks.
  select coalesce(sum(balance), 0) into v_late
    from sales_orders
   where tenant_id = v_tenant and not voided and balance > 0.005
     and coalesce(due_date, transaction_date) < v_today;

  v_bal := v_start;
  for i in 1..v_weeks loop
    ws := v_today + (i - 1) * 7;
    we := ws + 6;

    r_sales := v_sales_w;
    select coalesce(sum(balance), 0) into r_debts
      from sales_orders
     where tenant_id = v_tenant and not voided and balance > 0.005
       and coalesce(due_date, transaction_date) between ws and we
       and coalesce(due_date, transaction_date) >= v_today;
    if i <= 4 then r_debts := r_debts + v_late * 0.5 / 4; end if;

    -- Repeat expenses whose dates fall in this week.
    select coalesce(sum(x.amount), 0) into r_rec
      from (
        with recursive occ(id, amount, d, frequency, anchor_day, n) as (
          select re.id, re.amount, re.next_date, re.frequency, re.anchor_day, 0
            from recurring_expenses re
           where re.tenant_id = v_tenant and re.is_active
          union all
          select o.id, o.amount, public.recurring_next(o.d, o.frequency, o.anchor_day), o.frequency, o.anchor_day, o.n + 1
            from occ o where o.d <= we and o.n < 60
        )
        select amount from occ where d between greatest(ws, v_today) and we
      ) x;

    select coalesce(sum(balance), 0) into r_bills
      from purchase_orders
     where tenant_id = v_tenant and not voided and balance > 0.005
       and ((i = 1 and coalesce(due_date, purchase_date) <= we)
            or (i > 1 and coalesce(due_date, purchase_date) between ws and we));

    select coalesce(sum((l.qty_ordered - l.qty_received) * l.unit_cost), 0) into r_orders
      from purchase_order_lines l join purchase_orders po on po.id = l.purchase_order_id
     where po.tenant_id = v_tenant and not po.voided and po.status in ('ordered', 'partial')
       and l.qty_ordered > l.qty_received
       and ((po.expected_date is null and i = 2)
            or (po.expected_date is not null and i = 1 and po.expected_date <= we)
            or (po.expected_date is not null and i > 1 and po.expected_date between ws and we));

    r_other := v_stock_w + v_exp_w + v_owner_w;
    r_sales := round(r_sales, 2); r_debts := round(r_debts, 2); r_rec := round(r_rec, 2);
    r_bills := round(r_bills, 2); r_orders := round(r_orders, 2); r_other := round(r_other, 2);

    v_in := r_sales + r_debts;
    v_out := r_rec + r_bills + r_orders + r_other;
    v_bal := v_bal + v_in - v_out;

    v_rows := v_rows || jsonb_build_object(
      'week', i, 'from', ws, 'to', we,
      'sales_in', round(r_sales, 2), 'debts_in', round(r_debts, 2),
      'repeats_out', round(r_rec, 2), 'bills_out', round(r_bills, 2),
      'orders_out', round(r_orders, 2), 'other_out', round(r_other, 2),
      'money_in', round(v_in, 2), 'money_out', round(v_out, 2),
      'closing', round(v_bal, 2));
  end loop;

  return jsonb_build_object(
    'as_of', v_today,
    'start_cash', round(v_start, 2),
    'history_weeks', v_hist_w,
    'basis', jsonb_build_object(
      'sales_week', round(v_sales_w, 2),
      'stock_week', round(v_stock_w, 2),
      'expenses_week', round(v_exp_w, 2),
      'owner_week', round(v_owner_w, 2),
      'late_debts', round(v_late, 2)),
    'weeks', v_rows);
end $$;
grant execute on function public.cash_forecast(int) to authenticated;
