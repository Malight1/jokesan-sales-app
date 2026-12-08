-- 0068: the alerts bell, days of stock left, and reorder that counts orders
--
-- 1. alerts_summary(): one call feeds the top-bar bell. Each section is
--    only filled for the roles that can act on it:
--      overdue customer debts  admin, accounts, sales
--      supplier bills due      admin, accounts, inventory
--      batches near expiry     admin, inventory, sales, accounts
--      bank lines to check     admin, accounts (needs the accounting plan)
--    Low stock and support replies are still worked out in the browser.
-- 2. product_sales_rate(): how many of each product sell a day (last 28
--    days), so the Products list can show "days of stock left".
-- 3. reorder_suggestions(): a shop's products now count what is already
--    on an open purchase order (0067 lets an order carry products).

-- ---------------------------------------------------------------- 1
create or replace function public.alerts_summary()
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_tenant uuid := public.current_tenant_id();
  v_out    jsonb := '{}'::jsonb;
  v_warn   int;
begin
  if v_tenant is null then raise exception 'No tenant context'; end if;

  if public.has_role('admin', 'accounts', 'sales') then
    v_out := v_out || jsonb_build_object('debts', (
      select jsonb_build_object(
        'count', count(*),
        'total', coalesce(sum(d.balance), 0),
        'top', coalesce((
          select jsonb_agg(t order by t.days desc, t.amount desc) from (
            select s.id, s.doc_no,
                   coalesce(nullif(trim(c.company_store), ''),
                            nullif(trim(coalesce(c.first_name, '') || ' ' || coalesce(c.last_name, '')), ''),
                            'Walk-in customer') as name,
                   s.balance as amount,
                   (current_date - s.due_date) as days
              from sales_orders s
              left join customers c on c.id = s.customer_id
             where s.tenant_id = v_tenant and not s.voided and s.balance > 0
               and s.due_date is not null and s.due_date < current_date
             order by (current_date - s.due_date) desc, s.balance desc
             limit 5) t), '[]'::jsonb))
        from sales_orders d
       where d.tenant_id = v_tenant and not d.voided and d.balance > 0
         and d.due_date is not null and d.due_date < current_date));
  end if;

  if public.has_role('admin', 'accounts', 'inventory') then
    v_out := v_out || jsonb_build_object('bills', (
      select jsonb_build_object(
        'count', count(*),
        'total', coalesce(sum(p.balance), 0),
        'top', coalesce((
          select jsonb_agg(t order by t.due) from (
            select po.id,
                   coalesce(nullif(trim(su.company_store), ''),
                            nullif(trim(coalesce(su.first_name, '') || ' ' || coalesce(su.last_name, '')), ''),
                            'Supplier') as name,
                   po.balance as amount, po.due_date as due
              from purchase_orders po
              left join suppliers su on su.id = po.supplier_id
             where po.tenant_id = v_tenant and not po.voided and po.balance > 0
               and po.due_date is not null and po.due_date <= current_date + 3
             order by po.due_date
             limit 5) t), '[]'::jsonb))
        from purchase_orders p
       where p.tenant_id = v_tenant and not p.voided and p.balance > 0
         and p.due_date is not null and p.due_date <= current_date + 3));
  end if;

  if public.has_role('admin', 'accounts', 'inventory', 'sales') then
    v_warn := 14;
    v_out := v_out || jsonb_build_object('expiring', (
      with b as (
        select fb.id, g.name, fb.batch_no, fb.expiry_date, fb.qty_remaining as qty, 'product'::text as kind
          from fg_batches fb join finished_goods g on g.id = fb.finished_good_id
         where fb.tenant_id = v_tenant and fb.qty_remaining > 0 and fb.status = 'available'
           and fb.expiry_date is not null and fb.expiry_date <= current_date + v_warn
        union all
        select pi.id, m.name, pi.supplier_batch_no, pi.expiry_date, pi.qty_remaining, 'material'
          from purchase_items pi join materials m on m.id = pi.material_id
         where pi.tenant_id = v_tenant and pi.qty_remaining > 0 and pi.material_id is not null
           and pi.expiry_date is not null and pi.expiry_date <= current_date + v_warn
      )
      select jsonb_build_object(
        'count', count(*),
        'expired', count(*) filter (where expiry_date < current_date),
        'top', coalesce((select jsonb_agg(x order by x.expiry_date) from (
                  select * from b order by expiry_date limit 5) x), '[]'::jsonb))
        from b));
  end if;

  if public.has_role('admin', 'accounts') and public.tenant_has_feature('accounting') then
    v_out := v_out || jsonb_build_object('bank', (
      select jsonb_build_object('count', count(*), 'statements', count(distinct l.statement_id))
        from bank_statement_lines l
       where l.tenant_id = v_tenant and l.status = 'open'));
  end if;

  return v_out;
