// "9 bottles left", not "9 bottle left". Product units are typed by the
// owner (bottle, pack, carton, kg, litre...), so this pluralises plain
// English words and leaves measurements and abbreviations alone.

const NO_PLURAL = new Set(['kg', 'g', 'mg', 'l', 'ml', 'cl', 'lb', 'oz', 'm', 'cm', 'mm', 'ft', 'yd', 'pcs', 'pc', 'ltr', 'dozen', 'each', 'sq m', 'sqm']);
const IRREGULAR: Record<string, string> = { loaf: 'loaves', box: 'boxes', piece: 'pieces', half: 'halves', knife: 'knives', person: 'people' };

export function pluralUnit(unit: string | null | undefined, n: number): string {
  const u = (unit ?? '').trim();
  if (!u || Math.abs(n) === 1) return u;
  const low = u.toLowerCase();
  if (NO_PLURAL.has(low) || /\d/.test(u) || (/s$/i.test(u) && !/(ss|us)$/i.test(u))) return u;
  if (IRREGULAR[low]) return matchCase(u, IRREGULAR[low]);
  if (/(s|x|z|ch|sh)$/i.test(u)) return u + 'es';
  if (/[^aeiou]y$/i.test(u)) return u.slice(0, -1) + 'ies';
  return u + 's';
}

/** "9 bottles", "1 bottle", "2.5 kg". */
export function qtyWithUnit(n: number, unit: string | null | undefined, fmt: (n: number) => string = x => x.toLocaleString()): string {
  const u = pluralUnit(unit, n);
  return u ? `${fmt(n)} ${u}` : fmt(n);
}

function matchCase(src: string, word: string): string {
  return src[0] === src[0].toUpperCase() ? word[0].toUpperCase() + word.slice(1) : word;
}
