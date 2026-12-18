import React, { useMemo, useRef, useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { Search, Download, ChevronUp, ChevronDown, ChevronLeft, ChevronRight, FileSpreadsheet, FileText, FileDown, MoreVertical } from 'lucide-react';
import { ErrorState, Empty } from './DataStates';
import Skeleton, { TableSkeleton } from './Skeleton';
import { exportExcel, exportCSV, exportPDF, ExportColumn } from '../lib/exporters';
import { useAuth } from '../lib/AuthContext';
import { useFindFromUrl } from '../lib/useOpenFromUrl';
import './DataTable.scss';

export interface Column<T> {
  key: string;
  header: string;
  render?: (row: T) => React.ReactNode;        // custom cell display
  value?: (row: T) => string | number;          // plain value for sort/search/export
  sortable?: boolean;                            // default true
  align?: 'left' | 'right' | 'center';
  // Exports: print as ₦ / add up in the Total row. Left unset, a numeric
  // column whose header names money is treated as money, and added up
  // unless it is a per-unit figure (price, rate, margin).
  money?: boolean;
  total?: boolean;
}

const MONEY_HEADER = /amount|total|paid|balance|owe|value|price|cost|profit|revenue|vat|outstanding|refund|discount|spent|^in$|^out$|fee|charge|\(₦\)/i;
const PER_UNIT = /unit|price|rate|margin|%|each/i;

export interface RowAction<T> {
  icon: React.ReactNode;
  label: string;
  onClick: (row: T) => void;
  show?: (row: T) => boolean;
  variant?: 'default' | 'danger';
}

interface Props<T> {
  columns: Column<T>[];
  rows: T[] | null;
  getRowKey: (row: T) => string | number;
  loading?: boolean;
  error?: string | null;
  onRetry?: () => void;
  searchKeys?: ((row: T) => string)[];
  searchPlaceholder?: string;
  rowActions?: RowAction<T>[];
  exportName?: string;
  exportTitle?: string;
  // Printed under the title: the dates or filter the list covers.
  exportSubtitle?: string;
  // Whose list it is. Defaults to the business name; false leaves it off.
  exportBusiness?: string | false;
  pageSize?: number;
  emptyMessage?: string;
  emptyAction?: React.ReactNode;                // the button that gets this list started
  toolbarExtra?: React.ReactNode;
  // Clicking a row (anywhere but its buttons and links) opens it. The row
  // is keyboard-reachable too, and rowLabel names it for screen readers.
  onRowClick?: (row: T) => void;
  rowLabel?: (row: T) => string;
  // Shown above the search bar: quick views such as "Low stock".
  views?: React.ReactNode;
  // Phones: one compact line per row (name left, key figure right) instead
  // of the table's stacked label/value card. Tapping it opens the row.
  mobileRow?: (row: T) => React.ReactNode;
}

// Rows per page. One choice, remembered on this device for every list.
const SIZES = [20, 50, 100, 200];
const SIZE_KEY = 'pfb-rows-per-page';
const savedSize = () => {
  try { const n = Number(localStorage.getItem(SIZE_KEY)); return SIZES.includes(n) ? n : SIZES[0]; } catch { return SIZES[0]; }
};
// 1 … 4 5 6 … 20: first, last, and the pages around the current one.
export function pageList(page: number, total: number): (number | 'gap')[] {
  const keep = [1, page - 1, page, page + 1, total].filter(n => n >= 1 && n <= total);
  const nums = Array.from(new Set(keep)).sort((a, b) => a - b);
  const out: (number | 'gap')[] = [];
  nums.forEach((n, i) => {
    const prev = nums[i - 1];
    if (prev && n - prev === 2) out.push(n - 1);
    else if (prev && n - prev > 2) out.push('gap');
    out.push(n);
  });
  return out;
}

const val = <T,>(col: Column<T>, row: T): any => (col.value ? col.value(row) : (row as any)[col.key]);

export default function DataTable<T>({
  columns, rows, getRowKey, loading, error, onRetry,
  searchKeys, searchPlaceholder = 'Search…', rowActions, exportName, exportTitle, exportSubtitle, exportBusiness,
  pageSize: fixedSize, emptyMessage = 'Nothing here yet.', emptyAction, toolbarExtra, onRowClick, rowLabel, views, mobileRow,
}: Props<T>) {
  const { tenant } = useAuth();
  const [search, setSearch] = useState('');
  // Ctrl K search opens a page with ?find=<name> to show that record.
  useFindFromUrl(setSearch, !!searchKeys?.length);
  const [sortKey, setSortKey] = useState<string | null>(null);
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [wantPage, setPage] = useState(1);
  const [chosenSize, setChosenSize] = useState(savedSize);
  const pageSize = fixedSize ?? chosenSize;
  const topRef = useRef<HTMLDivElement>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const exportRef = useRef<HTMLDivElement>(null);
  // The row-actions dropdown renders in a portal at document.body, positioned
  // by fixed coordinates computed from the trigger button's own rect — this
  // is what lets it float freely above the page instead of being confined
  // (and clipped, or overlapping the footer) by the table's own box, which
  // is especially cramped on a short table with only one or two rows.
  const [activeMenu, setActiveMenu] = useState<{ key: string | number; top: number; left: number; openUp: boolean } | null>(null);
  const MENU_WIDTH = 210;

  useEffect(() => {
    const onDoc = (e: MouseEvent) => {
      if (exportRef.current && !exportRef.current.contains(e.target as Node)) setExportOpen(false);
      if (!(e.target as HTMLElement).closest('.dt-actions-trigger, .dt-actions-portal-menu')) setActiveMenu(null);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { setExportOpen(false); setActiveMenu(null); } };
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDoc); document.removeEventListener('keydown', onKey); };
  }, []);

  // A fixed-position menu tracks the trigger's rect at the moment it opened;
  // if the page scrolls or resizes while it's open, just close it rather
  // than let it drift away from its button.
  useEffect(() => {
    if (!activeMenu) return;
    const close = () => setActiveMenu(null);
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    return () => { window.removeEventListener('scroll', close, true); window.removeEventListener('resize', close); };
  }, [activeMenu]);

  const toggleRowMenu = (key: string | number, btn: HTMLButtonElement) => {
    if (activeMenu?.key === key) { setActiveMenu(null); return; }
    const rect = btn.getBoundingClientRect();
    const spaceBelow = window.innerHeight - rect.bottom;
    const openUp = spaceBelow < 260 && rect.top > 260;
    setActiveMenu({
      key,
      left: Math.min(Math.max(8, rect.right - MENU_WIDTH), window.innerWidth - MENU_WIDTH - 8),
      top: openUp ? rect.top - 4 : rect.bottom + 4,
      openUp,
    });
  };

  useEffect(() => { setPage(1); }, [search]);

  const filtered = useMemo(() => {
    let list = rows ?? [];
    if (search && searchKeys?.length) {
      const q = search.toLowerCase();
      list = list.filter(r => searchKeys.some(fn => (fn(r) ?? '').toLowerCase().includes(q)));
    }
    if (sortKey) {
      const col = columns.find(c => c.key === sortKey);
      if (col) {
        list = [...list].sort((a, b) => {
          const av = val(col, a), bv = val(col, b);
          if (av == null) return 1;
          if (bv == null) return -1;
          const cmp = typeof av === 'number' && typeof bv === 'number'
            ? av - bv
            : String(av).localeCompare(String(bv), undefined, { numeric: true });
          return sortDir === 'asc' ? cmp : -cmp;
        });
      }
    }
    return list;
  }, [rows, search, searchKeys, sortKey, sortDir, columns]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  // A filter can leave fewer pages than the one being looked at.
  const page = Math.min(wantPage, totalPages);
  const goTo = (n: number) => {
    setPage(n);
    const top = topRef.current?.getBoundingClientRect().top ?? 0;
    if (top < 0) window.scrollTo({ top: window.scrollY + top - 90, behavior: 'auto' });
  };
  const pickSize = (n: number) => {
    // Stay on the rows being looked at, not just the page number.
    setPage(Math.floor(((page - 1) * pageSize) / n) + 1);
    setChosenSize(n);
    try { localStorage.setItem(SIZE_KEY, String(n)); } catch { /* private mode */ }
  };
  const pageRows = filtered.slice((page - 1) * pageSize, page * pageSize);

  const toggleSort = (col: Column<T>) => {
    if (col.sortable === false) return;
    if (sortKey === col.key) setSortDir(d => (d === 'asc' ? 'desc' : 'asc'));
    else { setSortKey(col.key); setSortDir('asc'); }
  };

  // The export libraries load on demand, so this is async now. Failures are
  // swallowed into an alert rather than an unhandled rejection.
  const doExport = async (fmt: 'xlsx' | 'csv' | 'pdf') => {
    setExportOpen(false);
    const numeric = (c: Column<T>) => filtered.length > 0 && filtered.every(r => { const v = val(c, r); return v === null || v === '' || typeof v === 'number'; });
    const cols: ExportColumn<T>[] = columns.filter(c => c.header.trim()).map(c => {
      const money = c.money ?? (MONEY_HEADER.test(c.header) && numeric(c));
      return {
        header: c.header, value: (r: T) => val(c, r) ?? '', money,
        total: c.total ?? (money && !PER_UNIT.test(c.header)),
        align: c.align === 'right' ? 'right' as const : undefined,
      };
    });
    const name = exportName ?? 'export';
    const meta = {
      business: exportBusiness === false ? undefined : (exportBusiness ?? tenant?.name ?? undefined),
      subtitle: [exportSubtitle, search.trim() ? `Search: "${search.trim()}"` : ''].filter(Boolean).join(' · ') || undefined,
    };
    try {
      if (fmt === 'xlsx') await exportExcel(cols, filtered, name, exportTitle ?? name, meta);
      else if (fmt === 'csv') await exportCSV(cols, filtered, name, exportTitle ?? name, meta);
      else await exportPDF(cols, filtered, name, exportTitle ?? name, meta);
    } catch {
      window.alert('Could not build the export file. Please try again.');
    }
  };

  // Nothing to show yet: the real headings with rows still to come. With rows
  // already here, keep them while the fresh ones load.
  if (loading && !rows?.length) {
    return (
      <Skeleton shape="table" label="Loading the list">
        <TableSkeleton headers={columns.slice(0, 7).map(c => ({ label: c.header, right: c.align === 'right' }))} />
      </Skeleton>
    );
  }
  if (error) return <ErrorState message={error} onRetry={onRetry} />;

  return (
    <div className={`data-table${loading ? ' is-refreshing' : ''}`} ref={topRef} aria-busy={loading || undefined}>
      {views}
      <div className="dt-toolbar">
        {searchKeys?.length ? (
          <div className="dt-search">
            <Search size={15} />
            <input value={search} onChange={e => setSearch(e.target.value)} placeholder={searchPlaceholder} aria-label={searchPlaceholder.replace('…', '')} />
          </div>
        ) : <div />}
        <div className="dt-toolbar-right">
          {toolbarExtra}
          {exportName && (rows?.length ?? 0) > 0 && (
            <div className="dt-export" ref={exportRef}>
              <button type="button" className="btn-secondary btn-sm" aria-label="Export this list" aria-expanded={exportOpen} onClick={() => setExportOpen(o => !o)}>
                <Download size={14} /> <span>Export</span>
              </button>
              {exportOpen && (
                <div className="dt-export-menu">
                  <button onClick={() => doExport('xlsx')}><FileSpreadsheet size={14} /> Excel (.xlsx)</button>
                  <button onClick={() => doExport('csv')}><FileText size={14} /> CSV (.csv)</button>
                  <button onClick={() => doExport('pdf')}><FileDown size={14} /> PDF (.pdf)</button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {filtered.length === 0 ? (
        <Empty message={search ? 'No matches for your search.' : emptyMessage} action={search ? undefined : emptyAction} />
      ) : (
        <>
          <div className={`table-wrapper${mobileRow ? ' has-mlist' : ''}`}>
            <table>
              <thead>
                <tr>
                  {columns.map(col => (
                    <th key={col.key}
                      className={`${col.sortable === false ? '' : 'sortable'} ${col.align ? 'align-' + col.align : ''}`}
                      onClick={() => toggleSort(col)}>
                      <span className="th-inner">
                        {col.header}
                        {sortKey === col.key && (sortDir === 'asc' ? <ChevronUp size={13} /> : <ChevronDown size={13} />)}
                      </span>
                    </th>
                  ))}
                  {rowActions?.length ? <th className="align-right">Actions</th> : null}
                </tr>
              </thead>
              <tbody>
                {pageRows.map(row => (
                  <tr key={getRowKey(row)}
                      className={onRowClick ? 'is-clickable' : undefined}
                      tabIndex={onRowClick ? 0 : undefined}
                      aria-label={onRowClick && rowLabel ? rowLabel(row) : undefined}
                      onClick={onRowClick ? e => {
                        if ((e.target as HTMLElement).closest('button, a, input, select, label')) return;
                        onRowClick(row);
                      } : undefined}
                      onKeyDown={onRowClick ? e => {
                        if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); onRowClick(row); }
                      } : undefined}>
                    {columns.map(col => (
                      <td key={col.key} data-label={col.header} className={col.align ? 'align-' + col.align : ''}>
                        {col.render ? col.render(row) : String(val(col, row) ?? 'Not set')}
                      </td>
                    ))}
                    {rowActions?.length ? (
                      <td data-label="Actions" className="align-right dt-actions">
                        {(() => {
                          const visible = rowActions.filter(a => !a.show || a.show(row));
                          if (visible.length === 0) return null;
                          const rowKey = getRowKey(row);
                          const isOpen = activeMenu?.key === rowKey;
                          return (
                            <button type="button" className={`dt-action dt-actions-trigger ${isOpen ? 'active' : ''}`}
                              data-tooltip="Actions" aria-label="Actions" aria-haspopup="menu" aria-expanded={isOpen}
                              onClick={e => toggleRowMenu(rowKey, e.currentTarget)}>
                              <MoreVertical size={16} />
                            </button>
                          );
                        })()}
                      </td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {mobileRow && (
            <ul className="dt-mlist">
              {pageRows.map(row => {
                const rowKey = getRowKey(row);
                const hasActions = !!rowActions?.some(a => !a.show || a.show(row));
                const isOpen = activeMenu?.key === rowKey;
                return (
                  <li key={rowKey} className={hasActions ? 'has-menu' : undefined}>
                    {onRowClick
                      ? <button type="button" className="dt-mrow" onClick={() => onRowClick(row)}
                                aria-label={rowLabel ? rowLabel(row) : undefined}>{mobileRow(row)}</button>
                      : <div className="dt-mrow">{mobileRow(row)}</div>}
                    {hasActions && (
                      <button type="button" className={`dt-action dt-actions-trigger dt-m-menu ${isOpen ? 'active' : ''}`}
                        aria-label="Actions" aria-haspopup="menu" aria-expanded={isOpen}
                        onClick={e => toggleRowMenu(rowKey, e.currentTarget)}>
                        <MoreVertical size={18} />
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}

          {activeMenu && rowActions && (() => {
            const row = pageRows.find(r => getRowKey(r) === activeMenu.key);
            if (!row) return null;
            const visible = rowActions.filter(a => !a.show || a.show(row));
            const firstDangerIdx = visible.findIndex(a => a.variant === 'danger');
            return createPortal(
              <div className={`dt-actions-portal-menu ${activeMenu.openUp ? 'open-up' : ''}`}
                style={{ position: 'fixed', top: activeMenu.top, left: activeMenu.left, width: MENU_WIDTH }}
                role="menu">
                {visible.map((a, i) => (
                  <React.Fragment key={i}>
                    {i === firstDangerIdx && firstDangerIdx > 0 && <div className="dt-actions-menu-divider" />}
                    <button role="menuitem" className={a.variant === 'danger' ? 'danger' : ''}
                      onClick={() => { setActiveMenu(null); a.onClick(row); }}>
                      {a.icon}<span>{a.label}</span>
                    </button>
                  </React.Fragment>
                ))}
              </div>,
              document.body
            );
          })()}

          <div className="dt-footer">
            <span className="dt-count" aria-live="polite">
              {totalPages > 1
                ? <>Showing <b>{((page - 1) * pageSize + 1).toLocaleString()}</b> to <b>{Math.min(page * pageSize, filtered.length).toLocaleString()}</b> of <b>{filtered.length.toLocaleString()}</b></>
                : <><b>{filtered.length.toLocaleString()}</b> {filtered.length === 1 ? 'record' : 'records'}</>}
            </span>
            {!fixedSize && filtered.length > SIZES[0] && (
              <label className="dt-size">
                <span>Rows per page</span>
                <select value={pageSize} onChange={e => pickSize(Number(e.target.value))}>
                  {SIZES.map(n => <option key={n} value={n}>{n}</option>)}
                </select>
              </label>
            )}
            {totalPages > 1 && (
              <nav className="dt-pager" aria-label="Pages">
                <button type="button" disabled={page === 1} onClick={() => goTo(page - 1)} aria-label="Previous page"><ChevronLeft size={16} /></button>
                {pageList(page, totalPages).map((n, i) => n === 'gap'
                  ? <span key={`g${i}`} className="dt-gap" aria-hidden="true">…</span>
                  : <button type="button" key={n} className={`dt-page${n === page ? ' is-on' : ''}`} onClick={() => goTo(n)}
                            aria-label={`Page ${n}`} aria-current={n === page ? 'page' : undefined}>{n.toLocaleString()}</button>)}
                <button type="button" disabled={page === totalPages} onClick={() => goTo(page + 1)} aria-label="Next page"><ChevronRight size={16} /></button>
              </nav>
            )}
          </div>
        </>
      )}
    </div>
  );
}
