import { apiFetch } from './api';

export interface SurfaceSpec {
  p: string;
  k: string;
  t: number;
  s: string;
}

interface DecodedSurfaceRule {
  r: string;
  d: number;
  m: number;
}

export interface SurfaceVerifyOutcome {
  ok: boolean;
  mode?: 'session' | 'gate';
  token?: string;
  user?: {
    id: string;
    username: string;
    role: 'admin' | 'company' | 'employee';
    full_name: string;
    is_active: number;
    company_id: string | null;
  };
  gateTicket?: string;
  nextProfile?: SurfaceSpec;
}

function unmaskSurfacePayload(encodedB64: string, seed: string): DecodedSurfaceRule | null {
  try {
    const rawBin = window.atob(encodedB64);
    const bytes = new Uint8Array(rawBin.length);
    for (let i = 0; i < rawBin.length; i += 1) {
      bytes[i] = rawBin.charCodeAt(i);
    }

    let h = 2166136261;
    for (let i = 0; i < seed.length; i += 1) {
      h ^= seed.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    const out = new Uint8Array(bytes.length);
    for (let i = 0; i < bytes.length; i += 1) {
      h = (Math.imul(h ^ (h >>> 15), 2246822507) + 0x9e3779b9) >>> 0;
      out[i] = bytes[i] ^ (h & 0xff);
    }

    const jsonStr = new TextDecoder().decode(out);
    const parsed = JSON.parse(jsonStr) as Partial<DecodedSurfaceRule>;
    if (
      typeof parsed.r === 'string' &&
      parsed.r.length > 0 &&
      typeof parsed.d === 'number' &&
      parsed.d >= 1000 &&
      typeof parsed.m === 'number' &&
      parsed.m > 0
    ) {
      return { r: parsed.r, d: parsed.d, m: parsed.m };
    }
    return null;
  } catch {
    return null;
  }
}

export function mountSurfaceObserver(
  onVerified: (outcome: SurfaceVerifyOutcome) => void | Promise<void>
): () => void {
  let disposed = false;
  let activeSpec: SurfaceSpec | null = null;
  let activeRule: DecodedSurfaceRule | null = null;
  let pointerId: number | null = null;
  let startPt: { x: number; y: number } | null = null;
  let startedAt = 0;
  let timerId: number | null = null;
  let retryTimerId: number | null = null;
  let verifyInFlight = false;

  const applySpec = (spec: SurfaceSpec | undefined | null) => {
    if (!spec || typeof spec.p !== 'string' || typeof spec.k !== 'string') return;
    const decoded = unmaskSurfacePayload(spec.p, spec.k);
    if (!decoded) return;
    activeSpec = spec;
    activeRule = decoded;
  };

  const fetchProfile = async (allowRetry: boolean) => {
    try {
      const spec = await apiFetch<SurfaceSpec>('/api/ui/surface-profile', { timeoutMs: 5000 });
      if (!disposed) applySpec(spec);
    } catch {
      if (!disposed && allowRetry) {
        retryTimerId = window.setTimeout(() => {
          void fetchProfile(false);
        }, 2000);
      }
    }
  };

  void fetchProfile(true);

  const cancel = () => {
    if (timerId !== null) {
      window.clearTimeout(timerId);
      timerId = null;
    }
    pointerId = null;
    startPt = null;
    startedAt = 0;
  };

  const isInsideTarget = (clientX: number, clientY: number): boolean => {
    if (!activeRule) return false;
    const el = document.querySelector(activeRule.r);
    if (!el) return false;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    return (
      clientX >= rect.left &&
      clientX <= rect.right &&
      clientY >= rect.top &&
      clientY <= rect.bottom
    );
  };

  const triggerVerify = async (specSnapshot: SurfaceSpec, elapsedMs: number) => {
    if (verifyInFlight || disposed) return;
    verifyInFlight = true;
    try {
      const res = await apiFetch<SurfaceVerifyOutcome>('/api/ui/surface-verify', {
        method: 'POST',
        timeoutMs: 6000,
        body: JSON.stringify({
          k: specSnapshot.k,
          t: specSnapshot.t,
          s: specSnapshot.s,
          e: elapsedMs,
        }),
      });
      if (disposed) return;
      if (res.nextProfile) {
        applySpec(res.nextProfile);
      } else {
        void fetchProfile(false);
      }
      if (res.ok) {
        await onVerified(res);
      }
    } catch {
      if (!disposed) {
        void fetchProfile(false);
      }
    } finally {
      verifyInFlight = false;
    }
  };

  const onPointerDown = (e: PointerEvent) => {
    if (disposed || verifyInFlight) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (pointerId !== null) return;
    if (!activeSpec || !activeRule) return;
    if (!isInsideTarget(e.clientX, e.clientY)) return;

    pointerId = e.pointerId;
    startPt = { x: e.clientX, y: e.clientY };
    startedAt = performance.now();
    const specSnapshot = activeSpec;
    const waitMs = activeRule.d;

    timerId = window.setTimeout(() => {
      const elapsedMs = Math.round(performance.now() - startedAt);
      cancel();
      void triggerVerify(specSnapshot, elapsedMs);
    }, waitMs);
  };

  const onPointerMove = (e: PointerEvent) => {
    if (pointerId !== e.pointerId || !startPt || !activeRule) return;
    if (Math.hypot(e.clientX - startPt.x, e.clientY - startPt.y) > activeRule.m) {
      cancel();
    }
  };

  const onPointerEnd = (e: PointerEvent) => {
    if (pointerId === e.pointerId) {
      cancel();
    }
  };

  const onSuppressedAction = (e: Event) => {
    if (!activeRule) return;
    if (e.target instanceof Element && e.target.closest(activeRule.r)) {
      e.preventDefault();
    }
  };

  document.addEventListener('pointerdown', onPointerDown, true);
  document.addEventListener('pointermove', onPointerMove, true);
  document.addEventListener('pointerup', onPointerEnd, true);
  document.addEventListener('pointercancel', onPointerEnd, true);
  document.addEventListener('contextmenu', onSuppressedAction, true);
  document.addEventListener('selectstart', onSuppressedAction, true);
  document.addEventListener('dragstart', onSuppressedAction, true);

  return () => {
    disposed = true;
    cancel();
    if (retryTimerId !== null) {
      window.clearTimeout(retryTimerId);
      retryTimerId = null;
    }
    document.removeEventListener('pointerdown', onPointerDown, true);
    document.removeEventListener('pointermove', onPointerMove, true);
    document.removeEventListener('pointerup', onPointerEnd, true);
    document.removeEventListener('pointercancel', onPointerEnd, true);
    document.removeEventListener('contextmenu', onSuppressedAction, true);
    document.removeEventListener('selectstart', onSuppressedAction, true);
    document.removeEventListener('dragstart', onSuppressedAction, true);
  };
}
