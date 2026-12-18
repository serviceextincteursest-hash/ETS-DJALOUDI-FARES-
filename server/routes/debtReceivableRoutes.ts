import crypto from 'crypto';
import { Router } from 'express';
import {
  buildPaginationMeta,
  getTimestampParts,
  isValidIsoDateString,
  parsePaginationParams,
} from '../auth.ts';
import { db } from '../db.ts';
import { broadcastToAdmins } from '../realtime.ts';
import {
  cleanDebtReceivableText,
  computeDebtReceivableAggregates,
  formatYmdToDmy,
  getAlgeriaTodayYmd,
  parseDebtReceivableQuantity,
  parseOptionalPriceInputToCentimes,
  type DebtReceivableItem,
  type DebtReceivableRecord,
  type DebtReceivableStatus,
  type DebtReceivableSummary,
  type DebtReceivableType,
} from '../../src/lib/debtReceivable.ts';

export const adminDebtReceivableRoutes = Router();

interface DebtReceivableDbRow {
  id: string;
  entry_type: DebtReceivableType;
  party_name: string;
  entry_date: string;
  items_json: string;
  items_count: number;
  total_quantity: number;
  known_total_centimes: number;
  unpriced_items_count: number;
  status: DebtReceivableStatus;
  is_edited: number;
  created_by_user_id: string | null;
  created_by_name: string | null;
  settled_at: string | null;
  settled_by_user_id: string | null;
  settled_by_name: string | null;
  created_at: string;
  updated_at: string;
}

const MAX_ITEMS_PER_ENTRY = 200;

function parseItemsJson(raw: string | null | undefined): DebtReceivableItem[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: DebtReceivableItem[] = [];
    for (let i = 0; i < parsed.length; i += 1) {
      const entry = parsed[i];
      if (!entry || typeof entry !== 'object') continue;
      const obj = entry as Record<string, unknown>;
      const name = cleanDebtReceivableText(obj.name);
      const quantity = parseDebtReceivableQuantity(obj.quantity);
      if (!name || quantity === null) continue;
      const rawPrice = obj.unitPriceCentimes;
      const unitPriceCentimes =
        typeof rawPrice === 'number' && Number.isSafeInteger(rawPrice) && rawPrice > 0
          ? rawPrice
          : null;
      const lineTotalCentimes =
        unitPriceCentimes !== null ? unitPriceCentimes * quantity : null;
      const uid = cleanDebtReceivableText(obj.uid) || `item_${i + 1}`;
      out.push({
        uid,
        name,
        quantity,
        unitPriceCentimes,
        lineTotalCentimes,
      });
    }
    return out;
  } catch {
    return [];
  }
}

