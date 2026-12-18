import { spawn } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { Router } from 'express';
import {
  ADMIN_PDF_TICKET_TTL_MS,
  buildPaginationMeta,
  createAdminPdfTicket,
  createRateLimiter,
  generateStrongPassword,
  generateUniqueOrderSerial,
  generateUniqueUsername,
  getTimestampParts,
  isValidAlgerianMobilePhone,
  isValidIsoDateString,
  isValidStrictEmail,
  normalizeAlgerianPhone,
  parseBoundedPositiveAmount,
  parseBoundedPositiveInt,
  parsePaginationParams,
  requireAuth,
  requireRole,
  revokeAllUserSessions,
  revokeOtherUserSessionsAndDeviceKeys,
  sanitizeOptionalString,
  verifyAdminPdfTicket,
} from '../auth.ts';
import { getAdminCache, invalidateAdminCache, setAdminCache } from '../cache.ts';
import {
  createDatabaseBackup,
  db,
  decryptCredentialPassword,
  disableAdminTotpConfig,
  enableAdminTotpConfig,
  encryptCredentialPassword,
  getAdminPendingTotpSecret,
  getAdminTotpBackupHashes,
  getAdminTotpLastStep,
  getAdminTotpMetadata,
  getAdminTotpSecret,
  getBackupFilePath,
  hashPasswordAsync,
  isAdminTotpEnabled,
  isAdminTotpEnvConfigured,
  listDatabaseBackups,
  logCylinderOrderEvent,
  recomputeCompanyPermanentClient,
  setAdminPendingTotpSecret,
  setAdminTotpBackupHashes,
  setAdminTotpLastStep,
  setStoredDeleteConfirmCode,
  setStoredRevealSecret,
  verifyDeleteConfirmCode,
  verifyPasswordAsync,
  verifyRevealSecret,
} from '../db.ts';
import { sendCompanyCredentialsEmail, sendPaymentReminderEmail } from '../mailer.ts';
import { getMonitoringSnapshot } from '../monitoring.ts';
import { generateFinalPlatformReportPdf } from '../platformReportPdf.ts';
import {
  broadcastToAdmins,
  broadcastToCompany,
  broadcastToEmployee,
  calculatePeriodicDates,
  checkOverduePrivatePayments,
  checkPeriodicMaintenanceDue,
  disconnectUserSockets,
} from '../realtime.ts';
import {
  buildOtpAuthUri,
  generateBase32Secret,
  generateQrDataUrl,
  generateRecoveryCodes,
  normalizeRecoveryCode,
  verifyTotpCode,
} from '../totp.ts';
import { findWilaya, isConstantineWilaya } from '../wilayas.ts';
import { adminCylinderRoutes } from './cylinderRoutes.ts';
import { adminDebtReceivableRoutes } from './debtReceivableRoutes.ts';
import { adminFinancialPaperRoutes } from './financialPaperRoutes.ts';
import { adminInvoiceRoutes, serializeInvoiceRow } from './invoiceRoutes.ts';
import {
  adminMaintenanceReportRoutes,
  serializeMaintenanceReport,
} from './maintenanceReportRoutes.ts';

export const adminRoutes = Router();

const ADMIN_PDF_TICKET_PATH_RE =
  /^(?:\/(?:invoices|financial-papers|maintenance-reports)\/[A-Za-z0-9_-]+\/pdf|\/platform-report-pdf|\/export-project|\/backups\/[A-Za-z0-9._-]+\/download)$/;

adminRoutes.use((_req, res, next) => {
  res.setHeader('Cache-Control', 'private, no-store, max-age=0');
  next();
});
adminRoutes.use((req, res, next) => {
  if (
    req.method === 'GET' &&
    ADMIN_PDF_TICKET_PATH_RE.test(req.path) &&
    typeof req.query.dt === 'string' &&
    req.query.dt.trim().length > 0
  ) {
    const ticketUser = verifyAdminPdfTicket(req.query.dt);
    if (ticketUser) {
      req.user = ticketUser;
      next();
      return;
    }
  }
  requireAuth(req, res, () => {
    requireRole('admin')(req, res, next);
  });
});

adminRoutes.get('/pdf-ticket', (req, res) => {
  if (!req.user || req.user.role !== 'admin') {
    res.status(401).json({ error: 'UNAUTHORIZED' });
    return;
  }
  res.setHeader('Cache-Control', 'private, no-store, max-age=0');
  res.json({
    ticket: createAdminPdfTicket(req.user.id),
    expiresInMs: ADMIN_PDF_TICKET_TTL_MS,
  });
});

adminRoutes.use('/cylinders', adminCylinderRoutes);
adminRoutes.use('/maintenance-reports', adminMaintenanceReportRoutes);
adminRoutes.use('/invoices', adminInvoiceRoutes);
adminRoutes.use('/financial-papers', adminFinancialPaperRoutes);
adminRoutes.use('/debts-receivables', adminDebtReceivableRoutes);

const revealRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  maxAttempts: 15,
  messageAr: 'تم تجاوز عدد محاولات عرض كلمات المرور مؤقتاً. يرجى الانتظار 15 دقيقة.',
  messageFr: 'Trop de tentatives de révélation de mot de passe. Patientez 15 minutes.',
});

const heavyAdminOpsLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  maxAttempts: 10,
  messageAr: 'تم تجاوز عدد عمليات النسخ الاحتياطي أو التصدير المسموح بها مؤقتاً.',
  messageFr: 'Trop d’opérations de sauvegarde ou d’exportation en peu de temps.',
});

const inFlightPaymentReminders = new Set<string>();

const ALL_STATUSES = [
  'awaiting_confirmation',
  'awaiting_collection',
  'collected',
  'in_maintenance',
  'maintenance_completed',
  'delivered',
] as const;

type OrderStatus = (typeof ALL_STATUSES)[number];

const ASSIGNMENT_LOCKED_STATUSES: ReadonlyArray<string> = [
  'in_maintenance',
  'maintenance_completed',
  'delivered',
];

function isValidEmail(email: string): boolean {
  return isValidStrictEmail(email);
}

function attachLogsToOrders<T extends { id: string }>(
  orders: T[]
): Array<
  T & {
    logs: Array<Record<string, unknown>>;
    maintenance_report: Record<string, unknown> | null;
    invoice: Record<string, unknown> | null;
  }
> {
  if (orders.length === 0) return [];
  const placeholders = orders.map(() => '?').join(', ');
  const orderIds = orders.map((o) => o.id);
  const logs = db
    .prepare(
      `SELECT * FROM order_status_logs
       WHERE order_id IN (${placeholders})
       ORDER BY created_at DESC`
    )
    .all(...orderIds) as Array<Record<string, unknown> & { order_id: string }>;

  const reportRows = db
    .prepare(
      `SELECT * FROM maintenance_reports
       WHERE order_id IN (${placeholders})`
    )
    .all(...orderIds) as unknown as Array<Parameters<typeof serializeMaintenanceReport>[0]>;

  const invoiceRows = db
    .prepare(
      `SELECT * FROM invoices
       WHERE order_id IN (${placeholders})`
    )
    .all(...orderIds) as unknown as Array<Parameters<typeof serializeInvoiceRow>[0]>;

  const byOrder = new Map<string, Array<Record<string, unknown>>>();
  for (const log of logs) {
    const arr = byOrder.get(log.order_id);
    if (arr) {
      arr.push(log);
    } else {
      byOrder.set(log.order_id, [log]);
    }
  }

  const reportByOrder = new Map<string, Record<string, unknown>>();
  for (const reportRow of reportRows) {
    reportByOrder.set(
      reportRow.order_id,
      serializeMaintenanceReport(reportRow) as unknown as Record<string, unknown>
    );
  }

  const invoiceByOrder = new Map<string, Record<string, unknown>>();
  for (const invoiceRow of invoiceRows) {
    if (invoiceRow.order_id) {
      invoiceByOrder.set(
        invoiceRow.order_id,
        serializeInvoiceRow(invoiceRow) as unknown as Record<string, unknown>
      );
    }
  }

  return orders.map((o) => ({
    ...o,
    logs: byOrder.get(o.id) ?? [],
    maintenance_report: reportByOrder.get(o.id) ?? null,
    invoice: invoiceByOrder.get(o.id) ?? null,
  }));
}

