-- ============================================================
-- 0077: full stock count, product groups and till buttons
--
-- Stock count: staff walk the shelf and record what is really there. The
-- app remembers what it expected at the moment each item was counted, so
-- sales made during the count don't show as missing. Staff are never told
-- the expected figure; only the owner and accounts see the differences,
-- and only the owner can correct the stock from them (through
-- adjust_stock(), so cost, batches and the audit trail work as usual).
-- Works for finished products and for a maker's raw materials.
--
-- Product groups: Drinks, Soap, Noodles. till_button puts a product with no
-- barcode (bread, sachet water) on a button at the till.
--
-- Run AFTER 0001-0076. Safe to run more than once.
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
    when 'days_left'       then 2
    when 'weekly_brief'    then 2
    when 'stock_count'     then 2   -- 0077
    when 'deposits'        then 2   -- 0078
    when 'daily_email'     then 2   -- 0079
    when 'auto_payments'   then 3
    when 'einvoicing'      then 3
    when 'custom_fields'   then 3
    when 'accounting'      then 3
    when 'cash_forecast'   then 3
    when 'bank_check'      then 3
    when 'passport'        then 3
    else 1 end
$$;

-- ---------- product groups ----------
create table if not exists product_groups (
  id         uuid primary key default gen_random_uuid(),
  tenant_id  uuid not null default public.current_tenant_id() references tenants(id) on delete cascade,
  name       text not null check (length(trim(name)) between 1 and 40),
  created_at timestamptz not null default now()
);
create unique index if not exists uq_product_groups_name on product_groups (tenant_id, lower(trim(name)));
alter table product_groups enable row level security;
drop policy if exists product_groups_read on product_groups;
create policy product_groups_read on product_groups for select using (tenant_id = public.current_tenant_id());
drop policy if exists product_groups_write on product_groups;
create policy product_groups_write on product_groups for all
  using (tenant_id = public.current_tenant_id() and public.has_role('inventory') and public.tenant_is_live())
  with check (tenant_id = public.current_tenant_id() and public.has_role('inventory') and public.tenant_is_live());
grant select, insert, update, delete on product_groups to authenticated;

alter table finished_goods add column if not exists group_id uuid references product_groups(id) on delete set null;
alter table finished_goods add column if not exists till_button boolean not null default false;
create index if not exists idx_finished_goods_group on finished_goods (tenant_id, group_id);

create or replace function public.guard_product_group()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if NEW.group_id is not null and not exists (
       select 1 from product_groups where id = NEW.group_id and tenant_id = NEW.tenant_id) then
    raise exception 'That group does not belong to this business.';
  end if;
  return NEW;
end $$;
drop trigger if exists trg_guard_product_group on finished_goods;
create trigger trg_guard_product_group before insert or update of group_id on finished_goods
  for each row execute function public.guard_product_group();

-- Move many products at once. A null group takes them out of their group.
create or replace function public.set_product_group(p_products uuid[], p_group uuid)
returns int language plpgsql security definer set search_path = public as $$
declare v_tenant uuid := public.current_tenant_id(); v_n int;
begin
  if v_tenant is null then raise exception 'No tenant context'; end if;
  if not public.has_role('inventory') or not public.tenant_is_live() then
    raise exception 'Your role is not allowed to change products.' using errcode = 'insufficient_privilege';
  end if;
  update finished_goods set group_id = p_group where tenant_id = v_tenant and id = any(p_products);
  get diagnostics v_n = row_count;
  return v_n;
end $$;
revoke execute on function public.set_product_group(uuid[], uuid) from public, anon;
grant execute on function public.set_product_group(uuid[], uuid) to authenticated;

-- ---------- stock count ----------
create table if not exists stock_counts (
  id           uuid primary key default gen_random_uuid(),
  tenant_id    uuid not null references tenants(id) on delete cascade,
  branch_id    uuid not null references branches(id) on delete restrict,
  doc_no       text,
  product_kind text not null check (product_kind in ('finished_good', 'material')),
  group_id     uuid references product_groups(id) on delete set null,
  group_name   text,
  status       text not null default 'open' check (status in ('open', 'review', 'done', 'cancelled')),
  started_by   uuid references auth.users(id),
  started_at   timestamptz not null default now(),
  submitted_by uuid references auth.users(id),
  submitted_at timestamptz,
  closed_by    uuid references auth.users(id),
  closed_at    timestamptz
);
create index if not exists idx_stock_counts_tenant on stock_counts (tenant_id, started_at desc);
-- One count at a time per branch, or two people would correct the same shelf twice.
create unique index if not exists uq_stock_counts_live on stock_counts (branch_id, product_kind) where status in ('open', 'review');

