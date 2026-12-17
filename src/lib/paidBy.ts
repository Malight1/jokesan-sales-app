// How each sale was paid, from its payments (sale_payments). One sale can be
// paid by several methods (a split at the till, or a credit sale paid off
// later by transfer), so a sale carries a list of methods with amounts.

export interface SalePayment {
  sales_order_id: string;
  amount_paid: number;
  payment_type_id: string | null;
}

export interface MethodPart { name: string; amount: number }

/** Name used when nothing has been paid on a sale yet. */
export const NOT_PAID = 'Not paid yet';

/** Group payments by sale, then by method name, biggest amount first. */
export function paymentsBySale(payments: SalePayment[], methodName: (id: string | null) => string): Map<string, MethodPart[]> {
  const bySale = new Map<string, Map<string, number>>();
  for (const p of payments) {
    const amount = Number(p.amount_paid) || 0;
    if (amount === 0) continue;
    const name = methodName(p.payment_type_id);
    const m = bySale.get(p.sales_order_id) ?? new Map<string, number>();
    m.set(name, (m.get(name) ?? 0) + amount);
    bySale.set(p.sales_order_id, m);
  }
  const out = new Map<string, MethodPart[]>();
  bySale.forEach((m, id) => {
    out.set(id, Array.from(m, ([name, amount]) => ({ name, amount })).filter(x => x.amount > 0).sort((a, b) => b.amount - a.amount));
  });
  return out;
}

/** Short label for the table: "Cash", "Cash + Transfer", or "Not paid yet". */
export function paidByLabel(parts: MethodPart[] | undefined): string {
  if (!parts || parts.length === 0) return NOT_PAID;
  return parts.map(p => p.name).join(' + ');
}

/** Longer label for downloads, with the amount of each part when split. */
export function paidByDetail(parts: MethodPart[] | undefined, money: (n: number) => string): string {
  if (!parts || parts.length === 0) return NOT_PAID;
  if (parts.length === 1) return parts[0].name;
  return parts.map(p => `${p.name} ${money(p.amount)}`).join(' + ');
}

export interface MethodTotal { name: string; amount: number; sales: number }

/**
 * Money received on these sales, per method, plus what is still owed.
 * "sales" counts how many of the sales used that method at least once.
 */
export function methodTotals(
  sales: { id: string; balance: number }[],
  bySale: Map<string, MethodPart[]>,
): { methods: MethodTotal[]; owed: number; owedSales: number } {
  const totals = new Map<string, MethodTotal>();
  let owed = 0, owedSales = 0;
  for (const s of sales) {
    for (const p of bySale.get(s.id) ?? []) {
      const t = totals.get(p.name) ?? { name: p.name, amount: 0, sales: 0 };
      t.amount += p.amount; t.sales += 1;
      totals.set(p.name, t);
    }
    if ((s.balance || 0) > 0) { owed += s.balance; owedSales += 1; }
  }
  return { methods: Array.from(totals.values()).sort((a, b) => b.amount - a.amount), owed, owedSales };
}

/** Does this sale match the method filter? '' = all, NOT_PAID = nothing paid. */
export function matchesMethod(parts: MethodPart[] | undefined, filter: string, balance = 0): boolean {
  if (!filter) return true;
  if (filter === OWED) return balance > 0;
  if (filter === NOT_PAID) return !parts || parts.length === 0;
  return !!parts && parts.some(p => p.name === filter);
}

/** Filter value for "anything still owed". */
export const OWED = '__owed__';