// Overview & Financial Summary (Admin-only cache with 10s TTL + instant invalidation on mutations)
adminRoutes.get('/overview', (_req, res) => {
  checkPeriodicMaintenanceDue();
  checkOverduePrivatePayments();

  const cached = getAdminCache<Record<string, unknown>>('overview');
  if (cached) {
    res.json(cached);
    return;
  }

  const maintStats = db
    .prepare(
      `SELECT
        COALESCE(SUM(CASE WHEN o.payment_status = 'paid' THEN COALESCE(o.amount_dzd, ROUND(COALESCE(inv.total_ttc_centimes, 0) / 100.0, 2)) ELSE 0 END), 0) AS collected_dzd,
        COUNT(CASE WHEN o.payment_status = 'paid' THEN 1 END) AS paid_count,
        COALESCE(SUM(CASE WHEN o.status = 'delivered' AND o.is_disabled = 0 AND o.payment_status = 'unpaid' AND inv.status = 'sent' THEN ROUND(COALESCE(inv.total_ttc_centimes, 0) / 100.0, 2) ELSE 0 END), 0) AS invoiced_unpaid_dzd,
        COUNT(CASE WHEN o.status = 'delivered' AND o.is_disabled = 0 AND o.payment_status = 'unpaid' AND inv.status = 'sent' THEN 1 END) AS invoiced_unpaid_count,
        COUNT(CASE WHEN o.status = 'delivered' AND o.is_disabled = 0 AND o.payment_status = 'unpaid' AND (inv.id IS NULL OR inv.status != 'sent') THEN 1 END) AS awaiting_invoice_count,
        COALESCE(SUM(CASE WHEN o.status = 'delivered' AND o.is_disabled = 0 AND o.payment_status = 'unpaid' AND (inv.id IS NULL OR inv.status != 'sent') THEN COALESCE(CASE WHEN inv.total_ttc_centimes > 0 THEN ROUND(inv.total_ttc_centimes / 100.0, 2) END, o.amount_dzd, 0) ELSE 0 END), 0) AS awaiting_invoice_dzd,
        COUNT(CASE WHEN o.status != 'delivered' AND o.is_disabled = 0 THEN 1 END) AS active_orders_count,
        COUNT(CASE WHEN o.status = 'delivered' THEN 1 END) AS completed_orders_count
       FROM orders o
       JOIN companies c ON c.id = o.company_id
       LEFT JOIN invoices inv ON inv.order_id = o.id AND inv.order_source = 'maintenance'
       WHERE o.deleted_at IS NULL AND c.deleted_at IS NULL`
    )
    .get() as Record<string, number>;

  const cylinderStats = db
    .prepare(
      `SELECT
        COALESCE(SUM(CASE WHEN co.status = 'confirmed' AND co.payment_status = 'paid' THEN COALESCE(NULLIF(co.total_amount_dzd, 0), ROUND(COALESCE(inv.total_ttc_centimes, 0) / 100.0, 2)) ELSE 0 END), 0) AS collected_dzd,
        COUNT(CASE WHEN co.status = 'confirmed' AND co.payment_status = 'paid' THEN 1 END) AS paid_count,
        COALESCE(SUM(CASE WHEN co.status = 'confirmed' AND co.delivery_status = 'delivered' AND co.payment_status = 'unpaid' AND inv.status = 'sent' THEN ROUND(COALESCE(inv.total_ttc_centimes, 0) / 100.0, 2) ELSE 0 END), 0) AS invoiced_unpaid_dzd,
        COUNT(CASE WHEN co.status = 'confirmed' AND co.delivery_status = 'delivered' AND co.payment_status = 'unpaid' AND inv.status = 'sent' THEN 1 END) AS invoiced_unpaid_count,
        COUNT(CASE WHEN co.status = 'confirmed' AND co.delivery_status = 'delivered' AND co.payment_status = 'unpaid' AND (inv.id IS NULL OR inv.status != 'sent') THEN 1 END) AS awaiting_invoice_count,
        COALESCE(SUM(CASE WHEN co.status = 'confirmed' AND co.delivery_status = 'delivered' AND co.payment_status = 'unpaid' AND (inv.id IS NULL OR inv.status != 'sent') THEN COALESCE(CASE WHEN inv.total_ttc_centimes > 0 THEN ROUND(inv.total_ttc_centimes / 100.0, 2) END, co.total_amount_dzd, 0) ELSE 0 END), 0) AS awaiting_invoice_dzd,
        COUNT(CASE WHEN co.status = 'pending' OR (co.status = 'confirmed' AND co.delivery_status != 'delivered') THEN 1 END) AS active_orders_count,
        COALESCE(SUM(CASE WHEN co.status = 'pending' OR (co.status = 'confirmed' AND co.delivery_status != 'delivered') THEN co.total_amount_dzd ELSE 0 END), 0) AS in_progress_dzd
       FROM cylinder_orders co
       JOIN companies c ON c.id = co.company_id
       LEFT JOIN invoices inv ON inv.cylinder_order_id = co.id AND inv.order_source = 'cylinder_sale'
       WHERE co.deleted_at IS NULL AND c.deleted_at IS NULL`
    )
    .get() as Record<string, number>;

  const maintCollected = Math.round((maintStats.collected_dzd ?? 0) * 100) / 100;
  const cylCollected = Math.round((cylinderStats.collected_dzd ?? 0) * 100) / 100;
  const maintUnpaid = Math.round((maintStats.invoiced_unpaid_dzd ?? 0) * 100) / 100;
  const cylUnpaid = Math.round((cylinderStats.invoiced_unpaid_dzd ?? 0) * 100) / 100;
  const maintAwaitingDzd = Math.round((maintStats.awaiting_invoice_dzd ?? 0) * 100) / 100;
  const cylAwaitingDzd = Math.round((cylinderStats.awaiting_invoice_dzd ?? 0) * 100) / 100;

  const companyCounts = db
    .prepare(
      `SELECT
        COUNT(CASE WHEN approval_status = 'pending' THEN 1 END) AS pending_requests_count,
        COUNT(CASE WHEN approval_status = 'approved' THEN 1 END) AS approved_companies_count
       FROM companies
       WHERE deleted_at IS NULL`
    )
    .get() as { pending_requests_count: number; approved_companies_count: number };

  const activeEmployeesCount = (
    db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM users WHERE role = 'employee' AND is_active = 1 AND deleted_at IS NULL`
      )
      .get() as { cnt: number }
  ).cnt;

  const deletedItemsCount =
    (db.prepare(`SELECT COUNT(*) AS cnt FROM companies WHERE deleted_at IS NOT NULL`).get() as { cnt: number }).cnt +
    (db.prepare(`SELECT COUNT(*) AS cnt FROM orders WHERE deleted_at IS NOT NULL`).get() as { cnt: number }).cnt +
    (db.prepare(`SELECT COUNT(*) AS cnt FROM cylinder_orders WHERE deleted_at IS NOT NULL`).get() as { cnt: number }).cnt +
    (db.prepare(`SELECT COUNT(*) AS cnt FROM users WHERE role = 'employee' AND deleted_at IS NOT NULL`).get() as { cnt: number }).cnt;

  const unreadNotificationsCount = (
    db.prepare(`SELECT COUNT(*) AS cnt FROM notifications WHERE is_read = 0`).get() as {
      cnt: number;
    }
  ).cnt;

  const unreadOrdersCount = (
    db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM notifications WHERE type = 'maintenance_request' AND is_read = 0`
      )
      .get() as { cnt: number }
  ).cnt;

  const recentPendingRequests = db
    .prepare(
      `SELECT c.*, u.username, 0 AS total_orders
       FROM companies c
       LEFT JOIN users u ON u.id = c.user_id
       WHERE c.approval_status = 'pending' AND c.deleted_at IS NULL
       ORDER BY c.created_at DESC
       LIMIT 4`
    )
    .all();

  const pendingCylinderOrdersCount = (
    db
      .prepare(
        `SELECT COUNT(*) AS cnt
         FROM cylinder_orders co
         JOIN companies c ON c.id = co.company_id
         WHERE co.status = 'pending' AND co.deleted_at IS NULL AND c.deleted_at IS NULL`
      )
      .get() as { cnt: number }
  ).cnt;

  const openComplaintsCount = (
    db
      .prepare(
        `SELECT COUNT(*) AS cnt
         FROM company_complaints cc
         JOIN companies c ON c.id = cc.company_id
         WHERE cc.status = 'open' AND c.deleted_at IS NULL`
      )
      .get() as { cnt: number }
  ).cnt;

  const sentMaintenanceReportsCount = (
    db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM maintenance_reports WHERE status = 'sent' AND admin_seen_at IS NULL`
      )
      .get() as { cnt: number }
  ).cnt;

  const unseenInvoicesCount = (
    db
      .prepare(
        `SELECT COUNT(*) AS cnt
         FROM invoices i
         JOIN companies c ON c.id = i.company_id
         LEFT JOIN orders o ON o.id = i.order_id
         LEFT JOIN cylinder_orders co ON co.id = i.cylinder_order_id
         WHERE i.status = 'sent'
           AND i.admin_seen_at IS NULL
           AND c.deleted_at IS NULL
           AND (i.order_id IS NULL OR o.deleted_at IS NULL)
           AND (i.cylinder_order_id IS NULL OR co.deleted_at IS NULL)`
      )
      .get() as { cnt: number }
  ).cnt;

  const payload = {
    total_collected_dzd: Math.round((maintCollected + cylCollected) * 100) / 100,
    maintenance_collected_dzd: maintCollected,
    cylinder_collected_dzd: cylCollected,
    maintenance_paid_count: maintStats.paid_count ?? 0,
    cylinder_paid_count: cylinderStats.paid_count ?? 0,

    total_unpaid_dzd: Math.round((maintUnpaid + cylUnpaid) * 100) / 100,
    maintenance_unpaid_dzd: maintUnpaid,
    cylinder_unpaid_dzd: cylUnpaid,
    maintenance_unpaid_count: maintStats.invoiced_unpaid_count ?? 0,
    cylinder_unpaid_count: cylinderStats.invoiced_unpaid_count ?? 0,
    unpaid_delivered_count:
      (maintStats.invoiced_unpaid_count ?? 0) + (cylinderStats.invoiced_unpaid_count ?? 0),

    awaiting_invoice_count:
      (maintStats.awaiting_invoice_count ?? 0) + (cylinderStats.awaiting_invoice_count ?? 0),
    maintenance_awaiting_invoice_count: maintStats.awaiting_invoice_count ?? 0,
    cylinder_awaiting_invoice_count: cylinderStats.awaiting_invoice_count ?? 0,
    awaiting_invoice_dzd: Math.round((maintAwaitingDzd + cylAwaitingDzd) * 100) / 100,

    active_orders_count: maintStats.active_orders_count ?? 0,
    active_cylinder_orders_count: cylinderStats.active_orders_count ?? 0,
    in_progress_cylinder_dzd: Math.round((cylinderStats.in_progress_dzd ?? 0) * 100) / 100,
    completed_orders_count: maintStats.completed_orders_count ?? 0,

    pending_requests_count: companyCounts.pending_requests_count,
    approved_companies_count: companyCounts.approved_companies_count,
    active_employees_count: activeEmployeesCount,
    deleted_items_count: deletedItemsCount,
    unread_notifications_count: unreadNotificationsCount,
    unread_orders_count: unreadOrdersCount,
    pending_cylinder_orders_count: pendingCylinderOrdersCount,
    open_complaints_count: openComplaintsCount,
    sent_maintenance_reports_count: sentMaintenanceReportsCount,
    unseen_invoices_count: unseenInvoicesCount,
    recentPendingRequests,
  };

  setAdminCache('overview', payload, 10_000);
  res.json(payload);
});

type FinancePeriod = 'today' | 'week' | 'month' | '6months' | 'year' | 'all' | 'custom';
type FinanceSourceFilter = 'all' | 'maintenance' | 'cylinder_sale';
type FinanceStatusFilter = 'paid' | 'unpaid_invoiced' | 'awaiting_invoice';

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

function isValidYmdString(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function resolveFinanceDateRange(
  period: FinancePeriod,
  customStart?: string,
  customEnd?: string
): {
  startDate: string | null;
  endDate: string;
  startDateDisplay: string | null;
  endDateDisplay: string;
  todayDateDisplay: string;
  startIso: string | null;
  endIso: string | null;
} {
  const { date: todayStr } = getTimestampParts(); // YYYY-MM-DD in Africa/Algiers (UTC+1)
  const todayDateDisplay = formatYmdToDmy(todayStr);

  if (period === 'all') {
    return {
      startDate: null,
      endDate: todayStr,
      startDateDisplay: null,
      endDateDisplay: todayDateDisplay,
      todayDateDisplay,
      startIso: null,
      endIso: null,
    };
  }

  if (
    period === 'custom' &&
    customStart &&
    customEnd &&
    isValidYmdString(customStart) &&
    isValidYmdString(customEnd) &&
    customStart <= customEnd
  ) {
    return {
      startDate: customStart,
      endDate: customEnd,
      startDateDisplay: formatYmdToDmy(customStart),
      endDateDisplay: formatYmdToDmy(customEnd),
      todayDateDisplay,
      startIso: new Date(`${customStart}T00:00:00+01:00`).toISOString(),
      endIso: new Date(`${customEnd}T23:59:59.999+01:00`).toISOString(),
    };
  }

  const [y, m, d] = todayStr.split('-').map(Number);
  const startDt = new Date(Date.UTC(y, m - 1, d));

  if (period === 'week') {
    startDt.setUTCDate(startDt.getUTCDate() - 6);
  } else if (period === 'month' || period === 'custom') {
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
  // Algeria is permanently UTC+1 (no DST)
  const startIso = new Date(`${startDate}T00:00:00+01:00`).toISOString();

  return {
    startDate,
    endDate: todayStr,
    startDateDisplay: formatYmdToDmy(startDate),
    endDateDisplay: todayDateDisplay,
    todayDateDisplay,
    startIso,
    endIso: null,
  };
}

function buildIsoBoundsClause(
  expr: string,
  startIso: string | null,
  endIso: string | null
): { sql: string; params: string[] } {
  const parts: string[] = [];
  const params: string[] = [];
  if (startIso) {
    parts.push(`${expr} >= ?`);
    params.push(startIso);
  }
  if (endIso) {
    parts.push(`${expr} <= ?`);
    params.push(endIso);
  }
  return {
    sql: parts.length > 0 ? `AND ${parts.join(' AND ')}` : '',
    params,
  };
}

adminRoutes.get('/finance-stats', (req, res) => {
  const rawPeriod = String(req.query.period || 'today');
  const rawStatus = String(req.query.status || 'paid');
  const rawSource = String(req.query.source || 'all');
  const rawStart = String(req.query.startDate || '').trim();
  const rawEnd = String(req.query.endDate || '').trim();

  const validPeriods: FinancePeriod[] = ['today', 'week', 'month', '6months', 'year', 'all', 'custom'];
  let period: FinancePeriod = validPeriods.includes(rawPeriod as FinancePeriod)
    ? (rawPeriod as FinancePeriod)
    : 'today';

  if (period === 'custom') {
    if (!isValidYmdString(rawStart) || !isValidYmdString(rawEnd) || rawStart > rawEnd) {
      res.status(400).json({
        error: 'INVALID_DATE_RANGE',
        messageAr: 'يرجى تحديد تاريخ بداية ونهاية صحيحين للفترة المخصصة.',
        messageFr: 'Veuillez sélectionner une plage de dates valide.',
      });
      return;
    }
  }

  const status: FinanceStatusFilter =
    rawStatus === 'unpaid_invoiced' || rawStatus === 'unpaid'
      ? 'unpaid_invoiced'
      : rawStatus === 'awaiting_invoice'
      ? 'awaiting_invoice'
      : 'paid';

  const source: FinanceSourceFilter =
    rawSource === 'maintenance' || rawSource === 'cylinder_sale' ? rawSource : 'all';

  const range = resolveFinanceDateRange(period, rawStart, rawEnd);
  const {
    startDate,
    endDate,
    startDateDisplay,
    endDateDisplay,
    todayDateDisplay,
    startIso,
    endIso,
  } = range;

  const { date: todayAlgeria } = getTimestampParts();
  const cacheKey = `overview:finance:${todayAlgeria}:${source}:${period}:${rawStart}:${rawEnd}:${status}`;
  const cached = getAdminCache<Record<string, unknown>>(cacheKey);
  if (cached) {
    res.json(cached);
    return;
  }

  // Maintenance date expressions & bounds
  const mPaidDateExpr = `COALESCE(o.payment_confirmed_at, o.updated_at, o.created_at)`;
  const mUnpaidInvoicedDateExpr = `COALESCE(inv.sent_at, o.delivered_at, o.updated_at, o.created_at)`;
  const mAwaitingDateExpr = `COALESCE(o.delivered_at, o.updated_at, o.created_at)`;

  const mPaidBound = buildIsoBoundsClause(mPaidDateExpr, startIso, endIso);
  const mUnpaidBound = buildIsoBoundsClause(mUnpaidInvoicedDateExpr, startIso, endIso);
  const mAwaitingBound = buildIsoBoundsClause(mAwaitingDateExpr, startIso, endIso);

  const maintPaidSummary = db
    .prepare(
      `SELECT
         COALESCE(SUM(COALESCE(o.amount_dzd, ROUND(COALESCE(inv.total_ttc_centimes, 0) / 100.0, 2))), 0) AS total_dzd,
         COUNT(*) AS orders_count
       FROM orders o
       JOIN companies c ON c.id = o.company_id
       LEFT JOIN invoices inv ON inv.order_id = o.id AND inv.order_source = 'maintenance'
       WHERE o.deleted_at IS NULL
         AND c.deleted_at IS NULL
         AND o.payment_status = 'paid'
         ${mPaidBound.sql}`
    )
    .get(...mPaidBound.params) as { total_dzd: number; orders_count: number };

  const maintUnpaidInvoicedSummary = db
    .prepare(
      `SELECT
         COALESCE(SUM(ROUND(COALESCE(inv.total_ttc_centimes, 0) / 100.0, 2)), 0) AS total_dzd,
         COUNT(*) AS orders_count
       FROM orders o
       JOIN companies c ON c.id = o.company_id
       JOIN invoices inv ON inv.order_id = o.id AND inv.order_source = 'maintenance' AND inv.status = 'sent'
       WHERE o.deleted_at IS NULL
         AND c.deleted_at IS NULL
         AND o.status = 'delivered'
         AND o.is_disabled = 0
         AND o.payment_status = 'unpaid'
         ${mUnpaidBound.sql}`
    )
    .get(...mUnpaidBound.params) as { total_dzd: number; orders_count: number };

  const maintAwaitingSummary = db
    .prepare(
      `SELECT
         COALESCE(SUM(COALESCE(CASE WHEN inv.total_ttc_centimes > 0 THEN ROUND(inv.total_ttc_centimes / 100.0, 2) END, o.amount_dzd, 0)), 0) AS total_dzd,
         COUNT(*) AS orders_count
       FROM orders o
       JOIN companies c ON c.id = o.company_id
       LEFT JOIN invoices inv ON inv.order_id = o.id AND inv.order_source = 'maintenance'
       WHERE o.deleted_at IS NULL
         AND c.deleted_at IS NULL
         AND o.status = 'delivered'
         AND o.is_disabled = 0
         AND o.payment_status = 'unpaid'
         AND (inv.id IS NULL OR inv.status != 'sent')
         ${mAwaitingBound.sql}`
    )
    .get(...mAwaitingBound.params) as { total_dzd: number; orders_count: number };

  // Cylinder sale date expressions & bounds
  const cPaidDateExpr = `COALESCE(co.payment_confirmed_at, co.confirmed_at, co.created_at)`;
  const cUnpaidInvoicedDateExpr = `COALESCE(inv.sent_at, co.delivered_at, co.confirmed_at, co.created_at)`;
  const cAwaitingDateExpr = `COALESCE(co.delivered_at, co.confirmed_at, co.created_at)`;

  const cPaidBound = buildIsoBoundsClause(cPaidDateExpr, startIso, endIso);
  const cUnpaidBound = buildIsoBoundsClause(cUnpaidInvoicedDateExpr, startIso, endIso);
  const cAwaitingBound = buildIsoBoundsClause(cAwaitingDateExpr, startIso, endIso);

  const cylPaidSummary = db
    .prepare(
      `SELECT
         COALESCE(SUM(COALESCE(NULLIF(co.total_amount_dzd, 0), ROUND(COALESCE(inv.total_ttc_centimes, 0) / 100.0, 2))), 0) AS total_dzd,
         COUNT(*) AS orders_count
       FROM cylinder_orders co
       JOIN companies c ON c.id = co.company_id
       LEFT JOIN invoices inv ON inv.cylinder_order_id = co.id AND inv.order_source = 'cylinder_sale'
       WHERE co.deleted_at IS NULL
         AND c.deleted_at IS NULL
         AND co.status = 'confirmed'
         AND co.payment_status = 'paid'
         ${cPaidBound.sql}`
    )
    .get(...cPaidBound.params) as { total_dzd: number; orders_count: number };

  const cylUnpaidInvoicedSummary = db
    .prepare(
      `SELECT
         COALESCE(SUM(ROUND(COALESCE(inv.total_ttc_centimes, 0) / 100.0, 2)), 0) AS total_dzd,
         COUNT(*) AS orders_count
       FROM cylinder_orders co
       JOIN companies c ON c.id = co.company_id
       JOIN invoices inv ON inv.cylinder_order_id = co.id AND inv.order_source = 'cylinder_sale' AND inv.status = 'sent'
       WHERE co.deleted_at IS NULL
         AND c.deleted_at IS NULL
         AND co.status = 'confirmed'
         AND co.delivery_status = 'delivered'
         AND co.payment_status = 'unpaid'
         ${cUnpaidBound.sql}`
    )
    .get(...cUnpaidBound.params) as { total_dzd: number; orders_count: number };

  const cylAwaitingSummary = db
    .prepare(
      `SELECT
         COALESCE(SUM(COALESCE(CASE WHEN inv.total_ttc_centimes > 0 THEN ROUND(inv.total_ttc_centimes / 100.0, 2) END, co.total_amount_dzd, 0)), 0) AS total_dzd,
         COUNT(*) AS orders_count
       FROM cylinder_orders co
       JOIN companies c ON c.id = co.company_id
       LEFT JOIN invoices inv ON inv.cylinder_order_id = co.id AND inv.order_source = 'cylinder_sale'
       WHERE co.deleted_at IS NULL
         AND c.deleted_at IS NULL
         AND co.status = 'confirmed'
         AND co.delivery_status = 'delivered'
         AND co.payment_status = 'unpaid'
         AND (inv.id IS NULL OR inv.status != 'sent')
         ${cAwaitingBound.sql}`
    )
    .get(...cAwaitingBound.params) as { total_dzd: number; orders_count: number };

  // Build ledger rows for selected source(s) & status
  type RawLedgerRow = {
    id: string;
    source: 'maintenance' | 'cylinder_sale';
    serial_number: string;
    company_id: string;
    company_name: string;
    company_type: 'public' | 'private';
    wilaya_code: string;
    payment_status: 'paid' | 'unpaid';
    order_status: string;
    invoice_number: string | null;
    invoice_status: 'draft' | 'sent' | null;
    amount_dzd: number | null;
    quantity_count: number | null;
    worker_name: string | null;
    effective_finance_at: string;
  };

  let maintenanceRows: RawLedgerRow[] = [];
  if (source === 'all' || source === 'maintenance') {
    let whereSql = `o.deleted_at IS NULL AND c.deleted_at IS NULL`;
    let dateExpr = mPaidDateExpr;
    let amountExpr = `COALESCE(o.amount_dzd, ROUND(COALESCE(inv.total_ttc_centimes, 0) / 100.0, 2))`;
    let bound = mPaidBound;

    if (status === 'paid') {
      whereSql += ` AND o.payment_status = 'paid'`;
      dateExpr = mPaidDateExpr;
      amountExpr = `COALESCE(o.amount_dzd, ROUND(COALESCE(inv.total_ttc_centimes, 0) / 100.0, 2))`;
      bound = mPaidBound;
    } else if (status === 'unpaid_invoiced') {
      whereSql += ` AND o.status = 'delivered' AND o.is_disabled = 0 AND o.payment_status = 'unpaid' AND inv.status = 'sent'`;
      dateExpr = mUnpaidInvoicedDateExpr;
      amountExpr = `ROUND(COALESCE(inv.total_ttc_centimes, 0) / 100.0, 2)`;
      bound = mUnpaidBound;
    } else {
      whereSql += ` AND o.status = 'delivered' AND o.is_disabled = 0 AND o.payment_status = 'unpaid' AND (inv.id IS NULL OR inv.status != 'sent')`;
      dateExpr = mAwaitingDateExpr;
      amountExpr = `COALESCE(CASE WHEN inv.total_ttc_centimes > 0 THEN ROUND(inv.total_ttc_centimes / 100.0, 2) END, o.amount_dzd)`;
      bound = mAwaitingBound;
    }

    maintenanceRows = db
      .prepare(
        `SELECT o.id,
                'maintenance' AS source,
                o.serial_number,
                o.company_id,
                c.name AS company_name,
                c.company_type,
                c.wilaya_code,
                o.payment_status,
                o.status AS order_status,
                inv.invoice_number,
                inv.status AS invoice_status,
                ${amountExpr} AS amount_dzd,
                COALESCE(o.actual_count, o.approximate_count) AS quantity_count,
                u.full_name AS worker_name,
                ${dateExpr} AS effective_finance_at
         FROM orders o
         JOIN companies c ON c.id = o.company_id
         LEFT JOIN users u ON u.id = o.assigned_employee_id
         LEFT JOIN invoices inv ON inv.order_id = o.id AND inv.order_source = 'maintenance'
         WHERE ${whereSql} ${bound.sql}
         ORDER BY effective_finance_at DESC
         LIMIT 100`
      )
      .all(...bound.params) as RawLedgerRow[];
  }

  let cylinderRows: RawLedgerRow[] = [];
  if (source === 'all' || source === 'cylinder_sale') {
    let whereSql = `co.deleted_at IS NULL AND c.deleted_at IS NULL AND co.status = 'confirmed'`;
    let dateExpr = cPaidDateExpr;
    let amountExpr = `COALESCE(NULLIF(co.total_amount_dzd, 0), ROUND(COALESCE(inv.total_ttc_centimes, 0) / 100.0, 2))`;
    let bound = cPaidBound;

    if (status === 'paid') {
      whereSql += ` AND co.payment_status = 'paid'`;
      dateExpr = cPaidDateExpr;
      amountExpr = `COALESCE(NULLIF(co.total_amount_dzd, 0), ROUND(COALESCE(inv.total_ttc_centimes, 0) / 100.0, 2))`;
      bound = cPaidBound;
    } else if (status === 'unpaid_invoiced') {
      whereSql += ` AND co.delivery_status = 'delivered' AND co.payment_status = 'unpaid' AND inv.status = 'sent'`;
      dateExpr = cUnpaidInvoicedDateExpr;
      amountExpr = `ROUND(COALESCE(inv.total_ttc_centimes, 0) / 100.0, 2)`;
      bound = cUnpaidBound;
    } else {
      whereSql += ` AND co.delivery_status = 'delivered' AND co.payment_status = 'unpaid' AND (inv.id IS NULL OR inv.status != 'sent')`;
      dateExpr = cAwaitingDateExpr;
      amountExpr = `COALESCE(CASE WHEN inv.total_ttc_centimes > 0 THEN ROUND(inv.total_ttc_centimes / 100.0, 2) END, co.total_amount_dzd, 0)`;
      bound = cAwaitingBound;
    }

    cylinderRows = db
      .prepare(
        `SELECT co.id,
                'cylinder_sale' AS source,
                co.serial_number,
                co.company_id,
                c.name AS company_name,
                c.company_type,
                c.wilaya_code,
                co.payment_status,
                co.delivery_status AS order_status,
                inv.invoice_number,
                inv.status AS invoice_status,
                ${amountExpr} AS amount_dzd,
                co.total_quantity AS quantity_count,
                co.delivery_worker_name AS worker_name,
                ${dateExpr} AS effective_finance_at
         FROM cylinder_orders co
         JOIN companies c ON c.id = co.company_id
         LEFT JOIN invoices inv ON inv.cylinder_order_id = co.id AND inv.order_source = 'cylinder_sale'
         WHERE ${whereSql} ${bound.sql}
         ORDER BY effective_finance_at DESC
         LIMIT 100`
      )
      .all(...bound.params) as RawLedgerRow[];
  }

  const operations = [...maintenanceRows, ...cylinderRows]
    .sort((a, b) =>
      String(b.effective_finance_at || '').localeCompare(String(a.effective_finance_at || ''))
    )
    .slice(0, 120)
    .map((row) => ({
      ...row,
      effective_finance_date_dmy: formatIsoToAlgeriaDmy(row.effective_finance_at),
    }));

  const mPaidDzd = Math.round((maintPaidSummary.total_dzd || 0) * 100) / 100;
  const cPaidDzd = Math.round((cylPaidSummary.total_dzd || 0) * 100) / 100;
  const mUnpaidDzd = Math.round((maintUnpaidInvoicedSummary.total_dzd || 0) * 100) / 100;
  const cUnpaidDzd = Math.round((cylUnpaidInvoicedSummary.total_dzd || 0) * 100) / 100;
  const mAwaitingDzd = Math.round((maintAwaitingSummary.total_dzd || 0) * 100) / 100;
  const cAwaitingDzd = Math.round((cylAwaitingSummary.total_dzd || 0) * 100) / 100;

  const paidTotalDzd =
    source === 'maintenance'
      ? mPaidDzd
      : source === 'cylinder_sale'
      ? cPaidDzd
      : Math.round((mPaidDzd + cPaidDzd) * 100) / 100;
  const paidCount =
    source === 'maintenance'
      ? maintPaidSummary.orders_count
      : source === 'cylinder_sale'
      ? cylPaidSummary.orders_count
      : maintPaidSummary.orders_count + cylPaidSummary.orders_count;

  const unpaidInvoicedTotalDzd =
    source === 'maintenance'
      ? mUnpaidDzd
      : source === 'cylinder_sale'
      ? cUnpaidDzd
      : Math.round((mUnpaidDzd + cUnpaidDzd) * 100) / 100;
  const unpaidInvoicedCount =
    source === 'maintenance'
      ? maintUnpaidInvoicedSummary.orders_count
      : source === 'cylinder_sale'
      ? cylUnpaidInvoicedSummary.orders_count
      : maintUnpaidInvoicedSummary.orders_count + cylUnpaidInvoicedSummary.orders_count;

  const awaitingInvoiceTotalDzd =
    source === 'maintenance'
      ? mAwaitingDzd
      : source === 'cylinder_sale'
      ? cAwaitingDzd
      : Math.round((mAwaitingDzd + cAwaitingDzd) * 100) / 100;
  const awaitingInvoiceCount =
    source === 'maintenance'
      ? maintAwaitingSummary.orders_count
      : source === 'cylinder_sale'
      ? cylAwaitingSummary.orders_count
      : maintAwaitingSummary.orders_count + cylAwaitingSummary.orders_count;

  const totalAmountDzd =
    status === 'paid'
      ? paidTotalDzd
      : status === 'unpaid_invoiced'
      ? unpaidInvoicedTotalDzd
      : awaitingInvoiceTotalDzd;
  const ordersCount =
    status === 'paid'
      ? paidCount
      : status === 'unpaid_invoiced'
      ? unpaidInvoicedCount
      : awaitingInvoiceCount;

  const payload = {
    source,
    period,
    status,
    startDate,
    endDate,
    startDateDisplay,
    endDateDisplay,
    todayDateDisplay,
    totalAmountDzd,
    ordersCount,
    paidTotalDzd,
    paidCount,
    unpaidInvoicedTotalDzd,
    unpaidInvoicedCount,
    awaitingInvoiceTotalDzd,
    awaitingInvoiceCount,
    breakdown: {
      maintenance: {
        paidTotalDzd: mPaidDzd,
        paidCount: maintPaidSummary.orders_count,
        unpaidInvoicedTotalDzd: mUnpaidDzd,
        unpaidInvoicedCount: maintUnpaidInvoicedSummary.orders_count,
        awaitingInvoiceTotalDzd: mAwaitingDzd,
        awaitingInvoiceCount: maintAwaitingSummary.orders_count,
      },
      cylinder_sale: {
        paidTotalDzd: cPaidDzd,
        paidCount: cylPaidSummary.orders_count,
        unpaidInvoicedTotalDzd: cUnpaidDzd,
        unpaidInvoicedCount: cylUnpaidInvoicedSummary.orders_count,
        awaitingInvoiceTotalDzd: cAwaitingDzd,
        awaitingInvoiceCount: cylAwaitingSummary.orders_count,
      },
    },
    operations,
  };

  setAdminCache(cacheKey, payload, 10_000);
  res.json(payload);
});

// Lightweight options endpoint for dropdowns including latest maintenance count & expiry date defaults
function resolvePostMaintenanceExpiryDate(input: {
  periodicDueDate?: string | null;
  deliveredAt?: string | null;
  fallbackNearestExpiry?: string | null;
}): string | null {
  const periodic = typeof input.periodicDueDate === 'string' ? input.periodicDueDate.trim().slice(0, 10) : '';
  if (isValidIsoDateString(periodic)) {
    return periodic;
  }
  const delivered = typeof input.deliveredAt === 'string' ? input.deliveredAt.trim().slice(0, 10) : '';
  if (isValidIsoDateString(delivered)) {
    return calculatePeriodicDates(delivered).periodicDueDate;
  }
  const fallback =
    typeof input.fallbackNearestExpiry === 'string' ? input.fallbackNearestExpiry.trim().slice(0, 10) : '';
  if (isValidIsoDateString(fallback)) {
    return fallback;
  }
  return null;
}

adminRoutes.get('/companies/options', (_req, res) => {
  const rawOptions = db
    .prepare(
      `SELECT c.id, c.name, c.company_type, c.wilaya_code,
              COALESCE(SUM(CASE WHEN o.payment_status = 'unpaid' AND o.deleted_at IS NULL THEN 1 ELSE 0 END), 0) AS unpaid_orders_count,
              (
                SELECT COALESCE(lo.actual_count, lo.approximate_count)
                FROM orders lo
                WHERE lo.company_id = c.id
                  AND lo.deleted_at IS NULL
                  AND lo.is_disabled = 0
                ORDER BY CASE WHEN lo.actual_count IS NOT NULL THEN 0 ELSE 1 END ASC,
                         COALESCE(lo.delivered_at, lo.updated_at, lo.created_at) DESC
                LIMIT 1
              ) AS last_actual_count,
              (
                SELECT po.periodic_due_date
                FROM orders po
                WHERE po.company_id = c.id
                  AND po.deleted_at IS NULL
                  AND po.is_disabled = 0
                  AND po.status = 'delivered'
                  AND po.periodic_due_date IS NOT NULL
                  AND TRIM(po.periodic_due_date) != ''
                ORDER BY COALESCE(po.delivered_at, po.updated_at, po.created_at) DESC
                LIMIT 1
              ) AS last_periodic_due_date,
              (
                SELECT do.delivered_at
                FROM orders do
                WHERE do.company_id = c.id
                  AND do.deleted_at IS NULL
                  AND do.is_disabled = 0
                  AND do.status = 'delivered'
                  AND do.delivered_at IS NOT NULL
                  AND TRIM(do.delivered_at) != ''
                ORDER BY COALESCE(do.delivered_at, do.updated_at, do.created_at) DESC
                LIMIT 1
              ) AS last_delivered_at,
              (
                SELECT eo.nearest_expiry_date
                FROM orders eo
                WHERE eo.company_id = c.id
                  AND eo.deleted_at IS NULL
                  AND eo.is_disabled = 0
                  AND eo.nearest_expiry_date IS NOT NULL
                  AND TRIM(eo.nearest_expiry_date) != ''
                ORDER BY COALESCE(eo.delivered_at, eo.updated_at, eo.created_at) DESC
                LIMIT 1
              ) AS last_nearest_expiry_date
       FROM companies c
       LEFT JOIN orders o ON o.company_id = c.id
       WHERE c.approval_status = 'approved' AND c.deleted_at IS NULL
       GROUP BY c.id
       ORDER BY c.name COLLATE NOCASE ASC`
    )
    .all() as Array<{
    id: string;
    name: string;
    company_type: string;
    wilaya_code: string;
    unpaid_orders_count: number;
    last_actual_count: number | null;
    last_periodic_due_date: string | null;
    last_delivered_at: string | null;
    last_nearest_expiry_date: string | null;
  }>;

  const options = rawOptions.map(
    ({ last_periodic_due_date, last_delivered_at, last_nearest_expiry_date, ...rest }) => ({
      ...rest,
      last_expiry_date: resolvePostMaintenanceExpiryDate({
        periodicDueDate: last_periodic_due_date,
        deliveredAt: last_delivered_at,
        fallbackNearestExpiry: last_nearest_expiry_date,
      }),
    })
  );

  res.json({ companies: options });
});

adminRoutes.get('/employees/options', (_req, res) => {
  const cached = getAdminCache<Array<Record<string, unknown>>>('options:employees');
  if (cached) {
    res.json({ employees: cached });
    return;
  }

  const options = db
    .prepare(
      `SELECT id, full_name, is_active
       FROM users
       WHERE role = 'employee' AND deleted_at IS NULL
       ORDER BY is_active DESC, full_name COLLATE NOCASE ASC`
    )
    .all() as Array<Record<string, unknown>>;

  setAdminCache('options:employees', options, 10_000);
  res.json({ employees: options });
});

// Company Registration Requests (Paginated)
adminRoutes.get('/company-requests', (req, res) => {
  const q = String(req.query.q || '').trim().toLowerCase();
  const wilayaFilter = String(req.query.wilaya || '').trim();
  const companyTypeFilter = String(req.query.companyType || '').trim();
  const { page, pageSize } = parsePaginationParams(req.query as Record<string, unknown>, 20);

  const baseCondition = `c.deleted_at IS NULL AND c.approval_status IN ('pending', 'rejected')`;

  const whereParts = [baseCondition];
  const params: unknown[] = [];

  if (wilayaFilter && wilayaFilter !== 'all' && /^\d{2}$/.test(wilayaFilter)) {
    whereParts.push('c.wilaya_code = ?');
    params.push(wilayaFilter);
  }
  if (companyTypeFilter === 'public' || companyTypeFilter === 'private') {
    whereParts.push('c.company_type = ?');
    params.push(companyTypeFilter);
  }
  if (q) {
    const like = `%${q}%`;
    whereParts.push(
      `(LOWER(c.name) LIKE ? OR LOWER(c.manager_name) LIKE ? OR c.phone LIKE ? OR LOWER(c.email) LIKE ? OR LOWER(COALESCE(u.username, '')) LIKE ?)`
    );
    params.push(like, like, like, like, like);
  }

  const whereSql = `WHERE ${whereParts.join(' AND ')}`;
  const total = (
    db
      .prepare(
        `SELECT COUNT(*) AS cnt
         FROM companies c
         LEFT JOIN users u ON u.id = c.user_id
         ${whereSql}`
      )
      .get(...params) as { cnt: number }
  ).cnt;

  const pagination = buildPaginationMeta(page, pageSize, total);
  const offset = (pagination.page - 1) * pagination.pageSize;

  const requests = db
    .prepare(
      `SELECT c.*, u.username,
              (SELECT COUNT(*) FROM orders o WHERE o.company_id = c.id) AS total_orders
       FROM companies c
       LEFT JOIN users u ON u.id = c.user_id
       ${whereSql}
       ORDER BY
         CASE c.approval_status WHEN 'pending' THEN 0 WHEN 'rejected' THEN 1 ELSE 2 END,
         c.created_at DESC
       LIMIT ? OFFSET ?`
    )
    .all(...params, pagination.pageSize, offset);

  res.json({ requests, pagination });
});

adminRoutes.post('/company-requests/:id/approve', async (req, res) => {
  const companyPreview = db
    .prepare('SELECT id, name, email, approval_status, user_id FROM companies WHERE id = ? AND deleted_at IS NULL')
    .get(req.params.id) as
    | {
        id: string;
        name: string;
        email: string;
        approval_status: string;
        user_id: string | null;
      }
    | undefined;

  if (!companyPreview) {
    res.status(404).json({ error: 'NOT_FOUND' });
    return;
  }

  if (companyPreview.approval_status === 'approved' && companyPreview.user_id) {
    res.status(400).json({ error: 'ALREADY_APPROVED' });
    return;
  }

  const username = generateUniqueUsername('ent');
  const password = generateStrongPassword(9);
  const passwordHash = await hashPasswordAsync(password);
  const encryptedPassword = encryptCredentialPassword(password);
  const userId = crypto.randomUUID();
  const now = new Date().toISOString();

  let raceConflict = false;

  db.transaction(() => {
    const fresh = db
      .prepare('SELECT id, name, approval_status, user_id FROM companies WHERE id = ? AND deleted_at IS NULL')
      .get(req.params.id) as
      | { id: string; name: string; approval_status: string; user_id: string | null }
      | undefined;

    if (!fresh || (fresh.approval_status === 'approved' && fresh.user_id)) {
      raceConflict = true;
      return;
    }

    db.prepare(
      `INSERT INTO users (id, username, password_hash, encrypted_password, role, full_name, is_active, company_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'company', ?, 1, ?, ?, ?)`
    ).run(userId, username, passwordHash, encryptedPassword, fresh.name, fresh.id, now, now);

    const updated = db
      .prepare(
        `UPDATE companies
         SET user_id = ?, approval_status = 'approved', approved_at = ?
         WHERE id = ? AND approval_status != 'approved'`
      )
      .run(userId, now, fresh.id);

    if (Number(updated.changes ?? 0) === 0) {
      throw new Error('RACE_ALREADY_APPROVED');
    }

    db.prepare(`UPDATE notifications SET is_read = 1 WHERE company_id = ? AND type = 'company_request'`).run(
      fresh.id
    );
  })();

  if (raceConflict) {
    res.status(409).json({ error: 'ALREADY_APPROVED' });
    return;
  }

  invalidateAdminCache(['overview', 'options:']);

  const emailDelivery = await sendCompanyCredentialsEmail({
    recipientEmail: companyPreview.email,
    companyName: companyPreview.name,
    username,
    password,
    isRegeneration: false,
  });

  broadcastToAdmins('company:approved', { companyId: companyPreview.id });

  res.json({
    ok: true,
    credentials: { username, password },
    emailDelivery,
  });
});

adminRoutes.post('/company-requests/:id/reject', (req, res) => {
  const { reason } = req.body as { reason?: unknown };
  const safeReason = sanitizeOptionalString(reason, 500);
  if (safeReason === undefined) {
    res.status(400).json({
      error: 'VALIDATION_ERROR',
      messageAr: 'سبب الرفض غير صالح أو طويل جداً (الحد الأقصى 500 حرف).',
      messageFr: 'Motif de rejet invalide ou trop long (500 caractères max).',
    });
    return;
  }

  type RejectTxResult = { kind: 'not_found' } | { kind: 'already_approved' } | { kind: 'ok' };
  const txResult = db.transaction((): RejectTxResult => {
    const company = db
      .prepare('SELECT id, approval_status FROM companies WHERE id = ? AND deleted_at IS NULL')
      .get(req.params.id) as { id: string; approval_status: string } | undefined;
    if (!company) {
      return { kind: 'not_found' };
    }
    if (company.approval_status === 'approved') {
      return { kind: 'already_approved' };
    }

    db.prepare(
      `UPDATE companies SET approval_status = 'rejected', rejection_reason = ? WHERE id = ?`
    ).run(safeReason, req.params.id);

    db.prepare(`UPDATE notifications SET is_read = 1 WHERE company_id = ? AND type = 'company_request'`).run(
      req.params.id
    );
    return { kind: 'ok' };
  })();

  if (txResult.kind === 'not_found') {
    res.status(404).json({ error: 'NOT_FOUND' });
    return;
  }
  if (txResult.kind === 'already_approved') {
    res.status(409).json({
      error: 'ALREADY_APPROVED',
      messageAr: 'هذا الطلب مقبول حالياً. تراجع عن القبول أولاً قبل الرفض.',
      messageFr: 'Cette demande est déjà acceptée. Annulez d’abord l’acceptation.',
    });
    return;
  }

  invalidateAdminCache(['overview', 'options:']);
  broadcastToAdmins('company:rejected', { companyId: req.params.id });
  res.json({ ok: true });
});

adminRoutes.post('/company-requests/:id/revert', (req, res) => {
  type RevertTxResult =
    | { kind: 'not_found' }
    | { kind: 'already_pending' }
    | { kind: 'has_orders' }
    | { kind: 'ok'; revokedUserId: string | null };

  const txResult = db.transaction((): RevertTxResult => {
    const company = db
      .prepare('SELECT id, approval_status, user_id FROM companies WHERE id = ? AND deleted_at IS NULL')
      .get(req.params.id) as
      | { id: string; approval_status: 'pending' | 'approved' | 'rejected'; user_id: string | null }
      | undefined;

    if (!company) {
      return { kind: 'not_found' };
    }

    if (company.approval_status === 'pending') {
      return { kind: 'already_pending' };
    }

    let revokedUserId: string | null = null;
    if (company.approval_status === 'approved') {
      const ordersCount = (
        db.prepare('SELECT COUNT(*) AS cnt FROM orders WHERE company_id = ?').get(company.id) as {
          cnt: number;
        }
      ).cnt;

      if (ordersCount > 0) {
        return { kind: 'has_orders' };
      }

      const oldUserId = company.user_id;
      db.prepare(
        `UPDATE companies
         SET user_id = NULL, approval_status = 'pending', approved_at = NULL, rejection_reason = NULL
         WHERE id = ?`
      ).run(company.id);

      if (oldUserId) {
        db.prepare('DELETE FROM sessions WHERE user_id = ?').run(oldUserId);
        db.prepare(`DELETE FROM users WHERE id = ? AND role = 'company'`).run(oldUserId);
        revokedUserId = oldUserId;
      }
    } else {
      db.prepare(
        `UPDATE companies
         SET approval_status = 'pending', rejection_reason = NULL
         WHERE id = ?`
      ).run(company.id);
    }

    return { kind: 'ok', revokedUserId };
  })();

  if (txResult.kind === 'not_found') {
    res.status(404).json({ error: 'NOT_FOUND' });
    return;
  }
  if (txResult.kind === 'already_pending') {
    res.json({ ok: true, approvalStatus: 'pending' });
    return;
  }
  if (txResult.kind === 'has_orders') {
    res.status(409).json({
      error: 'HAS_ORDERS',
      messageAr: 'لا يمكن التراجع عن قبول مؤسسة لديها طلبات صيانة مسجلة بالفعل.',
      messageFr: 'Impossible d’annuler l’acceptation d’un établissement ayant déjà des commandes.',
    });
    return;
  }

  if (txResult.revokedUserId) {
    disconnectUserSockets(txResult.revokedUserId);
    revokeAllUserSessions(txResult.revokedUserId);
  }

  invalidateAdminCache(['overview', 'options:']);
  broadcastToAdmins('company:request-reverted', { companyId: req.params.id });
  res.json({ ok: true, approvalStatus: 'pending' });
});

// Companies Management (SQL-filtered + Paginated 20/50/100 + Batched page aggregates)
adminRoutes.get('/companies', (req, res) => {
  const q = String(req.query.q || '').trim().toLowerCase().slice(0, 100);
  const wilayaFilter = String(req.query.wilaya || '').trim();
  const companyTypeFilter = String(req.query.companyType || '').trim();
  const { page, pageSize } = parsePaginationParams(req.query as Record<string, unknown>, 20);

  const whereParts = [`c.approval_status = 'approved'`, `c.deleted_at IS NULL`];
  const params: unknown[] = [];

  if (wilayaFilter && wilayaFilter !== 'all' && /^\d{2}$/.test(wilayaFilter)) {
    whereParts.push('c.wilaya_code = ?');
    params.push(wilayaFilter);
  }
  if (companyTypeFilter === 'public' || companyTypeFilter === 'private') {
    whereParts.push('c.company_type = ?');
    params.push(companyTypeFilter);
  }
  if (q) {
    const like = `%${q}%`;
    whereParts.push(
      `(LOWER(c.name) LIKE ? OR LOWER(c.manager_name) LIKE ? OR c.phone LIKE ? OR LOWER(c.email) LIKE ? OR LOWER(COALESCE(u.username, '')) LIKE ? OR LOWER(COALESCE(c.admin_internal_notes, '')) LIKE ?)`
    );
    params.push(like, like, like, like, like, like);
  }

  const whereSql = `WHERE ${whereParts.join(' AND ')}`;
  const total = (
    db
      .prepare(
        `SELECT COUNT(*) AS cnt
         FROM companies c
         LEFT JOIN users u ON u.id = c.user_id
         ${whereSql}`
      )
      .get(...params) as { cnt: number }
  ).cnt;

  const pagination = buildPaginationMeta(page, pageSize, total);
  const offset = (pagination.page - 1) * pagination.pageSize;

  const pageRows = db
    .prepare(
      `SELECT c.*, u.username, u.is_active AS account_is_active,
              CASE WHEN u.encrypted_password IS NOT NULL THEN 1 ELSE 0 END AS has_saved_password
       FROM companies c
       LEFT JOIN users u ON u.id = c.user_id
       ${whereSql}
       ORDER BY c.created_at DESC
       LIMIT ? OFFSET ?`
    )
    .all(...params, pagination.pageSize, offset) as Array<{ id: string; [key: string]: unknown }>;

  if (pageRows.length === 0) {
    res.json({ companies: [], pagination });
    return;
  }

  const placeholders = pageRows.map(() => '?').join(', ');
  const statsRows = db
    .prepare(
      `SELECT company_id,
              COUNT(*) AS total_orders,
              COUNT(CASE WHEN status != 'delivered' AND is_disabled = 0 THEN 1 END) AS active_orders,
              COUNT(CASE WHEN payment_status = 'unpaid' THEN 1 END) AS unpaid_orders_count,
              COALESCE(SUM(CASE WHEN payment_status = 'unpaid' AND amount_dzd IS NOT NULL THEN amount_dzd ELSE 0 END), 0) AS unpaid_amount_dzd
       FROM orders
       WHERE deleted_at IS NULL AND company_id IN (${placeholders})
       GROUP BY company_id`
    )
    .all(...pageRows.map((c) => c.id)) as Array<{
    company_id: string;
    total_orders: number;
    active_orders: number;
    unpaid_orders_count: number;
    unpaid_amount_dzd: number;
  }>;

  const statsMap = new Map(statsRows.map((s) => [s.company_id, s]));
  const companies = pageRows.map((c) => {
    const st = statsMap.get(c.id);
    return {
      ...c,
      total_orders: st?.total_orders ?? 0,
      active_orders: st?.active_orders ?? 0,
      unpaid_orders_count: st?.unpaid_orders_count ?? 0,
      unpaid_amount_dzd: st?.unpaid_amount_dzd ?? 0,
    };
  });

  res.json({ companies, pagination });
});

adminRoutes.post('/companies', async (req, res) => {
  const {
    companyType,
    name,
    nisNumber,
    managerName,
    phone,
    email,
    wilayaCode,
    address,
  } = req.body as {
    companyType?: 'public' | 'private';
    name?: string;
    nisNumber?: string;
    managerName?: string;
    phone?: string;
    email?: string;
    wilayaCode?: string;
    address?: string;
  };

  if (
    !companyType ||
    !['public', 'private'].includes(companyType) ||
    typeof name !== 'string' ||
    !name.trim() ||
    name.trim().length > 160 ||
    typeof managerName !== 'string' ||
    !managerName.trim() ||
    managerName.trim().length > 120 ||
    typeof phone !== 'string' ||
    !phone.trim() ||
    typeof email !== 'string' ||
    !email.trim() ||
    typeof wilayaCode !== 'string' ||
    !wilayaCode.trim() ||
    typeof address !== 'string' ||
    !address.trim() ||
    address.trim().length > 300 ||
    (nisNumber !== undefined && nisNumber !== null && (typeof nisNumber !== 'string' || nisNumber.trim().length > 60))
  ) {
    res.status(400).json({ error: 'VALIDATION_ERROR' });
    return;
  }

  const trimmedEmail = email.trim();
  if (!isValidEmail(trimmedEmail)) {
    res.status(400).json({
      error: 'INVALID_EMAIL',
      messageAr: 'يرجى إدخال بريد إلكتروني صالح.',
      messageFr: 'Veuillez saisir une adresse email valide.',
    });
    return;
  }
  const normalizedEmail = trimmedEmail.toLowerCase();

  let cleanNis: string | null = null;
  if (typeof nisNumber === 'string' && nisNumber.trim().length > 0) {
    const convertedNis = nisNumber
      .trim()
      .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
      .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
    if (!/^\d+$/.test(convertedNis) || convertedNis.length > 60) {
      res.status(400).json({
        error: 'INVALID_NIS',
        messageAr: 'يجب أن يتكون رقم التعريف الإحصائي من أرقام فقط.',
        messageFr: 'Le numéro d’identification statistique doit contenir uniquement des chiffres.',
      });
      return;
    }
    cleanNis = convertedNis;
  }

  const normalizedPhone = normalizeAlgerianPhone(phone);
  if (!isValidAlgerianMobilePhone(normalizedPhone)) {
    res.status(400).json({
      error: 'INVALID_PHONE',
      messageAr: 'يجب أن يبدأ رقم الهاتف المهني بـ 05 أو 06 أو 07 وأن يتكون من 10 أرقام تماماً.',
      messageFr: 'Le téléphone professionnel doit commencer par 05, 06 ou 07 et contenir exactement 10 chiffres.',
    });
    return;
  }

  const wilaya = findWilaya(wilayaCode.trim());
  if (!wilaya) {
    res.status(400).json({ error: 'INVALID_WILAYA' });
    return;
  }

  const duplicateCompany = db
    .prepare(
      `SELECT id FROM companies
       WHERE LOWER(TRIM(email)) = ?
         AND deleted_at IS NULL
         AND approval_status IN ('pending', 'approved')
       LIMIT 1`
    )
    .get(normalizedEmail) as { id: string } | undefined;

  if (duplicateCompany) {
    res.status(409).json({
      error: 'DUPLICATE_EMAIL',
      messageAr: 'يوجد بالفعل حساب أو طلب مؤسسة مسجّل بهذا البريد الإلكتروني.',
      messageFr: 'Un établissement ou une demande existe déjà avec cette adresse email.',
    });
    return;
  }

  const companyId = crypto.randomUUID();
  const userId = crypto.randomUUID();
  const username = generateUniqueUsername('ent');
  const password = generateStrongPassword(9);
  const passwordHash = await hashPasswordAsync(password);
  const encryptedPassword = encryptCredentialPassword(password);
  const now = new Date().toISOString();

  let raceDuplicate = false;
  try {
    db.transaction(() => {
      const existingInTx = db
        .prepare(
          `SELECT id FROM companies
           WHERE LOWER(TRIM(email)) = ?
             AND deleted_at IS NULL
             AND approval_status IN ('pending', 'approved')
           LIMIT 1`
        )
        .get(normalizedEmail) as { id: string } | undefined;

      if (existingInTx) {
        raceDuplicate = true;
        return;
      }

      db.prepare(
        `INSERT INTO companies (
           id, user_id, company_type, name, nis_number, manager_name, phone, email,
           wilaya_code, address, extinguisher_tier, approval_status, is_permanent_client, created_at, approved_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'approved', 0, ?, ?)`
      ).run(
        companyId,
        userId,
        companyType,
        name.trim(),
        cleanNis,
        managerName.trim(),
        normalizedPhone,
        trimmedEmail,
        wilaya.code,
        address.trim(),
        isConstantineWilaya(wilaya.code) ? 'constantine' : '25_plus',
        now,
        now
      );

      db.prepare(
        `INSERT INTO users (id, username, password_hash, encrypted_password, role, full_name, is_active, company_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'company', ?, 1, ?, ?, ?)`
      ).run(
        userId,
        username,
        passwordHash,
        encryptedPassword,
        name.trim(),
        companyId,
        now,
        now
      );
    })();
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (msg.includes('UNIQUE constraint failed') || msg.includes('idx_companies_unique_active_email')) {
      raceDuplicate = true;
    } else {
      throw err;
    }
  }

  if (raceDuplicate) {
    res.status(409).json({
      error: 'DUPLICATE_EMAIL',
      messageAr: 'يوجد بالفعل حساب أو طلب مؤسسة مسجّل بهذا البريد الإلكتروني.',
      messageFr: 'Un établissement ou une demande existe déjà avec cette adresse email.',
    });
    return;
  }

  invalidateAdminCache(['overview', 'options:']);

  const emailDelivery = await sendCompanyCredentialsEmail({
    recipientEmail: trimmedEmail,
    companyName: name.trim(),
    username,
    password,
    isRegeneration: false,
  });

  broadcastToAdmins('company:updated', { companyId });

  res.status(201).json({
    ok: true,
    companyId,
    credentials: { username, password },
    emailDelivery,
  });
});

adminRoutes.patch('/companies/:id', (req, res) => {
  const existing = db
    .prepare('SELECT id, user_id, extinguisher_tier FROM companies WHERE id = ? AND deleted_at IS NULL')
    .get(req.params.id) as
    | { id: string; user_id: string | null; extinguisher_tier: string }
    | undefined;

  if (!existing) {
    res.status(404).json({ error: 'NOT_FOUND' });
    return;
  }

  const {
    companyType,
    name,
    nisNumber,
    managerName,
    phone,
    email,
    wilayaCode,
    address,
  } = req.body as {
    companyType?: 'public' | 'private';
    name?: string;
    nisNumber?: string;
    managerName?: string;
    phone?: string;
    email?: string;
    wilayaCode?: string;
    address?: string;
  };

  if (
    !companyType ||
    !['public', 'private'].includes(companyType) ||
    typeof name !== 'string' ||
    !name.trim() ||
    name.trim().length > 160 ||
    typeof managerName !== 'string' ||
    !managerName.trim() ||
    managerName.trim().length > 120 ||
    typeof phone !== 'string' ||
    !phone.trim() ||
    typeof email !== 'string' ||
    !email.trim() ||
    typeof wilayaCode !== 'string' ||
    !wilayaCode.trim() ||
    typeof address !== 'string' ||
    !address.trim() ||
    address.trim().length > 300 ||
    (nisNumber !== undefined && nisNumber !== null && (typeof nisNumber !== 'string' || nisNumber.trim().length > 60))
  ) {
    res.status(400).json({
      error: 'VALIDATION_ERROR',
      messageAr: 'يرجى ملء جميع الحقول المطلوبة للمؤسسة ضمن الحدود المسموح بها.',
      messageFr: 'Veuillez remplir tous les champs obligatoires dans les limites autorisées.',
    });
    return;
  }

  const trimmedEmail = email.trim();
  if (!isValidEmail(trimmedEmail)) {
    res.status(400).json({
      error: 'INVALID_EMAIL',
      messageAr: 'يرجى إدخال بريد إلكتروني صالح.',
      messageFr: 'Veuillez saisir une adresse email valide.',
    });
    return;
  }
  const normalizedEmail = trimmedEmail.toLowerCase();

  let cleanNis: string | null = null;
  if (typeof nisNumber === 'string' && nisNumber.trim().length > 0) {
    const convertedNis = nisNumber
      .trim()
      .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
      .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
    if (!/^\d+$/.test(convertedNis) || convertedNis.length > 60) {
      res.status(400).json({
        error: 'INVALID_NIS',
        messageAr: 'يجب أن يتكون رقم التعريف الإحصائي من أرقام فقط.',
        messageFr: 'Le numéro d’identification statistique doit contenir uniquement des chiffres.',
      });
      return;
    }
    cleanNis = convertedNis;
  }

  const normalizedPhone = normalizeAlgerianPhone(phone);
  if (!isValidAlgerianMobilePhone(normalizedPhone)) {
    res.status(400).json({
      error: 'INVALID_PHONE',
      messageAr: 'يجب أن يبدأ رقم الهاتف المهني بـ 05 أو 06 أو 07 وأن يتكون من 10 أرقام تماماً.',
      messageFr: 'Le téléphone professionnel doit commencer par 05, 06 ou 07 et contenir exactement 10 chiffres.',
    });
    return;
  }

  const wilaya = findWilaya(wilayaCode.trim());
  if (!wilaya) {
    res.status(400).json({
      error: 'INVALID_WILAYA',
      messageAr: 'يرجى اختيار ولاية صالحة.',
      messageFr: 'Veuillez sélectionner une wilaya valide.',
    });
    return;
  }

  const duplicateCompany = db
    .prepare(
      `SELECT id FROM companies
       WHERE LOWER(TRIM(email)) = ?
         AND id != ?
         AND deleted_at IS NULL
         AND approval_status IN ('pending', 'approved')
       LIMIT 1`
    )
    .get(normalizedEmail, existing.id) as { id: string } | undefined;

  if (duplicateCompany) {
    res.status(409).json({
      error: 'DUPLICATE_EMAIL',
      messageAr: 'يوجد بالفعل حساب أو طلب مؤسسة مسجّل بهذا البريد الإلكتروني.',
      messageFr: 'Un établissement ou une demande existe déjà avec cette adresse email.',
    });
    return;
  }

  const nextTier = isConstantineWilaya(wilaya.code)
    ? 'constantine'
    : existing.extinguisher_tier === 'constantine'
    ? '25_plus'
    : existing.extinguisher_tier;

  const now = new Date().toISOString();

  db.transaction(() => {
    db.prepare(
      `UPDATE companies
       SET company_type = ?,
           name = ?,
           nis_number = ?,
           manager_name = ?,
           phone = ?,
           email = ?,
           wilaya_code = ?,
           address = ?,
           extinguisher_tier = ?
       WHERE id = ?`
    ).run(
      companyType,
      name.trim(),
      cleanNis,
      managerName.trim(),
      normalizedPhone,
      trimmedEmail,
      wilaya.code,
      address.trim(),
      nextTier,
      existing.id
    );

    if (existing.user_id) {
      db.prepare(`UPDATE users SET full_name = ?, updated_at = ? WHERE id = ?`).run(
        name.trim(),
        now,
        existing.user_id
      );
    }
  })();

  invalidateAdminCache(['overview', 'options:']);
  broadcastToAdmins('company:updated', { companyId: existing.id });
  broadcastToCompany(existing.id, 'company:updated', { companyId: existing.id });

  const updated = db.prepare('SELECT * FROM companies WHERE id = ?').get(existing.id);
  res.json({ ok: true, company: updated });
});

adminRoutes.patch('/companies/:id/internal-notes', (req, res) => {
  const existing = db
    .prepare('SELECT id FROM companies WHERE id = ? AND deleted_at IS NULL')
    .get(req.params.id) as { id: string } | undefined;

  if (!existing) {
    res.status(404).json({ error: 'NOT_FOUND' });
    return;
  }

  const { notes } = req.body as { notes?: unknown };
  const safeNotes = sanitizeOptionalString(notes, 2000);
  if (safeNotes === undefined) {
    res.status(400).json({
      error: 'VALIDATION_ERROR',
      messageAr: 'الملاحظة الداخلية غير صالحة أو تتجاوز الحد الأقصى المسموح به (2000 حرف).',
      messageFr: 'Note interne invalide ou trop longue (2000 caractères max).',
    });
    return;
  }

  const now = safeNotes ? new Date().toISOString() : null;
  db.prepare(
    `UPDATE companies
     SET admin_internal_notes = ?, admin_internal_notes_updated_at = ?
     WHERE id = ? AND deleted_at IS NULL`
  ).run(safeNotes, now, existing.id);

  invalidateAdminCache(['overview']);
  // Broadcast strictly to admin sessions only — never notify companies or employees
  broadcastToAdmins('company:updated', { companyId: existing.id });

  res.json({
    ok: true,
    companyId: existing.id,
    adminInternalNotes: safeNotes,
    adminInternalNotesUpdatedAt: now,
  });
});

adminRoutes.patch('/companies/:id/toggle-status', (req, res) => {
  const company = db
    .prepare('SELECT id, user_id FROM companies WHERE id = ? AND deleted_at IS NULL')
    .get(req.params.id) as { id: string; user_id: string | null } | undefined;

  if (!company || !company.user_id) {
    res.status(404).json({ error: 'NOT_FOUND' });
    return;
  }

  const user = db.prepare('SELECT id, is_active FROM users WHERE id = ? AND deleted_at IS NULL').get(company.user_id) as
    | { id: string; is_active: number }
    | undefined;
  if (!user) {
    res.status(404).json({ error: 'NOT_FOUND' });
    return;
  }
  const nextActive = user.is_active === 1 ? 0 : 1;

  db.prepare('UPDATE users SET is_active = ?, updated_at = ? WHERE id = ?').run(
    nextActive,
    new Date().toISOString(),
    user.id
  );

  if (nextActive === 0) {
    revokeAllUserSessions(user.id);
    disconnectUserSockets(user.id);
  }

  invalidateAdminCache(['overview']);
  res.json({ ok: true, isActive: nextActive === 1 });
});

adminRoutes.post('/companies/:id/regenerate-credentials', async (req, res) => {
  const company = db
    .prepare('SELECT id, user_id, name, email FROM companies WHERE id = ? AND deleted_at IS NULL')
    .get(req.params.id) as
    | { id: string; user_id: string | null; name: string; email: string }
    | undefined;

  if (!company || !company.user_id) {
    res.status(404).json({ error: 'NOT_FOUND' });
    return;
  }

  const newUsername = generateUniqueUsername('ent');
  const newPassword = generateStrongPassword(9);
  const newPasswordHash = await hashPasswordAsync(newPassword);
  const newEncryptedPassword = encryptCredentialPassword(newPassword);
  const now = new Date().toISOString();

  db.prepare(
    'UPDATE users SET username = ?, password_hash = ?, encrypted_password = ?, updated_at = ? WHERE id = ?'
  ).run(newUsername, newPasswordHash, newEncryptedPassword, now, company.user_id);

  revokeAllUserSessions(company.user_id);
  disconnectUserSockets(company.user_id);

  const emailDelivery = await sendCompanyCredentialsEmail({
    recipientEmail: company.email,
    companyName: company.name,
    username: newUsername,
    password: newPassword,
    isRegeneration: true,
  });

  broadcastToAdmins('company:updated', { companyId: company.id });

  res.json({
    ok: true,
    credentials: { username: newUsername, password: newPassword },
    emailDelivery,
  });
});

// Employees Management (SQL-filtered + Paginated 20/50/100 + Batched aggregates)
adminRoutes.get('/employees', (req, res) => {
  const q = String(req.query.q || '').trim().toLowerCase().slice(0, 100);
  const phoneQuery = String(req.query.phone || '').trim().slice(0, 32);
  const { page, pageSize } = parsePaginationParams(req.query as Record<string, unknown>, 20);

  const whereParts = [`u.role = 'employee'`, `u.deleted_at IS NULL`];
  const params: unknown[] = [];

  if (phoneQuery) {
    const digitsOnly = normalizeAlgerianPhone(phoneQuery).replace(/\D/g, '');
    const strippedPhoneExpr = `REPLACE(REPLACE(REPLACE(REPLACE(COALESCE(u.phone, ''), ' ', ''), '-', ''), '+', ''), '.', '')`;
    if (digitsOnly.length > 0) {
      whereParts.push(`${strippedPhoneExpr} LIKE ?`);
      params.push(`%${digitsOnly}%`);
    } else {
      whereParts.push(`COALESCE(u.phone, '') LIKE ?`);
      params.push(`%${phoneQuery}%`);
    }
  }

  if (q) {
    const like = `%${q}%`;
    const qDigits = normalizeAlgerianPhone(q).replace(/\D/g, '');
    if (qDigits.length >= 2) {
      const strippedPhoneExpr = `REPLACE(REPLACE(REPLACE(REPLACE(COALESCE(u.phone, ''), ' ', ''), '-', ''), '+', ''), '.', '')`;
      whereParts.push(
        `(LOWER(u.full_name) LIKE ? OR LOWER(u.username) LIKE ? OR COALESCE(u.phone, '') LIKE ? OR ${strippedPhoneExpr} LIKE ?)`
      );
      params.push(like, like, like, `%${qDigits}%`);
    } else {
      whereParts.push(
        `(LOWER(u.full_name) LIKE ? OR LOWER(u.username) LIKE ? OR COALESCE(u.phone, '') LIKE ?)`
      );
      params.push(like, like, like);
    }
  }

  const whereSql = `WHERE ${whereParts.join(' AND ')}`;
  const total = (
    db.prepare(`SELECT COUNT(*) AS cnt FROM users u ${whereSql}`).get(...params) as { cnt: number }
  ).cnt;

  const pagination = buildPaginationMeta(page, pageSize, total);
  const offset = (pagination.page - 1) * pagination.pageSize;

  const pageRows = db
    .prepare(
      `SELECT u.id, u.username, u.full_name, u.phone, u.is_active, u.created_at, u.updated_at,
              CASE WHEN u.encrypted_password IS NOT NULL THEN 1 ELSE 0 END AS has_saved_password
       FROM users u
       ${whereSql}
       ORDER BY u.created_at DESC
       LIMIT ? OFFSET ?`
    )
    .all(...params, pagination.pageSize, offset) as Array<{ id: string; [key: string]: unknown }>;

  if (pageRows.length === 0) {
    res.json({ employees: [], pagination });
    return;
  }

  const placeholders = pageRows.map(() => '?').join(', ');
  const empIds = pageRows.map((e) => e.id);

  const orderStats = db
    .prepare(
      `SELECT assigned_employee_id,
              COUNT(*) AS total_assigned_orders,
              COUNT(CASE WHEN status != 'delivered' AND is_disabled = 0 THEN 1 END) AS active_assigned_orders
       FROM orders
       WHERE deleted_at IS NULL AND assigned_employee_id IN (${placeholders})
       GROUP BY assigned_employee_id`
    )
    .all(...empIds) as Array<{
    assigned_employee_id: string;
    total_assigned_orders: number;
    active_assigned_orders: number;
  }>;

  const actionStats = db
    .prepare(
      `SELECT changed_by_user_id, COUNT(*) AS total_actions
       FROM order_status_logs
       WHERE changed_by_user_id IN (${placeholders})
       GROUP BY changed_by_user_id`
    )
    .all(...empIds) as Array<{ changed_by_user_id: string; total_actions: number }>;

  const orderMap = new Map(orderStats.map((s) => [s.assigned_employee_id, s]));
  const actionMap = new Map(actionStats.map((a) => [a.changed_by_user_id, a.total_actions]));

  const employees = pageRows.map((emp) => {
    const oStat = orderMap.get(emp.id);
    return {
      ...emp,
      total_assigned_orders: oStat?.total_assigned_orders ?? 0,
      active_assigned_orders: oStat?.active_assigned_orders ?? 0,
      total_actions: actionMap.get(emp.id) ?? 0,
    };
  });

  res.json({ employees, pagination });
});

adminRoutes.post('/employees', async (req, res) => {
  const { fullName, phone } = req.body as { fullName?: unknown; phone?: unknown };
  if (typeof fullName !== 'string' || !fullName.trim() || fullName.trim().length > 120) {
    res.status(400).json({
      error: 'NAME_REQUIRED',
      messageAr: 'يرجى إدخال إسم و لقب العامل (حتى 120 حرفاً).',
      messageFr: 'Veuillez saisir le nom et prénom de l’employé (120 caractères max).',
    });
    return;
  }

  if (typeof phone !== 'string' || !phone.trim()) {
    res.status(400).json({
      error: 'PHONE_REQUIRED',
      messageAr: 'يرجى إدخال رقم هاتف العامل.',
      messageFr: 'Veuillez saisir le numéro de téléphone de l’employé.',
    });
    return;
  }

  const normalizedPhone = normalizeAlgerianPhone(phone);
  if (!isValidAlgerianMobilePhone(normalizedPhone)) {
    res.status(400).json({
      error: 'INVALID_PHONE',
      messageAr: 'يجب أن يبدأ رقم هاتف العامل بـ 05 أو 06 أو 07 وأن يتكون من 10 أرقام تماماً.',
      messageFr: 'Le téléphone de l’employé doit commencer par 05, 06 ou 07 et contenir exactement 10 chiffres.',
    });
    return;
  }

  const employeeId = crypto.randomUUID();
  const username = generateUniqueUsername('wrk');
  const password = generateStrongPassword(9);
  const passwordHash = await hashPasswordAsync(password);
  const encryptedPassword = encryptCredentialPassword(password);
  const now = new Date().toISOString();

  let duplicateEmployee = false;
  db.transaction(() => {
    const existingEmp = db
      .prepare(
        `SELECT id FROM users
         WHERE role = 'employee'
           AND deleted_at IS NULL
           AND phone = ?
           AND LOWER(TRIM(full_name)) = ?
         LIMIT 1`
      )
      .get(normalizedPhone, fullName.trim().toLowerCase()) as { id: string } | undefined;

    if (existingEmp) {
      duplicateEmployee = true;
      return;
    }

    db.prepare(
      `INSERT INTO users (id, username, password_hash, encrypted_password, role, full_name, phone, is_active, company_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'employee', ?, ?, 1, NULL, ?, ?)`
    ).run(
      employeeId,
      username,
      passwordHash,
      encryptedPassword,
      fullName.trim(),
      normalizedPhone,
      now,
      now
    );
  })();

  if (duplicateEmployee) {
    res.status(409).json({
      error: 'DUPLICATE_EMPLOYEE',
      messageAr: 'يوجد بالفعل حساب عامل مسجّل بنفس الاسم ورقم الهاتف.',
      messageFr: 'Un compte employé existe déjà avec ce nom et ce numéro de téléphone.',
    });
    return;
  }

  invalidateAdminCache(['overview', 'options:']);

  const employee = db
    .prepare(
      `SELECT id, username, full_name, phone, is_active, created_at,
              CASE WHEN encrypted_password IS NOT NULL THEN 1 ELSE 0 END AS has_saved_password
       FROM users WHERE id = ?`
    )
    .get(employeeId);

  res.status(201).json({
    ok: true,
    employee,
    credentials: { username, password },
  });
});

adminRoutes.patch('/employees/:id', (req, res) => {
  const existing = db
    .prepare(`SELECT id, full_name, phone FROM users WHERE id = ? AND role = 'employee' AND deleted_at IS NULL`)
    .get(req.params.id) as { id: string; full_name: string; phone: string | null } | undefined;

  if (!existing) {
    res.status(404).json({ error: 'NOT_FOUND' });
    return;
  }

  const { fullName, phone } = req.body as { fullName?: unknown; phone?: unknown };
  if (typeof fullName !== 'string' || !fullName.trim() || fullName.trim().length > 120) {
    res.status(400).json({
      error: 'NAME_REQUIRED',
      messageAr: 'يرجى إدخال إسم و لقب العامل (حتى 120 حرفاً).',
      messageFr: 'Veuillez saisir le nom et prénom de l’employé (120 caractères max).',
    });
    return;
  }

  let normalizedPhone: string | null = null;
  if (typeof phone === 'string' && phone.trim().length > 0) {
    const candidate = normalizeAlgerianPhone(phone);
    if (!isValidAlgerianMobilePhone(candidate)) {
      res.status(400).json({
        error: 'INVALID_PHONE',
        messageAr: 'يجب أن يبدأ رقم هاتف العامل بـ 05 أو 06 أو 07 وأن يتكون من 10 أرقام تماماً.',
        messageFr: 'Le téléphone de l’employé doit commencer par 05, 06 ou 07 et contenir exactement 10 chiffres.',
      });
      return;
    }
    normalizedPhone = candidate;
  }

  db.prepare(
    `UPDATE users SET full_name = ?, phone = ?, updated_at = ? WHERE id = ? AND role = 'employee'`
  ).run(fullName.trim(), normalizedPhone, new Date().toISOString(), existing.id);

  invalidateAdminCache(['overview', 'options:']);
  broadcastToAdmins('employee:updated', { employeeId: existing.id });
  broadcastToEmployee(existing.id, 'employee:updated', { employeeId: existing.id });

  const employee = db
    .prepare(
      `SELECT id, username, full_name, phone, is_active, created_at,
              CASE WHEN encrypted_password IS NOT NULL THEN 1 ELSE 0 END AS has_saved_password
       FROM users WHERE id = ?`
    )
    .get(existing.id);

  res.json({ ok: true, employee });
});

adminRoutes.patch('/employees/:id/toggle-status', (req, res) => {
  const employee = db
    .prepare(`SELECT id, is_active FROM users WHERE id = ? AND role = 'employee' AND deleted_at IS NULL`)
    .get(req.params.id) as { id: string; is_active: number } | undefined;

  if (!employee) {
    res.status(404).json({ error: 'NOT_FOUND' });
    return;
  }

  const nextActive = employee.is_active === 1 ? 0 : 1;
  db.prepare('UPDATE users SET is_active = ?, updated_at = ? WHERE id = ?').run(
    nextActive,
    new Date().toISOString(),
    employee.id
  );

  if (nextActive === 0) {
    revokeAllUserSessions(employee.id);
    disconnectUserSockets(employee.id);
  }

  invalidateAdminCache(['overview', 'options:']);
  res.json({ ok: true, isActive: nextActive === 1 });
});

adminRoutes.post('/employees/:id/regenerate-credentials', async (req, res) => {
  const employee = db
    .prepare(`SELECT id, username FROM users WHERE id = ? AND role = 'employee' AND deleted_at IS NULL`)
    .get(req.params.id) as { id: string; username: string } | undefined;

  if (!employee) {
    res.status(404).json({ error: 'NOT_FOUND' });
    return;
  }

  const newPassword = generateStrongPassword(9);
  const newPasswordHash = await hashPasswordAsync(newPassword);
  const newEncryptedPassword = encryptCredentialPassword(newPassword);

  db.prepare(
    'UPDATE users SET password_hash = ?, encrypted_password = ?, updated_at = ? WHERE id = ?'
  ).run(newPasswordHash, newEncryptedPassword, new Date().toISOString(), employee.id);
  revokeAllUserSessions(employee.id);
  disconnectUserSockets(employee.id);

  res.json({
    ok: true,
    credentials: { username: employee.username, password: newPassword },
  });
});

// Reveal encrypted account password (rate-limited)
adminRoutes.post('/credentials/reveal', revealRateLimiter, (req, res) => {
  const { userId, revealPassword } = req.body as {
    userId?: unknown;
    revealPassword?: unknown;
  };

  if (
    typeof userId !== 'string' ||
    !userId.trim() ||
    userId.length > 128 ||
    typeof revealPassword !== 'string' ||
    !revealPassword.trim() ||
    revealPassword.length > 128
  ) {
    res.status(400).json({
      error: 'MISSING_FIELDS',
      messageAr: 'يرجى إدخال كلمة سر العرض.',
      messageFr: 'Veuillez saisir le mot de passe de vérification.',
    });
    return;
  }

  if (!verifyRevealSecret(revealPassword, req.user?.id)) {
    res.status(403).json({
      error: 'INVALID_REVEAL_PASSWORD',
      messageAr: 'كلمة سر العرض غير صحيحة.',
      messageFr: 'Mot de passe de vérification incorrect.',
    });
    return;
  }

  const targetUser = db
    .prepare(
      `SELECT id, username, role, encrypted_password
       FROM users
       WHERE id = ? AND role IN ('company', 'employee')`
    )
    .get(userId) as
    | { id: string; username: string; role: string; encrypted_password: string | null }
    | undefined;

  if (!targetUser) {
    res.status(404).json({
      error: 'NOT_FOUND',
      messageAr: 'الحساب غير موجود.',
      messageFr: 'Compte introuvable.',
    });
    return;
  }

  const plainPassword = decryptCredentialPassword(targetUser.encrypted_password);
  if (!plainPassword) {
    res.status(404).json({
      error: 'PASSWORD_NOT_STORED',
      messageAr:
        'كلمة المرور غير محفوظة لهذا الحساب القديم. اضغط على «إعادة توليد» لحفظ كلمة مرور قابلة للعرض.',
      messageFr:
        'Mot de passe non enregistré pour cet ancien compte. Cliquez sur régénérer pour activer l’affichage.',
    });
    return;
  }

  res.json({
    ok: true,
    userId: targetUser.id,
    username: targetUser.username,
    password: plainPassword,
  });
});

adminRoutes.post('/security/reveal-secret', revealRateLimiter, async (req, res) => {
  const { currentPassword, newSecret } = req.body as {
    currentPassword?: unknown;
    newSecret?: unknown;
  };
  if (typeof currentPassword !== 'string' || !currentPassword || currentPassword.length > 256) {
    res.status(400).json({
      error: 'CURRENT_PASSWORD_REQUIRED',
      messageAr: 'يرجى تأكيد كلمة مرور الإدارة الحالية قبل تغيير رمز العرض.',
      messageFr: 'Veuillez confirmer le mot de passe administrateur actuel.',
    });
    return;
  }
  const adminRow = db
    .prepare(`SELECT password_hash FROM users WHERE id = ? AND role = 'admin'`)
    .get(req.user!.id) as { password_hash: string } | undefined;
  const ok = adminRow ? await verifyPasswordAsync(currentPassword, adminRow.password_hash) : false;
  if (!ok) {
    res.status(403).json({
      error: 'INVALID_CURRENT_PASSWORD',
      messageAr: 'كلمة مرور الإدارة الحالية غير صحيحة.',
      messageFr: 'Mot de passe administrateur actuel incorrect.',
    });
    return;
  }
  if (!newSecret || typeof newSecret !== 'string' || newSecret.trim().length < 6 || newSecret.trim().length > 128) {
    res.status(400).json({
      error: 'INVALID_REVEAL_SECRET',
      messageAr: 'يجب أن تتكون كلمة سر العرض من 6 أحرف على الأقل.',
      messageFr: 'Le code secret doit contenir au moins 6 caractères.',
    });
    return;
  }
  setStoredRevealSecret(newSecret.trim());
  res.json({ ok: true });
});

adminRoutes.post('/security/delete-code', revealRateLimiter, async (req, res) => {
  const { currentPassword, newCode } = req.body as {
    currentPassword?: unknown;
    newCode?: unknown;
  };
  if (typeof currentPassword !== 'string' || !currentPassword || currentPassword.length > 256) {
    res.status(400).json({
      error: 'CURRENT_PASSWORD_REQUIRED',
      messageAr: 'يرجى تأكيد كلمة مرور الإدارة الحالية قبل تغيير كود الحذف.',
      messageFr: 'Veuillez confirmer le mot de passe administrateur actuel.',
    });
    return;
  }
  const adminRow = db
    .prepare(`SELECT password_hash FROM users WHERE id = ? AND role = 'admin'`)
    .get(req.user!.id) as { password_hash: string } | undefined;
  const ok = adminRow ? await verifyPasswordAsync(currentPassword, adminRow.password_hash) : false;
  if (!ok) {
    res.status(403).json({
      error: 'INVALID_CURRENT_PASSWORD',
      messageAr: 'كلمة مرور الإدارة الحالية غير صحيحة.',
      messageFr: 'Mot de passe administrateur actuel incorrect.',
    });
    return;
  }
  if (!newCode || typeof newCode !== 'string' || newCode.trim().length < 4 || newCode.trim().length > 128) {
    res.status(400).json({
      error: 'INVALID_DELETE_CODE',
      messageAr: 'يجب أن يتكون كود تأكيد الحذف من 4 أحرف على الأقل.',
      messageFr: 'Le code de confirmation doit contenir au moins 4 caractères.',
    });
    return;
  }
  setStoredDeleteConfirmCode(newCode.trim());
  res.json({ ok: true });
});

adminRoutes.get('/security/2fa/status', (req, res) => {
  const meta = getAdminTotpMetadata();
  const activeSessionsRow = db
    .prepare(
      `SELECT COUNT(*) AS cnt FROM sessions
       WHERE user_id = ? AND expires_at > ?`
    )
    .get(req.user!.id, new Date().toISOString()) as { cnt?: number } | undefined;
  const trustedDevicesRow = db
    .prepare(
      `SELECT COUNT(*) AS cnt FROM device_remember_keys
       WHERE user_id = ? AND role = 'admin' AND expires_at > ?`
    )
    .get(req.user!.id, new Date().toISOString()) as { cnt?: number } | undefined;

  res.json({
    enabled: meta.enabled,
    envConfigured: meta.envConfigured,
    backupCodesRemaining: meta.backupCodesRemaining,
    updatedAt: meta.updatedAt,
    activeSessionsCount: Number(activeSessionsRow?.cnt ?? 1),
    trustedDevicesCount: Number(trustedDevicesRow?.cnt ?? 0),
    sessionMaxDays: 400,
  });
});

adminRoutes.post('/security/2fa/setup', revealRateLimiter, async (req, res) => {
  if (isAdminTotpEnvConfigured()) {
    res.status(409).json({
      error: 'TWO_FACTOR_ENV_LOCKED',
      messageAr:
        'المصادقة الثنائية مفعّلة ومثبّتة بشكل دائم عبر المتغير ADMIN_TOTP_SECRET في إعدادات الأسرار.',
      messageFr:
        'La double authentification est verrouillée de façon permanente via ADMIN_TOTP_SECRET.',
    });
    return;
  }
  const { currentPassword } = (req.body || {}) as { currentPassword?: unknown };
  if (typeof currentPassword !== 'string' || !currentPassword || currentPassword.length > 256) {
    res.status(400).json({
      error: 'CURRENT_PASSWORD_REQUIRED',
      messageAr: 'يرجى تأكيد كلمة مرور الإدارة الحالية قبل إعداد المصادقة الثنائية.',
      messageFr: 'Veuillez confirmer le mot de passe administrateur actuel.',
    });
    return;
  }

  const adminRow = db
    .prepare(`SELECT id, username, password_hash FROM users WHERE id = ? AND role = 'admin'`)
    .get(req.user!.id) as { id: string; username: string; password_hash: string } | undefined;

  const ok = adminRow ? await verifyPasswordAsync(currentPassword, adminRow.password_hash) : false;
  if (!adminRow || !ok) {
    res.status(403).json({
      error: 'INVALID_CURRENT_PASSWORD',
      messageAr: 'كلمة مرور الإدارة الحالية غير صحيحة.',
      messageFr: 'Mot de passe administrateur actuel incorrect.',
    });
    return;
  }

  const secretBase32 = generateBase32Secret(20);
  setAdminPendingTotpSecret(secretBase32);

  const otpauthUri = buildOtpAuthUri({
    secret: secretBase32,
    accountName: adminRow.username,
  });
  const qrDataUrl = await generateQrDataUrl(otpauthUri);

  res.json({
    ok: true,
    qrDataUrl,
    manualSecret: secretBase32,
    otpauthUri,
    accountName: adminRow.username,
  });
});

adminRoutes.post('/security/2fa/enable', revealRateLimiter, async (req, res) => {
  const { code } = (req.body || {}) as { code?: unknown };
  if (typeof code !== 'string' || !code.trim() || code.length > 32) {
    res.status(400).json({
      error: 'MISSING_2FA_CODE',
      messageAr: 'يرجى إدخال الرمز المكوّن من 6 أرقام من تطبيق Google Authenticator.',
      messageFr: 'Veuillez saisir le code à 6 chiffres depuis Google Authenticator.',
    });
    return;
  }

  const pendingSecret = getAdminPendingTotpSecret();
  if (!pendingSecret) {
    res.status(409).json({
      error: 'NO_PENDING_2FA_SETUP',
      messageAr: 'لم يتم بدء إعداد المصادقة الثنائية. يرجى إنشاء رمز QR أولاً.',
      messageFr: 'Aucune configuration en cours. Veuillez d’abord générer le QR code.',
    });
    return;
  }

  const verification = verifyTotpCode(pendingSecret, code, { window: 1 });
  if (!verification.valid || verification.step === null) {
    res.status(400).json({
      error: 'INVALID_2FA_CODE',
      messageAr: 'الرمز المدخل غير متطابق. تأكد من ضبط وقت الهاتف وأدخل الرمز الحالي المكون من 6 أرقام.',
      messageFr: 'Code invalide. Vérifiez l’heure de votre téléphone et saisissez le code à 6 chiffres actuel.',
    });
    return;
  }

  const backupCodes = generateRecoveryCodes(8);
  const backupHashes = await Promise.all(
    backupCodes.map((c) => hashPasswordAsync(normalizeRecoveryCode(c)))
  );

  enableAdminTotpConfig({
    secretBase32: pendingSecret,
    backupCodeHashes: backupHashes,
    acceptedStep: verification.step,
  });
  // Keep current signed-in Admin session alive while revoking older sessions/device keys
  revokeOtherUserSessionsAndDeviceKeys(req.user!.id, req.sessionToken);

  res.json({
    ok: true,
    enabled: true,
    envConfigured: isAdminTotpEnvConfigured(),
    envSecret: pendingSecret,
    backupCodes,
    backupCodesRemaining: backupCodes.length,
  });
});

adminRoutes.post('/security/2fa/reveal-env-secret', revealRateLimiter, async (req, res) => {
  const { currentPassword, code } = (req.body || {}) as {
    currentPassword?: unknown;
    code?: unknown;
  };

  if (
    typeof currentPassword !== 'string' ||
    !currentPassword ||
    currentPassword.length > 256 ||
    typeof code !== 'string' ||
    !code.trim() ||
    code.length > 32
  ) {
    res.status(400).json({
      error: 'MISSING_FIELDS',
      messageAr: 'يرجى تأكيد كلمة مرور الإدارة وإدخال رمز Google Authenticator الحالي.',
      messageFr: 'Veuillez confirmer le mot de passe et saisir le code Google Authenticator actuel.',
    });
    return;
  }

  const adminRow = db
    .prepare(`SELECT id, password_hash FROM users WHERE id = ? AND role = 'admin'`)
    .get(req.user!.id) as { id: string; password_hash: string } | undefined;

  const passwordOk = adminRow
    ? await verifyPasswordAsync(currentPassword, adminRow.password_hash)
    : false;
  if (!adminRow || !passwordOk) {
    res.status(403).json({
      error: 'INVALID_CURRENT_PASSWORD',
      messageAr: 'كلمة مرور الإدارة الحالية غير صحيحة.',
      messageFr: 'Mot de passe administrateur actuel incorrect.',
    });
    return;
  }

  const secret = getAdminTotpSecret();
  if (!isAdminTotpEnabled() || !secret) {
    res.status(409).json({
      error: 'TWO_FACTOR_NOT_CONFIGURED',
      messageAr: 'المصادقة الثنائية غير مفعلة بعد.',
      messageFr: 'L’authentification à deux facteurs n’est pas encore activée.',
    });
    return;
  }

  const check = verifyTotpCode(secret, code, {
    window: 1,
    lastAcceptedStep: getAdminTotpLastStep(),
  });
  if (!check.valid || check.step === null) {
    res.status(403).json({
      error: 'INVALID_2FA_CODE',
      messageAr: 'رمز Google Authenticator غير صحيح.',
      messageFr: 'Code Google Authenticator incorrect.',
    });
    return;
  }

  setAdminTotpLastStep(check.step);
  res.json({
    ok: true,
    envSecret: secret,
  });
});

adminRoutes.post('/security/2fa/disable', revealRateLimiter, async (req, res) => {
  if (isAdminTotpEnvConfigured()) {
    res.status(409).json({
      error: 'TWO_FACTOR_ENV_LOCKED',
      messageAr:
        'لا يمكن تعطيل المصادقة الثنائية لأنها مثبّتة عبر ADMIN_TOTP_SECRET في إعدادات الأسرار. لتعطيلها احذف المتغير من الأسرار أولاً.',
      messageFr:
        'Impossible de désactiver le 2FA tant que ADMIN_TOTP_SECRET est défini dans les secrets.',
    });
    return;
  }
  const { currentPassword, code, isBackupCode } = (req.body || {}) as {
    currentPassword?: unknown;
    code?: unknown;
    isBackupCode?: unknown;
  };

  if (
    typeof currentPassword !== 'string' ||
    !currentPassword ||
    currentPassword.length > 256 ||
    typeof code !== 'string' ||
    !code.trim() ||
    code.length > 64
  ) {
    res.status(400).json({
      error: 'MISSING_FIELDS',
      messageAr: 'يرجى إدخال كلمة مرور الإدارة الحالية ورمز Google Authenticator لتعطيل المصادقة الثنائية.',
      messageFr: 'Veuillez saisir votre mot de passe actuel et votre code Google Authenticator.',
    });
    return;
  }

  const adminRow = db
    .prepare(`SELECT id, password_hash FROM users WHERE id = ? AND role = 'admin'`)
    .get(req.user!.id) as { id: string; password_hash: string } | undefined;

  const passwordOk = adminRow
    ? await verifyPasswordAsync(currentPassword, adminRow.password_hash)
    : false;
  if (!adminRow || !passwordOk) {
    res.status(403).json({
      error: 'INVALID_CURRENT_PASSWORD',
      messageAr: 'كلمة مرور الإدارة الحالية غير صحيحة.',
      messageFr: 'Mot de passe administrateur actuel incorrect.',
    });
    return;
  }

  if (!isAdminTotpEnabled()) {
    res.status(409).json({
      error: 'TWO_FACTOR_NOT_CONFIGURED',
      messageAr: 'المصادقة الثنائية معطلة بالفعل.',
      messageFr: 'L’authentification à deux facteurs est déjà désactivée.',
    });
    return;
  }

  let verified = false;
  if (isBackupCode === true) {
    const normalizedBackup = normalizeRecoveryCode(code);
    const hashes = getAdminTotpBackupHashes();
    for (const h of hashes) {
      if (await verifyPasswordAsync(normalizedBackup, h)) {
        verified = true;
        break;
      }
    }
  } else {
    const secret = getAdminTotpSecret();
    if (secret) {
      const check = verifyTotpCode(secret, code, {
        window: 1,
        lastAcceptedStep: getAdminTotpLastStep(),
      });
      verified = check.valid;
    }
  }

  if (!verified) {
    res.status(403).json({
      error: 'INVALID_2FA_CODE',
      messageAr: 'رمز Google Authenticator أو كود الاسترداد غير صحيح.',
      messageFr: 'Code Google Authenticator ou code de secours invalide.',
    });
    return;
  }

  disableAdminTotpConfig();
  revokeOtherUserSessionsAndDeviceKeys(req.user!.id, req.sessionToken);
  res.json({ ok: true, enabled: false });
});

adminRoutes.post('/security/2fa/regenerate-backup-codes', revealRateLimiter, async (req, res) => {
  const { currentPassword, code } = (req.body || {}) as {
    currentPassword?: unknown;
    code?: unknown;
  };

  if (
    typeof currentPassword !== 'string' ||
    !currentPassword ||
    currentPassword.length > 256 ||
    typeof code !== 'string' ||
    !code.trim() ||
    code.length > 32
  ) {
    res.status(400).json({
      error: 'MISSING_FIELDS',
      messageAr: 'يرجى تأكيد كلمة المرور وإدخال رمز Google Authenticator الحالي.',
      messageFr: 'Veuillez confirmer le mot de passe et saisir le code Google Authenticator actuel.',
    });
    return;
  }

  const adminRow = db
    .prepare(`SELECT id, password_hash FROM users WHERE id = ? AND role = 'admin'`)
    .get(req.user!.id) as { id: string; password_hash: string } | undefined;

  const passwordOk = adminRow
    ? await verifyPasswordAsync(currentPassword, adminRow.password_hash)
    : false;
  if (!adminRow || !passwordOk) {
    res.status(403).json({
      error: 'INVALID_CURRENT_PASSWORD',
      messageAr: 'كلمة مرور الإدارة الحالية غير صحيحة.',
      messageFr: 'Mot de passe administrateur actuel incorrect.',
    });
    return;
  }

  const secret = getAdminTotpSecret();
  if (!isAdminTotpEnabled() || !secret) {
    res.status(409).json({
      error: 'TWO_FACTOR_NOT_CONFIGURED',
      messageAr: 'المصادقة الثنائية غير مفعلة بعد.',
      messageFr: 'L’authentification à deux facteurs n’est pas encore activée.',
    });
    return;
  }

  const check = verifyTotpCode(secret, code, {
    window: 1,
    lastAcceptedStep: getAdminTotpLastStep(),
  });
  if (!check.valid || check.step === null) {
    res.status(403).json({
      error: 'INVALID_2FA_CODE',
      messageAr: 'رمز Google Authenticator غير صحيح.',
      messageFr: 'Code Google Authenticator incorrect.',
    });
    return;
  }

  const backupCodes = generateRecoveryCodes(8);
  const backupHashes = await Promise.all(
    backupCodes.map((c) => hashPasswordAsync(normalizeRecoveryCode(c)))
  );
  setAdminTotpLastStep(check.step);
  setAdminTotpBackupHashes(backupHashes);

  res.json({
    ok: true,
    backupCodes,
    backupCodesRemaining: backupCodes.length,
  });
});

adminRoutes.post('/security/revoke-other-sessions', revealRateLimiter, (req, res) => {
  revokeOtherUserSessionsAndDeviceKeys(req.user!.id, req.sessionToken);
  res.json({ ok: true });
});

adminRoutes.get('/employees/:id/activity', (req, res) => {
  const employee = db
    .prepare(`SELECT id, username, full_name, is_active, created_at FROM users WHERE id = ? AND role = 'employee'`)
    .get(req.params.id);

  if (!employee) {
    res.status(404).json({ error: 'NOT_FOUND' });
    return;
  }

  const assignedOrders = db
    .prepare(
      `SELECT o.id, o.serial_number, o.status, o.approximate_count, o.actual_count, o.created_at, o.updated_at,
              c.name AS company_name, c.wilaya_code
       FROM orders o
       JOIN companies c ON c.id = o.company_id
       WHERE o.assigned_employee_id = ?
       ORDER BY o.updated_at DESC
       LIMIT 100`
    )
    .all(req.params.id);

  const logs = db
    .prepare(
      `SELECT l.*, o.serial_number
       FROM order_status_logs l
       JOIN orders o ON o.id = l.order_id
       WHERE l.changed_by_user_id = ?
       ORDER BY l.created_at DESC
       LIMIT 100`
    )
    .all(req.params.id);

  res.json({ employee, assignedOrders, logs });
});

// Orders Management & Archive (SQL-filtered + Paginated 20/50/100 + Batched logs)
adminRoutes.get('/orders', (req, res) => {
  const q = String(req.query.q || '').trim().toLowerCase().slice(0, 100);
  const statusFilter = String(req.query.status || '').trim();
  const paymentFilter = String(req.query.payment || '').trim();
  const wilayaFilter = String(req.query.wilaya || '').trim();
  const companyTypeFilter = String(req.query.companyType || '').trim();
  const includeDelivered =
    req.query.includeDelivered === '1' || req.query.includeDelivered === 'true';
  const { page, pageSize } = parsePaginationParams(req.query as Record<string, unknown>, 20);

  const commonWhereParts: string[] = ['o.deleted_at IS NULL'];
  const commonParams: unknown[] = [];

  if (paymentFilter && paymentFilter !== 'all') {
    commonWhereParts.push('o.payment_status = ?');
    commonParams.push(paymentFilter);
  }
  if (wilayaFilter && wilayaFilter !== 'all' && /^\d{2}$/.test(wilayaFilter)) {
    commonWhereParts.push('c.wilaya_code = ?');
    commonParams.push(wilayaFilter);
  }
  if (companyTypeFilter === 'public' || companyTypeFilter === 'private') {
    commonWhereParts.push('c.company_type = ?');
    commonParams.push(companyTypeFilter);
  }
  if (q) {
    const like = `%${q}%`;
    commonWhereParts.push(
      `(LOWER(o.serial_number) LIKE ? OR LOWER(c.name) LIKE ? OR LOWER(COALESCE(u.full_name, '')) LIKE ? OR LOWER(COALESCE(o.truck_number, '')) LIKE ?)`
    );
    commonParams.push(like, like, like, like);
  }

  const deliveredWhereSql = `WHERE ${[...commonWhereParts, "o.status = 'delivered'", "o.payment_status = 'paid'"].join(' AND ')}`;
  const deliveredCount = (
    db
      .prepare(
        `SELECT COUNT(*) AS cnt
         FROM orders o
         JOIN companies c ON c.id = o.company_id
         LEFT JOIN users u ON u.id = o.assigned_employee_id
         ${deliveredWhereSql}`
      )
      .get(...commonParams) as { cnt: number }
  ).cnt;

  const whereParts: string[] = [...commonWhereParts];
  const params: unknown[] = [...commonParams];

  if (statusFilter && statusFilter !== 'all') {
    whereParts.push('o.status = ?');
    params.push(statusFilter);
  } else if (!includeDelivered) {
    // Keep delivered-but-unpaid orders visible in their company box until paid & collected
    whereParts.push("(o.status != 'delivered' OR o.payment_status = 'unpaid')");
  }

  const whereSql = whereParts.length > 0 ? `WHERE ${whereParts.join(' AND ')}` : '';
  const total = (
    db
      .prepare(
        `SELECT COUNT(*) AS cnt
         FROM orders o
         JOIN companies c ON c.id = o.company_id
         LEFT JOIN users u ON u.id = o.assigned_employee_id
         ${whereSql}`
      )
      .get(...params) as { cnt: number }
  ).cnt;

  const pagination = buildPaginationMeta(page, pageSize, total);
  const offset = (pagination.page - 1) * pagination.pageSize;

  const pageOrders = db
    .prepare(
      `SELECT o.*, c.name AS company_name, c.company_type, c.wilaya_code, c.address AS company_address,
              c.phone AS company_phone, c.email AS company_email, c.manager_name AS company_manager,
              c.nis_number, c.admin_internal_notes AS company_admin_notes,
              u.full_name AS assigned_employee_name, u.username AS assigned_employee_username
       FROM orders o
       JOIN companies c ON c.id = o.company_id
       LEFT JOIN users u ON u.id = o.assigned_employee_id
       ${whereSql}
       ORDER BY
         CASE WHEN o.status = 'delivered' THEN 1 ELSE 0 END ASC,
         CASE
           WHEN o.status = 'delivered' THEN (
             SELECT MAX(COALESCE(o2.delivered_at, o2.created_at))
             FROM orders o2
             WHERE o2.company_id = o.company_id
               AND o2.status = 'delivered'
               AND o2.deleted_at IS NULL
           )
           ELSE o.created_at
         END DESC,
         o.company_id ASC,
         COALESCE(o.delivered_at, o.created_at) DESC,
         o.created_at DESC
       LIMIT ? OFFSET ?`
    )
    .all(...params, pagination.pageSize, offset) as Array<{ id: string; [key: string]: unknown }>;

  res.json({
    orders: attachLogsToOrders(pageOrders),
    pagination,
    deliveredCount,
  });
});

adminRoutes.get('/orders/:id', (req, res) => {
  const row = db
    .prepare(
      `SELECT o.*, c.name AS company_name, c.company_type, c.wilaya_code, c.address AS company_address,
              c.phone AS company_phone, c.email AS company_email, c.manager_name AS company_manager,
              c.nis_number, c.admin_internal_notes AS company_admin_notes,
              u.full_name AS assigned_employee_name, u.username AS assigned_employee_username
       FROM orders o
       JOIN companies c ON c.id = o.company_id
       LEFT JOIN users u ON u.id = o.assigned_employee_id
       WHERE o.id = ? AND o.deleted_at IS NULL`
    )
    .get(req.params.id) as { id: string; [key: string]: unknown } | undefined;

  if (!row) {
    res.status(404).json({ error: 'ORDER_NOT_FOUND' });
    return;
  }

  const [enriched] = attachLogsToOrders([row]);
  res.json({ order: enriched });
});

adminRoutes.post('/orders', (req, res) => {
  const { companyId, approximateCount, nearestExpiryDate, assignedEmployeeId, notes } = req.body as {
    companyId?: unknown;
    approximateCount?: unknown;
    nearestExpiryDate?: unknown;
    assignedEmployeeId?: unknown;
    notes?: unknown;
  };

  if (typeof companyId !== 'string' || !companyId.trim() || companyId.length > 128) {
    res.status(400).json({ error: 'COMPANY_REQUIRED' });
    return;
  }

  const count = parseBoundedPositiveInt(approximateCount, 1, 100_000);
  if (count === null) {
    res.status(400).json({ error: 'INVALID_COUNT' });
    return;
  }

  let safeExpiryDate: string | null = null;
  if (nearestExpiryDate !== undefined && nearestExpiryDate !== null && nearestExpiryDate !== '') {
    if (typeof nearestExpiryDate !== 'string' || !isValidIsoDateString(nearestExpiryDate)) {
      res.status(400).json({ error: 'INVALID_EXPIRY_DATE' });
      return;
    }
    safeExpiryDate = nearestExpiryDate.trim();
  }

  const safeNotes = sanitizeOptionalString(notes, 500);
  if (safeNotes === undefined) {
    res.status(400).json({ error: 'INVALID_NOTES' });
    return;
  }

  const safeAssignedEmployeeId =
    typeof assignedEmployeeId === 'string' && assignedEmployeeId.trim()
      ? assignedEmployeeId.trim()
      : null;

  const orderId = crypto.randomUUID();
  const serialNumber = generateUniqueOrderSerial();
  const { date, time, iso } = getTimestampParts();

  type CreateOrderTxResult =
    | { kind: 'not_found' }
    | { kind: 'invalid_employee' }
    | { kind: 'active_conflict'; serialNumber: string }
    | { kind: 'ok'; publicUnpaidWarning: boolean };

  let txResult: CreateOrderTxResult;

  try {
    txResult = db.transaction((): CreateOrderTxResult => {
      const company = db
        .prepare('SELECT id, name, company_type, approval_status FROM companies WHERE id = ? AND deleted_at IS NULL')
        .get(companyId) as
        | { id: string; name: string; company_type: 'public' | 'private'; approval_status: string }
        | undefined;

      if (!company || company.approval_status !== 'approved') {
        return { kind: 'not_found' };
      }

      if (safeAssignedEmployeeId) {
        const emp = db
          .prepare(`SELECT id FROM users WHERE id = ? AND role = 'employee' AND deleted_at IS NULL AND is_active = 1`)
          .get(safeAssignedEmployeeId);
        if (!emp) {
          return { kind: 'invalid_employee' };
        }
      }

      const activeOrder = db
        .prepare(
          `SELECT id, serial_number FROM orders WHERE company_id = ? AND status != 'delivered' AND deleted_at IS NULL AND is_disabled = 0 LIMIT 1`
        )
        .get(companyId) as { id: string; serial_number: string } | undefined;

      if (activeOrder) {
        return { kind: 'active_conflict', serialNumber: activeOrder.serial_number };
      }

      const unpaidCount = (
        db
          .prepare(
            `SELECT COUNT(*) AS cnt FROM orders WHERE company_id = ? AND payment_status = 'unpaid' AND deleted_at IS NULL`
          )
          .get(companyId) as { cnt: number }
      ).cnt;
      const publicUnpaidWarning = company.company_type === 'public' && unpaidCount > 0;

      db.prepare(
        `INSERT INTO orders (
           id, serial_number, company_id, assigned_employee_id, approximate_count, nearest_expiry_date,
           status, payment_status, created_by_role, notes, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, 'awaiting_confirmation', 'unpaid', 'admin', ?, ?, ?)`
      ).run(
        orderId,
        serialNumber,
        companyId,
        safeAssignedEmployeeId,
        count,
        safeExpiryDate,
        safeNotes,
        iso,
        iso
      );

      db.prepare(
        `INSERT INTO order_status_logs (
           id, order_id, changed_by_user_id, changed_by_name, changed_by_role,
           previous_status, new_status, is_undo, note, changed_at_date, changed_at_time, created_at
         ) VALUES (?, ?, ?, ?, 'admin', NULL, 'awaiting_confirmation', 0, ?, ?, ?, ?)`
      ).run(
        crypto.randomUUID(),
        orderId,
        req.user!.id,
        req.user!.full_name,
        'إنشاء طلب صيانة من الإدارة',
        date,
        time,
        iso
      );

      return { kind: 'ok', publicUnpaidWarning };
    })();
  } catch (err) {
    if (err instanceof Error && /UNIQUE constraint failed/i.test(err.message)) {
      res.status(409).json({
        error: 'ACTIVE_ORDER_EXISTS',
        messageAr: 'يوجد طلب قيد المعالجة حالياً لهذه المؤسسة.',
        messageFr: 'Une commande est déjà en cours pour cet établissement.',
      });
      return;
    }
    throw err;
  }

  if (txResult.kind === 'not_found') {
    res.status(404).json({ error: 'COMPANY_NOT_FOUND' });
    return;
  }
  if (txResult.kind === 'invalid_employee') {
    res.status(400).json({ error: 'INVALID_EMPLOYEE' });
    return;
  }
  if (txResult.kind === 'active_conflict') {
    res.status(409).json({
      error: 'ACTIVE_ORDER_EXISTS',
      messageAr: `يوجد طلب قيد المعالجة حالياً لهذه المؤسسة (${txResult.serialNumber}).`,
      messageFr: `Une commande est déjà en cours pour cet établissement (${txResult.serialNumber}).`,
    });
    return;
  }

  invalidateAdminCache(['overview']);
  broadcastToAdmins('order:created', { orderId, companyId, serialNumber });
  broadcastToCompany(companyId, 'order:created', { orderId, serialNumber });
  if (safeAssignedEmployeeId) {
    broadcastToEmployee(safeAssignedEmployeeId, 'order:assigned', { orderId, serialNumber });
  }

  res.status(201).json({
    ok: true,
    orderId,
    serialNumber,
    publicUnpaidWarning: txResult.publicUnpaidWarning,
  });
});

adminRoutes.patch('/orders/:id/assign', (req, res) => {
  const { assignedEmployeeId, truckNumber } = req.body as {
    assignedEmployeeId?: string | null;
    truckNumber?: string | null;
  };

  let normalizedTruck: string | null | undefined = undefined;
  if (truckNumber !== undefined) {
    if (truckNumber === null || truckNumber === '') {
      normalizedTruck = null;
    } else if (typeof truckNumber === 'string' && truckNumber.trim().length > 0 && truckNumber.trim().length <= 16) {
      normalizedTruck = truckNumber.trim();
    } else {
      res.status(400).json({ error: 'INVALID_TRUCK' });
      return;
    }
  }

  type AssignTxResult =
    | { kind: 'not_found' }
    | { kind: 'disabled' }
    | { kind: 'locked' }
    | { kind: 'invalid_employee' }
    | { kind: 'invalid_truck' }
    | {
        kind: 'ok';
        snapshot: {
          id: string;
          serial_number: string;
          assigned_employee_id: string | null;
        };
      };

  const txResult = db.transaction((): AssignTxResult => {
    const order = db
      .prepare('SELECT id, serial_number, status, is_disabled, assigned_employee_id, truck_number FROM orders WHERE id = ? AND deleted_at IS NULL')
      .get(req.params.id) as
      | {
          id: string;
          serial_number: string;
          status: string;
          is_disabled: number;
          assigned_employee_id: string | null;
          truck_number: string | null;
        }
      | undefined;

    if (!order) {
      return { kind: 'not_found' };
    }

    if (order.is_disabled === 1) {
      return { kind: 'disabled' };
    }

    if (ASSIGNMENT_LOCKED_STATUSES.includes(order.status)) {
      return { kind: 'locked' };
    }

    let nextEmployeeName: string | null = null;
    if (assignedEmployeeId) {
      const emp = db
        .prepare(`SELECT id, full_name FROM users WHERE id = ? AND role = 'employee' AND deleted_at IS NULL AND is_active = 1`)
        .get(assignedEmployeeId) as { id: string; full_name: string } | undefined;
      if (!emp) {
        return { kind: 'invalid_employee' };
      }
      nextEmployeeName = emp.full_name;
    }

    if (normalizedTruck !== undefined && normalizedTruck !== null) {
      const truckRow = db
        .prepare('SELECT id FROM trucks WHERE truck_number = ?')
        .get(normalizedTruck);
      if (!truckRow) {
        return { kind: 'invalid_truck' };
      }
    }

    const nextEmployeeId =
      assignedEmployeeId === undefined ? order.assigned_employee_id : assignedEmployeeId;
    const nextTruckNumber = normalizedTruck === undefined ? order.truck_number : normalizedTruck;
    const { date, time, iso } = getTimestampParts();

    const updated = db
      .prepare(
        `UPDATE orders
         SET assigned_employee_id = ?, truck_number = ?, updated_at = ?
         WHERE id = ? AND is_disabled = 0 AND status NOT IN ('in_maintenance', 'maintenance_completed', 'delivered')`
      )
      .run(nextEmployeeId, nextTruckNumber, iso, order.id);

    if (Number(updated.changes ?? 0) === 0) {
      return { kind: 'locked' };
    }

    const parts: string[] = [];
    if (assignedEmployeeId !== undefined && assignedEmployeeId !== order.assigned_employee_id) {
      parts.push(nextEmployeeName ? `تعيين العامل: ${nextEmployeeName}` : 'إزالة العامل المكلف');
    }
    if (normalizedTruck !== undefined && normalizedTruck !== order.truck_number) {
      parts.push(nextTruckNumber ? `تعيين الشاحنة رقم ${nextTruckNumber}` : 'إزالة رقم الشاحنة');
    }
    if (parts.length > 0) {
      db.prepare(
        `INSERT INTO order_status_logs (
           id, order_id, changed_by_user_id, changed_by_name, changed_by_role,
           previous_status, new_status, is_undo, note, changed_at_date, changed_at_time, created_at
         ) VALUES (?, ?, ?, ?, 'admin', ?, ?, 0, ?, ?, ?, ?)`
      ).run(
        crypto.randomUUID(),
        order.id,
        req.user!.id,
        req.user!.full_name,
        order.status,
        order.status,
        parts.join(' · '),
        date,
        time,
        iso
      );
    }

    return {
      kind: 'ok',
      snapshot: {
        id: order.id,
        serial_number: order.serial_number,
        assigned_employee_id: order.assigned_employee_id,
      },
    };
  })();

  if (txResult.kind === 'not_found') {
    res.status(404).json({ error: 'ORDER_NOT_FOUND' });
    return;
  }
  if (txResult.kind === 'disabled') {
    res.status(409).json({
      error: 'ORDER_DISABLED',
      messageAr: 'هذا الطلب معطّل حالياً ولا يمكن تعديله قبل إعادة تفعيله.',
      messageFr: 'Cette commande est désactivée. Réactivez-la avant toute modification.',
    });
    return;
  }
  if (txResult.kind === 'locked') {
    res.status(409).json({
      error: 'ASSIGNMENT_LOCKED_IN_MAINTENANCE',
      messageAr: 'لا يمكن تغيير رقم الشاحنة أو العامل المكلف بعد الوصول إلى حالة «تتم الصيانة».',
      messageFr:
        'Impossible de modifier le numéro de camion ou l’employé assigné une fois le statut « En maintenance » atteint.',
    });
    return;
  }
  if (txResult.kind === 'invalid_employee') {
    res.status(400).json({ error: 'INVALID_EMPLOYEE' });
    return;
  }
  if (txResult.kind === 'invalid_truck') {
    res.status(400).json({
      error: 'INVALID_TRUCK',
      messageAr: 'الشاحنة المختارة غير موجودة في قائمة الشاحنات.',
      messageFr: 'Le camion sélectionné n’existe pas dans la liste des camions.',
    });
    return;
  }

  const { snapshot } = txResult;

  if (
    snapshot.assigned_employee_id &&
    assignedEmployeeId !== undefined &&
    snapshot.assigned_employee_id !== assignedEmployeeId
  ) {
    broadcastToEmployee(snapshot.assigned_employee_id, 'order:updated', {
      orderId: snapshot.id,
    });
  }

  if (assignedEmployeeId && assignedEmployeeId !== snapshot.assigned_employee_id) {
    broadcastToEmployee(assignedEmployeeId, 'order:assigned', {
      orderId: snapshot.id,
      serialNumber: snapshot.serial_number,
    });
  } else if (assignedEmployeeId && assignedEmployeeId === snapshot.assigned_employee_id) {
    broadcastToEmployee(assignedEmployeeId, 'order:updated', {
      orderId: snapshot.id,
    });
  }
  broadcastToAdmins('order:updated', { orderId: snapshot.id });

  res.json({ ok: true });
});

adminRoutes.patch('/orders/:id/status', (req, res) => {
  const { newStatus, actualCount, truckNumber, isUndo, note } = req.body as {
    newStatus?: unknown;
    actualCount?: unknown;
    truckNumber?: string | null;
    isUndo?: unknown;
    note?: unknown;
  };

  if (typeof newStatus !== 'string' || !ALL_STATUSES.includes(newStatus as OrderStatus)) {
    res.status(400).json({ error: 'INVALID_STATUS' });
    return;
  }

  const safeNote = sanitizeOptionalString(note, 500);
  if (safeNote === undefined) {
    res.status(400).json({ error: 'INVALID_NOTE' });
    return;
  }

  let errorResult: { status: number; body: Record<string, unknown> } | null = null;
  let companyId: string | null = null;
  let assignedEmployeeId: string | null = null;
  let orderId = '';

  try {
    db.transaction(() => {
    const order = db.prepare('SELECT * FROM orders WHERE id = ? AND deleted_at IS NULL').get(req.params.id) as
      | {
          id: string;
          company_id: string;
          assigned_employee_id: string | null;
          status: string;
          is_disabled: number;
          actual_count: number | null;
          truck_number: string | null;
          payment_status: 'unpaid' | 'paid';
        }
      | undefined;

    if (!order) {
      errorResult = { status: 404, body: { error: 'ORDER_NOT_FOUND' } };
      return;
    }

    if (order.is_disabled === 1) {
      errorResult = {
        status: 409,
        body: {
          error: 'ORDER_DISABLED',
          messageAr: 'هذا الطلب معطّل حالياً. يرجى إعادة تفعيله أولاً قبل تغيير حالته.',
          messageFr: 'Cette commande est désactivée. Veuillez la réactiver avant de modifier son statut.',
        },
      };
      return;
    }

    if (order.status === newStatus) {
      errorResult = { status: 400, body: { error: 'SAME_STATUS' } };
      return;
    }

    const currentIdx = ALL_STATUSES.indexOf(order.status as OrderStatus);
    const targetIdx = ALL_STATUSES.indexOf(newStatus as OrderStatus);
    const movingBackward = targetIdx < currentIdx;

    // Enforce strict step-by-step progression BOTH forward (+1) and backward (-1)
    if (!movingBackward && targetIdx !== currentIdx + 1) {
      errorResult = {
        status: 400,
        body: {
          error: 'ORDER_SEQUENCE_REQUIRED',
          messageAr: 'يجب الالتزام بترتيب حالات التتبع الست خطوة بخطوة.',
          messageFr: 'Veuillez respecter l’ordre séquentiel des 6 étapes de suivi.',
        },
      };
      return;
    }

    if (movingBackward && targetIdx !== currentIdx - 1) {
      errorResult = {
        status: 400,
        body: {
          error: 'ORDER_SEQUENCE_REQUIRED',
          messageAr: 'يجب التراجع مرحلة واحدة في كل مرة حفاظاً على تسلسل وسجل العملية.',
          messageFr: 'Le retour arrière doit s’effectuer une seule étape à la fois.',
        },
      };
      return;
    }

    // Never allow rolling back a delivered order that is already paid until payment is explicitly reverted
    if (movingBackward && order.status === 'delivered' && order.payment_status === 'paid') {
      errorResult = {
        status: 409,
        body: {
          error: 'ORDER_PAID_LOCKED',
          messageAr: 'لا يمكن التراجع عن تسليم طلب مدفوع. يرجى إلغاء الدفع أولاً مع ذكر السبب.',
          messageFr: 'Impossible d’annuler la livraison d’une commande payée. Annulez d’abord le paiement avec un motif.',
        },
      };
      return;
    }

    let resolvedActualCount = order.actual_count;
    if (newStatus === 'collected' && !movingBackward) {
      if (actualCount !== undefined && actualCount !== null) {
        const parsed = parseBoundedPositiveInt(actualCount, 1, 100_000);
        if (parsed === null) {
          errorResult = {
            status: 400,
            body: {
              error: 'INVALID_ACTUAL_COUNT',
              messageAr: 'يرجى إدخال العدد الحقيقي الصحيح للقارورات (بين 1 و 100000).',
              messageFr: 'Veuillez saisir la quantité réelle valide (entre 1 et 100000).',
            },
          };
          return;
        }
        if (
          order.payment_status === 'paid' &&
          order.actual_count !== null &&
          parsed !== order.actual_count
        ) {
          errorResult = {
            status: 409,
            body: {
              error: 'ACTUAL_COUNT_LOCKED_PAID',
              messageAr: 'لا يمكن تعديل العدد الحقيقي للقارورات بعد تأكيد الدفع.',
              messageFr: 'Impossible de modifier la quantité réelle après confirmation du paiement.',
            },
          };
          return;
        }
        resolvedActualCount = parsed;
      } else {
        errorResult = {
          status: 400,
          body: {
            error: 'ACTUAL_COUNT_REQUIRED',
            messageAr: 'يرجى إدخال وتأكيد العدد الحقيقي للقارورات عند الانتقال إلى «تم الجمع».',
            messageFr: 'La quantité réelle doit être confirmée pour passer à « Collecté ».',
          },
        };
        return;
      }
    }

    let resolvedTruck = order.truck_number;
    if (
      !ASSIGNMENT_LOCKED_STATUSES.includes(order.status) &&
      typeof truckNumber === 'string' &&
      truckNumber.trim().length > 0
    ) {
      const candidate = truckNumber.trim();
      const exists = db.prepare('SELECT id FROM trucks WHERE truck_number = ?').get(candidate);
      if (exists) {
        resolvedTruck = candidate;
      }
    }

    const { date, time, iso } = getTimestampParts();
    const undoingDelivered = movingBackward && order.status === 'delivered';
    let deliveredAt: string | null = null;
    let periodicDueDate: string | null = null;
    let periodicAlertDate: string | null = null;

    if (newStatus === 'delivered') {
      deliveredAt = date;
      const dates = calculatePeriodicDates(date);
      periodicDueDate = dates.periodicDueDate;
      periodicAlertDate = dates.periodicAlertDate;
    }

    const updated = db
      .prepare(
        `UPDATE orders
         SET status = ?,
             actual_count = ?,
             truck_number = ?,
             delivered_at = CASE WHEN ? = 'delivered' THEN ? WHEN ? = 1 THEN NULL ELSE delivered_at END,
             periodic_due_date = CASE WHEN ? = 'delivered' THEN ? WHEN ? = 1 THEN NULL ELSE periodic_due_date END,
             periodic_alert_date = CASE WHEN ? = 'delivered' THEN ? WHEN ? = 1 THEN NULL ELSE periodic_alert_date END,
             updated_at = ?
         WHERE id = ? AND status = ? AND is_disabled = 0`
      )
      .run(
        newStatus,
        resolvedActualCount,
        resolvedTruck,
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

    if (Number(updated.changes ?? 0) === 0) {
      errorResult = {
        status: 409,
        body: {
          error: 'CONCURRENT_STATUS_CONFLICT',
          messageAr: 'تم تحديث حالة هذا الطلب من جلسة أخرى للتو. يرجى التحديث.',
          messageFr: 'Ce statut vient d’être modifié depuis une autre session.',
        },
      };
      return;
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
       ) VALUES (?, ?, ?, ?, 'admin', ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      crypto.randomUUID(),
      order.id,
      req.user!.id,
      req.user!.full_name,
      order.status,
      newStatus,
      movingBackward || Boolean(isUndo) ? 1 : 0,
      safeNote || (undoingDelivered ? 'تراجع عن التسليم ومسح تاريخ التسليم والموعد الدوري' : null),
      date,
      time,
      iso
    );

    orderId = order.id;
    companyId = order.company_id;
    assignedEmployeeId = order.assigned_employee_id;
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

  if (errorResult) {
    const err = errorResult as { status: number; body: Record<string, unknown> };
    res.status(err.status).json(err.body);
    return;
  }

  invalidateAdminCache(['overview']);
  broadcastToAdmins('order:updated', { orderId, status: newStatus });
  if (companyId) {
    broadcastToCompany(companyId, 'order:updated', { orderId, status: newStatus });
  }
  if (assignedEmployeeId) {
    broadcastToEmployee(assignedEmployeeId, 'order:updated', { orderId, status: newStatus });
  }

  res.json({ ok: true, status: newStatus });
});

// Edit confirmed actual_count by Admin until payment is confirmed
adminRoutes.patch('/orders/:id/actual-count', (req, res) => {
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

  let errorResult: { status: number; body: Record<string, unknown> } | null = null;
  let companyId: string | null = null;
  let assignedEmployeeId: string | null = null;
  let orderId = '';

  db.transaction(() => {
    const order = db
      .prepare(
        'SELECT id, company_id, assigned_employee_id, status, is_disabled, actual_count, payment_status FROM orders WHERE id = ? AND deleted_at IS NULL'
      )
      .get(req.params.id) as
      | {
          id: string;
          company_id: string;
          assigned_employee_id: string | null;
          status: string;
          is_disabled: number;
          actual_count: number | null;
          payment_status: 'unpaid' | 'paid';
        }
      | undefined;

    if (!order) {
      errorResult = { status: 404, body: { error: 'ORDER_NOT_FOUND' } };
      return;
    }

    if (order.is_disabled === 1) {
      errorResult = {
        status: 409,
        body: {
          error: 'ORDER_DISABLED',
          messageAr: 'هذا الطلب معطّل حالياً ولا يمكن تعديل العدد الحقيقي له.',
          messageFr: 'Cette commande est désactivée.',
        },
      };
      return;
    }

    if (order.actual_count === null) {
      errorResult = {
        status: 400,
        body: {
          error: 'ACTUAL_COUNT_NOT_CONFIRMED_YET',
          messageAr: 'يُؤكد العدد الحقيقي أولاً عند مرحلة «تم الجمع»، ثم يمكن تعديله إلى غاية تأكيد الدفع.',
          messageFr: 'La quantité réelle doit d’abord être confirmée à l’étape « Collecté ».',
        },
      };
      return;
    }

    if (order.payment_status === 'paid') {
      errorResult = {
        status: 409,
        body: {
          error: 'ACTUAL_COUNT_LOCKED_PAID',
          messageAr: 'لا يمكن تعديل العدد الحقيقي للقارورات بعد تأكيد الدفع.',
          messageFr: 'Impossible de modifier la quantité réelle après confirmation du paiement.',
        },
      };
      return;
    }

    const { date, time, iso } = getTimestampParts();
    const updated = db
      .prepare(`UPDATE orders SET actual_count = ?, updated_at = ? WHERE id = ? AND payment_status = 'unpaid' AND is_disabled = 0`)
      .run(parsed, iso, order.id);

    if (Number(updated.changes ?? 0) === 0) {
      errorResult = {
        status: 409,
        body: {
          error: 'ACTUAL_COUNT_LOCKED_PAID',
          messageAr: 'لا يمكن تعديل العدد الحقيقي للقارورات بعد تأكيد الدفع.',
          messageFr: 'Impossible de modifier la quantité réelle après confirmation du paiement.',
        },
      };
      return;
    }

    if (parsed !== order.actual_count) {
      db.prepare(
        `INSERT INTO order_status_logs (
           id, order_id, changed_by_user_id, changed_by_name, changed_by_role,
           previous_status, new_status, is_undo, note, changed_at_date, changed_at_time, created_at
         ) VALUES (?, ?, ?, ?, 'admin', ?, ?, 0, ?, ?, ?, ?)`
      ).run(
        crypto.randomUUID(),
        order.id,
        req.user!.id,
        req.user!.full_name,
        order.status,
        order.status,
        `تعديل العدد الحقيقي: ${order.actual_count} ← ${parsed} قارورة`,
        date,
        time,
        iso
      );
    }

    orderId = order.id;
    companyId = order.company_id;
    assignedEmployeeId = order.assigned_employee_id;
  })();

  if (errorResult) {
    const err = errorResult as { status: number; body: Record<string, unknown> };
    res.status(err.status).json(err.body);
    return;
  }

  broadcastToAdmins('order:updated', { orderId, actualCount: parsed });
  if (companyId) {
    broadcastToCompany(companyId, 'order:updated', { orderId, actualCount: parsed });
  }
  if (assignedEmployeeId) {
    broadcastToEmployee(assignedEmployeeId, 'order:updated', { orderId, actualCount: parsed });
  }

  res.json({ ok: true, actualCount: parsed });
});

// Financial & Payment Control (Admin only, full payment only, strictly sequenced & audited)
adminRoutes.patch('/orders/:id/payment', (req, res) => {
  const { amountDzd, confirmPaid, revertPaid, reason } = req.body as {
    amountDzd?: unknown;
    confirmPaid?: unknown;
    revertPaid?: unknown;
    reason?: unknown;
  };

  const shouldRevertPaid = revertPaid === true;
  const shouldConfirmPaid = !shouldRevertPaid && confirmPaid === true;

  let parsedAmount: number | null = null;
  if (!shouldRevertPaid && amountDzd !== undefined && amountDzd !== null && amountDzd !== '') {
    parsedAmount = parseBoundedPositiveAmount(amountDzd, 1_000_000_000);
    if (parsedAmount === null) {
      res.status(400).json({
        error: 'INVALID_AMOUNT',
        messageAr: 'يرجى إدخال قيمة فاتورة صحيحة أكبر من الصفر.',
        messageFr: 'Veuillez saisir un montant valide supérieur à zéro.',
      });
      return;
    }
  }

  const safeReason = sanitizeOptionalString(reason, 300);
  if (safeReason === undefined) {
    res.status(400).json({ error: 'INVALID_REASON' });
    return;
  }
  if (shouldRevertPaid && (!safeReason || safeReason.trim().length < 3)) {
    res.status(400).json({
      error: 'REVERT_REASON_REQUIRED',
      messageAr: 'يرجى ذكر سبب واضح لإلغاء تأكيد الدفع (3 أحرف على الأقل).',
      messageFr: 'Veuillez indiquer un motif clair pour annuler la confirmation du paiement.',
    });
    return;
  }

  let errorResult: { status: number; body: Record<string, unknown> } | null = null;
  let companyId = '';
  let assignedEmployeeId: string | null = null;
  let nextPaymentStatus: 'paid' | 'unpaid' = 'unpaid';
  let nextAmount: number | null = null;
  let orderId = '';

  db.transaction(() => {
    const order = db.prepare('SELECT * FROM orders WHERE id = ? AND deleted_at IS NULL').get(req.params.id) as
      | {
          id: string;
          company_id: string;
          assigned_employee_id: string | null;
          status: string;
          is_disabled: number;
          actual_count: number | null;
          amount_dzd: number | null;
          payment_status: 'unpaid' | 'paid';
        }
      | undefined;

    if (!order) {
      errorResult = { status: 404, body: { error: 'ORDER_NOT_FOUND' } };
      return;
    }

    if (order.is_disabled === 1) {
      errorResult = {
        status: 409,
        body: {
          error: 'ORDER_DISABLED',
          messageAr: 'هذا الطلب معطّل حالياً ولا يمكن تنفيذ عمليات مالية عليه.',
          messageFr: 'Cette commande est désactivée : aucune opération financière n’est autorisée.',
        },
      };
      return;
    }

    const { date, time, iso } = getTimestampParts();

    if (shouldRevertPaid) {
      if (order.payment_status !== 'paid') {
        errorResult = {
          status: 409,
          body: {
            error: 'ORDER_NOT_PAID',
            messageAr: 'هذا الطلب غير مدفوع أصلاً.',
            messageFr: 'Cette commande n’est pas marquée comme payée.',
          },
        };
        return;
      }

      db.prepare(
        `UPDATE orders
         SET payment_status = 'unpaid',
             payment_confirmed_at = NULL,
             updated_at = ?
         WHERE id = ?`
      ).run(iso, order.id);

      db.prepare(
        `INSERT INTO order_status_logs (
           id, order_id, changed_by_user_id, changed_by_name, changed_by_role,
           previous_status, new_status, is_undo, note, changed_at_date, changed_at_time, created_at
         ) VALUES (?, ?, ?, ?, 'admin', ?, ?, 1, ?, ?, ?, ?)`
      ).run(
        crypto.randomUUID(),
        order.id,
        req.user!.id,
        req.user!.full_name,
        order.status,
        order.status,
        `إلغاء تأكيد الدفع الكامل (${(order.amount_dzd ?? 0).toLocaleString()} دج) — السبب: ${safeReason}`,
        date,
        time,
        iso
      );

      orderId = order.id;
      companyId = order.company_id;
      assignedEmployeeId = order.assigned_employee_id;
      nextPaymentStatus = 'unpaid';
      nextAmount = order.amount_dzd;
      return;
    }

    // Lock invoice amount once paid
    if (order.payment_status === 'paid') {
      errorResult = {
        status: 409,
        body: {
          error: 'PAYMENT_LOCKED_PAID',
          messageAr: 'الفاتورة مقفلة بعد تأكيد الدفع الكامل. لتصحيح المبلغ يرجى إلغاء تأكيد الدفع أولاً مع ذكر السبب.',
          messageFr: 'Facture verrouillée après paiement. Annulez d’abord le paiement avec un motif pour corriger le montant.',
        },
      };
      return;
    }

    // Amount can only be saved once extinguishers are collected (actual count known)
    if (order.status === 'awaiting_confirmation' || order.status === 'awaiting_collection') {
      errorResult = {
        status: 409,
        body: {
          error: 'COLLECTION_REQUIRED_FOR_AMOUNT',
          messageAr: 'يُتاح تسجيل قيمة الفاتورة بعد مرحلة «تم الجمع» وتحديد العدد الحقيقي للقارورات.',
          messageFr: 'Le montant peut être saisi après l’étape « Collecté » (quantité réelle connue).',
        },
      };
      return;
    }

    // Full payment confirmation requires delivery completion
    if (shouldConfirmPaid && order.status !== 'delivered') {
      errorResult = {
        status: 409,
        body: {
          error: 'DELIVERY_REQUIRED_BEFORE_PAYMENT',
          messageAr: 'لا يمكن تأكيد الدفع الكامل قبل تسليم القارورات (مرحلة «تم التسليم»).',
          messageFr: 'Le paiement complet ne peut être confirmé qu’après livraison (« Livré »).',
        },
      };
      return;
    }

    // Strict Invoice Gate: Official invoice MUST be sent before payment confirmation
    if (shouldConfirmPaid) {
      const sentInvoice = db
        .prepare(
          `SELECT id, invoice_number, status, total_ttc_centimes
           FROM invoices
           WHERE order_id = ?
           LIMIT 1`
        )
        .get(order.id) as
        | {
            id: string;
            invoice_number: string;
            status: 'draft' | 'sent';
            total_ttc_centimes: number;
          }
        | undefined;

      if (!sentInvoice || sentInvoice.status !== 'sent') {
        errorResult = {
          status: 409,
          body: {
            error: 'INVOICE_NOT_SENT',
            messageAr: 'لا يمكن تأكيد الدفع قبل إنشاء الفاتورة الرسمية وإرسالها للمؤسسة.',
            messageFr: 'Impossible de confirmer le paiement avant l’envoi de la facture officielle.',
          },
        };
        return;
      }

      const invoiceTotalDzd = Math.round(Number(sentInvoice.total_ttc_centimes || 0)) / 100;
      if (!Number.isFinite(invoiceTotalDzd) || invoiceTotalDzd <= 0) {
        errorResult = {
          status: 400,
          body: {
            error: 'INVALID_INVOICE_AMOUNT',
            messageAr: 'مبلغ الفاتورة المرسلة غير صالح لتأكيد الدفع.',
            messageFr: 'Le montant total de la facture envoyée est invalide.',
          },
        };
        return;
      }

      nextAmount = invoiceTotalDzd;
    } else {
      nextAmount = parsedAmount !== null ? parsedAmount : order.amount_dzd;
    }

    nextPaymentStatus = shouldConfirmPaid ? 'paid' : order.payment_status;
    const confirmedAt = shouldConfirmPaid ? iso : null;

    db.prepare(
      `UPDATE orders
       SET amount_dzd = ?,
           payment_status = ?,
           payment_confirmed_at = COALESCE(?, payment_confirmed_at),
           updated_at = ?
       WHERE id = ? AND is_disabled = 0`
    ).run(nextAmount, nextPaymentStatus, confirmedAt, iso, order.id);

    const logNote = shouldConfirmPaid
      ? `تأكيد الدفع الكامل: ${(nextAmount ?? 0).toLocaleString()} دج`
      : nextAmount !== order.amount_dzd
      ? `تحديث قيمة الفاتورة: ${order.amount_dzd ? `${order.amount_dzd.toLocaleString()} ← ` : ''}${(nextAmount ?? 0).toLocaleString()} دج`
      : null;

    if (logNote) {
      db.prepare(
        `INSERT INTO order_status_logs (
           id, order_id, changed_by_user_id, changed_by_name, changed_by_role,
           previous_status, new_status, is_undo, note, changed_at_date, changed_at_time, created_at
         ) VALUES (?, ?, ?, ?, 'admin', ?, ?, 0, ?, ?, ?, ?)`
      ).run(
        crypto.randomUUID(),
        order.id,
        req.user!.id,
        req.user!.full_name,
        order.status,
        order.status,
        logNote,
        date,
        time,
        iso
      );
    }

    orderId = order.id;
    companyId = order.company_id;
    assignedEmployeeId = order.assigned_employee_id;
  })();

  if (errorResult) {
    const err = errorResult as { status: number; body: Record<string, unknown> };
    res.status(err.status).json(err.body);
    return;
  }

  invalidateAdminCache(['overview', 'options:']);
  broadcastToAdmins('order:payment_updated', {
    orderId,
    paymentStatus: nextPaymentStatus,
    amountDzd: nextAmount,
  });
  broadcastToCompany(companyId, 'order:payment_updated', {
    orderId,
    paymentStatus: nextPaymentStatus,
    amountDzd: nextAmount,
  });
  if ((shouldConfirmPaid || shouldRevertPaid) && assignedEmployeeId) {
    broadcastToEmployee(assignedEmployeeId, 'order:updated', { orderId });
  }

  res.json({ ok: true, paymentStatus: nextPaymentStatus, amountDzd: nextAmount });
});

// Notifications & 6-Month Periodic Order Generation & 3-Day Overdue Payment Checks
adminRoutes.get('/notifications', (_req, res) => {
  checkPeriodicMaintenanceDue();
  checkOverduePrivatePayments();
  const rawNotifications = db
    .prepare(
      `SELECT n.*,
              COALESCE(o.actual_count, o.approximate_count) AS source_actual_count,
              COALESCE(o.payment_status, co.payment_status) AS source_payment_status,
              COALESCE(o.amount_dzd, co.total_amount_dzd) AS source_amount_dzd,
              EXISTS (
                SELECT 1 FROM payment_reminder_dispatches pr
                WHERE pr.order_id = n.order_id
                  AND pr.status NOT LIKE 'FAILED%'
              ) AS reminder_already_sent,
              COALESCE(
                NULLIF(TRIM(o.periodic_due_date), ''),
                (
                  SELECT po.periodic_due_date
                  FROM orders po
                  WHERE po.company_id = n.company_id
                    AND po.deleted_at IS NULL
                    AND po.is_disabled = 0
                    AND po.status = 'delivered'
                    AND po.periodic_due_date IS NOT NULL
                    AND TRIM(po.periodic_due_date) != ''
                  ORDER BY COALESCE(po.delivered_at, po.updated_at, po.created_at) DESC
                  LIMIT 1
                )
              ) AS source_periodic_due_date,
              NULLIF(TRIM(o.delivered_at), '') AS source_delivered_at,
              NULLIF(TRIM(o.nearest_expiry_date), '') AS source_nearest_expiry_date
       FROM notifications n
       LEFT JOIN orders o ON o.id = n.order_id
       LEFT JOIN cylinder_orders co ON co.id = n.order_id
       ORDER BY n.created_at DESC
       LIMIT 60`
    )
    .all() as Array<{
    source_periodic_due_date: string | null;
    source_delivered_at: string | null;
    source_nearest_expiry_date: string | null;
    [key: string]: unknown;
  }>;

  const notifications = rawNotifications.map(
    ({ source_periodic_due_date, source_delivered_at, source_nearest_expiry_date, ...rest }) => ({
      ...rest,
      source_expiry_date: resolvePostMaintenanceExpiryDate({
        periodicDueDate: source_periodic_due_date,
        deliveredAt: source_delivered_at,
        fallbackNearestExpiry: source_nearest_expiry_date,
      }),
    })
  );
  const unreadCount = (
    db.prepare('SELECT COUNT(*) AS cnt FROM notifications WHERE is_read = 0').get() as { cnt: number }
  ).cnt;
  res.json({ notifications, unreadCount });
});

adminRoutes.post('/notifications/:id/read', (req, res) => {
  db.prepare('UPDATE notifications SET is_read = 1 WHERE id = ?').run(req.params.id);
  invalidateAdminCache(['overview']);
  res.json({ ok: true });
});

adminRoutes.post('/notifications/read-all', (_req, res) => {
  db.prepare('UPDATE notifications SET is_read = 1 WHERE is_read = 0').run();
  invalidateAdminCache(['overview']);
  res.json({ ok: true });
});

adminRoutes.post('/notifications/read-orders', (_req, res) => {
  db.prepare(
    `UPDATE notifications SET is_read = 1 WHERE type = 'maintenance_request' AND is_read = 0`
  ).run();
  invalidateAdminCache(['overview']);
  res.json({ ok: true });
});

adminRoutes.post('/notifications/:id/create-periodic-order', (req, res) => {
  const body = (req.body && typeof req.body === 'object' ? req.body : {}) as {
    approximateCount?: unknown;
    nearestExpiryDate?: unknown;
    assignedEmployeeId?: unknown;
  };

  let requestedCount: number | null = null;
  if (body.approximateCount !== undefined && body.approximateCount !== null && body.approximateCount !== '') {
    const parsed = parseBoundedPositiveInt(body.approximateCount, 1, 100000);
    if (parsed === null) {
      res.status(400).json({
        error: 'INVALID_COUNT',
        messageAr: 'يرجى إدخال عدد تقريبي صالح للقارورات (1 على الأقل).',
        messageFr: 'Veuillez saisir un nombre approximatif valide (au moins 1).',
      });
      return;
    }
    requestedCount = parsed;
  }

  let requestedExpiryDate: string | null | undefined = undefined;
  if (body.nearestExpiryDate !== undefined) {
    if (body.nearestExpiryDate === null || body.nearestExpiryDate === '') {
      requestedExpiryDate = null;
    } else if (typeof body.nearestExpiryDate === 'string' && isValidIsoDateString(body.nearestExpiryDate)) {
      requestedExpiryDate = body.nearestExpiryDate.trim();
    } else {
      res.status(400).json({
        error: 'INVALID_EXPIRY_DATE',
        messageAr: 'تاريخ انتهاء الصلاحية غير صالح.',
        messageFr: 'Date d’expiration invalide.',
      });
      return;
    }
  }

  const safeAssignedEmployeeId =
    typeof body.assignedEmployeeId === 'string' && body.assignedEmployeeId.trim()
      ? body.assignedEmployeeId.trim()
      : null;

  let errorResult: { status: number; body: Record<string, unknown> } | null = null;
  let newOrderId = '';
  let serialNumber = '';
  let targetCompanyId = '';

  try {
    db.transaction(() => {
      const notif = db.prepare('SELECT * FROM notifications WHERE id = ?').get(req.params.id) as
        | {
            id: string;
            type: string;
            company_id: string | null;
            order_id: string | null;
            metadata_json: string | null;
          }
        | undefined;

      if (!notif || notif.type !== 'periodic_due' || !notif.company_id || !notif.order_id) {
        errorResult = { status: 404, body: { error: 'NOTIFICATION_NOT_FOUND' } };
        return;
      }

      const sourceOrder = db
        .prepare(
          'SELECT id, actual_count, approximate_count, nearest_expiry_date, delivered_at, periodic_due_date, periodic_order_created FROM orders WHERE id = ?'
        )
        .get(notif.order_id) as
        | {
            id: string;
            actual_count: number | null;
            approximate_count: number;
            nearest_expiry_date: string | null;
            delivered_at: string | null;
            periodic_due_date: string | null;
            periodic_order_created: number;
          }
        | undefined;

      if (!sourceOrder) {
        errorResult = { status: 404, body: { error: 'SOURCE_ORDER_NOT_FOUND' } };
        return;
      }

      if (sourceOrder.periodic_order_created === 1) {
        errorResult = {
          status: 409,
          body: {
            error: 'ALREADY_CREATED',
            messageAr: 'تم فتح طلب الصيانة الدورية لهذا الموعد مسبقاً.',
            messageFr: 'La commande périodique a déjà été créée.',
          },
        };
        return;
      }

      if (safeAssignedEmployeeId) {
        const emp = db
          .prepare(`SELECT id FROM users WHERE id = ? AND role = 'employee' AND deleted_at IS NULL AND is_active = 1`)
          .get(safeAssignedEmployeeId);
        if (!emp) {
          errorResult = {
            status: 400,
            body: {
              error: 'INVALID_EMPLOYEE',
              messageAr: 'العامل المحدد غير متاح.',
              messageFr: 'Employé sélectionné indisponible.',
            },
          };
          return;
        }
      }

      const activeOrder = db
        .prepare(`SELECT id, serial_number FROM orders WHERE company_id = ? AND status != 'delivered' AND deleted_at IS NULL AND is_disabled = 0 LIMIT 1`)
        .get(notif.company_id) as { id: string; serial_number: string } | undefined;

      if (activeOrder) {
        errorResult = {
          status: 409,
          body: {
            error: 'ACTIVE_ORDER_EXISTS',
            messageAr: `يوجد طلب حالي مفتوح لهذه المؤسسة (${activeOrder.serial_number}).`,
            messageFr: `Une commande est déjà active pour cet établissement (${activeOrder.serial_number}).`,
          },
        };
        return;
      }

      newOrderId = crypto.randomUUID();
      serialNumber = generateUniqueOrderSerial();
      targetCompanyId = notif.company_id;
      const count = requestedCount ?? sourceOrder.actual_count ?? sourceOrder.approximate_count;
      const resolvedExpiryDate =
        requestedExpiryDate !== undefined
          ? requestedExpiryDate
          : resolvePostMaintenanceExpiryDate({
              periodicDueDate: sourceOrder.periodic_due_date,
              deliveredAt: sourceOrder.delivered_at,
              fallbackNearestExpiry: sourceOrder.nearest_expiry_date,
            });
      const { date, time, iso } = getTimestampParts();

      let updatedMeta: string | null = notif.metadata_json;
      if (notif.metadata_json) {
        try {
          const parsed = JSON.parse(notif.metadata_json);
          parsed.orderCreated = true;
          parsed.createdSerial = serialNumber;
          updatedMeta = JSON.stringify(parsed);
        } catch {
          // Keep original metadata
        }
      }

      db.prepare(
        `INSERT INTO orders (
           id, serial_number, company_id, assigned_employee_id, approximate_count, nearest_expiry_date,
           status, payment_status, created_by_role, notes, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, 'awaiting_confirmation', 'unpaid', 'admin', ?, ?, ?)`
      ).run(
        newOrderId,
        serialNumber,
        notif.company_id,
        safeAssignedEmployeeId,
        count,
        resolvedExpiryDate,
        'صيانة دورية تلقائية (كل 6 أشهر)',
        iso,
        iso
      );

      db.prepare(
        `INSERT INTO order_status_logs (
           id, order_id, changed_by_user_id, changed_by_name, changed_by_role,
           previous_status, new_status, is_undo, note, changed_at_date, changed_at_time, created_at
         ) VALUES (?, ?, ?, ?, 'admin', NULL, 'awaiting_confirmation', 0, ?, ?, ?, ?)`
      ).run(
        crypto.randomUUID(),
        newOrderId,
        req.user!.id,
        req.user!.full_name,
        'فتح طلب صيانة دورية من تنبيه الـ 6 أشهر',
        date,
        time,
        iso
      );

      db.prepare('UPDATE orders SET periodic_order_created = 1 WHERE id = ?').run(sourceOrder.id);
      db.prepare('UPDATE notifications SET is_read = 1, metadata_json = ? WHERE id = ?').run(
        updatedMeta,
        notif.id
      );
    })();
  } catch (err) {
    if (err instanceof Error && /UNIQUE constraint failed/i.test(err.message)) {
      res.status(409).json({
        error: 'ACTIVE_ORDER_EXISTS',
        messageAr: 'يوجد طلب حالي مفتوح لهذه المؤسسة.',
        messageFr: 'Une commande est déjà active pour cet établissement.',
      });
      return;
    }
    throw err;
  }

  if (errorResult) {
    const err = errorResult as { status: number; body: Record<string, unknown> };
    res.status(err.status).json(err.body);
    return;
  }

  invalidateAdminCache(['overview']);
  broadcastToAdmins('order:created', {
    orderId: newOrderId,
    companyId: targetCompanyId,
    serialNumber,
  });
  broadcastToCompany(targetCompanyId, 'order:created', {
    orderId: newOrderId,
    serialNumber,
  });
  if (safeAssignedEmployeeId) {
    broadcastToEmployee(safeAssignedEmployeeId, 'order:assigned', {
      orderId: newOrderId,
      serialNumber,
    });
  }

  res.status(201).json({ ok: true, orderId: newOrderId, serialNumber });
});

// Email Dispatch Log (Paginated 20/50/100, filterable by category & invoice operationType)
adminRoutes.get('/email-dispatches', (req, res) => {
  const { page, pageSize } = parsePaginationParams(req.query as Record<string, unknown>, 20);
  const category = String(req.query.category || 'all').trim();
  const operationType = String(req.query.operationType || 'all').trim();

  const whereParts: string[] = [];
  const params: unknown[] = [];

  if (category === 'credentials') {
    whereParts.push(
      `COALESCE(e.dispatch_category, CASE
         WHEN e.subject LIKE '%فاتورة رسمية%' THEN 'invoice'
         WHEN e.subject LIKE '%تقرير الصيانة%' THEN 'maintenance_report'
         WHEN e.subject LIKE '%تحديث بيانات الدخول%' OR e.subject LIKE '%Nouveaux identifiants%' THEN 'credentials_regen'
         ELSE 'credentials_send'
       END) IN ('credentials_send', 'credentials_regen')`
    );
  } else if (category === 'maintenance_reports') {
    whereParts.push(
      `COALESCE(e.dispatch_category, CASE
         WHEN e.subject LIKE '%فاتورة رسمية%' THEN 'invoice'
         WHEN e.subject LIKE '%تقرير الصيانة%' THEN 'maintenance_report'
         WHEN e.subject LIKE '%تحديث بيانات الدخول%' OR e.subject LIKE '%Nouveaux identifiants%' THEN 'credentials_regen'
         ELSE 'credentials_send'
       END) = 'maintenance_report'`
    );
  } else if (category === 'invoices') {
    whereParts.push(
      `COALESCE(e.dispatch_category, CASE
         WHEN e.subject LIKE '%فاتورة رسمية%' THEN 'invoice'
         WHEN e.subject LIKE '%تقرير الصيانة%' THEN 'maintenance_report'
         WHEN e.subject LIKE '%تحديث بيانات الدخول%' OR e.subject LIKE '%Nouveaux identifiants%' THEN 'credentials_regen'
         ELSE 'credentials_send'
       END) = 'invoice'`
    );
    if (operationType === 'maintenance' || operationType === 'sale') {
      whereParts.push(
        `COALESCE(e.operation_type, (SELECT inv.operation_type FROM invoices inv WHERE inv.invoice_number = e.generated_username LIMIT 1)) = ?`
      );
      params.push(operationType);
    }
  }

  const whereSql = whereParts.length > 0 ? `WHERE ${whereParts.join(' AND ')}` : '';

  const total = (
    db
      .prepare(`SELECT COUNT(*) AS cnt FROM email_dispatches e ${whereSql}`)
      .get(...params) as { cnt: number }
  ).cnt;
  const pagination = buildPaginationMeta(page, pageSize, total);
  const offset = (pagination.page - 1) * pagination.pageSize;

  const dispatches = db
    .prepare(
      `SELECT e.*,
              COALESCE(
                e.dispatch_category,
                CASE
                  WHEN e.subject LIKE '%فاتورة رسمية%' THEN 'invoice'
                  WHEN e.subject LIKE '%تقرير الصيانة%' THEN 'maintenance_report'
                  WHEN e.subject LIKE '%تحديث بيانات الدخول%' OR e.subject LIKE '%Nouveaux identifiants%' THEN 'credentials_regen'
                  ELSE 'credentials_send'
                END
              ) AS resolved_category,
              COALESCE(
                e.operation_type,
                (SELECT inv.operation_type FROM invoices inv WHERE inv.invoice_number = e.generated_username LIMIT 1)
              ) AS resolved_operation_type,
              (SELECT inv.total_ttc_centimes FROM invoices inv WHERE inv.invoice_number = e.generated_username LIMIT 1) AS invoice_total_ttc_centimes,
              (SELECT inv.tax_mode FROM invoices inv WHERE inv.invoice_number = e.generated_username LIMIT 1) AS invoice_tax_mode
       FROM email_dispatches e
       ${whereSql}
       ORDER BY e.created_at DESC
       LIMIT ? OFFSET ?`
    )
    .all(...params, pagination.pageSize, offset);
  res.json({ dispatches, pagination });
});

// Send Private Company Overdue Payment Reminder Email from Notification
adminRoutes.post('/notifications/:id/send-payment-reminder', heavyAdminOpsLimiter, async (req, res) => {
  const notifId = String(req.params.id || '').trim();
  const notif = db
    .prepare('SELECT * FROM notifications WHERE id = ?')
    .get(notifId) as
    | {
        id: string;
        company_id: string | null;
        order_id: string | null;
        metadata_json: string | null;
      }
    | undefined;

  if (!notif || !notif.metadata_json) {
    res.status(404).json({
      error: 'NOTIFICATION_NOT_FOUND',
      messageAr: 'الإشعار غير موجود.',
      messageFr: 'Notification introuvable.',
    });
    return;
  }

  let meta: {
    category?: string;
    targetKind?: 'maintenance' | 'cylinder';
    orderId?: string;
    serialNumber?: string;
    companyId?: string;
    companyName?: string;
    companyPhone?: string;
    companyEmail?: string;
    wilayaCode?: string;
    wilayaNameAr?: string;
    wilayaNameFr?: string;
    amountDzd?: number | null;
    dueSince?: string;
    reminderSentCount?: number;
    lastReminderSentAt?: string | null;
  };
  try {
    meta = JSON.parse(notif.metadata_json);
  } catch {
    res.status(400).json({
      error: 'INVALID_NOTIFICATION',
      messageAr: 'بيانات الإشعار غير صالحة.',
      messageFr: 'Données de notification invalides.',
    });
    return;
  }

  if (meta.category !== 'payment_overdue') {
    res.status(400).json({
      error: 'NOT_PAYMENT_OVERDUE_NOTIFICATION',
      messageAr: 'هذا الإشعار ليس خاصاً بتأخر الدفع.',
      messageFr: 'Cette notification ne concerne pas un retard de paiement.',
    });
    return;
  }

  const targetKind: 'maintenance' | 'cylinder' =
    meta.targetKind === 'cylinder' ? 'cylinder' : 'maintenance';
  const targetOrderId = meta.orderId || notif.order_id || '';
  const targetCompanyId = meta.companyId || notif.company_id || '';

  // Strictly enforce ONE payment reminder per overdue order (DB + notification metadata)
  const priorReminder = db
    .prepare(
      `SELECT id, created_at
       FROM payment_reminder_dispatches
       WHERE order_id = ? AND target_kind = ? AND status NOT LIKE 'FAILED%'
       LIMIT 1`
    )
    .get(targetOrderId, targetKind) as { id: string; created_at: string } | undefined;

  if (priorReminder || (typeof meta.reminderSentCount === 'number' && meta.reminderSentCount > 0)) {
    res.status(409).json({
      error: 'ALREADY_REMINDED',
      messageAr: 'تم إرسال تذكير الدفع لهذه العملية مسبقاً، ولا يمكن إرسال أكثر من تذكير واحد.',
      messageFr: 'Un rappel de paiement a déjà été envoyé pour cette opération. Un seul envoi est autorisé.',
    });
    return;
  }

  const reminderLockKey = `${targetKind}:${targetOrderId}`;
  if (inFlightPaymentReminders.has(reminderLockKey)) {
    res.status(409).json({
      error: 'REMINDER_IN_PROGRESS',
      messageAr: 'جاري إرسال تذكير الدفع حالياً، يرجى الانتظار لحظة.',
      messageFr: 'L’envoi du rappel de paiement est déjà en cours.',
    });
    return;
  }

  const company = db
    .prepare(
      `SELECT id, name, company_type, wilaya_code, phone, email
       FROM companies
       WHERE id = ? AND deleted_at IS NULL`
    )
    .get(targetCompanyId) as
    | {
        id: string;
        name: string;
        company_type: 'public' | 'private';
        wilaya_code: string;
        phone: string;
        email: string;
      }
    | undefined;

  if (!company) {
    res.status(404).json({
      error: 'COMPANY_NOT_FOUND',
      messageAr: 'المؤسسة غير موجودة أو تم حذفها.',
      messageFr: 'Établissement introuvable.',
    });
    return;
  }

  if (!company.email || !company.email.includes('@')) {
    res.status(400).json({
      error: 'MISSING_COMPANY_EMAIL',
      messageAr: 'لا يوجد بريد إلكتروني مسجل لهذه المؤسسة.',
      messageFr: 'Aucune adresse email enregistrée pour cet établissement.',
    });
    return;
  }

  let livePaymentStatus: 'paid' | 'unpaid' = 'unpaid';
  let liveAmountDzd: number | null = meta.amountDzd ?? null;
  let liveSerialNumber = meta.serialNumber || '';
  let deliveredIso = meta.dueSince || new Date().toISOString();

  if (targetKind === 'maintenance') {
    const ord = db
      .prepare(
        `SELECT serial_number, payment_status, amount_dzd, COALESCE(delivered_at, created_at) AS due_since
         FROM orders WHERE id = ? AND deleted_at IS NULL`
      )
      .get(targetOrderId) as
      | {
          serial_number: string;
          payment_status: 'paid' | 'unpaid';
          amount_dzd: number | null;
          due_since: string;
        }
      | undefined;
    if (ord) {
      livePaymentStatus = ord.payment_status;
      liveAmountDzd = ord.amount_dzd;
      liveSerialNumber = ord.serial_number;
      deliveredIso = ord.due_since;
    }
  } else {
    const cyl = db
      .prepare(
        `SELECT serial_number, payment_status, total_amount_dzd, COALESCE(delivered_at, confirmed_at, created_at) AS due_since
         FROM cylinder_orders WHERE id = ? AND deleted_at IS NULL`
      )
      .get(targetOrderId) as
      | {
          serial_number: string;
          payment_status: 'paid' | 'unpaid';
          total_amount_dzd: number;
          due_since: string;
        }
      | undefined;
    if (cyl) {
      livePaymentStatus = cyl.payment_status;
      liveAmountDzd = cyl.total_amount_dzd;
      liveSerialNumber = cyl.serial_number;
      deliveredIso = cyl.due_since;
    }
  }

  if (livePaymentStatus === 'paid') {
    res.status(409).json({
      error: 'ALREADY_PAID',
      messageAr: 'تم تسوية دفع هذه العملية مسبقاً، لا حاجة لإرسال تذكير.',
      messageFr: 'Cette opération est déjà réglée.',
    });
    return;
  }

  const wilaya = findWilaya(company.wilaya_code);
  const wilayaNameAr = wilaya ? wilaya.nameAr : company.wilaya_code;
  const wilayaNameFr = wilaya ? wilaya.nameFr : company.wilaya_code;

  const dt = new Date(deliveredIso);
  const deliveredDateDmy = Number.isNaN(dt.getTime())
    ? deliveredIso.slice(0, 10)
    : `${String(dt.getUTCDate()).padStart(2, '0')}/${String(dt.getUTCMonth() + 1).padStart(2, '0')}/${dt.getUTCFullYear()}`;

  inFlightPaymentReminders.add(reminderLockKey);
  try {
    // Re-check inside lock right before sending to prevent any race condition
    const raceCheck = db
      .prepare(
        `SELECT id FROM payment_reminder_dispatches
         WHERE order_id = ? AND target_kind = ? AND status NOT LIKE 'FAILED%'
         LIMIT 1`
      )
      .get(targetOrderId, targetKind);
    if (raceCheck) {
      res.status(409).json({
        error: 'ALREADY_REMINDED',
        messageAr: 'تم إرسال تذكير الدفع لهذه العملية مسبقاً، ولا يمكن إرسال أكثر من تذكير واحد.',
        messageFr: 'Un rappel de paiement a déjà été envoyé pour cette opération. Un seul envoi est autorisé.',
      });
      return;
    }

    const { dispatch, deliveryMode } = await sendPaymentReminderEmail({
      companyId: company.id,
      companyName: company.name,
      wilayaCode: company.wilaya_code,
      wilayaNameAr,
      wilayaNameFr,
      companyPhone: company.phone,
      recipientEmail: company.email,
      targetKind,
      orderId: targetOrderId,
      serialNumber: liveSerialNumber,
      amountDzd: liveAmountDzd,
      deliveredDateDmy,
      sentByName: req.user?.full_name || 'الإدارة العامة',
    });

    const sentAt = dispatch.created_at;
    const nextMeta = {
      ...meta,
      amountDzd: liveAmountDzd,
      reminderSentCount: 1,
      lastReminderSentAt: sentAt,
    };

    db.prepare('UPDATE notifications SET metadata_json = ?, is_read = 1 WHERE id = ?').run(
      JSON.stringify(nextMeta),
      notif.id
    );

    invalidateAdminCache(['overview']);
    broadcastToAdmins('payment_reminder:sent', {
      notificationId: notif.id,
      dispatchId: dispatch.id,
      companyId: company.id,
    });

    res.json({
      ok: true,
      deliveryMode,
      reminder: dispatch,
      reminderSentCount: 1,
      lastReminderSentAt: sentAt,
      messageAr:
        deliveryMode === 'smtp'
          ? `تم إرسال رسالة تذكير الدفع بنجاح إلى بريد مؤسسة ${company.name} (${company.email}).`
          : `تم تسجيل تذكير الدفع لمؤسسة ${company.name} في سجل تذكيرات الدفع (خدمة البريد غير مفعلة محلياً).`,
      messageFr:
        deliveryMode === 'smtp'
          ? `Rappel de paiement envoyé avec succès à ${company.name} (${company.email}).`
          : `Rappel enregistré dans le journal pour ${company.name} (SMTP non configuré).`,
    });
  } catch (err) {
    const detail = err instanceof Error ? err.message : 'Email delivery error';
    res.status(502).json({
      error: 'EMAIL_DELIVERY_FAILED',
      messageAr: `تعذر إرسال رسالة التذكير عبر البريد الإلكتروني: ${detail}`,
      messageFr: `Échec de l’envoi de l’email de rappel : ${detail}`,
    });
  } finally {
    inFlightPaymentReminders.delete(reminderLockKey);
  }
});

// Payment Reminder Email Dispatch Log (Paginated 20/50/100)
adminRoutes.get('/payment-reminders', (req, res) => {
  const { page, pageSize } = parsePaginationParams(req.query as Record<string, unknown>, 20);
  const total = (
    db.prepare('SELECT COUNT(*) AS cnt FROM payment_reminder_dispatches').get() as { cnt: number }
  ).cnt;
  const pagination = buildPaginationMeta(page, pageSize, total);
  const offset = (pagination.page - 1) * pagination.pageSize;

  const reminders = db
    .prepare('SELECT * FROM payment_reminder_dispatches ORDER BY created_at DESC LIMIT ? OFFSET ?')
    .all(pagination.pageSize, offset);
  res.json({ reminders, pagination });
});

adminRoutes.get('/backups', (_req, res) => {
  res.json({ backups: listDatabaseBackups() });
});

adminRoutes.post('/backups', heavyAdminOpsLimiter, async (_req, res) => {
  const backup = await createDatabaseBackup();
  res.status(201).json({ backup, backups: listDatabaseBackups() });
});

adminRoutes.get('/backups/:filename/download', heavyAdminOpsLimiter, (req, res) => {
  const safeName = path.basename(req.params.filename);
  const filePath = getBackupFilePath(safeName);
  if (!filePath) {
    res.status(400).json({ error: 'INVALID_FILENAME' });
    return;
  }
  try {
    const stat = fs.lstatSync(filePath);
    if (!stat.isFile() || stat.isSymbolicLink()) {
      res.status(404).json({ error: 'NOT_FOUND' });
      return;
    }
  } catch {
    res.status(404).json({ error: 'NOT_FOUND' });
    return;
  }
  res.setHeader('Cache-Control', 'private, no-store');
  res.download(filePath, safeName);
});

adminRoutes.get('/monitoring', (_req, res) => {
  res.json(getMonitoringSnapshot());
});

adminRoutes.get('/platform-report-pdf', heavyAdminOpsLimiter, async (_req, res) => {
  const reportFileName = 'SERVICE_EXTINCTEURS_EST_Final_Platform_Report.pdf';
  try {
    const pdfBuffer = await generateFinalPlatformReportPdf();
    const docsDir = path.resolve(process.cwd(), 'docs');
    fs.mkdirSync(docsDir, { recursive: true });
    const reportPath = path.join(docsDir, reportFileName);
    try {
      fs.writeFileSync(reportPath, pdfBuffer);
    } catch {
      // Serve buffer even if disk refresh fails
    }
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${reportFileName}"`);
    res.setHeader('Content-Length', String(pdfBuffer.length));
    res.send(pdfBuffer);
  } catch (err) {
    console.error('Platform report PDF generation failed:', err);
    res.status(500).json({ error: 'PDF_GENERATION_FAILED' });
  }
});

