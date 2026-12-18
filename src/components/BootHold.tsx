import { useEffect, useLayoutEffect } from 'react';
import { appStarted, hold, say } from '../lib/boot';

/** Drawn in place of a page that isn't ready: keeps the opening screen up. */
export default function BootHold({ title, line, atOnce, atLeast }: { title?: string; line?: string; atOnce?: boolean; atLeast?: number }) {
  useLayoutEffect(() => hold({ atOnce, atLeast }), [atOnce, atLeast]);
  useLayoutEffect(() => { if (title) say(title, line); }, [title, line]);
  return null;
}

/** Once, at the top of the app. */
export function BootStart() {
  useEffect(() => {
    const p = window.location.pathname;
    appStarted(!/^\/(product|pricing|faq|terms|privacy|login|check-email)?$/.test(p));
  }, []);
  return null;
}
