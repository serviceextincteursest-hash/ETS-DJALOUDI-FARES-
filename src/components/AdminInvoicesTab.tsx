import {
  Building2,
  Calendar,
  CheckCircle2,
  Download,
  Eye,
  ImagePlus,
  PackagePlus,
  Printer,
  Receipt,
  RefreshCw,
  Search,
  Stamp,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { Lang } from '../i18n';
import { apiFetch, getSafeErrorMessage, getStoredToken, type PaginationMeta } from '../lib/api';
import { resolveSmartInputDir } from '../lib/bidi';
import { formatCentimesFr } from '../lib/invoiceMath';
import { useIsDesktopComputer } from '../lib/invoicePrint';
import {
  buildAdminPdfUrlForTicket,
  getCachedAdminPdfTicket,
  getDirectDownloadAnchorProps,
  openUrlInPrintTab,
  prefetchAdminPdfTicket,
  useAdminPdfTicket,
} from '../lib/pdfDownload';
import {
  clearStampBrowserVault,
  loadStampFromBrowserVault,
  loadStampFromLocalStorageSync,
  saveStampToBrowserVault,
  syncOrRestoreServerStamp,
} from '../lib/stampVault';
import { BidiText } from './BidiText';
import { downloadInvoicePdf, InvoiceModal, type InvoiceRecord } from './InvoiceModal';
import { PaginationControls } from './PaginationControls';

interface ArchivedInvoiceItem extends InvoiceRecord {
  order_serial_number?: string | null;
}

interface CompanyInvoiceGroup {
  company_id: string;
  company_name: string;
  company_phone: string;
  company_email: string;
  company_wilaya_code: string;
  latest_sent_at: string | null;
  invoices_count: number;
  unseen_count: number;
  maintenance_invoices: ArchivedInvoiceItem[];
  sale_invoices: ArchivedInvoiceItem[];
}

interface StampSignatureMeta {
  configured: boolean;
  updatedAt: string | null;
  sizeBytes: number | null;
  width: number | null;
  height: number | null;
  dataUrl?: string | null;
}

interface AdminInvoicesTabProps {
  lang: Lang;
  lastSocketTick: number;
  onNotifyOk: (message: string) => void;
  onNotifyErr: (err: unknown) => void;
  onInvoicesViewed?: () => void;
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

function formatBytesCompact(bytes: number | null): string {
  if (!bytes || bytes <= 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export const AdminInvoicesTab: React.FC<AdminInvoicesTabProps> = ({
  lang,
  lastSocketTick,
  onNotifyOk,
  onNotifyErr,
  onInvoicesViewed,
}) => {
  const isAr = lang === 'ar';

  const [searchInput, setSearchInput] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [yearInput, setYearInput] = useState('');
  const [debouncedYear, setDebouncedYear] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<20 | 50 | 100>(20);
  const [pagination, setPagination] = useState<PaginationMeta>({
    page: 1,
    pageSize: 20,
    total: 0,
    totalPages: 1,
  });

  const [companies, setCompanies] = useState<CompanyInvoiceGroup[]>([]);
  const [totalInvoices, setTotalInvoices] = useState(0);
  const [totalMaintenanceInvoices, setTotalMaintenanceInvoices] = useState(0);
  const [totalSaleInvoices, setTotalSaleInvoices] = useState(0);
  const [loading, setLoading] = useState(true);

  const isDesktopComputer = useIsDesktopComputer();
  const pdfTicket = useAdminPdfTicket();
  const [expandedCompanySections, setExpandedCompanySections] = useState<Record<string, boolean>>({});
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [printingId, setPrintingId] = useState<string | null>(null);
  const [previewTarget, setPreviewTarget] = useState<{
    invoice: ArchivedInvoiceItem;
    companyPhone: string;
  } | null>(null);

  // Stamp & Signature combined PNG state (hydrate instantly from local vault if available)
  const initialLocalStamp = useRef(loadStampFromLocalStorageSync()).current;
  const [stampMeta, setStampMeta] = useState<StampSignatureMeta>(() =>
    initialLocalStamp
      ? {
          configured: true,
          updatedAt: initialLocalStamp.updatedAt,
          sizeBytes: initialLocalStamp.sizeBytes,
          width: initialLocalStamp.width,
          height: initialLocalStamp.height,
          dataUrl: initialLocalStamp.dataUrl,
        }
      : {
          configured: false,
          updatedAt: null,
          sizeBytes: null,
          width: null,
          height: null,
        }
  );
  const [stampPreviewUrl, setStampPreviewUrl] = useState<string | null>(
    () => initialLocalStamp?.dataUrl ?? null
  );
  const [stampLoading, setStampLoading] = useState(() => !initialLocalStamp);
  const [stampUploading, setStampUploading] = useState(false);
  const [stampDeleting, setStampDeleting] = useState(false);
  const [stampError, _setStampError] = useState<string | null>(null);
  const [stampErrorTick, setStampErrorTick] = useState(0);
  const setStampError = useCallback((msg: string | null) => {
    _setStampError(msg);
    if (msg) setStampErrorTick((n) => n + 1);
  }, []);

  const stampPreviewUrlRef = useRef<string | null>(stampPreviewUrl);
  stampPreviewUrlRef.current = stampPreviewUrl;
  const stampLoadedOnceRef = useRef(false);
  const stampBusyRef = useRef(false);
  const stampInputRef = useRef<HTMLInputElement | null>(null);
  const onInvoicesViewedRef = useRef(onInvoicesViewed);
  const onNotifyOkRef = useRef(onNotifyOk);
  const onNotifyErrRef = useRef(onNotifyErr);

  useEffect(() => {
    onInvoicesViewedRef.current = onInvoicesViewed;
  }, [onInvoicesViewed]);

  useEffect(() => {
    onNotifyOkRef.current = onNotifyOk;
  }, [onNotifyOk]);

  useEffect(() => {
    onNotifyErrRef.current = onNotifyErr;
  }, [onNotifyErr]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(searchInput.trim());
      setDebouncedYear(yearInput.replace(/\D/g, '').slice(0, 4));
      setPage(1);
    }, 220);
    return () => window.clearTimeout(timer);
  }, [searchInput, yearInput]);

  const markAllInvoicesSeen = useCallback(async () => {
    try {
      await apiFetch('/api/admin/invoices/mark-seen', { method: 'POST' });
      onInvoicesViewedRef.current?.();
    } catch {
      // Ignore silent badge sync error
    }
  }, []);

  const loadStampSignature = useCallback(async (showSpinner = false) => {
    if (stampBusyRef.current) return;
    if (showSpinner && !stampLoadedOnceRef.current) {
      const localBackup = await loadStampFromBrowserVault().catch(() => null);
      if (localBackup) {
        setStampMeta({
          configured: true,
          updatedAt: localBackup.updatedAt,
          sizeBytes: localBackup.sizeBytes,
          width: localBackup.width,
          height: localBackup.height,
          dataUrl: localBackup.dataUrl,
        });
        setStampPreviewUrl(localBackup.dataUrl);
        setStampLoading(false);
      } else {
        setStampLoading(true);
      }
    }
    try {
      const meta = await syncOrRestoreServerStamp();
      if (meta) {
        setStampMeta(meta);
        setStampPreviewUrl(meta.configured && meta.dataUrl ? meta.dataUrl : null);
      }
    } catch (err) {
      if (!stampPreviewUrlRef.current) {
        onNotifyErrRef.current(err);
      }
    } finally {
      stampLoadedOnceRef.current = true;
      setStampLoading(false);
    }
  }, []);

  const loadInvoices = useCallback(async () => {
    try {
      const qs = new URLSearchParams({
        page: String(page),
        pageSize: String(pageSize),
      });
      if (debouncedQuery) {
        qs.set('q', debouncedQuery);
      }
      if (debouncedYear) {
        qs.set('year', debouncedYear);
      }
      const res = await apiFetch<{
        companies: CompanyInvoiceGroup[];
        totalInvoices: number;
        totalMaintenanceInvoices: number;
        totalSaleInvoices: number;
        totalUnseenInvoices: number;
        pagination: PaginationMeta;
      }>(`/api/admin/invoices?${qs.toString()}`);

      const groups = Array.isArray(res.companies) ? res.companies : [];
      setCompanies(groups);
      setTotalInvoices(res.totalInvoices ?? 0);
      setTotalMaintenanceInvoices(res.totalMaintenanceInvoices ?? 0);
      setTotalSaleInvoices(res.totalSaleInvoices ?? 0);
      setPagination(res.pagination);

      if ((res.totalUnseenInvoices ?? 0) > 0) {
        void markAllInvoicesSeen();
      }
    } catch (err) {
      onNotifyErrRef.current(err);
    } finally {
      setLoading(false);
    }
  }, [page, pageSize, debouncedQuery, debouncedYear, markAllInvoicesSeen]);

  useEffect(() => {
    void loadInvoices();
  }, [loadInvoices, lastSocketTick]);

  useEffect(() => {
    void loadStampSignature(true);
    void prefetchAdminPdfTicket();
  }, [loadStampSignature, lastSocketTick]);

  useEffect(() => {
    const onResume = () => {
      if (document.visibilityState === 'visible') {
        void loadStampSignature(false);
      }
    };
    window.addEventListener('focus', onResume);
    document.addEventListener('visibilitychange', onResume);
    return () => {
      window.removeEventListener('focus', onResume);
      document.removeEventListener('visibilitychange', onResume);
    };
  }, [loadStampSignature]);

  const optimizeLargePngIfNeeded = async (
    rawBuffer: ArrayBuffer,
    width: number,
    height: number
  ): Promise<ArrayBuffer> => {
    const MAX_RAW_BYTES = 750 * 1024;
    const MAX_DIMENSION = 1200;
    if (rawBuffer.byteLength <= MAX_RAW_BYTES && width <= MAX_DIMENSION && height <= MAX_DIMENSION) {
      return rawBuffer;
    }

    const objectUrl = URL.createObjectURL(new Blob([rawBuffer], { type: 'image/png' }));
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('PNG_DECODE_FAILED'));
        el.src = objectUrl;
      });

      const srcW = img.naturalWidth || width;
      const srcH = img.naturalHeight || height;

      let bestBuffer = rawBuffer;
      for (const dimCap of [1200, 900, 700]) {
        const scale = Math.min(1, dimCap / Math.max(srcW, srcH, 1));
        const targetW = Math.max(16, Math.round(srcW * scale));
        const targetH = Math.max(16, Math.round(srcH * scale));

        const canvas = document.createElement('canvas');
        canvas.width = targetW;
        canvas.height = targetH;
        const ctx = canvas.getContext('2d');
        if (!ctx) break;

        ctx.clearRect(0, 0, targetW, targetH);
        ctx.drawImage(img, 0, 0, targetW, targetH);

        const optimizedBlob = await new Promise<Blob | null>((resolve) =>
          canvas.toBlob(resolve, 'image/png')
        );
        if (optimizedBlob && optimizedBlob.size >= 24) {
          const buf = await optimizedBlob.arrayBuffer();
          if (buf.byteLength < bestBuffer.byteLength) {
            bestBuffer = buf;
          }
          if (bestBuffer.byteLength <= 1.2 * 1024 * 1024) {
            break;
          }
        }
      }
      return bestBuffer;
    } catch {
      return rawBuffer;
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  };

  const handleStampFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || stampUploading || stampDeleting) return;

    setStampError(null);

    const isPngMime = file.type === 'image/png' || file.type === 'image/x-png';
    const isPngExt = file.name.toLowerCase().endsWith('.png');
    if (!isPngMime && !isPngExt) {
      const errObj = {
        messageAr: 'يرجى اختيار صورة بصيغة PNG فقط للختم والإمضاء.',
        messageFr: 'Veuillez sélectionner uniquement une image PNG pour le cachet et la signature.',
      };
      setStampError(isAr ? errObj.messageAr : errObj.messageFr);
      onNotifyErrRef.current(errObj);
      if (stampInputRef.current) stampInputRef.current.value = '';
      return;
    }

    if (file.size < 24 || file.size > 25 * 1024 * 1024) {
      const errObj = {
        messageAr: 'حجم صورة PNG يجب أن يكون بين 24 بايت و 25 ميغابايت.',
        messageFr: 'La taille du fichier PNG doit être comprise entre 24 octets et 25 Mo.',
      };
      setStampError(isAr ? errObj.messageAr : errObj.messageFr);
      onNotifyErrRef.current(errObj);
      if (stampInputRef.current) stampInputRef.current.value = '';
      return;
    }

    stampBusyRef.current = true;
    setStampUploading(true);
    try {
      const rawBuffer = await file.arrayBuffer();
      const rawBytes = new Uint8Array(rawBuffer);
      const isValidPngMagic =
        rawBytes.length >= 24 &&
        rawBytes[0] === 0x89 &&
        rawBytes[1] === 0x50 &&
        rawBytes[2] === 0x4e &&
        rawBytes[3] === 0x47 &&
        rawBytes[4] === 0x0d &&
        rawBytes[5] === 0x0a &&
        rawBytes[6] === 0x1a &&
        rawBytes[7] === 0x0a &&
        rawBytes[12] === 0x49 &&
        rawBytes[13] === 0x48 &&
        rawBytes[14] === 0x44 &&
        rawBytes[15] === 0x52;

      if (!isValidPngMagic) {
        throw {
          messageAr: 'الملف المختار ليس صورة PNG أصلية صالحة.',
          messageFr: 'Le fichier sélectionné n’est pas une image PNG authentique.',
        };
      }

      const view = new DataView(rawBuffer);
      const rawWidth = view.getUint32(16, false);
      const rawHeight = view.getUint32(20, false);

      const uploadBuffer = await optimizeLargePngIfNeeded(rawBuffer, rawWidth, rawHeight);
      if (uploadBuffer.byteLength > 10 * 1024 * 1024) {
        throw {
          messageAr: 'حجم صورة PNG كبير جداً بعد المعالجة (الحد الأقصى 10 ميغابايت).',
          messageFr: 'La taille de l’image PNG dépasse la limite autorisée (10 Mo).',
        };
      }

      const token = getStoredToken();
      const pngBlob = new Blob([uploadBuffer], { type: 'image/png' });
      const res = await fetch('/api/admin/invoices/stamp-signature', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'image/png',
          'X-Requested-With': 'SEE-Client',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: pngBlob,
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw {
          messageAr:
            errData.messageAr ||
            (res.status === 413
              ? 'حجم الصورة كبير جداً للرفع. يرجى اختيار صورة PNG أصغر.'
              : res.status === 401
              ? 'انتهت جلسة الدخول. يرجى تحديث الصفحة ثم إعادة المحاولة.'
              : 'تعذر رفع صورة الختم والإمضاء.'),
          messageFr:
            errData.messageFr ||
            (res.status === 413
              ? 'Image trop volumineuse pour l’envoi.'
              : res.status === 401
              ? 'Session expirée. Veuillez actualiser la page.'
              : 'Impossible d’importer l’image du cachet et de la signature.'),
        };
      }

      const savedMeta = (await res.json()) as StampSignatureMeta;
      setStampMeta(savedMeta);
      setStampPreviewUrl(savedMeta.dataUrl || null);
      if (savedMeta.configured && savedMeta.dataUrl) {
        await saveStampToBrowserVault({
          dataUrl: savedMeta.dataUrl,
          updatedAt: savedMeta.updatedAt,
          sizeBytes: savedMeta.sizeBytes,
          width: savedMeta.width,
          height: savedMeta.height,
        });
      }
      stampLoadedOnceRef.current = true;
      setStampLoading(false);
      setStampError(null);

      onNotifyOkRef.current(
        isAr
          ? 'تم رفع وحفظ صورة الختم والإمضاء بشكل دائم بنجاح.'
          : 'Image PNG du cachet et de la signature enregistrée de façon permanente.'
      );
    } catch (err) {
      setStampError(
        getSafeErrorMessage(
          err,
          lang,
          'تعذر تغيير صورة الختم والإمضاء.',
          'Impossible de modifier l’image.'
        )
      );
      onNotifyErrRef.current(err);
    } finally {
      if (stampInputRef.current) {
        stampInputRef.current.value = '';
      }
      stampBusyRef.current = false;
      setStampUploading(false);
    }
  };

  const handleDeleteStampSignature = async () => {
    if (stampDeleting || stampUploading) return;
    stampBusyRef.current = true;
    setStampDeleting(true);
    setStampError(null);
    try {
      await apiFetch('/api/admin/invoices/stamp-signature', { method: 'DELETE' });
      await clearStampBrowserVault();
      setStampPreviewUrl(null);
      setStampMeta({
        configured: false,
        updatedAt: null,
        sizeBytes: null,
        width: null,
        height: null,
      });
      onNotifyOkRef.current(
        isAr
          ? 'تم حذف صورة الختم والإمضاء.'
          : 'Image du cachet et de la signature supprimée.'
      );
    } catch (err) {
      setStampError(
        getSafeErrorMessage(
          err,
          lang,
          'تعذر حذف صورة الختم والإمضاء.',
          'Impossible de supprimer l’image.'
        )
      );
      onNotifyErrRef.current(err);
    } finally {
      stampBusyRef.current = false;
      setStampDeleting(false);
    }
  };

  const handleDownloadInvoice = async (
    e: React.MouseEvent,
    inv: ArchivedInvoiceItem
  ) => {
    e.stopPropagation();
    if (downloadingId) return;
    setDownloadingId(inv.id);
    try {
      await downloadInvoicePdf(inv.id, inv.pdf_display_filename);
    } catch (err) {
      onNotifyErr(err);
    } finally {
      setDownloadingId(null);
    }
  };

  const handlePrintInvoice = async (
    e: React.MouseEvent,
    inv: ArchivedInvoiceItem
  ) => {
    e.stopPropagation();
    if (printingId) return;

    setPrintingId(inv.id);
    try {
      const ticket = getCachedAdminPdfTicket() || (await prefetchAdminPdfTicket(true));
      const printUrl = buildAdminPdfUrlForTicket(
        ticket,
        `/api/admin/invoices/${encodeURIComponent(inv.id)}/pdf`,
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

  const renderInvoiceSection = (params: {
    companyId: string;
    kind: 'maintenance' | 'sale';
    title: string;
    icon: React.ReactNode;
    invoices: ArchivedInvoiceItem[];
    companyPhone: string;
    emptyText: string;
    accentTextClass: string;
  }) => {
    const sectionKey = `${params.companyId}:${params.kind}`;
    const isExpanded = Boolean(expandedCompanySections[sectionKey]);
    const hasMore = params.invoices.length > 2;
    const visibleInvoices =
      hasMore && !isExpanded ? params.invoices.slice(0, 2) : params.invoices;

    return (
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2 text-xs">
          <div className={`inline-flex items-center gap-1.5 font-bold ${params.accentTextClass}`}>
            {params.icon}
            <span>{params.title}</span>
          </div>
          <span className="font-mono-tabular text-[11px] font-semibold text-zinc-400">
            {params.invoices.length}
          </span>
        </div>

        {params.invoices.length === 0 ? (
          <p className="text-[11px] text-zinc-500 py-1">{params.emptyText}</p>
        ) : (
          <div className="divide-y divide-zinc-800/70 rounded-xl border border-zinc-800/80 bg-zinc-950/60 overflow-hidden">
            {visibleInvoices.map((inv) => {
              const isBusyDownload = downloadingId === inv.id;
              const isBusyPrint = printingId === inv.id;
              return (
                <div
                  key={inv.id}
                  className="flex items-center justify-between gap-2 px-2.5 py-2 hover:bg-zinc-900/60 transition-colors"
                >
                  <button
                    type="button"
                    onClick={() =>
                      setPreviewTarget({
                        invoice: inv,
                        companyPhone: params.companyPhone,
                      })
                    }
                    className="flex-1 min-w-0 text-start flex items-center justify-between gap-2 focus-visible:outline-none"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 text-xs font-bold text-white">
                        <span dir="ltr" className="font-mono-tabular">
                          Nº: {inv.invoice_number}
                        </span>
                        <span className="text-zinc-600" aria-hidden="true">
                          ·
                        </span>
                        {inv.invoice_date_dmy ? (
                          <span dir="ltr" className="font-mono-tabular text-[11px] font-normal text-zinc-400">
                            {inv.invoice_date_dmy}
                          </span>
                        ) : (
                          <span className="text-[11px] font-normal text-zinc-500">
                            {isAr ? 'دون موعد' : 'Sans date'}
                          </span>
                        )}
                      </div>
                      <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-zinc-400">
                        <span dir="ltr" className="font-mono-tabular font-semibold text-emerald-400">
                          {formatCentimesFr(inv.total_ttc_centimes)} DZD
                        </span>
                        <span className="text-zinc-600" aria-hidden="true">
                          ·
                        </span>
                        <span>{inv.tax_mode === 'ht' ? 'HT' : 'TTC'}</span>
                      </div>
                    </div>

                    <Eye className="h-3.5 w-3.5 text-zinc-400 shrink-0" />
                  </button>

                  {isDesktopComputer && (() => {
                    const signedPrintUrl = buildAdminPdfUrlForTicket(
                      pdfTicket,
                      `/api/admin/invoices/${encodeURIComponent(inv.id)}/pdf`,
                      { withoutStamp: true }
                    );
                    if (signedPrintUrl) {
                      return (
                        <a
                          href={signedPrintUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={(e) => e.stopPropagation()}
                          title={isAr ? 'طباعة الفاتورة (دون ختم)' : 'Imprimer (sans cachet)'}
                          aria-label={isAr ? `طباعة الفاتورة ${inv.invoice_number}` : `Imprimer ${inv.invoice_number}`}
                          className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-zinc-800 bg-zinc-900 text-zinc-300 hover:border-zinc-700 hover:text-white shrink-0"
                        >
                          <Printer className="h-3.5 w-3.5" />
                        </a>
                      );
                    }
                    return (
                      <button
                        type="button"
                        disabled={isBusyPrint || Boolean(printingId)}
                        onClick={(e) => void handlePrintInvoice(e, inv)}
                        title={isAr ? 'طباعة الفاتورة (دون ختم)' : 'Imprimer (sans cachet)'}
                        aria-label={isAr ? `طباعة الفاتورة ${inv.invoice_number}` : `Imprimer ${inv.invoice_number}`}
                        className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-zinc-800 bg-zinc-900 text-zinc-300 hover:border-zinc-700 hover:text-white disabled:opacity-50 shrink-0"
                      >
                        <Printer className={`h-3.5 w-3.5 ${isBusyPrint ? 'animate-pulse' : ''}`} />
                      </button>
                    );
                  })()}

                  {(() => {
                    const signedDownloadUrl = buildAdminPdfUrlForTicket(
                      pdfTicket,
                      `/api/admin/invoices/${encodeURIComponent(inv.id)}/pdf`,
                      { download: true }
                    );
                    if (signedDownloadUrl) {
                      return (
                        <a
                          {...getDirectDownloadAnchorProps(
                            signedDownloadUrl,
                            inv.pdf_display_filename ||
                              `FACTURE_${inv.invoice_number || 'DOCUMENT'}.pdf`,
                            { stopPropagation: true, onError: onNotifyErr }
                          )}
                          title={isAr ? 'تحميل الفاتورة PDF' : 'Télécharger le PDF'}
                          aria-label={isAr ? `تحميل الفاتورة ${inv.invoice_number}` : `Télécharger ${inv.invoice_number}`}
                          className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-zinc-800 bg-zinc-900 text-zinc-300 hover:border-zinc-700 hover:text-white shrink-0"
                        >
                          <Download className="h-3.5 w-3.5" />
                        </a>
                      );
                    }
                    return (
                      <button
                        type="button"
                        disabled={isBusyDownload}
                        onClick={(e) => void handleDownloadInvoice(e, inv)}
                        title={isAr ? 'تحميل الفاتورة PDF' : 'Télécharger le PDF'}
                        aria-label={isAr ? `تحميل الفاتورة ${inv.invoice_number}` : `Télécharger ${inv.invoice_number}`}
                        className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-zinc-800 bg-zinc-900 text-zinc-300 hover:border-zinc-700 hover:text-white disabled:opacity-50 shrink-0"
                      >
                        <Download className={`h-3.5 w-3.5 ${isBusyDownload ? 'animate-pulse' : ''}`} />
                      </button>
                    );
                  })()}
                </div>
              );
            })}

            {hasMore && (
              <button
                type="button"
                onClick={() =>
                  setExpandedCompanySections((prev) => ({
                    ...prev,
                    [sectionKey]: !isExpanded,
                  }))
                }
                className="w-full py-1.5 px-2.5 text-[11px] font-semibold text-zinc-400 hover:text-white hover:bg-zinc-900/50 transition-colors text-center"
              >
                {isExpanded
                  ? isAr
                    ? 'عرض أقل'
                    : 'Voir moins'
                  : isAr
                  ? `عرض باقي الفواتير (${params.invoices.length - 2})`
                  : `Afficher +${params.invoices.length - 2}`}
              </button>
            )}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-xl sm:text-2xl font-bold text-white flex items-center gap-2.5">
            <Receipt className="h-6 w-6 text-red-500 shrink-0" />
            <span>{isAr ? 'الفواتير' : 'Factures'}</span>
          </h1>
        </div>

        <button
          type="button"
          onClick={() => {
            setLoading(true);
            void loadInvoices();
            void loadStampSignature();
          }}
          className="inline-flex items-center gap-2 rounded-xl border border-zinc-800 bg-zinc-900 px-3.5 py-2 text-xs font-semibold text-zinc-200 hover:border-zinc-700 hover:text-white min-h-[40px] whitespace-nowrap shrink-0"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>{isAr ? 'تحديث' : 'Actualiser'}</span>
        </button>
      </div>

      {/* Top Row: Search/Summary + Stamp & Signature PNG Upload Slot */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
        {/* Search by Company Name + Manual Year Filter + Counters */}
        <div className="lg:col-span-7 rounded-2xl border border-zinc-800 bg-[#121216] p-4 flex flex-col justify-between gap-3">
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
            <div className="relative flex-1 min-w-0">
              <Search className="h-4 w-4 text-zinc-500 absolute top-3 start-3 pointer-events-none" />
              <input
                type="search"
                dir={resolveSmartInputDir(searchInput, lang)}
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder={
                  isAr
                    ? 'ابحث باسم المؤسسة...'
                    : 'Rechercher par nom d’entreprise...'
                }
                aria-label={
                  isAr ? 'البحث باسم المؤسسة' : 'Rechercher par nom d’entreprise'
                }
                className="w-full rounded-xl border border-zinc-800 bg-zinc-950 ps-9 pe-3 py-2 text-xs sm:text-sm text-white focus:border-red-600 focus:outline-none min-h-[40px]"
              />
            </div>

            <div className="relative sm:w-36 shrink-0">
              <Calendar className="h-4 w-4 text-zinc-500 absolute top-3 start-3 pointer-events-none" />
              <input
                type="text"
                inputMode="numeric"
                maxLength={4}
                dir="ltr"
                value={yearInput}
                onChange={(e) => setYearInput(e.target.value.replace(/\D/g, '').slice(0, 4))}
                placeholder={isAr ? 'السنة: 2026' : 'Année : 2026'}
                aria-label={isAr ? 'فلتر السنة (مثال: 2026)' : 'Filtre année (ex : 2026)'}
                className={`w-full rounded-xl border border-zinc-800 bg-zinc-950 ps-9 ${
                  yearInput ? 'pe-8' : 'pe-3'
                } py-2 text-xs sm:text-sm font-mono-tabular text-white focus:border-red-600 focus:outline-none min-h-[40px]`}
              />
              {yearInput && (
                <button
                  type="button"
                  onClick={() => setYearInput('')}
                  aria-label={isAr ? 'مسح فلتر السنة' : 'Effacer le filtre année'}
                  className="absolute top-2 end-2 inline-flex h-6 w-6 items-center justify-center rounded-md text-zinc-400 hover:bg-zinc-800 hover:text-white"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-zinc-400">
            <span>
              {isAr ? 'المؤسسات:' : 'Entreprises :'}{' '}
              <strong className="font-mono-tabular text-white">{pagination.total}</strong>
            </span>
            <span className="text-zinc-600" aria-hidden="true">
              ·
            </span>
            <span>
              {isAr ? 'الصيانة:' : 'Maintenance :'}{' '}
              <strong className="font-mono-tabular text-amber-400">
                {totalMaintenanceInvoices}
              </strong>
            </span>
            <span className="text-zinc-600" aria-hidden="true">
              ·
            </span>
            <span>
              {isAr ? 'البيع:' : 'Vente :'}{' '}
              <strong className="font-mono-tabular text-sky-400">{totalSaleInvoices}</strong>
            </span>
            <span className="text-zinc-600" aria-hidden="true">
              ·
            </span>
            <span>
              {isAr ? 'الإجمالي:' : 'Total :'}{' '}
              <strong className="font-mono-tabular text-white">{totalInvoices}</strong>
            </span>
          </div>
        </div>

        {/* Stamp & Signature Upload Box */}
        <div className="lg:col-span-5 rounded-2xl border border-zinc-800 bg-[#121216] p-4 flex flex-col justify-between gap-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <Stamp className="h-4 w-4 text-red-500 shrink-0" />
              <span className="text-xs sm:text-sm font-bold text-white truncate">
                {isAr ? 'الختم والإمضاء' : 'Cachet et Signature'}
              </span>
            </div>

            {stampMeta.configured && (
              <div className="flex items-center gap-1.5 shrink-0">
                <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-400">
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                  <span>{isAr ? 'محفوظة دائماً' : 'Enregistrée'}</span>
                </span>
                <label
                  htmlFor="stamp-signature-png-input"
                  onClick={() => {
                    if (stampInputRef.current) stampInputRef.current.value = '';
                  }}
                  className={`inline-flex h-7 items-center gap-1 rounded-lg border border-zinc-700 bg-zinc-900 px-2 text-[11px] font-semibold text-zinc-200 hover:border-zinc-500 hover:text-white ${
                    stampUploading || stampDeleting
                      ? 'opacity-50 pointer-events-none'
                      : 'cursor-pointer'
                  }`}
                >
                  {isAr ? 'تغيير' : 'Changer'}
                </label>
                <button
                  type="button"
                  disabled={stampUploading || stampDeleting}
                  onClick={() => void handleDeleteStampSignature()}
                  title={isAr ? 'حذف الصورة' : 'Supprimer l’image'}
                  aria-label={isAr ? 'حذف صورة الختم والإمضاء' : 'Supprimer cachet et signature'}
                  className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-zinc-800 bg-zinc-900 text-zinc-400 hover:border-red-500/40 hover:text-red-400 disabled:opacity-50"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            )}
          </div>

          {/* Stamp & Signature Preview (non-clickable once set) or Initial Upload Slot */}
          <div
            className={`relative w-full rounded-xl border p-2.5 flex items-center gap-3 text-start h-[80px] select-none overflow-hidden transition-colors ${
              stampPreviewUrl
                ? 'border-zinc-800 bg-zinc-950/60'
                : 'border-dashed border-zinc-700 hover:border-red-500/70 bg-zinc-950/60 hover:bg-zinc-900/50'
            } ${stampUploading || stampDeleting ? 'opacity-60 pointer-events-none' : ''}`}
          >
            <input
              ref={stampInputRef}
              id="stamp-signature-png-input"
              type="file"
              accept="image/png,image/x-png,.png"
              disabled={stampUploading || stampDeleting}
              onClick={(e) => {
                e.currentTarget.value = '';
              }}
              onChange={(e) => void handleStampFileChange(e)}
              aria-label={isAr ? 'تحميل صورة الختم والإمضاء PNG' : 'Importer image PNG cachet et signature'}
              className={
                stampPreviewUrl || stampLoading || stampUploading
                  ? 'sr-only'
                  : 'absolute inset-0 z-10 h-full w-full opacity-0 cursor-pointer'
              }
            />

            {stampLoading ? (
              <div className="w-full text-center text-xs text-zinc-400">
                {isAr ? 'جاري التحقق من صورة الختم...' : 'Vérification du cachet...'}
              </div>
            ) : stampUploading ? (
              <div className="w-full text-center text-xs font-semibold text-zinc-200">
                {isAr ? 'جاري رفع صورة PNG...' : 'Importation PNG en cours...'}
              </div>
            ) : stampPreviewUrl ? (
              <>
                <div className="h-14 w-28 sm:w-32 shrink-0 rounded-lg border border-zinc-300 bg-white p-1 flex items-center justify-center overflow-hidden">
                  <img
                    key={stampMeta.updatedAt || 'stamp-preview'}
                    src={stampPreviewUrl}
                    alt={isAr ? 'الختم و الإمضاء' : 'Cachet et Signature'}
                    referrerPolicy="no-referrer"
                    className="max-h-full max-w-full object-contain select-none pointer-events-none"
                  />
                </div>
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="text-xs font-bold text-white truncate">
                    {isAr ? 'الختم و الإمضاء' : 'Cachet et Signature'}
                  </div>
                  <div className="text-[11px] text-zinc-400 font-mono-tabular truncate" dir="ltr">
                    PNG · {stampMeta.width ?? '?'}×{stampMeta.height ?? '?'}px ·{' '}
                    {formatBytesCompact(stampMeta.sizeBytes)}
                  </div>
                </div>
              </>
            ) : (
              <>
                <div className="h-11 w-11 shrink-0 rounded-xl border border-zinc-800 bg-zinc-900 text-red-400 flex items-center justify-center">
                  <ImagePlus className="h-5 w-5" />
                </div>
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="text-xs font-bold text-white truncate">
                    {isAr ? 'تحميل صورة (الختم والإمضاء)' : 'Importer (Cachet et Signature)'}
                  </div>
                  <div className="text-[11px] text-zinc-400 truncate">
                    {isAr
                      ? 'اضغط هنا لاختيار ملف PNG يجمع الختم والإمضاء معاً'
                      : 'Cliquez ici pour choisir un fichier PNG (cachet + signature)'}
                  </div>
                </div>
              </>
            )}
          </div>

          {stampError && (
            <div
              data-notice-scroll="true"
              data-notice-tick={stampErrorTick}
              role="alert"
              className="rounded-lg border border-red-500/40 bg-red-500/10 px-2.5 py-1.5 text-[11px] font-medium text-red-300 flex items-center justify-between gap-2"
            >
              <span className="min-w-0 break-words">{stampError}</span>
              <button
                type="button"
                onClick={() => setStampError(null)}
                aria-label={isAr ? 'إغلاق التنبيه' : 'Fermer'}
                className="shrink-0 text-red-300 hover:text-white"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Per-Company Compact Boxes Grid */}
      {loading ? (
        <div className="rounded-2xl border border-zinc-800 bg-[#121216] p-10 text-center text-sm text-zinc-400">
          {isAr ? 'جاري تحميل الفواتير...' : 'Chargement des factures...'}
        </div>
      ) : companies.length === 0 ? (
        <div className="rounded-2xl border border-zinc-800 bg-[#121216] p-10 text-center space-y-2">
          <Receipt className="h-9 w-9 text-zinc-600 mx-auto" />
          <p className="text-sm font-semibold text-zinc-300">
            {debouncedQuery || debouncedYear
              ? isAr
                ? 'لا توجد فواتير مطابقة لنتيجة البحث أو السنة المحددة.'
                : 'Aucune facture ne correspond à votre recherche ou année.'
              : isAr
              ? 'لا توجد فواتير مرسلة عبر البريد الإلكتروني بعد.'
              : 'Aucune facture envoyée par e-mail pour le moment.'}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4 items-start">
          {companies.map((company) => (
            <div
              key={company.company_id}
              className="rounded-2xl border border-zinc-800 bg-[#121216] p-4 flex flex-col gap-3.5"
            >
              {/* Compact Company Header */}
              <div className="space-y-1 min-w-0">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <Building2 className="h-4 w-4 text-red-500 shrink-0" />
                    <h2 className="text-sm font-bold text-white truncate">
                      <BidiText text={company.company_name} />
                    </h2>
                  </div>
                  <span className="font-mono-tabular text-[11px] font-semibold text-zinc-400 shrink-0">
                    {company.invoices_count}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-zinc-400">
                  <span dir="ltr" className="font-mono-tabular text-zinc-300 select-text">
                    {company.company_phone}
                  </span>
                  <span className="text-zinc-600" aria-hidden="true">
                    ·
                  </span>
                  <span dir="ltr" className="font-mono-tabular">
                    {formatSentAtAlgeria(company.latest_sent_at)}
                  </span>
                </div>
              </div>

              {/* Section 1: Maintenance Invoices */}
              <div className="pt-3 border-t border-zinc-800/80">
                {renderInvoiceSection({
                  companyId: company.company_id,
                  kind: 'maintenance',
                  title: isAr ? 'فواتير الصيانة' : 'Factures maintenance',
                  icon: <Wrench className="h-3.5 w-3.5 shrink-0" />,
                  invoices: company.maintenance_invoices,
                  companyPhone: company.company_phone,
                  emptyText: isAr ? 'لا توجد فواتير صيانة' : 'Aucune facture maintenance',
                  accentTextClass: 'text-amber-400',
                })}
              </div>

              {/* Section 2: Sale Invoices */}
              <div className="pt-3 border-t border-zinc-800/80">
                {renderInvoiceSection({
                  companyId: company.company_id,
                  kind: 'sale',
                  title: isAr ? 'فواتير البيع' : 'Factures de vente',
                  icon: <PackagePlus className="h-3.5 w-3.5 shrink-0" />,
                  invoices: company.sale_invoices,
                  companyPhone: company.company_phone,
                  emptyText: isAr ? 'لا توجد فواتير بيع' : 'Aucune facture de vente',
                  accentTextClass: 'text-sky-400',
                })}
              </div>
            </div>
          ))}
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

      {/* Official PDF Preview Modal for any clicked sent invoice */}
      {previewTarget && (
        <InvoiceModal
          lang={lang}
          orderKind={
            previewTarget.invoice.order_source === 'cylinder_sale'
              ? 'cylinder_sale'
              : 'maintenance'
          }
          orderId={
            previewTarget.invoice.order_source === 'cylinder_sale'
              ? previewTarget.invoice.cylinder_order_id || ''
              : previewTarget.invoice.order_id || ''
          }
          orderSerialNumber={
            previewTarget.invoice.order_serial_number || previewTarget.invoice.invoice_number
          }
          companyName={previewTarget.invoice.company_name}
          companyPhone={previewTarget.companyPhone}
          companyEmail={previewTarget.invoice.company_email}
          initialInvoice={previewTarget.invoice}
          onClose={() => setPreviewTarget(null)}
          onNotifyErr={onNotifyErr}
        />
      )}
    </div>
  );
};
