import { supabase } from './supabase';
import { reportServerError } from './errorReport';
import type { SalePayment } from './paidBy';

// ============================================================
// Typed data-access layer. Every page talks to the backend
// through these functions — never to supabase directly.
// Reads use the auto-generated REST API (RLS-protected).
// Writes that touch stock/costing go through RPC engine fns.
// ============================================================

// ---------- Shared types (match Supabase schema) ----------
export interface Customer {
  id: string; first_name: string | null; last_name: string | null;
  company_store: string | null; address: string | null; phone: string | null;
  email: string | null; customer_type_id: string | null; last_reminded_at: string | null;
  // Days they have to pay; empty = the business default (migration 0062).
  payment_terms_days?: number | null;
  // Earned from returns, spent on a later sale (migration 0023).
  credit_balance?: number;
  // Overrides their customer type's price list (migration 0025).
  price_list_id?: string | null;
  // Custom fields (migration 0032). Optional so screens keep working
  // against a database that hasn't run it yet.
  custom_fields?: Record<string, any>;
  // E-invoicing (NRS) readiness (migration 0035, Phase 7c).
  tin?: string | null;
  customer_kind?: 'b2b' | 'b2c';
}
// customer_types with its price list, for resolving a sale's price
// (migration 0025) — lookups.customerTypes() stays the plain id/name form
// the rest of the app already uses.
export interface CustomerType extends Lookup {
  price_list_id?: string | null;
}
export interface Supplier {
  id: string; first_name: string | null; last_name: string | null;
  company_store: string | null; address: string | null; email: string | null; phone: string | null;
  custom_fields?: Record<string, any>;
  // Where you send their money (migration 0053). Optional until it runs.
  bank_name?: string | null; account_name?: string | null; account_number?: string | null;
  payment_terms_days?: number | null;
}
export interface Material {
  id: string; name: string; unit: string | null; type_of_material: string;
  qty_balance: number; min_stock_level: number; barcode: string | null;
  // Record the supplier's batch number and expiry on purchases (0022).
  track_batches?: boolean;
  custom_fields?: Record<string, any>;
}
export interface FinishedGood {
  id: string; name: string; unit: string | null; qty_balance: number;
  min_stock_level: number; default_markup: number; selling_price: number; barcode: string | null;
  // Batch and expiry settings (migration 0022). Optional so screens keep
  // working against a database that hasn't run it yet.
  track_batches?: boolean;
  shelf_life_days?: number | null;
  pick_rule?: 'fifo' | 'fefo';
  batch_prefix?: string | null;
  nafdac_no?: string | null;
  custom_fields?: Record<string, any>;
  // E-invoicing (NRS) readiness (migration 0035, Phase 7c).
  tax_category?: string | null;
  classification_code?: string | null;
  // Product group and till button (0077).
  group_id?: string | null;
  till_button?: boolean;
}
export interface SalesOrder {
  id: string; transaction_date: string; customer_id: string | null;
  // Server-issued invoice number (0021), e.g. INV-000123.
  doc_no?: string | null;
  total_amount: number; amount_paid: number; balance: number; cogs: number;
  gross_profit: number; payment_status: string; reference: string | null;
  notes: string | null; created_at: string; voided: boolean;
  subtotal: number; vat_amount: number; vat_rate: number;
  branch_id: string | null;
  // When it should be paid, and what was owed before ProfixBook (0062).
  due_date?: string | null; opening_amount?: number;
  // Cumulative return adjustment (0023). total_amount/gross_profit stay as
  // invoiced; these two track what's been given back since.
  returned_total?: number; returned_profit?: number;
  // Set only after the fact, via customFields.set('sale', ...) — create_sale
  // has no way to supply these at creation time (migration 0032).
  custom_fields?: Record<string, any>;
}
export type PurchaseOrderStatus = 'draft' | 'ordered' | 'partial' | 'received' | 'cancelled';
export interface PurchaseOrder {
  id: string; purchase_date: string; supplier_id: string | null;
  total_amount: number; total_paid: number; balance: number;
  payment_status: string; processed: boolean; voided: boolean;
  branch_id: string | null;
  // Balance can go negative once returned_total exceeds it: the supplier
  // owes YOU (migration 0023).
  returned_total?: number;
  // Supplier VAT on top of the goods (migration 0060).
  vat_amount?: number;
  due_date?: string | null; opening_amount?: number;
  // Ordered before received (migration 0029). Optional so a screen still
  // works against a database that hasn't run it — every purchase defaults
  // to 'received' either way, matching the immediate-receipt "Quick
  // purchase" path that's always existed.
  doc_no?: string | null;
  status?: PurchaseOrderStatus;
  expected_date?: string | null;
  ordered_at?: string | null;
}
export interface PurchaseOrderLine {
  id: string; purchase_order_id: string;
  // Exactly one of these (migration 0067): a raw material or a product.
  material_id: string | null; finished_good_id: string | null;
  qty_ordered: number; qty_received: number; unit_cost: number;
}
export interface GoodsReceipt {
  id: string; branch_id: string; purchase_order_id: string; doc_no: string | null;
  received_at: string; received_by: string | null; note: string | null;
}
export interface ProductionRun {
  id: string; production_date: string; finished_good_id: string;
  expenses: number; material_cost: number; total_cost: number;
  unit_cost: number; qty_produced: number; voided: boolean;
  branch_id: string | null;
  batch_no?: string | null; expiry_date?: string | null;
}
export interface Expense {
  id: string; expense_date: string; expense_type_id: string | null;
  description: string | null; amount: number; payment_type_id: string | null;
  branch_id: string | null;
  // Migration 0060: voided instead of deleted; VAT included in amount that
  // can be claimed back; where an automatic expense came from.
  voided?: boolean; voided_at?: string | null;
  vat_amount?: number;
  source?: 'till_pay_out' | 'payment_fee' | 'recurring' | null;
  // Which money account paid it; otherwise worked out from the payment method (0061).
  money_account_id?: string | null;
}
export interface StockMovement {
  id: number; product_kind: string; product_id: string; movement_type: string;
  branch_id: string | null;
  quantity: number; created_at: string;
}
export interface Lookup { id: string; name: string; }

// ---------- helpers ----------
// What the server said, as a plain Error. A refusal the engine wrote for the
// cashier ("Only 4 left") is normal; anything else is a fault in the app and
// is reported to the platform owner.
function dbError(error: { message: string; code?: string }): Error {
  reportServerError(error);
  return new Error(error.message);
}
// Await a supabase query builder (a thenable) and return a real Promise<T>.
async function run<T>(builder: PromiseLike<{ data: T | null; error: any }>): Promise<T> {
  const res = await builder;
  if (res.error) throw dbError(res.error);
  return res.data as T;
}
// PostgREST caps a single response at a fixed row count (1000 by default) and
// returns 200 for the truncated page — so an unpaged select silently shrinks
// once a tenant grows, and a P&L just quietly reports a smaller number. Every
// unbounded read goes through this instead: it walks .range() windows until a
// page comes back empty, advancing by however many rows actually arrived, so
// it stays correct whatever the server's cap is set to.
const PAGE_SIZE = 1000;
const MAX_ROWS = 100_000; // runaway guard; a tenant this size needs server-side aggregation

async function runAll<T>(
  page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: any }>
): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; ) {
    const res = await page(from, from + PAGE_SIZE - 1);
    if (res.error) throw dbError(res.error);
    const batch = res.data ?? [];
    out.push(...batch);
    if (batch.length === 0 || out.length >= MAX_ROWS) return out;
    from += batch.length;
  }
}

// Await an RPC that returns a value.
async function rpc<T>(name: string, args?: Record<string, any>): Promise<T> {
  const res = await supabase.rpc(name, args);
  if (res.error) throw dbError(res.error);
  return res.data as T;
}
// Await an RPC/void write.
// A manager's PIN is checked first, on its own (0055), so every wrong try
// is recorded and five in a row lock the person asking out for a while.
// The action that follows only accepts a PIN that passed this check.
async function approvalArgs(approval?: { userId: string; pin: string } | null): Promise<Record<string, any>> {
  if (!approval) return {};
  const ok = await rpc<boolean>('check_approval_pin', { p_approver: approval.userId, p_pin: approval.pin });
  if (!ok) throw new Error('That PIN isn’t right. Check it and try again.');
  return { p_approval: { user_id: approval.userId, pin: approval.pin } };
}

// The "send once" functions came with migration 0075; before it has run, the
// original ones are used.
const notInstalled = (e: { code?: string; message: string }) =>
  e.code === 'PGRST202' || /could not find the function/i.test(e.message);
async function saleOnce(ref: string | undefined, fn: 'create_sale' | 'create_sale_split', args: Record<string, any>): Promise<string> {
  if (ref) {
    const res = await supabase.rpc('save_sale_once', { p_ref: ref, p_args: args });
    if (!res.error) return res.data as string;
    if (!notInstalled(res.error)) throw dbError(res.error);
  }
  return rpc<string>(fn, args);
}

async function rpcVoid(name: string, args?: Record<string, any>): Promise<void> {
  const res = await supabase.rpc(name, args);
  if (res.error) throw dbError(res.error);
}
async function del(builder: PromiseLike<{ error: any }>): Promise<void> {
  const res = await builder;
  if (res.error) throw dbError(res.error);
}

// ============================================================
// LOOKUPS
// ============================================================
export const lookups = {
  paymentTypes: () => run<Lookup[]>(supabase.from('payment_types').select('id,name').order('name')),
  customerTypes: () => run<Lookup[]>(supabase.from('customer_types').select('id,name').order('name')),
  expenseTypes: () => run<Lookup[]>(supabase.from('expense_types').select('id,name').order('name')),
};

// ============================================================
// PRICE LISTS, QUANTITY BREAKS & DISCOUNT LIMITS (migration 0025)
//
// A price is resolved in this order: the customer's own list, then their
// customer type's list, then the company's default list, then the
// product's plain selling price. create_sale (server) is the only place
// this is actually enforced; the frontend just previews it from the same
// tables so POS/Sales can show a live price as a cart is built.
// ============================================================
export interface PriceList { id: string; name: string; is_default: boolean; is_active: boolean; }
export interface PriceListItem { id: string; price_list_id: string; finished_good_id: string; min_qty: number; price: number; }
export interface DiscountLine { reason: string; line_count: number; qty: number; discount_value: number; }

export const pricing = {
  lists: () => run<PriceList[]>(supabase.from('price_lists').select('*').order('name')),
  createList: (name: string) => run<PriceList>(supabase.from('price_lists').insert({ name: name.trim() }).select().single()),
  renameList: (id: string, name: string) => del(supabase.from('price_lists').update({ name: name.trim() }).eq('id', id)),
  // Only one list may be the default; clear the old one first.
  setDefault: async (id: string) => {
    await del(supabase.from('price_lists').update({ is_default: false }).eq('is_default', true));
    await del(supabase.from('price_lists').update({ is_default: true }).eq('id', id));
  },
  setActive: (id: string, is_active: boolean) => del(supabase.from('price_lists').update({ is_active }).eq('id', id)),
  removeList: (id: string) => del(supabase.from('price_lists').delete().eq('id', id)),
  // Every price for every list — small enough per tenant to load in one
  // go, and POS/Sales need instant, no-round-trip repricing as a cart
  // is built.
  allItems: () => run<PriceListItem[]>(supabase.from('price_list_items').select('*')),
  // A flat price per product for one list (min_qty 1). Quantity breaks
  // beyond that live in the database (0025) but aren't editable here yet.
  setPrice: (priceListId: string, finishedGoodId: string, price: number) =>
    del(supabase.from('price_list_items').upsert(
      { price_list_id: priceListId, finished_good_id: finishedGoodId, min_qty: 1, price },
      { onConflict: 'price_list_id,finished_good_id,min_qty' },
    )),
  clearPrice: (priceListId: string, finishedGoodId: string) =>
    del(supabase.from('price_list_items').delete().eq('price_list_id', priceListId).eq('finished_good_id', finishedGoodId).eq('min_qty', 1)),

  customerTypes: () => run<CustomerType[]>(supabase.from('customer_types').select('id, name, price_list_id').order('name')),
  setCustomerTypeList: (id: string, priceListId: string | null) =>
    del(supabase.from('customer_types').update({ price_list_id: priceListId }).eq('id', id)),

  discountReport: (from?: string, to?: string, branchId?: string | null) =>
    rpc<DiscountLine[]>('report_discounts', { p_from: from || null, p_to: to || null, ...(branchId ? { p_branch: branchId } : {}) }),

  hasApprovalPin: () => rpc<boolean>('has_approval_pin'),
  setApprovalPin: (pin: string) => rpcVoid('set_approval_pin', { p_pin: pin }),
};

// ============================================================
// CUSTOMERS
// ============================================================
export const customers = {
  list: () => runAll<Customer>((f, t) => supabase.from('customers').select('*').order('created_at', { ascending: false }).range(f, t)),
  create: (c: Partial<Customer>) => run<Customer>(supabase.from('customers').insert(c).select().single()),
  update: (id: string, c: Partial<Customer>) => run<Customer>(supabase.from('customers').update(c).eq('id', id).select().single()),
  remove: (id: string) => del(supabase.from('customers').delete().eq('id', id)),
  markReminded: (id: string) => del(supabase.from('customers').update({ last_reminded_at: new Date().toISOString() }).eq('id', id)),
};

// ============================================================
// SUPPLIERS
// ============================================================
export const suppliers = {
  list: () => runAll<Supplier>((f, t) => supabase.from('suppliers').select('*').order('created_at', { ascending: false }).range(f, t)),
  create: (s: Partial<Supplier>) => run<Supplier>(supabase.from('suppliers').insert(s).select().single()),
  update: (id: string, s: Partial<Supplier>) => run<Supplier>(supabase.from('suppliers').update(s).eq('id', id).select().single()),
  remove: (id: string) => del(supabase.from('suppliers').delete().eq('id', id)),
};

// ============================================================
// MATERIALS (raw + packaging)
// ============================================================
export const materials = {
  list: () => runAll<Material>((f, t) => supabase.from('materials').select('*').order('name').range(f, t)),
  create: (m: Partial<Material>) => run<Material>(supabase.from('materials').insert(m).select().single()),
  update: (id: string, m: Partial<Material>) => run<Material>(supabase.from('materials').update(m).eq('id', id).select().single()),
  remove: (id: string) => del(supabase.from('materials').delete().eq('id', id)),
  setMinLevel: (id: string, min_stock_level: number) => del(supabase.from('materials').update({ min_stock_level }).eq('id', id)),
  findByBarcode: async (code: string): Promise<Material | null> => {
    const r = await supabase.from('materials').select('*').eq('barcode', code).maybeSingle();
    if (r.error) throw new Error(r.error.message);
    return r.data as Material | null;
  },
};

