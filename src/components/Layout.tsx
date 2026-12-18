import React, { useState, useEffect, useLayoutEffect, useRef, useCallback } from 'react';
import { useLocation, useNavigate, Link } from 'react-router-dom';
import {
  LayoutDashboard, ShoppingCart, Package, Truck,
  FlaskConical, DollarSign, Users, UserCheck, BarChart2, ArrowLeft, ArrowLeftRight, Bell, LogOut, Settings as SettingsIcon, Lightbulb, Monitor, Upload, ShieldCheck, Landmark, BadgeCheck, CloudOff, CloudUpload, ClipboardCheck, PiggyBank, CalendarDays, UsersRound, WifiOff, AlertTriangle, XCircle, Menu, UserCircle, MapPin, Repeat, Layers, Receipt, Send, Sparkles, LifeBuoy, Bug, Building2, MessageSquare, Wallet,
  Search, HandCoins, CalendarClock, Hourglass, CheckCircle2, Stamp, PanelLeftClose, PanelLeftOpen, ScanBarcode, Home, Factory
} from 'lucide-react';
import { stock, branches as branchesApi, support as supportApi, platform as platformApi, alerts as alertsApi, offline as offlineApi, StockLevel, AlertsSummary, OfflineSummary } from '../lib/api';
import { naira } from '../lib/money';
import CommandPalette, { PalettePage } from './CommandPalette';
import { useQuery } from '../lib/hooks';
import { accountState } from '../lib/accountState';
import { useAuth } from '../lib/AuthContext';
import { useToast } from '../lib/ToastContext';
import { canAccess } from '../lib/permissions';
import { useBranches } from '../lib/useBranches';
import { lowStockRows } from '../lib/branchStock';
import { useOnlineSync } from '../lib/useOnlineSync';
import PendingSyncPanel, { WaitingNotice } from './PendingSyncPanel';
import ErrorBoundary from './ErrorBoundary';
import BrandMark from './BrandMark';
import { HelpButton, PageTour } from './help/HelpCenter';
import { isRetail, label } from '../retail';
import { lockFor, ROUTE_FEATURE, effectivePlan, planLevel, newOnPlan } from '../lib/features';
import PlanTag from './PlanTag';
import { RETAIL_GROUPS, MAKER_GROUPS, NavGroup } from './shell/navGroups';
import { ShopMenu, PhoneBar, SideNav, fillGroups, NavEntry } from './shell/Nav';
import '../styles/layout.scss';
import '../styles/shop.scss';
import '../styles/maker.scss';

const navItems = [
  {
    section: 'Overview',
    items: [
      { to: '/dashboard', label: 'Dashboard', icon: LayoutDashboard },
      { to: '/assistant', label: 'Ask ProfixBook', icon: Sparkles },
    ],
  },
  {
    section: 'Sales',
    items: [
      { to: '/pos', label: 'Point of Sale', icon: Monitor },
      { to: '/sales', label: 'Sales Orders', icon: ShoppingCart },
      { to: '/deposits', label: 'Deposits', icon: PiggyBank },
      { to: '/quotes', label: 'Quotes', icon: Receipt },
      { to: '/deliveries', label: 'Deliveries', icon: Send },
      { to: '/money-received', label: 'Money Received', icon: BadgeCheck },
      { to: '/offline-sales', label: 'Offline sales', icon: CloudUpload },
      { to: '/match-payment', label: 'Match Bank Payment', icon: Landmark },
    ],
  },
  {
    // Who owes you and who you owe, side by side.
    section: 'People',
    items: [
      { to: '/customers', label: 'Customers', icon: Users },
      { to: '/suppliers', label: 'Suppliers', icon: UserCheck },
    ],
  },
  {
    section: 'Production',
    items: [
      { to: '/production', label: 'Production', icon: FlaskConical },
      { to: '/finished-goods', label: 'Finished Goods', icon: Package },
      { to: '/stock-count', label: 'Stock count', icon: ClipboardCheck },
      { to: '/batches', label: 'Batches', icon: Layers },
      { to: '/transfers', label: 'Stock Transfers', icon: Repeat },
      { to: '/stock-movement', label: 'Stock Movement', icon: ArrowLeftRight },
      { to: '/stock-alerts', label: 'Stock Alerts', icon: Bell },
    ],
  },
  {
    section: 'Procurement',
    items: [
      { to: '/purchases', label: 'Purchases', icon: Truck },
      { to: '/inventory', label: 'Raw Materials', icon: Package },
    ],
  },
  {
    section: 'Finance',
    items: [
      { to: '/money', label: 'Bank & Cash', icon: Wallet },
      { to: '/expenses', label: 'Expenses', icon: DollarSign },
      { to: '/reports/daily', label: 'Daily report', icon: CalendarDays },
      { to: '/reports', label: 'Reports', icon: BarChart2 },
      { to: '/insights', label: 'Smart Insights', icon: Lightbulb },
      { to: '/passport', label: 'Financial Passport', icon: Stamp },
    ],
  },
  {
    section: 'Admin',
    items: [
      { to: '/staff', label: 'Staff', icon: UsersRound },
      { to: '/import', label: 'Import Data', icon: Upload },
      { to: '/audit', label: 'Audit Log', icon: ShieldCheck },
      { to: '/settings', label: 'Settings', icon: SettingsIcon },
    ],
  },
  {
    section: 'Help',
    items: [
      { to: '/support', label: 'Contact Support', icon: LifeBuoy },
    ],
  },
];

