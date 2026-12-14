import React from 'react';
import type { Lang } from '../i18n';

interface BrandWordmarkProps {
  size?: 'header' | 'compact' | 'footer';
  align?: 'center' | 'start';
  className?: string;
}

export const BrandWordmark: React.FC<BrandWordmarkProps> = React.memo(
  ({ size = 'header', align = 'center', className = '' }) => {
    const alignClass =
      align === 'start' ? 'items-start text-start' : 'items-center text-center';

    const line1Class =
      size === 'compact'
        ? 'font-display text-[11.5px] sm:text-[13px] font-black tracking-[0.015em] text-red-500 leading-[1.12] whitespace-nowrap'
        : size === 'footer'
        ? 'font-display text-xs sm:text-sm font-black tracking-[0.015em] text-red-500 leading-[1.15] whitespace-nowrap'
        : 'font-display text-[12.5px] sm:text-[16px] font-black tracking-[0.015em] text-red-500 leading-[1.1] whitespace-nowrap';

    const line2Class =
      size === 'compact'
        ? 'text-[8.5px] sm:text-[9.5px] font-semibold tracking-[0.04em] text-zinc-200 leading-[1.15] whitespace-nowrap'
        : size === 'footer'
        ? 'text-[10px] sm:text-[11px] font-semibold tracking-[0.04em] text-zinc-200 leading-[1.15] whitespace-nowrap'
        : 'text-[9.5px] sm:text-[11px] font-semibold tracking-[0.05em] text-zinc-200 leading-[1.15] whitespace-nowrap';

    const line3Class =
      size === 'compact'
        ? 'text-[7.5px] sm:text-[8.5px] font-medium tracking-[0.1em] text-zinc-400 leading-[1.15] whitespace-nowrap'
        : size === 'footer'
        ? 'text-[9px] sm:text-[10px] font-medium tracking-[0.1em] text-zinc-400 leading-[1.15] whitespace-nowrap'
        : 'text-[8.5px] sm:text-[9.5px] font-medium tracking-[0.11em] text-zinc-400 leading-[1.15] whitespace-nowrap';

    return (
      <span dir="ltr" className={`inline-flex flex-col justify-center min-w-0 select-none ${alignClass} ${className}`}>
        <span className={line1Class}>ETS DJALOUDI FARES</span>
        <span className={line2Class}>service extincteurs est</span>
        <span className={line3Class}>safety dz</span>
      </span>
    );
  }
);

interface BrandLogoMarkProps {
  size?: 'xs' | 'sm' | 'md' | 'lg';
  showLabel?: boolean;
  tone?: 'theme' | 'paper';
  className?: string;
}

export const BrandLogoMark: React.FC<BrandLogoMarkProps> = React.memo(
  ({ size = 'sm', showLabel = true, tone = 'theme', className = '' }) => {
    const imgSizeClass =
      size === 'xs'
        ? 'h-7 w-7 sm:h-8 sm:w-8'
        : size === 'md'
        ? 'h-11 w-11'
        : size === 'lg'
        ? 'h-16 w-16'
        : 'h-9 w-9';

    const labelClass =
      size === 'xs'
        ? 'text-[6.5px] sm:text-[7px] font-bold tracking-[0.04em] leading-none mt-0.5'
        : size === 'md'
        ? 'text-[8.5px] font-bold tracking-[0.05em] leading-none mt-1'
        : size === 'lg'
        ? 'text-[10px] font-bold tracking-[0.06em] leading-none mt-1.5'
        : 'text-[7.5px] font-bold tracking-[0.05em] leading-none mt-1';

    const inkClass = tone === 'paper' ? 'text-[#111111]' : 'text-zinc-300';

    return (
      <span
        dir="ltr"
        className={`inline-flex flex-col items-center justify-center shrink-0 select-none ${className}`}
      >
        <img
          src="/logo-mark.png"
          alt="ETS DJALOUDI FARES"
          referrerPolicy="no-referrer"
          className={`${imgSizeClass} rounded-full object-contain shadow-sm select-none`}
        />
        {showLabel && (
          <span className={`whitespace-nowrap ${labelClass} ${inkClass}`}>
            ETS DJALOUDI FARES
          </span>
        )}
      </span>
    );
  }
);

export const PlatformAffiliationNotice: React.FC<{ lang: Lang; className?: string }> = React.memo(
  ({ lang, className = '' }) => (
    <p
      className={`text-[10px] sm:text-[11px] font-light tracking-wide text-zinc-500 text-center leading-relaxed ${className}`}
    >
      {lang === 'ar' ? (
        <>
          منصة <span dir="ltr">SEE</span> تابعة لشركة{' '}
          <span dir="ltr" className="font-normal">
            ETS DJALOUDI FARES
          </span>
        </>
      ) : (
        <>
          La plateforme <span dir="ltr">SEE</span> appartient à l’entreprise{' '}
          <span dir="ltr" className="font-normal">
            ETS DJALOUDI FARES
          </span>
        </>
      )}
    </p>
  )
);
