-- ============================================================
-- ProfixBook: products on purchase orders
--
-- A purchase order (order now, receive later, 0029) could only carry raw
-- materials: purchase_order_lines.material_id was not null. So a shop
-- that resells could not order goods ahead at all, and a manufacturer
-- could not order ready-made products to resell alongside what it makes.
--
-- This lets an order line carry either a material or a product
-- (finished good), never both, and teaches receiving to put a product on
-- the shelf the same way Buy Stock already does (0045):
--   - a new fg_batches layer at the order's branch, at the unit cost
--     paid, so FIFO costing and profit work unchanged;
--   - a purchase_items row pointing at that batch (qty_remaining 0 on
--     purchase_items, "still unsold" lives on the batch), so supplier
--     returns and void_purchase keep working as they do for Buy Stock;
--   - finished_goods.qty_balance and a PURCHASE stock movement.
--
-- Materials lines are completely unchanged, including bag/carton units.
-- Product lines are always in the product's own unit for now, same as
-- Buy Stock. create_purchase_order and receive_purchase_order are based
-- on their current bodies (0037 and 0030).
--
-- Run AFTER 0001-0066.
-- ============================================================

-- ------------------------------------------------------------
-- 1. A line is a material or a product
-- ------------------------------------------------------------
alter table purchase_order_lines alter column material_id drop not null;
alter table purchase_order_lines
  add column if not exists finished_good_id uuid references finished_goods(id) on delete restrict;

alter table purchase_order_lines drop constraint if exists po_line_one_item;
alter table purchase_order_lines add constraint po_line_one_item
  check ((material_id is null) <> (finished_good_id is null));

create index if not exists idx_po_lines_fg on purchase_order_lines (finished_good_id) where finished_good_id is not null;