adminRoutes.get('/export-project', heavyAdminOpsLimiter, (req, res) => {
  try {
    db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  } catch {
    // Continue export even if checkpoint fails
  }
  const stamp = new Date().toISOString().slice(0, 10);
  const archiveName = `service-extincteurs-est-${stamp}.tar.gz`;

  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('Content-Type', 'application/gzip');
  res.setHeader('Content-Disposition', `attachment; filename="${archiveName}"`);

  // Strictly exclude secrets, private keys, environment files, and transient WAL/backup files
  const tar = spawn(
    'tar',
    [
      '--exclude=node_modules',
      '--exclude=dist',
      '--exclude=dev-dist',
      '--exclude=.git',
      '--exclude=.env',
      '--exclude=.env.local',
      '--exclude=.env.*.local',
      '--exclude=.env.production',
      '--exclude=.env.production.*',
      '--exclude=.env.development',
      '--exclude=.env.development.*',
      '--exclude=.env.staging',
      '--exclude=.env.staging.*',
      '--exclude=.env.test',
      '--exclude=.env.test.*',
      '--exclude=.env.bak*',
      '--exclude=*.pem',
      '--exclude=*.key',
      '--exclude=*.p12',
      '--exclude=*.secret',
      '--exclude=.vault.key',
      '--exclude=*.log',
      '--exclude=.aistudio',
      '--exclude=data/.vault.key',
      '--exclude=data/backups',
      '--exclude=*.db-wal',
      '--exclude=*.db-shm',
      '--exclude=*.tmp',
      '--exclude=.DS_Store',
      '--exclude=docs/*.html',
      '-czf',
      '-',
      '.',
    ],
    { cwd: process.cwd() }
  );

  req.on('close', () => {
    if (!tar.killed) {
      tar.kill('SIGTERM');
    }
  });

  tar.stdout.pipe(res);
  tar.stderr.on('data', (chunk) => {
    console.error('Export tar stderr:', chunk.toString());
  });
  tar.on('error', (err) => {
    console.error('Export tar error:', err);
    if (!res.headersSent) {
      res.status(500).json({ error: 'EXPORT_FAILED' });
    }
  });
});

