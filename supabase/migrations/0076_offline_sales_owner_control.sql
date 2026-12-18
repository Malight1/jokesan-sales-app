-- ============================================================
-- ProfixBook: offline sales always reach the owner
--
-- Staff no longer decide whether an offline sale is sent. The device sends
-- every one by itself, whoever is signed in (or nobody), and the server:
--   * records it under the person who made it, with the time it was made,
--     when it arrived, and who was signed in at that moment
--   * puts it in the cash-up of the till that was open when it was made,
--     never in the next person's
--   * keeps any sale it can't record (not enough stock, a discount over the
--     limit) in a list only the owner can settle. Nothing can be deleted.
--   * notices when one is missing: entries are numbered on the device, so a
--     number that never arrives shows up as a gap
--
-- How a sale can arrive for someone who isn't signed in: while a person is
-- signed in, their device is given a pass (offline_pass). It can do one
-- thing, hand in offline sales and payments made by that person.
--
-- Run AFTER 0001-0075.
-- ============================================================

create table if not exists offline_passes (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references tenants(id) on delete cascade,
  user_id     uuid not null references profiles(id) on delete cascade,
  device      uuid not null,
  secret_hash text not null unique,
  created_at  timestamptz not null default now(),
  expires_at  timestamptz not null default now() + interval '90 days'
);
create index if not exists offline_passes_user on offline_passes (user_id, created_at);

create table if not exists offline_entries (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null references tenants(id) on delete cascade,
  ref           uuid not null,
  kind          text not null check (kind in ('sale', 'payment')),
  device        uuid not null,
  seq           int,
  sold_by       uuid references profiles(id) on delete set null,
  sent_by       uuid references profiles(id) on delete set null,
  made_at       timestamptz not null,
  received_at   timestamptz not null default now(),
  amount        numeric not null default 0,   -- what the till showed
  label         text,
  payload       jsonb not null,
  status        text not null default 'review' check (status in ('posted', 'review', 'dismissed')),
  reason        text,
  note          text,
  sale_id       uuid references sales_orders(id) on delete set null,
  decided_by    uuid references profiles(id) on delete set null,
  decided_at    timestamptz,
  decision_note text,
  unique (tenant_id, ref)
);
create index if not exists offline_entries_recent on offline_entries (tenant_id, received_at desc);
create index if not exists offline_entries_device on offline_entries (tenant_id, device, seq);

create table if not exists offline_gaps_settled (
  tenant_id  uuid not null references tenants(id) on delete cascade,
  device     uuid not null,
  seq        int not null,
  settled_by uuid references profiles(id) on delete set null,
  settled_at timestamptz not null default now(),
  note       text not null,
  primary key (tenant_id, device, seq)
);

alter table offline_passes       enable row level security;  -- no policies: functions only
alter table offline_entries      enable row level security;
alter table offline_gaps_settled enable row level security;
revoke all on offline_passes, offline_entries, offline_gaps_settled from public, anon, authenticated;

-- ---------- rules that depend on now, for a sale made earlier ----------
-- The till was open when the sale was made; it may be closed by the time it
-- arrives. pfb.offline is only ever set inside post_offline().
create or replace function public.shift_required(p_action text)
returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(current_setting('pfb.offline', true), '') <> 'on' and (
      coalesce((select shift_rules->'required_for' ? p_action from tenants where id = public.current_tenant_id()), false)
      or (p_action = 'sales' and public.real_role() = 'cashier'))
$$;
revoke execute on function public.shift_required(text) from public, anon, authenticated;

-- Same for someone moved to another branch since.
create or replace function public.resolve_branch(p_branch uuid)
returns uuid
language plpgsql stable security definer set search_path = public as $$
declare v_mine uuid;
begin
  if p_branch is null then
    return public.work_branch_id();
  end if;
  perform public.assert_active_branch(p_branch);
  if public.current_role() <> 'admin' and coalesce(current_setting('pfb.offline', true), '') <> 'on' then
    v_mine := public.work_branch_id();
    if p_branch <> v_mine then
      raise exception 'You can only record stock at your own branch (%).', public.branch_name(v_mine);
    end if;
  end if;
  return p_branch;
end $$;

-- ---------- the pass ----------
create or replace function public.offline_pass(p_device uuid)
returns text language plpgsql security definer set search_path = public as $$
declare
  v_tenant uuid := public.current_tenant_id();
  v_secret text := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
begin
  if v_tenant is null or p_device is null
     or not exists (select 1 from profiles where id = auth.uid() and is_active) then
    raise exception 'No tenant context';
  end if;
  delete from offline_passes where user_id = auth.uid()
     and (expires_at < now() or id in (
       select id from offline_passes where user_id = auth.uid() order by created_at desc offset 40));
  insert into offline_passes (tenant_id, user_id, device, secret_hash)
  values (v_tenant, auth.uid(), p_device, encode(sha256(convert_to(v_secret, 'UTF8')), 'hex'));
  return v_secret;
