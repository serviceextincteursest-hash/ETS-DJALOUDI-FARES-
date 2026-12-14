import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import PDFDocument from 'pdfkit';
import {
  formatCentimesFr,
  formatTvaRateDisplay,
  type FinancialPaperCategory,
  type FinancialPaperDocumentKind,
  type InvoiceLineItem,
  type InvoiceTaxMode,
} from '../src/lib/invoiceMath.ts';
import {
  containsArabicText,
  drawBidiSingleLine,
  fitBidiSingleLine,
  resolveBidiBaseDirection,
  wrapBidiLines,
} from './bidiText.ts';

const execFileAsync = promisify(execFile);

export interface InvoicePdfInput {
  documentKind?: FinancialPaperDocumentKind;
  invoiceNumber: string;
  invoiceDateDmy: string;
  hasDate?: boolean;
  operationType: FinancialPaperCategory;
  companyName: string;
  companyAddress: string;
  companyWilaya?: string;
  items: InvoiceLineItem[];
  taxMode: InvoiceTaxMode;
  tvaRate: number;
  montantHtCentimes: number;
  tvaCentimes: number;
  totalTtcCentimes: number;
  amountWordsFr: string;
  stampSignaturePng?: Buffer | null;
}

const FONTS = {
  sansBold: 'InvoiceSansBold',
  sansRegular: 'InvoiceSansRegular',
  sansItalic: 'InvoiceSansItalic',
  sansBoldItalic: 'InvoiceSansBoldItalic',
  serifBoldItalic: 'InvoiceSerifBoldItalic',
  arRegular: 'InvoiceArRegular',
  arBold: 'InvoiceArBold',
} as const;

let cachedInvoiceFonts: {
  sansBold: Buffer;
  sansRegular: Buffer;
  sansItalic: Buffer;
  sansBoldItalic: Buffer;
  serifBoldItalic: Buffer;
  arRegular: Buffer;
  arBold: Buffer;
} | null = null;

function resolveFontFile(candidates: string[]): string {
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  throw new Error(`INVOICE_FONT_MISSING: ${candidates.join(', ')}`);
}

function getInvoiceFonts() {
  if (cachedInvoiceFonts) return cachedInvoiceFonts;
  const localDir = path.join(process.cwd(), 'server', 'fonts');
  const libDir = '/usr/share/fonts/truetype/liberation';

  cachedInvoiceFonts = {
    sansBold: fs.readFileSync(
      resolveFontFile([path.join(localDir, 'LiberationSans-Bold.ttf'), path.join(libDir, 'LiberationSans-Bold.ttf')])
    ),
    sansRegular: fs.readFileSync(
      resolveFontFile([path.join(localDir, 'LiberationSans-Regular.ttf'), path.join(libDir, 'LiberationSans-Regular.ttf')])
    ),
    sansItalic: fs.readFileSync(
      resolveFontFile([path.join(localDir, 'LiberationSans-Italic.ttf'), path.join(libDir, 'LiberationSans-Italic.ttf')])
    ),
    sansBoldItalic: fs.readFileSync(
      resolveFontFile([path.join(localDir, 'LiberationSans-BoldItalic.ttf'), path.join(libDir, 'LiberationSans-BoldItalic.ttf')])
    ),
    serifBoldItalic: fs.readFileSync(
      resolveFontFile([path.join(localDir, 'LiberationSerif-BoldItalic.ttf'), path.join(libDir, 'LiberationSerif-BoldItalic.ttf')])
    ),
    arRegular: fs.readFileSync(
      resolveFontFile([path.join(localDir, 'IBMPlexSansArabic-Regular.ttf')])
    ),
    arBold: fs.readFileSync(
      resolveFontFile([path.join(localDir, 'IBMPlexSansArabic-Bold.ttf')])
    ),
  };

  return cachedInvoiceFonts;
}

const PAGE_WIDTH_PT = 595.2756;
const PAGE_HEIGHT_PT = 841.8898;
const CONTENT_UP_SHIFT_PT = 30;
const INK_BLACK = '#000000';
const ROWS_PER_PAGE = 12;
const PNG_MAGIC_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function parsePngDimensions(buf: Buffer | null | undefined): { width: number; height: number } | null {
  if (!buf || buf.length < 24) return null;
  if (!buf.subarray(0, 8).equals(PNG_MAGIC_BYTES)) return null;
  if (buf.subarray(12, 16).toString('ascii') !== 'IHDR') return null;
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 16 || height < 16) {
    return null;
  }
  return { width, height };
}