// ============================================================
// FINISHED GOODS
// ============================================================
export const finishedGoods = {
  list: () => runAll<FinishedGood>((f, t) => supabase.from('finished_goods').select('*').order('name').range(f, t)),
  create: (g: Partial<FinishedGood>) => run<FinishedGood>(supabase.from('finished_goods').insert(g).select().single()),
  update: (id: string, g: Partial<FinishedGood>) => run<FinishedGood>(supabase.from('finished_goods').update(g).eq('id', id).select().single()),
  remove: (id: string) => del(supabase.from('finished_goods').delete().eq('id', id)),
  setMinLevel: (id: string, min_stock_level: number) => del(supabase.from('finished_goods').update({ min_stock_level }).eq('id', id)),
  findByBarcode: async (code: string): Promise<FinishedGood | null> => {
    const r = await supabase.from('finished_goods').select('*').eq('barcode', code).maybeSingle();
    if (r.error) throw new Error(r.error.message);
    return r.data as FinishedGood | null;
  },
};

// ============================================================
// PRODUCT GROUPS AND STOCK COUNT (0077)
// ============================================================
export interface ProductGroup { id: string; name: string }
export const productGroups = {
  // An older database simply has none.
  list: async (): Promise<ProductGroup[]> => {
    const r = await supabase.from('product_groups').select('id, name').order('name');
    return r.error ? [] : (r.data ?? []) as ProductGroup[];
  },
  create: (name: string) => run<ProductGroup>(supabase.from('product_groups').insert({ name: name.trim() }).select('id, name').single()),
  rename: (id: string, name: string) => del(supabase.from('product_groups').update({ name: name.trim() }).eq('id', id)),
  remove: (id: string) => del(supabase.from('product_groups').delete().eq('id', id)),
  assign: (productIds: string[], groupId: string | null) => rpc<number>('set_product_group', { p_products: productIds, p_group: groupId }),
};

export type CountKind = 'finished_good' | 'material';
export type CountStatus = 'open' | 'review' | 'done' | 'cancelled';
export interface CountLine {
  product_id: string; name: string; unit: string | null; counted: number; counted_at: string; counted_by: string | null;
  // Only the owner and accounts are sent these.
  expected?: number; unit_cost?: number; applied?: number | null;
}
export interface StockCountView {
  id: string; doc_no: string; kind: CountKind; status: CountStatus; group_id: string | null; group_name: string | null;
  branch_id: string; branch_name: string; started_at: string; submitted_at: string | null; closed_at: string | null;
  started_by: string | null; submitted_by: string | null; closed_by: string | null; mine: boolean; sees_expected: boolean; lines: CountLine[];
}
export interface StockCountRow {
  id: string; doc_no: string; kind: CountKind; status: CountStatus; group_name: string | null; branch_name: string; started_by: string | null;
  started_at: string; closed_at: string | null; items: number; short_value: number | null; over_value: number | null;
}
export const stockCounts = {
  list: () => rpc<StockCountRow[]>('stock_counts_list'),
  view: (id: string) => rpc<StockCountView>('stock_count_view', { p_count: id }),
  start: (kind: CountKind, groupId: string | null, branchId: string | null) =>
    rpc<string>('stock_count_start', { p_kind: kind, p_group: groupId, p_branch: branchId }),
  save: (id: string, productId: string, counted: number | null) => rpcVoid('stock_count_save', { p_count: id, p_product: productId, p_counted: counted }),
  submit: (id: string) => rpcVoid('stock_count_submit', { p_count: id }),
  reopen: (id: string) => rpcVoid('stock_count_reopen', { p_count: id }),
  cancel: (id: string) => rpcVoid('stock_count_cancel', { p_count: id }),
  finish: (id: string, skip: string[]) => rpc<{ corrected: number; short_value: number; over_value: number }>('stock_count_finish', { p_count: id, p_skip: skip }),
};

// ============================================================
// CUSTOMER DEPOSITS (0078)
// ============================================================
export interface DepositItem { finished_good_id: string; name: string; quantity: number; unit_price: number }
export interface Deposit {
  id: string; doc_no: string; customer_id: string; branch_id: string; items: DepositItem[]; subtotal: number; vat_rate: number; vat_amount: number;
  total: number; paid: number; collect_by: string | null; note: string | null; status: 'open' | 'collected' | 'cancelled';
  sale_id: string | null; created_by: string | null; created_at: string; closed_at: string | null; close_note: string | null;
}
export interface DepositPayment {
  id: string; deposit_id: string; amount: number; payment_type_id: string | null; reference: string | null; payment_date: string; created_by: string | null; created_at: string;
}
export const deposits = {
  list: () => runAll<Deposit>((f, t) => supabase.from('deposits').select('*').order('created_at', { ascending: false }).range(f, t)),
  payments: (id: string) => run<DepositPayment[]>(supabase.from('deposit_payments').select('*').eq('deposit_id', id).order('created_at')),
  create: async (p: {
    customerId: string; items: { finished_good_id: string; quantity: number; unit_price: number }[]; amount: number; paymentTypeId: string;
    reference?: string; collectBy?: string; note?: string; branchId?: string | null; approval?: { userId: string; pin: string } | null; ref: string;
  }) => rpc<string>('deposit_create', {
    p_customer: p.customerId, p_items: p.items, p_amount: p.amount, p_payment_type: p.paymentTypeId, p_reference: p.reference || null,
    p_collect_by: p.collectBy || null, p_note: p.note || null, p_branch: p.branchId ?? null, p_ref: p.ref, ...(await approvalArgs(p.approval)),
  }),
  pay: (id: string, amount: number, paymentTypeId: string, reference: string, ref: string) =>
    rpcVoid('deposit_pay', { p_deposit: id, p_amount: amount, p_payment_type: paymentTypeId, p_reference: reference || null, p_ref: ref }),
  collect: (id: string) => rpc<string>('deposit_collect', { p_deposit: id }),
  cancel: (id: string, how: 'refund' | 'credit', paymentTypeId: string | null, note: string) =>
    rpcVoid('deposit_cancel', { p_deposit: id, p_how: how, p_payment_type: paymentTypeId, p_note: note }),
  // Put aside for customers, so the till doesn't sell it twice.
  reserved: async (branchId: string | null): Promise<{ finished_good_id: string; qty: number }[]> => {
    const r = await supabase.rpc('deposit_reserved', { p_branch: branchId });
    return r.error ? [] : (r.data ?? []) as { finished_good_id: string; qty: number }[];
  },
};

// ============================================================
// DAILY REPORT (0079)
// ============================================================
export interface DayStaff {
  id: string; name: string; role: string | null; sales_count: number; sales_total: number; items: number; discount: number;
  first_sale: string | null; last_sale: string | null; credit: number; money_in: number; cash: number; transfer: number; card: number;
  deposits: number; refunds: number; returns_count: number; returns: number; voids_count: number; voids: number; expenses: number;
  stock_removed: number; variance: number | null; offline_count: number;
}
export interface DayTill {
  id: string; who: string | null; who_id: string | null; doc_no: string | null; status: 'open' | 'closed'; opened_at: string; closed_at: string | null;
  expected: number | null; counted: number | null; variance: number | null;
}
export interface DailyReportData {
  day: string;
  sales: { count: number; total: number; items: number; discount: number; returns: number; returns_count: number; profit: number; credit: number; credit_count: number };
  last_week: number;
  money_in: { total: number; old_debt: number; deposits: number; refunds: number; methods: { name: string; group: string; amount: number }[] };
  expenses: { total: number; list: { what: string; amount: number; who: string | null }[] };
  tills: DayTill[];
  voids: { doc_no: string | null; total: number; at: string; who: string | null; seller: string | null }[];
  top: { name: string; qty: number; amount: number }[];
  low_count: number; low: { name: string; unit: string | null; qty: number }[]; owed_total: number;
  staff: DayStaff[];
}
export const dailyReport = {
  get: (day: string, branchId: string | null) => rpc<DailyReportData>('daily_report', { p_day: day, p_branch: branchId }),
  email: async (): Promise<{ daily_email: boolean; daily_email_hour: number } | null> => {
    const r = await supabase.from('tenants').select('daily_email, daily_email_hour').limit(1).maybeSingle();
    return r.error ? null : r.data as { daily_email: boolean; daily_email_hour: number } | null;
  },
  // One person's sales that day, newest first.
  sales: (day: string, userId: string) =>
    runAll<Pick<SalesOrder, 'id' | 'doc_no' | 'customer_id' | 'total_amount' | 'balance' | 'created_at' | 'branch_id' | 'voided'>>((f, t) => supabase.from('sales_orders')
      .select('id, doc_no, customer_id, total_amount, balance, created_at, branch_id, voided').eq('transaction_date', day).eq('created_by', userId)
      .order('created_at', { ascending: false }).range(f, t)),
  setEmail: (on: boolean, hour: number) => rpcVoid('set_daily_email', { p_on: on, p_hour: hour }),
};

// ============================================================
// UNITS OF MEASURE (migration 0030, Phase 6c)
//
// The engine always works in base units — a unit only ever affects how a
// QUANTITY is entered ("2 Carton" -> 24 pieces); unit_price/cost_price
// stay per base unit throughout the app, matching what create_sale/
// create_purchase/receive_purchase_order actually do server-side.
// ============================================================
export interface ProductUnit {
  id: string; product_kind: 'material' | 'finished_good'; product_id: string;
  name: string; factor: number; barcode: string | null;
  default_for_purchase: boolean; default_for_sale: boolean;
}

export const productUnits = {
  list: () => run<ProductUnit[]>(supabase.from('product_units').select('*').order('factor')),
  forProduct: (kind: 'material' | 'finished_good', productId: string) =>
    run<ProductUnit[]>(supabase.from('product_units').select('*').eq('product_kind', kind).eq('product_id', productId).order('factor')),
  create: (u: { product_kind: 'material' | 'finished_good'; product_id: string; name: string; factor: number; barcode?: string | null }) =>
    run<ProductUnit>(supabase.from('product_units').insert(u).select().single()),
  remove: (id: string) => del(supabase.from('product_units').delete().eq('id', id)),
  findByBarcode: async (code: string): Promise<ProductUnit | null> => {
    const r = await supabase.from('product_units').select('*').eq('barcode', code).maybeSingle();
    if (r.error) throw new Error(r.error.message);
    return r.data as ProductUnit | null;
  },
};

// ============================================================
// CUSTOM FIELDS (migration 0032, Phase 6e)
//
// One custom_field_defs row per field an admin defines; the value lives
// in a custom_fields jsonb column on the entity's own row. Customers,
// suppliers, finished goods and materials all have a direct write policy
// already, so their custom fields are set as part of the normal
// create/update call. A sale doesn't — sales_orders is RPC-only — so
// customFields.set() (set_custom_fields) is the only way to fill in a
// sale's fields, always after the fact.
// ============================================================
export type CustomFieldEntity = 'customer' | 'supplier' | 'finished_good' | 'material' | 'sale';
export interface CustomFieldDef {
  id: string; entity: CustomFieldEntity; key: string; label: string;
  type: 'text' | 'number' | 'date' | 'select';
  options: string[] | null;
  required: boolean;
  show_on_invoice: boolean;
  sort_order: number;
}

export const customFieldDefs = {
  list: () => run<CustomFieldDef[]>(supabase.from('custom_field_defs').select('*').order('entity').order('sort_order')),
  forEntity: (entity: CustomFieldEntity) =>
    run<CustomFieldDef[]>(supabase.from('custom_field_defs').select('*').eq('entity', entity).order('sort_order')),
  create: (d: { entity: CustomFieldEntity; key: string; label: string; type: CustomFieldDef['type']; options?: string[] | null; required?: boolean; show_on_invoice?: boolean; sort_order?: number }) =>
    run<CustomFieldDef>(supabase.from('custom_field_defs').insert(d).select().single()),
  remove: (id: string) => del(supabase.from('custom_field_defs').delete().eq('id', id)),
};

export const customFields = {
  // The only path for a sale; also usable for the other four entities.
  set: (entity: CustomFieldEntity, entityId: string, fields: Record<string, any>) =>
    rpcVoid('set_custom_fields', { p_entity: entity, p_entity_id: entityId, p_fields: fields }),
};

// ============================================================
// BOM (recipes)
// ============================================================
export const boms = {
  forProduct: (finishedGoodId: string) =>
    run<any>(supabase.from('boms').select('id, yield_qty, bom_items(id, material_id, quantity, unit)')
      .eq('finished_good_id', finishedGoodId).maybeSingle()),
  upsert: async (finishedGoodId: string, yieldQty: number, items: { material_id: string; quantity: number; unit?: string }[]) => {
    const existing = await supabase.from('boms').select('id').eq('finished_good_id', finishedGoodId).maybeSingle();
    let bomId = existing.data?.id as string | undefined;
    if (bomId) {
      await supabase.from('boms').update({ yield_qty: yieldQty }).eq('id', bomId);
      await supabase.from('bom_items').delete().eq('bom_id', bomId);
    } else {
      const created = await run<{ id: string }>(supabase.from('boms').insert({ finished_good_id: finishedGoodId, yield_qty: yieldQty }).select('id').single());
      bomId = created.id;
    }
    if (items.length) {
      const rows = items.map(it => ({ bom_id: bomId, material_id: it.material_id, quantity: it.quantity, unit: it.unit ?? null }));
      await del(supabase.from('bom_items').insert(rows));
    }
    return bomId!;
  },
};

// ============================================================
// SALES  (writes go through the create_sale RPC engine)
// ============================================================
export interface SaleBalance {
  id: string; customer_id: string | null; doc_no?: string | null; transaction_date: string;
  total_amount: number; amount_paid: number; balance: number; voided: boolean; created_at: string;
  due_date?: string | null; opening_amount?: number;
}
/** A bank or wallet account a till transfer can go into (no balances). */
export interface TillAccount { id: string; name: string; kind: 'bank' | 'wallet'; bank_name: string | null; account_number: string | null; is_default: boolean }

export interface NewSale {
  customerId: string | null; date: string; paymentTypeId: string | null;
  amountPaid: number;
  // fg_batch_id sells from one exact batch (a scanned batch label).
  // discount_reason is only meaningful when unit_price is below what
  // resolve_price() would charge — the server works the discount amount
  // out for itself, it isn't sent here.
  items: { finished_good_id: string; quantity: number; unit_price: number; fg_batch_id?: string; discount_reason?: string | null }[];
  vatRate?: number;
  // Pinned by the offline queue so a sale replays at the branch it was
  // rung up at. Omitted otherwise: the server uses the caller's branch.
  branchId?: string | null;
  // A flat ₦ amount off the whole sale (migration 0025).
  orderDiscount?: number;
  // Needed only when the combined discount is over the cashier's limit.
  approval?: { userId: string; pin: string } | null;
  // Split payment (migration 0066): two to four methods that add up to
  // the whole total. When given, paymentTypeId/amountPaid are ignored.
  payments?: { payment_type_id: string; amount: number }[];
  // Which bank account a transfer went into (0074). Filed after the sale
  // is saved; travels with the offline queue so a synced sale keeps it.
  transferAccountId?: string | null;
  // The till's own reference for this sale. Sending the same one twice
  // records the sale once (migration 0075).
  ref?: string;
}

// A sale as the server takes it. Also what an offline sale is stored and
// sent as (receive_offline, migration 0076).
export function saleArgs(p: NewSale): { fn: 'create_sale' | 'create_sale_split'; args: Record<string, any> } {
  const shared = {
    p_customer: p.customerId, p_date: p.date, p_items: p.items,
    ...(p.branchId ? { p_branch: p.branchId } : {}),
    ...(p.orderDiscount ? { p_order_discount: p.orderDiscount } : {}),
  };
  return p.payments && p.payments.length >= 2
    ? { fn: 'create_sale_split', args: { ...shared, p_payments: p.payments } }
    : { fn: 'create_sale', args: { ...shared, p_payment_type: p.paymentTypeId, p_amount_paid: p.amountPaid, p_vat_rate: p.vatRate ?? 0 } };
}