// Admin "test" Sandbox
adminRoutes.get('/test-companies', (_req, res) => {
  const rows = db
    .prepare(
      `SELECT c.id, c.name, c.company_type, c.manager_name, c.phone, c.email, c.wilaya_code,
              c.approval_status, c.is_permanent_client, c.created_at, u.username,
              (SELECT COUNT(*) FROM orders o WHERE o.company_id = c.id) AS total_orders,
              (SELECT o.serial_number FROM orders o WHERE o.company_id = c.id ORDER BY o.created_at DESC LIMIT 1) AS latest_order_serial,
              (SELECT o.status FROM orders o WHERE o.company_id = c.id ORDER BY o.created_at DESC LIMIT 1) AS latest_order_status,
              (SELECT o.payment_status FROM orders o WHERE o.company_id = c.id ORDER BY o.created_at DESC LIMIT 1) AS latest_order_payment_status,
              (SELECT COUNT(*) FROM cylinder_orders co WHERE co.company_id = c.id) AS total_cylinder_orders,
              (SELECT co.serial_number FROM cylinder_orders co WHERE co.company_id = c.id ORDER BY co.created_at DESC LIMIT 1) AS latest_cylinder_serial,
              (SELECT co.status FROM cylinder_orders co WHERE co.company_id = c.id ORDER BY co.created_at DESC LIMIT 1) AS latest_cylinder_status,
              (SELECT COALESCE(co.delivery_progress, CASE WHEN co.delivery_status = 'delivered' THEN 'delivered' ELSE 'preparing' END) FROM cylinder_orders co WHERE co.company_id = c.id ORDER BY co.created_at DESC LIMIT 1) AS latest_cylinder_delivery_progress,
              (SELECT co.payment_status FROM cylinder_orders co WHERE co.company_id = c.id ORDER BY co.created_at DESC LIMIT 1) AS latest_cylinder_payment_status,
              (SELECT e.status FROM email_dispatches e WHERE e.recipient_email = c.email AND e.company_name = c.name ORDER BY e.created_at DESC LIMIT 1) AS latest_email_status
       FROM companies c
       LEFT JOIN users u ON u.id = c.user_id
       WHERE c.is_test = 1
       ORDER BY c.created_at DESC`
    )
    .all();
  res.json({ testCompanies: rows });
});

