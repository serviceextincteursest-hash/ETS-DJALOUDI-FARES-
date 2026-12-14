import React, { useLayoutEffect, useRef } from 'react';

export type StageDirection = 'forward' | 'backward' | 'neutral';

export const SPECTRA_EASE: [number, number, number, number] = [0.22, 1, 0.36, 1];

export const SPECTRA_SPRING = {
  type: 'spring' as const,
  stiffness: 620,
  damping: 44,
  mass: 0.65,
};

export const SPECTRA_SNAPPY_SPRING = {
  type: 'spring' as const,
  stiffness: 740,
  damping: 50,
  mass: 0.55,
};

let activeAuraAnim: Animation | null = null;
let activeAuraEl: HTMLDivElement | null = null;
let themeTransitionTimer: number | null = null;

function cleanupThemeAura(): void {
  if (activeAuraAnim) {
    try {
      activeAuraAnim.cancel();
    } catch {
      // Ignore cancel error
    }
    activeAuraAnim = null;
  }
  if (activeAuraEl) {
    activeAuraEl.remove();
    activeAuraEl = null;
  }
}

function spawnThemeAuraPulse(x: number, y: number, targetTheme: 'light' | 'dark'): void {
  if (typeof document === 'undefined' || typeof window === 'undefined') return;
  cleanupThemeAura();

  const maxDim = Math.hypot(
    Math.max(x, window.innerWidth - x),
    Math.max(y, window.innerHeight - y)
  );
  const diameter = Math.max(420, Math.min(2200, maxDim * 1.45));

  const aura = document.createElement('div');
  aura.setAttribute('aria-hidden', 'true');
  aura.style.position = 'fixed';
  aura.style.left = `${x}px`;
  aura.style.top = `${y}px`;
  aura.style.width = `${diameter}px`;
  aura.style.height = `${diameter}px`;
  aura.style.borderRadius = '9999px';
  aura.style.pointerEvents = 'none';
  aura.style.zIndex = '2147483647';
  aura.style.willChange = 'transform, opacity';
  aura.style.background =
    targetTheme === 'light'
      ? 'radial-gradient(circle, rgba(251, 191, 36, 0.24) 0%, rgba(253, 224, 71, 0.09) 38%, rgba(255, 255, 255, 0) 68%)'
      : 'radial-gradient(circle, rgba(56, 189, 248, 0.22) 0%, rgba(99, 102, 241, 0.08) 38%, rgba(10, 10, 12, 0) 68%)';
  aura.style.transform = 'translate3d(-50%, -50%, 0) scale(0.06)';
  aura.style.opacity = '0';

  document.body.appendChild(aura);
  activeAuraEl = aura;

  if (typeof aura.animate !== 'function') {
    aura.remove();
    activeAuraEl = null;
    return;
  }

  try {
    const anim = aura.animate(
      [
        { opacity: 0.9, transform: 'translate3d(-50%, -50%, 0) scale(0.06)' },
        { opacity: 0, transform: 'translate3d(-50%, -50%, 0) scale(1)' },
      ],
      {
        duration: 320,
        easing: 'cubic-bezier(0.16, 1, 0.3, 1)',
        fill: 'forwards',
      }
    );
    activeAuraAnim = anim;

    const finalize = () => {
      if (activeAuraAnim === anim) activeAuraAnim = null;
      if (activeAuraEl === aura) activeAuraEl = null;
      aura.remove();
    };
    anim.onfinish = finalize;
    anim.oncancel = finalize;
  } catch {
    aura.remove();
    if (activeAuraEl === aura) activeAuraEl = null;
  }
}

/**
 * Silky, 100% crash-proof theme transition using lightweight surface color
 * interpolation + directional GPU radial glow pulse from the clicked toggle.
 * Never invokes flushSync or ViewTransition APIs, making rapid spamming completely safe.
 */
