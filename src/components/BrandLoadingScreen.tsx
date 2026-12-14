import React from 'react';
import type { Lang } from '../i18n';

interface BrandLoadingScreenProps {
  lang: Lang;
  statusAr?: string;
  statusFr?: string;
  subAr?: string;
  subFr?: string;
  showSlowRecovery?: boolean;
  onRetry?: () => void;
}

export function BrandLoadingScreen({
  lang,
  statusAr = 'جارٍ تحميل المنصة...',
  statusFr = 'Chargement de la plateforme...',
  subAr = 'يرجى الانتظار لحظة',
  subFr = 'Veuillez patienter un instant',
  showSlowRecovery = false,
  onRetry,
}: BrandLoadingScreenProps) {
  const statusText = lang === 'ar' ? statusAr : statusFr;
  const subText = lang === 'ar' ? subAr : subFr;

  return (
    <div
      className="see-preloader"
      role="status"
      aria-live="polite"
      aria-label="ETS DJALOUDI FARES — service extincteurs est"
    >
      <div className="see-preloader-card">
        <div className="see-preloader-emblem-wrap" aria-hidden="true">
          <svg
            xmlns="http://www.w3.org/2000/svg"
            viewBox="0 0 512 512"
            fill="none"
            className="see-preloader-emblem-svg"
          >
            <circle cx="256" cy="256" r="244" fill="#0A0A0A" stroke="#D4141C" strokeWidth="24" />
            <circle cx="256" cy="256" r="212" fill="#161616" stroke="#3A3A3A" strokeWidth="4" />
            <path
              d="M256 72C274 110 318 140 314 186C310 215 286 234 256 234C226 234 202 215 198 186C194 146 218 118 228 96C231 107 236 114 242 117C248 100 253 86 256 72Z"
              fill="#D4141C"
            />
            <path
              d="M258 140C268 164 284 181 282 204C280 220 270 230 256 230C242 230 232 220 230 204C228 184 242 167 248 152C250 158 253 162 256 164C257 156 258 148 258 140Z"
              fill="#FFFFFF"
            />
            <path
              d="M214 248C176 254 156 286 158 326C160 352 170 368 178 378"
              stroke="#FFFFFF"
              strokeWidth="16"
              strokeLinecap="round"
            />
            <rect x="214" y="238" width="76" height="24" rx="10" fill="#FFFFFF" />
            <path
              d="M284 249L342 228"
              stroke="#FFFFFF"
              strokeWidth="18"
              strokeLinecap="round"
            />
            <rect x="236" y="256" width="32" height="24" fill="#FFFFFF" />
            <rect x="206" y="276" width="92" height="162" rx="34" fill="#FFFFFF" />
            <rect x="206" y="340" width="92" height="36" fill="#D4141C" />
          </svg>
        </div>

        <div className="see-preloader-title font-display" dir="ltr">
          <div className="see-preloader-brand">ETS DJALOUDI FARES</div>
          <div className="see-preloader-subtitle">service extincteurs est</div>
          <div className="see-preloader-tag">safety dz</div>
        </div>

        <div className="see-preloader-status-block">
          <p className="see-preloader-status">{statusText}</p>
          <p className="see-preloader-sub">{subText}</p>
          <div className="see-preloader-progress" dir="ltr" aria-hidden="true">
            <span className="see-preloader-progress-bar" />
          </div>
          <div className="see-preloader-dots" dir="ltr" aria-hidden="true">
            <span className="see-preloader-dot" />
            <span className="see-preloader-dot" />
            <span className="see-preloader-dot" />
          </div>
        </div>

        {showSlowRecovery && onRetry && (
          <div className="see-slow-recovery is-visible">
            <p>
              {lang === 'ar'
                ? 'الاتصال بالشبكة بطيء حالياً، يمكنك إعادة التحديث إذا استغرق التحميل وقتاً طويلاً.'
                : 'Connexion lente détectée. Vous pouvez actualiser si le chargement se prolonge.'}
            </p>
            <button type="button" onClick={onRetry}>
              {lang === 'ar' ? 'إعادة التحميل' : 'Actualiser la page'}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
