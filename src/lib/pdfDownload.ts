import { useEffect, useState } from 'react';
import { apiFetch, getStoredToken } from './api';

let cachedTicket: string | null = null;
let cachedTicketExpiresAt = 0;
let inFlightTicketPromise: Promise<string | null> | null = null;
let renewTimerId: number | null = null;
const ticketListeners = new Set<() => void>();

export function isEmbeddedPreviewFrame(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

function notifyTicketListeners(): void {
  for (const listener of ticketListeners) {
    try {
      listener();
    } catch {
      // Ignore subscriber callback errors
    }
  }
}

function scheduleTicketRenewal(ttlMs: number): void {
  if (typeof window === 'undefined') return;
  if (renewTimerId !== null) {
    window.clearTimeout(renewTimerId);
    renewTimerId = null;
  }
  const renewDelayMs = Math.max(30_000, ttlMs - 90_000);
  renewTimerId = window.setTimeout(() => {
    renewTimerId = null;
    if (ticketListeners.size > 0 || cachedTicket !== null) {
      void prefetchAdminPdfTicket(true);
    }
  }, renewDelayMs);
}

export function sanitizePdfFilename(
  rawName: string | null | undefined,
  fallback = 'document.pdf'
): string {
  const cleaned = String(rawName || fallback)
    .replace(/[\/\\:*?"<>|\r\n\t\x00-\x1f]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 140);
  const nonEmpty = cleaned || fallback;
  return nonEmpty.toLowerCase().endsWith('.pdf') ? nonEmpty : `${nonEmpty}.pdf`;
}

export function sanitizeDownloadFilename(
  rawName: string | null | undefined,
  fallback = 'document.pdf'
): string {
  const cleaned = String(rawName || fallback)
    .replace(/[\/\\:*?"<>|\r\n\t\x00-\x1f]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 140);
  return cleaned || fallback;
}

export function getCachedAdminPdfTicket(): string | null {
  if (!cachedTicket) return null;
  const remainingMs = cachedTicketExpiresAt - Date.now();
  if (remainingMs <= 15_000) {
    cachedTicket = null;
    cachedTicketExpiresAt = 0;
    notifyTicketListeners();
    return null;
  }
  if (remainingMs < 180_000) {
    void prefetchAdminPdfTicket(true);
  }
  return cachedTicket;
}

export async function prefetchAdminPdfTicket(force = false): Promise<string | null> {
  if (!force) {
    const existing = getCachedAdminPdfTicket();
    if (existing) return existing;
  }
  if (inFlightTicketPromise) return inFlightTicketPromise;

  inFlightTicketPromise = apiFetch<{ ticket?: string; expiresInMs?: number }>(
    '/api/admin/pdf-ticket',
    { timeoutMs: 8000 }
  )
    .then((res) => {
      if (typeof res?.ticket === 'string' && res.ticket.trim().length > 0) {
        const ttl =
          typeof res.expiresInMs === 'number' && res.expiresInMs > 30_000
            ? res.expiresInMs
            : 15 * 60 * 1000;
        cachedTicket = res.ticket.trim();
        cachedTicketExpiresAt = Date.now() + ttl;
        scheduleTicketRenewal(ttl);
        notifyTicketListeners();
        return cachedTicket;
      }
      return null;
    })
    .catch(() => null)
    .finally(() => {
      inFlightTicketPromise = null;
    });

  return inFlightTicketPromise;
}

export function useAdminPdfTicket(): string | null {
  const [ticket, setTicket] = useState<string | null>(() => getCachedAdminPdfTicket());

  useEffect(() => {
    const sync = () => {
      setTicket(getCachedAdminPdfTicket());
    };
    const refreshIfStale = () => {
      if (!cachedTicket || cachedTicketExpiresAt - Date.now() < 300_000) {
        void prefetchAdminPdfTicket(true);
      }
    };
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        refreshIfStale();
      }
    };
    ticketListeners.add(sync);
    sync();
    if (!getCachedAdminPdfTicket()) {
      void prefetchAdminPdfTicket();
    }
    window.addEventListener('focus', refreshIfStale);
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      ticketListeners.delete(sync);
      window.removeEventListener('focus', refreshIfStale);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, []);

  return ticket;
}

export function buildAdminPdfUrlForTicket(
  ticket: string | null | undefined,
  apiPdfPath: string,
  options?: { download?: boolean; withoutStamp?: boolean }
): string | null {
  const cleanTicket = typeof ticket === 'string' ? ticket.trim() : '';
  if (!cleanTicket) return null;
  const params = new URLSearchParams();
  if (options?.download) params.set('download', '1');
  if (options?.withoutStamp) params.set('withoutStamp', '1');
  params.set('dt', cleanTicket);
  return `${apiPdfPath}?${params.toString()}`;
}

export function buildAdminPdfUrlWithTicket(
  apiPdfPath: string,
  options?: { download?: boolean; withoutStamp?: boolean }
): string | null {
  return buildAdminPdfUrlForTicket(getCachedAdminPdfTicket(), apiPdfPath, options);
}

export function openUrlInPrintTab(href: string): void {
  const a = document.createElement('a');
  a.href = href;
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  a.style.position = 'fixed';
  a.style.left = '-9999px';
  a.style.top = '-9999px';
  a.style.width = '1px';
  a.style.height = '1px';
  a.style.opacity = '0';
  a.setAttribute('aria-hidden', 'true');
  document.body.appendChild(a);
  try {
    a.click();
  } finally {
    window.setTimeout(() => {
      try {
        a.remove();
      } catch {
        // Ignore removal errors
      }
    }, 15_000);
  }
}

function triggerBlobDownload(blob: Blob, filename: string): void {
  const safeName = sanitizeDownloadFilename(filename, 'document.pdf');
  const blobUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = blobUrl;
  a.download = safeName;
  a.rel = 'noopener';
  a.style.display = 'none';
  a.setAttribute('aria-hidden', 'true');
  document.body.appendChild(a);

  try {
    a.click();
  } finally {
    window.setTimeout(() => {
      try {
        a.remove();
      } catch {
        // Ignore removal errors
      }
      try {
        URL.revokeObjectURL(blobUrl);
      } catch {
        // Ignore revoke errors
      }
    }, 60_000);
  }
}

function isValidPdfBytes(bytes: Uint8Array): boolean {
  if (bytes.length < 512) return false;
  return (
    bytes[0] === 0x25 && // %
    bytes[1] === 0x50 && // P
    bytes[2] === 0x44 && // D
    bytes[3] === 0x46 && // F
    bytes[4] === 0x2d // -
  );
}

/**
 * Universal robust PDF downloader that fetches authenticated bytes into a Blob
 * and triggers client-side local download. Completely bypasses Safari/iOS third-party cookie
 * restrictions and cross-origin iframe navigation blocks ("Action required to load your app").
 */
export async function downloadAdminPdf(params: {
  apiPdfPath: string;
  displayFilename: string | null | undefined;
  fallbackFilename?: string;
}): Promise<void> {
  const safeName = sanitizePdfFilename(params.displayFilename, params.fallbackFilename || 'document.pdf');
  const token = getStoredToken();
  const sep = params.apiPdfPath.includes('?') ? '&' : '?';
  const targetUrl = `${params.apiPdfPath}${sep}download=1`;

  const res = await fetch(targetUrl, {
    method: 'GET',
    credentials: 'include',
    cache: 'no-store',
    headers: {
      'X-Requested-With': 'SEE-Client',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
  });

  if (!res.ok) {
    const errData = await res.json().catch(() => ({}));
    const err = new Error(errData.messageAr || 'تعذر تحميل ملف PDF.') as Error & {
      messageAr?: string;
      messageFr?: string;
    };
    err.messageAr = errData.messageAr || 'تعذر تحميل ملف PDF.';
    err.messageFr = errData.messageFr || 'Impossible de télécharger le fichier PDF.';
    throw err;
  }

  const buffer = await res.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  if (!isValidPdfBytes(bytes)) {
    const err = new Error('ملف PDF المستلم غير صالح.') as Error & {
      messageAr?: string;
      messageFr?: string;
    };
    err.messageAr = 'ملف PDF المستلم غير صالح أو تالف.';
    err.messageFr = 'Le fichier PDF reçu est invalide.';
    throw err;
  }

  const pdfBlob = new Blob([bytes], { type: 'application/pdf' });
  triggerBlobDownload(pdfBlob, safeName);
}

/**
 * Universal robust generic file downloader (archives, backups, PDF reports) for mobile & desktop.
 */
export async function downloadAdminFile(params: {
  apiPath: string;
  filename: string;
}): Promise<void> {
  const safeName = sanitizeDownloadFilename(params.filename, 'download');
  const token = getStoredToken();

  const res = await fetch(params.apiPath, {
    method: 'GET',
    credentials: 'include',
    cache: 'no-store',
    headers: {
      'X-Requested-With': 'SEE-Client',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
  });

  if (!res.ok) {
    throw new Error('FILE_DOWNLOAD_FAILED');
  }

  const blob = await res.blob();
  triggerBlobDownload(blob, safeName);
}

export async function fetchUnstampedPdfBlob(
  url: string,
  options?: { method?: 'GET' | 'POST'; body?: string }
): Promise<Blob> {
  const token = getStoredToken();
  const headers: Record<string, string> = {
    'X-Requested-With': 'SEE-Client',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
  if (options?.body) {
    headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(url, {
    method: options?.method ?? 'GET',
    credentials: 'include',
    cache: 'no-store',
    headers,
    ...(options?.body ? { body: options.body } : {}),
  });
  if (!res.ok) {
    throw new Error('UNSTAMPED_PDF_FETCH_FAILED');
  }
  const buffer = await res.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  if (!isValidPdfBytes(bytes)) {
    throw new Error('INVALID_PDF_BYTES');
  }
  return new Blob([bytes], { type: 'application/pdf' });
}

export function getDirectDownloadAnchorProps(
  href: string,
  filename: string,
  options?: {
    stopPropagation?: boolean;
    onError?: (err: unknown) => void;
  }
): {
  href: string;
  download: string;
  onClick: (e: React.MouseEvent) => void;
} {
  const safeName = sanitizeDownloadFilename(filename, 'document.pdf');
  return {
    href,
    download: safeName,
    onClick: (e: React.MouseEvent) => {
      if (options?.stopPropagation) {
        e.stopPropagation();
      }
      // On standalone pages (including iOS Safari and published domains), let native
      // <a href="..." download="..."> initiate the download synchronously on tap.
      if (!isEmbeddedPreviewFrame()) {
        return;
      }
      e.preventDefault();
      const handleErr = (err: unknown) => {
        options?.onError?.(err);
      };
      if (href.includes('financial-papers') || href.includes('invoices') || href.includes('maintenance-reports')) {
        void downloadAdminPdf({ apiPdfPath: href.split('?')[0], displayFilename: safeName }).catch(
          handleErr
        );
      } else {
        void downloadAdminFile({ apiPath: href, filename: safeName }).catch(handleErr);
      }
    },
  };
}
