import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  Calendar,
  CheckCircle2,
  Eye,
  Lock,
  RefreshCw,
  Scale,
  Search,
  User,
} from 'lucide-react';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { Lang } from '../i18n';
import { apiFetch, type PaginationMeta } from '../lib/api';
import { resolveSmartInputDir } from '../lib/bidi';
import {
  getAlgeriaTodayYmd,
  type DebtReceivableRecord,
  type DebtReceivableStatus,
  type DebtReceivableSummary,
  type DebtReceivableType,
} from '../lib/debtReceivable';
import { formatCentimesFr } from '../lib/invoiceMath';
import { BidiText } from './BidiText';
import { DebtReceivableAmount } from './DebtReceivableAmount';
import { DebtReceivableDetailsModal } from './DebtReceivableDetailsModal';
import { DebtReceivableWizardModal } from './DebtReceivableWizardModal';
import { PaginationControls } from './PaginationControls';

interface AdminDebtsReceivablesTabProps {
  lang: Lang;
  lastSocketTick: number;
  onNotifyOk: (message: string) => void;
  onNotifyErr: (err: unknown) => void;
}

function formatSettledAtAlgeria(iso: string | null): string {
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

export const AdminDebtsReceivablesTab: React.FC<AdminDebtsReceivablesTabProps> = ({
  lang,
  lastSocketTick,
  onNotifyOk,
  onNotifyErr,
}) => {
  const isAr = lang === 'ar';

  const [searchInput, setSearchInput] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState<'all' | DebtReceivableType>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | DebtReceivableStatus>('all');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<20 | 50 | 100>(20);
  const [pagination, setPagination] = useState<PaginationMeta>({
    page: 1,
    pageSize: 20,
    total: 0,
    totalPages: 1,
  });

  const [records, setRecords] = useState<DebtReceivableRecord[]>([]);
  const [summary, setSummary] = useState<DebtReceivableSummary>({
    total_count: 0,
    active_debt_count: 0,
    active_debt_known_centimes: 0,
    active_debt_unpriced_records: 0,
    active_receivable_count: 0,
    active_receivable_known_centimes: 0,
    active_receivable_unpriced_records: 0,
    settled_count: 0,
  });
  const [todayYmd, setTodayYmd] = useState<string>(() => getAlgeriaTodayYmd());
  const [loading, setLoading] = useState<boolean>(true);

  const [creatingType, setCreatingType] = useState<DebtReceivableType | null>(null);
  const [detailsRecord, setDetailsRecord] = useState<DebtReceivableRecord | null>(null);
  const [editingRecord, setEditingRecord] = useState<DebtReceivableRecord | null>(null);
  const [confirmSettleRecord, setConfirmSettleRecord] =
    useState<DebtReceivableRecord | null>(null);
  const [settlingId, setSettlingId] = useState<string | null>(null);

  const onNotifyErrRef = useRef(onNotifyErr);
  useEffect(() => {
    onNotifyErrRef.current = onNotifyErr;
  }, [onNotifyErr]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(searchInput.trim());
      setPage(1);
    }, 220);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  const loadRecords = useCallback(async () => {
    try {
      const qs = new URLSearchParams({
        page: String(page),
        pageSize: String(pageSize),
        entryType: typeFilter,
        status: statusFilter,
      });
      if (debouncedQuery) {
        qs.set('q', debouncedQuery);
      }

      const res = await apiFetch<{
        records: DebtReceivableRecord[];
        pagination: PaginationMeta;
        summary?: DebtReceivableSummary;
        todayYmd?: string;
      }>(`/api/admin/debts-receivables?${qs.toString()}`);

      const loaded = Array.isArray(res.records) ? res.records : [];
      setRecords(loaded);
      if (res.pagination) setPagination(res.pagination);
      if (res.summary) setSummary(res.summary);
      if (res.todayYmd) setTodayYmd(res.todayYmd);

      // Keep open details modal fresh if updated via WebSocket
      setDetailsRecord((prev) => {
        if (!prev) return null;
        const fresh = loaded.find((r) => r.id === prev.id);
        return fresh || prev;
      });
    } catch (err) {
      onNotifyErrRef.current(err);
    } finally {
      setLoading(false);
    }
  }, [page, pageSize, typeFilter, statusFilter, debouncedQuery]);

  useEffect(() => {
    void loadRecords();
  }, [loadRecords, lastSocketTick]);

  const handleConfirmSettle = async () => {
    if (!confirmSettleRecord || settlingId) return;
    const target = confirmSettleRecord;
    setSettlingId(target.id);
    try {
      const res = await apiFetch<{
        record: DebtReceivableRecord;
        summary?: DebtReceivableSummary;
      }>(`/api/admin/debts-receivables/${encodeURIComponent(target.id)}/settle`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      setConfirmSettleRecord(null);
      if (res.summary) setSummary(res.summary);
      onNotifyOk(
        target.entry_type === 'debt'
          ? isAr
            ? `تم تأكيد دفع الدين للمورّد «${target.party_name}».`
            : `Paiement de la dette confirmé pour « ${target.party_name} ».`
          : isAr
          ? `تم تأكيد تحصيل المستحق من «${target.party_name}».`
          : `Encaissement de la créance confirmé pour « ${target.party_name} ».`
      );
      await loadRecords();
    } catch (err) {
      onNotifyErr(err);
    } finally {
      setSettlingId(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-2.5">
          <Scale className="h-6 w-6 text-red-500 shrink-0" />
          <h1 className="font-display text-2xl font-bold text-white">
            {isAr ? 'الديون و المستحقات' : 'Dettes & Créances'}
          </h1>
        </div>

        <button
          type="button"
          onClick={() => void loadRecords()}
          className="inline-flex items-center gap-2 rounded-xl border border-zinc-800 bg-[#121216] px-3.5 py-2.5 text-xs font-semibold text-zinc-200 hover:border-red-600/60 hover:text-white transition-colors min-h-[42px]"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin text-red-500' : ''}`} />
          <span>{isAr ? 'تحديث' : 'Actualiser'}</span>
        </button>
      </div>

      {/* Primary Dual Action Buttons: Two Distinct Shapes, Colors & Styles */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        {/* Button 1: ديون (Solid Crimson, Rounded-2xl, Outbound Obligation) */}
        <button
          type="button"
          onClick={() => setCreatingType('debt')}
          className="group rounded-2xl bg-red-600 hover:bg-red-700 px-5 py-4 text-start text-white shadow-lg shadow-red-950/35 transition-all flex items-center justify-between gap-4 min-h-[72px]"
        >
          <div className="flex items-center gap-3.5 min-w-0">
            <div className="h-11 w-11 rounded-2xl bg-black/20 border border-white/20 flex items-center justify-center shrink-0">
              <ArrowUpRight className="h-5 w-5 text-white" />
            </div>
            <div className="font-display text-base sm:text-lg font-extrabold text-white">
              {isAr ? 'ديون' : 'Dettes'}
            </div>
          </div>
          <span className="shrink-0 text-xs font-bold bg-black/20 rounded-xl px-3 py-1.5 text-white">
            {isAr ? '+ تسجيل' : '+ Ajouter'}
          </span>
        </button>

        {/* Button 2: مستحقات (Dashed Outlined Emerald Card Style, Rounded-lg, Inbound Receivable) */}
        <button
          type="button"
          onClick={() => setCreatingType('receivable')}
          className="group rounded-lg border-2 border-dashed border-emerald-500/75 bg-emerald-600/10 hover:bg-emerald-600/20 px-5 py-4 text-start transition-all flex items-center justify-between gap-4 min-h-[72px]"
        >
          <div className="flex items-center gap-3.5 min-w-0">
            <div className="h-11 w-11 rounded-lg border border-emerald-500/50 bg-emerald-600/15 flex items-center justify-center shrink-0">
              <ArrowDownLeft className="h-5 w-5 text-emerald-400" />
            </div>
            <div className="font-display text-base sm:text-lg font-extrabold text-emerald-300">
              {isAr ? 'مستحقات' : 'Créances'}
            </div>
          </div>
          <span className="shrink-0 text-xs font-bold border border-emerald-500/50 bg-emerald-600/15 rounded-lg px-3 py-1.5 text-emerald-300">
            {isAr ? '+ تسجيل' : '+ Ajouter'}
          </span>
        </button>
      </div>

      {/* Real Database Summary Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
        <div className="rounded-xl border border-zinc-800 bg-[#121216] p-4 space-y-1">
          <div className="text-xs font-semibold text-zinc-400">
            {isAr ? 'ديون نشطة (غير مدفوعة)' : 'Dettes actives'}
          </div>
          <div className="flex items-baseline justify-between gap-2">
            <bdi
              dir="ltr"
              className="bidi-ltr-isolate text-lg font-mono-tabular font-bold text-red-400 whitespace-nowrap"
            >
              {formatCentimesFr(summary.active_debt_known_centimes)} DZD
            </bdi>
            <span className="text-xs font-mono-tabular text-zinc-400">
              {isAr ? `${summary.active_debt_count} عملية` : `${summary.active_debt_count} op.`}
            </span>
          </div>
          {summary.active_debt_unpriced_records > 0 && (
            <div className="text-[11px] text-zinc-500">
              {isAr
                ? `تشمل ${summary.active_debt_unpriced_records} عملية بها أصناف غير مسعّرة`
                : `Inclut ${summary.active_debt_unpriced_records} op. avec articles non chiffrés`}
            </div>
          )}
        </div>

        <div className="rounded-xl border border-zinc-800 bg-[#121216] p-4 space-y-1">
          <div className="text-xs font-semibold text-zinc-400">
            {isAr ? 'مستحقات نشطة (غير محصّلة)' : 'Créances actives'}
          </div>
          <div className="flex items-baseline justify-between gap-2">
            <bdi
              dir="ltr"
              className="bidi-ltr-isolate text-lg font-mono-tabular font-bold text-emerald-400 whitespace-nowrap"
            >
              {formatCentimesFr(summary.active_receivable_known_centimes)} DZD
            </bdi>
            <span className="text-xs font-mono-tabular text-zinc-400">
              {isAr
                ? `${summary.active_receivable_count} عملية`
                : `${summary.active_receivable_count} op.`}
            </span>
          </div>
          {summary.active_receivable_unpriced_records > 0 && (
            <div className="text-[11px] text-zinc-500">
              {isAr
                ? `تشمل ${summary.active_receivable_unpriced_records} عملية بها أصناف غير مسعّرة`
                : `Inclut ${summary.active_receivable_unpriced_records} op. avec articles non chiffrés`}
            </div>
          )}
        </div>

        <div className="rounded-xl border border-zinc-800 bg-[#121216] p-4 space-y-1">
          <div className="text-xs font-semibold text-zinc-400">
            {isAr ? 'العمليات المقفلة (تم الدفع / التحصيل)' : 'Opérations soldées'}
          </div>
          <div className="flex items-baseline justify-between gap-2">
            <span dir="ltr" className="text-lg font-mono-tabular font-bold text-white">
              {summary.settled_count}
            </span>
            <span className="text-xs font-mono-tabular text-zinc-400">
              {isAr ? `من أصل ${summary.total_count}` : `sur ${summary.total_count}`}
            </span>
          </div>
        </div>
      </div>

      {/* Search & Filters Bar */}
      <div className="rounded-2xl border border-zinc-800 bg-[#121216] p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="relative flex-1 min-w-[220px]">
          <Search className="h-4 w-4 text-zinc-500 absolute top-1/2 -translate-y-1/2 start-3.5 pointer-events-none" />
          <input
            type="text"
            dir={resolveSmartInputDir(searchInput, lang)}
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            aria-label={isAr ? 'بحث' : 'Rechercher'}
            className="w-full h-10 rounded-xl border border-zinc-800 bg-zinc-950 ps-10 pe-3.5 text-xs sm:text-sm text-white focus:border-red-600 focus:outline-none"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Nature Filter */}
          <div className="flex items-center gap-1 p-1 rounded-xl border border-zinc-800 bg-zinc-950">
            {(
              [
                { id: 'all', labelAr: 'الكل', labelFr: 'Tout' },
                { id: 'debt', labelAr: 'ديون', labelFr: 'Dettes' },
                { id: 'receivable', labelAr: 'مستحقات', labelFr: 'Créances' },
              ] as const
            ).map((opt) => {
              const active = typeFilter === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    setTypeFilter(opt.id);
                    setPage(1);
                  }}
                  className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                    active
                      ? 'bg-red-600 text-white'
                      : 'text-zinc-300 hover:text-white'
                  }`}
                >
                  {isAr ? opt.labelAr : opt.labelFr}
                </button>
              );
            })}
          </div>

          {/* Status Filter */}
          <div className="flex items-center gap-1 p-1 rounded-xl border border-zinc-800 bg-zinc-950">
            {(
              [
                { id: 'all', labelAr: 'كافة الحالات', labelFr: 'Tous statuts' },
                { id: 'active', labelAr: 'نشطة', labelFr: 'Actives' },
                { id: 'settled', labelAr: 'مدفوعة / محصّلة', labelFr: 'Soldées' },
              ] as const
            ).map((opt) => {
              const active = statusFilter === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    setStatusFilter(opt.id);
                    setPage(1);
                  }}
                  className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                    active
                      ? 'bg-emerald-600 text-white'
                      : 'text-zinc-300 hover:text-white'
                  }`}
                >
                  {isAr ? opt.labelAr : opt.labelFr}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Recorded Operations Cards Grid */}
      {loading ? (
        <div className="rounded-2xl border border-zinc-800 bg-[#121216] p-10 text-center text-sm text-zinc-400">
          {isAr ? 'جاري تحميل الديون والمستحقات...' : 'Chargement des opérations...'}
        </div>
      ) : records.length === 0 ? (
        <div className="rounded-2xl border border-zinc-800 bg-[#121216] p-10 text-center space-y-2">
          <Scale className="h-9 w-9 text-zinc-600 mx-auto" />
          <p className="text-sm font-semibold text-zinc-300">
            {debouncedQuery || typeFilter !== 'all' || statusFilter !== 'all'
              ? isAr
                ? 'لا توجد عمليات مطابقة للبحث أو الفلتر.'
                : 'Aucune opération ne correspond à ces critères.'
              : isAr
              ? 'لا توجد ديون أو مستحقات مسجلة بعد.'
              : 'Aucune dette ou créance enregistrée pour le moment.'}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4 see-stagger-grid">
          {records.map((rec) => {
            const isDebt = rec.entry_type === 'debt';
            const isSettled = rec.status === 'settled';
            const settledLabel = isDebt
              ? isAr
                ? 'تم الدفع'
                : 'Payée'
              : isAr
              ? 'تم التحصيل'
              : 'Encaissée';

            return (
              <div
                key={rec.id}
                className={`p-4 flex flex-col justify-between gap-3.5 transition-all ${
                  isSettled
                    ? isDebt
                      ? 'rounded-2xl border-2 border-red-500/75 bg-red-600/10'
                      : 'rounded-lg border-2 border-emerald-500/75 bg-emerald-600/10'
                    : isDebt
                    ? 'rounded-2xl border border-red-600/35 bg-[#121216] see-card-lift'
                    : 'rounded-lg border border-emerald-600/35 bg-[#121216] see-card-lift'
                }`}
              >
                {/* Card Top: Date on Top + Nature + Modified Marker (Only if Edited!) */}
                <div className="space-y-3 min-w-0">
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-zinc-800/80">
                    <div className="flex items-center gap-1.5 text-xs font-mono-tabular font-bold text-zinc-200">
                      <Calendar className="h-3.5 w-3.5 text-zinc-400 shrink-0" />
                      <span dir="ltr">{rec.entry_date_dmy}</span>
                    </div>

                    <div className="flex items-center gap-2 text-xs">
                      <span
                        className={`font-bold ${
                          isDebt ? 'text-red-400' : 'text-emerald-400'
                        }`}
                      >
                        {isDebt
                          ? isAr
                            ? 'ديون'
                            : 'Dette'
                          : isAr
                          ? 'مستحقات'
                          : 'Créance'}
                      </span>

                      {rec.is_edited && (
                        <>
                          <span aria-hidden="true" className="text-zinc-500">
                            ·
                          </span>
                          <span className="font-bold text-sky-400">
                            {isAr ? 'معدّلة' : 'Modifiée'}
                          </span>
                        </>
                      )}
                    </div>
                  </div>

                  {/* Settled Banner Inside Card When Paid / Collected */}
                  {isSettled && (
                    <div
                      className={`px-3 py-2 flex items-center justify-between gap-2 text-xs ${
                        isDebt
                          ? 'rounded-xl border border-red-500/50 bg-red-600/15'
                          : 'rounded-lg border border-emerald-500/45 bg-emerald-600/15'
                      }`}
                    >
                      <span
                        className={`inline-flex items-center gap-1.5 font-extrabold ${
                          isDebt ? 'text-red-300' : 'text-emerald-300'
                        }`}
                      >
                        <CheckCircle2
                          className={`h-4 w-4 shrink-0 ${
                            isDebt ? 'text-red-400' : 'text-emerald-400'
                          }`}
                        />
                        <span>{settledLabel}</span>
                      </span>
                      <span
                        dir="ltr"
                        className="inline-flex items-center gap-1 text-[11px] font-mono-tabular text-zinc-300"
                      >
                        <Lock
                          className={`h-3 w-3 shrink-0 ${
                            isDebt ? 'text-red-400' : 'text-emerald-400'
                          }`}
                        />
                        <span>{formatSettledAtAlgeria(rec.settled_at)}</span>
                      </span>
                    </div>
                  )}

                  {/* Party Name + Role */}
                  <div className="space-y-1 min-w-0">
                    <div className="flex items-center gap-1.5 text-[11px] text-zinc-400">
                      <User className="h-3.5 w-3.5 shrink-0" />
                      <span>
                        {isDebt
                          ? isAr
                            ? 'المورّد (الدائن)'
                            : 'Fournisseur (créditeur)'
                          : isAr
                          ? 'المدين (الآخذ للسلعة)'
                          : 'Débiteur (client)'}
                      </span>
                    </div>
                    <h2 className="text-base font-bold text-white truncate">
                      <BidiText text={rec.party_name} />
                    </h2>
                  </div>

                  {/* Items & Price Summary */}
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs pt-1">
                    <span className="text-zinc-400 font-mono-tabular">
                      {isAr
                        ? `${rec.items_count} منتج · ${rec.total_quantity} قطعة`
                        : `${rec.items_count} art. · ${rec.total_quantity} u.`}
                    </span>
                    <DebtReceivableAmount
                      knownTotalCentimes={rec.known_total_centimes}
                      unpricedItemsCount={rec.unpriced_items_count}
                      itemsCount={rec.items_count}
                      lang={lang}
                      className={`font-bold ${isDebt ? 'text-red-400' : 'text-emerald-400'}`}
                    />
                  </div>
                </div>

                {/* Card Bottom Actions */}
                <div className="pt-3 border-t border-zinc-800/80 flex flex-wrap items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => setDetailsRecord(rec)}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 py-2 text-xs font-semibold text-zinc-200 hover:border-zinc-700 hover:text-white transition-colors"
                  >
                    <Eye className="h-3.5 w-3.5 text-zinc-400" />
                    <span>{isAr ? 'عرض التفاصيل' : 'Afficher les détails'}</span>
                  </button>

                  {!isSettled && (
                    <button
                      type="button"
                      onClick={() => setConfirmSettleRecord(rec)}
                      className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-bold text-white transition-colors ${
                        isDebt
                          ? 'bg-red-600 hover:bg-red-700'
                          : 'bg-emerald-600 hover:bg-emerald-700'
                      }`}
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      <span>
                        {isDebt
                          ? isAr
                            ? 'تم دفع الديون'
                            : 'Dette payée'
                          : isAr
                          ? 'تحصيل المستحقات'
                          : 'Créance encaissée'}
                      </span>
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {pagination.total > 0 && (
        <PaginationControls
          lang={lang}
          pagination={pagination}
          onPageChange={setPage}
          onPageSizeChange={(size) => {
            setPageSize(size);
            setPage(1);
          }}
        />
      )}

      {/* Creation Modal */}
      {creatingType && (
        <DebtReceivableWizardModal
          key={`create-${creatingType}-${todayYmd}`}
          lang={lang}
          entryType={creatingType}
          defaultTodayYmd={todayYmd}
          onClose={() => setCreatingType(null)}
          onSaved={({ record, summary: nextSummary }) => {
            setCreatingType(null);
            if (nextSummary) setSummary(nextSummary);
            onNotifyOk(
              record.entry_type === 'debt'
                ? isAr
                  ? `تم تسجيل الدين للمورّد «${record.party_name}» بنجاح.`
                  : `Dette enregistrée pour « ${record.party_name} ».`
                : isAr
                ? `تم تسجيل المستحقات على «${record.party_name}» بنجاح.`
                : `Créance enregistrée pour « ${record.party_name} ».`
            );
            void loadRecords();
          }}
        />
      )}

      {/* Details Modal */}
      {detailsRecord && (
        <DebtReceivableDetailsModal
          lang={lang}
          record={detailsRecord}
          onClose={() => setDetailsRecord(null)}
          onEdit={(rec) => {
            if (rec.status === 'settled') return;
            setDetailsRecord(null);
            setEditingRecord(rec);
          }}
        />
      )}

      {/* Edit Modal (Unsettled Only) */}
      {editingRecord && editingRecord.status === 'active' && (
        <DebtReceivableWizardModal
          key={`edit-${editingRecord.id}-${editingRecord.updated_at}`}
          lang={lang}
          entryType={editingRecord.entry_type}
          initialRecord={editingRecord}
          defaultTodayYmd={todayYmd}
          onClose={() => setEditingRecord(null)}
          onSaved={({ record, summary: nextSummary, changed }) => {
            setEditingRecord(null);
            if (nextSummary) setSummary(nextSummary);
            if (changed) {
              onNotifyOk(
                isAr
                  ? `تم تحديث تفاصيل العملية الخاصة بـ «${record.party_name}».`
                  : `Opération mise à jour pour « ${record.party_name} ».`
              );
              void loadRecords();
            }
          }}
        />
      )}

      {/* Settlement Confirmation Modal */}
      {confirmSettleRecord && (
        <div
          className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => {
            if (!settlingId) setConfirmSettleRecord(null);
          }}
        >
          <div
            className="w-full max-w-md rounded-2xl border border-zinc-700 bg-[#121216] p-5 space-y-4 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start gap-3">
              <div
                className={`h-10 w-10 rounded-xl flex items-center justify-center shrink-0 border ${
                  confirmSettleRecord.entry_type === 'debt'
                    ? 'bg-red-600/15 border-red-600/40 text-red-400'
                    : 'bg-emerald-600/15 border-emerald-600/40 text-emerald-400'
                }`}
              >
                <AlertTriangle className="h-5 w-5" />
              </div>
              <div className="space-y-1 min-w-0">
                <h3 className="font-display text-base font-bold text-white">
                  {confirmSettleRecord.entry_type === 'debt'
                    ? isAr
                      ? 'تأكيد دفع الديون'
                      : 'Confirmer le paiement de la dette'
                    : isAr
                    ? 'تأكيد تحصيل المستحقات'
                    : 'Confirmer l’encaissement de la créance'}
                </h3>
                <p className="text-xs text-zinc-300 leading-relaxed">
                  {confirmSettleRecord.entry_type === 'debt'
                    ? isAr
                      ? `هل أنت متأكد من تأكيد دفع الدين الخاص بالمورّد «${confirmSettleRecord.party_name}» بتاريخ ${confirmSettleRecord.entry_date_dmy}؟`
                      : `Confirmer que la dette envers « ${confirmSettleRecord.party_name} » du ${confirmSettleRecord.entry_date_dmy} est payée ?`
                    : isAr
                    ? `هل أنت متأكد من تأكيد تحصيل المستحقات من «${confirmSettleRecord.party_name}» بتاريخ ${confirmSettleRecord.entry_date_dmy}؟`
                    : `Confirmer que la créance de « ${confirmSettleRecord.party_name} » du ${confirmSettleRecord.entry_date_dmy} est encaissée ?`}
                </p>
              </div>
            </div>

            <div className="rounded-xl border border-zinc-800 bg-zinc-950/70 p-3 space-y-1.5 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="text-zinc-400">
                  {isAr ? 'عدد المنتجات:' : 'Produits :'}
                </span>
                <span className="font-mono-tabular font-bold text-white">
                  {confirmSettleRecord.items_count}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-zinc-400">
                  {isAr ? 'الإجمالي المسعّر:' : 'Montant chiffré :'}
                </span>
                <DebtReceivableAmount
                  knownTotalCentimes={confirmSettleRecord.known_total_centimes}
                  unpricedItemsCount={confirmSettleRecord.unpriced_items_count}
                  itemsCount={confirmSettleRecord.items_count}
                  lang={lang}
                  className="font-bold text-emerald-400"
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={Boolean(settlingId)}
                onClick={() => setConfirmSettleRecord(null)}
                className="rounded-xl border border-zinc-800 bg-zinc-950 px-4 py-2 text-xs font-semibold text-zinc-200 hover:text-white disabled:opacity-50 transition-colors"
              >
                {isAr ? 'إلغاء' : 'Annuler'}
              </button>
              <button
                type="button"
                disabled={Boolean(settlingId)}
                onClick={() => void handleConfirmSettle()}
                className={`inline-flex items-center gap-1.5 rounded-xl px-5 py-2 text-xs font-bold text-white disabled:opacity-50 transition-colors ${
                  confirmSettleRecord.entry_type === 'debt'
                    ? 'bg-red-600 hover:bg-red-700'
                    : 'bg-emerald-600 hover:bg-emerald-700'
                }`}
              >
                <CheckCircle2 className="h-3.5 w-3.5" />
                <span>
                  {settlingId
                    ? isAr
                      ? 'جاري التأكيد...'
                      : 'Confirmation...'
                    : isAr
                    ? 'تأكيد'
                    : 'Confirmer'}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
