import {
  Building2,
  Check,
  CheckCircle2,
  Clock,
  Eye,
  EyeOff,
  Mail,
  MapPin,
  MessageSquareWarning,
  Phone,
  RefreshCw,
  X,
} from 'lucide-react';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { type Lang, type WilayaClientInfo } from '../i18n';
import { apiFetch } from '../lib/api';
import { BidiText } from './BidiText';

export interface AdminComplaintRecord {
  id: string;
  company_id: string;
  message: string;
  status: 'open' | 'resolved';
  created_at: string;
  resolved_at: string | null;
  resolved_by_user_id: string | null;
  resolved_by_name: string | null;
  company_name: string;
  company_phone: string;
  company_email: string;
  wilaya_code: string;
  company_type: 'public' | 'private';
  manager_name: string;
}

interface AdminComplaintsTabProps {
  lang: Lang;
  wilayas: WilayaClientInfo[];
  lastSocketTick: number;
  onNotifyOk: (msg: string) => void;
  onNotifyErr: (err: unknown) => void;
  onRefreshOverview: () => void;
}

function sanitizeTelHref(phone: string): string | null {
  const trimmed = phone.trim();
  if (!trimmed) return null;
  const hasPlus = trimmed.startsWith('+');
  const digits = trimmed.replace(/\D/g, '');
  if (digits.length < 6) return null;
  return `tel:${hasPlus ? '+' : ''}${digits}`;
}

function formatAlgeriaDateTime(iso: string | null): string {
  if (!iso) return '—';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso.slice(0, 16).replace('T', ' ');
  // Algeria is permanently UTC+1 (Africa/Algiers)
  const dz = new Date(dt.getTime() + 60 * 60 * 1000);
  const dd = String(dz.getUTCDate()).padStart(2, '0');
  const mm = String(dz.getUTCMonth() + 1).padStart(2, '0');
  const yyyy = dz.getUTCFullYear();
  const hh = String(dz.getUTCHours()).padStart(2, '0');
  const min = String(dz.getUTCMinutes()).padStart(2, '0');
  return `${dd}/${mm}/${yyyy} · ${hh}:${min}`;
}

