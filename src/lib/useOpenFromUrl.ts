import { useEffect, useRef } from 'react';

// The Ctrl K search opens things on other pages by adding ?open=<key> or
// ?find=<text> to the link. A page calls this to react to it, whether the
// page is opening fresh or is already on screen (the search fires a
// 'profixbook:nav' event after it navigates). The parameter is removed
// once used, so a refresh doesn't open it again.
export const NAV_EVENT = 'profixbook:nav';

function takeParam(name: string): string | null {
  const url = new URL(window.location.href);
  const v = url.searchParams.get(name);
  if (v === null) return null;
  url.searchParams.delete(name);
  window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
  return v;
}

function useUrlParam(name: string, onValue: (v: string) => boolean | void, enabled = true) {
  const cb = useRef(onValue);
  cb.current = onValue;
  useEffect(() => {
    if (!enabled) return;
    const check = () => {
      const url = new URL(window.location.href);
      const v = url.searchParams.get(name);
      if (v === null) return;
      // The handler can say "not mine" (false) so another listener keeps it.
      if (cb.current(v) !== false) takeParam(name);
    };
    check();
    window.addEventListener(NAV_EVENT, check);
    return () => window.removeEventListener(NAV_EVENT, check);
  }, [name, enabled]);
}

/** Run `open` when the page is reached with ?open=<key>. */
export function useOpenFromUrl(key: string, open: () => void, enabled = true) {
  useUrlParam('open', v => (v === key ? open() : false), enabled);
}

/** Receive ?find=<text>, e.g. to pre-fill a table's search box. */
export function useFindFromUrl(onFind: (text: string) => void, enabled = true) {
  useUrlParam('find', v => onFind(v), enabled);
}
