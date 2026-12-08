// Live test of the bank-explain prompt against Groq, with one example of
// each kind of flag. Runs the exact prompt and checks the edge function
// ships (supabase/functions/bank-explain/prompt.ts).
//
//   GROQ_API_KEY=gsk_... node scripts/test-bank-explain.mts
//
// Writes every reply and whether it passed to
// scripts/bank-explain-report.md, and exits 1 if any reply broke a rule.
import { writeFileSync } from 'node:fs';
import { type Flag, MODEL, buildMessages, checkExplanation, templateExplanation } from '../supabase/functions/bank-explain/prompt.ts';

const key = process.env.GROQ_API_KEY;
if (!key) { console.error('Set GROQ_API_KEY first.'); process.exit(2); }

const flags: Flag[] = [
  { key: 't1', kind: 'transfer_missing', title: '2 transfer sales not found in the bank', amount: 135000, date: '2026-12-07',
    evidence: [
      { date: '2026-12-02', amount: 90000, sale: 'INV-0412', method: 'Bank transfer', recorded_by: 'Chidi Okeke', customer: 'Bola Stores' },
      { date: '2026-12-04', amount: 45000, sale: 'INV-0420', method: 'Bank transfer', recorded_by: 'Chidi Okeke', customer: 'Walk-in customer' },
    ] },
  { key: 'c1', kind: 'cash_not_banked', title: "Cash taken that didn't reach the bank", amount: 172843, date: '2026-12-07',
    summary: { takings: 201093, spent: 8250, deposited: 20000 },
    evidence: [
      { date: '2026-12-03', takings: 64000, spent: 2000, deposited: 0, gap: 62000 },
      { date: '2026-12-05', takings: 70093, spent: 6250, deposited: 20000, gap: 105843 },
      { date: '2026-12-06', takings: 67000, spent: 0, deposited: 0, gap: 172843 },
    ] },
  { key: 'p1', kind: 'paid_twice', title: 'Ade Wholesale may have been paid twice', amount: 48000, date: '2026-12-06',
    evidence: [
      { date: '2026-12-03', amount: 48000, what: 'TRF TO ADE WHOLESALE LTD' },
      { date: '2026-12-06', amount: 48000, what: 'TRF TO ADE WHOLESALE LTD/2' },
    ] },
  { key: 's1', kind: 'personal_spend', title: 'Looks like betting', amount: 15000, date: '2026-12-02',
    evidence: [{ date: '2026-12-02', amount: 15000, what: 'BET9JA WALLET FUNDING REF 2231', recorded_as: 'A business expense' }] },
];

const out: string[] = [`# bank-explain live test`, ``, `Model: ${MODEL}. Run: ${new Date().toISOString()}`, ``];
let failed = 0;
for (const f of flags) {
  const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
    body: JSON.stringify({ model: MODEL, max_tokens: 700, temperature: 0.2, messages: buildMessages(f) }),
  });
  const body = await res.json();
  const text = String(body.choices?.[0]?.message?.content ?? '').trim();
  const problems = res.ok ? checkExplanation(text, f) : [`HTTP ${res.status}: ${JSON.stringify(body).slice(0, 200)}`];
  if (problems.length) failed++;
  out.push(`## ${f.kind}: ${problems.length ? 'FAILED (' + problems.join('; ') + ')' : 'passed'}`, '', text || '(no reply)', '');
  if (problems.length) out.push(`Template shown instead:`, '', templateExplanation(f), '');
  console.log(`${f.kind.padEnd(18)} ${problems.length ? 'FAIL ' + problems.join('; ') : 'ok'}`);
}
writeFileSync(new URL('./bank-explain-report.md', import.meta.url), out.join('\n'));
console.log(`\n${flags.length - failed}/${flags.length} passed. Report: scripts/bank-explain-report.md`);
process.exit(failed ? 1 : 0);