function toTopY(yPdf: number): number {
  return PAGE_HEIGHT_PT - CONTENT_UP_SHIFT_PT - yPdf;
}

/**
 * Draws single-line text so its typographic baseline sits at exact PDF coordinate `yPdf`.
 */
function drawBaselineText(
  doc: PDFKit.PDFDocument,
  text: string,
  x: number,
  yPdf: number,
  fontSize: number
): void {
  const internalDoc = doc as unknown as { _font?: { ascender?: number } };
  const ascenderUnits = internalDoc._font?.ascender ?? 728;
  const ascentPt = (ascenderUnits / 1000) * fontSize;
  const topY = toTopY(yPdf) - ascentPt;
  doc.fontSize(fontSize).text(text, x, topY, { lineBreak: false });
}

function drawBidiBaselineText(
  doc: PDFKit.PDFDocument,
  text: string,
  leftX: number,
  rightX: number,
  yPdf: number,
  fontSize: number,
  fallbackDir: 'ltr' | 'rtl' = 'ltr',
  forcedDir?: 'ltr' | 'rtl'
): void {
  if (!containsArabicText(text) && forcedDir !== 'rtl') {
    drawBaselineText(doc, text, leftX, yPdf, fontSize);
    return;
  }
  const internalDoc = doc as unknown as { _font?: { ascender?: number } };
  const ascenderUnits = internalDoc._font?.ascender ?? 728;
  const ascentPt = (ascenderUnits / 1000) * fontSize;
  const topY = toTopY(yPdf) - ascentPt;
  const baseDir = forcedDir ?? resolveBidiBaseDirection(text, fallbackDir);
  doc.fontSize(fontSize);
  drawBidiSingleLine(
    doc,
    text,
    baseDir === 'rtl' ? rightX : leftX,
    topY,
    baseDir === 'rtl' ? 'right' : 'left',
    baseDir
  );
}

function drawCenteredInSpan(
  doc: PDFKit.PDFDocument,
  text: string,
  leftX: number,
  rightX: number,
  yPdf: number,
  fontSize: number
): void {
  doc.fontSize(fontSize);
  let activeSize = fontSize;
  const maxWidth = Math.max(20, rightX - leftX - 4);
  while (activeSize > 8 && doc.widthOfString(text) > maxWidth) {
    activeSize -= 0.4;
    doc.fontSize(activeSize);
  }
  const width = doc.widthOfString(text);
  const startX = leftX + (rightX - leftX - width) / 2;
  drawBaselineText(doc, text, startX, yPdf, activeSize);
}

function drawRightAlignedInSpan(
  doc: PDFKit.PDFDocument,
  text: string,
  leftX: number,
  rightX: number,
  yPdf: number,
  fontSize: number,
  rightPadding = 5.5
): void {
  doc.fontSize(fontSize);
  let activeSize = fontSize;
  const maxWidth = Math.max(20, rightX - leftX - rightPadding - 4);
  while (activeSize > 7.5 && doc.widthOfString(text) > maxWidth) {
    activeSize -= 0.4;
    doc.fontSize(activeSize);
  }
  const width = doc.widthOfString(text);
  drawBaselineText(doc, text, rightX - rightPadding - width, yPdf, activeSize);
}

function fitTextSingleLine(
  doc: PDFKit.PDFDocument,
  text: string,
  fontSize: number,
  maxWidth: number,
  minFontSize = 7.8
): { text: string; size: number } {
  const clean = text.replace(/\s+/g, ' ').trim();
  let size = fontSize;
  doc.fontSize(size);
  while (size > minFontSize && doc.widthOfString(clean) > maxWidth) {
    size -= 0.3;
    doc.fontSize(size);
  }
  if (doc.widthOfString(clean) <= maxWidth) {
    return { text: clean, size };
  }
  let truncated = clean;
  while (truncated.length > 3 && doc.widthOfString(`${truncated}...`) > maxWidth) {
    truncated = truncated.slice(0, -1);
  }
  return { text: `${truncated}...`, size };
}

