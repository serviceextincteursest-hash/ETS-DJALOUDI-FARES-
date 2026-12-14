import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Building2,
  Calendar,
  CalendarOff,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Eye,
  FileCheck2,
  FileText,
  Files,
  Hash,
  MapPin,
  PackagePlus,
  Pencil,
  Plus,
  Printer,
  Receipt,
  Settings2,
  Trash2,
  Wrench,
} from 'lucide-react';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Lang } from '../i18n';
import { apiFetch, getSafeErrorMessage } from '../lib/api';
import { resolveSmartInputDir } from '../lib/bidi';
import {
  computeInvoiceTotals,
  formatCentimesFr,
  formatTvaRateDisplay,
  isFrenchOnlyDesignationText,
  parsePriceInputToCentimes,
  parseQuantityInt,
  parseTvaRateInput,
  sanitizeFrenchDesignationInput,
  type FinancialPaperCategory,
  type FinancialPaperDocumentKind,
  type InvoiceExtinguisherType,
  type InvoiceLineItem,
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
import { OrderedStagePanel } from '../lib/stageMotion';
import { syncOrRestoreServerStamp } from '../lib/stampVault';
import { BidiText } from './BidiText';
import { ExpiryDateInput } from './ExpiryDateInput';
import { PdfPreviewPages } from './PdfPreviewPages';
import { SuccessNoticeBanner } from './SuccessNoticeBanner';

const FINANCIAL_PAPER_STEP_ORDER = [
  'kind',
  'category',
  'types',
  'review',
  'tax',
  'details',
  'preview',
] as const;

type WizardStep = (typeof FINANCIAL_PAPER_STEP_ORDER)[number];
type InvoiceDateMode = 'with_date' | 'without_date';

export interface FinancialPaperRecord {
  id: string;
  document_kind: FinancialPaperDocumentKind;
  category: FinancialPaperCategory;
  invoice_number: string;
  tax_mode: InvoiceTaxMode;
  tva_rate: number;
  items: InvoiceLineItem[];
  montant_ht_centimes: number;
  tva_centimes: number;
  total_ttc_centimes: number;
  amount_words_fr: string;
  has_date: boolean;
  invoice_date: string;
  invoice_date_dmy: string;
  company_name: string;
  company_address: string;
  pdf_display_filename: string;
  pdf_size_bytes: number | null;
  created_by_name: string | null;
  is_edited?: boolean;
  created_at: string;
  updated_at: string;
}

interface EditableCatalogLineDraft {
  uid: string;
  extinguisherTypeId: string;
  typeName: string;
  qtyInput: string;
  priceInput: string;
}

interface EditableManualFrenchDraft {
  uid: string;
  designation: string;
  qtyInput: string;
  priceInput: string;
}

interface FinancialPaperModalProps {
  lang: Lang;
  initialPaper: FinancialPaperRecord | null;
  modalMode?: 'create' | 'edit' | 'view';
  defaultYear?: string;
  onClose: () => void;
  onCreated?: (paper: FinancialPaperRecord) => void;
  onUpdated?: (paper: FinancialPaperRecord) => void;
  onNotifyOk?: (message: string) => void;
  onNotifyErr: (err: unknown) => void;
}

export async function downloadFinancialPaperPdf(
  paperId: string,
  displayFilename: string
): Promise<void> {
  return downloadAdminPdf({
    apiPdfPath: `/api/admin/financial-papers/${encodeURIComponent(paperId)}/pdf`,
    displayFilename,
    fallbackFilename: 'document.pdf',
  });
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

function makeUid(): string {
  return `fp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

function formatYmdToDmy(ymd: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd || '').trim());
  return m ? `${m[3]}/${m[2]}/${m[1]}` : '';
}

function formatCreatedAtAlgeria(iso: string | null): string {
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

function extractErrorMessage(err: unknown, lang: Lang, fallbackAr: string, fallbackFr: string): string {
  return getSafeErrorMessage(err, lang, fallbackAr, fallbackFr);
}

function extractPaperNumberSeq(paper: FinancialPaperRecord | null | undefined): string {
  if (!paper || paper.document_kind === 'proforma') return '';
  const raw = String(paper.invoice_number || '').trim();
  const slashIdx = raw.indexOf('/');
  if (slashIdx > 0) {
    return raw.slice(0, slashIdx).replace(/[^\d]/g, '').slice(0, 6);
  }
  return raw.replace(/[^\d]/g, '').slice(0, 6);
}

function extractPaperYear(paper: FinancialPaperRecord | null | undefined, fallbackYear?: string): string {
  if (paper && paper.document_kind === 'invoice') {
    const raw = String(paper.invoice_number || '').trim();
    const slashIdx = raw.indexOf('/');
    if (slashIdx > 0) {
      const yr = raw.slice(slashIdx + 1).replace(/[^\d]/g, '').slice(0, 4);
      if (yr.length === 4) return yr;
    }
  }
  return fallbackYear || String(new Date().getFullYear());
}

export const FinancialPaperModal: React.FC<FinancialPaperModalProps> = ({
  lang,
  initialPaper,
  modalMode,
  defaultYear,
  onClose,
  onCreated,
  onUpdated,
  onNotifyOk,
  onNotifyErr,
}) => {
  const isAr = lang === 'ar';
  const isDesktopComputer = useIsDesktopComputer();
  const pdfTicket = useAdminPdfTicket();
  const resolvedInitialMode: 'create' | 'edit' | 'view' =
    modalMode ?? (initialPaper ? 'view' : 'create');
  const isEditMode = resolvedInitialMode === 'edit' && Boolean(initialPaper);

  const [savedPaper, setSavedPaper] = useState<FinancialPaperRecord | null>(
    resolvedInitialMode === 'view' ? initialPaper : null
  );
  const isSavedView = savedPaper !== null;

  const [documentKind, setDocumentKind] = useState<FinancialPaperDocumentKind>(
    initialPaper?.document_kind ?? 'invoice'
  );
  const [category, setCategory] = useState<FinancialPaperCategory>(
    initialPaper?.category ?? 'maintenance'
  );
  const [step, setStep] = useState<WizardStep>(
    resolvedInitialMode === 'view' && initialPaper
      ? 'preview'
      : isEditMode
      ? 'review'
      : 'kind'
  );

  // Extinguisher catalog state (for maintenance & sale categories)
  const [catalogTypes, setCatalogTypes] = useState<InvoiceExtinguisherType[]>([]);
  const [loadingCatalog, setLoadingCatalog] = useState<boolean>(false);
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

  // Step 3a (maintenance / sale): type slots & line drafts
  const [typeSlots, setTypeSlots] = useState<string[]>(() => {
    if (isEditMode && initialPaper && initialPaper.category !== 'other' && initialPaper.items.length > 0) {
      return initialPaper.items.map((item) => item.extinguisherTypeId);
    }
    return [''];
  });
  const [duplicateAlert, _setDuplicateAlert] = useState<string | null>(null);
  const [duplicateAlertTick, setDuplicateAlertTick] = useState<number>(0);
  const setDuplicateAlert = useCallback((msg: string | null) => {
    _setDuplicateAlert(msg);
    if (msg) setDuplicateAlertTick((n) => n + 1);
  }, []);
  const [lineDrafts, setLineDrafts] = useState<EditableCatalogLineDraft[]>(() => {
    if (isEditMode && initialPaper && initialPaper.category !== 'other') {
      return initialPaper.items.map((item) => ({
        uid: makeUid(),
        extinguisherTypeId: item.extinguisherTypeId,
        typeName: item.typeName,
        qtyInput: String(item.quantity),
        priceInput: formatCentimesFr(item.unitPriceCentimes),
      }));
    }
    return [];
  });

  // Step 3b (other): manual French-only rows
  const [manualRows, setManualRows] = useState<EditableManualFrenchDraft[]>(() => {
    if (isEditMode && initialPaper && initialPaper.category === 'other' && initialPaper.items.length > 0) {
      return initialPaper.items.map((item) => ({
        uid: makeUid(),
        designation: item.typeName,
        qtyInput: String(item.quantity),
        priceInput: formatCentimesFr(item.unitPriceCentimes),
      }));
    }
    return [{ uid: makeUid(), designation: '', qtyInput: '', priceInput: '' }];
  });

  // Confirmation modal between review -> tax & Close Confirmation modal
  const [showContinueConfirm, setShowContinueConfirm] = useState<boolean>(false);
  const [showCloseConfirm, setShowCloseConfirm] = useState<boolean>(false);

  // Step 4: Tax regime
  const [taxMode, setTaxMode] = useState<InvoiceTaxMode>(initialPaper?.tax_mode ?? 'ttc');
  const [tvaRateInput, setTvaRateInput] = useState<string>(
    initialPaper?.tax_mode === 'ttc' ? formatTvaRateDisplay(initialPaper.tva_rate ?? 19) : '19'
  );

  // Step 5: Details (Date & Invoice Number ONLY for Facture; Company Name & Full Address split box ALWAYS)
  const [currentYear] = useState<string>(() => extractPaperYear(initialPaper, defaultYear));
  const [dateMode, setDateMode] = useState<InvoiceDateMode>(() => {
    if (initialPaper && initialPaper.has_date && initialPaper.invoice_date) {
      return 'with_date';
    }
    return 'without_date';
  });
  const [invoiceDate, setInvoiceDate] = useState<string>(() =>
    initialPaper?.has_date && initialPaper?.invoice_date ? initialPaper.invoice_date : ''
  );
  const [invoiceNumberSeq, setInvoiceNumberSeq] = useState<string>(() =>
    extractPaperNumberSeq(initialPaper)
  );
  const [manualCompanyName, setManualCompanyName] = useState<string>(
    initialPaper?.company_name ?? ''
  );
  const [manualCompanyAddress, setManualCompanyAddress] = useState<string>(
    initialPaper?.company_address ?? ''
  );

  // Preview & Saved PDF rendering state
  const [previewPages, setPreviewPages] = useState<string[]>([]);
  const [previewZoom, setPreviewZoom] = useState<number>(100);
  const [loadingPreview, setLoadingPreview] = useState<boolean>(false);
  const [confirmingSave, setConfirmingSave] = useState<boolean>(false);
  const [editNoChangeSaved, setEditNoChangeSaved] = useState<boolean>(false);
  const [printing, setPrinting] = useState<boolean>(false);

  const [formError, _setFormError] = useState<string | null>(null);
  const [formErrorTick, setFormErrorTick] = useState<number>(0);
  const setFormError = useCallback((msg: string | null) => {
    _setFormError(msg);
    if (msg) setFormErrorTick((n) => n + 1);
  }, []);

  const scrollBodyRef = useRef<HTMLDivElement | null>(null);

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
  }, [lang, setFormError]);

  useEffect(() => {
    void syncOrRestoreServerStamp().catch(() => undefined);
    void prefetchAdminPdfTicket();
    if (resolvedInitialMode !== 'view') {
      void loadCatalog();
    }
  }, [resolvedInitialMode, loadCatalog]);

  // Load saved paper PDF preview + unstamped print pages when opening an existing record in view mode
  const fetchSavedPaperPreview = useCallback(
    async (paperId: string) => {
      setLoadingPreview(true);
      try {
        const res = await apiFetch<{
          paper: FinancialPaperRecord;
          pages: string[];
        }>(`/api/admin/financial-papers/${encodeURIComponent(paperId)}/preview`, {
          method: 'POST',
          body: JSON.stringify({}),
          timeoutMs: 25000,
        });
        setPreviewPages(res.pages || []);
      } catch (err) {
        onNotifyErr(err);
      } finally {
        setLoadingPreview(false);
      }
    },
    [onNotifyErr]
  );

  useEffect(() => {
    if (initialPaper && resolvedInitialMode === 'view') {
      void fetchSavedPaperPreview(initialPaper.id);
    }
  }, [initialPaper, resolvedInitialMode, fetchSavedPaperPreview]);

  // Scroll to top when notice appears or step changes
  useEffect(() => {
    if (!formError && !duplicateAlert) return;
    scrollBodyRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
  }, [formError, formErrorTick, duplicateAlert, duplicateAlertTick]);

  // Catalog CRUD handlers (reuse official endpoint)
  const handleAddCatalogType = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newTypeName.trim();
    if (trimmed.length < 2) {
      setCatalogMsg({
        type: 'err',
        text: isAr
          ? 'يرجى إدخال اسم نوع القارورة (حرفان على الأقل).'
          : 'Veuillez saisir un nom de type (2 caractères minimum).',
      });
      return;
    }
    setCatalogBusy(true);
    try {
      const res = await apiFetch<{
        type?: InvoiceExtinguisherType;
        types?: InvoiceExtinguisherType[];
      }>('/api/admin/invoices/extinguisher-types', {
        method: 'POST',
        body: JSON.stringify({ name: trimmed }),
      });
      setCatalogTypes((prev) =>
        sortExtinguisherTypes(res.types || (res.type ? [...prev, res.type] : prev))
      );
      setNewTypeName('');
      setCatalogMsg({
        type: 'ok',
        text: isAr ? 'تمت إضافة النوع بنجاح.' : 'Type ajouté avec succès.',
      });
    } catch (err) {
      setCatalogMsg({
        type: 'err',
        text: extractErrorMessage(err, lang, 'تعذر إضافة النوع.', 'Impossible d’ajouter ce type.'),
      });
    } finally {
      setCatalogBusy(false);
    }
  };

  const handleSaveCatalogEdit = async (typeId: string) => {
    const trimmed = editingTypeName.trim();
    if (trimmed.length < 2) return;
    setCatalogBusy(true);
    try {
      const res = await apiFetch<{
        type?: InvoiceExtinguisherType;
        types?: InvoiceExtinguisherType[];
      }>(`/api/admin/invoices/extinguisher-types/${encodeURIComponent(typeId)}`, {
        method: 'PATCH',
        body: JSON.stringify({ name: trimmed }),
      });
      const updatedName = res.type?.name || trimmed;
      setCatalogTypes((prev) =>
        sortExtinguisherTypes(
          res.types || (res.type ? prev.map((t) => (t.id === typeId ? res.type! : t)) : prev)
        )
      );
      setLineDrafts((prev) =>
        prev.map((row) =>
          row.extinguisherTypeId === typeId ? { ...row, typeName: updatedName } : row
        )
      );
      setEditingTypeId(null);
      setEditingTypeName('');
      setCatalogMsg({
        type: 'ok',
        text: isAr ? 'تم تحديث اسم النوع بنجاح.' : 'Nom mis à jour.',
      });
    } catch (err) {
      setCatalogMsg({
        type: 'err',
        text: extractErrorMessage(err, lang, 'تعذر تعديل الاسم.', 'Impossible de modifier ce type.'),
      });
    } finally {
      setCatalogBusy(false);
    }
  };

  const handleToggleCatalogActive = async (item: InvoiceExtinguisherType) => {
    setCatalogBusy(true);
    try {
      const res = await apiFetch<{
        type?: InvoiceExtinguisherType;
        types?: InvoiceExtinguisherType[];
      }>(`/api/admin/invoices/extinguisher-types/${encodeURIComponent(item.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ isActive: item.is_active !== 1 }),
      });
      setCatalogTypes((prev) =>
        sortExtinguisherTypes(
          res.types || (res.type ? prev.map((t) => (t.id === item.id ? res.type! : t)) : prev)
        )
      );
    } catch (err) {
      setCatalogMsg({
        type: 'err',
        text: extractErrorMessage(err, lang, 'تعذر تغيير الحالة.', 'Impossible de modifier le statut.'),
      });
    } finally {
      setCatalogBusy(false);
    }
  };

  const handleDeleteCatalogType = async (item: InvoiceExtinguisherType) => {
    setCatalogBusy(true);
    try {
      const res = await apiFetch<{
        types?: InvoiceExtinguisherType[];
        deactivated?: boolean;
        deactivatedOnly?: boolean;
      }>(`/api/admin/invoices/extinguisher-types/${encodeURIComponent(item.id)}`, {
        method: 'DELETE',
      });
      const isDeactivated = Boolean(res.deactivated || res.deactivatedOnly);
      setCatalogTypes((prev) =>
        sortExtinguisherTypes(
          res.types ||
            (isDeactivated
              ? prev.map((t) => (t.id === item.id ? { ...t, is_active: 0 } : t))
              : prev.filter((t) => t.id !== item.id))
        )
      );
      if (!isDeactivated) {
        setTypeSlots((prev) => {
          const filtered = prev.filter((id) => id !== item.id);
          return filtered.length > 0 ? filtered : [''];
        });
      }
      setCatalogMsg({
        type: 'ok',
        text: isDeactivated
          ? isAr
            ? 'تم تعطيل النوع لإبقاء الفواتير السابقة سليمة.'
            : 'Type désactivé (conservé pour les anciennes factures).'
          : isAr
          ? 'تم حذف النوع بنجاح.'
          : 'Type supprimé.',
      });
    } catch (err) {
      setCatalogMsg({
        type: 'err',
        text: extractErrorMessage(err, lang, 'تعذر حذف النوع.', 'Impossible de supprimer ce type.'),
      });
    } finally {
      setCatalogBusy(false);
    }
  };

  // Step 3a Type slots management
  const firstSlotSelected = Boolean(typeSlots[0]);

  const handleSelectSlotType = (slotIdx: number, selectedId: string) => {
    setFormError(null);
    setDuplicateAlert(null);

    if (selectedId) {
      const existingSlotIdx = typeSlots.findIndex((val, i) => i !== slotIdx && val === selectedId);
      if (existingSlotIdx !== -1) {
        const chosenName = typeById.get(selectedId)?.name || selectedId;
        setDuplicateAlert(
          isAr
            ? `تنبيه: نوع القارورة (${chosenName}) تم اختياره مسبقاً في الخانة رقم ${existingSlotIdx + 1}. يرجى اختيار نوع مختلف.`
            : `Attention : (${chosenName}) est déjà sélectionné à la ligne ${existingSlotIdx + 1}.`
        );
        return;
      }
    }

    setTypeSlots((prev) => prev.map((v, i) => (i === slotIdx ? selectedId : v)));
  };

  const handleAddTypeSlot = () => {
    setFormError(null);
    setDuplicateAlert(null);
    if (!firstSlotSelected) {
      setFormError(
        isAr
          ? 'يرجى اختيار نوع القارورة الأول قبل إضافة نوع آخر.'
          : 'Veuillez choisir le premier type avant d’ajouter un autre.'
      );
      return;
    }
    setTypeSlots((prev) => [...prev, '']);
  };

  const handleRemoveTypeSlot = (slotIdx: number) => {
    setFormError(null);
    setDuplicateAlert(null);
    setTypeSlots((prev) => {
      if (prev.length <= 1) return [''];
      return prev.filter((_, idx) => idx !== slotIdx);
    });
  };

  const handleConfirmTypes = () => {
    setFormError(null);
    setDuplicateAlert(null);

    const chosenIds = typeSlots.map((s) => s.trim()).filter(Boolean);
    if (chosenIds.length === 0) {
      setFormError(
        isAr
          ? 'يرجى اختيار نوع واحد على الأقل من قارورات الإطفاء.'
          : 'Veuillez sélectionner au moins un type d’extincteur.'
      );
      return;
    }

    const seen = new Set<string>();
    for (const id of chosenIds) {
      if (seen.has(id)) {
        const name = typeById.get(id)?.name || id;
        setDuplicateAlert(
          isAr
            ? `تنبيه: نوع القارورة (${name}) مكرر. يرجى حذف التكرار قبل المتابعة.`
            : `Attention : (${name}) est en double.`
        );
        return;
      }
      seen.add(id);
    }

    setLineDrafts((prev) => {
      const existingMap = new Map(prev.map((row) => [row.extinguisherTypeId, row]));
      return chosenIds.map((id) => {
        const existing = existingMap.get(id);
        const typeName = typeById.get(id)?.name || existing?.typeName || id;
        if (existing) {
          return { ...existing, typeName };
        }
        return {
          uid: makeUid(),
          extinguisherTypeId: id,
          typeName,
          qtyInput: '',
          priceInput: '',
        };
      });
    });

    setStep('review');
  };

  // Review line editing (for maintenance & sale)
  const handleRowQtyChange = (uid: string, val: string) => {
    setFormError(null);
    const cleaned = val
      .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
      .replace(/[^\d]/g, '')
      .slice(0, 7);
    setLineDrafts((prev) => prev.map((r) => (r.uid === uid ? { ...r, qtyInput: cleaned } : r)));
  };

  const handleRowPriceChange = (uid: string, val: string) => {
    setFormError(null);
    const cleaned = val
      .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
      .replace(/[^\d.,\s]/g, '')
      .slice(0, 18);
    setLineDrafts((prev) => prev.map((r) => (r.uid === uid ? { ...r, priceInput: cleaned } : r)));
  };

  const handleRowPriceBlur = (uid: string) => {
    setLineDrafts((prev) =>
      prev.map((r) => {
        if (r.uid !== uid) return r;
        const parsed = parsePriceInputToCentimes(r.priceInput);
        return parsed !== null ? { ...r, priceInput: formatCentimesFr(parsed) } : r;
      })
    );
  };

  const handleRowTypeChange = (uid: string, nextTypeId: string) => {
    setFormError(null);
    setDuplicateAlert(null);
    const duplicate = lineDrafts.find(
      (r) => r.uid !== uid && r.extinguisherTypeId === nextTypeId
    );
    if (duplicate) {
      const name = typeById.get(nextTypeId)?.name || nextTypeId;
      setDuplicateAlert(
        isAr
          ? `تنبيه: النوع (${name}) مضاف مسبقاً في صف آخر. يرجى اختيار نوع مختلف.`
          : `Attention : (${name}) est déjà présent sur une autre ligne.`
      );
      return;
    }
    const nextName = typeById.get(nextTypeId)?.name || nextTypeId;
    setLineDrafts((prev) =>
      prev.map((r) =>
        r.uid === uid ? { ...r, extinguisherTypeId: nextTypeId, typeName: nextName } : r
      )
    );
  };

  const handleMoveCatalogRow = (idx: number, dir: -1 | 1) => {
    const target = idx + dir;
    setLineDrafts((prev) => {
      if (target < 0 || target >= prev.length) return prev;
      const copy = [...prev];
      const [item] = copy.splice(idx, 1);
      copy.splice(target, 0, item);
      return copy;
    });
  };

  const handleDeleteCatalogRow = (uid: string) => {
    setFormError(null);
    setDuplicateAlert(null);
    setLineDrafts((prev) => prev.filter((r) => r.uid !== uid));
  };

  // Manual French-only row handlers (for 'other')
  const handleManualDesignationChange = (uid: string, rawVal: string) => {
    setFormError(null);
    setDuplicateAlert(null);
    const hasArabic =
      /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/.test(rawVal);
    if (hasArabic) {
      setDuplicateAlert(
        isAr
          ? 'في خيار «فاتورة أخرى»، يجب أن تكون الكتابة باللغة الفرنسية فقط (تم منع الحروف العربية).'
          : 'Pour « Autre facture », la désignation doit être rédigée exclusivement en français.'
      );
    }
    const sanitized = sanitizeFrenchDesignationInput(rawVal).slice(0, 180);
    setManualRows((prev) => prev.map((r) => (r.uid === uid ? { ...r, designation: sanitized } : r)));
  };

  const handleManualQtyChange = (uid: string, val: string) => {
    setFormError(null);
    const cleaned = val
      .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
      .replace(/[^\d]/g, '')
      .slice(0, 7);
    setManualRows((prev) => prev.map((r) => (r.uid === uid ? { ...r, qtyInput: cleaned } : r)));
  };

  const handleManualPriceChange = (uid: string, val: string) => {
    setFormError(null);
    const cleaned = val
      .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
      .replace(/[^\d.,\s]/g, '')
      .slice(0, 18);
    setManualRows((prev) => prev.map((r) => (r.uid === uid ? { ...r, priceInput: cleaned } : r)));
  };

  const handleManualPriceBlur = (uid: string) => {
    setManualRows((prev) =>
      prev.map((r) => {
        if (r.uid !== uid) return r;
        const parsed = parsePriceInputToCentimes(r.priceInput);
        return parsed !== null ? { ...r, priceInput: formatCentimesFr(parsed) } : r;
      })
    );
  };

  const handleAddManualRow = () => {
    setFormError(null);
    setDuplicateAlert(null);
    setManualRows((prev) => [
      ...prev,
      { uid: makeUid(), designation: '', qtyInput: '', priceInput: '' },
    ]);
  };

  const handleMoveManualRow = (idx: number, dir: -1 | 1) => {
    const target = idx + dir;
    setManualRows((prev) => {
      if (target < 0 || target >= prev.length) return prev;
      const copy = [...prev];
      const [item] = copy.splice(idx, 1);
      copy.splice(target, 0, item);
      return copy;
    });
  };

  const handleDeleteManualRow = (uid: string) => {
    setFormError(null);
    setDuplicateAlert(null);
    setManualRows((prev) => {
      if (prev.length <= 1) {
        return [{ uid: makeUid(), designation: '', qtyInput: '', priceInput: '' }];
      }
      return prev.filter((r) => r.uid !== uid);
    });
  };

  // Validate active rows & build payload items
  const reviewValidation = useMemo(() => {
    const rowErrors: Record<
      string,
      { designation?: string; qty?: string; price?: string; duplicate?: string }
    > = {};
    const parsedItems: Array<{
      extinguisherTypeId: string;
      typeName: string;
      quantity: number;
      unitPriceCentimes: number;
    }> = [];
    let isValid = true;

    if (category === 'other') {
      if (manualRows.length === 0) {
        return { isValid: false, rowErrors, parsedItems };
      }
      const seenNames = new Set<string>();
      for (const row of manualRows) {
        const err: { designation?: string; qty?: string; price?: string; duplicate?: string } = {};
        const cleanName = row.designation.replace(/\s+/g, ' ').trim();
        if (!isFrenchOnlyDesignationText(cleanName)) {
          err.designation = isAr
            ? 'اكتب التسمية بالفرنسية فقط (حرفان على الأقل)'
            : 'Désignation en français requise (2 car. min.)';
          isValid = false;
        } else {
          const lower = cleanName.toLowerCase();
          if (seenNames.has(lower)) {
            err.duplicate = isAr ? 'التسمية مكررة' : 'Désignation en double';
            isValid = false;
          }
          seenNames.add(lower);
        }

        const q = parseQuantityInt(row.qtyInput);
        if (q === null) {
          err.qty = isAr ? 'كمية صحيحة مطلوبة' : 'Qté requise';
          isValid = false;
        }
        const p = parsePriceInputToCentimes(row.priceInput);
        if (p === null) {
          err.price = isAr ? 'سعر موجب مطلوب' : 'Prix HT requis';
          isValid = false;
        }
        if (Object.keys(err).length > 0) {
          rowErrors[row.uid] = err;
        } else if (q !== null && p !== null) {
          parsedItems.push({
            extinguisherTypeId: `custom_${parsedItems.length + 1}`,
            typeName: cleanName,
            quantity: q,
            unitPriceCentimes: p,
          });
        }
      }
    } else {
      if (lineDrafts.length === 0) {
        return { isValid: false, rowErrors, parsedItems };
      }
      const seenIds = new Set<string>();
      for (const row of lineDrafts) {
        const err: { qty?: string; price?: string; duplicate?: string } = {};
        if (seenIds.has(row.extinguisherTypeId)) {
          err.duplicate = isAr ? 'نوع مكرر' : 'Doublon';
          isValid = false;
        }
        seenIds.add(row.extinguisherTypeId);

        const q = parseQuantityInt(row.qtyInput);
        if (q === null) {
          err.qty = isAr ? 'كمية صحيحة مطلوبة' : 'Qté requise';
          isValid = false;
        }
        const p = parsePriceInputToCentimes(row.priceInput);
        if (p === null) {
          err.price = isAr ? 'سعر موجب مطلوب' : 'Prix HT requis';
          isValid = false;
        }
        if (Object.keys(err).length > 0) {
          rowErrors[row.uid] = err;
        } else if (q !== null && p !== null) {
          parsedItems.push({
            extinguisherTypeId: row.extinguisherTypeId,
            typeName: row.typeName,
            quantity: q,
            unitPriceCentimes: p,
          });
        }
      }
    }

    return { isValid, rowErrors, parsedItems };
  }, [category, manualRows, lineDrafts, isAr]);

  const liveComputation = useMemo(() => {
    const parsedRate = taxMode === 'ttc' ? parseTvaRateInput(tvaRateInput) ?? 19 : 0;
    const validForTotal =
      category === 'other'
        ? manualRows
            .map((row, idx) => {
              const q = parseQuantityInt(row.qtyInput);
              const p = parsePriceInputToCentimes(row.priceInput);
              if (q === null || p === null) return null;
              return {
                extinguisherTypeId: `custom_${idx + 1}`,
                typeName: row.designation.trim() || `Item ${idx + 1}`,
                quantity: q,
                unitPriceCentimes: p,
              };
            })
            .filter((x): x is NonNullable<typeof x> => x !== null)
        : lineDrafts
            .map((row) => {
              const q = parseQuantityInt(row.qtyInput);
              const p = parsePriceInputToCentimes(row.priceInput);
              if (q === null || p === null) return null;
              return {
                extinguisherTypeId: row.extinguisherTypeId,
                typeName: row.typeName,
                quantity: q,
                unitPriceCentimes: p,
              };
            })
            .filter((x): x is NonNullable<typeof x> => x !== null);

    return computeInvoiceTotals({
      items: validForTotal,
      taxMode,
      tvaRate: parsedRate,
    });
  }, [category, manualRows, lineDrafts, taxMode, tvaRateInput]);

  const hasEditChanges = useMemo(() => {
    if (!isEditMode || !initialPaper) return false;
    if (documentKind !== initialPaper.document_kind) return true;
    if (category !== initialPaper.category) return true;
    if (taxMode !== initialPaper.tax_mode) return true;

    if (taxMode === 'ttc') {
      const parsedRate = parseTvaRateInput(tvaRateInput);
      if (parsedRate === null || Math.abs(parsedRate - Number(initialPaper.tva_rate ?? 0)) > 1e-6) {
        return true;
      }
    }

    const prevHasDate = Boolean(initialPaper.has_date && initialPaper.invoice_date);
    const nextHasDate = dateMode === 'with_date';
    const prevDate = prevHasDate ? initialPaper.invoice_date.trim() : '';
    const nextDate = nextHasDate ? invoiceDate.trim() : '';
    if (prevHasDate !== nextHasDate || prevDate !== nextDate) {
      return true;
    }

    if (documentKind === 'invoice') {
      const prevSeq = extractPaperNumberSeq(initialPaper);
      if (invoiceNumberSeq.trim() !== prevSeq) {
        return true;
      }
    }

    const cleanName = manualCompanyName.replace(/\s+/g, ' ').trim();
    const prevName = initialPaper.company_name.replace(/\s+/g, ' ').trim();
    if (cleanName !== prevName) return true;

    const cleanAddr = manualCompanyAddress.replace(/\s+/g, ' ').trim();
    const prevAddr = initialPaper.company_address.replace(/\s+/g, ' ').trim();
    if (cleanAddr !== prevAddr) return true;

    if (!reviewValidation.isValid) return true;
    const nextItems = reviewValidation.parsedItems;
    const prevItems = initialPaper.items || [];
    if (nextItems.length !== prevItems.length) return true;

    for (let i = 0; i < nextItems.length; i += 1) {
      const a = prevItems[i];
      const b = nextItems[i];
      if (!a || !b) return true;
      if (category !== 'other' && a.extinguisherTypeId !== b.extinguisherTypeId) {
        return true;
      }
      if (
        a.typeName.replace(/\s+/g, ' ').trim() !==
        b.typeName.replace(/\s+/g, ' ').trim()
      ) {
        return true;
      }
      if (Number(a.quantity) !== Number(b.quantity)) return true;
      if (Number(a.unitPriceCentimes) !== Number(b.unitPriceCentimes)) return true;
    }

    return false;
  }, [
    isEditMode,
    initialPaper,
    documentKind,
    category,
    taxMode,
    tvaRateInput,
    dateMode,
    invoiceDate,
    invoiceNumberSeq,
    manualCompanyName,
    manualCompanyAddress,
    reviewValidation,
  ]);

  const handleRequestContinueFromReview = () => {
    setFormError(null);
    setDuplicateAlert(null);
    if (!reviewValidation.isValid || reviewValidation.parsedItems.length === 0) {
      setFormError(
        category === 'other'
          ? isAr
            ? 'يرجى التأكد من كتابة التسميات بالفرنسية فقط وإدخال كمية صحيحة وسعر موجب لكل خانة.'
            : 'Veuillez remplir chaque désignation en français avec une quantité et un prix HT valides.'
          : isAr
          ? 'يرجى التأكد من إدخال كمية صحيحة (عدد صحيح موجب) وسعر وحدوي موجب لكل نوع دون تكرار.'
          : 'Veuillez saisir une quantité entière positive et un prix HT valide pour chaque ligne.'
      );
      return;
    }
    setShowContinueConfirm(true);
  };

  const handleContinueFromTax = () => {
    setFormError(null);
    if (taxMode === 'ttc') {
      const rate = parseTvaRateInput(tvaRateInput);
      if (rate === null) {
        setFormError(
          isAr
            ? 'يرجى إدخال نسبة رسوم صالحة بين 0% و 100%.'
            : 'Veuillez saisir un taux de TVA valide entre 0% et 100%.'
        );
        return;
      }
    }
    setStep('details');
  };

  const validateDetailsFields = (): {
    ok: boolean;
    companyName: string;
    companyAddress: string;
    parsedRate: number;
  } => {
    if (!reviewValidation.isValid || reviewValidation.parsedItems.length === 0) {
      setFormError(
        isAr ? 'بيانات المواد غير مكتملة.' : 'Les lignes de la facture sont incomplètes.'
      );
      return { ok: false, companyName: '', companyAddress: '', parsedRate: 19 };
    }

    const parsedRate = taxMode === 'ttc' ? parseTvaRateInput(tvaRateInput) : 0;
    if (taxMode === 'ttc' && parsedRate === null) {
      setFormError(isAr ? 'نسبة TVA غير صالحة.' : 'Taux de TVA invalide.');
      return { ok: false, companyName: '', companyAddress: '', parsedRate: 19 };
    }

    if (dateMode === 'with_date' && !/^\d{4}-\d{2}-\d{2}$/.test(invoiceDate.trim())) {
      setFormError(
        isAr ? 'يرجى اختيار تاريخ صحيح للفاتورة.' : 'Veuillez choisir une date valide.'
      );
      return { ok: false, companyName: '', companyAddress: '', parsedRate: parsedRate ?? 0 };
    }

    if (documentKind === 'invoice') {
      const cleanSeq = invoiceNumberSeq.trim();
      if (!/^\d{1,6}$/.test(cleanSeq)) {
        setFormError(
          isAr
            ? 'يرجى إدخال رقم الفاتورة يدوياً (أرقام فقط، مثل 01 أو 15).'
            : 'Veuillez saisir le numéro de facture manuellement (chiffres uniquement).'
        );
        return { ok: false, companyName: '', companyAddress: '', parsedRate: parsedRate ?? 0 };
      }
    }

    const cleanName = manualCompanyName.replace(/\s+/g, ' ').trim();
    if (cleanName.length < 2) {
      setFormError(
        isAr
          ? 'يرجى كتابة اسم الشركة يدوياً ليظهر في مربع DOIT.'
          : 'Veuillez saisir le nom de l’entreprise pour la case DOIT.'
      );
      return { ok: false, companyName: '', companyAddress: '', parsedRate: parsedRate ?? 0 };
    }

    const cleanAddr = manualCompanyAddress.replace(/\s+/g, ' ').trim();
    if (cleanAddr.length < 2) {
      setFormError(
        isAr
          ? 'يرجى كتابة العنوان الكامل للشركة ليظهر أسفل الاسم في مربع DOIT.'
          : 'Veuillez saisir l’adresse complète pour la case DOIT.'
      );
      return { ok: false, companyName: '', companyAddress: '', parsedRate: parsedRate ?? 0 };
    }

    return {
      ok: true,
      companyName: cleanName,
      companyAddress: cleanAddr,
      parsedRate: parsedRate ?? 0,
    };
  };

  const buildApiPayload = (details: {
    companyName: string;
    companyAddress: string;
    parsedRate: number;
  }) => ({
    documentKind,
    category,
    taxMode,
    tvaRate: taxMode === 'ht' ? 0 : details.parsedRate,
    items: reviewValidation.parsedItems,
    companyName: details.companyName,
    companyAddress: details.companyAddress,
    dateMode,
    invoiceDate: dateMode === 'with_date' ? invoiceDate.trim() : '',
    ...(documentKind === 'invoice'
      ? {
          invoiceNumberSeq: invoiceNumberSeq.trim(),
        }
      : {}),
  });

  // Preview PDF before final confirm
  const handlePreviewPdf = async () => {
    setFormError(null);
    const details = validateDetailsFields();
    if (!details.ok) return;

    setLoadingPreview(true);
    try {
      await syncOrRestoreServerStamp().catch(() => undefined);
      const res = await apiFetch<{
        pages: string[];
      }>('/api/admin/financial-papers/preview', {
        method: 'POST',
        body: JSON.stringify({
          ...buildApiPayload(details),
          ...(isEditMode && initialPaper ? { excludePaperId: initialPaper.id } : {}),
        }),
        timeoutMs: 25000,
      });
      setPreviewPages(res.pages || []);
      setStep('preview');
    } catch (err) {
      setFormError(
        extractErrorMessage(
          err,
          lang,
          'تعذر توليد معاينة ملف PDF.',
          'Impossible de générer l’aperçu PDF.'
        )
      );
    } finally {
      setLoadingPreview(false);
    }
  };

  // Confirm & record financial paper in database + UI archive (create or edit)
  const handleConfirmAndSave = async () => {
    setFormError(null);
    const details = validateDetailsFields();
    if (!details.ok) return;

    setConfirmingSave(true);
    try {
      await syncOrRestoreServerStamp().catch(() => undefined);
      const endpoint =
        isEditMode && initialPaper
          ? `/api/admin/financial-papers/${encodeURIComponent(initialPaper.id)}`
          : '/api/admin/financial-papers';
      const method = isEditMode && initialPaper ? 'PUT' : 'POST';

      const res = await apiFetch<{
        paper: FinancialPaperRecord;
        pages: string[];
        changed?: boolean;
      }>(endpoint, {
        method,
        body: JSON.stringify(buildApiPayload(details)),
        timeoutMs: 30000,
      });
      if (!getCachedAdminPdfTicket()) {
        await prefetchAdminPdfTicket();
      }
      setSavedPaper(res.paper);
      setPreviewPages(res.pages || []);
      setStep('preview');
      if (isEditMode && initialPaper) {
        const wasChanged = res.changed !== false;
        setEditNoChangeSaved(!wasChanged);
        if (wasChanged) {
          onUpdated?.(res.paper);
          onNotifyOk?.(
            isAr
              ? documentKind === 'proforma'
                ? `تم تعديل الفاتورة الأولية لشركة «${res.paper.company_name}» بنجاح.`
                : `تم تعديل الفاتورة رقم (${res.paper.invoice_number}) لشركة «${res.paper.company_name}» بنجاح.`
              : `Document modifié avec succès pour « ${res.paper.company_name} ».`
          );
        } else {
          onNotifyOk?.(
            isAr
              ? 'لم يتم إجراء أي تعديل على الفاتورة؛ بقيت كما هي دون تغيير.'
              : 'Aucune modification détectée sur le document.'
          );
        }
      } else {
        setEditNoChangeSaved(false);
        onCreated?.(res.paper);
        onNotifyOk?.(
          isAr
            ? documentKind === 'proforma'
              ? `تم تسجيل الفاتورة الأولية لشركة «${res.paper.company_name}» في الأوراق المالية بنجاح.`
              : `تم تسجيل الفاتورة رقم (${res.paper.invoice_number}) لشركة «${res.paper.company_name}» في الأوراق المالية بنجاح.`
            : `Document enregistré avec succès pour « ${res.paper.company_name} ».`
        );
      }
    } catch (err) {
      setFormError(
        extractErrorMessage(
          err,
          lang,
          isEditMode
            ? 'تعذر حفظ تعديلات الفاتورة في الأوراق المالية.'
            : 'تعذر تأكيد وحفظ الفاتورة في الأوراق المالية.',
          isEditMode
            ? 'Impossible d’enregistrer les modifications du document.'
            : 'Impossible d’enregistrer le document.'
        )
      );
    } finally {
      setConfirmingSave(false);
    }
  };

  const handlePrintSavedPages = async () => {
    if (!savedPaper || printing) return;
    setPrinting(true);
    setFormError(null);
    try {
      const ticket = getCachedAdminPdfTicket() || (await prefetchAdminPdfTicket(true));
      const printUrl = buildAdminPdfUrlForTicket(
        ticket,
        `/api/admin/financial-papers/${encodeURIComponent(savedPaper.id)}/pdf`,
        { withoutStamp: true }
      );
      if (!printUrl) {
        throw new Error('NO_PRINT_URL');
      }
      openUrlInPrintTab(printUrl);
    } catch (err) {
      setFormError(
        extractErrorMessage(
          err,
          lang,
          'تعذر فتح ملف الطباعة بدون ختم.',
          'Impossible d’ouvrir le fichier d’impression sans cachet.'
        )
      );
      onNotifyErr(err);
    } finally {
      setPrinting(false);
    }
  };

  // Step indicator chips (only shown during draft creation)
  const stepMeta = useMemo(() => {
    const base: Array<{ id: WizardStep; num: number; labelAr: string; labelFr: string }> = [
      { id: 'kind', num: 1, labelAr: 'الوثيقة', labelFr: 'Document' },
      { id: 'category', num: 2, labelAr: 'النوع', labelFr: 'Catégorie' },
    ];
    if (category === 'other') {
      base.push(
        { id: 'review', num: 3, labelAr: 'البنود (فرنسية)', labelFr: 'Désignations' },
        { id: 'tax', num: 4, labelAr: 'الرسوم (TVA)', labelFr: 'TVA' },
        { id: 'details', num: 5, labelAr: 'الموعد و DOIT', labelFr: 'Date & DOIT' },
        { id: 'preview', num: 6, labelAr: 'المعاينة', labelFr: 'Aperçu' }
      );
    } else {
      base.push(
        { id: 'types', num: 3, labelAr: 'اختيار القارورات', labelFr: 'Extincteurs' },
        { id: 'review', num: 4, labelAr: 'الكميات والأسعار', labelFr: 'Qté & Prix' },
        { id: 'tax', num: 5, labelAr: 'الرسوم (TVA)', labelFr: 'TVA' },
        { id: 'details', num: 6, labelAr: 'الموعد و DOIT', labelFr: 'Date & DOIT' },
        { id: 'preview', num: 7, labelAr: 'المعاينة', labelFr: 'Aperçu' }
      );
    }
    return base;
  }, [category]);

  const activeStepIdx = Math.max(
    0,
    stepMeta.findIndex((s) => s.id === step)
  );

  const activeDocKind = savedPaper?.document_kind ?? documentKind;
  const activeCategory = savedPaper?.category ?? category;

  const requestClose = useCallback(() => {
    if (confirmingSave || loadingPreview) return;
    if (isSavedView || (isEditMode && !hasEditChanges)) {
      onClose();
      return;
    }
    setShowCloseConfirm(true);
  }, [confirmingSave, hasEditChanges, isEditMode, isSavedView, loadingPreview, onClose]);

  const handleEditStepJump = (targetStep: WizardStep) => {
    if (!isEditMode || isSavedView || confirmingSave || loadingPreview || targetStep === step) {
      return;
    }
    setFormError(null);
    setDuplicateAlert(null);

    if (targetStep === 'preview') {
      void handlePreviewPdf();
      return;
    }

    if ((targetStep === 'tax' || targetStep === 'details') && (!reviewValidation.isValid || reviewValidation.parsedItems.length === 0)) {
      setFormError(
        category === 'other'
          ? isAr
            ? 'يرجى التأكد من كتابة التسميات بالفرنسية فقط وإدخال كمية صحيحة وسعر موجب لكل خانة.'
            : 'Veuillez remplir chaque désignation en français avec une quantité et un prix HT valides.'
          : isAr
          ? 'يرجى التأكد من إدخال كمية صحيحة وسعر وحدوي موجب لكل نوع دون تكرار.'
          : 'Veuillez saisir une quantité entière positive et un prix HT valide pour chaque ligne.'
      );
      return;
    }

    if (targetStep === 'details' && taxMode === 'ttc' && parseTvaRateInput(tvaRateInput) === null) {
      setFormError(
        isAr
          ? 'يرجى إدخال نسبة رسوم صالحة بين 0% و 100%.'
          : 'Veuillez saisir un taux de TVA valide entre 0% et 100%.'
      );
      return;
    }

    if (targetStep === 'types' && category !== 'other') {
      setTypeSlots(
        lineDrafts.length > 0 ? lineDrafts.map((r) => r.extinguisherTypeId) : ['']
      );
    }

    setStep(targetStep);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      data-modal-overlay="true"
      className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-2 sm:p-4 touch-none overscroll-none"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          requestClose();
        }
      }}
    >
      <div className="relative w-full max-w-5xl max-h-[94dvh] flex flex-col rounded-2xl border border-zinc-800 bg-[#121216] text-white shadow-2xl overflow-hidden">
        {/* Top Modal Header */}
        <div className="shrink-0 flex flex-wrap items-center justify-between gap-3 px-4 sm:px-6 py-4 border-b border-zinc-800 bg-zinc-950/80">
          <div className="flex items-center gap-3 min-w-0">
            <div className="h-9 w-9 rounded-xl bg-red-600/15 border border-red-600/30 text-red-500 flex items-center justify-center shrink-0">
              <Files className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-display text-base sm:text-lg font-bold text-white truncate">
                  {activeDocKind === 'proforma'
                    ? isAr
                      ? 'فاتورة أولية (Facture Proforma)'
                      : 'Facture Proforma'
                    : isAr
                    ? 'فاتورة (Facture)'
                    : 'Facture'}
                </h2>
                {activeDocKind === 'invoice' && (savedPaper?.invoice_number || (isEditMode && invoiceNumberSeq)) && (
                  <span
                    dir="ltr"
                    className="rounded-md border border-zinc-700 bg-zinc-900 px-2 py-0.5 text-[11px] font-mono-tabular font-bold text-zinc-200"
                  >
                    Nº: {savedPaper?.invoice_number || `${invoiceNumberSeq}/${currentYear}`}
                  </span>
                )}
                {(step !== 'kind' || isSavedView) && (
                  <span className="rounded-md border border-red-600/30 bg-red-600/10 px-2 py-0.5 text-[11px] font-semibold text-red-300">
                    {activeCategory === 'maintenance'
                      ? isAr
                        ? 'فاتورة صيانة'
                        : 'Maintenance'
                      : activeCategory === 'sale'
                      ? isAr
                        ? 'فاتورة قارورات جديدة'
                        : 'Vente neuve'
                      : isAr
                      ? 'فاتورة أخرى'
                      : 'Autre'}
                  </span>
                )}
              </div>

              {(savedPaper?.company_name || manualCompanyName.trim()) && (
                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs text-zinc-400 mt-0.5">
                  <span className="font-semibold text-zinc-200">
                    <BidiText text={savedPaper?.company_name || manualCompanyName.trim()} />
                  </span>
                  {savedPaper?.created_at && (
                    <>
                      <span>·</span>
                      <span dir="ltr" className="font-mono-tabular">
                        {formatCreatedAtAlgeria(savedPaper.created_at)}
                      </span>
                    </>
                  )}
                </div>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {isEditMode && !isSavedView && (
              <span className="inline-flex items-center gap-1.5 rounded-lg border border-sky-500/40 bg-sky-500/10 px-2.5 py-1 text-xs font-semibold text-sky-300 shrink-0">
                <Pencil className="h-3.5 w-3.5" />
                <span>{isAr ? 'تعديل فاتورة' : 'Modification'}</span>
              </span>
            )}
            {isSavedView && savedPaper?.is_edited && (
              <span className="inline-flex items-center gap-1 rounded-lg border border-sky-500/40 bg-sky-500/10 px-2.5 py-1 text-xs font-semibold text-sky-300 shrink-0">
                <Pencil className="h-3 w-3" />
                <span>{isAr ? 'معدّلة' : 'Modifiée'}</span>
              </span>
            )}
            {isSavedView && (
              <span className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1 text-xs font-semibold text-emerald-400 shrink-0">
                <CheckCircle2 className="h-3.5 w-3.5" />
                <span>{isAr ? 'مسجلة في الأوراق المالية' : 'Enregistrée'}</span>
              </span>
            )}
          </div>
        </div>

        {/* Multi-step Progress Rail (creation & editing) */}
        {!isSavedView && (
          <div className="shrink-0 border-b border-zinc-800/80 bg-zinc-950/40 px-4 sm:px-6 pt-2.5 pb-2 overflow-x-auto space-y-2">
            <div className="flex items-center justify-between gap-2 min-w-[600px]">
              {stepMeta.map((item, idx) => {
                const active = item.id === step;
                const done = idx < activeStepIdx;
                return (
                  <div key={item.id} className="flex items-center gap-2 flex-1 last:flex-none">
                    <button
                      type="button"
                      disabled={!isEditMode}
                      onClick={() => handleEditStepJump(item.id)}
                      className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-semibold whitespace-nowrap transition-all duration-300 ease-out motion-reduce:transition-none ${
                        active
                          ? 'bg-red-600 text-white scale-[1.03] shadow-sm shadow-red-950/50'
                          : done
                          ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                          : 'bg-zinc-900 text-zinc-400 border border-zinc-800'
                      } ${isEditMode && !active ? 'cursor-pointer hover:border-zinc-500 hover:text-white' : 'cursor-default'}`}
                    >
                      <span className="font-mono-tabular">{item.num}</span>
                      <span>{isAr ? item.labelAr : item.labelFr}</span>
                    </button>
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

        {/* Scrollable Content */}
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

          <OrderedStagePanel
            stageKey={isSavedView ? 'saved-preview' : step}
            order={FINANCIAL_PAPER_STEP_ORDER}
            axis="horizontal"
          >
            {/* STEP 1: Choose Document Kind (Facture vs Facture Proforma) */}
            {step === 'kind' && !isSavedView && (
              <div className="space-y-5 max-w-3xl mx-auto py-3">
                <div className="text-center space-y-1">
                  <h3 className="font-display text-lg sm:text-xl font-bold text-white">
                    {isAr ? 'اختر نوع الوثيقة المالية' : 'Choisir le type de document'}
                  </h3>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  {/* Option 1: Facture */}
                  <button
                    type="button"
                    onClick={() => {
                      setFormError(null);
                      setDuplicateAlert(null);
                      setDocumentKind('invoice');
                      setStep('category');
                    }}
                    className={`group rounded-2xl border p-6 text-start space-y-3 transition-all cursor-pointer ${
                      documentKind === 'invoice'
                        ? 'border-red-600/80 bg-zinc-950/90 hover:bg-red-950/20'
                        : 'border-zinc-800 bg-zinc-950/70 hover:border-red-600/70'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="h-11 w-11 rounded-xl bg-red-600/15 border border-red-600/30 text-red-500 flex items-center justify-center">
                        <Receipt className="h-5 w-5" />
                      </div>
                      <span
                        dir="ltr"
                        className="rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-xs font-bold text-zinc-200"
                      >
                        Facture
                      </span>
                    </div>
                    <div>
                      <h4 className="font-display text-lg font-bold text-white">
                        {isAr ? 'فاتورة' : 'Facture'}
                      </h4>
                    </div>
                  </button>

                  {/* Option 2: Facture Proforma */}
                  <button
                    type="button"
                    onClick={() => {
                      setFormError(null);
                      setDuplicateAlert(null);
                      setDocumentKind('proforma');
                      setStep('category');
                    }}
                    className={`group rounded-2xl border p-6 text-start space-y-3 transition-all cursor-pointer ${
                      documentKind === 'proforma'
                        ? 'border-amber-500/80 bg-zinc-950/90 hover:bg-amber-950/20'
                        : 'border-zinc-800 bg-zinc-950/70 hover:border-amber-500/70'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="h-11 w-11 rounded-xl bg-amber-500/15 border border-amber-500/30 text-amber-400 flex items-center justify-center">
                        <FileText className="h-5 w-5" />
                      </div>
                      <span
                        dir="ltr"
                        className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1 text-xs font-bold text-amber-300"
                      >
                        Facture Proforma
                      </span>
                    </div>
                    <div>
                      <h4 className="font-display text-lg font-bold text-white">
                        {isAr ? 'فاتورة أولية' : 'Facture Proforma'}
                      </h4>
                    </div>
                  </button>
                </div>
              </div>
            )}

            {/* STEP 2: Choose Category (Maintenance, New Cylinders, Other) */}
            {step === 'category' && !isSavedView && (
              <div className="space-y-5 max-w-4xl mx-auto py-3">
                <div className="text-center space-y-1">
                  <div className="inline-flex items-center gap-2 rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-1 text-xs font-semibold text-zinc-300 mb-1">
                    <span>{isAr ? 'النوع المختار:' : 'Document :'}</span>
                    <strong className="text-white">
                      {documentKind === 'proforma'
                        ? isAr
                          ? 'فاتورة أولية (Facture Proforma)'
                          : 'Facture Proforma'
                        : isAr
                        ? 'فاتورة (Facture)'
                        : 'Facture'}
                    </strong>
                  </div>
                  <h3 className="font-display text-lg sm:text-xl font-bold text-white">
                    {isAr ? 'اختر فئة الفاتورة' : 'Choisir la catégorie'}
                  </h3>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  {/* Maintenance */}
                  <button
                    type="button"
                    onClick={() => {
                      setFormError(null);
                      setDuplicateAlert(null);
                      if (category !== 'maintenance') {
                        setLineDrafts([]);
                        setTypeSlots(['']);
                      }
                      setCategory('maintenance');
                      setStep('types');
                    }}
                    className="rounded-2xl border border-zinc-800 bg-zinc-950/75 hover:border-amber-500/70 hover:bg-amber-950/15 p-5 text-start space-y-3 transition-all cursor-pointer"
                  >
                    <div className="h-11 w-11 rounded-xl bg-amber-500/15 border border-amber-500/30 text-amber-400 flex items-center justify-center">
                      <Wrench className="h-5 w-5" />
                    </div>
                    <div>
                      <h4 className="font-display text-base font-bold text-white">
                        {isAr ? 'فاتورة صيانة' : 'Facture maintenance'}
                      </h4>
                    </div>
                  </button>

                  {/* New Cylinders */}
                  <button
                    type="button"
                    onClick={() => {
                      setFormError(null);
                      setDuplicateAlert(null);
                      if (category !== 'sale') {
                        setLineDrafts([]);
                        setTypeSlots(['']);
                      }
                      setCategory('sale');
                      setStep('types');
                    }}
                    className="rounded-2xl border border-zinc-800 bg-zinc-950/75 hover:border-sky-500/70 hover:bg-sky-950/15 p-5 text-start space-y-3 transition-all cursor-pointer"
                  >
                    <div className="h-11 w-11 rounded-xl bg-sky-500/15 border border-sky-500/30 text-sky-400 flex items-center justify-center">
                      <PackagePlus className="h-5 w-5" />
                    </div>
                    <div>
                      <h4 className="font-display text-base font-bold text-white">
                        {isAr ? 'فاتورة قارورات جديدة' : 'Facture extincteurs neufs'}
                      </h4>
                    </div>
                  </button>

                  {/* Other (Custom French Manual Entries) */}
                  <button
                    type="button"
                    onClick={() => {
                      setFormError(null);
                      setDuplicateAlert(null);
                      if (manualRows.length === 0) {
                        setManualRows([
                          { uid: makeUid(), designation: '', qtyInput: '', priceInput: '' },
                        ]);
                      }
                      setCategory('other');
                      setStep('review');
                    }}
                    className="rounded-2xl border border-zinc-800 bg-zinc-950/75 hover:border-red-500/70 hover:bg-red-950/15 p-5 text-start space-y-3 transition-all cursor-pointer"
                  >
                    <div className="h-11 w-11 rounded-xl bg-red-600/15 border border-red-600/30 text-red-400 flex items-center justify-center">
                      <Pencil className="h-5 w-5" />
                    </div>
                    <div>
                      <h4 className="font-display text-base font-bold text-white">
                        {isAr ? 'فاتورة أخرى' : 'Autre facture'}
                      </h4>
                    </div>
                  </button>
                </div>
              </div>
            )}

            {/* STEP 3a: Catalog Type Selector (Maintenance & New Cylinders) */}
            {step === 'types' && !isSavedView && category !== 'other' && (
              <div className="space-y-5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h3 className="font-display text-base sm:text-lg font-bold text-white">
                      {isAr ? 'اختيار أنواع القارورات' : 'Sélection des types d’extincteurs'}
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
                    <span>{isAr ? 'إدارة أنواع القارورات' : 'Gérer les types'}</span>
                  </button>
                </div>

                {showCatalogManager && (
                  <div className="rounded-2xl border border-zinc-700 bg-zinc-950/90 p-4 sm:p-5 space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h4 className="text-sm font-bold text-white">
                          {isAr
                            ? 'قائمة أنواع القارورات القابلة للتطوير'
                            : 'Catalogue extensible des types'}
                        </h4>
                      </div>
                      <button
                        type="button"
                        onClick={() => setShowCatalogManager(false)}
                        className="text-xs text-zinc-400 hover:text-white font-semibold"
                      >
                        {isAr ? 'إخفاء' : 'Fermer'}
                      </button>
                    </div>

                    {catalogMsg && (
                      catalogMsg.type === 'ok' ? (
                        <SuccessNoticeBanner
                          message={catalogMsg.text}
                          noticeKey={catalogMsgTick}
                          closeLabel={isAr ? 'إغلاق' : 'Fermer'}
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
                        <span>{isAr ? 'إضافة نوع جديد' : 'Ajouter'}</span>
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
                                  {isAr ? 'حفظ' : 'Valider'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingTypeId(null);
                                    setEditingTypeName('');
                                  }}
                                  className="rounded-lg border border-zinc-700 px-2.5 py-1.5 text-zinc-300 hover:text-white"
                                >
                                  {isAr ? 'إلغاء' : 'Annuler'}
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
                                    {isAr ? 'مؤرشف' : 'Inactif'}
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
                                  title={isAr ? 'تعديل الاسم' : 'Modifier'}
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
                                    ? isAr
                                      ? 'تعطيل'
                                      : 'Désactiver'
                                    : isAr
                                    ? 'تفعيل'
                                    : 'Activer'}
                                </button>
                                <button
                                  type="button"
                                  disabled={catalogBusy}
                                  onClick={() => void handleDeleteCatalogType(item)}
                                  title={isAr ? 'حذف' : 'Supprimer'}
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

                <div className="rounded-2xl border border-zinc-800 bg-zinc-950/70 p-4 sm:p-5 space-y-3.5">
                  {loadingCatalog ? (
                    <div className="py-6 text-center text-xs text-zinc-400">
                      {isAr ? 'جاري تحميل أنواع القارورات...' : 'Chargement des types...'}
                    </div>
                  ) : (
                    <div className="space-y-3">
                      {typeSlots.map((slotVal, idx) => {
                        const availableAndCurrent = catalogTypes.filter(
                          (t) => t.is_active === 1 || t.id === slotVal
                        );
                        return (
                          <div key={`fp-slot-${idx}`} className="flex items-center gap-2.5">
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
                                {isAr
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
                                      ? isAr
                                        ? ' (مختار مسبقاً)'
                                        : ' (déjà sélectionné)'
                                      : ''}
                                  </option>
                                );
                              })}
                              {slotVal &&
                                !availableAndCurrent.some((opt) => opt.id === slotVal) && (
                                  <option value={slotVal}>
                                    {lineDrafts.find((r) => r.extinguisherTypeId === slotVal)
                                      ?.typeName || slotVal}
                                  </option>
                                )}
                            </select>

                            {typeSlots.length > 1 && (
                              <button
                                type="button"
                                onClick={() => handleRemoveTypeSlot(idx)}
                                aria-label={isAr ? 'حذف الخانة' : 'Supprimer'}
                                className="h-10 w-10 rounded-xl border border-zinc-800 bg-[#121216] text-zinc-400 hover:text-red-400 hover:border-red-600/40 flex items-center justify-center shrink-0"
                              >
                                <Trash2 className="h-4 w-4" />
                              </button>
                            )}
                          </div>
                        );
                      })}

                      {firstSlotSelected && (
                        <div className="pt-1 flex items-center gap-2.5">
                          <button
                            type="button"
                            onClick={handleAddTypeSlot}
                            className="inline-flex items-center gap-1.5 rounded-xl border border-dashed border-red-600/60 bg-red-950/20 px-3.5 py-2 text-xs font-bold text-red-300 hover:bg-red-950/40 transition-colors"
                          >
                            <Plus className="h-4 w-4" />
                            <span>{isAr ? 'إضافة نوع آخر' : 'Ajouter un autre type'}</span>
                          </button>
                          <span className="text-[11px] text-zinc-500">
                            {isAr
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

            {/* STEP 3b / 4: Review Quantities & Unit Prices OR Manual French Rows */}
            {step === 'review' && !isSavedView && (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2.5">
                  <div>
                    <h3 className="font-display text-base sm:text-lg font-bold text-white">
                      {category === 'other'
                        ? isAr
                          ? 'إدخال البنود يدوياً (بالفرنسية فقط)'
                          : 'Saisie manuelle des lignes (en français)'
                        : isAr
                        ? 'مراجعة الأنواع وإدخال الكميات والأسعار'
                        : 'Quantités et prix unitaires HT'}
                    </h3>
                  </div>

                  {category !== 'other' && (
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
                      <span>{isAr ? 'إضافة / تعديل الأنواع' : 'Ajouter / modifier types'}</span>
                    </button>
                  )}
                </div>

                {category === 'other' ? (
                  <div className="rounded-2xl border border-zinc-800 bg-zinc-950/70 overflow-hidden">
                    <div className="overflow-x-auto">
                      <table className="w-full text-sm border-collapse min-w-[740px]">
                        <thead>
                          <tr className="border-b border-zinc-800 bg-zinc-950 text-xs font-bold text-zinc-400">
                            <th className="py-3 px-3 text-center w-14">Ref</th>
                            <th className="py-3 px-3 text-start min-w-[230px]">
                              {isAr ? 'Désignation (فرنسية فقط)' : 'Désignation (FR)'}
                            </th>
                            <th className="py-3 px-3 text-center w-28">
                              {isAr ? 'الكمية (Qté)' : 'Qté'}
                            </th>
                            <th className="py-3 px-3 text-center w-40">
                              {isAr ? 'السعر الوحدوي (PU HT)' : 'PU HT'}
                            </th>
                            <th className="py-3 px-3 text-end w-36">
                              {isAr ? 'المجموع (Montant HT)' : 'Montant HT'}
                            </th>
                            <th className="py-3 px-3 text-center w-24">
                              {isAr ? 'إجراءات' : 'Actions'}
                            </th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-zinc-800/80">
                          {manualRows.map((row, idx) => {
                            const errs = reviewValidation.rowErrors[row.uid];
                            const q = parseQuantityInt(row.qtyInput);
                            const p = parsePriceInputToCentimes(row.priceInput);
                            const lineCentimes = q !== null && p !== null ? q * p : null;

                            return (
                              <tr key={row.uid} className="hover:bg-zinc-900/40 align-top">
                                <td className="py-3 px-3 text-center font-mono-tabular font-bold text-zinc-400 pt-5">
                                  {idx + 1}
                                </td>
                                <td className="py-3 px-3 min-w-[230px]">
                                  <input
                                    type="text"
                                    dir="ltr"
                                    value={row.designation}
                                    placeholder=""
                                    onChange={(e) =>
                                      handleManualDesignationChange(row.uid, e.target.value)
                                    }
                                    className={`w-full h-10 rounded-xl border bg-[#121216] px-3 text-sm font-medium text-white placeholder-zinc-600 focus:outline-none ${
                                      row.designation !== '' && (errs?.designation || errs?.duplicate)
                                        ? 'border-red-500'
                                        : 'border-zinc-700 focus:border-red-600'
                                    }`}
                                  />
                                  {row.designation !== '' && errs?.designation && (
                                    <p className="text-[11px] text-red-400 mt-1">
                                      {errs.designation}
                                    </p>
                                  )}
                                  {errs?.duplicate && (
                                    <p className="text-[11px] text-amber-400 mt-1">
                                      {errs.duplicate}
                                    </p>
                                  )}
                                </td>
                                <td className="py-3 px-3">
                                  <input
                                    type="text"
                                    inputMode="numeric"
                                    dir="ltr"
                                    value={row.qtyInput}
                                    placeholder="1"
                                    onChange={(e) => handleManualQtyChange(row.uid, e.target.value)}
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
                                    onChange={(e) =>
                                      handleManualPriceChange(row.uid, e.target.value)
                                    }
                                    onBlur={() => handleManualPriceBlur(row.uid)}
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
                                      onClick={() => handleMoveManualRow(idx, -1)}
                                      title={isAr ? 'نقل للأعلى' : 'Monter'}
                                      className="h-8 w-7 rounded-lg border border-zinc-800 bg-[#121216] text-zinc-400 hover:text-white disabled:opacity-30 flex items-center justify-center"
                                    >
                                      <ChevronUp className="h-3.5 w-3.5" />
                                    </button>
                                    <button
                                      type="button"
                                      disabled={idx === manualRows.length - 1}
                                      onClick={() => handleMoveManualRow(idx, 1)}
                                      title={isAr ? 'نقل للأسفل' : 'Descendre'}
                                      className="h-8 w-7 rounded-lg border border-zinc-800 bg-[#121216] text-zinc-400 hover:text-white disabled:opacity-30 flex items-center justify-center"
                                    >
                                      <ChevronDown className="h-3.5 w-3.5" />
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => handleDeleteManualRow(row.uid)}
                                      title={isAr ? 'حذف' : 'Supprimer'}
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

                    <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5 border-t border-zinc-800 bg-zinc-950/90">
                      <button
                        type="button"
                        onClick={handleAddManualRow}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-dashed border-red-600/60 bg-red-950/20 px-3 py-1.5 text-xs font-bold text-red-300 hover:bg-red-950/40 transition-colors"
                      >
                        <Plus className="h-3.5 w-3.5" />
                        <span>{isAr ? 'إضافة خانة أخرى' : 'Ajouter une autre ligne'}</span>
                      </button>

                      <div className="flex items-center gap-3">
                        <span className="text-xs font-semibold text-zinc-300">
                          {isAr ? 'المجموع دون رسوم (Montant HT):' : 'Total Montant HT :'}
                        </span>
                        <span dir="ltr" className="font-mono-tabular text-base font-extrabold text-white">
                          {formatCentimesFr(liveComputation.montantHtCentimes)} DA
                        </span>
                      </div>
                    </div>
                  </div>
                ) : lineDrafts.length === 0 ? (
                  <div className="rounded-2xl border border-zinc-800 bg-zinc-950/70 p-8 text-center space-y-3">
                    <p className="text-sm text-zinc-400">
                      {isAr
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
                      <span>{isAr ? 'اختيار الأنواع' : 'Choisir les types'}</span>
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
                              {isAr ? 'نوع القارورة (Désignation)' : 'Désignation'}
                            </th>
                            <th className="py-3 px-3 text-center w-32">
                              {isAr ? 'الكمية (Qté)' : 'Quantité'}
                            </th>
                            <th className="py-3 px-3 text-center w-44">
                              {isAr ? 'السعر الوحدوي (PU HT)' : 'Prix unitaire HT'}
                            </th>
                            <th className="py-3 px-3 text-end w-40">
                              {isAr ? 'المجموع (Montant HT)' : 'Montant HT'}
                            </th>
                            <th className="py-3 px-3 text-center w-24">
                              {isAr ? 'إجراءات' : 'Actions'}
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
                              rowCatalogOptions.find((o) => o.id === row.extinguisherTypeId)
                                ?.name || row.typeName;
                            const shortDisplay =
                              formatShortExtinguisherDisplay(selectedOptionName);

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
                                      className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                                    >
                                      {rowCatalogOptions.map((opt) => (
                                        <option key={opt.id} value={opt.id}>
                                          {formatShortExtinguisherDisplay(opt.name).plainText}
                                        </option>
                                      ))}
                                      {row.extinguisherTypeId &&
                                        !rowCatalogOptions.some(
                                          (opt) => opt.id === row.extinguisherTypeId
                                        ) && (
                                          <option value={row.extinguisherTypeId}>
                                            {formatShortExtinguisherDisplay(row.typeName).plainText}
                                          </option>
                                        )}
                                    </select>
                                  </div>
                                  {errs?.duplicate && (
                                    <p className="text-[11px] text-amber-400 mt-1">
                                      {errs.duplicate}
                                    </p>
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
                                      onClick={() => handleMoveCatalogRow(idx, -1)}
                                      title={isAr ? 'نقل للأعلى' : 'Monter'}
                                      className="h-8 w-7 rounded-lg border border-zinc-800 bg-[#121216] text-zinc-400 hover:text-white disabled:opacity-30 flex items-center justify-center"
                                    >
                                      <ChevronUp className="h-3.5 w-3.5" />
                                    </button>
                                    <button
                                      type="button"
                                      disabled={idx === lineDrafts.length - 1}
                                      onClick={() => handleMoveCatalogRow(idx, 1)}
                                      title={isAr ? 'نقل للأسفل' : 'Descendre'}
                                      className="h-8 w-7 rounded-lg border border-zinc-800 bg-[#121216] text-zinc-400 hover:text-white disabled:opacity-30 flex items-center justify-center"
                                    >
                                      <ChevronDown className="h-3.5 w-3.5" />
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => handleDeleteCatalogRow(row.uid)}
                                      title={isAr ? 'حذف' : 'Supprimer'}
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

                    <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5 border-t border-zinc-800 bg-zinc-950/90">
                      <span className="text-xs text-zinc-400">
                        {isAr
                          ? `عدد الأنواع: ${lineDrafts.length}`
                          : `Nombre de lignes : ${lineDrafts.length}`}
                      </span>
                      <div className="flex items-center gap-3">
                        <span className="text-xs font-semibold text-zinc-300">
                          {isAr ? 'المجموع دون رسوم (Montant HT):' : 'Total Montant HT :'}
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

            {/* STEP 4: Tax Regime */}
            {step === 'tax' && !isSavedView && (
              <div className="space-y-5 max-w-3xl mx-auto">
                <div>
                  <h3 className="font-display text-base sm:text-lg font-bold text-white">
                    {isAr ? 'اختيار نظام الرسوم (TVA)' : 'Choix du régime fiscal (TVA)'}
                  </h3>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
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
                          {isAr ? 'نسبة الرسوم (%):' : 'Taux TVA (%) :'}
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

                {/* Totals Card */}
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
                    <div className="text-zinc-400">
                      {documentKind === 'proforma'
                        ? 'La présente facture proforma est arrêtée à la somme de :'
                        : 'La présente facture est arrêtée à la somme de :'}
                    </div>
                    <div className="font-bold text-white">{liveComputation.amountWordsFr}</div>
                  </div>
                </div>
              </div>
            )}

            {/* STEP 5: Final Details — Date (Facture & Proforma) + Number (Facture only) + Split DOIT Box */}
            {step === 'details' && !isSavedView && (
              <div className="space-y-6 max-w-3xl mx-auto">
                {/* Section 1: Date (available for BOTH Facture and Facture Proforma; defaults to without date) */}
                <div className="space-y-3">
                  <div>
                    <h3 className="font-display text-base sm:text-lg font-bold text-white flex items-center gap-2">
                      <Calendar className="h-4 w-4 text-red-500 shrink-0" />
                      <span>{isAr ? 'تحديد موعد الفاتورة' : 'Date de la facture'}</span>
                    </h3>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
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
                          <span>{isAr ? '1. دون موعد' : '1. Sans date'}</span>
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
                          <span>{isAr ? '2. بالموعد' : '2. Avec date'}</span>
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
                            {isAr ? 'تاريخ الفاتورة:' : 'Date de facture :'}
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
                            ariaLabel={isAr ? 'تاريخ الفاتورة' : 'Date de facture'}
                          />
                          {formatYmdToDmy(invoiceDate) && (
                            <div
                              dir="ltr"
                              className="inline-flex items-center gap-2 rounded-lg border border-zinc-800 bg-[#121216] px-2.5 py-1 text-[11px] text-zinc-400"
                            >
                              <span>{isAr ? 'الشكل في الفاتورة:' : 'Aperçu :'}</span>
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

                {/* Invoice Number ONLY when Facture (strictly omitted for Facture Proforma) */}
                {documentKind === 'invoice' && (
                  <>
                    {/* Section 2: Manual Invoice Number */}
                    <div className="rounded-2xl border border-zinc-800 bg-zinc-950/80 p-4 sm:p-5 space-y-4">
                      <div>
                        <h3 className="font-display text-base sm:text-lg font-bold text-white flex items-center gap-2">
                          <Hash className="h-4 w-4 text-red-500 shrink-0" />
                          <span>{isAr ? 'رقم الفاتورة' : 'Numéro de facture'}</span>
                        </h3>
                      </div>

                      <div className="max-w-md space-y-2">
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
                            aria-label={isAr ? 'رقم الفاتورة' : 'Numéro de facture'}
                            className="flex-1 min-w-0 bg-transparent px-4 py-3 text-center font-mono-tabular text-base sm:text-lg font-extrabold text-white placeholder-zinc-600 focus:outline-none"
                          />
                          <span className="flex items-center justify-center px-3 text-xl font-extrabold text-zinc-500 select-none bg-zinc-950/60 border-x border-zinc-800">
                            /
                          </span>
                          <div className="flex items-center justify-center px-4 sm:px-5 py-3 bg-zinc-900 text-zinc-300 font-mono-tabular text-base sm:text-lg font-extrabold select-none shrink-0">
                            {currentYear}
                          </div>
                        </div>

                        <div
                          dir="ltr"
                          className="inline-flex items-center gap-2 rounded-lg border border-zinc-800 bg-[#121216] px-3 py-1.5 text-xs text-zinc-400"
                        >
                          <span>{isAr ? 'الشكل في الفاتورة:' : 'Aperçu :'}</span>
                          <strong className="font-mono-tabular text-sm text-white">
                            Facture Nº: {invoiceNumberSeq || '00'}/{currentYear}
                          </strong>
                        </div>
                      </div>
                    </div>
                  </>
                )}

                {/* Section 3 (ALWAYS PRESENT): Split 2-Part Client Box for DOIT */}
                <div className="rounded-2xl border border-zinc-800 bg-zinc-950/80 p-4 sm:p-5 space-y-4">
                  <div>
                    <h3 className="font-display text-base sm:text-lg font-bold text-white flex items-center gap-2">
                      <Building2 className="h-4 w-4 text-red-500 shrink-0" />
                      <span>{isAr ? 'بيانات العميل (مربع DOIT)' : 'Client (Case DOIT)'}</span>
                    </h3>
                  </div>

                  {/* Two-Part Split Container */}
                  <div className="rounded-xl border border-zinc-700 bg-[#121216] divide-y divide-zinc-800 overflow-hidden">
                    <div className="p-3.5 space-y-1.5">
                      <label className="flex items-center gap-1.5 text-xs font-semibold text-zinc-300">
                        <Building2 className="h-3.5 w-3.5 text-red-500 shrink-0" />
                        <span>{isAr ? '1. اسم الشركة (من فوق في DOIT)' : '1. Nom de l’entreprise'}</span>
                      </label>
                      <input
                        type="text"
                        dir={resolveSmartInputDir(manualCompanyName, lang)}
                        value={manualCompanyName}
                        onChange={(e) => {
                          setFormError(null);
                          setManualCompanyName(e.target.value.slice(0, 140));
                        }}
                        placeholder=""
                        className="w-full h-10 rounded-lg border border-zinc-700 bg-zinc-950/70 px-3 text-sm font-bold text-white placeholder-zinc-500 focus:border-red-600 focus:outline-none"
                      />
                    </div>

                    <div className="p-3.5 space-y-1.5">
                      <label className="flex items-center gap-1.5 text-xs font-semibold text-zinc-300">
                        <MapPin className="h-3.5 w-3.5 text-red-500 shrink-0" />
                        <span>{isAr ? '2. العنوان الكامل (تحت الاسم في DOIT)' : '2. Adresse complète'}</span>
                      </label>
                      <input
                        type="text"
                        dir={resolveSmartInputDir(manualCompanyAddress, lang)}
                        value={manualCompanyAddress}
                        onChange={(e) => {
                          setFormError(null);
                          setManualCompanyAddress(e.target.value.slice(0, 220));
                        }}
                        placeholder=""
                        className="w-full h-10 rounded-lg border border-zinc-700 bg-zinc-950/70 px-3 text-sm text-white placeholder-zinc-500 focus:border-red-600 focus:outline-none"
                      />
                    </div>
                  </div>

                  {/* Mini visual confirmation of DOIT */}
                  <div className="rounded-xl border border-zinc-800 bg-zinc-950/60 p-3.5 space-y-1">
                    <div dir="ltr" className="text-[11px] font-bold uppercase tracking-wider text-zinc-400">
                      DOIT :
                    </div>
                    <div className="text-sm font-bold text-white">
                      <BidiText text={manualCompanyName} fallback="—" className="block" />
                    </div>
                    <div className="text-xs text-zinc-300">
                      <BidiText text={manualCompanyAddress} fallback="—" className="block" />
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* STEP 6 / SAVED PREVIEW */}
            {step === 'preview' && (
              <div className="space-y-4">
                {isSavedView && savedPaper && (
                  <div
                    role="status"
                    className="rounded-xl border border-emerald-600/40 bg-emerald-950/30 px-4 py-3.5 text-xs space-y-1.5"
                  >
                    <div className="font-bold text-emerald-400 flex items-start gap-2 leading-relaxed">
                      <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
                      <span>
                        {editNoChangeSaved ? (
                          isAr ? (
                            <>
                              تمت مراجعة الفاتورة لشركة «<BidiText text={savedPaper.company_name} />» دون إجراء أي تعديل.
                            </>
                          ) : (
                            <>
                              Document consulté pour « <BidiText text={savedPaper.company_name} /> » sans modification.
                            </>
                          )
                        ) : savedPaper.document_kind === 'proforma' ? (
                          isAr ? (
                            <>
                              تم تأكيد وتسجيل الفاتورة الأولية لشركة «<BidiText text={savedPaper.company_name} />» في الأوراق المالية.
                            </>
                          ) : (
                            <>
                              Facture Proforma enregistrée pour « <BidiText text={savedPaper.company_name} /> ».
                            </>
                          )
                        ) : isAr ? (
                          <>
                            تم تأكيد وتسجيل الفاتورة رقم ({savedPaper.invoice_number}) لشركة «<BidiText text={savedPaper.company_name} />» في الأوراق المالية.
                          </>
                        ) : (
                          <>
                            Facture nº {savedPaper.invoice_number} enregistrée pour « <BidiText text={savedPaper.company_name} /> ».
                          </>
                        )}
                      </span>
                    </div>
                    <div className="text-zinc-300 flex flex-wrap items-center gap-x-3 gap-y-1">
                      <span>
                        {isAr ? 'اسم الملف:' : 'Fichier :'}{' '}
                        <strong className="text-white">
                          <BidiText text={savedPaper.pdf_display_filename} />
                        </strong>
                      </span>
                      <span>·</span>
                      <span dir="ltr" className="font-mono-tabular text-emerald-300 font-bold">
                        {formatCentimesFr(savedPaper.total_ttc_centimes)} DZD
                      </span>
                    </div>
                  </div>
                )}

                {/* Responsive PDF Preview & Zoom */}
                <PdfPreviewPages
                  lang={lang}
                  pages={previewPages}
                  loading={loadingPreview}
                  zoom={previewZoom}
                  onZoomChange={setPreviewZoom}
                  onRetry={() =>
                    savedPaper
                      ? void fetchSavedPaperPreview(savedPaper.id)
                      : void handlePreviewPdf()
                  }
                  loadingLabel={
                    isAr
                      ? 'جاري توليد المعاينة الحرفية لملف PDF...'
                      : 'Génération de l’aperçu PDF en cours...'
                  }
                  emptyLabel={
                    isAr
                      ? 'تعذر عرض صفحات المعاينة حالياً.'
                      : 'Aperçu indisponible pour le moment.'
                  }
                  altPrefix="Document page"
                />
              </div>
            )}
          </OrderedStagePanel>
        </div>

        {/* Review -> Tax Confirmation Overlay */}
        {showContinueConfirm && (
          <div
            role="dialog"
            aria-modal="true"
            data-modal-overlay="true"
            className="absolute inset-0 z-20 bg-black/80 flex items-center justify-center p-4 touch-none overscroll-none"
            onClick={(e) => {
              if (e.target === e.currentTarget) {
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
                    {isAr ? 'تأكيد البيانات المدخلة' : 'Confirmer les données saisies'}
                  </h4>
                  <p className="text-xs text-zinc-400 leading-relaxed">
                    {isAr
                      ? 'تم التحقق من صحة جميع الكميات والأسعار. هل تريد المتابعة إلى اختيار نظام الرسوم؟'
                      : 'Toutes les quantités et prix sont valides. Continuer vers la TVA ?'}
                  </p>
                </div>
              </div>

              <div className="rounded-xl border border-zinc-800 bg-zinc-950/70 p-3.5 text-xs space-y-1.5">
                <div className="flex items-center justify-between text-zinc-300">
                  <span>{isAr ? 'عدد الأسطر:' : 'Lignes :'}</span>
                  <strong className="font-mono-tabular text-white">
                    {reviewValidation.parsedItems.length}
                  </strong>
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
                  onClick={() => setShowContinueConfirm(false)}
                  className="rounded-xl border border-zinc-700 bg-zinc-900 px-4 py-2.5 text-xs font-semibold text-zinc-200 hover:bg-zinc-800 hover:text-white"
                >
                  {isAr ? 'الرجوع للتعديل' : 'Retour pour modifier'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowContinueConfirm(false);
                    setStep('tax');
                  }}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-red-600 px-5 py-2.5 text-xs font-bold text-white hover:bg-red-700"
                >
                  <CheckCircle2 className="h-4 w-4" />
                  <span>{isAr ? 'تأكيد المتابعة' : 'Confirmer & continuer'}</span>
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
                    {isAr ? 'تأكيد إغلاق النافذة' : 'Confirmer la fermeture'}
                  </h4>
                  <p className="text-xs text-zinc-400 leading-relaxed">
                    {isEditMode
                      ? isAr
                        ? 'هل تريد بالتأكيد إغلاق نافذة التعديل؟ قد تفقد التعديلات غير المحفوظة.'
                        : 'Voulez-vous vraiment fermer cette fenêtre ? Les modifications non enregistrées seront perdues.'
                      : isAr
                      ? 'هل تريد بالتأكيد إغلاق نافذة إنشاء الفاتورة؟ قد تفقد التقدم غير المحفوظ.'
                      : 'Voulez-vous vraiment fermer cette fenêtre ? La progression non enregistrée sera perdue.'}
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-end gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={() => setShowCloseConfirm(false)}
                  className="rounded-xl border border-zinc-700 bg-zinc-900 px-4 py-2.5 text-xs font-semibold text-zinc-200 hover:bg-zinc-800 hover:text-white min-h-[40px]"
                >
                  {isAr ? 'إلغاء الإغلاق' : 'Annuler'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowCloseConfirm(false);
                    onClose();
                  }}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-red-600 px-5 py-2.5 text-xs font-bold text-white hover:bg-red-700 min-h-[40px]"
                >
                  <span>{isAr ? 'تأكيد الإغلاق' : 'Confirmer la fermeture'}</span>
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Footer Controls */}
        <div className="shrink-0 flex flex-wrap items-center justify-between gap-2.5 px-4 sm:px-6 py-3.5 border-t border-zinc-800 bg-zinc-950/85">
          <button
            type="button"
            disabled={confirmingSave || loadingPreview}
            onClick={requestClose}
            className="rounded-xl border border-zinc-700 bg-zinc-900 px-4 py-2.5 text-xs sm:text-sm font-semibold text-zinc-200 hover:bg-zinc-800 hover:text-white disabled:opacity-50 min-h-[42px]"
          >
            {isAr ? 'إغلاق' : 'Fermer'}
          </button>

          <div className="flex flex-wrap items-center gap-2.5">
            {isSavedView && savedPaper ? (
              /* SAVED STATE: Close button (plus Desktop Print ONLY, no Download button in preview) */
              <>
                {isDesktopComputer && (() => {
                  const signedPrintUrl = buildAdminPdfUrlForTicket(
                    pdfTicket,
                    `/api/admin/financial-papers/${encodeURIComponent(savedPaper.id)}/pdf`,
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
                        <span>{isAr ? 'طباعة' : 'Imprimer'}</span>
                      </a>
                    );
                  }
                  return (
                    <button
                      type="button"
                      disabled={loadingPreview || printing}
                      onClick={() => void handlePrintSavedPages()}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-700 bg-zinc-900 px-4 py-2.5 text-xs sm:text-sm font-semibold text-white hover:bg-zinc-800 disabled:opacity-50 min-h-[42px]"
                    >
                      <Printer className="h-4 w-4 text-zinc-300" />
                      <span>
                        {printing
                          ? isAr
                            ? 'جاري الفتح...'
                            : 'Ouverture...'
                          : isAr
                          ? 'طباعة'
                          : 'Imprimer'}
                      </span>
                    </button>
                  );
                })()}
              </>
            ) : (
              <>
                {step === 'category' && (
                  <button
                    type="button"
                    onClick={() => {
                      setFormError(null);
                      setStep('kind');
                    }}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-700 bg-zinc-900 px-4 py-2.5 text-xs sm:text-sm font-semibold text-zinc-200 hover:bg-zinc-800 min-h-[42px]"
                  >
                    {isAr ? <ArrowRight className="h-4 w-4" /> : <ArrowLeft className="h-4 w-4" />}
                    <span>{isAr ? 'الرجوع' : 'Retour'}</span>
                  </button>
                )}

                {step === 'types' && (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        setFormError(null);
                        setStep('category');
                      }}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-700 bg-zinc-900 px-4 py-2.5 text-xs sm:text-sm font-semibold text-zinc-200 hover:bg-zinc-800 min-h-[42px]"
                    >
                      {isAr ? <ArrowRight className="h-4 w-4" /> : <ArrowLeft className="h-4 w-4" />}
                      <span>{isAr ? 'الرجوع للفئة' : 'Catégorie'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleConfirmTypes}
                      className="inline-flex items-center gap-2 rounded-xl bg-red-600 px-5 py-2.5 text-xs sm:text-sm font-bold text-white hover:bg-red-700 min-h-[42px]"
                    >
                      <CheckCircle2 className="h-4 w-4" />
                      <span>{isAr ? 'تأكيد الأنواع' : 'Confirmer les types'}</span>
                    </button>
                  </>
                )}

                {step === 'review' && (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        setFormError(null);
                        if (category === 'other') {
                          setStep('category');
                        } else {
                          setTypeSlots(
                            lineDrafts.length > 0
                              ? lineDrafts.map((r) => r.extinguisherTypeId)
                              : ['']
                          );
                          setStep('types');
                        }
                      }}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-700 bg-zinc-900 px-4 py-2.5 text-xs sm:text-sm font-semibold text-zinc-200 hover:bg-zinc-800 min-h-[42px]"
                    >
                      {isAr ? <ArrowRight className="h-4 w-4" /> : <ArrowLeft className="h-4 w-4" />}
                      <span>
                        {category === 'other'
                          ? isAr
                            ? 'الرجوع للفئة'
                            : 'Catégorie'
                          : isAr
                          ? 'تعديل الأنواع'
                          : 'Modifier les types'}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={handleRequestContinueFromReview}
                      className="inline-flex items-center gap-2 rounded-xl bg-red-600 px-5 py-2.5 text-xs sm:text-sm font-bold text-white hover:bg-red-700 min-h-[42px]"
                    >
                      <span>{isAr ? 'متابعة' : 'Continuer'}</span>
                      {isAr ? <ArrowLeft className="h-4 w-4" /> : <ArrowRight className="h-4 w-4" />}
                    </button>
                  </>
                )}

                {step === 'tax' && (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        setFormError(null);
                        setStep('review');
                      }}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-700 bg-zinc-900 px-4 py-2.5 text-xs sm:text-sm font-semibold text-zinc-200 hover:bg-zinc-800 min-h-[42px]"
                    >
                      {isAr ? <ArrowRight className="h-4 w-4" /> : <ArrowLeft className="h-4 w-4" />}
                      <span>{isAr ? 'الرجوع للتعديل' : 'Retour pour modifier'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleContinueFromTax}
                      className="inline-flex items-center gap-2 rounded-xl bg-red-600 px-5 py-2.5 text-xs sm:text-sm font-bold text-white hover:bg-red-700 min-h-[42px]"
                    >
                      <span>{isAr ? 'متابعة' : 'Continuer'}</span>
                      {isAr ? <ArrowLeft className="h-4 w-4" /> : <ArrowRight className="h-4 w-4" />}
                    </button>
                  </>
                )}

                {step === 'details' && (
                  <>
                    <button
                      type="button"
                      disabled={loadingPreview || confirmingSave}
                      onClick={() => {
                        setFormError(null);
                        setStep('tax');
                      }}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-700 bg-zinc-900 px-4 py-2.5 text-xs sm:text-sm font-semibold text-zinc-200 hover:bg-zinc-800 disabled:opacity-50 min-h-[42px]"
                    >
                      {isAr ? <ArrowRight className="h-4 w-4" /> : <ArrowLeft className="h-4 w-4" />}
                      <span>{isAr ? 'الرجوع للرسوم' : 'Retour TVA'}</span>
                    </button>

                    <button
                      type="button"
                      disabled={loadingPreview || confirmingSave}
                      onClick={() => void handlePreviewPdf()}
                      className="inline-flex items-center gap-2 rounded-xl border border-zinc-700 bg-zinc-900 px-4 py-2.5 text-xs sm:text-sm font-bold text-white hover:bg-zinc-800 disabled:opacity-60 min-h-[42px]"
                    >
                      <Eye className="h-4 w-4 text-zinc-300" />
                      <span>
                        {loadingPreview
                          ? isAr
                            ? 'جاري المعاينة...'
                            : 'Aperçu...'
                          : isAr
                          ? 'معاينة'
                          : 'Aperçu'}
                      </span>
                    </button>

                    <button
                      type="button"
                      disabled={loadingPreview || confirmingSave}
                      onClick={() => void handleConfirmAndSave()}
                      className="inline-flex items-center gap-2 rounded-xl bg-red-600 px-5 py-2.5 text-xs sm:text-sm font-bold text-white hover:bg-red-700 disabled:opacity-60 min-h-[42px]"
                    >
                      <CheckCircle2 className="h-4 w-4" />
                      <span>
                        {confirmingSave
                          ? isAr
                            ? 'جاري التأكيد والحفظ...'
                            : 'Enregistrement...'
                          : isAr
                          ? 'تأكيد'
                          : 'Confirmer'}
                      </span>
                    </button>
                  </>
                )}

                {step === 'preview' && (
                  <>
                    <button
                      type="button"
                      disabled={confirmingSave || loadingPreview}
                      onClick={() => {
                        setFormError(null);
                        setStep('details');
                      }}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-700 bg-zinc-900 px-4 py-2.5 text-xs sm:text-sm font-semibold text-zinc-200 hover:bg-zinc-800 disabled:opacity-50 min-h-[42px]"
                    >
                      {isAr ? <ArrowRight className="h-4 w-4" /> : <ArrowLeft className="h-4 w-4" />}
                      <span>{isAr ? 'الرجوع للتعديل' : 'Retour pour modifier'}</span>
                    </button>

                    <button
                      type="button"
                      disabled={confirmingSave || loadingPreview}
                      onClick={() => void handleConfirmAndSave()}
                      className="inline-flex items-center gap-2 rounded-xl bg-red-600 px-5 py-2.5 text-xs sm:text-sm font-bold text-white hover:bg-red-700 disabled:opacity-60 min-h-[42px]"
                    >
                      <CheckCircle2 className="h-4 w-4" />
                      <span>
                        {confirmingSave
                          ? isAr
                            ? 'جاري التأكيد والحفظ...'
                            : 'Enregistrement...'
                          : isAr
                          ? 'تأكيد'
                          : 'Confirmer'}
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
