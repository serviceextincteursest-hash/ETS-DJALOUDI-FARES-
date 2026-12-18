import { Calendar } from 'lucide-react';
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Lang } from '../i18n';

export interface ExpiryDateValidationState {
  isEmpty: boolean;
  isComplete: boolean;
  isValid: boolean;
  errorMessage: string | null;
}

export interface ExpiryDateInputProps {
  lang: Lang;
  value: string;
  onChange: (isoYmd: string) => void;
  onValidationChange?: (state: ExpiryDateValidationState) => void;
  required?: boolean;
  compact?: boolean;
  id?: string;
  ariaLabel?: string;
  surfaceClassName?: string;
  dateKind?: 'expiry' | 'invoice' | 'operation';
  hidePlaceholder?: boolean;
}

export function normalizeAsciiDigits(raw: string): string {
  return raw
    .replace(/[\u0660-\u0669]/g, (ch) => String(ch.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, (ch) => String(ch.charCodeAt(0) - 0x06F0));
}

export function isValidPartialDay(day: string): boolean {
  if (!/^\d*$/.test(day) || day.length > 2) return false;
  if (day.length <= 1) return true;
  const n = Number(day);
  return n >= 1 && n <= 31;
}

export function isValidPartialMonth(month: string): boolean {
  if (!/^\d*$/.test(month) || month.length > 2) return false;
  if (month.length <= 1) return true;
  const n = Number(month);
  return n >= 1 && n <= 12;
}

export function isValidPartialYear(year: string): boolean {
  if (!/^\d*$/.test(year) || year.length > 4) return false;
  if (year.length === 0) return true;
  if (year.length === 1) return year === '1' || year === '2';
  if (year.length === 2) {
    return year === '19' || year === '20' || year === '21';
  }
  if (year.length === 3) {
    if (year.startsWith('19')) return year[2] === '9';
    if (year.startsWith('20')) return true;
    if (year.startsWith('21')) return year[2] === '0';
    return false;
  }
  const n = Number(year);
  return n >= 1990 && n <= 2100;
}

export function formatSegmentsToDdMmYyyy(
  day: string,
  month: string,
  year: string,
  opts: { hasFirstSlash?: boolean; hasSecondSlash?: boolean; addTrailingSlash?: boolean } = {}
): string {
  const { hasFirstSlash = false, hasSecondSlash = false, addTrailingSlash = false } = opts;
  if (year.length > 0 || hasSecondSlash) {
    return `${day} / ${month} / ${year}`;
  }
  if (month.length > 0 || hasFirstSlash) {
    if (month.length === 2 && addTrailingSlash) {
      return `${day} / ${month} / `;
    }
    return `${day} / ${month}`;
  }
  if (!day) return '';
  if (day.length === 2 && addTrailingSlash) {
    return `${day} / `;
  }
  return day;
}

export function formatDigitsToDdMmYyyy(digits: string, addTrailingSlash: boolean): string {
  const clean = normalizeAsciiDigits(digits).replace(/\D/g, '').slice(0, 8);
  const day = clean.slice(0, 2);
  const month = clean.slice(2, 4);
  const year = clean.slice(4, 8);
  return formatSegmentsToDdMmYyyy(day, month, year, { addTrailingSlash });
}

export function isoYmdToDdMmYyyyDisplay(isoYmd: string): string {
  const trimmed = String(isoYmd || '').trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (!match) return '';
  return `${match[3]} / ${match[2]} / ${match[1]}`;
}

export function parseDdMmYyyyDigits(rawInput: string): {
  isEmpty: boolean;
  isComplete: boolean;
  isValid: boolean;
  iso: string;
} {
  const norm = normalizeAsciiDigits(rawInput);
  if (norm.includes('/')) {
    const parts = norm.split('/').map((p) => p.replace(/\D/g, ''));
    const dayStr = parts[0] || '';
    const monthStr = parts[1] || '';
    const yearStr = parts[2] || '';
    if (!dayStr && !monthStr && !yearStr) {
      return { isEmpty: true, isComplete: false, isValid: false, iso: '' };
    }
    if (dayStr.length !== 2 || monthStr.length !== 2 || yearStr.length !== 4) {
      return { isEmpty: false, isComplete: false, isValid: false, iso: '' };
    }
    return parseDdMmYyyyDigits(`${dayStr}${monthStr}${yearStr}`);
  }

  const clean = norm.replace(/\D/g, '').slice(0, 8);
  if (clean.length === 0) {
    return { isEmpty: true, isComplete: false, isValid: false, iso: '' };
  }
  if (clean.length < 8) {
    return { isEmpty: false, isComplete: false, isValid: false, iso: '' };
  }
  const day = Number(clean.slice(0, 2));
  const month = Number(clean.slice(2, 4));
  const year = Number(clean.slice(4, 8));

  if (year < 1990 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
    return { isEmpty: false, isComplete: true, isValid: false, iso: '' };
  }

  const probe = new Date(Date.UTC(year, month - 1, day));
  const validCalendar =
    probe.getUTCFullYear() === year &&
    probe.getUTCMonth() === month - 1 &&
    probe.getUTCDate() === day;

  if (!validCalendar) {
    return { isEmpty: false, isComplete: true, isValid: false, iso: '' };
  }

  return {
    isEmpty: false,
    isComplete: true,
    isValid: true,
    iso: `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
  };
}

function findCaretAfterDigitCount(display: string, digitCount: number): number {
  if (digitCount <= 0) return 0;
  let seen = 0;
  for (let i = 0; i < display.length; i += 1) {
    if (display[i] >= '0' && display[i] <= '9') {
      seen += 1;
      if (seen === digitCount) {
        return i + 1;
      }
    }
  }
  return display.length;
}

function splitCleanSegments(raw: string): [string, string, string] {
  const parts = raw.split('/').map((s) => s.replace(/\D/g, ''));
  return [parts[0] || '', parts[1] || '', parts[2] || ''];
}

function buildRejectResult(
  prevNorm: string,
  nextNorm: string,
  selectionEnd: number | null
): { display: string; digits: string; caretPos: number; rejected: true } {
  const prevDigits = prevNorm.replace(/\D/g, '');
  const addedLen = Math.max(0, nextNorm.length - prevNorm.length);
  const rawCaret = selectionEnd ?? prevNorm.length;
  const caretPos = Math.max(0, Math.min(prevNorm.length, rawCaret - addedLen));
  return { display: prevNorm, digits: prevDigits, caretPos, rejected: true };
}

export function applyMaskedDateEdit(
  prevDisplay: string,
  nextRaw: string,
  selectionEnd: number | null
): { display: string; digits: string; caretPos: number; rejected?: boolean } {
  const prevNorm = normalizeAsciiDigits(prevDisplay);
  const nextNorm = normalizeAsciiDigits(nextRaw);

  // Full ISO paste or autofill (YYYY-MM-DD or YYYY/MM/DD)
  const isoPaste = /^\s*(\d{4})\s*[-/.]\s*(\d{1,2})\s*[-/.]\s*(\d{1,2})\s*$/.exec(nextNorm);
  if (isoPaste) {
    const year = isoPaste[1];
    const month = isoPaste[2].padStart(2, '0');
    const day = isoPaste[3].padStart(2, '0');
    if (isValidPartialDay(day) && isValidPartialMonth(month) && isValidPartialYear(year)) {
      const digits = `${day}${month}${year}`;
      const display = formatSegmentsToDdMmYyyy(day, month, year);
      return { display, digits, caretPos: display.length };
    }
    return buildRejectResult(prevNorm, nextNorm, selectionEnd);
  }

  // Full DMY paste with separators (e.g. 5/6/2027 or 05-06-2027) — only on paste/autofill, never single-char edits
  const isPasteDelta =
    Math.abs(nextNorm.length - prevNorm.length) > 1 ||
    (!prevNorm.includes('/') && nextNorm.includes('/'));
  const dmyPaste = isPasteDelta
    ? /^\s*(\d{1,2})\s*[-/.]\s*(\d{1,2})\s*[-/.]\s*(\d{4})\s*$/.exec(nextNorm)
    : null;
  if (dmyPaste && nextNorm.trim() !== prevNorm.trim()) {
    const day = dmyPaste[1].padStart(2, '0');
    const month = dmyPaste[2].padStart(2, '0');
    const year = dmyPaste[3];
    if (isValidPartialDay(day) && isValidPartialMonth(month) && isValidPartialYear(year)) {
      const digits = `${day}${month}${year}`;
      const display = formatSegmentsToDdMmYyyy(day, month, year);
      return { display, digits, caretPos: display.length };
    }
    return buildRejectResult(prevNorm, nextNorm, selectionEnd);
  }

  const prevDigits = prevNorm.replace(/\D/g, '').slice(0, 8);
  const [prevDay, prevMonth, prevYear] = splitCleanSegments(prevNorm);

  // Manual "/" shortcut for single-digit day (e.g. "5/" -> "05 / ")
  if (prevDigits.length === 1 && /^\s*[1-9]\s*\/\s*$/.test(nextNorm)) {
    const day = `0${prevDigits}`;
    const display = formatSegmentsToDdMmYyyy(day, '', '', { addTrailingSlash: true });
    return { display, digits: day, caretPos: display.length };
  }

  // Manual "/" shortcut for single-digit month (e.g. "15 / 6/" -> "15 / 06 / ")
  if (
    prevDay.length === 2 &&
    prevMonth.length === 1 &&
    prevYear.length === 0 &&
    /^\s*\d{2}\s*\/\s*[1-9]\s*\/\s*$/.test(nextNorm)
  ) {
    const month = `0${prevMonth}`;
    const display = formatSegmentsToDdMmYyyy(prevDay, month, '', { addTrailingSlash: true });
    return { display, digits: `${prevDay}${month}`, caretPos: display.length };
  }

  const nextDigitsAll = nextNorm.replace(/\D/g, '');
  const caretRaw = selectionEnd ?? nextNorm.length;
  let digitsBeforeCaret = nextNorm.slice(0, caretRaw).replace(/\D/g, '').length;
  const isDeleting = nextNorm.length < prevNorm.length;

  // Handle Backspace / Delete pressed directly against the " / " separator without changing digits
  if (isDeleting && nextDigitsAll === prevDigits && prevDigits.length > 0) {
    if (prevNorm.endsWith(' / ') && !nextNorm.endsWith(' ')) {
      // Backspace at trailing " / " deletes last digit of completed Day or Month and removes that slash
      if (prevYear.length === 0 && prevMonth.length > 0) {
        const nextMonth = prevMonth.slice(0, -1);
        const display = formatSegmentsToDdMmYyyy(prevDay, nextMonth, '', { hasFirstSlash: true });
        return { display, digits: `${prevDay}${nextMonth}`, caretPos: display.length };
      }
      if (prevYear.length === 0 && prevMonth.length === 0 && prevDay.length > 0) {
        const nextDay = prevDay.slice(0, -1);
        const display = formatSegmentsToDdMmYyyy(nextDay, '', '');
        return { display, digits: nextDay, caretPos: display.length };
      }
    }

    // Backspace against an inner separator deletes the digit right before the caret
    let dDay = prevDay;
    let dMonth = prevMonth;
    let dYear = prevYear;
    if (digitsBeforeCaret > 0) {
      const targetIdx = digitsBeforeCaret - 1;
      if (targetIdx < dDay.length) {
        dDay = dDay.slice(0, targetIdx) + dDay.slice(targetIdx + 1);
      } else if (targetIdx < dDay.length + dMonth.length) {
        const mIdx = targetIdx - dDay.length;
        dMonth = dMonth.slice(0, mIdx) + dMonth.slice(mIdx + 1);
      } else {
        const yIdx = targetIdx - dDay.length - dMonth.length;
        dYear = dYear.slice(0, yIdx) + dYear.slice(yIdx + 1);
      }
      digitsBeforeCaret -= 1;
    } else if (dDay.length > 0) {
      dDay = dDay.slice(1);
    }
    const display = formatSegmentsToDdMmYyyy(dDay, dMonth, dYear, {
      hasFirstSlash: dMonth.length > 0 || dYear.length > 0,
      hasSecondSlash: dYear.length > 0,
    });
    const caretPos = findCaretAfterDigitCount(display, digitsBeforeCaret);
    return { display, digits: `${dDay}${dMonth}${dYear}`, caretPos };
  }

  // Strip stray '/' typed by user in non-shortcut position while preserving existing structure
  const prevSlashCount = (prevNorm.match(/\//g) || []).length;
  const nextSlashCount = (nextNorm.match(/\//g) || []).length;
  const isSingleNonDigitKey =
    nextNorm.length === prevNorm.length + 1 && nextDigitsAll === prevDigits;
  if (isSingleNonDigitKey && prevSlashCount === nextSlashCount) {
    return buildRejectResult(prevNorm, nextNorm, selectionEnd);
  }
  if (isSingleNonDigitKey && nextSlashCount > prevSlashCount) {
    return buildRejectResult(prevNorm, nextNorm, selectionEnd);
  }

  let [day, month, year] = splitCleanSegments(nextNorm);

  // If user pasted raw 8 digits cleanly into empty/replaced input
  if (nextSlashCount === 0 && nextDigitsAll.length > 2 && nextDigitsAll.length <= 8) {
    const pDay = nextDigitsAll.slice(0, 2);
    const pMonth = nextDigitsAll.slice(2, 4);
    const pYear = nextDigitsAll.slice(4, 8);
    if (isValidPartialDay(pDay) && isValidPartialMonth(pMonth) && isValidPartialYear(pYear)) {
      const display = formatSegmentsToDdMmYyyy(pDay, pMonth, pYear, {
        addTrailingSlash: nextDigitsAll.length < 8,
      });
      return { display, digits: nextDigitsAll, caretPos: display.length };
    }
    return buildRejectResult(prevNorm, nextNorm, selectionEnd);
  }

  // Enforce strict per-segment bounds:
  // Day <= 2 digits (01..31), Month <= 2 digits (01..12), Year <= 4 digits (1990..2100)
  if (!isValidPartialDay(day) || !isValidPartialMonth(month) || !isValidPartialYear(year)) {
    return buildRejectResult(prevNorm, nextNorm, selectionEnd);
  }

  const isGrowing = nextDigitsAll.length > prevDigits.length;
  const isReplacingAll =
    prevNorm.length > 1 && nextNorm.length === 1 && prevSlashCount >= 1 && nextSlashCount === 0;

  // Logical smart auto-pad when typing first digit > 3 for Day ('4'..'9' -> '04'..'09')
  // or first digit > 1 for Month ('2'..'9' -> '02'..'09'), avoiding loop on backspace
  let autoPaddedDay = false;
  let autoPaddedMonth = false;
  if (
    (!isDeleting || isReplacingAll) &&
    day.length === 1 &&
    day >= '4' &&
    day <= '9' &&
    (isReplacingAll || prevDay.slice(1) !== day)
  ) {
    day = `0${day}`;
    autoPaddedDay = true;
    digitsBeforeCaret += 1;
  }
  if (
    !isDeleting &&
    month.length === 1 &&
    month >= '2' &&
    month <= '9' &&
    prevMonth.slice(1) !== month
  ) {
    month = `0${month}`;
    autoPaddedMonth = true;
    digitsBeforeCaret += 1;
  }

  const hasFirstSlash = nextSlashCount >= 1 || month.length > 0 || year.length > 0;
  const hasSecondSlash = nextSlashCount >= 2 || year.length > 0;

  const display = formatSegmentsToDdMmYyyy(day, month, year, {
    hasFirstSlash,
    hasSecondSlash,
    addTrailingSlash: (isGrowing || isReplacingAll) && year.length === 0,
  });

  const slash1End = display.indexOf(' / ') >= 0 ? display.indexOf(' / ') + 3 : display.length;
  const secondSlashIdx = display.indexOf(' / ', slash1End);
  const slash2End = secondSlashIdx >= 0 ? secondSlashIdx + 3 : display.length;

  let caretPos: number;
  if (
    (isGrowing || isReplacingAll) &&
    (autoPaddedDay || (prevDay.length < 2 && day.length === 2 && digitsBeforeCaret === 2))
  ) {
    caretPos = slash1End;
  } else if (
    isGrowing &&
    (autoPaddedMonth || (prevMonth.length < 2 && month.length === 2 && digitsBeforeCaret === day.length + 2))
  ) {
    caretPos = slash2End;
  } else if (
    isDeleting &&
    prevYear.length === 1 &&
    year.length === 0 &&
    hasSecondSlash
  ) {
    caretPos = slash2End;
  } else if (
    isDeleting &&
    prevYear.length === 0 &&
    prevMonth.length === 1 &&
    month.length === 0 &&
    hasFirstSlash
  ) {
    caretPos = slash1End;
  } else {
    caretPos = findCaretAfterDigitCount(display, digitsBeforeCaret);
  }

  return { display, digits: `${day}${month}${year}`, caretPos };
}

export function getExpiryValidationError(
  lang: Lang,
  parsed: { isEmpty: boolean; isComplete: boolean; isValid: boolean },
  required: boolean,
  dateKind: 'expiry' | 'invoice' | 'operation' = 'expiry'
): string | null {
  if (parsed.isEmpty) {
    if (!required) return null;
    if (dateKind === 'invoice') {
      return lang === 'ar'
        ? 'يرجى كتابة تاريخ الفاتورة بصيغة يوم / شهر / سنة.'
        : 'Veuillez saisir la date de facture au format Jour / Mois / Année.';
    }
    if (dateKind === 'operation') {
      return lang === 'ar'
        ? 'يرجى كتابة تاريخ العملية بصيغة يوم / شهر / سنة.'
        : 'Veuillez saisir la date de l’opération au format Jour / Mois / Année.';
    }
    return lang === 'ar'
      ? 'يرجى كتابة يوم انتهاء الصلاحية بصيغة يوم / شهر / سنة.'
      : 'Veuillez saisir la date d’expiration au format Jour / Mois / Année.';
  }
  if (!parsed.isComplete) {
    return lang === 'ar'
      ? 'يرجى إكمال التاريخ كاملاً (يوم / شهر / سنة).'
      : 'Veuillez compléter la date (Jour / Mois / Année).';
  }
  if (!parsed.isValid) {
    if (dateKind === 'invoice') {
      return lang === 'ar'
        ? 'تاريخ الفاتورة غير صحيح. تأكد من اليوم والشهر والسنة.'
        : 'Date de facture invalide. Vérifiez le jour, le mois et l’année.';
    }
    if (dateKind === 'operation') {
      return lang === 'ar'
        ? 'تاريخ العملية غير صحيح. تأكد من اليوم والشهر والسنة.'
        : 'Date d’opération invalide. Vérifiez le jour, le mois et l’année.';
    }
    return lang === 'ar'
      ? 'تاريخ انتهاء الصلاحية غير صحيح. تأكد من اليوم والشهر والسنة.'
      : 'Date d’expiration invalide. Vérifiez le jour, le mois et l’année.';
  }
  return null;
}

export const ExpiryDateInput: React.FC<ExpiryDateInputProps> = ({
  lang,
  value,
  onChange,
  onValidationChange,
  required = false,
  compact = false,
  id,
  ariaLabel,
  surfaceClassName = 'bg-zinc-950',
  dateKind = 'expiry',
  hidePlaceholder = false,
}) => {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const lastEmittedIsoRef = useRef<string>(value || '');
  const pendingCaretRef = useRef<number | null>(null);

  const [draft, setDraft] = useState<string>(() => isoYmdToDdMmYyyyDisplay(value));
  const [touched, setTouched] = useState(false);

  const parsed = parseDdMmYyyyDigits(draft);
  const currentError = getExpiryValidationError(lang, parsed, required, dateKind);

  // Sync external prop changes (e.g. admin auto-fill or form reset) without wiping active user typing
  useEffect(() => {
    const normalizedProp = value || '';
    if (normalizedProp === lastEmittedIsoRef.current) {
      return;
    }
    lastEmittedIsoRef.current = normalizedProp;
    setDraft(isoYmdToDdMmYyyyDisplay(normalizedProp));
    setTouched(false);
  }, [value]);

  // Notify parent of current validity whenever draft/required/lang changes
  useEffect(() => {
    onValidationChange?.({
      isEmpty: parsed.isEmpty,
      isComplete: parsed.isComplete,
      isValid: parsed.isEmpty ? !required : parsed.isValid,
      errorMessage: currentError,
    });
  }, [parsed.isEmpty, parsed.isComplete, parsed.isValid, required, currentError, onValidationChange]);

  useLayoutEffect(() => {
    if (pendingCaretRef.current !== null && inputRef.current) {
      const pos = pendingCaretRef.current;
      pendingCaretRef.current = null;
      try {
        inputRef.current.setSelectionRange(pos, pos);
      } catch {
        // Ignore selection range errors on unsupported mobile contexts
      }
    }
  }, [draft]);

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const raw = e.target.value;
    const selEnd = e.target.selectionEnd;
    const result = applyMaskedDateEdit(draft, raw, selEnd);

    if (result.display === draft) {
      // Force DOM value & caret restore immediately when a logical constraint rejects the keystroke
      if (inputRef.current) {
        if (inputRef.current.value !== result.display) {
          inputRef.current.value = result.display;
        }
        try {
          inputRef.current.setSelectionRange(result.caretPos, result.caretPos);
        } catch {
          // Ignore selection range errors
        }
      }
      return;
    }

    pendingCaretRef.current = result.caretPos;
    setDraft(result.display);

    const nextParsed = parseDdMmYyyyDigits(result.display);
    const nextIso = nextParsed.isValid ? nextParsed.iso : '';
    if (nextIso !== lastEmittedIsoRef.current) {
      lastEmittedIsoRef.current = nextIso;
      onChange(nextIso);
    }
  };

  const handleBlur = () => {
    setTouched(true);
    if (!draft.trim()) return;
    const [rawDay, rawMonth, rawYear] = splitCleanSegments(normalizeAsciiDigits(draft));
    const paddedDay =
      rawDay.length === 1 && rawDay >= '1' && rawDay <= '9' ? `0${rawDay}` : rawDay;
    const paddedMonth =
      rawMonth.length === 1 && rawMonth >= '1' && rawMonth <= '9' ? `0${rawMonth}` : rawMonth;
    if (paddedDay !== rawDay || paddedMonth !== rawMonth) {
      const slashCount = (draft.match(/\//g) || []).length;
      const paddedDisplay = formatSegmentsToDdMmYyyy(paddedDay, paddedMonth, rawYear, {
        hasFirstSlash: slashCount >= 1 || paddedMonth.length > 0 || rawYear.length > 0,
        hasSecondSlash: slashCount >= 2 || rawYear.length > 0,
        addTrailingSlash: rawYear.length === 0,
      });
      setDraft(paddedDisplay);
      const nextParsed = parseDdMmYyyyDigits(paddedDisplay);
      const nextIso = nextParsed.isValid ? nextParsed.iso : '';
      if (nextIso !== lastEmittedIsoRef.current) {
        lastEmittedIsoRef.current = nextIso;
        onChange(nextIso);
      }
    }
  };

  const showInlineError = Boolean(
    currentError && ((parsed.isComplete && !parsed.isValid) || (touched && !parsed.isEmpty))
  );

  return (
    <div className="min-w-0">
      <div
        className={`flex items-center gap-2.5 w-full min-w-0 max-w-full overflow-hidden rounded-xl border ${surfaceClassName} px-3.5 transition-colors ${
          compact ? 'min-h-[38px]' : 'min-h-[44px]'
        } ${
          showInlineError
            ? 'border-red-500 focus-within:border-red-500'
            : 'border-zinc-800 focus-within:border-red-600'
        }`}
      >
        <Calendar className={`${compact ? 'h-3.5 w-3.5' : 'h-4 w-4'} text-zinc-500 shrink-0 pointer-events-none`} />
        <div dir="ltr" className="relative flex-1 min-w-0 flex items-center">
          <input
            ref={inputRef}
            id={id}
            type="text"
            inputMode="numeric"
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            dir="ltr"
            aria-label={ariaLabel}
            aria-invalid={showInlineError}
            value={draft}
            onChange={handleChange}
            onBlur={handleBlur}
            className={`relative z-10 block w-full min-w-0 max-w-full border-0 bg-transparent text-left font-mono-tabular text-white focus:outline-none ${
              compact ? 'py-2 text-xs' : 'py-2.5 text-sm min-h-[42px]'
            }`}
          />
          {!draft && !hidePlaceholder && (
            <div
              aria-hidden="true"
              dir="ltr"
              className={`pointer-events-none select-none absolute inset-0 flex items-center justify-start whitespace-nowrap overflow-hidden font-normal text-zinc-500 opacity-55 ${
                compact ? 'text-xs' : 'text-sm'
              }`}
            >
              {lang === 'ar' ? (
                <>
                  <span>يوم</span>
                  <span className="mx-1.5">/</span>
                  <span>شهر</span>
                  <span className="mx-1.5">/</span>
                  <span>سنة</span>
                </>
              ) : (
                <>
                  <span>Jour</span>
                  <span className="mx-1.5">/</span>
                  <span>Mois</span>
                  <span className="mx-1.5">/</span>
                  <span>Année</span>
                </>
              )}
            </div>
          )}
        </div>
      </div>
      {showInlineError && (
        <p className="mt-1.5 text-[11px] font-medium text-red-400">{currentError}</p>
      )}
    </div>
  );
};
