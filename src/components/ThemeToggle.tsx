import React, { useEffect, useRef, useState } from 'react';
import { translations, type Lang, type Theme } from '../i18n';
import { runLiquidThemeReveal } from '../lib/stageMotion';

interface ThemeToggleProps {
  theme: Theme;
  onToggle: () => void;
  lang: Lang;
  variant?: 'compact' | 'switch';
}

type BurstDirection = 'to-light' | 'to-dark';

interface BurstState {
  key: number;
  dir: BurstDirection;
}

const SunGlyph: React.FC<{ className?: string }> = ({
  className = 'h-[14px] w-[14px] sm:h-[15px] sm:w-[15px]',
}) => (
  <svg viewBox="0 0 24 24" className={className} fill="none" aria-hidden="true">
    <circle cx="12" cy="12" r="4.1" stroke="currentColor" strokeWidth="2.1" />
    <circle cx="12" cy="12" r="1.6" fill="currentColor" />
    <g stroke="currentColor" strokeWidth="2" strokeLinecap="square">
      <line x1="12" y1="2.4" x2="12" y2="4.6" />
      <line x1="12" y1="19.4" x2="12" y2="21.6" />
      <line x1="2.4" y1="12" x2="4.6" y2="12" />
      <line x1="19.4" y1="12" x2="21.6" y2="12" />
      <line x1="5.2" y1="5.2" x2="6.75" y2="6.75" />
      <line x1="17.25" y1="17.25" x2="18.8" y2="18.8" />
      <line x1="18.8" y1="5.2" x2="17.25" y2="6.75" />
      <line x1="6.75" y1="17.25" x2="5.2" y2="18.8" />
    </g>
  </svg>
);

const MoonGlyph: React.FC<{ className?: string }> = ({
  className = 'h-[14px] w-[14px] sm:h-[15px] sm:w-[15px]',
}) => (
  <svg viewBox="0 0 24 24" className={className} fill="none" aria-hidden="true">
    <path
      d="M19.8 14.4A8.2 8.2 0 0 1 9.6 4.2a.4.4 0 0 0-.52-.5 8.7 8.7 0 1 0 11.22 11.22.4.4 0 0 0-.5-.52Z"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinejoin="miter"
    />
    <path d="M17.2 5.4v2.6M15.9 6.7h2.6" stroke="currentColor" strokeWidth="1.75" strokeLinecap="square" />
  </svg>
);

interface AnimatedThemeTrackProps {
  theme: Theme;
  burst: BurstState | null;
}

const AnimatedThemeTrack: React.FC<AnimatedThemeTrackProps> = ({ theme, burst }) => {
  return (
    <span
      dir="ltr"
      className="see-theme-track"
      data-mode={theme}
      data-burst={burst ? burst.dir : undefined}
      aria-hidden="true"
    >
      <span className="see-theme-track-scenery">
        <span className="see-theme-ambient-glow" />
        <span className="see-theme-rail-groove" />
        <span className="see-theme-passive-mark see-theme-passive-moon">
          <MoonGlyph className="h-[11px] w-[11px]" />
        </span>
        <span className="see-theme-passive-mark see-theme-passive-sun">
          <SunGlyph className="h-[11px] w-[11px]" />
        </span>
        <span className="see-theme-sweep" />
      </span>

      <span className="see-theme-thumb-carrier">
        <span className="see-theme-thumb-halo" />

        {burst && (
          <span key={burst.key} className="see-theme-particles" data-dir={burst.dir}>
            <span className="see-tp see-tp-1" />
            <span className="see-tp see-tp-2 see-tp-accent" />
            <span className="see-tp see-tp-3" />
            <span className="see-tp see-tp-4" />
            <span className="see-tp see-tp-5" />
            <span className="see-tp see-tp-6 see-tp-accent" />
            <span className="see-tp see-tp-7" />
            <span className="see-tp see-tp-8" />
          </span>
        )}

        <span className="see-theme-thumb-orb">
          <span className="see-theme-icon-stage">
            <span className="see-theme-icon-sun">
              <SunGlyph />
            </span>
            <span className="see-theme-icon-moon">
              <MoonGlyph />
            </span>
          </span>
        </span>
      </span>
    </span>
  );
};

function triggerThemeHaptic(): void {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(18);
    }
  } catch {
    // Ignore vibration errors on unsupported browsers/devices
  }
}

