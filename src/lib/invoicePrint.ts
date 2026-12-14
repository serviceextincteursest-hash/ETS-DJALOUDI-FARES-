import { useEffect, useState } from 'react';

/**
 * Detects whether the current device is a desktop/laptop computer rather than a phone or tablet.
 * Does NOT require >= 1024px viewport width so laptops at 125%-150% DPI scaling,
 * split-screen windows, or preview iframes on desktop still show desktop-only print controls.
 */
export function detectDesktopComputer(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;

  const ua = navigator.userAgent || '';
  const isMobileOrTabletUa =
    /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini|Mobile|Tablet|Silk|Kindle/i.test(
      ua
    );
  const isTouchMacTablet =
    (/Macintosh|MacIntel/i.test(ua) || navigator.platform === 'MacIntel') &&
    (navigator.maxTouchPoints ?? 0) > 1;

  if (isMobileOrTabletUa || isTouchMacTablet) return false;

  const hasAnyFinePointer =
    typeof window.matchMedia === 'function'
      ? window.matchMedia('(any-pointer: fine)').matches ||
        window.matchMedia('(pointer: fine)').matches ||
        window.matchMedia('(any-hover: hover)').matches ||
        window.matchMedia('(hover: hover)').matches
      : true;

  const hasTouchScreen =
    (navigator.maxTouchPoints ?? 0) > 0 ||
    (typeof window.matchMedia === 'function' &&
      window.matchMedia('(pointer: coarse)').matches &&
      !hasAnyFinePointer);

  if (!hasAnyFinePointer && hasTouchScreen) return false;
  return true;
}

export function useIsDesktopComputer(): boolean {
  const [isDesktop, setIsDesktop] = useState<boolean>(() => detectDesktopComputer());

  useEffect(() => {
    const syncDesktopCapability = () => {
      setIsDesktop(detectDesktopComputer());
    };
    syncDesktopCapability();
    window.addEventListener('resize', syncDesktopCapability);

    const fineMq =
      typeof window.matchMedia === 'function'
        ? window.matchMedia('(any-pointer: fine)')
        : null;
    const hoverMq =
      typeof window.matchMedia === 'function'
        ? window.matchMedia('(any-hover: hover)')
        : null;

    if (fineMq?.addEventListener) {
      fineMq.addEventListener('change', syncDesktopCapability);
    }
    if (hoverMq?.addEventListener) {
      hoverMq.addEventListener('change', syncDesktopCapability);
    }

    return () => {
      window.removeEventListener('resize', syncDesktopCapability);
      if (fineMq?.removeEventListener) {
        fineMq.removeEventListener('change', syncDesktopCapability);
      }
      if (hoverMq?.removeEventListener) {
        hoverMq.removeEventListener('change', syncDesktopCapability);
      }
    };
  }, []);

  return isDesktop;
}

const PRINT_SHEET_ID = 'see-invoice-print-sheet';
const PRINT_STYLE_ID = 'see-invoice-print-styles';
const IMAGE_DATA_URL_RE = /^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=\r\n]+$/;

// Keep recently pre-decoded print pages ready in memory so clicking Print calls window.print()
// synchronously inside the click gesture (never losing Transient User Activation).
const MAX_DECODED_CACHE = 48;
const decodedImageCache = new Map<string, HTMLImageElement>();

function rememberDecodedImage(src: string, img: HTMLImageElement): void {
  if (decodedImageCache.has(src)) {
    decodedImageCache.delete(src);
  } else if (decodedImageCache.size >= MAX_DECODED_CACHE) {
    const oldest = decodedImageCache.keys().next().value;
    if (oldest !== undefined) decodedImageCache.delete(oldest);
  }
  decodedImageCache.set(src, img);
}

function waitForImageReady(src: string, timeoutMs = 1400): Promise<void> {
  if (decodedImageCache.has(src)) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    let settled = false;
    const probe = new Image();
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      if (ok && probe.naturalWidth > 0) {
        rememberDecodedImage(src, probe);
      }
      resolve();
    };
    const timer = window.setTimeout(() => finish(false), timeoutMs);

    probe.onload = () => {
      if (typeof probe.decode === 'function') {
        probe
          .decode()
          .then(() => finish(true))
          .catch(() => finish(true));
      } else {
        finish(true);
      }
    };
    probe.onerror = () => finish(false);
    probe.src = src;

    if (probe.complete) {
      if (typeof probe.decode === 'function') {
        probe
          .decode()
          .then(() => finish(true))
          .catch(() => finish(true));
      } else {
        finish(true);
      }
    }
  });
}

/**
 * Quietly pre-decodes unstamped print pages as soon as they arrive from the API
 * so printing executes synchronously inside the user click frame.
 */
