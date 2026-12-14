import fs from 'node:fs';
import path from 'node:path';
import PDFDocument from 'pdfkit';
import {
  drawBidiSingleLine,
  measureBidiLineWidth,
  resolveBidiBaseDirection,
  wrapBidiLines,
} from './bidiText.ts';
import { WILAYAS } from './wilayas';

const FONTS = {
  arRegular: 'ArabicRegular',
  arBold: 'ArabicBold',
  monoMedium: 'MonoMedium',
  monoBold: 'MonoBold',
} as const;

function measureRtlLine(doc: PDFKit.PDFDocument, line: string): number {
  return measureBidiLineWidth(doc, line, resolveBidiBaseDirection(line, 'rtl'));
}

function drawRtlSingleLine(
  doc: PDFKit.PDFDocument,
  line: string,
  rightX: number,
  y: number
): void {
  drawBidiSingleLine(doc, line, rightX, y, 'right', resolveBidiBaseDirection(line, 'rtl'));
}

function wrapLogicalLines(
  doc: PDFKit.PDFDocument,
  text: string,
  maxWidth: number,
  isRtl: boolean
): string[] {
  return wrapBidiLines(doc, text, maxWidth, maxWidth, isRtl ? 'auto' : 'ltr');
}

function measureWrappedHeight(
  doc: PDFKit.PDFDocument,
  text: string,
  maxWidth: number,
  lineGap = 2.5
): number {
  const lines = wrapLogicalLines(doc, text, maxWidth, true);
  if (lines.length === 0) return 0;
  const lineH = doc.currentLineHeight(false) + lineGap;
  return lines.length * lineH;
}

function drawRtlParagraph(
  doc: PDFKit.PDFDocument,
  text: string,
  rightX: number,
  y: number,
  maxWidth: number,
  lineGap = 2.5
): number {
  const paragraphs = text.split(/\r?\n/);
  const lineH = doc.currentLineHeight(false) + lineGap;
  let curY = y;
  for (const para of paragraphs) {
    const clean = para.replace(/\s+/g, ' ').trim();
    if (!clean) continue;
    const paraDir = resolveBidiBaseDirection(clean, 'rtl');
    const lines = wrapBidiLines(doc, clean, maxWidth, maxWidth, paraDir);
    for (const line of lines) {
      drawBidiSingleLine(doc, line, rightX, curY, 'right', paraDir);
      curY += lineH;
    }
  }
  return curY;
}

function drawRtlCenteredLine(
  doc: PDFKit.PDFDocument,
  text: string,
  centerX: number,
  y: number
): void {
  drawBidiSingleLine(doc, text, centerX, y, 'center', resolveBidiBaseDirection(text, 'rtl'));
}

function loadPdfAssets() {
  const root = process.cwd();
  const fontsDir = path.join(root, 'server', 'fonts');
  const arRegular = fs.readFileSync(path.join(fontsDir, 'IBMPlexSansArabic-Regular.ttf'));
  const arBold = fs.readFileSync(path.join(fontsDir, 'IBMPlexSansArabic-Bold.ttf'));
  const monoMedium = fs.readFileSync(path.join(fontsDir, 'JetBrainsMono-Medium.ttf'));
  const monoBold = fs.readFileSync(path.join(fontsDir, 'JetBrainsMono-Bold.ttf'));
  const logoPath = path.join(root, 'public', 'logo-mark.png');
  const logoMark = fs.existsSync(logoPath) ? fs.readFileSync(logoPath) : null;
  return { arRegular, arBold, monoMedium, monoBold, logoMark };
}

interface TableColumnSpec {
  header: string;
  width: number;
  isMono?: boolean;
  isBold?: boolean;
}

