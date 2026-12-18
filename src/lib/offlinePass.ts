// What lets this device hand in someone's offline sales after they have signed
// out (offline_pass, migration 0076). It can do nothing else: no reading, no
// signing in. Asked for while they are signed in, renewed weekly, and removed
// at sign-out; what they already sold keeps its own copy until it is sent.
import { offline } from './api';

const PASS = 'pfb-pass:';
const DEVICE = 'pfb-device';
const SEQ = 'pfb-seq:';
const WEEK = 7 * 86_400_000;

function uuid(): string {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replace(/x/g, () => Math.floor(Math.random() * 16).toString(16));
}
function device(): string {
  let d = localStorage.getItem(DEVICE);
  if (!d) { d = uuid(); localStorage.setItem(DEVICE, d); }
  return d;
}

export function savedPass(userId: string): string | null {
  try { return JSON.parse(localStorage.getItem(PASS + userId) ?? 'null')?.pass ?? null; } catch { return null; }
}

export async function getPass(userId: string): Promise<string | null> {
  try {
    const kept = JSON.parse(localStorage.getItem(PASS + userId) ?? 'null');
    if (kept?.pass && Date.now() - kept.at < WEEK) return kept.pass;
  } catch { /* ask for a new one */ }
  if (!navigator.onLine) return savedPass(userId);
  const pass = await offline.pass(device()).catch(e => {
    if (/could not find the function/i.test(e?.message ?? '')) return null;
    throw e;
  });
  if (pass) localStorage.setItem(PASS + userId, JSON.stringify({ pass, at: Date.now() }));
  return pass;
}

export function forgetPass(userId: string): void {
  try { localStorage.removeItem(PASS + userId); } catch { /* nothing to remove */ }
}

/** This device's next number for the business; keep() once the item is saved. */
export function nextSeq(tenantId: string | null): { value: number; keep: () => void } | null {
  if (!tenantId) return null;
  const value = (Number(localStorage.getItem(SEQ + tenantId)) || 0) + 1;
  return { value, keep: () => { try { localStorage.setItem(SEQ + tenantId, String(value)); } catch { /* storage full */ } } };
}
