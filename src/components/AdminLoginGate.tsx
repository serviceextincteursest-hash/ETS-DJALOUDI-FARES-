import { KeyRound, Lock, ShieldCheck, X } from 'lucide-react';
import React, { useEffect, useRef, useState } from 'react';
import { translations, type Lang } from '../i18n';
import { apiFetch, getSafeErrorMessage, sanitizeDigitsOnly, setStoredToken } from '../lib/api';
import { BrandLogoMark } from './BrandLockup';
import {
  clearDeviceKeyRecord,
  createNonExtractableDeviceKeyPair,
  getDeviceKeyRecord,
  saveDeviceKeyRecord,
} from '../lib/deviceRemember';

export interface AdminAuthPayload {
  token: string;
  rememberDeviceKeyId?: string | null;
  user: {
    id: string;
    username: string;
    role: 'admin' | 'company' | 'employee';
    full_name: string;
    is_active: number;
    company_id: string | null;
  };
  company?: Record<string, unknown> | null;
}

interface AdminTwoFactorChallengePayload {
  requiresTwoFactor: true;
  twoFactorMethod: 'totp';
  twoFactorToken: string;
  expiresInSec: number;
  username: string;
}

interface AdminLoginGateProps {
  lang: Lang;
  gateTicket: string;
  onClose: () => void;
  onAuthenticated: (data: AdminAuthPayload) => void;
}

