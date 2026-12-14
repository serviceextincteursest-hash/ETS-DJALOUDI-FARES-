import crypto from 'crypto';
import { Router } from 'express';
import {
  buildPaginationMeta,
  createRateLimiter,
  getTimestampParts,
  parseBoundedPositiveInt,
  parsePaginationParams,
  requireAuth,
  requireRole,
  sanitizeOptionalString,
} from '../auth.ts';
import { invalidateAdminCache } from '../cache.ts';
import { db, logCylinderOrderEvent, recomputeCompanyPermanentClient } from '../db.ts';
import {
  broadcastToAdmins,
  broadcastToCompany,
  broadcastToEmployee,
  calculatePeriodicDates,
  createNotification,
} from '../realtime.ts';
import { compareExtinguisherNames } from '../../src/lib/extinguisherSort.ts';

export const employeeRoutes = Router();

const employeeMutationLimiter = createRateLimiter({
  windowMs: 10 * 60 * 1000,
  maxAttempts: 90,
  keyGenerator: (req) => `emp-mut:${req.user?.id || req.ip || 'unknown'}`,
  messageAr: 'تم إرسال عدد كبير من التحديثات في وقت قصير. يرجى الانتظار قليلاً.',
  messageFr: 'Trop de mises à jour envoyées en peu de temps. Veuillez patienter.',
});

employeeRoutes.use(requireAuth, requireRole('employee'), (_req, res, next) => {
  res.setHeader('Cache-Control', 'private, no-store');
  next();
});

const EMPLOYEE_ALLOWED_STATUSES = [
  'awaiting_collection',
  'collected',
  'in_maintenance',
  'maintenance_completed',
  'delivered',
] as const;

type EmployeeStatus = (typeof EMPLOYEE_ALLOWED_STATUSES)[number];

function attachEmployeeLogs<T extends { id: string; can_edit_actual_count: number }>(orders: T[]) {
  if (orders.length === 0) {
    return [] as Array<Omit<T, 'can_edit_actual_count'> & { can_edit_actual_count: boolean; logs: unknown[] }>;
  }
  const placeholders = orders.map(() => '?').join(',');
  const allLogs = db
    .prepare(
      `SELECT id, order_id, changed_by_name, changed_by_role, previous_status, new_status,
              is_undo, note, changed_at_date, changed_at_time, created_at
       FROM order_status_logs
       WHERE order_id IN (${placeholders})
       ORDER BY created_at DESC`
    )
    .all(...orders.map((o) => o.id)) as Array<{ order_id: string; [key: string]: unknown }>;

  const logsMap = new Map<string, Array<{ order_id: string; [key: string]: unknown }>>();
  for (const log of allLogs) {
    const bucket = logsMap.get(log.order_id);
    if (bucket) {
      bucket.push(log);
    } else {
      logsMap.set(log.order_id, [log]);
    }
  }

  return orders.map((order) => ({
    ...order,
    can_edit_actual_count: Boolean(order.can_edit_actual_count),
    logs: logsMap.get(order.id) || [],
  }));
}

