import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  Calendar,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  PackagePlus,
  Pencil,
  Plus,
  RotateCcw,
  Trash2,
  UserCheck,
  X,
} from 'lucide-react';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Lang } from '../i18n';
import { apiFetch, getSafeErrorMessage } from '../lib/api';
import { resolveSmartInputDir } from '../lib/bidi';
import {
  cleanDebtReceivableText,
  computeDebtReceivableAggregates,
  formatYmdToDmy,
  getAlgeriaTodayYmd,
  parseDebtReceivableQuantity,
  parseOptionalPriceInputToCentimes,
  type DebtReceivableItem,
  type DebtReceivableRecord,
  type DebtReceivableSummary,
  type DebtReceivableType,
} from '../lib/debtReceivable';
import { formatCentimesFr } from '../lib/invoiceMath';
import { OrderedStagePanel } from '../lib/stageMotion';
import { DebtReceivableAmount } from './DebtReceivableAmount';
import { ExpiryDateInput } from './ExpiryDateInput';

const WIZARD_STEP_ORDER = ['items', 'party_date'] as const;
type WizardStep = (typeof WIZARD_STEP_ORDER)[number];

interface EditableProductDraft {
  uid: string;
  name: string;
  qtyInput: string;
  priceInput: string;
}

interface DebtReceivableWizardModalProps {
  lang: Lang;
  entryType: DebtReceivableType;
  initialRecord?: DebtReceivableRecord | null;
  defaultTodayYmd?: string;
  onClose: () => void;
  onSaved: (result: {
    record: DebtReceivableRecord;
    summary?: DebtReceivableSummary;
    changed: boolean;
  }) => void;
}

