import React from 'react';
import { RefreshCcw, TriangleAlert } from 'lucide-react';
import { stopBoot } from '../lib/boot';
import { isStaleRelease, reportError } from '../lib/errorReport';

const RELOADED_KEY = 'pfb-reloaded-for-release';

// Without this, one broken page leaves a blank white screen. `resetKey` is the
// address: moving to another page clears the error.
export default class ErrorBoundary extends React.Component<
  { children: React.ReactNode; resetKey?: string; full?: boolean }, { error: Error | null }> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) { return { error }; }

  componentDidCatch(error: Error) {
    if (isStaleRelease(error) && navigator.onLine) {
      // One automatic reload picks up the new release; a second failure
      // within a minute is a real fault, so it shows the message instead.
      const last = Number(sessionStorage.getItem(RELOADED_KEY) ?? 0);
      if (Date.now() - last > 60_000) {
        sessionStorage.setItem(RELOADED_KEY, String(Date.now()));
        window.location.reload();
        return;
      }
    }
    stopBoot();
    reportError('crash', error);
  }

  componentDidUpdate(prev: { resetKey?: string }) {
    if (this.state.error && prev.resetKey !== this.props.resetKey) this.setState({ error: null });
  }

  render() {
    if (!this.state.error) return this.props.children;
    const offline = !navigator.onLine;
    return (
      <div role="alert" className={`page-crash${this.props.full ? ' is-full' : ''}`}>
        <TriangleAlert size={30} aria-hidden="true" />
        <h1>{offline ? 'This page needs internet to open' : 'This page stopped working'}</h1>
        <p>{offline
          ? 'It was not opened on this device before the connection dropped. Try again when you are back online.'
          : 'Reload to carry on. If it happens again, tell us from Help and support.'}</p>
        <button type="button" className="btn-primary" onClick={() => window.location.reload()}>
          <RefreshCcw size={16} aria-hidden="true" /> Reload
        </button>
      </div>
    );
  }
}
