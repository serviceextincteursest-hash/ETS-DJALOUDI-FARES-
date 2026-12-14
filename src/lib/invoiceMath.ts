export type InvoiceOperationType = 'maintenance' | 'sale';
export type FinancialPaperDocumentKind = 'invoice' | 'proforma';
export type FinancialPaperCategory = 'maintenance' | 'sale' | 'other';
export type InvoiceTaxMode = 'ttc' | 'ht';
export type InvoiceStatus = 'draft' | 'sent';

const ARABIC_OR_NON_LATIN_SCRIPT_REGEX =
  /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF\u0400-\u04FF\u0590-\u05FF\u4E00-\u9FFF\u3040-\u30FF\uAC00-\uD7AF]/;
const ALLOWED_FRENCH_DESIGNATION_REGEX =
  /^[A-Za-z0-9À-ÖØ-öø-ÿœŒæÆ€\s.,;:!?()[\]{}/\\+\-*_%&#@°'"«»–—=]+$/;
const HAS_FRENCH_LETTER_REGEX = /[A-Za-zÀ-ÖØ-öø-ÿœŒæÆ]/;

/**
 * Validates that a manual item designation for "Autre / فاتورة أخرى"
 * is written strictly in French/Latin characters (no Arabic or non-Latin scripts).
 */
export function isFrenchOnlyDesignationText(raw: unknown): boolean {
  if (typeof raw !== 'string') return false;
  const cleaned = raw.replace(/\s+/g, ' ').trim();
  if (cleaned.length < 2 || cleaned.length > 180) return false;
  if (ARABIC_OR_NON_LATIN_SCRIPT_REGEX.test(cleaned)) return false;
  if (!HAS_FRENCH_LETTER_REGEX.test(cleaned)) return false;
  return ALLOWED_FRENCH_DESIGNATION_REGEX.test(cleaned);
}

/**
 * Strips non-French/Arabic characters on manual French input while preserving accents, numbers, and punctuation.
 */
export function sanitizeFrenchDesignationInput(raw: string): string {
  return raw
    .replace(ARABIC_OR_NON_LATIN_SCRIPT_REGEX, '')
    .replace(/[^A-Za-z0-9À-ÖØ-öø-ÿœŒæÆ€\s.,;:!?()[\]{}/\\+\-*_%&#@°'"«»–—=]/g, '');
}

export interface InvoiceExtinguisherType {
  id: string;
  name: string;
  sort_order: number;
  is_active: number;
  created_at?: string;
  updated_at?: string;
}

export interface InvoiceLineItem {
  extinguisherTypeId: string;
  typeName: string;
  quantity: number;
  unitPriceCentimes: number;
  lineTotalCentimes: number;
  refNum: number;
}

export interface InvoiceTotalsSummary {
  items: InvoiceLineItem[];
  taxMode: InvoiceTaxMode;
  tvaRate: number;
  montantHtCentimes: number;
  tvaCentimes: number;
  totalTtcCentimes: number;
  amountWordsFr: string;
}

const MAX_QUANTITY = 1_000_000;
const MAX_UNIT_PRICE_CENTIMES = 100_000_000_00; // 100,000,000.00 DA per unit

function normalizeArabicDigits(raw: string): string {
  return raw
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)));
}

/**
 * Parses a positive integer quantity (1..1_000_000).
 * Rejects 0, negatives, decimals, and malformed strings.
 */
export function parseQuantityInt(raw: unknown): number | null {
  if (typeof raw === 'number') {
    if (!Number.isSafeInteger(raw) || raw < 1 || raw > MAX_QUANTITY) return null;
    return raw;
  }
  if (typeof raw !== 'string') return null;
  const cleaned = normalizeArabicDigits(raw).replace(/\s+/g, '').trim();
  if (!/^\d+$/.test(cleaned)) return null;
  const parsed = Number(cleaned);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > MAX_QUANTITY) return null;
  return parsed;
}

/**
 * Parses a positive monetary amount (integer or up to 2 decimal places) into exact integer centimes.
 * Supports spaces as thousands separators and `,` or `.` as decimal separator.
 */