adminRoutes.post('/test-companies/register', (req, res) => {
  const {
    companyType,
    name,
    nisNumber,
    managerName,
    phone,
    email,
    wilayaCode,
    address,
    extinguisherTier,
  } = req.body as {
    companyType?: 'public' | 'private';
    name?: string;
    nisNumber?: string;
    managerName?: string;
    phone?: string;
    email?: string;
    wilayaCode?: string;
    address?: string;
    extinguisherTier?: 'constantine' | '25_plus' | 'under_25';
  };

  if (
    !companyType ||
    !['public', 'private'].includes(companyType) ||
    typeof name !== 'string' ||
    !name.trim() ||
    name.trim().length > 160 ||
    typeof managerName !== 'string' ||
    !managerName.trim() ||
    managerName.trim().length > 120 ||
    typeof phone !== 'string' ||
    !phone.trim() ||
    typeof email !== 'string' ||
    !email.trim() ||
    typeof wilayaCode !== 'string' ||
    !wilayaCode.trim() ||
    typeof address !== 'string' ||
    !address.trim() ||
    address.trim().length > 300 ||
    (nisNumber !== undefined && nisNumber !== null && (typeof nisNumber !== 'string' || nisNumber.trim().length > 60))
  ) {
    res.status(400).json({
      error: 'VALIDATION_ERROR',
      messageAr: 'يرجى ملء جميع الحقول الرسمية المطلوبة ضمن الحدود المسموح بها.',
      messageFr: 'Veuillez remplir tous les champs obligatoires dans les limites autorisées.',
    });
    return;
  }

  const trimmedEmail = email.trim();
  if (!isValidEmail(trimmedEmail)) {
    res.status(400).json({
      error: 'INVALID_EMAIL',
      messageAr: 'يرجى إدخال بريد إلكتروني صالح.',
      messageFr: 'Veuillez saisir une adresse email valide.',
    });
    return;
  }

  const normalizedPhone = normalizeAlgerianPhone(phone);
  if (!isValidAlgerianMobilePhone(normalizedPhone)) {
    res.status(400).json({
      error: 'INVALID_PHONE',
      messageAr: 'يجب أن يبدأ رقم الهاتف المهني بـ 05 أو 06 أو 07 وأن يتكون من 10 أرقام تماماً.',
      messageFr: 'Le téléphone professionnel doit commencer par 05, 06 ou 07 et contenir exactement 10 chiffres.',
    });
    return;
  }

  const wilaya = findWilaya(wilayaCode.trim());
  if (!wilaya) {
    res.status(400).json({
      error: 'INVALID_WILAYA',
      messageAr: 'يرجى اختيار ولاية صالحة.',
      messageFr: 'Veuillez sélectionner une wilaya valide.',
    });
    return;
  }

  const inConstantine = isConstantineWilaya(wilaya.code);
  let resolvedTier: 'constantine' | '25_plus' | 'under_25' = 'constantine';
  if (!inConstantine) {
    if (extinguisherTier !== '25_plus') {
      res.status(400).json({
        error: 'MIN_EXTINGUISHERS_REQUIRED',
        messageAr: 'يجب أن يكون عدد القارورات مساوياً أو أكثر من 25 قارورة للمؤسسات خارج ولاية قسنطينة.',
        messageFr: 'Le nombre d’extincteurs doit être supérieur ou égal à 25 hors Constantine.',
      });
      return;
    }
    resolvedTier = '25_plus';
  }

  const id = crypto.randomUUID();
  const now = new Date().toISOString();

  db.prepare(
    `INSERT INTO companies (
       id, user_id, company_type, name, nis_number, manager_name, phone, email,
       wilaya_code, address, extinguisher_tier, approval_status, is_permanent_client, is_test, created_at
     ) VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 0, 1, ?)`
  ).run(
    id,
    companyType,
    name.trim(),
    nisNumber?.trim() || null,
    managerName.trim(),
    normalizedPhone,
    trimmedEmail,
    wilaya.code,
    address.trim(),
    resolvedTier,
    now
  );

  invalidateAdminCache(['overview']);

  res.status(201).json({
    ok: true,
    companyId: id,
    companyName: name.trim(),
    email: trimmedEmail,
    wilayaCode: wilaya.code,
  });
});

