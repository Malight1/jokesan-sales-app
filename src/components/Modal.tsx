import React, { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useModalA11y } from '../lib/useModalA11y';
import PageView, { pageSlot } from './PageView';

interface Props {
  onClose: () => void;
  /** Optional cap, matching the inline style the old markup used. */
  maxWidth?: number;
  /** Open as a full page inside the app instead of a pop-up: 'form' for a
   *  long form (asks before losing what was typed), 'view' for a record. */
  page?: 'form' | 'view';
  children: React.ReactNode;
}

export default function Modal({ page, ...rest }: Props) {
  return page && pageSlot()
    ? <PageView kind={page} {...rest} />
    : <Dialog {...rest} />;
}

// The shared dialog shell. It renders exactly the markup every page used to
// write by hand (.modal-overlay > .modal), so the styling is unchanged, but
// it also mounts and unmounts with the dialog itself — which is what makes
// the focus trap, Escape handling and focus return in useModalA11y work.
function Dialog({ onClose, maxWidth, children }: Omit<Props, 'page'>) {
  const { overlayProps, modalProps } = useModalA11y(onClose);
  const anchor = useRef<HTMLSpanElement>(null);
  const [scope, setScope] = useState('');

  // Pages style their dialogs through their own class (".sales-page
  // .sd-footer"). The dialog is drawn on <body>, outside the page, so copy
  // the class names of everything it sits inside onto a wrapper. The wrapper
  // is display: contents, so it has no box: a parent's animation or
  // transform still can't trap the fixed overlay.
  useLayoutEffect(() => {
    const names = new Set<string>();
    for (let el = anchor.current?.parentElement; el && el !== document.body; el = el.parentElement) {
      el.classList.forEach(c => names.add(c));
    }
    setScope(Array.from(names).join(' '));
  }, []);

  return (
    <>
      <span ref={anchor} hidden />
      {createPortal(
        <div className={`modal-scope ${scope}`} style={{ display: 'contents' }}>
          <div className="modal-overlay" {...overlayProps}>
            <div className={`modal${!maxWidth || maxWidth >= 480 ? ' is-long' : ''}`} {...modalProps} style={maxWidth ? { maxWidth } : undefined}>
              {children}
            </div>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
