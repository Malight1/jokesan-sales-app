// Sales and payments made with no network. They are kept on this device and
// handed to the server by themselves the moment it answers.
//
// Staff have no say in it. There is no way in the app to drop, hold back or
// edit one: whoever is signed in, or nobody, every item is sent under the
// name of the person who made it. The server records it, or, if the engine
// refuses (too little stock, a discount over the limit), keeps it for the
// owner to settle (migration 0076).
//
// What keeps an item safe until then:
//   * two copies on the device: localStorage (the one the app reads) and
//     IndexedDB (used if the first is missing). See queueBackup.ts.
//   * a pass for the person who made it, so it can be sent for them later.
//   * its own reference, so sending it twice records it once.
//   * a number in this device's sequence, so one that never arrives shows up
//     as missing on the owner's side.
//
// Deliberately NOT queueable: returns, shift open/close, recalls, stock
// receiving. Those need the server's answer before anyone acts on them.
import { NewSale, offline, OfflineReceipt, saleArgs, sales } from './api';
import { looksOffline } from './offlineCache';
import { forgetPass, getPass, nextSeq, savedPass } from './offlinePass';
import { backUp, keepStorage, restoreBackup } from './queueBackup';

const QUEUE_KEY = 'sf_offline_queue';

export type QueuedOp =
  | { type: 'sale'; payload: NewSale }
  | { type: 'sale_payment'; payload: { saleId: string; amount: number; paymentTypeId: string | null; reference?: string } };

export interface QueueOwner { userId: string; tenantId: string | null; name: string }

export type QueuedItem = QueuedOp & {
  id: string;
  createdAt: number;
  label: string;   // what the person sees in the list
  amount?: number; // what the till showed
  // The rest is missing on items queued by older versions of the app.
  ref?: string;
  owner?: QueueOwner;
  pass?: string;
  seq?: number;
};

type QueueListener = (queue: QueuedItem[]) => void;
const listeners = new Set<QueueListener>();
let owner: QueueOwner | null = null;

function read(): QueuedItem[] {
  try {
    const list = JSON.parse(localStorage.getItem(QUEUE_KEY) ?? '[]');
    return Array.isArray(list) ? list : [];
  } catch { return []; }
}

const isMine = (q: QueuedItem) => !!owner && (!q.owner || q.owner.userId === owner.userId);
// Colleagues' items on a shared till are shown, never another business's.
// All of them are sent.
const visible = (q: QueuedItem) => isMine(q) || (!!owner?.tenantId && q.owner?.tenantId === owner.tenantId);

const tell = () => { const list = getQueue(); listeners.forEach(l => l(list)); };

function write(queue: QueuedItem[]) {
  const text = JSON.stringify(queue);
  try {
    localStorage.setItem(QUEUE_KEY, text);
  } catch {
    // Full, usually of saved product lists. Those can be downloaded again; a
    // sale can't.
    Object.keys(localStorage).filter(k => k.startsWith('sf_cache_')).forEach(k => localStorage.removeItem(k));
    localStorage.setItem(QUEUE_KEY, text); // still refused: the caller must know it was not saved
  }
  backUp(queue);
  tell();
}

export function newRef(): string {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
  const b = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) crypto.getRandomValues(b);
  else for (let i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256);
  b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** Who is signed in: the name that goes on what they sell. */
export function setQueueOwner(next: QueueOwner | null) {
  owner = next;
  if (next) {
    // Items from before owners were kept: signing out used to clear the list,
    // so whatever is left belongs to whoever is signed in now.
    void getPass(next.userId).catch(() => undefined);
    const list = read();
    if (list.some(q => !q.owner)) { try { write(list.map(q => q.owner ? q : { ...q, owner: next })); } catch { /* storage full, try next time */ } }
  }
  tell();
}

// If the browser lost the main copy, bring the waiting items back from the
// second one.
export const queueReady: Promise<void> = restoreBackup(localStorage.getItem(QUEUE_KEY) === null).then(saved => {
  const list = read();
  const missing = (saved as QueuedItem[]).filter(s => !list.some(q => q.id === s.id));
  if (missing.length) write([...missing, ...list]);
}).catch(() => undefined);

// Another tab changed the list.
window.addEventListener('storage', e => { if (e.key === QUEUE_KEY) tell(); });

export function subscribeQueue(listener: QueueListener): () => void {
  listeners.add(listener);
  listener(getQueue());
  return () => { listeners.delete(listener); };
}

export function getQueue(): QueuedItem[] {
  return read().filter(visible);
}

/** Everything on this device, whoever made it and whoever is signed in. */
export const waitingOnDevice = () => read().length;

export function isMyItem(q: QueuedItem): boolean {
  return isMine(q);
}

