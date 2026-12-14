import type { Lang } from '../i18n';

const STRONG_BIDI_RE =
  /[\u0590-\u05FF\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF\u0041-\u005A\u0061-\u007A\u00C0-\u024F]/;

/**
 * Matches spaced or punctuated multi-group numbers (e.g. "0550 12 34 56",
 * "+213 781 26 79 69", "07 71 63 39 02") before the first strong directional letter.
 * Does NOT match a single standalone number like "25" or "2026" before Arabic words.
 */
const LEADING_MULTI_GROUP_NUMBER_RE =
  /^\s*(?:\+\d{2,}(?:[\s.-]+\d{2,}){1,}|\d{2,}(?:[\s.-]+\d{2,}){2,})(?=\s|$|[-–—/·:,،])/;

const BOUNDARY_CHAR_RE = /[\dA-Za-z]/;
const SPACED_NUMBER_TOKEN_RE = /(?:\+\d{2,}(?:[\s.-]+\d{2,}){1,}|\d{2,}(?:[\s.-]+\d{2,}){2,})/g;

export interface BidiLineSegment {
  text: string;
  isNumberSequence: boolean;
}

/**
 * Splits a single line into plain segments and spaced/punctuated multi-group number
 * segments (3+ groups, or +country with 2+ groups) without using RegExp lookbehind,
 * keeping full compatibility across all iOS Safari and Android WebView versions.
 */
export function splitSpacedNumberSegments(line: string): BidiLineSegment[] {
  if (!line) return [];
  SPACED_NUMBER_TOKEN_RE.lastIndex = 0;
  const segments: BidiLineSegment[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = SPACED_NUMBER_TOKEN_RE.exec(line)) !== null) {
    const start = match.index;
    const token = match[0];
    const end = start + token.length;
    const prevChar = start > 0 ? line[start - 1] : '';
    const nextChar = end < line.length ? line[end] : '';

    if ((prevChar && BOUNDARY_CHAR_RE.test(prevChar)) || (nextChar && BOUNDARY_CHAR_RE.test(nextChar))) {
      continue;
    }

    if (start > lastIndex) {
      segments.push({ text: line.slice(lastIndex, start), isNumberSequence: false });
    }
    segments.push({ text: token, isNumberSequence: true });
    lastIndex = end;
  }

  if (segments.length === 0) {
    return [{ text: line, isNumberSequence: false }];
  }
  if (lastIndex < line.length) {
    segments.push({ text: line.slice(lastIndex), isNumberSequence: false });
  }
  return segments;
}

export type SmartInputDir = 'auto' | 'ltr' | 'rtl';

/**
 * Computes the optimal `dir` attribute for free-text <input> and <textarea> controls
 * without altering the stored string or injecting hidden BiDi control characters:
 * - Empty or neutral-only values follow the active UI language so placeholders and
 *   the initial caret sit on the expected side (right in Arabic, left in French).
 * - Single-line text beginning with a spaced phone/account sequence (e.g.
 *   "0550 12 34 56 - مؤسسة جلودي فارس") uses `ltr` so number groups never reverse.
 * - All other text containing strong Arabic or Latin characters uses `auto` (UBA
 *   first-strong paragraph detection + CSS `unicode-bidi: plaintext`).
 */
export function resolveSmartInputDir(
  value: string | null | undefined,
  lang: Lang,
  options?: { multiline?: boolean }
): SmartInputDir {
  const raw = typeof value === 'string' ? value : '';
  const isMultiline = Boolean(options?.multiline) || raw.includes('\n');

  if (!raw.trim()) {
    return lang === 'ar' ? 'rtl' : 'ltr';
  }

  if (!isMultiline && LEADING_MULTI_GROUP_NUMBER_RE.test(raw)) {
    return 'ltr';
  }

  if (STRONG_BIDI_RE.test(raw)) {
    return 'auto';
  }

  return lang === 'ar' ? 'rtl' : 'ltr';
}

export function getSmartInputBiDiProps(
  value: string | null | undefined,
  lang: Lang,
  options?: { multiline?: boolean }
): { dir: SmartInputDir } {
  return {
    dir: resolveSmartInputDir(value, lang, options),
  };
}