create table if not exists stock_count_lines (
  count_id   uuid not null references stock_counts(id) on delete cascade,
  product_id uuid not null,
  tenant_id  uuid not null references tenants(id) on delete cascade,
  counted    numeric(14,3) not null check (counted >= 0),
  expected   numeric(14,3) not null,          -- what the app had at that moment
  unit_cost  numeric(14,2) not null default 0,
  counted_by uuid references auth.users(id),
  counted_at timestamptz not null default now(),
  applied    numeric(14,3),                   -- what was added or removed at the end
  primary key (count_id, product_id)
);
alter table stock_counts      enable row level security;  -- no policies: functions only
alter table stock_count_lines enable row level security;
revoke all on stock_counts, stock_count_lines from public, anon, authenticated;

create or replace function public.stock_count_access(p_count uuid, p_statuses text[])
returns stock_counts language plpgsql security definer set search_path = public as $$
declare c stock_counts;
begin
  if public.current_tenant_id() is null then raise exception 'No tenant context'; end if;
  if not public.has_role('inventory', 'sales') then
    raise exception 'Your role is not allowed to count stock.' using errcode = 'insufficient_privilege';
  end if;
  if not public.tenant_is_live() then raise exception 'This account is read-only right now.'; end if;
  perform public.require_feature('stock_count', 'Stock count');
  select * into c from stock_counts where id = p_count and tenant_id = public.current_tenant_id() for update;
  if c.id is null or not public.can_see_branch(c.branch_id) then raise exception 'Stock count not found.'; end if;
  if not c.status = any(p_statuses) then
    raise exception '%', case c.status when 'review' then 'This count has been sent to the owner, so it can''t be changed.'
      when 'open' then 'This count is still going on.' else 'This count is finished.' end;
  end if;
  return c;
end $$;
revoke execute on function public.stock_count_access(uuid, text[]) from public, anon, authenticated;