end $$;

-- ---------- recording one entry ----------
-- Acts as p_as for the length of this call only, so the engine applies that
-- person's limits and puts their name on the sale.
create or replace function public.post_offline(p_entry uuid, p_as uuid)
returns text language plpgsql security definer set search_path = public as $$
declare
  e        record;
  v_sub    text := current_setting('request.jwt.claim.sub', true);
  v_claims text := current_setting('request.jwt.claims', true);
  v_sale   uuid;
  v_shift  record;
  v_note   text;
begin
  select * into e from offline_entries where id = p_entry for update;
  if e.status <> 'review' then return e.status; end if;

  begin
    perform set_config('request.jwt.claim.sub', p_as::text, true);
    perform set_config('request.jwt.claims', json_build_object('sub', p_as, 'role', 'authenticated')::text, true);
    perform set_config('pfb.offline', 'on', true);
    if public.current_tenant_id() is distinct from e.tenant_id then
      raise exception 'This person is no longer in the business.';
    end if;

    if e.kind = 'sale' then
      v_sale := public.save_sale_once(e.ref, e.payload);
      if e.payload->>'transfer_account' is not null then
        begin
          perform public.set_sale_transfer_account(v_sale, (e.payload->>'transfer_account')::uuid);
        exception when others then null; -- the sale matters more than where the transfer is filed
        end;
      end if;
    else
      v_sale := (e.payload->>'p_sale')::uuid;
      perform public.save_payment_once(e.ref, v_sale, (e.payload->>'p_amount')::numeric,
        (e.payload->>'p_payment_type')::uuid, e.payload->>'p_reference', e.payload->>'p_notes');
    end if;

    -- The cash belongs to the till that was open when it was taken.
    select id, status, doc_no, closed_at into v_shift from shifts
     where tenant_id = e.tenant_id and opened_by = e.sold_by and opened_at <= e.made_at
       and (closed_at is null or closed_at >= e.made_at)
     order by opened_at desc limit 1;
    if v_shift.id is not null and v_shift.status <> 'open' then
      v_note := format('Made before till %s was closed, but it arrived after. That count did not include it.',
        coalesce(v_shift.doc_no, ''));
    end if;
    update sale_payments set shift_id = v_shift.id
     where sales_order_id = v_sale and created_at = now() and shift_id is distinct from v_shift.id;
    if e.kind = 'sale' then
      update sales_orders set shift_id = v_shift.id, created_by = e.sold_by
       where id = v_sale and (shift_id is distinct from v_shift.id or created_by is distinct from e.sold_by);
    end if;

    update offline_entries set status = 'posted', reason = null, note = v_note, sale_id = v_sale where id = p_entry;
    perform set_config('pfb.offline', '', true);
    perform set_config('request.jwt.claim.sub', coalesce(v_sub, ''), true);
    perform set_config('request.jwt.claims', coalesce(v_claims, ''), true);
    return 'posted';
  exception
    -- Not a refusal: the device keeps it and sends it again.
    when serialization_failure or deadlock_detected or lock_not_available then raise;
    when others then
      -- Everything above, the borrowed identity included, is undone here.
      update offline_entries set reason = sqlerrm where id = p_entry;
      return 'review';
  end;
end $$;

