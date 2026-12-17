import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Search, CornerDownLeft, Plus, Monitor, Receipt, DollarSign, PackagePlus, Upload, Sparkles,
  Users, Package, UserCheck, Boxes, ArrowRight, TrendingUp, BadgeCheck,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { customers as customersApi, finishedGoods as goodsApi, suppliers as suppliersApi, materials as materialsApi } from '../lib/api';
import { canAccess } from '../lib/permissions';
import type { Role, Tenant } from '../lib/AuthContext';
import { lockFor, ROUTE_FEATURE, upgradeLink, FeatureLock } from '../lib/features';
import PlanTag from './PlanTag';
import { matchesQuery, matchScore } from '../lib/fuzzy';
import { NAV_EVENT } from '../lib/useOpenFromUrl';
import './CommandPalette.scss';

export interface PalettePage { to: string; label: string; icon: LucideIcon; section: string }

interface Item {
  id: string;
  group: 'Do something' | 'Go to' | 'Customers' | 'Products' | 'Suppliers' | 'Raw materials';
  label: string;
  hint?: string;
  icon: LucideIcon;
  to: string;
  lock?: FeatureLock | null;
}

interface Props {
  role: Role | undefined;
  retail: boolean;
  pages: PalettePage[];
  open: boolean;
  onClose: () => void;
  /** For marking tools that are on a higher plan. */
  tenant?: Pick<Tenant, 'plan' | 'trial_ends_at' | 'plan_expires_at'> | null;
}

const nameOf = (r: { first_name: string | null; last_name: string | null; company_store: string | null }) =>
  [r.first_name, r.last_name].filter(Boolean).join(' ').trim() || r.company_store?.trim() || 'No name';

const PER_GROUP = 6;
const GROUP_ORDER: Item['group'][] = ['Do something', 'Go to', 'Customers', 'Products', 'Suppliers', 'Raw materials'];