adminRoutes.delete('/test-companies/:id', (req, res) => {
  const company = db
    .prepare('SELECT id, user_id, name, email, is_test FROM companies WHERE id = ?')
    .get(req.params.id) as
    | { id: string; user_id: string | null; name: string; email: string; is_test: number }
    | undefined;

  if (!company) {
    res.status(404).json({ error: 'NOT_FOUND' });
    return;
  }

  if (company.is_test !== 1) {
    res.status(403).json({
      error: 'NOT_A_TEST_COMPANY',
      messageAr: 'لا يمكن حذف مؤسسة حقيقية من قسم الاختبار.',
      messageFr: 'Impossible de supprimer un établissement réel depuis la section test.',
    });
    return;
  }

  const orders = db
    .prepare('SELECT id, assigned_employee_id FROM orders WHERE company_id = ?')
    .all(company.id) as Array<{ id: string; assigned_employee_id: string | null }>;
  const cylinderOrders = db
    .prepare('SELECT id, delivery_worker_id FROM cylinder_orders WHERE company_id = ?')
    .all(company.id) as Array<{ id: string; delivery_worker_id: string | null }>;
  const userRow = company.user_id
    ? (db.prepare('SELECT username FROM users WHERE id = ?').get(company.user_id) as
        | { username: string }
        | undefined)
    : undefined;

  db.transaction(() => {
    for (const o of orders) {
      db.prepare('DELETE FROM order_status_logs WHERE order_id = ?').run(o.id);
      db.prepare('DELETE FROM notifications WHERE order_id = ?').run(o.id);
    }
    for (const co of cylinderOrders) {
      db.prepare('DELETE FROM cylinder_order_items WHERE cylinder_order_id = ?').run(co.id);
      db.prepare('DELETE FROM cylinder_order_logs WHERE cylinder_order_id = ?').run(co.id);
    }
    db.prepare('DELETE FROM cylinder_orders WHERE company_id = ?').run(company.id);
    db.prepare('DELETE FROM company_complaints WHERE company_id = ?').run(company.id);
    db.prepare('DELETE FROM notifications WHERE company_id = ?').run(company.id);
    db.prepare('DELETE FROM orders WHERE company_id = ?').run(company.id);
    if (userRow?.username) {
      db.prepare('DELETE FROM email_dispatches WHERE generated_username = ?').run(userRow.username);
    }
    db.prepare('DELETE FROM email_dispatches WHERE recipient_email = ? AND company_name = ?').run(
      company.email,
      company.name
    );
    db.prepare('DELETE FROM companies WHERE id = ?').run(company.id);
    if (company.user_id) {
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(company.user_id);
      db.prepare('DELETE FROM company_remember_tokens WHERE user_id = ?').run(company.user_id);
      db.prepare('DELETE FROM device_remember_keys WHERE user_id = ?').run(company.user_id);
      db.prepare(`DELETE FROM users WHERE id = ? AND role = 'company'`).run(company.user_id);
    }
  })();

  if (company.user_id) {
    disconnectUserSockets(company.user_id);
    revokeAllUserSessions(company.user_id);
  }

  const affectedWorkerIds = new Set<string>();
  for (const o of orders) {
    if (o.assigned_employee_id) affectedWorkerIds.add(o.assigned_employee_id);
  }
  for (const co of cylinderOrders) {
    if (co.delivery_worker_id) affectedWorkerIds.add(co.delivery_worker_id);
  }
  for (const workerId of affectedWorkerIds) {
    broadcastToEmployee(workerId, 'order:updated', { companyId: company.id });
    if (cylinderOrders.length > 0) {
      broadcastToEmployee(workerId, 'cylinder_order:updated', { companyId: company.id });
    }
  }

  invalidateAdminCache(['overview', 'options:']);
  broadcastToAdmins('test:company-deleted', { companyId: company.id });
  if (cylinderOrders.length > 0) {
    broadcastToAdmins('cylinder_order:updated', { companyId: company.id });
  }
  res.json({ ok: true });
});