export async function generateFinalPlatformReportPdf(): Promise<Buffer> {
  const assets = loadPdfAssets();

  return await new Promise<Buffer>((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margin: 0,
      bufferPages: true,
      info: {
        Title: 'SERVICE EXTINCTEURS EST — المرجع الهندسي والتشغيلي الشامل للمنصة',
        Author: 'SERVICE EXTINCTEURS EST',
        Subject: 'الدليل التفصيلي الشامل لكافة مكونات وخصائص المنصة — قسنطينة، الجزائر',
        Creator: 'SERVICE EXTINCTEURS EST Platform Generator',
      },
    });

    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    doc.registerFont(FONTS.arRegular, assets.arRegular);
    doc.registerFont(FONTS.arBold, assets.arBold);
    doc.registerFont(FONTS.monoMedium, assets.monoMedium);
    doc.registerFont(FONTS.monoBold, assets.monoBold);

    const W = doc.page.width; // 595.28
    const H = doc.page.height; // 841.89
    const M = 40;
    const CW = W - M * 2; // 515.28
    const RIGHT_X = W - M;
    const FOOTER_Y = H - 35;
    const MAX_Y = H - 55;

    const C = {
      red: '#DC2626',
      redDark: '#991B1B',
      redTint: '#FEF2F2',
      redBorder: '#FECACA',
      ink: '#0F172A',
      ink2: '#334155',
      muted: '#64748B',
      cardBg: '#F8FAFC',
      cardBorder: '#E2E8F0',
      darkBar: '#0B0B0D',
      emerald: '#047857',
      emeraldTint: '#ECFDF5',
      amber: '#B45309',
      amberTint: '#FFFBEB',
      blue: '#0369A1',
      blueTint: '#F0F9FF',
    };

    const drawPageFrame = () => {
      doc.save();
      doc.roundedRect(20, 18, W - 40, H - 36, 14).lineWidth(1).strokeColor('#E2E8F0').stroke();
      doc.restore();
    };

    const addNewPage = () => {
      doc.addPage();
      drawPageFrame();
      return M;
    };

    const ensureSpace = (curY: number, neededHeight: number): number => {
      if (curY + neededHeight > MAX_Y) {
        return addNewPage();
      }
      return curY;
    };

    const drawChapterHeader = (
      curY: number,
      num: string,
      title: string,
      subtitle?: string
    ): number => {
      const needed = subtitle ? 70 : 48;
      let y = ensureSpace(curY, needed);
      if (y > M + 6) y += 6;

      doc.save();
      doc.roundedRect(M, y, CW, 30, 7).fill(C.redTint);
      doc.roundedRect(RIGHT_X - 5, y + 4, 5, 22, 2.5).fill(C.red);
      doc.restore();

      doc.font(FONTS.arBold).fontSize(12).fillColor(C.redDark);
      drawRtlSingleLine(doc, `الفصل ${num}: ${title}`, RIGHT_X - 15, y + 6.5);
      y += 38;

      if (subtitle) {
        doc.font(FONTS.arRegular).fontSize(9).fillColor(C.ink2);
        y = drawRtlParagraph(doc, subtitle, RIGHT_X, y, CW, 2.5) + 6;
      }
      return y;
    };

    const drawSubHeading = (curY: number, title: string, accent = C.ink): number => {
      const y = ensureSpace(curY, 34);
      doc.save();
      doc.circle(RIGHT_X - 4, y + 7, 3).fill(accent);
      doc.restore();
      doc.font(FONTS.arBold).fontSize(10.2).fillColor(accent);
      drawRtlSingleLine(doc, title, RIGHT_X - 13, y + 1);
      return y + 19;
    };

    const drawBulletList = (
      startY: number,
      items: Array<{ lead: string; body: string }>,
      fontSize = 8.9,
      dotColor = C.red
    ): number => {
      let y = startY;
      for (const item of items) {
        const text = `${item.lead}: ${item.body}`;
        doc.font(FONTS.arRegular).fontSize(fontSize);
        const h = measureWrappedHeight(doc, text, CW - 18, 2.3);
        y = ensureSpace(y, h + 6);

        doc.save();
        doc.circle(RIGHT_X - 5, y + 5.8, 2).fill(dotColor);
        doc.restore();

        doc.font(FONTS.arRegular).fontSize(fontSize).fillColor(C.ink);
        y = drawRtlParagraph(doc, text, RIGHT_X - 14, y, CW - 18, 2.3);
        y += 3.5;
      }
      return y;
    };

    const drawCalloutBox = (
      startY: number,
      title: string,
      items: Array<{ lead: string; body: string }>,
      colors: { bg: string; border: string; titleColor: string; dotColor: string }
    ): number => {
      doc.font(FONTS.arRegular).fontSize(8.6);
      let contentH = 30;
      for (const item of items) {
        contentH += measureWrappedHeight(doc, `${item.lead}: ${item.body}`, CW - 34, 2.2) + 4;
      }
      const totalH = contentH + 8;
      let y = ensureSpace(startY, totalH + 6);

      doc.save();
      doc.roundedRect(M, y, CW, totalH, 8).fillAndStroke(colors.bg, colors.border);
      doc.restore();

      doc.font(FONTS.arBold).fontSize(10).fillColor(colors.titleColor);
      drawRtlSingleLine(doc, title, RIGHT_X - 12, y + 9);

      let cy = y + 27;
      for (const item of items) {
        const line = `${item.lead}: ${item.body}`;
        doc.save();
        doc.circle(RIGHT_X - 14, cy + 5.5, 1.8).fill(colors.dotColor);
        doc.restore();
        doc.font(FONTS.arRegular).fontSize(8.6).fillColor(C.ink);
        cy = drawRtlParagraph(doc, line, RIGHT_X - 22, cy, CW - 34, 2.2) + 3.5;
      }
      return y + totalH + 10;
    };

    const drawCardGrid2Col = (
      startY: number,
      cards: Array<{ title: string; body: string; accent?: string }>
    ): number => {
      let y = startY;
      const gap = 10;
      const colW = (CW - gap) / 2;

      for (let i = 0; i < cards.length; i += 2) {
        const rightCard = cards[i];
        const leftCard = cards[i + 1];

        doc.font(FONTS.arRegular).fontSize(8.4);
        const hRight = 27 + measureWrappedHeight(doc, rightCard.body, colW - 20, 2.2);
        const hLeft = leftCard
          ? 27 + measureWrappedHeight(doc, leftCard.body, colW - 20, 2.2)
          : 0;
        const rowH = Math.max(hRight, hLeft, 60) + 6;

        y = ensureSpace(y, rowH + 8);

        const renderCard = (card: { title: string; body: string; accent?: string }, x: number) => {
          doc.save();
          doc.roundedRect(x, y, colW, rowH, 8).fillAndStroke(C.cardBg, C.cardBorder);
          doc.roundedRect(x + colW - 3.5, y + 8, 3.5, rowH - 16, 2).fill(card.accent || C.red);
          doc.restore();

          doc.font(FONTS.arBold).fontSize(9.5).fillColor(card.accent || C.redDark);
          drawRtlSingleLine(doc, card.title, x + colW - 11, y + 8);

          doc.font(FONTS.arRegular).fontSize(8.4).fillColor(C.ink2);
          drawRtlParagraph(doc, card.body, x + colW - 11, y + 25, colW - 20, 2.2);
        };

        renderCard(rightCard, M + colW + gap);
        if (leftCard) renderCard(leftCard, M);

        y += rowH + 8;
      }
      return y;
    };

    const drawRtlTable = (
      startY: number,
      columns: TableColumnSpec[],
      rows: string[][],
      headerColor = C.redDark,
      fontSize = 7.9
    ): number => {
      const padX = 7;
      const headerH = 22;

      // Normalize column widths to exact CW
      const sumW = columns.reduce((acc, c) => acc + c.width, 0);
      const scale = CW / sumW;
      const cols = columns.map((c) => ({ ...c, width: c.width * scale }));

      const drawHeader = (hy: number): number => {
        doc.save();
        doc.roundedRect(M, hy, CW, headerH, 4).fill(headerColor);
        doc.restore();

        let curRight = RIGHT_X;
        doc.font(FONTS.arBold).fontSize(8.3).fillColor('#FFFFFF');
        for (const col of cols) {
          drawRtlSingleLine(doc, col.header, curRight - padX, hy + 5.5);
          curRight -= col.width;
        }
        return hy + headerH;
      };

      const computeRowHeight = (row: string[]): number => {
        let maxH = 0;
        for (let ci = 0; ci < cols.length; ci += 1) {
          const col = cols[ci];
          const val = row[ci] || '';
          const avail = col.width - padX * 2;
          if (col.isMono) {
            doc.font(FONTS.monoMedium).fontSize(fontSize - 0.3);
            const lines = wrapLogicalLines(doc, val, avail, false);
            maxH = Math.max(maxH, Math.max(lines.length, 1) * (doc.currentLineHeight(false) + 1.8));
          } else {
            doc.font(col.isBold ? FONTS.arBold : FONTS.arRegular).fontSize(fontSize);
            maxH = Math.max(maxH, measureWrappedHeight(doc, val, avail, 1.8));
          }
        }
        return Math.max(maxH + 9, 21);
      };

      const firstRowH = rows.length > 0 ? computeRowHeight(rows[0]) : 24;
      let y = ensureSpace(startY, headerH + firstRowH + 4);
      y = drawHeader(y);

      for (let ri = 0; ri < rows.length; ri += 1) {
        const row = rows[ri];
        const rowH = computeRowHeight(row);
        if (y + rowH > MAX_Y) {
          y = addNewPage();
          y = drawHeader(y);
        }

        doc.save();
        doc.rect(M, y, CW, rowH).fill(ri % 2 === 0 ? '#FFFFFF' : C.cardBg);
        doc
          .moveTo(M, y + rowH)
          .lineTo(RIGHT_X, y + rowH)
          .lineWidth(0.5)
          .strokeColor(C.cardBorder)
          .stroke();
        doc.restore();

        let curRight = RIGHT_X;
        for (let ci = 0; ci < cols.length; ci += 1) {
          const col = cols[ci];
          const val = row[ci] || '';
          const colLeft = curRight - col.width;
          const avail = col.width - padX * 2;

          if (col.isMono) {
            doc.font(FONTS.monoMedium).fontSize(fontSize - 0.3).fillColor(C.ink2);
            doc.text(val, colLeft + padX, y + 5, { width: avail, align: 'left' });
          } else {
            doc
              .font(col.isBold ? FONTS.arBold : FONTS.arRegular)
              .fontSize(fontSize)
              .fillColor(col.isBold ? C.ink : C.ink2);
            drawRtlParagraph(doc, val, curRight - padX, y + 4.5, avail, 1.8);
          }

          curRight -= col.width;
        }

        y += rowH;
      }

      return y + 10;
    };

    // =========================================================================
    // PAGE 1: COVER, EXECUTIVE KPIS & MASTER INDEX
    // =========================================================================
    drawPageFrame();

    let y = 34;
    if (assets.logoMark) {
      doc.image(assets.logoMark, RIGHT_X - 48, y, { fit: [48, 48] });
    }

    doc.save();
    doc.roundedRect(M, y + 4, 134, 28, 7).fill(C.red);
    doc.restore();
    doc.font(FONTS.arBold).fontSize(9.2).fillColor('#FFFFFF');
    drawRtlCenteredLine(doc, 'المرجع الهندسي الشامل', M + 67, y + 11);

    doc.font(FONTS.monoBold).fontSize(14.5).fillColor(C.red);
    doc.text('SERVICE EXTINCTEURS EST', M + 144, y + 3, {
      width: CW - 202,
      align: 'right',
      lineBreak: false,
    });
    doc.font(FONTS.arRegular).fontSize(8.6).fillColor(C.muted);
    drawRtlSingleLine(
      doc,
      'المنصة الرقمية المتكاملة لصيانة مطفآت الحريق وبيع القارورات الجديدة — قسنطينة، الجزائر',
      RIGHT_X - 58,
      y + 24
    );

    y += 58;
    doc.save();
    doc.moveTo(M, y).lineTo(RIGHT_X, y).lineWidth(1.5).strokeColor(C.red).stroke();
    doc.restore();

    y += 14;
    doc.font(FONTS.arBold).fontSize(18).fillColor(C.ink);
    drawRtlCenteredLine(doc, 'الدليل الشامل والتفصيلي الكامل لمنصة', W / 2, y);
    y += 24;
    doc.font(FONTS.monoBold).fontSize(17.5).fillColor(C.red);
    doc.text('SERVICE EXTINCTEURS EST', M, y, { width: CW, align: 'center' });
    y += 26;

    doc.font(FONTS.arRegular).fontSize(9.1).fillColor(C.ink2);
    y = drawRtlParagraph(
      doc,
      'يمثّل هذا المستند المرجع الكامل والشامل لكل ما تتضمّنه منصة SERVICE EXTINCTEURS EST من بنية برمجية، واجهات وبوابات تشغيلية، مسارات عمل، قواعد تجارية ومحاسبية، كتالوجات أسعار، تقارير رسمية، مراسلات بريدية، تنبيهات صوتية، أمان سيبراني، قاعدة بيانات، ونسخ احتياطي.',
      RIGHT_X - 6,
      y,
      CW - 12,
      3
    );

    // Contact bar
    y += 6;
    doc.save();
    doc.roundedRect(M, y, CW, 30, 7).fillAndStroke('#F8FAFC', '#CBD5E1');
    doc.restore();
    doc.font(FONTS.arBold).fontSize(8.4).fillColor(C.ink);
    drawRtlCenteredLine(
      doc,
      'بيانات الاتصال الرسمية: service.extincteurs.est@gmail.com  ·  +213 781 26 79 69  ·  +213 774 10 97 94  ·  قسنطينة، الجزائر',
      W / 2,
      y + 9
    );

    // 4 KPI Cards
    y += 40;
    const kpiGap = 10;
    const kpiW = (CW - kpiGap * 3) / 4;
    const kpis = [
      { value: '11', label: 'أقسام لوحة الإدارة' },
      { value: '6 + 4', label: 'مراحل الصيانة والتوصيل' },
      { value: '20 / 46', label: 'جدولاً وفهرساً SQLite' },
      { value: '3 / 7', label: 'بوابات و7 ولايات' },
    ];
    for (let i = 0; i < kpis.length; i += 1) {
      const kpi = kpis[i];
      const x = RIGHT_X - (i + 1) * kpiW - i * kpiGap;
      doc.save();
      doc.roundedRect(x, y, kpiW, 56, 8).fillAndStroke('#FFFFFF', C.redBorder);
      doc.restore();

      doc.font(FONTS.monoBold).fontSize(14.5).fillColor(C.red);
      doc.text(kpi.value, x, y + 10, { width: kpiW, align: 'center' });

      doc.font(FONTS.arBold).fontSize(8.1).fillColor(C.ink2);
      drawRtlCenteredLine(doc, kpi.label, x + kpiW / 2, y + 34);
    }

    // Master Table of Contents on Cover Page
    y += 68;
    doc.font(FONTS.arBold).fontSize(10.5).fillColor(C.redDark);
    drawRtlSingleLine(doc, 'فهرس فصول المرجع الشامل (12 فصلاً تفصيلياً)', RIGHT_X, y);
    y += 18;

    y = drawRtlTable(
      y,
      [
        { header: 'الفصل', width: 58, isBold: true },
        { header: 'عنوان الفصل ونطاق التغطية التفصيلي', width: 457 },
      ],
      [
        ['الفصل 1', 'البنية الهندسية، اللغات (AR/FR)، الوضع الصباحي والداكن، وتطبيق الويب التقدمي (PWA) وبوابة LandingPortal.'],
        ['الفصل 2', 'التغطية الجغرافية الكاملة للولايات الـ 7، قواعد التحقق من الهواتف والبريد، ودورة قبول المؤسسات.'],
        ['الفصل 3', 'بوابة المؤسسات الزبونة: التسجيل، الدخول بالبصمة الرقمية، الصيانة، القارورات، الشكاوى والسجل.'],
        ['الفصل 4', 'دورة الصيانة الصارمة (6 مراحل)، قفل التعيين، تجميع المُسلّمات، والدفع الفردي والصيانة الدورية.'],
        ['الفصل 5', 'نظام بيع وتوصيل القارورات الجديدة: الكتالوج (11 صنفاً وأسعارها)، التتبع الحيّ، والعزل المالي.'],
        ['الفصل 6', 'تقارير الصيانة الرسمية (PDF + Gmail) ونظام الشكاوى والملاحظات المجمّعة.'],
        ['الفصل 7', 'تنبيهات تأخر الدفع لأكثر من 3 أيام، مراسلات Gmail الرسمية، والأصوات الـ 4 المخصصة.'],
        ['الفصل 8', 'بوابة العمال الميدانيين: المهام، إدخال العدد الحقيقي، تقدم التوصيل، والعزل المالي الصارم.'],
        ['الفصل 9', 'لوحة القيادة الإدارية الكاملة بأقسامها الـ 11، الشريط العلوي المثبّت، ومحاكي الاختبار الشامل.'],
        ['الفصل 10', 'قاعدة البيانات الكاملة (20 جدولاً و46 فهرساً) ومنظومة البث اللحظي عبر WebSocket.'],
        ['الفصل 11', 'الأمن السيبراني والتشفير: scrypt، AES-256-GCM، WebCrypto، CSRF، Rate Limiting، ومسارات الحماية.'],
        ['الفصل 12', 'المراقبة الصحية الحية، الذاكرة المؤقتة، النسخ الاحتياطي التلقائي، تصدير المشروع، والتشغيل.'],
      ],
      C.darkBar,
      7.7
    );

    // =========================================================================
    // CHAPTER 1: ARCHITECTURE, THEME, BILINGUALISM, PWA & LANDING PORTAL
    // =========================================================================
    y = addNewPage();
    y = drawChapterHeader(
      y,
      '1',
      'البنية الهندسية، الهوية البصرية، اللغات، وتطبيق الويب التقدمي (PWA)',
      'تعمل المنصة كبنية متكاملة أحادية المنفذ (Port 3000) تجمع واجهة تفاعلية فورية مع خادم Express، قاعدة بيانات SQLite WAL مدمجة، وقناة WebSocket فورية.'
    );

    y = drawSubHeading(y, '1.1 المكدس التقني وتوزيع الأدوار', C.redDark);
    y = drawCardGrid2Col(y, [
      {
        title: 'الواجهة الأمامية (Frontend SPA)',
        body: 'مبنية بـ React 19 ولغة TypeScript مع Tailwind CSS وأداة Vite، تضم مكونات مستقلة لكل بوابة، تحميل كسول (Lazy Loading) لنوافذ النظام، وضبط تلقائي لاتجاه النص RTL عند العربية وLTR عند الفرنسية.',
        accent: C.red,
      },
      {
        title: 'الخادم الخلفي والمنفذ الموحّد',
        body: 'خادم Node.js وإطار Express يعمل على المنفذ 3000، يدير مسارات API المحمية (/api/*)، ضغط Gzip ذكي بدون كسر ملفات البث والتصدير، وإغلاق آمن (Graceful Shutdown) لتفريغ SQLite WAL.',
        accent: C.darkBar,
      },
      {
        title: 'الثنائية اللغوية الكاملة (AR / FR)',
        body: 'دعم فوري وكامل للغتين العربية والفرنسية عبر قاموس i18n موحّد، ورسائل خطأ وإشعارات ثنائية اللغة صادرة من الخادم، وبريد إلكتروني رسمي يجمع اللغتين معاً.',
        accent: C.blue,
      },
      {
        title: 'الوضع الصباحي (الفاتح افتراضياً) والوضع الداكن',
        body: 'يفتح النظام افتراضياً بالوضع الصباحي بتباين نصي ومظهري محكَم عبر متغيرات CSS شاملة (بما في ذلك القوائم المنسدلة والخلفيات الشفافة والحدود)، مع زر تبديل فوري للوضع الداكن وحفظ الاختيار.',
        accent: C.amber,
      },
    ]);

    y = drawSubHeading(y, '1.2 البوابة الرئيسية (LandingPortal) وتطبيق PWA والتوقيت الرسمي', C.redDark);
    y = drawBulletList(y, [
      {
        lead: 'واجهة الاستقبال الموحدة (LandingPortal)',
        body: 'تعرض بطاقة التعريف الرسمية للمؤسسة، زر التثبيت كـ PWA، الشروط والأحكام القانونية (TermsModal)، وتتيح التنقل بين 4 أوضاع: الصفحة الرئيسية، تسجيل مؤسسة جديدة، دخول المؤسسات، ودخول العمال الميدانيين.',
      },
      {
        lead: 'بوابة الإدارة المحمية (AdminLoginGate)',
        body: 'بوابة مستقلة ومعزولة للإدارة العامة لا تظهر في الواجهة العامة ولا تمتلك روابط ظاهرة، ومحمية بتحقق خادمي ومصادقة ثنائية.',
      },
      {
        lead: 'تطبيق الويب التقدمي (PWA)',
        body: 'ملف Manifest مهيّأ للتثبيت المستقل (standalone) على الهواتف والحواسيب بأيقونات 192x192 وأيقونة 512x512 وأيقونة Maskable، مع تخزين الأصول الثابتة والأصوات الـ 4 في Service Worker (Workbox autoUpdate) وبقاء تنقّل الصفحات NetworkOnly لمنع أي كاش قديم.',
      },
      {
        lead: 'مؤشر الاتصال وتوقيت الجزائر الرسمي',
        body: 'يعرض مكوّن OfflineIndicator تنبيهاً فورياً عند فقدان الاتصال بالإنترنت؛ وتُحسب جميع التواريخ والساعات والسجلات والمؤقتات بتوقيت الجزائر الرسمي (UTC+1 / Africa/Algiers) بصيغة موحدة YYYY-MM-DD وصيغة HH:MM:SS.',
      },
    ]);

    // =========================================================================
    // CHAPTER 2: 7 APPROVED WILAYAS & REGISTRATION GOVERNANCE
    // =========================================================================
    y = drawChapterHeader(
      y,
      '2',
      'التغطية الجغرافية المعتمدة (7 ولايات) وحوكمة تسجيل المؤسسات',
      'تغطي المنصة حصرياً 7 ولايات في الشرق الجزائري انطلاقاً من المقر الرئيسي بقسنطينة، مع قواعد إلزامية صارمة على التسجيل والتحقق من الهوية.'
    );

    const wilayaRows = WILAYAS.map((w) => [
      w.code,
      w.nameAr,
      w.nameFr,
      w.estimatedDaysAr,
      w.distanceNoteAr,
    ]);
    y = drawRtlTable(
      y,
      [
        { header: 'الرمز', width: 38, isMono: true },
        { header: 'الولاية (عربي)', width: 100, isBold: true },
        { header: 'الولاية (فرنسي)', width: 112 },
        { header: 'مدة التدخل', width: 95 },
        { header: 'الشرط الجغرافي والحد الأدنى', width: 170 },
      ],
      wilayaRows,
      C.redDark,
      7.9
    );

    y = drawSubHeading(y, '2.1 قواعد التحقق الصارمة ودورة قبول الحسابات', C.redDark);
    y = drawBulletList(y, [
      {
        lead: 'تصنيف المؤسسات والبيانات الإلزامية',
        body: 'تُصنّف كل مؤسسة إما كقطاع عمومي/حكومي (public) أو قطاع خاص/تجاري (private)، مع إدخال اسم المؤسسة، اسم المسؤول/المدير، رقم التعريف الإحصائي (NIS)، الولاية، العنوان الدقيق، رقم الهاتف، والبريد الإلكتروني.',
      },
      {
        lead: 'التحقق من رقم الهاتف الجزائري وتطبيع الأرقام',
        body: 'يحوّل النظام تلقائياً الأرقام العربية والفارسية (٠-٩) إلى لاتينية ويزيل المسافات والرموز، ثم يفرض في الخادم والواجهة صيغة هاتف نقال جزائري صحيح مكوّن من 10 أرقام يبدأ بـ 05 أو 06 أو 07.',
      },
      {
        lead: 'شرط الـ 25 قارورة للمؤسسات خارج ولاية قسنطينة',
        body: 'داخل ولاية قسنطينة (25) تُقبل الطلبات بأي عدد من القارورات؛ أما في الولايات الـ 6 المجاورة فالتسجيل والطلبات تشترط حداً أدنى قدره 25 قارورة مع تصنيف الشريحة (extinguisher_tier: 25_plus أو under_25).',
      },
      {
        lead: 'اعتماد الإدارة وإرسال بيانات الدخول تلقائياً',
        body: 'يصل طلب التسجيل بحالة «بانتظار المراجعة» (pending) مع إشعار وصوت طلب جديد للإدارة. عند القبول، يولّد الخادم اسم مستخدم فريداً وكلمة مرور قوية (9 خانات)، يحفظ تجزئتها في scrypt ونسختها المشفرة بـ AES-256-GCM، ويرسلها فورياً عبر Gmail؛ أو يرفض الطلب مع سبب أو يسمح بالتراجع.',
      },
    ]);

    // =========================================================================
    // CHAPTER 3: COMPANY CLIENT PORTAL IN FULL DETAIL
    // =========================================================================
    y = drawChapterHeader(
      y,
      '3',
      'بوابة المؤسسات الزبونة — كل الخصائص والشروط والتفاعلات',
      'توفر بوابة المؤسسة واجهة متزامنة لحظياً لإدارة صيانة مطفآت الحريق وطلب شراء قارورات جديدة، وتتبع كل مرحلة لحظة بلحظة.'
    );

    y = drawBulletList(y, [
      {
        lead: 'تذكر الجهاز والدخول السريع (400 يوم)',
        body: 'عند تفعيل «تذكرني»، ينشئ المتصفح زوج مفاتيح غير قابل للاستخراج عبر WebCrypto ECDSA ويربطه بملف تعريف مشفر (HttpOnly Cookie) صالح لـ 400 يوم متجددة تلقائياً، مما يتيح للمؤسسة الدخول السريع بنقرة واحدة مع خيار «نسيان هذا الجهاز».',
      },
      {
        lead: 'البطاقة التعريفية وحالة الزبون الدائم',
        body: 'تعرض الواجهة بيانات المؤسسة الكاملة وولايتها وموعد التدخل التقديري. بمجرد تسليم أول عملية صيانة بنجاح، تكتسب المؤسسة صفة «زبون دائم» (is_permanent_client)، وعندها تتولى الإدارة إنشاء طلبات الصيانة الدورية اللاحقة بدلاً عن التكرار اليدوي.',
      },
      {
        lead: 'طلب صيانة جديدة وقواعد القفل التفاعلي',
        body: 'تدخل المؤسسة العدد التقريبي وأقرب تاريخ انتهاء صلاحية. يفرض الخادم قيداً فريداً (UNIQUE INDEX) يمنع فتح أكثر من طلب صيانة نشط واحد في نفس الوقت. وإذا كان لدى المؤسسة طلب صيانة جارٍ، تستبدل الواجهة رسالة المنع بسهم تفاعلي وعبارة «إضغط على السهم لمتابعة حالة الصيانة» ينقل الصفحة بسلاسة لمربع التتبع ويهزّ زر «متابعة طلب الصيانة» بوضوح.',
      },
      {
        lead: 'الإلغاء الهادئ قبل التأكيد',
        body: 'طالما بقي الطلب في المرحلة الأولى (بانتظار التأكيد)، يظهر زر هادئ لإلغاء الطلب مع إمكانية ذكر سبب الإلغاء، فيعطّل الخادم الطلب (is_disabled = 1) ويرسل إشعاراً للإدارة وتحديثاً لحظياً عبر WebSocket.',
      },
      {
        lead: 'شراء القارورات الجديدة والتتبع الحيّ (4 مراحل)',
        body: 'من قسم شراء القارورات الجديدة، تختار المؤسسة الأصناف والكميات من الكتالوج المتاح. عند وجود طلبية مؤكدة لم تُسلّم بعد (أو طلبية معلقة)، يمنع الخادم إرسال طلبية ثانية (رمز 409) وتتحول واجهة التزويد تلقائياً إلى بطاقة تتبع حيّ تعرض تقدم التوصيل (قيد التأكيد ← قيد التجهيز ← خرج للتوصيل ← تم التسليم / مؤجلة) حتى لحظة التسليم.',
      },
      {
        lead: 'سجل العمليات، الفواتير، والشكاوى بعد التسليم',
        body: 'تستعرض المؤسسة تاريخ كل العمليات السابقة ومبالغها وتاريخ استحقاق الصيانة الدورية القادم (مع ترقيم صفحات Pagination). ولا يُفتح زر «تقديم ملاحظات أو شكوى» (5 إلى 2000 حرف) إلا بعد تسليم أول عملية صيانة أو شراء فعلية (حماية خادم 403 قبل التسليم).',
      },
    ]);

    // =========================================================================
    // CHAPTER 4: 6-STAGE MAINTENANCE LIFECYCLE, GROUPING & PERIODIC ENGINE
    // =========================================================================
    y = drawChapterHeader(
      y,
      '4',
      'مسار الصيانة الكامل (6 مراحل)، التجميع بعد التسليم، والصيانة الدورية',
      'تُدار كل عملية صيانة برقم تسلسلي فريد (SEE-YYMM-XXXXXX) وفق تسلسل حالتين صارم لا يقبل التخطي، مع حماية مالية ولوجستية متكاملة.'
    );

    y = drawRtlTable(
      y,
      [
        { header: 'المرحلة', width: 95, isBold: true },
        { header: 'الرمز في القاعدة', width: 112, isMono: true },
        { header: 'الفاعل المخوّل', width: 78 },
        { header: 'القواعد الصارمة والأقفال المرتبطة بالمرحلة', width: 230 },
      ],
      [
        ['1. بانتظار التأكيد', 'awaiting_confirmation', 'الإدارة / المؤسسة', 'الطلب جديد؛ يمكن للمؤسسة إلغاؤه. لا يظهر للعامل الميداني قبل تأكيد الإدارة هاتفياً.'],
        ['2. بانتظار الجمع', 'awaiting_collection', 'الإدارة / العامل', 'تؤكد الإدارة الطلب وتعيّن العامل والشاحنة من الأسطول المسجّل.'],
        ['3. تم الجمع', 'collected', 'العامل / الإدارة', 'إلزامي: إدخال العدد الحقيقي الفعلي للقارورات (1–100000)؛ وتعديل العدد مسموح قبل الدفع فقط.'],
        ['4. تتم الصيانة', 'in_maintenance', 'العامل / الإدارة', 'قفل التعيين: يُقفل تغيير العامل والشاحنة؛ ويُفتح للإدارة إعداد تقرير الصيانة الرسمي.'],
        ['5. اكتملت الصيانة', 'maintenance_completed', 'العامل / الإدارة', 'اكتملت الصيانة التقنية، القارورات جاهزة للعودة إلى مقر المؤسسة.'],
        ['6. تم التسليم', 'delivered', 'العامل / الإدارة', 'يُسجّل تاريخ التسليم، تتفعّل صفة الزبون الدائم، يُحسب موعد 6 أشهر، وتُجمع العملية مع دفع فردي.'],
      ],
      C.redDark,
      7.7
    );

    y = drawCalloutBox(
      y,
      'التجميع التلقائي للمُسلّمات، استقلالية الدفع، والصيانة الدورية (6 أشهر)',
      [
        {
          lead: 'تجميع عمليات الصيانة المُسلّمة لكل مؤسسة',
          body: 'بمجرد وصول عمليات الصيانة إلى مرحلة «تم التسليم» في لوحة الإدارة، تجتمع كافة عمليات المؤسسة الواحدة داخل مربع موحّد واحد لتفادي الفوضى، مع احتفاظ كل عملية غير مدفوعة داخل المربع بزرّين مستقلّين تماماً: «تحديد المبلغ المطلوب» و«تأكيد الدفع».',
        },
        {
          lead: 'قواعد الدفع والتراجع (Undo) المحمية',
          body: 'لا يُسمح بتأكيد الدفع قبل حالة «تم التسليم» (حماية 409)، ولا يُقبل إغلاق الدفع بدون مبلغ > 0؛ وبمجرد تأكيد الدفع يُقفل التراجع عن الحالة ويُقفل تعديل العدد الحقيقي وتقارير الصيانة للطلب. قبل الدفع، التراجع مسموح بخطوة واحدة فقط في كل مرة.',
        },
        {
          lead: 'حساب الصيانة الدورية آلياً (6 أشهر + تنبيه قبل 4 أيام)',
          body: 'فور التسليم، يحسب الخادم تاريخ الاستحقاق الدوري بعد 6 أشهر بدقة (مع ضبط نهاية الشهور مثل 28/29 فيفري) وتاريخ التنبيه قبل الموعد بـ 4 أيام. ويفحص الخادم كل 60 ثانية ليصدر إشعار periodic_due بصوت periodic-alert.mp3 مع زر تحويل فوري لطلب جديد.',
        },
      ],
      { bg: C.cardBg, border: C.redBorder, titleColor: C.redDark, dotColor: C.red }
    );

    // =========================================================================
    // CHAPTER 5: NEW CYLINDER SALES (11 ITEMS) & FINANCIAL ISOLATION
    // =========================================================================
    y = drawChapterHeader(
      y,
      '5',
      'نظام بيع وتوصيل القارورات الجديدة (11 صنفاً) والعزل المالي الكامل',
      'خدمة تجارية متكاملة بكتالوج أسعار مرن، تتبع توصيل من 4 مراحل، تجميع للمبيعات المُسلّمة لكل مؤسسة، وفصل محاسبي كامل عن إيرادات الصيانة.'
    );

    y = drawSubHeading(y, '5.1 كتالوج القارورات الـ 11 الافتراضي في قاعدة البيانات (cylinder_catalog)', C.redDark);
    y = drawRtlTable(
      y,
      [
        { header: 'الترتيب', width: 42, isMono: true },
        { header: 'الرمز البرمجي', width: 105, isMono: true },
        { header: 'اسم الصنف', width: 135, isBold: true },
        { header: 'الفئة', width: 85 },
        { header: 'السعر الافتراضي (دج)', width: 148, isMono: true },
      ],
      [
        ['01', 'poudre_1kg', 'Poudre 1 Kg (بودرة 1 كغ)', 'بودرة (poudre)', '1 800 DZD'],
        ['02', 'poudre_2kg', 'Poudre 2 Kg (بودرة 2 كغ)', 'بودرة (poudre)', '2 400 DZD'],
        ['03', 'poudre_4kg', 'Poudre 4 Kg (بودرة 4 كغ)', 'بودرة (poudre)', '3 200 DZD'],
        ['04', 'poudre_6kg', 'Poudre 6 Kg (بودرة 6 كغ)', 'بودرة (poudre)', '3 900 DZD'],
        ['05', 'poudre_9kg', 'Poudre 9 Kg (بودرة 9 كغ)', 'بودرة (poudre)', '4 900 DZD'],
        ['06', 'poudre_50kg', 'Poudre 50 Kg (بودرة 50 كغ)', 'بودرة (poudre)', '28 000 DZD'],
        ['07', 'co2_2kg', 'CO2 2 Kg (غاز 2 كغ)', 'CO2 (co2)', '6 500 DZD'],
        ['08', 'co2_6kg', 'CO2 6 Kg (غاز 6 كغ)', 'CO2 (co2)', '14 500 DZD'],
        ['09', 'co2_10kg', 'CO2 10 Kg (غاز 10 كغ)', 'CO2 (co2)', '22 000 DZD'],
        ['10', 'eau_6kg', 'EAU 6 Kg (ماء 6 كغ)', 'ماء (eau)', '4 200 DZD'],
        ['11', 'eau_9kg', 'EAU 9 Kg (ماء 9 كغ)', 'ماء (eau)', '5 400 DZD'],
      ],
      C.redDark,
      7.7
    );

    y = drawSubHeading(y, '5.2 قواعد إدارة البيع، التوصيل، التجميع، والعزل المحاسبي', C.redDark);
    y = drawBulletList(y, [
      {
        lead: 'التحكم الديناميكي بالإدارة',
        body: 'تستطيع الإدارة تعديل سعر أي صنف من الـ 11، إتاحته أو إخفاءه (is_available)، أو تفعيل/تعطيل خدمة بيع القارورات الجديدة على مستوى المنصة بالكامل (app_settings: cylinder_orders_enabled).',
      },
      {
        lead: 'قفل الطلبية الثانية وتعيين عامل التوصيل',
        body: 'تحمل الطلبية رقماً تسلسلياً فريداً (CYL-YYMM-XXXXXX). يمنع الخادم إرسال طلبية جديدة ثانية أثناء وجود طلبية معلقة أو مؤكدة لم تُسلّم بعد (409)، وتؤكد الإدارة الطلبية مع تعيين عامل التوصيل، أو ترفضها مع توضيح السبب.',
      },
      {
        lead: 'مراحل توصيل القارورات الـ 4 لدى العامل والمؤسسة',
        body: 'ينقل عامل التوصيل الطلبية عبر 4 حالات (delivery_progress): «قيد التجهيز» (preparing) ← «خرج للتوصيل» (out_for_delivery) ← «تم التسليم» (delivered) أو «تعذر التسليم / مؤجلة» (delivery_failed) مع إجبارية ذكر سبب لا يقل عن 3 أحرف وإشعار فوري للإدارة.',
      },
      {
        lead: 'تجميع المبيعات المُسلّمة لكل مؤسسة مع الدفع المستقل',
        body: 'بعد وصول الطلبيات لحالة «تم التسليم» في تبويب «طلبيات القارورات الجديدة»، تتجمع عمليات الشراء المتكررة لنفس المؤسسة في مربع موحّد واحد، وتبقى كل عملية غير مدفوعة بزرّين مستقلّين («تحديد المبلغ المطلوب» و«تأكيد الدفع») مع حماية إلغاء التسليم بعد الدفع.',
      },
      {
        lead: 'العزل المالي الكامل والسجل الزمني',
        body: 'تُحسب مؤشرات بيع القارورات (المحصّل، غير المدفوع، وعدد القارورات المباعة) حسب الفترات (اليوم، أسبوع، شهر، 6 أشهر، سنة، الكل) بمعزل تام عن مالية الصيانة، مع تسجيل كل حدث في جدول cylinder_order_logs.',
      },
    ]);

    // =========================================================================
    // CHAPTER 6: MAINTENANCE PDF REPORTS & GROUPED COMPLAINTS
    // =========================================================================
    y = drawChapterHeader(
      y,
      '6',
      'تقارير الصيانة الرسمية (PDF + Gmail) ونظام الشكاوى المجمّعة',
      'آليتان موثقتان للتوثيق التقني الرسمي بعد الصيانة ولمتابعة ملاحظات وشكاوى المؤسسات بعد التسليم.'
    );

    y = drawSubHeading(y, '6.1 دورة حياة تقرير الصيانة الرسمي (maintenance_reports)', C.redDark);
    y = drawBulletList(y, [
      {
        lead: 'الأهلية والتوقيت المسموح',
        body: 'تنشئ الإدارة التقرير من داخل بطاقة طلب الصيانة بدءاً من مرحلة «تتم الصيانة» (in_maintenance) وحتى «تم التسليم» (delivered)، ويُقفل إنشاء التقرير أو تعديله بمجرد تأكيد الدفع أو تعطيل الطلب.',
      },
      {
        lead: 'مكوّنات التقرير التقنية',
        body: 'يشمل اختيار وتحديد كمية 4 قطع غيار مستبدلة: الخرطوشة (cartridge)، الخرطوم (hose)، الفم (nozzle)، والبوق (horn)، بالإضافة إلى خانة وعدد القارورات غير الصالحة للخدمة (unserviceable_enabled / unserviceable_count).',
      },
      {
        lead: 'المعاينة، التوليد، الإرسال عبر Gmail والأرشفة الدائمة',
        body: 'تحفظ الإدارة المسودة (draft) بضغط «تأكيد التقرير»، وعند الإرسال يولّد الخادم ملف PDF رسمياً A4 متضمناً الشعار ورمز التقرير (RPT-...)، ويرسله مرفقاً لبريد المؤسسة عبر Gmail SMTP. ولا يُعلّم التقرير كـ «مُرسل» (sent) ولا يُحفظ نهائياً في data/reports إلا بعد نجاح التسليم البريدي الفعلي لمنع التكرار أو الضياع.',
      },
      {
        lead: 'تبويب «تقارير الصيانة» المستقل',
        body: 'يعرض التقارير المرسلة مجمّعة حسب المؤسسة، قابلة للبحث بالاسم أو الهاتف أو الرقم التسلسلي، مع شارة تنبيه للتقارير غير المقروءة (admin_seen_at)، ومعاينة فورية داخل المتصفح (inline) وتنزيل مباشر بالاسم العربي الدقيق.',
      },
    ]);

    y = drawSubHeading(y, '6.2 نظام الشكاوى والملاحظات المجمّعة (company_complaints)', C.redDark);
    y = drawBulletList(y, [
      {
        lead: 'تجميع الشكاوى وحق الإرسال بعد التسليم فقط',
        body: 'يُمنع إرسال أي شكوى من الخادم قبل إتمام أول عملية تسليم فعلية (صيانة أو شراء قارورات). وتظهر شكاوى المؤسسة الواحدة مجمّعة في مربع واحد داخل تبويب «الشكاوى والملاحظات» مرتبة مع التوقيت الدقيق لكل شكوى.',
      },
      {
        lead: 'الحل الفردي الآمن والانتقال التلقائي لقيد المعالجة',
        body: 'تملك كل شكوى مفتوحة زر حل مستقل يفتح نافذة تأكيد واضحة (حفظ الحل ✅ / تراجع وإلغاء 🚫). وفور تأكيد الحل، تتبدل حالة الشكوى وتنتقل الصفحة تلقائياً إلى فلتر «قيد المعالجة» مع إظهار رقم هاتف المؤسسة كزر اتصال أخضر على الموبايل ونص عادي للنسخ على الحاسوب.',
      },
    ]);

    // =========================================================================
    // CHAPTER 7: OVERDUE PAYMENTS (>3 DAYS), GMAIL MAILER & 4 CUSTOM SOUNDS
    // =========================================================================
    y = drawChapterHeader(
      y,
      '7',
      'تنبيهات تأخر الدفع (> 3 أيام)، البريد التلقائي (Gmail) والأصوات الـ 4',
      'رقابة مالية ذكية على مستحقات القطاع الخاص، مع منظومة مراسلة بريدية ثنائية اللغة وأربع نغمات تنبيه فورية.'
    );

    y = drawSubHeading(y, '7.1 مراقبة تأخر الدفع للمؤسسات الخاصة (> 72 ساعة)', C.redDark);
    y = drawBulletList(y, [
      {
        lead: 'الشرط التلقائي للمراقبة (كل 60 ثانية)',
        body: 'يراقب الخادم آلياً كل فواتير الصيانة وطلبيات القارورات الجديدة الخاصة بمؤسسات القطاع الخاص (private) التي بقيت مُسلّمة بدون دفع لأكثر من 3 أيام (72 ساعة).',
      },
      {
        lead: 'محتوى التنبيه وإجراء التذكير الفردي عبر Gmail',
        body: 'يبث الخادم إشعار payment_overdue:alert يحمل اسم المؤسسة، الولاية، رقم الهاتف، والمبلغ المطلوب بالدينار. وتجد الإدارة داخل الإشعار زر «تذكير المؤسسة» الذي يرسل رسالة بريد احترافية عاجلة مرة واحدة فقط (بحماية صارمة في الخادم والواجهة ضد إعادة الإرسال)، ويسجّل العملية في «سجل إرسال تذكيرات الدفع» تحت تبويب «السجلات والنسخ».',
      },
    ]);

    y = drawSubHeading(y, '7.2 جميع قوالب البريد التلقائي (Gmail / SMTP)', C.redDark);
    y = drawRtlTable(
      y,
      [
        { header: 'نوع الرسالة', width: 120, isBold: true },
        { header: 'الموضوع والجهة', width: 165 },
        { header: 'السجل والأرشيف في القاعدة', width: 230 },
      ],
      [
        ['1. تفعيل حساب المؤسسة', 'عند قبول طلب تسجيل المؤسسة بالبيانات المولّدة', 'ثنائية اللغة (عربي/فرنسي) + تُحفظ في جدول email_dispatches.'],
        ['2. تحديث بيانات الدخول', 'عند إعادة توليد كلمة مرور مؤسسة من لوحة الإدارة', 'إشعار أمني بإلغاء البيانات السابقة + حفظ في email_dispatches.'],
        ['3. تقرير الصيانة الرسمي', 'من طلب الصيانة بإرفاق ملف PDF التقني', 'يتطلب نجاح SMTP فعلياً ليؤرشف التقرير كمرسل (sent) في data/reports.'],
        ['4. تذكير تأخر الدفع', 'من تنبيه تأخر دفع المؤسسة الخاصة (> 3 أيام)', 'إرسال لمرة واحدة فقط + أرشفة مفصّلة في payment_reminder_dispatches.'],
      ],
      C.darkBar,
      7.7
    );

    y = drawSubHeading(y, '7.3 منظومة الأصوات الفورية الـ 4 (Web Audio API + HTMLAudio)', C.redDark);
    y = drawRtlTable(
      y,
      [
        { header: 'اسم الملف الصوتي', width: 165, isMono: true },
        { header: 'الحدث المُشغّل', width: 140, isBold: true },
        { header: 'الآلية التقنية والانضباط', width: 210 },
      ],
      [
        ['shopify-order.mp3', 'طلب جديد / حساب جديد / إسناد عامل', 'فك تشفير مسبق في AudioContext مع بديل HTMLAudio، ويعمل مع WebSocket لحظياً.'],
        ['periodic-alert.mp3', 'تنبيه موعد الصيانة الدورية (قبل 4 أيام)', 'يعمل تلقائياً عند رصد الاستحقاق من الخادم وبث إشعار periodic_due للإدارة.'],
        ['complaint-alert.mp3', 'وصول ملاحظة أو شكوى جديدة من مؤسسة', 'تنبيه صوتي مخصص عند بث الحدث complaint:created للإدارة.'],
        ['payment-overdue-alert.mp3', 'تأخر دفع مؤسسة خاصة لأكثر من 3 أيام', 'نغمة إنذار مميزة عند بث الحدث payment_overdue:alert (مع حذف أدوات التجربة المؤقتة نهائياً).'],
      ],
      C.redDark,
      7.7
    );

    // =========================================================================
    // CHAPTER 8: EMPLOYEE PORTAL & FINANCIAL ISOLATION
    // =========================================================================
    y = drawChapterHeader(
      y,
      '8',
      'بوابة العمال الميدانيين ومنظومة العزل الأمني للمعطيات',
      'واجهة ميدانية خفيفة وسريعة للعامل على الهاتف الذكي، مع حجب تام لأي بيانات مالية أو أسعار أو معلومات إدارية حساسة.'
    );

    y = drawBulletList(y, [
      {
        lead: 'المهام المسندة حصرياً وإشعاراتها الفورية',
        body: 'يرى العامل فقط عمليات الصيانة وطلبيات توصيل القارورات المُسندة إليه، مصنّفة بين «النشطة» و«الكل» مع ترقيم صفحات، ويتلقى نغمة تنبيه لحظية فور إسناد مهمة جديدة له من الإدارة.',
      },
      {
        lead: 'تنفيذ الصيانة الميدانية وتأكيد العدد الحقيقي',
        body: 'ينقل العامل الطلب بالتسلسل: من «بانتظار الجمع» ← «تم الجمع» (مع إلزامية إدخال العدد الحقيقي الفعلي) ← «تتم الصيانة» ← «اكتملت الصيانة» ← «تم التسليم»؛ ويمكنه تعديل العدد الحقيقي قبل إغلاق الدفع، أو التراجع مرحلة واحدة قبل الدفع فقط.',
      },
      {
        lead: 'تنفيذ توصيل القارورات الجديدة',
        body: 'يستعرض العامل تفاصيل الأصناف والكميات المطلوبة وعنوان وهاتف المؤسسة، ويحدّث تقدم التوصيل (قيد التجهيز، خرج للتوصيل، تم التسليم، أو تعذر التسليم مع تدوين السبب).',
      },
      {
        lead: 'العزل الأمني الصارم في الخادم (Zero Financial Exposure)',
        body: 'تجرد استعلامات SQL في مسارات employeeRoutes بالكامل أي حقل مالي (amount_dzd، unit_price_dzd، line_total_dzd، total_amount_dzd، payment_status) وكذلك أرقام الشاحنات والملاحظات الداخلية السرية للإدارة، مع دعم تذكر الجهاز (400 يوم + WebCrypto).',
      },
    ]);

    // =========================================================================
    // CHAPTER 9: 11 ADMIN DASHBOARD SECTIONS + PINNED BAR + TEST WIZARD
    // =========================================================================
    y = drawChapterHeader(
      y,
      '9',
      'لوحة القيادة الإدارية (11 قسماً متكاملاً)، الشريط المثبّت، ومحاكي الاختبار',
      'قيادة مركزية كاملة للمنصة عبر 4 مجموعات تنقل رئيسية وشريط علوي مثبّت لا يختفي أثناء التمرير.'
    );

    y = drawRtlTable(
      y,
      [
        { header: 'القسم', width: 105, isBold: true },
        { header: 'المجموعة', width: 88 },
        { header: 'كافة الأدوات والوظائف والمؤشرات المتاحة داخل القسم', width: 322 },
      ],
      [
        ['1. الرئيسية والمالية', 'القيادة والمالية', 'مؤشرات الأداء (المؤسسات، الصيانات النشطة، المنتهية، الطلبات المعلقة)، الإيرادات المحصّلة وغير المدفوعة حسب الفترة، تنبيهات الصيانة الدورية وتحويلها، وتنبيهات تأخر الدفع (> 3 أيام).'],
        ['2. الصيانات', 'العمليات والمبيعات', 'فلترة وتتبع المراحل الـ 6، إنشاء طلب من الإدارة، تعيين العامل والشاحنة، تعديل العدد الحقيقي، فتح نموذج تقرير الصيانة PDF، التجمع التلقائي للعمليات المُسلّمة لكل مؤسسة، وأزرار تحديد المبلغ وتأكيد الدفع الفردي، مع تعطيل/حذف للسلة.'],
        ['3. طلبيات القارورات الجديدة', 'العمليات والمبيعات', 'إحصائيات ومالية القارورات المعزولة حسب الفترة، إدارة الكتالوج (11 صنفاً) وتفعيل الخدمة، مراجعة الطلبيات المعلقة وتعيين عامل التوصيل أو الرفض، وتجمع المبيعات المُسلّمة لكل مؤسسة مع تحكم دفع فردي.'],
        ['4. طلبات الحسابات', 'الشركاء والموارد', 'مراجعة المؤسسات المسجّلة حديثاً، القبول مع التوليد الآلي للحساب وإرسال Gmail تلقائياً، الرفض مع السبب، أو إعادة الطلب للمراجعة.'],
        ['5. المؤسسات', 'الشركاء والموارد', 'دليل المؤسسات الشامل، إضافة/تعديل البيانات، حقل «الملاحظات السرّية للإدارة فقط»، تصنيف الزبون الدائم، تفعيل/تعطيل الحساب، كشف كلمات المرور المشفّرة (بكود الكشف)، إعادة توليد البيانات وإرسالها، أو النقل للسلة.'],
        ['6. إدارة العمال', 'الشركاء والموارد', 'إنشاء وتعديل وتعطيل حسابات العمال الميدانيين، مراقبة المهام النشطة وسجل النشاط الزمني الكامل لكل عامل، كشف أو إعادة توليد كلمة المرور، أو الحذف للسلة.'],
        ['7. الشاحنات', 'الشركاء والموارد', 'إدارة أسطول الشاحنات (رقم تسلسلي، رقم الشاحنة، العلامة، الاسم، اللوحة) وربطها بأوامر الصيانة قبل قفل التعيين عند مرحلة «تتم الصيانة».'],
        ['8. البيانات المحذوفة', 'الحماية والنظام', 'سلة محذوفات محمية للمؤسسات، أوامر الصيانة، طلبيات القارورات، والعمال؛ تتيح الاسترجاع الآمن أو الحذف النهائي الدائم بكود حذف سري منفصل.'],
        ['9. الشكاوى والملاحظات', 'الحماية والنظام', 'تجميع شكاوى كل مؤسسة في مربع واحد، مرشحات الحالة (مفتوحة / قيد المعالجة)، زر اتصال مباشر على الهاتف، وزر حل مستقل محمي بنافذة التأكيد والانتقال التلقائي.'],
        ['10. تقارير الصيانة', 'الحماية والنظام', 'أرشيف التقارير الرسمية المُرسلة مجمّعاً لكل مؤسسة، بحث بالاسم أو الهاتف أو الرقم التسلسلي، تصفير عداد غير المقروء، معاينة PDF داخل الصفحة أو تنزيله بالاسم العربي.'],
        ['11. السجلات والنسخ', 'الحماية والنظام', 'سجل إرسال بيانات المؤسسات، سجل إرسال تذكيرات الدفع (> 3 أيام)، مراقبة صحة الخادم المباشرة، إدارة وتدوير رمز الكشف وكود الحذف، النسخ الاحتياطي وتنزيله، تحميل التقرير النهائي PDF، وتصدير أرشيف المشروع tar.gz.'],
      ],
      C.redDark,
      7.4
    );

    y = drawBulletList(y, [
      {
        lead: 'الشريط العلوي المثبّت (Fixed Header)',
        body: 'مثبّت أعلى الشاشة (fixed top-0 inset-x-0 z-40) مع حيز تعويضي متطابق، يضم زر القائمة على الموبايل، الشعار، تبديل اللغة، الوضع الصباحي/الداكن، جرس الإشعارات الفورية مع تصنيفها وقراءتها، وزر تشغيل محاكي الاختبار.',
      },
      {
        lead: 'محاكي الاختبار التفاعلي (AdminTestWizardModal)',
        body: 'معالج من 5 خطوات داخل لوحة الإدارة يمكّن المدير من تسجيل مؤسسة تجريبية حقيقية، محاكاة دورة الصيانة الـ 6 مراحل أو دورة شراء وتوصيل القارورات، مراقبة السجل الزمني اللحظي عبر الأدوار الثلاثة، ثم حذف جميع بيانات الاختبار نهائياً بضغطة زر.',
      },
    ]);

    // =========================================================================
    // CHAPTER 10: DATABASE (20 TABLES / 46 INDEXES) & WEBSOCKET ARCHITECTURE
    // =========================================================================
    y = drawChapterHeader(
      y,
      '10',
      'قاعدة البيانات الكاملة (20 جدولاً و46 فهرساً) والمزامنة عبر WebSocket',
      'مخزن بيانات موثوق يعتمد على SQLite (node:sqlite) بوضع WAL (Write-Ahead Logging) مع تفعيل القيود المرجعية والمعاملات الذرية BEGIN IMMEDIATE.'
    );

    y = drawSubHeading(y, '10.1 قائمة الجداول الـ 20 الكاملة ووظائفها', C.redDark);
    y = drawRtlTable(
      y,
      [
        { header: 'الجدول (Table)', width: 142, isMono: true },
        { header: 'النطاق', width: 80, isBold: true },
        { header: 'الدور التفصيلي والقيود داخل المنصة', width: 293 },
      ],
      [
        ['users', 'الهوية والحسابات', 'حسابات الأدوار الثلاثة (admin / company / employee)، التجزئة scrypt، خزنة كلمة المرور AES، الحالة والحذف اللين.'],
        ['sessions', 'الجلسات', 'جلسات الدخول النشطة بتجزئة SHA-256، تنتهي بعد 7 أيام للإدارة و400 يوم للمؤسسات والعمال.'],
        ['company_remember_tokens', 'تذكر الدخول', 'توكنات «تذكرني» الدوارة الخاصة بالمؤسسات مرتبطة بمعرّف الجهاز المرجعي لمدة 400 يوم.'],
        ['employee_remember_tokens', 'تذكر الدخول', 'توكنات «تذكرني» الدوارة الخاصة بالعمال الميدانيين لمدة 400 يوم.'],
        ['device_remember_keys', 'تشفير الأجهزة', 'المفاتيح العمومية (ECDSA JWK) لميزة الدخول الآمن عبر أجهزة المستخدمين بدون كشف المفتاح الخاص.'],
        ['device_auth_challenges', 'تشفير الأجهزة', 'تحديات Nonce المؤقتة أحادية الاستخدام للتحقق التشفيري من توقيع الجهاز عند الدخول السريع.'],
        ['companies', 'الشركاء', 'ملفات المؤسسات (public/private)، الولاية، الهاتف، البريد، شريحة القارورات، حالة الاعتماد، الزبون الدائم، والملاحظات السرّية للإدارة.'],
        ['trucks', 'الأسطول', 'الشاحنات المسجّلة للإدارة (seq_number، truck_number، brand، name، plate_number) والربط بعمليات الصيانة.'],
        ['orders', 'الصيانة', 'عمليات الصيانة، المراحل الـ 6، العدد التقريبي والحقيقي، قفل التعيين، المبالغ والدفع، التواريخ الدورية، وتعطيل/حذف السلة.'],
        ['order_status_logs', 'سجل الصيانة', 'الأثر الزمني الكامل لكل انتقال مرحلة، التراجع، تعديل العدد الحقيقي، أو الإلغاء، مع اسم المنفّذ ودوره وتوقيته.'],
        ['maintenance_reports', 'تقارير الصيانة', 'تقارير الصيانة التقنية، القطع المستبدلة JSON، غير الصالحة للخدمة، اسم ومسار PDF الدائم، وحالة الإرسال والقراءة.'],
        ['cylinder_catalog', 'كتالوج البيع', 'الكتالوج الديناميكي للأصناف الـ 11 (بودرة، CO2، ماء)، الأسعار بالدينار، وحالة التوفر.'],
        ['cylinder_orders', 'مبيعات القارورات', 'طلبيات القارورات الجديدة، المراجعة، تعيين عامل التوصيل، تقدم التوصيل (4 مراحل)، الدفع، والسبب عند التعذر/الرفض.'],
        ['cylinder_order_items', 'تفاصيل الطلبية', 'سطور الأصناف لكل طلبية قارورات مع تجميد سعر الوحدة والكمية وإجمالي السطر لحظة الطلب (ON DELETE CASCADE).'],
        ['cylinder_order_logs', 'سجل القارورات', 'سجل التدقيق الزمني الكامل لتأكيد/رفض/تحديث توصيل/دفع كل طلبية قارورات جديدة.'],
        ['company_complaints', 'الشكاوى', 'ملاحظات وشكاوى المؤسسات بعد التسليم، حالة الشكوى (open / resolved)، وبيانات وتوقيت المسؤول عن الحل.'],
        ['email_dispatches', 'سجل البريد', 'أرشيف كل المراسلات البريدية (تفعيل، تحديث دخول، تقارير صيانة PDF) مع وضع الإرسال والحالة.'],
        ['payment_reminder_dispatches', 'تذكيرات الدفع', 'سجل خاص لإرسال تذكيرات تأخر الدفع (> 3 أيام) لضمان إرسال رسالة واحدة فقط وتوثيق المبلغ والعملية.'],
        ['notifications', 'الإشعارات', 'تنبيهات المنصة اللحظية للإدارة (company_request، maintenance_request، periodic_due، system) مع بيانات JSON وصفية.'],
        ['app_settings', 'إعدادات النظام', 'إعدادات تشغيلية مشفّرة وحرجة (تفعيل بيع القارورات، تجزئة رمز الكشف، تجزئة كود الحذف، وبصمة مزامنة الأدمن).'],
      ],
      C.darkBar,
      7.4
    );

    y = drawSubHeading(y, '10.2 الفهارس الـ 46 وهندسة WebSocket اللحظية', C.redDark);
    y = drawBulletList(y, [
      {
        lead: '46 فهرساً للسرعة ومنع التضارب الذري',
        body: 'تضم القاعدة 46 فهرساً محكماً؛ من أبرزها الفهرس الفريد idx_orders_one_active_per_company (يمنع وجود أكثر من طلب صيانة نشط لنفس المؤسسة)، الفهرس idx_cylinder_orders_one_pending_per_company (يمنع طلبية معلقة ثانية)، وفهرس idx_orders_periodic_due الجزئي لتسريع استعلام الصيانات الدورية المستحقة.',
      },
      {
        lead: 'بنية WebSocket (/ws) وقنوات البث الموجّهة',
        body: 'تحقق من تطابق الأصل (CSWSH Shield)، سقف 1000 اتصال إجمالي و20 لكل IP، مصادقة عبر HttpOnly Cookie أو إطار مصادقة مؤقت لـ iFrame خلال 5 ثوانٍ، نبضات فحص (Ping/Pong) كل 30 ثانية لطرد الجلسات المُلغاة أو المعطّلة فوراً، وبث معزول: broadcastToAdmins، broadcastToCompany، broadcastToAllCompanies، وكذلك broadcastToEmployee.',
      },
    ]);

    // =========================================================================
    // CHAPTER 11: CYBERSECURITY & DATA PROTECTION
    // =========================================================================
    y = drawChapterHeader(
      y,
      '11',
      'المنظومة الأمنية السيبرانية الشاملة والخصوصية',
      'حماية متعددة الطبقات تغطي التوثيق، التشفير، الشبكة، مسارات API، والملفات.'
    );

    y = drawCardGrid2Col(y, [
      {
        title: 'تجزئة كلمات المرور (scrypt) والحماية التوقيتية',
        body: 'تجزئة غير متزامنة بـ scrypt مع Salt عشوائي 16 بايت، مقارنة ثابتة الزمن timingSafeEqual، وتنفيذ بصمة وهمية (DUMMY_PASSWORD_HASH) عند غياب المستخدم لمنع كشف الحسابات عبر زمن الاستجابة.',
        accent: C.red,
      },
      {
        title: 'خزنة التشفير AES-256-GCM ومفاتيح WebCrypto',
        body: 'تُحفظ كلمات المرور القابلة للكشف الإداري مشفّرة بـ AES-256-GCM (IV + AuthTag) عبر CREDENTIAL_VAULT_SECRET أو مفتاح محلي (0600)، وتعمل مفاتيح الأجهزة بـ ECDSA P-256 غير قابلة للاستخراج.',
        accent: C.darkBar,
      },
      {
        title: 'التحكم في الوصول وحماية CSRF وهجمات XSS',
        body: 'تحقق خادمي من الجلسة والدور والملكية في كل مسار، وساطة CSRF لحماية كل طلبات التعديل، ترويسات Content-Security-Policy وترويسة X-Content-Type-Options: nosniff، وترميم المخرجات HTML.',
        accent: C.blue,
      },
      {
        title: 'معدل الطلبات (Rate Limiting) وحماية الملفات',
        body: 'تقييد محاولات الدخول (60 لكل IP) وقفل الحساب بعد 25 محاولة فاشلة خلال 15 دقيقة، وتقييد العمليات الحساسة والتقارير، مع منع Path Traversal والتحقق الصارم من أسماء ملفات النسخ الاحتياطي وتقارير PDF.',
        accent: C.emerald,
      },
    ]);

    y = drawBulletList(y, [
      {
        lead: 'فصل صلاحيات الكشف والحذف النهائي',
        body: 'يتطلب كشف كلمات المرور المولّدة إدخال «رمز الكشف» (reveal_secret_hash)، كما يتطلب الحذف الدائم من سلة المحذوفات إدخال «كود الحذف» (delete_confirm_code_hash)، مع إمكانية تدوير وتغيير كل كود منهما مباشرة من تبويب «السجلات والنسخ».',
      },
    ]);

    // =========================================================================
    // CHAPTER 12: MONITORING, BACKUPS, PROJECT EXPORT & OPERATIONS
    // =========================================================================
    y = drawChapterHeader(
      y,
      '12',
      'المراقبة الصحية، النسخ الاحتياطي، التصدير التام للمشروع، والتشغيل',
      'تشغيل مستمر بدون توقف مع أدوات صيانة ومراقبة ذاتية واستعادة كاملة للبيانات والكود المصدري.'
    );

    y = drawBulletList(y, [
      {
        lead: 'المراقبة الصحية اللحظية (/api/health و/api/admin/monitoring)',
        body: 'تتبع دائم لصحة SQLite، استهلاك الذاكرة ومدة التشغيل، عدد اتصالات WebSocket النشطة، إحصاء الاستعلامات البطيئة (>= 50ms)، أخطاء الخلفية والخادم، ومحاولات الدخول الفاشلة؛ مع طبقة كاش ذكية (adminCache) تسرّع لوحة الإدارة وتُفرَّغ فور أي تغيير.',
      },
      {
        lead: 'النسخ الاحتياطي الآمن كل 12 ساعة (VACUUM INTO)',
        body: 'ينشئ الخادم نسخة احتياطية ذرية كاملة دون قفل المستخدمين داخل مجلد data/backups باسم backup-YYYY...db كل 12 ساعة (أو يدوياً في أي لحظة)، مع الاحتفاظ التلقائي بآخر 20 نسخة وحذف الأقدم وتنزيل آمن لها.',
      },
      {
        lead: 'المهام الدورية في الخلفية (Background Intervals)',
        body: 'فحص استحقاق الصيانات الدورية (6 أشهر / 4 أيام) وتنبيهات تأخر دفع المؤسسات الخاصة (> 3 أيام) كل 60 ثانية؛ تنظيف الجلسات وتوكنات التذكر وتحديات الأجهزة المنتهية كل 30 دقيقة؛ وأخذ نسخة احتياطية كل 12 ساعة.',
      },
      {
        lead: 'تصدير أرشيف المشروع الكامل (tar.gz)',
        body: 'تصدير فوري لنسخة مطابقة للمشروع والخادم وقاعدة البيانات وتقارير PDF والملف النهائي بعد تنفيذ PRAGMA wal_checkpoint(TRUNCATE) لضمان تضمين أحدث المعاملات، مع استبعاد صارم لملفات الأسرار (.env*، .vault.key، node_modules، dist) لمنع تسريب أي مفاتيح خاصة.',
      },
      {
        lead: 'التقرير النهائي المحدّث ديناميكياً (هذا المستند)',
        body: 'يُنشأ هذا التقرير ديناميكياً عبر محرك PDFKit بالخطوط العربية الرسمية IBMPlexSansArabic وخطوط JetBrainsMono عند طلبه من مسار /api/admin/platform-report-pdf، مع تحديث النسخة المحفوظة في docs/SERVICE_EXTINCTEURS_EST_Final_Platform_Report.pdf تلقائياً في كل تنزيل.',
      },
    ]);

    // Global Footer across all pages
    const range = doc.bufferedPageRange();
    const todayDmy = (() => {
      const dz = new Date(Date.now() + 60 * 60 * 1000);
      const dd = String(dz.getUTCDate()).padStart(2, '0');
      const mm = String(dz.getUTCMonth() + 1).padStart(2, '0');
      const yyyy = dz.getUTCFullYear();
      return `${dd}/${mm}/${yyyy}`;
    })();

    for (let i = range.start; i < range.start + range.count; i += 1) {
      doc.switchToPage(i);
      doc.save();
      doc
        .moveTo(M, FOOTER_Y - 6)
        .lineTo(RIGHT_X, FOOTER_Y - 6)
        .lineWidth(0.6)
        .strokeColor('#CBD5E1')
        .stroke();
      doc.restore();

      doc.font(FONTS.monoMedium).fontSize(7.4).fillColor(C.muted);
      doc.text(`Page ${i + 1} / ${range.count}  ·  ${todayDmy}`, M, FOOTER_Y, {
        width: 145,
        align: 'left',
        lineBreak: false,
      });

      doc.font(FONTS.arRegular).fontSize(7.4).fillColor(C.muted);
      drawRtlSingleLine(
        doc,
        'المقر الرئيسي: قسنطينة (7 ولايات) · الدليل الشامل لمنصة SERVICE EXTINCTEURS EST',
        RIGHT_X,
        FOOTER_Y - 1
      );
    }

    doc.end();
  });
}

export async function writeFinalPlatformReportPdf(): Promise<string> {
  const docsDir = path.resolve(process.cwd(), 'docs');
  fs.mkdirSync(docsDir, { recursive: true });
  const targetPath = path.join(docsDir, 'SERVICE_EXTINCTEURS_EST_Final_Platform_Report.pdf');
  const buf = await generateFinalPlatformReportPdf();
  fs.writeFileSync(targetPath, buf);
  return targetPath;
}
