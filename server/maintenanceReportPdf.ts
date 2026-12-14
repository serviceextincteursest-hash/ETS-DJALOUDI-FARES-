import fs from 'node:fs';
import path from 'node:path';
import PDFDocument from 'pdfkit';
import {
  drawBidiSingleLine,
  measureBidiLineWidth,
  resolveBidiBaseDirection,
  wrapBidiLines,
} from './bidiText.ts';

export type ReplacedPartKey = 'cartridge' | 'hose' | 'nozzle' | 'horn';

export interface ReplacedPartItem {
  key: ReplacedPartKey;
  quantity: number;
}

export interface MaintenanceReportPdfInput {
  reportCode: string;
  orderSerialNumber: string;
  companyName: string;
  companyPhone: string;
  reportDateDmy: string;
  replacedParts: ReplacedPartItem[];
  unserviceableEnabled: boolean;
  unserviceableCount: number;
}

export const REPLACED_PART_CATALOG: ReadonlyArray<{
  key: ReplacedPartKey;
  labelAr: string;
  labelFr: string;
}> = [
  { key: 'cartridge', labelAr: 'خرطوشة', labelFr: 'Cartouche' },
  { key: 'hose', labelAr: 'الخرطوم', labelFr: 'Flexible / Tuyau' },
  { key: 'nozzle', labelAr: 'الفم', labelFr: 'Embout / Buse' },
  { key: 'horn', labelAr: 'البوق', labelFr: 'Tromblon / Diffuseur' },
];

const PART_LABEL_MAP = new Map<ReplacedPartKey, { labelAr: string; labelFr: string }>(
  REPLACED_PART_CATALOG.map((item) => [item.key, { labelAr: item.labelAr, labelFr: item.labelFr }])
);

const CONTACT = {
  brand: 'ETS DJALOUDI FARES',
  subBrand: 'service extincteurs est',
  subTag: 'safety dz',
  phones: ['+213 781 26 79 69', '+213 774 10 97 94'],
  email: 'service.extincteurs.est@gmail.com',
};

const ARABIC_RE = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]/;
const LTR_WORD_RE = /[A-Za-z0-9]/;

const FONTS = {
  arRegular: 'ArabicRegular',
  arBold: 'ArabicBold',
  monoMedium: 'MonoMedium',
  monoBold: 'MonoBold',
} as const;

let cachedAssets: {
  arRegular: Buffer;
  arBold: Buffer;
  monoMedium: Buffer;
  monoBold: Buffer;
  logoMark: Buffer | null;
} | null = null;

