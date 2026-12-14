import {
  AlertTriangle,
  CheckCircle2,
  Edit3,
  Flame,
  History,
  Minus,
  PackageCheck,
  PackagePlus,
  PhoneCall,
  Plus,
  ShieldCheck,
  ShoppingBag,
  Truck,
  X,
} from 'lucide-react';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { translations, type Lang } from '../i18n';
import { apiFetch, getSafeErrorMessage } from '../lib/api';
import { resolveSmartInputDir } from '../lib/bidi';
import { sortCylinderCatalog } from '../lib/extinguisherSort';
import { OrderedStagePanel } from '../lib/stageMotion';
import { BidiText } from './BidiText';
import { BrandLogoMark, BrandWordmark } from './BrandLockup';
import { PaymentStatusText, WorkflowStageRail } from './StatusBadge';

const COMPANY_CYLINDER_MODE_ORDER = ['order', 'history'] as const;

export interface CylinderCatalogItem {
  code: string;
  name: string;
  category: 'poudre' | 'co2' | 'eau';
  price_dzd: number;
  is_available: number;
  sort_order: number;
  updated_at: string;
}

export interface CylinderOrderItem {
  id: string;
  cylinder_order_id: string;
  catalog_code: string;
  cylinder_name: string;
  category: 'poudre' | 'co2' | 'eau';
  quantity: number;
  unit_price_dzd: number;
  line_total_dzd: number;
}

export interface CompanyCylinderOrder {
  id: string;
  serial_number: string;
  status: 'pending' | 'confirmed' | 'rejected';
  payment_status: 'paid' | 'unpaid';
  delivery_status: 'not_delivered' | 'delivered';
  delivery_progress?: 'preparing' | 'out_for_delivery' | 'delivered' | 'delivery_failed';
  delivery_note?: string | null;
  total_amount_dzd: number;
  total_quantity: number;
  confirmed_at: string | null;
  rejected_at: string | null;
  rejection_reason: string | null;
  payment_confirmed_at: string | null;
  delivered_at: string | null;
  created_at: string;
  updated_at: string;
  items: CylinderOrderItem[];
}

interface CompanyCylinderStateResponse {
  serviceEnabled: boolean;
  catalog: CylinderCatalogItem[];
  pendingOrder: CompanyCylinderOrder | null;
  activeInProgressOrder?: CompanyCylinderOrder | null;
  pastOrders: CompanyCylinderOrder[];
}

interface CompanyCylinderOrdersViewProps {
  mode: 'order' | 'history';
  lang: Lang;
  lastSocketTick: number;
  onSwitchToOrder?: () => void;
}

function formatDateShort(iso: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso.slice(0, 10);
  const dz = new Date(dt.getTime() + 60 * 60 * 1000);
  const dd = String(dz.getUTCDate()).padStart(2, '0');
  const mm = String(dz.getUTCMonth() + 1).padStart(2, '0');
  const yyyy = dz.getUTCFullYear();
  return `${dd}/${mm}/${yyyy}`;
}

