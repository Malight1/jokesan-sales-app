// Shared text matching for the searchable pickers and the Ctrl K search.
// Every typed word has to appear somewhere (in any order), accents and
// case are ignored, and a query made only of digits also matches phone
// numbers however they were typed in ("0803 123" finds 08031234567).

export const norm = (s: string) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');

export function matchesQuery(text: string, query: string): boolean {
  const q = norm(query.trim());
  if (!q) return true;
  const hay = norm(text);
  if (q.split(/\s+/).every(w => hay.includes(w))) return true;
  const digits = q.replace(/\D/g, '');
  return digits.length >= 3 && !/[a-z]/.test(q) && hay.replace(/\D/g, '').includes(digits);
}

// Higher is a better match: the whole query at the start of the label,
// then a word starting with it, then anywhere. Used to order mixed results.
export function matchScore(label: string, query: string): number {
  const q = norm(query.trim());
  const l = norm(label);
  if (!q) return 0;
  if (l === q) return 4;
  if (l.startsWith(q)) return 3;
  if (l.split(/[\s\-/]+/).some(w => w.startsWith(q))) return 2;
  return l.includes(q) ? 1 : 0;
}
