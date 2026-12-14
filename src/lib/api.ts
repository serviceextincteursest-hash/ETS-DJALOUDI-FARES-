const LEGACY_TOKEN_KEY = 'see_auth_token';

// Keep bearer token strictly in JS memory; persistent sessions rely on server HttpOnly cookies
let memoryToken: string | null = null;

function purgeLegacyBrowserTokens() {
  try {
    sessionStorage.removeItem(LEGACY_TOKEN_KEY);
    localStorage.removeItem(LEGACY_TOKEN_KEY);
  } catch {
    // Ignore storage access errors
  }
}

purgeLegacyBrowserTokens();

export interface PaginationMeta {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

export function getStoredToken(): string | null {
  return memoryToken;
}

export function setStoredToken(token: string | null) {
  memoryToken = token ? token.trim() : null;
  purgeLegacyBrowserTokens();
}

export function normalizeAlgerianPhone(raw: string): string {
  return raw
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
    .replace(/[\s\-().]+/g, '')
    .trim();
}

export function sanitizeDigitsOnly(raw: string, maxLength = 10): string {
  return raw
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
    .replace(/\D+/g, '')
    .slice(0, maxLength);
}

export function isValidBusinessPhone(raw: string): boolean {
  return /^0[567]\d{8}$/.test(normalizeAlgerianPhone(raw));
}

export function hasPhoneInputMismatch(raw: string, checkExactLength = false): boolean {
  const norm = normalizeAlgerianPhone(raw);
  if (!norm) return checkExactLength;
  if (/[^\d]/.test(norm)) return true;
  if (norm.length >= 1 && norm[0] !== '0') return true;
  if (norm.length >= 2 && !/^0[567]/.test(norm)) return true;
  if (norm.length > 10) return true;
  if (checkExactLength && norm.length !== 10) return true;
  return false;
}

const inFlightGets = new Map<string, Promise<unknown>>();
let unauthorizedHandler: (() => void) | null = null;

export function registerUnauthorizedHandler(handler: (() => void) | null) {
  unauthorizedHandler = handler;
}

function isProtectedRoleEndpoint(url: string): boolean {
  return (
    url.startsWith('/api/company/') ||
    url.startsWith('/api/employee/') ||
    url.startsWith('/api/admin/')
  );
}

const TECHNICAL_ERROR_PATTERNS: RegExp[] = [
  /\bundefined is not an object\b/i,
  /\bnull is not an object\b/i,
  /\bcannot read propert/i,
  /\bcannot set propert/i,
  /\bcannot destructure\b/i,
  /\bobject doesn't support\b/i,
  /\bis not a function\b/i,
  /\bis not defined\b/i,
  /\bis not iterable\b/i,
  /\bis not a constructor\b/i,
  /\bevaluating ['"`]/i,
  /\b(typeerror|referenceerror|syntaxerror|rangeerror|urierror|evalerror|domexception|quotaexceedederror|chunkloaderror|securityerror|invalidstateerror|datacloneerror|notreadableerror|notallowederror)\b/i,
  /\bunexpected token\b/i,
  /\bunexpected end of json\b/i,
  /\bjson\.parse\b/i,
  /\bjson parse error\b/i,
  /\bdid not match the expected pattern\b/i,
  /\bfailed to fetch\b/i,
  /\bload failed\b/i,
  /\bnetworkerror\b/i,
  /\bnet::err_/i,
  /\baborterror\b/i,
  /\bthe operation was aborted\b/i,
  /\bloading chunk\b/i,
  /\bscript error\b/i,
  /\bsqlite_/i,
  /\.(?:js|mjs|ts|tsx):\d+(?::\d+)?/i,
  /\bat\s+\S+\s+\(/,
  /^\s*<!doctype/i,
  /^\s*<html/i,
  /^[A-Z0-9_]{3,}$/,
];

const KNOWN_ERROR_MESSAGES: Record<string, { ar: string; fr: string }> = {
  NOT_FOUND: {
    ar: 'العنصر المطلوب غير موجود أو تم حذفه.',
    fr: 'L’élément demandé est introuvable ou a été supprimé.',
  },
  ALREADY_APPROVED: {
    ar: 'تمت الموافقة على هذا الحساب مسبقاً.',
    fr: 'Ce compte a déjà été approuvé.',
  },
  VALIDATION_ERROR: {
    ar: 'يرجى التحقق من صحة جميع الحقول المطلوبة.',
    fr: 'Veuillez vérifier tous les champs requis.',
  },
  INVALID_WILAYA: {
    ar: 'الولاية المختارة غير صالحة.',
    fr: 'La wilaya sélectionnée est invalide.',
  },
  UNAUTHORIZED: {
    ar: 'انتهت صلاحية الجلسة. يرجى تسجيل الدخول مجدداً.',
    fr: 'Votre session a expiré. Veuillez vous reconnecter.',
  },
  FORBIDDEN: {
    ar: 'ليس لديك الصلاحية لتنفيذ هذه العملية.',
    fr: 'Vous n’avez pas l’autorisation pour cette action.',
  },
  CSRF_ERROR: {
    ar: 'تعذر التحقق من أمان الطلب. يرجى تحديث الصفحة والمحاولة مجدداً.',
    fr: 'Vérification de sécurité requise. Veuillez actualiser la page.',
  },
  RATE_LIMITED: {
    ar: 'تم إرسال عدد كبير من الطلبات في وقت قصير. يرجى الانتظار قليلاً.',
    fr: 'Trop de requêtes en peu de temps. Veuillez patienter un instant.',
  },
  DUPLICATE_EMAIL: {
    ar: 'يوجد بالفعل حساب أو طلب مسجل بهذا البريد الإلكتروني.',
    fr: 'Un compte ou une demande existe déjà avec cet email.',
  },
  INTERNAL_SERVER_ERROR: {
    ar: 'حدث خطأ مؤقت في الخادم. يرجى المحاولة مرة أخرى بعد لحظات.',
    fr: 'Une erreur temporaire du serveur est survenue. Veuillez réessayer.',
  },
  INVALID_SERVER_RESPONSE: {
    ar: 'انتهت صلاحية الجلسة أو تعذر استلام استجابة صالحة من الخادم. يرجى تحديث الصفحة والمحاولة مجدداً.',
    fr: 'Session expirée ou réponse invalide du serveur. Veuillez actualiser la page et réessayer.',
  },
  REQUEST_FAILED: {
    ar: 'تعذر تنفيذ الطلب. يرجى المحاولة مرة أخرى.',
    fr: 'Échec de la requête. Veuillez réessayer.',
  },
  FILE_DOWNLOAD_FAILED: {
    ar: 'تعذر تحميل الملف المطلوب. يرجى المحاولة مرة أخرى.',
    fr: 'Impossible de télécharger le fichier demandé. Veuillez réessayer.',
  },
  UNSTAMPED_PDF_FETCH_FAILED: {
    ar: 'تعذر تجهيز ملف PDF للمعاينة أو الطباعة.',
    fr: 'Impossible de préparer le fichier PDF.',
  },
  INVALID_PDF_BYTES: {
    ar: 'ملف PDF المستلم غير صالح أو تالف.',
    fr: 'Le fichier PDF reçu est invalide ou corrompu.',
  },
};

export function isTechnicalErrorMessage(msg: unknown): boolean {
  if (typeof msg !== 'string') return true;
  const trimmed = msg.trim();
  if (!trimmed) return true;
  return TECHNICAL_ERROR_PATTERNS.some((re) => re.test(trimmed));
}

export function getSafeErrorMessage(
  err: unknown,
  lang: 'ar' | 'fr',
  fallbackAr = 'حدث خطأ غير متوقع. يرجى المحاولة مرة أخرى.',
  fallbackFr = 'Une erreur inattendue est survenue. Veuillez réessayer.'
): string {
  const defaultMsg = lang === 'ar' ? fallbackAr : fallbackFr;
  if (!err) return defaultMsg;

  if (typeof err === 'string') {
    if (!isTechnicalErrorMessage(err)) return err.trim();
    const mapped = KNOWN_ERROR_MESSAGES[err.trim()];
    return mapped ? (lang === 'ar' ? mapped.ar : mapped.fr) : defaultMsg;
  }

  const eObj = err as {
    code?: unknown;
    error?: unknown;
    messageAr?: unknown;
    messageFr?: unknown;
    message?: unknown;
    data?: {
      code?: unknown;
      error?: unknown;
      messageAr?: unknown;
      messageFr?: unknown;
      message?: unknown;
    };
  };

  const localized =
    lang === 'ar'
      ? eObj.messageAr ?? eObj.data?.messageAr
      : eObj.messageFr ?? eObj.data?.messageFr;
  if (typeof localized === 'string' && !isTechnicalErrorMessage(localized)) {
    return localized.trim();
  }

  const codeCandidate = eObj.code ?? eObj.error ?? eObj.data?.code ?? eObj.data?.error;
  if (typeof codeCandidate === 'string' && KNOWN_ERROR_MESSAGES[codeCandidate.trim()]) {
    const mapped = KNOWN_ERROR_MESSAGES[codeCandidate.trim()];
    return lang === 'ar' ? mapped.ar : mapped.fr;
  }

  const rawMsg = eObj.message ?? eObj.data?.message;
  if (typeof rawMsg === 'string') {
    const trimmed = rawMsg.trim();
    if (KNOWN_ERROR_MESSAGES[trimmed]) {
      const mapped = KNOWN_ERROR_MESSAGES[trimmed];
      return lang === 'ar' ? mapped.ar : mapped.fr;
    }
    if (!isTechnicalErrorMessage(trimmed)) {
      return trimmed;
    }
  }

  return defaultMsg;
}

export function createClientError(
  code: string,
  messageAr: string,
  messageFr: string,
  status?: number
): Error & { code?: string; messageAr?: string; messageFr?: string; status?: number } {
  const err = new Error(messageAr) as Error & {
    code?: string;
    messageAr?: string;
    messageFr?: string;
    status?: number;
  };
  err.code = code;
  err.messageAr = messageAr;
  err.messageFr = messageFr;
  err.status = status;
  return err;
}

export interface ApiFetchOptions extends RequestInit {
  timeoutMs?: number;
  noRetry?: boolean;
}

export async function apiFetch<T>(url: string, options: ApiFetchOptions = {}): Promise<T> {
  const method = (options.method || 'GET').toUpperCase();
  const token = getStoredToken();

  if (method !== 'GET' || options.signal) {
    return performFetch<T>(url, options, token);
  }

  const dedupeKey = `${token || 'anon'}::${url}`;
  const existing = inFlightGets.get(dedupeKey);
  if (existing) {
    return existing as Promise<T>;
  }

  const runWithRetry = async (): Promise<T> => {
    try {
      return await performFetch<T>(url, options, token);
    } catch (err) {
      if (options.noRetry) throw err;
      const status = (err as { status?: number }).status;
      const code = (err as { code?: string }).code;
      const isTransient =
        code === 'NETWORK_ERROR' ||
        code === 'REQUEST_TIMEOUT' ||
        status === 502 ||
        status === 503 ||
        status === 504;
      if (!isTransient) {
        throw err;
      }
      await new Promise((r) => window.setTimeout(r, 450));
      return performFetch<T>(url, options, token);
    }
  };

  const promise = runWithRetry().finally(() => {
    inFlightGets.delete(dedupeKey);
  });

  inFlightGets.set(dedupeKey, promise);
  return promise;
}

async function performFetch<T>(
  url: string,
  options: ApiFetchOptions,
  token: string | null
): Promise<T> {
  const { timeoutMs = 14000, ...fetchOptions } = options;
  const headers = new Headers(fetchOptions.headers || {});
  if (!headers.has('Content-Type') && fetchOptions.body) {
    headers.set('Content-Type', 'application/json');
  }
  if (!headers.has('X-Requested-With')) {
    headers.set('X-Requested-With', 'SEE-Client');
  }
  if (token && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${token}`);
  }

  const controller = fetchOptions.signal ? null : new AbortController();
  let timedOut = false;
  let timeoutId: number | null = null;

  let res: Response;
  try {
    const fetchPromise = fetch(url, {
      ...fetchOptions,
      headers,
      credentials: 'include',
      signal: fetchOptions.signal ?? controller?.signal,
    });
    if (controller) {
      const timeoutPromise = new Promise<never>((_resolve, reject) => {
        timeoutId = window.setTimeout(() => {
          timedOut = true;
          try {
            controller.abort();
          } catch {
            // Ignore abort error
          }
          reject(
            createClientError(
              'REQUEST_TIMEOUT',
              'انتهت مهلة الاتصال بالخادم بسبب بطء الشبكة. يرجى المحاولة مجدداً.',
              'Délai de connexion dépassé en raison d’un réseau lent. Veuillez réessayer.'
            )
          );
        }, timeoutMs);
      });
      res = await Promise.race([fetchPromise, timeoutPromise]);
    } else {
      res = await fetchPromise;
    }
  } catch (networkErr) {
    if (timedOut) {
      throw createClientError(
        'REQUEST_TIMEOUT',
        'انتهت مهلة الاتصال بالخادم بسبب بطء الشبكة. يرجى المحاولة مجدداً.',
        'Délai de connexion dépassé en raison d’un réseau lent. Veuillez réessayer.'
      );
    }
    if (networkErr instanceof DOMException && networkErr.name === 'AbortError') {
      throw networkErr;
    }
    throw createClientError(
      'NETWORK_ERROR',
      'تعذر الاتصال بالخادم. يرجى التحقق من اتصال الإنترنت والمحاولة مرة أخرى.',
      'Impossible de joindre le serveur. Vérifiez votre connexion Internet.'
    );
  } finally {
    if (timeoutId !== null) window.clearTimeout(timeoutId);
  }

  const rawText = await res.text().catch(() => '');
  let data: Record<string, unknown> = {};
  let jsonValid = false;
  if (rawText.trim().length > 0) {
    try {
      const parsed = JSON.parse(rawText);
      if (parsed && typeof parsed === 'object') {
        data = parsed as Record<string, unknown>;
        jsonValid = true;
      }
    } catch {
      jsonValid = false;
    }
  } else if (res.status === 204) {
    jsonValid = true;
  }

  if (!res.ok) {
    if (res.status === 401 && unauthorizedHandler && isProtectedRoleEndpoint(url)) {
      unauthorizedHandler();
    }
    const errCode = typeof data.error === 'string' && data.error ? data.error : 'REQUEST_FAILED';
    const msgAr = getSafeErrorMessage(data, 'ar', KNOWN_ERROR_MESSAGES.REQUEST_FAILED.ar, KNOWN_ERROR_MESSAGES.REQUEST_FAILED.fr);
    const msgFr = getSafeErrorMessage(data, 'fr', KNOWN_ERROR_MESSAGES.REQUEST_FAILED.ar, KNOWN_ERROR_MESSAGES.REQUEST_FAILED.fr);
    throw createClientError(errCode, msgAr, msgFr, res.status);
  }

  if (!jsonValid) {
    throw createClientError(
      'INVALID_SERVER_RESPONSE',
      KNOWN_ERROR_MESSAGES.INVALID_SERVER_RESPONSE.ar,
      KNOWN_ERROR_MESSAGES.INVALID_SERVER_RESPONSE.fr,
      res.status
    );
  }

  return data as T;
}

export {
  initAudioUnlockListeners,
  playCompanyRequestSound,
  playComplaintAlertSound,
  playEmployeeAssignmentSound,
  playNewOrderCashRegisterSound,
  playNotificationChime,
  playPaymentOverdueAlertSound,
  playPeriodicMaintenanceAlertSound,
  shouldSoundEmployeeOrder,
  unlockNotificationAudio,
} from './sounds';