// Only meaningful when there's somewhere to send stock.
const MULTI_BRANCH_ONLY = new Set(['/transfers']);

// A retail tenant buys sellable stock directly (migration 0045) rather
// than manufacturing it from raw materials, so these two screens have
// nothing for it to do — see plan §1.3 / §3.6.
const MANUFACTURING_ONLY = new Set(['/production', '/inventory']);

const pageTitles: Record<string, string> = {
  '/dashboard': 'Dashboard',
  '/money': 'Bank & Cash',
  '/money/statements': 'Bank & Cash',
  '/pos': 'Point of Sale',
  '/match-payment': 'Match Bank Payment',
  '/money-received': 'Money Received',
  '/offline-sales': 'Offline sales',
  '/import': 'Import Data',
  '/sales': 'Sales Orders',
  '/quotes': 'Quotes',
  '/deliveries': 'Deliveries',
  '/customers': 'Customers',
  '/production': 'Production',
  '/finished-goods': 'Finished Goods',
  '/batches': 'Batches',
  '/transfers': 'Stock Transfers',
  '/purchases': 'Purchases',
  '/inventory': 'Raw Materials',
  '/suppliers': 'Suppliers',
  '/expenses': 'Expenses',
  '/stock-movement': 'Stock Movement',
  '/reports': 'Reports',
  '/reports/daily': 'Daily report',
  '/stock-count': 'Stock count',
  '/deposits': 'Deposits',
  '/staff': 'Staff',
  '/stock-alerts': 'Stock Alerts',
  '/insights': 'Smart Insights',
  '/passport': 'Financial Passport',
  '/profile': 'My Profile',
  '/settings': 'Settings',
  '/audit': 'Audit Log',
  '/assistant': 'Ask ProfixBook',
  '/support': 'Support',
  '/platform': 'Platform Overview',
  '/platform/tenants': 'Tenants',
  '/platform/payments': 'Payments',
  '/platform/support': 'Support Tickets',
  '/platform/errors': 'App errors',
};

const roleLabels: Record<string, string> = {
  admin: 'Administrator',
  sales: 'Sales',
  inventory: 'Inventory',
  accounts: 'Accounts',
  cashier: 'Cashier',
};

