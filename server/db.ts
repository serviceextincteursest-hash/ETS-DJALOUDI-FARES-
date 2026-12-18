import crypto from 'crypto';
import fs from 'fs';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import path from 'path';
import { sortCylinderCatalog, sortExtinguisherTypes } from '../src/lib/extinguisherSort.ts';
import { recordSlowQuery } from './monitoring.ts';

const DATA_DIR = process.env.DB_DATA_DIR
  ? path.resolve(process.env.DB_DATA_DIR)
  : path.resolve(process.cwd(), 'data');
const BACKUP_DIR = path.join(DATA_DIR, 'backups');
export const REPORTS_DIR = path.join(DATA_DIR, 'reports');
export const INVOICES_DIR = path.join(DATA_DIR, 'invoices');
export const ASSETS_DIR = path.join(DATA_DIR, 'assets');
export const PERSISTED_ASSETS_DIR = path.resolve(process.cwd(), 'server', 'persisted-assets');
const DB_PATH = path.join(DATA_DIR, 'service_extincteurs.db');

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(BACKUP_DIR, { recursive: true });
fs.mkdirSync(REPORTS_DIR, { recursive: true });
fs.mkdirSync(INVOICES_DIR, { recursive: true });
fs.mkdirSync(ASSETS_DIR, { recursive: true });

const rawDb = new DatabaseSync(DB_PATH);
rawDb.exec('PRAGMA journal_mode = WAL;');
rawDb.exec('PRAGMA synchronous = NORMAL;');
rawDb.exec('PRAGMA busy_timeout = 8000;');
rawDb.exec('PRAGMA foreign_keys = ON;');
rawDb.exec('PRAGMA temp_store = MEMORY;');
rawDb.exec('PRAGMA cache_size = -16000;');
rawDb.exec('PRAGMA mmap_size = 67108864;');
rawDb.exec('PRAGMA wal_autocheckpoint = 1000;');

const SLOW_QUERY_THRESHOLD_MS = Number(process.env.SLOW_QUERY_MS || 50);

function normalizeParams(params: unknown[]): SQLInputValue[] {
  return params.map((p) => (p === undefined ? null : (p as SQLInputValue)));
}

function measureSql<T>(sql: string, fn: () => T): T {
  const start = performance.now();
  try {
    return fn();
  } finally {
    const duration = performance.now() - start;
    if (duration >= SLOW_QUERY_THRESHOLD_MS) {
      recordSlowQuery(duration, sql);
    }
  }
}

export const db = {
  exec(sql: string) {
    return measureSql(sql, () => rawDb.exec(sql));
  },
  prepare(sql: string) {
    const stmt = rawDb.prepare(sql);
    return {
      get(...params: unknown[]) {
        return measureSql(sql, () => stmt.get(...normalizeParams(params)));
      },
      all(...params: unknown[]) {
        return measureSql(sql, () => stmt.all(...normalizeParams(params)));
      },
      run(...params: unknown[]) {
        return measureSql(sql, () => stmt.run(...normalizeParams(params)));
      },
    };
  },
  transaction<T extends (...args: never[]) => unknown>(fn: T): T {
    return ((...args: Parameters<T>) => {
      rawDb.exec('BEGIN IMMEDIATE');
      try {
        const result = fn(...args);
        rawDb.exec('COMMIT');
        return result;
      } catch (err) {
        try {
          rawDb.exec('ROLLBACK');
        } catch {
          // Ignore rollback error if transaction already closed
        }
        throw err;
      }
    }) as T;
  },
  async backup(targetPath: string) {
    const resolvedDir = path.resolve(BACKUP_DIR);
    const resolvedTarget = path.resolve(targetPath);
    if (!resolvedTarget.startsWith(resolvedDir + path.sep)) {
      throw new Error('INVALID_BACKUP_PATH');
    }
    const base = path.basename(resolvedTarget);
    if (!/^backup-[0-9A-Za-z\-]+\.db$/.test(base)) {
      throw new Error('INVALID_BACKUP_FILENAME');
    }
    const escaped = resolvedTarget.replace(/'/g, "''");
    rawDb.exec(`VACUUM INTO '${escaped}'`);
  },
};

export function pingDatabase(): boolean {
  try {
    const row = rawDb.prepare('SELECT 1 AS ok').get() as { ok?: number } | undefined;
    return row?.ok === 1;
  } catch {
    return false;
  }
}

export function closeDatabase(): void {
  try {
    rawDb.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  } catch {
    // Ignore checkpoint error during shutdown
  }
  try {
    rawDb.close();
  } catch {
    // Ignore close error if already closed
  }
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function hashPasswordAsync(password: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const salt = crypto.randomBytes(16).toString('hex');
    crypto.scrypt(password, salt, 64, (err, derived) => {
      if (err) {
        reject(err);
        return;
      }
      resolve(`${salt}:${derived.toString('hex')}`);
    });
  });
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, expectedHex] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

export function verifyPasswordAsync(password: string, storedHash: string): Promise<boolean> {
  return new Promise((resolve) => {
    const parts = storedHash.split(':');
    if (parts.length !== 2) {
      resolve(false);
      return;
    }
    const [salt, expectedHex] = parts;
    const expected = Buffer.from(expectedHex, 'hex');
    crypto.scrypt(password, salt, 64, (err, derived) => {
      if (err || derived.length !== expected.length) {
        resolve(false);
        return;
      }
      resolve(crypto.timingSafeEqual(derived, expected));
    });
  });
}

const ENV_VAULT_SECRET = process.env.CREDENTIAL_VAULT_SECRET?.trim() || '';
const VAULT_KEY_PATH = path.join(DATA_DIR, '.vault.key');

function resolveVaultKey(): Buffer {
  if (ENV_VAULT_SECRET) {
    return crypto.scryptSync(ENV_VAULT_SECRET, 'see-vault-salt-v1', 32);
  }
  try {
    if (fs.existsSync(VAULT_KEY_PATH)) {
      const hex = fs.readFileSync(VAULT_KEY_PATH, 'utf8').trim();
      if (/^[0-9a-f]{64}$/i.test(hex)) {
        return Buffer.from(hex, 'hex');
      }
    }
    const generated = crypto.randomBytes(32);
    fs.writeFileSync(VAULT_KEY_PATH, generated.toString('hex'), { mode: 0o600 });
    if (process.env.NODE_ENV !== 'test') {
      console.warn(
        '[CONFIG NOTICE] CREDENTIAL_VAULT_SECRET is not set; using persistent local key file inside DB_DATA_DIR. Set CREDENTIAL_VAULT_SECRET in production Secrets.'
      );
    }
    return generated;
  } catch {
    return crypto.randomBytes(32);
  }
}

const VAULT_KEY: Buffer = resolveVaultKey();

export function deriveVaultScopedKey(scope: string): Buffer {
  return crypto.createHmac('sha256', VAULT_KEY).update(scope).digest();
}

