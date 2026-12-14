import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { Lang, Theme } from '../i18n';
import { BidiText } from './BidiText';

interface CompanyWelcomeSequenceProps {
  lang: Lang;
  theme: Theme;
  companyName: string;
  onRevealDashboard: () => void;
  onComplete: () => void;
}

const SEQUENCE_HOLD_MS = 4250;
const REDUCED_MOTION_HOLD_MS = 1400;
const EXIT_SLIDE_MS = 440;

export const CompanyWelcomeSequence: React.FC<CompanyWelcomeSequenceProps> = ({
  lang,
  theme,
  companyName,
  onRevealDashboard,
  onComplete,
}) => {
  const [exiting, setExiting] = useState(false);
  const exitStartedRef = useRef(false);
  const completeTimerRef = useRef<number | null>(null);
  const onRevealRef = useRef(onRevealDashboard);
  const onCompleteRef = useRef(onComplete);

  useEffect(() => {
    onRevealRef.current = onRevealDashboard;
  }, [onRevealDashboard]);

  useEffect(() => {
    onCompleteRef.current = onComplete;
  }, [onComplete]);

  const triggerExit = useCallback(() => {
    if (exitStartedRef.current) return;
    exitStartedRef.current = true;
    setExiting(true);
    onRevealRef.current();
    completeTimerRef.current = window.setTimeout(() => {
      onCompleteRef.current();
    }, EXIT_SLIDE_MS);
  }, []);

  useEffect(() => {
    const prefersReduced =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const autoTimer = window.setTimeout(
      triggerExit,
      prefersReduced ? REDUCED_MOTION_HOLD_MS : SEQUENCE_HOLD_MS
    );

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        triggerExit();
      }
    };
    window.addEventListener('keydown', onKeyDown);

    return () => {
      window.clearTimeout(autoTimer);
      if (completeTimerRef.current !== null) {
        window.clearTimeout(completeTimerRef.current);
      }
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [triggerExit]);

  const isLight = theme === 'light';
  const cleanCompanyName = companyName.trim();
  const skipLabel = lang === 'ar' ? 'تخطي' : 'Passer';
  const reassuranceText =
    lang === 'ar'
      ? 'نحن في خدمتكم دائماً.. مؤسساتكم في أمان تام'
      : 'Toujours à votre service.. vos établissements en toute sécurité';

  return (
    <div
      data-exiting={exiting ? 'true' : 'false'}
      data-modal-overlay="true"
      role="dialog"
      aria-modal="true"
      aria-label={
        lang === 'ar'
          ? 'مرحباً بكم في بوابة المؤسسات - ETS DJALOUDI FARES'
          : 'Bienvenue sur le portail entreprise - ETS DJALOUDI FARES'
      }
      className={`see-cws-overlay fixed inset-0 z-[120] flex flex-col items-center justify-center overflow-hidden select-none px-5 py-8 ${
        isLight
          ? 'bg-[#F4F5F7] text-[#0F172A]'
          : 'bg-[#0A0A0C] text-white'
      }`}
    >
      {/* Subtle architectural vignette & warm radial atmosphere */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0"
        style={{
          background: isLight
            ? 'radial-gradient(circle at 50% 46%, rgba(220,38,38,0.06) 0%, rgba(244,245,247,0) 64%)'
            : 'radial-gradient(circle at 50% 46%, rgba(220,38,38,0.11) 0%, rgba(10,10,12,0) 64%)',
        }}
      />

      {/* Precision Center Stage (Fixed LTR geometry for flame + extinguisher physics, RTL-safe brand lockup) */}
      <div className="relative flex w-full max-w-2xl flex-col items-center justify-center">
        <div
          dir="ltr"
          className="relative h-[230px] w-[320px] sm:h-[260px] sm:w-[420px] pointer-events-none"
          aria-hidden="true"
        >
          {/* Ambient fire floor glow (0.0s - 1.5s) */}
          <div
            className="see-cws-ember-glow absolute bottom-4 left-1/2 h-16 w-48 -translate-x-1/2 rounded-full blur-xl"
            style={{
              background: isLight
                ? 'radial-gradient(circle, rgba(239,68,68,0.34) 0%, rgba(249,115,22,0.18) 50%, rgba(249,115,22,0) 78%)'
                : 'radial-gradient(circle, rgba(239,68,68,0.48) 0%, rgba(249,115,22,0.22) 50%, rgba(249,115,22,0) 78%)',
            }}
          />

          {/* PHASE 1: Multi-layered realistic animated vector flames (0.0s - 0.6s ignite, extinguished by 1.5s) */}
          <div className="see-cws-fire-stage absolute bottom-5 left-1/2 h-[175px] w-[190px] -translate-x-1/2">
            <svg
              viewBox="0 0 240 200"
              fill="none"
              xmlns="http://www.w3.org/2000/svg"
              className="h-full w-full overflow-visible"
            >
              <defs>
                <linearGradient id="seeFlameOuterGrad" x1="120" y1="22" x2="120" y2="180" gradientUnits="userSpaceOnUse">
                  <stop offset="0%" stopColor="#EF4444" />
                  <stop offset="48%" stopColor="#DC2626" />
                  <stop offset="100%" stopColor="#991B1B" />
                </linearGradient>
                <linearGradient id="seeFlameMidGrad" x1="120" y1="50" x2="120" y2="178" gradientUnits="userSpaceOnUse">
                  <stop offset="0%" stopColor="#FDE047" />
                  <stop offset="42%" stopColor="#FB923C" />
                  <stop offset="100%" stopColor="#EA580C" />
                </linearGradient>
                <linearGradient id="seeFlameCoreGrad" x1="120" y1="92" x2="120" y2="176" gradientUnits="userSpaceOnUse">
                  <stop offset="0%" stopColor="#FFFFFF" />
                  <stop offset="55%" stopColor="#FEF08A" />
                  <stop offset="100%" stopColor="#F59E0B" />
                </linearGradient>
              </defs>

              {/* Base fuel shadow */}
              <ellipse cx="120" cy="176" rx="54" ry="8" fill="#DC2626" fillOpacity="0.24" />

              <g transform="translate(120 175) scale(1.32) translate(-120 -175)">
                {/* Outer crimson tongues */}
                <g className="see-cws-flame-outer">
                  <path
                    d="M120 18C128 42 156 64 162 104C167 136 149 175 120 175C91 175 73 137 78 104C83 70 107 49 112 31C114 25 117 20 120 18Z"
                    fill="url(#seeFlameOuterGrad)"
                  />
                  <path
                    d="M84 82C72 95 66 116 74 140C80 158 93 171 106 173C91 154 88 122 96 102C90 95 86 88 84 82Z"
                    fill="#DC2626"
                    fillOpacity="0.88"
                  />
                  <path
                    d="M156 76C169 92 174 114 166 139C160 158 147 171 134 173C149 152 152 120 143 99C149 92 153 84 156 76Z"
                    fill="#EF4444"
                    fillOpacity="0.88"
                  />
                </g>

                {/* Mid vivid orange-gold layer */}
                <g className="see-cws-flame-mid">
                  <path
                    d="M120 52C127 72 146 92 148 122C150 148 138 174 120 174C102 174 90 149 92 122C94 94 111 75 116 61C118 57 119 54 120 52Z"
                    fill="url(#seeFlameMidGrad)"
                  />
                </g>

                {/* Incandescent bright inner core */}
                <g className="see-cws-flame-core">
                  <path
                    d="M120 94C125 109 135 124 134 146C133 163 127 174 120 174C113 174 107 163 106 146C105 125 114 110 120 94Z"
                    fill="url(#seeFlameCoreGrad)"
                  />
                </g>
              </g>

              {/* Floating bright micro-embers */}
              <circle cx="88" cy="64" r="2.8" fill="#FBBF24" className="see-cws-spark-1" />
              <circle cx="150" cy="58" r="2.6" fill="#F87171" className="see-cws-spark-2" />
              <circle cx="122" cy="36" r="2.4" fill="#FEF08A" className="see-cws-spark-3" />
            </svg>
          </div>

          {/* PHASE 2B: Expanding white/ice extinguishing clouds & vapor plumes */}
          <div className="see-cws-cloud-a absolute bottom-5 left-[34%] h-28 w-40 -translate-x-1/2">
            <svg viewBox="0 0 180 120" fill="none" className="h-full w-full overflow-visible">
              <defs>
                <radialGradient id="seeMistCloudGradA" cx="50%" cy="50%" r="50%">
                  <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.98" />
                  <stop offset="60%" stopColor="#E2E8F0" stopOpacity="0.82" />
                  <stop offset="100%" stopColor="#CBD5E1" stopOpacity="0" />
                </radialGradient>
              </defs>
              <circle cx="68" cy="70" r="38" fill="url(#seeMistCloudGradA)" />
              <circle cx="106" cy="58" r="42" fill="url(#seeMistCloudGradA)" />
              <circle cx="136" cy="72" r="30" fill="url(#seeMistCloudGradA)" />
              <circle cx="88" cy="48" r="30" fill="url(#seeMistCloudGradA)" />
            </svg>
          </div>

          <div className="see-cws-cloud-b absolute bottom-8 left-[54%] h-28 w-40 -translate-x-1/2">
            <svg viewBox="0 0 180 120" fill="none" className="h-full w-full overflow-visible">
              <defs>
                <radialGradient id="seeMistCloudGradB" cx="50%" cy="50%" r="50%">
                  <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.96" />
                  <stop offset="62%" stopColor="#E2E8F0" stopOpacity="0.78" />
                  <stop offset="100%" stopColor="#94A3B8" stopOpacity="0" />
                </radialGradient>
              </defs>
              <circle cx="64" cy="68" r="36" fill="url(#seeMistCloudGradB)" />
              <circle cx="102" cy="54" r="38" fill="url(#seeMistCloudGradB)" />
              <circle cx="130" cy="72" r="30" fill="url(#seeMistCloudGradB)" />
            </svg>
          </div>

          {/* Pressurized directional discharge spray jet */}
          <div className="see-cws-spray-jet absolute bottom-[52px] left-[27%] h-14 w-36 sm:left-[30%] sm:w-44">
            <svg viewBox="0 0 180 64" fill="none" className="h-full w-full overflow-visible">
              <defs>
                <linearGradient id="seeSprayConeGrad" x1="174" y1="32" x2="8" y2="32" gradientUnits="userSpaceOnUse">
                  <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.98" />
                  <stop offset="48%" stopColor="#F1F5F9" stopOpacity="0.84" />
                  <stop offset="100%" stopColor="#CBD5E1" stopOpacity="0" />
                </linearGradient>
              </defs>
              <path
                d="M174 30L20 9C8 18 8 46 20 55L174 34Z"
                fill="url(#seeSprayConeGrad)"
              />
              <path
                d="M172 31.5L46 20"
                stroke="#FFFFFF"
                strokeWidth="2.5"
                strokeLinecap="round"
                strokeOpacity="0.9"
              />
              <path
                d="M172 32.5L42 42"
                stroke="#E2E8F0"
                strokeWidth="2"
                strokeLinecap="round"
                strokeOpacity="0.75"
              />
              <circle cx="48" cy="24" r="5" fill="url(#seeMistCloudGradA)" />
              <circle cx="28" cy="34" r="6" fill="url(#seeMistCloudGradA)" />
              <circle cx="62" cy="40" r="4.5" fill="url(#seeMistCloudGradA)" />
            </svg>
          </div>

          {/* PHASE 2A: High-craft vector fire extinguisher gliding smoothly into position */}
          <div className="see-cws-extinguisher absolute bottom-4 right-5 sm:right-8 h-[168px] w-[124px]">
            <svg
              viewBox="0 0 130 176"
              fill="none"
              xmlns="http://www.w3.org/2000/svg"
              className="h-full w-full overflow-visible"
            >
              <defs>
                <linearGradient id="seeTankBodyGrad" x1="56" y1="54" x2="106" y2="54" gradientUnits="userSpaceOnUse">
                  <stop offset="0%" stopColor="#EF4444" />
                  <stop offset="32%" stopColor="#DC2626" />
                  <stop offset="78%" stopColor="#B91C1C" />
                  <stop offset="100%" stopColor="#7F1D1D" />
                </linearGradient>
                <linearGradient id="seeValveMetalGrad" x1="68" y1="22" x2="94" y2="48" gradientUnits="userSpaceOnUse">
                  <stop offset="0%" stopColor="#52525B" />
                  <stop offset="50%" stopColor="#27272A" />
                  <stop offset="100%" stopColor="#09090B" />
                </linearGradient>
              </defs>

              {/* Soft shadow beneath cylinder */}
              <ellipse cx="81" cy="166" rx="26" ry="5" fill="#000000" fillOpacity={isLight ? 0.14 : 0.45} />

              {/* Braided flexible discharge hose curving toward flame base */}
              <path
                d="M68 42C44 42 36 62 34 86C32 104 20 112 6 112"
                stroke="#18181B"
                strokeWidth="7"
                strokeLinecap="round"
              />
              <path
                d="M68 42C44 42 36 62 34 86C32 104 20 112 6 112"
                stroke="#3F3F46"
                strokeWidth="2.2"
                strokeLinecap="round"
              />

              {/* Flared discharge horn aiming left toward flame */}
              <path
                d="M12 107L-4 101V123L12 117V107Z"
                fill="#18181B"
                stroke="#3F3F46"
                strokeWidth="1.2"
              />

              {/* Cylindrical crimson tank */}
              <rect
                x="56"
                y="50"
                width="50"
                height="112"
                rx="21"
                fill="url(#seeTankBodyGrad)"
              />
              {/* Specular metallic highlight */}
              <rect
                x="63"
                y="58"
                width="7"
                height="94"
                rx="3.5"
                fill="#FFFFFF"
                fillOpacity="0.24"
              />
              {/* Safety band & pressure graphic on tank */}
              <rect x="56" y="92" width="50" height="24" fill="#18181B" fillOpacity="0.9" />
              <rect x="56" y="92" width="50" height="2" fill="#F87171" />
              <rect x="56" y="114" width="50" height="2" fill="#F87171" />
              <rect x="66" y="100" width="30" height="3.2" rx="1.6" fill="#FFFFFF" fillOpacity="0.88" />
              <rect x="70" y="106" width="22" height="2.4" rx="1.2" fill="#CBD5E1" fillOpacity="0.7" />

              {/* Neck collar */}
              <rect x="70" y="42" width="22" height="10" rx="2.5" fill="#27272A" />

              {/* Valve assembly & carry handle */}
              <rect x="73" y="27" width="16" height="16" rx="3" fill="url(#seeValveMetalGrad)" />
              {/* Lower fixed handle */}
              <path
                d="M88 38H110C112 38 113 41 110 43L88 43V38Z"
                fill="#27272A"
              />

              {/* Top animated squeeze lever */}
              <g className="see-cws-lever">
                <path
                  d="M78 27L112 18C115 17.2 116.5 21 113 22.8L81 31L78 27Z"
                  fill="#09090B"
                  stroke="#52525B"
                  strokeWidth="1"
                />
              </g>

              {/* Brass safety pin ring */}
              <circle cx="71" cy="31" r="4.5" stroke="#FBBF24" strokeWidth="1.8" />

              {/* Precision pressure gauge */}
              <circle cx="81" cy="34" r="6.5" fill="#0F172A" stroke="#94A3B8" strokeWidth="1.4" />
              <path d="M77.2 33.8A4.2 4.2 0 0 1 84.8 33.8" stroke="#22C55E" strokeWidth="1.8" strokeLinecap="round" />
              <line x1="81" y1="34" x2="82.8" y2="30.8" stroke="#EF4444" strokeWidth="1.3" strokeLinecap="round" />
            </svg>
          </div>

          {/* PHASE 3: Official Brand Lockup Emerging from Heart of Cleared Scene (1.7s - 3.25s) */}
          <div className="see-cws-brand-wrap absolute inset-0 flex flex-col items-center justify-center px-2">
            {/* Soft radial halo on emergence */}
            <div
              className="see-cws-brand-halo pointer-events-none absolute h-44 w-72 rounded-full blur-2xl"
              style={{
                background: isLight
                  ? 'radial-gradient(circle, rgba(220,38,38,0.16) 0%, rgba(220,38,38,0) 70%)'
                  : 'radial-gradient(circle, rgba(220,38,38,0.28) 0%, rgba(220,38,38,0) 70%)',
              }}
            />

            <div className="relative flex flex-col items-center text-center">
              {/* Official high-resolution platform circular emblem */}
              <div
                className={`relative mb-3.5 h-24 w-24 sm:h-28 sm:w-28 shrink-0 overflow-hidden rounded-full ring-1 ${
                  isLight
                    ? 'ring-red-600/35 shadow-[0_14px_34px_rgba(220,38,38,0.22)]'
                    : 'ring-red-500/40 shadow-[0_14px_38px_rgba(220,38,38,0.34)]'
                }`}
              >
                <img
                  src="/assets/aistudio/IMG_0292_15488517.jpeg"
                  alt="ETS DJALOUDI FARES"
                  loading="eager"
                  decoding="sync"
                  fetchPriority="high"
                  draggable={false}
                  className="pointer-events-none absolute left-1/2 top-1/2 max-w-none select-none"
                  style={{
                    width: '121.2%',
                    height: '121.7%',
                    transform: 'translate(-49.95%, -53.70%)',
                  }}
                />
              </div>

              {/* High-resolution typographic brand wordmark faithful to attached brand reference */}
              <div dir="ltr" className="flex flex-col items-center text-center">
                <div
                  className="font-display text-[26px] sm:text-[34px] font-black tracking-[0.025em] leading-[1.06]"
                  style={{ color: isLight ? '#DC2626' : '#EF4444' }}
                >
                  ETS DJALOUDI FARES
                </div>
                <div
                  className="mt-1 text-base sm:text-xl font-bold tracking-[0.045em] leading-tight"
                  style={{ color: isLight ? '#182230' : '#F4F4F5' }}
                >
                  service extincteurs est
                </div>
                <div
                  className="mt-1 text-xs sm:text-sm font-semibold tracking-[0.14em] leading-tight"
                  style={{ color: isLight ? '#475569' : '#A1A1AA' }}
                >
                  safety dz
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Crimson hairline accent & reassuring personalized company message */}
        <div className="see-cws-accent-line mt-2 h-[2px] w-28 sm:w-36 rounded-full bg-gradient-to-r from-transparent via-red-600 to-transparent" />

        <div className="see-cws-welcome-copy mt-5 flex flex-col items-center text-center space-y-2.5 max-w-xl">
          {cleanCompanyName && (
            <p
              className={`text-sm sm:text-base font-bold ${
                isLight ? 'text-slate-700' : 'text-zinc-300'
              }`}
            >
              {lang === 'ar' ? 'مرحباً بمؤسسة ' : 'Bienvenue, '}
              <span className={isLight ? 'text-slate-950' : 'text-white'}>
                <BidiText text={cleanCompanyName} />
              </span>
            </p>
          )}

          <p
            className={`font-display text-lg sm:text-2xl font-extrabold leading-relaxed tracking-tight ${
              isLight ? 'text-[#0F172A]' : 'text-white'
            }`}
          >
            {reassuranceText}
          </p>
        </div>
      </div>

      {/* Subtle corner skip control ("تخطي") */}
      <button
        type="button"
        onClick={triggerExit}
        className={`see-press fixed bottom-[max(1.25rem,env(safe-area-inset-bottom,0px))] end-[max(1.25rem,env(safe-area-inset-end,0px))] z-10 inline-flex items-center justify-center rounded-xl border px-3.5 py-2 text-xs font-bold min-h-[42px] whitespace-nowrap cursor-pointer transition-colors ${
          isLight
            ? 'border-slate-300/90 bg-white/90 text-slate-700 hover:border-red-500/60 hover:text-slate-950 shadow-sm'
            : 'border-zinc-800 bg-zinc-900/85 text-zinc-300 hover:border-red-500/60 hover:text-white'
        }`}
      >
        <span>{skipLabel}</span>
      </button>

      {/* Hairline progress indicator */}
      <div
        aria-hidden="true"
        className={`pointer-events-none absolute bottom-0 inset-x-0 h-[2px] ${
          isLight ? 'bg-slate-200/80' : 'bg-zinc-900'
        }`}
      >
        <div className="see-cws-progress-bar h-full w-full bg-red-600" />
      </div>
    </div>
  );
};
