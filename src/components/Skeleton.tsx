import React from 'react';
import './Skeleton.scss';

// What a page looks like before its figures arrive: the same shapes in the
// same places, so nothing jumps when they do. Nothing shows for the first
// moment, so a quick load doesn't flash, and after a long one it says why.
export type Shape = 'table' | 'list' | 'cards' | 'form' | 'dashboard' | 'till' | 'thread' | 'page';

const W = ['72%', '54%', '83%', '61%', '46%', '77%', '58%', '68%'];
const B = ({ w, h = 12, className = '' }: { w?: number | string; h?: number; className?: string }) =>
  <span className={`sk ${className}`} style={{ width: w ?? '100%', height: h }} />;
const times = (n: number, draw: (i: number) => React.ReactNode) => Array.from({ length: n }, (_, i) => draw(i));

/** Table rows under the real headings. */
export function TableSkeleton({ headers, rows = 8 }: { headers: { label: string; right?: boolean }[]; rows?: number }) {
  return (
    <div className="sk-table">
      <div className="sk-tr is-head">{headers.map((h, i) => <span key={i} className={h.right ? 'is-right' : ''}>{h.label}</span>)}</div>
      {times(rows, r => (
        <div className="sk-tr" key={r} style={{ '--i': r } as React.CSSProperties}>
          {headers.map((h, c) => <span key={c} className={h.right ? 'is-right' : ''}><B w={c === 0 ? W[r % 8] : W[(r * 3 + c) % 8]} /></span>)}
        </div>
      ))}
    </div>
  );
}

const row = (i: number) => (
  <div className="sk-item" key={i} style={{ '--i': i } as React.CSSProperties}>
    <B w={38} h={38} className="is-round" />
    <span className="sk-two"><B w={W[i % 8]} /><B w="34%" h={10} /></span>
    <B w={72} />
  </div>
);
const block = (h: number, i: number) => (
  <div className="sk-card" key={i} style={{ minHeight: h, '--i': i } as React.CSSProperties}><B w="38%" h={10} /><B w="62%" h={22} /><B w="48%" h={10} /></div>
);

const SHAPES: Record<Shape, () => React.ReactNode> = {
  table: () => <TableSkeleton headers={Array.from({ length: 5 }, (_, i) => ({ label: '', right: i === 4 }))} />,
  list: () => <div className="sk-list">{times(5, row)}</div>,
  cards: () => <div className="sk-cards">{times(6, i => block(118, i))}</div>,
  form: () => <div className="sk-form">{times(5, i => <div key={i} style={{ '--i': i } as React.CSSProperties}><B w={110} h={10} /><B h={42} /></div>)}</div>,
  thread: () => <div className="sk-thread">{times(4, i => <B key={i} w={i % 2 ? '52%' : '66%'} h={i % 2 ? 52 : 76} className={i % 2 ? 'is-mine' : ''} />)}</div>,
  dashboard: () => (
    <>
      <div className="sk-cards is-wide">{block(150, 0)}</div>
      <div className="sk-cards">{times(4, i => block(96, i + 1))}</div>
      <div className="sk-cards is-pair">{block(250, 5)}{block(250, 6)}</div>
    </>
  ),
  till: () => (
    <div className="sk-till">
      <div className="sk-till-find"><B h={48} /><div className="sk-list">{times(7, row)}</div></div>
      <div className="sk-till-sale">
        <B w={150} h={16} />
        <div className="sk-till-empty"><B w={64} h={64} className="is-round" /><B w={180} /></div>
        <B h={56} />
      </div>
    </div>
  ),
  page: () => <><div className="sk-head"><B w={190} h={26} /><B w={290} h={12} /></div>{SHAPES.table()}</>,
};

export default function Skeleton({ shape = 'list', label = 'Loading', children }: { shape?: Shape; label?: string; children?: React.ReactNode }) {
  return (
    <div className={`skeleton is-${shape}`} role="status" aria-busy="true">
      <span className="sr-only">{label}</span>
      <div aria-hidden="true">{children ?? SHAPES[shape]()}</div>
      <p className="sk-slow">Your internet looks slow. Still loading.</p>
    </div>
  );
}

const PAGE: [RegExp, Shape][] = [
  [/^\/(dashboard|platform)$/, 'dashboard'], [/^\/pos/, 'till'], [/^\/(settings|profile|import)/, 'form'], [/^\/stock-count\/./, 'list'],
  [/^\/(reports|insights|money|passport)/, 'dashboard'], [/^\/(support|platform\/support)\/./, 'thread'],
];
/** While a page's own code is still downloading. */
export const PageSkeleton = ({ path }: { path: string }) =>
  <Skeleton shape={PAGE.find(([r]) => r.test(path))?.[1] ?? 'page'} label="Loading the page" />;

/** Work in progress inside a button or a line of text: the mark's three bars. */
export function Busy({ size = 16, label }: { size?: number; label?: string }) {
  return (
    <svg className="busy" width={size} height={size} viewBox="0 0 16 16" role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true} focusable="false">
      <rect x="1" y="2" width="3.4" height="12" rx="1" /><rect x="6.3" y="2" width="3.4" height="12" rx="1" /><rect x="11.6" y="2" width="3.4" height="12" rx="1" />
    </svg>
  );
}
