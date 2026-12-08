import type { BankFlag } from './api';
import { naira } from './money';

// Plain words shown when the AI explanation can't be fetched. Same idea as
// templateExplanation in supabase/functions/bank-explain/prompt.ts: what
// was found, the innocent reasons first, then what to check.
export function fallbackExplanation(f: BankFlag): string {
  const amt = naira(f.amount);
  switch (f.kind) {
    case 'transfer_missing':
      return `${f.title}, ${amt} in all. Often the money is still on its way, went into a different account, or the sale was marked as transfer when it was paid another way. What to check: look for each amount in your bank app around the sale date, and ask the customer for their transfer receipt.`;
    case 'cash_not_banked': {
      const s = f.summary ?? { takings: 0, spent: 0, deposited: 0 };
      return `Cash taken at the till was ${naira(s.takings)}, ${naira(s.spent)} was spent from it, and ${naira(s.deposited)} reached the bank, leaving ${amt}. It may still be in the drawer or safe, or banked into another account. What to check: count the cash on hand and match deposit slips to these dates.`;
    }
    case 'paid_twice':
      return `${amt} went out twice within a few days. It may be two separate orders or instalments, but it could also be the same bill paid twice. What to check: compare both payments with the supplier's invoices and ask the supplier for a statement.`;
    case 'personal_spend':
      return `A payment of ${amt} looks personal from its description. If it was for the business, it is fine; if it was personal, record it as the owner taking money so profit is right. What to check: the narration in your bank app and any receipt for it.`;
  }
}

// Split "… What to check: …" so the check can be shown on its own line.
export function splitExplanation(text: string): { body: string; check: string | null } {
  const i = text.search(/What to check:/i);
  if (i < 0) return { body: text.trim(), check: null };
  return { body: text.slice(0, i).trim(), check: text.slice(i).replace(/^What to check:\s*/i, '').trim() };
}