function wrapWordsTwoTier(
  doc: PDFKit.PDFDocument,
  text: string,
  fontSize: number,
  firstLineMaxW: number,
  otherLinesMaxW: number
): string[] {
  const words = text.replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  if (words.length === 0) return [];
  doc.fontSize(fontSize);
  const lines: string[] = [];
  let current = '';

  for (const w of words) {
    const limit = lines.length === 0 ? firstLineMaxW : otherLinesMaxW;
    const candidate = current ? `${current} ${w}` : w;
    if (!current || doc.widthOfString(candidate) <= limit) {
      current = candidate;
    } else {
      lines.push(current);
      current = w;
    }
  }
  if (current) lines.push(current);
  return lines;
}

function drawTemplatePageHeaderAndCustomer(
  doc: PDFKit.PDFDocument,
  input: InvoicePdfInput,
  pageIndex: number,
  totalPages: number
): void {
  doc.fillColor(INK_BLACK).strokeColor(INK_BLACK);

  // Main company header title centered on full A4 width + symmetric wing rules equidistant from paper edges
  const headerTitleText = 'ETS  DJALOUDI  FARES';
  const headerTitleSize = 23.693;
  doc.font(FONTS.sansBold).fontSize(headerTitleSize);
  const headerTitleWidth = doc.widthOfString(headerTitleText);
  const headerTitleLeftX = (PAGE_WIDTH_PT - headerTitleWidth) / 2;
  const headerTitleRightX = headerTitleLeftX + headerTitleWidth;
  drawBaselineText(doc, headerTitleText, headerTitleLeftX, 742.73, headerTitleSize);

  const headerEdgeMargin = 28.776;
  const headerTitleRuleGap = 10;
  doc
    .lineWidth(1.3826)
    .lineCap('butt')
    .lineJoin('round')
    .moveTo(headerEdgeMargin, toTopY(734.7))
    .lineTo(headerTitleLeftX - headerTitleRuleGap, toTopY(734.7))
    .stroke()
    .moveTo(headerTitleRightX + headerTitleRuleGap, toTopY(734.7))
    .lineTo(PAGE_WIDTH_PT - headerEdgeMargin, toTopY(734.7))
    .stroke();

  // Left subtitle
  doc.font(FONTS.sansRegular);
  drawBaselineText(doc, "Matériels d'équipement et vêtement", 29.56, 710.214, 14.198);
  drawBaselineText(doc, 'de Protection et de Sécurite', 29.56, 688.313, 14.198);

  const isProforma = input.documentKind === 'proforma';

  // Right Date ("Date Le ;DD/MM/YYYY") — printed when created with a date, omitted when without date
  const trimmedDateDmy = (input.invoiceDateDmy || '').trim();
  if (input.hasDate !== false && trimmedDateDmy.length > 0) {
    doc.font(FONTS.sansItalic);
    drawBaselineText(doc, `Date Le ;${trimmedDateDmy}`, 405.236, 711.356, 11.107);
  }

  // 6 Company legal/bank metadata lines
  const legalLines = [
    'Cité 312 logements, Bt A N° 04 El-Khroub- Constantine',
    'RC : 01A0330755  NF : 197525011334044',
    'N° Art :25061560065',
    'NCB : 00 100 835 0 300 101 036-24 BNA Khroub',
    'CCP: CC 80195 99 CLE 62',
    'Nis : 1 975 2501 13340 44',
  ];
  let legalY = 664.173;
  for (const line of legalLines) {
    drawBaselineText(doc, line, 29.56, legalY, 8.711);
    legalY -= 14.802;
  }

  // Right column: FACTURE PROFORMA or Facture Nº: X/YYYY & Tél + bottom horizontal border
  doc.font(FONTS.serifBoldItalic);
  const factureHeader = isProforma
    ? 'FACTURE PROFORMA'
    : `Facture Nº: ${input.invoiceNumber}`;
  drawCenteredInSpan(doc, factureHeader, 283.034, 506.613, 639.181, 17.4);

  doc.font(FONTS.sansItalic);
  drawBaselineText(doc, 'Tél : 07 71 63 39 02', 338.794, 603.687, 12.608);

  doc
    .lineWidth(1.3826)
    .moveTo(283.034, toTopY(585.839))
    .lineTo(506.613, toTopY(585.839))
    .stroke();

  // DOIT label + rounded customer rectangle
  doc.font(FONTS.sansRegular);
  drawBaselineText(doc, 'DOIT', 142.648, 570.433, 11.107);

  doc
    .roundedRect(28.776, toTopY(569.111), 246.465, 52.11, 8)
    .lineWidth(1.3826)
    .strokeColor(INK_BLACK)
    .stroke();

  const wilayaText = (input.companyWilaya || '').trim();
  const doitLeftX = 47.34;
  const doitMaxW = 218;
  const doitRightX = doitLeftX + doitMaxW;

  const drawDoitSingleLine = (
    rawText: string,
    yPdf: number,
    fontSize: number,
    minFontSize: number,
    bold: boolean
  ) => {
    const val = rawText || '-';
    const hasAr = containsArabicText(val);
    doc.font(hasAr ? (bold ? FONTS.arBold : FONTS.arRegular) : bold ? FONTS.sansBold : FONTS.sansRegular);
    const fitted = hasAr
      ? fitBidiSingleLine(doc, val, fontSize, doitMaxW, minFontSize, 'auto')
      : fitTextSingleLine(doc, val, fontSize, doitMaxW, minFontSize);
    drawBidiBaselineText(doc, fitted.text, doitLeftX, doitRightX, yPdf, fitted.size, 'ltr');
  };

  if (wilayaText.length > 0) {
    drawDoitSingleLine(input.companyName || '-', 549.606, 10.301, 7.8, false);
    drawDoitSingleLine(input.companyAddress || '-', 538.096, 10.301, 7.6, false);
    drawDoitSingleLine(
      containsArabicText(wilayaText) ? wilayaText : wilayaText.toUpperCase(),
      526.586,
      10.301,
      8.0,
      false
    );
  } else {
    // Standalone Financial Paper mode: Name on top + Full Address directly underneath
    drawDoitSingleLine(input.companyName || '-', 550.2, 10.6, 7.8, true);

    const addressClean = (input.companyAddress || '-').replace(/\s+/g, ' ').trim() || '-';
    const addrHasAr = containsArabicText(addressClean);
    const addrBaseDir = addrHasAr ? resolveBidiBaseDirection(addressClean, 'ltr') : 'ltr';
    doc.font(addrHasAr ? FONTS.arRegular : FONTS.sansRegular);
    doc.fontSize(9.8);
    const addrLines = addrHasAr
      ? wrapBidiLines(doc, addressClean, doitMaxW, doitMaxW, addrBaseDir)
      : wrapWordsTwoTier(doc, addressClean, 9.8, doitMaxW, doitMaxW);
    if (addrLines.length <= 1) {
      drawDoitSingleLine(addressClean, 534.8, 9.8, 7.4, false);
    } else {
      drawBidiBaselineText(doc, addrLines[0], doitLeftX, doitRightX, 537.4, 9.6, 'ltr', addrBaseDir);
      const restAddr = addrLines.slice(1).join(' ');
      const fittedRest = addrHasAr
        ? fitBidiSingleLine(doc, restAddr, 9.6, doitMaxW, 7.4, addrBaseDir)
        : fitTextSingleLine(doc, restAddr, 9.6, doitMaxW, 7.4);
      drawBidiBaselineText(doc, fittedRest.text, doitLeftX, doitRightX, 524.8, fittedRest.size, 'ltr', addrBaseDir);
    }
  }
  doc.font(FONTS.sansRegular);

  if (totalPages > 1) {
    doc.font(FONTS.sansItalic);
    drawBaselineText(doc, `Page ${pageIndex + 1} / ${totalPages}`, 445, 782, 8.5);
  }
}

