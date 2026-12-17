-- ============================================================
-- ProfixBook: the till shows the bank accounts a transfer can go into
--
-- The owner adds bank and wallet accounts under Bank & Cash (0061), but
-- the till never used them, and a cashier could not even read them
-- (money_accounts is admin/accounts only, because it carries balances).
-- So every transfer at the till landed in the main account, and the
-- cashier had no account number to give the customer.
--
-- 1. till_transfer_accounts(): the business's active bank and wallet
--    accounts (name, bank, account number only, never balances), for
--    anyone on the team. Provider wallets are left out: those are the
--    confirmed "Pay by transfer" flow, shown separately.
-- 2. set_sale_transfer_account(): after a sale is saved, files its
--    transfer payments under the account the customer paid into. The
--    money_sync trigger then moves them in Bank & Cash.
--
-- Run AFTER 0001-0073.
-- ============================================================

create or replace function public.till_transfer_accounts()
returns table (id uuid, name text, kind text, bank_name text, account_number text, is_default boolean)
language sql stable security definer set search_path = public as $$
  select a.id, a.name, a.kind, a.bank_name, a.account_number, a.is_default
    from money_accounts a
   where a.tenant_id = public.current_tenant_id()
     and a.is_active
     and a.kind in ('bank', 'wallet')
     and a.provider is null
   order by a.is_default desc, a.kind, a.name
$$;

create or replace function public.set_sale_transfer_account(p_sale uuid, p_account uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_tenant uuid := public.current_tenant_id();
  v_sale   record;
begin
  if p_sale is null or p_account is null then return; end if;
  select id, tenant_id, created_by into v_sale from sales_orders where id = p_sale;
  if v_sale.id is null or v_sale.tenant_id is distinct from v_tenant then
    raise exception 'Sale not found.' using errcode = 'P0001';
  end if;
  -- Whoever rang the sale up, or the owner / accounts.
  if v_sale.created_by is distinct from auth.uid() and not public.has_role('admin', 'accounts') then
    raise exception 'Only the person who made this sale can say where the transfer went.' using errcode = 'P0001';
  end if;
  if not exists (select 1 from money_accounts a
                  where a.id = p_account and a.tenant_id = v_tenant and a.is_active
                    and a.kind in ('bank', 'wallet') and a.provider is null) then
    raise exception 'That account is not one of this business''s bank accounts.' using errcode = 'P0001';
  end if;

  update sale_payments sp
     set money_account_id = p_account
    from payment_types pt
   where sp.sales_order_id = p_sale
     and pt.id = sp.payment_type_id
     and (pt.method_group = 'transfer' or pt.name ~* 'transfer')
     and sp.incoming_payment_id is null;
end $$;

revoke execute on function public.till_transfer_accounts()               from public, anon;
revoke execute on function public.set_sale_transfer_account(uuid, uuid)  from public, anon;
grant  execute on function public.till_transfer_accounts()               to authenticated;
grant  execute on function public.set_sale_transfer_account(uuid, uuid)  to authenticated;
