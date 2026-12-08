import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { ChevronDown, Search, X } from 'lucide-react';
import './SearchSelect.scss';

export interface SearchOption {
  value: string;
  label: string;
  // A second line: phone number, company, anything that helps tell two
  // "Musa"s apart. It is searched too.
  hint?: string | null;
}

interface Props {
  id?: string;
  value: string;
  onChange: (value: string) => void;
  options: SearchOption[];
  // What "no choice" is called ("Walk-in customer"). Shown as the first row
  // and picked by the clear button. Leave out when a choice is required.
  emptyLabel?: string;
  placeholder?: string;
  searchPlaceholder?: string;
  // Noun for the empty state: "No customer matches …".
  noun?: string;
  className?: string;
  disabled?: boolean;
  required?: boolean;
  'aria-describedby'?: string;
  'aria-label'?: string;
  // Optional last row, e.g. "+ New customer", given what was typed.
  createLabel?: (query: string) => string;
  onCreate?: (query: string) => void;
}

const MAX_ROWS = 60;
const norm = (s: string) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');

// A dropdown you can type into. Native <select> can't be searched on a
// phone, and once a shop has a few hundred customers scrolling for one
// name at the till is slow. Names are sorted A to Z; typing narrows by
// any part of the name, the company or the phone number.
//
// The list opens in the page's flow (it pushes content down rather than
// floating), so it is never clipped by a dialog or the till panel and the
// dialog's own Tab trap keeps working.
export default function SearchSelect({
  id, value, onChange, options, emptyLabel, placeholder, searchPlaceholder, noun = 'item',
  className, disabled, required, createLabel, onCreate, ...aria
}: Props) {
  const autoId = useId();
  const inputId = id ?? `ss-${autoId}`;
  const listId = `${inputId}-list`;
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);

  const sorted = useMemo(
    () => [...options].sort((a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: 'base', numeric: true })),
    [options],
  );
  const selected = options.find(o => o.value === value) ?? null;

  const q = norm(query.trim());
  const matches = useMemo(() => {
    if (!q) return sorted;
    const words = q.split(/\s+/);
    const digits = q.replace(/\D/g, '');
    return sorted.filter(o => {
      const hay = norm(`${o.label} ${o.hint ?? ''}`);
      if (words.every(w => hay.includes(w))) return true;
      // "0803 123" should find 08031234567 however the number was typed in.
      return digits.length >= 3 && !/[a-z]/.test(q) && hay.replace(/\D/g, '').includes(digits);
    });
  }, [sorted, q]);

  type Row = { kind: 'empty' } | { kind: 'opt'; opt: SearchOption } | { kind: 'create' };
  const rows: Row[] = [
    ...(emptyLabel && !q ? [{ kind: 'empty' } as Row] : []),
    ...matches.slice(0, MAX_ROWS).map(opt => ({ kind: 'opt', opt } as Row)),
    ...(onCreate && createLabel ? [{ kind: 'create' } as Row] : []),
  ];
  const hidden = Math.max(0, matches.length - MAX_ROWS);

  useEffect(() => { setActive(0); }, [q, open]);

  // Keep the highlighted row in view while arrowing through a long list.
  useEffect(() => {
    if (!open) return;
    const el = listRef.current?.querySelector<HTMLElement>(`[data-row="${active}"]`);
    el?.scrollIntoView?.({ block: 'nearest' });
  }, [active, open]);

  // Close when focus or a click lands anywhere outside.
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => { if (!rootRef.current?.contains(e.target as Node)) close(); };
    document.addEventListener('mousedown', away);
    document.addEventListener('focusin', away);
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('focusin', away); };
  });

  function close() { setOpen(false); setQuery(''); }

  function choose(r: Row) {
    if (r.kind === 'create') { const typed = query.trim(); close(); onCreate?.(typed); return; }
    onChange(r.kind === 'empty' ? '' : r.opt.value);
    close();
    inputRef.current?.focus();
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (!open) { setOpen(true); return; }
      setActive(a => Math.min(rows.length - 1, a + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive(a => Math.max(0, a - 1));
    } else if (e.key === 'Enter') {
      if (open && rows[active]) { e.preventDefault(); choose(rows[active]); }
    } else if (e.key === 'Escape') {
      // First Escape closes the list; only a second one reaches the dialog.
      if (open) { e.preventDefault(); e.stopPropagation(); close(); }
    } else if (e.key === 'Tab') {
      if (open) close();
    }
  }

  const shown = open ? query : (selected?.label ?? '');
  const ph = open ? (selected?.label ?? searchPlaceholder ?? 'Type to search') : (placeholder ?? emptyLabel ?? 'Choose…');
  const rowLabel = (r: Row) => r.kind === 'empty' ? emptyLabel! : r.kind === 'create' ? createLabel!(query.trim()) : r.opt.label;

  return (
    <div ref={rootRef} className={`ss${open ? ' is-open' : ''}${disabled ? ' is-disabled' : ''}${className ? ` ${className}` : ''}`}>
      <div className="ss-control" onMouseDown={e => {
        if (disabled || e.target === inputRef.current) return;
        e.preventDefault();
        inputRef.current?.focus();
        setOpen(o => !o);
      }}>
        {open ? <Search size={16} className="ss-icon" aria-hidden="true" /> : null}
        <input
          ref={inputRef}
          id={inputId}
          className="ss-input"
          role="combobox"
          aria-expanded={open}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={open && rows[active] ? `${listId}-${active}` : undefined}
          aria-required={required || undefined}
          aria-label={aria['aria-label']}
          aria-describedby={aria['aria-describedby']}
          autoComplete="off"
          spellCheck={false}
          disabled={disabled}
          value={shown}
          placeholder={ph}
          onChange={e => { setQuery(e.target.value); if (!open) setOpen(true); }}
          onClick={() => !open && setOpen(true)}
          onKeyDown={onKeyDown}
        />
        {selected && emptyLabel && !open && !disabled ? (
          <button type="button" className="ss-clear" aria-label={`Clear, back to ${emptyLabel}`}
                  onMouseDown={e => e.stopPropagation()}
                  onClick={() => { onChange(''); inputRef.current?.focus(); }}>
            <X size={15} />
          </button>
        ) : null}
        <ChevronDown size={17} className="ss-chev" aria-hidden="true" />
      </div>

      {open && (
        <div className="ss-pop">
          <ul ref={listRef} id={listId} role="listbox" className="ss-list" aria-label={aria['aria-label']}>
            {rows.map((r, i) => {
              const isSel = r.kind === 'empty' ? !value : r.kind === 'opt' && r.opt.value === value;
              return (
                <li key={r.kind === 'opt' ? r.opt.value : r.kind}
                    id={`${listId}-${i}`} data-row={i} role="option" aria-selected={isSel}
                    className={`ss-row${i === active ? ' is-active' : ''}${isSel ? ' is-selected' : ''} is-${r.kind}`}
                    onMouseDown={e => e.preventDefault()}
                    onMouseMove={() => active !== i && setActive(i)}
                    onClick={() => choose(r)}>
                  <span className="ss-label">{rowLabel(r)}</span>
                  {r.kind === 'opt' && r.opt.hint ? <span className="ss-hint">{r.opt.hint}</span> : null}
                </li>
              );
            })}
          </ul>
          {matches.length === 0 && q ? (
            <p className="ss-none" role="status">No {noun} matches “{query.trim()}”.</p>
          ) : hidden > 0 ? (
            <p className="ss-more">{hidden} more. Keep typing to narrow it down.</p>
          ) : null}
        </div>
      )}
    </div>
  );
}