export function preloadPrintableImages(pages: string[] | null | undefined): void {
  if (!Array.isArray(pages) || pages.length === 0) return;
  for (const src of pages) {
    if (IMAGE_DATA_URL_RE.test(src) && !decodedImageCache.has(src)) {
      void waitForImageReady(src, 2500);
    }
  }
}

export function arePrintableImagesDecoded(pages: string[] | null | undefined): boolean {
  if (!Array.isArray(pages) || pages.length === 0) return false;
  const safe = pages.filter((src) => IMAGE_DATA_URL_RE.test(src));
  return safe.length > 0 && safe.every((src) => decodedImageCache.has(src));
}

function cleanupPrintArtifacts(): void {
  document.getElementById('see-invoice-print-frame')?.remove();
  document.getElementById(PRINT_SHEET_ID)?.remove();
  document.getElementById(PRINT_STYLE_ID)?.remove();
  document.documentElement.classList.remove('see-printing-invoice');
}

function mountPrintSheet(safePages: string[], rawDocTitle: string): HTMLImageElement[] {
  cleanupPrintArtifacts();

  const style = document.createElement('style');
  style.id = PRINT_STYLE_ID;
  style.textContent = `
    @media screen {
      #${PRINT_SHEET_ID} {
        display: none !important;
      }
    }
    @media print {
      @page {
        size: A4 portrait;
        margin: 0;
      }
      html.see-printing-invoice,
      html.see-printing-invoice body {
        margin: 0 !important;
        padding: 0 !important;
        width: 210mm !important;
        height: auto !important;
        min-height: 0 !important;
        background: #ffffff !important;
        overflow: visible !important;
        -webkit-print-color-adjust: exact !important;
        print-color-adjust: exact !important;
      }
      html.see-printing-invoice body > *:not(#${PRINT_SHEET_ID}) {
        display: none !important;
      }
      #${PRINT_SHEET_ID} {
        display: block !important;
        direction: ltr !important;
        position: static !important;
        width: 210mm !important;
        margin: 0 !important;
        padding: 0 !important;
        background: #ffffff !important;
      }
      #${PRINT_SHEET_ID} .see-print-page {
        width: 210mm;
        height: 296mm;
        max-height: 297mm;
        overflow: hidden;
        display: flex;
        align-items: center;
        justify-content: center;
        background: #ffffff;
        page-break-inside: avoid;
        break-inside: avoid;
        page-break-after: always;
        break-after: page;
      }
      #${PRINT_SHEET_ID} .see-print-page:last-child {
        page-break-after: auto;
        break-after: auto;
      }
      #${PRINT_SHEET_ID} .see-print-page img {
        display: block;
        width: 100%;
        height: 100%;
        object-fit: contain;
      }
    }
  `;

  const sheet = document.createElement('div');
  sheet.id = PRINT_SHEET_ID;
  sheet.setAttribute('aria-hidden', 'true');

  const imgs: HTMLImageElement[] = [];
  for (const src of safePages) {
    const pageWrap = document.createElement('div');
    pageWrap.className = 'see-print-page';
    const img = document.createElement('img');
    img.alt = rawDocTitle || 'Document';
    img.src = src;
    pageWrap.appendChild(img);
    sheet.appendChild(pageWrap);
    imgs.push(img);
  }

  document.head.appendChild(style);
  document.body.appendChild(sheet);
  document.documentElement.classList.add('see-printing-invoice');

  return imgs;
}

export type PrintTriggerResult = 'opened' | 'blocked';

