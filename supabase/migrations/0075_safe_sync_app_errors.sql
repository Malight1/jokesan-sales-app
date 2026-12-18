-- ============================================================
-- ProfixBook: offline sales can't be recorded twice, and app errors
-- are kept where the platform owner can see them
--
-- 1. save_sale_once() / save_payment_once(): the till gives every sale
--    and payment its own reference before sending it. If the answer is
--    lost on a weak network and the till sends it again, the second call
--    returns the sale that is already there. The reference and the sale
--    are saved together, so a refused sale leaves nothing behind.
-- 2. app_errors: crashes and unexpected server errors from the app,
--    grouped, so one broken page is one row with a count. Readable only
--    through the platform admin functions. log_app_error() can be called
--    signed out (a broken sign-in page matters too), so it is capped.
--
-- Run AFTER 0001-0074.
-- ============================================================

-- ---------- 1. Send once ----------
create table if not exists sync_refs (
  tenant_id  uuid not null references tenants(id) on delete cascade,
  ref        uuid not null,
  kind       text not null check (kind in ('sale', 'payment')),
  sale_id    uuid references sales_orders(id) on delete set null,
  created_by uuid,
  created_at timestamptz not null default now(),
  primary key (tenant_id, ref)
);
alter table sync_refs enable row level security;  -- no policies: functions only
revoke all on sync_refs from public, anon, authenticated;

-- p_args carries exactly what create_sale / create_sale_split take.
create or replace function public.save_sale_once(p_ref uuid, p_args jsonb)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_tenant uuid := public.current_tenant_id();
  v_sale   uuid;
begin
  if v_tenant is null then raise exception 'No tenant context'; end if;
  if p_ref is null then raise exception 'This sale has no reference.'; end if;

  -- A second copy arriving at the same moment waits here for the first.
  insert into sync_refs (tenant_id, ref, kind, created_by)
  values (v_tenant, p_ref, 'sale', auth.uid())
  on conflict (tenant_id, ref) do nothing;
  if not found then
    select sale_id into v_sale from sync_refs where tenant_id = v_tenant and ref = p_ref and kind = 'sale';
    if v_sale is null then raise exception 'This sale was already sent. Check it under Sales.'; end if;
    return v_sale;
  end if;

  if jsonb_typeof(p_args->'p_payments') = 'array' then
    v_sale := public.create_sale_split(
      p_customer       => (p_args->>'p_customer')::uuid,
      p_date           => (p_args->>'p_date')::date,
      p_payments       => p_args->'p_payments',
      p_items          => p_args->'p_items',
      p_branch         => (p_args->>'p_branch')::uuid,
      p_order_discount => coalesce((p_args->>'p_order_discount')::numeric, 0),
      p_approval       => nullif(p_args->'p_approval', 'null'::jsonb));
  else
    v_sale := public.create_sale(
      p_customer       => (p_args->>'p_customer')::uuid,
      p_date           => (p_args->>'p_date')::date,
      p_payment_type   => (p_args->>'p_payment_type')::uuid,
      p_amount_paid    => (p_args->>'p_amount_paid')::numeric,
      p_items          => p_args->'p_items',
      p_vat_rate       => coalesce((p_args->>'p_vat_rate')::numeric, 0),
      p_branch         => (p_args->>'p_branch')::uuid,
      p_order_discount => coalesce((p_args->>'p_order_discount')::numeric, 0),
      p_approval       => nullif(p_args->'p_approval', 'null'::jsonb));
  end if;

  update sync_refs set sale_id = v_sale where tenant_id = v_tenant and ref = p_ref;
  return v_sale;
end $$;

create or replace function public.save_payment_once(
  p_ref uuid, p_sale uuid, p_amount numeric, p_payment_type uuid,
  p_reference text default null, p_notes text default null
) returns void language plpgsql security definer set search_path = public as $$
declare
  v_tenant uuid := public.current_tenant_id();
begin
  if v_tenant is null then raise exception 'No tenant context'; end if;
  if p_ref is null then raise exception 'This payment has no reference.'; end if;
  insert into sync_refs (tenant_id, ref, kind, created_by)
  values (v_tenant, p_ref, 'payment', auth.uid())
  on conflict (tenant_id, ref) do nothing;
  if not found then return; end if;
  perform public.record_sale_payment(p_sale, p_amount, p_payment_type, p_reference, p_notes);
  update sync_refs set sale_id = p_sale where tenant_id = v_tenant and ref = p_ref;
end $$;

revoke execute on function public.save_sale_once(uuid, jsonb) from public, anon;
revoke execute on function public.save_payment_once(uuid, uuid, numeric, uuid, text, text) from public, anon;
grant  execute on function public.save_sale_once(uuid, jsonb) to authenticated;
grant  execute on function public.save_payment_once(uuid, uuid, numeric, uuid, text, text) to authenticated;

-- ---------- 2. App errors ----------
create table if not exists app_errors (
  id          uuid primary key default gen_random_uuid(),
  fingerprint text not null unique,
  kind        text not null,
  message     text not null,
  stack       text,
  page        text,
  app_version text,
  device      text,
  signed_in   boolean not null default false,
  status      text not null default 'open' check (status in ('open', 'fixed')),
  times       int not null default 1,
  first_seen  timestamptz not null default now(),
  last_seen   timestamptz not null default now(),
  notified_at timestamptz
);
create index if not exists app_errors_last_seen on app_errors (last_seen desc);

