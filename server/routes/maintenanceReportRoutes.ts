import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { Router } from 'express';
import {
  buildPaginationMeta,
  getTimestampParts,
  isValidStrictEmail,
  normalizeAlgerianPhone,
  parseBoundedPositiveInt,
  parsePaginationParams,
} from '../auth.ts';
import { invalidateAdminCache } from '../cache.ts';
import { db, getReportPdfFilePath, REPORTS_DIR } from '../db.ts';
import { sendMaintenanceReportEmail } from '../mailer.ts';
import {
  buildReportDisplayFilename,
  generateMaintenanceReportPdf,
  REPLACED_PART_CATALOG,
  type ReplacedPartItem,
  type ReplacedPartKey,
} from '../maintenanceReportPdf.ts';
import { broadcastToAdmins } from '../realtime.ts';

export const adminMaintenanceReportRoutes = Router();

const ALLOWED_PART_KEYS = new Set<ReplacedPartKey>(REPLACED_PART_CATALOG.map((p) => p.key));
const REPORT_ALLOWED_STATUSES = new Set(['in_maintenance', 'maintenance_completed', 'delivered']);
const sendingOrderLocks = new Set<string>();

interface MaintenanceReportRow {
  id: string;
  order_id: string;
  company_id: string;
  order_serial_number: string;
  company_name: string;
  company_phone: string;
  company_email: string;
  status: 'draft' | 'sent';
  replaced_parts_json: string;
  unserviceable_enabled: number;
  unserviceable_count: number;
  report_date: string;
  pdf_display_filename: string | null;
  pdf_storage_filename: string | null;
  pdf_size_bytes: number | null;
  admin_seen_at: string | null;
  created_by_user_id: string | null;
  created_by_name: string | null;
  sent_by_user_id: string | null;
  sent_by_name: string | null;
  sent_at: string | null;
  created_at: string;
  updated_at: string;
}

function formatYmdToDmy(ymd: string): string {
  const [y, m, d] = ymd.slice(0, 10).split('-');
  if (!y || !m || !d) return ymd;
  return `${d}/${m}/${y}`;
}

function parseReplacedPartsJson(raw: string | null | undefined): ReplacedPartItem[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<ReplacedPartKey>();
    const items: ReplacedPartItem[] = [];
    for (const entry of parsed) {
      if (!entry || typeof entry !== 'object') continue;
      const key = String((entry as { key?: unknown }).key || '') as ReplacedPartKey;
      const qty = parseBoundedPositiveInt((entry as { quantity?: unknown }).quantity, 1, 9999);
      if (ALLOWED_PART_KEYS.has(key) && qty !== null && !seen.has(key)) {
        seen.add(key);
        items.push({ key, quantity: qty });
      }
    }
    return items;
  } catch {
    return [];
  }
}

