import {
  Building2,
  Download,
  Eye,
  FileText,
  Files,
  Pencil,
  Plus,
  Printer,
  Receipt,
  RefreshCw,
  Search,
} from 'lucide-react';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { Lang } from '../i18n';
import { apiFetch, type PaginationMeta } from '../lib/api';
import { resolveSmartInputDir } from '../lib/bidi';
import {
  formatCentimesFr,
  type FinancialPaperDocumentKind,
} from '../lib/invoiceMath';
import { useIsDesktopComputer } from '../lib/invoicePrint';
import {
  buildAdminPdfUrlForTicket,
  getCachedAdminPdfTicket,
  getDirectDownloadAnchorProps,
  openUrlInPrintTab,
  prefetchAdminPdfTicket,
  useAdminPdfTicket,
} from '../lib/pdfDownload';
import { BidiText } from './BidiText';
import {
  downloadFinancialPaperPdf,
  FinancialPaperModal,
  type FinancialPaperRecord,
} from './FinancialPaperModal';
import { PaginationControls } from './PaginationControls';

interface AdminFinancialPapersTabProps {
  lang: Lang;
  lastSocketTick: number;
  onNotifyOk: (message: string) => void;
  onNotifyErr: (err: unknown) => void;
}

export const AdminFinancialPapersTab: React.FC<AdminFinancialPapersTabProps> = ({
  lang,
  lastSocketTick,
  onNotifyOk,
  onNotifyErr,
}) => {
  const isAr = lang === 'ar';
  const isDesktopComputer = useIsDesktopComputer();
  const pdfTicket = useAdminPdfTicket();

  const [searchInput, setSearchInput] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [kindFilter, setKindFilter] = useState<'all' | FinancialPaperDocumentKind>('all');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<20 | 50 | 100>(20);
  const [pagination, setPagination] = useState<PaginationMeta>({
    page: 1,
    pageSize: 20,
    total: 0,
    totalPages: 1,
  });

  const [papers, setPapers] = useState<FinancialPaperRecord[]>([]);
  const [counts, setCounts] = useState({ total: 0, invoices: 0, proformas: 0 });
  const [currentYear, setCurrentYear] = useState<string>(() => String(new Date().getFullYear()));
  const [loading, setLoading] = useState<boolean>(true);

  const [createOpen, setCreateOpen] = useState<boolean>(false);
  const [editingPaper, setEditingPaper] = useState<FinancialPaperRecord | null>(null);
  const [previewPaper, setPreviewPaper] = useState<FinancialPaperRecord | null>(null);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [printingId, setPrintingId] = useState<string | null>(null);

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

  const loadPapers = useCallback(async () => {
    try {
      const qs = new URLSearchParams({
        page: String(page),
        pageSize: String(pageSize),
        documentKind: kindFilter,
      });
      if (debouncedQuery) {
        qs.set('q', debouncedQuery);
      }

      const res = await apiFetch<{
        papers: FinancialPaperRecord[];
        pagination: PaginationMeta;
        currentYear?: string;
        counts?: { total: number; invoices: number; proformas: number };
      }>(`/api/admin/financial-papers?${qs.toString()}`);

      const loadedPapers = Array.isArray(res.papers) ? res.papers : [];
      setPapers(loadedPapers);
      if (res.pagination) setPagination(res.pagination);
      if (res.currentYear) setCurrentYear(res.currentYear);
      if (res.counts) setCounts(res.counts);
    } catch (err) {
      onNotifyErrRef.current(err);
    } finally {
      setLoading(false);
    }
  }, [page, pageSize, kindFilter, debouncedQuery]);

  useEffect(() => {
    void loadPapers();
  }, [loadPapers, lastSocketTick]);

  useEffect(() => {
    void prefetchAdminPdfTicket();
  }, []);

  const handleDownload = async (paper: FinancialPaperRecord) => {
    if (downloadingId) return;
    setDownloadingId(paper.id);
    try {
      await downloadFinancialPaperPdf(paper.id, paper.pdf_display_filename);
    } catch (err) {
      onNotifyErr(err);
    } finally {
      setDownloadingId(null);
    }
  };

  const handlePrint = async (paper: FinancialPaperRecord) => {
    if (printingId) return;
    setPrintingId(paper.id);
    try {
      const ticket = getCachedAdminPdfTicket() || (await prefetchAdminPdfTicket(true));
      const printUrl = buildAdminPdfUrlForTicket(
        ticket,
        `/api/admin/financial-papers/${encodeURIComponent(paper.id)}/pdf`,
        { withoutStamp: true }
      );
      if (!printUrl) {
        throw new Error('NO_PRINT_URL');
      }
      openUrlInPrintTab(printUrl);
    } catch (err) {
      onNotifyErr(err);
    } finally {
      setPrintingId(null);
    }
  };

  const getCategoryLabel = (cat: FinancialPaperRecord['category']) => {
    if (cat === 'maintenance') return isAr ? 'صيانة' : 'Maintenance';
    if (cat === 'sale') return isAr ? 'قارورات جديدة' : 'Vente neuve';
    return isAr ? 'فاتورة أخرى' : 'Autre';
  };

  return (
    <div className="space-y-6">
      {/* Top Header with "إنشاء فاتورة" Button */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2.5">
            <Files className="h-6 w-6 text-red-500 shrink-0" />
            <h1 className="font-display text-2xl font-bold text-white">
              {isAr ? 'الأوراق المالية' : 'Papiers financiers'}
            </h1>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => void loadPapers()}
            className="inline-flex items-center gap-2 rounded-xl border border-zinc-800 bg-[#121216] px-3.5 py-2.5 text-xs font-semibold text-zinc-200 hover:border-red-600/60 hover:text-white transition-colors min-h-[42px]"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin text-red-500' : ''}`} />
            <span>{isAr ? 'تحديث' : 'Actualiser'}</span>
          </button>

          <button
            type="button"
            onClick={() => setCreateOpen(true)}
            className="inline-flex items-center gap-2 rounded-xl bg-red-600 px-5 py-2.5 text-xs sm:text-sm font-bold text-white hover:bg-red-700 transition-colors shadow-lg shadow-red-950/30 min-h-[42px]"
          >
            <Plus className="h-4 w-4 shrink-0" />
            <span>{isAr ? 'إنشاء فاتورة' : 'Créer une facture'}</span>
          </button>
        </div>
      </div>

      {/* Filter & Search Bar */}
      <div className="rounded-2xl border border-zinc-800 bg-[#121216] p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="relative flex-1 min-w-[220px]">
          <Search className="h-4 w-4 text-zinc-500 absolute top-1/2 -translate-y-1/2 start-3.5 pointer-events-none" />
          <input
            type="text"
            dir={resolveSmartInputDir(searchInput, lang)}
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder={
              isAr
                ? 'ابحث باسم الشركة أو رقم الفاتورة...'
                : 'Rechercher par entreprise ou n°...'
            }
            className="w-full h-10 rounded-xl border border-zinc-800 bg-zinc-950 ps-10 pe-3.5 text-xs sm:text-sm text-white placeholder-zinc-500 focus:border-red-600 focus:outline-none"
          />
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              { id: 'all', labelAr: `الكل (${counts.total})`, labelFr: `Tout (${counts.total})` },
              {
                id: 'invoice',
                labelAr: `فواتير (${counts.invoices})`,
                labelFr: `Factures (${counts.invoices})`,
              },
              {
                id: 'proforma',
                labelAr: `فواتير أولية (${counts.proformas})`,
                labelFr: `Proforma (${counts.proformas})`,
              },
            ] as const
          ).map((f) => {
            const active = kindFilter === f.id;
            return (
              <button
                key={f.id}
                type="button"
                aria-pressed={active}
                onClick={() => {
                  setKindFilter(f.id);
                  setPage(1);
                }}
                className={`rounded-xl px-3.5 py-2 text-xs font-semibold transition-colors ${
                  active
                    ? 'bg-red-600 text-white shadow-sm shadow-red-950/40'
                    : 'border border-zinc-800 bg-zinc-950 text-zinc-300 hover:border-zinc-700 hover:text-white'
                }`}
              >
                {isAr ? f.labelAr : f.labelFr}
              </button>
            );
          })}
        </div>
      </div>

      {/* Saved Financial Papers Cards Grid */}
      {loading ? (
        <div className="rounded-2xl border border-zinc-800 bg-[#121216] p-10 text-center text-sm text-zinc-400">
          {isAr ? 'جاري تحميل الأوراق المالية...' : 'Chargement des documents...'}
        </div>
      ) : papers.length === 0 ? (
        <div className="rounded-2xl border border-zinc-800 bg-[#121216] p-10 text-center space-y-2">
          <Files className="h-9 w-9 text-zinc-600 mx-auto" />
          <p className="text-sm font-semibold text-zinc-300">
            {debouncedQuery || kindFilter !== 'all'
              ? isAr
                ? 'لا توجد أوراق مالية مطابقة للبحث.'
                : 'Aucun document ne correspond à votre recherche.'
              : isAr
              ? 'لا توجد أوراق مالية مسجلة بعد.'
              : 'Aucun document enregistré pour le moment.'}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4 see-stagger-grid">
          {papers.map((paper) => {
            const isProforma = paper.document_kind === 'proforma';
            const busyDownload = downloadingId === paper.id;
            const busyPrint = printingId === paper.id;

            return (
              <div
                key={paper.id}
                className="rounded-2xl border border-zinc-800 bg-[#121216] p-4 flex flex-col justify-between gap-3.5 see-card-lift"
              >
                {/* Card Top: Document Kind + Category & Edited Badge */}
                <div className="space-y-2.5 min-w-0">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                      <span
                        className={`inline-flex items-center gap-1.5 rounded-lg border px-2 py-0.5 text-[11px] font-bold ${
                          isProforma
                            ? 'border-amber-500/35 bg-amber-500/10 text-amber-300'
                            : 'border-red-600/35 bg-red-600/10 text-red-300'
                        }`}
                      >
                        {isProforma ? (
                          <FileText className="h-3 w-3 shrink-0" />
                        ) : (
                          <Receipt className="h-3 w-3 shrink-0" />
                        )}
                        <span dir="ltr">
                          {isProforma
                            ? 'Facture Proforma'
                            : paper.invoice_number
                            ? `Facture Nº ${paper.invoice_number}`
                            : 'Facture'}
                        </span>
                      </span>

                      {paper.is_edited && (
                        <span className="inline-flex items-center rounded-md border border-sky-500/35 bg-sky-500/10 px-1.5 py-0.5 text-[10px] font-bold text-sky-300">
                          {isAr ? 'معدّلة' : 'Modifiée'}
                        </span>
                      )}
                    </div>

                    <span className="rounded-md border border-zinc-800 bg-zinc-950 px-2 py-0.5 text-[11px] font-medium text-zinc-400">
                      {getCategoryLabel(paper.category)}
                    </span>
                  </div>

                  {/* External Box Content: Company Name ONLY (No Address!) + Small Clear Amount */}
                  <div className="space-y-1 min-w-0 pt-0.5">
                    <div className="flex items-center gap-2 min-w-0">
                      <Building2 className="h-4 w-4 text-red-500 shrink-0" />
                      <h2
                        onClick={() => setPreviewPaper(paper)}
                        className="text-sm sm:text-base font-bold text-white truncate cursor-pointer hover:text-red-400 transition-colors"
                      >
                        <BidiText text={paper.company_name} />
                      </h2>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 ps-6">
                      <span
                        dir="ltr"
                        className="text-xs font-mono-tabular font-bold text-emerald-400"
                      >
                        {formatCentimesFr(paper.total_ttc_centimes)} DZD
                      </span>
                      {paper.has_date && paper.invoice_date_dmy ? (
                        <span dir="ltr" className="text-[11px] font-mono-tabular text-zinc-400">
                          {paper.invoice_date_dmy}
                        </span>
                      ) : (
                        <span className="text-[11px] text-zinc-500">
                          {isAr ? 'دون موعد' : 'Sans date'}
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                {/* Card Bottom Actions: Edit + Preview + Print (Desktop ONLY) + Download */}
                <div className="pt-3 border-t border-zinc-800/80 flex flex-wrap items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setEditingPaper(paper)}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-1.5 text-xs font-semibold text-sky-300 hover:border-sky-500/60 hover:text-white transition-colors"
                  >
                    <Pencil className="h-3.5 w-3.5 text-sky-400" />
                    <span>{isAr ? 'تعديل' : 'Modifier'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setPreviewPaper(paper)}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-1.5 text-xs font-semibold text-zinc-200 hover:border-zinc-700 hover:text-white transition-colors"
                  >
                    <Eye className="h-3.5 w-3.5 text-zinc-400" />
                    <span>{isAr ? 'معاينة' : 'Aperçu'}</span>
                  </button>

                  {isDesktopComputer && (() => {
                    const signedPrintUrl = buildAdminPdfUrlForTicket(
                      pdfTicket,
                      `/api/admin/financial-papers/${encodeURIComponent(paper.id)}/pdf`,
                      { withoutStamp: true }
                    );
                    if (signedPrintUrl) {
                      return (
                        <a
                          href={signedPrintUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-1.5 text-xs font-semibold text-white hover:border-zinc-700 hover:bg-zinc-900 transition-colors"
                        >
                          <Printer className="h-3.5 w-3.5 text-zinc-300" />
                          <span>{isAr ? 'طباعة' : 'Imprimer'}</span>
                        </a>
                      );
                    }
                    return (
                      <button
                        type="button"
                        disabled={busyPrint || Boolean(printingId)}
                        onClick={() => void handlePrint(paper)}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-1.5 text-xs font-semibold text-white hover:border-zinc-700 hover:bg-zinc-900 disabled:opacity-50 transition-colors"
                      >
                        <Printer className="h-3.5 w-3.5 text-zinc-300" />
                        <span>
                          {busyPrint
                            ? '...'
                            : isAr
                            ? 'طباعة'
                            : 'Imprimer'}
                        </span>
                      </button>
                    );
                  })()}

                  {(() => {
                    const signedDownloadUrl = buildAdminPdfUrlForTicket(
                      pdfTicket,
                      `/api/admin/financial-papers/${encodeURIComponent(paper.id)}/pdf`,
                      { download: true }
                    );
                    if (signedDownloadUrl) {
                      return (
                        <a
                          {...getDirectDownloadAnchorProps(
                            signedDownloadUrl,
                            paper.pdf_display_filename,
                            { onError: onNotifyErr }
                          )}
                          className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-1.5 text-xs font-bold text-white hover:bg-emerald-700 transition-colors"
                        >
                          <Download className="h-3.5 w-3.5" />
                          <span>{isAr ? 'تحميل' : 'Télécharger'}</span>
                        </a>
                      );
                    }
                    return (
                      <button
                        type="button"
                        disabled={busyDownload}
                        onClick={() => void handleDownload(paper)}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-1.5 text-xs font-bold text-white hover:bg-emerald-700 disabled:opacity-50 transition-colors"
                      >
                        <Download className="h-3.5 w-3.5" />
                        <span>
                          {busyDownload
                            ? isAr
                              ? 'جاري...'
                              : '...'
                            : isAr
                            ? 'تحميل'
                            : 'Télécharger'}
                        </span>
                      </button>
                    );
                  })()}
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

      {/* Creation Wizard Modal */}
      {createOpen && (
        <FinancialPaperModal
          lang={lang}
          initialPaper={null}
          defaultYear={currentYear}
          onClose={() => setCreateOpen(false)}
          onCreated={() => {
            if (kindFilter !== 'all') {
              setKindFilter('all');
              setPage(1);
            } else {
              void loadPapers();
            }
          }}
          onNotifyOk={onNotifyOk}
          onNotifyErr={onNotifyErr}
        />
      )}

      {/* Edit Pre-filled Wizard Modal */}
      {editingPaper && (
        <FinancialPaperModal
          key={`edit-${editingPaper.id}-${editingPaper.updated_at}`}
          lang={lang}
          modalMode="edit"
          initialPaper={editingPaper}
          defaultYear={currentYear}
          onClose={() => setEditingPaper(null)}
          onUpdated={() => {
            void loadPapers();
          }}
          onNotifyOk={onNotifyOk}
          onNotifyErr={onNotifyErr}
        />
      )}

      {/* Saved Record Preview Modal */}
      {previewPaper && (
        <FinancialPaperModal
          key={`view-${previewPaper.id}-${previewPaper.updated_at}`}
          lang={lang}
          modalMode="view"
          initialPaper={previewPaper}
          defaultYear={currentYear}
          onClose={() => setPreviewPaper(null)}
          onNotifyOk={onNotifyOk}
          onNotifyErr={onNotifyErr}
        />
      )}
    </div>
  );
};
