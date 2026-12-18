// Who was signed in here last, so the till still opens after a refresh with no
// network. Only for showing the app: it gives no access to the server, which
// checks the real sign-in on every request. Removed on sign-out.
import type { Session } from '@supabase/supabase-js';
import type { Profile, Tenant } from './AuthContext';
import { supabase } from './supabase';

const KEY = 'pfb-who:';

export function rememberWho(profile: Profile, tenant: Tenant): void {
  try { localStorage.setItem(KEY + profile.id, JSON.stringify({ profile, tenant })); } catch { /* storage full */ }
}
export function recallWho(userId: string): { profile: Profile; tenant: Tenant } | null {
  try { return JSON.parse(localStorage.getItem(KEY + userId) ?? 'null'); } catch { return null; }
}
export function forgetWho(userId: string): void {
  try { localStorage.removeItem(KEY + userId); } catch { /* nothing to remove */ }
}

// The saved sign-in, even when it is past its hour and can't be renewed yet.
export function storedSession(): Session | null {
  try {
    const key = (supabase.auth as unknown as { storageKey?: string }).storageKey;
    const s = key ? JSON.parse(localStorage.getItem(key) ?? 'null') : null;
    return s?.user?.id && s.refresh_token ? s as Session : null;
  } catch { return null; }
}
export function clearStoredSession(): void {
  const key = (supabase.auth as unknown as { storageKey?: string }).storageKey;
  try { if (key) localStorage.removeItem(key); } catch { /* nothing to remove */ }
}
