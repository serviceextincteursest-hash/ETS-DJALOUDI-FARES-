import React, { useMemo } from 'react';
import {
  ALGERIA_MAP_VIEWBOX,
  ALGERIA_OUTER_SVG_PATH,
  ALGERIA_WILAYA_SVG_PATHS,
  CONSTANTINE_HQ_POINT,
  COVERED_WILAYA_POINTS,
} from '../lib/algeriaStaticMap';
import type { Lang, Theme, WilayaClientInfo } from '../i18n';

interface AlgeriaStaticMapProps {
  lang: Lang;
  theme: Theme;
  wilayas: WilayaClientInfo[];
  selectedCode?: string;
  onSelectWilaya?: (code: string) => void;
}

export const AlgeriaStaticMap: React.FC<AlgeriaStaticMapProps> = ({
  lang,
  theme,
  wilayas,
  selectedCode = '25',
  onSelectWilaya,
}) => {
  const isLight = theme === 'light';

  const coveredMap = useMemo(() => {
    const map = new Map<string, WilayaClientInfo>();
    for (const w of wilayas) {
      map.set(w.code, w);
    }
    return map;
  }, [wilayas]);

  const unservedWilayas = useMemo(
    () => ALGERIA_WILAYA_SVG_PATHS.filter((w) => !coveredMap.has(w.code)),
    [coveredMap]
  );

  const servedWilayas = useMemo(
    () => ALGERIA_WILAYA_SVG_PATHS.filter((w) => coveredMap.has(w.code)),
    [coveredMap]
  );

  const markers = useMemo(
    () =>
      wilayas
        .map((w) => {
          const pt = COVERED_WILAYA_POINTS[w.code];
          if (!pt) return null;
          return {
            wilaya: w,
            x: pt.x,
            y: pt.y,
            isHq: w.code === '25' || pt.isHq,
          };
        })
        .filter((m): m is NonNullable<typeof m> => m !== null)
        .sort((a, b) => Number(a.isHq) - Number(b.isHq)),
    [wilayas]
  );

  const palette = isLight
    ? {
        landFill: '#e2e8f0',
        landStroke: '#94a3b8',
        outerStroke: '#475569',
        servedFill: '#fecaca',
        servedSelectedFill: '#fca5a5',
        servedStroke: '#b91c1c',
        servedSelectedStroke: '#991b1b',
        pinFill: '#7f1d1d',
        pinStroke: '#ffffff',
        dotFill: '#991b1b',
        dotStroke: '#ffffff',
      }
    : {
        landFill: '#1e2028',
        landStroke: '#3f3f4e',
        outerStroke: '#a1a1aa',
        servedFill: 'rgba(248, 113, 113, 0.34)',
        servedSelectedFill: 'rgba(239, 68, 68, 0.52)',
        servedStroke: '#b91c1c',
        servedSelectedStroke: '#dc2626',
        pinFill: '#7f1d1d',
        pinStroke: '#ffffff',
        dotFill: '#b91c1c',
        dotStroke: '#ffffff',
      };

  const handleSelect = (code: string) => {
    onSelectWilaya?.(code);
  };

  return (
    <svg
      viewBox={`0 0 ${ALGERIA_MAP_VIEWBOX.width} ${ALGERIA_MAP_VIEWBOX.height}`}
      preserveAspectRatio="xMidYMid meet"
      role="img"
      aria-label={
        lang === 'ar'
          ? 'خريطة الجزائر توضح الولايات المخدومة'
          : 'Carte d’Algérie indiquant les wilayas couvertes'
      }
      className="select-none w-[270px] sm:w-[320px] lg:w-[340px] h-auto max-w-full block"
    >
      {/* Unserved Algerian Wilayas */}
      <g>
        {unservedWilayas.map((w) => (
          <path
            key={w.code || w.d.slice(0, 16)}
            d={w.d}
            fill={palette.landFill}
            stroke={palette.landStroke}
            strokeWidth={0.85}
            strokeLinejoin="round"
          />
        ))}
      </g>

      {/* Outer Silhouette Border of Algeria */}
      <path
        d={ALGERIA_OUTER_SVG_PATH}
        fill="none"
        stroke={palette.outerStroke}
        strokeWidth={1.45}
        strokeLinejoin="round"
        strokeLinecap="round"
        pointerEvents="none"
      />

      {/* Served Wilayas: Light Red Fill + Darker Red Borders (Clickable) */}
      <g>
        {servedWilayas.map((w) => {
          const isSelected = w.code === selectedCode;
          return (
            <path
              key={w.code}
              d={w.d}
              fill={isSelected ? palette.servedSelectedFill : palette.servedFill}
              stroke={isSelected ? palette.servedSelectedStroke : palette.servedStroke}
              strokeWidth={isSelected ? 2.1 : 1.55}
              strokeLinejoin="round"
              className="cursor-pointer transition-colors duration-150"
              onClick={() => handleSelect(w.code)}
            />
          );
        })}
      </g>

      {/* Accurate Geographic Markers + Tiny HQ Location Pin for Constantine */}
      <g>
        {markers.map((marker) => {
          const { wilaya, x, y, isHq } = marker;
          const isSelected = wilaya.code === selectedCode;

          if (isHq) {
            return (
              <g
                key={wilaya.code}
                transform={`translate(${CONSTANTINE_HQ_POINT.x}, ${CONSTANTINE_HQ_POINT.y})`}
                role="button"
                tabIndex={0}
                aria-label={lang === 'ar' ? wilaya.nameAr : wilaya.nameFr}
                aria-pressed={isSelected}
                className="cursor-pointer focus:outline-none"
                onClick={() => handleSelect(wilaya.code)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    handleSelect(wilaya.code);
                  }
                }}
              >
                <circle r={7} fill="transparent" />
                {isSelected && (
                  <circle
                    cx={0}
                    cy={-4}
                    r={6.4}
                    fill="none"
                    stroke={palette.pinStroke}
                    strokeWidth={0.9}
                    strokeOpacity={0.7}
                  />
                )}
                <path
                  d="M0,0 C-2.2,-2.8 -3.8,-4.9 -3.8,-6.9 A3.8,3.8 0 1,1 3.8,-6.9 C3.8,-4.9 2.2,-2.8 0,0 Z"
                  fill={palette.pinFill}
                  stroke={palette.pinStroke}
                  strokeWidth={0.95}
                  strokeLinejoin="round"
                />
                <circle cx={0} cy={-6.9} r={1.35} fill="#ffffff" />
              </g>
            );
          }

          return (
            <g
              key={wilaya.code}
              transform={`translate(${x}, ${y})`}
              role="button"
              tabIndex={0}
              aria-label={lang === 'ar' ? wilaya.nameAr : wilaya.nameFr}
              aria-pressed={isSelected}
              className="cursor-pointer focus:outline-none"
              onClick={() => handleSelect(wilaya.code)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  handleSelect(wilaya.code);
                }
              }}
            >
              <circle r={5.5} fill="transparent" />
              {isSelected && (
                <circle
                  r={4.2}
                  fill="none"
                  stroke={palette.pinStroke}
                  strokeWidth={0.95}
                  strokeOpacity={0.9}
                />
              )}
              <circle
                r={isSelected ? 2.8 : 2.0}
                fill={palette.dotFill}
                stroke={palette.dotStroke}
                strokeWidth={0.8}
              />
            </g>
          );
        })}
      </g>
    </svg>
  );
};
