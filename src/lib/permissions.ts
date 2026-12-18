import { Role } from './AuthContext';

// Which routes each role may access. 'admin' implicitly gets everything.
export const ROLE_ROUTES: Record<Role, string[]> = {
  admin: ['*'],
  sales: ['/dashboard', '/profile', '/pos', '/sales', '/quotes', '/deliveries', '/customers', '/deposits', '/stock-count', '/finished-goods', '/stock-alerts', '/match-payment', '/money-received', '/assistant', '/support'],
  inventory: ['/dashboard', '/profile', '/stock-count', '/inventory', '/finished-goods', '/production', '/batches', '/purchases', '/suppliers', '/stock-movement', '/stock-alerts', '/transfers', '/import', '/insights', '/assistant', '/support'],
  // Till only. The database enforces the rest (migration 0054).
  cashier: ['/pos', '/profile', '/deposits'],
  accounts: ['/dashboard', '/profile', '/stock-count', '/deposits', '/money', '/offline-sales', '/expenses', '/reports', '/sales', '/quotes', '/deliveries', '/purchases', '/batches', '/stock-alerts', '/insights', '/match-payment', '/money-received', '/assistant', '/support'],
};

export function canAccess(role: Role | undefined, path: string): boolean {
  if (!role) return false;
  const allowed = ROLE_ROUTES[role];
  if (allowed.includes('*')) return true;
  // A listed route also covers its own sub-routes (e.g. '/support' covers
  // '/support/:id'), so a ticket detail page doesn't need its own entry.
  return allowed.some(a => path === a || path.startsWith(a + '/'));
}

// Where someone lands after signing in, or when they open a page they
// can't use. A cashier's whole app is the till.
export function homeFor(role: Role | undefined): string {
  return role === 'cashier' ? '/pos' : '/dashboard';
}
