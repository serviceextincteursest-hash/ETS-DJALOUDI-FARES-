import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { raw as expressRaw, Router, type Request, type Response } from 'express';
import {
  buildPaginationMeta,
  getTimestampParts,
  isValidIsoDateString,
  isValidStrictEmail,
  parsePaginationParams,
} from '../auth.ts';
import { invalidateAdminCache } from '../cache.ts';
import {
  ASSETS_DIR,
  db,
  getInvoicePdfFilePath,
  getPersistedStampMetaFilePath,
  getPersistedStampSignatureFilePath,
  getStampSignatureFilePath,
  INVOICES_DIR,
  PERSISTED_ASSETS_DIR,
  resequenceInvoiceExtinguisherTypes,
} from '../db.ts';
import {
  buildInvoiceDisplayFilename,
  generateInvoicePdf,
  renderPdfBufferToPngDataUrls,
} from '../invoicePdf.ts';
import { sendInvoiceEmail } from '../mailer.ts';
import { broadcastToAdmins } from '../realtime.ts';
import { findWilaya } from '../wilayas.ts';
import {
  computeInvoiceTotals,
  formatCentimesFr,
  parsePriceInputToCentimes,
  parseQuantityInt,
  parseTvaRateInput,
  type InvoiceExtinguisherType,
  type InvoiceLineItem,
  type InvoiceOperationType,
  type InvoiceTaxMode,
} from '../../src/lib/invoiceMath.ts';
import {
  compareExtinguisherNames,
  sortExtinguisherTypes,
} from '../../src/lib/extinguisherSort.ts';

export const adminInvoiceRoutes = Router();

const sendingInvoiceLocks = new Set<string>();

type OrderSource = 'maintenance' | 'cylinder_sale';

interface InvoiceDbRow {
  id: string;
  invoice_number: string;
  order_id: string | null;
  cylinder_order_id: string | null;
  order_source: OrderSource;
  company_id: string;
  operation_type: InvoiceOperationType;
  status: 'draft' | 'sent';
  tax_mode: InvoiceTaxMode;
  tva_rate: number;
  items_json: string;
  montant_ht_centimes: number;
  tva_centimes: number;
  total_ttc_centimes: number;
  amount_words_fr: string;
  invoice_date: string;
  has_date?: number;
  manual_number_set?: number;
  company_name: string;
  company_address: string;
  company_wilaya: string;
  company_email: string;
  pdf_display_filename: string | null;
  pdf_storage_filename: string | null;
  pdf_size_bytes: number | null;
  admin_seen_at?: string | null;
  created_by_user_id: string | null;
  created_by_name: string | null;
  sent_by_user_id: string | null;
  sent_by_name: string | null;
  sent_at: string | null;
  created_at: string;
  updated_at: string;
}

class InvoiceConflictError extends Error {
  status: number;
  code: string;
  messageAr: string;
  messageFr: string;

  constructor(code: string, messageAr: string, messageFr: string, status = 409) {
    super(messageFr);
    this.status = status;
    this.code = code;
    this.messageAr = messageAr;
    this.messageFr = messageFr;
  }
}

interface OrderTargetRow {
  source: OrderSource;
  targetId: string;
  forcedOperationType: InvoiceOperationType;
  serial_number: string;
  company_id: string;
  isDelivered: boolean;
  isDisabled: boolean;
  company_name: string;
  company_address: string;
  company_wilaya_code: string;
  company_email: string;
  company_phone: string;
}

export interface InvoicePrefillLineItem {
  extinguisherTypeId: string;
  typeName: string;
  quantity: number;
  unitPriceCentimes: number;
}

const CYLINDER_CODE_TO_INVOICE_TYPE_ID: Readonly<Record<string, string>> = {
  poudre_1kg: 'ext_pg_1kg',
  poudre_2kg: 'ext_pg_2kg',
  poudre_4kg: 'ext_pg_4kg',
  poudre_6kg: 'ext_pg_6kg',
  poudre_9kg: 'ext_pg_9kg',
  poudre_25kg: 'ext_pg_25kg',
  poudre_50kg: 'ext_pg_50kg',
  co2_2kg: 'ext_co2_2kg',
  co2_6kg: 'ext_co2_6kg',
  co2_10kg: 'ext_co2_10kg',
  eau_4kg: 'ext_ep_4kg',
  eau_6kg: 'ext_ep_6kg',
  eau_9kg: 'ext_ep_9kg',
};

function formatYmdToDmy(ymd: string): string {
  const clean = String(ymd || '').trim();
  if (!clean) return '';
  const [y, m, d] = clean.slice(0, 10).split('-');
  if (!y || !m || !d) return clean;
  return `${d}/${m}/${y}`;
}

function formatWilayaLabelForInvoice(wilayaCode: string): string {
  const w = findWilaya(wilayaCode);
  if (!w) return (wilayaCode || 'CONSTANTINE').toUpperCase();
  return w.nameFr.replace(/^\d+\s*-\s*/, '').trim().toUpperCase();
}

