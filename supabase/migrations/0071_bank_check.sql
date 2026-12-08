-- 0071: Bank check, problems found on a bank statement, in plain words
--
-- bank_check_flags(statement) compares an uploaded statement with the
-- books and returns things worth a look. It never says anyone did wrong;
-- each flag carries its evidence so the owner can check for themselves:
--
--   transfer_missing  Sales paid "by transfer" (not through a payment
--                     provider) in the statement's dates that no line on
--                     the statement matches, and no open line could match.
--   cash_not_banked   Cash taken at the tills against cash deposits seen
--                     on the bank statements, day by day. Flagged when
--                     the gap is large (over 20% of takings and ₦20,000).
--   paid_twice        The same supplier paid the same amount twice within
--                     10 days, or two bank debits with the same amount and
--                     the same narration within 10 days.
--   personal_spend    Debits whose narration looks personal (betting,
--                     school fees, subscriptions, bars, big airtime) and
--                     that weren't recorded as the owner taking money.
--
-- bank_flag_notes keeps what the owner decided ("this is fine") and the
-- plain-words explanation written by the bank-explain edge function, so
-- each flag is explained once. If the evidence changes, it is explained
-- again.

create table if not exists bank_flag_notes (
  tenant_id     uuid not null default public.current_tenant_id() references tenants(id) on delete cascade,
  flag_key      text not null,
  statement_id  uuid references bank_statements(id) on delete cascade,
  status        text not null default 'open' check (status in ('open', 'fine')),
  explanation   text,
  evidence_hash text,
  explained_at  timestamptz,
  resolved_by   uuid references auth.users(id),
  resolved_at   timestamptz,
  primary key (tenant_id, flag_key)
);
alter table bank_flag_notes enable row level security;
drop policy if exists bank_flag_notes_read on bank_flag_notes;
create policy bank_flag_notes_read on bank_flag_notes for select
  using (tenant_id = public.current_tenant_id() and public.has_role('admin', 'accounts'));
-- Writes only through the functions below.

-- The words that make a debit look personal. Kept in one place so the
-- list can grow.
create or replace function public.bank_personal_kind(p_desc text, p_amount numeric)
returns text language sql immutable as $$
  select case
    when p_desc ~* '(bet9ja|sporty ?bet|betking|nairabet|1xbet|msport|betway|bangbet|merrybet|betting|lotto|casino|baba ?ijebu)' then 'betting'
    when p_desc ~* '(school ?fees?|tuition|creche|university|polytechnic)' then 'school fees'
    when p_desc ~* '(dstv|gotv|startimes|netflix|showmax|spotify|apple\.com|youtube premium)' then 'a TV or music subscription'
    when p_desc ~* '(lounge|night ?club|\ybar\y|\ypub\y|hotel|\yspa\y|salon|boutique)' then 'leisure or personal shopping'
    when p_desc ~* '(airtime|data bundle|recharge|vtu)' and abs(p_amount) >= 10000 then 'a large airtime or data top-up'
    when p_desc ~* '(tithe|offering|church|mosque|zakat)' then 'a donation'
    else null end
$$;

create or replace function public.bank_check_flags(p_statement uuid)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_tenant uuid := public.bank_check_access();
  v_s      bank_statements;
  v_flags  jsonb := '[]'::jsonb;
  v_ev     jsonb;
  v_total  numeric;
  v_take   numeric; v_spent numeric; v_dep numeric;
  r        record;