function invokeMountedPrint(rawDocTitle: string): {
  immediatelyOpened: boolean;
  waitForResult: () => Promise<PrintTriggerResult>;
} {
  const previousTitle = document.title;
  const cleanTitle = (rawDocTitle || 'FACTURE').replace(/\.pdf$/i, '').trim();
  if (cleanTitle) {
    document.title = cleanTitle;
  }

  let cleaned = false;
  let safetyTimer = 0;
  let beforePrintFired = false;
  const printMql =
    typeof window.matchMedia === 'function' ? window.matchMedia('print') : null;

  const restoreAndCleanup = () => {
    if (cleaned) return;
    cleaned = true;
    window.clearTimeout(safetyTimer);
    document.title = previousTitle;
    cleanupPrintArtifacts();
    window.removeEventListener('beforeprint', onBeforePrint);
    window.removeEventListener('afterprint', restoreAndCleanup);
    window.removeEventListener('pagehide', restoreAndCleanup);
    if (printMql) {
      if (typeof printMql.removeEventListener === 'function') {
        printMql.removeEventListener('change', onPrintMediaChange);
      } else if (typeof printMql.removeListener === 'function') {
        printMql.removeListener(onPrintMediaChange);
      }
    }
  };

  function onBeforePrint() {
    beforePrintFired = true;
  }

  function onPrintMediaChange(e: MediaQueryListEvent | MediaQueryList) {
    if (e.matches) {
      beforePrintFired = true;
    } else {
      window.setTimeout(restoreAndCleanup, 120);
    }
  }

  window.addEventListener('beforeprint', onBeforePrint, { once: true });
  window.addEventListener('afterprint', restoreAndCleanup, { once: true });
  window.addEventListener('pagehide', restoreAndCleanup, { once: true });
  if (printMql) {
    if (typeof printMql.addEventListener === 'function') {
      printMql.addEventListener('change', onPrintMediaChange);
    } else if (typeof printMql.addListener === 'function') {
      printMql.addListener(onPrintMediaChange);
    }
  }
  safetyTimer = window.setTimeout(restoreAndCleanup, 120_000);

  const printStartedAt =
    typeof performance !== 'undefined' ? performance.now() : Date.now();
  try {
    try {
      window.focus();
    } catch {
      // Ignore focus restriction inside embedded frames
    }
    window.print();
  } catch {
    restoreAndCleanup();
    return {
      immediatelyOpened: false,
      waitForResult: async () => 'blocked',
    };
  }

  const printElapsedMs =
    (typeof performance !== 'undefined' ? performance.now() : Date.now()) -
    printStartedAt;

  if (printElapsedMs >= 200) {
    // Classic blocking Windows print modal already ran and closed
    window.setTimeout(restoreAndCleanup, 150);
    return {
      immediatelyOpened: true,
      waitForResult: async () => 'opened',
    };
  }

  if (beforePrintFired || Boolean(printMql?.matches)) {
    return {
      immediatelyOpened: true,
      waitForResult: async () => 'opened',
    };
  }

  // Wait briefly in case browser dispatches beforeprint/matchMedia asynchronously;
  // if neither fires, the frame sandbox or expired user activation suppressed window.print().
  return {
    immediatelyOpened: false,
    waitForResult: () =>
      new Promise<PrintTriggerResult>((resolve) => {
        window.setTimeout(() => {
          if (beforePrintFired || Boolean(printMql?.matches)) {
            resolve('opened');
          } else {
            restoreAndCleanup();
            resolve('blocked');
          }
        }, 220);
      }),
  };
}

/**
 * Fully synchronous print call when pages are already preloaded & decoded.
 * Preserves 100% of Transient User Activation in Chromium/Edge.
 */
export function printInvoiceImagePagesSync(
  sourcePages: string[],
  rawDocTitle: string
): PrintTriggerResult {
  const safePages = sourcePages.filter((src) => IMAGE_DATA_URL_RE.test(src));
  if (safePages.length === 0) {
    throw new Error('NO_PRINTABLE_PAGES');
  }
  mountPrintSheet(safePages, rawDocTitle);
  const res = invokeMountedPrint(rawDocTitle);
  return res.immediatelyOpened ? 'opened' : 'blocked';
}

/**
 * Prints pre-rendered A4 UNSTAMPED invoice PNG pages using native window.print().
 * When pages are already preloaded/decoded (modal preview or hovered card), calls window.print()
 * synchronously inside the click frame; otherwise decodes cleanly first and reports whether the
 * browser print dialog actually opened ('opened') or was suppressed ('blocked').
 */
export async function printInvoiceImagePages(
  sourcePages: string[],
  rawDocTitle: string
): Promise<PrintTriggerResult> {
  const safePages = sourcePages.filter((src) => IMAGE_DATA_URL_RE.test(src));
  if (safePages.length === 0) {
    throw new Error('NO_PRINTABLE_PAGES');
  }

  const allPreDecoded = safePages.every((src) => decodedImageCache.has(src));

  if (allPreDecoded) {
    mountPrintSheet(safePages, rawDocTitle);
    const { immediatelyOpened, waitForResult } = invokeMountedPrint(rawDocTitle);
    if (immediatelyOpened) return 'opened';
    return waitForResult();
  }

  // Cold path: decode images first with bounded timeout, then mount & print immediately
  await Promise.all(safePages.map((src) => waitForImageReady(src, 1400)));
  const imgs = mountPrintSheet(safePages, rawDocTitle);
  await Promise.all(
    imgs.map(
      (img) =>
        new Promise<void>((resolve) => {
          if (img.complete) {
            resolve();
            return;
          }
          const t = window.setTimeout(resolve, 600);
          img.addEventListener(
            'load',
            () => {
              window.clearTimeout(t);
              resolve();
            },
            { once: true }
          );
          img.addEventListener(
            'error',
            () => {
              window.clearTimeout(t);
              resolve();
            },
            { once: true }
          );
        })
    )
  );

  const { immediatelyOpened, waitForResult } = invokeMountedPrint(rawDocTitle);
  if (immediatelyOpened) return 'opened';
  return waitForResult();
}