-- ------------------------------------------------------------
-- 2. Placing an order (based on 0037's body)
-- ------------------------------------------------------------
create or replace function public.create_purchase_order(
  p_supplier uuid,
  p_lines    jsonb,          -- [{material_id | finished_good_id, qty, unit_cost}]
  p_expected date default null,
  p_branch   uuid default null
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_tenant uuid := public.current_tenant_id();
  v_branch uuid;
  v_po     uuid;
  v_line   jsonb;
  v_mat    uuid;
  v_fg     uuid;
  v_qty    numeric;
  v_cost   numeric;
begin
  if v_tenant is null then raise exception 'No tenant context'; end if;
  perform public.require_feature('purchase_orders', 'Ordering stock before it arrives');
  v_branch := public.resolve_branch(p_branch);

  if p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then
    raise exception 'A purchase order needs at least one line.';
  end if;
  perform public.assert_same_tenant('suppliers', p_supplier);

  insert into purchase_orders(tenant_id, branch_id, supplier_id, purchase_date, doc_no, status, expected_date, ordered_at, created_by)
  values (v_tenant, v_branch, p_supplier, current_date, public.next_doc_no(v_tenant, 'PO'), 'ordered', p_expected, now(), auth.uid())
  returning id into v_po;

  for v_line in select * from jsonb_array_elements(p_lines)
  loop
    v_mat  := nullif(v_line->>'material_id', '')::uuid;
    v_fg   := nullif(v_line->>'finished_good_id', '')::uuid;
    v_qty  := (v_line->>'qty')::numeric;
    v_cost := (v_line->>'unit_cost')::numeric;
    if (v_mat is null) = (v_fg is null) then
      raise exception 'Every order line needs a material or a product, not both.';
    end if;
    if v_qty is null or v_qty <= 0 then raise exception 'Every line needs a quantity above zero.'; end if;
    if v_cost is null or v_cost < 0 then raise exception 'Cost can''t be negative.'; end if;
    if v_mat is not null then
      perform public.assert_same_tenant('materials', v_mat);
    else
      perform public.assert_same_tenant('finished_goods', v_fg);
    end if;

    insert into purchase_order_lines(tenant_id, purchase_order_id, material_id, finished_good_id, qty_ordered, unit_cost)
    values (v_tenant, v_po, v_mat, v_fg, v_qty, v_cost);
  end loop;

  return v_po;
end $$;


-- ------------------------------------------------------------
-- 3. Receiving (based on 0030's body)
-- ------------------------------------------------------------
create or replace function public.receive_purchase_order(
  p_po    uuid,
  p_lines jsonb,     -- [{line_id, qty, unit_cost?, supplier_batch_no?, expiry_date?, uom_id?, uom_qty?}]
  p_date  date default null
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_tenant   uuid := public.current_tenant_id();
  v_po_row   record;
  v_gr       uuid;
  v_doc_no   text;
  v_line     jsonb;
  v_pol      record;
  v_qty      numeric;
  v_cost     numeric;
  v_amount   numeric;
  v_received numeric := 0;
  v_fully    boolean;
  v_uom_id     uuid;   -- Phase 6c (materials only)
  v_uom_qty    numeric;
  v_uom_factor numeric;
  v_fg_price   numeric;
  v_fg_batch   uuid;
begin
  if v_tenant is null then raise exception 'No tenant context'; end if;
  if not public.has_role('admin', 'inventory') then
    raise exception 'Your role is not allowed to receive a purchase order.' using errcode = 'insufficient_privilege';
  end if;
  if not public.tenant_is_live() then
    raise exception 'This account is suspended or its plan has expired — receiving is read-only until billing is sorted out.';
  end if;

  select * into v_po_row from purchase_orders where id = p_po and tenant_id = v_tenant for update;
  if not found then raise exception 'Purchase order not found.'; end if;
  if v_po_row.status not in ('ordered', 'partial') then
    raise exception 'This purchase order is % — there''s nothing left to receive.', v_po_row.status;
  end if;
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then
    raise exception 'Receiving needs at least one line.';
  end if;

  v_doc_no := public.next_doc_no(v_tenant, 'GRN');
  insert into goods_receipts(tenant_id, branch_id, purchase_order_id, doc_no, received_at, received_by)
  values (v_tenant, v_po_row.branch_id, p_po, v_doc_no, coalesce(p_date::timestamptz, now()), auth.uid())
  returning id into v_gr;

  for v_line in select * from jsonb_array_elements(p_lines)
  loop
    select * into v_pol from purchase_order_lines
     where id = (v_line->>'line_id')::uuid and purchase_order_id = p_po and tenant_id = v_tenant
     for update;
    if not found then raise exception 'That line does not belong to this purchase order.'; end if;

    v_qty := (v_line->>'qty')::numeric;
    if v_qty is null or v_qty <= 0 then raise exception 'Every received line needs a quantity above zero.'; end if;

    v_uom_id := nullif(v_line->>'uom_id', '')::uuid;
    if v_uom_id is not null then
      if v_pol.material_id is null then
        raise exception 'Products are received in their own unit.';
      end if;
      v_uom_qty := (v_line->>'uom_qty')::numeric;
      if v_uom_qty is null or v_uom_qty <= 0 then
        raise exception 'The unit quantity has to be more than zero.';
      end if;
      v_uom_factor := public.resolve_uom_factor('material', v_pol.material_id, v_uom_id);
      if v_uom_factor is null then
        raise exception 'That unit doesn''t belong to this material.';
      end if;
      v_qty := v_uom_qty * v_uom_factor;
    else
      v_uom_qty := null;
      v_uom_factor := null;
    end if;

    if v_qty > (v_pol.qty_ordered - v_pol.qty_received) then
      raise exception 'Only % still expected on this line — % was ordered, % already received.',
        v_pol.qty_ordered - v_pol.qty_received, v_pol.qty_ordered, v_pol.qty_received;
    end if;
    v_cost := coalesce((v_line->>'unit_cost')::numeric, v_pol.unit_cost);
    if v_cost < 0 then raise exception 'Cost can''t be negative.'; end if;
    v_amount   := v_qty * v_cost;
    v_received := v_received + v_amount;

    update purchase_order_lines set qty_received = qty_received + v_qty where id = v_pol.id;

    if v_pol.material_id is not null then
      insert into purchase_items(tenant_id, purchase_order_id, material_id, qty, qty_remaining, cost_price, amount,
                                 branch_id, origin, supplier_batch_no, expiry_date, goods_receipt_id, po_line_id,
                                 uom_id, uom_qty, uom_factor)
      values (v_tenant, p_po, v_pol.material_id, v_qty, v_qty, v_cost, v_amount, v_po_row.branch_id, 'purchase',
              nullif(trim(v_line->>'supplier_batch_no'), ''), nullif(v_line->>'expiry_date', '')::date, v_gr, v_pol.id,
              v_uom_id, v_uom_qty, v_uom_factor);

      update materials set qty_balance = qty_balance + v_qty where id = v_pol.material_id and tenant_id = v_tenant;

      insert into stock_movements(tenant_id, branch_id, product_kind, product_id, movement_type, quantity, reference_id, user_id)
      values (v_tenant, v_po_row.branch_id, 'material', v_pol.material_id, 'PURCHASE', v_qty, v_gr, auth.uid());
    else
      -- A product goes on the shelf exactly as Buy Stock puts it there (0045).
      select selling_price into v_fg_price from finished_goods where id = v_pol.finished_good_id and tenant_id = v_tenant;

      insert into fg_batches(tenant_id, finished_good_id, qty, qty_remaining, unit_cost, selling_price,
                             branch_id, origin, batch_no, expiry_date)
      values (v_tenant, v_pol.finished_good_id, v_qty, v_qty, v_cost, coalesce(v_fg_price, 0),
              v_po_row.branch_id, 'purchase',
              nullif(trim(v_line->>'supplier_batch_no'), ''), nullif(v_line->>'expiry_date', '')::date)
      returning id into v_fg_batch;

      insert into purchase_items(tenant_id, purchase_order_id, finished_good_id, fg_batch_id, qty, qty_remaining,
                                 cost_price, amount, branch_id, origin, supplier_batch_no, expiry_date,
                                 goods_receipt_id, po_line_id)
      values (v_tenant, p_po, v_pol.finished_good_id, v_fg_batch, v_qty, 0, v_cost, v_amount, v_po_row.branch_id, 'purchase',
              nullif(trim(v_line->>'supplier_batch_no'), ''), nullif(v_line->>'expiry_date', '')::date,
              v_gr, v_pol.id);

      update finished_goods set qty_balance = qty_balance + v_qty
       where id = v_pol.finished_good_id and tenant_id = v_tenant;

      insert into stock_movements(tenant_id, branch_id, product_kind, product_id, movement_type, quantity, reference_id, user_id)
      values (v_tenant, v_po_row.branch_id, 'finished_good', v_pol.finished_good_id, 'PURCHASE', v_qty, v_gr, auth.uid());
    end if;
  end loop;

  select not exists (
    select 1 from purchase_order_lines where purchase_order_id = p_po and qty_received < qty_ordered
  ) into v_fully;

  update purchase_orders
     set status = case when v_fully then 'received' else 'partial' end,
         total_amount = total_amount + v_received,
         balance = balance + v_received
   where id = p_po;

  if v_fully and v_po_row.ordered_at is not null then
    update suppliers set lead_time_days = greatest(0, extract(day from (now() - v_po_row.ordered_at))::int)
     where id = v_po_row.supplier_id and tenant_id = v_tenant;
  end if;

  perform public.log_audit('goods_received', 'purchase_orders', p_po::text,
    jsonb_build_object('grn', v_doc_no, 'value', v_received));

  return v_gr;
end $$;
