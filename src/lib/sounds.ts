// Authentic high-clarity audio notification engine for mobile (iOS/Android) & desktop.
// Uses real mastered MP3 files stored locally in /public/sounds/:
// - new_order    -> Authentic Shopify "Ka-Ching!" (new maintenance & new cylinder orders for Admin)
// - periodic_due -> Authentic iPhone SMS Tri-Tone (6-month periodic alerts & company requests for Admin, order assignments for Employee)
// - complaint       -> Distinct 3-beat Executive Attention Chime (new company complaint/note for Admin)
// - payment_overdue -> Distinct resonant financial alert chime (private company unpaid >3 days for Admin)

export type NotificationSoundKind = 'new_order' | 'periodic_due' | 'complaint' | 'payment_overdue';

const SOUND_URLS: Record<NotificationSoundKind, string> = {
  new_order: '/sounds/shopify-order.mp3?v=2',
  periodic_due: '/sounds/periodic-alert.mp3?v=2',
  complaint: '/sounds/complaint-alert.mp3?v=1',
  payment_overdue: '/sounds/payment-overdue-alert.mp3?v=1',
};

const ALL_KINDS: NotificationSoundKind[] = [
  'new_order',
  'periodic_due',
  'complaint',
  'payment_overdue',
];

let sharedAudioCtx: AudioContext | null = null;
let unlockListenersAttached = false;
let activeUnlockKinds: NotificationSoundKind[] = [];
let activeUnlockCleanup: (() => void) | null = null;

const decodedBuffers: Partial<Record<NotificationSoundKind, AudioBuffer>> = {};
const decodePromises: Partial<Record<NotificationSoundKind, Promise<AudioBuffer | null>>> = {};
const htmlAudioCache: Partial<Record<NotificationSoundKind, HTMLAudioElement>> = {};

function getAudioContextCtor(): typeof AudioContext | null {
  if (typeof window === 'undefined') return null;
  return (
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext ||
    null
  );
}

function getOrCreateAudioContext(): AudioContext | null {
  const Ctor = getAudioContextCtor();
  if (!Ctor) return null;
  if (!sharedAudioCtx || sharedAudioCtx.state === 'closed') {
    sharedAudioCtx = new Ctor();
  }
  return sharedAudioCtx;
}

function getOrCreateHtmlAudio(kind: NotificationSoundKind): HTMLAudioElement | null {
  if (typeof Audio === 'undefined') return null;
  if (!htmlAudioCache[kind]) {
    const el = new Audio(SOUND_URLS[kind]);
    el.preload = 'none';
    el.volume = 1.0;
    htmlAudioCache[kind] = el;
  }
  return htmlAudioCache[kind]!;
}

async function ensureDecodedBuffer(
  ctx: AudioContext,
  kind: NotificationSoundKind
): Promise<AudioBuffer | null> {
  if (decodedBuffers[kind]) {
    return decodedBuffers[kind]!;
  }
  if (decodePromises[kind]) {
    return decodePromises[kind]!;
  }

  const promise = (async () => {
    try {
      const res = await fetch(SOUND_URLS[kind], { cache: 'force-cache' });
      if (!res.ok) return null;
      const arrayBuffer = await res.arrayBuffer();
      const buffer = await ctx.decodeAudioData(arrayBuffer.slice(0));
      decodedBuffers[kind] = buffer;
      return buffer;
    } catch {
      return null;
    } finally {
      delete decodePromises[kind];
    }
  })();

  decodePromises[kind] = promise;
  return promise;
}

/**
 * Silently unlocks Web Audio API via a 1-sample silent PCM buffer on user gesture
 * and pre-decodes ONLY the requested notification sound buffers into memory.
 * Never calls HTMLAudioElement.play() during unlock so mobile browsers never play MP3s on tap.
 */
export function unlockNotificationAudio(kinds: NotificationSoundKind[] = ALL_KINDS): void {
  if (typeof window === 'undefined' || kinds.length === 0) return;

  try {
    const ctx = getOrCreateAudioContext();
    if (ctx) {
      if (ctx.state === 'suspended') {
        void ctx.resume().catch(() => {});
      }
      const silent = ctx.createBuffer(1, 1, 22050);
      const src = ctx.createBufferSource();
      src.buffer = silent;
      src.connect(ctx.destination);
      src.start(0);

      for (const kind of kinds) {
        void ensureDecodedBuffer(ctx, kind);
      }
    }
  } catch {
    // Ignore unlock error
  }
}

export function initAudioUnlockListeners(kinds: NotificationSoundKind[] = ALL_KINDS): () => void {
  if (typeof window === 'undefined' || kinds.length === 0) {
    return () => {};
  }

  if (activeUnlockCleanup) {
    activeUnlockCleanup();
    activeUnlockCleanup = null;
  }

  activeUnlockKinds = [...kinds];
  unlockListenersAttached = true;

  const detach = () => {
    window.removeEventListener('pointerdown', handleGesture, true);
    window.removeEventListener('touchstart', handleGesture, true);
    window.removeEventListener('keydown', handleGesture, true);
    window.removeEventListener('click', handleGesture, true);
    unlockListenersAttached = false;
  };

  const handleGesture = () => {
    unlockNotificationAudio(activeUnlockKinds);
    detach();
  };

  window.addEventListener('pointerdown', handleGesture, true);
  window.addEventListener('touchstart', handleGesture, true);
  window.addEventListener('keydown', handleGesture, true);
  window.addEventListener('click', handleGesture, true);

  const cleanup = () => {
    if (unlockListenersAttached) {
      detach();
    }
    activeUnlockKinds = [];
    if (activeUnlockCleanup === cleanup) {
      activeUnlockCleanup = null;
    }
  };

  activeUnlockCleanup = cleanup;
  return cleanup;
}

