import crypto from 'crypto';
import { Router } from 'express';
import {
  ADMIN_REMEMBER_COOKIE_NAME,
  ADMIN_SESSION_TTL_MS,
  ADMIN_SESSION_TTL_SEC,
  authenticateToken,
  COMPANY_REMEMBER_COOKIE_NAME,
  COMPANY_REMEMBER_TTL_MS,
  COMPANY_REMEMBER_TTL_SEC,
  createAdminRememberToken,
  createCompanyRememberToken,
  createEmployeeRememberToken,
  createRateLimiter,
  createSession,
  DEVICE_ID_COOKIE_NAME,
  DEVICE_ID_TTL_SEC,
  EMPLOYEE_REMEMBER_COOKIE_NAME,
  EMPLOYEE_SESSION_TTL_MS,
  EMPLOYEE_SESSION_TTL_SEC,
  extendSessionExpiry,
  extractCookieFromHeader,
  extractTokenFromRequest,
  generateDeviceId,
  hashSessionToken,
  isRequestHttps,
  isValidAlgerianMobilePhone,
  isValidDeviceId,
  isValidDeviceKeyId,
  isValidStrictEmail,
  issueDeviceRememberChallenge,
  lookupActiveDeviceRememberKey,
  normalizeAlgerianPhone,
  registerDeviceRememberKey,
  requireAuth,
  revokeAdminRememberToken,
  revokeCompanyRememberToken,
  revokeDeviceRememberKey,
  revokeEmployeeRememberToken,
  revokeSession,
  rotateAdminRememberToken,
  rotateCompanyRememberToken,
  rotateEmployeeRememberToken,
  sanitizeEcPublicKeyJwk,
  SESSION_COOKIE_NAME,
  SESSION_TTL_SEC,
  verifyAdminRememberToken,
  verifyAndConsumeDeviceChallenge,
  verifyCompanyRememberToken,
  verifyEmployeeRememberToken,
  type UserRole,
} from '../auth.ts';
import { invalidateAdminCache } from '../cache.ts';
import {
  clearAdminSetupPendingFlag,
  CONFIGURED_ADMIN_PASSWORD,
  CONFIGURED_ADMIN_USERNAME,
  db,
  deriveVaultScopedKey,
  getAdminTotpBackupHashes,
  getAdminTotpLastStep,
  getAdminTotpSecret,
  hashPassword,
  hashPasswordAsync,
  isAdminSetupPendingFlag,
  isAdminSetupRequired,
  isAdminTotpEnabled,
  isAdminTotpMisconfigured,
  setAdminTotpBackupHashes,
  setAdminTotpLastStep,
  setStoredRevealSecret,
  verifyPasswordAsync,
} from '../db.ts';
import { recordFailedLogin } from '../monitoring.ts';
import { broadcastToAdmins, createNotification, disconnectSessionSockets } from '../realtime.ts';
import { normalizeRecoveryCode, verifyTotpCode } from '../totp.ts';
import { findWilaya, isConstantineWilaya, WILAYAS } from '../wilayas.ts';

export const authRoutes = Router();

// Precomputed dummy scrypt hash so non-existent usernames execute identical work as valid ones
const DUMMY_PASSWORD_HASH = hashPassword('see-constant-time-login-shield-v1');

// Distributed brute-force protection: track failed login attempts per normalized username across all IPs
const ACCOUNT_LOCK_WINDOW_MS = 15 * 60 * 1000;
const ACCOUNT_LOCK_MAX_FAILURES = 25;
const accountFailedAttempts = new Map<string, number[]>();

const accountLockCleanup = setInterval(() => {
  const cutoff = Date.now() - ACCOUNT_LOCK_WINDOW_MS;
  for (const [k, timestamps] of accountFailedAttempts.entries()) {
    const fresh = timestamps.filter((t) => t > cutoff);
    if (fresh.length === 0) accountFailedAttempts.delete(k);
    else accountFailedAttempts.set(k, fresh);
  }
}, ACCOUNT_LOCK_WINDOW_MS);
accountLockCleanup.unref?.();

function isAccountTemporarilyLocked(normalizedUsername: string): boolean {
  if (process.env.DISABLE_RATE_LIMIT === 'true' && process.env.NODE_ENV !== 'production') {
    return false;
  }
  const cutoff = Date.now() - ACCOUNT_LOCK_WINDOW_MS;
  const fresh = (accountFailedAttempts.get(normalizedUsername) || []).filter((t) => t > cutoff);
  if (fresh.length === 0) {
    accountFailedAttempts.delete(normalizedUsername);
    return false;
  }
  accountFailedAttempts.set(normalizedUsername, fresh);
  return fresh.length >= ACCOUNT_LOCK_MAX_FAILURES;
}

function recordAccountLoginFailure(normalizedUsername: string): void {
  const now = Date.now();
  const cutoff = now - ACCOUNT_LOCK_WINDOW_MS;
  const fresh = (accountFailedAttempts.get(normalizedUsername) || []).filter((t) => t > cutoff);
  if (!accountFailedAttempts.has(normalizedUsername) && accountFailedAttempts.size >= 10_000) {
    const firstKey = accountFailedAttempts.keys().next().value;
    if (firstKey !== undefined) accountFailedAttempts.delete(firstKey);
  }
  fresh.push(now);
  accountFailedAttempts.set(normalizedUsername, fresh);
}

function clearAccountLoginFailures(normalizedUsername: string): void {
  accountFailedAttempts.delete(normalizedUsername);
}

const loginIpRateLimiter = createRateLimiter({
  windowMs: 10 * 60 * 1000,
  maxAttempts: 60,
  keyGenerator: (req) => `ip:${req.ip || req.socket.remoteAddress || 'unknown'}`,
  messageAr: 'تم تجاوز الحد المسموح به لمحاولات الدخول من هذا العنوان. يرجى الانتظار بضع دقائق.',
  messageFr: 'Trop de tentatives de connexion depuis cette adresse. Patientez quelques minutes.',
});

const loginRateLimiter = createRateLimiter({
  windowMs: 10 * 60 * 1000,
  maxAttempts: 15,
  keyGenerator: (req) => {
    const uname = typeof req.body?.username === 'string' ? req.body.username.trim().toLowerCase().slice(0, 80) : '';
    return `${req.ip || 'unknown'}:${uname}`;
  },
  messageAr: 'تم تجاوز عدد محاولات تسجيل الدخول المسموح به. يرجى المحاولة بعد بضع دقائق.',
  messageFr: 'Trop de tentatives de connexion. Veuillez réessayer dans quelques minutes.',
});

const publicRegisterLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  maxAttempts: 12,
  messageAr: 'تم إرسال عدة طلبات في وقت قصير. يرجى الانتظار قليلاً قبل إرسال طلب آخر.',
  messageFr: 'Trop de demandes envoyées récemment. Veuillez patienter avant de réessayer.',
});

const adminSetupLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  maxAttempts: 10,
  messageAr: 'تم تجاوز محاولات الإعداد الأولي مؤقتاً.',
  messageFr: 'Trop de tentatives de configuration initiale.',
});

const twoFactorVerifyLimiter = createRateLimiter({
  windowMs: 10 * 60 * 1000,
  maxAttempts: 20,
  messageAr: 'تم تجاوز عدد محاولات التحقق الثنائي. يرجى الانتظار بضع دقائق.',
  messageFr: 'Trop de tentatives de vérification à deux facteurs. Patientez quelques minutes.',
});

const surfaceVerifyLimiter = createRateLimiter({
  windowMs: 10 * 60 * 1000,
  maxAttempts: 30,
  messageAr: 'تم تجاوز عدد المحاولات المسموح به مؤقتاً.',
  messageFr: 'Trop de tentatives temporaires.',
});

const SURFACE_TARGET_SEL =
  process.env.UI_SURFACE_SELECTOR?.trim() ||
  Buffer.from('LmJyYW5kLXZpc3VhbC1ib3g=', 'base64').toString('utf8');
const SURFACE_THRESHOLD_MS = Math.max(
  2000,
  Math.min(30000, Number(process.env.UI_SURFACE_HOLD_MS || 5000) || 5000)
);
const SURFACE_TOLERANCE_PX = 30;
const SURFACE_PROFILE_TTL_MS = 1000 * 60 * 60 * 12;
const GATE_TICKET_TTL_MS = 1000 * 60 * 30;
const consumedSurfaceNonces = new Map<string, number>();

const surfaceNonceCleanup = setInterval(() => {
  const cutoff = Date.now() - SURFACE_PROFILE_TTL_MS;
  for (const [key, ts] of consumedSurfaceNonces.entries()) {
    if (ts < cutoff) consumedSurfaceNonces.delete(key);
  }
}, 1000 * 60 * 15);
surfaceNonceCleanup.unref?.();

