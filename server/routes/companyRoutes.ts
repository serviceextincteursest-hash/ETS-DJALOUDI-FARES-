import crypto from 'crypto';
import { Router } from 'express';
import {
  buildPaginationMeta,
  createRateLimiter,
  generateUniqueOrderSerial,
  getTimestampParts,
  isValidIsoDateString,
  parseBoundedPositiveInt,
  parsePaginationParams,
  requireAuth,
  requireRole,
  sanitizeOptionalString,
} from '../auth.ts';
import { invalidateAdminCache } from '../cache.ts';
import { db } from '../db.ts';
import { broadcastToAdmins, broadcastToCompany, broadcastToEmployee, createNotification } from '../realtime.ts';
import { findWilaya, isConstantineWilaya } from '../wilayas.ts';
import { companyCylinderRoutes } from './cylinderRoutes.ts';

export const companyRoutes = Router();

const companyOrderRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  maxAttempts: 20,
  keyGenerator: (req) => `company-order:${req.user?.id || req.ip || 'unknown'}`,
  messageAr: 'تم إرسال عدة طلبات في وقت قصير. يرجى الانتظار قليلاً.',
  messageFr: 'Trop de demandes en peu de temps. Veuillez patienter.',
});

companyRoutes.use(requireAuth, requireRole('company'), (_req, res, next) => {
  res.setHeader('Cache-Control', 'private, no-store');
  next();
});

companyRoutes.use('/cylinders', companyCylinderRoutes);

function hasCompanyDeliveredService(companyId: string): boolean {
  const deliveredMaintenance = db
    .prepare(
      `SELECT 1 FROM orders
       WHERE company_id = ? AND status = 'delivered' AND deleted_at IS NULL AND is_disabled = 0
       LIMIT 1`
    )
    .get(companyId);
  if (deliveredMaintenance) return true;

  const deliveredCylinders = db
    .prepare(
      `SELECT 1 FROM cylinder_orders
       WHERE company_id = ?
         AND status = 'confirmed'
         AND (delivery_status = 'delivered' OR delivery_progress = 'delivered')
         AND deleted_at IS NULL
       LIMIT 1`
    )
    .get(companyId);
  return Boolean(deliveredCylinders);
}

function hasCompanyUndeliveredCylinderOrder(companyId: string): boolean {
  const row = db
    .prepare(
      `SELECT 1 FROM cylinder_orders
       WHERE company_id = ?
         AND deleted_at IS NULL
         AND (
           status = 'pending'
           OR (
             status = 'confirmed'
             AND COALESCE(delivery_status, 'not_delivered') != 'delivered'
             AND COALESCE(delivery_progress, 'preparing') != 'delivered'
           )
         )
       LIMIT 1`
    )
    .get(companyId);
  return Boolean(row);
}

function attachLogsToOrders<T extends { id: string }>(orders: T[]) {
  if (orders.length === 0) {
    return [] as Array<T & { logs: unknown[] }>;
  }
  const placeholders = orders.map(() => '?').join(',');
  const allLogs = db
    .prepare(
      `SELECT id, order_id, previous_status, new_status, is_undo, changed_at_date, changed_at_time, created_at
       FROM order_status_logs
       WHERE order_id IN (${placeholders})
       ORDER BY created_at ASC`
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
    logs: logsMap.get(order.id) || [],
  }));
}