function playViaHtmlAudio(kind: NotificationSoundKind): void {
  try {
    const el = getOrCreateHtmlAudio(kind);
    if (!el) return;
    el.muted = false;
    el.volume = 1.0;
    el.currentTime = 0;
    void el.play().catch(() => {
      try {
        const fresh = new Audio(SOUND_URLS[kind]);
        fresh.volume = 1.0;
        void fresh.play().catch(() => {});
      } catch {
        // Ignore autoplay rejection
      }
    });
  } catch {
    // Ignore HTMLAudio error
  }
}

function playTrack(kind: NotificationSoundKind, vibrationPattern: number[]): void {
  let handled = false;

  try {
    const ctx = getOrCreateAudioContext();
    if (ctx) {
      const startBuffer = (buffer: AudioBuffer) => {
        try {
          const source = ctx.createBufferSource();
          source.buffer = buffer;

          const gain = ctx.createGain();
          gain.gain.setValueAtTime(1.15, ctx.currentTime);

          const limiter = ctx.createDynamicsCompressor();
          limiter.threshold.setValueAtTime(-3, ctx.currentTime);
          limiter.knee.setValueAtTime(6, ctx.currentTime);
          limiter.ratio.setValueAtTime(10, ctx.currentTime);
          limiter.attack.setValueAtTime(0.002, ctx.currentTime);
          limiter.release.setValueAtTime(0.1, ctx.currentTime);

          source.connect(gain);
          gain.connect(limiter);
          limiter.connect(ctx.destination);
          source.start(0);
        } catch {
          playViaHtmlAudio(kind);
        }
      };

      const runPlayback = () => {
        const cached = decodedBuffers[kind];
        if (cached) {
          startBuffer(cached);
        } else {
          playViaHtmlAudio(kind);
          void ensureDecodedBuffer(ctx, kind);
        }
      };

      if (ctx.state === 'running') {
        runPlayback();
        handled = true;
      } else {
        void ctx
          .resume()
          .then(() => {
            if (ctx.state === 'running') {
              runPlayback();
            } else {
              playViaHtmlAudio(kind);
            }
          })
          .catch(() => {
            playViaHtmlAudio(kind);
          });
        handled = true;
      }
    }
  } catch {
    // Fall back to HTMLAudio below
  }

  if (!handled) {
    playViaHtmlAudio(kind);
  }

  try {
    if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
      navigator.vibrate(vibrationPattern);
    }
  } catch {
    // Ignore vibration errors on unsupported devices
  }
}

/** Authentic original Shopify "Ka-Ching!" sound for new maintenance & new cylinder orders (Admin) */
export function playNewOrderCashRegisterSound(): void {
  playTrack('new_order', [80, 45, 220]);
}

/** Authentic original iPhone SMS Tri-Tone sound for 6-month periodic maintenance due (Admin) */
export function playPeriodicMaintenanceAlertSound(): void {
  playTrack('periodic_due', [100, 55, 160]);
}

/** Authentic original iPhone SMS Tri-Tone sound for new company registration requests (Admin) */
export function playCompanyRequestSound(): void {
  playTrack('periodic_due', [100, 55, 160]);
}

/** Authentic original iPhone SMS Tri-Tone sound for newly assigned maintenance & cylinder delivery orders (Employee) */
export function playEmployeeAssignmentSound(): void {
  playTrack('periodic_due', [100, 55, 160]);
}

/** Distinct 3-beat executive chime for new company complaints / notes (Admin) */
export function playComplaintAlertSound(): void {
  playTrack('complaint', [90, 55, 90, 65, 180]);
}

/** Distinct financial overdue alert sound for private companies unpaid >3 days (Admin) */
export function playPaymentOverdueAlertSound(): void {
  playTrack('payment_overdue', [140, 70, 140, 80, 220]);
}

/** Deduplication helper so WS push + immediate dashboard refresh never double-play an employee assignment alert */
const soundedEmployeeOrders = new Map<string, number>();

export function shouldSoundEmployeeOrder(orderId?: string): boolean {
  const now = Date.now();
  // Prune expired entries
  for (const [key, ts] of soundedEmployeeOrders) {
    if (now - ts > 15_000) soundedEmployeeOrders.delete(key);
  }
  if (!orderId) return true;
  const prev = soundedEmployeeOrders.get(orderId);
  if (prev && now - prev < 15_000) {
    return false;
  }
  soundedEmployeeOrders.set(orderId, now);
  return true;
}

/** Backwards-compatible alias */
export function playNotificationChime(): void {
  playCompanyRequestSound();
}