const ORIG_TABLE_BOTTOM_PDF = 197.376;

function computeTableBottomPdf(
  itemCount: number,
  operationType: FinancialPaperCategory
): number {
  const firstRowY = operationType === 'other' ? 464.5 : 449.305;
  if (itemCount <= 0) {
    return firstRowY - 16;
  }
  const lastRowYPdf = firstRowY - (itemCount - 1) * 18.945;
  return lastRowYPdf - 14;
}

function drawItemsTableFrameAndRows(
  doc: PDFKit.PDFDocument,
  pageItems: InvoiceLineItem[],
  operationType: FinancialPaperCategory,
  isFinalPage: boolean
): number {
  doc.fillColor(INK_BLACK).strokeColor(INK_BLACK).lineWidth(1.3826).lineCap('butt').lineJoin('round');

  const tableBottomPdf = computeTableBottomPdf(pageItems.length, operationType);
  const shiftY = tableBottomPdf - ORIG_TABLE_BOTTOM_PDF;
  const colBottomPdf = tableBottomPdf - 0.694;
  const extBottomPdf = isFinalPage ? 125.604 + shiftY : colBottomPdf;

  // Top, Header divider, and dynamic Table Closing horizontal lines
  doc.moveTo(28.059, toTopY(508.2)).lineTo(507.307, toTopY(508.2)).stroke();
  doc.moveTo(28.059, toTopY(481.552)).lineTo(507.307, toTopY(481.552)).stroke();
  doc.moveTo(28.059, toTopY(tableBottomPdf)).lineTo(507.307, toTopY(tableBottomPdf)).stroke();

  // Vertical table borders (close cleanly at colBottomPdf / extBottomPdf)
  doc.moveTo(28.754, toTopY(508.895)).lineTo(28.754, toTopY(colBottomPdf)).stroke();
  doc.moveTo(63.822, toTopY(508.895)).lineTo(63.822, toTopY(colBottomPdf)).stroke();
  doc.moveTo(283.034, toTopY(508.895)).lineTo(283.034, toTopY(extBottomPdf)).stroke();
  doc.moveTo(335.637, toTopY(508.895)).lineTo(335.637, toTopY(colBottomPdf)).stroke();
  doc.moveTo(410.163, toTopY(508.895)).lineTo(410.163, toTopY(extBottomPdf)).stroke();
  doc.moveTo(506.613, toTopY(508.895)).lineTo(506.613, toTopY(extBottomPdf)).stroke();

  // Table Headers (yPdf = 490.756)
  doc.font(FONTS.sansBoldItalic);
  drawCenteredInSpan(doc, 'Ref', 28.754, 63.822, 490.756, 11.801);
  drawCenteredInSpan(doc, 'Designation', 63.822, 283.034, 490.756, 11.801);
  drawCenteredInSpan(doc, 'Qté', 283.034, 335.637, 490.756, 11.801);
  drawCenteredInSpan(doc, 'PU HT', 335.637, 410.163, 490.756, 11.801);
  drawCenteredInSpan(doc, 'Montant HT', 410.163, 506.613, 490.756, 11.801);

  // Category header: "Recharge" for maintenance, "Extincteurs" for sale; omitted for manual "other"
  if (operationType !== 'other') {
    const categoryLabel = operationType === 'maintenance' ? 'Recharge' : 'Extincteurs';
    doc.font(FONTS.sansBoldItalic).fontSize(11.107);
    const categoryUnderlineW = doc.widthOfString(categoryLabel);
    drawBaselineText(doc, categoryLabel, 64.628, 468.25, 11.107);
    doc
      .lineWidth(0.605)
      .moveTo(64.628, toTopY(468.25 - 1.299))
      .lineTo(64.628 + categoryUnderlineW, toTopY(468.25 - 1.299))
      .stroke();
  }

  // Line items
  const firstRowY = operationType === 'other' ? 464.5 : 449.305;
  doc.font(FONTS.sansRegular);
  pageItems.forEach((item, idx) => {
    const rowYPdf = firstRowY - idx * 18.945;

    // Ref
    drawCenteredInSpan(doc, String(item.refNum), 28.754, 63.822, rowYPdf, 11.107);

    // Designation
    const itemHasAr = containsArabicText(item.typeName);
    if (itemHasAr) {
      doc.font(FONTS.arRegular);
      const fittedType = fitBidiSingleLine(doc, item.typeName, 11.107, 212, 8.0, 'auto');
      drawBidiBaselineText(doc, fittedType.text, 66.5, 66.5 + 212, rowYPdf, fittedType.size, 'ltr');
      doc.font(FONTS.sansRegular);
    } else {
      const fittedType = fitTextSingleLine(doc, item.typeName, 11.107, 212, 8.0);
      drawBaselineText(doc, fittedType.text, 66.5, rowYPdf, fittedType.size);
    }

    // Qté
    drawCenteredInSpan(doc, String(item.quantity), 283.034, 335.637, rowYPdf, 11.107);

    // PU HT
    drawRightAlignedInSpan(
      doc,
      formatCentimesFr(item.unitPriceCentimes),
      335.637,
      410.163,
      rowYPdf,
      11.107,
      5.5
    );

    // Montant HT
    drawRightAlignedInSpan(
      doc,
      formatCentimesFr(item.lineTotalCentimes),
      410.163,
      506.613,
      rowYPdf,
      11.107,
      6.0
    );
  });

  return tableBottomPdf;
}