companyRoutes.get('/dashboard', (req, res) => {
  const companyId = req.user!.company_id;
  if (!companyId) {
    res.status(403).json({ error: 'FORBIDDEN' });
    return;
  }

  const company = db
    .prepare(
      `SELECT id, company_type, name, nis_number, manager_name, phone, email, wilaya_code, address, is_permanent_client
       FROM companies WHERE id = ? AND approval_status = 'approved' AND deleted_at IS NULL`
    )
    .get(companyId) as
    | {
        id: string;
        company_type: 'public' | 'private';
        name: string;
        nis_number: string | null;
        manager_name: string;
        phone: string;
        email: string;
        wilaya_code: string;
        address: string;
        is_permanent_client: number;
      }
    | undefined;

  if (!company) {
    res.status(404).json({ error: 'COMPANY_NOT_FOUND' });
    return;
  }

  const wilaya = findWilaya(company.wilaya_code);
  const { page, pageSize, offset } = parsePaginationParams(
    req.query as Record<string, unknown>,
    20
  );

  // Strictly scoped to this companyId ONLY, never exposing truck_number or employee credentials
  const activeRow = db
    .prepare(
      `SELECT id, serial_number, company_id, approximate_count,
              CASE WHEN status IN ('collected', 'in_maintenance', 'maintenance_completed', 'delivered')
                   THEN actual_count ELSE NULL END AS actual_count,
              nearest_expiry_date, status, payment_status, amount_dzd,
              payment_confirmed_at, delivered_at, periodic_due_date,
              created_by_role, created_at, updated_at
        FROM orders
        WHERE company_id = ? AND status != 'delivered' AND deleted_at IS NULL AND is_disabled = 0
        ORDER BY created_at DESC
        LIMIT 1`
    )
    .get(companyId) as { id: string; [key: string]: unknown } | undefined;

  const totalPast = (
    db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM orders WHERE company_id = ? AND status = 'delivered' AND deleted_at IS NULL AND is_disabled = 0`
      )
      .get(companyId) as { cnt: number }
  ).cnt;

  const pastPagination = buildPaginationMeta(page, pageSize, totalPast);
  const safeOffset = (pastPagination.page - 1) * pageSize;

  const pastRows = db
    .prepare(
      `SELECT id, serial_number, company_id, approximate_count, actual_count,
              nearest_expiry_date, status, payment_status, amount_dzd,
              payment_confirmed_at, delivered_at, periodic_due_date,
              created_by_role, created_at, updated_at
       FROM orders
       WHERE company_id = ? AND status = 'delivered' AND deleted_at IS NULL AND is_disabled = 0
       ORDER BY created_at DESC
       LIMIT ? OFFSET ?`
    )
    .all(companyId, pageSize, totalPast > 0 ? safeOffset : offset) as Array<{
    id: string;
    [key: string]: unknown;
  }>;

  const combined = activeRow ? [activeRow, ...pastRows] : pastRows;
  const enrichedCombined = attachLogsToOrders(combined);

  const activeOrder = activeRow ? enrichedCombined[0] : null;
  const pastOrders = activeRow ? enrichedCombined.slice(1) : enrichedCombined;

  const canSubmitComplaint = hasCompanyDeliveredService(companyId);
  const hasActiveCylinderOrder = hasCompanyUndeliveredCylinderOrder(companyId);

  res.json({
    company,
    wilaya,
    activeOrder,
    pastOrders,
    pastPagination,
    allOrders: enrichedCombined,
    canSubmitComplaint,
    hasActiveCylinderOrder,
  });
});

companyRoutes.post('/orders', companyOrderRateLimiter, (req, res) => {
  const companyId = req.user!.company_id;
  if (!companyId) {
    res.status(403).json({ error: 'FORBIDDEN' });
    return;
  }

  const company = db
    .prepare(
      'SELECT id, name, wilaya_code, address, phone, is_permanent_client, approval_status FROM companies WHERE id = ? AND deleted_at IS NULL'
    )
    .get(companyId) as
    | {
        id: string;
        name: string;
        wilaya_code: string;
        address: string;
        phone: string;
        is_permanent_client: number;
        approval_status: string;
      }
    | undefined;

  if (!company || company.approval_status !== 'approved') {
    res.status(403).json({ error: 'COMPANY_NOT_APPROVED' });
    return;
  }

  const { approximateCount, nearestExpiryDate } = req.body as {
    approximateCount?: unknown;
    nearestExpiryDate?: unknown;
  };

  const count = parseBoundedPositiveInt(approximateCount, 1, 100_000);
  if (count === null) {
    res.status(400).json({
      error: 'INVALID_COUNT',
      messageAr: 'يرجى إدخال عدد تقريبي صحيح لقارورات الإطفاء (بين 1 و 100000).',
      messageFr: 'Veuillez saisir un nombre approximatif valide d’extincteurs (entre 1 et 100000).',
    });
    return;
  }

  if (!isConstantineWilaya(company.wilaya_code) && count < 25) {
    res.status(400).json({
      error: 'MIN_EXTINGUISHERS_REQUIRED',
      messageAr: 'يجب أن يكون عدد القارورات مساوياً أو أكثر من 25 قارورة للمؤسسات خارج ولاية قسنطينة.',
      messageFr: 'Le nombre d’extincteurs doit être supérieur ou égal à 25 pour les établissements hors Constantine.',
    });
    return;
  }

  if (typeof nearestExpiryDate !== 'string' || !isValidIsoDateString(nearestExpiryDate)) {
    res.status(400).json({
      error: 'MISSING_EXPIRY_DATE',
      messageAr: 'يرجى تحديد تاريخ صالح لانتهاء صلاحية أقرب قارورة.',
      messageFr: 'Veuillez indiquer une date d’expiration valide (AAAA-MM-JJ).',
    });
    return;
  }

  const orderId = crypto.randomUUID();
  const serialNumber = generateUniqueOrderSerial();
  const { date, time, iso } = getTimestampParts();

  try {
    const conflict = db.transaction(() => {
      const freshCompany = db
        .prepare('SELECT is_permanent_client FROM companies WHERE id = ?')
        .get(companyId) as { is_permanent_client: number } | undefined;

      if (freshCompany?.is_permanent_client === 1) {
        return {
          status: 403,
          body: {
            error: 'PERMANENT_CLIENT_ADMIN_MANAGED',
            messageAr:
              'مؤسستكم مسجلة كزبون دائم. في العمليات اللاحقة تتولى الإدارة إنشاء طلب الصيانة عند حلول موعدها الدوري.',
            messageFr:
              'Votre établissement est enregistré comme client permanent. L’administration crée automatiquement les commandes périodiques.',
          },
        };
      }

      const existingActive = db
        .prepare(
          `SELECT id, serial_number FROM orders WHERE company_id = ? AND status != 'delivered' AND deleted_at IS NULL AND is_disabled = 0 LIMIT 1`
        )
        .get(companyId) as { id: string; serial_number: string } | undefined;

      if (existingActive) {
        return {
          status: 409,
          body: {
            error: 'ACTIVE_ORDER_EXISTS',
            messageAr: `لا يمكن تقديم طلب ثانٍ أثناء وجود طلب قيد المعالجة (${existingActive.serial_number}). ينتهي الطلب عند تسليم القارورات.`,
            messageFr: `Impossible de soumettre une nouvelle demande tant que la commande (${existingActive.serial_number}) est en cours.`,
          },
        };
      }

      db.prepare(
        `INSERT INTO orders (
           id, serial_number, company_id, approximate_count, nearest_expiry_date,
           status, payment_status, created_by_role, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, 'awaiting_confirmation', 'unpaid', 'company', ?, ?)`
      ).run(orderId, serialNumber, companyId, count, nearestExpiryDate.trim(), iso, iso);

      db.prepare(
        `INSERT INTO order_status_logs (
           id, order_id, changed_by_user_id, changed_by_name, changed_by_role,
           previous_status, new_status, is_undo, note, changed_at_date, changed_at_time, created_at
         ) VALUES (?, ?, ?, ?, 'company', NULL, 'awaiting_confirmation', 0, ?, ?, ?, ?)`
      ).run(
        crypto.randomUUID(),
        orderId,
        req.user!.id,
        company.name,
        'طلب صيانة جديد من المؤسسة',
        date,
        time,
        iso
      );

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
        error: 'ACTIVE_ORDER_EXISTS',
        messageAr: 'يوجد طلب قيد المعالجة حالياً لهذه المؤسسة.',
        messageFr: 'Une commande est déjà en cours pour cet établissement.',
      });
      return;
    }
    throw err;
  }

  invalidateAdminCache(['overview']);

  createNotification({
    type: 'maintenance_request',
    titleAr: `طلب صيانة جديد (${serialNumber}) — ${company.name}`,
    titleFr: `Nouvelle demande (${serialNumber}) — ${company.name}`,
    messageAr: `العدد التقريبي: ${count} قارورة · الهاتف: ${company.phone}`,
    messageFr: `Quantité approx. : ${count} extincteurs · Tél : ${company.phone}`,
    companyId,
    orderId,
    metadata: { serialNumber, approximateCount: count },
  });

  broadcastToAdmins('order:created', { orderId, companyId, serialNumber });

  const createdOrder = db
    .prepare(
      `SELECT id, serial_number, company_id, approximate_count, actual_count,
              nearest_expiry_date, status, payment_status, amount_dzd, created_at, updated_at
       FROM orders WHERE id = ?`
    )
    .get(orderId);

  res.status(201).json({
    order: createdOrder,
    confirmationMessageAr: 'سيتم الاتصال بكم هاتفياً على الرقم المهني للتأكيد وتقديم خدمتنا الراقية',
    confirmationMessageFr: 'Nous vous contacterons par téléphone sur votre numéro professionnel pour confirmer et vous offrir notre service d’excellence.',
  });
});

companyRoutes.post('/orders/:id/cancel', companyOrderRateLimiter, (req, res) => {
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
    const order = db
      .prepare(
        `SELECT o.id, o.serial_number, o.company_id, o.assigned_employee_id, o.status, o.payment_status,
                o.is_disabled, o.notes, c.name AS company_name
         FROM orders o
         JOIN companies c ON c.id = o.company_id
         WHERE o.id = ? AND o.deleted_at IS NULL`
      )
      .get(orderId) as
      | {
          id: string;
          serial_number: string;
          company_id: string;
          assigned_employee_id: string | null;
          status: string;
          payment_status: string;
          is_disabled: number;
          notes: string | null;
          company_name: string;
        }
      | undefined;

    if (!order || order.is_disabled === 1) {
      return { status: 404, body: { error: 'ORDER_NOT_FOUND' } };
    }

    if (order.company_id !== companyId) {
      return { status: 403, body: { error: 'FORBIDDEN' } };
    }

    if (order.status !== 'awaiting_confirmation' || order.payment_status === 'paid') {
      return {
        status: 409,
        body: {
          error: 'ORDER_CANNOT_BE_CANCELLED',
          messageAr: 'لا يمكن إلغاء الطلب بعد تأكيده من طرف الإدارة. يرجى التواصل هاتفياً مع الإدارة.',
          messageFr: 'Cette commande a déjà été confirmée par l’administration et ne peut plus être annulée ici.',
        },
      };
    }

    const cancelNote = safeReason
      ? `تم الإلغاء من طرف المؤسسة قبل التأكيد — السبب: ${safeReason}`
      : 'تم الإلغاء من طرف المؤسسة قبل التأكيد';
    const nextNotes = order.notes ? `${order.notes} | ${cancelNote}` : cancelNote;

    db.prepare(
      `UPDATE orders SET is_disabled = 1, assigned_employee_id = NULL, notes = ?, updated_at = ? WHERE id = ?`
    ).run(nextNotes, iso, order.id);

    db.prepare(
      `INSERT INTO order_status_logs (
         id, order_id, changed_by_user_id, changed_by_name, changed_by_role,
         previous_status, new_status, is_undo, note, changed_at_date, changed_at_time, created_at
       ) VALUES (?, ?, ?, ?, 'company', 'awaiting_confirmation', 'awaiting_confirmation', 1, ?, ?, ?, ?)`
    ).run(
      crypto.randomUUID(),
      order.id,
      req.user!.id,
      order.company_name,
      cancelNote,
      date,
      time,
      iso
    );

    return {
      status: 200,
      body: { ok: true },
      serialNumber: order.serial_number,
      companyName: order.company_name,
      assignedEmployeeId: order.assigned_employee_id,
      cancelNote,
    };
  })();

  if (outcome.status !== 200) {
    res.status(outcome.status).json(outcome.body);
    return;
  }

  invalidateAdminCache(['overview']);
  createNotification({
    type: 'system',
    titleAr: `إلغاء طلب صيانة (${outcome.serialNumber}) — ${outcome.companyName}`,
    titleFr: `Annulation demande (${outcome.serialNumber}) — ${outcome.companyName}`,
    messageAr: outcome.cancelNote!,
    messageFr: 'La demande a été annulée par l’établissement avant confirmation.',
    companyId,
    orderId,
  });
  broadcastToAdmins('order:updated', { orderId });
  broadcastToCompany(companyId, 'order:updated', { orderId });
  if (outcome.assignedEmployeeId) {
    broadcastToEmployee(outcome.assignedEmployeeId, 'order:updated', { orderId });
  }

  res.json({ ok: true });
});

companyRoutes.get('/orders/:id', (req, res) => {
  const companyId = req.user!.company_id;
  const order = db
    .prepare(
      `SELECT id, serial_number, company_id, approximate_count,
              CASE WHEN status IN ('collected', 'in_maintenance', 'maintenance_completed', 'delivered')
                   THEN actual_count ELSE NULL END AS actual_count,
              nearest_expiry_date, status, payment_status, amount_dzd,
              payment_confirmed_at, delivered_at, periodic_due_date,
              created_by_role, created_at, updated_at
       FROM orders
       WHERE id = ? AND deleted_at IS NULL AND is_disabled = 0`
    )
    .get(req.params.id) as { id: string; company_id: string } | undefined;

  if (!order) {
    res.status(404).json({ error: 'ORDER_NOT_FOUND' });
    return;
  }

  if (order.company_id !== companyId) {
    res.status(403).json({ error: 'FORBIDDEN' });
    return;
  }

  const logs = db
    .prepare(
      `SELECT id, order_id, previous_status, new_status, is_undo, changed_at_date, changed_at_time, created_at
       FROM order_status_logs
       WHERE order_id = ?
       ORDER BY created_at ASC`
    )
    .all(order.id);

  res.json({ order: { ...order, logs } });
});

companyRoutes.post('/complaints', companyOrderRateLimiter, (req, res) => {
  const companyId = req.user!.company_id;
  if (!companyId) {
    res.status(403).json({ error: 'FORBIDDEN' });
    return;
  }

  const company = db
    .prepare(
      `SELECT id, name, phone, email, wilaya_code
       FROM companies
       WHERE id = ? AND approval_status = 'approved' AND deleted_at IS NULL`
    )
    .get(companyId) as
    | { id: string; name: string; phone: string; email: string; wilaya_code: string }
    | undefined;

  if (!company) {
    res.status(404).json({ error: 'COMPANY_NOT_FOUND' });
    return;
  }

  if (!hasCompanyDeliveredService(companyId)) {
    res.status(403).json({
      error: 'COMPLAINT_NOT_ELIGIBLE',
      messageAr: 'يتاح تقديم الملاحظات أو الشكاوى بعد إتمام وتسليم أول عملية صيانة أو طلبية قارورات.',
      messageFr:
        'L’envoi de remarques ou réclamations est disponible après la livraison de votre première opération.',
    });
    return;
  }

  const rawMessage = (req.body as { message?: unknown })?.message;
  const trimmedMessage = typeof rawMessage === 'string' ? rawMessage.trim() : '';

  if (trimmedMessage.length < 5) {
    res.status(400).json({
      error: 'MESSAGE_TOO_SHORT',
      messageAr: 'يرجى كتابة ملاحظتكم أو شكواكم بشكل واضح (5 أحرف على الأقل).',
      messageFr: 'Veuillez rédiger votre remarque ou réclamation (5 caractères minimum).',
    });
    return;
  }

  if (trimmedMessage.length > 2000) {
    res.status(400).json({
      error: 'MESSAGE_TOO_LONG',
      messageAr: 'الحد الأقصى لطول الملاحظة أو الشكوى هو 2000 حرف.',
      messageFr: 'La longueur maximale est de 2000 caractères.',
    });
    return;
  }

  const complaintId = crypto.randomUUID();
  const { iso } = getTimestampParts();

  db.prepare(
    `INSERT INTO company_complaints (id, company_id, message, status, created_at)
     VALUES (?, ?, ?, 'open', ?)`
  ).run(complaintId, companyId, trimmedMessage, iso);

  const previewText =
    trimmedMessage.length > 140 ? `${trimmedMessage.slice(0, 140)}…` : trimmedMessage;

  invalidateAdminCache(['overview']);
  createNotification({
    type: 'system',
    titleAr: `ملاحظة أو شكوى جديدة — ${company.name}`,
    titleFr: `Nouvelle remarque / réclamation — ${company.name}`,
    messageAr: previewText,
    messageFr: previewText,
    companyId,
    metadata: {
      category: 'complaint',
      complaintId,
      companyName: company.name,
    },
  });
  broadcastToAdmins('complaint:created', { complaintId, companyId });

  res.status(201).json({
    ok: true,
    complaint: {
      id: complaintId,
      company_id: companyId,
      message: trimmedMessage,
      status: 'open',
      created_at: iso,
    },
  });
});