export const sales = {
  // The business's bank accounts, for "Transfer into" at the till (0074).
  transferAccounts: () => rpc<TillAccount[]>('till_transfer_accounts').then(r => r ?? []),
  list: () => runAll<SalesOrder>((f, t) => supabase.from('sales_orders').select('*').order('transaction_date', { ascending: false }).range(f, t)),
  // Just the money columns, for customer balances and statements.
  balances: () => runAll<SaleBalance>((f, t) => supabase.from('sales_orders')
    .select('*')
    .order('transaction_date', { ascending: false }).range(f, t)),
  detail: (id: string) => run<any>(supabase.from('sales_orders').select('*, sale_items(*), sale_payments(*)').eq('id', id).single()),
  // Every payment's method and amount, for "Paid by" on the Sales report.
  payments: () => runAll<SalePayment>((f, t) => supabase.from('sale_payments')
    .select('sales_order_id, amount_paid, payment_type_id').order('created_at').range(f, t)),
  // Look a sale up by its invoice number, for the POS "Returns" counter.
  // RLS already limits a cashier to their own branch's sales.
  findByDocNo: async (docNo: string): Promise<SalesOrder | null> => {
    const clean = docNo.trim().toUpperCase();
    if (!clean) return null;
    // "139" or "INV-139" is enough: numbers are issued as CODE-INV-000139.
    const digits = clean.match(/^(?:INV[\s-]*)?(\d+)$/)?.[1];
    const pattern = digits ? `%-${digits.padStart(6, '0')}` : clean;
    const r = await supabase.from('sales_orders').select('*').ilike('doc_no', pattern).limit(2);
    if (r.error) throw new Error(r.error.message);
    const rows = (r.data ?? []) as SalesOrder[];
    if (rows.length > 1) throw new Error('More than one sale ends with that number. Type the full invoice number.');
    return rows[0] ?? null;
  },
  // Newest sales that can still be returned (a cashier only sees their own).
  recent: async (n: number): Promise<SalesOrder[]> => {
    const r = await supabase.from('sales_orders').select('*').eq('voided', false).not('doc_no', 'is', null)
      .order('created_at', { ascending: false }).limit(n);
    if (r.error) throw new Error(r.error.message);
    return (r.data ?? []) as SalesOrder[];
  },
  // The invoice number the server issued for a sale (create_sale returns the id).
  docNo: async (id: string): Promise<string | null> => {
    const r = await supabase.from('sales_orders').select('doc_no').eq('id', id).maybeSingle();
    if (r.error) throw new Error(r.error.message);
    return (r.data as { doc_no: string | null } | null)?.doc_no ?? null;
  },
  create: async (params: NewSale): Promise<string> => {
    const approval = await approvalArgs(params.approval);
    const { fn, args } = saleArgs(params);
    const id = await saleOnce(params.ref, fn, { ...args, ...approval });
    // The sale is saved either way; the account only moves the money in Bank & Cash.
    if (id && params.transferAccountId) {
      await rpcVoid('set_sale_transfer_account', { p_sale: id, p_account: params.transferAccountId }).catch(() => {});
    }
    return id;
  },
  addPayment: async (saleId: string, amount: number, paymentTypeId: string | null, reference?: string, notes?: string, ref?: string): Promise<void> => {
    const args = {
      p_sale: saleId, p_amount: amount, p_payment_type: paymentTypeId,
      p_reference: reference ?? null, p_notes: notes ?? null,
    };
    if (ref) {
      const res = await supabase.rpc('save_payment_once', { p_ref: ref, ...args });
      if (!res.error) return;
      if (!notInstalled(res.error)) throw dbError(res.error);
    }
    await rpcVoid('record_sale_payment', args);
  },
  void: (saleId: string) => rpcVoid('void_sale', { p_sale: saleId }),
};

// ============================================================
// OFFLINE SALES (migration 0076)
//
// Devices hand these in by themselves; only the owner settles the ones the
// engine refused, and nothing can be deleted.
// ============================================================
export interface OfflineReceipt {
  status: 'posted' | 'review' | 'dismissed'; seller: string | null; amount: number; made_at: string;
  doc_no: string | null; kind: 'sale' | 'payment';
}
export interface OfflineSale {
  id: string; kind: 'sale' | 'payment'; status: 'posted' | 'review' | 'dismissed';
  sold_by: string; sent_by: string | null; made_at: string; received_at: string;
  amount: number; recorded: number | null; doc_no: string | null; sale_id: string | null; label: string | null;
  reason: string | null; note: string | null; customer: string | null; paid_by: string | null;
  items: { name: string; qty: number; price: number }[] | null;
  decided_by: string | null; decided_at: string | null; decision_note: string | null;
}
export interface OfflineGap { device: string; seq: number; before_at: string | null; after_at: string; seller: string | null }
export interface OfflineSummary { review?: number; missing?: number; today?: number; today_total?: number }

export const offline = {
  pass: (device: string) => rpc<string>('offline_pass', { p_device: device }),
  // null when the database doesn't have it yet.
  receive: async (pass: string, entry: Record<string, any>): Promise<OfflineReceipt | null> => {
    const res = await supabase.rpc('receive_offline', { p_pass: pass, p_entry: entry });
    if (!res.error) return res.data as OfflineReceipt;
    if (notInstalled(res.error)) return null;
    throw dbError(res.error);
  },
  list: () => rpc<OfflineSale[]>('offline_sales', { p_limit: 1000 }),
  gaps: () => rpc<OfflineGap[]>('offline_gaps'),
  summary: () => rpc<OfflineSummary>('offline_summary'),
  record: (id: string) => rpc<string>('offline_record', { p_id: id }),
  dismiss: (id: string, note: string) => rpcVoid('offline_dismiss', { p_id: id, p_note: note }),
  settleGap: (device: string, seq: number, note: string) => rpcVoid('offline_settle_gap', { p_device: device, p_seq: seq, p_note: note }),
};

// ============================================================
// DELIVERY NOTES AND WAYBILLS (migration 0031, Phase 6d)
//
// Stock leaves at the point of sale, exactly as always — a delivery note
// is paperwork and status only, never a stock or cost record.
// ============================================================
export type DeliveryStatus = 'pending' | 'dispatched' | 'delivered' | 'failed';
export interface Delivery {
  id: string; branch_id: string; sales_order_id: string; doc_no: string | null;
  driver_name: string | null; vehicle_no: string | null; destination: string | null;
  status: DeliveryStatus;
  dispatched_at: string | null; delivered_at: string | null;
  received_by_name: string | null; proof_url: string | null; note: string | null;
  created_at: string;
}
export interface DeliveryItem { id: string; delivery_id: string; sale_item_id: string; qty: number; }

export const deliveries = {
  list: () => runAll<Delivery>((f, t) => supabase.from('deliveries').select('*').order('created_at', { ascending: false }).range(f, t)),
  forSale: (saleId: string) => run<Delivery[]>(supabase.from('deliveries').select('*').eq('sales_order_id', saleId).order('created_at', { ascending: false })),
  detail: (id: string) => run<any>(supabase.from('deliveries').select('*, delivery_items(*)').eq('id', id).single()),
  create: (params: {
    saleId: string; items: { sale_item_id: string; qty: number }[];
    driverName?: string | null; vehicleNo?: string | null; destination?: string | null; note?: string | null;
  }) =>
    rpc<string>('create_delivery_note', {
      p_sale: params.saleId, p_items: params.items,
      p_driver_name: params.driverName ?? null, p_vehicle_no: params.vehicleNo ?? null,
      p_destination: params.destination ?? null, p_note: params.note ?? null,
    }),
  dispatch: (id: string, driverName?: string | null, vehicleNo?: string | null) =>
    rpcVoid('dispatch_delivery', { p_delivery: id, p_driver_name: driverName ?? null, p_vehicle_no: vehicleNo ?? null }),
  markDelivered: (id: string, receivedByName?: string | null, proofUrl?: string | null) =>
    rpcVoid('mark_delivery_delivered', { p_delivery: id, p_received_by_name: receivedByName ?? null, p_proof_url: proofUrl ?? null }),
  markFailed: (id: string, note?: string | null) =>
    rpcVoid('mark_delivery_failed', { p_delivery: id, p_note: note ?? null }),
  // Proof-of-delivery photo → Supabase Storage, confined to the caller's
  // own tenant folder. The bucket is private (unlike public logos), so
  // viewing it needs a signed URL, not a plain public one.
  uploadProof: async (tenantId: string, deliveryId: string, file: File): Promise<string> => {
    const ext = file.name.split('.').pop()?.toLowerCase() || 'jpg';
    const path = `${tenantId}/${deliveryId}.${ext}`;
    const up = await supabase.storage.from('delivery-proofs').upload(path, file, { upsert: true, contentType: file.type });
    if (up.error) throw new Error(up.error.message);
    const signed = await supabase.storage.from('delivery-proofs').createSignedUrl(path, 60 * 60 * 24 * 365);
    if (signed.error) throw new Error(signed.error.message);
    return signed.data.signedUrl;
  },
};

// ============================================================
// PURCHASES  (writes go through the create_purchase RPC engine)
// ============================================================
export const purchases = {
  list: () => runAll<PurchaseOrder>((f, t) => supabase.from('purchase_orders').select('*').order('purchase_date', { ascending: false }).range(f, t)),
  // A finished-goods line keeps qty_remaining at 0 (migration 0045); what's
  // still on the shelf lives on its fg_batches layer, embedded here as
  // fg_batch so the detail and return screens can read the real figure.
  detail: (id: string) => run<any>(supabase.from('purchase_orders')
    .select('*, purchase_items(*, fg_batch:fg_batch_id(qty_remaining)), purchase_payments(*)').eq('id', id).single()),
  // Supplier VAT added on top of the goods (migration 0060).
  setVat: (id: string, vat: number) => rpc<void>('set_purchase_vat', { p_purchase: id, p_vat: vat }),
  // Latest price paid per product, newest first, for prefilling a new
  // purchase's unit cost. '*' so it still works before 0045 adds
  // finished_good_id.
  recentCosts: () => run<any[]>(supabase.from('purchase_items').select('*')
    .order('created_at', { ascending: false }).limit(500)),
  create: (params: {
    supplierId: string | null; date: string; paymentTypeId: string | null;
    amountPaid: number;
    // Exactly one of material_id/finished_good_id per line (migration 0045's
    // purchase_items_one_product constraint) — a retail tenant buys
    // sellable stock directly instead of raw materials.
    items: { material_id?: string; finished_good_id?: string; qty: number; cost_price: number; supplier_batch_no?: string | null; expiry_date?: string | null }[];
  }) =>
    rpc<string>('create_purchase', {
      p_supplier: params.supplierId, p_date: params.date,
      p_payment_type: params.paymentTypeId, p_amount_paid: params.amountPaid, p_items: params.items,
    }),
  addPayment: (purchaseId: string, amount: number, paymentTypeId: string | null, reference?: string, notes?: string) =>
    rpcVoid('record_purchase_payment', {
      p_purchase: purchaseId, p_amount: amount, p_payment_type: paymentTypeId,
      p_reference: reference ?? null, p_notes: notes ?? null,
    }),
  void: (purchaseId: string) => rpcVoid('void_purchase', { p_purchase: purchaseId }),

  // Ordered before received (migration 0029). createOrder places the
  // order (no stock, nothing owed yet); receive() can be called more than
  // once for the same order as goods arrive in parts.
  createOrder: (params: {
    supplierId: string | null;
    lines: { material_id?: string; finished_good_id?: string; qty: number; unit_cost: number }[];  // one id per line
    expectedDate?: string | null; branchId?: string | null;
  }) =>
    rpc<string>('create_purchase_order', {
      p_supplier: params.supplierId, p_lines: params.lines,
      p_expected: params.expectedDate ?? null,
      ...(params.branchId ? { p_branch: params.branchId } : {}),
    }),
  receive: (purchaseId: string, lines: { line_id: string; qty: number; unit_cost?: number; supplier_batch_no?: string | null; expiry_date?: string | null }[], date?: string | null) =>
    rpc<string>('receive_purchase_order', { p_po: purchaseId, p_lines: lines, p_date: date ?? null }),
  cancelOrder: (purchaseId: string, reason?: string | null) =>
    rpcVoid('cancel_purchase_order', { p_po: purchaseId, p_reason: reason ?? null }),
  lines: (purchaseId: string) =>
    run<PurchaseOrderLine[]>(supabase.from('purchase_order_lines').select('*').eq('purchase_order_id', purchaseId)),
  receipts: (purchaseId: string) =>
    run<GoodsReceipt[]>(supabase.from('goods_receipts').select('*').eq('purchase_order_id', purchaseId).order('received_at', { ascending: false })),
};

// ============================================================
// RETURNS & CREDIT NOTES (migration 0023)
//
// A sale with a return is never voided or edited — total_amount and
// gross_profit stay exactly as invoiced. Money goes: first it pays down
// whatever the customer still owes, then whatever's left is refunded in
// cash/transfer or turned into store credit for a named customer.
// ============================================================
export type ReturnCondition = 'resellable' | 'damaged' | 'expired';
export interface SaleReturn {
  id: string; sales_order_id: string; branch_id: string | null;
  doc_no: string | null; return_date: string; reason: string | null;
  subtotal: number; vat_amount: number; total: number; cogs_reversed: number;
  applied_to_balance: number; refunded: number; to_store_credit: number;
  refund_payment_type_id: string | null; created_at: string;
  // Voidable (migration 0024): admin-only, and refused if the stock has
  // since moved on or the store credit has already been spent.
  voided?: boolean; voided_at?: string | null;
}
export interface SaleReturnItem {
  id: string; sale_return_id: string; sale_item_id: string; finished_good_id: string;
  qty: number; unit_price: number; amount: number; condition: ReturnCondition;
}
export interface PurchaseReturn {
  id: string; purchase_order_id: string; branch_id: string | null;
  doc_no: string | null; return_date: string; reason: string | null;
  total: number; created_at: string;
  voided?: boolean; voided_at?: string | null;
}
export interface PurchaseReturnItem {
  id: string; purchase_return_id: string; purchase_item_id: string; material_id: string;
  qty: number; cost_price: number; amount: number;
}
export interface ReturnsByProduct {
  fg_id: string; product_name: string; qty_returned: number; value_returned: number;
  resellable_qty: number; loss_value: number;
}