export function parsePriceInputToCentimes(raw: unknown): number | null {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw <= 0) return null;
    const rounded = Math.round(raw * 100);
    if (!Number.isSafeInteger(rounded) || rounded <= 0 || rounded > MAX_UNIT_PRICE_CENTIMES) {
      return null;
    }
    return rounded;
  }
  if (typeof raw !== 'string') return null;

  let normalized = normalizeArabicDigits(raw).replace(/[\s\u00A0\u202F]+/g, '').trim();
  if (!normalized) return null;

  // Handle mixed separators cleanly (e.g. "1.234,50" vs "1,234.50")
  if (normalized.includes(',') && normalized.includes('.')) {
    const lastComma = normalized.lastIndexOf(',');
    const lastDot = normalized.lastIndexOf('.');
    if (lastComma > lastDot) {
      normalized = normalized.replace(/\./g, '').replace(',', '.');
    } else {
      normalized = normalized.replace(/,/g, '');
    }
  } else {
    normalized = normalized.replace(',', '.');
  }

  const match = normalized.match(/^(\d+)(?:\.(\d{1,2}))?$/);
  if (!match) return null;

  const dinarsPart = Number(match[1]);
  const centimesStr = (match[2] || '').padEnd(2, '0');
  const centimesPart = Number(centimesStr);

  if (!Number.isSafeInteger(dinarsPart) || !Number.isSafeInteger(centimesPart)) {
    return null;
  }

  const totalCentimes = dinarsPart * 100 + centimesPart;
  if (!Number.isSafeInteger(totalCentimes) || totalCentimes <= 0 || totalCentimes > MAX_UNIT_PRICE_CENTIMES) {
    return null;
  }

  return totalCentimes;
}

/**
 * Parses TVA percentage rate cleanly (0..100, up to 2 decimal places).
 */
export function parseTvaRateInput(raw: unknown): number | null {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw < 0 || raw > 100) return null;
    return Math.round(raw * 100) / 100;
  }
  if (typeof raw !== 'string') return null;
  const cleaned = normalizeArabicDigits(raw)
    .replace(/[\s%\u00A0]+/g, '')
    .replace(',', '.')
    .trim();
  if (!cleaned || !/^\d+(?:\.\d{1,2})?$/.test(cleaned)) return null;
  const val = Number(cleaned);
  if (!Number.isFinite(val) || val < 0 || val > 100) return null;
  return Math.round(val * 100) / 100;
}

/**
 * Formats integer centimes into unified Algerian/French display format:
 * e.g. 800000 -> "8 000,00", 2289760 -> "22 897,60", 435044 -> "4 350,44"
 */
export function formatCentimesFr(centimes: number): string {
  const safe = Number.isFinite(centimes) ? Math.round(centimes) : 0;
  const negative = safe < 0;
  const abs = Math.abs(safe);
  const dinars = Math.floor(abs / 100);
  const rem = abs % 100;
  const intFormatted = String(dinars).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  const decFormatted = String(rem).padStart(2, '0');
  return `${negative ? '-' : ''}${intFormatted},${decFormatted}`;
}

export function formatCentimesEditable(centimes: number | null): string {
  if (centimes === null || !Number.isFinite(centimes) || centimes <= 0) return '';
  return formatCentimesFr(centimes);
}

export function formatTvaRateDisplay(rate: number): string {
  if (!Number.isFinite(rate)) return '19';
  const rounded = Math.round(rate * 100) / 100;
  return String(rounded).replace('.', ',');
}

/**
 * Computes exact invoice line totals, Montant HT, TVA, TOTAL TTC, and French words
 * using pure integer centime arithmetic + BigInt half-up rounding to avoid any float drift.
 */
export function computeInvoiceTotals(params: {
  items: Array<{
    extinguisherTypeId: string;
    typeName: string;
    quantity: number;
    unitPriceCentimes: number;
  }>;
  taxMode: InvoiceTaxMode;
  tvaRate: number;
}): InvoiceTotalsSummary {
  const computedItems: InvoiceLineItem[] = params.items.map((item, idx) => {
    const qty = Math.max(0, Math.trunc(item.quantity));
    const unit = Math.max(0, Math.trunc(item.unitPriceCentimes));
    return {
      extinguisherTypeId: item.extinguisherTypeId,
      typeName: item.typeName,
      quantity: qty,
      unitPriceCentimes: unit,
      lineTotalCentimes: qty * unit,
      refNum: idx + 1,
    };
  });

  const montantHtCentimes = computedItems.reduce((sum, item) => sum + item.lineTotalCentimes, 0);
  const safeRate = params.taxMode === 'ht' ? 0 : Math.min(100, Math.max(0, params.tvaRate));

  let tvaCentimes = 0;
  if (params.taxMode === 'ttc' && safeRate > 0 && montantHtCentimes > 0) {
    const rateScaled = BigInt(Math.round(safeRate * 10000));
    const numerator = BigInt(montantHtCentimes) * rateScaled;
    // Standard half-up rounding at 100 * 10000 = 1_000_000
    tvaCentimes = Number((numerator + 500_000n) / 1_000_000n);
  }

  const totalTtcCentimes = montantHtCentimes + tvaCentimes;
  const amountWordsFr = amountCentimesToFrenchWords(totalTtcCentimes);

  return {
    items: computedItems,
    taxMode: params.taxMode,
    tvaRate: params.taxMode === 'ht' ? 0 : safeRate,
    montantHtCentimes,
    tvaCentimes,
    totalTtcCentimes,
    amountWordsFr,
  };
}

// ============================================================
// French Number-to-Words Converter (Dinars Algériens + Centimes)
// ============================================================

