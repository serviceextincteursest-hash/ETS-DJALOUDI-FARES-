import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Calendar,
  CalendarOff,
  ChevronDown,
  ChevronUp,
  Check,
  CheckCircle2,
  Eye,
  FileCheck2,
  Hash,
  Lock,
  Mail,
  Pencil,
  Plus,
  Printer,
  Receipt,
  RefreshCw,
  Send,
  Settings2,
  Trash2,
} from 'lucide-react';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Lang } from '../i18n';
import { apiFetch, getSafeErrorMessage } from '../lib/api';
import { resolveSmartInputDir } from '../lib/bidi';
import {
  computeInvoiceTotals,
  formatCentimesFr,
  formatTvaRateDisplay,
  parsePriceInputToCentimes,
  parseQuantityInt,
  parseTvaRateInput,
  type InvoiceExtinguisherType,
  type InvoiceLineItem,
  type InvoiceOperationType,
  type InvoiceTaxMode,
} from '../lib/invoiceMath';
import { sortExtinguisherTypes } from '../lib/extinguisherSort';
import { useIsDesktopComputer } from '../lib/invoicePrint';
import {
  buildAdminPdfUrlForTicket,
  downloadAdminPdf,
  getCachedAdminPdfTicket,
  openUrlInPrintTab,
  prefetchAdminPdfTicket,
  useAdminPdfTicket,
} from '../lib/pdfDownload';
import { BidiText } from './BidiText';
import { ExpiryDateInput } from './ExpiryDateInput';
import { PdfPreviewPages } from './PdfPreviewPages';
import { SuccessNoticeBanner } from './SuccessNoticeBanner';
import { OrderedStagePanel } from '../lib/stageMotion';
import { syncOrRestoreServerStamp } from '../lib/stampVault';

const INVOICE_WIZARD_STEP_ORDER = ['types', 'review', 'tax', 'details', 'preview'] as const;

export interface InvoiceRecord {
  id: string;
  invoice_number: string;
  order_id: string | null;
  cylinder_order_id?: string | null;
  order_source?: 'maintenance' | 'cylinder_sale';
  company_id: string;
  operation_type: InvoiceOperationType;
  status: 'draft' | 'sent';
  tax_mode: InvoiceTaxMode;
  tva_rate: number;
  items: InvoiceLineItem[];
  montant_ht_centimes: number;
  tva_centimes: number;
  total_ttc_centimes: number;
  amount_words_fr: string;
  has_date?: boolean;
  manual_number_set?: boolean;
  invoice_date: string;
  invoice_date_dmy: string;
  company_name: string;
  company_address: string;
  company_wilaya: string;
  company_email: string;
  pdf_display_filename: string;
  pdf_size_bytes: number | null;
  created_by_name: string | null;
  sent_by_name: string | null;
  sent_at: string | null;
  created_at: string;
  updated_at: string;
}

type WizardStep = 'types' | 'review' | 'tax' | 'details' | 'preview';
type InvoiceDateMode = 'with_date' | 'without_date';

interface EditableLineDraft {
  uid: string;
  extinguisherTypeId: string;
  typeName: string;
  qtyInput: string;
  priceInput: string;
}

interface InvoiceModalProps {
  lang: Lang;
  orderKind: 'maintenance' | 'cylinder_sale';
  orderId: string;
  orderSerialNumber: string;
  companyName: string;
  companyPhone: string;
  companyEmail: string;
  initialInvoice: InvoiceRecord | null;
  onClose: () => void;
  onInvoiceSaved?: (invoice: InvoiceRecord) => void;
  onInvoiceSent?: (invoice: InvoiceRecord, message: string) => void;
  onInvoiceSynced?: (invoice: InvoiceRecord) => void;
  onNotifyErr: (err: unknown) => void;
}

