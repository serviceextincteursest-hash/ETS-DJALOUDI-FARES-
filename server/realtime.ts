import crypto from 'crypto';
import type { Server as HttpServer } from 'http';
import { WebSocket, WebSocketServer } from 'ws';
import {
  authenticateToken,
  extractCookieFromHeader,
  getTimestampParts,
  hashSessionToken,
  isSameOriginRequest,
  SESSION_COOKIE_NAME,
  type AuthUser,
} from './auth.ts';
import { db } from './db.ts';
import { recordBackgroundError, setActiveWsClients } from './monitoring.ts';
import { findWilaya } from './wilayas.ts';

interface ConnectedClient {
  ws: WebSocket;
  user: AuthUser;
  sessionTokenHash: string;
  ip: string;
  isAlive: boolean;
}

const MAX_WS_GLOBAL_CONNECTIONS = 1000;
const MAX_WS_PER_IP_CONNECTIONS = 20;

const clients = new Set<ConnectedClient>();
const ipSocketCounts = new Map<string, number>();
let totalActiveSockets = 0;
let lastPeriodicCheckAt = 0;
let lastOverduePaymentCheckAt = 0;
const PERIODIC_CHECK_MIN_INTERVAL_MS = 30_000;
const OVERDUE_PAYMENT_GRACE_MS = 3 * 24 * 60 * 60 * 1000;

function extractWsClientIp(req: import('http').IncomingMessage): string {
  const xff = req.headers['x-forwarded-for'];
  if (typeof xff === 'string' && xff.trim()) {
    return xff.split(',')[0].trim().slice(0, 64);
  }
  return (req.socket.remoteAddress || 'unknown').slice(0, 64);
}

function incrementIpSocket(ip: string) {
  totalActiveSockets += 1;
  ipSocketCounts.set(ip, (ipSocketCounts.get(ip) || 0) + 1);
}

function decrementIpSocket(ip: string) {
  totalActiveSockets = Math.max(0, totalActiveSockets - 1);
  const next = (ipSocketCounts.get(ip) || 1) - 1;
  if (next <= 0) {
    ipSocketCounts.delete(ip);
  } else {
    ipSocketCounts.set(ip, next);
  }
}

function isSessionHashStillValid(sessionTokenHash: string): boolean {
  const row = db
    .prepare(
      `SELECT u.is_active, u.deleted_at, s.expires_at
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token = ?`
    )
    .get(sessionTokenHash) as
    | { is_active: number; deleted_at: string | null; expires_at: string }
    | undefined;
  if (!row) return false;
  if (row.is_active !== 1 || row.deleted_at) return false;
  return new Date(row.expires_at).getTime() > Date.now();
}

