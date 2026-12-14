import {
  AlertTriangle,
  Building2,
  Check,
  CheckCircle2,
  DollarSign,
  Eye,
  EyeOff,
  HardHat,
  History,
  Lock,
  PackageCheck,
  PackagePlus,
  Pencil,
  Phone,
  Plus,
  Receipt,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  SlidersHorizontal,
  Trash2,
  Truck,
  Unlock,
  X,
  XCircle,
} from 'lucide-react';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { translations, type Lang, type WilayaClientInfo } from '../i18n';
import { apiFetch, getSafeErrorMessage } from '../lib/api';
import { resolveSmartInputDir } from '../lib/bidi';
import { sortCylinderCatalog } from '../lib/extinguisherSort';
import { formatCentimesFr } from '../lib/invoiceMath';
import { OrderedStagePanel } from '../lib/stageMotion';
import { BidiText } from './BidiText';
import { InvoiceModal, type InvoiceRecord } from './InvoiceModal';
import { PaymentStatusText, WorkflowStageRail } from './StatusBadge';
import { SuccessNoticeBanner } from './SuccessNoticeBanner';

const CYLINDER_SUBTAB_STAGE_ORDER = ['orders', 'catalog'] as const;

export interface AdminCylinderCatalogItem {
  code: string;
  name: string;
  category: 'poudre' | 'co2' | 'eau';
  price_dzd: number;
  is_available: number;
  sort_order: number;
  updated_at: string;
}

export interface AdminCylinderOrderItem {
  id: string;
  cylinder_order_id: string;
  catalog_code: string;
  cylinder_name: string;
  category: 'poudre' | 'co2' | 'eau';
  quantity: number;
  unit_price_dzd: number;
  line_total_dzd: number;
}

export interface AdminCylinderOrderLog {
  id: string;
  action: string;
  actor_name: string;
  actor_role: string;
  summary_ar: string;
  summary_fr: string;
  created_date: string;
  created_time: string;
}

export interface AdminCylinderOrder {
  id: string;
  serial_number: string;
  company_id: string;
  status: 'pending' | 'confirmed' | 'rejected';
  payment_status: 'paid' | 'unpaid';
  delivery_status: 'not_delivered' | 'delivered';
  delivery_progress?: 'preparing' | 'out_for_delivery' | 'delivered' | 'delivery_failed';
  delivery_note?: string | null;
  total_amount_dzd: number;
  total_quantity: number;
  delivery_worker_id: string | null;
  delivery_worker_name: string | null;
  confirmed_at: string | null;
  rejected_at: string | null;
  rejection_reason: string | null;
  payment_confirmed_at: string | null;
  delivered_at: string | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
  company_name: string;
  company_type: 'public' | 'private';
  wilaya_code: string;
  company_address: string;
  company_phone: string;
  company_manager: string;
  company_email?: string;
  company_admin_notes?: string | null;
  items: AdminCylinderOrderItem[];
  logs?: AdminCylinderOrderLog[];
  invoice?: InvoiceRecord | null;
  effective_finance_date_dmy?: string;
}

interface CylinderOverviewSummary {
  totalPaidDzd: number;
  paidCount: number;
  totalUnpaidDzd: number;
  unpaidCount: number;
  totalConfirmedDzd: number;
  totalCylindersSold: number;
  pendingCount: number;
  confirmedCount: number;
  rejectedCount: number;
}

interface AdminCylinderCompanyOption {
  id: string;
  name: string;
  company_type: 'public' | 'private';
  wilaya_code: string;
  phone: string;
  unpaid_cylinder_orders_count: number;
  pending_cylinder_orders_count: number;
}

interface CylinderOverviewResponse {
  serviceEnabled: boolean;
  catalog: AdminCylinderCatalogItem[];
  companies?: AdminCylinderCompanyOption[];
  summary: CylinderOverviewSummary;
  orders: AdminCylinderOrder[];
}

interface EmployeeOption {
  id: string;
  full_name: string;
  is_active: number;
}

interface AdminCylinderOrdersTabProps {
  lang: Lang;
  wilayas: WilayaClientInfo[];
  employeeOptions: EmployeeOption[];
  lastSocketTick: number;
  onNotifyOk: (msg: string, opts?: { autoScroll?: boolean }) => void;
  onNotifyErr: (err: unknown) => void;
  onClearFeedback?: () => void;
  onRefreshOverview: () => Promise<void>;
  onPaymentCollected?: (collectedAmountDzd: number) => void;
}

interface EditableOrderLine {
  code: string;
  name: string;
  quantity: string;
  unitPrice: string;
}

function formatDateDmy(iso: string | null | undefined): string {
  if (!iso) return '—';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso.slice(0, 10);
  const dz = new Date(dt.getTime() + 60 * 60 * 1000);
  const dd = String(dz.getUTCDate()).padStart(2, '0');
  const mm = String(dz.getUTCMonth() + 1).padStart(2, '0');
  const yyyy = dz.getUTCFullYear();
  const hh = String(dz.getUTCHours()).padStart(2, '0');
  const min = String(dz.getUTCMinutes()).padStart(2, '0');
  return `${dd}/${mm}/${yyyy} · ${hh}:${min}`;
}

