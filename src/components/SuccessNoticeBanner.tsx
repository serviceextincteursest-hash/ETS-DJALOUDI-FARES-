import { CheckCircle2, X } from 'lucide-react';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { BidiText } from './BidiText';

interface SuccessNoticeBannerProps {
  message: string;
  noticeKey?: string | number;
  durationMs?: number;
  autoScroll?: boolean;
  className?: string;
  closeLabel?: string;
  showIcon?: boolean;
  onDismiss: () => void;
}

/**
 * Reusable success notification banner that stays visible for 3 seconds (default),
 * supports manual dismissal via an (X) button at any time, and exits with a light,
 * silky fade/lift animation.
 */
export const SuccessNoticeBanner: React.FC<SuccessNoticeBannerProps> = ({
  message,
  noticeKey,
  durationMs = 3000,
  autoScroll = true,
  className = '',
  closeLabel = 'إغلاق',
  showIcon = true,
  onDismiss,
}) => {
  const [exiting, setExiting] = useState(false);
  const onDismissRef = useRef(onDismiss);
  onDismissRef.current = onDismiss;
  const exitDoneTimerRef = useRef<number | null>(null);
  const autoTimerRef = useRef<number | null>(null);
  const closingStartedRef = useRef(false);

  const startSmoothClose = useCallback(() => {
    if (closingStartedRef.current) return;
    closingStartedRef.current = true;
    if (autoTimerRef.current !== null) {
      window.clearTimeout(autoTimerRef.current);
      autoTimerRef.current = null;
    }
    setExiting(true);
    exitDoneTimerRef.current = window.setTimeout(() => {
      exitDoneTimerRef.current = null;
      onDismissRef.current();
    }, 260);
  }, []);

  useEffect(() => {
    closingStartedRef.current = false;
    setExiting(false);
    if (exitDoneTimerRef.current !== null) {
      window.clearTimeout(exitDoneTimerRef.current);
      exitDoneTimerRef.current = null;
    }
    if (autoTimerRef.current !== null) {
      window.clearTimeout(autoTimerRef.current);
    }
    autoTimerRef.current = window.setTimeout(() => {
      startSmoothClose();
    }, durationMs);

    return () => {
      if (autoTimerRef.current !== null) {
        window.clearTimeout(autoTimerRef.current);
        autoTimerRef.current = null;
      }
      if (exitDoneTimerRef.current !== null) {
        window.clearTimeout(exitDoneTimerRef.current);
        exitDoneTimerRef.current = null;
      }
    };
  }, [message, noticeKey, durationMs, startSmoothClose]);

  return (
    <div
      data-notice-scroll={autoScroll ? 'true' : undefined}
      data-notice-tick={noticeKey}
      role="status"
      aria-live="polite"
      className={`rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-4 py-3.5 text-xs sm:text-sm text-emerald-300 flex items-center justify-between gap-3 transition-all duration-[260ms] ease-[cubic-bezier(0.22,1,0.36,1)] origin-top ${
        exiting
          ? 'opacity-0 -translate-y-1.5 scale-[0.985] pointer-events-none'
          : 'opacity-100 translate-y-0 scale-100 see-stage-fade'
      } ${className}`}
    >
      <div className="flex items-center gap-2.5 min-w-0">
        {showIcon && <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />}
        <BidiText text={message} className="min-w-0 break-words leading-relaxed" />
      </div>
      <button
        type="button"
        onClick={startSmoothClose}
        aria-label={closeLabel}
        className="p-1 text-zinc-400 hover:text-white shrink-0 rounded-lg transition-colors"
      >
        <X className="h-4 w-4" />
      </button>
    </div>
  );
};