export function setupWebSocketServer(httpServer: HttpServer) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 8192 });

  httpServer.on('upgrade', (req, socket, head) => {
    try {
      const pathname = new URL(req.url || '/', 'http://localhost').pathname;
      if (pathname === '/ws') {
        // Block Cross-Site WebSocket Hijacking (browsers always include Origin on WS upgrades)
        if (req.headers.origin && !isSameOriginRequest(req)) {
          socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
          socket.destroy();
          return;
        }
        const ip = extractWsClientIp(req);
        const ipCount = ipSocketCounts.get(ip) || 0;
        if (totalActiveSockets >= MAX_WS_GLOBAL_CONNECTIONS || ipCount >= MAX_WS_PER_IP_CONNECTIONS) {
          socket.write('HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\n\r\n');
          socket.destroy();
          return;
        }
        wss.handleUpgrade(req, socket, head, (ws) => {
          wss.emit('connection', ws, req);
        });
      }
    } catch {
      socket.destroy();
    }
  });

  wss.on('connection', (ws, req) => {
    const ip = extractWsClientIp(req);
    incrementIpSocket(ip);
    let releasedSocket = false;
    let client: ConnectedClient | null = null;
    let authTimer: ReturnType<typeof setTimeout> | null = null;

    const cleanupConnection = () => {
      if (authTimer) {
        clearTimeout(authTimer);
        authTimer = null;
      }
      if (!releasedSocket) {
        releasedSocket = true;
        decrementIpSocket(ip);
      }
      if (client) {
        clients.delete(client);
        setActiveWsClients(clients.size);
        client = null;
      }
    };

    const attachAuthenticatedUser = (user: AuthUser, rawToken: string) => {
      if (client) return;
      if (authTimer) {
        clearTimeout(authTimer);
        authTimer = null;
      }
      client = {
        ws,
        user,
        sessionTokenHash: hashSessionToken(rawToken),
        ip,
        isAlive: true,
      };
      clients.add(client);
      setActiveWsClients(clients.size);

      ws.send(
        JSON.stringify({
          event: 'connected',
          payload: { role: user.role, userId: user.id },
        })
      );
    };

    ws.on('pong', () => {
      if (client) client.isAlive = true;
    });

    ws.on('close', cleanupConnection);
    ws.on('error', cleanupConnection);

    // 1. Primary: authenticate via HttpOnly session cookie (never read raw token from URL query string)
    const cookieToken = extractCookieFromHeader(req.headers.cookie, SESSION_COOKIE_NAME);
    const cookieUser = authenticateToken(cookieToken);
    if (cookieUser && cookieToken) {
      attachAuthenticatedUser(cookieUser, cookieToken);
      return;
    }

    // 2. Fallback for strict cookie-partitioned iframes: accept one in-band auth frame within 5s
    authTimer = setTimeout(() => {
      if (!client) {
        ws.close(4001, 'Unauthorized');
      }
    }, 5000);

    ws.on('message', (raw) => {
      if (client) return;
      try {
        const msg = JSON.parse(raw.toString('utf8')) as { type?: string; token?: string };
        if (msg.type === 'auth' && typeof msg.token === 'string') {
          const cleanToken = msg.token.trim();
          const user = authenticateToken(cleanToken);
          if (user) {
            attachAuthenticatedUser(user, cleanToken);
            return;
          }
        }
      } catch {
        // Malformed auth frame
      }
      ws.close(4001, 'Unauthorized');
    });
  });

  // Periodic WS heartbeat to prune dropped connections and sever expired/revoked sessions
  const heartbeat = setInterval(() => {
    let changed = false;
    for (const client of clients) {
      if (!isSessionHashStillValid(client.sessionTokenHash)) {
        try {
          client.ws.close(4003, 'Session expired');
        } catch {
          // Ignore close error
        }
        clients.delete(client);
        changed = true;
        continue;
      }
      if (!client.isAlive) {
        try {
          client.ws.terminate();
        } catch {
          // Ignore terminate error
        }
        clients.delete(client);
        changed = true;
        continue;
      }
      client.isAlive = false;
      try {
        client.ws.ping();
      } catch {
        clients.delete(client);
        changed = true;
      }
    }
    if (changed) {
      setActiveWsClients(clients.size);
    }
  }, 30_000);
  heartbeat.unref?.();

  return wss;
}

function safeSend(client: ConnectedClient, message: string) {
  try {
    client.ws.send(message);
  } catch {
    clients.delete(client);
    setActiveWsClients(clients.size);
  }
}

export function broadcastToAdmins(event: string, payload: unknown) {
  const message = JSON.stringify({ event, payload });
  for (const client of clients) {
    if (client.user.role === 'admin' && client.ws.readyState === WebSocket.OPEN) {
      safeSend(client, message);
    }
  }
}

export function broadcastToCompany(companyId: string, event: string, payload: unknown) {
  const message = JSON.stringify({ event, payload });
  for (const client of clients) {
    if (
      client.user.role === 'company' &&
      client.user.company_id === companyId &&
      client.ws.readyState === WebSocket.OPEN
    ) {
      safeSend(client, message);
    }
  }
}

export function broadcastToAllCompanies(event: string, payload: unknown) {
  const message = JSON.stringify({ event, payload });
  for (const client of clients) {
    if (client.user.role === 'company' && client.ws.readyState === WebSocket.OPEN) {
      safeSend(client, message);
    }
  }
}

export function broadcastToEmployee(employeeId: string, event: string, payload: unknown) {
  const message = JSON.stringify({ event, payload });
  for (const client of clients) {
    if (
      client.user.role === 'employee' &&
      client.user.id === employeeId &&
      client.ws.readyState === WebSocket.OPEN
    ) {
      safeSend(client, message);
    }
  }
}

