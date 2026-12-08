import type { ReorderSuggestion } from './api';

export interface SupplierGroup {
  supplierId: string | null;
  supplierName: string;
  items: ReorderSuggestion[];
}

// Suggested buys, one group per supplier (last one bought from). Items
// with no supplier on record go last, under "No supplier yet".
export function groupBySupplier(rows: ReorderSuggestion[]): SupplierGroup[] {
  const map = new Map<string, SupplierGroup>();
  for (const r of rows) {
    if (r.suggested_qty <= 0) continue;
    const key = r.supplier_id ?? '';
    if (!map.has(key)) map.set(key, { supplierId: r.supplier_id, supplierName: r.supplier_name || (r.supplier_id ? 'Supplier' : 'No supplier yet'), items: [] });
    map.get(key)!.items.push(r);
  }
  return Array.from(map.values()).sort((a, b) =>
    (a.supplierId ? 0 : 1) - (b.supplierId ? 0 : 1) || a.supplierName.localeCompare(b.supplierName));
}

const qtyText = (n: number) => Number(n).toLocaleString('en-NG', { maximumFractionDigits: 3 });

// The message a shop sends its supplier on WhatsApp.
export function reorderMessage(group: SupplierGroup, business: string | null | undefined): string {
  const hello = group.supplierId ? `Hello ${group.supplierName},` : 'Hello,';
  const from = business?.trim() ? ` this is ${business.trim()}.` : '';
  const lines = group.items.map(i => `• ${qtyText(i.suggested_qty)} ${i.unit || 'units'} of ${i.name}`);
  return [
    `${hello}${from} Please can you send us:`,
    '',
    ...lines,
    '',
    'Kindly confirm the price and when it can be delivered. Thank you.',
  ].join('\n');
}
