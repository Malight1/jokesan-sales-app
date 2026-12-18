import { useCallback, useEffect, useRef, useState } from 'react';
import { cacheGet, cacheSet, looksOffline } from './offlineCache';

interface QueryOptions {
  // When set, successful results are cached (localStorage) and reused if
  // a later fetch fails while offline — the page stays usable instead of
  // showing a hard error. Omit for queries where stale data isn't useful.
  cacheKey?: string;
}

// Minimal query hook: runs an async fetcher, exposes data/loading/error,
// and a refetch(). Re-runs when any dep changes.
export function useQuery<T>(fetcher: () => Promise<T>, deps: any[] = [], options: QueryOptions = {}) {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [isOffline, setIsOffline] = useState(false);
  const { cacheKey } = options;

  const settle = useCallback((d: T) => {
    setData(d);
    setIsOffline(false);
    if (cacheKey) cacheSet(cacheKey, d);
  }, [cacheKey]);

  const fail = useCallback((e: any) => {
    if (cacheKey && looksOffline(e)) {
      const cached = cacheGet<T>(cacheKey);
      if (cached) { setData(cached.data); setIsOffline(true); return; }
    }
    setError(e.message ?? String(e));
  }, [cacheKey]);

  const run = useCallback(() => {
    let alive = true;
    let shownSaved = false;
    setLoading(true);
    setError(null);
    // With no network, or one too weak to answer soon, show the saved copy
    // now instead of a spinner. The fresh one replaces it when it arrives.
    const showSaved = () => {
      const saved = alive && cacheKey ? cacheGet<T>(cacheKey) : null;
      if (!saved) return;
      shownSaved = true;
      setData(saved.data); setIsOffline(true); setLoading(false);
    };
    const timer = cacheKey ? window.setTimeout(showSaved, navigator.onLine ? 2500 : 0) : undefined;
    fetcher()
      .then(d => { if (alive) settle(d); })
      .catch(e => { if (alive && !(shownSaved && looksOffline(e))) fail(e); })
      .finally(() => { window.clearTimeout(timer); if (alive) setLoading(false); });
    return () => { alive = false; window.clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  useEffect(() => run(), [run]);

  const refetch = useCallback(async () => {
    setLoading(true);
    setError(null);
    try { settle(await fetcher()); }
    catch (e: any) { fail(e); }
    finally { setLoading(false); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  return { data, loading, error, refetch, setData, isOffline };
}

// Minimal mutation hook: tracks pending/error around a write.
export function useMutation<TArgs extends any[], TResult>(
  fn: (...args: TArgs) => Promise<TResult>
) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // `mutate` never changes, but it always runs the newest `fn`, so what the
  // screen shows now is what gets saved.
  const latest = useRef(fn);
  latest.current = fn;

  const mutate = useCallback(async (...args: TArgs): Promise<TResult | null> => {
    setPending(true);
    setError(null);
    try {
      return await latest.current(...args);
    } catch (e: any) {
      setError(e.message ?? String(e));
      return null;
    } finally {
      setPending(false);
    }
  }, []);

  return { mutate, pending, error };
}