function parseInvoiceItemsJson(raw: string | null | undefined): InvoiceLineItem[] {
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

export function serializeInvoiceRow(row: InvoiceDbRow) {
  const items = parseInvoiceItemsJson(row.items_json);
  const hasDate = row.has_date !== 0 && Boolean(row.invoice_date && row.invoice_date.trim());
  const manualNumberSet =
    row.manual_number_set !== 0 && !/^DRAFT-/i.test(String(row.invoice_number || ''));
  const normalizedDate = hasDate ? row.invoice_date.trim() : '';
  return {
    id: row.id,
    invoice_number: row.invoice_number,
    order_id: row.order_id,
    cylinder_order_id: row.cylinder_order_id ?? null,
    order_source: row.order_source ?? 'maintenance',
    company_id: row.company_id,
    operation_type: row.operation_type,
    status: row.status,
    tax_mode: row.tax_mode,
    tva_rate: Number(row.tva_rate ?? 0),
    items,
    montant_ht_centimes: Number(row.montant_ht_centimes ?? 0),
    tva_centimes: Number(row.tva_centimes ?? 0),
    total_ttc_centimes: Number(row.total_ttc_centimes ?? 0),
    amount_words_fr: row.amount_words_fr,
    has_date: hasDate,
    manual_number_set: manualNumberSet,
    invoice_date: normalizedDate,
    invoice_date_dmy: normalizedDate ? formatYmdToDmy(normalizedDate) : '',
    company_name: row.company_name,
    company_address: row.company_address,
    company_wilaya: row.company_wilaya,
    company_email: row.company_email,
    pdf_display_filename:
      row.pdf_display_filename ||
      buildInvoiceDisplayFilename(row.invoice_number, row.company_name),
    pdf_size_bytes: row.pdf_size_bytes,
    admin_seen_at: row.admin_seen_at ?? null,
    created_by_name: row.created_by_name,
    sent_by_name: row.sent_by_name,
    sent_at: row.sent_at,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function loadMaintenanceTarget(orderId: string): OrderTargetRow | undefined {
  const row = db
    .prepare(
      `SELECT o.id, o.serial_number, o.company_id, o.status, o.is_disabled,
              c.name AS company_name, c.address AS company_address, c.wilaya_code AS company_wilaya_code,
              c.email AS company_email, c.phone AS company_phone
       FROM orders o
       JOIN companies c ON c.id = o.company_id
       WHERE o.id = ? AND o.deleted_at IS NULL AND c.deleted_at IS NULL
       LIMIT 1`
    )
    .get(orderId) as
    | {
        id: string;
        serial_number: string;
        company_id: string;
        status: string;
        is_disabled: number;
        company_name: string;
        company_address: string;
        company_wilaya_code: string;
        company_email: string;
        company_phone: string;
      }
    | undefined;

  if (!row) return undefined;
  return {
    source: 'maintenance',
    targetId: row.id,
    forcedOperationType: 'maintenance',
    serial_number: row.serial_number,
    company_id: row.company_id,
    isDelivered: row.status === 'delivered',
    isDisabled: row.is_disabled === 1,
    company_name: row.company_name,
    company_address: row.company_address,
    company_wilaya_code: row.company_wilaya_code,
    company_email: row.company_email,
    company_phone: row.company_phone,
  };
}

function loadCylinderOrderTarget(cylinderOrderId: string): OrderTargetRow | undefined {
  const row = db
    .prepare(
      `SELECT co.id, co.serial_number, co.company_id, co.status,
              co.delivery_status,
              COALESCE(co.delivery_progress, CASE WHEN co.delivery_status = 'delivered' THEN 'delivered' ELSE 'preparing' END) AS delivery_progress,
              c.name AS company_name, c.address AS company_address, c.wilaya_code AS company_wilaya_code,
              c.email AS company_email, c.phone AS company_phone
       FROM cylinder_orders co
       JOIN companies c ON c.id = co.company_id
       WHERE co.id = ? AND co.deleted_at IS NULL AND c.deleted_at IS NULL
       LIMIT 1`
    )
    .get(cylinderOrderId) as
    | {
        id: string;
        serial_number: string;
        company_id: string;
        status: string;
        delivery_status: string;
        delivery_progress: string;
        company_name: string;
        company_address: string;
        company_wilaya_code: string;
        company_email: string;
        company_phone: string;
      }
    | undefined;

  if (!row) return undefined;
  return {
    source: 'cylinder_sale',
    targetId: row.id,
    forcedOperationType: 'sale',
    serial_number: row.serial_number,
    company_id: row.company_id,
    isDelivered:
      row.status === 'confirmed' &&
      (row.delivery_status === 'delivered' || row.delivery_progress === 'delivered'),
    isDisabled: row.status === 'rejected',
    company_name: row.company_name,
    company_address: row.company_address,
    company_wilaya_code: row.company_wilaya_code,
    company_email: row.company_email,
    company_phone: row.company_phone,
  };
}

function findExistingInvoiceForTarget(target: OrderTargetRow): InvoiceDbRow | undefined {
  if (target.source === 'maintenance') {
    return db
      .prepare(`SELECT * FROM invoices WHERE order_id = ? LIMIT 1`)
      .get(target.targetId) as InvoiceDbRow | undefined;
  }
  return db
    .prepare(`SELECT * FROM invoices WHERE cylinder_order_id = ? LIMIT 1`)
    .get(target.targetId) as InvoiceDbRow | undefined;
}

function resolvePrefillItemsForCylinderOrder(cylinderOrderId: string): InvoicePrefillLineItem[] {
  const orderItems = db
    .prepare(
      `SELECT i.catalog_code, i.cylinder_name, i.category, i.quantity, i.unit_price_dzd
       FROM cylinder_order_items i
       LEFT JOIN cylinder_catalog c ON c.code = i.catalog_code
       WHERE i.cylinder_order_id = ?
       ORDER BY COALESCE(c.sort_order, 999) ASC, i.cylinder_name ASC`
    )
    .all(cylinderOrderId) as Array<{
    catalog_code: string;
    cylinder_name: string;
    category: string;
    quantity: number;
    unit_price_dzd: number;
  }>;

  if (orderItems.length === 0) return [];

  const allTypes = db
    .prepare(`SELECT id, name, sort_order, is_active FROM invoice_extinguisher_types ORDER BY sort_order ASC`)
    .all() as unknown as InvoiceExtinguisherType[];

  const byId = new Map(allTypes.map((t) => [t.id, t]));
  const byNameLower = new Map(allTypes.map((t) => [t.name.trim().toLowerCase(), t]));
  const usedIds = new Set<string>();

  const prefill: InvoicePrefillLineItem[] = [];

  for (const item of orderItems) {
    const mappedId = CYLINDER_CODE_TO_INVOICE_TYPE_ID[item.catalog_code];
    let matched: InvoiceExtinguisherType | undefined = mappedId ? byId.get(mappedId) : undefined;

    if (!matched) {
      matched = byNameLower.get(item.cylinder_name.trim().toLowerCase());
    }

    if (!matched) {
      // Fallback: derive standard Extincteur PG / CO2 / EP name & check catalog
      const weightMatch = item.cylinder_name.match(/(\d+)\s*kg/i);
      const weightStr = weightMatch ? `${weightMatch[1]}KG` : '';
      const prefix =
        item.category === 'co2' ? 'CO2' : item.category === 'eau' ? 'EP' : 'PG';
      const candidateName = weightStr
        ? `Extincteur ${prefix} ${weightStr}`
        : `Extincteur ${item.cylinder_name}`.trim();
      matched = byNameLower.get(candidateName.toLowerCase());

      if (!matched) {
        const now = new Date().toISOString();
        const maxOrder = (
          db
            .prepare(`SELECT COALESCE(MAX(sort_order), 0) AS maxOrder FROM invoice_extinguisher_types`)
            .get() as { maxOrder: number }
        ).maxOrder;
        const newId = `ext_${crypto.randomUUID().slice(0, 8)}`;
        const insertRes = db.prepare(
          `INSERT OR IGNORE INTO invoice_extinguisher_types (id, name, sort_order, is_active, created_at, updated_at)
           VALUES (?, ?, ?, 1, ?, ?)`
        ).run(newId, candidateName, Number(maxOrder || 0) + 1, now, now);

        if (insertRes.changes > 0) {
          resequenceInvoiceExtinguisherTypes();
        }

        const reloaded = db
          .prepare(`SELECT id, name, sort_order, is_active FROM invoice_extinguisher_types WHERE LOWER(TRIM(name)) = ? LIMIT 1`)
          .get(candidateName.toLowerCase()) as InvoiceExtinguisherType | undefined;
        if (reloaded) {
          matched = reloaded;
          byId.set(reloaded.id, reloaded);
          byNameLower.set(reloaded.name.trim().toLowerCase(), reloaded);
        }
      }
    }

    if (!matched || usedIds.has(matched.id)) {
      continue;
    }
    usedIds.add(matched.id);

    const qty = Math.max(1, Math.trunc(Number(item.quantity) || 1));
    const unitCentimes = Math.max(0, Math.round(Number(item.unit_price_dzd || 0) * 100));

    prefill.push({
      extinguisherTypeId: matched.id,
      typeName: matched.name,
      quantity: qty,
      unitPriceCentimes: unitCentimes,
    });
  }

  return [...prefill].sort((a, b) =>
    compareExtinguisherNames(
      { name: a.typeName, id: a.extinguisherTypeId },
      { name: b.typeName, id: b.extinguisherTypeId }
    )
  );
}

function validateAndComputePayload(
  body: unknown,
  forcedOperationType: InvoiceOperationType,
  options?: { requireDetails?: boolean }
):
  | {
      ok: true;
      operationType: InvoiceOperationType;
      taxMode: InvoiceTaxMode;
      tvaRate: number;
      items: InvoiceLineItem[];
      montantHtCentimes: number;
      tvaCentimes: number;
      totalTtcCentimes: number;
      amountWordsFr: string;
      hasDate: boolean | null;
      invoiceDate: string | null;
      invoiceNumber: string | null;
      manualNumberSet: boolean;
    }
  | { ok: false; error: string; messageAr: string; messageFr: string } {
  const requireDetails = Boolean(options?.requireDetails);
  const data = (body && typeof body === 'object' ? body : {}) as {
    taxMode?: unknown;
    tvaRate?: unknown;
    items?: unknown;
    dateMode?: unknown;
    invoiceDate?: unknown;
    invoiceNumberSeq?: unknown;
  };

  // Strict enforcement: operation type comes exclusively from the context (maintenance vs cylinder_sale)
  const operationType: InvoiceOperationType = forcedOperationType;

  const taxMode = data.taxMode === 'ht' ? 'ht' : data.taxMode === 'ttc' ? 'ttc' : null;
  if (!taxMode) {
    return {
      ok: false,
      error: 'INVALID_TAX_MODE',
      messageAr: 'يرجى تحديد نظام الرسوم (بالرسوم أو دون رسوم).',
      messageFr: 'Veuillez choisir le régime fiscal (Avec TVA ou Hors Taxes).',
    };
  }

  let parsedHasDate: boolean | null = null;
  let parsedInvoiceDate: string | null = null;
  if (requireDetails || data.dateMode !== undefined || data.invoiceDate !== undefined) {
    const mode =
      data.dateMode === 'without_date'
        ? 'without_date'
        : data.dateMode === 'with_date'
        ? 'with_date'
        : null;
    if (!mode) {
      return {
        ok: false,
        error: 'INVALID_DATE_MODE',
        messageAr: 'يرجى تحديد خيار الموعد (بالموعد أو دون موعد).',
        messageFr: 'Veuillez choisir l’option de date (Avec date ou Sans date).',
      };
    }
    if (mode === 'with_date') {
      const cleanDate = typeof data.invoiceDate === 'string' ? data.invoiceDate.trim() : '';
      if (!isValidIsoDateString(cleanDate)) {
        return {
          ok: false,
          error: 'INVALID_INVOICE_DATE',
          messageAr: 'يرجى تحديد تاريخ صحيح للفاتورة.',
          messageFr: 'Veuillez saisir une date de facture valide.',
        };
      }
      parsedHasDate = true;
      parsedInvoiceDate = cleanDate;
    } else {
      parsedHasDate = false;
      parsedInvoiceDate = '';
    }
  }

  let parsedInvoiceNumber: string | null = null;
  let manualNumberSet = false;
  if (requireDetails || data.invoiceNumberSeq !== undefined) {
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
    // Year is strictly locked server-side to current year
    const lockedCurrentYear = getTimestampParts().date.slice(0, 4);
    parsedInvoiceNumber = `${cleanSeq}/${lockedCurrentYear}`;
    manualNumberSet = true;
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

  if (!Array.isArray(data.items) || data.items.length === 0 || data.items.length > 200) {
    return {
      ok: false,
      error: 'INVALID_INVOICE_ITEMS',
      messageAr: 'يجب إضافة نوع واحد على الأقل من قارورات الإطفاء داخل الفاتورة.',
      messageFr: 'La facture doit contenir au moins un type d’extincteur.',
    };
  }

  const allTypes = db
    .prepare(`SELECT id, name, sort_order, is_active FROM invoice_extinguisher_types`)
    .all() as unknown as InvoiceExtinguisherType[];
  const typesById = new Map(allTypes.map((t) => [t.id, t]));
  const typesByNameLower = new Map(allTypes.map((t) => [t.name.trim().toLowerCase(), t]));

  const seenTypeIds = new Set<string>();
  const seenNamesLower = new Set<string>();
  const validatedRawItems: Array<{
    extinguisherTypeId: string;
    typeName: string;
    quantity: number;
    unitPriceCentimes: number;
  }> = [];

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

    const rawId = typeof itemObj.extinguisherTypeId === 'string' ? itemObj.extinguisherTypeId.trim() : '';
    const rawName = typeof itemObj.typeName === 'string' ? itemObj.typeName.trim() : '';

    const catalogMatch =
      (rawId ? typesById.get(rawId) : undefined) ||
      (rawName ? typesByNameLower.get(rawName.toLowerCase()) : undefined);

    if (!catalogMatch) {
      return {
        ok: false,
        error: 'UNKNOWN_EXTINGUISHER_TYPE',
        messageAr: `نوع القارورة في السطر رقم ${i + 1} غير معرف في قائمة الأنواع.`,
        messageFr: `Type d’extincteur inconnu à la ligne n° ${i + 1}.`,
      };
    }

    const normalizedNameLower = catalogMatch.name.trim().toLowerCase();
    if (seenTypeIds.has(catalogMatch.id) || seenNamesLower.has(normalizedNameLower)) {
      return {
        ok: false,
        error: 'DUPLICATE_EXTINGUISHER_TYPE',
        messageAr: `لا يمكن اختيار نفس نوع القارورة (${catalogMatch.name}) مرتين داخل الفاتورة الواحدة.`,
        messageFr: `Impossible de sélectionner le même type (${catalogMatch.name}) deux fois dans une facture.`,
      };
    }
    seenTypeIds.add(catalogMatch.id);
    seenNamesLower.add(normalizedNameLower);

    const qty = parseQuantityInt(itemObj.quantity);
    if (qty === null) {
      return {
        ok: false,
        error: 'INVALID_QUANTITY',
        messageAr: `الكمية الخاصة بـ «${catalogMatch.name}» يجب أن تكون عدداً صحيحاً موجباً (1 فأكثر).`,
        messageFr: `La quantité pour « ${catalogMatch.name} » doit être un entier positif (>= 1).`,
      };
    }

    let unitCentimes: number | null = null;
    if (typeof itemObj.unitPriceCentimes === 'number' && Number.isSafeInteger(itemObj.unitPriceCentimes) && itemObj.unitPriceCentimes > 0) {
      unitCentimes = itemObj.unitPriceCentimes;
    } else if (itemObj.unitPrice !== undefined) {
      unitCentimes = parsePriceInputToCentimes(itemObj.unitPrice as string | number);
    }

    if (unitCentimes === null || unitCentimes <= 0) {
      return {
        ok: false,
        error: 'INVALID_UNIT_PRICE',
        messageAr: `يرجى إدخال سعر وحدوي صالح وأكبر من الصفر لـ «${catalogMatch.name}».`,
        messageFr: `Veuillez saisir un prix unitaire valide (> 0) pour « ${catalogMatch.name} ».`,
      };
    }

    validatedRawItems.push({
      extinguisherTypeId: catalogMatch.id,
      typeName: catalogMatch.name,
      quantity: qty,
      unitPriceCentimes: unitCentimes,
    });
  }

  const computed = computeInvoiceTotals({
    items: validatedRawItems,
    taxMode,
    tvaRate: parsedTvaRate,
  });

  if (computed.montantHtCentimes <= 0 || computed.totalTtcCentimes <= 0) {
    return {
      ok: false,
      error: 'INVALID_TOTALS',
      messageAr: 'إجمالي الفاتورة يجب أن يكون أكبر من الصفر.',
      messageFr: 'Le total de la facture doit être supérieur à zéro.',
    };
  }

  return {
    ok: true,
    operationType,
    taxMode: computed.taxMode,
    tvaRate: computed.tvaRate,
    items: computed.items,
    montantHtCentimes: computed.montantHtCentimes,
    tvaCentimes: computed.tvaCentimes,
    totalTtcCentimes: computed.totalTtcCentimes,
    amountWordsFr: computed.amountWordsFr,
    hasDate: parsedHasDate,
    invoiceDate: parsedInvoiceDate,
    invoiceNumber: parsedInvoiceNumber,
    manualNumberSet,
  };
}

function handleDraftSaveError(err: unknown, res: Response): boolean {
  if (err instanceof InvoiceConflictError) {
    res.status(err.status).json({
      error: err.code,
      messageAr: err.messageAr,
      messageFr: err.messageFr,
    });
    return true;
  }
  const sqliteCode = (err as { code?: string })?.code;
  if (sqliteCode === 'SQLITE_CONSTRAINT_UNIQUE') {
    res.status(409).json({
      error: 'DUPLICATE_INVOICE_NUMBER',
      messageAr: 'رقم الفاتورة المدخل مستخدم مسبقاً في فاتورة أخرى. يرجى اختيار رقم مختلف.',
      messageFr: 'Ce numéro de facture est déjà utilisé par une autre facture.',
    });
    return true;
  }
  return false;
}

function saveDraftInvoiceToDb(params: {
  target: OrderTargetRow;
  existing: InvoiceDbRow | undefined;
  validated: Extract<ReturnType<typeof validateAndComputePayload>, { ok: true }>;
  userId: string | null;
  userName: string;
}): InvoiceDbRow {
  const { date: todayYmd, iso: nowIso } = getTimestampParts();
  const yearStr = todayYmd.slice(0, 4);
  const companyWilaya = formatWilayaLabelForInvoice(params.target.company_wilaya_code);
  const itemsJson = JSON.stringify(params.validated.items);

  return db.transaction(() => {
    const invoiceId = params.existing?.id || crypto.randomUUID();
    let invoiceNumber: string;
    let manualNumberSet: number;

    if (params.validated.manualNumberSet && params.validated.invoiceNumber) {
      const duplicate = db
        .prepare(`SELECT id FROM invoices WHERE invoice_number = ? AND id != ? LIMIT 1`)
        .get(params.validated.invoiceNumber, invoiceId) as { id: string } | undefined;
      if (duplicate) {
        throw new InvoiceConflictError(
          'DUPLICATE_INVOICE_NUMBER',
          `رقم الفاتورة (${params.validated.invoiceNumber}) مستخدم مسبقاً في فاتورة أخرى. يرجى إدخال رقم مختلف.`,
          `Le numéro de facture (${params.validated.invoiceNumber}) est déjà utilisé par une autre facture.`
        );
      }
      invoiceNumber = params.validated.invoiceNumber;
      manualNumberSet = 1;
    } else if (params.existing) {
      invoiceNumber = params.existing.invoice_number;
      manualNumberSet =
        params.existing.manual_number_set !== 0 &&
        !/^DRAFT-/i.test(String(params.existing.invoice_number || ''))
          ? 1
          : 0;
    } else {
      invoiceNumber = `DRAFT-${invoiceId.slice(0, 8).toUpperCase()}/${yearStr}`;
      manualNumberSet = 0;
    }

    let hasDateInt: number;
    let invoiceDateStr: string;
    if (params.validated.hasDate !== null) {
      hasDateInt = params.validated.hasDate ? 1 : 0;
      invoiceDateStr = params.validated.hasDate ? params.validated.invoiceDate || todayYmd : '';
    } else if (params.existing) {
      hasDateInt = params.existing.has_date === 0 ? 0 : 1;
      invoiceDateStr =
        params.existing.has_date === 0 ? '' : params.existing.invoice_date || todayYmd;
    } else {
      hasDateInt = 0;
      invoiceDateStr = '';
    }

    const displayFilename = buildInvoiceDisplayFilename(
      invoiceNumber,
      params.target.company_name
    );

    if (params.existing) {
      db.prepare(
        `UPDATE invoices
         SET invoice_number = ?,
             operation_type = ?,
             tax_mode = ?,
             tva_rate = ?,
             items_json = ?,
             montant_ht_centimes = ?,
             tva_centimes = ?,
             total_ttc_centimes = ?,
             amount_words_fr = ?,
             invoice_date = ?,
             has_date = ?,
             manual_number_set = ?,
             company_name = ?,
             company_address = ?,
             company_wilaya = ?,
             company_email = ?,
             pdf_display_filename = ?,
             updated_at = ?
         WHERE id = ? AND status = 'draft'`
      ).run(
        invoiceNumber,
        params.validated.operationType,
        params.validated.taxMode,
        params.validated.tvaRate,
        itemsJson,
        params.validated.montantHtCentimes,
        params.validated.tvaCentimes,
        params.validated.totalTtcCentimes,
        params.validated.amountWordsFr,
        invoiceDateStr,
        hasDateInt,
        manualNumberSet,
        params.target.company_name,
        params.target.company_address,
        companyWilaya,
        params.target.company_email,
        displayFilename,
        nowIso,
        params.existing.id
      );
    } else {
      const orderIdCol = params.target.source === 'maintenance' ? params.target.targetId : null;
      const cylinderOrderIdCol = params.target.source === 'cylinder_sale' ? params.target.targetId : null;

      db.prepare(
        `INSERT INTO invoices (
           id, invoice_number, order_id, cylinder_order_id, order_source, company_id,
           operation_type, status, tax_mode, tva_rate, items_json,
           montant_ht_centimes, tva_centimes, total_ttc_centimes, amount_words_fr,
           invoice_date, has_date, manual_number_set, company_name, company_address, company_wilaya, company_email,
           pdf_display_filename, created_by_user_id, created_by_name, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        invoiceId,
        invoiceNumber,
        orderIdCol,
        cylinderOrderIdCol,
        params.target.source,
        params.target.company_id,
        params.validated.operationType,
        params.validated.taxMode,
        params.validated.tvaRate,
        itemsJson,
        params.validated.montantHtCentimes,
        params.validated.tvaCentimes,
        params.validated.totalTtcCentimes,
        params.validated.amountWordsFr,
        invoiceDateStr,
        hasDateInt,
        manualNumberSet,
        params.target.company_name,
        params.target.company_address,
        companyWilaya,
        params.target.company_email,
        displayFilename,
        params.userId,
        params.userName,
        nowIso,
        nowIso
      );
    }

    // Keep normalized invoice_items synchronized
    db.prepare(`DELETE FROM invoice_items WHERE invoice_id = ?`).run(invoiceId);
    const insertLine = db.prepare(
      `INSERT INTO invoice_items (
         id, invoice_id, ref_num, extinguisher_type_id, type_name,
         quantity, unit_price_centimes, line_total_centimes
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const item of params.validated.items) {
      insertLine.run(
        crypto.randomUUID(),
        invoiceId,
        item.refNum,
        item.extinguisherTypeId,
        item.typeName,
        item.quantity,
        item.unitPriceCentimes,
        item.lineTotalCentimes
      );
    }

    return db
      .prepare(`SELECT * FROM invoices WHERE id = ? LIMIT 1`)
      .get(invoiceId) as unknown as InvoiceDbRow;
  })();
}

// Shared handlers for both Maintenance Orders & Cylinder Sale Orders
function handleGetTargetInvoice(target: OrderTargetRow | undefined, res: Response) {
  if (!target) {
    res.status(404).json({
      error: 'ORDER_NOT_FOUND',
      messageAr: 'الطلب غير موجود.',
      messageFr: 'Commande introuvable.',
    });
    return;
  }

  const row = findExistingInvoiceForTarget(target);
  const prefillItems =
    !row && target.source === 'cylinder_sale'
      ? resolvePrefillItemsForCylinderOrder(target.targetId)
      : [];

  const { date: todayYmd } = getTimestampParts();
  const currentYear = todayYmd.slice(0, 4);

  res.setHeader('Cache-Control', 'private, no-store, max-age=0');
  res.json({
    invoice: row ? serializeInvoiceRow(row) : null,
    prefillItems,
    todayYmd,
    currentYear,
    orderEligible: target.isDelivered && !target.isDisabled,
    companyEmail: target.company_email,
    verifiedByServer: true,
  });
}

function handleSaveTargetDraft(
  target: OrderTargetRow | undefined,
  req: Request,
  res: Response
) {
  if (!target) {
    res.status(404).json({
      error: 'ORDER_NOT_FOUND',
      messageAr: 'الطلب غير موجود.',
      messageFr: 'Commande introuvable.',
    });
    return;
  }

  if (!target.isDelivered) {
    res.status(409).json({
      error: 'ORDER_NOT_DELIVERED',
      messageAr: 'يُتاح إنشاء الفاتورة فقط بعد وصول الطلب إلى مرحلة «تم التسليم».',
      messageFr: 'La facturation est disponible uniquement après le statut « Livrée ».',
    });
    return;
  }

  if (target.isDisabled) {
    res.status(409).json({
      error: 'ORDER_DISABLED',
      messageAr: 'هذا الطلب غير متاح أو مرفوض حالياً ولا يمكن إنشاء فاتورة له.',
      messageFr: 'Cette commande n’est pas éligible à la facturation.',
    });
    return;
  }

  const existing = findExistingInvoiceForTarget(target);
  if (existing && existing.status === 'sent') {
    res.status(409).json({
      error: 'INVOICE_ALREADY_SENT',
      alreadySent: true,
      invoice: serializeInvoiceRow(existing),
      messageAr: `تم إرسال الفاتورة مسبقاً إلى (${existing.company_email}) ولا يمكن تعديلها أو إعادة إرسالها.`,
      messageFr: `Cette facture a déjà été envoyée à (${existing.company_email}) et ne peut plus être modifiée.`,
    });
    return;
  }

  const validated = validateAndComputePayload(req.body, target.forcedOperationType);
  if (!validated.ok) {
    res.status(400).json({
      error: validated.error,
      messageAr: validated.messageAr,
      messageFr: validated.messageFr,
    });
    return;
  }

  let saved: InvoiceDbRow;
  try {
    saved = saveDraftInvoiceToDb({
      target,
      existing,
      validated,
      userId: req.user?.id ?? null,
      userName: req.user?.full_name ?? 'الإدارة',
    });
  } catch (err) {
    if (handleDraftSaveError(err, res)) return;
    throw err;
  }

  invalidateAdminCache(['overview']);
  broadcastToAdmins('invoice:updated', {
    orderId: target.source === 'maintenance' ? target.targetId : undefined,
    cylinderOrderId: target.source === 'cylinder_sale' ? target.targetId : undefined,
    invoiceId: saved.id,
    invoiceNumber: saved.invoice_number,
  });

  res.json({
    invoice: serializeInvoiceRow(saved),
  });
}

async function handlePreviewTargetInvoice(
  target: OrderTargetRow | undefined,
  req: Request,
  res: Response
) {
  if (!target) {
    res.status(404).json({
      error: 'ORDER_NOT_FOUND',
      messageAr: 'الطلب غير موجود.',
      messageFr: 'Commande introuvable.',
    });
    return;
  }

  const reqBody = (req.body && typeof req.body === 'object' ? req.body : {}) as {
    items?: unknown;
    withoutStamp?: unknown;
    includePrintPages?: unknown;
  };
  const withoutStamp = reqBody.withoutStamp === true;
  const includePrintPages = reqBody.includePrintPages === true;

  let existing = findExistingInvoiceForTarget(target);

  if (existing?.status === 'sent') {
    const serialized = serializeInvoiceRow(existing);
    const buildPdfArgs = (stampPng: Buffer | null) => ({
      invoiceNumber: serialized.invoice_number,
      invoiceDateDmy: serialized.invoice_date_dmy,
      hasDate: serialized.has_date,
      operationType: serialized.operation_type,
      companyName: serialized.company_name,
      companyAddress: serialized.company_address,
      companyWilaya: serialized.company_wilaya,
      items: serialized.items,
      taxMode: serialized.tax_mode,
      tvaRate: serialized.tva_rate,
      montantHtCentimes: serialized.montant_ht_centimes,
      tvaCentimes: serialized.tva_centimes,
      totalTtcCentimes: serialized.total_ttc_centimes,
      amountWordsFr: serialized.amount_words_fr,
      stampSignaturePng: stampPng,
    });

    if (withoutStamp) {
      const unstampedPdf = await generateInvoicePdf(buildPdfArgs(null));
      const unstampedPages = await renderPdfBufferToPngDataUrls(unstampedPdf);
      res.json({
        invoice: serialized,
        pages: unstampedPages,
        pageCount: unstampedPages.length,
        pdfSizeBytes: unstampedPdf.length,
      });
      return;
    }

    const stampBuf = loadStampSignatureBuffer();
    let pdfBuffer: Buffer | null = null;
    if (existing.pdf_storage_filename) {
      const archivedPath = getInvoicePdfFilePath(existing.pdf_storage_filename);
      if (archivedPath && fs.existsSync(archivedPath)) {
        pdfBuffer = fs.readFileSync(archivedPath);
      }
    }
    if (!pdfBuffer) {
      pdfBuffer = await generateInvoicePdf(buildPdfArgs(stampBuf));
    }

    const pages = await renderPdfBufferToPngDataUrls(pdfBuffer);
    let printPages: string[] | undefined;
    if (includePrintPages) {
      const unstampedPdf = await generateInvoicePdf(buildPdfArgs(null));
      printPages = await renderPdfBufferToPngDataUrls(unstampedPdf);
    }

    res.json({
      invoice: serialized,
      pages,
      ...(printPages ? { printPages } : {}),
      pageCount: pages.length,
      pdfSizeBytes: pdfBuffer.length,
    });
    return;
  }

  if (!target.isDelivered || target.isDisabled) {
    res.status(409).json({
      error: 'ORDER_NOT_DELIVERED',
      messageAr: 'يُتاح معاينة الفاتورة فقط بعد وصول الطلب إلى مرحلة «تم التسليم».',
      messageFr: 'L’aperçu de la facture est disponible uniquement après livraison.',
    });
    return;
  }

  const hasBodyItems = Array.isArray(reqBody.items);

  if (hasBodyItems) {
    const validated = validateAndComputePayload(req.body, target.forcedOperationType, {
      requireDetails: true,
    });
    if (!validated.ok) {
      res.status(400).json({
        error: validated.error,
        messageAr: validated.messageAr,
        messageFr: validated.messageFr,
      });
      return;
    }
    try {
      existing = saveDraftInvoiceToDb({
        target,
        existing,
        validated,
        userId: req.user?.id ?? null,
        userName: req.user?.full_name ?? 'الإدارة',
      });
    } catch (err) {
      if (handleDraftSaveError(err, res)) return;
      throw err;
    }
  } else if (!existing) {
    res.status(404).json({
      error: 'INVOICE_DRAFT_NOT_FOUND',
      messageAr: 'يرجى إدخال بيانات الفاتورة أولاً قبل المعاينة.',
      messageFr: 'Veuillez d’abord saisir les données de la facture.',
    });
    return;
  }

  const serialized = serializeInvoiceRow(existing);
  const buildPdfArgs = (stampPng: Buffer | null) => ({
    invoiceNumber: serialized.invoice_number,
    invoiceDateDmy: serialized.invoice_date_dmy,
    hasDate: serialized.has_date,
    operationType: serialized.operation_type,
    companyName: serialized.company_name,
    companyAddress: serialized.company_address,
    companyWilaya: serialized.company_wilaya,
    items: serialized.items,
    taxMode: serialized.tax_mode,
    tvaRate: serialized.tva_rate,
    montantHtCentimes: serialized.montant_ht_centimes,
    tvaCentimes: serialized.tva_centimes,
    totalTtcCentimes: serialized.total_ttc_centimes,
    amountWordsFr: serialized.amount_words_fr,
    stampSignaturePng: stampPng,
  });

  if (withoutStamp) {
    const unstampedPdf = await generateInvoicePdf(buildPdfArgs(null));
    const unstampedPages = await renderPdfBufferToPngDataUrls(unstampedPdf);
    res.json({
      invoice: serialized,
      pages: unstampedPages,
      pageCount: unstampedPages.length,
      pdfSizeBytes: unstampedPdf.length,
    });
    return;
  }

  const stampBuf = loadStampSignatureBuffer();
  const pdfBuffer = await generateInvoicePdf(buildPdfArgs(stampBuf));
  const pages = await renderPdfBufferToPngDataUrls(pdfBuffer);

  let printPages: string[] | undefined;
  if (includePrintPages) {
    const unstampedPdf = await generateInvoicePdf(buildPdfArgs(null));
    printPages = await renderPdfBufferToPngDataUrls(unstampedPdf);
  }

  res.json({
    invoice: serialized,
    pages,
    ...(printPages ? { printPages } : {}),
    pageCount: pages.length,
    pdfSizeBytes: pdfBuffer.length,
  });
}

async function handleSendTargetInvoice(
  lockKey: string,
  targetLoader: () => OrderTargetRow | undefined,
  req: Request,
  res: Response
) {
  if (sendingInvoiceLocks.has(lockKey)) {
    res.status(409).json({
      error: 'INVOICE_SEND_IN_PROGRESS',
      messageAr: 'جاري إرسال هذه الفاتورة حالياً، يرجى الانتظار لحظة.',
      messageFr: 'L’envoi de cette facture est déjà en cours, veuillez patienter.',
    });
    return;
  }

  sendingInvoiceLocks.add(lockKey);
  try {
    const target = targetLoader();
    if (!target) {
      res.status(404).json({
        error: 'ORDER_NOT_FOUND',
        messageAr: 'الطلب غير موجود.',
        messageFr: 'Commande introuvable.',
      });
      return;
    }

    if (!target.isDelivered) {
      res.status(409).json({
        error: 'ORDER_NOT_DELIVERED',
        messageAr: 'لا يمكن إرسال الفاتورة إلا بعد تأكيد حالة «تم التسليم».',
        messageFr: 'La facture ne peut être envoyée qu’après le statut « Livrée ».',
      });
      return;
    }

    if (target.isDisabled) {
      res.status(409).json({
        error: 'ORDER_DISABLED',
        messageAr: 'هذا الطلب غير متاح حالياً ولا يمكن إرسال فاتورته.',
        messageFr: 'Cette commande n’est pas éligible à l’envoi.',
      });
      return;
    }

    let invoiceRow = findExistingInvoiceForTarget(target);

    if (invoiceRow && invoiceRow.status === 'sent') {
      res.status(409).json({
        error: 'INVOICE_ALREADY_SENT',
        alreadySent: true,
        invoice: serializeInvoiceRow(invoiceRow),
        messageAr: `تم التأكد عبر الخادم: تم إرسال هذه الفاتورة (رقم ${invoiceRow.invoice_number}) مسبقاً إلى (${invoiceRow.company_email}) ولا يمكن إعادة إرسالها مرة أخرى.`,
        messageFr: `Vérifié par le serveur : cette facture (${invoiceRow.invoice_number}) a déjà été envoyée à (${invoiceRow.company_email}) et ne peut plus être renvoyée.`,
      });
      return;
    }

    if (req.body && typeof req.body === 'object' && Array.isArray((req.body as { items?: unknown }).items)) {
      const validated = validateAndComputePayload(req.body, target.forcedOperationType, {
        requireDetails: true,
      });
      if (!validated.ok) {
        res.status(400).json({
          error: validated.error,
          messageAr: validated.messageAr,
          messageFr: validated.messageFr,
        });
        return;
      }
      try {
        invoiceRow = saveDraftInvoiceToDb({
          target,
          existing: invoiceRow,
          validated,
          userId: req.user?.id ?? null,
          userName: req.user?.full_name ?? 'الإدارة',
        });
      } catch (err) {
        if (handleDraftSaveError(err, res)) return;
        throw err;
      }
    }

    if (!invoiceRow) {
      res.status(404).json({
        error: 'INVOICE_DRAFT_NOT_FOUND',
        messageAr: 'يرجى إعداد بيانات الفاتورة أولاً قبل الإرسال.',
        messageFr: 'Veuillez d’abord préparer la facture avant de l’envoyer.',
      });
      return;
    }

    if (
      invoiceRow.manual_number_set === 0 ||
      /^DRAFT-/i.test(String(invoiceRow.invoice_number || ''))
    ) {
      res.status(400).json({
        error: 'INVALID_INVOICE_NUMBER',
        messageAr: 'يرجى تحديد رقم الفاتورة يدوياً قبل الإرسال.',
        messageFr: 'Veuillez saisir le numéro de facture avant l’envoi.',
      });
      return;
    }

    const recipientEmail = String(target.company_email || '').trim();
    if (!isValidStrictEmail(recipientEmail)) {
      res.status(400).json({
        error: 'COMPANY_EMAIL_INVALID',
        messageAr: 'البريد الإلكتروني المسجل للمؤسسة غير صالح أو غير متوفر.',
        messageFr: 'L’adresse e-mail de l’entreprise est invalide ou manquante.',
      });
      return;
    }

    const items = parseInvoiceItemsJson(invoiceRow.items_json);
    if (items.length === 0) {
      res.status(400).json({
        error: 'EMPTY_INVOICE_ITEMS',
        messageAr: 'الفاتورة فارغة ولا تحتوي على أي أنواع قارورات صالحة.',
        messageFr: 'La facture ne contient aucun article valide.',
      });
      return;
    }

    const { iso: sendIso } = getTimestampParts();
    const hasDate =
      invoiceRow.has_date !== 0 &&
      Boolean(invoiceRow.invoice_date && invoiceRow.invoice_date.trim());
    const effectiveInvoiceDate = hasDate ? invoiceRow.invoice_date.trim() : '';
    const invoiceDateDmy = hasDate ? formatYmdToDmy(effectiveInvoiceDate) : '';
    const companyWilaya = formatWilayaLabelForInvoice(target.company_wilaya_code);
    const displayFilename = buildInvoiceDisplayFilename(
      invoiceRow.invoice_number,
      target.company_name
    );

    let pdfBuffer: Buffer;
    try {
      pdfBuffer = await generateInvoicePdf({
        invoiceNumber: invoiceRow.invoice_number,
        invoiceDateDmy,
        hasDate,
        operationType: invoiceRow.operation_type,
        companyName: target.company_name,
        companyAddress: target.company_address,
        companyWilaya,
        items,
        taxMode: invoiceRow.tax_mode,
        tvaRate: Number(invoiceRow.tva_rate ?? 0),
        montantHtCentimes: Number(invoiceRow.montant_ht_centimes),
        tvaCentimes: Number(invoiceRow.tva_centimes),
        totalTtcCentimes: Number(invoiceRow.total_ttc_centimes),
        amountWordsFr: invoiceRow.amount_words_fr,
        stampSignaturePng: loadStampSignatureBuffer(),
      });
    } catch (pdfErr) {
      res.status(500).json({
        error: 'PDF_GENERATION_FAILED',
        messageAr: 'تعذر إنشاء ملف PDF للفاتورة. يرجى المحاولة مجدداً.',
        messageFr: 'Impossible de générer le fichier PDF de la facture.',
        detail: pdfErr instanceof Error ? pdfErr.message : undefined,
      });
      return;
    }

    try {
      await sendInvoiceEmail({
        recipientEmail,
        companyName: target.company_name,
        invoiceNumber: invoiceRow.invoice_number,
        operationType: invoiceRow.operation_type,
        invoiceDateDmy,
        totalTtcFormatted: formatCentimesFr(Number(invoiceRow.total_ttc_centimes)),
        taxMode: invoiceRow.tax_mode,
        orderSerialNumber: target.serial_number,
        pdfFilename: displayFilename,
        pdfBuffer,
      });
    } catch (mailErr) {
      const code = (mailErr as { code?: string }).code;
      if (code === 'SMTP_NOT_CONFIGURED') {
        res.status(503).json({
          error: 'SMTP_NOT_CONFIGURED',
          messageAr:
            'خدمة إرسال البريد (Gmail SMTP) غير مفعّلة في إعدادات الخادم (SMTP_USER / SMTP_PASS). بقيت الفاتورة محفوظة كمسودة ولم يتم إغلاقها ويمكنك إعادة المحاولة.',
          messageFr:
            'Le service Gmail SMTP n’est pas configuré (SMTP_USER / SMTP_PASS). La facture reste en brouillon et peut être réessayée.',
        });
        return;
      }
      res.status(502).json({
        error: 'EMAIL_DELIVERY_FAILED',
        messageAr:
          'فشل إرسال الفاتورة إلى بريد المؤسسة عبر Gmail. بقيت الفاتورة محفوظة كمسودة دون تكرار رقمها ويمكنك إعادة المحاولة.',
        messageFr:
          'Échec de l’envoi de la facture par Gmail. La facture reste en brouillon et peut être réessayée sans doublon.',
      });
      return;
    }

    fs.mkdirSync(INVOICES_DIR, { recursive: true });
    const storageFilename = `invoice-${invoiceRow.id}.pdf`;
    const targetPath = getInvoicePdfFilePath(storageFilename);
    if (!targetPath) {
      res.status(500).json({
        error: 'INVALID_STORAGE_PATH',
        messageAr: 'تعذر حفظ نسخة الفاتورة في التخزين الدائم.',
        messageFr: 'Impossible d’archiver le fichier PDF de la facture.',
      });
      return;
    }

    const tmpTargetPath = `${targetPath}.tmp-${crypto.randomBytes(6).toString('hex')}`;
    fs.writeFileSync(tmpTargetPath, pdfBuffer, { mode: 0o600 });
    fs.renameSync(tmpTargetPath, targetPath);

    db.prepare(
      `UPDATE invoices
       SET status = 'sent',
           invoice_date = ?,
           has_date = ?,
           company_name = ?,
           company_address = ?,
           company_wilaya = ?,
           company_email = ?,
           pdf_display_filename = ?,
           pdf_storage_filename = ?,
           pdf_size_bytes = ?,
           admin_seen_at = NULL,
           sent_by_user_id = ?,
           sent_by_name = ?,
           sent_at = ?,
           updated_at = ?
       WHERE id = ? AND status = 'draft'`
    ).run(
      effectiveInvoiceDate,
      hasDate ? 1 : 0,
      target.company_name,
      target.company_address,
      companyWilaya,
      recipientEmail,
      displayFilename,
      storageFilename,
      pdfBuffer.length,
      req.user?.id ?? null,
      req.user?.full_name ?? 'الإدارة',
      sendIso,
      sendIso,
      invoiceRow.id
    );

    const finalized = db
      .prepare(`SELECT * FROM invoices WHERE id = ? LIMIT 1`)
      .get(invoiceRow.id) as unknown as InvoiceDbRow;

    invalidateAdminCache(['overview']);
    broadcastToAdmins('invoice:sent', {
      orderId: target.source === 'maintenance' ? target.targetId : undefined,
      cylinderOrderId: target.source === 'cylinder_sale' ? target.targetId : undefined,
      invoiceId: finalized.id,
      invoiceNumber: finalized.invoice_number,
      companyName: finalized.company_name,
    });

    res.json({
      invoice: serializeInvoiceRow(finalized),
      messageAr: `تم إنشاء الفاتورة رقم (${finalized.invoice_number}) وإرسالها بنجاح إلى ${recipientEmail} وإغلاقها نهائياً.`,
      messageFr: `Facture n° ${finalized.invoice_number} générée, envoyée avec succès à ${recipientEmail} et verrouillée définitivement.`,
    });
  } finally {
    sendingInvoiceLocks.delete(lockKey);
  }
}

// ============================================================
// 1. Extensible Extinguisher Types Catalog Management
// ============================================================
function listSortedExtinguisherTypes(activeOnly = false): InvoiceExtinguisherType[] {
  const rows = db
    .prepare(
      `SELECT id, name, sort_order, is_active, created_at, updated_at
       FROM invoice_extinguisher_types
       ${activeOnly ? 'WHERE is_active = 1' : ''}
       ORDER BY sort_order ASC, created_at ASC`
    )
    .all() as unknown as InvoiceExtinguisherType[];
  return sortExtinguisherTypes(rows);
}

adminInvoiceRoutes.get('/extinguisher-types', (req, res) => {
  const activeOnly = req.query.activeOnly === '1' || req.query.activeOnly === 'true';
  res.json({ types: listSortedExtinguisherTypes(activeOnly) });
});

adminInvoiceRoutes.post('/extinguisher-types', (req, res) => {
  const { name } = (req.body || {}) as { name?: unknown };
  const cleanName = typeof name === 'string' ? name.replace(/\s+/g, ' ').trim() : '';
  if (cleanName.length < 2 || cleanName.length > 100) {
    res.status(400).json({
      error: 'INVALID_TYPE_NAME',
      messageAr: 'يرجى إدخال اسم نوع قارورة صالح (من 2 إلى 100 حرف).',
      messageFr: 'Veuillez saisir un nom de type valide (2 à 100 caractères).',
    });
    return;
  }

  const duplicate = db
    .prepare(`SELECT id FROM invoice_extinguisher_types WHERE LOWER(TRIM(name)) = ? LIMIT 1`)
    .get(cleanName.toLowerCase()) as { id: string } | undefined;

  if (duplicate) {
    res.status(409).json({
      error: 'DUPLICATE_TYPE_NAME',
      messageAr: 'يوجد بالفعل نوع قارورة مسجل بهذا الاسم.',
      messageFr: 'Un type d’extincteur porte déjà ce nom.',
    });
    return;
  }

  const maxOrderRow = db
    .prepare(`SELECT COALESCE(MAX(sort_order), 0) AS maxOrder FROM invoice_extinguisher_types`)
    .get() as { maxOrder: number };

  const id = `ext_${crypto.randomUUID().slice(0, 8)}`;
  const now = new Date().toISOString();

  db.prepare(
    `INSERT INTO invoice_extinguisher_types (id, name, sort_order, is_active, created_at, updated_at)
     VALUES (?, ?, ?, 1, ?, ?)`
  ).run(id, cleanName, Number(maxOrderRow.maxOrder || 0) + 1, now, now);

  resequenceInvoiceExtinguisherTypes();

  const created = db
    .prepare(`SELECT * FROM invoice_extinguisher_types WHERE id = ? LIMIT 1`)
    .get(id) as unknown as InvoiceExtinguisherType;

  res.status(201).json({ type: created, types: listSortedExtinguisherTypes(false) });
});

adminInvoiceRoutes.patch('/extinguisher-types/:id', (req, res) => {
  const typeId = String(req.params.id || '').trim();
  const existing = db
    .prepare(`SELECT * FROM invoice_extinguisher_types WHERE id = ? LIMIT 1`)
    .get(typeId) as InvoiceExtinguisherType | undefined;

  if (!existing) {
    res.status(404).json({
      error: 'TYPE_NOT_FOUND',
      messageAr: 'نوع القارورة غير موجود.',
      messageFr: 'Type d’extincteur introuvable.',
    });
    return;
  }

  const body = (req.body || {}) as { name?: unknown; isActive?: unknown; is_active?: unknown };
  let nextName = existing.name;
  let nextActive = existing.is_active;

  if (body.name !== undefined) {
    const cleanName = typeof body.name === 'string' ? body.name.replace(/\s+/g, ' ').trim() : '';
    if (cleanName.length < 2 || cleanName.length > 100) {
      res.status(400).json({
        error: 'INVALID_TYPE_NAME',
        messageAr: 'يرجى إدخال اسم نوع قارورة صالح (من 2 إلى 100 حرف).',
        messageFr: 'Veuillez saisir un nom de type valide (2 à 100 caractères).',
      });
      return;
    }
    const dup = db
      .prepare(
        `SELECT id FROM invoice_extinguisher_types
         WHERE LOWER(TRIM(name)) = ? AND id != ? LIMIT 1`
      )
      .get(cleanName.toLowerCase(), typeId) as { id: string } | undefined;
    if (dup) {
      res.status(409).json({
        error: 'DUPLICATE_TYPE_NAME',
        messageAr: 'يوجد نوع آخر مسجل بهذا الاسم بالفعل.',
        messageFr: 'Un autre type porte déjà ce nom.',
      });
      return;
    }
    nextName = cleanName;
  }

  const rawActiveFlag = body.isActive !== undefined ? body.isActive : body.is_active;
  if (rawActiveFlag !== undefined) {
    nextActive = rawActiveFlag ? 1 : 0;
  }

  const now = new Date().toISOString();
  db.prepare(
    `UPDATE invoice_extinguisher_types
     SET name = ?, is_active = ?, updated_at = ?
     WHERE id = ?`
  ).run(nextName, nextActive, now, typeId);

  if (nextName !== existing.name) {
    resequenceInvoiceExtinguisherTypes();
  }

  const updated = db
    .prepare(`SELECT * FROM invoice_extinguisher_types WHERE id = ? LIMIT 1`)
    .get(typeId) as unknown as InvoiceExtinguisherType;

  res.json({ type: updated, types: listSortedExtinguisherTypes(false) });
});

adminInvoiceRoutes.delete('/extinguisher-types/:id', (req, res) => {
  const typeId = String(req.params.id || '').trim();
  const existing = db
    .prepare(`SELECT * FROM invoice_extinguisher_types WHERE id = ? LIMIT 1`)
    .get(typeId) as InvoiceExtinguisherType | undefined;

  if (!existing) {
    res.status(404).json({ error: 'TYPE_NOT_FOUND' });
    return;
  }

  const usage = db
    .prepare(`SELECT 1 AS used FROM invoice_items WHERE extinguisher_type_id = ? LIMIT 1`)
    .get(typeId) as { used?: number } | undefined;

  if (usage?.used) {
    db.prepare(
      `UPDATE invoice_extinguisher_types SET is_active = 0, updated_at = ? WHERE id = ?`
    ).run(new Date().toISOString(), typeId);
    res.json({
      ok: true,
      deactivated: true,
      deactivatedOnly: true,
      types: listSortedExtinguisherTypes(false),
    });
    return;
  }

  db.prepare(`DELETE FROM invoice_extinguisher_types WHERE id = ?`).run(typeId);
  resequenceInvoiceExtinguisherTypes();
  res.json({ ok: true, deleted: true, types: listSortedExtinguisherTypes(false) });
});

// ============================================================
// 2. Maintenance Orders Invoices (operation_type = 'maintenance' ONLY)
// ============================================================
adminInvoiceRoutes.get('/by-order/:orderId', (req, res) => {
  const orderId = String(req.params.orderId || '').trim();
  handleGetTargetInvoice(loadMaintenanceTarget(orderId), res);
});

adminInvoiceRoutes.put('/by-order/:orderId', (req, res) => {
  const orderId = String(req.params.orderId || '').trim();
  handleSaveTargetDraft(loadMaintenanceTarget(orderId), req, res);
});

adminInvoiceRoutes.post('/by-order/:orderId/preview', async (req, res) => {
  const orderId = String(req.params.orderId || '').trim();
  await handlePreviewTargetInvoice(loadMaintenanceTarget(orderId), req, res);
});

adminInvoiceRoutes.post('/by-order/:orderId/send', async (req, res) => {
  const orderId = String(req.params.orderId || '').trim();
  await handleSendTargetInvoice(
    `maintenance:${orderId}`,
    () => loadMaintenanceTarget(orderId),
    req,
    res
  );
});

// ============================================================
// 3. New Cylinder Sale Orders Invoices (operation_type = 'sale' ONLY, Pre-filled from company order)
// ============================================================
adminInvoiceRoutes.get('/by-cylinder-order/:cylinderOrderId', (req, res) => {
  const cylinderOrderId = String(req.params.cylinderOrderId || '').trim();
  handleGetTargetInvoice(loadCylinderOrderTarget(cylinderOrderId), res);
});

adminInvoiceRoutes.put('/by-cylinder-order/:cylinderOrderId', (req, res) => {
  const cylinderOrderId = String(req.params.cylinderOrderId || '').trim();
  handleSaveTargetDraft(loadCylinderOrderTarget(cylinderOrderId), req, res);
});

adminInvoiceRoutes.post('/by-cylinder-order/:cylinderOrderId/preview', async (req, res) => {
  const cylinderOrderId = String(req.params.cylinderOrderId || '').trim();
  await handlePreviewTargetInvoice(loadCylinderOrderTarget(cylinderOrderId), req, res);
});

adminInvoiceRoutes.post('/by-order/:orderId/print-pdf', async (req, res) => {
  const orderId = String(req.params.orderId || '').trim();
  await handlePrintPdfTargetInvoice(loadMaintenanceTarget(orderId), req, res);
});

adminInvoiceRoutes.post('/by-cylinder-order/:cylinderOrderId/print-pdf', async (req, res) => {
  const cylinderOrderId = String(req.params.cylinderOrderId || '').trim();
  await handlePrintPdfTargetInvoice(loadCylinderOrderTarget(cylinderOrderId), req, res);
});

adminInvoiceRoutes.post('/by-cylinder-order/:cylinderOrderId/send', async (req, res) => {
  const cylinderOrderId = String(req.params.cylinderOrderId || '').trim();
  await handleSendTargetInvoice(
    `cylinder_sale:${cylinderOrderId}`,
    () => loadCylinderOrderTarget(cylinderOrderId),
    req,
    res
  );
});

// ============================================================
// 3b. Sent Invoices Archive Grouped by Company + Seen Tracking
// ============================================================
adminInvoiceRoutes.get('/', (req, res) => {
  const { page, pageSize } = parsePaginationParams(req.query as Record<string, unknown>);
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  const rawYear = typeof req.query.year === 'string' ? req.query.year.replace(/\D/g, '').slice(0, 4) : '';
  const yearFilter = /^\d{1,4}$/.test(rawYear) ? rawYear : '';

  const whereParts = [
    `i.status = 'sent'`,
    `c.deleted_at IS NULL`,
    `(i.order_id IS NULL OR o.deleted_at IS NULL)`,
    `(i.cylinder_order_id IS NULL OR co.deleted_at IS NULL)`,
  ];
  const params: Array<string> = [];

  if (q) {
    const like = `%${q.toLowerCase()}%`;
    whereParts.push(`(LOWER(c.name) LIKE ? OR LOWER(i.company_name) LIKE ?)`);
    params.push(like, like);
  }

  if (yearFilter) {
    const yearLike = `${yearFilter}%`;
    whereParts.push(
      `(substr(i.invoice_date, 1, 4) LIKE ? OR substr(COALESCE(i.sent_at, i.created_at), 1, 4) LIKE ?)`
    );
    params.push(yearLike, yearLike);
  }

  const baseFrom = `
    FROM invoices i
    JOIN companies c ON c.id = i.company_id
    LEFT JOIN orders o ON o.id = i.order_id
    LEFT JOIN cylinder_orders co ON co.id = i.cylinder_order_id
  `;
  const whereSql = `WHERE ${whereParts.join(' AND ')}`;

  const totalsRow = db
    .prepare(
      `SELECT COUNT(DISTINCT i.company_id) AS totalCompanies,
              COUNT(*) AS totalInvoices,
              SUM(CASE WHEN i.operation_type = 'maintenance' THEN 1 ELSE 0 END) AS totalMaintenanceInvoices,
              SUM(CASE WHEN i.operation_type = 'sale' THEN 1 ELSE 0 END) AS totalSaleInvoices,
              SUM(CASE WHEN i.admin_seen_at IS NULL THEN 1 ELSE 0 END) AS totalUnseenInvoices
       ${baseFrom}
       ${whereSql}`
    )
    .get(...params) as {
    totalCompanies: number;
    totalInvoices: number;
    totalMaintenanceInvoices: number | null;
    totalSaleInvoices: number | null;
    totalUnseenInvoices: number | null;
  };

  const pagination = buildPaginationMeta(page, pageSize, Number(totalsRow.totalCompanies || 0));
  const offset = (pagination.page - 1) * pagination.pageSize;

  const companyGroups = db
    .prepare(
      `SELECT i.company_id,
              MAX(c.name) AS company_name,
              MAX(c.phone) AS company_phone,
              MAX(c.email) AS company_email,
              MAX(c.wilaya_code) AS company_wilaya_code,
              MAX(COALESCE(i.sent_at, i.created_at)) AS latest_sent_at,
              COUNT(*) AS invoices_count,
              SUM(CASE WHEN i.operation_type = 'maintenance' THEN 1 ELSE 0 END) AS maintenance_count,
              SUM(CASE WHEN i.operation_type = 'sale' THEN 1 ELSE 0 END) AS sale_count,
              SUM(CASE WHEN i.admin_seen_at IS NULL THEN 1 ELSE 0 END) AS unseen_count
       ${baseFrom}
       ${whereSql}
       GROUP BY i.company_id
       ORDER BY latest_sent_at DESC
       LIMIT ? OFFSET ?`
    )
    .all(...params, pagination.pageSize, offset) as Array<{
    company_id: string;
    company_name: string;
    company_phone: string;
    company_email: string;
    company_wilaya_code: string;
    latest_sent_at: string | null;
    invoices_count: number;
    maintenance_count: number | null;
    sale_count: number | null;
    unseen_count: number | null;
  }>;

  type InvoiceWithSerialRow = InvoiceDbRow & {
    order_serial_number?: string | null;
  };

  let allRows: InvoiceWithSerialRow[] = [];
  if (companyGroups.length > 0) {
    const ids = companyGroups.map((g) => g.company_id);
    const placeholders = ids.map(() => '?').join(', ');
    const rowWhereParts = [
      `i.status = 'sent'`,
      `i.company_id IN (${placeholders})`,
      `(i.order_id IS NULL OR o.deleted_at IS NULL)`,
      `(i.cylinder_order_id IS NULL OR co.deleted_at IS NULL)`,
    ];
    const rowParams: Array<string> = [...ids];
    if (yearFilter) {
      const yearLike = `${yearFilter}%`;
      rowWhereParts.push(
        `(substr(i.invoice_date, 1, 4) LIKE ? OR substr(COALESCE(i.sent_at, i.created_at), 1, 4) LIKE ?)`
      );
      rowParams.push(yearLike, yearLike);
    }

    allRows = db
      .prepare(
        `SELECT i.*,
                COALESCE(o.serial_number, co.serial_number) AS order_serial_number
         FROM invoices i
         LEFT JOIN orders o ON o.id = i.order_id
         LEFT JOIN cylinder_orders co ON co.id = i.cylinder_order_id
         WHERE ${rowWhereParts.join(' AND ')}
         ORDER BY COALESCE(i.sent_at, i.created_at) DESC, i.created_at DESC`
      )
      .all(...rowParams) as unknown as InvoiceWithSerialRow[];
  }

  const maintByCompany = new Map<string, Array<ReturnType<typeof serializeInvoiceRow> & { order_serial_number: string | null }>>();
  const saleByCompany = new Map<string, Array<ReturnType<typeof serializeInvoiceRow> & { order_serial_number: string | null }>>();

  for (const row of allRows) {
    const serialized = {
      ...serializeInvoiceRow(row),
      order_serial_number: row.order_serial_number ?? null,
    };
    const targetMap = row.operation_type === 'sale' ? saleByCompany : maintByCompany;
    const list = targetMap.get(row.company_id) || [];
    list.push(serialized);
    targetMap.set(row.company_id, list);
  }

  const companies = companyGroups.map((group) => ({
    company_id: group.company_id,
    company_name: group.company_name,
    company_phone: group.company_phone,
    company_email: group.company_email,
    company_wilaya_code: group.company_wilaya_code,
    latest_sent_at: group.latest_sent_at,
    invoices_count: Number(group.invoices_count || 0),
    unseen_count: Number(group.unseen_count || 0),
    maintenance_invoices: maintByCompany.get(group.company_id) || [],
    sale_invoices: saleByCompany.get(group.company_id) || [],
  }));

  res.setHeader('Cache-Control', 'private, no-store, max-age=0');
  res.json({
    companies,
    totalInvoices: Number(totalsRow.totalInvoices || 0),
    totalMaintenanceInvoices: Number(totalsRow.totalMaintenanceInvoices || 0),
    totalSaleInvoices: Number(totalsRow.totalSaleInvoices || 0),
    totalUnseenInvoices: Number(totalsRow.totalUnseenInvoices || 0),
    pagination,
  });
});

adminInvoiceRoutes.post('/mark-seen', (_req, res) => {
  const { iso: nowIso } = getTimestampParts();
  const info = db
    .prepare(
      `UPDATE invoices
       SET admin_seen_at = ?
       WHERE status = 'sent' AND admin_seen_at IS NULL`
    )
    .run(nowIso);

  if (info.changes > 0) {
    invalidateAdminCache(['overview']);
    broadcastToAdmins('invoice:seen', { markedCount: info.changes });
  }

  res.json({
    ok: true,
    markedCount: info.changes,
  });
});

// ============================================================
// 3c. Invoice Stamp & Signature Combined PNG Management
// Triple Persistent: SQLite + data/assets + workspace server/persisted-assets
// ============================================================
const PNG_MAGIC_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function readValidPngFile(filePath: string | null): Buffer | null {
  if (!filePath || !fs.existsSync(filePath)) return null;
  try {
    const candidate = fs.readFileSync(filePath);
    if (candidate.length >= 24 && candidate.subarray(0, 8).equals(PNG_MAGIC_BYTES)) {
      return candidate;
    }
  } catch {
    // Ignore file read errors
  }
  return null;
}

function writeAtomicFile(targetDir: string, targetPath: string | null, content: Buffer | string): void {
  if (!targetPath) return;
  try {
    fs.mkdirSync(targetDir, { recursive: true, mode: 0o755 });
    const tmpPath = `${targetPath}.tmp-${crypto.randomBytes(6).toString('hex')}`;
    fs.writeFileSync(tmpPath, content, { mode: 0o644 });
    fs.renameSync(tmpPath, targetPath);
  } catch {
    // Non-fatal fallback
  }
}

export function loadStampSignatureBuffer(): Buffer | null {
  const filePath = getStampSignatureFilePath();
  const persistedPath = getPersistedStampSignatureFilePath();
  const persistedMetaPath = getPersistedStampMetaFilePath();

  const diskBuf = readValidPngFile(filePath);
  const persistedBuf = readValidPngFile(persistedPath);

  const dbRow = db
    .prepare(`SELECT value FROM app_settings WHERE key = 'invoice_stamp_signature_png_b64' LIMIT 1`)
    .get() as { value?: string } | undefined;

  let dbBuf: Buffer | null = null;
  if (dbRow?.value) {
    try {
      const parsed = Buffer.from(dbRow.value, 'base64');
      if (parsed.length >= 24 && parsed.subarray(0, 8).equals(PNG_MAGIC_BYTES)) {
        dbBuf = parsed;
      }
    } catch {
      dbBuf = null;
    }
  }

  const deletedRow = db
    .prepare(`SELECT value FROM app_settings WHERE key = 'invoice_stamp_signature_deleted_at' LIMIT 1`)
    .get() as { value?: string } | undefined;
  const wasExplicitlyDeleted = Boolean(deletedRow?.value);

  // Authoritative resolution: SQLite -> data/assets -> workspace server/persisted-assets (unless tombstoned)
  const resolved = dbBuf ?? diskBuf ?? (wasExplicitlyDeleted ? null : persistedBuf);
  if (!resolved) {
    return null;
  }

  // Heal missing layers seamlessly
  if (!diskBuf && filePath) {
    writeAtomicFile(ASSETS_DIR, filePath, resolved);
  }
  if (!persistedBuf && persistedPath) {
    writeAtomicFile(PERSISTED_ASSETS_DIR, persistedPath, resolved);
  }
  if (!dbBuf) {
    try {
      const nowIso = getTimestampParts().iso;
      let restoredMetaJson: string | null = null;
      if (persistedMetaPath && fs.existsSync(persistedMetaPath)) {
        try {
          restoredMetaJson = fs.readFileSync(persistedMetaPath, 'utf8');
        } catch {
          restoredMetaJson = null;
        }
      }
      if (!restoredMetaJson) {
        const w = resolved.subarray(12, 16).toString('ascii') === 'IHDR' ? resolved.readUInt32BE(16) : null;
        const h = resolved.subarray(12, 16).toString('ascii') === 'IHDR' ? resolved.readUInt32BE(20) : null;
        restoredMetaJson = JSON.stringify({
          updatedAt: nowIso,
          sizeBytes: resolved.length,
          width: w,
          height: h,
        });
      }

      db.transaction(() => {
        db.prepare(
          `INSERT INTO app_settings (key, value, updated_at)
           VALUES ('invoice_stamp_signature_png_b64', ?, ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
        ).run(resolved.toString('base64'), nowIso);

        db.prepare(
          `INSERT OR IGNORE INTO app_settings (key, value, updated_at)
           VALUES ('invoice_stamp_signature_meta', ?, ?)`
        ).run(restoredMetaJson, nowIso);
      })();
    } catch {
      // Ignore backfill failure
    }
  }

  return resolved;
}

function readStampSignatureMeta(includeDataUrl = false): {
  configured: boolean;
  updatedAt: string | null;
  deletedAt?: string | null;
  sizeBytes: number | null;
  width: number | null;
  height: number | null;
  dataUrl?: string | null;
} {
  const buf = loadStampSignatureBuffer();
  if (!buf) {
    const deletedRow = db
      .prepare(`SELECT value FROM app_settings WHERE key = 'invoice_stamp_signature_deleted_at' LIMIT 1`)
      .get() as { value?: string } | undefined;
    return {
      configured: false,
      updatedAt: null,
      deletedAt: deletedRow?.value ?? null,
      sizeBytes: null,
      width: null,
      height: null,
      ...(includeDataUrl ? { dataUrl: null } : {}),
    };
  }

  const row = db
    .prepare(`SELECT value, updated_at FROM app_settings WHERE key = 'invoice_stamp_signature_meta' LIMIT 1`)
    .get() as { value?: string; updated_at?: string } | undefined;

  let width: number | null = buf.subarray(12, 16).toString('ascii') === 'IHDR' ? buf.readUInt32BE(16) : null;
  let height: number | null = buf.subarray(12, 16).toString('ascii') === 'IHDR' ? buf.readUInt32BE(20) : null;
  let updatedAt: string | null = row?.updated_at ?? null;
  if (row?.value) {
    try {
      const parsed = JSON.parse(row.value) as { width?: unknown; height?: unknown; updatedAt?: unknown };
      if (typeof parsed.width === 'number') width = parsed.width;
      if (typeof parsed.height === 'number') height = parsed.height;
      if (typeof parsed.updatedAt === 'string') updatedAt = parsed.updatedAt;
    } catch {
      // Ignore malformed metadata
    }
  }
  return {
    configured: true,
    updatedAt,
    deletedAt: null,
    sizeBytes: buf.length,
    width,
    height,
    ...(includeDataUrl ? { dataUrl: `data:image/png;base64,${buf.toString('base64')}` } : {}),
  };
}

adminInvoiceRoutes.get('/stamp-signature', (_req, res) => {
  res.setHeader('Cache-Control', 'private, no-store, max-age=0');
  res.json(readStampSignatureMeta(true));
});

adminInvoiceRoutes.get('/stamp-signature/image', (_req, res) => {
  const buf = loadStampSignatureBuffer();
  if (!buf) {
    res.status(404).json({
      error: 'STAMP_SIGNATURE_NOT_FOUND',
      messageAr: 'لم يتم رفع صورة الختم والإمضاء بعد.',
      messageFr: 'Aucune image de cachet et signature n’a encore été importée.',
    });
    return;
  }
  res.setHeader('Content-Type', 'image/png');
  res.setHeader('Cache-Control', 'private, no-store, max-age=0');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.send(buf);
});

adminInvoiceRoutes.post(
  '/stamp-signature',
  expressRaw({ type: ['image/png', 'image/x-png', 'application/octet-stream'], limit: '10mb' }),
  (req, res) => {
    const buf = req.body;
    if (!Buffer.isBuffer(buf) || buf.length < 24) {
      res.status(400).json({
        error: 'INVALID_PNG_UPLOAD',
        messageAr: 'يرجى اختيار ملف صورة PNG صالح للختم والإمضاء.',
        messageFr: 'Veuillez sélectionner un fichier image PNG valide pour le cachet et la signature.',
      });
      return;
    }

    if (buf.length > 10 * 1024 * 1024) {
      res.status(413).json({
        error: 'PNG_TOO_LARGE',
        messageAr: 'حجم صورة الختم والإمضاء يتجاوز الحد المسموح (10 ميغابايت).',
        messageFr: 'La taille de l’image PNG dépasse la limite autorisée (10 Mo).',
      });
      return;
    }

    // Verify authentic PNG 8-byte signature + IHDR dimensions
    if (!buf.subarray(0, 8).equals(PNG_MAGIC_BYTES) || buf.subarray(12, 16).toString('ascii') !== 'IHDR') {
      res.status(400).json({
        error: 'INVALID_PNG_FORMAT',
        messageAr: 'يجب أن يكون الملف المرفوع بصيغة PNG أصلية فقط.',
        messageFr: 'Le fichier importé doit être exclusivement au format PNG valide.',
      });
      return;
    }

    const width = buf.readUInt32BE(16);
    const height = buf.readUInt32BE(20);
    if (width < 16 || height < 16 || width > 12000 || height > 12000) {
      res.status(400).json({
        error: 'INVALID_PNG_DIMENSIONS',
        messageAr: 'أبعاد صورة PNG غير صالحة (يجب أن تكون بين 16px و 12000px).',
        messageFr: 'Les dimensions de l’image PNG sont invalides (entre 16px et 12000px).',
      });
      return;
    }

    const targetPath = getStampSignatureFilePath();
    if (!targetPath) {
      res.status(500).json({
        error: 'INVALID_STORAGE_PATH',
        messageAr: 'تعذر حفظ صورة الختم والإمضاء.',
        messageFr: 'Impossible d’enregistrer l’image du cachet et de la signature.',
      });
      return;
    }

    const { iso: nowIso } = getTimestampParts();
    const metaPayload = {
      updatedAt: nowIso,
      sizeBytes: buf.length,
      width,
      height,
    };
    const metaJson = JSON.stringify(metaPayload);

    writeAtomicFile(ASSETS_DIR, targetPath, buf);
    writeAtomicFile(PERSISTED_ASSETS_DIR, getPersistedStampSignatureFilePath(), buf);
    writeAtomicFile(PERSISTED_ASSETS_DIR, getPersistedStampMetaFilePath(), metaJson);

    const b64 = buf.toString('base64');

    db.transaction(() => {
      db.prepare(`DELETE FROM app_settings WHERE key = 'invoice_stamp_signature_deleted_at'`).run();

      db.prepare(
        `INSERT INTO app_settings (key, value, updated_at)
         VALUES ('invoice_stamp_signature_meta', ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
      ).run(metaJson, nowIso);

      db.prepare(
        `INSERT INTO app_settings (key, value, updated_at)
         VALUES ('invoice_stamp_signature_png_b64', ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
      ).run(b64, nowIso);
    })();

    broadcastToAdmins('invoice:stamp_updated', { configured: true, updatedAt: nowIso });

    res.json({
      configured: true,
      updatedAt: nowIso,
      deletedAt: null,
      sizeBytes: buf.length,
      width,
      height,
      dataUrl: `data:image/png;base64,${b64}`,
    });
  }
);

adminInvoiceRoutes.delete('/stamp-signature', (_req, res) => {
  for (const p of [
    getStampSignatureFilePath(),
    getPersistedStampSignatureFilePath(),
    getPersistedStampMetaFilePath(),
  ]) {
    if (p && fs.existsSync(p)) {
      try {
        fs.unlinkSync(p);
      } catch {
        // Ignore unlink failure
      }
    }
  }
  const { iso: nowIso } = getTimestampParts();
  db.transaction(() => {
    db.prepare(
      `DELETE FROM app_settings WHERE key IN ('invoice_stamp_signature_meta', 'invoice_stamp_signature_png_b64')`
    ).run();
    db.prepare(
      `INSERT INTO app_settings (key, value, updated_at)
       VALUES ('invoice_stamp_signature_deleted_at', ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
    ).run(nowIso, nowIso);
  })();
  broadcastToAdmins('invoice:stamp_updated', { configured: false, deletedAt: nowIso });
  res.json({ ok: true, configured: false, deletedAt: nowIso });
});

async function handlePrintPdfTargetInvoice(
  target: OrderTargetRow | undefined,
  req: Request,
  res: Response
) {
  if (!target) {
    res.status(404).json({
      error: 'ORDER_NOT_FOUND',
      messageAr: 'الطلب غير موجود.',
      messageFr: 'Commande introuvable.',
    });
    return;
  }

  const reqBody = (req.body && typeof req.body === 'object' ? req.body : {}) as {
    items?: unknown;
  };
  let existing = findExistingInvoiceForTarget(target);

  if (existing?.status !== 'sent' && Array.isArray(reqBody.items)) {
    if (!target.isDelivered || target.isDisabled) {
      res.status(409).json({
        error: 'ORDER_NOT_DELIVERED',
        messageAr: 'يُتاح طباعة الفاتورة فقط بعد وصول الطلب إلى مرحلة «تم التسليم».',
        messageFr: 'L’impression est disponible uniquement après livraison.',
      });
      return;
    }
    const validated = validateAndComputePayload(req.body, target.forcedOperationType, {
      requireDetails: true,
    });
    if (!validated.ok) {
      res.status(400).json({
        error: validated.error,
        messageAr: validated.messageAr,
        messageFr: validated.messageFr,
      });
      return;
    }
    try {
      existing = saveDraftInvoiceToDb({
        target,
        existing,
        validated,
        userId: req.user?.id ?? null,
        userName: req.user?.full_name ?? 'الإدارة',
      });
    } catch (err) {
      if (handleDraftSaveError(err, res)) return;
      throw err;
    }
  }

  if (!existing) {
    res.status(404).json({
      error: 'INVOICE_DRAFT_NOT_FOUND',
      messageAr: 'يرجى إدخال بيانات الفاتورة أولاً.',
      messageFr: 'Veuillez d’abord saisir les données de la facture.',
    });
    return;
  }

  const serialized = serializeInvoiceRow(existing);
  const unstampedPdf = await generateInvoicePdf({
    invoiceNumber: serialized.invoice_number,
    invoiceDateDmy: serialized.invoice_date_dmy,
    hasDate: serialized.has_date,
    operationType: serialized.operation_type,
    companyName: serialized.company_name,
    companyAddress: serialized.company_address,
    companyWilaya: serialized.company_wilaya,
    items: serialized.items,
    taxMode: serialized.tax_mode,
    tvaRate: serialized.tva_rate,
    montantHtCentimes: serialized.montant_ht_centimes,
    tvaCentimes: serialized.tva_centimes,
    totalTtcCentimes: serialized.total_ttc_centimes,
    amountWordsFr: serialized.amount_words_fr,
    stampSignaturePng: null,
  });

  const displayName = buildInvoiceDisplayFilename(
    serialized.invoice_number,
    serialized.company_name
  );
  const encodedFilename = encodeURIComponent(displayName);
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader(
    'Content-Disposition',
    `inline; filename="facture-sans-cachet.pdf"; filename*=UTF-8''${encodedFilename}`
  );
  res.setHeader('Content-Length', unstampedPdf.length);
  res.setHeader('Cache-Control', 'private, no-store, max-age=0');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.end(unstampedPdf);
}

// ============================================================
// 4. Download / View Archived Sent Invoice PDF (auto-regenerates if missing on disk)
// ============================================================
adminInvoiceRoutes.get('/:id/pdf', async (req, res) => {
  const invoiceId = String(req.params.id || '').trim();
  const withoutStamp = req.query.withoutStamp === '1' || req.query.withoutStamp === 'true';
  const row = db
    .prepare(
      withoutStamp
        ? `SELECT * FROM invoices WHERE id = ? LIMIT 1`
        : `SELECT * FROM invoices WHERE id = ? AND status = 'sent' LIMIT 1`
    )
    .get(invoiceId) as InvoiceDbRow | undefined;

  if (!row) {
    res.status(404).json({
      error: 'INVOICE_PDF_NOT_FOUND',
      messageAr: 'ملف PDF الخاص بهذه الفاتورة غير متوفر.',
      messageFr: 'Fichier PDF de la facture introuvable.',
    });
    return;
  }

  const serialized = serializeInvoiceRow(row);

  const buildPdfArgs = (stampPng: Buffer | null) => ({
    invoiceNumber: serialized.invoice_number,
    invoiceDateDmy: serialized.invoice_date_dmy,
    hasDate: serialized.has_date,
    operationType: serialized.operation_type,
    companyName: serialized.company_name,
    companyAddress: serialized.company_address,
    companyWilaya: serialized.company_wilaya,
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
    const storageFilename = row.pdf_storage_filename || `invoice-${row.id}.pdf`;
    const filePath = getInvoicePdfFilePath(storageFilename);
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
          fs.writeFileSync(tmpPath, pdfBytes, { mode: 0o600 });
          fs.renameSync(tmpPath, filePath);
          if (!row.pdf_storage_filename) {
            db.prepare(
              `UPDATE invoices SET pdf_storage_filename = ?, pdf_size_bytes = ? WHERE id = ?`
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
    buildInvoiceDisplayFilename(serialized.invoice_number, serialized.company_name);
  const safeDisplayName = rawDisplayName
    .replace(/[\/\\:*?"<>|\r\n\t\x00-\x1f]/g, '-')
    .replace(/\s+/g, ' ')
    .trim() || 'facture.pdf';
  const finalDisplayName = safeDisplayName.toLowerCase().endsWith('.pdf')
    ? safeDisplayName
    : `${safeDisplayName}.pdf`;
  const isDownload = req.query.download === '1' || req.query.download === 'true';
  const dispositionType = isDownload ? 'attachment' : 'inline';
  const encodedFilename = encodeURIComponent(finalDisplayName);

  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader(
    'Content-Disposition',
    `${dispositionType}; filename="${withoutStamp ? 'facture-sans-cachet.pdf' : 'facture.pdf'}"; filename*=UTF-8''${encodedFilename}`
  );
  res.setHeader('Content-Length', pdfBytes.length);
  res.setHeader('Cache-Control', 'private, no-store, max-age=0');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.end(pdfBytes);
});
