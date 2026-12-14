import {
  Check,
  Copy,
  KeyRound,
  Lock,
  LogOut,
  QrCode,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
} from 'lucide-react';
import React, { useCallback, useEffect, useState } from 'react';
import type { Lang } from '../i18n';
import { apiFetch, sanitizeDigitsOnly } from '../lib/api';

interface TwoFactorStatus {
  enabled: boolean;
  envConfigured?: boolean;
  backupCodesRemaining: number;
  updatedAt: string | null;
  activeSessionsCount: number;
  trustedDevicesCount: number;
  sessionMaxDays: number;
}

interface SetupPayload {
  qrDataUrl: string;
  manualSecret: string;
  accountName: string;
}

interface AdminTwoFactorCardProps {
  lang: Lang;
  onNotifyOk: (msg: string) => void;
  onNotifyErr: (err: unknown) => void;
  onForgetDevice?: () => void;
}

export const AdminTwoFactorCard: React.FC<AdminTwoFactorCardProps> = ({
  lang,
  onNotifyOk,
  onNotifyErr,
  onForgetDevice,
}) => {
  const [status, setStatus] = useState<TwoFactorStatus | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(true);

  const [mode, setMode] = useState<
    'idle' | 'setup_password' | 'setup_scan' | 'disable' | 'regen_backups' | 'reveal_env_secret'
  >('idle');

  const [passwordInput, setPasswordInput] = useState('');
  const [totpCodeInput, setTotpCodeInput] = useState('');
  const [setupData, setSetupData] = useState<SetupPayload | null>(null);
  const [generatedBackupCodes, setGeneratedBackupCodes] = useState<string[] | null>(null);
  const [revealedEnvSecret, setRevealedEnvSecret] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<'secret' | 'backups' | 'env_secret' | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const loadStatus = useCallback(async () => {
    try {
      const res = await apiFetch<TwoFactorStatus>('/api/admin/security/2fa/status');
      setStatus(res);
    } catch {
      // Keep previous status if transient error
    } finally {
      setLoadingStatus(false);
    }
  }, []);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const resetForms = () => {
    setMode('idle');
    setPasswordInput('');
    setTotpCodeInput('');
    setSetupData(null);
  };

  const handleCopyText = async (text: string, which: 'secret' | 'backups' | 'env_secret') => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(which);
      window.setTimeout(() => setCopiedKey(null), 2000);
    } catch {
      // Ignore clipboard failure
    }
  };

  const handleStartSetup = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      const res = await apiFetch<SetupPayload>('/api/admin/security/2fa/setup', {
        method: 'POST',
        body: JSON.stringify({ currentPassword: passwordInput }),
      });
      setSetupData(res);
      setPasswordInput('');
      setTotpCodeInput('');
      setMode('setup_scan');
    } catch (err) {
      onNotifyErr(err);
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmEnable = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      const res = await apiFetch<{
        ok: boolean;
        enabled: boolean;
        envSecret?: string;
        backupCodes: string[];
      }>('/api/admin/security/2fa/enable', {
        method: 'POST',
        body: JSON.stringify({ code: sanitizeDigitsOnly(totpCodeInput, 6) }),
      });
      setGeneratedBackupCodes(res.backupCodes);
      if (res.envSecret) {
        setRevealedEnvSecret(res.envSecret);
      }
      resetForms();
      await loadStatus();
      onNotifyOk(
        lang === 'ar'
          ? 'تم تفعيل المصادقة الثنائية عبر Google Authenticator بنجاح.'
          : 'Authentification à deux facteurs (Google Authenticator) activée.'
      );
    } catch (err) {
      onNotifyErr(err);
    } finally {
      setSubmitting(false);
    }
  };

  const handleDisable = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      await apiFetch('/api/admin/security/2fa/disable', {
        method: 'POST',
        body: JSON.stringify({
          currentPassword: passwordInput,
          code: sanitizeDigitsOnly(totpCodeInput, 6),
        }),
      });
      setGeneratedBackupCodes(null);
      resetForms();
      await loadStatus();
      onNotifyOk(
        lang === 'ar'
          ? 'تم تعطيل المصادقة الثنائية لحساب الإدارة.'
          : 'Double authentification désactivée.'
      );
    } catch (err) {
      onNotifyErr(err);
    } finally {
      setSubmitting(false);
    }
  };

  const handleRegenBackupCodes = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      const res = await apiFetch<{ backupCodes: string[] }>(
        '/api/admin/security/2fa/regenerate-backup-codes',
        {
          method: 'POST',
          body: JSON.stringify({
            currentPassword: passwordInput,
            code: sanitizeDigitsOnly(totpCodeInput, 6),
          }),
        }
      );
      setGeneratedBackupCodes(res.backupCodes);
      resetForms();
      await loadStatus();
      onNotifyOk(
        lang === 'ar'
          ? 'تم توليد 8 أكواد استرداد احتياطية جديدة.'
          : '8 nouveaux codes de secours générés.'
      );
    } catch (err) {
      onNotifyErr(err);
    } finally {
      setSubmitting(false);
    }
  };

  const handleRevealEnvSecret = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      const res = await apiFetch<{ envSecret: string }>(
        '/api/admin/security/2fa/reveal-env-secret',
        {
          method: 'POST',
          body: JSON.stringify({
            currentPassword: passwordInput,
            code: sanitizeDigitsOnly(totpCodeInput, 6),
          }),
        }
      );
      setRevealedEnvSecret(res.envSecret);
      resetForms();
    } catch (err) {
      onNotifyErr(err);
    } finally {
      setSubmitting(false);
    }
  };

  const handleRevokeOtherSessions = async () => {
    setSubmitting(true);
    try {
      await apiFetch('/api/admin/security/revoke-other-sessions', { method: 'POST' });
      await loadStatus();
      onNotifyOk(
        lang === 'ar'
          ? 'تم إنهاء جميع جلسات الإدارة والأجهزة الموثوقة الأخرى مع بقاء جلستك الحالية مفتوحة.'
          : 'Toutes les autres sessions et appareils ont été déconnectés.'
      );
    } catch (err) {
      onNotifyErr(err);
    } finally {
      setSubmitting(false);
    }
  };

  const isEnabled = status?.enabled === true;
  const isEnvConfigured = status?.envConfigured === true;

  return (
    <section className="rounded-2xl border border-zinc-800 bg-[#121216] p-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <div
            className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${
              isEnabled ? 'bg-emerald-500/15 text-emerald-400' : 'bg-amber-500/15 text-amber-400'
            }`}
          >
            {isEnabled ? <ShieldCheck className="h-5 w-5" /> : <ShieldAlert className="h-5 w-5" />}
          </div>
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-bold text-white">
                {lang === 'ar'
                  ? 'المصادقة الثنائية عبر Google Authenticator'
                  : 'Double authentification (Google Authenticator)'}
              </h2>
              {!loadingStatus && (
                <>
                  <span
                    className={`rounded-lg border px-2 py-0.5 text-[11px] font-bold ${
                      isEnabled
                        ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                        : 'border-amber-500/40 bg-amber-500/15 text-amber-300'
                    }`}
                  >
                    {isEnabled
                      ? lang === 'ar'
                        ? 'مفعّلة'
                        : 'Activée'
                      : lang === 'ar'
                      ? 'غير مفعّلة'
                      : 'Désactivée'}
                  </span>
                  {isEnvConfigured && (
                    <span className="rounded-lg border border-sky-500/40 bg-sky-500/15 px-2 py-0.5 text-[11px] font-bold text-sky-300">
                      {lang === 'ar' ? 'مثبّتة دائماً في الأسرار' : 'Verrouillée via Secrets'}
                    </span>
                  )}
                </>
              )}
            </div>
          </div>
        </div>

        {status && (
          <div className="flex flex-wrap items-center gap-2 text-[11px] text-zinc-400">
            <span className="rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1 font-mono-tabular">
              {lang === 'ar'
                ? `الجلسة الطويلة: ${status.sessionMaxDays} يوم`
                : `Session longue : ${status.sessionMaxDays} j`}
            </span>
            <span className="rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1 font-mono-tabular">
              {lang === 'ar'
                ? `الجلسات النشطة: ${status.activeSessionsCount}`
                : `Sessions actives : ${status.activeSessionsCount}`}
            </span>
            {isEnabled && (
              <span className="rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1 font-mono-tabular">
                {lang === 'ar'
                  ? `أكواد الاسترداد المتبقية: ${status.backupCodesRemaining}/8`
                  : `Codes secours : ${status.backupCodesRemaining}/8`}
              </span>
            )}
          </div>
        )}
      </div>

      {/* Display freshly generated one-time recovery codes */}
      {generatedBackupCodes && generatedBackupCodes.length > 0 && (
        <div className="rounded-xl border border-emerald-500/40 bg-emerald-950/25 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-xs font-bold text-emerald-300">
                {lang === 'ar'
                  ? 'أكواد الاسترداد الاحتياطية (تُعرض مرة واحدة فقط — احفظها في مكان آمن)'
                  : 'Codes de secours à usage unique (enregistrez-les en lieu sûr)'}
              </h3>
              <p className="text-[11px] text-emerald-200/80 mt-0.5">
                {lang === 'ar'
                  ? 'يمكنك استخدام أي كود منها لمرة واحدة في حال فقدان الهاتف أو تطبيق Google Authenticator.'
                  : 'Chaque code est utilisable une seule fois en cas de perte du téléphone.'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => handleCopyText(generatedBackupCodes.join('\n'), 'backups')}
              className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/50 bg-emerald-900/50 px-3 py-1.5 text-xs font-bold text-emerald-100 hover:bg-emerald-800/60"
            >
              {copiedKey === 'backups' ? (
                <Check className="h-3.5 w-3.5" />
              ) : (
                <Copy className="h-3.5 w-3.5" />
              )}
              <span>
                {copiedKey === 'backups'
                  ? lang === 'ar'
                    ? 'تم النسخ'
                    : 'Copié'
                  : lang === 'ar'
                  ? 'نسخ كل الأكواد'
                  : 'Copier les codes'}
              </span>
            </button>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2" dir="ltr">
            {generatedBackupCodes.map((code) => (
              <div
                key={code}
                className="rounded-lg border border-emerald-700/40 bg-zinc-950/90 py-2 text-center font-mono-tabular text-xs font-bold text-white"
              >
                {code}
              </div>
            ))}
          </div>
          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => setGeneratedBackupCodes(null)}
              className="text-xs text-emerald-300 hover:text-white underline underline-offset-4"
            >
              {lang === 'ar' ? 'تم الحفظ، إخفاء القائمة' : 'C’est noté, masquer'}
            </button>
          </div>
        </div>
      )}

      {/* Permanent persistence notice & secret copy box when enabled in DB but not yet locked in Secrets */}
      {isEnabled && !isEnvConfigured && (
        <div className="rounded-xl border border-amber-500/40 bg-amber-950/25 p-4 space-y-3">
          <div className="space-y-1">
            <h3 className="text-xs font-bold text-amber-300">
              {lang === 'ar'
                ? 'تثبيت المصادقة الثنائية بشكل دائم (مهم جداً)'
                : 'Verrouiller le 2FA de façon permanente (Important)'}
            </h3>
            <p className="text-[11px] text-amber-100/85 leading-relaxed">
              {lang === 'ar'
                ? 'لضمان بقاء طلب رمز Google Authenticator مفعّلاً دائماً من الهاتف والحاسوب حتى بعد إعادة تشغيل الخادم، احفظ المفتاح في إعدادات الأسرار (Secrets) باسم المتغير ADMIN_TOTP_SECRET.'
                : 'Pour garantir que le code Google Authenticator reste exigé après chaque redémarrage du serveur, enregistrez la clé dans les Secrets sous le nom ADMIN_TOTP_SECRET.'}
            </p>
          </div>
          {revealedEnvSecret ? (
            <div className="space-y-2">
              <div className="flex items-center gap-2" dir="ltr">
                <code className="flex-1 rounded-lg border border-amber-600/40 bg-zinc-950 px-3 py-2 text-xs font-mono-tabular font-bold text-amber-100 select-all break-all">
                  ADMIN_TOTP_SECRET={revealedEnvSecret}
                </code>
                <button
                  type="button"
                  onClick={() => handleCopyText(revealedEnvSecret, 'env_secret')}
                  className="inline-flex items-center gap-1 rounded-lg border border-amber-500/50 bg-amber-900/50 px-3 py-2 text-xs font-bold text-amber-100 hover:bg-amber-800/60 shrink-0"
                >
                  {copiedKey === 'env_secret' ? (
                    <Check className="h-3.5 w-3.5" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                  <span>
                    {copiedKey === 'env_secret'
                      ? lang === 'ar'
                        ? 'تم النسخ'
                        : 'Copié'
                      : lang === 'ar'
                      ? 'نسخ المفتاح'
                      : 'Copier la clé'}
                  </span>
                </button>
              </div>
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={() => setRevealedEnvSecret(null)}
                  className="text-[11px] text-amber-300 hover:text-white underline underline-offset-4"
                >
                  {lang === 'ar' ? 'إخفاء المفتاح' : 'Masquer la clé'}
                </button>
              </div>
            </div>
          ) : (
            mode === 'idle' && (
              <button
                type="button"
                onClick={() => {
                  setPasswordInput('');
                  setTotpCodeInput('');
                  setMode('reveal_env_secret');
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/45 bg-amber-900/40 px-3 py-2 text-xs font-bold text-amber-100 hover:bg-amber-800/60"
              >
                <KeyRound className="h-3.5 w-3.5" />
                <span>
                  {lang === 'ar'
                    ? 'عرض مفتاح ADMIN_TOTP_SECRET لحفظه في الأسرار'
                    : 'Afficher la clé ADMIN_TOTP_SECRET'}
                </span>
              </button>
            )
          )}
        </div>
      )}

      {/* Action Buttons in Idle Mode */}
      {mode === 'idle' && !loadingStatus && (
        <div className="flex flex-wrap items-center gap-2.5">
          {!isEnabled ? (
            <button
              type="button"
              onClick={() => {
                setPasswordInput('');
                setMode('setup_password');
              }}
              className="inline-flex items-center gap-2 rounded-xl bg-red-600 px-4 py-2.5 text-xs font-bold text-white hover:bg-red-700 min-h-[42px]"
            >
              <QrCode className="h-4 w-4" />
              <span>
                {lang === 'ar'
                  ? 'تفعيل المصادقة الثنائية (Google Authenticator)'
                  : 'Activer Google Authenticator (2FA)'}
              </span>
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={() => {
                  setPasswordInput('');
                  setTotpCodeInput('');
                  setMode('regen_backups');
                }}
                className="inline-flex items-center gap-2 rounded-xl border border-zinc-700 bg-zinc-900 px-4 py-2.5 text-xs font-semibold text-zinc-200 hover:bg-zinc-800 min-h-[42px]"
              >
                <KeyRound className="h-4 w-4 text-emerald-400" />
                <span>
                  {lang === 'ar' ? 'تجديد أكواد الاسترداد' : 'Régénérer les codes de secours'}
                </span>
              </button>
              {!isEnvConfigured && (
                <button
                  type="button"
                  onClick={() => {
                    setPasswordInput('');
                    setTotpCodeInput('');
                    setMode('disable');
                  }}
                  className="inline-flex items-center gap-2 rounded-xl border border-red-800/60 bg-red-950/30 px-4 py-2.5 text-xs font-semibold text-red-300 hover:bg-red-950/60 min-h-[42px]"
                >
                  <Lock className="h-4 w-4" />
                  <span>
                    {lang === 'ar' ? 'تعطيل المصادقة الثنائية' : 'Désactiver le 2FA'}
                  </span>
                </button>
              )}
            </>
          )}

          {(status?.activeSessionsCount ?? 0) > 1 || (status?.trustedDevicesCount ?? 0) > 0 ? (
            <button
              type="button"
              disabled={submitting}
              onClick={handleRevokeOtherSessions}
              className="inline-flex items-center gap-2 rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 py-2.5 text-xs font-medium text-zinc-300 hover:bg-zinc-900 disabled:opacity-50 min-h-[42px]"
            >
              <RefreshCw className="h-3.5 w-3.5 text-amber-400" />
              <span>
                {lang === 'ar'
                  ? 'إنهاء الجلسات على الأجهزة الأخرى'
                  : 'Déconnecter les autres appareils'}
              </span>
            </button>
          ) : null}

          {onForgetDevice && (
            <button
              type="button"
              disabled={submitting}
              onClick={onForgetDevice}
              className="inline-flex items-center gap-2 rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 py-2.5 text-xs font-medium text-zinc-300 hover:bg-zinc-900 hover:text-white disabled:opacity-50 min-h-[42px]"
            >
              <LogOut className="h-3.5 w-3.5 text-red-400" />
              <span>
                {lang === 'ar'
                  ? 'إلغاء حفظ الجلسة على هذا الجهاز (خروج كامل)'
                  : 'Oublier cet appareil (déconnexion complète)'}
              </span>
            </button>
          )}
        </div>
      )}

      {/* Step 1: Confirm password to generate QR */}
      {mode === 'setup_password' && (
        <form
          onSubmit={handleStartSetup}
          className="rounded-xl border border-zinc-800 bg-zinc-950 p-4 space-y-3"
        >
          <div className="text-xs font-semibold text-white">
            {lang === 'ar'
              ? 'الخطوة 1: تأكيد كلمة مرور الإدارة الحالية لإنشاء رمز الربط (QR)'
              : 'Étape 1 : Confirmez votre mot de passe administrateur'}
          </div>
          <div className="flex flex-col sm:flex-row gap-2.5">
            <input
              type="password"
              required
              autoComplete="current-password"
              dir="ltr"
              placeholder={lang === 'ar' ? 'كلمة مرور الإدارة الحالية' : 'Mot de passe actuel'}
              value={passwordInput}
              onChange={(e) => setPasswordInput(e.target.value)}
              className="flex-1 rounded-xl border border-zinc-800 bg-[#121216] px-3.5 py-2.5 text-sm font-mono-tabular text-white focus:border-red-600 focus:outline-none min-h-[42px]"
            />
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={resetForms}
                className="rounded-xl border border-zinc-800 bg-zinc-900 px-4 py-2.5 text-xs font-medium text-zinc-300 hover:text-white min-h-[42px]"
              >
                {lang === 'ar' ? 'إلغاء' : 'Annuler'}
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="rounded-xl bg-red-600 px-4 py-2.5 text-xs font-bold text-white hover:bg-red-700 disabled:opacity-50 min-h-[42px]"
              >
                {submitting ? '...' : lang === 'ar' ? 'متابعة وعرض QR' : 'Générer le QR'}
              </button>
            </div>
          </div>
        </form>
      )}

      {/* Step 2: Scan QR in Google Authenticator and enter 6-digit code */}
      {mode === 'setup_scan' && setupData && (
        <form
          onSubmit={handleConfirmEnable}
          className="rounded-xl border border-zinc-800 bg-zinc-950 p-4 space-y-4"
        >
          <div className="grid grid-cols-1 md:grid-cols-[auto,1fr] gap-5 items-center">
            <div className="mx-auto md:mx-0 rounded-2xl bg-white p-3 shadow-lg">
              <img
                src={setupData.qrDataUrl}
                alt="Google Authenticator QR Code"
                className="h-44 w-44 object-contain"
              />
            </div>

            <div className="space-y-3">
              <div className="flex items-center gap-2 text-xs font-bold text-white">
                <Smartphone className="h-4 w-4 text-red-500" />
                <span>
                  {lang === 'ar'
                    ? 'الخطوة 2: امسح الرمز بتطبيق Google Authenticator ثم أدخل الرمز السداسي'
                    : 'Étape 2 : Scannez le QR code puis saisissez le code à 6 chiffres'}
                </span>
              </div>

              <p className="text-xs text-zinc-400 leading-relaxed">
                {lang === 'ar'
                  ? 'افتح تطبيق Google Authenticator واضغط على (+) ثم "مسح رمز QR". أو يمكنك نسخ المفتاح السري وإدخاله يدوياً:'
                  : 'Ouvrez Google Authenticator, appuyez sur (+) puis "Scanner un code QR", ou copiez la clé manuelle :'}
              </p>

              <div className="flex items-center gap-2" dir="ltr">
                <code className="flex-1 rounded-lg border border-zinc-800 bg-[#121216] px-3 py-2 text-xs font-mono-tabular font-bold text-zinc-200 select-all break-all">
                  {setupData.manualSecret}
                </code>
                <button
                  type="button"
                  onClick={() => handleCopyText(setupData.manualSecret, 'secret')}
                  className="inline-flex items-center gap-1 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-xs font-medium text-zinc-200 hover:bg-zinc-800 shrink-0"
                >
                  {copiedKey === 'secret' ? (
                    <Check className="h-3.5 w-3.5 text-emerald-400" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                  <span>{copiedKey === 'secret' ? 'OK' : lang === 'ar' ? 'نسخ' : 'Copier'}</span>
                </button>
              </div>

              <div className="flex flex-col sm:flex-row gap-2.5 pt-1">
                <input
                  type="text"
                  required
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  placeholder="000000"
                  dir="ltr"
                  value={totpCodeInput}
                  onChange={(e) => setTotpCodeInput(sanitizeDigitsOnly(e.target.value, 6))}
                  className="sm:w-44 rounded-xl border border-zinc-800 bg-[#121216] px-3.5 py-2.5 text-center text-base tracking-[0.25em] font-mono-tabular font-bold text-white focus:border-red-600 focus:outline-none min-h-[42px]"
                />
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={resetForms}
                    className="rounded-xl border border-zinc-800 bg-zinc-900 px-4 py-2.5 text-xs font-medium text-zinc-300 hover:text-white min-h-[42px]"
                  >
                    {lang === 'ar' ? 'إلغاء' : 'Annuler'}
                  </button>
                  <button
                    type="submit"
                    disabled={submitting || totpCodeInput.length !== 6}
                    className="rounded-xl bg-emerald-600 px-4 py-2.5 text-xs font-bold text-white hover:bg-emerald-700 disabled:opacity-50 min-h-[42px]"
                  >
                    {submitting
                      ? '...'
                      : lang === 'ar'
                      ? 'تأكيد وتفعيل 2FA'
                      : 'Activer 2FA'}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </form>
      )}

      {/* Disable, Regenerate Backup Codes, or Reveal Env Secret confirmation */}
      {(mode === 'disable' || mode === 'regen_backups' || mode === 'reveal_env_secret') && (
        <form
          onSubmit={
            mode === 'disable'
              ? handleDisable
              : mode === 'reveal_env_secret'
              ? handleRevealEnvSecret
              : handleRegenBackupCodes
          }
          className="rounded-xl border border-zinc-800 bg-zinc-950 p-4 space-y-3"
        >
          <div className="text-xs font-bold text-white">
            {mode === 'disable'
              ? lang === 'ar'
                ? 'تأكيد تعطيل المصادقة الثنائية'
                : 'Confirmer la désactivation du 2FA'
              : mode === 'reveal_env_secret'
              ? lang === 'ar'
                ? 'تأكيد الهوية لعرض مفتاح ADMIN_TOTP_SECRET'
                : 'Confirmez votre identité pour afficher ADMIN_TOTP_SECRET'
              : lang === 'ar'
              ? 'إصدار 8 أكواد استرداد احتياطية جديدة (يبطل الأكواد القديمة)'
              : 'Générer 8 nouveaux codes de secours'}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <input
              type="password"
              required
              autoComplete="current-password"
              dir="ltr"
              placeholder={lang === 'ar' ? 'كلمة مرور الإدارة الحالية' : 'Mot de passe actuel'}
              value={passwordInput}
              onChange={(e) => setPasswordInput(e.target.value)}
              className="rounded-xl border border-zinc-800 bg-[#121216] px-3.5 py-2.5 text-sm font-mono-tabular text-white focus:border-red-600 focus:outline-none min-h-[42px]"
            />
            <input
              type="text"
              required
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              dir="ltr"
              placeholder={
                lang === 'ar' ? 'رمز Google Authenticator (6 أرقام)' : 'Code à 6 chiffres'
              }
              value={totpCodeInput}
              onChange={(e) => setTotpCodeInput(sanitizeDigitsOnly(e.target.value, 6))}
              className="rounded-xl border border-zinc-800 bg-[#121216] px-3.5 py-2.5 text-center text-sm tracking-[0.2em] font-mono-tabular font-bold text-white focus:border-red-600 focus:outline-none min-h-[42px]"
            />
          </div>
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={resetForms}
              className="rounded-xl border border-zinc-800 bg-zinc-900 px-4 py-2 text-xs font-medium text-zinc-300 hover:text-white min-h-[40px]"
            >
              {lang === 'ar' ? 'إلغاء' : 'Annuler'}
            </button>
            <button
              type="submit"
              disabled={submitting || totpCodeInput.length !== 6}
              className={`rounded-xl px-4 py-2 text-xs font-bold text-white disabled:opacity-50 min-h-[40px] ${
                mode === 'disable'
                  ? 'bg-red-600 hover:bg-red-700'
                  : mode === 'reveal_env_secret'
                  ? 'bg-amber-600 hover:bg-amber-700'
                  : 'bg-emerald-600 hover:bg-emerald-700'
              }`}
            >
              {submitting
                ? '...'
                : mode === 'disable'
                ? lang === 'ar'
                  ? 'تعطيل نهائياً'
                  : 'Désactiver'
                : mode === 'reveal_env_secret'
                ? lang === 'ar'
                  ? 'عرض المفتاح'
                  : 'Afficher'
                : lang === 'ar'
                ? 'توليد الأكواد الجديدة'
                : 'Générer'}
            </button>
          </div>
        </form>
      )}
    </section>
  );
};