export function disconnectUserSockets(userId: string) {
  let changed = false;
  for (const client of clients) {
    if (client.user.id === userId) {
      try {
        client.ws.close(4003, 'Account disabled');
      } catch {
        // Ignore close error
      }
      clients.delete(client);
      changed = true;
    }
  }
  if (changed) {
    setActiveWsClients(clients.size);
  }
}

export function disconnectSessionSockets(rawToken: string) {
  const tokenHash = hashSessionToken(rawToken);
  let changed = false;
  for (const client of clients) {
    if (client.sessionTokenHash === tokenHash) {
      try {
        client.ws.close(4001, 'Logged out');
      } catch {
        // Ignore close error
      }
      clients.delete(client);
      changed = true;
    }
  }
  if (changed) {
    setActiveWsClients(clients.size);
  }
}

export const PERIODIC_ALERT_LEAD_DAYS = 4;

export function calculatePeriodicDates(deliveredDateStr: string): {
  periodicDueDate: string;
  periodicAlertDate: string;
} {
  const [y, m, d] = deliveredDateStr.split('-').map(Number);
  const due = new Date(Date.UTC(y, m - 1 + 6, d));
  // Clamp month overflow (e.g. Aug 31 + 6 months -> Feb 28/29)
  if (due.getUTCMonth() !== (m - 1 + 6) % 12) {
    due.setUTCDate(0);
  }
  const alert = new Date(due.getTime() - PERIODIC_ALERT_LEAD_DAYS * 24 * 60 * 60 * 1000);

  const fmt = (dt: Date) =>
    `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(
      dt.getUTCDate()
    ).padStart(2, '0')}`;

  return {
    periodicDueDate: fmt(due),
    periodicAlertDate: fmt(alert),
  };
}

export function createNotification(input: {
  type: 'company_request' | 'maintenance_request' | 'periodic_due' | 'system';
  titleAr: string;
  titleFr: string;
  messageAr: string;
  messageFr: string;
  companyId?: string | null;
  orderId?: string | null;
  metadata?: Record<string, unknown>;
}) {
  const id = crypto.randomUUID();
  const createdAt = new Date().toISOString();
  const metadataJson = input.metadata ? JSON.stringify(input.metadata) : null;

  db.prepare(
    `INSERT INTO notifications (id, type, title_ar, title_fr, message_ar, message_fr, company_id, order_id, metadata_json, is_read, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`
  ).run(
    id,
    input.type,
    input.titleAr,
    input.titleFr,
    input.messageAr,
    input.messageFr,
    input.companyId ?? null,
    input.orderId ?? null,
    metadataJson,
    createdAt
  );

  const notification = db.prepare('SELECT * FROM notifications WHERE id = ?').get(id);
  broadcastToAdmins('notification:new', notification);
  return notification;
}

export function checkPeriodicMaintenanceDue(force = false) {
  const nowMs = Date.now();
  if (!force && nowMs - lastPeriodicCheckAt < PERIODIC_CHECK_MIN_INTERVAL_MS) {
    return;
  }
  lastPeriodicCheckAt = nowMs;

  try {
    const { date: today } = getTimestampParts();

  const dueOrders = db
    .prepare(
      `SELECT o.id, o.serial_number, o.company_id, o.actual_count, o.approximate_count,
              o.nearest_expiry_date, o.periodic_due_date, o.periodic_alert_date,
              c.name AS company_name, c.company_type, c.address, c.wilaya_code
       FROM orders o
       JOIN companies c ON c.id = o.company_id
       WHERE o.status = 'delivered'
         AND o.deleted_at IS NULL
         AND o.is_disabled = 0
         AND c.deleted_at IS NULL
         AND o.periodic_order_created = 0
         AND o.periodic_alert_date IS NOT NULL
         AND o.periodic_alert_date <= ?
         AND NOT EXISTS (
           SELECT 1 FROM notifications n WHERE n.order_id = o.id AND n.type = 'periodic_due'
         )`
    )
    .all(today) as Array<{
    id: string;
    serial_number: string;
    company_id: string;
    actual_count: number | null;
    approximate_count: number;
    nearest_expiry_date: string | null;
    periodic_due_date: string;
    periodic_alert_date: string;
    company_name: string;
    company_type: 'public' | 'private';
    address: string;
    wilaya_code: string;
  }>;

  for (const order of dueOrders) {
    const count = order.actual_count ?? order.approximate_count;
    const typeAr = order.company_type === 'public' ? 'مؤسسة عمومية/حكومية' : 'مؤسسة خاصة/تجارية';
    const typeFr = order.company_type === 'public' ? 'Établissement public' : 'Entreprise privée';

    createNotification({
      type: 'periodic_due',
      titleAr: `موعد الصيانة الدورية: ${order.company_name}`,
      titleFr: `Maintenance périodique due : ${order.company_name}`,
      messageAr: `${typeAr} · العدد الحقيقي: ${count} قارورة · العنوان: ${order.address} · تاريخ الاستحقاق: ${order.periodic_due_date}`,
      messageFr: `${typeFr} · Quantité réelle : ${count} extincteurs · Adresse : ${order.address} · Échéance : ${order.periodic_due_date}`,
      companyId: order.company_id,
      orderId: order.id,
      metadata: {
        companyId: order.company_id,
        companyName: order.company_name,
        companyType: order.company_type,
        actualCount: count,
        nearestExpiryDate: order.periodic_due_date || order.nearest_expiry_date,
        address: order.address,
        wilayaCode: order.wilaya_code,
        periodicDueDate: order.periodic_due_date,
        alertLeadDays: PERIODIC_ALERT_LEAD_DAYS,
        sourceOrderId: order.id,
        sourceSerial: order.serial_number,
        orderCreated: false,
      },
    });
  }
  } catch (err) {
    recordBackgroundError('checkPeriodicMaintenanceDue', err);
  }
}

