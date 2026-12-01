-- ============================================================
-- ProfixBook: split payment at the till
--
-- One sale, paid in full with two to four methods at once, for example
-- ₦2,000 cash and ₦2,000 transfer on a ₦4,000 sale. No credit involved,
-- so it works for walk-in customers.
--
-- The sale goes through the normal create_sale() (stock, prices,
-- discounts, VAT, plan limits, till checks all unchanged), then each part
-- is recorded as its own payment on the same till shift. Because the
-- till count, the end-of-day report and Bank & Cash already work from the
-- individual payments, each part is counted in the right place: only the
-- cash part is expected in the drawer, and a transfer lands in the bank.
--
-- The parts must add up to the sale total exactly. Store credit can't be
-- a part, and cashiers who must use confirmed transfers can't record an
-- unconfirmed transfer part (the existing rule on sale_payments applies).
--
-- Run AFTER 0001-0065.
-- ============================================================

create or replace function public.create_sale_split(
  p_customer       uuid,
  p_date           date,
  p_payments       jsonb,                 -- [{"payment_type_id": "...", "amount": 2000}, ...]
  p_items          jsonb,
  p_branch         uuid default null,
  p_order_discount numeric default 0,
  p_approval       jsonb default null
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_tenant uuid := public.current_tenant_id();
  v_sale   uuid;
  v_so     record;
  v_p      jsonb;
  v_pt     uuid;
  v_amt    numeric;
  v_sum    numeric := 0;
  v_n      int;
  v_first  uuid;
  v_group  text;
  v_seen   uuid[] := '{}';
begin
  if v_tenant is null then raise exception 'No tenant context'; end if;
  if p_payments is null or jsonb_typeof(p_payments) <> 'array' then
    raise exception 'Add how the customer is paying.';
  end if;
  v_n := jsonb_array_length(p_payments);
  if v_n < 2 or v_n > 4 then raise exception 'A split payment has 2 to 4 parts.'; end if;

  for v_p in select * from jsonb_array_elements(p_payments) loop
    begin
      v_pt  := (v_p->>'payment_type_id')::uuid;
      v_amt := round((v_p->>'amount')::numeric, 2);
    exception when others then
      raise exception 'Each part needs a payment method and an amount.';
    end;
    if v_pt is null then raise exception 'Pick a payment method for each part.'; end if;
    if v_amt is null or v_amt <= 0 then raise exception 'Each part needs an amount above zero.'; end if;
    perform public.assert_same_tenant('payment_types', v_pt);
    select method_group into v_group from payment_types where id = v_pt;
    if v_group = 'store_credit' then raise exception 'Store credit can''t be part of a split payment.'; end if;
    if v_pt = any(v_seen) then raise exception 'Each part needs a different payment method.'; end if;
    v_seen := v_seen || v_pt;
    v_first := coalesce(v_first, v_pt);
    v_sum := v_sum + v_amt;
  end loop;

  -- The sale itself, exactly as any other till sale, with nothing paid yet.
  v_sale := public.create_sale(p_customer, p_date, v_first, 0, p_items, 0, p_branch,
                               coalesce(p_order_discount, 0), p_approval);
  select * into v_so from sales_orders where id = v_sale for update;

  if abs(v_sum - v_so.total_amount) > 0.009 then
    raise exception 'The payments add up to ₦% but the sale is ₦%.',
      to_char(v_sum, 'FM999,999,999,990.00'), to_char(v_so.total_amount, 'FM999,999,999,990.00');
  end if;

  for v_p in select * from jsonb_array_elements(p_payments) loop
    insert into sale_payments (tenant_id, sales_order_id, amount_paid, payment_type_id, shift_id, notes)
    values (v_tenant, v_sale, round((v_p->>'amount')::numeric, 2), (v_p->>'payment_type_id')::uuid, v_so.shift_id, 'Split payment');
  end loop;

  update sales_orders
     set amount_paid = v_so.total_amount, balance = 0, payment_status = 'full'
   where id = v_sale;

  perform public.log_audit('split_payment', 'sales_orders', v_sale::text, jsonb_build_object('parts', p_payments));
  return v_sale;
end $$;
revoke execute on function public.create_sale_split(uuid, date, jsonb, jsonb, uuid, numeric, jsonb) from public, anon;
grant execute on function public.create_sale_split(uuid, date, jsonb, jsonb, uuid, numeric, jsonb) to authenticated;