function drawFooterTotalsAndSignature(
  doc: PDFKit.PDFDocument,
  input: InvoicePdfInput,
  tableBottomPdf: number
): void {
  doc.fillColor(INK_BLACK).strokeColor(INK_BLACK).lineCap('butt').lineJoin('round');

  const shiftY = tableBottomPdf - ORIG_TABLE_BOTTOM_PDF;

  // Totals horizontal box lines
  doc
    .lineWidth(1.3826)
    .moveTo(282.34, toTopY(173.683 + shiftY))
    .lineTo(507.307, toTopY(173.683 + shiftY))
    .stroke()
    .moveTo(282.34, toTopY(149.991 + shiftY))
    .lineTo(507.307, toTopY(149.991 + shiftY))
    .stroke()
    .moveTo(282.34, toTopY(126.298 + shiftY))
    .lineTo(507.307, toTopY(126.298 + shiftY))
    .stroke();

  // Row 1: Montant HT
  doc.font(FONTS.sansBoldItalic);
  drawBaselineText(doc, 'Montant HT', 285.5, 181.7 + shiftY, 11.107);
  doc.font(FONTS.sansBold);
  drawRightAlignedInSpan(
    doc,
    formatCentimesFr(input.montantHtCentimes),
    410.163,
    506.613,
    181.7 + shiftY,
    11.107,
    6.0
  );

  // Row 2: TVA (with rate or diagonal slash in HT-only mode)
  doc.font(FONTS.sansBoldItalic);
  if (input.taxMode === 'ht') {
    drawBaselineText(doc, 'TVA', 285.5, 156.866 + shiftY, 14.198);
    // Keep TVA box intact and place slanted diagonal line (/) inside the TVA value cell
    doc
      .lineWidth(1.6)
      .moveTo(428, toTopY(153.2 + shiftY))
      .lineTo(489, toTopY(170.5 + shiftY))
      .stroke();
  } else {
    drawBaselineText(
      doc,
      `TVA ${formatTvaRateDisplay(input.tvaRate)} %`,
      285.5,
      156.866 + shiftY,
      14.198
    );
    doc.font(FONTS.sansBold);
    drawRightAlignedInSpan(
      doc,
      formatCentimesFr(input.tvaCentimes),
      410.163,
      506.613,
      156.866 + shiftY,
      14.198,
      6.0
    );
  }

  // Row 3: TOTAL TTC
  doc.font(FONTS.sansBold);
  drawBaselineText(doc, 'TOTAL TTC', 285.5, 133.173 + shiftY, 14.198);
  drawRightAlignedInSpan(
    doc,
    formatCentimesFr(input.totalTtcCentimes),
    410.163,
    506.613,
    133.173 + shiftY,
    14.198,
    6.0
  );

  // Bottom Statement + Amount in French Words
  const isProforma = input.documentKind === 'proforma';
  const statementText = isProforma
    ? 'La présente facture proforma est arrêtée à la somme de :'
    : 'La présente facture est arrêtée à la somme de :';
  doc.font(FONTS.sansRegular).fontSize(11.107);
  const statementWidth = doc.widthOfString(statementText);
  drawBaselineText(doc, statementText, 29.56, 103.77 + shiftY, 11.107);
  doc
    .lineWidth(0.605)
    .moveTo(29.56, toTopY(103.77 + shiftY - 1.299))
    .lineTo(29.56 + statementWidth, toTopY(103.77 + shiftY - 1.299))
    .stroke();

  doc.font(FONTS.sansBold);
  const wordsFontSize = 11.107;
  const wrappedLines = wrapWordsTwoTier(doc, input.amountWordsFr, wordsFontSize, 476, 305);
  let wordY = 90.065 + shiftY;
  for (let i = 0; i < Math.min(wrappedLines.length, 2); i += 1) {
    drawBaselineText(doc, wrappedLines[i], 29.56, wordY, wordsFontSize);
    wordY -= 13.5;
  }

  // Fixed Signature Label ("Cachet et Signature" kept directly underneath totals block)
  const labelLeftX = 345.781;
  const labelWidth = 98.107;
  const labelBaselineYPdf = 76.36 + shiftY;
  const underlineYPdf = labelBaselineYPdf - 1.299;
  const underlineTopY = toTopY(underlineYPdf);

  doc.font(FONTS.sansItalic);
  drawBaselineText(doc, 'Cachet et Signature', labelLeftX, labelBaselineYPdf, 11.107);
  doc
    .lineWidth(0.605)
    .moveTo(labelLeftX, underlineTopY)
    .lineTo(labelLeftX + labelWidth, underlineTopY)
    .stroke();

  // Combined Stamp & Signature PNG placed strictly below the "Cachet et Signature" underline
  const stampDims = parsePngDimensions(input.stampSignaturePng);
  if (input.stampSignaturePng && stampDims) {
    const gapBelowUnderline = 7;
    const bottomPageMargin = 18;
    const stampTopY = underlineTopY + gapBelowUnderline;
    const availableHeight = Math.max(44, PAGE_HEIGHT_PT - bottomPageMargin - stampTopY);
    const maxBoxW = 182;
    const maxBoxH = Math.min(82, availableHeight);

    const scale = Math.min(maxBoxW / stampDims.width, maxBoxH / stampDims.height);
    const drawW = stampDims.width * scale;
    const drawH = stampDims.height * scale;
    const centerX = labelLeftX + labelWidth / 2;
    const drawX = Math.max(296, Math.min(506 - drawW, centerX - drawW / 2));

    try {
      doc.image(input.stampSignaturePng, drawX, stampTopY, {
        width: drawW,
        height: drawH,
      });
    } catch {
      // Non-fatal fallback: keep invoice generation resilient if image stream cannot be decoded
    }
  }
}

