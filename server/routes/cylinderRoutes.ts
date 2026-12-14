import crypto from 'crypto';
import { Router } from 'express';
import {
  createRateLimiter,
  getTimestampParts,
  parseBoundedPositiveInt,
  sanitizeOptionalString,
} from '../auth.ts';
import { invalidateAdminCache } from '../cache.ts';
import {
  db,
  isCylinderOrdersEnabled,
  logCylinderOrderEvent,
  setCylinderOrdersEnabled,
  verifyDeleteConfirmCode,
} from '../db.ts';
import {
  broadcastToAdmins,
  broadcastToAllCompanies,
  broadcastToCompany,
  broadcastToEmployee,
  createNotification,
} from '../realtime.ts';
import { compareExtinguisherNames, sortCylinderCatalog } from '../../src/lib/extinguisherSort.ts';
import { serializeInvoiceRow } from './invoiceRoutes.ts';

export interface CylinderCatalogRow {
  code: string;
  name: string;
  category: 'poudre' | 'co2' | 'eau';
  price_dzd: number;
  is_available: number;
  sort_order: number;
  updated_at: string;
}

export interface CylinderOrderItemRow {
  id: string;
  cylinder_order_id: string;
  catalog_code: string;
  cylinder_name: string;
  category: 'poudre' | 'co2' | 'eau';
  quantity: number;
  unit_price_dzd: number;
  line_total_dzd: number;
}

type CylinderFinancePeriod = 'today' | 'week' | 'month' | '6months' | 'year' | 'all';

const companyCylinderRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  maxAttempts: 30,
  keyGenerator: (req) => `company-cylinder:${req.user?.id || req.ip || 'unknown'}`,
  messageAr: 'تم إرسال عدة طلبات في وقت قصير. يرجى الانتظار قليلاً.',
  messageFr: 'Trop de requêtes en peu de temps. Veuillez patienter.',
});

function parseCylinderPrice(value: unknown): number | null {
  if (typeof value === 'boolean' || value === null || value === undefined) return null;
  if (typeof value === 'string' && value.trim() === '') return null;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 100_000_000) return null;
  return Math.round(parsed * 100) / 100;
}

function generateUniqueCylinderOrderSerial(): string {
  const { date } = getTimestampParts();
  const ym = `${date.slice(2, 4)}${date.slice(5, 7)}`;
  for (let attempt = 0; attempt < 30; attempt++) {
    const num = crypto.randomInt(100000, 999999);
    const serial = `CYL-${ym}-${num}`;
    const existing = db
      .prepare('SELECT id FROM cylinder_orders WHERE serial_number = ?')
      .get(serial);
    if (!existing) return serial;
  }
  return `CYL-${ym}-${Date.now().toString().slice(-6)}`;
}

function getCylinderCatalog(): CylinderCatalogRow[] {
  const rows = db
    .prepare(
      `SELECT code, name, category, price_dzd, is_available, sort_order, updated_at
       FROM cylinder_catalog
       ORDER BY sort_order ASC`
    )
    .all() as unknown as CylinderCatalogRow[];
  return sortCylinderCatalog(rows);
}

function attachItemsToCylinderOrders<T extends { id: string }>(
  orders: T[]
): Array<T & { items: CylinderOrderItemRow[] }> {
  if (orders.length === 0) return [];
  const placeholders = orders.map(() => '?').join(', ');
  const items = db
    .prepare(
      `SELECT i.id, i.cylinder_order_id, i.catalog_code, i.cylinder_name, i.category,
              i.quantity, i.unit_price_dzd, i.line_total_dzd
       FROM cylinder_order_items i
       LEFT JOIN cylinder_catalog c ON c.code = i.catalog_code
       WHERE i.cylinder_order_id IN (${placeholders})
       ORDER BY COALESCE(c.sort_order, 999) ASC, i.cylinder_name ASC`
    )
    .all(...orders.map((o) => o.id)) as unknown as CylinderOrderItemRow[];

  const byOrder = new Map<string, CylinderOrderItemRow[]>();
  for (const item of items) {
    const list = byOrder.get(item.cylinder_order_id);
    if (list) list.push(item);
    else byOrder.set(item.cylinder_order_id, [item]);
  }

  for (const list of byOrder.values()) {
    list.sort((a, b) =>
      compareExtinguisherNames(
        { name: a.cylinder_name, id: a.catalog_code, category: a.category },
        { name: b.cylinder_name, id: b.catalog_code, category: b.category }
      )
    );
  }

  return orders.map((o) => ({
    ...o,
    items: byOrder.get(o.id) ?? [],
  }));
}

function attachLogsToAdminCylinderOrders<T extends { id: string }>(
  orders: T[]
): Array<
  T & {
    logs: Array<{
      id: string;
      cylinder_order_id: string;
      changed_by_name: string;
      changed_by_role: 'admin' | 'employee' | 'company';
      action: string;
      summary: string;
      changed_at_date: string;
      changed_at_time: string;
      created_at: string;
    }>;
  }
> {
  if (orders.length === 0) return [];
  const placeholders = orders.map(() => '?').join(', ');
  const logs = db
    .prepare(
      `SELECT id, cylinder_order_id, changed_by_name, changed_by_role, action, summary,
              changed_at_date, changed_at_time, created_at
       FROM cylinder_order_logs
       WHERE cylinder_order_id IN (${placeholders})
       ORDER BY created_at DESC`
    )
    .all(...orders.map((o) => o.id)) as Array<{
    id: string;
    cylinder_order_id: string;
    changed_by_name: string;
    changed_by_role: 'admin' | 'employee' | 'company';
    action: string;
    summary: string;
    changed_at_date: string;
    changed_at_time: string;
    created_at: string;
  }>;

  const invoiceRows = db
    .prepare(
      `SELECT * FROM invoices
       WHERE cylinder_order_id IN (${placeholders})`
    )
    .all(...orders.map((o) => o.id)) as unknown as Array<
    Parameters<typeof serializeInvoiceRow>[0]
  >;

  const byOrder = new Map<string, typeof logs>();
  for (const log of logs) {
    const list = byOrder.get(log.cylinder_order_id);
    if (list) list.push(log);
    else byOrder.set(log.cylinder_order_id, [log]);
  }

  const invoiceByOrder = new Map<string, Record<string, unknown>>();
  for (const inv of invoiceRows) {
    if (inv.cylinder_order_id) {
      invoiceByOrder.set(
        inv.cylinder_order_id,
        serializeInvoiceRow(inv) as unknown as Record<string, unknown>
      );
    }
  }

  return orders.map((o) => ({
    ...o,
    logs: byOrder.get(o.id) ?? [],
    invoice: invoiceByOrder.get(o.id) ?? null,
  }));
}

function fetchAdminCylinderOrderById(id: string) {
  const row = db
    .prepare(
      `SELECT co.*,
              COALESCE(co.delivery_progress, CASE WHEN co.delivery_status = 'delivered' THEN 'delivered' ELSE 'preparing' END) AS delivery_progress,
              c.name AS company_name, c.company_type, c.wilaya_code,
              c.address AS company_address, c.phone AS company_phone,
              c.manager_name AS company_manager, c.email AS company_email,
              c.admin_internal_notes AS company_admin_notes
       FROM cylinder_orders co
       JOIN companies c ON c.id = co.company_id
       WHERE co.id = ? AND co.deleted_at IS NULL`
    )
    .get(id) as ({ id: string } & Record<string, unknown>) | undefined;
  if (!row) return null;
  return attachLogsToAdminCylinderOrders(attachItemsToCylinderOrders([row]))[0];
}

function fetchCompanyCylinderOrderById(id: string, companyId: string) {
  const row = db
    .prepare(
      `SELECT id, serial_number, company_id, status, payment_status,
              delivery_status,
              COALESCE(delivery_progress, CASE WHEN delivery_status = 'delivered' THEN 'delivered' ELSE 'preparing' END) AS delivery_progress,
              delivery_note, delivered_at,
              total_amount_dzd, total_quantity, confirmed_at, rejected_at,
              rejection_reason, payment_confirmed_at, created_at, updated_at
       FROM cylinder_orders
       WHERE id = ? AND company_id = ? AND deleted_at IS NULL`
    )
    .get(id, companyId) as ({ id: string } & Record<string, unknown>) | undefined;
  if (!row) return null;
  return attachItemsToCylinderOrders([row])[0];
}

function formatYmdToDmy(ymd: string): string {
  const [y, m, d] = ymd.split('-');
  if (!y || !m || !d) return ymd;
  return `${d}/${m}/${y}`;
}

function formatIsoToAlgeriaDmy(isoStr: string): string {
  const dt = new Date(isoStr);
  if (Number.isNaN(dt.getTime())) return isoStr.slice(0, 10);
  const { date } = getTimestampParts(dt);
  return formatYmdToDmy(date);
}

function resolveCylinderFinanceDateRange(period: CylinderFinancePeriod): {
  startDate: string | null;
  endDate: string;
  startDateDisplay: string | null;
  endDateDisplay: string;
  todayDateDisplay: string;
  startIso: string | null;
} {
  const { date: todayStr } = getTimestampParts();
  const todayDisplay = formatYmdToDmy(todayStr);

  if (period === 'all') {
    return {
      startDate: null,
      endDate: todayStr,
      startDateDisplay: null,
      endDateDisplay: todayDisplay,
      todayDateDisplay: todayDisplay,
      startIso: null,
    };
  }

  const [y, m, d] = todayStr.split('-').map(Number);
  const startDt = new Date(Date.UTC(y, m - 1, d));

  if (period === 'week') {
    startDt.setUTCDate(startDt.getUTCDate() - 6);
  } else if (period === 'month') {
    startDt.setUTCDate(startDt.getUTCDate() - 29);
  } else if (period === '6months') {
    startDt.setUTCMonth(startDt.getUTCMonth() - 6);
  } else if (period === 'year') {
    startDt.setUTCFullYear(startDt.getUTCFullYear() - 1);
  }

  const startDate = `${startDt.getUTCFullYear()}-${String(startDt.getUTCMonth() + 1).padStart(
    2,
    '0'
  )}-${String(startDt.getUTCDate()).padStart(2, '0')}`;
  const startIso = new Date(`${startDate}T00:00:00+01:00`).toISOString();

  return {
    startDate,
    endDate: todayStr,
    startDateDisplay: formatYmdToDmy(startDate),
    endDateDisplay: todayDisplay,
    todayDateDisplay: todayDisplay,
    startIso,
  };
}

