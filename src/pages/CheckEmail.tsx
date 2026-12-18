import React, { useEffect, useState } from 'react';
import { Link, Navigate, useLocation } from 'react-router-dom';
import { MailCheck } from 'lucide-react';
import { useAuth } from '../lib/AuthContext';
import { supabase } from '../lib/supabase';
import { Busy } from '../components/Skeleton';
import './Login.scss';

// Where Create Account and Forgot password land: a page of its own, so on a
// phone nobody is left looking at the form they just filled in.
export interface CheckEmailState { email: string; kind: 'signup' | 'reset' }

const INBOX: [RegExp, string, string][] = [
  [/@(gmail|googlemail)\./i, 'Gmail', 'https://mail.google.com/'],
  [/@(yahoo|ymail|rocketmail)\./i, 'Yahoo Mail', 'https://mail.yahoo.com/'],
  [/@(outlook|hotmail|live|msn)\./i, 'Outlook', 'https://outlook.live.com/mail/'],
  [/@(icloud|me|mac)\.com$/i, 'iCloud Mail', 'https://www.icloud.com/mail/'],
];
const WAIT = 60; // seconds before another can be asked for

export default function CheckEmail() {
  const state = useLocation().state as CheckEmailState | null;
  const { session } = useAuth();
  const [left, setLeft] = useState(WAIT);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => { window.scrollTo(0, 0); }, []);
  useEffect(() => {
    if (left <= 0) return;
    const t = window.setTimeout(() => setLeft(left - 1), 1000);
    return () => window.clearTimeout(t);
  }, [left]);

  // They pressed the link in another tab: go straight in from here too.
  if (session || !state?.email) return <Navigate to="/login" replace />;
  const { email, kind } = state;
  const signup = kind === 'signup';
  const inbox = INBOX.find(([re]) => re.test(email));

  const again = async () => {
    setBusy(true); setMessage(null);
    const { error } = signup
      ? await supabase.auth.resend({ type: 'signup', email })
      : await supabase.auth.resetPasswordForEmail(email, { redirectTo: `${window.location.origin}/reset-password` });
    setBusy(false);
    if (error) {
      setMessage({ ok: false, text: /rate|too many|security purposes/i.test(error.message) ? 'Too many tries. Wait a few minutes, then ask again.'
        : /fetch|network/i.test(error.message) ? "We couldn't reach ProfixBook. Check your internet and try again."
        : "We couldn't send it just now. Try again in a few minutes." });
      return;
    }
    setLeft(WAIT);
    setMessage({ ok: true, text: 'Sent again. Use the newest email, the older link stops working.' });
  };

  return (
    <div className="auth-screen">
      <main className="auth-card is-entering mail-card">
        <span className="mail-icon"><MailCheck size={30} aria-hidden="true" /></span>
        <h1>Check your email</h1>
        <p className="mail-to">We sent a link to <strong>{email}</strong></p>

        <ol className="mail-steps">
          <li>Open the email from ProfixBook. It can take a minute or two to arrive.</li>
          <li>{signup ? 'Tap the link to confirm your email and open your account.' : 'Tap the link and choose a new password.'}</li>
          <li>Can't find it? Look in spam or promotions.</li>
        </ol>

        {message && <div className={`auth-alert ${message.ok ? 'success' : 'error'}`} role="status">{message.text}</div>}

        {inbox && <a className="btn-primary auth-submit" href={inbox[2]} target="_blank" rel="noreferrer">Open {inbox[1]}</a>}
        <button type="button" className="btn-secondary auth-submit" onClick={again} disabled={busy || left > 0}>
          {busy ? <><Busy /> Sending</> : left > 0 ? `Send it again in ${left}s` : 'Send it again'}
        </button>

        <p className="auth-foot">
          {signup && <>Already confirmed, or already have an account? <Link to="/login">Sign in</Link><br /></>}
          Wrong email? <Link to={signup ? '/login?signup=1' : '/login'}>{signup ? 'Start again' : 'Go back'}</Link>
        </p>
      </main>
    </div>
  );
}
