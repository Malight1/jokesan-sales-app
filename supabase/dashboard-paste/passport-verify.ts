// One-file copy of supabase/functions/passport-verify/index.ts for the dashboard editor.
// Do not edit here: change the source and run node scripts/edge-single-file.mjs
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
