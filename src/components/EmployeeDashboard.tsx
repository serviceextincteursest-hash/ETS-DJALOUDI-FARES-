import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  BellRing,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  HardHat,
  History,
  Lock,
  LogOut,
  MapPin,
  PackageCheck,
  PackagePlus,
  Pencil,
  Phone,
  RotateCcw,
  Truck,
  Wrench,
  X,
} from 'lucide-react';
import { LayoutGroup, motion } from 'motion/react';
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
import {
  apiFetch,
  getSafeErrorMessage,
  playEmployeeAssignmentSound,
  shouldSoundEmployeeOrder,
  type PaginationMeta,
} from '../lib/api';
import { resolveSmartInputDir } from '../lib/bidi';
import {
  OrderedStagePanel,
  SPECTRA_SNAPPY_SPRING,
  SPECTRA_SPRING,
} from '../lib/stageMotion';
import { BidiText } from './BidiText';
import { PlatformAffiliationNotice } from './BrandLockup';
import { PaginationControls } from './PaginationControls';
import { PWAInstallButton } from './PWAInstallButton';
import { StatusLabel, WorkflowStageRail } from './StatusBadge';
import { ThemeToggle } from './ThemeToggle';

const EMPLOYEE_SECTION_STAGE_ORDER = ['maintenance', 'cylinders'] as const;
const EMPLOYEE_FILTER_STAGE_ORDER = ['active', 'all'] as const;

interface OrderLogItem {
  id: string;
  changed_by_name: string;
  changed_by_role: string;
  previous_status: OrderStatus | null;
  new_status: OrderStatus;
  is_undo: number;
  note: string | null;
  changed_at_date: string;
  changed_at_time: string;
}

interface EmployeeOrder {
  id: string;
  serial_number: string;
  approximate_count: number;
  actual_count: number | null;
  can_edit_actual_count: boolean;
  nearest_expiry_date: string | null;
  status: OrderStatus;
  delivered_at: string | null;
  notes: string | null;
  company_name: string;
  company_type: 'public' | 'private';
  wilaya_code: string;
  company_address: string;
  company_phone: string;
  company_manager: string;
  logs: OrderLogItem[];
}

interface EmployeeCylinderOrderItem {
  id: string;
  catalog_code: string;
  cylinder_name: string;
  category: 'poudre' | 'co2' | 'eau';
  quantity: number;
}

interface EmployeeCylinderOrder {
  id: string;
  serial_number: string;
  total_quantity: number;
  delivery_status: 'not_delivered' | 'delivered';
  delivery_progress?: 'preparing' | 'out_for_delivery' | 'delivered' | 'delivery_failed';
  delivery_note?: string | null;
  delivered_at: string | null;
  notes: string | null;
  confirmed_at: string | null;
  created_at: string;
  updated_at: string;
  can_undo_delivery: boolean;
  company_name: string;
  company_type: 'public' | 'private';
  wilaya_code: string;
  company_address: string;
  company_phone: string;
  company_manager: string;
  items: EmployeeCylinderOrderItem[];
}

export interface EmployeeAssignedEvent {
  tick: number;
  type: 'maintenance' | 'cylinder';
  orderId?: string;
  serialNumber?: string;
}

interface EmployeeTaskAlert {
  id: string;
  type: 'maintenance' | 'cylinder';
  orderId?: string;
  serialNumber?: string;
  companyName?: string;
}

interface EmployeeDashboardProps {
  lang: Lang;
  onToggleLang: () => void;
  theme: Theme;
  onToggleTheme: () => void;
  onLogout: () => void;
  employeeName: string;
  wilayas: WilayaClientInfo[];
  lastSocketTick: number;
  lastAssignedEvent?: EmployeeAssignedEvent | null;
}

const EMPLOYEE_STEPS: OrderStatus[] = [
  'awaiting_collection',
  'collected',
  'in_maintenance',
  'maintenance_completed',
  'delivered',
];

