// ============================================================
// ProfixBook: bank-explain
//
// Explains one problem found on a bank statement (migration 0071) in
// plain words, without accusing anyone. Uses the same Groq key and model
// as the assistant function, so there is no new secret to set:
//   GROQ_API_KEY = gsk_...   (already set for "assistant")
//
// Deploy: Supabase dashboard → Edge Functions → New function → name it
// "bank-explain" → paste this file AND prompt.ts. Or with the CLI:
//   supabase functions deploy bank-explain
//
// The flag is never taken from the request. The function re-reads it
// through bank_check_flags with the caller's own JWT, so the role, plan
// and tenant checks apply exactly as in the app. Only dates, amounts,
// document numbers and bank narrations are sent to the model; staff and
// customer names from ProfixBook are never sent (a bank narration can
// still carry whatever the bank printed). The reply is saved with the
// service key, because saving is closed to the app: staff can't write
// their own "explanation".
// A reply that breaks the rules (accusing words, no amount, too long) is
// replaced by a plain template and not saved, so it is tried again later.
// ============================================================
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { type Flag, MODEL, buildMessages, checkExplanation, templateExplanation } from './prompt.ts';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { ...cors, 'content-type': 'application/json' } });

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  try {
    const { statement_id, key } = await req.json().catch(() => ({}));
    if (typeof statement_id !== 'string' || typeof key !== 'string' || key.length > 200) return json({ error: 'Pick a problem to explain.' });

    const client = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_ANON_KEY')!,
      { global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } } },
    );
    const { data: userData, error: userErr } = await client.auth.getUser();
    if (userErr || !userData.user) return json({ error: 'Not signed in.' });

    const { data: flags, error } = await client.rpc('bank_check_flags', { p_statement: statement_id });
    if (error) return json({ error: error.message });
    const flag = (flags as (Flag & { hash: string; explanation: string | null })[]).find(f => f.key === key);
    if (!flag) return json({ error: 'That problem is no longer on this statement.' });
    if (flag.explanation) return json({ explanation: flag.explanation, source: 'saved' });

    const groqKey = Deno.env.get('GROQ_API_KEY');
    if (!groqKey) return json({ explanation: templateExplanation(flag), source: 'template' });

    let text = '';
    try {
      const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${groqKey}` },
        body: JSON.stringify({ model: MODEL, max_tokens: 700, temperature: 0.2, messages: buildMessages(flag) }),
        signal: AbortSignal.timeout(20000),
      });
      if (res.ok) {
        const data = await res.json();
        text = String(data.choices?.[0]?.message?.content ?? '').trim();
      }
    } catch { /* fall through to the template */ }

    const problems = text ? checkExplanation(text, flag) : ['no reply'];
    if (problems.length > 0) {
      return json({ explanation: templateExplanation(flag), source: 'template', problems });
    }
    const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });
    await admin.rpc('bank_flag_save_explanation', { p_statement: statement_id, p_key: key, p_hash: flag.hash, p_text: text });
    return json({ explanation: text, source: 'ai' });
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : 'Something went wrong.' });
  }
});
