// Shared by the bank-explain edge function and scripts/test-bank-explain.mts,
// so the live test runs exactly the prompt that ships. Plain TypeScript:
// no Deno or Node imports.

export interface Flag {
  key: string;
  kind: 'transfer_missing' | 'cash_not_banked' | 'paid_twice' | 'personal_spend';
  title: string;
  amount: number;
  date: string;
  summary?: Record<string, number>;
  evidence: Record<string, unknown>[];
}

export const MODEL = 'openai/gpt-oss-120b';

export const SYSTEM_PROMPT = `You explain one possible problem found when a small business's bank statement
was compared with its own records in ProfixBook. The reader is the owner, on a phone.

Write exactly two parts:
1. Two or three short sentences in plain English saying what was found and the
   most likely innocent reasons first (money still on its way, a payment put in
   the wrong account, several days' cash deposited together, a payment entered
   twice in the books, an instalment).
2. One line starting with "What to check:" giving one or two concrete things to
   look at (a date, an amount, a receipt, a deposit slip, the bank app).

Rules, no exceptions:
- Never accuse, blame or name any staff member, and never use the words theft,
  fraud, stole, steal or dishonest. You do not know who did anything.
- Use only the amounts and dates given. Write money as ₦ with commas (₦48,000).
  Name at least one amount and one date from the facts.
- No headings, no bullet points, no markdown, no greetings. Under 90 words.`;

const money = (n: unknown) => '₦' + Number(n ?? 0).toLocaleString('en-NG', { maximumFractionDigits: 2 });

const KIND_TEXT: Record<Flag['kind'], string> = {
  transfer_missing: 'Sales recorded as paid by bank transfer that do not appear on the bank statement.',
  cash_not_banked: 'Cash taken at the till compared with cash deposits seen on the bank statement.',
  paid_twice: 'Two payments out with the same amount close together.',
  personal_spend: 'A payment out of the business account whose description looks personal.',
};

// Bank narrations often carry people's names, account and phone numbers
// ("TRF FROM ADEBAYO JOHN 0123456789"). The AI runs outside Nigeria, so those
// are removed before anything is sent (data minimisation, NDPA 2023).
const TRIGGER = /^(TRF|TRANSFER|NIP|FROM|TO|BY|BENEFICIARY|SENDER|IFO|FAO|FT|MOB)[:/-]?$/i;
const KEEP_WORDS = /^(POS|ATM|WEB|USSD|BANK|CHARGE|CHARGES|FEE|FEES|VAT|STAMP|DUTY|SMS|AIRTIME|DATA|BET\w*|SPORTY\w*|SALARY|RENT|SCHOOL|DSTV|GOTV|NEPA|PHCN|IKEDC|EKEDC|FUEL|SUPPLIER|ACCOUNT|SELF|OWN|CASH|DEPOSIT|REVERSAL|PURCHASE|PAYMENT|LOAN|TAX|OPAY|PALMPAY|MONIEPOINT|KUDA|GTB|GTBANK|UBA|ZENITH|ACCESS|FIRST|WEMA|STERLING|FIDELITY)$/i;
export function redactNarration(text: string): string {
  let t = String(text);
  t = t.replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '[email]');
  t = t.replace(/(\+?234|\b0)[789][01]\d{8}\b/g, '[phone]');
  t = t.replace(/\b\d{10,}\b/g, '[account no]');
  // After a transfer word, up to four plain words that are not known
  // spending words are taken to be a person's name.
  const out: string[] = [];
  let after = 0;
  for (const w of t.split(/\s+/).filter(Boolean)) {
    if (TRIGGER.test(w)) { out.push(w); after = 4; continue; }
    if (after > 0 && /^[A-Za-z][A-Za-z'.-]*$/.test(w) && !KEEP_WORDS.test(w)) {
      if (out[out.length - 1] !== '[name]') out.push('[name]');
      after--; continue;
    }
    after = 0; out.push(w);
  }
  return out.join(' ');
}

