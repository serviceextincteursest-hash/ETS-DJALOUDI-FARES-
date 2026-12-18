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
        Title: 'ETS DJALOUDI FARES — SERVICE EXTINCTEURS EST — المرجع الهندسي والتشغيلي الشامل للمنصة',
        Author: 'ETS DJALOUDI FARES — SERVICE EXTINCTEURS EST',
        Subject: 'الدليل الشامل والتفصيلي لكافة مكونات وخصائص المنصة (آخر إصدار) — قسنطينة، الجزائر',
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
      subtitle?: string,
      minFollowingHeight = 85
    ): number => {
      const needed = (subtitle ? 70 : 48) + minFollowingHeight;
      let y = ensureSpace(curY, needed);
      if (y > M + 6) y += 6;

      doc.save();
      doc.roundedRect(M, y, CW, 30, 7).fill(C.redTint);
      doc.roundedRect(RIGHT_X - 5, y + 4, 5, 22, 2.5).fill(C.red);
      doc.restore();

      doc.font(FONTS.arBold).fontSize(11.6).fillColor(C.redDark);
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
      doc.font(FONTS.arBold).fontSize(10.1).fillColor(accent);
      drawRtlSingleLine(doc, title, RIGHT_X - 13, y + 1);
      return y + 19;
    };

    const drawBulletList = (
      startY: number,
      items: Array<{ lead: string; body: string }>,
      fontSize = 8.8,
      dotColor = C.red,
      itemGap = 3.5,
      lineGap = 2.3
    ): number => {
      let y = startY;
      for (const item of items) {
        const text = `${item.lead}: ${item.body}`;
        doc.font(FONTS.arRegular).fontSize(fontSize);
        const h = measureWrappedHeight(doc, text, CW - 18, lineGap);
        y = ensureSpace(y, h + 6);

        doc.save();
        doc.circle(RIGHT_X - 5, y + 5.8, 2).fill(dotColor);
        doc.restore();

        doc.font(FONTS.arRegular).fontSize(fontSize).fillColor(C.ink);
        y = drawRtlParagraph(doc, text, RIGHT_X - 14, y, CW - 18, lineGap);
        y += itemGap;
      }
      return y;
    };

    const drawCalloutBox = (
      startY: number,
      title: string,
      items: Array<{ lead: string; body: string }>,
      colors: { bg: string; border: string; titleColor: string; dotColor: string }
    ): number => {
      doc.font(FONTS.arRegular).fontSize(8.5);
      let contentH = 30;
      for (const item of items) {
        contentH += measureWrappedHeight(doc, `${item.lead}: ${item.body}`, CW - 34, 2.2) + 4;
      }
      const totalH = contentH + 8;
      const y = ensureSpace(startY, totalH + 6);

      doc.save();
      doc.roundedRect(M, y, CW, totalH, 8).fillAndStroke(colors.bg, colors.border);
      doc.restore();

      doc.font(FONTS.arBold).fontSize(9.8).fillColor(colors.titleColor);
      drawRtlSingleLine(doc, title, RIGHT_X - 12, y + 9);

      let cy = y + 27;
      for (const item of items) {
        const line = `${item.lead}: ${item.body}`;
        doc.save();
        doc.circle(RIGHT_X - 14, cy + 5.5, 1.8).fill(colors.dotColor);
        doc.restore();
        doc.font(FONTS.arRegular).fontSize(8.5).fillColor(C.ink);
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

        doc.font(FONTS.arRegular).fontSize(8.3);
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

          doc.font(FONTS.arBold).fontSize(9.2).fillColor(card.accent || C.redDark);
          drawRtlSingleLine(doc, card.title, x + colW - 11, y + 8);

          doc.font(FONTS.arRegular).fontSize(8.3).fillColor(C.ink2);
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
      fontSize = 7.8
    ): number => {
      const padX = 7;
      const headerH = 22;

      const sumW = columns.reduce((acc, c) => acc + c.width, 0);
      const scale = CW / sumW;
      const cols = columns.map((c) => ({ ...c, width: c.width * scale }));

      const drawHeader = (hy: number): number => {
        doc.save();
        doc.roundedRect(M, hy, CW, headerH, 4).fill(headerColor);
        doc.restore();

        let curRight = RIGHT_X;
        doc.font(FONTS.arBold).fontSize(8.2).fillColor('#FFFFFF');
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
        return Math.max(maxH + 9, 20.5);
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
    // PAGE 1: COVER, EXECUTIVE KPIS & MASTER INDEX (LATEST PLATFORM EDITION)
    // =========================================================================
    drawPageFrame();

    let y = 32;
    if (assets.logoMark) {
      doc.image(assets.logoMark, RIGHT_X - 48, y, { fit: [48, 48] });
    }

    doc.save();
    doc.roundedRect(M, y + 4, 140, 28, 7).fill(C.red);
    doc.restore();
    doc.font(FONTS.arBold).fontSize(8.9).fillColor('#FFFFFF');
    drawRtlCenteredLine(doc, 'الإصدار المحدّث الشامل', M + 70, y + 11);

    doc.font(FONTS.monoBold).fontSize(14).fillColor(C.red);
    doc.text('ETS DJALOUDI FARES', M + 148, y + 2, {
      width: CW - 204,
      align: 'right',
      lineBreak: false,
    });
    doc.font(FONTS.arRegular).fontSize(8.4).fillColor(C.muted);
    drawRtlSingleLine(
      doc,
      'SERVICE EXTINCTEURS EST — منصة صيانة المطفآت وبيع القارورات والفوترة',
      RIGHT_X - 56,
      y + 23
    );

    y += 56;
    doc.save();
    doc.moveTo(M, y).lineTo(RIGHT_X, y).lineWidth(1.5).strokeColor(C.red).stroke();
    doc.restore();

    y += 12;
    doc.font(FONTS.arBold).fontSize(17.2).fillColor(C.ink);
    drawRtlCenteredLine(doc, 'الخطة الكاملة والمرجع الهندسي والتشغيلي الشامل لمنصة', W / 2, y);
    y += 22;
    doc.font(FONTS.monoBold).fontSize(16.2).fillColor(C.red);
    doc.text('ETS DJALOUDI FARES · SERVICE EXTINCTEURS EST', M, y, { width: CW, align: 'center' });
    y += 23;

    doc.font(FONTS.arRegular).fontSize(8.8).fillColor(C.ink2);
    y = drawRtlParagraph(
      doc,
      'يمثّل هذا المستند أحدث نسخة تفصيلية شاملة لكل مكونات منصة ETS DJALOUDI FARES من الأول إلى الآخر: البنية التقنية، الواجهات والبوابات الثلاث، التغطية الجغرافية للولايات الـ 7، مسارات الصيانة الـ 6 وبيع القارورات الـ 4، منظومة الفواتير الرسمية والأوراق المالية المستقلة (Facture & Proforma) والختم والإمضاء الثلاثي الثبات، تقارير الصيانة، الشكاوى، Gmail، الأصوات، قاعدة البيانات الكاملة (26 جدولاً و 62 فهرساً)، الأمن والمصادقة الثنائية 2FA، وجاهزية Docker و Cloud Run.',
      RIGHT_X - 6,
      y,
      CW - 12,
      2.6
    );

    // Contact bar
    y += 5;
    doc.save();
    doc.roundedRect(M, y, CW, 28, 7).fillAndStroke('#F8FAFC', '#CBD5E1');
    doc.restore();
    doc.font(FONTS.arBold).fontSize(8.1).fillColor(C.ink);
    drawRtlCenteredLine(
      doc,
      'التواصل والمقر: service.extincteurs.est@gmail.com  ·  +213 781 26 79 69  ·  +213 774 10 97 94  ·  07 71 63 39 02  ·  الخروب، قسنطينة',
      W / 2,
      y + 8.5
    );

    // 4 KPI Cards
    y += 36;
    const kpiGap = 10;
    const kpiW = (CW - kpiGap * 3) / 4;
    const kpis = [
      { value: '13', label: 'أقسام لوحة الإدارة' },
      { value: '6 + 4', label: 'مراحل الصيانة والتوصيل' },
      { value: '26 / 62', label: 'جدولاً وفهرساً SQLite' },
      { value: '3 / 7', label: 'بوابات و7 ولايات' },
    ];
    for (let i = 0; i < kpis.length; i += 1) {
      const kpi = kpis[i];
      const x = RIGHT_X - (i + 1) * kpiW - i * kpiGap;
      doc.save();
      doc.roundedRect(x, y, kpiW, 52, 8).fillAndStroke('#FFFFFF', C.redBorder);
      doc.restore();

      doc.font(FONTS.monoBold).fontSize(14).fillColor(C.red);
      doc.text(kpi.value, x, y + 9, { width: kpiW, align: 'center' });

      doc.font(FONTS.arBold).fontSize(7.9).fillColor(C.ink2);
      drawRtlCenteredLine(doc, kpi.label, x + kpiW / 2, y + 32);
    }

    // Master Table of Contents on Cover Page
    y += 62;
    doc.font(FONTS.arBold).fontSize(10).fillColor(C.redDark);
    drawRtlSingleLine(doc, 'فهرس فصول المرجع الشامل — الإصدار الكامل (13 فصلاً تفصيلياً)', RIGHT_X, y);
    y += 16;

    y = drawRtlTable(
      y,
      [
        { header: 'الفصل', width: 56, isBold: true },
        { header: 'عنوان الفصل ونطاق التغطية التفصيلي من الأول إلى الآخر', width: 459 },
      ],
      [
        ['الفصل 1', 'البنية الهندسية، اللغات (AR/FR)، الوضعان الصباحي والداكن، شاشة الترحيب المتحركة، تطبيق PWA وبوابة LandingPortal.'],
        ['الفصل 2', 'التغطية الجغرافية للولايات الـ 7، الخريطة التفاعلية، التحقق من الهواتف والبريد، ودورة قبول المؤسسات.'],
        ['الفصل 3', 'بوابة المؤسسات الزبونة: التسجيل، الدخول بالبصمة التشفيرية، الصيانة، شراء القارورات، السجل والشكاوى.'],
        ['الفصل 4', 'دورة الصيانة الصارمة (6 مراحل)، قفل التعيين، تجميع المُسلّمات، الدفع والفوترة، والصيانة الدورية (6 أشهر).'],
        ['الفصل 5', 'بيع وتوصيل القارورات الجديدة: الكتالوج (11 صنفاً)، التتبع الحي (4 مراحل)، والتحليل المالي الموحّد والمعزول.'],
        ['الفصل 6', 'منظومة الفواتير الرسمية، الأوراق المالية المستقلة (Facture & Proforma)، والختم والإمضاء الثلاثي الثبات.'],
        ['الفصل 7', 'تقارير الصيانة الرسمية (PDF + Gmail) ونظام الشكاوى المجمّعة (مع زر العين للطيّ والتوسيع والحل الفردي).'],
        ['الفصل 8', 'تنبيهات تأخر الدفع (> 3 أيام)، قوالب البريد التلقائي الـ 5 عبر Gmail، والأصوات الفورية الـ 4.'],
        ['الفصل 9', 'بوابة العمال الميدانيين: المهام، إدخال العدد الحقيقي، تقدم التوصيل، والعزل المالي الصارم في الخادم.'],
        ['الفصل 10', 'لوحة القيادة الإدارية الكاملة بأقسامها الـ 13 (4 مجموعات)، الشريط المثبّت، تذاكر PDF، ومحاكي الاختبار.'],
        ['الفصل 11', 'قاعدة البيانات الكاملة (26 جدولاً و 62 فهرساً) ومنظومة البث اللحظي عبر WebSocket.'],
        ['الفصل 12', 'الأمن السيبراني والتشفير: scrypt، AES-256-GCM، المصادقة الثنائية 2FA (TOTP)، WebCrypto، و CSRF.'],
        ['الفصل 13', 'المراقبة الصحية، النسخ الاحتياطي، التصدير، ووضع الطوارئ (PLATFORM_OFFLINE).'],
      ],
      C.darkBar,
      7.35
    );

    // =========================================================================
    // CHAPTER 1: ARCHITECTURE, BRANDING, THEME, BILINGUALISM, PWA & LANDING
    // =========================================================================
    y = addNewPage();
    y = drawChapterHeader(
      y,
      '1',
      'البنية الهندسية، الهوية البصرية، اللغات، وتطبيق الويب التقدمي (PWA)',
      'تعمل المنصة كبنية متكاملة أحادية المنفذ تجمع واجهة React تفاعلية سريعة مع خادم Express، قاعدة بيانات SQLite WAL مدمجة (node:sqlite)، وقناة WebSocket فورية.'
    );

    y = drawSubHeading(y, '1.1 المكدس التقني، الهوية البصرية، واللغتان', C.redDark);
    y = drawCardGrid2Col(y, [
      {
        title: 'الواجهة الأمامية (Frontend SPA)',
        body: 'مبنية بـ React 19 و TypeScript مع Tailwind CSS و Vite، وتستخدم التحميل الكسول (lazyWithRetry) لمحاكاة الاختبار ولوحات العمل، مع دعم حركة الانتقال الموحدة (OrderedStagePanel) واتجاه RTL/LTR تلقائياً.',
        accent: C.red,
      },
      {
        title: 'الخادم الخلفي والمنفذ الموحّد',
        body: 'خادم Node.js 22 LTS وإطار Express يعمل على 0.0.0.0 والمنفذ PORT (افتراضي 3000 في التطوير و 8080 في الحاوية)، مع خدمة الأصول الثابتة المضغوطة، احتفاظ مؤقت بالملفات المتقاعدة أثناء التحديث، وإغلاق آمن.',
        accent: C.darkBar,
      },
      {
        title: 'الثنائية اللغوية الكاملة (AR / FR)',
        body: 'دعم فوري وكامل للغتين العربية والفرنسية عبر قاموس i18n موحّد ومعالج اتجاه النصوص المختلطة (BidiText / bidiText)، ورسائل خادم ثنائية اللغة، ومراسلات Gmail ثنائية اللغة.',
        accent: C.blue,
      },
      {
        title: 'الوضع الصباحي (افتراضياً) والوضع الداكن',
        body: 'يفتح النظام افتراضياً بالوضع الصباحي عبر متغيرات CSS وتنسيقات متباينة للقوائم والنماذج والبطاقات، مع زر تبديل فوري (ThemeToggle) إلى الوضع الداكن وحفظ التفضيل محلياً.',
        accent: C.amber,
      },
    ]);

    y = drawSubHeading(y, '1.2 البوابة الرئيسية، شاشة الترحيب، الأدلة، وتطبيق PWA', C.redDark);
    y = drawBulletList(y, [
      {
        lead: 'واجهة الاستقبال الموحدة (LandingPortal)',
        body: 'تقدم تعريف الشركة، خريطة الولايات السبع (AlgeriaStaticMap)، زر تثبيت التطبيق (PWAInstallButton)، أدلة الاستخدام الرسمية القابلة للتنزيل بصيغتي PDF بالعربية والفرنسية (/guides/service-extincteurs-est-guide-ar.pdf و fr)، نافذة الشروط القانونية (TermsModal)، والتنقل بين 4 أوضاع: الرئيسية، تسجيل مؤسسة، دخول المؤسسات، ودخول العمال.',
      },
      {
        lead: 'شاشة التحميل والترحيب المتحركة (BrandLoadingScreen & CompanyWelcomeSequence)',
        body: 'رسوم متحركة متدرجة لإطفاء الشعلة وإظهار الشعار الرسمي الدائري (brand-emblem.jpeg) وكلمة ETS DJALOUDI FARES بسلاسة بعد تسجيل الدخول.',
      },
      {
        lead: 'بوابة الإدارة المعزولة (AdminLoginGate)',
        body: 'مسار إداري مخفي عن الروابط العامة ومؤمّن بسطح تحقق خادمي (/api/ui/surface-verify) والمصادقة الثنائية TOTP 2FA.',
      },
      {
        lead: 'تطبيق الويب التقدمي (PWA) وتوقيت الجزائر الرسمي',
        body: 'ملف Manifest للتثبيت المستقل (192x192، 512x512، maskable 512x512)، وتخزين الأصول الثابتة والأصوات الـ 4 في Workbox مع إبقاء التنقّل NetworkOnly؛ كما يُعطل Service Worker تلقائياً في نطاقات المعاينة السحابية (*.run.app) لمنع تعليق الجلسات. وتُحسب كافة التواريخ والسجلات بتوقيت الجزائر الرسمي (UTC+1 / Africa/Algiers).',
      },
    ]);

    // =========================================================================
    // CHAPTER 2: 7 APPROVED WILAYAS & REGISTRATION GOVERNANCE
    // =========================================================================
    y = drawChapterHeader(
      y,
      '2',
      'التغطية الجغرافية المعتمدة (7 ولايات) وحوكمة تسجيل المؤسسات',
      'تغطي المنصة حصرياً 7 ولايات في الشرق الجزائري انطلاقاً من المقر الرئيسي بالخروب (ولاية قسنطينة)، مع قواعد إلزامية صارمة على التسجيل والتحقق.'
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
      7.8
    );

    y = drawSubHeading(y, '2.1 قواعد التحقق الصارمة ودورة قبول الحسابات', C.redDark);
    y = drawBulletList(y, [
      {
        lead: 'تصنيف المؤسسات والبيانات الإلزامية',
        body: 'تُصنّف كل مؤسسة إما كقطاع عمومي/حكومي (public) أو قطاع خاص/تجاري (private)، مع إدخال اسم المؤسسة، اسم المسؤول/المدير، رقم التعريف الإحصائي (NIS)، الولاية من القائمة المعتمدة فقط، العنوان الدقيق، رقم الهاتف، والبريد الإلكتروني (مع منع تكرار البريد النشط بفهرس فريد idx_companies_unique_active_email).',
      },
      {
        lead: 'التحقق من رقم الهاتف الجزائري وتطبيع الأرقام',
        body: 'يحوّل النظام تلقائياً الأرقام العربية والفارسية (٠-٩) إلى لاتينية ويزيل المسافات والرموز، ثم يفرض في الخادم والواجهة صيغة هاتف نقال جزائري صحيح مكوّن من 10 أرقام يبدأ بـ 05 أو 06 أو 07.',
      },
      {
        lead: 'شرط الـ 25 قارورة خارج ولاية قسنطينة',
        body: 'داخل ولاية قسنطينة (25) تُقبل الطلبات بأي عدد من القارورات (extinguisher_tier = constantine)؛ أما في الولايات الـ 6 المجاورة فالتسجيل والطلبات تشترط حداً أدنى قدره 25 قارورة (25_plus أو under_25).',
      },
      {
        lead: 'اعتماد الإدارة وإرسال بيانات الدخول تلقائياً',
        body: 'يصل طلب التسجيل بحالة «بانتظار المراجعة» (pending) مع إشعار وصوت طلب جديد للإدارة. عند القبول، يولّد الخادم اسم مستخدم فريداً وكلمة مرور قوية (9 خانات)، يحفظ تجزئتها في scrypt ونسختها المشفرة بـ AES-256-GCM، ويرسلها فورياً عبر Gmail SMTP؛ مع إمكانية الرفض بذكر السبب أو التراجع لإعادة المراجعة.',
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
        lead: 'تذكر الجهاز والدخول السريع بالبصمة التشفيرية (400 يوم)',
        body: 'عند تفعيل «تذكرني»، ينشئ المتصفح زوج مفاتيح غير قابل للاستخراج عبر WebCrypto ECDSA P-256 ويربطه برمز دوّار في ملف تعريف مشفر (HttpOnly Cookie) صالح لـ 400 يوم متجددة تلقائياً، مما يتيح للمؤسسة الدخول السريع بنقرة واحدة مع خيار «نسيان هذا الجهاز».',
      },
      {
        lead: 'البطاقة التعريفية وحالة الزبون الدائم',
        body: 'تعرض الواجهة بيانات المؤسسة الكاملة وولايتها وموعد التدخل التقديري. بمجرد تسليم أول عملية صيانة بنجاح، تكتسب المؤسسة صفة «زبون دائم» (is_permanent_client)، وعندها تتولى الإدارة إنشاء طلبات الصيانة الدورية اللاحقة وتوجيهها.',
      },
      {
        lead: 'طلب صيانة جديدة وقواعد القفل التفاعلي',
        body: 'تدخل المؤسسة العدد التقريبي وأقرب تاريخ انتهاء صلاحية (مع مكوّن ExpiryDateInput الذكي). يفرض الخادم قيداً فريداً (UNIQUE INDEX) يمنع فتح أكثر من طلب صيانة نشط واحد في نفس الوقت. وإذا وُجد طلب جارٍ، تعرض الواجهة سهماً تفاعلياً ينقل المستخدم بسلاسة لمربع التتبع ويهزّ زر المتابعة.',
      },
      {
        lead: 'الإلغاء الهادئ قبل التأكيد',
        body: 'طالما بقي الطلب في المرحلة الأولى (بانتظار التأكيد)، يظهر زر هادئ لإلغاء الطلب مع إمكانية ذكر سبب الإلغاء، فيعطّل الخادم الطلب (is_disabled = 1) ويرسل إشعاراً للإدارة وتحديثاً لحظياً عبر WebSocket.',
      },
      {
        lead: 'شراء القارورات الجديدة والتتبع الحيّ (4 مراحل)',
        body: 'من قسم شراء القارورات الجديدة (CompanyCylinderOrdersView)، تختار المؤسسة الأصناف والكميات من الكتالوج المتاح (إن كانت الخدمة مفعّلة). عند وجود طلبية معلقة أو مؤكدة لم تُسلّم بعد، يمنع الخادم طلبية ثانية (409) وتتحول الواجهة تلقائياً لبطاقة تتبع حيّ تعرض تقدم التوصيل حتى التسليم.',
      },
      {
        lead: 'سجل العمليات، الترقيم، والشكاوى بعد التسليم فقط',
        body: 'تستعرض المؤسسة تاريخ كل العمليات السابقة ومبالغها وتاريخ استحقاق الصيانة الدورية القادم (مع ترقيم صفحات 20/50/100). ولا يُفتح نموذج تقديم ملاحظات أو شكوى (5 إلى 2000 حرف) إلا بعد تسليم أول عملية صيانة أو شراء فعلية (حماية خادم 403 قبل التسليم).',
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
        ['1. بانتظار التأكيد', 'awaiting_confirmation', 'الإدارة / المؤسسة', 'الطلب جديد؛ يمكن للمؤسسة إلغاؤه. لا يظهر للعامل الميداني قبل تأكيد الإدارة وتعيين الفريق.'],
        ['2. بانتظار الجمع', 'awaiting_collection', 'الإدارة / العامل', 'تؤكد الإدارة الطلب وتعيّن العامل والشاحنة من جدول أسطول الشاحنات المسجّل (trucks).'],
        ['3. تم الجمع', 'collected', 'العامل / الإدارة', 'إلزامي: إدخال العدد الحقيقي الفعلي للقارورات (1–100000)؛ وتعديل العدد مسموح قبل الدفع فقط.'],
        ['4. تتم الصيانة', 'in_maintenance', 'العامل / الإدارة', 'قفل التعيين: يُقفل تغيير العامل والشاحنة؛ ويُفتح للإدارة إعداد تقرير الصيانة الرسمي.'],
        ['5. اكتملت الصيانة', 'maintenance_completed', 'العامل / الإدارة', 'اكتملت الصيانة التقنية، القارورات جاهزة للعودة إلى مقر المؤسسة.'],
        ['6. تم التسليم', 'delivered', 'العامل / الإدارة', 'يُسجّل تاريخ التسليم، تتفعّل صفة الزبون الدائم، يُحسب موعد 6 أشهر، وتُفتح الفاتورة والدفع الفردي.'],
      ],
      C.redDark,
      7.6
    );

    y = drawCalloutBox(
      y,
      'التجميع التلقائي للمُسلّمات، الفوترة والدفع، والصيانة الدورية (6 أشهر)',
      [
        {
          lead: 'تجميع عمليات الصيانة المُسلّمة لكل مؤسسة',
          body: 'بمجرد وصول عمليات الصيانة إلى مرحلة «تم التسليم»، تجتمع كافة عمليات المؤسسة الواحدة داخل مربع موحّد واحد في لوحة الإدارة، مع احتفاظ كل عملية غير مدفوعة بأدوات مستقلة: «تحديد المبلغ المطلوب»، «إنشاء/تعديل/إرسال الفاتورة الرسمية»، و«تأكيد الدفع».',
        },
        {
          lead: 'قواعد الدفع والتراجع (Undo) المحمية',
          body: 'لا يُسمح بتأكيد الدفع قبل حالة «تم التسليم» (حماية 409)، ولا يُقبل إغلاق الدفع بدون مبلغ > 0؛ وبمجرد تأكيد الدفع يُقفل التراجع عن الحالة ويُقفل تعديل العدد الحقيقي وتقارير الصيانة للطلب. كما تتيح الإدارة تعطيل/حذف الطلب للسلة الآمنة.',
        },
        {
          lead: 'التصنيف المالي المترابط مع الفواتير',
          body: 'تصنّف لوحة المالية كل عملية مُسلّمة إلى إحدى ثلاث حالات دقيقة: «مدفوعة ومحصّلة» (paid)، أو «مفوترة غير مدفوعة» (unpaid_invoiced: صدرت فاتورتها وأُرسلت ولم تُدفع بعد)، أو «بانتظار الفاتورة» (awaiting_invoice).',
        },
        {
          lead: 'حساب الصيانة الدورية آلياً (6 أشهر + تنبيه قبل 4 أيام)',
          body: 'فور التسليم، يحسب الخادم تاريخ الاستحقاق الدوري بعد 6 أشهر بدقة وتاريخ التنبيه قبل الموعد بـ 4 أيام. ويفحص الخادم كل 60 ثانية ليصدر إشعار periodic_due بصوت periodic-alert.mp3 مع زر تحويل فوري لطلب جديد.',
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
      'نظام بيع وتوصيل القارورات الجديدة (11 صنفاً) والتحليل المالي',
      'خدمة تجارية متكاملة بكتالوج أسعار مرن مرتّب آلياً حسب العائلة والسعة، تتبع توصيل من 4 مراحل، فوترة مبيعات، وتقارير مالية دقيقة.'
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
      7.6
    );

    y = drawSubHeading(y, '5.2 قواعد البيع، التوصيل، الفوترة، والتفصيل المالي حسب المصدر', C.redDark);
    y = drawBulletList(y, [
      {
        lead: 'التحكم الديناميكي والترتيب الذكي (sortCylinderCatalog)',
        body: 'تستطيع الإدارة تعديل سعر أي صنف من الـ 11 أو إتاحته/إخفاءه (is_available) أو تعطيل خدمة بيع القارورات الجديدة على مستوى المنصة بالكامل (cylinder_orders_enabled). وتُرتب الأصناف آلياً حسب العائلة ثم السعة الرقمية التصاعدية.',
      },
      {
        lead: 'قفل الطلبية الثانية وتعيين عامل التوصيل',
        body: 'تحمل الطلبية رقماً تسلسلياً فريداً (CYL-YYMM-XXXXXX). يمنع الخادم إرسال طلبية جديدة أثناء وجود طلبية معلقة أو مؤكدة لم تُسلّم بعد (409)، وتؤكد الإدارة الطلبية مع تعيين عامل التوصيل، أو ترفضها مع توضيح السبب.',
      },
      {
        lead: 'مراحل توصيل القارورات الـ 4 لدى العامل والمؤسسة',
        body: 'ينقل عامل التوصيل الطلبية عبر 4 حالات (delivery_progress): «قيد التجهيز» (preparing) ← «خرج للتوصيل» (out_for_delivery) ← «تم التسليم» (delivered) أو «تعذر التسليم / مؤجلة» (delivery_failed) مع إجبارية ذكر سبب لا يقل عن 3 أحرف وإشعار فوري للإدارة.',
      },
      {
        lead: 'تجميع المبيعات المُسلّمة وفوترتها',
        body: 'تتجمع عمليات الشراء المُسلّمة لنفس المؤسسة في مربع موحّد واحد، مع أزرار مستقلة لكل عملية غير مدفوعة لتحديد المبلغ، إصدار فاتورة مبيعات رسمية (order_source = cylinder_sale)، أو تأكيد الدفع؛ مع حماية إلغاء التسليم بعد الدفع.',
      },
      {
        lead: 'التحليل المالي الشامل والمعزول (/api/admin/finance-stats)',
        body: 'يوفّر تبويب الرئيسية والمالية تقارير مالية شاملة وقابلة للفرز حسب المصدر (الكل / الصيانة فقط / مبيعات القارورات فقط)، والفترة (اليوم، أسبوع، شهر، 6 أشهر، سنة، الكل، أو نطاق تاريخ مخصّص)، والحالة (محصّلة، مفوترة غير مدفوعة، بانتظار الفاتورة).',
      },
    ]);

    // =========================================================================
    // CHAPTER 6: OFFICIAL INVOICES, FINANCIAL PAPERS & TRIPLE-PERSISTED STAMP
    // =========================================================================
    y = drawChapterHeader(
      y,
      '6',
      'منظومة الفواتير الرسمية، الأوراق المالية المستقلة، والختم والإمضاء',
      'محرك فوترة احترافي بصيغة PDF A4 متطابق مع الهوية القانونية والبنكية للمؤسسة، يدعم الضريبة HT/TTC، الفواتير الأولية Proforma، وحفظ الختم بثلاث طبقات.'
    );

    y = drawSubHeading(y, '6.1 الفواتير الرسمية المرتبطة بالعمليات (invoices & invoice_items)', C.redDark);
    y = drawBulletList(y, [
      {
        lead: 'نطاق الارتباط وتفاصيل الترويسة القانونية',
        body: 'تُنشأ الفواتير الرسمية لعمليات الصيانة أو مبيعات القارورات الجديدة بعد التسليم عبر نافذة InvoiceModal. يتضمن القالب ترويسة ETS DJALOUDI FARES والعنوان (الخروب، قسنطينة) والبيانات القانونية والبنكية (RC، NF، N° Art، NCB BNA، CCP، NIS، الهاتف).',
      },
      {
        lead: 'كتالوج أنواع المطفآت الـ 13 للفواتير والترتيب الذكي',
        body: 'يبدأ جدول invoice_extinguisher_types بـ 13 صنفاً افتراضياً (PG 1–50 Kg، EP 4–9 Kg، CO2 2–10 Kg) مع إمكانية الإضافة والتعديل والحذف من الإدارة وإعادة الترتيب التلقائي عبر sortExtinguisherTypes.',
      },
      {
        lead: 'الترقيم السنوي، الضريبة HT/TTC، والحساب بالسنتيم (Centimes)',
        body: 'ترقيم تلقائي متسلسل (001/YYYY) أو يدوي فريد، ودعم وضعي الضريبة TTC و HT مع نسبة TVA قابلة للتعديل (افتراضياً 19%)، وحساب دقيق بالسنتيم لتجنب أخطاء الفاصلة العائمة، وتفقيط المبلغ تلقائياً باللغة الفرنسية (amount_words_fr)، وتعدد صفحات آلي بحد 12 سطراً في الصفحة.',
      },
      {
        lead: 'المعاينة بـ MuPDF WASM، الإرسال عبر Gmail، والأرشفة',
        body: 'معاينة حيّة للصفحات بالصورة عبر MuPDF WASM (مع بديل Ghostscript)، وطباعة أو تنزيل فوري، وإرسال بالبريد الإلكتروني للمؤسسة مرفقاً بـ PDF عبر Gmail SMTP. وتُؤرشف الفواتير المرسلة في تبويب «الفواتير» مجمّعة حسب المؤسسة ومصنّفة بين الصيانة والبيع وقابلة للبحث بالاسم والرقم والسنة مع عداد غير المقروء.',
      },
    ]);

    y = drawSubHeading(y, '6.2 الأوراق المالية المستقلة (Factures & Factures Proforma — financial_papers)', C.redDark);
    y = drawBulletList(y, [
      {
        lead: 'إصدار حر منفصل عن طلبات الصيانة والبيع',
        body: 'من تبويب «الأوراق المالية» ومعالج FinancialPaperModal (من 7 خطوات)، تصدر الإدارة مستندات مالية مستقلة لأي زبون (الاسم والعنوان) سواء كـ «فاتورة رسمية» (invoice برقم فريد إلزامي) أو «فاتورة أولية» (FACTURE PROFORMA دون رقم تسلسلي وبصيغة إقفال مخصصة).',
      },
      {
        lead: 'الفئات الثلاث وضبط لغة التسمية في فئة «أخرى»',
        body: 'تدعم 3 فئات: صيانة (maintenance)، بيع قارورات (sale)، أو خدمات/منتجات أخرى (other) التي تفرض التحقق بالخادم والواجهة (isFrenchOnlyDesignationText) من كتابة التسمية بالفرنسية/اللاتينية فقط لضمان جودة الفاتورة الرسمية.',
      },
      {
        lead: 'المرونة في التاريخ والتعديل اللاحق',
        body: 'خيار الإصدار بتاريخ محدد أو بدون تاريخ (has_date)، مع إمكانية فتح الورقة المالية لاحقاً لتعديلها وإعادة توليد ملف PDF الخاص بها مع وسمها كـ «معدّلة» (is_edited).',
      },
    ]);

    y = drawSubHeading(y, '6.3 الختم والإمضاء الرسمي بالثبات الثلاثي (Triple Persistence)', C.redDark);
    y = drawCalloutBox(
      y,
      'آلية حماية واستمرارية صورة الختم والتوقيع (invoice-stamp-signature.png)',
      [
        {
          lead: 'التحقق الصارم عند الرفع',
          body: 'يقبل الخادم صور PNG أصلية فقط (فحص 8-byte PNG Magic + IHDR والأبعاد بين 16px و 12000px بحد 10 MB) ويوضع الختم تلقائياً أسفل عبارة Cachet et Signature في كل الفواتير والأوراق المالية.',
        },
        {
          lead: 'الحفظ المتزامن عبر ثلاث طبقات + الشفاء الذاتي',
          body: 'يُحفظ الختم فورياً في: (1) قاعدة البيانات app_settings بصيغة Base64، (2) مجلد data/assets/، (3) مجلد server/persisted-assets/ مع ملف .meta.json (المستبعد من GitHub لحماية الختم الرسمي)، بالإضافة لخزنة المتصفح المحلية (stampVault). وعند القراءة، يعيد الخادم ترميم أي طبقة مفقودة تلقائياً ما لم يُحذف الختم صراحةً.',
        },
      ],
      { bg: C.emeraldTint, border: '#A7F3D0', titleColor: C.emerald, dotColor: C.emerald }
    );

    // =========================================================================
    // CHAPTER 7: MAINTENANCE PDF REPORTS & GROUPED COMPLAINTS
    // =========================================================================
    y = drawChapterHeader(
      y,
      '7',
      'تقارير الصيانة الرسمية (PDF + Gmail) ونظام الشكاوى المجمّعة',
      'آليتان موثقتان للتوثيق التقني الرسمي بعد الصيانة ولمتابعة ملاحظات وشكاوى المؤسسات بعد التسليم.'
    );

    y = drawSubHeading(y, '7.1 دورة حياة تقرير الصيانة الرسمي (maintenance_reports)', C.redDark);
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
        body: 'تحفظ الإدارة المسودة (draft) بضغط «تأكيد التقرير»، وعند الإرسال يولّد الخادم ملف PDF رسمياً A4 متضمناً الشعار ورمز التقرير، ويرسله مرفقاً لبريد المؤسسة عبر Gmail SMTP. ولا يُعلّم التقرير كـ «مُرسل» (sent) ولا يُحفظ نهائياً في data/reports إلا بعد نجاح التسليم البريدي الفعلي.',
      },
      {
        lead: 'تبويب «تقارير الصيانة» المستقل',
        body: 'يعرض التقارير المرسلة مجمّعة حسب المؤسسة، قابلة للبحث بالاسم أو الهاتف أو الرقم التسلسلي، مع شارة تنبيه للتقارير غير المقروءة (admin_seen_at)، ومعاينة أو طباعة أو تنزيل مباشر بالاسم العربي الدقيق.',
      },
    ]);

    y = drawSubHeading(y, '7.2 نظام الشكاوى والملاحظات المجمّعة (company_complaints)', C.redDark);
    y = drawBulletList(y, [
      {
        lead: 'تجميع الشكاوى وحق الإرسال بعد التسليم فقط',
        body: 'يُمنع إرسال أي شكوى من الخادم قبل إتمام أول عملية تسليم فعلية (صيانة أو شراء قارورات). وتظهر شكاوى المؤسسة الواحدة مجمّعة في مربع واحد داخل تبويب «الشكاوى والملاحظات» مرتبة مع التوقيت الدقيق لكل شكوى.',
      },
      {
        lead: 'زر العين للطيّ والتوسيع الافتراضي (تنظيم البطاقات)',
        body: 'تُعرض بطاقات شكاوى المؤسسات مطوية افتراضياً لإظهار ملخص سريع للمؤسسة وعدد شكاواها، مع زر عين صغير (Eye / EyeOff) في رأس كل بطاقة لفتح أو إغلاق تفاصيل شكاوى تلك المؤسسة دون ازدحام الشاشة.',
      },
      {
        lead: 'الحل الفردي الآمن والانتقال التلقائي',
        body: 'تملك كل شكوى مفتوحة زر حل مستقل يفتح نافذة تأكيد واضحة. وفور تأكيد الحل، تتبدل حالة الشكوى وتنتقل الصفحة مع إظهار رقم هاتف المؤسسة كزر اتصال أخضر على الموبايل ونص عادي للنسخ على الحاسوب.',
      },
    ]);

    // =========================================================================
    // CHAPTER 8: OVERDUE PAYMENTS (>3 DAYS), GMAIL MAILER & 4 CUSTOM SOUNDS
    // =========================================================================
    y = drawChapterHeader(
      y,
      '8',
      'تنبيهات تأخر الدفع (> 3 أيام)، البريد التلقائي (Gmail) والأصوات الـ 4',
      'رقابة مالية ذكية على مستحقات القطاع الخاص، مع منظومة مراسلة بريدية ثنائية اللغة تضم 5 قوالب رسمية وأربع نغمات تنبيه فورية.'
    );

    y = drawSubHeading(y, '8.1 مراقبة تأخر الدفع للمؤسسات الخاصة (> 72 ساعة)', C.redDark);
    y = drawBulletList(y, [
      {
        lead: 'الشرط التلقائي للمراقبة (كل 60 ثانية)',
        body: 'يراقب الخادم آلياً كل فواتير الصيانة وطلبيات القارورات الجديدة الخاصة بمؤسسات القطاع الخاص (private) التي بقيت مُسلّمة بدون دفع لأكثر من 3 أيام (72 ساعة).',
      },
      {
        lead: 'محتوى التنبيه وإجراء التذكير الفردي عبر Gmail',
        body: 'يبث الخادم إشعار payment_overdue:alert يحمل اسم المؤسسة، الولاية، رقم الهاتف، والمبلغ المطلوب بالدينار. وتجد الإدارة داخل الإشعار زر «تذكير المؤسسة» الذي يرسل رسالة بريد احترافية عاجلة مرة واحدة فقط (بحماية صارمة ضد إعادة الإرسال)، ويسجّل العملية في «سجل إرسال تذكيرات الدفع».',
      },
    ]);

    y = drawSubHeading(y, '8.2 جميع قوالب البريد التلقائي الـ 5 (Gmail / SMTP)', C.redDark);
    y = drawRtlTable(
      y,
      [
        { header: 'نوع الرسالة', width: 122, isBold: true },
        { header: 'الموضوع والجهة', width: 168 },
        { header: 'السجل والأرشيف في القاعدة', width: 225 },
      ],
      [
        ['1. تفعيل حساب المؤسسة', 'عند قبول طلب تسجيل المؤسسة بالبيانات المولّدة', 'ثنائية اللغة (AR/FR) + تُحفظ في جدول email_dispatches (credentials_send).'],
        ['2. تحديث بيانات الدخول', 'عند إعادة توليد كلمة مرور مؤسسة من لوحة الإدارة', 'إشعار أمني بإلغاء البيانات السابقة + حفظ في email_dispatches (credentials_regen).'],
        ['3. تقرير الصيانة الرسمي', 'من طلب الصيانة بإرفاق ملف PDF التقني', 'يتطلب نجاح SMTP فعلياً ليؤرشف التقرير كمرسل (sent) في data/reports.'],
        ['4. الفاتورة الرسمية PDF', 'عند إرسال فاتورة صيانة أو مبيعات من نافذة الفواتير', 'ثنائية اللغة مع الإجمالي والرقم المرجعي + حفظ في email_dispatches (invoice).'],
        ['5. تذكير تأخر الدفع', 'من تنبيه تأخر دفع المؤسسة الخاصة (> 3 أيام)', 'إرسال لمرة واحدة فقط + أرشفة مفصّلة في payment_reminder_dispatches.'],
      ],
      C.darkBar,
      7.55
    );

    y = drawSubHeading(y, '8.3 منظومة الأصوات الفورية الـ 4 (Web Audio API + HTMLAudio)', C.redDark);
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
        ['payment-overdue-alert.mp3', 'تأخر دفع مؤسسة خاصة لأكثر من 3 أيام', 'نغمة إنذار مميزة عند بث الحدث payment_overdue:alert للإدارة.'],
      ],
      C.redDark,
      7.6
    );

    // =========================================================================
    // CHAPTER 9: EMPLOYEE PORTAL & FINANCIAL ISOLATION
    // =========================================================================
    y = drawChapterHeader(
      y,
      '9',
      'بوابة العمال الميدانيين ومنظومة العزل الأمني للمعطيات',
      'واجهة ميدانية خفيفة وسريعة للعامل على الهاتف الذكي، مع حجب تام لأي بيانات مالية أو أسعار أو فواتير أو معلومات إدارية حساسة.'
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
        body: 'تجرد استعلامات SQL في مسارات employeeRoutes بالكامل أي حقل مالي (amount_dzd، unit_price_dzd، line_total_dzd، total_amount_dzd، payment_status، الفواتير) وكذلك أرقام الشاحنات والملاحظات الداخلية السرية للإدارة، مع دعم تذكر الجهاز (400 يوم + WebCrypto).',
      },
    ]);

    // =========================================================================
    // CHAPTER 10: 13 ADMIN DASHBOARD SECTIONS + PINNED BAR + TEST WIZARD
    // =========================================================================
    y = drawChapterHeader(
      y,
      '10',
      'لوحة القيادة الإدارية (13 قسماً في 4 مجموعات)، الشريط المثبّت، ومحاكي الاختبار',
      'قيادة مركزية كاملة للمنصة عبر 4 مجموعات تنقل رئيسية وشريط علوي مثبّت لا يختفي أثناء التمرير.'
    );

    y = drawRtlTable(
      y,
      [
        { header: 'القسم (13 قسماً)', width: 105, isBold: true },
        { header: 'المجموعة', width: 88 },
        { header: 'كافة الأدوات والوظائف والمؤشرات المتاحة داخل القسم', width: 322 },
      ],
      [
        ['1. الرئيسية والمالية', 'القيادة والمالية', 'مؤشرات الأداء الشاملة، التحليل المالي القابل للفرز (الكل/الصيانة/البيع، الفترات + نطاق مخصص، المحصّلة/المفوترة غير المدفوعة/بانتظار الفاتورة)، تنبيهات الصيانة الدورية، وتنبيهات تأخر الدفع (> 3 أيام).'],
        ['2. الصيانات', 'العمليات والمبيعات', 'فلترة وتتبع المراحل الـ 6، إنشاء طلب من الإدارة، تعيين العامل والشاحنة، تعديل العدد الحقيقي، فتح تقرير الصيانة PDF أو الفاتورة الرسمية، تجميع المُسلّمات لكل مؤسسة، الدفع الفردي، والتعطيل/الحذف للسلة.'],
        ['3. طلبيات القارورات الجديدة', 'العمليات والمبيعات', 'إحصائيات ومالية القارورات المعزولة، إدارة الكتالوج (11 صنفاً) وتفعيل الخدمة، تأكيد الطلبيات وتعيين عامل التوصيل أو الرفض، وتجمع المبيعات المُسلّمة لكل مؤسسة مع الفوترة والدفع الفردي.'],
        ['4. طلبات الحسابات', 'الشركاء والموارد', 'مراجعة المؤسسات المسجّلة حديثاً، القبول مع التوليد الآلي للحساب وإرسال Gmail تلقائياً، الرفض مع السبب، أو إعادة الطلب للمراجعة.'],
        ['5. المؤسسات', 'الشركاء والموارد', 'دليل المؤسسات الشامل، إضافة/تعديل البيانات، حقل «الملاحظات السرّية للإدارة فقط»، تصنيف الزبون الدائم، تفعيل/تعطيل الحساب، كشف كلمات المرور المشفّرة (بكود الكشف)، إعادة التوليد، أو النقل للسلة.'],
        ['6. إدارة العمال', 'الشركاء والموارد', 'إنشاء وتعديل وتعطيل حسابات العمال الميدانيين، مراقبة المهام النشطة وسجل النشاط الزمني الكامل لكل عامل، كشف أو إعادة توليد كلمة المرور، أو الحذف للسلة.'],
        ['7. الشاحنات', 'الشركاء والموارد', 'إدارة أسطول الشاحنات (seq_number، truck_number، brand، name، plate_number) وربطها بأوامر الصيانة قبل قفل التعيين عند مرحلة «تتم الصيانة».'],
        ['8. الفواتير', 'الشركاء والموارد', 'إدارة صورة الختم والإمضاء PNG (الثلاثي الثبات)، كتالوج أنواع المطفآت الـ 13، أرشيف الفواتير الرسمية المرسلة مجمّعاً حسب المؤسسة (صيانة/بيع)، بحث بالاسم والرقم والسنة، معاينة وطباعة وتنزيل.'],
        ['9. الأوراق المالية', 'الشركاء والموارد', 'إنشاء وإدارة الفواتير المستقلة والفواتير الأولية (Proforma) في 3 فئات (صيانة، بيع، أخرى بالفرنسية)، HT/TTC، بتاريخ أو بدون تاريخ، مع التعديل اللاحق والمعاينة والطباعة والتنزيل.'],
        ['10. البيانات المحذوفة', 'الحماية والنظام', 'سلة محذوفات محمية للمؤسسات، أوامر الصيانة، طلبيات القارورات، والعمال؛ تتيح الاسترجاع الآمن أو الحذف النهائي الدائم بكود حذف سري منفصل.'],
        ['11. الشكاوى والملاحظات', 'الحماية والنظام', 'تجميع شكاوى كل مؤسسة في بطاقة واحدة مطوية افتراضياً مع زر العين للعرض، مرشحات الحالة، زر اتصال مباشر بالهاتف، وزر حل فردي محمي بنافذة التأكيد.'],
        ['12. تقارير الصيانة', 'الحماية والنظام', 'أرشيف التقارير الرسمية المُرسلة مجمّعاً لكل مؤسسة، بحث بالاسم أو الهاتف أو الرقم التسلسلي، تصفير عداد غير المقروء، معاينة PDF أو تنزيله بالاسم العربي.'],
        ['13. السجلات والنسخ', 'الحماية والنظام', 'المصادقة الثنائية للإدارة 2FA (TOTP) وإدارة الجلسات، سجل إرسال البريد وتذكيرات الدفع، المراقبة الصحية، تدوير رمز الكشف وكود الحذف، النسخ الاحتياطي وتنزيله، تحميل التقرير النهائي PDF، وتصدير المشروع tar.gz.'],
      ],
      C.redDark,
      7.1
    );

    y = drawBulletList(y, [
      {
        lead: 'الشريط العلوي المثبّت وتذاكر PDF الآمنة (15 دقيقة)',
        body: 'مثبّت أعلى الشاشة مع حيز تعويضي متطابق، يضم القائمة، الشعار، اللغة، المظهر، جرس الإشعارات، وزر الاختبار. وتعمل روابط تنزيل وطباعة PDF عبر تذاكر مؤقتة موقّعة بـ HMAC (ADMIN_PDF_TICKET_TTL_MS = 15 دقيقة) لضمان العمل السلس داخل Safari و iFrame.',
      },
      {
        lead: 'محاكي الاختبار التفاعلي (AdminTestWizardModal)',
        body: 'معالج من 5 خطوات داخل لوحة الإدارة لإنشاء مؤسسة تجريبية حقيقية، محاكاة دورة الصيانة الـ 6 مراحل أو دورة القارورات الـ 4 مراحل، مراقبة السجل الزمني، ثم حذف جميع بيانات الاختبار نهائياً بضغطة زر.',
      },
    ]);

    // =========================================================================
    // CHAPTER 11: DATABASE (26 TABLES / 62 INDEXES) & WEBSOCKET ARCHITECTURE
    // =========================================================================
    y = drawChapterHeader(
      y,
      '11',
      'قاعدة البيانات الكاملة (26 جدولاً و 62 فهرساً) ومنظومة WebSocket',
      'مخزن بيانات موثوق يعتمد على SQLite (node:sqlite) بوضع WAL (Write-Ahead Logging) مع تفعيل القيود المرجعية والمعاملات الذرية BEGIN IMMEDIATE.'
    );

    y = drawSubHeading(y, '11.1 قائمة الجداول الـ 26 الكاملة ووظائفها', C.redDark);
    y = drawRtlTable(
      y,
      [
        { header: 'الجدول (Table)', width: 148, isMono: true },
        { header: 'النطاق', width: 78, isBold: true },
        { header: 'الدور التفصيلي والقيود داخل المنصة', width: 289 },
      ],
      [
        ['users', 'الهوية والحسابات', 'حسابات الأدوار الثلاثة (admin / company / employee)، التجزئة scrypt، خزنة كلمة المرور AES، الحالة والحذف اللين.'],
        ['sessions', 'الجلسات', 'جلسات الدخول النشطة بتجزئة SHA-256، بمدة متجددة حتى 400 يوم للجلسات الموثوقة (أو 7 أيام تلقائياً).'],
        ['company_remember_tokens', 'تذكر الدخول', 'توكنات «تذكرني» الدوارة الخاصة بالمؤسسات مرتبطة بمعرّف الجهاز المرجعي لمدة 400 يوم.'],
        ['employee_remember_tokens', 'تذكر الدخول', 'توكنات «تذكرني» الدوارة الخاصة بالعمال الميدانيين لمدة 400 يوم.'],
        ['admin_remember_tokens', 'تذكر الدخول', 'توكنات تذكر جهاز الإدارة الموثوق بعد اجتياز التحقق الثنائي 2FA لمدة 400 يوم.'],
        ['device_remember_keys', 'تشفير الأجهزة', 'المفاتيح العمومية (ECDSA JWK) لميزة الدخول الآمن عبر أجهزة المستخدمين (admin / company / employee).'],
        ['device_auth_challenges', 'تشفير الأجهزة', 'تحديات Nonce المؤقتة أحادية الاستخدام للتحقق التشفيري من توقيع الجهاز عند الدخول السريع.'],
        ['admin_2fa_challenges', 'المصادقة الثنائية', 'تحديات التحقق المرحلي لرمز TOTP أو رمز الاسترداد عند تسجيل دخول الإدارة مع عداد المحاولات.'],
        ['companies', 'الشركاء', 'ملفات المؤسسات (public/private)، الولاية، الهاتف، البريد، شريحة القارورات، الاعتماد، الزبون الدائم، والملاحظات السرّية.'],
        ['trucks', 'الأسطول', 'الشاحنات المسجّلة للإدارة (seq_number، truck_number، brand، name، plate_number) والربط بعمليات الصيانة.'],
        ['orders', 'الصيانة', 'عمليات الصيانة، المراحل الـ 6، العدد التقريبي والحقيقي، قفل التعيين، المبالغ والدفع، التواريخ الدورية، وتعطيل/حذف السلة.'],
        ['order_status_logs', 'سجل الصيانة', 'الأثر الزمني الكامل لكل انتقال مرحلة، التراجع، تعديل العدد الحقيقي، أو الإلغاء، مع اسم المنفّذ ودوره وتوقيته.'],
        ['maintenance_reports', 'تقارير الصيانة', 'تقارير الصيانة التقنية، القطع المستبدلة JSON، غير الصالحة للخدمة، اسم ومسار PDF، وحالة الإرسال والقراءة.'],
        ['cylinder_catalog', 'كتالوج البيع', 'الكتالوج الديناميكي للأصناف الـ 11 (بودرة، CO2، ماء)، الأسعار بالدينار، وحالة التوفر.'],
        ['cylinder_orders', 'مبيعات القارورات', 'طلبيات القارورات الجديدة، المراجعة، تعيين عامل التوصيل، تقدم التوصيل (4 مراحل)، الدفع، وملاحظة التوصيل.'],
        ['cylinder_order_items', 'تفاصيل الطلبية', 'سطور الأصناف لكل طلبية قارورات مع تجميد سعر الوحدة والكمية وإجمالي السطر لحظة الطلب (ON DELETE CASCADE).'],
        ['cylinder_order_logs', 'سجل القارورات', 'سجل التدقيق الزمني الكامل لتأكيد/رفض/تحديث توصيل/دفع كل طلبية قارورات جديدة.'],
        ['invoices', 'الفواتير الرسمية', 'فواتير العمليات الرسمية (صيانة أو مبيعات قارورات)، الترقيم، HT/TTC، TVA، التوقيت، مسار PDF، وحالة الإرسال والقراءة.'],
        ['invoice_items', 'بنود الفواتير', 'سطور كل فاتورة رسمية مرتبطة بالنوع والكمية وسعر الوحدة والمجموع بالسنتيم (ON DELETE CASCADE).'],
        ['invoice_extinguisher_types', 'كتالوج الفواتير', 'أنواع المطفآت الـ 13 الافتراضية القابلة للتعديل والترتيب التلقائي لاستخدامها في الفواتير والأوراق المالية.'],
        ['financial_papers', 'الأوراق المالية', 'الفواتير المستقلة والفواتير الأولية (Proforma) في الفئات الـ 3، مع التواريخ الاختيارية ومؤشر التعديل is_edited.'],
        ['company_complaints', 'الشكاوى', 'ملاحظات وشكاوى المؤسسات بعد التسليم، حالة الشكوى (open / resolved)، وبيانات وتوقيت المسؤول عن الحل.'],
        ['email_dispatches', 'سجل البريد', 'أرشيف كل المراسلات البريدية المصنّفة (تفعيل، تحديث دخول، تقارير صيانة، فواتير رسمية) وحالة التسليم.'],
        ['payment_reminder_dispatches', 'تذكيرات الدفع', 'سجل خاص لإرسال تذكيرات تأخر الدفع (> 3 أيام) لضمان إرسال رسالة واحدة فقط وتوثيق المبلغ والعملية.'],
        ['notifications', 'الإشعارات', 'تنبيهات المنصة اللحظية للإدارة (company_request، maintenance_request، periodic_due، system) مع بيانات JSON.'],
        ['app_settings', 'إعدادات النظام', 'إعدادات مشفّرة وحرجة (تفعيل القارورات، رموز الكشف والحذف، إعدادات وأسرار 2FA TOTP المشفّرة، وصورة الختم Base64).'],
      ],
      C.darkBar,
      7.0
    );

    y = drawSubHeading(y, '11.2 الفهارس الـ 62 وهندسة WebSocket اللحظية', C.redDark);
    y = drawBulletList(y, [
      {
        lead: '62 فهرساً للسرعة ومنع التضارب الذري',
        body: 'تضم القاعدة 62 فهرساً محكماً؛ أبرزها الفهارس الفريدة: idx_orders_one_active_per_company، و idx_cylinder_orders_one_pending_per_company، و idx_companies_unique_active_email، و idx_financial_papers_invoice_number_unique، إضافة لفهارس الفواتير والأوراق المالية والاستحقاق الدوري.',
      },
      {
        lead: 'بنية WebSocket (/ws) وقنوات البث الموجّهة',
        body: 'حماية CSWSH عبر تطابق الأصل، سقف 1000 اتصال إجمالي و 20 لكل IP، مصادقة عبر HttpOnly Cookie أو إطار مصادقة مؤقت لـ iFrame خلال 5 ثوانٍ، فحص Ping/Pong كل 30 ثانية لطرد الجلسات المنتهية فوراً، وبث معزول: broadcastToAdmins، broadcastToCompany، broadcastToAllCompanies، و broadcastToEmployee.',
      },
    ]);

    // =========================================================================
    // CHAPTER 12: CYBERSECURITY, ENCRYPTION & ADMIN 2FA (TOTP)
    // =========================================================================
    y = drawChapterHeader(
      y,
      '12',
      'المنظومة الأمنية السيبرانية، التشفير، والمصادقة الثنائية 2FA',
      'حماية متعددة الطبقات تغطي التوثيق، التشفير، المصادقة الثنائية، الشبكة، مسارات API، والملفات.',
      120
    );

    y = drawCardGrid2Col(y, [
      {
        title: 'تجزئة كلمات المرور (scrypt) والحماية التوقيتية',
        body: 'تجزئة غير متزامنة بـ scrypt مع Salt عشوائي 16 بايت، مقارنة ثابتة الزمن timingSafeEqual، وتنفيذ بصمة وهمية (DUMMY_PASSWORD_HASH) عند غياب المستخدم لمنع كشف الحسابات عبر زمن الاستجابة.',
        accent: C.red,
      },
      {
        title: 'خزنة التشفير AES-256-GCM ومفاتيح WebCrypto',
        body: 'تُحفظ كلمات المرور القابلة للكشف وسر 2FA مشفّرة بـ AES-256-GCM عبر CREDENTIAL_VAULT_SECRET (أو مفتاح محلي 0600)، وتعمل مفاتيح الأجهزة بـ ECDSA P-256 غير قابلة للاستخراج.',
        accent: C.darkBar,
      },
      {
        title: 'المصادقة الثنائية للإدارة (TOTP RFC 6238)',
        body: 'توليد رمز QR وعبارة Base32 (6 أرقام / 30 ثانية)، منع إعادة استخدام الرمز (admin_totp_last_step)، 8 رموز استرداد مشفّرة، دعم ADMIN_TOTP_SECRET في البيئة، وإلغاء الجلسات الأخرى بنقرة.',
        accent: C.emerald,
      },
      {
        title: 'حماية CSRF و XSS ومعدل الطلبات والملفات',
        body: 'تحقق خادمي من الجلسة والدور في كل مسار، وساطة CSRF، ترويسات CSP و nosniff، Rate Limiting، قفل الحساب بعد المحاولات الفاشلة، ومنع Path Traversal لكل ملفات PDF والنسخ الاحتياطي.',
        accent: C.blue,
      },
    ]);

    y = drawBulletList(
      y,
      [
        {
          lead: 'فصل صلاحيات الكشف والحذف النهائي',
          body: 'يتطلب كشف كلمات المرور المولّدة إدخال «رمز الكشف» (reveal_secret_hash أو CREDENTIAL_REVEAL_SECRET)، كما يتطلب الحذف الدائم من سلة المحذوفات إدخال «كود الحذف» (delete_confirm_code_hash أو DELETE_CONFIRM_CODE)، مع إمكانية تدوير كل منهما من تبويب «السجلات والنسخ».',
        },
      ],
      8.5,
      C.red,
      2.5,
      2.0
    );

    // =========================================================================
    // CHAPTER 13: MONITORING, BACKUPS, DOCKER & CLOUD RUN READINESS
    // =========================================================================
    y = drawChapterHeader(
      y,
      '13',
      'المراقبة الصحية، النسخ الاحتياطي، والتصدير الكامل',
      'أدوات مراقبة وصيانة ذاتية مدمجة مع نسخة احتياطية وتصدير كامل للمشروع، دون أي إعدادات نشر سحابي غير مكتملة.',
      100
    );

    y = drawBulletList(
      y,
      [
        {
          lead: 'المراقبة الصحية الحية (/api/health و /api/admin/monitoring)',
          body: 'مسار /api/health للتحقق من سلامة SQLite و buildId ومدة التشغيل، ومسار /api/admin/monitoring لتتبع الذاكرة واتصالات WebSocket والاستعلامات البطيئة (>= 50ms) والأخطاء، مع adminCache.',
        },
        {
          lead: 'النسخ الاحتياطي الآمن كل 12 ساعة (VACUUM INTO) والتصدير الكامل',
          body: 'نسخة احتياطية ذرية كاملة دون قفل المستخدمين داخل data/backups كل 12 ساعة (أو يدوياً) مع الاحتفاظ بآخر 20 نسخة. كما يتيح التصدير tar.gz تحميل نسخة مطابقة للمشروع والقاعدة بعد PRAGMA wal_checkpoint(TRUNCATE) مع استبعاد الأسرار (.env* و .vault.key و node_modules).',
        },
        {
          lead: 'وضع الإغلاق المؤقت للطوارئ والنطاق الرسمي (PLATFORM_OFFLINE & PUBLIC_APP_ORIGIN)',
          body: 'ضبط PLATFORM_OFFLINE="true" في الإنتاج يغلق جميع المسارات بصفحة صيانة ورد 503 ويُفكّك أي Service Worker مخزّن؛ بينما يضبط PUBLIC_APP_ORIGIN الدومين الرسمي لروابط OpenGraph والمشاركة.',
        },
        {
          lead: 'حماية المستودع وإغلاق الخادم بأمان',
          body: 'ملف .gitignore يعزل قواعد البيانات والنسخ الاحتياطية والختم والأسرار عن مستودع GitHub، مع معالجة إغلاق SIGTERM/SIGINT لتفريغ SQLite WAL وإغلاق اتصالات WebSocket بسلاسة دون فقدان بيانات.',
        },
        {
          lead: 'التقرير النهائي المحدّث ديناميكياً (هذا المستند)',
          body: 'يُنشأ هذا التقرير ديناميكياً عبر محرك PDFKit بالخطوط العربية الرسمية IBMPlexSansArabic وخطوط JetBrainsMono من مسار /api/admin/platform-report-pdf، مع تحديث النسخة المحفوظة في docs/SERVICE_EXTINCTEURS_EST_Final_Platform_Report.pdf تلقائياً عند كل تنزيل.',
        },
      ],
      8.45,
      C.red,
      2.2,
      1.9
    );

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
        'المقر الرئيسي: الخروب، قسنطينة (7 ولايات) · الدليل الشامل لمنصة ETS DJALOUDI FARES — SERVICE EXTINCTEURS EST',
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
