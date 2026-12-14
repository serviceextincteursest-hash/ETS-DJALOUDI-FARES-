import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import './index.css';
import { isEmbeddedIframe, performCacheBustedReload } from './lib/lazyWithRetry';

const isPreviewHost =
  typeof window !== 'undefined' &&
  (import.meta.env.DEV ||
    window.location.hostname.endsWith('.run.app') ||
    window.location.hostname === 'localhost' ||
    window.location.hostname === '127.0.0.1');

if (isPreviewHost) {
  try {
    if ('serviceWorker' in navigator && navigator.serviceWorker) {
      navigator.serviceWorker
        .getRegistrations()
        .then((registrations) => {
          for (const reg of registrations) {
            reg.unregister().catch(() => {});
          }
        })
        .catch(() => {});
    }

    if ('caches' in window && window.caches) {
      caches
        .keys()
        .then((keys) => {
          for (const key of keys) {
            if (key.includes('workbox') || key.includes('precache') || key.includes('vite')) {
              caches.delete(key).catch(() => {});
            }
          }
        })
        .catch(() => {});
    }
  } catch {
    // Ignore storage/serviceWorker security errors in restricted third-party iframes
  }
}

try {
  const currentUrl = new URL(window.location.href);
  if (currentUrl.searchParams.has('_r')) {
    currentUrl.searchParams.delete('_r');
    window.history.replaceState(null, '', currentUrl.pathname + currentUrl.search + currentUrl.hash);
  }
} catch {
  // Ignore URL cleanup errors
}

if (typeof window !== 'undefined') {
  window.addEventListener('vite:preloadError', (event) => {
    if (!isEmbeddedIframe()) {
      event.preventDefault();
      performCacheBustedReload(false);
    }
  });
}

interface ErrorBoundaryState {
  hasError: boolean;
}

class RootErrorBoundary extends React.Component<{ children: React.ReactNode }, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(error: Error, errorInfo: React.ErrorInfo) {
    console.error('Root render error:', error, errorInfo?.componentStack);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="see-error-boundary">
          <div dir="ltr" className="text-center leading-tight">
            <p className="text-base font-extrabold">ETS DJALOUDI FARES</p>
            <p className="text-xs opacity-70">service extincteurs est</p>
            <p className="text-[11px] opacity-55">safety dz</p>
          </div>
          <p className="text-sm opacity-80">حدث خطأ غير متوقع في العرض. يرجى إعادة تحميل الصفحة.</p>
          <button
            type="button"
            onClick={() => performCacheBustedReload(true)}
            className="rounded-xl bg-red-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-red-700"
          >
            إعادة التحميل
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

const rootEl = document.getElementById('root');
if (rootEl) {
  try {
    createRoot(rootEl).render(
      <RootErrorBoundary>
        <App />
      </RootErrorBoundary>
    );
  } catch (mountErr) {
    console.error('Root mount error:', mountErr);
    rootEl.innerHTML =
      '<div class="see-error-boundary">' +
      '<div dir="ltr" style="line-height:1.35"><div style="font-weight:800;font-size:1.15rem">ETS DJALOUDI FARES</div><div style="font-size:0.78rem;opacity:0.72">service extincteurs est</div></div>' +
      '<p style="margin:0;font-size:13px;max-width:340px;opacity:0.85">حدث خطأ غير متوقع في العرض. يرجى إعادة تحميل الصفحة.</p>' +
      '<button type="button" onclick="window.__SEE_RETRY_LOAD__ ? window.__SEE_RETRY_LOAD__(true) : location.reload()">إعادة التحميل</button>' +
      '</div>';
  }
}