export const returns = {
  sales: {
    list: () => runAll<SaleReturn>((f, t) => supabase.from('sale_returns').select('*').order('return_date', { ascending: false }).range(f, t)),
    get: (id: string) => run<SaleReturn>(supabase.from('sale_returns').select('*').eq('id', id).single()),
    forSale: (saleId: string) => run<SaleReturn[]>(supabase.from('sale_returns').select('*').eq('sales_order_id', saleId).order('created_at')),
    items: (returnId: string) => run<SaleReturnItem[]>(supabase.from('sale_return_items').select('*').eq('sale_return_id', returnId)),
    create: (params: {
      saleId: string;
      items: { saleItemId: string; qty: number; condition?: ReturnCondition }[];
      reason?: string | null;
      remainderMethod?: 'cash' | 'store_credit';
      paymentTypeId?: string | null;
      date?: string;
    }) =>
      rpc<string>('create_sale_return', {
        p_sale: params.saleId,
        p_items: params.items.map(i => ({ sale_item_id: i.saleItemId, qty: i.qty, condition: i.condition ?? 'resellable' })),
        p_reason: params.reason ?? null,
        p_remainder_method: params.remainderMethod ?? 'cash',
        p_payment_type: params.paymentTypeId ?? null,
        ...(params.date ? { p_date: params.date } : {}),
      }),
    // Admin only — refused if the stock has since moved on, or if the
    // store credit it issued has already been spent.
    void: (returnId: string) => rpcVoid('void_sale_return', { p_return: returnId }),
  },
  purchases: {
    list: () => runAll<PurchaseReturn>((f, t) => supabase.from('purchase_returns').select('*').order('return_date', { ascending: false }).range(f, t)),
    forPurchase: (purchaseId: string) => run<PurchaseReturn[]>(supabase.from('purchase_returns').select('*').eq('purchase_order_id', purchaseId).order('created_at')),
    items: (returnId: string) => run<PurchaseReturnItem[]>(supabase.from('purchase_return_items').select('*').eq('purchase_return_id', returnId)),
    create: (params: {
      purchaseId: string;
      items: { purchaseItemId: string; qty: number }[];
      reason?: string | null;
    }) =>
      rpc<string>('create_purchase_return', {
        p_purchase: params.purchaseId,
        p_items: params.items.map(i => ({ purchase_item_id: i.purchaseItemId, qty: i.qty })),
        p_reason: params.reason ?? null,
      }),
    void: (returnId: string) => rpcVoid('void_purchase_return', { p_return: returnId }),
  },
  // Finance-only, mirrors report_product_profitability's role check.
  byProduct: (from?: string, to?: string, branchId?: string | null) =>
    rpc<ReturnsByProduct[]>('report_returns', {
      p_from: from || null, p_to: to || null,
      ...(branchId ? { p_branch: branchId } : {}),
    }),
  // Returns per day, by the RETURN's own date (0055), for netting off
  // sales, cost and profit in Reports.
  totalsByDay: (from?: string, to?: string, branchId?: string | null) =>
    rpc<ReturnTotalsByDay[]>('report_return_totals', {
      p_from: from || null, p_to: to || null,
      ...(branchId ? { p_branch: branchId } : {}),
    }),
};

export interface ReturnTotalsByDay {
  return_date: string;
  subtotal: number;      // before VAT
  vat_amount: number;
  total: number;
  cogs_reversed: number; // cost of what went back on the shelf
}

// A named customer's earned-but-unspent refund. Spending it works like a
// second payment on a later sale — record_sale_payment is untouched.
export const storeCredit = {
  spend: (saleId: string, amount: number) => rpcVoid('spend_store_credit', { p_sale: saleId, p_amount: amount }),
};

// ============================================================
// QUOTES AND PROFORMA INVOICES (migration 0028, Phase 6a)
//
// A quote never touches stock or money — it becomes a real sale only via
// convert(), which is just create_sale() under the hood. So a discount on
// a quote can still need a manager's PIN at conversion time, same as any
// sale would (see the migration's own header comment for why this isn't
// fully seamless).
// ============================================================
export type QuoteStatus = 'draft' | 'sent' | 'accepted' | 'declined' | 'converted' | 'cancelled';
export interface Quote {
  id: string; tenant_id: string; branch_id: string; doc_no: string | null;
  customer_id: string | null; kind: 'quote' | 'proforma';
  issue_date: string; valid_until: string | null; status: QuoteStatus;
  subtotal: number; list_value: number; discount_total: number;
  vat_rate: number; vat_amount: number; total: number;
  notes: string | null; terms: string | null; converted_sale_id: string | null;
  created_by: string | null; created_at: string;
}
export interface QuoteItem {
  id: string; quote_id: string; finished_good_id: string;
  quantity: number; list_price: number; unit_price: number; discount_amount: number; amount: number;
}

export const quotes = {
  list: () => runAll<Quote>((f, t) => supabase.from('quotes').select('*').order('created_at', { ascending: false }).range(f, t)),
  detail: (id: string) => run<any>(supabase.from('quotes').select('*, quote_items(*)').eq('id', id).single()),
  create: (params: {
    customerId: string | null; kind: 'quote' | 'proforma';
    items: { finished_good_id: string; quantity: number; unit_price: number }[];
    validUntil?: string | null; notes?: string | null; terms?: string | null; branchId?: string | null;
  }) =>
    rpc<string>('create_quote', {
      p_customer: params.customerId, p_kind: params.kind, p_items: params.items,
      p_valid_until: params.validUntil ?? null, p_notes: params.notes ?? null, p_terms: params.terms ?? null,
      ...(params.branchId ? { p_branch: params.branchId } : {}),
    }),
  setStatus: (id: string, status: Exclude<QuoteStatus, 'converted'>) =>
    rpcVoid('update_quote_status', { p_quote: id, p_status: status }),
  convert: (id: string, amountPaid: number, paymentTypeId: string | null, approval?: { userId: string; pin: string } | null) =>
    approvalArgs(approval).then(args => rpc<string>('convert_quote', {
      p_quote: id, p_amount_paid: amountPaid, p_payment_type: paymentTypeId, ...args,
    })),
};

// ============================================================
// PRODUCTION  (writes go through the record_production RPC engine)
// ============================================================
export const production = {
  list: () => runAll<ProductionRun>((f, t) => supabase.from('production_runs').select('*').order('production_date', { ascending: false }).range(f, t)),
  // Runs on or after a date, for the dashboard's "made this month".
  since: (from: string) => runAll<ProductionRun>((f, t) => supabase.from('production_runs').select('*').gte('production_date', from).eq('voided', false).order('production_date', { ascending: false }).range(f, t)),
  detail: (id: string) => run<any>(supabase.from('production_runs').select('*, production_consumption(*)').eq('id', id).single()),
  // Batch number is generated by the server when left blank (0022); expiry
  // defaults to manufacture date + the product's shelf life.
  record: (params: {
    finishedGoodId: string; date: string; expenses: number; qty: number;
    materials: { material_id: string; qty: number }[];
    batchNo?: string | null; mfgDate?: string | null; expiryDate?: string | null;
  }) =>
    rpc<string>('record_production', {
      p_finished_good: params.finishedGoodId, p_date: params.date,
      p_expenses: params.expenses, p_qty: params.qty, p_materials: params.materials,
      ...(params.batchNo ? { p_batch_no: params.batchNo } : {}),
      ...(params.mfgDate ? { p_mfg_date: params.mfgDate } : {}),
      ...(params.expiryDate ? { p_expiry_date: params.expiryDate } : {}),
    }),
  void: (runId: string) => rpcVoid('void_production', { p_run: runId }),
};

// ============================================================
// EXPENSES
// ============================================================
export const expenses = {
  list: () => runAll<Expense>((f, t) => supabase.from('expenses').select('*').order('expense_date', { ascending: false }).range(f, t)),
  create: (e: Partial<Expense>) => run<Expense>(supabase.from('expenses').insert(e).select().single()),
  update: (id: string, e: Partial<Expense>) => run<Expense>(supabase.from('expenses').update(e).eq('id', id).select().single()),
  // Expenses are never deleted (migration 0060): a void keeps the record.
  void: (id: string) => run<Expense>(supabase.from('expenses').update({ voided: true }).eq('id', id).select().single()),
};

// ============================================================
// STOCK MOVEMENTS (ledger)
// ============================================================
// One row per (branch, item) the branch carries. Quantities only — no
// costs — so every role can read it (migration 0020, stock_levels()).
export interface StockLevel {
  branch_id: string; branch_name: string;
  product_kind: 'material' | 'finished_good';
  product_id: string; name: string; unit: string | null;
  qty: number; min_level: number;
  // What can actually be sold: leaves out expired, on-hold and recalled
  // stock (0022). Missing from data cached before that migration.
  sellable_qty?: number;
  // What this row's remaining stock cost to buy or make (0048). Money-gated
  // like expiry_overview()/retail_stock_value(): null for anyone who isn't
  // accounts/admin, so the frontend can tell "hidden" from "genuinely 0" —
  // and missing entirely from data cached before this migration.
  value_at_cost?: number | null;
}

export const stock = {
  // null → every active branch; an id → just that branch.
  levels: (branchId?: string | null) =>
    rpc<StockLevel[]>('stock_levels', branchId ? { p_branch: branchId } : {}),
  // Opening stock / found stock (positive) or damage / count shortfall
  // (negative). Positive adds a costed layer at the branch; negative leaves
  // FIFO and records what it cost.
  adjust: (params: {
    branchId: string | null; kind: 'material' | 'finished_good'; productId: string;
    qtyDelta: number; unitCost?: number | null; reason?: string | null;
    // Adding: the stock's batch number and dates. Removing: one exact batch.
    batchId?: string | null; batchNo?: string | null; expiry?: string | null; mfg?: string | null;
  }) =>
    rpc<string>('adjust_stock', {
      p_branch: params.branchId, p_kind: params.kind, p_product: params.productId,
      p_qty_delta: params.qtyDelta, p_unit_cost: params.unitCost ?? null, p_reason: params.reason ?? null,
      ...(params.batchId ? { p_batch: params.batchId } : {}),
      ...(params.batchNo ? { p_batch_no: params.batchNo } : {}),
      ...(params.expiry ? { p_expiry: params.expiry } : {}),
      ...(params.mfg ? { p_mfg: params.mfg } : {}),
    }),
  movements: (limit = 200) =>
    run<StockMovement[]>(supabase.from('stock_movements').select('*').order('created_at', { ascending: false }).limit(limit)),
  // One item's recent history, for its product card.
  movementsFor: (kind: 'material' | 'finished_good', productId: string, limit = 15) =>
    run<StockMovement[]>(supabase.from('stock_movements').select('*')
      .eq('product_kind', kind).eq('product_id', productId)
      .order('created_at', { ascending: false }).limit(limit)),
};

// ============================================================
// BATCHES — numbers, manufacture/expiry dates, hold, recall, trace (0022)
// ============================================================
export type BatchStatus = 'available' | 'quarantine' | 'recalled';
export interface FgBatch {
  id: string; finished_good_id: string; branch_id: string;
  batch_no: string | null; mfg_date: string | null; expiry_date: string | null;
  status: BatchStatus; status_reason: string | null;
  qty: number; qty_remaining: number; unit_cost: number;
  origin: string; produced_at: string; production_run_id: string | null;
}
export interface ExpiryItem {
  batch_id: string; product_id: string; name: string; unit: string | null;
  batch_no: string | null; branch_id: string; branch: string;
  qty: number; expiry_date: string | null; days_left: number | null;
  status: BatchStatus;
  value: number | null;          // admin/accounts only
}
export interface ExpiryOverview {
  warning_days: number;
  expired_count: number; expiring_count: number; on_hold_count: number;
  expired_value: number | null; expiring_value: number | null;
  items: ExpiryItem[];
}
export interface BatchTrace {
  product: string; batch_no: string; nafdac_no: string | null; unit: string | null;
  mfg_date: string | null; expiry_date: string | null; made: number;
  status: BatchStatus; status_reason: string | null;
  shows_customers: boolean;
  sources: { material: string; unit: string | null; qty: number; supplier: string | null;
             supplier_batch_no: string | null; material_expiry: string | null; purchased_on: string | null }[];
  stock: { branch: string; qty: number }[];
  sold_qty: number;
  sales: { sale_id: string; doc_no: string | null; date: string; branch: string; qty: number;
           customer: string | null; phone: string | null }[];
}

const BATCH_COLS = 'id, finished_good_id, branch_id, batch_no, mfg_date, expiry_date, status, status_reason, qty, qty_remaining, unit_cost, origin, produced_at, production_run_id';

export const batches = {
  // Finished-goods layers. RLS limits staff to their own branch.
  list: (includeEmpty = false) =>
    runAll<FgBatch>((f, t) => {
      let q = supabase.from('fg_batches').select(BATCH_COLS)
        .order('expiry_date', { ascending: true, nullsFirst: false })
        .order('produced_at', { ascending: false });
      if (!includeEmpty) q = q.gt('qty_remaining', 0);
      return q.range(f, t);
    }),
  forRun: (runId: string) =>
    run<FgBatch[]>(supabase.from('fg_batches').select(BATCH_COLS).eq('production_run_id', runId)),
  expiry: (branchId?: string | null) =>
    rpc<ExpiryOverview>('expiry_overview', branchId ? { p_branch: branchId } : {}),
  trace: (finishedGoodId: string, batchNo: string) =>
    rpc<BatchTrace>('batch_trace', { p_fg: finishedGoodId, p_batch_no: batchNo }),
  // Every branch at once. Admin only; a reason is required unless releasing.
  setStatus: (finishedGoodId: string, batchNo: string, status: BatchStatus, reason?: string | null) =>
    rpc<number>('set_batch_status', { p_fg: finishedGoodId, p_batch_no: batchNo, p_status: status, p_reason: reason ?? null }),
  writeOff: (kind: 'material' | 'finished_good', batchId: string, reason?: string) =>
    rpc<string>('write_off_batch', { p_kind: kind, p_batch: batchId, p_reason: reason ?? 'Expired' }),
};

// ============================================================
// DOCUMENT NUMBERING (0021, 0051)
// Every document is numbered CODE-TYPE-000123 (MTS-INV-000123). The code
// belongs to one business forever, so no two businesses on ProfixBook can
// ever issue the same number.
// ============================================================
export const docs = {
  code: () => rpc<string>('my_doc_code'),
  setCode: (code: string) => rpc<string>('set_doc_code', { p_code: code }),
};

// ============================================================
// DASHBOARD / REPORTS aggregates
// ============================================================
export interface ProductProfit {
  fg_id: string; product_name: string; qty_sold: number;
  total_revenue: number; total_cogs: number; profit: number; margin_pct: number;
}

// ============================================================
// MONEY ACCOUNTS (migration 0061): where the money sits, every movement
// in and out, and the cash flow report.
// ============================================================
export type MoneyKind = 'cash' | 'bank' | 'wallet';
export interface MoneyAccount {
  id: string; name: string; kind: MoneyKind; branch_id: string | null;
  is_till: boolean; is_default: boolean; provider: string | null;
  bank_name: string | null; account_number: string | null;
  opening_balance: number; opening_date: string | null; is_active: boolean;
}
export interface MoneyAccountFlow extends MoneyAccount {
  start: number; money_in: number; money_out: number; closing: number; movements: number;
}
export interface CashFlow {
  from: string | null; to: string;
  accounts: MoneyAccountFlow[];
  categories: { category: string; money_in: number; money_out: number }[];
}
export interface MoneyLine {
  id: number; account_id: string; entry_date: string; amount: number; category: string;
  source_table: string; source_id: string; description: string | null; created_at: string;
}
export type MoneyEntryKind = 'transfer' | 'owner_in' | 'owner_out' | 'loan_in' | 'loan_repay' | 'other_in' | 'vat_paid';
export interface PaymentTypeAccount { id: string; name: string; method_group: string; money_account_id: string | null; }

