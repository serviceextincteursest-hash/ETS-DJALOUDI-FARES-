import {
  Building2,
  Calendar,
  ChevronDown,
  ChevronUp,
  Eye,
  FileText,
  Mail,
  Phone,
  RefreshCw,
  Search,
} from 'lucide-react';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { Lang } from '../i18n';
import { apiFetch, type PaginationMeta } from '../lib/api';
import { resolveSmartInputDir } from '../lib/bidi';
import { BidiText } from './BidiText';
import {
  MaintenanceReportModal,
  type MaintenanceReportRecord,
} from './MaintenanceReportModal';
import { PaginationControls } from './PaginationControls';

interface CompanyReportGroup {
  company_id: string;
  company_name: string;
  company_phone: string;
  company_email: string;
  latest_sent_at: string | null;
  reports_count: number;
  unseen_count: number;
  reports: MaintenanceReportRecord[];
}

interface AdminMaintenanceReportsTabProps {
  lang: Lang;
  lastSocketTick: number;
  onNotifyErr: (err: unknown) => void;
  onReportsViewed?: () => void;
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

export const AdminMaintenanceReportsTab: React.FC<AdminMaintenanceReportsTabProps> = ({
  lang,
  lastSocketTick,
  onNotifyErr,
  onReportsViewed,
}) => {
  const [searchInput, setSearchInput] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<20 | 50 | 100>(20);
  const [pagination, setPagination] = useState<PaginationMeta>({
    page: 1,
    pageSize: 20,
    total: 0,
    totalPages: 1,
  });
  const [totalReports, setTotalReports] = useState(0);
  const [companies, setCompanies] = useState<CompanyReportGroup[]>([]);
  const [expandedCompanyId, setExpandedCompanyId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [previewReport, setPreviewReport] = useState<MaintenanceReportRecord | null>(null);
  const onReportsViewedRef = useRef(onReportsViewed);

  useEffect(() => {
    onReportsViewedRef.current = onReportsViewed;
  }, [onReportsViewed]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(searchInput.trim());
      setPage(1);
    }, 220);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  const loadReports = useCallback(async () => {
    try {
      const qs = new URLSearchParams({
        page: String(page),
        pageSize: String(pageSize),
      });
      if (debouncedQuery) {
        qs.set('q', debouncedQuery);
      }
      const res = await apiFetch<{
        companies: CompanyReportGroup[];
        totalReports: number;
        pagination: PaginationMeta;
      }>(`/api/admin/maintenance-reports?${qs.toString()}`);

      const groups = Array.isArray(res.companies) ? res.companies : [];
      setCompanies(groups);
      setTotalReports(res.totalReports ?? 0);
      setPagination(res.pagination);

      if (groups.some((c) => c.unseen_count > 0)) {
        apiFetch('/api/admin/maintenance-reports/mark-seen', { method: 'POST' })
          .then(() => {
            onReportsViewedRef.current?.();
          })
          .catch(() => {
            // Ignore silent badge clear failure
          });
      }
    } catch (err) {
      onNotifyErr(err);
    } finally {
      setLoading(false);
    }
  }, [page, pageSize, debouncedQuery, onNotifyErr]);

  useEffect(() => {
    void loadReports();
  }, [loadReports, lastSocketTick]);

  const handleReportsButtonClick = (company: CompanyReportGroup) => {
    if (company.reports.length === 1) {
      setPreviewReport(company.reports[0]);
      return;
    }
    setExpandedCompanyId((prev) => (prev === company.company_id ? null : company.company_id));
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-xl sm:text-2xl font-bold text-white flex items-center gap-2.5">
            <FileText className="h-6 w-6 text-red-500 shrink-0" />
            <span>{lang === 'ar' ? 'تقارير الصيانة' : 'Rapports de maintenance'}</span>
          </h1>
        </div>

        <button
          type="button"
          onClick={() => {
            setLoading(true);
            void loadReports();
          }}
          className="inline-flex items-center gap-2 rounded-xl border border-zinc-800 bg-zinc-900 px-3.5 py-2 text-xs font-semibold text-zinc-200 hover:border-zinc-700 hover:text-white min-h-[40px]"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>{lang === 'ar' ? 'تحديث' : 'Actualiser'}</span>
        </button>
      </div>

      {/* Search Bar (by Company Name or Phone) */}
      <div className="rounded-2xl border border-zinc-800 bg-[#121216] p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="relative flex-1 min-w-[220px] max-w-lg">
          <Search className="h-4 w-4 text-zinc-500 absolute top-3 start-3 pointer-events-none" />
          <input
            type="search"
            dir={resolveSmartInputDir(searchInput, lang)}
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder={
              lang === 'ar'
                ? 'ابحث باسم المؤسسة أو رقم الهاتف...'
                : 'Rechercher par nom d’entreprise ou téléphone...'
            }
            aria-label={
              lang === 'ar'
                ? 'البحث في تقارير الصيانة باسم المؤسسة أو رقم الهاتف'
                : 'Rechercher un rapport de maintenance'
            }
            className="w-full rounded-xl border border-zinc-800 bg-zinc-950 ps-9 pe-3 py-2 text-xs sm:text-sm text-white focus:border-red-600 focus:outline-none min-h-[40px]"
          />
        </div>
        <div className="text-xs font-semibold text-zinc-400">
          {lang === 'ar'
            ? `المؤسسات: ${pagination.total} · إجمالي التقارير: ${totalReports}`
            : `Entreprises : ${pagination.total} · Total des rapports : ${totalReports}`}
        </div>
      </div>

      {/* Company Cards Grouped List */}
      {loading ? (
        <div className="rounded-2xl border border-zinc-800 bg-[#121216] p-10 text-center text-sm text-zinc-400">
          {lang === 'ar' ? 'جاري تحميل تقارير الصيانة...' : 'Chargement des rapports...'}
        </div>
      ) : companies.length === 0 ? (
        <div className="rounded-2xl border border-zinc-800 bg-[#121216] p-10 text-center space-y-2">
          <FileText className="h-9 w-9 text-zinc-600 mx-auto" />
          <p className="text-sm font-semibold text-zinc-300">
            {debouncedQuery
              ? lang === 'ar'
                ? 'لا توجد تقارير مطابقة لنتيجة البحث.'
                : 'Aucun rapport ne correspond à votre recherche.'
              : lang === 'ar'
              ? 'لا توجد تقارير صيانة مرسلة بعد.'
              : 'Aucun rapport de maintenance envoyé pour le moment.'}
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {companies.map((company) => {
            const hasMultiple = company.reports.length > 1;
            const isExpanded = hasMultiple && expandedCompanyId === company.company_id;

            return (
              <div
                key={company.company_id}
                className="rounded-2xl border border-zinc-800 bg-[#121216] p-4 sm:p-5 space-y-3.5"
              >
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                  <div className="space-y-1.5 min-w-0">
                    <div className="flex items-center gap-2 text-sm sm:text-base font-bold text-white break-words">
                      <Building2 className="h-4 w-4 text-red-500 shrink-0" />
                      <BidiText text={company.company_name} />
                    </div>

                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-zinc-400">
                      {/* Strictly plain-text phone number (NEVER a link or button) */}
                      <span className="inline-flex items-center gap-1.5 text-zinc-300">
                        <Phone className="h-3.5 w-3.5 text-zinc-500 shrink-0" />
                        <span dir="ltr" className="font-mono-tabular select-text">
                          {company.company_phone}
                        </span>
                      </span>

                      <span className="inline-flex items-center gap-1.5 text-zinc-400">
                        <Mail className="h-3.5 w-3.5 text-zinc-500 shrink-0" />
                        <span dir="ltr" className="font-mono-tabular select-text">
                          {company.company_email}
                        </span>
                      </span>

                      <span className="inline-flex items-center gap-1.5 text-zinc-400">
                        <Calendar className="h-3.5 w-3.5 text-zinc-500 shrink-0" />
                        <span dir="ltr" className="font-mono-tabular">
                          {formatSentAtAlgeria(company.latest_sent_at)}
                        </span>
                      </span>
                    </div>
                  </div>

                  {/* Single "التقارير" Button: opens preview directly if 1 report, or toggles list if >1 */}
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => handleReportsButtonClick(company)}
                      className="inline-flex items-center justify-center gap-2 rounded-xl bg-red-600 px-4 py-2 text-xs sm:text-sm font-semibold text-white hover:bg-red-700 min-h-[40px]"
                    >
                      <FileText className="h-4 w-4 shrink-0" />
                      <span>
                        {lang === 'ar' ? 'التقارير' : 'Rapports'}
                        {hasMultiple ? ` (${company.reports.length})` : ''}
                      </span>
                      {hasMultiple &&
                        (isExpanded ? (
                          <ChevronUp className="h-4 w-4 shrink-0" />
                        ) : (
                          <ChevronDown className="h-4 w-4 shrink-0" />
                        ))}
                    </button>
                  </div>
                </div>

                {/* Expanded List when Company Has More Than 1 Report (تقرير 1، تقرير 2، تقرير 3...) */}
                {isExpanded && (
                  <div className="pt-3 border-t border-zinc-800/90 space-y-2">
                    {company.reports.map((report, index) => (
                      <button
                        key={report.id}
                        type="button"
                        onClick={() => setPreviewReport(report)}
                        className="w-full flex flex-wrap items-center justify-between gap-3 rounded-xl border border-zinc-800 bg-zinc-950/80 hover:border-red-600/60 hover:bg-zinc-900 px-4 py-3 text-start transition-colors"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <FileText className="h-4 w-4 text-red-500 shrink-0" />
                          <span className="text-xs sm:text-sm font-bold text-white">
                            {lang === 'ar' ? `تقرير ${index + 1}` : `Rapport ${index + 1}`}
                          </span>
                          <span
                            dir="ltr"
                            className="text-[11px] font-mono-tabular text-zinc-400 hidden sm:inline"
                          >
                            ({report.order_serial_number})
                          </span>
                        </div>

                        <div className="flex items-center gap-3 shrink-0">
                          <span className="inline-flex items-center gap-1.5 text-xs text-zinc-300">
                            <Calendar className="h-3.5 w-3.5 text-zinc-500 shrink-0" />
                            <span dir="ltr" className="font-mono-tabular">
                              {formatSentAtAlgeria(report.sent_at)}
                            </span>
                          </span>
                          <span className="inline-flex items-center gap-1 text-xs font-semibold text-red-400">
                            <Eye className="h-3.5 w-3.5" />
                            <span>{lang === 'ar' ? 'معاينة' : 'Aperçu'}</span>
                          </span>
                        </div>
                      </button>
                    ))}
                  </div>
                )}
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
          onPageSizeChange={(nextSize) => {
            setPageSize(nextSize);
            setPage(1);
          }}
        />
      )}

      {previewReport && (
        <MaintenanceReportModal
          lang={lang}
          mode="preview"
          orderId={previewReport.order_id}
          orderSerialNumber={previewReport.order_serial_number}
          companyName={previewReport.company_name}
          companyPhone={previewReport.company_phone}
          companyEmail={previewReport.company_email}
          initialReport={previewReport}
          readOnlyArchive
          onClose={() => setPreviewReport(null)}
          onNotifyErr={onNotifyErr}
        />
      )}
    </div>
  );
};