const UNITS_FR = [
  'zéro',
  'un',
  'deux',
  'trois',
  'quatre',
  'cinq',
  'six',
  'sept',
  'huit',
  'neuf',
  'dix',
  'onze',
  'douze',
  'treize',
  'quatorze',
  'quinze',
  'seize',
  'dix-sept',
  'dix-huit',
  'dix-neuf',
];

const TENS_FR = [
  '',
  'dix',
  'vingt',
  'trente',
  'quarante',
  'cinquante',
  'soixante',
  'soixante-dix',
  'quatre-vingt',
  'quatre-vingt-dix',
];

function underHundredToFrench(n: number, pluralQuatreVingtAllowed: boolean): string {
  if (n < 20) {
    return UNITS_FR[n];
  }
  if (n < 70) {
    const ten = Math.floor(n / 10);
    const unit = n % 10;
    if (unit === 0) return TENS_FR[ten];
    if (unit === 1) return `${TENS_FR[ten]}-et-un`;
    return `${TENS_FR[ten]}-${UNITS_FR[unit]}`;
  }
  if (n < 80) {
    const rem = n - 60;
    if (rem === 11) return 'soixante-et-onze';
    return `soixante-${UNITS_FR[rem]}`;
  }
  // 80..99
  const rem = n - 80;
  if (rem === 0) {
    return pluralQuatreVingtAllowed ? 'quatre-vingts' : 'quatre-vingt';
  }
  return `quatre-vingt-${UNITS_FR[rem]}`;
}

function underThousandToFrench(n: number, pluralTailAllowed: boolean): string {
  if (n === 0) return 'zéro';
  if (n < 100) return underHundredToFrench(n, pluralTailAllowed);

  const hundreds = Math.floor(n / 100);
  const rem = n % 100;

  let head = hundreds === 1 ? 'cent' : `${UNITS_FR[hundreds]} cent`;
  if (hundreds > 1 && rem === 0 && pluralTailAllowed) {
    head += 's';
  }

  if (rem === 0) return head;
  return `${head} ${underHundredToFrench(rem, pluralTailAllowed)}`;
}

export function integerToFrenchWords(num: number): string {
  const n = Math.floor(Math.abs(num));
  if (n === 0) return 'zéro';

  const parts: string[] = [];

  const milliards = Math.floor(n / 1_000_000_000);
  const afterMilliards = n % 1_000_000_000;
  if (milliards > 0) {
    const chunk = underThousandToFrench(milliards, true);
    parts.push(`${chunk} ${milliards === 1 ? 'milliard' : 'milliards'}`);
  }

  const millions = Math.floor(afterMilliards / 1_000_000);
  const afterMillions = afterMilliards % 1_000_000;
  if (millions > 0) {
    const chunk = underThousandToFrench(millions, true);
    parts.push(`${chunk} ${millions === 1 ? 'million' : 'millions'}`);
  }

  const thousands = Math.floor(afterMillions / 1_000);
  const rest = afterMillions % 1_000;
  if (thousands > 0) {
    if (thousands === 1) {
      parts.push('mille');
    } else {
      // "mille" is always invariable; "cent" and "quatre-vingt" before "mille" never take 's'
      parts.push(`${underThousandToFrench(thousands, false)} mille`);
    }
  }

  if (rest > 0) {
    parts.push(underThousandToFrench(rest, true));
  }

  return parts.join(' ');
}

/**
 * Formats total centimes as formal French invoice amount in Dinars Algériens and Centimes.
 * Examples:
 * - 11900000 -> "Cent dix-neuf mille dinars algériens."
 * - 2724804  -> "Vingt-sept mille deux cent quarante-huit dinars algériens et quatre centimes."
 * - 2724801  -> "Vingt-sept mille deux cent quarante-huit dinars algériens et un centime."
 */
export function amountCentimesToFrenchWords(totalCentimes: number): string {
  const safe = Math.max(0, Math.round(totalCentimes));
  const dinars = Math.floor(safe / 100);
  const centimes = safe % 100;

  let dinarsPhrase: string;
  if (dinars === 0) {
    dinarsPhrase = 'zéro dinar algérien';
  } else if (dinars === 1) {
    dinarsPhrase = 'un dinar algérien';
  } else {
    const words = integerToFrenchWords(dinars);
    const needsDe = dinars >= 1_000_000 && dinars % 1_000_000 === 0;
    dinarsPhrase = `${words} ${needsDe ? 'de ' : ''}dinars algériens`;
  }

  let fullPhrase = dinarsPhrase;
  if (centimes === 1) {
    fullPhrase += ' et un centime';
  } else if (centimes > 1) {
    fullPhrase += ` et ${integerToFrenchWords(centimes)} centimes`;
  }

  return `${fullPhrase.charAt(0).toUpperCase()}${fullPhrase.slice(1)}.`;
}
