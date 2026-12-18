// ============================================================
// ProfixBook: emails the platform owner when the app breaks (Resend)
//
// Deploy from the Supabase dashboard (Edge Functions, New function, name it
// exactly "error-notify", paste this) or with the CLI:
//   supabase functions deploy error-notify
//
// Uses the same secrets as ticket-notify: RESEND_API_KEY, and optionally
// RESEND_FROM and APP_URL. Without the key it does nothing, and the errors
// still show under Platform > App errors.
//
// Anyone using the app can trigger it, signed in or not, but the caller
// sends nothing that ends up in the email. It only asks "is there anything
// new?", and claim_app_errors() (migration 0075) hands each new error out
// once, with at least 15 minutes between emails.
// ============================================================
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

interface Claimed { id: string; message: string; page: string | null; times: number; businesses: string[] }

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);

  try {
    const resendKey = Deno.env.get('RESEND_API_KEY');
    if (!resendKey) return json({ success: true, skipped: 'RESEND_API_KEY not set' });

    const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
    const { data, error } = await admin.rpc('claim_app_errors');
    if (error) throw new Error(error.message);
    const found = (data ?? []) as Claimed[];
    if (found.length === 0) return json({ success: true, sent: 0 });

    const from = Deno.env.get('RESEND_FROM') || 'ProfixBook Support <info@profixbook.com>';
    const appUrl = (Deno.env.get('APP_URL') || 'https://www.profixbook.com').replace(/\/$/, '');

    const rows = found.slice(0, 8).map(e => `<tr><td style="padding:12px 0; border-top:1px solid #e2e8f0; font-size:14px; line-height:1.55; color:#334155;">
        <strong style="color:#0f172a;">${escapeHtml(e.message.slice(0, 200))}</strong><br>
        Page ${escapeHtml(e.page || '/')}, ${e.times} ${e.times === 1 ? 'time' : 'times'}${e.businesses.length ? `, ${escapeHtml(e.businesses.slice(0, 3).join(', '))}` : ''}
      </td></tr>`).join('');
    const more = found.length > 8 ? `<p style="font-size:13px; color:#64748b;">and ${found.length - 8} more</p>` : '';
    const html = emailShell({
      heading: found.length === 1 ? 'Something broke in the app' : `${found.length} things broke in the app`,
      intro: 'Someone using ProfixBook just ran into this:',
      quote: `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 24px;">${rows}</table>${more}`,
      href: `${appUrl}/platform/errors`,
      cta: 'See the details',
      footer: 'Sent to ProfixBook platform admins, at most every 15 minutes.',
    });

    const { data: admins } = await admin.from('platform_admins').select('user_id');
    let sent = 0;
    for (const row of admins ?? []) {
      const { data: u } = await admin.auth.admin.getUserById(row.user_id);
      const email = u?.user?.email;
      if (!email) continue;
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${resendKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ from, to: email, subject: `ProfixBook error: ${found[0].message.replace(/\s+/g, ' ').slice(0, 90)}`, html }),
      });
      if (res.ok) sent++;
      else console.error('Resend refused the email', res.status);
    }
    return json({ success: true, sent });
  } catch (e) {
    console.error(e);
    return json({ error: 'Could not send the alert' }, 500);
  }
});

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