function attachNativeSwitchAttribute(el: HTMLInputElement | null): void {
  if (el && !el.hasAttribute('switch')) {
    el.setAttribute('switch', '');
  }
}

export const ThemeToggle: React.FC<ThemeToggleProps> = ({
  theme,
  onToggle,
  lang,
  variant = 'compact',
}) => {
  const t = translations[lang];
  const isLight = theme === 'light';
  const prevThemeRef = useRef<Theme>(theme);
  const burstCounterRef = useRef(0);
  const burstTimerRef = useRef<number | null>(null);
  const [burst, setBurst] = useState<BurstState | null>(null);

  useEffect(() => {
    if (prevThemeRef.current === theme) {
      return;
    }
    prevThemeRef.current = theme;

    const prefersReduced =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if (prefersReduced) {
      return;
    }

    if (burstTimerRef.current !== null) {
      window.clearTimeout(burstTimerRef.current);
      burstTimerRef.current = null;
    }

    burstCounterRef.current += 1;
    setBurst({
      key: burstCounterRef.current,
      dir: theme === 'light' ? 'to-light' : 'to-dark',
    });

    burstTimerRef.current = window.setTimeout(() => {
      setBurst(null);
      burstTimerRef.current = null;
    }, 560);
  }, [theme]);

  useEffect(() => {
    return () => {
      if (burstTimerRef.current !== null) {
        window.clearTimeout(burstTimerRef.current);
        burstTimerRef.current = null;
      }
    };
  }, []);

  const handleThemeToggle = (e: React.ChangeEvent<HTMLInputElement>) => {
    triggerThemeHaptic();
    const nextTheme = isLight ? 'dark' : 'light';
    const triggerEl = e.currentTarget.parentElement ?? e.currentTarget;
    runLiquidThemeReveal(triggerEl, onToggle, nextTheme);
  };

  if (variant === 'switch') {
    return (
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-zinc-800 bg-zinc-950 px-4 py-3.5">
        <div className="flex items-start gap-3 min-w-0">
          <div className="relative flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-zinc-800 bg-zinc-900">
            <span
              className={`absolute inset-0 flex items-center justify-center text-amber-500 transition-all duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] ${
                isLight ? 'opacity-100 scale-100 rotate-0' : 'opacity-0 scale-50 rotate-90'
              }`}
            >
              <SunGlyph />
            </span>
            <span
              className={`absolute inset-0 flex items-center justify-center text-sky-400 transition-all duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] ${
                isLight ? 'opacity-0 scale-50 -rotate-90' : 'opacity-100 scale-100 rotate-0'
              }`}
            >
              <MoonGlyph />
            </span>
          </div>
          <div className="min-w-0">
            <div className="text-sm font-bold text-white">{t.themeSettingTitle}</div>
            <p className="text-xs text-zinc-400 mt-0.5 leading-relaxed">{t.themeSettingDesc}</p>
          </div>
        </div>

        <label className="relative inline-flex items-center gap-3 rounded-xl border border-zinc-800 bg-zinc-900/70 px-3 py-1 text-xs font-semibold text-zinc-200 hover:border-red-600/40 transition-colors min-h-[44px] shrink-0 select-none cursor-pointer">
          <input
            ref={attachNativeSwitchAttribute}
            type="checkbox"
            role="switch"
            aria-checked={isLight}
            aria-label={isLight ? t.switchToDark : t.switchToLight}
            title={isLight ? t.switchToDark : t.switchToLight}
            checked={isLight}
            onChange={handleThemeToggle}
            className="absolute inset-0 z-10 m-0 h-full w-full cursor-pointer opacity-0"
          />
          <span>{isLight ? t.lightModeLabel : t.darkModeLabel}</span>
          <span className="see-theme-switch-btn">
            <AnimatedThemeTrack theme={theme} burst={burst} />
          </span>
        </label>
      </div>
    );
  }

  return (
    <label className="see-theme-switch-btn">
      <input
        ref={attachNativeSwitchAttribute}
        type="checkbox"
        role="switch"
        aria-checked={isLight}
        aria-label={isLight ? t.switchToDark : t.switchToLight}
        title={isLight ? t.switchToDark : t.switchToLight}
        checked={isLight}
        onChange={handleThemeToggle}
        className="absolute inset-0 z-10 m-0 h-full w-full cursor-pointer opacity-0"
      />
      <AnimatedThemeTrack theme={theme} burst={burst} />
    </label>
  );
};