export function runLiquidThemeReveal(
  triggerEl: HTMLElement | null,
  applyThemeChange: () => void,
  nextTheme?: 'light' | 'dark'
): void {
  if (typeof document === 'undefined' || typeof window === 'undefined') {
    applyThemeChange();
    return;
  }

  const prefersReduced =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const resolvedNextTheme: 'light' | 'dark' =
    nextTheme ??
    (document.documentElement.dataset.theme === 'light' ? 'dark' : 'light');

  if (prefersReduced) {
    cleanupThemeAura();
    applyThemeChange();
    return;
  }

  if (themeTransitionTimer !== null) {
    window.clearTimeout(themeTransitionTimer);
    themeTransitionTimer = null;
  }

  document.documentElement.classList.add('see-theme-transitioning');
  applyThemeChange();

  try {
    const rect = triggerEl?.getBoundingClientRect();
    const x = rect ? rect.left + rect.width / 2 : window.innerWidth / 2;
    const y = rect ? rect.top + rect.height / 2 : 28;
    spawnThemeAuraPulse(x, y, resolvedNextTheme);
  } catch {
    // Non-fatal visual glow fallback
  }

  themeTransitionTimer = window.setTimeout(() => {
    document.documentElement.classList.remove('see-theme-transitioning');
    themeTransitionTimer = null;
  }, 240);
}

export function getOrderedStageDirection<T extends string | number>(
  prevKey: T | null | undefined,
  nextKey: T,
  order: readonly T[]
): StageDirection {
  if (prevKey === undefined || prevKey === null || prevKey === nextKey) {
    return 'neutral';
  }
  const prevIdx = order.indexOf(prevKey);
  const nextIdx = order.indexOf(nextKey);
  if (prevIdx === -1 || nextIdx === -1 || prevIdx === nextIdx) {
    return 'neutral';
  }
  return nextIdx > prevIdx ? 'forward' : 'backward';
}

export interface OrderedStagePanelProps<T extends string | number> {
  stageKey: T;
  order: readonly T[];
  axis?: 'horizontal' | 'vertical';
  animateOnMount?: boolean;
  className?: string;
  children: React.ReactNode;
}

/**
 * Transitions views dynamically along their ordered sequence using zero-reflow
 * GPU Web Animations (`el.animate`) so rapid button clicks interrupt smoothly
 * without synchronous layout thrashing or lingering `transform` layers.
 */
export function OrderedStagePanel<T extends string | number>({
  stageKey,
  order,
  axis = 'horizontal',
  animateOnMount = false,
  className = '',
  children,
}: OrderedStagePanelProps<T>): React.ReactElement {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const prevStageRef = useRef<T | null>(animateOnMount ? null : stageKey);
  const activeAnimRef = useRef<Animation | null>(null);

  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const prevKey = prevStageRef.current;
    prevStageRef.current = stageKey;

    if (prevKey === stageKey) {
      return;
    }

    const prefersReduced =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if (prefersReduced || typeof el.animate !== 'function') {
      return;
    }

    if (activeAnimRef.current) {
      try {
        activeAnimRef.current.cancel();
      } catch {
        // Ignore cancel errors
      }
      activeAnimRef.current = null;
    }

    const direction = getOrderedStageDirection(prevKey, stageKey, order);
    const isRtl =
      typeof document !== 'undefined' &&
      document.documentElement.dir === 'rtl';
    const dirSign = isRtl ? -1 : 1;

    let startTransform = 'translate3d(0, 8px, 0)';
    if (axis === 'vertical') {
      startTransform =
        direction === 'forward'
          ? 'translate3d(0, 12px, 0)'
          : direction === 'backward'
          ? 'translate3d(0, -12px, 0)'
          : 'translate3d(0, 8px, 0)';
    } else if (direction === 'forward') {
      startTransform = `translate3d(${dirSign * 12}px, 0, 0)`;
    } else if (direction === 'backward') {
      startTransform = `translate3d(${dirSign * -12}px, 0, 0)`;
    }

    try {
      const anim = el.animate(
        [
          { opacity: 0, transform: startTransform },
          { opacity: 1, transform: 'translate3d(0, 0, 0)' },
        ],
        {
          duration: 240,
          easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
          fill: 'none',
        }
      );
      activeAnimRef.current = anim;
      anim.onfinish = () => {
        if (activeAnimRef.current === anim) {
          activeAnimRef.current = null;
        }
      };
      anim.oncancel = () => {
        if (activeAnimRef.current === anim) {
          activeAnimRef.current = null;
        }
      };
    } catch {
      // Graceful no-op fallback
    }
  }, [stageKey, axis, order]);

  useLayoutEffect(() => {
    return () => {
      if (activeAnimRef.current) {
        try {
          activeAnimRef.current.cancel();
        } catch {
          // Ignore cancel errors
        }
        activeAnimRef.current = null;
      }
    };
  }, []);

  return React.createElement(
    'div',
    {
      ref: containerRef,
      className,
    },
    children
  );
}