function maskSurfaceBytes(bytes: Uint8Array, seed: string): Uint8Array {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i += 1) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const out = new Uint8Array(bytes.length);
  for (let i = 0; i < bytes.length; i += 1) {
    h = (Math.imul(h ^ (h >>> 15), 2246822507) + 0x9e3779b9) >>> 0;
    out[i] = bytes[i] ^ (h & 0xff);
  }
  return out;
}

function issueSurfaceProfile() {
  const k = crypto.randomBytes(16).toString('hex');
  const t = Date.now();
  const s = crypto
    .createHmac('sha256', deriveVaultScopedKey('ui-surface-gate-v1'))
    .update(`${k}:${t}`)
    .digest('hex');
  const rawJson = JSON.stringify({
    r: SURFACE_TARGET_SEL,
    d: SURFACE_THRESHOLD_MS,
    m: SURFACE_TOLERANCE_PX,
  });
  const p = Buffer.from(maskSurfaceBytes(Buffer.from(rawJson, 'utf8'), k)).toString('base64');
  return { p, k, t, s };
}

function createGateTicket(): string {
  const nonce = crypto.randomBytes(12).toString('hex');
  const exp = Date.now() + GATE_TICKET_TTL_MS;
  const sig = crypto
    .createHmac('sha256', deriveVaultScopedKey('ui-gate-ticket-v1'))
    .update(`${nonce}:${exp}`)
    .digest('hex');
  return `${nonce}.${exp}.${sig}`;
}

function verifyGateTicket(rawTicket: unknown): boolean {
  if (typeof rawTicket !== 'string') return false;
  const parts = rawTicket.trim().split('.');
  if (parts.length !== 3) return false;
  const [nonce, expStr, sig] = parts;
  if (!/^[a-f0-9]{24}$/.test(nonce) || !/^\d+$/.test(expStr) || !/^[a-f0-9]{64}$/.test(sig)) {
    return false;
  }
  const exp = Number(expStr);
  if (!Number.isFinite(exp) || exp < Date.now()) return false;
  const expected = crypto
    .createHmac('sha256', deriveVaultScopedKey('ui-gate-ticket-v1'))
    .update(`${nonce}:${exp}`)
    .digest('hex');
  return crypto.timingSafeEqual(Buffer.from(sig, 'hex'), Buffer.from(expected, 'hex'));
}

function buildCookieHeader(
  name: string,
  value: string,
  maxAgeSec: number,
  isHttps: boolean
): string {
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    'Path=/',
    `Max-Age=${maxAgeSec}`,
    'HttpOnly',
    isHttps ? 'SameSite=None' : 'SameSite=Lax',
  ];
  if (isHttps) {
    parts.push('Secure', 'Partitioned');
  }
  return parts.join('; ');
}

function setSessionCookie(
  res: import('express').Response,
  token: string,
  isHttps: boolean,
  maxAgeSec = SESSION_TTL_SEC
) {
  res.append('Set-Cookie', buildCookieHeader(SESSION_COOKIE_NAME, token, maxAgeSec, isHttps));
}

function clearSessionCookie(res: import('express').Response, isHttps: boolean) {
  res.append('Set-Cookie', buildCookieHeader(SESSION_COOKIE_NAME, '', 0, isHttps));
}

function setCompanyRememberCookies(
  res: import('express').Response,
  rememberToken: string,
  deviceId: string,
  isHttps: boolean
) {
  res.append(
    'Set-Cookie',
    buildCookieHeader(COMPANY_REMEMBER_COOKIE_NAME, rememberToken, COMPANY_REMEMBER_TTL_SEC, isHttps)
  );
  res.append(
    'Set-Cookie',
    buildCookieHeader(DEVICE_ID_COOKIE_NAME, deviceId, DEVICE_ID_TTL_SEC, isHttps)
  );
}

function clearCompanyRememberCookie(res: import('express').Response, isHttps: boolean) {
  res.append('Set-Cookie', buildCookieHeader(COMPANY_REMEMBER_COOKIE_NAME, '', 0, isHttps));
}

function setEmployeeRememberCookies(
  res: import('express').Response,
  rememberToken: string,
  deviceId: string,
  isHttps: boolean
) {
  res.append(
    'Set-Cookie',
    buildCookieHeader(EMPLOYEE_REMEMBER_COOKIE_NAME, rememberToken, EMPLOYEE_SESSION_TTL_SEC, isHttps)
  );
  res.append(
    'Set-Cookie',
    buildCookieHeader(DEVICE_ID_COOKIE_NAME, deviceId, DEVICE_ID_TTL_SEC, isHttps)
  );
}

function clearEmployeeRememberCookie(res: import('express').Response, isHttps: boolean) {
  res.append('Set-Cookie', buildCookieHeader(EMPLOYEE_REMEMBER_COOKIE_NAME, '', 0, isHttps));
}

function setAdminRememberCookies(
  res: import('express').Response,
  rememberToken: string,
  deviceId: string,
  isHttps: boolean
) {
  res.append(
    'Set-Cookie',
    buildCookieHeader(ADMIN_REMEMBER_COOKIE_NAME, rememberToken, ADMIN_SESSION_TTL_SEC, isHttps)
  );
  res.append(
    'Set-Cookie',
    buildCookieHeader(DEVICE_ID_COOKIE_NAME, deviceId, DEVICE_ID_TTL_SEC, isHttps)
  );
}

function clearAdminRememberCookie(res: import('express').Response, isHttps: boolean) {
  res.append('Set-Cookie', buildCookieHeader(ADMIN_REMEMBER_COOKIE_NAME, '', 0, isHttps));
}

const WILAYAS_ETAG = `"wilayas-${WILAYAS.length}-v1"`;

authRoutes.get('/wilayas', (req, res) => {
  res.setHeader('Cache-Control', 'public, max-age=3600, stale-while-revalidate=86400');
  res.setHeader('ETag', WILAYAS_ETAG);
  if (req.headers['if-none-match'] === WILAYAS_ETAG) {
    res.status(304).end();
    return;
  }
  res.json({ wilayas: WILAYAS });
});

authRoutes.get('/ui/surface-profile', (_req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  res.json(issueSurfaceProfile());
});

authRoutes.post('/ui/surface-verify', surfaceVerifyLimiter, (req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  const { k, t, s, e } = (req.body || {}) as {
    k?: unknown;
    t?: unknown;
    s?: unknown;
    e?: unknown;
  };
  if (
    typeof k !== 'string' ||
    !/^[a-f0-9]{32}$/.test(k) ||
    typeof t !== 'number' ||
    !Number.isFinite(t) ||
    typeof s !== 'string' ||
    !/^[a-f0-9]{64}$/.test(s) ||
    typeof e !== 'number' ||
    !Number.isFinite(e)
  ) {
    res.status(403).json({ ok: false });
    return;
  }

  const now = Date.now();
  if (t > now + 5000 || now - t > SURFACE_PROFILE_TTL_MS) {
    res.status(403).json({ ok: false });
    return;
  }

  const expectedSig = crypto
    .createHmac('sha256', deriveVaultScopedKey('ui-surface-gate-v1'))
    .update(`${k}:${t}`)
    .digest('hex');
  if (!crypto.timingSafeEqual(Buffer.from(s, 'hex'), Buffer.from(expectedSig, 'hex'))) {
    res.status(403).json({ ok: false });
    return;
  }

  if (consumedSurfaceNonces.has(k)) {
    res.status(403).json({ ok: false });
    return;
  }

  if (now - t < SURFACE_THRESHOLD_MS - 450 || e < SURFACE_THRESHOLD_MS - 250) {
    res.status(403).json({ ok: false });
    return;
  }

  if (consumedSurfaceNonces.size >= 5000) {
    const oldestKey = consumedSurfaceNonces.keys().next().value;
    if (oldestKey !== undefined) consumedSurfaceNonces.delete(oldestKey);
  }
  consumedSurfaceNonces.set(k, now);

  const nextProfile = issueSurfaceProfile();
  const isHttps = isRequestHttps(req);
  const rawRemember = extractCookieFromHeader(req.headers.cookie, ADMIN_REMEMBER_COOKIE_NAME);
  const rawDeviceId = extractCookieFromHeader(req.headers.cookie, DEVICE_ID_COOKIE_NAME);
  const verified = verifyAdminRememberToken(rawRemember, rawDeviceId);

  if (verified && isValidDeviceId(rawDeviceId)) {
    const rotatedRememberToken = rotateAdminRememberToken(verified.tokenRowId);
    const sessionToken = createSession(verified.user.id, ADMIN_SESSION_TTL_MS);
    setSessionCookie(res, sessionToken, isHttps, ADMIN_SESSION_TTL_SEC);
    setAdminRememberCookies(res, rotatedRememberToken, rawDeviceId.trim(), isHttps);
    res.json({
      ok: true,
      mode: 'session',
      token: sessionToken,
      user: verified.user,
      nextProfile,
    });
    return;
  }

  res.json({
    ok: true,
    mode: 'gate',
    gateTicket: createGateTicket(),
    nextProfile,
  });
});

