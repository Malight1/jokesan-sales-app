import React, { useEffect, useState } from 'react';

// The quantity on a sale line: tap it and type "24" instead of pressing +
// twenty-three times. Counts when the cashier presses Enter or moves on, so
// a half-typed number never changes the total. Units sold by weight or
// measure take decimals; a tin or a pack does not.
const MEASURED = /^(kg|kilo|kilogram|g|gram|l|litre|liter|ml|m|metre|meter|yard|ft|foot|feet)s?$/i;

export default function QtyInput({ value, unit, name, onCommit, onCode }: {
  value: number; unit?: string | null; name: string;
  onCommit: (n: number) => void;
  /** A scanner types its code wherever the cursor is. Return true if this was one. */
  onCode: (text: string) => boolean;
}) {
  const [text, setText] = useState(String(value));
  useEffect(() => { setText(String(value)); }, [value]);
  const decimals = MEASURED.test(unit ?? '');

  const commit = (raw: string) => {
    const n = decimals ? Math.round(parseFloat(raw) * 1000) / 1000 : parseInt(raw, 10);
    setText(String(value));
    if (n > 0 && n !== value) onCommit(n);
  };

  return (
    <input
      type="text" inputMode={decimals ? 'decimal' : 'numeric'} autoComplete="off"
      aria-label={`Quantity of ${name}`} value={text}
      size={Math.max(2, text.length)}
      onFocus={e => e.currentTarget.select()}
      onChange={e => setText(e.target.value.replace(decimals ? /[^\d.]/g : /\D/g, ''))}
      onBlur={() => { if (text !== String(value)) commit(text); }}
      onKeyDown={e => {
        if (e.key === 'Escape') { setText(String(value)); return; }
        if (e.key !== 'Enter' || e.ctrlKey || e.metaKey) return;
        e.preventDefault();
        if (onCode(text)) setText(String(value)); else commit(text);
        e.currentTarget.select();
      }}
    />
  );
}