employeeRoutes.get('/orders', (req, res) => {
  const employeeId = req.user!.id;
  const filter = req.query.filter === 'all' ? 'all' : 'active';
  const { page, pageSize } = parsePaginationParams(req.query as Record<string, unknown>, 20);

  const counts = db
    .prepare(
      `SELECT
         COUNT(*) AS all_cnt,
         COUNT(CASE WHEN o.status != 'delivered' THEN 1 END) AS active_cnt
       FROM orders o
       JOIN companies c ON c.id = o.company_id
       WHERE o.assigned_employee_id = ? AND o.deleted_at IS NULL AND o.is_disabled = 0 AND c.deleted_at IS NULL`
    )
    .get(employeeId) as { all_cnt: number; active_cnt: number };

  const total = filter === 'active' ? counts.active_cnt : counts.all_cnt;
  const pagination = buildPaginationMeta(page, pageSize, total);
  const safeOffset = (pagination.page - 1) * pageSize;

  const whereClause =
    filter === 'active'
      ? `o.assigned_employee_id = ? AND o.status != 'delivered' AND o.deleted_at IS NULL AND o.is_disabled = 0 AND c.deleted_at IS NULL`
      : `o.assigned_employee_id = ? AND o.deleted_at IS NULL AND o.is_disabled = 0 AND c.deleted_at IS NULL`;

  // Strictly assigned orders only; strip truck_number, amount_dzd, payment_status!
  const orders = db
    .prepare(
      `SELECT o.id, o.serial_number, o.company_id, o.approximate_count, o.actual_count,
              o.nearest_expiry_date, o.status, o.delivered_at, o.notes, o.created_at, o.updated_at,
              CASE WHEN o.actual_count IS NOT NULL AND o.payment_status != 'paid' THEN 1 ELSE 0 END AS can_edit_actual_count,
              c.name AS company_name, c.company_type, c.wilaya_code, c.address AS company_address,
              c.phone AS company_phone, c.manager_name AS company_manager
       FROM orders o
       JOIN companies c ON c.id = o.company_id
       WHERE ${whereClause}
       ORDER BY
         CASE WHEN o.status = 'delivered' THEN 1 ELSE 0 END ASC,
         o.updated_at DESC
       LIMIT ? OFFSET ?`
    )
    .all(employeeId, pageSize, safeOffset) as Array<{ id: string; can_edit_actual_count: number }>;

  res.json({
    orders: attachEmployeeLogs(orders),
    pagination,
    counts: {
      active: counts.active_cnt,
      all: counts.all_cnt,
    },
  });
});

employeeRoutes.get('/orders/:id', (req, res) => {
  const employeeId = req.user!.id;

  const order = db
    .prepare(
      `SELECT o.id, o.serial_number, o.company_id, o.assigned_employee_id, o.approximate_count, o.actual_count,
              o.nearest_expiry_date, o.status, o.delivered_at, o.notes, o.created_at, o.updated_at,
              CASE WHEN o.actual_count IS NOT NULL AND o.payment_status != 'paid' THEN 1 ELSE 0 END AS can_edit_actual_count,
              c.name AS company_name, c.company_type, c.wilaya_code, c.address AS company_address,
              c.phone AS company_phone, c.manager_name AS company_manager
       FROM orders o
       JOIN companies c ON c.id = o.company_id
       WHERE o.id = ? AND o.deleted_at IS NULL AND o.is_disabled = 0 AND c.deleted_at IS NULL`
    )
    .get(req.params.id) as
    | { id: string; assigned_employee_id: string | null; can_edit_actual_count: number }
    | undefined;

  if (!order) {
    res.status(404).json({ error: 'ORDER_NOT_FOUND' });
    return;
  }

  if (order.assigned_employee_id !== employeeId) {
    res.status(403).json({
      error: 'FORBIDDEN',
      messageAr: 'غير مصرح لك بالوصول إلى عمليات غير مسندة إليك.',
      messageFr: 'Vous n’êtes pas autorisé à consulter une opération qui ne vous est pas assignée.',
    });
    return;
  }

  const logs = db
    .prepare(
      `SELECT id, order_id, changed_by_name, changed_by_role, previous_status, new_status,
              is_undo, note, changed_at_date, changed_at_time, created_at
       FROM order_status_logs
       WHERE order_id = ?
       ORDER BY created_at DESC`
    )
    .all(order.id);

  const { assigned_employee_id: _ignored, can_edit_actual_count, ...safeOrder } = order;
  res.json({
    order: { ...safeOrder, can_edit_actual_count: Boolean(can_edit_actual_count), logs },
  });
});