// ============================================================
// Soft-Delete Trash Center & Order Disable Toggle
// ============================================================

adminRoutes.get('/trash', (req, res) => {
  const typeFilter = String(req.query.type || 'all').trim();
  const q = String(req.query.q || '').trim().toLowerCase().slice(0, 100);

  const deletedCompanies = db
    .prepare(
      `SELECT c.id, c.name, c.company_type, c.wilaya_code, c.phone, c.manager_name, c.address,
              c.approval_status, c.deleted_at, c.deleted_by, u.username
       FROM companies c
       LEFT JOIN users u ON u.id = c.user_id
       WHERE c.deleted_at IS NOT NULL
       ORDER BY c.deleted_at DESC
       LIMIT 500`
    )
    .all() as Array<{
    id: string;
    name: string;
    company_type: 'public' | 'private';
    wilaya_code: string;
    phone: string;
    manager_name: string;
    address: string;
    approval_status: string;
    deleted_at: string;
    deleted_by: string | null;
    username: string | null;
  }>;

  const deletedOrders = db
    .prepare(
      `SELECT o.id, o.serial_number, o.status, o.payment_status, o.approximate_count, o.actual_count,
              o.amount_dzd, o.notes, o.deleted_at, o.deleted_by, o.created_by_role,
              c.name AS company_name, c.company_type, c.wilaya_code, c.phone AS company_phone
       FROM orders o
       JOIN companies c ON c.id = o.company_id
       WHERE o.deleted_at IS NOT NULL
       ORDER BY o.deleted_at DESC
       LIMIT 500`
    )
    .all() as Array<{
    id: string;
    serial_number: string;
    status: string;
    payment_status: string;
    approximate_count: number;
    actual_count: number | null;
    amount_dzd: number | null;
    notes: string | null;
    deleted_at: string;
    deleted_by: string | null;
    created_by_role: string;
    company_name: string;
    company_type: 'public' | 'private';
    wilaya_code: string;
    company_phone: string;
  }>;

  const deletedEmployees = db
    .prepare(
      `SELECT id, username, full_name, phone, deleted_at, deleted_by
       FROM users
       WHERE role = 'employee' AND deleted_at IS NOT NULL
       ORDER BY deleted_at DESC
       LIMIT 500`
    )
    .all() as Array<{
    id: string;
    username: string;
    full_name: string;
    phone: string | null;
    deleted_at: string;
    deleted_by: string | null;
  }>;

  const deletedCylinderOrders = db
    .prepare(
      `SELECT co.id, co.serial_number, co.status, co.delivery_status, co.payment_status,
              co.total_quantity, co.total_amount_dzd, co.deleted_at, co.deleted_by, co.notes,
              c.name AS company_name, c.company_type, c.wilaya_code, c.phone AS company_phone
       FROM cylinder_orders co
       JOIN companies c ON c.id = co.company_id
       WHERE co.deleted_at IS NOT NULL
       ORDER BY co.deleted_at DESC
       LIMIT 500`
    )
    .all() as Array<{
    id: string;
    serial_number: string;
    status: string;
    delivery_status: string;
    payment_status: string;
    total_quantity: number;
    total_amount_dzd: number;
    deleted_at: string;
    deleted_by: string | null;
    notes: string | null;
    company_name: string;
    company_type: 'public' | 'private';
    wilaya_code: string;
    company_phone: string;
  }>;

  const counts = {
    total:
      deletedCompanies.length +
      deletedOrders.length +
      deletedEmployees.length +
      deletedCylinderOrders.length,
    company: deletedCompanies.length,
    order: deletedOrders.length,
    employee: deletedEmployees.length,
    cylinder_order: deletedCylinderOrders.length,
  };

  type TrashItem = {
    entityType: 'company' | 'order' | 'employee' | 'cylinder_order';
    entityId: string;
    title: string;
    subtitle: string;
    deletedAt: string;
    deletedBy: string | null;
    wilayaCode?: string;
    companyType?: 'public' | 'private';
    phone?: string | null;
    username?: string | null;
    status?: string;
    isPeriodic?: boolean;
    searchable: string;
  };

  const allItems: TrashItem[] = [];

  if (typeFilter === 'all' || typeFilter === 'company') {
    for (const c of deletedCompanies) {
      allItems.push({
        entityType: 'company',
        entityId: c.id,
        title: c.name,
        subtitle: `${c.manager_name} · ${c.phone}`,
        deletedAt: c.deleted_at,
        deletedBy: c.deleted_by,
        wilayaCode: c.wilaya_code,
        companyType: c.company_type,
        phone: c.phone,
        username: c.username,
        searchable: `${c.name} ${c.manager_name} ${c.phone} ${c.address} ${c.username || ''} ${c.wilaya_code}`.toLowerCase(),
      });
    }
  }

  if (typeFilter === 'all' || typeFilter === 'order') {
    for (const o of deletedOrders) {
      const isPeriodic = Boolean(o.notes && o.notes.includes('صيانة دورية'));
      allItems.push({
        entityType: 'order',
        entityId: o.id,
        title: `${o.serial_number} · ${o.company_name}`,
        subtitle: `${o.actual_count ?? o.approximate_count} · ${o.company_phone}`,
        deletedAt: o.deleted_at,
        deletedBy: o.deleted_by,
        wilayaCode: o.wilaya_code,
        companyType: o.company_type,
        phone: o.company_phone,
        status: o.status,
        isPeriodic,
        searchable: `${o.serial_number} ${o.company_name} ${o.company_phone} ${o.wilaya_code} ${o.notes || ''}`.toLowerCase(),
      });
    }
  }

  if (typeFilter === 'all' || typeFilter === 'cylinder_order') {
    for (const co of deletedCylinderOrders) {
      allItems.push({
        entityType: 'cylinder_order',
        entityId: co.id,
        title: `${co.serial_number} · ${co.company_name}`,
        subtitle: `${co.total_quantity} · ${co.total_amount_dzd.toLocaleString()} DZD · ${co.company_phone}`,
        deletedAt: co.deleted_at,
        deletedBy: co.deleted_by,
        wilayaCode: co.wilaya_code,
        companyType: co.company_type,
        phone: co.company_phone,
        status: co.status,
        searchable: `${co.serial_number} ${co.company_name} ${co.company_phone} ${co.wilaya_code} ${co.notes || ''}`.toLowerCase(),
      });
    }
  }

  if (typeFilter === 'all' || typeFilter === 'employee') {
    for (const e of deletedEmployees) {
      allItems.push({
        entityType: 'employee',
        entityId: e.id,
        title: e.full_name,
        subtitle: `${e.username}${e.phone ? ` · ${e.phone}` : ''}`,
        deletedAt: e.deleted_at,
        deletedBy: e.deleted_by,
        phone: e.phone,
        username: e.username,
        searchable: `${e.full_name} ${e.username} ${e.phone || ''}`.toLowerCase(),
      });
    }
  }

  const filtered = q ? allItems.filter((item) => item.searchable.includes(q)) : allItems;
  filtered.sort((a, b) => (b.deletedAt > a.deletedAt ? 1 : b.deletedAt < a.deletedAt ? -1 : 0));

  res.json({
    items: filtered.map(({ searchable: _s, ...rest }) => rest),
    counts,
  });
});

