// ============================================================
// ProfixBook: passport-verify (public)
//
// What a lender's link opens. Reads the Passport by its token, recomputes
// the fingerprint of the exact text that was signed and checks the
// signature. Any change to the figures after issue shows as "changed".
//
// Deploy WITHOUT JWT checking, because lenders aren't signed in:
//   supabase functions deploy passport-verify --no-verify-jwt
// (Dashboard: turn off "Enforce JWT verification" for this function.)
// Uses the same PASSPORT_SIGNING_KEY secret as passport-issue. Reads the
// row with the service key (passport_lookup is closed to browsers) and
// never returns the business's internal id.
// ============================================================
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { verifyText } from '../_shared/passport.ts';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
// Lender pages are private: never cached by a shared proxy, never indexed.
const json = (body: unknown) => new Response(JSON.stringify(body), {
  headers: { ...cors, 'content-type': 'application/json', 'cache-control': 'no-store', 'x-robots-tag': 'noindex' },
});

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  try {
    const { token } = await req.json().catch(() => ({}));
    if (typeof token !== 'string' || !/^[0-9a-f]{64}$/.test(token)) return json({ status: 'not_found' });

    const client = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
      { auth: { persistSession: false } });
    const { data: row, error } = await client.rpc('passport_lookup', { p_token: token });
    if (error) return json({ status: 'error' });
    if (!row) return json({ status: 'not_found' });

    const key = Deno.env.get('PASSPORT_SIGNING_KEY');
    if (!key) return json({ status: 'error' });

    const check = await verifyText(row.snapshot_text, row.hash, row.signature, key);
    let snapshot: Record<string, unknown> | null = null;
    try { snapshot = JSON.parse(row.snapshot_text); } catch { snapshot = null; }
    if (snapshot) delete snapshot.tenant_id;

    const status = check === 'changed' ? 'changed'
      : row.revoked_at ? 'revoked'
      : new Date(row.expires_at).getTime() < Date.now() ? 'expired'
      : 'valid';
    return json({
      status, snapshot,
      fingerprint: String(row.hash).slice(0, 16).replace(/(.{4})/g, '$1 ').trim(),
      hash: row.hash,
      issued_at: row.issued_at, expires_at: row.expires_at, revoked_at: row.revoked_at, lender_name: row.lender_name,
    });
  } catch {
    return json({ status: 'error' });
  }
});
