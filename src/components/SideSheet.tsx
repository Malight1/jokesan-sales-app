import React from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { useModalA11y } from '../lib/useModalA11y';
import './SideSheet.scss';

interface Props {
  title: React.ReactNode;
  /** One line under the title. */
  subtitle?: React.ReactNode;
  /** Small icon tile beside the title. */
  icon?: React.ReactNode;
  onClose: () => void;
  /** Sticky action bar at the bottom. */
  footer?: React.ReactNode;
  width?: number;
  children: React.ReactNode;
}

// A panel that slides in from the right, for detail and short forms that
// belong to the page behind (a bank problem, a lender link, a what-if).
// Same keyboard rules as Modal: focus moves in, Tab stays inside, Escape or
// a click on the shade closes it, and focus goes back where it was.
// On phones it rises from the bottom instead.
export default function SideSheet({ title, subtitle, icon, onClose, footer, width = 480, children }: Props) {
  const { overlayProps, modalProps } = useModalA11y(onClose);
  // On <body>, so an animated parent can't trap the fixed panel in its box.
  return createPortal(
    <div className="sheet-overlay" {...overlayProps}>
      <aside className="sheet" {...modalProps} style={{ ['--sheet-w' as any]: `${width}px` }}>
        <header className="sheet-header">
          {icon && <span className="sheet-icon" aria-hidden="true">{icon}</span>}
          <div className="sheet-titles">
            <h2>{title}</h2>
            {subtitle && <p>{subtitle}</p>}
          </div>
          <button type="button" className="close-btn" onClick={onClose} aria-label="Close"><X size={18} /></button>
        </header>
        <div className="sheet-body">{children}</div>
        {footer && <footer className="sheet-footer">{footer}</footer>}
      </aside>
    </div>,
    document.body,
  );
}
