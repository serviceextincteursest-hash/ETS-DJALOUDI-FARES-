import crypto from 'crypto';
import type { NextFunction, Request, Response } from 'express';
import { db, deriveVaultScopedKey } from './db.ts';

export type UserRole = 'admin' | 'company' | 'employee';

export interface AuthUser {
  id: string;
  username: string;
  role: UserRole;
  full_name: string;
  phone: string | null;
  is_active: number;
  company_id: string | null;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
      sessionToken?: string;
    }
  }
}

export const SESSION_COOKIE_NAME = 'see_session';
export const ADMIN_REMEMBER_COOKIE_NAME = 'see_admin_remember';
export const COMPANY_REMEMBER_COOKIE_NAME = 'see_company_remember';
export const EMPLOYEE_REMEMBER_COOKIE_NAME = 'see_employee_remember';
export const DEVICE_ID_COOKIE_NAME = 'see_device_id';
export const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 7; // 7 days (default non-remembered company)
export const SESSION_TTL_SEC = 60 * 60 * 24 * 7;
export const ADMIN_SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 400; // 400 days (browser cookie max, auto-renewed)
export const ADMIN_SESSION_TTL_SEC = 60 * 60 * 24 * 400;
export const COMPANY_REMEMBER_TTL_MS = 1000 * 60 * 60 * 24 * 400; // 400 days (browser cookie max, auto-renewed)
export const COMPANY_REMEMBER_TTL_SEC = 60 * 60 * 24 * 400;
export const EMPLOYEE_SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 400; // 400 days (browser cookie max, auto-renewed)
export const EMPLOYEE_SESSION_TTL_SEC = 60 * 60 * 24 * 400;
export const DEVICE_ID_TTL_SEC = 60 * 60 * 24 * 400; // 400 days (auto-renewed)

export function isRequestHttps(req: Request): boolean {
  if (req.secure) return true;
  const xfProto = String(req.headers['x-forwarded-proto'] || '').toLowerCase();
  if (xfProto.includes('https')) return true;
  if (String(req.headers['x-forwarded-ssl'] || '').toLowerCase() === 'on') return true;
  const origin = String(req.headers.origin || '').trim().toLowerCase();
  if (origin.startsWith('https://')) return true;
  const referer = String(req.headers.referer || '').trim().toLowerCase();
  if (referer.startsWith('https://')) return true;
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').toLowerCase();
  if (host.includes('.run.app')) return true;
  return false;
}

export function normalizeAlgerianPhone(raw: string): string {
  return raw
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
    .replace(/[\s\-().]+/g, '')
    .trim();
}

export function isValidAlgerianMobilePhone(raw: string): boolean {
  return /^0[567]\d{8}$/.test(normalizeAlgerianPhone(raw));
}

export function isValidStrictEmail(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 160) return false;
  return /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+$/.test(trimmed);
}

export function isValidIsoDateString(raw: string): boolean {
  const trimmed = raw.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return false;
  const [y, m, d] = trimmed.split('-').map(Number);
  if (y < 1990 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function parseBoundedPositiveInt(value: unknown, min = 1, max = 100_000): number | null {
  if (typeof value === 'boolean' || value === null || value === undefined) return null;
  if (typeof value === 'string' && value.trim() === '') return null;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) return null;
  return parsed;
}

export function parseBoundedPositiveAmount(value: unknown, max = 1_000_000_000): number | null {
  if (typeof value === 'boolean' || value === null || value === undefined) return null;
  if (typeof value === 'string' && value.trim() === '') return null;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0 || parsed > max) return null;
  return Math.round(parsed * 100) / 100;
}

export function sanitizeOptionalString(value: unknown, maxLen: number): string | null | undefined {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.length > maxLen) return undefined;
  return trimmed;
}

export function generateUniqueUsername(prefix: string): string {
  const cleanPrefix = prefix
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
    .slice(0, 4) || 'usr';

  const safeSuffixAlphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

  for (let attempt = 0; attempt < 25; attempt++) {
    let suffix = '';
    for (let i = 0; i < 6; i++) {
      suffix += safeSuffixAlphabet[crypto.randomInt(safeSuffixAlphabet.length)];
    }
    const candidate = `${cleanPrefix}-${suffix}`;
    const existing = db.prepare('SELECT id FROM users WHERE username = ?').get(candidate);
    if (!existing) {
      return candidate;
    }
  }
  return `${cleanPrefix}-${Date.now().toString(36).toUpperCase().replace(/[01ILO]/g, '7')}`;
}

export function generateStrongPassword(length = 9): string {
  // Unambiguous character sets (excludes lookalikes i, l, o, 0, 1)
  const letters = 'abcdefghjkmnpqrstuvwxyz';
  const digits = '23456789';
  const all = letters + digits;

  const targetLength = Math.max(4, length);
  const chars = [
    letters[crypto.randomInt(letters.length)],
    letters[crypto.randomInt(letters.length)],
    digits[crypto.randomInt(digits.length)],
    digits[crypto.randomInt(digits.length)],
  ];

  while (chars.length < targetLength) {
    chars.push(all[crypto.randomInt(all.length)]);
  }

  for (let i = chars.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }

  return chars.join('');
}

export function generateUniqueOrderSerial(): string {
  const now = new Date();
  const ym = `${String(now.getFullYear()).slice(-2)}${String(now.getMonth() + 1).padStart(2, '0')}`;
  for (let attempt = 0; attempt < 30; attempt++) {
    const num = crypto.randomInt(100000, 999999);
    const serial = `SEE-${ym}-${num}`;
    const existing = db.prepare('SELECT id FROM orders WHERE serial_number = ?').get(serial);
    if (!existing) return serial;
  }
  return `SEE-${ym}-${Date.now().toString().slice(-6)}`;
}

export function hashSessionToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

