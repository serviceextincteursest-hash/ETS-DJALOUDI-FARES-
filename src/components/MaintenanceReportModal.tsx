import {
  AlertTriangle,
  Check,
  CheckCircle2,
  FileText,
  Mail,
  Minus,
  Pencil,
  Plus,
} from 'lucide-react';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { Lang } from '../i18n';
import { apiFetch, getSafeErrorMessage } from '../lib/api';
import { downloadAdminPdf } from '../lib/pdfDownload';
import { OrderedStagePanel } from '../lib/stageMotion';
import { BidiText } from './BidiText';
import { BrandLogoMark } from './BrandLockup';

const REPORT_VIEW_STAGE_ORDER = ['form', 'preview'] as const;

export type ReplacedPartKey = 'cartridge' | 'hose' | 'nozzle' | 'horn';

export interface ReplacedPartItem {
  key: ReplacedPartKey;
  quantity: number;
}

export interface MaintenanceReportRecord {
  id: string;
  order_id: string;
  company_id: string;
  order_serial_number: string;
  company_name: string;
  company_phone: string;
  company_email: string;
  status: 'draft' | 'sent';
  replaced_parts: ReplacedPartItem[];
  unserviceable_enabled: boolean;
  unserviceable_count: number;
  report_date: string;
  report_date_dmy: string;
  pdf_display_filename: string;
  pdf_size_bytes: number | null;
  admin_seen_at?: string | null;
  created_by_name: string | null;
  sent_by_name: string | null;
  sent_at: string | null;
  created_at: string;
  updated_at: string;
}

export const REPLACED_PARTS_META: ReadonlyArray<{
  key: ReplacedPartKey;
  labelAr: string;
  labelFr: string;
}> = [
  { key: 'cartridge', labelAr: 'خرطوشة', labelFr: 'Cartouche' },
  { key: 'hose', labelAr: 'الخرطوم', labelFr: 'Flexible / Tuyau' },
  { key: 'nozzle', labelAr: 'الفم', labelFr: 'Embout / Buse' },
  { key: 'horn', labelAr: 'البوق', labelFr: 'Tromblon / Diffuseur' },
];

export function getReplacedPartLabel(key: ReplacedPartKey, lang: Lang): string {
  const item = REPLACED_PARTS_META.find((p) => p.key === key);
  if (!item) return key;
  return lang === 'ar' ? item.labelAr : item.labelFr;
}

export async function downloadMaintenanceReportPdf(
  reportId: string,
  displayFilename: string
): Promise<void> {
  return downloadAdminPdf({
    apiPdfPath: `/api/admin/maintenance-reports/${encodeURIComponent(reportId)}/pdf`,
    displayFilename,
    fallbackFilename: 'rapport_maintenance.pdf',
  });
}

interface MaintenanceReportModalProps {
  lang: Lang;
  mode: 'form' | 'preview';
  orderId: string;
  orderSerialNumber: string;
  companyName: string;
  companyPhone: string;
  companyEmail: string;
  initialReport: MaintenanceReportRecord | null;
  readOnlyArchive?: boolean;
  onClose: () => void;
  onReportSaved?: (report: MaintenanceReportRecord) => void;
  onReportSent?: (report: MaintenanceReportRecord, message: string) => void;
  onReportSynced?: (report: MaintenanceReportRecord) => void;
  onNotifyErr: (err: unknown) => void;
}

function formatSentAtAlgeria(iso: string | null): string {
  if (!iso) return '—';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso.slice(0, 16).replace('T', ' ');
  const dz = new Date(dt.getTime() + 60 * 60 * 1000);
  const dd = String(dz.getUTCDate()).padStart(2, '0');
  const mm = String(dz.getUTCMonth() + 1).padStart(2, '0');
  const yyyy = dz.getUTCFullYear();
  const hh = String(dz.getUTCHours()).padStart(2, '0');
  const min = String(dz.getUTCMinutes()).padStart(2, '0');
  return `${dd}/${mm}/${yyyy} · ${hh}:${min}`;
}