export function serializeDebtReceivableRow(row: DebtReceivableDbRow): DebtReceivableRecord {
  const items = parseItemsJson(row.items_json);
  const agg = computeDebtReceivableAggregates(items);
  return {
    id: row.id,
    entry_type: row.entry_type,
    party_name: row.party_name,
    entry_date: row.entry_date,
    entry_date_dmy: formatYmdToDmy(row.entry_date),
    items,
    items_count: agg.itemsCount,
    total_quantity: agg.totalQuantity,
    known_total_centimes: agg.knownTotalCentimes,
    unpriced_items_count: agg.unpricedItemsCount,
    status: row.status,
    is_edited: Number(row.is_edited ?? 0) === 1,
    created_by_name: row.created_by_name ?? null,
    settled_at: row.settled_at ?? null,
    settled_by_name: row.settled_by_name ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function hasDebtReceivableContentChanged(
  existingRow: DebtReceivableDbRow,
  validated: {
    partyName: string;
    entryDate: string;
    items: DebtReceivableItem[];
  }
): boolean {
  if (cleanDebtReceivableText(existingRow.party_name) !== validated.partyName) {
    return true;
  }
  if (String(existingRow.entry_date || '').trim() !== validated.entryDate) {
    return true;
  }
  const prevItems = parseItemsJson(existingRow.items_json);
  if (prevItems.length !== validated.items.length) {
    return true;
  }
  for (let i = 0; i < validated.items.length; i += 1) {
    const prevItem = prevItems[i];
    const nextItem = validated.items[i];
    if (!prevItem || !nextItem) return true;
    if (cleanDebtReceivableText(prevItem.name) !== nextItem.name) return true;
    if (Number(prevItem.quantity) !== Number(nextItem.quantity)) return true;
    if ((prevItem.unitPriceCentimes ?? null) !== (nextItem.unitPriceCentimes ?? null)) {
      return true;
    }
  }
  return false;
}

function validateDebtReceivablePayload(
  body: unknown,
  options?: { allowEntryTypeChange?: boolean; forcedEntryType?: DebtReceivableType }
):
  | {
      ok: true;
      entryType: DebtReceivableType;
      partyName: string;
      entryDate: string;
      items: DebtReceivableItem[];
      itemsCount: number;
      totalQuantity: number;
      knownTotalCentimes: number;
      unpricedItemsCount: number;
    }
  | { ok: false; error: string; messageAr: string; messageFr: string } {
  const data = (body && typeof body === 'object' ? body : {}) as {
    entryType?: unknown;
    partyName?: unknown;
    entryDate?: unknown;
    items?: unknown;
  };

  let entryType: DebtReceivableType | null = options?.forcedEntryType ?? null;
  if (!entryType || options?.allowEntryTypeChange) {
    if (data.entryType === 'debt') entryType = 'debt';
    else if (data.entryType === 'receivable') entryType = 'receivable';
  }
  if (!entryType) {
    return {
      ok: false,
      error: 'INVALID_ENTRY_TYPE',
      messageAr: 'يرجى تحديد نوع العملية (ديون أو مستحقات).',
      messageFr: 'Veuillez sélectionner le type (Dette ou Créance).',
    };
  }

  const partyName = cleanDebtReceivableText(data.partyName);
  if (partyName.length < 2 || partyName.length > 160) {
    return {
      ok: false,
      error: 'INVALID_PARTY_NAME',
      messageAr:
        entryType === 'debt'
          ? 'يرجى كتابة اسم المورّد بشكل صحيح (من حرفين على الأقل).'
          : 'يرجى كتابة اسم الآخذ للسلعة بشكل صحيح (من حرفين على الأقل).',
      messageFr: 'Veuillez saisir un nom valide (2 caractères minimum).',
    };
  }

  const rawDate = typeof data.entryDate === 'string' ? data.entryDate.trim() : '';
  const entryDate = rawDate || getAlgeriaTodayYmd();
  if (!isValidIsoDateString(entryDate)) {
    return {
      ok: false,
      error: 'INVALID_ENTRY_DATE',
      messageAr: 'يرجى إدخال تاريخ صحيح بصيغة يوم / شهر / سنة.',
      messageFr: 'Veuillez saisir une date valide.',
    };
  }

  if (!Array.isArray(data.items) || data.items.length === 0) {
    return {
      ok: false,
      error: 'ITEMS_REQUIRED',
      messageAr: 'يرجى إضافة منتج واحد على الأقل.',
      messageFr: 'Veuillez ajouter au moins un produit.',
    };
  }
  if (data.items.length > MAX_ITEMS_PER_ENTRY) {
    return {
      ok: false,
      error: 'TOO_MANY_ITEMS',
      messageAr: `الحد الأقصى للمنتجات في العملية الواحدة هو ${MAX_ITEMS_PER_ENTRY} منتجاً.`,
      messageFr: `Maximum ${MAX_ITEMS_PER_ENTRY} produits par opération.`,
    };
  }

  const normalizedItems: DebtReceivableItem[] = [];
  for (let i = 0; i < data.items.length; i += 1) {
    const rawItem = data.items[i];
    if (!rawItem || typeof rawItem !== 'object') {
      return {
        ok: false,
        error: 'INVALID_ITEM',
        messageAr: `بيانات المنتج رقم ${i + 1} غير صالحة.`,
        messageFr: `Produit n° ${i + 1} invalide.`,
      };
    }
    const obj = rawItem as {
      uid?: unknown;
      name?: unknown;
      quantity?: unknown;
      unitPrice?: unknown;
      unitPriceCentimes?: unknown;
    };
    const name = cleanDebtReceivableText(obj.name);
    if (name.length < 2 || name.length > 180) {
      return {
        ok: false,
        error: 'INVALID_ITEM_NAME',
        messageAr: `يرجى كتابة اسم المنتج رقم ${i + 1} بشكل صحيح (حرفان على الأقل).`,
        messageFr: `Nom du produit n° ${i + 1} invalide (2 car. min.).`,
      };
    }
    const quantity = parseDebtReceivableQuantity(obj.quantity);
    if (quantity === null) {
      return {
        ok: false,
        error: 'INVALID_ITEM_QUANTITY',
        messageAr: `يرجى إدخال كمية صحيحة موجبة للمنتج «${name}».`,
        messageFr: `Quantité invalide pour « ${name} ».`,
      };
    }

    let unitPriceCentimes: number | null = null;
    if (obj.unitPrice !== undefined) {
      const parsedOpt = parseOptionalPriceInputToCentimes(obj.unitPrice);
      if (!parsedOpt.ok) {
        return {
          ok: false,
          error: 'INVALID_ITEM_PRICE',
          messageAr: `سعر المنتج «${name}» غير صالح (أدخل رقماً موجباً أو اترك الخانة فارغة).`,
          messageFr: `Prix invalide pour « ${name} » (laisser vide ou saisir un montant positif).`,
        };
      }
      unitPriceCentimes = parsedOpt.centimes;
    } else if (obj.unitPriceCentimes !== null && obj.unitPriceCentimes !== undefined) {
      if (
        typeof obj.unitPriceCentimes !== 'number' ||
        !Number.isSafeInteger(obj.unitPriceCentimes) ||
        obj.unitPriceCentimes <= 0 ||
        obj.unitPriceCentimes > 100_000_000_00
      ) {
        return {
          ok: false,
          error: 'INVALID_ITEM_PRICE',
          messageAr: `سعر المنتج «${name}» غير صالح.`,
          messageFr: `Prix invalide pour « ${name} ».`,
        };
      }
      unitPriceCentimes = obj.unitPriceCentimes;
    }

    const lineTotalCentimes = unitPriceCentimes !== null ? quantity * unitPriceCentimes : null;
    const rawUid = cleanDebtReceivableText(obj.uid);
    const uid = rawUid && rawUid.length <= 64 ? rawUid : `dr_${i + 1}_${crypto.randomBytes(3).toString('hex')}`;

    normalizedItems.push({
      uid,
      name,
      quantity,
      unitPriceCentimes,
      lineTotalCentimes,
    });
  }

  const agg = computeDebtReceivableAggregates(normalizedItems);
  return {
    ok: true,
    entryType,
    partyName,
    entryDate,
    items: normalizedItems,
    ...agg,
  };
}

function getSummaryStats(): DebtReceivableSummary {
  const row = db
    .prepare(
      `SELECT
         COUNT(*) AS total_count,
         SUM(CASE WHEN entry_type = 'debt' AND status = 'active' THEN 1 ELSE 0 END) AS active_debt_count,
         COALESCE(SUM(CASE WHEN entry_type = 'debt' AND status = 'active' THEN known_total_centimes ELSE 0 END), 0) AS active_debt_known_centimes,
         SUM(CASE WHEN entry_type = 'debt' AND status = 'active' AND unpriced_items_count > 0 THEN 1 ELSE 0 END) AS active_debt_unpriced_records,
         SUM(CASE WHEN entry_type = 'receivable' AND status = 'active' THEN 1 ELSE 0 END) AS active_receivable_count,
         COALESCE(SUM(CASE WHEN entry_type = 'receivable' AND status = 'active' THEN known_total_centimes ELSE 0 END), 0) AS active_receivable_known_centimes,
         SUM(CASE WHEN entry_type = 'receivable' AND status = 'active' AND unpriced_items_count > 0 THEN 1 ELSE 0 END) AS active_receivable_unpriced_records,
         SUM(CASE WHEN status = 'settled' THEN 1 ELSE 0 END) AS settled_count
       FROM debts_receivables`
    )
    .get() as Record<string, unknown> | undefined;

  return {
    total_count: Number(row?.total_count ?? 0),
    active_debt_count: Number(row?.active_debt_count ?? 0),
    active_debt_known_centimes: Number(row?.active_debt_known_centimes ?? 0),
    active_debt_unpriced_records: Number(row?.active_debt_unpriced_records ?? 0),
    active_receivable_count: Number(row?.active_receivable_count ?? 0),
    active_receivable_known_centimes: Number(row?.active_receivable_known_centimes ?? 0),
    active_receivable_unpriced_records: Number(row?.active_receivable_unpriced_records ?? 0),
    settled_count: Number(row?.settled_count ?? 0),
  };
}

// ============================================================
// 1. List Debts & Receivables + Filter + Search + Summary
// ============================================================
adminDebtReceivableRoutes.get('/', (req, res) => {
  const { page, pageSize } = parsePaginationParams(
    req.query as Record<string, unknown>,
    20
  );
  const rawQuery = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  const entryTypeFilter =
    req.query.entryType === 'debt' || req.query.entryType === 'receivable'
      ? req.query.entryType
      : 'all';
  const statusFilter =
    req.query.status === 'active' || req.query.status === 'settled'
      ? req.query.status
      : 'all';

  const clauses: string[] = [];
  const params: Array<string | number> = [];

  if (entryTypeFilter !== 'all') {
    clauses.push('entry_type = ?');
    params.push(entryTypeFilter);
  }
  if (statusFilter !== 'all') {
    clauses.push('status = ?');
    params.push(statusFilter);
  }
  if (rawQuery) {
    const likePattern = `%${rawQuery.toLowerCase()}%`;
    clauses.push('(LOWER(party_name) LIKE ? OR LOWER(items_json) LIKE ?)');
    params.push(likePattern, likePattern);
  }

  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const totalRow = db
    .prepare(`SELECT COUNT(*) AS cnt FROM debts_receivables ${whereSql}`)
    .get(...params) as { cnt: number };
  const total = Number(totalRow?.cnt ?? 0);
  const pagination = buildPaginationMeta(page, pageSize, total);
  const safeOffset = (pagination.page - 1) * pagination.pageSize;

  const rows = db
    .prepare(
      `SELECT *
       FROM debts_receivables
       ${whereSql}
       ORDER BY
         CASE WHEN status = 'active' THEN 0 ELSE 1 END ASC,
         entry_date DESC,
         created_at DESC
       LIMIT ? OFFSET ?`
    )
    .all(...params, pagination.pageSize, safeOffset) as unknown as DebtReceivableDbRow[];

  res.setHeader('Cache-Control', 'private, no-store, max-age=0');
  res.json({
    records: rows.map(serializeDebtReceivableRow),
    pagination,
    summary: getSummaryStats(),
    todayYmd: getAlgeriaTodayYmd(),
  });
});

// ============================================================
// 2. Create New Debt or Receivable Entry
// ============================================================
adminDebtReceivableRoutes.post('/', (req, res) => {
  const validated = validateDebtReceivablePayload(req.body);
  if (!validated.ok) {
    res.status(400).json({
      error: validated.error,
      messageAr: validated.messageAr,
      messageFr: validated.messageFr,
    });
    return;
  }

  const id = crypto.randomUUID();
  const { iso: nowIso } = getTimestampParts();
  const itemsJson = JSON.stringify(validated.items);

  const savedRow = db.transaction(() => {
    db.prepare(
      `INSERT INTO debts_receivables (
         id, entry_type, party_name, entry_date, items_json,
         items_count, total_quantity, known_total_centimes, unpriced_items_count,
         status, is_edited, created_by_user_id, created_by_name,
         settled_at, settled_by_user_id, settled_by_name, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', 0, ?, ?, NULL, NULL, NULL, ?, ?)`
    ).run(
      id,
      validated.entryType,
      validated.partyName,
      validated.entryDate,
      itemsJson,
      validated.itemsCount,
      validated.totalQuantity,
      validated.knownTotalCentimes,
      validated.unpricedItemsCount,
      req.user?.id ?? null,
      req.user?.full_name ?? 'الإدارة',
      nowIso,
      nowIso
    );

    return db
      .prepare(`SELECT * FROM debts_receivables WHERE id = ? LIMIT 1`)
      .get(id) as unknown as DebtReceivableDbRow;
  })();

  broadcastToAdmins('debt_receivable:created', {
    id: savedRow.id,
    entryType: savedRow.entry_type,
  });

  res.status(201).json({
    record: serializeDebtReceivableRow(savedRow),
    summary: getSummaryStats(),
  });
});

// ============================================================
// 3. Edit Unsettled Debt or Receivable Entry
//    - Preserves is_edited = 0 if zero content changes occurred
//    - Rejects 409 if already settled (read-only immutable)
// ============================================================
adminDebtReceivableRoutes.put('/:id', (req, res) => {
  const id = String(req.params.id || '').trim();
  const existing = db
    .prepare(`SELECT * FROM debts_receivables WHERE id = ? LIMIT 1`)
    .get(id) as unknown as DebtReceivableDbRow | undefined;

  if (!existing) {
    res.status(404).json({
      error: 'NOT_FOUND',
      messageAr: 'العملية المطلوبة غير موجودة.',
      messageFr: 'Opération introuvable.',
    });
    return;
  }

  if (existing.status === 'settled') {
    res.status(409).json({
      error: 'SETTLED_RECORD_LOCKED',
      messageAr:
        existing.entry_type === 'debt'
          ? 'تم دفع هذا الدين مسبقاً ولا يمكن تعديله؛ يمكنك عرض التفاصيل فقط.'
          : 'تم تحصيل هذا المستحق مسبقاً ولا يمكن تعديله؛ يمكنك عرض التفاصيل فقط.',
      messageFr: 'Cette opération est déjà soldée et ne peut plus être modifiée.',
    });
    return;
  }

  const validated = validateDebtReceivablePayload(req.body, {
    allowEntryTypeChange: false,
    forcedEntryType: existing.entry_type,
  });
  if (!validated.ok) {
    res.status(400).json({
      error: validated.error,
      messageAr: validated.messageAr,
      messageFr: validated.messageFr,
    });
    return;
  }

  const txOutcome = db.transaction(():
    | { status: 'not_found' }
    | { status: 'locked' }
    | { status: 'unchanged'; row: DebtReceivableDbRow }
    | { status: 'updated'; row: DebtReceivableDbRow } => {
    const fresh = db
      .prepare(`SELECT * FROM debts_receivables WHERE id = ? LIMIT 1`)
      .get(id) as unknown as DebtReceivableDbRow | undefined;
    if (!fresh) return { status: 'not_found' };
    if (fresh.status === 'settled') return { status: 'locked' };

    const changed = hasDebtReceivableContentChanged(fresh, validated);
    if (!changed) {
      return { status: 'unchanged', row: fresh };
    }

    const { iso: nowIso } = getTimestampParts();
    const itemsJson = JSON.stringify(validated.items);
    db.prepare(
      `UPDATE debts_receivables
       SET party_name = ?,
           entry_date = ?,
           items_json = ?,
           items_count = ?,
           total_quantity = ?,
           known_total_centimes = ?,
           unpriced_items_count = ?,
           is_edited = 1,
           updated_at = ?
       WHERE id = ? AND status = 'active'`
    ).run(
      validated.partyName,
      validated.entryDate,
      itemsJson,
      validated.itemsCount,
      validated.totalQuantity,
      validated.knownTotalCentimes,
      validated.unpricedItemsCount,
      nowIso,
      id
    );

    const updated = db
      .prepare(`SELECT * FROM debts_receivables WHERE id = ? LIMIT 1`)
      .get(id) as unknown as DebtReceivableDbRow;
    return { status: 'updated', row: updated };
  })();

  if (txOutcome.status === 'not_found') {
    res.status(404).json({
      error: 'NOT_FOUND',
      messageAr: 'العملية المطلوبة غير موجودة.',
      messageFr: 'Opération introuvable.',
    });
    return;
  }

  if (txOutcome.status === 'locked') {
    res.status(409).json({
      error: 'SETTLED_RECORD_LOCKED',
      messageAr: 'تم تسوية هذه العملية مسبقاً ولا يمكن تعديلها.',
      messageFr: 'Cette opération est déjà soldée et verrouillée.',
    });
    return;
  }

  if (txOutcome.status === 'unchanged') {
    res.json({
      record: serializeDebtReceivableRow(txOutcome.row),
      changed: false,
      summary: getSummaryStats(),
    });
    return;
  }

  broadcastToAdmins('debt_receivable:updated', {
    id: txOutcome.row.id,
    entryType: txOutcome.row.entry_type,
  });

  res.json({
    record: serializeDebtReceivableRow(txOutcome.row),
    changed: true,
    summary: getSummaryStats(),
  });
});

// ============================================================
// 4. Settle Debt ("تم دفع الديون") or Collect Receivable ("تحصيل المستحقات")
// ============================================================
adminDebtReceivableRoutes.post('/:id/settle', (req, res) => {
  const id = String(req.params.id || '').trim();
  const { iso: nowIso } = getTimestampParts();

  const txOutcome = db.transaction(():
    | { status: 'not_found' }
    | { status: 'already_settled'; row: DebtReceivableDbRow }
    | { status: 'settled'; row: DebtReceivableDbRow } => {
    const existing = db
      .prepare(`SELECT * FROM debts_receivables WHERE id = ? LIMIT 1`)
      .get(id) as unknown as DebtReceivableDbRow | undefined;
    if (!existing) return { status: 'not_found' };
    if (existing.status === 'settled') {
      return { status: 'already_settled', row: existing };
    }

    db.prepare(
      `UPDATE debts_receivables
       SET status = 'settled',
           settled_at = ?,
           settled_by_user_id = ?,
           settled_by_name = ?,
           updated_at = ?
       WHERE id = ? AND status = 'active'`
    ).run(
      nowIso,
      req.user?.id ?? null,
      req.user?.full_name ?? 'الإدارة',
      nowIso,
      id
    );

    const updated = db
      .prepare(`SELECT * FROM debts_receivables WHERE id = ? LIMIT 1`)
      .get(id) as unknown as DebtReceivableDbRow;
    return { status: 'settled', row: updated };
  })();

  if (txOutcome.status === 'not_found') {
    res.status(404).json({
      error: 'NOT_FOUND',
      messageAr: 'العملية المطلوبة غير موجودة.',
      messageFr: 'Opération introuvable.',
    });
    return;
  }

  if (txOutcome.status === 'already_settled') {
    res.status(409).json({
      error: 'ALREADY_SETTLED',
      messageAr:
        txOutcome.row.entry_type === 'debt'
          ? 'تم تأكيد دفع هذا الدين مسبقاً.'
          : 'تم تأكيد تحصيل هذا المستحق مسبقاً.',
      messageFr: 'Cette opération est déjà soldée.',
    });
    return;
  }

  broadcastToAdmins('debt_receivable:settled', {
    id: txOutcome.row.id,
    entryType: txOutcome.row.entry_type,
  });

  res.json({
    record: serializeDebtReceivableRow(txOutcome.row),
    summary: getSummaryStats(),
  });
});