export default function Layout({ children }: { children: React.ReactNode }) {
  const location = useLocation();
  const navigate = useNavigate();
  const toast = useToast();
  const { profile, tenant, isPlatformAdmin, signOut } = useAuth();
  const role = profile?.role;
  const { multi, active, myBranchId, myBranchName } = useBranches();

  // Staff are alerted about their own branch's shelves; admin and accounts
  // about every branch. Quantities only — stock_levels() carries no costs.
  // A tenant-less platform admin (profile is null) has no branch to ask
  // about at all — stock.levels() is simply skipped for that account.
  const seeAll = role === 'admin' || role === 'accounts';

  // When the plan goes up, say what just opened. The last plan seen is kept
  // per business, so a fresh sign-in or a new trial doesn't toast.
  const planNow = tenant ? effectivePlan(tenant) : null;
  useEffect(() => {
    if (!tenant || !planNow || role !== 'admin') return;
    const key = `pfb-plan-seen:${tenant.id}`;
    const before = localStorage.getItem(key);
    localStorage.setItem(key, planNow);
    if (!before || before === planNow || planLevel(planNow) <= planLevel(before) || planNow === 'trial') return;
    const opened = newOnPlan(before, planNow);
    const name = planNow.charAt(0).toUpperCase() + planNow.slice(1);
    const list = opened.length > 3 ? `${opened.slice(0, 3).join(', ')} and more` : opened.join(', ');
    toast.success(opened.length ? `${name} is on. ${list} ${opened.length === 1 ? 'is' : 'are'} open now.` : `${name} is on.`);
  }, [tenant?.id, planNow, role]); // eslint-disable-line react-hooks/exhaustive-deps
  const { data: levels } = useQuery<StockLevel[]>(
    () => (profile ? stock.levels(seeAll ? null : myBranchId) : Promise.resolve([])), [profile, seeAll, myBranchId]);
  const { online, waitingCount, queue } = useOnlineSync();
  const [showSync, setShowSync] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [switching, setSwitching] = useState(false);
  const notifRef = useRef<HTMLDivElement>(null);
  // The account menu in the top bar: the one place Sign out is always in
  // reach. On a phone the sidebar (and its footer) is hidden in a drawer.
  const [accountOpen, setAccountOpen] = useState(false);
  const accountRef = useRef<HTMLDivElement>(null);

  const handleSignOutClick = () => {
    // Nothing to lose by leaving: they go out whoever is signed in.
    if (waitingCount > 0) toast.info(`${waitingCount} offline ${waitingCount === 1 ? 'sale' : 'sales'} will still send by ${waitingCount === 1 ? 'itself' : 'themselves'}.`);
    signOut();
  };

  // An admin's "working at" branch decides where their sales, purchases and
  // production are recorded. Every open screen is keyed to the old branch
  // (till stock, dashboard, alerts), so a full reload is the honest way to
  // make sure nothing stale is left showing.
  const switchBranch = async (id: string) => {
    if (!id || id === myBranchId) return;
    setSwitching(true);
    try {
      await branchesApi.setMine(id);
      window.location.reload();
    } catch (e: any) {
      toast.error(e?.message ?? 'Could not switch branch.');
      setSwitching(false);
    }
  };

  // Low/out-of-stock items feeding the notification bell.
  const alertItems = lowStockRows(levels).map(l => ({
    id: `${l.branch_id}:${l.product_id}`,
    name: l.name,
    where: multi && seeAll ? l.branch_name : '',
    out: Number(l.qty) <= 0,
    kind: l.product_kind === 'material' ? 'material' : 'product',
  }));
  const alertCount = alertItems.length;

  // Support replies this business hasn't read yet (0049), and on the admin
  // side, conversations waiting on a reply. Re-checked on every page change
  // so a badge clears as soon as the ticket has been opened.
  const supportUnreadQ = useQuery<number>(
    () => (profile ? supportApi.unreadCount() : Promise.resolve(0)), [profile, location.pathname]);
  const supportUnread = supportUnreadQ.data ?? 0;
  const adminWaitingQ = useQuery<number>(
    () => (isPlatformAdmin
      ? platformApi.tickets().then(ts => ts.filter(t => t.awaiting_reply).length).catch(() => 0)
      : Promise.resolve(0)),
    [isPlatformAdmin, location.pathname]);
  const adminWaiting = adminWaitingQ.data ?? 0;
  const openErrorsQ = useQuery<number>(
    () => (isPlatformAdmin ? platformApi.openErrorCount().catch(() => 0) : Promise.resolve(0)), [isPlatformAdmin, location.pathname]);
  const openErrors = openErrorsQ.data ?? 0;
  // Overdue debts, bills due, batches near expiry and bank lines to check
  // (0068). Loaded once, and again each time the bell is opened.
  const [paletteOpen, setPaletteOpen] = useState(false);
  const alertsQ = useQuery<AlertsSummary>(
    () => (profile && role !== 'cashier' ? alertsApi.summary().catch(() => ({} as AlertsSummary)) : Promise.resolve({} as AlertsSummary)),
    [profile, notifOpen]);
  const extra = alertsQ.data ?? {};
  // Sales made with no network (0076): what came in, and what needs a look.
  const offlineQ = useQuery<OfflineSummary>(
    () => (role === 'admin' || role === 'accounts' ? offlineApi.summary().catch(() => ({})) : Promise.resolve({})),
    [role, notifOpen, location.pathname]);
  const refetchOffline = offlineQ.refetch;
  useEffect(() => {
    const t = window.setInterval(() => { if (document.visibilityState === 'visible' && navigator.onLine) void refetchOffline(); }, 60_000);
    return () => window.clearInterval(t);
  }, [refetchOffline]);
  const off = offlineQ.data ?? {};
  const offlineCheck = (off.review ?? 0) + (off.missing ?? 0);
  const debtsN = extra.debts?.count ?? 0;
  const billsN = extra.bills?.count ?? 0;
  const expiringN = extra.expiring?.count ?? 0;
  const bankN = extra.bank?.count ?? 0;
  const bellCount = alertCount + supportUnread + debtsN + billsN + expiringN + offlineCheck + (bankN > 0 ? 1 : 0);
  const bellAllClear = bellCount === 0 && !off.today;

  // Ctrl K / Cmd K opens the search from anywhere.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen(o => !o);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Close the notification dropdown on outside click / route change.
  useEffect(() => {
    const onDoc = (e: MouseEvent) => {
      if (notifRef.current && !notifRef.current.contains(e.target as Node)) setNotifOpen(false);
      if (accountRef.current && !accountRef.current.contains(e.target as Node)) setAccountOpen(false);
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, []);
  useEffect(() => { setNotifOpen(false); setDrawerOpen(false); setAccountOpen(false); setPaletteOpen(false); }, [location.pathname]);

  const retail = isRetail(tenant);
  const title = (retail && location.pathname === '/finished-goods') ? 'Inventory'
    : (retail && location.pathname === '/sales') ? 'Sales'
    : pageTitles[location.pathname]
    // Detail pages (/platform/support/:id, /platform/tenants/:id, /support/:id)
    // take their section's title rather than falling back to "ProfixBook".
    ?? pageTitles[location.pathname.replace(/\/[^/]+$/, '')]
    ?? 'ProfixBook';
  const today = new Date().toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });

  const acct = accountState(tenant, role);
  // A platform admin's own account still has a tenant (every signup gets
  // one, even one created purely to be an admin) — but while they're
  // actually inside /platform/*, that tenant's own nav (POS, Production,
  // Raw Materials...) is irrelevant clutter, not a lighter version of the
  // app. Admin mode replaces the sidebar with just the platform tools
  // instead of appending them to an unrelated tenant's full nav.
  const inAdminMode = isPlatformAdmin && location.pathname.startsWith('/platform');
  const tenantName = inAdminMode ? 'ProfixBook' : (tenant?.name ?? 'ProfixBook');
  const initial = (tenantName[0] ?? 'P').toUpperCase();
  const userName = profile?.full_name ?? 'User';
  const userInitial = (userName[0] ?? 'U').toUpperCase();

  // Only show sections/items this role may access. A retail tenant also
  // loses Production and Raw Materials entirely (plan §1.3/§3.6) and gets
  // "Finished Goods" relabelled to "Inventory" via src/retail/labels.
  const visibleSections = inAdminMode ? [] : navItems
    .map(sec => ({
      ...sec,
      section: retail && sec.section === 'Production' ? 'Stock' : sec.section,
      items: sec.items
        .filter(it => canAccess(role, it.to) && (multi || !MULTI_BRANCH_ONLY.has(it.to)) && !(retail && MANUFACTURING_ONLY.has(it.to)))
        // Staff can't upgrade, so tools outside the plan are just noise for them.
        .filter(it => role === 'admin' || !ROUTE_FEATURE[it.to] || !lockFor(tenant, ROUTE_FEATURE[it.to]))
        .map(it => it.to === '/finished-goods' ? { ...it, label: label(retail, it.label, 'Inventory') }
        : it.to === '/sales' ? { ...it, label: label(retail, it.label, 'Sales') } : it),
    }))
    .filter(sec => sec.items.length > 0);

  // A shop's most-used screen is the till: Sales (Point of Sale first
  // within it) leads the whole sidebar in retail mode, ahead of Overview.
  if (retail) {
    const salesIdx = visibleSections.findIndex(s => s.section === 'Sales');
    if (salesIdx > 0) visibleSections.unshift(...visibleSections.splice(salesIdx, 1));
  }

  // Platform owner gets an extra section (not part of the tenant role
  // system) — the ONLY section at all once in admin mode.
  if (isPlatformAdmin) {
    visibleSections.push({
      section: 'Platform',
      items: [
        { to: '/platform', label: 'Overview', icon: ShieldCheck },
        { to: '/platform/tenants', label: 'Tenants', icon: Building2 },
        { to: '/platform/payments', label: 'Payments', icon: Receipt },
        { to: '/platform/support', label: 'Support Tickets', icon: LifeBuoy },
        { to: '/platform/errors', label: 'App errors', icon: Bug },
      ],
    });
    // Only shown for an admin who ALSO runs a real tenant of their own —
    // a pure platform-admin account (no profile/tenant at all) has
    // nowhere to "go back" to.
    if (inAdminMode && tenant) {
      visibleSections.push({ section: 'My Business', items: [{ to: '/dashboard', label: 'Back to my dashboard', icon: LayoutDashboard }] });
    }
  }

  const palettePages: PalettePage[] = visibleSections.flatMap(sec => sec.items.map(it => ({ ...it, section: sec.section })));
  const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

  // A shop and a producer get different frames around the same pages: the
  // shop a row of sections across the top, the producer a folding side menu
  // in the order goods move. See shell/navGroups.
  const shop = retail && !inAdminMode;
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.setAttribute('data-biz', shop ? 'retail' : 'maker');
    return () => root.removeAttribute('data-biz');
  }, [shop]);
  const [rail, setRail] = useState(() => { try { return localStorage.getItem('pfb-rail') === '1'; } catch { return false; } });
  const setRailSaved = (v: boolean) => { setRail(v); try { localStorage.setItem('pfb-rail', v ? '1' : '0'); } catch { /* private mode */ } };
  const closeDrawer = useCallback(() => setDrawerOpen(false), []);

  const entries: NavEntry[] = visibleSections.flatMap(sec => sec.items.map(it => {
    const lock = ROUTE_FEATURE[it.to] ? lockFor(tenant, ROUTE_FEATURE[it.to]) : null;
    return {
      to: it.to, label: it.label, icon: it.icon,
      badge: it.to === '/stock-alerts' ? alertCount : it.to === '/support' ? supportUnread : it.to === '/platform/support' ? adminWaiting : it.to === '/platform/errors' ? openErrors : it.to === '/offline-sales' ? offlineCheck : 0,
      tag: lock ? <PlanTag lock={lock} /> : undefined,
    };
  }));
  const platformGroups: NavGroup[] = isPlatformAdmin ? [
    { key: 'platform', label: 'Platform', icon: ShieldCheck, paths: ['/platform/tenants', '/platform/payments', '/platform/support', '/platform/errors', '/platform'] },
    ...(inAdminMode && tenant ? [{ key: 'mine', label: 'My business', icon: Home, paths: ['/dashboard'] }] : []),
  ] : [];
  const shopAll = fillGroups([...RETAIL_GROUPS, ...platformGroups], entries);
  const makerGroups = fillGroups(inAdminMode ? platformGroups : [...MAKER_GROUPS, ...platformGroups], entries);
  const canSell = entries.some(e => e.to === '/pos');
  // The phone bar: the first places this person can open.
  const barTabs = (shop
    ? shopAll.filter(g => (canSell ? ['home', 'sales', 'inventory'] : ['home', 'inventory', 'buying', 'money']).includes(g.key)).slice(0, 4)
        .map(g => ({ to: g.items[0].to, label: g.label, icon: g.icon, paths: g.paths, badge: g.key === 'inventory' ? alertCount : 0 }))
    : [
        { to: '/dashboard', label: 'Home', icon: LayoutDashboard, paths: ['/dashboard', '/assistant'] },
        { to: '/production', label: 'Produce', icon: Factory, paths: ['/production', '/batches'] },
        { to: '/finished-goods', label: 'Stock', icon: Package, paths: ['/finished-goods', '/inventory', '/stock-alerts', '/transfers', '/stock-movement'], badge: alertCount },
        { to: '/sales', label: 'Sales', icon: ShoppingCart, paths: ['/sales', '/quotes', '/deliveries', '/pos', '/customers'] },
      ].filter(t => entries.some(e => e.to === t.to)));
  const onTill = location.pathname === '/pos';
  // A shop's till needs the width, so the menu folds itself there.
  const folded = rail || (shop && onTill);

  // A till-only cashier (migration 0054) gets the till and nothing else:
  // no sidebar, no menu, no settings. Just who they are, sync status and
  // sign out around the POS screen.
  if (role === 'cashier') {
    return (
      <div className="till-shell">
        <header className="till-topbar">
          <div className="till-brand">
            {tenant?.logo_url
              ? <img src={tenant.logo_url} alt="" className="till-logo" />
              : <div className="logo-icon">{initial}</div>}
            <div>
              <div className="till-business">{tenantName}</div>
              <div className="till-sub">{multi ? `Till · ${myBranchName}` : 'Till'}</div>
            </div>
          </div>
          <div className="till-topbar-right">
            {(!online || waitingCount > 0) && (
              <button onClick={() => setShowSync(true)} aria-label="See what is waiting to send" className={`till-chip ${!online ? 'is-bad' : 'is-warn'}`}>
                {!online ? <WifiOff size={13} /> : <CloudOff size={13} />}
                {!online ? <>Offline<span className="sync-words">{waitingCount ? `, ${waitingCount} waiting` : ''}</span></> : <>{waitingCount}<span className="sync-words"> waiting to send</span></>}
              </button>
            )}
            <HelpButton variant="chip" />
            <button className="till-chip" onClick={() => navigate(onTill ? '/profile' : '/pos')}
              aria-label={onTill ? 'My profile' : 'Back to the till'}>
              {onTill ? <><UserCircle size={15} /> <span className="till-chip-label">{userName}</span></> : <><ArrowLeft size={15} /> Till</>}
            </button>
            <button className="till-chip" onClick={handleSignOutClick}><LogOut size={14} /> Sign out</button>
          </div>
        </header>
        <main className="till-content">
          <WaitingNotice online={online} waiting={waitingCount} onOpen={() => setShowSync(true)} />
          {!acct.live && (
            <div className="alert alert-warning" style={{ marginBottom: '1rem' }}>
              <AlertTriangle size={16} style={{ flexShrink: 0 }} />
              <div><strong>Read-only right now.</strong> Ask your manager to sort out the account before selling.</div>
            </div>
          )}
          <div className="page-under"><ErrorBoundary resetKey={location.pathname}>{children}</ErrorBoundary></div>
          <div id="page-slot" />
        </main>
        <PageTour />
        {showSync && <PendingSyncPanel queue={queue} online={online} onClose={() => setShowSync(false)} />}
      </div>
    );
  }

  const searchButton = !inAdminMode && (
              <button type="button" className="cmdk-trigger" onClick={() => setPaletteOpen(true)}
                      aria-label="Search pages, customers and products" aria-keyshortcuts={isMac ? 'Meta+K' : 'Control+K'}>
                <Search size={16} aria-hidden="true" />
                <span>{shop ? 'Search products, customers, pages' : 'Search or jump to…'}</span>
                <kbd aria-hidden="true">{isMac ? '⌘K' : 'Ctrl K'}</kbd>
              </button>
  );

  return (
    <div className={`app-shell ${shop ? 'is-shop' : 'is-maker'}${folded ? ' is-rail' : ''}${onTill ? ' is-till' : ''}`}>
      <a className="skip-link" href="#main">Skip to the page</a>
      <>
          <div className={`sidebar-scrim${drawerOpen ? ' show' : ''}`} onClick={() => setDrawerOpen(false)} />
          <aside className={`sidebar${drawerOpen ? ' open' : ''}`}>
            <div className="sidebar-logo">
              {/* A business sees its own logo or initial; the platform side (and
                  an account with no business) is ProfixBook itself. */}
              {inAdminMode || !tenant
                ? <BrandMark size={36} className="logo-mark" />
                : tenant.logo_url ? <img src={tenant.logo_url} alt="" className="logo-img" /> : <div className="logo-icon">{initial}</div>}
              <div className="logo-text">
                <div className="name">{tenantName}</div>
                <div className="tagline">{inAdminMode ? 'Platform Admin' : (multi ? myBranchName : 'ProfixBook')}</div>
              </div>
              {!(shop && onTill) && <button type="button" className="rail-btn" onClick={() => setRailSaved(!rail)} aria-label={rail ? 'Open the menu' : 'Fold the menu'} title={rail ? 'Open the menu' : 'Fold the menu'}>
                {rail ? <PanelLeftOpen size={18} /> : <PanelLeftClose size={18} />}
              </button>}
            </div>
            {shop && canSell && (
              <Link to="/pos" className={`side-sell${onTill ? ' is-on' : ''}`} title="Open till"><ScanBarcode size={20} aria-hidden="true" /><span>Open till</span></Link>
            )}
            <SideNav groups={shop ? shopAll : makerGroups} rail={folded && !drawerOpen} direct={shop && onTill} onUnrail={() => setRailSaved(false)} />
            <div className="sidebar-footer">
              <div className="user-info">
                <div className="avatar">{userInitial}</div>
                <div className="user-meta">
                  <div className="user-name">{userName}</div>
                  <div className="user-role">{inAdminMode ? 'Platform Admin' : (role ? roleLabels[role] : '')}</div>
                </div>
                <button className="signout-btn" onClick={handleSignOutClick} title="Sign out" aria-label="Sign out">
                  <LogOut size={16} />
                </button>
              </div>
            </div>
          </aside>
      </>


      <div className="main-content">
        <header className="topbar">
          <div className="topbar-left">
            {shop ? (
              <>
                <Link to="/dashboard" className="shop-brand" aria-label={`${tenantName}, home`}>
                  {tenant?.logo_url ? <img src={tenant.logo_url} alt="" /> : <span className="shop-mark">{initial}</span>}
                  <span className="shop-name">{tenantName}</span>
                </Link>
                {onTill ? <h2 className="till-title">Till</h2> : searchButton}
              </>
            ) : (
              <>
                <button className="topbar-menu-btn" onClick={() => setDrawerOpen(true)} aria-label="Open menu">
                  <Menu size={20} />
                </button>
                <h2>{title}</h2>
                <HelpButton />
              </>
            )}
          </div>
          <div className="topbar-right">
            {!shop && searchButton}
            {(!online || waitingCount > 0) && (
              <button
                onClick={() => setShowSync(true)}
                className="date-badge"
                style={{
                  display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer', border: 'none',
                  background: !online ? '#fef2f2' : '#fffbeb',
                  color: !online ? '#dc2626' : '#d97706',
                }}
                title="See what is waiting to send"
                aria-label="See what is waiting to send"
              >
                {!online ? <WifiOff size={13} /> : <CloudOff size={13} />}
                {!online ? <>Offline<span className="sync-words">{waitingCount ? `, ${waitingCount} waiting` : ''}</span></> : <>{waitingCount}<span className="sync-words"> waiting to send</span></>}
              </button>
            )}

            {/* Branch — an admin chooses where they're working; staff just see theirs */}
            {multi && (role === 'admin' ? (
              <label
                className="date-badge topbar-branch"
                style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}
                title="Where your sales, purchases and production are recorded"
              >
                <MapPin size={13} />
                <select
                  value={myBranchId ?? ''}
                  onChange={e => switchBranch(e.target.value)}
                  disabled={switching}
                  aria-label="Branch you're working at"
                  style={{ border: 'none', background: 'transparent', font: 'inherit', color: 'inherit', cursor: 'pointer', padding: 0 }}
                >
                  {active.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
                </select>
              </label>
            ) : (
              <span className="date-badge topbar-branch" style={{ display: 'flex', alignItems: 'center', gap: 6 }} title="Your branch">
                <MapPin size={13} /> {myBranchName}
              </span>
            ))}

            <span className="date-badge topbar-date">{today}</span>

            {/* Notifications: stock, money owed, bills, expiry, bank, support */}
            {(canAccess(role, '/stock-alerts') || supportUnread > 0 || bellCount > 0) && (
              <div className="notif-wrap" ref={notifRef}>
                <button
                  className={`icon-btn${notifOpen ? ' active-surface' : ''}`}
                  onClick={() => setNotifOpen(o => !o)}
                  aria-label={`Notifications${bellCount ? `, ${bellCount} new` : ''}`}
                  aria-expanded={notifOpen}
                >
                  <Bell size={18} />
                  {bellCount > 0 && <span className="icon-btn-badge">{bellCount > 9 ? '9+' : bellCount}</span>}
                </button>
                {notifOpen && (
                  <div className="notif-dropdown notif-wide" role="menu">
                    <div className="notif-head">
                      <h3>Needs your attention</h3>
                      {bellCount > 0 && <span className="notif-count">{bellCount}</span>}
                    </div>
                    <div className="notif-list">
                      {bellAllClear && (
                        <div className="notif-allclear">
                          <CheckCircle2 size={22} aria-hidden="true" />
                          <strong>All clear</strong>
                          <span>Nothing overdue, nothing running out, nothing to check.</span>
                        </div>
                      )}
                      {supportUnread > 0 && (
                        <Link to="/support" className="notif-item">
                          <span className="notif-dot info"><MessageSquare size={15} /></span>
                          <span className="notif-body">
                            <span className="notif-title">ProfixBook Support replied</span>
                            <span className="notif-sub">
                              {supportUnread === 1 ? '1 ticket has a new reply' : `${supportUnread} tickets have new replies`}
                            </span>
                          </span>
                        </Link>
                      )}
                      {offlineCheck > 0 && (
                        <Link to="/offline-sales" className="notif-item">
                          <span className="notif-dot crit"><CloudUpload size={15} /></span>
                          <span className="notif-body">
                            <span className="notif-title">{offlineCheck === 1 ? '1 offline sale needs' : `${offlineCheck} offline sales need`} checking</span>
                            <span className="notif-sub">
                              {[off.review ? `${off.review} not recorded yet` : '', off.missing ? `${off.missing} never arrived` : ''].filter(Boolean).join(' · ')}
                            </span>
                          </span>
                        </Link>
                      )}
                      {(off.today ?? 0) > 0 && (
                        <Link to="/offline-sales" className="notif-item">
                          <span className="notif-dot info"><CloudUpload size={15} /></span>
                          <span className="notif-body">
                            <span className="notif-title">{off.today === 1 ? '1 offline sale' : `${off.today} offline sales`} came in, {naira(off.today_total ?? 0)}</span>
                            <span className="notif-sub">In the last 24 hours. See who made them and when.</span>
                          </span>
                        </Link>
                      )}
                      {debtsN > 0 && extra.debts && (
                        <Link to="/sales" className="notif-item">
                          <span className="notif-dot crit"><HandCoins size={15} /></span>
                          <span className="notif-body">
                            <span className="notif-title">{naira(extra.debts.total)} overdue from customers</span>
                            <span className="notif-sub">
                              {extra.debts.top.slice(0, 3).map(d => `${d.name} ${naira(d.amount)} (${d.days} day${d.days === 1 ? '' : 's'} late)`).join(' · ')}
                              {debtsN > 3 ? ` · and ${debtsN - 3} more` : ''}
                            </span>
                          </span>
                        </Link>
                      )}
                      {billsN > 0 && extra.bills && (
                        <Link to="/purchases" className="notif-item">
                          <span className="notif-dot warn"><CalendarClock size={15} /></span>
                          <span className="notif-body">
                            <span className="notif-title">{naira(extra.bills.total)} to pay suppliers soon</span>
                            <span className="notif-sub">
                              {billsN === 1 ? '1 bill is' : `${billsN} bills are`} due within 3 days or already late
                              {extra.bills.top[0] ? ` · ${extra.bills.top[0].name} first` : ''}
                            </span>
                          </span>
                        </Link>
                      )}
                      {expiringN > 0 && extra.expiring && (
                        <Link to={canAccess(role, '/batches') ? '/batches' : '/stock-alerts'} className="notif-item">
                          <span className={`notif-dot ${extra.expiring.expired > 0 ? 'crit' : 'warn'}`}><Hourglass size={15} /></span>
                          <span className="notif-body">
                            <span className="notif-title">
                              {extra.expiring.expired > 0
                                ? `${extra.expiring.expired} batch${extra.expiring.expired === 1 ? ' has' : 'es have'} expired`
                                : `${expiringN} batch${expiringN === 1 ? '' : 'es'} expire within 14 days`}
                            </span>
                            <span className="notif-sub">{extra.expiring.top.slice(0, 3).map(b => b.name).join(' · ')}</span>
                          </span>
                        </Link>
                      )}
                      {bankN > 0 && (
                        <Link to="/money" className="notif-item">
                          <span className="notif-dot info"><Landmark size={15} /></span>
                          <span className="notif-body">
                            <span className="notif-title">{bankN} bank line{bankN === 1 ? '' : 's'} to check</span>
                            <span className="notif-sub">On {extra.bank?.statements === 1 ? '1 statement' : `${extra.bank?.statements} statements`}. Match them so your books agree with the bank.</span>
                          </span>
                        </Link>
                      )}
                      {canAccess(role, '/stock-alerts') && alertItems.slice(0, 5).map(a => (
                        <Link key={a.id} to="/stock-alerts" className="notif-item">
                          <span className={`notif-dot ${a.out ? 'crit' : 'warn'}`}>
                            {a.out ? <XCircle size={15} /> : <AlertTriangle size={15} />}
                          </span>
                          <span className="notif-body">
                            <span className="notif-title">{a.name}</span>
                            <span className="notif-sub">
                              {a.out ? 'Out of stock' : 'Low stock'} · {a.kind}{a.where ? ` · ${a.where}` : ''}
                            </span>
                          </span>
                        </Link>
                      ))}
                      {canAccess(role, '/stock-alerts') && alertItems.length > 5 && (
                        <Link to="/stock-alerts" className="notif-more">See all {alertItems.length} stock alerts</Link>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Account — every role: profile (own password) and sign out */}
            <div className="notif-wrap" ref={accountRef}>
              <button className={`account-btn${accountOpen ? ' active-surface' : ''}`} onClick={() => setAccountOpen(o => !o)}
                      aria-label="Account: profile and sign out" aria-expanded={accountOpen} aria-haspopup="menu">
                <span className="avatar">{userInitial}</span>
              </button>
              {accountOpen && (
                <div className="notif-dropdown account-menu" role="menu">
                  <div className="account-who">
                    <strong>{userName}</strong>
                    <span>{inAdminMode ? 'Platform Admin' : (role ? roleLabels[role] : '')}{tenant ? ` · ${tenantName}` : ''}</span>
                  </div>
                  <button role="menuitem" onClick={() => { setAccountOpen(false); navigate('/profile'); }}>
                    <UserCircle size={16} /> My profile
                  </button>
                  <button role="menuitem" className="is-danger" onClick={() => { setAccountOpen(false); handleSignOutClick(); }}>
                    <LogOut size={16} /> Sign out
                  </button>
                </div>
              )}
            </div>

            {shop && <HelpButton />}

            {/* Settings */}
            {!shop && canAccess(role, '/settings') && (
              <button className="icon-btn" onClick={() => navigate('/settings')} aria-label="Settings" title="Settings">
                <SettingsIcon size={18} />
              </button>
            )}
          </div>
        </header>

        <main className="page-content" id="main">
          <WaitingNotice online={online} waiting={waitingCount} onOpen={() => setShowSync(true)} />
          {!acct.live && (
            <div className="alert alert-warning" style={{ alignItems: 'flex-start', gap: 10, marginBottom: '1rem' }}>
              <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: 2 }} />
              <div>
                <strong>Read-only. Nothing can be saved right now.</strong>
                <div style={{ fontSize: '0.85rem', marginTop: 2 }}>{acct.message}</div>
              </div>
              {canAccess(role, '/settings') && (
                <Link className="btn-primary btn-sm" to="/settings" style={{ marginLeft: 'auto', flexShrink: 0 }}>
                  Billing
                </Link>
              )}
            </div>
          )}
          {acct.live && acct.notice && canAccess(role, '/settings') && location.pathname !== '/settings' && (
            <div className="alert alert-info" style={{ alignItems: 'flex-start', gap: 10, marginBottom: '1rem' }}>
              <div style={{ fontSize: '0.85rem' }}>{acct.notice}</div>
              <Link className="btn-primary btn-sm" to="/settings" style={{ marginLeft: 'auto', flexShrink: 0 }}>
                See plans
              </Link>
            </div>
          )}
          <div className="page-under"><ErrorBoundary resetKey={location.pathname}>{children}</ErrorBoundary></div>
          <div id="page-slot" />
        </main>
        <PageTour />
      </div>

      {!inAdminMode && !onTill && barTabs.length > 1 && (
        <PhoneBar tabs={barTabs} sell={shop && canSell} onMenu={() => setDrawerOpen(o => !o)} menuOpen={drawerOpen} />
      )}
      {shop && drawerOpen && (
        <ShopMenu groups={shopAll} name={tenantName} who={`${userName}${role ? ` · ${roleLabels[role]}` : ''}`} onClose={closeDrawer} onSignOut={handleSignOutClick} />
      )}

      <CommandPalette role={role} retail={retail} pages={palettePages} tenant={tenant} open={paletteOpen && !inAdminMode} onClose={() => setPaletteOpen(false)} />
      {showSync && <PendingSyncPanel queue={queue} online={online} onClose={() => setShowSync(false)} />}
    </div>
  );
}