export function encryptCredentialPassword(plainPassword: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', VAULT_KEY, iv);
  const encrypted = Buffer.concat([cipher.update(plainPassword, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

export function decryptCredentialPassword(storedPayload: string | null | undefined): string | null {
  if (!storedPayload) return null;
  const parts = storedPayload.split(':');
  if (parts.length !== 3) return null;
  try {
    const iv = Buffer.from(parts[0], 'hex');
    const tag = Buffer.from(parts[1], 'hex');
    const encrypted = Buffer.from(parts[2], 'hex');
    const decipher = crypto.createDecipheriv('aes-256-gcm', VAULT_KEY, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}

function normalizeConfiguredTotpSecret(raw: string | undefined): string {
  const cleaned = (raw || '')
    .trim()
    .toUpperCase()
    .replace(/=+$/g, '')
    .replace(/[\s-]+/g, '');
  if (!cleaned) return '';
  if (!/^[A-Z2-7]{16,128}$/.test(cleaned)) {
    if (process.env.NODE_ENV !== 'test') {
      console.warn('[CONFIG WARNING] ADMIN_TOTP_SECRET is not a valid Base32 secret (expected >= 16 A-Z2-7 chars); ignoring env value.');
    }
    return '';
  }
  return cleaned;
}

export const CONFIGURED_ADMIN_USERNAME = process.env.ADMIN_USERNAME?.trim() || 'admin';
export const CONFIGURED_ADMIN_PASSWORD = process.env.ADMIN_INITIAL_PASSWORD?.trim() || '';
export const CONFIGURED_ADMIN_TOTP_SECRET = normalizeConfiguredTotpSecret(process.env.ADMIN_TOTP_SECRET);
export const CONFIGURED_REVEAL_SECRET = process.env.CREDENTIAL_REVEAL_SECRET?.trim() || '';
export const CONFIGURED_DELETE_CONFIRM_CODE = process.env.DELETE_CONFIRM_CODE?.trim() || '';

export function isAdminSetupPendingFlag(): boolean {
  const row = db
    .prepare(`SELECT value FROM app_settings WHERE key = 'admin_setup_pending' LIMIT 1`)
    .get() as { value?: string } | undefined;
  return row?.value === '1';
}

export function clearAdminSetupPendingFlag(): void {
  db.prepare(`DELETE FROM app_settings WHERE key = 'admin_setup_pending'`).run();
}

export function isAdminSetupRequired(): boolean {
  if (isAdminSetupPendingFlag()) return true;
  if (CONFIGURED_ADMIN_PASSWORD) return false;
  const row = db.prepare(`SELECT id FROM users WHERE role = 'admin' LIMIT 1`).get();
  return !row;
}

export function isCylinderOrdersEnabled(): boolean {
  const row = db
    .prepare(`SELECT value FROM app_settings WHERE key = 'cylinder_orders_enabled' LIMIT 1`)
    .get() as { value?: string } | undefined;
  return row ? row.value !== '0' : true;
}

export function setCylinderOrdersEnabled(enabled: boolean): void {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO app_settings (key, value, updated_at)
     VALUES ('cylinder_orders_enabled', ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  ).run(enabled ? '1' : '0', now);
}

export function setStoredRevealSecret(secret: string): void {
  const hash = hashPassword(secret.trim());
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO app_settings (key, value, updated_at)
     VALUES ('reveal_secret_hash', ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  ).run(hash, now);
}

export function setStoredDeleteConfirmCode(code: string): void {
  const hash = hashPassword(code.trim());
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO app_settings (key, value, updated_at)
     VALUES ('delete_confirm_code_hash', ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  ).run(hash, now);
}

export function verifyRevealSecret(candidate: string, adminUserId?: string): boolean {
  const normalized = candidate.trim();
  if (!normalized) return false;

  if (CONFIGURED_REVEAL_SECRET) {
    const a = crypto.createHash('sha256').update(normalized).digest();
    const b = crypto.createHash('sha256').update(CONFIGURED_REVEAL_SECRET).digest();
    return crypto.timingSafeEqual(a, b);
  }

  const stored = db
    .prepare(`SELECT value FROM app_settings WHERE key = 'reveal_secret_hash'`)
    .get() as { value: string } | undefined;

  if (stored?.value) {
    return verifyPassword(normalized, stored.value);
  }

  // Secure fallback when no dedicated reveal secret is configured yet: accept the signed-in admin's own password
  if (adminUserId) {
    const adminRow = db
      .prepare(`SELECT password_hash FROM users WHERE id = ? AND role = 'admin'`)
      .get(adminUserId) as { password_hash: string } | undefined;
    if (adminRow?.password_hash) {
      return verifyPassword(normalized, adminRow.password_hash);
    }
  }

  return false;
}

export function verifyDeleteConfirmCode(candidate: string, adminUserId?: string): boolean {
  const normalized = candidate.trim();
  if (!normalized) return false;

  if (CONFIGURED_DELETE_CONFIRM_CODE) {
    const a = crypto.createHash('sha256').update(normalized).digest();
    const b = crypto.createHash('sha256').update(CONFIGURED_DELETE_CONFIRM_CODE).digest();
    return crypto.timingSafeEqual(a, b);
  }

  const stored = db
    .prepare(`SELECT value FROM app_settings WHERE key = 'delete_confirm_code_hash'`)
    .get() as { value: string } | undefined;

  if (stored?.value) {
    return verifyPassword(normalized, stored.value);
  }

  return verifyRevealSecret(normalized, adminUserId);
}

export function isAdminTotpEnvConfigured(): boolean {
  return Boolean(CONFIGURED_ADMIN_TOTP_SECRET);
}

export function isAdminTotpMisconfigured(): boolean {
  if (CONFIGURED_ADMIN_TOTP_SECRET) return false;
  const enabledRow = db
    .prepare(`SELECT value FROM app_settings WHERE key = 'admin_totp_enabled' LIMIT 1`)
    .get() as { value?: string } | undefined;
  if (enabledRow?.value !== '1') return false;
  const secretRow = db
    .prepare(`SELECT value FROM app_settings WHERE key = 'admin_totp_secret_enc' LIMIT 1`)
    .get() as { value?: string } | undefined;
  return !(secretRow?.value && decryptCredentialPassword(secretRow.value));
}

export function isAdminTotpEnabled(): boolean {
  if (CONFIGURED_ADMIN_TOTP_SECRET) return true;
  const enabledRow = db
    .prepare(`SELECT value FROM app_settings WHERE key = 'admin_totp_enabled' LIMIT 1`)
    .get() as { value?: string } | undefined;
  if (enabledRow?.value !== '1') return false;
  const secretRow = db
    .prepare(`SELECT value FROM app_settings WHERE key = 'admin_totp_secret_enc' LIMIT 1`)
    .get() as { value?: string } | undefined;
  return Boolean(secretRow?.value && decryptCredentialPassword(secretRow.value));
}

export function getAdminTotpMetadata(): {
  enabled: boolean;
  envConfigured: boolean;
  backupCodesRemaining: number;
  updatedAt: string | null;
} {
  const rows = db
    .prepare(
      `SELECT key, value, updated_at FROM app_settings
       WHERE key IN ('admin_totp_enabled', 'admin_totp_secret_enc', 'admin_totp_backup_hashes', 'admin_totp_updated_at')`
    )
    .all() as Array<{ key: string; value: string; updated_at: string }>;

  const map = new Map(rows.map((r) => [r.key, r]));
  const envConfigured = isAdminTotpEnvConfigured();
  const dbEnabled =
    map.get('admin_totp_enabled')?.value === '1' &&
    Boolean(decryptCredentialPassword(map.get('admin_totp_secret_enc')?.value));
  const enabled = envConfigured || dbEnabled;

  let backupCodesRemaining = 0;
  const rawBackups = map.get('admin_totp_backup_hashes')?.value;
  if (enabled && rawBackups) {
    try {
      const parsed = JSON.parse(rawBackups);
      if (Array.isArray(parsed)) {
        backupCodesRemaining = parsed.filter((x) => typeof x === 'string' && x.includes(':')).length;
      }
    } catch {
      backupCodesRemaining = 0;
    }
  }

  return {
    enabled,
    envConfigured,
    backupCodesRemaining,
    updatedAt: map.get('admin_totp_updated_at')?.value ?? map.get('admin_totp_enabled')?.updated_at ?? null,
  };
}

export function getAdminTotpSecret(): string | null {
  if (CONFIGURED_ADMIN_TOTP_SECRET) {
    return CONFIGURED_ADMIN_TOTP_SECRET;
  }
  const row = db
    .prepare(`SELECT value FROM app_settings WHERE key = 'admin_totp_secret_enc' LIMIT 1`)
    .get() as { value?: string } | undefined;
  return decryptCredentialPassword(row?.value);
}

export function getAdminPendingTotpSecret(): string | null {
  const row = db
    .prepare(`SELECT value FROM app_settings WHERE key = 'admin_totp_pending_secret_enc' LIMIT 1`)
    .get() as { value?: string } | undefined;
  return decryptCredentialPassword(row?.value);
}

export function setAdminPendingTotpSecret(secretBase32: string): void {
  const now = new Date().toISOString();
  const encrypted = encryptCredentialPassword(secretBase32);
  db.prepare(
    `INSERT INTO app_settings (key, value, updated_at)
     VALUES ('admin_totp_pending_secret_enc', ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  ).run(encrypted, now);
}

export function getAdminTotpLastStep(): number | null {
  const row = db
    .prepare(`SELECT value FROM app_settings WHERE key = 'admin_totp_last_step' LIMIT 1`)
    .get() as { value?: string } | undefined;
  if (!row?.value) return null;
  const parsed = Number(row.value);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : null;
}

export function setAdminTotpLastStep(step: number): void {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO app_settings (key, value, updated_at)
     VALUES ('admin_totp_last_step', ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  ).run(String(step), now);
}

export function enableAdminTotpConfig(params: {
  secretBase32: string;
  backupCodeHashes: string[];
  acceptedStep: number;
}): void {
  const now = new Date().toISOString();
  const encrypted = encryptCredentialPassword(params.secretBase32);
  const upsert = db.prepare(
    `INSERT INTO app_settings (key, value, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  );
  db.transaction(() => {
    upsert.run('admin_totp_secret_enc', encrypted, now);
    upsert.run('admin_totp_enabled', '1', now);
    upsert.run('admin_totp_backup_hashes', JSON.stringify(params.backupCodeHashes), now);
    upsert.run('admin_totp_last_step', String(params.acceptedStep), now);
    upsert.run('admin_totp_updated_at', now, now);
    db.prepare(`DELETE FROM app_settings WHERE key = 'admin_totp_pending_secret_enc'`).run();
  })();
}

export function setAdminTotpBackupHashes(backupCodeHashes: string[]): void {
  const now = new Date().toISOString();
  const upsert = db.prepare(
    `INSERT INTO app_settings (key, value, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  );
  upsert.run('admin_totp_backup_hashes', JSON.stringify(backupCodeHashes), now);
  upsert.run('admin_totp_updated_at', now, now);
}

export function getAdminTotpBackupHashes(): string[] {
  const row = db
    .prepare(`SELECT value FROM app_settings WHERE key = 'admin_totp_backup_hashes' LIMIT 1`)
    .get() as { value?: string } | undefined;
  if (!row?.value) return [];
  try {
    const parsed = JSON.parse(row.value);
    return Array.isArray(parsed) ? parsed.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export function disableAdminTotpConfig(): void {
  const now = new Date().toISOString();
  db.transaction(() => {
    db.prepare(
      `DELETE FROM app_settings
       WHERE key IN ('admin_totp_secret_enc', 'admin_totp_pending_secret_enc', 'admin_totp_backup_hashes', 'admin_totp_last_step')`
    ).run();
    db.prepare(
      `INSERT INTO app_settings (key, value, updated_at)
       VALUES ('admin_totp_enabled', '0', ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
    ).run(now);
    db.prepare(
      `INSERT INTO app_settings (key, value, updated_at)
       VALUES ('admin_totp_updated_at', ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
    ).run(now, now);
  })();
}

export function initDatabase() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('admin', 'company', 'employee')),
      full_name TEXT NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 1,
      company_id TEXT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS companies (
      id TEXT PRIMARY KEY,
      user_id TEXT UNIQUE NULL,
      company_type TEXT NOT NULL CHECK(company_type IN ('public', 'private')),
      name TEXT NOT NULL,
      nis_number TEXT NULL,
      manager_name TEXT NOT NULL,
      phone TEXT NOT NULL,
      email TEXT NOT NULL,
      wilaya_code TEXT NOT NULL,
      address TEXT NOT NULL,
      extinguisher_tier TEXT NULL CHECK(extinguisher_tier IN ('constantine', '25_plus', 'under_25') OR extinguisher_tier IS NULL),
      approval_status TEXT NOT NULL DEFAULT 'pending' CHECK(approval_status IN ('pending', 'approved', 'rejected')),
      is_permanent_client INTEGER NOT NULL DEFAULT 0,
      rejection_reason TEXT NULL,
      admin_internal_notes TEXT NULL,
      admin_internal_notes_updated_at TEXT NULL,
      created_at TEXT NOT NULL,
      approved_at TEXT NULL
    );

    CREATE TABLE IF NOT EXISTS orders (
      id TEXT PRIMARY KEY,
      serial_number TEXT UNIQUE NOT NULL,
      company_id TEXT NOT NULL REFERENCES companies(id),
      assigned_employee_id TEXT NULL REFERENCES users(id),
      truck_number TEXT NULL,
      approximate_count INTEGER NOT NULL,
      actual_count INTEGER NULL,
      nearest_expiry_date TEXT NULL,
      status TEXT NOT NULL DEFAULT 'awaiting_confirmation' CHECK(
        status IN (
          'awaiting_confirmation',
          'awaiting_collection',
          'collected',
          'in_maintenance',
          'maintenance_completed',
          'delivered'
        )
      ),
      payment_status TEXT NOT NULL DEFAULT 'unpaid' CHECK(payment_status IN ('unpaid', 'paid')),
      amount_dzd REAL NULL,
      payment_confirmed_at TEXT NULL,
      delivered_at TEXT NULL,
      periodic_due_date TEXT NULL,
      periodic_alert_date TEXT NULL,
      periodic_order_created INTEGER NOT NULL DEFAULT 0,
      created_by_role TEXT NOT NULL CHECK(created_by_role IN ('company', 'admin')),
      notes TEXT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS order_status_logs (
      id TEXT PRIMARY KEY,
      order_id TEXT NOT NULL REFERENCES orders(id),
      changed_by_user_id TEXT NOT NULL REFERENCES users(id),
      changed_by_name TEXT NOT NULL,
      changed_by_role TEXT NOT NULL,
      previous_status TEXT NULL,
      new_status TEXT NOT NULL,
      is_undo INTEGER NOT NULL DEFAULT 0,
      note TEXT NULL,
      changed_at_date TEXT NOT NULL,
      changed_at_time TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL CHECK(type IN ('company_request', 'maintenance_request', 'periodic_due', 'system')),
      title_ar TEXT NOT NULL,
      title_fr TEXT NOT NULL,
      message_ar TEXT NOT NULL,
      message_fr TEXT NOT NULL,
      company_id TEXT NULL,
      order_id TEXT NULL,
      metadata_json TEXT NULL,
      is_read INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS email_dispatches (
      id TEXT PRIMARY KEY,
      recipient_email TEXT NOT NULL,
      company_name TEXT NOT NULL,
      subject TEXT NOT NULL,
      generated_username TEXT NOT NULL,
      delivery_mode TEXT NOT NULL,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id),
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_orders_company ON orders(company_id);
    CREATE INDEX IF NOT EXISTS idx_orders_company_status_created ON orders(company_id, status, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_orders_employee ON orders(assigned_employee_id);
    CREATE INDEX IF NOT EXISTS idx_orders_emp_status_updated ON orders(assigned_employee_id, status, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_orders_status_created ON orders(status, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_orders_payment_created ON orders(payment_status, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_orders_created_at ON orders(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_orders_periodic_due
      ON orders(periodic_alert_date)
      WHERE status = 'delivered' AND periodic_order_created = 0 AND periodic_alert_date IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_logs_order_created ON order_status_logs(order_id, created_at ASC);
    CREATE INDEX IF NOT EXISTS idx_logs_user_created ON order_status_logs(changed_by_user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
    CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);
    CREATE INDEX IF NOT EXISTS idx_companies_approval_created ON companies(approval_status, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_users_role_active_created ON users(role, is_active, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_users_company_id ON users(company_id);
    CREATE INDEX IF NOT EXISTS idx_notifications_read_created ON notifications(is_read, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_notifications_order_type ON notifications(order_id, type);
    CREATE INDEX IF NOT EXISTS idx_dispatches_created ON email_dispatches(created_at DESC);
  `);

  // Safe migration: add encrypted_password, phone, deleted_at, deleted_by columns on users
  const userColumns = db.prepare('PRAGMA table_info(users)').all() as Array<{ name: string }>;
  if (!userColumns.some((col) => col.name === 'encrypted_password')) {
    db.exec('ALTER TABLE users ADD COLUMN encrypted_password TEXT NULL');
  }
  if (!userColumns.some((col) => col.name === 'phone')) {
    db.exec('ALTER TABLE users ADD COLUMN phone TEXT NULL');
  }
  if (!userColumns.some((col) => col.name === 'deleted_at')) {
    db.exec('ALTER TABLE users ADD COLUMN deleted_at TEXT NULL');
  }
  if (!userColumns.some((col) => col.name === 'deleted_by')) {
    db.exec('ALTER TABLE users ADD COLUMN deleted_by TEXT NULL');
  }

  // Safe migration: add is_test, deleted_at, deleted_by on companies
  const companyColumns = db.prepare('PRAGMA table_info(companies)').all() as Array<{ name: string }>;
  if (!companyColumns.some((col) => col.name === 'is_test')) {
    db.exec('ALTER TABLE companies ADD COLUMN is_test INTEGER NOT NULL DEFAULT 0');
  }
  if (!companyColumns.some((col) => col.name === 'deleted_at')) {
    db.exec('ALTER TABLE companies ADD COLUMN deleted_at TEXT NULL');
  }
  if (!companyColumns.some((col) => col.name === 'deleted_by')) {
    db.exec('ALTER TABLE companies ADD COLUMN deleted_by TEXT NULL');
  }
  if (!companyColumns.some((col) => col.name === 'admin_internal_notes')) {
    db.exec('ALTER TABLE companies ADD COLUMN admin_internal_notes TEXT NULL');
  }
  if (!companyColumns.some((col) => col.name === 'admin_internal_notes_updated_at')) {
    db.exec('ALTER TABLE companies ADD COLUMN admin_internal_notes_updated_at TEXT NULL');
  }

  // Safe migration: add deleted_at, deleted_by, is_disabled on orders
  const orderColumns = db.prepare('PRAGMA table_info(orders)').all() as Array<{ name: string }>;
  if (!orderColumns.some((col) => col.name === 'deleted_at')) {
    db.exec('ALTER TABLE orders ADD COLUMN deleted_at TEXT NULL');
  }
  if (!orderColumns.some((col) => col.name === 'deleted_by')) {
    db.exec('ALTER TABLE orders ADD COLUMN deleted_by TEXT NULL');
  }
  if (!orderColumns.some((col) => col.name === 'is_disabled')) {
    db.exec('ALTER TABLE orders ADD COLUMN is_disabled INTEGER NOT NULL DEFAULT 0');
  }

  // Safe one-time migration: remove legacy hardcoded CHECK(truck_number IN ('001', '002')) on orders
  // and clear the two legacy hardcoded trucks so only admin-managed trucks from `trucks` are used.
  const ordersTableDef = db
    .prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'orders'`)
    .get() as { sql?: string } | undefined;
  if (ordersTableDef?.sql && ordersTableDef.sql.includes(`'001', '002'`)) {
    db.exec('PRAGMA foreign_keys = OFF;');
    try {
      db.transaction(() => {
        db.exec(`
          CREATE TABLE orders_migrated (
            id TEXT PRIMARY KEY,
            serial_number TEXT UNIQUE NOT NULL,
            company_id TEXT NOT NULL REFERENCES companies(id),
            assigned_employee_id TEXT NULL REFERENCES users(id),
            truck_number TEXT NULL,
            approximate_count INTEGER NOT NULL,
            actual_count INTEGER NULL,
            nearest_expiry_date TEXT NULL,
            status TEXT NOT NULL DEFAULT 'awaiting_confirmation' CHECK(
              status IN (
                'awaiting_confirmation',
                'awaiting_collection',
                'collected',
                'in_maintenance',
                'maintenance_completed',
                'delivered'
              )
            ),
            payment_status TEXT NOT NULL DEFAULT 'unpaid' CHECK(payment_status IN ('unpaid', 'paid')),
            amount_dzd REAL NULL,
            payment_confirmed_at TEXT NULL,
            delivered_at TEXT NULL,
            periodic_due_date TEXT NULL,
            periodic_alert_date TEXT NULL,
            periodic_order_created INTEGER NOT NULL DEFAULT 0,
            created_by_role TEXT NOT NULL CHECK(created_by_role IN ('company', 'admin')),
            notes TEXT NULL,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            deleted_at TEXT NULL,
            deleted_by TEXT NULL,
            is_disabled INTEGER NOT NULL DEFAULT 0
          );

          INSERT INTO orders_migrated (
            id, serial_number, company_id, assigned_employee_id, truck_number,
            approximate_count, actual_count, nearest_expiry_date, status,
            payment_status, amount_dzd, payment_confirmed_at, delivered_at,
            periodic_due_date, periodic_alert_date, periodic_order_created,
            created_by_role, notes, created_at, updated_at,
            deleted_at, deleted_by, is_disabled
          )
          SELECT
            id, serial_number, company_id, assigned_employee_id, NULL,
            approximate_count, actual_count, nearest_expiry_date, status,
            payment_status, amount_dzd, payment_confirmed_at, delivered_at,
            periodic_due_date, periodic_alert_date, periodic_order_created,
            created_by_role, notes, created_at, updated_at,
            deleted_at, deleted_by, is_disabled
          FROM orders;

          DROP TABLE orders;
          ALTER TABLE orders_migrated RENAME TO orders;

          CREATE INDEX IF NOT EXISTS idx_orders_company ON orders(company_id);
          CREATE INDEX IF NOT EXISTS idx_orders_company_status_created ON orders(company_id, status, created_at DESC);
          CREATE INDEX IF NOT EXISTS idx_orders_employee ON orders(assigned_employee_id);
          CREATE INDEX IF NOT EXISTS idx_orders_emp_status_updated ON orders(assigned_employee_id, status, updated_at DESC);
          CREATE INDEX IF NOT EXISTS idx_orders_status_created ON orders(status, created_at DESC);
          CREATE INDEX IF NOT EXISTS idx_orders_payment_created ON orders(payment_status, created_at DESC);
          CREATE INDEX IF NOT EXISTS idx_orders_created_at ON orders(created_at DESC);
          CREATE INDEX IF NOT EXISTS idx_orders_periodic_due
            ON orders(periodic_alert_date)
            WHERE status = 'delivered' AND periodic_order_created = 0 AND periodic_alert_date IS NOT NULL;
        `);
      })();
    } finally {
      db.exec('PRAGMA foreign_keys = ON;');
    }
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS trucks (
      id TEXT PRIMARY KEY,
      seq_number INTEGER UNIQUE NOT NULL,
      truck_number TEXT UNIQUE NOT NULL,
      brand TEXT NOT NULL,
      name TEXT NOT NULL,
      plate_number TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_trucks_seq ON trucks(seq_number ASC);

    CREATE INDEX IF NOT EXISTS idx_companies_test_created ON companies(is_test, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_companies_deleted_at ON companies(deleted_at);
    CREATE INDEX IF NOT EXISTS idx_users_deleted_at ON users(deleted_at);
    CREATE INDEX IF NOT EXISTS idx_orders_deleted_at ON orders(deleted_at);
  `);

  try {
    db.exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_companies_unique_active_email
        ON companies(LOWER(TRIM(email)))
        WHERE deleted_at IS NULL AND approval_status IN ('pending', 'approved');
    `);
  } catch {
    // Preserve boot compatibility if legacy rows already exist before manual cleanup
  }

  db.exec(`

    CREATE TABLE IF NOT EXISTS cylinder_catalog (
      code TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      category TEXT NOT NULL CHECK(category IN ('poudre', 'co2', 'eau')),
      price_dzd REAL NOT NULL DEFAULT 0,
      is_available INTEGER NOT NULL DEFAULT 1,
      sort_order INTEGER NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS cylinder_orders (
      id TEXT PRIMARY KEY,
      serial_number TEXT UNIQUE NOT NULL,
      company_id TEXT NOT NULL REFERENCES companies(id),
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'confirmed', 'rejected')),
      payment_status TEXT NOT NULL DEFAULT 'unpaid' CHECK(payment_status IN ('unpaid', 'paid')),
      delivery_status TEXT NOT NULL DEFAULT 'not_delivered' CHECK(delivery_status IN ('not_delivered', 'delivered')),
      delivered_at TEXT NULL,
      total_amount_dzd REAL NOT NULL DEFAULT 0,
      total_quantity INTEGER NOT NULL DEFAULT 0,
      delivery_worker_id TEXT NULL REFERENCES users(id),
      delivery_worker_name TEXT NULL,
      confirmed_at TEXT NULL,
      rejected_at TEXT NULL,
      rejection_reason TEXT NULL,
      payment_confirmed_at TEXT NULL,
      notes TEXT NULL,
      deleted_at TEXT NULL,
      deleted_by TEXT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS cylinder_order_items (
      id TEXT PRIMARY KEY,
      cylinder_order_id TEXT NOT NULL REFERENCES cylinder_orders(id) ON DELETE CASCADE,
      catalog_code TEXT NOT NULL,
      cylinder_name TEXT NOT NULL,
      category TEXT NOT NULL,
      quantity INTEGER NOT NULL,
      unit_price_dzd REAL NOT NULL,
      line_total_dzd REAL NOT NULL
    );

    CREATE TABLE IF NOT EXISTS cylinder_order_logs (
      id TEXT PRIMARY KEY,
      cylinder_order_id TEXT NOT NULL REFERENCES cylinder_orders(id) ON DELETE CASCADE,
      changed_by_user_id TEXT NULL,
      changed_by_name TEXT NOT NULL,
      changed_by_role TEXT NOT NULL CHECK(changed_by_role IN ('admin', 'employee', 'company')),
      action TEXT NOT NULL,
      summary TEXT NOT NULL,
      changed_at_date TEXT NOT NULL,
      changed_at_time TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_cylinder_orders_company_created ON cylinder_orders(company_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_cylinder_orders_status_created ON cylinder_orders(status, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_cylinder_orders_payment_created ON cylinder_orders(payment_status, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_cylinder_orders_deleted_at ON cylinder_orders(deleted_at);
    CREATE INDEX IF NOT EXISTS idx_cylinder_order_items_order ON cylinder_order_items(cylinder_order_id);
    CREATE INDEX IF NOT EXISTS idx_cylinder_order_logs_order ON cylinder_order_logs(cylinder_order_id, created_at ASC);

    CREATE TABLE IF NOT EXISTS company_remember_tokens (
      id TEXT PRIMARY KEY,
      token_hash TEXT UNIQUE NOT NULL,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      device_id_hash TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      last_used_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_company_remember_user ON company_remember_tokens(user_id);
    CREATE INDEX IF NOT EXISTS idx_company_remember_device ON company_remember_tokens(device_id_hash);
    CREATE INDEX IF NOT EXISTS idx_company_remember_expires ON company_remember_tokens(expires_at);

    CREATE TABLE IF NOT EXISTS device_remember_keys (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      role TEXT NOT NULL CHECK(role IN ('admin', 'company', 'employee')),
      company_id TEXT NULL REFERENCES companies(id) ON DELETE CASCADE,
      public_key_jwk TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      last_used_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_device_remember_keys_user ON device_remember_keys(user_id);
    CREATE INDEX IF NOT EXISTS idx_device_remember_keys_expires ON device_remember_keys(expires_at);

    CREATE TABLE IF NOT EXISTS employee_remember_tokens (
      id TEXT PRIMARY KEY,
      token_hash TEXT UNIQUE NOT NULL,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      device_id_hash TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      last_used_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_employee_remember_user ON employee_remember_tokens(user_id);
    CREATE INDEX IF NOT EXISTS idx_employee_remember_device ON employee_remember_tokens(device_id_hash);
    CREATE INDEX IF NOT EXISTS idx_employee_remember_expires ON employee_remember_tokens(expires_at);

    CREATE TABLE IF NOT EXISTS admin_remember_tokens (
      id TEXT PRIMARY KEY,
      token_hash TEXT UNIQUE NOT NULL,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      device_id_hash TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      last_used_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_admin_remember_user ON admin_remember_tokens(user_id);
    CREATE INDEX IF NOT EXISTS idx_admin_remember_device ON admin_remember_tokens(device_id_hash);
    CREATE INDEX IF NOT EXISTS idx_admin_remember_expires ON admin_remember_tokens(expires_at);

    CREATE TABLE IF NOT EXISTS device_auth_challenges (
      id TEXT PRIMARY KEY,
      device_key_id TEXT NOT NULL,
      nonce TEXT NOT NULL,
      expires_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_device_auth_challenges_expires ON device_auth_challenges(expires_at);

    CREATE TABLE IF NOT EXISTS admin_2fa_challenges (
      id TEXT PRIMARY KEY,
      token_hash TEXT UNIQUE NOT NULL,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      remember_device INTEGER NOT NULL DEFAULT 1,
      attempts INTEGER NOT NULL DEFAULT 0,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_admin_2fa_challenges_expires ON admin_2fa_challenges(expires_at);
    CREATE INDEX IF NOT EXISTS idx_admin_2fa_challenges_user ON admin_2fa_challenges(user_id);

    CREATE TABLE IF NOT EXISTS company_complaints (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      message TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open', 'resolved')),
      created_at TEXT NOT NULL,
      resolved_at TEXT NULL,
      resolved_by_user_id TEXT NULL REFERENCES users(id) ON DELETE SET NULL,
      resolved_by_name TEXT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_company_complaints_status_created
      ON company_complaints(status, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_company_complaints_company_created
      ON company_complaints(company_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS maintenance_reports (
      id TEXT PRIMARY KEY,
      order_id TEXT UNIQUE NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      order_serial_number TEXT NOT NULL,
      company_name TEXT NOT NULL,
      company_phone TEXT NOT NULL,
      company_email TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft', 'sent')),
      replaced_parts_json TEXT NOT NULL DEFAULT '[]',
      unserviceable_enabled INTEGER NOT NULL DEFAULT 0,
      unserviceable_count INTEGER NOT NULL DEFAULT 0,
      report_date TEXT NOT NULL,
      pdf_display_filename TEXT NULL,
      pdf_storage_filename TEXT NULL,
      pdf_size_bytes INTEGER NULL,
      admin_seen_at TEXT NULL,
      created_by_user_id TEXT NULL REFERENCES users(id) ON DELETE SET NULL,
      created_by_name TEXT NULL,
      sent_by_user_id TEXT NULL REFERENCES users(id) ON DELETE SET NULL,
      sent_by_name TEXT NULL,
      sent_at TEXT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_maintenance_reports_status_sent
      ON maintenance_reports(status, sent_at DESC);
    CREATE INDEX IF NOT EXISTS idx_maintenance_reports_company
      ON maintenance_reports(company_id);
    CREATE INDEX IF NOT EXISTS idx_maintenance_reports_order
      ON maintenance_reports(order_id);

    CREATE TABLE IF NOT EXISTS payment_reminder_dispatches (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      company_name TEXT NOT NULL,
      wilaya_code TEXT NOT NULL,
      company_phone TEXT NOT NULL,
      recipient_email TEXT NOT NULL,
      target_kind TEXT NOT NULL CHECK(target_kind IN ('maintenance', 'cylinder')),
      order_id TEXT NOT NULL,
      serial_number TEXT NOT NULL,
      amount_dzd REAL NULL,
      subject TEXT NOT NULL,
      delivery_mode TEXT NOT NULL,
      status TEXT NOT NULL,
      sent_by_name TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_payment_reminders_created
      ON payment_reminder_dispatches(created_at DESC);

    CREATE TABLE IF NOT EXISTS invoice_extinguisher_types (
      id TEXT PRIMARY KEY,
      name TEXT UNIQUE NOT NULL,
      sort_order INTEGER NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_invoice_types_active_sort
      ON invoice_extinguisher_types(is_active, sort_order ASC, created_at ASC);

    CREATE TABLE IF NOT EXISTS invoices (
      id TEXT PRIMARY KEY,
      invoice_number TEXT UNIQUE NOT NULL,
      order_id TEXT UNIQUE NULL REFERENCES orders(id) ON DELETE CASCADE,
      cylinder_order_id TEXT UNIQUE NULL REFERENCES cylinder_orders(id) ON DELETE CASCADE,
      order_source TEXT NOT NULL DEFAULT 'maintenance' CHECK(order_source IN ('maintenance', 'cylinder_sale')),
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      operation_type TEXT NOT NULL CHECK(operation_type IN ('maintenance', 'sale')),
      status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft', 'sent')),
      tax_mode TEXT NOT NULL DEFAULT 'ttc' CHECK(tax_mode IN ('ttc', 'ht')),
      tva_rate REAL NOT NULL DEFAULT 19,
      items_json TEXT NOT NULL DEFAULT '[]',
      montant_ht_centimes INTEGER NOT NULL DEFAULT 0,
      tva_centimes INTEGER NOT NULL DEFAULT 0,
      total_ttc_centimes INTEGER NOT NULL DEFAULT 0,
      amount_words_fr TEXT NOT NULL DEFAULT '',
      invoice_date TEXT NOT NULL,
      has_date INTEGER NOT NULL DEFAULT 1,
      manual_number_set INTEGER NOT NULL DEFAULT 0,
      company_name TEXT NOT NULL,
      company_address TEXT NOT NULL,
      company_wilaya TEXT NOT NULL,
      company_email TEXT NOT NULL,
      pdf_display_filename TEXT NULL,
      pdf_storage_filename TEXT NULL,
      pdf_size_bytes INTEGER NULL,
      admin_seen_at TEXT NULL,
      created_by_user_id TEXT NULL REFERENCES users(id) ON DELETE SET NULL,
      created_by_name TEXT NULL,
      sent_by_user_id TEXT NULL REFERENCES users(id) ON DELETE SET NULL,
      sent_by_name TEXT NULL,
      sent_at TEXT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      CHECK (
        (order_source = 'maintenance' AND order_id IS NOT NULL AND cylinder_order_id IS NULL AND operation_type = 'maintenance')
        OR
        (order_source = 'cylinder_sale' AND cylinder_order_id IS NOT NULL AND order_id IS NULL AND operation_type = 'sale')
      )
    );

    CREATE INDEX IF NOT EXISTS idx_invoices_order ON invoices(order_id);
    CREATE INDEX IF NOT EXISTS idx_invoices_company ON invoices(company_id);
    CREATE INDEX IF NOT EXISTS idx_invoices_status_created ON invoices(status, created_at DESC);

    CREATE TABLE IF NOT EXISTS invoice_items (
      id TEXT PRIMARY KEY,
      invoice_id TEXT NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
      ref_num INTEGER NOT NULL,
      extinguisher_type_id TEXT NOT NULL,
      type_name TEXT NOT NULL,
      quantity INTEGER NOT NULL,
      unit_price_centimes INTEGER NOT NULL,
      line_total_centimes INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_invoice_items_invoice ON invoice_items(invoice_id, ref_num ASC);

    CREATE TABLE IF NOT EXISTS financial_papers (
      id TEXT PRIMARY KEY,
      document_kind TEXT NOT NULL CHECK(document_kind IN ('invoice', 'proforma')),
      category TEXT NOT NULL CHECK(category IN ('maintenance', 'sale', 'other')),
      invoice_number TEXT NULL,
      tax_mode TEXT NOT NULL DEFAULT 'ttc' CHECK(tax_mode IN ('ttc', 'ht')),
      tva_rate REAL NOT NULL DEFAULT 19,
      items_json TEXT NOT NULL DEFAULT '[]',
      montant_ht_centimes INTEGER NOT NULL DEFAULT 0,
      tva_centimes INTEGER NOT NULL DEFAULT 0,
      total_ttc_centimes INTEGER NOT NULL DEFAULT 0,
      amount_words_fr TEXT NOT NULL DEFAULT '',
      has_date INTEGER NOT NULL DEFAULT 0,
      invoice_date TEXT NOT NULL DEFAULT '',
      company_name TEXT NOT NULL,
      company_address TEXT NOT NULL,
      pdf_display_filename TEXT NULL,
      pdf_storage_filename TEXT NULL,
      pdf_size_bytes INTEGER NULL,
      created_by_user_id TEXT NULL REFERENCES users(id) ON DELETE SET NULL,
      created_by_name TEXT NULL,
      is_edited INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      CHECK (
        (document_kind = 'proforma' AND (invoice_number IS NULL OR invoice_number = ''))
        OR
        (document_kind = 'invoice' AND invoice_number IS NOT NULL AND invoice_number != '')
      )
    );

    CREATE INDEX IF NOT EXISTS idx_financial_papers_created ON financial_papers(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_financial_papers_kind_created ON financial_papers(document_kind, created_at DESC);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_financial_papers_invoice_number_unique
      ON financial_papers(invoice_number)
      WHERE document_kind = 'invoice' AND invoice_number IS NOT NULL AND invoice_number != '';

    CREATE TABLE IF NOT EXISTS debts_receivables (
      id TEXT PRIMARY KEY,
      entry_type TEXT NOT NULL CHECK(entry_type IN ('debt', 'receivable')),
      party_name TEXT NOT NULL,
      entry_date TEXT NOT NULL,
      items_json TEXT NOT NULL DEFAULT '[]',
      items_count INTEGER NOT NULL DEFAULT 0,
      total_quantity INTEGER NOT NULL DEFAULT 0,
      known_total_centimes INTEGER NOT NULL DEFAULT 0,
      unpriced_items_count INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'settled')),
      is_edited INTEGER NOT NULL DEFAULT 0,
      created_by_user_id TEXT NULL REFERENCES users(id) ON DELETE SET NULL,
      created_by_name TEXT NULL,
      settled_at TEXT NULL,
      settled_by_user_id TEXT NULL REFERENCES users(id) ON DELETE SET NULL,
      settled_by_name TEXT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_debts_receivables_type_status_date
      ON debts_receivables(entry_type, status, entry_date DESC, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_debts_receivables_status_created
      ON debts_receivables(status, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_debts_receivables_date
      ON debts_receivables(entry_date DESC, created_at DESC);
  `);

  // Safe migration: upgrade existing invoices table to support nullable order_id + cylinder_order_id
  const invoiceCols = db.prepare(`PRAGMA table_info('invoices')`).all() as Array<{ name: string }>;
  if (invoiceCols.length > 0 && !invoiceCols.some((c) => c.name === 'cylinder_order_id')) {
    db.exec('PRAGMA foreign_keys = OFF;');
    try {
      db.transaction(() => {
        db.exec(`
          CREATE TABLE invoices_migrated (
            id TEXT PRIMARY KEY,
            invoice_number TEXT UNIQUE NOT NULL,
            order_id TEXT UNIQUE NULL REFERENCES orders(id) ON DELETE CASCADE,
            cylinder_order_id TEXT UNIQUE NULL REFERENCES cylinder_orders(id) ON DELETE CASCADE,
            order_source TEXT NOT NULL DEFAULT 'maintenance' CHECK(order_source IN ('maintenance', 'cylinder_sale')),
            company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
            operation_type TEXT NOT NULL CHECK(operation_type IN ('maintenance', 'sale')),
            status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft', 'sent')),
            tax_mode TEXT NOT NULL DEFAULT 'ttc' CHECK(tax_mode IN ('ttc', 'ht')),
            tva_rate REAL NOT NULL DEFAULT 19,
            items_json TEXT NOT NULL DEFAULT '[]',
            montant_ht_centimes INTEGER NOT NULL DEFAULT 0,
            tva_centimes INTEGER NOT NULL DEFAULT 0,
            total_ttc_centimes INTEGER NOT NULL DEFAULT 0,
            amount_words_fr TEXT NOT NULL DEFAULT '',
            invoice_date TEXT NOT NULL,
            company_name TEXT NOT NULL,
            company_address TEXT NOT NULL,
            company_wilaya TEXT NOT NULL,
            company_email TEXT NOT NULL,
            pdf_display_filename TEXT NULL,
            pdf_storage_filename TEXT NULL,
            pdf_size_bytes INTEGER NULL,
            created_by_user_id TEXT NULL REFERENCES users(id) ON DELETE SET NULL,
            created_by_name TEXT NULL,
            sent_by_user_id TEXT NULL REFERENCES users(id) ON DELETE SET NULL,
            sent_by_name TEXT NULL,
            sent_at TEXT NULL,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            CHECK (
              (order_source = 'maintenance' AND order_id IS NOT NULL AND cylinder_order_id IS NULL AND operation_type = 'maintenance')
              OR
              (order_source = 'cylinder_sale' AND cylinder_order_id IS NOT NULL AND order_id IS NULL AND operation_type = 'sale')
            )
          );
          INSERT INTO invoices_migrated (
            id, invoice_number, order_id, cylinder_order_id, order_source, company_id,
            operation_type, status, tax_mode, tva_rate, items_json,
            montant_ht_centimes, tva_centimes, total_ttc_centimes, amount_words_fr,
            invoice_date, company_name, company_address, company_wilaya, company_email,
            pdf_display_filename, pdf_storage_filename, pdf_size_bytes,
            created_by_user_id, created_by_name, sent_by_user_id, sent_by_name,
            sent_at, created_at, updated_at
          )
          SELECT
            id, invoice_number, order_id, NULL, 'maintenance', company_id,
            'maintenance', status, tax_mode, tva_rate, items_json,
            montant_ht_centimes, tva_centimes, total_ttc_centimes, amount_words_fr,
            invoice_date, company_name, company_address, company_wilaya, company_email,
            pdf_display_filename, pdf_storage_filename, pdf_size_bytes,
            created_by_user_id, created_by_name, sent_by_user_id, sent_by_name,
            sent_at, created_at, updated_at
          FROM invoices;
          DROP TABLE invoices;
          ALTER TABLE invoices_migrated RENAME TO invoices;
          CREATE INDEX IF NOT EXISTS idx_invoices_order ON invoices(order_id);
          CREATE INDEX IF NOT EXISTS idx_invoices_company ON invoices(company_id);
          CREATE INDEX IF NOT EXISTS idx_invoices_status_created ON invoices(status, created_at DESC);
        `);
      })();
    } finally {
      db.exec('PRAGMA foreign_keys = ON;');
    }
  }
  db.exec(`CREATE INDEX IF NOT EXISTS idx_invoices_cylinder_order ON invoices(cylinder_order_id);`);

  // Safe migration: add admin_seen_at, has_date, and manual_number_set columns on existing invoices tables
  const invoiceColsAfterMigrate = db.prepare(`PRAGMA table_info('invoices')`).all() as Array<{ name: string }>;
  if (!invoiceColsAfterMigrate.some((c) => c.name === 'admin_seen_at')) {
    db.exec('ALTER TABLE invoices ADD COLUMN admin_seen_at TEXT NULL');
  }
  if (!invoiceColsAfterMigrate.some((c) => c.name === 'has_date')) {
    db.exec('ALTER TABLE invoices ADD COLUMN has_date INTEGER NOT NULL DEFAULT 1');
  }
  if (!invoiceColsAfterMigrate.some((c) => c.name === 'manual_number_set')) {
    db.exec('ALTER TABLE invoices ADD COLUMN manual_number_set INTEGER NOT NULL DEFAULT 1');
  }

  // Safe migration: add is_edited column and relax proforma date constraint on existing financial_papers tables
  const financialPaperCols = db
    .prepare(`PRAGMA table_info('financial_papers')`)
    .all() as Array<{ name: string }>;
  if (financialPaperCols.length > 0 && !financialPaperCols.some((c) => c.name === 'is_edited')) {
    db.exec('ALTER TABLE financial_papers ADD COLUMN is_edited INTEGER NOT NULL DEFAULT 0');
  }
  const fpTableMeta = db
    .prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'financial_papers' LIMIT 1`)
    .get() as { sql?: string } | undefined;
  if (fpTableMeta?.sql && fpTableMeta.sql.includes("has_date = 0 AND invoice_date = ''")) {
    db.exec('PRAGMA foreign_keys = OFF;');
    try {
      db.transaction(() => {
        db.exec(`
          CREATE TABLE financial_papers_migrated (
            id TEXT PRIMARY KEY,
            document_kind TEXT NOT NULL CHECK(document_kind IN ('invoice', 'proforma')),
            category TEXT NOT NULL CHECK(category IN ('maintenance', 'sale', 'other')),
            invoice_number TEXT NULL,
            tax_mode TEXT NOT NULL DEFAULT 'ttc' CHECK(tax_mode IN ('ttc', 'ht')),
            tva_rate REAL NOT NULL DEFAULT 19,
            items_json TEXT NOT NULL DEFAULT '[]',
            montant_ht_centimes INTEGER NOT NULL DEFAULT 0,
            tva_centimes INTEGER NOT NULL DEFAULT 0,
            total_ttc_centimes INTEGER NOT NULL DEFAULT 0,
            amount_words_fr TEXT NOT NULL DEFAULT '',
            has_date INTEGER NOT NULL DEFAULT 0,
            invoice_date TEXT NOT NULL DEFAULT '',
            company_name TEXT NOT NULL,
            company_address TEXT NOT NULL,
            pdf_display_filename TEXT NULL,
            pdf_storage_filename TEXT NULL,
            pdf_size_bytes INTEGER NULL,
            created_by_user_id TEXT NULL REFERENCES users(id) ON DELETE SET NULL,
            created_by_name TEXT NULL,
            is_edited INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            CHECK (
              (document_kind = 'proforma' AND (invoice_number IS NULL OR invoice_number = ''))
              OR
              (document_kind = 'invoice' AND invoice_number IS NOT NULL AND invoice_number != '')
            )
          );
          INSERT INTO financial_papers_migrated (
            id, document_kind, category, invoice_number, tax_mode, tva_rate, items_json,
            montant_ht_centimes, tva_centimes, total_ttc_centimes, amount_words_fr,
            has_date, invoice_date, company_name, company_address,
            pdf_display_filename, pdf_storage_filename, pdf_size_bytes,
            created_by_user_id, created_by_name, is_edited, created_at, updated_at
          )
          SELECT
            id, document_kind, category, invoice_number, tax_mode, tva_rate, items_json,
            montant_ht_centimes, tva_centimes, total_ttc_centimes, amount_words_fr,
            has_date, invoice_date, company_name, company_address,
            pdf_display_filename, pdf_storage_filename, pdf_size_bytes,
            created_by_user_id, created_by_name, COALESCE(is_edited, 0), created_at, updated_at
          FROM financial_papers;
          DROP TABLE financial_papers;
          ALTER TABLE financial_papers_migrated RENAME TO financial_papers;
          CREATE INDEX IF NOT EXISTS idx_financial_papers_created ON financial_papers(created_at DESC);
          CREATE INDEX IF NOT EXISTS idx_financial_papers_kind_created ON financial_papers(document_kind, created_at DESC);
          CREATE UNIQUE INDEX IF NOT EXISTS idx_financial_papers_invoice_number_unique
            ON financial_papers(invoice_number)
            WHERE document_kind = 'invoice' AND invoice_number IS NOT NULL AND invoice_number != '';
        `);
      })();
    } finally {
      db.exec('PRAGMA foreign_keys = ON;');
    }
  }

  // Safe migration: add delivery_status, delivered_at, delivery_progress, delivery_note on existing cylinder_orders tables
  const cylinderOrderColumns = db.prepare('PRAGMA table_info(cylinder_orders)').all() as Array<{ name: string }>;
  if (!cylinderOrderColumns.some((col) => col.name === 'delivery_status')) {
    db.exec(`ALTER TABLE cylinder_orders ADD COLUMN delivery_status TEXT NOT NULL DEFAULT 'not_delivered'`);
  }
  if (!cylinderOrderColumns.some((col) => col.name === 'delivered_at')) {
    db.exec('ALTER TABLE cylinder_orders ADD COLUMN delivered_at TEXT NULL');
  }
  if (!cylinderOrderColumns.some((col) => col.name === 'delivery_progress')) {
    db.exec(`ALTER TABLE cylinder_orders ADD COLUMN delivery_progress TEXT NOT NULL DEFAULT 'preparing'`);
    db.exec(
      `UPDATE cylinder_orders SET delivery_progress = 'delivered' WHERE delivery_status = 'delivered'`
    );
  }
  if (!cylinderOrderColumns.some((col) => col.name === 'delivery_note')) {
    db.exec('ALTER TABLE cylinder_orders ADD COLUMN delivery_note TEXT NULL');
  }

  // Safe migration: add admin_seen_at column on existing maintenance_reports tables
  const maintenanceReportColumns = db
    .prepare('PRAGMA table_info(maintenance_reports)')
    .all() as Array<{ name: string }>;
  if (!maintenanceReportColumns.some((col) => col.name === 'admin_seen_at')) {
    db.exec('ALTER TABLE maintenance_reports ADD COLUMN admin_seen_at TEXT NULL');
  }

  // Safe migration: add dispatch_category & operation_type on email_dispatches and backfill legacy rows
  const emailDispatchCols = db
    .prepare('PRAGMA table_info(email_dispatches)')
    .all() as Array<{ name: string }>;
  if (!emailDispatchCols.some((col) => col.name === 'dispatch_category')) {
    db.exec('ALTER TABLE email_dispatches ADD COLUMN dispatch_category TEXT NULL');
  }
  if (!emailDispatchCols.some((col) => col.name === 'operation_type')) {
    db.exec('ALTER TABLE email_dispatches ADD COLUMN operation_type TEXT NULL');
  }
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_dispatches_category_created
      ON email_dispatches(dispatch_category, created_at DESC);

    UPDATE email_dispatches
    SET dispatch_category = CASE
      WHEN subject LIKE '%فاتورة رسمية%' THEN 'invoice'
      WHEN subject LIKE '%تقرير الصيانة%' THEN 'maintenance_report'
      WHEN subject LIKE '%تحديث بيانات الدخول%' OR subject LIKE '%Nouveaux identifiants%' THEN 'credentials_regen'
      ELSE 'credentials_send'
    END
    WHERE dispatch_category IS NULL;

    UPDATE email_dispatches
    SET operation_type = (
      SELECT inv.operation_type
      FROM invoices inv
      WHERE inv.invoice_number = email_dispatches.generated_username
      LIMIT 1
    )
    WHERE dispatch_category = 'invoice' AND operation_type IS NULL;
  `);

  try {
    db.exec(
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_cylinder_orders_one_pending_per_company
       ON cylinder_orders(company_id)
       WHERE status = 'pending' AND deleted_at IS NULL;`
    );
  } catch {
    // Ignore if legacy rows exist
  }

  // Seed default 11 extinguisher cylinder types (idempotent)
  const seedNow = new Date().toISOString();
  const defaultCylinders: Array<{
    code: string;
    name: string;
    category: 'poudre' | 'co2' | 'eau';
    price_dzd: number;
    sort_order: number;
  }> = [
    { code: 'poudre_1kg', name: 'Poudre 1 Kg', category: 'poudre', price_dzd: 1800, sort_order: 1 },
    { code: 'poudre_2kg', name: 'Poudre 2 Kg', category: 'poudre', price_dzd: 2400, sort_order: 2 },
    { code: 'poudre_4kg', name: 'Poudre 4 Kg', category: 'poudre', price_dzd: 3200, sort_order: 3 },
    { code: 'poudre_6kg', name: 'Poudre 6 Kg', category: 'poudre', price_dzd: 3900, sort_order: 4 },
    { code: 'poudre_9kg', name: 'Poudre 9 Kg', category: 'poudre', price_dzd: 4900, sort_order: 5 },
    { code: 'poudre_50kg', name: 'Poudre 50 Kg', category: 'poudre', price_dzd: 28000, sort_order: 6 },
    { code: 'co2_2kg', name: 'CO2 2 Kg', category: 'co2', price_dzd: 6500, sort_order: 7 },
    { code: 'co2_6kg', name: 'CO2 6 Kg', category: 'co2', price_dzd: 14500, sort_order: 8 },
    { code: 'co2_10kg', name: 'CO2 10 Kg', category: 'co2', price_dzd: 22000, sort_order: 9 },
    { code: 'eau_6kg', name: 'EAU 6 Kg', category: 'eau', price_dzd: 4200, sort_order: 10 },
    { code: 'eau_9kg', name: 'EAU 9 Kg', category: 'eau', price_dzd: 5400, sort_order: 11 },
  ];
  const insertCylinderStmt = db.prepare(
    `INSERT OR IGNORE INTO cylinder_catalog (code, name, category, price_dzd, is_available, sort_order, updated_at)
     VALUES (?, ?, ?, ?, 1, ?, ?)`
  );
  for (const item of defaultCylinders) {
    insertCylinderStmt.run(item.code, item.name, item.category, item.price_dzd, item.sort_order, seedNow);
  }
  db.prepare(
    `INSERT OR IGNORE INTO app_settings (key, value, updated_at) VALUES ('cylinder_orders_enabled', '1', ?)`
  ).run(seedNow);

  // Seed default 13 invoice extinguisher types (idempotent; editable later from Admin settings)
  const defaultInvoiceTypes: Array<{ id: string; name: string; sort_order: number }> = [
    { id: 'ext_pg_1kg', name: 'Extincteur PG 1KG', sort_order: 1 },
    { id: 'ext_pg_2kg', name: 'Extincteur PG 2KG', sort_order: 2 },
    { id: 'ext_pg_4kg', name: 'Extincteur PG 4KG', sort_order: 3 },
    { id: 'ext_pg_6kg', name: 'Extincteur PG 6KG', sort_order: 4 },
    { id: 'ext_pg_9kg', name: 'Extincteur PG 9KG', sort_order: 5 },
    { id: 'ext_pg_25kg', name: 'Extincteur PG 25KG', sort_order: 6 },
    { id: 'ext_pg_50kg', name: 'Extincteur PG 50KG', sort_order: 7 },
    { id: 'ext_ep_4kg', name: 'Extincteur EP 4KG', sort_order: 8 },
    { id: 'ext_ep_6kg', name: 'Extincteur EP 6KG', sort_order: 9 },
    { id: 'ext_ep_9kg', name: 'Extincteur EP 9KG', sort_order: 10 },
    { id: 'ext_co2_2kg', name: 'Extincteur CO2 2KG', sort_order: 11 },
    { id: 'ext_co2_6kg', name: 'Extincteur CO2 6KG', sort_order: 12 },
    { id: 'ext_co2_10kg', name: 'Extincteur CO2 10KG', sort_order: 13 },
  ];
  const existingTypeCount = (
    db.prepare(`SELECT COUNT(*) AS cnt FROM invoice_extinguisher_types`).get() as { cnt: number }
  ).cnt;
  if (existingTypeCount === 0) {
    const insertInvoiceTypeStmt = db.prepare(
      `INSERT OR IGNORE INTO invoice_extinguisher_types (id, name, sort_order, is_active, created_at, updated_at)
       VALUES (?, ?, ?, 1, ?, ?)`
    );
    for (const t of defaultInvoiceTypes) {
      insertInvoiceTypeStmt.run(t.id, t.name, t.sort_order, seedNow, seedNow);
    }
  }

  // Ensure existing catalogs follow smart family grouping + ascending numeric capacity order
  resequenceCylinderCatalog();
  resequenceInvoiceExtinguisherTypes();

  // Permanently scrub any legacy temporary sound preview keys from app_settings
  db.prepare(
    `DELETE FROM app_settings WHERE key IN ('latest_sound_preview_v1_seeded', 'latest_sound_preview_v1_active')`
  ).run();

  // Enforce at most 1 active (non-delivered, non-deleted, non-disabled) order per company atomically
  try {
    const existingIdx = db
      .prepare(
        `SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'idx_orders_one_active_per_company'`
      )
      .get() as { sql?: string } | undefined;
    if (existingIdx?.sql && !existingIdx.sql.includes('deleted_at IS NULL')) {
      db.exec('DROP INDEX IF EXISTS idx_orders_one_active_per_company;');
    }
    db.exec(
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_one_active_per_company
       ON orders(company_id)
       WHERE status != 'delivered' AND deleted_at IS NULL AND is_disabled = 0;`
    );
  } catch {
    // Do not crash startup if legacy data contains historical duplicates
  }

  // Safe migration: expand device_remember_keys CHECK constraint to include 'admin' for long-lived admin 2FA device sessions
  const deviceRememberTableDef = db
    .prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'device_remember_keys'`)
    .get() as { sql?: string } | undefined;
  if (deviceRememberTableDef?.sql && !deviceRememberTableDef.sql.includes(`'admin'`)) {
    db.exec('PRAGMA foreign_keys = OFF;');
    try {
      db.transaction(() => {
        db.exec(`
          CREATE TABLE device_remember_keys_migrated (
            id TEXT PRIMARY KEY,
            user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            role TEXT NOT NULL CHECK(role IN ('admin', 'company', 'employee')),
            company_id TEXT NULL REFERENCES companies(id) ON DELETE CASCADE,
            public_key_jwk TEXT NOT NULL,
            expires_at TEXT NOT NULL,
            created_at TEXT NOT NULL,
            last_used_at TEXT NOT NULL
          );
          INSERT INTO device_remember_keys_migrated (
            id, user_id, role, company_id, public_key_jwk, expires_at, created_at, last_used_at
          )
          SELECT id, user_id, role, company_id, public_key_jwk, expires_at, created_at, last_used_at
          FROM device_remember_keys;
          DROP TABLE device_remember_keys;
          ALTER TABLE device_remember_keys_migrated RENAME TO device_remember_keys;
          CREATE INDEX IF NOT EXISTS idx_device_remember_keys_user ON device_remember_keys(user_id);
          CREATE INDEX IF NOT EXISTS idx_device_remember_keys_expires ON device_remember_keys(expires_at);
        `);
      })();
    } finally {
      db.exec('PRAGMA foreign_keys = ON;');
    }
  }

  // Sync Admin credentials from process.env (on fresh DB or when env credentials are updated)
  const now = new Date().toISOString();
  db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now);
  db.prepare('DELETE FROM company_remember_tokens WHERE expires_at <= ?').run(now);
  db.prepare('DELETE FROM employee_remember_tokens WHERE expires_at <= ?').run(now);
  db.prepare('DELETE FROM admin_remember_tokens WHERE expires_at <= ?').run(now);
  db.prepare('DELETE FROM device_remember_keys WHERE expires_at <= ?').run(now);
  db.prepare('DELETE FROM device_auth_challenges WHERE expires_at <= ?').run(now);
  db.prepare('DELETE FROM admin_2fa_challenges WHERE expires_at <= ?').run(now);
  const existingAdmin = db
    .prepare('SELECT id, username, password_hash, is_active FROM users WHERE role = ? LIMIT 1')
    .get('admin') as
    | { id: string; username: string; password_hash: string; is_active: number }
    | undefined;

  if (CONFIGURED_ADMIN_PASSWORD && !isAdminSetupPendingFlag()) {
    const envFingerprint = crypto
      .createHash('sha256')
      .update(`${CONFIGURED_ADMIN_USERNAME}\0${CONFIGURED_ADMIN_PASSWORD}`)
      .digest('hex');
    const savedFingerprintRow = db
      .prepare(`SELECT value FROM app_settings WHERE key = 'synced_env_admin_fingerprint' LIMIT 1`)
      .get() as { value?: string } | undefined;

    if (!existingAdmin) {
      db.prepare(
        `INSERT INTO users (id, username, password_hash, role, full_name, is_active, company_id, created_at, updated_at)
         VALUES (?, ?, ?, 'admin', ?, 1, NULL, ?, ?)`
      ).run(
        crypto.randomUUID(),
        CONFIGURED_ADMIN_USERNAME,
        hashPassword(CONFIGURED_ADMIN_PASSWORD),
        'الإدارة العامة',
        now,
        now
      );
      db.prepare(
        `INSERT INTO app_settings (key, value, updated_at)
         VALUES ('synced_env_admin_fingerprint', ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
      ).run(envFingerprint, now);
    } else if (savedFingerprintRow?.value !== envFingerprint) {
      // Owner updated ADMIN_USERNAME or ADMIN_INITIAL_PASSWORD in environment variables -> sync immediately
      db.prepare(
        `UPDATE users
         SET username = ?, password_hash = ?, is_active = 1, updated_at = ?
         WHERE id = ?`
      ).run(CONFIGURED_ADMIN_USERNAME, hashPassword(CONFIGURED_ADMIN_PASSWORD), now, existingAdmin.id);
      db.prepare(
        `INSERT INTO app_settings (key, value, updated_at)
         VALUES ('synced_env_admin_fingerprint', ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
      ).run(envFingerprint, now);
    } else if (existingAdmin.is_active !== 1) {
      db.prepare(
        `UPDATE users
         SET is_active = 1, updated_at = ?
         WHERE id = ?`
      ).run(now, existingAdmin.id);
    }
  }
}

export function resequenceInvoiceExtinguisherTypes(): void {
  const rows = db
    .prepare(
      `SELECT id, name, sort_order
       FROM invoice_extinguisher_types
       ORDER BY sort_order ASC, created_at ASC`
    )
    .all() as Array<{ id: string; name: string; sort_order: number }>;

  if (rows.length <= 1) {
    if (rows.length === 1 && Number(rows[0].sort_order) !== 1) {
      db.prepare(`UPDATE invoice_extinguisher_types SET sort_order = 1 WHERE id = ?`).run(
        rows[0].id
      );
    }
    return;
  }

  const sorted = sortExtinguisherTypes(rows);
  const updates: Array<{ id: string; sortOrder: number }> = [];
  for (let idx = 0; idx < sorted.length; idx += 1) {
    const targetOrder = idx + 1;
    if (Number(sorted[idx].sort_order) !== targetOrder) {
      updates.push({ id: sorted[idx].id, sortOrder: targetOrder });
    }
  }
  if (updates.length === 0) return;

  const updateStmt = db.prepare(
    `UPDATE invoice_extinguisher_types SET sort_order = ? WHERE id = ?`
  );
  db.transaction(() => {
    for (const item of updates) {
      updateStmt.run(item.sortOrder, item.id);
    }
  })();
}

export function resequenceCylinderCatalog(): void {
  const rows = db
    .prepare(
      `SELECT code, name, category, sort_order
       FROM cylinder_catalog
       ORDER BY sort_order ASC, code ASC`
    )
    .all() as Array<{ code: string; name: string; category: string; sort_order: number }>;

  if (rows.length <= 1) {
    if (rows.length === 1 && Number(rows[0].sort_order) !== 1) {
      db.prepare(`UPDATE cylinder_catalog SET sort_order = 1 WHERE code = ?`).run(rows[0].code);
    }
    return;
  }

  const sorted = sortCylinderCatalog(rows);
  const updates: Array<{ code: string; sortOrder: number }> = [];
  for (let idx = 0; idx < sorted.length; idx += 1) {
    const targetOrder = idx + 1;
    if (Number(sorted[idx].sort_order) !== targetOrder) {
      updates.push({ code: sorted[idx].code, sortOrder: targetOrder });
    }
  }
  if (updates.length === 0) return;

  const updateStmt = db.prepare(`UPDATE cylinder_catalog SET sort_order = ? WHERE code = ?`);
  db.transaction(() => {
    for (const item of updates) {
      updateStmt.run(item.sortOrder, item.code);
    }
  })();
}

export async function createDatabaseBackup(): Promise<{ filename: string; createdAt: string; sizeBytes: number }> {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const filename = `backup-${stamp}.db`;
  const target = path.join(BACKUP_DIR, filename);
  await db.backup(target);
  const stat = fs.statSync(target);

  // Keep only the most recent 20 backups to prevent unbounded disk usage
  const files = fs
    .readdirSync(BACKUP_DIR)
    .filter((f) => f.startsWith('backup-') && f.endsWith('.db'))
    .sort()
    .reverse();

  for (const oldFile of files.slice(20)) {
    try {
      fs.unlinkSync(path.join(BACKUP_DIR, oldFile));
    } catch {
      // Ignore cleanup error
    }
  }

  return {
    filename,
    createdAt: new Date().toISOString(),
    sizeBytes: stat.size,
  };
}

export function listDatabaseBackups(): Array<{ filename: string; sizeBytes: number; createdAt: string }> {
  if (!fs.existsSync(BACKUP_DIR)) return [];
  return fs
    .readdirSync(BACKUP_DIR)
    .filter((f) => f.startsWith('backup-') && f.endsWith('.db'))
    .sort()
    .reverse()
    .map((filename) => {
      const stat = fs.statSync(path.join(BACKUP_DIR, filename));
      return {
        filename,
        sizeBytes: stat.size,
        createdAt: stat.mtime.toISOString(),
      };
    });
}

export function getBackupFilePath(filename: string): string | null {
  const safeName = path.basename(filename);
  if (!/^backup-[0-9A-Za-z\-]+\.db$/.test(safeName)) {
    return null;
  }
  const baseDir = path.resolve(BACKUP_DIR);
  const resolved = path.resolve(baseDir, safeName);
  if (!resolved.startsWith(baseDir + path.sep)) {
    return null;
  }
  return resolved;
}

export function getReportPdfFilePath(storageFilename: string): string | null {
  const safeName = path.basename(storageFilename);
  if (!/^report-[0-9a-f\-]{36}\.pdf$/i.test(safeName)) {
    return null;
  }
  const baseDir = path.resolve(REPORTS_DIR);
  const resolved = path.resolve(baseDir, safeName);
  if (!resolved.startsWith(baseDir + path.sep)) {
    return null;
  }
  return resolved;
}

export function getInvoicePdfFilePath(storageFilename: string): string | null {
  const safeName = path.basename(storageFilename);
  if (!/^invoice-[0-9a-f\-]{36}\.pdf$/i.test(safeName)) {
    return null;
  }
  const baseDir = path.resolve(INVOICES_DIR);
  const resolved = path.resolve(baseDir, safeName);
  if (!resolved.startsWith(baseDir + path.sep)) {
    return null;
  }
  return resolved;
}

export function getFinancialPaperPdfFilePath(storageFilename: string): string | null {
  const safeName = path.basename(storageFilename);
  if (!/^paper-[0-9a-f\-]{36}\.pdf$/i.test(safeName)) {
    return null;
  }
  const baseDir = path.resolve(INVOICES_DIR);
  const resolved = path.resolve(baseDir, safeName);
  if (!resolved.startsWith(baseDir + path.sep)) {
    return null;
  }
  return resolved;
}

export function getStampSignatureFilePath(): string | null {
  const baseDir = path.resolve(ASSETS_DIR);
  const resolved = path.resolve(baseDir, 'invoice-stamp-signature.png');
  if (!resolved.startsWith(baseDir + path.sep)) {
    return null;
  }
  return resolved;
}

export function getPersistedStampSignatureFilePath(): string | null {
  const baseDir = path.resolve(PERSISTED_ASSETS_DIR);
  const resolved = path.resolve(baseDir, 'invoice-stamp-signature.png');
  if (!resolved.startsWith(baseDir + path.sep)) {
    return null;
  }
  return resolved;
}

export function getPersistedStampMetaFilePath(): string | null {
  const baseDir = path.resolve(PERSISTED_ASSETS_DIR);
  const resolved = path.resolve(baseDir, 'invoice-stamp-signature.meta.json');
  if (!resolved.startsWith(baseDir + path.sep)) {
    return null;
  }
  return resolved;
}

export function allocateNextInvoiceNumber(yearStr: string): string {
  const safeYear = /^\d{4}$/.test(yearStr) ? yearStr : String(new Date().getUTCFullYear());
  const rows = db
    .prepare(`SELECT invoice_number FROM invoices WHERE invoice_number LIKE ?`)
    .all(`%/${safeYear}`) as Array<{ invoice_number: string }>;
  let maxSeq = 0;
  for (const r of rows) {
    const m = String(r.invoice_number || '').match(/^(\d{1,6})\/\d{4}$/);
    if (m) {
      const seq = Number(m[1]);
      if (Number.isInteger(seq) && seq > maxSeq) maxSeq = seq;
    }
  }
  return `${String(maxSeq + 1).padStart(3, '0')}/${safeYear}`;
}

export function recomputeCompanyPermanentClient(companyId: string): boolean {
  const row = db
    .prepare(
      `SELECT 1 AS ok FROM orders
       WHERE company_id = ? AND status = 'delivered' AND deleted_at IS NULL AND is_disabled = 0
       LIMIT 1`
    )
    .get(companyId) as { ok?: number } | undefined;
  const isPermanent = Boolean(row?.ok);
  db.prepare('UPDATE companies SET is_permanent_client = ? WHERE id = ?').run(
    isPermanent ? 1 : 0,
    companyId
  );
  return isPermanent;
}

export function logCylinderOrderEvent(params: {
  cylinderOrderId: string;
  changedByUserId: string | null;
  changedByName: string;
  changedByRole: 'admin' | 'employee' | 'company';
  action: string;
  summary: string;
  date: string;
  time: string;
  iso: string;
}) {
  db.prepare(
    `INSERT INTO cylinder_order_logs (
       id, cylinder_order_id, changed_by_user_id, changed_by_name, changed_by_role,
       action, summary, changed_at_date, changed_at_time, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    crypto.randomUUID(),
    params.cylinderOrderId,
    params.changedByUserId,
    params.changedByName,
    params.changedByRole,
    params.action,
    params.summary,
    params.date,
    params.time,
    params.iso
  );
}


