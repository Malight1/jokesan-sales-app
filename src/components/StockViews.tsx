import React from 'react';
import './StockViews.scss';

export interface StockView {
  key: string;
  label: string;
  count: number;
  tone?: 'neutral' | 'warn' | 'danger';
}

// Quick views above a stock list ("All", "Low stock", "Out of stock"), the
// way Shopify and Zoho put them: one tap filters the list, and the count
// on each says whether it's worth tapping at all.
export default function StockViews({ views, value, onChange, label = 'Show' }: {
  views: StockView[]; value: string; onChange: (key: string) => void; label?: string;
}) {
  return (
    <div className="sv-strip" role="group" aria-label={label}>
      {views.map(v => (
        <button key={v.key} type="button" aria-pressed={value === v.key}
                className={`sv-view${value === v.key ? ' is-on' : ''}${v.tone && v.tone !== 'neutral' && v.count > 0 ? ` is-${v.tone}` : ''}`}
                onClick={() => onChange(v.key)}>
          <span>{v.label}</span>
          <b>{v.count.toLocaleString()}</b>
        </button>
      ))}
    </div>
  );
}

// A quantity with its status dot: green in stock, amber low, red out.
export function StockQty({ qty, min, unit }: { qty: number; min: number; unit: string }) {
  const tone = qty <= 0 ? 'out' : qty <= min ? 'low' : 'ok';
  const word = qty <= 0 ? 'Out of stock' : qty <= min ? 'Low stock' : 'In stock';
  return (
    <span className={`stk is-${tone}`} title={word}>
      <i aria-hidden="true" />
      <strong>{qty.toLocaleString()}</strong>
      {unit && <span className="stk-unit">{unit}</span>}
      <span className="sr-only">, {word}</span>
    </span>
  );
}
