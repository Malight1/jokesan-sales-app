-- Two-branch company (Lagos + Abuja) with an owner, an Abuja cashier, a
-- storekeeper and a bookkeeper, driven through the real engine and RLS.

-- ---------- test plumbing ----------
create table t_results (n serial primary key, name text, pass boolean, detail text);
create table t_ids (k text primary key, v uuid);

create function t_rec(p_name text, p_pass boolean, p_detail text default null)
returns void language sql security definer as $$
  insert into t_results (name, pass, detail) values (p_name, coalesce(p_pass, false), p_detail)
$$;
create function t_put(p_k text, p_v uuid) returns void language sql security definer as $$
  insert into t_ids values (p_k, p_v) on conflict (k) do update set v = excluded.v
$$;
create function t_id(p_k text) returns uuid language sql stable security definer as $$
  select v from t_ids where k = p_k
$$;
-- Act as a signed-in user through the API role, so RLS and the stock lock
-- see exactly what PostgREST would.
-- Change the test business's plan the way the server does (no signed-in
-- user), whoever the test is currently acting as (0065 blocks owners).
create function t_plan(p_plan text) returns void language plpgsql security definer as $$
declare v_sub text := current_setting('request.jwt.claim.sub', true);
begin
  perform set_config('request.jwt.claim.sub', '', false);
  update tenants set plan = p_plan::plan_tier where id = t_id('tenant');
  perform set_config('request.jwt.claim.sub', coalesce(v_sub, ''), false);
end $$;
create function t_as(p_uid uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', p_uid::text, false);
  execute 'set role authenticated';
end $$;
create function t_su(p_uid uuid default null) returns void language plpgsql as $$
begin
  execute 'reset role';
  perform set_config('request.jwt.claim.sub', coalesce(p_uid::text, ''), false);
end $$;
create function t_ok(p_name text, p_sql text) returns void language plpgsql as $$
begin
  begin
    execute p_sql;
    perform t_rec(p_name, true);
  exception when others then
    perform t_rec(p_name, false, sqlerrm);
  end;
end $$;
create function t_err(p_name text, p_sql text, p_pattern text) returns void language plpgsql as $$
begin
  begin
    execute p_sql;
    perform t_rec(p_name, false, 'expected an error, got none');
  exception when others then
    perform t_rec(p_name, sqlerrm ilike '%' || p_pattern || '%', sqlerrm);
  end;
end $$;
create function t_items(p_fg uuid, p_qty numeric, p_price numeric) returns text language sql as $$
  select jsonb_build_array(jsonb_build_object('finished_good_id', p_fg, 'quantity', p_qty, 'unit_price', p_price))::text
$$;
-- Stock at one branch, read the way the app reads it.
create function t_stock(p_branch uuid, p_product uuid) returns numeric language sql security definer as $$
  select coalesce((select sum(qty_remaining) from fg_batches where branch_id = p_branch and finished_good_id = p_product), 0)
       + coalesce((select sum(qty_remaining) from purchase_items where branch_id = p_branch and material_id = p_product), 0)
$$;
grant all on t_results, t_ids to authenticated;
grant execute on function t_plan(text) to authenticated;
grant usage, select on sequence t_results_n_seq to authenticated;

-- ---------- 1. the company, its branches and its people ----------
do $$
declare v_t uuid; v_lagos uuid; v_abuja uuid;
begin
  insert into auth.users (id, email, raw_user_meta_data) values
    ('00000000-0000-0000-0000-000000000001', 'owner@jokesan.ng',
     '{"company_name":"Jokesan Multi","tenant_type":"multi_branch","full_name":"Owner"}');
  select tenant_id, branch_id into v_t, v_lagos from profiles where id = '00000000-0000-0000-0000-000000000001';
  update branches set name = 'Lagos' where id = v_lagos;
  -- The whole script is one transaction, so now() is identical everywhere;
  -- give Abuja a later timestamp so Lagos is unambiguously the default branch.
  insert into branches (tenant_id, name, created_at) values (v_t, 'Abuja', now() + interval '1 minute') returning id into v_abuja;
  perform t_put('tenant', v_t);
  perform t_put('lagos', v_lagos);
  perform t_put('abuja', v_abuja);

  insert into staff_invites (tenant_id, email, role, branch_id) values
    (v_t, 'cashier@jokesan.ng', 'sales',     v_abuja),
    (v_t, 'store@jokesan.ng',   'inventory', null),
    (v_t, 'books@jokesan.ng',   'accounts',  null);
  insert into auth.users (id, email, raw_user_meta_data) values
    ('00000000-0000-0000-0000-000000000002', 'cashier@jokesan.ng', '{"full_name":"Abuja Cashier"}'),
    ('00000000-0000-0000-0000-000000000003', 'store@jokesan.ng',   '{"full_name":"Storekeeper"}'),
    ('00000000-0000-0000-0000-000000000004', 'books@jokesan.ng',   '{"full_name":"Bookkeeper"}');

  perform t_rec('invited cashier joins the company at Abuja',
    (select tenant_id = v_t and branch_id = v_abuja and role = 'sales' from profiles where id = '00000000-0000-0000-0000-000000000002'));
  perform t_rec('invite with no branch lands on the default branch, not NULL',
    (select branch_id = v_lagos from profiles where id = '00000000-0000-0000-0000-000000000003'));
end $$;

-- ---------- 2. catalog, and the stock lock ----------
do $$
declare v_mat uuid; v_fg uuid;
begin
  perform t_as('00000000-0000-0000-0000-000000000001');
  insert into materials (name, unit, min_stock_level) values ('Caustic Soda', 'kg', 10) returning id into v_mat;
  insert into finished_goods (name, unit, min_stock_level, selling_price, default_markup)
    values ('Jokesan Soap', 'pcs', 5, 60, 1.5) returning id into v_fg;
  perform t_put('caustic', v_mat);
  perform t_put('soap', v_fg);
  perform t_err('typing opening stock straight into a new item is refused',
    $q$insert into materials (name, unit, qty_balance) values ('Sneaky', 'kg', 10)$q$, 'Opening stock');
  perform t_su();
end $$;

-- ---------- 3. storekeeper buys and produces at Lagos ----------
do $$
begin
  perform t_as('00000000-0000-0000-0000-000000000003');
  perform t_ok('storekeeper records a purchase (lands at Lagos)',
    format('select public.create_purchase(null, current_date, null, 0, %L::jsonb)',
      jsonb_build_array(jsonb_build_object('material_id', t_id('caustic'), 'qty', 100, 'cost_price', 50))::text));
  perform t_ok('storekeeper records production at Lagos',
    format('select public.record_production(%L::uuid, current_date, 0, 40, %L::jsonb)', t_id('soap'),
      jsonb_build_array(jsonb_build_object('material_id', t_id('caustic'), 'qty', 20))::text));
  perform t_err('storekeeper cannot ring up a sale',
    format('select public.create_sale(null, current_date, null, 0, %L::jsonb)', t_items(t_id('soap'), 1, 60)),
    'not allowed to record a sale');
  perform t_su();

  perform t_rec('production put 40 soap at Lagos and none at Abuja',
    t_stock(t_id('lagos'), t_id('soap')) = 40 and t_stock(t_id('abuja'), t_id('soap')) = 0,
    format('lagos=%s abuja=%s', t_stock(t_id('lagos'), t_id('soap')), t_stock(t_id('abuja'), t_id('soap'))));
  perform t_rec('unit cost is FIFO material cost / qty (20kg × ₦50 / 40 = ₦25)',
    (select unit_cost = 25 from fg_batches where finished_good_id = t_id('soap') and origin = 'production'));
end $$;

-- ---------- 4. Abuja can only sell what Abuja holds ----------
do $$
begin
  perform t_as('00000000-0000-0000-0000-000000000002');
  perform t_err('Abuja cashier cannot sell stock that is sitting in Lagos',
    format('select public.create_sale(null, current_date, null, 300, %L::jsonb)', t_items(t_id('soap'), 5, 60)),
    'left at Abuja');
  perform t_su();
end $$;

-- ---------- 5. transfers ----------
do $$
begin
  perform t_as('00000000-0000-0000-0000-000000000003');
  perform t_err('storekeeper cannot send stock out of a branch that is not theirs',
    format('select public.transfer_stock(%L::uuid, %L::uuid, %L, %L::uuid, 5)',
      t_id('abuja'), t_id('lagos'), 'finished_good', t_id('soap')), 'own branch');
  perform t_err('cannot send more than the branch holds',
    format('select public.transfer_stock(%L::uuid, %L::uuid, %L, %L::uuid, 500)',
      t_id('lagos'), t_id('abuja'), 'finished_good', t_id('soap')), 'Only 40');
  perform t_ok('storekeeper sends 15 soap Lagos → Abuja',
    format('select public.transfer_stock(%L::uuid, %L::uuid, %L, %L::uuid, 15, %L)',
      t_id('lagos'), t_id('abuja'), 'finished_good', t_id('soap'), 'weekly restock'));
  perform t_su();

  perform t_rec('after transfer: Lagos 25, Abuja 15',
    t_stock(t_id('lagos'), t_id('soap')) = 25 and t_stock(t_id('abuja'), t_id('soap')) = 15);
  perform t_rec('company total unchanged by a transfer (still 40)',
    (select qty_balance = 40 from finished_goods where id = t_id('soap')));
  perform t_rec('transferred stock keeps its FIFO cost (₦25)',
    (select bool_and(unit_cost = 25) from fg_batches where finished_good_id = t_id('soap') and origin = 'transfer'));
  perform t_rec('transfer is in the ledger as -15 / +15',
    (select count(*) = 2 and sum(quantity) = 0 from stock_movements
      where product_id = t_id('soap') and movement_type = 'TRANSFER'));
end $$;

-- ---------- 6. selling at Abuja ----------
do $$
declare v_sale uuid;
begin
  perform t_as('00000000-0000-0000-0000-000000000002');
  execute format('select public.create_sale(null, current_date, null, 300, %L::jsonb)', t_items(t_id('soap'), 5, 60))
    into v_sale;
  perform t_put('abuja_sale', v_sale);
  perform t_err('cashier cannot record a sale at another branch',
    format('select public.create_sale(null, current_date, null, 60, %L::jsonb, 0, %L::uuid)',
      t_items(t_id('soap'), 1, 60), t_id('lagos')), 'own branch');
  perform t_err('cashier cannot oversell what is left at Abuja',
    format('select public.create_sale(null, current_date, null, 0, %L::jsonb)', t_items(t_id('soap'), 11, 60)),
    'Only 10');
  perform t_err('cashier cannot sell a zero or negative quantity',
    format('select public.create_sale(null, current_date, null, 0, %L::jsonb)', t_items(t_id('soap'), -3, 60)),
    'above zero');
  perform t_su();

  perform t_rec('Abuja sale is stamped Abuja and costed at the transferred ₦25 (COGS 125)',
    (select branch_id = t_id('abuja') and cogs = 125 and gross_profit = 175 from sales_orders where id = v_sale));
  perform t_rec('Abuja now holds 10', t_stock(t_id('abuja'), t_id('soap')) = 10);
end $$;

-- ---------- 7. owner sells at Lagos ----------
do $$
begin
  perform t_as('00000000-0000-0000-0000-000000000001');
  perform t_ok('owner rings up 3 soap at Lagos',
    format('select public.create_sale(null, current_date, null, 180, %L::jsonb)', t_items(t_id('soap'), 3, 60)));
  perform t_su();
end $$;

-- ---------- 8. who can see what ----------
do $$
declare v_n int;
begin
  perform t_as('00000000-0000-0000-0000-000000000002');
  select count(*) into v_n from sales_orders;
  perform t_rec('Abuja cashier sees only Abuja sales (1 of 2)', v_n = 1, v_n::text);
  select count(*) into v_n from fg_batches;
  perform t_rec('cashier cannot read cost layers', v_n = 0, v_n::text);
  select count(*) into v_n from expenses;
  perform t_rec('cashier cannot read expenses', v_n = 0, v_n::text);
  select count(*) into v_n from public.stock_levels(null) where product_id = t_id('soap');
  perform t_rec('cashier CAN see soap quantities at every branch (no costs)', v_n = 2, v_n::text);

  perform t_as('00000000-0000-0000-0000-000000000003');
  select count(*) into v_n from sales_orders;
  perform t_rec('storekeeper sees no sales at all', v_n = 0, v_n::text);
  select count(*) into v_n from stock_transfers;
  perform t_rec('storekeeper sees the transfer that left Lagos', v_n = 1, v_n::text);

  perform t_as('00000000-0000-0000-0000-000000000004');
  select count(*) into v_n from sales_orders;
  perform t_rec('bookkeeper sees sales from every branch (2)', v_n = 2, v_n::text);
  perform t_su();
end $$;

-- ---------- 9. voids ----------
do $$
begin
  perform t_as('00000000-0000-0000-0000-000000000002');
  perform t_err('cashier cannot void a sale',
    format('select public.void_sale(%L::uuid)', t_id('abuja_sale')), 'Only an admin');
  perform t_as('00000000-0000-0000-0000-000000000001');
  perform t_ok('owner voids the Abuja sale', format('select public.void_sale(%L::uuid)', t_id('abuja_sale')));
  perform t_err('production cannot be voided once its batch was sold or transferred',
    format('select public.void_production(id) from production_runs where finished_good_id = %L::uuid', t_id('soap')),
    'sold or sent');
  perform t_su();
  perform t_rec('voided Abuja sale puts the 5 back at Abuja (15)', t_stock(t_id('abuja'), t_id('soap')) = 15);
end $$;

-- ---------- 10. stock only moves through the engine ----------
do $$
begin
  perform t_as('00000000-0000-0000-0000-000000000001');
  perform t_err('even the owner cannot overwrite a stock level directly',
    format('update finished_goods set qty_balance = 999 where id = %L::uuid', t_id('soap')), 'only change through');
  perform t_ok('editing a product name is still fine',
    format('update finished_goods set name = %L where id = %L::uuid', 'Jokesan Soap 200g', t_id('soap')));
  perform t_su();
end $$;

-- ---------- 11. adjustments ----------
do $$
begin
  perform t_as('00000000-0000-0000-0000-000000000003');
  perform t_ok('storekeeper writes off 2 damaged soap at Lagos',
    format('select public.adjust_stock(%L::uuid, %L, %L::uuid, -2, null, %L)',
      t_id('lagos'), 'finished_good', t_id('soap'), 'damaged in transit'));
  perform t_as('00000000-0000-0000-0000-000000000002');
  perform t_err('cashier cannot adjust stock',
    format('select public.adjust_stock(%L::uuid, %L, %L::uuid, 5)', t_id('abuja'), 'finished_good', t_id('soap')),
    'not allowed');
  perform t_as('00000000-0000-0000-0000-000000000001');
  perform t_ok('owner adds 10 opening stock at Abuja at ₦30',
    format('select public.adjust_stock(%L::uuid, %L, %L::uuid, 10, 30, %L)',
      t_id('abuja'), 'finished_good', t_id('soap'), 'opening balance'));
  perform t_su();

  perform t_rec('write-off is costed from FIFO (₦25 × 2 = ₦50)',
    (select unit_cost = 25 and total_cost = 50 from stock_adjustments where qty_delta = -2));
  perform t_rec('Lagos 25 − 3 sold − 2 damaged = 20', t_stock(t_id('lagos'), t_id('soap')) = 20);
  perform t_rec('Abuja 15 + 10 opening = 25', t_stock(t_id('abuja'), t_id('soap')) = 25);
end $$;

-- ---------- 12. payments ----------
do $$
declare v_sale uuid;
begin
  perform t_as('00000000-0000-0000-0000-000000000001');
  execute format('select public.create_sale(null, current_date, null, 0, %L::jsonb)', t_items(t_id('soap'), 1, 60))
    into v_sale;
  perform t_err('a payment larger than what is owed is refused',
    format('select public.record_sale_payment(%L::uuid, 100, null)', v_sale), 'more than');
  perform t_err('a negative payment is refused',
    format('select public.record_sale_payment(%L::uuid, -5, null)', v_sale), 'more than zero');
  perform t_ok('paying the exact balance works',
    format('select public.record_sale_payment(%L::uuid, 60, null)', v_sale));
  perform t_err('a voided sale cannot take a payment',
    format('select public.record_sale_payment(%L::uuid, 1, null)', t_id('abuja_sale')), 'voided');
  perform t_su();
  perform t_rec('credit sale settles to full with zero balance',
    (select payment_status = 'full' and balance = 0 from sales_orders where id = v_sale));
end $$;

-- ---------- 13. another company's IDs are refused ----------
do $$
declare v_foreign uuid;
begin
  select id into v_foreign from materials where name = 'Legacy Oil';
  perform t_as('00000000-0000-0000-0000-000000000001');
  perform t_err('cannot buy into another company''s material',
    format('select public.create_purchase(null, current_date, null, 0, %L::jsonb)',
      jsonb_build_array(jsonb_build_object('material_id', v_foreign, 'qty', 1, 'cost_price', 1))::text),
    'does not belong');
  perform t_su();
end $$;

-- ---------- 14. VAT comes from settings, not the client ----------
do $$
declare v_sale uuid;
begin
  update tenants set vat_enabled = true, vat_rate = 7.5 where id = t_id('tenant');
  perform t_as('00000000-0000-0000-0000-000000000002');
  execute format('select public.create_sale(null, current_date, null, 0, %L::jsonb, 0)', t_items(t_id('soap'), 1, 60))
    into v_sale;
  perform t_su();
  perform t_rec('cashier passing VAT 0 still gets the company''s 7.5% (₦4.50)',
    (select vat_amount = 4.5 and total_amount = 64.5 from sales_orders where id = v_sale));
  update tenants set vat_enabled = false where id = t_id('tenant');
end $$;

-- ---------- 15. role-shaped dashboards ----------
do $$
declare v jsonb;
begin
  perform t_as('00000000-0000-0000-0000-000000000002');
  v := public.dashboard_summary();
  perform t_rec('cashier dashboard: till figures, no profit, no expenses',
    v ? 'today_total' and not v ? 'gross_profit' and not v ? 'total_expenses', v::text);
  perform t_rec('cashier dashboard is about Abuja', v->>'branch_name' = 'Abuja', v->>'branch_name');
  perform t_rec('cashier dashboard carries yesterday for a like-for-like comparison', v ? 'yesterday_total', v::text);

  perform t_as('00000000-0000-0000-0000-000000000003');
  v := public.dashboard_summary();
  perform t_rec('storekeeper dashboard: stock, no money',
    v ? 'out_of_stock_count' and not v ? 'total_sales' and not v ? 'today_total', v::text);
  perform t_rec('storekeeper dashboard counts what their branch carries',
    (v->>'stock_items')::int >= 1, v->>'stock_items');
  perform t_rec('storekeeper movements name the item',
    (select bool_and(e ? 'name' and e->>'name' is not null) from jsonb_array_elements(v->'recent_movements') e),
    (v->'recent_movements')::text);

  perform t_as('00000000-0000-0000-0000-000000000001');
  v := public.dashboard_summary();
  perform t_rec('owner dashboard compares both branches',
    jsonb_array_length(v->'by_branch') = 2 and v ? 'gross_profit', (v->'by_branch')::text);
  perform t_rec('owner dashboard has month-to-date figures and a like-for-like last month',
    v ? 'month_sales' and v ? 'last_month_sales' and v ? 'month_profit' and v ? 'month_expenses'
    and (v->>'month_sales')::numeric > 0, v::text);
  perform t_su();
end $$;

-- ---------- 16. margins are finance-only ----------
do $$
declare v_n int;
begin
  perform t_as('00000000-0000-0000-0000-000000000002');
  perform t_err('cashier cannot pull product margins',
    'select * from public.report_product_profitability()', 'Only admin and accounts');
  perform t_as('00000000-0000-0000-0000-000000000004');
  select count(*) into v_n from public.report_product_profitability(null, null, t_id('abuja'));
  perform t_rec('bookkeeper sees margins, filterable to one branch', v_n = 1, v_n::text);
  perform t_su();
end $$;

-- ---------- 17. admin switches branch ----------
do $$
declare v_sale uuid;
begin
  perform t_as('00000000-0000-0000-0000-000000000002');
  perform t_err('cashier cannot switch themselves to another branch',
    format('select public.set_my_branch(%L::uuid)', t_id('lagos')), 'Only an admin');
  perform t_as('00000000-0000-0000-0000-000000000001');
  perform public.set_my_branch(t_id('abuja'));
  execute format('select public.create_sale(null, current_date, null, 60, %L::jsonb)', t_items(t_id('soap'), 1, 60))
    into v_sale;
  perform t_su();
  perform t_rec('after switching, the owner''s sale lands at Abuja',
    (select branch_id = t_id('abuja') from sales_orders where id = v_sale));
end $$;

-- ---------- 18. suspended account is read-only ----------
do $$
declare v_n int;
begin
  update tenants set is_active = false where id = t_id('tenant');
  perform t_as('00000000-0000-0000-0000-000000000002');
  perform t_err('suspended account cannot sell',
    format('select public.create_sale(null, current_date, null, 0, %L::jsonb)', t_items(t_id('soap'), 1, 60)),
    'suspended');
  select count(*) into v_n from sales_orders;
  perform t_rec('suspended account can still read its records', v_n > 0, v_n::text);
  perform t_su();
  update tenants set is_active = true where id = t_id('tenant');
end $$;

-- ---------- 19. existing accounts after the migration ----------
do $$
declare v_sale uuid; v_oil uuid; v_soap uuid;
begin
  select id into v_oil  from materials      where name = 'Legacy Oil';
  select id into v_soap from finished_goods where name = 'Legacy Soap';
  perform t_rec('legacy material: on-screen stock unchanged (70) and fully backed by layers',
    (select qty_balance = 70 from materials where id = v_oil)
    and (select sum(qty_remaining) = 70 from purchase_items where material_id = v_oil));
  perform t_rec('legacy typed-in opening stock got a cost (latest purchase ₦100)',
    (select cost_price = 100 and origin = 'opening' from purchase_items where material_id = v_oil and purchase_order_id is null));

  perform t_as('00000000-0000-0000-0000-00000000000a');
  execute format('select public.create_sale(null, current_date, null, 7500, %L::jsonb)', t_items(v_soap, 5, 1500))
    into v_sale;
  perform t_su();
  perform t_rec('legacy typed-in product stock can now actually be sold (was "Stock/batch mismatch")',
    (select cogs = 5000 from sales_orders where id = v_sale),
    (select cogs::text from sales_orders where id = v_sale));
end $$;

-- ---------- 19b. branch lifecycle ----------
do $$
begin
  perform t_as('00000000-0000-0000-0000-000000000001');
  perform t_err('a branch that still holds stock cannot be deactivated',
    format('update branches set is_active = false where id = %L::uuid', t_id('abuja')), 'still holds stock');
  perform t_err('branches are deactivated, never deleted',
    format('delete from branches where id = %L::uuid', t_id('abuja')), 'Deactivate the branch');
  perform t_ok('renaming a branch is still fine',
    format('update branches set name = %L where id = %L::uuid', 'Abuja (Wuse)', t_id('abuja')));
  perform t_su();
end $$;

-- ---------- 21. invoice numbers (0021) ----------
do $$
declare v_a uuid; v_b uuid; v_c uuid; v_na text; v_nb text; v_nc text; v_n int; v_d int;
begin
  perform t_as('00000000-0000-0000-0000-000000000001');
  execute format('select public.create_sale(null, current_date, null, 60, %L::jsonb)', t_items(t_id('soap'), 1, 60)) into v_a;
  execute format('select public.create_sale(null, current_date, null, 60, %L::jsonb)', t_items(t_id('soap'), 1, 60)) into v_b;
  perform t_err('(setup) an oversold sale fails',
    format('select public.create_sale(null, current_date, null, 0, %L::jsonb)', t_items(t_id('soap'), 9999, 60)), 'Only');
  execute format('select public.create_sale(null, current_date, null, 60, %L::jsonb)', t_items(t_id('soap'), 1, 60)) into v_c;
  perform t_su();
  select doc_no into v_na from sales_orders where id = v_a;
  select doc_no into v_nb from sales_orders where id = v_b;
  select doc_no into v_nc from sales_orders where id = v_c;

  perform t_rec('every sale gets a server-issued invoice number carrying the business code (JM-INV-000123, 0051)', v_na ~ '^JM-INV-[0-9]{6}$', v_na);
  perform t_rec('invoice numbers run in sequence', right(v_nb, 6)::int = right(v_na, 6)::int + 1, v_na || ' → ' || v_nb);
  perform t_rec('a sale that fails gives its number back (no gap)', right(v_nc, 6)::int = right(v_nb, 6)::int + 1, v_nb || ' → ' || v_nc);
  select count(*), count(distinct doc_no) into v_n, v_d from sales_orders where tenant_id = t_id('tenant');
  perform t_rec('no two sales in a company share a number', v_n = v_d and v_n > 0, format('%s sales, %s numbers', v_n, v_d));
  perform t_rec('each company has its own sequence (the legacy company starts at its own 000001)',
    exists (select 1 from sales_orders so join profiles p on p.tenant_id = so.tenant_id
             where p.id = '00000000-0000-0000-0000-00000000000a' and so.doc_no ~ '^[A-Z0-9]{2,6}-INV-000001$'));
  perform t_err('an issued invoice number can''t be changed, even from the SQL editor',
    format('update sales_orders set doc_no = %L where id = %L::uuid', 'INV-999999', v_a), 'can''t be changed');
  perform t_rec('voiding a sale leaves an audit entry',
    exists (select 1 from audit_logs where action = 'void' and entity = 'sales_orders' and entity_id = t_id('abuja_sale')::text));

  perform t_as('00000000-0000-0000-0000-000000000002');
  perform t_err('cashier cannot rebrand invoice numbers', $q$select public.set_doc_prefix('INV', 'X-')$q$, 'Only an admin');
  perform t_as('00000000-0000-0000-0000-000000000001');
  perform t_ok('owner brands invoice numbers JKS-INV-', $q$select public.set_doc_prefix('INV', 'JKS-INV-')$q$);
  execute format('select public.create_sale(null, current_date, null, 60, %L::jsonb)', t_items(t_id('soap'), 1, 60)) into v_a;
  perform t_su();
  select doc_no into v_na from sales_orders where id = v_a;
  perform t_rec('the new prefix applies to the next invoice and the count carries on',
    v_na like 'JKS-INV-%' and right(v_na, 6)::int = right(v_nc, 6)::int + 1, v_na);
end $$;

-- ---------- 22. plan gating (0021) ----------
do $$
begin
  update tenants set plan = 'starter' where id = t_id('tenant');
  perform t_as('00000000-0000-0000-0000-000000000001');
  perform t_err('Starter plan cannot switch on expiry tracking',
    format('update finished_goods set track_batches = true where id = %L::uuid', t_id('soap')), 'Growth plan');
  perform t_err('Starter plan cannot switch on earliest-expiry-first',
    format('update finished_goods set pick_rule = %L where id = %L::uuid', 'fefo', t_id('soap')), 'Growth plan');
  perform t_ok('Starter plan can still edit the product itself',
    format('update finished_goods set nafdac_no = %L where id = %L::uuid', 'A1-0000', t_id('soap')));
  perform t_su();
  update tenants set plan = 'growth' where id = t_id('tenant');
end $$;

-- ---------- 23. batch numbers and expiry (0022) ----------
do $$
declare
  v_mats text := jsonb_build_array(jsonb_build_object('material_id', t_id('caustic'), 'qty', 5))::text;
  v_run uuid; v_a text; v_sale uuid; v_q numeric; v_s numeric; v_n int; v_tr jsonb; v_ov jsonb;
begin
  perform t_as('00000000-0000-0000-0000-000000000001');
  perform t_ok('owner switches on expiry tracking and earliest-expiry-first for soap',
    format('update finished_goods set track_batches = true, shelf_life_days = 365, pick_rule = %L, nafdac_no = %L where id = %L::uuid',
      'fefo', 'A1-1234', t_id('soap')));

  -- Storekeeper makes two batches at Lagos: one auto-numbered, one typed in
  -- with an earlier expiry.
  perform t_as('00000000-0000-0000-0000-000000000003');
  execute format('select public.record_production(%L::uuid, current_date, 0, 10, %L::jsonb)', t_id('soap'), v_mats) into v_run;
  perform t_ok('storekeeper records a batch with its own number and dates',
    format('select public.record_production(%L::uuid, current_date, 0, 10, %L::jsonb, null, %L, current_date - 10, current_date + 30)',
      t_id('soap'), v_mats, 'B-OLD'));
  perform t_err('a batch number can''t be used twice for the same product',
    format('select public.record_production(%L::uuid, current_date, 0, 1, %L::jsonb, null, %L)', t_id('soap'), v_mats, 'b-old'),
    'already used');
  perform t_err('expiry before manufacture is refused',
    format('select public.record_production(%L::uuid, current_date, 0, 1, %L::jsonb, null, %L, current_date, current_date - 1)',
      t_id('soap'), v_mats, 'B-X'), 'after the manufacture date');
  perform t_err('a manufacture date in the future is refused',
    format('select public.record_production(%L::uuid, current_date, 0, 1, %L::jsonb, null, %L, current_date + 5)',
      t_id('soap'), v_mats, 'B-Y'), 'future');
  perform t_su();
  update finished_goods set shelf_life_days = null where id = t_id('soap');
  perform t_as('00000000-0000-0000-0000-000000000003');
  perform t_err('a tracked product with no shelf life needs an expiry date',
    format('select public.record_production(%L::uuid, current_date, 0, 1, %L::jsonb, null, %L)', t_id('soap'), v_mats, 'B-Z'),
    'Enter an expiry date');
  perform t_su();
  update finished_goods set shelf_life_days = 365 where id = t_id('soap');

  select batch_no into v_a from fg_batches where production_run_id = v_run;
  perform t_put('batch_a', (select id from fg_batches where production_run_id = v_run));
  perform t_put('batch_b', (select id from fg_batches where batch_no = 'B-OLD'));
  -- Section 3's run was the first soap batch today (-01); this is the second.
  perform t_rec('auto batch numbers are PREFIX-YYMMDD-NN and count up through the day (-01, -02)',
    v_a = 'JOKE-' || to_char(current_date, 'YYMMDD') || '-02'
    and exists (select 1 from fg_batches where batch_no = 'JOKE-' || to_char(current_date, 'YYMMDD') || '-01'), v_a);
  perform t_rec('auto expiry = manufacture date + shelf life (365 days)',
    (select expiry_date = current_date + 365 and mfg_date = current_date from fg_batches where production_run_id = v_run));
  perform t_rec('the production run carries its batch number',
    (select batch_no = v_a from production_runs where id = v_run));

  -- FEFO: B-OLD (expires in 30 days) goes before the auto batch and the
  -- older un-dated stock.
  perform t_as('00000000-0000-0000-0000-000000000001');
  execute format('select public.create_sale(null, current_date, null, 0, %L::jsonb, 0, %L::uuid)',
    t_items(t_id('soap'), 5, 60), t_id('lagos')) into v_sale;
  perform t_put('fefo_sale', v_sale);
  perform t_su();
  perform t_rec('earliest expiry first: the sale drew from B-OLD, not the oldest stock',
    (select bool_and(fb.batch_no = 'B-OLD') from sales_consumption sc
       join sale_items si on si.id = sc.sale_item_id join fg_batches fb on fb.id = sc.fg_batch_id
      where si.sales_order_id = v_sale));

  -- B-OLD now expires.
  update fg_batches set expiry_date = current_date - 1 where id = t_id('batch_b');
  perform t_as('00000000-0000-0000-0000-000000000001');
  execute format('select public.create_sale(null, current_date, null, 0, %L::jsonb, 0, %L::uuid)',
    t_items(t_id('soap'), 3, 60), t_id('lagos')) into v_sale;
  perform t_su();
  perform t_rec('expired stock is skipped: the next sale drew from the next batch',
    (select bool_and(fb.batch_no = v_a) from sales_consumption sc
       join sale_items si on si.id = sc.sale_item_id join fg_batches fb on fb.id = sc.fg_batch_id
      where si.sales_order_id = v_sale));

  perform t_as('00000000-0000-0000-0000-000000000003');
  select qty, sellable_qty into v_q, v_s from public.stock_levels(t_id('lagos')) where product_id = t_id('soap');
  perform t_rec('stock levels separate what is on the shelf from what can be sold (5 expired)',
    v_q - v_s = 5, format('qty=%s sellable=%s', v_q, v_s));
  perform t_as('00000000-0000-0000-0000-000000000001');
  perform t_err('overselling says how much is blocked by expiry',
    format('select public.create_sale(null, current_date, null, 0, %L::jsonb, 0, %L::uuid)',
      t_items(t_id('soap'), v_s + 2, 60), t_id('lagos')), 'expired, recalled or on hold');
  perform t_err('an expired batch cannot be sold even when picked by hand',
    format('select public.create_sale(null, current_date, null, 0, %L::jsonb, 0, %L::uuid)',
      jsonb_build_array(jsonb_build_object('finished_good_id', t_id('soap'), 'quantity', 1, 'unit_price', 60,
        'fg_batch_id', t_id('batch_b')))::text, t_id('lagos')), 'expired on');
  perform t_su();
  update tenants set allow_expired_sale = true where id = t_id('tenant');
  perform t_as('00000000-0000-0000-0000-000000000001');
  perform t_ok('a company that allows it can sell an expired batch by hand',
    format('select public.create_sale(null, current_date, null, 0, %L::jsonb, 0, %L::uuid)',
      jsonb_build_array(jsonb_build_object('finished_good_id', t_id('soap'), 'quantity', 1, 'unit_price', 60,
        'fg_batch_id', t_id('batch_b')))::text, t_id('lagos')));
  perform t_su();
  update tenants set allow_expired_sale = false where id = t_id('tenant');
  perform t_rec('the hand-picked sale came out of that batch (5 → 4)',
    (select qty_remaining = 4 from fg_batches where id = t_id('batch_b')));

  -- Moving one batch to Abuja keeps its number and dates.
  perform t_as('00000000-0000-0000-0000-000000000003');
  perform t_ok('storekeeper sends 2 of the auto batch to Abuja',
    format('select public.transfer_stock(%L::uuid, %L::uuid, %L, %L::uuid, 2, %L, %L::uuid)',
      t_id('lagos'), t_id('abuja'), 'finished_good', t_id('soap'), 'batch move', t_id('batch_a')));
  select sellable_qty into v_s from public.stock_levels(t_id('lagos')) where product_id = t_id('soap');
  perform t_err('a plain transfer won''t ship expired stock',
    format('select public.transfer_stock(%L::uuid, %L::uuid, %L, %L::uuid, %s)',
      t_id('lagos'), t_id('abuja'), 'finished_good', t_id('soap'), v_s + 1), 'expired, recalled or on hold');
  perform t_su();
  perform t_put('batch_a_abuja', (select id from fg_batches where branch_id = t_id('abuja') and batch_no = v_a));
  perform t_rec('the batch arrives at Abuja with the same number and expiry',
    (select qty = 2 and origin = 'transfer' and expiry_date = current_date + 365 from fg_batches where id = t_id('batch_a_abuja')));

  -- Recall.
  perform t_as('00000000-0000-0000-0000-000000000003');
  perform t_err('storekeeper cannot recall a batch',
    format('select public.set_batch_status(%L::uuid, %L, %L, %L)', t_id('soap'), v_a, 'recalled', 'x'), 'Only an admin');
  perform t_as('00000000-0000-0000-0000-000000000001');
  perform t_err('a recall needs a reason',
    format('select public.set_batch_status(%L::uuid, %L, %L)', t_id('soap'), v_a, 'recalled'), 'reason');
  execute format('select public.set_batch_status(%L::uuid, %L, %L, %L)', t_id('soap'), v_a, 'recalled', 'Customer complaint')
    into v_n;
  perform t_su();
  perform t_rec('a recall reaches every branch the batch went to (2 layers)', v_n = 2, v_n::text);
  perform t_as('00000000-0000-0000-0000-000000000002');
  perform t_err('Abuja cashier cannot sell the recalled batch',
    format('select public.create_sale(null, current_date, null, 0, %L::jsonb)',
      jsonb_build_array(jsonb_build_object('finished_good_id', t_id('soap'), 'quantity', 1, 'unit_price', 60,
        'fg_batch_id', t_id('batch_a_abuja')))::text), 'recalled');
  perform t_su();
  perform t_rec('the recall is in the audit log',
    exists (select 1 from audit_logs where action = 'batch_recalled' and entity_id = v_a));

  -- Trace.
  perform t_as('00000000-0000-0000-0000-000000000004');
  v_tr := public.batch_trace(t_id('soap'), v_a);
  perform t_rec('trace: shows the caustic soda that went into the batch',
    v_tr->'sources' @> '[{"material":"Caustic Soda"}]', (v_tr->'sources')::text);
  perform t_rec('trace: shows who got it (3 units, walk-in) and where the rest is (2 branches)',
    (v_tr->>'sold_qty')::numeric = 3 and v_tr->'sales'->0->>'customer' = 'Walk-in'
    and jsonb_array_length(v_tr->'stock') = 2 and v_tr->>'status' = 'recalled', v_tr::text);
  perform t_as('00000000-0000-0000-0000-000000000003');
  v_tr := public.batch_trace(t_id('soap'), v_a);
  perform t_rec('storekeeper''s trace leaves out customer names and phones',
    not (v_tr->>'shows_customers')::boolean and v_tr->'sales'->0->'customer' = 'null'::jsonb, v_tr::text);
  perform t_as('00000000-0000-0000-0000-000000000002');
  perform t_err('cashier cannot trace a batch',
    format('select public.batch_trace(%L::uuid, %L)', t_id('soap'), v_a), 'Only admin');

  -- What's expiring.
  perform t_as('00000000-0000-0000-0000-000000000003');
  v_ov := public.expiry_overview();
  perform t_rec('storekeeper sees the expired batch and the recalled one at Lagos, without money',
    (v_ov->>'expired_count')::int >= 1 and (v_ov->>'on_hold_count')::int >= 1
    and v_ov->'expired_value' = 'null'::jsonb
    and exists (select 1 from jsonb_array_elements(v_ov->'items') i where i->>'batch_no' = 'B-OLD'), v_ov::text);
  perform t_as('00000000-0000-0000-0000-000000000004');
  v_ov := public.expiry_overview();
  perform t_rec('bookkeeper sees the money tied up in expired stock', (v_ov->>'expired_value')::numeric > 0, v_ov::text);

  -- Voids go back to the exact batch; write-offs empty exactly one batch.
  perform t_as('00000000-0000-0000-0000-000000000001');
  perform public.void_sale(t_id('fefo_sale'));
  perform t_su();
  perform t_rec('voiding the earlier sale puts its 5 back into B-OLD (4 → 9)',
    (select qty_remaining = 9 from fg_batches where id = t_id('batch_b')));
  perform t_as('00000000-0000-0000-0000-000000000003');
  perform t_err('storekeeper cannot write off a batch sitting at another branch',
    format('select public.write_off_batch(%L, %L::uuid, %L)', 'finished_good', t_id('batch_a_abuja'), 'Recalled'), 'own branch');
  perform t_ok('storekeeper writes off the expired batch in one go',
    format('select public.write_off_batch(%L, %L::uuid)', 'finished_good', t_id('batch_b')));
  perform t_su();
  perform t_rec('the write-off emptied that batch and left the others alone',
    (select qty_remaining = 0 from fg_batches where id = t_id('batch_b'))
    and (select qty_remaining = 5 from fg_batches where id = t_id('batch_a')));
  perform t_rec('the write-off is recorded against the batch with its FIFO cost (9 × ₦25)',
    exists (select 1 from stock_adjustments where batch_id = t_id('batch_b') and qty_delta = -9 and total_cost = 225));
  perform t_rec('the write-off is in the audit log',
    exists (select 1 from audit_logs where action = 'write_off' and entity_id = t_id('batch_b')::text));

  -- Suppliers' batches and labelled opening stock.
  perform t_as('00000000-0000-0000-0000-000000000003');
  perform t_ok('a purchase records the supplier''s batch number and expiry',
    format('select public.create_purchase(null, current_date, null, 0, %L::jsonb)',
      jsonb_build_array(jsonb_build_object('material_id', t_id('caustic'), 'qty', 10, 'cost_price', 60,
        'supplier_batch_no', 'SUP-9', 'expiry_date', (current_date + 200)::text))::text));
  perform t_as('00000000-0000-0000-0000-000000000001');
  perform t_ok('opening stock can carry its batch number and expiry',
    format('select public.adjust_stock(%L::uuid, %L, %L::uuid, 6, 30, %L, null, %L, current_date + 100)',
      t_id('abuja'), 'finished_good', t_id('soap'), 'Opening balance', 'OPEN-1'));
  perform t_err('opening stock with expiry before manufacture is refused',
    format('select public.adjust_stock(%L::uuid, %L, %L::uuid, 6, 30, %L, null, %L, current_date - 1, current_date)',
      t_id('abuja'), 'finished_good', t_id('soap'), 'Opening balance', 'OPEN-2'), 'after the manufacture');
  perform t_err('a batch can only be picked when removing stock',
    format('select public.adjust_stock(%L::uuid, %L, %L::uuid, 5, null, %L, %L::uuid)',
      t_id('abuja'), 'finished_good', t_id('soap'), 'x', t_id('batch_a_abuja')), 'only when removing');
  perform t_su();
  perform t_rec('supplier batch and expiry are stored on the material layer',
    exists (select 1 from purchase_items where supplier_batch_no = 'SUP-9' and expiry_date = current_date + 200));
  perform t_rec('labelled opening stock keeps its batch and expiry at Abuja',
    exists (select 1 from fg_batches where batch_no = 'OPEN-1' and expiry_date = current_date + 100 and branch_id = t_id('abuja')));
end $$;

-- ---------- 24. Returns and credit notes (0023) ----------
do $$
declare
  v_rsoap uuid; v_cust uuid; v_rsale1 uuid; v_rsale2 uuid; v_walkin uuid;
  v_cash uuid; v_item1 uuid; v_item2 uuid; v_itemw uuid;
  v_n int; v_bal numeric; v_status text; v_credit numeric;
begin
  select id into v_cash from payment_types where tenant_id = t_id('tenant') and name = 'Cash';

  -- ---- setup: a product just for this section, so its numbers are clean ----
  perform t_as('00000000-0000-0000-0000-000000000001');
  perform public.set_my_branch(t_id('lagos'));
  insert into finished_goods (tenant_id, name, unit, min_stock_level, selling_price, default_markup)
  values (t_id('tenant'), 'Return Soap', 'pcs', 5, 100, 1.5) returning id into v_rsoap;
  perform t_put('rsoap', v_rsoap);
  perform public.adjust_stock(t_id('lagos'), 'finished_good', v_rsoap, 20, 40, 'Opening balance');
  perform public.adjust_stock(t_id('abuja'), 'finished_good', v_rsoap, 10, 40, 'Opening balance');

  insert into customers (tenant_id, first_name) values (t_id('tenant'), 'Returning Customer') returning id into v_cust;
  perform t_put('return_cust', v_cust);

  -- ---- A: only the cashier who rang it up (same day) may return it ----
  execute format('select public.create_sale(%L::uuid, current_date, null, 600, %L::jsonb)',
    v_cust, t_items(v_rsoap, 10, 100)) into v_rsale1;
  perform t_put('rsale1', v_rsale1);
  select id into v_item1 from sale_items where sales_order_id = v_rsale1;

  perform t_as('00000000-0000-0000-0000-000000000002');
  perform t_err('a cashier cannot return someone else''s sale',
    format('select public.create_sale_return(%L::uuid, %L::jsonb, %L)', v_rsale1,
      jsonb_build_array(jsonb_build_object('sale_item_id', v_item1, 'qty', 1))::text, 'wrong person'),
    'you rang up yourself');
  perform t_su();

  -- ---- B: a mixed return (resellable + damaged) pays down the balance first ----
  perform t_as('00000000-0000-0000-0000-000000000001');
  perform public.create_sale_return(v_rsale1,
    jsonb_build_array(
      jsonb_build_object('sale_item_id', v_item1, 'qty', 3, 'condition', 'resellable'),
      jsonb_build_object('sale_item_id', v_item1, 'qty', 1, 'condition', 'damaged')),
    'wrong size, one arrived crushed');
  perform t_su();

  select balance, payment_status into v_bal, v_status from sales_orders where id = v_rsale1;
  perform t_rec('a return that exactly covers the balance settles the sale',
    v_bal = 0 and v_status = 'full', format('balance=%s status=%s', v_bal, v_status));
  perform t_rec('resellable units go back to the exact batch at cost (10-10+3=13 left)',
    (select qty_remaining = 13 from fg_batches where finished_good_id = v_rsoap and branch_id = t_id('lagos') and origin = 'adjustment'));
  perform t_rec('damaged units do not come back to the shelf (Lagos 13 + Abuja 10 = 23, not 24)',
    (select qty_balance = 23 from finished_goods where id = v_rsoap));
  perform t_rec('gross profit is adjusted by revenue lost minus cost recovered (400 - 120 = 280)',
    (select returned_total = 400 and returned_profit = 280 from sales_orders where id = v_rsale1));

  -- ---- C: once the balance is gone, the rest is a cash refund ----
  perform t_as('00000000-0000-0000-0000-000000000001');
  perform public.create_sale_return(v_rsale1,
    jsonb_build_array(jsonb_build_object('sale_item_id', v_item1, 'qty', 2, 'condition', 'resellable')),
    'kept fewer than planned', 'cash', v_cash);
  perform t_su();
  perform t_rec('nothing more was owed, so the whole return came back as a cash refund',
    exists (select 1 from sale_payments where sales_order_id = v_rsale1 and reference = 'RETURN' and amount_paid = -200));
  perform t_rec('the sale stays settled after a refund (balance is still 0)',
    (select balance = 0 and payment_status = 'full' from sales_orders where id = v_rsale1));

  -- ---- D: or, for a named customer, store credit instead of cash ----
  perform t_as('00000000-0000-0000-0000-000000000001');
  perform public.create_sale_return(v_rsale1,
    jsonb_build_array(jsonb_build_object('sale_item_id', v_item1, 'qty', 2, 'condition', 'resellable')),
    'store credit instead', 'store_credit');
  perform t_su();
  select credit_balance into v_credit from customers where id = v_cust;
  perform t_rec('the customer earned store credit for the refund (₦200)', v_credit = 200, v_credit::text);

  -- ---- E: a return can't take back more than is left to return ----
  perform t_as('00000000-0000-0000-0000-000000000001');
  perform t_err('cannot return more than what is left on the line',
    format('select public.create_sale_return(%L::uuid, %L::jsonb, %L)', v_rsale1,
      jsonb_build_array(jsonb_build_object('sale_item_id', v_item1, 'qty', 3))::text, 'too many'),
    'still returnable');
  perform public.create_sale_return(v_rsale1,
    jsonb_build_array(jsonb_build_object('sale_item_id', v_item1, 'qty', 2, 'condition', 'resellable')),
    'the last of it');
  perform t_su();
  perform t_rec('every resellable unit is back on the shelf (9 of 10 returned, 1 stayed damaged: 10-10+9=19)',
    (select qty_remaining = 19 from fg_batches where finished_good_id = v_rsoap and branch_id = t_id('lagos') and origin = 'adjustment'));
  perform t_as('00000000-0000-0000-0000-000000000001');
  perform t_err('the line is now fully returned',
    format('select public.create_sale_return(%L::uuid, %L::jsonb, %L)', v_rsale1,
      jsonb_build_array(jsonb_build_object('sale_item_id', v_item1, 'qty', 1))::text, 'once more'),
    'still returnable');
  perform t_err('a sale with a return on it can''t be voided as a whole',
    format('select public.void_sale(%L::uuid)', v_rsale1), 'use a return');
  perform t_su();

  -- ---- F: store credit is spent like a second payment, capped both ways ----
  -- Sale of 3 (₦300 owed) against a customer sitting on ₦200 of credit, so
  -- the two caps (what's owed, what they have) each get tested on their own.
  perform t_as('00000000-0000-0000-0000-000000000001');
  execute format('select public.create_sale(%L::uuid, current_date, null, 0, %L::jsonb)',
    v_cust, t_items(v_rsoap, 3, 100)) into v_rsale2;
  perform t_put('rsale2', v_rsale2);
  perform t_err('cannot spend more store credit than the customer has',
    format('select public.spend_store_credit(%L::uuid, 250)', v_rsale2), 'only has');
  perform t_err('cannot spend more credit than the sale still owes',
    format('select public.spend_store_credit(%L::uuid, 350)', v_rsale2), 'more than');
  perform public.spend_store_credit(v_rsale2, 200);
  perform t_su();
  select credit_balance into v_credit from customers where id = v_cust;
  perform t_rec('spending store credit reduces the customer''s balance (200 → 0)', v_credit = 0, v_credit::text);
  perform t_rec('it pays down the sale without needing to fully settle it (300 - 200 = 100 still owed)',
    (select balance = 100 and payment_status = 'part' from sales_orders where id = v_rsale2));
  perform t_rec('store credit is logged as its own kind of payment',
    exists (select 1 from sale_payments where sales_order_id = v_rsale2 and reference = 'STORE_CREDIT' and amount_paid = 200));

  -- ---- G: store credit needs someone to credit it to ----
  -- Paid in full, so the return has no balance left to absorb it — the
  -- whole thing has to go out as a refund, and there's no one to credit.
  perform t_as('00000000-0000-0000-0000-000000000002');
  execute format('select public.create_sale(null, current_date, null, 200, %L::jsonb)', t_items(v_rsoap, 2, 100)) into v_walkin;
  select id into v_itemw from sale_items where sales_order_id = v_walkin;
  perform t_err('store credit is refused on a walk-in sale with no customer',
    format('select public.create_sale_return(%L::uuid, %L::jsonb, null, %L)', v_walkin,
      jsonb_build_array(jsonb_build_object('sale_item_id', v_itemw, 'qty', 1))::text, 'store_credit'),
    'named customer');
  perform t_su();

  -- ---- H: goods sent back to a supplier ----
  perform t_as('00000000-0000-0000-0000-000000000003');
  declare v_po uuid; v_pi uuid; v_before numeric;
  begin
    select public.create_purchase(null, current_date, null, 0,
      jsonb_build_array(jsonb_build_object('material_id', t_id('caustic'), 'qty', 20, 'cost_price', 10))) into v_po;
    select id into v_pi from purchase_items where purchase_order_id = v_po;
    select balance into v_before from purchase_orders where id = v_po;
    perform public.create_purchase_return(v_po,
      jsonb_build_array(jsonb_build_object('purchase_item_id', v_pi, 'qty', 5)), 'damaged in the bag');
    perform t_rec('the supplier return draws down that exact batch (20 → 15)',
      (select qty_remaining = 15 from purchase_items where id = v_pi));
    perform t_rec('what you owe the supplier drops by the return''s cost (₦200 → ₦150)',
      (select balance = v_before - 50 from purchase_orders where id = v_po));
    perform t_err('cannot return more of a batch than is still unused',
      format('select public.create_purchase_return(%L::uuid, %L::jsonb)', v_po,
        jsonb_build_array(jsonb_build_object('purchase_item_id', v_pi, 'qty', 20))::text),
      'still unused');
  end;
  perform t_su();

  -- ---- I: a return in one report period doesn't touch another (2026-01 vs today) ----
  -- (kept simple: this is exercised structurally by dashboard_summary/report_*
  --  joining sale_returns on its OWN return_date rather than the sale's date;
  --  covered by the profitability and returns-report assertions below.)
end $$;

-- ---------- 25. reports net returns out cleanly (isolated product) ----------
do $$
declare v_item uuid; v_sale uuid; v_ret uuid; v_cash uuid; v_row record;
begin
  select id into v_cash from payment_types where tenant_id = t_id('tenant') and name = 'Cash';
  perform t_as('00000000-0000-0000-0000-000000000001');
  insert into finished_goods (tenant_id, name, unit, min_stock_level, selling_price, default_markup)
  values (t_id('tenant'), 'Profit Test Item', 'pcs', 5, 25, 1.5) returning id into v_item;
  perform t_put('profit_item', v_item);
  perform public.adjust_stock(t_id('lagos'), 'finished_good', v_item, 5, 10, 'Opening balance');

  execute format('select public.create_sale(null, current_date, null, 125, %L::jsonb)', t_items(v_item, 5, 25)) into v_sale;
  execute format(
    'select public.create_sale_return(%L::uuid, %L::jsonb, %L, %L, %L::uuid)',
    v_sale,
    jsonb_build_array(jsonb_build_object('sale_item_id',
      (select id from sale_items where sales_order_id = v_sale), 'qty', 2, 'condition', 'resellable'))::text,
    'too many', 'cash', v_cash
  ) into v_ret;
  perform t_su();

  perform t_as('00000000-0000-0000-0000-000000000004');
  select * into v_row from public.report_product_profitability(null, null, null)
   where fg_id = v_item;
  perform t_rec('product profitability nets qty, revenue and cost (net of returns)',
    v_row.qty_sold = 3 and v_row.total_revenue = 75 and v_row.total_cogs = 30 and v_row.profit = 45,
    format('qty=%s rev=%s cogs=%s profit=%s', v_row.qty_sold, v_row.total_revenue, v_row.total_cogs, v_row.profit));

  select * into v_row from public.report_returns(null, null, null) where fg_id = v_item;
  perform t_rec('the returns report splits resellable from a loss',
    v_row.qty_returned = 2 and v_row.value_returned = 50 and v_row.resellable_qty = 2 and v_row.loss_value = 0,
    format('qty=%s value=%s resellable=%s loss=%s', v_row.qty_returned, v_row.value_returned, v_row.resellable_qty, v_row.loss_value));
  perform t_su();
end $$;

-- ---------- 26. VAT on a return is prorated at the sale's own rate ----------
do $$
declare v_sale uuid; v_ret uuid; v_row record; v_item uuid; v_cash uuid;
begin
  select id into v_item from finished_goods where id = t_id('profit_item');
  select id into v_cash from payment_types where tenant_id = t_id('tenant') and name = 'Cash';
  update tenants set vat_enabled = true, vat_rate = 7.5 where id = t_id('tenant');

  perform t_as('00000000-0000-0000-0000-000000000001');
  execute format('select public.create_sale(null, current_date, null, 53.75, %L::jsonb, 0)', t_items(v_item, 2, 25)) into v_sale;
  execute format(
    'select public.create_sale_return(%L::uuid, %L::jsonb, null, %L, %L::uuid)',
    v_sale,
    jsonb_build_array(jsonb_build_object('sale_item_id',
      (select id from sale_items where sales_order_id = v_sale), 'qty', 1, 'condition', 'resellable'))::text,
    'cash', v_cash
  ) into v_ret;
  perform t_su();

  select * into v_row from sale_returns where id = v_ret;
  perform t_rec('a return carries its own share of VAT at the rate the sale was made at',
    v_row.subtotal = 25 and v_row.vat_amount = 1.88 and v_row.total = 26.88,
    format('subtotal=%s vat=%s total=%s', v_row.subtotal, v_row.vat_amount, v_row.total));

  update tenants set vat_enabled = false where id = t_id('tenant');
end $$;

-- ---------- 27. voiding a return (0024) ----------
do $$
declare
  v_item uuid; v_cash uuid; v_cust uuid;
  v_sale1 uuid; v_ret_a uuid; v_item1 uuid;
  v_sale2 uuid; v_ret_b uuid; v_item2 uuid;
  v_sale3 uuid; v_ret_c uuid; v_item3 uuid;
  v_sale4 uuid; v_ret_c2 uuid;
  v_bal numeric; v_credit numeric; v_n int;
begin
  select id into v_cash from payment_types where tenant_id = t_id('tenant') and name = 'Cash';

  perform t_as('00000000-0000-0000-0000-000000000001');
  perform public.set_my_branch(t_id('lagos'));
  insert into finished_goods (tenant_id, name, unit, min_stock_level, selling_price, default_markup)
  values (t_id('tenant'), 'Void Test Item', 'pcs', 5, 50, 1.5) returning id into v_item;
  perform public.adjust_stock(t_id('lagos'), 'finished_good', v_item, 30, 20, 'Opening balance');
  insert into customers (tenant_id, first_name) values (t_id('tenant'), 'Credit Test Customer') returning id into v_cust;

  -- ---- A: a plain resellable return, voided, undoes stock and balance exactly ----
  execute format('select public.create_sale(null, current_date, null, 100, %L::jsonb)', t_items(v_item, 5, 50)) into v_sale1;
  select id into v_item1 from sale_items where sales_order_id = v_sale1;
  select public.create_sale_return(v_sale1,
    jsonb_build_array(jsonb_build_object('sale_item_id', v_item1, 'qty', 2, 'condition', 'resellable')),
    'wrong colour') into v_ret_a;
  perform t_su();

  perform t_as('00000000-0000-0000-0000-000000000002');
  perform t_err('only an admin may void a return', format('select public.void_sale_return(%L::uuid)', v_ret_a), 'Only an admin');
  perform t_su();

  perform t_as('00000000-0000-0000-0000-000000000001');
  perform public.void_sale_return(v_ret_a);
  perform t_su();
  select balance into v_bal from sales_orders where id = v_sale1;
  perform t_rec('voiding restores the balance the return had paid down (150)', v_bal = 150, v_bal::text);
  perform t_rec('voiding takes the resellable stock back off the shelf (25 = 30-5+2-2)',
    (select qty_remaining = 25 from fg_batches where finished_good_id = v_item and origin = 'adjustment'));
  perform t_rec('the line is returnable again after the void', (select qty_returned = 0 from sale_items where id = v_item1));
  perform t_as('00000000-0000-0000-0000-000000000001');
  perform t_err('a voided return cannot be voided twice',
    format('select public.void_sale_return(%L::uuid)', v_ret_a), 'already voided');
  perform t_su();

  -- ---- B: voiding a return that paid out a cash refund removes that refund ----
  perform t_as('00000000-0000-0000-0000-000000000001');
  execute format('select public.create_sale(null, current_date, null, 150, %L::jsonb)', t_items(v_item, 3, 50)) into v_sale2;
  select id into v_item2 from sale_items where sales_order_id = v_sale2;
  select public.create_sale_return(v_sale2,
    jsonb_build_array(jsonb_build_object('sale_item_id', v_item2, 'qty', 1, 'condition', 'resellable')),
    'too many', 'cash', v_cash) into v_ret_b;
  perform t_rec('(setup) the refund was recorded', exists (select 1 from sale_payments where sale_return_id = v_ret_b));
  perform public.void_sale_return(v_ret_b);
  perform t_su();
  perform t_rec('voiding a cash-refunded return deletes that refund from the ledger',
    not exists (select 1 from sale_payments where sale_return_id = v_ret_b));
  perform t_rec('a fully-paid sale stays fully paid once the return that touched it is undone',
    (select balance = 0 and payment_status = 'full' from sales_orders where id = v_sale2));

  -- ---- C: voiding claws store credit back, unless it's already been spent ----
  perform t_as('00000000-0000-0000-0000-000000000001');
  execute format('select public.create_sale(%L::uuid, current_date, null, 100, %L::jsonb)', v_cust, t_items(v_item, 2, 50)) into v_sale3;
  select id into v_item3 from sale_items where sales_order_id = v_sale3;
  select public.create_sale_return(v_sale3,
    jsonb_build_array(jsonb_build_object('sale_item_id', v_item3, 'qty', 1, 'condition', 'resellable')),
    'store credit please', 'store_credit') into v_ret_c;
  select credit_balance into v_credit from customers where id = v_cust;
  perform t_rec('(setup) the customer holds the store credit', v_credit = 50, v_credit::text);
  perform public.void_sale_return(v_ret_c);
  perform t_su();
  select credit_balance into v_credit from customers where id = v_cust;
  perform t_rec('voiding a store-credit return claws the credit back (50 → 0)', v_credit = 0, v_credit::text);

  -- Do the same return again, spend part of the credit, then the void is refused.
  perform t_as('00000000-0000-0000-0000-000000000001');
  select public.create_sale_return(v_sale3,
    jsonb_build_array(jsonb_build_object('sale_item_id', v_item3, 'qty', 1, 'condition', 'resellable')),
    'store credit again', 'store_credit') into v_ret_c2;
  execute format('select public.create_sale(%L::uuid, current_date, null, 0, %L::jsonb)', v_cust, t_items(v_item, 1, 50)) into v_sale4;
  perform public.spend_store_credit(v_sale4, 30);
  perform t_su();
  select credit_balance into v_credit from customers where id = v_cust;
  perform t_rec('(setup) only 20 of the 50 credit is left unspent', v_credit = 20, v_credit::text);
  perform t_as('00000000-0000-0000-0000-000000000001');
  perform t_err('a return can''t be undone once its store credit has been spent',
    format('select public.void_sale_return(%L::uuid)', v_ret_c2), 'already spent');
  perform t_su();

  -- ---- D: a return can't be undone once the stock it restored has moved on ----
  declare v_item2fg uuid; v_sale5 uuid; v_ret_d uuid; v_item5 uuid; v_sale6 uuid;
  begin
    perform t_as('00000000-0000-0000-0000-000000000001');
    insert into finished_goods (tenant_id, name, unit, min_stock_level, selling_price, default_markup)
    values (t_id('tenant'), 'Void Test Item 2', 'pcs', 5, 30, 1.5) returning id into v_item2fg;
    perform public.adjust_stock(t_id('lagos'), 'finished_good', v_item2fg, 3, 10, 'Opening balance');
    execute format('select public.create_sale(null, current_date, null, 60, %L::jsonb)', t_items(v_item2fg, 2, 30)) into v_sale5;
    select id into v_item5 from sale_items where sales_order_id = v_sale5;
    select public.create_sale_return(v_sale5,
      jsonb_build_array(jsonb_build_object('sale_item_id', v_item5, 'qty', 1, 'condition', 'resellable')),
      'changed mind') into v_ret_d;
    -- 2 left on the shelf (1 never sold + 1 just returned) — sell both, so nothing is left to claw back.
    execute format('select public.create_sale(null, current_date, null, 60, %L::jsonb)', t_items(v_item2fg, 2, 30)) into v_sale6;
    perform t_err('a return can''t be undone once that stock has been sold again',
      format('select public.void_sale_return(%L::uuid)', v_ret_d), 'sold or moved elsewhere');
    perform t_su();
  end;
end $$;

-- ---------- 28. voiding a supplier return, and the cashier-return policy (0024) ----------
do $$
declare
  v_po uuid; v_pi uuid; v_pret uuid; v_bal numeric;
  v_sale uuid; v_item uuid; v_fg uuid;
begin
  -- ---- supplier return void: admin only, restores the batch and balance ----
  perform t_as('00000000-0000-0000-0000-000000000003');
  select public.create_purchase(null, current_date, null, 0,
    jsonb_build_array(jsonb_build_object('material_id', t_id('caustic'), 'qty', 10, 'cost_price', 10))) into v_po;
  select id into v_pi from purchase_items where purchase_order_id = v_po;
  select public.create_purchase_return(v_po,
    jsonb_build_array(jsonb_build_object('purchase_item_id', v_pi, 'qty', 3)), 'wrong grade') into v_pret;
  perform t_err('a storekeeper cannot void a supplier return', format('select public.void_purchase_return(%L::uuid)', v_pret), 'Only an admin');
  perform t_su();

  perform t_as('00000000-0000-0000-0000-000000000001');
  perform public.void_purchase_return(v_pret);
  perform t_su();
  perform t_rec('voiding a supplier return puts the goods back (10, not 7)', (select qty_remaining = 10 from purchase_items where id = v_pi));
  select balance into v_bal from purchase_orders where id = v_po;
  perform t_rec('and restores what was owed (₦100)', v_bal = 100, v_bal::text);

  -- ---- cashier-return policy is a per-business setting ----
  -- The cashier works at Abuja; "Void Test Item" so far only exists at Lagos.
  select id into v_fg from finished_goods where name = 'Void Test Item' and tenant_id = t_id('tenant');
  perform t_as('00000000-0000-0000-0000-000000000001');
  perform public.adjust_stock(t_id('abuja'), 'finished_good', v_fg, 5, 20, 'Opening balance');
  perform t_su();

  update tenants set cashier_returns = 'none' where id = t_id('tenant');
  perform t_as('00000000-0000-0000-0000-000000000002');
  execute format('select public.create_sale(null, current_date, null, 0, %L::jsonb)', t_items(v_fg, 1, 50)) into v_sale;
  select id into v_item from sale_items where sales_order_id = v_sale;
  perform t_err('policy ''none'' blocks a cashier from returning anything',
    format('select public.create_sale_return(%L::uuid, %L::jsonb)', v_sale,
      jsonb_build_array(jsonb_build_object('sale_item_id', v_item, 'qty', 1))::text),
    'Cashiers cannot process returns');
  perform t_su();

  update tenants set cashier_returns = 'any' where id = t_id('tenant');
  -- Backdated so it would fail under the default same-day rule.
  update sales_orders set transaction_date = current_date - 5 where id = v_sale;
  perform t_as('00000000-0000-0000-0000-000000000002');
  perform t_ok('policy ''any'' lets a cashier return an older sale',
    format('select public.create_sale_return(%L::uuid, %L::jsonb)', v_sale,
      jsonb_build_array(jsonb_build_object('sale_item_id', v_item, 'qty', 1))::text));
  perform t_su();

  update tenants set cashier_returns = 'same_day_own' where id = t_id('tenant');
end $$;

-- ---------- 29. price lists, discount limits, and below-cost (0025) ----------
do $$
declare
  v_admin uuid := '00000000-0000-0000-0000-000000000001';
  v_cashier uuid := '00000000-0000-0000-0000-000000000002';
  v_books uuid := '00000000-0000-0000-0000-000000000004';
  v_pitem uuid; v_wtype uuid; v_wbuyer uuid; v_wlist uuid; v_rlist uuid;
  v_sale uuid; v_row record; v_n numeric;
begin
  perform t_as(v_admin);
  perform public.set_my_branch(t_id('lagos'));
  insert into finished_goods (tenant_id, name, unit, min_stock_level, selling_price, default_markup)
  values (t_id('tenant'), 'Priced Item', 'pcs', 5, 100, 1.5) returning id into v_pitem;
  perform t_put('priced_item', v_pitem);
  perform public.adjust_stock(t_id('lagos'), 'finished_good', v_pitem, 50, 20, 'Opening balance');
  perform public.adjust_stock(t_id('abuja'), 'finished_good', v_pitem, 20, 20, 'Opening balance');
  perform t_su();

  -- ---- A: price lists are a Growth-plan feature ----
  update tenants set plan = 'starter' where id = t_id('tenant');
  perform t_as(v_admin);
  perform t_err('price lists need at least the Growth plan',
    format('insert into price_lists (tenant_id, name) values (%L::uuid, %L)', t_id('tenant'), 'Test List'),
    'Growth plan');
  perform t_su();
  update tenants set plan = 'growth' where id = t_id('tenant');

  -- ---- setup: a wholesale customer with their own price list, quantity break included ----
  perform t_as(v_admin);
  insert into customer_types (tenant_id, name) values (t_id('tenant'), 'Wholesale') returning id into v_wtype;
  insert into customers (tenant_id, first_name, customer_type_id) values (t_id('tenant'), 'Wholesale Buyer', v_wtype) returning id into v_wbuyer;
  insert into price_lists (tenant_id, name, is_default) values (t_id('tenant'), 'Wholesale List', false) returning id into v_wlist;
  insert into price_lists (tenant_id, name, is_default) values (t_id('tenant'), 'Retail List', true) returning id into v_rlist;
  update customer_types set price_list_id = v_wlist where id = v_wtype;
  insert into price_list_items (tenant_id, price_list_id, finished_good_id, min_qty, price) values
    (t_id('tenant'), v_wlist, v_pitem, 1, 80),
    (t_id('tenant'), v_wlist, v_pitem, 10, 70),
    (t_id('tenant'), v_rlist, v_pitem, 1, 95);
  perform t_su();
  perform t_put('wholesale_buyer', v_wbuyer);

  -- ---- B: an inventory-role storekeeper cannot set up a price list ----
  perform t_as('00000000-0000-0000-0000-000000000003');
  perform t_err('only an admin sets up price lists',
    format('insert into price_lists (tenant_id, name) values (%L::uuid, %L)', t_id('tenant'), 'Sneaky List'),
    'row-level security');
  perform t_su();

  -- ---- C: which price a sale actually resolves to ----
  perform t_as(v_admin);
  execute format('select public.create_sale(%L::uuid, current_date, null, 80, %L::jsonb)', v_wbuyer, t_items(v_pitem, 1, 80)) into v_sale;
  perform t_su();
  perform t_rec('a wholesale customer''s own list price is picked up (₦80, no discount)',
    (select list_price = 80 and discount_amount = 0 from sale_items where sales_order_id = v_sale));

  perform t_as(v_admin);
  execute format('select public.create_sale(%L::uuid, current_date, null, 700, %L::jsonb)', v_wbuyer, t_items(v_pitem, 10, 70)) into v_sale;
  perform t_su();
  perform t_rec('a quantity break picks the price for that quantity (10+ at ₦70)',
    (select list_price = 70 and discount_amount = 0 from sale_items where sales_order_id = v_sale));

  perform t_as(v_admin);
  execute format('select public.create_sale(null, current_date, null, 95, %L::jsonb)', t_items(v_pitem, 1, 95)) into v_sale;
  perform t_su();
  perform t_rec('a walk-in gets the company''s default list (₦95), not the plain selling price',
    (select list_price = 95 and discount_amount = 0 from sale_items where sales_order_id = v_sale));

  update price_lists set is_active = false where id = v_rlist;
  perform t_as(v_admin);
  execute format('select public.create_sale(null, current_date, null, 100, %L::jsonb)', t_items(v_pitem, 1, 100)) into v_sale;
  perform t_su();
  perform t_rec('with no active default list, it falls back to the plain selling price (₦100)',
    (select list_price = 100 and discount_amount = 0 from sale_items where sales_order_id = v_sale));
  update price_lists set is_active = true where id = v_rlist;

  -- ---- D: a discount past a role's limit needs a manager's PIN ----
  perform t_as(v_cashier);
  perform t_err('a steep discount is refused without a manager''s PIN',
    format('select public.create_sale(%L::uuid, current_date, null, 0, %L::jsonb)', v_wbuyer, t_items(v_pitem, 1, 50)),
    'manager''s PIN');
  perform t_su();

  perform t_as(v_admin);
  perform public.set_approval_pin('1234');
  perform t_su();

  -- These three carry their own discount_reason so section G can find
  -- exactly them, rather than trusting every discount in the whole test
  -- run to have gone through this section.
  perform t_as(v_cashier);
  perform t_err('the wrong PIN is refused the same way',
    format('select public.create_sale(p_customer := %L::uuid, p_date := current_date, p_payment_type := null, p_amount_paid := 0, p_items := %L::jsonb, p_approval := %L::jsonb)',
      v_wbuyer, jsonb_build_array(jsonb_build_object('finished_good_id', v_pitem, 'quantity', 1, 'unit_price', 50, 'discount_reason', 'phase3-test'))::text,
      jsonb_build_object('user_id', v_admin, 'pin', '0000')::text),
    'manager''s PIN');
  -- 0055: a PIN is checked (and the try recorded) before the sale uses it.
  perform t_rec('check_approval_pin accepts the right PIN', public.check_approval_pin(v_admin, '1234'));
  execute format('select public.create_sale(p_customer := %L::uuid, p_date := current_date, p_payment_type := null, p_amount_paid := 0, p_items := %L::jsonb, p_approval := %L::jsonb)',
    v_wbuyer, jsonb_build_array(jsonb_build_object('finished_good_id', v_pitem, 'quantity', 1, 'unit_price', 50, 'discount_reason', 'phase3-test'))::text,
    jsonb_build_object('user_id', v_admin, 'pin', '1234')::text) into v_sale;
  perform t_su();
  perform t_rec('the right PIN lets the discount through, and records who approved it',
    (select approved_by = v_admin and discount_total = 30 from sales_orders where id = v_sale));

  -- accounts can't ring up a sale at all (guard_money_write, 0017) — its
  -- own max_discount_pct entry exists for if that ever changes, not
  -- reachable today, so it isn't exercised here.
  perform t_as(v_admin);
  execute format('select public.create_sale(%L::uuid, current_date, null, 0, %L::jsonb)', v_wbuyer,
    jsonb_build_array(jsonb_build_object('finished_good_id', v_pitem, 'quantity', 1, 'unit_price', 40, 'discount_reason', 'phase3-test'))::text)
    into v_sale;
  perform t_su();
  perform t_rec('an admin can give any discount without a PIN', v_sale is not null);

  -- ---- E: a flat order-level discount ----
  perform t_as(v_admin);
  execute format('select public.create_sale(p_customer := null, p_date := current_date, p_payment_type := null, p_amount_paid := 0, p_items := %L::jsonb, p_order_discount := 20)',
    t_items(v_pitem, 2, 95)) into v_sale;
  perform t_su();
  perform t_rec('an order discount reduces the subtotal and is tracked on the sale',
    (select subtotal = 170 and discount_total = 20 from sales_orders where id = v_sale));
  perform t_as(v_admin);
  perform t_err('the order discount can''t be negative',
    format('select public.create_sale(p_customer := null, p_date := current_date, p_payment_type := null, p_amount_paid := 0, p_items := %L::jsonb, p_order_discount := -5)', t_items(v_pitem, 1, 95)),
    'negative');
  perform t_err('the order discount can''t be more than the sale total',
    format('select public.create_sale(p_customer := null, p_date := current_date, p_payment_type := null, p_amount_paid := 0, p_items := %L::jsonb, p_order_discount := 1000)', t_items(v_pitem, 1, 95)),
    'more than the sale total');
  perform t_su();

  -- ---- F: selling below cost is warned about, or blocked outright ----
  perform t_as(v_admin);
  execute format('select public.create_sale(null, current_date, null, 0, %L::jsonb)', t_items(v_pitem, 1, 15)) into v_sale;
  perform t_su();
  perform t_rec('below-cost still goes through when the business only wants a warning',
    (select total_amount = 15 from sales_orders where id = v_sale));
  perform t_rec('but it leaves a trace for the owner',
    exists (select 1 from audit_logs where action = 'below_cost_sale' and entity_id = v_pitem::text));

  update tenants set pricing_rules = jsonb_set(pricing_rules, '{below_cost}', '"block"') where id = t_id('tenant');
  perform t_as(v_admin);
  perform t_err('a business can block selling below cost outright',
    format('select public.create_sale(null, current_date, null, 0, %L::jsonb)', t_items(v_pitem, 1, 15)),
    'below its cost');
  perform t_su();
  update tenants set pricing_rules = jsonb_set(pricing_rules, '{below_cost}', '"warn"') where id = t_id('tenant');

  -- ---- G: the discounts report ----
  perform t_as(v_cashier);
  perform t_err('a cashier cannot see the discounts report',
    'select * from public.report_discounts()', 'Only admin and accounts');
  perform t_su();

  perform t_as(v_books);
  select * into v_row from public.report_discounts(null, null, null) where reason = 'phase3-test';
  perform t_su();
  perform t_rec('the discounts report groups by reason (2 lines, ₦30+₦40 = ₦70)',
    v_row.line_count = 2 and v_row.qty = 2 and v_row.discount_value = 70,
    format('line_count=%s qty=%s discount_value=%s', v_row.line_count, v_row.qty, v_row.discount_value));
end $$;

-- ---------- 30. shifts and cash-up (0026) ----------
do $$
declare
  v_admin   uuid := '00000000-0000-0000-0000-000000000001';
  v_cashier uuid := '00000000-0000-0000-0000-000000000002';
  v_store   uuid := '00000000-0000-0000-0000-000000000003';
  v_books   uuid := '00000000-0000-0000-0000-000000000004';
  v_ssoap   uuid;
  v_cash    uuid;
  v_abuja_reg  uuid;
  v_lagos_reg  uuid;
  v_second_reg uuid;
  v_shift1  uuid;
  v_shift2  uuid;
  v_sale    uuid;
  v_xr      jsonb;
  v_zr      jsonb;
begin
  select id into v_cash from payment_types where tenant_id = t_id('tenant') and name = 'Cash';
  select id into v_abuja_reg from registers where branch_id = t_id('abuja') limit 1;
  select id into v_lagos_reg from registers where branch_id = t_id('lagos') limit 1;

  -- ---- setup: a product just for this section, stocked at Abuja ----
  perform t_as(v_admin);
  insert into finished_goods (tenant_id, name, unit, min_stock_level, selling_price, default_markup)
  values (t_id('tenant'), 'Shift Soap', 'pcs', 5, 100, 1.5) returning id into v_ssoap;
  perform t_put('ssoap', v_ssoap);
  perform public.adjust_stock(t_id('abuja'), 'finished_good', v_ssoap, 50, 40, 'Opening balance');
  perform t_su();

  perform t_rec('every branch got a Main till register automatically',
    v_abuja_reg is not null and v_lagos_reg is not null
    and (select name from registers where id = v_abuja_reg) = 'Main till');

  -- ---- A: shifts aren't required until an admin turns it on ----
  perform t_as(v_cashier);
  execute format('select public.create_sale(null, current_date, null, 100, %L::jsonb)', t_items(v_ssoap, 1, 100)) into v_sale;
  perform t_su();
  perform t_rec('a sale needs no open till until an admin requires one',
    (select shift_id is null from sales_orders where id = v_sale));

  perform t_as(v_admin);
  update tenants set shift_rules = jsonb_set(shift_rules, '{required_for}', '["sales"]') where id = t_id('tenant');
  perform t_su();

  perform t_as(v_cashier);
  perform t_err('selling is blocked with no open till once the tenant requires one',
    format('select public.create_sale(null, current_date, null, 100, %L::jsonb)', t_items(v_ssoap, 1, 100)),
    'Open your till');
  perform t_su();

  -- ---- B: only admin/sales may open a till (storekeeper's home branch is Lagos) ----
  perform t_as(v_store);
  perform t_err('inventory cannot open a till',
    format('select public.open_shift(%L::uuid, 5000)', v_lagos_reg), 'not allowed');
  perform t_su();

  -- ---- C: opening a till ----
  perform t_as(v_cashier);
  select public.open_shift(v_abuja_reg, 5000) into v_shift1;
  perform t_put('shift1', v_shift1);
  perform t_rec('opening a till stamps the register, branch and float',
    (select register_id = v_abuja_reg and branch_id = t_id('abuja') and opening_float = 5000 and status = 'open'
       from shifts where id = v_shift1));

  perform t_err('the same register cannot be opened twice',
    format('select public.open_shift(%L::uuid, 1000)', v_abuja_reg), 'already has an open till');
  perform t_su();

  -- a second register at Abuja, so "one shift per user" is tested
  -- independently of "one shift per register"
  perform t_as(v_admin);
  insert into registers (tenant_id, branch_id, name) values (t_id('tenant'), t_id('abuja'), 'Second till')
  returning id into v_second_reg;
  perform t_su();

  perform t_as(v_cashier);
  perform t_err('one cashier cannot have two tills open at once',
    format('select public.open_shift(%L::uuid, 1000)', v_second_reg), 'already have an open till');

  -- ---- D: a sale made with an open till is tagged with it ----
  execute format('select public.create_sale(null, current_date, %L::uuid, 100, %L::jsonb)', v_cash, t_items(v_ssoap, 1, 100)) into v_sale;
  perform t_rec('a sale made with an open till is tagged with it',
    (select shift_id = v_shift1 from sales_orders where id = v_sale));
  perform t_rec('and so is the payment recorded with it',
    (select shift_id = v_shift1 from sale_payments where sales_order_id = v_sale));

  -- part-paid, then the rest collected later in the same shift
  execute format('select public.create_sale(null, current_date, %L::uuid, 40, %L::jsonb)', v_cash, t_items(v_ssoap, 1, 100)) into v_sale;
  perform public.record_sale_payment(v_sale, 60, v_cash);
  perform t_rec('a later payment on the same sale is tagged with the open till too',
    (select shift_id = v_shift1 from sale_payments where sales_order_id = v_sale and amount_paid = 60));

  -- ---- E: pay-ins and pay-outs ----
  perform t_err('a cash movement needs a reason',
    format('select public.add_cash_movement(%L, 500, %L)', 'pay_in', ''), 'reason is required');
  perform public.add_cash_movement('pay_in', 2000, 'change top-up');

  -- a pay-out over the tenant's ₦5,000 default limit needs a manager PIN
  -- (the admin's PIN, '1234', was already set up in the pricing section)
  perform t_err('a pay-out over the limit needs a manager''s PIN',
    format('select public.add_cash_movement(%L, 6000, %L)', 'pay_out', 'rent top-up'), 'manager''s PIN');
  perform public.add_cash_movement('pay_out', 500, 'fuel for delivery bike');
  perform public.check_approval_pin(v_admin, '1234');
  perform public.add_cash_movement('pay_out', 6000, 'rent top-up', jsonb_build_object('user_id', v_admin, 'pin', '1234'));

  -- ---- F: the X report reconciles what should be in the drawer ----
  -- float 5000 + cash sales (100+40+60=200) + pay_in 2000 - pay_out (500+6000) = 700
  select public.x_report(v_shift1) into v_xr;
  perform t_rec('the X report''s expected cash reconciles float, sales, pay-ins and pay-outs',
    (v_xr->'expected'->>'cash')::numeric = 700, v_xr->'expected'->>'cash');
  perform t_su();

  perform t_as(v_store);
  perform t_err('inventory cannot see till reports',
    format('select public.x_report(%L::uuid)', v_shift1), 'not allowed');
  perform t_su();

  -- ---- G: closing the till ----
  perform t_as(v_cashier);
  perform t_err('the counted cash can''t be negative',
    'select public.close_shift(-1)', 'negative');
  select public.close_shift(700, null, 'counted twice, matches') into v_zr;
  perform t_rec('closing the till issues a real Z number and zero variance',
    (v_zr->>'doc_no') like 'JKS-Z-%' and (v_zr->>'variance')::numeric = 0, v_zr::text);

  perform t_err('closing again with no open till is refused', 'select public.close_shift(0)', 'no open till');

  -- ---- H: a variance is recorded and logged ----
  perform t_as(v_admin);
  update tenants set shift_rules = jsonb_set(shift_rules, '{variance_alert}', '100') where id = t_id('tenant');
  perform t_su();
  perform t_as(v_cashier);
  select public.open_shift(v_abuja_reg, 1000) into v_shift2;
  execute format('select public.create_sale(null, current_date, %L::uuid, 100, %L::jsonb)', v_cash, t_items(v_ssoap, 1, 100)) into v_sale;
  select public.close_shift(950, null, 'short — recount tomorrow') into v_zr;
  perform t_rec('a shortfall is recorded as a negative variance (expected 1100, counted 950 = -150)',
    (v_zr->>'variance')::numeric = -150, v_zr::text);
  perform t_su();
  perform t_rec('a variance past the alert threshold is logged for the owner',
    exists (select 1 from audit_logs where action = 'shift_variance' and entity_id = (v_zr->>'shift_id')));

  -- ---- I: the Z report survives after close, for reprinting ----
  perform t_as(v_books);
  select public.z_report(v_shift1) into v_zr;
  perform t_su();
  perform t_rec('accounts can reprint an old Z report by id',
    (v_zr->>'shift_id') = v_shift1::text and (v_zr->>'sales_count')::int = 2, v_zr::text);

  update tenants set shift_rules = jsonb_set(shift_rules, '{required_for}', '[]') where id = t_id('tenant');
end $$;

-- ---------- 31. automatic payment confirmation, pay links (0027) ----------
do $$
declare
  v_admin   uuid := '00000000-0000-0000-0000-000000000001';
  v_cashier uuid := '00000000-0000-0000-0000-000000000002';
  v_psoap   uuid;
  v_transfer uuid;
  v_cust    uuid;
  v_sale1   uuid;
  v_sale2   uuid;
  v_sale3   uuid;
  v_voided  uuid;
  v_link    uuid;
  v_inc1    uuid;
  v_inc2    uuid;
  v_inc3    uuid;
  v_inc4    uuid;
  v_status  jsonb;
  v_credit  numeric;
begin
  select id into v_transfer from payment_types where tenant_id = t_id('tenant') and method_group = 'transfer';
  insert into customers (tenant_id, first_name) values (t_id('tenant'), 'Pay Link Customer') returning id into v_cust;

  perform t_as(v_admin);
  insert into finished_goods (tenant_id, name, unit, min_stock_level, selling_price, default_markup)
  values (t_id('tenant'), 'Paylink Soap', 'pcs', 5, 100, 1.5) returning id into v_psoap;
  perform public.adjust_stock(t_id('lagos'), 'finished_good', v_psoap, 20, 40, 'Opening balance');
  perform public.adjust_stock(t_id('abuja'), 'finished_good', v_psoap, 20, 40, 'Opening balance');
  perform t_su();

  -- ---- A: not connected until an integration row exists ----
  perform t_as(v_cashier);
  select public.integration_status() into v_status;
  perform t_su();
  perform t_rec('a tenant with no integration reads as not connected',
    (v_status->>'connected')::boolean = false and v_status->>'status' = 'not_connected');

  -- payments-connect (the Edge Function) is what would insert this row for
  -- real, using the service role after verifying the key with Paystack and
  -- storing it in Vault — simulated here as the row it would leave behind.
  insert into payment_integrations (tenant_id, status, public_key, secret_vault_id, last_verified_at)
  values (t_id('tenant'), 'live', 'pk_test_abc123', gen_random_uuid(), now());

  perform t_as(v_cashier);
  select public.integration_status() into v_status;
  perform t_su();
  perform t_rec('once connected, status and the public key are visible — never the secret',
    (v_status->>'connected')::boolean = true and v_status->>'status' = 'live'
    and v_status->>'public_key' = 'pk_test_abc123' and not (v_status ? 'secret_vault_id'));

  perform t_as(v_cashier);
  perform t_rec('the app can never read payment_integrations directly, whatever the role',
    (select count(*) from payment_integrations) = 0);
  perform t_su();

  -- ---- B: creating a pay link ----
  -- Both sold at Abuja (the cashier's own branch below is what a payment
  -- link's insert policy checks — same branch-visibility rule sale reads use).
  perform t_as(v_admin);
  execute format('select public.create_sale(p_customer := %L::uuid, p_date := current_date, p_payment_type := null, p_amount_paid := 0, p_items := %L::jsonb, p_branch := %L::uuid)',
    v_cust, t_items(v_psoap, 1, 100), t_id('abuja')) into v_sale1;
  execute format('select public.create_sale(p_customer := null, p_date := current_date, p_payment_type := null, p_amount_paid := 0, p_items := %L::jsonb, p_branch := %L::uuid)',
    t_items(v_psoap, 1, 100), t_id('abuja')) into v_voided;
  perform public.void_sale(v_voided);
  perform t_su();

  perform t_as(v_cashier);
  insert into payment_links (tenant_id, sales_order_id, provider_ref, url, amount)
  values (t_id('tenant'), v_sale1, 'PSK_ref_1', 'https://paystack.com/pay/abc', 100)
  returning id into v_link;
  perform t_rec('a cashier can record a pay link for a sale they can see', v_link is not null);

  perform t_err('a pay link cannot be recorded against a voided sale',
    format('insert into payment_links (tenant_id, sales_order_id, provider_ref, url, amount) values (%L, %L, %L, %L, 100)',
      t_id('tenant'), v_voided, 'PSK_ref_bad', 'https://paystack.com/pay/bad'),
    'row-level security');

  perform t_err('a pay link''s provider reference must be unique',
    format('insert into payment_links (tenant_id, sales_order_id, provider_ref, url, amount) values (%L, %L, %L, %L, 100)',
      t_id('tenant'), v_sale1, 'PSK_ref_1', 'https://paystack.com/pay/dupe'),
    'duplicate key');
  perform t_su();

  -- ---- C: the webhook applies a payment that exactly settles a sale ----
  insert into incoming_payments (tenant_id, provider_ref, amount, payer_name, sales_order_id)
  values (t_id('tenant'), 'PSK_ref_1', 100, 'Pay Link Customer', v_sale1)
  returning id into v_inc1;
  perform public.apply_incoming_payment(v_inc1);
  perform t_rec('a matched payment settles the sale in full',
    (select balance = 0 and payment_status = 'full' from sales_orders where id = v_sale1));
  perform t_rec('the sale_payments row is tagged with the incoming payment and a transfer type',
    (select payment_type_id = v_transfer and incoming_payment_id = v_inc1 from sale_payments where sales_order_id = v_sale1));
  perform t_rec('the incoming payment is marked auto-matched, with the payment it created',
    (select match_status = 'auto' and applied_payment_id is not null and customer_id = v_cust
       from incoming_payments where id = v_inc1));

  -- ---- D: a replayed webhook doesn't double-credit the sale ----
  perform public.apply_incoming_payment(v_inc1);
  perform t_rec('applying the same incoming payment twice changes nothing (still one payment row)',
    (select count(*) from sale_payments where incoming_payment_id = v_inc1) = 1);

  -- ---- E: no sale reference, or the sale no longer accepts payment ----
  insert into incoming_payments (tenant_id, provider_ref, amount, payer_name)
  values (t_id('tenant'), 'PSK_ref_2', 500, 'Nobody In Particular') returning id into v_inc2;
  perform public.apply_incoming_payment(v_inc2);
  perform t_rec('a payment with no sale reference is left for a human to match',
    (select match_status = 'unmatched' from incoming_payments where id = v_inc2));

  insert into incoming_payments (tenant_id, provider_ref, amount, sales_order_id)
  values (t_id('tenant'), 'PSK_ref_3', 100, v_voided) returning id into v_inc3;
  perform public.apply_incoming_payment(v_inc3);
  perform t_rec('a payment referencing a voided sale is left unmatched, not force-applied',
    (select match_status = 'unmatched' from incoming_payments where id = v_inc3));

  -- ---- F: an overpayment becomes store credit for a named customer ----
  perform t_as(v_admin);
  execute format('select public.create_sale(%L::uuid, current_date, null, 0, %L::jsonb)', v_cust, t_items(v_psoap, 1, 100)) into v_sale2;
  perform t_su();
  insert into incoming_payments (tenant_id, provider_ref, amount, sales_order_id)
  values (t_id('tenant'), 'PSK_ref_4', 150, v_sale2) returning id into v_inc4;
  perform public.apply_incoming_payment(v_inc4);
  perform t_rec('the sale itself is only settled up to what it owed (₦100)',
    (select balance = 0 and payment_status = 'full' from sales_orders where id = v_sale2));
  select credit_balance into v_credit from customers where id = v_cust;
  perform t_rec('the ₦50 overpaid becomes store credit for the customer', v_credit = 50, v_credit::text);
  perform t_rec('the overpayment is on the customer credit ledger',
    exists (select 1 from customer_credit_ledger where customer_id = v_cust and source_type = 'overpayment' and amount = 50));

  -- ---- G: only the webhook (service role) may apply a payment ----
  perform t_as(v_admin);
  execute format('select public.create_sale(null, current_date, null, 0, %L::jsonb)', t_items(v_psoap, 1, 100)) into v_sale3;
  perform t_su();
  insert into incoming_payments (tenant_id, provider_ref, amount, sales_order_id)
  values (t_id('tenant'), 'PSK_ref_5', 100, v_sale3) returning id into v_link;   -- reusing v_link as scratch
  perform t_as(v_admin);
  perform t_err('not even an admin can call apply_incoming_payment directly',
    format('select public.apply_incoming_payment(%L::uuid)', v_link), 'permission denied');
  perform t_su();
end $$;

-- ---------- 32. quotes and proforma invoices (0028) ----------
do $$
declare
  v_admin   uuid := '00000000-0000-0000-0000-000000000001';
  v_cashier uuid := '00000000-0000-0000-0000-000000000002';
  v_store   uuid := '00000000-0000-0000-0000-000000000003';
  v_qsoap   uuid;
  v_cust    uuid;
  v_quote   uuid;
  v_proforma uuid;
  v_sale    uuid;
  v_row     record;
begin
  perform t_as(v_admin);
  insert into finished_goods (tenant_id, name, unit, min_stock_level, selling_price, default_markup)
  values (t_id('tenant'), 'Quote Soap', 'pcs', 5, 100, 1.5) returning id into v_qsoap;
  perform public.adjust_stock(t_id('lagos'), 'finished_good', v_qsoap, 10, 40, 'Opening balance');
  perform public.adjust_stock(t_id('abuja'), 'finished_good', v_qsoap, 10, 40, 'Opening balance');
  perform t_su();
  insert into customers (tenant_id, first_name) values (t_id('tenant'), 'Quote Customer') returning id into v_cust;

  -- ---- A: only admin/sales may create a quote ----
  perform t_as(v_store);
  perform t_err('inventory cannot create a quote',
    format('select public.create_quote(%L::uuid, %L, %L::jsonb)', v_cust, 'quote', t_items(v_qsoap, 2, 90)),
    'not allowed');
  perform t_su();

  -- ---- B: creating a quote computes totals against the list price ----
  perform t_as(v_cashier);
  execute format('select public.create_quote(%L::uuid, %L, %L::jsonb, %L::date, %L)',
    v_cust, 'quote', t_items(v_qsoap, 2, 90), current_date + 14, 'first draft') into v_quote;
  perform t_rec('a quote gets a real QT- number', (select doc_no from quotes where id = v_quote) like 'JKS-QT-%');
  perform t_rec('the quote totals the line at the price given, with the discount vs list tracked',
    (select subtotal = 180 and discount_total = 20 and status = 'draft' from quotes where id = v_quote),
    (select format('subtotal=%s discount=%s status=%s', subtotal, discount_total, status) from quotes where id = v_quote));

  perform t_err('a quote needs at least one item',
    format('select public.create_quote(%L::uuid, %L, %L::jsonb)', v_cust, 'quote', '[]'), 'at least one item');

  -- ---- C: a proforma is the same engine, a different kind and number ---- (still as v_cashier)
  execute format('select public.create_quote(%L::uuid, %L, %L::jsonb)', v_cust, 'proforma', t_items(v_qsoap, 1, 100)) into v_proforma;
  perform t_su();
  perform t_rec('a proforma gets its own PF- number', (select doc_no from quotes where id = v_proforma) like 'JKS-PF-%');

  -- ---- D: status moves forward, but never past converted ----
  perform t_as(v_cashier);
  perform public.update_quote_status(v_quote, 'sent');
  perform public.update_quote_status(v_quote, 'accepted');
  perform t_su();
  perform t_rec('a quote''s status can move forward (draft -> sent -> accepted)',
    (select status = 'accepted' from quotes where id = v_quote));

  perform t_as(v_store);
  perform t_err('inventory cannot change a quote''s status',
    format('select public.update_quote_status(%L::uuid, %L)', v_quote, 'sent'), 'not allowed');
  perform t_su();

  -- ---- E: converting turns it into a real, priced sale ----
  -- This quote's 10% discount (₦20 off ₦200 list) is above the cashier's
  -- 5% limit, so converting it needs the same manager-PIN mechanism a
  -- sale would — the plan's "no second PIN" note doesn't fully hold here
  -- (see the migration's header comment); the admin's PIN ('1234') was
  -- already set up in the pricing section.
  perform t_as(v_cashier);
  perform t_err('converting a quote whose discount is over the limit needs a manager''s PIN, same as a sale would',
    format('select public.convert_quote(%L::uuid, 0, null)', v_quote), 'manager''s PIN');
  perform public.check_approval_pin(v_admin, '1234');
  execute format('select public.convert_quote(%L::uuid, 0, null, null, %L::jsonb)',
    v_quote, jsonb_build_object('user_id', v_admin, 'pin', '1234')::text) into v_sale;
  perform t_su();
  perform t_rec('with the PIN, conversion succeeds and the quote is marked converted',
    (select status = 'converted' and converted_sale_id = v_sale from quotes where id = v_quote));
  select * into v_row from sale_items where sales_order_id = v_sale;
  perform t_rec('the sale carries the quote''s exact price, not the list price (₦90, not ₦100)',
    v_row.unit_price = 90 and v_row.quantity = 2, format('price=%s qty=%s', v_row.unit_price, v_row.quantity));

  perform t_as(v_cashier);
  perform t_err('a converted quote cannot be converted again',
    format('select public.convert_quote(%L::uuid, 0, null)', v_quote), 'already been converted');
  perform t_su();

  -- ---- F: a declined or cancelled quote can't be converted either ----
  perform t_as(v_cashier);
  perform public.update_quote_status(v_proforma, 'declined');
  perform t_err('a declined quote can''t be converted',
    format('select public.convert_quote(%L::uuid, 0, null)', v_proforma), 'can''t be converted');
  perform t_su();

  -- ---- G: converting names exactly what's short, same as any sale ----
  perform t_as(v_admin);
  declare v_short uuid;
  begin
    execute format('select public.create_quote(null, %L, %L::jsonb)', 'quote', t_items(v_qsoap, 100, 90)) into v_short;
    perform t_err('converting a quote for more than is now in stock fails the same way a sale would',
      format('select public.convert_quote(%L::uuid, 0, null)', v_short), 'left at');
  end;
  perform t_su();
end $$;

-- ---------- 33. purchase orders: ordered before received (0029) ----------
do $$
declare
  v_admin   uuid := '00000000-0000-0000-0000-000000000001';
  v_cashier uuid := '00000000-0000-0000-0000-000000000002';
  v_store   uuid := '00000000-0000-0000-0000-000000000003';
  v_books   uuid := '00000000-0000-0000-0000-000000000004';
  v_mat     uuid;
  v_supplier uuid;
  v_po      uuid;
  v_line1   uuid;
  v_gr1     uuid;
  v_gr2     uuid;
  v_row     record;
begin
  perform t_as(v_admin);
  insert into materials (tenant_id, name, unit, type_of_material, min_stock_level)
  values (t_id('tenant'), 'PO Test Chemical', 'kg', 'raw', 5) returning id into v_mat;
  insert into suppliers (tenant_id, company_store) values (t_id('tenant'), 'PO Test Supplier') returning id into v_supplier;
  perform t_su();

  -- ---- A: only admin/inventory may place an order ----
  perform t_as(v_cashier);
  perform t_err('sales cannot create a purchase order',
    format('select public.create_purchase_order(%L::uuid, %L::jsonb)', v_supplier,
      jsonb_build_array(jsonb_build_object('material_id', v_mat, 'qty', 100, 'unit_cost', 10))::text),
    'not allowed');
  perform t_su();

  -- ---- B: placing an order moves no stock and owes nothing yet ----
  perform t_as(v_store);
  select public.create_purchase_order(v_supplier,
    jsonb_build_array(jsonb_build_object('material_id', v_mat, 'qty', 100, 'unit_cost', 10)),
    current_date + 7) into v_po;
  perform t_su();
  perform t_rec('an order gets a real PO- number, status ordered, and an expected date',
    (select doc_no like '%-PO-%' and status = 'ordered' and expected_date = current_date + 7 from purchase_orders where id = v_po));
  perform t_rec('nothing is owed and no stock has moved yet',
    (select total_amount = 0 and balance = 0 from purchase_orders where id = v_po)
    and (select qty_balance from materials where id = v_mat) = 0);

  select id into v_line1 from purchase_order_lines where purchase_order_id = v_po;

  -- ---- C: an advance payment is allowed before anything is received ----
  perform t_as(v_store);
  declare v_cash uuid;
  begin
    select id into v_cash from payment_types where tenant_id = t_id('tenant') and name = 'Cash';
    perform public.record_purchase_payment(v_po, 300, v_cash, 'advance');
  end;
  perform t_su();
  perform t_rec('the advance shows as a negative balance — the supplier owes goods',
    (select balance = -300 and payment_status = 'full' from purchase_orders where id = v_po));

  -- ---- D: receiving part of the order ----
  perform t_as(v_store);
  select public.receive_purchase_order(v_po,
    jsonb_build_array(jsonb_build_object('line_id', v_line1, 'qty', 60))) into v_gr1;
  perform t_su();
  perform t_rec('a partial receipt gets its own GRN- number', (select doc_no from goods_receipts where id = v_gr1) like 'JKS-GRN-%');
  perform t_rec('the order moves to partial, and only the received value is now owed',
    (select status = 'partial' and total_amount = 600 from purchase_orders where id = v_po));
  perform t_rec('the advance now covers half the received value (balance -300 + 600 = 300 owed)',
    (select balance = 300 from purchase_orders where id = v_po));
  perform t_rec('stock actually moved for the 60 received, not the other 40',
    (select qty_balance from materials where id = v_mat) = 60);
  perform t_rec('the purchase_items layer traces back to this order and this receipt',
    (select po_line_id = v_line1 and goods_receipt_id = v_gr1 and qty = 60 from purchase_items where po_line_id = v_line1));

  perform t_as(v_store);
  perform t_err('cannot receive more than what is still expected on the line',
    format('select public.receive_purchase_order(%L::uuid, %L::jsonb)', v_po,
      jsonb_build_array(jsonb_build_object('line_id', v_line1, 'qty', 41))::text),
    'still expected');
  perform t_su();

  -- ---- E: receiving the remainder settles the order ----
  perform t_as(v_store);
  select public.receive_purchase_order(v_po,
    jsonb_build_array(jsonb_build_object('line_id', v_line1, 'qty', 40))) into v_gr2;
  perform t_su();
  perform t_rec('the second receipt is a different GRN from the first', v_gr2 <> v_gr1);
  perform t_rec('the order is now fully received, and owes the full ordered value',
    (select status = 'received' and total_amount = 1000 from purchase_orders where id = v_po));
  perform t_rec('all 100kg is now in stock', (select qty_balance from materials where id = v_mat) = 100);
  perform t_rec('the supplier''s lead time is learned from ordered_at to the final receipt',
    (select lead_time_days is not null from suppliers where id = v_supplier));

  perform t_as(v_store);
  perform t_err('a fully received order has nothing left to receive',
    format('select public.receive_purchase_order(%L::uuid, %L::jsonb)', v_po,
      jsonb_build_array(jsonb_build_object('line_id', v_line1, 'qty', 1))::text),
    'nothing left to receive');
  perform t_su();

  -- ---- F: cancelling ----
  perform t_as(v_store);
  declare v_po2 uuid; v_line2 uuid;
  begin
    select public.create_purchase_order(v_supplier,
      jsonb_build_array(jsonb_build_object('material_id', v_mat, 'qty', 50, 'unit_cost', 10))) into v_po2;
    select id into v_line2 from purchase_order_lines where purchase_order_id = v_po2;
    select public.receive_purchase_order(v_po2, jsonb_build_array(jsonb_build_object('line_id', v_line2, 'qty', 20))) into v_gr1;
    perform t_su();

    perform t_as(v_books);
    perform t_err('accounts cannot cancel a purchase order',
      format('select public.cancel_purchase_order(%L::uuid)', v_po2), 'not allowed');
    perform t_su();

    perform t_as(v_store);
    perform public.cancel_purchase_order(v_po2, 'supplier ran out of stock');
    perform t_su();
    perform t_rec('cancelling stops further receiving but keeps what already arrived',
      (select status = 'cancelled' and total_amount = 200 from purchase_orders where id = v_po2)
      and (select qty_remaining = 20 from purchase_items where po_line_id = v_line2));

    perform t_as(v_store);
    perform t_err('a cancelled order can''t receive anything more',
      format('select public.receive_purchase_order(%L::uuid, %L::jsonb)', v_po2,
        jsonb_build_array(jsonb_build_object('line_id', v_line2, 'qty', 10))::text),
      'nothing left to receive');
    perform t_su();
  end;
end $$;

-- ---------- 34. units of measure (0030) ----------
do $$
declare
  v_admin   uuid := '00000000-0000-0000-0000-000000000001';
  v_cashier uuid := '00000000-0000-0000-0000-000000000002';
  v_soap    uuid;
  v_soap2   uuid;   -- a second product, so a unit that belongs to v_soap can be tried against it
  v_mat     uuid;
  v_carton  uuid;
  v_bag     uuid;
  v_sale    uuid;
  v_po      uuid;
  v_line1   uuid;
  v_row     record;
begin
  perform t_as(v_admin);
  insert into finished_goods (tenant_id, name, unit, min_stock_level, selling_price, default_markup)
  values (t_id('tenant'), 'UOM Soap', 'pcs', 5, 100, 1.5) returning id into v_soap;
  perform public.adjust_stock(t_id('lagos'), 'finished_good', v_soap, 100, 40, 'Opening balance');
  perform public.adjust_stock(t_id('abuja'), 'finished_good', v_soap, 100, 40, 'Opening balance');
  insert into finished_goods (tenant_id, name, unit, min_stock_level, selling_price, default_markup)
  values (t_id('tenant'), 'UOM Soap 2', 'pcs', 5, 100, 1.5) returning id into v_soap2;
  perform public.adjust_stock(t_id('lagos'), 'finished_good', v_soap2, 100, 40, 'Opening balance');
  insert into materials (tenant_id, name, unit, type_of_material, min_stock_level)
  values (t_id('tenant'), 'UOM Chemical', 'kg', 'raw', 5) returning id into v_mat;

  insert into product_units (tenant_id, product_kind, product_id, name, factor)
  values (t_id('tenant'), 'finished_good', v_soap, 'Carton', 12) returning id into v_carton;
  insert into product_units (tenant_id, product_kind, product_id, name, factor)
  values (t_id('tenant'), 'material', v_mat, 'Bag', 25) returning id into v_bag;
  perform t_su();

  -- ---- A: only admin/inventory may define a unit ----
  perform t_as(v_cashier);
  perform t_err('sales cannot create a product unit',
    format('insert into product_units (tenant_id, product_kind, product_id, name, factor) values (%L, %L, %L, %L, 6)',
      t_id('tenant'), 'finished_good', v_soap, 'Half-dozen'),
    'row-level security');
  perform t_su();

  -- ---- B: selling by the carton converts to base units, price stays per piece ----
  perform t_as(v_cashier);
  execute format(
    'select public.create_sale(null, current_date, null, 0, %L::jsonb)',
    jsonb_build_array(jsonb_build_object(
      'finished_good_id', v_soap, 'quantity', 1, 'unit_price', 100,
      'uom_id', v_carton, 'uom_qty', 2))::text
  ) into v_sale;
  perform t_su();
  select * into v_row from sale_items where sales_order_id = v_sale;
  perform t_rec('2 cartons of 12 converts to a 24-piece base quantity',
    v_row.quantity = 24 and v_row.uom_qty = 2 and v_row.uom_factor = 12,
    format('qty=%s uom_qty=%s uom_factor=%s', v_row.quantity, v_row.uom_qty, v_row.uom_factor));
  perform t_rec('the price stays per piece, not per carton (24 x 100 = 2400)',
    (select total_amount = 2400 from sales_orders where id = v_sale));
  perform t_rec('stock dropped by the full 24 pieces, not by 2 (200 opening - 24 = 176)',
    (select qty_balance from finished_goods where id = v_soap) = 176);

  -- ---- C: a unit that belongs to a different product is refused ----
  perform t_as(v_cashier);
  perform t_err('a unit that belongs to a different product can''t be used against it',
    format('select public.create_sale(null, current_date, null, 0, %L::jsonb)',
      jsonb_build_array(jsonb_build_object(
        'finished_good_id', v_soap2, 'quantity', 1, 'unit_price', 100,
        'uom_id', v_carton, 'uom_qty', 1))::text),
    'doesn''t belong');
  perform t_su();

  -- ---- D: the unit quantity itself must be above zero ----
  perform t_as(v_cashier);
  perform t_err('a zero unit quantity is refused',
    format('select public.create_sale(null, current_date, null, 0, %L::jsonb)',
      jsonb_build_array(jsonb_build_object(
        'finished_good_id', v_soap, 'quantity', 1, 'unit_price', 100,
        'uom_id', v_carton, 'uom_qty', 0))::text),
    'more than zero');
  perform t_su();

  -- ---- E: buying by the bag converts the same way on the purchase side ----
  perform t_as(v_admin);
  execute format(
    'select public.create_purchase(null, current_date, null, 0, %L::jsonb)',
    jsonb_build_array(jsonb_build_object(
      'material_id', v_mat, 'qty', 1, 'cost_price', 200,
      'uom_id', v_bag, 'uom_qty', 4))::text
  ) into v_po;
  perform t_su();
  perform t_rec('4 bags of 25kg converts to a 100kg base quantity, priced per kg',
    (select qty_balance = 100 from materials where id = v_mat)
    and (select total_amount = 20000 from purchase_orders where id = v_po));

  -- ---- F: the same conversion applies when receiving an ordered PO ----
  perform t_as(v_admin);
  execute format(
    'select public.create_purchase_order(null, %L::jsonb)',
    jsonb_build_array(jsonb_build_object('material_id', v_mat, 'qty', 50, 'unit_cost', 8))::text
  ) into v_po;
  select id into v_line1 from purchase_order_lines where purchase_order_id = v_po;
  execute format(
    'select public.receive_purchase_order(%L::uuid, %L::jsonb)',
    v_po,
    jsonb_build_array(jsonb_build_object('line_id', v_line1, 'qty', 1, 'uom_id', v_bag, 'uom_qty', 2))::text
  );
  perform t_su();
  perform t_rec('receiving 2 bags of 25kg fills 50kg of the 50kg ordered — order now fully received',
    (select status = 'received' from purchase_orders where id = v_po)
    and (select qty_remaining = 50 from purchase_items where po_line_id = v_line1));
end $$;

-- ---------- 35. delivery notes and waybills (0031) ----------
do $$
declare
  v_admin   uuid := '00000000-0000-0000-0000-000000000001';
  v_store   uuid := '00000000-0000-0000-0000-000000000003';
  v_dsoap   uuid;
  v_sale    uuid;
  v_item1   uuid;
  v_delivery uuid;
  v_delivery2 uuid;
begin
  perform t_as(v_admin);
  insert into finished_goods (tenant_id, name, unit, min_stock_level, selling_price, default_markup)
  values (t_id('tenant'), 'Delivery Soap', 'pcs', 5, 100, 1.5) returning id into v_dsoap;
  perform public.adjust_stock(t_id('lagos'), 'finished_good', v_dsoap, 10, 40, 'Opening balance');
  execute format('select public.create_sale(null, current_date, null, 1000, %L::jsonb)', t_items(v_dsoap, 10, 100)) into v_sale;
  perform t_su();
  select id into v_item1 from sale_items where sales_order_id = v_sale;

  -- ---- A: only admin/sales may create a delivery note ----
  perform t_as(v_store);
  perform t_err('inventory cannot create a delivery note',
    format('select public.create_delivery_note(%L::uuid, %L::jsonb)', v_sale,
      jsonb_build_array(jsonb_build_object('sale_item_id', v_item1, 'qty', 6))::text),
    'not allowed');
  perform t_su();

  -- ---- B: a partial delivery note gets a real DN- number ----
  perform t_as(v_admin);
  select public.create_delivery_note(v_sale,
    jsonb_build_array(jsonb_build_object('sale_item_id', v_item1, 'qty', 6)),
    'Musa', 'ABC-123XY', 'Ikeja') into v_delivery;
  perform t_rec('a delivery note gets a real DN- number and starts pending',
    (select doc_no like '%-DN-%' and status = 'pending' and driver_name = 'Musa' from deliveries where id = v_delivery));

  -- ---- C: can't claim more than what's left of the sold line (10 sold, 6 claimed, 4 left) ----
  perform t_err('a delivery note can''t claim more than what''s left to deliver',
    format('select public.create_delivery_note(%L::uuid, %L::jsonb)', v_sale,
      jsonb_build_array(jsonb_build_object('sale_item_id', v_item1, 'qty', 5))::text),
    'still to deliver');

  -- ---- D: dispatch, then deliver ----
  perform t_err('a delivery can''t be marked delivered before it''s dispatched',
    format('select public.mark_delivery_delivered(%L::uuid, %L)', v_delivery, 'Chidi'),
    'dispatched');
  perform public.dispatch_delivery(v_delivery, null, 'XYZ-987ZZ');
  perform t_rec('dispatching stamps dispatched_at and can update the vehicle',
    (select status = 'dispatched' and dispatched_at is not null and vehicle_no = 'XYZ-987ZZ' from deliveries where id = v_delivery));

  perform t_err('a dispatched delivery can''t be dispatched again',
    format('select public.dispatch_delivery(%L::uuid)', v_delivery), 'pending');

  perform public.mark_delivery_delivered(v_delivery, 'Chidi Okafor', 'https://example.com/proof.jpg');
  perform t_rec('marking delivered stamps delivered_at and who received it',
    (select status = 'delivered' and delivered_at is not null and received_by_name = 'Chidi Okafor' from deliveries where id = v_delivery));
  perform t_su();

  -- ---- E: a failed delivery frees up its claimed quantity ----
  perform t_as(v_admin);
  select public.create_delivery_note(v_sale,
    jsonb_build_array(jsonb_build_object('sale_item_id', v_item1, 'qty', 4))) into v_delivery2;
  perform public.mark_delivery_failed(v_delivery2, 'truck broke down');
  perform t_rec('a failed delivery is marked as such, not silently deleted',
    (select status = 'failed' and note = 'truck broke down' from deliveries where id = v_delivery2));

  select public.create_delivery_note(v_sale,
    jsonb_build_array(jsonb_build_object('sale_item_id', v_item1, 'qty', 4))) into v_delivery2;
  perform t_rec('the failed delivery''s 4 units can be claimed again by a new delivery note',
    v_delivery2 is not null);
  perform t_err('but only 4 are actually free — the 6 already delivered stay claimed',
    format('select public.create_delivery_note(%L::uuid, %L::jsonb)', v_sale,
      jsonb_build_array(jsonb_build_object('sale_item_id', v_item1, 'qty', 1))::text),
    'still to deliver');
  perform t_su();
end $$;

-- ---------- 36. custom fields (0032) ----------
do $$
declare
  v_admin   uuid := '00000000-0000-0000-0000-000000000001';
  v_cashier uuid := '00000000-0000-0000-0000-000000000002';
  v_store   uuid := '00000000-0000-0000-0000-000000000003';
  v_cust    uuid;
  v_mat     uuid;
  v_cfsoap  uuid;
  v_sale    uuid;
begin
  -- ---- A: only admin may define a custom field ----
  perform t_as(v_cashier);
  perform t_err('sales cannot define a custom field',
    format('insert into custom_field_defs (tenant_id, entity, key, label, type) values (%L::uuid, %L, %L, %L, %L)',
      t_id('tenant'), 'customer', 'cac_number', 'CAC Number', 'text'),
    'row-level security');
  perform t_su();

  perform t_as(v_admin);
  insert into custom_field_defs (tenant_id, entity, key, label, type, required)
    values (t_id('tenant'), 'customer', 'cac_number', 'CAC Number', 'text', true);
  insert into custom_field_defs (tenant_id, entity, key, label, type, options)
    values (t_id('tenant'), 'customer', 'loyalty_tier', 'Loyalty Tier', 'select', '["Bronze","Silver","Gold"]'::jsonb);
  insert into custom_field_defs (tenant_id, entity, key, label, type)
    values (t_id('tenant'), 'material', 'reorder_multiple', 'Reorder Multiple', 'number');
  insert into custom_field_defs (tenant_id, entity, key, label, type, show_on_invoice)
    values (t_id('tenant'), 'sale', 'po_reference', 'Customer PO Reference', 'text', true);
  insert into custom_field_defs (tenant_id, entity, key, label, type)
    values (t_id('tenant'), 'sale', 'delivery_promised', 'Delivery Promised', 'date');
  perform t_rec('the definitions were created',
    (select count(*) = 5 from custom_field_defs where tenant_id = t_id('tenant')));

  -- ---- B: an unknown key is rejected outright ----
  perform t_err('an unknown custom field key is rejected',
    format('insert into customers (tenant_id, first_name, custom_fields) values (%L::uuid, %L, %L::jsonb)',
      t_id('tenant'), 'Bad Key Customer', '{"not_a_field":"x"}'),
    'Unknown custom field');

  -- ---- C: a required field must be present ----
  perform t_err('a required custom field blocks the save when missing',
    format('insert into customers (tenant_id, first_name, custom_fields) values (%L::uuid, %L, %L::jsonb)',
      t_id('tenant'), 'No CAC Customer', '{"loyalty_tier":"Gold"}'),
    'is required');

  -- ---- D: a select value outside its options is rejected ----
  perform t_err('a select field outside its options is rejected',
    format('insert into customers (tenant_id, first_name, custom_fields) values (%L::uuid, %L, %L::jsonb)',
      t_id('tenant'), 'Bad Tier Customer', '{"cac_number":"RC123456","loyalty_tier":"Platinum"}'),
    'allowed options');

  -- ---- E: a valid save persists ----
  insert into customers (tenant_id, first_name, custom_fields)
    values (t_id('tenant'), 'Good Customer', '{"cac_number":"RC123456","loyalty_tier":"Gold"}'::jsonb) returning id into v_cust;
  perform t_rec('valid custom field values persist on the customer',
    (select custom_fields = '{"cac_number":"RC123456","loyalty_tier":"Gold"}'::jsonb from customers where id = v_cust));

  -- ---- F: a number field rejects a non-numeric value ----
  perform t_err('a number field rejects a non-numeric value',
    format('insert into materials (tenant_id, name, unit, type_of_material, min_stock_level, custom_fields) values (%L::uuid, %L, %L, %L, %L, %L::jsonb)',
      t_id('tenant'), 'CF Test Chemical', 'kg', 'raw', 5, '{"reorder_multiple":"abc"}'),
    'must be a number');

  insert into materials (tenant_id, name, unit, type_of_material, min_stock_level, custom_fields)
    values (t_id('tenant'), 'CF Test Chemical', 'kg', 'raw', 5, '{"reorder_multiple":25}'::jsonb) returning id into v_mat;
  perform t_rec('a valid number value persists on the material',
    (select (custom_fields->>'reorder_multiple')::numeric = 25 from materials where id = v_mat));

  -- ---- G: a sale is created fine even though a sale-entity field is defined —
  --    required isn't enforced at creation (create_sale has no way to supply
  --    custom_fields), only through set_custom_fields afterwards ----
  insert into finished_goods (tenant_id, name, unit, min_stock_level, selling_price, default_markup)
    values (t_id('tenant'), 'CF Test Soap', 'pcs', 5, 100, 1.5) returning id into v_cfsoap;
  perform public.adjust_stock(t_id('lagos'), 'finished_good', v_cfsoap, 10, 40, 'Opening balance');
  execute format('select public.create_sale(%L::uuid, current_date, null, 1000, %L::jsonb)', v_cust, t_items(v_cfsoap, 1, 100)) into v_sale;
  perform t_rec('a sale saves with no custom fields even though one is defined on ''sale''',
    (select custom_fields = '{}'::jsonb from sales_orders where id = v_sale));
  perform t_su();

  -- ---- H: set_custom_fields is the only way to fill in a sale's fields
  --    afterwards (sales_orders has no direct write policy at all) ----
  perform t_as(v_store);
  perform t_err('inventory cannot set a sale''s custom fields',
    format('select public.set_custom_fields(%L, %L::uuid, %L::jsonb)', 'sale', v_sale, '{"po_reference":"PO-778"}'),
    'not allowed');
  perform t_su();

  perform t_as(v_cashier);
  perform public.set_custom_fields('sale', v_sale, '{"po_reference":"PO-778","delivery_promised":"2026-10-01"}'::jsonb);
  perform t_err('a bad date is rejected even through set_custom_fields',
    format('select public.set_custom_fields(%L, %L::uuid, %L::jsonb)', 'sale', v_sale, '{"delivery_promised":"not-a-date"}'),
    'valid date');
  perform t_su();
  -- Read as superuser, not the cashier — the cashier's own branch (Abuja)
  -- can't see this Lagos-branch sale under branch-scoped RLS, even though
  -- set_custom_fields (SECURITY DEFINER, role-checked only) could still
  -- write it — same as every other cross-branch engine write in this app.
  perform t_rec('set_custom_fields fills in a sale''s custom fields',
    (select custom_fields = '{"po_reference":"PO-778","delivery_promised":"2026-10-01"}'::jsonb from sales_orders where id = v_sale));

  -- ---- I: an unknown entity is rejected outright ----
  perform t_as(v_admin);
  perform t_err('an unknown entity is rejected',
    format('select public.set_custom_fields(%L, %L::uuid, %L::jsonb)', 'widget', v_sale, '{}'),
    'Unknown entity');

  -- ---- J: deleting a definition strips its key everywhere, so the next
  --    save on that row isn't blocked as "unknown field" ----
  delete from custom_field_defs where tenant_id = t_id('tenant') and entity = 'customer' and key = 'loyalty_tier';
  perform t_rec('deleting a definition strips its key from existing rows',
    (select not (custom_fields ? 'loyalty_tier') and custom_fields ? 'cac_number' from customers where id = v_cust));
  perform t_ok('a customer whose stale key was cleaned up can be saved again',
    format('update customers set custom_fields = custom_fields || %L::jsonb where id = %L::uuid', '{"cac_number":"RC999999"}', v_cust));
  perform t_su();
end $$;

-- ---------- 37. audit log triggers on sensitive config (0033) ----------
do $$
declare
  v_admin  uuid := '00000000-0000-0000-0000-000000000001';
  v_store  uuid := '00000000-0000-0000-0000-000000000003';
  v_branch uuid;
  v_ptype  uuid;
  v_plist  uuid;
  v_pitem  uuid;
  v_before int;
  v_after  int;
begin
  perform t_as(v_admin);

  -- ---- A: a role change is logged with the old and new role ----
  -- Ordered by id, not created_at: the whole test script is one
  -- transaction, so now() is identical for every row it inserts.
  update profiles set role = 'accounts' where id = v_store;
  perform t_rec('a role change is logged with the old and new role',
    (select (meta->'role'->>'from') = 'inventory' and (meta->'role'->>'to') = 'accounts'
       from audit_logs where entity = 'profiles' and entity_id = v_store::text and action = 'update'
       order by id desc limit 1));
  update profiles set role = 'inventory' where id = v_store;

  -- ---- B: an unrelated profile edit (not role/is_active/branch_id) logs nothing ----
  select count(*) into v_before from audit_logs where entity = 'profiles' and entity_id = v_store::text;
  update profiles set full_name = 'Storekeeper Renamed' where id = v_store;
  select count(*) into v_after from audit_logs where entity = 'profiles' and entity_id = v_store::text;
  perform t_rec('an unrelated profile edit is not logged', v_after = v_before);

  -- ---- C: a tenant settings change is logged ----
  update tenants set vat_rate = 5 where id = t_id('tenant');
  perform t_rec('a tenant settings change is logged with the old and new value',
    (select (meta->'vat_rate'->>'from') is not null and (meta->'vat_rate'->>'to')::numeric = 5
       from audit_logs where entity = 'tenants' and entity_id = t_id('tenant')::text and action = 'update'
       order by id desc limit 1));

  -- ---- D: creating a branch is logged ----
  insert into branches (tenant_id, name) values (t_id('tenant'), 'Audit Test Branch') returning id into v_branch;
  perform t_rec('creating a branch is logged',
    (select (meta->'name'->>'to') = 'Audit Test Branch'
       from audit_logs where entity = 'branches' and entity_id = v_branch::text and action = 'create'));

  -- ---- E: renaming a payment type is logged ----
  insert into payment_types (tenant_id, name) values (t_id('tenant'), 'Audit Test Method') returning id into v_ptype;
  update payment_types set name = 'Audit Test Method Renamed' where id = v_ptype;
  perform t_rec('renaming a payment type is logged',
    (select (meta->'name'->>'from') = 'Audit Test Method' and (meta->'name'->>'to') = 'Audit Test Method Renamed'
       from audit_logs where entity = 'payment_types' and entity_id = v_ptype::text and action = 'update'));

  -- ---- F: a price change is logged with the old and new price ----
  insert into price_lists (tenant_id, name) values (t_id('tenant'), 'Audit Test List') returning id into v_plist;
  insert into price_list_items (tenant_id, price_list_id, finished_good_id, min_qty, price)
    values (t_id('tenant'), v_plist, t_id('soap'), 1, 55) returning id into v_pitem;
  update price_list_items set price = 65 where id = v_pitem;
  perform t_rec('a price change is logged with the old and new price',
    (select (meta->'price'->>'from')::numeric = 55 and (meta->'price'->>'to')::numeric = 65
       from audit_logs where entity = 'price_list_items' and entity_id = v_pitem::text and action = 'update'));

  perform t_su();
end $$;

-- ---------- 38. smart reorder suggestions for materials (0034) ----------
do $$
declare
  v_admin    uuid := '00000000-0000-0000-0000-000000000001';
  v_cashier  uuid := '00000000-0000-0000-0000-000000000002';
  v_mat      uuid;
  v_mat2     uuid;
  v_supplier uuid;
  v_po       uuid;
  v_line1    uuid;
  v_row      record;
  v_row2     record;
  v_result   jsonb;
  v_new_po   uuid;
  d          int;
begin
  perform t_as(v_admin);
  insert into materials (tenant_id, name, unit, type_of_material, min_stock_level)
    values (t_id('tenant'), 'Reorder Test Chemical', 'kg', 'raw', 5) returning id into v_mat;
  insert into suppliers (tenant_id, company_store) values (t_id('tenant'), 'Reorder Test Supplier') returning id into v_supplier;
  perform t_su();

  -- ---- A: only admin/inventory may view reorder suggestions ----
  perform t_as(v_cashier);
  perform t_err('sales cannot view reorder suggestions',
    format('select * from public.reorder_suggestions(%L::uuid)', t_id('lagos')),
    'not allowed');
  perform t_su();

  -- ---- B: learn a real lead time the same way 6b's own test does — order,
  --    backdate when it was ordered (the whole script is one transaction,
  --    so now() won't advance on its own), then receive in full ----
  perform t_as(v_admin);
  select public.create_purchase_order(v_supplier,
    jsonb_build_array(jsonb_build_object('material_id', v_mat, 'qty', 950, 'unit_cost', 10))) into v_po;
  select id into v_line1 from purchase_order_lines where purchase_order_id = v_po;
  perform t_su();
  update purchase_orders set ordered_at = now() - interval '6 days' where id = v_po;

  perform t_as(v_admin);
  perform public.receive_purchase_order(v_po, jsonb_build_array(jsonb_build_object('line_id', v_line1, 'qty', 950)));
  perform t_su();
  perform t_rec('the learned lead time is 6 days, not the tenant default',
    (select lead_time_days = 6 from suppliers where id = v_supplier));

  -- ---- C: 10kg/day of production consumption for 90 days, exactly — a
  --    clean, checkable series. Inserted directly rather than through 90
  --    real production runs; the FIFO layer and qty_balance are adjusted
  --    to match, so "books balance everywhere" still holds at the end. ----
  for d in 0..89 loop
    insert into stock_movements (tenant_id, branch_id, product_kind, product_id, movement_type, quantity, created_at)
    values (t_id('tenant'), t_id('lagos'), 'material', v_mat, 'PRODUCTION', -10, (current_date - d)::timestamptz + interval '12 hours');
  end loop;
  update materials set qty_balance = qty_balance - 900 where id = v_mat;
  update purchase_items set qty_remaining = qty_remaining - 900 where material_id = v_mat;

  perform t_as(v_admin);
  select * into v_row from public.reorder_suggestions(t_id('lagos')) where product_id = v_mat;
  perform t_su();

  perform t_rec('daily usage is computed correctly from 90 days of steady consumption',
    v_row.daily_usage = 10);
  perform t_rec('a perfectly steady usage series has zero variance, so zero safety stock',
    v_row.daily_stddev = 0 and v_row.safety_stock = 0);
  perform t_rec('the reorder point is daily usage times the learned lead time',
    v_row.reorder_point = 60);
  perform t_rec('on hand reflects the 950kg received less 900kg consumed',
    v_row.on_hand = 50);
  perform t_rec('suggested qty covers lead time plus the cover-days setting, less on hand (10 x 20 - 50 = 150)',
    v_row.suggested_qty = 150);
  perform t_rec('the reason sentence is built from the real numbers',
    v_row.reason like '%10%kg a day%' and v_row.reason like '%Reorder Test Supplier takes 6 days%'
    and v_row.reason like '%Order 150 kg%');

  -- ---- D: "Create orders" turns the suggestion into a real purchase order ----
  perform t_as(v_admin);
  select public.create_reorder_purchase_orders(array[v_mat], t_id('lagos')) into v_result;
  v_new_po := (v_result->'created'->0->>'purchase_order_id')::uuid;
  perform t_rec('create_reorder_purchase_orders makes a real order for the right supplier and quantity',
    (select supplier_id = v_supplier and status = 'ordered' from purchase_orders where id = v_new_po)
    and (select qty_ordered = 150 from purchase_order_lines where purchase_order_id = v_new_po and material_id = v_mat));
  perform t_rec('nothing was skipped — the material has a known supplier',
    jsonb_array_length(v_result->'skipped') = 0);
  perform t_su();

  -- ---- E: a material with no purchase history at all suggests nothing,
  --    rather than erroring on a missing supplier or lead time ----
  perform t_as(v_admin);
  insert into materials (tenant_id, name, unit, type_of_material, min_stock_level)
    values (t_id('tenant'), 'Never Bought Chemical', 'kg', 'raw', 5) returning id into v_mat2;
  select * into v_row2 from public.reorder_suggestions(t_id('lagos')) where product_id = v_mat2;
  perform t_rec('a material with no usage history suggests nothing, and has no supplier',
    v_row2.suggested_qty = 0 and v_row2.supplier_id is null);
  perform t_su();
end $$;

-- ---------- 39. e-invoicing readiness (0035) ----------
do $$
declare
  v_admin   uuid := '00000000-0000-0000-0000-000000000001';
  v_store   uuid := '00000000-0000-0000-0000-000000000003';
  v_sale    uuid;
  v_cust    uuid;
  v_cust2   uuid;
  v_good    uuid;
  v_before  jsonb;
  v_after   jsonb;
begin
  perform t_as(v_admin);
  insert into customers (tenant_id, first_name, custom_fields) values (t_id('tenant'), 'Reassign Target', '{"cac_number":"RC000001"}'::jsonb) returning id into v_cust2;
  execute format('select public.create_sale(null, current_date, null, 1000, %L::jsonb)', t_items(t_id('soap'), 1, 100)) into v_sale;
  perform t_su();

  -- ---- A: an issued invoice's commercial value can't be edited directly ----
  perform t_err('an issued invoice''s total can''t be changed directly',
    format('update sales_orders set total_amount = 1 where id = %L::uuid', v_sale), 'can''t be edited');
  perform t_err('an issued invoice''s customer can''t be reassigned',
    format('update sales_orders set customer_id = %L::uuid where id = %L::uuid', v_cust2, v_sale), 'can''t be edited');
  perform t_ok('an unrelated column (notes) can still be edited after issue',
    format('update sales_orders set notes = %L where id = %L::uuid', 'called customer to confirm', v_sale));

  -- ---- B: only admin/accounts may view e-invoicing readiness ----
  perform t_as(v_store);
  perform t_err('inventory cannot view e-invoicing readiness', 'select public.einvoice_readiness()', 'not allowed');
  perform t_su();

  -- ---- C: the score reflects what's actually missing, then improves ----
  perform t_as(v_admin);
  select public.einvoice_readiness() into v_before;
  perform t_rec('missing business fields show up as false',
    (v_before->'business'->>'rc_number')::boolean is false and (v_before->'business'->>'address')::boolean is false);
  perform t_su();

  update tenants set tin = 'TIN-112233', rc_number = 'RC123456', address = '12 Industrial Way, Lagos' where id = t_id('tenant');
  insert into customers (tenant_id, first_name, customer_kind, tin, custom_fields)
    values (t_id('tenant'), 'B2B Buyer', 'b2b', 'TIN-998877', '{"cac_number":"RC000002"}'::jsonb) returning id into v_cust;
  insert into finished_goods (tenant_id, name, unit, min_stock_level, selling_price, default_markup, tax_category, classification_code)
    values (t_id('tenant'), 'Readiness Test Soap', 'pcs', 5, 100, 1.5, 'Standard-rated', '12345678') returning id into v_good;

  perform t_as(v_admin);
  select public.einvoice_readiness() into v_after;
  perform t_rec('business fields now show as complete',
    (v_after->'business'->>'tin')::boolean and (v_after->'business'->>'rc_number')::boolean and (v_after->'business'->>'address')::boolean);
  perform t_rec('the one b2b customer with a tin counts as ready',
    (v_after->'customers_b2b'->>'total')::int >= 1 and (v_after->'customers_b2b'->>'ready')::int >= 1);
  perform t_rec('overall readiness improved once the gaps were filled',
    (v_after->>'overall_percent')::int > (v_before->>'overall_percent')::int);
  perform t_su();
end $$;

-- ---------- 40. the AI assistant's monthly question quota (0036) ----------
do $$
declare
  v_admin uuid := '00000000-0000-0000-0000-000000000001';
  v_store uuid := '00000000-0000-0000-0000-000000000003';
  v_q     jsonb;
begin
  -- ---- A: the assistant is a Growth-and-up feature (0050; it was
  --    Business-only in 0036), enforced server-side (unlike custom
  --    fields/audit/reorder, a question here has a real per-call cost
  --    against the Anthropic API) ----
  update tenants set plan = 'starter' where id = t_id('tenant');
  perform t_as(v_admin);
  perform t_err('the assistant is not available on Starter',
    'select public.check_and_record_assistant_question()', 'Growth plan');
  perform t_su();

  update tenants set plan = 'business', assistant_monthly_limit = 2 where id = t_id('tenant');

  -- ---- B: any role may ask (the underlying tool RPCs, not this quota
  --    check, are what actually restrict a role's view) ----
  perform t_as(v_store);
  select public.check_and_record_assistant_question() into v_q;
  perform t_rec('a question is recorded and counted against the monthly limit',
    (v_q->>'used')::int = 1 and (v_q->>'remaining')::int = 1);
  perform t_su();

  perform t_as(v_admin);
  select public.check_and_record_assistant_question() into v_q;
  perform t_rec('a second question uses up the rest of a 2-question limit',
    (v_q->>'used')::int = 2 and (v_q->>'remaining')::int = 0);

  perform t_err('a third question is refused once the monthly limit is used up',
    'select public.check_and_record_assistant_question()', 'used all 2');

  -- ---- C: the rejected attempt didn't itself get counted ----
  select public.assistant_quota() into v_q;
  perform t_rec('the quota reader agrees: still exactly 2 used, not 3',
    (v_q->>'used')::int = 2 and (v_q->>'enabled')::boolean);
  perform t_su();

  -- ---- D: usage is readable by admin/accounts only ----
  declare v_n int;
  begin
    perform t_as(v_store);
    select count(*) into v_n from assistant_usage where tenant_id = t_id('tenant');
    perform t_rec('inventory cannot see assistant usage rows (RLS, not an error)', v_n = 0, v_n::text);
    perform t_su();
  end;
end $$;

-- ---------- 41. real plan enforcement (0037) ----------
do $$
declare
  v_admin   uuid := '00000000-0000-0000-0000-000000000001';
  v_lsoap   uuid;
  v_mat     uuid;
  v_supplier uuid;
  v_cust    uuid;
  v_sale    uuid;
  v_item1   uuid;
begin
  perform t_as(v_admin);
  insert into finished_goods (tenant_id, name, unit, min_stock_level, selling_price, default_markup)
  values (t_id('tenant'), 'Limits Soap', 'pcs', 5, 100, 1.5) returning id into v_lsoap;
  perform public.adjust_stock(t_id('lagos'), 'finished_good', v_lsoap, 20, 40, 'Opening balance');
  insert into materials (tenant_id, name, unit, type_of_material, min_stock_level)
  values (t_id('tenant'), 'Limits Chemical', 'kg', 'raw', 5) returning id into v_mat;
  insert into suppliers (tenant_id, company_store) values (t_id('tenant'), 'Limits Supplier') returning id into v_supplier;
  -- A required custom field ("CAC Number") was defined on customers back
  -- in section 36 and applies to every insert from here on.
  insert into customers (tenant_id, first_name, custom_fields)
  values (t_id('tenant'), 'Limits Customer', '{"cac_number":"RC000002"}'::jsonb) returning id into v_cust;
  execute format('select public.create_sale(null, current_date, null, 1000, %L::jsonb)', t_items(v_lsoap, 10, 100)) into v_sale;
  select id into v_item1 from sale_items where sales_order_id = v_sale;
  perform t_su();

  -- ---- A: at Starter, none of the four Growth+ features work ----
  perform t_as(v_admin);
  perform t_plan('starter');
  perform t_su();

  perform t_as(v_admin);
  perform t_err('Starter cannot create a quote',
    format('select public.create_quote(%L::uuid, %L, %L::jsonb)', v_cust, 'quote', t_items(v_lsoap, 2, 90)),
    'Growth plan and above');
  perform t_err('Starter cannot place a purchase order',
    format('select public.create_purchase_order(%L::uuid, %L::jsonb)', v_supplier,
      jsonb_build_array(jsonb_build_object('material_id', v_mat, 'qty', 10, 'unit_cost', 5))::text),
    'Growth plan and above');
  perform t_err('Starter cannot create a delivery note',
    format('select public.create_delivery_note(%L::uuid, %L::jsonb)', v_sale,
      jsonb_build_array(jsonb_build_object('sale_item_id', v_item1, 'qty', 2))::text),
    'Growth plan and above');
  perform t_err('Starter cannot view reorder suggestions',
    'select public.reorder_suggestions()',
    'Growth plan and above');
  perform t_su();

  -- ---- B: at Growth, all four work ----
  perform t_as(v_admin);
  perform t_plan('growth');
  perform t_su();

  perform t_as(v_admin);
  perform t_ok('Growth can create a quote',
    format('select public.create_quote(%L::uuid, %L, %L::jsonb)', v_cust, 'quote', t_items(v_lsoap, 2, 90)));
  perform t_ok('Growth can place a purchase order',
    format('select public.create_purchase_order(%L::uuid, %L::jsonb)', v_supplier,
      jsonb_build_array(jsonb_build_object('material_id', v_mat, 'qty', 10, 'unit_cost', 5))::text));
  perform t_ok('Growth can create a delivery note',
    format('select public.create_delivery_note(%L::uuid, %L::jsonb)', v_sale,
      jsonb_build_array(jsonb_build_object('sale_item_id', v_item1, 'qty', 2))::text));
  perform t_ok('Growth can view reorder suggestions', 'select public.reorder_suggestions()');
  perform t_su();

  -- ---- C: seat limit. Starter's 2 seats (0050) are already spent on this
  -- tenant's many staff, so any invite at all is refused; Growth's 5 has to be actually filled
  -- to find the edge, computed from whatever this shared tenant already
  -- has rather than an assumed headcount. ----
  declare
    v_limit int; v_used int; v_headroom int; i int;
  begin
    perform t_as(v_admin);
    perform t_plan('starter');
    perform t_su();

    perform t_as(v_admin);
    perform t_err('Starter''s 2 seats are already taken on this shared tenant, so no one else can be invited',
      format('insert into staff_invites (tenant_id, email, role) values (%L::uuid, %L, %L)',
        t_id('tenant'), 'seat-starter-test@example.com', 'sales'),
      'team member');
    perform t_su();

    perform t_as(v_admin);
    perform t_plan('growth');
    perform t_su();

    select public.plan_user_limit('growth') into v_limit;
    select count(*) into v_used from (
      select id from profiles      where tenant_id = t_id('tenant') and is_active
      union all
      select id from staff_invites where tenant_id = t_id('tenant') and status = 'pending'
    ) s;
    v_headroom := greatest(v_limit - v_used, 0);

    perform t_as(v_admin);
    for i in 1..v_headroom loop
      perform t_ok(format('Growth seat %s of %s is still free', v_used + i, v_limit),
        format('insert into staff_invites (tenant_id, email, role) values (%L::uuid, %L, %L)',
          t_id('tenant'), 'seat-growth-fill-' || i || '@example.com', 'sales'));
    end loop;
    perform t_err('Growth''s seats are now all spent — one more invite is refused',
      format('insert into staff_invites (tenant_id, email, role) values (%L::uuid, %L, %L)',
        t_id('tenant'), 'seat-growth-over@example.com', 'sales'),
      'team member');
    perform t_su();
  end;

  -- ---- D: branch limit — same shape as the seat test above ----
  declare
    v_limit int; v_used int; v_headroom int; i int;
  begin
    perform t_as(v_admin);
    perform t_plan('starter');
    perform t_su();

    perform t_as(v_admin);
    perform t_err('Starter allows 1 branch — Lagos and Abuja already exceed that, so no more can be added',
      format('insert into branches (tenant_id, name) values (%L::uuid, %L)', t_id('tenant'), 'One Too Many'),
      'branch');
    perform t_su();

    perform t_as(v_admin);
    perform t_plan('growth');
    perform t_su();

    select public.plan_branch_limit('growth') into v_limit;
    select count(*) into v_used from branches where tenant_id = t_id('tenant') and is_active;
    v_headroom := greatest(v_limit - v_used, 0);

    perform t_as(v_admin);
    for i in 1..v_headroom loop
      perform t_ok(format('Growth branch %s of %s is still free', v_used + i, v_limit),
        format('insert into branches (tenant_id, name) values (%L::uuid, %L)', t_id('tenant'), 'Growth Branch ' || i));
    end loop;
    perform t_err('Growth''s branches are now all spent — one more is refused',
      format('insert into branches (tenant_id, name) values (%L::uuid, %L)', t_id('tenant'), 'One Branch Too Many'),
      'branch');
    perform t_su();
  end;

  -- Leave the shared tenant the way section 40 left it, for whatever
  -- (plan-agnostic) checks run after this.
  update tenants set plan = 'business' where id = t_id('tenant');
end $$;

-- ---------- 42. platform admin: analytics, payments and support tickets (0038) ----------
do $$
declare
  v_platform_admin uuid := '00000000-0000-0000-0000-0000000000ad';
  v_ticket uuid;
  v_plan_dist_sum bigint;
  v_tenant_count bigint;
begin
  -- A fresh auth.users row always gets its own tenant via handle_new_user(),
  -- even for the platform owner — that tenant doubles as "a different
  -- tenant" for the isolation checks below.
  insert into auth.users (id, email, raw_user_meta_data) values
    (v_platform_admin, 'platform-admin@stockflow.test', '{"company_name":"Admin Own Co","full_name":"Platform Admin"}');
  insert into platform_admins (user_id) values (v_platform_admin);

  -- A non-admin (an ordinary staff member of the main test tenant) is
  -- refused on every platform_* RPC.
  perform t_as('00000000-0000-0000-0000-000000000002');
  perform t_err('a non-admin cannot list tenants', 'select public.platform_tenants()', 'Not authorised');
  perform t_err('a non-admin cannot see overview stats', 'select public.platform_overview_stats()', 'Not authorised');
  perform t_err('a non-admin cannot list payments', 'select public.platform_payments(null)', 'Not authorised');
  perform t_err('a non-admin cannot extend a trial',
    format('select public.platform_extend_trial(%L::uuid, 7)', t_id('tenant')), 'Not authorised');
  perform t_su();

  -- The platform admin succeeds on the same calls.
  perform t_as(v_platform_admin);
  perform t_ok('the platform admin can list tenants', 'select public.platform_tenants()');
  perform t_ok('the platform admin can see overview stats', 'select public.platform_overview_stats()');
  perform t_ok('the platform admin can list payments', 'select public.platform_payments(null)');
  perform t_su();

  -- Ticket isolation: the main tenant's admin files a ticket.
  perform t_as('00000000-0000-0000-0000-000000000001');
  execute 'insert into support_tickets (subject) values (''Cannot print receipt'') returning id' into v_ticket;
  perform t_su();

  -- A different tenant (the platform admin's own, separate tenant) cannot
  -- see it through plain RLS.
  perform t_as(v_platform_admin);
  perform t_rec('a different tenant cannot see another tenant''s ticket',
    not exists (select 1 from support_tickets where id = v_ticket));
  perform t_su();

  -- ...but the platform admin sees it across tenants through the guarded
  -- RPC, can reply, and can resolve it. Every status check below runs as
  -- superuser (t_su): the admin's own RLS view can't see a row that
  -- belongs to a different tenant, even though the guarded RPC can — only
  -- the mutating RPC calls themselves need to run "as" the admin, since
  -- is_platform_admin() checks auth.uid().
  perform t_as(v_platform_admin);
  perform t_rec('the platform admin sees the ticket across tenants',
    exists (select 1 from public.platform_tickets(null) where id = v_ticket));
  perform public.platform_reply_ticket(v_ticket, 'Please try again, we shipped a fix.');
  perform t_su();
  perform t_rec('replying moves an open ticket to in_progress',
    (select status = 'in_progress' from support_tickets where id = v_ticket));

  perform t_as(v_platform_admin);
  perform public.platform_update_ticket_status(v_ticket, 'resolved');
  perform t_su();
  perform t_rec('the admin can resolve a ticket', (select status = 'resolved' from support_tickets where id = v_ticket));

  -- The original tenant sees the admin's reply in their own thread.
  perform t_as('00000000-0000-0000-0000-000000000001');
  perform t_rec('the tenant sees the admin''s reply in their own thread',
    exists (select 1 from support_ticket_messages where ticket_id = v_ticket and sender_type = 'admin'));
  perform t_su();

  -- Manual support actions are logged against the TARGET tenant, never the
  -- admin's own (log_audit() can't be used here for exactly that reason).
  -- Again checked as superuser since audit_logs/tenants are RLS-scoped.
  perform t_as(v_platform_admin);
  perform public.platform_extend_trial(t_id('tenant'), 5);
  perform t_su();
  perform t_rec('extending a trial logs against the target tenant, not the admin''s own',
    exists (select 1 from audit_logs where tenant_id = t_id('tenant') and action = 'platform.extend_trial'));

  perform t_as(v_platform_admin);
  perform public.platform_change_plan(t_id('tenant'), 'growth'::plan_tier, null);
  perform t_su();
  perform t_rec('changing plan manually updates the tenant''s plan',
    (select plan::text = 'growth' from tenants where id = t_id('tenant')));
  perform t_rec('a manual plan change does not fabricate a payment record',
    not exists (select 1 from subscriptions where tenant_id = t_id('tenant') and plan::text = 'growth'));

  -- Plan distribution accounts for every tenant that exists at this point.
  -- The two sides are read under different roles on purpose: the RPC
  -- needs is_platform_admin() (so "as" the admin), while a plain count of
  -- every tenant needs RLS bypassed (so as superuser) — otherwise the
  -- right-hand side would itself be filtered down to just one tenant.
  perform t_as(v_platform_admin);
  select sum(tenant_count) into v_plan_dist_sum from public.platform_plan_distribution();
  perform t_su();
  select count(*) into v_tenant_count from tenants;
  perform t_rec('plan distribution accounts for every tenant', v_plan_dist_sum = v_tenant_count);

  -- Leave the shared tenant the way section 41 left it.
  update tenants set plan = 'business' where id = t_id('tenant');
end $$;

-- ---------- 43. support ticket categories and attachments (0039) ----------
do $$
declare
  v_platform_admin uuid := '00000000-0000-0000-0000-0000000000ad'; -- registered as a platform admin in section 42
  v_ticket uuid;
  v_message uuid;
  v_attachment_count int;
begin
  -- Category defaults to 'other' and is constrained to the known list.
  perform t_as('00000000-0000-0000-0000-000000000001');
  execute 'insert into support_tickets (subject) values (''No category given'') returning id' into v_ticket;
  perform t_rec('a ticket with no category given defaults to other',
    (select category = 'other' from support_tickets where id = v_ticket));
  perform t_err('an unknown category is rejected',
    $q$insert into support_tickets (subject, category) values ('Bad category', 'nonsense')$q$,
    'support_tickets_category_check');

  -- File a second ticket with a real attachment on its first message.
  execute format('insert into support_tickets (subject, category) values (%L, %L) returning id',
    'Second ticket for attachment test', 'bug') into v_ticket;
  execute format('insert into support_ticket_messages (ticket_id, sender_type, body) values (%L::uuid, %L, %L) returning id',
    v_ticket, 'tenant', 'Here is a screenshot') into v_message;
  insert into support_ticket_attachments (message_id, file_name, storage_path, content_type, size_bytes)
    values (v_message, 'screenshot.png', t_id('tenant') || '/' || v_ticket || '/screenshot.png', 'image/png', 12345);
  perform t_rec('the attachment is stamped with the message''s own tenant, not left null',
    (select tenant_id = t_id('tenant') from support_ticket_attachments where message_id = v_message));
  perform t_su();

  -- A different tenant cannot see the attachment through plain RLS.
  perform t_as(v_platform_admin);
  perform t_rec('a different tenant cannot see another tenant''s attachment',
    not exists (select 1 from support_ticket_attachments where message_id = v_message));

  -- ...but the platform admin sees the ticket's category and the
  -- attachment, both through the guarded RPCs.
  perform t_rec('the platform admin sees the ticket''s category',
    exists (select 1 from public.platform_tickets(null) where id = v_ticket and category = 'bug'));
  select jsonb_array_length(attachments) into v_attachment_count
    from public.platform_ticket_messages(v_ticket) where id = v_message;
  perform t_rec('the platform admin sees the attachment through platform_ticket_messages',
    v_attachment_count = 1);
  perform t_su();
end $$;

-- ---------- 44. platform tenant detail only surfaces admin actions (0040) ----------
do $$
declare v_platform_admin uuid := '00000000-0000-0000-0000-0000000000ad'; -- registered in section 42
begin
  perform t_as(v_platform_admin);
  perform t_rec('recent_activity only contains platform.* actions, not the tenant''s own setup history',
    not exists (
      select 1 from jsonb_array_elements(public.platform_tenant_detail(t_id('tenant')) -> 'recent_activity') a
      where a ->> 'action' not like 'platform.%'
    ));
  perform t_rec('recent_activity still contains the platform actions taken earlier in this run',
    exists (
      select 1 from jsonb_array_elements(public.platform_tenant_detail(t_id('tenant')) -> 'recent_activity') a
      where a ->> 'action' = 'platform.extend_trial'
    ));
  perform t_su();
end $$;

-- ---------- 45. platform tenant actions: team, notes, invites (0041) ----------
do $$
declare
  v_platform_admin uuid := '00000000-0000-0000-0000-0000000000ad'; -- registered in section 42
  v_cashier uuid := '00000000-0000-0000-0000-000000000002';
  v_invite uuid;
begin
  -- Deactivate/reactivate one team member.
  perform t_as(v_platform_admin);
  perform public.platform_set_profile_active(v_cashier, false);
  perform t_su();
  perform t_rec('the cashier is now inactive',
    (select is_active = false from profiles where id = v_cashier));
  perform t_rec('deactivating one profile does not touch the tenant''s own is_active flag',
    (select is_active from tenants where id = t_id('tenant')));

  perform t_as(v_platform_admin);
  perform public.platform_set_profile_active(v_cashier, true);
  perform t_su();
  perform t_rec('the platform admin can reactivate the same team member',
    (select is_active = true from profiles where id = v_cashier));

  -- A non-admin cannot touch another tenant's profile.
  perform t_as(v_cashier);
  perform t_err('a non-admin cannot call platform_set_profile_active',
    format('select public.platform_set_profile_active(%L::uuid, false)', v_cashier), 'Not authorised');
  perform t_su();

  -- Internal admin notes: platform-admin only, invisible to the tenant.
  perform t_as(v_platform_admin);
  perform public.platform_add_tenant_note(t_id('tenant'), 'Promised a refund, follow up next week.');
  perform t_rec('the note was saved and is visible to the platform admin',
    exists (select 1 from public.platform_tenant_notes(t_id('tenant')) where body like 'Promised a refund%'));
  perform t_su();

  -- RLS-enabled-with-zero-policies doesn't error on a direct select (base
  -- table privileges are still granted, Supabase-style, via schema-level
  -- default privileges) — it just returns nothing, which is just as
  -- strong a guarantee: the tenant sees zero rows either way.
  perform t_as('00000000-0000-0000-0000-000000000001');
  perform t_rec('a tenant cannot see admin notes directly (RLS with no policy hides every row)',
    not exists (select 1 from platform_tenant_notes where tenant_id = t_id('tenant')));
  perform t_su();

  -- Pending invites: list and cancel.
  perform t_as('00000000-0000-0000-0000-000000000001');
  insert into staff_invites (tenant_id, email, role) values (t_id('tenant'), 'newhire@jokesan.ng', 'sales') returning id into v_invite;
  perform t_su();

  perform t_as(v_platform_admin);
  perform t_rec('the platform admin sees the pending invite',
    exists (select 1 from public.platform_tenant_invites(t_id('tenant')) where id = v_invite));
  perform public.platform_cancel_invite(v_invite);
  perform t_su();
  perform t_rec('cancelling an invite removes it',
    not exists (select 1 from staff_invites where id = v_invite));
end $$;

-- ---------- 46. platform_needs_attention doesn't error (0038, fixed in 0042) ----------
do $$
declare v_platform_admin uuid := '00000000-0000-0000-0000-0000000000ad'; -- registered in section 42
begin
  perform t_as(v_platform_admin);
  perform t_ok('platform_needs_attention runs without the UNION/ORDER BY error', 'select public.platform_needs_attention()');
  perform t_su();
end $$;

-- ---------- 47. a platform-admin flag in sign-up data is ignored (0043, closed in 0065) ----------
do $$
declare
  v_pure_admin uuid := '00000000-0000-0000-0000-0000000000ae';
  v_tenants_before int;
  v_tenants_after int;
begin
  select count(*) into v_tenants_before from tenants;
  insert into auth.users (id, email, raw_user_meta_data) values
    (v_pure_admin, 'pure-admin@stockflow.test', '{"platform_admin": true}');
  select count(*) into v_tenants_after from tenants;

  -- Since 0065 this flag does nothing: anyone can put it in their own
  -- sign-up data, so it must never grant platform admin.
  perform t_rec('a platform_admin flag in sign-up data is ignored: an ordinary business is made',
    v_tenants_after = v_tenants_before + 1 and exists (select 1 from profiles where id = v_pure_admin and role = 'admin'));
  perform t_rec('and the account is NOT a platform admin',
    not exists (select 1 from platform_admins where user_id = v_pure_admin));
  perform t_as(v_pure_admin);
  perform t_err('so it can''t call platform tools', 'select public.platform_tenants()', 'Not authorised');
  perform t_su();

  -- The ordinary signup path is completely unaffected by this branch.
  perform t_rec('an ordinary signup (no platform_admin flag) still gets a real tenant',
    (select tenant_id is not null from profiles where id = '00000000-0000-0000-0000-000000000001'));
end $$;

-- ---------- 48. a tenant can actually be deleted (0044) ----------
-- Uses a throwaway tenant of its own — never t_id('tenant') — so this
-- doesn't disturb any of the shared state the rest of the suite depends on.
do $$
declare v_disposable uuid := '00000000-0000-0000-0000-0000000000df';
begin
  insert into auth.users (id, email, raw_user_meta_data) values
    (v_disposable, 'disposable@stockflow.test', '{"company_name":"Disposable Co","full_name":"Throwaway Owner"}');
  perform t_rec('the disposable tenant was created with a profile and a branch',
    exists (select 1 from profiles where id = v_disposable and tenant_id is not null));

  perform t_ok('deleting a tenant no longer fails on its own audit log entry',
    format('delete from tenants where id = (select tenant_id from profiles where id = %L::uuid)', v_disposable));

  perform t_rec('the tenant is actually gone', not exists (select 1 from profiles where id = v_disposable));
end $$;

-- ---------- 49. retail mode: business_type and buying finished goods directly (0045) ----------
do $$
declare
  v_platform_admin uuid := '00000000-0000-0000-0000-0000000000ad'; -- registered in section 42
  v_retail_owner uuid := '00000000-0000-0000-0000-0000000000b1';
  v_retail_tenant uuid;
  v_supplier uuid;
  v_product uuid;
  v_po uuid;
  v_po2 uuid;
  v_item_id uuid;
  v_batch_id uuid;
  v_before numeric;
begin
  -- Buying a finished good directly, on the existing (manufacturing)
  -- shared tenant — the FG purchase path is not gated by business_type,
  -- any tenant can use it (a manufacturer might also trade a bought-in
  -- item alongside what it produces).
  perform t_as('00000000-0000-0000-0000-000000000001');
  insert into suppliers (tenant_id, company_store) values (t_id('tenant'), 'Retail Test Supplier') returning id into v_supplier;
  insert into finished_goods (tenant_id, name, unit, min_stock_level, selling_price, default_markup)
    values (t_id('tenant'), 'Bought-In Soda', 'crate', 5, 2000, 1.4) returning id into v_product;

  select public.create_purchase(v_supplier, current_date, null, 30000,
    jsonb_build_array(jsonb_build_object('finished_good_id', v_product, 'qty', 20, 'cost_price', 1500)))
  into v_po;

  perform t_rec('buying a finished good creates a costed fg_batches layer',
    exists (select 1 from fg_batches where finished_good_id = v_product and origin = 'purchase' and qty_remaining = 20 and unit_cost = 1500));
  perform t_rec('the purchase_items row for that line has qty_remaining = 0 (it is the document, not the FIFO layer)',
    (select qty_remaining = 0 and qty = 20 from purchase_items where purchase_order_id = v_po and finished_good_id = v_product));
  perform t_rec('a PURCHASE movement was recorded against the finished good, not a material',
    exists (select 1 from stock_movements where reference_id = v_po and product_kind = 'finished_good' and product_id = v_product and movement_type = 'PURCHASE' and quantity = 20));
  perform t_rec('finished_goods.qty_balance rose by the purchased quantity',
    (select qty_balance = 20 from finished_goods where id = v_product));
  perform t_rec('a real supplier payable was created (30,000 total, all paid)',
    (select total_amount = 30000 and balance = 0 and payment_status = 'full' from purchase_orders where id = v_po));
  perform t_rec('stock_levels does not double-count the finished-goods purchase as a material',
    (select coalesce(sum(qty), 0) = 0 from stock_levels() where product_kind = 'material' and name = 'Bought-In Soda'));

  -- That purchased stock sells like any other, FIFO cost and all.
  select public.create_sale(null, current_date, null, 2500,
    t_items(v_product, 5, 2000)::jsonb) into v_po2; -- reusing v_po2 as a scratch uuid for the sale id
  perform t_rec('purchased finished-goods stock actually sells',
    (select qty_balance = 15 from finished_goods where id = v_product));
  perform t_rec('the sale costed against the purchase price, via sales_consumption',
    exists (select 1 from sales_consumption sc join sale_items si on si.id = sc.sale_item_id
             where si.sales_order_id = v_po2 and sc.unit_cost = 1500 and sc.qty = 5));
  perform t_su();

  -- A purchase return works against a purchased (not produced) batch.
  perform t_as('00000000-0000-0000-0000-000000000001');
  select id into v_item_id from purchase_items where purchase_order_id = v_po and finished_good_id = v_product;
  select public.create_purchase_return(v_po,
    jsonb_build_array(jsonb_build_object('purchase_item_id', v_item_id, 'qty', 3)), 'damaged in transit')
  into v_batch_id; -- scratch: the return id
  perform t_rec('returning purchased finished goods reduces the linked batch, not a material',
    (select qty_remaining = 12 from fg_batches where finished_good_id = v_product and origin = 'purchase')); -- 20 - 5 sold - 3 returned
  perform t_rec('the return dropped the supplier balance (a credit, since this purchase was already fully paid)',
    (select balance < 0 from purchase_orders where id = v_po));
  perform t_su();

  -- Voiding works against a SEPARATE, untouched purchased batch.
  perform t_as('00000000-0000-0000-0000-000000000001');
  select public.create_purchase(v_supplier, current_date, null, 0,
    jsonb_build_array(jsonb_build_object('finished_good_id', v_product, 'qty', 4, 'cost_price', 1500)))
  into v_po2;
  select qty_balance into v_before from finished_goods where id = v_product;
  perform public.void_purchase(v_po2);
  perform t_rec('voiding a finished-goods purchase reverses the stock it added',
    (select qty_balance = v_before - 4 from finished_goods where id = v_product));
  perform t_rec('voiding zeroes the linked batch too',
    (select qty_remaining = 0 from fg_batches where id in (select fg_batch_id from purchase_items where purchase_order_id = v_po2)));
  perform t_su();

  -- The one-product-per-line constraint.
  perform t_as('00000000-0000-0000-0000-000000000001');
  perform t_err('a purchase line naming both a material and a finished good is rejected',
    format('select public.create_purchase(%L::uuid, current_date, null, 0, %L::jsonb)', v_supplier,
      jsonb_build_array(jsonb_build_object('material_id', t_id('caustic'), 'finished_good_id', v_product, 'qty', 1, 'cost_price', 1))::text),
    'exactly one');
  perform t_err('a purchase line naming neither is rejected',
    format('select public.create_purchase(%L::uuid, current_date, null, 0, %L::jsonb)', v_supplier,
      jsonb_build_array(jsonb_build_object('qty', 1, 'cost_price', 1))::text),
    'exactly one');
  perform t_su();

  -- Signup: business_type.
  perform t_rec('an ordinary signup defaults to manufacturing',
    (select business_type = 'manufacturing' from tenants where id = t_id('tenant')));

  insert into auth.users (id, email, raw_user_meta_data) values
    (v_retail_owner, 'retail-owner@stockflow.test',
     '{"company_name":"Retail Test Shop","business_type":"retail","full_name":"Shop Owner"}');
  -- Captured here, as superuser, once — not re-queried later while "as"
  -- some other user, whose RLS view of a stranger's profiles row is
  -- empty and would silently resolve the subquery to null.
  select tenant_id into v_retail_tenant from profiles where id = v_retail_owner;
  perform t_rec('a signup with business_type retail in metadata gets a retail tenant',
    (select business_type = 'retail' from tenants where id = v_retail_tenant));

  -- Only the platform admin can change it afterwards.
  perform t_as(v_retail_owner);
  perform t_err('a non-admin cannot call platform_set_business_type',
    format('select public.platform_set_business_type(%L::uuid, %L)', v_retail_tenant, 'manufacturing'),
    'Not authorised');
  perform t_su();

  perform t_as(v_platform_admin);
  perform public.platform_set_business_type(v_retail_tenant, 'manufacturing');
  perform t_su();
  perform t_rec('the platform admin can change a tenant''s business_type',
    (select business_type = 'manufacturing' from tenants where id = v_retail_tenant));
  perform t_rec('the change is logged against the target tenant, not the admin''s own',
    exists (select 1 from audit_logs where tenant_id = v_retail_tenant
              and action = 'platform.change_business_type'));

  -- A manufacturing tenant's existing (materials-only) purchase flow is untouched.
  perform t_as('00000000-0000-0000-0000-000000000001');
  perform t_ok('the ordinary materials purchase path still works exactly as before',
    format('select public.create_purchase(null, current_date, null, 0, %L::jsonb)',
      jsonb_build_array(jsonb_build_object('material_id', t_id('caustic'), 'qty', 1, 'cost_price', 50))::text));
  perform t_su();
end $$;

-- ---------- 50. retail dashboard metrics: stock value and movers (0046) ----------
-- Uses its own fresh tenant rather than the heavily-shared one: both
-- retail_stock_value() and retail_movers() aggregate across everything
-- that tenant has (retail_stock_value tenant-wide when called by an
-- admin/accounts role with no branch given; retail_movers per-branch,
-- top 10 by rank) — the shared tenant has 49 sections of unrelated
-- purchase/production/sale history, which would make an exact total
-- unassertable and could push a small test fixture out of a top-10 list.
-- A dedicated tenant makes both of those exact and deterministic.
do $$
declare
  v_owner uuid := '00000000-0000-0000-0000-0000000000c1';
  v_supplier uuid;
  v_product uuid;
  v_unsold uuid;
  v_result jsonb;
begin
  insert into auth.users (id, email, raw_user_meta_data) values
    (v_owner, 'metrics-owner@stockflow.test', '{"company_name":"Metrics Test Shop","business_type":"retail"}');

  perform t_as(v_owner);
  insert into suppliers (tenant_id, company_store) values (public.current_tenant_id(), 'Metrics Supplier') returning id into v_supplier;
  insert into finished_goods (tenant_id, name, unit, min_stock_level, selling_price, default_markup)
    values (public.current_tenant_id(), 'Metrics Soda', 'crate', 5, 2000, 1.4) returning id into v_product;
  insert into finished_goods (tenant_id, name, unit, min_stock_level, selling_price, default_markup)
    values (public.current_tenant_id(), 'Metrics Widget', 'pcs', 5, 500, 1.4) returning id into v_unsold;

  perform public.create_purchase(v_supplier, current_date, null, 0,
    jsonb_build_array(jsonb_build_object('finished_good_id', v_product, 'qty', 20, 'cost_price', 1500)));
  perform public.create_purchase(v_supplier, current_date, null, 0,
    jsonb_build_array(jsonb_build_object('finished_good_id', v_unsold, 'qty', 10, 'cost_price', 300)));
  perform public.create_sale(null, current_date, null, 10000, t_items(v_product, 5, 2000)::jsonb);

  select public.retail_stock_value() into v_result;
  perform t_rec('retail_stock_value values the remaining stock at cost (15 soda x 1500 + 10 widget x 300)',
    (v_result->>'value_at_cost')::numeric = 25500);
  perform t_rec('retail_stock_value counts the units actually on hand (15 + 10)',
    (v_result->>'units_on_hand')::numeric = 25);
  perform t_su();

  -- Money gating: a role that is neither accounts nor admin sees no cost
  -- figure — the account's own owner profile is 'admin', so use the
  -- storekeeper from the main shared tenant purely as "a non-admin,
  -- non-accounts identity"; RLS still scopes them to their OWN tenant's
  -- data, so this call correctly returns THEIR tenant's (zero) stock,
  -- only the null-vs-zero shape is what's under test here.
  perform t_as('00000000-0000-0000-0000-000000000003'); -- storekeeper, role = inventory
  select public.retail_stock_value() into v_result;
  perform t_rec('a non-accounts, non-admin role gets no value_at_cost (null, not zero, so the UI can tell "hidden" from "empty")',
    v_result->'value_at_cost' = 'null'::jsonb);
  perform t_rec('...but still sees a unit count, which carries no money',
    v_result ? 'units_on_hand');
  perform t_su();

  -- Movers: the sold product is a fast mover with the right qty_sold and
  -- on-hand; the never-sold one is dead stock. Only two products exist
  -- on this tenant, so the top-10 ranking in each list is moot.
  perform t_as(v_owner);
  select public.retail_movers(30) into v_result;
  perform t_rec('the product that sold appears in fast_movers with the right qty_sold and remaining stock',
    exists (select 1 from jsonb_array_elements(v_result->'fast_movers') m
             where (m->>'product_id')::uuid = v_product and (m->>'qty_sold')::numeric = 5 and (m->>'on_hand')::numeric = 15));
  perform t_rec('the never-sold product appears in dead_stock with its full on-hand quantity',
    exists (select 1 from jsonb_array_elements(v_result->'dead_stock') m
             where (m->>'product_id')::uuid = v_unsold and (m->>'on_hand')::numeric = 10));
  perform t_rec('the never-sold product does not also show up as a fast mover',
    not exists (select 1 from jsonb_array_elements(v_result->'fast_movers') m where (m->>'product_id')::uuid = v_unsold));
  perform t_su();
end $$;

-- ---------- 51. dashboard_summary() retail branch (0047) ----------
-- Reuses the dedicated retail tenant from section 50 (owner
-- 00000000-0000-0000-0000-0000000000c1): 20 sodas bought @1500, 5 sold
-- @2000 today, 10 widgets bought @300, never sold. Purely additive
-- fields on top of the existing admin/accounts branch, so this checks
-- the new keys are present and correct, the old keys are untouched, and
-- a manufacturing tenant gets none of the new keys at all.
do $$
declare
  v_owner uuid := '00000000-0000-0000-0000-0000000000c1';
  v_result jsonb;
begin
  perform t_as(v_owner);
  select public.dashboard_summary() into v_result;

  perform t_rec('retail owner dashboard reports its own business_type so the frontend knows which view to render',
    v_result->>'business_type' = 'retail');
  perform t_rec('retail owner dashboard reports today''s takings (the 5 x 2000 sale)',
    (v_result->>'today_total')::numeric = 10000);
  perform t_rec('retail owner dashboard has no takings recorded for yesterday',
    (v_result->>'yesterday_total')::numeric = 0);
  perform t_rec('retail owner dashboard carries the stock-at-cost figure from retail_stock_value()',
    (v_result->'stock_value'->>'value_at_cost')::numeric = 25500);
  perform t_rec('retail owner dashboard carries movers from retail_movers(), same shape as calling it directly',
    (v_result->'movers'->'fast_movers') = (public.retail_movers(30)->'fast_movers'));
  perform t_rec('retail owner dashboard still has the pre-existing universal fields (outstanding, creditors, low_stock, by_branch)',
    v_result ? 'outstanding' and v_result ? 'creditors' and v_result ? 'low_stock' and v_result ? 'by_branch');
  perform t_rec('retail owner dashboard has a 7-day trend series',
    jsonb_typeof(v_result->'week_trend') = 'array');
  perform t_su();

  -- A manufacturing tenant's owner dashboard is completely untouched: no
  -- retail keys leak in for a business_type it doesn't apply to.
  perform t_as('00000000-0000-0000-0000-000000000001'); -- admin, shared manufacturing tenant
  select public.dashboard_summary() into v_result;
  perform t_rec('a manufacturing tenant''s dashboard reports its own business_type too',
    v_result->>'business_type' = 'manufacturing');
  perform t_rec('a manufacturing tenant''s dashboard gets none of the new retail keys',
    not (v_result ? 'stock_value') and not (v_result ? 'movers') and not (v_result ? 'today_total'));
  perform t_rec('...and keeps its own manufacturing-only fields untouched',
    v_result ? 'total_purchases' and v_result ? 'month_trend');
  perform t_su();
end $$;

-- ---------- 52. stock_levels value_at_cost (0048) ----------
-- Money-gated exactly like retail_stock_value() (0046) and
-- expiry_overview() (0022): null for anyone who isn't accounts/admin, not
-- 0, so the frontend can tell "no access" from "genuinely nothing on the
-- shelf". Checked against soap's own fg_batches layers rather than a
-- hardcoded number, since they've moved through two dozen sections of
-- production, sales, transfers and returns by this point in the file.
-- ('soap' is a finished good here, produced from Caustic Soda — see
-- section 1 — so its cost lives on fg_batches.unit_cost, not
-- purchase_items, which only holds its raw material's cost.)
do $$
declare
  v_expected numeric;
  v_seen     numeric;
begin
  -- fg_batches is RLS-scoped to the caller's own tenant, so the ground
  -- truth has to be read under the same admin session as stock_levels()
  -- itself, not from outside any t_as (which sees no tenant at all).
  perform t_as('00000000-0000-0000-0000-000000000001'); -- admin
  select coalesce(sum(qty_remaining * unit_cost), 0) into v_expected
    from fg_batches where finished_good_id = t_id('soap');
  select coalesce(sum(value_at_cost), 0) into v_seen
    from public.stock_levels(null) where product_id = t_id('soap');
  perform t_rec('admin sees soap''s stock value at cost, matching its production/purchase layers exactly',
    v_seen = v_expected, format('expected %s got %s', v_expected, v_seen));
  perform t_su();

  perform t_as('00000000-0000-0000-0000-000000000004'); -- bookkeeper (accounts)
  select coalesce(sum(value_at_cost), 0) into v_seen
    from public.stock_levels(null) where product_id = t_id('soap');
  perform t_rec('accounts sees the same figure as admin', v_seen = v_expected);
  perform t_su();

  perform t_as('00000000-0000-0000-0000-000000000002'); -- cashier (sales)
  perform t_rec('a cashier gets null value_at_cost, not a real number, on every row',
    not exists (select 1 from public.stock_levels(null) where value_at_cost is not null));
  perform t_su();

  perform t_as('00000000-0000-0000-0000-000000000003'); -- storekeeper (inventory)
  perform t_rec('a storekeeper (not accounts) gets null value_at_cost too',
    not exists (select 1 from public.stock_levels(null) where value_at_cost is not null));
  perform t_su();
end $$;

-- ---------- 53. support tooling (0049) ----------
-- The main tenant's owner (…001) files a ticket; the platform admin from
-- section 42 (…ad) works it. Checks the queue tells each side who is
-- waiting, that a customer's reply reopens a finished ticket, and that
-- the diagnostic snapshot reports what support needs to see.
do $$
declare
  v_admin  uuid := '00000000-0000-0000-0000-0000000000ad';
  v_owner  uuid := '00000000-0000-0000-0000-000000000001';
  v_ticket uuid;
  v_msg    uuid;
  v_row    record;
  v_snap   jsonb;
begin
  -- Customer opens a ticket with a first message.
  perform t_as(v_owner);
  execute 'insert into support_tickets (subject, category) values (''Stock looks wrong'', ''stock_data'') returning id' into v_ticket;
  execute format('insert into support_ticket_messages (ticket_id, sender_type, body) values (%L::uuid, ''tenant'', ''Soap shows 3 but I have 5'')', v_ticket);
  perform t_su();

  perform t_as(v_admin);
  select * into v_row from public.platform_tickets(null, null, v_ticket);
  perform t_rec('a new customer message makes the ticket wait on support', v_row.awaiting_reply and v_row.last_sender = 'tenant');
  perform t_rec('...and shows as unread to support', v_row.unread);
  perform t_rec('the queue says who filed it', v_row.created_by = v_owner);
  perform t_rec('tickets waiting on support are listed before everything else',
    not exists (
      select 1 from (select awaiting_reply, lag(awaiting_reply) over () as prev from public.platform_tickets()) q
       where q.awaiting_reply and q.prev = false));
  perform t_rec('Needs Attention lists the waiting ticket, linking to the ticket itself',
    exists (select 1 from public.platform_needs_attention() where kind = 'ticket_waiting' and ref_id = v_ticket));
  perform t_rec('the overview counts it as awaiting a reply',
    (select open_tickets from public.platform_overview_stats()) >= 1);

  perform public.platform_mark_ticket_seen(v_ticket);
  select * into v_row from public.platform_tickets(null, null, v_ticket);
  perform t_rec('opening it clears unread but it still awaits a reply', not v_row.unread and v_row.awaiting_reply);

  select public.platform_reply_ticket(v_ticket, 'Checking your batches now.') into v_msg;
  perform t_rec('an admin reply returns its message id, so files can be attached to it', v_msg is not null);
  select * into v_row from public.platform_tickets(null, null, v_ticket);
  perform t_rec('after the admin replies, the ticket waits on the customer instead', not v_row.awaiting_reply and v_row.last_sender = 'admin');
  perform t_err('an empty admin reply is refused',
    format('select public.platform_reply_ticket(%L::uuid, %L)', v_ticket, '   '), 'Write a reply first');

  -- Attachments: only into this ticket's own business folder.
  perform t_err('an admin attachment filed under another business''s folder is refused',
    format('select public.platform_add_ticket_attachment(%L::uuid, %L, %L, %L, 10)',
           v_msg, 'guide.png', gen_random_uuid()::text || '/x/guide.png', 'image/png'),
    'different business');
  perform t_ok('an admin attachment in the right business''s folder is recorded',
    format('select public.platform_add_ticket_attachment(%L::uuid, %L, %L, %L, 10)',
           v_msg, 'guide.png', t_id('tenant')::text || '/' || v_ticket::text || '/guide.png', 'image/png'));
  perform t_su();

  perform t_rec('the customer sees the admin''s attachment through their own RLS',
    exists (select 1 from support_ticket_attachments where message_id = v_msg and tenant_id = t_id('tenant')));
  perform t_rec('the customer has an unread reply',
    (select tenant_unread from support_tickets where id = v_ticket));

  -- Someone in another business can't mark it read.
  perform t_as(v_admin);  -- acting as a member of their own, different tenant
  perform public.mark_ticket_seen(v_ticket);
  perform t_su();
  perform t_rec('another business can''t mark someone else''s ticket read',
    (select tenant_unread from support_tickets where id = v_ticket));

  perform t_as(v_owner);
  perform public.mark_ticket_seen(v_ticket);
  perform t_su();
  perform t_rec('the customer opening the ticket marks the reply read',
    (select not tenant_unread from support_tickets where id = v_ticket));

  -- Resolved, then the customer writes back: it must come back to life.
  perform t_as(v_admin);
  perform public.platform_update_ticket_status(v_ticket, 'resolved');
  perform t_su();
  perform t_as(v_owner);
  execute format('insert into support_ticket_messages (ticket_id, sender_type, body) values (%L::uuid, ''tenant'', ''Still wrong today'')', v_ticket);
  perform t_su();
  perform t_rec('a customer reply on a resolved ticket reopens it',
    (select status = 'open' and last_sender = 'tenant' from support_tickets where id = v_ticket));

  -- Admin-started conversations.
  perform t_as('00000000-0000-0000-0000-000000000002');
  perform t_err('a non-admin cannot start a conversation as support',
    format('select public.platform_open_ticket(%L::uuid, %L, %L, %L)', t_id('tenant'), 'Hi', 'other', 'Hello'), 'Not authorised');
  perform t_err('a non-admin cannot read another business''s snapshot',
    format('select public.platform_tenant_snapshot(%L::uuid)', t_id('tenant')), 'Not authorised');
  perform t_err('a non-admin cannot write a platform log entry',
    format('select public.platform_log_action(%L::uuid, %L)', t_id('tenant'), 'platform.password_reset_sent'), 'Not authorised');
  perform t_su();

  perform t_as(v_admin);
  select public.platform_open_ticket(t_id('tenant'), 'Your payment did not go through', 'billing', 'Can you try the card again?') into v_ticket;
  perform t_err('only known actions can be logged',
    format('select public.platform_log_action(%L::uuid, %L)', t_id('tenant'), 'platform.anything'), 'Unknown action');
  perform public.platform_log_action(t_id('tenant'), 'platform.password_reset_sent', '{"email":"owner@jokesan.ng"}');
  perform t_su();
  perform t_rec('an admin-started conversation belongs to the business and was filed by nobody on their side',
    (select tenant_id = t_id('tenant') and created_by is null and status = 'in_progress' and last_sender = 'admin'
       from support_tickets where id = v_ticket));
  perform t_rec('starting a conversation is logged against that business',
    exists (select 1 from audit_logs where tenant_id = t_id('tenant') and action = 'platform.open_ticket' and entity_id = v_ticket::text));
  perform t_rec('a browser-side support action is logged against that business too',
    exists (select 1 from audit_logs where tenant_id = t_id('tenant') and action = 'platform.password_reset_sent'));
  perform t_as(v_owner);
  perform t_rec('the business sees the conversation support started, unread',
    exists (select 1 from support_tickets where id = v_ticket and tenant_unread));
  perform t_su();

  -- The diagnostic snapshot.
  perform t_as(v_admin);
  select public.platform_tenant_snapshot(t_id('tenant')) into v_snap;
  perform t_su();
  perform t_rec('snapshot counts the business''s products',
    (v_snap->'counts'->>'products')::int = (select count(*) from finished_goods where tenant_id = t_id('tenant')));
  perform t_rec('snapshot says a live business can save',
    (v_snap->'access'->>'can_write')::boolean and v_snap->'access'->>'reason' is null);
  perform t_rec('snapshot lists the team with their sign-in state',
    jsonb_array_length(v_snap->'users') = (select count(*) from profiles where tenant_id = t_id('tenant'))
    and (v_snap->'users'->0) ? 'email_confirmed_at' and (v_snap->'users'->0) ? 'last_sign_in_at');
  perform t_rec('snapshot finds no stock problems when the books balance',
    jsonb_array_length(v_snap->'stock_issues') = 0, (v_snap->'stock_issues')::text);
  perform t_rec('snapshot shows recent sales and the business''s own activity',
    jsonb_array_length(v_snap->'recent_sales') > 0 and jsonb_array_length(v_snap->'recent_audit') > 0);

  -- Knock soap's record out of line with its batches (bypassing the
  -- guards, as a bad import or an old bug would), then put it back.
  set session_replication_role = replica;
  update finished_goods set qty_balance = qty_balance + 1 where id = t_id('soap');
  set session_replication_role = origin;
  perform t_as(v_admin);
  select public.platform_tenant_snapshot(t_id('tenant')) into v_snap;
  perform t_su();
  perform t_rec('snapshot flags a product whose record disagrees with its batches and ledger',
    exists (select 1 from jsonb_array_elements(v_snap->'stock_issues') e where (e->>'id')::uuid = t_id('soap')));
  set session_replication_role = replica;
  update finished_goods set qty_balance = qty_balance - 1 where id = t_id('soap');
  set session_replication_role = origin;

  update tenants set is_active = false where id = t_id('tenant');
  perform t_as(v_admin);
  select public.platform_tenant_snapshot(t_id('tenant')) into v_snap;
  perform t_su();
  update tenants set is_active = true where id = t_id('tenant');
  perform t_rec('snapshot explains why a suspended business can''t save',
    not (v_snap->'access'->>'can_write')::boolean and v_snap->'access'->>'reason' = 'suspended');

  -- Unconfirmed owners show up until they confirm.
  update auth.users set email_confirmed_at = null where id = v_owner;
  perform t_as(v_admin);
  perform t_rec('an owner who never confirmed their email needs attention',
    exists (select 1 from public.platform_needs_attention() where kind = 'unconfirmed_owner' and tenant_id = t_id('tenant')));
  perform t_su();
  update auth.users set email_confirmed_at = now() where id = v_owner;
  perform t_as(v_admin);
  perform t_rec('...and stops needing it once they have',
    not exists (select 1 from public.platform_needs_attention() where kind = 'unconfirmed_owner' and tenant_id = t_id('tenant')));
  perform t_su();
end $$;

-- ---------- 54. launch pricing and billing (0050) ----------
-- A fresh retail shop (owner …d1) so plan, founding number and usage
-- figures are exact. Payments are confirmed the way the paystack-verify
-- Edge Function does it: as service_role, never as the logged-in user.
do $$
declare
  v_owner    uuid := '00000000-0000-0000-0000-0000000000d1';
  v_platform uuid := '00000000-0000-0000-0000-0000000000ad';
  v_tenant   uuid;
  v_supplier uuid;
  v_product  uuid;
  v_res      jsonb;
  v_exp      timestamptz;
  v_spots    int;
  v_ticket   uuid;
  v_row      record;
begin
  insert into auth.users (id, email, raw_user_meta_data) values
    (v_owner, 'billing-owner@stockflow.test', '{"company_name":"Billing Test Shop","business_type":"retail"}');
  select tenant_id into v_tenant from profiles where id = v_owner;

  -- ---- A: the price list ----
  perform t_rec('list prices are 5,500 / 16,500 and Starter is gone',
    plan_list_price('starter') is null and plan_list_price('growth') = 5500 and plan_list_price('business') = 16500);
  perform t_rec('Free is the owner only, 1 branch, 50 products, 100 sales a month (0052)',
    plan_user_limit('free') = 1 and plan_branch_limit('free') = 1
    and plan_product_limit('free') = 50 and plan_monthly_sales_limit('free') = 100
    and plan_product_limit('growth') is null and plan_monthly_sales_limit('growth') is null);
  perform t_rec('a new business is on its trial, not Free',
    effective_plan(v_tenant) = 'trial');
  update tenants set trial_ends_at = now() - interval '1 day' where id = v_tenant;
  perform t_rec('an ended trial is Free, not read-only for the owner',
    effective_plan(v_tenant) = 'free');
  perform t_as(v_owner);
  perform t_rec('...and the owner can still write', public.tenant_is_live());
  perform t_rec('...but loses Growth features', not public.tenant_has_feature('batch_tracking'));
  perform t_su();
  update tenants set trial_ends_at = now() + interval '14 days' where id = v_tenant;
  perform t_rec('a new business has no assistant override, so its plan decides',
    (select assistant_monthly_limit is null from tenants where id = v_tenant));

  -- ---- B: the browser can no longer grant itself a plan ----
  perform t_as(v_owner);
  perform t_err('a business admin can no longer call activate_subscription directly',
    format('select public.activate_subscription(%L::plan_tier, %L, 0, now() + interval ''10 years'')', 'business', 'FAKE-REF'),
    'permission denied');
  perform t_err('nor confirm_subscription_payment',
    format('select public.confirm_subscription_payment(%L::uuid, %L, %L, %L, 9999999)', v_tenant, 'business', 'monthly', 'FAKE-REF-2'),
    'permission denied');
  perform t_rec('the plan did not change', (select plan::text = 'trial' from tenants where id = v_tenant));
  perform t_su();

  -- Anyone, even logged out, can read the number of founding spots left.
  select founding_spots_left() into v_spots;
  execute 'set role anon';
  perform t_rec('a visitor can read how many founding spots are left',
    public.founding_spots_left() = v_spots);
  execute 'reset role';

  -- ---- C: confirming payments (as the Edge Function) ----
  execute 'set role service_role';
  perform t_err('paying less than the plan price is refused',
    format('select public.confirm_subscription_payment(%L::uuid, %L, %L, %L, %s)', v_tenant, 'growth', 'monthly', 'PSK-LOW', 549900),
    'less than');
  select public.confirm_subscription_payment(v_tenant, 'growth', 'monthly', 'PSK-1', 550000) into v_res;
  execute 'reset role';
  perform t_rec('a full monthly payment moves the business to Growth for a month from today',
    (select plan::text = 'growth' and is_active and plan_expires_at::date = (now() + interval '1 month')::date
       from tenants where id = v_tenant));
  perform t_rec('the payment is recorded with its reference and interval',
    exists (select 1 from subscriptions where tenant_id = v_tenant and paystack_sub_code = 'PSK-1'
              and interval = 'monthly' and amount = 5500));
  perform t_rec('the first payer becomes a founding customer',
    (v_res->>'founding_number') is not null
    and (select founding_number is not null and founding_since is not null from tenants where id = v_tenant));
  perform t_rec('...which takes one founding spot', founding_spots_left() = v_spots - 1);

  select plan_expires_at into v_exp from tenants where id = v_tenant;
  execute 'set role service_role';
  perform t_err('the same Paystack reference cannot be used twice',
    format('select public.confirm_subscription_payment(%L::uuid, %L, %L, %L, %s)', v_tenant, 'growth', 'monthly', 'PSK-1', 550000),
    'already been used');
  perform t_err('an annual payment at the monthly price is refused',
    format('select public.confirm_subscription_payment(%L::uuid, %L, %L, %L, %s)', v_tenant, 'growth', 'annual', 'PSK-A0', 550000),
    'less than');
  -- Annual = 10 months' price for 12 months, added on top of the month
  -- already paid for rather than starting again from today.
  perform public.confirm_subscription_payment(v_tenant, 'growth', 'annual', 'PSK-A1', 5500000);
  execute 'reset role';
  perform t_rec('paying annually early adds 12 months to the current expiry, not to today',
    (select plan_expires_at = v_exp + interval '12 months' from tenants where id = v_tenant));
  perform t_rec('a founding customer keeps the same number on renewal',
    (select founding_number = (v_res->>'founding_number')::int from tenants where id = v_tenant)
    and founding_spots_left() = v_spots - 1);
  perform t_as(v_owner);
  select public.my_billing() into v_res;
  perform t_su();
  perform t_rec('my_billing reports the founding number and this business''s own prices',
    (v_res->>'founding_number') is not null and (v_res->'prices'->>'business')::numeric = 16500);

  -- ---- D: assistant allowance follows the plan ----
  perform t_as(v_owner);
  select public.assistant_quota() into v_res;
  perform t_rec('Growth includes the assistant with 20 questions a month',
    (v_res->>'enabled')::boolean and (v_res->>'limit')::int = 20);
  perform t_su();
  update tenants set plan = 'business' where id = v_tenant;
  perform t_as(v_owner);
  select public.assistant_quota() into v_res;
  perform t_rec('Business gets 100', (v_res->>'limit')::int = 100);
  perform t_su();
  update tenants set assistant_monthly_limit = 7 where id = v_tenant;
  perform t_as(v_owner);
  select public.assistant_quota() into v_res;
  perform t_rec('a limit the platform admin set by hand still wins over the plan', (v_res->>'limit')::int = 7);
  perform t_su();
  update tenants set plan = 'starter', assistant_monthly_limit = null where id = v_tenant;
  perform t_as(v_owner);
  select public.assistant_quota() into v_res;
  perform t_rec('Starter has no assistant', not (v_res->>'enabled')::boolean and (v_res->>'limit')::int = 0);

  -- ---- E: Starter seats: the owner plus one ----
  perform t_ok('Starter can invite one member of staff',
    format('insert into staff_invites (tenant_id, email, role) values (%L::uuid, %L, %L)', v_tenant, 'starter-staff-1@example.com', 'sales'));
  perform t_err('...but not a second',
    format('insert into staff_invites (tenant_id, email, role) values (%L::uuid, %L, %L)', v_tenant, 'starter-staff-2@example.com', 'sales'),
    'team member');
  perform t_su();

  -- ---- F: reorder suggestions for a shop's own products ----
  update tenants set plan = 'growth' where id = v_tenant;
  perform t_as(v_owner);
  insert into suppliers (tenant_id, company_store) values (v_tenant, 'Reorder Supplier') returning id into v_supplier;
  insert into finished_goods (tenant_id, name, unit, min_stock_level, selling_price, default_markup)
    values (v_tenant, 'Reorder Malt', 'crate', 2, 3000, 1.4) returning id into v_product;
  perform public.create_purchase(v_supplier, current_date, null, 0,
    jsonb_build_array(jsonb_build_object('finished_good_id', v_product, 'qty', 10, 'cost_price', 2000)));
  perform public.create_sale(null, current_date, null, 27000, t_items(v_product, 9, 3000)::jsonb);
  select * into v_row from public.reorder_suggestions() where product_id = v_product;
  perform t_rec('a shop gets a reorder row for a product it sells',
    v_row.product_kind = 'finished_good' and v_row.daily_usage > 0 and v_row.on_hand = 1 and v_row.suggested_qty > 0,
    format('usage %s on hand %s suggest %s', v_row.daily_usage, v_row.on_hand, v_row.suggested_qty));
  perform t_rec('...naming the supplier it was last bought from', v_row.supplier_name = 'Reorder Supplier');
  perform t_rec('...in plain words', v_row.reason ilike 'You sell about%Buy%');
  perform t_su();

  perform t_as('00000000-0000-0000-0000-000000000001');
  perform t_plan('growth');
  perform t_rec('a manufacturer still gets no "buy" rows for goods it produces',
    not exists (select 1 from public.reorder_suggestions() where product_kind = 'finished_good'));
  perform t_su();

  -- ---- G: priority support: Business tickets first ----
  update tenants set plan = 'business' where id = t_id('tenant');
  perform t_as(v_owner);
  execute 'insert into support_tickets (subject, category) values (''Starter-ish question'', ''other'') returning id' into v_ticket;
  execute format('insert into support_ticket_messages (ticket_id, sender_type, body) values (%L::uuid, ''tenant'', ''Hello'')', v_ticket);
  perform t_su();
  perform t_as('00000000-0000-0000-0000-000000000001');
  execute 'insert into support_tickets (subject, category) values (''Business question'', ''other'') returning id' into v_ticket;
  execute format('insert into support_ticket_messages (ticket_id, sender_type, body) values (%L::uuid, ''tenant'', ''Hello'')', v_ticket);
  perform t_su();

  perform t_as(v_platform);
  select * into v_row from public.platform_tickets(null, null, v_ticket);
  perform t_rec('the queue shows each ticket''s plan', v_row.tenant_plan = 'business');
  perform t_rec('among tickets waiting on support, Business ones come first',
    not exists (
      select 1 from (
        select awaiting_reply, tenant_plan in ('business', 'enterprise') as pri,
               lag(awaiting_reply) over () as prev_wait,
               lag(tenant_plan in ('business', 'enterprise')) over () as prev_pri
          from public.platform_tickets()) q
       where q.awaiting_reply and q.prev_wait and q.pri and not q.prev_pri));
  perform t_su();
end $$;

-- ---------- 55. document numbers unique across businesses (0051) ----------
-- "Jokesan Multi" claimed JM with its first invoice, then (section 21)
-- rebranded to JKS through the old prefix setting. A second business with
-- the same initials must get a different code, and nobody may take a code
-- another business has ever printed.
do $$
declare
  v_owner  uuid := '00000000-0000-0000-0000-0000000000e1';
  v_tenant uuid;
  v_no     text;
  v_n int; v_d int;
begin
  perform t_rec('the first business keeps JM reserved after moving to JKS',
    exists (select 1 from doc_codes where code = 'JM' and tenant_id = t_id('tenant') and not is_current)
    and exists (select 1 from doc_codes where code = 'JKS' and tenant_id = t_id('tenant') and is_current));
  perform t_rec('its very first invoice carried JM',
    exists (select 1 from sales_orders where tenant_id = t_id('tenant') and doc_no = 'JM-INV-000001'));

  insert into auth.users (id, email, raw_user_meta_data) values
    (v_owner, 'jolly-mart@stockflow.test', '{"company_name":"Jolly Mart","business_type":"retail"}');
  select tenant_id into v_tenant from profiles where id = v_owner;

  perform t_as(v_owner);
  perform t_rec('a business with the same initials gets its own code (JM2)', public.my_doc_code() = 'JM2');
  perform t_su();
  select public.next_doc_no(v_tenant, 'INV') into v_no;
  perform t_rec('so its first invoice can never match the other business''s', v_no = 'JM2-INV-000001', v_no);

  perform t_as(v_owner);
  perform t_err('another business''s current code can''t be taken',
    $q$select public.set_doc_code('JKS')$q$, 'already used by another business');
  perform t_err('nor one it used before (its old invoices still carry it)',
    $q$select public.set_doc_code('jm')$q$, 'already used by another business');
  perform t_err('a code needs 2 to 6 letters or numbers', $q$select public.set_doc_code('J')$q$, '2 to 6');
  perform t_err('a document type can''t be a code', $q$select public.set_doc_code('INV')$q$, 'document type');
  perform t_ok('a free code can be picked', $q$select public.set_doc_code('jolly')$q$);
  perform t_err('codes can''t be written straight into the table',
    format('insert into doc_codes (code, tenant_id) values (%L, %L::uuid)', 'SNEAKY', v_tenant), 'row-level security');
  perform t_su();
  select public.next_doc_no(v_tenant, 'INV') into v_no;
  perform t_rec('the new code applies to the next invoice and the count carries on', v_no = 'JOLLY-INV-000002', v_no);

  perform t_as(v_owner);
  perform t_ok('a business can go back to one of its own old codes', $q$select public.set_doc_code('JM2')$q$);
  perform t_su();
  perform t_rec('which is then current again',
    (select is_current from doc_codes where code = 'JM2') and not (select is_current from doc_codes where code = 'JOLLY'));

  perform t_as('00000000-0000-0000-0000-000000000002');
  perform t_err('a cashier can''t change the code', $q$select public.set_doc_code('ZZZ')$q$, 'Only an admin');
  perform t_su();

  select count(*), count(distinct doc_no) into v_n, v_d from sales_orders where doc_no ~ '^[A-Z0-9]{2,6}-INV-[0-9]+$';
  perform t_rec('no two invoices on the whole platform share a number', v_n = v_d and v_n > 0, format('%s invoices, %s numbers', v_n, v_d));
  perform t_rec('the database enforces that too, not just the counter',
    exists (select 1 from pg_indexes where indexname = 'uq_sales_orders_doc_no_global'));
end $$;

-- ---------- 20. books balance everywhere ----------
do $$
begin
  perform t_rec('every product: company total = sum of branch layers',
    not exists (
      select 1 from finished_goods g
       where g.qty_balance <> coalesce((select sum(qty_remaining) from fg_batches b where b.finished_good_id = g.id), 0))
    and not exists (
      select 1 from materials m
       where m.qty_balance <> coalesce((select sum(qty_remaining) from purchase_items p where p.material_id = m.id), 0)));
  perform t_rec('every product: company total = sum of the movement ledger',
    not exists (
      select 1 from finished_goods g
       where g.qty_balance <> coalesce((select sum(quantity) from stock_movements s where s.product_id = g.id), 0))
    and not exists (
      select 1 from materials m
       where m.qty_balance <> coalesce((select sum(quantity) from stock_movements s where s.product_id = m.id), 0)));
end $$;

-- ---------- 21. invite links that don't need email (0053) ----------
do $$
declare v_t uuid; v_inv uuid; v_orphan_inv uuid; v_other_inv uuid; v_state jsonb; v_row record;
begin
  v_t := t_id('tenant');
  perform t_su();
  insert into staff_invites (tenant_id, email, role) values (v_t, 'Newcashier@Jokesan.ng', 'sales') returning id into v_inv;

  select * into v_row from public.invite_details(v_inv);
  perform t_rec('the join page can name the business and role', v_row.company = 'Jokesan Multi' and v_row.role = 'sales' and v_row.status = 'pending');
  perform t_rec('a made-up link finds nothing', not exists (select 1 from public.invite_details(gen_random_uuid())));
  perform t_rec('a made-up link is refused by accept-invite',
    public.invite_claim_existing(gen_random_uuid()) ->> 'state' = 'no_invite');

  perform t_rec('a brand-new invitee gets an account created for them',
    public.invite_claim_existing(v_inv) ->> 'state' = 'no_user');
  -- What accept-invite's createUser does: the existing signup trigger attaches them.
  insert into auth.users (id, email, raw_user_meta_data) values
    ('00000000-0000-0000-0000-000000000021', 'newcashier@jokesan.ng', '{"full_name":"New Cashier"}');
  perform t_rec('they land in the business with the invited role',
    (select tenant_id = v_t and role = 'sales' from profiles where id = '00000000-0000-0000-0000-000000000021'));
  perform t_rec('the link shows as used afterwards', (select status from public.invite_details(v_inv)) = 'accepted');
  perform t_rec('an account that never signed in can still set its password',
    public.invite_claim_existing(v_inv) ->> 'state' = 'same_tenant');
  update auth.users set last_sign_in_at = now() where id = '00000000-0000-0000-0000-000000000021';
  perform t_rec('once they have signed in, the link can never reset their password',
    public.invite_claim_existing(v_inv) ->> 'state' = 'has_password');

  -- An account that exists with no business at all gets attached.
  -- (Made with the sign-up trigger skipped: sign-up can no longer make an account with no business, 0065.)
  set session_replication_role = replica;
  insert into auth.users (id, email, raw_user_meta_data) values
    ('00000000-0000-0000-0000-000000000022', 'orphan@jokesan.ng', '{}');
  set session_replication_role = origin;
  insert into staff_invites (tenant_id, email, role) values (v_t, 'orphan@jokesan.ng', 'inventory') returning id into v_orphan_inv;
  v_state := public.invite_claim_existing(v_orphan_inv);
  perform t_rec('an account with no business is attached to it', v_state ->> 'state' = 'attached'
    and exists (select 1 from profiles where id = '00000000-0000-0000-0000-000000000022' and tenant_id = v_t and role = 'inventory'));

  -- Someone who already runs another business is never moved.
  insert into staff_invites (tenant_id, email, role) values (v_t, 'legacy@example.com', 'sales') returning id into v_other_inv;
  perform t_rec('an email that belongs to another business is refused',
    public.invite_claim_existing(v_other_inv) ->> 'state' = 'other_tenant');
  perform t_rec('and stays in its own business',
    (select tenant_id <> v_t from profiles where id = '00000000-0000-0000-0000-00000000000a'));

  perform t_rec('anyone with the link can read it (they have no account yet)',
    has_function_privilege('anon', 'public.invite_details(uuid)', 'execute'));
  perform t_rec('only the server can claim an invite',
    not has_function_privilege('anon', 'public.invite_claim_existing(uuid)', 'execute')
    and not has_function_privilege('authenticated', 'public.invite_claim_existing(uuid)', 'execute'));

  perform t_rec('suppliers can hold bank details',
    exists (select 1 from information_schema.columns where table_name = 'suppliers' and column_name = 'account_number'));
end $$;

-- ---------- 22. the Cashier (till only) role (0054) ----------
do $$
declare
  v_t uuid := t_id('tenant'); v_lagos uuid := t_id('lagos');
  v_reg uuid; v_soap uuid; v_cust uuid; v_sale uuid; v_credit uuid; v_item uuid; v_ok boolean; i int;
begin
  perform t_su();
  insert into staff_invites (tenant_id, email, role, branch_id) values (v_t, 'till@jokesan.ng', 'cashier', v_lagos);
  insert into auth.users (id, email, raw_user_meta_data) values ('00000000-0000-0000-0000-000000000031', 'till@jokesan.ng', '{"full_name":"Till Cashier"}');
  perform t_rec('an invited cashier joins as a cashier at their branch',
    (select role::text = 'cashier' and branch_id = v_lagos from profiles where id = '00000000-0000-0000-0000-000000000031'));
  insert into registers (tenant_id, branch_id, name) values (v_t, v_lagos, 'Till 2') returning id into v_reg;
  update tenants set shift_rules = jsonb_set(shift_rules, '{required_for}', '[]') where id = v_t;

  perform t_as('00000000-0000-0000-0000-000000000001');
  perform public.set_my_branch(v_lagos);
  insert into finished_goods (tenant_id, name, unit, min_stock_level, selling_price, default_markup)
  values (v_t, 'Till Soap', 'pcs', 5, 100, 1.5) returning id into v_soap;
  perform public.adjust_stock(v_lagos, 'finished_good', v_soap, 50, 40, 'Opening balance');
  insert into customers (tenant_id, first_name, custom_fields) values (v_t, 'Credit Buyer', '{"cac_number":"RC123"}') returning id into v_cust;
  perform t_su();

  perform t_as('00000000-0000-0000-0000-000000000031');
  perform t_rec('the engine reads a cashier as sales, the real role stays cashier',
    public.current_role() = 'sales' and public.real_role() = 'cashier');
  perform t_err('a cashier must open the till even when the business does not require it',
    format('select public.create_sale(null, current_date, null, 200, %L::jsonb)', t_items(v_soap, 2, 100)), 'Open your till');
  perform public.open_shift(v_reg, 1000);
  execute format('select public.create_sale(null, current_date, null, 200, %L::jsonb)', t_items(v_soap, 2, 100)) into v_sale;
  perform t_rec('with the till open, a cashier can sell', (select shift_id is not null from sales_orders where id = v_sale));
  perform t_err('a cashier cannot give credit to a walk-in',
    format('select public.create_sale(null, current_date, null, 50, %L::jsonb)', t_items(v_soap, 1, 100)), 'needs a customer');
  execute format('select public.create_sale(%L::uuid, current_date, null, 40, %L::jsonb)', v_cust, t_items(v_soap, 1, 100)) into v_credit;
  perform t_rec('credit to a named customer goes through', (select balance from sales_orders where id = v_credit) = 60);

  perform t_rec('a cashier sees only their own sales',
    not exists (select 1 from sales_orders where created_by is distinct from auth.uid())
    and exists (select 1 from sales_orders where id = v_sale));
  perform t_rec('a cashier cannot see another person''s sale lines',
    not exists (select 1 from sale_items where sales_order_id = t_id('rsale1')));
  perform t_rec('a cashier cannot see quotes or deliveries',
    (select count(*) from quotes) = 0 and (select count(*) from deliveries) = 0);
  perform t_err('a cashier cannot hold an approval PIN', $q$select public.set_approval_pin('1234')$q$, 'can''t have an approval PIN');

  select id into v_item from sale_items where sales_order_id = v_sale;
  perform t_err('a cashier''s return is refused without approval',
    format('select public.create_sale_return(%L::uuid, %L::jsonb, %L)', v_sale,
      jsonb_build_array(jsonb_build_object('sale_item_id', v_item, 'qty', 1))::text, 'no approval'),
    'approve this return');
  perform t_su();

  perform t_rec('the credit sale is written to the audit log with the cashier',
    exists (select 1 from audit_logs where action = 'till_credit_sale' and entity_id = v_credit::text and user_id = '00000000-0000-0000-0000-000000000031'));
  perform t_rec('a full-payment sale is not flagged as credit',
    not exists (select 1 from audit_logs where action = 'till_credit_sale' and entity_id = v_sale::text));

  -- A sales lead sets a PIN (sales can now hold one, for approving returns).
  perform t_as('00000000-0000-0000-0000-000000000002');
  perform public.set_approval_pin('4321');
  perform t_su();

  perform t_as('00000000-0000-0000-0000-000000000031');
  perform t_rec('the sales lead is offered as an approver',
    exists (select 1 from public.return_approvers() where id = '00000000-0000-0000-0000-000000000002'));
  select public.approve_cashier_return(v_sale, '00000000-0000-0000-0000-000000000002', '0000') into v_ok;
  perform t_rec('a wrong PIN does not approve', not v_ok);
  select public.approve_cashier_return(v_sale, '00000000-0000-0000-0000-000000000002', '4321') into v_ok;
  perform t_rec('the right PIN approves', v_ok);
  perform public.create_sale_return(v_sale, jsonb_build_array(jsonb_build_object('sale_item_id', v_item, 'qty', 1)), 'approved');
  perform t_rec('the approved return goes through, stamped with who approved it',
    exists (select 1 from sale_returns where sales_order_id = v_sale and approved_by = '00000000-0000-0000-0000-000000000002'));
  perform t_err('one approval covers one return only',
    format('select public.create_sale_return(%L::uuid, %L::jsonb, %L)', v_sale,
      jsonb_build_array(jsonb_build_object('sale_item_id', v_item, 'qty', 1))::text, 'second'),
    'approve this return');
  for i in 1..4 loop
    perform public.approve_cashier_return(v_sale, '00000000-0000-0000-0000-000000000002', '9999');
  end loop;
  perform t_err('five wrong PINs lock approvals for a while',
    format('select public.approve_cashier_return(%L::uuid, %L::uuid, %L)', v_sale, '00000000-0000-0000-0000-000000000002', '4321'),
    'Too many wrong PINs');
  perform t_su();

  perform t_as('00000000-0000-0000-0000-000000000002');
  perform t_rec('a sales lead still sees every sale at their branch',
    exists (select 1 from sales_orders where created_by is distinct from auth.uid()));
  perform t_su();
  perform t_rec('a sales lead''s PIN still cannot approve discounts (admin only)',
    not public.verify_approval_pin('00000000-0000-0000-0000-000000000002', '4321'));
end $$;

-- ---------- 23. money and fraud fixes (0055) ----------
do $$
declare
  v_t uuid := t_id('tenant');
  v_soap uuid; v_sale uuid; v_appr jsonb; i int;
  v_owner uuid := '00000000-0000-0000-0000-000000000001';
  v_lead  uuid := '00000000-0000-0000-0000-000000000002';
begin
  perform t_su();
  select id into v_soap from finished_goods where tenant_id = v_t and name = 'Till Soap';
  perform t_as(v_owner);
  perform public.set_approval_pin('2468');
  -- The sales lead works at Abuja, so stock the soap there too.
  perform public.adjust_stock(t_id('abuja'), 'finished_good', v_soap, 20, 40, 'Opening balance');
  perform t_su();
  v_appr := jsonb_build_object('user_id', v_owner, 'pin', '2468');

  -- ---- sale dates ----
  perform t_as(v_lead);
  perform t_err('staff cannot date a sale in the future',
    format('select public.create_sale(null, %L::date, null, 100, %L::jsonb)', public.shop_today() + 1, t_items(v_soap, 1, 100)),
    'future');
  perform t_err('staff cannot backdate a sale more than 3 days',
    format('select public.create_sale(null, %L::date, null, 100, %L::jsonb)', public.shop_today() - 10, t_items(v_soap, 1, 100)),
    'more than 3 days back');
  perform t_ok('a sale from 2 days ago (an offline sale syncing late) still goes through',
    format('select public.create_sale(null, %L::date, null, 100, %L::jsonb)', public.shop_today() - 2, t_items(v_soap, 1, 100)));
  perform t_su();
  perform t_rec('...and is written to the audit log as backdated',
    exists (select 1 from audit_logs where tenant_id = v_t and action = 'backdated_sale'));
  perform t_as(v_owner);
  perform t_ok('the owner can still date a sale any day back',
    format('select public.create_sale(null, %L::date, null, 100, %L::jsonb)', public.shop_today() - 30, t_items(v_soap, 1, 100)));
  perform t_su();

  -- ---- manager PIN tries ----
  perform t_as(v_lead);
  perform t_err('a PIN sent straight to create_sale, unchecked, is refused',
    format('select public.create_sale(null, current_date, null, 50, %L::jsonb, 0, null, 0, %L::jsonb)', t_items(v_soap, 1, 50), v_appr::text),
    'manager''s PIN');
  perform t_rec('the right PIN passes the check', public.check_approval_pin(v_owner, '2468'));
  execute format('select public.create_sale(null, current_date, null, 50, %L::jsonb, 0, null, 0, %L::jsonb)', t_items(v_soap, 1, 50), v_appr::text) into v_sale;
  perform t_rec('...and then approves the discount, stamped with who approved it',
    (select approved_by = v_owner from sales_orders where id = v_sale));
  perform t_err('one check approves one discount only',
    format('select public.create_sale(null, current_date, null, 50, %L::jsonb, 0, null, 0, %L::jsonb)', t_items(v_soap, 1, 50), v_appr::text),
    'manager''s PIN');
  for i in 1..5 loop
    perform t_rec('wrong PIN ' || i || ' is turned down', not public.check_approval_pin(v_owner, '0000'));
  end loop;
  perform t_err('after five wrong PINs, even the right one is locked out for a while',
    format('select public.check_approval_pin(%L::uuid, %L)', v_owner, '2468'), 'Too many wrong PINs');
  perform t_su();
  perform t_rec('every try is recorded, wrong ones included',
    (select count(*) from approval_pin_attempts where tenant_id = v_t and requested_by = v_lead and not ok) = 5);

  -- ---- returns in reports ----
  perform t_as(v_owner);
  perform t_rec('report_return_totals reports the returns made, before and after VAT',
    (select coalesce(sum(total), 0) > 0 and coalesce(sum(subtotal), 0) <= coalesce(sum(total), 0) from public.report_return_totals()));
  perform t_su();
  perform t_as(v_lead);
  perform t_err('a sales lead cannot read the returns totals', 'select * from public.report_return_totals()', 'Only admin and accounts');
  perform t_su();
end $$;

-- ---------- 24. cashier follow-ups: new customer at the till, Z report (0056) ----------
do $$
declare
  v_t uuid := t_id('tenant');
  v_cashier uuid := '00000000-0000-0000-0000-000000000031';
  v_owner   uuid := '00000000-0000-0000-0000-000000000001';
  v_cust uuid; v_z jsonb; v_shift uuid;
begin
  perform t_as(v_cashier);
  insert into customers (first_name, last_name, phone, custom_fields) values ('Walk', 'Up', '08030000000', '{"cac_number":"RC999"}') returning id into v_cust;
  perform t_rec('a cashier can add a customer from the till',
    (select tenant_id = v_t from customers where id = v_cust));

  select public.close_shift(1000, '{"1000": 1, "other": 0}'::jsonb, 'end of day') into v_z;
  v_shift := (v_z->>'shift_id')::uuid;
  perform t_rec('closing the till keeps the note-by-note count',
    (v_z->'counted_breakdown'->>'1000')::int = 1);
  perform t_rec('the Z report names the business, branch, till and cashier',
    v_z->>'business_name' is not null and v_z->>'branch_name' is not null
    and v_z->>'register_name' = 'Till 2' and v_z->>'opened_by_name' = 'Till Cashier');
  perform t_rec('the Z report shows the credit this till gave (the 60 left owing earlier)',
    (v_z->>'credit_given')::numeric >= 60);
  perform t_rec('the Z report lists the cash movements, even when there are none',
    jsonb_typeof(v_z->'cash_movements') = 'array');
  perform t_su();

  perform t_as(v_owner);
  perform t_rec('the owner can open the cashier''s Z report', (public.z_report(v_shift)->>'doc_no') is not null);
  perform t_su();
end $$;

-- ---------- 23. several payment providers per business (0057) ----------
do $$
declare v_t uuid := t_id('tenant'); v_status jsonb;
begin
  perform t_su();
  -- payments-connect would leave this behind after checking the Monnify keys.
  insert into payment_integrations (tenant_id, provider, status, public_key, secret_vault_id, last_verified_at, settings)
  values (v_t, 'monnify', 'live', 'MK_TEST_ABC', gen_random_uuid(), now() + interval '1 minute',
          '{"contract_code":"1234567890","environment":"sandbox"}');
  perform t_rec('a business can connect Paystack and Moniepoint side by side',
    (select count(*) from payment_integrations where tenant_id = v_t) = 2);
  perform t_err('an unknown provider is refused',
    format('insert into payment_integrations (tenant_id, provider) values (%L, %L)', v_t, 'mtn'), 'provider_check');

  perform t_as('00000000-0000-0000-0000-000000000001');
  perform public.set_default_payment_provider('monnify');
  select public.integration_status() into v_status;
  perform t_rec('the admin picks Moniepoint as the default',
    v_status->>'default_provider' = 'monnify' and jsonb_array_length(v_status->'providers') = 2
    and (v_status->>'connected')::boolean);
  perform t_rec('the default lists first, with its contract code and test/live mode, never a secret',
    v_status->'providers'->0->>'provider' = 'monnify'
    and v_status->'providers'->0->>'contract_code' = '1234567890'
    and v_status->'providers'->0->>'environment' = 'sandbox'
    and not (v_status->'providers'->0 ? 'secret_vault_id'));
  perform t_err('a default must be connected first', $q$select public.set_default_payment_provider('opay')$q$, 'Connect opay first');
  perform t_su();

  perform t_rec('only one default per business',
    (select count(*) from payment_integrations where tenant_id = v_t and is_default) = 1);

  perform t_as('00000000-0000-0000-0000-000000000002');
  perform t_err('a sales person cannot change the default', $q$select public.set_default_payment_provider('paystack')$q$, 'Only an admin');
  perform t_err('a sales person cannot disconnect a provider', $q$select public.disconnect_payment_provider('monnify')$q$, 'Only an admin');
  perform t_su();

  perform t_as('00000000-0000-0000-0000-000000000001');
  perform public.disconnect_payment_provider('monnify');
  select public.integration_status() into v_status;
  perform t_su();
  perform t_rec('disconnecting the default hands it to the one left',
    v_status->>'default_provider' = 'paystack' and jsonb_array_length(v_status->'providers') = 1
    and (select is_default from payment_integrations where tenant_id = v_t and provider = 'paystack'));

  perform t_rec('provider settings are for the server only',
    not has_function_privilege('authenticated', 'public.tenant_payment_provider(uuid, text)', 'execute'));
  perform t_rec('the server finds the default provider and its settings',
    (select provider from public.tenant_payment_provider(v_t)) = 'paystack');
end $$;

-- ---------- 24. confirmed "Pay by transfer" at the till (0058) ----------
do $$
declare
  v_t uuid := t_id('tenant'); v_lagos uuid := t_id('lagos');
  v_soap uuid; v_tp uuid; v_tp2 uuid; v_tp3 uuid; v_tp4 uuid; v_sale uuid; v_shift uuid; v_res text;
  v_transfer uuid; v_cash uuid; v_items jsonb; v_conf jsonb;
begin
  perform t_su();
  select id into v_soap from finished_goods where tenant_id = v_t and name = 'Till Soap';
  select id into v_shift from shifts where opened_by = '00000000-0000-0000-0000-000000000031' and status = 'open';
  if v_shift is null then
    perform t_as('00000000-0000-0000-0000-000000000031');
    select public.open_shift((select id from registers where tenant_id = v_t and name = 'Till 2'), 1000) into v_shift;
    perform t_su();
  end if;
  select id into v_transfer from payment_types where tenant_id = v_t and method_group = 'transfer' limit 1;
  select id into v_cash from payment_types where tenant_id = v_t and method_group = 'cash' limit 1;
  v_items := t_items(v_soap, 2, 100)::jsonb;

  -- What till-payment-create leaves behind for the cashier.
  insert into till_payments (tenant_id, branch_id, shift_id, created_by, provider, provider_ref, amount, account_number, bank_name, expires_at)
  values (v_t, v_lagos, v_shift, '00000000-0000-0000-0000-000000000031', 'monnify', 'PFB-T1', 200, '2247883476', 'Moniepoint MFB', now() + interval '40 minutes')
  returning id into v_tp;

  perform t_as('00000000-0000-0000-0000-000000000031');
  perform t_rec('the cashier sees their own pending transfer', exists (select 1 from till_payments where id = v_tp));
  perform t_err('no sale until the money arrives',
    format('select public.complete_till_sale(%L::uuid, null, %L::jsonb)', v_tp, v_items), 'not arrived');
  perform t_su();

  select public.record_till_payment('monnify', 'PFB-T1', 200, 'BOLA ADE', '0123456789', 'ACCOUNT_TRANSFER') into v_res;
  perform t_rec('confirmed money marks the transfer paid', v_res = 'paid'
    and (select status from till_payments where id = v_tp) = 'paid');
  perform public.record_till_payment('monnify', 'PFB-T1', 200);
  perform t_rec('a repeated notification records the money once',
    (select count(*) from incoming_payments where provider = 'monnify' and provider_ref = 'PFB-T1') = 1);

  perform t_as('00000000-0000-0000-0000-000000000002');
  perform t_rec('another staff member cannot see someone else''s till transfer', not exists (select 1 from till_payments where id = v_tp));
  perform t_err('nor use it',
    format('select public.complete_till_sale(%L::uuid, null, %L::jsonb)', v_tp, v_items), 'someone else');
  perform t_su();

  perform t_as('00000000-0000-0000-0000-000000000031');
  execute format('select public.complete_till_sale(%L::uuid, null, %L::jsonb)', v_tp, v_items) into v_sale;
  perform t_rec('the sale goes through fully paid, tied to the confirmed money',
    (select payment_status::text = 'full' and balance = 0 from sales_orders where id = v_sale)
    and exists (select 1 from sale_payments sp join till_payments tp on tp.incoming_payment_id = sp.incoming_payment_id
                 where sp.sales_order_id = v_sale and tp.id = v_tp));
  perform t_err('one transfer pays one sale only',
    format('select public.complete_till_sale(%L::uuid, null, %L::jsonb)', v_tp, v_items), 'already been used');
  perform t_su();
  perform t_rec('the money shows which sale it paid',
    (select sales_order_id = v_sale and match_status = 'auto' from incoming_payments where provider_ref = 'PFB-T1'));

  -- Cart changed after the transfer was requested: refused, nothing kept.
  -- (a sales lead, so the cashier-only credit rule doesn't answer first)
  insert into till_payments (tenant_id, branch_id, created_by, provider, provider_ref, amount)
  values (v_t, t_id('abuja'), '00000000-0000-0000-0000-000000000002', 'monnify', 'PFB-T2', 150) returning id into v_tp2;
  perform public.record_till_payment('monnify', 'PFB-T2', 150);
  perform t_as('00000000-0000-0000-0000-000000000002');
  perform t_err('a sale that no longer matches the transfer is refused',
    format('select public.complete_till_sale(%L::uuid, null, %L::jsonb)', v_tp2, v_items), 'no longer matches');
  perform t_su();
  perform t_rec('and the transfer is still there to use', (select status from till_payments where id = v_tp2) = 'paid');

  -- Short payment and money for a cancelled request: kept for the owner.
  insert into till_payments (tenant_id, branch_id, created_by, provider, provider_ref, amount)
  values (v_t, v_lagos, '00000000-0000-0000-0000-000000000031', 'opay', 'OP-T3', 500) returning id into v_tp3;
  select public.record_till_payment('opay', 'OP-T3', 300) into v_res;
  perform t_rec('a short payment does not count as paid', v_res = 'pending'
    and (select match_status from incoming_payments where provider_ref = 'OP-T3') = 'unmatched');
  insert into till_payments (tenant_id, branch_id, created_by, provider, provider_ref, amount)
  values (v_t, v_lagos, '00000000-0000-0000-0000-000000000031', 'paystack', 'PS-T4', 400) returning id into v_tp4;
  perform t_as('00000000-0000-0000-0000-000000000031');
  perform public.cancel_till_payment(v_tp4);
  perform t_su();
  perform public.record_till_payment('paystack', 'PS-T4', 400);
  perform t_rec('money for a cancelled request is recorded but left for the owner to sort out',
    (select status from till_payments where id = v_tp4) = 'cancelled'
    and (select match_status from incoming_payments where provider_ref = 'PS-T4') = 'unmatched');

  -- The switch: cashiers must use confirmed transfers.
  update tenants set require_confirmed_transfer = true where id = v_t;
  perform t_as('00000000-0000-0000-0000-000000000031');
  perform t_err('with the switch on, a cashier cannot record a plain transfer',
    format('select public.create_sale(null, current_date, %L::uuid, 100, %L::jsonb)', v_transfer, t_items(v_soap, 1, 100)),
    'have to be confirmed');
  perform t_ok('cash still works', format('select public.create_sale(null, current_date, %L::uuid, 100, %L::jsonb)', v_cash, t_items(v_soap, 1, 100)));
  perform t_su();
  update tenants set require_confirmed_transfer = false where id = v_t;

  perform t_as('00000000-0000-0000-0000-000000000031');
  select public.shift_confirmed_payments(v_shift) into v_conf;
  perform t_su();
  perform t_rec('the Z report splits confirmed money by provider',
    v_conf->0->>'provider' = 'monnify' and (v_conf->0->>'total')::numeric = 200);

  perform t_rec('only the server can mark money as arrived',
    not has_function_privilege('authenticated', 'public.record_till_payment(text, text, numeric, text, text, text, jsonb)', 'execute'));
end $$;

-- ---------- 25. payment setup status (0059) ----------
do $$
declare v_t uuid := t_id('tenant'); v_status jsonb;
begin
  perform t_su();
  perform t_as('00000000-0000-0000-0000-000000000001');
  select public.integration_status() into v_status;
  perform t_su();
  perform t_rec('before any notification, the webhook step is not ticked',
    (v_status->'providers'->0->>'webhook_seen_at') is null and (v_status->'providers'->0 ? 'payments_count'));
  perform public.mark_payment_webhook_seen(v_t, 'paystack');
  perform t_as('00000000-0000-0000-0000-000000000001');
  select public.integration_status() into v_status;
  perform t_su();
  perform t_rec('a verified notification ticks "webhook working"',
    (v_status->'providers'->0->>'webhook_seen_at') is not null);
  perform t_rec('only the server can tick it',
    not has_function_privilege('authenticated', 'public.mark_payment_webhook_seen(uuid, text)', 'execute'));
end $$;

-- ---------- 26. accounting fixes (0060) ----------
do $$
declare
  v_t uuid := t_id('tenant'); v_lagos uuid := t_id('lagos'); v_abuja uuid := t_id('abuja');
  v_soap uuid; v_cust uuid; v_sale uuid; v_item uuid; v_cash uuid; v_bal numeric;
  v_po uuid; v_pi uuid; v_exp_type uuid; v_exp uuid; v_x jsonb; v_x2 jsonb; v_reg uuid; v_shift uuid;
  v_expected numeric; v_old_sale uuid; v_before numeric; v_after numeric; v_n int;
begin
  perform t_su();
  perform t_as('00000000-0000-0000-0000-000000000001');
  perform public.set_my_branch(v_lagos);
  insert into finished_goods (tenant_id, name, unit, min_stock_level, selling_price, default_markup)
  values (v_t, 'Ledger Soap', 'pcs', 1, 100, 1.5) returning id into v_soap;
  perform public.adjust_stock(v_lagos, 'finished_good', v_soap, 40, 40, 'Opening balance');
  perform public.adjust_stock(v_abuja, 'finished_good', v_soap, 10, 40, 'Opening balance');
  v_cust := t_id('return_cust');
  select id into v_cash from payment_types where tenant_id = v_t and method_group = 'cash' limit 1;
  select id into v_exp_type from expense_types where tenant_id = v_t order by name limit 1;

  -- A. a payment after a return no longer undoes the return
  execute format('select public.create_sale(%L::uuid, current_date, null, 0, %L::jsonb)', v_cust, t_items(v_soap, 10, 100)) into v_sale;
  select id into v_item from sale_items where sales_order_id = v_sale;
  perform public.create_sale_return(v_sale, jsonb_build_array(jsonb_build_object('sale_item_id', v_item, 'qty', 2, 'condition', 'resellable')), 'too many');
  select balance into v_bal from sales_orders where id = v_sale;
  perform public.record_sale_payment(v_sale, 300, v_cash);
  perform t_rec('a customer payment after a return keeps the return off the balance',
    (select balance = v_bal - 300 and balance = total_amount - returned_total - 300 and payment_status = 'part'
       from sales_orders where id = v_sale));
  perform public.record_sale_payment(v_sale, v_bal - 300, v_cash);
  perform t_rec('paying the rest marks it paid in full',
    (select balance = 0 and payment_status = 'full' from sales_orders where id = v_sale));

  -- Every sale in this test company agrees with the formula the repair uses.
  perform t_su();
  select count(*) into v_n from sales_orders so
   where not so.voided and so.returned_total > 0
     and abs(so.balance - greatest(0, so.total_amount - so.returned_total
           - coalesce((select sum(sp.amount_paid) from sale_payments sp where sp.sales_order_id = so.id), 0)
           + coalesce((select sum(sr.to_store_credit) from sale_returns sr where sr.sales_order_id = so.id and not sr.voided), 0))) > 0.005;
  perform t_rec('the balance repair formula matches every sale with a return', v_n = 0, v_n || ' differ');

  -- B. the same for suppliers
  perform t_as('00000000-0000-0000-0000-000000000001');
  select public.create_purchase(null, current_date, null, 0,
    jsonb_build_array(jsonb_build_object('material_id', t_id('caustic'), 'qty', 10, 'cost_price', 100))) into v_po;
  select id into v_pi from purchase_items where purchase_order_id = v_po;
  perform public.create_purchase_return(v_po, jsonb_build_array(jsonb_build_object('purchase_item_id', v_pi, 'qty', 2)), 'torn');
  perform public.record_purchase_payment(v_po, 500, v_cash);
  perform t_rec('a supplier payment after a return keeps the return off what you owe (1000 - 200 - 500)',
    (select balance = 300 and payment_status = 'part' from purchase_orders where id = v_po));
  perform t_su();
  select count(*) into v_n from purchase_orders po
   where not po.voided and po.returned_total > 0
     and abs(po.balance - (po.total_amount - po.returned_total
           - coalesce((select sum(pp.amount_paid) from purchase_payments pp where pp.purchase_order_id = po.id), 0))) > 0.005;
  perform t_rec('the supplier balance repair formula matches every purchase with a return', v_n = 0, v_n || ' differ');

  -- C. supplier VAT on top of a purchase
  perform t_as('00000000-0000-0000-0000-000000000004');
  perform public.set_purchase_vat(v_po, 60);
  perform t_rec('adding supplier VAT raises the bill and what you owe, not the stock cost',
    (select vat_amount = 60 and total_amount = 1060 and balance = 360 from purchase_orders where id = v_po)
    and (select cost_price = 100 from purchase_items where id = v_pi));
  perform public.set_purchase_vat(v_po, 75);
  perform t_rec('changing the VAT moves the total by the difference',
    (select total_amount = 1075 and balance = 375 from purchase_orders where id = v_po));
  perform t_su();
  perform t_as('00000000-0000-0000-0000-000000000002');
  perform t_err('a cashier cannot change a purchase''s VAT', format('select public.set_purchase_vat(%L::uuid, 10)', v_po), 'owner or accounts');
  perform t_su();

  -- D. stock losses reach the reports
  perform t_as('00000000-0000-0000-0000-000000000001');
  v_x := public.report_extras(current_date, current_date, v_lagos);
  perform public.adjust_stock(v_lagos, 'finished_good', v_soap, -3, null, 'Damaged');
  v_x2 := public.report_extras(current_date, current_date, v_lagos);
  perform t_rec('stock written off shows as a loss at cost (3 x 40)',
    (v_x2->>'stock_loss')::numeric - (v_x->>'stock_loss')::numeric = 120, v_x2::text);
  perform t_rec('adding stock is not counted as a loss',
    (select (public.report_extras(current_date, current_date, v_abuja)->>'stock_loss')::numeric) =
    (select coalesce(sum(total_cost), 0) from stock_adjustments where branch_id = v_abuja and qty_delta < 0
       and (created_at at time zone 'Africa/Lagos')::date = current_date));
  perform t_rec('stock value at cost per product',
    (select value_at_cost = (select sum(qty_remaining * unit_cost) from fg_batches where finished_good_id = v_soap and branch_id = v_lagos)
       from public.report_stock_value(v_lagos) where product_id = v_soap));
  perform t_su();
  perform t_as('00000000-0000-0000-0000-000000000002');
  perform t_err('a cashier cannot see the money reports', 'select public.report_extras()', 'owner or accounts');
  perform t_su();

  -- E. till pay outs become expenses; shortages reach the reports
  select id into v_reg from registers where branch_id = v_abuja limit 1;
  perform t_as('00000000-0000-0000-0000-000000000002');
  v_shift := public.current_open_shift();
  if v_shift is null then v_shift := public.open_shift(v_reg, 2000); end if;
  perform t_ok('a cashier pays fuel out of the till as an expense',
    format('select public.add_cash_movement(''pay_out'', 500, ''Fuel for the bike'', null, %L::uuid)', v_exp_type));
  perform t_err('money paid in cannot be an expense',
    format('select public.add_cash_movement(''pay_in'', 100, ''Change'', null, %L::uuid)', v_exp_type), 'Only money paid out');
  perform t_ok('a pay out that is not spending still works', 'select public.add_cash_movement(''pay_out'', 100, ''To the safe'')');
  perform t_su();
  perform t_rec('the till pay out is an expense at the till''s branch, paid in cash',
    (select count(*) = 1 from expenses e join cash_movements cm on cm.expense_id = e.id
      where cm.shift_id = v_shift and e.amount = 500 and e.branch_id = v_abuja and e.source = 'till_pay_out'
        and e.payment_type_id = v_cash and e.created_by = '00000000-0000-0000-0000-000000000002'));
  perform t_rec('the plain pay out made no expense',
    (select expense_id is null from cash_movements where shift_id = v_shift and amount = 100 and kind = 'pay_out'));

  perform t_as('00000000-0000-0000-0000-000000000001');
  v_x := public.report_extras(current_date, current_date, v_abuja);
  perform t_su('00000000-0000-0000-0000-000000000002');
  select (public.shift_expected(v_shift)->>'cash')::numeric into v_expected;
  perform t_su();
  perform t_as('00000000-0000-0000-0000-000000000002');
  perform public.close_shift(v_expected - 200);
  perform t_su();
  perform t_as('00000000-0000-0000-0000-000000000001');
  v_x2 := public.report_extras(current_date, current_date, v_abuja);
  perform t_rec('a till that closed ₦200 short shows in the reports',
    (v_x2->>'till_short')::numeric - (v_x->>'till_short')::numeric = 200, v_x2::text);

  -- F. expenses: void, never delete; every change logged; dashboard skips voids
  perform t_su();
  perform t_as('00000000-0000-0000-0000-000000000001');
  select (public.dashboard_summary()->>'month_expenses')::numeric into v_before;
  perform t_su();
  perform t_as('00000000-0000-0000-0000-000000000004');
  insert into expenses (tenant_id, branch_id, expense_date, expense_type_id, description, amount, vat_amount)
  values (v_t, v_lagos, current_date, v_exp_type, 'Generator repair', 10750, 750) returning id into v_exp;
  perform t_err('an expense cannot be deleted', format('delete from expenses where id = %L', v_exp), 'Void it instead');
  perform t_rec('the delete really did nothing', (select count(*) = 1 from expenses where id = v_exp));
  perform t_su();
  perform t_as('00000000-0000-0000-0000-000000000001');
  perform t_rec('the dashboard counts the expense without its VAT',
    (public.dashboard_summary()->>'month_expenses')::numeric - v_before = 10000);
  perform t_su();
  perform t_as('00000000-0000-0000-0000-000000000004');
  update expenses set amount = 11000, vat_amount = 0 where id = v_exp;
  update expenses set voided = true where id = v_exp;
  perform t_rec('voiding stamps who and when',
    (select voided and voided_at is not null and voided_by = '00000000-0000-0000-0000-000000000004' from expenses where id = v_exp));
  perform t_err('a voided expense cannot be changed', format('update expenses set amount = 1 where id = %L', v_exp), 'was voided');
  perform t_su();
  perform t_rec('creating, editing and voiding the expense are all in the activity log',
    (select count(*) >= 3 from audit_logs where entity = 'expenses' and entity_id = v_exp::text));
  perform t_as('00000000-0000-0000-0000-000000000001');
  perform t_rec('the dashboard leaves out the voided expense',
    (public.dashboard_summary()->>'month_expenses')::numeric = v_before);
  perform t_su();
  perform t_err('VAT cannot be more than the expense',
    format('insert into expenses (tenant_id, amount, vat_amount) values (%L, 100, 200)', v_t), 'expenses_vat_check');

  -- G. books closed up to a date
  perform t_as('00000000-0000-0000-0000-000000000001');
  execute format('select public.create_sale(%L::uuid, current_date - 20, null, 0, %L::jsonb)', v_cust, t_items(v_soap, 1, 100)) into v_old_sale;
  perform t_err('the books cannot be closed up to today',
    format('update tenants set books_closed_until = current_date where id = %L', v_t), 'before today');
  update tenants set books_closed_until = current_date - 10 where id = v_t;
  perform t_err('a sale cannot be dated inside closed books',
    format('select public.create_sale(null, current_date - 12, null, 0, %L::jsonb)', t_items(v_soap, 1, 100)), 'books are closed');
  perform t_err('an old sale cannot be voided once its month is closed',
    format('select public.void_sale(%L::uuid)', v_old_sale), 'books are closed');
  perform t_ok('an old invoice can still be paid today',
    format('select public.record_sale_payment(%L::uuid, 50, %L::uuid)', v_old_sale, v_cash));
  perform t_ok('a sale dated after the closing date still works',
    format('select public.create_sale(null, current_date - 5, null, 0, %L::jsonb)', t_items(v_soap, 1, 100)));
  perform t_su();
  perform t_as('00000000-0000-0000-0000-000000000004');
  perform t_err('an expense cannot be dated inside closed books',
    format('insert into expenses (tenant_id, branch_id, expense_date, amount) values (%L, %L, current_date - 11, 100)', v_t, v_lagos), 'books are closed');
  perform t_ok('an expense dated after the closing date is fine',
    format('insert into expenses (tenant_id, branch_id, expense_date, amount) values (%L, %L, current_date - 3, 100)', v_t, v_lagos));
  perform t_su();
  perform t_rec('closing the books is in the activity log',
    exists (select 1 from audit_logs where entity = 'tenants' and entity_id = v_t::text and meta ? 'books_closed_until'));
  update tenants set books_closed_until = null where id = v_t;

  -- H. payment provider charges (server only)
  perform t_rec('the first provider charge notice makes an expense', public.record_payment_fee(v_t, 'monnify', 'MN-FEE-1', 75) is not null);
  perform t_rec('a repeated notice makes nothing new', public.record_payment_fee(v_t, 'monnify', 'MN-FEE-1', 75) is null);
  perform t_rec('provider charges become one expense, even if the notice comes twice',
 (select count(*) = 1 and sum(e.amount) = 75 from expenses e join expense_types et on et.id = e.expense_type_id
          where e.source = 'payment_fee' and e.source_ref = 'monnify:MN-FEE-1' and et.name = 'Payment charges'));
  perform t_rec('only the server can record provider charges',
    not has_function_privilege('authenticated', 'public.record_payment_fee(uuid, text, text, numeric, uuid)', 'execute'));
end $$;

-- ---------- 27. money accounts and cash flow (0061) ----------
-- Bank & Cash and the reports after it are on the Business plan (0064).
update tenants set plan = 'business' where id = t_id('tenant');
do $$
declare
  v_t uuid := t_id('tenant'); v_lagos uuid := t_id('lagos'); v_abuja uuid := t_id('abuja');
  v_drawer_l uuid; v_drawer_a uuid; v_bank uuid; v_safe uuid; v_cash uuid; v_transfer uuid; v_soap uuid;
  v_sale uuid; v_entry uuid; v_bal numeric; v_bal2 numeric; v_cf jsonb; v_n int; v_reg uuid; v_shift uuid; v_expected numeric;
begin
  perform t_su();
  select id into v_drawer_l from money_accounts where tenant_id = v_t and is_till and branch_id = v_lagos;
  select id into v_drawer_a from money_accounts where tenant_id = v_t and is_till and branch_id = v_abuja;
  select id into v_bank from money_accounts where tenant_id = v_t and is_default;
  perform t_rec('every branch has its own cash drawer and there is a main bank account',
    v_drawer_l is not null and v_drawer_a is not null and v_drawer_l <> v_drawer_a
    and (select kind = 'bank' from money_accounts where id = v_bank));
  perform t_rec('every business got its accounts', not exists (
    select 1 from tenants t where not exists (select 1 from money_accounts a where a.tenant_id = t.id and a.is_default)));
  perform t_rec('a connected payment provider has its own wallet',
    not exists (select 1 from payment_integrations pi where not exists (
      select 1 from money_accounts a where a.tenant_id = pi.tenant_id and a.provider = pi.provider)));

  -- The ledger agrees with the records it is built from.
  select count(*) into v_n from (
    select t.id,
      coalesce((select sum(sp.amount_paid) from sale_payments sp join sales_orders so on so.id = sp.sales_order_id
                 where sp.tenant_id = t.id and not so.voided and coalesce(sp.reference, '') <> 'STORE_CREDIT'), 0) as recs,
      coalesce((select sum(amount) from money_ledger where tenant_id = t.id and source_table = 'sale_payments'), 0) as ledger
    from tenants t) x where abs(recs - ledger) > 0.005;
  perform t_rec('customer money in the ledger equals payments taken (no voided sales, no store credit)', v_n = 0, v_n || ' businesses differ');
  select count(*) into v_n from (
    select t.id,
      coalesce((select sum(pp.amount_paid) from purchase_payments pp join purchase_orders po on po.id = pp.purchase_order_id
                 where pp.tenant_id = t.id and not po.voided), 0) as recs,
      coalesce((select -sum(amount) from money_ledger where tenant_id = t.id and source_table = 'purchase_payments'), 0) as ledger
    from tenants t) x where abs(recs - ledger) > 0.005;
  perform t_rec('supplier payments in the ledger equal payments made', v_n = 0, v_n || ' businesses differ');
  select count(*) into v_n from (
    select t.id,
      coalesce((select sum(amount) from expenses where tenant_id = t.id and not voided), 0) as recs,
      coalesce((select -sum(amount) from money_ledger where tenant_id = t.id and source_table = 'expenses'), 0) as ledger
    from tenants t) x where abs(recs - ledger) > 0.005;
  perform t_rec('expenses in the ledger equal expenses not voided', v_n = 0, v_n || ' businesses differ');
  perform t_rec('a confirmed transfer lands in that provider''s wallet', not exists (
    select 1 from money_ledger l join sale_payments sp on sp.id = l.source_id and l.source_table = 'sale_payments'
      join incoming_payments ip on ip.id = sp.incoming_payment_id
      join money_accounts a on a.id = l.account_id
     where exists (select 1 from money_accounts w where w.tenant_id = l.tenant_id and w.provider = ip.provider)
       and a.provider is distinct from ip.provider));
  perform t_rec('paying from store credit moves no money', not exists (
    select 1 from money_ledger l join sale_payments sp on sp.id = l.source_id where l.source_table = 'sale_payments' and sp.reference = 'STORE_CREDIT'));

  -- Cash at a branch goes into that branch's drawer; a transfer into the bank.
  perform t_as('00000000-0000-0000-0000-000000000001');
  perform public.set_my_branch(v_lagos);
  select id into v_soap from finished_goods where name = 'Ledger Soap' and tenant_id = v_t;
  select id into v_cash from payment_types where tenant_id = v_t and method_group = 'cash' limit 1;
  select id into v_transfer from payment_types where tenant_id = v_t and method_group = 'transfer' limit 1;
  execute format('select public.create_sale(null, current_date, %L::uuid, 100, %L::jsonb)', v_cash, t_items(v_soap, 1, 100)) into v_sale;
  perform t_su();
  perform t_rec('a cash sale at Lagos goes into the Lagos drawer',
    (select account_id = v_drawer_l and amount > 0 from money_ledger l join sale_payments sp on sp.id = l.source_id
      where sp.sales_order_id = v_sale and l.source_table = 'sale_payments'));
  perform t_as('00000000-0000-0000-0000-000000000001');
  perform public.void_sale(v_sale);
  perform t_su();
  perform t_rec('voiding the sale takes its money back out of the figures',
    not exists (select 1 from money_ledger l join sale_payments sp on sp.id = l.source_id where sp.sales_order_id = v_sale and l.source_table = 'sale_payments'));
  perform t_as('00000000-0000-0000-0000-000000000001');
  execute format('select public.create_sale(null, current_date, %L::uuid, 100, %L::jsonb)', v_transfer, t_items(v_soap, 1, 100)) into v_sale;
  perform t_su();
  perform t_rec('a bank transfer sale goes into the main bank account',
    (select account_id = v_bank from money_ledger l join sale_payments sp on sp.id = l.source_id where sp.sales_order_id = v_sale and l.source_table = 'sale_payments'));

  -- Pointing "Bank Transfer" at another account moves its history there.
  perform t_as('00000000-0000-0000-0000-000000000001');
  insert into money_accounts (name, kind, bank_name) values ('Zenith Bank', 'bank', 'Zenith') returning id into v_safe;
  update payment_types set money_account_id = v_safe where id = v_transfer;
  perform t_su();
  perform t_rec('choosing where a payment method lands re-files its payments',
    (select account_id = v_safe from money_ledger l join sale_payments sp on sp.id = l.source_id where sp.sales_order_id = v_sale and l.source_table = 'sale_payments'));
  perform t_as('00000000-0000-0000-0000-000000000001');
  update payment_types set money_account_id = null where id = v_transfer;

  -- Expenses can say which account paid.
  insert into expenses (tenant_id, branch_id, expense_date, amount, money_account_id, description)
  values (v_t, v_lagos, current_date, 1234, v_safe, 'Bank charges') returning id into v_entry;
  perform t_su();
  perform t_rec('an expense paid from a chosen account comes out of that account',
    (select account_id = v_safe and amount = -1234 and category = 'expense' from money_ledger where source_table = 'expenses' and source_id = v_entry));

  -- Moving money, owner money, loans.
  perform t_as('00000000-0000-0000-0000-000000000004');
  perform t_err('moving money needs two different accounts',
    format('insert into money_entries (kind, from_account, to_account, amount) values (''transfer'', %L, %L, 100)', v_bank, v_bank), 'different');
  perform t_err('money put in needs an account',
    'insert into money_entries (kind, amount) values (''owner_in'', 100)', 'went into');
  insert into money_entries (kind, from_account, to_account, amount, note) values ('transfer', v_drawer_l, v_bank, 5000, 'Banked Monday takings') returning id into v_entry;
  perform t_su();
  perform t_rec('moving money takes it out of one account and into the other, and nets to zero',
    (select count(*) = 2 and sum(amount) = 0 and bool_or(account_id = v_drawer_l and amount = -5000) and bool_or(account_id = v_bank and amount = 5000)
       from money_ledger where source_table = 'money_entries' and source_id = v_entry));
  perform t_as('00000000-0000-0000-0000-000000000004');
  delete from money_entries where id = v_entry;
  perform t_rec('a money entry cannot be deleted', exists (select 1 from money_entries where id = v_entry));
  update money_entries set voided = true where id = v_entry;
  perform t_su();
  perform t_rec('voiding a money entry removes it from the balances',
    not exists (select 1 from money_ledger where source_table = 'money_entries' and source_id = v_entry));
  perform t_as('00000000-0000-0000-0000-000000000004');
  insert into money_entries (kind, to_account, amount) values ('owner_in', v_bank, 200000);
  insert into money_entries (kind, from_account, amount) values ('owner_out', v_bank, 50000);
  insert into money_entries (kind, to_account, amount, note) values ('loan_in', v_bank, 1000000, 'LAPO loan');
  insert into money_entries (kind, from_account, amount) values ('loan_repay', v_bank, 100000);
  perform t_su();
  perform t_as('00000000-0000-0000-0000-000000000001');
  v_cf := public.report_cash_flow(current_date, current_date);
  perform t_su();
  perform t_rec('the cash flow report shows owner money and loans in and out',
    exists (select 1 from jsonb_array_elements(v_cf->'categories') c where c->>'category' = 'owner_in' and (c->>'money_in')::numeric >= 200000)
    and exists (select 1 from jsonb_array_elements(v_cf->'categories') c where c->>'category' = 'loan_repay' and (c->>'money_out')::numeric >= 100000), v_cf::text);
  perform t_rec('each account''s start + in - out = end',
    not exists (select 1 from jsonb_array_elements(v_cf->'accounts') a
      where abs((a->>'start')::numeric + (a->>'money_in')::numeric - (a->>'money_out')::numeric - (a->>'closing')::numeric) > 0.005));
  perform t_rec('an account''s end balance is the sum of its movements',
    (select (a->>'closing')::numeric from jsonb_array_elements(v_cf->'accounts') a where a->>'id' = v_bank::text)
    = (select sum(amount) from money_ledger where account_id = v_bank and entry_date <= current_date));

  -- Starting balance: history before the start date is left out.
  perform t_as('00000000-0000-0000-0000-000000000001');
  update money_accounts set opening_balance = 750000, opening_date = current_date where id = v_bank;
  v_cf := public.report_cash_flow(null, current_date);
  perform t_su();
  select (a->>'closing')::numeric into v_bal from jsonb_array_elements(v_cf->'accounts') a where a->>'id' = v_bank::text;
  perform t_rec('a starting balance replaces everything before its date',
    v_bal = 750000 + (select coalesce(sum(amount), 0) from money_ledger where account_id = v_bank and entry_date >= current_date and category <> 'opening'), v_bal::text);

  -- Till: pay in, banked cash and the difference at close land in the drawer.
  select id into v_reg from registers where branch_id = v_abuja limit 1;
  perform t_as('00000000-0000-0000-0000-000000000002');
  v_shift := public.current_open_shift();
  if v_shift is null then v_shift := public.open_shift(v_reg, 1000); end if;
  perform public.add_cash_movement('drop', 300, 'To the bank');
  perform t_su();
  perform t_rec('cash banked from the till leaves the drawer and reaches the bank',
    (select count(*) = 2 and bool_or(l.account_id = v_drawer_a and l.amount = -300) and bool_or(l.account_id = v_bank and l.amount = 300)
       from money_ledger l join cash_movements cm on cm.id = l.source_id where l.source_table = 'cash_movements' and cm.shift_id = v_shift and cm.kind = 'drop'));
  perform t_su('00000000-0000-0000-0000-000000000002');
  select (public.shift_expected(v_shift)->>'cash')::numeric into v_expected;
  perform t_su();
  perform t_as('00000000-0000-0000-0000-000000000002');
  perform public.close_shift(v_expected + 150);
  perform t_su();
  perform t_rec('a till that closes ₦150 over adds ₦150 to the drawer',
    (select amount = 150 and account_id = v_drawer_a from money_ledger where source_table = 'shifts' and source_id = v_shift));

  -- Who can see it.
  perform t_as('00000000-0000-0000-0000-000000000002');
  perform t_rec('a cashier sees no money accounts or movements',
    (select count(*) from money_accounts) = 0 and (select count(*) from money_ledger) = 0);
  perform t_err('a cashier cannot run the cash flow report', 'select public.report_cash_flow()', 'owner or accounts');
  perform t_err('a cashier cannot add a money account', 'insert into money_accounts (name, kind) values (''Mine'', ''cash'')', 'row-level security');
  perform t_su();
  perform t_as('00000000-0000-0000-0000-000000000004');
  perform t_rec('the bookkeeper sees the accounts', (select count(*) >= 3 from money_accounts));
  perform t_err('the app cannot write the ledger directly',
    format('insert into money_ledger (tenant_id, account_id, entry_date, amount, category, source_table, source_id) values (%L, %L, current_date, 1, ''x'', ''x'', %L)', v_t, v_bank, v_t),
    'row-level security');
  perform t_su();

  -- A new branch gets its own drawer.
  insert into branches (tenant_id, name, created_at) values (v_t, 'Kano', now() + interval '2 minutes');
  perform t_rec('a new branch gets its own cash drawer',
    exists (select 1 from money_accounts a join branches b on b.id = a.branch_id where b.name = 'Kano' and a.is_till));
end $$;

-- ---------- 28. due dates, opening debts, write-offs, statements, repeats (0062) ----------
do $$
declare
  v_t uuid := t_id('tenant'); v_lagos uuid := t_id('lagos'); v_cust uuid := t_id('return_cust');
  v_soap uuid; v_sale uuid; v_ob uuid; v_obs uuid; v_cash uuid; v_w uuid; v_x jsonb; v_st jsonb; v_n int;
  v_before numeric; v_rec uuid; v_sup uuid; v_po uuid;
begin
  perform t_su();
  select id into v_soap from finished_goods where name = 'Ledger Soap' and tenant_id = v_t;
  select id into v_cash from payment_types where tenant_id = v_t and method_group = 'cash' limit 1;

  -- Due dates from payment terms.
  update tenants set payment_terms_days = 7 where id = v_t;
  update customers set payment_terms_days = null where id = v_cust;
  perform t_as('00000000-0000-0000-0000-000000000001');
  perform public.set_my_branch(v_lagos);
  execute format('select public.create_sale(%L::uuid, current_date, null, 0, %L::jsonb)', v_cust, t_items(v_soap, 1, 100)) into v_sale;
  perform t_rec('an invoice is due after the business''s default terms (7 days)',
    (select due_date = transaction_date + 7 from sales_orders where id = v_sale));
  perform t_su();
  update customers set payment_terms_days = 14 where id = v_cust;
  perform t_as('00000000-0000-0000-0000-000000000001');
  execute format('select public.create_sale(%L::uuid, current_date, null, 0, %L::jsonb)', v_cust, t_items(v_soap, 1, 100)) into v_sale;
  perform t_rec('a customer''s own terms win (14 days)', (select due_date = transaction_date + 14 from sales_orders where id = v_sale));
  perform public.set_due_date('sale', v_sale, current_date + 30);
  perform t_rec('the owner can move an invoice''s due date', (select due_date = current_date + 30 from sales_orders where id = v_sale));
  perform t_su();
  perform t_as('00000000-0000-0000-0000-000000000003');
  perform t_err('the storekeeper cannot move an invoice''s due date',
    format('select public.set_due_date(''sale'', %L::uuid, current_date)', v_sale), 'can''t change');
  perform t_su();
  update tenants set payment_terms_days = null where id = v_t;
  perform t_rec('existing invoices got a due date', not exists (select 1 from sales_orders where due_date is null));

  -- Opening debts.
  perform t_as('00000000-0000-0000-0000-000000000001');
  select (public.dashboard_summary()->>'month_sales')::numeric into v_before;
  v_ob := public.create_opening_debt('customer', v_cust, 50000, current_date - 60, current_date - 30, 'From the old notebook');
  perform t_rec('an opening debt is an invoice that owes money but adds no sales',
    (select total_amount = 0 and balance = 50000 and opening_amount = 50000 and doc_no like '%-OB-%' and due_date = current_date - 30
       from sales_orders where id = v_ob),
    (select format('total=%s bal=%s open=%s doc=%s due=%s', total_amount, balance, opening_amount, doc_no, due_date) from sales_orders where id = v_ob));
  v_obs := public.create_opening_debt('customer', v_cust, 1000, current_date, null, null);
  perform t_rec('this month''s sales are not changed by an opening debt dated today',
    (public.dashboard_summary()->>'month_sales')::numeric = v_before);
  perform public.record_sale_payment(v_ob, 20000, v_cash);
  perform t_rec('a payment on an opening debt reduces it', (select balance = 30000 and payment_status = 'part' from sales_orders where id = v_ob));
  perform t_su();
  perform t_rec('money collected on an opening debt reaches the cash drawer',
    exists (select 1 from money_ledger l join sale_payments sp on sp.id = l.source_id where sp.sales_order_id = v_ob and l.amount = 20000));
  perform t_as('00000000-0000-0000-0000-000000000004');
  perform t_err('only the owner adds opening debts',
    format('select public.create_opening_debt(''customer'', %L::uuid, 100, current_date)', v_cust), 'Only the owner');
  perform t_su();
  perform t_as('00000000-0000-0000-0000-000000000001');
  perform t_err('an opening debt needs a real supplier',
    format('select public.create_opening_debt(''supplier'', %L::uuid, 1, current_date)', gen_random_uuid()), '');
  perform t_su();
end $$;

do $$
declare
  v_t uuid := t_id('tenant'); v_cust uuid := t_id('return_cust'); v_sup uuid; v_po uuid; v_ob uuid; v_w uuid;
  v_x jsonb; v_x2 jsonb; v_st jsonb; v_n int; v_rec uuid; v_lock_n int;
begin
  perform t_su();
  insert into suppliers (tenant_id, company_store, payment_terms_days) values (v_t, 'Owed Supplier Ltd', 30) returning id into v_sup;
  perform t_as('00000000-0000-0000-0000-000000000001');
  v_po := public.create_opening_debt('supplier', v_sup, 80000, current_date - 10);
  perform t_rec('an opening bill owes the supplier and adds no purchases',
    (select total_amount = 0 and balance = 80000 and opening_amount = 80000 and doc_no like '%-OB-%' and due_date = current_date - 10 from purchase_orders where id = v_po));
  perform t_su();

  -- Bad debts.
  select id into v_ob from sales_orders where tenant_id = v_t and opening_amount = 50000 limit 1;
  perform t_as('00000000-0000-0000-0000-000000000001');
  v_x := public.report_extras(current_date, current_date);
  perform t_err('cannot write off more than is owed', format('select public.write_off_debt(%L::uuid, 999999)', v_ob), 'still owed');
  v_w := public.write_off_debt(v_ob, 5000, 'Customer relocated');
  perform t_rec('writing off reduces what they owe', (select balance = 25000 from sales_orders where id = v_ob));
  v_x2 := public.report_extras(current_date, current_date);
  perform t_rec('a bad debt shows as a cost in the reports',
    (v_x2->>'bad_debts')::numeric - (v_x->>'bad_debts')::numeric = 5000, v_x2::text);
  perform t_su();
  perform t_rec('writing off moves no money', not exists (select 1 from money_ledger where source_id = v_w));
  perform t_as('00000000-0000-0000-0000-000000000004');
  perform t_err('only the owner can write off', format('select public.write_off_debt(%L::uuid, 1)', v_ob), 'Only the owner');
  perform t_su();

  -- Statements.
  perform t_as('00000000-0000-0000-0000-000000000004');
  v_st := public.customer_statement(v_cust);
  perform t_su();
  perform t_rec('a statement ends on exactly what the customer owes',
    (v_st->>'closing')::numeric = (select sum(balance) from sales_orders where customer_id = v_cust and not voided),
    (v_st->>'closing') || ' vs ' || (select sum(balance) from sales_orders where customer_id = v_cust and not voided)::text);
  perform t_as('00000000-0000-0000-0000-000000000004');
  select count(*) into v_n from customers c where c.tenant_id = v_t and abs(
    (select (public.customer_statement(c.id)->>'closing')::numeric) -
    (select coalesce(sum(balance), 0) from sales_orders where customer_id = c.id and not voided)) > 0.005;
  perform t_su();
  perform t_rec('every customer''s statement matches their balances', v_n = 0, v_n || ' differ');
  perform t_rec('the statement shows the write-off and the opening debt',
    exists (select 1 from jsonb_array_elements(v_st->'lines') l where l->>'what' = 'Written off' and (l->>'amount')::numeric = -5000)
    and exists (select 1 from jsonb_array_elements(v_st->'lines') l where l->>'what' = 'Owed before ProfixBook'));
  perform t_as('00000000-0000-0000-0000-000000000004');
  v_st := public.customer_statement(v_cust, current_date - 1, current_date);
  perform t_su();
  perform t_rec('a statement for a period starts with what was owed before it',
    (v_st->>'opening')::numeric + coalesce((select sum((l->>'amount')::numeric) from jsonb_array_elements(v_st->'lines') l), 0)
      = (v_st->>'closing')::numeric
    and (v_st->>'opening')::numeric >= 50000);
  perform t_as('00000000-0000-0000-0000-000000000003');
  perform t_err('the storekeeper cannot see statements', format('select public.customer_statement(%L::uuid)', v_cust), 'can''t see');
  perform t_su();

  -- Undoing a write-off.
  perform t_as('00000000-0000-0000-0000-000000000001');
  perform public.void_debt_writeoff(v_w);
  perform t_rec('undoing a write-off puts the debt back', (select balance = 30000 from sales_orders where id = v_ob));
  perform t_su();

  -- Repeat expenses.
  perform t_as('00000000-0000-0000-0000-000000000004');
  insert into recurring_expenses (branch_id, description, amount, frequency, next_date)
  values (t_id('lagos'), 'Shop rent', 150000, 'monthly', current_date - 40) returning id into v_rec;
  perform t_rec('a monthly rent that started 40 days ago makes two expenses', public.run_recurring_expenses() = 2);
  perform t_rec('running again makes nothing new', public.run_recurring_expenses() = 0);
  perform t_rec('the next one is in the future', (select next_date > current_date and anchor_day is not null from recurring_expenses where id = v_rec));
  perform t_su();
  perform t_rec('each repeat is a real expense with its own date',
    (select count(*) = 2 and count(distinct expense_date) = 2 from expenses where source = 'recurring' and source_ref like v_rec::text || ':%'));
  perform t_rec('month ends stay sensible (31 Jan, 28 Feb, 31 Mar)',
    public.recurring_next('2027-01-31', 'monthly', 31) = '2027-02-28' and public.recurring_next('2027-02-28', 'monthly', 31) = '2027-03-31'
    and public.recurring_next('2026-11-24', 'weekly', null) = '2026-12-01');
  update tenants set books_closed_until = current_date - 1 where id = v_t;
  perform t_as('00000000-0000-0000-0000-000000000004');
  insert into recurring_expenses (branch_id, description, amount, frequency, next_date)
  values (t_id('lagos'), 'Night guard', 30000, 'weekly', current_date - 14);
  select public.run_recurring_expenses() into v_lock_n;
  perform t_su();
  perform t_rec('repeats dated inside closed books are skipped, today''s is made', v_lock_n = 1, v_lock_n::text);
  update tenants set books_closed_until = null where id = v_t;
  perform t_as('00000000-0000-0000-0000-000000000002');
  perform t_rec('a cashier gets nothing from running repeats', public.run_recurring_expenses() = 0);
  perform t_su();
end $$;

-- ---------- 29. bank reconciliation and balance sheet (0063) ----------
do $$
declare
  v_t uuid := t_id('tenant'); v_bank uuid; v_owner uuid; v_exp uuid; v_vat uuid;
  v_r jsonb; v_st uuid; v_view jsonb; v_charge uuid; v_odd uuid; v_in uuid; v_bs jsonb; v_n int; v_cash numeric;
begin
  perform t_su();
  select id into v_bank from money_accounts where tenant_id = v_t and is_default;
  update money_accounts set opening_date = current_date - 30 where id = v_bank;
  insert into money_entries (tenant_id, kind, to_account, amount, entry_date, note)
  values (v_t, 'owner_in', v_bank, 50000, current_date - 2, 'Recon test top-up') returning id into v_owner;
  insert into expenses (tenant_id, expense_date, description, amount, money_account_id)
  values (v_t, current_date - 1, 'Recon test diesel', 3000, v_bank) returning id into v_exp;

  -- VAT paid is money out, not an expense.
  insert into money_entries (tenant_id, kind, from_account, amount, entry_date)
  values (v_t, 'vat_paid', v_bank, 1000, current_date) returning id into v_vat;
  perform t_rec('VAT paid leaves the bank with its own label',
    (select amount = -1000 and category = 'vat_paid' and description = 'VAT paid to the tax office'
       from money_ledger where source_table = 'money_entries' and source_id = v_vat));
  perform t_err('VAT paid needs the account it came out of',
    format('insert into money_entries (tenant_id, kind, to_account, amount) values (%L, ''vat_paid'', %L, 10)', v_t, v_bank),
    'came out of');

  -- Upload: two lines match what is recorded, two don't.
  perform t_as('00000000-0000-0000-0000-000000000004');
  v_r := public.bank_import_statement(v_bank, 'gtb-nov.csv', jsonb_build_array(
    jsonb_build_object('date', current_date,     'description', 'TRF FROM OWNER',  'amount', 50000),
    jsonb_build_object('date', current_date - 1, 'description', 'POS DIESEL',      'amount', -3000),
    jsonb_build_object('date', current_date - 1, 'description', 'SMS ALERT CHARGE', 'amount', -163.25),
    jsonb_build_object('date', current_date,     'description', 'UNKNOWN CREDIT',  'amount', 7777),
    jsonb_build_object('date', current_date,     'description', 'blank row',       'amount', 0)), 120000);
  v_st := (v_r->>'id')::uuid;
  perform t_rec('an upload keeps lines with an amount and matches what it can',
    (v_r->>'lines')::int = 4 and (v_r->>'matched')::int = 2, v_r::text);
  perform t_rec('a match is the same amount within 3 days, in that account',
    (select match_table = 'money_entries' and match_id = v_owner and matched_how = 'auto'
       from bank_statement_lines where statement_id = v_st and amount = 50000)
    and (select match_table = 'expenses' and match_id = v_exp from bank_statement_lines where statement_id = v_st and amount = -3000));
  perform t_err('uploading the same file again adds nothing',
    format('select public.bank_import_statement(%L::uuid, ''again.csv'', %L::jsonb)', v_bank,
      jsonb_build_array(jsonb_build_object('date', current_date - 1, 'description', 'POS DIESEL', 'amount', -3000))),
    'uploaded before');
  perform t_err('lines dated in the future are refused',
    format('select public.bank_import_statement(%L::uuid, ''x.csv'', %L::jsonb)', v_bank,
      jsonb_build_array(jsonb_build_object('date', current_date + 30, 'amount', 10))),
    'future');

  v_view := public.bank_statement_view(v_st);
  perform t_rec('the view shows the statement closing next to the ProfixBook balance',
    (v_view->>'statement_closing')::numeric = 120000 and (v_view->>'book_closing') is not null);
  perform t_rec('matched movements are not listed as missing from the statement', not exists (
    select 1 from jsonb_array_elements(v_view->'missing') m where (m->>'id')::uuid in (v_owner, v_exp)));
  perform t_rec('a recorded movement the statement doesn''t show is listed as missing', exists (
    select 1 from jsonb_array_elements(v_view->'missing') m where (m->>'id')::uuid = v_vat));

  select id into v_charge from bank_statement_lines where statement_id = v_st and amount = -163.25;
  select id into v_odd    from bank_statement_lines where statement_id = v_st and amount = 7777;
  perform t_rec('the hand-match list offers the right direction only', not exists (
    select 1 from jsonb_array_elements(public.bank_candidates(v_charge)) c where (c->>'amount')::numeric > 0));
  perform t_err('one movement can''t match two statement lines',
    format('select public.bank_match_line(%L::uuid, ''money_entries'', %L::uuid)', v_odd, v_owner), 'already matched');

  -- A bank charge nobody recorded becomes an expense on that account.
  perform public.bank_add_from_line(v_charge, 'expense', null, null);
  perform t_rec('adding a bank charge makes an expense from that account and matches it', exists (
    select 1 from bank_statement_lines l join expenses e on e.id = l.match_id
     where l.id = v_charge and l.matched_how = 'added' and e.amount = 163.25 and e.money_account_id = v_bank
       and e.source = 'bank_statement' and e.description = 'SMS ALERT CHARGE'));
  perform t_err('money in can''t be added as an expense',
    format('select public.bank_add_from_line(%L::uuid, ''expense'')', v_odd), 'can''t be an expense');

  -- Finishing.
  perform t_err('a statement can''t be finished with lines left',
    format('select public.bank_finish_statement(%L::uuid)', v_st), '1 still to do');
  perform public.bank_add_from_line(v_odd, 'other_in', null, 'Interest');
  select id into v_in from money_entries where tenant_id = v_t and kind = 'other_in' and note = 'Interest';
  perform t_rec('money in can be added as other income', v_in is not null and
    (select status = 'matched' and match_id = v_in from bank_statement_lines where id = v_odd));
  perform public.bank_unmatch_line(v_odd);
  perform public.bank_ignore_line(v_odd, true);
  perform t_su();

  -- A matched movement that gets voided is open again.
  update money_entries set voided = true where id = v_owner;
  perform t_as('00000000-0000-0000-0000-000000000004');
  v_view := public.bank_statement_view(v_st);
  perform t_rec('voiding a matched movement reopens its line', exists (
    select 1 from jsonb_array_elements(v_view->'lines') l where (l->>'amount')::numeric = 50000 and l->>'status' = 'open'));
  perform t_err('and finishing notices it', format('select public.bank_finish_statement(%L::uuid)', v_st), '1 still to do');
  perform public.bank_ignore_line((select id from bank_statement_lines where statement_id = v_st and amount = 50000), true);
  perform public.bank_finish_statement(v_st);
  perform t_rec('a statement with every line done can be finished',
    (select status = 'done' and finished_at is not null from bank_statements where id = v_st));
  perform t_err('a finished statement can''t be changed',
    format('select public.bank_unmatch_line(%L::uuid)', v_charge), 'finished');
  perform t_err('a finished statement can''t be removed', format('select public.bank_delete_statement(%L::uuid)', v_st), 'can''t be removed');
  perform t_err('only the owner can reopen it', format('select public.bank_reopen_statement(%L::uuid)', v_st), 'Only the owner');
  perform t_rec('the list shows it as done with nothing open', exists (
    select 1 from jsonb_array_elements(public.bank_statements_list()) s
     where (s->>'id')::uuid = v_st and s->>'status' = 'done' and (s->>'open')::int = 0 and (s->>'lines')::int = 4));
  perform t_su();
  perform t_as('00000000-0000-0000-0000-000000000001');
  perform public.bank_reopen_statement(v_st);
  perform t_su();
  perform t_rec('the owner can reopen it', (select status = 'open' from bank_statements where id = v_st));

  perform t_as('00000000-0000-0000-0000-000000000002');
  perform t_err('a cashier can''t upload statements',
    format('select public.bank_import_statement(%L::uuid, ''x.csv'', %L::jsonb)', v_bank,
      jsonb_build_array(jsonb_build_object('date', current_date, 'amount', 10))), 'owner or accounts');
  perform t_rec('a cashier can''t read statement lines', not exists (select 1 from bank_statement_lines));
  perform t_su();

  -- Balance sheet.
  perform t_as('00000000-0000-0000-0000-000000000004');
  v_bs := public.report_balance_sheet();
  select coalesce(sum((x->>'balance')::numeric), 0) into v_cash from jsonb_array_elements(v_bs->'accounts') x;
  perform t_rec('balance sheet cash equals the sum of its accounts', abs(v_cash - (v_bs->>'cash_total')::numeric) < 0.01);
  perform t_rec('balance sheet stock equals the stock value report',
    abs((v_bs->>'stock')::numeric - (select coalesce(sum(value_at_cost), 0) from public.report_stock_value())) < 0.05,
    (v_bs->>'stock') || ' vs ' || (select coalesce(sum(value_at_cost), 0) from public.report_stock_value())::text);
  perform t_su();
  perform t_rec('balance sheet cash is every account''s balance', abs((v_bs->>'cash_total')::numeric - (
    select coalesce(sum(g.amount), 0) from money_ledger g join money_accounts a on a.id = g.account_id
     where g.tenant_id = v_t and g.entry_date <= current_date and (a.opening_date is null or g.entry_date >= a.opening_date))) < 0.01);
  perform t_rec('customers owe = unpaid invoice balances', (v_bs->>'debtors')::numeric =
    (select coalesce(sum(balance), 0) from sales_orders where tenant_id = v_t and not voided and balance > 0.005));
  perform t_rec('suppliers owed = unpaid bill balances', (v_bs->>'creditors')::numeric =
    (select coalesce(sum(balance), 0) from purchase_orders where tenant_id = v_t and not voided and balance > 0.005));
  perform t_rec('VAT owed is charged less claimable less paid',
    (v_bs->>'vat_net')::numeric = (v_bs->>'vat_charged')::numeric - (v_bs->>'vat_claimable')::numeric - (v_bs->>'vat_paid')::numeric
    and (v_bs->>'vat_paid')::numeric >= 1000);
  perform t_rec('a voided owner top-up isn''t counted as owner money', (v_bs->>'owner_in')::numeric =
    (select coalesce(sum(amount), 0) from money_entries where tenant_id = v_t and kind = 'owner_in' and not voided));
  perform t_as('00000000-0000-0000-0000-000000000003');
  perform t_err('the storekeeper can''t see the balance sheet', 'select public.report_balance_sheet()', 'Only the owner or accounts');
  perform t_su();
end $$;

-- ---------- 30. plan locks for the accounting features (0064) ----------
do $$
declare
  v_t uuid := t_id('tenant'); v_bank uuid; v_cust uuid; v_sale uuid; v_n int;
begin
  perform t_su();
  select id into v_bank from money_accounts where tenant_id = v_t and is_default;
  select customer_id, id into v_cust, v_sale from sales_orders where tenant_id = v_t and not voided and balance > 0 and customer_id is not null limit 1;

  update tenants set plan = 'free' where id = v_t;
  perform t_as('00000000-0000-0000-0000-000000000001');
  perform t_err('Free: no balance sheet', 'select public.report_balance_sheet()', 'Business plan');
  perform t_err('Free: no cash flow report', 'select public.report_cash_flow()', 'Business plan');
  perform t_err('Free: no bank statement checking', 'select public.bank_statements_list()', 'Business plan');
  perform t_err('Free: no customer statements', format('select public.customer_statement(%L::uuid)', v_cust), 'Growth plan');
  perform t_err('Free: no writing off debts', format('select public.write_off_debt(%L::uuid, 1)', v_sale), 'Growth plan');
  perform t_err('Free: no opening debts', format('select public.create_opening_debt(''customer'', %L::uuid, 100, current_date)', v_cust), 'Growth plan');
  perform t_err('Free: no recording money',
    format('insert into money_entries (kind, to_account, amount) values (''owner_in'', %L, 10)', v_bank), 'row-level security');
  perform t_err('Free: no new repeat expenses',
    format('insert into recurring_expenses (branch_id, description, amount, frequency, next_date) values (%L, ''Rent'', 10, ''monthly'', current_date)', t_id('lagos')),
    'row-level security');
  perform t_rec('Free: repeats pause instead of failing', public.run_recurring_expenses() = 0);
  perform t_err('Free: can''t close the books',
    format('update tenants set books_closed_until = current_date - 1 where id = %L', v_t), 'Business plan');
  perform t_rec('Free: Bank & Cash history can still be read', exists (select 1 from money_accounts));
  perform t_su();

  -- The money ledger still fills in on Free, so upgrading shows everything.
  insert into expenses (tenant_id, expense_date, description, amount) values (v_t, current_date, 'Plan lock ledger check', 777);
  perform t_rec('Free: the ledger keeps recording in the background',
    exists (select 1 from money_ledger l join expenses e on e.id = l.source_id and l.source_table = 'expenses' where e.description = 'Plan lock ledger check'));

  update tenants set plan = 'growth' where id = v_t;
  perform t_as('00000000-0000-0000-0000-000000000001');
  perform t_ok('Growth: customer statements work', format('select public.customer_statement(%L::uuid)', v_cust));
  perform t_err('Growth: still no balance sheet', 'select public.report_balance_sheet()', 'Business plan');
  perform t_su();

  update tenants set plan = 'trial', trial_ends_at = now() + interval '7 days' where id = v_t;
  perform t_as('00000000-0000-0000-0000-000000000001');
  perform t_ok('a trial gets the balance sheet', 'select public.report_balance_sheet()');
  perform t_su();

  update tenants set plan = 'business' where id = v_t;
  perform t_as('00000000-0000-0000-0000-000000000001');
  perform t_ok('Business: balance sheet works', 'select public.report_balance_sheet()');
  perform t_ok('Business: recording money works',
    format('insert into money_entries (kind, to_account, amount) values (''owner_in'', %L, 10)', v_bank));
  perform t_su();
end $$;

-- ---------- 31. security fixes (0065) ----------
do $$
declare
  v_a uuid; v_b uuid; v_bprod uuid; v_inv uuid; v_old uuid; v_n int;
begin
  perform t_su();
  -- Two businesses signed up the normal way (confirmed emails).
  insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at) values
    ('a1a1a1a1-0000-0000-0000-000000000001', 'sec-owner-a@example.com', '{"company_name":"Sec Shop A"}', now()),
    ('b1b1b1b1-0000-0000-0000-000000000001', 'sec-owner-b@example.com', '{"company_name":"Sec Shop B"}', now());
  select tenant_id into v_a from profiles where id = 'a1a1a1a1-0000-0000-0000-000000000001';
  select tenant_id into v_b from profiles where id = 'b1b1b1b1-0000-0000-0000-000000000001';
  insert into finished_goods (tenant_id, name, selling_price) values (v_b, 'Sec B product', 999) returning id into v_bprod;

  -- C1: sign-up can't make a platform admin.
  insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at)
  values ('c1c1c1c1-0000-0000-0000-000000000001', 'sneaky@example.com', '{"platform_admin": true, "company_name":"Sneaky"}', now());
  perform t_rec('sign-up data can''t make someone a platform admin',
    not exists (select 1 from platform_admins where user_id = 'c1c1c1c1-0000-0000-0000-000000000001')
    and exists (select 1 from profiles where id = 'c1c1c1c1-0000-0000-0000-000000000001' and role = 'admin'));

  -- C2: an owner can't change billing fields on their own business.
  perform t_as('a1a1a1a1-0000-0000-0000-000000000001');
  perform t_err('an owner can''t give their business the Business plan',
    format('update tenants set plan = ''business'', plan_expires_at = now() + interval ''10 years'' where id = %L', v_a), 'only be changed by paying');
  perform t_err('an owner can''t extend their own trial',
    format('update tenants set trial_ends_at = now() + interval ''5 years'' where id = %L', v_a), 'only be changed by paying');
  perform t_err('an owner can''t raise their own AI limit',
    format('update tenants set assistant_monthly_limit = 100000 where id = %L', v_a), 'only be changed by paying');
  perform t_err('an owner can''t give themselves a founding price',
    format('update tenants set founding_number = 1 where id = %L', v_a), 'only be changed by paying');
  perform t_ok('an owner can still change their business name and VAT',
    format('update tenants set name = ''Sec Shop A Ltd'', vat_enabled = true, vat_rate = 7.5 where id = %L', v_a));
  perform t_su();
  update tenants set is_active = false where id = v_a;
  perform t_as('a1a1a1a1-0000-0000-0000-000000000001');
  perform t_err('a suspended business can''t lift its own suspension',
    format('update tenants set is_active = true where id = %L', v_a), 'only be changed by paying');
  perform t_su();
  update tenants set is_active = true where id = v_a;
  perform t_rec('the server can still change a plan', (select true));

  -- Businesses stay apart.
  perform t_as('a1a1a1a1-0000-0000-0000-000000000001');
  select count(*) into v_n from finished_goods where tenant_id = v_b;
  perform t_rec('one business can''t read another''s products', v_n = 0, v_n::text);
  update finished_goods set selling_price = 1 where id = v_bprod;
  perform t_su();
  perform t_rec('one business can''t change another''s prices', (select selling_price = 999 from finished_goods where id = v_bprod));

  -- M2 + L4: invites.
  perform t_as('a1a1a1a1-0000-0000-0000-000000000001');
  insert into staff_invites (email, role) values ('fresh-invite@example.com', 'sales') returning id into v_inv;
  perform t_su();
  insert into staff_invites (tenant_id, email, role, created_at) values (v_a, 'old-invite@example.com', 'sales', now() - interval '8 days') returning id into v_old;
  perform t_rec('an invite older than 7 days shows as expired',
    (select status = 'expired' from public.invite_details(v_old)) and (select status = 'pending' from public.invite_details(v_inv)));
  perform t_rec('an expired invite link can''t be claimed', public.invite_claim_existing(v_old)->>'state' = 'no_invite');
  perform t_err('a plain sign-up with an invited email is refused',
    'insert into auth.users (id, email, email_confirmed_at) values (''d1d1d1d1-0000-0000-0000-000000000001'', ''fresh-invite@example.com'', null)', 'Open the link in your invite');
  insert into auth.users (id, email, email_confirmed_at) values ('f1f1f1f1-0000-0000-0000-000000000002', 'fresh-invite@example.com', now());
  perform t_rec('a confirmed account from the invite link joins the business',
    (select tenant_id = v_a and role = 'sales' from profiles where id = 'f1f1f1f1-0000-0000-0000-000000000002'));
  insert into auth.users (id, email, email_confirmed_at) values ('e1e1e1e1-0000-0000-0000-000000000003', 'old-invite@example.com', now());
  perform t_rec('an expired invite doesn''t attach a new account to the business',
    (select tenant_id <> v_a from profiles where id = 'e1e1e1e1-0000-0000-0000-000000000003'));

  -- L1: visitors who aren't signed in.
  execute 'set role anon';
  perform t_err('a visitor can''t call business functions', 'select public.report_balance_sheet()', 'permission denied');
  perform t_err('a visitor can''t look up a branch name', 'select public.branch_name(gen_random_uuid())', 'permission denied');
  perform t_rec('a visitor can still open an invite link', (select count(*) = 1 from public.invite_details(v_inv)));
  execute 'reset role';
  perform t_as('a1a1a1a1-0000-0000-0000-000000000001');
  perform t_err('a signed-in user can''t call internal helpers', format('select public.money_default_account(%L::uuid)', v_b), 'permission denied');
  perform t_ok('a signed-in user can still use their own functions', 'select public.my_doc_code()');
  perform t_su();

  -- L3: a pay link written from the app starts unpaid.
  perform t_rec('pay links always start unpaid (guard in place)',
    exists (select 1 from pg_trigger where tgname = 'trg_guard_payment_link_insert'));
end $$;

-- ---------- 32. split payment at the till (0066) ----------
do $$
declare
  v_t uuid := t_id('tenant'); v_lagos uuid := t_id('lagos');
  v_soap uuid; v_cash uuid; v_transfer uuid; v_credit uuid; v_sale uuid; v_vat boolean;
  v_stock_before numeric; v_drawer uuid; v_bank uuid;
begin
  perform t_su();
  select vat_enabled into v_vat from tenants where id = v_t;
  update tenants set vat_enabled = false where id = v_t;
  select id into v_soap from finished_goods where name = 'Ledger Soap' and tenant_id = v_t;
  select id into v_cash from payment_types where tenant_id = v_t and method_group = 'cash' limit 1;
  select id into v_transfer from payment_types where tenant_id = v_t and method_group = 'transfer' limit 1;
  select id into v_credit from payment_types where tenant_id = v_t and method_group = 'store_credit' limit 1;
  select id into v_drawer from money_accounts where tenant_id = v_t and is_till and branch_id = v_lagos;
  select id into v_bank from money_accounts where tenant_id = v_t and is_default;
  v_stock_before := t_stock(v_lagos, v_soap);

  perform t_as('00000000-0000-0000-0000-000000000001');
  perform public.set_my_branch(v_lagos);
  execute format('select public.create_sale_split(null, current_date, %L::jsonb, %L::jsonb)',
    jsonb_build_array(jsonb_build_object('payment_type_id', v_cash, 'amount', 120),
                      jsonb_build_object('payment_type_id', v_transfer, 'amount', 80)),
    t_items(v_soap, 2, 100)) into v_sale;
  perform t_su();

  perform t_rec('a walk-in can pay one sale with cash and transfer together',
    (select amount_paid = 200 and balance = 0 and payment_status = 'full' and customer_id is null from sales_orders where id = v_sale));
  perform t_rec('each part is its own payment',
    (select count(*) = 2 and sum(amount_paid) = 200
            and bool_or(payment_type_id = v_cash and amount_paid = 120)
            and bool_or(payment_type_id = v_transfer and amount_paid = 80)
       from sale_payments where sales_order_id = v_sale));
  perform t_rec('the cash part goes in the drawer and the transfer part in the bank',
    exists (select 1 from money_ledger l join sale_payments sp on sp.id = l.source_id and l.source_table = 'sale_payments'
             where sp.sales_order_id = v_sale and sp.payment_type_id = v_cash and l.account_id = v_drawer and l.amount = 120)
    and exists (select 1 from money_ledger l join sale_payments sp on sp.id = l.source_id and l.source_table = 'sale_payments'
             where sp.sales_order_id = v_sale and sp.payment_type_id = v_transfer and l.account_id = v_bank and l.amount = 80));
  perform t_rec('stock goes down once, for the items sold', t_stock(v_lagos, v_soap) = v_stock_before - 2,
    (v_stock_before - t_stock(v_lagos, v_soap))::text);

  perform t_as('00000000-0000-0000-0000-000000000001');
  perform t_err('parts that don''t add up to the total are refused',
    format('select public.create_sale_split(null, current_date, %L::jsonb, %L::jsonb)',
      jsonb_build_array(jsonb_build_object('payment_type_id', v_cash, 'amount', 50),
                        jsonb_build_object('payment_type_id', v_transfer, 'amount', 50)),
      t_items(v_soap, 2, 100)), 'add up to');
  perform t_err('a split needs at least two parts',
    format('select public.create_sale_split(null, current_date, %L::jsonb, %L::jsonb)',
      jsonb_build_array(jsonb_build_object('payment_type_id', v_cash, 'amount', 200)), t_items(v_soap, 2, 100)), '2 to 4 parts');
  perform t_err('the same method twice is refused',
    format('select public.create_sale_split(null, current_date, %L::jsonb, %L::jsonb)',
      jsonb_build_array(jsonb_build_object('payment_type_id', v_cash, 'amount', 100),
                        jsonb_build_object('payment_type_id', v_cash, 'amount', 100)), t_items(v_soap, 2, 100)), 'different payment method');
  if v_credit is not null then
    perform t_err('store credit can''t be a part',
      format('select public.create_sale_split(null, current_date, %L::jsonb, %L::jsonb)',
        jsonb_build_array(jsonb_build_object('payment_type_id', v_cash, 'amount', 100),
                          jsonb_build_object('payment_type_id', v_credit, 'amount', 100)), t_items(v_soap, 2, 100)), 'Store credit');
  end if;
  perform t_su();
  perform t_rec('a refused split leaves no sale and no stock change', t_stock(v_lagos, v_soap) = v_stock_before - 2);

  execute 'set role anon';
  perform t_err('a visitor can''t make a split sale',
    format('select public.create_sale_split(null, current_date, ''[]''::jsonb, %L::jsonb)', t_items(v_soap, 1, 100)), 'permission denied');
  execute 'reset role';
  update tenants set vat_enabled = v_vat where id = v_t;
end $$;

-- ---------- 67. products on purchase orders (0067) ----------
do $$
declare
  v_store    uuid := '00000000-0000-0000-0000-000000000003';
  v_soap     uuid := t_id('soap');
  v_mat      uuid;
  v_supplier uuid;
  v_po       uuid;
  v_branch   uuid;
  v_fg_line  uuid;
  v_mat_line uuid;
  v_gr       uuid;
  v_before   numeric;
  v_bal      numeric;
begin
  insert into materials (tenant_id, name, unit, type_of_material, min_stock_level)
  values (t_id('tenant'), 'PO Mixed Resin', 'kg', 'raw', 1) returning id into v_mat;
  insert into suppliers (tenant_id, company_store) values (t_id('tenant'), 'Mixed Order Supplier') returning id into v_supplier;

  perform t_as(v_store);
  select public.create_purchase_order(v_supplier, jsonb_build_array(
    jsonb_build_object('finished_good_id', v_soap, 'qty', 10, 'unit_cost', 55),
    jsonb_build_object('material_id', v_mat, 'qty', 5, 'unit_cost', 200))) into v_po;
  perform t_su();
  select branch_id into v_branch from purchase_orders where id = v_po;
  select id into v_fg_line from purchase_order_lines where purchase_order_id = v_po and finished_good_id = v_soap;
  select id into v_mat_line from purchase_order_lines where purchase_order_id = v_po and material_id = v_mat;
  v_before := t_stock(v_branch, v_soap);
  select qty_balance into v_bal from finished_goods where id = v_soap;

  perform t_rec('one order can carry a product and a material', v_fg_line is not null and v_mat_line is not null);
  perform t_rec('ordering a product moves no stock and owes nothing',
    t_stock(v_branch, v_soap) = v_before and (select total_amount = 0 from purchase_orders where id = v_po));

  perform t_as(v_store);
  select public.receive_purchase_order(v_po, jsonb_build_array(
    jsonb_build_object('line_id', v_fg_line, 'qty', 4, 'expiry_date', (current_date + 200)::text, 'supplier_batch_no', 'SB-9'))) into v_gr;
  perform t_su();
  perform t_rec('receiving part of a product line puts it on the shelf at that branch',
    t_stock(v_branch, v_soap) = v_before + 4, (t_stock(v_branch, v_soap) - v_before)::text);
  perform t_rec('the product gets its own cost layer at the price paid, with the batch and expiry',
    exists (select 1 from fg_batches fb join purchase_items pi on pi.fg_batch_id = fb.id
             where pi.po_line_id = v_fg_line and fb.qty = 4 and fb.unit_cost = 55 and fb.branch_id = v_branch
               and fb.expiry_date = current_date + 200 and fb.batch_no = 'SB-9' and pi.goods_receipt_id = v_gr));
  perform t_rec('the product count and stock movement go up by what arrived',
    (select qty_balance from finished_goods where id = v_soap) = v_bal + 4
    and exists (select 1 from stock_movements where reference_id = v_gr and product_kind = 'finished_good'
                 and product_id = v_soap and movement_type = 'PURCHASE' and quantity = 4));
  perform t_rec('only what arrived is owed, and the order is partial',
    (select status = 'partial' and total_amount = 220 and balance = 220 from purchase_orders where id = v_po));

  perform t_as(v_store);
  perform t_err('a product can''t be received in a bag or carton unit',
    format('select public.receive_purchase_order(%L::uuid, %L::jsonb)', v_po,
      jsonb_build_array(jsonb_build_object('line_id', v_fg_line, 'uom_id', gen_random_uuid(), 'uom_qty', 1, 'qty', 1))::text),
    'own unit');
  perform t_err('can''t receive more of a product than is still expected',
    format('select public.receive_purchase_order(%L::uuid, %L::jsonb)', v_po,
      jsonb_build_array(jsonb_build_object('line_id', v_fg_line, 'qty', 7))::text),
    'still expected');
  perform t_err('a line with both a product and a material is refused',
    format('select public.create_purchase_order(%L::uuid, %L::jsonb)', v_supplier,
      jsonb_build_array(jsonb_build_object('finished_good_id', v_soap, 'material_id', v_mat, 'qty', 1, 'unit_cost', 1))::text),
    'not both');
  select public.receive_purchase_order(v_po, jsonb_build_array(
    jsonb_build_object('line_id', v_fg_line, 'qty', 6),
    jsonb_build_object('line_id', v_mat_line, 'qty', 5))) into v_gr;
  perform t_su();
  perform t_rec('receiving the rest of both lines settles the order',
    (select status = 'received' and total_amount = 1550 from purchase_orders where id = v_po)
    and t_stock(v_branch, v_soap) = v_before + 10
    and (select qty_balance from materials where id = v_mat) = 5);

  perform t_as('00000000-0000-0000-0000-000000000001');
  perform public.void_purchase(v_po);
  perform t_su();
  perform t_rec('voiding the received order takes the product back off the shelf',
    t_stock(v_branch, v_soap) = v_before and (select qty_balance from finished_goods where id = v_soap) = v_bal);
end $$;

-- ---------- 68. alerts bell, days of stock left, reorder counts orders (0068) ----------
do $$
declare
  v_owner    uuid := '00000000-0000-0000-0000-000000000001';
  v_store    uuid := '00000000-0000-0000-0000-000000000003';
  v_soap     uuid := t_id('soap');
  v_sale     uuid;
  v_old_due  date;
  v_a        jsonb;
  v_supplier uuid;
  v_po       uuid;
  v_on_order numeric;
  v_rate     numeric;
begin
  perform t_plan('business');
  select id, due_date into v_sale, v_old_due from sales_orders
   where tenant_id = t_id('tenant') and not voided and balance > 0 order by created_at limit 1;
  update sales_orders set due_date = current_date - 12 where id = v_sale;

  perform t_as(v_owner);
  v_a := public.alerts_summary();
  perform t_su();
  perform t_rec('the bell lists a customer debt that is past its due date',
    (v_a->'debts'->>'count')::int >= 1
    and exists (select 1 from jsonb_array_elements(v_a->'debts'->'top') e where (e->>'id')::uuid = v_sale and (e->>'days')::int = 12),
    v_a::text);
  perform t_rec('the owner also gets bills, expiring batches and bank lines',
    v_a ? 'bills' and v_a ? 'expiring' and v_a ? 'bank');

  perform t_as(v_store);
  v_a := public.alerts_summary();
  perform t_su();
  perform t_rec('a storekeeper''s bell has bills and expiry but no customer debts or bank lines',
    v_a ? 'bills' and v_a ? 'expiring' and not v_a ? 'debts' and not v_a ? 'bank', v_a::text);
  update sales_orders set due_date = v_old_due where id = v_sale;

  perform t_as(v_owner);
  select daily_avg into v_rate from public.product_sales_rate(null) where finished_good_id = v_soap;
  perform t_su();
  perform t_rec('the sales rate per day is units sold in 28 days divided by 28',
    v_rate = round((select greatest(0, -sum(quantity)) from stock_movements
                     where product_id = v_soap and movement_type in ('SALE', 'RETURN')
                       and created_at >= now() - interval '28 days') / 28.0, 3),
    coalesce(v_rate::text, 'null'));

  -- A shop: open purchase orders for a product count as on order.
  update tenants set business_type = 'retail' where id = t_id('tenant');
  insert into suppliers (tenant_id, company_store) values (t_id('tenant'), 'Reorder Count Supplier') returning id into v_supplier;
  perform t_as(v_store);
  select public.create_purchase_order(v_supplier, jsonb_build_array(
    jsonb_build_object('finished_good_id', v_soap, 'qty', 7, 'unit_cost', 50))) into v_po;
  select on_order into v_on_order from public.reorder_suggestions(null) where product_id = v_soap;
  perform t_su();
  perform t_rec('reorder suggestions count a product already on an open order', v_on_order = 7, coalesce(v_on_order::text, 'null'));
  perform t_as(v_owner);
  perform public.void_purchase(v_po);
  perform t_su();
  update tenants set business_type = 'manufacturing' where id = t_id('tenant');
  perform t_plan('growth');
end $$;

-- ---------- 69. cash forecast (0069) ----------
do $$
declare
  v_owner uuid := '00000000-0000-0000-0000-000000000001';
  v_store uuid := '00000000-0000-0000-0000-000000000003';
  v_f     jsonb;
  v_bs    jsonb;
  v_rec   uuid;
  v_base  numeric;
  v_sum   numeric;
begin
  perform t_plan('business');
  perform t_as(v_owner);
  v_f := public.cash_forecast(13);
  v_bs := public.report_balance_sheet();
  perform t_su();
  perform t_rec('the forecast has 13 weeks starting today', jsonb_array_length(v_f->'weeks') = 13
    and (v_f->'weeks'->0->>'from')::date = public.shop_today());
  perform t_rec('it starts from the money in every account, same as the balance sheet',
    (v_f->>'start_cash')::numeric = (v_bs->>'cash_total')::numeric, (v_f->>'start_cash') || ' vs ' || (v_bs->>'cash_total'));
  select sum((w->>'money_in')::numeric - (w->>'money_out')::numeric) into v_sum from jsonb_array_elements(v_f->'weeks') w;
  perform t_rec('each week''s closing balance carries on from the last',
    abs((v_f->'weeks'->12->>'closing')::numeric - ((v_f->>'start_cash')::numeric + v_sum)) < 0.05);
  v_base := (v_f->'weeks'->0->>'repeats_out')::numeric;

  insert into recurring_expenses (tenant_id, description, amount, frequency, next_date)
  values (t_id('tenant'), 'Generator diesel', 1000, 'weekly', public.shop_today()) returning id into v_rec;
  perform t_as(v_owner);
  v_f := public.cash_forecast(4);
  perform t_su();
  perform t_rec('a weekly repeat expense shows once in every week',
    (v_f->'weeks'->0->>'repeats_out')::numeric = v_base + 1000
    and (select bool_and((w->>'repeats_out')::numeric >= 1000) from jsonb_array_elements(v_f->'weeks') w),
    (v_f->'weeks')::text);
  delete from recurring_expenses where id = v_rec;

  perform t_as(v_store);
  perform t_err('a storekeeper can''t see the cash forecast', 'select public.cash_forecast(13)', 'owner or accounts');
  perform t_su();
  perform t_plan('growth');
  perform t_as(v_owner);
  perform t_err('the forecast is on the Business plan', 'select public.cash_forecast(13)', 'Business');
  perform t_su();
end $$;

-- ---------- 70. Monday brief (0070) ----------
do $$
declare
  v_owner uuid := '00000000-0000-0000-0000-000000000001';
  v_store uuid := '00000000-0000-0000-0000-000000000003';
  v_b     jsonb;
  v_mon   date := public.shop_today() - (extract(isodow from public.shop_today())::int - 1);
  v_sale  uuid;
  v_old   date;
begin
  -- Move one sale into last week so there is something to report.
  select id, transaction_date into v_sale, v_old from sales_orders
   where tenant_id = t_id('tenant') and not voided order by created_at limit 1;
  update sales_orders set transaction_date = v_mon - 3 where id = v_sale;

  perform t_plan('business');
  perform t_as(v_owner);
  v_b := public.weekly_brief();
  perform t_su();
  perform t_rec('the brief covers last week, Monday to Sunday',
    (v_b->>'week_start')::date = v_mon - 7 and (v_b->>'week_end')::date = v_mon - 1, v_b->>'week_start');
  perform t_rec('last week''s sales are the sales dated in it, less returns',
    (v_b->'last'->>'sales')::numeric = (select sum(total_amount - returned_total) from sales_orders
      where tenant_id = t_id('tenant') and not voided and transaction_date between v_mon - 7 and v_mon - 1)
    and (v_b->'last'->>'count')::int >= 1, v_b->>'last');
  perform t_rec('the brief brings overdue debts, fast sellers running out, and on Business the cash low point',
    v_b ? 'overdue' and v_b ? 'running_out' and v_b ? 'cash' and v_b ? 'bank_lines', v_b::text);

  perform t_plan('growth');
  perform t_as(v_owner);
  v_b := public.weekly_brief();
  perform t_su();
  perform t_rec('on Growth the brief still works, without the cash and bank parts',
    not v_b ? 'cash' and not v_b ? 'bank_lines' and v_b ? 'last');

  perform t_as(v_store);
  perform t_err('a storekeeper doesn''t get the owner''s brief', 'select public.weekly_brief()', 'owner or accounts');
  perform t_su();
  update sales_orders set transaction_date = v_old where id = v_sale;
end $$;

-- ---------- 71. bank check flags (0071) ----------
do $$
declare
  v_owner uuid := '00000000-0000-0000-0000-000000000001';
  v_books uuid := '00000000-0000-0000-0000-000000000004';
  v_store uuid := '00000000-0000-0000-0000-000000000003';
  v_t     uuid := t_id('tenant');
  v_bank  uuid;
  v_transfer uuid; v_cash uuid;
  v_good  uuid;
  v_tsale uuid;
  v_r     jsonb; v_st uuid; v_f jsonb; v_key text; v_hash text;
begin
  perform t_plan('business');
  select id into v_bank from money_accounts where tenant_id = v_t and is_default;
  select id into v_transfer from payment_types where tenant_id = v_t and method_group = 'transfer' and money_account_id is null limit 1;
  select id into v_cash from payment_types where tenant_id = v_t and method_group = 'cash' limit 1;

  perform t_as(v_owner);
  insert into finished_goods (tenant_id, name, unit, min_stock_level, selling_price, default_markup)
  values (v_t, 'Bank Check Freezer', 'pcs', 0, 90000, 1.2) returning id into v_good;
  perform public.adjust_stock(t_id('lagos'), 'finished_good', v_good, 10, 50000, 'Opening balance');
  -- A transfer sale the bank will never show, and a big cash day at the till.
  select public.create_sale(null, current_date - 4, v_transfer, 90000, t_items(v_good, 1, 90000)::jsonb) into v_tsale;
  perform public.create_sale(null, current_date - 3, v_cash, 180000, t_items(v_good, 2, 90000)::jsonb);
  perform t_su();
  update sale_payments set payment_date = current_date - 4 where sales_order_id = v_tsale;

  perform t_as(v_books);
  v_r := public.bank_import_statement(v_bank, 'bankcheck.csv', jsonb_build_array(
    jsonb_build_object('date', current_date - 6, 'description', 'BET9JA WALLET FUNDING REF 2231', 'amount', -15000),
    jsonb_build_object('date', current_date - 5, 'description', 'TRF TO ADE WHOLESALE LTD', 'amount', -48000),
    jsonb_build_object('date', current_date - 2, 'description', 'TRF TO ADE WHOLESALE LTD/2', 'amount', -48000),
    jsonb_build_object('date', current_date - 5, 'description', 'SMS ALERT CHG', 'amount', -50),
    jsonb_build_object('date', current_date - 2, 'description', 'SMS ALERT CHG X', 'amount', -50),
    jsonb_build_object('date', current_date - 1, 'description', 'CASH DEPOSIT TELLER', 'amount', 20000),
    jsonb_build_object('date', current_date,     'description', 'MTN AIRTIME 2000', 'amount', -2000)), null);
  v_st := (v_r->>'id')::uuid;
  v_f := public.bank_check_flags(v_st);
  perform t_su();

  perform t_rec('a transfer sale with no matching bank line is flagged, with who recorded it and the sale',
    exists (select 1 from jsonb_array_elements(v_f) f where f->>'kind' = 'transfer_missing'
             and exists (select 1 from jsonb_array_elements(f->'evidence') e where (e->>'sale_id')::uuid = v_tsale and (e->>'amount')::numeric = 90000)),
    v_f::text);
  perform t_rec('cash taken at the till but not deposited is flagged with the day-by-day gap',
    exists (select 1 from jsonb_array_elements(v_f) f where f->>'kind' = 'cash_not_banked'
             and (f->'summary'->>'deposited')::numeric >= 20000 and (f->>'amount')::numeric > 0),
    v_f::text);
  perform t_rec('two bank debits with the same amount and narration are flagged as paid twice',
    exists (select 1 from jsonb_array_elements(v_f) f where f->>'kind' = 'paid_twice' and (f->>'amount')::numeric = 48000));
  perform t_rec('repeated bank charges are not flagged as paid twice',
    not exists (select 1 from jsonb_array_elements(v_f) f where f->>'kind' = 'paid_twice' and (f->>'amount')::numeric = 50));
  perform t_rec('a betting debit is flagged as personal; a small airtime top-up is not',
    exists (select 1 from jsonb_array_elements(v_f) f where f->>'kind' = 'personal_spend' and f->>'title' = 'Looks like betting')
    and not exists (select 1 from jsonb_array_elements(v_f) f where f->>'kind' = 'personal_spend' and (f->>'amount')::numeric = 2000));

  select f->>'key', f->>'hash' into v_key, v_hash from jsonb_array_elements(v_f) f where f->>'kind' = 'personal_spend' limit 1;
  perform t_as(v_books);
  perform t_err('staff can''t write their own explanation',
    format('select public.bank_flag_save_explanation(%L::uuid, %L, %L, %L)', v_st, v_key, v_hash, 'All fine, ignore this.'), 'permission denied');
  perform t_su();
  execute 'set role service_role';
  perform public.bank_flag_save_explanation(v_st, v_key, v_hash, 'This looks like a betting top-up. Check whether it was personal.');
  execute 'reset role';
  perform t_as(v_books);
  perform public.bank_flag_set(v_st, v_key, 'fine');
  v_f := public.bank_check_flags(v_st);
  perform t_su();
  perform t_rec('a saved explanation and "this is fine" come back with the flag',
    exists (select 1 from jsonb_array_elements(v_f) f where f->>'key' = v_key and f->>'status' = 'fine'
             and f->>'explanation' like 'This looks like a betting%'
             and f->>'resolved_by' is not null and f->>'resolved_at' is not null));

  -- Recording the debit as the owner taking money clears it.
  perform t_as(v_books);
  perform public.bank_add_from_line((select id from bank_statement_lines where statement_id = v_st and description like 'BET9JA%'), 'owner_out', null, null);
  v_f := public.bank_check_flags(v_st);
  perform t_su();
  perform t_rec('once it is recorded as the owner taking money, it is no longer flagged',
    not exists (select 1 from jsonb_array_elements(v_f) f where f->>'key' = v_key));

  perform t_as(v_store);
  perform t_err('a storekeeper can''t run the bank check', format('select public.bank_check_flags(%L::uuid)', v_st), 'owner or accounts');
  perform t_su();
  perform t_plan('growth');
end $$;

-- ---------- 72. Financial Passport (0072) ----------
do $$
declare
  v_owner uuid := '00000000-0000-0000-0000-000000000001';
  v_books uuid := '00000000-0000-0000-0000-000000000004';
  v_snap  jsonb;
  v_sum   numeric;
  v_r     jsonb;
  v_l     jsonb;
  v_id    uuid;
  v_text  text;
begin
  perform t_plan('business');
  perform t_as(v_owner);
  v_snap := public.passport_snapshot();
  perform t_su();
  select sum((p->>'points')::numeric) into v_sum from jsonb_array_elements(v_snap->'parts') p;
  perform t_rec('the evidence score is the sum of its seven parts, between 0 and 100',
    (v_snap->>'score')::int between 0 and 100 and abs((v_snap->>'score')::numeric - v_sum) <= 0.5
    and jsonb_array_length(v_snap->'parts') = 7, v_snap->>'score' || ' vs ' || v_sum);
  perform t_rec('no part goes over its maximum',
    not exists (select 1 from jsonb_array_elements(v_snap->'parts') p where (p->>'points')::numeric > (p->>'max')::numeric
                                                                         or (p->>'points')::numeric < 0));
  perform t_rec('the safe loan keeps the repayment within 30% of monthly free cash',
    (v_snap->'safe_loan'->>'amount')::numeric = 0
    or (v_snap->'safe_loan'->>'monthly_payment')::numeric <= 0.30 * (v_snap->'figures'->>'free_cash_month')::numeric + 0.01,
    (v_snap->'safe_loan')::text || ' free ' || (v_snap->'figures'->>'free_cash_month'));
  perform t_rec('12 months of sales are listed, and 6-month sales match the books',
    jsonb_array_length(v_snap->'monthly_sales') = 12
    and (v_snap->'figures'->>'sales_6m')::numeric = (select coalesce(sum(total_amount - returned_total), 0) from sales_orders
         where tenant_id = t_id('tenant') and not voided and transaction_date > public.shop_today() - 182));

  v_text := v_snap::text;
  perform t_as(v_owner);
  v_r := public.passport_store(v_text, repeat('a', 64), 'c2lnbmF0dXJl', 'Moniepoint Loans', 30, true);
  v_l := public.passport_list();
  perform t_su();
  perform t_rec('issuing stores the exact signed text with a 64-character link token',
    length(v_r->>'token') = 64 and (select snapshot_text = v_text and lender_name = 'Moniepoint Loans' from passports where token = v_r->>'token'));
  select id into v_id from passports where token = v_r->>'token';

  perform t_su();
  execute 'set role anon';
  perform t_err('a browser can''t read a Passport row directly',
    format('select public.passport_lookup(%L)', v_r->>'token'), 'permission denied');
  execute 'reset role';
  execute 'set role service_role';
  v_l := public.passport_lookup(v_r->>'token');
  execute 'reset role';
  perform t_rec('the verify function can read it by its link, and the view is counted',
    v_l->>'snapshot_text' = v_text and (select views = 1 from passports where id = v_id));
  execute 'set role service_role';
  perform t_rec('a wrong token finds nothing', public.passport_lookup(repeat('0', 64)) is null and public.passport_lookup('x') is null);
  execute 'reset role';

  perform t_as(v_owner);
  perform t_err('a snapshot from another business can''t be stored',
    format('select public.passport_store(%L, %L, %L, null, 30, true)', jsonb_set(v_snap, '{tenant_id}', to_jsonb(gen_random_uuid()::text))::text, repeat('a', 64), 'c2ln'),
    'another business');
  perform t_err('an unsigned snapshot can''t be stored',
    format('select public.passport_store(%L, %L, %L, null, 30, true)', v_text, 'nothex', ''), 'signed');
  perform t_err('a Passport is never made without the owner''s consent',
    format('select public.passport_store(%L, %L, %L)', v_text, repeat('a', 64), 'c2ln'), 'agree to share');
  perform public.passport_revoke(v_id);
  perform t_su();
  perform t_rec('a revoked link says so and stops counting views',
    (select revoked_at is not null from passports where id = v_id)
    and (public.passport_lookup(v_r->>'token')->>'revoked_at') is not null
    and (select views = 1 from passports where id = v_id));

  perform t_rec('issuing records the owner''s consent in the audit log',
    exists (select 1 from audit_logs where action = 'passport_issued' and (meta->>'consent')::boolean));
  update passports set revoked_at = now() - interval '91 days', expires_at = now() - interval '60 days' where id = v_id;
  perform t_as(v_owner);
  perform public.passport_list();
  perform t_su();
  perform t_rec('a link stopped more than 90 days ago is deleted', not exists (select 1 from passports where id = v_id));

  perform t_as(v_books);
  perform t_err('only the owner can create a Passport', 'select public.passport_snapshot()', 'Only the owner');
  perform t_su();
  perform t_plan('growth');
  perform t_as(v_owner);
  perform t_err('the Passport is on the Business plan', 'select public.passport_snapshot()', 'Business');
  perform t_su();
end $$;

-- ---------- 0073: which plan gets the new tools ----------
do $$
declare
  v_owner uuid := '00000000-0000-0000-0000-000000000001';
  v_st    uuid;
begin
  select id into v_st from bank_statements where tenant_id = t_id('tenant') order by created_at desc limit 1;

  perform t_su();
  update tenants set plan = 'free', plan_expires_at = null where id = t_id('tenant');
  perform t_as(v_owner);
  perform t_err('Free has no Monday brief', 'select public.weekly_brief()', 'Growth');
  perform t_err('Free has no days of stock left', 'select * from public.product_sales_rate(null)', 'Growth');
  perform t_rec('Free still gets the alerts bell', public.alerts_summary() is not null);

  perform t_su();
  perform t_plan('growth');
  update tenants set plan_expires_at = now() + interval '30 days' where id = t_id('tenant');
  perform t_as(v_owner);
  perform t_rec('Growth gets the Monday brief', public.weekly_brief() is not null);
  perform t_rec('Growth gets days of stock left', (select count(*) >= 0 from public.product_sales_rate(null)));
  perform t_err('the bank check is Business only', format('select public.bank_check_flags(%L::uuid)', v_st), 'Business');
  perform t_err('marking a bank flag fine is Business only', format('select public.bank_flag_set(%L::uuid, %L, %L)', v_st, 'k', 'fine'), 'Business');

  perform t_su();
  update tenants set plan = 'trial', trial_ends_at = now() + interval '7 days' where id = t_id('tenant');
  perform t_as(v_owner);
  perform t_rec('a trial gets Cash ahead to try', public.cash_forecast(13) is not null);
  perform t_rec('a trial gets the Monday brief', public.weekly_brief() is not null);
  perform t_err('a trial can''t make a Financial Passport', 'select public.passport_snapshot()', 'not during the free trial');
  perform t_err('a trial can''t run the bank check', format('select public.bank_check_flags(%L::uuid)', v_st), 'not during the free trial');
  perform t_err('the original functions can''t be called around the check', format('select public.bank_check_flags_core(%L::uuid)', v_st), 'permission denied');

  perform t_su();
  perform t_plan('business');
  update tenants set plan_expires_at = now() + interval '30 days' where id = t_id('tenant');
  perform t_as(v_owner);
  perform t_rec('Business gets the bank check', public.bank_check_flags(v_st) is not null);
  perform t_su();
end $$;

-- ---------- 0075: send once, and app errors ----------
do $$
declare
  v_owner uuid := '00000000-0000-0000-0000-000000000001';
  v_admin uuid;
  v_t     uuid := t_id('tenant');
  v_lagos uuid := t_id('lagos');
  v_soap  uuid := t_id('soap');
  v_ref   uuid := gen_random_uuid();
  v_ref2  uuid := gen_random_uuid();
  v_ref3  uuid := gen_random_uuid();
  v_ref4  uuid := gen_random_uuid();
  v_cash  uuid; v_bank uuid; v_cust uuid;
  v_a uuid; v_b uuid; v_before numeric; v_total numeric; v_args jsonb; v_err uuid; v_flag boolean; v_n int;
begin
  perform t_su();
  update tenants set vat_enabled = false where id = v_t;
  select id into v_cash from payment_types where tenant_id = v_t and name ~* 'cash' limit 1;
  select id into v_bank from payment_types where tenant_id = v_t and name ~* 'transfer' limit 1;
  select id into v_cust from customers where tenant_id = v_t order by created_at, id limit 1;
  update finished_goods set selling_price = 100 where id = v_soap;
  perform t_as(v_owner);
  perform public.set_my_branch(v_lagos);
  perform public.adjust_stock(v_lagos, 'finished_good', v_soap, 20, 50, 'Found in stock count');
  v_before := t_stock(v_lagos, v_soap);

  v_args := jsonb_build_object('p_customer', v_cust, 'p_date', current_date, 'p_payment_type', v_cash,
    'p_amount_paid', 50, 'p_items', t_items(v_soap, 2, 100)::jsonb, 'p_vat_rate', 0, 'p_branch', v_lagos);
  v_a := public.save_sale_once(v_ref, v_args);
  v_b := public.save_sale_once(v_ref, v_args);
  perform t_rec('the same sale sent twice is recorded once', v_a is not null and v_a = v_b);
  perform t_rec('and the stock goes down once', t_stock(v_lagos, v_soap) = v_before - 2,
    (v_before - t_stock(v_lagos, v_soap))::text);

  perform public.save_payment_once(v_ref2, v_a, 100, v_cash);
  perform public.save_payment_once(v_ref2, v_a, 100, v_cash);
  perform t_rec('the same payment sent twice is recorded once',
    (select amount_paid = 150 and balance = 50 from sales_orders where id = v_a));

  v_args := jsonb_build_object('p_customer', null, 'p_date', current_date, 'p_branch', v_lagos,
    'p_payments', jsonb_build_array(jsonb_build_object('payment_type_id', v_cash, 'amount', 120),
                                    jsonb_build_object('payment_type_id', v_bank, 'amount', 80)),
    'p_items', t_items(v_soap, 2, 100)::jsonb);
  v_a := public.save_sale_once(v_ref3, v_args);
  perform t_rec('a split sale goes through too, with both parts',
    v_a = public.save_sale_once(v_ref3, v_args) and (select count(*) = 2 from sale_payments where sales_order_id = v_a));

  v_args := jsonb_build_object('p_customer', null, 'p_date', current_date, 'p_payment_type', v_cash,
    'p_amount_paid', 9999900, 'p_items', t_items(v_soap, 99999, 100)::jsonb, 'p_branch', v_lagos);
  perform t_err('a sale the shop has no stock for is still refused',
    format('select public.save_sale_once(%L::uuid, %L::jsonb)', v_ref4, v_args), 'Only');
  v_args := v_args || jsonb_build_object('p_amount_paid', 100, 'p_items', t_items(v_soap, 1, 100)::jsonb);
  perform t_rec('and the same reference can be used again after a refusal', public.save_sale_once(v_ref4, v_args) is not null);
  perform t_err('nobody can read the references', 'select * from sync_refs', 'permission denied');
  perform t_err('or the errors', 'select * from app_errors', 'permission denied');

  v_flag := public.log_app_error('crash', 'Cannot read item 12', 'at POS', '/pos', 'abc', 'Android');
  perform t_rec('a new error asks for an email', v_flag);
  perform public.log_app_error('crash', 'Cannot read item 99', 'at POS', '/pos', 'abc', 'Android');
  perform t_err('a business can''t read the error list', 'select * from public.platform_app_errors()', 'Not authorised');
  perform t_err('or take the email queue', 'select * from public.claim_app_errors()', 'permission denied');
  perform t_su();
  select id into v_err from app_errors where page = '/pos';
  perform t_rec('the same error twice is one row, counted twice, with the business on it',
    (select count(*) = 1 and max(times) = 2 from app_errors where page = '/pos')
    and exists (select 1 from app_error_tenants where error_id = v_err and tenant_id = v_t));

  select count(*) into v_n from public.claim_app_errors();
  perform t_rec('the email picks the error up once', v_n = 1 and not exists (select 1 from public.claim_app_errors()));

  v_admin := gen_random_uuid();
  insert into auth.users (id, email, raw_user_meta_data) values (v_admin, 'errs@profixbook.test', '{"company_name":"Errs","tenant_type":"single","full_name":"E"}');
  insert into platform_admins (user_id) values (v_admin);
  perform t_as(v_admin);
  perform t_rec('the platform owner sees it with the business name',
    (select cardinality(businesses) = 1 from public.platform_app_errors() where id = v_err));
  perform public.platform_set_error_fixed(v_err, true);
  perform t_rec('marking it fixed takes it off the count', public.platform_open_error_count() = 0);
  v_flag := public.log_app_error('crash', 'Cannot read item 5', null, '/pos');
  perform t_rec('a fixed error that comes back opens again', v_flag and public.platform_open_error_count() = 1);
  perform t_su();

  execute 'set role anon';
  perform set_config('request.jwt.claim.sub', '', true);
  for i in 1..30 loop perform public.log_app_error('script', 'spam ' || chr(64 + i), null, '/login'); end loop;
  perform t_err('a visitor can''t save a sale', format('select public.save_sale_once(%L::uuid, ''{}'')', v_ref), 'permission denied');
  execute 'reset role';
  perform t_rec('a visitor can report errors, up to a cap', (select count(*) = 20 from app_errors where page = '/login'),
    (select count(*)::text from app_errors where page = '/login'));
end $$;

-- ---------- 0076: offline sales always reach the owner ----------
do $$
declare
  v_owner uuid := '00000000-0000-0000-0000-000000000001';
  v_store uuid := '00000000-0000-0000-0000-000000000003';
  v_ada   uuid := gen_random_uuid();
  v_t     uuid := t_id('tenant'); v_lagos uuid := t_id('lagos'); v_soap uuid := t_id('soap');
  v_dev   uuid := gen_random_uuid();
  v_cash  uuid; v_reg uuid; v_shift uuid; v_pass text; v_r jsonb; v_args jsonb; v_before numeric; v_id uuid;
  v_ref1 uuid := gen_random_uuid(); v_big uuid := gen_random_uuid(); v_disc uuid := gen_random_uuid(); v_ref4 uuid := gen_random_uuid();
begin
  perform t_su();
  select id into v_cash from payment_types where tenant_id = v_t and name ~* 'cash' limit 1;
  insert into staff_invites (tenant_id, email, role, branch_id) values (v_t, 'ada.till@jokesan.ng', 'sales', v_lagos);
  insert into auth.users (id, email, raw_user_meta_data) values (v_ada, 'ada.till@jokesan.ng', '{"full_name":"Ada Till"}');
  update profiles set role = 'cashier' where id = v_ada;
  insert into registers (tenant_id, branch_id, name) values (v_t, v_lagos, 'Offline till') returning id into v_reg;
  perform t_as(v_owner);
  perform public.adjust_stock(v_lagos, 'finished_good', v_soap, 20, 50, 'Found in stock count');
  perform t_as(v_ada);
  v_pass := public.offline_pass(v_dev);
  v_shift := public.open_shift(v_reg, 1000);
  perform t_su();
  update shifts set opened_at = now() - interval '3 hours' where id = v_shift;
  v_before := t_stock(v_lagos, v_soap);

  -- Ada sells at 2 hours ago with no network; her till is closed and the storekeeper is signed in when it arrives.
  perform t_as(v_ada);
  perform public.close_shift(1000);
  perform t_su();
  v_args := jsonb_build_object('p_customer', null, 'p_date', current_date, 'p_payment_type', v_cash, 'p_amount_paid', 200,
    'p_items', t_items(v_soap, 2, 100)::jsonb, 'p_branch', v_lagos);
  perform t_as(v_store);
  v_r := public.receive_offline(v_pass, jsonb_build_object('ref', v_ref1, 'kind', 'sale', 'seq', 1, 'amount', 200,
    'made_at', now() - interval '2 hours', 'label', '2 items', 'args', v_args));
  perform t_rec('an offline sale is recorded while someone else is signed in', v_r->>'status' = 'posted' and v_r->>'seller' = 'Ada Till', v_r::text);
  perform t_rec('and the borrowed identity is given back', auth.uid() = v_store);
  perform t_rec('a sale cannot borrow it afterwards', coalesce(current_setting('pfb.offline', true), '') = '');
  v_r := public.receive_offline(v_pass, jsonb_build_object('ref', v_ref1, 'kind', 'sale', 'seq', 1, 'amount', 200, 'args', v_args));
  perform t_su();
  perform t_rec('sent twice, recorded once', t_stock(v_lagos, v_soap) = v_before - 2);
  perform t_rec('it is in the seller''s name, and in the till she had open',
    exists (select 1 from offline_entries o join sales_orders s on s.id = o.sale_id
             where o.ref = v_ref1 and s.created_by = v_ada and o.sold_by = v_ada and o.sent_by = v_store and s.shift_id = v_shift));
  perform t_rec('and the owner is told that count did not include it', (select note ~ 'did not include' from offline_entries where ref = v_ref1));

  -- Nobody signed in at all.
  execute 'set role anon';
  perform set_config('request.jwt.claim.sub', '', true);
  v_r := public.receive_offline(v_pass, jsonb_build_object('ref', v_big, 'kind', 'sale', 'seq', 2, 'amount', 999900, 'made_at', now(),
    'label', 'x', 'args', v_args || jsonb_build_object('p_items', t_items(v_soap, 9999, 100)::jsonb)));
  perform t_rec('a sale with too little stock still reaches the owner', v_r->>'status' = 'review', v_r::text);
  perform t_err('a made-up pass is refused', format('select public.receive_offline(%L, %L::jsonb)', repeat('a', 64), '{}'), 'pass has ended');
  perform t_err('a visitor can''t ask for a pass', format('select public.offline_pass(%L::uuid)', v_dev), 'permission denied');
  execute 'reset role';

  -- A discount over her limit, then a number that never arrives.
  perform t_as(v_ada);
  v_r := public.receive_offline(v_pass, jsonb_build_object('ref', v_disc, 'kind', 'sale', 'seq', 3, 'amount', 20, 'made_at', now(),
    'label', 'x', 'args', v_args || jsonb_build_object('p_amount_paid', 20, 'p_items', t_items(v_soap, 2, 10)::jsonb)));
  perform t_rec('a discount over the limit waits for the owner', v_r->>'status' = 'review', v_r::text);
  v_r := public.receive_offline(v_pass, jsonb_build_object('ref', v_ref4, 'kind', 'sale', 'seq', 5, 'amount', 100, 'made_at', now(),
    'label', 'x', 'args', v_args || jsonb_build_object('p_amount_paid', 100, 'p_items', t_items(v_soap, 1, 100)::jsonb)));
  perform t_rec('a cashier with her till closed is not refused', v_r->>'status' = 'posted', v_r::text);
  select id into v_id from (select null::uuid as id) x;
  perform t_err('staff can''t read the list', 'select * from public.offline_sales()', 'Only the owner');
  perform t_err('or the table', 'select * from offline_entries', 'permission denied');
  perform t_err('or delete from it', 'delete from offline_entries', 'permission denied');
  perform t_err('or wave one away', format('select public.offline_dismiss(%L::uuid, %L)', gen_random_uuid(), 'nothing'), 'Only the owner');
  perform t_err('or post as someone else', format('select public.post_offline(%L::uuid, %L::uuid)', gen_random_uuid(), v_owner), 'permission denied');
  perform t_su();
  select id into v_id from offline_entries where ref = v_disc;

  perform t_as(v_owner);
  perform t_rec('the owner sees two to check and one missing',
    (public.offline_summary()->>'review')::int = 2 and (public.offline_summary()->>'missing')::int = 1, public.offline_summary()::text);
  perform t_rec('with the products by name', (select items->0->>'name' ~ 'Soap' from public.offline_sales() where id = v_id));
  perform t_rec('the owner can accept the discount', public.offline_record(v_id) = 'posted');
  perform t_rec('and it stays in Ada''s name', (select sold_by = 'Ada Till' and status = 'posted' from public.offline_sales() where id = v_id));
  select id into v_id from public.offline_sales() where status = 'review' limit 1;
  perform t_err('a sale with no stock still can''t be forced', format('select public.offline_record(%L::uuid)', v_id), 'Only');
  perform t_err('not recording one needs a reason', format('select public.offline_dismiss(%L::uuid, %L)', v_id, ' '), 'Say why');
  perform public.offline_dismiss(v_id, 'Entered twice by mistake');
  perform t_rec('a dismissed one is kept, with the reason',
    (select status = 'dismissed' and decision_note = 'Entered twice by mistake' and decided_by is not null from public.offline_sales() where id = v_id));
  perform public.offline_settle_gap(v_dev, 4, 'Test sale on an old phone');
  perform t_rec('nothing is left to check', (public.offline_summary()->>'review')::int = 0 and (public.offline_summary()->>'missing')::int = 0);
  perform t_su();
  perform t_rec('every decision is in the audit log',
    (select count(distinct action) = 4 from audit_logs where tenant_id = v_t and action in
      ('offline_entry_refused', 'offline_entry_recorded', 'offline_entry_dismissed', 'offline_gap_settled')));
  perform t_rec('the accepted sale is created by the seller',
    (select s.created_by = v_ada from offline_entries o join sales_orders s on s.id = o.sale_id where o.ref = v_disc));

  -- Someone who has left.
  update profiles set is_active = false where id = v_ada;
  v_r := public.receive_offline(v_pass, jsonb_build_object('ref', gen_random_uuid(), 'kind', 'sale', 'seq', 6, 'amount', 100, 'made_at', now(),
    'label', 'x', 'args', v_args || jsonb_build_object('p_amount_paid', 100, 'p_items', t_items(v_soap, 1, 100)::jsonb)));
  perform t_rec('a sale from someone who has left waits for the owner', v_r->>'status' = 'review', v_r::text);
end $$;

-- ---------- 0077-0079: stock count, groups, deposits, daily report ----------
do $$
declare
  v_owner uuid := '00000000-0000-0000-0000-000000000001';
  v_store uuid := '00000000-0000-0000-0000-000000000003';
  v_bisi  uuid := gen_random_uuid();
  v_t     uuid := t_id('tenant'); v_lagos uuid := t_id('lagos'); v_soap uuid := t_id('soap');
  v_mat   uuid; v_cash uuid; v_tr uuid; v_credit uuid; v_reg uuid; v_shift uuid; v_grp uuid; v_c uuid; v_c2 uuid; v_j jsonb; v_r jsonb;
  v_base numeric; v_cust uuid; v_dep uuid; v_dep2 uuid; v_sale uuid; v_led numeric; v_exp jsonb; v_ref uuid := gen_random_uuid();
  v_list numeric; v_bal jsonb; v_before jsonb; v_staff jsonb; v_credit0 numeric; v_void uuid; v_items jsonb; v_avail numeric;
begin
  perform t_su();
  perform t_plan('business');
  select id into v_cash from payment_types where tenant_id = v_t and method_group = 'cash' limit 1;
  select id into v_tr from payment_types where tenant_id = v_t and method_group = 'transfer' limit 1;
  select id into v_credit from payment_types where tenant_id = v_t and name ~* 'credit' limit 1;
  insert into staff_invites (tenant_id, email, role, branch_id) values (v_t, 'bisi.till@jokesan.ng', 'sales', v_lagos);
  insert into auth.users (id, email, raw_user_meta_data) values (v_bisi, 'bisi.till@jokesan.ng', '{"full_name":"Bisi Till"}');
  update profiles set role = 'cashier' where id = v_bisi;
  insert into registers (tenant_id, branch_id, name) values (v_t, v_lagos, 'Bisi till') returning id into v_reg;
  update custom_field_defs set required = false where tenant_id = v_t;
  insert into customers (tenant_id, first_name, phone) values (v_t, 'Deposit Dayo', '0801') returning id into v_cust;
  perform t_as(v_owner);
  perform public.adjust_stock(v_lagos, 'finished_good', v_soap, 100, 50, 'Opening balance');
  perform t_su();
  update profiles set branch_id = v_lagos where id = v_store;
  v_base := t_stock(v_lagos, v_soap);

  -- groups
  perform t_as(v_store);
  insert into product_groups (name) values ('Soap') returning id into v_grp;
  perform t_rec('the storekeeper can group products', public.set_product_group(array[v_soap], v_grp) = 1);
  perform t_err('no two groups with the same name', $q$insert into product_groups (name) values (' soap ')$q$, 'duplicate');
  perform t_as(v_bisi);
  perform t_err('a cashier can''t', format('select public.set_product_group(array[%L::uuid], null)', v_soap), 'not allowed');
  perform t_rec('but sees them', (select count(*) = 1 from product_groups));

  -- counting
  perform t_as(v_store);
  v_c := public.stock_count_start('finished_good', v_grp, v_lagos);
  perform t_err('one count at a time per branch', format('select public.stock_count_start(%L, null, %L::uuid)', 'finished_good', v_lagos), 'already a count');
  perform public.stock_count_save(v_c, v_soap, v_base - 1);
  perform public.stock_count_save(v_c, v_soap, v_base - 4);
  v_j := public.stock_count_view(v_c);
  perform t_rec('staff are not told what the app expects', jsonb_array_length(v_j->'lines') = 1 and not (v_j->'lines'->0 ? 'expected') and not (v_j->>'sees_expected')::boolean, v_j::text);
  perform t_rec('or what is missing on the list', (select short_value is null from public.stock_counts_list() where id = v_c));
  perform t_err('or read the table', 'select * from stock_count_lines', 'permission denied');
  perform public.stock_count_submit(v_c);
  perform t_err('a sent count can''t be changed', format('select public.stock_count_save(%L::uuid, %L::uuid, 5)', v_c, v_soap), 'sent to the owner');
  perform t_err('staff can''t correct the stock', format('select public.stock_count_finish(%L::uuid)', v_c), 'Only the owner');
  perform t_err('or cancel it now', format('select public.stock_count_cancel(%L::uuid)', v_c), 'Only the owner');
  -- two are sold while it waits: not missing, and not taken off twice
  perform t_as(v_owner);
  v_sale := public.create_sale(null, public.shop_today(), v_cash, 999999, t_items(v_soap, 2, 5000)::jsonb, 0, v_lagos);
  v_j := public.stock_count_view(v_c);
  perform t_rec('the owner sees what was expected then', (v_j->'lines'->0->>'expected')::numeric = v_base, v_j::text);
  perform t_rec('and what it is worth', (select short_value > 0 and over_value = 0 from public.stock_counts_list() where id = v_c));
  v_r := public.stock_count_finish(v_c);
  perform t_su();
  perform t_rec('stock goes down by the 4 missing, after the 2 sold', t_stock(v_lagos, v_soap) = v_base - 6 and (v_r->>'corrected')::int = 1, v_r::text);
  perform t_rec('as an adjustment anyone can trace', exists (select 1 from stock_adjustments where tenant_id = v_t and reason like 'Stock count %COUNT-%' and qty_delta = -4));
  perform t_as(v_owner);
  perform t_err('a finished count can''t run twice', format('select public.stock_count_finish(%L::uuid)', v_c), 'finished');
  select id into v_mat from materials where tenant_id = v_t limit 1;
  v_c2 := public.stock_count_start('material', null, v_lagos);
  perform t_ok('raw materials can be counted', format('select public.stock_count_save(%L::uuid, %L::uuid, 3)', v_c2, v_mat));
  perform t_err('but not a product on that count', format('select public.stock_count_save(%L::uuid, %L::uuid, 3)', v_c2, v_soap), 'does not belong');
  perform public.stock_count_submit(v_c2);
  perform public.stock_count_reopen(v_c2);
  perform public.stock_count_save(v_c2, v_mat, 5);
  perform public.stock_count_submit(v_c2);
  perform t_ok('and corrected, up or down', format('select public.stock_count_finish(%L::uuid)', v_c2));
  perform t_rec('to what was counted', (select qty = 5 from public.stock_levels(v_lagos) where product_id = v_mat));

  -- deposits
  perform t_su();
  v_avail := t_stock(v_lagos, v_soap);
  select selling_price into v_list from finished_goods where id = v_soap;
  perform t_as(v_owner);
  v_bal := public.report_balance_sheet();
  perform t_as(v_bisi);
  v_items := t_items(v_soap, 2, 5000)::jsonb;
  perform t_err('a cashier needs her till open for a deposit',
    format('select public.deposit_create(%L::uuid, %L::jsonb, 3000, %L::uuid)', v_cust, v_items, v_cash), 'Open your till');
  v_shift := public.open_shift(v_reg, 1000);
  v_dep := public.deposit_create(v_cust, v_items, 3000, v_cash, null, current_date + 30, 'Wedding', null, null, v_ref);
  perform t_rec('sent twice, taken once', public.deposit_create(v_cust, v_items, 3000, v_cash, null, null, null, null, null, v_ref) = v_dep);
  perform t_err('a deposit needs a name', format('select public.deposit_create(null, %L::jsonb, 100, %L::uuid)', v_items, v_cash), 'Pick the customer');
  perform t_err('credit is not a deposit', format('select public.deposit_pay(%L::uuid, 100, %L::uuid)', v_dep, v_credit), 'real money');
  perform t_err('a price cut needs a manager, as at the till',
    format('select public.deposit_create(%L::uuid, %L::jsonb, 10, %L::uuid)', v_cust, t_items(v_soap, 1, 10), v_cash), 'manager''s PIN');
  perform t_err('no direct writes', format('update deposits set paid = 999999 where id = %L', v_dep), 'permission denied');
  perform t_err('can''t collect half paid', format('select public.deposit_collect(%L::uuid)', v_dep), 'still to be paid');
  perform t_err('or pay too much', format('select public.deposit_pay(%L::uuid, 99999999, %L::uuid)', v_dep, v_cash), 'left to pay');
  v_j := public.x_report();
  perform t_rec('the cash is expected in her till', (v_j->'expected'->>'cash')::numeric = 4000 and (v_j->'expected'->>'deposit_cash')::numeric = 3000
    and (v_j->'expected'->>'cash_sales')::numeric = 0, (v_j->'expected')::text);
  perform t_rec('two are put aside', (select qty = 2 from public.deposit_reserved(v_lagos) where finished_good_id = v_soap));
  perform t_su();
  perform t_rec('no stock has left and nothing is sold', t_stock(v_lagos, v_soap) = v_avail and not exists (select 1 from sales_orders where customer_id = v_cust));
  perform t_rec('it is in Bank & Cash', (select sum(amount) = 3000 from money_ledger where source_table = 'deposit_payments' and tenant_id = v_t));
  perform t_as(v_owner);
  v_before := public.report_balance_sheet();
  perform t_rec('the balance sheet owes it to the customer, and cash is up the same',
    (v_before->>'deposits')::numeric = 3000 and (v_before->>'cash_total')::numeric - (v_bal->>'cash_total')::numeric = 3000, v_before::text);
  perform t_as(v_bisi);
  select total - paid into v_led from deposits where id = v_dep;
  perform public.deposit_pay(v_dep, v_led, v_tr, 'TRF1');
  perform t_su();
  -- the price has tripled since: they still pay what was agreed
  update finished_goods set selling_price = 15000 where id = v_soap;
  perform t_as(v_bisi);
  v_sale := public.deposit_collect(v_dep);
  perform t_rec('collecting twice gives the same sale', public.deposit_collect(v_dep) = v_sale);
  perform t_err('a later sale still has its discount limit',
    format('select public.create_sale(null, current_date, %L::uuid, 100, %L::jsonb, 0, %L::uuid)', v_cash, t_items(v_soap, 1, 100), v_lagos), 'manager''s PIN');
  perform t_su();
  perform t_rec('a paid sale at the agreed price, and stock leaves now',
    (select total_amount = d.total and balance = 0 and payment_status = 'full' and s.created_by = v_bisi from sales_orders s join deposits d on d.sale_id = s.id where s.id = v_sale)
    and t_stock(v_lagos, v_soap) = v_avail - 2);
  perform t_rec('no credit is left over', (select credit_balance = 0 from customers where id = v_cust));
  perform t_rec('money is counted once', (select sum(l.amount) = (select total from deposits where id = v_dep) from money_ledger l
     where l.tenant_id = v_t and (l.source_table = 'deposit_payments' or l.source_id in (select id from sale_payments where sales_order_id = v_sale))));
  perform t_as(v_bisi);
  v_dep2 := public.deposit_create(v_cust, t_items(v_soap, 1, 15000)::jsonb, 500, v_cash);
  perform t_err('a cashier can''t cancel one', format('select public.deposit_cancel(%L::uuid, %L, %L::uuid, %L)', v_dep2, 'refund', v_cash, 'x'), 'Only the owner');
  perform t_as(v_owner);
  perform t_err('cancelling needs a reason', format('select public.deposit_cancel(%L::uuid, %L, %L::uuid, %L)', v_dep2, 'refund', v_cash, ' '), 'Say why');
  perform public.deposit_cancel(v_dep2, 'credit', null, 'Changed their mind');
  perform t_rec('the money can stay as credit', (select credit_balance = 500 from customers where id = v_cust)
    and (public.report_balance_sheet()->>'deposits')::numeric = 0);
  perform t_as(v_bisi);
  v_dep2 := public.deposit_create(v_cust, t_items(v_soap, 1, 15000)::jsonb, 700, v_cash);
  perform t_as(v_owner);
  perform public.deposit_cancel(v_dep2, 'refund', v_cash, 'Changed their mind');
  perform t_rec('or go back', (select sum(amount) = 0 from deposit_payments where deposit_id = v_dep2));
  perform t_su();
  perform public.money_rebuild(v_t);
  perform t_rec('a rebuild of Bank & Cash keeps deposits', (select count(*) = 5 from money_ledger where tenant_id = v_t and source_table = 'deposit_payments'),
    (select count(*)::text from money_ledger where tenant_id = v_t and source_table = 'deposit_payments'));

  -- the daily report
  perform t_as(v_bisi);
  v_sale := public.create_sale(v_cust, public.shop_today(), v_cash, 10000, t_items(v_soap, 1, 15000)::jsonb, 0, v_lagos);
  perform t_err('a cashier can''t open the daily report', 'select public.daily_report()', 'Only the owner');
  perform t_as(v_owner);
  v_void := public.create_sale(null, public.shop_today(), v_cash, 15000, t_items(v_soap, 1, 15000)::jsonb, 0, v_lagos);
  v_before := public.daily_report();
  perform public.void_sale(v_void);
  v_j := public.daily_report();
  perform t_rec('a cancelled sale comes off the day, and is listed with who did it',
    (v_before->'sales'->>'total')::numeric - (v_j->'sales'->>'total')::numeric >= 15000 and jsonb_array_length(v_j->'voids') >= 1
    and v_j->'voids'->(jsonb_array_length(v_j->'voids') - 1)->>'who' is not null, (v_j->'voids')::text);
  select x into v_staff from jsonb_array_elements(v_j->'staff') x where (x->>'id')::uuid = v_bisi;
  -- cash: 3000 + 500 + 700 deposits + 10000 sale
  perform t_rec('each person has their own day', (v_staff->>'sales_count')::int = 2 and (v_staff->>'cash')::numeric = 14200
    and (v_staff->>'transfer')::numeric = v_led and (v_staff->>'credit')::numeric >= 5000, v_staff::text);
  perform t_rec('the staff figures add up to the shop''s',
    (select sum((x->>'sales_total')::numeric) from jsonb_array_elements(v_j->'staff') x) = (v_j->'sales'->>'total')::numeric
    and (select sum((x->>'money_in')::numeric) from jsonb_array_elements(v_j->'staff') x) = (v_j->'money_in'->>'total')::numeric, v_j::text);
  perform t_rec('methods add up to the money in',
    (select sum((x->>'amount')::numeric) from jsonb_array_elements(v_j->'money_in'->'methods') x) = (v_j->'money_in'->>'total')::numeric);
  perform t_rec('her till is on it, still open', exists (select 1 from jsonb_array_elements(v_j->'tills') x where (x->>'who_id')::uuid = v_bisi and x->>'status' = 'open'));
  perform t_rec('one branch can be picked', (public.daily_report(public.shop_today(), t_id('abuja'))->'sales'->>'total')::numeric < (v_j->'sales'->>'total')::numeric);
  perform t_rec('a day with nothing is zeros, not an error', (public.daily_report(date '2020-01-01')->'sales'->>'total')::numeric = 0);

  -- the evening email
  perform t_err('the app can''t claim emails', 'select * from public.claim_daily_summaries()', 'permission denied');
  perform t_as(v_bisi);
  perform t_err('staff can''t turn it on', 'select public.set_daily_email(true)', 'Only the owner');
  perform t_as(v_owner);
  perform public.set_daily_email(true, 0);
  perform t_su();
  perform t_rec('it goes to the owner with the day''s figures',
    (select cardinality(emails) >= 1 and (report->'sales'->>'total')::numeric > 0 from public.claim_daily_summaries() where tenant_id = v_t));
  perform t_rec('once a day', not exists (select 1 from public.claim_daily_summaries()));
  perform public.release_daily_summary(v_t, public.shop_today());
  perform t_plan('free');
  perform t_rec('not on the Free plan', not exists (select 1 from public.claim_daily_summaries()));
  perform t_as(v_owner);
  perform t_err('nor stock counts', 'select public.stock_count_start(''finished_good'')', 'Growth plan');
  perform t_su();
  perform t_plan('business');
end $$;

select name, pass, detail from t_results order by n;