begin
  select * into v_s from bank_statements where id = p_statement and tenant_id = v_tenant;
  if not found then raise exception 'Statement not found.'; end if;

  -- 1. Transfer sales the bank never shows.
  select coalesce(jsonb_agg(jsonb_build_object(
           'date', g.entry_date, 'amount', g.amount, 'sale', coalesce(so.doc_no, 'a sale'),
           'customer', coalesce(nullif(trim(c.company_store), ''), nullif(trim(coalesce(c.first_name, '') || ' ' || coalesce(c.last_name, '')), ''), 'Walk-in customer'),
           'method', pt.name,
           'recorded_by', coalesce(p.full_name, 'a team member'),
           'sale_id', so.id) order by g.entry_date), '[]'::jsonb),
         coalesce(sum(g.amount), 0)
    into v_ev, v_total
    from money_ledger g
    join sale_payments sp on g.source_table = 'sale_payments' and sp.id = g.source_id
    join sales_orders so on so.id = sp.sales_order_id
    left join payment_types pt on pt.id = sp.payment_type_id
    left join customers c on c.id = so.customer_id
    left join profiles p on p.id = so.created_by
   where g.tenant_id = v_tenant and g.account_id = v_s.account_id
     and g.category = 'customer_payment'
     and g.entry_date between v_s.period_from and v_s.period_to - 2
     and coalesce(pt.method_group, 'other') = 'transfer'
     and sp.incoming_payment_id is null
     and not exists (select 1 from bank_statement_lines m
                      where m.account_id = g.account_id and m.match_table = 'sale_payments' and m.match_id = sp.id
                        and m.status = 'matched')
     and not exists (select 1 from bank_statement_lines o
                      where o.account_id = g.account_id and o.status = 'open'
                        and abs(o.amount - g.amount) < 0.005 and abs(o.line_date - g.entry_date) <= 3);
  if jsonb_array_length(v_ev) > 0 then
    v_flags := v_flags || jsonb_build_object(
      'key', 'transfer_missing:' || p_statement, 'kind', 'transfer_missing', 'severity', 3,
      'title', format('%s transfer sale%s not found in the bank', jsonb_array_length(v_ev), case when jsonb_array_length(v_ev) = 1 then '' else 's' end),
      'amount', v_total, 'date', v_s.period_to, 'evidence', v_ev);
  end if;

  -- 2. Cash taken at the tills against cash deposits the bank shows.
  with days as (
    select gs::date d from generate_series(v_s.period_from, v_s.period_to, interval '1 day') gs
  ), till as (
    select g.entry_date d,
           sum(g.amount) filter (where g.category in ('customer_payment', 'refund')) as takings,
           -sum(g.amount) filter (where g.amount < 0 and g.category not in ('transfer', 'refund')) as spent
      from money_ledger g join money_accounts a on a.id = g.account_id
     where g.tenant_id = v_tenant and a.is_till
       and g.entry_date between v_s.period_from and v_s.period_to
     group by g.entry_date
  ), dep as (
    select l.line_date d, sum(l.amount) as deposited
      from bank_statement_lines l
     where l.tenant_id = v_tenant and l.amount > 0
       and l.line_date between v_s.period_from and v_s.period_to
       and l.description ~* '(deposit|cash|csh|teller|lodg)'
     group by l.line_date
  ), rows as (
    select d.d, coalesce(t.takings, 0) takings, coalesce(t.spent, 0) spent, coalesce(dp.deposited, 0) deposited
      from days d left join till t on t.d = d.d left join dep dp on dp.d = d.d
  )
  select coalesce(sum(takings), 0), coalesce(sum(spent), 0), coalesce(sum(deposited), 0),
         coalesce(jsonb_agg(jsonb_build_object('date', x.d, 'takings', x.takings, 'spent', x.spent,
                                               'deposited', x.deposited, 'gap', x.gap) order by x.d)
                  filter (where x.takings <> 0 or x.spent <> 0 or x.deposited <> 0), '[]'::jsonb)
    into v_take, v_spent, v_dep, v_ev
    from (select r2.*, sum(r2.takings - r2.spent - r2.deposited) over (order by r2.d) as gap from rows r2) x;
  if v_take > 0 and (v_take - v_spent - v_dep) > greatest(20000, 0.2 * v_take) then
    v_flags := v_flags || jsonb_build_object(
      'key', 'cash_not_banked:' || p_statement, 'kind', 'cash_not_banked', 'severity', 3,
      'title', 'Cash taken that didn''t reach the bank',
      'amount', round(v_take - v_spent - v_dep, 2), 'date', v_s.period_to,
      'summary', jsonb_build_object('takings', v_take, 'spent', v_spent, 'deposited', v_dep),
      'evidence', v_ev);
  end if;

  -- 3a. The same supplier paid the same amount twice within 10 days.
  for r in
    select g1.source_id a_id, g2.source_id b_id, g1.entry_date a_date, g2.entry_date b_date, -g1.amount amt,
           coalesce(nullif(trim(su.company_store), ''), nullif(trim(coalesce(su.first_name, '') || ' ' || coalesce(su.last_name, '')), ''), 'A supplier') supplier,
           po1.doc_no a_doc, po2.doc_no b_doc, pp1.reference a_ref, pp2.reference b_ref
      from money_ledger g1
      join purchase_payments pp1 on g1.source_table = 'purchase_payments' and pp1.id = g1.source_id
      join purchase_orders po1 on po1.id = pp1.purchase_order_id and not po1.voided
      join money_ledger g2 on g2.tenant_id = g1.tenant_id and g2.account_id = g1.account_id
                          and g2.source_table = 'purchase_payments' and g2.category = 'supplier_payment'
                          and abs(g2.amount - g1.amount) < 0.005
                          and (g2.entry_date, g2.source_id::text) > (g1.entry_date, g1.source_id::text)
                          and g2.entry_date - g1.entry_date <= 10
      join purchase_payments pp2 on pp2.id = g2.source_id
      join purchase_orders po2 on po2.id = pp2.purchase_order_id and not po2.voided
      left join suppliers su on su.id = po1.supplier_id
     where g1.tenant_id = v_tenant and g1.account_id = v_s.account_id and g1.category = 'supplier_payment'
       and po1.supplier_id is not null and po1.supplier_id = po2.supplier_id
       and g1.amount <= -1000
       and g2.entry_date between v_s.period_from and v_s.period_to
  loop
    v_flags := v_flags || jsonb_build_object(
      'key', 'paid_twice:' || r.a_id || ':' || r.b_id, 'kind', 'paid_twice', 'severity', 2,
      'title', format('%s may have been paid twice', r.supplier),
      'amount', r.amt, 'date', r.b_date,
      'evidence', jsonb_build_array(
        jsonb_build_object('date', r.a_date, 'amount', r.amt, 'what', 'Payment for ' || coalesce(r.a_doc, 'a purchase'), 'reference', r.a_ref),
        jsonb_build_object('date', r.b_date, 'amount', r.amt, 'what', 'Payment for ' || coalesce(r.b_doc, 'a purchase'), 'reference', r.b_ref)));
  end loop;

  -- 3b. Two bank debits, same amount, same narration, within 10 days
  -- (not bank charges, and not already two recorded supplier payments).
  for r in
    select l1.id a_id, l2.id b_id, l1.line_date a_date, l2.line_date b_date, -l1.amount amt,
           l1.description a_desc, l2.description b_desc
      from bank_statement_lines l1
      join bank_statement_lines l2 on l2.account_id = l1.account_id and l2.id <> l1.id
                                  and abs(l2.amount - l1.amount) < 0.005
                                  and (l2.line_date, l2.id::text) > (l1.line_date, l1.id::text)
                                  and l2.line_date - l1.line_date <= 10
     where l1.tenant_id = v_tenant and l1.account_id = v_s.account_id and l1.amount <= -1000
       and l2.statement_id = p_statement
       and length(regexp_replace(lower(coalesce(l1.description, '')), '[^a-z]', '', 'g')) >= 6
       and left(regexp_replace(lower(coalesce(l1.description, '')), '[^a-z]', '', 'g'), 14)
         = left(regexp_replace(lower(coalesce(l2.description, '')), '[^a-z]', '', 'g'), 14)
       and coalesce(l1.description, '') !~* '(sms|charge|fee|vat|stamp ?duty|maintenance|commission|levy|interest)'
       and not (coalesce(l1.match_table, '') = 'purchase_payments' and coalesce(l2.match_table, '') = 'purchase_payments')
  loop
    v_flags := v_flags || jsonb_build_object(
      'key', 'paid_twice:' || r.a_id || ':' || r.b_id, 'kind', 'paid_twice', 'severity', 2,
      'title', 'The same payment went out twice',
      'amount', r.amt, 'date', r.b_date,
      'evidence', jsonb_build_array(
        jsonb_build_object('date', r.a_date, 'amount', r.amt, 'what', r.a_desc),
        jsonb_build_object('date', r.b_date, 'amount', r.amt, 'what', r.b_desc)));
  end loop;

  -- 4. Debits that look personal and weren't recorded as owner drawings.
  for r in
    select l.id, l.line_date, -l.amount amt, l.description, l.status,
           public.bank_personal_kind(l.description, l.amount) as looks_like,
           l.match_table
      from bank_statement_lines l
     where l.statement_id = p_statement and l.amount < 0
       and public.bank_personal_kind(l.description, l.amount) is not null
       and not (l.status = 'matched' and l.match_table = 'money_entries'
                and exists (select 1 from money_entries me where me.id = l.match_id and me.kind = 'owner_out'))
  loop
    v_flags := v_flags || jsonb_build_object(
      'key', 'personal_spend:' || r.id, 'kind', 'personal_spend', 'severity', 1,
      'title', format('Looks like %s', r.looks_like),
      'amount', r.amt, 'date', r.line_date, 'line_id', r.id,
      'evidence', jsonb_build_array(jsonb_build_object(
        'date', r.line_date, 'amount', r.amt, 'what', r.description,
        'recorded_as', case when r.status <> 'matched' then 'Not recorded'
                            when r.match_table = 'expenses' then 'A business expense'
                            else 'Something else' end)));
  end loop;

  -- What the owner decided, and any explanation already written.
  return coalesce((
    select jsonb_agg(f || jsonb_build_object(
             'status', coalesce(n.status, 'open'),
             'hash', md5((f->'evidence')::text),
             'explanation', case when n.evidence_hash = md5((f->'evidence')::text) then n.explanation end,
             'resolved_by', case when n.status = 'fine' then coalesce(pr.full_name, 'A team member') end,
             'resolved_at', case when n.status = 'fine' then n.resolved_at end)
           order by coalesce(n.status, 'open') = 'fine', (f->>'severity')::int desc, (f->>'amount')::numeric desc)
      from jsonb_array_elements(v_flags) f
      left join bank_flag_notes n on n.tenant_id = v_tenant and n.flag_key = f->>'key'
      left join profiles pr on pr.id = n.resolved_by), '[]'::jsonb);
