import React, { useState, useMemo, useEffect, useRef } from 'react';
import {
  Search, Plus, Minus, Trash2, ShoppingCart, CheckCircle2, FileText, MessageCircle, X, CloudOff, ScanLine,
  Calculator, Delete, Undo2, Tag, ChevronUp, UserRound, PauseCircle, PlayCircle, Printer, HelpCircle,
  Banknote, Landmark, CreditCard, Clock3, Wallet, ShieldCheck, Share2,
  Copy, PiggyBank,
} from 'lucide-react';
import {
  sales as salesApi, finishedGoods as goodsApi, productGroups, deposits as depositsApi, ProductGroup, customers as customersApi, lookups, branding, stock, pricing, productUnits,
  FinishedGood, Customer, Lookup, StockLevel, SalesOrder, PriceList, PriceListItem, CustomerType, ProductUnit,
  customFieldDefs, CustomFieldDef, payments as paymentsApi, tillPayments, TillPayment, PaymentProvider, IntegrationStatus, TillAccount,
} from '../lib/api';
import { useQuery } from '../lib/hooks';
import { useToast } from '../lib/ToastContext';
import { useAuth } from '../lib/AuthContext';
import { todayIso } from '../lib/batches';
import { hasFeature } from '../lib/features';
import { resolvePriceLocal, PriceContext } from '../lib/pricing';
import { generateInvoicePdf } from '../lib/invoice';
import { printReceipt, getReceiptWidth, setReceiptWidth, ReceiptWidth } from '../lib/receipt';
import { whatsappLink, receiptMessage } from '../lib/whatsapp';
import { canSharePdf, sharePdf } from '../lib/sharePdf';
import { looksOffline, unlessOffline } from '../lib/offlineCache';
import { useOfflineSent } from '../components/OfflineSender';
import { enqueueSale, newRef } from '../lib/offlineQueue';
import { readDraft, writeDraft } from '../lib/saleDraft';
import { norm } from '../lib/fuzzy';
import QtyInput from '../components/QtyInput';
import { HeldSale, listHeld, holdSale, removeHeld, restoreLines, heldAgo, heldByLabel } from '../lib/heldSales';
import { useBranches } from '../lib/useBranches';
import { qtyByProduct, decrementAt } from '../lib/branchStock';
import { Loading, ErrorState } from '../components/DataStates';
import OfflineBanner from '../components/OfflineBanner';
import BarcodeScanner from '../components/BarcodeScanner';
import NumberInput from '../components/NumberInput';
import Modal from '../components/Modal';
import SearchSelect from '../components/SearchSelect';
import ApprovalModal from '../components/ApprovalModal';
import TransferWaitModal from '../components/TransferWaitModal';
import PaymentHelp from '../components/PaymentHelp';
import { Link } from 'react-router-dom';
import LinePriceModal from '../components/LinePriceModal';
import TillHeader from '../components/TillHeader';
import OpenTillScreen from '../components/OpenTillScreen';
import TillProductList from '../components/TillProductList';
import { useTillGate } from '../lib/useTillGate';
import { ReturnModal } from './Sales';
import './POS.scss';

const fmt = (n: number) => (Number(n) < 0 ? '-' : '') + '₦' + Math.abs(n || 0).toLocaleString(undefined, { maximumFractionDigits: 2 });
const NEEDS_APPROVAL = /manager'?s? pin/i;
const IS_CASH = /cash/i;
const IS_CREDIT = /credit/i;
const IS_TRANSFER = /transfer/i;
const PROVIDER_LABEL: Record<string, string> = { monnify: 'Moniepoint', paystack: 'Paystack', opay: 'OPay' };
const IS_CARD = /pos|card/i;
// One icon per kind of payment so the tiles read at a glance.
const methodIcon = (name: string) =>
  IS_CASH.test(name) ? Banknote : IS_TRANSFER.test(name) ? Landmark : IS_CARD.test(name) ? CreditCard : Wallet;

// unitPrice defaults to the resolved list price; `manual` marks a line the
// cashier has hand-priced, so switching the customer later re-prices
// everything EXCEPT what was deliberately discounted.
// A mouse and keyboard, not a touchscreen: only there is it safe to put the
// cursor in a box unasked (on a tablet that throws the keyboard up).
const finePointer = () => (typeof window.matchMedia === 'function' ? window.matchMedia('(hover: hover) and (pointer: fine)')?.matches ?? true : true);

interface ReceiptLine { name: string; qty: number; unitPrice: number; amount: number }
interface DoneSale {
  total: number; paid: number; subtotal: number; vat: number; vatRate: number; change: number;
  offline?: boolean; docNo?: string | null; payments?: { name: string; amount: number }[];
  // What was sold, to whom and when, so the receipt can be printed again
  // after the till has moved on to the next customer.
  lines: ReceiptLine[]; customerId: string; at: Date; again?: boolean;
}

interface CartLine { good: FinishedGood; qty: number; unitPrice: number; manual?: boolean; discountReason?: string; }

const heldLines = (cart: CartLine[]) => cart.map(l => ({
  goodId: l.good.id, name: l.good.name, qty: l.qty, unitPrice: l.unitPrice,
  manual: l.manual, discountReason: l.discountReason,
}));

// Round-number cash amounts a cashier would actually hand over (matches
// real naira notes), so "Cash given" is usually a tap instead of typing.
function quickCashOptions(total: number): number[] {
  if (total <= 0) return [];
  const roundUp = (n: number, to: number) => Math.ceil(n / to) * to;
  const out = [total, roundUp(total, 500), roundUp(total, 1000), roundUp(total, 5000)];
  const seen = new Set<number>();
  return out.filter(v => (seen.has(v) ? false : (seen.add(v), true))).slice(0, 4);
}

function quickPartOptions(total: number): number[] {
  if (total <= 0) return [];
  const half = Math.round(total * 0.5 / 50) * 50;
  return half > 0 && half < total ? [half] : [];
}

