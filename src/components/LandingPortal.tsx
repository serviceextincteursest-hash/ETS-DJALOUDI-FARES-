import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Building2,
  CheckCircle2,
  Eye,
  EyeOff,
  Flame,
  HardHat,
  KeyRound,
  Loader2,
  MapPin,
  MessageCircle,
  PackagePlus,
  ShieldCheck,
  Truck,
  User,
  UserPlus,
  Wrench,
} from 'lucide-react';
import { LayoutGroup, motion } from 'motion/react';
import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { translations, type Lang, type Theme, type WilayaClientInfo } from '../i18n';
import {
  apiFetch,
  getSafeErrorMessage,
  hasPhoneInputMismatch,
  isValidBusinessPhone,
  normalizeAlgerianPhone,
  sanitizeDigitsOnly,
  setStoredToken,
} from '../lib/api';
import {
  clearDeviceKeyRecord,
  createNonExtractableDeviceKeyPair,
  getDeviceKeyRecord,
  performDeviceKeyLogin,
  saveDeviceKeyRecord,
  setDeviceKeyAutoResume,
} from '../lib/deviceRemember';
import { resolveSmartInputDir } from '../lib/bidi';
import { lazyWithRetry } from '../lib/lazyWithRetry';
import { OrderedStagePanel, SPECTRA_SNAPPY_SPRING } from '../lib/stageMotion';
import { BidiText } from './BidiText';
import { BrandLogoMark, BrandWordmark, PlatformAffiliationNotice } from './BrandLockup';
import { PlatformLogo } from './PlatformLogo';
import { PWAInstallButton } from './PWAInstallButton';
import { ThemeToggle } from './ThemeToggle';
import { AlgeriaStaticMap } from './AlgeriaStaticMap';

const LANDING_BOX_STAGE_ORDER = [
  'home',
  'company_register',
  'company_login',
  'worker_login',
] as const;

const LANDING_EDITORIAL_STAGE_ORDER = ['company', 'worker_login'] as const;

type RegFieldKey =
  | 'companyType'
  | 'companyName'
  | 'managerName'
  | 'phone'
  | 'email'
  | 'wilayaCode'
  | 'extinguisherTier'
  | 'address';

const TermsModal = lazyWithRetry(() =>
  import('./TermsModal').then((m) => ({ default: m.TermsModal }))
);

interface AuthSuccessPayload {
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

interface LandingPortalProps {
  lang: Lang;
  onToggleLang: () => void;
  theme: Theme;
  onToggleTheme: () => void;
  wilayas: WilayaClientInfo[];
  onAuthenticated: (data: AuthSuccessPayload) => void;
  onPrefetchRole?: (role: 'company' | 'employee') => void;
  forcedNotice?: {
    role: 'admin' | 'company' | 'employee';
    messageAr: string;
    messageFr: string;
  } | null;
  onClearForcedNotice?: () => void;
}

export const LandingPortal: React.FC<LandingPortalProps> = ({
  lang,
  onToggleLang,
  theme,
  onToggleTheme,
  wilayas,
  onAuthenticated,
  onPrefetchRole,
  forcedNotice,
  onClearForcedNotice,
}) => {
  const t = translations[lang];

  // Portal mode inside main card: 'home' | 'company_register' | 'company_login' | 'worker_login'
  const [boxMode, setBoxMode] = useState<
    'home' | 'company_register' | 'company_login' | 'worker_login'
  >('home');
  const [showTerms, setShowTerms] = useState(false);
  const [selectedCoverageWilaya, setSelectedCoverageWilaya] = useState<string>('25');

  // Company registration form state
  const [companyType, setCompanyType] = useState<'public' | 'private' | ''>('');
  const [companyTypeTouched, setCompanyTypeTouched] = useState(false);
  const [companyName, setCompanyName] = useState('');
  const [nisNumber, setNisNumber] = useState('');
  const [managerName, setManagerName] = useState('');
  const [phone, setPhone] = useState('');
  const [phoneTouched, setPhoneTouched] = useState(false);
  const [email, setEmail] = useState('');
  const [emailTouched, setEmailTouched] = useState(false);
  const [wilayaCode, setWilayaCode] = useState('25');
  const [extinguisherTier, setExtinguisherTier] = useState<'25_plus' | 'under_25' | ''>('');
  const [address, setAddress] = useState('');
  const [regLoading, setRegLoading] = useState(false);
  const [regError, setRegError] = useState<string | null>(null);
  const [regErrorTick, setRegErrorTick] = useState(0);
  const [regSuccess, setRegSuccess] = useState<string | null>(null);
  const [regFieldErrors, setRegFieldErrors] = useState<Partial<Record<RegFieldKey, string>>>({});
  const [regFieldPulse, setRegFieldPulse] = useState<Partial<Record<RegFieldKey, boolean>>>({});

  // Shared login inputs
  const [loginUsername, setLoginUsername] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [showCompanyPassword, setShowCompanyPassword] = useState(false);
  const [companyUsernameTouched, setCompanyUsernameTouched] = useState(false);
  const [companyPasswordTouched, setCompanyPasswordTouched] = useState(false);
  const [rememberMe, setRememberMe] = useState(true);
  const [rememberedCompany, setRememberedCompany] = useState<{
    companyName: string;
    username: string;
    source: 'cookie' | 'device_key';
  } | null>(null);
  const [rememberedEmployee, setRememberedEmployee] = useState<{
    fullName: string;
    username: string;
    source: 'cookie' | 'device_key';
  } | null>(null);
  const [quickLoginLoading, setQuickLoginLoading] = useState(false);
  const [quickWorkerLoginLoading, setQuickWorkerLoginLoading] = useState(false);
  const [forgettingDevice, setForgettingDevice] = useState(false);
  const [loginLoading, setLoginLoading] = useState(false);
  const [loginError, _setLoginError] = useState<string | null>(null);
  const [loginErrorTick, setLoginErrorTick] = useState(0);
  const setLoginError = useCallback((msg: string | null) => {
    _setLoginError(msg);
    if (msg) setLoginErrorTick((n) => n + 1);
  }, []);

  const headerRef = useRef<HTMLElement | null>(null);
  const portalBoxRef = useRef<HTMLDivElement | null>(null);
  const regSuccessRef = useRef<HTMLDivElement | null>(null);
  const regErrorRef = useRef<HTMLDivElement | null>(null);
  const regFieldRefs = useRef<Partial<Record<RegFieldKey, HTMLDivElement | null>>>({});
  const regPulseTimerRef = useRef<number | null>(null);
  const prevBoxModeRef = useRef(boxMode);
  const companyTabIntentRef = useRef(0);
  const rememberCheckPromiseRef = useRef<Promise<{
    companyName: string;
    username: string;
    source: 'cookie' | 'device_key';
  } | null> | null>(null);
  const employeeRememberCheckPromiseRef = useRef<Promise<{
    fullName: string;
    username: string;
    source: 'cookie' | 'device_key';
  } | null> | null>(null);

  const BackArrow = lang === 'ar' ? ArrowRight : ArrowLeft;

  const isOutsideConstantine = wilayaCode !== '' && wilayaCode !== '25';
  const isBlockedUnder25 = isOutsideConstantine && extinguisherTier === 'under_25';
  const selectedWilayaObj = wilayas.find((w) => w.code === wilayaCode);
  const showPhoneError = phone.trim().length > 0 && hasPhoneInputMismatch(phone, phoneTouched);
  const trimmedEmail = email.trim();
  const missingAtEmail = trimmedEmail.length > 0 && !trimmedEmail.includes('@');
  const invalidFormatEmail =
    trimmedEmail.length > 0 &&
    trimmedEmail.includes('@') &&
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail);
  const emailInlineError =
    emailTouched && missingAtEmail
      ? lang === 'ar'
        ? 'يجب كتابة رمز @ في البريد الإلكتروني (مثال: name@gmail.com).'
        : 'L’adresse e-mail doit contenir le symbole @ (ex : nom@gmail.com).'
      : emailTouched && invalidFormatEmail
      ? lang === 'ar'
        ? 'يرجى إدخال بريد إلكتروني صحيح (مثال: name@gmail.com).'
        : 'Veuillez saisir une adresse e-mail valide (ex : nom@gmail.com).'
      : null;