// Only dates, amounts and descriptions go to the model. Staff and customer
// names never leave ProfixBook.
const SAFE_FIELDS = ['date', 'amount', 'what', 'method', 'takings', 'spent', 'deposited', 'gap', 'recorded_as', 'reference', 'sale'];

export function factsFor(flag: Flag): string {
  const rows = flag.evidence.slice(0, 20).map(e => {
    const parts: string[] = [];
    for (const k of SAFE_FIELDS) {
      if (e[k] === undefined || e[k] === null || e[k] === '') continue;
      const v = ['amount', 'takings', 'spent', 'deposited', 'gap'].includes(k) ? money(e[k])
        : ['what', 'reference'].includes(k) ? redactNarration(String(e[k])) : String(e[k]);
      parts.push(`${k.replace('_', ' ')}: ${v}`);
    }
    return '- ' + parts.join(', ');
  });
  const more = flag.evidence.length > 20 ? `\n(and ${flag.evidence.length - 20} more rows)` : '';
  const summary = flag.summary
    ? '\nTotals: ' + Object.entries(flag.summary).map(([k, v]) => `${k} ${money(v)}`).join(', ')
    : '';
  return `What was found: ${KIND_TEXT[flag.kind]}
Headline: ${flag.title}. Amount: ${money(flag.amount)}. Statement date: ${flag.date}.${summary}
Rows:
${rows.join('\n')}${more}`;
}

export function buildMessages(flag: Flag) {
  return [
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: factsFor(flag) },
  ];
}

const BANNED = /\b(theft|thief|fraud|fraudulent|stole|steal|stealing|dishonest|embezzl\w*|pocketed)\b/i;

// What the reply must satisfy before it is shown or saved.
export function checkExplanation(text: string, flag: Flag): string[] {
  const problems: string[] = [];
  const t = text.trim();
  if (!t) return ['empty'];
  if (BANNED.test(t)) problems.push('uses an accusing word');
  if (!/What to check:/i.test(t)) problems.push('no "What to check:" line');
  const words = t.split(/\s+/).length;
  if (words > 110) problems.push(`too long (${words} words)`);
  if (/^#|\*\*|^\s*[-*•]\s/m.test(t)) problems.push('uses markdown');
  if (!/₦\s?\d/.test(t)) problems.push('names no amount');
  const sentences = t.split(/What to check:/i)[0].split(/(?<=[.!?])\s+/).filter(s => s.trim().length > 0);
  if (sentences.length > 4) problems.push(`${sentences.length} sentences before "What to check"`);
  // Staff names must never appear, even if the model guessed one.
  for (const e of flag.evidence) {
    const who = e['recorded_by'];
    if (typeof who === 'string' && who.length > 2 && who !== 'a team member' && t.toLowerCase().includes(who.toLowerCase())) {
      problems.push('names a staff member');
    }
  }
  return problems;
}

// Shown when the AI is unavailable, or its reply breaks the rules.
export function templateExplanation(flag: Flag): string {
  const amt = money(flag.amount);
  switch (flag.kind) {
    case 'transfer_missing':
      return `${flag.title}, ${amt} in all. Often the money is still on its way, went into a different account, or the sale was marked as transfer when it was paid another way. What to check: look for each amount in your bank app around the sale date, and ask the customer for their transfer receipt.`;
    case 'cash_not_banked': {
      const s = flag.summary ?? {};
      return `Cash taken at the till was ${money(s.takings)}, ${money(s.spent)} was spent from it, and ${money(s.deposited)} reached the bank, leaving ${amt}. It may still be in the drawer or safe, or banked into another account. What to check: count the cash on hand and match deposit slips to these dates.`;
    }
    case 'paid_twice':
      return `${amt} went out twice within a few days. It may be two separate orders or instalments, but it could also be the same bill paid twice. What to check: compare both payments with the supplier's invoices and ask the supplier for a statement.`;
    case 'personal_spend':
      return `A payment of ${amt} on ${flag.date} looks personal from its description. If it was for the business, it is fine; if it was personal, record it as the owner taking money so profit is right. What to check: the narration in your bank app and any receipt for it.`;
  }
}
