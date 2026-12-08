// One-file copy of supabase/functions/passport-issue/index.ts for the dashboard editor.
// Do not edit here: change the source and run node scripts/edge-single-file.mjs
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
// ---- inlined from ../_shared/passport.ts ----
// Signing for the Financial Passport (migration 0072). Plain WebCrypto,
// so it runs in Supabase Edge Functions (Deno) and in Node for the tests.
//
// PASSPORT_SIGNING_KEY is an Ed25519 private key, PKCS#8, base64. Make one:
//   node -e "const c=require('crypto');const {privateKey}=c.generateKeyPairSync('ed25519');console.log(privateKey.export({type:'pkcs8',format:'der'}).toString('base64'))"

// Same JSON every time for the same data: keys sorted, no spaces.
function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  const obj = value as Record<string, unknown>;
  return '{' + Object.keys(obj).sort().filter(k => obj[k] !== undefined)
    .map(k => JSON.stringify(k) + ':' + canonical(obj[k])).join(',') + '}';
}

const enc = new TextEncoder();
const toB64 = (buf: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const fromB64 = (s: string) => Uint8Array.from(atob(s), c => c.charCodeAt(0));

async function sha256Hex(text: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', enc.encode(text));
  return Array.from(new Uint8Array(d)).map(b => b.toString(16).padStart(2, '0')).join('');
}

async function keys(pkcs8B64: string) {
  const priv = await crypto.subtle.importKey('pkcs8', fromB64(pkcs8B64.trim()), { name: 'Ed25519' }, true, ['sign']);
  const jwk = await crypto.subtle.exportKey('jwk', priv) as JsonWebKey;
  const pub = await crypto.subtle.importKey('jwk', { kty: 'OKP', crv: 'Ed25519', x: jwk.x }, { name: 'Ed25519' }, true, ['verify']);
  return { priv, pub, publicX: jwk.x as string };
}

// The hash is signed (not the whole text), so the page can show a short
// fingerprint a lender can read out over the phone.
async function signText(text: string, pkcs8B64: string): Promise<{ hash: string; signature: string; publicKey: string }> {
  const { priv, publicX } = await keys(pkcs8B64);
  const hash = await sha256Hex(text);
  const sig = await crypto.subtle.sign({ name: 'Ed25519' }, priv, enc.encode(hash));
  return { hash, signature: toB64(sig), publicKey: publicX };
}

type VerifyResult = 'valid' | 'changed';

async function verifyText(text: string, hash: string, signature: string, pkcs8B64: string): Promise<VerifyResult> {
  const { pub } = await keys(pkcs8B64);
  const actual = await sha256Hex(text);
  if (actual !== hash) return 'changed';
  let ok = false;
  try { ok = await crypto.subtle.verify({ name: 'Ed25519' }, pub, fromB64(signature), enc.encode(hash)); } catch { ok = false; }
  return ok ? 'valid' : 'changed';
}
// ---- end of ../_shared/passport.ts ----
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