export const money = {
  accounts: () => run<MoneyAccount[]>(supabase.from('money_accounts').select('*').eq('is_active', true).order('kind').order('name')),
  cashFlow: (from?: string | null, to?: string | null) =>
    rpc<CashFlow>('report_cash_flow', { p_from: from || null, p_to: to || null }),
  lines: (accountId: string) => runAll<MoneyLine>((f, t) => supabase.from('money_ledger').select('*')
    .eq('account_id', accountId).order('entry_date', { ascending: false }).order('id', { ascending: false }).range(f, t)),
  saveAccount: async (a: Partial<MoneyAccount>) => {
    // Only one account can be the main one (a unique index). Making this
    // one main hands the job over: the old main account steps down first,
    // otherwise the save fails on the index.
    if (a.is_default) {
      let q = supabase.from('money_accounts').update({ is_default: false }).eq('is_default', true);
      if (a.id) q = q.neq('id', a.id);
      await run<unknown>(q);
    }
    return a.id
      ? run<MoneyAccount>(supabase.from('money_accounts').update(a).eq('id', a.id).select().single())
      : run<MoneyAccount>(supabase.from('money_accounts').insert(a).select().single());
  },
  addEntry: (e: { kind: MoneyEntryKind; from_account?: string | null; to_account?: string | null; amount: number; entry_date: string; note?: string | null }) =>
    run<{ id: string }>(supabase.from('money_entries').insert(e).select('id').single()),
  // Every movement in every account between two dates (accountant pack).
  ledgerRange: (from: string, to: string) => runAll<MoneyLine>((f, t) => supabase.from('money_ledger').select('*')
    .gte('entry_date', from).lte('entry_date', to).neq('category', 'opening')
    .order('entry_date').order('id').range(f, t)),
  voidEntry: (id: string) => run<{ id: string }>(supabase.from('money_entries').update({ voided: true }).eq('id', id).select('id').single()),
  paymentTypes: () => run<PaymentTypeAccount[]>(supabase.from('payment_types').select('id, name, method_group, money_account_id').order('name')),
  setPaymentTypeAccount: (id: string, accountId: string | null) =>
    run<PaymentTypeAccount>(supabase.from('payment_types').update({ money_account_id: accountId }).eq('id', id).select('id, name, method_group, money_account_id').single()),
};

// ============================================================
// BANK RECONCILIATION (migration 0063): upload a statement, match each
// line to what ProfixBook recorded, deal with what is left over.
// ============================================================
export interface BankMatch { table: string; id: string; date: string; amount: number; category: string; description: string | null; }
export interface BankLine {
  id: string; date: string; description: string | null; reference: string | null; amount: number; balance: number | null;
  status: 'open' | 'matched' | 'ignored'; matched_how: 'auto' | 'manual' | 'added' | null; match: BankMatch | null;
}
export interface BankStatementView {
  id: string; status: 'open' | 'done'; file_name: string | null; period_from: string; period_to: string;
  account: { id: string; name: string; kind: MoneyKind; bank_name: string | null; account_number: string | null };
  statement_closing: number | null; book_closing: number;
  lines: BankLine[]; missing: BankMatch[];
}
export interface BankStatementSummary {
  id: string; account_id: string; account_name: string; file_name: string | null; period_from: string; period_to: string;
  status: 'open' | 'done'; created_at: string; finished_at: string | null; lines: number; open: number;
}
export type BankAddKind = 'expense' | 'owner_in' | 'loan_in' | 'other_in' | 'owner_out' | 'loan_repay' | 'vat_paid';
export const bank = {
  list: () => rpc<BankStatementSummary[]>('bank_statements_list'),
  view: (id: string) => rpc<BankStatementView>('bank_statement_view', { p_statement: id }),
  upload: (accountId: string, fileName: string, lines: { date: string; description: string; reference: string; amount: number; balance: number | null }[], closing: number | null) =>
    rpc<{ id: string; lines: number; skipped: number; matched: number }>('bank_import_statement',
      { p_account: accountId, p_file: fileName, p_lines: lines, p_closing: closing }),
  candidates: (lineId: string) => rpc<BankMatch[]>('bank_candidates', { p_line: lineId }),
  match: (lineId: string, m: { table: string; id: string }) => rpcVoid('bank_match_line', { p_line: lineId, p_table: m.table, p_id: m.id }),
  unmatch: (lineId: string) => rpcVoid('bank_unmatch_line', { p_line: lineId }),
  ignore: (lineId: string, ignore: boolean) => rpcVoid('bank_ignore_line', { p_line: lineId, p_ignore: ignore }),
  add: (lineId: string, kind: BankAddKind, expenseType?: string | null, note?: string | null) =>
    rpcVoid('bank_add_from_line', { p_line: lineId, p_kind: kind, p_expense_type: expenseType || null, p_note: note || null }),
  finish: (id: string) => rpcVoid('bank_finish_statement', { p_statement: id }),
  reopen: (id: string) => rpcVoid('bank_reopen_statement', { p_statement: id }),
  remove: (id: string) => rpcVoid('bank_delete_statement', { p_statement: id }),
  // Problems found on a statement, explained in plain words (0071).
  flags: (id: string) => rpc<BankFlag[]>('bank_check_flags', { p_statement: id }),
  setFlag: (id: string, key: string, status: 'open' | 'fine') => rpcVoid('bank_flag_set', { p_statement: id, p_key: key, p_status: status }),
  explain: async (id: string, key: string): Promise<{ explanation: string; source: 'saved' | 'ai' | 'template' }> => {
    const { data, error } = await supabase.functions.invoke('bank-explain', { body: { statement_id: id, key } });
    if (error) throw new Error(error.message);
    if (data?.error) throw new Error(data.error);
    return data;
  },
};

export type BankFlagKind = 'transfer_missing' | 'cash_not_banked' | 'paid_twice' | 'personal_spend';
export interface BankFlag {
  key: string; kind: BankFlagKind; title: string; amount: number; date: string;
  severity: number; status: 'open' | 'fine'; hash: string; explanation: string | null;
  line_id?: string;
  resolved_by?: string | null; resolved_at?: string | null;
  summary?: { takings: number; spent: number; deposited: number };
  evidence: Record<string, any>[];
}

// Balance sheet (migration 0063): right now, the whole business.
export interface BalanceSheet {
  as_of: string;
  accounts: { id: string; name: string; kind: MoneyKind; balance: number; checked_to: string | null }[];
  cash_total: number; stock: number;
  debtors: number; debtor_count: number; creditors: number; creditor_count: number;
  vat_charged: number; vat_claimable: number; vat_paid: number; vat_net: number;
  store_credit: number; deposits?: number; loans: number; owner_in: number; owner_out: number;
}

// ============================================================
// DEBTS (migration 0062): due dates, what was owed before ProfixBook,
// bad debts, customer statements and repeat expenses.
// ============================================================
export interface StatementLine { date: string; ref: string | null; what: string; amount: number; balance: number; }
export interface Statement { from: string | null; to: string; opening: number; closing: number; lines: StatementLine[]; }
export interface RecurringExpense {
  id: string; branch_id: string | null; expense_type_id: string | null; description: string; amount: number;
  payment_type_id: string | null; money_account_id: string | null; frequency: 'monthly' | 'weekly';
  anchor_day: number | null; next_date: string; is_active: boolean;
}
export const debts = {
  setDueDate: (kind: 'sale' | 'purchase', id: string, due: string) => rpcVoid('set_due_date', { p_kind: kind, p_id: id, p_due: due }),
  addOpening: (kind: 'customer' | 'supplier', partyId: string, amount: number, date: string, due?: string | null, note?: string | null) =>
    rpc<string>('create_opening_debt', { p_kind: kind, p_party: partyId, p_amount: amount, p_date: date, p_due: due || null, p_note: note || null }),
  writeOff: (saleId: string, amount: number, reason?: string | null) => rpc<string>('write_off_debt', { p_sale: saleId, p_amount: amount, p_reason: reason || null }),
  writeOffs: (saleIds: string[]) => saleIds.length
    ? run<{ id: string; sales_order_id: string; amount: number; writeoff_date: string; reason: string | null; voided: boolean }[]>(
        supabase.from('debt_writeoffs').select('id, sales_order_id, amount, writeoff_date, reason, voided').in('sales_order_id', saleIds).eq('voided', false))
    : Promise.resolve([]),
  undoWriteOff: (id: string) => rpcVoid('void_debt_writeoff', { p_id: id }),
  statement: (customerId: string, from?: string | null, to?: string | null) =>
    rpc<Statement>('customer_statement', { p_customer: customerId, p_from: from || null, p_to: to || null }),
  recurring: () => run<RecurringExpense[]>(supabase.from('recurring_expenses').select('*').order('next_date')),
  saveRecurring: (r: Partial<RecurringExpense>) => r.id
    ? run<RecurringExpense>(supabase.from('recurring_expenses').update(r).eq('id', r.id).select().single())
    : run<RecurringExpense>(supabase.from('recurring_expenses').insert(r).select().single()),
  runRecurring: () => rpc<number>('run_recurring_expenses'),
};

export interface ReportExtras {
  stock_loss: number; stock_loss_count: number;
  till_short: number; till_over: number;
  bad_debts?: number;
  store_credit_owed: number; store_credit_customers: number;
}
export interface StockCostRow { product_kind: 'finished_good' | 'material'; product_id: string; qty: number; value_at_cost: number; }

export const reports = {
  // Aggregated in SQL (migration 0016) rather than in the browser: it reads
  // sales_consumption, the highest-volume table, and uses the FIFO unit_cost
  // the engine actually consumed.
  productProfitability: (from?: string, to?: string, branchId?: string | null) =>
    rpc<ProductProfit[]>('report_product_profitability', {
      p_from: from || null, p_to: to || null,
      ...(branchId ? { p_branch: branchId } : {}),
    }),
  salesSummary: () => runAll<any>((f, t) => supabase.from('sales_orders').select('transaction_date,total_amount,amount_paid,balance,cogs,gross_profit').order('transaction_date').range(f, t)),
  expenseSummary: () => runAll<any>((f, t) => supabase.from('expenses').select('expense_date,amount,expense_type_id').eq('voided', false).order('expense_date').range(f, t)),
  // Stock losses, till short/over and store credit owed (migration 0060).
  extras: (from?: string, to?: string, branchId?: string | null) =>
    rpc<ReportExtras>('report_extras', { p_from: from || null, p_to: to || null, p_branch: branchId || null }),
  // What stock on hand cost, per item, from the FIFO layers (0060).
  balanceSheet: () => rpc<BalanceSheet>('report_balance_sheet'),
  stockValue: (branchId?: string | null) =>
    rpc<StockCostRow[]>('report_stock_value', { p_branch: branchId || null }),
  purchaseSummary: () => runAll<any>((f, t) => supabase.from('purchase_orders').select('purchase_date,total_amount,balance').order('purchase_date').range(f, t)),
};

// ============================================================
// DASHBOARD — one role-shaped aggregate (migration 0018)
// Replaces the nine full-table reads the old dashboard fired on mount.
// The payload differs by role: a cashier is never sent the P&L, because
// it isn't computed for them, not because the UI hides it.
// ============================================================
export interface LowStockItem {
  kind: 'material' | 'finished_good';
  name: string; qty: number; unit: string | null; min: number;
  branch?: string;
}
export interface BranchSnapshot {
  id: string; name: string; today: number; month: number;
  month_profit: number; outstanding: number; low_stock: number;
}
export interface DashboardSummary {
  role: 'admin' | 'sales' | 'inventory' | 'accounts' | 'cashier';
  business_type?: 'retail' | 'manufacturing';
  account_live: boolean;
  multi_branch?: boolean;
  branch_id?: string | null;
  branch_name?: string;
  by_branch?: BranchSnapshot[];
  low_goods_count: number;
  low_materials_count: number;
  low_stock: LowStockItem[];

  // cashier
  today_total?: number; today_count?: number;
  my_today_total?: number; my_today_count?: number; today_unpaid?: number;
  yesterday_total?: number;
  my_recent?: { id: string; date: string; total: number; balance: number; status: string; customer: string }[];
  week_trend?: { day: string; total: number }[];

  // storekeeper
  out_of_stock_count?: number;
  production_this_month?: number; production_runs_this_month?: number;
  open_purchases?: number;
  stock_items?: number;
  recent_production?: { id: string; date: string; product: string; qty: number }[];
  recent_movements?: { id: number; type: string; qty: number; kind: string; at: string; name?: string | null }[];

  // owner / accounts
  total_sales?: number; sales_count?: number; gross_profit?: number; outstanding?: number;
  total_purchases?: number; purchase_count?: number; creditors?: number;
  total_expenses?: number; expense_count?: number;
  month_sales?: number; month_sales_count?: number; month_profit?: number; month_expenses?: number;
  last_month_sales?: number; last_month_profit?: number;
  month_trend?: { month: string; label: string; total: number }[];
  recent_sales?: { id: string; date: string; total: number; status: string; customer: string; branch?: string }[];
  reminders?: { id: string; name: string; phone: string | null; balance: number; days: number }[];

  // retail owner (business_type = 'retail'): the daily-cadence fields above
  // (today_total, yesterday_total, today_unpaid, week_trend) apply here too,
  // at tenant scope, plus:
  stock_value?: {
    value_at_cost: number | null; // null (not 0) when the caller isn't accounts/admin
    units_on_hand: number;
    product_count: number;
  };
  movers?: {
    period_days: number;
    fast_movers: { product_id: string; name: string; unit: string; qty_sold: number; on_hand: number; days_of_cover: number | null }[];
    dead_stock: { product_id: string; name: string; unit: string; on_hand: number; days_since_sale: number | null }[];
  };
}

export const dashboard = {
  summary: () => rpc<DashboardSummary>('dashboard_summary'),
};

// ============================================================
// TEAM & SETTINGS (admin)
// ============================================================
export interface TeamMember {
  id: string; full_name: string | null; email: string | null;
  role: string; is_active: boolean; branch_id: string | null;
}
export interface StaffInvite {
  id: string; email: string; role: string; status: string; created_at: string; branch_id: string | null;
}

