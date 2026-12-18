import {
  Home, LayoutDashboard, ShoppingBag, Package, Truck, Users, Wallet, BarChart2, Settings as SettingsIcon, Factory, Layers, Receipt,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

// The same pages, arranged two ways. A shop thinks in terms of its counter:
// sell, stock, buy, customers, money. A producer thinks in the order goods
// move: materials in, production, finished stock, sales, money.
export interface NavGroup { key: string; label: string; icon: LucideIcon; paths: string[] }

export const RETAIL_GROUPS: NavGroup[] = [
  { key: 'home', label: 'Home', icon: Home, paths: ['/dashboard', '/assistant'] },
  { key: 'sales', label: 'Sales', icon: ShoppingBag, paths: ['/sales', '/deposits', '/quotes', '/deliveries', '/offline-sales', '/money-received', '/match-payment'] },
  { key: 'inventory', label: 'Inventory', icon: Package, paths: ['/finished-goods', '/stock-count', '/stock-alerts', '/batches', '/transfers', '/stock-movement'] },
  { key: 'buying', label: 'Buying', icon: Truck, paths: ['/purchases', '/suppliers'] },
  { key: 'customers', label: 'Customers', icon: Users, paths: ['/customers'] },
  { key: 'money', label: 'Money', icon: Wallet, paths: ['/money', '/expenses'] },
  { key: 'reports', label: 'Reports', icon: BarChart2, paths: ['/reports/daily', '/reports', '/insights', '/passport'] },
  { key: 'manage', label: 'Manage', icon: SettingsIcon, paths: ['/staff', '/settings', '/import', '/audit', '/support'] },
];

export const MAKER_GROUPS: NavGroup[] = [
  { key: 'overview', label: 'Overview', icon: LayoutDashboard, paths: ['/dashboard', '/assistant'] },
  { key: 'materials', label: 'Materials', icon: Layers, paths: ['/inventory', '/purchases', '/suppliers'] },
  { key: 'production', label: 'Production', icon: Factory, paths: ['/production', '/batches'] },
  { key: 'stock', label: 'Finished stock', icon: Package, paths: ['/finished-goods', '/stock-count', '/stock-alerts', '/transfers', '/stock-movement'] },
  { key: 'sales', label: 'Sales', icon: Receipt, paths: ['/pos', '/sales', '/deposits', '/quotes', '/deliveries', '/offline-sales', '/customers'] },
  { key: 'money', label: 'Money', icon: Wallet, paths: ['/money', '/money-received', '/match-payment', '/expenses'] },
  { key: 'reports', label: 'Reports', icon: BarChart2, paths: ['/reports/daily', '/reports', '/insights', '/passport'] },
  { key: 'manage', label: 'Manage', icon: SettingsIcon, paths: ['/staff', '/import', '/audit', '/settings', '/support'] },
];

/** The group a page belongs to, counting detail pages (/reports/sales). */
export function groupFor(groups: NavGroup[], pathname: string): NavGroup | undefined {
  return groups.find(g => g.paths.some(p => pathname === p || pathname.startsWith(p + '/')));
}
