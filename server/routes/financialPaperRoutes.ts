import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { Router } from 'express';
import {
  buildPaginationMeta,
  getTimestampParts,
  isValidIsoDateString,
  parsePaginationParams,
} from '../auth.ts';
import { db, getFinancialPaperPdfFilePath, INVOICES_DIR } from '../db.ts';
import {
  buildFinancialPaperDisplayFilename,
  generateInvoicePdf,
  renderPdfBufferToPngDataUrls,
} from '../invoicePdf.ts';
import { broadcastToAdmins } from '../realtime.ts';
import {
  computeInvoiceTotals,
  isFrenchOnlyDesignationText,
  parsePriceInputToCentimes,
  parseQuantityInt,
  parseTvaRateInput,
  type FinancialPaperCategory,
  type FinancialPaperDocumentKind,
  type InvoiceExtinguisherType,
  type InvoiceLineItem,
  type InvoiceTaxMode,
} from '../../src/lib/invoiceMath.ts';
import { loadStampSignatureBuffer } from './invoiceRoutes.ts';

export const adminFinancialPaperRoutes = Router();

interface FinancialPaperDbRow {
  id: string;
  document_kind: FinancialPaperDocumentKind;
  category: FinancialPaperCategory;
  invoice_number: string | null;
  tax_mode: InvoiceTaxMode;
  tva_rate: number;
  items_json: string;
  montant_ht_centimes: number;
  tva_centimes: number;
  total_ttc_centimes: number;
  amount_words_fr: string;
  has_date: number;
  invoice_date: string;
  company_name: string;
  company_address: string;
  pdf_display_filename: string | null;
  pdf_storage_filename: string | null;
  pdf_size_bytes: number | null;
  created_by_user_id: string | null;
  created_by_name: string | null;
  is_edited?: number;
  created_at: string;
  updated_at: string;
}

function formatYmdToDmy(ymd: string): string {
  const clean = String(ymd || '').trim();
  if (!clean) return '';
  const [y, m, d] = clean.slice(0, 10).split('-');
  if (!y || !m || !d) return clean;
  return `${d}/${m}/${y}`;
}