function resolveFirstExisting(candidates: string[]): string | null {
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

function getPdfAssets() {
  if (cachedAssets) return cachedAssets;
  const root = process.cwd();
  const fontsDir = path.join(root, 'server', 'fonts');

  const arRegularPath = resolveFirstExisting([
    path.join(fontsDir, 'IBMPlexSansArabic-Regular.ttf'),
  ]);
  const arBoldPath = resolveFirstExisting([
    path.join(fontsDir, 'IBMPlexSansArabic-Bold.ttf'),
  ]);
  const monoMediumPath = resolveFirstExisting([
    path.join(fontsDir, 'JetBrainsMono-Medium.ttf'),
    '/usr/share/fonts/truetype/jetbrains-mono/JetBrainsMono-Medium.ttf',
  ]);
  const monoBoldPath = resolveFirstExisting([
    path.join(fontsDir, 'JetBrainsMono-Bold.ttf'),
    '/usr/share/fonts/truetype/jetbrains-mono/JetBrainsMono-Bold.ttf',
  ]);

  if (!arRegularPath || !arBoldPath || !monoMediumPath || !monoBoldPath) {
    throw new Error('PDF_FONTS_NOT_AVAILABLE');
  }

  const logoMarkPath = resolveFirstExisting([
    path.join(root, 'public', 'logo-mark.png'),
    path.join(root, 'dist', 'logo-mark.png'),
  ]);

  cachedAssets = {
    arRegular: fs.readFileSync(arRegularPath),
    arBold: fs.readFileSync(arBoldPath),
    monoMedium: fs.readFileSync(monoMediumPath),
    monoBold: fs.readFileSync(monoBoldPath),
    logoMark: logoMarkPath ? fs.readFileSync(logoMarkPath) : null,
  };
  return cachedAssets;
}

export function buildReportDisplayFilename(companyName: string, companyPhone: string): string {
  const cleanName = companyName
    .replace(/[\r\n\t\x00-\x1f/\\*?"<>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 90);
  const cleanPhone = companyPhone
    .replace(/[\r\n\t\x00-\x1f/\\*?"<>|]/g, '')
    .trim()
    .slice(0, 32);
  return `تقرير: ${cleanName || 'مؤسسة'} - ${cleanPhone || 'بدون-رقم'}.pdf`;
}

function wrapLogicalLines(
  doc: PDFKit.PDFDocument,
  text: string,
  maxWidth: number,
  isRtl: boolean
): string[] {
  return wrapBidiLines(doc, text, maxWidth, maxWidth, isRtl ? 'auto' : 'ltr');
}

function drawRightAlignedText(
  doc: PDFKit.PDFDocument,
  text: string,
  rightX: number,
  y: number,
  maxWidth: number,
  options?: { lineGap?: number }
): number {
  const paragraphs = text.split(/\r?\n/);
  const lineHeight = doc.currentLineHeight(true) + (options?.lineGap ?? 2);
  let curY = y;
  for (const para of paragraphs) {
    const clean = para.replace(/\s+/g, ' ').trim();
    if (!clean) continue;
    const paraDir = resolveBidiBaseDirection(clean, ARABIC_RE.test(clean) ? 'rtl' : 'ltr');
    const lines = wrapBidiLines(doc, clean, maxWidth, maxWidth, paraDir);
    for (const line of lines) {
      drawBidiSingleLine(doc, line, rightX, curY, 'right', paraDir);
      curY += lineHeight;
    }
  }
  return curY;
}

function drawCenteredText(
  doc: PDFKit.PDFDocument,
  text: string,
  centerX: number,
  y: number,
  maxWidth: number,
  options?: { lineGap?: number }
): number {
  const paragraphs = text.split(/\r?\n/);
  const lineHeight = doc.currentLineHeight(true) + (options?.lineGap ?? 2);
  let curY = y;
  for (const para of paragraphs) {
    const clean = para.replace(/\s+/g, ' ').trim();
    if (!clean) continue;
    const paraDir = resolveBidiBaseDirection(clean, ARABIC_RE.test(clean) ? 'rtl' : 'ltr');
    const lines = wrapBidiLines(doc, clean, maxWidth, maxWidth, paraDir);
    for (const line of lines) {
      drawBidiSingleLine(doc, line, centerX, curY, 'center', paraDir);
      curY += lineHeight;
    }
  }
  return curY;
}

function drawLeftAlignedLtr(
  doc: PDFKit.PDFDocument,
  text: string,
  x: number,
  y: number
): void {
  doc.text(text, x, y, { lineBreak: false });
}

export async function generateMaintenanceReportPdf(
  input: MaintenanceReportPdfInput
): Promise<Buffer> {
  const assets = getPdfAssets();

  return await new Promise<Buffer>((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margin: 0,
      autoFirstPage: true,
      compress: true,
      info: {
        Title: `تقرير الصيانة - ${input.companyName}`,
        Author: CONTACT.brand,
        Subject: `Maintenance Report ${input.orderSerialNumber}`,
        Creator: CONTACT.brand,
      },
    });

    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('error', reject);
    doc.on('end', () => {
      const buffer = Buffer.concat(chunks);
      if (buffer.length < 512) {
        reject(new Error('PDF_GENERATION_EMPTY'));
        return;
      }
      resolve(buffer);
    });

    try {
      doc.registerFont(FONTS.arRegular, assets.arRegular);
      doc.registerFont(FONTS.arBold, assets.arBold);
      doc.registerFont(FONTS.monoMedium, assets.monoMedium);
      doc.registerFont(FONTS.monoBold, assets.monoBold);

      // A4 Dimensions: 595.28 x 841.89 pt
      const pageW = doc.page.width;
      const pageH = doc.page.height;
      const marginX = 50;
      const leftX = marginX;
      const rightX = pageW - marginX;
      const contentW = rightX - leftX;
      const centerX = pageW / 2;

      const COLOR_INK = '#111111';
      const COLOR_DARK = '#222222';
      const COLOR_SUB = '#444444';
      const COLOR_MUTED = '#666666';
      const COLOR_BORDER = '#D4D4D8';
      const COLOR_ROW_BORDER = '#E4E4E7';
      const COLOR_TH_BG = '#F4F4F5';
      const COLOR_TFOOT_BG = '#FAFAFA';

      // Pure white page background (zero watermark)
      doc.rect(0, 0, pageW, pageH).fill('#FFFFFF');

      // ============================================================
      // 1. CLEAR OFFICIAL HEADER
      // ============================================================
      const headerTop = 44;
      const logoSize = 40;
      let brandRightX = rightX;

      if (assets.logoMark) {
        doc.image(assets.logoMark, rightX - logoSize, headerTop, {
          fit: [logoSize, logoSize],
          align: 'center',
          valign: 'center',
        });
        doc.font(FONTS.monoBold).fontSize(4.1).fillColor(COLOR_INK);
        const capW = doc.widthOfString(CONTACT.brand);
        doc.text(CONTACT.brand, rightX - logoSize / 2 - capW / 2, headerTop + logoSize + 2, {
          lineBreak: false,
        });
        brandRightX = rightX - logoSize - 10;
      }

      // Brand block (right side)
      doc.font(FONTS.arBold).fontSize(12).fillColor(COLOR_INK);
      const brandNameW = doc.widthOfString(CONTACT.brand);
      doc.text(CONTACT.brand, brandRightX - brandNameW, headerTop, { lineBreak: false });

      doc.font(FONTS.arRegular).fontSize(8.2).fillColor(COLOR_SUB);
      const subBrandW = doc.widthOfString(CONTACT.subBrand);
      doc.text(CONTACT.subBrand, brandRightX - subBrandW, headerTop + 14, { lineBreak: false });

      doc.font(FONTS.arRegular).fontSize(7.4).fillColor(COLOR_MUTED);
      const subTagW = doc.widthOfString(CONTACT.subTag);
      doc.text(CONTACT.subTag, brandRightX - subTagW, headerTop + 24, { lineBreak: false });

      doc.font(FONTS.arRegular).fontSize(8).fillColor(COLOR_SUB);
      drawRightAlignedText(
        doc,
        'صيانة، إعادة تعبئة وتزويد معدات مكافحة الحرائق — قسنطينة، الجزائر',
        brandRightX,
        headerTop + 34,
        280
      );

      // Contact & Ref block (left side: clean inline value + Arabic label to its right)
      const drawContactRow = (yPos: number, labelAr: string, valueLtr: string) => {
        doc.font(FONTS.monoBold).fontSize(7.8).fillColor(COLOR_INK);
        const valW = doc.widthOfString(valueLtr);
        drawLeftAlignedLtr(doc, valueLtr, leftX, yPos + 0.8);

        doc.font(FONTS.arBold).fontSize(8.2).fillColor(COLOR_INK);
        const lblW = measureBidiLineWidth(doc, labelAr, 'rtl');
        drawBidiSingleLine(doc, labelAr, leftX + valW + 5 + lblW, yPos, 'right', 'rtl');
      };

      drawContactRow(headerTop + 2, 'الهاتف:', `${CONTACT.phones[1]} / ${CONTACT.phones[0]}`);
      drawContactRow(headerTop + 16, 'البريد الإلكتروني:', CONTACT.email);
      drawContactRow(headerTop + 30, 'المرجع:', input.reportCode);

      // Header bottom divider (1.5pt solid black)
      const headerBottomY = headerTop + 54;
      doc
        .moveTo(leftX, headerBottomY)
        .lineTo(rightX, headerBottomY)
        .lineWidth(1.5)
        .strokeColor(COLOR_INK)
        .stroke();

      // ============================================================
      // 2. SIMPLE CENTERED DOCUMENT TITLE
      // ============================================================
      let cursorY = headerBottomY + 24;
      doc.font(FONTS.arBold).fontSize(18).fillColor(COLOR_INK);
      cursorY = drawCenteredText(doc, 'تقرير الصيانة', centerX, cursorY, contentW, { lineGap: 2 });

      doc.font(FONTS.arRegular).fontSize(8.8).fillColor(COLOR_MUTED);
      cursorY = drawCenteredText(
        doc,
        'كشف رسمي يوثق القطع المستبدلة وحالة قارورات الإطفاء الخاضعة للصيانة',
        centerX,
        cursorY + 2,
        contentW,
        { lineGap: 2 }
      );

      // ============================================================
      // 3. CLEAN METADATA ROW (Top & bottom hairline only — NO boxes)
      // ============================================================
      const metaTopY = cursorY + 16;
      doc
        .moveTo(leftX, metaTopY)
        .lineTo(rightX, metaTopY)
        .lineWidth(0.75)
        .strokeColor(COLOR_BORDER)
        .stroke();

      const metaInnerTop = metaTopY + 11;
      // 4 RTL columns from right to left: Company (38%), Phone (22%), Date (20%), Order Serial (20%)
      const colCompanyW = contentW * 0.38;
      const colPhoneW = contentW * 0.22;
      const colDateW = contentW * 0.20;
      const colSerialW = contentW * 0.20;

      const colCompanyRight = rightX;
      const colPhoneRight = colCompanyRight - colCompanyW;
      const colDateRight = colPhoneRight - colPhoneW;
      const colSerialRight = colDateRight - colDateW;

      const drawMetaLabel = (label: string, colRight: number, colWidth: number) => {
        doc.font(FONTS.arBold).fontSize(7.8).fillColor(COLOR_MUTED);
        drawRightAlignedText(doc, label, colRight, metaInnerTop, colWidth - 6);
      };

      drawMetaLabel('اسم المؤسسة', colCompanyRight, colCompanyW);
      drawMetaLabel('رقم الهاتف', colPhoneRight, colPhoneW);
      drawMetaLabel('تاريخ التقرير', colDateRight, colDateW);
      drawMetaLabel('رقم الطلب', colSerialRight, colSerialW);

      const metaValY = metaInnerTop + 15;
      doc.font(FONTS.arBold).fontSize(10).fillColor(COLOR_INK);
      const companyEndY = drawRightAlignedText(
        doc,
        input.companyName || '—',
        colCompanyRight,
        metaValY,
        colCompanyW - 10,
        { lineGap: 2 }
      );

      const drawMetaMonoValue = (val: string, colRight: number) => {
        doc.font(FONTS.monoBold).fontSize(9.2).fillColor(COLOR_INK);
        const w = doc.widthOfString(val);
        doc.text(val, colRight - w, metaValY + 1, { lineBreak: false });
      };

      drawMetaMonoValue(input.companyPhone || '—', colPhoneRight);
      drawMetaMonoValue(input.reportDateDmy || '—', colDateRight);
      drawMetaMonoValue(input.orderSerialNumber || '—', colSerialRight);

      const metaBottomY = Math.max(companyEndY, metaValY + 18) + 9;
      doc
        .moveTo(leftX, metaBottomY)
        .lineTo(rightX, metaBottomY)
        .lineWidth(0.75)
        .strokeColor(COLOR_BORDER)
        .stroke();

      cursorY = metaBottomY + 24;

      // ============================================================
      // 4. TABLE 1 — REPLACED PARTS (Only when selected)
      // ============================================================
      const hasReplacedParts = input.replacedParts.length > 0;
      const hasUnserviceable = input.unserviceableEnabled && input.unserviceableCount > 0;
      const totalPartsQty = input.replacedParts.reduce((sum, p) => sum + p.quantity, 0);

      if (hasReplacedParts) {
        doc.font(FONTS.arBold).fontSize(11.5).fillColor(COLOR_INK);
        cursorY = drawRightAlignedText(doc, 'القطع المستبدلة', rightX, cursorY, contentW);
        cursorY += 6;

        const tableTopY = cursorY;
        const idxColW = 42;
        const qtyColW = 92;
        const nameColW = contentW - idxColW - qtyColW;

        const qtyLeftX = leftX;
        const nameLeftX = qtyLeftX + qtyColW;
        const idxLeftX = nameLeftX + nameColW;

        const headerRowH = 26;
        const bodyRowH = 27;
        const footerRowH = 27;

        // Table Header Fill (#F4F4F5)
        doc.rect(leftX, cursorY, contentW, headerRowH).fill(COLOR_TH_BG);

        // Header labels
        doc.font(FONTS.arBold).fontSize(9.2).fillColor(COLOR_INK);
        drawCenteredText(doc, '#', idxLeftX + idxColW / 2, cursorY + 7, idxColW);
        drawRightAlignedText(doc, 'اسم القطعة المستبدلة', idxLeftX - 10, cursorY + 7, nameColW - 20);
        drawCenteredText(doc, 'الكمية', qtyLeftX + qtyColW / 2, cursorY + 7, qtyColW);

        // Header bottom solid border (1.2pt)
        cursorY += headerRowH;
        doc
          .moveTo(leftX, cursorY)
          .lineTo(rightX, cursorY)
          .lineWidth(1.2)
          .strokeColor(COLOR_INK)
          .stroke();

        // Body rows
        input.replacedParts.forEach((item, idx) => {
          const rowY = cursorY;
          const label = PART_LABEL_MAP.get(item.key)?.labelAr ?? item.key;

          if (idx > 0) {
            doc
              .moveTo(leftX, rowY)
              .lineTo(rightX, rowY)
              .lineWidth(0.6)
              .strokeColor(COLOR_ROW_BORDER)
              .stroke();
          }

          // Index
          doc.font(FONTS.monoMedium).fontSize(9).fillColor(COLOR_MUTED);
          const idxStr = String(idx + 1);
          doc.text(idxStr, idxLeftX + (idxColW - doc.widthOfString(idxStr)) / 2, rowY + 8, {
            lineBreak: false,
          });

          // Part Name
          doc.font(FONTS.arRegular).fontSize(9.8).fillColor(COLOR_INK);
          drawRightAlignedText(doc, label, idxLeftX - 10, rowY + 7, nameColW - 20);

          // Quantity
          doc.font(FONTS.monoBold).fontSize(10).fillColor(COLOR_INK);
          const qtyStr = String(item.quantity);
          doc.text(qtyStr, qtyLeftX + (qtyColW - doc.widthOfString(qtyStr)) / 2, rowY + 7.5, {
            lineBreak: false,
          });

          cursorY += bodyRowH;
        });

        // Total Footer Row (#FAFAFA + 1pt solid top line)
        doc.rect(leftX, cursorY, contentW, footerRowH).fill(COLOR_TFOOT_BG);
        doc
          .moveTo(leftX, cursorY)
          .lineTo(rightX, cursorY)
          .lineWidth(1)
          .strokeColor(COLOR_INK)
          .stroke();

        doc.font(FONTS.arBold).fontSize(9.4).fillColor(COLOR_INK);
        drawRightAlignedText(
          doc,
          'إجمالي القطع المستبدلة',
          rightX - 10,
          cursorY + 7,
          nameColW + idxColW - 20
        );

        doc.font(FONTS.monoBold).fontSize(10.4).fillColor(COLOR_INK);
        const totalStr = String(totalPartsQty);
        doc.text(totalStr, qtyLeftX + (qtyColW - doc.widthOfString(totalStr)) / 2, cursorY + 7, {
          lineBreak: false,
        });

        cursorY += footerRowH;
        const tableBottomY = cursorY;

        // Vertical column dividers + outer table border
        doc.lineWidth(0.6).strokeColor(COLOR_BORDER);
        doc.moveTo(nameLeftX, tableTopY).lineTo(nameLeftX, tableBottomY).stroke();
        doc
          .moveTo(idxLeftX, tableTopY)
          .lineTo(idxLeftX, tableBottomY - footerRowH)
          .stroke();
        doc
          .rect(leftX, tableTopY, contentW, tableBottomY - tableTopY)
          .lineWidth(0.8)
          .strokeColor(COLOR_BORDER)
          .stroke();

        cursorY += 24;
      }

      // ============================================================
      // 5. TABLE 2 — UNSERVICEABLE CYLINDERS (Only when selected)
      // ============================================================
      if (hasUnserviceable) {
        doc.font(FONTS.arBold).fontSize(11.5).fillColor(COLOR_INK);
        cursorY = drawRightAlignedText(
          doc,
          'القارورات غير القابلة للصيانة',
          rightX,
          cursorY,
          contentW
        );
        cursorY += 6;

        const tableTopY = cursorY;
        const countColW = 92;
        const descColW = contentW - countColW;
        const descLeftX = leftX + countColW;

        const headerRowH = 26;
        const bodyRowH = 44;

        // Header fill (#F4F4F5)
        doc.rect(leftX, cursorY, contentW, headerRowH).fill(COLOR_TH_BG);

        doc.font(FONTS.arBold).fontSize(9.2).fillColor(COLOR_INK);
        drawRightAlignedText(doc, 'البيان', rightX - 10, cursorY + 7, descColW - 20);
        drawCenteredText(doc, 'العدد', leftX + countColW / 2, cursorY + 7, countColW);

        cursorY += headerRowH;
        doc
          .moveTo(leftX, cursorY)
          .lineTo(rightX, cursorY)
          .lineWidth(1.2)
          .strokeColor(COLOR_INK)
          .stroke();

        // Body row
        const rowY = cursorY;
        doc.font(FONTS.arBold).fontSize(9.8).fillColor(COLOR_INK);
        drawRightAlignedText(
          doc,
          'قارورات إطفاء غير قابلة للصيانة',
          rightX - 10,
          rowY + 8,
          descColW - 20
        );

        doc.font(FONTS.arRegular).fontSize(8.2).fillColor(COLOR_MUTED);
        drawRightAlignedText(
          doc,
          'تم فحصها وتبين عدم صلاحيتها لإعادة التعبئة أو الصيانة وفق معايير السلامة.',
          rightX - 10,
          rowY + 24,
          descColW - 20
        );

        doc.font(FONTS.monoBold).fontSize(10.5).fillColor(COLOR_INK);
        const cntStr = String(input.unserviceableCount);
        doc.text(cntStr, leftX + (countColW - doc.widthOfString(cntStr)) / 2, rowY + 15.5, {
          lineBreak: false,
        });

        cursorY += bodyRowH;
        const tableBottomY = cursorY;

        // Vertical divider + outer border
        doc
          .moveTo(descLeftX, tableTopY)
          .lineTo(descLeftX, tableBottomY)
          .lineWidth(0.6)
          .strokeColor(COLOR_BORDER)
          .stroke();
        doc
          .rect(leftX, tableTopY, contentW, tableBottomY - tableTopY)
          .lineWidth(0.8)
          .strokeColor(COLOR_BORDER)
          .stroke();

        cursorY += 24;
      }

      // ============================================================
      // 6. FORMAL TEXT SIGN-OFF (No box)
      // ============================================================
      const signOffY = Math.min(cursorY + 10, pageH - 125);
      doc.font(FONTS.arRegular).fontSize(8.5).fillColor(COLOR_DARK);
      drawRightAlignedText(
        doc,
        'أعد هذا التقرير من طرف المصالح التقنية لمؤسسة ETS DJALOUDI FARES (service extincteurs est) لتوثيق نتائج الفحص والصيانة بدقة وشفافية لصالح المؤسسة المعنية.',
        rightX,
        signOffY,
        320,
        { lineGap: 3 }
      );

      // Stamp label on left
      doc.font(FONTS.arBold).fontSize(8.8).fillColor(COLOR_INK);
      const stampTitleW = measureBidiLineWidth(doc, 'الإدارة التقنية', 'rtl');
      drawBidiSingleLine(doc, 'الإدارة التقنية', leftX + stampTitleW, signOffY + 2, 'right', 'rtl');
      doc.font(FONTS.monoMedium).fontSize(8.2).fillColor(COLOR_SUB);
      drawLeftAlignedLtr(doc, input.reportDateDmy || '', leftX, signOffY + 17);

      // ============================================================
      // 7. CLEAR OFFICIAL FOOTER
      // ============================================================
      const footerLineY = pageH - 68;
      doc
        .moveTo(leftX, footerLineY)
        .lineTo(rightX, footerLineY)
        .lineWidth(1.2)
        .strokeColor(COLOR_INK)
        .stroke();

      const footerContentY = footerLineY + 7;
      // Right side: Brand stacked cleanly above location
      doc.font(FONTS.arBold).fontSize(8.2).fillColor(COLOR_INK);
      const footBrandW = doc.widthOfString(CONTACT.brand);
      doc.text(CONTACT.brand, rightX - footBrandW, footerContentY, { lineBreak: false });

      doc.font(FONTS.arRegular).fontSize(7.4).fillColor(COLOR_MUTED);
      drawRightAlignedText(
        doc,
        `${CONTACT.subBrand} · قسنطينة، الجزائر`,
        rightX,
        footerContentY + 11,
        220
      );

      // Left side: Phones + Email on one crisp line
      doc.font(FONTS.monoMedium).fontSize(7.5).fillColor(COLOR_DARK);
      const footerContactsText = `${CONTACT.phones[0]} / ${CONTACT.phones[1]}  ·  ${CONTACT.email}`;
      drawLeftAlignedLtr(doc, footerContactsText, leftX, footerContentY + 4);

      const attribution = 'منصة SEE تابعة لشركة ETS DJALOUDI FARES';
      doc.font(FONTS.arRegular).fontSize(7.1).fillColor(COLOR_MUTED);
      drawBidiSingleLine(doc, attribution, pageW / 2, pageH - 25, 'center', 'rtl');

      doc.end();
    } catch (err) {
      reject(err);
    }
  });
}
