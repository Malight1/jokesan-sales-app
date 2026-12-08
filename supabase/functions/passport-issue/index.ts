// ============================================================
// ProfixBook: passport-issue
//
// Makes a Financial Passport link (migration 0072). Works the snapshot out
// itself through passport_snapshot() with the owner's own JWT (so only the
// owner, on the Business plan, can do it), signs the exact text with
// PASSPORT_SIGNING_KEY, and stores it through passport_store().
//
// Secret (Project Settings → Edge Functions → Secrets):
//   PASSPORT_SIGNING_KEY = base64 PKCS#8 Ed25519 key (see _shared/passport.ts)
// Deploy: supabase functions deploy passport-issue
// ============================================================
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { canonical, signText } from '../_shared/passport.ts';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { ...cors, 'content-type': 'application/json' } });

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  try {
    const { lender_name, days, consent } = await req.json().catch(() => ({}));
    if (consent !== true) return json({ error: 'Please confirm you agree to share these figures with the lender.' });
    const client = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_ANON_KEY')!,
      { global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } } },
    );
    const { data: userData, error: userErr } = await client.auth.getUser();
    if (userErr || !userData.user) return json({ error: 'Not signed in.' });

    const key = Deno.env.get('PASSPORT_SIGNING_KEY');
    if (!key) return json({ error: 'Financial Passports aren\'t switched on yet. Please contact ProfixBook support.' });

    const { data: snap, error } = await client.rpc('passport_snapshot');
    if (error) return json({ error: error.message });

    const text = canonical(snap);
    const { hash, signature } = await signText(text, key);
    const { data: stored, error: storeErr } = await client.rpc('passport_store', {
      p_text: text, p_hash: hash, p_signature: signature,
      p_lender: typeof lender_name === 'string' ? lender_name : null,
      p_days: Number.isFinite(days) ? days : 30,
      p_consent: true,
    });
    if (storeErr) return json({ error: storeErr.message });
    return json({ id: stored.id, token: stored.token, expires_at: stored.expires_at, hash });
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : 'Something went wrong.' });
  }
});