create table if not exists app_error_tenants (
  error_id  uuid not null references app_errors(id) on delete cascade,
  tenant_id uuid not null references tenants(id) on delete cascade,
  last_seen timestamptz not null default now(),
  primary key (error_id, tenant_id)
);
alter table app_errors        enable row level security;  -- no policies: functions only
alter table app_error_tenants enable row level security;
revoke all on app_errors, app_error_tenants from public, anon, authenticated;

-- True when there is something new to email the platform owner about.
create or replace function public.log_app_error(
  p_kind text, p_message text, p_stack text default null, p_page text default null,
  p_version text default null, p_device text default null
) returns boolean language plpgsql security definer set search_path = public as $$
declare
  v_tenant uuid;
  v_in     boolean := auth.uid() is not null;
  v_kind   text := case when p_kind in ('crash', 'script', 'server') then p_kind else 'script' end;
  v_msg    text := left(btrim(coalesce(p_message, '')), 500);
  v_page   text := left(coalesce(p_page, ''), 200);
  v_print  text;
  v_id     uuid;
begin
  if v_msg = '' then return false; end if;
  v_print := md5(v_kind || '|' || regexp_replace(v_msg, '[0-9]+', '#', 'g') || '|' || v_page);

  update app_errors
     set times = times + 1, last_seen = now(),
         -- Back after being marked fixed: open again, and email again.
         notified_at = case when status = 'fixed' then null else notified_at end,
         status = 'open',
         stack = coalesce(left(p_stack, 4000), stack),
         app_version = coalesce(left(p_version, 60), app_version),
         device = coalesce(left(p_device, 120), device),
         signed_in = signed_in or v_in
   where fingerprint = v_print
   returning id into v_id;

  if v_id is null then
    -- New kinds of error are capped per hour, so nobody can fill the table.
    if (select count(*) from app_errors where first_seen > now() - interval '1 hour' and signed_in = v_in)
       >= (case when v_in then 100 else 20 end) then
      return false;
    end if;
    delete from app_errors where last_seen < now() - interval '180 days';
    insert into app_errors (fingerprint, kind, message, stack, page, app_version, device, signed_in)
    values (v_print, v_kind, v_msg, left(p_stack, 4000), v_page, left(p_version, 60), left(p_device, 120), v_in)
    on conflict (fingerprint) do update set times = app_errors.times + 1, last_seen = now()
    returning id into v_id;
  end if;

  if v_in then
    v_tenant := public.current_tenant_id();
    if v_tenant is not null then
      insert into app_error_tenants (error_id, tenant_id) values (v_id, v_tenant)
      on conflict (error_id, tenant_id) do update set last_seen = now();
    end if;
  end if;

  return exists (select 1 from app_errors where status = 'open' and notified_at is null);
end $$;

create or replace function public.platform_app_errors()
returns table (
  id uuid, kind text, message text, stack text, page text, app_version text, device text,
  status text, times int, first_seen timestamptz, last_seen timestamptz, businesses text[]
) language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_platform_admin() then raise exception 'Not authorised'; end if;
  return query
    select e.id, e.kind, e.message, e.stack, e.page, e.app_version, e.device,
           e.status, e.times, e.first_seen, e.last_seen,
           coalesce((select array_agg(t.name order by et.last_seen desc)
                       from app_error_tenants et join tenants t on t.id = et.tenant_id
                      where et.error_id = e.id), '{}')
      from app_errors e
     order by e.last_seen desc
     limit 500;
end $$;

create or replace function public.platform_open_error_count()
returns int language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_platform_admin() then raise exception 'Not authorised'; end if;
  return (select count(*)::int from app_errors where status = 'open');
end $$;

create or replace function public.platform_set_error_fixed(p_id uuid, p_fixed boolean)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_platform_admin() then raise exception 'Not authorised'; end if;
  update app_errors set status = case when p_fixed then 'fixed' else 'open' end where id = p_id;
end $$;

-- For the error-notify edge function only. Hands out each new error once,
-- and nothing at all within 15 minutes of the last email.
create or replace function public.claim_app_errors()
returns table (id uuid, message text, page text, times int, businesses text[])
language plpgsql security definer set search_path = public as $$
begin
  perform pg_advisory_xact_lock(hashtext('claim_app_errors'));
  if exists (select 1 from app_errors e where e.notified_at > now() - interval '15 minutes') then return; end if;
  return query
    with c as (
      update app_errors e set notified_at = now()
       where e.status = 'open' and e.notified_at is null
       returning e.id, e.message, e.page, e.times
    )
    select c.id, c.message, c.page, c.times,
           coalesce((select array_agg(t.name) from app_error_tenants et
                       join tenants t on t.id = et.tenant_id where et.error_id = c.id), '{}')
      from c;
end $$;

revoke execute on function public.log_app_error(text, text, text, text, text, text) from public;
revoke execute on function public.platform_app_errors()                   from public, anon;
revoke execute on function public.platform_open_error_count()             from public, anon;
revoke execute on function public.platform_set_error_fixed(uuid, boolean) from public, anon;
revoke execute on function public.claim_app_errors()                      from public, anon, authenticated;
grant  execute on function public.log_app_error(text, text, text, text, text, text) to anon, authenticated;
grant  execute on function public.platform_app_errors()                   to authenticated;
grant  execute on function public.platform_open_error_count()             to authenticated;
grant  execute on function public.platform_set_error_fixed(uuid, boolean) to authenticated;
grant  execute on function public.claim_app_errors()                      to service_role;