employeeRoutes.patch('/orders/:id/status', employeeMutationLimiter, (req, res) => {
  const employeeId = req.user!.id;
  const { newStatus, actualCount, isUndo, note } = req.body as {
    newStatus?: unknown;
    actualCount?: unknown;
    isUndo?: unknown;
    note?: unknown;
  };

  if (typeof newStatus !== 'string' || !EMPLOYEE_ALLOWED_STATUSES.includes(newStatus as EmployeeStatus)) {
    res.status(400).json({
      error: 'INVALID_STATUS',
      messageAr: 'الحالة المختارة غير مسموحة ضمن صلاحيات العامل.',
      messageFr: 'Statut non autorisé pour un compte employé.',
    });
    return;
  }

  const safeNote = sanitizeOptionalString(note, 500);
  if (safeNote === undefined) {
    res.status(400).json({
      error: 'INVALID_NOTE',
      messageAr: 'الملاحظة غير صالحة أو طويلة جداً (الحد الأقصى 500 حرف).',
      messageFr: 'Note invalide ou trop longue (500 caractères max).',
    });
    return;
  }

  const { date, time, iso } = getTimestampParts();
  let deliveredAt: string | null = null;
  let periodicDueDate: string | null = null;
  let periodicAlertDate: string | null = null;

  if (newStatus === 'delivered') {
    deliveredAt = date;
    const dates = calculatePeriodicDates(date);
    periodicDueDate = dates.periodicDueDate;
    periodicAlertDate = dates.periodicAlertDate;
  }

  type EmployeeStatusOutcome =
    | { ok: true; orderId: string; companyId: string; actualCount: number | null }
    | { ok: false; status: number; body: Record<string, unknown> };

  let outcome: EmployeeStatusOutcome;

  try {
    outcome = db.transaction((): EmployeeStatusOutcome => {
    const order = db
      .prepare('SELECT * FROM orders WHERE id = ? AND deleted_at IS NULL AND is_disabled = 0')
      .get(req.params.id) as
      | {
          id: string;
          serial_number: string;
          company_id: string;
          assigned_employee_id: string | null;
          status: string;
          approximate_count: number;
          actual_count: number | null;
          payment_status: 'unpaid' | 'paid';
        }
      | undefined;

    if (!order) {
      return { ok: false, status: 404, body: { error: 'ORDER_NOT_FOUND' } };
    }

    if (order.assigned_employee_id !== employeeId) {
      return {
        ok: false,
        status: 403,
        body: {
          error: 'FORBIDDEN',
          messageAr: 'غير مصرح لك بتعديل عملية غير مسندة إليك.',
          messageFr: 'Vous ne pouvez modifier que les opérations qui vous sont assignées.',
        },
      };
    }

    if (order.status === 'awaiting_confirmation') {
      return {
        ok: false,
        status: 403,
        body: {
          error: 'AWAITING_ADMIN_CONFIRMATION',
          messageAr: 'هذا الطلب ما زال بانتظار تأكيد الإدارة هاتفياً قبل بدء الجمع.',
          messageFr: 'Cette commande attend la confirmation téléphonique de l’administration.',
        },
      };
    }

    const currentIdx = EMPLOYEE_ALLOWED_STATUSES.indexOf(order.status as EmployeeStatus);
    const targetIdx = EMPLOYEE_ALLOWED_STATUSES.indexOf(newStatus as EmployeeStatus);

    if (currentIdx === -1 || targetIdx === -1 || currentIdx === targetIdx) {
      return {
        ok: false,
        status: 400,
        body: {
          error: 'INVALID_TRANSITION',
          messageAr: 'انتقال الحالة غير صالح.',
          messageFr: 'Transition de statut invalide.',
        },
      };
    }

    const movingBackward = targetIdx < currentIdx;
    if (movingBackward && order.status === 'delivered' && order.payment_status === 'paid') {
      return {
        ok: false,
        status: 409,
        body: {
          error: 'ORDER_FINALIZED',
          messageAr: 'لا يمكن التراجع عن حالة عملية مكتملة ومغلقة من طرف الإدارة.',
          messageFr: 'Impossible d’annuler une opération déjà clôturée par l’administration.',
        },
      };
    }

    if (!movingBackward && targetIdx !== currentIdx + 1) {
      return {
        ok: false,
        status: 400,
        body: {
          error: 'ORDER_SEQUENCE_REQUIRED',
          messageAr: 'يجب الالتزام بترتيب حالات التتبع خطوة بخطوة.',
          messageFr: 'Veuillez respecter l’ordre séquentiel des étapes de suivi.',
        },
      };
    }

    if (movingBackward && targetIdx !== currentIdx - 1) {
      return {
        ok: false,
        status: 400,
        body: {
          error: 'ORDER_SEQUENCE_REQUIRED',
          messageAr: 'يمكن التراجع مرحلة واحدة فقط في كل مرة.',
          messageFr: 'Le retour arrière est limité à une seule étape à la fois.',
        },
      };
    }

    let resolvedActualCount = order.actual_count;
    if (newStatus === 'collected' && !movingBackward) {
      if (actualCount !== undefined && actualCount !== null) {
        const parsed = parseBoundedPositiveInt(actualCount, 1, 100_000);
        if (parsed === null) {
          return {
            ok: false,
            status: 400,
            body: {
              error: 'INVALID_ACTUAL_COUNT',
              messageAr: 'يرجى إدخال العدد الحقيقي الصحيح للقارورات بعد العد الفعلي (بين 1 و 100000).',
              messageFr: 'Veuillez saisir la quantité réelle exacte après comptage (entre 1 et 100000).',
            },
          };
        }
        if (
          order.payment_status === 'paid' &&
          order.actual_count !== null &&
          parsed !== order.actual_count
        ) {
          return {
            ok: false,
            status: 409,
            body: {
              error: 'ACTUAL_COUNT_LOCKED',
              messageAr: 'لا يمكن تعديل العدد الحقيقي للقارورات بعد إغلاق العملية من طرف الإدارة.',
              messageFr: 'La quantité réelle ne peut plus être modifiée après validation administrative.',
            },
          };
        }
        resolvedActualCount = parsed;
      } else {
        return {
          ok: false,
          status: 400,
          body: {
            error: 'ACTUAL_COUNT_REQUIRED',
            messageAr: 'يجب تسجيل وتأكيد العدد الحقيقي للقارورات عند الانتقال إلى حالة «تم الجمع».',
            messageFr: 'La quantité réelle doit être confirmée lors du passage à « Collecté ».',
          },
        };
      }
    }

    const undoingDelivered = movingBackward && order.status === 'delivered';

    const updateRes = db
      .prepare(
        `UPDATE orders
         SET status = ?,
             actual_count = ?,
             delivered_at = CASE WHEN ? = 'delivered' THEN ? WHEN ? = 1 THEN NULL ELSE delivered_at END,
             periodic_due_date = CASE WHEN ? = 'delivered' THEN ? WHEN ? = 1 THEN NULL ELSE periodic_due_date END,
             periodic_alert_date = CASE WHEN ? = 'delivered' THEN ? WHEN ? = 1 THEN NULL ELSE periodic_alert_date END,
             updated_at = ?
         WHERE id = ? AND status = ? AND is_disabled = 0`
      )
      .run(
        newStatus,
        resolvedActualCount,
        newStatus,
        deliveredAt,
        undoingDelivered ? 1 : 0,
        newStatus,
        periodicDueDate,
        undoingDelivered ? 1 : 0,
        newStatus,
        periodicAlertDate,
        undoingDelivered ? 1 : 0,
        iso,
        order.id,
        order.status
      );

    if (Number(updateRes.changes ?? 0) !== 1) {
      return {
        ok: false,
        status: 409,
        body: {
          error: 'CONCURRENT_STATUS_CONFLICT',
          messageAr: 'تم تحديث حالة الطلب للتو من مستخدم آخر. يرجى تحديث العرض.',
          messageFr: 'Le statut vient d’être modifié par un autre utilisateur.',
        },
      };
    }

    if (newStatus === 'delivered') {
      db.prepare('UPDATE companies SET is_permanent_client = 1 WHERE id = ?').run(order.company_id);
    } else if (undoingDelivered) {
      recomputeCompanyPermanentClient(order.company_id);
    }

    db.prepare(
      `INSERT INTO order_status_logs (
         id, order_id, changed_by_user_id, changed_by_name, changed_by_role,
         previous_status, new_status, is_undo, note, changed_at_date, changed_at_time, created_at
       ) VALUES (?, ?, ?, ?, 'employee', ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      crypto.randomUUID(),
      order.id,
      employeeId,
      req.user!.full_name,
      order.status,
      newStatus,
      movingBackward || Boolean(isUndo) ? 1 : 0,
      safeNote || (undoingDelivered ? 'تراجع عن التسليم من العامل' : null),
      date,
      time,
      iso
    );

    return {
      ok: true,
      orderId: order.id,
      companyId: order.company_id,
      actualCount: resolvedActualCount,
    };
  })();
  } catch (err) {
    if (err instanceof Error && /UNIQUE constraint failed/i.test(err.message)) {
      res.status(409).json({
        error: 'ACTIVE_ORDER_EXISTS',
        messageAr: 'لا يمكن التراجع عن تسليم هذا الطلب لوجود طلب نشط آخر لنفس المؤسسة.',
        messageFr: 'Impossible d’annuler la livraison : une autre commande active existe déjà.',
      });
      return;
    }
    throw err;
  }

  if (!outcome.ok) {
    res.status(outcome.status).json(outcome.body);
    return;
  }

  invalidateAdminCache(['overview']);
  broadcastToAdmins('order:updated', { orderId: outcome.orderId, status: newStatus });
  broadcastToCompany(outcome.companyId, 'order:updated', {
    orderId: outcome.orderId,
    status: newStatus,
  });
  broadcastToEmployee(employeeId, 'order:updated', {
    orderId: outcome.orderId,
    status: newStatus,
  });

  res.json({ ok: true, status: newStatus, actualCount: outcome.actualCount });
});

// Edit confirmed actual_count by assigned employee (silently locked once finalized/paid, without exposing financial data)
employeeRoutes.patch('/orders/:id/actual-count', employeeMutationLimiter, (req, res) => {
  const employeeId = req.user!.id;
  const { actualCount } = req.body as { actualCount?: unknown };

  const parsed = parseBoundedPositiveInt(actualCount, 1, 100_000);
  if (parsed === null) {
    res.status(400).json({
      error: 'INVALID_ACTUAL_COUNT',
      messageAr: 'يرجى إدخال العدد الحقيقي الصحيح للقارورات (عدد صحيح بين 1 و 100000).',
      messageFr: 'Veuillez saisir une quantité réelle valide (entier entre 1 et 100000).',
    });
    return;
  }

  const { date, time, iso } = getTimestampParts();
  const outcome = db.transaction(() => {
    const order = db
      .prepare(
        'SELECT id, company_id, assigned_employee_id, status, actual_count, payment_status FROM orders WHERE id = ? AND deleted_at IS NULL AND is_disabled = 0'
      )
      .get(req.params.id) as
      | {
          id: string;
          company_id: string;
          assigned_employee_id: string | null;
          status: string;
          actual_count: number | null;
          payment_status: 'unpaid' | 'paid';
        }
      | undefined;

    if (!order) {
      return { status: 404, body: { error: 'ORDER_NOT_FOUND' } };
    }

    if (order.assigned_employee_id !== employeeId) {
      return {
        status: 403,
        body: {
          error: 'FORBIDDEN',
          messageAr: 'غير مصرح لك بتعديل عملية غير مسندة إليك.',
          messageFr: 'Vous ne pouvez modifier que les opérations qui vous sont assignées.',
        },
      };
    }

    if (order.actual_count === null) {
      return {
        status: 400,
        body: {
          error: 'ACTUAL_COUNT_NOT_CONFIRMED_YET',
          messageAr: 'يُسجل العدد الحقيقي أولاً عند مرحلة «تم الجمع».',
          messageFr: 'La quantité réelle doit d’abord être enregistrée à l’étape « Collecté ».',
        },
      };
    }

    if (order.payment_status === 'paid') {
      return {
        status: 409,
        body: {
          error: 'ACTUAL_COUNT_LOCKED',
          messageAr: 'لا يمكن تعديل العدد الحقيقي للقارورات بعد تثبيت العملية من طرف الإدارة.',
          messageFr: 'La quantité réelle ne peut plus être modifiée après validation administrative.',
        },
      };
    }

    db.prepare(
      `UPDATE orders SET actual_count = ?, updated_at = ? WHERE id = ? AND payment_status != 'paid'`
    ).run(parsed, iso, order.id);

    if (parsed !== order.actual_count) {
      db.prepare(
        `INSERT INTO order_status_logs (
           id, order_id, changed_by_user_id, changed_by_name, changed_by_role,
           previous_status, new_status, is_undo, note, changed_at_date, changed_at_time, created_at
         ) VALUES (?, ?, ?, ?, 'employee', ?, ?, 0, ?, ?, ?, ?)`
      ).run(
        crypto.randomUUID(),
        order.id,
        employeeId,
        req.user!.full_name,
        order.status,
        order.status,
        `تعديل العدد الحقيقي: ${order.actual_count} ← ${parsed} قارورة`,
        date,
        time,
        iso
      );
    }

    return { status: 200, orderId: order.id, companyId: order.company_id };
  })();

  if (outcome.status !== 200) {
    res.status(outcome.status).json(outcome.body);
    return;
  }

  broadcastToAdmins('order:updated', { orderId: outcome.orderId, actualCount: parsed });
  broadcastToCompany(outcome.companyId!, 'order:updated', {
    orderId: outcome.orderId,
    actualCount: parsed,
  });
  broadcastToEmployee(employeeId, 'order:updated', {
    orderId: outcome.orderId,
    actualCount: parsed,
  });

  res.json({ ok: true, actualCount: parsed });
});

function attachEmployeeCylinderItems<
  T extends { id: string; can_undo_delivery: number }
>(orders: T[]) {
  if (orders.length === 0) {
    return [] as Array<
      Omit<T, 'can_undo_delivery'> & {
        can_undo_delivery: boolean;
        items: Array<{
          id: string;
          catalog_code: string;
          cylinder_name: string;
          category: 'poudre' | 'co2' | 'eau';
          quantity: number;
        }>;
      }
    >;
  }

  const placeholders = orders.map(() => '?').join(', ');
  // Strictly strip all price/financial columns (unit_price_dzd, line_total_dzd)
  const items = db
    .prepare(
      `SELECT i.id, i.cylinder_order_id, i.catalog_code, i.cylinder_name, i.category, i.quantity
       FROM cylinder_order_items i
       LEFT JOIN cylinder_catalog c ON c.code = i.catalog_code
       WHERE i.cylinder_order_id IN (${placeholders})
       ORDER BY COALESCE(c.sort_order, 999) ASC, i.cylinder_name ASC`
    )
    .all(...orders.map((o) => o.id)) as Array<{
    id: string;
    cylinder_order_id: string;
    catalog_code: string;
    cylinder_name: string;
    category: 'poudre' | 'co2' | 'eau';
    quantity: number;
  }>;

  const byOrder = new Map<
    string,
    Array<{
      id: string;
      catalog_code: string;
      cylinder_name: string;
      category: 'poudre' | 'co2' | 'eau';
      quantity: number;
    }>
  >();

  for (const item of items) {
    const clean = {
      id: item.id,
      catalog_code: item.catalog_code,
      cylinder_name: item.cylinder_name,
      category: item.category,
      quantity: item.quantity,
    };
    const list = byOrder.get(item.cylinder_order_id);
    if (list) list.push(clean);
    else byOrder.set(item.cylinder_order_id, [clean]);
  }

  for (const list of byOrder.values()) {
    list.sort((a, b) =>
      compareExtinguisherNames(
        { name: a.cylinder_name, id: a.catalog_code, category: a.category },
        { name: b.cylinder_name, id: b.catalog_code, category: b.category }
      )
    );
  }

  return orders.map((order) => {
    const { can_undo_delivery, ...rest } = order;
    return {
      ...rest,
      can_undo_delivery: Boolean(can_undo_delivery),
      items: byOrder.get(order.id) ?? [],
    };
  });
}

employeeRoutes.get('/cylinder-orders', (req, res) => {
  const employeeId = req.user!.id;
  const filter = req.query.filter === 'all' ? 'all' : 'active';
  const { page, pageSize } = parsePaginationParams(req.query as Record<string, unknown>, 20);

  const counts = db
    .prepare(
      `SELECT
         COUNT(*) AS all_cnt,
         COUNT(CASE WHEN co.delivery_status != 'delivered' THEN 1 END) AS active_cnt
       FROM cylinder_orders co
       JOIN companies c ON c.id = co.company_id
       WHERE co.delivery_worker_id = ?
         AND co.status = 'confirmed'
         AND co.deleted_at IS NULL
         AND c.deleted_at IS NULL`
    )
    .get(employeeId) as { all_cnt: number; active_cnt: number };

  const total = filter === 'active' ? counts.active_cnt : counts.all_cnt;
  const pagination = buildPaginationMeta(page, pageSize, total);
  const safeOffset = (pagination.page - 1) * pageSize;

  const whereClause =
    filter === 'active'
      ? `co.delivery_worker_id = ? AND co.status = 'confirmed' AND co.delivery_status != 'delivered' AND co.deleted_at IS NULL AND c.deleted_at IS NULL`
      : `co.delivery_worker_id = ? AND co.status = 'confirmed' AND co.deleted_at IS NULL AND c.deleted_at IS NULL`;

  // Strictly assigned & confirmed orders only; strip all prices, totals, payment_status, and internal admin notes
  const rows = db
    .prepare(
      `SELECT co.id, co.serial_number, co.total_quantity, co.delivery_status,
              COALESCE(co.delivery_progress, CASE WHEN co.delivery_status = 'delivered' THEN 'delivered' ELSE 'preparing' END) AS delivery_progress,
              co.delivery_note, co.delivered_at,
              co.notes, co.confirmed_at, co.created_at, co.updated_at,
              CASE WHEN co.delivery_status = 'delivered' AND co.payment_status != 'paid' THEN 1 ELSE 0 END AS can_undo_delivery,
              c.name AS company_name, c.company_type, c.wilaya_code,
              c.address AS company_address, c.phone AS company_phone,
              c.manager_name AS company_manager
       FROM cylinder_orders co
       JOIN companies c ON c.id = co.company_id
       WHERE ${whereClause}
       ORDER BY
         CASE WHEN co.delivery_status = 'delivered' THEN 1 ELSE 0 END ASC,
         co.updated_at DESC
       LIMIT ? OFFSET ?`
    )
    .all(employeeId, pageSize, safeOffset) as Array<{
    id: string;
    can_undo_delivery: number;
  }>;

  res.json({
    orders: attachEmployeeCylinderItems(rows),
    pagination,
    counts: {
      active: counts.active_cnt,
      all: counts.all_cnt,
    },
  });
});

employeeRoutes.patch('/cylinder-orders/:id/delivery', employeeMutationLimiter, (req, res) => {
  const employeeId = req.user!.id;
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

  if (nextProgress === 'delivery_failed' && (!safeNote || safeNote.trim().length < 3)) {
    res.status(400).json({
      error: 'DELIVERY_FAILURE_REASON_REQUIRED',
      messageAr: 'يرجى توضيح سبب تعذر التسليم أو التأجيل (3 أحرف على الأقل).',
      messageFr: 'Veuillez préciser le motif du report ou de l’échec de livraison.',
    });
    return;
  }

  const nextDeliveryStatus: 'delivered' | 'not_delivered' =
    nextProgress === 'delivered' ? 'delivered' : 'not_delivered';

  const progressLabelsAr: Record<DeliveryProgressValue, string> = {
    preparing: 'إرجاع الحالة إلى قيد التجهيز',
    out_for_delivery: 'انطلاق التوصيل نحو المؤسسة (خرج للتوصيل)',
    delivered: 'تأكيد تسليم القارورات الجديدة للمؤسسة',
    delivery_failed: `تعذر التسليم / تأجيل — السبب: ${safeNote}`,
  };

  const { date, time, iso } = getTimestampParts();
  const outcome = db.transaction(() => {
    const existing = db
      .prepare(
        `SELECT co.id, co.serial_number, co.company_id, co.status, co.delivery_status, co.payment_status,
                co.delivery_worker_id, c.name AS company_name
         FROM cylinder_orders co
         JOIN companies c ON c.id = co.company_id
         WHERE co.id = ? AND co.deleted_at IS NULL`
      )
      .get(orderId) as
      | {
          id: string;
          serial_number: string;
          company_id: string;
          status: string;
          delivery_status: string;
          payment_status: 'paid' | 'unpaid';
          delivery_worker_id: string | null;
          company_name: string;
        }
      | undefined;

    if (!existing) {
      return {
        status: 404,
        body: { error: 'ORDER_NOT_FOUND' },
        companyId: null as string | null,
        serialNumber: null as string | null,
        companyName: null as string | null,
      };
    }

    if (existing.delivery_worker_id !== employeeId) {
      return {
        status: 403,
        body: {
          error: 'FORBIDDEN',
          messageAr: 'غير مصرح لك بتحديث طلبية توصيل غير مسندة إليك.',
          messageFr: 'Vous ne pouvez mettre à jour que les livraisons qui vous sont assignées.',
        },
        companyId: null as string | null,
        serialNumber: null as string | null,
        companyName: null as string | null,
      };
    }

    if (existing.status !== 'confirmed') {
      return {
        status: 409,
        body: {
          error: 'ORDER_NOT_CONFIRMED',
          messageAr: 'هذه الطلبية غير مؤكدة حالياً من طرف الإدارة.',
          messageFr: 'Cette commande n’est pas encore confirmée par l’administration.',
        },
        companyId: null as string | null,
        serialNumber: null as string | null,
        companyName: null as string | null,
      };
    }

    if (nextDeliveryStatus === 'not_delivered' && existing.payment_status === 'paid') {
      return {
        status: 409,
        body: {
          error: 'ORDER_FINALIZED',
          messageAr: 'لا يمكن إلغاء التسليم بعد تثبيت وإغلاق الطلبية من طرف الإدارة.',
          messageFr: 'Impossible d’annuler la livraison après clôture par l’administration.',
        },
        companyId: null as string | null,
        serialNumber: null as string | null,
        companyName: null as string | null,
      };
    }

    db.prepare(
      `UPDATE cylinder_orders
       SET delivery_status = ?,
           delivery_progress = ?,
           delivery_note = ?,
           delivered_at = ?,
           updated_at = ?
       WHERE id = ? AND delivery_worker_id = ?`
    ).run(
      nextDeliveryStatus,
      nextProgress,
      nextProgress === 'delivery_failed' ? safeNote : null,
      nextDeliveryStatus === 'delivered' ? iso : null,
      iso,
      orderId,
      employeeId
    );

    logCylinderOrderEvent({
      cylinderOrderId: orderId,
      changedByUserId: employeeId,
      changedByName: req.user!.full_name,
      changedByRole: 'employee',
      action: 'delivery_updated',
      summary: progressLabelsAr[nextProgress],
      date,
      time,
      iso,
    });

    return {
      status: 200,
      body: {
        ok: true,
        deliveryStatus: nextDeliveryStatus,
        deliveryProgress: nextProgress,
        deliveryNote: nextProgress === 'delivery_failed' ? safeNote : null,
      },
      companyId: existing.company_id,
      serialNumber: existing.serial_number,
      companyName: existing.company_name,
    };
  })();

  if (outcome.status !== 200) {
    res.status(outcome.status).json(outcome.body);
    return;
  }

  if (nextProgress === 'delivery_failed' && outcome.companyId) {
    createNotification({
      type: 'system',
      titleAr: `تعذر توصيل طلبية القارورات (${outcome.serialNumber}) — ${outcome.companyName}`,
      titleFr: `Livraison reportée (${outcome.serialNumber}) — ${outcome.companyName}`,
      messageAr: `العامل ${req.user!.full_name}: ${safeNote}`,
      messageFr: `Employé ${req.user!.full_name} : ${safeNote}`,
      companyId: outcome.companyId,
      metadata: {
        category: 'cylinder_order',
        cylinderOrderId: orderId,
        serialNumber: outcome.serialNumber,
      },
    });
  }

  invalidateAdminCache(['overview']);
  broadcastToAdmins('cylinder_order:updated', {
    orderId,
    deliveryStatus: nextDeliveryStatus,
    deliveryProgress: nextProgress,
  });
  if (outcome.companyId) {
    broadcastToCompany(outcome.companyId, 'cylinder_order:updated', {
      orderId,
      deliveryStatus: nextDeliveryStatus,
      deliveryProgress: nextProgress,
    });
  }
  broadcastToEmployee(employeeId, 'cylinder_order:updated', {
    orderId,
    deliveryStatus: nextDeliveryStatus,
    deliveryProgress: nextProgress,
  });

  res.json(outcome.body);
});