export const AdminCylinderOrdersTab: React.FC<AdminCylinderOrdersTabProps> = ({
  lang,
  wilayas,
  employeeOptions,
  lastSocketTick,
  onNotifyOk,
  onNotifyErr,
  onClearFeedback,
  onRefreshOverview,
  onPaymentCollected,
}) => {
  const t = translations[lang];
  const isAr = lang === 'ar';

  const [subTab, setSubTab] = useState<'orders' | 'catalog'>('orders');

  // Orders & overview state
  const [data, setData] = useState<CylinderOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState<'all' | 'pending' | 'confirmed' | 'rejected'>('all');
  const [paymentFilter, setPaymentFilter] = useState<'all' | 'paid' | 'unpaid'>('all');
  const [showDeliveredOrders, setShowDeliveredOrders] = useState(false);
  const [searchInput, setSearchInput] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');

  // Revert Payment Modal (Mandatory Audit Reason)
  const [revertPaymentModalOrder, setRevertPaymentModalOrder] =
    useState<AdminCylinderOrder | null>(null);
  const [revertPaymentReason, setRevertPaymentReason] = useState('');
  const [revertPaymentBusy, setRevertPaymentBusy] = useState(false);
  const [revertPaymentError, _setRevertPaymentError] = useState<string | null>(null);
  const [revertPaymentErrorTick, setRevertPaymentErrorTick] = useState<number>(0);
  const setRevertPaymentError = useCallback((msg: string | null) => {
    _setRevertPaymentError(msg);
    if (msg) setRevertPaymentErrorTick((n) => n + 1);
  }, []);

  // Catalog editor draft state
  const [priceDrafts, setPriceDrafts] = useState<Record<string, string>>({});
  const [savingCatalog, setSavingCatalog] = useState(false);
  const [togglingCode, setTogglingCode] = useState<string | null>(null);
  const [togglingService, setTogglingService] = useState(false);
  const [catalogFeedback, setCatalogFeedback] = useState<{
    text: string;
    tick: number;
  } | null>(null);

  // Action busy state
  const [busyOrderId, setBusyOrderId] = useState<string | null>(null);

  // Reject Modal
  const [rejectModalOrder, setRejectModalOrder] = useState<AdminCylinderOrder | null>(null);
  const [rejectReason, setRejectReason] = useState('');

  // Delete Modal (Code-verified into Trash)
  const [deleteModalOrder, setDeleteModalOrder] = useState<AdminCylinderOrder | null>(null);
  const [deleteCodeInput, setDeleteCodeInput] = useState('');
  const [deleteError, _setDeleteError] = useState<string | null>(null);
  const [deleteErrorTick, setDeleteErrorTick] = useState<number>(0);
  const setDeleteError = useCallback((msg: string | null) => {
    _setDeleteError(msg);
    if (msg) setDeleteErrorTick((n) => n + 1);
  }, []);

  // Audit Log Modal & Delivery Failure Modal
  const [logsModalOrder, setLogsModalOrder] = useState<AdminCylinderOrder | null>(null);
  const [deliveryFailModalOrder, setDeliveryFailModalOrder] = useState<AdminCylinderOrder | null>(null);
  const [deliveryFailNote, setDeliveryFailNote] = useState('');

  // Worker Assignment Modal (Optional, locked after delivery or payment)
  const [workerModalOrder, setWorkerModalOrder] = useState<AdminCylinderOrder | null>(null);
  const [workerMode, setWorkerMode] = useState<'select' | 'custom'>('select');
  const [selectedWorkerId, setSelectedWorkerId] = useState('');
  const [customWorkerName, setCustomWorkerName] = useState('');
  const [savingWorker, setSavingWorker] = useState(false);
  const [workerError, _setWorkerError] = useState<string | null>(null);
  const [workerErrorTick, setWorkerErrorTick] = useState<number>(0);
  const setWorkerError = useCallback((msg: string | null) => {
    _setWorkerError(msg);
    if (msg) setWorkerErrorTick((n) => n + 1);
  }, []);

  // Edit Order Modal (Quantities, Prices, Cylinder Types)
  const [editModalOrder, setEditModalOrder] = useState<AdminCylinderOrder | null>(null);
  const [editLines, setEditLines] = useState<EditableOrderLine[]>([]);
  const [editNotes, setEditNotes] = useState('');
  const [addTypeCode, setAddTypeCode] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);
  const [editError, _setEditError] = useState<string | null>(null);
  const [editErrorTick, setEditErrorTick] = useState<number>(0);
  const setEditError = useCallback((msg: string | null) => {
    _setEditError(msg);
    if (msg) setEditErrorTick((n) => n + 1);
  }, []);

  // Official Sale Invoice Modal (prefilled from delivered cylinder order, locked to operation_type = 'sale')
  const [activeInvoiceOrder, setActiveInvoiceOrder] = useState<AdminCylinderOrder | null>(null);
  // Read-only Invoice Amount Confirmation Modal ("التأكيد والتحصيل")
  const [confirmCollectOrder, setConfirmCollectOrder] = useState<AdminCylinderOrder | null>(null);
  const [confirmCollectBusy, setConfirmCollectBusy] = useState(false);
  const [confirmCollectError, _setConfirmCollectError] = useState<string | null>(null);
  const [confirmCollectErrorTick, setConfirmCollectErrorTick] = useState<number>(0);
  const setConfirmCollectError = useCallback((msg: string | null) => {
    _setConfirmCollectError(msg);
    if (msg) setConfirmCollectErrorTick((n) => n + 1);
  }, []);

  // Admin Create New Cylinder Order Modal
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [createBusy, setCreateBusy] = useState(false);
  const [createError, _setCreateError] = useState<string | null>(null);
  const [createErrorTick, setCreateErrorTick] = useState<number>(0);
  const setCreateError = useCallback((msg: string | null) => {
    _setCreateError(msg);
    if (msg) setCreateErrorTick((n) => n + 1);
  }, []);
  const [createCompanyId, setCreateCompanyId] = useState('');
  const [createStatus, setCreateStatus] = useState<'confirmed' | 'pending'>('confirmed');
  const [createLines, setCreateLines] = useState<EditableOrderLine[]>([]);
  const [createAddTypeCode, setCreateAddTypeCode] = useState('');
  const [createNotes, setCreateNotes] = useState('');
  const [createWorkerMode, setCreateWorkerMode] = useState<'select' | 'custom'>('select');
  const [createWorkerId, setCreateWorkerId] = useState('');
  const [createCustomWorkerName, setCreateCustomWorkerName] = useState('');

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedSearch(searchInput.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  const getWilayaName = (code: string) => {
    const w = wilayas.find((item) => item.code === code);
    return w ? (isAr ? w.nameAr : w.nameFr) : code;
  };

  const loadOverview = useCallback(async () => {
    try {
      const res = await apiFetch<CylinderOverviewResponse>(
        `/api/admin/cylinders/overview?status=${encodeURIComponent(statusFilter)}&payment=${encodeURIComponent(paymentFilter)}&q=${encodeURIComponent(debouncedSearch)}`
      );
      setData(res);
      setPriceDrafts((prev) => {
        const next: Record<string, string> = {};
        for (const item of res.catalog) {
          next[item.code] =
            prev[item.code] !== undefined ? prev[item.code] : String(item.price_dzd);
        }
        return next;
      });
    } catch (err) {
      onNotifyErr(err);
    } finally {
      setLoading(false);
    }
  }, [statusFilter, paymentFilter, debouncedSearch, onNotifyErr]);

  useEffect(() => {
    loadOverview();
  }, [loadOverview, lastSocketTick]);

  const refreshAll = async () => {
    await Promise.all([loadOverview(), onRefreshOverview()]);
  };

  // Toggle platform-wide service availability
  const handleToggleService = async () => {
    if (!data) return;
    const nextEnabled = !data.serviceEnabled;
    setTogglingService(true);
    try {
      await apiFetch('/api/admin/cylinders/settings', {
        method: 'PATCH',
        body: JSON.stringify({ serviceEnabled: nextEnabled }),
      });
      onNotifyOk(
        nextEnabled
          ? isAr
            ? 'تم إعادة فتح خدمة طلب القارورات الجديدة لجميع المؤسسات.'
            : 'Le service de commande d’extincteurs neufs est à nouveau ouvert.'
          : isAr
          ? 'تم إغلاق خدمة طلب القارورات الجديدة عبر المنصة.'
          : 'Le service de commande d’extincteurs neufs a été fermé.'
      );
      await loadOverview();
    } catch (err) {
      onNotifyErr(err);
    } finally {
      setTogglingService(false);
    }
  };

  // Catalog single availability toggle
  const handleToggleCatalogItem = async (item: AdminCylinderCatalogItem) => {
    setTogglingCode(item.code);
    try {
      const nextAvailable = item.is_available !== 1;
      await apiFetch(`/api/admin/cylinders/catalog/${encodeURIComponent(item.code)}`, {
        method: 'PATCH',
        body: JSON.stringify({ is_available: nextAvailable }),
      });
      onClearFeedback?.();
      setCatalogFeedback((prev) => ({
        text: isAr
          ? `تم تحديث توفر «${item.name}» إلى ${nextAvailable ? 'متوفر' : 'غير متوفر'}.`
          : `Disponibilité de « ${item.name} » mise à jour.`,
        tick: (prev?.tick ?? 0) + 1,
      }));
      await loadOverview();
    } catch (err) {
      onNotifyErr(err);
    } finally {
      setTogglingCode(null);
    }
  };

  // Catalog batch save prices
  const handleSaveAllPrices = async () => {
    if (!data) return;
    const payloadItems: Array<{ code: string; price_dzd: number; is_available: boolean }> = [];
    for (const item of data.catalog) {
      const raw = priceDrafts[item.code] ?? String(item.price_dzd);
      const parsed = Number(raw);
      if (!Number.isFinite(parsed) || parsed < 0 || parsed > 100_000_000) {
        onNotifyErr({
          messageAr: `يرجى إدخال سعر صحيح للنوع «${item.name}».`,
          messageFr: `Veuillez saisir un prix valide pour « ${item.name} ».`,
        });
        return;
      }
      payloadItems.push({
        code: item.code,
        price_dzd: Math.round(parsed * 100) / 100,
        is_available: item.is_available === 1,
      });
    }

    setSavingCatalog(true);
    try {
      const res = await apiFetch<{ ok: boolean; catalog: AdminCylinderCatalogItem[] }>(
        '/api/admin/cylinders/catalog',
        {
          method: 'PUT',
          body: JSON.stringify({ items: payloadItems }),
        }
      );
      const refreshedDrafts: Record<string, string> = {};
      for (const c of res.catalog) {
        refreshedDrafts[c.code] = String(c.price_dzd);
      }
      setPriceDrafts(refreshedDrafts);
      onNotifyOk(
        isAr
          ? 'تم حفظ أسعار القارورات الجديدة وتحديثها مباشرة لدى جميع المؤسسات.'
          : 'Tarifs enregistrés et synchronisés immédiatement avec les entreprises.'
      );
      await loadOverview();
    } catch (err) {
      onNotifyErr(err);
    } finally {
      setSavingCatalog(false);
    }
  };

  // Confirm pending order (with optimistic concurrency check against company edits)
  const handleConfirmOrder = async (order: AdminCylinderOrder) => {
    setBusyOrderId(order.id);
    try {
      await apiFetch(`/api/admin/cylinders/orders/${order.id}/confirm`, {
        method: 'POST',
        body: JSON.stringify({ expectedUpdatedAt: order.updated_at }),
      });
      onNotifyOk(
        isAr
          ? `تم تأكيد الطلبية (${order.serial_number}) لمؤسسة ${order.company_name}.`
          : `Commande (${order.serial_number}) confirmée.`,
        { autoScroll: false }
      );
      await refreshAll();
    } catch (err) {
      onNotifyErr(err);
      await refreshAll();
    } finally {
      setBusyOrderId(null);
    }
  };

  // Reject pending order
  const handleRejectSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rejectModalOrder) return;
    setBusyOrderId(rejectModalOrder.id);
    try {
      await apiFetch(`/api/admin/cylinders/orders/${rejectModalOrder.id}/reject`, {
        method: 'POST',
        body: JSON.stringify({ reason: rejectReason.trim() || null }),
      });
      onNotifyOk(
        isAr
          ? `تم رفض الطلبية (${rejectModalOrder.serial_number}).`
          : `Commande (${rejectModalOrder.serial_number}) refusée.`,
        { autoScroll: false }
      );
      setRejectModalOrder(null);
      setRejectReason('');
      await refreshAll();
    } catch (err) {
      onNotifyErr(err);
    } finally {
      setBusyOrderId(null);
    }
  };

  // Revert Payment (Paid -> Unpaid) with Mandatory Audit Reason
  const handleRevertPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!revertPaymentModalOrder || revertPaymentBusy) return;
    const trimmedReason = revertPaymentReason.trim();
    if (trimmedReason.length < 3) {
      setRevertPaymentError(
        isAr
          ? 'يرجى كتابة سبب إلغاء تأكيد الدفع (3 أحرف على الأقل).'
          : 'Veuillez saisir le motif d’annulation du paiement (3 caractères minimum).'
      );
      return;
    }

    const targetOrder = revertPaymentModalOrder;
    setRevertPaymentError(null);
    setRevertPaymentBusy(true);
    try {
      await apiFetch(`/api/admin/cylinders/orders/${targetOrder.id}/payment`, {
        method: 'PATCH',
        body: JSON.stringify({
          paymentStatus: 'unpaid',
          reason: trimmedReason,
        }),
      });
      setRevertPaymentModalOrder(null);
      setRevertPaymentReason('');
      setRevertPaymentError(null);
      onNotifyOk(
        isAr
          ? `تم إلغاء تأكيد الدفع للطلبية (${targetOrder.serial_number}) وتوثيق السبب.`
          : `Paiement annulé pour (${targetOrder.serial_number}) avec journalisation.`
      );
      await refreshAll();
    } catch (err) {
      setRevertPaymentError(
        getSafeErrorMessage(
          err,
          lang,
          'تعذر إلغاء تأكيد الدفع.',
          'Impossible d’annuler le paiement.'
        )
      );
    } finally {
      setRevertPaymentBusy(false);
    }
  };

  // Confirm Payment & Collect Authoritative Sent Invoice Total ("التأكيد والتحصيل")
  const handleConfirmAndCollect = async () => {
    if (!confirmCollectOrder || confirmCollectBusy) return;
    setConfirmCollectError(null);
    if (confirmCollectOrder.invoice?.status !== 'sent') {
      setConfirmCollectError(
        isAr
          ? 'لا يمكن تأكيد الدفع قبل إنشاء الفاتورة الرسمية وإرسالها للمؤسسة.'
          : 'Impossible de confirmer le paiement avant l’envoi de la facture officielle.'
      );
      return;
    }

    const targetOrder = confirmCollectOrder;
    setConfirmCollectBusy(true);
    try {
      const res = await apiFetch<{ ok: boolean; confirmedAmountDzd?: number }>(
        `/api/admin/cylinders/orders/${targetOrder.id}/payment`,
        {
          method: 'PATCH',
          body: JSON.stringify({ paymentStatus: 'paid' }),
        }
      );
      const collectedAmount =
        typeof res.confirmedAmountDzd === 'number' && Number.isFinite(res.confirmedAmountDzd)
          ? res.confirmedAmountDzd
          : Math.round(Number(targetOrder.invoice?.total_ttc_centimes || 0)) / 100;

      setConfirmCollectError(null);
      setConfirmCollectOrder(null);
      onNotifyOk(
        isAr
          ? `تم تأكيد الدفع وتحصيل ${formatCentimesFr(Math.round(collectedAmount * 100))} DZD للطلبية (${targetOrder.serial_number}).`
          : `Paiement confirmé et encaissé : ${formatCentimesFr(Math.round(collectedAmount * 100))} DZD (${targetOrder.serial_number}).`
      );
      await refreshAll();
      onPaymentCollected?.(collectedAmount);
    } catch (err) {
      setConfirmCollectError(
        getSafeErrorMessage(
          err,
          lang,
          'تعذر تأكيد التحصيل.',
          'Impossible de confirmer l’encaissement.'
        )
      );
    } finally {
      setConfirmCollectBusy(false);
    }
  };

  // Update Delivery Progress (preparing / out_for_delivery / delivered / delivery_failed)
  const handleUpdateDelivery = async (
    order: AdminCylinderOrder,
    deliveryProgress: 'preparing' | 'out_for_delivery' | 'delivered' | 'delivery_failed',
    deliveryNote?: string
  ) => {
    const deliveryStatus = deliveryProgress === 'delivered' ? 'delivered' : 'not_delivered';
    setBusyOrderId(order.id);
    try {
      await apiFetch(`/api/admin/cylinders/orders/${order.id}/delivery`, {
        method: 'PATCH',
        body: JSON.stringify({
          deliveryStatus,
          deliveryProgress,
          deliveryNote: deliveryNote?.trim() || undefined,
        }),
      });
      const msgMap: Record<typeof deliveryProgress, { ar: string; fr: string }> = {
        preparing: {
          ar: `تم إرجاع حالة التوصيل للطلبية (${order.serial_number}) إلى قيد التجهيز.`,
          fr: `Commande (${order.serial_number}) remise en préparation.`,
        },
        out_for_delivery: {
          ar: `تم تحديث حالة الطلبية (${order.serial_number}) إلى «خرج للتوصيل».`,
          fr: `Commande (${order.serial_number}) marquée en cours de livraison.`,
        },
        delivered: {
          ar: `تم تأكيد تسليم الطلبية (${order.serial_number}) لمؤسسة ${order.company_name}.`,
          fr: `Livraison confirmée pour (${order.serial_number}).`,
        },
        delivery_failed: {
          ar: `تم تسجيل تعذر/تأجيل التسليم للطلبية (${order.serial_number}).`,
          fr: `Échec/report de livraison enregistré pour (${order.serial_number}).`,
        },
      };
      onNotifyOk(isAr ? msgMap[deliveryProgress].ar : msgMap[deliveryProgress].fr, {
        autoScroll: deliveryProgress === 'delivered',
      });
      setDeliveryFailModalOrder(null);
      setDeliveryFailNote('');
      await refreshAll();
    } catch (err) {
      onNotifyErr(err);
    } finally {
      setBusyOrderId(null);
    }
  };

  // Delete Order (Code-verified soft delete into Trash)
  const handleDeleteOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!deleteModalOrder) return;
    setDeleteError(null);
    if (!deleteCodeInput.trim()) {
      setDeleteError(
        isAr ? 'يرجى إدخال كود تأكيد الحذف.' : 'Veuillez saisir le code de confirmation.'
      );
      return;
    }
    setBusyOrderId(deleteModalOrder.id);
    try {
      await apiFetch(`/api/admin/cylinders/orders/${deleteModalOrder.id}`, {
        method: 'DELETE',
        body: JSON.stringify({ confirmCode: deleteCodeInput.trim() }),
      });
      onNotifyOk(
        isAr
          ? `تم نقل الطلبية (${deleteModalOrder.serial_number}) إلى تبويب البيانات المحذوفة.`
          : `Commande (${deleteModalOrder.serial_number}) déplacée vers la corbeille.`
      );
      setDeleteModalOrder(null);
      setDeleteCodeInput('');
      setDeleteError(null);
      await refreshAll();
    } catch (err) {
      setDeleteError(
        getSafeErrorMessage(err, lang, 'تعذر حذف الطلبية.', 'Impossible de supprimer la commande.')
      );
    } finally {
      setBusyOrderId(null);
    }
  };

  // Open Worker Modal
  const openWorkerModal = (order: AdminCylinderOrder) => {
    setWorkerError(null);
    setWorkerModalOrder(order);
    if (order.delivery_worker_id) {
      setWorkerMode('select');
      setSelectedWorkerId(order.delivery_worker_id);
      setCustomWorkerName('');
    } else if (order.delivery_worker_name) {
      setWorkerMode('custom');
      setSelectedWorkerId('');
      setCustomWorkerName(order.delivery_worker_name);
    } else {
      setWorkerMode(employeeOptions.length > 0 ? 'select' : 'custom');
      setSelectedWorkerId('');
      setCustomWorkerName('');
    }
  };

  const handleSaveWorker = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!workerModalOrder) return;
    setWorkerError(null);
    setSavingWorker(true);
    try {
      const payload =
        workerMode === 'select'
          ? { workerId: selectedWorkerId || null, workerName: null }
          : { workerId: null, workerName: customWorkerName.trim() || null };

      await apiFetch(`/api/admin/cylinders/orders/${workerModalOrder.id}/worker`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
      });
      onNotifyOk(
        payload.workerId || payload.workerName
          ? isAr
            ? 'تم حفظ اسم عامل التوصيل بنجاح.'
            : 'Nom du livreur enregistré.'
          : isAr
          ? 'تم إزالة اسم عامل التوصيل من الطلبية.'
          : 'Livreur retiré de la commande.'
      );
      setWorkerError(null);
      setWorkerModalOrder(null);
      await loadOverview();
    } catch (err) {
      setWorkerError(
        getSafeErrorMessage(
          err,
          lang,
          'تعذر حفظ عامل التوصيل.',
          'Impossible d’enregistrer le livreur.'
        )
      );
    } finally {
      setSavingWorker(false);
    }
  };

  // Open Edit Order Modal (Types, Quantities, Prices)
  const openEditModal = (order: AdminCylinderOrder) => {
    setEditError(null);
    setEditModalOrder(order);
    setEditLines(
      order.items.map((item) => ({
        code: item.catalog_code,
        name: item.cylinder_name,
        quantity: String(item.quantity),
        unitPrice: String(item.unit_price_dzd),
      }))
    );
    setEditNotes(order.notes || '');
    setAddTypeCode('');
  };

  const sortedCatalog = useMemo(
    () => sortCylinderCatalog(data?.catalog ?? []),
    [data?.catalog]
  );

  const availableToAddInEdit = useMemo(() => {
    const used = new Set(editLines.map((l) => l.code));
    return sortedCatalog.filter((c) => !used.has(c.code));
  }, [sortedCatalog, editLines]);

  const handleAddLineToEdit = () => {
    if (!addTypeCode) return;
    const found = sortedCatalog.find((c) => c.code === addTypeCode);
    if (!found) return;
    setEditLines((prev) => [
      ...prev,
      {
        code: found.code,
        name: found.name,
        quantity: '1',
        unitPrice: String(found.price_dzd),
      },
    ]);
    setAddTypeCode('');
  };

  const editPreviewTotal = useMemo(() => {
    let totalDzd = 0;
    let totalQty = 0;
    for (const line of editLines) {
      const q = Number(line.quantity);
      const p = Number(line.unitPrice);
      if (Number.isFinite(q) && q > 0 && Number.isFinite(p) && p >= 0) {
        totalQty += Math.floor(q);
        totalDzd += Math.floor(q) * p;
      }
    }
    return {
      totalQty,
      totalDzd: Math.round(totalDzd * 100) / 100,
    };
  }, [editLines]);

  const handleSaveEditOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editModalOrder) return;
    setEditError(null);
    if (editLines.length === 0) {
      setEditError(
        isAr
          ? 'يجب أن تحتوي الطلبية على نوع واحد على الأقل من القارورات.'
          : 'La commande doit contenir au moins un type.'
      );
      return;
    }

    const itemsPayload: Array<{ code: string; quantity: number; unit_price_dzd: number }> = [];
    for (const line of editLines) {
      const q = Number(line.quantity);
      const p = Number(line.unitPrice);
      if (!Number.isInteger(q) || q < 1 || q > 10_000 || !Number.isFinite(p) || p < 0) {
        setEditError(
          isAr
            ? `يرجى التحقق من الكمية والسعر للنوع «${line.name}».`
            : `Vérifiez la quantité et le prix pour « ${line.name} ».`
        );
        return;
      }
      itemsPayload.push({
        code: line.code,
        quantity: q,
        unit_price_dzd: Math.round(p * 100) / 100,
      });
    }

    setSavingEdit(true);
    try {
      await apiFetch(`/api/admin/cylinders/orders/${editModalOrder.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          items: itemsPayload,
          notes: editNotes.trim() || null,
        }),
      });
      onNotifyOk(
        isAr
          ? `تم تحديث تفاصيل الطلبية (${editModalOrder.serial_number}) بنجاح.`
          : `Commande (${editModalOrder.serial_number}) modifiée avec succès.`
      );
      setEditError(null);
      setEditModalOrder(null);
      await refreshAll();
    } catch (err) {
      setEditError(
        getSafeErrorMessage(
          err,
          lang,
          'تعذر حفظ تعديلات الطلبية.',
          'Impossible de modifier la commande.'
        )
      );
    } finally {
      setSavingEdit(false);
    }
  };

  // Create New Cylinder Order helpers
  const activeEmployees = useMemo(
    () => employeeOptions.filter((e) => e.is_active === 1),
    [employeeOptions]
  );

  const selectedCreateCompany = useMemo(
    () => (data?.companies ?? []).find((c) => c.id === createCompanyId) ?? null,
    [data?.companies, createCompanyId]
  );

  const availableToAddInCreate = useMemo(() => {
    const used = new Set(createLines.map((l) => l.code));
    return sortedCatalog.filter((c) => !used.has(c.code));
  }, [sortedCatalog, createLines]);

  const createPreviewTotal = useMemo(() => {
    let totalDzd = 0;
    let totalQty = 0;
    for (const line of createLines) {
      const q = Number(line.quantity);
      const p = Number(line.unitPrice);
      if (Number.isFinite(q) && q > 0 && Number.isFinite(p) && p >= 0) {
        totalQty += Math.floor(q);
        totalDzd += Math.floor(q) * p;
      }
    }
    return {
      totalQty,
      totalDzd: Math.round(totalDzd * 100) / 100,
    };
  }, [createLines]);

  const openCreateOrderModal = () => {
    const firstModel =
      sortedCatalog.find((c) => c.is_available === 1) ?? sortedCatalog[0] ?? null;
    setCreateError(null);
    setCreateCompanyId('');
    setCreateStatus('confirmed');
    setCreateLines(
      firstModel
        ? [
            {
              code: firstModel.code,
              name: firstModel.name,
              quantity: '1',
              unitPrice: String(firstModel.price_dzd),
            },
          ]
        : []
    );
    setCreateAddTypeCode('');
    setCreateNotes('');
    setCreateWorkerMode('select');
    setCreateWorkerId('');
    setCreateCustomWorkerName('');
    setShowCreateModal(true);
  };

  const handleAddLineToCreate = () => {
    if (!createAddTypeCode) return;
    const found = (data?.catalog ?? []).find((c) => c.code === createAddTypeCode);
    if (!found || createLines.some((l) => l.code === found.code)) return;
    setCreateLines((prev) => [
      ...prev,
      {
        code: found.code,
        name: found.name,
        quantity: '1',
        unitPrice: String(found.price_dzd),
      },
    ]);
    setCreateAddTypeCode('');
  };

  const handleCreateCylinderOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (createBusy) return;
    setCreateError(null);
    if (!createCompanyId) {
      setCreateError(
        isAr ? 'يرجى اختيار المؤسسة أولاً.' : 'Veuillez sélectionner une entreprise.'
      );
      return;
    }
    if (createLines.length === 0) {
      setCreateError(
        isAr
          ? 'يجب اختيار نوع واحد على الأقل من القارورات.'
          : 'Veuillez sélectionner au moins un type d’extincteur.'
      );
      return;
    }

    const itemsPayload: Array<{ code: string; quantity: number; unit_price_dzd: number }> = [];
    for (const line of createLines) {
      const q = Number(line.quantity);
      const p = Number(line.unitPrice);
      if (!Number.isInteger(q) || q < 1 || q > 10_000 || !Number.isFinite(p) || p < 0) {
        setCreateError(
          isAr
            ? `يرجى التحقق من الكمية والسعر للنوع «${line.name}».`
            : `Vérifiez la quantité et le prix pour « ${line.name} ».`
        );
        return;
      }
      itemsPayload.push({
        code: line.code,
        quantity: q,
        unit_price_dzd: Math.round(p * 100) / 100,
      });
    }

    setCreateBusy(true);
    try {
      const workerIdPayload =
        createWorkerMode === 'select' && createWorkerId ? createWorkerId : null;
      const workerNamePayload =
        createWorkerMode === 'custom' && createCustomWorkerName.trim()
          ? createCustomWorkerName.trim()
          : null;

      const res = await apiFetch<{
        ok: boolean;
        order: AdminCylinderOrder;
      }>('/api/admin/cylinders/orders', {
        method: 'POST',
        body: JSON.stringify({
          companyId: createCompanyId,
          status: createStatus,
          items: itemsPayload,
          notes: createNotes.trim() || null,
          workerId: workerIdPayload,
          workerName: workerNamePayload,
        }),
      });

      onNotifyOk(
        isAr
          ? `تم إنشاء طلب القارورات الجديدة (${res.order?.serial_number || ''}) لمؤسسة «${res.order?.company_name || selectedCreateCompany?.name || ''}» بنجاح.`
          : `Commande (${res.order?.serial_number || ''}) créée avec succès.`
      );
      setCreateError(null);
      setShowCreateModal(false);
      setSubTab('orders');
      if (statusFilter !== 'all' && statusFilter !== createStatus) {
        setStatusFilter('all');
      }
      if (paymentFilter !== 'all' && paymentFilter !== 'unpaid') {
        setPaymentFilter('all');
      }
      await refreshAll();
    } catch (err) {
      setCreateError(
        getSafeErrorMessage(
          err,
          lang,
          'تعذر إنشاء طلب القارورات الجديدة.',
          'Impossible de créer la commande.'
        )
      );
    } finally {
      setCreateBusy(false);
    }
  };

  const groupedCatalog = useMemo(() => {
    const knownMeta: Record<string, { titleAr: string; titleFr: string }> = {
      poudre: { titleAr: 'قارورات البودرة (Poudre)', titleFr: 'Extincteurs à Poudre' },
      co2: { titleAr: 'قارورات غاز ثاني أكسيد الكربون (CO2)', titleFr: 'Extincteurs CO2' },
      eau: { titleAr: 'قارورات الماء (EAU)', titleFr: 'Extincteurs à Eau (EAU)' },
    };
    const buckets = new Map<string, AdminCylinderCatalogItem[]>();
    for (const key of ['poudre', 'co2', 'eau']) {
      buckets.set(key, []);
    }
    for (const item of sortedCatalog) {
      const key = String(item.category || 'other').trim().toLowerCase();
      const existing = buckets.get(key);
      if (existing) existing.push(item);
      else buckets.set(key, [item]);
    }
    const groups: Array<{
      key: string;
      titleAr: string;
      titleFr: string;
      items: AdminCylinderCatalogItem[];
    }> = [];
    for (const [key, items] of buckets.entries()) {
      if (items.length === 0) continue;
      const meta = knownMeta[key];
      groups.push({
        key,
        titleAr: meta?.titleAr ?? key.toUpperCase(),
        titleFr: meta?.titleFr ?? key.toUpperCase(),
        items,
      });
    }
    return groups;
  }, [sortedCatalog]);

  if (loading && !data) {
    return (
      <div className="rounded-2xl border border-zinc-800 bg-[#121216] p-12 text-center space-y-3">
        <div dir="ltr" className="inline-flex items-center gap-2.5 h-6" aria-hidden="true">
          <span className="h-2.5 w-2.5 rounded-full bg-red-500 animate-see-dot-1" />
          <span className="h-2.5 w-2.5 rounded-full bg-red-500 animate-see-dot-2" />
          <span className="h-2.5 w-2.5 rounded-full bg-red-500 animate-see-dot-3" />
        </div>
        <p className="text-xs text-zinc-400">
          {isAr ? 'جارٍ تحميل واجهة طلبيات القارورات الجديدة...' : 'Chargement des commandes d’extincteurs...'}
        </p>
      </div>
    );
  }

  const summary = data?.summary;
  const serviceEnabled = data?.serviceEnabled ?? true;
  const orders = data?.orders ?? [];
  const isOrderDelivered = (order: AdminCylinderOrder) =>
    order.status === 'confirmed' &&
    (order.delivery_status === 'delivered' || order.delivery_progress === 'delivered');
  const activeCylinderOrders = orders.filter((order) => !isOrderDelivered(order));
  const deliveredCylinderOrders = orders.filter((order) => isOrderDelivered(order));
  const deliveredPaidCylinderOrders = deliveredCylinderOrders.filter(
    (order) => order.payment_status === 'paid'
  );
  // Keep delivered-but-unpaid cylinder orders visible inside their company box until paid & collected
  const visibleDeliveredCylinderOrders = showDeliveredOrders
    ? deliveredCylinderOrders
    : deliveredCylinderOrders.filter((order) => order.payment_status !== 'paid');

  const deliveredCompanyGroups = (() => {
    if (visibleDeliveredCylinderOrders.length === 0) return [];
    const map = new Map<
      string,
      {
        company_id: string;
        company_name: string;
        company_type: 'public' | 'private';
        wilaya_code: string;
        company_address: string;
        company_phone: string;
        company_manager: string;
        company_admin_notes?: string | null;
        orders: AdminCylinderOrder[];
        totalQuantity: number;
        totalAmountDzd: number;
        paidCount: number;
        unpaidCount: number;
        unpaidAmountDzd: number;
        latestTime: number;
      }
    >();

    for (const order of visibleDeliveredCylinderOrders) {
      const orderTime =
        new Date(order.delivered_at || order.created_at).getTime() ||
        new Date(order.created_at).getTime() ||
        0;
      let group = map.get(order.company_id);
      if (!group) {
        group = {
          company_id: order.company_id,
          company_name: order.company_name,
          company_type: order.company_type,
          wilaya_code: order.wilaya_code,
          company_address: order.company_address,
          company_phone: order.company_phone,
          company_manager: order.company_manager,
          company_admin_notes: order.company_admin_notes,
          orders: [],
          totalQuantity: 0,
          totalAmountDzd: 0,
          paidCount: 0,
          unpaidCount: 0,
          unpaidAmountDzd: 0,
          latestTime: orderTime,
        };
        map.set(order.company_id, group);
      }
      group.orders.push(order);
      group.totalQuantity += order.total_quantity;
      group.totalAmountDzd = Math.round((group.totalAmountDzd + order.total_amount_dzd) * 100) / 100;
      if (order.payment_status === 'paid') {
        group.paidCount += 1;
      } else {
        group.unpaidCount += 1;
        group.unpaidAmountDzd =
          Math.round((group.unpaidAmountDzd + order.total_amount_dzd) * 100) / 100;
      }
      if (orderTime > group.latestTime) {
        group.latestTime = orderTime;
      }
      if (!group.company_admin_notes && order.company_admin_notes) {
        group.company_admin_notes = order.company_admin_notes;
      }
    }

    const groups = Array.from(map.values());
    for (const g of groups) {
      g.orders.sort((a, b) => {
        const aTime = new Date(a.delivered_at || a.created_at).getTime() || 0;
        const bTime = new Date(b.delivered_at || b.created_at).getTime() || 0;
        if (bTime !== aTime) return bTime - aTime;
        return (new Date(b.created_at).getTime() || 0) - (new Date(a.created_at).getTime() || 0);
      });
    }
    groups.sort((a, b) => b.latestTime - a.latestTime);
    return groups;
  })();

  const hasAnyDisplayedOrders =
    activeCylinderOrders.length > 0 || deliveredCompanyGroups.length > 0;

  return (
    <div className="space-y-6">
      {/* Top Control Bar: Service Open/Closed Switch */}
      <section className="rounded-2xl border border-zinc-800 bg-[#121216] p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-xs font-semibold text-red-400">
            <PackagePlus className="h-4 w-4 shrink-0" />
            <span>
              {isAr
                ? 'واجهة طلبيات وتوصيل القارورات الجديدة'
                : 'Espace commandes & livraisons — Extincteurs neufs'}
            </span>
          </div>
          <h2 className="text-lg sm:text-xl font-bold text-white">
            {isAr ? 'إدارة طلبيات القارورات الجديدة' : 'Commandes d’extincteurs neufs'}
          </h2>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={openCreateOrderModal}
            className="inline-flex items-center justify-center gap-2 rounded-xl bg-red-600 px-4 py-2.5 text-xs sm:text-sm font-semibold text-white hover:bg-red-700 min-h-[44px] whitespace-nowrap"
          >
            <Plus className="h-4 w-4 shrink-0" />
            <span>{isAr ? 'إنشاء طلب قارورات جديدة' : 'Créer une commande'}</span>
          </button>

          <button
            type="button"
            disabled={togglingService}
            onClick={handleToggleService}
            className={`inline-flex items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-xs sm:text-sm font-semibold transition-colors min-h-[44px] whitespace-nowrap ${
              serviceEnabled
                ? 'border border-red-600/50 bg-red-600/15 text-red-300 hover:bg-red-600 hover:text-white'
                : 'bg-emerald-600 text-white hover:bg-emerald-700'
            }`}
          >
            {serviceEnabled ? (
              <>
                <Lock className="h-4 w-4 shrink-0" />
                <span>
                  {togglingService
                    ? '...'
                    : isAr
                    ? 'إغلاق طلبات القارورات للمؤسسات'
                    : 'Fermer les commandes en ligne'}
                </span>
              </>
            ) : (
              <>
                <Unlock className="h-4 w-4 shrink-0" />
                <span>
                  {togglingService
                    ? '...'
                    : isAr
                    ? 'إعادة فتح خدمة طلب القارورات'
                    : 'Réouvrir les commandes en ligne'}
                </span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={() => void refreshAll()}
            aria-label={isAr ? 'تحديث' : 'Actualiser'}
            className="inline-flex items-center justify-center rounded-xl border border-zinc-800 bg-zinc-900 p-2.5 text-zinc-300 hover:text-white min-h-[44px] min-w-[44px]"
          >
            <RefreshCw className="h-4 w-4" />
          </button>
        </div>
      </section>

      {/* Operational Cylinder Orders Summary KPI Strip (Finance KPIs unified in الرئيسية والمالية) */}
      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        <div className="rounded-2xl border border-zinc-800 bg-[#121216] p-5 space-y-1.5">
          <div className="text-xs text-red-400 font-medium">
            {isAr ? 'طلبات بانتظار الاتصال والتأكيد' : 'En attente de confirmation'}
          </div>
          <div className="font-mono-tabular text-2xl font-bold text-white">
            {summary?.pendingCount ?? 0}
          </div>
          <div className="text-xs text-zinc-500">
            {isAr ? 'تحتاج اتصال هاتفي لتأكيدها أو رفضها' : 'À confirmer ou refuser par téléphone'}
          </div>
        </div>

        <div className="rounded-2xl border border-zinc-800 bg-[#121216] p-5 space-y-1.5">
          <div className="text-xs text-sky-400 font-medium">
            {isAr ? 'قيد التجهيز والتوصيل' : 'En préparation & livraison'}
          </div>
          <div className="font-mono-tabular text-2xl font-bold text-white">
            {activeCylinderOrders.filter((o) => o.status === 'confirmed').length}
          </div>
          <div className="text-xs text-zinc-500">
            {isAr
              ? 'طلبيات مؤكدة جاري تجهيزها أو توصيلها حالياً'
              : 'Commandes confirmées en cours de livraison'}
          </div>
        </div>

        <div className="rounded-2xl border border-zinc-800 bg-[#121216] p-5 space-y-1.5 sm:col-span-2 lg:col-span-1">
          <div className="text-xs text-emerald-400 font-medium">
            {isAr ? 'العمليات المُسلّمة' : 'Commandes livrées'}
          </div>
          <div className="font-mono-tabular text-2xl font-bold text-white">
            {deliveredCylinderOrders.length}
          </div>
          <div className="text-xs text-zinc-500">
            {isAr
              ? 'التقارير المالية والمبالغ موحّدة في «الرئيسية والمالية»'
              : 'Suivi financier centralisé dans « Accueil & Finances »'}
          </div>
        </div>
      </section>

      {/* Sub-navigation Switcher */}
      <div className="flex flex-wrap items-center gap-2 p-1.5 rounded-2xl border border-zinc-800 bg-[#121216] w-full sm:w-fit">
        <button
          type="button"
          onClick={() => {
            if (subTab !== 'orders') {
              onClearFeedback?.();
              setCatalogFeedback(null);
            }
            setSubTab('orders');
          }}
          className={`flex-1 sm:flex-none inline-flex items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-xs sm:text-sm font-semibold transition-colors min-h-[42px] whitespace-nowrap ${
            subTab === 'orders'
              ? 'bg-red-600 text-white'
              : 'text-zinc-300 hover:bg-zinc-900 hover:text-white'
          }`}
        >
          <PackagePlus className="h-4 w-4 shrink-0" />
          <span>{isAr ? 'طلبيات المؤسسات' : 'Commandes'}</span>
          {(summary?.pendingCount ?? 0) > 0 && (
            <span
              className={`inline-flex h-5 min-w-[20px] items-center justify-center rounded-full px-1.5 font-mono-tabular text-[11px] font-bold ${
                subTab === 'orders' ? 'bg-white text-red-600' : 'bg-red-600 text-white'
              }`}
            >
              {summary?.pendingCount}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={() => {
            if (subTab !== 'catalog') onClearFeedback?.();
            setSubTab('catalog');
          }}
          className={`flex-1 sm:flex-none inline-flex items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-xs sm:text-sm font-semibold transition-colors min-h-[42px] whitespace-nowrap ${
            subTab === 'catalog'
              ? 'bg-red-600 text-white'
              : 'text-zinc-300 hover:bg-zinc-900 hover:text-white'
          }`}
        >
          <SlidersHorizontal className="h-4 w-4 shrink-0" />
          <span>{isAr ? 'الأنواع والأسعار' : 'Catalogue & Tarifs'}</span>
        </button>
      </div>

      {/* =================================================================== */}
      {/* SUB-TAB 1 & 2 (Ordered Horizontal Motion)                           */}
      {/* =================================================================== */}
      <OrderedStagePanel
        stageKey={subTab}
        order={CYLINDER_SUBTAB_STAGE_ORDER}
        axis="horizontal"
      >
      {subTab === 'orders' && (
        <div className="space-y-4">
          {/* Filters */}
          <div className="rounded-2xl border border-zinc-800 bg-[#121216] p-4 flex flex-col lg:flex-row gap-3 lg:items-center justify-between">
            <div className="relative flex-1 max-w-md">
              <Search className="h-4 w-4 text-zinc-500 absolute top-1/2 -translate-y-1/2 start-3.5 pointer-events-none" />
              <input
                type="text"
                dir={resolveSmartInputDir(searchInput, lang)}
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder={
                  isAr
                    ? 'بحث باسم المؤسسة، رقم الطلبية، الهاتف أو اسم العامل...'
                    : 'Rechercher entreprise, n°, téléphone ou livreur...'
                }
                className="w-full rounded-xl border border-zinc-800 bg-zinc-950 ps-10 pe-3.5 py-2.5 text-sm text-white focus:border-red-600 focus:outline-none min-h-[44px]"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <select
                value={statusFilter}
                onChange={(e) =>
                  setStatusFilter(e.target.value as 'all' | 'pending' | 'confirmed' | 'rejected')
                }
                className="rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs sm:text-sm text-white focus:border-red-600 focus:outline-none min-h-[44px]"
              >
                <option value="all">{isAr ? 'كل الحالات' : 'Tous les statuts'}</option>
                <option value="pending">{isAr ? 'بانتظار التأكيد' : 'En attente'}</option>
                <option value="confirmed">{isAr ? 'مؤكدة' : 'Confirmées'}</option>
                <option value="rejected">{isAr ? 'مرفوضة' : 'Refusées'}</option>
              </select>

              <select
                value={paymentFilter}
                onChange={(e) =>
                  setPaymentFilter(e.target.value as 'all' | 'paid' | 'unpaid')
                }
                className="rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs sm:text-sm text-white focus:border-red-600 focus:outline-none min-h-[44px]"
              >
                <option value="all">{isAr ? 'كل حالات الدفع' : 'Tous les paiements'}</option>
                <option value="unpaid">{isAr ? 'غير مدفوع' : 'Non payé'}</option>
                <option value="paid">{isAr ? 'مدفوع' : 'Payé'}</option>
              </select>

              <button
                type="button"
                onClick={() => setShowDeliveredOrders((prev) => !prev)}
                className={`inline-flex items-center gap-2 rounded-xl border px-3.5 py-2 text-xs sm:text-sm font-semibold transition-colors min-h-[44px] whitespace-nowrap ${
                  showDeliveredOrders
                    ? 'border-zinc-700 bg-zinc-900 text-white hover:bg-zinc-800'
                    : 'border-zinc-700 bg-zinc-950 text-zinc-100 hover:border-red-600/60 hover:text-white'
                }`}
              >
                {showDeliveredOrders ? (
                  <>
                    <EyeOff className="h-4 w-4 text-amber-400 shrink-0" />
                    <span>
                      {isAr
                        ? `إخفاء المدفوعة والأرشيف (${deliveredPaidCylinderOrders.length})`
                        : `Masquer les payées (${deliveredPaidCylinderOrders.length})`}
                    </span>
                  </>
                ) : (
                  <>
                    <Eye className="h-4 w-4 text-red-500 shrink-0" />
                    <span>
                      {isAr
                        ? `إظهار المدفوعة والأرشيف (${deliveredPaidCylinderOrders.length})`
                        : `Afficher les payées (${deliveredPaidCylinderOrders.length})`}
                    </span>
                  </>
                )}
              </button>
            </div>
          </div>

          {!hasAnyDisplayedOrders ? (
            <div className="rounded-2xl border border-zinc-800 bg-[#121216] p-12 text-center space-y-2">
              {deliveredPaidCylinderOrders.length > 0 && !showDeliveredOrders ? (
                <>
                  <p className="text-sm font-medium text-zinc-300">
                    {isAr
                      ? 'لا توجد طلبيات قيد الانتظار أو التوصيل أو غير مدفوعة حالياً.'
                      : 'Aucune commande en attente, en livraison ou impayée.'}
                  </p>
                  <p className="text-xs text-zinc-500">
                    {isAr
                      ? `توجد ${deliveredPaidCylinderOrders.length} طلبية بيع مدفوعة ومؤرشفة — اضغط على زر «إظهار المدفوعة والأرشيف» أعلاه لعرضها مجمّعة حسب كل مؤسسة.`
                      : `${deliveredPaidCylinderOrders.length} commande(s) payée(s) archivée(s) — utilisez le bouton ci-dessus pour les afficher regroupées par entreprise.`}
                  </p>
                </>
              ) : (
                <>
                  <p className="text-sm font-medium text-zinc-300">
                    {isAr
                      ? 'لا توجد طلبيات قارورات جديدة مطابقة حالياً.'
                      : 'Aucune commande d’extincteurs neufs trouvée.'}
                  </p>
                  <p className="text-xs text-zinc-500">
                    {isAr
                      ? 'ستظهر هنا أي طلبية قارورات جديدة ترسلها المؤسسات المتعاقدة فوراً.'
                      : 'Les nouvelles commandes envoyées par les entreprises apparaîtront ici en temps réel.'}
                  </p>
                </>
              )}
            </div>
          ) : (
            <div className="space-y-6">
              {activeCylinderOrders.length > 0 && (
                <div className="grid grid-cols-1 gap-4">
                  {activeCylinderOrders.map((order) => {
                    const isBusy = busyOrderId === order.id;
                    const isPending = order.status === 'pending';
                    const isConfirmed = order.status === 'confirmed';
                    const isRejected = order.status === 'rejected';

                return (
                  <article
                    key={order.id}
                    className={`rounded-2xl border bg-[#121216] p-5 sm:p-6 space-y-4 ${
                      isPending
                        ? 'border-amber-500/45'
                        : isConfirmed
                        ? 'border-zinc-800'
                        : 'border-zinc-800/70 opacity-80'
                    }`}
                  >
                    {/* Header: Company Identity + Call Button + Order Status */}
                    <div className="flex flex-col md:flex-row md:items-start justify-between gap-4 border-b border-zinc-800 pb-4">
                      <div className="space-y-1.5 min-w-0">
                        <div className="flex flex-wrap items-center gap-2 text-xs">
                          <span className="font-mono-tabular font-bold text-white text-sm">
                            {order.serial_number}
                          </span>
                          <span aria-hidden="true" className="text-zinc-600">
                            ·
                          </span>
                          <span
                            className={`font-bold ${
                              isPending
                                ? 'text-amber-400'
                                : isConfirmed
                                ? 'text-emerald-400'
                                : 'text-red-400'
                            }`}
                          >
                            {isPending
                              ? isAr
                                ? 'بانتظار التأكيد الهاتفي'
                                : 'En attente de confirmation'
                              : isConfirmed
                              ? isAr
                                ? 'طلبية مؤكدة'
                                : 'Confirmée'
                              : isAr
                              ? 'طلبية مرفوضة'
                              : 'Refusée'}
                          </span>
                          <span aria-hidden="true" className="text-zinc-600">
                            ·
                          </span>
                          <span className="font-mono-tabular text-zinc-400">
                            {formatDateDmy(order.created_at)}
                          </span>
                        </div>

                        <div className="flex items-center gap-2">
                          <Building2 className="h-4 w-4 text-red-500 shrink-0" />
                          <h3 className="text-base sm:text-lg font-bold text-white truncate">
                            <BidiText text={order.company_name} />
                          </h3>
                        </div>

                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-zinc-400">
                          <span>
                            {order.company_type === 'public'
                              ? t.companyTypePublic
                              : t.companyTypePrivate}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>{getWilayaName(order.wilaya_code)}</span>
                          <span aria-hidden="true">·</span>
                          <BidiText text={order.company_address} />
                          {order.company_manager && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>
                                {isAr ? 'المسؤول:' : 'Resp. :'} <BidiText text={order.company_manager} />
                              </span>
                            </>
                          )}
                        </div>
                      </div>

                      {/* Phone (Call Button on Mobile / Plain Number on Desktop) + Total Amount */}
                      <div className="flex flex-wrap sm:flex-nowrap items-center gap-3 shrink-0">
                        <a
                          href={`tel:${order.company_phone}`}
                          className="md:hidden inline-flex items-center gap-2 rounded-xl border border-emerald-600/50 bg-emerald-600/15 px-3.5 py-2.5 text-xs font-semibold text-emerald-300 hover:bg-emerald-600 hover:text-white transition-colors min-h-[42px] whitespace-nowrap"
                        >
                          <Phone className="h-4 w-4 shrink-0" />
                          <span className="font-mono-tabular" dir="ltr">
                            {order.company_phone}
                          </span>
                        </a>

                        <div className="hidden md:inline-flex items-center gap-2 px-2 py-1 text-sm font-medium text-zinc-200 whitespace-nowrap select-text">
                          <Phone className="h-4 w-4 text-zinc-400 shrink-0" />
                          <span className="font-mono-tabular" dir="ltr">
                            {order.company_phone}
                          </span>
                        </div>

                        <div className="text-end">
                          <div className="text-[11px] text-zinc-400">
                            {isAr ? 'القيمة الإجمالية' : 'Montant total'}
                          </div>
                          <div className="font-mono-tabular text-lg font-bold text-white">
                            {order.total_amount_dzd.toLocaleString()} {t.dzd}
                          </div>
                        </div>
                      </div>
                    </div>

                    {!isRejected && (
                      <WorkflowStageRail
                        lang={lang}
                        compact
                        className="rounded-xl border border-zinc-800/70 bg-zinc-950/60 px-3.5 py-2.5"
                        steps={[
                          {
                            id: 'pending',
                            labelAr: 'بانتظار التأكيد',
                            labelFr: 'Attente confirmation',
                            state: isPending ? 'active' : 'completed',
                          },
                          {
                            id: 'preparing',
                            labelAr: 'تأكيد وتجهيز',
                            labelFr: 'Confirmée / Prépa.',
                            state: isPending
                              ? 'pending'
                              : order.delivery_status === 'delivered' ||
                                order.delivery_progress === 'out_for_delivery' ||
                                order.delivery_progress === 'delivery_failed'
                              ? 'completed'
                              : 'active',
                          },
                          {
                            id: 'out_for_delivery',
                            labelAr:
                              order.delivery_progress === 'delivery_failed'
                                ? 'تأجيل التوصيل'
                                : 'خرج للتوصيل',
                            labelFr:
                              order.delivery_progress === 'delivery_failed'
                                ? 'Reportée'
                                : 'En livraison',
                            state:
                              order.delivery_status === 'delivered'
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
                            state: order.delivery_status === 'delivered' ? 'completed' : 'pending',
                          },
                        ]}
                      />
                    )}

                    {/* Items Breakdown Table */}
                    <div className="overflow-x-auto">
                      <table className="w-full min-w-[440px] text-start text-xs sm:text-sm">
                        <thead>
                          <tr className="border-b border-zinc-800/80 text-zinc-400">
                            <th className="py-2 px-2 text-start font-medium">
                              {isAr ? 'نوع القارورة' : 'Type'}
                            </th>
                            <th className="py-2 px-2 text-start font-medium">
                              {isAr ? 'الكمية' : 'Qté'}
                            </th>
                            <th className="py-2 px-2 text-start font-medium">
                              {isAr ? 'سعر الوحدة' : 'Prix unit.'}
                            </th>
                            <th className="py-2 px-2 text-end font-medium">
                              {isAr ? 'المجموع' : 'Sous-total'}
                            </th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-zinc-800/60">
                          {order.items.map((item) => (
                            <tr key={item.id}>
                              <td className="py-2.5 px-2 font-semibold text-white">
                                <BidiText text={item.cylinder_name} />
                              </td>
                              <td className="py-2.5 px-2 font-mono-tabular text-zinc-200">
                                {item.quantity}
                              </td>
                              <td className="py-2.5 px-2 font-mono-tabular text-zinc-300">
                                {item.unit_price_dzd.toLocaleString()} {t.dzd}
                              </td>
                              <td className="py-2.5 px-2 text-end font-mono-tabular font-semibold text-white">
                                {item.line_total_dzd.toLocaleString()} {t.dzd}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>

                    {/* Optional Delivery Worker Display (visible inside company box whenever assigned on confirmed order) */}
                    {isConfirmed && order.delivery_worker_name && (
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-zinc-800 bg-zinc-950/70 px-4 py-3 text-xs sm:text-sm">
                        <div className="flex items-center gap-2 text-zinc-200">
                          <HardHat className="h-4 w-4 text-amber-400 shrink-0" />
                          <span className="text-zinc-400">
                            {isAr ? 'العامل المكلف بالتوصيل للمؤسسة:' : 'Employé chargé de la livraison :'}
                          </span>
                          <BidiText text={order.delivery_worker_name} className="font-bold text-white" />
                        </div>
                      </div>
                    )}

                    {/* Notes or Rejection Reason */}
                    {order.notes && (
                      <div className="text-xs text-zinc-400">
                        <span className="font-semibold text-zinc-300">
                          {isAr ? 'ملاحظات:' : 'Notes :'}
                        </span>{' '}
                        <BidiText text={order.notes} />
                      </div>
                    )}
                    {isRejected && order.rejection_reason && (
                      <div className="text-xs text-red-400">
                        <span className="font-semibold">
                          {isAr ? 'سبب الرفض:' : 'Motif du refus :'}
                        </span>{' '}
                        <BidiText text={order.rejection_reason} />
                      </div>
                    )}

                    {/* Confidential Admin Internal Note on Company Profile (Admin-only) */}
                    {order.company_admin_notes && (
                      <div className="rounded-xl border border-amber-800/60 bg-amber-950/30 px-3.5 py-2.5 space-y-1">
                        <div className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-amber-300">
                          <Lock className="h-3.5 w-3.5 shrink-0" />
                          <span>
                            {isAr
                              ? 'ملاحظة سرّية عن المؤسسة (للإدارة فقط)'
                              : 'Note secrète sur l’entreprise (Admin)'}
                          </span>
                        </div>
                        <p className="text-xs text-zinc-200 whitespace-pre-wrap break-words leading-relaxed">
                          <BidiText text={order.company_admin_notes} multiline />
                        </p>
                      </div>
                    )}

                    {/* Delivery Failure Note Banner */}
                    {isConfirmed &&
                      order.delivery_progress === 'delivery_failed' &&
                      order.delivery_note && (
                        <div className="rounded-xl border border-red-600/40 bg-red-950/30 px-3.5 py-2.5 text-xs text-red-200 flex items-start gap-2">
                          <AlertTriangle className="h-4 w-4 text-red-400 shrink-0 mt-0.5" />
                          <div>
                            <span className="font-bold text-red-300">
                              {isAr ? 'سبب تعذر التسليم: ' : 'Motif d’échec de livraison : '}
                            </span>
                            <BidiText text={order.delivery_note} />
                          </div>
                        </div>
                      )}

                    {/* Footer Controls */}
                    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-zinc-800 pt-4">
                      {/* Left: Delivery Progress & Payment status */}
                      <div className="flex flex-wrap items-center gap-3 text-xs">
                        <span className="text-zinc-400 font-mono-tabular">
                          {isAr ? 'المجموع:' : 'Total :'} {order.total_quantity}{' '}
                          {isAr ? 'قارورة' : 'ext.'}
                        </span>
                        {isConfirmed && (
                          <>
                            <span aria-hidden="true" className="text-zinc-600">
                              ·
                            </span>
                            <span className="text-zinc-400">
                              {isAr ? 'التسليم:' : 'Livraison :'}
                            </span>
                            {order.delivery_status === 'delivered' ? (
                              <span className="inline-flex items-center gap-1 font-semibold text-emerald-400">
                                <PackageCheck className="h-3.5 w-3.5 shrink-0" />
                                <span>{isAr ? 'تم التسليم' : 'Livrée'}</span>
                              </span>
                            ) : order.delivery_progress === 'out_for_delivery' ? (
                              <span className="inline-flex items-center gap-1 font-semibold text-sky-400">
                                <Truck className="h-3.5 w-3.5 shrink-0" />
                                <span>{isAr ? 'خرج للتوصيل' : 'En cours de livraison'}</span>
                              </span>
                            ) : order.delivery_progress === 'delivery_failed' ? (
                              <span className="inline-flex items-center gap-1 font-semibold text-red-400">
                                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                                <span>{isAr ? 'تعذر التسليم' : 'Échec livraison'}</span>
                              </span>
                            ) : (
                              <span className="font-semibold text-amber-400">
                                {isAr ? 'قيد التجهيز' : 'En préparation'}
                              </span>
                            )}
                            {order.delivery_status === 'delivered' && order.delivered_at && (
                              <span className="font-mono-tabular text-zinc-500">
                                ({formatDateDmy(order.delivered_at)})
                              </span>
                            )}
                            <span aria-hidden="true" className="text-zinc-600">
                              ·
                            </span>
                            <span className="text-zinc-400">{t.paymentStatus}:</span>
                            <PaymentStatusText status={order.payment_status} lang={lang} />
                            {order.payment_status === 'paid' && order.payment_confirmed_at && (
                              <span className="font-mono-tabular text-zinc-500">
                                ({formatDateDmy(order.payment_confirmed_at)})
                              </span>
                            )}
                          </>
                        )}
                      </div>

                      {/* Right: Action Buttons */}
                      <div className="flex flex-wrap items-center gap-2">
                        {isPending && (
                          <>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => handleConfirmOrder(order)}
                              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs sm:text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-40 min-h-[40px] whitespace-nowrap"
                            >
                              <CheckCircle2 className="h-4 w-4 shrink-0" />
                              <span>{isAr ? 'تأكيد الطلب' : 'Confirmer'}</span>
                            </button>

                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => openEditModal(order)}
                              className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-700 bg-zinc-900 px-3.5 py-2 text-xs sm:text-sm font-semibold text-zinc-200 hover:text-white min-h-[40px] whitespace-nowrap"
                            >
                              <Pencil className="h-3.5 w-3.5 shrink-0" />
                              <span>{isAr ? 'تعديل' : 'Modifier'}</span>
                            </button>

                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => openWorkerModal(order)}
                              className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-700 bg-zinc-900 px-3.5 py-2 text-xs sm:text-sm font-semibold text-zinc-200 hover:border-amber-500/60 hover:text-white min-h-[40px] whitespace-nowrap"
                            >
                              <HardHat className="h-4 w-4 text-amber-400 shrink-0" />
                              <span>
                                {order.delivery_worker_name
                                  ? isAr
                                    ? 'تغيير عامل التوصيل'
                                    : 'Changer livreur'
                                  : isAr
                                  ? 'تحديد عامل التوصيل'
                                  : 'Assigner un livreur'}
                              </span>
                            </button>

                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => {
                                setRejectModalOrder(order);
                                setRejectReason('');
                              }}
                              className="inline-flex items-center gap-1.5 rounded-xl border border-red-600/50 bg-red-600/10 px-3.5 py-2 text-xs sm:text-sm font-semibold text-red-400 hover:bg-red-600 hover:text-white min-h-[40px] whitespace-nowrap"
                            >
                              <XCircle className="h-4 w-4 shrink-0" />
                              <span>{isAr ? 'رفض الطلب' : 'Refuser'}</span>
                            </button>
                          </>
                        )}

                        {isConfirmed && (() => {
                          const isDelivered = order.delivery_status === 'delivered';
                          const isPaid = order.payment_status === 'paid';
                          const isLockedAfterDeliveryOrPay = isDelivered || isPaid;
                          const progress =
                            order.delivery_progress || (isDelivered ? 'delivered' : 'preparing');

                          return (
                            <>
                              {/* Delivery Progress Controls */}
                              {!isDelivered ? (
                                <>
                                  {progress !== 'out_for_delivery' && (
                                    <button
                                      type="button"
                                      disabled={isBusy}
                                      onClick={() =>
                                        handleUpdateDelivery(order, 'out_for_delivery')
                                      }
                                      className="inline-flex items-center gap-1.5 rounded-xl border border-sky-500/50 bg-sky-500/10 px-3.5 py-2 text-xs sm:text-sm font-semibold text-sky-300 hover:bg-sky-600 hover:text-white transition-colors min-h-[40px] whitespace-nowrap"
                                    >
                                      <Truck className="h-4 w-4 shrink-0" />
                                      <span>{isAr ? 'خرج للتوصيل' : 'En livraison'}</span>
                                    </button>
                                  )}

                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => handleUpdateDelivery(order, 'delivered')}
                                    className="inline-flex items-center gap-1.5 rounded-xl bg-sky-600 px-4 py-2 text-xs sm:text-sm font-semibold text-white hover:bg-sky-700 transition-colors min-h-[40px] whitespace-nowrap"
                                  >
                                    <PackageCheck className="h-4 w-4 shrink-0" />
                                    <span>{isAr ? 'تم التسليم' : 'Marquer livrée'}</span>
                                  </button>

                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => {
                                      setDeliveryFailModalOrder(order);
                                      setDeliveryFailNote(order.delivery_note || '');
                                    }}
                                    className="inline-flex items-center gap-1.5 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs font-semibold text-amber-300 hover:bg-amber-600 hover:text-white transition-colors min-h-[40px] whitespace-nowrap"
                                  >
                                    <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                                    <span>{isAr ? 'تعذر التسليم' : 'Échec'}</span>
                                  </button>
                                </>
                              ) : isPaid ? (
                                <button
                                  type="button"
                                  disabled
                                  title={
                                    isAr
                                      ? 'لا يمكن إلغاء التسليم لطلبية مدفوعة — ألغِ الدفع أولاً'
                                      : 'Annulez d’abord le paiement pour modifier la livraison'
                                  }
                                  className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-800 bg-zinc-900/50 px-3.5 py-2 text-xs font-medium text-zinc-500 cursor-not-allowed min-h-[40px] whitespace-nowrap"
                                >
                                  <Lock className="h-3.5 w-3.5 shrink-0" />
                                  <span>{isAr ? 'التسليم مقفل' : 'Livraison verrouillée'}</span>
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => handleUpdateDelivery(order, 'preparing')}
                                  className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-700 bg-zinc-900 px-3.5 py-2 text-xs sm:text-sm font-semibold text-zinc-300 hover:border-amber-500/60 hover:text-white transition-colors min-h-[40px] whitespace-nowrap"
                                >
                                  <RotateCcw className="h-3.5 w-3.5 text-amber-400 shrink-0" />
                                  <span>{isAr ? 'إلغاء التسليم' : 'Annuler livraison'}</span>
                                </button>
                              )}

                              {/* Worker & Edit locked once delivered or paid */}
                              {!isLockedAfterDeliveryOrPay && (
                                <>
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => openWorkerModal(order)}
                                    className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-700 bg-zinc-900 px-3.5 py-2 text-xs sm:text-sm font-semibold text-zinc-200 hover:border-amber-500/60 hover:text-white min-h-[40px] whitespace-nowrap"
                                  >
                                    <HardHat className="h-4 w-4 text-amber-400 shrink-0" />
                                    <span>
                                      {order.delivery_worker_name
                                        ? isAr
                                          ? 'تغيير العامل'
                                          : 'Changer livreur'
                                        : isAr
                                        ? 'تحديد عامل التوصيل'
                                        : 'Assigner un livreur'}
                                    </span>
                                  </button>

                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => openEditModal(order)}
                                    className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-700 bg-zinc-900 px-3.5 py-2 text-xs sm:text-sm font-semibold text-zinc-200 hover:text-white min-h-[40px] whitespace-nowrap"
                                  >
                                    <Pencil className="h-3.5 w-3.5 shrink-0" />
                                    <span>{isAr ? 'تعديل' : 'Modifier'}</span>
                                  </button>
                                </>
                              )}

                              {/* Delete (Blocked while paid; requires delete code) */}
                              <button
                                type="button"
                                disabled={isBusy || isPaid}
                                title={
                                  isPaid
                                    ? isAr
                                      ? 'لا يمكن حذف طلبية مدفوعة — ألغِ الدفع أولاً'
                                      : 'Impossible de supprimer une commande payée'
                                    : undefined
                                }
                                onClick={() => {
                                  setDeleteModalOrder(order);
                                  setDeleteCodeInput('');
                                  setDeleteError(null);
                                }}
                                className="inline-flex items-center gap-1.5 rounded-xl border border-red-600/40 bg-red-600/10 px-3.5 py-2 text-xs sm:text-sm font-semibold text-red-400 hover:bg-red-600 hover:text-white disabled:opacity-40 disabled:cursor-not-allowed min-h-[40px] whitespace-nowrap"
                              >
                                {isPaid ? (
                                  <Lock className="h-3.5 w-3.5 shrink-0" />
                                ) : (
                                  <Trash2 className="h-3.5 w-3.5 shrink-0" />
                                )}
                                <span>{isAr ? 'حذف' : 'Supprimer'}</span>
                              </button>
                            </>
                          );
                        })()}

                        {isRejected && (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => {
                              setDeleteModalOrder(order);
                              setDeleteCodeInput('');
                              setDeleteError(null);
                            }}
                            className="inline-flex items-center gap-1.5 rounded-xl border border-red-600/40 bg-red-600/10 px-3.5 py-2 text-xs sm:text-sm font-semibold text-red-400 hover:bg-red-600 hover:text-white min-h-[40px] whitespace-nowrap"
                          >
                            <Trash2 className="h-3.5 w-3.5 shrink-0" />
                            <span>{isAr ? 'حذف' : 'Supprimer'}</span>
                          </button>
                        )}

                        {/* Audit Log Button (Always visible when logs exist) */}
                        {order.logs && order.logs.length > 0 && (
                          <button
                            type="button"
                            onClick={() => setLogsModalOrder(order)}
                            className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs font-semibold text-zinc-300 hover:border-zinc-600 hover:text-white min-h-[40px] whitespace-nowrap"
                          >
                            <History className="h-3.5 w-3.5 text-zinc-400 shrink-0" />
                            <span>
                              {isAr ? `السجل (${order.logs.length})` : `Journal (${order.logs.length})`}
                            </span>
                          </button>
                        )}
                      </div>
                    </div>
                  </article>
                    );
                  })}
                </div>
              )}

              {/* Grouped Delivered Cylinder Sales Boxes (Unpaid Always Visible Until Collected, One Unified Box per Company) */}
              {deliveredCompanyGroups.length > 0 && (
                <div className="space-y-4">
                  {activeCylinderOrders.length > 0 && (
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-zinc-800/80">
                      <div className="inline-flex items-center gap-2 text-xs sm:text-sm font-bold text-emerald-400">
                        <PackageCheck className="h-4 w-4 shrink-0" />
                        <span>
                          {isAr
                            ? 'عمليات البيع المُسلّمة (مجمّعة حسب كل مؤسسة)'
                            : 'Ventes livrées (regroupées par entreprise)'}
                        </span>
                      </div>
                      <span className="text-xs text-zinc-400 font-mono-tabular">
                        {isAr
                          ? `${deliveredCompanyGroups.length} مؤسسة · ${visibleDeliveredCylinderOrders.length} عملية مُسلّمة`
                          : `${deliveredCompanyGroups.length} entreprise(s) · ${visibleDeliveredCylinderOrders.length} livrée(s)`}
                      </span>
                    </div>
                  )}

                  <div className="grid grid-cols-1 gap-4">
                    {deliveredCompanyGroups.map((group) => (
                      <article
                        key={`delivered-cyl-${group.company_id}`}
                        className={`rounded-2xl border bg-[#121216] p-5 sm:p-6 space-y-4 ${
                          group.unpaidCount > 0 ? 'border-amber-500/40' : 'border-zinc-800'
                        }`}
                      >
                        {/* Unified Company Header */}
                        <div className="flex flex-col md:flex-row md:items-start justify-between gap-4 border-b border-zinc-800 pb-4">
                          <div className="space-y-1.5 min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <Building2 className="h-4 w-4 text-red-500 shrink-0" />
                              <h3 className="text-base sm:text-lg font-bold text-white truncate">
                                <BidiText text={group.company_name} />
                              </h3>
                              <span className="inline-flex items-center gap-1 rounded-md border border-emerald-500/35 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-semibold text-emerald-300">
                                <PackageCheck className="h-3 w-3 shrink-0" />
                                <span>
                                  {isAr
                                    ? group.orders.length === 1
                                      ? 'عملية بيع مُسلّمة'
                                      : `${group.orders.length} عمليات بيع مُسلّمة`
                                    : `${group.orders.length} vente(s) livrée(s)`}
                                </span>
                              </span>
                              {group.unpaidCount > 0 ? (
                                <span className="inline-flex items-center rounded-md border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[11px] font-semibold text-amber-300">
                                  {isAr
                                    ? `${group.unpaidCount} غير مدفوعة`
                                    : `${group.unpaidCount} impayée(s)`}
                                </span>
                              ) : (
                                <span className="inline-flex items-center rounded-md border border-emerald-500/35 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-semibold text-emerald-300">
                                  {isAr ? 'جميع العمليات مدفوعة' : 'Toutes payées'}
                                </span>
                              )}
                            </div>

                            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-zinc-400">
                              <span>
                                {group.company_type === 'public'
                                  ? t.companyTypePublic
                                  : t.companyTypePrivate}
                              </span>
                              <span aria-hidden="true">·</span>
                              <span>{getWilayaName(group.wilaya_code)}</span>
                              <span aria-hidden="true">·</span>
                              <BidiText text={group.company_address} />
                              {group.company_manager && (
                                <>
                                  <span aria-hidden="true">·</span>
                                  <span>
                                    {isAr ? 'المسؤول:' : 'Resp. :'} <BidiText text={group.company_manager} />
                                  </span>
                                </>
                              )}
                            </div>
                          </div>

                          {/* Phone + Aggregated Company Delivered Total */}
                          <div className="flex flex-wrap sm:flex-nowrap items-center gap-3 shrink-0">
                            <a
                              href={`tel:${group.company_phone}`}
                              className="md:hidden inline-flex items-center gap-2 rounded-xl border border-emerald-600/50 bg-emerald-600/15 px-3.5 py-2 text-xs font-semibold text-emerald-300 hover:bg-emerald-600 hover:text-white transition-colors min-h-[40px] whitespace-nowrap"
                            >
                              <Phone className="h-4 w-4 shrink-0" />
                              <span className="font-mono-tabular" dir="ltr">
                                {group.company_phone}
                              </span>
                            </a>

                            <div className="hidden md:inline-flex items-center gap-2 px-2 py-1 text-sm font-medium text-zinc-200 whitespace-nowrap select-text">
                              <Phone className="h-4 w-4 text-zinc-400 shrink-0" />
                              <span className="font-mono-tabular" dir="ltr">
                                {group.company_phone}
                              </span>
                            </div>

                            <div className="text-end">
                              <div className="text-[11px] text-zinc-400">
                                {isAr
                                  ? `الإجمالي (${group.totalQuantity} قارورة)`
                                  : `Total (${group.totalQuantity} ext.)`}
                              </div>
                              <div className="font-mono-tabular text-base sm:text-lg font-bold text-white">
                                {group.totalAmountDzd.toLocaleString()} {t.dzd}
                              </div>
                              {group.unpaidCount > 0 && group.orders.length > 1 && (
                                <div className="text-[11px] font-semibold text-amber-400 font-mono-tabular">
                                  {isAr ? 'المتبقي غير مدفوع:' : 'Reste impayé :'}{' '}
                                  {group.unpaidAmountDzd.toLocaleString()} {t.dzd}
                                </div>
                              )}
                            </div>
                          </div>
                        </div>

                        {/* Confidential Admin Internal Note (Displayed Once for the Company) */}
                        {group.company_admin_notes && (
                          <div className="rounded-xl border border-amber-800/60 bg-amber-950/30 px-3.5 py-2.5 space-y-1">
                            <div className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-amber-300">
                              <Lock className="h-3.5 w-3.5 shrink-0" />
                              <span>
                                {isAr
                                  ? 'ملاحظة سرّية عن المؤسسة (للإدارة فقط)'
                                  : 'Note secrète sur l’entreprise (Admin)'}
                              </span>
                            </div>
                            <p className="text-xs text-zinc-200 whitespace-pre-wrap break-words leading-relaxed">
                              <BidiText text={group.company_admin_notes} multiline />
                            </p>
                          </div>
                        )}

                        {/* Stacked Individual Delivered Sales Operations (Independent Payment Control per Order) */}
                        <div className="space-y-3">
                          {group.orders.map((order, orderIndex) => {
                            const isBusy = busyOrderId === order.id;
                            const isPaid = order.payment_status === 'paid';
                            const opNumber = group.orders.length - orderIndex;

                            return (
                              <div
                                key={order.id}
                                className={`rounded-xl border p-4 space-y-3 ${
                                  isPaid
                                    ? 'border-zinc-800/90 bg-zinc-950/65'
                                    : 'border-amber-500/35 bg-zinc-950/90'
                                }`}
                              >
                                {/* Operation Top Meta Bar */}
                                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-800/80 pb-3">
                                  <div className="flex flex-wrap items-center gap-2 text-xs">
                                    {group.orders.length > 1 && (
                                      <span className="inline-flex items-center rounded-md border border-zinc-700 bg-zinc-900 px-2 py-0.5 text-[11px] font-bold text-zinc-200">
                                        {isAr ? `عملية #${opNumber}` : `Vente #${opNumber}`}
                                      </span>
                                    )}
                                    <span className="font-mono-tabular font-bold text-white text-sm">
                                      {order.serial_number}
                                    </span>
                                    <span aria-hidden="true" className="text-zinc-600">
                                      ·
                                    </span>
                                    <span className="inline-flex items-center gap-1 font-semibold text-emerald-400">
                                      <PackageCheck className="h-3.5 w-3.5 shrink-0" />
                                      <span>{isAr ? 'تم التسليم' : 'Livrée'}</span>
                                    </span>
                                    <span className="font-mono-tabular text-zinc-400">
                                      ({formatDateDmy(order.delivered_at || order.created_at)})
                                    </span>
                                    {order.delivery_worker_name && (
                                      <>
                                        <span aria-hidden="true" className="text-zinc-600">
                                          ·
                                        </span>
                                        <span className="inline-flex items-center gap-1 text-zinc-300">
                                          <HardHat className="h-3.5 w-3.5 text-amber-400 shrink-0" />
                                          <BidiText text={order.delivery_worker_name} />
                                        </span>
                                      </>
                                    )}
                                  </div>

                                  <div className="flex flex-wrap items-center gap-3">
                                    <PaymentStatusText status={order.payment_status} lang={lang} />
                                    <span className="font-mono-tabular text-sm sm:text-base font-bold text-white">
                                      {order.total_amount_dzd.toLocaleString()} {t.dzd}
                                    </span>
                                  </div>
                                </div>

                                {/* Compact Items Breakdown */}
                                <div className="overflow-x-auto">
                                  <table className="w-full min-w-[400px] text-start text-xs">
                                    <thead>
                                      <tr className="border-b border-zinc-800/70 text-zinc-400">
                                        <th className="py-1.5 px-2 text-start font-medium">
                                          {isAr ? 'نوع القارورة' : 'Type'}
                                        </th>
                                        <th className="py-1.5 px-2 text-start font-medium">
                                          {isAr ? 'الكمية' : 'Qté'}
                                        </th>
                                        <th className="py-1.5 px-2 text-start font-medium">
                                          {isAr ? 'سعر الوحدة' : 'Prix unit.'}
                                        </th>
                                        <th className="py-1.5 px-2 text-end font-medium">
                                          {isAr ? 'المجموع' : 'Sous-total'}
                                        </th>
                                      </tr>
                                    </thead>
                                    <tbody className="divide-y divide-zinc-800/50">
                                      {order.items.map((item) => (
                                        <tr key={item.id}>
                                          <td className="py-2 px-2 font-semibold text-white">
                                            <BidiText text={item.cylinder_name} />
                                          </td>
                                          <td className="py-2 px-2 font-mono-tabular text-zinc-200">
                                            {item.quantity}
                                          </td>
                                          <td className="py-2 px-2 font-mono-tabular text-zinc-300">
                                            {item.unit_price_dzd.toLocaleString()} {t.dzd}
                                          </td>
                                          <td className="py-2 px-2 text-end font-mono-tabular font-semibold text-white">
                                            {item.line_total_dzd.toLocaleString()} {t.dzd}
                                          </td>
                                        </tr>
                                      ))}
                                    </tbody>
                                  </table>
                                </div>

                                {order.notes && (
                                  <div className="text-xs text-zinc-400">
                                    <span className="font-semibold text-zinc-300">
                                      {isAr ? 'ملاحظات:' : 'Notes :'}
                                    </span>{' '}
                                    <BidiText text={order.notes} />
                                  </div>
                                )}

                                {/* Independent Per-Operation Payment & Secondary Controls */}
                                <div className="flex flex-wrap items-center justify-between gap-2.5 pt-2 border-t border-zinc-800/70">
                                  <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-400">
                                    <span className="font-mono-tabular">
                                      {isAr ? 'الكمية:' : 'Qté :'} {order.total_quantity}{' '}
                                      {isAr ? 'قارورة' : 'ext.'}
                                    </span>
                                    {isPaid && order.payment_confirmed_at && (
                                      <>
                                        <span aria-hidden="true" className="text-zinc-600">
                                          ·
                                        </span>
                                        <span className="text-emerald-400 font-mono-tabular">
                                          {isAr ? 'تأكيد الدفع:' : 'Payée le :'}{' '}
                                          {formatDateDmy(order.payment_confirmed_at)}
                                        </span>
                                      </>
                                    )}
                                  </div>

                                  <div className="flex flex-wrap items-center gap-2">
                                    {/* Independent Payment Controls for THIS Operation */}
                                    {!isPaid ? (
                                      order.invoice?.status === 'sent' ? (
                                        <button
                                          type="button"
                                          disabled={isBusy}
                                          onClick={() => setConfirmCollectOrder(order)}
                                          className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-40 transition-colors min-h-[38px] whitespace-nowrap"
                                        >
                                          <DollarSign className="h-3.5 w-3.5 shrink-0" />
                                          <span>{isAr ? 'تأكيد الدفع' : 'Confirmer paiement'}</span>
                                        </button>
                                      ) : (
                                          <button
                                            type="button"
                                            disabled
                                            title={
                                              isAr
                                                ? 'لا يمكن تأكيد الدفع قبل إنشاء الفاتورة الرسمية وإرسالها للمؤسسة'
                                                : 'Envoyez d’abord la facture officielle avant de confirmer le paiement'
                                            }
                                            className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-800 bg-zinc-900/50 px-3.5 py-2 text-xs font-medium text-zinc-500 cursor-not-allowed min-h-[38px] whitespace-nowrap"
                                          >
                                            <Lock className="h-3.5 w-3.5 shrink-0" />
                                            <span>
                                              {isAr
                                                ? 'تأكيد الدفع (أرسل الفاتورة أولاً)'
                                                : 'Paiement (envoyez facture)'}
                                            </span>
                                          </button>
                                      )
                                    ) : (
                                      <button
                                        type="button"
                                        disabled={isBusy}
                                        onClick={() => {
                                          setRevertPaymentModalOrder(order);
                                          setRevertPaymentReason('');
                                          setRevertPaymentError(null);
                                        }}
                                        className="inline-flex items-center gap-1.5 rounded-xl border border-amber-500/50 bg-amber-500/10 px-3.5 py-2 text-xs font-semibold text-amber-300 hover:bg-amber-600 hover:text-white transition-colors min-h-[38px] whitespace-nowrap"
                                      >
                                        <RotateCcw className="h-3.5 w-3.5 shrink-0" />
                                        <span>{isAr ? 'إلغاء الدفع' : 'Annuler paiement'}</span>
                                      </button>
                                    )}

                                    {/* Delivery Undo (Only when unpaid) */}
                                    {!isPaid ? (
                                      <button
                                        type="button"
                                        disabled={isBusy}
                                        onClick={() => handleUpdateDelivery(order, 'preparing')}
                                        className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-700 bg-zinc-900 px-3 py-2 text-xs font-medium text-zinc-300 hover:border-amber-500/60 hover:text-white transition-colors min-h-[38px] whitespace-nowrap"
                                      >
                                        <RotateCcw className="h-3.5 w-3.5 text-amber-400 shrink-0" />
                                        <span>{isAr ? 'إلغاء التسليم' : 'Annuler livraison'}</span>
                                      </button>
                                    ) : (
                                      <span
                                        title={
                                          isAr
                                            ? 'لا يمكن إلغاء التسليم لطلبية مدفوعة — ألغِ الدفع أولاً'
                                            : 'Annulez d’abord le paiement pour modifier la livraison'
                                        }
                                        className="inline-flex items-center gap-1 rounded-xl border border-zinc-800 bg-zinc-900/50 px-3 py-2 text-xs font-medium text-zinc-500 min-h-[38px] whitespace-nowrap"
                                      >
                                        <Lock className="h-3.5 w-3.5 shrink-0" />
                                        <span>{isAr ? 'مقفل' : 'Verrouillée'}</span>
                                      </span>
                                    )}

                                    {/* Official Sale Invoice Button (Always available after delivery, even if already paid) */}
                                    <button
                                      type="button"
                                      onClick={() => setActiveInvoiceOrder(order)}
                                      className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-semibold min-h-[38px] whitespace-nowrap transition-colors ${
                                        order.invoice?.status === 'sent'
                                          ? 'border-emerald-600/60 bg-emerald-600/15 text-emerald-300 hover:bg-emerald-600/25'
                                          : order.invoice
                                          ? 'border-red-600/60 bg-red-600/15 text-red-300 hover:bg-red-600/25'
                                          : 'border-zinc-700 bg-zinc-900 text-white hover:border-red-600 hover:bg-zinc-800'
                                      }`}
                                    >
                                      {order.invoice?.status === 'sent' ? (
                                        <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
                                      ) : (
                                        <Receipt className="h-3.5 w-3.5 text-red-500 shrink-0" />
                                      )}
                                      <span>
                                        {order.invoice?.status === 'sent'
                                          ? isAr
                                            ? 'الفاتورة (مرسلة)'
                                            : 'Facture (envoyée)'
                                          : order.invoice
                                          ? isAr
                                            ? 'الفاتورة (مسودة)'
                                            : 'Facture (brouillon)'
                                          : isAr
                                          ? 'الفاتورة'
                                          : 'Facture'}
                                      </span>
                                    </button>

                                    {/* Audit Log */}
                                    {order.logs && order.logs.length > 0 && (
                                      <button
                                        type="button"
                                        onClick={() => setLogsModalOrder(order)}
                                        className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-800 bg-zinc-900 px-3 py-2 text-xs font-semibold text-zinc-300 hover:border-zinc-600 hover:text-white min-h-[38px] whitespace-nowrap"
                                      >
                                        <History className="h-3.5 w-3.5 text-zinc-400 shrink-0" />
                                        <span>
                                          {isAr
                                            ? `السجل (${order.logs.length})`
                                            : `Journal (${order.logs.length})`}
                                        </span>
                                      </button>
                                    )}

                                    {/* Delete (Blocked while paid) */}
                                    <button
                                      type="button"
                                      disabled={isBusy || isPaid}
                                      title={
                                        isPaid
                                          ? isAr
                                            ? 'لا يمكن حذف طلبية مدفوعة — ألغِ الدفع أولاً'
                                            : 'Impossible de supprimer une commande payée'
                                          : undefined
                                      }
                                      onClick={() => {
                                        setDeleteModalOrder(order);
                                        setDeleteCodeInput('');
                                        setDeleteError(null);
                                      }}
                                      className="inline-flex items-center gap-1.5 rounded-xl border border-red-600/40 bg-red-600/10 px-3 py-2 text-xs font-semibold text-red-400 hover:bg-red-600 hover:text-white disabled:opacity-40 disabled:cursor-not-allowed min-h-[38px] whitespace-nowrap"
                                    >
                                      {isPaid ? (
                                        <Lock className="h-3.5 w-3.5 shrink-0" />
                                      ) : (
                                        <Trash2 className="h-3.5 w-3.5 shrink-0" />
                                      )}
                                      <span>{isAr ? 'حذف' : 'Supprimer'}</span>
                                    </button>
                                  </div>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </article>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* =================================================================== */}
      {/* SUB-TAB 2: CATALOG AVAILABILITY & PRICING MANAGER                   */}
      {/* =================================================================== */}
      {subTab === 'catalog' && (
        <div className="space-y-4">
          {catalogFeedback && (
            <SuccessNoticeBanner
              message={catalogFeedback.text}
              noticeKey={catalogFeedback.tick}
              closeLabel={isAr ? 'إغلاق' : 'Fermer'}
              onDismiss={() => setCatalogFeedback(null)}
            />
          )}

          <section className="rounded-2xl border border-zinc-800 bg-[#121216] p-5 sm:p-6 space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-zinc-800 pb-4">
            <div className="space-y-1">
              <h3 className="text-base sm:text-lg font-bold text-white">
                {isAr
                  ? 'إدارة أنواع القارورات المتاحة والأسعار'
                  : 'Gestion des modèles disponibles et tarifs'}
              </h3>
            </div>

            <button
              type="button"
              disabled={savingCatalog}
              onClick={handleSaveAllPrices}
              className="inline-flex items-center justify-center gap-2 rounded-xl bg-red-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-red-700 disabled:opacity-40 min-h-[44px] whitespace-nowrap"
            >
              <Save className="h-4 w-4 shrink-0" />
              <span>
                {savingCatalog
                  ? '...'
                  : isAr
                  ? 'حفظ جميع الأسعار'
                  : 'Enregistrer tous les tarifs'}
              </span>
            </button>
          </div>

          <div className="space-y-6">
            {groupedCatalog.map((group) => (
              <div key={group.key} className="space-y-3">
                <h4 className="text-sm font-bold text-zinc-200 border-b border-zinc-800 pb-2">
                  {isAr ? group.titleAr : group.titleFr}
                </h4>

                <div className="divide-y divide-zinc-800/70">
                  {group.items.map((item) => {
                    const isAvail = item.is_available === 1;
                    const draft = priceDrafts[item.code] ?? String(item.price_dzd);
                    const isModified = Number(draft) !== item.price_dzd;

                    return (
                      <div
                        key={item.code}
                        className="py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <BidiText text={item.name} className="font-bold text-sm sm:text-base text-white" />
                          <span aria-hidden="true" className="text-zinc-600">
                            ·
                          </span>
                          <span
                            className={`text-xs font-semibold ${
                              isAvail ? 'text-emerald-400' : 'text-zinc-500'
                            }`}
                          >
                            {isAvail
                              ? isAr
                                ? 'متوفر للطلب'
                                : 'Disponible'
                              : isAr
                              ? 'غير متوفر'
                              : 'Indisponible'}
                          </span>
                          {isModified && (
                            <span className="text-[11px] text-amber-400 font-medium">
                              ({isAr ? 'معدّل — اضغط حفظ' : 'modifié'})
                            </span>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-3 shrink-0">
                          <div className="flex items-center gap-2">
                            <label
                              htmlFor={`price-${item.code}`}
                              className="text-xs text-zinc-400 whitespace-nowrap"
                            >
                              {isAr ? 'السعر:' : 'Prix :'}
                            </label>
                            <input
                              id={`price-${item.code}`}
                              type="number"
                              min={0}
                              step="any"
                              value={draft}
                              onChange={(e) =>
                                setPriceDrafts((prev) => ({
                                  ...prev,
                                  [item.code]: e.target.value,
                                }))
                              }
                              className="w-32 rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm font-mono-tabular font-bold text-white focus:border-red-600 focus:outline-none min-h-[42px]"
                            />
                            <span className="text-xs text-zinc-400">{t.dzd}</span>
                          </div>

                          <button
                            type="button"
                            disabled={togglingCode === item.code}
                            onClick={() => handleToggleCatalogItem(item)}
                            className={`rounded-xl px-3.5 py-2 text-xs font-semibold transition-colors min-h-[42px] min-w-[110px] whitespace-nowrap ${
                              isAvail
                                ? 'border border-emerald-600/50 bg-emerald-600/15 text-emerald-300 hover:bg-zinc-900 hover:text-zinc-200'
                                : 'border border-zinc-700 bg-zinc-900 text-zinc-400 hover:border-emerald-500/60 hover:text-emerald-300'
                            }`}
                          >
                            {togglingCode === item.code
                              ? '...'
                              : isAvail
                              ? isAr
                                ? 'إيقاف التوفر'
                                : 'Rendre indispo.'
                              : isAr
                              ? 'تفعيل التوفر'
                              : 'Rendre dispo.'}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        </section>
        </div>
      )}
      </OrderedStagePanel>

      {/* =================================================================== */}
      {/* MODAL: REJECT PENDING ORDER                                         */}
      {/* =================================================================== */}
      {rejectModalOrder && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4">
          <div className="w-full max-w-md max-h-[90dvh] overflow-y-auto overscroll-contain rounded-2xl border border-zinc-800 bg-[#121216] p-6 shadow-2xl space-y-5">
            <div className="flex items-center justify-between border-b border-zinc-800 pb-3">
              <h3 className="text-base font-bold text-white">
                {isAr ? 'رفض طلبية القارورات' : 'Refuser la commande'}
              </h3>
              <button
                type="button"
                onClick={() => setRejectModalOrder(null)}
                className="p-2 text-zinc-400 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleRejectSubmit} className="space-y-4">
              <p className="text-xs sm:text-sm text-zinc-300">
                {isAr ? (
                  <>
                    هل تريد رفض الطلبية ({rejectModalOrder.serial_number}) الخاصة بمؤسسة «
                    <BidiText text={rejectModalOrder.company_name} />»؟
                  </>
                ) : (
                  <>
                    Refuser la commande ({rejectModalOrder.serial_number}) de «{' '}
                    <BidiText text={rejectModalOrder.company_name} /> » ?
                  </>
                )}
              </p>

              <div>
                <label className="block text-xs font-medium text-zinc-300 mb-1.5">
                  {isAr ? 'سبب الرفض (اختياري)' : 'Motif du refus (optionnel)'}
                </label>
                <textarea
                  rows={3}
                  maxLength={300}
                  dir={resolveSmartInputDir(rejectReason, lang, { multiline: true })}
                  value={rejectReason}
                  onChange={(e) => setRejectReason(e.target.value)}
                  className="w-full rounded-xl border border-zinc-800 bg-zinc-950 p-3 text-sm text-white focus:border-red-600 focus:outline-none"
                />
              </div>

              <div className="flex items-center gap-3 pt-1">
                <button
                  type="button"
                  onClick={() => setRejectModalOrder(null)}
                  className="flex-1 rounded-xl border border-zinc-800 bg-zinc-900 py-2.5 text-sm font-medium text-zinc-300 min-h-[44px]"
                >
                  {t.cancel}
                </button>
                <button
                  type="submit"
                  disabled={busyOrderId === rejectModalOrder.id}
                  className="flex-1 rounded-xl bg-red-600 py-2.5 text-sm font-semibold text-white hover:bg-red-700 disabled:opacity-40 min-h-[44px]"
                >
                  {isAr ? 'تأكيد الرفض' : 'Confirmer le refus'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* =================================================================== */}
      {/* MODAL: DELETE ORDER CONFIRMATION (CODE-VERIFIED -> TRASH)           */}
      {/* =================================================================== */}
      {deleteModalOrder && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4">
          <form
            onSubmit={handleDeleteOrder}
            className="w-full max-w-md max-h-[90dvh] overflow-y-auto overscroll-contain rounded-2xl border border-zinc-800 bg-[#121216] p-6 shadow-2xl space-y-4"
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2.5 text-red-400">
                <AlertTriangle className="h-5 w-5 shrink-0" />
                <h3 className="text-base font-bold text-white">
                  {isAr ? 'تأكيد حذف الطلبية' : 'Confirmer la suppression'}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => {
                  setDeleteModalOrder(null);
                  setDeleteCodeInput('');
                  setDeleteError(null);
                }}
                className="p-1.5 text-zinc-400 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <p className="text-xs sm:text-sm text-zinc-300 leading-relaxed">
              {isAr ? (
                <>
                  سيتم نقل الطلبية ({deleteModalOrder.serial_number}) الخاصة بمؤسسة «
                  <BidiText text={deleteModalOrder.company_name} />» إلى تبويب «البيانات المحذوفة» مع إمكانية استرجاعها لاحقاً.
                </>
              ) : (
                <>
                  La commande ({deleteModalOrder.serial_number}) de «{' '}
                  <BidiText text={deleteModalOrder.company_name} /> » sera déplacée vers la corbeille avec possibilité de restauration.
                </>
              )}
            </p>

            <div>
              <label className="block text-xs font-medium text-zinc-300 mb-1.5">
                {isAr ? 'كود تأكيد الحذف الأمني' : 'Code de confirmation de suppression'}{' '}
                <span className="text-red-500">*</span>
              </label>
              <input
                type="password"
                required
                autoFocus
                value={deleteCodeInput}
                onChange={(e) => {
                  setDeleteCodeInput(e.target.value);
                  if (deleteError) setDeleteError(null);
                }}
                placeholder={isAr ? 'أدخل كود الحذف...' : 'Saisir le code...'}
                className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 py-2.5 text-sm text-white focus:border-red-600 focus:outline-none min-h-[44px]"
              />
            </div>

            {deleteError && (
              <div
                data-notice-scroll="true"
                data-notice-tick={deleteErrorTick}
                role="alert"
                className="rounded-xl border border-red-900/60 bg-red-950/40 px-3 py-2 text-xs text-red-300"
              >
                {deleteError}
              </div>
            )}

            <div className="flex items-center gap-3 pt-1">
              <button
                type="button"
                onClick={() => {
                  setDeleteModalOrder(null);
                  setDeleteCodeInput('');
                  setDeleteError(null);
                }}
                className="flex-1 rounded-xl border border-zinc-800 bg-zinc-900 py-2.5 text-sm font-medium text-zinc-300 min-h-[44px]"
              >
                {t.cancel}
              </button>
              <button
                type="submit"
                disabled={busyOrderId === deleteModalOrder.id || !deleteCodeInput.trim()}
                className="flex-1 rounded-xl bg-red-600 py-2.5 text-sm font-semibold text-white hover:bg-red-700 disabled:opacity-40 min-h-[44px]"
              >
                {busyOrderId === deleteModalOrder.id
                  ? '...'
                  : isAr
                  ? 'نقل للمحذوفات'
                  : 'Supprimer'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* =================================================================== */}
      {/* MODAL: ASSIGN OPTIONAL DELIVERY WORKER                              */}
      {/* =================================================================== */}
      {workerModalOrder && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4">
          <div className="w-full max-w-md max-h-[90dvh] overflow-y-auto overscroll-contain rounded-2xl border border-zinc-800 bg-[#121216] p-6 shadow-2xl space-y-5">
            <div className="flex items-center justify-between border-b border-zinc-800 pb-3">
              <div>
                <h3 className="text-base font-bold text-white">
                  {isAr ? 'اسم العامل المكلف بالتوصيل' : 'Employé chargé de la livraison'}
                </h3>
                <p className="text-xs text-zinc-400">
                  <BidiText text={workerModalOrder.company_name} /> · {workerModalOrder.serial_number}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setWorkerModalOrder(null)}
                className="p-2 text-zinc-400 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleSaveWorker} className="space-y-4">
              {employeeOptions.length > 0 && (
                <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl border border-zinc-800 bg-zinc-950">
                  <button
                    type="button"
                    onClick={() => setWorkerMode('select')}
                    className={`rounded-lg py-2 text-xs font-semibold transition-colors min-h-[38px] ${
                      workerMode === 'select'
                        ? 'bg-red-600 text-white'
                        : 'text-zinc-400 hover:text-white'
                    }`}
                  >
                    {isAr ? 'اختيار من العمال' : 'Liste des employés'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setWorkerMode('custom')}
                    className={`rounded-lg py-2 text-xs font-semibold transition-colors min-h-[38px] ${
                      workerMode === 'custom'
                        ? 'bg-red-600 text-white'
                        : 'text-zinc-400 hover:text-white'
                    }`}
                  >
                    {isAr ? 'كتابة اسم يدوياً' : 'Saisie manuelle'}
                  </button>
                </div>
              )}

              {workerError && (
                <div
                  role="alert"
                  data-notice-scroll="true"
                  data-notice-tick={workerErrorTick}
                  className="rounded-xl border border-red-500/40 bg-red-500/10 p-3 text-xs font-medium text-red-300"
                >
                  {workerError}
                </div>
              )}

              {workerMode === 'select' && employeeOptions.length > 0 ? (
                <div>
                  <label className="block text-xs font-medium text-zinc-300 mb-1.5">
                    {isAr ? 'اختر العامل (اختياري)' : 'Choisir un employé (optionnel)'}
                  </label>
                  <select
                    value={selectedWorkerId}
                    onChange={(e) => setSelectedWorkerId(e.target.value)}
                    className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 py-2.5 text-sm text-white focus:border-red-600 focus:outline-none min-h-[44px]"
                  >
                    <option value="">{isAr ? '— بدون تحديد عامل —' : '— Aucun livreur —'}</option>
                    {employeeOptions.map((emp) => (
                      <option key={emp.id} value={emp.id}>
                        {emp.full_name}
                      </option>
                    ))}
                  </select>
                </div>
              ) : (
                <div className="space-y-2.5">
                  <label className="block text-xs font-medium text-zinc-300">
                    {isAr ? 'اسم سائق خارجي / اسم يدوي' : 'Nom du livreur externe (manuel)'}
                  </label>
                  <input
                    type="text"
                    maxLength={120}
                    dir={resolveSmartInputDir(customWorkerName, lang)}
                    value={customWorkerName}
                    onChange={(e) => setCustomWorkerName(e.target.value)}
                    placeholder={
                      isAr
                        ? 'أدخل اسم السائق (أو اتركه فارغاً للإلغاء)...'
                        : 'Saisir le nom (laisser vide pour retirer)...'
                    }
                    className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 py-2.5 text-sm text-white focus:border-red-600 focus:outline-none min-h-[44px]"
                  />
                  <div className="rounded-xl border border-amber-500/35 bg-amber-500/10 p-3 text-[11px] text-amber-200 leading-relaxed flex items-start gap-2">
                    <AlertTriangle className="h-4 w-4 text-amber-400 shrink-0 mt-0.5" />
                    <span>
                      {isAr
                        ? 'تنبيه مهم: الكتابة اليدوية مخصصة لسائق خارجي فقط ولا تُظهر المهمة في واجهة أي عامل مسجّل. لإرسال المهمة لعامل في المنصة اختر تبويب «اختيار من العمال».'
                        : 'Attention : la saisie manuelle est réservée aux livreurs externes et n’affiche pas la tâche sur l’interface d’un employé. Utilisez « Liste des employés » pour assigner un employé.'}
                    </span>
                  </div>
                  {customWorkerName.trim() &&
                    employeeOptions.some(
                      (emp) =>
                        emp.full_name.trim().toLowerCase() === customWorkerName.trim().toLowerCase()
                    ) && (
                      <div className="rounded-lg border border-sky-500/40 bg-sky-500/10 px-3 py-2 text-[11px] text-sky-200">
                        {isAr
                          ? 'يوجد عامل مسجّل بهذا الاسم في النظام! يُنصح باختياره من قائمة العمال لتصله المهمة وإشعارها.'
                          : 'Un employé enregistré porte ce nom ! Sélectionnez-le depuis la liste pour qu’il reçoive la tâche.'}
                      </div>
                    )}
                </div>
              )}

              <div className="flex items-center gap-3 pt-1">
                <button
                  type="button"
                  onClick={() => setWorkerModalOrder(null)}
                  className="flex-1 rounded-xl border border-zinc-800 bg-zinc-900 py-2.5 text-sm font-medium text-zinc-300 min-h-[44px]"
                >
                  {t.cancel}
                </button>
                <button
                  type="submit"
                  disabled={savingWorker}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-xl bg-red-600 py-2.5 text-sm font-semibold text-white hover:bg-red-700 disabled:opacity-40 min-h-[44px]"
                >
                  <Check className="h-4 w-4" />
                  <span>{savingWorker ? '...' : isAr ? 'حفظ الاسم' : 'Enregistrer'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* =================================================================== */}
      {/* MODAL: ADMIN EDIT ORDER (TYPES, QUANTITIES, PRICES)                 */}
      {/* =================================================================== */}
      {editModalOrder && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4">
          <div className="w-full max-w-2xl rounded-2xl border border-zinc-800 bg-[#121216] p-6 shadow-2xl space-y-5 max-h-[90dvh] overflow-y-auto overscroll-contain">
            <div className="flex items-center justify-between border-b border-zinc-800 pb-4">
              <div>
                <h3 className="text-base font-bold text-white">
                  {isAr ? 'تعديل الطلبية (الأنواع، الكميات والأسعار)' : 'Modifier la commande'}
                </h3>
                <p className="text-xs text-zinc-400">
                  <BidiText text={editModalOrder.company_name} /> ·{' '}
                  <span className="font-mono-tabular">{editModalOrder.serial_number}</span>
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditModalOrder(null)}
                className="p-2 text-zinc-400 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleSaveEditOrder} noValidate className="space-y-4">
              {editError && (
                <div
                  role="alert"
                  data-notice-scroll="true"
                  data-notice-tick={editErrorTick}
                  className="rounded-xl border border-red-500/40 bg-red-500/10 p-3 text-xs font-medium text-red-300"
                >
                  {editError}
                </div>
              )}
              <div className="space-y-2.5">
                {editLines.map((line, index) => (
                  <div
                    key={line.code}
                    className="rounded-xl border border-zinc-800 bg-zinc-950/60 p-3 grid grid-cols-1 sm:grid-cols-12 gap-3 items-center"
                  >
                    <div className="sm:col-span-4 font-bold text-sm text-white">
                      <BidiText text={line.name} />
                    </div>

                    <div className="sm:col-span-3">
                      <label className="block text-[11px] text-zinc-400 mb-1">
                        {isAr ? 'الكمية' : 'Quantité'}
                      </label>
                      <input
                        type="number"
                        min={1}
                        max={10000}
                        required
                        value={line.quantity}
                        onChange={(e) => {
                          const val = e.target.value;
                          setEditLines((prev) =>
                            prev.map((item, i) => (i === index ? { ...item, quantity: val } : item))
                          );
                        }}
                        className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm font-mono-tabular text-white focus:border-red-600 focus:outline-none min-h-[40px]"
                      />
                    </div>

                    <div className="sm:col-span-4">
                      <label className="block text-[11px] text-zinc-400 mb-1">
                        {isAr ? `سعر الوحدة (${t.dzd})` : `Prix unitaire (${t.dzd})`}
                      </label>
                      <input
                        type="number"
                        min={0}
                        step="any"
                        required
                        value={line.unitPrice}
                        onChange={(e) => {
                          const val = e.target.value;
                          setEditLines((prev) =>
                            prev.map((item, i) =>
                              i === index ? { ...item, unitPrice: val } : item
                            )
                          );
                        }}
                        className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm font-mono-tabular text-white focus:border-red-600 focus:outline-none min-h-[40px]"
                      />
                    </div>

                    <div className="sm:col-span-1 flex justify-end">
                      <button
                        type="button"
                        onClick={() =>
                          setEditLines((prev) => prev.filter((_, i) => i !== index))
                        }
                        aria-label={isAr ? 'إزالة الصنف' : 'Retirer'}
                        className="p-2 text-zinc-400 hover:text-red-400 min-h-[40px] min-w-[40px] flex items-center justify-center"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>

              {/* Add another cylinder type */}
              {availableToAddInEdit.length > 0 && (
                <div className="flex flex-col sm:flex-row gap-2">
                  <select
                    value={addTypeCode}
                    onChange={(e) => setAddTypeCode(e.target.value)}
                    className="flex-1 rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-2.5 text-sm text-white focus:border-red-600 focus:outline-none min-h-[44px]"
                  >
                    <option value="">
                      {isAr ? '— إضافة نوع قارورة آخر —' : '— Ajouter un autre modèle —'}
                    </option>
                    {availableToAddInEdit.map((c) => (
                      <option key={c.code} value={c.code}>
                        {c.name} ({c.price_dzd.toLocaleString()} {t.dzd})
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    disabled={!addTypeCode}
                    onClick={handleAddLineToEdit}
                    className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-zinc-700 bg-zinc-900 px-4 py-2.5 text-xs sm:text-sm font-semibold text-white hover:bg-zinc-800 disabled:opacity-40 min-h-[44px] whitespace-nowrap"
                  >
                    <Plus className="h-4 w-4" />
                    <span>{isAr ? 'إضافة النوع' : 'Ajouter'}</span>
                  </button>
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-zinc-300 mb-1.5">
                  {isAr ? 'ملاحظات إدارية (اختياري)' : 'Notes internes (optionnel)'}
                </label>
                <input
                  type="text"
                  maxLength={500}
                  dir={resolveSmartInputDir(editNotes, lang)}
                  value={editNotes}
                  onChange={(e) => setEditNotes(e.target.value)}
                  className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 py-2.5 text-sm text-white focus:border-red-600 focus:outline-none min-h-[44px]"
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-zinc-800 bg-zinc-950/70 px-4 py-3">
                <div className="text-xs text-zinc-400">
                  {isAr ? 'إجمالي القارورات:' : 'Total unités :'}{' '}
                  <span className="font-mono-tabular font-bold text-white">
                    {editPreviewTotal.totalQty}
                  </span>
                </div>
                <div className="text-sm text-zinc-300">
                  {isAr ? 'المبلغ الإجمالي الجديد:' : 'Nouveau total :'}{' '}
                  <span className="font-mono-tabular text-base font-bold text-emerald-400">
                    {editPreviewTotal.totalDzd.toLocaleString()} {t.dzd}
                  </span>
                </div>
              </div>

              <div className="flex items-center gap-3 pt-1">
                <button
                  type="button"
                  onClick={() => setEditModalOrder(null)}
                  className="flex-1 rounded-xl border border-zinc-800 bg-zinc-900 py-2.5 text-sm font-medium text-zinc-300 min-h-[44px]"
                >
                  {t.cancel}
                </button>
                <button
                  type="submit"
                  disabled={savingEdit || editLines.length === 0}
                  className="flex-1 rounded-xl bg-red-600 py-2.5 text-sm font-semibold text-white hover:bg-red-700 disabled:opacity-40 min-h-[44px]"
                >
                  {savingEdit ? '...' : isAr ? 'حفظ التعديلات' : 'Enregistrer'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* =================================================================== */}
      {/* MODAL: DELIVERY FAILURE / POSTPONEMENT NOTE                         */}
      {/* =================================================================== */}
      {deliveryFailModalOrder && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (deliveryFailNote.trim().length < 3) return;
              handleUpdateDelivery(deliveryFailModalOrder, 'delivery_failed', deliveryFailNote);
            }}
            className="w-full max-w-md max-h-[90dvh] overflow-y-auto overscroll-contain rounded-2xl border border-zinc-800 bg-[#121216] p-6 shadow-2xl space-y-4"
          >
            <div className="flex items-center justify-between border-b border-zinc-800 pb-3">
              <div>
                <h3 className="text-base font-bold text-white">
                  {isAr ? 'تسجيل تعذر أو تأجيل التسليم' : 'Signaler un échec / report de livraison'}
                </h3>
                <p className="text-xs text-zinc-400 font-mono-tabular">
                  {deliveryFailModalOrder.serial_number} · <BidiText text={deliveryFailModalOrder.company_name} />
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDeliveryFailModalOrder(null)}
                className="p-2 text-zinc-400 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div>
              <label className="block text-xs font-medium text-zinc-300 mb-1.5">
                {isAr ? 'سبب تعذر التسليم (إلزامي)' : 'Motif de l’échec / report (obligatoire)'}{' '}
                <span className="text-red-500">*</span>
              </label>
              <textarea
                rows={3}
                required
                minLength={3}
                maxLength={300}
                dir={resolveSmartInputDir(deliveryFailNote, lang, { multiline: true })}
                value={deliveryFailNote}
                onChange={(e) => setDeliveryFailNote(e.target.value)}
                placeholder={
                  isAr
                    ? 'مثال: المقر مغلق، عدم الرد على الهاتف، طلب التأجيل للغد...'
                    : 'Ex : site fermé, injoignable, report demandé...'
                }
                className="w-full rounded-xl border border-zinc-800 bg-zinc-950 p-3 text-sm text-white focus:border-amber-500 focus:outline-none"
              />
            </div>

            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => setDeliveryFailModalOrder(null)}
                className="flex-1 rounded-xl border border-zinc-800 bg-zinc-900 py-2.5 text-sm font-medium text-zinc-300 min-h-[44px]"
              >
                {t.cancel}
              </button>
              <button
                type="submit"
                disabled={
                  busyOrderId === deliveryFailModalOrder.id || deliveryFailNote.trim().length < 3
                }
                className="flex-1 rounded-xl bg-amber-600 py-2.5 text-sm font-semibold text-white hover:bg-amber-700 disabled:opacity-40 min-h-[44px]"
              >
                {isAr ? 'حفظ السبب' : 'Enregistrer'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* =================================================================== */}
      {/* MODAL: CYLINDER ORDER AUDIT LOG                                     */}
      {/* =================================================================== */}
      {logsModalOrder && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4">
          <div className="w-full max-w-lg rounded-2xl border border-zinc-800 bg-[#121216] p-6 shadow-2xl space-y-4 max-h-[85dvh] overflow-y-auto overscroll-contain">
            <div className="flex items-center justify-between border-b border-zinc-800 pb-3">
              <div>
                <h3 className="text-base font-bold text-white flex items-center gap-2">
                  <History className="h-4 w-4 text-red-500" />
                  <span>{isAr ? 'سجل أحداث الطلبية' : 'Journal des opérations'}</span>
                </h3>
                <p className="text-xs text-zinc-400 font-mono-tabular mt-0.5">
                  {logsModalOrder.serial_number} · <BidiText text={logsModalOrder.company_name} />
                </p>
              </div>
              <button
                type="button"
                onClick={() => setLogsModalOrder(null)}
                className="p-2 text-zinc-400 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-2.5">
              {(logsModalOrder.logs ?? []).map((log) => (
                <div
                  key={log.id}
                  className="rounded-xl border border-zinc-800 bg-zinc-950 p-3.5 text-xs space-y-1.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <BidiText text={log.actor_name} className="font-bold text-white" />
                      <span className="rounded bg-zinc-900 border border-zinc-800 px-1.5 py-0.5 text-[10px] text-zinc-400">
                        {log.actor_role === 'admin'
                          ? isAr
                            ? 'الإدارة'
                            : 'Admin'
                          : log.actor_role === 'employee'
                          ? isAr
                            ? 'عامل'
                            : 'Employé'
                          : isAr
                          ? 'المؤسسة'
                          : 'Entreprise'}
                      </span>
                    </div>
                    <span className="font-mono-tabular text-zinc-400">
                      {log.created_date} · {log.created_time}
                    </span>
                  </div>
                  <p className="text-zinc-200 leading-relaxed">
                    <BidiText text={isAr ? log.summary_ar : log.summary_fr} />
                  </p>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
      {/* =================================================================== */}
      {/* MODAL: OFFICIAL NEW CYLINDER SALE INVOICE                           */}
      {/* =================================================================== */}
      {activeInvoiceOrder && (
        <InvoiceModal
          lang={lang}
          orderKind="cylinder_sale"
          orderId={activeInvoiceOrder.id}
          orderSerialNumber={activeInvoiceOrder.serial_number}
          companyName={activeInvoiceOrder.company_name}
          companyPhone={activeInvoiceOrder.company_phone}
          companyEmail={activeInvoiceOrder.company_email || ''}
          initialInvoice={activeInvoiceOrder.invoice ?? null}
          onClose={() => setActiveInvoiceOrder(null)}
          onInvoiceSaved={(savedInvoice) => {
            const targetCid = savedInvoice.cylinder_order_id || activeInvoiceOrder.id;
            setData((prev) =>
              prev
                ? {
                    ...prev,
                    orders: prev.orders.map((o) =>
                      o.id === targetCid ? { ...o, invoice: savedInvoice } : o
                    ),
                  }
                : prev
            );
            setActiveInvoiceOrder((prev) =>
              prev && prev.id === targetCid ? { ...prev, invoice: savedInvoice } : prev
            );
          }}
          onInvoiceSent={(sentInvoice, message) => {
            const targetCid = sentInvoice.cylinder_order_id || activeInvoiceOrder.id;
            setData((prev) =>
              prev
                ? {
                    ...prev,
                    orders: prev.orders.map((o) =>
                      o.id === targetCid ? { ...o, invoice: sentInvoice } : o
                    ),
                  }
                : prev
            );
            setActiveInvoiceOrder(null);
            onNotifyOk(message);
            void refreshAll();
          }}
          onInvoiceSynced={(syncedInvoice) => {
            const targetCid = syncedInvoice.cylinder_order_id || activeInvoiceOrder.id;
            setData((prev) =>
              prev
                ? {
                    ...prev,
                    orders: prev.orders.map((o) =>
                      o.id === targetCid ? { ...o, invoice: syncedInvoice } : o
                    ),
                  }
                : prev
            );
          }}
          onNotifyErr={onNotifyErr}
        />
      )}

      {/* =================================================================== */}
      {/* MODAL: READ-ONLY INVOICE PAYMENT & COLLECTION CONFIRMATION           */}
      {/* =================================================================== */}
      {confirmCollectOrder && confirmCollectOrder.invoice && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4">
          <div className="w-full max-w-md rounded-2xl border border-emerald-500/40 bg-[#121216] p-6 space-y-5 shadow-2xl">
            <div className="flex items-start justify-between gap-3 border-b border-zinc-800 pb-4">
              <div className="space-y-1">
                <div className="flex items-center gap-2 text-sm font-bold text-white">
                  <DollarSign className="h-4 w-4 text-emerald-400 shrink-0" />
                  <span>
                    {isAr
                      ? 'تأكيد الدفع والتحصيل المالي'
                      : 'Confirmation de paiement & encaissement'}
                  </span>
                </div>
                <p className="text-xs text-zinc-400">
                  <BidiText text={confirmCollectOrder.company_name} /> ·{' '}
                  <span className="font-mono-tabular text-zinc-200">
                    {confirmCollectOrder.serial_number}
                  </span>
                </p>
              </div>
              <button
                type="button"
                disabled={confirmCollectBusy}
                onClick={() => setConfirmCollectOrder(null)}
                className="p-1.5 text-zinc-400 hover:text-white disabled:opacity-40"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {confirmCollectError && (
              <div
                role="alert"
                data-notice-scroll="true"
                data-notice-tick={confirmCollectErrorTick}
                className="rounded-xl border border-red-500/40 bg-red-500/10 p-3 text-xs font-medium text-red-300"
              >
                {confirmCollectError}
              </div>
            )}

            <div className="rounded-xl border border-emerald-500/35 bg-emerald-950/20 p-4 space-y-2.5 text-center">
              <div className="inline-flex items-center justify-center gap-1.5 text-xs font-semibold text-emerald-300">
                <Lock className="h-3.5 w-3.5 shrink-0" />
                <span>
                  {isAr
                    ? 'مبلغ الفاتورة الإجمالي (غير قابل للتعديل)'
                    : 'Montant total de la facture (non modifiable)'}
                </span>
              </div>
              <div
                dir="ltr"
                className="font-mono-tabular text-2xl sm:text-3xl font-extrabold text-emerald-400 select-none"
              >
                {formatCentimesFr(confirmCollectOrder.invoice.total_ttc_centimes)} DZD
              </div>
              <div className="text-[11px] text-zinc-400 font-mono-tabular">
                {isAr ? 'فاتورة رقم:' : 'Facture N° :'}{' '}
                <span className="text-zinc-200 font-semibold">
                  {confirmCollectOrder.invoice.invoice_number}
                </span>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2.5 pt-1">
              <button
                type="button"
                disabled={confirmCollectBusy}
                onClick={() => setConfirmCollectOrder(null)}
                className="rounded-xl border border-zinc-700 bg-zinc-900 px-4 py-2.5 text-xs font-semibold text-zinc-300 hover:text-white disabled:opacity-40 min-h-[42px]"
              >
                {t.cancel}
              </button>
              <button
                type="button"
                disabled={confirmCollectBusy}
                onClick={handleConfirmAndCollect}
                className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-5 py-2.5 text-xs sm:text-sm font-bold text-white hover:bg-emerald-700 disabled:opacity-40 transition-colors min-h-[42px] whitespace-nowrap"
              >
                <CheckCircle2 className="h-4 w-4 shrink-0" />
                <span>
                  {confirmCollectBusy
                    ? '...'
                    : isAr
                    ? 'التأكيد والتحصيل'
                    : 'Confirmer et encaisser'}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* =================================================================== */}
      {/* MODAL: REVERT CYLINDER PAYMENT WITH MANDATORY AUDIT REASON          */}
      {/* =================================================================== */}
      {revertPaymentModalOrder && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4">
          <form
            onSubmit={handleRevertPayment}
            className="w-full max-w-md rounded-2xl border border-amber-500/40 bg-[#121216] p-6 space-y-4 shadow-2xl"
          >
            <div className="flex items-start justify-between gap-3 border-b border-zinc-800 pb-3">
              <div>
                <h3 className="text-base font-bold text-white flex items-center gap-2">
                  <RotateCcw className="h-4 w-4 text-amber-400 shrink-0" />
                  <span>
                    {isAr ? 'إلغاء تأكيد الدفع' : 'Annuler la confirmation du paiement'}
                  </span>
                </h3>
                <p className="font-mono-tabular text-xs text-zinc-400 mt-0.5">
                  {revertPaymentModalOrder.serial_number} ·{' '}
                  <BidiText text={revertPaymentModalOrder.company_name} />
                </p>
              </div>
              <button
                type="button"
                disabled={revertPaymentBusy}
                onClick={() => {
                  setRevertPaymentModalOrder(null);
                  setRevertPaymentReason('');
                  setRevertPaymentError(null);
                }}
                className="p-1.5 text-zinc-400 hover:text-white disabled:opacity-40"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {revertPaymentError && (
              <div
                role="alert"
                data-notice-scroll="true"
                data-notice-tick={revertPaymentErrorTick}
                className="rounded-xl border border-red-500/40 bg-red-500/10 p-3 text-xs font-medium text-red-300"
              >
                {revertPaymentError}
              </div>
            )}

            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-amber-300">
                {isAr
                  ? 'سبب إلغاء تأكيد الدفع (إلزامي ويُوثّق في السجل):'
                  : 'Motif d’annulation du paiement (obligatoire, journalisé) :'}
              </label>
              <input
                type="text"
                maxLength={250}
                autoFocus
                dir={resolveSmartInputDir(revertPaymentReason, lang)}
                value={revertPaymentReason}
                onChange={(e) => {
                  setRevertPaymentReason(e.target.value);
                  if (revertPaymentError) setRevertPaymentError(null);
                }}
                placeholder={
                  isAr
                    ? 'مثال: خطأ في المبلغ المسجّل أو تأكيد بالخطأ...'
                    : 'Ex : erreur de montant ou confirmation accidentelle...'
                }
                className="w-full rounded-xl border border-zinc-700 bg-zinc-950 px-3.5 py-2.5 text-xs sm:text-sm text-white focus:border-amber-500 focus:outline-none min-h-[42px]"
              />
            </div>

            <div className="flex items-center justify-end gap-2.5 pt-1">
              <button
                type="button"
                disabled={revertPaymentBusy}
                onClick={() => {
                  setRevertPaymentModalOrder(null);
                  setRevertPaymentReason('');
                  setRevertPaymentError(null);
                }}
                className="rounded-xl border border-zinc-700 bg-zinc-900 px-4 py-2.5 text-xs font-semibold text-zinc-300 hover:text-white disabled:opacity-40 min-h-[42px]"
              >
                {t.cancel}
              </button>
              <button
                type="submit"
                disabled={revertPaymentBusy || revertPaymentReason.trim().length < 3}
                className="rounded-xl bg-amber-600 px-5 py-2.5 text-xs font-bold text-white hover:bg-amber-700 disabled:opacity-40 min-h-[42px]"
              >
                {revertPaymentBusy
                  ? '...'
                  : isAr
                  ? 'تأكيد إلغاء الدفع'
                  : 'Confirmer l’annulation'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* =================================================================== */}
      {/* MODAL: ADMIN CREATE NEW CYLINDER ORDER FOR REGISTERED COMPANY       */}
      {/* =================================================================== */}
      {showCreateModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4">
          <div className="w-full max-w-2xl rounded-2xl border border-zinc-800 bg-[#121216] p-6 shadow-2xl space-y-5 max-h-[90dvh] overflow-y-auto overscroll-contain">
            <div className="flex items-center justify-between border-b border-zinc-800 pb-4">
              <div className="space-y-0.5">
                <h3 className="text-base font-bold text-white flex items-center gap-2">
                  <PackagePlus className="h-4 w-4 text-red-500 shrink-0" />
                  <span>
                    {isAr
                      ? 'إنشاء طلب قارورات جديدة لمؤسسة'
                      : 'Créer une commande d’extincteurs neufs'}
                  </span>
                </h3>
              </div>
              <button
                type="button"
                disabled={createBusy}
                onClick={() => setShowCreateModal(false)}
                className="p-2 text-zinc-400 hover:text-white disabled:opacity-50"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleCreateCylinderOrder} noValidate className="space-y-4">
              {createError && (
                <div
                  role="alert"
                  data-notice-scroll="true"
                  data-notice-tick={createErrorTick}
                  className="rounded-xl border border-red-500/40 bg-red-500/10 p-3 text-xs font-medium text-red-300"
                >
                  {createError}
                </div>
              )}
              {/* Company Select */}
              <div>
                <label className="block text-xs font-medium text-zinc-300 mb-1.5">
                  {t.companyName} <span className="text-red-500">*</span>
                </label>
                <select
                  required
                  value={createCompanyId}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    setCreateCompanyId(nextId);
                    const matched = (data?.companies ?? []).find((c) => c.id === nextId);
                    if (matched && matched.pending_cylinder_orders_count > 0) {
                      setCreateStatus('confirmed');
                    }
                  }}
                  className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 py-2.5 text-sm text-white focus:border-red-600 focus:outline-none min-h-[44px]"
                >
                  <option value="">
                    {isAr ? '— اختر المؤسسة المسجلة —' : '— Choisir l’entreprise —'}
                  </option>
                  {(data?.companies ?? []).map((comp) => (
                    <option key={comp.id} value={comp.id}>
                      {comp.name} ({getWilayaName(comp.wilaya_code)})
                    </option>
                  ))}
                </select>
                {(data?.companies ?? []).length === 0 && (
                  <p className="mt-1.5 text-[11px] text-amber-400">
                    {isAr
                      ? 'لا توجد مؤسسات معتمدة حالياً في المنصة.'
                      : 'Aucune entreprise approuvée disponible pour le moment.'}
                  </p>
                )}
              </div>

              {/* Public Company Unpaid Cylinder Orders Warning */}
              {selectedCreateCompany &&
                selectedCreateCompany.company_type === 'public' &&
                selectedCreateCompany.unpaid_cylinder_orders_count > 0 && (
                  <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-200 flex items-start gap-2">
                    <AlertTriangle className="h-4 w-4 text-amber-400 shrink-0 mt-0.5" />
                    <span>
                      {isAr
                        ? `تنبيه: هذه المؤسسة العمومية لديها ${selectedCreateCompany.unpaid_cylinder_orders_count} طلبية قارورات سابقة غير مدفوعة.`
                        : `Alerte : cet établissement public a ${selectedCreateCompany.unpaid_cylinder_orders_count} commande(s) d’extincteurs impayée(s).`}
                    </span>
                  </div>
                )}

              {/* Initial Status Selector */}
              <div>
                <label className="block text-xs font-medium text-zinc-300 mb-1.5">
                  {isAr ? 'حالة الطلبية عند الإنشاء' : 'Statut initial de la commande'}
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setCreateStatus('confirmed')}
                    className={`rounded-xl border px-3.5 py-2.5 text-start transition-colors min-h-[44px] ${
                      createStatus === 'confirmed'
                        ? 'border-red-500 bg-red-600/15 text-white'
                        : 'border-zinc-800 bg-zinc-950 text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    <div className="text-xs font-bold">
                      {isAr ? 'مؤكدة ومباشرة للتجهيز والتوصيل' : 'Confirmée (prête à livrer)'}
                    </div>
                    <div className="text-[11px] text-zinc-400 mt-0.5">
                      {isAr
                        ? 'تدخل حيز التنفيذ والتوصيل مباشرة.'
                        : 'Passe directement en préparation & livraison.'}
                    </div>
                  </button>
                  <button
                    type="button"
                    disabled={(selectedCreateCompany?.pending_cylinder_orders_count ?? 0) > 0}
                    onClick={() => setCreateStatus('pending')}
                    className={`rounded-xl border px-3.5 py-2.5 text-start transition-colors min-h-[44px] disabled:opacity-45 disabled:cursor-not-allowed ${
                      createStatus === 'pending'
                        ? 'border-amber-500 bg-amber-500/15 text-white'
                        : 'border-zinc-800 bg-zinc-950 text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    <div className="text-xs font-bold">
                      {isAr ? 'بانتظار التأكيد النهائي' : 'En attente de confirmation'}
                    </div>
                    <div className="text-[11px] text-zinc-400 mt-0.5">
                      {(selectedCreateCompany?.pending_cylinder_orders_count ?? 0) > 0
                        ? isAr
                          ? 'توجد لدى هذه المؤسسة طلبية معلقة حالياً.'
                          : 'Une commande est déjà en attente.'
                        : isAr
                        ? 'تبقى للمراجعة قبل بدء التوصيل.'
                        : 'Reste à confirmer avant livraison.'}
                    </div>
                  </button>
                </div>
              </div>

              {/* Cylinder Items List */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <label className="text-xs font-medium text-zinc-300">
                    {isAr ? 'القارورات المطلوبة، الكميات والأسعار' : 'Modèles, quantités et prix'}{' '}
                    <span className="text-red-500">*</span>
                  </label>
                  <span className="text-[11px] text-zinc-500 font-mono-tabular">
                    {createLines.length} / {data?.catalog.length ?? 0}
                  </span>
                </div>

                {createLines.map((line, index) => {
                  const usedByOthers = new Set(
                    createLines.filter((_, i) => i !== index).map((l) => l.code)
                  );
                  const selectableCatalog = sortedCatalog.filter(
                    (c) => !usedByOthers.has(c.code)
                  );
                  const qtyNum = Number(line.quantity);
                  const priceNum = Number(line.unitPrice);
                  const lineTotal =
                    Number.isFinite(qtyNum) && qtyNum > 0 && Number.isFinite(priceNum) && priceNum >= 0
                      ? Math.round(Math.floor(qtyNum) * priceNum * 100) / 100
                      : 0;

                  return (
                    <div
                      key={line.code}
                      className="rounded-xl border border-zinc-800 bg-zinc-950/60 p-3 space-y-2.5"
                    >
                      <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-end">
                        <div className="sm:col-span-5">
                          <label className="block text-[11px] text-zinc-400 mb-1">
                            {isAr ? 'نوع القارورة' : 'Modèle d’extincteur'}
                          </label>
                          <select
                            value={line.code}
                            onChange={(e) => {
                              const nextCode = e.target.value;
                              const matchedModel = sortedCatalog.find(
                                (c) => c.code === nextCode
                              );
                              if (!matchedModel) return;
                              setCreateLines((prev) =>
                                prev.map((item, i) =>
                                  i === index
                                    ? {
                                        ...item,
                                        code: matchedModel.code,
                                        name: matchedModel.name,
                                        unitPrice: String(matchedModel.price_dzd),
                                      }
                                    : item
                                )
                              );
                            }}
                            className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm font-semibold text-white focus:border-red-600 focus:outline-none min-h-[40px]"
                          >
                            {selectableCatalog.map((c) => (
                              <option key={c.code} value={c.code}>
                                {c.name}
                                {c.is_available === 0
                                  ? isAr
                                    ? ' (غير متوفر بالمنصة)'
                                    : ' (indisponible)'
                                  : ''}
                              </option>
                            ))}
                          </select>
                        </div>

                        <div className="sm:col-span-3">
                          <label className="block text-[11px] text-zinc-400 mb-1">
                            {isAr ? 'الكمية' : 'Quantité'}
                          </label>
                          <input
                            type="number"
                            min={1}
                            max={10000}
                            required
                            value={line.quantity}
                            onChange={(e) => {
                              const val = e.target.value;
                              setCreateLines((prev) =>
                                prev.map((item, i) =>
                                  i === index ? { ...item, quantity: val } : item
                                )
                              );
                            }}
                            className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm font-mono-tabular text-white focus:border-red-600 focus:outline-none min-h-[40px]"
                          />
                        </div>

                        <div className="sm:col-span-3">
                          <label className="block text-[11px] text-zinc-400 mb-1">
                            {isAr ? `سعر الوحدة (${t.dzd})` : `Prix unit. (${t.dzd})`}
                          </label>
                          <input
                            type="number"
                            min={0}
                            step="any"
                            required
                            value={line.unitPrice}
                            onChange={(e) => {
                              const val = e.target.value;
                              setCreateLines((prev) =>
                                prev.map((item, i) =>
                                  i === index ? { ...item, unitPrice: val } : item
                                )
                              );
                            }}
                            className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm font-mono-tabular text-white focus:border-red-600 focus:outline-none min-h-[40px]"
                          />
                        </div>

                        <div className="sm:col-span-1 flex justify-end">
                          <button
                            type="button"
                            disabled={createLines.length <= 1}
                            onClick={() =>
                              setCreateLines((prev) => prev.filter((_, i) => i !== index))
                            }
                            aria-label={isAr ? 'إزالة الصنف' : 'Retirer'}
                            className="p-2 text-zinc-400 hover:text-red-400 disabled:opacity-30 min-h-[40px] min-w-[40px] flex items-center justify-center"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </div>
                      </div>

                      <div className="flex items-center justify-end text-[11px] text-zinc-400">
                        <span>
                          {isAr ? 'المجموع الفرعي:' : 'Sous-total :'}{' '}
                          <strong className="font-mono-tabular text-zinc-200">
                            {lineTotal.toLocaleString()} {t.dzd}
                          </strong>
                        </span>
                      </div>
                    </div>
                  );
                })}

                {availableToAddInCreate.length > 0 && (
                  <div className="flex flex-col sm:flex-row gap-2">
                    <select
                      value={createAddTypeCode}
                      onChange={(e) => setCreateAddTypeCode(e.target.value)}
                      className="flex-1 rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-2.5 text-sm text-white focus:border-red-600 focus:outline-none min-h-[44px]"
                    >
                      <option value="">
                        {isAr ? '— إضافة نوع قارورة آخر —' : '— Ajouter un autre modèle —'}
                      </option>
                      {availableToAddInCreate.map((c) => (
                        <option key={c.code} value={c.code}>
                          {c.name} ({c.price_dzd.toLocaleString()} {t.dzd})
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      disabled={!createAddTypeCode}
                      onClick={handleAddLineToCreate}
                      className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-zinc-700 bg-zinc-900 px-4 py-2.5 text-xs sm:text-sm font-semibold text-white hover:bg-zinc-800 disabled:opacity-40 min-h-[44px] whitespace-nowrap"
                    >
                      <Plus className="h-4 w-4" />
                      <span>{isAr ? 'إضافة النوع' : 'Ajouter'}</span>
                    </button>
                  </div>
                )}
              </div>

              {/* Delivery Worker Assignment (Optional) */}
              <div className="space-y-2.5 pt-1 border-t border-zinc-800/80">
                <div className="flex items-center justify-between gap-2">
                  <label className="text-xs font-medium text-zinc-300">
                    {isAr
                      ? 'العامل المكلف بالتوصيل (اختياري)'
                      : 'Livreur assigné (optionnel)'}
                  </label>
                </div>

                {activeEmployees.length > 0 && (
                  <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl border border-zinc-800 bg-zinc-950">
                    <button
                      type="button"
                      onClick={() => setCreateWorkerMode('select')}
                      className={`rounded-lg py-2 text-xs font-semibold transition-colors min-h-[38px] ${
                        createWorkerMode === 'select'
                          ? 'bg-red-600 text-white'
                          : 'text-zinc-400 hover:text-white'
                      }`}
                    >
                      {isAr ? 'اختيار من العمال' : 'Liste des employés'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setCreateWorkerMode('custom')}
                      className={`rounded-lg py-2 text-xs font-semibold transition-colors min-h-[38px] ${
                        createWorkerMode === 'custom'
                          ? 'bg-red-600 text-white'
                          : 'text-zinc-400 hover:text-white'
                      }`}
                    >
                      {isAr ? 'كتابة اسم يدوياً' : 'Saisie manuelle'}
                    </button>
                  </div>
                )}

                {createWorkerMode === 'select' && activeEmployees.length > 0 ? (
                  <select
                    value={createWorkerId}
                    onChange={(e) => setCreateWorkerId(e.target.value)}
                    className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 py-2.5 text-sm text-white focus:border-red-600 focus:outline-none min-h-[44px]"
                  >
                    <option value="">
                      {isAr ? 'إسناد لاحقاً' : 'Assigner plus tard'}
                    </option>
                    {activeEmployees.map((emp) => (
                      <option key={emp.id} value={emp.id}>
                        {emp.full_name}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    type="text"
                    maxLength={120}
                    dir={resolveSmartInputDir(createCustomWorkerName, lang)}
                    value={createCustomWorkerName}
                    onChange={(e) => setCreateCustomWorkerName(e.target.value)}
                    placeholder={
                      isAr
                        ? 'اسم السائق الخارجي (اختياري)...'
                        : 'Nom du livreur externe (optionnel)...'
                    }
                    className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 py-2.5 text-sm text-white focus:border-red-600 focus:outline-none min-h-[44px]"
                  />
                )}
              </div>

              {/* Optional Admin Notes */}
              <div>
                <label className="block text-xs font-medium text-zinc-300 mb-1.5">
                  {isAr ? 'ملاحظات إدارية (اختياري)' : 'Notes administratives (optionnel)'}
                </label>
                <input
                  type="text"
                  maxLength={500}
                  dir={resolveSmartInputDir(createNotes, lang)}
                  value={createNotes}
                  onChange={(e) => setCreateNotes(e.target.value)}
                  placeholder={
                    isAr
                      ? 'أي تفاصيل إضافية حول الطلبية أو التسليم...'
                      : 'Précisions éventuelles sur la commande ou livraison...'
                  }
                  className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 py-2.5 text-sm text-white focus:border-red-600 focus:outline-none min-h-[44px]"
                />
              </div>

              {/* Live Order Total Preview */}
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-zinc-800 bg-zinc-950/70 px-4 py-3">
                <div className="text-xs text-zinc-400">
                  {isAr ? 'إجمالي القارورات:' : 'Total unités :'}{' '}
                  <span className="font-mono-tabular font-bold text-white">
                    {createPreviewTotal.totalQty}
                  </span>
                </div>
                <div className="text-sm text-zinc-300">
                  {isAr ? 'المبلغ الإجمالي:' : 'Total :'}{' '}
                  <span className="font-mono-tabular text-base font-bold text-emerald-400">
                    {createPreviewTotal.totalDzd.toLocaleString()} {t.dzd}
                  </span>
                </div>
              </div>

              <div className="flex items-center gap-3 pt-1">
                <button
                  type="button"
                  disabled={createBusy}
                  onClick={() => setShowCreateModal(false)}
                  className="flex-1 rounded-xl border border-zinc-800 bg-zinc-900 py-2.5 text-sm font-medium text-zinc-300 min-h-[44px] disabled:opacity-50"
                >
                  {t.cancel}
                </button>
                <button
                  type="submit"
                  disabled={createBusy || !createCompanyId || createLines.length === 0}
                  className="flex-1 inline-flex items-center justify-center gap-2 rounded-xl bg-red-600 py-2.5 text-sm font-semibold text-white hover:bg-red-700 disabled:opacity-40 min-h-[44px]"
                >
                  <Plus className="h-4 w-4 shrink-0" />
                  <span>
                    {createBusy
                      ? isAr
                        ? 'جاري إنشاء الطلب...'
                        : 'Création...'
                      : isAr
                      ? 'إنشاء طلب القارورات'
                      : 'Créer la commande'}
                  </span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