export async function downloadInvoicePdf(
  invoiceId: string,
  displayFilename: string
): Promise<void> {
  return downloadAdminPdf({
    apiPdfPath: `/api/admin/invoices/${encodeURIComponent(invoiceId)}/pdf`,
    displayFilename,
    fallbackFilename: 'facture.pdf',
  });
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

function makeUid(): string {
  return `row_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

function getLocalTodayYmd(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function formatYmdToDmy(ymd: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd || '').trim());
  return m ? `${m[3]}/${m[2]}/${m[1]}` : '';
}

function extractManualNumberSeq(inv: InvoiceRecord | null | undefined): string {
  if (!inv) return '';
  if (inv.manual_number_set === false || /^DRAFT-/i.test(String(inv.invoice_number || ''))) {
    return '';
  }
  const slashIdx = String(inv.invoice_number || '').indexOf('/');
  if (slashIdx > 0) {
    return inv.invoice_number.slice(0, slashIdx).replace(/[^\d]/g, '').slice(0, 6);
  }
  return '';
}

function extractErrorMessage(err: unknown, lang: Lang, fallbackAr: string, fallbackFr: string): string {
  return getSafeErrorMessage(err, lang, fallbackAr, fallbackFr);
}


interface ShortExtinguisherDisplay {
  isCompact: boolean;
  isCo2: boolean;
  prefix: string;
  weight: string;
  plainText: string;
}

function formatShortExtinguisherDisplay(fullName: string): ShortExtinguisherDisplay {
  const cleaned = String(fullName || '')
    .trim()
    .replace(/^extincteurs?\s+/i, '')
    .trim();
  const match = cleaned.match(
    /^(CO\s*[2₂]|[A-Za-zÀ-ÿ]+)\s*[-./]?\s*(\d+(?:[.,]\d+)?)\s*(?:KG|Kg|kg|L|l|G|g)?$/i
  );
  if (!match) {
    return {
      isCompact: false,
      isCo2: false,
      prefix: cleaned || fullName,
      weight: '',
      plainText: cleaned || fullName,
    };
  }
  const rawPrefix = match[1].replace(/\s+/g, '');
  const weight = match[2];
  const isCo2 = /^CO[2₂]$/i.test(rawPrefix);
  const prefix = isCo2 ? 'CO2' : rawPrefix.toUpperCase();
  const plainText = isCo2 ? `CO\u2082.${weight}` : `${prefix}.${weight}`;
  return {
    isCompact: true,
    isCo2,
    prefix,
    weight,
    plainText,
  };
}

export const InvoiceModal: React.FC<InvoiceModalProps> = ({
  lang,
  orderKind,
  orderId,
  orderSerialNumber,
  companyName,
  companyPhone,
  companyEmail,
  initialInvoice,
  onClose,
  onInvoiceSaved,
  onInvoiceSent,
  onInvoiceSynced,
  onNotifyErr,
}) => {
  const fixedOperationType: InvoiceOperationType =
    orderKind === 'cylinder_sale' ? 'sale' : 'maintenance';
  const operationType = fixedOperationType;
  const apiOrderBase =
    orderKind === 'cylinder_sale'
      ? `/api/admin/invoices/by-cylinder-order/${encodeURIComponent(orderId)}`
      : `/api/admin/invoices/by-order/${encodeURIComponent(orderId)}`;

  const [invoice, setInvoice] = useState<InvoiceRecord | null>(initialInvoice);
  const [step, setStep] = useState<WizardStep>(() => {
    if (initialInvoice?.status === 'sent') return 'preview';
    if (initialInvoice && initialInvoice.items.length > 0) return 'review';
    return orderKind === 'cylinder_sale' ? 'review' : 'types';
  });

  const [taxMode, setTaxMode] = useState<InvoiceTaxMode>(initialInvoice?.tax_mode ?? 'ttc');
  const [tvaRateInput, setTvaRateInput] = useState<string>(() => {
    if (initialInvoice?.tax_mode === 'ttc') {
      return formatTvaRateDisplay(initialInvoice.tva_rate ?? 19);
    }
    return '19';
  });

  // Step 4b (details): Date choice ("with_date" | "without_date") & Manual Invoice Number (Number / Locked Current Year)
  const [currentYear, setCurrentYear] = useState<string>(() => String(new Date().getFullYear()));
  const [dateMode, setDateMode] = useState<InvoiceDateMode>(() => {
    if (initialInvoice && initialInvoice.has_date === true && initialInvoice.invoice_date) {
      return 'with_date';
    }
    return 'without_date';
  });
  const [invoiceDate, setInvoiceDate] = useState<string>(() =>
    initialInvoice?.has_date === true && initialInvoice?.invoice_date
      ? initialInvoice.invoice_date
      : ''
  );
  const [invoiceNumberSeq, setInvoiceNumberSeq] = useState<string>(() =>
    extractManualNumberSeq(initialInvoice)
  );

  // Catalog state (extensible extinguisher types)
  const [catalogTypes, setCatalogTypes] = useState<InvoiceExtinguisherType[]>([]);
  const [loadingCatalog, setLoadingCatalog] = useState<boolean>(true);
  const [showCatalogManager, setShowCatalogManager] = useState<boolean>(false);
  const [newTypeName, setNewTypeName] = useState<string>('');
  const [catalogBusy, setCatalogBusy] = useState<boolean>(false);
  const [editingTypeId, setEditingTypeId] = useState<string | null>(null);
  const [editingTypeName, setEditingTypeName] = useState<string>('');
  const [catalogMsg, _setCatalogMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [catalogMsgTick, setCatalogMsgTick] = useState<number>(0);
  const setCatalogMsg = useCallback(
    (msg: { type: 'ok' | 'err'; text: string } | null) => {
      _setCatalogMsg(msg);
      if (msg) setCatalogMsgTick((n) => n + 1);
    },
    []
  );

  // Step 2: Type selection slots (starts strictly with ONE slot when creating a new invoice!)
  const [typeSlots, setTypeSlots] = useState<string[]>(() => {
    if (initialInvoice && initialInvoice.items.length > 0) {
      return initialInvoice.items.map((item) => item.extinguisherTypeId || item.typeName);
    }
    return [''];
  });
  const [duplicateAlert, _setDuplicateAlert] = useState<string | null>(null);
  const [duplicateAlertTick, setDuplicateAlertTick] = useState<number>(0);
  const setDuplicateAlert = useCallback((msg: string | null) => {
    _setDuplicateAlert(msg);
    if (msg) setDuplicateAlertTick((n) => n + 1);
  }, []);

  // Step 3: Selected rows with Quantity + Unit Price
  const [lineDrafts, setLineDrafts] = useState<EditableLineDraft[]>(() => {
    if (initialInvoice && initialInvoice.items.length > 0) {
      return initialInvoice.items.map((item) => ({
        uid: makeUid(),
        extinguisherTypeId: item.extinguisherTypeId,
        typeName: item.typeName,
        qtyInput: String(item.quantity),
        priceInput: formatCentimesFr(item.unitPriceCentimes),
      }));
    }
    return [];
  });

  // Step 3 -> Step 4 Confirmation dialog & Close Confirmation dialog
  const [showContinueConfirm, setShowContinueConfirm] = useState<boolean>(false);
  const [showCloseConfirm, setShowCloseConfirm] = useState<boolean>(false);

  // Step 5: Server-rendered literal PDF PNG pages & zoom
  const [previewPages, setPreviewPages] = useState<string[]>([]);
  const [previewZoom, setPreviewZoom] = useState<number>(100);
  const [loadingPreview, setLoadingPreview] = useState<boolean>(false);
  const [verifyingServerStatus, setVerifyingServerStatus] = useState<boolean>(Boolean(orderId));
  const [serverVerifiedNotice, setServerVerifiedNotice] = useState<string | null>(null);

  const [formError, _setFormError] = useState<string | null>(null);
  const [formErrorTick, setFormErrorTick] = useState<number>(0);
  const setFormError = useCallback((msg: string | null) => {
    _setFormError(msg);
    if (msg) setFormErrorTick((n) => n + 1);
  }, []);
  const [savingDraft, setSavingDraft] = useState<boolean>(false);
  const [sending, setSending] = useState<boolean>(false);
  const [printing, setPrinting] = useState<boolean>(false);
  const isDesktopComputer = useIsDesktopComputer();
  const pdfTicket = useAdminPdfTicket();

  const scrollBodyRef = useRef<HTMLDivElement | null>(null);
  const onInvoiceSyncedRef = useRef(onInvoiceSynced);
  const onInvoiceSavedRef = useRef(onInvoiceSaved);
  useEffect(() => {
    onInvoiceSyncedRef.current = onInvoiceSynced;
  }, [onInvoiceSynced]);
  useEffect(() => {
    onInvoiceSavedRef.current = onInvoiceSaved;
  }, [onInvoiceSaved]);

  const activeCatalogTypes = useMemo(
    () => catalogTypes.filter((t) => t.is_active === 1),
    [catalogTypes]
  );

  const typeById = useMemo(
    () => new Map(catalogTypes.map((t) => [t.id, t])),
    [catalogTypes]
  );

  const loadCatalog = useCallback(async () => {
    setLoadingCatalog(true);
    try {
      const res = await apiFetch<{ types: InvoiceExtinguisherType[] }>(
        '/api/admin/invoices/extinguisher-types',
        { timeoutMs: 10000 }
      );
      setCatalogTypes(sortExtinguisherTypes(res.types || []));
    } catch (err) {
      setFormError(
        extractErrorMessage(
          err,
          lang,
          'تعذر تحميل قائمة أنواع القارورات.',
          'Impossible de charger la liste des types d’extincteurs.'
        )
      );
    } finally {
      setLoadingCatalog(false);
    }
  }, [lang]);

  const fetchLiteralPdfPreview = useCallback(
    async (payload?: {
      operationType: InvoiceOperationType;
      taxMode: InvoiceTaxMode;
      tvaRate: number;
      dateMode: InvoiceDateMode;
      invoiceDate: string;
      invoiceNumberSeq: string;
      items: Array<{
        extinguisherTypeId: string;
        typeName: string;
        quantity: number;
        unitPriceCentimes: number;
      }>;
    }) => {
      setLoadingPreview(true);
      setFormError(null);
      try {
        await syncOrRestoreServerStamp().catch(() => undefined);
        const res = await apiFetch<{
          invoice: InvoiceRecord;
          pages: string[];
          pageCount: number;
        }>(`${apiOrderBase}/preview`, {
          method: 'POST',
          body: JSON.stringify(payload ?? {}),
          timeoutMs: 30000,
        });
        setInvoice(res.invoice);
        setPreviewPages(res.pages || []);
        onInvoiceSyncedRef.current?.(res.invoice);
        if (payload && res.invoice.status === 'draft') {
          onInvoiceSavedRef.current?.(res.invoice);
        }
        return true;
      } catch (err) {
        setFormError(
          extractErrorMessage(
            err,
            lang,
            'تعذر إنشاء معاينة الفاتورة بصيغة PDF.',
            'Impossible de générer l’aperçu PDF de la facture.'
          )
        );
        return false;
      } finally {
        setLoadingPreview(false);
      }
    },
    [apiOrderBase, lang]
  );

  // Sync live catalog & authoritative invoice state (plus cylinder-sale prefill) from server on open
  useEffect(() => {
    let active = true;
    void loadCatalog();
    void prefetchAdminPdfTicket();

    if (!orderId) {
      setVerifyingServerStatus(false);
      return;
    }
    setVerifyingServerStatus(true);
    apiFetch<{
      invoice: InvoiceRecord | null;
      prefillItems?: Array<{
        extinguisherTypeId: string;
        typeName: string;
        quantity: number;
        unitPriceCentimes: number;
      }>;
      todayYmd?: string;
      currentYear?: string;
      companyEmail?: string;
      verifiedByServer?: boolean;
    }>(apiOrderBase, {
      timeoutMs: 10000,
    })
      .then((res) => {
        if (!active) return;
        const serverToday =
          res.todayYmd && /^\d{4}-\d{2}-\d{2}$/.test(res.todayYmd)
            ? res.todayYmd
            : getLocalTodayYmd();
        if (res.currentYear && /^\d{4}$/.test(res.currentYear)) {
          setCurrentYear(res.currentYear);
        } else {
          setCurrentYear(serverToday.slice(0, 4));
        }

        if (res.invoice) {
          const srv = res.invoice;
          setInvoice(srv);
          onInvoiceSyncedRef.current?.(srv);
          setTaxMode(srv.tax_mode);
          setTvaRateInput(
            srv.tax_mode === 'ttc' ? formatTvaRateDisplay(srv.tva_rate ?? 19) : '19'
          );
          if (srv.has_date === false || !srv.invoice_date) {
            setDateMode('without_date');
            setInvoiceDate('');
          } else {
            setDateMode('with_date');
            setInvoiceDate(srv.invoice_date);
          }
          const manualSeq = extractManualNumberSeq(srv);
          if (manualSeq) {
            setInvoiceNumberSeq(manualSeq);
          }
          if (srv.items.length > 0) {
            setTypeSlots(srv.items.map((it) => it.extinguisherTypeId));
            setLineDrafts(
              srv.items.map((it) => ({
                uid: makeUid(),
                extinguisherTypeId: it.extinguisherTypeId,
                typeName: it.typeName,
                qtyInput: String(it.quantity),
                priceInput: formatCentimesFr(it.unitPriceCentimes),
              }))
            );
          }

          if (srv.status === 'sent') {
            setStep('preview');
            setServerVerifiedNotice(
              lang === 'ar'
                ? `تم التأكد عبر الخادم: تم إرسال هذه الفاتورة (رقم ${srv.invoice_number}) مسبقاً إلى (${srv.company_email}) ولا يمكن تعديلها أو إعادة إرسالها.`
                : `Vérifié par le serveur : cette facture (${srv.invoice_number}) a déjà été envoyée à (${srv.company_email}) et ne peut plus être modifiée.`
            );
            void fetchLiteralPdfPreview();
          } else if (srv.items.length > 0) {
            setStep('review');
          }
        } else {
          setInvoiceDate('');
          if (
            orderKind === 'cylinder_sale' &&
            Array.isArray(res.prefillItems) &&
            res.prefillItems.length > 0
          ) {
            setTypeSlots(res.prefillItems.map((it) => it.extinguisherTypeId));
            setLineDrafts(
              res.prefillItems.map((it) => ({
                uid: makeUid(),
                extinguisherTypeId: it.extinguisherTypeId,
                typeName: it.typeName,
                qtyInput: String(it.quantity),
                priceInput: it.unitPriceCentimes > 0 ? formatCentimesFr(it.unitPriceCentimes) : '',
              }))
            );
            setStep('review');
          }
        }
      })
      .catch(() => {
        // Keep initialInvoice snapshot if transient network error occurs
      })
      .finally(() => {
        if (active) setVerifyingServerStatus(false);
      });

    return () => {
      active = false;
    };
  }, [orderId, orderKind, apiOrderBase, lang, loadCatalog, fetchLiteralPdfPreview]);

  // Escape key dismissal while modal is open (scroll/touch isolation is handled globally)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !savingDraft && !sending && !loadingPreview) {
        if (showContinueConfirm) {
          setShowContinueConfirm(false);
        } else {
          onClose();
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [onClose, savingDraft, sending, loadingPreview, showContinueConfirm]);

  const isSent = invoice?.status === 'sent';

  // Live financial calculations across Step 3, 4, 5
  const liveComputation = useMemo(() => {
    const validForTotals: Array<{
      extinguisherTypeId: string;
      typeName: string;
      quantity: number;
      unitPriceCentimes: number;
    }> = [];
    for (const row of lineDrafts) {
      const q = parseQuantityInt(row.qtyInput);
      const p = parsePriceInputToCentimes(row.priceInput);
      if (q !== null && p !== null) {
        validForTotals.push({
          extinguisherTypeId: row.extinguisherTypeId,
          typeName: row.typeName,
          quantity: q,
          unitPriceCentimes: p,
        });
      }
    }
    const parsedTva = taxMode === 'ttc' ? parseTvaRateInput(tvaRateInput) ?? 19 : 0;
    return computeInvoiceTotals({
      items: validForTotals,
      taxMode,
      tvaRate: parsedTva,
    });
  }, [lineDrafts, taxMode, tvaRateInput]);

  // Helper to check if all Step 3 rows are completely valid
  const reviewValidation = useMemo(() => {
    if (lineDrafts.length === 0) {
      return {
        allValid: false,
        firstError:
          lang === 'ar'
            ? 'يجب اختيار نوع قارورة واحد على الأقل.'
            : 'Veuillez sélectionner au moins un type d’extincteur.',
        rowErrors: {} as Record<string, { qty?: string; price?: string; duplicate?: string }>,
      };
    }

    const rowErrors: Record<string, { qty?: string; price?: string; duplicate?: string }> = {};
    const seenIds = new Set<string>();
    let firstError: string | null = null;

    for (const row of lineDrafts) {
      const errs: { qty?: string; price?: string; duplicate?: string } = {};
      if (!row.extinguisherTypeId) {
        errs.duplicate = lang === 'ar' ? 'يرجى تحديد النوع' : 'Sélectionnez le type';
        if (!firstError) firstError = errs.duplicate;
      } else if (seenIds.has(row.extinguisherTypeId)) {
        errs.duplicate =
          lang === 'ar' ? 'نوع مكرر في الفاتورة' : 'Type déjà présent dans la facture';
        if (!firstError) {
          firstError =
            lang === 'ar'
              ? `لا يمكن اختيار النوع «${row.typeName}» مرتين في نفس الفاتورة.`
              : `Le type « ${row.typeName} » est sélectionné en double.`;
        }
      } else {
        seenIds.add(row.extinguisherTypeId);
      }

      const q = parseQuantityInt(row.qtyInput);
      if (q === null) {
        errs.qty = lang === 'ar' ? 'عدد صحيح ≥ 1' : 'Entier ≥ 1';
        if (!firstError) {
          firstError =
            lang === 'ar'
              ? `يرجى إدخال كمية صحيحة (عدد صحيح موجب ≥ 1) لـ «${row.typeName}».`
              : `Quantité invalide (entier >= 1) pour « ${row.typeName} ».`;
        }
      }

      const p = parsePriceInputToCentimes(row.priceInput);
      if (p === null) {
        errs.price = lang === 'ar' ? 'سعر صالح > 0' : 'Prix > 0 requis';
        if (!firstError) {
          firstError =
            lang === 'ar'
              ? `يرجى إدخال سعر وحدوي صالح وأكبر من الصفر لـ «${row.typeName}».`
              : `Prix unitaire invalide (> 0) pour « ${row.typeName} ».`;
        }
      }

      if (errs.qty || errs.price || errs.duplicate) {
        rowErrors[row.uid] = errs;
      }
    }

    return {
      allValid: !firstError,
      firstError,
      rowErrors,
    };
  }, [lineDrafts, lang]);

  // Catalog CRUD handlers
  const handleAddCatalogType = async (e: React.FormEvent) => {
    e.preventDefault();
    if (catalogBusy) return;
    const clean = newTypeName.replace(/\s+/g, ' ').trim();
    if (clean.length < 2) {
      setCatalogMsg({
        type: 'err',
        text: lang === 'ar' ? 'يرجى إدخال اسم لا يقل عن حرفين.' : 'Nom trop court (2 car. min).',
      });
      return;
    }
    setCatalogBusy(true);
    setCatalogMsg(null);
    try {
      const res = await apiFetch<{
        type: InvoiceExtinguisherType;
        types?: InvoiceExtinguisherType[];
      }>('/api/admin/invoices/extinguisher-types', {
        method: 'POST',
        body: JSON.stringify({ name: clean }),
      });
      setCatalogTypes((prev) =>
        sortExtinguisherTypes(res.types || [...prev, res.type])
      );
      setNewTypeName('');
      setCatalogMsg({
        type: 'ok',
        text:
          lang === 'ar'
            ? `تمت إضافة النوع «${res.type.name}» إلى القائمة بنجاح.`
            : `Type « ${res.type.name} » ajouté avec succès.`,
      });
    } catch (err) {
      setCatalogMsg({
        type: 'err',
        text: extractErrorMessage(err, lang, 'تعذر إضافة النوع.', 'Impossible d’ajouter le type.'),
      });
    } finally {
      setCatalogBusy(false);
    }
  };

  const handleSaveCatalogEdit = async (typeId: string) => {
    if (catalogBusy) return;
    const clean = editingTypeName.replace(/\s+/g, ' ').trim();
    if (clean.length < 2) {
      setCatalogMsg({
        type: 'err',
        text: lang === 'ar' ? 'اسم النوع غير صالح.' : 'Nom invalide.',
      });
      return;
    }
    setCatalogBusy(true);
    setCatalogMsg(null);
    try {
      const res = await apiFetch<{
        type: InvoiceExtinguisherType;
        types?: InvoiceExtinguisherType[];
      }>(`/api/admin/invoices/extinguisher-types/${encodeURIComponent(typeId)}`, {
        method: 'PATCH',
        body: JSON.stringify({ name: clean }),
      });
      setCatalogTypes((prev) =>
        sortExtinguisherTypes(
          res.types || prev.map((t) => (t.id === typeId ? res.type : t))
        )
      );
      setLineDrafts((prev) =>
        prev.map((row) =>
          row.extinguisherTypeId === typeId ? { ...row, typeName: res.type.name } : row
        )
      );
      setEditingTypeId(null);
      setEditingTypeName('');
      setCatalogMsg({
        type: 'ok',
        text: lang === 'ar' ? 'تم تحديث اسم النوع بنجاح.' : 'Nom mis à jour avec succès.',
      });
    } catch (err) {
      setCatalogMsg({
        type: 'err',
        text: extractErrorMessage(err, lang, 'تعذر تعديل النوع.', 'Impossible de modifier le type.'),
      });
    } finally {
      setCatalogBusy(false);
    }
  };

  const handleToggleCatalogActive = async (item: InvoiceExtinguisherType) => {
    if (catalogBusy) return;
    setCatalogBusy(true);
    setCatalogMsg(null);
    try {
      const res = await apiFetch<{
        type: InvoiceExtinguisherType;
        types?: InvoiceExtinguisherType[];
      }>(`/api/admin/invoices/extinguisher-types/${encodeURIComponent(item.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ isActive: item.is_active !== 1 }),
      });
      setCatalogTypes((prev) =>
        sortExtinguisherTypes(
          res.types || prev.map((t) => (t.id === item.id ? res.type : t))
        )
      );
    } catch (err) {
      setCatalogMsg({
        type: 'err',
        text: extractErrorMessage(err, lang, 'تعذر تحديث الحالة.', 'Impossible de modifier l’état.'),
      });
    } finally {
      setCatalogBusy(false);
    }
  };

  const handleDeleteCatalogType = async (item: InvoiceExtinguisherType) => {
    if (catalogBusy) return;
    setCatalogBusy(true);
    setCatalogMsg(null);
    try {
      const res = await apiFetch<{
        ok: boolean;
        deactivated?: boolean;
        deleted?: boolean;
        types?: InvoiceExtinguisherType[];
      }>(`/api/admin/invoices/extinguisher-types/${encodeURIComponent(item.id)}`, {
        method: 'DELETE',
      });
      if (res.deactivated) {
        setCatalogTypes((prev) =>
          sortExtinguisherTypes(
            res.types || prev.map((t) => (t.id === item.id ? { ...t, is_active: 0 } : t))
          )
        );
        setCatalogMsg({
          type: 'ok',
          text:
            lang === 'ar'
              ? `النوع «${item.name}» مستخدم في فواتير سابقة فتم أرشفته (تعطيله) مع الحفاظ على سجل الفواتير.`
              : `Le type « ${item.name} » est utilisé dans d’anciennes factures ; il a été archivé.`,
        });
      } else {
        setCatalogTypes((prev) =>
          sortExtinguisherTypes(res.types || prev.filter((t) => t.id !== item.id))
        );
        setTypeSlots((prev) => {
          const filtered = prev.filter((id) => id !== item.id);
          return filtered.length > 0 ? filtered : [''];
        });
        setCatalogMsg({
          type: 'ok',
          text: lang === 'ar' ? `تم حذف النوع «${item.name}».` : `Type « ${item.name} » supprimé.`,
        });
      }
    } catch (err) {
      setCatalogMsg({
        type: 'err',
        text: extractErrorMessage(err, lang, 'تعذر حذف النوع.', 'Impossible de supprimer le type.'),
      });
    } finally {
      setCatalogBusy(false);
    }
  };

  // Step 2 Slot selection handlers
  const handleSelectSlotType = (slotIdx: number, chosenId: string) => {
    setFormError(null);
    setDuplicateAlert(null);

    if (!chosenId) {
      setTypeSlots((prev) => prev.map((v, i) => (i === slotIdx ? '' : v)));
      return;
    }

    const alreadyInOtherSlot = typeSlots.some((v, i) => i !== slotIdx && v === chosenId);
    if (alreadyInOtherSlot) {
      const dupName = typeById.get(chosenId)?.name || chosenId;
      setDuplicateAlert(
        lang === 'ar'
          ? `تنبيه: لا يمكن اختيار نوع القارورة «${dupName}» مرتين داخل الفاتورة الواحدة.`
          : `Attention : impossible de sélectionner « ${dupName} » deux fois dans la même facture.`
      );
      return;
    }

    setTypeSlots((prev) => prev.map((v, i) => (i === slotIdx ? chosenId : v)));
  };

  const handleAddTypeSlot = () => {
    setFormError(null);
    setDuplicateAlert(null);
    setTypeSlots((prev) => [...prev, '']);
  };

  const handleRemoveTypeSlot = (slotIdx: number) => {
    setFormError(null);
    setDuplicateAlert(null);
    setTypeSlots((prev) => {
      if (prev.length <= 1) return [''];
      return prev.filter((_, i) => i !== slotIdx);
    });
  };

  const handleConfirmTypes = () => {
    setFormError(null);
    setDuplicateAlert(null);

    const chosenIds = typeSlots.map((id) => id.trim()).filter(Boolean);
    if (chosenIds.length === 0) {
      setFormError(
        lang === 'ar'
          ? 'يرجى اختيار نوع قارورة واحد على الأقل قبل المتابعة.'
          : 'Veuillez sélectionner au moins un type d’extincteur.'
      );
      return;
    }

    const uniqueCheck = new Set<string>();
    for (const id of chosenIds) {
      if (uniqueCheck.has(id)) {
        const name = typeById.get(id)?.name || id;
        setDuplicateAlert(
          lang === 'ar'
            ? `تنبيه: النوع «${name}» مكرر داخل القائمة. يرجى إزالة التكرار أولاً.`
            : `Attention : le type « ${name} » est en double.`
        );
        return;
      }
      uniqueCheck.add(id);
    }

    // Preserve existing quantities and prices for types already entered!
    const existingByType = new Map(
      lineDrafts.map((row) => [row.extinguisherTypeId, row])
    );

    const nextDrafts: EditableLineDraft[] = chosenIds.map((typeId) => {
      const existing = existingByType.get(typeId);
      const catalogType = typeById.get(typeId);
      const typeName = catalogType?.name || existing?.typeName || typeId;
      if (existing) {
        return {
          ...existing,
          typeName,
        };
      }
      return {
        uid: makeUid(),
        extinguisherTypeId: typeId,
        typeName,
        qtyInput: '',
        priceInput: '',
      };
    });

    setLineDrafts(nextDrafts);
    setStep('review');
  };

  // Step 3 Review row handlers
  const handleRowTypeChange = (uid: string, chosenId: string) => {
    setFormError(null);
    setDuplicateAlert(null);
    if (!chosenId) return;

    const duplicate = lineDrafts.some((r) => r.uid !== uid && r.extinguisherTypeId === chosenId);
    if (duplicate) {
      const dupName = typeById.get(chosenId)?.name || chosenId;
      setFormError(
        lang === 'ar'
          ? `لا يمكن اختيار نفس نوع القارورة «${dupName}» مرتين داخل الفاتورة الواحدة.`
          : `Impossible de sélectionner « ${dupName} » deux fois dans la même facture.`
      );
      return;
    }

    const catalogMatch = typeById.get(chosenId);
    const nextName = catalogMatch?.name || chosenId;
    setLineDrafts((prev) =>
      prev.map((r) =>
        r.uid === uid ? { ...r, extinguisherTypeId: chosenId, typeName: nextName } : r
      )
    );
    setTypeSlots((prev) => {
      const idx = lineDrafts.findIndex((r) => r.uid === uid);
      if (idx === -1) return prev;
      return lineDrafts.map((r, i) => (i === idx ? chosenId : r.extinguisherTypeId));
    });
  };

  const handleRowQtyChange = (uid: string, rawVal: string) => {
    setFormError(null);
    const clean = rawVal
      .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
      .replace(/[^\d]/g, '')
      .slice(0, 7);
    setLineDrafts((prev) =>
      prev.map((r) => (r.uid === uid ? { ...r, qtyInput: clean } : r))
    );
  };

  const handleRowPriceChange = (uid: string, rawVal: string) => {
    setFormError(null);
    const clean = rawVal
      .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
      .replace(/[^0-9.,\s]/g, '')
      .slice(0, 18);
    setLineDrafts((prev) =>
      prev.map((r) => (r.uid === uid ? { ...r, priceInput: clean } : r))
    );
  };

  const handleRowPriceBlur = (uid: string) => {
    setLineDrafts((prev) =>
      prev.map((r) => {
        if (r.uid !== uid) return r;
        const centimes = parsePriceInputToCentimes(r.priceInput);
        if (centimes === null) return r;
        return { ...r, priceInput: formatCentimesFr(centimes) };
      })
    );
  };

  const handleDeleteRow = (uid: string) => {
    setFormError(null);
    setLineDrafts((prev) => {
      const filtered = prev.filter((r) => r.uid !== uid);
      setTypeSlots(
        filtered.length > 0 ? filtered.map((r) => r.extinguisherTypeId) : ['']
      );
      return filtered;
    });
  };

  const handleMoveRow = (idx: number, dir: -1 | 1) => {
    const targetIdx = idx + dir;
    setLineDrafts((prev) => {
      if (targetIdx < 0 || targetIdx >= prev.length) return prev;
      const copy = [...prev];
      const [moved] = copy.splice(idx, 1);
      copy.splice(targetIdx, 0, moved);
      setTypeSlots(copy.map((r) => r.extinguisherTypeId));
      return copy;
    });
  };

  const buildDraftBasePayload = () => {
    if (!reviewValidation.allValid) {
      return {
        ok: false as const,
        message:
          reviewValidation.firstError ||
          (lang === 'ar' ? 'يرجى إكمال جميع البيانات بشكل صحيح.' : 'Données incomplètes.'),
      };
    }

    let parsedTvaRate = 0;
    if (taxMode === 'ttc') {
      const r = parseTvaRateInput(tvaRateInput);
      if (r === null) {
        return {
          ok: false as const,
          message:
            lang === 'ar'
              ? 'يرجى إدخال نسبة رسوم صالحة بين 0% و 100%.'
              : 'Veuillez saisir un taux de TVA valide entre 0% et 100%.',
        };
      }
      parsedTvaRate = r;
    }

    const items = lineDrafts.map((row) => ({
      extinguisherTypeId: row.extinguisherTypeId,
      typeName: row.typeName,
      quantity: parseQuantityInt(row.qtyInput)!,
      unitPriceCentimes: parsePriceInputToCentimes(row.priceInput)!,
    }));

    return {
      ok: true as const,
      payload: {
        operationType,
        taxMode,
        tvaRate: parsedTvaRate,
        items,
      },
    };
  };

  const buildFullInvoicePayload = () => {
    const base = buildDraftBasePayload();
    if (!base.ok) return base;

    if (dateMode === 'with_date' && !/^\d{4}-\d{2}-\d{2}$/.test(invoiceDate.trim())) {
      return {
        ok: false as const,
        message:
          lang === 'ar'
            ? 'يرجى تحديد تاريخ صحيح للفاتورة.'
            : 'Veuillez sélectionner une date de facture valide.',
      };
    }

    const cleanSeq = invoiceNumberSeq
      .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
      .trim();
    if (!/^\d{1,6}$/.test(cleanSeq)) {
      return {
        ok: false as const,
        message:
          lang === 'ar'
            ? 'يرجى كتابة رقم الفاتورة يدوياً (أرقام فقط، مثال: 06).'
            : 'Veuillez saisir le numéro de facture manuellement (ex : 06).',
      };
    }

    return {
      ok: true as const,
      payload: {
        ...base.payload,
        dateMode,
        invoiceDate: dateMode === 'with_date' ? invoiceDate.trim() : '',
        invoiceNumberSeq: cleanSeq,
      },
    };
  };

  const handleRequestContinueFromReview = () => {
    setFormError(null);
    if (!reviewValidation.allValid) {
      setFormError(
        reviewValidation.firstError ||
          (lang === 'ar'
            ? 'يرجى التأكد من صحة الكميات والأسعار لجميع الأنواع.'
            : 'Veuillez vérifier les quantités et prix de chaque ligne.')
      );
      return;
    }
    setShowContinueConfirm(true);
  };

  const handleConfirmContinueToTax = async () => {
    const built = buildDraftBasePayload();
    if (!built.ok) {
      setShowContinueConfirm(false);
      setFormError(built.message);
      return;
    }
    setSavingDraft(true);
    setFormError(null);
    try {
      const res = await apiFetch<{ invoice: InvoiceRecord }>(apiOrderBase, {
        method: 'PUT',
        body: JSON.stringify(built.payload),
        timeoutMs: 12000,
      });
      setInvoice(res.invoice);
      onInvoiceSavedRef.current?.(res.invoice);
      setShowContinueConfirm(false);
      setStep('tax');
    } catch (err) {
      setShowContinueConfirm(false);
      setFormError(
        extractErrorMessage(
          err,
          lang,
          'تعذر حفظ مسودة الفاتورة.',
          'Impossible d’enregistrer le brouillon.'
        )
      );
    } finally {
      setSavingDraft(false);
    }
  };

  const handleContinueFromTax = () => {
    setFormError(null);
    if (taxMode === 'ttc' && parseTvaRateInput(tvaRateInput) === null) {
      setFormError(
        lang === 'ar'
          ? 'يرجى إدخال نسبة رسوم صالحة بين 0% و 100%.'
          : 'Veuillez saisir un taux de TVA valide entre 0% et 100%.'
      );
      return;
    }
    setStep('details');
  };

  const handleGoToPreview = async () => {
    const built = buildFullInvoicePayload();
    if (!built.ok) {
      setFormError(built.message);
      return;
    }
    const ok = await fetchLiteralPdfPreview(built.payload);
    if (ok) {
      setPreviewZoom(100);
      setStep('preview');
    }
  };

  const handleSendInvoice = async () => {
    if (sending || isSent) return;
    const built = buildFullInvoicePayload();
    if (!built.ok) {
      setFormError(built.message);
      return;
    }
    setSending(true);
    setFormError(null);
    try {
      const res = await apiFetch<{
        invoice: InvoiceRecord;
        messageAr?: string;
        messageFr?: string;
      }>(`${apiOrderBase}/send`, {
        method: 'POST',
        body: JSON.stringify(built.payload),
        timeoutMs: 40000,
      });
      setInvoice(res.invoice);
      const okMsg =
        lang === 'ar'
          ? res.messageAr ||
            `تم إرسال الفاتورة رقم (${res.invoice.invoice_number}) إلى المؤسسة بنجاح.`
          : res.messageFr ||
            `Facture n° ${res.invoice.invoice_number} envoyée avec succès.`;
      onInvoiceSent?.(res.invoice, okMsg);
      onClose();
    } catch (err) {
      const eObj = err as {
        code?: string;
        error?: string;
        messageAr?: string;
        messageFr?: string;
        message?: string;
        invoice?: InvoiceRecord;
        data?: { error?: string; invoice?: InvoiceRecord; messageAr?: string; messageFr?: string };
      };
      const alreadySent =
        eObj.code === 'INVOICE_ALREADY_SENT' ||
        eObj.error === 'INVOICE_ALREADY_SENT' ||
        eObj.data?.error === 'INVOICE_ALREADY_SENT';

      if (alreadySent) {
        const srv = eObj.invoice || eObj.data?.invoice || null;
        if (srv) {
          setInvoice(srv);
          onInvoiceSyncedRef.current?.(srv);
        }
        setServerVerifiedNotice(
          lang === 'ar'
            ? eObj.messageAr ||
                `تم التأكد عبر الخادم: تم إرسال هذه الفاتورة مسبقاً ولا يمكن إعادة إرسالها.`
            : eObj.messageFr ||
                `Vérifié par le serveur : cette facture a déjà été envoyée et ne peut plus être renvoyée.`
        );
        void fetchLiteralPdfPreview();
        return;
      }

      setFormError(
        extractErrorMessage(
          err,
          lang,
          'فشل إرسال الفاتورة عبر Gmail. بقيت مسودة ويمكنك المحاولة مجدداً.',
          'Échec de l’envoi par Gmail. La facture reste en brouillon.'
        )
      );
      onNotifyErr(err);
    } finally {
      setSending(false);
    }
  };

  const handlePrintPages = async () => {
    if (!invoice?.id || printing) return;

    setPrinting(true);
    setFormError(null);

    try {
      const ticket = getCachedAdminPdfTicket() || (await prefetchAdminPdfTicket(true));
      const printUrl = buildAdminPdfUrlForTicket(
        ticket,
        `/api/admin/invoices/${encodeURIComponent(invoice.id)}/pdf`,
        { withoutStamp: true }
      );
      if (!printUrl) {
        throw new Error('NO_PRINT_URL');
      }
      openUrlInPrintTab(printUrl);
    } catch {
      setFormError(
        lang === 'ar'
          ? 'تعذر فتح ملف الطباعة بدون ختم. يمكنك المحاولة مجدداً أو تنزيل الملف.'
          : 'Impossible d’ouvrir le fichier d’impression sans cachet.'
      );
    } finally {
      setPrinting(false);
    }
  };

  const stepMeta: Array<{ id: WizardStep; num: number; labelAr: string; labelFr: string }> =
    orderKind === 'cylinder_sale'
      ? [
          { id: 'review', num: 1, labelAr: 'مراجعة وتعديل البيانات', labelFr: 'Vérifier & modifier' },
          { id: 'tax', num: 2, labelAr: 'الرسوم', labelFr: 'TVA' },
          { id: 'details', num: 3, labelAr: 'الموعد والرقم', labelFr: 'Date & N°' },
          { id: 'preview', num: 4, labelAr: 'المعاينة والإرسال', labelFr: 'Aperçu & envoi' },
        ]
      : [
          { id: 'types', num: 1, labelAr: 'الأنواع', labelFr: 'Types' },
          { id: 'review', num: 2, labelAr: 'البيانات', labelFr: 'Saisie' },
          { id: 'tax', num: 3, labelAr: 'الرسوم', labelFr: 'TVA' },
          { id: 'details', num: 4, labelAr: 'الموعد والرقم', labelFr: 'Date & N°' },
          { id: 'preview', num: 5, labelAr: 'المعاينة', labelFr: 'Aperçu' },
        ];

  const stepperTargetStep: WizardStep =
    orderKind === 'cylinder_sale' && step === 'types' ? 'review' : step;
  const activeStepIdx = stepMeta.findIndex((s) => s.id === stepperTargetStep);
  const effectiveCompanyEmail = invoice?.company_email || companyEmail;
  const effectiveCompanyName = invoice?.company_name || companyName;
  const firstSlotSelected = Boolean(typeSlots[0] && typeSlots[0].trim().length > 0);
  const showInvoiceNumberBadge = Boolean(
    invoice?.invoice_number &&
      (isSent || (invoice.manual_number_set !== false && !/^DRAFT-/i.test(invoice.invoice_number)))
  );

  const requestClose = useCallback(() => {
    if (savingDraft || sending || loadingPreview) return;
    if (isSent) {
      onClose();
      return;
    }
    setShowCloseConfirm(true);
  }, [isSent, loadingPreview, onClose, savingDraft, sending]);

  return (
    <div
      className="fixed inset-0 z-50 bg-black/85 flex items-center justify-center p-2.5 sm:p-5 overflow-hidden touch-none"
      role="dialog"
      aria-modal="true"
      aria-label={lang === 'ar' ? 'نظام الفواتير الرسمي' : 'Facturation officielle'}
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          requestClose();
        }
      }}
    >
      <div
        className="w-full max-w-5xl max-h-[92dvh] flex flex-col rounded-2xl border border-zinc-800 bg-[#121216] shadow-2xl overflow-hidden relative"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="shrink-0 flex flex-wrap items-center justify-between gap-3 px-4 sm:px-6 py-3.5 border-b border-zinc-800 bg-zinc-950/80">
          <div className="flex items-center gap-3 min-w-0">
            <div className="h-9 w-9 rounded-xl bg-red-600/15 border border-red-600/30 text-red-500 flex items-center justify-center shrink-0">
              <Receipt className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-display text-base sm:text-lg font-bold text-white truncate">
                  {lang === 'ar' ? 'الفاتورة الرسمية' : 'Facture officielle'}
                </h2>
                {showInvoiceNumberBadge && invoice?.invoice_number && (
                  <span
                    dir="ltr"
                    className="rounded-md border border-zinc-700 bg-zinc-900 px-2 py-0.5 text-[11px] font-mono-tabular font-bold text-zinc-200"
                  >
                    Nº: {invoice.invoice_number}
                  </span>
                )}
                {operationType && (
                  <span className="rounded-md border border-red-600/30 bg-red-600/10 px-2 py-0.5 text-[11px] font-semibold text-red-300">
                    {operationType === 'maintenance'
                      ? lang === 'ar'
                        ? 'صيانة قارورات الإطفاء'
                        : 'Maintenance'
                      : lang === 'ar'
                      ? 'بيع قارورات الإطفاء الجديدة'
                      : 'Vente neuve'}
                  </span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs text-zinc-400 mt-0.5">
                <span className="font-semibold text-zinc-200">
                  <BidiText text={effectiveCompanyName} />
                </span>
                <span>·</span>
                <span dir="ltr" className="font-mono-tabular select-text">
                  {companyPhone}
                </span>
                <span>·</span>
                <span dir="ltr" className="font-mono-tabular">
                  {orderSerialNumber}
                </span>
              </div>
            </div>
          </div>

          {isSent && (
            <span className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1 text-xs font-semibold text-emerald-400 shrink-0">
              <Lock className="h-3.5 w-3.5" />
              <span>{lang === 'ar' ? 'مرسلة ومغلقة نهائياً' : 'Envoyée & verrouillée'}</span>
            </span>
          )}
        </div>

        {/* Multi-Step Stepper (visible for draft / creation) */}
        {!isSent && (
          <div className="shrink-0 border-b border-zinc-800/80 bg-zinc-950/40 px-4 sm:px-6 pt-2.5 pb-2 overflow-x-auto space-y-2">
            <div className="flex items-center justify-between gap-2 min-w-[540px]">
              {stepMeta.map((item, idx) => {
                const active = item.id === stepperTargetStep;
                const done = idx < activeStepIdx;
                return (
                  <div key={item.id} className="flex items-center gap-2 flex-1 last:flex-none">
                    <div
                      className={`inline-flex items-center gap-2 rounded-lg px-2.5 py-1 text-xs font-semibold whitespace-nowrap transition-all duration-300 ease-out motion-reduce:transition-none ${
                        active
                          ? 'bg-red-600 text-white scale-[1.03] shadow-sm shadow-red-950/50'
                          : done
                          ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                          : 'bg-zinc-900 text-zinc-400 border border-zinc-800'
                      }`}
                    >
                      <span className="font-mono-tabular">{item.num}</span>
                      <span>{lang === 'ar' ? item.labelAr : item.labelFr}</span>
                    </div>
                    {idx < stepMeta.length - 1 && (
                      <div
                        className={`h-0.5 flex-1 rounded-full transition-colors duration-500 ease-out motion-reduce:transition-none ${
                          done ? 'bg-emerald-500/60' : 'bg-zinc-800'
                        }`}
                      />
                    )}
                  </div>
                );
              })}
            </div>
            <div className="h-1 w-full rounded-full bg-zinc-900 overflow-hidden">
              <div
                className="h-full rounded-full bg-gradient-to-l from-red-500 to-emerald-500 transition-[width] duration-500 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none"
                style={{
                  width: `${
                    stepMeta.length <= 1
                      ? 100
                      : Math.max(8, Math.round(((activeStepIdx + 1) / stepMeta.length) * 100))
                  }%`,
                }}
              />
            </div>
          </div>
        )}

        {/* Scrollable Body */}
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

          {duplicateAlert && (
            <div
              data-notice-scroll="true"
              data-notice-tick={duplicateAlertTick}
              role="alert"
              className="rounded-xl border border-amber-500/50 bg-amber-950/35 px-4 py-3 text-xs sm:text-sm text-amber-200 flex items-start gap-2.5"
            >
              <AlertTriangle className="h-4 w-4 text-amber-400 shrink-0 mt-0.5" />
              <span className="leading-relaxed font-semibold">{duplicateAlert}</span>
            </div>
          )}

          {/* STEP 1 (Maintenance) / Optional Add-Types Drawer: Select Extinguisher Types */}
          <OrderedStagePanel
            stageKey={step}
            order={INVOICE_WIZARD_STEP_ORDER}
            axis="horizontal"
          >
          {step === 'types' && !isSent && (
            <div className="space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="font-display text-base sm:text-lg font-bold text-white">
                    {lang === 'ar' ? 'اختيار أنواع القارورات' : 'Sélection des types d’extincteurs'}
                  </h3>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    setCatalogMsg(null);
                    setShowCatalogManager((v) => !v);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-700 bg-zinc-900 px-3 py-2 text-xs font-semibold text-zinc-200 hover:border-red-600 hover:text-white transition-colors"
                >
                  <Settings2 className="h-3.5 w-3.5 text-red-500" />
                  <span>{lang === 'ar' ? 'إدارة أنواع القارورات' : 'Gérer les types'}</span>
                </button>
              </div>

              {/* Extensible Catalog Settings Drawer */}
              {showCatalogManager && (
                <div className="rounded-2xl border border-zinc-700 bg-zinc-950/90 p-4 sm:p-5 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h4 className="text-sm font-bold text-white">
                        {lang === 'ar'
                          ? 'قائمة أنواع القارورات القابلة للتطوير'
                          : 'Catalogue extensible des types'}
                      </h4>
                    </div>
                    <button
                      type="button"
                      onClick={() => setShowCatalogManager(false)}
                      className="text-xs text-zinc-400 hover:text-white font-semibold"
                    >
                      {lang === 'ar' ? 'إخفاء' : 'Fermer'}
                    </button>
                  </div>

                  {catalogMsg && (
                    catalogMsg.type === 'ok' ? (
                      <SuccessNoticeBanner
                        message={catalogMsg.text}
                        noticeKey={catalogMsgTick}
                        closeLabel={lang === 'ar' ? 'إغلاق' : 'Fermer'}
                        className="px-3.5 py-2.5 text-xs"
                        onDismiss={() => setCatalogMsg(null)}
                      />
                    ) : (
                      <div
                        data-notice-scroll="true"
                        data-notice-tick={catalogMsgTick}
                        role="alert"
                        className="rounded-xl border border-red-600/40 bg-red-950/40 px-3.5 py-2.5 text-xs font-medium text-red-300"
                      >
                        {catalogMsg.text}
                      </div>
                    )
                  )}

                  <form onSubmit={handleAddCatalogType} className="flex flex-wrap gap-2">
                    <input
                      type="text"
                      value={newTypeName}
                      onChange={(e) => setNewTypeName(e.target.value)}
                      placeholder=""
                      className="flex-1 min-w-[220px] rounded-xl border border-zinc-700 bg-[#121216] px-3.5 py-2 text-xs sm:text-sm text-white placeholder-zinc-500 focus:border-red-600 focus:outline-none"
                      dir={resolveSmartInputDir(newTypeName, lang)}
                    />
                    <button
                      type="submit"
                      disabled={catalogBusy}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-red-600 px-4 py-2 text-xs sm:text-sm font-bold text-white hover:bg-red-700 disabled:opacity-50"
                    >
                      <Plus className="h-4 w-4" />
                      <span>{lang === 'ar' ? 'إضافة نوع جديد' : 'Ajouter'}</span>
                    </button>
                  </form>

                  <div className="max-h-56 overflow-y-auto divide-y divide-zinc-800/80 rounded-xl border border-zinc-800 bg-[#121216]">
                    {catalogTypes.map((item) => {
                      const isEditingThis = editingTypeId === item.id;
                      return (
                        <div
                          key={item.id}
                          className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-xs"
                        >
                          {isEditingThis ? (
                            <div className="flex-1 flex items-center gap-2 min-w-[200px]">
                              <input
                                type="text"
                                value={editingTypeName}
                                onChange={(e) => setEditingTypeName(e.target.value)}
                                className="flex-1 rounded-lg border border-red-600 bg-zinc-950 px-2.5 py-1.5 text-xs text-white focus:outline-none"
                                dir={resolveSmartInputDir(editingTypeName, lang)}
                              />
                              <button
                                type="button"
                                disabled={catalogBusy}
                                onClick={() => void handleSaveCatalogEdit(item.id)}
                                className="rounded-lg bg-emerald-600 px-2.5 py-1.5 font-semibold text-white hover:bg-emerald-700"
                              >
                                {lang === 'ar' ? 'حفظ' : 'Valider'}
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingTypeId(null);
                                  setEditingTypeName('');
                                }}
                                className="rounded-lg border border-zinc-700 px-2.5 py-1.5 text-zinc-300 hover:text-white"
                              >
                                {lang === 'ar' ? 'إلغاء' : 'Annuler'}
                              </button>
                            </div>
                          ) : (
                            <div className="flex items-center gap-2 min-w-0">
                              <BidiText
                                text={item.name}
                                className={`font-semibold truncate ${
                                  item.is_active === 1 ? 'text-white' : 'text-zinc-500 line-through'
                                }`}
                              />
                              {item.is_active !== 1 && (
                                <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] text-zinc-400">
                                  {lang === 'ar' ? 'مؤرشف' : 'Inactif'}
                                </span>
                              )}
                            </div>
                          )}

                          {!isEditingThis && (
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingTypeId(item.id);
                                  setEditingTypeName(item.name);
                                }}
                                title={lang === 'ar' ? 'تعديل الاسم' : 'Modifier'}
                                className="rounded-lg border border-zinc-800 bg-zinc-900 p-1.5 text-zinc-300 hover:text-white hover:border-zinc-700"
                              >
                                <Pencil className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                disabled={catalogBusy}
                                onClick={() => void handleToggleCatalogActive(item)}
                                className="rounded-lg border border-zinc-800 bg-zinc-900 px-2 py-1 text-[11px] font-semibold text-zinc-300 hover:text-white"
                              >
                                {item.is_active === 1
                                  ? lang === 'ar'
                                    ? 'تعطيل'
                                    : 'Désactiver'
                                  : lang === 'ar'
                                  ? 'تفعيل'
                                  : 'Activer'}
                              </button>
                              <button
                                type="button"
                                disabled={catalogBusy}
                                onClick={() => void handleDeleteCatalogType(item)}
                                title={lang === 'ar' ? 'حذف' : 'Supprimer'}
                                className="rounded-lg border border-zinc-800 bg-zinc-900 p-1.5 text-red-400 hover:bg-red-950/40"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Selector Slots (Starts strictly with ONE slot) */}
              <div className="rounded-2xl border border-zinc-800 bg-zinc-950/70 p-4 sm:p-5 space-y-3.5">
                {loadingCatalog ? (
                  <div className="py-6 text-center text-xs text-zinc-400">
                    {lang === 'ar' ? 'جاري تحميل أنواع القارورات...' : 'Chargement des types...'}
                  </div>
                ) : (
                  <div className="space-y-3">
                    {typeSlots.map((slotVal, idx) => {
                      const availableAndCurrent = catalogTypes.filter(
                        (t) => t.is_active === 1 || t.id === slotVal
                      );
                      return (
                        <div key={`slot-${idx}`} className="flex items-center gap-2.5">
                          <span className="h-9 w-9 rounded-xl border border-zinc-800 bg-[#121216] text-xs font-mono-tabular font-bold text-zinc-400 flex items-center justify-center shrink-0">
                            {idx + 1}
                          </span>
                          <select
                            value={slotVal}
                            onChange={(e) => handleSelectSlotType(idx, e.target.value)}
                            dir="auto"
                            className="flex-1 h-10 rounded-xl border border-zinc-700 bg-[#121216] px-3 text-sm font-medium text-white focus:border-red-600 focus:outline-none"
                          >
                            <option value="">
                              {lang === 'ar'
                                ? '-- اختر نوع القارورة --'
                                : '-- Choisir un type d’extincteur --'}
                            </option>
                            {availableAndCurrent.map((opt) => {
                              const usedElsewhere = typeSlots.some(
                                (other, otherIdx) => otherIdx !== idx && other === opt.id
                              );
                              return (
                                <option key={opt.id} value={opt.id}>
                                  {opt.name}
                                  {usedElsewhere
                                    ? lang === 'ar'
                                      ? ' (مختار مسبقاً)'
                                      : ' (déjà sélectionné)'
                                    : ''}
                                </option>
                              );
                            })}
                          </select>

                          {typeSlots.length > 1 && (
                            <button
                              type="button"
                              onClick={() => handleRemoveTypeSlot(idx)}
                              aria-label={lang === 'ar' ? 'حذف الخانة' : 'Supprimer'}
                              className="h-10 w-10 rounded-xl border border-zinc-800 bg-[#121216] text-zinc-400 hover:text-red-400 hover:border-red-600/40 flex items-center justify-center shrink-0"
                            >
                              <Trash2 className="h-4 w-4" />
                            </button>
                          )}
                        </div>
                      );
                    })}

                    {/* "+" Button appears strictly after the first type is chosen */}
                    {firstSlotSelected && (
                      <div className="pt-1 flex items-center gap-2.5">
                        <button
                          type="button"
                          onClick={handleAddTypeSlot}
                          className="inline-flex items-center gap-1.5 rounded-xl border border-dashed border-red-600/60 bg-red-950/20 px-3.5 py-2 text-xs font-bold text-red-300 hover:bg-red-950/40 transition-colors"
                        >
                          <Plus className="h-4 w-4" />
                          <span>{lang === 'ar' ? 'إضافة نوع آخر' : 'Ajouter un autre type'}</span>
                        </button>
                        <span className="text-[11px] text-zinc-500">
                          {lang === 'ar'
                            ? `تم اختيار ${typeSlots.filter(Boolean).length} نوع`
                            : `${typeSlots.filter(Boolean).length} type(s) sélectionné(s)`}
                        </span>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* STEP 3: Review Selected Types & Enter Quantities / Unit Prices */}
          {step === 'review' && !isSent && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2.5">
                <div>
                  <h3 className="font-display text-base sm:text-lg font-bold text-white">
                    {lang === 'ar'
                      ? 'مراجعة الأنواع وإدخال الكميات والأسعار'
                      : 'Quantités et prix unitaires HT'}
                  </h3>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setFormError(null);
                      setTypeSlots(
                        lineDrafts.length > 0
                          ? [...lineDrafts.map((r) => r.extinguisherTypeId), '']
                          : ['']
                      );
                      setStep('types');
                    }}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-700 bg-zinc-900 px-3 py-2 text-xs font-semibold text-zinc-200 hover:border-red-600 hover:text-white"
                  >
                    <Plus className="h-3.5 w-3.5 text-red-500" />
                    <span>{lang === 'ar' ? 'إضافة / تعديل الأنواع' : 'Ajouter / modifier types'}</span>
                  </button>
                </div>
              </div>

              {orderKind === 'cylinder_sale' && !invoice && lineDrafts.length > 0 && (
                <div className="rounded-xl border border-emerald-600/30 bg-emerald-950/25 px-4 py-2.5 text-xs text-emerald-200 flex items-center gap-2">
                  <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
                  <span>
                    {lang === 'ar'
                      ? 'تم تحميل القارورات والكميات والأسعار التي اختارتها المؤسسة مسبقاً — يمكنك تعديل أي قيمة أو نوع ثم الضغط على «متابعة».'
                      : 'Les modèles, quantités et prix commandés par l’entreprise ont été préremplis — vous pouvez tout ajuster avant de continuer.'}
                  </span>
                </div>
              )}

              {verifyingServerStatus && lineDrafts.length === 0 ? (
                <div className="rounded-2xl border border-zinc-800 bg-zinc-950/70 p-10 flex flex-col items-center justify-center gap-3 text-zinc-400">
                  <RefreshCw className="h-5 w-5 animate-spin text-red-500" />
                  <span className="text-xs sm:text-sm font-medium">
                    {lang === 'ar'
                      ? 'جاري استيراد بيانات القارورات والأسعار من طلبية المؤسسة...'
                      : 'Chargement des articles de la commande...'}
                  </span>
                </div>
              ) : lineDrafts.length === 0 ? (
                <div className="rounded-2xl border border-zinc-800 bg-zinc-950/70 p-8 text-center space-y-3">
                  <p className="text-sm text-zinc-400">
                    {lang === 'ar'
                      ? 'لا توجد أنواع مضافة حالياً. يرجى اختيار نوع واحد على الأقل.'
                      : 'Aucun type sélectionné actuellement.'}
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      setTypeSlots(['']);
                      setStep('types');
                    }}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-red-600 px-4 py-2 text-xs font-bold text-white hover:bg-red-700"
                  >
                    <Plus className="h-4 w-4" />
                    <span>{lang === 'ar' ? 'اختيار الأنواع' : 'Choisir les types'}</span>
                  </button>
                </div>
              ) : (
                <div className="rounded-2xl border border-zinc-800 bg-zinc-950/70 overflow-hidden">
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm border-collapse min-w-[740px]">
                      <thead>
                        <tr className="border-b border-zinc-800 bg-zinc-950 text-xs font-bold text-zinc-400">
                          <th className="py-3 px-3 text-center w-14">Ref</th>
                          <th className="py-3 px-3 text-start w-36 min-w-[136px]">
                            {lang === 'ar' ? 'نوع القارورة (Désignation)' : 'Désignation'}
                          </th>
                          <th className="py-3 px-3 text-center w-32">
                            {lang === 'ar' ? 'الكمية (Qté)' : 'Quantité'}
                          </th>
                          <th className="py-3 px-3 text-center w-44">
                            {lang === 'ar' ? 'السعر الوحدوي (PU HT)' : 'Prix unitaire HT'}
                          </th>
                          <th className="py-3 px-3 text-end w-40">
                            {lang === 'ar' ? 'المجموع (Montant HT)' : 'Montant HT'}
                          </th>
                          <th className="py-3 px-3 text-center w-24">
                            {lang === 'ar' ? 'إجراءات' : 'Actions'}
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-zinc-800/80">
                        {lineDrafts.map((row, idx) => {
                          const errs = reviewValidation.rowErrors[row.uid];
                          const q = parseQuantityInt(row.qtyInput);
                          const p = parsePriceInputToCentimes(row.priceInput);
                          const lineCentimes = q !== null && p !== null ? q * p : null;

                          const rowCatalogOptions = catalogTypes.filter(
                            (t) => t.is_active === 1 || t.id === row.extinguisherTypeId
                          );
                          const selectedOptionName =
                            rowCatalogOptions.find((o) => o.id === row.extinguisherTypeId)?.name ||
                            row.typeName;
                          const shortDisplay = formatShortExtinguisherDisplay(selectedOptionName);

                          return (
                            <tr key={row.uid} className="hover:bg-zinc-900/40 align-top">
                              <td className="py-3 px-3 text-center font-mono-tabular font-bold text-zinc-400 pt-5">
                                {idx + 1}
                              </td>
                              <td className="py-3 px-3 min-w-[136px]">
                                <div
                                  dir="ltr"
                                  className={`relative flex items-center justify-between gap-2 w-full min-w-[112px] h-10 rounded-xl border bg-[#121216] px-2.5 text-sm text-white transition-colors focus-within:ring-1 ${
                                    errs?.duplicate
                                      ? 'border-amber-500 focus-within:ring-amber-500/40'
                                      : 'border-zinc-700 focus-within:border-red-600 focus-within:ring-red-600/30'
                                  }`}
                                >
                                  <span className="whitespace-nowrap select-none pointer-events-none flex items-baseline tracking-tight leading-none">
                                    {shortDisplay.isCompact ? (
                                      shortDisplay.isCo2 ? (
                                        <>
                                          <span className="text-[12px] font-semibold text-zinc-300">
                                            CO
                                          </span>
                                          <sub className="text-[9px] font-medium text-zinc-400 leading-none relative top-[2px]">
                                            2
                                          </sub>
                                          <span className="text-zinc-400 font-bold mx-[1px]">.</span>
                                          <span className="text-[15px] font-extrabold text-white font-mono-tabular">
                                            {shortDisplay.weight}
                                          </span>
                                        </>
                                      ) : (
                                        <>
                                          <span className="text-[12px] font-semibold text-zinc-300">
                                            {shortDisplay.prefix}
                                          </span>
                                          <span className="text-zinc-400 font-bold mx-[1px]">.</span>
                                          <span className="text-[15px] font-extrabold text-white font-mono-tabular">
                                            {shortDisplay.weight}
                                          </span>
                                        </>
                                      )
                                    ) : (
                                      <span className="text-xs sm:text-sm font-semibold text-white">
                                        {shortDisplay.plainText}
                                      </span>
                                    )}
                                  </span>
                                  <ChevronDown className="h-3.5 w-3.5 text-zinc-400 shrink-0 pointer-events-none" />
                                  <select
                                    value={row.extinguisherTypeId}
                                    onChange={(e) => handleRowTypeChange(row.uid, e.target.value)}
                                    dir="ltr"
                                    aria-label={
                                      lang === 'ar' ? 'نوع القارورة (Désignation)' : 'Désignation'
                                    }
                                    className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                                  >
                                    {rowCatalogOptions.map((opt) => (
                                      <option key={opt.id} value={opt.id}>
                                        {formatShortExtinguisherDisplay(opt.name).plainText}
                                      </option>
                                    ))}
                                  </select>
                                </div>
                                {errs?.duplicate && (
                                  <p className="text-[11px] text-amber-400 mt-1">{errs.duplicate}</p>
                                )}
                              </td>
                              <td className="py-3 px-3">
                                <input
                                  type="text"
                                  inputMode="numeric"
                                  dir="ltr"
                                  value={row.qtyInput}
                                  placeholder="10"
                                  onChange={(e) => handleRowQtyChange(row.uid, e.target.value)}
                                  className={`w-full h-10 rounded-xl border bg-[#121216] px-2.5 text-center font-mono-tabular text-sm font-bold text-white placeholder-zinc-600 focus:outline-none ${
                                    row.qtyInput !== '' && errs?.qty
                                      ? 'border-red-500'
                                      : 'border-zinc-700 focus:border-red-600'
                                  }`}
                                />
                                {row.qtyInput !== '' && errs?.qty && (
                                  <p className="text-[11px] text-red-400 text-center mt-1">
                                    {errs.qty}
                                  </p>
                                )}
                              </td>
                              <td className="py-3 px-3">
                                <input
                                  type="text"
                                  inputMode="decimal"
                                  dir="ltr"
                                  value={row.priceInput}
                                  placeholder="DZD"
                                  onChange={(e) => handleRowPriceChange(row.uid, e.target.value)}
                                  onBlur={() => handleRowPriceBlur(row.uid)}
                                  className={`w-full h-10 rounded-xl border bg-[#121216] px-3 text-end font-mono-tabular text-sm font-bold text-white placeholder-zinc-600 focus:outline-none ${
                                    row.priceInput !== '' && errs?.price
                                      ? 'border-red-500'
                                      : 'border-zinc-700 focus:border-red-600'
                                  }`}
                                />
                                {row.priceInput !== '' && errs?.price && (
                                  <p className="text-[11px] text-red-400 text-end mt-1">
                                    {errs.price}
                                  </p>
                                )}
                              </td>
                              <td className="py-3 px-3 text-end pt-5">
                                <span
                                  dir="ltr"
                                  className={`font-mono-tabular text-sm font-bold ${
                                    lineCentimes !== null ? 'text-emerald-400' : 'text-zinc-500'
                                  }`}
                                >
                                  {lineCentimes !== null ? formatCentimesFr(lineCentimes) : '—'}
                                </span>
                              </td>
                              <td className="py-3 px-2 pt-3.5">
                                <div className="flex items-center justify-center gap-1">
                                  <button
                                    type="button"
                                    disabled={idx === 0}
                                    onClick={() => handleMoveRow(idx, -1)}
                                    title={lang === 'ar' ? 'نقل للأعلى' : 'Monter'}
                                    className="h-8 w-7 rounded-lg border border-zinc-800 bg-[#121216] text-zinc-400 hover:text-white disabled:opacity-30 flex items-center justify-center"
                                  >
                                    <ChevronUp className="h-3.5 w-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    disabled={idx === lineDrafts.length - 1}
                                    onClick={() => handleMoveRow(idx, 1)}
                                    title={lang === 'ar' ? 'نقل للأسفل' : 'Descendre'}
                                    className="h-8 w-7 rounded-lg border border-zinc-800 bg-[#121216] text-zinc-400 hover:text-white disabled:opacity-30 flex items-center justify-center"
                                  >
                                    <ChevronDown className="h-3.5 w-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleDeleteRow(row.uid)}
                                    title={lang === 'ar' ? 'حذف هذا النوع' : 'Supprimer'}
                                    className="h-8 w-8 rounded-lg border border-zinc-800 bg-[#121216] text-red-400 hover:bg-red-950/40 hover:border-red-600/40 flex items-center justify-center"
                                  >
                                    <Trash2 className="h-3.5 w-3.5" />
                                  </button>
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>

                  {/* Subtotal Summary Bar */}
                  <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5 border-t border-zinc-800 bg-zinc-950/90">
                    <span className="text-xs text-zinc-400">
                      {lang === 'ar'
                        ? `عدد الأنواع: ${lineDrafts.length}`
                        : `Nombre de lignes : ${lineDrafts.length}`}
                    </span>
                    <div className="flex items-center gap-3">
                      <span className="text-xs font-semibold text-zinc-300">
                        {lang === 'ar' ? 'المجموع دون رسوم (Montant HT):' : 'Total Montant HT :'}
                      </span>
                      <span dir="ltr" className="font-mono-tabular text-base font-extrabold text-white">
                        {formatCentimesFr(liveComputation.montantHtCentimes)} DA
                      </span>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* STEP 4: Tax Regime Selection & Final Financial Summary */}
          {step === 'tax' && !isSent && (
            <div className="space-y-5 max-w-3xl mx-auto">
              <div>
                <h3 className="font-display text-base sm:text-lg font-bold text-white">
                  {lang === 'ar' ? 'اختيار نظام الرسوم (TVA)' : 'Choix du régime fiscal (TVA)'}
                </h3>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {/* With Tax (TTC) */}
                <div
                  onClick={() => {
                    setFormError(null);
                    setTaxMode('ttc');
                  }}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setTaxMode('ttc');
                    }
                  }}
                  className={`rounded-2xl border p-4 sm:p-5 space-y-3 cursor-pointer transition-all ${
                    taxMode === 'ttc'
                      ? 'border-red-600 bg-red-950/25'
                      : 'border-zinc-800 bg-zinc-950/70 hover:border-zinc-700'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-sm sm:text-base font-bold text-white">
                      1. فاتورة بالرسوم
                    </span>
                    <span
                      className={`h-5 w-5 rounded-full border flex items-center justify-center ${
                        taxMode === 'ttc'
                          ? 'bg-red-600 border-red-600 text-white'
                          : 'border-zinc-700 bg-zinc-950 text-transparent'
                      }`}
                    >
                      <Check className="h-3.5 w-3.5" />
                    </span>
                  </div>

                  {taxMode === 'ttc' && (
                    <div
                      className="pt-2 border-t border-zinc-800/80 flex items-center justify-between gap-3"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <label className="text-xs font-semibold text-zinc-200">
                        {lang === 'ar' ? 'نسبة الرسوم (%):' : 'Taux TVA (%) :'}
                      </label>
                      <div className="flex items-center gap-1.5" dir="ltr">
                        <input
                          type="text"
                          inputMode="decimal"
                          value={tvaRateInput}
                          onChange={(e) => {
                            setFormError(null);
                            const cleaned = e.target.value
                              .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
                              .replace(/[^0-9.,]/g, '')
                              .slice(0, 6);
                            setTvaRateInput(cleaned);
                          }}
                          className="w-24 h-9 rounded-xl border border-red-600/60 bg-[#121216] text-center font-mono-tabular text-sm font-bold text-white focus:border-red-500 focus:outline-none"
                        />
                        <span className="text-sm font-bold text-zinc-300">%</span>
                      </div>
                    </div>
                  )}
                </div>

                {/* Without Tax (HT) */}
                <div
                  onClick={() => {
                    setFormError(null);
                    setTaxMode('ht');
                  }}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setTaxMode('ht');
                    }
                  }}
                  className={`rounded-2xl border p-4 sm:p-5 space-y-3 cursor-pointer transition-all ${
                    taxMode === 'ht'
                      ? 'border-red-600 bg-red-950/25'
                      : 'border-zinc-800 bg-zinc-950/70 hover:border-zinc-700'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-sm sm:text-base font-bold text-white">
                      2. فاتورة دون رسوم
                    </span>
                    <span
                      className={`h-5 w-5 rounded-full border flex items-center justify-center ${
                        taxMode === 'ht'
                          ? 'bg-red-600 border-red-600 text-white'
                          : 'border-zinc-700 bg-zinc-950 text-transparent'
                      }`}
                    >
                      <Check className="h-3.5 w-3.5" />
                    </span>
                  </div>
                </div>
              </div>

              {/* Financial Totals Breakdown Card */}
              <div className="rounded-2xl border border-zinc-800 bg-zinc-950/80 p-4 sm:p-5 space-y-4">
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between text-sm py-1.5 border-b border-zinc-800/80">
                    <span dir="ltr" className="font-semibold text-zinc-300">
                      Montant HT
                    </span>
                    <span dir="ltr" className="font-mono-tabular font-bold text-white">
                      {formatCentimesFr(liveComputation.montantHtCentimes)}
                    </span>
                  </div>

                  <div className="flex items-center justify-between text-sm py-1.5 border-b border-zinc-800/80">
                    <span dir="ltr" className="font-semibold text-zinc-300">
                      {taxMode === 'ht'
                        ? 'TVA'
                        : `TVA ${formatTvaRateDisplay(liveComputation.tvaRate)} %`}
                    </span>
                    <span dir="ltr" className="font-mono-tabular font-bold text-white">
                      {taxMode === 'ht' ? '/' : formatCentimesFr(liveComputation.tvaCentimes)}
                    </span>
                  </div>

                  <div className="flex items-center justify-between text-base py-1.5">
                    <span dir="ltr" className="font-bold text-white">
                      TOTAL TTC
                    </span>
                    <span dir="ltr" className="font-mono-tabular text-lg font-extrabold text-emerald-400">
                      {formatCentimesFr(liveComputation.totalTtcCentimes)} DA
                    </span>
                  </div>
                </div>

                <div
                  dir="ltr"
                  className="rounded-xl border border-zinc-800 bg-[#121216] p-3.5 text-xs space-y-1 text-left"
                >
                  <div className="text-zinc-400">La présente facture est arrêtée à la somme de :</div>
                  <div className="font-bold text-white">{liveComputation.amountWordsFr}</div>
                </div>
              </div>
            </div>
          )}

          {/* STEP 4b: Date Choice ("بالموعد" / "دون موعد") & Manual Invoice Number */}
          {step === 'details' && !isSent && (
            <div className="space-y-6 max-w-3xl mx-auto">
              {/* Section 1: Date ("الموعد") */}
              <div className="space-y-3">
                <div>
                  <h3 className="font-display text-base sm:text-lg font-bold text-white flex items-center gap-2">
                    <Calendar className="h-4 w-4 text-red-500 shrink-0" />
                    <span>{lang === 'ar' ? 'تحديد موعد الفاتورة' : 'Date de la facture'}</span>
                  </h3>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  {/* Option 1: Without Date ("دون موعد" — default) */}
                  <div
                    onClick={() => {
                      setFormError(null);
                      setDateMode('without_date');
                    }}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setDateMode('without_date');
                      }
                    }}
                    className={`rounded-2xl border p-4 sm:p-5 space-y-3 cursor-pointer transition-all ${
                      dateMode === 'without_date'
                        ? 'border-red-600 bg-red-950/25'
                        : 'border-zinc-800 bg-zinc-950/70 hover:border-zinc-700'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm sm:text-base font-bold text-white flex items-center gap-2">
                        <CalendarOff className="h-4 w-4 text-zinc-400 shrink-0" />
                        <span>{lang === 'ar' ? '1. دون موعد' : '1. Sans date'}</span>
                      </span>
                      <span
                        className={`h-5 w-5 rounded-full border flex items-center justify-center shrink-0 ${
                          dateMode === 'without_date'
                            ? 'bg-red-600 border-red-600 text-white'
                            : 'border-zinc-700 bg-zinc-950 text-transparent'
                        }`}
                      >
                        <Check className="h-3.5 w-3.5" />
                      </span>
                    </div>
                  </div>

                  {/* Option 2: With Date ("بالموعد") */}
                  <div
                    onClick={() => {
                      setFormError(null);
                      setDateMode('with_date');
                    }}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setDateMode('with_date');
                      }
                    }}
                    className={`rounded-2xl border p-4 sm:p-5 space-y-3 cursor-pointer transition-all ${
                      dateMode === 'with_date'
                        ? 'border-red-600 bg-red-950/25'
                        : 'border-zinc-800 bg-zinc-950/70 hover:border-zinc-700'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm sm:text-base font-bold text-white flex items-center gap-2">
                        <Calendar className="h-4 w-4 text-red-400 shrink-0" />
                        <span>{lang === 'ar' ? '2. بالموعد' : '2. Avec date'}</span>
                      </span>
                      <span
                        className={`h-5 w-5 rounded-full border flex items-center justify-center shrink-0 ${
                          dateMode === 'with_date'
                            ? 'bg-red-600 border-red-600 text-white'
                            : 'border-zinc-700 bg-zinc-950 text-transparent'
                        }`}
                      >
                        <Check className="h-3.5 w-3.5" />
                      </span>
                    </div>

                    {dateMode === 'with_date' && (
                      <div
                        className="pt-2.5 border-t border-zinc-800/80 space-y-1.5"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <label className="block text-xs font-semibold text-zinc-200">
                          {lang === 'ar' ? 'تاريخ الفاتورة:' : 'Date de facture :'}
                        </label>
                        <ExpiryDateInput
                          lang={lang}
                          value={invoiceDate}
                          onChange={(iso) => {
                            setFormError(null);
                            setInvoiceDate(iso);
                          }}
                          dateKind="invoice"
                          required
                          surfaceClassName="bg-[#121216]"
                          ariaLabel={lang === 'ar' ? 'تاريخ الفاتورة' : 'Date de facture'}
                        />
                        {formatYmdToDmy(invoiceDate) && (
                          <div
                            dir="ltr"
                            className="inline-flex items-center gap-2 rounded-lg border border-zinc-800 bg-[#121216] px-2.5 py-1 text-[11px] text-zinc-400"
                          >
                            <span>{lang === 'ar' ? 'الشكل في الفاتورة:' : 'Aperçu :'}</span>
                            <strong className="font-mono-tabular text-xs text-white">
                              Date Le ;{formatYmdToDmy(invoiceDate)}
                            </strong>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {/* Section 2: Manual Invoice Number (Number on LEFT, Locked Current Year on RIGHT) */}
              <div className="rounded-2xl border border-zinc-800 bg-zinc-950/80 p-4 sm:p-5 space-y-4">
                <div>
                  <h3 className="font-display text-base sm:text-lg font-bold text-white flex items-center gap-2">
                    <Hash className="h-4 w-4 text-red-500 shrink-0" />
                    <span>{lang === 'ar' ? 'رقم الفاتورة' : 'Numéro de facture'}</span>
                  </h3>
                </div>

                <div className="max-w-md space-y-2">
                  <div
                    dir="ltr"
                    className="flex items-center justify-between text-[11px] font-semibold text-zinc-400 px-1"
                  >
                    <span>{lang === 'ar' ? 'رقم الفاتورة (كتابة يدوية)' : 'N° Facture (manuel)'}</span>
                    <span>{lang === 'ar' ? 'السنة الجارية (مقفلة)' : 'Année (verrouillée)'}</span>
                  </div>

                  {/* Split box strictly LTR: Left = Editable Number, Separator = /, Right = Locked Current Year */}
                  <div
                    dir="ltr"
                    className="flex items-stretch w-full rounded-xl border border-zinc-700 bg-[#121216] overflow-hidden focus-within:border-red-600 transition-colors"
                  >
                    <input
                      type="text"
                      inputMode="numeric"
                      dir="ltr"
                      value={invoiceNumberSeq}
                      onChange={(e) => {
                        setFormError(null);
                        const clean = e.target.value
                          .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
                          .replace(/[^\d]/g, '')
                          .slice(0, 6);
                        setInvoiceNumberSeq(clean);
                      }}
                      placeholder="00"
                      aria-label={lang === 'ar' ? 'رقم الفاتورة' : 'Numéro de facture'}
                      className="flex-1 min-w-0 bg-transparent px-4 py-3 text-center font-mono-tabular text-base sm:text-lg font-extrabold text-white placeholder-zinc-600 focus:outline-none"
                    />

                    <span className="flex items-center justify-center px-3 text-xl font-extrabold text-zinc-500 select-none bg-zinc-950/60 border-x border-zinc-800">
                      /
                    </span>

                    <div
                      className="flex items-center justify-center gap-1.5 px-4 sm:px-5 py-3 bg-zinc-900 text-zinc-300 font-mono-tabular text-base sm:text-lg font-extrabold select-none shrink-0 cursor-not-allowed"
                      title={
                        lang === 'ar'
                          ? 'السنة الجارية مختارة افتراضياً ولا يمكن تغييرها'
                          : 'Année courante verrouillée'
                      }
                    >
                      <span>{currentYear}</span>
                      <Lock className="h-3.5 w-3.5 text-zinc-500 shrink-0" />
                    </div>
                  </div>

                  <div
                    dir="ltr"
                    className="inline-flex items-center gap-2 rounded-lg border border-zinc-800 bg-[#121216] px-3 py-1.5 text-xs text-zinc-400"
                  >
                    <span>{lang === 'ar' ? 'الشكل في الفاتورة:' : 'Aperçu :'}</span>
                    <strong className="font-mono-tabular text-sm text-white">
                      Facture Nº: {invoiceNumberSeq || '00'}/{currentYear}
                    </strong>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* STEP 5: Exact Literal PDF Preview & Send / Sent Locked Archive */}
          {step === 'preview' && (
            <div className="space-y-4">
              {isSent && invoice && (
                <div
                  data-notice-scroll="true"
                  role="status"
                  className="rounded-xl border border-emerald-600/40 bg-emerald-950/30 px-4 py-3.5 text-xs space-y-1.5"
                >
                  <div className="font-bold text-emerald-400 flex items-start gap-2 leading-relaxed">
                    <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
                    <span>
                      {serverVerifiedNotice ||
                        (lang === 'ar'
                          ? `تم التأكد عبر الخادم: تم إرسال الفاتورة رقم (${invoice.invoice_number}) إلى بريد المؤسسة (${effectiveCompanyEmail}) ولا يمكن تعديلها أو إعادة إرسالها.`
                          : `Vérifié par le serveur : la facture n° ${invoice.invoice_number} a bien été envoyée à (${effectiveCompanyEmail}).`)}
                    </span>
                  </div>
                  <div className="text-zinc-300 flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span>
                      {lang === 'ar' ? 'اسم الملف:' : 'Fichier :'}{' '}
                      <strong className="text-white">
                        <BidiText text={invoice.pdf_display_filename} />
                      </strong>
                    </span>
                    <span>·</span>
                    <span dir="ltr" className="font-mono-tabular">
                      {formatSentAtAlgeria(invoice.sent_at)}
                    </span>
                  </div>
                </div>
              )}

              {!isSent && (
                <div className="rounded-xl border border-zinc-800 bg-zinc-950/70 px-4 py-3 text-xs text-zinc-300 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <Mail className="h-4 w-4 text-red-500 shrink-0" />
                    <span className="truncate">
                      {lang === 'ar'
                        ? 'سيُرسل ملف الفاتورة PDF الرسمي إلى بريد المؤسسة:'
                        : 'Destinataire Gmail :'}{' '}
                      <strong dir="ltr" className="font-mono-tabular text-white">
                        {effectiveCompanyEmail || '—'}
                      </strong>
                    </span>
                  </div>

                  <span className="text-[11px] font-semibold text-amber-300">
                    {lang === 'ar'
                      ? 'تنبيه: الإرسال يتم لمرة واحدة فقط بعد التأكد من نجاحه'
                      : 'Envoi unique et définitif après confirmation'}
                  </span>
                </div>
              )}

              {/* Responsive PDF Preview & Zoom */}
              <PdfPreviewPages
                lang={lang}
                pages={previewPages}
                loading={loadingPreview}
                zoom={previewZoom}
                onZoomChange={setPreviewZoom}
                onRetry={() => void fetchLiteralPdfPreview()}
                loadingLabel={
                  lang === 'ar'
                    ? 'جاري توليد المعاينة الحرفية لملف PDF...'
                    : 'Génération de l’aperçu PDF conforme en cours...'
                }
                emptyLabel={
                  lang === 'ar'
                    ? 'تعذر عرض صفحات المعاينة حالياً.'
                    : 'Aperçu indisponible pour le moment.'
                }
                altPrefix="Facture page"
              />
            </div>
          )}
          </OrderedStagePanel>
        </div>

        {/* Step 3 -> Step 4 Confirmation Overlay */}
        {showContinueConfirm && (
          <div
            role="dialog"
            aria-modal="true"
            data-modal-overlay="true"
            className="absolute inset-0 z-20 bg-black/80 flex items-center justify-center p-4 touch-none overscroll-none"
            onClick={(e) => {
              if (e.target === e.currentTarget && !savingDraft) {
                setShowContinueConfirm(false);
              }
            }}
          >
            <div className="w-full max-w-md max-h-[90dvh] overflow-y-auto overscroll-contain rounded-2xl border border-zinc-700 bg-[#18181d] p-5 sm:p-6 space-y-4 shadow-2xl">
              <div className="flex items-start gap-3">
                <div className="h-10 w-10 rounded-xl bg-red-600/15 border border-red-600/30 text-red-500 flex items-center justify-center shrink-0">
                  <FileCheck2 className="h-5 w-5" />
                </div>
                <div className="space-y-1">
                  <h4 className="font-display text-base font-bold text-white">
                    {lang === 'ar' ? 'تأكيد البيانات المدخلة' : 'Confirmer les données saisies'}
                  </h4>
                  <p className="text-xs text-zinc-400 leading-relaxed">
                    {lang === 'ar'
                      ? 'تم التحقق من صحة جميع الكميات والأسعار. هل تريد المتابعة إلى اختيار نظام الرسوم؟'
                      : 'Toutes les quantités et prix sont valides. Continuer vers le choix de la TVA ?'}
                  </p>
                </div>
              </div>

              <div className="rounded-xl border border-zinc-800 bg-zinc-950/70 p-3.5 text-xs space-y-1.5">
                <div className="flex items-center justify-between text-zinc-300">
                  <span>{lang === 'ar' ? 'عدد الأنواع المختارة:' : 'Lignes :'}</span>
                  <strong className="font-mono-tabular text-white">{lineDrafts.length}</strong>
                </div>
                <div className="flex items-center justify-between text-zinc-300">
                  <span dir="ltr">Montant HT :</span>
                  <strong dir="ltr" className="font-mono-tabular text-emerald-400">
                    {formatCentimesFr(liveComputation.montantHtCentimes)} DA
                  </strong>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-end gap-2.5 pt-1">
                <button
                  type="button"
                  disabled={savingDraft}
                  onClick={() => setShowContinueConfirm(false)}
                  className="rounded-xl border border-zinc-700 bg-zinc-900 px-4 py-2.5 text-xs font-semibold text-zinc-200 hover:bg-zinc-800 hover:text-white disabled:opacity-50"
                >
                  {lang === 'ar' ? 'الرجوع للتعديل' : 'Retour pour modifier'}
                </button>
                <button
                  type="button"
                  disabled={savingDraft}
                  onClick={() => void handleConfirmContinueToTax()}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-red-600 px-5 py-2.5 text-xs font-bold text-white hover:bg-red-700 disabled:opacity-60"
                >
                  <CheckCircle2 className="h-4 w-4" />
                  <span>
                    {savingDraft
                      ? lang === 'ar'
                        ? 'جاري الحفظ...'
                        : 'Enregistrement...'
                      : lang === 'ar'
                      ? 'تأكيد المتابعة'
                      : 'Confirmer & continuer'}
                  </span>
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Close Confirmation Overlay */}
        {showCloseConfirm && (
          <div
            role="dialog"
            aria-modal="true"
            data-modal-overlay="true"
            className="absolute inset-0 z-30 bg-black/80 flex items-center justify-center p-4 touch-none overscroll-none"
            onClick={(e) => {
              if (e.target === e.currentTarget) {
                setShowCloseConfirm(false);
              }
            }}
          >
            <div className="w-full max-w-md rounded-2xl border border-zinc-700 bg-[#18181d] p-5 sm:p-6 space-y-4 shadow-2xl animate-surface-in">
              <div className="flex items-start gap-3">
                <div className="h-10 w-10 rounded-xl bg-red-600/15 border border-red-600/30 text-red-500 flex items-center justify-center shrink-0">
                  <AlertTriangle className="h-5 w-5" />
                </div>
                <div className="space-y-1">
                  <h4 className="font-display text-base font-bold text-white">
                    {lang === 'ar' ? 'تأكيد إغلاق النافذة' : 'Confirmer la fermeture'}
                  </h4>
                  <p className="text-xs text-zinc-400 leading-relaxed">
                    {lang === 'ar'
                      ? 'هل تريد بالتأكيد إغلاق نافذة إنشاء الفاتورة؟ قد تفقد التقدم غير المحفوظ.'
                      : 'Voulez-vous vraiment fermer la création de facture ? La progression non enregistrée sera perdue.'}
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-end gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={() => setShowCloseConfirm(false)}
                  className="rounded-xl border border-zinc-700 bg-zinc-900 px-4 py-2.5 text-xs font-semibold text-zinc-200 hover:bg-zinc-800 hover:text-white min-h-[40px]"
                >
                  {lang === 'ar' ? 'إلغاء الإغلاق' : 'Annuler'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowCloseConfirm(false);
                    onClose();
                  }}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-red-600 px-5 py-2.5 text-xs font-bold text-white hover:bg-red-700 min-h-[40px]"
                >
                  <span>{lang === 'ar' ? 'تأكيد الإغلاق' : 'Confirmer la fermeture'}</span>
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Footer Controls */}
        <div className="shrink-0 flex flex-wrap items-center justify-between gap-2.5 px-4 sm:px-6 py-3.5 border-t border-zinc-800 bg-zinc-950/85">
          <button
            type="button"
            disabled={savingDraft || sending || loadingPreview}
            onClick={requestClose}
            className="rounded-xl border border-zinc-700 bg-zinc-900 px-4 py-2.5 text-xs sm:text-sm font-semibold text-zinc-200 hover:bg-zinc-800 hover:text-white disabled:opacity-50 min-h-[42px]"
          >
            {lang === 'ar' ? 'إغلاق' : 'Fermer'}
          </button>

          {/* Footer Right-Side Step Actions */}
          <div className="flex flex-wrap items-center gap-2.5">
            {isSent && invoice ? (
              <>
                {isDesktopComputer && (() => {
                  const signedPrintUrl = buildAdminPdfUrlForTicket(
                    pdfTicket,
                    `/api/admin/invoices/${encodeURIComponent(invoice.id)}/pdf`,
                    { withoutStamp: true }
                  );
                  if (signedPrintUrl) {
                    return (
                      <a
                        href={signedPrintUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-700 bg-zinc-900 px-4 py-2.5 text-xs sm:text-sm font-semibold text-white hover:bg-zinc-800 min-h-[42px]"
                      >
                        <Printer className="h-4 w-4 text-zinc-300" />
                        <span>{lang === 'ar' ? 'طباعة الفاتورة' : 'Imprimer'}</span>
                      </a>
                    );
                  }
                  return (
                    <button
                      type="button"
                      disabled={loadingPreview || printing || previewPages.length === 0}
                      onClick={() => void handlePrintPages()}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-700 bg-zinc-900 px-4 py-2.5 text-xs sm:text-sm font-semibold text-white hover:bg-zinc-800 disabled:opacity-50 min-h-[42px]"
                    >
                      <Printer className="h-4 w-4 text-zinc-300" />
                      <span>
                        {printing
                          ? lang === 'ar'
                            ? 'جاري الفتح...'
                            : 'Ouverture...'
                          : lang === 'ar'
                          ? 'طباعة الفاتورة'
                          : 'Imprimer'}
                      </span>
                    </button>
                  );
                })()}
              </>
            ) : (
              <>
                {step === 'types' && (
                  <>
                    {lineDrafts.length > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          setFormError(null);
                          setDuplicateAlert(null);
                          setStep('review');
                        }}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-700 bg-zinc-900 px-4 py-2.5 text-xs sm:text-sm font-semibold text-zinc-200 hover:bg-zinc-800 min-h-[42px]"
                      >
                        {lang === 'ar' ? (
                          <ArrowRight className="h-4 w-4" />
                        ) : (
                          <ArrowLeft className="h-4 w-4" />
                        )}
                        <span>{lang === 'ar' ? 'العودة للبيانات' : 'Retour à la saisie'}</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={handleConfirmTypes}
                      className="inline-flex items-center gap-2 rounded-xl bg-red-600 px-5 py-2.5 text-xs sm:text-sm font-bold text-white hover:bg-red-700 min-h-[42px]"
                    >
                      <CheckCircle2 className="h-4 w-4" />
                      <span>{lang === 'ar' ? 'تأكيد الأنواع' : 'Confirmer les types'}</span>
                    </button>
                  </>
                )}

                {step === 'review' && (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        setFormError(null);
                        setTypeSlots(
                          lineDrafts.length > 0
                            ? lineDrafts.map((r) => r.extinguisherTypeId)
                            : ['']
                        );
                        setStep('types');
                      }}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-700 bg-zinc-900 px-4 py-2.5 text-xs sm:text-sm font-semibold text-zinc-200 hover:bg-zinc-800 min-h-[42px]"
                    >
                      {lang === 'ar' ? (
                        <ArrowRight className="h-4 w-4" />
                      ) : (
                        <ArrowLeft className="h-4 w-4" />
                      )}
                      <span>{lang === 'ar' ? 'تعديل الأنواع' : 'Modifier les types'}</span>
                    </button>
                    <button
                      type="button"
                      disabled={lineDrafts.length === 0 || savingDraft}
                      onClick={handleRequestContinueFromReview}
                      className="inline-flex items-center gap-2 rounded-xl bg-red-600 px-5 py-2.5 text-xs sm:text-sm font-bold text-white hover:bg-red-700 disabled:opacity-50 min-h-[42px]"
                    >
                      <span>{lang === 'ar' ? 'متابعة' : 'Continuer'}</span>
                      {lang === 'ar' ? (
                        <ArrowLeft className="h-4 w-4" />
                      ) : (
                        <ArrowRight className="h-4 w-4" />
                      )}
                    </button>
                  </>
                )}

                {step === 'tax' && (
                  <>
                    <button
                      type="button"
                      disabled={loadingPreview}
                      onClick={() => {
                        setFormError(null);
                        setStep('review');
                      }}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-700 bg-zinc-900 px-4 py-2.5 text-xs sm:text-sm font-semibold text-zinc-200 hover:bg-zinc-800 disabled:opacity-50 min-h-[42px]"
                    >
                      {lang === 'ar' ? (
                        <ArrowRight className="h-4 w-4" />
                      ) : (
                        <ArrowLeft className="h-4 w-4" />
                      )}
                      <span>{lang === 'ar' ? 'الرجوع للتعديل' : 'Retour pour modifier'}</span>
                    </button>
                    <button
                      type="button"
                      disabled={loadingPreview}
                      onClick={handleContinueFromTax}
                      className="inline-flex items-center gap-2 rounded-xl bg-red-600 px-5 py-2.5 text-xs sm:text-sm font-bold text-white hover:bg-red-700 disabled:opacity-60 min-h-[42px]"
                    >
                      <span>{lang === 'ar' ? 'متابعة' : 'Continuer'}</span>
                      {lang === 'ar' ? (
                        <ArrowLeft className="h-4 w-4" />
                      ) : (
                        <ArrowRight className="h-4 w-4" />
                      )}
                    </button>
                  </>
                )}

                {step === 'details' && (
                  <>
                    <button
                      type="button"
                      disabled={loadingPreview}
                      onClick={() => {
                        setFormError(null);
                        setStep('tax');
                      }}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-700 bg-zinc-900 px-4 py-2.5 text-xs sm:text-sm font-semibold text-zinc-200 hover:bg-zinc-800 disabled:opacity-50 min-h-[42px]"
                    >
                      {lang === 'ar' ? (
                        <ArrowRight className="h-4 w-4" />
                      ) : (
                        <ArrowLeft className="h-4 w-4" />
                      )}
                      <span>{lang === 'ar' ? 'الرجوع للرسوم' : 'Retour TVA'}</span>
                    </button>
                    <button
                      type="button"
                      disabled={loadingPreview}
                      onClick={() => void handleGoToPreview()}
                      className="inline-flex items-center gap-2 rounded-xl bg-red-600 px-5 py-2.5 text-xs sm:text-sm font-bold text-white hover:bg-red-700 disabled:opacity-60 min-h-[42px]"
                    >
                      <Eye className="h-4 w-4" />
                      <span>
                        {loadingPreview
                          ? lang === 'ar'
                            ? 'جاري تجهيز PDF...'
                            : 'Génération PDF...'
                          : lang === 'ar'
                          ? 'معاينة الفاتورة'
                          : 'Aperçu de la facture'}
                      </span>
                    </button>
                  </>
                )}

                {step === 'preview' && (
                  <>
                    <button
                      type="button"
                      disabled={sending || loadingPreview || verifyingServerStatus}
                      onClick={() => {
                        setFormError(null);
                        setStep('details');
                      }}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-700 bg-zinc-900 px-4 py-2.5 text-xs sm:text-sm font-semibold text-zinc-200 hover:bg-zinc-800 disabled:opacity-50 min-h-[42px]"
                    >
                      {lang === 'ar' ? (
                        <ArrowRight className="h-4 w-4" />
                      ) : (
                        <ArrowLeft className="h-4 w-4" />
                      )}
                      <span>{lang === 'ar' ? 'الرجوع للتعديل' : 'Retour pour modifier'}</span>
                    </button>

                    {isDesktopComputer && (() => {
                      const signedDraftPrintUrl = invoice?.id
                        ? buildAdminPdfUrlForTicket(
                            pdfTicket,
                            `/api/admin/invoices/${encodeURIComponent(invoice.id)}/pdf`,
                            { withoutStamp: true }
                          )
                        : null;
                      if (signedDraftPrintUrl) {
                        return (
                          <a
                            href={signedDraftPrintUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-700 bg-zinc-900 px-4 py-2.5 text-xs sm:text-sm font-semibold text-white hover:bg-zinc-800 min-h-[42px]"
                          >
                            <Printer className="h-4 w-4 text-zinc-300" />
                            <span>{lang === 'ar' ? 'طباعة الفاتورة' : 'Imprimer'}</span>
                          </a>
                        );
                      }
                      return (
                        <button
                          type="button"
                          disabled={loadingPreview || printing || previewPages.length === 0 || !invoice?.id}
                          onClick={() => void handlePrintPages()}
                          className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-700 bg-zinc-900 px-4 py-2.5 text-xs sm:text-sm font-semibold text-white hover:bg-zinc-800 disabled:opacity-50 min-h-[42px]"
                        >
                          <Printer className="h-4 w-4 text-zinc-300" />
                          <span>
                            {printing
                              ? lang === 'ar'
                                ? 'جاري الفتح...'
                                : 'Ouverture...'
                              : lang === 'ar'
                              ? 'طباعة الفاتورة'
                              : 'Imprimer'}
                          </span>
                        </button>
                      );
                    })()}

                    <button
                      type="button"
                      disabled={sending || loadingPreview || verifyingServerStatus || previewPages.length === 0}
                      onClick={() => void handleSendInvoice()}
                      className="inline-flex items-center gap-2 rounded-xl bg-red-600 px-5 py-2.5 text-xs sm:text-sm font-bold text-white hover:bg-red-700 disabled:opacity-60 min-h-[42px]"
                    >
                      <Send className="h-4 w-4" />
                      <span>
                        {verifyingServerStatus
                          ? lang === 'ar'
                            ? 'جاري التحقق...'
                            : 'Vérification...'
                          : sending
                          ? lang === 'ar'
                            ? 'جاري إرسال الفاتورة...'
                            : 'Envoi en cours...'
                          : lang === 'ar'
                          ? 'إرسال الفاتورة'
                          : 'Envoyer la facture'}
                      </span>
                    </button>
                  </>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