export function createSession(userId: string, ttlMs = SESSION_TTL_MS): string {
  const token = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashSessionToken(token);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + ttlMs).toISOString();
  db.prepare(
    `INSERT INTO sessions (token, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)`
  ).run(tokenHash, userId, expiresAt, now.toISOString());
  return token;
}

export function revokeSession(token: string) {
  const tokenHash = hashSessionToken(token);
  db.prepare('DELETE FROM sessions WHERE token = ?').run(tokenHash);
}

export function extendSessionExpiry(token: string, ttlMs: number) {
  if (!token || token.length < 32 || token.length > 256) return;
  const tokenHash = hashSessionToken(token);
  const nextExpiresAt = new Date(Date.now() + ttlMs).toISOString();
  db.prepare('UPDATE sessions SET expires_at = ? WHERE token = ?').run(nextExpiresAt, tokenHash);
}

export function revokeAllUserSessions(userId: string) {
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
  db.prepare('DELETE FROM admin_remember_tokens WHERE user_id = ?').run(userId);
  db.prepare('DELETE FROM company_remember_tokens WHERE user_id = ?').run(userId);
  db.prepare('DELETE FROM employee_remember_tokens WHERE user_id = ?').run(userId);
  db.prepare('DELETE FROM device_remember_keys WHERE user_id = ?').run(userId);
  db.prepare('DELETE FROM admin_2fa_challenges WHERE user_id = ?').run(userId);
}

export function revokeOtherUserSessionsAndDeviceKeys(userId: string, keepSessionToken?: string) {
  if (keepSessionToken) {
    const keepHash = hashSessionToken(keepSessionToken);
    db.prepare('DELETE FROM sessions WHERE user_id = ? AND token != ?').run(userId, keepHash);
  } else {
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
  }
  db.prepare('DELETE FROM admin_remember_tokens WHERE user_id = ?').run(userId);
  db.prepare('DELETE FROM device_remember_keys WHERE user_id = ?').run(userId);
  db.prepare('DELETE FROM admin_2fa_challenges WHERE user_id = ?').run(userId);
}

export function revokeAdminDeviceKeys(userId: string) {
  db.prepare('DELETE FROM admin_remember_tokens WHERE user_id = ?').run(userId);
  db.prepare('DELETE FROM device_remember_keys WHERE user_id = ?').run(userId);
}

export function generateDeviceId(): string {
  return crypto.randomBytes(32).toString('hex');
}

export function isValidDeviceId(raw: string | null | undefined): raw is string {
  return typeof raw === 'string' && /^[a-f0-9]{64}$/i.test(raw.trim());
}

export interface VerifiedCompanyRememberResult {
  tokenRowId: string;
  user: AuthUser;
  company: {
    id: string;
    company_type: string;
    name: string;
    nis_number: string | null;
    manager_name: string;
    phone: string;
    email: string;
    wilaya_code: string;
    address: string;
    is_permanent_client: number;
    approval_status: string;
  };
}

/**
 * Strictly binds at most ONE company account remember token to a specific browser device.
 * Any prior remember token on that same device is atomically replaced so accounts can never mix.
 */