export const team = {
  members: () => runAll<TeamMember>((f, t) => supabase.from('profiles').select('id, full_name, email, role, is_active, branch_id').order('created_at').range(f, t)),
  setRole: (id: string, role: string) => del(supabase.from('profiles').update({ role }).eq('id', id)),
  setActive: (id: string, is_active: boolean) => del(supabase.from('profiles').update({ is_active }).eq('id', id)),
  setBranch: (id: string, branch_id: string | null) => del(supabase.from('profiles').update({ branch_id }).eq('id', id)),
  invites: () => run<StaffInvite[]>(supabase.from('staff_invites').select('id, email, role, status, created_at, branch_id').eq('status', 'pending').order('created_at', { ascending: false })),
  invite: (email: string, role: string, branch_id?: string | null) =>
    run<StaffInvite>(supabase.from('staff_invites')
      .insert({ email: email.trim().toLowerCase(), role, branch_id: branch_id ?? null })
      .select('id, email, role, status, created_at, branch_id').single()),
  revokeInvite: (id: string) => del(supabase.from('staff_invites').delete().eq('id', id)),
  // The link a teammate opens to join (migration 0053). Shared on WhatsApp,
  // so joining never depends on an email being delivered.
  inviteLink: (id: string) => `${window.location.origin}/join/${id}`,
  // Read by the public /join page, before the invitee has an account.
  inviteDetails: async (id: string): Promise<InviteDetails | null> => {
    const res = await supabase.rpc('invite_details', { p_invite: id });
    if (res.error) throw dbError(res.error);
    const rows = (res.data ?? []) as InviteDetails[];
    return rows[0] ?? null;
  },
  // Who can approve a cashier's return (admin, sales, accounts with a PIN).
  returnApprovers: () => rpc<{ id: string; name: string; role: string }[]>('return_approvers'),
  // The approver types their PIN on the cashier's screen. false = wrong PIN.
  approveReturn: (saleId: string, approverId: string, pin: string) =>
    rpc<boolean>('approve_cashier_return', { p_sale: saleId, p_approver: approverId, p_pin: pin }),
  // Emails the join link through invite-teammate (Resend). Returns the
  // real reason on failure so the screen never claims an email went out.
  emailInvite: async (inviteId: string): Promise<{ success?: boolean; to?: string; error?: string; code?: string }> => {
    const { data, error } = await supabase.functions.invoke('invite-teammate', { body: { inviteId, appUrl: window.location.origin } });
    // A non-2xx here means the email function on the server is an older
    // version (or not reachable): the new one always answers 200.
    if (error) return { error: "The email couldn't be sent from here yet.", code: 'unreachable' };
    return data ?? { error: 'No answer from the email service.' };
  },
  // Creates the invitee's account, already confirmed (accept-invite).
  acceptInvite: async (inviteId: string, fullName: string, password: string): Promise<{ success?: boolean; email?: string; error?: string; code?: string }> => {
    const { data, error } = await supabase.functions.invoke('accept-invite', { body: { inviteId, fullName, password } });
    if (error) return { error: "We couldn't reach ProfixBook. Check your internet and try again." };
    return data ?? { error: 'Something went wrong. Please try again.' };
  },
};

export interface InviteDetails { email: string; role: string; company: string; status: string; }

export const tenantApi = {
  update: (id: string, patch: {
    name?: string; currency?: string; vat_enabled?: boolean; vat_rate?: number; tin?: string | null; logo_url?: string | null;
    // Nothing dated on or before this can change (migration 0060).
    books_closed_until?: string | null;
    // Default days to pay an invoice (migration 0062).
    payment_terms_days?: number | null;
    expiry_warning_days?: number; allow_expired_sale?: boolean;
    cashier_returns?: 'none' | 'same_day_own' | 'any';
    shift_rules?: Partial<ShiftRules>;
    // The account customers pay into: printed on invoices with a balance,
    // quotes, proformas and every payment request (migration 0028).
    bank_details?: { bank_name?: string; account_name?: string; account_number?: string };
    // Smart reorder suggestions (migration 0034).
    reorder_z?: number; reorder_cover_days?: number; reorder_default_lead_days?: number;
    // E-invoicing (NRS) readiness (migration 0035).
    rc_number?: string | null; address?: string | null;
    // Cashiers must take transfers through confirmed "Pay by transfer" (0058).
    require_confirmed_transfer?: boolean;
  }) =>
    del(supabase.from('tenants').update(patch).eq('id', id)),
};

// ============================================================
// BRANCHES (multi_branch tenants only)
// ============================================================
export interface Branch { id: string; name: string; address: string | null; is_active: boolean; }
export const branches = {
  list: () => run<Branch[]>(supabase.from('branches').select('*').order('name')),
  create: (b: { name: string; address?: string | null }) => run<Branch>(supabase.from('branches').insert(b).select().single()),
  update: (id: string, b: Partial<Branch>) => run<Branch>(supabase.from('branches').update(b).eq('id', id).select().single()),
  setActive: (id: string, is_active: boolean) => del(supabase.from('branches').update({ is_active }).eq('id', id)),
  // Admin only: moves the admin's own "working at" branch, which decides
  // where their sales, purchases and production are recorded.
  setMine: (id: string) => rpcVoid('set_my_branch', { p_branch: id }),
};

// ============================================================
// STOCK TRANSFERS — move stock between branches at its FIFO cost
// ============================================================
export interface StockTransfer {
  id: string; from_branch_id: string; to_branch_id: string;
  product_kind: 'material' | 'finished_good'; product_id: string;
  qty: number; total_cost: number; note: string | null;
  created_by: string | null; created_at: string;
}
export const transfers = {
  list: () => runAll<StockTransfer>((f, t) =>
    supabase.from('stock_transfers').select('*').order('created_at', { ascending: false }).range(f, t)),
  // Without batchId only sellable stock moves (expired/held stays put); with
  // it, exactly that batch moves whatever its state (0022).
  create: (p: { fromBranchId: string; toBranchId: string; kind: 'material' | 'finished_good'; productId: string; qty: number; note?: string | null; batchId?: string | null }) =>
    rpc<string>('transfer_stock', {
      p_from: p.fromBranchId, p_to: p.toBranchId, p_kind: p.kind,
      p_product: p.productId, p_qty: p.qty, p_note: p.note ?? null,
      ...(p.batchId ? { p_batch: p.batchId } : {}),
    }),
};

// ============================================================
// SMART REORDER (migration 0034, Phase 7a) — raw materials only. A
// "produce" suggestion for finished goods, checked against the BOM's
// feasibility, is deliberately not built yet — see HANDOVER.md.
// ============================================================
export interface ReorderSuggestion {
  // 'finished_good' rows are a shop's own products (0050), bought
  // through Quick Purchase rather than a purchase order.
  product_kind: 'material' | 'finished_good';
  product_id: string; name: string; unit: string | null; branch_id: string;
  daily_usage: number; daily_stddev: number; on_hand: number; on_order: number;
  lead_time_days: number; supplier_id: string | null; supplier_name: string | null;
  safety_stock: number; reorder_point: number; cover_days: number;
  suggested_qty: number; reason: string;
}
export interface ReorderOrdersResult {
  created: { supplier_id: string; purchase_order_id: string }[];
  skipped: { material_id: string; name: string }[];
}

export const reorder = {
  suggestions: (branchId?: string | null) =>
    rpc<ReorderSuggestion[]>('reorder_suggestions', branchId ? { p_branch: branchId } : undefined),
  // p_material_ids narrows which suggested materials to order; omit to
  // order everything currently suggested.
  createOrders: (materialIds?: string[] | null, branchId?: string | null) =>
    rpc<ReorderOrdersResult>('create_reorder_purchase_orders', {
      p_material_ids: materialIds ?? null, ...(branchId ? { p_branch: branchId } : {}),
    }),
};

// ============================================================
// ALERTS BELL + DAYS OF STOCK LEFT (migration 0068)
// Each section is only there for roles that can act on it.
// ============================================================
export interface AlertsSummary {
  debts?: { count: number; total: number; top: { id: string; doc_no: string | null; name: string; amount: number; days: number }[] };
  bills?: { count: number; total: number; top: { id: string; name: string; amount: number; due: string }[] };
  expiring?: { count: number; expired: number; top: { id: string; name: string; batch_no: string | null; expiry_date: string; qty: number; kind: 'product' | 'material' }[] };
  bank?: { count: number; statements: number };
}
export interface SalesRate { finished_good_id: string; daily_avg: number; sold_28: number; }

export const alerts = {
  summary: () => rpc<AlertsSummary>('alerts_summary'),
  // Units sold a day over 28 days; branch null = the whole business.
  salesRate: (branchId?: string | null) => rpc<SalesRate[]>('product_sales_rate', { p_branch: branchId ?? null }),
};

// ============================================================
// CASH AHEAD (migration 0069): 13 weeks forward, from the books.
// ============================================================
export const cashAhead = {
  forecast: (weeks = 13) => rpc<import('./forecast').Forecast>('cash_forecast', { p_weeks: weeks }),
};

// ============================================================
// MONDAY BRIEF (migration 0070)
// ============================================================
export const brief = {
  get: () => rpc<import('./brief').BriefData>('weekly_brief'),
};

// ============================================================
// FINANCIAL PASSPORT (migration 0072)
// ============================================================
export interface PassportPart { key: string; label: string; points: number; max: number; detail: string; }
export interface PassportSnapshot {
  version: number;
  business: { name: string; rc_number: string | null; address: string | null; type: string; on_profixbook_since: string };
  as_of: string;
  score: number;
  band: 'Strong' | 'Good' | 'Fair' | 'Building';
  parts: PassportPart[];
  figures: {
    sales_6m: number; sales_12m: number; gross_margin_pct: number | null;
    avg_balance_90d: number; lowest_balance_90d: number; free_cash_month: number;
    owed_by_customers: number; months_of_data: number;
  };
  monthly_sales: { month: string; sales: number }[];
  bank: { statements: number; lines: number; matched: number; from: string | null; to: string | null };
  safe_loan: { amount: number; months: number; rate_pct: number; monthly_payment: number };
}
export interface PassportIssued {
  id: string; token: string; lender_name: string | null; score: number; band: string; safe_loan: number;
  issued_at: string; expires_at: string; revoked_at: string | null; views: number; last_viewed_at: string | null;
}
export type PassportStatus = 'valid' | 'changed' | 'revoked' | 'expired' | 'not_found' | 'error';
export interface PassportCheck {
  status: PassportStatus;
  snapshot?: PassportSnapshot | null;
  fingerprint?: string;
  hash?: string;
  issued_at?: string; expires_at?: string; revoked_at?: string | null; lender_name?: string | null;
}

async function invokeFn<T>(name: string, body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke(name, { body });
  if (error) throw new Error(error.message);
  if (data?.error) throw new Error(data.error);
  return data as T;
}

export const passport = {
  preview: () => rpc<PassportSnapshot>('passport_snapshot'),
  list: () => rpc<PassportIssued[]>('passport_list'),
  issue: (lenderName: string | null, days: number, consent: boolean) =>
    invokeFn<{ id: string; token: string; expires_at: string; hash: string }>('passport-issue', { lender_name: lenderName, days, consent }),
  revoke: (id: string) => rpcVoid('passport_revoke', { p_id: id }),
  // The exact signed copy of one issued link, for the PDF. Read through the
  // owner's own table access, so it doesn't count as a lender view.
  signed: async (id: string) => {
    const { data, error } = await supabase.from('passports')
      .select('snapshot_text, hash, token, issued_at, expires_at, lender_name').eq('id', id).single();
    if (error) throw new Error(error.message);
    return { ...data, snapshot: JSON.parse(data.snapshot_text) as PassportSnapshot } as {
      snapshot: PassportSnapshot; hash: string; token: string; issued_at: string; expires_at: string; lender_name: string | null;
    };
  },
  // Public: what a lender's link opens. No sign-in needed.
  check: (token: string) => invokeFn<PassportCheck>('passport-verify', { token }),
};

export const passportLink = (token: string) => `${window.location.origin}/passport/${token}`;

// ============================================================
// E-INVOICING (NRS) READINESS (migration 0035, Phase 7c)
//
// Nigeria's e-invoicing mandate isn't enforced yet and needs an
// accredited provider ProfixBook hasn't chosen — so there's no submission
// here, only a readiness score for the master data a future provider
// will want (business TIN/RC number/address, a B2B customer's TIN, a
// product's tax category and classification code).
// ============================================================
export interface EinvoiceReadiness {
  overall_percent: number;
  business: { tin: boolean; rc_number: boolean; address: boolean };
  products: { total: number; ready: number };
  customers_b2b: { total: number; ready: number };
}

export const compliance = {
  einvoiceReadiness: () => rpc<EinvoiceReadiness>('einvoice_readiness'),
};

// ============================================================
// ASK PROFIXBOOK — an AI assistant over the app's own data (migration
// 0036, Phase 7b)
//
// The `assistant` Edge Function is the only thing that calls Claude —
// it runs every tool call as the asking user's own login, so a role's
// normal restrictions (what they can see, which branch) apply exactly as
// they would from the UI. This module never talks to the model directly.
// ============================================================
export interface AssistantQuota { enabled: boolean; used: number; limit: number; remaining: number; }
export interface AssistantResponse { answer?: string; quota?: { used: number; limit: number; remaining: number }; messages?: any[]; }

export const assistant = {
  quota: () => rpc<AssistantQuota>('assistant_quota'),
  ask: async (question: string, history?: any[]): Promise<AssistantResponse> => {
    const { data, error } = await supabase.functions.invoke('assistant', { body: { question, history } });
    if (error) throw new Error(error.message);
    if (data?.error) throw new Error(data.error);
    return data as AssistantResponse;
  },
};

// ============================================================
// SHIFTS AND CASH-UP (migration 0026)
//
// create_sale/record_sale_payment/create_sale_return/spend_store_credit
// all tag the caller's open shift server-side on their own — nothing here
// needs to pass a shift id into a sale. This module only covers opening
// and closing a till, pay-ins/pay-outs, and the two reports.
// ============================================================
export interface Register { id: string; branch_id: string; name: string; is_active: boolean; }
export interface ShiftRules {
  required_for: string[];   // e.g. ["sales"] once an admin turns it on
  blind_count: boolean;
  variance_alert: number;
  pay_out_limit: number;
}
export interface ShiftExpected {
  cash: number; opening_float: number; cash_sales?: number; deposit_cash?: number;
  pay_in: number; pay_out: number; drop: number;
  transfer?: number; card?: number; store_credit?: number;
}
export interface ShiftReport {
  shift_id: string; register_id: string; branch_id: string;
  opened_by: string; opened_at: string; opening_float: number;
  status?: 'open' | 'closed';
  doc_no?: string | null; closed_by?: string | null; closed_at?: string | null;
  sales_count: number; sales_total: number; discount_total: number; refunds_total: number;
  expected: ShiftExpected;
  counted_cash?: number | null; counted_breakdown?: Record<string, number> | null;
  variance?: number | null; notes?: string | null;
  // Z report only (0056): names to print, credit given, cash movements.
  credit_given?: number;
  cash_movements?: { kind: 'pay_in' | 'pay_out' | 'drop'; amount: number; reason: string   // Confirmed transfers on this till by provider (0058), added by the app.
  confirmed?: { provider: string; total: number; count: number }[];
}[];
  business_name?: string | null; branch_name?: string | null; register_name?: string | null;
  opened_by_name?: string | null; closed_by_name?: string | null;
}

export const registers = {
  list: () => run<Register[]>(supabase.from('registers').select('*').order('name')),
  create: (name: string, branchId: string) =>
    run<Register>(supabase.from('registers').insert({ name: name.trim(), branch_id: branchId }).select().single()),
  setActive: (id: string, is_active: boolean) => del(supabase.from('registers').update({ is_active }).eq('id', id)),
};

