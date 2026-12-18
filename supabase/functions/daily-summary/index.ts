// ============================================================
// ProfixBook: the owner's evening summary by email (Resend)
//
// Deploy from the Supabase dashboard (Edge Functions, New function, name it
// exactly "daily-summary", paste this) or with the CLI:
//   supabase functions deploy daily-summary
//
// Then have it called every 15 minutes: Supabase dashboard, Integrations,
// Cron, Create job, type "Supabase Edge Function", pick daily-summary,
// schedule  */15 * * * *  and method POST.
//
// Uses the same secrets as ticket-notify: RESEND_API_KEY, and optionally
// RESEND_FROM and APP_URL. Without the key it does nothing.
//
// The caller decides nothing and is told nothing: claim_daily_summaries()
// (migration 0079) hands each business out once a day, after the hour its
// owner chose, to that business's own admins. So an extra call from a
// stranger can only send an email that was already due.
// ============================================================
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

interface Due { tenant_id: string; business: string; day: string; emails: string[]; report: any }

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);
  try {
    const resendKey = Deno.env.get('RESEND_API_KEY');
    if (!resendKey) return json({ success: true, skipped: 'RESEND_API_KEY not set' });
    const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
    const { data, error } = await admin.rpc('claim_daily_summaries', { p_limit: 25 });
    if (error) throw new Error(error.message);
    const from = Deno.env.get('RESEND_FROM') || 'ProfixBook <info@profixbook.com>';
    const appUrl = (Deno.env.get('APP_URL') || 'https://www.profixbook.com').replace(/\/$/, '');

    for (const due of (data ?? []) as Due[]) {
      let sent = 0;
      for (const to of due.emails) {
        try {
          const res = await fetch('https://api.resend.com/emails', {
            method: 'POST',
            headers: { Authorization: `Bearer ${resendKey}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ from, to, subject: subjectFor(due), html: summaryHtml(due, appUrl) }),
          });
          if (res.ok) sent++;
          else console.error('Resend refused the email', res.status);
        } catch (e) { console.error(e); }
        // Resend allows two emails a second.
        await new Promise((r) => setTimeout(r, 550));
      }
      // Nobody got it: the next run tries again.
      if (sent === 0) await admin.rpc('release_daily_summary', { p_tenant: due.tenant_id, p_day: due.day });
    }
    return json({ success: true });
  } catch (e) {
    console.error(e);
    return json({ error: 'Could not send the summaries' }, 500);
  }
});

const naira = (n: unknown) => `${Number(n) < 0 ? '-' : ''}\u20a6${Math.abs(Number(n) || 0).toLocaleString('en-NG', { maximumFractionDigits: 2 })}`;
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

// Email subjects are plain text: no line breaks from a business name.
export function subjectFor(d: Due): string {
  return `${d.business.replace(/\s+/g, ' ').slice(0, 60)}: ${naira(d.report.sales.total)} sold today`;
}

export function summaryHtml(d: Due, appUrl: string): string {
  const r = d.report;
  const day = new Date(`${d.day}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
  const row = (label: string, value: string, bad = false) => `<tr>
      <td style="padding:9px 0; border-top:1px solid #e2e8f0; font-size:14px; color:#475569;">${label}</td>
      <td align="right" style="padding:9px 0; border-top:1px solid #e2e8f0; font-size:14px; font-weight:700; color:${bad ? '#dc2626' : '#0f172a'};">${value}</td></tr>`;
  const block = (title: string, rows: string) => (rows ? `<h2 style="margin:22px 0 6px; font-size:15px; color:#0f172a;">${title}</h2>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0">${rows}</table>` : '');
  const openTills = r.tills.filter((t: any) => t.status === 'open');
  const closed = r.tills.filter((t: any) => t.status === 'closed');
  const methods = r.money_in.methods.map((m: any) => row(escapeHtml(m.name), naira(m.amount))).join('');
  const tills = [
    ...openTills.map((t: any) => row(`${escapeHtml(t.who ?? 'Till')}, still open`, `${naira(t.expected)} expected`)),
    ...closed.map((t: any) => row(`${escapeHtml(t.who ?? 'Till')}, closed`, Number(t.variance) === 0 ? 'Balanced' : `${naira(Math.abs(t.variance))} ${Number(t.variance) < 0 ? 'short' : 'over'}`, Number(t.variance) < 0)),
  ].join('');
  const staff = r.staff.filter((s: any) => s.sales_count > 0 || Number(s.money_in) > 0).slice(0, 8)
    .map((s: any) => row(`${escapeHtml(s.name)}, ${plural(s.sales_count, 'sale')}`, naira(s.sales_total))).join('');
  const low = r.low.map((l: any) => row(escapeHtml(l.name), Number(l.qty) <= 0 ? 'Finished' : `${Number(l.qty)} left`, Number(l.qty) <= 0)).join('');
  const watch = [
    Number(r.sales.credit) > 0 ? row(`Sold on credit today (${r.sales.credit_count})`, naira(r.sales.credit), true) : '',
    row('Customers owe you in all', naira(r.owed_total)),
    r.sales.returns_count > 0 ? row(`Goods returned (${r.sales.returns_count})`, naira(r.sales.returns), true) : '',
    r.voids.length > 0 ? row(`Sales cancelled (${r.voids.length})`, naira(r.voids.reduce((t: number, v: any) => t + Number(v.total), 0)), true) : '',
  ].join('');
  const quote = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0">
      ${row(`Sales (${r.sales.count})`, naira(r.sales.total))}${row('Profit on what was sold', naira(r.sales.profit), Number(r.sales.profit) < 0)}
      ${row('Money received', naira(r.money_in.total))}${row('Expenses', naira(r.expenses.total))}</table>
    ${block('How the money came in', methods)}${block('Cash in the tills', tills)}${block('Who sold', staff)}${block('Keep an eye on', watch)}
    ${block(r.low_count > r.low.length ? `Running low (${r.low_count} in all)` : 'Running low', low)}<div style="height:24px;"></div>`;
  return emailShell({
    heading: escapeHtml(d.business),
    intro: `Here is how ${day} went${r.sales.count === 0 ? '. No sales were recorded today' : ''}.`,
    quote, href: `${appUrl}/reports/daily?day=${d.day}`, cta: 'See the full report',
    footer: 'You get this because the evening summary is on. Turn it off at the bottom of the Daily report page.',
  });
}

// Same layout as the auth emails in supabase/templates/ (dark header with
// the hosted logo PNG, white card, blue button), so every email from
// ProfixBook looks like it came from the same place.
function emailShell(o: { heading: string; intro: string; quote: string; href: string; cta: string; footer: string }): string {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f1f5f9; padding:32px 16px; font-family:'Segoe UI', Arial, sans-serif;">
  <tr><td align="center">
    <table role="presentation" width="480" cellpadding="0" cellspacing="0" style="background:#ffffff; border-radius:12px; overflow:hidden;">
      <tr><td style="background:#0b1220; padding:28px 32px;">
        <table role="presentation" cellpadding="0" cellspacing="0"><tr>
          <td style="width:34px; height:34px; vertical-align:middle;"><img src="https://www.profixbook.com/email-logo.png" width="34" height="34" alt="" style="display:block; border:0; border-radius:8px;"></td>
          <td style="padding-left:10px;"><span style="color:#ffffff; font-size:17px; font-weight:700; letter-spacing:-0.01em;">ProfixBook</span></td>
        </tr></table>
      </td></tr>
      <tr><td style="padding:36px 32px 8px;">
        <h1 style="margin:0 0 12px; font-size:20px; font-weight:700; color:#0f172a;">${o.heading}</h1>
        <p style="margin:0 0 16px; font-size:14px; line-height:1.6; color:#475569;">${o.intro}</p>
        ${o.quote}
      </td></tr>
      <tr><td style="padding:0 32px 28px;">
        <table role="presentation" cellpadding="0" cellspacing="0"><tr><td style="background:#2563eb; border-radius:8px;">
          <a href="${o.href}" style="display:inline-block; padding:12px 28px; font-size:14px; font-weight:600; color:#ffffff; text-decoration:none;">${o.cta}</a>
        </td></tr></table>
      </td></tr>
      <tr><td style="padding:20px 32px; border-top:1px solid #f1f5f9;">
        <p style="margin:0; font-size:12px; color:#94a3b8;">${o.footer}</p>
      </td></tr>
    </table>
  </td></tr>
</table>`;
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
}
function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
}