export function serializeMaintenanceReport(row: MaintenanceReportRow) {
  const replacedParts = parseReplacedPartsJson(row.replaced_parts_json);
  return {
    id: row.id,
    order_id: row.order_id,
    company_id: row.company_id,
    order_serial_number: row.order_serial_number,
    company_name: row.company_name,
    company_phone: row.company_phone,
    company_email: row.company_email,
    status: row.status,
    replaced_parts: replacedParts,
    unserviceable_enabled: row.unserviceable_enabled === 1,
    unserviceable_count: row.unserviceable_enabled === 1 ? row.unserviceable_count : 0,
    report_date: row.report_date,
    report_date_dmy: formatYmdToDmy(row.report_date),
    pdf_display_filename:
      row.pdf_display_filename || buildReportDisplayFilename(row.company_name, row.company_phone),
    pdf_size_bytes: row.pdf_size_bytes,
    admin_seen_at: row.admin_seen_at ?? null,
    created_by_name: row.created_by_name,
    sent_by_name: row.sent_by_name,
    sent_at: row.sent_at,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function validateIncomingReportPayload(body: unknown):
  | {
      ok: true;
      replacedParts: ReplacedPartItem[];
      unserviceableEnabled: boolean;
      unserviceableCount: number;
    }
  | { ok: false; error: string; messageAr: string; messageFr: string } {
  const data = (body && typeof body === 'object' ? body : {}) as {
    replacedParts?: unknown;
    unserviceableEnabled?: unknown;
    unserviceableCount?: unknown;
  };

  const replacedParts: ReplacedPartItem[] = [];
  const seen = new Set<ReplacedPartKey>();

  if (data.replacedParts !== undefined) {
    if (!Array.isArray(data.replacedParts)) {
      return {
        ok: false,
        error: 'INVALID_REPLACED_PARTS',
        messageAr: 'صيغة القطع المستبدلة غير صالحة.',
        messageFr: 'Format des pièces remplacées invalide.',
      };
    }
    for (const rawItem of data.replacedParts) {
      if (!rawItem || typeof rawItem !== 'object') {
        return {
          ok: false,
          error: 'INVALID_REPLACED_PART_ITEM',
          messageAr: 'بيانات إحدى القطع المستبدلة غير صالحة.',
          messageFr: 'Données de pièce remplacée invalides.',
        };
      }
      const key = String((rawItem as { key?: unknown }).key || '').trim() as ReplacedPartKey;
      if (!ALLOWED_PART_KEYS.has(key)) {
        return {
          ok: false,
          error: 'UNKNOWN_REPLACED_PART',
          messageAr: 'تم تحديد قطعة مستبدلة غير معروفة.',
          messageFr: 'Pièce remplacée inconnue.',
        };
      }
      if (seen.has(key)) continue;
      const qty = parseBoundedPositiveInt((rawItem as { quantity?: unknown }).quantity, 1, 9999);
      if (qty === null) {
        return {
          ok: false,
          error: 'INVALID_PART_QUANTITY',
          messageAr: 'يرجى إدخال كمية صحيحة (1 على الأقل) لكل قطعة مستبدلة محددة.',
          messageFr: 'Veuillez saisir une quantité valide (au moins 1) pour chaque pièce sélectionnée.',
        };
      }
      seen.add(key);
      replacedParts.push({ key, quantity: qty });
    }
  }

  // Keep canonical catalog display order
  const orderIndex = new Map<ReplacedPartKey, number>(
    REPLACED_PART_CATALOG.map((item, idx) => [item.key, idx])
  );
  replacedParts.sort((a, b) => (orderIndex.get(a.key) ?? 0) - (orderIndex.get(b.key) ?? 0));

  const unserviceableEnabled = Boolean(data.unserviceableEnabled);
  let unserviceableCount = 0;

  if (unserviceableEnabled) {
    const parsedCount = parseBoundedPositiveInt(data.unserviceableCount, 1, 9999);
    if (parsedCount === null) {
      return {
        ok: false,
        error: 'INVALID_UNSERVICEABLE_COUNT',
        messageAr: 'يرجى إدخال عدد صحيح (1 على الأقل) للقارورات غير القابلة للصيانة.',
        messageFr: 'Veuillez saisir un nombre valide (au moins 1) pour les extincteurs non réparables.',
      };
    }
    unserviceableCount = parsedCount;
  }

  if (replacedParts.length === 0 && !unserviceableEnabled) {
    return {
      ok: false,
      error: 'EMPTY_REPORT_SELECTION',
      messageAr: 'يرجى تحديد قطعة مستبدلة واحدة على الأقل أو القارورات غير القابلة للصيانة.',
      messageFr:
        'Veuillez sélectionner au moins une pièce remplacée ou les extincteurs non réparables.',
    };
  }

  return {
    ok: true,
    replacedParts,
    unserviceableEnabled,
    unserviceableCount,
  };
}

// 1. List SENT maintenance reports grouped by company with search by company name or phone + pagination
adminMaintenanceReportRoutes.get('/', (req, res) => {
  const q = String(req.query.q || '').trim().toLowerCase().slice(0, 100);
  const { page, pageSize } = parsePaginationParams(req.query as Record<string, unknown>, 20);

  const whereParts: string[] = ["r.status = 'sent'"];
  const params: unknown[] = [];

  if (q) {
    const like = `%${q}%`;
    const qDigits = normalizeAlgerianPhone(q).replace(/\D/g, '');
    if (qDigits.length >= 2) {
      const digitsLike = `%${qDigits}%`;
      whereParts.push(
        `(LOWER(r.company_name) LIKE ? OR LOWER(r.company_phone) LIKE ? OR REPLACE(REPLACE(REPLACE(REPLACE(r.company_phone, ' ', ''), '-', ''), '+', ''), '.', '') LIKE ? OR LOWER(r.order_serial_number) LIKE ?)`
      );
      params.push(like, like, digitsLike, like);
    } else {
      whereParts.push(
        `(LOWER(r.company_name) LIKE ? OR LOWER(r.company_phone) LIKE ? OR LOWER(r.order_serial_number) LIKE ?)`
      );
      params.push(like, like, like);
    }
  }

  const whereSql = `WHERE ${whereParts.join(' AND ')}`;

  const totalCompanies = (
    db
      .prepare(`SELECT COUNT(DISTINCT r.company_id) AS cnt FROM maintenance_reports r ${whereSql}`)
      .get(...params) as { cnt: number }
  ).cnt;

  const totalReports = (
    db
      .prepare(`SELECT COUNT(*) AS cnt FROM maintenance_reports r ${whereSql}`)
      .get(...params) as { cnt: number }
  ).cnt;

  const pagination = buildPaginationMeta(page, pageSize, totalCompanies);
  const offset = (pagination.page - 1) * pagination.pageSize;

  const companyGroups = db
    .prepare(
      `SELECT r.company_id,
              MAX(COALESCE(r.sent_at, r.created_at)) AS latest_sent_at,
              COUNT(*) AS reports_count,
              SUM(CASE WHEN r.admin_seen_at IS NULL THEN 1 ELSE 0 END) AS unseen_count
       FROM maintenance_reports r
       ${whereSql}
       GROUP BY r.company_id
       ORDER BY latest_sent_at DESC
       LIMIT ? OFFSET ?`
    )
    .all(...params, pagination.pageSize, offset) as Array<{
    company_id: string;
    latest_sent_at: string | null;
    reports_count: number;
    unseen_count: number;
  }>;

  let allRows: MaintenanceReportRow[] = [];
  if (companyGroups.length > 0) {
    const ids = companyGroups.map((g) => g.company_id);
    const placeholders = ids.map(() => '?').join(', ');
    allRows = db
      .prepare(
        `SELECT r.*
         FROM maintenance_reports r
         WHERE r.status = 'sent' AND r.company_id IN (${placeholders})
         ORDER BY COALESCE(r.sent_at, r.created_at) ASC, r.created_at ASC`
      )
      .all(...ids) as unknown as MaintenanceReportRow[];
  }

  const rowsByCompany = new Map<string, ReturnType<typeof serializeMaintenanceReport>[]>();
  for (const row of allRows) {
    const list = rowsByCompany.get(row.company_id) || [];
    list.push(serializeMaintenanceReport(row));
    rowsByCompany.set(row.company_id, list);
  }

  const companies = companyGroups.map((group) => {
    const companyReports = rowsByCompany.get(group.company_id) || [];
    const latestReport = companyReports[companyReports.length - 1];
    return {
      company_id: group.company_id,
      company_name: latestReport?.company_name ?? '',
      company_phone: latestReport?.company_phone ?? '',
      company_email: latestReport?.company_email ?? '',
      latest_sent_at: group.latest_sent_at,
      reports_count: companyReports.length,
      unseen_count: Number(group.unseen_count || 0),
      reports: companyReports,
    };
  });

  res.json({
    companies,
    reports: allRows.map(serializeMaintenanceReport),
    totalReports,
    pagination,
  });
});

// 1b. Mark all sent maintenance reports as seen by admin (clears sidebar badge automatically)
adminMaintenanceReportRoutes.post('/mark-seen', (_req, res) => {
  const { iso: nowIso } = getTimestampParts();
  const info = db
    .prepare(
      `UPDATE maintenance_reports
       SET admin_seen_at = ?
       WHERE status = 'sent' AND admin_seen_at IS NULL`
    )
    .run(nowIso);

  if (info.changes > 0) {
    invalidateAdminCache(['overview']);
    broadcastToAdmins('maintenance_report:seen', { markedCount: info.changes });
  }

  res.json({
    ok: true,
    markedCount: info.changes,
  });
});

// 2. Get report for a specific order (draft or sent) — always fresh from SQLite
adminMaintenanceReportRoutes.get('/by-order/:orderId', (req, res) => {
  const orderId = String(req.params.orderId || '').trim();
  const row = db
    .prepare(`SELECT * FROM maintenance_reports WHERE order_id = ? LIMIT 1`)
    .get(orderId) as MaintenanceReportRow | undefined;

  res.setHeader('Cache-Control', 'private, no-store, max-age=0');
  res.json({
    report: row ? serializeMaintenanceReport(row) : null,
    verifiedByServer: true,
  });
});

// 3. Create or update draft maintenance report ("تأكيد التقرير")
adminMaintenanceReportRoutes.put('/by-order/:orderId', (req, res) => {
  const orderId = String(req.params.orderId || '').trim();
  const orderRow = db
    .prepare(
      `SELECT o.id, o.serial_number, o.company_id, o.status, o.payment_status, o.is_disabled, o.deleted_at,
              c.name AS company_name, c.phone AS company_phone, c.email AS company_email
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
        payment_status: string;
        is_disabled: number;
        company_name: string;
        company_phone: string;
        company_email: string;
      }
    | undefined;

  if (!orderRow) {
    res.status(404).json({
      error: 'ORDER_NOT_FOUND',
      messageAr: 'طلب الصيانة غير موجود.',
      messageFr: 'Commande de maintenance introuvable.',
    });
    return;
  }

  if (!REPORT_ALLOWED_STATUSES.has(orderRow.status)) {
    res.status(409).json({
      error: 'ORDER_STATUS_NOT_ELIGIBLE',
      messageAr: 'يمكن إعداد تقرير الصيانة بدءاً من مرحلة «تتم الصيانة» وحتى «تم التسليم».',
      messageFr:
        'Le rapport de maintenance peut être créé à partir de « En maintenance » jusqu’à « Livré ».',
    });
    return;
  }

  if (orderRow.payment_status === 'paid') {
    res.status(409).json({
      error: 'ORDER_ALREADY_PAID',
      messageAr: 'تم تأكيد الدفع لهذا الطلب، ولا يمكن إنشاء أو تعديل تقرير الصيانة بعد الدفع.',
      messageFr:
        'Cette commande est déjà payée ; il n’est plus possible de créer ou modifier un rapport de maintenance.',
    });
    return;
  }

  if (orderRow.is_disabled === 1) {
    res.status(409).json({
      error: 'ORDER_DISABLED',
      messageAr: 'هذا الطلب معطّل حالياً ولا يمكن تعديل تقريره.',
      messageFr: 'Cette commande est désactivée.',
    });
    return;
  }

  const existing = db
    .prepare(`SELECT * FROM maintenance_reports WHERE order_id = ? LIMIT 1`)
    .get(orderId) as MaintenanceReportRow | undefined;

  if (existing && existing.status === 'sent') {
    res.status(409).json({
      error: 'REPORT_ALREADY_SENT',
      messageAr: 'تم إرسال هذا التقرير مسبقاً ولا يمكن تعديله أو إعادة إرساله.',
      messageFr: 'Ce rapport a déjà été envoyé et ne peut plus être modifié.',
    });
    return;
  }

  const validated = validateIncomingReportPayload(req.body);
  if (!validated.ok) {
    res.status(400).json({
      error: validated.error,
      messageAr: validated.messageAr,
      messageFr: validated.messageFr,
    });
    return;
  }

  const { date: todayYmd, iso: nowIso } = getTimestampParts();
  const replacedPartsJson = JSON.stringify(validated.replacedParts);
  const displayFilename = buildReportDisplayFilename(orderRow.company_name, orderRow.company_phone);

  if (existing) {
    db.prepare(
      `UPDATE maintenance_reports
       SET company_name = ?,
           company_phone = ?,
           company_email = ?,
           replaced_parts_json = ?,
           unserviceable_enabled = ?,
           unserviceable_count = ?,
           report_date = ?,
           pdf_display_filename = ?,
           updated_at = ?
       WHERE id = ? AND status = 'draft'`
    ).run(
      orderRow.company_name,
      orderRow.company_phone,
      orderRow.company_email,
      replacedPartsJson,
      validated.unserviceableEnabled ? 1 : 0,
      validated.unserviceableCount,
      todayYmd,
      displayFilename,
      nowIso,
      existing.id
    );
  } else {
    db.prepare(
      `INSERT INTO maintenance_reports (
         id, order_id, company_id, order_serial_number,
         company_name, company_phone, company_email,
         status, replaced_parts_json, unserviceable_enabled, unserviceable_count,
         report_date, pdf_display_filename,
         created_by_user_id, created_by_name, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      crypto.randomUUID(),
      orderRow.id,
      orderRow.company_id,
      orderRow.serial_number,
      orderRow.company_name,
      orderRow.company_phone,
      orderRow.company_email,
      replacedPartsJson,
      validated.unserviceableEnabled ? 1 : 0,
      validated.unserviceableCount,
      todayYmd,
      displayFilename,
      req.user?.id ?? null,
      req.user?.full_name ?? 'الإدارة',
      nowIso,
      nowIso
    );
  }

  const saved = db
    .prepare(`SELECT * FROM maintenance_reports WHERE order_id = ? LIMIT 1`)
    .get(orderId) as unknown as MaintenanceReportRow;

  invalidateAdminCache(['overview']);
  broadcastToAdmins('maintenance_report:updated', { orderId, reportId: saved.id });

  res.json({
    report: serializeMaintenanceReport(saved),
  });
});

// 4. Generate official A4 PDF, send via Gmail SMTP, and permanently archive ONLY after email succeeds
adminMaintenanceReportRoutes.post('/by-order/:orderId/send', async (req, res) => {
  const orderId = String(req.params.orderId || '').trim();

  if (sendingOrderLocks.has(orderId)) {
    res.status(409).json({
      error: 'REPORT_SEND_IN_PROGRESS',
      messageAr: 'جاري إرسال هذا التقرير حالياً، يرجى الانتظار لحظة.',
      messageFr: 'L’envoi de ce rapport est déjà en cours, veuillez patienter.',
    });
    return;
  }

  sendingOrderLocks.add(orderId);
  try {
    const orderRow = db
      .prepare(
        `SELECT o.id, o.serial_number, o.company_id, o.status, o.payment_status, o.is_disabled,
                c.name AS company_name, c.phone AS company_phone, c.email AS company_email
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
          payment_status: string;
          is_disabled: number;
          company_name: string;
          company_phone: string;
          company_email: string;
        }
      | undefined;

    if (!orderRow) {
      res.status(404).json({
        error: 'ORDER_NOT_FOUND',
        messageAr: 'طلب الصيانة غير موجود.',
        messageFr: 'Commande de maintenance introuvable.',
      });
      return;
    }

    if (!REPORT_ALLOWED_STATUSES.has(orderRow.status)) {
      res.status(409).json({
        error: 'ORDER_STATUS_NOT_ELIGIBLE',
        messageAr: 'يمكن إرسال تقرير الصيانة بدءاً من مرحلة «تتم الصيانة» وحتى «تم التسليم».',
        messageFr:
          'Le rapport de maintenance peut être envoyé à partir de « En maintenance » jusqu’à « Livré ».',
      });
      return;
    }

    if (orderRow.payment_status === 'paid') {
      res.status(409).json({
        error: 'ORDER_ALREADY_PAID',
        messageAr: 'تم تأكيد الدفع لهذا الطلب، ولا يمكن إرسال تقرير الصيانة بعد الدفع.',
        messageFr:
          'Cette commande est déjà payée ; il n’est plus possible d’envoyer un rapport de maintenance.',
      });
      return;
    }

    if (orderRow.is_disabled === 1) {
      res.status(409).json({
        error: 'ORDER_DISABLED',
        messageAr: 'هذا الطلب معطّل حالياً ولا يمكن إرسال تقريره.',
        messageFr: 'Cette commande est désactivée.',
      });
      return;
    }

    const reportRow = db
      .prepare(`SELECT * FROM maintenance_reports WHERE order_id = ? LIMIT 1`)
      .get(orderId) as MaintenanceReportRow | undefined;

    if (!reportRow) {
      res.status(404).json({
        error: 'REPORT_NOT_FOUND',
        messageAr: 'يرجى إعداد وتأكيد بيانات التقرير أولاً قبل الإرسال.',
        messageFr: 'Veuillez d’abord préparer et confirmer le rapport avant de l’envoyer.',
      });
      return;
    }

    if (reportRow.status === 'sent') {
      res.status(409).json({
        error: 'REPORT_ALREADY_SENT',
        alreadySent: true,
        report: serializeMaintenanceReport(reportRow),
        messageAr: `تم التأكد عبر الخادم: تم إرسال ملف تقرير الصيانة فعلاً إلى بريد المؤسسة (${reportRow.company_email}) ولا يمكن إرساله مرة أخرى.`,
        messageFr: `Vérifié par le serveur : le rapport PDF a déjà été envoyé à l’adresse de l’entreprise (${reportRow.company_email}) et ne peut pas être renvoyé.`,
      });
      return;
    }

    const recipientEmail = String(orderRow.company_email || '').trim();
    if (!isValidStrictEmail(recipientEmail)) {
      res.status(400).json({
        error: 'COMPANY_EMAIL_INVALID',
        messageAr: 'البريد الإلكتروني المسجل للمؤسسة غير صالح أو غير متوفر.',
        messageFr: 'L’adresse e-mail enregistrée de l’entreprise est invalide ou manquante.',
      });
      return;
    }

    const replacedParts = parseReplacedPartsJson(reportRow.replaced_parts_json);
    const unserviceableEnabled = reportRow.unserviceable_enabled === 1;
    const unserviceableCount = unserviceableEnabled ? reportRow.unserviceable_count : 0;

    if (replacedParts.length === 0 && (!unserviceableEnabled || unserviceableCount < 1)) {
      res.status(400).json({
        error: 'EMPTY_REPORT_SELECTION',
        messageAr: 'لا يمكن إرسال تقرير فارغ. يرجى تحديد عنصر واحد على الأقل.',
        messageFr: 'Impossible d’envoyer un rapport vide. Sélectionnez au moins un élément.',
      });
      return;
    }

    const { date: sendDateYmd, iso: sendIso } = getTimestampParts();
    const reportDateDmy = formatYmdToDmy(sendDateYmd);
    const displayFilename = buildReportDisplayFilename(orderRow.company_name, orderRow.company_phone);
    const reportCode = `RPT-${orderRow.serial_number.replace(/[^A-Za-z0-9\-]/g, '')}`;

    // Step 1: Generate official A4 PDF
    let pdfBuffer: Buffer;
    try {
      pdfBuffer = await generateMaintenanceReportPdf({
        reportCode,
        orderSerialNumber: orderRow.serial_number,
        companyName: orderRow.company_name,
        companyPhone: orderRow.company_phone,
        reportDateDmy,
        replacedParts,
        unserviceableEnabled,
        unserviceableCount,
      });
    } catch (pdfErr) {
      res.status(500).json({
        error: 'PDF_GENERATION_FAILED',
        messageAr: 'تعذر إنشاء ملف PDF لتقرير الصيانة. يرجى المحاولة مرة أخرى.',
        messageFr: 'Impossible de générer le fichier PDF du rapport de maintenance.',
        detail: pdfErr instanceof Error ? pdfErr.message : undefined,
      });
      return;
    }

    // Step 2: Send PDF attachment via Gmail SMTP — MUST succeed before persisting as sent!
    try {
      await sendMaintenanceReportEmail({
        recipientEmail,
        companyName: orderRow.company_name,
        companyPhone: orderRow.company_phone,
        orderSerialNumber: orderRow.serial_number,
        reportDateDmy,
        pdfFilename: displayFilename,
        pdfBuffer,
      });
    } catch (mailErr) {
      const code = (mailErr as { code?: string }).code;
      if (code === 'SMTP_NOT_CONFIGURED') {
        res.status(503).json({
          error: 'SMTP_NOT_CONFIGURED',
          messageAr:
            'خدمة إرسال البريد (Gmail SMTP) غير مفعّلة في إعدادات الخادم (SMTP_USER / SMTP_PASS). لم يتم تسجيل التقرير كمرسل.',
          messageFr:
            'Le service Gmail SMTP n’est pas configuré sur le serveur (SMTP_USER / SMTP_PASS). Le rapport n’a pas été marqué comme envoyé.',
        });
        return;
      }
      res.status(502).json({
        error: 'EMAIL_DELIVERY_FAILED',
        messageAr:
          'فشل إرسال التقرير إلى بريد المؤسسة عبر Gmail. يرجى التحقق من إعدادات البريد والاتصال ثم المحاولة مجدداً. لم يتم تسجيل التقرير كمرسل.',
        messageFr:
          'Échec de l’envoi du rapport par Gmail. Veuillez vérifier la configuration SMTP et réessayer. Le rapport n’a pas été marqué comme envoyé.',
      });
      return;
    }

    // Step 3: Email succeeded -> atomically store permanent PDF file + mark report as 'sent' in SQLite
    fs.mkdirSync(REPORTS_DIR, { recursive: true });
    const storageFilename = `report-${reportRow.id}.pdf`;
    const targetPath = getReportPdfFilePath(storageFilename);
    if (!targetPath) {
      res.status(500).json({
        error: 'INVALID_STORAGE_PATH',
        messageAr: 'تعذر حفظ نسخة التقرير في التخزين الدائم.',
        messageFr: 'Impossible d’archiver le fichier PDF.',
      });
      return;
    }

    const tmpTargetPath = `${targetPath}.tmp-${crypto.randomBytes(6).toString('hex')}`;
    fs.writeFileSync(tmpTargetPath, pdfBuffer, { mode: 0o600 });
    fs.renameSync(tmpTargetPath, targetPath);

    db.prepare(
      `UPDATE maintenance_reports
       SET status = 'sent',
           company_name = ?,
           company_phone = ?,
           company_email = ?,
           report_date = ?,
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
      orderRow.company_name,
      orderRow.company_phone,
      recipientEmail,
      sendDateYmd,
      displayFilename,
      storageFilename,
      pdfBuffer.length,
      req.user?.id ?? null,
      req.user?.full_name ?? 'الإدارة',
      sendIso,
      sendIso,
      reportRow.id
    );

    const updated = db
      .prepare(`SELECT * FROM maintenance_reports WHERE id = ? LIMIT 1`)
      .get(reportRow.id) as unknown as MaintenanceReportRow;

    invalidateAdminCache(['overview']);
    broadcastToAdmins('maintenance_report:sent', {
      orderId,
      reportId: updated.id,
      companyName: updated.company_name,
    });

    res.json({
      report: serializeMaintenanceReport(updated),
      messageAr: `تم إنشاء تقرير الصيانة وإرساله بنجاح إلى ${recipientEmail} وحفظ نسخة دائمة منه.`,
      messageFr: `Rapport généré, envoyé avec succès à ${recipientEmail} et archivé définitivement.`,
    });
  } finally {
    sendingOrderLocks.delete(orderId);
  }
});

// 5. Serve archived PDF (inline preview or direct download with exact UTF-8 Arabic filename)
adminMaintenanceReportRoutes.get('/:id/pdf', async (req, res) => {
  const reportId = String(req.params.id || '').trim();
  const row = db
    .prepare(`SELECT * FROM maintenance_reports WHERE id = ? AND status = 'sent' LIMIT 1`)
    .get(reportId) as MaintenanceReportRow | undefined;

  if (!row) {
    res.status(404).json({
      error: 'REPORT_PDF_NOT_FOUND',
      messageAr: 'ملف PDF الخاص بهذا التقرير غير متوفر.',
      messageFr: 'Fichier PDF du rapport introuvable.',
    });
    return;
  }

  const storageFilename = row.pdf_storage_filename || `report-${row.id}.pdf`;
  const filePath = getReportPdfFilePath(storageFilename);
  let pdfBytes: Buffer | null = null;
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
    const replacedParts = parseReplacedPartsJson(row.replaced_parts_json);
    const unserviceableEnabled = row.unserviceable_enabled === 1;
    const unserviceableCount = unserviceableEnabled ? row.unserviceable_count : 0;
    const reportCode = `RPT-${String(row.order_serial_number || '').replace(/[^A-Za-z0-9\-]/g, '')}`;
    const reportDateDmy = formatYmdToDmy(row.report_date || '');
    pdfBytes = await generateMaintenanceReportPdf({
      reportCode,
      orderSerialNumber: row.order_serial_number,
      companyName: row.company_name,
      companyPhone: row.company_phone,
      reportDateDmy,
      replacedParts,
      unserviceableEnabled,
      unserviceableCount,
    });
    if (filePath) {
      try {
        fs.mkdirSync(REPORTS_DIR, { recursive: true });
        const tmpPath = `${filePath}.tmp-${crypto.randomBytes(6).toString('hex')}`;
        fs.writeFileSync(tmpPath, pdfBytes, { mode: 0o600 });
        fs.renameSync(tmpPath, filePath);
      } catch {
        // Non-fatal fallback
      }
    }
  }

  const displayName =
    row.pdf_display_filename || buildReportDisplayFilename(row.company_name, row.company_phone);
  const safeDisplayName =
    displayName
      .replace(/[\/\\:*?"<>|\r\n\t\x00-\x1f]/g, '-')
      .replace(/\s+/g, ' ')
      .trim() || 'maintenance-report.pdf';
  const finalDisplayName = safeDisplayName.toLowerCase().endsWith('.pdf')
    ? safeDisplayName
    : `${safeDisplayName}.pdf`;
  const isDownload = req.query.download === '1' || req.query.download === 'true';
  const dispositionType = isDownload ? 'attachment' : 'inline';
  const encodedFilename = encodeURIComponent(finalDisplayName);

  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader(
    'Content-Disposition',
    `${dispositionType}; filename="maintenance-report.pdf"; filename*=UTF-8''${encodedFilename}`
  );
  res.setHeader('Content-Length', pdfBytes.length);
  res.setHeader('Cache-Control', 'private, no-store, max-age=0');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.end(pdfBytes);
});
