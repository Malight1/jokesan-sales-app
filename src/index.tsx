import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import reportWebVitals from './reportWebVitals';
import * as serviceWorkerRegistration from './serviceWorkerRegistration';
import ErrorBoundary from './components/ErrorBoundary';
import { startErrorReports } from './lib/errorReport';

// iPhones and iPads zoom the page in by themselves when a small text box is
// tapped. This stops that; pinching to zoom still works on iOS.
if (/iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)) {
  document.querySelector('meta[name="viewport"]')?.setAttribute('content', 'width=device-width, initial-scale=1, maximum-scale=1');
}

startErrorReports();

const root = ReactDOM.createRoot(
  document.getElementById('root') as HTMLElement
);
root.render(
  <React.StrictMode>
    <ErrorBoundary full>
      <App />
    </ErrorBoundary>
  </React.StrictMode>
);

// If you want to start measuring performance in your app, pass a function
// to log results (for example: reportWebVitals(console.log))
// or send to an analytics endpoint. Learn more: https://bit.ly/CRA-vitals
reportWebVitals();

// Enables "install to home screen" + instant repeat loads. Cross-origin
// API calls (Supabase, Paystack) are untouched — see service-worker.js.
serviceWorkerRegistration.register();