export const EmployeeDashboard: React.FC<EmployeeDashboardProps> = ({
  lang,
  onToggleLang,
  theme,
  onToggleTheme,
  onLogout,
  employeeName,
  wilayas,
  lastSocketTick,
  lastAssignedEvent,
}) => {
  const t = translations[lang];
  const [activeSection, setActiveSection] = useState<'maintenance' | 'cylinders'>('maintenance');

  // Maintenance orders state
  const [orders, setOrders] = useState<EmployeeOrder[]>([]);
  const [counts, setCounts] = useState<{ active: number; all: number }>({ active: 0, all: 0 });
  const [pagination, setPagination] = useState<PaginationMeta>({
    page: 1,
    pageSize: 20,
    total: 0,
    totalPages: 1,
  });
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<20 | 50 | 100>(20);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<'active' | 'all'>('active');
  const [expandedLogs, setExpandedLogs] = useState<Record<string, boolean>>({});

  // New cylinder delivery orders state
  const [cylinderOrders, setCylinderOrders] = useState<EmployeeCylinderOrder[]>([]);
  const [cylinderCounts, setCylinderCounts] = useState<{ active: number; all: number }>({
    active: 0,
    all: 0,
  });
  const [cylinderPagination, setCylinderPagination] = useState<PaginationMeta>({
    page: 1,
    pageSize: 20,
    total: 0,
    totalPages: 1,
  });
  const [cylinderPage, setCylinderPage] = useState(1);
  const [cylinderPageSize, setCylinderPageSize] = useState<20 | 50 | 100>(20);
  const [cylinderLoading, setCylinderLoading] = useState(true);
  const [cylinderError, setCylinderError] = useState<string | null>(null);
  const [cylinderFilter, setCylinderFilter] = useState<'active' | 'all'>('active');
  const [deliveryConfirmTarget, setDeliveryConfirmTarget] = useState<{
    order: EmployeeCylinderOrder;
    nextStatus: 'delivered' | 'not_delivered';
  } | null>(null);
  const [deliveryFailTarget, setDeliveryFailTarget] = useState<EmployeeCylinderOrder | null>(null);
  const [deliveryFailNote, setDeliveryFailNote] = useState('');

  // Live in-app task arrival notifications
  const [taskAlerts, setTaskAlerts] = useState<EmployeeTaskAlert[]>([]);
  const [highlightedOrderIds, setHighlightedOrderIds] = useState<Record<string, boolean>>({});
  const knownMaintenanceIdsRef = useRef<Set<string> | null>(null);
  const knownCylinderIdsRef = useRef<Set<string> | null>(null);
  const lastHandledEventTickRef = useRef<number>(0);

  // Modal for Actual Count when moving to 'collected'
  const [errorTick, setErrorTick] = useState(0);
  const [collectTarget, setCollectTarget] = useState<EmployeeOrder | null>(null);
  const [actualCountInput, setActualCountInput] = useState('');
  const [actionBusy, setActionBusy] = useState(false);
  const [actionError, _setActionError] = useState<string | null>(null);
  const setActionError = useCallback((msg: string | null) => {
    _setActionError(msg);
    if (msg) setErrorTick((n) => n + 1);
  }, []);

  // Modal for editing already-confirmed Actual Count (in case of mistake)
  const [editActualTarget, setEditActualTarget] = useState<EmployeeOrder | null>(null);
  const [editActualInput, setEditActualInput] = useState('');
  const [editActualError, _setEditActualError] = useState<string | null>(null);
  const setEditActualError = useCallback((msg: string | null) => {
    _setEditActualError(msg);
    if (msg) setErrorTick((n) => n + 1);
  }, []);

  // Modal for Undo / Step-back
  const [undoTarget, setUndoTarget] = useState<{
    order: EmployeeOrder;
    prevStatus: OrderStatus;
  } | null>(null);
  const [undoNote, setUndoNote] = useState('');
  const [showLogoutConfirm, setShowLogoutConfirm] = useState(false);

  const pushTaskAlert = useCallback((alert: Omit<EmployeeTaskAlert, 'id'>) => {
    setTaskAlerts((prev) => {
      if (alert.orderId && prev.some((a) => a.orderId === alert.orderId && a.type === alert.type)) {
        return prev.map((a) =>
          a.orderId === alert.orderId && a.type === alert.type
            ? {
                ...a,
                companyName: alert.companyName || a.companyName,
                serialNumber: alert.serialNumber || a.serialNumber,
              }
            : a
        );
      }
      const nextItem: EmployeeTaskAlert = {
        ...alert,
        id: `${alert.type}-${alert.orderId || Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      };
      return [nextItem, ...prev].slice(0, 5);
    });
    if (alert.orderId) {
      setHighlightedOrderIds((prev) => ({ ...prev, [alert.orderId!]: true }));
    }
  }, []);

  const loadOrders = useCallback(async () => {
    try {
      const res = await apiFetch<{
        orders: EmployeeOrder[];
        counts?: { active: number; all: number };
        pagination?: PaginationMeta;
      }>(`/api/employee/orders?filter=${filter}&page=${page}&pageSize=${pageSize}`);

      if (knownMaintenanceIdsRef.current === null) {
        knownMaintenanceIdsRef.current = new Set(res.orders.map((o) => o.id));
      } else {
        for (const ord of res.orders) {
          if (!knownMaintenanceIdsRef.current.has(ord.id)) {
            knownMaintenanceIdsRef.current.add(ord.id);
            if (ord.status !== 'delivered') {
              if (shouldSoundEmployeeOrder(ord.id)) {
                playEmployeeAssignmentSound();
              }
              pushTaskAlert({
                type: 'maintenance',
                orderId: ord.id,
                serialNumber: ord.serial_number,
                companyName: ord.company_name,
              });
            }
          }
        }
      }

      setOrders(res.orders);
      if (res.counts) setCounts(res.counts);
      if (res.pagination) {
        setPagination(res.pagination);
        if (res.pagination.page !== page) {
          setPage(res.pagination.page);
        }
      }
      setError(null);
    } catch (err) {
      setError(
        getSafeErrorMessage(
          err,
          lang,
          'تعذر تحميل المهام المسندة. يرجى المحاولة مجدداً.',
          'Impossible de charger les tâches assignées.'
        )
      );
    } finally {
      setLoading(false);
    }
  }, [filter, lang, page, pageSize, pushTaskAlert]);

  const loadCylinderOrders = useCallback(async () => {
    try {
      const res = await apiFetch<{
        orders: EmployeeCylinderOrder[];
        counts?: { active: number; all: number };
        pagination?: PaginationMeta;
      }>(
        `/api/employee/cylinder-orders?filter=${cylinderFilter}&page=${cylinderPage}&pageSize=${cylinderPageSize}`
      );

      if (knownCylinderIdsRef.current === null) {
        knownCylinderIdsRef.current = new Set(res.orders.map((o) => o.id));
      } else {
        for (const ord of res.orders) {
          if (!knownCylinderIdsRef.current.has(ord.id)) {
            knownCylinderIdsRef.current.add(ord.id);
            if (ord.delivery_status !== 'delivered') {
              if (shouldSoundEmployeeOrder(ord.id)) {
                playEmployeeAssignmentSound();
              }
              pushTaskAlert({
                type: 'cylinder',
                orderId: ord.id,
                serialNumber: ord.serial_number,
                companyName: ord.company_name,
              });
            }
          }
        }
      }

      setCylinderOrders(res.orders);
      if (res.counts) setCylinderCounts(res.counts);
      if (res.pagination) {
        setCylinderPagination(res.pagination);
        if (res.pagination.page !== cylinderPage) {
          setCylinderPage(res.pagination.page);
        }
      }
      setCylinderError(null);
    } catch (err) {
      setCylinderError(
        getSafeErrorMessage(
          err,
          lang,
          'تعذر تحميل طلبات التوصيل. يرجى المحاولة مجدداً.',
          'Impossible de charger les livraisons.'
        )
      );
    } finally {
      setCylinderLoading(false);
    }
  }, [cylinderFilter, cylinderPage, cylinderPageSize, lang, pushTaskAlert]);

  useEffect(() => {
    loadOrders();
  }, [loadOrders, lastSocketTick]);

  useEffect(() => {
    loadCylinderOrders();
  }, [loadCylinderOrders, lastSocketTick]);

  useEffect(() => {
    if (!lastAssignedEvent || lastAssignedEvent.tick === lastHandledEventTickRef.current) return;
    lastHandledEventTickRef.current = lastAssignedEvent.tick;
    pushTaskAlert({
      type: lastAssignedEvent.type,
      orderId: lastAssignedEvent.orderId,
      serialNumber: lastAssignedEvent.serialNumber,
    });
  }, [lastAssignedEvent, pushTaskAlert]);

  const handleSetCylinderProgress = async (
    order: EmployeeCylinderOrder,
    deliveryProgress: 'preparing' | 'out_for_delivery' | 'delivered' | 'delivery_failed',
    deliveryNote?: string
  ) => {
    if (actionBusy) return;
    setActionBusy(true);
    setActionError(null);
    try {
      await apiFetch(`/api/employee/cylinder-orders/${order.id}/delivery`, {
        method: 'PATCH',
        body: JSON.stringify({
          deliveryStatus: deliveryProgress === 'delivered' ? 'delivered' : 'not_delivered',
          deliveryProgress,
          deliveryNote: deliveryNote?.trim() || undefined,
        }),
      });
      setHighlightedOrderIds((prev) => {
        if (!prev[order.id]) return prev;
        const copy = { ...prev };
        delete copy[order.id];
        return copy;
      });
      setTaskAlerts((prev) => prev.filter((a) => a.orderId !== order.id));
      setDeliveryConfirmTarget(null);
      setDeliveryFailTarget(null);
      setDeliveryFailNote('');
      await loadCylinderOrders();
    } catch (err) {
      setActionError(
        getSafeErrorMessage(
          err,
          lang,
          'تعذر تحديث حالة التوصيل',
          'Erreur lors de la mise à jour de livraison'
        )
      );
      setDeliveryConfirmTarget(null);
    } finally {
      setActionBusy(false);
    }
  };

  const handleConfirmCylinderDelivery = async () => {
    if (!deliveryConfirmTarget || actionBusy) return;
    await handleSetCylinderProgress(
      deliveryConfirmTarget.order,
      deliveryConfirmTarget.nextStatus === 'delivered' ? 'delivered' : 'preparing'
    );
  };

  const handleAdvanceStatus = async (order: EmployeeOrder) => {
    const idx = ORDER_STATUS_SEQUENCE.indexOf(order.status);
    if (idx < 1 || idx >= ORDER_STATUS_SEQUENCE.length - 1) return;
    const nextStatus = ORDER_STATUS_SEQUENCE[idx + 1];

    if (nextStatus === 'collected') {
      setActualCountInput(String(order.actual_count ?? order.approximate_count));
      setActionError(null);
      setCollectTarget(order);
      return;
    }

    setActionBusy(true);
    setActionError(null);
    try {
      await apiFetch(`/api/employee/orders/${order.id}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ newStatus: nextStatus }),
      });
      await loadOrders();
    } catch (err) {
      setActionError(
        getSafeErrorMessage(err, lang, 'تعذر تحديث الحالة', 'Erreur de mise à jour')
      );
    } finally {
      setActionBusy(false);
    }
  };

  const handleConfirmCollected = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!collectTarget) return;
    setActionBusy(true);
    setActionError(null);
    try {
      await apiFetch(`/api/employee/orders/${collectTarget.id}/status`, {
        method: 'PATCH',
        body: JSON.stringify({
          newStatus: 'collected',
          actualCount: Number(actualCountInput),
        }),
      });
      setCollectTarget(null);
      await loadOrders();
    } catch (err) {
      setActionError(
        getSafeErrorMessage(err, lang, 'يرجى التحقق من العدد', 'Quantité invalide')
      );
    } finally {
      setActionBusy(false);
    }
  };

  const handleConfirmEditActual = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editActualTarget || actionBusy) return;
    const trimmed = editActualInput.trim();
    const parsed = Number(trimmed);
    if (!trimmed || !Number.isInteger(parsed) || parsed < 1) {
      setEditActualError(
        lang === 'ar'
          ? 'يرجى إدخال عدد حقيقي صحيح أكبر من الصفر.'
          : 'Veuillez saisir une quantité réelle entière supérieure à zéro.'
      );
      return;
    }

    setActionBusy(true);
    setEditActualError(null);
    try {
      await apiFetch(`/api/employee/orders/${editActualTarget.id}/actual-count`, {
        method: 'PATCH',
        body: JSON.stringify({ actualCount: parsed }),
      });
      setEditActualTarget(null);
      await loadOrders();
    } catch (err) {
      setEditActualError(
        getSafeErrorMessage(
          err,
          lang,
          'تعذر تعديل العدد الحقيقي',
          'Erreur lors de la modification'
        )
      );
    } finally {
      setActionBusy(false);
    }
  };

  const handleConfirmUndo = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!undoTarget) return;
    setActionBusy(true);
    setActionError(null);
    try {
      await apiFetch(`/api/employee/orders/${undoTarget.order.id}/status`, {
        method: 'PATCH',
        body: JSON.stringify({
          newStatus: undoTarget.prevStatus,
          isUndo: true,
          note: undoNote || (lang === 'ar' ? 'تراجع عن خطأ في الحالة' : 'Correction de statut'),
        }),
      });
      setUndoTarget(null);
      setUndoNote('');
      await loadOrders();
    } catch (err) {
      setActionError(
        getSafeErrorMessage(err, lang, 'تعذر التراجع', 'Erreur lors de l’annulation')
      );
    } finally {
      setActionBusy(false);
    }
  };

  const visibleOrders = orders;

  const getWilayaName = (code: string) => {
    const w = wilayas.find((item) => item.code === code);
    return w ? (lang === 'ar' ? w.nameAr : w.nameFr) : code;
  };

  return (
    <div className="min-h-screen bg-[#0A0A0C] text-zinc-100 pb-20">
      {/* Compact Sticky Mobile App Bar (< 10% height) */}
      <header className="sticky top-0 z-30 border-b border-zinc-800 bg-[#0A0A0C] pt-[env(safe-area-inset-top,0px)]">
        <div className="mx-auto flex max-w-4xl items-center justify-between gap-3 px-4 h-14">
          <div className="flex items-center gap-2.5 min-w-0">
            <HardHat className="h-5 w-5 text-red-500 shrink-0" />
            <span className="font-display text-sm sm:text-base font-bold text-white truncate">
              {employeeName}
            </span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <PWAInstallButton lang={lang} />
            <ThemeToggle theme={theme} onToggle={onToggleTheme} lang={lang} />
            <button
              type="button"
              onClick={onToggleLang}
              className="rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-200 min-h-[40px]"
            >
              {t.langSwitch}
            </button>
            <button
              type="button"
              onClick={() => setShowLogoutConfirm(true)}
              className="inline-flex items-center justify-center rounded-lg border border-zinc-800 bg-zinc-900 p-2 text-zinc-300 hover:text-white min-h-[40px] min-w-[40px]"
              aria-label={t.logout}
            >
              <LogOut className="h-4 w-4 text-red-500" />
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-4xl px-4 py-5 space-y-5">
        {/* Live In-App New Task Notification Banner */}
        {taskAlerts.length > 0 && (
          <div className="space-y-2.5" role="status" aria-live="polite">
            {taskAlerts.map((alert) => (
              <div
                key={alert.id}
                className="rounded-2xl border-2 border-red-500/75 bg-red-950/35 p-4 shadow-lg shadow-red-950/30 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div className="flex items-start gap-3 min-w-0">
                  <span className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-red-500/50 bg-red-600/20 text-red-400 shrink-0 animate-pulse">
                    <BellRing className="h-5 w-5" />
                  </span>
                  <div className="min-w-0 space-y-0.5">
                    <div className="text-xs sm:text-sm font-extrabold text-white">
                      {alert.type === 'cylinder'
                        ? lang === 'ar'
                          ? 'مهمة توصيل قارورات جديدة مسندة إليك!'
                          : 'Nouvelle livraison d’extincteurs neufs assignée !'
                        : lang === 'ar'
                        ? 'مهمة صيانة جديدة مسندة إليك!'
                        : 'Nouvelle opération de maintenance assignée !'}
                    </div>
                    <div className="text-xs text-zinc-300 flex flex-wrap items-center gap-1.5">
                      {alert.serialNumber && (
                        <span className="font-mono-tabular font-bold text-red-300">
                          {alert.serialNumber}
                        </span>
                      )}
                      {alert.companyName && (
                        <span>
                          {alert.serialNumber ? '· ' : ''}
                          {alert.companyName}
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      if (alert.type === 'cylinder') {
                        setActiveSection('cylinders');
                        setCylinderFilter('active');
                        setCylinderPage(1);
                      } else {
                        setActiveSection('maintenance');
                        setFilter('active');
                        setPage(1);
                      }
                      setTaskAlerts((prev) => prev.filter((item) => item.id !== alert.id));
                    }}
                    className="rounded-xl bg-red-600 px-3.5 py-2 text-xs font-bold text-white hover:bg-red-700 transition-colors min-h-[38px] whitespace-nowrap"
                  >
                    {lang === 'ar' ? 'عرض المهمة' : 'Voir la tâche'}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setTaskAlerts((prev) => prev.filter((item) => item.id !== alert.id))
                    }
                    className="inline-flex items-center justify-center rounded-xl border border-zinc-700 bg-zinc-900/90 p-2 text-zinc-300 hover:text-white min-h-[38px] min-w-[38px]"
                    aria-label={lang === 'ar' ? 'إغلاق الإشعار' : 'Fermer'}
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Section Switcher: Maintenance Orders vs New Cylinder Deliveries */}
        <LayoutGroup id="emp-section">
          <div className="grid grid-cols-2 gap-2 rounded-2xl border border-zinc-800 bg-[#121216] p-1.5">
            <button
              type="button"
              onClick={() => {
                setActionError(null);
                setActiveSection('maintenance');
              }}
              className={`relative inline-flex items-center justify-center gap-2 rounded-xl px-3 py-2.5 text-xs sm:text-sm font-bold transition-colors min-h-[46px] ${
                activeSection === 'maintenance'
                  ? 'see-pill-accent-text'
                  : 'text-zinc-300 hover:bg-zinc-900 hover:text-white'
              }`}
            >
              {activeSection === 'maintenance' && (
                <motion.span
                  layoutId="emp-section-pill"
                  transition={SPECTRA_SPRING}
                  className="absolute inset-0 rounded-xl bg-red-600 shadow-sm pointer-events-none"
                />
              )}
              <Wrench className="relative z-10 h-4 w-4 shrink-0" />
              <span className="relative z-10 truncate">
                {lang === 'ar' ? 'طلبات الصيانة' : 'Maintenance'}
              </span>
              {counts.active > 0 && (
                <span
                  className={`relative z-10 inline-flex h-5 min-w-[20px] items-center justify-center rounded-full px-1.5 font-mono-tabular text-[11px] font-bold shrink-0 ${
                    activeSection === 'maintenance'
                      ? 'bg-white text-red-600'
                      : 'bg-red-600 text-white'
                  }`}
                >
                  {counts.active}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => {
                setActionError(null);
                setActiveSection('cylinders');
              }}
              className={`relative inline-flex items-center justify-center gap-2 rounded-xl px-3 py-2.5 text-xs sm:text-sm font-bold transition-colors min-h-[46px] ${
                activeSection === 'cylinders'
                  ? 'see-pill-accent-text'
                  : 'text-zinc-300 hover:bg-zinc-900 hover:text-white'
              }`}
            >
              {activeSection === 'cylinders' && (
                <motion.span
                  layoutId="emp-section-pill"
                  transition={SPECTRA_SPRING}
                  className="absolute inset-0 rounded-xl bg-red-600 shadow-sm pointer-events-none"
                />
              )}
              <PackagePlus className="relative z-10 h-4 w-4 shrink-0" />
              <span className="relative z-10 truncate">
                {lang === 'ar' ? 'توصيل القارورات الجديدة' : 'Livraison neufs'}
              </span>
              {cylinderCounts.active > 0 && (
                <span
                  className={`relative z-10 inline-flex h-5 min-w-[20px] items-center justify-center rounded-full px-1.5 font-mono-tabular text-[11px] font-bold shrink-0 ${
                    activeSection === 'cylinders'
                      ? 'bg-white text-red-600'
                      : 'bg-red-600 text-white'
                  }`}
                >
                  {cylinderCounts.active}
                </span>
              )}
            </button>
          </div>
        </LayoutGroup>

        {(error || cylinderError || actionError) && (
          <div
            data-notice-scroll="true"
            data-notice-tick={errorTick}
            role="alert"
            className="rounded-xl border border-red-500/40 bg-red-500/10 p-4 text-sm text-red-300 flex items-center justify-between gap-2"
          >
            <span>{actionError || (activeSection === 'maintenance' ? error : cylinderError)}</span>
            {actionError && (
              <button
                type="button"
                onClick={() => setActionError(null)}
                className="p-1 text-red-300 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>
        )}

        {/* SECTION 1 & 2 (Ordered Section Motion) */}
        <OrderedStagePanel
          stageKey={activeSection}
          order={EMPLOYEE_SECTION_STAGE_ORDER}
          axis="horizontal"
          className="space-y-6"
        >
        {activeSection === 'maintenance' && (
          <>
            {/* Segmented Filter */}
            <div className="flex items-center justify-between gap-3">
              <h1 className="text-base sm:text-lg font-bold text-white">
                {lang === 'ar' ? 'العمليات المسندة إليك' : 'Mes opérations assignées'}
              </h1>
              <LayoutGroup id="emp-filter">
                <div className="flex items-center gap-1 rounded-xl bg-zinc-950 p-1 border border-zinc-800">
                  <button
                    type="button"
                    onClick={() => {
                      setFilter('active');
                      setPage(1);
                    }}
                    className={`relative rounded-lg px-3 py-1.5 text-xs font-semibold min-h-[36px] transition-colors ${
                      filter === 'active' ? 'see-pill-accent-text' : 'text-zinc-400 hover:text-white'
                    }`}
                  >
                    {filter === 'active' && (
                      <motion.span
                        layoutId="emp-filter-pill"
                        transition={SPECTRA_SNAPPY_SPRING}
                        className="absolute inset-0 rounded-lg bg-red-600 shadow-sm pointer-events-none"
                      />
                    )}
                    <span className="relative z-10">
                      {lang === 'ar' ? `الجارية (${counts.active})` : `En cours (${counts.active})`}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setFilter('all');
                      setPage(1);
                    }}
                    className={`relative rounded-lg px-3 py-1.5 text-xs font-semibold min-h-[36px] transition-colors ${
                      filter === 'all' ? 'see-pill-inverted-text' : 'text-zinc-400 hover:text-white'
                    }`}
                  >
                    {filter === 'all' && (
                      <motion.span
                        layoutId="emp-filter-pill"
                        transition={SPECTRA_SNAPPY_SPRING}
                        className="absolute inset-0 rounded-lg see-pill-inverted-bg shadow-sm pointer-events-none"
                      />
                    )}
                    <span className="relative z-10">
                      {lang === 'ar' ? `الكل (${counts.all})` : `Toutes (${counts.all})`}
                    </span>
                  </button>
                </div>
              </LayoutGroup>
            </div>

            <OrderedStagePanel
              stageKey={filter}
              order={EMPLOYEE_FILTER_STAGE_ORDER}
              axis="horizontal"
            >
            {loading ? (
              <div className="py-12 text-center text-sm text-zinc-400">
                {lang === 'ar' ? 'جاري التحميل...' : 'Chargement...'}
              </div>
            ) : visibleOrders.length === 0 ? (
              <div className="rounded-2xl border border-zinc-800 bg-[#121216] p-8 text-center space-y-2">
                <p className="text-sm font-medium text-zinc-300">
                  {lang === 'ar'
                    ? 'لا توجد عمليات صيانة مسندة إليك في هذا القسم حالياً.'
                    : 'Aucune opération de maintenance assignée pour le moment.'}
                </p>
                <p className="text-xs text-zinc-500">
                  {lang === 'ar'
                    ? 'ستظهر هنا فور إسنادها لك من طرف الإدارة.'
                    : 'Les tâches apparaîtront dès qu’elles vous seront assignées.'}
                </p>
              </div>
            ) : (
              <div className="see-stagger-grid space-y-4">
                {visibleOrders.map((order) => {
                  const empIdx = EMPLOYEE_STEPS.indexOf(order.status);
                  const nextStatus =
                    empIdx >= 0 && empIdx < EMPLOYEE_STEPS.length - 1
                      ? EMPLOYEE_STEPS[empIdx + 1]
                      : null;
                  const prevStatus = empIdx > 0 ? EMPLOYEE_STEPS[empIdx - 1] : null;
                  const logsOpen = !!expandedLogs[order.id];
                  const isNewlyArrived = Boolean(highlightedOrderIds[order.id]);

                  return (
                    <article
                      key={order.id}
                      className={`see-card-lift rounded-2xl bg-[#121216] p-5 space-y-4 ${
                        isNewlyArrived
                          ? 'border-2 border-red-500/80 shadow-lg shadow-red-950/25'
                          : 'border border-zinc-800'
                      }`}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-zinc-800 pb-3.5">
                        <div>
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono-tabular text-base font-bold text-white">
                              {order.serial_number}
                            </span>
                            {isNewlyArrived && (
                              <span className="inline-flex items-center rounded-md border border-red-500/50 bg-red-600/20 px-2 py-0.5 text-[10px] font-bold text-red-300">
                                {lang === 'ar' ? 'جديد' : 'Nouveau'}
                              </span>
                            )}
                          </div>
                          <div className="text-sm font-semibold text-zinc-200 mt-0.5">
                            <BidiText text={order.company_name} />
                          </div>
                        </div>
                        <StatusLabel status={order.status} lang={lang} />
                      </div>

                      {order.status !== 'awaiting_confirmation' && (
                        <WorkflowStageRail
                          lang={lang}
                          compact
                          className="rounded-xl border border-zinc-800/70 bg-zinc-950/60 px-3.5 py-2.5"
                          steps={EMPLOYEE_STEPS.map((st, stIdx) => ({
                            id: st,
                            labelAr: STATUS_LABELS[st].ar,
                            labelFr: STATUS_LABELS[st].fr,
                            state:
                              stIdx < empIdx || order.status === 'delivered'
                                ? 'completed'
                                : stIdx === empIdx
                                ? 'active'
                                : 'pending',
                          }))}
                        />
                      )}

                  {/* Operational Location & Contact */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs sm:text-sm">
                    <div className="flex items-start gap-2 text-zinc-300">
                      <MapPin className="h-4 w-4 text-red-500 shrink-0 mt-0.5" />
                      <span>
                        {getWilayaName(order.wilaya_code)} — <BidiText text={order.company_address} />
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-zinc-300">
                      <Phone className="h-4 w-4 text-red-500 shrink-0" />
                      <a
                        href={`tel:${order.company_phone}`}
                        dir="ltr"
                        className="font-mono-tabular underline underline-offset-4 hover:text-white"
                      >
                        {order.company_phone}
                      </a>
                      <span className="text-zinc-500">
                        · <BidiText text={order.company_manager} />
                      </span>
                    </div>
                  </div>

                  {/* Counts (Approx + Actual) */}
                  <div className="grid grid-cols-2 gap-3 rounded-xl border border-zinc-800/80 bg-zinc-950/70 p-3.5">
                    <div>
                      <div className="text-[11px] text-zinc-400">{t.approxCount}</div>
                      <div className="font-mono-tabular text-lg font-bold text-white">
                        {order.approximate_count}
                      </div>
                    </div>
                    <div>
                      <div className="flex items-center justify-between gap-1.5">
                        <span className="text-[11px] text-zinc-400">{t.actualCount}</span>
                        {order.actual_count !== null &&
                          (order.can_edit_actual_count ? (
                            <button
                              type="button"
                              onClick={() => {
                                setEditActualTarget(order);
                                setEditActualInput(String(order.actual_count));
                                setEditActualError(null);
                              }}
                              title={
                                lang === 'ar'
                                  ? 'تعديل العدد الحقيقي'
                                  : 'Modifier la quantité réelle'
                              }
                              className="inline-flex items-center gap-1 rounded-md border border-zinc-700/80 bg-zinc-900 px-2 py-0.5 text-[11px] font-medium text-zinc-200 hover:border-amber-500/60 hover:text-amber-300 transition-colors"
                            >
                              <Pencil className="h-3 w-3" />
                              <span>{lang === 'ar' ? 'تعديل' : 'Modifier'}</span>
                            </button>
                          ) : (
                            <span
                              title={
                                lang === 'ar'
                                  ? 'تم تثبيت العدد من طرف الإدارة'
                                  : 'Verrouillé par l’administration'
                              }
                              className="inline-flex items-center gap-1 text-[10px] text-zinc-500"
                            >
                              <Lock className="h-3 w-3 shrink-0" />
                            </span>
                          ))}
                      </div>
                      <div className="font-mono-tabular text-lg font-bold text-emerald-400">
                        {order.actual_count ?? '—'}
                      </div>
                    </div>
                  </div>

                  {order.notes && (
                    <div className="rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 py-2.5 text-xs text-zinc-300 leading-relaxed">
                      <span className="font-semibold text-zinc-400">
                        {lang === 'ar' ? 'ملاحظات الطلب: ' : 'Notes : '}
                      </span>
                      <BidiText text={order.notes} multiline />
                    </div>
                  )}

                  {/* Large Touch-First Actions */}
                  {order.status === 'awaiting_confirmation' ? (
                    <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200">
                      {lang === 'ar'
                        ? 'بانتظار تأكيد الإدارة هاتفياً قبل البدء بالجمع.'
                        : 'En attente de confirmation téléphonique par l’administration.'}
                    </div>
                  ) : (
                    <div className="flex flex-col sm:flex-row gap-2.5 pt-1">
                      {nextStatus && (
                        <button
                          type="button"
                          disabled={actionBusy}
                          onClick={() => handleAdvanceStatus(order)}
                          className="flex-1 inline-flex items-center justify-center gap-2 rounded-xl bg-red-600 px-4 py-3 text-sm font-semibold text-white hover:bg-red-700 active:opacity-90 transition-colors min-h-[48px]"
                        >
                          <span>
                            {lang === 'ar' ? 'نقل إلى:' : 'Passer à :'}{' '}
                            {STATUS_LABELS[nextStatus][lang]}
                          </span>
                          {lang === 'ar' ? (
                            <ArrowLeft className="h-4 w-4 shrink-0" />
                          ) : (
                            <ArrowRight className="h-4 w-4 shrink-0" />
                          )}
                        </button>
                      )}

                      {prevStatus && (
                        <button
                          type="button"
                          disabled={actionBusy}
                          onClick={() => {
                            setActionError(null);
                            setUndoTarget({ order, prevStatus });
                          }}
                          className="inline-flex items-center justify-center gap-2 rounded-xl border border-zinc-700 bg-zinc-900 px-4 py-3 text-xs sm:text-sm font-medium text-zinc-200 hover:bg-zinc-800 min-h-[48px]"
                        >
                          <RotateCcw className="h-4 w-4 text-amber-400" />
                          <span>{t.undoStep}</span>
                        </button>
                      )}
                    </div>
                  )}

                  {/* Per-order Audit Log Toggle */}
                  <div className="border-t border-zinc-800/80 pt-3">
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedLogs((prev) => ({ ...prev, [order.id]: !prev[order.id] }))
                      }
                      className="flex w-full items-center justify-between text-xs font-medium text-zinc-400 hover:text-white py-1 min-h-[40px]"
                    >
                      <span className="inline-flex items-center gap-1.5">
                        <History className="h-3.5 w-3.5" />
                        <span>
                          {t.changeLog} ({order.logs.length})
                        </span>
                      </span>
                      {logsOpen ? (
                        <ChevronUp className="h-4 w-4" />
                      ) : (
                        <ChevronDown className="h-4 w-4" />
                      )}
                    </button>

                    {logsOpen && (
                      <div className="mt-2 space-y-2">
                        {order.logs.map((log) => {
                          const isActionLog =
                            log.previous_status !== null &&
                            log.previous_status === log.new_status &&
                            Boolean(log.note);
                          return (
                            <div
                              key={log.id}
                              className="rounded-lg border border-zinc-800/80 bg-zinc-950 p-3 text-xs space-y-1"
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="font-semibold text-white">
                                  <BidiText text={log.changed_by_name} />
                                  {log.is_undo === 1 && (
                                    <span className="ms-2 text-amber-400">
                                      ({lang === 'ar' ? 'تراجع/تعديل' : 'Annulation'})
                                    </span>
                                  )}
                                </span>
                                <span className="font-mono-tabular text-zinc-400">
                                  {log.changed_at_date} · {log.changed_at_time}
                                </span>
                              </div>
                              {isActionLog ? (
                                <div className="text-zinc-200">
                                  <BidiText text={log.note} multiline />
                                </div>
                              ) : (
                                <>
                                  <div className="text-zinc-400">
                                    {log.previous_status
                                      ? `${STATUS_LABELS[log.previous_status][lang]} → `
                                      : ''}
                                    <span className="text-zinc-200 font-medium">
                                      {STATUS_LABELS[log.new_status][lang]}
                                    </span>
                                  </div>
                                  {log.note && (
                                    <div className="text-zinc-500">
                                      <BidiText text={log.note} multiline />
                                    </div>
                                  )}
                                </>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </article>
              );
            })}
            <PaginationControls
              pagination={pagination}
              onPageChange={setPage}
              onPageSizeChange={(nextSize) => {
                setPageSize(nextSize);
                setPage(1);
              }}
              lang={lang}
            />
          </div>
        )}
            </OrderedStagePanel>
          </>
        )}

        {/* SECTION 2: ASSIGNED NEW CYLINDER DELIVERIES */}
        {activeSection === 'cylinders' && (
          <>
            <div className="flex items-center justify-between gap-3">
              <h1 className="text-base sm:text-lg font-bold text-white">
                {lang === 'ar'
                  ? 'طلبيات توصيل القارورات الجديدة'
                  : 'Livraisons d’extincteurs neufs'}
              </h1>
              <div className="flex items-center gap-1 rounded-xl bg-zinc-950 p-1 border border-zinc-800">
                <button
                  type="button"
                  onClick={() => {
                    setCylinderFilter('active');
                    setCylinderPage(1);
                  }}
                  className={`rounded-lg px-3 py-1.5 text-xs font-semibold min-h-[36px] ${
                    cylinderFilter === 'active' ? 'bg-red-600 text-white' : 'text-zinc-400'
                  }`}
                >
                  {lang === 'ar'
                    ? `بانتظار التوصيل (${cylinderCounts.active})`
                    : `À livrer (${cylinderCounts.active})`}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setCylinderFilter('all');
                    setCylinderPage(1);
                  }}
                  className={`rounded-lg px-3 py-1.5 text-xs font-semibold min-h-[36px] ${
                    cylinderFilter === 'all' ? 'bg-white text-zinc-950' : 'text-zinc-400'
                  }`}
                >
                  {lang === 'ar'
                    ? `الكل (${cylinderCounts.all})`
                    : `Toutes (${cylinderCounts.all})`}
                </button>
              </div>
            </div>

            <OrderedStagePanel
              stageKey={cylinderFilter}
              order={EMPLOYEE_FILTER_STAGE_ORDER}
              axis="horizontal"
            >
            {cylinderLoading ? (
              <div className="py-12 text-center text-sm text-zinc-400">
                {lang === 'ar' ? 'جاري التحميل...' : 'Chargement...'}
              </div>
            ) : cylinderOrders.length === 0 ? (
              <div className="rounded-2xl border border-zinc-800 bg-[#121216] p-8 text-center space-y-2">
                <p className="text-sm font-medium text-zinc-300">
                  {lang === 'ar'
                    ? 'لا توجد طلبيات توصيل قارورات جديدة مسندة إليك حالياً.'
                    : 'Aucune livraison d’extincteurs neufs assignée pour le moment.'}
                </p>
                <p className="text-xs text-zinc-500">
                  {lang === 'ar'
                    ? 'ستظهر هنا فور إسنادها لك وتأكيدها من طرف الإدارة.'
                    : 'Elles apparaîtront ici dès confirmation et attribution par l’administration.'}
                </p>
              </div>
            ) : (
              <div className="space-y-4">
                {cylinderOrders.map((order) => {
                  const isDelivered = order.delivery_status === 'delivered';
                  const isNewlyArrived = Boolean(highlightedOrderIds[order.id]);

                  return (
                    <article
                      key={order.id}
                      className={`rounded-2xl bg-[#121216] p-5 space-y-4 ${
                        isNewlyArrived
                          ? 'border-2 border-red-500/80 shadow-lg shadow-red-950/25'
                          : 'border border-zinc-800'
                      }`}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-zinc-800 pb-3.5">
                        <div>
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono-tabular text-base font-bold text-white">
                              {order.serial_number}
                            </span>
                            {isNewlyArrived && (
                              <span className="inline-flex items-center rounded-md border border-red-500/50 bg-red-600/20 px-2 py-0.5 text-[10px] font-bold text-red-300">
                                {lang === 'ar' ? 'جديد' : 'Nouveau'}
                              </span>
                            )}
                          </div>
                          <div className="text-sm font-semibold text-zinc-200 mt-0.5">
                            <BidiText text={order.company_name} />
                          </div>
                        </div>

                        {(() => {
                          const progress =
                            order.delivery_progress || (isDelivered ? 'delivered' : 'preparing');
                          return (
                            <span
                              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-bold ${
                                isDelivered
                                  ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                                  : progress === 'out_for_delivery'
                                  ? 'border-sky-500/40 bg-sky-500/15 text-sky-300'
                                  : progress === 'delivery_failed'
                                  ? 'border-red-500/40 bg-red-500/15 text-red-300'
                                  : 'border-amber-500/40 bg-amber-500/15 text-amber-300'
                              }`}
                            >
                              {isDelivered ? (
                                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                              ) : progress === 'out_for_delivery' ? (
                                <Truck className="h-3.5 w-3.5 shrink-0" />
                              ) : progress === 'delivery_failed' ? (
                                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                              ) : (
                                <PackageCheck className="h-3.5 w-3.5 shrink-0" />
                              )}
                              <span>
                                {isDelivered
                                  ? lang === 'ar'
                                    ? 'تم التسليم'
                                    : 'Livrée'
                                  : progress === 'out_for_delivery'
                                  ? lang === 'ar'
                                    ? 'خرج للتوصيل'
                                    : 'En cours de livraison'
                                  : progress === 'delivery_failed'
                                  ? lang === 'ar'
                                    ? 'تعذر التسليم'
                                    : 'Livraison reportée'
                                  : lang === 'ar'
                                  ? 'قيد التجهيز'
                                  : 'En préparation'}
                              </span>
                            </span>
                          );
                        })()}
                      </div>

                      <WorkflowStageRail
                        lang={lang}
                        compact
                        className="rounded-xl border border-zinc-800/70 bg-zinc-950/60 px-3.5 py-2.5"
                        steps={[
                          {
                            id: 'preparing',
                            labelAr: 'قيد التجهيز',
                            labelFr: 'En préparation',
                            state:
                              isDelivered ||
                              order.delivery_progress === 'out_for_delivery' ||
                              order.delivery_progress === 'delivery_failed'
                                ? 'completed'
                                : 'active',
                          },
                          {
                            id: 'out_for_delivery',
                            labelAr:
                              order.delivery_progress === 'delivery_failed'
                                ? 'تعذر التوصيل'
                                : 'خرج للتوصيل',
                            labelFr:
                              order.delivery_progress === 'delivery_failed'
                                ? 'Reportée'
                                : 'En livraison',
                            state: isDelivered
                              ? 'completed'
                              : order.delivery_progress === 'delivery_failed'
                              ? 'warning'
                              : order.delivery_progress === 'out_for_delivery'
                              ? 'active'
                              : 'pending',
                          },
                          {
                            id: 'delivered',
                            labelAr: 'تم التسليم',
                            labelFr: 'Livrée',
                            state: isDelivered ? 'completed' : 'pending',
                          },
                        ]}
                      />

                      {/* Operational Location & Contact */}
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs sm:text-sm">
                        <div className="flex items-start gap-2 text-zinc-300">
                          <MapPin className="h-4 w-4 text-red-500 shrink-0 mt-0.5" />
                          <span>
                            {getWilayaName(order.wilaya_code)} —{' '}
                            <BidiText text={order.company_address} />
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-2 text-zinc-300">
                          <Phone className="h-4 w-4 text-red-500 shrink-0" />
                          <a
                            href={`tel:${order.company_phone}`}
                            dir="ltr"
                            className="font-mono-tabular underline underline-offset-4 hover:text-white"
                          >
                            {order.company_phone}
                          </a>
                          <span className="text-zinc-500">
                            · <BidiText text={order.company_manager} />
                          </span>
                        </div>
                      </div>

                      {/* Cylinder Types & Exact Quantities (No Financial Info) */}
                      <div className="rounded-xl border border-zinc-800/80 bg-zinc-950/70 p-3.5 space-y-2.5">
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span className="font-semibold text-zinc-300">
                            {lang === 'ar'
                              ? 'القارورات المطلوبة للتوصيل:'
                              : 'Extincteurs à livrer :'}
                          </span>
                          <span className="font-mono-tabular font-bold text-white">
                            {lang === 'ar'
                              ? `الإجمالي: ${order.total_quantity} قارورة`
                              : `Total : ${order.total_quantity} unités`}
                          </span>
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          {order.items.map((item) => (
                            <div
                              key={item.id}
                              className="flex items-center justify-between gap-2 rounded-lg border border-zinc-800 bg-zinc-900/80 px-3 py-2 text-xs"
                            >
                              <span className="font-semibold text-zinc-100 truncate">
                                <BidiText text={item.cylinder_name} />
                              </span>
                              <span className="font-mono-tabular font-extrabold text-emerald-400 shrink-0">
                                × {item.quantity}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>

                      {order.notes && (
                        <div className="rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 py-2.5 text-xs text-zinc-300 leading-relaxed">
                          <span className="font-semibold text-zinc-400">
                            {lang === 'ar' ? 'ملاحظات الطلبية: ' : 'Notes : '}
                          </span>
                          <BidiText text={order.notes} multiline />
                        </div>
                      )}

                      {order.delivery_progress === 'delivery_failed' && order.delivery_note && (
                        <div className="rounded-xl border border-red-600/40 bg-red-950/30 px-3.5 py-2.5 text-xs text-red-200 flex items-start gap-2 leading-relaxed">
                          <AlertTriangle className="h-4 w-4 text-red-400 shrink-0 mt-0.5" />
                          <div>
                            <span className="font-bold text-red-300">
                              {lang === 'ar' ? 'سبب تعذر التسليم: ' : 'Motif du report : '}
                            </span>
                            <BidiText text={order.delivery_note} multiline />
                          </div>
                        </div>
                      )}

                      {/* Delivery Action Controls */}
                      <div className="flex flex-col sm:flex-row flex-wrap items-stretch sm:items-center gap-2.5 pt-1">
                        {!isDelivered ? (
                          <>
                            {order.delivery_progress !== 'out_for_delivery' && (
                              <button
                                type="button"
                                disabled={actionBusy}
                                onClick={() =>
                                  handleSetCylinderProgress(order, 'out_for_delivery')
                                }
                                className="inline-flex items-center justify-center gap-2 rounded-xl border border-sky-500/50 bg-sky-500/15 px-4 py-3 text-xs sm:text-sm font-semibold text-sky-200 hover:bg-sky-600 hover:text-white transition-colors min-h-[48px]"
                              >
                                <Truck className="h-4 w-4 shrink-0" />
                                <span>
                                  {lang === 'ar' ? 'بدء التوصيل (في الطريق)' : 'Départ en livraison'}
                                </span>
                              </button>
                            )}

                            <button
                              type="button"
                              disabled={actionBusy}
                              onClick={() =>
                                setDeliveryConfirmTarget({ order, nextStatus: 'delivered' })
                              }
                              className="flex-1 inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 py-3 text-sm font-semibold text-white hover:bg-emerald-700 active:opacity-90 transition-colors min-h-[48px]"
                            >
                              <PackageCheck className="h-4 w-4 shrink-0" />
                              <span>
                                {lang === 'ar'
                                  ? 'تأكيد تسليم القارورات'
                                  : 'Confirmer la livraison'}
                              </span>
                            </button>

                            <button
                              type="button"
                              disabled={actionBusy}
                              onClick={() => {
                                setActionError(null);
                                setDeliveryFailTarget(order);
                                setDeliveryFailNote(order.delivery_note || '');
                              }}
                              className="inline-flex items-center justify-center gap-2 rounded-xl border border-amber-500/50 bg-amber-500/10 px-4 py-3 text-xs sm:text-sm font-semibold text-amber-300 hover:bg-amber-600 hover:text-white transition-colors min-h-[48px]"
                            >
                              <AlertTriangle className="h-4 w-4 shrink-0" />
                              <span>{lang === 'ar' ? 'تعذر التسليم' : 'Échec / Report'}</span>
                            </button>
                          </>
                        ) : order.can_undo_delivery ? (
                          <button
                            type="button"
                            disabled={actionBusy}
                            onClick={() =>
                              setDeliveryConfirmTarget({ order, nextStatus: 'not_delivered' })
                            }
                            className="inline-flex items-center justify-center gap-2 rounded-xl border border-zinc-700 bg-zinc-900 px-4 py-3 text-xs sm:text-sm font-medium text-zinc-200 hover:bg-zinc-800 min-h-[48px]"
                          >
                            <RotateCcw className="h-4 w-4 text-amber-400" />
                            <span>
                              {lang === 'ar' ? 'إلغاء التسليم' : 'Annuler la livraison'}
                            </span>
                          </button>
                        ) : (
                          <div className="inline-flex items-center gap-2 text-xs text-zinc-400 py-1">
                            <Lock className="h-3.5 w-3.5 text-zinc-500 shrink-0" />
                            <span>
                              {lang === 'ar'
                                ? 'تم تسليم الطلبية وإغلاقها من طرف الإدارة'
                                : 'Livraison clôturée par l’administration'}
                            </span>
                          </div>
                        )}
                      </div>
                    </article>
                  );
                })}
                <PaginationControls
                  pagination={cylinderPagination}
                  onPageChange={setCylinderPage}
                  onPageSizeChange={(nextSize) => {
                    setCylinderPageSize(nextSize);
                    setCylinderPage(1);
                  }}
                  lang={lang}
                />
              </div>
            )}
            </OrderedStagePanel>
          </>
        )}
        </OrderedStagePanel>
      </main>
      <footer className="mx-auto max-w-4xl px-4 mt-6 pt-4 border-t border-zinc-800/80">
        <PlatformAffiliationNotice lang={lang} />
      </footer>

      {/* Cylinder Delivery Confirmation Modal */}
      {deliveryConfirmTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4">
          <div className="w-full max-w-md max-h-[90dvh] overflow-y-auto overscroll-contain rounded-2xl border border-zinc-800 bg-[#121216] p-6 space-y-5 shadow-2xl">
            <div className="flex items-center justify-between border-b border-zinc-800 pb-3">
              <div>
                <h3 className="text-base font-bold text-white">
                  {deliveryConfirmTarget.nextStatus === 'delivered'
                    ? lang === 'ar'
                      ? 'تأكيد تسليم القارورات الجديدة'
                      : 'Confirmer la livraison'
                    : lang === 'ar'
                    ? 'إلغاء حالة التسليم'
                    : 'Annuler la livraison'}
                </h3>
                <p className="text-xs text-zinc-400 font-mono-tabular mt-0.5">
                  <bdi dir="ltr">{deliveryConfirmTarget.order.serial_number}</bdi> ·{' '}
                  <BidiText text={deliveryConfirmTarget.order.company_name} />
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDeliveryConfirmTarget(null)}
                className="p-2 text-zinc-400 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <p className="text-sm text-zinc-300 leading-relaxed">
              {deliveryConfirmTarget.nextStatus === 'delivered' ? (
                lang === 'ar' ? (
                  <>
                    هل تؤكد تسليم جميع القارورات ({deliveryConfirmTarget.order.total_quantity} قارورة) إلى مؤسسة «
                    <BidiText text={deliveryConfirmTarget.order.company_name} />
                    »؟ سيتم تحديث الحالة فوراً لدى الإدارة والمؤسسة.
                  </>
                ) : (
                  <>
                    Confirmez-vous la livraison des {deliveryConfirmTarget.order.total_quantity} extincteurs à «{' '}
                    <BidiText text={deliveryConfirmTarget.order.company_name} /> » ?
                  </>
                )
              ) : lang === 'ar' ? (
                'هل تريد التراجع وإرجاع هذه الطلبية إلى حالة «بانتظار التوصيل»؟'
              ) : (
                'Voulez-vous remettre cette commande en attente de livraison ?'
              )}
            </p>

            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => setDeliveryConfirmTarget(null)}
                className="flex-1 rounded-xl border border-zinc-800 bg-zinc-900 py-3 text-sm font-medium text-zinc-300 min-h-[48px]"
              >
                {t.cancel}
              </button>
              <button
                type="button"
                disabled={actionBusy}
                onClick={handleConfirmCylinderDelivery}
                className={`flex-1 rounded-xl py-3 text-sm font-semibold text-white min-h-[48px] ${
                  deliveryConfirmTarget.nextStatus === 'delivered'
                    ? 'bg-emerald-600 hover:bg-emerald-700'
                    : 'bg-amber-600 hover:bg-amber-700'
                }`}
              >
                {actionBusy ? '...' : t.confirm}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Cylinder Delivery Failure / Postponement Modal (notifies Admin immediately) */}
      {deliveryFailTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (deliveryFailNote.trim().length < 3) return;
              handleSetCylinderProgress(deliveryFailTarget, 'delivery_failed', deliveryFailNote);
            }}
            className="w-full max-w-md max-h-[90dvh] overflow-y-auto overscroll-contain rounded-2xl border border-zinc-800 bg-[#121216] p-6 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-zinc-800 pb-3">
              <div>
                <h3 className="text-base font-bold text-white">
                  {lang === 'ar' ? 'الإبلاغ عن تعذر التسليم' : 'Signaler un échec de livraison'}
                </h3>
                <p className="text-xs text-zinc-400 font-mono-tabular mt-0.5">
                  <bdi dir="ltr">{deliveryFailTarget.serial_number}</bdi> ·{' '}
                  <BidiText text={deliveryFailTarget.company_name} />
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDeliveryFailTarget(null)}
                className="p-2 text-zinc-400 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div>
              <label className="block text-xs font-medium text-zinc-300 mb-1.5">
                {lang === 'ar'
                  ? 'اذكر السبب ليصل فوراً إلى الإدارة والمؤسسة:'
                  : 'Indiquez le motif (transmis immédiatement à l’administration) :'}{' '}
                <span className="text-red-500">*</span>
              </label>
              <textarea
                rows={3}
                required
                minLength={3}
                maxLength={300}
                autoFocus
                dir={resolveSmartInputDir(deliveryFailNote, lang, { multiline: true })}
                value={deliveryFailNote}
                onChange={(e) => setDeliveryFailNote(e.target.value)}
                placeholder={
                  lang === 'ar'
                    ? 'مثال: المؤسسة مغلقة، المسؤول غير متواجد، الهاتف لا يرد...'
                    : 'Ex : site fermé, responsable absent, injoignable...'
                }
                className="w-full rounded-xl border border-zinc-800 bg-zinc-950 p-3 text-sm text-white focus:border-amber-500 focus:outline-none"
              />
            </div>

            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => setDeliveryFailTarget(null)}
                className="flex-1 rounded-xl border border-zinc-800 bg-zinc-900 py-3 text-sm font-medium text-zinc-300 min-h-[48px]"
              >
                {t.cancel}
              </button>
              <button
                type="submit"
                disabled={actionBusy || deliveryFailNote.trim().length < 3}
                className="flex-1 rounded-xl bg-amber-600 py-3 text-sm font-semibold text-white hover:bg-amber-700 disabled:opacity-40 min-h-[48px]"
              >
                {actionBusy ? '...' : lang === 'ar' ? 'إرسال للإدارة' : 'Envoyer'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Actual Count Modal (when transitioning to "تم الجمع") */}
      {collectTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4">
          <div className="w-full max-w-md rounded-2xl border border-zinc-800 bg-[#121216] p-6 space-y-5 shadow-2xl max-h-[90dvh] overflow-y-auto overscroll-contain">
            <div className="flex items-center justify-between border-b border-zinc-800 pb-3">
              <div>
                <h3 className="text-base font-bold text-white">
                  {lang === 'ar' ? 'تسجيل العدد الحقيقي عند الجمع' : 'Enregistrer la quantité réelle'}
                </h3>
                <p className="text-xs text-zinc-400 font-mono-tabular mt-0.5">
                  <bdi dir="ltr">{collectTarget.serial_number}</bdi> ·{' '}
                  <BidiText text={collectTarget.company_name} />
                </p>
              </div>
              <button
                type="button"
                onClick={() => setCollectTarget(null)}
                className="p-2 text-zinc-400 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleConfirmCollected} className="space-y-4">
              <div className="rounded-xl border border-zinc-800 bg-zinc-950 p-3 text-xs text-zinc-400 flex justify-between">
                <span>{t.approxCount}:</span>
                <span className="font-mono-tabular font-bold text-white">
                  {collectTarget.approximate_count}
                </span>
              </div>

              <div>
                <label className="block text-xs font-medium text-zinc-300 mb-1.5">
                  {t.actualCount} <span className="text-red-500">*</span>
                </label>
                <input
                  type="number"
                  min={1}
                  required
                  autoFocus
                  value={actualCountInput}
                  onChange={(e) => setActualCountInput(e.target.value)}
                  className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 py-3 text-base font-mono-tabular text-white focus:border-red-600 focus:outline-none min-h-[48px]"
                />
                <p className="mt-1.5 text-[11px] text-zinc-400">
                  {lang === 'ar'
                    ? 'سيظهر هذا العدد تلقائياً في حساب المؤسسة مع بقاء العدد التقريبي محفوظاً.'
                    : 'Sera affiché automatiquement au client tout en conservant le nombre approximatif.'}
                </p>
              </div>

              <div className="flex items-center gap-3 pt-1">
                <button
                  type="button"
                  onClick={() => setCollectTarget(null)}
                  className="flex-1 rounded-xl border border-zinc-800 bg-zinc-900 py-3 text-sm font-medium text-zinc-300 min-h-[48px]"
                >
                  {t.cancel}
                </button>
                <button
                  type="submit"
                  disabled={actionBusy}
                  className="flex-1 rounded-xl bg-red-600 py-3 text-sm font-semibold text-white hover:bg-red-700 min-h-[48px]"
                >
                  {actionBusy ? '...' : t.confirm}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Undo / Correct Status Modal */}
      {undoTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4">
          <div className="w-full max-w-md rounded-2xl border border-zinc-800 bg-[#121216] p-6 space-y-5 shadow-2xl max-h-[90dvh] overflow-y-auto overscroll-contain">
            <div className="flex items-center justify-between border-b border-zinc-800 pb-3">
              <h3 className="text-base font-bold text-white">{t.undoStep}</h3>
              <button
                type="button"
                onClick={() => setUndoTarget(null)}
                className="p-2 text-zinc-400 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleConfirmUndo} className="space-y-4">
              <p className="text-sm text-zinc-300 leading-relaxed">
                {lang === 'ar'
                  ? `هل تريد التراجع عن الحالة وإرجاع الطلب ${undoTarget.order.serial_number} إلى «${STATUS_LABELS[undoTarget.prevStatus].ar}»؟ سيبقى العدد التقريبي والحقيقي محفوظين.`
                  : `Revenir à « ${STATUS_LABELS[undoTarget.prevStatus].fr} » pour la commande ${undoTarget.order.serial_number} ?`}
              </p>

              <div>
                <label className="block text-xs font-medium text-zinc-300 mb-1.5">
                  {lang === 'ar' ? 'ملاحظة التعديل (اختياري)' : 'Motif (optionnel)'}
                </label>
                <input
                  type="text"
                  dir={resolveSmartInputDir(undoNote, lang)}
                  value={undoNote}
                  onChange={(e) => setUndoNote(e.target.value)}
                  className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 py-2.5 text-sm text-white focus:border-red-600 focus:outline-none min-h-[44px]"
                />
              </div>

              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => setUndoTarget(null)}
                  className="flex-1 rounded-xl border border-zinc-800 bg-zinc-900 py-3 text-sm font-medium text-zinc-300 min-h-[48px]"
                >
                  {t.cancel}
                </button>
                <button
                  type="submit"
                  disabled={actionBusy}
                  className="flex-1 rounded-xl bg-amber-600 py-3 text-sm font-semibold text-white hover:bg-amber-700 min-h-[48px]"
                >
                  {actionBusy ? '...' : t.confirm}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Edit Actual Count Modal (for correcting errors, without any financial info) */}
      {editActualTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4">
          <div className="w-full max-w-md rounded-2xl border border-zinc-800 bg-[#121216] p-6 space-y-5 shadow-2xl max-h-[90dvh] overflow-y-auto overscroll-contain">
            <div className="flex items-center justify-between border-b border-zinc-800 pb-3">
              <div>
                <h3 className="text-base font-bold text-white">
                  {lang === 'ar' ? 'تعديل العدد الحقيقي للقارورات' : 'Modifier la quantité réelle'}
                </h3>
                <p className="text-xs text-zinc-400 font-mono-tabular mt-0.5">
                  {editActualTarget.serial_number} · {editActualTarget.company_name}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditActualTarget(null)}
                className="p-2 text-zinc-400 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleConfirmEditActual} className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-zinc-300 mb-1.5">
                  {t.actualCount}
                </label>
                <input
                  type="number"
                  min={1}
                  step={1}
                  required
                  autoFocus
                  value={editActualInput}
                  onChange={(e) => {
                    setEditActualInput(e.target.value);
                    if (editActualError) setEditActualError(null);
                  }}
                  className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 py-3 text-base font-mono-tabular text-white focus:border-red-600 focus:outline-none min-h-[48px]"
                />
                <p className="mt-1.5 text-[11px] text-zinc-400 leading-relaxed">
                  {lang === 'ar'
                    ? 'يمكنك تصحيح العدد الحقيقي للقارورات في حال الخطأ ما لم تقم الإدارة بتثبيت العملية وإغلاقها.'
                    : 'Vous pouvez corriger la quantité réelle en cas d’erreur tant que l’opération n’est pas clôturée par l’administration.'}
                </p>
              </div>

              {editActualError && (
                <div
                  data-notice-scroll="true"
                  data-notice-tick={errorTick}
                  role="alert"
                  className="rounded-xl border border-red-900/60 bg-red-950/40 px-3 py-2 text-xs text-red-300"
                >
                  {editActualError}
                </div>
              )}

              <div className="flex items-center gap-3 pt-1">
                <button
                  type="button"
                  onClick={() => setEditActualTarget(null)}
                  className="flex-1 rounded-xl border border-zinc-800 bg-zinc-900 py-3 text-sm font-medium text-zinc-300 min-h-[48px]"
                >
                  {t.cancel}
                </button>
                <button
                  type="submit"
                  disabled={actionBusy}
                  className="flex-1 rounded-xl bg-red-600 py-3 text-sm font-semibold text-white hover:bg-red-700 min-h-[48px]"
                >
                  {actionBusy ? '...' : t.save}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Logout Confirmation Modal (prevents accidental sign-out on mobile) */}
      {showLogoutConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm">
          <div className="w-full max-w-sm max-h-[90dvh] overflow-y-auto overscroll-contain rounded-2xl border border-zinc-800 bg-[#121216] p-6 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <LogOut className="h-4 w-4 text-red-500 shrink-0" />
                <h2 className="text-base font-bold text-white">
                  {lang === 'ar' ? 'تأكيد تسجيل الخروج' : 'Confirmer la déconnexion'}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setShowLogoutConfirm(false)}
                className="p-1 text-zinc-400 hover:text-white"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <p className="text-xs sm:text-sm text-zinc-300 leading-relaxed">
              {lang === 'ar'
                ? 'بعد تسجيل الخروج يمكنك الدخول مجدداً بضغطة واحدة على «أنا عامل» دون إعادة كتابة بياناتك، إلا إذا قامت الإدارة بإعادة توليد بيانات دخول جديدة لحسابك. هل تريد تسجيل الخروج الآن؟'
                : 'Après déconnexion, vous pourrez vous reconnecter en un clic sur « Je suis Employé » sans ressaisir vos identifiants, sauf si l’administration régénère vos accès. Voulez-vous vous déconnecter ?'}
            </p>

            <div className="flex items-center gap-3 pt-1">
              <button
                type="button"
                onClick={() => setShowLogoutConfirm(false)}
                className="flex-1 rounded-xl border border-zinc-800 bg-zinc-900 py-3 text-sm font-medium text-zinc-200 hover:text-white min-h-[46px]"
              >
                {t.cancel}
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowLogoutConfirm(false);
                  onLogout();
                }}
                className="flex-1 rounded-xl bg-red-600 py-3 text-sm font-semibold text-white hover:bg-red-700 min-h-[46px]"
              >
                {t.logout}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