function cleanSingleLineText(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/[\x00-\x1f\x7f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseFinancialPaperItemsJson(raw: string | null | undefined): InvoiceLineItem[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((x) => x && typeof x === 'object')
      .map((entry, idx) => ({
        extinguisherTypeId: String((entry as { extinguisherTypeId?: unknown }).extinguisherTypeId || ''),
        typeName: String((entry as { typeName?: unknown }).typeName || ''),
        quantity: Number((entry as { quantity?: unknown }).quantity || 0),
        unitPriceCentimes: Number((entry as { unitPriceCentimes?: unknown }).unitPriceCentimes || 0),
        lineTotalCentimes: Number((entry as { lineTotalCentimes?: unknown }).lineTotalCentimes || 0),
        refNum: idx + 1,
      }))
      .filter((x) => x.typeName && x.quantity > 0 && x.unitPriceCentimes > 0);
  } catch {
    return [];
  }
}

export function serializeFinancialPaperRow(row: FinancialPaperDbRow) {
  const isProforma = row.document_kind === 'proforma';
  const items = parseFinancialPaperItemsJson(row.items_json);
  const hasDate =
    row.has_date !== 0 &&
    Boolean(row.invoice_date && row.invoice_date.trim());
  const normalizedDate = hasDate ? row.invoice_date.trim() : '';
  const invoiceNumber = isProforma ? '' : String(row.invoice_number || '').trim();

  return {
    id: row.id,
    document_kind: row.document_kind,
    category: row.category,
    invoice_number: invoiceNumber,
    tax_mode: row.tax_mode,
    tva_rate: Number(row.tva_rate ?? 0),
    items,
    montant_ht_centimes: Number(row.montant_ht_centimes ?? 0),
    tva_centimes: Number(row.tva_centimes ?? 0),
    total_ttc_centimes: Number(row.total_ttc_centimes ?? 0),
    amount_words_fr: row.amount_words_fr,
    has_date: hasDate,
    invoice_date: normalizedDate,
    invoice_date_dmy: normalizedDate ? formatYmdToDmy(normalizedDate) : '',
    company_name: row.company_name,
    company_address: row.company_address,
    pdf_display_filename:
      row.pdf_display_filename ||
      buildFinancialPaperDisplayFilename(row.document_kind, invoiceNumber, row.company_name),
    pdf_size_bytes: row.pdf_size_bytes ?? null,
    created_by_name: row.created_by_name ?? null,
    is_edited: Number(row.is_edited ?? 0) === 1,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function hasFinancialPaperContentChanged(
  existingRow: FinancialPaperDbRow,
  validated: {
    documentKind: FinancialPaperDocumentKind;
    category: FinancialPaperCategory;
    taxMode: InvoiceTaxMode;
    tvaRate: number;
    items: InvoiceLineItem[];
    hasDate: boolean;
    invoiceDate: string;
    invoiceNumber: string;
    companyName: string;
    companyAddress: string;
  }
): boolean {
  if (existingRow.document_kind !== validated.documentKind) return true;
  if (existingRow.category !== validated.category) return true;
  if (existingRow.tax_mode !== validated.taxMode) return true;

  const prevTva = existingRow.tax_mode === 'ht' ? 0 : Number(existingRow.tva_rate ?? 0);
  const nextTva = validated.taxMode === 'ht' ? 0 : Number(validated.tvaRate ?? 0);
  if (Math.abs(prevTva - nextTva) > 1e-6) return true;

  const prevNumber =
    existingRow.document_kind === 'proforma'
      ? ''
      : String(existingRow.invoice_number || '').trim();
  const nextNumber =
    validated.documentKind === 'proforma' ? '' : validated.invoiceNumber.trim();
  if (prevNumber !== nextNumber) return true;

  const prevHasDate =
    existingRow.has_date !== 0 &&
    Boolean(existingRow.invoice_date && existingRow.invoice_date.trim());
  const prevDate = prevHasDate ? existingRow.invoice_date.trim() : '';
  if (prevHasDate !== validated.hasDate || prevDate !== validated.invoiceDate) {
    return true;
  }

  if (cleanSingleLineText(existingRow.company_name) !== validated.companyName) return true;
  if (cleanSingleLineText(existingRow.company_address) !== validated.companyAddress) return true;

  const prevItems = parseFinancialPaperItemsJson(existingRow.items_json);
  if (prevItems.length !== validated.items.length) return true;
  for (let i = 0; i < validated.items.length; i += 1) {
    const prevItem = prevItems[i];
    const nextItem = validated.items[i];
    if (!prevItem || !nextItem) return true;
    if (
      validated.category !== 'other' &&
      prevItem.extinguisherTypeId !== nextItem.extinguisherTypeId
    ) {
      return true;
    }
    if (cleanSingleLineText(prevItem.typeName) !== cleanSingleLineText(nextItem.typeName)) {
      return true;
    }
    if (Number(prevItem.quantity) !== Number(nextItem.quantity)) return true;
    if (Number(prevItem.unitPriceCentimes) !== Number(nextItem.unitPriceCentimes)) return true;
  }

  return false;
}

function validateAndComputeFinancialPaperPayload(
  body: unknown,
  options?: { defaultYear?: string }
):
  | {
      ok: true;
      documentKind: FinancialPaperDocumentKind;
      category: FinancialPaperCategory;
      taxMode: InvoiceTaxMode;
      tvaRate: number;
      items: InvoiceLineItem[];
      montantHtCentimes: number;
      tvaCentimes: number;
      totalTtcCentimes: number;
      amountWordsFr: string;
      hasDate: boolean;
      invoiceDate: string;
      invoiceDateDmy: string;
      invoiceNumber: string;
      companyName: string;
      companyAddress: string;
    }
  | { ok: false; error: string; messageAr: string; messageFr: string } {
  const data = (body && typeof body === 'object' ? body : {}) as {
    documentKind?: unknown;
    category?: unknown;
    taxMode?: unknown;
    tvaRate?: unknown;
    items?: unknown;
    dateMode?: unknown;
    invoiceDate?: unknown;
    invoiceNumberSeq?: unknown;
    companyName?: unknown;
    companyAddress?: unknown;
  };

  const documentKind: FinancialPaperDocumentKind | null =
    data.documentKind === 'invoice'
      ? 'invoice'
      : data.documentKind === 'proforma'
      ? 'proforma'
      : null;
  if (!documentKind) {
    return {
      ok: false,
      error: 'INVALID_DOCUMENT_KIND',
      messageAr: 'يرجى اختيار نوع الوثيقة (فاتورة أو فاتورة أولية Facture Proforma).',
      messageFr: 'Veuillez choisir le type de document (Facture ou Facture Proforma).',
    };
  }

  const category: FinancialPaperCategory | null =
    data.category === 'maintenance'
      ? 'maintenance'
      : data.category === 'sale'
      ? 'sale'
      : data.category === 'other'
      ? 'other'
      : null;
  if (!category) {
    return {
      ok: false,
      error: 'INVALID_CATEGORY',
      messageAr: 'يرجى اختيار فئة الفاتورة (صيانة، قارورات جديدة، أو فاتورة أخرى).',
      messageFr: 'Veuillez choisir la catégorie (Maintenance, Vente neuve ou Autre).',
    };
  }

  const taxMode: InvoiceTaxMode | null =
    data.taxMode === 'ht' ? 'ht' : data.taxMode === 'ttc' ? 'ttc' : null;
  if (!taxMode) {
    return {
      ok: false,
      error: 'INVALID_TAX_MODE',
      messageAr: 'يرجى تحديد نظام الرسوم (بالرسوم أو دون رسوم).',
      messageFr: 'Veuillez choisir le régime fiscal (Avec TVA ou Hors Taxes).',
    };
  }

  let parsedTvaRate = 0;
  if (taxMode === 'ttc') {
    const rate = parseTvaRateInput(data.tvaRate ?? 19);
    if (rate === null) {
      return {
        ok: false,
        error: 'INVALID_TVA_RATE',
        messageAr: 'يرجى إدخال نسبة رسوم صالحة بين 0% و 100%.',
        messageFr: 'Veuillez saisir un taux de TVA valide entre 0% et 100%.',
      };
    }
    parsedTvaRate = rate;
  }

  const companyName = cleanSingleLineText(data.companyName);
  if (companyName.length < 2 || companyName.length > 140) {
    return {
      ok: false,
      error: 'INVALID_COMPANY_NAME',
      messageAr: 'يرجى كتابة اسم الشركة يدوياً في الخانة المخصصة (من 2 إلى 140 حرفاً).',
      messageFr: 'Veuillez saisir le nom de l’entreprise (entre 2 et 140 caractères).',
    };
  }

  const companyAddress = cleanSingleLineText(data.companyAddress);
  if (companyAddress.length < 2 || companyAddress.length > 220) {
    return {
      ok: false,
      error: 'INVALID_COMPANY_ADDRESS',
      messageAr: 'يرجى كتابة العنوان الكامل في الخانة المخصصة (من 2 إلى 220 حرفاً).',
      messageFr: 'Veuillez saisir l’adresse complète (entre 2 et 220 caractères).',
    };
  }

  // Optional date for BOTH Facture and Facture Proforma (defaults to without_date); invoiceNumber strictly for Facture only
  let hasDate = false;
  let invoiceDate = '';
  let invoiceDateDmy = '';
  let invoiceNumber = '';

  const dateMode =
    data.dateMode === 'with_date'
      ? 'with_date'
      : data.dateMode === 'without_date' || data.dateMode === undefined
      ? 'without_date'
      : null;
  if (!dateMode) {
    return {
      ok: false,
      error: 'INVALID_DATE_MODE',
      messageAr: 'يرجى تحديد خيار الموعد (بالموعد أو دون موعد).',
      messageFr: 'Veuillez choisir l’option de date (Avec date ou Sans date).',
    };
  }

  if (dateMode === 'with_date') {
    const cleanDate = typeof data.invoiceDate === 'string' ? data.invoiceDate.trim() : '';
    if (!isValidIsoDateString(cleanDate)) {
      return {
        ok: false,
        error: 'INVALID_INVOICE_DATE',
        messageAr: 'يرجى تحديد تاريخ صحيح للفاتورة.',
        messageFr: 'Veuillez saisir une date de facture valide.',
      };
    }
    hasDate = true;
    invoiceDate = cleanDate;
    invoiceDateDmy = formatYmdToDmy(cleanDate);
  }

  if (documentKind === 'invoice') {

    const rawSeq =
      typeof data.invoiceNumberSeq === 'string' || typeof data.invoiceNumberSeq === 'number'
        ? String(data.invoiceNumberSeq)
        : '';
    const cleanSeq = rawSeq
      .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
      .trim();
    if (!/^\d{1,6}$/.test(cleanSeq)) {
      return {
        ok: false,
        error: 'INVALID_INVOICE_NUMBER',
        messageAr: 'يرجى إدخال رقم الفاتورة بشكل صحيح (أرقام فقط، مثل 06).',
        messageFr: 'Veuillez saisir un numéro de facture valide (chiffres uniquement, ex : 06).',
      };
    }
    const lockedCurrentYear =
      options?.defaultYear && /^\d{4}$/.test(options.defaultYear)
        ? options.defaultYear
        : getTimestampParts().date.slice(0, 4);
    invoiceNumber = `${cleanSeq}/${lockedCurrentYear}`;
  }

  if (!Array.isArray(data.items) || data.items.length === 0 || data.items.length > 200) {
    return {
      ok: false,
      error: 'INVALID_ITEMS',
      messageAr: 'يجب إضافة سطر واحد على الأقل داخل الفاتورة.',
      messageFr: 'La facture doit contenir au moins une ligne valide.',
    };
  }

  const validatedRawItems: Array<{
    extinguisherTypeId: string;
    typeName: string;
    quantity: number;
    unitPriceCentimes: number;
  }> = [];

  if (category === 'other') {
    const seenOtherNames = new Set<string>();
    for (let i = 0; i < data.items.length; i += 1) {
      const rawItem = data.items[i];
      if (!rawItem || typeof rawItem !== 'object') {
        return {
          ok: false,
          error: 'INVALID_LINE_ITEM',
          messageAr: `بيانات الخانة رقم ${i + 1} غير صالحة.`,
          messageFr: `Ligne n° ${i + 1} invalide.`,
        };
      }
      const itemObj = rawItem as {
        typeName?: unknown;
        quantity?: unknown;
        unitPriceCentimes?: unknown;
        unitPrice?: unknown;
      };
      const cleanName = cleanSingleLineText(itemObj.typeName);
      if (!isFrenchOnlyDesignationText(cleanName)) {
        return {
          ok: false,
          error: 'FRENCH_DESIGNATION_REQUIRED',
          messageAr: `الخانة رقم ${i + 1}: يجب كتابة التسمية باللغة الفرنسية فقط (حروف فرنسية بدون عربي).`,
          messageFr: `Ligne n° ${i + 1} : la désignation doit être rédigée uniquement en français.`,
        };
      }
      const lower = cleanName.toLowerCase();
      if (seenOtherNames.has(lower)) {
        return {
          ok: false,
          error: 'DUPLICATE_ITEM_NAME',
          messageAr: `تم تكرار التسمية (${cleanName}) أكثر من مرة.`,
          messageFr: `La désignation (${cleanName}) est en double.`,
        };
      }
      seenOtherNames.add(lower);

      const qty = parseQuantityInt(itemObj.quantity);
      if (qty === null) {
        return {
          ok: false,
          error: 'INVALID_QUANTITY',
          messageAr: `الكمية غير صالحة في السطر (${cleanName}): يجب أن تكون عدداً صحيحاً موجباً.`,
          messageFr: `Quantité invalide pour (${cleanName}) : entier positif requis.`,
        };
      }

      const unitCentimes =
        itemObj.unitPriceCentimes !== undefined && itemObj.unitPriceCentimes !== null
          ? Number.isSafeInteger(Number(itemObj.unitPriceCentimes)) &&
            Number(itemObj.unitPriceCentimes) > 0
            ? Number(itemObj.unitPriceCentimes)
            : null
          : parsePriceInputToCentimes(itemObj.unitPrice);

      if (unitCentimes === null) {
        return {
          ok: false,
          error: 'INVALID_UNIT_PRICE',
          messageAr: `السعر الوحدوي غير صالح في السطر (${cleanName}): أدخل مبلغاً موجباً صحيحاً.`,
          messageFr: `Prix unitaire HT invalide pour (${cleanName}).`,
        };
      }

      validatedRawItems.push({
        extinguisherTypeId: `custom_${i + 1}`,
        typeName: cleanName,
        quantity: qty,
        unitPriceCentimes: unitCentimes,
      });
    }
  } else {
    const allTypes = db
      .prepare(`SELECT id, name, sort_order, is_active FROM invoice_extinguisher_types`)
      .all() as unknown as InvoiceExtinguisherType[];
    const typesById = new Map(allTypes.map((t) => [t.id, t]));
    const typesByNameLower = new Map(allTypes.map((t) => [t.name.trim().toLowerCase(), t]));

    const seenTypeIds = new Set<string>();
    const seenNamesLower = new Set<string>();

    for (let i = 0; i < data.items.length; i += 1) {
      const rawItem = data.items[i];
      if (!rawItem || typeof rawItem !== 'object') {
        return {
          ok: false,
          error: 'INVALID_LINE_ITEM',
          messageAr: `بيانات السطر رقم ${i + 1} غير صالحة.`,
          messageFr: `Ligne n° ${i + 1} invalide.`,
        };
      }

      const itemObj = rawItem as {
        extinguisherTypeId?: unknown;
        typeName?: unknown;
        quantity?: unknown;
        unitPriceCentimes?: unknown;
        unitPrice?: unknown;
      };

      const rawId =
        typeof itemObj.extinguisherTypeId === 'string' ? itemObj.extinguisherTypeId.trim() : '';
      const rawName = typeof itemObj.typeName === 'string' ? itemObj.typeName.trim() : '';
      const matched =
        (rawId ? typesById.get(rawId) : undefined) ||
        (rawName ? typesByNameLower.get(rawName.toLowerCase()) : undefined);

      if (!matched) {
        return {
          ok: false,
          error: 'UNKNOWN_EXTINGUISHER_TYPE',
          messageAr: `نوع القارورة في السطر رقم ${i + 1} غير مسجل في القائمة.`,
          messageFr: `Type d’extincteur inconnu à la ligne n° ${i + 1}.`,
        };
      }

      const lowerName = matched.name.trim().toLowerCase();
      if (seenTypeIds.has(matched.id) || seenNamesLower.has(lowerName)) {
        return {
          ok: false,
          error: 'DUPLICATE_EXTINGUISHER_TYPE',
          messageAr: `تم اختيار نوع القارورة (${matched.name}) أكثر من مرة. يرجى عدم التكرار.`,
          messageFr: `Le type (${matched.name}) est sélectionné en double.`,
        };
      }
      seenTypeIds.add(matched.id);
      seenNamesLower.add(lowerName);

      const qty = parseQuantityInt(itemObj.quantity);
      if (qty === null) {
        return {
          ok: false,
          error: 'INVALID_QUANTITY',
          messageAr: `الكمية غير صالحة للنوع (${matched.name}): يجب أن تكون عدداً صحيحاً موجباً.`,
          messageFr: `Quantité invalide pour (${matched.name}) : entier positif requis.`,
        };
      }

      const unitCentimes =
        itemObj.unitPriceCentimes !== undefined && itemObj.unitPriceCentimes !== null
          ? Number.isSafeInteger(Number(itemObj.unitPriceCentimes)) &&
            Number(itemObj.unitPriceCentimes) > 0
            ? Number(itemObj.unitPriceCentimes)
            : null
          : parsePriceInputToCentimes(itemObj.unitPrice);

      if (unitCentimes === null) {
        return {
          ok: false,
          error: 'INVALID_UNIT_PRICE',
          messageAr: `السعر الوحدوي غير صالح للنوع (${matched.name}): أدخل مبلغاً موجباً صحيحاً.`,
          messageFr: `Prix unitaire HT invalide pour (${matched.name}).`,
        };
      }

      validatedRawItems.push({
        extinguisherTypeId: matched.id,
        typeName: matched.name,
        quantity: qty,
        unitPriceCentimes: unitCentimes,
      });
    }
  }

  const totals = computeInvoiceTotals({
    items: validatedRawItems,
    taxMode,
    tvaRate: parsedTvaRate,
  });

  return {
    ok: true,
    documentKind,
    category,
    taxMode,
    tvaRate: totals.tvaRate,
    items: totals.items,
    montantHtCentimes: totals.montantHtCentimes,
    tvaCentimes: totals.tvaCentimes,
    totalTtcCentimes: totals.totalTtcCentimes,
    amountWordsFr: totals.amountWordsFr,
    hasDate,
    invoiceDate,
    invoiceDateDmy,
    invoiceNumber,
    companyName,
    companyAddress,
  };
}

// ============================================================
// 1. List Saved Financial Papers (Paginated + Search + Kind Filter)
// ============================================================
adminFinancialPaperRoutes.get('/', (req, res) => {
  const { page, pageSize } = parsePaginationParams(req.query as Record<string, unknown>, 20);
  const q = cleanSingleLineText(req.query.q);
  const kindFilter =
    req.query.documentKind === 'invoice'
      ? 'invoice'
      : req.query.documentKind === 'proforma'
      ? 'proforma'
      : 'all';
  const categoryFilter =
    req.query.category === 'maintenance' ||
    req.query.category === 'sale' ||
    req.query.category === 'other'
      ? req.query.category
      : 'all';

  const whereParts: string[] = ['1=1'];
  const params: Array<string> = [];

  if (kindFilter !== 'all') {
    whereParts.push('document_kind = ?');
    params.push(kindFilter);
  }
  if (categoryFilter !== 'all') {
    whereParts.push('category = ?');
    params.push(categoryFilter);
  }
  if (q) {
    const like = `%${q.toLowerCase()}%`;
    whereParts.push(`(LOWER(company_name) LIKE ? OR LOWER(COALESCE(invoice_number, '')) LIKE ?)`);
    params.push(like, like);
  }

  const whereSql = `WHERE ${whereParts.join(' AND ')}`;

  const totalRow = db
    .prepare(`SELECT COUNT(*) AS cnt FROM financial_papers ${whereSql}`)
    .get(...params) as { cnt: number };
  const pagination = buildPaginationMeta(page, pageSize, Number(totalRow.cnt || 0));
  const offset = (pagination.page - 1) * pagination.pageSize;

  const rows = db
    .prepare(
      `SELECT *
       FROM financial_papers
       ${whereSql}
       ORDER BY created_at DESC
       LIMIT ? OFFSET ?`
    )
    .all(...params, pagination.pageSize, offset) as unknown as FinancialPaperDbRow[];

  const countsRow = db
    .prepare(
      `SELECT COUNT(*) AS totalCount,
              SUM(CASE WHEN document_kind = 'invoice' THEN 1 ELSE 0 END) AS invoiceCount,
              SUM(CASE WHEN document_kind = 'proforma' THEN 1 ELSE 0 END) AS proformaCount
       FROM financial_papers`
    )
    .get() as {
    totalCount: number | null;
    invoiceCount: number | null;
    proformaCount: number | null;
  };

  const { date: todayYmd } = getTimestampParts();
  const currentYear = todayYmd.slice(0, 4);

  res.setHeader('Cache-Control', 'private, no-store, max-age=0');
  res.json({
    papers: rows.map(serializeFinancialPaperRow),
    pagination,
    todayYmd,
    currentYear,
    counts: {
      total: Number(countsRow.totalCount || 0),
      invoices: Number(countsRow.invoiceCount || 0),
      proformas: Number(countsRow.proformaCount || 0),
    },
  });
});

// ============================================================
// 2. Literal PDF Preview before Confirmation (no DB persistence)
// ============================================================
adminFinancialPaperRoutes.post('/preview', async (req, res) => {
  const validated = validateAndComputeFinancialPaperPayload(req.body);
  if (!validated.ok) {
    res.status(400).json({
      error: validated.error,
      messageAr: validated.messageAr,
      messageFr: validated.messageFr,
    });
    return;
  }

  const reqObj = (req.body && typeof req.body === 'object' ? req.body : {}) as {
    withoutStamp?: unknown;
    includePrintPages?: unknown;
    excludePaperId?: unknown;
  };
  const excludePaperId =
    typeof reqObj.excludePaperId === 'string' ? reqObj.excludePaperId.trim() : '';

  if (validated.documentKind === 'invoice') {
    const duplicate = excludePaperId
      ? (db
          .prepare(
            `SELECT id FROM financial_papers
             WHERE document_kind = 'invoice' AND invoice_number = ? AND id != ?
             LIMIT 1`
          )
          .get(validated.invoiceNumber, excludePaperId) as { id: string } | undefined)
      : (db
          .prepare(
            `SELECT id FROM financial_papers
             WHERE document_kind = 'invoice' AND invoice_number = ?
             LIMIT 1`
          )
          .get(validated.invoiceNumber) as { id: string } | undefined);
    if (duplicate) {
      res.status(409).json({
        error: 'DUPLICATE_INVOICE_NUMBER',
        messageAr: `رقم الفاتورة (${validated.invoiceNumber}) مستخدم مسبقاً في الأوراق المالية. يرجى إدخال رقم مختلف.`,
        messageFr: `Le numéro de facture (${validated.invoiceNumber}) est déjà utilisé.`,
      });
      return;
    }
  }

  const withoutStamp = reqObj.withoutStamp === true;
  const includePrintPages = reqObj.includePrintPages === true;

  const stampBuf = withoutStamp ? null : loadStampSignatureBuffer();
  const buildArgs = (stampPng: Buffer | null) => ({
    documentKind: validated.documentKind,
    invoiceNumber: validated.invoiceNumber,
    invoiceDateDmy: validated.invoiceDateDmy,
    hasDate: validated.hasDate,
    operationType: validated.category,
    companyName: validated.companyName,
    companyAddress: validated.companyAddress,
    companyWilaya: '',
    items: validated.items,
    taxMode: validated.taxMode,
    tvaRate: validated.tvaRate,
    montantHtCentimes: validated.montantHtCentimes,
    tvaCentimes: validated.tvaCentimes,
    totalTtcCentimes: validated.totalTtcCentimes,
    amountWordsFr: validated.amountWordsFr,
    stampSignaturePng: stampPng,
  });

  let pdfBuffer: Buffer;
  let pages: string[];
  let printPages: string[] | undefined;
  try {
    pdfBuffer = await generateInvoicePdf(buildArgs(stampBuf));
    pages = await renderPdfBufferToPngDataUrls(pdfBuffer);

    if (includePrintPages) {
      if (!stampBuf) {
        printPages = pages;
      } else {
        const unstampedPdf = await generateInvoicePdf(buildArgs(null));
        printPages = await renderPdfBufferToPngDataUrls(unstampedPdf);
      }
    }
  } catch (pdfErr) {
    console.error('[financial-papers/preview] PDF preview error:', pdfErr);
    res.status(500).json({
      error: 'PDF_GENERATION_FAILED',
      messageAr: 'تعذر توليد معاينة ملف PDF للورقة المالية. يرجى المحاولة مجدداً.',
      messageFr: 'Impossible de générer l’aperçu PDF.',
      detail: pdfErr instanceof Error ? pdfErr.message : undefined,
    });
    return;
  }

  res.setHeader('Cache-Control', 'private, no-store, max-age=0');
  res.json({
    pages,
    ...(printPages ? { printPages } : {}),
    pageCount: pages.length,
    pdfSizeBytes: pdfBuffer.length,
    computed: {
      document_kind: validated.documentKind,
      category: validated.category,
      invoice_number: validated.invoiceNumber,
      has_date: validated.hasDate,
      invoice_date: validated.invoiceDate,
      invoice_date_dmy: validated.invoiceDateDmy,
      company_name: validated.companyName,
      company_address: validated.companyAddress,
      tax_mode: validated.taxMode,
      tva_rate: validated.tvaRate,
      montant_ht_centimes: validated.montantHtCentimes,
      tva_centimes: validated.tvaCentimes,
      total_ttc_centimes: validated.totalTtcCentimes,
      amount_words_fr: validated.amountWordsFr,
    },
  });
});

// ============================================================
// 3. Confirm & Permanently Record Financial Paper + Save PDF
// ============================================================
adminFinancialPaperRoutes.post('/', async (req, res) => {
  const validated = validateAndComputeFinancialPaperPayload(req.body);
  if (!validated.ok) {
    res.status(400).json({
      error: validated.error,
      messageAr: validated.messageAr,
      messageFr: validated.messageFr,
    });
    return;
  }

  if (validated.documentKind === 'invoice') {
    const duplicate = db
      .prepare(
        `SELECT id FROM financial_papers
         WHERE document_kind = 'invoice' AND invoice_number = ?
         LIMIT 1`
      )
      .get(validated.invoiceNumber) as { id: string } | undefined;
    if (duplicate) {
      res.status(409).json({
        error: 'DUPLICATE_INVOICE_NUMBER',
        messageAr: `رقم الفاتورة (${validated.invoiceNumber}) مستخدم مسبقاً في الأوراق المالية. يرجى إدخال رقم مختلف.`,
        messageFr: `Le numéro de facture (${validated.invoiceNumber}) est déjà utilisé.`,
      });
      return;
    }
  }

  const paperId = crypto.randomUUID();
  const stampBuf = loadStampSignatureBuffer();
  const buildArgs = (stampPng: Buffer | null) => ({
    documentKind: validated.documentKind,
    invoiceNumber: validated.invoiceNumber,
    invoiceDateDmy: validated.invoiceDateDmy,
    hasDate: validated.hasDate,
    operationType: validated.category,
    companyName: validated.companyName,
    companyAddress: validated.companyAddress,
    companyWilaya: '',
    items: validated.items,
    taxMode: validated.taxMode,
    tvaRate: validated.tvaRate,
    montantHtCentimes: validated.montantHtCentimes,
    tvaCentimes: validated.tvaCentimes,
    totalTtcCentimes: validated.totalTtcCentimes,
    amountWordsFr: validated.amountWordsFr,
    stampSignaturePng: stampPng,
  });

  let pdfBuffer: Buffer;
  let pages: string[] = [];
  let printPages: string[] = [];
  try {
    pdfBuffer = await generateInvoicePdf(buildArgs(stampBuf));
  } catch (pdfErr) {
    console.error('[financial-papers/create] PDF generation error:', pdfErr);
    res.status(500).json({
      error: 'PDF_GENERATION_FAILED',
      messageAr: 'تعذر توليد ملف PDF للورقة المالية. يرجى المحاولة مجدداً.',
      messageFr: 'Impossible de générer le fichier PDF.',
      detail: pdfErr instanceof Error ? pdfErr.message : undefined,
    });
    return;
  }

  try {
    pages = await renderPdfBufferToPngDataUrls(pdfBuffer);
    if (!stampBuf) {
      printPages = pages;
    } else {
      const unstampedPdf = await generateInvoicePdf(buildArgs(null));
      printPages = await renderPdfBufferToPngDataUrls(unstampedPdf);
    }
  } catch (previewErr) {
    console.error('[financial-papers/create] PNG preview render warning:', previewErr);
    pages = [];
    printPages = [];
  }

  const storageFilename = `paper-${paperId}.pdf`;
  const targetPath = getFinancialPaperPdfFilePath(storageFilename);
  if (!targetPath) {
    res.status(500).json({
      error: 'INVALID_STORAGE_PATH',
      messageAr: 'مسار حفظ ملف PDF غير صالح.',
      messageFr: 'Chemin de stockage PDF invalide.',
    });
    return;
  }

  fs.mkdirSync(INVOICES_DIR, { recursive: true });
  const tmpPath = `${targetPath}.tmp-${crypto.randomBytes(6).toString('hex')}`;
  fs.writeFileSync(tmpPath, pdfBuffer, { mode: 0o644 });
  fs.renameSync(tmpPath, targetPath);

  const displayFilename = buildFinancialPaperDisplayFilename(
    validated.documentKind,
    validated.invoiceNumber,
    validated.companyName
  );
  const { iso: nowIso } = getTimestampParts();
  const itemsJson = JSON.stringify(validated.items);

  let savedRow: FinancialPaperDbRow;
  try {
    savedRow = db.transaction(() => {
      db.prepare(
        `INSERT INTO financial_papers (
           id, document_kind, category, invoice_number, tax_mode, tva_rate, items_json,
           montant_ht_centimes, tva_centimes, total_ttc_centimes, amount_words_fr,
           has_date, invoice_date, company_name, company_address,
           pdf_display_filename, pdf_storage_filename, pdf_size_bytes,
           created_by_user_id, created_by_name, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        paperId,
        validated.documentKind,
        validated.category,
        validated.documentKind === 'proforma' ? null : validated.invoiceNumber,
        validated.taxMode,
        validated.tvaRate,
        itemsJson,
        validated.montantHtCentimes,
        validated.tvaCentimes,
        validated.totalTtcCentimes,
        validated.amountWordsFr,
        validated.hasDate ? 1 : 0,
        validated.invoiceDate,
        validated.companyName,
        validated.companyAddress,
        displayFilename,
        storageFilename,
        pdfBuffer.length,
        req.user?.id ?? null,
        req.user?.full_name ?? 'الإدارة',
        nowIso,
        nowIso
      );

      return db
        .prepare(`SELECT * FROM financial_papers WHERE id = ? LIMIT 1`)
        .get(paperId) as unknown as FinancialPaperDbRow;
    })();
  } catch (err) {
    try {
      if (fs.existsSync(targetPath)) fs.unlinkSync(targetPath);
    } catch {
      // Ignore cleanup error
    }
    const errMsg = err instanceof Error ? err.message : '';
    if (errMsg.includes('UNIQUE constraint failed')) {
      res.status(409).json({
        error: 'DUPLICATE_INVOICE_NUMBER',
        messageAr: `رقم الفاتورة (${validated.invoiceNumber}) مستخدم مسبقاً في الأوراق المالية. يرجى إدخال رقم مختلف.`,
        messageFr: `Le numéro de facture (${validated.invoiceNumber}) est déjà utilisé.`,
      });
      return;
    }
    throw err;
  }

  broadcastToAdmins('financial_paper:created', {
    paperId: savedRow.id,
    documentKind: savedRow.document_kind,
  });

  res.status(201).json({
    paper: serializeFinancialPaperRow(savedRow),
    pages,
    printPages,
    pageCount: pages.length,
  });
});

// ============================================================
// 3b. Update Existing Financial Paper + Regenerate PDF + Mark Edited
// ============================================================
adminFinancialPaperRoutes.put('/:id', async (req, res) => {
  const paperId = String(req.params.id || '').trim();
  const existingRow = db
    .prepare(`SELECT * FROM financial_papers WHERE id = ? LIMIT 1`)
    .get(paperId) as unknown as FinancialPaperDbRow | undefined;

  if (!existingRow) {
    res.status(404).json({
      error: 'FINANCIAL_PAPER_NOT_FOUND',
      messageAr: 'الورقة المالية غير موجودة.',
      messageFr: 'Document financier introuvable.',
    });
    return;
  }

  let existingInvoiceYear: string | undefined;
  if (existingRow.document_kind === 'invoice' && existingRow.invoice_number) {
    const slashIdx = existingRow.invoice_number.indexOf('/');
    if (slashIdx > 0) {
      const candidateYear = existingRow.invoice_number.slice(slashIdx + 1).trim();
      if (/^\d{4}$/.test(candidateYear)) {
        existingInvoiceYear = candidateYear;
      }
    }
  }

  const validated = validateAndComputeFinancialPaperPayload(req.body, {
    defaultYear: existingInvoiceYear,
  });
  if (!validated.ok) {
    res.status(400).json({
      error: validated.error,
      messageAr: validated.messageAr,
      messageFr: validated.messageFr,
    });
    return;
  }

  if (validated.documentKind === 'invoice') {
    const duplicate = db
      .prepare(
        `SELECT id FROM financial_papers
         WHERE document_kind = 'invoice' AND invoice_number = ? AND id != ?
         LIMIT 1`
      )
      .get(validated.invoiceNumber, paperId) as { id: string } | undefined;
    if (duplicate) {
      res.status(409).json({
        error: 'DUPLICATE_INVOICE_NUMBER',
        messageAr: `رقم الفاتورة (${validated.invoiceNumber}) مستخدم مسبقاً في الأوراق المالية. يرجى إدخال رقم مختلف.`,
        messageFr: `Le numéro de facture (${validated.invoiceNumber}) est déjà utilisé.`,
      });
      return;
    }
  }

  const hasActualChanges = hasFinancialPaperContentChanged(existingRow, validated);
  const stampBuf = loadStampSignatureBuffer();
  const buildArgs = (stampPng: Buffer | null) => ({
    documentKind: validated.documentKind,
    invoiceNumber: validated.invoiceNumber,
    invoiceDateDmy: validated.invoiceDateDmy,
    hasDate: validated.hasDate,
    operationType: validated.category,
    companyName: validated.companyName,
    companyAddress: validated.companyAddress,
    companyWilaya: '',
    items: validated.items,
    taxMode: validated.taxMode,
    tvaRate: validated.tvaRate,
    montantHtCentimes: validated.montantHtCentimes,
    tvaCentimes: validated.tvaCentimes,
    totalTtcCentimes: validated.totalTtcCentimes,
    amountWordsFr: validated.amountWordsFr,
    stampSignaturePng: stampPng,
  });

  if (!hasActualChanges) {
    let archivedPdf: Buffer | null = null;
    if (existingRow.pdf_storage_filename) {
      const archivedPath = getFinancialPaperPdfFilePath(existingRow.pdf_storage_filename);
      if (archivedPath && fs.existsSync(archivedPath)) {
        archivedPdf = fs.readFileSync(archivedPath);
      }
    }
    try {
      if (!archivedPdf) {
        archivedPdf = await generateInvoicePdf(buildArgs(stampBuf));
      }
      const pages = await renderPdfBufferToPngDataUrls(archivedPdf);
      let printPages: string[];
      if (!stampBuf) {
        printPages = pages;
      } else {
        const unstampedPdf = await generateInvoicePdf(buildArgs(null));
        printPages = await renderPdfBufferToPngDataUrls(unstampedPdf);
      }

      res.json({
        paper: serializeFinancialPaperRow(existingRow),
        pages,
        printPages,
        pageCount: pages.length,
        changed: false,
      });
    } catch (pdfErr) {
      console.error('[financial-papers/update-unchanged] PDF error:', pdfErr);
      res.json({
        paper: serializeFinancialPaperRow(existingRow),
        pages: [],
        printPages: [],
        pageCount: 0,
        changed: false,
      });
    }
    return;
  }

  let pdfBuffer: Buffer;
  let pages: string[] = [];
  let printPages: string[] = [];
  try {
    pdfBuffer = await generateInvoicePdf(buildArgs(stampBuf));
  } catch (pdfErr) {
    console.error('[financial-papers/update] PDF generation error:', pdfErr);
    res.status(500).json({
      error: 'PDF_GENERATION_FAILED',
      messageAr: 'تعذر توليد ملف PDF للورقة المالية بعد التعديل. يرجى المحاولة مجدداً.',
      messageFr: 'Impossible de générer le fichier PDF mis à jour.',
      detail: pdfErr instanceof Error ? pdfErr.message : undefined,
    });
    return;
  }

  try {
    pages = await renderPdfBufferToPngDataUrls(pdfBuffer);
    if (!stampBuf) {
      printPages = pages;
    } else {
      const unstampedPdf = await generateInvoicePdf(buildArgs(null));
      printPages = await renderPdfBufferToPngDataUrls(unstampedPdf);
    }
  } catch (previewErr) {
    console.error('[financial-papers/update] PNG preview render warning:', previewErr);
    pages = [];
    printPages = [];
  }

  const storageFilename = `paper-${paperId}.pdf`;
  const targetPath = getFinancialPaperPdfFilePath(storageFilename);
  if (!targetPath) {
    res.status(500).json({
      error: 'INVALID_STORAGE_PATH',
      messageAr: 'مسار حفظ ملف PDF غير صالح.',
      messageFr: 'Chemin de stockage PDF invalide.',
    });
    return;
  }

  fs.mkdirSync(INVOICES_DIR, { recursive: true });
  const tmpPath = `${targetPath}.tmp-${crypto.randomBytes(6).toString('hex')}`;
  fs.writeFileSync(tmpPath, pdfBuffer, { mode: 0o644 });
  fs.renameSync(tmpPath, targetPath);

  const displayFilename = buildFinancialPaperDisplayFilename(
    validated.documentKind,
    validated.invoiceNumber,
    validated.companyName
  );
  const { iso: nowIso } = getTimestampParts();
  const itemsJson = JSON.stringify(validated.items);

  let savedRow: FinancialPaperDbRow;
  try {
    savedRow = db.transaction(() => {
      db.prepare(
        `UPDATE financial_papers
         SET document_kind = ?,
             category = ?,
             invoice_number = ?,
             tax_mode = ?,
             tva_rate = ?,
             items_json = ?,
             montant_ht_centimes = ?,
             tva_centimes = ?,
             total_ttc_centimes = ?,
             amount_words_fr = ?,
             has_date = ?,
             invoice_date = ?,
             company_name = ?,
             company_address = ?,
             pdf_display_filename = ?,
             pdf_storage_filename = ?,
             pdf_size_bytes = ?,
             is_edited = 1,
             updated_at = ?
         WHERE id = ?`
      ).run(
        validated.documentKind,
        validated.category,
        validated.documentKind === 'proforma' ? null : validated.invoiceNumber,
        validated.taxMode,
        validated.tvaRate,
        itemsJson,
        validated.montantHtCentimes,
        validated.tvaCentimes,
        validated.totalTtcCentimes,
        validated.amountWordsFr,
        validated.hasDate ? 1 : 0,
        validated.invoiceDate,
        validated.companyName,
        validated.companyAddress,
        displayFilename,
        storageFilename,
        pdfBuffer.length,
        nowIso,
        paperId
      );

      return db
        .prepare(`SELECT * FROM financial_papers WHERE id = ? LIMIT 1`)
        .get(paperId) as unknown as FinancialPaperDbRow;
    })();
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : '';
    if (errMsg.includes('UNIQUE constraint failed')) {
      res.status(409).json({
        error: 'DUPLICATE_INVOICE_NUMBER',
        messageAr: `رقم الفاتورة (${validated.invoiceNumber}) مستخدم مسبقاً في الأوراق المالية. يرجى إدخال رقم مختلف.`,
        messageFr: `Le numéro de facture (${validated.invoiceNumber}) est déjà utilisé.`,
      });
      return;
    }
    throw err;
  }

  broadcastToAdmins('financial_paper:updated', {
    paperId: savedRow.id,
    documentKind: savedRow.document_kind,
  });

  res.json({
    paper: serializeFinancialPaperRow(savedRow),
    pages,
    printPages,
    pageCount: pages.length,
    changed: true,
  });
});

// ============================================================
// 4. Preview & Desktop Unstamped Print Pages for Saved Record
// ============================================================
adminFinancialPaperRoutes.post('/:id/preview', async (req, res) => {
  const paperId = String(req.params.id || '').trim();
  const row = db
    .prepare(`SELECT * FROM financial_papers WHERE id = ? LIMIT 1`)
    .get(paperId) as unknown as FinancialPaperDbRow | undefined;

  if (!row) {
    res.status(404).json({
      error: 'FINANCIAL_PAPER_NOT_FOUND',
      messageAr: 'الورقة المالية غير موجودة.',
      messageFr: 'Document financier introuvable.',
    });
    return;
  }

  const serialized = serializeFinancialPaperRow(row);
  const reqObj = (req.body && typeof req.body === 'object' ? req.body : {}) as {
    withoutStamp?: unknown;
    includePrintPages?: unknown;
  };
  const withoutStamp = reqObj.withoutStamp === true;
  const includePrintPages = reqObj.includePrintPages === true;

  const buildArgs = (stampPng: Buffer | null) => ({
    documentKind: serialized.document_kind,
    invoiceNumber: serialized.invoice_number,
    invoiceDateDmy: serialized.invoice_date_dmy,
    hasDate: serialized.has_date,
    operationType: serialized.category,
    companyName: serialized.company_name,
    companyAddress: serialized.company_address,
    companyWilaya: '',
    items: serialized.items,
    taxMode: serialized.tax_mode,
    tvaRate: serialized.tva_rate,
    montantHtCentimes: serialized.montant_ht_centimes,
    tvaCentimes: serialized.tva_centimes,
    totalTtcCentimes: serialized.total_ttc_centimes,
    amountWordsFr: serialized.amount_words_fr,
    stampSignaturePng: stampPng,
  });

  try {
    if (withoutStamp) {
      const unstampedPdf = await generateInvoicePdf(buildArgs(null));
      const unstampedPages = await renderPdfBufferToPngDataUrls(unstampedPdf);
      res.setHeader('Cache-Control', 'private, no-store, max-age=0');
      res.json({
        paper: serialized,
        pages: unstampedPages,
        pageCount: unstampedPages.length,
        pdfSizeBytes: unstampedPdf.length,
      });
      return;
    }

    const stampBuf = loadStampSignatureBuffer();
    let pdfBuffer: Buffer | null = null;
    if (row.pdf_storage_filename) {
      const archivedPath = getFinancialPaperPdfFilePath(row.pdf_storage_filename);
      if (archivedPath && fs.existsSync(archivedPath)) {
        pdfBuffer = fs.readFileSync(archivedPath);
      }
    }
    if (!pdfBuffer) {
      pdfBuffer = await generateInvoicePdf(buildArgs(stampBuf));
    }

    const pages = await renderPdfBufferToPngDataUrls(pdfBuffer);
    let printPages: string[] | undefined;
    if (includePrintPages) {
      const unstampedPdf = await generateInvoicePdf(buildArgs(null));
      printPages = await renderPdfBufferToPngDataUrls(unstampedPdf);
    }

    res.setHeader('Cache-Control', 'private, no-store, max-age=0');
    res.json({
      paper: serialized,
      pages,
      ...(printPages ? { printPages } : {}),
      pageCount: pages.length,
      pdfSizeBytes: pdfBuffer.length,
    });
  } catch (pdfErr) {
    console.error('[financial-papers/:id/preview] PDF preview error:', pdfErr);
    res.status(500).json({
      error: 'PDF_GENERATION_FAILED',
      messageAr: 'تعذر توليد معاينة ملف PDF للورقة المالية. يرجى المحاولة مجدداً.',
      messageFr: 'Impossible de générer l’aperçu PDF.',
      detail: pdfErr instanceof Error ? pdfErr.message : undefined,
    });
  }
});

// ============================================================
// 5. Download / View Archived Financial Paper PDF
// ============================================================
adminFinancialPaperRoutes.get('/:id/pdf', async (req, res) => {
  const paperId = String(req.params.id || '').trim();
  const row = db
    .prepare(`SELECT * FROM financial_papers WHERE id = ? LIMIT 1`)
    .get(paperId) as unknown as FinancialPaperDbRow | undefined;

  if (!row) {
    res.status(404).json({
      error: 'FINANCIAL_PAPER_NOT_FOUND',
      messageAr: 'الورقة المالية غير موجودة.',
      messageFr: 'Document financier introuvable.',
    });
    return;
  }

  const serialized = serializeFinancialPaperRow(row);
  const withoutStamp = req.query.withoutStamp === '1' || req.query.withoutStamp === 'true';

  const buildPdfArgs = (stampPng: Buffer | null) => ({
    documentKind: serialized.document_kind,
    invoiceNumber: serialized.invoice_number,
    invoiceDateDmy: serialized.invoice_date_dmy,
    hasDate: serialized.has_date,
    operationType: serialized.category,
    companyName: serialized.company_name,
    companyAddress: serialized.company_address,
    companyWilaya: '',
    items: serialized.items,
    taxMode: serialized.tax_mode,
    tvaRate: serialized.tva_rate,
    montantHtCentimes: serialized.montant_ht_centimes,
    tvaCentimes: serialized.tva_centimes,
    totalTtcCentimes: serialized.total_ttc_centimes,
    amountWordsFr: serialized.amount_words_fr,
    stampSignaturePng: stampPng,
  });

  let pdfBytes: Buffer | null = null;
  if (withoutStamp) {
    pdfBytes = await generateInvoicePdf(buildPdfArgs(null));
  } else {
    const storageFilename = row.pdf_storage_filename || `paper-${row.id}.pdf`;
    const filePath = getFinancialPaperPdfFilePath(storageFilename);
    if (filePath && fs.existsSync(filePath)) {
      try {
        const diskBytes = fs.readFileSync(filePath);
        if (diskBytes.length >= 512 && diskBytes.subarray(0, 5).toString('ascii') === '%PDF-') {
          pdfBytes = diskBytes;
        }
      } catch {
        pdfBytes = null;
      }
    }
    if (!pdfBytes) {
      pdfBytes = await generateInvoicePdf(buildPdfArgs(loadStampSignatureBuffer()));
      if (filePath) {
        try {
          fs.mkdirSync(INVOICES_DIR, { recursive: true });
          const tmpPath = `${filePath}.tmp-${crypto.randomBytes(6).toString('hex')}`;
          fs.writeFileSync(tmpPath, pdfBytes, { mode: 0o644 });
          fs.renameSync(tmpPath, filePath);
          if (!row.pdf_storage_filename) {
            db.prepare(
              `UPDATE financial_papers SET pdf_storage_filename = ?, pdf_size_bytes = ? WHERE id = ?`
            ).run(storageFilename, pdfBytes.length, row.id);
          }
        } catch {
          // Non-fatal fallback
        }
      }
    }
  }

  const rawDisplayName =
    serialized.pdf_display_filename ||
    buildFinancialPaperDisplayFilename(
      serialized.document_kind,
      serialized.invoice_number,
      serialized.company_name
    );
  const safeDisplayName =
    rawDisplayName
      .replace(/[\/\\:*?"<>|\r\n\t\x00-\x1f]/g, '-')
      .replace(/\s+/g, ' ')
      .trim() || 'document.pdf';
  const finalDisplayName = safeDisplayName.toLowerCase().endsWith('.pdf')
    ? safeDisplayName
    : `${safeDisplayName}.pdf`;
  const isDownload = req.query.download === '1' || req.query.download === 'true';
  const dispositionType = isDownload ? 'attachment' : 'inline';
  const encodedFilename = encodeURIComponent(finalDisplayName);

  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader(
    'Content-Disposition',
    `${dispositionType}; filename="${withoutStamp ? 'document-sans-cachet.pdf' : 'document.pdf'}"; filename*=UTF-8''${encodedFilename}`
  );
  res.setHeader('Content-Length', pdfBytes.length);
  res.setHeader('Cache-Control', 'private, no-store, max-age=0');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.end(pdfBytes);
});