end $$;
grant execute on function public.alerts_summary() to authenticated;

-- ---------------------------------------------------------------- 2
-- Units sold a day over the last 28 days, per product, at one branch or
-- (p_branch null) the whole business. Returns are netted off. Quantities
-- only, no money, so every role that can see the Products list may ask.
create or replace function public.product_sales_rate(p_branch uuid default null)
returns table (finished_good_id uuid, daily_avg numeric, sold_28 numeric)
language sql stable security definer set search_path = public as $$
  select sm.product_id,
         round(greatest(0, -sum(sm.quantity)) / 28.0, 3),
         greatest(0, -sum(sm.quantity))
    from stock_movements sm
   where sm.tenant_id = public.current_tenant_id()
     and sm.product_kind = 'finished_good'
     and sm.movement_type in ('SALE', 'RETURN')
     and sm.created_at >= now() - interval '28 days'
     and (p_branch is null or sm.branch_id = p_branch)
   group by sm.product_id
  having -sum(sm.quantity) > 0
$$;
grant execute on function public.product_sales_rate(uuid) to authenticated;

-- ---------------------------------------------------------------- 3
create or replace function public.reorder_suggestions(p_branch uuid default null)
returns table (
  product_kind   text,
  product_id     uuid,
  name           text,
  unit           text,
  branch_id      uuid,
  daily_usage    numeric,
  daily_stddev   numeric,
  on_hand        numeric,
  on_order       numeric,
  lead_time_days numeric,
  supplier_id    uuid,
  supplier_name  text,
  safety_stock   numeric,
  reorder_point  numeric,
  cover_days     int,
  suggested_qty  numeric,
  reason         text
)
language plpgsql stable security definer set search_path = public as $$
declare
  v_tenant  uuid := public.current_tenant_id();
  v_branch  uuid;
  v_z       numeric;
  v_cover   int;
  v_default_lead numeric;
  v_retail  boolean;
