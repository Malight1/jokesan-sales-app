import React, { useEffect, useState } from 'react';
import { NavLink, Link, useLocation } from 'react-router-dom';
import { ChevronDown, ScanBarcode, Menu, X, LogOut } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { NavGroup, groupFor } from './navGroups';

export interface NavEntry { to: string; label: string; icon: LucideIcon; badge?: number; tag?: React.ReactNode }
export interface FilledGroup extends NavGroup { items: NavEntry[] }

export const fillGroups = (groups: NavGroup[], items: NavEntry[]): FilledGroup[] => {
  const by = new Map(items.map(i => [i.to, i]));
  return groups
    .map(g => ({ ...g, items: g.paths.map(p => by.get(p)).filter(Boolean) as NavEntry[] }))
    .filter(g => g.items.length > 0);
};

// The daily report has its own menu line, so Reports doesn't light up with it.
const lit = (to: string, path: string, active: boolean) => active && !(to === '/reports' && path === '/reports/daily');

const Badge = ({ n }: { n?: number }) => (n ? <span className="nav-badge">{n > 99 ? '99+' : n}</span> : null);
const sum = (g: FilledGroup) => g.items.reduce((t, i) => t + (i.badge ?? 0), 0);

// -------------------------------------------------------------- phones
// Four places and the menu. A shop's middle button is the till.
export function PhoneBar({ tabs, sell, onMenu, menuOpen }: {
  tabs: { to: string; label: string; icon: LucideIcon; paths: string[]; badge?: number }[];
  sell: boolean; onMenu: () => void; menuOpen: boolean;
}) {
  const { pathname } = useLocation();
  const half = Math.ceil(tabs.length / 2);
  const tab = (t: typeof tabs[number]) => {
    const on = !menuOpen && t.paths.some(p => pathname === p || pathname.startsWith(p + '/'));
    const Icon = t.icon;
    return (
      <Link key={t.to} to={t.to} className={`pb-tab${on ? ' is-on' : ''}`} aria-current={on ? 'page' : undefined}>
        <span className="pb-icon"><Icon size={22} />{t.badge ? <i className="pb-dot" /> : null}</span>{t.label}
      </Link>
    );
  };
  return (
    <nav className={`phone-bar${sell ? ' has-sell' : ''}`} aria-label="Main">
      {tabs.slice(0, sell ? half : tabs.length).map(tab)}
      {sell && <Link to="/pos" className="pb-sell"><span><ScanBarcode size={26} /></span>Sell</Link>}
      {sell && tabs.slice(half).map(tab)}
      <button type="button" className={`pb-tab${menuOpen ? ' is-on' : ''}`} onClick={onMenu} aria-expanded={menuOpen}>
        <span className="pb-icon"><Menu size={22} /></span>Menu
      </button>
    </nav>
  );
}

// Everything, one tap away, filling the phone screen.
export function ShopMenu({ groups, name, who, onClose, onSignOut }: {
  groups: FilledGroup[]; name: string; who: string; onClose: () => void; onSignOut: () => void;
}) {
  const { pathname } = useLocation();
  useEffect(() => {
    const was = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', esc);
    return () => { document.body.style.overflow = was; window.removeEventListener('keydown', esc); };
  }, [onClose]);
  return (
    <div className="shop-menu" role="dialog" aria-modal="true" aria-label="Menu">
      <header>
        <div><strong>{name}</strong><span>{who}</span></div>
        <button type="button" className="icon-btn" onClick={onClose} aria-label="Close menu"><X size={22} /></button>
      </header>
      <div className="shop-menu-body">
        {groups.map(g => (
          <section key={g.key}>
            <h3>{g.label}</h3>
            <div className="shop-menu-grid">
              {g.items.map(({ to, label, icon: Icon, badge, tag }) => (
                <NavLink key={to} to={to} onClick={onClose} className={({ isActive }) => `shop-menu-item${lit(to, pathname, isActive) ? ' is-on' : ''}`}>
                  <Icon size={20} /><span>{label}</span>{tag}<Badge n={badge} />
                </NavLink>
              ))}
            </div>
          </section>
        ))}
        <button type="button" className="shop-menu-out" onClick={onSignOut}><LogOut size={18} /> Sign out</button>
      </div>
    </div>
  );
}

// ------------------------------------------------------------ side menu
// Both kinds of business use it; shop.scss and maker.scss dress it. Groups
// fold, so twenty-odd pages read as eight lines, and the group being used is
// always open. A group with one page is a plain link. Folded to a strip,
// each group is one icon (at the till, the icon goes straight to its page).
export function SideNav({ groups, rail, direct, onUnrail }: {
  groups: FilledGroup[]; rail: boolean; direct?: boolean; onUnrail: () => void;
}) {
  const { pathname } = useLocation();
  const current = groupFor(groups, pathname)?.key;
  const [open, setOpen] = useState<Set<string>>(() => new Set(['overview', 'home', 'platform', ...(current ? [current] : [])]));
  useEffect(() => { if (current) setOpen(o => (o.has(current) ? o : new Set(o).add(current))); }, [current]);
  const toggle = (k: string) => setOpen(o => { const n = new Set(o); if (n.has(k)) n.delete(k); else n.add(k); return n; });

  if (rail) {
    return (
      <nav className="mk-nav is-rail" aria-label="Main">
        {groups.map(g => {
          const Icon = g.icon;
          if (direct) return (
            <Link key={g.key} to={g.items[0].to} className={`mk-rail${current === g.key ? ' is-on' : ''}`} title={g.label} aria-label={g.label}>
              <Icon size={20} />{sum(g) > 0 && <i className="pb-dot" />}
            </Link>
          );
          return (
            <button key={g.key} type="button" className={`mk-rail${current === g.key ? ' is-on' : ''}`} title={g.label} aria-label={g.label}
                    onClick={() => { setOpen(o => new Set(o).add(g.key)); onUnrail(); }}>
              <Icon size={20} />{sum(g) > 0 && <i className="pb-dot" />}
            </button>
          );
        })}
      </nav>
    );
  }
  return (
    <nav className="mk-nav" aria-label="Main">
      {groups.map(g => {
        const Icon = g.icon;
        const isOpen = open.has(g.key);
        if (g.items.length === 1 && g.items[0].label === g.label) return (
          <div key={g.key} className={`mk-group${current === g.key ? ' is-current' : ''}`}>
            <NavLink to={g.items[0].to} className={({ isActive }) => `mk-head is-link${isActive ? ' is-on' : ''}`}>
              <Icon size={18} /><span>{g.label}</span><Badge n={sum(g)} />
            </NavLink>
          </div>
        );
        return (
          <div key={g.key} className={`mk-group${isOpen ? ' is-open' : ''}${current === g.key ? ' is-current' : ''}`}>
            <button type="button" className="mk-head" aria-expanded={isOpen} onClick={() => toggle(g.key)}>
              <Icon size={18} /><span>{g.label}</span>
              {!isOpen && <Badge n={sum(g)} />}
              <ChevronDown size={16} className="mk-chev" />
            </button>
            {isOpen && (
              <div className="mk-items">
                {g.items.map(i => (
                  <NavLink key={i.to} to={i.to} end={i.to === '/platform'} className={({ isActive }) => `mk-item${lit(i.to, pathname, isActive) ? ' is-on' : ''}`}>
                    <span className="mk-item-text">{i.label}</span>{i.tag}<Badge n={i.badge} />
                  </NavLink>
                ))}
              </div>
            )}
          </div>
        );
      })}
    </nav>
  );
}
