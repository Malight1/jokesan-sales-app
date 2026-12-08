// Signing for the Financial Passport (migration 0072). Plain WebCrypto,
// so it runs in Supabase Edge Functions (Deno) and in Node for the tests.
//
// PASSPORT_SIGNING_KEY is an Ed25519 private key, PKCS#8, base64. Make one:
//   node -e "const c=require('crypto');const {privateKey}=c.generateKeyPairSync('ed25519');console.log(privateKey.export({type:'pkcs8',format:'der'}).toString('base64'))"

// Same JSON every time for the same data: keys sorted, no spaces.
export function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  const obj = value as Record<string, unknown>;
  return '{' + Object.keys(obj).sort().filter(k => obj[k] !== undefined)
    .map(k => JSON.stringify(k) + ':' + canonical(obj[k])).join(',') + '}';
}

const enc = new TextEncoder();
const toB64 = (buf: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const fromB64 = (s: string) => Uint8Array.from(atob(s), c => c.charCodeAt(0));

export async function sha256Hex(text: string): Promise<string> {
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
export async function signText(text: string, pkcs8B64: string): Promise<{ hash: string; signature: string; publicKey: string }> {
  const { priv, publicX } = await keys(pkcs8B64);
  const hash = await sha256Hex(text);
  const sig = await crypto.subtle.sign({ name: 'Ed25519' }, priv, enc.encode(hash));
  return { hash, signature: toB64(sig), publicKey: publicX };
}

export type VerifyResult = 'valid' | 'changed';

export async function verifyText(text: string, hash: string, signature: string, pkcs8B64: string): Promise<VerifyResult> {
  const { pub } = await keys(pkcs8B64);
  const actual = await sha256Hex(text);
  if (actual !== hash) return 'changed';
  let ok = false;
  try { ok = await crypto.subtle.verify({ name: 'Ed25519' }, pub, fromB64(signature), enc.encode(hash)); } catch { ok = false; }
  return ok ? 'valid' : 'changed';
}