export const shifts = {
  // null if the caller has no open till right now.
  myOpenShiftId: () => rpc<string | null>('current_open_shift'),
  open: (registerId: string, float: number) => rpc<string>('open_shift', { p_register: registerId, p_float: float }),
  // expenseTypeId: money paid out for a business cost also becomes an
  // expense (migration 0060).
  addCashMovement: (kind: 'pay_in' | 'pay_out' | 'drop', amount: number, reason: string,
                    approval?: { userId: string; pin: string } | null, expenseTypeId?: string | null) =>
    approvalArgs(approval).then(args => rpc<string>('add_cash_movement', {
      p_kind: kind, p_amount: amount, p_reason: reason, ...args,
      ...(expenseTypeId ? { p_expense_type: expenseTypeId } : {}),
    })),
  xReport: (shiftId?: string) => rpc<ShiftReport>('x_report', shiftId ? { p_shift: shiftId } : undefined),
  zReport: (shiftId: string) => rpc<ShiftReport>('z_report', { p_shift: shiftId }),
  close: (countedCash: number, breakdown?: Record<string, number> | null, notes?: string | null) =>
    rpc<ShiftReport>('close_shift', { p_counted_cash: countedCash, p_breakdown: breakdown ?? null, p_notes: notes ?? null }),
};

// Generic CRUD over the three lookup tables (payment/expense/customer types)
export type LookupTable = 'payment_types' | 'expense_types' | 'customer_types';
export const lookupsAdmin = {
  add: (table: LookupTable, name: string) => del(supabase.from(table).insert({ name })),
  rename: (table: LookupTable, id: string, name: string) => del(supabase.from(table).update({ name }).eq('id', id)),
  remove: (table: LookupTable, id: string) => del(supabase.from(table).delete().eq('id', id)),
};

// ============================================================
// AUDIT LOG (migration 0033, Phase 6f)
//
// audit_logs is append-only and read-only from the app — there's no
// write function here at all. log_audit() (called from inside sensitive
// engine RPCs since migration 0021 — voids, returns, discounts, shift
// variance, batch write-offs/recalls) and audit_row_change() (a trigger
// on config tables that have no RPC of their own: profiles, tenants,
// branches, the lookup tables, price lists) are the only two writers.
// ============================================================
export interface AuditLogEntry {
  id: number; tenant_id: string; user_id: string | null;
  action: string; entity: string | null; entity_id: string | null;
  meta: Record<string, any> | null; created_at: string;
}

// What cashiers did at the till that the owner should see (migration
// 0054): credit given, and returns a manager approved. Admin only, like
// the audit log it reads from.
export interface TillWatchEntry {
  id: number | string; created_at: string; user_id: string | null; action: 'till_credit_sale' | 'till_return_approved';
  entity_id: string | null; meta: Record<string, any> | null;
}
export const tillWatch = {
  recent: (days = 7) => run<TillWatchEntry[]>(supabase.from('audit_logs')
    .select('id, created_at, user_id, action, entity_id, meta')
    .in('action', ['till_credit_sale', 'till_return_approved'])
    .gte('created_at', new Date(Date.now() - days * 86_400_000).toISOString())
    .order('created_at', { ascending: false }).limit(30)),
  customerNames: (ids: string[]) => ids.length === 0 ? Promise.resolve([] as Pick<Customer, 'id' | 'first_name' | 'last_name' | 'company_store'>[])
    : run<Pick<Customer, 'id' | 'first_name' | 'last_name' | 'company_store'>[]>(
      supabase.from('customers').select('id, first_name, last_name, company_store').in('id', ids)),
};

export const auditLog = {
  list: (opts: { from?: string; to?: string } = {}) =>
    runAll<AuditLogEntry>((f, t) => {
      let q = supabase.from('audit_logs').select('*')
        .order('created_at', { ascending: false }).order('id', { ascending: false });
      if (opts.from) q = q.gte('created_at', opts.from);
      if (opts.to) q = q.lte('created_at', opts.to);
      return q.range(f, t);
    }),
};

export const profileApi = {
  updateName: (id: string, full_name: string) => del(supabase.from('profiles').update({ full_name }).eq('id', id)),
  changePassword: async (password: string) => {
    const r = await supabase.auth.updateUser({ password });
    if (r.error) throw new Error(r.error.message);
  },
};

// ---- Logo upload → Supabase Storage, returns public data URL ----
export const branding = {
  uploadLogo: async (tenantId: string, file: File): Promise<string> => {
    const ext = file.name.split('.').pop()?.toLowerCase() === 'jpg' ? 'jpeg' : (file.name.split('.').pop()?.toLowerCase() || 'png');
    const path = `${tenantId}/logo.${ext}`;
    const up = await supabase.storage.from('logos').upload(path, file, { upsert: true, contentType: file.type });
    if (up.error) throw new Error(up.error.message);
    const { data } = supabase.storage.from('logos').getPublicUrl(path);
    return data.publicUrl;
  },
  // Fetch an image URL and return a data URL (jsPDF needs base64, not a URL).
  toDataUrl: async (url: string): Promise<string> => {
    const res = await fetch(url);
    const blob = await res.blob();
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onloadend = () => resolve(r.result as string);
      r.onerror = reject;
      r.readAsDataURL(blob);
    });
  },
};

// ============================================================
// SUPER ADMIN (platform owner)
// ============================================================
export interface PlatformTenant {
  id: string; name: string; plan: string; is_active: boolean;
  created_at: string; users: number; sales_count: number; revenue: number;
}
export interface PlatformOverviewStats {
  total_tenants: number; active_tenants: number; trial_tenants: number; suspended_tenants: number;
  signups_this_month: number; revenue_this_month: number; open_tickets: number; churned_this_month: number;
}
export interface PlatformSignupPoint { month: string; signups: number; }
export interface PlatformRevenuePoint { month: string; revenue: number; }
export interface PlatformPlanCount { plan: string; tenant_count: number; }
export interface PlatformPayment {
  id: string; tenant_id: string; tenant_name: string; plan: string; amount: number;
  provider: string; status: string; reference: string | null; created_at: string; current_period_end: string | null;
}
export interface PlatformAttentionItem {
  tenant_id: string; tenant_name: string;
  kind: 'ticket_waiting' | 'unconfirmed_owner' | 'trial_expiring' | 'renewal_due' | 'past_due';
  detail: string; at: string;
  // The ticket, for kind 'ticket_waiting' (migration 0049).
  ref_id?: string | null;
}
export interface PlatformTenantDetail {
  tenant: Record<string, any>; profiles: Record<string, any>[]; branches: Record<string, any>[];
  payments: Record<string, any>[]; recent_activity: Record<string, any>[];
}
export interface PlatformTenantNote { id: string; body: string; created_at: string; }
export interface PlatformTenantInvite { id: string; email: string; role: string; status: string; created_at: string; }
export type SupportCategory = 'billing' | 'bug' | 'feature_request' | 'account' | 'stock_data' | 'other';
export const SUPPORT_CATEGORIES: { id: SupportCategory; label: string }[] = [
  { id: 'billing', label: 'Billing and payments' },
  { id: 'bug', label: "Something's not working" },
  { id: 'stock_data', label: 'Stock or sales figures look wrong' },
  { id: 'account', label: 'Account and access' },
  { id: 'feature_request', label: 'Feature request' },
  { id: 'other', label: 'Something else' },
];
export interface SupportTicket {
  id: string; tenant_id: string; tenant_name?: string; subject: string; category: SupportCategory;
  status: 'open' | 'in_progress' | 'resolved' | 'closed'; priority: string;
  created_at: string; updated_at: string; message_count?: number; last_message_at?: string | null;
  // Who spoke last and what's unread (migration 0049). Optional until it has run.
  last_sender?: 'tenant' | 'admin' | null;
  tenant_unread?: boolean;
  // Admin queue only (platform_tickets).
  awaiting_reply?: boolean; unread?: boolean;
  // The business's plan (0050): Business and Enterprise get priority support.
  tenant_plan?: string;
  created_by?: string | null; created_by_name?: string | null; created_by_email?: string | null;
}
// A read-only look inside one business, for diagnosing a support issue
// (platform_tenant_snapshot, migration 0049).
export interface PlatformSnapshotUser {
  id: string; full_name: string | null; email: string | null; phone: string | null; role: string;
  is_active: boolean; last_sign_in_at: string | null; email_confirmed_at: string | null; created_at: string;
}
export interface PlatformStockIssue {
  kind: 'finished_good' | 'material'; id: string; name: string; unit: string | null;
  on_record: number; in_batches: number; in_ledger: number;
}
export interface PlatformSnapshot {
  access: { can_write: boolean; reason: 'suspended' | 'trial_expired' | 'plan_expired' | null };
  counts: { products: number; materials: number; customers: number; suppliers: number; sales: number; purchases: number; branches: number };
  last_sale_at: string | null; last_activity_at: string | null;
  users: PlatformSnapshotUser[];
  stock_issues: PlatformStockIssue[];
  recent_sales: { id: string; doc_no: string | null; transaction_date: string; total_amount: number; amount_paid: number; balance: number; payment_status: string; voided: boolean; created_at: string }[];
  recent_purchases: { id: string; doc_no: string | null; purchase_date: string; total_amount: number; total_paid: number; balance: number; status: string | null; voided: boolean; created_at: string }[];
  recent_audit: { id: number; action: string; entity: string | null; entity_id: string | null; meta: Record<string, any> | null; created_at: string; actor: string | null }[];
}
// A crash or unexpected server error, grouped (migration 0075).
export interface AppErrorRow {
  id: string; kind: 'crash' | 'script' | 'server'; message: string; stack: string | null; page: string | null;
  app_version: string | null; device: string | null; status: 'open' | 'fixed';
  times: number; first_seen: string; last_seen: string; businesses: string[];
}
export interface SupportAttachment {
  id: string; file_name: string; storage_path: string; content_type: string | null;
}
export interface SupportTicketMessage {
  id: string; sender_type: 'tenant' | 'admin'; sender_name?: string; body: string; created_at: string;
  attachments?: SupportAttachment[];
}

export const platform = {
  isAdmin: () => rpc<boolean>('is_platform_admin'),
  tenants: () => rpc<PlatformTenant[]>('platform_tenants'),
  setActive: (tenantId: string, active: boolean) => rpcVoid('platform_set_active', { p_tenant: tenantId, p_active: active }),
  appErrors: () => rpc<AppErrorRow[]>('platform_app_errors'),
  openErrorCount: () => rpc<number>('platform_open_error_count'),
  setErrorFixed: (id: string, fixed: boolean) => rpcVoid('platform_set_error_fixed', { p_id: id, p_fixed: fixed }),
  overviewStats: () => rpc<PlatformOverviewStats>('platform_overview_stats'),
  signupsSeries: (months = 12) => rpc<PlatformSignupPoint[]>('platform_signups_series', { p_months: months }),
  revenueSeries: (months = 12) => rpc<PlatformRevenuePoint[]>('platform_revenue_series', { p_months: months }),
  planDistribution: () => rpc<PlatformPlanCount[]>('platform_plan_distribution'),
  payments: (tenantId?: string) => rpc<PlatformPayment[]>('platform_payments', { p_tenant_id: tenantId ?? null }),
  needsAttention: () => rpc<PlatformAttentionItem[]>('platform_needs_attention'),
  tenantDetail: (id: string) => rpc<PlatformTenantDetail>('platform_tenant_detail', { p_tenant_id: id }),
  extendTrial: (id: string, days = 7) => rpcVoid('platform_extend_trial', { p_tenant_id: id, p_days: days }),
  changePlan: (id: string, plan: string, expiresAt?: string) =>
    rpcVoid('platform_change_plan', { p_tenant_id: id, p_plan: plan, p_expires_at: expiresAt ?? null }),
  // Set at signup; only the platform admin can change it afterwards (0045).
  changeBusinessType: (id: string, businessType: 'retail' | 'manufacturing') =>
    rpcVoid('platform_set_business_type', { p_tenant_id: id, p_business_type: businessType }),
  setProfileActive: (profileId: string, active: boolean) =>
    rpcVoid('platform_set_profile_active', { p_profile_id: profileId, p_active: active }),
  tenantNotes: (tenantId: string) => rpc<PlatformTenantNote[]>('platform_tenant_notes', { p_tenant_id: tenantId }),
  addTenantNote: (tenantId: string, body: string) =>
    rpcVoid('platform_add_tenant_note', { p_tenant_id: tenantId, p_body: body }),
  tenantInvites: (tenantId: string) => rpc<PlatformTenantInvite[]>('platform_tenant_invites', { p_tenant_id: tenantId }),
  cancelInvite: (inviteId: string) => rpcVoid('platform_cancel_invite', { p_invite_id: inviteId }),
  resendConfirmation: async (email: string): Promise<void> => {
    const { error } = await supabase.auth.resend({ type: 'signup', email });
    if (error) throw new Error(error.message);
  },
  tickets: (status?: string, tenantId?: string) =>
    rpc<SupportTicket[]>('platform_tickets', { p_status: status ?? null, ...(tenantId ? { p_tenant_id: tenantId } : {}) }),
  ticket: async (id: string): Promise<SupportTicket | null> =>
    (await rpc<SupportTicket[]>('platform_tickets', { p_status: null, p_ticket_id: id }))[0] ?? null,
  ticketMessages: (id: string) => rpc<SupportTicketMessage[]>('platform_ticket_messages', { p_ticket_id: id }),
  // Returns the new message's id (0049), so files can be attached to it.
  replyTicket: async (id: string, body: string): Promise<string> => {
    const messageId = await rpc<string>('platform_reply_ticket', { p_ticket_id: id, p_body: body });
    notifyTicket(id, 'admin_reply');
    return messageId;
  },
  updateTicketStatus: (id: string, status: string) => rpcVoid('platform_update_ticket_status', { p_ticket_id: id, p_status: status }),
  markTicketSeen: (id: string) => rpcVoid('platform_mark_ticket_seen', { p_ticket_id: id }),
  // Same private bucket and per-business folder as a customer's own
  // upload; the RPC checks the folder matches the ticket's business.
  uploadTicketAttachment: async (tenantId: string, ticketId: string, messageId: string, file: File): Promise<void> => {
    const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_');
    const path = `${tenantId}/${ticketId}/${Date.now()}-${safeName}`;
    const up = await supabase.storage.from('ticket-attachments').upload(path, file, { contentType: file.type });
    if (up.error) throw new Error(up.error.message);
    await rpc('platform_add_ticket_attachment', {
      p_message_id: messageId, p_file_name: file.name, p_storage_path: path,
      p_content_type: file.type || null, p_size: file.size,
    });
  },
  openTicket: async (tenantId: string, subject: string, category: SupportCategory, body: string): Promise<string> => {
    const ticketId = await rpc<string>('platform_open_ticket', { p_tenant_id: tenantId, p_subject: subject, p_category: category, p_body: body });
    notifyTicket(ticketId, 'admin_reply');
    return ticketId;
  },
  snapshot: (tenantId: string) => rpc<PlatformSnapshot>('platform_tenant_snapshot', { p_tenant_id: tenantId }),
  // Sends Supabase's own reset email straight from the browser (works for
  // any address with the public key), then leaves a trail on the business.
  sendPasswordReset: async (tenantId: string, email: string): Promise<void> => {
    const { error } = await supabase.auth.resetPasswordForEmail(email, { redirectTo: `${window.location.origin}/reset-password` });
    if (error) throw new Error(error.message);
    await rpcVoid('platform_log_action', { p_tenant_id: tenantId, p_action: 'platform.password_reset_sent', p_meta: { email } }).catch(() => {});
  },
  logConfirmationResent: (tenantId: string, email: string) =>
    rpcVoid('platform_log_action', { p_tenant_id: tenantId, p_action: 'platform.confirmation_resent', p_meta: { email } }).catch(() => {}),
  // "View as" (platform-impersonate Edge Function): a one-time sign-in
  // link for one team member, opened in a new tab so the admin's own
  // session is never touched. Every call is logged against that
  // member's own business — see the function's own header comment.
  impersonate: async (profileId: string, reason?: string): Promise<{ url: string; viewedAs: string }> => {
    const { data, error } = await supabase.functions.invoke('platform-impersonate', { body: { profileId, reason } });
    if (error) throw new Error((data as any)?.error ?? error.message);
    if (data?.error) throw new Error(data.error);
    return data;
  },
};

