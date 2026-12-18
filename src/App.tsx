import { MotionConfig } from 'motion/react';
import {
  Component,
  lazy,
  type ReactNode,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { BrandLoadingScreen } from './components/BrandLoadingScreen';
import { CompanyWelcomeSequence } from './components/CompanyWelcomeSequence';
import { LandingPortal } from './components/LandingPortal';
import { OfflineIndicator } from './components/OfflineIndicator';
import { DEFAULT_WILAYAS, type Lang, type Theme, type WilayaClientInfo } from './i18n';
import {
  apiFetch,
  getStoredToken,
  initAudioUnlockListeners,
  playCompanyRequestSound,
  playComplaintAlertSound,
  playEmployeeAssignmentSound,
  playNewOrderCashRegisterSound,
  playPaymentOverdueAlertSound,
  playPeriodicMaintenanceAlertSound,
  shouldSoundEmployeeOrder,
  registerUnauthorizedHandler,
  setStoredToken,
} from './lib/api';
import {
  clearDeviceKeyRecord,
  getDeviceKeyRecord,
  performDeviceKeyLogin,
  setDeviceKeyAutoResume,
} from './lib/deviceRemember';
import {
  clearChunkReloadCounter,
  isEmbeddedIframe,
  performCacheBustedReload,
  retryDynamicImport,
} from './lib/lazyWithRetry';
import { useGlobalMobileKeyboardVisibility } from './lib/mobileKeyboardFocus';
import { useGlobalModalTouchLock } from './lib/modalLock';
import { useGlobalNoticeAutoScroll } from './lib/scrollNotice';
import { OrderedStagePanel } from './lib/stageMotion';
import { mountSurfaceObserver } from './lib/viewportSync';

const PORTAL_STAGE_ORDER = ['landing', 'dashboard'] as const;

const loadAdminDashboard = () =>
  retryDynamicImport(() =>
    import('./components/AdminDashboard').then((m) => ({ default: m.AdminDashboard }))
  );
const loadAdminLoginGate = () =>
  retryDynamicImport(() =>
    import('./components/AdminLoginGate').then((m) => ({ default: m.AdminLoginGate }))
  );
const loadCompanyDashboard = () =>
  retryDynamicImport(() =>
    import('./components/CompanyDashboard').then((m) => ({ default: m.CompanyDashboard }))
  );
const loadEmployeeDashboard = () =>
  retryDynamicImport(() =>
    import('./components/EmployeeDashboard').then((m) => ({ default: m.EmployeeDashboard }))
  );

const AdminDashboard = lazy(loadAdminDashboard);
const AdminLoginGate = lazy(loadAdminLoginGate);
const CompanyDashboard = lazy(loadCompanyDashboard);
const EmployeeDashboard = lazy(loadEmployeeDashboard);

function isSafeToAutoReloadNow(): boolean {
  if (typeof document === 'undefined') return false;
  const activeEl = document.activeElement as HTMLElement | null;
  if (
    activeEl &&
    (activeEl.tagName === 'INPUT' ||
      activeEl.tagName === 'TEXTAREA' ||
      activeEl.tagName === 'SELECT' ||
      activeEl.isContentEditable)
  ) {
    return false;
  }
  if (document.querySelector('[data-modal-overlay="true"]')) {
    return false;
  }
  return true;
}

function shouldReloadForBuildChange(
  prevId: string | null,
  nextId: string | null
): boolean {
  if (!prevId || !nextId || prevId === nextId) return false;
  const [, prevDist] = prevId.split(':');
  const [, nextDist] = nextId.split(':');
  if (prevDist && prevDist !== 'vite' && nextDist && nextDist !== 'vite' && prevDist !== nextDist) {
    return true;
  }
  return false;
}

function ChunkLoadingFallback({ lang }: { lang: Lang }) {
  const [showSlowRecovery, setShowSlowRecovery] = useState(false);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setShowSlowRecovery(true);
    }, 6000);
    return () => window.clearTimeout(timer);
  }, []);

  return (
    <BrandLoadingScreen
      lang={lang}
      statusAr="جارٍ فتح لوحة التحكم..."
      statusFr="Ouverture du tableau de bord..."
      showSlowRecovery={showSlowRecovery}
      onRetry={() => performCacheBustedReload(true)}
    />
  );
}