function formatDzdAmount(amount: number | null | undefined, lang: 'ar' | 'fr'): string {
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) {
    return lang === 'ar' ? 'غير محدد بعد' : 'Non renseigné';
  }
  const formatted = Math.round(amount).toLocaleString('fr-FR');
  return lang === 'ar' ? `${formatted} دج` : `${formatted} DZD`;
}

export function checkOverduePrivatePayments(force = false) {
  const nowMs = Date.now();
  if (!force && nowMs - lastOverduePaymentCheckAt < PERIODIC_CHECK_MIN_INTERVAL_MS) {
    return;
  }
  lastOverduePaymentCheckAt = nowMs;

  try {
    const cutoffIso = new Date(nowMs - OVERDUE_PAYMENT_GRACE_MS).toISOString();

    const overdueMaintenance = db
      .prepare(
        `SELECT o.id, o.serial_number, o.company_id, o.amount_dzd,
                COALESCE(o.delivered_at, o.created_at) AS due_since,
                c.name AS company_name, c.wilaya_code, c.phone AS company_phone, c.email AS company_email
         FROM orders o
         JOIN companies c ON c.id = o.company_id
         WHERE c.company_type = 'private'
           AND c.deleted_at IS NULL
           AND o.deleted_at IS NULL
           AND o.is_disabled = 0
           AND o.status = 'delivered'
           AND o.payment_status = 'unpaid'
           AND COALESCE(o.delivered_at, o.created_at) <= ?
           AND NOT EXISTS (
             SELECT 1 FROM notifications n
             WHERE n.order_id = o.id
               AND n.metadata_json LIKE '%"category":"payment_overdue"%'
           )`
      )
      .all(cutoffIso) as Array<{
      id: string;
      serial_number: string;
      company_id: string;
      amount_dzd: number | null;
      due_since: string;
      company_name: string;
      wilaya_code: string;
      company_phone: string;
      company_email: string;
    }>;

    const overdueCylinders = db
      .prepare(
        `SELECT co.id, co.serial_number, co.company_id, co.total_amount_dzd AS amount_dzd,
                COALESCE(co.delivered_at, co.confirmed_at, co.created_at) AS due_since,
                c.name AS company_name, c.wilaya_code, c.phone AS company_phone, c.email AS company_email
         FROM cylinder_orders co
         JOIN companies c ON c.id = co.company_id
         WHERE c.company_type = 'private'
           AND c.deleted_at IS NULL
           AND co.deleted_at IS NULL
           AND co.status = 'confirmed'
           AND co.delivery_status = 'delivered'
           AND co.payment_status = 'unpaid'
           AND COALESCE(co.delivered_at, co.confirmed_at, co.created_at) <= ?
           AND NOT EXISTS (
             SELECT 1 FROM notifications n
             WHERE n.order_id = co.id
               AND n.metadata_json LIKE '%"category":"payment_overdue"%'
           )`
      )
      .all(cutoffIso) as Array<{
      id: string;
      serial_number: string;
      company_id: string;
      amount_dzd: number | null;
      due_since: string;
      company_name: string;
      wilaya_code: string;
      company_phone: string;
      company_email: string;
    }>;

    const emitOverdueAlert = (
      targetKind: 'maintenance' | 'cylinder',
      row: {
        id: string;
        serial_number: string;
        company_id: string;
        amount_dzd: number | null;
        due_since: string;
        company_name: string;
        wilaya_code: string;
        company_phone: string;
        company_email: string;
      }
    ) => {
      const wilaya = findWilaya(row.wilaya_code);
      const wilayaNameAr = wilaya ? wilaya.nameAr : row.wilaya_code;
      const wilayaNameFr = wilaya ? wilaya.nameFr : row.wilaya_code;
      const amountAr = formatDzdAmount(row.amount_dzd, 'ar');
      const amountFr = formatDzdAmount(row.amount_dzd, 'fr');
      const dueMs = Date.parse(row.due_since);
      const overdueDays = Number.isFinite(dueMs)
        ? Math.max(3, Math.floor((nowMs - dueMs) / (24 * 60 * 60 * 1000)))
        : 3;

      const isMaintenance = targetKind === 'maintenance';
      const titleAr = isMaintenance
        ? `تأخر دفع حقوق الصيانة (+3 أيام): ${row.company_name}`
        : `تأخر دفع حقوق القارورات الجديدة (+3 أيام): ${row.company_name}`;
      const titleFr = isMaintenance
        ? `Retard de paiement maintenance (+3 jours) : ${row.company_name}`
        : `Retard de paiement extincteurs neufs (+3 jours) : ${row.company_name}`;

      const messageAr = isMaintenance
        ? `المؤسسة الخاصة ${row.company_name} · الولاية: ${wilayaNameAr} · الهاتف: ${row.company_phone} — لم تسدد حقوق الصيانة المقدرة بـ: ${amountAr} (الطلب ${row.serial_number}).`
        : `المؤسسة الخاصة ${row.company_name} · الولاية: ${wilayaNameAr} · الهاتف: ${row.company_phone} — لم تسدد حقوق القارورات الجديدة المقدرة بـ: ${amountAr} (الطلبية ${row.serial_number}).`;
      const messageFr = isMaintenance
        ? `Entreprise privée ${row.company_name} · Wilaya : ${wilayaNameFr} · Tél : ${row.company_phone} — Droits de maintenance impayés : ${amountFr} (Commande ${row.serial_number}).`
        : `Entreprise privée ${row.company_name} · Wilaya : ${wilayaNameFr} · Tél : ${row.company_phone} — Droits extincteurs neufs impayés : ${amountFr} (Commande ${row.serial_number}).`;

      const notification = createNotification({
        type: 'system',
        titleAr,
        titleFr,
        messageAr,
        messageFr,
        companyId: row.company_id,
        orderId: row.id,
        metadata: {
          category: 'payment_overdue',
          targetKind,
          orderId: row.id,
          serialNumber: row.serial_number,
          companyId: row.company_id,
          companyName: row.company_name,
          companyPhone: row.company_phone,
          companyEmail: row.company_email,
          wilayaCode: row.wilaya_code,
          wilayaNameAr,
          wilayaNameFr,
          amountDzd: row.amount_dzd,
          dueSince: row.due_since,
          overdueDays,
          reminderSentCount: 0,
          lastReminderSentAt: null,
        },
      }) as { id?: string } | undefined;

      broadcastToAdmins('payment_overdue:alert', {
        notificationId: notification?.id ?? null,
        targetKind,
        orderId: row.id,
        serialNumber: row.serial_number,
        companyId: row.company_id,
        companyName: row.company_name,
        amountDzd: row.amount_dzd,
      });
    };

    for (const row of overdueMaintenance) {
      emitOverdueAlert('maintenance', row);
    }
    for (const row of overdueCylinders) {
      emitOverdueAlert('cylinder', row);
    }
  } catch (err) {
    recordBackgroundError('checkOverduePrivatePayments', err);
  }
}
