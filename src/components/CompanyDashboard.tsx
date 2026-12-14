import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Building2,
  CheckCircle2,
  ClipboardList,
  Flame,
  History,
  LogOut,
  MessageSquareWarning,
  PackagePlus,
  PlusCircle,
  Send,
  ShieldCheck,
  Truck,
  X,
} from 'lucide-react';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ORDER_STATUS_SEQUENCE,
  STATUS_LABELS,
  translations,
  type Lang,
  type OrderStatus,
  type Theme,
  type WilayaClientInfo,
} from '../i18n';
import { apiFetch, getSafeErrorMessage, type PaginationMeta } from '../lib/api';
import { resolveSmartInputDir } from '../lib/bidi';
import { getDirectDownloadAnchorProps } from '../lib/pdfDownload';
import { OrderedStagePanel } from '../lib/stageMotion';
import { BidiText } from './BidiText';
import { BrandLoadingScreen } from './BrandLoadingScreen';
import { BrandWordmark, PlatformAffiliationNotice } from './BrandLockup';
import { CompanyCylinderOrdersView } from './CompanyCylinderOrdersView';
import { ExpiryDateInput, type ExpiryDateValidationState } from './ExpiryDateInput';
import { PaginationControls } from './PaginationControls';
import { PWAInstallButton } from './PWAInstallButton';
import { OrderStatusStepper, PaymentStatusText, StatusLabel, WorkflowStageRail } from './StatusBadge';
import { SuccessNoticeBanner } from './SuccessNoticeBanner';
import { ThemeToggle } from './ThemeToggle';

const COMPANY_VIEW_STAGE_ORDER = ['main', 'new_cylinders', 'cylinder_history'] as const;

interface CompanyOrder {
  id: string;
  serial_number: string;
  approximate_count: number;
  actual_count: number | null;
  nearest_expiry_date: string | null;
  status: OrderStatus;
  payment_status: 'paid' | 'unpaid';
  amount_dzd: number | null;
  payment_confirmed_at: string | null;
  delivered_at: string | null;
  periodic_due_date: string | null;
  created_by_role: 'company' | 'admin';
  created_at: string;
  updated_at: string;
  logs: Array<{
    id: string;
    previous_status: OrderStatus | null;
    new_status: OrderStatus;
    changed_at_date: string;
    changed_at_time: string;
  }>;
}

interface CompanyDashboardData {
  company: {
    id: string;
    company_type: 'public' | 'private';
    name: string;
    nis_number: string | null;
    manager_name: string;
    phone: string;
    email: string;
    wilaya_code: string;
    address: string;
    is_permanent_client: number;
  };
  wilaya: WilayaClientInfo;
  activeOrder: CompanyOrder | null;
  pastOrders: CompanyOrder[];
  pastPagination?: PaginationMeta;
  allOrders: CompanyOrder[];
  canSubmitComplaint?: boolean;
  hasActiveCylinderOrder?: boolean;
}

interface CompanyDashboardProps {
  lang: Lang;
  onToggleLang: () => void;
  theme: Theme;
  onToggleTheme: () => void;
  onLogout: () => void;
  lastSocketTick: number;
  introHolding?: boolean;
  introRevealTick?: number;
}

const SAFE_USAGE_STEPS: Array<{
  num: string;
  titleAr: string;
  descAr: string;
  titleFr: string;
  descFr: string;
}> = [
  {
    num: '1',
    titleAr: 'تحديد نوع الحريق',
    descAr: 'تأكد من أن نوع القارورة مناسب للحريق المراد إخماده، وفق التصنيف المدوّن عليها.',
    titleFr: 'Identifier la classe de feu',
    descFr: 'Vérifiez que l’extincteur correspond bien au type de feu à éteindre selon les classes indiquées sur l’étiquette.',
  },
  {
    num: '2',
    titleAr: 'حمل القارورة',
    descAr: 'أمسكها بإحكام، وحافظ على وضعية مستقرة، مع إبقاء طريق الخروج خلفك.',
    titleFr: 'Saisir l’extincteur',
    descFr: 'Tenez-le fermement dans une position stable en gardant toujours une issue de secours dégagée derrière vous.',
  },
  {
    num: '3',
    titleAr: 'نزع مسمار الأمان',
    descAr: 'اسحب مسمار الأمان أو آلية القفل المخصصة لتحرير مقبض التشغيل.',
    titleFr: 'Retirer la goupille de sécurité',
    descFr: 'Tirez sur la goupille ou le dispositif de verrouillage afin de libérer la poignée de commande.',
  },
  {
    num: '4',
    titleAr: 'اتخاذ المسافة المناسبة',
    descAr: 'ابدأ عادة من مسافة تتراوح بين 2 و3 أمتار بالنسبة لكثير من قارورات البودرة، مع الالتزام بالمسافة المحددة على ملصق القارورة، إذ تختلف حسب النوع والطراز.',
    titleFr: 'Respecter la distance adaptée',
    descFr: 'Commencez généralement à une distance de 2 à 3 mètres pour la plupart des extincteurs à poudre, en respectant la distance indiquée sur l’étiquette selon le modèle.',
  },
  {
    num: '5',
    titleAr: 'توجيه الخرطوم',
    descAr: 'وجّه فوهة الخرطوم نحو قاعدة الحريق، أي مصدر المادة المشتعلة، وليس نحو قمم اللهب.',
    titleFr: 'Diriger la lance',
    descFr: 'Visez la base des flammes, c’est-à-dire le foyer du combustible, et non le sommet des flammes.',
  },
  {
    num: '6',
    titleAr: 'الضغط على المقبض',
    descAr: 'اضغط على مقبض التشغيل لإطلاق مادة الإطفاء.',
    titleFr: 'Actionner la poignée',
    descFr: 'Appuyez sur la poignée de déclenchement pour diffuser l’agent extincteur.',
  },
  {
    num: '7',
    titleAr: 'توزيع مادة الإطفاء',
    descAr: 'حرّك الخرطوم يميناً ويساراً بحركة منتظمة لتغطية قاعدة الحريق بالكامل.',
    titleFr: 'Balayer le foyer',
    descFr: 'Effectuez un mouvement régulier de gauche à droite pour couvrir toute la base du feu.',
  },
  {
    num: '8',
    titleAr: 'التقدم بحذر',
    descAr: 'إذا بدأ الحريق في الانخفاض، يمكنك الاقتراب تدريجياً مع المحافظة على مسافة آمنة وطريق هروب مفتوح.',
    titleFr: 'Avancer prudemment',
    descFr: 'À mesure que le feu faiblit, avancez progressivement tout en maintenant une distance sûre et une voie de repli libre.',
  },
  {
    num: '9',
    titleAr: 'مراقبة الموقع',
    descAr: 'بعد انطفاء اللهب، تراجع بحذر وراقب المكان لاحتمال تجدد الاشتعال.',
    titleFr: 'Surveiller la zone',
    descFr: 'Une fois les flammes éteintes, reculez prudemment et surveillez la zone pour prévenir toute reprise de feu.',
  },
];