interface DashboardBoundaryProps {
  lang: Lang;
  theme: Theme;
  resetKey: string;
  children: ReactNode;
}

class DashboardChunkBoundary extends Component<
  DashboardBoundaryProps,
  { hasError: boolean }
> {
  state = { hasError: false };

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  componentDidUpdate(prevProps: DashboardBoundaryProps) {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false });
    }
  }

  componentDidCatch(error: Error) {
    console.error('Dashboard chunk/render error:', error);
  }

  render() {
    if (this.state.hasError) {
      const isLight = this.props.theme === 'light';
      return (
        <div
          className={`min-h-screen min-h-[100dvh] flex flex-col items-center justify-center gap-4 p-6 text-center ${
            isLight ? 'bg-[#F4F5F7] text-zinc-900' : 'bg-[#0A0A0C] text-zinc-100'
          }`}
        >
          <div dir="ltr" className="leading-tight">
            <p className="text-base font-extrabold">ETS DJALOUDI FARES</p>
            <p className="text-xs opacity-60">Service Extincteurs Est</p>
          </div>
          <p className="max-w-sm text-sm opacity-80">
            {this.props.lang === 'ar'
              ? 'تعذر تحميل الواجهة بسبب انقطاع مؤقت في الشبكة أو تحديث المنصة.'
              : 'Le chargement a été interrompu suite à une coupure réseau ou une mise à jour.'}
          </p>
          <div className="flex flex-wrap items-center justify-center gap-3">
            <button
              type="button"
              onClick={() => this.setState({ hasError: false })}
              className="rounded-xl border border-zinc-500/30 px-4 py-2 text-sm font-semibold hover:bg-zinc-500/10"
            >
              {this.props.lang === 'ar' ? 'إعادة المحاولة' : 'Réessayer'}
            </button>
            <button
              type="button"
              onClick={() => performCacheBustedReload(true)}
              className="rounded-xl bg-red-600 px-5 py-2 text-sm font-semibold text-white hover:bg-red-700"
            >
              {this.props.lang === 'ar' ? 'تحديث الصفحة' : 'Actualiser'}
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

interface CurrentUser {
  id: string;
  username: string;
  role: 'admin' | 'company' | 'employee';
  full_name: string;
  is_active: number;
  company_id: string | null;
}

interface ForcedLogoutNotice {
  role: 'admin' | 'company' | 'employee';
  messageAr: string;
  messageFr: string;
}

const RESUME_PAUSE_STORAGE_KEY = 'see_resume_paused';

function isResumePaused(): boolean {
  try {
    return (
      localStorage.getItem(RESUME_PAUSE_STORAGE_KEY) === '1' ||
      localStorage.getItem('see_admin_remember_paused') === '1'
    );
  } catch {
    return false;
  }
}

function setResumePaused(paused: boolean): void {
  try {
    localStorage.removeItem('see_admin_remember_paused');
    if (paused) {
      localStorage.setItem(RESUME_PAUSE_STORAGE_KEY, '1');
    } else {
      localStorage.removeItem(RESUME_PAUSE_STORAGE_KEY);
    }
  } catch {
    // Ignore storage error
  }
}

export default function App() {
  const [lang, setLang] = useState<Lang>(() => {
    try {
      const saved = localStorage.getItem('see_lang');
      return saved === 'fr' ? 'fr' : 'ar';
    } catch {
      return 'ar';
    }
  });
  const [theme, setTheme] = useState<Theme>(() => {
    try {
      localStorage.removeItem('see_theme');
      const saved = localStorage.getItem('see_theme_pref_v2');
      return saved === 'dark' ? 'dark' : 'light';
    } catch {
      return 'light';
    }
  });
  const [user, setUser] = useState<CurrentUser | null>(null);
  const [forcedLogoutNotice, setForcedLogoutNotice] = useState<ForcedLogoutNotice | null>(null);
  const [wilayas, setWilayas] = useState<WilayaClientInfo[]>(DEFAULT_WILAYAS);
  const [booting, setBooting] = useState<boolean>(true);
  const [gateTicket, setGateTicket] = useState<string | null>(null);
  const [lastSocketTick, setLastSocketTick] = useState(0);
  const [lastEmployeeAssignedEvent, setLastEmployeeAssignedEvent] = useState<{
    tick: number;
    type: 'maintenance' | 'cylinder';
    orderId?: string;
    serialNumber?: string;
  } | null>(null);
  const [companyWelcome, setCompanyWelcome] = useState<{
    companyName: string;
    key: number;
  } | null>(null);
  const [companyIntroHolding, setCompanyIntroHolding] = useState(false);
  const [companyRevealTick, setCompanyRevealTick] = useState(0);
  const wsRef = useRef<WebSocket | null>(null);
  const wsReconnectNowRef = useRef<(() => void) | null>(null);
  const userRoleRef = useRef<CurrentUser['role'] | null>(null);
  const bootBuildIdRef = useRef<string | null>(null);
  const pendingBuildReloadRef = useRef(false);
  const lastHiddenAtRef = useRef<number | null>(null);
  const lastWakeSyncAtRef = useRef(0);

  useGlobalModalTouchLock();
  useGlobalNoticeAutoScroll();
  useGlobalMobileKeyboardVisibility();

  useEffect(() => {
    (window as unknown as { __SEE_APP_MOUNTED__?: boolean }).__SEE_APP_MOUNTED__ = true;
    try {
      sessionStorage.removeItem('see_boot_retry_state');
    } catch {
      // Ignore storage error
    }
    const stabilityTimer = window.setTimeout(() => {
      clearChunkReloadCounter();
    }, 10_000);
    return () => window.clearTimeout(stabilityTimer);
  }, []);

  useEffect(() => {
    userRoleRef.current = user?.role ?? null;
  }, [user?.role]);

  const handleForcedSessionRevoked = useCallback((roleOverride?: CurrentUser['role'] | null) => {
    const activeRole = roleOverride ?? userRoleRef.current;
    setStoredToken(null);
    void clearDeviceKeyRecord().catch(() => {});
    setResumePaused(false);
    if (activeRole === 'employee' || activeRole === 'company') {
      setForcedLogoutNotice({
        role: activeRole,
        messageAr:
          'تم تحديث بيانات الدخول من طرف الإدارة أو إنهاء الجلسة. يرجى إدخال اسم المستخدم وكلمة السر الجديدة للمتابعة.',
        messageFr:
          'Vos identifiants ont été mis à jour par l’administration ou la session a pris fin. Veuillez saisir vos nouveaux identifiants.',
      });
    }
    setCompanyWelcome(null);
    setCompanyIntroHolding(false);
    setGateTicket(null);
    setUser(null);
  }, []);

  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
    try {
      localStorage.setItem('see_lang', lang);
    } catch {
      // Ignore storage error
    }
  }, [lang]);

  useLayoutEffect(() => {
    if (theme === 'light') {
      document.documentElement.dataset.theme = 'light';
    } else {
      delete document.documentElement.dataset.theme;
    }
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.setAttribute('content', theme === 'light' ? '#F4F5F7' : '#0A0A0C');
    }
  }, [theme]);

  const toggleLang = useCallback(() => {
    setLang((prev) => (prev === 'ar' ? 'fr' : 'ar'));
  }, []);

  const toggleTheme = useCallback(() => {
    setTheme((prev) => {
      const next: Theme = prev === 'dark' ? 'light' : 'dark';
      try {
        localStorage.setItem('see_theme_pref_v2', next);
      } catch {
        // Ignore storage error
      }
      return next;
    });
  }, []);

  useEffect(() => {
    let active = true;
    const bootFailsafe = window.setTimeout(() => {
      if (active) setBooting(false);
    }, 2800);

    async function init() {
      const healthPromise = apiFetch<{ buildId?: string }>(`/api/health?t=${Date.now()}`, {
        timeoutMs: 4000,
        noRetry: true,
        cache: 'no-store',
      })
        .then((health) => {
          if (active && typeof health?.buildId === 'string' && health.buildId.trim()) {
            bootBuildIdRef.current = health.buildId.trim();
          }
        })
        .catch(() => {
          // Non-critical health check
        });

      const wilayasPromise = apiFetch<{ wilayas: WilayaClientInfo[] }>('/api/wilayas', {
        timeoutMs: 6000,
      })
        .then((wRes) => {
          if (active && Array.isArray(wRes.wilayas) && wRes.wilayas.length > 0) {
            setWilayas(wRes.wilayas);
          }
        })
        .catch(() => {
          // Keep DEFAULT_WILAYAS fallback
        });

      const deviceRecordPromise = getDeviceKeyRecord().catch(() => null);

      const appCssPromise = new Promise<void>((resolve) => {
        if (typeof document === 'undefined' || typeof window === 'undefined') {
          resolve();
          return;
        }
        const win = window as unknown as {
          __SEE_APP_CSS_READY__?: boolean;
          __SEE_MARK_CSS_READY__?: () => void;
        };
        const cssLinks = Array.from(
          document.querySelectorAll('link[data-see-app-css="1"]')
        ) as HTMLLinkElement[];
        if (cssLinks.length === 0 || win.__SEE_APP_CSS_READY__) {
          for (const ln of cssLinks) {
            if (ln.media !== 'all') ln.media = 'all';
          }
          resolve();
          return;
        }
        let settled = false;
        const done = () => {
          if (settled) return;
          settled = true;
          window.clearTimeout(cssTimer);
          window.removeEventListener('see:app-css-ready', onReady);
          for (const ln of cssLinks) {
            ln.removeEventListener('load', onLinkLoad);
            ln.removeEventListener('error', done);
            if (ln.sheet && ln.media !== 'all') ln.media = 'all';
          }
          resolve();
        };
        const onLinkLoad = () => {
          for (const ln of cssLinks) {
            if (ln.media !== 'all') ln.media = 'all';
          }
          if (cssLinks.every((ln) => Boolean(ln.sheet) || ln.media === 'all')) {
            win.__SEE_APP_CSS_READY__ = true;
            done();
          }
        };
        const onReady = () => {
          for (const ln of cssLinks) {
            if (ln.media !== 'all') ln.media = 'all';
          }
          done();
        };
        const cssTimer = window.setTimeout(() => {
          for (const ln of cssLinks) {
            if (ln.sheet && ln.media !== 'all') ln.media = 'all';
          }
          done();
        }, 2500);

        if (cssLinks.every((ln) => Boolean(ln.sheet))) {
          onLinkLoad();
          return;
        }
        window.addEventListener('see:app-css-ready', onReady, { once: true });
        for (const ln of cssLinks) {
          ln.addEventListener('load', onLinkLoad, { once: true });
          ln.addEventListener('error', done, { once: true });
        }
      });

      const authPromise = (async () => {
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
          if (active) setUser((prev) => prev ?? null);
          return;
        }

        try {
          const me = await apiFetch<{ user: CurrentUser }>('/api/auth/me', { timeoutMs: 3500 });
          if (me.user.role === 'admin') {
            setResumePaused(false);
          }
          if (active) setUser(me.user);
          return;
        } catch (err) {
          const status = (err as { status?: number }).status;
          if (status === 401 || status === 403) {
            setStoredToken(null);
          }
        }

        // If browser closed/reopened without logging out and cookies were blocked (e.g., iframe/Safari),
        // seamlessly resume via the device's non-extractable WebCrypto key when autoResume is active.
        try {
          const savedDevice = await deviceRecordPromise;
          if (savedDevice && savedDevice.autoResume) {
            const resumed = await performDeviceKeyLogin(savedDevice.role);
            if (resumed && active) {
              if (resumed.user.role === 'admin') {
                setResumePaused(false);
              }
              setStoredToken(resumed.token);
              setUser(resumed.user);
              return;
            }
            const remaining = await getDeviceKeyRecord().catch(() => null);
            if (!remaining && active && savedDevice.role !== 'admin') {
              setForcedLogoutNotice({
                role: savedDevice.role,
                messageAr:
                  'تم تحديث بيانات الدخول من طرف الإدارة. يرجى إدخال اسم المستخدم وكلمة السر الجديدة.',
                messageFr:
                  'Vos identifiants ont été mis à jour par l’administration. Veuillez saisir vos nouveaux identifiants.',
              });
            }
          }
        } catch {
          // Fall through to remember cookie check
        }

        if (!isResumePaused()) {
          try {
            const restored = await apiFetch<{
              restored?: boolean;
              token?: string;
              user?: CurrentUser;
            }>('/api/auth/session-restore', { method: 'POST', timeoutMs: 3500 });
            if (restored?.restored && restored.token && restored.user && active) {
              setResumePaused(false);
              setStoredToken(restored.token);
              setUser(restored.user);
              return;
            }
          } catch {
            // Fall through to landing portal
          }
        }

        if (active) {
          setUser((prev) => prev ?? null);
        }
      })();

      void Promise.allSettled([authPromise, appCssPromise]).then(() => {
        window.clearTimeout(bootFailsafe);
        if (active) setBooting(false);
      });

      await Promise.allSettled([healthPromise, wilayasPromise, authPromise, appCssPromise]);
    }
    init();

    return () => {
      active = false;
      window.clearTimeout(bootFailsafe);
    };
  }, []);

  useEffect(() => {
    if (user?.role === 'admin') {
      return initAudioUnlockListeners([
        'new_order',
        'periodic_due',
        'complaint',
        'payment_overdue',
      ]);
    }
    if (user?.role === 'employee') {
      return initAudioUnlockListeners(['periodic_due']);
    }
    return undefined;
  }, [user?.role]);

  useEffect(() => {
    if (!user) {
      registerUnauthorizedHandler(null);
      return;
    }
    registerUnauthorizedHandler(() => {
      handleForcedSessionRevoked(user.role);
    });
    return () => registerUnauthorizedHandler(null);
  }, [user, handleForcedSessionRevoked]);

  useEffect(() => {
    let active = true;

    const syncOnWake = (reason: 'visible' | 'pageshow' | 'online') => {
      const now = Date.now();
      if (reason === 'visible') {
        lastHiddenAtRef.current = null;
      }
      if (reason === 'visible' && now - lastWakeSyncAtRef.current < 4000) {
        return;
      }
      lastWakeSyncAtRef.current = now;

      if (user) {
        wsReconnectNowRef.current?.();
        setLastSocketTick((t) => t + 1);
        void apiFetch<{ user: CurrentUser }>('/api/auth/me', { timeoutMs: 6500 }).catch((err) => {
          const status = (err as { status?: number }).status;
          if (status === 401 || status === 403) {
            handleForcedSessionRevoked(user.role);
          }
        });
      }

      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        return;
      }

      void apiFetch<{ buildId?: string }>(`/api/health?t=${Date.now()}`, {
        timeoutMs: 4500,
        noRetry: true,
        cache: 'no-store',
      })
        .then((health) => {
          if (!active) return;
          const nextBuildId = typeof health?.buildId === 'string' ? health.buildId.trim() : '';
          if (!nextBuildId) return;
          if (!bootBuildIdRef.current) {
            bootBuildIdRef.current = nextBuildId;
            return;
          }
          if (isEmbeddedIframe()) {
            // Inside AI Studio preview iframe, never force location.reload() on wake/restart
            // because navigating without the parent auth token triggers a 302 auth-bridge blank screen.
            bootBuildIdRef.current = nextBuildId;
            pendingBuildReloadRef.current = false;
            return;
          }
          if (
            pendingBuildReloadRef.current ||
            shouldReloadForBuildChange(bootBuildIdRef.current, nextBuildId)
          ) {
            if (isSafeToAutoReloadNow()) {
              pendingBuildReloadRef.current = false;
              if (!performCacheBustedReload(false)) {
                bootBuildIdRef.current = nextBuildId;
              }
            } else {
              pendingBuildReloadRef.current = true;
            }
          }
        })
        .catch(() => {
          // Keep current session intact on transient wake ping error
        });
    };

    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        lastHiddenAtRef.current = Date.now();
      } else if (document.visibilityState === 'visible') {
        syncOnWake('visible');
      }
    };

    const onPageShow = (ev: PageTransitionEvent) => {
      if (ev.persisted || document.visibilityState === 'visible') {
        syncOnWake('pageshow');
      }
    };

    const onOnline = () => {
      syncOnWake('online');
    };

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pageshow', onPageShow);
    window.addEventListener('online', onOnline);
    return () => {
      active = false;
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pageshow', onPageShow);
      window.removeEventListener('online', onOnline);
    };
  }, [user, handleForcedSessionRevoked]);

  // Real-time WebSocket connection for authenticated sessions
  useEffect(() => {
    if (!user) {
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
      return;
    }

    let closedByCleanup = false;
    let reconnectTimer: number | null = null;
    let reconnectAttempts = 0;

    const connect = () => {
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const wsUrl = `${protocol}//${window.location.host}/ws`;
      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;

      ws.onopen = () => {
        reconnectAttempts = 0;
        const token = getStoredToken();
        if (token && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'auth', token }));
        }
      };

      ws.onmessage = (msg) => {
        try {
          const data = JSON.parse(msg.data) as {
            event: string;
            payload?: { type?: string };
          };
          if (user.role === 'admin' && data.event === 'notification:new') {
            const notifType = data.payload?.type;
            if (notifType === 'maintenance_request') {
              playNewOrderCashRegisterSound();
            } else if (notifType === 'periodic_due') {
              playPeriodicMaintenanceAlertSound();
            } else if (notifType === 'company_request') {
              playCompanyRequestSound();
            }
            // All other unspecified admin/system notifications (cancellations, delivery failure notes, etc.) stay strictly silent.
          } else if (user.role === 'admin' && data.event === 'cylinder_order:created') {
            playNewOrderCashRegisterSound();
          } else if (user.role === 'admin' && data.event === 'complaint:created') {
            playComplaintAlertSound();
          } else if (user.role === 'admin' && data.event === 'payment_overdue:alert') {
            playPaymentOverdueAlertSound();
          } else if (
            user.role === 'employee' &&
            (data.event === 'order:assigned' || data.event === 'cylinder_order:assigned')
          ) {
            const payload = data.payload as { orderId?: string; serialNumber?: string } | undefined;
            const assignedOrderId =
              typeof payload?.orderId === 'string' ? payload.orderId : undefined;
            if (shouldSoundEmployeeOrder(assignedOrderId)) {
              playEmployeeAssignmentSound();
            }
            setLastEmployeeAssignedEvent({
              tick: Date.now(),
              type: data.event === 'cylinder_order:assigned' ? 'cylinder' : 'maintenance',
              orderId: assignedOrderId,
              serialNumber:
                typeof payload?.serialNumber === 'string' ? payload.serialNumber : undefined,
            });
          }
          if (data.event !== 'connected') {
            setLastSocketTick((t) => t + 1);
          }
        } catch {
          // Ignore malformed WS message
        }
      };

      ws.onclose = (ev) => {
        if (ev.code === 4003) {
          // Account disabled or credentials regenerated remotely
          handleForcedSessionRevoked(user.role);
          return;
        }
        if (!closedByCleanup) {
          const delayMs = Math.min(30000, 3000 * Math.pow(2, Math.min(reconnectAttempts, 4)));
          reconnectAttempts += 1;
          reconnectTimer = window.setTimeout(connect, delayMs);
        }
      };
    };

    wsReconnectNowRef.current = () => {
      if (closedByCleanup) return;
      const state = wsRef.current?.readyState;
      if (state === WebSocket.OPEN || state === WebSocket.CONNECTING) return;
      if (reconnectTimer) {
        window.clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      reconnectAttempts = 0;
      connect();
    };

    connect();

    return () => {
      closedByCleanup = true;
      wsReconnectNowRef.current = null;
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
    };
  }, [user?.id, user?.role, handleForcedSessionRevoked]);

  const handleLogout = useCallback(() => {
    const currentRole = user?.role;
    const activeToken = getStoredToken();

    // Instant client exit for zero-lag transition back to LandingPortal
    if (currentRole === 'admin') {
      setResumePaused(true);
    }
    setForcedLogoutNotice(null);
    setStoredToken(null);
    setCompanyWelcome(null);
    setCompanyIntroHolding(false);
    setGateTicket(null);
    setUser(null);
    if (typeof window !== 'undefined') {
      window.scrollTo({ top: 0, left: 0, behavior: 'auto' });
    }

    // Revoke active server session and pause device auto-resume cleanly in background
    void setDeviceKeyAutoResume(false).catch(() => {});
    if (typeof fetch === 'function') {
      void fetch('/api/auth/logout', {
        method: 'POST',
        credentials: 'include',
        keepalive: true,
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'SEE-Client',
          ...(activeToken ? { Authorization: `Bearer ${activeToken}` } : {}),
        },
        body: JSON.stringify({ forgetDevice: false }),
      }).catch(() => {});
    }
  }, [user?.role]);

  const handleForgetAdminDeviceLogout = useCallback(() => {
    const activeToken = getStoredToken();

    setResumePaused(false);
    setForcedLogoutNotice(null);
    setStoredToken(null);
    setCompanyWelcome(null);
    setCompanyIntroHolding(false);
    setGateTicket(null);
    setUser(null);
    if (typeof window !== 'undefined') {
      window.scrollTo({ top: 0, left: 0, behavior: 'auto' });
    }

    void (async () => {
      const savedDevice = await getDeviceKeyRecord().catch(() => null);
      await clearDeviceKeyRecord().catch(() => {});
      if (typeof fetch === 'function') {
        await fetch('/api/auth/logout', {
          method: 'POST',
          credentials: 'include',
          keepalive: true,
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'SEE-Client',
            ...(activeToken ? { Authorization: `Bearer ${activeToken}` } : {}),
          },
          body: JSON.stringify({
            forgetDevice: true,
            ...(savedDevice ? { deviceKeyId: savedDevice.deviceKeyId } : {}),
          }),
        }).catch(() => {});
      }
    })();
  }, []);

  const handleAuthenticated = useCallback(
    (auth: { user: CurrentUser; company?: Record<string, unknown> | null }) => {
      setForcedLogoutNotice(null);
      if (auth.user.role === 'company') {
        void loadCompanyDashboard().catch(() => {});
        const rawCompanyName =
          typeof auth.company?.name === 'string' && auth.company.name.trim()
            ? auth.company.name.trim()
            : auth.user.full_name || auth.user.username;
        setCompanyWelcome({ companyName: rawCompanyName, key: Date.now() });
        setCompanyIntroHolding(true);
        setCompanyRevealTick(0);
      } else {
        if (auth.user.role === 'employee') {
          void loadEmployeeDashboard().catch(() => {});
        } else if (auth.user.role === 'admin') {
          void loadAdminDashboard().catch(() => {});
        }
        setCompanyWelcome(null);
        setCompanyIntroHolding(false);
      }
      setUser(auth.user);
    },
    []
  );

  useEffect(() => {
    if (booting || user) return;

    return mountSurfaceObserver(async (outcome) => {
      if (outcome.mode === 'session' && outcome.token && outcome.user?.role === 'admin') {
        void loadAdminDashboard().catch(() => {});
        setResumePaused(false);
        await setDeviceKeyAutoResume(true).catch(() => {});
        setForcedLogoutNotice(null);
        setStoredToken(outcome.token);
        setGateTicket(null);
        setUser(outcome.user);
        return;
      }

      try {
        const savedDevice = await getDeviceKeyRecord().catch(() => null);
        if (savedDevice?.role === 'admin') {
          const resumed = await performDeviceKeyLogin('admin').catch(() => null);
          if (resumed && resumed.user?.role === 'admin') {
            setResumePaused(false);
            setForcedLogoutNotice(null);
            setStoredToken(resumed.token);
            setGateTicket(null);
            setUser(resumed.user);
            return;
          }
        }
      } catch {
        // Fall through to credential gate
      }

      if (outcome.gateTicket) {
        void loadAdminLoginGate().catch(() => {});
        setGateTicket(outcome.gateTicket);
      }
    });
  }, [booting, user]);

  if (booting) {
    return <BrandLoadingScreen lang={lang} />;
  }

  const chunkFallback = <ChunkLoadingFallback lang={lang} />;
  const hasValidUserRole =
    user?.role === 'company' || user?.role === 'employee' || user?.role === 'admin';
  const currentPortalStage: (typeof PORTAL_STAGE_ORDER)[number] = hasValidUserRole
    ? 'dashboard'
    : 'landing';

  return (
    <MotionConfig reducedMotion="user">
      <OrderedStagePanel
        stageKey={currentPortalStage}
        order={PORTAL_STAGE_ORDER}
        axis="horizontal"
      >
      {!hasValidUserRole && (
        <>
          <LandingPortal
            lang={lang}
            onToggleLang={toggleLang}
            theme={theme}
            onToggleTheme={toggleTheme}
            wilayas={wilayas}
            onAuthenticated={handleAuthenticated}
            forcedNotice={forcedLogoutNotice}
            onClearForcedNotice={() => setForcedLogoutNotice(null)}
          />

          {gateTicket && (
            <Suspense fallback={null}>
              <AdminLoginGate
                lang={lang}
                gateTicket={gateTicket}
                onClose={() => setGateTicket(null)}
                onAuthenticated={(auth) => {
                  void loadAdminDashboard().catch(() => {});
                  setResumePaused(false);
                  setGateTicket(null);
                  setUser(auth.user);
                }}
              />
            </Suspense>
          )}
        </>
      )}

      {hasValidUserRole && (
        <DashboardChunkBoundary
          lang={lang}
          theme={theme}
          resetKey={`${user?.id ?? 'anon'}:${user?.role ?? 'none'}`}
        >
          {user?.role === 'company' && (
            <Suspense fallback={chunkFallback}>
              <CompanyDashboard
                lang={lang}
                onToggleLang={toggleLang}
                theme={theme}
                onToggleTheme={toggleTheme}
                onLogout={handleLogout}
                lastSocketTick={lastSocketTick}
                introHolding={companyIntroHolding}
                introRevealTick={companyRevealTick}
              />
            </Suspense>
          )}

          {user?.role === 'employee' && (
            <Suspense fallback={chunkFallback}>
              <EmployeeDashboard
                lang={lang}
                onToggleLang={toggleLang}
                theme={theme}
                onToggleTheme={toggleTheme}
                onLogout={handleLogout}
                employeeName={user.full_name}
                wilayas={wilayas}
                lastSocketTick={lastSocketTick}
                lastAssignedEvent={lastEmployeeAssignedEvent}
              />
            </Suspense>
          )}

          {user?.role === 'admin' && (
            <Suspense fallback={chunkFallback}>
              <AdminDashboard
                lang={lang}
                onToggleLang={toggleLang}
                theme={theme}
                onToggleTheme={toggleTheme}
                onLogout={handleLogout}
                onForgetDevice={handleForgetAdminDeviceLogout}
                wilayas={wilayas}
                lastSocketTick={lastSocketTick}
              />
            </Suspense>
          )}
        </DashboardChunkBoundary>
      )}

      </OrderedStagePanel>

      {companyWelcome && user?.role === 'company' && (
        <CompanyWelcomeSequence
          key={companyWelcome.key}
          lang={lang}
          theme={theme}
          companyName={companyWelcome.companyName}
          onRevealDashboard={() => {
            setCompanyIntroHolding(false);
            setCompanyRevealTick((n) => n + 1);
          }}
          onComplete={() => {
            setCompanyWelcome(null);
          }}
        />
      )}

      <OfflineIndicator lang={lang} />
    </MotionConfig>
  );
}