begin
  if v_tenant is null then raise exception 'No tenant context'; end if;
  if not public.has_role('admin', 'inventory') then
    raise exception 'Your role is not allowed to view reorder suggestions.' using errcode = 'insufficient_privilege';
  end if;
  perform public.require_feature('smart_reorder', 'Smart reorder suggestions');
  v_branch := public.resolve_branch(p_branch);

  select t.reorder_z, t.reorder_cover_days, t.reorder_default_lead_days, t.business_type = 'retail'
    into v_z, v_cover, v_default_lead, v_retail
    from tenants t where t.id = v_tenant;

  -- Materials (unchanged from 0050, apart from skipping product lines).
  return query
  with days as (
    select gs::date as d from generate_series(current_date - 89, current_date, interval '1 day') gs
  ),
  mats as (
    select materials.id, materials.name, materials.unit from materials where materials.tenant_id = v_tenant
  ),
  daily_use as (
    select m.id as material_id, d.d,
           coalesce(-sum(sm.quantity), 0) as used
      from mats m
      cross join days d
      left join stock_movements sm
        on sm.tenant_id = v_tenant and sm.branch_id = v_branch
       and sm.product_kind = 'material' and sm.product_id = m.id
       and sm.movement_type = 'PRODUCTION' and sm.quantity < 0
       and sm.created_at::date = d.d
     group by m.id, d.d
  ),
  stats as (
    select material_id,
           avg(used) filter (where d >= current_date - 29) as avg30,
           avg(used) as avg90,
           stddev_pop(used) as sd
      from daily_use
     group by material_id
  ),
  on_hand_calc as (
    select purchase_items.material_id, sum(purchase_items.qty_remaining) as qty
      from purchase_items
     where purchase_items.tenant_id = v_tenant and purchase_items.branch_id = v_branch
       and purchase_items.material_id is not null
     group by purchase_items.material_id
  ),
  on_order_calc as (
    select pol.material_id, sum(pol.qty_ordered - pol.qty_received) as qty
      from purchase_order_lines pol
      join purchase_orders po on po.id = pol.purchase_order_id
     where po.tenant_id = v_tenant and po.branch_id = v_branch and po.status in ('ordered', 'partial')
       and pol.material_id is not null
     group by pol.material_id
  ),
  last_supplier as (
    select distinct on (pi.material_id)
           pi.material_id, po.supplier_id, pi.cost_price
      from purchase_items pi
      join purchase_orders po on po.id = pi.purchase_order_id
     where pi.tenant_id = v_tenant and pi.material_id is not null
     order by pi.material_id, pi.created_at desc
  )
  select
    'material'::text, m.id, m.name, m.unit, v_branch,
    round(coalesce(0.6 * st.avg30 + 0.4 * st.avg90, 0), 3),
    round(coalesce(st.sd, 0), 3),
    coalesce(oh.qty, 0),
    coalesce(oo.qty, 0),
    coalesce(sup.lead_time_days, v_default_lead),
    ls.supplier_id,
    coalesce(nullif(trim(sup.company_store), ''), nullif(trim(coalesce(sup.first_name, '') || ' ' || coalesce(sup.last_name, '')), '')),
    round(v_z * coalesce(st.sd, 0) * sqrt(coalesce(sup.lead_time_days, v_default_lead)::float)::numeric, 2),
    round(coalesce(0.6 * st.avg30 + 0.4 * st.avg90, 0) * coalesce(sup.lead_time_days, v_default_lead)
          + v_z * coalesce(st.sd, 0) * sqrt(coalesce(sup.lead_time_days, v_default_lead)::float)::numeric, 2),
    v_cover,
    greatest(0, ceil(
      coalesce(0.6 * st.avg30 + 0.4 * st.avg90, 0) * (coalesce(sup.lead_time_days, v_default_lead) + v_cover)
      + v_z * coalesce(st.sd, 0) * sqrt(coalesce(sup.lead_time_days, v_default_lead)::float)::numeric
      - coalesce(oh.qty, 0) - coalesce(oo.qty, 0)
    )),
    case
      when coalesce(0.6 * st.avg30 + 0.4 * st.avg90, 0) <= 0 then 'No recent usage recorded, nothing suggested.'
      else format(
        'You use about %s %s a day. %s %s left, about %s days.%s %s takes %s days. Order %s %s to cover %s days.',
        round(coalesce(0.6 * st.avg30 + 0.4 * st.avg90, 0), 1), coalesce(m.unit, 'units'),
        coalesce(oh.qty, 0), coalesce(m.unit, 'units'),
        round(coalesce(oh.qty, 0) / nullif(0.6 * st.avg30 + 0.4 * st.avg90, 0), 1),
        case when coalesce(oo.qty, 0) > 0 then format(' %s already on order.', oo.qty) else '' end,
        coalesce(nullif(trim(sup.company_store), ''), nullif(trim(coalesce(sup.first_name, '') || ' ' || coalesce(sup.last_name, '')), ''), 'your supplier'),
        coalesce(sup.lead_time_days, v_default_lead),
        greatest(0, ceil(
          coalesce(0.6 * st.avg30 + 0.4 * st.avg90, 0) * (coalesce(sup.lead_time_days, v_default_lead) + v_cover)
          + v_z * coalesce(st.sd, 0) * sqrt(coalesce(sup.lead_time_days, v_default_lead)::float)::numeric
          - coalesce(oh.qty, 0) - coalesce(oo.qty, 0)
        )), coalesce(m.unit, 'units'), v_cover
      )
    end
    from mats m
    left join stats st on st.material_id = m.id
    left join on_hand_calc oh on oh.material_id = m.id
    left join on_order_calc oo on oo.material_id = m.id
    left join last_supplier ls on ls.material_id = m.id
    left join suppliers sup on sup.id = ls.supplier_id
   order by m.name;

  if not coalesce(v_retail, false) then return; end if;

  -- A shop's products: same formula, driven by sales, minus open orders.
  return query
  with days as (
    select gs::date as d from generate_series(current_date - 89, current_date, interval '1 day') gs
  ),
  goods as (
    select finished_goods.id, finished_goods.name, finished_goods.unit
      from finished_goods where finished_goods.tenant_id = v_tenant
  ),
  daily_sold as (
    select g.id as good_id, d.d,
           coalesce(-sum(sm.quantity), 0) as sold
      from goods g
      cross join days d
      left join stock_movements sm
        on sm.tenant_id = v_tenant and sm.branch_id = v_branch
       and sm.product_kind = 'finished_good' and sm.product_id = g.id
       and sm.movement_type = 'SALE' and sm.quantity < 0
       and sm.created_at::date = d.d
     group by g.id, d.d
  ),
  stats as (
    select good_id,
           avg(sold) filter (where d >= current_date - 29) as avg30,
           avg(sold) as avg90,
           stddev_pop(sold) as sd
      from daily_sold
     group by good_id
  ),
  on_hand_calc as (
    select fg_batches.finished_good_id as good_id, sum(fg_batches.qty_remaining) as qty
      from fg_batches
     where fg_batches.tenant_id = v_tenant and fg_batches.branch_id = v_branch
     group by fg_batches.finished_good_id
  ),
  on_order_calc as (
    select pol.finished_good_id as good_id, sum(pol.qty_ordered - pol.qty_received) as qty
      from purchase_order_lines pol
      join purchase_orders po on po.id = pol.purchase_order_id
     where po.tenant_id = v_tenant and po.branch_id = v_branch and po.status in ('ordered', 'partial')
       and pol.finished_good_id is not null
     group by pol.finished_good_id
  ),
  last_supplier as (
    select distinct on (pi.finished_good_id)
           pi.finished_good_id as good_id, po.supplier_id
      from purchase_items pi
      join purchase_orders po on po.id = pi.purchase_order_id
     where pi.tenant_id = v_tenant and pi.finished_good_id is not null and not po.voided
     order by pi.finished_good_id, pi.created_at desc
  )
  select
    'finished_good'::text, g.id, g.name, g.unit, v_branch,
    round(coalesce(0.6 * st.avg30 + 0.4 * st.avg90, 0), 3),
    round(coalesce(st.sd, 0), 3),
    coalesce(oh.qty, 0),
    coalesce(oo.qty, 0),
    coalesce(sup.lead_time_days, v_default_lead),
    ls.supplier_id,
    coalesce(nullif(trim(sup.company_store), ''), nullif(trim(coalesce(sup.first_name, '') || ' ' || coalesce(sup.last_name, '')), '')),
    round(v_z * coalesce(st.sd, 0) * sqrt(coalesce(sup.lead_time_days, v_default_lead)::float)::numeric, 2),
    round(coalesce(0.6 * st.avg30 + 0.4 * st.avg90, 0) * coalesce(sup.lead_time_days, v_default_lead)
          + v_z * coalesce(st.sd, 0) * sqrt(coalesce(sup.lead_time_days, v_default_lead)::float)::numeric, 2),
    v_cover,
    greatest(0, ceil(
      coalesce(0.6 * st.avg30 + 0.4 * st.avg90, 0) * (coalesce(sup.lead_time_days, v_default_lead) + v_cover)
      + v_z * coalesce(st.sd, 0) * sqrt(coalesce(sup.lead_time_days, v_default_lead)::float)::numeric
      - coalesce(oh.qty, 0) - coalesce(oo.qty, 0)
    )),
    case
      when coalesce(0.6 * st.avg30 + 0.4 * st.avg90, 0) <= 0 then 'No sales recorded recently, nothing suggested.'
      else format(
        'You sell about %s %s a day. %s %s left, about %s days.%s %s takes %s days to deliver. Buy %s %s to cover %s days.',
        round(coalesce(0.6 * st.avg30 + 0.4 * st.avg90, 0), 1), coalesce(g.unit, 'units'),
        coalesce(oh.qty, 0), coalesce(g.unit, 'units'),
        round(coalesce(oh.qty, 0) / nullif(0.6 * st.avg30 + 0.4 * st.avg90, 0), 1),
        case when coalesce(oo.qty, 0) > 0 then format(' %s already on order.', oo.qty) else '' end,
        coalesce(nullif(trim(sup.company_store), ''), nullif(trim(coalesce(sup.first_name, '') || ' ' || coalesce(sup.last_name, '')), ''), 'Your supplier'),
        coalesce(sup.lead_time_days, v_default_lead),
        greatest(0, ceil(
          coalesce(0.6 * st.avg30 + 0.4 * st.avg90, 0) * (coalesce(sup.lead_time_days, v_default_lead) + v_cover)
          + v_z * coalesce(st.sd, 0) * sqrt(coalesce(sup.lead_time_days, v_default_lead)::float)::numeric
          - coalesce(oh.qty, 0) - coalesce(oo.qty, 0)
        )), coalesce(g.unit, 'units'), v_cover
      )
    end
    from goods g
    left join stats st on st.good_id = g.id
    left join on_hand_calc oh on oh.good_id = g.id
    left join on_order_calc oo on oo.good_id = g.id
    left join last_supplier ls on ls.good_id = g.id
    left join suppliers sup on sup.id = ls.supplier_id
   order by g.name;
end $$;
