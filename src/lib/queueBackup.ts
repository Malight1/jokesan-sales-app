// The second copy of the offline queue, in IndexedDB. localStorage is small
// and shared with everything else the app remembers; this has room, and the
// browser keeps it even if the first one is lost. Best effort throughout: a
// browser without it still has the first copy.
const DB = 'profixbook-offline';
const STORE = 'queue';

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') { reject(new Error('no IndexedDB')); return; }
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => { req.result.createObjectStore(STORE); };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('blocked'));
  });
}

async function withStore<T>(mode: IDBTransactionMode, use: (s: IDBObjectStore) => IDBRequest): Promise<T> {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const req = use(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(req.result as T);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally { db.close(); }
}

let last: Promise<unknown> = Promise.resolve();

/** What was saved, when the main copy is missing. Writes wait for this. */
export function restoreBackup(needed: boolean): Promise<unknown[]> {
  if (!needed) return Promise.resolve([]);
  const job = withStore<unknown[] | undefined>('readonly', s => s.get('items')).then(v => Array.isArray(v) ? v : []);
  last = job.catch(() => undefined);
  return job;
}

export function backUp(items: unknown[]): void {
  last = last.then(() => withStore('readwrite', s => s.put(items, 'items'))).catch(() => undefined);
}

let asked = false;
/** Ask the browser not to clear this app's data when the device runs low on space. */
export function keepStorage(): void {
  if (asked) return;
  asked = true;
  navigator.storage?.persist?.().catch(() => undefined);
}