  useEffect(() => {
    const onPopState = (event: PopStateEvent) => {
      const stateMode = event.state?.portalMode;
      if (
        stateMode === 'company_login' ||
        stateMode === 'worker_login' ||
        stateMode === 'company_register' ||
        stateMode === 'home'
      ) {
        setBoxMode(stateMode);
      } else {
        setBoxMode('home');
      }
      setLoginError(null);
      setRegError(null);
      setRegSuccess(null);
      setRegFieldErrors({});
      setRegFieldPulse({});
    };

    window.addEventListener('popstate', onPopState);
    return () => {
      window.removeEventListener('popstate', onPopState);
      if (regPulseTimerRef.current) {
        window.clearTimeout(regPulseTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!forcedNotice) return;
    setRememberedCompany(null);
    setRememberedEmployee(null);
    rememberCheckPromiseRef.current = null;
    employeeRememberCheckPromiseRef.current = Promise.resolve(null);
    setLoginUsername('');
    setLoginPassword('');
    setLoginError(lang === 'ar' ? forcedNotice.messageAr : forcedNotice.messageFr);
    if (forcedNotice.role === 'employee') {
      setBoxMode('worker_login');
    } else if (forcedNotice.role === 'company') {
      setBoxMode('company_login');
    }
    onClearForcedNotice?.();
  }, [forcedNotice, lang, onClearForcedNotice]);

  useEffect(() => {
    let active = true;

    const checkCompanyPromise = (async () => {
      try {
        const cookieRes = await apiFetch<{
          remembered: boolean;
          companyName?: string;
          username?: string;
        }>('/api/auth/company-remember-status', { timeoutMs: 4500 });
        if (cookieRes.remembered && cookieRes.companyName && cookieRes.username) {
          const info = {
            companyName: cookieRes.companyName,
            username: cookieRes.username,
            source: 'cookie' as const,
          };
          if (active) {
            setRememberedCompany(info);
            onPrefetchRole?.('company');
          }
          return info;
        }
      } catch {
        // Fall through to device key check
      }

      try {
        const savedKey = await getDeviceKeyRecord();
        if (savedKey && savedKey.role === 'company') {
          const keyRes = await apiFetch<{
            remembered: boolean;
            companyName?: string;
            username?: string;
          }>('/api/auth/company-remember-status-key', {
            method: 'POST',
            timeoutMs: 4500,
            body: JSON.stringify({ deviceKeyId: savedKey.deviceKeyId }),
          });
          if (keyRes.remembered && keyRes.companyName && keyRes.username) {
            const info = {
              companyName: keyRes.companyName,
              username: keyRes.username,
              source: 'device_key' as const,
            };
            if (active) {
              setRememberedCompany(info);
              onPrefetchRole?.('company');
            }
            return info;
          }
          await clearDeviceKeyRecord().catch(() => {});
        }
      } catch {
        // Ignore device key check error
      }

      if (active) setRememberedCompany(null);
      return null;
    })();

    const checkEmployeePromise = (async () => {
      try {
        const cookieRes = await apiFetch<{
          remembered: boolean;
          fullName?: string;
          username?: string;
        }>('/api/auth/employee-remember-status', { timeoutMs: 4500 });
        if (cookieRes.remembered && cookieRes.fullName && cookieRes.username) {
          const info = {
            fullName: cookieRes.fullName,
            username: cookieRes.username,
            source: 'cookie' as const,
          };
          if (active) {
            setRememberedEmployee(info);
            onPrefetchRole?.('employee');
          }
          return info;
        }
      } catch {
        // Fall through to device key check
      }

      try {
        const savedKey = await getDeviceKeyRecord();
        if (savedKey && savedKey.role === 'employee') {
          const keyRes = await apiFetch<{
            remembered: boolean;
            fullName?: string;
            username?: string;
          }>('/api/auth/employee-remember-status-key', {
            method: 'POST',
            body: JSON.stringify({ deviceKeyId: savedKey.deviceKeyId }),
          });
          if (keyRes.remembered && keyRes.fullName && keyRes.username) {
            const info = {
              fullName: keyRes.fullName,
              username: keyRes.username,
              source: 'device_key' as const,
            };
            if (active) {
              setRememberedEmployee(info);
              onPrefetchRole?.('employee');
            }
            return info;
          }
          await clearDeviceKeyRecord().catch(() => {});
        }
      } catch {
        // Ignore device key check error
      }

      if (active) setRememberedEmployee(null);
      return null;
    })();

    const wrappedCompanyPromise = checkCompanyPromise.finally(() => {
      if (rememberCheckPromiseRef.current === wrappedCompanyPromise) {
        rememberCheckPromiseRef.current = null;
      }
    });
    rememberCheckPromiseRef.current = wrappedCompanyPromise;
    employeeRememberCheckPromiseRef.current = checkEmployeePromise;
    return () => {
      active = false;
    };
  }, [onPrefetchRole]);

  useEffect(() => {
    const prevMode = prevBoxModeRef.current;
    if (prevMode === boxMode) {
      return;
    }
    prevBoxModeRef.current = boxMode;

    // Never fight rapid clicking between the two company tabs with smooth scroll
    const isDirectCompanySwitch =
      (prevMode === 'company_register' && boxMode === 'company_login') ||
      (prevMode === 'company_login' && boxMode === 'company_register');
    if (isDirectCompanySwitch) {
      return;
    }

    const raf = window.requestAnimationFrame(() => {
      if (boxMode === 'worker_login') {
        window.scrollTo({ top: 0, left: 0, behavior: 'auto' });
        return;
      }

      if (boxMode === 'home') {
        if (window.scrollY > 40) {
          window.scrollTo({ top: 0, behavior: 'smooth' });
        }
        return;
      }

      if (window.innerWidth < 1024 && portalBoxRef.current) {
        const headerHeight = headerRef.current?.getBoundingClientRect().height ?? 64;
        const targetTop =
          portalBoxRef.current.getBoundingClientRect().top + window.scrollY - headerHeight - 12;
        window.scrollTo({ top: Math.max(0, targetTop), behavior: 'smooth' });
      } else if (window.scrollY > 40) {
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
    });

    return () => window.cancelAnimationFrame(raf);
  }, [boxMode]);

  useEffect(() => {
    const targetEl = regSuccess ? regSuccessRef.current : regError ? regErrorRef.current : null;
    if (!targetEl) return;

    const scrollToTarget = () => {
      if (!targetEl) return;
      const headerHeight = headerRef.current?.getBoundingClientRect().height ?? 64;
      const targetTop = targetEl.getBoundingClientRect().top + window.scrollY - headerHeight - 16;
      window.scrollTo({ top: Math.max(0, targetTop), behavior: 'smooth' });
    };

    const raf = window.requestAnimationFrame(scrollToTarget);
    const timer = window.setTimeout(scrollToTarget, 80);

    return () => {
      window.cancelAnimationFrame(raf);
      window.clearTimeout(timer);
    };
  }, [regSuccess, regError, regErrorTick]);

  const navigateToMode = (
    nextMode: 'home' | 'company_register' | 'company_login' | 'worker_login'
  ) => {
    companyTabIntentRef.current += 1;
    if (nextMode === boxMode) return;

    setLoginError(null);
    setRegError(null);
    setRegSuccess(null);
    setRegFieldErrors({});
    setRegFieldPulse({});
    setShowCompanyPassword(false);
    setCompanyUsernameTouched(false);
    setCompanyPasswordTouched(false);
    if (nextMode === 'home') {
      setBoxMode('home');
    } else {
      if (nextMode === 'company_login') {
        onPrefetchRole?.('company');
      } else if (nextMode === 'worker_login') {
        onPrefetchRole?.('employee');
      }
      if (nextMode === 'worker_login') {
        setLoginUsername('');
        setLoginPassword('');
      }
      setBoxMode(nextMode);
      try {
        window.history.pushState({ portalMode: nextMode }, '');
      } catch {
        // Ignore history push failures in restricted frames
      }
    }
  };

  const handleBack = () => {
    companyTabIntentRef.current += 1;
    setLoginError(null);
    setRegError(null);
    setRegSuccess(null);
    setRegFieldErrors({});
    setRegFieldPulse({});
    setShowCompanyPassword(false);
    setCompanyType('');
    setCompanyTypeTouched(false);
    setCompanyUsernameTouched(false);
    setCompanyPasswordTouched(false);
    setBoxMode('home');
  };

  const clearRegFieldError = (key: RegFieldKey) => {
    setRegFieldErrors((prev) => {
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      if (Object.keys(next).length === 0) {
        setRegError(null);
      }
      return next;
    });
    setRegFieldPulse((prev) => {
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  };

  const handleWilayaChange = (nextCode: string) => {
    setWilayaCode(nextCode);
    setExtinguisherTier('');
    clearRegFieldError('wilayaCode');
    clearRegFieldError('extinguisherTier');
    setRegError(null);
  };

  const triggerTwoSecondPulse = (keys: RegFieldKey[]) => {
    if (regPulseTimerRef.current) {
      window.clearTimeout(regPulseTimerRef.current);
    }
    const nextPulse: Partial<Record<RegFieldKey, boolean>> = {};
    for (const k of keys) {
      nextPulse[k] = true;
    }
    setRegFieldPulse(nextPulse);
    regPulseTimerRef.current = window.setTimeout(() => {
      setRegFieldPulse({});
      regPulseTimerRef.current = null;
    }, 2000);
  };

  const handleRegisterSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setRegError(null);
    setRegSuccess(null);

    const fieldErrors: Partial<Record<RegFieldKey, string>> = {};
    const orderedKeys: RegFieldKey[] = [];
    const missingLabels: string[] = [];

    const registerFieldIssue = (key: RegFieldKey, msg: string, shortLabel: string) => {
      fieldErrors[key] = msg;
      orderedKeys.push(key);
      missingLabels.push(shortLabel);
    };

    if (!companyType) {
      setCompanyTypeTouched(true);
      registerFieldIssue(
        'companyType',
        lang === 'ar'
          ? 'يجب اختيار نوع المؤسسة (خاصة أو عامة).'
          : 'Veuillez choisir le type d’établissement (public ou privé).',
        lang === 'ar' ? 'نوع المؤسسة' : 'Type d’établissement'
      );
    }

    if (!companyName.trim()) {
      registerFieldIssue(
        'companyName',
        lang === 'ar'
          ? 'يجب ملء خانة اسم المؤسسة / الشركة.'
          : 'Veuillez renseigner le nom de l’entreprise.',
        lang === 'ar' ? 'اسم المؤسسة' : 'Nom de l’entreprise'
      );
    }

    if (!managerName.trim()) {
      registerFieldIssue(
        'managerName',
        lang === 'ar'
          ? 'يجب ملء خانة اسم المسؤول.'
          : 'Veuillez renseigner le nom du responsable.',
        lang === 'ar' ? 'اسم المسؤول' : 'Responsable'
      );
    }

    if (!phone.trim()) {
      setPhoneTouched(true);
      registerFieldIssue(
        'phone',
        lang === 'ar' ? 'يجب ملء خانة رقم الهاتف.' : 'Veuillez saisir le numéro de téléphone.',
        lang === 'ar' ? 'رقم الهاتف' : 'Téléphone'
      );
    } else if (!isValidBusinessPhone(phone)) {
      setPhoneTouched(true);
      registerFieldIssue(
        'phone',
        t.phoneFormatError,
        lang === 'ar' ? 'رقم الهاتف' : 'Téléphone'
      );
    }

    const normalizedEmail = email.trim().toLowerCase();
    if (!normalizedEmail) {
      setEmailTouched(true);
      registerFieldIssue(
        'email',
        lang === 'ar'
          ? 'يجب ملء خانة البريد الإلكتروني المهني.'
          : 'Veuillez saisir l’e-mail professionnel.',
        lang === 'ar' ? 'البريد الإلكتروني' : 'E-mail'
      );
    } else if (!normalizedEmail.includes('@')) {
      setEmailTouched(true);
      registerFieldIssue(
        'email',
        lang === 'ar'
          ? 'يجب كتابة رمز @ في البريد الإلكتروني (مثال: name@gmail.com).'
          : 'L’adresse e-mail doit contenir le symbole @ (ex : nom@gmail.com).',
        lang === 'ar' ? 'البريد الإلكتروني' : 'E-mail'
      );
    } else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
      setEmailTouched(true);
      registerFieldIssue(
        'email',
        lang === 'ar'
          ? 'يرجى إدخال بريد إلكتروني صحيح (مثال: name@gmail.com).'
          : 'Veuillez saisir une adresse e-mail valide (ex : nom@gmail.com).',
        lang === 'ar' ? 'البريد الإلكتروني' : 'E-mail'
      );
    }

    if (!wilayaCode) {
      registerFieldIssue(
        'wilayaCode',
        lang === 'ar' ? 'يجب اختيار الولاية.' : 'Veuillez sélectionner une wilaya.',
        lang === 'ar' ? 'الولاية' : 'Wilaya'
      );
    }

    if (isOutsideConstantine) {
      if (!extinguisherTier) {
        registerFieldIssue(
          'extinguisherTier',
          lang === 'ar'
            ? 'يجب تحديد فئة عدد القارورات المتوفرة.'
            : 'Veuillez sélectionner le volume d’extincteurs.',
          lang === 'ar' ? 'عدد القارورات' : 'Nombre d’extincteurs'
        );
      } else if (extinguisherTier === 'under_25') {
        registerFieldIssue(
          'extinguisherTier',
          t.min25Error,
          lang === 'ar' ? 'عدد القارورات' : 'Nombre d’extincteurs'
        );
      }
    }

    if (!address.trim()) {
      registerFieldIssue(
        'address',
        lang === 'ar' ? 'يجب ملء خانة العنوان الكامل.' : 'Veuillez renseigner l’adresse complète.',
        lang === 'ar' ? 'العنوان الكامل' : 'Adresse complète'
      );
    }

    if (orderedKeys.length > 0) {
      setRegFieldErrors(fieldErrors);
      triggerTwoSecondPulse(orderedKeys);

      if (orderedKeys.length > 1) {
        setRegError(
          lang === 'ar'
            ? `يرجى ملء الخانات المطلوبة (${orderedKeys.length} خانات): ${missingLabels.join('، ')}.`
            : `Veuillez compléter les ${orderedKeys.length} champs obligatoires : ${missingLabels.join(', ')}.`
        );
        setRegErrorTick((c) => c + 1);
      } else {
        const firstKey = orderedKeys[0];
        window.requestAnimationFrame(() => {
          const container = regFieldRefs.current[firstKey];
          if (container) {
            const headerHeight = headerRef.current?.getBoundingClientRect().height ?? 64;
            const top = container.getBoundingClientRect().top + window.scrollY - headerHeight - 24;
            window.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
            const focusable = container.querySelector<HTMLElement>('input, select, button');
            focusable?.focus({ preventScroll: true });
          }
        });
      }
      return;
    }

    if (nisNumber.trim().length > 0 && !/^\d+$/.test(nisNumber.trim())) {
      if (document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
      }
      setRegError(
        lang === 'ar'
          ? 'يجب أن يتكون رقم التعريف الإحصائي من أرقام فقط.'
          : 'Le numéro d’identification statistique doit contenir uniquement des chiffres.'
      );
      setRegErrorTick((c) => c + 1);
      return;
    }

    setRegFieldErrors({});
    setRegFieldPulse({});
    setRegLoading(true);
    try {
      const res = await apiFetch<{ messageAr: string; messageFr: string }>(
        '/api/public/company-requests',
        {
          method: 'POST',
          body: JSON.stringify({
            companyType,
            name: companyName,
            nisNumber: sanitizeDigitsOnly(nisNumber, 60),
            managerName,
            phone: normalizeAlgerianPhone(phone),
            email: normalizedEmail,
            wilayaCode,
            address,
            extinguisherTier: isOutsideConstantine ? extinguisherTier : 'constantine',
          }),
        }
      );

      if (document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
      }
      setRegSuccess(lang === 'ar' ? res.messageAr : res.messageFr);
      setCompanyType('');
      setCompanyTypeTouched(false);
      setCompanyName('');
      setNisNumber('');
      setManagerName('');
      setPhone('');
      setPhoneTouched(false);
      setEmail('');
      setEmailTouched(false);
      setAddress('');
      setExtinguisherTier('');
    } catch (err) {
      if (document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
      }
      setRegError(
        getSafeErrorMessage(err, lang, 'تعذر إرسال الطلب', 'Erreur lors de l’envoi')
      );
      setRegErrorTick((c) => c + 1);
    } finally {
      setRegLoading(false);
    }
  };

  const handleQuickCompanyLogin = async (preferredSource: 'cookie' | 'device_key') => {
    if (quickLoginLoading) return;
    setLoginError(null);
    setQuickLoginLoading(true);
    onPrefetchRole?.('company');
    try {
      let data: AuthSuccessPayload | null = null;
      if (preferredSource === 'cookie') {
        try {
          data = await apiFetch<AuthSuccessPayload>('/api/auth/company-remember-login', {
            method: 'POST',
          });
          void setDeviceKeyAutoResume(true).catch(() => {});
        } catch {
          data = null;
        }
      }

      if (!data) {
        data = await performDeviceKeyLogin('company');
      }

      if (!data) {
        throw {
          messageAr:
            'انتهت صلاحية الدخول السريع المحفوظ على هذا الجهاز. يرجى تسجيل الدخول ببيانات المؤسسة.',
          messageFr:
            'La session mémorisée sur cet appareil a expiré. Veuillez vous reconnecter.',
        };
      }

      setStoredToken(data.token);
      onAuthenticated(data);
    } catch (err) {
      setRememberedCompany(null);
      rememberCheckPromiseRef.current = null;
      navigateToMode('company_login');
      setLoginError(
        getSafeErrorMessage(err, lang, 'يرجى تسجيل الدخول مجدداً', 'Veuillez vous reconnecter')
      );
    } finally {
      setQuickLoginLoading(false);
    }
  };

  const handleCompanyLoginTabClick = () => {
    if (quickLoginLoading) return;
    if (rememberedCompany) {
      void handleQuickCompanyLogin(rememberedCompany.source);
      return;
    }
    const pendingCheck = rememberCheckPromiseRef.current;
    if (!pendingCheck) {
      navigateToMode('company_login');
      return;
    }
    const clickIntent = ++companyTabIntentRef.current;
    void pendingCheck.then((activeRemembered) => {
      if (companyTabIntentRef.current !== clickIntent) return;
      if (activeRemembered) {
        void handleQuickCompanyLogin(activeRemembered.source);
        return;
      }
      navigateToMode('company_login');
    });
  };

  const handleQuickEmployeeLogin = async (preferredSource: 'cookie' | 'device_key') => {
    if (quickWorkerLoginLoading) return;
    setLoginError(null);
    setQuickWorkerLoginLoading(true);
    onPrefetchRole?.('employee');
    try {
      let data: AuthSuccessPayload | null = null;
      if (preferredSource === 'cookie') {
        try {
          data = await apiFetch<AuthSuccessPayload>('/api/auth/employee-remember-login', {
            method: 'POST',
          });
          void setDeviceKeyAutoResume(true).catch(() => {});
        } catch {
          data = null;
        }
      }

      if (!data) {
        data = await performDeviceKeyLogin('employee');
      }

      if (!data) {
        throw {
          messageAr:
            'تم تحديث بيانات الدخول أو انتهت الجلسة المحفوظة على هذا الجهاز. يرجى إدخال بيانات العامل الجديدة.',
          messageFr:
            'Vos identifiants ont été modifiés ou la session mémorisée a expiré. Veuillez saisir vos identifiants.',
        };
      }

      setStoredToken(data.token);
      onAuthenticated(data);
    } catch (err) {
      setRememberedEmployee(null);
      employeeRememberCheckPromiseRef.current = Promise.resolve(null);
      navigateToMode('worker_login');
      setLoginError(
        getSafeErrorMessage(err, lang, 'يرجى تسجيل الدخول ببيانات العامل', 'Veuillez vous reconnecter')
      );
    } finally {
      setQuickWorkerLoginLoading(false);
    }
  };

  const handleWorkerButtonClick = async () => {
    if (quickWorkerLoginLoading) return;
    let activeRemembered = rememberedEmployee;
    if (!activeRemembered && employeeRememberCheckPromiseRef.current) {
      activeRemembered = await employeeRememberCheckPromiseRef.current;
    }
    if (activeRemembered) {
      await handleQuickEmployeeLogin(activeRemembered.source);
      return;
    }
    navigateToMode('worker_login');
  };

  const handleForgetDeviceAndSwitch = async () => {
    if (forgettingDevice) return;
    setForgettingDevice(true);
    try {
      const existingDevice = await getDeviceKeyRecord().catch(() => null);
      await apiFetch('/api/auth/company-remember-forget', {
        method: 'POST',
        body: JSON.stringify(existingDevice ? { deviceKeyId: existingDevice.deviceKeyId } : {}),
      });
    } catch {
      // Proceed to manual login even if network hiccups
    } finally {
      await clearDeviceKeyRecord().catch(() => {});
      setRememberedCompany(null);
      rememberCheckPromiseRef.current = Promise.resolve(null);
      setLoginUsername('');
      setLoginPassword('');
      setForgettingDevice(false);
      navigateToMode('company_login');
    }
  };

  const handleRoleLogin = async (
    e: React.FormEvent,
    expectedRole: 'company' | 'employee'
  ) => {
    e.preventDefault();
    setLoginError(null);

    if (expectedRole === 'company') {
      setCompanyUsernameTouched(true);
      setCompanyPasswordTouched(true);
      if (!loginUsername.trim() || !loginPassword) {
        setLoginError(
          lang === 'ar'
            ? 'يرجى إدخال اسم المستخدم وكلمة المرور المرسلين إلى بريد المؤسسة.'
            : 'Veuillez saisir votre nom d’utilisateur et votre mot de passe.'
        );
        return;
      }
    }

    setLoginLoading(true);
    try {
      const shouldRegisterDeviceKey =
        (expectedRole === 'company' && rememberMe) || expectedRole === 'employee';
      const [existingDevice, generatedKeyPair] = await Promise.all([
        getDeviceKeyRecord().catch(() => null),
        shouldRegisterDeviceKey
          ? createNonExtractableDeviceKeyPair().catch(() => null)
          : Promise.resolve(null),
      ]);

      const data = await apiFetch<AuthSuccessPayload>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({
          username: loginUsername,
          password: loginPassword,
          expectedRole,
          ...(expectedRole === 'company' ? { rememberMe } : {}),
          ...(generatedKeyPair ? { devicePublicKeyJwk: generatedKeyPair.publicKeyJwk } : {}),
          ...(existingDevice ? { previousDeviceKeyId: existingDevice.deviceKeyId } : {}),
        }),
      });

      setStoredToken(data.token);
      onAuthenticated(data);

      if (generatedKeyPair && data.rememberDeviceKeyId) {
        void saveDeviceKeyRecord({
          deviceKeyId: data.rememberDeviceKeyId,
          role: expectedRole,
          privateKey: generatedKeyPair.privateKey,
          autoResume: true,
        }).catch(() => {});
      } else {
        void clearDeviceKeyRecord().catch(() => {});
      }
    } catch (err) {
      setLoginError(
        getSafeErrorMessage(err, lang, 'فشل تسجيل الدخول', 'Échec de connexion')
      );
    } finally {
      setLoginLoading(false);
    }
  };

  const infoSections = useMemo(
    () => (
      <>
        <section id="workflow" className="scroll-mt-16 border-t border-zinc-900 bg-[#0D0D10] py-12">
          <div className="mx-auto max-w-7xl px-4 sm:px-6">
            <div className="mb-8 max-w-3xl">
              <h2 className="font-display text-2xl font-bold text-white">
                {lang === 'ar'
                  ? 'آلية العمل والتتبع الميداني المعتمدة'
                  : 'Processus opérationnel et suivi en temps réel'}
              </h2>
              <p className="mt-2 text-sm text-zinc-400 leading-relaxed">
                {lang === 'ar'
                  ? 'نتولى العملية كاملة من الباب إلى الباب دون أي عناء على مؤسستكم: جمع القارورات من مقركم، صيانتها الشاملة في ورشتنا المجهزة، ثم إعادتها وتسليمها لكم عبر شاحناتنا المخصصة.'
                  : 'Nous prenons en charge l’intégralité du cycle porte-à-porte sans contrainte pour votre établissement : collecte sur site, maintenance complète en atelier équipé, puis restitution et livraison par nos camions dédiés.'}
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              {[
                {
                  step: '01',
                  icon: <Building2 className="h-5 w-5 text-red-500" />,
                  titleAr: 'طلب وتأكيد هاتفي',
                  titleFr: 'Demande & confirmation',
                  descAr: 'فور تسجيل طلب الصيانة، تصدر المنصة رقماً تسلسلياً فريداً وتتواصل معكم الإدارة هاتفياً لتأكيد الموعد وتنظيم العملية.',
                  descFr: 'Dès l’envoi de votre demande, un numéro de série unique est généré et notre administration vous contacte pour confirmer l’intervention.',
                },
                {
                  step: '02',
                  icon: <Truck className="h-5 w-5 text-red-500" />,
                  titleAr: 'الجمع والعد الفعلي من مقركم',
                  titleFr: 'Collecte & comptage sur site',
                  descAr: 'تنتقل شاحنتنا المخصصة إلى مقر مؤسستكم لجمع القارورات وعدّها فعلياً، مع إصدار وصل استلام مختوم وتسجيل العدد الحقيقي.',
                  descFr: 'Notre camion dédié se déplace jusqu’à votre établissement pour collecter et compter les extincteurs, avec bon de réception tamponné.',
                },
                {
                  step: '03',
                  icon: <Wrench className="h-5 w-5 text-red-500" />,
                  titleAr: 'الصيانة والفحص في الورشة',
                  titleFr: 'Maintenance en atelier',
                  descAr: 'تخضع القارورات لصيانة وفحص شامل داخل ورشتنا المجهزة وفق معايير السلامة المعتمدة مع تحديث حالة الطلب خطوة بخطوة.',
                  descFr: 'Vos extincteurs bénéficient d’une maintenance et d’un contrôle complets dans notre atelier équipé, avec suivi en temps réel.',
                },
                {
                  step: '04',
                  icon: <ShieldCheck className="h-5 w-5 text-red-500" />,
                  titleAr: 'الإرجاع والتسليم والمتابعة الدورية',
                  titleFr: 'Restitution & suivi 6 mois',
                  descAr: 'تتولى شركتنا إعادة القارورات وتسليمها جاهزة إلى مقر مؤسستكم عبر شاحناتنا، مع جدولة تذكير دوري تلقائي قبل مرور 6 أشهر بـ 4 أيام.',
                  descFr: 'Notre équipe assure le retour et la livraison des extincteurs prêts à l’emploi dans vos locaux, avec rappel automatique 4 jours avant l’échéance des 6 mois.',
                },
              ].map((item) => (
                <div
                  key={item.step}
                  className="rounded-xl border border-zinc-800/90 bg-[#121216] p-5 space-y-3"
                >
                  <div className="flex items-center justify-between">
                    {item.icon}
                    <span className="font-mono-tabular text-xs font-semibold text-zinc-500">
                      {item.step}
                    </span>
                  </div>
                  <h3 className="text-base font-bold text-white">
                    {lang === 'ar' ? item.titleAr : item.titleFr}
                  </h3>
                  <p className="text-xs sm:text-sm text-zinc-400 leading-relaxed">
                    {lang === 'ar' ? item.descAr : item.descFr}
                  </p>
                </div>
              ))}
            </div>

            {/* Highlighted Feature Card: New Fire Extinguishers Ordering System */}
            <div className="mt-5 rounded-2xl border-2 border-red-600/80 bg-[#121216] p-5 sm:p-6 shadow-[0_0_24px_-6px_rgba(220,38,38,0.45)] overflow-hidden">
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-5">
                <div className="min-w-0 space-y-3 max-w-3xl">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <span className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-red-600/40 bg-red-600/15 text-red-500 shrink-0">
                      <PackagePlus className="h-5 w-5" />
                    </span>
                    <span className="inline-flex items-center rounded-md border border-emerald-500/45 bg-emerald-500/15 px-2.5 py-1 text-[11px] font-bold text-emerald-400">
                      {lang === 'ar' ? 'خدمة تجهيز متكاملة للمؤسسات' : 'Équipement neuf pour établissements'}
                    </span>
                  </div>

                  <h3
                    className={`font-display font-extrabold text-white leading-snug ${
                      lang === 'ar'
                        ? 'text-[clamp(13px,3.6vw,20px)] sm:text-xl whitespace-nowrap'
                        : 'text-base sm:text-xl break-words'
                    }`}
                  >
                    {lang === 'ar'
                      ? 'نظام طلب قارورات إطفاء الحريق للمؤسسات'
                      : 'Commande d’extincteurs pour établissements'}
                  </h3>

                  <p className="text-xs sm:text-sm text-zinc-400 leading-relaxed">
                    {lang === 'ar'
                      ? 'إلى جانب خدمات الصيانة الدورية، توفر لكم المنصة نظاماً إلكترونياً متكاملاً لاقتناء قارورات إطفاء حريق جديدة ومعتمدة مباشرة من حساب مؤسستكم. اختاروا الأنواع والسعات التي تناسب منشآتكم، حدّدوا الكميات المطلوبة بكل دقة، واطّلعوا على الأسعار الواضحة والمحدّثة فورياً مع احتساب الإجمالي تلقائياً ومتابعة الطلب حتى التسليم إلى مقركم.'
                      : 'En complément de la maintenance périodique, la plateforme intègre un système dédié pour commander des extincteurs neufs et certifiés directement depuis votre espace entreprise. Sélectionnez les types et capacités adaptés à vos locaux, précisez les quantités souhaitées et consultez des tarifs clairs et actualisés avec calcul automatique du total et suivi jusqu’à la livraison.'}
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 lg:grid-cols-1 gap-2.5 lg:min-w-[270px] shrink-0">
                  {[
                    {
                      ar: 'اختيار دقيق للأنواع والسعات المطلوبة',
                      fr: 'Choix précis des types et capacités',
                    },
                    {
                      ar: 'تحديد الكمية مع شفافية تامة في الأسعار',
                      fr: 'Quantités libres et tarifs transparents',
                    },
                    {
                      ar: 'تأكيد فوري ومتابعة حتى التسليم بالمقر',
                      fr: 'Confirmation rapide et livraison sur site',
                    },
                  ].map((point) => (
                    <div
                      key={point.ar}
                      className="flex items-center gap-2.5 rounded-xl border border-zinc-800/90 bg-zinc-950 px-3.5 py-2.5 text-xs font-semibold text-zinc-100"
                    >
                      <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
                      <span>{lang === 'ar' ? point.ar : point.fr}</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </section>

        <section id="coverage" className="scroll-mt-16 border-t border-zinc-900 py-12">
          <div className="mx-auto max-w-7xl px-4 sm:px-6">
            <div className="mb-6 flex flex-col sm:flex-row sm:items-end justify-between gap-4">
              <div className="space-y-2">
                <div className="flex flex-wrap items-center gap-3">
                  <h2 className="font-display text-2xl font-bold text-white">
                    {t.coverageTitle}
                  </h2>
                  <span className="inline-flex items-center rounded-md border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1 text-xs font-semibold text-emerald-400">
                    {t.coverageBadge}
                  </span>
                </div>
                <p className="text-sm text-zinc-400">
                  {lang === 'ar'
                    ? 'تتوفر خدماتنا حالياً انطلاقاً من مقر قسنطينة في الولايات السبع المعتمدة بالشرق الجزائري.'
                    : 'Nos services sont actuellement disponibles depuis Constantine dans les 7 wilayas agréées de l’Est algérien.'}
                </p>
              </div>
              <p className="text-xs font-medium text-red-400">
                {lang === 'ar'
                  ? 'خارج قسنطينة: الحد الأدنى 25 قارورة · داخل قسنطينة: بدون حد أدنى'
                  : 'Hors Constantine : minimum 25 extincteurs · Constantine : aucun minimum'}
              </p>
            </div>

            {(() => {
              const constantineWilaya = wilayas.find((w) => w.code === '25') ?? null;
              const otherWilayas = wilayas.filter((w) => w.code !== '25');
              const isConstantineSelected = selectedCoverageWilaya === '25';

              return (
                <div className="space-y-4">
                  {/* 1. Primary Featured Rectangle: Constantine (Always First, Full Width, Vertically Centered Stack) */}
                  {constantineWilaya && (
                    <button
                      type="button"
                      onClick={() => setSelectedCoverageWilaya(constantineWilaya.code)}
                      aria-pressed={isConstantineSelected}
                      className={`w-full rounded-xl border-2 px-5 py-5 sm:px-6 sm:py-6 transition-colors cursor-pointer ${
                        isConstantineSelected
                          ? 'border-red-600 bg-red-600/15'
                          : 'border-red-600/80 bg-red-600/10 hover:border-red-500'
                      }`}
                    >
                      <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-3 w-full">
                        <div className="flex justify-start">
                          <span className="inline-flex items-center rounded-md bg-red-600 px-2.5 py-1 text-xs font-bold text-white whitespace-nowrap">
                            {lang === 'ar' ? 'المقر' : 'Siège'}
                          </span>
                        </div>

                        <div className="flex flex-col items-center text-center gap-1.5">
                          <div className="font-display text-base sm:text-xl font-extrabold text-white whitespace-nowrap">
                            {lang === 'ar' ? constantineWilaya.nameAr : constantineWilaya.nameFr}
                          </div>
                          <div className="text-xs sm:text-sm font-medium text-zinc-300 whitespace-nowrap">
                            {(lang === 'ar'
                              ? constantineWilaya.estimatedDaysAr
                              : constantineWilaya.estimatedDaysFr
                            ).replace(/\s*\([^)]*\)\s*$/, '')}
                          </div>
                        </div>

                        <div aria-hidden="true" />
                      </div>
                    </button>
                  )}

                  {/* 2. Compact Grid Layout for the Remaining Wilayas (2 per row mobile, 3 per row desktop) */}
                  <div className="grid grid-cols-2 md:grid-cols-3 gap-2.5 sm:gap-3">
                    {otherWilayas.map((w) => {
                      const isSelected = selectedCoverageWilaya === w.code;
                      return (
                        <button
                          key={w.code}
                          type="button"
                          onClick={() => setSelectedCoverageWilaya(w.code)}
                          aria-pressed={isSelected}
                          className={`h-full w-full text-start rounded-xl border px-3 py-2.5 flex flex-col justify-center transition-colors cursor-pointer ${
                            isSelected
                              ? 'border-red-500 bg-red-600/15'
                              : 'border-zinc-800/80 bg-[#121216] hover:border-zinc-700'
                          }`}
                        >
                          <div className="text-xs sm:text-sm font-semibold text-white leading-snug">
                            {lang === 'ar' ? w.nameAr : w.nameFr}
                          </div>
                          <div className="text-[11px] sm:text-xs text-zinc-400 mt-0.5 leading-snug">
                            {lang === 'ar' ? w.estimatedDaysAr : w.estimatedDaysFr}
                          </div>
                        </button>
                      );
                    })}
                  </div>

                  {/* 3. Algeria Geographic Map Directly Below Wilayas List */}
                  <div className="pt-4 flex justify-center">
                    <AlgeriaStaticMap
                      lang={lang}
                      theme={theme}
                      wilayas={wilayas}
                      selectedCode={selectedCoverageWilaya}
                      onSelectWilaya={setSelectedCoverageWilaya}
                    />
                  </div>
                </div>
              );
            })()}
          </div>
        </section>
      </>
    ),
    [lang, theme, wilayas, selectedCoverageWilaya, t.coverageTitle, t.coverageBadge]
  );

  const workerRulesCard = useMemo(() => {
    const rules =
      lang === 'ar'
        ? [
            'تقديم معلومات شخصية ومهنية صحيحة ودقيقة.',
            'الالتزام بمواعيد العمل والتعليمات الصادرة عن الإدارة.',
            'احترام العملاء وحسن التعامل معهم والمحافظة على سمعة الشركة.',
            'تنفيذ المهام الموكلة إليك بدقة ومسؤولية وفق معايير السلامة.',
            'الحفاظ على سرية بيانات العملاء ومعلومات الشركة وعدم مشاركتها مع أي طرف غير مصرح له.',
            'عدم استخدام المنصة لأغراض شخصية أو غير متعلقة بالعمل.',
            'المحافظة على أدوات ومعدات الشركة والإبلاغ عن أي خلل أو مشكلة.',
          ]
        : [
            'Fournir des informations personnelles et professionnelles exactes et sincères.',
            'Respecter les horaires de travail ainsi que les directives émises par l’administration.',
            'Respecter les clients, assurer un comportement irréprochable et préserver la réputation de l’entreprise.',
            'Exécuter les missions confiées avec rigueur et responsabilité, conformément aux normes de sécurité.',
            'Préserver la confidentialité des données clients et des informations de l’entreprise et ne jamais les partager avec un tiers non autorisé.',
            'Ne pas utiliser la plateforme à des fins personnelles ou étrangères au travail.',
            'Prendre soin des outils et équipements de l’entreprise et signaler immédiatement toute anomalie ou panne.',
          ];

    return (
      <section
        aria-labelledby="worker-rules-heading"
        className="mt-6 rounded-2xl border-2 border-zinc-800 border-t-2 border-t-red-600 bg-[#121216] shadow-2xl overflow-hidden"
      >
        <div className="flex items-center gap-3 border-b border-zinc-800 bg-zinc-950/70 px-5 sm:px-7 py-4">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-red-600/15 border border-red-600/30 text-red-500 shrink-0">
            <ShieldCheck className="h-5 w-5" />
          </div>
          <div>
            <h3 id="worker-rules-heading" className="text-base sm:text-lg font-bold text-white">
              {lang === 'ar' ? 'شروط وقواعد التسجيل' : 'Conditions et règles d’inscription'}
            </h3>
            <p dir="ltr" className="text-xs font-semibold text-red-400 tracking-wide mt-0.5 text-start">
              ETS DJALOUDI FARES · service extincteurs est
            </p>
          </div>
        </div>

        <div className="px-5 sm:px-7 py-5 space-y-5">
          <p className="text-sm font-semibold text-zinc-100 leading-relaxed border-s-2 border-red-600 ps-3">
            {lang === 'ar'
              ? 'بإنشاء حساب عامل على منصة ETS DJALOUDI FARES (service extincteurs est)، فإنك توافق على الالتزام بما يلي:'
              : 'En créant un compte employé sur la plateforme ETS DJALOUDI FARES (service extincteurs est), vous vous engagez à respecter les règles suivantes :'}
          </p>

          <ol className="space-y-2.5">
            {rules.map((rule, idx) => (
              <li
                key={idx}
                className="flex items-start gap-3 rounded-xl border border-zinc-800/80 bg-zinc-950/60 px-3.5 py-3"
              >
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-red-600/15 border border-red-600/30 font-mono-tabular text-xs font-bold text-red-400 mt-0.5">
                  {idx + 1}
                </span>
                <span className="text-xs sm:text-sm text-zinc-200 leading-relaxed">{rule}</span>
              </li>
            ))}
          </ol>

          <div className="rounded-xl border border-amber-800/60 bg-amber-950/30 p-4 flex items-start gap-3">
            <AlertTriangle className="h-4 w-4 text-amber-400 shrink-0 mt-0.5" />
            <p className="text-xs sm:text-sm text-amber-200 leading-relaxed">
              <span className="font-bold text-white me-1">
                {lang === 'ar' ? 'ملاحظة:' : 'Remarque :'}
              </span>
              {lang === 'ar'
                ? 'يخضع تفعيل الحساب لموافقة الإدارة، ويحق للشركة تعليق الحساب أو إلغاؤه عند مخالفة هذه القواعد وفق الإجراءات المعمول بها.'
                : 'L’activation du compte est soumise à l’approbation de l’administration. L’entreprise se réserve le droit de suspendre ou d’annuler le compte en cas de non-respect de ces règles, conformément aux procédures en vigueur.'}
            </p>
          </div>
        </div>
      </section>
    );
  }, [lang]);

  return (
    <div id="top" className="min-h-screen bg-[#0A0A0C] text-zinc-100 flex flex-col overflow-x-clip">
      {/* Top Bar Contract: Brand wordmark | 4 concise single-line links | 1 primary CTA */}
      <header
        ref={headerRef}
        className="sticky top-0 z-30 border-b border-zinc-800/90 bg-[#0A0A0C] pt-[env(safe-area-inset-top,0px)]"
      >
        <div className="mx-auto grid max-w-7xl grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2 sm:gap-4 px-3 sm:px-6 h-16">
          <div className="flex items-center justify-start min-w-0">
            {boxMode !== 'worker_login' && (
              <nav className="hidden md:flex items-center gap-5 text-sm font-medium text-zinc-400">
                <a href="#portal" className="hover:text-white transition-colors whitespace-nowrap shrink-0">
                  {t.navPortal}
                </a>
                <a href="#workflow" className="hover:text-white transition-colors whitespace-nowrap shrink-0">
                  {t.navServices}
                </a>
                <a href="#coverage" className="hover:text-white transition-colors whitespace-nowrap shrink-0">
                  {t.navCoverage}
                </a>
              </nav>
            )}
          </div>

          <div className="justify-self-center inline-flex flex-col items-center justify-center min-w-0 py-1 select-none">
            <BrandWordmark size="header" align="center" />
          </div>

          <div className="flex items-center justify-end gap-1.5 sm:gap-2.5 min-w-0">
            <ThemeToggle theme={theme} onToggle={onToggleTheme} lang={lang} />
            <button
              type="button"
              onClick={onToggleLang}
              className="rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 sm:px-3.5 py-2 text-xs font-medium text-zinc-200 hover:border-zinc-700 hover:text-white transition-colors whitespace-nowrap shrink-0 min-h-[40px]"
            >
              <span className="sm:hidden">{lang === 'ar' ? 'FR' : 'AR'}</span>
              <span className="hidden sm:inline">{t.langSwitch}</span>
            </button>
          </div>
        </div>

        {boxMode !== 'home' && (
          <div className="border-t border-zinc-800/80 bg-[#0D0D10]">
            <div className="mx-auto flex max-w-7xl items-center justify-between gap-3 px-3 sm:px-6 py-2.5">
              <button
                type="button"
                onClick={handleBack}
                className="inline-flex items-center gap-2 rounded-xl border border-zinc-700 bg-[#121216] px-4 py-2 text-xs sm:text-sm font-semibold text-white hover:border-red-600/60 hover:bg-zinc-900 transition-colors whitespace-nowrap shrink-0 min-h-[44px]"
              >
                <BackArrow className="h-4 w-4 text-red-500 shrink-0" />
                <span>{t.backShort}</span>
              </button>
              <span className="text-xs font-medium text-zinc-400 truncate text-end">
                {boxMode === 'worker_login'
                  ? t.workerLoginTitle
                  : boxMode === 'company_register'
                  ? t.tabRegister
                  : t.tabCompanyLogin}
              </span>
            </div>
          </div>
        )}
      </header>

      <main className="flex-1">
        {/* Hero + Main Portal Section */}
        <section
          id="portal"
          className={`${boxMode !== 'home' ? 'scroll-mt-32' : 'scroll-mt-20'} mx-auto max-w-7xl px-4 sm:px-6 py-8 lg:py-14`}
        >
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-12 items-start">
            {/* Left / Top Editorial Column */}
            <div className="lg:col-span-5 space-y-6 pt-2">
              <PlatformLogo />

              <OrderedStagePanel
                stageKey={boxMode === 'worker_login' ? 'worker_login' : 'company'}
                order={LANDING_EDITORIAL_STAGE_ORDER}
                axis="horizontal"
                className="space-y-6"
              >

              {boxMode === 'worker_login' ? (
                <>
                  <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-white leading-[1.3]">
                    {lang === 'ar' ? 'بوابة العمال' : 'Portail des Employés'}
                  </h1>

                  <p className="text-base font-semibold text-zinc-100 leading-relaxed max-w-xl">
                    {lang === 'ar'
                      ? 'مرحباً بك ضمن فريق ETS DJALOUDI FARES.'
                      : 'Bienvenue au sein de l’équipe ETS DJALOUDI FARES.'}
                  </p>

                  <p className="text-sm sm:text-base text-zinc-400 leading-relaxed max-w-xl">
                    {lang === 'ar'
                      ? 'فضاؤك المهني المخصص للوصول إلى حسابك ومتابعة مهامك بكل سهولة وتنظيم.'
                      : 'Votre espace professionnel dédié pour accéder à votre compte et suivre vos missions avec simplicité et organisation.'}
                  </p>

                  <p className="text-sm font-bold text-white border-s-2 border-red-600 ps-3">
                    {lang === 'ar'
                      ? 'الالتزام، الدقة، والمسؤولية أساس فريقنا.'
                      : 'Engagement, précision et responsabilité sont les piliers de notre équipe.'}
                  </p>
                </>
              ) : (
                <>
                  <div className="flex items-center gap-2 text-xs font-medium text-red-500">
                    <Flame className="h-4 w-4 shrink-0" />
                    <span>{t.brandTag}</span>
                  </div>

                  <h1 className="font-display text-2xl sm:text-3xl lg:text-[2rem] font-bold tracking-tight text-white leading-[1.35] [text-wrap:balance]">
                    {t.heroTitle}
                  </h1>

                  <p className="text-sm sm:text-base text-zinc-400 leading-relaxed max-w-xl">
                    {t.heroSubtitle}
                  </p>

                  <p className="text-xs sm:text-sm font-semibold text-zinc-200 border-s-2 border-red-600 ps-3">
                    {t.heroTagline}
                  </p>

                  <p className="pt-2 text-center">
                    <span
                      dir="ltr"
                      className="inline-block font-display text-lg sm:text-2xl font-black tracking-[0.02em] text-red-500 leading-tight select-none"
                    >
                      ETS DJALOUDI FARES
                    </span>
                  </p>

                  {/* Toolbar Actions below Hero text (outside top header) */}
                  <div className="flex flex-wrap items-center gap-3 pt-1">
                    <PWAInstallButton lang={lang} />
                  </div>

                  {/* Clean operational metrics strip (no pill clutter, tabular numerals) */}
                  <div className="grid grid-cols-2 gap-4 border-t border-zinc-800/80 pt-6">
                    <div>
                      <div className="font-mono-tabular text-xl font-bold text-white">06</div>
                      <div className="text-xs text-zinc-400 mt-1">
                        {lang === 'ar' ? 'مراحل تتبع معتمدة' : 'Étapes de suivi'}
                      </div>
                    </div>
                    <div>
                      <div className="font-mono-tabular text-xl font-bold text-red-500">6 {lang === 'ar' ? 'أشهر' : 'mois'}</div>
                      <div className="text-xs text-zinc-400 mt-1">
                        {lang === 'ar' ? 'ضمان وصيانة دورية' : 'Garantie & rappel'}
                      </div>
                    </div>
                  </div>
                </>
              )}
              </OrderedStagePanel>
            </div>

            {/* Right Column: Main Company Box + "أنا عامل" link underneath */}
            <div
              className={`lg:col-span-7 ${
                boxMode !== 'home' ? 'min-h-[calc(100svh-5.5rem)] lg:min-h-0' : ''
              }`}
            >
              <div
                ref={portalBoxRef}
                className="scroll-mt-20 rounded-2xl border border-zinc-800 bg-[#121216] p-5 sm:p-7 shadow-2xl"
              >
                {boxMode !== 'worker_login' && (
                  <div
                    className={`flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-zinc-800 pb-4 ${
                      boxMode === 'home' ? 'mb-5' : 'mb-6'
                    }`}
                  >
                    <div className="flex items-center gap-3">
                      <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-red-600/15 border border-red-600/30 text-red-500 shrink-0">
                        <Building2 className="h-5 w-5" />
                      </div>
                      <h2 className="text-lg font-extrabold tracking-tight text-white">
                        {t.companyBoxTitle}
                      </h2>
                    </div>

                    {boxMode !== 'home' && (
                      <LayoutGroup id="landing-company-mode">
                        <div className="grid grid-cols-2 gap-1.5 rounded-xl bg-zinc-950 p-1 border border-zinc-800 shrink-0">
                          <button
                            type="button"
                            onClick={() => navigateToMode('company_register')}
                            className={`relative rounded-lg px-3 py-2 text-xs font-semibold text-center whitespace-nowrap transition-colors duration-150 min-h-[40px] select-none ${
                              boxMode === 'company_register'
                                ? 'see-pill-accent-text'
                                : 'text-zinc-300 hover:text-white'
                            }`}
                          >
                            {boxMode === 'company_register' && (
                              <motion.span
                                layoutId="landing-company-mode-pill"
                                transition={{
                                  layout: SPECTRA_SNAPPY_SPRING,
                                  opacity: { duration: 0.1, ease: 'easeOut' },
                                }}
                                className="absolute inset-0 rounded-lg bg-red-600 pointer-events-none"
                              />
                            )}
                            <span className="relative z-10">{t.tabRegister}</span>
                          </button>
                          <button
                            type="button"
                            disabled={quickLoginLoading}
                            onClick={handleCompanyLoginTabClick}
                            className={`relative rounded-lg px-3 py-2 text-xs font-semibold text-center whitespace-nowrap transition-colors duration-150 min-h-[40px] disabled:opacity-60 select-none ${
                              boxMode === 'company_login'
                                ? 'see-pill-inverted-text'
                                : 'text-zinc-300 hover:text-white'
                            }`}
                          >
                            {boxMode === 'company_login' && (
                              <motion.span
                                layoutId="landing-company-mode-pill"
                                transition={{
                                  layout: SPECTRA_SNAPPY_SPRING,
                                  opacity: { duration: 0.1, ease: 'easeOut' },
                                }}
                                className="absolute inset-0 rounded-lg see-pill-inverted-bg pointer-events-none"
                              />
                            )}
                            <span className="relative z-10">
                              {quickLoginLoading
                                ? lang === 'ar'
                                  ? 'جارٍ الدخول...'
                                  : 'Connexion...'
                                : t.tabCompanyLogin}
                            </span>
                          </button>
                        </div>
                      </LayoutGroup>
                    )}
                  </div>
                )}

                <OrderedStagePanel
                  stageKey={boxMode}
                  order={LANDING_BOX_STAGE_ORDER}
                  axis="horizontal"
                >
                {boxMode !== 'worker_login' ? (
                  <>
                    {boxMode === 'home' ? (
                      <div key="mode-home-gateway" className="space-y-4">
                        {rememberedCompany && (
                          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-4 py-2.5 text-xs">
                            <div className="flex items-center gap-2 font-semibold text-emerald-400">
                              <CheckCircle2 className="h-4 w-4 shrink-0" />
                              <span>
                                {lang === 'ar' ? 'حساب محفوظ:' : 'Compte mémorisé :'}
                              </span>
                              <span className="font-bold text-white">
                                <BidiText text={rememberedCompany.companyName} />
                              </span>
                            </div>
                            <button
                              type="button"
                              disabled={forgettingDevice || quickLoginLoading}
                              onClick={handleForgetDeviceAndSwitch}
                              className="text-[11px] font-semibold text-zinc-300 underline decoration-zinc-500 underline-offset-4 hover:text-white transition-colors disabled:opacity-50"
                            >
                              {lang === 'ar'
                                ? 'تبديل الحساب'
                                : 'Changer de compte'}
                            </button>
                          </div>
                        )}

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                          <div className="space-y-1.5">
                            <p className="text-[11px] font-medium text-zinc-400 px-1">
                              {lang === 'ar' ? 'ليس لديكم حساب؟' : 'Pas encore de compte ?'}
                            </p>
                            <button
                              type="button"
                              onClick={() => navigateToMode('company_register')}
                              className="see-portal-action-secondary w-full group rounded-xl px-4 py-3 text-start transition-all duration-200 hover:-translate-y-0.5 active:scale-[0.99] flex items-center justify-between gap-3 min-h-[52px] select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500"
                            >
                              <div className="flex items-center gap-2.5 min-w-0">
                                <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-red-600/10 border border-red-600/25 text-red-500 shrink-0">
                                  <UserPlus className="h-4 w-4" />
                                </span>
                                <span className="text-sm font-bold tracking-tight text-white truncate">
                                  {t.tabRegister}
                                </span>
                              </div>
                              {lang === 'ar' ? (
                                <ArrowLeft className="h-4 w-4 text-zinc-400 shrink-0 transition-transform duration-200 group-hover:-translate-x-1 group-hover:text-red-500" />
                              ) : (
                                <ArrowRight className="h-4 w-4 text-zinc-400 shrink-0 transition-transform duration-200 group-hover:translate-x-1 group-hover:text-red-500" />
                              )}
                            </button>
                          </div>

                          <div className="space-y-1.5">
                            <p className="text-[11px] font-medium text-zinc-400 px-1">
                              {lang === 'ar' ? 'لديكم حساب مفعّل ؟' : 'Déjà un compte activé ?'}
                            </p>
                            <button
                              type="button"
                              disabled={quickLoginLoading}
                              onClick={handleCompanyLoginTabClick}
                              className="see-portal-action-primary w-full group rounded-xl px-4 py-3 text-start transition-all duration-200 hover:-translate-y-0.5 active:scale-[0.99] disabled:opacity-60 flex items-center justify-between gap-3 min-h-[52px] select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400"
                            >
                              <div className="flex items-center gap-2.5 min-w-0">
                                <span className="see-portal-action-primary-icon inline-flex h-8 w-8 items-center justify-center rounded-lg shrink-0">
                                  {quickLoginLoading ? (
                                    <Loader2 className="h-4 w-4 animate-spin" />
                                  ) : (
                                    <KeyRound className="h-4 w-4" />
                                  )}
                                </span>
                                <span className="text-sm font-bold tracking-tight truncate">
                                  {quickLoginLoading
                                    ? lang === 'ar'
                                      ? 'جارٍ الدخول...'
                                      : 'Connexion...'
                                    : t.tabCompanyLogin}
                                </span>
                              </div>
                              {lang === 'ar' ? (
                                <ArrowLeft className="h-4 w-4 shrink-0 transition-transform duration-200 group-hover:-translate-x-1" />
                              ) : (
                                <ArrowRight className="h-4 w-4 shrink-0 transition-transform duration-200 group-hover:translate-x-1" />
                              )}
                            </button>
                          </div>
                        </div>
                      </div>
                    ) : boxMode === 'company_register' ? (
                      <form key="mode-register" onSubmit={handleRegisterSubmit} noValidate className="space-y-4">
                        <p className="rounded-xl border border-zinc-800 bg-zinc-950/70 px-4 py-3 text-xs sm:text-sm text-zinc-300 leading-relaxed">
                          {t.regNotice}
                        </p>

                        {regSuccess && (
                          <div
                            ref={regSuccessRef}
                            data-notice-scroll="true"
                            role="status"
                            className="rounded-xl border border-emerald-500/40 bg-emerald-500/10 p-4 text-sm text-emerald-300 flex items-start gap-3"
                          >
                            <CheckCircle2 className="h-5 w-5 text-emerald-400 shrink-0 mt-0.5" />
                            <span>{regSuccess}</span>
                          </div>
                        )}

                        {regError && (
                          <div
                            ref={regErrorRef}
                            data-notice-scroll="true"
                            data-notice-tick={regErrorTick}
                            role="alert"
                            aria-live="assertive"
                            className="rounded-xl border-2 border-red-500 bg-red-600/15 p-4 text-sm font-semibold text-red-200 shadow-lg shadow-red-950/40 flex items-start gap-3"
                          >
                            <AlertTriangle className="h-5 w-5 text-red-400 shrink-0 mt-0.5" />
                            <span>{regError}</span>
                          </div>
                        )}

                        {/* Institution Type (Choice of two) */}
                        <div
                          ref={(el) => {
                            regFieldRefs.current.companyType = el;
                          }}
                        >
                          <label className="block text-xs font-medium text-zinc-300 mb-2">
                            {t.companyTypeLabel} <span className="text-red-500">*</span>
                          </label>
                          {regFieldErrors.companyType && (
                            <div
                              role="alert"
                              className="mb-2 flex items-center gap-1.5 rounded-lg border border-red-500/40 bg-red-600/10 px-2.5 py-1.5 text-xs font-semibold text-red-400"
                            >
                              <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-red-500" />
                              <span>{regFieldErrors.companyType}</span>
                            </div>
                          )}
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            <button
                              type="button"
                              aria-pressed={companyType === 'public'}
                              onClick={() => {
                                setCompanyType('public');
                                setCompanyTypeTouched(false);
                                clearRegFieldError('companyType');
                              }}
                              className={`flex items-center justify-between rounded-xl border px-4 py-3 text-sm font-medium transition-all duration-300 min-h-[44px] ${
                                companyType === 'public'
                                  ? 'border-red-600 bg-red-600/10 text-white'
                                  : regFieldPulse.companyType
                                  ? 'border-red-500 ring-2 ring-red-500/30 bg-zinc-950 text-zinc-200'
                                  : 'border-zinc-800 bg-zinc-950 text-zinc-400 hover:border-zinc-700'
                              }`}
                            >
                              <span>{t.companyTypePublic}</span>
                              <span
                                className={`h-3.5 w-3.5 rounded-full border ${
                                  companyType === 'public'
                                    ? 'border-red-500 bg-red-500'
                                    : 'border-zinc-600'
                                }`}
                              />
                            </button>
                            <button
                              type="button"
                              aria-pressed={companyType === 'private'}
                              onClick={() => {
                                setCompanyType('private');
                                setCompanyTypeTouched(false);
                                clearRegFieldError('companyType');
                              }}
                              className={`flex items-center justify-between rounded-xl border px-4 py-3 text-sm font-medium transition-all duration-300 min-h-[44px] ${
                                companyType === 'private'
                                  ? 'border-red-600 bg-red-600/10 text-white'
                                  : regFieldPulse.companyType
                                  ? 'border-red-500 ring-2 ring-red-500/30 bg-zinc-950 text-zinc-200'
                                  : 'border-zinc-800 bg-zinc-950 text-zinc-400 hover:border-zinc-700'
                              }`}
                            >
                              <span>{t.companyTypePrivate}</span>
                              <span
                                className={`h-3.5 w-3.5 rounded-full border ${
                                  companyType === 'private'
                                    ? 'border-red-500 bg-red-500'
                                    : 'border-zinc-600'
                                }`}
                              />
                            </button>
                          </div>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                          <div
                            ref={(el) => {
                              regFieldRefs.current.companyName = el;
                            }}
                          >
                            <label className="block text-xs font-medium text-zinc-300 mb-1.5">
                              {t.companyName} <span className="text-red-500">*</span>
                            </label>
                            {regFieldErrors.companyName && (
                              <div
                                role="alert"
                                className="mb-1.5 flex items-center gap-1.5 rounded-lg border border-red-500/40 bg-red-600/10 px-2.5 py-1.5 text-xs font-semibold text-red-400"
                              >
                                <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-red-500" />
                                <span>{regFieldErrors.companyName}</span>
                              </div>
                            )}
                            <input
                              type="text"
                              aria-invalid={Boolean(regFieldErrors.companyName)}
                              dir={resolveSmartInputDir(companyName, lang)}
                              value={companyName}
                              onChange={(e) => {
                                setCompanyName(e.target.value);
                                if (e.target.value.trim()) clearRegFieldError('companyName');
                              }}
                              className={`w-full rounded-xl border bg-zinc-950 px-3.5 py-2.5 text-sm text-white placeholder-zinc-600 focus:outline-none transition-all duration-300 min-h-[44px] ${
                                regFieldPulse.companyName
                                  ? 'border-red-500 ring-2 ring-red-500/30 focus:border-red-500'
                                  : 'border-zinc-800 focus:border-red-600'
                              }`}
                            />
                          </div>

                          <div>
                            <label className="block text-xs font-medium text-zinc-300 mb-1.5">
                              {t.nisLabel}{' '}
                              <span className="text-zinc-500 font-normal">({t.nisHint})</span>
                            </label>
                            <input
                              type="text"
                              inputMode="numeric"
                              pattern="[0-9]*"
                              maxLength={60}
                              dir="ltr"
                              value={nisNumber}
                              onKeyDown={(e) => {
                                if (
                                  e.key.length === 1 &&
                                  !e.ctrlKey &&
                                  !e.metaKey &&
                                  !e.altKey &&
                                  !/^[0-9٠-٩۰-۹]$/.test(e.key)
                                ) {
                                  e.preventDefault();
                                }
                              }}
                              onChange={(e) => setNisNumber(sanitizeDigitsOnly(e.target.value, 60))}
                              className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 py-2.5 text-sm font-mono-tabular text-white placeholder-zinc-600 focus:border-red-600 focus:outline-none min-h-[44px]"
                            />
                          </div>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                          <div
                            ref={(el) => {
                              regFieldRefs.current.managerName = el;
                            }}
                          >
                            <label className="block text-xs font-medium text-zinc-300 mb-1.5">
                              {t.managerName} <span className="text-red-500">*</span>
                            </label>
                            {regFieldErrors.managerName && (
                              <div
                                role="alert"
                                className="mb-1.5 flex items-center gap-1.5 rounded-lg border border-red-500/40 bg-red-600/10 px-2.5 py-1.5 text-xs font-semibold text-red-400"
                              >
                                <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-red-500" />
                                <span>{regFieldErrors.managerName}</span>
                              </div>
                            )}
                            <input
                              type="text"
                              aria-invalid={Boolean(regFieldErrors.managerName)}
                              dir={resolveSmartInputDir(managerName, lang)}
                              value={managerName}
                              onChange={(e) => {
                                setManagerName(e.target.value);
                                if (e.target.value.trim()) clearRegFieldError('managerName');
                              }}
                              className={`w-full rounded-xl border bg-zinc-950 px-3.5 py-2.5 text-sm text-white placeholder-zinc-600 focus:outline-none transition-all duration-300 min-h-[44px] ${
                                regFieldPulse.managerName
                                  ? 'border-red-500 ring-2 ring-red-500/30 focus:border-red-500'
                                  : 'border-zinc-800 focus:border-red-600'
                              }`}
                            />
                          </div>

                          <div
                            ref={(el) => {
                              regFieldRefs.current.phone = el;
                            }}
                          >
                            <label className="block text-xs font-medium text-zinc-300 mb-1.5">
                              {t.phoneLabel} <span className="text-red-500">*</span>
                            </label>
                            {(regFieldErrors.phone || showPhoneError) && (
                              <div
                                role="alert"
                                className="mb-1.5 flex items-center gap-1.5 rounded-lg border border-red-500/40 bg-red-600/10 px-2.5 py-1.5 text-xs font-semibold text-red-400"
                              >
                                <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-red-500" />
                                <span>{regFieldErrors.phone || t.phoneFormatError}</span>
                              </div>
                            )}
                            <input
                              type="tel"
                              inputMode="numeric"
                              pattern="[0-9]*"
                              maxLength={10}
                              autoComplete="tel"
                              aria-invalid={Boolean(regFieldErrors.phone || showPhoneError)}
                              dir="ltr"
                              value={phone}
                              onKeyDown={(e) => {
                                if (
                                  e.key.length === 1 &&
                                  !e.ctrlKey &&
                                  !e.metaKey &&
                                  !e.altKey &&
                                  !/^[0-9٠-٩۰-۹]$/.test(e.key)
                                ) {
                                  e.preventDefault();
                                }
                              }}
                              onChange={(e) => {
                                const cleaned = sanitizeDigitsOnly(e.target.value, 10);
                                setPhone(cleaned);
                                if (cleaned.length > 0) clearRegFieldError('phone');
                              }}
                              onBlur={() => setPhoneTouched(true)}
                              placeholder="0550000000"
                              className={`w-full rounded-xl border bg-zinc-950 px-3.5 py-2.5 text-sm font-mono-tabular text-white placeholder-zinc-600 focus:outline-none transition-all duration-300 min-h-[44px] ${
                                regFieldPulse.phone || showPhoneError
                                  ? regFieldPulse.phone
                                    ? 'border-red-500 ring-2 ring-red-500/30 focus:border-red-500'
                                    : 'border-red-500 focus:border-red-500'
                                  : 'border-zinc-800 focus:border-red-600'
                              }`}
                            />
                          </div>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                          <div
                            ref={(el) => {
                              regFieldRefs.current.email = el;
                            }}
                          >
                            <label className="block text-xs font-medium text-zinc-300 mb-1.5">
                              {t.emailLabel} <span className="text-red-500">*</span>
                            </label>
                            {(regFieldErrors.email || emailInlineError) && (
                              <div
                                role="alert"
                                className="mb-1.5 flex items-center gap-1.5 rounded-lg border border-red-500/40 bg-red-600/10 px-2.5 py-1.5 text-xs font-semibold text-red-400"
                              >
                                <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-red-500" />
                                <span>{regFieldErrors.email || emailInlineError}</span>
                              </div>
                            )}
                            <input
                              type="text"
                              inputMode="email"
                              autoComplete="email"
                              autoCapitalize="none"
                              autoCorrect="off"
                              spellCheck={false}
                              aria-invalid={Boolean(regFieldErrors.email || emailInlineError)}
                              dir="ltr"
                              value={email}
                              onChange={(e) => {
                                const lowered = e.target.value.toLowerCase().replace(/\s+/g, '');
                                setEmail(lowered);
                                if (lowered.length > 0) clearRegFieldError('email');
                              }}
                              onBlur={() => setEmailTouched(true)}
                              placeholder="contact@gmail.com"
                              className={`w-full rounded-xl border bg-zinc-950 px-3.5 py-2.5 text-sm text-white placeholder-zinc-600 focus:outline-none transition-all duration-300 min-h-[44px] ${
                                regFieldPulse.email || emailInlineError
                                  ? regFieldPulse.email
                                    ? 'border-red-500 ring-2 ring-red-500/30 focus:border-red-500'
                                    : 'border-red-500 focus:border-red-500'
                                  : 'border-zinc-800 focus:border-red-600'
                              }`}
                            />
                          </div>

                          <div
                            ref={(el) => {
                              regFieldRefs.current.wilayaCode = el;
                            }}
                          >
                            <label className="block text-xs font-medium text-zinc-300 mb-1.5">
                              {t.wilayaLabel} <span className="text-red-500">*</span>
                            </label>
                            {regFieldErrors.wilayaCode && (
                              <div
                                role="alert"
                                className="mb-1.5 flex items-center gap-1.5 rounded-lg border border-red-500/40 bg-red-600/10 px-2.5 py-1.5 text-xs font-semibold text-red-400"
                              >
                                <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-red-500" />
                                <span>{regFieldErrors.wilayaCode}</span>
                              </div>
                            )}
                            <select
                              aria-invalid={Boolean(regFieldErrors.wilayaCode)}
                              value={wilayaCode}
                              onChange={(e) => handleWilayaChange(e.target.value)}
                              className={`w-full rounded-xl border bg-zinc-950 px-3.5 py-2.5 text-sm text-white focus:outline-none transition-all duration-300 min-h-[44px] ${
                                regFieldPulse.wilayaCode
                                  ? 'border-red-500 ring-2 ring-red-500/30 focus:border-red-500'
                                  : 'border-zinc-800 focus:border-red-600'
                              }`}
                            >
                              <option value="">{t.selectWilaya}</option>
                              {wilayas.map((w) => (
                                <option key={w.code} value={w.code}>
                                  {lang === 'ar' ? w.nameAr : w.nameFr}
                                </option>
                              ))}
                            </select>
                          </div>
                        </div>

                        {/* Section 20.1: Mandatory minimum 25 extinguishers ONLY outside Constantine */}
                        {isOutsideConstantine && (
                          <div
                            ref={(el) => {
                              regFieldRefs.current.extinguisherTier = el;
                            }}
                            className={`see-stage-fade rounded-xl border bg-zinc-950 p-4 space-y-3 transition-all duration-300 ${
                              regFieldPulse.extinguisherTier
                                ? 'border-red-500 ring-2 ring-red-500/30'
                                : 'border-zinc-700'
                            }`}
                          >
                            <label className="block text-xs font-semibold text-white">
                              {t.extCountTierLabel} <span className="text-red-500">*</span>
                            </label>
                            {regFieldErrors.extinguisherTier && (
                              <div
                                role="alert"
                                className="flex items-center gap-1.5 rounded-lg border border-red-500/40 bg-red-600/10 px-2.5 py-1.5 text-xs font-semibold text-red-400"
                              >
                                <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-red-500" />
                                <span>{regFieldErrors.extinguisherTier}</span>
                              </div>
                            )}
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                              <button
                                type="button"
                                onClick={() => {
                                  setExtinguisherTier('25_plus');
                                  clearRegFieldError('extinguisherTier');
                                }}
                                className={`rounded-xl border px-3.5 py-2.5 text-xs sm:text-sm font-medium text-start transition-colors min-h-[44px] ${
                                  extinguisherTier === '25_plus'
                                    ? 'border-emerald-500 bg-emerald-500/10 text-emerald-300'
                                    : regFieldPulse.extinguisherTier
                                    ? 'border-red-500 bg-zinc-900 text-zinc-200'
                                    : 'border-zinc-800 bg-zinc-900 text-zinc-300 hover:border-zinc-700'
                                }`}
                              >
                                {t.tier25Plus}
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setExtinguisherTier('under_25');
                                  clearRegFieldError('extinguisherTier');
                                }}
                                className={`rounded-xl border px-3.5 py-2.5 text-xs sm:text-sm font-medium text-start transition-colors min-h-[44px] ${
                                  extinguisherTier === 'under_25'
                                    ? 'border-red-600 bg-red-600/15 text-red-300'
                                    : regFieldPulse.extinguisherTier
                                    ? 'border-red-500 bg-zinc-900 text-zinc-200'
                                    : 'border-zinc-800 bg-zinc-900 text-zinc-300 hover:border-zinc-700'
                                }`}
                              >
                                {t.tierUnder25}
                              </button>
                            </div>

                            {isBlockedUnder25 && (
                              <p className="text-xs sm:text-sm font-bold text-red-500 pt-1">
                                {t.min25Error}
                              </p>
                            )}
                          </div>
                        )}

                        {selectedWilayaObj && !isBlockedUnder25 && (
                          <p className="text-xs text-zinc-400 flex items-center gap-2">
                            <MapPin className="h-3.5 w-3.5 text-red-500 shrink-0" />
                            <span>
                              {lang === 'ar'
                                ? `${selectedWilayaObj.distanceNoteAr} · المدة التقديرية: ${selectedWilayaObj.estimatedDaysAr}`
                                : `${selectedWilayaObj.distanceNoteFr} · Délai estimé : ${selectedWilayaObj.estimatedDaysFr}`}
                            </span>
                          </p>
                        )}

                        <div
                          ref={(el) => {
                            regFieldRefs.current.address = el;
                          }}
                        >
                          <label className="block text-xs font-medium text-zinc-300 mb-1.5">
                            {t.addressLabel} <span className="text-red-500">*</span>
                          </label>
                          {regFieldErrors.address && (
                            <div
                              role="alert"
                              className="mb-1.5 flex items-center gap-1.5 rounded-lg border border-red-500/40 bg-red-600/10 px-2.5 py-1.5 text-xs font-semibold text-red-400"
                            >
                              <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-red-500" />
                              <span>{regFieldErrors.address}</span>
                            </div>
                          )}
                          <input
                            type="text"
                            aria-invalid={Boolean(regFieldErrors.address)}
                            dir={resolveSmartInputDir(address, lang)}
                            value={address}
                            onChange={(e) => {
                              setAddress(e.target.value);
                              if (e.target.value.trim()) clearRegFieldError('address');
                            }}
                            className={`w-full rounded-xl border bg-zinc-950 px-3.5 py-2.5 text-sm text-white placeholder-zinc-600 focus:outline-none transition-all duration-300 min-h-[44px] ${
                              regFieldPulse.address
                                ? 'border-red-500 ring-2 ring-red-500/30 focus:border-red-500'
                                : 'border-zinc-800 focus:border-red-600'
                            }`}
                          />
                        </div>

                        <button
                          type="submit"
                          disabled={regLoading || isBlockedUnder25}
                          className="w-full rounded-xl bg-red-600 px-5 py-3 text-sm font-semibold text-white hover:bg-red-700 disabled:opacity-40 disabled:cursor-not-allowed transition-colors min-h-[48px]"
                        >
                          {regLoading ? t.submitting : t.submitRequest}
                        </button>

                        <p className="text-center text-xs text-zinc-400 pt-1">
                          {lang === 'ar'
                            ? 'باستخدامكم للمنصة، فإنكم توافقون على '
                            : 'En utilisant la plateforme, vous acceptez les '}
                          <button
                            type="button"
                            onClick={() => setShowTerms(true)}
                            className="text-red-400 hover:text-red-300 underline underline-offset-4 font-medium"
                          >
                            {t.termsTitle}
                          </button>
                        </p>
                      </form>
                    ) : (
                      /* Company Login Form */
                      <form
                        key="mode-company-login"
                        noValidate
                        onSubmit={(e) => handleRoleLogin(e, 'company')}
                        className="see-login-stagger space-y-4 py-1"
                      >
                        <div className="flex items-start gap-3 rounded-xl border border-zinc-800/90 bg-zinc-950/70 px-3.5 py-3">
                          <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-red-600/35 bg-red-600/10 text-red-500">
                            <ShieldCheck className="h-4 w-4" />
                          </span>
                          <div className="space-y-0.5 min-w-0">
                            <p className="text-xs sm:text-sm font-bold text-white">
                              {lang === 'ar' ? 'بوابة الدخول المؤمّنة للمؤسسات' : 'Accès sécurisé des établissements'}
                            </p>
                            <p className="text-[11px] sm:text-xs text-zinc-400 leading-relaxed">
                              {lang === 'ar'
                                ? 'أدخل اسم المستخدم وكلمة المرور المرسلين إلى بريد المؤسسة المهني.'
                                : 'Saisissez les identifiants envoyés à votre email professionnel.'}
                            </p>
                          </div>
                        </div>

                        {loginError && (
                          <div
                            data-notice-scroll="true"
                            data-notice-tick={loginErrorTick}
                            role="alert"
                            className="rounded-xl border border-red-500/45 bg-red-500/10 p-3.5 text-sm text-red-300 flex items-start gap-2.5"
                          >
                            <AlertTriangle className="h-4 w-4 text-red-400 shrink-0 mt-0.5" />
                            <span>{loginError}</span>
                          </div>
                        )}

                        {(() => {
                          const trimmedUser = loginUsername.trim();
                          const userValid = trimmedUser.length >= 3;
                          const userMissing = companyUsernameTouched && trimmedUser.length === 0;
                          const passValid = loginPassword.length >= 4;
                          const passMissing = companyPasswordTouched && loginPassword.length === 0;

                          return (
                            <>
                              <div>
                                <label
                                  htmlFor="company-login-username"
                                  className="flex items-center justify-between text-xs font-semibold text-zinc-300 mb-1.5"
                                >
                                  <span>{t.usernameLabel}</span>
                                  {userValid && (
                                    <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-400">
                                      <CheckCircle2 className="h-3.5 w-3.5" />
                                      <span>{lang === 'ar' ? 'جاهز' : 'Valide'}</span>
                                    </span>
                                  )}
                                </label>
                                <div dir="ltr" className="relative flex items-center">
                                  <User className="pointer-events-none absolute left-3.5 h-4 w-4 text-zinc-500 transition-colors" />
                                  <input
                                    id="company-login-username"
                                    type="text"
                                    required
                                    autoComplete="username"
                                    autoCapitalize="none"
                                    autoCorrect="off"
                                    spellCheck={false}
                                    dir="ltr"
                                    value={loginUsername}
                                    onFocus={() => onPrefetchRole?.('company')}
                                    onBlur={() => setCompanyUsernameTouched(true)}
                                    onChange={(e) => {
                                      setLoginUsername(e.target.value);
                                      if (loginError) setLoginError(null);
                                      onPrefetchRole?.('company');
                                    }}
                                    className={`w-full rounded-xl border bg-zinc-950 pl-10 pr-10 py-2.5 text-sm font-mono-tabular text-white placeholder-zinc-600 transition-all duration-150 focus:outline-none focus:ring-2 min-h-[46px] ${
                                      userMissing
                                        ? 'border-red-500 focus:border-red-500 focus:ring-red-500/20'
                                        : userValid
                                        ? 'border-emerald-500/60 focus:border-emerald-500 focus:ring-emerald-500/15'
                                        : 'border-zinc-800 focus:border-red-600 focus:ring-red-600/20'
                                    }`}
                                  />
                                  {userValid && (
                                    <CheckCircle2
                                      aria-hidden="true"
                                      className="pointer-events-none absolute right-3.5 h-4 w-4 text-emerald-400"
                                    />
                                  )}
                                </div>
                                {userMissing && (
                                  <p className="mt-1.5 text-xs font-medium text-red-400">
                                    {lang === 'ar'
                                      ? 'يرجى إدخال اسم المستخدم.'
                                      : 'Veuillez saisir votre nom d’utilisateur.'}
                                  </p>
                                )}
                              </div>

                              <div>
                                <label
                                  htmlFor="company-login-password"
                                  className="flex items-center justify-between text-xs font-semibold text-zinc-300 mb-1.5"
                                >
                                  <span>{t.passwordLabel}</span>
                                  {passValid && (
                                    <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-400">
                                      <CheckCircle2 className="h-3.5 w-3.5" />
                                      <span>{lang === 'ar' ? 'مكتمل' : 'Saisi'}</span>
                                    </span>
                                  )}
                                </label>
                                <div dir="ltr" className="relative flex items-center">
                                  <KeyRound className="pointer-events-none absolute left-3.5 h-4 w-4 text-zinc-500 transition-colors" />
                                  <input
                                    id="company-login-password"
                                    type={showCompanyPassword ? 'text' : 'password'}
                                    required
                                    autoComplete="current-password"
                                    dir="ltr"
                                    value={loginPassword}
                                    onFocus={() => onPrefetchRole?.('company')}
                                    onBlur={() => setCompanyPasswordTouched(true)}
                                    onChange={(e) => {
                                      setLoginPassword(e.target.value);
                                      if (loginError) setLoginError(null);
                                    }}
                                    placeholder="••••••••"
                                    className={`w-full rounded-xl border bg-zinc-950 pl-10 pr-12 py-2.5 text-sm font-mono-tabular text-white placeholder-zinc-600 transition-all duration-150 focus:outline-none focus:ring-2 min-h-[46px] ${
                                      passMissing
                                        ? 'border-red-500 focus:border-red-500 focus:ring-red-500/20'
                                        : passValid
                                        ? 'border-emerald-500/60 focus:border-emerald-500 focus:ring-emerald-500/15'
                                        : 'border-zinc-800 focus:border-red-600 focus:ring-red-600/20'
                                    }`}
                                  />
                                  <button
                                    type="button"
                                    onClick={() => setShowCompanyPassword((prev) => !prev)}
                                    aria-label={
                                      showCompanyPassword
                                        ? lang === 'ar'
                                          ? 'إخفاء كلمة المرور'
                                          : 'Masquer le mot de passe'
                                        : lang === 'ar'
                                        ? 'إظهار كلمة المرور'
                                        : 'Afficher le mot de passe'
                                    }
                                    aria-pressed={showCompanyPassword}
                                    className="absolute right-1 inline-flex h-[42px] w-[42px] items-center justify-center rounded-lg text-zinc-400 hover:text-white transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-red-500 cursor-pointer"
                                  >
                                    {showCompanyPassword ? (
                                      <EyeOff className="h-4 w-4" />
                                    ) : (
                                      <Eye className="h-4 w-4" />
                                    )}
                                  </button>
                                </div>
                                {passMissing && (
                                  <p className="mt-1.5 text-xs font-medium text-red-400">
                                    {lang === 'ar'
                                      ? 'يرجى إدخال كلمة المرور.'
                                      : 'Veuillez saisir votre mot de passe.'}
                                  </p>
                                )}
                              </div>
                            </>
                          );
                        })()}

                        <label
                          className={`flex items-start gap-3 rounded-xl border px-3.5 py-3 cursor-pointer select-none transition-colors ${
                            rememberMe
                              ? 'border-red-600/45 bg-red-600/10'
                              : 'border-zinc-800/90 bg-zinc-950/70 hover:border-zinc-700'
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={rememberMe}
                            onChange={(e) => setRememberMe(e.target.checked)}
                            className="mt-0.5 h-4 w-4 rounded border-zinc-700 accent-red-600 shrink-0"
                          />
                          <span className="space-y-0.5">
                            <span className="block text-xs sm:text-sm font-semibold text-white">
                              {lang === 'ar'
                                ? 'تذكّرني على هذا الجهاز'
                                : 'Se souvenir de moi sur cet appareil'}
                            </span>
                            <span className="block text-[11px] sm:text-xs font-light text-zinc-400 leading-relaxed">
                              {lang === 'ar'
                                ? 'ينصح بتفعيل هذه الميزة لتجنب تسجيل الدخول عبر البيانات في كل مرة'
                                : 'Il est recommandé d’activer cette option pour éviter de saisir vos identifiants à chaque connexion'}
                            </span>
                          </span>
                        </label>

                        <button
                          type="submit"
                          disabled={loginLoading}
                          className="see-press w-full inline-flex items-center justify-center gap-2 rounded-xl bg-red-600 px-5 py-3 text-sm font-bold text-white hover:bg-red-700 disabled:opacity-55 transition-colors min-h-[48px] shadow-lg shadow-red-950/25 cursor-pointer"
                        >
                          {loginLoading ? (
                            <>
                              <Loader2 className="h-4 w-4 animate-spin shrink-0" />
                              <span>{lang === 'ar' ? 'جارٍ التحقق...' : 'Vérification...'}</span>
                            </>
                          ) : (
                            <>
                              <ShieldCheck className="h-4 w-4 shrink-0" />
                              <span>{t.loginButton}</span>
                            </>
                          )}
                        </button>
                      </form>
                    )}
                  </>
                ) : (
                  /* Dedicated Employee Login View ("أنا عامل") */
                  <div key="mode-worker-login" className="space-y-5">
                    <div className="flex items-center justify-between gap-3 border-b border-zinc-800 pb-4">
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-white/10 border border-zinc-700 text-white shrink-0">
                          <HardHat className="h-5 w-5 text-red-500" />
                        </div>
                        <div className="min-w-0">
                          <h2 className="text-lg font-bold text-white">{t.workerLoginTitle}</h2>
                          <p className="text-xs text-zinc-400">{t.workerLoginSubtitle}</p>
                        </div>
                      </div>
                    </div>

                    {loginError && (
                      <div
                        data-notice-scroll="true"
                        data-notice-tick={loginErrorTick}
                        role="alert"
                        className="rounded-xl border border-red-500/40 bg-red-500/10 p-3.5 text-sm text-red-300"
                      >
                        {loginError}
                      </div>
                    )}

                    <form onSubmit={(e) => handleRoleLogin(e, 'employee')} className="space-y-4">
                      <div>
                        <label className="block text-xs font-medium text-zinc-300 mb-1.5">
                          {t.usernameLabel}
                        </label>
                        <input
                          type="text"
                          required
                          dir="ltr"
                          value={loginUsername}
                          onChange={(e) => setLoginUsername(e.target.value)}
                          placeholder="wrk-XXXXXX"
                          className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 py-2.5 text-sm font-mono-tabular text-white placeholder-zinc-600 focus:border-red-600 focus:outline-none min-h-[44px]"
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-medium text-zinc-300 mb-1.5">
                          {t.passwordLabel}
                        </label>
                        <input
                          type="password"
                          required
                          dir="ltr"
                          value={loginPassword}
                          onChange={(e) => setLoginPassword(e.target.value)}
                          className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 py-2.5 text-sm font-mono-tabular text-white focus:border-red-600 focus:outline-none min-h-[44px]"
                        />
                      </div>

                      <button
                        type="submit"
                        disabled={loginLoading}
                        className="w-full rounded-xl bg-red-600 px-5 py-3 text-sm font-semibold text-white hover:bg-red-700 disabled:opacity-50 transition-colors min-h-[48px]"
                      >
                        {loginLoading ? '...' : t.loginButton}
                      </button>
                    </form>
                  </div>
                )}
                </OrderedStagePanel>
              </div>

              {boxMode === 'worker_login' && (
                <div className="see-stage-fade">{workerRulesCard}</div>
              )}
            </div>
          </div>
        </section>

        {/* Operational Workflow & Coverage Sections (memoized against form typing) */}
        {boxMode !== 'worker_login' && infoSections}
      </main>

      <footer className="border-t border-zinc-900 bg-[#08080A] pt-6 pb-[calc(1.5rem+env(safe-area-inset-bottom,0px))]">
        <div
          className={`mx-auto flex max-w-7xl gap-4 px-4 sm:px-6 text-xs text-zinc-400 ${
            boxMode === 'worker_login'
              ? 'flex-col items-center justify-center'
              : 'flex-col sm:flex-row items-center justify-between'
          }`}
        >
          <div
            className={`flex flex-wrap items-center justify-center gap-x-2.5 gap-y-1 text-center ${
              boxMode === 'worker_login' ? '' : 'sm:justify-start'
            }`}
          >
            <BrandLogoMark size="xs" showLabel />
            <BrandWordmark size="footer" align="center" />
            <span className="text-zinc-500">· Constantine, Algérie</span>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-3 sm:gap-5">
            {boxMode !== 'worker_login' && (
              <button
                type="button"
                onClick={() => setShowTerms(true)}
                className="cursor-pointer py-2 min-h-[40px] font-medium text-zinc-300 underline decoration-zinc-500 underline-offset-4 hover:text-white hover:decoration-red-500 transition-colors"
              >
                {t.termsTitle}
              </button>
            )}
            <a
              href="https://wa.me/213781267969"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-700/70 bg-emerald-950/30 px-3.5 py-2 min-h-[40px] font-semibold text-emerald-300 hover:border-emerald-500/70 hover:text-emerald-200 transition-colors whitespace-nowrap shrink-0"
            >
              <MessageCircle className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
              <span>{t.supportInquiry}</span>
            </a>
            {boxMode !== 'worker_login' && (
              <button
                type="button"
                disabled={quickWorkerLoginLoading}
                onClick={handleWorkerButtonClick}
                className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900 px-3.5 py-2 min-h-[40px] font-semibold text-zinc-100 hover:border-red-600/60 hover:text-white transition-colors whitespace-nowrap shrink-0 disabled:opacity-60"
              >
                <HardHat className="h-3.5 w-3.5 text-red-500" />
                <span>
                  {quickWorkerLoginLoading
                    ? lang === 'ar'
                      ? 'جارٍ الدخول...'
                      : 'Connexion...'
                    : t.iAmWorker}
                </span>
              </button>
            )}
          </div>
        </div>
        <div className="mx-auto max-w-7xl px-4 sm:px-6 mt-4 pt-3 border-t border-zinc-900/70">
          <PlatformAffiliationNotice lang={lang} />
        </div>
      </footer>

      {showTerms && (
        <Suspense fallback={null}>
          <TermsModal lang={lang} onClose={() => setShowTerms(false)} />
        </Suspense>
      )}
    </div>
  );
};