export const MaintenanceReportModal: React.FC<MaintenanceReportModalProps> = ({
  lang,
  mode: initialMode,
  orderId,
  orderSerialNumber,
  companyName,
  companyPhone,
  companyEmail,
  initialReport,
  readOnlyArchive = false,
  onClose,
  onReportSaved,
  onReportSent,
  onReportSynced,
  onNotifyErr,
}) => {
  const [viewMode, setViewMode] = useState<'form' | 'preview'>(initialMode);
  const [report, setReport] = useState<MaintenanceReportRecord | null>(initialReport);
  const [verifyingServerStatus, setVerifyingServerStatus] = useState<boolean>(false);
  const [serverVerifiedNotice, setServerVerifiedNotice] = useState<string | null>(null);

  const [selectedParts, setSelectedParts] = useState<Record<ReplacedPartKey, boolean>>(() => {
    const map: Record<ReplacedPartKey, boolean> = {
      cartridge: false,
      hose: false,
      nozzle: false,
      horn: false,
    };
    if (initialReport) {
      for (const p of initialReport.replaced_parts) {
        map[p.key] = true;
      }
    }
    return map;
  });

  const [partQuantities, setPartQuantities] = useState<Record<ReplacedPartKey, string>>(() => {
    const map: Record<ReplacedPartKey, string> = {
      cartridge: '1',
      hose: '1',
      nozzle: '1',
      horn: '1',
    };
    if (initialReport) {
      for (const p of initialReport.replaced_parts) {
        map[p.key] = String(p.quantity);
      }
    }
    return map;
  });

  const [unserviceableEnabled, setUnserviceableEnabled] = useState<boolean>(
    Boolean(initialReport?.unserviceable_enabled)
  );
  const [unserviceableCount, setUnserviceableCount] = useState<string>(
    initialReport && initialReport.unserviceable_count > 0
      ? String(initialReport.unserviceable_count)
      : '1'
  );

  const [formError, _setFormError] = useState<string | null>(null);
  const [formErrorTick, setFormErrorTick] = useState(0);
  const setFormError = useCallback((msg: string | null) => {
    _setFormError(msg);
    if (msg) setFormErrorTick((n) => n + 1);
  }, []);
  const [saving, setSaving] = useState(false);
  const [sending, setSending] = useState(false);

  const scrollBodyRef = useRef<HTMLDivElement | null>(null);
  const onReportSyncedRef = useRef(onReportSynced);
  useEffect(() => {
    onReportSyncedRef.current = onReportSynced;
  }, [onReportSynced]);

  // Verify live status directly against the server whenever the modal opens
  useEffect(() => {
    if (!orderId) return;
    let active = true;
    setVerifyingServerStatus(true);
    apiFetch<{ report: MaintenanceReportRecord | null; verifiedByServer?: boolean }>(
      `/api/admin/maintenance-reports/by-order/${encodeURIComponent(orderId)}`,
      { timeoutMs: 8000 }
    )
      .then((res) => {
        if (!active) return;
        if (res.report) {
          setReport(res.report);
          onReportSyncedRef.current?.(res.report);
          if (res.report.status === 'sent') {
            setViewMode('preview');
            setServerVerifiedNotice(
              lang === 'ar'
                ? `تم التأكد عبر الخادم: تم إرسال ملف تقرير الصيانة فعلاً إلى بريد المؤسسة (${res.report.company_email}).`
                : `Vérifié par le serveur : le rapport PDF a bien été envoyé à l’adresse de l’entreprise (${res.report.company_email}).`
            );
          }
        }
      })
      .catch(() => {
        // Keep initialReport snapshot if transient network error occurs on open
      })
      .finally(() => {
        if (active) setVerifyingServerStatus(false);
      });
    return () => {
      active = false;
    };
  }, [orderId, lang]);

  // Escape key dismissal while modal is open (scroll/touch isolation is handled globally)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !saving && !sending) {
        onClose();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [onClose, saving, sending]);

  const togglePart = (key: ReplacedPartKey) => {
    setFormError(null);
    setSelectedParts((prev) => {
      const next = !prev[key];
      if (next && (!partQuantities[key] || Number(partQuantities[key]) < 1)) {
        setPartQuantities((q) => ({ ...q, [key]: '1' }));
      }
      return { ...prev, [key]: next };
    });
  };

  const stepPartQty = (key: ReplacedPartKey, delta: number) => {
    setFormError(null);
    setPartQuantities((prev) => {
      const cur = Math.max(1, parseInt(prev[key] || '1', 10) || 1);
      const next = Math.min(9999, Math.max(1, cur + delta));
      return { ...prev, [key]: String(next) };
    });
  };

  const stepUnserviceableQty = (delta: number) => {
    setFormError(null);
    setUnserviceableCount((prev) => {
      const cur = Math.max(1, parseInt(prev || '1', 10) || 1);
      const next = Math.min(9999, Math.max(1, cur + delta));
      return String(next);
    });
  };

  const handleConfirmDraft = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setFormError(null);

    const replacedParts: ReplacedPartItem[] = [];
    for (const meta of REPLACED_PARTS_META) {
      if (selectedParts[meta.key]) {
        const qty = parseInt(partQuantities[meta.key], 10);
        if (!Number.isInteger(qty) || qty < 1 || qty > 9999) {
          setFormError(
            lang === 'ar'
              ? `يرجى تحديد كمية صحيحة لـ «${meta.labelAr}» (1 على الأقل).`
              : `Veuillez indiquer une quantité valide pour « ${meta.labelFr} » (au moins 1).`
          );
          return;
        }
        replacedParts.push({ key: meta.key, quantity: qty });
      }
    }

    let parsedUnserviceable = 0;
    if (unserviceableEnabled) {
      const cnt = parseInt(unserviceableCount, 10);
      if (!Number.isInteger(cnt) || cnt < 1 || cnt > 9999) {
        setFormError(
          lang === 'ar'
            ? 'يرجى تحديد عدد صحيح للقارورات غير القابلة للصيانة (1 على الأقل).'
            : 'Veuillez indiquer un nombre valide pour les extincteurs non réparables (au moins 1).'
        );
        return;
      }
      parsedUnserviceable = cnt;
    }

    if (replacedParts.length === 0 && !unserviceableEnabled) {
      setFormError(
        lang === 'ar'
          ? 'يرجى تحديد قطعة مستبدلة واحدة على الأقل أو القارورات غير القابلة للصيانة قبل التأكيد.'
          : 'Veuillez sélectionner au moins une pièce remplacée ou les extincteurs non réparables.'
      );
      return;
    }

    setSaving(true);
    try {
      const res = await apiFetch<{ report: MaintenanceReportRecord }>(
        `/api/admin/maintenance-reports/by-order/${encodeURIComponent(orderId)}`,
        {
          method: 'PUT',
          body: JSON.stringify({
            replacedParts,
            unserviceableEnabled,
            unserviceableCount: parsedUnserviceable,
          }),
        }
      );
      setReport(res.report);
      onReportSaved?.(res.report);
      onClose();
    } catch (err) {
      setFormError(
        getSafeErrorMessage(
          err,
          lang,
          'تعذر حفظ بيانات التقرير.',
          'Impossible d’enregistrer le rapport.'
        )
      );
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmAndSend = async () => {
    if (sending || !report || report.status === 'sent') return;
    setSending(true);
    setFormError(null);
    try {
      const res = await apiFetch<{
        report: MaintenanceReportRecord;
        messageAr?: string;
        messageFr?: string;
      }>(`/api/admin/maintenance-reports/by-order/${encodeURIComponent(orderId)}/send`, {
        method: 'POST',
        timeoutMs: 35000,
      });
      setReport(res.report);
      const okMsg =
        lang === 'ar'
          ? res.messageAr || 'تم إنشاء التقرير وإرساله إلى بريد المؤسسة وحفظه بنجاح.'
          : res.messageFr || 'Rapport généré, envoyé par e-mail et archivé avec succès.';
      onReportSent?.(res.report, okMsg);
      onClose();
    } catch (err) {
      const eObj = err as {
        code?: string;
        error?: string;
        status?: number;
        messageAr?: string;
        messageFr?: string;
        message?: string;
        data?: { error?: string; report?: MaintenanceReportRecord; messageAr?: string; messageFr?: string };
        report?: MaintenanceReportRecord;
      };
      const isAlreadySent =
        eObj.code === 'REPORT_ALREADY_SENT' ||
        eObj.error === 'REPORT_ALREADY_SENT' ||
        eObj.data?.error === 'REPORT_ALREADY_SENT';

      if (isAlreadySent) {
        // Verify authoritative state from server and show clear confirmation banner instead of an error
        const serverReport = eObj.report || eObj.data?.report || null;
        if (serverReport) {
          setReport(serverReport);
          onReportSyncedRef.current?.(serverReport);
        } else {
          try {
            const latest = await apiFetch<{ report: MaintenanceReportRecord | null }>(
              `/api/admin/maintenance-reports/by-order/${encodeURIComponent(orderId)}`
            );
            if (latest.report) {
              setReport(latest.report);
              onReportSyncedRef.current?.(latest.report);
            }
          } catch {
            // Ignore secondary lookup error
          }
        }
        const verifiedEmail = serverReport?.company_email || report.company_email || companyEmail;
        setServerVerifiedNotice(
          lang === 'ar'
            ? eObj.messageAr ||
                `تم التأكد عبر الخادم: تم إرسال ملف تقرير الصيانة فعلاً إلى بريد المؤسسة (${verifiedEmail}) ولا يمكن إرساله مرة أخرى.`
            : eObj.messageFr ||
                `Vérifié par le serveur : le rapport PDF a déjà été envoyé à ${verifiedEmail} et ne peut pas être renvoyé.`
        );
        return;
      }

      setFormError(
        getSafeErrorMessage(
          err,
          lang,
          'تعذر إرسال التقرير عبر Gmail.',
          'Échec de l’envoi du rapport par Gmail.'
        )
      );
      onNotifyErr(err);
    } finally {
      setSending(false);
    }
  };

  const previewParts = report?.replaced_parts ?? [];
  const previewHasParts = previewParts.length > 0;
  const previewHasUnserviceable = Boolean(
    report?.unserviceable_enabled && (report?.unserviceable_count ?? 0) > 0
  );
  const previewTotalParts = previewParts.reduce((sum, p) => sum + p.quantity, 0);
  const previewCompanyName = report?.company_name || companyName;
  const previewCompanyPhone = report?.company_phone || companyPhone;
  const previewCompanyEmail = report?.company_email || companyEmail;
  const previewOrderSerial = report?.order_serial_number || orderSerialNumber;
  const previewDateDmy = report?.report_date_dmy || '—';
  const isSent = report?.status === 'sent';

  return (
    <div
      className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-3 sm:p-5 overflow-hidden touch-none"
      role="dialog"
      aria-modal="true"
      aria-label={
        viewMode === 'form'
          ? lang === 'ar'
            ? 'تقرير الصيانة'
            : 'Rapport de maintenance'
          : lang === 'ar'
          ? 'معاينة التقرير'
          : 'Aperçu du rapport'
      }
      onClick={(e) => {
        if (e.target === e.currentTarget && !saving && !sending) {
          onClose();
        }
      }}
    >
      <div
        className="w-full max-w-3xl max-h-[88dvh] flex flex-col rounded-2xl border border-zinc-800 bg-[#121216] shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Modal Header (no duplicate close X — single close button in footer) */}
        <div className="shrink-0 flex flex-wrap items-center justify-between gap-3 px-5 py-4 border-b border-zinc-800 bg-zinc-950/70">
          <div className="flex items-center gap-3 min-w-0">
            <div className="h-9 w-9 rounded-xl bg-red-600/15 border border-red-600/30 text-red-500 flex items-center justify-center shrink-0">
              <FileText className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <h2 className="font-display text-base sm:text-lg font-bold text-white truncate">
                {viewMode === 'form'
                  ? lang === 'ar'
                    ? 'إعداد تقرير الصيانة'
                    : 'Préparer le rapport de maintenance'
                  : lang === 'ar'
                  ? 'معاينة تقرير الصيانة'
                  : 'Aperçu du rapport de maintenance'}
              </h2>
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs text-zinc-400 mt-0.5">
                <span className="font-semibold text-zinc-200">
                  <BidiText text={previewCompanyName} />
                </span>
                <span>·</span>
                <span dir="ltr" className="font-mono-tabular select-text">
                  {previewCompanyPhone}
                </span>
                <span>·</span>
                <span dir="ltr" className="font-mono-tabular">
                  {previewOrderSerial}
                </span>
              </div>
            </div>
          </div>

          {isSent && (
            <span className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1 text-xs font-semibold text-emerald-400 shrink-0">
              <CheckCircle2 className="h-3.5 w-3.5" />
              <span>{lang === 'ar' ? 'تم الإرسال والأرشفة' : 'Envoyé & archivé'}</span>
            </span>
          )}
        </div>

        {/* Scrollable Modal Body */}
        <div
          ref={scrollBodyRef}
          className="flex-1 min-h-0 overflow-y-auto overscroll-contain touch-pan-y px-4 sm:px-6 py-5 space-y-5"
        >
          {formError && (
            <div
              data-notice-scroll="true"
              data-notice-tick={formErrorTick}
              role="alert"
              className="rounded-xl border border-red-600/40 bg-red-950/40 px-4 py-3 text-xs sm:text-sm text-red-300 flex items-start gap-2.5"
            >
              <AlertTriangle className="h-4 w-4 text-red-500 shrink-0 mt-0.5" />
              <span className="leading-relaxed">{formError}</span>
            </div>
          )}

          <OrderedStagePanel
            stageKey={viewMode}
            order={REPORT_VIEW_STAGE_ORDER}
            axis="horizontal"
          >
          {viewMode === 'form' ? (
            <form id="maintenance-report-form" onSubmit={handleConfirmDraft} className="space-y-5">
              {/* Optional Section 1: Replaced Parts */}
              <div className="rounded-2xl border border-zinc-800 bg-zinc-950/70 p-4 sm:p-5 space-y-3.5">
                <div>
                  <h3 className="text-sm sm:text-base font-bold text-white">
                    {lang === 'ar' ? 'القطع المستبدلة' : 'Pièces remplacées'}
                  </h3>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {REPLACED_PARTS_META.map((part) => {
                    const checked = selectedParts[part.key];
                    return (
                      <div
                        key={part.key}
                        className={`rounded-xl border transition-colors p-3.5 space-y-3 ${
                          checked
                            ? 'border-red-600/70 bg-red-950/20'
                            : 'border-zinc-800 bg-[#121216] hover:border-zinc-700'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => togglePart(part.key)}
                          className="w-full flex items-center justify-between gap-3 text-start"
                        >
                          <div className="flex items-center gap-2.5">
                            <span
                              className={`h-5 w-5 rounded-md border flex items-center justify-center shrink-0 transition-colors ${
                                checked
                                  ? 'bg-red-600 border-red-600 text-white'
                                  : 'border-zinc-700 bg-zinc-950 text-transparent'
                              }`}
                            >
                              <Check className="h-3.5 w-3.5" />
                            </span>
                            <span className="text-sm font-bold text-white">
                              {lang === 'ar' ? part.labelAr : part.labelFr}
                            </span>
                          </div>
                          <span className="text-[11px] font-medium text-zinc-400">
                            {checked
                              ? lang === 'ar'
                                ? 'محدّد'
                                : 'Sélectionné'
                              : lang === 'ar'
                              ? 'اختياري'
                              : 'Optionnel'}
                          </span>
                        </button>

                        {checked && (
                          <div className="flex items-center justify-between gap-2 pt-2 border-t border-zinc-800/80">
                            <span className="text-xs font-medium text-zinc-400">
                              {lang === 'ar' ? 'الكمية:' : 'Quantité :'}
                            </span>
                            <div className="inline-flex items-center gap-1.5" dir="ltr">
                              <button
                                type="button"
                                onClick={() => stepPartQty(part.key, -1)}
                                aria-label={lang === 'ar' ? 'إنقاص الكمية' : 'Diminuer'}
                                className="h-8 w-8 rounded-lg border border-zinc-700 bg-zinc-900 text-zinc-200 hover:bg-zinc-800 flex items-center justify-center"
                              >
                                <Minus className="h-3.5 w-3.5" />
                              </button>
                              <input
                                type="number"
                                min={1}
                                max={9999}
                                inputMode="numeric"
                                value={partQuantities[part.key]}
                                onChange={(e) => {
                                  setFormError(null);
                                  setPartQuantities((prev) => ({
                                    ...prev,
                                    [part.key]: e.target.value.replace(/[^\d]/g, '').slice(0, 4),
                                  }));
                                }}
                                className="w-16 h-8 rounded-lg border border-zinc-700 bg-zinc-950 text-center font-mono-tabular text-sm font-bold text-white focus:border-red-600 focus:outline-none"
                              />
                              <button
                                type="button"
                                onClick={() => stepPartQty(part.key, 1)}
                                aria-label={lang === 'ar' ? 'زيادة الكمية' : 'Augmenter'}
                                className="h-8 w-8 rounded-lg border border-zinc-700 bg-zinc-900 text-zinc-200 hover:bg-zinc-800 flex items-center justify-center"
                              >
                                <Plus className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Optional Section 2: Unserviceable Cylinders */}
              <div
                className={`rounded-2xl border transition-colors p-4 sm:p-5 space-y-3.5 ${
                  unserviceableEnabled
                    ? 'border-red-600/70 bg-red-950/20'
                    : 'border-zinc-800 bg-zinc-950/70'
                }`}
              >
                <button
                  type="button"
                  onClick={() => {
                    setFormError(null);
                    setUnserviceableEnabled((prev) => {
                      const next = !prev;
                      if (next && (!unserviceableCount || Number(unserviceableCount) < 1)) {
                        setUnserviceableCount('1');
                      }
                      return next;
                    });
                  }}
                  className="w-full flex items-center justify-between gap-3 text-start"
                >
                  <div className="flex items-center gap-3">
                    <span
                      className={`h-5 w-5 rounded-md border flex items-center justify-center shrink-0 transition-colors ${
                        unserviceableEnabled
                          ? 'bg-red-600 border-red-600 text-white'
                          : 'border-zinc-700 bg-zinc-950 text-transparent'
                      }`}
                    >
                      <Check className="h-3.5 w-3.5" />
                    </span>
                    <div>
                      <div className="text-sm sm:text-base font-bold text-white">
                        {lang === 'ar'
                          ? 'القارورات غير القابلة للصيانة'
                          : 'Extincteurs non réparables'}
                      </div>
                    </div>
                  </div>
                </button>

                {unserviceableEnabled && (
                  <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-zinc-800/80">
                    <span className="text-xs sm:text-sm font-semibold text-zinc-200">
                      {lang === 'ar'
                        ? 'عدد القارورات غير القابلة للصيانة:'
                        : 'Nombre d’extincteurs non réparables :'}
                    </span>
                    <div className="inline-flex items-center gap-1.5" dir="ltr">
                      <button
                        type="button"
                        onClick={() => stepUnserviceableQty(-1)}
                        aria-label={lang === 'ar' ? 'إنقاص العدد' : 'Diminuer'}
                        className="h-9 w-9 rounded-lg border border-zinc-700 bg-zinc-900 text-zinc-200 hover:bg-zinc-800 flex items-center justify-center"
                      >
                        <Minus className="h-4 w-4" />
                      </button>
                      <input
                        type="number"
                        min={1}
                        max={9999}
                        inputMode="numeric"
                        value={unserviceableCount}
                        onChange={(e) => {
                          setFormError(null);
                          setUnserviceableCount(e.target.value.replace(/[^\d]/g, '').slice(0, 4));
                        }}
                        className="w-20 h-9 rounded-lg border border-zinc-700 bg-zinc-950 text-center font-mono-tabular text-sm font-bold text-white focus:border-red-600 focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={() => stepUnserviceableQty(1)}
                        aria-label={lang === 'ar' ? 'زيادة العدد' : 'Augmenter'}
                        className="h-9 w-9 rounded-lg border border-zinc-700 bg-zinc-900 text-zinc-200 hover:bg-zinc-800 flex items-center justify-center"
                      >
                        <Plus className="h-4 w-4" />
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </form>
          ) : (
            <div className="space-y-4">
              {/* Delivery Status Banner when Sent (Server-Verified) */}
              {isSent && report && (
                <div className="rounded-xl border border-emerald-600/40 bg-emerald-950/30 px-4 py-3.5 text-xs space-y-1.5">
                  <div className="font-bold text-emerald-400 flex items-start gap-2 leading-relaxed">
                    <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
                    <span>
                      {serverVerifiedNotice ||
                        (lang === 'ar'
                          ? `تم التأكد عبر الخادم: تم إرسال ملف تقرير الصيانة فعلاً إلى بريد المؤسسة (${previewCompanyEmail}).`
                          : `Vérifié par le serveur : le rapport PDF a bien été envoyé à l’adresse de l’entreprise (${previewCompanyEmail}).`)}
                    </span>
                  </div>
                  <div className="text-zinc-300 flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span>
                      {lang === 'ar' ? 'اسم الملف:' : 'Fichier :'}{' '}
                      <strong className="text-white">
                        <BidiText text={report.pdf_display_filename} />
                      </strong>
                    </span>
                    <span>·</span>
                    <span dir="ltr" className="font-mono-tabular">
                      {formatSentAtAlgeria(report.sent_at)}
                    </span>
                  </div>
                </div>
              )}

              {/* Draft destination notice */}
              {!isSent && (
                <div className="rounded-xl border border-zinc-800 bg-zinc-950/70 px-4 py-3 text-xs text-zinc-300 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <Mail className="h-4 w-4 text-red-500 shrink-0" />
                    <span className="truncate">
                      {lang === 'ar' ? 'سيُرسل ملف PDF إلى بريد المؤسسة:' : 'Destinataire Gmail :'}{' '}
                      <strong dir="ltr" className="font-mono-tabular text-white">
                        {previewCompanyEmail || '—'}
                      </strong>
                    </span>
                  </div>
                  {!readOnlyArchive && (
                    <button
                      type="button"
                      disabled={sending || verifyingServerStatus}
                      onClick={() => {
                        setFormError(null);
                        setViewMode('form');
                      }}
                      className="inline-flex items-center gap-1.5 text-xs font-semibold text-red-400 hover:underline shrink-0"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                      <span>{lang === 'ar' ? 'تعديل الخيارات' : 'Modifier'}</span>
                    </button>
                  )}
                </div>
              )}

              {/* Clean Minimal Official A4 Preview Paper (1:1 match with generated PDF) */}
              <div
                dir="rtl"
                className="see-report-paper rounded-xl overflow-hidden shadow-lg p-5 sm:p-7 space-y-6"
              >
                {/* Official Header */}
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b-2 border-[#111111]">
                  <div className="flex items-center gap-3">
                    <BrandLogoMark size="md" showLabel tone="paper" />
                    <div className="space-y-0.5">
                      <div dir="ltr" className="text-right leading-tight">
                        <div className="font-display text-sm sm:text-base font-extrabold text-[#111111]">
                          ETS DJALOUDI FARES
                        </div>
                        <div className="text-[11px] font-semibold text-[#333333]">
                          service extincteurs est
                        </div>
                        <div className="text-[10px] font-normal text-[#555555]">
                          safety dz
                        </div>
                      </div>
                      <div className="text-[11px] font-medium text-[#444444]">
                        صيانة، إعادة تعبئة وتزويد معدات مكافحة الحرائق
                      </div>
                      <div className="text-[11px] text-[#666666]">قسنطينة، الجزائر</div>
                    </div>
                  </div>

                  <div className="text-[11px] text-[#222222] space-y-1 sm:text-left">
                    <div className="flex flex-wrap sm:justify-end items-baseline gap-1.5">
                      <strong className="text-[#111111]">الهاتف:</strong>
                      <span dir="ltr" className="font-mono-tabular font-semibold text-[#111111]">
                        +213 781 26 79 69
                      </span>
                      <span>/</span>
                      <span dir="ltr" className="font-mono-tabular font-semibold text-[#111111]">
                        +213 774 10 97 94
                      </span>
                    </div>
                    <div className="flex flex-wrap sm:justify-end items-baseline gap-1.5">
                      <strong className="text-[#111111]">البريد الإلكتروني:</strong>
                      <span dir="ltr" className="font-mono-tabular font-semibold text-[#111111]">
                        service.extincteurs.est@gmail.com
                      </span>
                    </div>
                    <div className="flex flex-wrap sm:justify-end items-baseline gap-1.5">
                      <strong className="text-[#111111]">المرجع:</strong>
                      <span dir="ltr" className="font-mono-tabular font-semibold text-[#111111]">
                        RPT-{previewOrderSerial}
                      </span>
                    </div>
                  </div>
                </div>

                {/* Simple Centered Document Title */}
                <div className="text-center space-y-1">
                  <div className="text-xl sm:text-2xl font-bold text-[#111111]">تقرير الصيانة</div>
                  <div className="text-xs text-[#555555]">
                    كشف رسمي يوثّق القطع المستبدلة وحالة قارورات الإطفاء الخاضعة للصيانة
                  </div>
                </div>

                {/* Clean Metadata Row (No boxes, phone strictly plain text) */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 py-3.5 border-y border-[#D4D4D8]">
                  <div>
                    <div className="text-[11px] font-semibold text-[#666666]">اسم المؤسسة</div>
                    <div className="text-sm font-bold text-[#111111] mt-0.5 break-words">
                      <BidiText text={previewCompanyName} />
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] font-semibold text-[#666666]">رقم الهاتف</div>
                    <div className="text-sm font-bold text-[#111111] mt-0.5">
                      <span dir="ltr" className="font-mono-tabular inline-block select-text">
                        {previewCompanyPhone}
                      </span>
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] font-semibold text-[#666666]">تاريخ التقرير</div>
                    <div className="text-sm font-bold text-[#111111] mt-0.5">
                      <span dir="ltr" className="font-mono-tabular inline-block">
                        {previewDateDmy}
                      </span>
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] font-semibold text-[#666666]">رقم الطلب</div>
                    <div className="text-sm font-bold text-[#111111] mt-0.5">
                      <span dir="ltr" className="font-mono-tabular inline-block">
                        {previewOrderSerial}
                      </span>
                    </div>
                  </div>
                </div>

                {/* Table 1: Replaced Parts (ONLY when selected) */}
                {previewHasParts && (
                  <div className="space-y-2.5">
                    <h4 className="text-sm font-bold text-[#111111]">القطع المستبدلة</h4>
                    <table className="w-full text-right border-collapse border border-[#D4D4D8] text-xs sm:text-sm">
                      <thead>
                        <tr className="bg-[#F4F4F5] border-b-2 border-[#111111] text-[#111111]">
                          <th className="py-2.5 px-3 text-center w-12 font-bold border-l border-[#D4D4D8]">
                            #
                          </th>
                          <th className="py-2.5 px-3 font-bold border-l border-[#D4D4D8]">
                            اسم القطعة المستبدلة
                          </th>
                          <th className="py-2.5 px-3 text-center w-24 font-bold">الكمية</th>
                        </tr>
                      </thead>
                      <tbody>
                        {previewParts.map((item, idx) => (
                          <tr key={item.key} className="border-t border-[#E4E4E7] bg-white">
                            <td className="py-2.5 px-3 text-center font-mono-tabular text-xs text-[#555555] border-l border-[#E4E4E7]">
                              {idx + 1}
                            </td>
                            <td className="py-2.5 px-3 font-medium text-[#111111] border-l border-[#E4E4E7]">
                              {getReplacedPartLabel(item.key, 'ar')}
                            </td>
                            <td className="py-2.5 px-3 text-center font-mono-tabular font-bold text-[#111111]">
                              {item.quantity}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                      <tfoot>
                        <tr className="bg-[#FAFAFA] border-t border-[#111111]">
                          <td
                            colSpan={2}
                            className="py-2.5 px-3 font-bold text-[#111111] border-l border-[#D4D4D8]"
                          >
                            إجمالي القطع المستبدلة
                          </td>
                          <td className="py-2.5 px-3 text-center font-mono-tabular font-bold text-[#111111]">
                            {previewTotalParts}
                          </td>
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                )}

                {/* Table 2: Unserviceable Cylinders (ONLY when selected — directly below Table 1) */}
                {previewHasUnserviceable && report && (
                  <div className="space-y-2.5">
                    <h4 className="text-sm font-bold text-[#111111]">القارورات غير القابلة للصيانة</h4>
                    <table className="w-full text-right border-collapse border border-[#D4D4D8] text-xs sm:text-sm">
                      <thead>
                        <tr className="bg-[#F4F4F5] border-b-2 border-[#111111] text-[#111111]">
                          <th className="py-2.5 px-3 font-bold border-l border-[#D4D4D8]">البيان</th>
                          <th className="py-2.5 px-3 text-center w-24 font-bold">العدد</th>
                        </tr>
                      </thead>
                      <tbody>
                        <tr className="bg-white border-t border-[#E4E4E7]">
                          <td className="py-3 px-3 border-l border-[#E4E4E7]">
                            <div className="font-bold text-[#111111]">
                              قارورات إطفاء غير قابلة للصيانة
                            </div>
                            <div className="text-[11px] text-[#555555] mt-0.5">
                              تم فحصها وتبيّن عدم صلاحيتها لإعادة التعبئة أو الصيانة وفق معايير السلامة.
                            </div>
                          </td>
                          <td className="py-3 px-3 text-center font-mono-tabular font-bold text-[#111111]">
                            {report.unserviceable_count}
                          </td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                )}

                {/* Official Footer */}
                <div className="pt-3.5 border-t border-[#111111] space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#333333]">
                    <span>
                      <strong dir="ltr" className="font-display text-[#111111]">
                        ETS DJALOUDI FARES
                      </strong>{' '}
                      <span dir="ltr" className="text-[10px] text-[#555555]">
                        (service extincteurs est)
                      </span>{' '}
                      — قسنطينة، الجزائر
                    </span>
                    <span dir="ltr" className="font-mono-tabular text-[#333333]">
                      +213 781 26 79 69 / +213 774 10 97 94
                    </span>
                  </div>
                  <p className="text-[10px] font-light text-[#666666] text-center">
                    منصة <span dir="ltr">SEE</span> تابعة لشركة{' '}
                    <span dir="ltr">ETS DJALOUDI FARES</span>
                  </p>
                </div>
              </div>
            </div>
          )}
          </OrderedStagePanel>
        </div>

        {/* Sticky Footer Actions (Zero Duplicate Buttons!) */}
        <div className="shrink-0 flex flex-wrap items-center justify-between gap-2.5 px-5 py-3.5 border-t border-zinc-800 bg-zinc-950/80">
          <button
            type="button"
            disabled={saving || sending}
            onClick={onClose}
            className="rounded-xl border border-zinc-700 bg-zinc-900 px-4 py-2.5 text-xs sm:text-sm font-semibold text-zinc-200 hover:bg-zinc-800 hover:text-white disabled:opacity-50 min-h-[42px]"
          >
            {viewMode === 'form'
              ? lang === 'ar'
                ? 'إلغاء'
                : 'Annuler'
              : lang === 'ar'
              ? 'إغلاق'
              : 'Fermer'}
          </button>

          {viewMode === 'form' ? (
            <button
              type="submit"
              form="maintenance-report-form"
              disabled={saving}
              className="inline-flex items-center justify-center gap-2 rounded-xl bg-red-600 px-5 py-2.5 text-xs sm:text-sm font-bold text-white hover:bg-red-700 disabled:opacity-60 min-h-[42px]"
            >
              <CheckCircle2 className="h-4 w-4" />
              <span>
                {saving
                  ? lang === 'ar'
                    ? 'جاري الحفظ...'
                    : 'Enregistrement...'
                  : lang === 'ar'
                  ? 'تأكيد التقرير'
                  : 'Confirmer le rapport'}
              </span>
            </button>
          ) : isSent && report ? null : (
            <button
              type="button"
              disabled={sending || verifyingServerStatus}
              onClick={handleConfirmAndSend}
              className="inline-flex items-center justify-center gap-2 rounded-xl bg-red-600 px-5 py-2.5 text-xs sm:text-sm font-bold text-white hover:bg-red-700 disabled:opacity-60 min-h-[42px]"
            >
              <Mail className="h-4 w-4" />
              <span>
                {sending
                  ? lang === 'ar'
                    ? 'جاري إنشاء PDF وإرساله...'
                    : 'Génération et envoi en cours...'
                  : verifyingServerStatus
                  ? lang === 'ar'
                    ? 'جاري التحقق عبر الخادم...'
                    : 'Vérification serveur...'
                  : lang === 'ar'
                  ? 'تأكيد التقرير وإرساله'
                  : 'Confirmer et envoyer le rapport'}
              </span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
