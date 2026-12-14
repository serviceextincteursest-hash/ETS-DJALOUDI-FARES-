import { RefreshCw, ZoomIn, ZoomOut } from 'lucide-react';
import React, { useEffect, useRef, useState } from 'react';
import type { Lang } from '../i18n';

export const PDF_PREVIEW_MIN_ZOOM = 55;
export const PDF_PREVIEW_MAX_ZOOM = 220;
export const PDF_PREVIEW_ZOOM_STEP = 15;

interface PdfPreviewPagesProps {
  lang: Lang;
  pages: string[];
  loading: boolean;
  zoom: number;
  onZoomChange: React.Dispatch<React.SetStateAction<number>>;
  onRetry: () => void;
  loadingLabel: string;
  emptyLabel: string;
  altPrefix?: string;
}

export const PdfPreviewPages: React.FC<PdfPreviewPagesProps> = ({
  lang,
  pages,
  loading,
  zoom,
  onZoomChange,
  onRetry,
  loadingLabel,
  emptyLabel,
  altPrefix = 'Document page',
}) => {
  const isAr = lang === 'ar';
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const [viewportWidth, setViewportWidth] = useState<number>(() => {
    if (typeof window === 'undefined') return 720;
    return window.innerWidth < 640 ? Math.max(240, window.innerWidth - 48) : 760;
  });

  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;

    const updateWidth = () => {
      const next = el.clientWidth;
      if (next > 0) {
        setViewportWidth((prev) => (prev === next ? prev : next));
      }
    };

    updateWidth();

    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(() => {
        updateWidth();
      });
      ro.observe(el);
      return () => ro.disconnect();
    }

    window.addEventListener('resize', updateWidth);
    return () => window.removeEventListener('resize', updateWidth);
  }, []);

  const horizontalPadding = viewportWidth >= 640 ? 44 : 28;
  const baseWidth = Math.min(720, Math.max(220, viewportWidth - horizontalPadding));
  const scaledWidthPx = Math.max(140, Math.round((baseWidth * zoom) / 100));

  const handleZoomOut = () => {
    onZoomChange((z) => Math.max(PDF_PREVIEW_MIN_ZOOM, z - PDF_PREVIEW_ZOOM_STEP));
  };

  const handleZoomIn = () => {
    onZoomChange((z) => Math.min(PDF_PREVIEW_MAX_ZOOM, z + PDF_PREVIEW_ZOOM_STEP));
  };

  const handleZoomReset = () => {
    onZoomChange(100);
  };

  const controlsDisabled = loading || pages.length === 0;

  return (
    <div className="space-y-4">
      {/* Zoom Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-zinc-800 bg-zinc-950/70 px-3.5 py-2">
        <div className="text-xs font-semibold text-zinc-300">
          {isAr
            ? `معاينة طبق الأصل لملف PDF (${pages.length || 1} صفحة)`
            : `Aperçu PDF conforme (${pages.length || 1} page(s))`}
        </div>

        <div className="flex items-center gap-1.5" dir="ltr">
          <button
            type="button"
            disabled={controlsDisabled || zoom <= PDF_PREVIEW_MIN_ZOOM}
            onClick={handleZoomOut}
            aria-label={isAr ? 'تصغير' : 'Zoom -'}
            title={isAr ? 'تصغير' : 'Zoom -'}
            className="h-9 w-9 sm:h-8 sm:w-8 rounded-lg border border-zinc-700 bg-zinc-900 text-zinc-200 hover:bg-zinc-800 active:scale-95 disabled:opacity-40 flex items-center justify-center touch-manipulation select-none transition-transform"
          >
            <ZoomOut className="h-4 w-4 sm:h-3.5 sm:w-3.5" />
          </button>

          <button
            type="button"
            disabled={controlsDisabled || zoom === 100}
            onClick={handleZoomReset}
            title={isAr ? 'إعادة إلى 100%' : 'Réinitialiser à 100%'}
            className="min-w-[3.25rem] h-9 sm:h-8 px-1.5 rounded-lg border border-transparent hover:border-zinc-700/80 disabled:hover:border-transparent text-center font-mono-tabular text-xs font-bold text-zinc-200 touch-manipulation select-none transition-colors"
          >
            {zoom}%
          </button>

          <button
            type="button"
            disabled={controlsDisabled || zoom >= PDF_PREVIEW_MAX_ZOOM}
            onClick={handleZoomIn}
            aria-label={isAr ? 'تكبير' : 'Zoom +'}
            title={isAr ? 'تكبير' : 'Zoom +'}
            className="h-9 w-9 sm:h-8 sm:w-8 rounded-lg border border-zinc-700 bg-zinc-900 text-zinc-200 hover:bg-zinc-800 active:scale-95 disabled:opacity-40 flex items-center justify-center touch-manipulation select-none transition-transform"
          >
            <ZoomIn className="h-4 w-4 sm:h-3.5 sm:w-3.5" />
          </button>
        </div>
      </div>

      {/* Rendered PDF Pages Viewport (supports smooth zoom in/out & pan on mobile and desktop) */}
      <div
        ref={viewportRef}
        dir="ltr"
        className="see-pdf-preview-viewport rounded-xl border border-zinc-800 bg-zinc-950/90 p-3 sm:p-5 overflow-x-auto overflow-y-visible"
      >
        {loading ? (
          <div className="py-16 flex flex-col items-center justify-center gap-3 text-zinc-400">
            <RefreshCw className="h-6 w-6 animate-spin text-red-500" />
            <span className="text-xs sm:text-sm font-semibold">{loadingLabel}</span>
          </div>
        ) : pages.length === 0 ? (
          <div className="py-12 text-center text-xs text-zinc-400 space-y-3">
            <p>{emptyLabel}</p>
            <button
              type="button"
              onClick={onRetry}
              className="rounded-xl border border-zinc-700 bg-zinc-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-zinc-800"
            >
              {isAr ? 'إعادة المحاولة' : 'Réessayer'}
            </button>
          </div>
        ) : (
          <div className="w-fit min-w-full flex flex-col items-center gap-5">
            {pages.map((src, pageIdx) => (
              <div
                key={`pdf-page-${pageIdx}`}
                style={{ width: `${scaledWidthPx}px` }}
                className="shrink-0 transition-[width] duration-150 ease-out"
              >
                <div className="rounded-lg overflow-hidden shadow-2xl border border-zinc-700 bg-white">
                  <img
                    src={src}
                    alt={`${altPrefix} ${pageIdx + 1}`}
                    draggable={false}
                    className="w-full h-auto block select-none"
                  />
                </div>
                {pages.length > 1 && (
                  <div className="text-center text-[11px] font-mono-tabular text-zinc-400 mt-1.5">
                    {isAr
                      ? `الصفحة ${pageIdx + 1} من ${pages.length}`
                      : `Page ${pageIdx + 1} / ${pages.length}`}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
