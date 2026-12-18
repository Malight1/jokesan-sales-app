// Figures typed during a stock count are kept on the device until the
// server has them: a store room is often where the network is worst.
export type PendingCounts = Record<string, number | null>;   // null takes the item off the count

const key = (countId: string) => `pfb-count:${countId}`;

export function readPending(countId: string): PendingCounts {
  try { return JSON.parse(localStorage.getItem(key(countId)) || '{}') ?? {}; } catch { return {}; }
}
export function writePending(countId: string, p: PendingCounts) {
  try {
    if (Object.keys(p).length) localStorage.setItem(key(countId), JSON.stringify(p));
    else localStorage.removeItem(key(countId));
  } catch { /* storage full or blocked: still sent from memory */ }
}
/** Take one figure off the list, unless it was typed again while being sent. */
export function settle(p: PendingCounts, productId: string, sent: number | null): PendingCounts {
  if (p[productId] !== sent) return p;
  const { [productId]: _gone, ...rest } = p;
  return rest;
}

export interface CountedLine { product_id: string; name: string; unit: string | null; counted: number; expected?: number; unit_cost?: number; applied?: number | null }
export interface CountSummary { short: CountedLine[]; over: CountedLine[]; match: number; shortValue: number; overValue: number }

/** What the count found, biggest loss first. */
export function summarise(lines: CountedLine[]): CountSummary {
  const gap = (l: CountedLine) => l.counted - Number(l.expected ?? l.counted);
  const worth = (l: CountedLine) => Math.abs(gap(l)) * Number(l.unit_cost ?? 0);
  const by = (a: CountedLine, b: CountedLine) => worth(b) - worth(a) || a.name.localeCompare(b.name);
  const short = lines.filter(l => gap(l) < 0).sort(by), over = lines.filter(l => gap(l) > 0).sort(by);
  const total = (ls: CountedLine[]) => Math.round(ls.reduce((s, l) => s + worth(l), 0) * 100) / 100;
  return { short, over, match: lines.length - short.length - over.length, shortValue: total(short), overValue: total(over) };
}