export function buildInvoiceDisplayFilename(invoiceNumber: string, companyName: string): string {
  const cleanNum = invoiceNumber.replace(/[\/\\:*?"<>|\r\n\t]/g, '-').trim();
  const cleanCompany = companyName
    .replace(/[\r\n\t\x00-\x1f/\\*?"<>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 70);
  return `Facture_${cleanNum}_${cleanCompany || 'Client'}.pdf`;
}

export function buildFinancialPaperDisplayFilename(
  documentKind: FinancialPaperDocumentKind,
  invoiceNumber: string,
  companyName: string
): string {
  const cleanCompany = companyName
    .replace(/[\r\n\t\x00-\x1f/\\*?"<>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 70);
  if (documentKind === 'proforma') {
    return `Facture_Proforma_${cleanCompany || 'Client'}.pdf`;
  }
  return buildInvoiceDisplayFilename(invoiceNumber, companyName);
}

export async function generateInvoicePdf(input: InvoicePdfInput): Promise<Buffer> {
  const fonts = getInvoiceFonts();
  const isProforma = input.documentKind === 'proforma';
  const docTitle = isProforma
    ? `Facture Proforma - ${input.companyName}`
    : `Facture Nº: ${input.invoiceNumber} - ${input.companyName}`;

  return await new Promise<Buffer>((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margin: 0,
      autoFirstPage: false,
      compress: true,
      info: {
        Title: docTitle,
        Author: 'ETS DJALOUDI FARES — SERVICE EXTINCTEURS EST',
        Subject: isProforma ? 'FACTURE PROFORMA' : `Facture Nº: ${input.invoiceNumber}`,
        Creator: 'SERVICE EXTINCTEURS EST',
      },
    });

    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('error', reject);
    doc.on('end', () => {
      const buffer = Buffer.concat(chunks);
      if (buffer.length < 512) {
        reject(new Error('INVOICE_PDF_EMPTY'));
        return;
      }
      resolve(buffer);
    });

    try {
      doc.registerFont(FONTS.sansBold, fonts.sansBold);
      doc.registerFont(FONTS.sansRegular, fonts.sansRegular);
      doc.registerFont(FONTS.sansItalic, fonts.sansItalic);
      doc.registerFont(FONTS.sansBoldItalic, fonts.sansBoldItalic);
      doc.registerFont(FONTS.serifBoldItalic, fonts.serifBoldItalic);
      doc.registerFont(FONTS.arRegular, fonts.arRegular);
      doc.registerFont(FONTS.arBold, fonts.arBold);

      const chunksOfItems: InvoiceLineItem[][] = [];
      for (let i = 0; i < input.items.length; i += ROWS_PER_PAGE) {
        chunksOfItems.push(input.items.slice(i, i + ROWS_PER_PAGE));
      }
      if (chunksOfItems.length === 0) {
        chunksOfItems.push([]);
      }

      const totalPages = chunksOfItems.length;

      chunksOfItems.forEach((pageItems, pageIndex) => {
        const isFinalPage = pageIndex === totalPages - 1;
        doc.addPage({ size: 'A4', margin: 0 });
        doc.rect(0, 0, doc.page.width, doc.page.height).fill('#FFFFFF');

        drawTemplatePageHeaderAndCustomer(doc, input, pageIndex, totalPages);
        const tableBottomPdf = drawItemsTableFrameAndRows(
          doc,
          pageItems,
          input.operationType,
          isFinalPage
        );
        if (isFinalPage) {
          drawFooterTotalsAndSignature(doc, input, tableBottomPdf);
        }
      });

      doc.end();
    } catch (err) {
      reject(err);
    }
  });
}

async function renderPdfBufferWithMupdf(pdfBuffer: Buffer): Promise<string[]> {
  const mupdf = await import('mupdf');
  const doc = mupdf.Document.openDocument(pdfBuffer, 'application/pdf');
  try {
    const count = doc.countPages();
    const out: string[] = [];
    const scale = 150 / 72;
    const matrix = mupdf.Matrix.scale(scale, scale);

    for (let i = 0; i < count; i += 1) {
      const page = doc.loadPage(i);
      try {
        const pixmap = page.toPixmap(matrix, mupdf.ColorSpace.DeviceRGB, false, true);
        try {
          const pngBytes = pixmap.asPNG();
          out.push(`data:image/png;base64,${Buffer.from(pngBytes).toString('base64')}`);
        } finally {
          pixmap.destroy();
        }
      } finally {
        page.destroy();
      }
    }

    return out;
  } finally {
    doc.destroy();
  }
}

async function renderPdfBufferWithGhostscript(pdfBuffer: Buffer): Promise<string[]> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'see-inv-preview-'));
  try {
    const pdfPath = path.join(tmpDir, 'preview.pdf');
    const outPattern = path.join(tmpDir, 'page-%03d.png');
    fs.writeFileSync(pdfPath, pdfBuffer);

    await execFileAsync(
      'gs',
      [
        '-q',
        '-dNOPAUSE',
        '-dBATCH',
        '-sDEVICE=png16m',
        '-r150',
        `-sOutputFile=${outPattern}`,
        '-f',
        pdfPath,
      ],
      { timeout: 15000 }
    );

    const pageFiles = fs
      .readdirSync(tmpDir)
      .filter((name) => /^page-\d+\.png$/i.test(name))
      .sort();

    return pageFiles.map((fileName) => {
      const bytes = fs.readFileSync(path.join(tmpDir, fileName));
      return `data:image/png;base64,${bytes.toString('base64')}`;
    });
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup error
    }
  }
}

/**
 * Renders the exact generated PDF buffer into PNG base64 data URLs using in-process MuPDF WASM
 * (falling back to Ghostscript if installed) so desktop, mobile, and container runtimes work without OS binaries.
 */
export async function renderPdfBufferToPngDataUrls(pdfBuffer: Buffer): Promise<string[]> {
  try {
    const pages = await renderPdfBufferWithMupdf(pdfBuffer);
    if (pages.length > 0) return pages;
  } catch (mupdfErr) {
    try {
      return await renderPdfBufferWithGhostscript(pdfBuffer);
    } catch (gsErr) {
      const mupdfMsg = mupdfErr instanceof Error ? mupdfErr.message : String(mupdfErr);
      const gsMsg = gsErr instanceof Error ? gsErr.message : String(gsErr);
      throw new Error(`PDF_PNG_RENDER_FAILED: mupdf=(${mupdfMsg}); gs=(${gsMsg})`);
    }
  }
  return await renderPdfBufferWithGhostscript(pdfBuffer);
}