// On-screen numeric pad — for tablet/touchscreen counters with no physical
// keyboard. Keeps its own typed-digit buffer (rather than formatting the
// numeric value back out) so "10" then "0" reads as "100", not "10.0".
function NumericKeypad({ value, onChange }: { value: number; onChange: (n: number) => void }) {
  const [buf, setBuf] = useState(value === 0 ? '' : String(value));

  // Re-sync when the amount changes from outside (a quick-cash chip tap,
  // typing directly in the field, or the panel resetting) — not on every
  // keystroke, since that would fight the buffer mid-press.
  useEffect(() => {
    if ((parseFloat(buf) || 0) !== value) setBuf(value === 0 ? '' : String(value));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);

  const press = (k: string) => {
    let next = buf;
    if (k === 'C') next = '';
    else if (k === '⌫') next = buf.slice(0, -1);
    else if (k === '.') next = buf.includes('.') ? buf : (buf === '' ? '0.' : buf + '.');
    else next = buf === '0' ? k : buf + k;
    setBuf(next);
    onChange(parseFloat(next) || 0);
  };

  return (
    <div className="numeric-keypad">
      {['1', '2', '3', '4', '5', '6', '7', '8', '9', '.', '0', '⌫'].map(k => (
        <button key={k} type="button" onClick={() => press(k)} aria-label={k === '⌫' ? 'Delete digit' : k}>
          {k === '⌫' ? <Delete size={18} /> : k}
        </button>
      ))}
      <button type="button" className="kp-clear" onClick={() => press('C')}>Clear</button>
    </div>
  );
}

export default function POS() {
  const toast = useToast();
  const { tenant, profile } = useAuth();
  const { multi, myBranchId, myBranchName } = useBranches();
  const till = useTillGate();
  const goodsQ = useQuery<FinishedGood[]>(() => goodsApi.list(), [], { cacheKey: 'pos-goods' });
  const levelsQ = useQuery<StockLevel[]>(() => stock.levels(myBranchId), [myBranchId],
    { cacheKey: `pos-levels-${myBranchId ?? 'default'}` });
  // Put aside for customers paying small small (0078): not for sale.
  const reservedQ = useQuery<{ finished_good_id: string; qty: number }[]>(() => depositsApi.reserved(myBranchId).catch(() => []), [myBranchId], { cacheKey: `pos-reserved-${myBranchId ?? 'default'}` });
  const groupsQ = useQuery<ProductGroup[]>(() => productGroups.list(), [], { cacheKey: 'pos-groups' });
  useOfflineSent(() => { goodsQ.refetch(); levelsQ.refetch(); });
  const custQ = useQuery<Customer[]>(() => customersApi.list(), [], { cacheKey: 'pos-customers' });
  const payQ = useQuery<Lookup[]>(() => lookups.paymentTypes(), [], { cacheKey: 'pos-payment-types' });
  const tiersEnabled = hasFeature(tenant, 'price_tiers');
  const listsQ = useQuery<PriceList[]>(() => tiersEnabled ? pricing.lists() : Promise.resolve([]), [tiersEnabled], { cacheKey: 'pos-price-lists' });
  const priceItemsQ = useQuery<PriceListItem[]>(() => tiersEnabled ? pricing.allItems() : Promise.resolve([]), [tiersEnabled], { cacheKey: 'pos-price-items' });
  const custTypesQ = useQuery<CustomerType[]>(() => tiersEnabled ? pricing.customerTypes() : Promise.resolve([]), [tiersEnabled], { cacheKey: 'pos-cust-types' });
  const { data: unitsData } = useQuery<ProductUnit[]>(() => productUnits.list(), [], { cacheKey: 'pos-units' });
  const [checkingOut, setCheckingOut] = useState(false);
  // Confirmed "Pay by transfer" (migration 0058): which connected account
  // the customer pays into, the request the till is waiting on, and a
  // confirmed payment whose sale still has to be finished (e.g. a PIN).
  const integQ = useQuery<IntegrationStatus | null>(() => paymentsApi.integrationStatus().catch(unlessOffline(null)), [], { cacheKey: 'pos-integration' });
  const liveProviders = (integQ.data?.providers ?? []).filter(p => p.status === 'live');
  // The bank accounts the owner added under Bank & Cash (0074), so the
  // cashier can pick which one the customer paid into and read out its number.
  const acctQ = useQuery<TillAccount[]>(() => salesApi.transferAccounts().catch(unlessOffline<TillAccount[]>([])), [], { cacheKey: 'pos-transfer-accounts' });
  const bankAccounts = acctQ.data ?? [];
  const [transferAcctId, setTransferAcctId] = useState('');
  const transferAcct = bankAccounts.find(a => a.id === transferAcctId) ?? bankAccounts[0] ?? null;
  const [confirmedVia, setConfirmedVia] = useState<PaymentProvider | null>(null);
  const [waiting, setWaiting] = useState<TillPayment | null>(null);
  const [paidTill, setPaidTill] = useState<TillPayment | null>(null);
  const [tillHelp, setTillHelp] = useState(false);

  const [search, setSearch] = useState('');
  const [group, setGroup] = useState('');
  const [showScanner, setShowScanner] = useState(false);
  const [cart, setCart] = useState<CartLine[]>([]);
  const [customerId, setCustomerId] = useState('');
  // Adding a customer without leaving the till: a credit sale needs a
  // name, and a cashier can't open the Customers page.
  const [newCust, setNewCust] = useState<{ name: string; phone: string; fields: Record<string, string> } | null>(null);
  // Fields the owner made required for every customer (Settings → Custom
  // fields); the database refuses a customer without them.
  const reqFieldsQ = useQuery<CustomFieldDef[]>(() => customFieldDefs.forEntity('customer'), [], { cacheKey: 'pos-customer-fields' });
  const requiredFields = (reqFieldsQ.data ?? []).filter(d => d.required);
  const [savingCust, setSavingCust] = useState(false);
  const [payTypeId, setPayTypeId] = useState('');
  const [tendered, setTendered] = useState(0);
  const [payMode, setPayMode] = useState<'full' | 'part' | 'credit'>('full');
  // Split payment: one sale paid in full with two to four methods, e.g.
  // ₦2,000 cash and ₦2,000 transfer. The last part fills itself with what's
  // left until the cashier types over it.
  const [split, setSplit] = useState<{ payTypeId: string; amount: number; typed: boolean }[] | null>(null);
  const [showKeypad, setShowKeypad] = useState(false);
  const [discountLine, setDiscountLine] = useState<CartLine | null>(null);
  const [orderDiscount, setOrderDiscount] = useState(0);
  const [showOrderDiscount, setShowOrderDiscount] = useState(false);
  const [approving, setApproving] = useState(false);
  const [approvalError, setApprovalError] = useState<string | null>(null);
  const [needsApproval, setNeedsApproval] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [cartOpen, setCartOpen] = useState(false);          // the cart sheet, on phones only
  const [flash, setFlash] = useState<{ id: string; n: number } | null>(null);
  const [paperWidth, setPaperWidth] = useState<ReceiptWidth>(getReceiptWidth);
  const [done, setDone] = useState<DoneSale | null>(null);
  const [lastSale, setLastSale] = useState<DoneSale | null>(null);

  const searchRef = useRef<HTMLInputElement>(null);
  const linesRef = useRef<HTMLDivElement>(null);

  const priceCtx: PriceContext = useMemo(() => ({
    priceListItems: priceItemsQ.data ?? [],
    defaultListId: listsQ.data?.find(l => l.is_default && l.is_active)?.id ?? null,
    customers: custQ.data ?? [],
    customerTypes: custTypesQ.data ?? [],
  }), [priceItemsQ.data, listsQ.data, custQ.data, custTypesQ.data]);
  const resolvedPrice = (g: FinishedGood, qty: number) => resolvePriceLocal(g.id, qty, customerId || null, priceCtx, g.selling_price);

  // Picking a customer reprices every line to their tier — except one the
  // cashier has already hand-discounted, which stays exactly as set.
  useEffect(() => {
    if (paidTill || waiting) return;   // the customer has paid, or is paying, this exact total
    setCart(c => c.map(l => l.manual ? l : { ...l, unitPrice: resolvedPrice(l.good, l.qty) }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customerId, priceItemsQ.data, listsQ.data]);

  // "Credit" is a way of NOT paying, so it's the credit pay mode below,
  // not a payment method beside Cash and Transfer. Offering it twice (a
  // mode AND a method) is how a cash sale gets filed as credit by mistake.
  // Cash leads: it's the default and the most common way a counter gets paid.
  const mustConfirm = profile?.role === 'cashier' && !!tenant?.require_confirmed_transfer && liveProviders.length > 0;
  const payChips = useMemo(() => (payQ.data ?? [])
    .filter(p => !IS_CREDIT.test(p.name))
    // The owner requires confirmed transfers: no unconfirmed "Transfer" chip.
    .filter(p => !(mustConfirm && IS_TRANSFER.test(p.name)))
    .sort((a, b) => Number(IS_CASH.test(b.name)) - Number(IS_CASH.test(a.name))), [payQ.data, mustConfirm]);
  const creditTypeId = useMemo(() => (payQ.data ?? []).find(p => IS_CREDIT.test(p.name))?.id ?? '', [payQ.data]);
  // Most counter sales are cash, so start there instead of on a blank
  // dropdown that has to be answered before every single sale.
  const defaultPayId = useMemo(() => (payChips.find(p => IS_CASH.test(p.name)) ?? payChips[0])?.id ?? '', [payChips]);
  useEffect(() => {
    if (!payTypeId && defaultPayId && payMode !== 'credit') setPayTypeId(defaultPayId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [defaultPayId]);
  const payType = (payQ.data ?? []).find(p => p.id === payTypeId);
  const isCash = !!payType && IS_CASH.test(payType.name);

  // The basket outlives the page (lib/saleDraft). Put it back once the
  // products and this branch's stock are known; from then on keep it saved.
  const draftRead = useRef<string | null>(null);
  const draftKey = `${tenant?.id}:${myBranchId}`;

  // Returns, found by invoice number rather than a full sales list — POS
  // never loads one. Needs a connection: unlike a sale, a return checks
  // FIFO batches and balances live, so it can't be queued offline.
  const [showFindReturn, setShowFindReturn] = useState(false);
  const [findDocNo, setFindDocNo] = useState('');
  const [finding, setFinding] = useState(false);
  const [findError, setFindError] = useState<string | null>(null);
  const [returnSale, setReturnSale] = useState<SalesOrder | null>(null);

  // Held sales: a customer steps away to fetch money, the cashier parks
  // their basket and serves the next person. Kept on this device, per
  // business and branch (see lib/heldSales).
  const [held, setHeld] = useState<HeldSale[]>(() => listHeld(tenant?.id, myBranchId));
  const [showHeld, setShowHeld] = useState(false);
  const [armDiscard, setArmDiscard] = useState<string | null>(null);
  // Payment is its own step (like Square or Shopify POS): the sale side only
  // lists what's being bought, and Charge opens this.
  const [payOpen, setPayOpen] = useState(false);
  const [askHold, setAskHold] = useState(false);
  const [askResume, setAskResume] = useState<HeldSale | null>(null);
  useEffect(() => { setHeld(listHeld(tenant?.id, myBranchId)); }, [tenant?.id, myBranchId]);
  useEffect(() => {
    if (!armDiscard) return;
    const t = setTimeout(() => setArmDiscard(null), 3000);
    return () => clearTimeout(t);
  }, [armDiscard]);

  const goods = useMemo(() => goodsQ.data ?? [], [goodsQ.data]);
  // What THIS branch can sell. The company total on the product row would
  // let the Lagos till try to sell stock that's sitting in Abuja, and
  // expired or recalled stock can't be sold at all (0022) — the server
  // refuses both, so the till must show the same number it enforces.
  const here = useMemo(
    () => qtyByProduct((levelsQ.data ?? []).filter(l => l.product_kind === 'finished_good'), myBranchId, 'sellable'),
    [levelsQ.data, myBranchId],
  );
  const kept = useMemo(() => new Map((reservedQ.data ?? []).map(r => [r.finished_good_id, Number(r.qty)])), [reservedQ.data]);
  const avail = (g: FinishedGood) => Math.max((levelsQ.data ? here.get(g.id) ?? 0 : g.qty_balance) - (kept.get(g.id) ?? 0), 0);
  const where = multi ? `at ${myBranchName}` : 'in stock';
  const q = search.trim().toLowerCase();
  // Sellable first: an out-of-stock tile at the top of the grid is a tile
  // nobody can tap. Matches the barcode too, so a typed code finds it.
  // Every word typed has to appear, in any order: "peak tin" finds Peak Milk
  // Tin 400g. Names that start with what was typed come first.
  const names = useMemo(() => new Map(goods.map(g => [g.id, norm(g.name)])), [goods]);
  const filtered = useMemo(() => {
    const nq = norm(q), words = nq.split(/\s+/).filter(Boolean), code = search.trim();
    const isCode = /^\d{4,}$/.test(code);
    const starts = (g: FinishedGood) => Number(names.get(g.id)!.startsWith(nq));
    const hits = !q ? (group ? goods.filter(g => g.group_id === group) : goods) : goods
      .filter(g => words.every(w => names.get(g.id)!.includes(w)) || (g.barcode ?? '') === code || (isCode && (g.barcode ?? '').includes(code)))
      .sort((a, b) => starts(b) - starts(a));
    return [...hits.filter(g => avail(g) > 0), ...hits.filter(g => avail(g) <= 0)];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [goods, names, q, group, here, kept, levelsQ.data]);
  const firstSellable = filtered.find(g => avail(g) > 0);
  // A shop with thousands of products never sees all of them at once.
  // Before anyone types, the list shows quick picks: the items this till
  // sells most (counted on this device), topped up with in-stock items.
  // Typing or scanning finds anything else. Small shops just see it all.
  const SHOW_ALL_UNDER = 30, QUICK_PICKS = 12, RESULTS_CAP = 50;
  const picksKey = `pb-till-picks:${tenant?.id ?? ''}`;
  const [picks, setPicks] = useState<Record<string, number>>(() => {
    try { return JSON.parse(localStorage.getItem(picksKey) || '{}'); } catch { return {}; }
  });
  const notePick = (id: string) => setPicks(prev => {
    const next = { ...prev, [id]: (prev[id] ?? 0) + 1 };
    try { localStorage.setItem(picksKey, JSON.stringify(next)); } catch { /* storage full: picks just don't persist */ }
    return next;
  });
  const browsing = !q && !group && goods.length > SHOW_ALL_UNDER;
  // Only groups with something in them, and the owner's own buttons.
  const groups = useMemo(() => {
    const used = new Set(goods.map(g => g.group_id).filter(Boolean));
    return (groupsQ.data ?? []).filter(g => used.has(g.id));
  }, [goods, groupsQ.data]);
  const buttons = useMemo(() => goods.filter(g => g.till_button), [goods]);
  const shown = useMemo(() => {
    if (q) return filtered.slice(0, RESULTS_CAP);
    if (!browsing) return filtered;
    return filtered.filter(g => avail(g) > 0)
      .map((g, i) => ({ g, i, n: picks[g.id] ?? 0 }))
      .sort((a, b) => b.n - a.n || a.i - b.i)
      .slice(0, QUICK_PICKS)
      .map(x => x.g);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filtered, q, browsing, picks]);
  // Arrow keys from the search box walk the list; Enter adds that row.
  const [activeIdx, setActiveIdx] = useState(-1);
  useEffect(() => { setActiveIdx(-1); }, [q]);
  const inCart = useMemo(() => new Map(cart.map(l => [l.good.id, l.qty])), [cart]);

  const itemCount = cart.reduce((s, l) => s + l.qty, 0);
  const cartSubtotal = cart.reduce((s, l) => s + l.qty * l.unitPrice, 0);
  const subtotal = Math.max(cartSubtotal - orderDiscount, 0);
  const vatRate = tenant?.vat_enabled ? tenant.vat_rate : 0;
  const vatAmt = subtotal * vatRate / 100;
  const total = subtotal + vatAmt;
  const paid = payMode === 'full' ? total : payMode === 'credit' ? 0 : Math.min(tendered, total);
  // Cash given is optional: left blank it means exact money. Change only
  // exists for cash; a transfer is for the amount, full stop.
  const change = payMode === 'full' && !split && isCash && tendered > total ? tendered - total : 0;
  const r2 = (n: number) => Math.round(n * 100) / 100;
  const splitParts = split?.map((p, i, all) => {
    const last = i === all.length - 1;
    if (!last || p.typed) return p;
    const others = all.slice(0, -1).reduce((t, q) => t + q.amount, 0);
    return { ...p, amount: Math.max(r2(total - others), 0) };
  }) ?? null;
  const splitLeft = splitParts ? r2(r2(total) - splitParts.reduce((t, p) => t + p.amount, 0)) : 0;
  const splitBlocker: string | null = !splitParts ? null
    : splitParts.some(p => !p.payTypeId) ? 'Choose a method for each part'
    : new Set(splitParts.map(p => p.payTypeId)).size < splitParts.length ? 'Use a different method for each part'
    : splitParts.some(p => p.amount <= 0) ? 'Enter an amount for each part'
    : splitLeft > 0 ? `${fmt(splitLeft)} still to pay`
    : splitLeft < 0 ? `${fmt(-splitLeft)} more than the total`
    : null;
  const totalDiscount = cart.reduce((s, l) => s + Math.max((resolvedPrice(l.good, l.qty) - l.unitPrice) * l.qty, 0), 0) + orderDiscount;

  // The one reason the sale can't go through yet, if there is one — shown
  // on the charge button itself so the cashier never has to guess.
  const blocker: string | null =
    cart.length === 0 ? 'Add items to start a sale'
    : payMode !== 'credit' && !payTypeId ? 'Choose how they are paying'
    : payMode !== 'full' && !customerId ? 'Pick the customer who owes'
    : payMode === 'part' && tendered <= 0 ? 'Enter the amount paid now'
    : splitBlocker ? splitBlocker
    // A scanner fired into the cash box, or a slipped extra zero.
    : payMode === 'full' && !split && isCash && tendered > Math.max(total * 20, total + 200000) ? 'Check the cash amount'
    : payMode === 'full' && !split && isCash && tendered > 0 && tendered < total ? `Short by ${fmt(total - tendered)}`
    : null;

  useEffect(() => {
    if (draftRead.current === draftKey || !goodsQ.data || !(levelsQ.data || levelsQ.error)) return;
    draftRead.current = draftKey;
    const d = cart.length ? null : readDraft(tenant?.id, myBranchId, profile?.id);
    if (!d) return;
    // A sale that is paid for comes back exactly as it was paid: trimming it
    // would leave a total that no longer matches the money.
    const back = restoreLines(d.lines, goodsQ.data, d.paid || d.waiting ? () => Infinity : avail);
    if (!back.lines.length) return;
    setCart(back.lines);
    setCustomerId(d.customerId);
    setOrderDiscount(d.orderDiscount); setShowOrderDiscount(d.orderDiscount > 0);
    if (d.paid) { setPaidTill(d.paid); setConfirmedVia(d.paid.provider ?? null); }
    else if (d.waiting) { setWaiting(d.waiting); setConfirmedVia(d.waiting.provider ?? null); }
    const gone = [...back.dropped, ...back.reduced];
    if (gone.length) toast.error(`Your unfinished sale is back. Stock changed for: ${gone.join(', ')}.`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [goodsQ.data, levelsQ.data, levelsQ.error, draftKey]);
  useEffect(() => {
    if (draftRead.current !== draftKey) return;
    writeDraft(tenant?.id, myBranchId, profile?.id, done ? null : { customerId, orderDiscount, paid: paidTill, waiting, lines: heldLines(cart) });
  }, [cart, customerId, orderDiscount, paidTill, waiting, done, tenant?.id, myBranchId, profile?.id, draftKey]);

  // Flash + scroll to the line that just changed, so a tap on a tile has a
  // visible answer in the cart even when the cart is long.
  const bump = (id: string) => setFlash(f => ({ id, n: (f?.n ?? 0) + 1 }));
  useEffect(() => {
    if (!flash) return;
    linesRef.current?.querySelector<HTMLElement>(`[data-line="${flash.id}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [flash]);

  // qtyToAdd > 1 is a unit scan ("Carton" = 12) — the line still holds
  // plain base-unit pieces, same as always; the unit only decided how
  // many pieces landed in the cart in one tap.
  // The current quantity is read inside the updater, from the latest cart,
  // not from this render: two quick taps on the same tile must add two.
  const locked = () => {
    if (!paidTill) return false;
    toast.error('The money for this sale is already in. Finish it before changing anything.');
    return true;
  };
  const addToCart = (g: FinishedGood, qtyToAdd: number = 1) => {
    if (locked()) return;
    const max = avail(g);
    if (max <= 0) { toast.error(`${g.name} is out of stock${multi ? ` at ${myBranchName}` : ''}.`); return; }
    setCart(c => {
      const ex = c.find(l => l.good.id === g.id);
      const base = ex ? ex.qty : 0;
      const nextQty = Math.min(base + qtyToAdd, max);
      if (nextQty <= base) { toast.error(`Only ${max} of ${g.name} ${where}.`); return c; }
      return ex
        ? c.map(l => l.good.id === g.id ? { ...l, qty: nextQty, unitPrice: l.manual ? l.unitPrice : resolvedPrice(g, nextQty) } : l)
        : [...c, { good: g, qty: nextQty, unitPrice: resolvedPrice(g, nextQty) }];
    });
    bump(g.id);
    notePick(g.id);
  };

  // Picked with the mouse: put the cursor back in search with the old words
  // selected, so the next item can be typed or scanned straight away.
  const addFromList = (g: FinishedGood) => {
    addToCart(g);
    if (finePointer()) { searchRef.current?.focus(); searchRef.current?.select(); }
  };

  // A barcode, from the camera or from a USB scanner typing into search.
  // Returns false when nothing matches, so the caller can decide what to say.
  const addByCode = (code: string): boolean => {
    const match = goods.find(g => g.barcode && g.barcode === code);
    if (match) { addToCart(match); return true; }
    const unit = unitsData?.find(u => u.barcode === code && u.product_kind === 'finished_good');
    const unitProduct = unit && goods.find(g => g.id === unit.product_id);
    if (unit && unitProduct) {
      addToCart(unitProduct, unit.factor);
      toast.success(`Added 1 ${unit.name} of ${unitProduct.name} (${unit.factor} ${unitProduct.unit ?? ''}).`);
      return true;
    }
    return false;
  };

  const handleScan = (code: string) => {
    setShowScanner(false);
    if (!addByCode(code)) toast.error(`No product matches barcode ${code}.`);
  };

  // Enter in search: an exact barcode first (a USB scanner is just a
  // keyboard that types the code and presses Enter), otherwise the first
  // sellable match, which the hint under the field names beforehand.
  const onSearchKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') { setSearch(''); return; }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!shown.length) return;
      setActiveIdx(i => e.key === 'ArrowDown' ? Math.min(shown.length - 1, i + 1) : Math.max(0, i - 1));
      return;
    }
    if (e.key !== 'Enter') return;
    const picked = activeIdx >= 0 ? shown[activeIdx] : null;
    if (picked) { e.preventDefault(); if (avail(picked) > 0) addToCart(picked); return; }
    const code = search.trim();
    if (!code) return;
    e.preventDefault();
    if (addByCode(code)) { setSearch(''); return; }
    if (firstSellable) { addToCart(firstSellable); setSearch(''); return; }
    toast.error(`Nothing in stock matches "${code}".`);
  };

  // +1 / -1 from the LATEST quantity, so rapid taps on the stepper count.
  const setQty = (id: string, wanted: number) => {
    if (locked()) return;
    const line = cart.find(l => l.good.id === id);
    if (!line) return;
    const max = avail(line.good), qty = Math.min(wanted, max);
    if (wanted > max) toast.error(`Only ${max} of ${line.good.name} ${where}.`);
    setCart(c => c.map(l => l.good.id === id ? { ...l, qty, unitPrice: l.manual ? l.unitPrice : resolvedPrice(l.good, qty) } : l));
  };
  // A scan while the cursor sits in a quantity box is an item, not a quantity.
  const scannedInQty = (text: string) => {
    if (addByCode(text)) return true;
    if (text.length < 7) return false;
    toast.error(`No product matches barcode ${text}.`);
    return true;
  };
  const stepQty = (id: string, delta: number) => {
    if (locked()) return;
    setCart(c => c.flatMap(l => {
      if (l.good.id !== id) return [l];
      const qty = l.qty + delta;
      if (qty <= 0) return [];
      const capped = Math.min(qty, avail(l.good));
      if (qty > capped) { toast.error(`Only ${avail(l.good)} of ${l.good.name} ${where}.`); return [l]; }
      // A quantity break can change the resolved price — unless this line
      // was hand-priced, in which case the cashier's own number sticks.
      return [{ ...l, qty: capped, unitPrice: l.manual ? l.unitPrice : resolvedPrice(l.good, capped) }];
    }));
  };

  const clearSale = () => {
    setConfirmedVia(null); setPaidTill(null);
    setCart([]); setCustomerId(''); setTendered(0); setPayMode('full'); setPayTypeId(defaultPayId); setSplit(null);
    setShowKeypad(false); setOrderDiscount(0); setShowOrderDiscount(false); setConfirmClear(false); setCartOpen(false);
    setPayOpen(false);
  };

  const pickMethod = (id: string) => {
    setPayTypeId(id);
    setConfirmedVia(null);
    if (payMode === 'credit') setPayMode('full');
  };
  const transferTypeId = useMemo(() => (payQ.data ?? []).find(p => IS_TRANSFER.test(p.name))?.id ?? payChips[0]?.id ?? '', [payQ.data, payChips]);
  const pickConfirmed = (provider: PaymentProvider) => {
    setConfirmedVia(provider); setPayMode('full'); setPayTypeId(transferTypeId); setTendered(0); setShowKeypad(false);
  };
  // The transfer type the cashier may pick by hand (checked in their bank app).
  // Hidden when the owner requires every transfer to be confirmed.
  const manualTransferId = useMemo(() => payChips.find(p => IS_TRANSFER.test(p.name))?.id ?? '', [payChips]);
  const defaultProvider = (liveProviders.find(p => p.is_default) ?? liveProviders[0])?.provider;
  const transferOn = payMode !== 'credit' && (!!confirmedVia || (!!manualTransferId && payTypeId === manualTransferId));
  const pickTransfer = () => {
    if (transferOn) return;
    if (defaultProvider) pickConfirmed(defaultProvider);
    else if (manualTransferId) pickMethod(manualTransferId);
  };
  const pickCredit = () => { setConfirmedVia(null); setPayMode('credit'); setPayTypeId(creditTypeId); setTendered(0); setShowKeypad(false); };
  // Cash first, then one Transfer tile (whatever account it goes into),
  // then the business's other methods, then Credit last.
  const methodTiles = (() => {
    const other = payChips.filter(p => !IS_TRANSFER.test(p.name));
    const tiles = other.map(p => ({
      key: p.id, label: p.name, title: p.name, icon: methodIcon(p.name),
      on: payMode !== 'credit' && !confirmedVia && payTypeId === p.id, pick: () => pickMethod(p.id),
    }));
    if (manualTransferId || liveProviders.length > 0) {
      const at = tiles.length && IS_CASH.test(tiles[0].label) ? 1 : 0;
      tiles.splice(at, 0, { key: 'transfer', label: 'Transfer', title: 'Bank transfer', icon: Landmark, on: transferOn, pick: pickTransfer });
    }
    tiles.push({ key: 'credit', label: 'Credit', title: 'Pay later', icon: Clock3, on: payMode === 'credit', pick: pickCredit });
    return tiles;
  })();

  const applyLinePrice = (fgId: string, unitPrice: number, reason: string) => {
    setCart(c => c.map(l => l.good.id === fgId
      ? { ...l, unitPrice, manual: unitPrice !== resolvedPrice(l.good, l.qty), discountReason: reason || undefined }
      : l));
    setDiscountLine(null);
  };

  const buildPayload = (approval?: { userId: string; pin: string }) => ({
    customerId: customerId || null,
    // The shop's own date, not UTC (which is a day behind for the first
    // hour after midnight in Lagos).
    date: todayIso(),
    paymentTypeId: payTypeId || null,
    amountPaid: paid,
    items: cart.map(l => ({
      finished_good_id: l.good.id, quantity: l.qty, unit_price: l.unitPrice,
      ...(l.manual && l.discountReason ? { discount_reason: l.discountReason } : {}),
    })),
    vatRate,
    // Pinned so a sale queued offline replays at the branch it was rung up
    // at, even if this device later signs in somewhere else.
    branchId: myBranchId,
    ...(orderDiscount > 0 ? { orderDiscount } : {}),
    ...(approval ? { approval } : {}),
    ...(splitParts ? { payments: splitParts.map(p => ({ payment_type_id: p.payTypeId, amount: r2(p.amount) })) } : {}),
    // Which bank account the transfer went into, when it isn't a confirmed one.
    ...(transferAcct && !confirmedVia && payMode !== 'credit'
      && (payTypeId === manualTransferId || splitParts?.some(p => p.payTypeId === manualTransferId))
      ? { transferAccountId: transferAcct.id } : {}),
  });

  // Turning split on starts with Cash and Transfer (or the first two
  // methods the shop has); turning it off goes back to one method.
  const splitChoices = payChips;
  const startSplit = () => {
    const cash = splitChoices.find(p => IS_CASH.test(p.name)) ?? splitChoices[0];
    const second = splitChoices.find(p => IS_TRANSFER.test(p.name) && p.id !== cash?.id)
      ?? splitChoices.find(p => p.id !== cash?.id);
    setConfirmedVia(null); setPayMode('full'); setTendered(0); setShowKeypad(false);
    if (cash) setPayTypeId(cash.id);
    setSplit([{ payTypeId: cash?.id ?? '', amount: 0, typed: false }, { payTypeId: second?.id ?? '', amount: 0, typed: false }]);
  };
  const stopSplit = () => { setSplit(null); setPayTypeId(defaultPayId); };
  const setPart = (i: number, patch: Partial<{ payTypeId: string; amount: number }>) => {
    if (i === 0 && patch.payTypeId) setPayTypeId(patch.payTypeId);
    setSplit(ps => ps && ps.map((p, j) => j === i ? { ...p, ...patch, typed: p.typed || patch.amount !== undefined } : p));
  };
  const addPart = () => setSplit(ps => {
    if (!ps || ps.length >= 4) return ps;
    const used = new Set(ps.map(p => p.payTypeId));
    // The old last part stops filling itself; the new one takes the rest.
    const fixed = ps.map((p, i) => i === ps.length - 1 && !p.typed ? { ...p, amount: splitParts?.[i]?.amount ?? 0, typed: true } : p);
    return [...fixed, { payTypeId: splitChoices.find(c => !used.has(c.id))?.id ?? '', amount: 0, typed: false }];
  });
  const removePart = (i: number) => {
    if (!split || split.length <= 2) return;
    const next = split.filter((_, j) => j !== i);
    next[next.length - 1] = { ...next[next.length - 1], typed: false };
    if (i === 0) setPayTypeId(next[0].payTypeId);
    setSplit(next);
  };

  const saveNewCustomer = async () => {
    if (!newCust) return;
    const name = newCust.name.trim();
    if (!name) { toast.error('Type the customer’s name.'); return; }
    const missing = requiredFields.find(d => !(newCust.fields[d.key] ?? '').trim());
    if (missing) { toast.error(`${missing.label} is required.`); return; }
    const custom_fields = Object.fromEntries(requiredFields.map(d => {
      const v = newCust.fields[d.key].trim();
      return [d.key, d.type === 'number' ? Number(v) : v];
    }));
    const [first, ...rest] = name.split(/\s+/);
    setSavingCust(true);
    try {
      const c = await customersApi.create({
        first_name: first, last_name: rest.join(' ') || null, phone: newCust.phone.trim() || null,
        ...(requiredFields.length ? { custom_fields } : {}),
      });
      custQ.setData(prev => [c, ...(prev ?? [])]);
      setCustomerId(c.id);
      setNewCust(null);
      toast.success(`${name} added.`);
    } catch (e: any) {
      toast.error(looksOffline(e) ? 'Adding a customer needs a connection. Try again when you’re back online.' : (e.message ?? 'Could not add the customer.'));
    } finally {
      setSavingCust(false);
    }
  };

  const customerName = (id: string) => {
    const c = custQ.data?.find(x => x.id === id);
    return c ? `${c.first_name ?? ''} ${c.last_name ?? ''}`.trim() || c.company_store || 'Customer' : 'Walk-in';
  };
  const customerLabel = (c: Customer) => {
    const n = `${c.first_name ?? ''} ${c.last_name ?? ''}`.trim();
    return n && c.company_store ? `${n} (${c.company_store})` : n || c.company_store || 'Customer';
  };
  const customerNameOrNull = (id: string | null) => id ? customerName(id) : 'Walk-in';

  const snapshotCurrent = () => ({
    customerId,
    label: customerId ? customerName(customerId) : 'Walk-in',
    orderDiscount,
    total,
    ...(profile?.id ? { heldBy: { id: profile.id, name: profile.full_name?.trim() || profile.email || 'A colleague' } } : {}),
    lines: heldLines(cart),
  });

  const holdCurrent = () => {
    if (!tenant?.id || cart.length === 0) return;
    setHeld(holdSale(tenant.id, myBranchId, snapshotCurrent()));
    clearSale();
    setAskHold(false);
    toast.success('Sale held. Serve the next customer, then tap Held to pick it up again.');
    searchRef.current?.focus();
  };

  // Resuming while another sale is on the till holds that one first, so
  // nothing is ever lost by switching between customers.
  // `current` says what happens to a sale already on the till: held, or
  // cancelled. The cashier chooses in the confirm box; two sales never mix.
  const resumeHeld = (h: HeldSale, current: 'hold' | 'cancel' = 'hold') => {
    if (!tenant?.id) return;
    let list = removeHeld(tenant.id, myBranchId, h.id);
    const cancelled = cart.length > 0 && current === 'cancel';
    const swapped = cart.length > 0 && current === 'hold';
    setAskResume(null); setPayOpen(false);
    if (swapped) list = holdSale(tenant.id, myBranchId, snapshotCurrent());
    setHeld(list);

    const restored = restoreLines(h.lines, goods, avail);
    const custId = h.customerId && custQ.data && !custQ.data.some(c => c.id === h.customerId) ? '' : h.customerId;
    const lines = restored.lines.map(l => ({
      ...l,
      unitPrice: l.manual ? l.unitPrice : resolvePriceLocal(l.good.id, l.qty, custId || null, priceCtx, l.good.selling_price),
    }));
    const restoredSubtotal = lines.reduce((sum, l) => sum + l.qty * l.unitPrice, 0);
    setCart(lines);
    setCustomerId(custId);
    setOrderDiscount(Math.min(h.orderDiscount, restoredSubtotal));
    setShowOrderDiscount(h.orderDiscount > 0);
    setTendered(0); setPayMode('full'); setPayTypeId(defaultPayId); setSplit(null); setConfirmedVia(null);
    setShowKeypad(false); setConfirmClear(false); setShowHeld(false);

    const changes = [
      restored.dropped.length ? `No longer in stock: ${restored.dropped.join(', ')}.` : '',
      restored.reduced.length ? `Cut to what's left: ${restored.reduced.join(', ')}.` : '',
    ].filter(Boolean).join(' ');
    if (lines.length === 0) toast.error(`Nothing from ${h.label}'s sale is in stock any more.`);
    else if (changes) toast.error(`Resumed ${h.label}'s sale. ${changes}`);
    else {
      const by = heldByLabel(h, profile?.id);
      toast.success(`Resumed ${h.label}'s sale${by && by !== 'you' ? `, held by ${by}` : ''}.${swapped ? ' The one you were on is now held.' : cancelled ? ' The one you were on was cancelled.' : ''}`);
    }
  };

  const discardHeld = (id: string) => {
    if (!tenant?.id) return;
    if (armDiscard !== id) { setArmDiscard(id); return; }
    setHeld(removeHeld(tenant.id, myBranchId, id));
    setArmDiscard(null);
  };
  const productName = (id: string) => goods.find(g => g.id === id)?.name ?? 'Unknown product';
  const returnInvoiceNo = (s: SalesOrder) => s.doc_no || 'INV-' + s.id.slice(0, 8).toUpperCase();

  const soldNow = () => ({
    lines: cart.map(l => ({ name: l.good.name, qty: l.qty, unitPrice: l.unitPrice, amount: l.qty * l.unitPrice })),
    customerId, at: new Date(),
  });
  const nextSale = () => { if (done) setLastSale({ ...done, again: true }); setDone(null); clearSale(); };

  const checkout = async (approval?: { userId: string; pin: string }) => {
    if (blocker) { toast.error(blocker); return; }
    // The same reference goes out now and, if the answer gets lost, with the
    // saved copy, so the server records one sale however often it arrives.
    const payload = { ...buildPayload(approval), ref: newRef() };
    const payments = splitParts?.map(p => ({ name: (payQ.data ?? []).find(t => t.id === p.payTypeId)?.name ?? 'Payment', amount: r2(p.amount) }));
    const receipt = { ...soldNow(), total, paid, subtotal, vat: vatAmt, vatRate, change, ...(payments ? { payments } : {}) };
    setCheckingOut(true);
    if (approval) { setApproving(true); setApprovalError(null); }
    try {
      const saleId = await salesApi.create(payload);
      // The server issues the invoice number (0021); the receipt must carry
      // the same one the Sales page and the tax records show.
      const docNo = await salesApi.docNo(saleId).catch(() => null);
      setNeedsApproval(false);
      setDone({ ...receipt, docNo });
      goodsQ.refetch();
      levelsQ.refetch();
    } catch (e: any) {
      if (!approval && NEEDS_APPROVAL.test(e.message ?? '')) {
        setNeedsApproval(true);
        return;
      }
      if (approval) {
        setApprovalError(e.message ?? 'Could not approve that discount.');
        return;
      }
      if (looksOffline(e)) {
        // Keep selling — the sale is queued locally and replayed through the
        // real FIFO engine the moment connectivity returns (OfflineSender).
        // Stock shown here is decremented optimistically so the same items
        // aren't oversold twice before that sync happens.
        const label = `${itemCount} ${itemCount === 1 ? 'item' : 'items'} · ${fmt(total)} · ${customerId ? customerName(customerId) : 'Walk-in'}`;
        try { enqueueSale(payload, label, total); } catch {
          toast.error('This device has no room to save the sale. Leave it on the screen and charge again when the internet is back.');
          return;
        }
        levelsQ.setData(prev => prev ? decrementAt(prev, myBranchId, cart.map(l => ({ productId: l.good.id, qty: l.qty }))) : prev);
        goodsQ.setData(prev => prev ? prev.map(g => {
          const line = cart.find(l => l.good.id === g.id);
          return line ? { ...g, qty_balance: g.qty_balance - line.qty } : g;
        }) : prev);
        toast.info('No internet. The sale is saved on this device and will send by itself.');
        setDone({ ...receipt, offline: true });
      } else {
        toast.error(e.message ?? 'Sale failed.');
      }
    } finally {
      setCheckingOut(false);
      if (approval) setApproving(false);
    }
  };

  // Confirmed transfer: ask the provider for a one-time payment of the
  // total, wait until the money is confirmed, then finish the sale.
  const startTransfer = async () => {
    if (blocker) { toast.error(blocker); return; }
    if (!navigator.onLine) { toast.error('Pay by transfer needs internet. Use cash, or wait for the connection.'); return; }
    setCheckingOut(true);
    const res = await tillPayments.create(Math.round(total * 100) / 100, confirmedVia ?? undefined);
    setCheckingOut(false);
    if (!res.payment) { toast.error(res.error ?? 'Could not start the transfer.'); return; }
    setWaiting(res.payment);
  };

  const finishPaid = async (saleId: string) => {
    const docNo = await salesApi.docNo(saleId).catch(() => null);
    setNeedsApproval(false);
    setPaidTill(null);
    setConfirmedVia(null);
    setDone({ ...soldNow(), total, paid: total, subtotal, vat: vatAmt, vatRate, change: 0, docNo });
    goodsQ.refetch();
    levelsQ.refetch();
  };

  const completeTill = async (tp: TillPayment, approval?: { userId: string; pin: string }) => {
    setWaiting(null);
    setPaidTill(tp);
    setCheckingOut(true);
    if (approval) { setApproving(true); setApprovalError(null); }
    try {
      const saleId = await tillPayments.completeSale({
        tillPaymentId: tp.id, customerId: customerId || null, items: buildPayload().items,
        branchId: myBranchId, orderDiscount, approval: approval ?? null,
      });
      await finishPaid(saleId);
    } catch (e: any) {
      const msg = e.message ?? 'Could not finish the sale.';
      if (!approval && NEEDS_APPROVAL.test(msg)) { setNeedsApproval(true); return; }
      if (approval) { setApprovalError(msg); return; }
      // The sale may have saved and only the answer got lost on the way back.
      // Ask before telling the cashier to try again.
      const now = await tillPayments.status(tp.id).catch(() => null);
      if (now?.payment?.status === 'used' && now.payment.sales_order_id) { await finishPaid(now.payment.sales_order_id); return; }
      setPayOpen(true);
      toast.error(`The money was received, but the sale wasn't saved: ${msg}`);
    } finally {
      setCheckingOut(false);
      if (approval) setApproving(false);
    }
  };

  // Keyboard: "/" jumps to search from anywhere on the till, Ctrl/Cmd+Enter
  // charges. Read through a ref so the listener always sees this render's
  // cart and totals, not the ones from when it was attached.
  const keysRef = useRef({ charge: () => {}, canCharge: false, busy: false, finished: false, payOpen: false, hasItems: false, open: () => {}, scan: (_c: string) => {} });
  keysRef.current = {
    charge: () => (paidTill ? completeTill(paidTill) : confirmedVia ? startTransfer() : checkout()),
    canCharge: (!blocker || !!paidTill) && !checkingOut,
    finished: !!done,
    busy: !!(showScanner || showFindReturn || returnSale || discountLine || needsApproval || showHeld || waiting || askHold || askResume || confirmClear),
    payOpen: payOpen && !done,
    hasItems: cart.length > 0,
    open: () => setPayOpen(true),
    // The next customer's first scan also ends the finished screen.
    scan: (code: string) => { if (done) nextSale(); if (!addByCode(code)) toast.error(`No product matches barcode ${code}.`); },
  };
  // A USB or Bluetooth barcode scanner is a keyboard that types the code
  // very fast and presses Enter. When the search box has focus it lands
  // there; anywhere else on the till, this catches the burst so a scan
  // still adds the item, whatever the cashier last tapped.
  const scanBuf = useRef({ text: '', at: 0 });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const k = keysRef.current;
      if (k.busy) return;
      const t = e.target as HTMLElement;
      const typing = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
      if (!k.finished && e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
        if (!k.payOpen) { if (k.hasItems) { e.preventDefault(); k.open(); } }
        else if (k.canCharge) { e.preventDefault(); k.charge(); }
        return;
      }
      if (typing || k.payOpen || e.ctrlKey || e.metaKey || e.altKey) return;
      const buf = scanBuf.current;
      const now = performance.now();
      if (e.key === 'Enter') {
        if (buf.text.length >= 4 && now - buf.at < 120) { e.preventDefault(); k.scan(buf.text); }
        buf.text = '';
        return;
      }
      if (e.key.length === 1) {
        buf.text = now - buf.at > 60 ? e.key : buf.text + e.key;
        buf.at = now;
      }
      if (e.key === '/' && !k.finished) { e.preventDefault(); searchRef.current?.focus(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // The last few sales, so a return doesn't hang on the customer still
  // having the receipt. A cashier's list only holds their own.
  const recentQ = useQuery<SalesOrder[]>(() => (showFindReturn ? salesApi.recent(6).catch(() => []) : Promise.resolve([])), [showFindReturn]);

  const findReturn = async () => {
    if (!findDocNo.trim()) return;
    setFinding(true);
    setFindError(null);
    try {
      const sale = await salesApi.findByDocNo(findDocNo);
      if (!sale) {
        setFindError(profile?.role === 'cashier'
          ? `No sale of yours found for "${findDocNo.trim()}". You can only return sales you rang up.`
          : `No sale found for "${findDocNo.trim()}".`);
        return;
      }
      if (sale.voided) { setFindError(`${returnInvoiceNo(sale)} was voided, so there's nothing left to return.`); return; }
      setShowFindReturn(false);
      setFindDocNo('');
      setReturnSale(sale);
    } catch (e: any) {
      setFindError(e.message ?? 'Could not look that up.');
    } finally {
      setFinding(false);
    }
  };

  // ---- success screen ----
  if (done) {
    const cust = custQ.data?.find(c => c.id === done.customerId);
    const receiptItems = done.lines;
    const buyer = done.customerId ? customerName(done.customerId) : null;
    const balance = done.total - done.paid;
    // Offline, the number is issued when the sale syncs.
    const invNo = done.docNo ?? (done.offline ? 'Not sent yet' : 'Receipt');
    const sendWa = () => {
      const text = receiptMessage({
        businessName: tenant?.name ?? 'Receipt', docNo: done.docNo, date: done.at,
        customerName: buyer,
        items: receiptItems, subtotal: done.subtotal, vatAmount: done.vat, vatRate: done.vatRate,
        total: done.total, paid: done.paid, change: done.change, balance, bank: tenant?.bank_details,
        payments: done.payments,
      });
      window.open(whatsappLink(cust?.phone, text), '_blank');
    };
    const logoData = async () => {
      if (!tenant?.logo_url) return null;
      try { return await branding.toDataUrl(tenant.logo_url); } catch { return null; }
    };
    const makePdf = async (out?: { blob?: boolean }) => {
      const logo = await logoData();
      return generateInvoicePdf({
        companyName: tenant?.name ?? 'My Business', invoiceNo: invNo,
        companyAddress: tenant?.address,
        date: done.at.toISOString().split('T')[0],
        customerName: buyer ?? 'Walk-in Customer',
        customerPhone: cust?.phone, customerAddress: cust?.address,
        items: receiptItems, total: done.total, paid: done.paid, balance,
        subtotal: done.subtotal, vatAmount: done.vat, vatRate: done.vatRate,
        tin: tenant?.tin, logoDataUrl: logo,
        bankDetails: balance > 0 ? tenant?.bank_details : null,
        payments: done.payments,
      }, out);
    };
    const dl = () => makePdf();
    // On a phone: the PDF itself, logo and all, straight into WhatsApp.
    const sendPdf = async () => {
      try {
        const blob = await makePdf({ blob: true });
        if (!blob) return;
        const r = await sharePdf(blob, `${invNo}.pdf`, `Receipt from ${tenant?.name ?? 'us'}`);
        if (r === 'download') toast.info('The PDF was downloaded. Attach it in WhatsApp.');
      } catch {
        toast.error('Could not make the PDF. Try again.');
      }
    };
    const print = async () => printReceipt({
      logoUrl: await logoData(),
      companyName: tenant?.name ?? 'My Business', companyAddress: tenant?.address, tin: tenant?.tin,
      invoiceNo: invNo, date: done.at,
      customerName: buyer,
      items: receiptItems, subtotal: done.subtotal, vatAmount: done.vat, vatRate: done.vatRate,
      total: done.total, paid: done.paid, change: done.change, balance, offline: done.offline,
      payments: done.payments,
    }, paperWidth);
    const changeWidth = (w: ReceiptWidth) => { setReceiptWidth(w); setPaperWidth(w); };
    return (
      <div className="pos-success">
        <div className={`ps-card${done.offline ? ' is-offline' : ''}`}>
          <div className="ps-icon" aria-hidden="true">{done.offline ? <CloudOff size={30} /> : <CheckCircle2 size={30} />}</div>
          <h1>{done.offline ? 'Saved offline' : done.again ? 'Last sale' : 'Sale complete'}</h1>
          {done.docNo && <p className="ps-sub">Invoice {done.docNo}</p>}
          {done.offline && <p className="ps-note">No network right now. This sale is saved on this device and sends by itself when the internet is back. Don't clear this browser's data before then.</p>}

          {/* The one number the cashier acts on next, so it's the biggest. */}
          {done.change > 0 && !done.again && (
            <div className="ps-change" role="status">
              <span>Give change</span>
              <strong>{fmt(done.change)}</strong>
            </div>
          )}

          <dl className="ps-figures">
            <div><dt>Total</dt><dd>{fmt(done.total)}</dd></div>
            {done.payments?.length
              ? done.payments.map(p => <div key={p.name}><dt>{p.name}</dt><dd>{fmt(p.amount)}</dd></div>)
              : <div><dt>Paid</dt><dd>{fmt(done.paid)}</dd></div>}
            {balance > 0 && <div className="is-owed"><dt>Owed by {buyer ?? 'the customer'}</dt><dd>{fmt(balance)}</dd></div>}
          </dl>

          <div className="ps-actions">
            <button className="btn-secondary" onClick={print}><Printer size={16} /> Print receipt</button>
            <button className="btn-secondary" onClick={dl}><FileText size={16} /> Invoice PDF</button>
            {canSharePdf() && <button className="btn-secondary" onClick={sendPdf}><Share2 size={16} /> Send PDF</button>}
            <button className="btn-ghost" onClick={sendWa}><MessageCircle size={16} /> WhatsApp</button>
          </div>
          <div className="ps-paper" role="group" aria-label="Receipt paper width">
            <span>Receipt paper</span>
            {([58, 80] as ReceiptWidth[]).map(w => (
              <button key={w} type="button" aria-pressed={paperWidth === w}
                      className={paperWidth === w ? 'is-on' : ''} onClick={() => changeWidth(w)}>{w}mm</button>
            ))}
          </div>
          <button className="btn-primary ps-next" autoFocus onClick={nextSale}>
            {done.again ? 'Back to the till' : 'New sale'} <kbd>Enter</kbd>
          </button>
        </div>
      </div>
    );
  }

  if (goodsQ.loading && !goodsQ.data) return <Loading shape="till" label="Opening the till" />;
  if (goodsQ.error) return <ErrorState message={goodsQ.error} onRetry={goodsQ.refetch} />;
  if (till.blocked) return <OpenTillScreen onOpened={till.refetch} />;

  const touch = !finePointer();
  const needsCustomer = payMode !== 'full' && !customerId;
  const chargeLabel = checkingOut ? 'Processing…'
    : paidTill ? 'Finish sale (paid)'
    : blocker ?? (payMode === 'credit' ? 'Sell on credit'
      : payMode === 'part' ? `Take ${fmt(paid)} now`
      : confirmedVia ? 'Show transfer details' : `Charge ${fmt(total)}`);
  const charge = () => (paidTill ? completeTill(paidTill) : confirmedVia ? startTransfer() : checkout());
  const customerField = (idp: string) => (
                <div className="co-field">
                  <div className="co-label-row">
                    <label htmlFor={idp}><UserRound size={13} aria-hidden="true" /> Customer</label>
                    {!newCust && (
                      <button type="button" className="co-link" onClick={() => { if (!locked()) setNewCust({ name: '', phone: '', fields: {} }); }}>
                        <Plus size={13} aria-hidden="true" /> New customer
                      </button>
                    )}
                  </div>
                  {newCust ? (
                    <div className="co-newcust">
                      <input aria-label="Customer name" placeholder="Name" autoFocus value={newCust.name}
                             onChange={e => setNewCust(n => n && { ...n, name: e.target.value })}
                             onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); saveNewCustomer(); } }} />
                      <input aria-label="Phone number" placeholder="Phone (for WhatsApp)" inputMode="tel" value={newCust.phone}
                             onChange={e => setNewCust(n => n && { ...n, phone: e.target.value })}
                             onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); saveNewCustomer(); } }} />
                      {requiredFields.map(d => {
                        const value = newCust.fields[d.key] ?? '';
                        const set = (v: string) => setNewCust(n => n && { ...n, fields: { ...n.fields, [d.key]: v } });
                        return d.type === 'select' ? (
                          <select key={d.key} aria-label={d.label} className="co-select" value={value} onChange={e => set(e.target.value)}>
                            <option value="">{d.label}</option>
                            {(d.options ?? []).map(o => <option key={o} value={o}>{o}</option>)}
                          </select>
                        ) : (
                          <input key={d.key} aria-label={d.label} placeholder={d.label} value={value}
                                 type={d.type === 'date' ? 'date' : 'text'} inputMode={d.type === 'number' ? 'decimal' : undefined}
                                 onChange={e => set(e.target.value)} />
                        );
                      })}
                      <div className="co-newcust-actions">
                        <button type="button" className="btn-secondary btn-sm" onClick={() => setNewCust(null)}>Cancel</button>
                        <button type="button" className="btn-primary btn-sm" disabled={savingCust} onClick={saveNewCustomer}>
                          {savingCust ? 'Adding…' : 'Add customer'}
                        </button>
                      </div>
                    </div>
                  ) : (
                  <SearchSelect id={idp} className={needsCustomer ? 'is-needed' : undefined}
                                value={customerId} onChange={id => { if (!locked()) setCustomerId(id); }} noun="customer"
                                emptyLabel="Walk-in customer" searchPlaceholder="Search name, company or phone"
                                aria-describedby={needsCustomer ? `${idp}-help` : undefined}
                                options={(custQ.data ?? []).map(c => ({ value: c.id, label: customerLabel(c), hint: c.phone }))}
                                createLabel={q => q ? `+ Add “${q}” as a new customer` : '+ New customer'}
                                onCreate={q => { if (locked()) return; const isPhone = /^[\d\s+-]{5,}$/.test(q); setNewCust({ name: isPhone ? '' : q, phone: isPhone ? q : '', fields: {} }); }} />
                  )}
                  {needsCustomer && (
                    <p id={`${idp}-help`} className="co-help is-warn">
                      Pick who is buying. An unpaid balance needs a name, or it never shows up under who owes you.
                    </p>
                  )}
                </div>
  );

  return (
    <div className="pos-page">
      {till.shift && <TillHeader shift={till.shift} onChanged={till.refetch} />}
      <div className="pos">
        {/* ---------------- products ---------------- */}
        <section className="pos-products" aria-label="Products">
          {goodsQ.isOffline && <OfflineBanner label="product list" />}
          <div className="pos-toolbar">
            <label className="pos-search" data-tour="pos-search">
              <Search size={18} aria-hidden="true" />
              <span className="sr-only">Search products or scan a barcode</span>
              <input
                ref={searchRef}
                value={search}
                onChange={e => setSearch(e.target.value)}
                onKeyDown={onSearchKey}
                onFocus={e => e.currentTarget.select()}
                role="combobox"
                aria-expanded="true"
                aria-controls="till-plist"
                aria-activedescendant={activeIdx >= 0 && shown[activeIdx] ? `prow-${shown[activeIdx].id}` : undefined}
                placeholder="Search or scan a barcode"
                autoFocus={finePointer()}
                autoComplete="off"
              />
              {search
                ? <button type="button" className="pos-search__clear" onClick={() => { setSearch(''); searchRef.current?.focus(); }} aria-label="Clear search"><X size={16} /></button>
                : <kbd className="pos-search__kbd" aria-hidden="true">/</kbd>}
            </label>
            <button className="pos-tool" onClick={() => setShowScanner(true)} title="Scan with the camera" aria-label="Scan with the camera">
              <ScanLine size={18} aria-hidden="true" /> <span>Scan</span>
            </button>
            <button className="pos-tool" onClick={() => { setFindDocNo(''); setFindError(null); setShowFindReturn(true); }} title="Return an item" aria-label="Return an item">
              <Undo2 size={18} aria-hidden="true" /> <span>Returns</span>
            </button>
            {hasFeature(tenant, 'deposits') && (
              <Link className="pos-tool" to="/deposits" title="Customers paying small small"><PiggyBank size={18} aria-hidden="true" /> <span>Deposits</span></Link>
            )}
            {held.length > 0 && (
              <button className="pos-tool pos-tool--held" onClick={() => setShowHeld(true)}
                      title="Sales on hold" aria-label={`Held sales, ${held.length}`}>
                <PauseCircle size={18} aria-hidden="true" /> <span>Held</span>
                <b className="pos-tool__count" aria-hidden="true">{held.length}</b>
              </button>
            )}
          </div>

          {groups.length > 0 && (
            <div className="pos-groups" role="group" aria-label="Product groups" data-tour="pos-groups">
              {[{ id: '', name: 'All' }, ...groups].map(g => (
                <button key={g.id} type="button" aria-pressed={!q && group === g.id} className={!q && group === g.id ? 'is-on' : ''}
                        onClick={() => { setGroup(g.id); setSearch(''); }}>{g.name}</button>
              ))}
            </div>
          )}
          {!q && !group && buttons.length > 0 && (
            <div className="pos-buttons" role="group" aria-label="Quick buttons">
              {buttons.map(g => {
                const n = inCart.get(g.id) ?? 0, out = avail(g) <= 0;
                return (
                  <button key={g.id} type="button" disabled={out} onClick={() => addFromList(g)} className={n ? 'in-cart' : ''}
                          aria-label={`Add ${g.name}, ${fmt(resolvedPrice(g, 1))}${out ? ', out of stock' : n ? `, ${n} in this sale` : ''}`}>
                    <span>{g.name}</span><small>{out ? 'Out of stock' : fmt(resolvedPrice(g, 1))}</small>{n > 0 && <b>{n}</b>}
                  </button>
                );
              })}
            </div>
          )}

          <div className="pos-hint" aria-live="polite">
            {q
              ? <p>{firstSellable
                  ? <>Press <kbd>Enter</kbd> to add <strong>{firstSellable.name}</strong></>
                  : filtered.length ? 'Everything that matches is out of stock.' : ' '}
                  {filtered.length > RESULTS_CAP && <span className="pos-hint__more">Showing {RESULTS_CAP} of {filtered.length.toLocaleString()}. Keep typing to narrow it down.</span>}
                </p>
              : browsing
                ? <p><strong>Quick picks</strong><span>Your most-sold items. Search or scan to find any of your {goods.length.toLocaleString()} products.</span></p>
                : <p>{`${shown.length} product${shown.length === 1 ? '' : 's'}${multi ? ` · stock shown for ${myBranchName}` : ''}`}</p>}
          </div>

          <TillProductList
            items={shown}
            avail={avail}
            priceOf={g => resolvedPrice(g, 1)}
            inCart={inCart}
            onAdd={addFromList}
            activeIndex={activeIdx}
            where={multi ? 'here' : 'in stock'}
            fmt={fmt}
            empty={
              <div className="pos-noresults">
                {goods.length === 0
                  ? <p>No products yet. Add some in Inventory, then they appear here.</p>
                  : <>
                      <p>Nothing matches "{search.trim()}".</p>
                      <button type="button" className="btn-secondary btn-sm" onClick={() => { setSearch(''); searchRef.current?.focus(); }}>Clear search</button>
                    </>}
              </div>
            }
          />
        </section>

        {/* ---------------- current sale ---------------- */}
        <section className={`pos-cart${cartOpen ? ' is-open' : ''}${cart.length ? ' has-items' : ''}`} aria-label="Current sale" data-tour="pos-cart">
          <header className="cart-head">
            <button type="button" className="cart-close" onClick={() => setCartOpen(false)} aria-label="Back to products"><X size={20} /></button>
            <h2>Current sale{multi ? <small> · {myBranchName}</small> : null}</h2>
            {itemCount > 0 && <span className="cart-count">{itemCount} item{itemCount === 1 ? '' : 's'}</span>}
            {cart.length > 0 && (
              <button type="button" className="cart-hold" onClick={() => { if (!locked()) setAskHold(true); }}
                      title="Hold this sale and serve the next customer" aria-label="Hold this sale">
                <PauseCircle size={15} aria-hidden="true" /><span>Hold</span>
              </button>
            )}
            {cart.length > 0 && (
              <button type="button" className="cart-clear" onClick={() => setConfirmClear(true)} title="Clear this sale" aria-label="Clear sale">
                <Trash2 size={15} aria-hidden="true" />
              </button>
            )}
          </header>

          {cart.length > 0 && <div className="cart-cust">{customerField('pos-customer')}</div>}

          <div className="cart-lines" ref={linesRef}>
            {cart.length === 0 ? (
              <div className="cart-empty">
                <ShoppingCart size={30} aria-hidden="true" />
                <p>Tap a product, or scan a barcode, to start a sale.</p>
                {lastSale && (
                  <button type="button" className="btn-secondary btn-sm" onClick={() => setDone(lastSale)}>
                    <Printer size={14} aria-hidden="true" /> Last sale {fmt(lastSale.total)}: receipt
                  </button>
                )}
                {held.length > 0 && (
                  <button type="button" className="btn-secondary btn-sm" onClick={() => setShowHeld(true)}>
                    <PauseCircle size={14} aria-hidden="true" /> {held.length} sale{held.length === 1 ? '' : 's'} on hold
                  </button>
                )}
              </div>
            ) : cart.map(l => {
              const list = resolvedPrice(l.good, l.qty);
              const discounted = l.unitPrice < list;
              const atMax = l.qty >= avail(l.good);
              return (
                <div
                  key={l.good.id + (flash?.id === l.good.id ? `-${flash.n}` : '')}
                  data-line={l.good.id}
                  className={`cart-line${flash?.id === l.good.id ? ' is-flash' : ''}`}
                >
                  <div className="cl-info">
                    <div className="cl-name" title={l.good.name}>{l.good.name}</div>
                    <div className="cl-price">
                      <span>{fmt(l.unitPrice)} each</span>
                      {discounted && <s>{fmt(list)}</s>}
                      {tiersEnabled && (
                        <button type="button" className="cl-edit" onClick={() => { if (!locked()) setDiscountLine(l); }}
                                aria-label={`Change price for ${l.good.name}`}>
                          <Tag size={11} aria-hidden="true" />{l.manual ? 'Edit' : 'Price'}
                        </button>
                      )}
                    </div>
                    {l.manual && l.discountReason && <div className="cl-reason">{l.discountReason}</div>}
                  </div>
                  <div className="cl-qty" role="group" aria-label={`Quantity of ${l.good.name}`}>
                    <button type="button" onClick={() => stepQty(l.good.id, -1)}
                            aria-label={l.qty === 1 ? `Remove ${l.good.name}` : `One less ${l.good.name}`}>
                      {l.qty === 1 ? <Trash2 size={13} /> : <Minus size={14} />}
                    </button>
                    <QtyInput value={l.qty} unit={l.good.unit} name={l.good.name} onCommit={n => setQty(l.good.id, n)} onCode={scannedInQty} />
                    <button type="button" onClick={() => stepQty(l.good.id, 1)} disabled={atMax}
                            aria-label={`One more ${l.good.name}`} title={atMax ? `That's all ${where}` : undefined}>
                      <Plus size={14} />
                    </button>
                  </div>
                  <div className="cl-amount">{fmt(l.qty * l.unitPrice)}</div>
                </div>
              );
            })}
          </div>

          {cart.length > 0 && (
            <div className="co-foot">
              {(totalDiscount > 0 || vatRate > 0 || tiersEnabled) && <div className="co-totals">
                  {(totalDiscount > 0 || vatRate > 0) && (
                    <div className="co-row"><span>Subtotal</span><span>{fmt(cartSubtotal)}</span></div>
                  )}
                  {totalDiscount > 0 && (
                    <div className="co-row is-saving"><span>Discount</span><span>−{fmt(totalDiscount)}</span></div>
                  )}
                  {vatRate > 0 && (
                    <div className="co-row"><span>VAT {vatRate}%</span><span>{fmt(vatAmt)}</span></div>
                  )}
                  {tiersEnabled && (showOrderDiscount || orderDiscount > 0 ? (
                    <div className="co-discount">
                      <label htmlFor="pos-order-discount">Order discount</label>
                      <div className="co-money">
                        <span aria-hidden="true">₦</span>
                        <NumberInput id="pos-order-discount" value={orderDiscount}
                                     onChange={v => { if (v !== orderDiscount && !locked()) setOrderDiscount(Math.max(0, Math.min(v, cartSubtotal))); }} placeholder="0" />
                      </div>
                    </div>
                  ) : (
                    <button type="button" className="co-link" onClick={() => { if (!locked()) setShowOrderDiscount(true); }}>
                      <Tag size={13} /> Add order discount
                    </button>
                  ))}
                </div>}
              <div className="co-sum">
                <span>Total</span>
                <strong>{fmt(total)}</strong>
              </div>
              {paidTill && (
                <div className="tender-feedback is-change co-paid" role="status"><strong>{fmt(paidTill.amount)}</strong> is already paid. Finish the sale to save it.</div>
              )}
              <button className="checkout-btn" onClick={() => setPayOpen(true)} data-tour="pos-pay">
                <span>{paidTill ? 'Finish sale' : `Charge ${fmt(total)}`}</span>
                <kbd>Ctrl ↵</kbd>
              </button>
            </div>
          )}
        </section>

        {/* Phones: the sale lives in a sheet, and this bar is how you get there. */}
        {cart.length > 0 && !cartOpen && (
          <button type="button" className="pos-mobilebar" onClick={() => setCartOpen(true)} data-tour="pos-cart">
            <span className="mb-count">{itemCount}</span>
            <span className="mb-label">View sale</span>
            <strong>{fmt(total)}</strong>
            <ChevronUp size={18} aria-hidden="true" />
          </button>
        )}

        {payOpen && cart.length > 0 && (
          <Modal onClose={() => { if (!checkingOut) setPayOpen(false); }} maxWidth={860}>
            <div className="modal-header">
              <h2>Take payment</h2>
              <button className="close-btn" onClick={() => setPayOpen(false)} disabled={checkingOut} aria-label="Back to the sale"><X size={18} /></button>
            </div>
            <div className="modal-body pay-step">
             <div className="pay-half">
              <div className="pay-due">
                <span>Amount due</span>
                <strong>{fmt(total)}</strong>
                <small>{itemCount} item{itemCount === 1 ? '' : 's'} · {customerId ? customerName(customerId) : 'Walk-in customer'}</small>
              </div>
              {payMode !== 'full' && customerField('pos-pay-customer')}
              <div className="co-field">
                  <div className="co-label-row">
                    <span className="co-label" id="pos-pay-label">Payment</span>
                    {liveProviders.length > 0 && (
                      <button type="button" className="help-icon-btn co-help-btn" onClick={() => setTillHelp(true)}
                              aria-label="How Pay by transfer works" title="How Pay by transfer works">
                        <HelpCircle size={14} />
                      </button>
                    )}
                  </div>
                  {!split && <div className="pay-methods" role="radiogroup" aria-labelledby="pos-pay-label">
                    {methodTiles.map(t => {
                      const Icon = t.icon;
                      return (
                        <button key={t.key} type="button" role="radio" aria-checked={t.on} title={t.title}
                                className={`pay-method${t.on ? ' is-on' : ''}${t.key === 'credit' ? ' is-credit' : ''}`}
                                onClick={t.pick} disabled={!!paidTill}>
                          <Icon size={20} strokeWidth={1.8} aria-hidden="true" />
                          <span>{t.label}</span>
                        </button>
                      );
                    })}
                  </div>}
                  {payMode !== 'credit' && !confirmedVia && (
                    <div className="co-switches">
                      {!split && (
                        <label className="co-switch">
                          <input type="checkbox" checked={payMode === 'part'}
                                 onChange={e => { setPayMode(e.target.checked ? 'part' : 'full'); setTendered(0); }} />
                          <span>Paying part now, rest later</span>
                        </label>
                      )}
                      {payMode === 'full' && splitChoices.length >= 2 && (
                        <label className="co-switch">
                          <input type="checkbox" checked={!!split} disabled={!!paidTill}
                                 onChange={e => (e.target.checked ? startSplit() : stopSplit())} />
                          <span>Split payment</span>
                        </label>
                      )}
                    </div>
                  )}
                </div>
             </div>
             <div className="pay-half">
                {paidTill && (
                  <div className="tender-feedback is-change" role="status">
                    <strong>{fmt(paidTill.amount)}</strong> is in{confirmedVia ? `, confirmed by ${PROVIDER_LABEL[confirmedVia]}` : ''}. The sale itself is not saved yet, so press Finish sale.
                  </div>
                )}
                  {!split && transferOn && (liveProviders.length > 0 || bankAccounts.length > 1) && (
                    <div className="pay-into">
                      <span className="pay-into-label" id="pos-into-label">Transfer into</span>
                      <div className="pay-into-list" role="radiogroup" aria-labelledby="pos-into-label">
                        {liveProviders.map(lp => (
                          <button key={lp.provider} type="button" role="radio" disabled={!!paidTill}
                                  aria-checked={confirmedVia === lp.provider}
                                  className={`pay-into-opt${confirmedVia === lp.provider ? ' is-on' : ''}`}
                                  onClick={() => pickConfirmed(lp.provider)}>
                            <ShieldCheck size={18} aria-hidden="true" />
                            <span className="pio-text">
                              <strong>{PROVIDER_LABEL[lp.provider]}</strong>
                              <small>Confirmed for you</small>
                            </span>
                          </button>
                        ))}
                        {manualTransferId && bankAccounts.length > 0 && bankAccounts.map(a => {
                          const on = !confirmedVia && transferAcct?.id === a.id;
                          return (
                            <button key={a.id} type="button" role="radio" disabled={!!paidTill}
                                    aria-checked={on}
                                    className={`pay-into-opt is-manual${on ? ' is-on' : ''}`}
                                    onClick={() => { setTransferAcctId(a.id); pickMethod(manualTransferId); }}>
                              <Landmark size={18} aria-hidden="true" />
                              <span className="pio-text">
                                <strong>{a.bank_name || a.name}</strong>
                                <small>{a.account_number ? `•••• ${a.account_number.slice(-4)}` : a.name}</small>
                              </span>
                            </button>
                          );
                        })}
                        {manualTransferId && bankAccounts.length === 0 && (
                          <button type="button" role="radio" disabled={!!paidTill}
                                  aria-checked={!confirmedVia}
                                  className={`pay-into-opt is-manual${!confirmedVia ? ' is-on' : ''}`}
                                  onClick={() => pickMethod(manualTransferId)}>
                            <Landmark size={18} aria-hidden="true" />
                            <span className="pio-text">
                              <strong>Bank account</strong>
                              <small>Check it yourself</small>
                            </span>
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                  {!split && transferOn && !confirmedVia && transferAcct && (
                    <div className="pay-acct" aria-live="polite">
                      <span className="pay-acct-label">Customer pays into</span>
                      <strong className="pay-acct-no">{transferAcct.account_number || 'Not set'}</strong>
                      <span className="pay-acct-name">{[transferAcct.bank_name, transferAcct.name].filter(Boolean).join(' · ')}</span>
                      {transferAcct.account_number && (
                        <button type="button" className="pay-acct-copy" onClick={() => {
                          navigator.clipboard?.writeText(transferAcct.account_number ?? '').then(() => toast.success('Account number copied.'), () => {});
                        }}><Copy size={14} aria-hidden="true" /> Copy</button>
                      )}
                      <small>Check your bank app for the alert before you press Charge.</small>
                    </div>
                  )}
                  {!split && transferOn && !confirmedVia && !transferAcct && profile?.role === 'admin' && acctQ.data && (
                    <p className="co-help co-setup-tip">
                      Add your bank accounts in <Link to="/money">Bank &amp; Cash</Link> so the till shows the account number to give the customer.
                    </p>
                  )}
                  {!split && transferOn && liveProviders.length === 0 && profile?.role === 'admin' && integQ.data && (
                    <p className="co-help co-setup-tip">
                      Tired of fake transfer alerts? <Link to="/settings?tab=payments">Set up Pay by transfer</Link> with Moniepoint, OPay or Paystack.
                    </p>
                  )}
                  {confirmedVia && !paidTill && (
                    <p className="co-help">Press the button below to show the customer an account number{confirmedVia === 'monnify' ? '' : ' or QR code'}. The sale completes once {PROVIDER_LABEL[confirmedVia]} confirms the money.</p>
                  )}
                  {split && splitParts && (
                    <div className="split-panel">
                      {splitParts.map((p, i) => {
                        const name = splitChoices.find(c => c.id === p.payTypeId)?.name ?? 'this part';
                        return (
                          <div className="split-row" key={i}>
                            <select className="co-select split-method" value={p.payTypeId} disabled={!!paidTill}
                                    aria-label={`Part ${i + 1} method`}
                                    onChange={e => setPart(i, { payTypeId: e.target.value })}>
                              {!p.payTypeId && <option value="">Choose</option>}
                              {splitChoices.map(c => (
                                <option key={c.id} value={c.id}
                                        disabled={c.id !== p.payTypeId && splitParts.some(q => q.payTypeId === c.id)}>{c.name}</option>
                              ))}
                            </select>
                            <div className="amount-field split-amount">
                              <span className="affix" aria-hidden="true">₦</span>
                              <NumberInput className="tender-input" value={p.amount} aria-label={`Amount by ${name}`}
                                           onChange={v => setPart(i, { amount: v })} placeholder="0"
                                           onKeyDown={e => { if (e.key === 'Enter' && !blocker) checkout(); }} />
                            </div>
                            {splitParts.length > 2 && (
                              <button type="button" className="split-remove" onClick={() => removePart(i)}
                                      aria-label={`Remove ${name}`} title="Remove">
                                <X size={16} />
                              </button>
                            )}
                          </div>
                        );
                      })}
                      {splitParts.length < Math.min(4, splitChoices.length) && (
                        <button type="button" className="split-add" onClick={addPart}>
                          <Plus size={15} /> Add another method
                        </button>
                      )}
                      <div className={`tender-feedback ${splitLeft === 0 && splitBlocker ? 'is-balance' : splitLeft === 0 ? 'is-change' : splitLeft > 0 ? 'is-balance' : 'is-short'}`} role="status">
                        {splitLeft === 0 && splitBlocker ? splitBlocker : splitLeft === 0 ? <>Adds up to <strong>{fmt(total)}</strong></>
                          : splitLeft > 0 ? <>Still to pay <strong>{fmt(splitLeft)}</strong></>
                          : <>More than the total by <strong>{fmt(-splitLeft)}</strong></>}
                      </div>
                    </div>
                  )}
                {payMode === 'full' && !split && !isCash && !transferOn && payType && (
                  <div className="pay-tell">
                    <CreditCard size={22} strokeWidth={1.8} aria-hidden="true" />
                    <p>Take <strong>{fmt(total)}</strong> by {payType.name}. Press Charge once it goes through.</p>
                  </div>
                )}
                {payMode === 'full' && !split && transferOn && !confirmedVia && !transferAcct && (
                  <div className="pay-tell">
                    <Landmark size={22} strokeWidth={1.8} aria-hidden="true" />
                    <p>Check your bank app for <strong>{fmt(total)}</strong> before you press Charge.</p>
                  </div>
                )}

                {payMode === 'full' && !split && isCash && !transferOn && (
                  <div className="tender-panel">
                    <div className="tp-head">
                      <label htmlFor="pos-tendered">Cash given <em>optional</em></label>
                      {touch && <button type="button" className={`kp-toggle${showKeypad ? ' is-on' : ''}`}
                              onClick={() => setShowKeypad(k => !k)} aria-pressed={showKeypad}>
                        <Calculator size={14} /> Keypad
                      </button>}
                    </div>
                    <div className="amount-field">
                      <span className="affix" aria-hidden="true">₦</span>
                      <NumberInput id="pos-tendered" className="tender-input" value={tendered} onChange={setTendered} autoFocus={!touch}
                                   placeholder={total.toLocaleString()}
                                   onKeyDown={e => { if (e.key === 'Enter' && !blocker) checkout(); }} />
                    </div>
                    <div className="quick-amounts">
                      {quickCashOptions(total).map((v, i) => (
                        <button key={v} type="button" className={tendered === v ? 'is-on' : ''} onClick={() => setTendered(v)}>
                          {i === 0 ? 'Exact' : fmt(v)}
                        </button>
                      ))}
                    </div>
                    {showKeypad && <NumericKeypad value={tendered} onChange={setTendered} />}
                    {tendered > 0 && tendered < total && (
                      <div className="tender-feedback is-short">Short by <strong>{fmt(total - tendered)}</strong></div>
                    )}
                    {change > 0 && !blocker && <div className="tender-feedback is-change">Give change <strong>{fmt(change)}</strong></div>}
                  </div>
                )}

                {payMode === 'part' && (
                  <div className="tender-panel">
                    <div className="tp-head">
                      <label htmlFor="pos-part">Amount paid now</label>
                      {touch && <button type="button" className={`kp-toggle${showKeypad ? ' is-on' : ''}`}
                              onClick={() => setShowKeypad(k => !k)} aria-pressed={showKeypad}>
                        <Calculator size={14} /> Keypad
                      </button>}
                    </div>
                    <div className="amount-field">
                      <span className="affix" aria-hidden="true">₦</span>
                      <NumberInput id="pos-part" className="tender-input" value={tendered} autoFocus={!touch && !!customerId}
                                   onChange={v => setTendered(Math.min(v, total))} placeholder="0" />
                    </div>
                    {quickPartOptions(total).length > 0 && (
                      <div className="quick-amounts">
                        {quickPartOptions(total).map(v => (
                          <button key={v} type="button" className={tendered === v ? 'is-on' : ''} onClick={() => setTendered(v)}>
                            Half · {fmt(v)}
                          </button>
                        ))}
                      </div>
                    )}
                    {showKeypad && <NumericKeypad value={tendered} onChange={v => setTendered(Math.min(v, total))} />}
                    <div className="tender-feedback is-balance">
                      Left owing <strong>{fmt(total - Math.min(tendered, total))}</strong>
                    </div>
                  </div>
                )}

                {payMode === 'credit' && (
                  <div className="tender-feedback is-balance">
                    Nothing paid today. <strong>{fmt(total)}</strong> goes on {customerId ? customerName(customerId) : 'the customer'}'s account.
                  </div>
                )}

                {payMode !== 'full' && profile?.role === 'cashier' && (
                  <p className="tender-monitor">
                    Credit is recorded under your name and reported to the owner.
                  </p>
                )}
             </div>
            </div>
            <div className="modal-footer pay-step-foot">
              <button type="button" className="btn-secondary" onClick={() => setPayOpen(false)} disabled={checkingOut}>Back to sale</button>
              <button className={`checkout-btn${blocker && !paidTill ? ' is-blocked' : ''}`}
                      onClick={charge} disabled={checkingOut || (!!blocker && !paidTill)}>
                <span>{chargeLabel}</span>
                {!blocker && !checkingOut && <kbd>Ctrl ↵</kbd>}
              </button>
            </div>
          </Modal>
        )}

        {confirmClear && cart.length > 0 && (
          <Modal onClose={() => setConfirmClear(false)} maxWidth={440}>
            <div className="modal-header">
              <h2>Clear this sale?</h2>
              <button className="close-btn" onClick={() => setConfirmClear(false)} aria-label="Close"><X size={18} /></button>
            </div>
            <div className="modal-body">
              <div className="confirm-sale">
                <span>{customerId ? customerName(customerId) : 'Walk-in customer'} · {itemCount} item{itemCount === 1 ? '' : 's'}</span>
                <strong>{fmt(total)}</strong>
              </div>
              {paidTill ? (
                <div className="confirm-warn" role="alert">
                  <strong>{fmt(paidTill.amount)} has already been paid for this sale</strong>
                  <p>Clearing it does not send the money back. It stays under Money received, so tell the owner.</p>
                </div>
              ) : <p className="confirm-text">Every item comes off the till. To finish it later, hold it instead.</p>}
            </div>
            <div className="modal-footer">
              <button type="button" className="btn-secondary" autoFocus onClick={() => setConfirmClear(false)}>Keep it</button>
              <button type="button" className="btn-danger" onClick={clearSale}><Trash2 size={15} aria-hidden="true" /> Clear sale</button>
            </div>
          </Modal>
        )}

        {askHold && cart.length > 0 && (
          <Modal onClose={() => setAskHold(false)} maxWidth={440}>
            <div className="modal-header">
              <h2>Put this sale on hold?</h2>
              <button className="close-btn" onClick={() => setAskHold(false)} aria-label="Close"><X size={18} /></button>
            </div>
            <div className="modal-body">
              <div className="confirm-sale">
                <span>{customerId ? customerName(customerId) : 'Walk-in customer'} · {itemCount} item{itemCount === 1 ? '' : 's'}</span>
                <strong>{fmt(total)}</strong>
              </div>
              <p className="confirm-text">The till clears so you can serve the next customer. Pick this sale up again from <strong>Held</strong>.</p>
            </div>
            <div className="modal-footer">
              <button type="button" className="btn-secondary" onClick={() => setAskHold(false)}>Cancel</button>
              <button type="button" className="btn-primary" autoFocus onClick={holdCurrent}>
                <PauseCircle size={15} aria-hidden="true" /> Hold sale
              </button>
            </div>
          </Modal>
        )}

        {askResume && (() => {
          const h = askResume;
          const items = h.lines.reduce((sum, l) => sum + l.qty, 0);
          return (
            <Modal onClose={() => setAskResume(null)} maxWidth={480}>
              <div className="modal-header">
                <h2>Resume {h.label}'s sale?</h2>
                <button className="close-btn" onClick={() => setAskResume(null)} aria-label="Close"><X size={18} /></button>
              </div>
              <div className="modal-body">
                <div className="confirm-sale">
                  <span>{h.label} · {items} item{items === 1 ? '' : 's'}</span>
                  <strong>{fmt(h.total)}</strong>
                </div>
                {cart.length > 0 ? (
                  <div className="confirm-warn" role="alert">
                    <strong>There is already a sale on the till</strong>
                    <span>{customerId ? customerName(customerId) : 'Walk-in customer'} · {itemCount} item{itemCount === 1 ? '' : 's'} · {fmt(total)}</span>
                    <p>Only one sale can be open at a time. Hold it to finish later, or cancel it.</p>
                  </div>
                ) : (
                  <p className="confirm-text">Its items go back on the till. Prices and stock are checked again first.</p>
                )}
              </div>
              <div className="modal-footer">
                <button type="button" className="btn-secondary" onClick={() => setAskResume(null)}>Back</button>
                {cart.length > 0 ? (
                  <>
                    <button type="button" className="btn-danger" onClick={() => resumeHeld(h, 'cancel')}>Cancel current sale</button>
                    <button type="button" className="btn-primary" autoFocus onClick={() => resumeHeld(h, 'hold')}>Hold it and resume</button>
                  </>
                ) : (
                  <button type="button" className="btn-primary" autoFocus onClick={() => resumeHeld(h)}>
                    <PlayCircle size={15} aria-hidden="true" /> Resume sale
                  </button>
                )}
              </div>
            </Modal>
          );
        })()}

        {showScanner && <BarcodeScanner onScan={handleScan} onClose={() => setShowScanner(false)} />}

        {showFindReturn && (
          <Modal onClose={() => setShowFindReturn(false)} maxWidth={460}>
            <div className="modal-header">
              <h2>Find a sale to return</h2>
              <button className="close-btn" onClick={() => setShowFindReturn(false)} aria-label="Close"><X size={18} /></button>
            </div>
            <div className="modal-body">
              {findError && <ErrorState message={findError} />}
              <div className="form-group">
                <label htmlFor="pos-find-doc">Invoice number</label>
                <input id="pos-find-doc" value={findDocNo} autoFocus placeholder="e.g. INV-000123"
                       onChange={e => setFindDocNo(e.target.value)}
                       onKeyDown={e => { if (e.key === 'Enter') findReturn(); }} />
                <small className="form-hint">Printed on the receipt. The last digits are enough, like 139.</small>
              </div>
              {(recentQ.data?.length ?? 0) > 0 && (
                <div className="recent-sales">
                  <h3>{profile?.role === 'cashier' ? 'Your latest sales' : 'Latest sales'}</h3>
                  <ul>
                    {recentQ.data!.map(r => (
                      <li key={r.id}>
                        <button type="button" onClick={() => { setShowFindReturn(false); setReturnSale(r); }}>
                          <span><strong>{returnInvoiceNo(r)}</strong><small>{customerNameOrNull(r.customer_id)}</small></span>
                          <b>{fmt(r.total_amount)}</b>
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
            <div className="modal-footer">
              <button type="button" className="btn-secondary" onClick={() => setShowFindReturn(false)}>Cancel</button>
              <button type="button" className="btn-primary" disabled={finding || !findDocNo.trim()} onClick={findReturn}>
                {finding ? 'Looking…' : 'Find sale'}
              </button>
            </div>
          </Modal>
        )}

        {showHeld && (
          <Modal onClose={() => setShowHeld(false)} maxWidth={560}>
            <div className="modal-header">
              <h2>Held sales</h2>
              <button className="close-btn" onClick={() => setShowHeld(false)} aria-label="Close"><X size={18} /></button>
            </div>
            <div className="modal-body">
              {held.length === 0 ? (
                <p className="held-empty">Nothing on hold. Tap Hold on a sale to park it while you serve someone else.</p>
              ) : (
                <ul className="held-list">
                  {held.map(h => {
                    const items = h.lines.reduce((sum, l) => sum + l.qty, 0);
                    const preview = h.lines.slice(0, 2).map(l => `${l.qty} × ${l.name}`).join(', ')
                      + (h.lines.length > 2 ? `, +${h.lines.length - 2} more` : '');
                    const armed = armDiscard === h.id;
                    return (
                      <li key={h.id} className="held-row">
                        <div className="held-info">
                          <div className="held-top">
                            <strong>{h.label}</strong>
                            <span>{heldAgo(h.heldAt)}{heldByLabel(h, profile?.id) ? ` · held by ${heldByLabel(h, profile?.id)}` : ''}</span>
                          </div>
                          <div className="held-items" title={preview}>{preview}</div>
                        </div>
                        <div className="held-total">
                          {fmt(h.total)}
                          <small>{items} item{items === 1 ? '' : 's'}</small>
                        </div>
                        <div className="held-actions">
                          <button type="button" className="btn-primary btn-sm" onClick={() => { if (locked()) return; setShowHeld(false); setAskResume(h); }}>
                            <PlayCircle size={15} aria-hidden="true" /> Resume
                          </button>
                          <button type="button" className={`held-discard${armed ? ' is-armed' : ''}`} onClick={() => discardHeld(h.id)}
                                  aria-label={armed ? `Tap again to discard ${h.label}'s sale` : `Discard ${h.label}'s sale`}>
                            <Trash2 size={14} aria-hidden="true" />{armed && <span>Discard?</span>}
                          </button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
              <p className="held-note">
                Held sales are saved on this device, shared by everyone who signs in on it. They don’t reserve stock, so an item
                can sell out before you resume. A resumed sale counts in the shift of whoever charges it.
                {cart.length > 0 && ' If you resume one, you choose what happens to the sale you’re on now.'}
              </p>
            </div>
          </Modal>
        )}

        {returnSale && (
          <ReturnModal
            sale={returnSale}
            customerName={customerNameOrNull}
            productName={productName}
            companyName={tenant?.name ?? 'My Business'}
            invoiceNo={returnInvoiceNo(returnSale)}
            payTypes={payQ.data ?? []}
            hasCustomer={!!returnSale.customer_id}
            onClose={() => setReturnSale(null)}
            onDone={() => { setReturnSale(null); goodsQ.refetch(); levelsQ.refetch(); }}
          />
        )}

        {discountLine && (
          <LinePriceModal
            productName={discountLine.good.name}
            qty={discountLine.qty}
            unit={discountLine.good.unit ?? undefined}
            currentPrice={discountLine.unitPrice}
            listPrice={resolvedPrice(discountLine.good, discountLine.qty)}
            reason={discountLine.discountReason}
            onSave={(price, reason) => applyLinePrice(discountLine.good.id, price, reason)}
            onClose={() => setDiscountLine(null)}
          />
        )}

        {tillHelp && <PaymentHelp topic="till" webhookUrl="" onClose={() => setTillHelp(false)} />}

        {waiting && (
          <TransferWaitModal
            payment={waiting}
            onPaid={tp => completeTill(tp)}
            onCancel={() => setWaiting(null)}
            onRetry={() => { setWaiting(null); startTransfer(); }}
          />
        )}

        {needsApproval && (
          <ApprovalModal
            pending={approving}
            error={approvalError}
            onCancel={() => { setNeedsApproval(false); setApprovalError(null); }}
            onApprove={(managerId, pin) => (paidTill ? completeTill(paidTill, { userId: managerId, pin }) : checkout({ userId: managerId, pin }))}
          />
        )}
      </div>
    </div>
  );
}