export const CompanyDashboard: React.FC<CompanyDashboardProps> = ({
  lang,
  onToggleLang,
  theme,
  onToggleTheme,
  onLogout,
  lastSocketTick,
  introHolding = false,
  introRevealTick = 0,
}) => {
  const t = translations[lang];
  const [data, setData] = useState<CompanyDashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activeView, setActiveView] = useState<'main' | 'new_cylinders' | 'cylinder_history'>('main');

  // New Order Modal
  const [noticeTick, setNoticeTick] = useState(0);
  const [showOrderModal, setShowOrderModal] = useState(false);
  const [approxCount, setApproxCount] = useState('');
  const [nearestExpiry, setNearestExpiry] = useState('');
  const [nearestExpiryValidation, setNearestExpiryValidation] = useState<ExpiryDateValidationState>({
    isEmpty: true,
    isComplete: false,
    isValid: false,
    errorMessage: null,
  });
  const [submitting, setSubmitting] = useState(false);
  const [orderFormError, _setOrderFormError] = useState<string | null>(null);
  const setOrderFormError = useCallback((msg: string | null) => {
    _setOrderFormError(msg);
    if (msg) setNoticeTick((n) => n + 1);
  }, []);

  // Created Confirmation Screen
  const [createdConfirmation, _setCreatedConfirmation] = useState<{
    serialNumber: string;
    message: string;
  } | null>(null);
  const setCreatedConfirmation = useCallback(
    (val: { serialNumber: string; message: string } | null) => {
      _setCreatedConfirmation(val);
      if (val) setNoticeTick((n) => n + 1);
    },
    []
  );

  // Past Orders Pagination
  const [pastPage, setPastPage] = useState(1);
  const [pastPageSize, setPastPageSize] = useState<20 | 50 | 100>(20);

  // Tracking Modal
  const [trackingOrder, setTrackingOrder] = useState<CompanyOrder | null>(null);

  // Self-Cancel Maintenance Order Modal (only while awaiting_confirmation)
  const [cancelOrderTarget, setCancelOrderTarget] = useState<CompanyOrder | null>(null);
  const [cancelReason, setCancelReason] = useState('');
  const [cancellingOrder, setCancellingOrder] = useState(false);
  const [cancelError, _setCancelError] = useState<string | null>(null);
  const setCancelError = useCallback((msg: string | null) => {
    _setCancelError(msg);
    if (msg) setNoticeTick((n) => n + 1);
  }, []);
  const [cancelSuccessMsg, _setCancelSuccessMsg] = useState<string | null>(null);
  const setCancelSuccessMsg = useCallback((msg: string | null) => {
    _setCancelSuccessMsg(msg);
    if (msg) setNoticeTick((n) => n + 1);
  }, []);

  // Post-delivery Feedback / Complaint Modal
  const [showComplaintModal, setShowComplaintModal] = useState(false);
  const [complaintText, setComplaintText] = useState('');
  const [submittingComplaint, setSubmittingComplaint] = useState(false);
  const [complaintError, _setComplaintError] = useState<string | null>(null);
  const setComplaintError = useCallback((msg: string | null) => {
    _setComplaintError(msg);
    if (msg) setNoticeTick((n) => n + 1);
  }, []);
  const [complaintSuccessMsg, _setComplaintSuccessMsg] = useState<string | null>(null);
  const setComplaintSuccessMsg = useCallback((msg: string | null) => {
    _setComplaintSuccessMsg(msg);
    if (msg) setNoticeTick((n) => n + 1);
  }, []);

  // Smooth scroll from usage-guide up-arrow to the Order Cylinders CTA + single arrival nudge
  const orderCylindersBtnRef = useRef<HTMLButtonElement | null>(null);
  const activeOrderSectionRef = useRef<HTMLElement | null>(null);
  const createdConfirmationRef = useRef<HTMLElement | null>(null);
  const scrollAnimRef = useRef<number | null>(null);
  const shakeTimerRef = useRef<number | null>(null);
  const trackShakeTimerRef = useRef<number | null>(null);
  const [shakeOrderBtn, setShakeOrderBtn] = useState(false);
  const [shakeTrackBtn, setShakeTrackBtn] = useState(false);

  const hasActiveCylinderOrder = Boolean(data?.hasActiveCylinderOrder);

  const triggerSingleOrderBtnShake = useCallback(() => {
    if (hasActiveCylinderOrder) {
      setShakeOrderBtn(false);
      return;
    }
    if (shakeTimerRef.current !== null) {
      window.clearTimeout(shakeTimerRef.current);
      shakeTimerRef.current = null;
    }
    setShakeOrderBtn(false);
    window.requestAnimationFrame(() => {
      setShakeOrderBtn(true);
      shakeTimerRef.current = window.setTimeout(() => {
        setShakeOrderBtn(false);
        shakeTimerRef.current = null;
      }, 650);
    });
  }, [hasActiveCylinderOrder]);

  useEffect(() => {
    if (hasActiveCylinderOrder) {
      setShakeOrderBtn(false);
    }
  }, [hasActiveCylinderOrder]);

  const handleScrollToOrderCylinders = useCallback(() => {
    const targetBtn = orderCylindersBtnRef.current;
    if (!targetBtn) return;

    if (scrollAnimRef.current !== null) {
      window.cancelAnimationFrame(scrollAnimRef.current);
      scrollAnimRef.current = null;
    }

    const startY = window.scrollY;
    const rect = targetBtn.getBoundingClientRect();
    const targetY = Math.max(
      0,
      Math.round(startY + rect.top - window.innerHeight / 2 + rect.height / 2)
    );
    const delta = targetY - startY;

    if (Math.abs(delta) < 6) {
      triggerSingleOrderBtnShake();
      return;
    }

    const duration = Math.min(820, Math.max(520, Math.round(Math.abs(delta) * 0.42)));
    const startTime = performance.now();

    const cancelOnUserInput = () => {
      if (scrollAnimRef.current !== null) {
        window.cancelAnimationFrame(scrollAnimRef.current);
        scrollAnimRef.current = null;
      }
      window.removeEventListener('wheel', cancelOnUserInput);
      window.removeEventListener('touchstart', cancelOnUserInput);
    };
    window.addEventListener('wheel', cancelOnUserInput, { passive: true });
    window.addEventListener('touchstart', cancelOnUserInput, { passive: true });

    const step = (now: number) => {
      const elapsed = now - startTime;
      const progress = Math.min(1, elapsed / duration);
      const eased =
        progress < 0.5
          ? 4 * progress * progress * progress
          : 1 - Math.pow(-2 * progress + 2, 3) / 2;

      window.scrollTo(0, startY + delta * eased);

      if (progress < 1) {
        scrollAnimRef.current = window.requestAnimationFrame(step);
      } else {
        scrollAnimRef.current = null;
        window.removeEventListener('wheel', cancelOnUserInput);
        window.removeEventListener('touchstart', cancelOnUserInput);
        triggerSingleOrderBtnShake();
      }
    };

    scrollAnimRef.current = window.requestAnimationFrame(step);
  }, [triggerSingleOrderBtnShake]);

  const triggerSingleTrackBtnShake = useCallback(() => {
    if (trackShakeTimerRef.current !== null) {
      window.clearTimeout(trackShakeTimerRef.current);
      trackShakeTimerRef.current = null;
    }
    setShakeTrackBtn(false);
    window.requestAnimationFrame(() => {
      setShakeTrackBtn(true);
      trackShakeTimerRef.current = window.setTimeout(() => {
        setShakeTrackBtn(false);
        trackShakeTimerRef.current = null;
      }, 720);
    });
  }, []);

  const handleScrollToActiveMaintenance = useCallback(() => {
    const targetSection = activeOrderSectionRef.current;
    if (!targetSection) return;

    if (scrollAnimRef.current !== null) {
      window.cancelAnimationFrame(scrollAnimRef.current);
      scrollAnimRef.current = null;
    }

    const startY = window.scrollY;
    const rect = targetSection.getBoundingClientRect();
    const stickyOffset = 92;
    const maxScroll = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
    const targetY = Math.min(maxScroll, Math.max(0, Math.round(startY + rect.top - stickyOffset)));
    const delta = targetY - startY;

    if (Math.abs(delta) < 6) {
      triggerSingleTrackBtnShake();
      return;
    }

    const duration = Math.min(820, Math.max(520, Math.round(Math.abs(delta) * 0.44)));
    const startTime = performance.now();

    const cancelOnUserInput = () => {
      if (scrollAnimRef.current !== null) {
        window.cancelAnimationFrame(scrollAnimRef.current);
        scrollAnimRef.current = null;
      }
      window.removeEventListener('wheel', cancelOnUserInput);
      window.removeEventListener('touchstart', cancelOnUserInput);
    };
    window.addEventListener('wheel', cancelOnUserInput, { passive: true });
    window.addEventListener('touchstart', cancelOnUserInput, { passive: true });

    const step = (now: number) => {
      const elapsed = now - startTime;
      const progress = Math.min(1, elapsed / duration);
      const eased =
        progress < 0.5
          ? 4 * progress * progress * progress
          : 1 - Math.pow(-2 * progress + 2, 3) / 2;

      window.scrollTo(0, startY + delta * eased);

      if (progress < 1) {
        scrollAnimRef.current = window.requestAnimationFrame(step);
      } else {
        scrollAnimRef.current = null;
        window.removeEventListener('wheel', cancelOnUserInput);
        window.removeEventListener('touchstart', cancelOnUserInput);
        triggerSingleTrackBtnShake();
      }
    };

    scrollAnimRef.current = window.requestAnimationFrame(step);
  }, [triggerSingleTrackBtnShake]);

  const scrollToCreatedConfirmation = useCallback(() => {
    const runScroll = () => {
      const targetEl = createdConfirmationRef.current;
      if (!targetEl) return;

      if (scrollAnimRef.current !== null) {
        window.cancelAnimationFrame(scrollAnimRef.current);
        scrollAnimRef.current = null;
      }

      const startY = window.scrollY;
      const rect = targetEl.getBoundingClientRect();
      const stickyOffset = 96;
      const maxScroll = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
      const targetY = Math.min(maxScroll, Math.max(0, Math.round(startY + rect.top - stickyOffset)));
      const delta = targetY - startY;

      if (Math.abs(delta) < 6) {
        return;
      }

      const duration = Math.min(760, Math.max(460, Math.round(Math.abs(delta) * 0.42)));
      const startTime = performance.now();

      const cancelOnUserInput = () => {
        if (scrollAnimRef.current !== null) {
          window.cancelAnimationFrame(scrollAnimRef.current);
          scrollAnimRef.current = null;
        }
        window.removeEventListener('wheel', cancelOnUserInput);
        window.removeEventListener('touchstart', cancelOnUserInput);
      };
      window.addEventListener('wheel', cancelOnUserInput, { passive: true });
      window.addEventListener('touchstart', cancelOnUserInput, { passive: true });

      const step = (now: number) => {
        const elapsed = now - startTime;
        const progress = Math.min(1, elapsed / duration);
        const eased =
          progress < 0.5
            ? 4 * progress * progress * progress
            : 1 - Math.pow(-2 * progress + 2, 3) / 2;

        window.scrollTo(0, startY + delta * eased);

        if (progress < 1) {
          scrollAnimRef.current = window.requestAnimationFrame(step);
        } else {
          scrollAnimRef.current = null;
          window.removeEventListener('wheel', cancelOnUserInput);
          window.removeEventListener('touchstart', cancelOnUserInput);
        }
      };

      scrollAnimRef.current = window.requestAnimationFrame(step);
    };

    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(runScroll);
    });
  }, []);

  useEffect(() => {
    return () => {
      if (scrollAnimRef.current !== null) {
        window.cancelAnimationFrame(scrollAnimRef.current);
      }
      if (shakeTimerRef.current !== null) {
        window.clearTimeout(shakeTimerRef.current);
      }
      if (trackShakeTimerRef.current !== null) {
        window.clearTimeout(trackShakeTimerRef.current);
      }
    };
  }, []);

  const loadDashboard = useCallback(async () => {
    try {
      const res = await apiFetch<CompanyDashboardData>(
        `/api/company/dashboard?page=${pastPage}&pageSize=${pastPageSize}`
      );
      setData(res);
      if (res.pastPagination && res.pastPagination.page !== pastPage) {
        setPastPage(res.pastPagination.page);
      }
      setError(null);
      setTrackingOrder((prev) => {
        if (!prev) return null;
        return res.allOrders.find((o) => o.id === prev.id) ?? null;
      });
    } catch (err) {
      setError(
        getSafeErrorMessage(
          err,
          lang,
          'تعذر تحميل بيانات لوحة التحكم. يرجى المحاولة مجدداً.',
          'Impossible de charger le tableau de bord.'
        )
      );
    } finally {
      setLoading(false);
    }
  }, [lang, pastPage, pastPageSize]);

  const handleCancelMaintenanceOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cancelOrderTarget || cancellingOrder) return;
    setCancellingOrder(true);
    setCancelError(null);
    try {
      const res = await apiFetch<{ ok: boolean; messageAr: string; messageFr: string }>(
        `/api/company/orders/${cancelOrderTarget.id}/cancel`,
        {
          method: 'POST',
          body: JSON.stringify({ reason: cancelReason.trim() || undefined }),
        }
      );
      setCancelOrderTarget(null);
      setCancelReason('');
      setCreatedConfirmation(null);
      setCancelSuccessMsg(lang === 'ar' ? res.messageAr : res.messageFr);
      await loadDashboard();
    } catch (err) {
      setCancelError(
        getSafeErrorMessage(err, lang, 'تعذر إلغاء الطلب.', 'Impossible d’annuler la demande.')
      );
      await loadDashboard();
    } finally {
      setCancellingOrder(false);
    }
  };

  const handleSubmitComplaint = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submittingComplaint) return;
    const trimmed = complaintText.trim();
    if (trimmed.length < 5) {
      setComplaintError(
        lang === 'ar'
          ? 'يرجى كتابة ملاحظتكم أو شكواكم بشكل واضح (5 أحرف على الأقل).'
          : 'Veuillez saisir votre remarque ou réclamation (5 caractères minimum).'
      );
      return;
    }

    setSubmittingComplaint(true);
    setComplaintError(null);
    try {
      await apiFetch('/api/company/complaints', {
        method: 'POST',
        body: JSON.stringify({ message: trimmed }),
      });
      setComplaintText('');
      setShowComplaintModal(false);
      setComplaintSuccessMsg(
        lang === 'ar'
          ? 'تم إرسال ملاحظتكم أو شكواكم إلى الإدارة بنجاح. شكراً لتواصلكم معنا.'
          : 'Votre remarque ou réclamation a bien été transmise à l’administration.'
      );
    } catch (err) {
      setComplaintError(
        getSafeErrorMessage(
          err,
          lang,
          'تعذر إرسال الملاحظة أو الشكوى.',
          'Impossible d’envoyer votre message.'
        )
      );
    } finally {
      setSubmittingComplaint(false);
    }
  };

  useEffect(() => {
    loadDashboard();
  }, [loadDashboard, lastSocketTick]); // Reload automatically on WebSocket events

  useEffect(() => {
    setCreatedConfirmation(null);
    setCancelSuccessMsg(null);
    setComplaintSuccessMsg(null);
    setOrderFormError(null);
    setCancelError(null);
    setComplaintError(null);
    window.scrollTo({ top: 0, left: 0, behavior: 'auto' });
    if (activeView === 'main') {
      loadDashboard();
    }
  }, [
    activeView,
    loadDashboard,
    setCreatedConfirmation,
    setCancelSuccessMsg,
    setComplaintSuccessMsg,
    setOrderFormError,
    setCancelError,
    setComplaintError,
  ]);

  const isOutsideConstantine = data?.company.wilaya_code !== '25';
  const parsedApprox = Number(approxCount);
  const violatesMin25 =
    isOutsideConstantine && approxCount !== '' && Number.isFinite(parsedApprox) && parsedApprox < 25;

  const handleSubmitOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    setOrderFormError(null);

    if (violatesMin25) {
      setOrderFormError(t.min25Error);
      return;
    }

    if (!nearestExpiry || !nearestExpiryValidation.isValid) {
      setOrderFormError(
        nearestExpiryValidation.errorMessage ||
          (lang === 'ar'
            ? 'يرجى كتابة يوم انتهاء الصلاحية بصيغة يوم / شهر / سنة.'
            : 'Veuillez saisir la date d’expiration au format Jour / Mois / Année.')
      );
      return;
    }

    setSubmitting(true);
    try {
      const res = await apiFetch<{
        order: { serial_number: string };
        confirmationMessageAr: string;
        confirmationMessageFr: string;
      }>('/api/company/orders', {
        method: 'POST',
        body: JSON.stringify({
          approximateCount: Number(approxCount),
          nearestExpiryDate: nearestExpiry,
        }),
      });
      setShowOrderModal(false);
      setApproxCount('');
      setNearestExpiry('');
      setCreatedConfirmation({
        serialNumber: res?.order?.serial_number || '—',
        message:
          (lang === 'ar' ? res?.confirmationMessageAr : res?.confirmationMessageFr) ||
          (lang === 'ar' ? 'تم تقديم الطلب بنجاح.' : 'Commande envoyée avec succès.'),
      });
      await loadDashboard();
    } catch (err) {
      setOrderFormError(
        getSafeErrorMessage(err, lang, 'تعذر تقديم الطلب', 'Impossible d’envoyer la demande.')
      );
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) {
    return (
      <BrandLoadingScreen
        lang={lang}
        statusAr="جارٍ تحميل بيانات المؤسسة..."
        statusFr="Chargement de votre espace..."
      />
    );
  }

  if (error || !data) {
    return (
      <div className="min-h-screen bg-[#0A0A0C] flex flex-col items-center justify-center gap-4 p-6">
        <p data-notice-scroll="true" role="alert" className="text-red-400 text-sm">
          {error}
        </p>
        <button
          type="button"
          onClick={onLogout}
          className="rounded-lg bg-zinc-900 border border-zinc-800 px-4 py-2 text-sm text-white"
        >
          {t.logout}
        </button>
      </div>
    );
  }

  const { company, wilaya, activeOrder, pastOrders } = data;
  const canCreateNewOrder = !activeOrder && company.is_permanent_client === 0;

  const BackIcon = lang === 'ar' ? ArrowRight : ArrowLeft;
  const isSubView = activeView === 'new_cylinders' || activeView === 'cylinder_history';

  return (
    <div className="min-h-screen bg-[#0A0A0C] text-zinc-100 flex flex-col">
      <header className="sticky top-0 z-30 border-b border-zinc-800 bg-[#0A0A0C] pt-[env(safe-area-inset-top,0px)]">
        <div className="mx-auto grid max-w-6xl grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2 sm:gap-4 px-3 sm:px-6 h-16">
          <div className="flex items-center justify-start min-w-0">
            <button
              type="button"
              onClick={onLogout}
              aria-label={t.logout}
              className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 sm:px-3 py-2 text-xs font-medium text-zinc-300 hover:border-red-600/50 hover:text-white min-h-[40px] whitespace-nowrap"
            >
              <LogOut className="h-3.5 w-3.5 text-red-500" />
              <span className="hidden sm:inline">{t.logout}</span>
            </button>
          </div>
          <div className="justify-self-center flex items-center justify-center min-w-0">
            <BrandWordmark size="header" align="center" />
          </div>
          <div className="flex items-center justify-end gap-1.5 sm:gap-2.5 min-w-0">
            <div className="hidden sm:block">
              <PWAInstallButton lang={lang} />
            </div>
            <ThemeToggle theme={theme} onToggle={onToggleTheme} lang={lang} />
            <button
              type="button"
              onClick={onToggleLang}
              className="rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 sm:px-3 py-2 text-xs font-medium text-zinc-200 hover:text-white min-h-[40px] whitespace-nowrap"
            >
              <span className="sm:hidden">{lang === 'ar' ? 'FR' : 'AR'}</span>
              <span className="hidden sm:inline">{t.langSwitch}</span>
            </button>
          </div>
        </div>

        {isSubView && (
          <div className="border-t border-zinc-800/80 bg-[#0D0D10]">
            <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-3 sm:px-6 py-2.5">
              <button
                type="button"
                onClick={() => setActiveView('main')}
                className="inline-flex items-center gap-2 rounded-xl border border-zinc-700 bg-[#121216] px-4 py-2 text-xs sm:text-sm font-semibold text-white hover:border-red-600/60 hover:bg-zinc-900 transition-colors min-h-[44px] whitespace-nowrap shrink-0"
              >
                <BackIcon className="h-4 w-4 text-red-500 shrink-0" />
                <span>
                  {lang === 'ar' ? 'العودة للوحة الرئيسية' : 'Retour au tableau de bord'}
                </span>
              </button>

              <span className="text-xs font-medium text-zinc-400 truncate text-end">
                {activeView === 'cylinder_history'
                  ? lang === 'ar'
                    ? 'سجل طلبيات القارورات الجديدة'
                    : 'Historique des commandes d’extincteurs'
                  : lang === 'ar'
                  ? 'قسم التزويد بقارورات الإطفاء الجديدة'
                  : 'Commande d’extincteurs neufs'}
              </span>
            </div>
          </div>
        )}
      </header>

      <main className="mx-auto w-full max-w-6xl flex-1 px-4 sm:px-6 py-6 sm:py-8 space-y-8">
        <OrderedStagePanel
          stageKey={activeView}
          order={COMPANY_VIEW_STAGE_ORDER}
          axis="horizontal"
          className="space-y-8"
        >
        {activeView === 'new_cylinders' || activeView === 'cylinder_history' ? (
          <CompanyCylinderOrdersView
            mode={activeView === 'cylinder_history' ? 'history' : 'order'}
            lang={lang}
            lastSocketTick={lastSocketTick}
            onSwitchToOrder={() => setActiveView('new_cylinders')}
          />
        ) : (
          <div
            key={introRevealTick > 0 ? `main-reveal-${introRevealTick}` : 'main-static'}
            className={`space-y-8 ${
              introHolding
                ? 'opacity-0'
                : introRevealTick > 0
                ? 'see-dashboard-stagger'
                : ''
            }`}
          >
        {/* Welcome Banner */}
        <section className="rounded-2xl border border-zinc-800 bg-[#121216] p-6 flex flex-col md:flex-row md:items-center justify-between gap-6">
          <div className="space-y-2">
            <div className="flex items-center gap-2 text-xs text-red-400 font-medium">
              <Building2 className="h-4 w-4" />
              <span>
                {company.company_type === 'public' ? t.companyTypePublic : t.companyTypePrivate}
              </span>
              <span aria-hidden="true">·</span>
              <span>{lang === 'ar' ? wilaya?.nameAr : wilaya?.nameFr}</span>
            </div>
            <h1 className="font-display text-2xl sm:text-3xl font-bold text-white">
              {t.welcome} <BidiText text={company.name} />
            </h1>
            <p className="text-xs sm:text-sm text-zinc-400">
              <BidiText text={company.address} /> ·{' '}
              <bdi dir="ltr" className="font-mono-tabular">
                {company.phone}
              </bdi>
            </p>
          </div>

          <div className="shrink-0">
            {canCreateNewOrder ? (
              <button
                type="button"
                onClick={() => {
                  setOrderFormError(null);
                  setShowOrderModal(true);
                }}
                className="see-press w-full md:w-auto inline-flex items-center justify-center gap-2 rounded-xl bg-red-600 px-6 py-3.5 text-sm font-semibold text-white hover:bg-red-700 transition-colors min-h-[48px] whitespace-nowrap"
              >
                <PlusCircle className="h-4 w-4 shrink-0" />
                <span>{t.requestMaintenance}</span>
              </button>
            ) : activeOrder ? (
              <div className="flex flex-col items-center gap-2 text-center">
                <button
                  type="button"
                  onClick={handleScrollToActiveMaintenance}
                  aria-label={
                    lang === 'ar'
                      ? 'إضغط على السهم لمتابعة حالة الصيانة'
                      : 'Cliquez sur la flèche pour suivre l’état de la maintenance'
                  }
                  className="see-scroll-cue-btn group inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full transition-all duration-200 ease-out hover:translate-y-0.5 active:scale-95 focus:outline-none focus-visible:ring-2 focus-visible:ring-red-500 focus-visible:ring-offset-2 cursor-pointer"
                >
                  <svg
                    viewBox="0 0 24 24"
                    fill="none"
                    xmlns="http://www.w3.org/2000/svg"
                    className="h-5 w-5 transition-transform duration-200 ease-out group-hover:translate-y-0.5"
                    aria-hidden="true"
                  >
                    <path
                      d="M12 5V19"
                      stroke="currentColor"
                      strokeWidth="2.25"
                      strokeLinecap="round"
                    />
                    <path
                      d="M6.5 13.5L12 19L17.5 13.5"
                      stroke="currentColor"
                      strokeWidth="2.25"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                </button>
                <span className="text-xs font-semibold text-zinc-300">
                  {lang === 'ar'
                    ? 'إضغط على السهم لمتابعة حالة الصيانة'
                    : 'Cliquez sur la flèche pour suivre l’état de la maintenance'}
                </span>
              </div>
            ) : (
              <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-xs text-emerald-200 max-w-sm">
                {t.permanentClientNotice}
              </div>
            )}
          </div>
        </section>

        {/* Professional Fire Extinguisher Guide Card (Requested by user) */}
        <section className="rounded-2xl border border-zinc-800 bg-[#121216] p-6 sm:p-8 space-y-6">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-zinc-800 pb-5">
            <div className="space-y-2">
              <div className="inline-flex items-center gap-2 rounded-full border border-red-500/30 bg-red-500/10 px-3 py-1 text-xs font-semibold text-red-400">
                <PackagePlus className="h-3.5 w-3.5" />
                <span>{lang === 'ar' ? 'دليل اختيار التجهيزات' : 'Guide des équipements'}</span>
              </div>
              <h2 className="font-display text-xl sm:text-2xl font-bold text-white">
                {lang === 'ar'
                  ? 'حدّد احتياجات مؤسستك من قارورات إطفاء الحريق'
                  : 'Définissez les besoins de votre établissement en extincteurs'}
              </h2>
              <p className="text-xs sm:text-sm text-zinc-300 leading-relaxed max-w-3xl">
                {lang === 'ar'
                  ? 'نحرص على توفير قارورات إطفاء الحريق المناسبة لطبيعة نشاط مؤسستك ومخاطر الحريق الموجودة لديها، مع خيارات الأنواع والكمية المعتمدة لدى مؤسسة:'
                  : 'Nous veillons à fournir les extincteurs adaptés à l’activité de votre établissement et à ses risques.'}
                <span className="font-mono font-bold text-white ms-1.5" dir="ltr">
                  SERVICE EXTINCTEURS EST
                </span>
              </p>
            </div>

            <div className="shrink-0 flex flex-col gap-2.5 w-full md:w-auto">
              <button
                ref={orderCylindersBtnRef}
                type="button"
                onClick={() => setActiveView('new_cylinders')}
                onAnimationEnd={() => setShakeOrderBtn(false)}
                className={`w-full inline-flex items-center justify-center gap-2 rounded-xl bg-red-600 px-5 py-3 text-xs sm:text-sm font-semibold text-white hover:bg-red-700 transition-colors min-h-[44px] whitespace-nowrap ${
                  shakeOrderBtn && !hasActiveCylinderOrder ? 'animate-see-nudge-once' : ''
                }`}
              >
                {hasActiveCylinderOrder ? (
                  <>
                    <Truck className="h-4 w-4 shrink-0" />
                    <span>
                      {lang === 'ar'
                        ? 'تتبع طلبية القارورات الجارية'
                        : 'Suivre ma commande d’extincteurs'}
                    </span>
                  </>
                ) : (
                  <>
                    <PackagePlus className="h-4 w-4 shrink-0" />
                    <span>
                      {lang === 'ar'
                        ? 'تصفح الأنواع وطلب قارورات جديدة'
                        : 'Commander des extincteurs neufs'}
                    </span>
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={() => setActiveView('cylinder_history')}
                className="see-press w-full inline-flex items-center justify-center gap-2 rounded-xl border border-zinc-700 bg-zinc-900 px-5 py-3 text-xs sm:text-sm font-semibold text-white hover:border-red-500/70 hover:bg-zinc-800 transition-colors min-h-[44px] whitespace-nowrap"
              >
                <History className="h-4 w-4 text-red-400 shrink-0" />
                <span>{lang === 'ar' ? 'سجل طلبيات القارورات' : 'Historique des commandes d’extincteurs'}</span>
              </button>
            </div>
          </div>

          {/* 3 Categories Grid */}
          <div className="see-stagger-grid grid grid-cols-1 md:grid-cols-3 gap-5">
            {/* 1. Poudre */}
            <div className="see-card-lift rounded-xl border border-zinc-800 bg-zinc-950/70 p-5 space-y-3 flex flex-col justify-between">
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-red-600/20 text-red-400 font-mono text-xs font-bold">
                    01
                  </span>
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-red-400">
                    Poudre
                  </span>
                </div>
                <h3 className="font-bold text-sm sm:text-base text-white">
                  {lang === 'ar'
                    ? 'قارورات إطفاء الحريق بالبودرة الجافة'
                    : 'Extincteurs à Poudre Sèche'}
                </h3>
                <p className="text-xs sm:text-sm text-zinc-300 leading-relaxed">
                  {lang === 'ar'
                    ? 'تُستخدم لإخماد مجموعة واسعة من الحرائق، بما فيها حرائق المواد الصلبة القابلة للاشتعال، والسوائل القابلة للاشتعال، والغازات، وكذلك حرائق التجهيزات الكهربائية.'
                    : 'Efficace sur une large gamme de feux (solides, liquides, gaz et équipements électriques).'}
                </p>
              </div>
              <div className="pt-2 border-t border-zinc-800/80 text-[11px] text-zinc-400">
                {lang === 'ar' ? 'متعددة الاستخدامات وعالية الأداء' : 'Polyvalente et haute performance'}
              </div>
            </div>

            {/* 2. CO2 */}
            <div className="see-card-lift rounded-xl border border-zinc-800 bg-zinc-950/70 p-5 space-y-3 flex flex-col justify-between">
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-sky-600/20 text-sky-400 font-mono text-xs font-bold">
                    02
                  </span>
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-sky-400">
                    CO2
                  </span>
                </div>
                <h3 className="font-bold text-sm sm:text-base text-white">
                  {lang === 'ar'
                    ? 'قارورات إطفاء الحريق بغاز ثاني أكسيد الكربون'
                    : 'Extincteurs au Dioxyde de Carbone (CO2)'}
                </h3>
                <p className="text-xs sm:text-sm text-zinc-300 leading-relaxed">
                  {lang === 'ar'
                    ? 'مناسبة بشكل خاص لحرائق السوائل القابلة للاشتعال والتجهيزات الكهربائية، ولا تترك بقايا بعد الاستخدام، مما يجعلها خياراً مناسباً لغرف الكهرباء والمكاتب ومراكز الأجهزة الإلكترونية.'
                    : 'Idéal pour les feux électriques et de liquides. Ne laisse aucun résidu après utilisation.'}
                </p>
              </div>
              <div className="pt-2 border-t border-zinc-800/80 text-[11px] text-zinc-400">
                {lang === 'ar' ? 'نظيفة ولا تترك بقايا' : 'Propre sans résidus'}
              </div>
            </div>

            {/* 3. EAU */}
            <div className="see-card-lift rounded-xl border border-zinc-800 bg-zinc-950/70 p-5 space-y-3 flex flex-col justify-between">
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-emerald-600/20 text-emerald-400 font-mono text-xs font-bold">
                    03
                  </span>
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-emerald-400">
                    Eau
                  </span>
                </div>
                <h3 className="font-bold text-sm sm:text-base text-white">
                  {lang === 'ar'
                    ? 'قارورات إطفاء الحريق بالماء'
                    : 'Extincteurs à Eau'}
                </h3>
                <p className="text-xs sm:text-sm text-zinc-300 leading-relaxed">
                  {lang === 'ar'
                    ? 'مخصصة أساساً لإخماد حرائق المواد الصلبة العادية، مثل الخشب والورق والأقمشة والكرتون، وتُستخدم في الأماكن التي تحتوي على هذه المواد، ولا يجوز استخدامها على الحرائق الكهربائية أو حرائق الزيوت والسوائل القابلة للاشتعال.'
                    : 'Conçue pour les feux de solides (bois, papier, tissus). Interdite sur feux électriques et d’hydrocarbures.'}
                </p>
              </div>
              <div className="pt-2 border-t border-zinc-800/80 text-[11px] text-amber-400/90 font-medium">
                {lang === 'ar' ? 'تنبيه: لا تستخدم على الكهرباء أو الزيوت' : 'Attention : Ne pas utiliser sur électricité'}
              </div>
            </div>
          </div>
        </section>
        {createdConfirmation && (
          <section
            ref={createdConfirmationRef}
            data-notice-scroll="true"
            data-notice-tick={noticeTick}
            role="status"
            className="scroll-mt-24 rounded-2xl border border-emerald-500/40 bg-emerald-500/10 p-6 space-y-3"
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-emerald-400 font-semibold text-sm">
                <CheckCircle2 className="h-5 w-5" />
                <span>{lang === 'ar' ? 'تم تسجيل طلب الصيانة بنجاح' : 'Commande enregistrée'}</span>
              </div>
              <button
                type="button"
                onClick={() => setCreatedConfirmation(null)}
                className="p-1.5 text-zinc-400 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="text-sm text-zinc-200">
              {t.serialNumber}:{' '}
              <span className="font-mono-tabular font-bold text-white text-base">
                {createdConfirmation.serialNumber}
              </span>
            </div>
            <p className="text-sm font-medium text-emerald-300">{createdConfirmation.message}</p>
          </section>
        )}

        {cancelSuccessMsg && (
          <SuccessNoticeBanner
            message={cancelSuccessMsg}
            noticeKey={noticeTick}
            closeLabel={t.close}
            onDismiss={() => setCancelSuccessMsg(null)}
          />
        )}

        {/* Active Order Box (مربع الطلب) */}
        {activeOrder && (
          <section
            ref={activeOrderSectionRef}
            className="rounded-2xl border border-zinc-800 bg-[#121216] p-6 space-y-5"
          >
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-zinc-800 pb-4">
              <div>
                <div className="text-xs text-zinc-400">
                  {lang === 'ar' ? 'طلب الصيانة الجاري' : 'Commande de maintenance en cours'}
                </div>
                <div className="mt-1 flex items-center gap-3">
                  <span className="font-mono-tabular text-xl font-bold text-white">
                    {activeOrder.serial_number}
                  </span>
                  <StatusLabel status={activeOrder.status} lang={lang} />
                </div>
              </div>

              <button
                type="button"
                onClick={() => setTrackingOrder(activeOrder)}
                onAnimationEnd={() => setShakeTrackBtn(false)}
                className={`inline-flex items-center justify-center gap-2 rounded-xl bg-white px-5 py-2.5 text-sm font-bold text-zinc-950 hover:bg-zinc-200 transition-colors min-h-[44px] ${
                  shakeTrackBtn ? 'animate-see-track-shake-once' : ''
                }`}
              >
                <ClipboardList className="h-4 w-4 text-red-600" />
                <span>{t.trackOrder}</span>
              </button>
            </div>

            {(() => {
              const activeIdx = ORDER_STATUS_SEQUENCE.indexOf(activeOrder.status);
              return (
                <WorkflowStageRail
                  lang={lang}
                  className="rounded-xl border border-zinc-800/80 bg-zinc-950/60 px-4 py-3"
                  steps={ORDER_STATUS_SEQUENCE.map((st, stIdx) => ({
                    id: st,
                    labelAr: STATUS_LABELS[st].ar,
                    labelFr: STATUS_LABELS[st].fr,
                    state:
                      stIdx < activeIdx || activeOrder.status === 'delivered'
                        ? 'completed'
                        : stIdx === activeIdx
                        ? 'active'
                        : 'pending',
                  }))}
                />
              );
            })()}

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 text-sm">
              <div className="rounded-xl border border-zinc-800/80 bg-zinc-950/60 p-4">
                <div className="text-xs text-zinc-500">{t.companyName}</div>
                <div className="mt-1 font-medium text-white">
                  <BidiText text={company.name} />
                </div>
              </div>
              <div className="rounded-xl border border-zinc-800/80 bg-zinc-950/60 p-4">
                <div className="text-xs text-zinc-500">
                  {t.wilayaLabel} · {t.addressLabel}
                </div>
                <div className="mt-1 font-medium text-white">
                  {lang === 'ar' ? wilaya?.nameAr : wilaya?.nameFr} —{' '}
                  <BidiText text={company.address} />
                </div>
              </div>
              <div className="rounded-xl border border-zinc-800/80 bg-zinc-950/60 p-4 space-y-2">
                <div>
                  <div className="text-xs text-zinc-500">{t.approxCount}</div>
                  <div className="mt-0.5 font-mono-tabular text-lg font-bold text-white">
                    {activeOrder.approximate_count}
                  </div>
                </div>
                {/* Automatically reveal Actual Count once collected, keeping Approx intact */}
                {activeOrder.actual_count !== null && (
                  <div className="border-t border-zinc-800 pt-2">
                    <div className="text-xs font-medium text-emerald-400">{t.actualCount}</div>
                    <div className="mt-0.5 font-mono-tabular text-lg font-bold text-emerald-300">
                      {activeOrder.actual_count}
                    </div>
                  </div>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-4 border-t border-zinc-800 pt-4 text-xs">
              <div className="flex items-center gap-4">
                <span className="text-zinc-400">{t.paymentStatus}:</span>
                <PaymentStatusText status={activeOrder.payment_status} lang={lang} />
                {activeOrder.amount_dzd !== null && (
                  <span className="font-mono-tabular font-semibold text-white">
                    {activeOrder.amount_dzd.toLocaleString()} {t.dzd}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-3 text-zinc-500 font-mono-tabular">
                {activeOrder.nearest_expiry_date && (
                  <span>
                    {t.nearestExpiry}: {activeOrder.nearest_expiry_date}
                  </span>
                )}
                {activeOrder.status === 'awaiting_confirmation' && (
                  <button
                    type="button"
                    onClick={() => {
                      setCancelOrderTarget(activeOrder);
                      setCancelReason('');
                      setCancelError(null);
                    }}
                    className="font-sans text-[11px] text-zinc-500 hover:text-red-400 underline-offset-4 hover:underline transition-colors"
                  >
                    {lang === 'ar' ? 'إلغاء الطلب' : 'Annuler la demande'}
                  </button>
                )}
              </div>
            </div>
          </section>
        )}

        {/* Safe & Proper Fire Extinguisher Usage Guide (Standalone Frame) */}
        <section className="rounded-2xl border border-zinc-800 bg-[#121216] p-6 sm:p-8 space-y-6">
          <div className="space-y-2 border-b border-zinc-800 pb-5">
            <div className="inline-flex items-center gap-2 text-xs font-semibold text-red-400">
              <ShieldCheck className="h-4 w-4 shrink-0" />
              <span>{lang === 'ar' ? 'إرشادات السلامة المهنية' : 'Consignes de sécurité'}</span>
            </div>
            <h2 className="font-display text-xl sm:text-2xl font-bold text-white leading-snug">
              {lang === 'ar'
                ? 'دليل الاستخدام الصحيح والآمن لقارورات إطفاء الحريق'
                : 'Guide d’utilisation correcte et sécurisée des extincteurs'}
            </h2>
            <p className="text-xs sm:text-sm text-zinc-300 leading-relaxed max-w-3xl">
              {lang === 'ar'
                ? 'تعليمات أساسية لضمان الاستخدام الفعّال والسليم لقارورات الإطفاء عند نشوب الحرائق.'
                : 'Instructions essentielles pour garantir une utilisation efficace et sûre des extincteurs en cas de départ de feu.'}
            </p>
          </div>

          <div className="space-y-4">
            <h3 className="flex items-center gap-2 text-sm sm:text-base font-bold text-white">
              <Flame className="h-4 w-4 text-red-500 shrink-0" />
              <span>{lang === 'ar' ? 'خطوات الاستخدام' : 'Étapes d’utilisation'}</span>
            </h3>

            <ol className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3.5 sm:gap-4">
              {SAFE_USAGE_STEPS.map((step) => (
                <li
                  key={step.num}
                  className="rounded-xl border border-zinc-800 bg-zinc-950/70 p-4 flex items-start gap-3"
                >
                  <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-red-600/15 border border-red-500/30 text-red-400 font-mono-tabular text-xs font-bold mt-0.5">
                    {step.num}
                  </span>
                  <div className="space-y-1 min-w-0">
                    <div className="text-xs sm:text-sm font-bold text-white">
                      {lang === 'ar' ? `${step.titleAr}:` : `${step.titleFr} :`}
                    </div>
                    <p className="text-xs sm:text-sm text-zinc-300 leading-relaxed">
                      {lang === 'ar' ? step.descAr : step.descFr}
                    </p>
                  </div>
                </li>
              ))}
            </ol>
          </div>

          {/* Highlighted Red Warning Frame for Dry Powder Extinguishers */}
          <div
            role="note"
            className="rounded-xl border-2 border-red-500/75 bg-red-600/10 p-4 sm:p-5 space-y-2.5"
          >
            <div className="flex items-center gap-2.5">
              <span
                className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-red-600 text-white shadow-sm"
                aria-hidden="true"
              >
                <AlertTriangle className="h-4 w-4 shrink-0" />
              </span>
              <h3 className="text-sm sm:text-base font-bold text-red-400">
                {lang === 'ar'
                  ? 'تنبيه خاص بقارورات البودرة الجافة'
                  : 'Attention particulière : extincteurs à poudre sèche'}
              </h3>
            </div>
            <div className="flex items-start gap-2.5">
              <span
                className="mt-1 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-red-600 text-[10px] font-extrabold text-white"
                aria-hidden="true"
              >
                !
              </span>
              <p className="text-xs sm:text-sm font-medium text-zinc-200 leading-relaxed">
                {lang === 'ar'
                  ? 'قبل استعمال قارورة البودرة، يُنصح بإمالتها وتحريكها برفق عدة مرات، للمساعدة على تفكيك أي تكتلات محتملة وضمان انسيابية البودرة عند خروجها أثناء الإطفاء.'
                  : 'Avant d’utiliser un extincteur à poudre, il est conseillé de l’incliner et de le secouer doucement plusieurs fois afin de dissoudre tout tassement éventuel et d’assurer une diffusion fluide de la poudre.'}
              </p>
            </div>
          </div>

          {/* Guide Footer Actions: Compact PDF Guide Button (Right in AR / Left in FR) + Clean Circular Up-Arrow */}
          <div className="flex items-center justify-between gap-3 sm:grid sm:grid-cols-[1fr_auto_1fr] pt-1">
            <a
              {...getDirectDownloadAnchorProps(
                lang === 'ar'
                  ? '/guides/service-extincteurs-est-guide-ar.pdf'
                  : '/guides/service-extincteurs-est-guide-fr.pdf',
                lang === 'ar'
                  ? 'SERVICE-EXTINCTEURS-EST-Guide-Utilisation-AR.pdf'
                  : 'SERVICE-EXTINCTEURS-EST-Guide-Utilisation-FR.pdf'
              )}
              className="see-pdf-guide-btn group sm:justify-self-start inline-flex items-center gap-2 rounded-xl px-3 py-2 text-xs font-bold transition-all duration-200 hover:-translate-y-0.5 active:scale-95 min-h-[40px] whitespace-nowrap cursor-pointer"
            >
              <svg
                viewBox="0 0 24 24"
                fill="none"
                xmlns="http://www.w3.org/2000/svg"
                className="h-5 w-5 shrink-0"
                aria-hidden="true"
              >
                <path
                  d="M6 2.75H14.2L19 7.55V20.25C19 20.8023 18.5523 21.25 18 21.25H6C5.44772 21.25 5 20.8023 5 20.25V3.75C5 3.19772 5.44772 2.75 6 2.75Z"
                  className="stroke-red-500 group-hover:stroke-white transition-colors"
                  strokeWidth="1.7"
                  strokeLinejoin="round"
                />
                <path
                  d="M14 2.75V7.75H19"
                  className="stroke-red-500 group-hover:stroke-white transition-colors"
                  strokeWidth="1.7"
                  strokeLinejoin="round"
                />
                <rect
                  x="3"
                  y="12"
                  width="14.5"
                  height="6.4"
                  rx="1.5"
                  className="fill-red-600 group-hover:fill-white transition-colors"
                />
                <text
                  x="10.25"
                  y="16.75"
                  textAnchor="middle"
                  fontSize="5.2"
                  fontWeight="800"
                  fontFamily="ui-sans-serif, system-ui, sans-serif"
                  className="fill-white group-hover:fill-red-600 transition-colors"
                >
                  PDF
                </text>
              </svg>
              <span>
                {lang === 'ar' ? 'ملف دليل الإستخدام' : 'Guide d’utilisation PDF'}
              </span>
            </a>

            <button
              type="button"
              onClick={handleScrollToOrderCylinders}
              aria-label={
                lang === 'ar'
                  ? 'الصعود إلى زر تصفح الأنواع وطلب قارورات جديدة'
                  : 'Remonter vers le bouton Commander des extincteurs neufs'
              }
              title={
                lang === 'ar'
                  ? 'تصفح الأنواع وطلب قارورات جديدة'
                  : 'Commander des extincteurs neufs'
              }
              className="see-scroll-cue-btn group sm:justify-self-center inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full transition-all duration-200 ease-out hover:-translate-y-0.5 active:scale-95 focus:outline-none focus-visible:ring-2 focus-visible:ring-red-500 focus-visible:ring-offset-2 cursor-pointer"
            >
              <svg
                viewBox="0 0 24 24"
                fill="none"
                xmlns="http://www.w3.org/2000/svg"
                className="h-5 w-5 transition-transform duration-200 ease-out group-hover:-translate-y-0.5"
                aria-hidden="true"
              >
                <path
                  d="M12 19V5"
                  stroke="currentColor"
                  strokeWidth="2.25"
                  strokeLinecap="round"
                />
                <path
                  d="M6.5 10.5L12 5L17.5 10.5"
                  stroke="currentColor"
                  strokeWidth="2.25"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </button>

            <span className="hidden sm:block" aria-hidden="true" />
          </div>
        </section>

        {/* Past Maintenance History */}
        <section className="rounded-2xl border border-zinc-800 bg-[#121216] p-6 space-y-4">
          <h2 className="text-base font-bold text-white">{t.pastHistory}</h2>

          {pastOrders.length === 0 ? (
            <p className="text-sm text-zinc-500 py-4">{t.noOrdersYet}</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[600px] text-start text-sm">
                <thead>
                  <tr className="border-b border-zinc-800 text-xs text-zinc-400">
                    <th className="py-3 px-3 text-start font-medium">{t.serialNumber}</th>
                    <th className="py-3 px-3 text-start font-medium">{t.approxCount}</th>
                    <th className="py-3 px-3 text-start font-medium">{t.actualCount}</th>
                    <th className="py-3 px-3 text-start font-medium">{t.amountLabel}</th>
                    <th className="py-3 px-3 text-start font-medium">{t.paymentStatus}</th>
                    <th className="py-3 px-3 text-start font-medium">
                      {lang === 'ar' ? 'تاريخ التسليم' : 'Livré le'}
                    </th>
                    <th className="py-3 px-3 text-end font-medium" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-800/70">
                  {pastOrders.map((order) => (
                    <tr key={order.id} className="hover:bg-zinc-900/40">
                      <td className="py-3 px-3 font-mono-tabular font-semibold text-white">
                        {order.serial_number}
                      </td>
                      <td className="py-3 px-3 font-mono-tabular text-zinc-300">
                        {order.approximate_count}
                      </td>
                      <td className="py-3 px-3 font-mono-tabular text-emerald-400 font-semibold">
                        {order.actual_count ?? '—'}
                      </td>
                      <td className="py-3 px-3 font-mono-tabular text-white">
                        {order.amount_dzd !== null
                          ? `${order.amount_dzd.toLocaleString()} ${t.dzd}`
                          : '—'}
                      </td>
                      <td className="py-3 px-3">
                        <PaymentStatusText status={order.payment_status} lang={lang} />
                      </td>
                      <td className="py-3 px-3 font-mono-tabular text-zinc-400">
                        {order.delivered_at || '—'}
                      </td>
                      <td className="py-3 px-3 text-end">
                        <button
                          type="button"
                          onClick={() => setTrackingOrder(order)}
                          className="text-xs font-medium text-red-400 hover:text-red-300 whitespace-nowrap"
                        >
                          {t.trackOrder}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {data.pastPagination && data.pastPagination.total > 0 && (
            <PaginationControls
              pagination={data.pastPagination}
              onPageChange={setPastPage}
              onPageSizeChange={(nextSize) => {
                setPastPageSize(nextSize);
                setPastPage(1);
              }}
              lang={lang}
            />
          )}
        </section>
          </div>
        )}
        </OrderedStagePanel>
      </main>

      {/* Company Dashboard Footer */}
      <footer className="mt-8 border-t border-zinc-800/80 bg-[#121216]">
        {data.canSubmitComplaint && (
          <div className="mx-auto max-w-6xl px-4 sm:px-6 pt-5 pb-4 flex flex-col items-center gap-3">
            {complaintSuccessMsg && (
              <SuccessNoticeBanner
                message={complaintSuccessMsg}
                noticeKey={noticeTick}
                closeLabel={t.close}
                className="w-full max-w-xl"
                onDismiss={() => setComplaintSuccessMsg(null)}
              />
            )}

            <button
              type="button"
              onClick={() => {
                setComplaintError(null);
                setComplaintSuccessMsg(null);
                setShowComplaintModal(true);
              }}
              className="inline-flex items-center justify-center gap-2 rounded-xl border border-zinc-700 bg-zinc-900 px-5 py-2.5 text-xs sm:text-sm font-semibold text-zinc-200 hover:border-red-500/60 hover:text-white transition-colors min-h-[44px]"
            >
              <MessageSquareWarning className="h-4 w-4 text-red-400 shrink-0" />
              <span>
                {lang === 'ar'
                  ? 'تقديم ملاحظات أو شكوى'
                  : 'Soumettre une remarque ou réclamation'}
              </span>
            </button>
          </div>
        )}
        <div
          className={`mx-auto max-w-6xl px-4 sm:px-6 py-3.5 ${
            data.canSubmitComplaint ? 'border-t border-zinc-800/60' : ''
          }`}
        >
          <PlatformAffiliationNotice lang={lang} />
        </div>
      </footer>

      {/* Feedback / Complaint Submission Modal */}
      {showComplaintModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4"
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget && !submittingComplaint) {
              setComplaintText('');
              setComplaintError(null);
              setShowComplaintModal(false);
            }
          }}
        >
          <form
            onSubmit={handleSubmitComplaint}
            className="w-full max-w-lg max-h-[90dvh] overflow-y-auto overscroll-contain rounded-2xl border border-zinc-800 bg-[#121216] p-6 shadow-2xl space-y-4"
          >
            <div className="flex items-center justify-between border-b border-zinc-800 pb-3.5">
              <div className="flex items-center gap-2">
                <MessageSquareWarning className="h-5 w-5 text-red-500 shrink-0" />
                <h3 className="text-base font-bold text-white">
                  {lang === 'ar'
                    ? 'تقديم ملاحظات أو شكوى'
                    : 'Soumettre une remarque ou réclamation'}
                </h3>
              </div>
              <button
                type="button"
                disabled={submittingComplaint}
                onClick={() => {
                  setComplaintText('');
                  setComplaintError(null);
                  setShowComplaintModal(false);
                }}
                className="p-2 text-zinc-400 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <p className="text-xs text-zinc-400 leading-relaxed">
              {lang === 'ar'
                ? 'يمكنكم كتابة أي ملاحظة أو شكوى حول الخدمة، وستصل مباشرة إلى الإدارة للمتابعة والمعالجة.'
                : 'Rédigez votre remarque ou réclamation concernant le service ; elle sera transmise directement à l’administration.'}
            </p>

            <div>
              <label
                htmlFor="company-complaint-textarea"
                className="block text-xs font-medium text-zinc-300 mb-1.5"
              >
                {lang === 'ar' ? 'نص الملاحظة أو الشكوى' : 'Votre message'}{' '}
                <span className="text-red-500">*</span>
              </label>
              <textarea
                id="company-complaint-textarea"
                rows={5}
                maxLength={2000}
                required
                dir={resolveSmartInputDir(complaintText, lang, { multiline: true })}
                value={complaintText}
                onChange={(e) => {
                  setComplaintText(e.target.value);
                  if (complaintError) setComplaintError(null);
                }}
                placeholder={
                  lang === 'ar'
                    ? 'اكتب ملاحظاتك أو شكواك هنا بالتفصيل...'
                    : 'Décrivez votre remarque ou réclamation en détail...'
                }
                className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 py-3 text-sm text-white focus:border-red-600 focus:outline-none resize-y min-h-[120px]"
              />
              <div className="mt-1 flex justify-end text-[11px] font-mono-tabular text-zinc-500">
                {complaintText.length} / 2000
              </div>
            </div>

            {complaintError && (
              <div
                data-notice-scroll="true"
                data-notice-tick={noticeTick}
                role="alert"
                className="rounded-xl border border-red-500/40 bg-red-500/10 px-3.5 py-2.5 text-xs text-red-300 flex items-start gap-2"
              >
                <AlertTriangle className="h-4 w-4 text-red-400 shrink-0 mt-0.5" />
                <span>{complaintError}</span>
              </div>
            )}

            <div className="flex items-center gap-3 pt-1">
              <button
                type="button"
                disabled={submittingComplaint}
                onClick={() => {
                  setComplaintText('');
                  setComplaintError(null);
                  setShowComplaintModal(false);
                }}
                className="flex-1 rounded-xl border border-zinc-800 bg-zinc-900 py-2.5 text-sm font-medium text-zinc-300 hover:text-white min-h-[44px]"
              >
                {lang === 'ar' ? 'إلغاء' : 'Annuler'}
              </button>
              <button
                type="submit"
                disabled={submittingComplaint || complaintText.trim().length < 5}
                className="flex-1 inline-flex items-center justify-center gap-2 rounded-xl bg-red-600 py-2.5 text-sm font-semibold text-white hover:bg-red-700 disabled:opacity-40 min-h-[44px]"
              >
                <Send className="h-4 w-4" />
                <span>
                  {submittingComplaint ? '...' : lang === 'ar' ? 'إرسال' : 'Envoyer'}
                </span>
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Request Maintenance Modal */}
      {showOrderModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4">
          <div className="w-full max-w-md rounded-2xl border border-zinc-800 bg-[#121216] p-6 shadow-2xl space-y-5 max-h-[90dvh] overflow-y-auto overscroll-contain">
            <div className="flex items-center justify-between border-b border-zinc-800 pb-4">
              <h3 className="text-base font-bold text-white">{t.requestMaintenance}</h3>
              <button
                type="button"
                onClick={() => setShowOrderModal(false)}
                className="p-2 text-zinc-400 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {orderFormError && (
              <div
                data-notice-scroll="true"
                data-notice-tick={noticeTick}
                role="alert"
                className="rounded-xl border border-red-500/40 bg-red-500/10 p-3.5 text-xs text-red-300 flex items-start gap-2"
              >
                <AlertTriangle className="h-4 w-4 text-red-400 shrink-0 mt-0.5" />
                <span>{orderFormError}</span>
              </div>
            )}

            <form onSubmit={handleSubmitOrder} className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-zinc-300 mb-1.5">
                  {t.approxCount} <span className="text-red-500">*</span>
                </label>
                <input
                  type="number"
                  min={1}
                  required
                  value={approxCount}
                  onChange={(e) => setApproxCount(e.target.value)}
                  className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 py-2.5 text-sm font-mono-tabular text-white focus:border-red-600 focus:outline-none min-h-[44px]"
                />
                {violatesMin25 && (
                  <p className="mt-2 text-xs font-bold text-red-500">{t.min25Error}</p>
                )}
              </div>

              <div className="min-w-0">
                <label className="block text-xs font-medium text-zinc-300 mb-1.5">
                  {t.nearestExpiry} <span className="text-red-500">*</span>
                </label>
                <ExpiryDateInput
                  lang={lang}
                  value={nearestExpiry}
                  onChange={(nextIso) => {
                    setNearestExpiry(nextIso);
                    if (orderFormError) setOrderFormError(null);
                  }}
                  onValidationChange={setNearestExpiryValidation}
                  required
                  ariaLabel={t.nearestExpiry}
                />
                <p className="mt-1.5 text-[11px] text-zinc-400">
                  {lang === 'ar'
                    ? 'المطلوب هو تاريخ أقرب قارورة انتهاءً للصلاحية.'
                    : 'Indiquez la date d’expiration de l’extincteur le plus proche de l’échéance.'}
                </p>
              </div>

              <div className="flex items-center gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setShowOrderModal(false)}
                  className="flex-1 rounded-xl border border-zinc-800 bg-zinc-900 py-2.5 text-sm font-medium text-zinc-300 min-h-[44px]"
                >
                  {t.cancel}
                </button>
                <button
                  type="submit"
                  disabled={submitting || violatesMin25}
                  className="flex-1 rounded-xl bg-red-600 py-2.5 text-sm font-semibold text-white hover:bg-red-700 disabled:opacity-40 min-h-[44px]"
                >
                  {submitting ? '...' : t.confirm}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Tracking Drawer / Modal */}
      {trackingOrder && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4">
          <div className="w-full max-w-lg rounded-2xl border border-zinc-800 bg-[#121216] p-6 shadow-2xl space-y-6 max-h-[90dvh] overflow-y-auto overscroll-contain">
            <div className="flex items-center justify-between border-b border-zinc-800 pb-4">
              <div>
                <div className="text-xs text-zinc-400">{t.trackOrder}</div>
                <div className="font-mono-tabular text-lg font-bold text-white">
                  {trackingOrder.serial_number}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setTrackingOrder(null)}
                className="p-2 text-zinc-400 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <OrderStatusStepper currentStatus={trackingOrder.status} lang={lang} />

            <div className="border-t border-zinc-800 pt-4 space-y-2 text-xs">
              <div className="flex justify-between text-zinc-400">
                <span>{t.approxCount}:</span>
                <span className="font-mono-tabular font-semibold text-white">
                  {trackingOrder.approximate_count}
                </span>
              </div>
              {trackingOrder.actual_count !== null && (
                <div className="flex justify-between text-emerald-400">
                  <span>{t.actualCount}:</span>
                  <span className="font-mono-tabular font-bold">{trackingOrder.actual_count}</span>
                </div>
              )}
              <div className="flex justify-between items-center pt-1">
                <span className="text-zinc-400">{t.paymentStatus}:</span>
                <PaymentStatusText status={trackingOrder.payment_status} lang={lang} />
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Cancel Maintenance Order Confirmation Modal (awaiting_confirmation only) */}
      {cancelOrderTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4">
          <form
            onSubmit={handleCancelMaintenanceOrder}
            className="w-full max-w-md max-h-[90dvh] overflow-y-auto overscroll-contain rounded-2xl border border-zinc-800 bg-[#121216] p-6 shadow-2xl space-y-4"
          >
            <div className="flex items-center justify-between border-b border-zinc-800 pb-3">
              <div>
                <h3 className="text-base font-bold text-white">
                  {lang === 'ar' ? 'تأكيد إلغاء طلب الصيانة' : 'Confirmer l’annulation'}
                </h3>
                <p className="text-xs text-zinc-400 font-mono-tabular mt-0.5">
                  {cancelOrderTarget.serial_number}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setCancelOrderTarget(null)}
                className="p-2 text-zinc-400 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <p className="text-xs sm:text-sm text-zinc-300 leading-relaxed">
              {lang === 'ar'
                ? 'هل تريد إلغاء طلب الصيانة هذا؟ سيتم إشعار الإدارة فوراً ويمكنكم إرسال طلب جديد في أي وقت.'
                : 'Voulez-vous annuler cette demande de maintenance ? L’administration sera notifiée et vous pourrez créer une nouvelle demande à tout moment.'}
            </p>

            <div>
              <label className="block text-xs font-medium text-zinc-300 mb-1.5">
                {lang === 'ar' ? 'سبب الإلغاء (اختياري)' : 'Motif (optionnel)'}
              </label>
              <input
                type="text"
                maxLength={250}
                dir={resolveSmartInputDir(cancelReason, lang)}
                value={cancelReason}
                onChange={(e) => setCancelReason(e.target.value)}
                placeholder={
                  lang === 'ar'
                    ? 'مثال: تعديل الموعد أو تصحيح عدد القارورات...'
                    : 'Ex : report ou correction de quantité...'
                }
                className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 py-2.5 text-sm text-white focus:border-red-600 focus:outline-none min-h-[44px]"
              />
            </div>

            {cancelError && (
              <div
                data-notice-scroll="true"
                data-notice-tick={noticeTick}
                role="alert"
                className="rounded-xl border border-red-900/60 bg-red-950/40 px-3 py-2 text-xs text-red-300"
              >
                {cancelError}
              </div>
            )}

            <div className="flex items-center gap-3 pt-1">
              <button
                type="button"
                onClick={() => setCancelOrderTarget(null)}
                className="flex-1 rounded-xl border border-zinc-800 bg-zinc-900 py-2.5 text-sm font-medium text-zinc-300 min-h-[44px]"
              >
                {t.cancel}
              </button>
              <button
                type="submit"
                disabled={cancellingOrder}
                className="flex-1 rounded-xl bg-red-600 py-2.5 text-sm font-semibold text-white hover:bg-red-700 disabled:opacity-40 min-h-[44px]"
              >
                {cancellingOrder
                  ? '...'
                  : lang === 'ar'
                  ? 'نعم، إلغاء الطلب'
                  : 'Oui, annuler'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