export function createCompanyRememberToken(
  userId: string,
  companyId: string,
  deviceId: string
): string {
  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashSessionToken(rawToken);
  const deviceIdHash = hashSessionToken(deviceId);
  const now = new Date();
  const nowIso = now.toISOString();
  const expiresAt = new Date(now.getTime() + COMPANY_REMEMBER_TTL_MS).toISOString();

  db.transaction(() => {
    db.prepare('DELETE FROM admin_remember_tokens WHERE device_id_hash = ?').run(deviceIdHash);
    db.prepare('DELETE FROM company_remember_tokens WHERE device_id_hash = ?').run(deviceIdHash);
    db.prepare('DELETE FROM employee_remember_tokens WHERE device_id_hash = ?').run(deviceIdHash);
    db.prepare(
      `INSERT INTO company_remember_tokens
       (id, token_hash, user_id, company_id, device_id_hash, expires_at, created_at, last_used_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(crypto.randomUUID(), tokenHash, userId, companyId, deviceIdHash, expiresAt, nowIso, nowIso);
  })();

  return rawToken;
}

export function verifyCompanyRememberToken(
  rawToken: string | null,
  rawDeviceId: string | null
): VerifiedCompanyRememberResult | null {
  if (!rawToken || rawToken.length < 32 || rawToken.length > 256) return null;
  if (!isValidDeviceId(rawDeviceId)) return null;

  const tokenHash = hashSessionToken(rawToken);
  const deviceIdHash = hashSessionToken(rawDeviceId.trim());

  const row = db
    .prepare(
      `SELECT rt.id AS token_row_id, rt.company_id AS token_company_id, rt.expires_at,
              u.id AS user_id, u.username, u.role, u.full_name, u.phone, u.is_active,
              u.company_id AS user_company_id, u.deleted_at AS user_deleted_at,
              c.id AS comp_id, c.company_type, c.name AS comp_name, c.nis_number,
              c.manager_name, c.phone AS comp_phone, c.email AS comp_email,
              c.wilaya_code, c.address, c.is_permanent_client, c.approval_status,
              c.deleted_at AS comp_deleted_at
       FROM company_remember_tokens rt
       JOIN users u ON u.id = rt.user_id
       JOIN companies c ON c.id = rt.company_id
       WHERE rt.token_hash = ? AND rt.device_id_hash = ?`
    )
    .get(tokenHash, deviceIdHash) as
    | {
        token_row_id: string;
        token_company_id: string;
        expires_at: string;
        user_id: string;
        username: string;
        role: UserRole;
        full_name: string;
        phone: string | null;
        is_active: number;
        user_company_id: string | null;
        user_deleted_at: string | null;
        comp_id: string;
        company_type: string;
        comp_name: string;
        nis_number: string | null;
        manager_name: string;
        comp_phone: string;
        comp_email: string;
        wilaya_code: string;
        address: string;
        is_permanent_client: number;
        approval_status: string;
        comp_deleted_at: string | null;
      }
    | undefined;

  if (!row) return null;

  if (new Date(row.expires_at).getTime() <= Date.now()) {
    db.prepare('DELETE FROM company_remember_tokens WHERE id = ?').run(row.token_row_id);
    return null;
  }

  // Enforce strict role, ownership, active status, and approval checks
  if (
    row.role !== 'company' ||
    row.user_company_id !== row.token_company_id ||
    row.is_active !== 1 ||
    row.user_deleted_at ||
    row.approval_status !== 'approved' ||
    row.comp_deleted_at
  ) {
    revokeAllUserSessions(row.user_id);
    return null;
  }

  return {
    tokenRowId: row.token_row_id,
    user: {
      id: row.user_id,
      username: row.username,
      role: 'company',
      full_name: row.full_name,
      phone: row.phone ?? null,
      is_active: row.is_active,
      company_id: row.user_company_id,
    },
    company: {
      id: row.comp_id,
      company_type: row.company_type,
      name: row.comp_name,
      nis_number: row.nis_number,
      manager_name: row.manager_name,
      phone: row.comp_phone,
      email: row.comp_email,
      wilaya_code: row.wilaya_code,
      address: row.address,
      is_permanent_client: row.is_permanent_client,
      approval_status: row.approval_status,
    },
  };
}

export function rotateCompanyRememberToken(tokenRowId: string): string {
  const nextRawToken = crypto.randomBytes(32).toString('hex');
  const nextTokenHash = hashSessionToken(nextRawToken);
  const now = new Date();
  const nextExpiresAt = new Date(now.getTime() + COMPANY_REMEMBER_TTL_MS).toISOString();
  db.prepare(
    `UPDATE company_remember_tokens
     SET token_hash = ?, expires_at = ?, last_used_at = ?
     WHERE id = ?`
  ).run(nextTokenHash, nextExpiresAt, now.toISOString(), tokenRowId);
  return nextRawToken;
}

export function revokeCompanyRememberToken(
  rawToken: string | null,
  rawDeviceId: string | null
) {
  if (rawToken && rawToken.length >= 32 && rawToken.length <= 256) {
    db.prepare('DELETE FROM company_remember_tokens WHERE token_hash = ?').run(
      hashSessionToken(rawToken)
    );
  }
  if (isValidDeviceId(rawDeviceId)) {
    db.prepare('DELETE FROM company_remember_tokens WHERE device_id_hash = ?').run(
      hashSessionToken(rawDeviceId.trim())
    );
  }
}

export interface VerifiedEmployeeRememberResult {
  tokenRowId: string;
  user: AuthUser;
}

/**
 * Strictly binds at most ONE employee account remember token to a specific phone/browser device.
 * Any prior company or employee remember token on that same device is atomically replaced.
 */
export function createEmployeeRememberToken(userId: string, deviceId: string): string {
  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashSessionToken(rawToken);
  const deviceIdHash = hashSessionToken(deviceId);
  const now = new Date();
  const nowIso = now.toISOString();
  const expiresAt = new Date(now.getTime() + EMPLOYEE_SESSION_TTL_MS).toISOString();

  db.transaction(() => {
    db.prepare('DELETE FROM admin_remember_tokens WHERE device_id_hash = ?').run(deviceIdHash);
    db.prepare('DELETE FROM employee_remember_tokens WHERE device_id_hash = ?').run(deviceIdHash);
    db.prepare('DELETE FROM company_remember_tokens WHERE device_id_hash = ?').run(deviceIdHash);
    db.prepare(
      `INSERT INTO employee_remember_tokens
       (id, token_hash, user_id, device_id_hash, expires_at, created_at, last_used_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(crypto.randomUUID(), tokenHash, userId, deviceIdHash, expiresAt, nowIso, nowIso);
  })();

  return rawToken;
}

export function verifyEmployeeRememberToken(
  rawToken: string | null,
  rawDeviceId: string | null
): VerifiedEmployeeRememberResult | null {
  if (!rawToken || rawToken.length < 32 || rawToken.length > 256) return null;
  if (!isValidDeviceId(rawDeviceId)) return null;

  const tokenHash = hashSessionToken(rawToken);
  const deviceIdHash = hashSessionToken(rawDeviceId.trim());

  const row = db
    .prepare(
      `SELECT rt.id AS token_row_id, rt.expires_at,
              u.id AS user_id, u.username, u.role, u.full_name, u.phone, u.is_active,
              u.company_id AS user_company_id, u.deleted_at AS user_deleted_at
       FROM employee_remember_tokens rt
       JOIN users u ON u.id = rt.user_id
       WHERE rt.token_hash = ? AND rt.device_id_hash = ?`
    )
    .get(tokenHash, deviceIdHash) as
    | {
        token_row_id: string;
        expires_at: string;
        user_id: string;
        username: string;
        role: UserRole;
        full_name: string;
        phone: string | null;
        is_active: number;
        user_company_id: string | null;
        user_deleted_at: string | null;
      }
    | undefined;

  if (!row) return null;

  if (new Date(row.expires_at).getTime() <= Date.now()) {
    db.prepare('DELETE FROM employee_remember_tokens WHERE id = ?').run(row.token_row_id);
    return null;
  }

  if (row.role !== 'employee' || row.is_active !== 1 || row.user_deleted_at) {
    revokeAllUserSessions(row.user_id);
    return null;
  }

  return {
    tokenRowId: row.token_row_id,
    user: {
      id: row.user_id,
      username: row.username,
      role: 'employee',
      full_name: row.full_name,
      phone: row.phone ?? null,
      is_active: row.is_active,
      company_id: null,
    },
  };
}

export function rotateEmployeeRememberToken(tokenRowId: string): string {
  const nextRawToken = crypto.randomBytes(32).toString('hex');
  const nextTokenHash = hashSessionToken(nextRawToken);
  const now = new Date();
  const nextExpiresAt = new Date(now.getTime() + EMPLOYEE_SESSION_TTL_MS).toISOString();
  db.prepare(
    `UPDATE employee_remember_tokens
     SET token_hash = ?, expires_at = ?, last_used_at = ?
     WHERE id = ?`
  ).run(nextTokenHash, nextExpiresAt, now.toISOString(), tokenRowId);
  return nextRawToken;
}

export function revokeEmployeeRememberToken(
  rawToken: string | null,
  rawDeviceId: string | null
) {
  if (rawToken && rawToken.length >= 32 && rawToken.length <= 256) {
    db.prepare('DELETE FROM employee_remember_tokens WHERE token_hash = ?').run(
      hashSessionToken(rawToken)
    );
  }
  if (isValidDeviceId(rawDeviceId)) {
    db.prepare('DELETE FROM employee_remember_tokens WHERE device_id_hash = ?').run(
      hashSessionToken(rawDeviceId.trim())
    );
  }
}

export interface VerifiedAdminRememberResult {
  tokenRowId: string;
  user: AuthUser;
}

/**
 * Strictly binds at most ONE admin remember token to a specific browser device.
 * Any prior remember tokens (admin, company, or employee) on that device are atomically replaced.
 */
export function createAdminRememberToken(userId: string, deviceId: string): string {
  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashSessionToken(rawToken);
  const deviceIdHash = hashSessionToken(deviceId);
  const now = new Date();
  const nowIso = now.toISOString();
  const expiresAt = new Date(now.getTime() + ADMIN_SESSION_TTL_MS).toISOString();

  db.transaction(() => {
    db.prepare('DELETE FROM admin_remember_tokens WHERE device_id_hash = ?').run(deviceIdHash);
    db.prepare('DELETE FROM company_remember_tokens WHERE device_id_hash = ?').run(deviceIdHash);
    db.prepare('DELETE FROM employee_remember_tokens WHERE device_id_hash = ?').run(deviceIdHash);
    db.prepare(
      `INSERT INTO admin_remember_tokens
       (id, token_hash, user_id, device_id_hash, expires_at, created_at, last_used_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(crypto.randomUUID(), tokenHash, userId, deviceIdHash, expiresAt, nowIso, nowIso);
  })();

  return rawToken;
}

export function verifyAdminRememberToken(
  rawToken: string | null,
  rawDeviceId: string | null
): VerifiedAdminRememberResult | null {
  if (!rawToken || rawToken.length < 32 || rawToken.length > 256) return null;
  if (!isValidDeviceId(rawDeviceId)) return null;

  const tokenHash = hashSessionToken(rawToken);
  const deviceIdHash = hashSessionToken(rawDeviceId.trim());

  const row = db
    .prepare(
      `SELECT rt.id AS token_row_id, rt.expires_at,
              u.id AS user_id, u.username, u.role, u.full_name, u.phone, u.is_active,
              u.deleted_at AS user_deleted_at
       FROM admin_remember_tokens rt
       JOIN users u ON u.id = rt.user_id
       WHERE rt.token_hash = ? AND rt.device_id_hash = ?`
    )
    .get(tokenHash, deviceIdHash) as
    | {
        token_row_id: string;
        expires_at: string;
        user_id: string;
        username: string;
        role: UserRole;
        full_name: string;
        phone: string | null;
        is_active: number;
        user_deleted_at: string | null;
      }
    | undefined;

  if (!row) return null;

  if (new Date(row.expires_at).getTime() <= Date.now()) {
    db.prepare('DELETE FROM admin_remember_tokens WHERE id = ?').run(row.token_row_id);
    return null;
  }

  if (row.role !== 'admin' || row.is_active !== 1 || row.user_deleted_at) {
    revokeAllUserSessions(row.user_id);
    return null;
  }

  return {
    tokenRowId: row.token_row_id,
    user: {
      id: row.user_id,
      username: row.username,
      role: 'admin',
      full_name: row.full_name,
      phone: row.phone ?? null,
      is_active: row.is_active,
      company_id: null,
    },
  };
}

export function rotateAdminRememberToken(tokenRowId: string): string {
  const nextRawToken = crypto.randomBytes(32).toString('hex');
  const nextTokenHash = hashSessionToken(nextRawToken);
  const now = new Date();
  const nextExpiresAt = new Date(now.getTime() + ADMIN_SESSION_TTL_MS).toISOString();
  db.prepare(
    `UPDATE admin_remember_tokens
     SET token_hash = ?, expires_at = ?, last_used_at = ?
     WHERE id = ?`
  ).run(nextTokenHash, nextExpiresAt, now.toISOString(), tokenRowId);
  return nextRawToken;
}

export function revokeAdminRememberToken(
  rawToken: string | null,
  rawDeviceId: string | null
) {
  if (rawToken && rawToken.length >= 32 && rawToken.length <= 256) {
    db.prepare('DELETE FROM admin_remember_tokens WHERE token_hash = ?').run(
      hashSessionToken(rawToken)
    );
  }
  if (isValidDeviceId(rawDeviceId)) {
    db.prepare('DELETE FROM admin_remember_tokens WHERE device_id_hash = ?').run(
      hashSessionToken(rawDeviceId.trim())
    );
  }
}

export interface SanitizedEcPublicKeyJwk extends crypto.JsonWebKey {
  kty: 'EC';
  crv: 'P-256';
  x: string;
  y: string;
}

const BASE64URL_RE = /^[A-Za-z0-9_-]{32,128}$/;

export function sanitizeEcPublicKeyJwk(raw: unknown): SanitizedEcPublicKeyJwk | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  // Never accept private key component 'd'
  if ('d' in obj && obj.d !== undefined) return null;
  if (obj.kty !== 'EC' || obj.crv !== 'P-256') return null;
  if (typeof obj.x !== 'string' || typeof obj.y !== 'string') return null;
  if (!BASE64URL_RE.test(obj.x) || !BASE64URL_RE.test(obj.y)) return null;

  const candidate: SanitizedEcPublicKeyJwk = {
    kty: 'EC',
    crv: 'P-256',
    x: obj.x,
    y: obj.y,
  };
  try {
    crypto.createPublicKey({ key: candidate, format: 'jwk' });
    return candidate;
  } catch {
    return null;
  }
}

export function isValidDeviceKeyId(raw: unknown): raw is string {
  return typeof raw === 'string' && /^[a-f0-9-]{16,64}$/i.test(raw.trim());
}

export function revokeDeviceRememberKey(deviceKeyId: unknown) {
  if (!isValidDeviceKeyId(deviceKeyId)) return;
  db.prepare('DELETE FROM device_remember_keys WHERE id = ?').run(deviceKeyId.trim());
}

export function registerDeviceRememberKey(params: {
  userId: string;
  role: 'admin' | 'company' | 'employee';
  companyId: string | null;
  publicKeyJwk: SanitizedEcPublicKeyJwk;
  ttlMs: number;
  previousDeviceKeyId?: unknown;
}): string {
  const deviceKeyId = crypto.randomUUID();
  const now = new Date();
  const nowIso = now.toISOString();
  const expiresAt = new Date(now.getTime() + params.ttlMs).toISOString();

  db.transaction(() => {
    if (isValidDeviceKeyId(params.previousDeviceKeyId)) {
      db.prepare('DELETE FROM device_remember_keys WHERE id = ?').run(
        params.previousDeviceKeyId.trim()
      );
    }
    db.prepare(
      `INSERT INTO device_remember_keys
       (id, user_id, role, company_id, public_key_jwk, expires_at, created_at, last_used_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      deviceKeyId,
      params.userId,
      params.role,
      params.companyId,
      JSON.stringify(params.publicKeyJwk),
      expiresAt,
      nowIso,
      nowIso
    );
  })();

  return deviceKeyId;
}

export interface VerifiedDeviceKeyRecord {
  deviceKeyId: string;
  role: 'admin' | 'company' | 'employee';
  publicKeyJwk: SanitizedEcPublicKeyJwk;
  user: AuthUser;
  company: VerifiedCompanyRememberResult['company'] | null;
}

export function lookupActiveDeviceRememberKey(
  deviceKeyId: unknown,
  expectedRole?: 'admin' | 'company' | 'employee'
): VerifiedDeviceKeyRecord | null {
  if (!isValidDeviceKeyId(deviceKeyId)) return null;
  const cleanId = deviceKeyId.trim();

  const row = db
    .prepare(
      `SELECT dk.id AS device_key_id, dk.role AS key_role, dk.company_id AS key_company_id,
              dk.public_key_jwk, dk.expires_at,
              u.id AS user_id, u.username, u.role AS user_role, u.full_name, u.phone,
              u.is_active, u.company_id AS user_company_id, u.deleted_at AS user_deleted_at,
              c.id AS comp_id, c.company_type, c.name AS comp_name, c.nis_number,
              c.manager_name, c.phone AS comp_phone, c.email AS comp_email,
              c.wilaya_code, c.address, c.is_permanent_client, c.approval_status,
              c.deleted_at AS comp_deleted_at
       FROM device_remember_keys dk
       JOIN users u ON u.id = dk.user_id
       LEFT JOIN companies c ON c.id = dk.company_id
       WHERE dk.id = ?`
    )
    .get(cleanId) as
    | {
        device_key_id: string;
        key_role: 'admin' | 'company' | 'employee';
        key_company_id: string | null;
        public_key_jwk: string;
        expires_at: string;
        user_id: string;
        username: string;
        user_role: UserRole;
        full_name: string;
        phone: string | null;
        is_active: number;
        user_company_id: string | null;
        user_deleted_at: string | null;
        comp_id: string | null;
        company_type: string | null;
        comp_name: string | null;
        nis_number: string | null;
        manager_name: string | null;
        comp_phone: string | null;
        comp_email: string | null;
        wilaya_code: string | null;
        address: string | null;
        is_permanent_client: number | null;
        approval_status: string | null;
        comp_deleted_at: string | null;
      }
    | undefined;

  if (!row) return null;

  if (new Date(row.expires_at).getTime() <= Date.now()) {
    db.prepare('DELETE FROM device_remember_keys WHERE id = ?').run(row.device_key_id);
    return null;
  }

  if (expectedRole && row.key_role !== expectedRole) {
    return null;
  }

  if (row.user_role !== row.key_role || row.is_active !== 1 || row.user_deleted_at) {
    revokeAllUserSessions(row.user_id);
    return null;
  }

  let parsedJwk: SanitizedEcPublicKeyJwk | null = null;
  try {
    parsedJwk = sanitizeEcPublicKeyJwk(JSON.parse(row.public_key_jwk));
  } catch {
    parsedJwk = null;
  }
  if (!parsedJwk) {
    db.prepare('DELETE FROM device_remember_keys WHERE id = ?').run(row.device_key_id);
    return null;
  }

  if (row.key_role === 'company') {
    if (
      !row.key_company_id ||
      row.user_company_id !== row.key_company_id ||
      !row.comp_id ||
      row.approval_status !== 'approved' ||
      row.comp_deleted_at
    ) {
      revokeAllUserSessions(row.user_id);
      return null;
    }

    return {
      deviceKeyId: row.device_key_id,
      role: 'company',
      publicKeyJwk: parsedJwk,
      user: {
        id: row.user_id,
        username: row.username,
        role: 'company',
        full_name: row.full_name,
        phone: row.phone ?? null,
        is_active: row.is_active,
        company_id: row.user_company_id,
      },
      company: {
        id: row.comp_id,
        company_type: row.company_type || 'private',
        name: row.comp_name || row.full_name,
        nis_number: row.nis_number,
        manager_name: row.manager_name || '',
        phone: row.comp_phone || '',
        email: row.comp_email || '',
        wilaya_code: row.wilaya_code || '25',
        address: row.address || '',
        is_permanent_client: row.is_permanent_client ?? 0,
        approval_status: row.approval_status,
      },
    };
  }

  return {
    deviceKeyId: row.device_key_id,
    role: row.key_role === 'admin' ? 'admin' : 'employee',
    publicKeyJwk: parsedJwk,
    user: {
      id: row.user_id,
      username: row.username,
      role: row.key_role === 'admin' ? 'admin' : 'employee',
      full_name: row.full_name,
      phone: row.phone ?? null,
      is_active: row.is_active,
      company_id: null,
    },
    company: null,
  };
}

// Single-use, 60-second cryptographic challenges persisted in SQLite (resilient across restarts)
const DEVICE_CHALLENGE_TTL_MS = 60 * 1000;

export function issueDeviceRememberChallenge(
  deviceKeyId: string
): { challengeId: string; challenge: string } {
  const challengeId = crypto.randomUUID();
  const nonce = crypto.randomBytes(32).toString('base64url');
  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  const expiresAtIso = new Date(now + DEVICE_CHALLENGE_TTL_MS).toISOString();

  db.transaction(() => {
    db.prepare('DELETE FROM device_auth_challenges WHERE expires_at <= ?').run(nowIso);
    db.prepare(
      `INSERT INTO device_auth_challenges (id, device_key_id, nonce, expires_at)
       VALUES (?, ?, ?, ?)`
    ).run(challengeId, deviceKeyId, nonce, expiresAtIso);
  })();

  return { challengeId, challenge: nonce };
}

export function verifyAndConsumeDeviceChallenge(params: {
  deviceKeyId: string;
  challengeId: string;
  signatureBase64: string;
  expectedRole?: 'admin' | 'company' | 'employee';
}): VerifiedDeviceKeyRecord | null {
  const entry = db.transaction(() => {
    const row = db
      .prepare('SELECT id, device_key_id, nonce, expires_at FROM device_auth_challenges WHERE id = ?')
      .get(params.challengeId) as
      | { id: string; device_key_id: string; nonce: string; expires_at: string }
      | undefined;
    if (row) {
      // Single-use: always consume atomically
      db.prepare('DELETE FROM device_auth_challenges WHERE id = ?').run(row.id);
    }
    return row;
  })();

  if (
    !entry ||
    new Date(entry.expires_at).getTime() <= Date.now() ||
    entry.device_key_id !== params.deviceKeyId
  ) {
    return null;
  }

  const record = lookupActiveDeviceRememberKey(params.deviceKeyId, params.expectedRole);
  if (!record) return null;

  let signatureBuf: Buffer;
  try {
    signatureBuf = Buffer.from(params.signatureBase64, 'base64');
  } catch {
    return null;
  }
  if (signatureBuf.length !== 64) return null;

  try {
    const publicKey = crypto.createPublicKey({ key: record.publicKeyJwk, format: 'jwk' });
    const payload = Buffer.from(`see-device-auth:${record.deviceKeyId}:${entry.nonce}`, 'utf8');
    const valid = crypto.verify(
      'sha256',
      payload,
      { key: publicKey, dsaEncoding: 'ieee-p1363' },
      signatureBuf
    );
    if (!valid) return null;
  } catch {
    return null;
  }

  // Slide device key expiration forward on every verified sign-in
  const nextTtlMs =
    record.role === 'admin'
      ? ADMIN_SESSION_TTL_MS
      : record.role === 'employee'
      ? EMPLOYEE_SESSION_TTL_MS
      : COMPANY_REMEMBER_TTL_MS;
  const now = new Date();
  db.prepare(
    `UPDATE device_remember_keys SET expires_at = ?, last_used_at = ? WHERE id = ?`
  ).run(new Date(now.getTime() + nextTtlMs).toISOString(), now.toISOString(), record.deviceKeyId);

  return record;
}

export function extractCookieFromHeader(cookieHeader: string | undefined, name: string): string | null {
  if (!cookieHeader) return null;
  const pairs = cookieHeader.split(';');
  for (const pair of pairs) {
    const idx = pair.indexOf('=');
    if (idx === -1) continue;
    const k = pair.slice(0, idx).trim();
    if (k === name) {
      try {
        return decodeURIComponent(pair.slice(idx + 1).trim());
      } catch {
        return null;
      }
    }
  }
  return null;
}

export function extractTokenFromRequest(req: Request): string | null {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const bearer = authHeader.slice(7).trim();
    if (bearer) return bearer;
  }

  return extractCookieFromHeader(req.headers.cookie, SESSION_COOKIE_NAME);
}

export function authenticateToken(token: string | null): AuthUser | null {
  if (!token || token.length < 32 || token.length > 256) return null;
  const tokenHash = hashSessionToken(token);
  const row = db
    .prepare(
      `SELECT u.id, u.username, u.role, u.full_name, u.phone, u.is_active, u.company_id, u.deleted_at, s.expires_at
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token = ?`
    )
    .get(tokenHash) as (AuthUser & { expires_at: string; deleted_at: string | null }) | undefined;

  if (!row) return null;

  if (new Date(row.expires_at).getTime() <= Date.now()) {
    revokeSession(token);
    return null;
  }

  if (row.is_active !== 1 || row.deleted_at) {
    revokeAllUserSessions(row.id);
    return null;
  }

  return {
    id: row.id,
    username: row.username,
    role: row.role,
    full_name: row.full_name,
    phone: row.phone ?? null,
    is_active: row.is_active,
    company_id: row.company_id,
  };
}

export const ADMIN_PDF_TICKET_TTL_MS = 1000 * 60 * 15; // 15 minutes

let cachedPdfTicketKey: Buffer | null = null;
function getAdminPdfTicketKey(): Buffer {
  if (!cachedPdfTicketKey) {
    cachedPdfTicketKey = deriveVaultScopedKey('see-admin-pdf-ticket-v1');
  }
  return cachedPdfTicketKey;
}

export function createAdminPdfTicket(userId: string): string {
  const payloadObj = {
    u: userId,
    r: 'admin',
    exp: Date.now() + ADMIN_PDF_TICKET_TTL_MS,
  };
  const payloadB64 = Buffer.from(JSON.stringify(payloadObj), 'utf8').toString('base64url');
  const sigB64 = crypto
    .createHmac('sha256', getAdminPdfTicketKey())
    .update(payloadB64)
    .digest('base64url');
  return `${payloadB64}.${sigB64}`;
}

export function verifyAdminPdfTicket(rawTicket: string | null | undefined): AuthUser | null {
  if (typeof rawTicket !== 'string') return null;
  const trimmed = rawTicket.trim();
  const dotIdx = trimmed.indexOf('.');
  if (dotIdx <= 0 || dotIdx !== trimmed.lastIndexOf('.')) return null;

  const payloadB64 = trimmed.slice(0, dotIdx);
  const sigB64 = trimmed.slice(dotIdx + 1);
  if (!payloadB64 || !sigB64 || payloadB64.length > 512 || sigB64.length > 128) return null;

  try {
    const expectedSig = crypto
      .createHmac('sha256', getAdminPdfTicketKey())
      .update(payloadB64)
      .digest();
    const actualSig = Buffer.from(sigB64, 'base64url');
    if (actualSig.length !== expectedSig.length || !crypto.timingSafeEqual(actualSig, expectedSig)) {
      return null;
    }

    const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as {
      u?: unknown;
      r?: unknown;
      exp?: unknown;
    };
    if (
      typeof parsed.u !== 'string' ||
      !parsed.u.trim() ||
      parsed.r !== 'admin' ||
      typeof parsed.exp !== 'number' ||
      parsed.exp <= Date.now()
    ) {
      return null;
    }

    const row = db
      .prepare(
        `SELECT id, username, role, full_name, phone, is_active, company_id, deleted_at
         FROM users
         WHERE id = ?
         LIMIT 1`
      )
      .get(parsed.u) as (AuthUser & { deleted_at: string | null }) | undefined;

    if (!row || row.role !== 'admin' || row.is_active !== 1 || row.deleted_at) {
      return null;
    }

    return {
      id: row.id,
      username: row.username,
      role: row.role,
      full_name: row.full_name,
      phone: row.phone ?? null,
      is_active: row.is_active,
      company_id: row.company_id,
    };
  } catch {
    return null;
  }
}

export function isSameOriginRequest(req: Pick<Request, 'headers'>): boolean {
  const allowedHosts = new Set<string>();
  const xfh = String(req.headers['x-forwarded-host'] || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  const directHost = String(req.headers.host || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  if (xfh) allowedHosts.add(xfh);
  if (directHost) allowedHosts.add(directHost);
  if (allowedHosts.size === 0) return false;

  const origin = req.headers.origin;
  if (typeof origin === 'string' && origin.trim()) {
    try {
      const parsed = new URL(origin);
      return allowedHosts.has(parsed.host.toLowerCase());
    } catch {
      return false;
    }
  }

  const referer = req.headers.referer;
  if (typeof referer === 'string' && referer.trim()) {
    try {
      const parsed = new URL(referer);
      return allowedHosts.has(parsed.host.toLowerCase());
    } catch {
      return false;
    }
  }

  return false;
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export function csrfProtectionMiddleware(req: Request, res: Response, next: NextFunction) {
  if (SAFE_METHODS.has(req.method.toUpperCase())) {
    next();
    return;
  }

  // Login, 2FA verification, and one-time admin bootstrap authenticate via explicit credentials/challenges, never ambient session cookies
  if (
    req.path === '/auth/login' ||
    req.path === '/auth/admin-2fa/verify' ||
    req.path === '/auth/admin-setup'
  ) {
    next();
    return;
  }

  // Requests using an explicit Authorization Bearer token are not vulnerable to ambient cookie CSRF
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    next();
    return;
  }

  const hasSessionCookie = Boolean(extractCookieFromHeader(req.headers.cookie, SESSION_COOKIE_NAME));
  const hasAdminRememberCookie = Boolean(
    extractCookieFromHeader(req.headers.cookie, ADMIN_REMEMBER_COOKIE_NAME)
  );
  const hasCompanyRememberCookie = Boolean(
    extractCookieFromHeader(req.headers.cookie, COMPANY_REMEMBER_COOKIE_NAME)
  );
  const hasEmployeeRememberCookie = Boolean(
    extractCookieFromHeader(req.headers.cookie, EMPLOYEE_REMEMBER_COOKIE_NAME)
  );
  if (
    !hasSessionCookie &&
    !hasAdminRememberCookie &&
    !hasCompanyRememberCookie &&
    !hasEmployeeRememberCookie
  ) {
    next();
    return;
  }

  // If an Origin header is explicitly present, it must always match our host
  if (typeof req.headers.origin === 'string' && req.headers.origin.trim() && !isSameOriginRequest(req)) {
    res.status(403).json({
      error: 'CSRF_ORIGIN_REJECTED',
      messageAr: 'تم رفض الطلب لأسباب أمنية (عدم تطابق المصدر).',
      messageFr: 'Requête rejetée pour des raisons de sécurité (origine non autorisée).',
    });
    return;
  }

  // Cookie-authenticated state-changing requests must originate from the same host or include our custom client header
  const customHeader = req.headers['x-requested-with'];
  if (isSameOriginRequest(req) || customHeader === 'SEE-Client' || customHeader === 'XMLHttpRequest') {
    next();
    return;
  }

  res.status(403).json({
    error: 'CSRF_ORIGIN_REJECTED',
    messageAr: 'تم رفض الطلب لأسباب أمنية (عدم تطابق المصدر).',
    messageFr: 'Requête rejetée pour des raisons de sécurité (origine non autorisée).',
  });
}

export function requireAuth(req: Request, res: Response, next: NextFunction) {
  const token = extractTokenFromRequest(req);
  const user = authenticateToken(token);
  if (!user) {
    res.status(401).json({ error: 'UNAUTHORIZED', message: 'Authentication required' });
    return;
  }
  req.user = user;
  req.sessionToken = token || undefined;
  next();
}

export function requireRole(...roles: UserRole[]) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.user) {
      res.status(401).json({ error: 'UNAUTHORIZED', message: 'Authentication required' });
      return;
    }
    if (!roles.includes(req.user.role)) {
      res.status(403).json({ error: 'FORBIDDEN', message: 'Insufficient permissions' });
      return;
    }
    next();
  };
}

export function getTimestampParts(date = new Date()): { date: string; time: string; iso: string } {
  const iso = date.toISOString();
  // Format local Algeria time (UTC+1) for clear operational logging
  const dzDate = new Date(date.getTime() + 60 * 60 * 1000);
  const yyyy = dzDate.getUTCFullYear();
  const mm = String(dzDate.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dzDate.getUTCDate()).padStart(2, '0');
  const hh = String(dzDate.getUTCHours()).padStart(2, '0');
  const min = String(dzDate.getUTCMinutes()).padStart(2, '0');
  const ss = String(dzDate.getUTCSeconds()).padStart(2, '0');
  return {
    date: `${yyyy}-${mm}-${dd}`,
    time: `${hh}:${min}:${ss}`,
    iso,
  };
}

export function cleanupExpiredSessions(): number {
  const nowIso = new Date().toISOString();
  const info = db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(nowIso);
  db.prepare('DELETE FROM company_remember_tokens WHERE expires_at <= ?').run(nowIso);
  db.prepare('DELETE FROM employee_remember_tokens WHERE expires_at <= ?').run(nowIso);
  db.prepare('DELETE FROM admin_remember_tokens WHERE expires_at <= ?').run(nowIso);
  db.prepare('DELETE FROM device_remember_keys WHERE expires_at <= ?').run(nowIso);
  db.prepare('DELETE FROM device_auth_challenges WHERE expires_at <= ?').run(nowIso);
  db.prepare('DELETE FROM admin_2fa_challenges WHERE expires_at <= ?').run(nowIso);
  return Number(info.changes ?? 0);
}

export const ALLOWED_PAGE_SIZES = [20, 50, 100] as const;
export type AllowedPageSize = (typeof ALLOWED_PAGE_SIZES)[number];

export function parsePaginationParams(
  query: Record<string, unknown>,
  defaultSize: AllowedPageSize = 20
): { page: number; pageSize: AllowedPageSize; offset: number } {
  const rawPage = Number(query.page);
  const page = Number.isFinite(rawPage) && rawPage >= 1 ? Math.floor(rawPage) : 1;

  const rawSize = Number(query.pageSize);
  const pageSize: AllowedPageSize = ALLOWED_PAGE_SIZES.includes(rawSize as AllowedPageSize)
    ? (rawSize as AllowedPageSize)
    : defaultSize;

  return {
    page,
    pageSize,
    offset: (page - 1) * pageSize,
  };
}

export function buildPaginationMeta(page: number, pageSize: number, total: number) {
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const safePage = Math.min(page, totalPages);
  return {
    page: safePage,
    pageSize,
    total,
    totalPages,
  };
}

export function createRateLimiter(options: {
  windowMs: number;
  maxAttempts: number;
  keyGenerator?: (req: Request) => string;
  messageAr?: string;
  messageFr?: string;
}) {
  const MAX_TRACKED_KEYS = 10_000;
  const hits = new Map<string, number[]>();
  const cleanupInterval = setInterval(() => {
    const cutoff = Date.now() - options.windowMs;
    for (const [k, timestamps] of hits.entries()) {
      const fresh = timestamps.filter((t) => t > cutoff);
      if (fresh.length === 0) {
        hits.delete(k);
      } else {
        hits.set(k, fresh);
      }
    }
  }, Math.max(60_000, options.windowMs));
  cleanupInterval.unref?.();

  return (req: Request, res: Response, next: NextFunction) => {
    if (process.env.DISABLE_RATE_LIMIT === 'true' && process.env.NODE_ENV !== 'production') {
      next();
      return;
    }
    const now = Date.now();
    const cutoff = now - options.windowMs;
    const key = options.keyGenerator
      ? options.keyGenerator(req)
      : req.ip || req.socket.remoteAddress || 'unknown';
    const existing = (hits.get(key) || []).filter((t) => t > cutoff);
    if (existing.length >= options.maxAttempts) {
      res.status(429).json({
        error: 'TOO_MANY_REQUESTS',
        messageAr:
          options.messageAr ||
          'عدد المحاولات تجاوز الحد المسموح به مؤقتاً. يرجى الانتظار قليلاً ثم إعادة المحاولة.',
        messageFr:
          options.messageFr ||
          'Trop de tentatives. Veuillez patienter quelques instants avant de réessayer.',
      });
      return;
    }
    if (!hits.has(key) && hits.size >= MAX_TRACKED_KEYS) {
      const firstKey = hits.keys().next().value;
      if (firstKey !== undefined) {
        hits.delete(firstKey);
      }
    }
    existing.push(now);
    hits.set(key, existing);
    next();
  };
}

