import { HeldLine } from './heldSales';
import type { TillPayment } from './api';

// The sale being rung up right now. A cashier who taps another page, hits
// Back on a phone or refreshes must find the basket where they left it.
// Saved on this device per business, branch and person, and dropped once the
// sale is finished or cleared. Like a held sale, nothing reaches the server.

export interface SaleDraft {
  at: number;
  customerId: string;
  orderDiscount: number;
  lines: HeldLine[];
  paid: TillPayment | null;      // money already confirmed for this sale
  waiting?: TillPayment | null;  // a transfer the customer may be making right now
}

/** Yesterday's half-finished basket is not today's customer. */
export const DRAFT_HOURS = 12;

const keyFor = (tenantId: string, branchId: string | null | undefined, userId: string | null | undefined) =>
  `pfb_sale_draft:${tenantId}:${branchId ?? 'main'}:${userId ?? ''}`;

export function readDraft(tenantId?: string | null, branchId?: string | null, userId?: string | null, now = Date.now()): SaleDraft | null {
  if (!tenantId) return null;
  try {
    const d = JSON.parse(localStorage.getItem(keyFor(tenantId, branchId, userId)) ?? 'null');
    if (!d || !Array.isArray(d.lines) || d.lines.length === 0) return null;
    // Money that came in, or may be on its way, is never forgotten, however old the basket is.
    if (!d.paid && !d.waiting && now - d.at > DRAFT_HOURS * 3600_000) return null;
    return d;
  } catch {
    return null;
  }
}

export function writeDraft(tenantId: string | null | undefined, branchId: string | null | undefined, userId: string | null | undefined,
                           draft: Omit<SaleDraft, 'at'> | null, now = Date.now()) {
  if (!tenantId) return;
  try {
    const key = keyFor(tenantId, branchId, userId);
    if (!draft || draft.lines.length === 0) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify({ ...draft, at: now }));
  } catch { /* storage full or blocked: the basket just doesn't outlive the page */ }
}