export const AdminLoginGate: React.FC<AdminLoginGateProps> = ({
  lang,
  gateTicket,
  onClose,
  onAuthenticated,
}) => {
  const t = translations[lang];
  const [checkingStatus, setCheckingStatus] = useState(true);
  const [setupRequired, setSetupRequired] = useState(false);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [revealSecret, setRevealSecret] = useState('');
  const [keepSignedIn, setKeepSignedIn] = useState(true);

  const [twoFactorToken, setTwoFactorToken] = useState<string | null>(null);
  const [twoFactorCode, setTwoFactorCode] = useState('');
  const [useBackupCode, setUseBackupCode] = useState(false);

  const [loading, setLoading] = useState(false);
  const [error, _setError] = useState<string | null>(null);
  const [errorTick, setErrorTick] = useState(0);
  const setError = (msg: string | null) => {
    _setError(msg);
    if (msg) setErrorTick((n) => n + 1);
  };
  const twoFactorInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    let active = true;
    apiFetch<{ setupRequired: boolean }>('/api/auth/admin-setup-status', {
      headers: { 'X-Gate-Ticket': gateTicket },
    })
      .then((res) => {
        if (active && res.setupRequired) {
          setSetupRequired(true);
          setUsername('admin');
        }
      })
      .catch(() => {
        // Default to normal login form
      })
      .finally(() => {
        if (active) setCheckingStatus(false);
      });
    return () => {
      active = false;
    };
  }, [gateTicket]);

  useEffect(() => {
    if (twoFactorToken) {
      window.setTimeout(() => {
        twoFactorInputRef.current?.focus();
      }, 60);
    }
  }, [twoFactorToken, useBackupCode]);

  const finishAdminAuth = async (
    data: AdminAuthPayload,
    generatedKeyPair: { privateKey: CryptoKey; publicKeyJwk: JsonWebKey } | null
  ) => {
    if (data.user.role !== 'admin') {
      throw new Error('Unauthorized role');
    }
    if (keepSignedIn && generatedKeyPair && data.rememberDeviceKeyId) {
      await saveDeviceKeyRecord({
        deviceKeyId: data.rememberDeviceKeyId,
        role: 'admin',
        privateKey: generatedKeyPair.privateKey,
        autoResume: true,
      }).catch(() => {});
    } else {
      await clearDeviceKeyRecord().catch(() => {});
    }
    try {
      localStorage.removeItem('see_resume_paused');
      localStorage.removeItem('see_admin_remember_paused');
    } catch {
      // Ignore storage error
    }
    setStoredToken(data.token);
    setUsername('');
    setPassword('');
    setConfirmPassword('');
    setRevealSecret('');
    setTwoFactorToken(null);
    setTwoFactorCode('');
    setUseBackupCode(false);
    onAuthenticated(data);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (setupRequired) {
      if (password.length < 8) {
        setError(
          lang === 'ar'
            ? 'يجب أن تتكون كلمة المرور من 8 أحرف على الأقل.'
            : 'Le mot de passe doit contenir au moins 8 caractères.'
        );
        return;
      }
      if (password !== confirmPassword) {
        setError(
          lang === 'ar'
            ? 'كلمتا المرور غير متطابقتين.'
            : 'Les mots de passe ne correspondent pas.'
        );
        return;
      }
    }

    setLoading(true);
    try {
      const existingDevice = await getDeviceKeyRecord().catch(() => null);

      if (twoFactorToken) {
        const cleanedCode = useBackupCode
          ? twoFactorCode.trim().toUpperCase()
          : sanitizeDigitsOnly(twoFactorCode, 6);
        if (!useBackupCode && cleanedCode.length !== 6) {
          setError(
            lang === 'ar'
              ? 'يرجى إدخال الرمز المكون من 6 أرقام من تطبيق Google Authenticator.'
              : 'Veuillez saisir le code à 6 chiffres depuis Google Authenticator.'
          );
          setLoading(false);
          return;
        }
        const generatedKeyPair = keepSignedIn
          ? await createNonExtractableDeviceKeyPair().catch(() => null)
          : null;
        const data = await apiFetch<AdminAuthPayload>('/api/auth/admin-2fa/verify', {
          method: 'POST',
          body: JSON.stringify({
            twoFactorToken,
            code: cleanedCode,
            isBackupCode: useBackupCode,
            rememberMe: keepSignedIn,
            ...(generatedKeyPair ? { devicePublicKeyJwk: generatedKeyPair.publicKeyJwk } : {}),
            ...(existingDevice ? { previousDeviceKeyId: existingDevice.deviceKeyId } : {}),
          }),
        });
        await finishAdminAuth(data, generatedKeyPair);
        return;
      }

      if (setupRequired) {
        const data = await apiFetch<AdminAuthPayload>('/api/auth/admin-setup', {
          method: 'POST',
          headers: { 'X-Gate-Ticket': gateTicket },
          body: JSON.stringify({
            username: username.trim(),
            password,
            revealSecret: revealSecret.trim() || undefined,
            gateTicket,
          }),
        });
        await finishAdminAuth(data, null);
        return;
      }

      const generatedKeyPair = keepSignedIn
        ? await createNonExtractableDeviceKeyPair().catch(() => null)
        : null;

      const response = await apiFetch<AdminAuthPayload | AdminTwoFactorChallengePayload>(
        '/api/auth/login',
        {
          method: 'POST',
          body: JSON.stringify({
            username: username.trim(),
            password,
            expectedRole: 'admin',
            rememberMe: keepSignedIn,
            ...(generatedKeyPair ? { devicePublicKeyJwk: generatedKeyPair.publicKeyJwk } : {}),
            ...(existingDevice ? { previousDeviceKeyId: existingDevice.deviceKeyId } : {}),
          }),
        }
      );

      if ('requiresTwoFactor' in response && response.requiresTwoFactor) {
        setTwoFactorToken(response.twoFactorToken);
        setTwoFactorCode('');
        setUseBackupCode(false);
        setError(null);
        return;
      }

      await finishAdminAuth(response as AdminAuthPayload, generatedKeyPair);
    } catch (err) {
      const eObj = err as { code?: string; messageAr?: string; messageFr?: string; message?: string };
      if (eObj.code === 'ADMIN_SETUP_REQUIRED') {
        setSetupRequired(true);
        if (!username.trim()) setUsername('admin');
      } else if (
        eObj.code === 'TWO_FACTOR_CHALLENGE_EXPIRED' ||
        eObj.code === 'TWO_FACTOR_MAX_ATTEMPTS'
      ) {
        setTwoFactorToken(null);
        setTwoFactorCode('');
      }
      setError(
        getSafeErrorMessage(
          err,
          lang,
          'بيانات الإدارة غير صحيحة',
          'Identifiants admin invalides'
        )
      );
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4">
      <div className="animate-surface-in w-full max-w-md rounded-2xl border border-zinc-800 bg-[#121216] p-6 shadow-2xl max-h-[90dvh] overflow-y-auto overscroll-contain">
        <div className="flex items-center justify-between border-b border-zinc-800 pb-4 mb-5">
          <div className="flex items-center gap-3 min-w-0">
            <BrandLogoMark size="xs" showLabel />
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-red-600/15 text-red-500">
              {twoFactorToken ? (
                <KeyRound className="h-4 w-4" />
              ) : setupRequired ? (
                <ShieldCheck className="h-4 w-4" />
              ) : (
                <Lock className="h-4 w-4" />
              )}
            </div>
            <div className="min-w-0">
              <h3 className="text-base font-bold text-white">
                {twoFactorToken
                  ? lang === 'ar'
                    ? 'التحقق الثنائي (Google Authenticator)'
                    : 'Double authentification (2FA)'
                  : setupRequired
                  ? lang === 'ar'
                    ? 'إعداد حساب الإدارة لأول مرة'
                    : 'Configuration initiale Admin'
                  : t.adminLoginTitle}
              </h3>
              <p className="text-xs text-zinc-400">
                {twoFactorToken
                  ? lang === 'ar'
                    ? 'أدخل الرمز المتغير من تطبيق Google Authenticator لفتح الجلسة الطويلة'
                    : 'Saisissez le code généré par Google Authenticator'
                  : setupRequired
                  ? lang === 'ar'
                    ? 'قم بتعيين كلمة مرور قوية لحساب الإدارة (تُستخدم مرة واحدة فقط)'
                    : 'Définissez un mot de passe administrateur robuste (opération unique)'
                  : t.adminLoginSubtitle}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 text-zinc-400 hover:text-white"
            aria-label="Close"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {error && (
          <div
            data-notice-scroll="true"
            data-notice-tick={errorTick}
            role="alert"
            className="mb-4 rounded-xl border border-red-500/40 bg-red-500/10 p-3 text-xs text-red-300"
          >
            {error}
          </div>
        )}

        {checkingStatus ? (
          <div className="py-8 text-center text-xs text-zinc-400">
            {lang === 'ar' ? 'جاري التحقق من حالة حساب الإدارة...' : 'Vérification du compte administrateur...'}
          </div>
        ) : twoFactorToken ? (
          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/5 p-3 text-xs text-emerald-200 leading-relaxed">
              {useBackupCode
                ? lang === 'ar'
                  ? 'أدخل أحد أكواد الاسترداد الاحتياطية (يُستخدم كل كود مرة واحدة فقط).'
                  : 'Saisissez l’un de vos codes de secours (à usage unique).'
                : lang === 'ar'
                ? 'افتح تطبيق Google Authenticator على هاتفك وأدخل الرمز المكوّن من 6 أرقام.'
                : 'Ouvrez Google Authenticator sur votre téléphone et saisissez le code à 6 chiffres.'}
            </div>

            <div>
              <label className="block text-xs font-medium text-zinc-300 mb-1.5">
                {useBackupCode
                  ? lang === 'ar'
                    ? 'رمز الاسترداد الاحتياطي'
                    : 'Code de secours'
                  : lang === 'ar'
                  ? 'رمز التحقق (6 أرقام)'
                  : 'Code de vérification (6 chiffres)'}
              </label>
              <input
                ref={twoFactorInputRef}
                type="text"
                required
                inputMode={useBackupCode ? 'text' : 'numeric'}
                autoComplete="one-time-code"
                autoCapitalize="characters"
                autoCorrect="off"
                spellCheck={false}
                maxLength={useBackupCode ? 16 : 6}
                placeholder={useBackupCode ? 'XXXX-XXXX' : '000000'}
                dir="ltr"
                value={twoFactorCode}
                onChange={(e) => {
                  const val = e.target.value;
                  setTwoFactorCode(useBackupCode ? val.toUpperCase() : sanitizeDigitsOnly(val, 6));
                }}
                className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 py-3 text-center text-lg tracking-[0.35em] font-mono-tabular font-bold text-white focus:border-red-600 focus:outline-none min-h-[48px]"
              />
            </div>

            <div className="flex items-center justify-between gap-2 text-xs">
              <button
                type="button"
                onClick={() => {
                  setUseBackupCode((prev) => !prev);
                  setTwoFactorCode('');
                  setError(null);
                }}
                className="text-zinc-400 hover:text-white underline underline-offset-4"
              >
                {useBackupCode
                  ? lang === 'ar'
                    ? 'استخدام رمز Google Authenticator بدلاً من ذلك'
                    : 'Utiliser Google Authenticator'
                  : lang === 'ar'
                  ? 'فقدت الهاتف؟ استخدم رمز استرداد احتياطي'
                  : 'Utiliser un code de secours'}
              </button>
            </div>

            <div className="flex items-center gap-3 pt-1">
              <button
                type="button"
                onClick={() => {
                  setTwoFactorToken(null);
                  setTwoFactorCode('');
                  setUseBackupCode(false);
                  setError(null);
                }}
                className="flex-1 rounded-xl border border-zinc-800 bg-zinc-900 py-2.5 text-sm font-medium text-zinc-300 hover:text-white min-h-[44px]"
              >
                {lang === 'ar' ? 'رجوع' : 'Retour'}
              </button>
              <button
                type="submit"
                disabled={loading}
                className="flex-1 rounded-xl bg-red-600 py-2.5 text-sm font-semibold text-white hover:bg-red-700 disabled:opacity-50 min-h-[44px]"
              >
                {loading
                  ? '...'
                  : lang === 'ar'
                  ? 'تحقق ودخول'
                  : 'Vérifier'}
              </button>
            </div>
          </form>
        ) : (
        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-zinc-300 mb-1.5">
              {t.usernameLabel}
            </label>
            <input
              type="text"
              required
              autoComplete="username"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              dir="ltr"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 py-2.5 text-sm font-mono-tabular text-white focus:border-red-600 focus:outline-none min-h-[44px]"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-zinc-300 mb-1.5">
              {t.passwordLabel}
            </label>
            <input
              type="password"
              required
              minLength={setupRequired ? 8 : undefined}
              autoComplete={setupRequired ? 'new-password' : 'current-password'}
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              dir="ltr"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 py-2.5 text-sm font-mono-tabular text-white focus:border-red-600 focus:outline-none min-h-[44px]"
            />
          </div>

          {!setupRequired && (
            <label className="flex items-start gap-2.5 rounded-xl border border-zinc-800/80 bg-zinc-950/70 p-3 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={keepSignedIn}
                onChange={(e) => setKeepSignedIn(e.target.checked)}
                className="mt-0.5 h-4 w-4 rounded border-zinc-700 bg-zinc-900 accent-red-600"
              />
              <span className="text-xs text-zinc-300 leading-relaxed">
                {lang === 'ar'
                  ? 'إبقاء جلسة الإدارة مفتوحة'
                  : 'Maintenir la session administrateur ouverte'}
              </span>
            </label>
          )}

          {setupRequired && (
            <>
              <div>
                <label className="block text-xs font-medium text-zinc-300 mb-1.5">
                  {lang === 'ar' ? 'تأكيد كلمة المرور' : 'Confirmer le mot de passe'}
                </label>
                <input
                  type="password"
                  required
                  minLength={8}
                  autoComplete="new-password"
                  dir="ltr"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 py-2.5 text-sm font-mono-tabular text-white focus:border-red-600 focus:outline-none min-h-[44px]"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-zinc-300 mb-1.5">
                  {lang === 'ar'
                    ? 'رمز كشف كلمات المرور (اختياري، 6 أحرف+)'
                    : 'Code de révélation des mots de passe (optionnel, 6+ car.)'}
                </label>
                <input
                  type="password"
                  minLength={6}
                  autoComplete="new-password"
                  dir="ltr"
                  value={revealSecret}
                  onChange={(e) => setRevealSecret(e.target.value)}
                  className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 py-2.5 text-sm font-mono-tabular text-white focus:border-red-600 focus:outline-none min-h-[44px]"
                />
              </div>
            </>
          )}

          <div className="flex items-center gap-3 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="flex-1 rounded-xl border border-zinc-800 bg-zinc-900 py-2.5 text-sm font-medium text-zinc-300 hover:text-white min-h-[44px]"
            >
              {t.cancel}
            </button>
            <button
              type="submit"
              disabled={loading}
              className="flex-1 rounded-xl bg-red-600 py-2.5 text-sm font-semibold text-white hover:bg-red-700 disabled:opacity-50 min-h-[44px]"
            >
              {loading
                ? '...'
                : setupRequired
                ? lang === 'ar'
                  ? 'حفظ وتفعيل الإدارة'
                  : 'Activer le compte'
                : t.loginButton}
            </button>
          </div>
        </form>
        )}
      </div>
    </div>
  );
};