/** Throws when the device refused to keep it, so never say "saved" before this returns. */
export function enqueue(op: QueuedOp, label: string, amount?: number, ref?: string): QueuedItem {
  const pass = owner ? savedPass(owner.userId) : null;
  const seq = owner && pass ? nextSeq(owner.tenantId) : null;
  const item = {
    ...op,
    id: `q_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    createdAt: Date.now(), label, amount, ref: ref ?? newRef(),
    ...(owner ? { owner } : {}), ...(pass ? { pass } : {}), ...(seq ? { seq: seq.value } : {}),
  } as QueuedItem;
  write([...read(), item]);
  seq?.keep();
  keepStorage();
  return item;
}

export function enqueueSale(payload: NewSale, label: string, amount?: number): QueuedItem {
  return enqueue({ type: 'sale', payload }, label, amount, payload.ref);
}

export function enqueuePayment(payload: { saleId: string; amount: number; paymentTypeId: string | null; reference?: string }, label: string, ref?: string): QueuedItem {
  return enqueue({ type: 'sale_payment', payload }, label, payload.amount, ref);
}

const remove = (id: string) => write(read().filter(q => q.id !== id));
const patch = (id: string, change: Partial<QueuedItem>) =>
  write(read().map(q => q.id === id ? { ...q, ...change } as QueuedItem : q));

/** The total, worked out from the lines for an item saved before it was kept. */
export const amountOf = (q: QueuedItem): number => q.amount ?? (q.type === 'sale'
  ? q.payload.items.reduce((n, l) => n + l.quantity * l.unit_price, 0) - (q.payload.orderDiscount ?? 0)
  : q.type === 'sale_payment' ? q.payload.amount : 0);

// Before migration 0076 there is nowhere to hand items in, so the signed-in
// person's own go straight to the engine, as they used to.
async function sendDirectly(q: QueuedItem): Promise<void> {
  if (q.type === 'sale') await sales.create({ ...q.payload, ref: q.ref });
  else await sales.addPayment(q.payload.saleId, q.payload.amount, q.payload.paymentTypeId, q.payload.reference, undefined, q.ref);
}

async function handIn(q: QueuedItem): Promise<OfflineReceipt | 'later'> {
  let pass = q.pass;
  if (!pass && isMine(q)) {
    pass = await getPass(owner!.userId) ?? undefined;
    if (pass) patch(q.id, { pass });
  }
  if (pass) {
    const args = q.type === 'sale'
      ? { ...saleArgs(q.payload).args, ...(q.payload.transferAccountId ? { transfer_account: q.payload.transferAccountId } : {}) }
      : { p_sale: q.payload.saleId, p_amount: q.payload.amount, p_payment_type: q.payload.paymentTypeId, p_reference: q.payload.reference ?? null };
    const receipt = await offline.receive(pass, {
      ref: q.ref, kind: q.type === 'sale' ? 'sale' : 'payment', seq: q.seq ?? null,
      made_at: new Date(q.createdAt).toISOString(), amount: amountOf(q), label: q.label, args,
    });
    if (receipt) return receipt;
  }
  if (!isMine(q)) return 'later';
  await sendDirectly(q);
  return { status: 'posted', seller: q.owner?.name ?? null, amount: amountOf(q), made_at: new Date(q.createdAt).toISOString(), doc_no: null, kind: q.type === 'sale' ? 'sale' : 'payment' };
}

// No answer, or a lapsed sign-in: nothing is wrong with the item or with the
// ones behind it, so stop and try them all again shortly.
const noAnswer = (e: any) => looksOffline(e)
  || /time(d)? ?out|bad gateway|service unavailable|gateway|upstream|too many requests|jwt|no tenant context/i.test(String(e?.message ?? ''));

// One tab at a time, where the browser can tell.
async function oneAtATime<T>(work: () => Promise<T>, busy: T): Promise<T> {
  const locks = (navigator as any).locks;
  if (!locks?.request) return work();
  return locks.request('pfb-offline-queue', { ifAvailable: true }, (lock: unknown) => lock ? work() : busy);
}

/** One that arrived, with the business it belongs to. */
export type Sent = OfflineReceipt & { tenantId: string | null };
let flushing = false;

/** Sends everything on this device, oldest first, and returns what arrived. */
export async function flushQueue(): Promise<Sent[]> {
  if (flushing) return [];
  flushing = true;
  try {
    await queueReady;
    return await oneAtATime(async () => {
      const sent: Sent[] = [];
      for (const q of read()) {
        if (!q.ref) { q.ref = newRef(); patch(q.id, { ref: q.ref }); }
        try {
          const receipt = await handIn(q);
          if (receipt === 'later') continue;
          remove(q.id);
          sent.push({ ...receipt, tenantId: q.owner?.tenantId ?? null });
        } catch (e: any) {
          if (noAnswer(e)) break;
          // An ended pass: ask for a new one next time they are signed in.
          if (/pass has ended/i.test(e?.message ?? '')) {
            patch(q.id, { pass: undefined });
            if (q.owner) forgetPass(q.owner.userId);
          }
          // Anything else stays too. It is never dropped from here.
        }
      }
      return sent;
    }, []);
  } finally {
    flushing = false;
  }
}
