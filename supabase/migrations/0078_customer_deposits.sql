-- ============================================================
-- 0078: customer deposits (pay small small, collect when finished)
--
-- A customer picks items, pays in bits, and collects when the full price is
-- in. The price is fixed on the first day. Nothing counts as a sale, and no
-- stock leaves, until they collect; until then the money is owed to the
-- customer. Each payment is in the till count and in Bank & Cash on the day
-- it was taken.
--
-- On collection the money paid becomes the customer's credit and is spent on
-- an ordinary sale in the same step, so stock, cost, VAT, receipts and
-- returns all work as for any other sale and no cash is counted twice.
--
-- Run AFTER 0001-0077. Safe to run more than once.
-- ============================================================

create table if not exists deposits (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references tenants(id) on delete cascade,
  branch_id   uuid not null references branches(id) on delete restrict,
  doc_no      text,
  customer_id uuid not null references customers(id) on delete restrict,
  items       jsonb not null,               -- [{finished_good_id, name, quantity, unit_price}]
  subtotal    numeric(14,2) not null,
  vat_rate    numeric(6,3)  not null default 0,
  vat_amount  numeric(14,2) not null default 0,
  total       numeric(14,2) not null,
  paid        numeric(14,2) not null default 0,
  collect_by  date,
  note        text,
  status      text not null default 'open' check (status in ('open', 'collected', 'cancelled')),
  sale_id     uuid references sales_orders(id) on delete set null,
  created_by  uuid references auth.users(id),
  created_at  timestamptz not null default now(),
  closed_by   uuid references auth.users(id),
  closed_at   timestamptz,
  close_note  text,
  ref         uuid unique
);
create index if not exists idx_deposits_tenant on deposits (tenant_id, status, created_at desc);

create table if not exists deposit_payments (
  id               uuid primary key default gen_random_uuid(),
  tenant_id        uuid not null references tenants(id) on delete cascade,
  deposit_id       uuid not null references deposits(id) on delete cascade,
  amount           numeric(14,2) not null check (amount <> 0),   -- below zero: paid back
  payment_type_id  uuid references payment_types(id) on delete set null,
  reference        text,
  payment_date     date not null default public.shop_today(),
  shift_id         uuid references shifts(id) on delete set null,
  created_by       uuid references auth.users(id),
  created_at       timestamptz not null default now(),
  ref              uuid unique
);
create index if not exists idx_deposit_payments_deposit on deposit_payments (deposit_id);
create index if not exists idx_deposit_payments_shift   on deposit_payments (shift_id);
create index if not exists idx_deposit_payments_day     on deposit_payments (tenant_id, payment_date);

alter table deposits         enable row level security;
alter table deposit_payments enable row level security;
revoke all on deposits, deposit_payments from public, anon, authenticated;
grant select on deposits, deposit_payments to authenticated;   -- written by the functions below only
drop policy if exists deposits_read on deposits;
create policy deposits_read on deposits for select
  using (tenant_id = public.current_tenant_id() and public.has_role('sales', 'accounts') and public.can_see_branch(branch_id));
drop policy if exists deposit_payments_read on deposit_payments;
create policy deposit_payments_read on deposit_payments for select
  using (tenant_id = public.current_tenant_id() and public.has_role('sales', 'accounts')
         and exists (select 1 from deposits d where d.id = deposit_id and public.can_see_branch(d.branch_id)));

drop trigger if exists trg_guard_closed_period on deposit_payments;
create trigger trg_guard_closed_period before insert or update or delete on deposit_payments
  for each row execute function public.guard_closed_period('payment_date', 'payment_date,amount');

