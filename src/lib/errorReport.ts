// Tells the platform owner when the app breaks on someone's device.
//
// Reports go to log_app_error() (migration 0075), which groups them, and then
// the error-notify edge function emails the platform owner. Both are best
// effort: reporting must never get in the way of the person using the app.
//
// Nothing a customer typed is sent: messages and addresses are stripped of
// emails, ids and long numbers first.
import { supabase } from './supabase';

export type ErrorKind = 'crash' | 'script' | 'server';
interface Report { p_kind: ErrorKind; p_message: string; p_stack: string | null; p_page: string; p_version: string; p_device: string }

const WAITING_KEY = 'pfb-errors-waiting';
const MAX_PER_VISIT = 15;
const seen = new Set<string>();

// Not faults: no internet, a tab closed mid-request, and noise from browser
// extensions or the browser itself.
const IGNORE = /failed to fetch|networkerror|load failed|network request failed|aborterror|aborted|resizeobserver|^script error\.?$|extension:\/\//i;

export function scrub(text: string): string {
  return text
    .replace(/[^\s@"'(]+@[^\s@"')]+\.[a-z]{2,}/gi, '[email]')
    .replace(/[0-9a-f]{8}-[0-9a-f-]{27}/gi, '[id]')
    .replace(/\b[0-9a-f]{32,}\b/gi, '[id]')
    .replace(/\d[\d,\s-]{5,}\d/g, '[number]');
}

// The route only: no query string, and ids and share links become ":id".
export function pageOf(path: string): string {
  return path.split(/[?#]/)[0].split('/').map((part, i) =>
    i > 1 && (/\d/.test(part) || part.length > 24) ? ':id' : part).join('/') || '/';
}

// A script tag's hashed name says which release the person is on.
function version(): string {
  const src = document.querySelector<HTMLScriptElement>('script[src*="/static/js/main."]')?.src ?? '';
  return src.match(/main\.([0-9a-f]+)/)?.[1] ?? 'dev';
}

function device(): string {
  const ua = navigator.userAgent;
  const os = /iPhone|iPad|iPod/.test(ua) ? 'iPhone or iPad' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows'
    : /Mac/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : 'Other';
  const browser = ua.match(/(Edg|OPR|SamsungBrowser|Firefox|CriOS|Chrome|Version)\/(\d+)/);
  const name: Record<string, string> = { Edg: 'Edge', OPR: 'Opera', SamsungBrowser: 'Samsung Internet', CriOS: 'Chrome', Version: 'Safari' };
  return `${os}${browser ? `, ${name[browser[1]] ?? browser[1]} ${browser[2]}` : ''}, ${window.innerWidth}px wide`;
}

function readWaiting(): Report[] {
  try { return JSON.parse(localStorage.getItem(WAITING_KEY) ?? '[]'); } catch { return []; }
}
function keepForLater(r: Report) {
  try { localStorage.setItem(WAITING_KEY, JSON.stringify([...readWaiting(), r].slice(-10))); } catch { /* storage full */ }
}

async function send(r: Report): Promise<void> {
  if (!navigator.onLine) { keepForLater(r); return; }
  try {
    const { data, error } = await supabase.rpc('log_app_error', r);
    if (error) { if (IGNORE.test(error.message)) keepForLater(r); return; }
    if (data === true) await supabase.functions.invoke('error-notify', { body: {} });
  } catch { /* never let reporting cause a second error */ }
}

export function reportError(kind: ErrorKind, error: unknown): void {
  if (process.env.NODE_ENV !== 'production' && process.env.NODE_ENV !== 'test') return;
  const e = error as { message?: string; stack?: string; name?: string } | null;
  const raw = String(e?.message ?? error ?? '').trim();
  if (!raw || IGNORE.test(raw) || IGNORE.test(e?.name ?? '') || IGNORE.test(e?.stack?.split('\n').slice(0, 4).join('\n') ?? '')) return;
  const page = pageOf(window.location.pathname);
  const message = scrub(raw).slice(0, 500);
  const key = `${kind}|${message}|${page}`;
  if (seen.has(key) || seen.size >= MAX_PER_VISIT) return; // a loop must not flood anyone
  seen.add(key);
  void send({
    p_kind: kind, p_message: message, p_page: page, p_version: version(), p_device: device(),
    p_stack: e?.stack ? scrub(e.stack).slice(0, 4000) : null,
  });
}

// P0001 is the engine refusing something in plain words, 23xxx a duplicate or
// a row still in use, and PGRST1/3 a lapsed sign-in. The rest are our faults.
export function reportServerError(error: { message: string; code?: string }): void {
  const code = error.code ?? '';
  if (!code || code === 'P0001' || code.startsWith('23') || /^PGRST[13]/.test(code)) return;
  reportError('server', { message: `${code}: ${error.message}` });
}

// A new release removes the old page files. A tab left open from before then
// can't load the next page until it reloads.
export const isStaleRelease = (error: unknown) =>
  /loading (css )?chunk .* failed|chunkloaderror|dynamically imported module/i.test(
    `${(error as Error)?.name ?? ''} ${(error as Error)?.message ?? error}`);

export function startErrorReports(): void {
  window.addEventListener('error', ev => { if (ev.error || ev.message) reportError('script', ev.error ?? { message: ev.message }); });
  window.addEventListener('unhandledrejection', ev => { if (!isStaleRelease(ev.reason)) reportError('script', ev.reason); });
  const sendWaiting = () => {
    const list = readWaiting();
    if (!list.length || !navigator.onLine) return;
    try { localStorage.removeItem(WAITING_KEY); } catch { return; }
    list.forEach(r => void send(r));
  };
  window.addEventListener('online', sendWaiting);
  sendWaiting();
}
