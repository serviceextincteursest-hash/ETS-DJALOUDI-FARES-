import { lazy, type ComponentType, type LazyExoticComponent } from 'react';

const RELOAD_STORAGE_KEY = 'see_chunk_reload_state_v2';

export function isDynamicImportError(err: unknown): boolean {
  const msg = String(
    err instanceof Error ? err.message : (err as { message?: unknown })?.message ?? err ?? ''
  ).toLowerCase();
  return (
    msg.includes('dynamically imported module') ||
    msg.includes('importing a module script failed') ||
    msg.includes('importing binding name') ||
    msg.includes('error loading dynamically imported module') ||
    msg.includes('failed to fetch') ||
    msg.includes('load failed') ||
    msg.includes('networkerror') ||
    msg.includes('chunkloaderror') ||
    msg.includes('loading chunk') ||
    msg.includes('mime type')
  );
}

export async function clearBrowserCachesBeforeReload(): Promise<void> {
  if (typeof window === 'undefined') return;
  const tasks: Promise<unknown>[] = [];
  try {
    if ('serviceWorker' in navigator) {
      tasks.push(
        navigator.serviceWorker
          .getRegistrations()
          .then((regs) => Promise.all(regs.map((r) => r.unregister().catch(() => {}))))
          .catch(() => {})
      );
    }
    if ('caches' in window) {
      tasks.push(
        caches
          .keys()
          .then((keys) => Promise.all(keys.map((k) => caches.delete(k).catch(() => {}))))
          .catch(() => {})
      );
    }
  } catch {
    // Ignore cache clear failure
  }
  if (tasks.length === 0) return;
  await Promise.race([
    Promise.allSettled(tasks),
    new Promise<void>((resolve) => window.setTimeout(resolve, 350)),
  ]);
}

export function isEmbeddedIframe(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

export function performCacheBustedReload(force = false): boolean {
  if (typeof window === 'undefined') return false;
  const embedded = isEmbeddedIframe();
  if (!force && embedded) {
    return false;
  }
  if (!force && typeof navigator !== 'undefined' && navigator.onLine === false) {
    return false;
  }
  const now = Date.now();
  if (!force) {
    try {
      const raw = sessionStorage.getItem(RELOAD_STORAGE_KEY);
      const state = raw ? (JSON.parse(raw) as { count: number; ts: number }) : { count: 0, ts: now };
      const freshState = now - state.ts > 45_000 ? { count: 0, ts: now } : state;
      if (freshState.count >= 2) {
        return false;
      }
      freshState.count += 1;
      freshState.ts = now;
      sessionStorage.setItem(RELOAD_STORAGE_KEY, JSON.stringify(freshState));
    } catch {
      // Proceed with reload if sessionStorage fails
    }
  }

  void clearBrowserCachesBeforeReload().finally(() => {
    if (embedded) {
      window.location.reload();
      return;
    }

    try {
      const url = new URL(window.location.href);
      url.searchParams.set('_r', String(Date.now()));
      window.location.replace(url.toString());
    } catch {
      window.location.reload();
    }
  });
  return true;
}

export function clearChunkReloadCounter(): void {
  try {
    sessionStorage.removeItem(RELOAD_STORAGE_KEY);
    sessionStorage.removeItem('see_chunk_reload_at');
  } catch {
    // Ignore storage error
  }
}

export function retryDynamicImport<T>(
  loader: () => Promise<T>,
  retries = 3
): Promise<T> {
  return loader().catch(async (err) => {
    if (retries > 0) {
      // Wait for cellular reconnection if offline before retrying
      if (typeof navigator !== 'undefined' && navigator.onLine === false && typeof window !== 'undefined') {
        await new Promise<void>((resolve) => {
          const timer = window.setTimeout(() => {
            window.removeEventListener('online', onOnline);
            resolve();
          }, 4000);
          const onOnline = () => {
            window.clearTimeout(timer);
            window.removeEventListener('online', onOnline);
            resolve();
          };
          window.addEventListener('online', onOnline, { once: true });
        });
      } else {
        const delayMs = retries === 3 ? 450 : retries === 2 ? 1100 : 2200;
        await new Promise<void>((r) => window.setTimeout(r, delayMs));
      }
      return retryDynamicImport(loader, retries - 1);
    }

    if (typeof window !== 'undefined' && !isEmbeddedIframe() && isDynamicImportError(err)) {
      const triggered = performCacheBustedReload(false);
      if (triggered) {
        // Give navigation a brief window, then reject cleanly so ErrorBoundary shows recovery UI if blocked
        await new Promise<void>((r) => window.setTimeout(r, 2500));
      }
    }
    throw err;
  });
}

export function lazyWithRetry<T extends ComponentType<any>>(
  loader: () => Promise<{ default: T }>
): LazyExoticComponent<T> {
  return lazy(() => retryDynamicImport(loader));
}
