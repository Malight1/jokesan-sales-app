import React, { createContext, useContext, useEffect, useState, useCallback } from 'react';
import { Session } from '@supabase/supabase-js';
import { supabase } from './supabase';
import { platform } from './api';
import { clearAllCache, looksOffline } from './offlineCache';
import { setQueueOwner } from './offlineQueue';
import { forgetPass } from './offlinePass';
import { forgetWho, recallWho, rememberWho, storedSession, clearStoredSession } from './offlineSignIn';

// 'cashier' is till only (migration 0054): POS and their own profile, nothing else.
export type Role = 'admin' | 'sales' | 'inventory' | 'accounts' | 'cashier';

export interface Profile {
  id: string;
  tenant_id: string | null;
  branch_id: string | null;
  role: Role;
  full_name: string | null;
  email: string | null;
  is_active: boolean;
}

export interface Tenant {
  id: string;
  name: string;
  type: 'single' | 'multi_branch';
  // Set at signup, changeable only by the platform admin afterwards
  // (migration 0045). Defaults to 'manufacturing' for every tenant that
  // existed before this flag did. Drives src/retail's isRetail() check.
  business_type: 'retail' | 'manufacturing';
  plan: string;
  currency: string;
  logo_url: string | null;
  vat_enabled: boolean;
  vat_rate: number;
  tin: string | null;
  trial_ends_at: string | null;
  plan_expires_at: string | null;
  // Cashiers must use confirmed transfers at the till (migration 0058).
  require_confirmed_transfer?: boolean;
  // Nothing dated on or before this can be added, changed or voided (0060).
  books_closed_until?: string | null;
  // Default days customers have to pay (migration 0062).
  payment_terms_days?: number | null;
  // Set false by the platform owner's suspend button. Was never selected,
  // so the app could not tell a suspended tenant from a live one.
  is_active: boolean;
  // Batch/expiry settings (migration 0022). Optional until it has run.
  expiry_warning_days?: number;
  allow_expired_sale?: boolean;
  // How far a cashier may go with a return (migration 0024).
  cashier_returns?: 'none' | 'same_day_own' | 'any';
  // Shifts and cash-up (migration 0026). Optional until it has run.
  shift_rules?: {
    required_for: string[];   // e.g. ["sales"] once an admin turns it on
    blind_count: boolean;
    variance_alert: number;
    pay_out_limit: number;
  };
  // Printed on a proforma invoice (migration 0028), and on a real invoice
  // or POS receipt too whenever it's left with a balance still owed.
  bank_details?: { bank_name?: string; account_name?: string; account_number?: string };
  // Smart reorder suggestions (migration 0034, Phase 7a). Optional until it has run.
  reorder_z?: number;
  reorder_cover_days?: number;
  reorder_default_lead_days?: number;
  // E-invoicing (NRS) readiness (migration 0035, Phase 7c). Optional until it has run.
  rc_number?: string | null;
  address?: string | null;
}

interface AuthState {
  session: Session | null;
  profile: Profile | null;
  tenant: Tenant | null;
  // True for an account created purely to administer the platform (no
  // tenant of its own — see handle_new_user(), migration 0043). Loaded
  // once alongside the profile so ProtectedRoute/Layout can read it
  // synchronously instead of each firing their own RPC call.
  isPlatformAdmin: boolean;
  loading: boolean;
  /** Signed in, but who they are and which business is still on its way. */
  opening?: boolean;
  signIn: (email: string, password: string) => Promise<{ error: string | null }>;
  signUp: (params: SignUpParams) => Promise<{ error: string | null }>;
  signOut: () => Promise<void>;
  refresh: () => Promise<void>;
}

interface SignUpParams {
  email: string;
  password: string;
  fullName: string;
  companyName: string;
  tenantType: 'single' | 'multi_branch';
  businessType: 'retail' | 'manufacturing';
}

const AuthContext = createContext<AuthState | undefined>(undefined);

// Development only: lets src/dev/ShellPreview render the signed-in frame
// with a sample user, without a real login.
export const AuthContextForPreview = AuthContext;
export type { AuthState };