// Ctrl K / Cmd K: one box to jump to any page, find a customer, product or
// supplier, or start a common job. Records load the first time it opens.
export default function CommandPalette({ role, retail, pages, open, onClose, tenant }: Props) {
  // A tool on a higher plan: the owner sees it tagged and lands on Billing;
  // staff, who can't upgrade, don't see it at all.
  const withLock = useCallback(<T extends Item>(it: T): T | null => {
    const f = ROUTE_FEATURE[it.to.split('?')[0]];
    const lock = f && tenant !== undefined ? lockFor(tenant, f) : null;
    if (!lock) return it;
    if (role !== 'admin') return null;
    return { ...it, lock, to: upgradeLink(f) };
  }, [tenant, role]);
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const [records, setRecords] = useState<Item[] | null>(null);
  const [loadingRecords, setLoadingRecords] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);

  const actions = useMemo<Item[]>(() => {
    const a: (Item & { need: string })[] = [
      { id: 'a-sale', group: 'Do something', label: 'New sale', hint: 'Sales Orders', icon: Plus, to: '/sales?open=new-sale', need: '/sales' },
      { id: 'a-pos', group: 'Do something', label: 'Open the till', hint: 'Point of Sale', icon: Monitor, to: '/pos', need: '/pos' },
      { id: 'a-quote', group: 'Do something', label: 'New quote', hint: 'Quotes', icon: Receipt, to: '/quotes?open=new-quote', need: '/quotes' },
      { id: 'a-exp', group: 'Do something', label: 'Log an expense', hint: 'Expenses', icon: DollarSign, to: '/expenses?open=new-expense', need: '/expenses' },
      { id: 'a-order', group: 'Do something', label: 'Order stock from a supplier', hint: 'Purchases', icon: PackagePlus, to: '/purchases?open=order-stock', need: '/purchases' },
      { id: 'a-stmt', group: 'Do something', label: 'Check a bank statement', hint: 'Bank & Cash', icon: Upload, to: '/money', need: '/money' },
      { id: 'a-cash', group: 'Do something', label: 'Can I afford it? See cash ahead', hint: 'Reports', icon: TrendingUp, to: '/reports/cash-ahead', need: '/reports' },
      { id: 'a-pass', group: 'Do something', label: 'Get a Financial Passport for a loan', hint: 'Lenders', icon: BadgeCheck, to: '/passport', need: '/passport' },
      { id: 'a-ask', group: 'Do something', label: 'Ask ProfixBook a question', hint: 'Assistant', icon: Sparkles, to: '/assistant', need: '/assistant' },
    ];
    return a.filter(x => canAccess(role, x.need)).map(({ need, ...x }) => withLock(x as Item)).filter((x): x is Item => !!x);
  }, [role, withLock]);

  const pageItems = useMemo<Item[]>(
    () => pages.map(p => withLock<Item>({ id: `p-${p.to}`, group: 'Go to', label: p.label, hint: p.section, icon: p.icon, to: p.to })).filter((x): x is Item => !!x),
    [pages, withLock]);

  const loadRecords = useCallback(async () => {
    if (records || loadingRecords) return;
    setLoadingRecords(true);
    const safe = <T,>(p: Promise<T[]>) => p.catch(() => [] as T[]);
    const [cs, gs, ss, ms] = await Promise.all([
      canAccess(role, '/customers') || canAccess(role, '/sales') ? safe(customersApi.list()) : Promise.resolve([]),
      canAccess(role, '/finished-goods') ? safe(goodsApi.list()) : Promise.resolve([]),
      canAccess(role, '/suppliers') ? safe(suppliersApi.list()) : Promise.resolve([]),
      !retail && canAccess(role, '/inventory') ? safe(materialsApi.list()) : Promise.resolve([]),
    ]);
    const customersTo = canAccess(role, '/customers') ? '/customers' : '/sales';
    setRecords([
      ...cs.map(c => ({ id: `c-${c.id}`, group: 'Customers' as const, label: nameOf(c), hint: [c.company_store, c.phone].filter(Boolean).join(' · '), icon: Users,
        to: `${customersTo}?find=${encodeURIComponent(nameOf(c))}` })),
      ...gs.map(g => ({ id: `g-${g.id}`, group: 'Products' as const, label: g.name, hint: g.barcode ?? undefined, icon: Package,
        to: `/finished-goods?find=${encodeURIComponent(g.name)}` })),
      ...ss.map(s => ({ id: `s-${s.id}`, group: 'Suppliers' as const, label: nameOf(s), hint: s.phone ?? undefined, icon: UserCheck,
        to: `/suppliers?find=${encodeURIComponent(nameOf(s))}` })),
      ...ms.map(m => ({ id: `m-${m.id}`, group: 'Raw materials' as const, label: m.name, hint: m.unit ?? undefined, icon: Boxes,
        to: `/inventory?find=${encodeURIComponent(m.name)}` })),
    ]);
    setLoadingRecords(false);
  }, [records, loadingRecords, role, retail]);

  useEffect(() => {
    if (!open) return;
    returnFocus.current = document.activeElement as HTMLElement | null;
    setQuery(''); setActive(0);
    loadRecords();
    const t = window.setTimeout(() => inputRef.current?.focus(), 0);
    return () => window.clearTimeout(t);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const results = useMemo(() => {
    const q = query.trim();
    if (!q) return [...actions, ...pageItems.slice(0, 8)];
    const pool = [...actions, ...pageItems, ...(records ?? [])];
    const hits = pool.filter(i => matchesQuery(`${i.label} ${i.hint ?? ''}`, q));
    const out: Item[] = [];
    for (const g of GROUP_ORDER) {
      const inGroup = hits.filter(i => i.group === g)
        .sort((a, b) => matchScore(b.label, q) - matchScore(a.label, q) || a.label.localeCompare(b.label));
      out.push(...inGroup.slice(0, PER_GROUP));
    }
    return out;
  }, [query, actions, pageItems, records]);

  useEffect(() => { setActive(0); }, [query]);
  useEffect(() => {
    listRef.current?.querySelector(`[data-idx="${active}"]`)?.scrollIntoView?.({ block: 'nearest' });
  }, [active]);

  const close = () => {
    onClose();
    returnFocus.current?.focus?.();
  };

  const go = (item: Item) => {
    onClose();
    navigate(item.to);
    // Tell a page that is already open to read its ?open / ?find.
    window.setTimeout(() => window.dispatchEvent(new Event(NAV_EVENT)), 0);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive(a => Math.min(a + 1, results.length - 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(a => Math.max(a - 1, 0)); }
    else if (e.key === 'Enter') { e.preventDefault(); const it = results[active]; if (it) go(it); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
    else if (e.key === 'Tab') { e.preventDefault(); }
  };

  if (!open) return null;

  let lastGroup = '';
  return (
    <div className="cmdk-scrim" onMouseDown={e => { if (e.target === e.currentTarget) close(); }}>
      <div className="cmdk" role="dialog" aria-modal="true" aria-label="Search ProfixBook" onKeyDown={onKeyDown}>
        <div className="cmdk-input">
          <Search size={18} aria-hidden="true" />
          <input
            ref={inputRef}
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder="Search pages, customers, products, or type what you want to do"
            role="combobox"
            aria-expanded="true"
            aria-controls="cmdk-list"
            aria-activedescendant={results[active] ? `cmdk-${results[active].id}` : undefined}
            aria-autocomplete="list"
            spellCheck={false}
          />
          <kbd className="cmdk-esc">Esc</kbd>
        </div>
        <div className="cmdk-list" id="cmdk-list" role="listbox" ref={listRef} aria-label="Results">
          {results.length === 0 ? (
            <div className="cmdk-empty">
              {loadingRecords ? 'Looking through your records…' : <>Nothing matches “{query.trim()}”. Try a shorter word or a phone number.</>}
            </div>
          ) : results.map((it, idx) => {
            const header = it.group !== lastGroup ? it.group : null;
            lastGroup = it.group;
            const Icon = it.icon;
            return (
              <React.Fragment key={it.id}>
                {header && <div className="cmdk-group" role="presentation">{header}</div>}
                <div
                  id={`cmdk-${it.id}`}
                  data-idx={idx}
                  role="option"
                  aria-selected={idx === active}
                  className={`cmdk-row${idx === active ? ' is-active' : ''}`}
                  onMouseMove={() => idx !== active && setActive(idx)}
                  onClick={() => go(it)}
                >
                  <span className="cmdk-ico"><Icon size={16} aria-hidden="true" /></span>
                  <span className="cmdk-text">
                    <span className="cmdk-label">{it.label}</span>
                    {it.hint && <span className="cmdk-hint">{it.hint}</span>}
                  </span>
                  {it.lock && <PlanTag lock={it.lock} />}
                  {idx === active
                    ? <CornerDownLeft size={14} className="cmdk-enter" aria-hidden="true" />
                    : <ArrowRight size={14} className="cmdk-arrow" aria-hidden="true" />}
                </div>
              </React.Fragment>
            );
          })}
          {loadingRecords && results.length > 0 && query.trim() && (
            <div className="cmdk-loading" role="status">Still loading customers and products…</div>
          )}
        </div>
        <div className="cmdk-foot" aria-hidden="true">
          <span><kbd>↑</kbd><kbd>↓</kbd> move</span>
          <span><kbd>Enter</kbd> open</span>
          <span><kbd>Esc</kbd> close</span>
        </div>
      </div>
    </div>
  );
}