-- ---------- Bank & Cash ----------
create or replace function public.money_sync_deposit(p_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare r record; v_acc uuid;
begin
  delete from money_ledger where source_table = 'deposit_payments' and source_id = p_id;
  select dp.tenant_id, dp.amount, dp.payment_date, dp.payment_type_id, d.branch_id, d.doc_no
    into r from deposit_payments dp join deposits d on d.id = dp.deposit_id where dp.id = p_id;
  if not found then return; end if;
  v_acc := public.money_account_for(r.tenant_id, r.branch_id, r.payment_type_id, null, null);
  if v_acc is null then return; end if;
  insert into money_ledger (tenant_id, account_id, entry_date, amount, category, source_table, source_id, description)
  values (r.tenant_id, v_acc, r.payment_date, r.amount, case when r.amount > 0 then 'deposit_in' else 'deposit_back' end,
          'deposit_payments', p_id, case when r.amount > 0 then 'Deposit ' else 'Deposit paid back ' end || coalesce(r.doc_no, ''));
end $$;
revoke execute on function public.money_sync_deposit(uuid) from public, anon, authenticated;

create or replace function public.trg_money_sync_deposit()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform public.money_sync_deposit(coalesce(NEW.id, OLD.id));
  return null;
end $$;
drop trigger if exists trg_money_sync on deposit_payments;
create trigger trg_money_sync after insert or update or delete on deposit_payments
  for each row execute function public.trg_money_sync_deposit();

create or replace function public.money_rebuild(p_tenant uuid)
returns void language plpgsql security definer set search_path = public as $$
declare v uuid;
begin
  delete from money_ledger where tenant_id = p_tenant;
  for v in select id from money_accounts where tenant_id = p_tenant loop perform public.money_sync('money_accounts', v); end loop;
  for v in select id from sale_payments where tenant_id = p_tenant loop perform public.money_sync('sale_payments', v); end loop;
  for v in select id from purchase_payments where tenant_id = p_tenant loop perform public.money_sync('purchase_payments', v); end loop;
  for v in select id from expenses where tenant_id = p_tenant loop perform public.money_sync('expenses', v); end loop;
  for v in select id from cash_movements where tenant_id = p_tenant loop perform public.money_sync('cash_movements', v); end loop;
  for v in select id from shifts where tenant_id = p_tenant and status = 'closed' loop perform public.money_sync('shifts', v); end loop;
  for v in select id from money_entries where tenant_id = p_tenant loop perform public.money_sync('money_entries', v); end loop;
  for v in select id from deposit_payments where tenant_id = p_tenant loop perform public.money_sync_deposit(v); end loop;
end $$;
revoke execute on function public.money_rebuild(uuid) from public, anon, authenticated;

-- ---------- the till count ----------
create or replace function public.shift_expected(p_shift uuid)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_shift     record;
  v_by_method jsonb;
  v_cash_raw  numeric;
  v_dep_cash  numeric;
  v_pay_in    numeric;
  v_pay_out   numeric;
  v_drop      numeric;
begin
  -- The evening email (0079) has no signed-in user; everyone else is held to their own business.
  select * into v_shift from shifts where id = p_shift and tenant_id = coalesce(public.current_tenant_id(), tenant_id);
  if not found then raise exception 'Shift not found.'; end if;

  select coalesce(jsonb_object_agg(method_group, total), '{}'::jsonb)
    into v_by_method
    from (
      select coalesce(pt.method_group, 'store_credit') as method_group, sum(x.amount) as total
        from (select payment_type_id, amount_paid as amount from sale_payments
               where shift_id = p_shift and tenant_id = v_shift.tenant_id
              union all
              select dp.payment_type_id, dp.amount from deposit_payments dp join payment_types t on t.id = dp.payment_type_id
               where dp.shift_id = p_shift and dp.tenant_id = v_shift.tenant_id and t.method_group <> 'cash') x
        left join payment_types pt on pt.id = x.payment_type_id
       group by coalesce(pt.method_group, 'store_credit')
    ) g;

  v_cash_raw := coalesce((v_by_method->>'cash')::numeric, 0);
  select coalesce(sum(dp.amount), 0) into v_dep_cash
    from deposit_payments dp join payment_types t on t.id = dp.payment_type_id
   where dp.shift_id = p_shift and dp.tenant_id = v_shift.tenant_id and t.method_group = 'cash';

  select coalesce(sum(amount) filter (where kind = 'pay_in'), 0),
         coalesce(sum(amount) filter (where kind = 'pay_out'), 0),
         coalesce(sum(amount) filter (where kind = 'drop'), 0)
    into v_pay_in, v_pay_out, v_drop
    from cash_movements where shift_id = p_shift and tenant_id = v_shift.tenant_id;

  return (v_by_method - 'cash') || jsonb_build_object(
    'cash', v_shift.opening_float + v_cash_raw + v_dep_cash + v_pay_in - v_pay_out - v_drop,
    'opening_float', v_shift.opening_float,
    'cash_sales', v_cash_raw,
    'deposit_cash', v_dep_cash,
    'pay_in', v_pay_in, 'pay_out', v_pay_out, 'drop', v_drop
  );
end $$;
revoke execute on function public.shift_expected(uuid) from public, anon, authenticated;

-- ---------- two small changes to functions that already exist ----------
-- create_sale: the price was agreed on the first day, so today's discount
-- limit doesn't apply on collection (pfb.deposit is only set below).
-- report_balance_sheet: deposits are money owed to customers.
do $$
declare v text; v_new text;
begin
  v := pg_get_functiondef('public.create_sale(uuid,date,uuid,numeric,jsonb,numeric,uuid,numeric,jsonb)'::regprocedure);
  if v not like '%pfb.deposit%' then
    v_new := replace(v, 'if v_discount_pct > v_max_pct then',
      'if v_discount_pct > v_max_pct and coalesce(current_setting(''pfb.deposit'', true), '''') <> ''on'' then');
    v_new := replace(v_new, 'if v_below_cost = ''block'' then',
      'if v_below_cost = ''block'' and coalesce(current_setting(''pfb.deposit'', true), '''') <> ''on'' then');
    if length(v_new) - length(v) < 120 then raise exception '0078: create_sale is not the version this update expects.'; end if;
    execute v_new;
  end if;
  v := pg_get_functiondef('public.report_balance_sheet()'::regprocedure);
  if v not like '%''deposits''%' then
    v_new := replace(v, '''store_credit'', round(v_credit, 2),',
      '''store_credit'', round(v_credit, 2),
    ''deposits'', coalesce((select round(sum(paid), 2) from deposits where tenant_id = v_tenant and status = ''open''), 0),');
    if v_new = v then raise exception '0078: report_balance_sheet is not the version this update expects.'; end if;
    execute v_new;
  end if;
end $$;

-- ---------- taking deposits ----------
create or replace function public.deposit_guard()
returns uuid language plpgsql stable security definer set search_path = public as $$
declare v_tenant uuid := public.current_tenant_id();
begin
  if v_tenant is null then raise exception 'No tenant context'; end if;
  if not public.has_role('sales', 'accounts') then
    raise exception 'Your role is not allowed to take deposits.' using errcode = 'insufficient_privilege';
  end if;
  if not public.tenant_is_live() then raise exception 'This account is read-only right now.'; end if;
  perform public.require_feature('deposits', 'Customer deposits');
  return v_tenant;
end $$;
revoke execute on function public.deposit_guard() from public, anon, authenticated;

-- Money in (or, from deposit_cancel, back out). p_dep is already locked.
create or replace function public.deposit_take(p_dep deposits, p_amount numeric, p_payment_type uuid, p_reference text, p_ref uuid)
returns void language plpgsql security definer set search_path = public as $$
declare v_group text; v_shift uuid;
begin
  if p_payment_type is null then raise exception 'Choose how they are paying.'; end if;
  perform public.assert_same_tenant('payment_types', p_payment_type);
  select method_group into v_group from payment_types where id = p_payment_type;
  if v_group = 'store_credit' or exists (select 1 from payment_types where id = p_payment_type and name ~* 'credit' and method_group = 'other') then
    raise exception 'A deposit is real money. Choose cash, transfer or card.';
  end if;
  if v_group = 'transfer' and public.real_role() = 'cashier'
     and coalesce((select require_confirmed_transfer from tenants where id = p_dep.tenant_id), false) then
    raise exception 'Transfers here have to be confirmed. Ask a manager to record this deposit.' using errcode = 'check_violation';
  end if;
  v_shift := public.current_open_shift(p_dep.branch_id);
  if v_shift is null and public.shift_required('sales') then raise exception 'Open your till before taking a deposit.'; end if;
  insert into deposit_payments (tenant_id, deposit_id, amount, payment_type_id, reference, shift_id, created_by, ref)
  values (p_dep.tenant_id, p_dep.id, round(p_amount, 2), p_payment_type, nullif(trim(p_reference), ''), v_shift, auth.uid(), p_ref);
  update deposits set paid = paid + round(p_amount, 2) where id = p_dep.id;
end $$;
revoke execute on function public.deposit_take(deposits, numeric, uuid, text, uuid) from public, anon, authenticated;

create or replace function public.deposit_create(
  p_customer uuid, p_items jsonb, p_amount numeric, p_payment_type uuid, p_reference text default null,
  p_collect_by date default null, p_note text default null, p_branch uuid default null, p_approval jsonb default null, p_ref uuid default null
) returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_tenant uuid := public.deposit_guard();
  v_branch uuid;
  v_i      jsonb;
  v_fg     uuid;
  v_qty    numeric;
  v_price  numeric;
  v_name   text;
  v_list   numeric;
  v_sub    numeric := 0;
  v_listed numeric := 0;
  v_disc   numeric := 0;
  v_pct    numeric;
  v_max    numeric;
  v_by     uuid;
  v_rate   numeric;
  v_items  jsonb := '[]'::jsonb;
  d        deposits;
begin
  if p_ref is not null then
    select * into d from deposits where ref = p_ref and tenant_id = v_tenant;
    if d.id is not null then return d.id; end if;
  end if;
  v_branch := public.resolve_branch(p_branch);
  if p_customer is null then raise exception 'Pick the customer. A deposit needs a name.'; end if;
  perform public.assert_same_tenant('customers', p_customer);
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'Add what the customer is paying for.';
  end if;
  for v_i in select * from jsonb_array_elements(p_items) loop
    v_fg := (v_i->>'finished_good_id')::uuid;
    v_qty := (v_i->>'quantity')::numeric;
    v_price := (v_i->>'unit_price')::numeric;
    if v_qty is null or v_qty <= 0 then raise exception 'Every item needs a quantity above zero.'; end if;
    if v_price is null or v_price < 0 then raise exception 'A price can''t be negative.'; end if;
    select name into v_name from finished_goods where id = v_fg and tenant_id = v_tenant;
    if v_name is null then raise exception 'That product does not belong to this business.'; end if;
    select rp.unit_price into v_list from public.resolve_price(v_fg, p_customer, v_qty) rp;
    v_sub := v_sub + v_qty * v_price;
    v_listed := v_listed + v_qty * coalesce(v_list, v_price);
    v_disc := v_disc + greatest(v_qty * coalesce(v_list, v_price) - v_qty * v_price, 0);
    v_items := v_items || jsonb_build_object('finished_good_id', v_fg, 'name', v_name, 'quantity', v_qty, 'unit_price', v_price);
  end loop;

  -- The same discount limit as an ordinary sale, checked today because it won't be on collection.
  v_pct := case when v_listed > 0 then round(100 * v_disc / v_listed, 2) else 0 end;
  v_max := case when public.current_role() = 'admin' then 100 else coalesce((
             select (pricing_rules->'max_discount_pct'->>public.current_role()::text)::numeric from tenants where id = v_tenant), 0) end;
  if v_pct > v_max then
    v_by := nullif(p_approval->>'user_id', '')::uuid;
    if v_by is null or not public.verify_approval_pin(v_by, p_approval->>'pin') then
      raise exception 'This discount (% percent) is above your limit. A manager''s PIN is needed to go ahead.', to_char(v_pct, 'FM999990.0');
    end if;
  end if;

  select case when vat_enabled then coalesce(vat_rate, 0) else 0 end into v_rate from tenants where id = v_tenant;
  v_sub := round(v_sub, 2);
  if v_sub <= 0 then raise exception 'The total has to be above zero.'; end if;
  insert into deposits (tenant_id, branch_id, doc_no, customer_id, items, subtotal, vat_rate, vat_amount, total, collect_by, note, created_by, ref)
  values (v_tenant, v_branch, public.next_doc_no(v_tenant, 'DEP'), p_customer, v_items, v_sub, v_rate, round(v_sub * v_rate / 100, 2),
          v_sub + round(v_sub * v_rate / 100, 2), p_collect_by, nullif(trim(p_note), ''), auth.uid(), p_ref)
  returning * into d;
  if p_amount is null or p_amount <= 0 then raise exception 'Enter the first payment.'; end if;
  if round(p_amount, 2) > d.total then raise exception 'That is more than the full price.'; end if;
  perform public.deposit_take(d, p_amount, p_payment_type, p_reference, null);
  perform public.log_audit('deposit_started', 'deposits', d.id::text,
    jsonb_build_object('doc_no', d.doc_no, 'total', d.total, 'paid', p_amount, 'approved_by', v_by));
  return d.id;
end $$;

create or replace function public.deposit_pay(p_deposit uuid, p_amount numeric, p_payment_type uuid, p_reference text default null, p_ref uuid default null)
returns void language plpgsql security definer set search_path = public as $$
declare v_tenant uuid := public.deposit_guard(); d deposits;
begin
  select * into d from deposits where id = p_deposit and tenant_id = v_tenant for update;
  if d.id is null or not public.can_see_branch(d.branch_id) then raise exception 'Deposit not found.'; end if;
  if p_ref is not null and exists (select 1 from deposit_payments where ref = p_ref) then return; end if;
  if d.status <> 'open' then raise exception 'This deposit is closed.'; end if;
  if p_amount is null or p_amount <= 0 then raise exception 'Enter an amount above zero.'; end if;
  if round(p_amount, 2) > d.total - d.paid then
    raise exception 'Only ₦% is left to pay.', to_char(d.total - d.paid, 'FM999,999,990.00');
  end if;
  perform public.deposit_take(d, p_amount, p_payment_type, p_reference, p_ref);
  perform public.log_audit('deposit_payment', 'deposits', d.id::text, jsonb_build_object('doc_no', d.doc_no, 'amount', p_amount));
end $$;

create or replace function public.deposit_collect(p_deposit uuid)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_tenant uuid := public.deposit_guard(); d deposits; v_sale uuid; v_due numeric; v_items jsonb;
begin
  select * into d from deposits where id = p_deposit and tenant_id = v_tenant for update;
  if d.id is null or not public.can_see_branch(d.branch_id) then raise exception 'Deposit not found.'; end if;
  if d.status = 'collected' then return d.sale_id; end if;
  if d.status <> 'open' then raise exception 'This deposit was cancelled.'; end if;
  if d.paid < d.total then raise exception '₦% is still to be paid before they can collect.', to_char(d.total - d.paid, 'FM999,999,990.00'); end if;

  update customers set credit_balance = credit_balance + d.paid where id = d.customer_id and tenant_id = v_tenant;
  insert into customer_credit_ledger (tenant_id, customer_id, amount, source_type, source_id)
  values (v_tenant, d.customer_id, d.paid, 'deposit', d.id);

  select jsonb_agg((i - 'name') || jsonb_build_object('discount_reason', 'Price agreed on ' || d.doc_no)) into v_items from jsonb_array_elements(d.items) i;
  perform set_config('pfb.deposit', 'on', true);
  v_sale := public.create_sale(d.customer_id, public.shop_today(), null, 0, v_items, 0, d.branch_id);
  perform set_config('pfb.deposit', '', true);

  select least(total_amount, d.paid) into v_due from sales_orders where id = v_sale;
  perform public.spend_store_credit(v_sale, v_due);
  update sale_payments set notes = 'Paid by deposit ' || d.doc_no where sales_order_id = v_sale and reference = 'STORE_CREDIT';
  update deposits set status = 'collected', sale_id = v_sale, closed_by = auth.uid(), closed_at = now() where id = d.id;
  perform public.log_audit('deposit_collected', 'deposits', d.id::text, jsonb_build_object('doc_no', d.doc_no, 'sale_id', v_sale));
  return v_sale;
end $$;

-- The customer changed their mind. Money goes back, or stays as their credit.
create or replace function public.deposit_cancel(p_deposit uuid, p_how text, p_payment_type uuid default null, p_note text default null)
returns void language plpgsql security definer set search_path = public as $$
declare v_tenant uuid := public.deposit_guard(); d deposits;
begin
  if not public.has_role('accounts') then
    raise exception 'Only the owner or accounts can cancel a deposit.' using errcode = 'insufficient_privilege';
  end if;
  select * into d from deposits where id = p_deposit and tenant_id = v_tenant for update;
  if d.id is null then raise exception 'Deposit not found.'; end if;
  if d.status <> 'open' then raise exception 'This deposit is closed.'; end if;
  if coalesce(trim(p_note), '') = '' then raise exception 'Say why it is being cancelled.'; end if;
  if p_how = 'refund' then
    if d.paid > 0 then perform public.deposit_take(d, -d.paid, p_payment_type, 'Paid back', null); end if;
  elsif p_how = 'credit' then
    update customers set credit_balance = credit_balance + d.paid where id = d.customer_id and tenant_id = v_tenant;
    insert into customer_credit_ledger (tenant_id, customer_id, amount, source_type, source_id)
    values (v_tenant, d.customer_id, d.paid, 'deposit', d.id);
  else
    raise exception 'Choose whether the money goes back or stays as credit.';
  end if;
  update deposits set status = 'cancelled', closed_by = auth.uid(), closed_at = now(), close_note = trim(p_note) where id = d.id;
  perform public.log_audit('deposit_cancelled', 'deposits', d.id::text,
    jsonb_build_object('doc_no', d.doc_no, 'amount', d.paid, 'how', p_how, 'note', trim(p_note)));
end $$;

-- What is put aside for customers, so the till doesn't sell it to someone else.
create or replace function public.deposit_reserved(p_branch uuid default null)
returns table (finished_good_id uuid, qty numeric)
language sql stable security definer set search_path = public as $$
  select (i->>'finished_good_id')::uuid, sum((i->>'quantity')::numeric)
    from deposits d cross join lateral jsonb_array_elements(d.items) i
   where d.tenant_id = public.current_tenant_id() and d.status = 'open' and (p_branch is null or d.branch_id = p_branch)
   group by 1
$$;

do $$
declare f text;
begin
  foreach f in array array['deposit_create(uuid, jsonb, numeric, uuid, text, date, text, uuid, jsonb, uuid)',
      'deposit_pay(uuid, numeric, uuid, text, uuid)', 'deposit_collect(uuid)', 'deposit_cancel(uuid, text, uuid, text)', 'deposit_reserved(uuid)'] loop
    execute format('revoke execute on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;