export const AdminComplaintsTab: React.FC<AdminComplaintsTabProps> = ({
  lang,
  wilayas,
  lastSocketTick,
  onNotifyOk,
  onNotifyErr,
  onRefreshOverview,
}) => {
  const [statusFilter, setStatusFilter] = useState<'all' | 'open' | 'resolved'>('all');
  const [complaints, setComplaints] = useState<AdminComplaintRecord[]>([]);
  const [counts, setCounts] = useState({ total: 0, open: 0, resolved: 0 });
  const [loading, setLoading] = useState(true);
  const [expandedCompanies, setExpandedCompanies] = useState<Record<string, boolean>>({});
  const [confirmResolveTarget, setConfirmResolveTarget] = useState<AdminComplaintRecord | null>(null);
  const [resolving, setResolving] = useState(false);

  const toggleCompanyExpanded = useCallback((companyId: string) => {
    setExpandedCompanies((prev) => ({
      ...prev,
      [companyId]: !prev[companyId],
    }));
  }, []);

  const loadComplaints = useCallback(async () => {
    try {
      const res = await apiFetch<{
        complaints: AdminComplaintRecord[];
        counts: { total: number; open: number; resolved: number };
      }>(`/api/admin/complaints?status=${encodeURIComponent(statusFilter)}`);
      setComplaints(res.complaints);
      setCounts(res.counts);
    } catch (err) {
      onNotifyErr(err);
    } finally {
      setLoading(false);
    }
  }, [statusFilter, onNotifyErr]);

  useEffect(() => {
    loadComplaints();
  }, [loadComplaints, lastSocketTick]);

  const handleConfirmResolve = async () => {
    if (!confirmResolveTarget || resolving) return;
    const resolvedId = confirmResolveTarget.id;
    setResolving(true);
    try {
      await apiFetch(`/api/admin/complaints/${encodeURIComponent(resolvedId)}/resolve`, {
        method: 'PATCH',
      });
      setConfirmResolveTarget(null);
      setComplaints((prev) => prev.filter((c) => c.status === 'open' && c.id !== resolvedId));
      setCounts((prev) => ({
        ...prev,
        open: Math.max(0, prev.open - 1),
        resolved: prev.resolved + 1,
      }));
      onNotifyOk(
        lang === 'ar'
          ? 'تم تأكيد حل الشكوى والملاحظة بنجاح.'
          : 'Réclamation marquée comme résolue.'
      );
      if (statusFilter !== 'open') {
        setStatusFilter('open');
      } else {
        await loadComplaints();
      }
      onRefreshOverview();
    } catch (err) {
      onNotifyErr(err);
    } finally {
      setResolving(false);
    }
  };

  const resolveWilayaLabel = (code: string) => {
    const found = wilayas.find((w) => w.code === code);
    if (!found) return code;
    return `${found.code} - ${lang === 'ar' ? found.nameAr : found.nameFr}`;
  };

  const groupedComplaints = useMemo(() => {
    const map = new Map<
      string,
      {
        company_id: string;
        company_name: string;
        company_phone: string;
        company_email: string;
        wilaya_code: string;
        company_type: 'public' | 'private';
        manager_name: string;
        items: AdminComplaintRecord[];
        openCount: number;
        resolvedCount: number;
        latestCreatedAt: string;
      }
    >();

    for (const complaint of complaints) {
      let group = map.get(complaint.company_id);
      if (!group) {
        group = {
          company_id: complaint.company_id,
          company_name: complaint.company_name,
          company_phone: complaint.company_phone,
          company_email: complaint.company_email,
          wilaya_code: complaint.wilaya_code,
          company_type: complaint.company_type,
          manager_name: complaint.manager_name,
          items: [],
          openCount: 0,
          resolvedCount: 0,
          latestCreatedAt: complaint.created_at,
        };
        map.set(complaint.company_id, group);
      }
      group.items.push(complaint);
      if (complaint.status === 'open') {
        group.openCount += 1;
      } else {
        group.resolvedCount += 1;
      }
      if (complaint.created_at > group.latestCreatedAt) {
        group.latestCreatedAt = complaint.created_at;
      }
    }

    const groups = Array.from(map.values());
    for (const group of groups) {
      group.items.sort((a, b) => {
        if (a.status !== b.status) return a.status === 'open' ? -1 : 1;
        return b.created_at.localeCompare(a.created_at);
      });
    }

    groups.sort((a, b) => {
      const aHasOpen = a.openCount > 0 ? 0 : 1;
      const bHasOpen = b.openCount > 0 ? 0 : 1;
      if (aHasOpen !== bHasOpen) return aHasOpen - bHasOpen;
      return b.latestCreatedAt.localeCompare(a.latestCreatedAt);
    });

    return groups;
  }, [complaints]);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-xl sm:text-2xl font-bold text-white flex items-center gap-2.5">
            <MessageSquareWarning className="h-6 w-6 text-red-500 shrink-0" />
            <span>{lang === 'ar' ? 'الشكاوى والملاحظات' : 'Réclamations & Remarques'}</span>
          </h1>
        </div>

        <button
          type="button"
          onClick={() => {
            setLoading(true);
            void loadComplaints();
          }}
          className="inline-flex items-center gap-2 rounded-xl border border-zinc-800 bg-zinc-900 px-3.5 py-2 text-xs font-semibold text-zinc-200 hover:border-zinc-700 hover:text-white min-h-[40px]"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>{lang === 'ar' ? 'تحديث' : 'Actualiser'}</span>
        </button>
      </div>

      {/* Filter Bar */}
      <div className="flex flex-wrap items-center gap-2">
        {(
          [
            {
              key: 'all' as const,
              labelAr: `الكل (${counts.total})`,
              labelFr: `Toutes (${counts.total})`,
            },
            {
              key: 'open' as const,
              labelAr: `قيد المعالجة (${counts.open})`,
              labelFr: `En attente (${counts.open})`,
            },
            {
              key: 'resolved' as const,
              labelAr: `تم الحل (${counts.resolved})`,
              labelFr: `Résolues (${counts.resolved})`,
            },
          ] as const
        ).map((item) => (
          <button
            key={item.key}
            type="button"
            onClick={() => setStatusFilter(item.key)}
            className={`rounded-xl px-4 py-2 text-xs sm:text-sm font-semibold transition-colors min-h-[40px] ${
              statusFilter === item.key
                ? 'bg-red-600 text-white shadow-sm'
                : 'border border-zinc-800 bg-[#121216] text-zinc-300 hover:border-zinc-700 hover:text-white'
            }`}
          >
            {lang === 'ar' ? item.labelAr : item.labelFr}
          </button>
        ))}
      </div>

      {/* Complaints List */}
      {loading && complaints.length === 0 ? (
        <div className="rounded-2xl border border-zinc-800 bg-[#121216] p-10 text-center text-sm text-zinc-400">
          {lang === 'ar' ? 'جاري تحميل الشكاوى والملاحظات...' : 'Chargement des réclamations...'}
        </div>
      ) : complaints.length === 0 ? (
        <div className="rounded-2xl border border-zinc-800 bg-[#121216] p-10 text-center space-y-2">
          <MessageSquareWarning className="h-8 w-8 text-zinc-600 mx-auto" />
          <p className="text-sm font-semibold text-zinc-300">
            {lang === 'ar'
              ? 'لا توجد شكاوى او ملاحظات حالياً.'
              : 'Aucune réclamation ou remarque pour le moment.'}
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {groupedComplaints.map((group) => {
            const safeTelHref = sanitizeTelHref(group.company_phone);
            const hasOpen = group.openCount > 0;
            const isExpanded = Boolean(expandedCompanies[group.company_id]);

            return (
              <article
                key={group.company_id}
                className={`rounded-2xl border p-4 sm:p-5 transition-colors bg-[#121216] ${
                  isExpanded ? 'space-y-4 ' : ''
                }${hasOpen ? 'border-red-600/35' : 'border-emerald-500/40'}`}
              >
                {/* Company Header (shown once per institution) */}
                <div
                  className={`space-y-2.5 ${
                    isExpanded ? 'border-b border-zinc-800/80 pb-4' : ''
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2.5">
                    <div className="flex flex-wrap items-center gap-2.5 min-w-0">
                      <span className="inline-flex items-center gap-1.5 text-base font-bold text-white">
                        <Building2 className="h-4 w-4 text-red-500 shrink-0" />
                        <BidiText text={group.company_name} />
                      </span>

                      {group.items.length > 1 && (
                        <span className="inline-flex items-center rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-0.5 text-[11px] font-bold text-zinc-200 font-mono-tabular">
                          {lang === 'ar'
                            ? `${group.items.length} شكاوى`
                            : `${group.items.length} réclamations`}
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {group.openCount > 0 && (
                        <span className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-bold bg-amber-500/15 text-amber-300 border border-amber-500/30">
                          <Clock className="h-3.5 w-3.5" />
                          <span>
                            {lang === 'ar'
                              ? `قيد المعالجة (${group.openCount})`
                              : `En attente (${group.openCount})`}
                          </span>
                        </span>
                      )}
                      {group.resolvedCount > 0 && (
                        <span className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-bold bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          <span>
                            {lang === 'ar'
                              ? `تم الحل (${group.resolvedCount})`
                              : `Résolues (${group.resolvedCount})`}
                          </span>
                        </span>
                      )}

                      <button
                        type="button"
                        onClick={() => toggleCompanyExpanded(group.company_id)}
                        aria-expanded={isExpanded}
                        aria-label={
                          isExpanded
                            ? lang === 'ar'
                              ? `إخفاء شكاوى ${group.company_name}`
                              : `Masquer les réclamations de ${group.company_name}`
                            : lang === 'ar'
                            ? `إظهار شكاوى ${group.company_name}`
                            : `Afficher les réclamations de ${group.company_name}`
                        }
                        title={
                          isExpanded
                            ? lang === 'ar'
                              ? 'إخفاء الشكاوى'
                              : 'Masquer les réclamations'
                            : lang === 'ar'
                            ? 'عرض الشكاوى'
                            : 'Afficher les réclamations'
                        }
                        className={`inline-flex h-8 w-8 items-center justify-center rounded-lg border transition-colors cursor-pointer shrink-0 ${
                          isExpanded
                            ? 'border-red-500/45 bg-red-600/15 text-red-400 hover:bg-red-600/25'
                            : 'border-zinc-800 bg-zinc-900 text-zinc-400 hover:border-red-600/60 hover:text-white'
                        }`}
                      >
                        {isExpanded ? (
                          <Eye className="h-4 w-4" />
                        ) : (
                          <EyeOff className="h-4 w-4" />
                        )}
                      </button>
                    </div>
                  </div>

                  {/* Contact Details Grid: Phone (Call Button on Mobile / Plain Text on Desktop), Wilaya, Gmail */}
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-1 text-xs">
                    {/* Phone Number: Clickable Call Button ONLY on Mobile, Plain Text ONLY on Desktop */}
                    <div className="flex items-center gap-2 min-w-0">
                      {safeTelHref ? (
                        <a
                          href={safeTelHref}
                          className="sm:hidden inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-bold text-white hover:bg-emerald-700 active:bg-emerald-800 min-h-[40px] shadow-sm"
                        >
                          <Phone className="h-3.5 w-3.5 shrink-0" />
                          <span dir="ltr" className="font-mono-tabular">
                            {group.company_phone}
                          </span>
                          <span>{lang === 'ar' ? 'اتصال' : 'Appeler'}</span>
                        </a>
                      ) : (
                        <span className="sm:hidden inline-flex items-center gap-1.5 text-zinc-300 font-mono-tabular">
                          <Phone className="h-3.5 w-3.5 text-zinc-500 shrink-0" />
                          <span dir="ltr">{group.company_phone}</span>
                        </span>
                      )}

                      <span className="hidden sm:inline-flex items-center gap-1.5 text-zinc-200 select-text">
                        <Phone className="h-3.5 w-3.5 text-zinc-500 shrink-0" />
                        <span dir="ltr" className="font-mono-tabular">
                          {group.company_phone}
                        </span>
                      </span>
                    </div>

                    {/* Wilaya */}
                    <div className="flex items-center gap-1.5 text-zinc-300 min-w-0">
                      <MapPin className="h-3.5 w-3.5 text-zinc-500 shrink-0" />
                      <span className="truncate">{resolveWilayaLabel(group.wilaya_code)}</span>
                    </div>

                    {/* Gmail */}
                    <div className="flex items-center gap-1.5 text-zinc-300 min-w-0">
                      <Mail className="h-3.5 w-3.5 text-zinc-500 shrink-0" />
                      <span dir="ltr" className="truncate font-mono-tabular">
                        {group.company_email}
                      </span>
                    </div>
                  </div>
                </div>

                {/* All Complaints for this Company inside the same box */}
                {isExpanded && (
                  <div className="space-y-3">
                    {group.items.map((complaint) => {
                      const isResolved = complaint.status === 'resolved';

                      return (
                        <div
                          key={complaint.id}
                          className={`rounded-xl border p-3.5 sm:p-4 space-y-2.5 bg-zinc-950 ${
                            isResolved ? 'border-emerald-500/30' : 'border-amber-500/35'
                          }`}
                        >
                          {/* Per-complaint Status, Timestamp, and Individual Resolve Button */}
                          <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-zinc-800/70 pb-2.5">
                            <div className="flex flex-wrap items-center gap-2">
                              <span
                                className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-bold ${
                                  isResolved
                                    ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                                    : 'bg-amber-500/15 text-amber-300 border border-amber-500/30'
                                }`}
                              >
                                {isResolved ? (
                                  <>
                                    <CheckCircle2 className="h-3.5 w-3.5" />
                                    <span>{lang === 'ar' ? 'تم الحل' : 'Résolue'}</span>
                                  </>
                                ) : (
                                  <>
                                    <Clock className="h-3.5 w-3.5" />
                                    <span>{lang === 'ar' ? 'قيد المعالجة' : 'En attente'}</span>
                                  </>
                                )}
                              </span>

                              <span className="text-[11px] font-mono-tabular text-zinc-400">
                                {formatAlgeriaDateTime(complaint.created_at)}
                              </span>
                            </div>

                            {!isResolved && (
                              <button
                                type="button"
                                onClick={() => setConfirmResolveTarget(complaint)}
                                aria-label={
                                  lang === 'ar'
                                    ? `تأكيد حل شكوى ${complaint.company_name}`
                                    : `Résoudre la réclamation de ${complaint.company_name}`
                                }
                                title={lang === 'ar' ? 'تحديد كمشكلة محلولة' : 'Marquer comme résolue'}
                                className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-emerald-500/40 bg-emerald-500/15 px-3 py-1.5 text-xs font-bold text-emerald-300 hover:bg-emerald-500/25 active:scale-[0.97] transition-all min-h-[38px] shrink-0"
                              >
                                <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
                                <span>{lang === 'ar' ? 'تم الحل' : 'Résoudre'}</span>
                              </button>
                            )}
                          </div>

                          {/* Complaint Message */}
                          <p className="text-sm text-zinc-100 leading-relaxed whitespace-pre-wrap break-words">
                            <BidiText text={complaint.message} multiline />
                          </p>

                          {/* Per-complaint Resolution Info */}
                          {isResolved && (
                            <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[11px] text-emerald-400">
                              <span className="inline-flex items-center gap-1.5 font-semibold">
                                <CheckCircle2 className="h-3.5 w-3.5" />
                                <span>
                                  {lang === 'ar' ? (
                                    <>
                                      تم حل الشكوى
                                      {complaint.resolved_by_name ? (
                                        <>
                                          {' '}
                                          بواسطة <BidiText text={complaint.resolved_by_name} />
                                        </>
                                      ) : null}
                                    </>
                                  ) : (
                                    <>
                                      Résolue
                                      {complaint.resolved_by_name ? (
                                        <>
                                          {' '}
                                          par <BidiText text={complaint.resolved_by_name} />
                                        </>
                                      ) : null}
                                    </>
                                  )}
                                </span>
                              </span>
                              <span className="font-mono-tabular text-emerald-300/80">
                                {formatAlgeriaDateTime(complaint.resolved_at)}
                              </span>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}

      {/* Confirmation Modal for Resolving a Complaint */}
      {confirmResolveTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 backdrop-blur-xs p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="complaint-resolve-confirm-title"
          onClick={(e) => {
            if (e.target === e.currentTarget && !resolving) {
              setConfirmResolveTarget(null);
            }
          }}
        >
          <div className="w-full max-w-md max-h-[90dvh] overflow-y-auto overscroll-contain rounded-2xl border border-zinc-800 bg-[#121216] p-5 sm:p-6 shadow-2xl space-y-5 text-center">
            <h3
              id="complaint-resolve-confirm-title"
              className="font-display text-lg font-bold text-white border-b border-zinc-800 pb-3"
            >
              {lang === 'ar' ? 'التأكيد' : 'Confirmation'}
            </h3>

            <div className="space-y-2">
              <p className="text-sm text-zinc-200 leading-relaxed">
                {lang === 'ar'
                  ? 'هل تم فعلاً حل المشكل أو الملاحظة المقدمة من طرف المؤسسة؟'
                  : 'Confirmez-vous que ce problème ou cette remarque a bien été résolu(e) ?'}
              </p>
              <p className="text-xs font-bold text-red-400">
                <BidiText text={confirmResolveTarget.company_name} />
              </p>
              <p className="rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs text-zinc-300 line-clamp-2 break-words">
                <BidiText text={confirmResolveTarget.message} multiline />
              </p>
            </div>

            <div className="flex flex-col sm:grid sm:grid-cols-2 gap-2.5 pt-1">
              <button
                type="button"
                disabled={resolving}
                onClick={handleConfirmResolve}
                className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-emerald-500/40 bg-emerald-600 px-4 py-3 text-xs sm:text-[13px] font-bold text-white shadow-sm shadow-emerald-950/30 hover:bg-emerald-700 active:scale-[0.98] disabled:opacity-50 min-h-[46px] transition-all duration-150 cursor-pointer"
              >
                {resolving ? (
                  <RefreshCw className="h-4 w-4 shrink-0 animate-spin" />
                ) : (
                  <Check className="h-4 w-4 shrink-0" />
                )}
                <span>
                  {resolving
                    ? lang === 'ar'
                      ? 'جاري التأكيد...'
                      : 'Confirmation...'
                    : lang === 'ar'
                    ? 'نعم، تم حل المشكلة'
                    : 'Oui, problème résolu'}
                </span>
              </button>

              <button
                type="button"
                disabled={resolving}
                onClick={() => setConfirmResolveTarget(null)}
                className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-red-500/40 bg-red-600 px-4 py-3 text-xs sm:text-[13px] font-bold text-white shadow-sm shadow-red-950/30 hover:bg-red-700 active:scale-[0.98] disabled:opacity-50 min-h-[46px] transition-all duration-150 cursor-pointer"
              >
                <X className="h-4 w-4 shrink-0" />
                <span>
                  {lang === 'ar' ? 'لا، لم يتم حل المشكلة' : 'Non, pas encore résolu'}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