// Keeps the object already in use when nothing in it changed, so screens
// don't load everything again each time the sign-in is renewed.
const same = <T,>(next: T) => (now: T): T => JSON.stringify(now) === JSON.stringify(next) ? now : next;

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [tenant, setTenant] = useState<Tenant | null>(null);
  const [isPlatformAdmin, setIsPlatformAdmin] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadedFor, setLoadedFor] = useState<string | null>(null);

  const fetchProfile = useCallback(async (userId: string) => {
    const { data: prof, error: profError } = await supabase
      .from('profiles')
      .select('id, tenant_id, branch_id, role, full_name, email, is_active')
      .eq('id', userId)
      .single();

    // No network: carry on as the person last loaded on this device, so a
    // refresh doesn't take the till away. The server still checks everything
    // when the sales are sent.
    if (profError && looksOffline(profError)) {
      const who = recallWho(userId);
      if (who) { setProfile(same<Profile | null>(who.profile)); setTenant(same<Tenant | null>(who.tenant)); }
      return;
    }
    setProfile(same(prof as Profile | null));

    if (prof?.tenant_id) {
      const { data: ten, error: tenError } = await supabase
        .from('tenants')
        // '*' rather than a column list: a listed column that a not-yet-run
        // migration adds would fail the whole query and sign everyone out.
        .select('*')
        .eq('id', prof.tenant_id)
        .single();
      if (tenError && looksOffline(tenError)) {
        const who = recallWho(userId);
        if (who && who.tenant.id === prof.tenant_id) { setTenant(who.tenant); return; }
      }
      setTenant(same(ten as Tenant | null));
      if (ten) rememberWho(prof as Profile, ten as Tenant);
    } else {
      setTenant(null);
    }

    try { setIsPlatformAdmin(await platform.isAdmin()); }
    catch { setIsPlatformAdmin(false); }
  }, []);

  const loadProfile = useCallback(async (userId: string) => {
    try { await fetchProfile(userId); } finally { setLoadedFor(userId); }
  }, [fetchProfile]);

  const refresh = useCallback(async () => {
    if (session?.user) await loadProfile(session.user.id);
  }, [session, loadProfile]);

  // Offline sales carry the name of whoever rang them up (see offlineQueue).
  const userId = session?.user?.id ?? null;
  useEffect(() => {
    setQueueOwner(userId && profile?.id === userId
      ? { userId, tenantId: profile.tenant_id, name: profile.full_name || profile.email || 'A colleague' } : null);
  }, [userId, profile]);

  useEffect(() => {
    // Open straight away as the person last signed in on this device; what
    // the server says replaces it a moment later. On a weak network, or none,
    // the till is usable instead of showing a spinner.
    const saved = storedSession();
    const known = saved ? recallWho(saved.user.id) : null;
    if (saved && known) { setSession(saved); setProfile(known.profile); setTenant(known.tenant); setLoading(false); }
    supabase.auth.getSession()
      .then(async ({ data }) => {
        const found = data.session ?? (navigator.onLine ? null : storedSession());
        setSession(found);
        if (found?.user) await loadProfile(found.user.id);
      })
      .catch((err) => {
        console.error('Failed to load session', err);
        setSession(null);
      })
      .finally(() => setLoading(false));

    const { data: sub } = supabase.auth.onAuthStateChange(async (event, sess) => {
      if (!sess && event !== 'SIGNED_OUT' && !navigator.onLine && storedSession()) return;
      setSession(sess);
      if (sess?.user) {
        await loadProfile(sess.user.id);
      } else {
        setProfile(null);
        setTenant(null);
        setIsPlatformAdmin(false);
        setLoadedFor(null);
      }
    });

    return () => sub.subscription.unsubscribe();
  }, [loadProfile]);

  const signIn: AuthState['signIn'] = async (email, password) => {
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    return { error: error?.message ?? null };
  };

  const signUp: AuthState['signUp'] = async ({ email, password, fullName, companyName, tenantType, businessType }) => {
    const { error } = await supabase.auth.signUp({
      email,
      password,
      options: {
        data: { full_name: fullName, company_name: companyName, tenant_type: tenantType, business_type: businessType },
      },
    });
    return { error: error?.message ?? null };
  };

  const signOut = async () => {
    const { error } = await supabase.auth.signOut();
    // With no network the library gives up and leaves the person signed in.
    // On a shared till they must still be signed out of this device.
    if (error) { clearStoredSession(); setSession(null); }
    setProfile(null);
    setTenant(null);
    setIsPlatformAdmin(false);
    clearAllCache();
    if (userId) { forgetWho(userId); forgetPass(userId); }
    // Waiting offline sales stay on the device and still send by themselves,
    // under the name of whoever made them.
  };

  return (
    <AuthContext.Provider value={{ session, profile, tenant, isPlatformAdmin, loading, opening: !!session && loadedFor !== session.user.id, signIn, signUp, signOut, refresh }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