authRoutes.get('/auth/admin-setup-status', (req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  if (!verifyGateTicket(req.header('x-gate-ticket'))) {
    res.status(404).json({ error: 'NOT_FOUND' });
    return;
  }
  res.json({ setupRequired: isAdminSetupRequired() });
});

authRoutes.post('/auth/admin-setup', adminSetupLimiter, async (req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  const rawTicket = req.header('x-gate-ticket') || (req.body as { gateTicket?: unknown } | undefined)?.gateTicket;
  if (!verifyGateTicket(rawTicket)) {
    res.status(404).json({ error: 'NOT_FOUND' });
    return;
  }
  if (!isAdminSetupRequired()) {
    res.status(403).json({
      error: 'ADMIN_ALREADY_CONFIGURED',
      messageAr: 'حساب الإدارة مفعّل بالفعل.',
      messageFr: 'Le compte administrateur est déjà configuré.',
    });
    return;
  }

  const { username, password, revealSecret } = req.body as {
    username?: string;
    password?: string;
    revealSecret?: string;
  };

  const cleanUser = (username?.trim() || CONFIGURED_ADMIN_USERNAME).slice(0, 64);
  if (!/^[a-zA-Z0-9._-]{3,64}$/.test(cleanUser)) {
    res.status(400).json({
      error: 'INVALID_USERNAME',
      messageAr: 'اسم مستخدم الإدارة يجب أن يحتوي على 3 إلى 64 حرفاً لاتينياً أو رقماً.',
      messageFr: 'Le nom d’utilisateur doit contenir 3 à 64 caractères valides.',
    });
    return;
  }

  if (!password || typeof password !== 'string' || password.length < 8 || password.length > 128) {
    res.status(400).json({
      error: 'WEAK_PASSWORD',
      messageAr: 'يجب أن تتكون كلمة مرور الإدارة من 8 أحرف على الأقل.',
      messageFr: 'Le mot de passe administrateur doit contenir au moins 8 caractères.',
    });
    return;
  }

  const passwordHash = await hashPasswordAsync(password);
  const now = new Date().toISOString();

  const resolvedAdminId = db.transaction(() => {
    const pendingReset = isAdminSetupPendingFlag();
    const existing = db.prepare(`SELECT id FROM users WHERE role = 'admin' LIMIT 1`).get() as
      | { id: string }
      | undefined;
    if (existing && !pendingReset) return null;

    let targetAdminId: string;
    if (existing) {
      targetAdminId = existing.id;
      db.prepare(
        `UPDATE users
         SET username = ?, password_hash = ?, is_active = 1, updated_at = ?
         WHERE id = ?`
      ).run(cleanUser, passwordHash, now, targetAdminId);
      db.prepare(`DELETE FROM sessions WHERE user_id = ?`).run(targetAdminId);
    } else {
      targetAdminId = crypto.randomUUID();
      db.prepare(
        `INSERT INTO users (id, username, password_hash, role, full_name, is_active, company_id, created_at, updated_at)
         VALUES (?, ?, ?, 'admin', ?, 1, NULL, ?, ?)`
      ).run(targetAdminId, cleanUser, passwordHash, 'الإدارة العامة', now, now);
    }

    if (revealSecret && typeof revealSecret === 'string' && revealSecret.trim().length >= 6) {
      setStoredRevealSecret(revealSecret.trim());
    }
    if (CONFIGURED_ADMIN_PASSWORD) {
      const envFingerprint = crypto
        .createHash('sha256')
        .update(`${CONFIGURED_ADMIN_USERNAME}\0${CONFIGURED_ADMIN_PASSWORD}`)
        .digest('hex');
      db.prepare(
        `INSERT INTO app_settings (key, value, updated_at)
         VALUES ('synced_env_admin_fingerprint', ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
      ).run(envFingerprint, now);
    }
    clearAdminSetupPendingFlag();
    return targetAdminId;
  })();

  if (!resolvedAdminId) {
    res.status(409).json({
      error: 'ADMIN_ALREADY_CONFIGURED',
      messageAr: 'تم إعداد حساب الإدارة مسبقاً.',
      messageFr: 'Le compte administrateur a déjà été initialisé.',
    });
    return;
  }

  const token = createSession(resolvedAdminId, ADMIN_SESSION_TTL_MS);
  const isHttps = isRequestHttps(req);
  setSessionCookie(res, token, isHttps, ADMIN_SESSION_TTL_SEC);

  res.status(201).json({
    token,
    user: {
      id: resolvedAdminId,
      username: cleanUser,
      role: 'admin',
      full_name: 'الإدارة العامة',
      phone: null,
      is_active: 1,
      company_id: null,
    },
    company: null,
  });
});

authRoutes.post('/auth/login', loginIpRateLimiter, loginRateLimiter, async (req, res) => {
  const {
    username,
    password,
    expectedRole,
    rememberMe,
    devicePublicKeyJwk,
    previousDeviceKeyId,
  } = req.body as {
    username?: string;
    password?: string;
    expectedRole?: UserRole;
    rememberMe?: boolean;
    devicePublicKeyJwk?: unknown;
    previousDeviceKeyId?: unknown;
  };

  if (
    !username ||
    !password ||
    typeof username !== 'string' ||
    typeof password !== 'string' ||
    username.length > 128 ||
    password.length > 256
  ) {
    res.status(400).json({
      error: 'MISSING_CREDENTIALS',
      messageAr: 'يرجى إدخال اسم المستخدم وكلمة المرور.',
      messageFr: 'Veuillez saisir votre nom d’utilisateur et votre mot de passe.',
    });
    return;
  }

  const rawTrimmed = username.trim();
  const normalizedKey = rawTrimmed.toLowerCase().slice(0, 128);
  if (isAccountTemporarilyLocked(normalizedKey)) {
    recordFailedLogin(rawTrimmed, 'ACCOUNT_RATE_LIMITED', req.ip);
    res.status(429).json({
      error: 'TOO_MANY_REQUESTS',
      messageAr: 'تم قفل محاولات الدخول لهذا الحساب مؤقتاً بسبب محاولات فاشلة متكررة. يرجى الانتظار 15 دقيقة.',
      messageFr: 'Trop de tentatives échouées pour ce compte. Veuillez patienter 15 minutes.',
    });
    return;
  }

  if (expectedRole === 'admin' && isAdminSetupRequired()) {
    res.status(409).json({
      error: 'ADMIN_SETUP_REQUIRED',
      messageAr:
        'حساب الإدارة غير مُعدّ بعد على هذه النسخة المنشورة. يرجى تعيين اسم المستخدم وكلمة المرور الآن.',
      messageFr:
        'Le compte administrateur n’est pas encore configuré sur cette version publiée. Veuillez le configurer maintenant.',
    });
    return;
  }

  const lookupUsername =
    rawTrimmed.toLowerCase() === CONFIGURED_ADMIN_USERNAME.toLowerCase()
      ? CONFIGURED_ADMIN_USERNAME
      : rawTrimmed;
  const userRow = (
    expectedRole === 'admin'
      ? db
          .prepare(
            `SELECT id, username, password_hash, role, full_name, phone, is_active, company_id, deleted_at
             FROM users
             WHERE role = 'admin' AND LOWER(username) = LOWER(?)`
          )
          .get(lookupUsername)
      : db
          .prepare(
            `SELECT id, username, password_hash, role, full_name, phone, is_active, company_id, deleted_at
             FROM users
             WHERE username = ?`
          )
          .get(lookupUsername)
  ) as
    | {
        id: string;
        username: string;
        password_hash: string;
        role: UserRole;
        full_name: string;
        phone: string | null;
        is_active: number;
        company_id: string | null;
        deleted_at: string | null;
      }
    | undefined;

  const passwordValid = await verifyPasswordAsync(
    password,
    userRow ? userRow.password_hash : DUMMY_PASSWORD_HASH
  );
  if (!userRow || !passwordValid) {
    recordAccountLoginFailure(normalizedKey);
    recordFailedLogin(lookupUsername, 'INVALID_CREDENTIALS', req.ip);
    res.status(401).json({
      error: 'INVALID_CREDENTIALS',
      messageAr: 'اسم المستخدم أو كلمة المرور غير صحيحة.',
      messageFr: 'Nom d’utilisateur ou mot de passe incorrect.',
    });
    return;
  }

  clearAccountLoginFailures(normalizedKey);

  // Enforce strict role separation on login paths (e.g., "أنا عامل" only accepts employee accounts)
  if (expectedRole && userRow.role !== expectedRole) {
    recordFailedLogin(lookupUsername, 'ROLE_MISMATCH', req.ip);
    res.status(403).json({
      error: 'ROLE_MISMATCH',
      messageAr: 'هذا المسار مخصص لفئة حساب مختلفة. يرجى استخدام مسار الدخول المناسب لحسابكم.',
      messageFr: 'Ce portail est réservé à un autre type de compte. Veuillez utiliser votre espace dédié.',
    });
    return;
  }

  if (userRow.is_active !== 1 || userRow.deleted_at) {
    recordFailedLogin(lookupUsername, 'ACCOUNT_DISABLED', req.ip);
    res.status(403).json({
      error: 'ACCOUNT_DISABLED',
      messageAr: 'تم تعطيل هذا الحساب من طرف الإدارة. يرجى التواصل مع إدارة الشركة.',
      messageFr: 'Ce compte a été désactivé par l’administration.',
    });
    return;
  }

  const resolvedPhone = userRow.phone ?? null;

  let companyProfile = null;
  if (userRow.role === 'company' && userRow.company_id) {
    const rawCompany = db
      .prepare(
        `SELECT id, company_type, name, nis_number, manager_name, phone, email,
                wilaya_code, address, is_permanent_client, approval_status, deleted_at
         FROM companies WHERE id = ?`
      )
      .get(userRow.company_id) as
      | {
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
          deleted_at: string | null;
        }
      | undefined;

    if (!rawCompany || rawCompany.approval_status !== 'approved' || rawCompany.deleted_at) {
      recordFailedLogin(lookupUsername, 'COMPANY_NOT_APPROVED', req.ip);
      res.status(403).json({
        error: 'COMPANY_NOT_APPROVED',
        messageAr: 'حساب المؤسسة غير مفعل حالياً.',
        messageFr: 'Le compte de l’établissement n’est pas encore activé.',
      });
      return;
    }

    const { deleted_at: _deletedAt, ...safeCompany } = rawCompany;
    companyProfile = safeCompany;
  }

  // Fail closed if Admin 2FA was enabled in DB but its encrypted secret is unreadable
  if (userRow.role === 'admin' && isAdminTotpMisconfigured()) {
    res.setHeader('Cache-Control', 'private, no-store');
    res.status(503).json({
      error: 'TWO_FACTOR_CONFIG_ERROR',
      messageAr:
        'تعذر التحقق من مفتاح المصادقة الثنائية. يرجى ضبط ADMIN_TOTP_SECRET في إعدادات الأسرار لإتمام الدخول.',
      messageFr:
        'Clé 2FA inaccessible. Veuillez configurer ADMIN_TOTP_SECRET dans les secrets pour vous connecter.',
    });
    return;
  }

  // When Admin 2FA (Google Authenticator) is enabled, return a short-lived challenge and NEVER issue a session yet
  if (userRow.role === 'admin' && isAdminTotpEnabled()) {
    const rawTwoFactorToken = crypto.randomBytes(32).toString('hex');
    const challengeHash = hashSessionToken(rawTwoFactorToken);
    const now = new Date();
    const challengeExpiresAt = new Date(now.getTime() + 5 * 60 * 1000).toISOString();
    const rememberDeviceFlag = rememberMe === false ? 0 : 1;

    db.transaction(() => {
      db.prepare('DELETE FROM admin_2fa_challenges WHERE expires_at <= ?').run(now.toISOString());
      db.prepare(
        `INSERT INTO admin_2fa_challenges (id, token_hash, user_id, remember_device, attempts, expires_at, created_at)
         VALUES (?, ?, ?, ?, 0, ?, ?)`
      ).run(
        crypto.randomUUID(),
        challengeHash,
        userRow.id,
        rememberDeviceFlag,
        challengeExpiresAt,
        now.toISOString()
      );
    })();

    res.setHeader('Cache-Control', 'private, no-store');
    res.json({
      requiresTwoFactor: true,
      twoFactorMethod: 'totp',
      twoFactorToken: rawTwoFactorToken,
      expiresInSec: 300,
      username: userRow.username,
    });
    return;
  }

  const isHttps = isRequestHttps(req);
  const existingAdminRememberCookie = extractCookieFromHeader(
    req.headers.cookie,
    ADMIN_REMEMBER_COOKIE_NAME
  );
  const existingRememberCookie = extractCookieFromHeader(
    req.headers.cookie,
    COMPANY_REMEMBER_COOKIE_NAME
  );
  const existingEmployeeRememberCookie = extractCookieFromHeader(
    req.headers.cookie,
    EMPLOYEE_REMEMBER_COOKIE_NAME
  );
  const existingDeviceCookie = extractCookieFromHeader(req.headers.cookie, DEVICE_ID_COOKIE_NAME);

  const shouldRememberAdmin = userRow.role === 'admin' && rememberMe !== false;
  const shouldRememberCompany =
    userRow.role === 'company' && Boolean(companyProfile) && rememberMe === true;
  const isEmployeeSession = userRow.role === 'employee';

  const sessionTtlMs = shouldRememberAdmin
    ? ADMIN_SESSION_TTL_MS
    : isEmployeeSession
    ? EMPLOYEE_SESSION_TTL_MS
    : shouldRememberCompany
    ? COMPANY_REMEMBER_TTL_MS
    : undefined;
  const sessionTtlSec = shouldRememberAdmin
    ? ADMIN_SESSION_TTL_SEC
    : isEmployeeSession
    ? EMPLOYEE_SESSION_TTL_SEC
    : shouldRememberCompany
    ? COMPANY_REMEMBER_TTL_SEC
    : SESSION_TTL_SEC;

  const token = createSession(userRow.id, sessionTtlMs);

  res.setHeader('Cache-Control', 'private, no-store');
  setSessionCookie(res, token, isHttps, sessionTtlSec);

  // Enforce strict 1-account-per-device isolation so sessions can never mix across accounts or roles
  let rememberDeviceKeyId: string | null = null;
  const sanitizedPublicKey = sanitizeEcPublicKeyJwk(devicePublicKeyJwk);

  if (shouldRememberAdmin) {
    if (existingAdminRememberCookie) {
      revokeAdminRememberToken(existingAdminRememberCookie, null);
    }
    revokeCompanyRememberToken(existingRememberCookie, existingDeviceCookie);
    revokeEmployeeRememberToken(existingEmployeeRememberCookie, existingDeviceCookie);
    if (existingRememberCookie) {
      clearCompanyRememberCookie(res, isHttps);
    }
    if (existingEmployeeRememberCookie) {
      clearEmployeeRememberCookie(res, isHttps);
    }
    const deviceId = isValidDeviceId(existingDeviceCookie)
      ? existingDeviceCookie.trim()
      : generateDeviceId();
    const adminRememberToken = createAdminRememberToken(userRow.id, deviceId);
    setAdminRememberCookies(res, adminRememberToken, deviceId, isHttps);

    if (sanitizedPublicKey) {
      rememberDeviceKeyId = registerDeviceRememberKey({
        userId: userRow.id,
        role: 'admin',
        companyId: null,
        publicKeyJwk: sanitizedPublicKey,
        ttlMs: ADMIN_SESSION_TTL_MS,
        previousDeviceKeyId,
      });
    } else if (isValidDeviceKeyId(previousDeviceKeyId)) {
      revokeDeviceRememberKey(previousDeviceKeyId);
    }
  } else if (shouldRememberCompany && companyProfile) {
    if (existingAdminRememberCookie) {
      revokeAdminRememberToken(existingAdminRememberCookie, null);
      clearAdminRememberCookie(res, isHttps);
    }
    if (existingRememberCookie) {
      revokeCompanyRememberToken(existingRememberCookie, null);
    }
    if (existingEmployeeRememberCookie) {
      revokeEmployeeRememberToken(existingEmployeeRememberCookie, null);
      clearEmployeeRememberCookie(res, isHttps);
    }
    const deviceId = isValidDeviceId(existingDeviceCookie)
      ? existingDeviceCookie.trim()
      : generateDeviceId();
    const rememberToken = createCompanyRememberToken(userRow.id, companyProfile.id, deviceId);
    setCompanyRememberCookies(res, rememberToken, deviceId, isHttps);

    if (sanitizedPublicKey) {
      rememberDeviceKeyId = registerDeviceRememberKey({
        userId: userRow.id,
        role: 'company',
        companyId: companyProfile.id,
        publicKeyJwk: sanitizedPublicKey,
        ttlMs: COMPANY_REMEMBER_TTL_MS,
        previousDeviceKeyId,
      });
    } else if (isValidDeviceKeyId(previousDeviceKeyId)) {
      revokeDeviceRememberKey(previousDeviceKeyId);
    }
  } else if (isEmployeeSession) {
    if (existingAdminRememberCookie) {
      revokeAdminRememberToken(existingAdminRememberCookie, null);
      clearAdminRememberCookie(res, isHttps);
    }
    if (existingRememberCookie) {
      revokeCompanyRememberToken(existingRememberCookie, null);
      clearCompanyRememberCookie(res, isHttps);
    }
    if (existingEmployeeRememberCookie) {
      revokeEmployeeRememberToken(existingEmployeeRememberCookie, null);
    }
    const deviceId = isValidDeviceId(existingDeviceCookie)
      ? existingDeviceCookie.trim()
      : generateDeviceId();
    const employeeRememberToken = createEmployeeRememberToken(userRow.id, deviceId);
    setEmployeeRememberCookies(res, employeeRememberToken, deviceId, isHttps);

    if (sanitizedPublicKey) {
      rememberDeviceKeyId = registerDeviceRememberKey({
        userId: userRow.id,
        role: 'employee',
        companyId: null,
        publicKeyJwk: sanitizedPublicKey,
        ttlMs: EMPLOYEE_SESSION_TTL_MS,
        previousDeviceKeyId,
      });
    } else if (isValidDeviceKeyId(previousDeviceKeyId)) {
      revokeDeviceRememberKey(previousDeviceKeyId);
    }
  } else {
    revokeAdminRememberToken(existingAdminRememberCookie, existingDeviceCookie);
    revokeCompanyRememberToken(existingRememberCookie, existingDeviceCookie);
    revokeEmployeeRememberToken(existingEmployeeRememberCookie, existingDeviceCookie);
    if (existingAdminRememberCookie) {
      clearAdminRememberCookie(res, isHttps);
    }
    if (existingRememberCookie) {
      clearCompanyRememberCookie(res, isHttps);
    }
    if (existingEmployeeRememberCookie) {
      clearEmployeeRememberCookie(res, isHttps);
    }
    if (isValidDeviceKeyId(previousDeviceKeyId)) {
      revokeDeviceRememberKey(previousDeviceKeyId);
    }
  }

  res.json({
    token,
    rememberDeviceKeyId,
    user: {
      id: userRow.id,
      username: userRow.username,
      role: userRow.role,
      full_name: userRow.full_name,
      phone: resolvedPhone,
      is_active: userRow.is_active,
      company_id: userRow.company_id,
    },
    company: companyProfile,
  });
});

authRoutes.post(
  '/auth/admin-2fa/verify',
  loginIpRateLimiter,
  twoFactorVerifyLimiter,
  async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    const {
      twoFactorToken,
      code,
      isBackupCode,
      rememberMe,
      devicePublicKeyJwk,
      previousDeviceKeyId,
    } = (req.body || {}) as {
      twoFactorToken?: unknown;
      code?: unknown;
      isBackupCode?: unknown;
      rememberMe?: unknown;
      devicePublicKeyJwk?: unknown;
      previousDeviceKeyId?: unknown;
    };

    if (
      typeof twoFactorToken !== 'string' ||
      twoFactorToken.length < 32 ||
      twoFactorToken.length > 256 ||
      typeof code !== 'string' ||
      !code.trim() ||
      code.length > 64
    ) {
      res.status(400).json({
        error: 'MISSING_2FA_CODE',
        messageAr: 'يرجى إدخال رمز التحقق من تطبيق Google Authenticator.',
        messageFr: 'Veuillez saisir le code de vérification Google Authenticator.',
      });
      return;
    }

    const tokenHash = hashSessionToken(twoFactorToken.trim());
    const challenge = db
      .prepare(
        `SELECT c.id, c.user_id, c.remember_device, c.attempts, c.expires_at,
                u.username, u.role, u.full_name, u.phone, u.is_active, u.company_id, u.deleted_at
         FROM admin_2fa_challenges c
         JOIN users u ON u.id = c.user_id
         WHERE c.token_hash = ?`
      )
      .get(tokenHash) as
      | {
          id: string;
          user_id: string;
          remember_device: number;
          attempts: number;
          expires_at: string;
          username: string;
          role: UserRole;
          full_name: string;
          phone: string | null;
          is_active: number;
          company_id: string | null;
          deleted_at: string | null;
        }
      | undefined;

    if (!challenge || new Date(challenge.expires_at).getTime() <= Date.now()) {
      if (challenge) {
        db.prepare('DELETE FROM admin_2fa_challenges WHERE id = ?').run(challenge.id);
      }
      res.status(401).json({
        error: 'TWO_FACTOR_CHALLENGE_EXPIRED',
        messageAr: 'انتهت صلاحية جلسة التحقق الثنائي. يرجى إدخال كلمة المرور مجدداً.',
        messageFr: 'Le défi de vérification a expiré. Veuillez ressaisir votre mot de passe.',
      });
      return;
    }

    if (challenge.attempts >= 5) {
      db.prepare('DELETE FROM admin_2fa_challenges WHERE id = ?').run(challenge.id);
      res.status(401).json({
        error: 'TWO_FACTOR_MAX_ATTEMPTS',
        messageAr: 'تم استنفاد محاولات الرمز الثنائي. يرجى تسجيل الدخول بكلمة المرور مجدداً.',
        messageFr: 'Nombre maximal de tentatives atteint. Veuillez vous reconnecter.',
      });
      return;
    }

    if (challenge.role !== 'admin' || challenge.is_active !== 1 || challenge.deleted_at) {
      db.prepare('DELETE FROM admin_2fa_challenges WHERE id = ?').run(challenge.id);
      res.status(403).json({
        error: 'ACCOUNT_DISABLED',
        messageAr: 'تم تعطيل حساب الإدارة.',
        messageFr: 'Ce compte administrateur est désactivé.',
      });
      return;
    }

    if (!isAdminTotpEnabled()) {
      db.prepare('DELETE FROM admin_2fa_challenges WHERE id = ?').run(challenge.id);
      res.status(409).json({
        error: 'TWO_FACTOR_NOT_CONFIGURED',
        messageAr: 'المصادقة الثنائية غير مفعلة حالياً.',
        messageFr: 'L’authentification à deux facteurs n’est pas activée.',
      });
      return;
    }

    const useBackup = isBackupCode === true;
    let verifiedOk = false;
    let acceptedStep: number | null = null;
    let matchedBackupIndex = -1;
    let backupHashes: string[] = [];

    if (useBackup) {
      const normalizedBackup = normalizeRecoveryCode(code);
      backupHashes = getAdminTotpBackupHashes();
      for (let i = 0; i < backupHashes.length; i += 1) {
        if (await verifyPasswordAsync(normalizedBackup, backupHashes[i])) {
          verifiedOk = true;
          matchedBackupIndex = i;
          break;
        }
      }
    } else {
      const secretBase32 = getAdminTotpSecret();
      if (secretBase32) {
        const lastStep = getAdminTotpLastStep();
        const result = verifyTotpCode(secretBase32, code, {
          window: 1,
          lastAcceptedStep: lastStep,
        });
        verifiedOk = result.valid;
        acceptedStep = result.step;
      }
    }

    if (!verifiedOk) {
      const nextAttempts = challenge.attempts + 1;
      if (nextAttempts >= 5) {
        db.prepare('DELETE FROM admin_2fa_challenges WHERE id = ?').run(challenge.id);
      } else {
        db.prepare('UPDATE admin_2fa_challenges SET attempts = ? WHERE id = ?').run(
          nextAttempts,
          challenge.id
        );
      }
      recordFailedLogin(challenge.username, 'INVALID_2FA_CODE', req.ip);
      const remaining = Math.max(0, 5 - nextAttempts);
      res.status(401).json({
        error: remaining === 0 ? 'TWO_FACTOR_MAX_ATTEMPTS' : 'INVALID_2FA_CODE',
        remainingAttempts: remaining,
        messageAr:
          remaining === 0
            ? 'الرمز غير صحيح وتم إغلاق المحاولة الحالية. يرجى إعادة إدخال كلمة المرور.'
            : useBackup
            ? `رمز الاسترداد الاحتياطي غير صحيح أو مستخدم مسبقاً (متبقي ${remaining} محاولات).`
            : `رمز Google Authenticator غير صحيح أو منتهي الصلاحية (متبقي ${remaining} محاولات).`,
        messageFr:
          remaining === 0
            ? 'Code incorrect. Veuillez ressaisir votre mot de passe.'
            : useBackup
            ? `Code de secours invalide ou déjà utilisé (${remaining} tentatives restantes).`
            : `Code Google Authenticator incorrect ou expiré (${remaining} tentatives restantes).`,
      });
      return;
    }

    // Consume 2FA challenge and commit anti-replay step / backup code usage atomically
    db.transaction(() => {
      db.prepare('DELETE FROM admin_2fa_challenges WHERE id = ?').run(challenge.id);
      if (acceptedStep !== null) {
        setAdminTotpLastStep(acceptedStep);
      }
      if (matchedBackupIndex >= 0) {
        const remainingHashes = backupHashes.filter((_, idx) => idx !== matchedBackupIndex);
        setAdminTotpBackupHashes(remainingHashes);
      }
    })();

    clearAccountLoginFailures(challenge.username.trim().toLowerCase());

    const isHttps = isRequestHttps(req);
    const existingAdminRememberCookie = extractCookieFromHeader(
      req.headers.cookie,
      ADMIN_REMEMBER_COOKIE_NAME
    );
    const existingRememberCookie = extractCookieFromHeader(
      req.headers.cookie,
      COMPANY_REMEMBER_COOKIE_NAME
    );
    const existingEmployeeRememberCookie = extractCookieFromHeader(
      req.headers.cookie,
      EMPLOYEE_REMEMBER_COOKIE_NAME
    );
    const existingDeviceCookie = extractCookieFromHeader(req.headers.cookie, DEVICE_ID_COOKIE_NAME);

    revokeCompanyRememberToken(existingRememberCookie, existingDeviceCookie);
    revokeEmployeeRememberToken(existingEmployeeRememberCookie, existingDeviceCookie);
    if (existingRememberCookie) clearCompanyRememberCookie(res, isHttps);
    if (existingEmployeeRememberCookie) clearEmployeeRememberCookie(res, isHttps);

    const shouldRememberDevice =
      rememberMe !== undefined ? rememberMe !== false : challenge.remember_device === 1;

    const token = createSession(
      challenge.user_id,
      shouldRememberDevice ? ADMIN_SESSION_TTL_MS : undefined
    );
    setSessionCookie(
      res,
      token,
      isHttps,
      shouldRememberDevice ? ADMIN_SESSION_TTL_SEC : SESSION_TTL_SEC
    );

    const sanitizedPublicKey = sanitizeEcPublicKeyJwk(devicePublicKeyJwk);
    let rememberDeviceKeyId: string | null = null;

    if (shouldRememberDevice) {
      if (existingAdminRememberCookie) {
        revokeAdminRememberToken(existingAdminRememberCookie, null);
      }
      const deviceId = isValidDeviceId(existingDeviceCookie)
        ? existingDeviceCookie.trim()
        : generateDeviceId();
      const adminRememberToken = createAdminRememberToken(challenge.user_id, deviceId);
      setAdminRememberCookies(res, adminRememberToken, deviceId, isHttps);

      if (sanitizedPublicKey) {
        rememberDeviceKeyId = registerDeviceRememberKey({
          userId: challenge.user_id,
          role: 'admin',
          companyId: null,
          publicKeyJwk: sanitizedPublicKey,
          ttlMs: ADMIN_SESSION_TTL_MS,
          previousDeviceKeyId,
        });
      } else if (isValidDeviceKeyId(previousDeviceKeyId)) {
        revokeDeviceRememberKey(previousDeviceKeyId);
      }
    } else {
      revokeAdminRememberToken(existingAdminRememberCookie, existingDeviceCookie);
      if (existingAdminRememberCookie) clearAdminRememberCookie(res, isHttps);
      if (isValidDeviceKeyId(previousDeviceKeyId)) {
        revokeDeviceRememberKey(previousDeviceKeyId);
      }
    }

    res.json({
      token,
      rememberDeviceKeyId,
      user: {
        id: challenge.user_id,
        username: challenge.username,
        role: 'admin',
        full_name: challenge.full_name,
        phone: challenge.phone ?? null,
        is_active: challenge.is_active,
        company_id: null,
      },
      company: null,
    });
  }
);

authRoutes.post('/auth/logout', (req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  const token = extractTokenFromRequest(req);
  if (token) {
    revokeSession(token);
    disconnectSessionSockets(token);
  }
  const isHttps = isRequestHttps(req);
  clearSessionCookie(res, isHttps);

  // Keep device-bound remember credentials intact on standard logout so quick re-entry works,
  // unless the caller explicitly requests forgetting this device.
  if (req.body && typeof req.body === 'object') {
    const body = req.body as { forgetDevice?: boolean; deviceKeyId?: unknown };
    if (body.forgetDevice === true) {
      const existingAdminRememberCookie = extractCookieFromHeader(
        req.headers.cookie,
        ADMIN_REMEMBER_COOKIE_NAME
      );
      const existingRememberCookie = extractCookieFromHeader(
        req.headers.cookie,
        COMPANY_REMEMBER_COOKIE_NAME
      );
      const existingEmployeeRememberCookie = extractCookieFromHeader(
        req.headers.cookie,
        EMPLOYEE_REMEMBER_COOKIE_NAME
      );
      const existingDeviceCookie = extractCookieFromHeader(
        req.headers.cookie,
        DEVICE_ID_COOKIE_NAME
      );
      revokeAdminRememberToken(existingAdminRememberCookie, existingDeviceCookie);
      revokeCompanyRememberToken(existingRememberCookie, existingDeviceCookie);
      revokeEmployeeRememberToken(existingEmployeeRememberCookie, existingDeviceCookie);
      clearAdminRememberCookie(res, isHttps);
      clearCompanyRememberCookie(res, isHttps);
      clearEmployeeRememberCookie(res, isHttps);
      if (isValidDeviceKeyId(body.deviceKeyId)) {
        revokeDeviceRememberKey(body.deviceKeyId);
      }
    }
  }

  res.json({ ok: true });
});

authRoutes.post('/auth/session-restore', loginIpRateLimiter, (req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  const isHttps = isRequestHttps(req);
  const rawRemember = extractCookieFromHeader(req.headers.cookie, ADMIN_REMEMBER_COOKIE_NAME);
  const rawDeviceId = extractCookieFromHeader(req.headers.cookie, DEVICE_ID_COOKIE_NAME);
  const verified = verifyAdminRememberToken(rawRemember, rawDeviceId);

  if (!verified || !isValidDeviceId(rawDeviceId)) {
    if (rawRemember) {
      revokeAdminRememberToken(rawRemember, rawDeviceId);
      clearAdminRememberCookie(res, isHttps);
    }
    res.json({ restored: false });
    return;
  }

  const rotatedRememberToken = rotateAdminRememberToken(verified.tokenRowId);
  const sessionToken = createSession(verified.user.id, ADMIN_SESSION_TTL_MS);

  setSessionCookie(res, sessionToken, isHttps, ADMIN_SESSION_TTL_SEC);
  setAdminRememberCookies(res, rotatedRememberToken, rawDeviceId.trim(), isHttps);

  res.json({
    restored: true,
    token: sessionToken,
    user: verified.user,
  });
});

authRoutes.post('/auth/admin-remember-status-key', (req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  const { deviceKeyId } = (req.body || {}) as { deviceKeyId?: unknown };
  const record = lookupActiveDeviceRememberKey(deviceKeyId, 'admin');
  if (!record) {
    res.json({ remembered: false });
    return;
  }

  res.json({
    remembered: true,
    username: record.user.username,
  });
});

authRoutes.get('/auth/company-remember-status', (req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  const rawRemember = extractCookieFromHeader(req.headers.cookie, COMPANY_REMEMBER_COOKIE_NAME);
  const rawDeviceId = extractCookieFromHeader(req.headers.cookie, DEVICE_ID_COOKIE_NAME);
  const verified = verifyCompanyRememberToken(rawRemember, rawDeviceId);

  if (!verified) {
    if (rawRemember) {
      const isHttps = isRequestHttps(req);
      clearCompanyRememberCookie(res, isHttps);
    }
    res.json({ remembered: false });
    return;
  }

  res.json({
    remembered: true,
    companyName: verified.company.name,
    username: verified.user.username,
  });
});

authRoutes.post('/auth/company-remember-status-key', (req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  const { deviceKeyId } = (req.body || {}) as { deviceKeyId?: unknown };
  const record = lookupActiveDeviceRememberKey(deviceKeyId, 'company');
  if (!record || !record.company) {
    res.json({ remembered: false });
    return;
  }

  res.json({
    remembered: true,
    companyName: record.company.name,
    username: record.user.username,
  });
});

authRoutes.post('/auth/company-remember-login', loginIpRateLimiter, (req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  const isHttps = isRequestHttps(req);
  const rawRemember = extractCookieFromHeader(req.headers.cookie, COMPANY_REMEMBER_COOKIE_NAME);
  const rawDeviceId = extractCookieFromHeader(req.headers.cookie, DEVICE_ID_COOKIE_NAME);
  const verified = verifyCompanyRememberToken(rawRemember, rawDeviceId);

  if (!verified || !isValidDeviceId(rawDeviceId)) {
    revokeCompanyRememberToken(rawRemember, rawDeviceId);
    clearCompanyRememberCookie(res, isHttps);
    res.status(401).json({
      error: 'REMEMBER_SESSION_EXPIRED',
      messageAr: 'انتهت صلاحية الدخول السريع المحفوظ على هذا الجهاز. يرجى إدخال بيانات الحساب مجدداً.',
      messageFr: 'La session mémorisée sur cet appareil a expiré. Veuillez vous reconnecter.',
    });
    return;
  }

  // Rotate token and slide the 400-day device-bound session forward
  const rotatedRememberToken = rotateCompanyRememberToken(verified.tokenRowId);
  const sessionToken = createSession(verified.user.id, COMPANY_REMEMBER_TTL_MS);

  setSessionCookie(res, sessionToken, isHttps, COMPANY_REMEMBER_TTL_SEC);
  setCompanyRememberCookies(res, rotatedRememberToken, rawDeviceId.trim(), isHttps);

  res.json({
    token: sessionToken,
    user: verified.user,
    company: verified.company,
  });
});

authRoutes.get('/auth/employee-remember-status', (req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  const rawRemember = extractCookieFromHeader(req.headers.cookie, EMPLOYEE_REMEMBER_COOKIE_NAME);
  const rawDeviceId = extractCookieFromHeader(req.headers.cookie, DEVICE_ID_COOKIE_NAME);
  const verified = verifyEmployeeRememberToken(rawRemember, rawDeviceId);

  if (!verified) {
    if (rawRemember) {
      const isHttps = isRequestHttps(req);
      clearEmployeeRememberCookie(res, isHttps);
    }
    res.json({ remembered: false });
    return;
  }

  res.json({
    remembered: true,
    fullName: verified.user.full_name,
    username: verified.user.username,
  });
});

authRoutes.post('/auth/employee-remember-status-key', (req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  const { deviceKeyId } = (req.body || {}) as { deviceKeyId?: unknown };
  const record = lookupActiveDeviceRememberKey(deviceKeyId, 'employee');
  if (!record) {
    res.json({ remembered: false });
    return;
  }

  res.json({
    remembered: true,
    fullName: record.user.full_name,
    username: record.user.username,
  });
});

authRoutes.post('/auth/employee-remember-login', loginIpRateLimiter, (req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  const isHttps = isRequestHttps(req);
  const rawRemember = extractCookieFromHeader(req.headers.cookie, EMPLOYEE_REMEMBER_COOKIE_NAME);
  const rawDeviceId = extractCookieFromHeader(req.headers.cookie, DEVICE_ID_COOKIE_NAME);
  const verified = verifyEmployeeRememberToken(rawRemember, rawDeviceId);

  if (!verified || !isValidDeviceId(rawDeviceId)) {
    revokeEmployeeRememberToken(rawRemember, rawDeviceId);
    clearEmployeeRememberCookie(res, isHttps);
    res.status(401).json({
      error: 'REMEMBER_SESSION_EXPIRED',
      messageAr:
        'تم تحديث بيانات الدخول من طرف الإدارة أو انتهت الجلسة على هذا الجهاز. يرجى إدخال بياناتك الجديدة.',
      messageFr:
        'Vos identifiants ont été modifiés par l’administration ou la session a expiré. Veuillez vous reconnecter.',
    });
    return;
  }

  // Rotate token and slide the 400-day device-bound employee session forward
  const rotatedRememberToken = rotateEmployeeRememberToken(verified.tokenRowId);
  const sessionToken = createSession(verified.user.id, EMPLOYEE_SESSION_TTL_MS);

  setSessionCookie(res, sessionToken, isHttps, EMPLOYEE_SESSION_TTL_SEC);
  setEmployeeRememberCookies(res, rotatedRememberToken, rawDeviceId.trim(), isHttps);

  res.json({
    token: sessionToken,
    user: verified.user,
    company: null,
  });
});

authRoutes.post('/auth/device-remember-challenge', loginIpRateLimiter, (req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  const { deviceKeyId, expectedRole } = (req.body || {}) as {
    deviceKeyId?: unknown;
    expectedRole?: 'admin' | 'company' | 'employee';
  };
  const roleFilter =
    expectedRole === 'admin' || expectedRole === 'company' || expectedRole === 'employee'
      ? expectedRole
      : undefined;
  const record = lookupActiveDeviceRememberKey(deviceKeyId, roleFilter);
  if (!record) {
    res.status(401).json({
      error: 'REMEMBER_SESSION_EXPIRED',
      messageAr: 'انتهت صلاحية الجلسة المحفوظة على هذا الجهاز. يرجى تسجيل الدخول مجدداً.',
      messageFr: 'La session mémorisée sur cet appareil a expiré. Veuillez vous reconnecter.',
    });
    return;
  }

  const { challengeId, challenge } = issueDeviceRememberChallenge(record.deviceKeyId);
  res.json({ challengeId, challenge });
});

authRoutes.post('/auth/device-remember-verify', loginIpRateLimiter, (req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  const { deviceKeyId, challengeId, signature, expectedRole } = (req.body || {}) as {
    deviceKeyId?: unknown;
    challengeId?: unknown;
    signature?: unknown;
    expectedRole?: 'admin' | 'company' | 'employee';
  };
  if (
    !isValidDeviceKeyId(deviceKeyId) ||
    typeof challengeId !== 'string' ||
    !challengeId.trim() ||
    typeof signature !== 'string' ||
    signature.length < 40 ||
    signature.length > 200
  ) {
    res.status(400).json({ error: 'INVALID_CHALLENGE_PAYLOAD' });
    return;
  }

  const roleFilter =
    expectedRole === 'admin' || expectedRole === 'company' || expectedRole === 'employee'
      ? expectedRole
      : undefined;
  const verified = verifyAndConsumeDeviceChallenge({
    deviceKeyId: deviceKeyId.trim(),
    challengeId: challengeId.trim(),
    signatureBase64: signature.trim(),
    expectedRole: roleFilter,
  });

  if (!verified) {
    res.status(401).json({
      error: 'REMEMBER_SESSION_EXPIRED',
      messageAr: 'انتهت صلاحية الجلسة المحفوظة على هذا الجهاز. يرجى تسجيل الدخول مجدداً.',
      messageFr: 'La session mémorisée sur cet appareil a expiré. Veuillez vous reconnecter.',
    });
    return;
  }

  const isHttps = isRequestHttps(req);
  const isAdmin = verified.role === 'admin';
  const isEmployee = verified.role === 'employee';
  const ttlMs = isAdmin
    ? ADMIN_SESSION_TTL_MS
    : isEmployee
    ? EMPLOYEE_SESSION_TTL_MS
    : COMPANY_REMEMBER_TTL_MS;
  const ttlSec = isAdmin
    ? ADMIN_SESSION_TTL_SEC
    : isEmployee
    ? EMPLOYEE_SESSION_TTL_SEC
    : COMPANY_REMEMBER_TTL_SEC;
  const sessionToken = createSession(verified.user.id, ttlMs);
  setSessionCookie(res, sessionToken, isHttps, ttlSec);

  if (isAdmin) {
    const existingDeviceCookie = extractCookieFromHeader(req.headers.cookie, DEVICE_ID_COOKIE_NAME);
    const deviceId = isValidDeviceId(existingDeviceCookie)
      ? existingDeviceCookie.trim()
      : generateDeviceId();
    const adminRememberToken = createAdminRememberToken(verified.user.id, deviceId);
    setAdminRememberCookies(res, adminRememberToken, deviceId, isHttps);
    clearCompanyRememberCookie(res, isHttps);
    clearEmployeeRememberCookie(res, isHttps);
  } else if (verified.role === 'company' && verified.company) {
    const existingDeviceCookie = extractCookieFromHeader(req.headers.cookie, DEVICE_ID_COOKIE_NAME);
    const deviceId = isValidDeviceId(existingDeviceCookie)
      ? existingDeviceCookie.trim()
      : generateDeviceId();
    const rememberToken = createCompanyRememberToken(
      verified.user.id,
      verified.company.id,
      deviceId
    );
    setCompanyRememberCookies(res, rememberToken, deviceId, isHttps);
    clearEmployeeRememberCookie(res, isHttps);
    clearAdminRememberCookie(res, isHttps);
  } else if (verified.role === 'employee') {
    const existingDeviceCookie = extractCookieFromHeader(req.headers.cookie, DEVICE_ID_COOKIE_NAME);
    const deviceId = isValidDeviceId(existingDeviceCookie)
      ? existingDeviceCookie.trim()
      : generateDeviceId();
    const employeeRememberToken = createEmployeeRememberToken(verified.user.id, deviceId);
    setEmployeeRememberCookies(res, employeeRememberToken, deviceId, isHttps);
    clearCompanyRememberCookie(res, isHttps);
    clearAdminRememberCookie(res, isHttps);
  }

  res.json({
    token: sessionToken,
    user: verified.user,
    company: verified.company,
  });
});

authRoutes.post('/auth/company-remember-forget', (req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  const isHttps = isRequestHttps(req);
  const rawAdminRemember = extractCookieFromHeader(req.headers.cookie, ADMIN_REMEMBER_COOKIE_NAME);
  const rawRemember = extractCookieFromHeader(req.headers.cookie, COMPANY_REMEMBER_COOKIE_NAME);
  const rawEmployeeRemember = extractCookieFromHeader(
    req.headers.cookie,
    EMPLOYEE_REMEMBER_COOKIE_NAME
  );
  const rawDeviceId = extractCookieFromHeader(req.headers.cookie, DEVICE_ID_COOKIE_NAME);
  revokeAdminRememberToken(rawAdminRemember, rawDeviceId);
  revokeCompanyRememberToken(rawRemember, rawDeviceId);
  revokeEmployeeRememberToken(rawEmployeeRemember, rawDeviceId);
  clearAdminRememberCookie(res, isHttps);
  clearCompanyRememberCookie(res, isHttps);
  clearEmployeeRememberCookie(res, isHttps);
  if (req.body && typeof req.body === 'object') {
    const { deviceKeyId } = req.body as { deviceKeyId?: unknown };
    if (isValidDeviceKeyId(deviceKeyId)) {
      revokeDeviceRememberKey(deviceKeyId);
    }
  }
  res.json({ ok: true });
});

authRoutes.get('/auth/me', (req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  const token = extractTokenFromRequest(req);
  const user = authenticateToken(token);
  if (!user) {
    res.status(401).json({ error: 'UNAUTHORIZED' });
    return;
  }

  // Sliding max-duration renewal for admin, employee & remembered company sessions so active devices stay signed in long-term
  const isHttps = isRequestHttps(req);
  if (user.role === 'admin' && token) {
    const rawAdminRemember = extractCookieFromHeader(req.headers.cookie, ADMIN_REMEMBER_COOKIE_NAME);
    const rawDeviceId = extractCookieFromHeader(req.headers.cookie, DEVICE_ID_COOKIE_NAME);
    const verifiedAdmin = verifyAdminRememberToken(rawAdminRemember, rawDeviceId);
    if (verifiedAdmin && verifiedAdmin.user.id === user.id && isValidDeviceId(rawDeviceId)) {
      extendSessionExpiry(token, ADMIN_SESSION_TTL_MS);
      setSessionCookie(res, token, isHttps, ADMIN_SESSION_TTL_SEC);
      const rotated = rotateAdminRememberToken(verifiedAdmin.tokenRowId);
      setAdminRememberCookies(res, rotated, rawDeviceId.trim(), isHttps);
    } else {
      extendSessionExpiry(token, ADMIN_SESSION_TTL_MS);
      setSessionCookie(res, token, isHttps, ADMIN_SESSION_TTL_SEC);
    }
  } else if (user.role === 'employee' && token) {
    extendSessionExpiry(token, EMPLOYEE_SESSION_TTL_MS);
    setSessionCookie(res, token, isHttps, EMPLOYEE_SESSION_TTL_SEC);
    const rawEmpRemember = extractCookieFromHeader(req.headers.cookie, EMPLOYEE_REMEMBER_COOKIE_NAME);
    const rawDeviceId = extractCookieFromHeader(req.headers.cookie, DEVICE_ID_COOKIE_NAME);
    const verifiedEmp = verifyEmployeeRememberToken(rawEmpRemember, rawDeviceId);
    if (verifiedEmp && verifiedEmp.user.id === user.id && isValidDeviceId(rawDeviceId)) {
      const rotated = rotateEmployeeRememberToken(verifiedEmp.tokenRowId);
      setEmployeeRememberCookies(res, rotated, rawDeviceId.trim(), isHttps);
    }
  } else if (user.role === 'company' && token) {
    const rawCompRemember = extractCookieFromHeader(req.headers.cookie, COMPANY_REMEMBER_COOKIE_NAME);
    const rawDeviceId = extractCookieFromHeader(req.headers.cookie, DEVICE_ID_COOKIE_NAME);
    const verifiedComp = verifyCompanyRememberToken(rawCompRemember, rawDeviceId);
    if (verifiedComp && verifiedComp.user.id === user.id && isValidDeviceId(rawDeviceId)) {
      extendSessionExpiry(token, COMPANY_REMEMBER_TTL_MS);
      setSessionCookie(res, token, isHttps, COMPANY_REMEMBER_TTL_SEC);
      const rotated = rotateCompanyRememberToken(verifiedComp.tokenRowId);
      setCompanyRememberCookies(res, rotated, rawDeviceId.trim(), isHttps);
    }
  }

  let company = null;
  if (user.role === 'company' && user.company_id) {
    company = db
      .prepare(
        `SELECT id, company_type, name, nis_number, manager_name, phone, email,
                wilaya_code, address, is_permanent_client, approval_status
         FROM companies WHERE id = ? AND deleted_at IS NULL`
      )
      .get(user.company_id);
  }

  res.json({ user, company });
});

// Explicit guard: no self-registration for employees!
authRoutes.post('/auth/register-employee', requireAuth, (_req, res) => {
  res.status(403).json({
    error: 'FORBIDDEN',
    messageAr: 'لا يوجد تسجيل ذاتي للعمال. يتم إنشاء حسابات العمال حصرياً من واجهة الإدارة.',
    messageFr: 'L’auto-inscription des employés est interdite. Seule l’administration crée les comptes employés.',
  });
});

// Public Company Registration Request (Section 4 & Section 20.1)
authRoutes.post('/public/company-requests', publicRegisterLimiter, (req, res) => {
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
    (nisNumber && (typeof nisNumber !== 'string' || nisNumber.trim().length > 60))
  ) {
    res.status(400).json({
      error: 'VALIDATION_ERROR',
      messageAr: 'يرجى ملء جميع الحقول الرسمية المطلوبة ضمن الحدود المسموح بها.',
      messageFr: 'Veuillez remplir tous les champs officiels obligatoires dans les limites autorisées.',
    });
    return;
  }

  const trimmedEmail = email.trim();
  if (!isValidStrictEmail(trimmedEmail)) {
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
      messageAr: 'يرجى اختيار ولاية صالحة من القائمة.',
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
        messageFr: 'Le nombre d’extincteurs doit être supérieur ou égal à 25 pour les établissements hors Constantine.',
      });
      return;
    }
    resolvedTier = '25_plus';
  }

  const id = crypto.randomUUID();
  const now = new Date().toISOString();

  type RegisterOutcome =
    | { ok: true }
    | { ok: false; existingStatus: string };

  const registerOutcome = db.transaction((): RegisterOutcome => {
    const existingByEmail = db
      .prepare(
        `SELECT id, approval_status
         FROM companies
         WHERE LOWER(TRIM(email)) = ?
           AND deleted_at IS NULL
           AND approval_status IN ('pending', 'approved')
         LIMIT 1`
      )
      .get(normalizedEmail) as { id: string; approval_status: string } | undefined;

    if (existingByEmail) {
      return { ok: false, existingStatus: existingByEmail.approval_status };
    }

    db.prepare(
      `INSERT INTO companies (
         id, user_id, company_type, name, nis_number, manager_name, phone, email,
         wilaya_code, address, extinguisher_tier, approval_status, is_permanent_client, created_at
       ) VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 0, ?)`
    ).run(
      id,
      companyType,
      name.trim(),
      cleanNis,
      managerName.trim(),
      normalizedPhone,
      trimmedEmail,
      wilaya.code,
      address.trim(),
      resolvedTier,
      now
    );

    return { ok: true };
  })();

  if (!registerOutcome.ok) {
    const isApproved = registerOutcome.existingStatus === 'approved';
    res.status(409).json({
      error: 'DUPLICATE_EMAIL',
      messageAr: isApproved
        ? 'تم بالفعل تسجيل حساب مؤسسة بهذا البريد الإلكتروني مسبقاً، ولا يمكن فتح حساب آخر بنفس البريد.'
        : 'تم بالفعل تسجيل طلب فتح حساب بهذا البريد الإلكتروني وهو قيد المراجعة لدى الإدارة، ولا يمكن تكرار الطلب بنفس البريد.',
      messageFr: isApproved
        ? 'Un compte établissement est déjà enregistré avec cette adresse email. Impossible d’ouvrir un autre compte avec la même adresse.'
        : 'Une demande d’ouverture de compte a déjà été enregistrée avec cette adresse email et est déjà transmise à l’administration.',
    });
    return;
  }

  invalidateAdminCache(['overview']);

  createNotification({
    type: 'company_request',
    titleAr: `طلب فتح حساب مؤسسة جديد: ${name.trim()}`,
    titleFr: `Nouvelle demande de compte : ${name.trim()}`,
    messageAr: `${wilaya.nameAr} · المسؤول: ${managerName.trim()} · الهاتف: ${normalizedPhone}`,
    messageFr: `${wilaya.nameFr} · Responsable : ${managerName.trim()} · Tél : ${normalizedPhone}`,
    companyId: id,
    metadata: {
      companyId: id,
      companyName: name.trim(),
      companyType,
      wilayaCode: wilaya.code,
    },
  });

  res.status(201).json({
    ok: true,
    requestId: id,
    messageAr: 'تم استلام طلب فتح الحساب بنجاح. ستتم مراجعته من قبل الإدارة وإرسال بيانات الدخول إلى بريدكم المهني عند التفعيل.',
    messageFr: 'Votre demande a été enregistrée. Après vérification par l’administration, vos identifiants seront envoyés à votre adresse email.',
  });
});