function makeUid(): string {
  return `dr_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

function normalizeAsciiDigitsInput(raw: string): string {
  return raw
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)));
}

export const DebtReceivableWizardModal: React.FC<DebtReceivableWizardModalProps> = ({
  lang,
  entryType,
  initialRecord = null,
  defaultTodayYmd,
  onClose,
  onSaved,
}) => {
  const isAr = lang === 'ar';
  const isEditMode = Boolean(initialRecord);
  const isDebt = entryType === 'debt';
  const todayYmd = defaultTodayYmd || getAlgeriaTodayYmd();

  const [step, setStep] = useState<WizardStep>('items');
  const [showItemErrors, setShowItemErrors] = useState(false);

  const [itemDrafts, setItemDrafts] = useState<EditableProductDraft[]>(() => {
    if (initialRecord && initialRecord.items.length > 0) {
      return initialRecord.items.map((item) => ({
        uid: item.uid || makeUid(),
        name: item.name,
        qtyInput: String(item.quantity),
        priceInput:
          item.unitPriceCentimes !== null ? formatCentimesFr(item.unitPriceCentimes) : '',
      }));
    }
    return [{ uid: makeUid(), name: '', qtyInput: '1', priceInput: '' }];
  });

  const [partyName, setPartyName] = useState<string>(initialRecord?.party_name ?? '');
  const [entryDate, setEntryDate] = useState<string>(
    initialRecord?.entry_date || todayYmd
  );
  const [dateValid, setDateValid] = useState<boolean>(true);
  const [saving, setSaving] = useState<boolean>(false);
  const [showCloseConfirm, setShowCloseConfirm] = useState<boolean>(false);
  const [formError, _setFormError] = useState<string | null>(null);
  const [formErrorTick, setFormErrorTick] = useState<number>(0);

  const scrollBodyRef = useRef<HTMLDivElement | null>(null);

  const setFormError = useCallback((msg: string | null) => {
    _setFormError(msg);
    if (msg) setFormErrorTick((n) => n + 1);
  }, []);

  useEffect(() => {
    if (!formError) return;
    scrollBodyRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
  }, [formError, formErrorTick]);

  // Item row mutations
  const handleNameChange = (uid: string, val: string) => {
    setFormError(null);
    setItemDrafts((prev) =>
      prev.map((row) => (row.uid === uid ? { ...row, name: val.slice(0, 180) } : row))
    );
  };

  const handleQtyChange = (uid: string, val: string) => {
    setFormError(null);
    const cleaned = normalizeAsciiDigitsInput(val).replace(/[^\d]/g, '').slice(0, 7);
    setItemDrafts((prev) =>
      prev.map((row) => (row.uid === uid ? { ...row, qtyInput: cleaned } : row))
    );
  };

  const handlePriceChange = (uid: string, val: string) => {
    setFormError(null);
    const cleaned = normalizeAsciiDigitsInput(val).replace(/[^\d.,\s]/g, '').slice(0, 18);
    setItemDrafts((prev) =>
      prev.map((row) => (row.uid === uid ? { ...row, priceInput: cleaned } : row))
    );
  };

  const handlePriceBlur = (uid: string) => {
    setItemDrafts((prev) =>
      prev.map((row) => {
        if (row.uid !== uid) return row;
        if (!row.priceInput.trim()) return { ...row, priceInput: '' };
        const parsed = parseOptionalPriceInputToCentimes(row.priceInput);
        if (parsed.ok && parsed.centimes !== null) {
          return { ...row, priceInput: formatCentimesFr(parsed.centimes) };
        }
        return row;
      })
    );
  };

  const handleAddRow = () => {
    setFormError(null);
    setShowItemErrors(false);
    setItemDrafts((prev) => [
      ...prev,
      { uid: makeUid(), name: '', qtyInput: '1', priceInput: '' },
    ]);
  };

  const handleMoveRow = (idx: number, dir: -1 | 1) => {
    const target = idx + dir;
    setItemDrafts((prev) => {
      if (target < 0 || target >= prev.length) return prev;
      const copy = [...prev];
      const [moved] = copy.splice(idx, 1);
      copy.splice(target, 0, moved);
      return copy;
    });
  };

  const handleRemoveRow = (uid: string) => {
    setFormError(null);
    setItemDrafts((prev) => {
      if (prev.length <= 1) {
        return [{ uid: makeUid(), name: '', qtyInput: '1', priceInput: '' }];
      }
      return prev.filter((row) => row.uid !== uid);
    });
  };

  // Validate all item rows + live aggregates
  const itemsValidation = useMemo(() => {
    const rowErrors: Record<string, { name?: string; qty?: string; price?: string }> = {};
    const parsedItems: DebtReceivableItem[] = [];
    let isValid = itemDrafts.length > 0;

    for (const row of itemDrafts) {
      const err: { name?: string; qty?: string; price?: string } = {};
      const cleanName = cleanDebtReceivableText(row.name);
      if (cleanName.length < 2) {
        err.name = isAr
          ? 'يرجى كتابة اسم المنتج (حرفان على الأقل)'
          : 'Nom du produit requis (2 car. min.)';
        isValid = false;
      }

      const qty = parseDebtReceivableQuantity(row.qtyInput);
      if (qty === null) {
        err.qty = isAr ? 'كمية صحيحة (≥ 1)' : 'Qté valide (≥ 1)';
        isValid = false;
      }

      const priceRes = parseOptionalPriceInputToCentimes(row.priceInput);
      if (!priceRes.ok) {
        err.price = isAr
          ? 'سعر موجب أو اتركه فارغاً'
          : 'Prix positif ou vide';
        isValid = false;
      }

      if (Object.keys(err).length > 0) {
        rowErrors[row.uid] = err;
      }

      if (cleanName.length >= 2 && qty !== null && priceRes.ok) {
        const unitPriceCentimes = priceRes.centimes;
        const lineTotalCentimes = unitPriceCentimes !== null ? unitPriceCentimes * qty : null;
        parsedItems.push({
          uid: row.uid,
          name: cleanName,
          quantity: qty,
          unitPriceCentimes,
          lineTotalCentimes,
        });
      }
    }

    const validAggSource: DebtReceivableItem[] = [];
    for (const row of itemDrafts) {
      const qty = parseDebtReceivableQuantity(row.qtyInput);
      const priceRes = parseOptionalPriceInputToCentimes(row.priceInput);
      if (qty !== null && priceRes.ok) {
        const unitPriceCentimes = priceRes.centimes;
        validAggSource.push({
          uid: row.uid,
          name: cleanDebtReceivableText(row.name) || '—',
          quantity: qty,
          unitPriceCentimes,
          lineTotalCentimes: unitPriceCentimes !== null ? unitPriceCentimes * qty : null,
        });
      }
    }

    return {
      isValid,
      rowErrors,
      parsedItems,
      liveAgg: computeDebtReceivableAggregates(validAggSource),
    };
  }, [itemDrafts, isAr]);

  // Deep dirty detection for edit mode:
  // Opening Edit and exiting/saving with zero actual changes must NEVER trigger "معدّلة".
  const hasEditChanges = useMemo(() => {
    if (!isEditMode || !initialRecord) return false;

    const cleanParty = cleanDebtReceivableText(partyName);
    const prevParty = cleanDebtReceivableText(initialRecord.party_name);
    if (cleanParty !== prevParty) return true;

    if (entryDate.trim() !== String(initialRecord.entry_date || '').trim()) {
      return true;
    }

    if (!itemsValidation.isValid) return true;

    const prevItems = initialRecord.items || [];
    const nextItems = itemsValidation.parsedItems;
    if (prevItems.length !== nextItems.length) return true;

    for (let i = 0; i < nextItems.length; i += 1) {
      const prevItem = prevItems[i];
      const nextItem = nextItems[i];
      if (!prevItem || !nextItem) return true;
      if (cleanDebtReceivableText(prevItem.name) !== nextItem.name) return true;
      if (Number(prevItem.quantity) !== Number(nextItem.quantity)) return true;
      if ((prevItem.unitPriceCentimes ?? null) !== (nextItem.unitPriceCentimes ?? null)) {
        return true;
      }
    }

    return false;
  }, [isEditMode, initialRecord, partyName, entryDate, itemsValidation]);

  const hasAnyDraftInput = useMemo(() => {
    if (isEditMode) return hasEditChanges;
    if (cleanDebtReceivableText(partyName).length > 0) return true;
    if (entryDate.trim() !== todayYmd) return true;
    return itemDrafts.some(
      (r) =>
        cleanDebtReceivableText(r.name).length > 0 ||
        r.priceInput.trim().length > 0 ||
        (r.qtyInput.trim() !== '' && r.qtyInput.trim() !== '1')
    );
  }, [isEditMode, hasEditChanges, partyName, entryDate, todayYmd, itemDrafts]);

  const requestClose = useCallback(() => {
    if (saving) return;
    if (isEditMode && !hasEditChanges) {
      onClose();
      return;
    }
    if (!hasAnyDraftInput) {
      onClose();
      return;
    }
    setShowCloseConfirm(true);
  }, [saving, isEditMode, hasEditChanges, hasAnyDraftInput, onClose]);

  const handleConfirmItemsStep = () => {
    setFormError(null);
    setShowItemErrors(true);
    if (!itemsValidation.isValid || itemsValidation.parsedItems.length === 0) {
      setFormError(
        isAr
          ? 'يرجى كتابة اسم كل منتج وكمية صحيحة (≥ 1)، مع إدخال سعر موجب أو ترك خانة السعر فارغة.'
          : 'Veuillez renseigner chaque produit et une quantité valide (≥ 1). Le prix peut rester vide.'
      );
      return;
    }
    setStep('party_date');
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setFormError(null);
    setShowItemErrors(true);

    if (!itemsValidation.isValid || itemsValidation.parsedItems.length === 0) {
      setStep('items');
      setFormError(
        isAr
          ? 'يرجى مراجعة بيانات المنتجات والكميات قبل الحفظ.'
          : 'Veuillez vérifier les produits et quantités avant d’enregistrer.'
      );
      return;
    }

    const cleanParty = cleanDebtReceivableText(partyName);
    if (cleanParty.length < 2) {
      setFormError(
        isDebt
          ? isAr
            ? 'يرجى كتابة اسم المورّد الذي باع لكم بالدين (حرفان على الأقل).'
            : 'Veuillez saisir le nom du fournisseur.'
          : isAr
          ? 'يرجى كتابة اسم الآخذ للسلعة بالدين منكم (حرفان على الأقل).'
          : 'Veuillez saisir le nom du débiteur / client.'
      );
      return;
    }

    if (!dateValid || !/^\d{4}-\d{2}-\d{2}$/.test(entryDate.trim())) {
      setFormError(
        isAr
          ? 'يرجى إدخال تاريخ صحيح للعملية.'
          : 'Veuillez saisir une date valide pour l’opération.'
      );
      return;
    }

    // If editing and literally nothing changed, close cleanly without triggering an edit
    if (isEditMode && initialRecord && !hasEditChanges) {
      onSaved({ record: initialRecord, changed: false });
      return;
    }

    setSaving(true);
    try {
      const payload = {
        entryType,
        partyName: cleanParty,
        entryDate: entryDate.trim(),
        items: itemsValidation.parsedItems.map((item) => ({
          uid: item.uid,
          name: item.name,
          quantity: item.quantity,
          unitPriceCentimes: item.unitPriceCentimes,
        })),
      };

      if (isEditMode && initialRecord) {
        const res = await apiFetch<{
          record: DebtReceivableRecord;
          summary?: DebtReceivableSummary;
          changed?: boolean;
        }>(`/api/admin/debts-receivables/${encodeURIComponent(initialRecord.id)}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        onSaved({
          record: res.record,
          summary: res.summary,
          changed: res.changed !== false,
        });
      } else {
        const res = await apiFetch<{
          record: DebtReceivableRecord;
          summary?: DebtReceivableSummary;
        }>('/api/admin/debts-receivables', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        onSaved({
          record: res.record,
          summary: res.summary,
          changed: true,
        });
      }
    } catch (err) {
      setFormError(
        getSafeErrorMessage(
          err,
          lang,
          isEditMode ? 'تعذر حفظ التعديلات.' : 'تعذر تسجيل العملية.',
          isEditMode
            ? 'Impossible d’enregistrer les modifications.'
            : 'Impossible d’enregistrer l’opération.'
        )
      );
    } finally {
      setSaving(false);
    }
  };

  const titleText = isEditMode
    ? isDebt
      ? isAr
        ? 'تعديل دين'
        : 'Modifier la dette'
      : isAr
      ? 'تعديل مستحقات'
      : 'Modifier la créance'
    : isDebt
    ? isAr
      ? 'تسجيل دين جديد'
      : 'Nouvelle dette'
    : isAr
    ? 'تسجيل مستحقات جديدة'
    : 'Nouvelle créance';

  const partyFieldLabel = isDebt
    ? isAr
      ? 'اسم المورّد'
      : 'Nom du fournisseur'
    : isAr
    ? 'اسم الآخذ للسلعة'
    : 'Nom du client';

  return (
    <div
      className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-3 sm:p-5 overflow-y-auto"
      onClick={requestClose}
    >
      <div
        className={`w-full max-w-3xl rounded-2xl border bg-[#121216] shadow-2xl overflow-hidden flex flex-col max-h-[92vh] ${
          isDebt ? 'border-red-600/35' : 'border-emerald-600/35'
        }`}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Modal Header */}
        <div className="px-5 py-4 border-b border-zinc-800 flex items-center justify-between gap-3 shrink-0 bg-zinc-950/70">
          <div className="flex items-center gap-3 min-w-0">
            <div
              className={`h-10 w-10 rounded-xl flex items-center justify-center shrink-0 border ${
                isDebt
                  ? 'bg-red-600/15 border-red-600/40 text-red-400'
                  : 'bg-emerald-600/15 border-emerald-600/40 text-emerald-400'
              }`}
            >
              {isEditMode ? (
                <Pencil className="h-5 w-5" />
              ) : isDebt ? (
                <ArrowUpRight className="h-5 w-5" />
              ) : (
                <ArrowDownLeft className="h-5 w-5" />
              )}
            </div>
            <div className="min-w-0">
              <h2 className="font-display text-base sm:text-lg font-bold text-white truncate">
                {titleText}
              </h2>
            </div>
          </div>

          <button
            type="button"
            onClick={requestClose}
            aria-label={isAr ? 'إغلاق' : 'Fermer'}
            className="h-9 w-9 rounded-xl border border-zinc-800 bg-zinc-950 flex items-center justify-center text-zinc-400 hover:text-white hover:border-zinc-700 transition-colors shrink-0"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* 2-Step Segmented Navigation */}
        <div className="px-5 py-2.5 border-b border-zinc-800/80 bg-zinc-950/40 flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setFormError(null);
                setStep('items');
              }}
              className={`inline-flex items-center gap-2 rounded-xl px-3.5 py-1.5 text-xs font-bold transition-colors ${
                step === 'items'
                  ? isDebt
                    ? 'bg-red-600 text-white'
                    : 'bg-emerald-600 text-white'
                  : 'border border-zinc-800 bg-zinc-950 text-zinc-300 hover:text-white'
              }`}
            >
              <PackagePlus className="h-3.5 w-3.5" />
              <span>{isAr ? '1. المنتجات' : '1. Produits'}</span>
            </button>

            <button
              type="button"
              onClick={() => {
                if (step === 'items') {
                  handleConfirmItemsStep();
                }
              }}
              className={`inline-flex items-center gap-2 rounded-xl px-3.5 py-1.5 text-xs font-bold transition-colors ${
                step === 'party_date'
                  ? isDebt
                    ? 'bg-red-600 text-white'
                    : 'bg-emerald-600 text-white'
                  : 'border border-zinc-800 bg-zinc-950 text-zinc-300 hover:text-white'
              }`}
            >
              <UserCheck className="h-3.5 w-3.5" />
              <span>
                {isAr
                  ? isDebt
                    ? '2. المورّد والتاريخ'
                    : '2. الآخذ والتاريخ'
                  : '2. Tiers & Date'}
              </span>
            </button>
          </div>

          <div className="text-xs text-zinc-400 font-mono-tabular">
            {isAr
              ? `${itemsValidation.liveAgg.itemsCount} منتج · ${itemsValidation.liveAgg.totalQuantity} قطعة`
              : `${itemsValidation.liveAgg.itemsCount} art. · ${itemsValidation.liveAgg.totalQuantity} u.`}
          </div>
        </div>

        {/* Scrollable Content */}
        <div ref={scrollBodyRef} className="p-5 overflow-y-auto space-y-4 flex-1">
          {formError && (
            <div className="rounded-xl border border-red-600/45 bg-red-600/10 px-4 py-3 text-xs sm:text-sm text-red-200 flex items-start gap-2.5">
              <AlertTriangle className="h-4 w-4 text-red-400 shrink-0 mt-0.5" />
              <span>{formError}</span>
            </div>
          )}

          <OrderedStagePanel
            stageKey={step}
            order={WIZARD_STEP_ORDER}
            axis="horizontal"
          >
            {step === 'items' ? (
              <div className="space-y-4">
                {/* Product Rows */}
                <div className="space-y-3">
                  {itemDrafts.map((row, idx) => {
                    const rowErr = showItemErrors ? itemsValidation.rowErrors[row.uid] : undefined;
                    const parsedQty = parseDebtReceivableQuantity(row.qtyInput);
                    const parsedPrice = parseOptionalPriceInputToCentimes(row.priceInput);
                    const rowTotalCentimes =
                      parsedQty !== null && parsedPrice.ok && parsedPrice.centimes !== null
                        ? parsedQty * parsedPrice.centimes
                        : null;

                    return (
                      <div
                        key={row.uid}
                        className={`rounded-xl border p-3.5 bg-zinc-950/75 space-y-3 transition-colors ${
                          rowErr ? 'border-red-500/60' : 'border-zinc-800'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-bold text-zinc-300 font-mono-tabular">
                            {isAr ? `المنتج #${idx + 1}` : `Produit #${idx + 1}`}
                          </span>

                          <div className="flex items-center gap-1.5">
                            {itemDrafts.length > 1 && (
                              <>
                                <button
                                  type="button"
                                  disabled={idx === 0}
                                  onClick={() => handleMoveRow(idx, -1)}
                                  aria-label={isAr ? 'تحريك للأعلى' : 'Monter'}
                                  className="h-7 w-7 rounded-lg border border-zinc-800 bg-[#121216] flex items-center justify-center text-zinc-400 hover:text-white disabled:opacity-35 transition-colors"
                                >
                                  <ChevronUp className="h-3.5 w-3.5" />
                                </button>
                                <button
                                  type="button"
                                  disabled={idx === itemDrafts.length - 1}
                                  onClick={() => handleMoveRow(idx, 1)}
                                  aria-label={isAr ? 'تحريك للأسفل' : 'Descendre'}
                                  className="h-7 w-7 rounded-lg border border-zinc-800 bg-[#121216] flex items-center justify-center text-zinc-400 hover:text-white disabled:opacity-35 transition-colors"
                                >
                                  <ChevronDown className="h-3.5 w-3.5" />
                                </button>
                              </>
                            )}

                            <button
                              type="button"
                              onClick={() => handleRemoveRow(row.uid)}
                              aria-label={isAr ? 'حذف المنتج' : 'Supprimer'}
                              className="h-7 px-2 rounded-lg border border-zinc-800 bg-[#121216] inline-flex items-center gap-1 text-[11px] font-semibold text-red-400 hover:border-red-600/50 hover:bg-red-600/10 transition-colors"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                              <span className="hidden sm:inline">
                                {itemDrafts.length > 1
                                  ? isAr
                                    ? 'حذف'
                                    : 'Retirer'
                                  : isAr
                                  ? 'مسح'
                                  : 'Vider'}
                              </span>
                            </button>
                          </div>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
                          {/* Product Name */}
                          <div className="sm:col-span-6 space-y-1">
                            <label className="block text-xs font-semibold text-zinc-300">
                              {isAr ? 'اسم المنتج *' : 'Nom du produit *'}
                            </label>
                            <input
                              type="text"
                              dir={resolveSmartInputDir(row.name, lang)}
                              value={row.name}
                              onChange={(e) => handleNameChange(row.uid, e.target.value)}
                              className={`w-full h-10 rounded-xl border bg-[#121216] px-3 text-sm text-white focus:outline-none ${
                                rowErr?.name
                                  ? 'border-red-500 focus:border-red-500'
                                  : 'border-zinc-800 focus:border-red-600'
                              }`}
                            />
                            {rowErr?.name && (
                              <p className="text-[11px] text-red-400">{rowErr.name}</p>
                            )}
                          </div>

                          {/* Quantity */}
                          <div className="sm:col-span-2 space-y-1">
                            <label className="block text-xs font-semibold text-zinc-300">
                              {isAr ? 'الكمية *' : 'Quantité *'}
                            </label>
                            <input
                              type="text"
                              inputMode="numeric"
                              dir="ltr"
                              value={row.qtyInput}
                              onChange={(e) => handleQtyChange(row.uid, e.target.value)}
                              className={`w-full h-10 rounded-xl border bg-[#121216] px-3 text-sm font-mono-tabular text-white text-center focus:outline-none ${
                                rowErr?.qty
                                  ? 'border-red-500 focus:border-red-500'
                                  : 'border-zinc-800 focus:border-red-600'
                              }`}
                            />
                            {rowErr?.qty && (
                              <p className="text-[11px] text-red-400">{rowErr.qty}</p>
                            )}
                          </div>

                          {/* Optional Unit Price */}
                          <div className="sm:col-span-4 space-y-1">
                            <label className="block text-xs font-semibold text-zinc-300">
                              {isAr ? 'سعر الوحدة' : 'Prix unitaire'}
                            </label>
                            <input
                              type="text"
                              inputMode="decimal"
                              dir="ltr"
                              value={row.priceInput}
                              onChange={(e) => handlePriceChange(row.uid, e.target.value)}
                              onBlur={() => handlePriceBlur(row.uid)}
                              className={`w-full h-10 rounded-xl border bg-[#121216] px-3 text-sm font-mono-tabular text-white text-left focus:outline-none ${
                                rowErr?.price
                                  ? 'border-red-500 focus:border-red-500'
                                  : 'border-zinc-800 focus:border-red-600'
                              }`}
                            />
                            {rowErr?.price ? (
                              <p className="text-[11px] text-red-400">{rowErr.price}</p>
                            ) : rowTotalCentimes !== null ? (
                              <p className="text-[11px] text-emerald-400 flex flex-wrap items-center gap-1.5">
                                <span>{isAr ? 'المجموع:' : 'Total :'}</span>
                                <bdi
                                  dir="ltr"
                                  className="bidi-ltr-isolate font-mono-tabular font-semibold whitespace-nowrap"
                                >
                                  {formatCentimesFr(rowTotalCentimes)} DZD
                                </bdi>
                              </p>
                            ) : null}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                  <button
                    type="button"
                    onClick={handleAddRow}
                    className="inline-flex items-center gap-2 rounded-xl border border-zinc-700 bg-zinc-950 px-4 py-2.5 text-xs font-bold text-white hover:border-red-600/60 hover:bg-zinc-900 transition-colors min-h-[40px]"
                  >
                    <Plus className="h-4 w-4 text-red-400" />
                    <span>{isAr ? 'إضافة منتج آخر' : 'Ajouter un produit'}</span>
                  </button>

                  <div className="text-xs text-zinc-300 flex flex-wrap items-center gap-1.5">
                    <span>{isAr ? 'الإجمالي المسعّر:' : 'Total chiffré :'}</span>
                    <DebtReceivableAmount
                      knownTotalCentimes={itemsValidation.liveAgg.knownTotalCentimes}
                      unpricedItemsCount={itemsValidation.liveAgg.unpricedItemsCount}
                      itemsCount={itemsValidation.liveAgg.itemsCount}
                      lang={lang}
                      className="font-bold text-emerald-400"
                    />
                  </div>
                </div>
              </div>
            ) : (
              <form id="debt-receivable-step2-form" onSubmit={handleSubmit} className="space-y-5">
                {/* Summary Strip of Entered Products */}
                <div className="rounded-xl border border-zinc-800 bg-zinc-950/65 p-3.5 flex flex-wrap items-center justify-between gap-3">
                  <div className="space-y-1">
                    <div className="text-xs font-bold text-white">
                      {isAr
                        ? `تم تأكيد ${itemsValidation.parsedItems.length} منتجاً (${itemsValidation.liveAgg.totalQuantity} قطعة)`
                        : `${itemsValidation.parsedItems.length} produits validés (${itemsValidation.liveAgg.totalQuantity} u.)`}
                    </div>
                    <DebtReceivableAmount
                      knownTotalCentimes={itemsValidation.liveAgg.knownTotalCentimes}
                      unpricedItemsCount={itemsValidation.liveAgg.unpricedItemsCount}
                      itemsCount={itemsValidation.liveAgg.itemsCount}
                      lang={lang}
                      className="text-xs font-bold text-emerald-400"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => setStep('items')}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-800 bg-[#121216] px-3 py-1.5 text-xs font-semibold text-zinc-300 hover:text-white hover:border-zinc-700 transition-colors"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                    <span>{isAr ? 'تعديل المنتجات' : 'Modifier les produits'}</span>
                  </button>
                </div>

                {/* Party Name */}
                <div className="space-y-2">
                  <label
                    htmlFor="dr-party-name"
                    className="block text-sm font-bold text-zinc-200"
                  >
                    {partyFieldLabel} *
                  </label>
                  <input
                    id="dr-party-name"
                    type="text"
                    autoFocus
                    dir={resolveSmartInputDir(partyName, lang)}
                    value={partyName}
                    onChange={(e) => {
                      setFormError(null);
                      setPartyName(e.target.value.slice(0, 160));
                    }}
                    className="w-full h-11 rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 text-sm text-white focus:border-red-600 focus:outline-none"
                  />
                </div>

                {/* Date (Default Today in Algeria, Manually Editable) */}
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label
                      htmlFor="dr-entry-date"
                      className="inline-flex items-center gap-2 text-sm font-bold text-zinc-200"
                    >
                      <Calendar className="h-4 w-4 text-zinc-400" />
                      <span>{isAr ? 'تاريخ العملية' : 'Date de l’opération'}</span>
                    </label>
                    {entryDate !== todayYmd && (
                      <button
                        type="button"
                        onClick={() => {
                          setFormError(null);
                          setEntryDate(todayYmd);
                        }}
                        className="inline-flex items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1 text-[11px] font-semibold text-zinc-300 hover:text-white transition-colors"
                      >
                        <RotateCcw className="h-3 w-3" />
                        <span>
                          {isAr
                            ? `إرجاع لتاريخ اليوم (${formatYmdToDmy(todayYmd)})`
                            : `Aujourd’hui (${formatYmdToDmy(todayYmd)})`}
                        </span>
                      </button>
                    )}
                  </div>

                  <ExpiryDateInput
                    id="dr-entry-date"
                    lang={lang}
                    value={entryDate}
                    onChange={(iso) => {
                      setFormError(null);
                      setEntryDate(iso);
                    }}
                    onValidationChange={(state) => setDateValid(state.isValid)}
                    required
                    dateKind="operation"
                    hidePlaceholder
                    ariaLabel={isAr ? 'تاريخ العملية' : 'Date de l’opération'}
                  />
                </div>
              </form>
            )}
          </OrderedStagePanel>
        </div>

        {/* Footer Actions */}
        <div className="px-5 py-4 border-t border-zinc-800 bg-zinc-950/70 flex flex-wrap items-center justify-between gap-3 shrink-0">
          {step === 'items' ? (
            <>
              <button
                type="button"
                onClick={requestClose}
                className="inline-flex items-center gap-2 rounded-xl border border-zinc-800 bg-[#121216] px-4 py-2.5 text-xs sm:text-sm font-semibold text-zinc-300 hover:text-white transition-colors min-h-[42px]"
              >
                <span>{isAr ? 'إلغاء' : 'Annuler'}</span>
              </button>

              <button
                type="button"
                onClick={handleConfirmItemsStep}
                className={`inline-flex items-center gap-2 rounded-xl px-6 py-2.5 text-xs sm:text-sm font-bold text-white transition-colors min-h-[42px] shadow-lg ${
                  isDebt
                    ? 'bg-red-600 hover:bg-red-700 shadow-red-950/35'
                    : 'bg-emerald-600 hover:bg-emerald-700 shadow-emerald-950/35'
                }`}
              >
                <Check className="h-4 w-4" />
                <span>{isAr ? 'تأكيد' : 'Confirmer'}</span>
                {isAr ? <ArrowLeft className="h-4 w-4" /> : <ArrowRight className="h-4 w-4" />}
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={() => {
                  setFormError(null);
                  setStep('items');
                }}
                disabled={saving}
                className="inline-flex items-center gap-2 rounded-xl border border-zinc-800 bg-[#121216] px-4 py-2.5 text-xs sm:text-sm font-semibold text-zinc-300 hover:text-white disabled:opacity-50 transition-colors min-h-[42px]"
              >
                {isAr ? <ArrowRight className="h-4 w-4" /> : <ArrowLeft className="h-4 w-4" />}
                <span>{isAr ? 'رجوع للمنتجات' : 'Retour'}</span>
              </button>

              <button
                type="submit"
                form="debt-receivable-step2-form"
                disabled={saving}
                className={`inline-flex items-center gap-2 rounded-xl px-6 py-2.5 text-xs sm:text-sm font-bold text-white disabled:opacity-50 transition-colors min-h-[42px] shadow-lg ${
                  isDebt
                    ? 'bg-red-600 hover:bg-red-700 shadow-red-950/35'
                    : 'bg-emerald-600 hover:bg-emerald-700 shadow-emerald-950/35'
                }`}
              >
                <CheckCircle2 className="h-4 w-4" />
                <span>
                  {saving
                    ? isAr
                      ? 'جاري الحفظ...'
                      : 'Enregistrement...'
                    : isEditMode
                    ? isAr
                      ? 'حفظ التعديلات'
                      : 'Enregistrer les modifications'
                    : isAr
                    ? 'تأكيد وحفظ العملية'
                    : 'Confirmer et enregistrer'}
                </span>
              </button>
            </>
          )}
        </div>
      </div>

      {/* Unsaved Draft Close Confirmation */}
      {showCloseConfirm && (
        <div
          className="fixed inset-0 z-60 bg-black/80 flex items-center justify-center p-4"
          onClick={() => setShowCloseConfirm(false)}
        >
          <div
            className="w-full max-w-md rounded-2xl border border-zinc-700 bg-[#121216] p-5 space-y-4 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start gap-3">
              <AlertTriangle className="h-5 w-5 text-amber-400 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <h3 className="text-sm sm:text-base font-bold text-white">
                  {isEditMode
                    ? isAr
                      ? 'إغلاق بدون حفظ التعديلات؟'
                      : 'Fermer sans enregistrer ?'
                    : isAr
                    ? 'إغلاق بدون حفظ العملية؟'
                    : 'Fermer sans enregistrer ?'}
                </h3>
                <p className="text-xs text-zinc-400 leading-relaxed">
                  {isEditMode
                    ? isAr
                      ? 'لديك تغييرات غير محفوظة. إذا أغلقت الآن فلن يتم تعديل العملية.'
                      : 'Vous avez des modifications non enregistrées.'
                    : isAr
                    ? 'لم يتم حفظ هذه العملية بعد. هل تريد المتابعة والإغلاق؟'
                    : 'Cette opération n’a pas encore été enregistrée.'}
                </p>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowCloseConfirm(false)}
                className="rounded-xl border border-zinc-800 bg-zinc-950 px-4 py-2 text-xs font-semibold text-zinc-200 hover:text-white transition-colors"
              >
                {isAr ? 'مواصلة العمل' : 'Continuer'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowCloseConfirm(false);
                  onClose();
                }}
                className="rounded-xl bg-red-600 px-4 py-2 text-xs font-bold text-white hover:bg-red-700 transition-colors"
              >
                {isAr ? 'إغلاق وتجاهل' : 'Fermer'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
