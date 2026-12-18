import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft } from 'lucide-react';
import ConfirmDialog from './ConfirmDialog';

// A long form or a full record, opened as its own page instead of a pop-up.
// It takes the place of the list inside the app frame, so it has the whole
// width, scrolls like any page, and the phone's Back button closes it. The
// list stays mounted behind it, so its search, page and scroll are kept.
//
//   form   asks before throwing away anything typed
//   view   a record; nothing to lose, closes straight away

const isTouch = () => typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
let openCount = 0;

export function pageSlot(): HTMLElement | null {
  return document.getElementById('page-slot');
}

export default function PageView({ onClose, maxWidth, kind, children }: {
  onClose: () => void; maxWidth?: number; kind: 'form' | 'view'; children: React.ReactNode;
}) {
  const [slot] = useState(pageSlot);
  const anchor = useRef<HTMLSpanElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const [scope, setScope] = useState('');
  const [asking, setAsking] = useState(false);
  const typed = useRef(false);
  const [id] = useState(() => `pv-${Math.random().toString(36).slice(2)}`);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  const leave = () => { if (kind === 'form' && typed.current) setAsking(true); else closeRef.current(); };
  const leaveRef = useRef(leave);
  leaveRef.current = leave;

  // Page styles are scoped by the page's own class; carry those over.
  useLayoutEffect(() => {
    const names = new Set<string>();
    for (let el = anchor.current?.parentElement; el && !el.classList.contains('page-under') && el !== document.body; el = el.parentElement) {
      el.classList.forEach(c => names.add(c));
    }
    setScope(Array.from(names).join(' '));
  }, []);

  useLayoutEffect(() => {
    const scrollY = window.scrollY;
    const before = document.activeElement as HTMLElement | null;
    openCount += 1;
    document.body.classList.add('has-page-view');
    window.scrollTo(0, 0);
    // On a phone, jumping into the first box would throw the keyboard up
    // over a form nobody has read yet.
    const first = box.current?.querySelector<HTMLElement>('input:not([type=hidden]):not([disabled]), select, textarea');
    if (kind === 'form' && first && !isTouch()) first.focus({ preventScroll: true });
    else box.current?.focus({ preventScroll: true });
    return () => {
      openCount -= 1;
      if (openCount === 0) document.body.classList.remove('has-page-view');
      requestAnimationFrame(() => {
        window.scrollTo({ top: scrollY, behavior: 'auto' });
        before?.focus?.({ preventScroll: true });
      });
    };
  }, [kind]);

  // One history entry per open page, so Back closes it.
  useEffect(() => {
    const st = () => (window.history.state ?? {}) as { pv?: string };
    const push = () => window.history.pushState({ ...st(), pv: id }, '');
    if (st().pv !== id) push();
    const onPop = () => {
      if (st().pv === id) return;
      if (kind === 'form' && typed.current) { push(); setAsking(true); return; }
      closeRef.current();
    };
    window.addEventListener('popstate', onPop);
    return () => {
      window.removeEventListener('popstate', onPop);
      // Closed from a button: take our entry back out, unless something else
      // (a link, or the next page) is already on top of it.
      window.setTimeout(() => { if (st().pv === id && !document.querySelector(`[data-pv="${id}"]`)) window.history.back(); }, 0);
    };
  }, [id, kind]);

  if (!slot) return null;
  return (
    <>
      <span ref={anchor} hidden />
      {createPortal(
        <div className={`page-view is-${kind} ${scope}`} data-pv={id} ref={box} tabIndex={-1}
             style={maxWidth ? { ['--pv-w' as any]: `${maxWidth}px` } : undefined}
             onInput={() => { typed.current = true; }}>
          <button type="button" className="pv-back" onClick={() => leaveRef.current()}>
            <ArrowLeft size={18} aria-hidden="true" /> Back
          </button>
          <div className="pv-card">{children}</div>
          {asking && (
            <ConfirmDialog
              title="Leave without saving?"
              message="What you typed on this page will be lost."
              confirmLabel="Leave"
              pending={false}
              onConfirm={() => { typed.current = false; setAsking(false); closeRef.current(); }}
              onCancel={() => setAsking(false)}
            />
          )}
        </div>,
        slot,
      )}
    </>
  );
}