export const CompanyCylinderOrdersView: React.FC<CompanyCylinderOrdersViewProps> = ({
  mode,
  lang,
  lastSocketTick,
  onSwitchToOrder,
}) => {
  const t = translations[lang];
  const isAr = lang === 'ar';

  const [stateData, setStateData] = useState<CompanyCylinderStateResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [noticeTick, setNoticeTick] = useState(0);
  const [quantities, setQuantities] = useState<Record<string, number>>({});
  const [isEditingPending, setIsEditingPending] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [formError, _setFormError] = useState<string | null>(null);
  const setFormError = useCallback((msg: string | null) => {
    _setFormError(msg);
    if (msg) setNoticeTick((n) => n + 1);
  }, []);
  const [successNotice, _setSuccessNotice] = useState<{
    serialNumber: string;
    message: string;
  } | null>(null);
  const setSuccessNotice = useCallback(
    (val: { serialNumber: string; message: string } | null) => {
      _setSuccessNotice(val);
      if (val) setNoticeTick((n) => n + 1);
    },
    []
  );
  const [showCancelModal, setShowCancelModal] = useState(false);
  const [cancelReason, setCancelReason] = useState('');
  const [cancelling, setCancelling] = useState(false);
  const [cancelError, _setCancelError] = useState<string | null>(null);
  const setCancelError = useCallback((msg: string | null) => {
    _setCancelError(msg);
    if (msg) setNoticeTick((n) => n + 1);
  }, []);

  const successNoticeRef = useRef<HTMLElement | null>(null);
  const scrollAnimRef = useRef<number | null>(null);

  const scrollToSuccessNotice = useCallback(() => {
    const runScroll = () => {
      const targetEl = successNoticeRef.current;
      if (!targetEl) return;

      if (scrollAnimRef.current !== null) {
        window.cancelAnimationFrame(scrollAnimRef.current);
        scrollAnimRef.current = null;
      }

      const startY = window.scrollY;
      const rect = targetEl.getBoundingClientRect();
      const stickyOffset = 140;
      const targetY = Math.max(0, Math.round(startY + rect.top - stickyOffset));
      const delta = targetY - startY;

      if (Math.abs(delta) < 6) {
        return;
      }

      const duration = Math.min(720, Math.max(420, Math.round(Math.abs(delta) * 0.42)));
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
    };
  }, []);

  const loadState = useCallback(async () => {
    try {
      const res = await apiFetch<CompanyCylinderStateResponse>('/api/company/cylinders/state');
      setStateData(res);
      setError(null);
      // If pending order was confirmed/rejected remotely while editing, exit edit mode cleanly
      if (!res.pendingOrder) {
        setIsEditingPending(false);
      }
    } catch (err) {
      setError(
        getSafeErrorMessage(err, lang, 'تعذر تحميل البيانات', 'Erreur de chargement')
      );
    } finally {
      setLoading(false);
    }
  }, [lang]);

  useEffect(() => {
    loadState();
  }, [loadState, lastSocketTick]);

  useEffect(() => {
    setSuccessNotice(null);
    setFormError(null);
    setCancelError(null);
  }, [mode, setSuccessNotice, setFormError, setCancelError]);

  const startEditingPendingOrder = () => {
    if (!stateData?.pendingOrder) return;
    const nextQty: Record<string, number> = {};
    for (const item of stateData.pendingOrder.items) {
      const catalogItem = stateData.catalog.find((c) => c.code === item.catalog_code);
      if (catalogItem && catalogItem.is_available === 1) {
        nextQty[item.catalog_code] = item.quantity;
      }
    }
    setQuantities(nextQty);
    setFormError(null);
    setSuccessNotice(null);
    setIsEditingPending(true);
  };

  const cancelEditingPendingOrder = () => {
    setIsEditingPending(false);
    setQuantities({});
    setFormError(null);
  };

  const setItemQty = (code: string, rawQty: number) => {
    const clean = Number.isFinite(rawQty) ? Math.max(0, Math.min(10_000, Math.floor(rawQty))) : 0;
    setQuantities((prev) => {
      if (clean <= 0) {
        const copy = { ...prev };
        delete copy[code];
        return copy;
      }
      return { ...prev, [code]: clean };
    });
  };

  const catalog = useMemo(
    () => sortCylinderCatalog(stateData?.catalog ?? []),
    [stateData?.catalog]
  );
  const selectedLines = useMemo(() => {
    return catalog
      .filter((c) => c.is_available === 1 && (quantities[c.code] ?? 0) > 0)
      .map((c) => {
        const qty = quantities[c.code] ?? 0;
        const lineTotal = Math.round(qty * c.price_dzd * 100) / 100;
        return { item: c, qty, lineTotal };
      });
  }, [catalog, quantities]);

  const grandTotalQty = useMemo(
    () => selectedLines.reduce((sum, l) => sum + l.qty, 0),
    [selectedLines]
  );
  const grandTotalDzd = useMemo(
    () => Math.round(selectedLines.reduce((sum, l) => sum + l.lineTotal, 0) * 100) / 100,
    [selectedLines]
  );

  const groupedCatalog = useMemo(() => {
    const knownMeta: Record<string, { titleAr: string; titleFr: string }> = {
      poudre: { titleAr: 'قارورات البودرة (Poudre)', titleFr: 'Extincteurs à Poudre' },
      co2: { titleAr: 'قارورات غاز ثاني أكسيد الكربون (CO2)', titleFr: 'Extincteurs CO2' },
      eau: { titleAr: 'قارورات الماء (EAU)', titleFr: 'Extincteurs à Eau (EAU)' },
    };
    const buckets = new Map<string, CylinderCatalogItem[]>();
    for (const key of ['poudre', 'co2', 'eau']) {
      buckets.set(key, []);
    }
    for (const item of catalog) {
      const key = String(item.category || 'other').trim().toLowerCase();
      const existing = buckets.get(key);
      if (existing) existing.push(item);
      else buckets.set(key, [item]);
    }
    const groups: Array<{
      key: string;
      titleAr: string;
      titleFr: string;
      items: CylinderCatalogItem[];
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
  }, [catalog]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    if (selectedLines.length === 0) {
      setFormError(
        isAr
          ? 'يرجى اختيار نوع واحد على الأقل من القارورات وتحديد الكمية المطلوبة.'
          : 'Veuillez sélectionner au moins un type d’extincteur et sa quantité.'
      );
      return;
    }

    const payloadItems = selectedLines.map((l) => ({
      code: l.item.code,
      quantity: l.qty,
    }));

    setSubmitting(true);
    try {
      if (isEditingPending && stateData?.pendingOrder) {
        const res = await apiFetch<{
          order: CompanyCylinderOrder;
          messageAr: string;
          messageFr: string;
        }>(`/api/company/cylinders/orders/${stateData.pendingOrder.id}`, {
          method: 'PUT',
          body: JSON.stringify({ items: payloadItems }),
        });
        setIsEditingPending(false);
        setQuantities({});
        setSuccessNotice({
          serialNumber: res?.order?.serial_number || '—',
          message:
            (isAr ? res?.messageAr : res?.messageFr) ||
            (isAr ? 'تم تحديث الطلبية بنجاح.' : 'Commande mise à jour avec succès.'),
        });
      } else {
        const res = await apiFetch<{
          order?: CompanyCylinderOrder;
          messageAr?: string;
          messageFr?: string;
        }>('/api/company/cylinders/orders', {
          method: 'POST',
          body: JSON.stringify({ items: payloadItems }),
        });
        setQuantities({});
        setSuccessNotice({
          serialNumber: res?.order?.serial_number || '—',
          message:
            (isAr ? res?.messageAr : res?.messageFr) ||
            (isAr ? 'تم إرسال الطلبية بنجاح.' : 'Commande envoyée avec succès.'),
        });
      }
      await loadState();
    } catch (err) {
      setFormError(
        getSafeErrorMessage(err, lang, 'تعذر حفظ الطلبية.', 'Impossible d’enregistrer la commande.')
      );
      await loadState();
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancelPendingOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!stateData?.pendingOrder || cancelling) return;
    setCancelling(true);
    setCancelError(null);
    const serial = stateData.pendingOrder.serial_number;
    try {
      const res = await apiFetch<{ ok: boolean; messageAr: string; messageFr: string }>(
        `/api/company/cylinders/orders/${stateData.pendingOrder.id}/cancel`,
        {
          method: 'POST',
          body: JSON.stringify({ reason: cancelReason.trim() || undefined }),
        }
      );
      setShowCancelModal(false);
      setCancelReason('');
      setIsEditingPending(false);
      setQuantities({});
      setSuccessNotice({
        serialNumber: serial,
        message: isAr ? res.messageAr : res.messageFr,
      });
      await loadState();
    } catch (err) {
      setCancelError(
        getSafeErrorMessage(err, lang, 'تعذر إلغاء الطلبية.', 'Impossible d’annuler la commande.')
      );
      await loadState();
    } finally {
      setCancelling(false);
    }
  };

  if (loading) {
    return (
      <div className="rounded-2xl border border-zinc-800 bg-[#121216] p-10 text-center space-y-4">
        <div dir="ltr" className="inline-flex items-center gap-2.5 h-6" aria-hidden="true">
          <span className="h-2.5 w-2.5 rounded-full bg-red-500 animate-see-dot-1" />
          <span className="h-2.5 w-2.5 rounded-full bg-red-500 animate-see-dot-2" />
          <span className="h-2.5 w-2.5 rounded-full bg-red-500 animate-see-dot-3" />
        </div>
        <p className="text-xs text-zinc-400">
          {isAr ? 'جارٍ تحميل قائمة القارورات الجديدة...' : 'Chargement du catalogue d’extincteurs...'}
        </p>
      </div>
    );
  }

  if (error || !stateData) {
    return (
      <div className="rounded-2xl border border-zinc-800 bg-[#121216] p-8 text-center space-y-4">
        <p data-notice-scroll="true" role="alert" className="text-sm text-red-400">
          {error}
        </p>
        <button
          type="button"
          onClick={() => {
            setLoading(true);
            loadState();
          }}
          className="inline-flex items-center gap-2 rounded-xl border border-zinc-800 bg-zinc-900 px-5 py-2.5 text-sm font-medium text-white hover:border-red-600/60 transition-colors min-h-[44px]"
        >
          <span>{isAr ? 'إعادة المحاولة' : 'Réessayer'}</span>
        </button>
      </div>
    );
  }

  const { serviceEnabled, pendingOrder, pastOrders } = stateData;
  const activeInProgressOrder =
    stateData.activeInProgressOrder ??
    pastOrders.find((o) => o.status === 'confirmed' && o.delivery_status !== 'delivered') ??
    null;

  return (
    <>
    <OrderedStagePanel
      stageKey={mode}
      order={COMPANY_CYLINDER_MODE_ORDER}
      axis="horizontal"
      className="space-y-8"
    >
      {/* DEDICATED HISTORY MODE: سجل طلبيات القارورات */}
      {mode === 'history' ? (
        (() => {
          const allCylinderOrders = pendingOrder ? [pendingOrder, ...pastOrders] : pastOrders;
          return (
            <section className="rounded-2xl border border-zinc-800 bg-[#121216] p-5 sm:p-6 space-y-5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-zinc-800 pb-4">
                <div className="space-y-1">
                  <div className="flex items-center gap-2 text-xs font-semibold text-red-400">
                    <History className="h-4 w-4 shrink-0" />
                    <span>
                      {isAr ? 'أرشيف مبيعات القارورات الجديدة' : 'Archives extincteurs neufs'}
                    </span>
                  </div>
                  <h1 className="font-display text-xl sm:text-2xl font-bold text-white">
                    {isAr ? 'سجل طلبيات القارورات' : 'Historique des commandes d’extincteurs'}
                  </h1>
                  <p className="text-xs text-zinc-400 font-mono-tabular">
                    {isAr
                      ? `إجمالي الطلبيات المسجلة: ${allCylinderOrders.length}`
                      : `Total des commandes enregistrées : ${allCylinderOrders.length}`}
                  </p>
                </div>

                {onSwitchToOrder && !pendingOrder && !activeInProgressOrder && (
                  <button
                    type="button"
                    onClick={onSwitchToOrder}
                    className="inline-flex items-center justify-center gap-2 rounded-xl bg-red-600 px-5 py-2.5 text-xs sm:text-sm font-semibold text-white hover:bg-red-700 transition-colors min-h-[44px] whitespace-nowrap"
                  >
                    <PackagePlus className="h-4 w-4 shrink-0" />
                    <span>
                      {isAr ? 'طلب قارورات جديدة' : 'Commander des extincteurs neufs'}
                    </span>
                  </button>
                )}

                {onSwitchToOrder && !pendingOrder && activeInProgressOrder && (
                  <button
                    type="button"
                    onClick={onSwitchToOrder}
                    className="inline-flex items-center justify-center gap-2 rounded-xl bg-red-600 px-5 py-2.5 text-xs sm:text-sm font-semibold text-white hover:bg-red-700 transition-colors min-h-[44px] whitespace-nowrap"
                  >
                    <Truck className="h-4 w-4 shrink-0" />
                    <span>
                      {isAr ? 'تتبع الطلبية الجارية' : 'Suivre la livraison en cours'}
                    </span>
                  </button>
                )}
              </div>

              {allCylinderOrders.length === 0 ? (
                <div className="py-12 text-center space-y-4">
                  <p className="text-sm font-medium text-zinc-300">
                    {isAr
                      ? 'لا توجد أي طلبيات قارورات جديدة مسجلة لمؤسستكم حتى الآن.'
                      : 'Aucune commande d’extincteurs neufs enregistrée pour le moment.'}
                  </p>
                  <p className="text-xs text-zinc-500">
                    {isAr
                      ? 'عند إرسال أول طلبية قارورات جديدة، سيظهر سجلها الكامل وحالة التسليم والدفع هنا.'
                      : 'Vos commandes d’extincteurs neufs ainsi que leur statut de livraison et de paiement apparaîtront ici.'}
                  </p>
                </div>
              ) : (
                <div className="space-y-4">
                  {allCylinderOrders.map((order) => {
                    const isPending = order.status === 'pending';
                    const isConfirmed = order.status === 'confirmed';
                    const isDelivered = order.delivery_status === 'delivered';
                    return (
                      <div
                        key={order.id}
                        className={`rounded-xl border p-4 sm:p-5 space-y-4 ${
                          isPending
                            ? 'border-amber-500/40 bg-zinc-950/70'
                            : 'border-zinc-800 bg-zinc-950/60'
                        }`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-800/80 pb-3">
                          <div className="flex flex-wrap items-center gap-2.5 text-xs">
                            <span className="font-mono-tabular text-sm sm:text-base font-bold text-white">
                              {order.serial_number}
                            </span>
                            <span aria-hidden="true" className="text-zinc-600">
                              ·
                            </span>
                            <span
                              className={`font-semibold ${
                                isPending
                                  ? 'text-amber-400'
                                  : isConfirmed
                                  ? 'text-emerald-400'
                                  : 'text-red-400'
                              }`}
                            >
                              {isPending
                                ? isAr
                                  ? 'بانتظار تأكيد الإدارة'
                                  : 'En attente de confirmation'
                                : isConfirmed
                                ? isAr
                                  ? 'طلبية مؤكدة'
                                  : 'Confirmée'
                                : isAr
                                ? 'طلبية مرفوضة'
                                : 'Refusée'}
                            </span>
                            {isConfirmed && (
                              <>
                                <span aria-hidden="true" className="text-zinc-600">
                                  ·
                                </span>
                                {isDelivered ? (
                                  <span className="inline-flex items-center gap-1 font-semibold text-emerald-400">
                                    <PackageCheck className="h-3.5 w-3.5 shrink-0" />
                                    <span>{isAr ? 'تم التسليم' : 'Livrée'}</span>
                                    {order.delivered_at && (
                                      <span className="font-mono-tabular font-normal text-zinc-400">
                                        ({formatDateShort(order.delivered_at)})
                                      </span>
                                    )}
                                  </span>
                                ) : order.delivery_progress === 'out_for_delivery' ? (
                                  <span className="inline-flex items-center gap-1 font-semibold text-sky-400">
                                    <Truck className="h-3.5 w-3.5 shrink-0" />
                                    <span>{isAr ? 'جاري التوصيل' : 'En cours de livraison'}</span>
                                  </span>
                                ) : order.delivery_progress === 'delivery_failed' ? (
                                  <span className="inline-flex items-center gap-1 font-semibold text-red-400">
                                    <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                                    <span>{isAr ? 'تم تأجيل التوصيل' : 'Livraison reportée'}</span>
                                  </span>
                                ) : (
                                  <span className="font-semibold text-amber-400">
                                    {isAr ? 'قيد التجهيز' : 'En préparation'}
                                  </span>
                                )}
                              </>
                            )}
                            <span aria-hidden="true" className="text-zinc-600">
                              ·
                            </span>
                            <span className="font-mono-tabular text-zinc-400">
                              {formatDateShort(order.created_at)}
                            </span>
                          </div>

                          <div className="flex flex-wrap items-center gap-3 text-xs">
                            {isConfirmed && (
                              <PaymentStatusText status={order.payment_status} lang={lang} />
                            )}
                            <span className="font-mono-tabular text-sm sm:text-base font-bold text-white">
                              {order.total_amount_dzd.toLocaleString()} {t.dzd}
                            </span>
                          </div>
                        </div>

                        <div className="overflow-x-auto">
                          <table className="w-full min-w-[420px] text-start text-xs sm:text-sm">
                            <thead>
                              <tr className="border-b border-zinc-800/70 text-zinc-400">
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

                        <div className="flex flex-wrap items-center justify-between gap-3 text-xs pt-1">
                          <span className="text-zinc-400 font-mono-tabular">
                            {isAr ? 'العدد الإجمالي:' : 'Total unités :'} {order.total_quantity}{' '}
                            {isAr ? 'قارورة' : 'ext.'}
                          </span>

                          {isPending && serviceEnabled && onSwitchToOrder && (
                            <button
                              type="button"
                              onClick={onSwitchToOrder}
                              className="inline-flex items-center gap-1.5 font-semibold text-red-400 hover:text-red-300"
                            >
                              <Edit3 className="h-3.5 w-3.5" />
                              <span>
                                {isAr ? 'تعديل الطلبية قبل التأكيد' : 'Modifier avant confirmation'}
                              </span>
                            </button>
                          )}

                          {isConfirmed &&
                            order.delivery_progress === 'delivery_failed' &&
                            order.delivery_note && (
                              <span className="text-amber-300">
                                {isAr ? 'ملاحظة التوصيل:' : 'Note livraison :'}{' '}
                                <BidiText text={order.delivery_note} />
                              </span>
                            )}

                          {order.status === 'rejected' && order.rejection_reason && (
                            <span className="text-red-400">
                              {isAr ? 'ملاحظة الإدارة:' : 'Note :'}{' '}
                              <BidiText text={order.rejection_reason} />
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          );
        })()
      ) : activeInProgressOrder && !pendingOrder ? (
        (() => {
          const progress = activeInProgressOrder.delivery_progress || 'preparing';
          const isOut = progress === 'out_for_delivery';
          const isFailed = progress === 'delivery_failed';
          const steps = [
            {
              key: 'confirmed',
              labelAr: 'تم تأكيد الطلبية',
              labelFr: 'Commande confirmée',
              done: true,
              active: false,
            },
            {
              key: 'preparing',
              labelAr: 'قيد التجهيز',
              labelFr: 'En préparation',
              done: isOut || isFailed,
              active: progress === 'preparing',
            },
            {
              key: 'out_for_delivery',
              labelAr: isFailed ? 'تم تأجيل التوصيل' : 'جاري التوصيل',
              labelFr: isFailed ? 'Livraison reportée' : 'En cours de livraison',
              done: false,
              active: isOut || isFailed,
              warn: isFailed,
            },
            {
              key: 'delivered',
              labelAr: 'تم التسليم',
              labelFr: 'Livrée',
              done: false,
              active: false,
            },
          ];

          return (
            <section className="rounded-2xl border border-zinc-800 bg-[#121216] p-5 sm:p-6 space-y-6">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-zinc-800 pb-4">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2 text-xs font-semibold text-sky-400">
                    <Truck className="h-4 w-4 shrink-0" />
                    <span>
                      {isAr ? 'تتبع طلبية القارورات الجارية' : 'Suivi de livraison en cours'}
                    </span>
                    <span aria-hidden="true" className="text-zinc-600">·</span>
                    <span className="font-mono-tabular text-zinc-400 font-normal">
                      {formatDateShort(activeInProgressOrder.created_at)}
                    </span>
                  </div>
                  <h1 className="font-mono-tabular text-xl sm:text-2xl font-bold text-white">
                    {activeInProgressOrder.serial_number}
                  </h1>
                </div>

                <div className="flex flex-wrap items-center gap-3 text-xs">
                  <PaymentStatusText status={activeInProgressOrder.payment_status} lang={lang} />
                  <span className="font-mono-tabular text-base sm:text-lg font-bold text-white">
                    {activeInProgressOrder.total_amount_dzd.toLocaleString()} {t.dzd}
                  </span>
                </div>
              </div>

              <div className="rounded-xl border border-amber-500/40 bg-zinc-950 p-4 flex items-start gap-3">
                <Truck className="h-5 w-5 text-amber-400 shrink-0 mt-0.5" />
                <p className="text-xs sm:text-sm text-zinc-200 leading-relaxed">
                  {isAr
                    ? 'لديكم حالياً دفعة قارورات مؤكدة قيد التجهيز والتوصيل. لا يمكن طلب قارورات جديدة أخرى إلا بعد تسليم هذه الدفعة بالكامل، ويمكنكم خلال هذه المرحلة متابعة حالة التوصيل مباشرة أدناه.'
                    : 'Une commande confirmée est actuellement en cours de préparation ou de livraison. Vous pourrez passer une nouvelle commande dès la livraison complète de ce lot.'}
                </p>
              </div>

              {/* 4-Stage Delivery Tracking Stepper */}
              <div className="rounded-xl border border-zinc-800 bg-zinc-950/75 p-4">
                <WorkflowStageRail
                  lang={lang}
                  steps={steps.map((st) => ({
                    id: st.key,
                    labelAr: st.labelAr,
                    labelFr: st.labelFr,
                    state: st.warn
                      ? 'warning'
                      : st.active
                      ? 'active'
                      : st.done
                      ? 'completed'
                      : 'pending',
                  }))}
                />
              </div>

              {isFailed && activeInProgressOrder.delivery_note && (
                <div className="rounded-xl border border-red-500/40 bg-zinc-950 p-4 flex items-start gap-2.5 text-xs sm:text-sm text-amber-300">
                  <AlertTriangle className="h-4 w-4 text-red-400 shrink-0 mt-0.5" />
                  <div>
                    <span className="font-bold text-red-400">
                      {isAr ? 'ملاحظة التوصيل: ' : 'Note de livraison : '}
                    </span>
                    <span>
                      <BidiText text={activeInProgressOrder.delivery_note} />
                    </span>
                  </div>
                </div>
              )}

              {/* Order Items Table */}
              <div className="overflow-x-auto rounded-xl border border-zinc-800 bg-zinc-950 p-3 sm:p-4">
                <table className="w-full min-w-[440px] text-start text-xs sm:text-sm">
                  <thead>
                    <tr className="border-b border-zinc-800 text-zinc-400">
                      <th className="py-2.5 px-2 text-start font-medium">
                        {isAr ? 'نوع القارورة' : 'Type d’extincteur'}
                      </th>
                      <th className="py-2.5 px-2 text-start font-medium">
                        {isAr ? 'الكمية' : 'Quantité'}
                      </th>
                      <th className="py-2.5 px-2 text-start font-medium">
                        {isAr ? 'سعر الوحدة' : 'Prix unitaire'}
                      </th>
                      <th className="py-2.5 px-2 text-end font-medium">
                        {isAr ? 'المجموع' : 'Sous-total'}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-800/70">
                    {activeInProgressOrder.items.map((item) => (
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

              <div className="flex flex-wrap items-center justify-between gap-4 border-t border-zinc-800 pt-4 text-xs sm:text-sm">
                <div className="text-zinc-400">
                  {isAr ? 'إجمالي عدد القارورات:' : 'Total unités :'}{' '}
                  <span className="font-mono-tabular font-bold text-white">
                    {activeInProgressOrder.total_quantity}
                  </span>
                </div>
                <div className="text-zinc-300">
                  {isAr ? 'المبلغ الإجمالي:' : 'Montant total :'}{' '}
                  <span className="font-mono-tabular text-base sm:text-lg font-bold text-white">
                    {activeInProgressOrder.total_amount_dzd.toLocaleString()} {t.dzd}
                  </span>
                </div>
              </div>
            </section>
          );
        })()
      ) : !serviceEnabled ? (
        <section className="rounded-2xl border border-zinc-800 bg-[#121216] overflow-hidden">
          <div className="px-6 py-10 sm:px-10 sm:py-14 max-w-3xl mx-auto text-center space-y-6">
            <div className="flex flex-col items-center gap-3">
              <BrandLogoMark size="lg" showLabel />
              <BrandWordmark size="compact" align="center" />
            </div>

            <div className="space-y-3">
              <h1
                className="font-display text-2xl sm:text-3xl font-bold text-white leading-snug"
                style={{ textWrap: 'balance' }}
              >
                {isAr
                  ? 'نعمل حالياً على تجديد مخزون القارورات الجديدة وتجهيز الدفعة المعتمدة القادمة'
                  : 'Renouvellement de notre stock d’extincteurs neufs en cours'}
              </h1>
              <p className="text-sm sm:text-base text-zinc-300 leading-relaxed max-w-2xl mx-auto">
                {isAr
                  ? 'حرصاً من مؤسستنا على تزويدكم بمعدات إطفاء جديدة مطابقة لأعلى معايير السلامة والجودة، تم تعليق استقبال الطلبات الجديدة عبر المنصة بشكل مؤقت ريثما يكتمل جرد المخزون وتحديث التشكيلة والأسعار المعتمدة لضمان أفضل خدمة لمؤسستكم.'
                  : 'Soucieux de vous garantir des équipements de lutte contre l’incendie strictement conformes aux normes de sécurité, nous suspendons momentanément la prise de commandes en ligne le temps de renouveler le stock et d’actualiser nos références certifiées.'}
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-4 text-start border-t border-zinc-800">
              <div className="p-4 rounded-xl bg-zinc-950/60 border border-zinc-800/80 space-y-1.5">
                <div className="flex items-center gap-2 text-emerald-400 text-xs font-bold">
                  <ShieldCheck className="h-4 w-4 shrink-0" />
                  <span>{isAr ? 'مخزون مراقب ومعتمد' : 'Stock certifié et contrôlé'}</span>
                </div>
                <p className="text-xs text-zinc-400 leading-relaxed">
                  {isAr
                    ? 'تخضع كل دفعة جديدة لفحص تقني دقيق ومطابقة كاملة قبل إتاحتها للتوزيع على شركائنا.'
                    : 'Chaque nouvelle livraison fait l’objet d’un contrôle technique rigoureux avant mise en distribution.'}
                </p>
              </div>

              <div className="p-4 rounded-xl bg-zinc-950/60 border border-zinc-800/80 space-y-1.5">
                <div className="flex items-center gap-2 text-red-400 text-xs font-bold">
                  <PackageCheck className="h-4 w-4 shrink-0" />
                  <span>{isAr ? 'استمرار خدمات الصيانة' : 'Maintenance sans interruption'}</span>
                </div>
                <p className="text-xs text-zinc-400 leading-relaxed">
                  {isAr
                    ? 'جميع خدمات الصيانة الدورية وإعادة التعبئة متواصلة كالمعتاد عبر حساب مؤسستكم دون أي توقف.'
                    : 'Vos opérations de maintenance périodique et de recharge se poursuivent normalement depuis votre espace.'}
                </p>
              </div>

              <div className="p-4 rounded-xl bg-zinc-950/60 border border-zinc-800/80 space-y-1.5">
                <div className="flex items-center gap-2 text-amber-400 text-xs font-bold">
                  <PhoneCall className="h-4 w-4 shrink-0" />
                  <span>{isAr ? 'مرافقة للحالات المستعجلة' : 'Accompagnement prioritaire'}</span>
                </div>
                <p className="text-xs text-zinc-400 leading-relaxed">
                  {isAr
                    ? 'في حال وجود احتياج مستعجل لتجهيز موقعكم، يسعد فريقنا بالتواصل معكم لتحديد أقرب موعد للتزويد.'
                    : 'Pour tout besoin urgent d’équipement, notre équipe reste à votre écoute pour planifier votre approvisionnement.'}
                </p>
              </div>
            </div>

            <div className="pt-2">
              <p className="text-xs text-zinc-400">
                {isAr
                  ? 'ستُعاد إتاحة الطلب المباشر عبر هذه الصفحة فور اكتمال التحديث، شاكرين لكم ثقتكم المستمرة.'
                  : 'La commande en ligne sera réouverte dès la fin de cette mise à jour. Merci pour votre confiance.'}
              </p>
            </div>
          </div>
        </section>
      ) : (
        <>
          {/* Success feedback banner */}
          {successNotice && (
            <section
              ref={successNoticeRef}
              data-notice-scroll="true"
              data-notice-tick={noticeTick}
              role="status"
              className="scroll-mt-36 rounded-2xl border border-emerald-500/40 bg-emerald-500/10 p-5 space-y-2"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-emerald-400 font-bold text-sm">
                  <CheckCircle2 className="h-5 w-5 shrink-0" />
                  <span>
                    {isAr ? 'تم حفظ طلب القارورات بنجاح' : 'Commande enregistrée avec succès'}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setSuccessNotice(null)}
                  className="p-1.5 text-zinc-400 hover:text-white"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="text-xs text-zinc-200">
                {isAr ? 'رقم الطلبية:' : 'N° de commande :'}{' '}
                <span className="font-mono-tabular font-bold text-white text-sm">
                  {successNotice.serialNumber}
                </span>
              </div>
              <p className="text-xs sm:text-sm text-emerald-300 leading-relaxed">
                <BidiText text={successNotice.message} />
              </p>
            </section>
          )}

          {/* PENDING ORDER SUMMARY (when not currently editing) */}
          {pendingOrder && !isEditingPending && (
            <section className="rounded-2xl border border-amber-500/40 bg-[#121216] p-6 space-y-5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-zinc-800 pb-4">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-amber-400 font-semibold">
                    <span>{isAr ? 'طلبية بانتظار تأكيد الإدارة' : 'Commande en attente de confirmation'}</span>
                    <span aria-hidden="true" className="text-zinc-600">·</span>
                    <span className="font-mono-tabular text-zinc-400 font-normal">
                      {formatDateShort(pendingOrder.created_at)}
                    </span>
                  </div>
                  <h2 className="font-mono-tabular text-xl font-bold text-white">
                    {pendingOrder.serial_number}
                  </h2>
                </div>

                <button
                  type="button"
                  onClick={startEditingPendingOrder}
                  className="inline-flex items-center justify-center gap-2 rounded-xl bg-red-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-red-700 transition-colors min-h-[44px] whitespace-nowrap"
                >
                  <Edit3 className="h-4 w-4" />
                  <span>{isAr ? 'تعديل الكميات والأنواع' : 'Modifier les quantités et types'}</span>
                </button>
              </div>

              <WorkflowStageRail
                lang={lang}
                compact
                className="rounded-xl border border-zinc-800/80 bg-zinc-950/60 px-4 py-3"
                steps={[
                  {
                    id: 'pending',
                    labelAr: 'طلب مرسل (بانتظار التأكيد)',
                    labelFr: 'En attente de confirmation',
                    state: 'active',
                  },
                  {
                    id: 'preparing',
                    labelAr: 'قيد التجهيز',
                    labelFr: 'En préparation',
                    state: 'pending',
                  },
                  {
                    id: 'out_for_delivery',
                    labelAr: 'جاري التوصيل',
                    labelFr: 'En cours de livraison',
                    state: 'pending',
                  },
                  {
                    id: 'delivered',
                    labelAr: 'تم التسليم',
                    labelFr: 'Livrée',
                    state: 'pending',
                  },
                ]}
              />

              <p className="text-xs sm:text-sm text-zinc-300 leading-relaxed">
                {isAr
                  ? 'سيتصل بكم فريق الإدارة هاتفياً لتأكيد هذه الطلبية. يمكنكم تعديل الكميات والأنواع أو إلغاء الطلبية طيلة بقائها قيد الانتظار.'
                  : 'Notre administration vous contactera par téléphone pour confirmer cette commande. Vous pouvez la modifier ou l’annuler tant qu’elle est en attente.'}
              </p>

              <div className="overflow-x-auto">
                <table className="w-full min-w-[460px] text-start text-sm">
                  <thead>
                    <tr className="border-b border-zinc-800 text-xs text-zinc-400">
                      <th className="py-2.5 px-3 text-start font-medium">
                        {isAr ? 'نوع القارورة' : 'Type d’extincteur'}
                      </th>
                      <th className="py-2.5 px-3 text-start font-medium">
                        {isAr ? 'الكمية' : 'Quantité'}
                      </th>
                      <th className="py-2.5 px-3 text-start font-medium">
                        {isAr ? 'سعر الوحدة' : 'Prix unitaire'}
                      </th>
                      <th className="py-2.5 px-3 text-end font-medium">
                        {isAr ? 'المجموع' : 'Sous-total'}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-800/70">
                    {pendingOrder.items.map((item) => (
                      <tr key={item.id}>
                        <td className="py-3 px-3 font-semibold text-white">
                          <BidiText text={item.cylinder_name} />
                        </td>
                        <td className="py-3 px-3 font-mono-tabular text-zinc-200">
                          {item.quantity}
                        </td>
                        <td className="py-3 px-3 font-mono-tabular text-zinc-300">
                          {item.unit_price_dzd.toLocaleString()} {t.dzd}
                        </td>
                        <td className="py-3 px-3 text-end font-mono-tabular font-semibold text-white">
                          {item.line_total_dzd.toLocaleString()} {t.dzd}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-4 border-t border-zinc-800 pt-4">
                <div className="text-xs text-zinc-400">
                  {isAr ? 'إجمالي عدد القارورات:' : 'Nombre total :'}{' '}
                  <span className="font-mono-tabular font-bold text-white text-sm">
                    {pendingOrder.total_quantity}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-4">
                  <div className="text-sm text-zinc-300">
                    {isAr ? 'المبلغ الإجمالي:' : 'Montant total :'}{' '}
                    <span className="font-mono-tabular text-lg font-bold text-white">
                      {pendingOrder.total_amount_dzd.toLocaleString()} {t.dzd}
                    </span>
                  </div>
                </div>
              </div>

              <div className="flex justify-end pt-1">
                <button
                  type="button"
                  onClick={() => {
                    setShowCancelModal(true);
                    setCancelReason('');
                    setCancelError(null);
                  }}
                  className="text-[11px] text-zinc-500 hover:text-red-400 underline-offset-4 hover:underline transition-colors"
                >
                  {isAr ? 'إلغاء الطلبية' : 'Annuler la commande'}
                </button>
              </div>
            </section>
          )}

          {/* CATALOG & ORDER BUILDER (New order OR Editing pending order) */}
          {(!pendingOrder || isEditingPending) && (
            <form onSubmit={handleSubmit} className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
              {/* Left / Main Catalog Grid */}
              <div className="lg:col-span-8 space-y-6">
                <div className="rounded-2xl border border-zinc-800 bg-[#121216] p-5 sm:p-6 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5">
                      <Flame className="h-5 w-5 text-red-500 shrink-0" />
                      <h1 className="font-display text-xl sm:text-2xl font-bold text-white">
                        {isEditingPending
                          ? isAr
                            ? `تعديل الطلبية (${pendingOrder?.serial_number})`
                            : `Modifier la commande (${pendingOrder?.serial_number})`
                          : isAr
                          ? 'طلب قارورات إطفاء جديدة'
                          : 'Commander des extincteurs neufs'}
                      </h1>
                    </div>
                    {isEditingPending && (
                      <button
                        type="button"
                        onClick={cancelEditingPendingOrder}
                        className="rounded-xl border border-zinc-800 bg-zinc-900 px-3.5 py-2 text-xs font-semibold text-zinc-300 hover:text-white min-h-[40px]"
                      >
                        {t.cancel}
                      </button>
                    )}
                  </div>
                  <p className="text-xs sm:text-sm text-zinc-400">
                    {isAr
                      ? 'اختر الأنواع المطلوبة وحدد الكمية المناسبة لمؤسستكم. تظهر الأسعار والتوفر المحدّث مباشرة من الإدارة.'
                      : 'Sélectionnez les modèles souhaités et les quantités nécessaires. Les prix et disponibilités sont synchronisés en temps réel.'}
                  </p>
                </div>

                {formError && (
                  <div
                    data-notice-scroll="true"
                    data-notice-tick={noticeTick}
                    role="alert"
                    className="rounded-xl border border-red-500/40 bg-red-500/10 p-4 text-xs sm:text-sm text-red-300 flex items-start gap-2.5"
                  >
                    <AlertTriangle className="h-4 w-4 text-red-400 shrink-0 mt-0.5" />
                    <span>{formError}</span>
                  </div>
                )}

                {groupedCatalog.map((group) => (
                  <section
                    key={group.key}
                    className="rounded-2xl border border-zinc-800 bg-[#121216] p-5 sm:p-6 space-y-4"
                  >
                    <h2 className="text-sm sm:text-base font-bold text-white border-b border-zinc-800 pb-3 text-center sm:text-start">
                      {isAr ? group.titleAr : group.titleFr}
                    </h2>

                    <div className="divide-y divide-zinc-800/70">
                      {group.items.map((item) => {
                        const available = item.is_available === 1;
                        const qty = quantities[item.code] ?? 0;
                        const lineTotal = Math.round(qty * item.price_dzd * 100) / 100;

                        return (
                          <div
                            key={item.code}
                            className={`py-5 first:pt-2 last:pb-2 flex flex-col items-center text-center sm:flex-row sm:items-center sm:justify-between sm:text-start gap-3.5 sm:gap-4 ${
                              !available ? 'opacity-55' : ''
                            }`}
                          >
                            <div className="space-y-1.5 min-w-0 flex flex-col items-center sm:items-start">
                              <div className="flex flex-wrap items-center justify-center sm:justify-start gap-2.5">
                                <BidiText
                                  text={item.name}
                                  className="text-sm sm:text-base font-bold text-white"
                                />
                                <span aria-hidden="true" className="text-zinc-600">
                                  ·
                                </span>
                                <span
                                  className={`text-xs font-medium ${
                                    available ? 'text-emerald-400' : 'text-zinc-500'
                                  }`}
                                >
                                  {available
                                    ? isAr
                                      ? 'متوفر'
                                      : 'Disponible'
                                    : isAr
                                    ? 'غير متوفر حالياً'
                                    : 'Indisponible'}
                                </span>
                              </div>
                              <div className="text-xs sm:text-sm font-mono-tabular text-zinc-300">
                                {item.price_dzd.toLocaleString()} {t.dzd}
                                <span className="text-zinc-500 text-xs ms-1">
                                  / {isAr ? 'للقارورة' : 'unité'}
                                </span>
                              </div>
                            </div>

                            <div className="flex flex-col-reverse sm:flex-row items-center justify-center sm:justify-end gap-2 sm:gap-4 shrink-0">
                              {qty > 0 && available && (
                                <div className="text-xs sm:text-sm font-mono-tabular font-bold text-emerald-400">
                                  {lineTotal.toLocaleString()} {t.dzd}
                                </div>
                              )}

                              <div className="inline-flex items-center rounded-xl border border-zinc-800 bg-zinc-950 overflow-hidden">
                                <button
                                  type="button"
                                  disabled={!available || qty <= 0}
                                  onClick={() => setItemQty(item.code, qty - 1)}
                                  aria-label={isAr ? 'إنقاص الكمية' : 'Diminuer'}
                                  className="h-10 w-10 flex items-center justify-center text-zinc-300 hover:bg-zinc-900 hover:text-white disabled:opacity-35 transition-colors"
                                >
                                  <Minus className="h-4 w-4" />
                                </button>
                                <input
                                  type="number"
                                  min={0}
                                  max={10000}
                                  disabled={!available}
                                  value={qty === 0 ? '' : qty}
                                  placeholder="0"
                                  onChange={(e) =>
                                    setItemQty(
                                      item.code,
                                      e.target.value === '' ? 0 : Number(e.target.value)
                                    )
                                  }
                                  aria-label={item.name}
                                  className="w-16 h-10 bg-transparent text-center font-mono-tabular text-sm font-bold text-white focus:outline-none disabled:opacity-40"
                                />
                                <button
                                  type="button"
                                  disabled={!available}
                                  onClick={() => setItemQty(item.code, qty + 1)}
                                  aria-label={isAr ? 'زيادة الكمية' : 'Augmenter'}
                                  className="h-10 w-10 flex items-center justify-center text-zinc-300 hover:bg-zinc-900 hover:text-white disabled:opacity-35 transition-colors"
                                >
                                  <Plus className="h-4 w-4" />
                                </button>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </section>
                ))}
              </div>

              {/* Right / Order Summary Sidebar */}
              <aside className="lg:col-span-4 lg:sticky lg:top-36 rounded-2xl border border-zinc-800 bg-[#121216] p-5 sm:p-6 space-y-5">
                <div className="flex items-center justify-between border-b border-zinc-800 pb-3">
                  <div className="flex items-center gap-2">
                    <ShoppingBag className="h-4 w-4 text-red-500" />
                    <h2 className="text-base font-bold text-white">
                      {isAr ? 'ملخص الطلبية' : 'Récapitulatif'}
                    </h2>
                  </div>
                  <span className="font-mono-tabular text-xs text-zinc-400">
                    {grandTotalQty} {isAr ? 'قارورة' : 'ext.'}
                  </span>
                </div>

                {selectedLines.length === 0 ? (
                  <p className="text-xs text-zinc-500 py-4 text-center">
                    {isAr
                      ? 'لم تقم باختيار أي قارورة بعد. حدد الكمية من القائمة لعرض المجموع.'
                      : 'Aucun extincteur sélectionné pour le moment.'}
                  </p>
                ) : (
                  <div className="space-y-2.5 max-h-64 overflow-y-auto pe-1">
                    {selectedLines.map(({ item, qty, lineTotal }) => (
                      <div
                        key={item.code}
                        className="flex items-center justify-between gap-2 text-xs py-1.5 border-b border-zinc-800/60 last:border-b-0"
                      >
                        <div className="min-w-0">
                          <BidiText
                            text={item.name}
                            className="font-semibold text-white truncate block"
                          />
                          <div className="font-mono-tabular text-zinc-400">
                            {qty} × {item.price_dzd.toLocaleString()} {t.dzd}
                          </div>
                        </div>
                        <div className="font-mono-tabular font-bold text-white shrink-0">
                          {lineTotal.toLocaleString()} {t.dzd}
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                <div className="border-t border-zinc-800 pt-4 space-y-4">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="text-sm font-medium text-zinc-300">
                      {isAr ? 'المبلغ الإجمالي' : 'Total à payer'}
                    </span>
                    <span className="font-mono-tabular text-xl font-bold text-white">
                      {grandTotalDzd.toLocaleString()} {t.dzd}
                    </span>
                  </div>

                  <button
                    type="submit"
                    disabled={submitting || selectedLines.length === 0}
                    className="w-full rounded-xl bg-red-600 px-5 py-3 text-sm font-semibold text-white hover:bg-red-700 disabled:opacity-40 transition-colors min-h-[48px]"
                  >
                    {submitting
                      ? '...'
                      : isEditingPending
                      ? isAr
                        ? 'حفظ تعديلات الطلبية'
                        : 'Enregistrer les modifications'
                      : isAr
                      ? 'تأكيد وإرسال طلب القارورات'
                      : 'Envoyer la commande'}
                  </button>

                  <p className="text-[11px] text-zinc-400 leading-relaxed text-center">
                    {isAr
                      ? 'بعد إرسال الطلب سيتصل بكم فريقنا لتأكيده. يمكنكم تعديل الكميات والأنواع قبل التأكيد.'
                      : 'Notre équipe vous appellera pour confirmer. Modifiable tant que non confirmée.'}
                  </p>
                </div>
              </aside>
            </form>
          )}
        </>
      )}
    </OrderedStagePanel>

      {/* Cancel Pending Cylinder Order Confirmation Modal */}
      {showCancelModal && pendingOrder && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4">
          <form
            onSubmit={handleCancelPendingOrder}
            className="w-full max-w-md max-h-[90dvh] overflow-y-auto overscroll-contain rounded-2xl border border-zinc-800 bg-[#121216] p-6 shadow-2xl space-y-4"
          >
            <div className="flex items-center justify-between border-b border-zinc-800 pb-3">
              <div>
                <h3 className="text-base font-bold text-white">
                  {isAr ? 'تأكيد إلغاء طلبية القارورات' : 'Confirmer l’annulation'}
                </h3>
                <p className="text-xs text-zinc-400 font-mono-tabular mt-0.5">
                  {pendingOrder.serial_number}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowCancelModal(false)}
                className="p-2 text-zinc-400 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <p className="text-xs sm:text-sm text-zinc-300 leading-relaxed">
              {isAr
                ? 'هل تريد إلغاء هذه الطلبية؟ سيتم إشعار الإدارة فوراً ويمكنكم تقديم طلبية جديدة في أي وقت.'
                : 'Voulez-vous annuler cette commande ? L’administration sera notifiée et vous pourrez en créer une nouvelle à tout moment.'}
            </p>

            <div>
              <label className="block text-xs font-medium text-zinc-300 mb-1.5">
                {isAr ? 'سبب الإلغاء (اختياري)' : 'Motif (optionnel)'}
              </label>
              <input
                type="text"
                maxLength={250}
                dir={resolveSmartInputDir(cancelReason, lang)}
                value={cancelReason}
                onChange={(e) => setCancelReason(e.target.value)}
                placeholder={
                  isAr ? 'مثال: تغيير الاحتياجات أو التأجيل...' : 'Ex : changement de besoin...'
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
                onClick={() => setShowCancelModal(false)}
                className="flex-1 rounded-xl border border-zinc-800 bg-zinc-900 py-2.5 text-sm font-medium text-zinc-300 min-h-[44px]"
              >
                {t.cancel}
              </button>
              <button
                type="submit"
                disabled={cancelling}
                className="flex-1 rounded-xl bg-red-600 py-2.5 text-sm font-semibold text-white hover:bg-red-700 disabled:opacity-40 min-h-[44px]"
              >
                {cancelling ? '...' : isAr ? 'نعم، إلغاء الطلبية' : 'Oui, annuler'}
              </button>
            </div>
          </form>
        </div>
      )}
    </>
  );
};
