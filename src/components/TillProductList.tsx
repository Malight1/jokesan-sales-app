import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AlertTriangle, Plus } from 'lucide-react';
import { FinishedGood } from '../lib/api';

// The till's product list: one quiet row per product, every product
// reachable by scrolling, and only the rows on screen drawn. A shop with
// 20,000 items scrolls and filters as smoothly as one with 20.

const ROW = 60;      // px; fixed so the list can work out what's on screen
const OVERSCAN = 6;  // extra rows above and below, so a fast scroll never shows a gap

export interface TillProductListProps {
  items: FinishedGood[];
  avail: (g: FinishedGood) => number;
  priceOf: (g: FinishedGood) => number;
  inCart: Map<string, number>;
  onAdd: (g: FinishedGood) => void;
  /** Row picked with the arrow keys from the search box (-1 = none). */
  activeIndex: number;
  where: string;
  fmt: (n: number) => string;
  empty?: React.ReactNode;
}

export default function TillProductList({ items, avail, priceOf, inCart, onAdd, activeIndex, where, fmt, empty }: TillProductListProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [top, setTop] = useState(0);
  const [height, setHeight] = useState(600);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setHeight(el.clientHeight || 600);
    measure();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    ro?.observe(el);
    return () => ro?.disconnect();
  }, []);

  // A new search starts at the top of its results.
  const firstId = items[0]?.id;
  useEffect(() => { if (ref.current) { ref.current.scrollTop = 0; setTop(0); } }, [items.length, firstId]);

  // Keep the arrow-key row in view.
  useEffect(() => {
    const el = ref.current;
    if (!el || activeIndex < 0) return;
    const y = activeIndex * ROW;
    if (y < el.scrollTop) el.scrollTop = y;
    else if (y + ROW > el.scrollTop + el.clientHeight) el.scrollTop = y + ROW - el.clientHeight;
  }, [activeIndex]);

  const start = Math.max(0, Math.floor(top / ROW) - OVERSCAN);
  const end = Math.min(items.length, Math.ceil((top + height) / ROW) + OVERSCAN);

  return (
    <div className="plist" ref={ref} onScroll={e => setTop(e.currentTarget.scrollTop)}
         id="till-plist" role="listbox" aria-label="Products">
      {items.length === 0 ? empty : (
        <div className="plist-inner" style={{ height: items.length * ROW }}>
          {items.slice(start, end).map((g, k) => {
            const i = start + k;
            const n = avail(g);
            const out = n <= 0;
            const low = !out && n <= g.min_stock_level;
            const count = inCart.get(g.id) ?? 0;
            const stockText = out ? 'Out of stock' : low ? `Only ${n} left` : `${n.toLocaleString()} ${where}`;
            return (
              <button
                key={g.id}
                id={`prow-${g.id}`}
                type="button"
                role="option"
                aria-selected={i === activeIndex}
                className={`prow${out ? ' is-out' : ''}${count ? ' in-cart' : ''}${i === activeIndex ? ' is-active' : ''}`}
                style={{ transform: `translateY(${i * ROW}px)` }}
                data-tour={i === 0 ? 'pos-tile' : undefined}
                onClick={() => onAdd(g)}
                disabled={out}
                aria-label={`${g.name}, ${fmt(priceOf(g))}, ${stockText}${count ? `, ${count} in this sale` : ''}`}
              >
                <span className="prow-main">
                  <span className="prow-name">{g.name}</span>
                  <span className={`prow-stock${out ? ' is-zero' : low ? ' is-low' : ''}`}>
                    {(out || low) && <AlertTriangle size={11} aria-hidden="true" />}{stockText}
                  </span>
                </span>
                <span className="prow-price">{fmt(priceOf(g))}</span>
                <span className="prow-add" aria-hidden="true">
                  {count > 0 ? <b>{count}</b> : <Plus size={15} strokeWidth={2.2} />}
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