adminRoutes.post('/trash/delete', revealRateLimiter, (req, res) => {
  const { entityType, entityId, confirmCode } = req.body as {
    entityType?: 'company' | 'order' | 'employee' | 'cylinder_order';
    entityId?: string;
    confirmCode?: string;
  };

  if (!entityType || !['company', 'order', 'employee', 'cylinder_order'].includes(entityType) || !entityId) {
    res.status(400).json({
      error: 'INVALID_REQUEST',
      messageAr: 'بيانات الحذف غير صالحة.',
      messageFr: 'Paramètres de suppression invalides.',
    });
    return;
  }

  if (!confirmCode || typeof confirmCode !== 'string' || !verifyDeleteConfirmCode(confirmCode, req.user?.id)) {
    res.status(403).json({
      error: 'INVALID_CONFIRM_CODE',
      messageAr: 'كود تأكيد الحذف غير صحيح.',
      messageFr: 'Code de confirmation de suppression incorrect.',
    });
    return;
  }

  const now = new Date().toISOString();
  const actor = req.user?.full_name || 'الإدارة العامة';

  if (entityType === 'company') {
    const company = db
      .prepare('SELECT id, user_id, deleted_at FROM companies WHERE id = ?')
      .get(entityId) as { id: string; user_id: string | null; deleted_at: string | null } | undefined;

    if (!company || company.deleted_at) {
      res.status(404).json({ error: 'NOT_FOUND' });
      return;
    }

    db.transaction(() => {
      db.prepare('UPDATE companies SET deleted_at = ?, deleted_by = ? WHERE id = ?').run(
        now,
        actor,
        company.id
      );
      if (company.user_id) {
        db.prepare('UPDATE users SET is_active = 0, updated_at = ? WHERE id = ?').run(
          now,
          company.user_id
        );
        db.prepare('DELETE FROM sessions WHERE user_id = ?').run(company.user_id);
      }
    })();

    if (company.user_id) {
      disconnectUserSockets(company.user_id);
      revokeAllUserSessions(company.user_id);
    }

    invalidateAdminCache(['overview', 'options:']);
    broadcastToAdmins('company:updated', { companyId: company.id });
    res.json({ ok: true });
    return;
  }

  if (entityType === 'employee') {
    const emp = db
      .prepare(`SELECT id, deleted_at FROM users WHERE id = ? AND role = 'employee'`)
      .get(entityId) as { id: string; deleted_at: string | null } | undefined;

    if (!emp || emp.deleted_at) {
      res.status(404).json({ error: 'NOT_FOUND' });
      return;
    }

    db.transaction(() => {
      db.prepare(
        `UPDATE users SET deleted_at = ?, deleted_by = ?, is_active = 0, updated_at = ? WHERE id = ? AND role = 'employee'`
      ).run(now, actor, now, emp.id);
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(emp.id);
    })();

    disconnectUserSockets(emp.id);
    revokeAllUserSessions(emp.id);

    invalidateAdminCache(['overview', 'options:']);
    broadcastToAdmins('employee:updated', { employeeId: emp.id });
    res.json({ ok: true });
    return;
  }

  if (entityType === 'cylinder_order') {
    const cyl = db
      .prepare(
        'SELECT id, company_id, delivery_worker_id, payment_status, deleted_at FROM cylinder_orders WHERE id = ?'
      )
      .get(entityId) as
      | {
          id: string;
          company_id: string;
          delivery_worker_id: string | null;
          payment_status: 'paid' | 'unpaid';
          deleted_at: string | null;
        }
      | undefined;

    if (!cyl || cyl.deleted_at) {
      res.status(404).json({ error: 'NOT_FOUND' });
      return;
    }

    if (cyl.payment_status === 'paid') {
      res.status(409).json({
        error: 'CANNOT_DELETE_PAID_ORDER',
        messageAr: 'لا يمكن حذف طلبية قارورات مدفوعة. يرجى إلغاء الدفع أولاً.',
        messageFr: 'Impossible de supprimer une commande payée. Annulez d’abord le paiement.',
      });
      return;
    }

    const { date, time, iso } = getTimestampParts();
    db.transaction(() => {
      db.prepare('UPDATE cylinder_orders SET deleted_at = ?, deleted_by = ?, updated_at = ? WHERE id = ?').run(
        iso,
        actor,
        iso,
        cyl.id
      );
      logCylinderOrderEvent({
        cylinderOrderId: cyl.id,
        changedByUserId: req.user?.id ?? null,
        changedByName: actor,
        changedByRole: 'admin',
        action: 'deleted',
        summary: 'نقل الطلبية إلى سلة البيانات المحذوفة',
        date,
        time,
        iso,
      });
    })();

    invalidateAdminCache(['overview', 'options:']);
    broadcastToAdmins('cylinder_order:deleted', { orderId: cyl.id });
    broadcastToCompany(cyl.company_id, 'cylinder_order:deleted', { orderId: cyl.id });
    if (cyl.delivery_worker_id) {
      broadcastToEmployee(cyl.delivery_worker_id, 'cylinder_order:deleted', { orderId: cyl.id });
    }
    res.json({ ok: true });
    return;
  }

  // entityType === 'order'
  const order = db
    .prepare('SELECT id, company_id, assigned_employee_id, status, payment_status, deleted_at FROM orders WHERE id = ?')
    .get(entityId) as
    | {
        id: string;
        company_id: string;
        assigned_employee_id: string | null;
        status: string;
        payment_status: 'paid' | 'unpaid';
        deleted_at: string | null;
      }
    | undefined;

  if (!order || order.deleted_at) {
    res.status(404).json({ error: 'NOT_FOUND' });
    return;
  }

  db.transaction(() => {
    db.prepare('UPDATE orders SET deleted_at = ?, deleted_by = ?, updated_at = ? WHERE id = ?').run(
      now,
      actor,
      now,
      order.id
    );
    if (order.status === 'delivered') {
      recomputeCompanyPermanentClient(order.company_id);
    }
  })();

  invalidateAdminCache(['overview', 'options:']);
  broadcastToAdmins('order:updated', { orderId: order.id });
  broadcastToCompany(order.company_id, 'order:updated', { orderId: order.id });
  if (order.assigned_employee_id) {
    broadcastToEmployee(order.assigned_employee_id, 'order:updated', { orderId: order.id });
  }
  res.json({ ok: true });
});

adminRoutes.post('/trash/restore', (req, res) => {
  const { entityType, entityId } = req.body as {
    entityType?: 'company' | 'order' | 'employee' | 'cylinder_order';
    entityId?: string;
  };

  if (!entityType || !['company', 'order', 'employee', 'cylinder_order'].includes(entityType) || !entityId) {
    res.status(400).json({ error: 'INVALID_REQUEST' });
    return;
  }

  const now = new Date().toISOString();

  if (entityType === 'company') {
    const company = db
      .prepare('SELECT id, user_id, deleted_at FROM companies WHERE id = ?')
      .get(entityId) as { id: string; user_id: string | null; deleted_at: string | null } | undefined;

    if (!company || !company.deleted_at) {
      res.status(404).json({ error: 'NOT_FOUND' });
      return;
    }

    db.transaction(() => {
      db.prepare('UPDATE companies SET deleted_at = NULL, deleted_by = NULL WHERE id = ?').run(
        company.id
      );
      if (company.user_id) {
        // Restore in disabled state (معطل); admin decides whether to re-activate
        db.prepare('UPDATE users SET is_active = 0, updated_at = ? WHERE id = ?').run(
          now,
          company.user_id
        );
      }
    })();

    invalidateAdminCache(['overview', 'options:']);
    broadcastToAdmins('company:updated', { companyId: company.id });
    res.json({ ok: true });
    return;
  }

  if (entityType === 'employee') {
    const emp = db
      .prepare(`SELECT id, deleted_at FROM users WHERE id = ? AND role = 'employee'`)
      .get(entityId) as { id: string; deleted_at: string | null } | undefined;

    if (!emp || !emp.deleted_at) {
      res.status(404).json({ error: 'NOT_FOUND' });
      return;
    }

    // Restore in disabled state (معطل); admin decides whether to re-activate
    db.prepare(
      `UPDATE users SET deleted_at = NULL, deleted_by = NULL, is_active = 0, updated_at = ? WHERE id = ? AND role = 'employee'`
    ).run(now, emp.id);

    invalidateAdminCache(['overview', 'options:']);
    broadcastToAdmins('employee:updated', { employeeId: emp.id });
    res.json({ ok: true });
    return;
  }

  if (entityType === 'cylinder_order') {
    const cyl = db
      .prepare(
        'SELECT id, company_id, status, delivery_worker_id, deleted_at FROM cylinder_orders WHERE id = ?'
      )
      .get(entityId) as
      | {
          id: string;
          company_id: string;
          status: string;
          delivery_worker_id: string | null;
          deleted_at: string | null;
        }
      | undefined;

    if (!cyl || !cyl.deleted_at) {
      res.status(404).json({ error: 'NOT_FOUND' });
      return;
    }

    if (cyl.status === 'pending') {
      const pendingConflict = db
        .prepare(
          `SELECT serial_number FROM cylinder_orders
           WHERE company_id = ? AND id != ? AND status = 'pending' AND deleted_at IS NULL LIMIT 1`
        )
        .get(cyl.company_id, cyl.id) as { serial_number: string } | undefined;
      if (pendingConflict) {
        res.status(409).json({
          error: 'PENDING_ORDER_EXISTS',
          messageAr: `لا يمكن استرجاع هذه الطلبية لوجود طلبية معلّقة أخرى لنفس المؤسسة (${pendingConflict.serial_number}).`,
          messageFr: `Restauration impossible : une commande en attente existe déjà (${pendingConflict.serial_number}).`,
        });
        return;
      }
    }

    const { date, time, iso } = getTimestampParts();
    db.transaction(() => {
      db.prepare('UPDATE cylinder_orders SET deleted_at = NULL, deleted_by = NULL, updated_at = ? WHERE id = ?').run(
        iso,
        cyl.id
      );
      logCylinderOrderEvent({
        cylinderOrderId: cyl.id,
        changedByUserId: req.user?.id ?? null,
        changedByName: req.user?.full_name || 'الإدارة العامة',
        changedByRole: 'admin',
        action: 'restored',
        summary: 'استرجاع الطلبية من البيانات المحذوفة',
        date,
        time,
        iso,
      });
    })();

    invalidateAdminCache(['overview', 'options:']);
    broadcastToAdmins('cylinder_order:updated', { orderId: cyl.id });
    broadcastToCompany(cyl.company_id, 'cylinder_order:updated', { orderId: cyl.id });
    if (cyl.delivery_worker_id && cyl.status === 'confirmed') {
      broadcastToEmployee(cyl.delivery_worker_id, 'cylinder_order:updated', { orderId: cyl.id });
    }
    res.json({ ok: true });
    return;
  }

  // entityType === 'order' -> Restore in disabled state (is_disabled = 1)
  const order = db
    .prepare('SELECT id, company_id, assigned_employee_id, deleted_at FROM orders WHERE id = ?')
    .get(entityId) as
    | { id: string; company_id: string; assigned_employee_id: string | null; deleted_at: string | null }
    | undefined;

  if (!order || !order.deleted_at) {
    res.status(404).json({ error: 'NOT_FOUND' });
    return;
  }

  db.prepare(
    'UPDATE orders SET deleted_at = NULL, deleted_by = NULL, is_disabled = 1, updated_at = ? WHERE id = ?'
  ).run(now, order.id);

  invalidateAdminCache(['overview', 'options:']);
  broadcastToAdmins('order:updated', { orderId: order.id });
  broadcastToCompany(order.company_id, 'order:updated', { orderId: order.id });
  if (order.assigned_employee_id) {
    broadcastToEmployee(order.assigned_employee_id, 'order:updated', { orderId: order.id });
  }
  res.json({ ok: true });
});

adminRoutes.patch('/orders/:id/toggle-disabled', (req, res) => {
  const order = db
    .prepare(
      'SELECT id, company_id, assigned_employee_id, status, is_disabled, deleted_at FROM orders WHERE id = ?'
    )
    .get(req.params.id) as
    | {
        id: string;
        company_id: string;
        assigned_employee_id: string | null;
        status: string;
        is_disabled: number;
        deleted_at: string | null;
      }
    | undefined;

  if (!order || order.deleted_at) {
    res.status(404).json({ error: 'NOT_FOUND' });
    return;
  }

  const nextDisabled = order.is_disabled === 1 ? 0 : 1;

  if (nextDisabled === 0 && order.status !== 'delivered') {
    const conflict = db
      .prepare(
        `SELECT serial_number FROM orders WHERE company_id = ? AND id != ? AND status != 'delivered' AND deleted_at IS NULL AND is_disabled = 0 LIMIT 1`
      )
      .get(order.company_id, order.id) as { serial_number: string } | undefined;

    if (conflict) {
      res.status(409).json({
        error: 'ACTIVE_ORDER_EXISTS',
        messageAr: `لا يمكن تفعيل هذا الطلب لوجود طلب نشط آخر لنفس المؤسسة (${conflict.serial_number}).`,
        messageFr: `Impossible d’activer cette commande : une autre commande active existe (${conflict.serial_number}).`,
      });
      return;
    }
  }

  const { date, time, iso } = getTimestampParts();
  db.transaction(() => {
    db.prepare('UPDATE orders SET is_disabled = ?, updated_at = ? WHERE id = ?').run(
      nextDisabled,
      iso,
      order.id
    );
    if (order.status === 'delivered') {
      recomputeCompanyPermanentClient(order.company_id);
    }
    db.prepare(
      `INSERT INTO order_status_logs (
         id, order_id, changed_by_user_id, changed_by_name, changed_by_role,
         previous_status, new_status, is_undo, note, changed_at_date, changed_at_time, created_at
       ) VALUES (?, ?, ?, ?, 'admin', ?, ?, 0, ?, ?, ?, ?)`
    ).run(
      crypto.randomUUID(),
      order.id,
      req.user!.id,
      req.user!.full_name,
      order.status,
      order.status,
      nextDisabled === 1 ? 'تعطيل الطلب من الإدارة' : 'إعادة تفعيل الطلب من الإدارة',
      date,
      time,
      iso
    );
  })();

  invalidateAdminCache(['overview', 'options:']);
  broadcastToAdmins('order:updated', { orderId: order.id });
  broadcastToCompany(order.company_id, 'order:updated', { orderId: order.id });
  if (order.assigned_employee_id) {
    broadcastToEmployee(order.assigned_employee_id, 'order:updated', { orderId: order.id });
  }
  res.json({ ok: true, isDisabled: nextDisabled === 1 });
});

// ============================================================
// Trucks Management (Admin-only, auto-generated 001, 002, ...)
// ============================================================
function formatTruckNumber(seq: number): string {
  return String(seq).padStart(3, '0');
}

function normalizeTruckField(value: unknown, maxLen: number): string | null {
  if (typeof value !== 'string') return null;
  const cleaned = value.trim().replace(/\s+/g, ' ');
  if (!cleaned || cleaned.length > maxLen) return null;
  return cleaned;
}

adminRoutes.get('/trucks/options', (_req, res) => {
  const trucks = db
    .prepare(
      `SELECT id, seq_number, truck_number, brand, name, plate_number
       FROM trucks
       ORDER BY seq_number ASC`
    )
    .all();
  res.json({ trucks });
});

adminRoutes.get('/trucks', (_req, res) => {
  const trucks = db
    .prepare(
      `SELECT t.id, t.seq_number, t.truck_number, t.brand, t.name, t.plate_number,
              t.created_at, t.updated_at,
              COUNT(CASE WHEN o.deleted_at IS NULL THEN 1 END) AS total_orders,
              COUNT(CASE WHEN o.deleted_at IS NULL AND o.status != 'delivered' AND o.is_disabled = 0 THEN 1 END) AS active_orders
       FROM trucks t
       LEFT JOIN orders o ON o.truck_number = t.truck_number
       GROUP BY t.id
       ORDER BY t.seq_number ASC`
    )
    .all();

  const maxRow = db
    .prepare('SELECT COALESCE(MAX(seq_number), 0) AS max_seq FROM trucks')
    .get() as { max_seq: number };
  const nextTruckNumber = formatTruckNumber(Number(maxRow?.max_seq ?? 0) + 1);

  res.json({ trucks, nextTruckNumber });
});

adminRoutes.post('/trucks', (req, res) => {
  const { brand, name, plateNumber } = req.body as {
    brand?: unknown;
    name?: unknown;
    plateNumber?: unknown;
  };

  const safeBrand = normalizeTruckField(brand, 80);
  const safeName = normalizeTruckField(name, 80);
  const safePlate = normalizeTruckField(plateNumber, 40);

  if (!safeBrand || !safeName || !safePlate) {
    res.status(400).json({
      error: 'MISSING_TRUCK_FIELDS',
      messageAr: 'يرجى إدخال العلامة والاسم والترقيم بشكل صحيح.',
      messageFr: 'Veuillez renseigner la marque, le nom et l’immatriculation du camion.',
    });
    return;
  }

  type CreateTruckTx =
    | { kind: 'duplicate_plate' }
    | {
        kind: 'ok';
        truck: {
          id: string;
          seq_number: number;
          truck_number: string;
          brand: string;
          name: string;
          plate_number: string;
          created_at: string;
          updated_at: string;
        };
      };

  const result = db.transaction((): CreateTruckTx => {
    const duplicate = db
      .prepare('SELECT id FROM trucks WHERE LOWER(plate_number) = LOWER(?) LIMIT 1')
      .get(safePlate);
    if (duplicate) {
      return { kind: 'duplicate_plate' };
    }

    const maxRow = db
      .prepare('SELECT COALESCE(MAX(seq_number), 0) AS max_seq FROM trucks')
      .get() as { max_seq: number };
    const nextSeq = Number(maxRow?.max_seq ?? 0) + 1;
    const truckNumber = formatTruckNumber(nextSeq);
    const id = `trk-${crypto.randomBytes(6).toString('hex')}`;
    const now = new Date().toISOString();

    db.prepare(
      `INSERT INTO trucks (id, seq_number, truck_number, brand, name, plate_number, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(id, nextSeq, truckNumber, safeBrand, safeName, safePlate, now, now);

    return {
      kind: 'ok',
      truck: {
        id,
        seq_number: nextSeq,
        truck_number: truckNumber,
        brand: safeBrand,
        name: safeName,
        plate_number: safePlate,
        created_at: now,
        updated_at: now,
      },
    };
  })();

  if (result.kind === 'duplicate_plate') {
    res.status(409).json({
      error: 'DUPLICATE_PLATE_NUMBER',
      messageAr: 'يوجد بالفعل شاحنة مسجلة بنفس الترقيم.',
      messageFr: 'Un camion portant cette immatriculation existe déjà.',
    });
    return;
  }

  invalidateAdminCache(['options:']);
  broadcastToAdmins('truck:updated', { truckId: result.truck.id });
  res.status(201).json({ ok: true, truck: result.truck });
});

adminRoutes.patch('/trucks/:id', (req, res) => {
  const { brand, name, plateNumber } = req.body as {
    brand?: unknown;
    name?: unknown;
    plateNumber?: unknown;
  };

  const safeBrand = normalizeTruckField(brand, 80);
  const safeName = normalizeTruckField(name, 80);
  const safePlate = normalizeTruckField(plateNumber, 40);

  if (!safeBrand || !safeName || !safePlate) {
    res.status(400).json({
      error: 'MISSING_TRUCK_FIELDS',
      messageAr: 'يرجى إدخال العلامة والاسم والترقيم بشكل صحيح.',
      messageFr: 'Veuillez renseigner la marque, le nom et l’immatriculation du camion.',
    });
    return;
  }

  type UpdateTruckTx =
    | { kind: 'not_found' }
    | { kind: 'duplicate_plate' }
    | { kind: 'ok'; truckId: string };

  const result = db.transaction((): UpdateTruckTx => {
    const existing = db
      .prepare('SELECT id FROM trucks WHERE id = ?')
      .get(req.params.id) as { id: string } | undefined;
    if (!existing) {
      return { kind: 'not_found' };
    }

    const duplicate = db
      .prepare('SELECT id FROM trucks WHERE LOWER(plate_number) = LOWER(?) AND id != ? LIMIT 1')
      .get(safePlate, existing.id);
    if (duplicate) {
      return { kind: 'duplicate_plate' };
    }

    db.prepare(
      `UPDATE trucks
       SET brand = ?, name = ?, plate_number = ?, updated_at = ?
       WHERE id = ?`
    ).run(safeBrand, safeName, safePlate, new Date().toISOString(), existing.id);

    return { kind: 'ok', truckId: existing.id };
  })();

  if (result.kind === 'not_found') {
    res.status(404).json({
      error: 'TRUCK_NOT_FOUND',
      messageAr: 'الشاحنة غير موجودة.',
      messageFr: 'Camion introuvable.',
    });
    return;
  }
  if (result.kind === 'duplicate_plate') {
    res.status(409).json({
      error: 'DUPLICATE_PLATE_NUMBER',
      messageAr: 'يوجد بالفعل شاحنة أخرى مسجلة بنفس الترقيم.',
      messageFr: 'Un autre camion porte déjà cette immatriculation.',
    });
    return;
  }

  invalidateAdminCache(['options:']);
  broadcastToAdmins('truck:updated', { truckId: result.truckId });
  res.json({ ok: true });
});

adminRoutes.delete('/trucks/:id', (req, res) => {
  type DeleteTruckTx =
    | { kind: 'not_found' }
    | { kind: 'ok'; truckId: string; truckNumber: string; affectedEmployeeIds: string[] };

  const result = db.transaction((): DeleteTruckTx => {
    const existing = db
      .prepare('SELECT id, truck_number FROM trucks WHERE id = ?')
      .get(req.params.id) as { id: string; truck_number: string } | undefined;
    if (!existing) {
      return { kind: 'not_found' };
    }

    const affectedRows = db
      .prepare(
        `SELECT DISTINCT assigned_employee_id FROM orders
         WHERE truck_number = ?
           AND assigned_employee_id IS NOT NULL
           AND status NOT IN ('in_maintenance', 'maintenance_completed', 'delivered')`
      )
      .all(existing.truck_number) as Array<{ assigned_employee_id: string }>;

    // Clear truck assignment on unlocked active orders so they don't reference a deleted truck
    db.prepare(
      `UPDATE orders
       SET truck_number = NULL, updated_at = ?
       WHERE truck_number = ?
         AND status NOT IN ('in_maintenance', 'maintenance_completed', 'delivered')`
    ).run(new Date().toISOString(), existing.truck_number);

    db.prepare('DELETE FROM trucks WHERE id = ?').run(existing.id);

    return {
      kind: 'ok',
      truckId: existing.id,
      truckNumber: existing.truck_number,
      affectedEmployeeIds: affectedRows.map((r) => r.assigned_employee_id),
    };
  })();

  if (result.kind === 'not_found') {
    res.status(404).json({
      error: 'TRUCK_NOT_FOUND',
      messageAr: 'الشاحنة غير موجودة.',
      messageFr: 'Camion introuvable.',
    });
    return;
  }

  invalidateAdminCache(['options:']);
  broadcastToAdmins('truck:updated', { truckId: result.truckId });
  broadcastToAdmins('order:updated', {});
  for (const empId of result.affectedEmployeeIds) {
    broadcastToEmployee(empId, 'order:updated', {});
  }
  res.json({ ok: true });
});

// ============================================================
// Company Complaints & Feedback Management
// ============================================================

adminRoutes.get('/complaints', (req, res) => {
  const rawStatus = typeof req.query.status === 'string' ? req.query.status.trim() : 'all';
  const statusFilter: 'all' | 'open' | 'resolved' =
    rawStatus === 'open' || rawStatus === 'resolved' ? rawStatus : 'all';

  const countsRow = db
    .prepare(
      `SELECT
        COUNT(*) AS total,
        COUNT(CASE WHEN cc.status = 'open' THEN 1 END) AS open_count,
        COUNT(CASE WHEN cc.status = 'resolved' THEN 1 END) AS resolved_count
       FROM company_complaints cc
       JOIN companies c ON c.id = cc.company_id
       WHERE c.deleted_at IS NULL`
    )
    .get() as { total: number; open_count: number; resolved_count: number };

  const whereClause =
    statusFilter === 'all'
      ? 'c.deleted_at IS NULL'
      : 'c.deleted_at IS NULL AND cc.status = ?';

  const params: string[] = statusFilter === 'all' ? [] : [statusFilter];

  const complaints = db
    .prepare(
      `SELECT cc.id, cc.company_id, cc.message, cc.status, cc.created_at,
              cc.resolved_at, cc.resolved_by_user_id, cc.resolved_by_name,
              c.name AS company_name, c.phone AS company_phone, c.email AS company_email,
              c.wilaya_code, c.company_type, c.manager_name
       FROM company_complaints cc
       JOIN companies c ON c.id = cc.company_id
       WHERE ${whereClause}
       ORDER BY CASE WHEN cc.status = 'open' THEN 0 ELSE 1 END ASC, cc.created_at DESC`
    )
    .all(...params);

  res.json({
    complaints,
    counts: {
      total: countsRow.total,
      open: countsRow.open_count,
      resolved: countsRow.resolved_count,
    },
  });
});

adminRoutes.patch('/complaints/:id/resolve', (req, res) => {
  const complaintId = req.params.id;
  const adminUser = req.user!;

  type ResolveTxResult =
    | { kind: 'not_found' }
    | { kind: 'already_resolved' }
    | { kind: 'ok'; resolvedAt: string; companyId: string };

  const outcome = db.transaction((): ResolveTxResult => {
    const existing = db
      .prepare(
        `SELECT cc.id, cc.company_id, cc.status
         FROM company_complaints cc
         JOIN companies c ON c.id = cc.company_id
         WHERE cc.id = ? AND c.deleted_at IS NULL`
      )
      .get(complaintId) as { id: string; company_id: string; status: 'open' | 'resolved' } | undefined;

    if (!existing) {
      return { kind: 'not_found' };
    }

    if (existing.status === 'resolved') {
      return { kind: 'already_resolved' };
    }

    const { iso } = getTimestampParts();
    db.prepare(
      `UPDATE company_complaints
       SET status = 'resolved',
           resolved_at = ?,
           resolved_by_user_id = ?,
           resolved_by_name = ?
       WHERE id = ? AND status = 'open'`
    ).run(iso, adminUser.id, adminUser.full_name, complaintId);

    return { kind: 'ok', resolvedAt: iso, companyId: existing.company_id };
  })();

  if (outcome.kind === 'not_found') {
    res.status(404).json({
      error: 'COMPLAINT_NOT_FOUND',
      messageAr: 'الشكوى أو الملاحظة غير موجودة.',
      messageFr: 'Réclamation introuvable.',
    });
    return;
  }

  if (outcome.kind === 'already_resolved') {
    res.status(409).json({
      error: 'ALREADY_RESOLVED',
      messageAr: 'تم حل هذه الشكوى مسبقاً.',
      messageFr: 'Cette réclamation est déjà résolue.',
    });
    return;
  }

  invalidateAdminCache(['overview']);
  broadcastToAdmins('complaint:updated', {
    complaintId,
    companyId: outcome.companyId,
    status: 'resolved',
  });

  res.json({
    ok: true,
    id: complaintId,
    status: 'resolved',
    resolved_at: outcome.resolvedAt,
    resolved_by_name: adminUser.full_name,
  });
});