function validateCompanyRequestedItems(rawItems: unknown): {
  error?: { status: number; code: string; messageAr: string; messageFr: string };
  items?: Array<{
    catalog: CylinderCatalogRow;
    quantity: number;
    unitPriceDzd: number;
    lineTotalDzd: number;
  }>;
  totalAmountDzd?: number;
  totalQuantity?: number;
} {
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    return {
      error: {
        status: 400,
        code: 'EMPTY_ITEMS',
        messageAr: 'يرجى اختيار نوع واحد على الأقل من القارورات وتحديد الكمية المطلوبة.',
        messageFr: 'Veuillez sélectionner au moins un type d’extincteur et sa quantité.',
      },
    };
  }

  if (rawItems.length > 20) {
    return {
      error: {
        status: 400,
        code: 'TOO_MANY_ITEMS',
        messageAr: 'عدد الأصناف المختارة غير صالح.',
        messageFr: 'Nombre de lignes invalide.',
      },
    };
  }

  const catalogMap = new Map(getCylinderCatalog().map((c) => [c.code, c]));
  const seenCodes = new Set<string>();
  const resolved: Array<{
    catalog: CylinderCatalogRow;
    quantity: number;
    unitPriceDzd: number;
    lineTotalDzd: number;
  }> = [];

  let totalAmountDzd = 0;
  let totalQuantity = 0;

  for (const entry of rawItems) {
    if (!entry || typeof entry !== 'object') {
      return {
        error: {
          status: 400,
          code: 'INVALID_ITEM',
          messageAr: 'بيانات القارورة المطلوبة غير صالحة.',
          messageFr: 'Ligne de commande invalide.',
        },
      };
    }

    const code = typeof (entry as { code?: unknown }).code === 'string'
      ? (entry as { code: string }).code.trim()
      : '';
    const quantity = parseBoundedPositiveInt((entry as { quantity?: unknown }).quantity, 1, 10_000);

    if (!code || quantity === null) {
      return {
        error: {
          status: 400,
          code: 'INVALID_ITEM_QUANTITY',
          messageAr: 'يرجى تحديد كمية صحيحة لكل نوع من القارورات (من 1 إلى 10000).',
          messageFr: 'Veuillez saisir une quantité valide (entre 1 et 10000).',
        },
      };
    }

    if (seenCodes.has(code)) {
      return {
        error: {
          status: 400,
          code: 'DUPLICATE_ITEM',
          messageAr: 'يوجد تكرار في أحد أنواع القارورات المختارة.',
          messageFr: 'Un type d’extincteur est sélectionné en double.',
        },
      };
    }
    seenCodes.add(code);

    const catalogItem = catalogMap.get(code);
    if (!catalogItem) {
      return {
        error: {
          status: 400,
          code: 'UNKNOWN_CYLINDER_TYPE',
          messageAr: 'أحد أنواع القارورات المختارة غير موجود في القائمة المعتمدة.',
          messageFr: 'Un type d’extincteur sélectionné est introuvable.',
        },
      };
    }

    if (catalogItem.is_available !== 1) {
      return {
        error: {
          status: 409,
          code: 'CYLINDER_UNAVAILABLE',
          messageAr: `النوع «${catalogItem.name}» غير متوفر حالياً. يرجى تحديث اختياركم.`,
          messageFr: `Le modèle « ${catalogItem.name} » n’est pas disponible actuellement.`,
        },
      };
    }

    const unitPriceDzd = Math.round(Number(catalogItem.price_dzd) * 100) / 100;
    const lineTotalDzd = Math.round(unitPriceDzd * quantity * 100) / 100;
    totalAmountDzd = Math.round((totalAmountDzd + lineTotalDzd) * 100) / 100;
    totalQuantity += quantity;

    resolved.push({
      catalog: catalogItem,
      quantity,
      unitPriceDzd,
      lineTotalDzd,
    });
  }

  return { items: resolved, totalAmountDzd, totalQuantity };
}

// ============================================================================
// COMPANY CYLINDER ROUTES (/api/company/cylinders/*)
// ============================================================================
export const companyCylinderRoutes = Router();

companyCylinderRoutes.get('/state', (req, res) => {
  const companyId = req.user!.company_id;
  if (!companyId) {
    res.status(403).json({ error: 'FORBIDDEN' });
    return;
  }

  const serviceEnabled = isCylinderOrdersEnabled();
  const catalog = getCylinderCatalog();

  const pendingRow = db
    .prepare(
      `SELECT id, serial_number, company_id, status, payment_status,
              delivery_status,
              COALESCE(delivery_progress, CASE WHEN delivery_status = 'delivered' THEN 'delivered' ELSE 'preparing' END) AS delivery_progress,
              delivery_note, delivered_at,
              total_amount_dzd, total_quantity, confirmed_at, rejected_at,
              rejection_reason, payment_confirmed_at, created_at, updated_at
       FROM cylinder_orders
       WHERE company_id = ? AND status = 'pending' AND deleted_at IS NULL
       ORDER BY created_at DESC
       LIMIT 1`
    )
    .get(companyId) as ({ id: string } & Record<string, unknown>) | undefined;

  const pastRows = db
    .prepare(
      `SELECT id, serial_number, company_id, status, payment_status,
              delivery_status,
              COALESCE(delivery_progress, CASE WHEN delivery_status = 'delivered' THEN 'delivered' ELSE 'preparing' END) AS delivery_progress,
              delivery_note, delivered_at,
              total_amount_dzd, total_quantity, confirmed_at, rejected_at,
              rejection_reason, payment_confirmed_at, created_at, updated_at
       FROM cylinder_orders
       WHERE company_id = ? AND status IN ('confirmed', 'rejected') AND deleted_at IS NULL
       ORDER BY created_at DESC
       LIMIT 100`
    )
    .all(companyId) as Array<{ id: string } & Record<string, unknown>>;

  const combined = pendingRow ? [pendingRow, ...pastRows] : pastRows;
  const enriched = attachItemsToCylinderOrders(combined);
  const pendingOrder = pendingRow ? enriched[0] : null;
  const pastOrders = pendingRow ? enriched.slice(1) : enriched;
  const activeInProgressOrder =
    pastOrders.find(
      (o) =>
        (o as { status?: string; delivery_status?: string }).status === 'confirmed' &&
        (o as { status?: string; delivery_status?: string }).delivery_status !== 'delivered'
    ) ?? null;

  res.json({
    serviceEnabled,
    catalog,
    pendingOrder,
    activeInProgressOrder,
    pastOrders,
  });
});

