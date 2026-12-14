import React from 'react';

interface PlatformLogoProps {
  className?: string;
}

export const PlatformLogo: React.FC<PlatformLogoProps> = React.memo(({ className = '' }) => {
  return (
    <div
      role="img"
      aria-label="ETS DJALOUDI FARES — service extincteurs est"
      className={`brand-visual-box relative overflow-hidden block w-60 sm:w-72 max-w-full rounded-xl border border-zinc-800/80 shadow-lg select-none ${className}`}
    >
      <span
        dir="ltr"
        aria-hidden="true"
        className="logo-brand-caption pointer-events-none select-none absolute top-[17.5%] left-[43.6%] font-display font-extrabold tracking-[0.04em] leading-none whitespace-nowrap"
      >
        ETS DJALOUDI FARES
      </span>
    </div>
  );
});
