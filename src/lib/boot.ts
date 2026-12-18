// The opening screen: the ProfixBook mark building itself, then, after a
// sign-in, a welcome. It lives in public/index.html so it is on screen before
// the app has downloaded; this only decides when it goes and what it says.
//
// Anything that isn't ready to show its own page holds it open (BootHold).
// When nobody holds it any more it leaves and the app comes in.
const el = () => document.getElementById('boot');
const BUILD = 950;   // the mark finishing its animation
const DELAY = 180;   // don't put it back for something nearly instant

let holds = 0;
let keepUntil = 0;
let timer = 0;

const now = () => performance.now();

function write(selector: string, text: string) {
  const line = el()?.querySelector<HTMLElement>(selector);
  if (!line || line.textContent === text) return;
  line.textContent = text;
  line.classList.remove('is-new');
  void line.offsetWidth; // start the animation again for the new words
  if (text) line.classList.add('is-new');
}
export function say(title = '', line = '') { write('.b-title', title); write('.b-line', line); }

function show() {
  const b = el();
  if (!b || !b.hidden) return;
  b.hidden = false;
  b.classList.remove('is-out');
  b.classList.add('is-in');
}

function leave() {
  const b = el();
  if (!b || b.hidden || b.classList.contains('is-out')) return;
  const root = document.documentElement;
  b.classList.add('is-out');
  root.classList.add('boot-left');
  window.setTimeout(() => { if (!holds) { b.hidden = true; say(); } }, 260);
  window.setTimeout(() => root.classList.remove('boot-left'), 900);
}

function settle() {
  window.clearTimeout(timer);
  // A moment's grace: one page letting go as the next takes hold is not a gap.
  timer = window.setTimeout(() => { if (!holds) leave(); }, Math.max(50, keepUntil - now()));
}

/** Keep the opening screen up. Returns the function that lets go. */
export function hold({ atOnce = false, atLeast = 0 }: { atOnce?: boolean; atLeast?: number } = {}): () => void {
  holds += 1;
  window.clearTimeout(timer);
  const b = el();
  if (b?.classList.contains('is-out') || b?.hidden) {
    if (atOnce) { b.classList.remove('is-out'); show(); }
    else timer = window.setTimeout(show, DELAY);
  }
  if (atLeast) keepUntil = Math.max(keepUntil, now() + atLeast);
  let held = true;
  return () => { if (held) { held = false; holds -= 1; settle(); } };
}

/** The app has drawn its first page. `inApp` lets the mark finish building. */
export function appStarted(inApp: boolean) {
  if (inApp) keepUntil = Math.max(keepUntil, BUILD);
  if (!holds) settle();
}

/** Something went wrong: get out of the way so the message can be read. */
export function stopBoot() { holds = 0; keepUntil = 0; leave(); }