// ============================================================
// SUPPORT (tenant-facing — file and follow up on a ticket)
// ============================================================
// Best-effort email notification (ticket-notify Edge Function, deployed
// separately — see its own header comment). Never awaited by a caller,
// never lets a missing deploy or a missing RESEND_API_KEY block the
// reply itself from going through.
const notifyTicket = (ticketId: string, trigger: 'ticket_opened' | 'tenant_reply' | 'admin_reply') => {
  supabase.functions.invoke('ticket-notify', { body: { ticketId, trigger } }).catch(() => {});
};

export const support = {
  myTickets: () => runAll<SupportTicket>((f, t) =>
    supabase.from('support_tickets').select('*').order('created_at', { ascending: false }).range(f, t)),
  ticket: (ticketId: string) => run<SupportTicket>(supabase.from('support_tickets').select('*').eq('id', ticketId).single()),
  myThread: (ticketId: string) => runAll<SupportTicketMessage & { ticket_id: string }>((f, t) =>
    supabase.from('support_ticket_messages').select('*, support_ticket_attachments(*)').eq('ticket_id', ticketId).order('created_at').range(f, t))
    .then(rows => rows.map(r => ({ ...r, attachments: (r as any).support_ticket_attachments ?? [] }))),
  create: async (subject: string, category: SupportCategory, body: string): Promise<{ ticket: SupportTicket; messageId: string }> => {
    const ticket = await run<SupportTicket>(supabase.from('support_tickets').insert({ subject, category }).select().single());
    const message = await run<{ id: string }>(supabase.from('support_ticket_messages').insert({ ticket_id: ticket.id, sender_type: 'tenant', body }).select().single());
    notifyTicket(ticket.id, 'ticket_opened');
    return { ticket, messageId: message.id };
  },
  // Opening a ticket clears its "new reply" flag (0049). Silent on a
  // database that hasn't run it yet.
  markSeen: (ticketId: string) => rpcVoid('mark_ticket_seen', { p_ticket_id: ticketId }).catch(() => {}),
  // How many tickets have a support reply this business hasn't read.
  unreadCount: async (): Promise<number> => {
    const { count, error } = await supabase.from('support_tickets').select('id', { count: 'exact', head: true }).eq('tenant_unread', true);
    return error ? 0 : count ?? 0;
  },
  reply: async (ticketId: string, body: string): Promise<string> => {
    const message = await run<{ id: string }>(
      supabase.from('support_ticket_messages').insert({ ticket_id: ticketId, sender_type: 'tenant', body }).select().single());
    notifyTicket(ticketId, 'tenant_reply');
    return message.id;
  },
  // Attachments live in a private bucket, one folder per tenant (same
  // pattern as delivery-proofs), so viewing one always needs a signed URL.
  uploadAttachment: async (tenantId: string, ticketId: string, messageId: string, file: File): Promise<void> => {
    const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_');
    const path = `${tenantId}/${ticketId}/${Date.now()}-${safeName}`;
    const up = await supabase.storage.from('ticket-attachments').upload(path, file, { contentType: file.type });
    if (up.error) throw new Error(up.error.message);
    await run(supabase.from('support_ticket_attachments').insert({
      message_id: messageId, file_name: file.name, storage_path: path, content_type: file.type, size_bytes: file.size,
    }).select().single());
  },
  attachmentUrl: async (path: string): Promise<string> => {
    const signed = await supabase.storage.from('ticket-attachments').createSignedUrl(path, 60 * 60);
    if (signed.error) throw new Error(signed.error.message);
    return signed.data.signedUrl;
  },
};

// ============================================================
// BILLING (Paystack) — public key in the browser, secret key in the
// Edge Function. After Popup success we verify server-side.
// ============================================================
// Prices (0052). The database holds the same list in plan_list_price()
// and is what a payment is actually checked against; these numbers are
// for display. Founding customers (the first 60 to pay) pay the lower of
// plan_founding_price() and the list price for life.
//
// The feature split below is real, not just marketing copy: it matches
// FEATURE_LEVEL in features.ts and feature_level() in the database, and
// plan_user_limit()/plan_branch_limit()/plan_product_limit()/
// plan_monthly_sales_limit()/plan_assistant_limit() enforce the counts.
// Free is where a trial lands if nobody pays, so it has to be useful on
// its own; Growth is the first paid step.
export const PLANS = [
  { id: 'free',     name: 'Free',     price: 0,     users: 1,  blurb: 'The owner, one shop', features: ['Point of sale that works offline', 'Stock and real profit', 'PDF invoices and receipts', 'Import from Excel or CSV', 'VAT', 'Profit & Loss, sales and stock reports', '50 products, 100 sales a month', 'Owner only, 1 branch'] },
  { id: 'growth',   name: 'Growth',   price: 5500,  users: 5,  blurb: 'A growing team', features: ['Everything in Free, with no product or sales limits', 'Payment reminders to debtors', 'Debtors by how late, customer statements', 'Repeat expenses', 'Batch & expiry tracking (NAFDAC)', 'Price lists & discounts', 'Quotes, purchase orders & deliveries', 'Smart reorder suggestions and days of stock left', 'Monday brief: what to do this week', 'Ask ProfixBook: 20 questions a month', '5 users, up to 3 branches'] },
  { id: 'business', name: 'Business', price: 16500, users: 15, blurb: 'Branches and full accounts', features: ['Everything in Growth', 'Unlimited branches', '15 staff accounts', 'Bank & Cash, cash flow and balance sheet', 'Bank statement checking', 'Bank check: problems explained in plain words', 'Cash ahead: can I afford it?', 'Financial Passport for lenders', 'Accountant pack', 'Priority WhatsApp support', 'Ask ProfixBook: 100 questions a month', 'Automatic payment confirmation', 'Custom fields & e-invoicing readiness'] },
] as const;

/** The plans you pay for (Free has no checkout). */
export const PAID_PLAN_IDS = ['growth', 'business'] as const;

export type BillingInterval = 'monthly' | 'annual';
/** Annual billing: pay for 10 months, get 12. Mirrors confirm_subscription_payment(). */
export const ANNUAL_MONTHS_CHARGED = 10;
export const FOUNDING_SPOTS = 60;

export interface MyBilling {
  founding_number: number | null;
  founding_since: string | null;
  spots_left: number;
  prices: Record<'growth' | 'business', number>;
}

export interface PlanUsage {
  plan: string;
  product_limit: number | null;
  products: number;
  materials: number;
  sales_limit: number | null;
  sales_this_month: number;
}

export const billing = {
  verify: async (reference: string, plan: string, interval: BillingInterval): Promise<{ success?: boolean; error?: string; expires?: string; founding_number?: number | null }> => {
    const { data, error } = await supabase.functions.invoke('paystack-verify', { body: { reference, plan, interval } });
    if (error) {
      // supabase-js hides the function's own message behind a generic one.
      try { const body = await (error as any).context?.json?.(); if (body?.error) return { error: body.error }; } catch { /* fall through */ }
      return { error: error.message };
    }
    return data;
  },
  mine: async (): Promise<MyBilling> => {
    const { data, error } = await supabase.rpc('my_billing');
    if (error) throw error;
    return data as MyBilling;
  },
  /** How much of Free's caps this business has used (limits are null off Free). */
  usage: async (): Promise<PlanUsage> => {
    const { data, error } = await supabase.rpc('my_plan_usage');
    if (error) throw error;
    return data as PlanUsage;
  },
  /** Public, works logged out: how many founding-price spots remain. */
  spotsLeft: async (): Promise<number | null> => {
    const { data, error } = await supabase.rpc('founding_spots_left');
    if (error) return null;
    return data as number;
  },
};

// ============================================================
// AUTOMATIC PAYMENT CONFIRMATION (migration 0027, Phase 5a)
//
// Each business connects its OWN Paystack account — money never passes
// through ProfixBook. Connecting and reading back the secret both happen
// inside Edge Functions; the app only ever sees integration_status()'s
// public-facing shape (status + public key, never the secret).
// ============================================================
export type PaymentProvider = 'paystack' | 'monnify' | 'opay';
export interface ConnectedProvider {
  provider: PaymentProvider; status: 'pending' | 'live' | 'error'; is_default: boolean;
  public_key: string | null; last_verified_at: string | null;
  environment?: 'sandbox' | 'live' | null; contract_code?: string | null;
  // Setup progress (migration 0059).
  webhook_seen_at?: string | null; payments_count?: number;
}
export interface IntegrationStatus {
  connected: boolean;
  status: 'not_connected' | 'pending' | 'live' | 'error';
  public_key: string | null;
  last_verified_at: string | null;
  // Several providers per business (migration 0057). Optional so the app
  // still works against a database that hasn't run it.
  default_provider?: PaymentProvider | null;
  providers?: ConnectedProvider[];
}
export interface PaymentLink {
  id: string; sales_order_id: string; provider_ref: string; url: string;
  amount: number; status: 'pending' | 'paid' | 'expired' | 'cancelled'; created_at: string;
}

// Confirmed "Pay by transfer" at the till (migration 0058).
export interface TillPayment {
  id: string; provider: PaymentProvider; provider_ref: string; amount: number;
  account_number: string | null; account_name: string | null; bank_name: string | null; pay_url: string | null;
  expires_at: string | null; status: 'pending' | 'paid' | 'cancelled' | 'expired' | 'used';
  sales_order_id: string | null; paid_at: string | null; created_at: string;
}
export interface IncomingPayment {
  id: string; provider: string; provider_ref: string; amount: number; payer_name: string | null; payer_account: string | null;
  channel: string | null; received_at: string; match_status: 'auto' | 'suggested' | 'manual' | 'unmatched' | 'ignored';
  sales_order_id: string | null; till_payment_id?: string | null;
  sales_orders?: { doc_no: string | null; customer_id: string | null } | null;
}
export const tillPayments = {
  create: async (amount: number, provider?: PaymentProvider): Promise<{ payment?: TillPayment; error?: string }> => {
    const { data, error } = await supabase.functions.invoke('till-payment-create', { body: { amount, ...(provider ? { provider } : {}) } });
    if (error) return { error: "Couldn't reach the payment service. Check your internet and try again." };
    return data ?? { error: 'No answer from the payment service.' };
  },
  status: async (id: string): Promise<{ status?: TillPayment['status']; payment?: TillPayment; shortBy?: number; error?: string }> => {
    const { data, error } = await supabase.functions.invoke('till-payment-status', { body: { id } });
    if (error) return { error: 'offline' };
    return data ?? { error: 'No answer.' };
  },
  cancel: (id: string) => rpcVoid('cancel_till_payment', { p_till_payment: id }),
  completeSale: (params: {
    tillPaymentId: string; customerId: string | null;
    items: { finished_good_id: string; quantity: number; unit_price: number; fg_batch_id?: string; discount_reason?: string | null }[];
    branchId?: string | null; orderDiscount?: number; approval?: { userId: string; pin: string } | null;
  }) => approvalArgs(params.approval).then(approval =>
    rpc<string>('complete_till_sale', {
      p_till_payment: params.tillPaymentId, p_customer: params.customerId, p_items: params.items,
      p_branch: params.branchId ?? null, p_order_discount: params.orderDiscount ?? 0, ...approval,
    })),
  shiftTotals: (shiftId: string) => rpc<{ provider: string; total: number; count: number }[]>('shift_confirmed_payments', { p_shift: shiftId }),
};
export const incomingPayments = {
  list: () => runAll<IncomingPayment>((f, t) => supabase.from('incoming_payments')
    .select('*, sales_orders(doc_no, customer_id)').order('received_at', { ascending: false }).range(f, t)),
};

export const payments = {
  integrationStatus: () => rpc<IntegrationStatus>('integration_status'),
  // provider 'paystack': { secretKey, publicKey }; 'monnify': { apiKey, secretKey, contractCode }
  connect: async (provider: PaymentProvider, keys: Record<string, string>): Promise<{ success?: boolean; error?: string }> => {
    const { data, error } = await supabase.functions.invoke('payments-connect', { body: { provider, ...keys } });
    if (error) return { error: "Couldn't reach the payment service. Check your internet and try again." };
    return data ?? { error: 'No answer from the payment service.' };
  },
  setDefault: (provider: PaymentProvider) => rpcVoid('set_default_payment_provider', { p_provider: provider }),
  disconnect: (provider: PaymentProvider) => rpcVoid('disconnect_payment_provider', { p_provider: provider }),
  // Uses the business's default provider unless one is named.
  createLink: async (saleId: string, provider?: PaymentProvider): Promise<{ success?: boolean; url?: string; reference?: string; provider?: PaymentProvider; expiresAt?: string | null; error?: string }> => {
    const { data, error } = await supabase.functions.invoke('payment-link-create', { body: { saleId, ...(provider ? { provider } : {}) } });
    if (error) return { error: "Couldn't create the pay link. Check your internet and try again." };
    return data ?? { error: 'No answer from the payment service.' };
  },
  linksForSale: (saleId: string) =>
    run<PaymentLink[]>(supabase.from('payment_links').select('*').eq('sales_order_id', saleId).order('created_at', { ascending: false })),
};

// NOTE: there is deliberately no client wrapper for seed_sample_data /
// seed_demo_data_for. Demo data is seeded ONLY by running the SQL directly
// in the Supabase editor, and only ever against the pitch account. Any UI
// path to it would let a real tenant seed a stranger's contacts into their
// own live data — see migration 0015.

// ============================================================
// SETUP CHECKLIST: what a new business has done so far.
// Head-only counts, so nothing but numbers comes back.
// ============================================================
export interface SetupStatus { products: number; staff: number; invites: number; sales: number; moneyStarted: number; }
const headCount = async (q: PromiseLike<{ count: number | null; error: any }>) => {
  const { count, error } = await q;
  if (error) throw new Error(error.message);
  return count ?? 0;
};
export const setupStatus = async (): Promise<SetupStatus> => {
  const [products, staff, invites, sales, moneyStarted] = await Promise.all([
    headCount(supabase.from('finished_goods').select('id', { count: 'exact', head: true })),
    headCount(supabase.from('profiles').select('id', { count: 'exact', head: true })),
    headCount(supabase.from('staff_invites').select('id', { count: 'exact', head: true }).eq('status', 'pending')),
    headCount(supabase.from('sales_orders').select('id', { count: 'exact', head: true })),
    headCount(supabase.from('money_accounts').select('id', { count: 'exact', head: true }).not('opening_date', 'is', null)).catch(() => 0),
  ]);
  return { products, staff, invites, sales, moneyStarted };
};