-- ---------- arriving ----------
create or replace function public.receive_offline(p_pass text, p_entry jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  p       record;
  e       record;
  v_id    uuid;
  v_name  text;
  v_live  boolean;
  v_kind  text := p_entry->>'kind';
begin
  select * into p from offline_passes
   where secret_hash = encode(sha256(convert_to(coalesce(p_pass, ''), 'UTF8')), 'hex') and expires_at > now();
  if not found then raise exception 'This device''s offline pass has ended.' using errcode = '28000'; end if;
  if v_kind not in ('sale', 'payment') or p_entry->>'ref' is null or jsonb_typeof(p_entry->'args') is distinct from 'object'
     or length(p_entry::text) > 200000 then
    raise exception 'This offline entry can''t be read.';
  end if;
  select full_name, is_active into v_name, v_live from profiles where id = p.user_id;

  insert into offline_entries (tenant_id, ref, kind, device, seq, sold_by, sent_by, made_at, amount, label, payload)
  values (p.tenant_id, (p_entry->>'ref')::uuid, v_kind, p.device, (p_entry->>'seq')::int, p.user_id,
          (select id from profiles where id = auth.uid() and tenant_id = p.tenant_id),
          least(coalesce((p_entry->>'made_at')::timestamptz, now()), now()),
          coalesce((p_entry->>'amount')::numeric, 0), left(p_entry->>'label', 200), p_entry->'args')
  on conflict (tenant_id, ref) do nothing
  returning id into v_id;

  if v_id is not null then
    if v_live then
      perform public.post_offline(v_id, p.user_id);
    else
      update offline_entries set reason = coalesce(v_name, 'This person')
        || ' no longer has access. Check this sale before you record it.' where id = v_id;
    end if;
    if exists (select 1 from offline_entries where id = v_id and status = 'review') then
      insert into audit_logs (tenant_id, user_id, action, entity, entity_id, meta)
      select tenant_id, sold_by, 'offline_entry_refused', 'offline_entries', id::text,
             jsonb_build_object('amount', amount, 'reason', reason)
        from offline_entries where id = v_id;
    end if;
  end if;

  select o.*, s.doc_no into e from offline_entries o left join sales_orders s on s.id = o.sale_id
   where o.tenant_id = p.tenant_id and o.ref = (p_entry->>'ref')::uuid;
  return jsonb_build_object('status', e.status, 'seller', v_name, 'amount', e.amount, 'made_at', e.made_at,
                            'doc_no', e.doc_no, 'kind', e.kind);
end $$;

-- ---------- the owner's side ----------
create or replace function public.offline_sales(p_limit int default 500)
returns table (
  id uuid, kind text, status text, sold_by text, sent_by text, made_at timestamptz, received_at timestamptz,
  amount numeric, recorded numeric, doc_no text, sale_id uuid, label text, reason text, note text,
  customer text, paid_by text, items jsonb, decided_by text, decided_at timestamptz, decision_note text
) language plpgsql stable security definer set search_path = public as $$
begin
  if not public.has_role('accounts') then raise exception 'Only the owner can see offline sales.'; end if;
  return query
    select o.id, o.kind, o.status, coalesce(sb.full_name, sb.email, 'Former staff'), coalesce(tb.full_name, tb.email),
           o.made_at, o.received_at, o.amount,
           case when o.kind = 'sale' then s.total_amount end, s.doc_no, o.sale_id, o.label, o.reason, o.note,
           (select nullif(btrim(coalesce(c.company_store, concat_ws(' ', c.first_name, c.last_name))), '')
              from customers c where c.tenant_id = o.tenant_id
               and c.id::text = coalesce(o.payload->>'p_customer', s.customer_id::text)),
           (select string_agg(pt.name, ' and ') from payment_types pt where pt.tenant_id = o.tenant_id
               and (pt.id::text = o.payload->>'p_payment_type'
                    or pt.id::text in (select x->>'payment_type_id' from jsonb_array_elements(
                         case when jsonb_typeof(o.payload->'p_payments') = 'array' then o.payload->'p_payments' else '[]' end) x))),
           (select jsonb_agg(jsonb_build_object('name', coalesce(g.name, 'Deleted product'),
                     'qty', i->'quantity', 'price', i->'unit_price'))
              from jsonb_array_elements(case when jsonb_typeof(o.payload->'p_items') = 'array' then o.payload->'p_items' else '[]' end) i
              left join finished_goods g on g.tenant_id = o.tenant_id and g.id::text = i->>'finished_good_id'),
           coalesce(db.full_name, db.email), o.decided_at, o.decision_note
      from offline_entries o
      left join profiles sb on sb.id = o.sold_by
      left join profiles tb on tb.id = o.sent_by
      left join profiles db on db.id = o.decided_by
      left join sales_orders s on s.id = o.sale_id
     where o.tenant_id = public.current_tenant_id()
     order by (o.status = 'review') desc, o.received_at desc
     limit least(greatest(p_limit, 1), 2000);
end $$;

-- A number the device gave out that never arrived.
create or replace function public.offline_gaps()
returns table (device uuid, seq int, before_at timestamptz, after_at timestamptz, seller text)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.has_role('accounts') then raise exception 'Only the owner can see offline sales.'; end if;
  return query
    with d as (
      select o.device, max(o.seq) as top from offline_entries o
       where o.tenant_id = public.current_tenant_id() and o.seq between 1 and 100000 group by o.device)
    select d.device, n.n, prev.made_at, nxt.made_at, nxt.who
      from d cross join lateral generate_series(1, d.top) n(n)
      left join lateral (select o.made_at from offline_entries o where o.tenant_id = public.current_tenant_id()
                          and o.device = d.device and o.seq < n.n order by o.seq desc limit 1) prev on true
      left join lateral (select o.made_at, coalesce(pr.full_name, pr.email) as who from offline_entries o
                          left join profiles pr on pr.id = o.sold_by
                          where o.tenant_id = public.current_tenant_id() and o.device = d.device and o.seq > n.n
                          order by o.seq limit 1) nxt on true
     where not exists (select 1 from offline_entries o where o.tenant_id = public.current_tenant_id()
                        and o.device = d.device and o.seq = n.n)
       and not exists (select 1 from offline_gaps_settled g where g.tenant_id = public.current_tenant_id()
                        and g.device = d.device and g.seq = n.n)
     order by nxt.made_at desc limit 200;
end $$;

create or replace function public.offline_summary()
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if not public.has_role('accounts') then return '{}'::jsonb; end if;
  return jsonb_build_object(
    'review', (select count(*) from offline_entries where tenant_id = public.current_tenant_id() and status = 'review'),
    'missing', (select count(*) from public.offline_gaps()),
    'today', (select count(*) from offline_entries where tenant_id = public.current_tenant_id() and status = 'posted'
                and received_at > now() - interval '24 hours'),
    'today_total', (select coalesce(sum(amount), 0) from offline_entries where tenant_id = public.current_tenant_id()
                and status = 'posted' and received_at > now() - interval '24 hours'));
end $$;

-- First as the person who made it; if their limits are what stopped it, the
-- owner's own approval carries it. It stays under the seller's name.
create or replace function public.offline_record(p_id uuid)
returns text language plpgsql security definer set search_path = public as $$
declare e record;
begin
  if public.current_role()::text is distinct from 'admin' then raise exception 'Only the owner can settle an offline sale.'; end if;
  select * into e from offline_entries where id = p_id and tenant_id = public.current_tenant_id() for update;
  if not found then raise exception 'Offline sale not found.'; end if;
  if e.status = 'posted' then return 'posted'; end if;
  update offline_entries set status = 'review' where id = p_id;
  if e.sold_by is null or public.post_offline(p_id, e.sold_by) <> 'posted' then
    perform public.post_offline(p_id, auth.uid());
  end if;
  select * into e from offline_entries where id = p_id;
  if e.status <> 'posted' then raise exception '%', e.reason using errcode = 'P0001'; end if;
  update offline_entries set decided_by = auth.uid(), decided_at = now() where id = p_id;
  perform public.log_audit('offline_entry_recorded', 'offline_entries', p_id::text, jsonb_build_object('amount', e.amount));
  return 'posted';
end $$;

create or replace function public.offline_dismiss(p_id uuid, p_note text)
returns void language plpgsql security definer set search_path = public as $$
declare v_amount numeric;
begin
  if public.current_role()::text is distinct from 'admin' then raise exception 'Only the owner can settle an offline sale.'; end if;
  if length(btrim(coalesce(p_note, ''))) < 3 then raise exception 'Say why this sale is not being recorded.'; end if;
  update offline_entries set status = 'dismissed', decided_by = auth.uid(), decided_at = now(), decision_note = left(btrim(p_note), 500)
   where id = p_id and tenant_id = public.current_tenant_id() and status = 'review' returning amount into v_amount;
  if not found then raise exception 'This one has already been settled.'; end if;
  perform public.log_audit('offline_entry_dismissed', 'offline_entries', p_id::text,
    jsonb_build_object('amount', v_amount, 'why', btrim(p_note)));
end $$;

create or replace function public.offline_settle_gap(p_device uuid, p_seq int, p_note text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if public.current_role()::text is distinct from 'admin' then raise exception 'Only the owner can settle an offline sale.'; end if;
  if length(btrim(coalesce(p_note, ''))) < 3 then raise exception 'Say what happened to this sale.'; end if;
  insert into offline_gaps_settled (tenant_id, device, seq, settled_by, note)
  values (public.current_tenant_id(), p_device, p_seq, auth.uid(), left(btrim(p_note), 500))
  on conflict do nothing;
  perform public.log_audit('offline_gap_settled', 'offline_entries', p_device::text,
    jsonb_build_object('number', p_seq, 'why', btrim(p_note)));
end $$;

revoke execute on function public.post_offline(uuid, uuid)         from public, anon, authenticated;
revoke execute on function public.offline_pass(uuid)               from public, anon;
revoke execute on function public.receive_offline(text, jsonb)     from public;
revoke execute on function public.offline_sales(int)               from public, anon;
revoke execute on function public.offline_gaps()                   from public, anon;
revoke execute on function public.offline_summary()                from public, anon;
revoke execute on function public.offline_record(uuid)             from public, anon;
revoke execute on function public.offline_dismiss(uuid, text)      from public, anon;
revoke execute on function public.offline_settle_gap(uuid, int, text) from public, anon;
grant execute on function public.offline_pass(uuid)                to authenticated;
grant execute on function public.receive_offline(text, jsonb)      to anon, authenticated;
grant execute on function public.offline_sales(int)                to authenticated;
grant execute on function public.offline_gaps()                    to authenticated;
grant execute on function public.offline_summary()                 to authenticated;
grant execute on function public.offline_record(uuid)              to authenticated;
grant execute on function public.offline_dismiss(uuid, text)       to authenticated;
grant execute on function public.offline_settle_gap(uuid, int, text) to authenticated;