end $$;
grant execute on function public.bank_check_flags(uuid) to authenticated;

-- "This is fine" / "look again".
create or replace function public.bank_flag_set(p_statement uuid, p_key text, p_status text)
returns void language plpgsql security definer set search_path = public as $$
declare v_tenant uuid := public.bank_check_access();
begin
  if p_status not in ('open', 'fine') then raise exception 'Unknown status.'; end if;
  if length(coalesce(p_key, '')) not between 1 and 200 then raise exception 'Unknown problem.'; end if;
  if not exists (select 1 from bank_statements where id = p_statement and tenant_id = v_tenant) then
    raise exception 'Statement not found.';
  end if;
  insert into bank_flag_notes (tenant_id, flag_key, statement_id, status, resolved_by, resolved_at)
  values (v_tenant, p_key, p_statement, p_status, auth.uid(), now())
  on conflict (tenant_id, flag_key) do update
    set status = excluded.status, resolved_by = excluded.resolved_by, resolved_at = excluded.resolved_at;
  perform public.log_audit('bank_flag', 'bank_flag_notes', p_key, jsonb_build_object('status', p_status));
end $$;
grant execute on function public.bank_flag_set(uuid, text, text) to authenticated;

-- Called only by the bank-explain edge function, with the service key,
-- after it has re-read the flag through bank_check_flags as the signed-in
-- user (so their role, plan and tenant were already checked). Nobody can
-- call it from the app: otherwise anyone with the accounts role could
-- write their own "explanation" and have it shown as ProfixBook's.
create or replace function public.bank_flag_save_explanation(p_statement uuid, p_key text, p_hash text, p_text text)
returns void language plpgsql security definer set search_path = public as $$
declare v_tenant uuid;
begin
  if p_text is null or length(trim(p_text)) = 0 then return; end if;
  if coalesce(p_hash, '') !~ '^[0-9a-f]{32}$' then raise exception 'Bad evidence hash.'; end if;
  select tenant_id into v_tenant from bank_statements where id = p_statement;
  if v_tenant is null then raise exception 'Statement not found.'; end if;
  insert into bank_flag_notes (tenant_id, flag_key, statement_id, explanation, evidence_hash, explained_at)
  values (v_tenant, left(p_key, 200), p_statement, left(p_text, 1500), p_hash, now())
  on conflict (tenant_id, flag_key) do update
    set explanation = excluded.explanation, evidence_hash = excluded.evidence_hash, explained_at = excluded.explained_at;
end $$;
revoke all on function public.bank_flag_save_explanation(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.bank_flag_save_explanation(uuid, text, text, text) to service_role;