companyCylinderRoutes.post('/orders', companyCylinderRateLimiter, (req, res) => {
  const companyId = req.user!.company_id;
  if (!companyId) {
    res.status(403).json({ error: 'FORBIDDEN' });
    return;
  }

  if (!isCylinderOrdersEnabled()) {
    res.status(403).json({
      error: 'CYLINDER_SERVICE_DISABLED',
      messageAr: 'استقبال طلبات القارورات الجديدة متوقف مؤقتاً ريثما يكتمل تحديث المخزون.',
      messageFr: 'Les commandes d’extincteurs neufs sont momentanément suspendues pendant la mise à jour du stock.',
    });
    return;
  }

  const company = db
    .prepare(
      `SELECT id, name, phone, wilaya_code, approval_status
       FROM companies
       WHERE id = ? AND deleted_at IS NULL`
    )
    .get(companyId) as
    | { id: string; name: string; phone: string; wilaya_code: string; approval_status: string }
    | undefined;

  if (!company || company.approval_status !== 'approved') {
    res.status(403).json({ error: 'COMPANY_NOT_APPROVED' });
    return;
  }

  const validation = validateCompanyRequestedItems((req.body as { items?: unknown })?.items);
  if (validation.error || !validation.items) {
    const err = validation.error!;
    res.status(err.status).json({
      error: err.code,
      messageAr: err.messageAr,
      messageFr: err.messageFr,
    });
    return;
  }

  const orderId = crypto.randomUUID();
  const serialNumber = generateUniqueCylinderOrderSerial();
  const { date, time, iso } = getTimestampParts();

  try {
    const conflict = db.transaction(() => {
      const existingPending = db
        .prepare(
          `SELECT id, serial_number FROM cylinder_orders
           WHERE company_id = ? AND status = 'pending' AND deleted_at IS NULL
           LIMIT 1`
        )
        .get(companyId) as { id: string; serial_number: string } | undefined;

      if (existingPending) {
        return {
          status: 409,
          body: {
            error: 'PENDING_ORDER_EXISTS',
            messageAr: `لديكم طلبية قارورات قيد انتظار التأكيد (${existingPending.serial_number}). يمكنكم تعديلها، ولا يمكن تقديم طلبية جديدة حتى تسليم الدفعة الحالية.`,
            messageFr: `Vous avez déjà une commande en attente de confirmation (${existingPending.serial_number}). Vous pouvez la modifier jusqu’à sa confirmation.`,
          },
        };
      }

      const existingInProgress = db
        .prepare(
          `SELECT id, serial_number FROM cylinder_orders
           WHERE company_id = ?
             AND status = 'confirmed'
             AND delivery_status != 'delivered'
             AND deleted_at IS NULL
           ORDER BY created_at DESC
           LIMIT 1`
        )
        .get(companyId) as { id: string; serial_number: string } | undefined;

      if (existingInProgress) {
        return {
          status: 409,
          body: {
            error: 'ACTIVE_DELIVERY_ORDER_EXISTS',
            messageAr: `لا يمكن طلب قارورات إطفاء جديدة أخرى قبل تسليم الدفعة الحالية (${existingInProgress.serial_number}). يمكنكم حالياً متابعة حالة التوصيل فقط.`,
            messageFr: `Impossible de commander de nouveaux extincteurs avant la livraison de la commande en cours (${existingInProgress.serial_number}). Vous pouvez uniquement suivre sa livraison.`,
          },
        };
      }

      db.prepare(
        `INSERT INTO cylinder_orders (
           id, serial_number, company_id, status, payment_status,
           delivery_status, delivery_progress,
           total_amount_dzd, total_quantity, created_at, updated_at
         ) VALUES (?, ?, ?, 'pending', 'unpaid', 'not_delivered', 'preparing', ?, ?, ?, ?)`
      ).run(
        orderId,
        serialNumber,
        companyId,
        validation.totalAmountDzd!,
        validation.totalQuantity!,
        iso,
        iso
      );

      const insertItem = db.prepare(
        `INSERT INTO cylinder_order_items (
           id, cylinder_order_id, catalog_code, cylinder_name, category,
           quantity, unit_price_dzd, line_total_dzd
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      );

      for (const item of validation.items!) {
        insertItem.run(
          crypto.randomUUID(),
          orderId,
          item.catalog.code,
          item.catalog.name,
          item.catalog.category,
          item.quantity,
          item.unitPriceDzd,
          item.lineTotalDzd
        );
      }

      logCylinderOrderEvent({
        cylinderOrderId: orderId,
        changedByUserId: req.user!.id,
        changedByName: company.name,
        changedByRole: 'company',
        action: 'created',
        summary: `إنشاء طلبية قارورات جديدة (${validation.totalQuantity} قارورة · ${validation.totalAmountDzd!.toLocaleString()} دج)`,
        date,
        time,
        iso,
      });

      return null;
    })();

    if (conflict) {
      res.status(conflict.status).json(conflict.body);
      return;
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (msg.includes('UNIQUE constraint failed')) {
      res.status(409).json({
        error: 'PENDING_ORDER_EXISTS',
        messageAr: 'لديكم طلبية قارورات قيد انتظار التأكيد حالياً.',
        messageFr: 'Vous avez déjà une commande en attente de confirmation.',
      });
      return;
    }
    throw err;
  }

  invalidateAdminCache(['overview']);

  createNotification({
    type: 'system',
    titleAr: `طلب قارورات جديدة (${serialNumber}) — ${company.name}`,
    titleFr: `Commande extincteurs neufs (${serialNumber}) — ${company.name}`,
    messageAr: `العدد الإجمالي: ${validation.totalQuantity} قارورة · المبلغ: ${validation.totalAmountDzd!.toLocaleString()} دج · الهاتف: ${company.phone}`,
    messageFr: `Total : ${validation.totalQuantity} extincteurs · Montant : ${validation.totalAmountDzd!.toLocaleString()} DZD · Tél : ${company.phone}`,
    companyId,
    metadata: {
      category: 'cylinder_order',
      cylinderOrderId: orderId,
      serialNumber,
      totalQuantity: validation.totalQuantity,
      totalAmountDzd: validation.totalAmountDzd,
    },
  });

  broadcastToAdmins('cylinder_order:created', { orderId, companyId, serialNumber });

  const createdOrder = fetchCompanyCylinderOrderById(orderId, companyId);
  res.status(201).json({
    order: createdOrder,
    messageAr:
      'تم تسجيل طلب القارورات الجديدة بنجاح. سيتصل بكم فريقنا هاتفياً على الرقم المهني لتأكيد الطلبية، ويمكنكم تعديل الكميات والأنواع قبل التأكيد.',
    messageFr:
      'Votre commande d’extincteurs neufs a été enregistrée. Notre équipe vous contactera par téléphone pour la confirmer ; vous pouvez encore la modifier avant confirmation.',
  });
});

companyCylinderRoutes.put('/orders/:id', companyCylinderRateLimiter, (req, res) => {
  const companyId = req.user!.company_id;
  if (!companyId) {
    res.status(403).json({ error: 'FORBIDDEN' });
    return;
  }

  if (!isCylinderOrdersEnabled()) {
    res.status(403).json({
      error: 'CYLINDER_SERVICE_DISABLED',
      messageAr: 'استقبال وتعديل طلبات القارورات الجديدة متوقف مؤقتاً ريثما يكتمل تحديث المخزون.',
      messageFr: 'La modification des commandes d’extincteurs neufs est momentanément suspendue.',
    });
    return;
  }

  const validation = validateCompanyRequestedItems((req.body as { items?: unknown })?.items);
  if (validation.error || !validation.items) {
    const err = validation.error!;
    res.status(err.status).json({
      error: err.code,
      messageAr: err.messageAr,
      messageFr: err.messageFr,
    });
    return;
  }

  const orderId = String(req.params.id || '').trim();
  const { date, time, iso } = getTimestampParts();

  const outcome = db.transaction(() => {
    const existing = db
      .prepare(
        `SELECT co.id, co.company_id, co.status, co.serial_number, co.total_quantity, co.total_amount_dzd, c.name AS company_name
         FROM cylinder_orders co
         JOIN companies c ON c.id = co.company_id
         WHERE co.id = ? AND co.deleted_at IS NULL`
      )
      .get(orderId) as
      | {
          id: string;
          company_id: string;
          status: string;
          serial_number: string;
          total_quantity: number;
          total_amount_dzd: number;
          company_name: string;
        }
      | undefined;

    if (!existing) {
      return {
        status: 404,
        body: {
          error: 'ORDER_NOT_FOUND',
          messageAr: 'الطلبية غير موجودة.',
          messageFr: 'Commande introuvable.',
        },
      };
    }

    if (existing.company_id !== companyId) {
      return { status: 403, body: { error: 'FORBIDDEN' } };
    }

    if (existing.status !== 'pending') {
      return {
        status: 409,
        body: {
          error: 'ORDER_ALREADY_LOCKED',
          messageAr: 'تم تأكيد هذه الطلبية من طرف الإدارة ولا يمكن تعديلها مجدداً.',
          messageFr: 'Cette commande a déjà été confirmée par l’administration et ne peut plus être modifiée.',
        },
      };
    }

    db.prepare('DELETE FROM cylinder_order_items WHERE cylinder_order_id = ?').run(orderId);

    const insertItem = db.prepare(
      `INSERT INTO cylinder_order_items (
         id, cylinder_order_id, catalog_code, cylinder_name, category,
         quantity, unit_price_dzd, line_total_dzd
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    );

    for (const item of validation.items!) {
      insertItem.run(
        crypto.randomUUID(),
        orderId,
        item.catalog.code,
        item.catalog.name,
        item.catalog.category,
        item.quantity,
        item.unitPriceDzd,
        item.lineTotalDzd
      );
    }

    db.prepare(
      `UPDATE cylinder_orders
       SET total_amount_dzd = ?, total_quantity = ?, updated_at = ?
       WHERE id = ?`
    ).run(validation.totalAmountDzd!, validation.totalQuantity!, iso, orderId);

    logCylinderOrderEvent({
      cylinderOrderId: orderId,
      changedByUserId: req.user!.id,
      changedByName: existing.company_name,
      changedByRole: 'company',
      action: 'items_updated',
      summary: `تعديل الطلبية قبل التأكيد: ${existing.total_quantity} ← ${validation.totalQuantity} قارورة (${existing.total_amount_dzd.toLocaleString()} ← ${validation.totalAmountDzd!.toLocaleString()} دج)`,
      date,
      time,
      iso,
    });

    return null;
  })();

  if (outcome) {
    res.status(outcome.status).json(outcome.body);
    return;
  }

  broadcastToAdmins('cylinder_order:updated', { orderId, companyId });
  broadcastToCompany(companyId, 'cylinder_order:updated', { orderId });

  const updated = fetchCompanyCylinderOrderById(orderId, companyId);
  res.json({
    order: updated,
    messageAr: 'تم تحديث تفاصيل طلبية القارورات بنجاح.',
    messageFr: 'Votre commande d’extincteurs a été mise à jour avec succès.',
  });
});

companyCylinderRoutes.post('/orders/:id/cancel', companyCylinderRateLimiter, (req, res) => {
  const companyId = req.user!.company_id;
  if (!companyId) {
    res.status(403).json({ error: 'FORBIDDEN' });
    return;
  }

  const safeReason = sanitizeOptionalString((req.body as { reason?: unknown })?.reason, 250);
  if (safeReason === undefined) {
    res.status(400).json({ error: 'INVALID_REASON' });
    return;
  }

  const orderId = String(req.params.id || '').trim();
  const { date, time, iso } = getTimestampParts();

  const outcome = db.transaction(() => {
    const existing = db
      .prepare(
        `SELECT co.id, co.company_id, co.status, co.serial_number, c.name AS company_name
         FROM cylinder_orders co
         JOIN companies c ON c.id = co.company_id
         WHERE co.id = ? AND co.deleted_at IS NULL`
      )
      .get(orderId) as
      | { id: string; company_id: string; status: string; serial_number: string; company_name: string }
      | undefined;

    if (!existing) {
      return { status: 404, body: { error: 'ORDER_NOT_FOUND' } };
    }
    if (existing.company_id !== companyId) {
      return { status: 403, body: { error: 'FORBIDDEN' } };
    }
    if (existing.status !== 'pending') {
      return {
        status: 409,
        body: {
          error: 'ORDER_ALREADY_LOCKED',
          messageAr: 'لا يمكن إلغاء الطلبية بعد تأكيدها أو معالجتها من طرف الإدارة.',
          messageFr: 'Cette commande a déjà été traitée par l’administration et ne peut plus être annulée.',
        },
      };
    }

    const cancelText = safeReason
      ? `تم الإلغاء من طرف المؤسسة قبل التأكيد — ${safeReason}`
      : 'تم الإلغاء من طرف المؤسسة قبل التأكيد';

    db.prepare(
      `UPDATE cylinder_orders
       SET status = 'rejected',
           rejected_at = ?,
           rejection_reason = ?,
           delivery_worker_id = NULL,
           delivery_worker_name = NULL,
           updated_at = ?
       WHERE id = ? AND status = 'pending'`
    ).run(iso, cancelText, iso, orderId);

    logCylinderOrderEvent({
      cylinderOrderId: orderId,
      changedByUserId: req.user!.id,
      changedByName: existing.company_name,
      changedByRole: 'company',
      action: 'cancelled',
      summary: cancelText,
      date,
      time,
      iso,
    });

    return {
      status: 200,
      body: { ok: true },
      serialNumber: existing.serial_number,
      companyName: existing.company_name,
      cancelText,
    };
  })();

  if (outcome.status !== 200) {
    res.status(outcome.status).json(outcome.body);
    return;
  }

  invalidateAdminCache(['overview']);
  createNotification({
    type: 'system',
    titleAr: `إلغاء طلبية قارورات (${outcome.serialNumber}) — ${outcome.companyName}`,
    titleFr: `Annulation commande extincteurs (${outcome.serialNumber}) — ${outcome.companyName}`,
    messageAr: outcome.cancelText!,
    messageFr: 'Commande annulée par l’établissement avant confirmation.',
    companyId,
    metadata: { category: 'cylinder_order', cylinderOrderId: orderId, serialNumber: outcome.serialNumber },
  });
  broadcastToAdmins('cylinder_order:updated', { orderId, status: 'rejected' });
  broadcastToCompany(companyId, 'cylinder_order:updated', { orderId, status: 'rejected' });

  res.json({ ok: true });
});

// ============================================================================
// ADMIN CYLINDER ROUTES (/api/admin/cylinders/*)
// ============================================================================
export const adminCylinderRoutes = Router();

adminCylinderRoutes.get('/overview', (req, res) => {
  const statusFilter = String(req.query.status || 'all');
  const paymentFilter = String(req.query.payment || 'all');
  const searchQuery = String(req.query.q || '').trim().toLowerCase();

  const serviceEnabled = isCylinderOrdersEnabled();
  const catalog = getCylinderCatalog();

  // Strictly isolated cylinder sales summary (NEVER mixed with maintenance orders)
  const summaryRow = db
    .prepare(
      `SELECT
        COALESCE(SUM(CASE WHEN status = 'confirmed' AND payment_status = 'paid' THEN total_amount_dzd ELSE 0 END), 0) AS total_paid_dzd,
        COUNT(CASE WHEN status = 'confirmed' AND payment_status = 'paid' THEN 1 END) AS paid_count,
        COALESCE(SUM(CASE WHEN status = 'confirmed' AND payment_status = 'unpaid' THEN total_amount_dzd ELSE 0 END), 0) AS total_unpaid_dzd,
        COUNT(CASE WHEN status = 'confirmed' AND payment_status = 'unpaid' THEN 1 END) AS unpaid_count,
        COALESCE(SUM(CASE WHEN status = 'confirmed' THEN total_amount_dzd ELSE 0 END), 0) AS total_confirmed_dzd,
        COALESCE(SUM(CASE WHEN status = 'confirmed' THEN total_quantity ELSE 0 END), 0) AS total_cylinders_sold,
        COUNT(CASE WHEN status = 'pending' THEN 1 END) AS pending_count,
        COUNT(CASE WHEN status = 'confirmed' THEN 1 END) AS confirmed_count,
        COUNT(CASE WHEN status = 'rejected' THEN 1 END) AS rejected_count
       FROM cylinder_orders
       WHERE deleted_at IS NULL`
    )
    .get() as Record<string, number>;

  const whereClauses: string[] = ['co.deleted_at IS NULL', 'c.deleted_at IS NULL'];
  const params: unknown[] = [];

  if (statusFilter === 'pending' || statusFilter === 'confirmed' || statusFilter === 'rejected') {
    whereClauses.push('co.status = ?');
    params.push(statusFilter);
  }

  if (paymentFilter === 'paid' || paymentFilter === 'unpaid') {
    whereClauses.push('co.payment_status = ?');
    params.push(paymentFilter);
  }

  if (searchQuery) {
    const like = `%${searchQuery}%`;
    whereClauses.push(
      `(LOWER(c.name) LIKE ? OR LOWER(co.serial_number) LIKE ? OR LOWER(c.phone) LIKE ? OR LOWER(COALESCE(co.delivery_worker_name, '')) LIKE ?)`
    );
    params.push(like, like, like, like);
  }

  const rows = db
    .prepare(
      `SELECT co.*,
              COALESCE(co.delivery_progress, CASE WHEN co.delivery_status = 'delivered' THEN 'delivered' ELSE 'preparing' END) AS delivery_progress,
              c.name AS company_name, c.company_type, c.wilaya_code,
              c.address AS company_address, c.phone AS company_phone,
              c.manager_name AS company_manager, c.email AS company_email,
              c.admin_internal_notes AS company_admin_notes
       FROM cylinder_orders co
       JOIN companies c ON c.id = co.company_id
       WHERE ${whereClauses.join(' AND ')}
       ORDER BY
         CASE WHEN co.status = 'pending' THEN 0 WHEN co.status = 'confirmed' THEN 1 ELSE 2 END ASC,
         co.created_at DESC
       LIMIT 250`
    )
    .all(...params) as Array<{ id: string } & Record<string, unknown>>;

  const companies = db
    .prepare(
      `SELECT c.id, c.name, c.company_type, c.wilaya_code, c.phone,
              (SELECT COUNT(*) FROM cylinder_orders co2
               WHERE co2.company_id = c.id
                 AND co2.status = 'confirmed'
                 AND co2.payment_status = 'unpaid'
                 AND co2.deleted_at IS NULL) AS unpaid_cylinder_orders_count,
              (SELECT COUNT(*) FROM cylinder_orders co3
               WHERE co3.company_id = c.id
                 AND co3.status = 'pending'
                 AND co3.deleted_at IS NULL) AS pending_cylinder_orders_count
       FROM companies c
       WHERE c.approval_status = 'approved'
         AND c.deleted_at IS NULL
       ORDER BY c.name COLLATE NOCASE ASC`
    )
    .all() as Array<Record<string, unknown>>;

  res.json({
    serviceEnabled,
    catalog,
    companies,
    summary: {
      totalPaidDzd: summaryRow.total_paid_dzd ?? 0,
      paidCount: summaryRow.paid_count ?? 0,
      totalUnpaidDzd: summaryRow.total_unpaid_dzd ?? 0,
      unpaidCount: summaryRow.unpaid_count ?? 0,
      totalConfirmedDzd: summaryRow.total_confirmed_dzd ?? 0,
      totalCylindersSold: summaryRow.total_cylinders_sold ?? 0,
      pendingCount: summaryRow.pending_count ?? 0,
      confirmedCount: summaryRow.confirmed_count ?? 0,
      rejectedCount: summaryRow.rejected_count ?? 0,
    },
    orders: attachLogsToAdminCylinderOrders(attachItemsToCylinderOrders(rows)),
  });
});

adminCylinderRoutes.get('/finance', (req, res) => {
  const rawPeriod = String(req.query.period || 'month');
  const rawStatus = String(req.query.status || 'paid');

  const validPeriods: CylinderFinancePeriod[] = ['today', 'week', 'month', '6months', 'year', 'all'];
  const period: CylinderFinancePeriod = validPeriods.includes(rawPeriod as CylinderFinancePeriod)
    ? (rawPeriod as CylinderFinancePeriod)
    : 'month';
  const status: 'paid' | 'unpaid' = rawStatus === 'unpaid' ? 'unpaid' : 'paid';

  const range = resolveCylinderFinanceDateRange(period);

  const paidWhere = range.startIso
    ? `AND COALESCE(co.payment_confirmed_at, co.confirmed_at, co.created_at) >= ?`
    : '';
  const unpaidWhere = range.startIso
    ? `AND COALESCE(co.confirmed_at, co.created_at) >= ?`
    : '';

  const paidSummary = db
    .prepare(
      `SELECT
         COALESCE(SUM(co.total_amount_dzd), 0) AS total_amount_dzd,
         COALESCE(SUM(co.total_quantity), 0) AS total_units,
         COUNT(*) AS orders_count
       FROM cylinder_orders co
       JOIN companies c ON c.id = co.company_id
       WHERE co.deleted_at IS NULL
         AND c.deleted_at IS NULL
         AND co.status = 'confirmed'
         AND co.payment_status = 'paid'
         ${paidWhere}`
    )
    .get(...(range.startIso ? [range.startIso] : [])) as {
    total_amount_dzd: number;
    total_units: number;
    orders_count: number;
  };

  const unpaidSummary = db
    .prepare(
      `SELECT
         COALESCE(SUM(co.total_amount_dzd), 0) AS total_amount_dzd,
         COALESCE(SUM(co.total_quantity), 0) AS total_units,
         COUNT(*) AS orders_count
       FROM cylinder_orders co
       JOIN companies c ON c.id = co.company_id
       WHERE co.deleted_at IS NULL
         AND c.deleted_at IS NULL
         AND co.status = 'confirmed'
         AND co.payment_status = 'unpaid'
         ${unpaidWhere}`
    )
    .get(...(range.startIso ? [range.startIso] : [])) as {
    total_amount_dzd: number;
    total_units: number;
    orders_count: number;
  };

  const dateExpr =
    status === 'paid'
      ? `COALESCE(co.payment_confirmed_at, co.confirmed_at, co.created_at)`
      : `COALESCE(co.confirmed_at, co.created_at)`;

  const matchingRows = db
    .prepare(
      `SELECT co.*, c.name AS company_name, c.company_type, c.wilaya_code,
              c.address AS company_address, c.phone AS company_phone,
              c.manager_name AS company_manager,
              ${dateExpr} AS effective_finance_at
       FROM cylinder_orders co
       JOIN companies c ON c.id = co.company_id
       WHERE co.deleted_at IS NULL
         AND c.deleted_at IS NULL
         AND co.status = 'confirmed'
         AND co.payment_status = ?
         ${range.startIso ? `AND ${dateExpr} >= ?` : ''}
       ORDER BY effective_finance_at DESC
       LIMIT 200`
    )
    .all(...(range.startIso ? [status, range.startIso] : [status])) as Array<
    { id: string; effective_finance_at?: string } & Record<string, unknown>
  >;

  const ordersWithItems = attachItemsToCylinderOrders(matchingRows).map((row) => ({
    ...row,
    effective_finance_date_dmy: row.effective_finance_at
      ? formatIsoToAlgeriaDmy(String(row.effective_finance_at))
      : undefined,
  }));

  const activeSummary = status === 'paid' ? paidSummary : unpaidSummary;

  res.json({
    period,
    status,
    startDate: range.startDate,
    endDate: range.endDate,
    startDateDisplay: range.startDateDisplay,
    endDateDisplay: range.endDateDisplay,
    todayDateDisplay: range.todayDateDisplay,
    totalAmountDzd: activeSummary.total_amount_dzd ?? 0,
    ordersCount: activeSummary.orders_count ?? 0,
    totalUnitsSold: activeSummary.total_units ?? 0,
    paidTotalDzd: paidSummary.total_amount_dzd ?? 0,
    paidCount: paidSummary.orders_count ?? 0,
    paidUnits: paidSummary.total_units ?? 0,
    unpaidTotalDzd: unpaidSummary.total_amount_dzd ?? 0,
    unpaidCount: unpaidSummary.orders_count ?? 0,
    unpaidUnits: unpaidSummary.total_units ?? 0,
    orders: ordersWithItems,
  });
});

adminCylinderRoutes.patch('/settings', (req, res) => {
  const { serviceEnabled } = req.body as { serviceEnabled?: unknown };
  if (typeof serviceEnabled !== 'boolean') {
    res.status(400).json({
      error: 'INVALID_SETTING',
      messageAr: 'قيمة حالة الخدمة غير صالحة.',
      messageFr: 'Valeur de statut de service invalide.',
    });
    return;
  }

  setCylinderOrdersEnabled(serviceEnabled);
  broadcastToAdmins('cylinder_service:updated', { serviceEnabled });
  broadcastToAllCompanies('cylinder_service:updated', { serviceEnabled });

  res.json({ ok: true, serviceEnabled });
});

adminCylinderRoutes.patch('/catalog/:code', (req, res) => {
  const code = String(req.params.code || '').trim();
  const existing = db
    .prepare('SELECT * FROM cylinder_catalog WHERE code = ?')
    .get(code) as CylinderCatalogRow | undefined;

  if (!existing) {
    res.status(404).json({
      error: 'CATALOG_ITEM_NOT_FOUND',
      messageAr: 'نوع القارورة غير موجود.',
      messageFr: 'Type d’extincteur introuvable.',
    });
    return;
  }

  const body = req.body as { price_dzd?: unknown; is_available?: unknown };
  let nextPrice = existing.price_dzd;
  let nextAvailable = existing.is_available;

  if (body.price_dzd !== undefined) {
    const parsedPrice = parseCylinderPrice(body.price_dzd);
    if (parsedPrice === null) {
      res.status(400).json({
        error: 'INVALID_PRICE',
        messageAr: 'يرجى إدخال سعر صحيح بالدينار الجزائري.',
        messageFr: 'Veuillez saisir un prix valide en DZD.',
      });
      return;
    }
    nextPrice = parsedPrice;
  }

  if (body.is_available !== undefined) {
    if (typeof body.is_available !== 'boolean') {
      res.status(400).json({
        error: 'INVALID_AVAILABILITY',
        messageAr: 'قيمة التوفر غير صالحة.',
        messageFr: 'Valeur de disponibilité invalide.',
      });
      return;
    }
    nextAvailable = body.is_available ? 1 : 0;
  }

  const { iso } = getTimestampParts();
  db.prepare(
    `UPDATE cylinder_catalog
     SET price_dzd = ?, is_available = ?, updated_at = ?
     WHERE code = ?`
  ).run(nextPrice, nextAvailable, iso, code);

  const catalog = getCylinderCatalog();
  broadcastToAdmins('cylinder_catalog:updated', { code });
  broadcastToAllCompanies('cylinder_catalog:updated', { code });

  res.json({ ok: true, catalog });
});

adminCylinderRoutes.put('/catalog', (req, res) => {
  const { items } = req.body as { items?: unknown };
  if (!Array.isArray(items) || items.length === 0 || items.length > 30) {
    res.status(400).json({
      error: 'INVALID_CATALOG_PAYLOAD',
      messageAr: 'بيانات قائمة القارورات غير صالحة.',
      messageFr: 'Données du catalogue invalides.',
    });
    return;
  }

  const existingCodes = new Set(getCylinderCatalog().map((c) => c.code));
  const normalized: Array<{ code: string; price_dzd: number; is_available: number }> = [];

  for (const item of items) {
    if (!item || typeof item !== 'object') {
      res.status(400).json({ error: 'INVALID_CATALOG_ITEM' });
      return;
    }
    const code = typeof (item as { code?: unknown }).code === 'string'
      ? (item as { code: string }).code.trim()
      : '';
    const price = parseCylinderPrice((item as { price_dzd?: unknown }).price_dzd);
    const avail = (item as { is_available?: unknown }).is_available;

    if (!existingCodes.has(code) || price === null || typeof avail !== 'boolean') {
      res.status(400).json({
        error: 'INVALID_CATALOG_ITEM',
        messageAr: 'تأكد من صحة الأسعار وحالة التوفر لجميع الأنواع.',
        messageFr: 'Vérifiez la validité des prix et disponibilités.',
      });
      return;
    }

    normalized.push({ code, price_dzd: price, is_available: avail ? 1 : 0 });
  }

  const { iso } = getTimestampParts();
  db.transaction(() => {
    const stmt = db.prepare(
      `UPDATE cylinder_catalog
       SET price_dzd = ?, is_available = ?, updated_at = ?
       WHERE code = ?`
    );
    for (const row of normalized) {
      stmt.run(row.price_dzd, row.is_available, iso, row.code);
    }
  })();

  const catalog = getCylinderCatalog();
  broadcastToAdmins('cylinder_catalog:updated', { batch: true });
  broadcastToAllCompanies('cylinder_catalog:updated', { batch: true });

  res.json({ ok: true, catalog });
});

adminCylinderRoutes.post('/orders', (req, res) => {
  const body = (req.body || {}) as {
    companyId?: unknown;
    items?: unknown;
    notes?: unknown;
    workerId?: unknown;
    workerName?: unknown;
    status?: unknown;
  };

  const companyId = typeof body.companyId === 'string' ? body.companyId.trim() : '';
  if (!companyId) {
    res.status(400).json({
      error: 'COMPANY_REQUIRED',
      messageAr: 'يرجى اختيار المؤسسة أولاً.',
      messageFr: 'Veuillez sélectionner une entreprise.',
    });
    return;
  }

  const company = db
    .prepare(
      `SELECT id, name, phone, wilaya_code, approval_status
       FROM companies
       WHERE id = ? AND deleted_at IS NULL`
    )
    .get(companyId) as
    | { id: string; name: string; phone: string; wilaya_code: string; approval_status: string }
    | undefined;

  if (!company || company.approval_status !== 'approved') {
    res.status(404).json({
      error: 'COMPANY_NOT_FOUND',
      messageAr: 'المؤسسة المختارة غير موجودة أو غير معتمدة.',
      messageFr: 'Entreprise introuvable ou non approuvée.',
    });
    return;
  }

  const rawStatus = body.status === undefined ? 'confirmed' : String(body.status).trim();
  if (rawStatus !== 'confirmed' && rawStatus !== 'pending') {
    res.status(400).json({
      error: 'INVALID_STATUS',
      messageAr: 'حالة الإنشاء المحددة غير صالحة.',
      messageFr: 'Statut initial invalide.',
    });
    return;
  }
  const initialStatus: 'confirmed' | 'pending' = rawStatus;

  if (!Array.isArray(body.items) || body.items.length === 0 || body.items.length > 20) {
    res.status(400).json({
      error: 'EMPTY_ITEMS',
      messageAr: 'يجب اختيار نوع واحد على الأقل من القارورات مع الكمية.',
      messageFr: 'La commande doit contenir au moins un modèle d’extincteur.',
    });
    return;
  }

  const notes = sanitizeOptionalString(body.notes, 500);
  if (notes === undefined) {
    res.status(400).json({
      error: 'INVALID_NOTES',
      messageAr: 'الملاحظات طويلة جداً.',
      messageFr: 'Les notes sont trop longues.',
    });
    return;
  }

  const cleanWorkerId = sanitizeOptionalString(body.workerId, 80);
  const cleanWorkerName = sanitizeOptionalString(body.workerName, 120);
  if (cleanWorkerId === undefined || cleanWorkerName === undefined) {
    res.status(400).json({
      error: 'INVALID_WORKER_INPUT',
      messageAr: 'اسم العامل غير صالح أو طويل جداً.',
      messageFr: 'Nom d’employé invalide ou trop long.',
    });
    return;
  }

  let resolvedWorkerId: string | null = null;
  let resolvedWorkerName: string | null = null;

  if (cleanWorkerId) {
    const emp = db
      .prepare(
        `SELECT id, full_name FROM users WHERE id = ? AND role = 'employee' AND deleted_at IS NULL AND is_active = 1`
      )
      .get(cleanWorkerId) as { id: string; full_name: string } | undefined;

    if (!emp) {
      res.status(404).json({
        error: 'EMPLOYEE_NOT_FOUND',
        messageAr: 'العامل المختار غير موجود أو حسابه معطّل.',
        messageFr: 'Employé introuvable ou désactivé.',
      });
      return;
    }
    resolvedWorkerId = emp.id;
    resolvedWorkerName = emp.full_name;
  } else if (cleanWorkerName) {
    resolvedWorkerId = null;
    resolvedWorkerName = cleanWorkerName;
  }

  const catalogMap = new Map(getCylinderCatalog().map((c) => [c.code, c]));
  const seenCodes = new Set<string>();
  const resolvedItems: Array<{
    catalog: CylinderCatalogRow;
    quantity: number;
    unitPriceDzd: number;
    lineTotalDzd: number;
  }> = [];

  let totalAmountDzd = 0;
  let totalQuantity = 0;

  for (const entry of body.items) {
    if (!entry || typeof entry !== 'object') {
      res.status(400).json({
        error: 'INVALID_ITEM',
        messageAr: 'بيانات القارورة غير صالحة.',
        messageFr: 'Article invalide.',
      });
      return;
    }
    const code =
      typeof (entry as { code?: unknown }).code === 'string'
        ? (entry as { code: string }).code.trim()
        : '';
    const quantity = parseBoundedPositiveInt((entry as { quantity?: unknown }).quantity, 1, 10_000);
    const catalogItem = catalogMap.get(code);
    const rawUnitPrice = (entry as { unit_price_dzd?: unknown }).unit_price_dzd;
    const unitPriceDzd =
      rawUnitPrice === undefined
        ? catalogItem
          ? catalogItem.price_dzd
          : null
        : parseCylinderPrice(rawUnitPrice);

    if (!catalogItem || quantity === null || unitPriceDzd === null || seenCodes.has(code)) {
      res.status(400).json({
        error: 'INVALID_ITEM_DATA',
        messageAr: 'يرجى التحقق من الأنواع والكميات والأسعار المدخلة دون تكرار.',
        messageFr: 'Vérifiez les modèles, quantités et prix unitaires sans doublons.',
      });
      return;
    }
    seenCodes.add(code);

    const lineTotalDzd = Math.round(unitPriceDzd * quantity * 100) / 100;
    totalAmountDzd = Math.round((totalAmountDzd + lineTotalDzd) * 100) / 100;
    totalQuantity += quantity;

    resolvedItems.push({
      catalog: catalogItem,
      quantity,
      unitPriceDzd,
      lineTotalDzd,
    });
  }

  const orderId = crypto.randomUUID();
  const serialNumber = generateUniqueCylinderOrderSerial();
  const { date, time, iso } = getTimestampParts();

  try {
    const conflict = db.transaction(() => {
      if (initialStatus === 'pending') {
        const existingPending = db
          .prepare(
            `SELECT id, serial_number FROM cylinder_orders
             WHERE company_id = ? AND status = 'pending' AND deleted_at IS NULL
             LIMIT 1`
          )
          .get(companyId) as { id: string; serial_number: string } | undefined;

        if (existingPending) {
          return {
            status: 409,
            body: {
              error: 'PENDING_ORDER_EXISTS',
              messageAr: `توجد لدى هذه المؤسسة طلبية قيد انتظار التأكيد حالياً (${existingPending.serial_number}). أنشئ الطلبية الجديدة بحالة «مؤكدة» أو قم بتأكيد الطلبية السابقة أولاً.`,
              messageFr: `Cette entreprise a déjà une commande en attente (${existingPending.serial_number}). Créez la commande comme « confirmée » ou traitez la précédente d’abord.`,
            },
          };
        }
      }

      db.prepare(
        `INSERT INTO cylinder_orders (
           id, serial_number, company_id, status, payment_status,
           delivery_status, delivery_progress,
           total_amount_dzd, total_quantity,
           delivery_worker_id, delivery_worker_name,
           confirmed_at, notes, created_at, updated_at
         ) VALUES (?, ?, ?, ?, 'unpaid', 'not_delivered', 'preparing', ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        orderId,
        serialNumber,
        companyId,
        initialStatus,
        totalAmountDzd,
        totalQuantity,
        resolvedWorkerId,
        resolvedWorkerName,
        initialStatus === 'confirmed' ? iso : null,
        notes,
        iso,
        iso
      );

      const insertItem = db.prepare(
        `INSERT INTO cylinder_order_items (
           id, cylinder_order_id, catalog_code, cylinder_name, category,
           quantity, unit_price_dzd, line_total_dzd
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      );

      for (const item of resolvedItems) {
        insertItem.run(
          crypto.randomUUID(),
          orderId,
          item.catalog.code,
          item.catalog.name,
          item.catalog.category,
          item.quantity,
          item.unitPriceDzd,
          item.lineTotalDzd
        );
      }

      const statusLabelAr =
        initialStatus === 'confirmed' ? 'مؤكدة ومباشرة للتجهيز' : 'بانتظار التأكيد';
      const workerSuffixAr = resolvedWorkerName ? ` · العامل: ${resolvedWorkerName}` : '';
      logCylinderOrderEvent({
        cylinderOrderId: orderId,
        changedByUserId: req.user?.id ?? null,
        changedByName: req.user?.full_name || 'الإدارة العامة',
        changedByRole: 'admin',
        action: 'created',
        summary: `إنشاء طلبية قارورات جديدة من الإدارة (${statusLabelAr} · ${totalQuantity} قارورة · ${totalAmountDzd.toLocaleString()} دج${workerSuffixAr})`,
        date,
        time,
        iso,
      });

      return null;
    })();

    if (conflict) {
      res.status(conflict.status).json(conflict.body);
      return;
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (msg.includes('UNIQUE constraint failed')) {
      res.status(409).json({
        error: 'PENDING_ORDER_EXISTS',
        messageAr: 'توجد طلبية قيد انتظار التأكيد لنفس المؤسسة حالياً.',
        messageFr: 'Cette entreprise a déjà une commande en attente.',
      });
      return;
    }
    throw err;
  }

  invalidateAdminCache(['overview']);
  broadcastToAdmins('cylinder_order:created', {
    orderId,
    companyId,
    serialNumber,
    totalQuantity,
    totalAmountDzd,
  });
  broadcastToCompany(companyId, 'cylinder_order:created', {
    orderId,
    serialNumber,
    status: initialStatus,
  });

  if (resolvedWorkerId && initialStatus === 'confirmed') {
    broadcastToEmployee(resolvedWorkerId, 'cylinder_order:assigned', {
      orderId,
      serialNumber,
    });
  }

  const createdOrder = fetchAdminCylinderOrderById(orderId);
  res.status(201).json({ ok: true, order: createdOrder });
});

adminCylinderRoutes.post('/orders/:id/confirm', (req, res) => {
  const orderId = String(req.params.id || '').trim();
  const expectedUpdatedAt =
    typeof (req.body as { expectedUpdatedAt?: unknown })?.expectedUpdatedAt === 'string'
      ? (req.body as { expectedUpdatedAt: string }).expectedUpdatedAt.trim()
      : null;
  const { date, time, iso } = getTimestampParts();

  const result = db.transaction(() => {
    const existing = db
      .prepare(
        `SELECT id, serial_number, company_id, status, delivery_worker_id, updated_at, total_quantity, total_amount_dzd
         FROM cylinder_orders
         WHERE id = ? AND deleted_at IS NULL`
      )
      .get(orderId) as
      | {
          id: string;
          serial_number: string;
          company_id: string;
          status: string;
          delivery_worker_id: string | null;
          updated_at: string;
          total_quantity: number;
          total_amount_dzd: number;
        }
      | undefined;

    if (!existing) {
      return {
        status: 404,
        error: 'ORDER_NOT_FOUND',
        companyId: null as string | null,
        serialNumber: null as string | null,
        deliveryWorkerId: null as string | null,
      };
    }
    if (existing.status !== 'pending') {
      return {
        status: 409,
        error: 'ORDER_NOT_PENDING',
        companyId: null as string | null,
        serialNumber: null as string | null,
        deliveryWorkerId: null as string | null,
      };
    }
    if (expectedUpdatedAt && existing.updated_at !== expectedUpdatedAt) {
      return {
        status: 409,
        error: 'CONCURRENT_MODIFICATION',
        companyId: null as string | null,
        serialNumber: null as string | null,
        deliveryWorkerId: null as string | null,
      };
    }

    db.prepare(
      `UPDATE cylinder_orders
       SET status = 'confirmed',
           delivery_progress = 'preparing',
           confirmed_at = ?,
           updated_at = ?
       WHERE id = ? AND status = 'pending'`
    ).run(iso, iso, orderId);

    logCylinderOrderEvent({
      cylinderOrderId: orderId,
      changedByUserId: req.user?.id ?? null,
      changedByName: req.user?.full_name || 'الإدارة العامة',
      changedByRole: 'admin',
      action: 'confirmed',
      summary: `تأكيد الطلبية (${existing.total_quantity} قارورة · ${existing.total_amount_dzd.toLocaleString()} دج)`,
      date,
      time,
      iso,
    });

    return {
      status: 200,
      error: null,
      companyId: existing.company_id,
      serialNumber: existing.serial_number,
      deliveryWorkerId: existing.delivery_worker_id,
    };
  })();

  if (result.error) {
    res.status(result.status).json({
      error: result.error,
      messageAr:
        result.error === 'ORDER_NOT_FOUND'
          ? 'الطلبية غير موجودة.'
          : result.error === 'CONCURRENT_MODIFICATION'
          ? 'قامت المؤسسة بتعديل هذه الطلبية للتو. يرجى مراجعة الكميات الجديدة قبل التأكيد.'
          : 'هذه الطلبية ليست في حالة انتظار التأكيد.',
      messageFr:
        result.error === 'ORDER_NOT_FOUND'
          ? 'Commande introuvable.'
          : result.error === 'CONCURRENT_MODIFICATION'
          ? 'Cette commande vient d’être modifiée par l’établissement. Veuillez vérifier les nouvelles quantités avant de confirmer.'
          : 'Cette commande n’est pas en attente de confirmation.',
    });
    return;
  }

  invalidateAdminCache(['overview']);
  broadcastToAdmins('cylinder_order:updated', { orderId });
  if (result.companyId) {
    broadcastToCompany(result.companyId, 'cylinder_order:updated', { orderId, status: 'confirmed' });
  }
  if (result.deliveryWorkerId) {
    broadcastToEmployee(result.deliveryWorkerId, 'cylinder_order:assigned', {
      orderId,
      serialNumber: result.serialNumber,
    });
  }

  res.json({ ok: true, order: fetchAdminCylinderOrderById(orderId) });
});

adminCylinderRoutes.post('/orders/:id/reject', (req, res) => {
  const orderId = String(req.params.id || '').trim();
  const reason = sanitizeOptionalString((req.body as { reason?: unknown })?.reason, 300);
  if (reason === undefined) {
    res.status(400).json({
      error: 'INVALID_REASON',
      messageAr: 'سبب الرفض طويل جداً.',
      messageFr: 'Le motif de refus est trop long.',
    });
    return;
  }

  const { date, time, iso } = getTimestampParts();

  const result = db.transaction(() => {
    const existing = db
      .prepare(
        `SELECT id, company_id, status FROM cylinder_orders WHERE id = ? AND deleted_at IS NULL`
      )
      .get(orderId) as { id: string; company_id: string; status: string } | undefined;

    if (!existing) {
      return { status: 404, error: 'ORDER_NOT_FOUND', companyId: null as string | null };
    }
    if (existing.status !== 'pending') {
      return { status: 409, error: 'ORDER_NOT_PENDING', companyId: null as string | null };
    }

    db.prepare(
      `UPDATE cylinder_orders
       SET status = 'rejected',
           rejected_at = ?,
           rejection_reason = ?,
           delivery_worker_id = NULL,
           delivery_worker_name = NULL,
           updated_at = ?
       WHERE id = ?`
    ).run(iso, reason, iso, orderId);

    logCylinderOrderEvent({
      cylinderOrderId: orderId,
      changedByUserId: req.user?.id ?? null,
      changedByName: req.user?.full_name || 'الإدارة العامة',
      changedByRole: 'admin',
      action: 'rejected',
      summary: reason ? `رفض الطلبية — السبب: ${reason}` : 'رفض الطلبية من الإدارة',
      date,
      time,
      iso,
    });

    return { status: 200, error: null, companyId: existing.company_id };
  })();

  if (result.error) {
    res.status(result.status).json({
      error: result.error,
      messageAr:
        result.error === 'ORDER_NOT_FOUND'
          ? 'الطلبية غير موجودة.'
          : 'لا يمكن رفض طلبية تمت معالجتها مسبقاً.',
      messageFr:
        result.error === 'ORDER_NOT_FOUND'
          ? 'Commande introuvable.'
          : 'Impossible de refuser une commande déjà traitée.',
    });
    return;
  }

  invalidateAdminCache(['overview']);
  broadcastToAdmins('cylinder_order:updated', { orderId });
  if (result.companyId) {
    broadcastToCompany(result.companyId, 'cylinder_order:updated', { orderId, status: 'rejected' });
  }

  res.json({ ok: true, order: fetchAdminCylinderOrderById(orderId) });
});

adminCylinderRoutes.put('/orders/:id', (req, res) => {
  const orderId = String(req.params.id || '').trim();
  const body = req.body as { items?: unknown; notes?: unknown };

  if (!Array.isArray(body.items) || body.items.length === 0 || body.items.length > 20) {
    res.status(400).json({
      error: 'EMPTY_ITEMS',
      messageAr: 'يجب أن تحتوي الطلبية على نوع واحد على الأقل من القارورات.',
      messageFr: 'La commande doit contenir au moins un type d’extincteur.',
    });
    return;
  }

  const notes = sanitizeOptionalString(body.notes, 500);
  if (notes === undefined) {
    res.status(400).json({
      error: 'INVALID_NOTES',
      messageAr: 'الملاحظات طويلة جداً.',
      messageFr: 'Les notes sont trop longues.',
    });
    return;
  }

  const catalogMap = new Map(getCylinderCatalog().map((c) => [c.code, c]));
  const seenCodes = new Set<string>();
  const resolvedItems: Array<{
    catalog: CylinderCatalogRow;
    quantity: number;
    unitPriceDzd: number;
    lineTotalDzd: number;
  }> = [];

  let totalAmountDzd = 0;
  let totalQuantity = 0;

  for (const entry of body.items) {
    if (!entry || typeof entry !== 'object') {
      res.status(400).json({ error: 'INVALID_ITEM' });
      return;
    }
    const code = typeof (entry as { code?: unknown }).code === 'string'
      ? (entry as { code: string }).code.trim()
      : '';
    const quantity = parseBoundedPositiveInt((entry as { quantity?: unknown }).quantity, 1, 10_000);
    const unitPriceDzd = parseCylinderPrice((entry as { unit_price_dzd?: unknown }).unit_price_dzd);

    const catalogItem = catalogMap.get(code);
    if (!catalogItem || quantity === null || unitPriceDzd === null || seenCodes.has(code)) {
      res.status(400).json({
        error: 'INVALID_ITEM_DATA',
        messageAr: 'يرجى التحقق من الأنواع والكميات والأسعار المدخلة دون تكرار.',
        messageFr: 'Vérifiez les types, quantités et prix unitaires sans doublons.',
      });
      return;
    }
    seenCodes.add(code);

    const lineTotalDzd = Math.round(unitPriceDzd * quantity * 100) / 100;
    totalAmountDzd = Math.round((totalAmountDzd + lineTotalDzd) * 100) / 100;
    totalQuantity += quantity;

    resolvedItems.push({
      catalog: catalogItem,
      quantity,
      unitPriceDzd,
      lineTotalDzd,
    });
  }

  const { date, time, iso } = getTimestampParts();

  const result = db.transaction(() => {
    const existing = db
      .prepare(
        `SELECT id, company_id, status, delivery_status, payment_status, delivery_worker_id, total_quantity, total_amount_dzd
         FROM cylinder_orders
         WHERE id = ? AND deleted_at IS NULL`
      )
      .get(orderId) as
      | {
          id: string;
          company_id: string;
          status: string;
          delivery_status: string;
          payment_status: 'paid' | 'unpaid';
          delivery_worker_id: string | null;
          total_quantity: number;
          total_amount_dzd: number;
        }
      | undefined;

    if (!existing) {
      return {
        status: 404,
        error: 'ORDER_NOT_FOUND',
        companyId: null as string | null,
        deliveryWorkerId: null as string | null,
        orderStatus: null as string | null,
      };
    }
    if (existing.status === 'rejected') {
      return {
        status: 409,
        error: 'ORDER_REJECTED',
        companyId: null as string | null,
        deliveryWorkerId: null as string | null,
        orderStatus: null as string | null,
      };
    }
    if (existing.payment_status === 'paid' || existing.delivery_status === 'delivered') {
      return {
        status: 409,
        error: 'ORDER_LOCKED_AFTER_DELIVERY_OR_PAYMENT',
        companyId: null as string | null,
        deliveryWorkerId: null as string | null,
        orderStatus: null as string | null,
      };
    }

    db.prepare('DELETE FROM cylinder_order_items WHERE cylinder_order_id = ?').run(orderId);

    const insertItem = db.prepare(
      `INSERT INTO cylinder_order_items (
         id, cylinder_order_id, catalog_code, cylinder_name, category,
         quantity, unit_price_dzd, line_total_dzd
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    );

    for (const item of resolvedItems) {
      insertItem.run(
        crypto.randomUUID(),
        orderId,
        item.catalog.code,
        item.catalog.name,
        item.catalog.category,
        item.quantity,
        item.unitPriceDzd,
        item.lineTotalDzd
      );
    }

    db.prepare(
      `UPDATE cylinder_orders
       SET total_amount_dzd = ?, total_quantity = ?, notes = ?, updated_at = ?
       WHERE id = ?`
    ).run(totalAmountDzd, totalQuantity, notes, iso, orderId);

    logCylinderOrderEvent({
      cylinderOrderId: orderId,
      changedByUserId: req.user?.id ?? null,
      changedByName: req.user?.full_name || 'الإدارة العامة',
      changedByRole: 'admin',
      action: 'items_updated',
      summary: `تعديل الأصناف/الأسعار: ${existing.total_quantity} ← ${totalQuantity} قارورة (${existing.total_amount_dzd.toLocaleString()} ← ${totalAmountDzd.toLocaleString()} دج)`,
      date,
      time,
      iso,
    });

    return {
      status: 200,
      error: null,
      companyId: existing.company_id,
      deliveryWorkerId: existing.delivery_worker_id,
      orderStatus: existing.status,
    };
  })();

  if (result.error) {
    res.status(result.status).json({
      error: result.error,
      messageAr:
        result.error === 'ORDER_NOT_FOUND'
          ? 'الطلبية غير موجودة.'
          : result.error === 'ORDER_LOCKED_AFTER_DELIVERY_OR_PAYMENT'
          ? 'لا يمكن تعديل أصناف أو كميات أو أسعار طلبية تم تسليمها أو تأكيد دفعها.'
          : 'لا يمكن تعديل طلبية مرفوضة.',
      messageFr:
        result.error === 'ORDER_NOT_FOUND'
          ? 'Commande introuvable.'
          : result.error === 'ORDER_LOCKED_AFTER_DELIVERY_OR_PAYMENT'
          ? 'Impossible de modifier les articles ou prix d’une commande déjà livrée ou payée.'
          : 'Impossible de modifier une commande refusée.',
    });
    return;
  }

  broadcastToAdmins('cylinder_order:updated', { orderId });
  if (result.companyId) {
    broadcastToCompany(result.companyId, 'cylinder_order:updated', { orderId });
  }
  if (result.deliveryWorkerId && result.orderStatus === 'confirmed') {
    broadcastToEmployee(result.deliveryWorkerId, 'cylinder_order:updated', { orderId });
  }

  res.json({ ok: true, order: fetchAdminCylinderOrderById(orderId) });
});

adminCylinderRoutes.patch('/orders/:id/payment', (req, res) => {
  const orderId = String(req.params.id || '').trim();
  const { paymentStatus, totalAmountDzd, reason } = req.body as {
    paymentStatus?: unknown;
    totalAmountDzd?: unknown;
    reason?: unknown;
  };

  const hasPaymentStatus = paymentStatus !== undefined && paymentStatus !== null;
  const hasAmountInput = totalAmountDzd !== undefined && totalAmountDzd !== null;

  if (!hasPaymentStatus && !hasAmountInput) {
    res.status(400).json({
      error: 'INVALID_PAYMENT_REQUEST',
      messageAr: 'يرجى تحديد المبلغ المطلوب أو حالة الدفع.',
      messageFr: 'Veuillez indiquer un montant ou un statut de paiement.',
    });
    return;
  }

  if (hasPaymentStatus && paymentStatus !== 'paid' && paymentStatus !== 'unpaid') {
    res.status(400).json({
      error: 'INVALID_PAYMENT_STATUS',
      messageAr: 'حالة الدفع غير صالحة.',
      messageFr: 'Statut de paiement invalide.',
    });
    return;
  }

  let parsedAmount: number | null = null;
  if (hasAmountInput) {
    const candidate = parseCylinderPrice(totalAmountDzd);
    if (candidate === null || candidate <= 0) {
      res.status(400).json({
        error: 'INVALID_AMOUNT',
        messageAr: 'يرجى إدخال مبلغ صحيح أكبر من 0 دج.',
        messageFr: 'Veuillez saisir un montant valide supérieur à 0 DA.',
      });
      return;
    }
    parsedAmount = candidate;
  }

  const safeReason = sanitizeOptionalString(reason, 250);
  if (safeReason === undefined) {
    res.status(400).json({ error: 'INVALID_REASON' });
    return;
  }

  const { date, time, iso } = getTimestampParts();
  const outcome = db.transaction(() => {
    const existing = db
      .prepare(
        `SELECT id, company_id, status, delivery_status, payment_status, delivery_worker_id, total_amount_dzd
         FROM cylinder_orders
         WHERE id = ? AND deleted_at IS NULL`
      )
      .get(orderId) as
      | {
          id: string;
          company_id: string;
          status: string;
          delivery_status: string;
          payment_status: 'paid' | 'unpaid';
          delivery_worker_id: string | null;
          total_amount_dzd: number;
        }
      | undefined;

    if (!existing) {
      return { status: 404, body: { error: 'ORDER_NOT_FOUND' }, existing: null };
    }

    if (existing.status !== 'confirmed') {
      return {
        status: 409,
        body: {
          error: 'ORDER_NOT_CONFIRMED',
          messageAr: 'يجب تأكيد الطلبية أولاً قبل تسجيل حالة الدفع.',
          messageFr: 'Veuillez d’abord confirmer la commande avant de mettre à jour le paiement.',
        },
        existing: null,
      };
    }

    if (parsedAmount !== null && existing.payment_status === 'paid') {
      return {
        status: 409,
        body: {
          error: 'PAYMENT_ALREADY_CONFIRMED',
          messageAr: 'تم تأكيد دفع هذه الطلبية مسبقاً ولا يمكن تعديل المبلغ إلا بعد إلغاء الدفع.',
          messageFr: 'Cette commande est déjà payée — annulez le paiement pour modifier le montant.',
        },
        existing: null,
      };
    }

    const nextPaymentStatus: 'paid' | 'unpaid' = hasPaymentStatus
      ? (paymentStatus as 'paid' | 'unpaid')
      : existing.payment_status;
    let nextAmountDzd = parsedAmount !== null ? parsedAmount : existing.total_amount_dzd;

    if (
      existing.payment_status === 'paid' &&
      nextPaymentStatus === 'unpaid' &&
      (!safeReason || safeReason.trim().length < 3)
    ) {
      return {
        status: 400,
        body: {
          error: 'REVERT_REASON_REQUIRED',
          messageAr: 'يرجى كتابة سبب واضح لإلغاء تأكيد الدفع (3 أحرف على الأقل).',
          messageFr: 'Veuillez indiquer un motif clair pour annuler la confirmation du paiement.',
        },
        existing: null,
      };
    }

    if (nextPaymentStatus === 'paid' && existing.delivery_status !== 'delivered') {
      return {
        status: 409,
        body: {
          error: 'DELIVERY_REQUIRED_BEFORE_PAYMENT',
          messageAr: 'يجب تأكيد تسليم القارورات أولاً قبل تأكيد الدفع.',
          messageFr: 'Veuillez d’abord confirmer la livraison avant de valider le paiement.',
        },
        existing: null,
      };
    }

    // Strict Invoice Gate: Official invoice MUST be sent before payment confirmation
    if (nextPaymentStatus === 'paid' && existing.payment_status !== 'paid') {
      const sentInvoice = db
        .prepare(
          `SELECT id, invoice_number, status, total_ttc_centimes
           FROM invoices
           WHERE cylinder_order_id = ?
           LIMIT 1`
        )
        .get(orderId) as
        | {
            id: string;
            invoice_number: string;
            status: 'draft' | 'sent';
            total_ttc_centimes: number;
          }
        | undefined;

      if (!sentInvoice || sentInvoice.status !== 'sent') {
        return {
          status: 409,
          body: {
            error: 'INVOICE_NOT_SENT',
            messageAr: 'لا يمكن تأكيد الدفع قبل إنشاء الفاتورة الرسمية وإرسالها للمؤسسة.',
            messageFr: 'Impossible de confirmer le paiement avant l’envoi de la facture officielle.',
          },
          existing: null,
        };
      }

      const invoiceTotalDzd = Math.round(Number(sentInvoice.total_ttc_centimes || 0)) / 100;
      if (!Number.isFinite(invoiceTotalDzd) || invoiceTotalDzd <= 0) {
        return {
          status: 400,
          body: {
            error: 'INVALID_INVOICE_AMOUNT',
            messageAr: 'مبلغ الفاتورة المرسلة غير صالح لتأكيد الدفع.',
            messageFr: 'Le montant total de la facture envoyée est invalide.',
          },
          existing: null,
        };
      }

      nextAmountDzd = invoiceTotalDzd;
    } else if (nextPaymentStatus === 'paid' && nextAmountDzd <= 0) {
      return {
        status: 400,
        body: {
          error: 'INVALID_AMOUNT',
          messageAr: 'يرجى تحديد المبلغ المطلوب بشكل صحيح قبل تأكيد الدفع.',
          messageFr: 'Veuillez définir un montant valide avant de confirmer le paiement.',
        },
        existing: null,
      };
    }

    db.prepare(
      `UPDATE cylinder_orders
       SET total_amount_dzd = ?,
           payment_status = ?,
           payment_confirmed_at = CASE WHEN ? = 'paid' THEN COALESCE(payment_confirmed_at, ?) ELSE NULL END,
           updated_at = ?
       WHERE id = ?`
    ).run(nextAmountDzd, nextPaymentStatus, nextPaymentStatus, iso, iso, orderId);

    const amountChanged = nextAmountDzd !== existing.total_amount_dzd;
    let summary: string;
    if (nextPaymentStatus === 'paid' && existing.payment_status !== 'paid') {
      summary = amountChanged
        ? `تعديل المبلغ المطلوب (${existing.total_amount_dzd.toLocaleString()} ← ${nextAmountDzd.toLocaleString()} دج) وتأكيد الدفع الكامل`
        : `تأكيد الدفع الكامل (${nextAmountDzd.toLocaleString()} دج)`;
    } else if (nextPaymentStatus === 'unpaid' && existing.payment_status === 'paid') {
      summary = safeReason
        ? `إلغاء تأكيد الدفع — السبب: ${safeReason}`
        : 'إلغاء تأكيد الدفع (إرجاع إلى غير مدفوع)';
    } else if (amountChanged) {
      summary = `تحديد المبلغ المطلوب: ${existing.total_amount_dzd.toLocaleString()} ← ${nextAmountDzd.toLocaleString()} دج`;
    } else {
      summary = `تحديث المبلغ المطلوب (${nextAmountDzd.toLocaleString()} دج)`;
    }

    logCylinderOrderEvent({
      cylinderOrderId: orderId,
      changedByUserId: req.user?.id ?? null,
      changedByName: req.user?.full_name || 'الإدارة العامة',
      changedByRole: 'admin',
      action: 'payment_updated',
      summary,
      date,
      time,
      iso,
    });

    return { status: 200, body: null, existing, confirmedAmountDzd: nextAmountDzd };
  })();

  if (outcome.status !== 200 || !outcome.existing) {
    res.status(outcome.status).json(outcome.body);
    return;
  }

  invalidateAdminCache(['overview']);
  broadcastToAdmins('cylinder_order:updated', { orderId });
  broadcastToCompany(outcome.existing.company_id, 'cylinder_order:updated', { orderId });
  if (outcome.existing.delivery_worker_id) {
    broadcastToEmployee(outcome.existing.delivery_worker_id, 'cylinder_order:updated', { orderId });
  }

  res.json({
    ok: true,
    order: fetchAdminCylinderOrderById(orderId),
    confirmedAmountDzd: outcome.confirmedAmountDzd,
  });
});

adminCylinderRoutes.patch('/orders/:id/delivery', (req, res) => {
  const orderId = String(req.params.id || '').trim();
  const { deliveryStatus, deliveryProgress, deliveryNote } = req.body as {
    deliveryStatus?: unknown;
    deliveryProgress?: unknown;
    deliveryNote?: unknown;
  };

  const validProgress = ['preparing', 'out_for_delivery', 'delivered', 'delivery_failed'] as const;
  type DeliveryProgressValue = (typeof validProgress)[number];

  let nextProgress: DeliveryProgressValue | null = null;
  if (typeof deliveryProgress === 'string' && validProgress.includes(deliveryProgress as DeliveryProgressValue)) {
    nextProgress = deliveryProgress as DeliveryProgressValue;
  } else if (deliveryStatus === 'delivered') {
    nextProgress = 'delivered';
  } else if (deliveryStatus === 'not_delivered') {
    nextProgress = 'preparing';
  }

  if (!nextProgress) {
    res.status(400).json({
      error: 'INVALID_DELIVERY_STATUS',
      messageAr: 'حالة التسليم غير صالحة.',
      messageFr: 'Statut de livraison invalide.',
    });
    return;
  }

  const safeNote = sanitizeOptionalString(deliveryNote, 300);
  if (safeNote === undefined) {
    res.status(400).json({ error: 'INVALID_NOTE' });
    return;
  }

  const nextDeliveryStatus: 'delivered' | 'not_delivered' =
    nextProgress === 'delivered' ? 'delivered' : 'not_delivered';

  const progressLabelsAr: Record<DeliveryProgressValue, string> = {
    preparing: 'تحويل حالة التسليم إلى قيد التجهيز',
    out_for_delivery: 'تحديث الحالة: خرج للتوصيل',
    delivered: 'تأكيد تسليم القارورات من الإدارة',
    delivery_failed: safeNote ? `تعذر التسليم / تأجيل — ${safeNote}` : 'تأجيل التسليم',
  };

  const { date, time, iso } = getTimestampParts();
  const outcome = db.transaction(() => {
    const existing = db
      .prepare(
        `SELECT id, company_id, status, payment_status, delivery_worker_id
         FROM cylinder_orders
         WHERE id = ? AND deleted_at IS NULL`
      )
      .get(orderId) as
      | {
          id: string;
          company_id: string;
          status: string;
          payment_status: 'paid' | 'unpaid';
          delivery_worker_id: string | null;
        }
      | undefined;

    if (!existing) {
      return { status: 404, body: { error: 'ORDER_NOT_FOUND' }, existing: null };
    }

    if (existing.status !== 'confirmed') {
      return {
        status: 409,
        body: {
          error: 'ORDER_NOT_CONFIRMED',
          messageAr: 'يجب تأكيد الطلبية أولاً قبل تأكيد التسليم.',
          messageFr: 'Veuillez d’abord confirmer la commande avant de confirmer la livraison.',
        },
        existing: null,
      };
    }

    if (nextDeliveryStatus === 'not_delivered' && existing.payment_status === 'paid') {
      return {
        status: 409,
        body: {
          error: 'ORDER_PAID_LOCKED',
          messageAr: 'لا يمكن إلغاء التسليم لطلبية مدفوعة. يرجى إلغاء تأكيد الدفع أولاً.',
          messageFr: 'Impossible d’annuler la livraison d’une commande payée. Annulez d’abord le paiement.',
        },
        existing: null,
      };
    }

    db.prepare(
      `UPDATE cylinder_orders
       SET delivery_status = ?,
           delivery_progress = ?,
           delivery_note = ?,
           delivered_at = ?,
           updated_at = ?
       WHERE id = ?`
    ).run(
      nextDeliveryStatus,
      nextProgress,
      nextProgress === 'delivery_failed' ? safeNote : null,
      nextDeliveryStatus === 'delivered' ? iso : null,
      iso,
      orderId
    );

    logCylinderOrderEvent({
      cylinderOrderId: orderId,
      changedByUserId: req.user?.id ?? null,
      changedByName: req.user?.full_name || 'الإدارة العامة',
      changedByRole: 'admin',
      action: 'delivery_updated',
      summary: progressLabelsAr[nextProgress],
      date,
      time,
      iso,
    });

    return { status: 200, body: null, existing };
  })();

  if (outcome.status !== 200 || !outcome.existing) {
    res.status(outcome.status).json(outcome.body);
    return;
  }

  invalidateAdminCache(['overview']);
  broadcastToAdmins('cylinder_order:updated', { orderId });
  broadcastToCompany(outcome.existing.company_id, 'cylinder_order:updated', {
    orderId,
    deliveryStatus: nextDeliveryStatus,
    deliveryProgress: nextProgress,
  });
  if (outcome.existing.delivery_worker_id) {
    broadcastToEmployee(outcome.existing.delivery_worker_id, 'cylinder_order:updated', {
      orderId,
      deliveryStatus: nextDeliveryStatus,
      deliveryProgress: nextProgress,
    });
  }

  res.json({ ok: true, order: fetchAdminCylinderOrderById(orderId) });
});

adminCylinderRoutes.patch('/orders/:id/worker', (req, res) => {
  const orderId = String(req.params.id || '').trim();
  const body = req.body as { workerId?: unknown; workerName?: unknown };

  const existing = db
    .prepare(
      `SELECT id, serial_number, status, delivery_status, payment_status, delivery_worker_id, delivery_worker_name
       FROM cylinder_orders
       WHERE id = ? AND deleted_at IS NULL`
    )
    .get(orderId) as
    | {
        id: string;
        serial_number: string;
        status: string;
        delivery_status: string;
        payment_status: 'paid' | 'unpaid';
        delivery_worker_id: string | null;
        delivery_worker_name: string | null;
      }
    | undefined;

  if (!existing) {
    res.status(404).json({ error: 'ORDER_NOT_FOUND' });
    return;
  }

  if (existing.status === 'rejected') {
    res.status(409).json({
      error: 'ORDER_REJECTED',
      messageAr: 'لا يمكن تعيين عامل توصيل لطلبية مرفوضة.',
      messageFr: 'Impossible d’assigner un livreur à une commande refusée.',
    });
    return;
  }

  if (existing.delivery_status === 'delivered' || existing.payment_status === 'paid') {
    res.status(409).json({
      error: 'WORKER_LOCKED_DELIVERED',
      messageAr: 'لا يمكن تغيير عامل التوصيل بعد إتمام تسليم الطلبية أو دفعها.',
      messageFr: 'Impossible de modifier le livreur une fois la commande livrée ou payée.',
    });
    return;
  }

  let resolvedWorkerId: string | null = null;
  let resolvedWorkerName: string | null = null;

  const cleanWorkerId = sanitizeOptionalString(body.workerId, 80);
  const cleanWorkerName = sanitizeOptionalString(body.workerName, 120);

  if (cleanWorkerId === undefined || cleanWorkerName === undefined) {
    res.status(400).json({
      error: 'INVALID_WORKER_INPUT',
      messageAr: 'اسم العامل غير صالح أو طويل جداً.',
      messageFr: 'Nom d’employé invalide ou trop long.',
    });
    return;
  }

  if (cleanWorkerId) {
    const emp = db
      .prepare(
        `SELECT id, full_name FROM users WHERE id = ? AND role = 'employee' AND deleted_at IS NULL AND is_active = 1`
      )
      .get(cleanWorkerId) as { id: string; full_name: string } | undefined;

    if (!emp) {
      res.status(404).json({
        error: 'EMPLOYEE_NOT_FOUND',
        messageAr: 'العامل المختار غير موجود أو حسابه معطّل.',
        messageFr: 'Employé introuvable ou désactivé.',
      });
      return;
    }
    resolvedWorkerId = emp.id;
    resolvedWorkerName = emp.full_name;
  } else if (cleanWorkerName) {
    resolvedWorkerId = null;
    resolvedWorkerName = cleanWorkerName;
  }

  const { date, time, iso } = getTimestampParts();
  db.transaction(() => {
    db.prepare(
      `UPDATE cylinder_orders
       SET delivery_worker_id = ?, delivery_worker_name = ?, updated_at = ?
       WHERE id = ?`
    ).run(resolvedWorkerId, resolvedWorkerName, iso, orderId);

    logCylinderOrderEvent({
      cylinderOrderId: orderId,
      changedByUserId: req.user?.id ?? null,
      changedByName: req.user?.full_name || 'الإدارة العامة',
      changedByRole: 'admin',
      action: 'worker_assigned',
      summary: resolvedWorkerName
        ? resolvedWorkerId
          ? `إسناد التوصيل للعامل: ${resolvedWorkerName}`
          : `تسجيل اسم سائق/موصل خارجي: ${resolvedWorkerName}`
        : 'إزالة عامل التوصيل عن الطلبية',
      date,
      time,
      iso,
    });
  })();

  broadcastToAdmins('cylinder_order:updated', { orderId });
  if (existing.delivery_worker_id && existing.delivery_worker_id !== resolvedWorkerId) {
    broadcastToEmployee(existing.delivery_worker_id, 'cylinder_order:updated', { orderId });
  }
  if (resolvedWorkerId && existing.status === 'confirmed') {
    const eventName =
      resolvedWorkerId !== existing.delivery_worker_id
        ? 'cylinder_order:assigned'
        : 'cylinder_order:updated';
    broadcastToEmployee(resolvedWorkerId, eventName, {
      orderId,
      serialNumber: existing.serial_number,
    });
  }

  res.json({ ok: true, order: fetchAdminCylinderOrderById(orderId) });
});

adminCylinderRoutes.delete('/orders/:id', (req, res) => {
  const orderId = String(req.params.id || '').trim();
  const confirmCode =
    typeof (req.body as { confirmCode?: unknown })?.confirmCode === 'string'
      ? (req.body as { confirmCode: string }).confirmCode
      : typeof req.headers['x-delete-confirm-code'] === 'string'
      ? req.headers['x-delete-confirm-code']
      : '';

  if (!confirmCode || !verifyDeleteConfirmCode(confirmCode, req.user?.id)) {
    res.status(403).json({
      error: 'INVALID_CONFIRM_CODE',
      messageAr: 'كود تأكيد الحذف غير صحيح.',
      messageFr: 'Code de confirmation de suppression incorrect.',
    });
    return;
  }

  const existing = db
    .prepare(
      `SELECT id, company_id, delivery_worker_id, payment_status FROM cylinder_orders WHERE id = ? AND deleted_at IS NULL`
    )
    .get(orderId) as
    | {
        id: string;
        company_id: string;
        delivery_worker_id: string | null;
        payment_status: 'paid' | 'unpaid';
      }
    | undefined;

  if (!existing) {
    res.status(404).json({
      error: 'ORDER_NOT_FOUND',
      messageAr: 'الطلبية غير موجودة.',
      messageFr: 'Commande introuvable.',
    });
    return;
  }

  if (existing.payment_status === 'paid') {
    res.status(409).json({
      error: 'CANNOT_DELETE_PAID_ORDER',
      messageAr: 'لا يمكن حذف طلبية قارورات مدفوعة. يرجى إلغاء تأكيد الدفع أولاً.',
      messageFr: 'Impossible de supprimer une commande payée. Annulez d’abord le paiement.',
    });
    return;
  }

  const { date, time, iso } = getTimestampParts();
  db.transaction(() => {
    db.prepare(
      `UPDATE cylinder_orders
       SET deleted_at = ?, deleted_by = ?, updated_at = ?
       WHERE id = ?`
    ).run(iso, req.user!.full_name, iso, orderId);

    logCylinderOrderEvent({
      cylinderOrderId: orderId,
      changedByUserId: req.user?.id ?? null,
      changedByName: req.user?.full_name || 'الإدارة العامة',
      changedByRole: 'admin',
      action: 'deleted',
      summary: 'نقل الطلبية إلى سلة البيانات المحذوفة',
      date,
      time,
      iso,
    });
  })();

  invalidateAdminCache(['overview']);
  broadcastToAdmins('cylinder_order:deleted', { orderId });
  broadcastToCompany(existing.company_id, 'cylinder_order:deleted', { orderId });
  if (existing.delivery_worker_id) {
    broadcastToEmployee(existing.delivery_worker_id, 'cylinder_order:deleted', { orderId });
  }

  res.json({ ok: true });
});
