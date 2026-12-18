import { useEffect, useRef, useState } from 'react';
import { flushQueue, Sent, subscribeQueue, waitingOnDevice } from '../lib/offlineQueue';
import { useAuth } from '../lib/AuthContext';
import { useToast } from '../lib/ToastContext';

const RETRY_EVERY = 15_000;
const naira = (n: number) => '\u20a6' + Number(n || 0).toLocaleString('en-NG', { maximumFractionDigits: 2 });
const when = (iso: string) => {
  const d = new Date(iso);
  const time = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  return d.toDateString() === new Date().toDateString() ? `at ${time}` : `on ${d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })} at ${time}`;
};

const OFFLINE_SENT = 'pfb-offline-sent';
/** Run when offline sales have just gone in, so lists and stock can catch up. */
export function useOfflineSent(run: () => void) {
  const latest = useRef(run);
  latest.current = run;
  useEffect(() => {
    const go = () => latest.current();
    window.addEventListener(OFFLINE_SENT, go);
    return () => window.removeEventListener(OFFLINE_SENT, go);
  }, []);
}

/** Ask for another try this second. It is already trying by itself. */
export const sendNow = () => window.dispatchEvent(new Event('pfb-send-now'));

export function sentMessage(s: Sent): string {
  const what = `${naira(s.amount)} ${s.kind === 'sale' ? 'sale made' : 'payment taken'} by ${s.seller || 'a colleague'} ${when(s.made_at)}`;
  return s.status === 'review' ? `${what} was sent. The owner needs to check it.` : `${what} has been sent.`;
}

// Sits above every page, the sign-in page included, so offline sales go out
// the moment there is a connection. Nobody has to press anything, and it does
// not matter who is signed in.
export default function OfflineSender() {
  const toast = useToast();
  const { tenant } = useAuth();
  const [waiting, setWaiting] = useState(waitingOnDevice);
  useEffect(() => subscribeQueue(() => setWaiting(waitingOnDevice())), []);

  const now = useRef({ toast, tenantId: tenant?.id ?? null });
  now.current = { toast, tenantId: tenant?.id ?? null };

  const any = waiting > 0;
  useEffect(() => {
    if (!any) return;
    let stopped = false;
    const send = async () => {
      if (!navigator.onLine) return;
      const sent = await flushQueue().catch(() => [] as Sent[]);
      if (!sent.length) return;
      window.dispatchEvent(new Event(OFFLINE_SENT));
      const { toast: t, tenantId } = now.current;
      // Names and amounts only for people in that business.
      const ours = sent.filter(s => tenantId && s.tenantId === tenantId);
      if (ours.length && ours.length <= 3) ours.forEach(s => (s.status === 'review' ? t.info : t.success)(sentMessage(s)));
      else if (ours.length) {
        const check = ours.filter(s => s.status === 'review').length;
        t.success(`${ours.length} offline sales, ${naira(ours.reduce((n, s) => n + Number(s.amount), 0))} in all, have been sent.${check ? ` The owner needs to check ${check}.` : ''}`);
      } else if (!tenantId) t.success(sent.length === 1 ? 'An offline sale from this device has been sent.' : `${sent.length} offline sales from this device have been sent.`);
    };
    void send();
    const timer = window.setInterval(() => { if (!stopped) void send(); }, RETRY_EVERY);
    const onShow = () => { if (document.visibilityState === 'visible') void send(); };
    window.addEventListener('online', send);
    window.addEventListener('pfb-send-now', send);
    document.addEventListener('visibilitychange', onShow);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      window.removeEventListener('online', send);
      window.removeEventListener('pfb-send-now', send);
      document.removeEventListener('visibilitychange', onShow);
    };
  }, [any]);
  return null;
}