create or replace function public.stock_count_start(p_kind text, p_group uuid default null, p_branch uuid default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_tenant uuid := public.current_tenant_id(); v_branch uuid; v_id uuid; v_group text;
begin
  if v_tenant is null then raise exception 'No tenant context'; end if;
  if not public.has_role('inventory', 'sales') then
    raise exception 'Your role is not allowed to count stock.' using errcode = 'insufficient_privilege';
  end if;
  if not public.tenant_is_live() then raise exception 'This account is read-only right now.'; end if;
  perform public.require_feature('stock_count', 'Stock count');
  if p_kind not in ('finished_good', 'material') then raise exception 'Unknown stock type.'; end if;
  v_branch := public.resolve_branch(p_branch);
  if p_group is not null then
    select name into v_group from product_groups where id = p_group and tenant_id = v_tenant;
    if v_group is null then raise exception 'That group does not belong to this business.'; end if;
  end if;
  if exists (select 1 from stock_counts where branch_id = v_branch and product_kind = p_kind and status in ('open', 'review')) then
    raise exception 'There is already a count to finish at %. Finish or cancel it first.', public.branch_name(v_branch);
  end if;
  insert into stock_counts (tenant_id, branch_id, doc_no, product_kind, group_id, group_name, started_by)
  values (v_tenant, v_branch, public.next_doc_no(v_tenant, 'COUNT'), p_kind, p_group, v_group, auth.uid())
  returning id into v_id;
  perform public.log_audit('stock_count_started', 'stock_counts', v_id::text, jsonb_build_object('group', v_group));
  return v_id;
end $$;

-- One item. Counting it again replaces the figure; null takes it off the count.
create or replace function public.stock_count_save(p_count uuid, p_product uuid, p_counted numeric)
returns void language plpgsql security definer set search_path = public as $$
declare c stock_counts; v_expected numeric; v_cost numeric;
begin
  c := public.stock_count_access(p_count, array['open']);
  if p_counted is null then
    delete from stock_count_lines where count_id = p_count and product_id = p_product;
    return;
  end if;
  if p_counted < 0 then raise exception 'A count can''t be below zero.'; end if;

  if c.product_kind = 'finished_good' then
    if not exists (select 1 from finished_goods where id = p_product and tenant_id = c.tenant_id) then
      raise exception 'That product does not belong to this business.';
    end if;
    select coalesce(sum(qty_remaining), 0), sum(qty_remaining * unit_cost) / nullif(sum(qty_remaining), 0)
      into v_expected, v_cost from fg_batches
     where tenant_id = c.tenant_id and branch_id = c.branch_id and finished_good_id = p_product and qty_remaining > 0;
    v_cost := coalesce(v_cost, (select unit_cost from fg_batches where finished_good_id = p_product and tenant_id = c.tenant_id
                                 order by produced_at desc limit 1), 0);
  else
    if not exists (select 1 from materials where id = p_product and tenant_id = c.tenant_id) then
      raise exception 'That material does not belong to this business.';
    end if;
    select coalesce(sum(qty_remaining), 0), sum(qty_remaining * cost_price) / nullif(sum(qty_remaining), 0)
      into v_expected, v_cost from purchase_items
     where tenant_id = c.tenant_id and branch_id = c.branch_id and material_id = p_product and qty_remaining > 0;
    v_cost := coalesce(v_cost, (select cost_price from purchase_items where material_id = p_product and tenant_id = c.tenant_id
                                 order by created_at desc limit 1), 0);
  end if;

  insert into stock_count_lines (count_id, product_id, tenant_id, counted, expected, unit_cost, counted_by)
  values (p_count, p_product, c.tenant_id, p_counted, v_expected, round(v_cost, 2), auth.uid())
  on conflict (count_id, product_id) do update
    set counted = excluded.counted, expected = excluded.expected, unit_cost = excluded.unit_cost,
        counted_by = excluded.counted_by, counted_at = now();
end $$;

-- Staff are done: it goes to the owner.
create or replace function public.stock_count_submit(p_count uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform public.stock_count_access(p_count, array['open']);
  if not exists (select 1 from stock_count_lines where count_id = p_count) then
    raise exception 'Nothing has been counted yet.';
  end if;
  update stock_counts set status = 'review', submitted_by = auth.uid(), submitted_at = now() where id = p_count;
end $$;

-- The owner sends it back for more counting.
create or replace function public.stock_count_reopen(p_count uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform public.stock_count_access(p_count, array['review']);
  if public.current_role() <> 'admin' then
    raise exception 'Only the owner can send a count back.' using errcode = 'insufficient_privilege';
  end if;
  update stock_counts set status = 'open', submitted_by = null, submitted_at = null where id = p_count;
end $$;

create or replace function public.stock_count_cancel(p_count uuid)
returns void language plpgsql security definer set search_path = public as $$
declare c stock_counts;
begin
  c := public.stock_count_access(p_count, array['open', 'review']);
  -- Staff can drop a count nobody has seen yet; after that it is the owner's.
  if public.current_role() <> 'admin' and (c.status = 'review' or c.started_by is distinct from auth.uid()) then
    raise exception 'Only the owner can cancel this count.' using errcode = 'insufficient_privilege';
  end if;
  update stock_counts set status = 'cancelled', closed_by = auth.uid(), closed_at = now() where id = p_count;
  perform public.log_audit('stock_count_cancelled', 'stock_counts', p_count::text, jsonb_build_object('doc_no', c.doc_no));
end $$;

-- The owner accepts the count and stock is corrected. p_skip: items to leave as they are.
create or replace function public.stock_count_finish(p_count uuid, p_skip uuid[] default '{}')
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  c        stock_counts;
  l        record;
  v_now    numeric;
  v_delta  numeric;
  v_n      int := 0;
  v_short  numeric := 0;
  v_over   numeric := 0;
begin
  c := public.stock_count_access(p_count, array['review']);
  if public.current_role() <> 'admin' then
    raise exception 'Only the owner can correct the stock from a count.' using errcode = 'insufficient_privilege';
  end if;
  for l in select * from stock_count_lines where count_id = p_count and counted <> expected
              and not product_id = any(coalesce(p_skip, '{}')) order by product_id loop
    v_delta := l.counted - l.expected;
    if c.product_kind = 'finished_good' then
      if not exists (select 1 from finished_goods where id = l.product_id) then continue; end if;
      select coalesce(sum(qty_remaining), 0) into v_now from fg_batches
       where tenant_id = c.tenant_id and branch_id = c.branch_id and finished_good_id = l.product_id;
    else
      if not exists (select 1 from materials where id = l.product_id) then continue; end if;
      select coalesce(sum(qty_remaining), 0) into v_now from purchase_items
       where tenant_id = c.tenant_id and branch_id = c.branch_id and material_id = l.product_id;
    end if;
    -- Sold since it was counted: there may be less left to take off.
    v_delta := greatest(v_delta, -v_now);
    if v_delta <> 0 then
      perform public.adjust_stock(c.branch_id, c.product_kind, l.product_id, v_delta, null, 'Stock count ' || c.doc_no);
      v_n := v_n + 1;
      if v_delta < 0 then v_short := v_short - v_delta * l.unit_cost; else v_over := v_over + v_delta * l.unit_cost; end if;
    end if;
    update stock_count_lines set applied = v_delta where count_id = p_count and product_id = l.product_id;
  end loop;
  update stock_counts set status = 'done', closed_by = auth.uid(), closed_at = now() where id = p_count;
  perform public.log_audit('stock_count_finished', 'stock_counts', p_count::text,
    jsonb_build_object('doc_no', c.doc_no, 'corrected', v_n, 'short_value', round(v_short, 2), 'over_value', round(v_over, 2)));
  return jsonb_build_object('corrected', v_n, 'short_value', round(v_short, 2), 'over_value', round(v_over, 2));
end $$;

create or replace function public.stock_count_view(p_count uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare c stock_counts; v_sees boolean := public.has_role('accounts');
begin
  select * into c from stock_counts where id = p_count and tenant_id = public.current_tenant_id();
  if c.id is null or not public.has_role('inventory', 'sales', 'accounts') or not public.can_see_branch(c.branch_id) then
    raise exception 'Stock count not found.';
  end if;
  return jsonb_build_object(
    'id', c.id, 'doc_no', c.doc_no, 'kind', c.product_kind, 'status', c.status, 'group_id', c.group_id, 'group_name', c.group_name,
    'branch_id', c.branch_id, 'branch_name', public.branch_name(c.branch_id),
    'started_at', c.started_at, 'submitted_at', c.submitted_at, 'closed_at', c.closed_at,
    'started_by', (select coalesce(nullif(full_name, ''), email) from profiles where id = c.started_by),
    'submitted_by', (select coalesce(nullif(full_name, ''), email) from profiles where id = c.submitted_by),
    'closed_by', (select coalesce(nullif(full_name, ''), email) from profiles where id = c.closed_by),
    'mine', c.started_by is not distinct from auth.uid(),
    'sees_expected', v_sees,
    'lines', coalesce((
      select jsonb_agg(jsonb_build_object(
               'product_id', l.product_id,
               'name', coalesce(g.name, m.name, 'Deleted product'), 'unit', coalesce(g.unit, m.unit),
               'counted', l.counted, 'counted_at', l.counted_at,
               'counted_by', coalesce(nullif(p.full_name, ''), p.email))
             || case when v_sees then jsonb_build_object('expected', l.expected, 'unit_cost', l.unit_cost, 'applied', l.applied)
                     else '{}'::jsonb end
             order by l.counted_at desc)
        from stock_count_lines l
        left join finished_goods g on c.product_kind = 'finished_good' and g.id = l.product_id
        left join materials m on c.product_kind = 'material' and m.id = l.product_id
        left join profiles p on p.id = l.counted_by
       where l.count_id = c.id), '[]'::jsonb));
end $$;

create or replace function public.stock_counts_list()
returns table (id uuid, doc_no text, kind text, status text, group_name text, branch_name text, started_by text,
               started_at timestamptz, closed_at timestamptz, items int, short_value numeric, over_value numeric)
language plpgsql stable security definer set search_path = public as $$
declare v_sees boolean := public.has_role('accounts');
begin
  if not public.has_role('inventory', 'sales', 'accounts') then
    raise exception 'Your role is not allowed to see stock counts.' using errcode = 'insufficient_privilege';
  end if;
  return query
    select c.id, c.doc_no, c.product_kind, c.status, c.group_name, public.branch_name(c.branch_id),
           coalesce(nullif(p.full_name, ''), p.email), c.started_at, c.closed_at,
           (select count(*)::int from stock_count_lines l where l.count_id = c.id),
           case when v_sees then (select coalesce(round(sum((l.expected - l.counted) * l.unit_cost) filter (where l.counted < l.expected), 2), 0)
                                    from stock_count_lines l where l.count_id = c.id) end,
           case when v_sees then (select coalesce(round(sum((l.counted - l.expected) * l.unit_cost) filter (where l.counted > l.expected), 2), 0)
                                    from stock_count_lines l where l.count_id = c.id) end
      from stock_counts c left join profiles p on p.id = c.started_by
     where c.tenant_id = public.current_tenant_id() and public.can_see_branch(c.branch_id)
     order by c.started_at desc limit 200;
end $$;

do $$
declare f text;
begin
  foreach f in array array['stock_count_start(text, uuid, uuid)', 'stock_count_save(uuid, uuid, numeric)', 'stock_count_submit(uuid)',
      'stock_count_reopen(uuid)', 'stock_count_cancel(uuid)', 'stock_count_finish(uuid, uuid[])', 'stock_count_view(uuid)', 'stock_counts_list()'] loop
    execute format('revoke execute on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;
