import bidiFactory from 'bidi-js';

const bidi = bidiFactory();

export const ARABIC_ANY_RE =
  /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;

/**
 * Matches Arabic letters, tatweel, and combining diacritics (harakat) that form a connected Arabic word.
 * Excludes Arabic-Indic digits and Arabic punctuation (، ؛ ؟) so punctuation cannot be reordered or double-mirrored by fontkit.
 */
const ARABIC_WORD_CHAR_RE =
  /[\u0621-\u064A\u064B-\u065F\u066E-\u06D5\u0670\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;

const STRONG_RTL_RE = /[\u0590-\u05FF\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;
const STRONG_LTR_RE = /[A-Za-z\u00C0-\u024F]/;

const SPACED_NUMBER_SEQUENCE_RE =
  /(?<![\dA-Za-z])(?:\+\d{2,}(?:[\s.-]+\d{2,}){1,}|\d{2,}(?:[\s.-]+\d{2,}){2,})(?![\dA-Za-z])/g;

const LRI = '\u2066';
const PDI = '\u2069';

export interface BidiVisualRun {
  drawText: string;
  isRtl: boolean;
  hasArabicLetters: boolean;
  isSpace: boolean;
}

export function containsArabicText(text: string): boolean {
  return ARABIC_ANY_RE.test(text);
}

/**
 * Resolves the UBA paragraph base direction (`P2`/`P3`) from the first strong character,
 * falling back to `fallbackDir` when no strong directional character is present.
 */
export function resolveBidiBaseDirection(
  text: string,
  fallbackDir: 'ltr' | 'rtl' = 'ltr'
): 'ltr' | 'rtl' {
  for (const ch of text) {
    if (STRONG_RTL_RE.test(ch)) return 'rtl';
    if (STRONG_LTR_RE.test(ch)) return 'ltr';
  }
  return fallbackDir;
}

/**
 * Transiently wraps multi-group phone/account numbers in Unicode LRI..PDI isolates
 * solely for PDF visual layout computation (never persisted to storage).
 */
function prepareDisplayString(raw: string): string {
  SPACED_NUMBER_SEQUENCE_RE.lastIndex = 0;
  return raw.replace(SPACED_NUMBER_SEQUENCE_RE, `${LRI}$&${PDI}`);
}

/**
 * Splits a single logical line into visually ordered Left-to-Right runs using the full
 * Unicode Bidirectional Algorithm (`bidi-js`).
 * - Pure Arabic words are emitted as single word runs without spaces or punctuation so fontkit shapes glyphs cleanly without collapsing spaces or misplacing punctuation.
 * - RTL spaces are emitted as explicit spacer advances (`curX += widthOfString(' ')`).
 * - RTL punctuation/brackets are mirrored once via UBA `getMirroredCharacter` and isolated from Arabic runs so PDFKit never double-mirrors them.
 */
export function getBidiVisualRuns(
  line: string,
  baseDir: 'auto' | 'ltr' | 'rtl' = 'auto'
): BidiVisualRun[] {
  if (!line) return [];
  const prepared = prepareDisplayString(line);
  const resolvedBase =
    baseDir === 'auto' ? resolveBidiBaseDirection(line, 'ltr') : baseDir;
  const emb = bidi.getEmbeddingLevels(prepared, resolvedBase);
  const indices = bidi.getReorderedIndices(prepared, emb);

  type DraftKind = 'arabic' | 'ltr';
  interface DraftRun {
    kind: DraftKind;
    lvl: number;
    isRtl: boolean;
    charsLogical: string[];
    charsVisual: string[];
    lastIdx: number;
    hasArabicLetters: boolean;
    isSpace: boolean;
  }

  const drafts: DraftRun[] = [];
  let cur: DraftRun | null = null;

  for (const idx of indices) {
    const ch = prepared[idx];
    if (ch === LRI || ch === PDI) {
      cur = null;
      continue;
    }

    const lvl = emb.levels[idx];
    const isRtl = lvl % 2 === 1;

    if (isRtl && (ch === ' ' || ch === '\u00A0' || ch === '\t')) {
      cur = null;
      drafts.push({
        kind: 'ltr',
        lvl,
        isRtl: true,
        charsLogical: [' '],
        charsVisual: [' '],
        lastIdx: idx,
        hasArabicLetters: false,
        isSpace: true,
      });
      continue;
    }

    if (isRtl) {
      if (ARABIC_WORD_CHAR_RE.test(ch)) {
        const canMerge =
          cur !== null &&
          cur.kind === 'arabic' &&
          cur.lvl === lvl &&
          idx === cur.lastIdx - 1;
        if (canMerge && cur) {
          cur.charsLogical.push(ch);
          cur.charsVisual.push(ch);
          cur.lastIdx = idx;
        } else {
          cur = {
            kind: 'arabic',
            lvl,
            isRtl: true,
            charsLogical: [ch],
            charsVisual: [ch],
            lastIdx: idx,
            hasArabicLetters: true,
            isSpace: false,
          };
          drafts.push(cur);
        }
      } else {
        // Non-Arabic RTL token (mirrored punctuation, symbol, etc.) kept isolated so fontkit never double-mirrors it
        const mirrored = bidi.getMirroredCharacter(ch) || ch;
        cur = null;
        drafts.push({
          kind: 'ltr',
          lvl,
          isRtl: true,
          charsLogical: [mirrored],
          charsVisual: [mirrored],
          lastIdx: idx,
          hasArabicLetters: false,
          isSpace: false,
        });
      }
      continue;
    }

    // LTR run (`lvl` even): keep adjacent non-RTL characters together cleanly
    const canMergeLtr =
      cur !== null &&
      cur.kind === 'ltr' &&
      cur.lvl === lvl &&
      !cur.isSpace &&
      idx === cur.lastIdx + 1;

    if (canMergeLtr && cur) {
      cur.charsLogical.push(ch);
      cur.charsVisual.push(ch);
      cur.lastIdx = idx;
    } else {
      cur = {
        kind: 'ltr',
        lvl,
        isRtl: false,
        charsLogical: [ch],
        charsVisual: [ch],
        lastIdx: idx,
        hasArabicLetters: false,
        isSpace: false,
      };
      drafts.push(cur);
    }
  }

  return drafts.map((d) => {
    if (d.isSpace) {
      return {
        drawText: ' ',
        isRtl: d.isRtl,
        hasArabicLetters: false,
        isSpace: true,
      };
    }
    if (d.kind === 'arabic' && d.isRtl) {
      // Visual indices iterate left-to-right; reversing gives logical word order for fontkit shaping
      const logicalWord = [...d.charsLogical].reverse().join('');
      return {
        drawText: logicalWord,
        isRtl: true,
        hasArabicLetters: true,
        isSpace: false,
      };
    }
    return {
      drawText: d.charsVisual.join(''),
      isRtl: d.isRtl,
      hasArabicLetters: false,
      isSpace: false,
    };
  });
}

export function measureBidiLineWidth(
  doc: PDFKit.PDFDocument,
  line: string,
  baseDir: 'auto' | 'ltr' | 'rtl' = 'auto'
): number {
  const runs = getBidiVisualRuns(line, baseDir);
  let total = 0;
  for (const run of runs) {
    total += doc.widthOfString(run.drawText);
  }
  return total;
}

export function drawBidiSingleLine(
  doc: PDFKit.PDFDocument,
  line: string,
  anchorX: number,
  y: number,
  align: 'left' | 'right' | 'center',
  baseDir: 'auto' | 'ltr' | 'rtl' = 'auto'
): void {
  const runs = getBidiVisualRuns(line, baseDir);
  if (runs.length === 0) return;

  const widths = runs.map((r) => doc.widthOfString(r.drawText));
  const totalWidth = widths.reduce((sum, w) => sum + w, 0);

  let curX = anchorX;
  if (align === 'right') {
    curX = anchorX - totalWidth;
  } else if (align === 'center') {
    curX = anchorX - totalWidth / 2;
  }

  for (let i = 0; i < runs.length; i += 1) {
    const run = runs[i];
    if (!run.isSpace && run.drawText.length > 0) {
      doc.text(run.drawText, curX, y, { lineBreak: false });
    }
    curX += widths[i];
  }
}

export function fitBidiSingleLine(
  doc: PDFKit.PDFDocument,
  text: string,
  fontSize: number,
  maxWidth: number,
  minFontSize = 7.8,
  baseDir: 'auto' | 'ltr' | 'rtl' = 'auto'
): { text: string; size: number } {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return { text: '', size: fontSize };

  let size = fontSize;
  doc.fontSize(size);
  while (size > minFontSize && measureBidiLineWidth(doc, clean, baseDir) > maxWidth) {
    size -= 0.3;
    doc.fontSize(size);
  }
  if (measureBidiLineWidth(doc, clean, baseDir) <= maxWidth) {
    return { text: clean, size };
  }
  let truncated = clean;
  while (
    truncated.length > 3 &&
    measureBidiLineWidth(doc, `${truncated}...`, baseDir) > maxWidth
  ) {
    truncated = truncated.slice(0, -1);
  }
  return { text: `${truncated}...`, size };
}

function tokenizeWrapUnits(clean: string): string[] {
  const rawWords = clean.split(' ').filter(Boolean);
  const units: string[] = [];
  let i = 0;
  while (i < rawWords.length) {
    const word = rawWords[i];
    if (word.startsWith('(') && !word.includes(')')) {
      let j = i + 1;
      let totalLen = word.length;
      let foundClose = false;
      while (j < rawWords.length && totalLen <= 45) {
        totalLen += 1 + rawWords[j].length;
        if (rawWords[j].includes(')')) {
          foundClose = true;
          break;
        }
        j += 1;
      }
      if (foundClose) {
        units.push(rawWords.slice(i, j + 1).join(' '));
        i = j + 1;
        continue;
      }
    }
    units.push(word);
    i += 1;
  }
  return units;
}

export function wrapBidiLines(
  doc: PDFKit.PDFDocument,
  text: string,
  firstLineMaxW: number,
  otherLinesMaxW = firstLineMaxW,
  baseDir: 'auto' | 'ltr' | 'rtl' = 'auto'
): string[] {
  const paragraphs = text.split(/\r?\n/);
  const lines: string[] = [];

  for (const para of paragraphs) {
    const clean = para.replace(/\s+/g, ' ').trim();
    if (!clean) continue;
    const paraBaseDir =
      baseDir === 'auto' ? resolveBidiBaseDirection(clean, 'ltr') : baseDir;
    const units = tokenizeWrapUnits(clean);
    let current = '';

    for (const unit of units) {
      const limit = lines.length === 0 ? firstLineMaxW : otherLinesMaxW;
      if (unit.includes(' ') && measureBidiLineWidth(doc, unit, paraBaseDir) > limit) {
        // Oversized parenthetical: fall back to word-by-word wrapping
        for (const subWord of unit.split(' ').filter(Boolean)) {
          const subLimit = lines.length === 0 ? firstLineMaxW : otherLinesMaxW;
          const subCandidate = current ? `${current} ${subWord}` : subWord;
          if (!current || measureBidiLineWidth(doc, subCandidate, paraBaseDir) <= subLimit) {
            current = subCandidate;
          } else {
            lines.push(current);
            current = subWord;
          }
        }
        continue;
      }

      const candidate = current ? `${current} ${unit}` : unit;
      if (!current || measureBidiLineWidth(doc, candidate, paraBaseDir) <= limit) {
        current = candidate;
      } else {
        lines.push(current);
        current = unit;
      }
    }
    if (current) lines.push(current);
  }

  return lines;
}
