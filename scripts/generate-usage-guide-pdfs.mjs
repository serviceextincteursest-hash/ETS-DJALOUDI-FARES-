import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = process.cwd();
const CHROME_BIN =
  '/ms-playwright/chromium_headless_shell-1247/chrome-headless-shell-linux64/chrome-headless-shell';

const logoFullB64 = fs.readFileSync(path.join(ROOT, 'public/logo.png')).toString('base64');
const logoMarkB64 = fs.readFileSync(path.join(ROOT, 'public/logo-mark.png')).toString('base64');

const CONTACT = {
  brand: 'SERVICE EXTINCTEURS EST',
  subBrand: 'Safety Dz',
  phones: ['+213 781 26 79 69', '+213 774 10 97 94'],
  email: 'service.extincteurs.est@gmail.com',
};

const CONTENT = {
  ar: {
    dir: 'rtl',
    lang: 'ar',
    docTag: 'وثيقة تقنية معتمدة · السلامة والوقاية من الحرائق',
    docCode: 'DOC-SEE-HSE-01',
    hqLabel: 'المقر الرئيسي',
    hqValue: 'قسنطينة، الجزائر',
    activityLabel: 'التخصص',
    activityValue: 'صيانة، إعادة تعبئة وتزويد معدات مكافحة الحرائق للمؤسسات',
    phonesLabel: 'أرقام الهاتف',
    emailLabel: 'البريد الإلكتروني',
    mainTitle: 'دليل الاستخدام الصحيح والآمن لقارورات إطفاء الحريق',
    mainSubtitle:
      'تعليمات أساسية لضمان الاستخدام الفعّال والسليم لقارورات الإطفاء عند نشوب الحرائق.',
    sec1Num: '01',
    sec1Title: 'خطوات الاستخدام الصحيحة',
    steps: [
      {
        num: '01',
        title: 'تحديد نوع الحريق',
        desc: 'تأكد من أن نوع القارورة مناسب للحريق المراد إخماده، وفق التصنيف المدوّن عليها.',
      },
      {
        num: '02',
        title: 'حمل القارورة',
        desc: 'أمسكها بإحكام، وحافظ على وضعية مستقرة، مع إبقاء طريق الخروج خلفك.',
      },
      {
        num: '03',
        title: 'نزع مسمار الأمان',
        desc: 'اسحب مسمار الأمان أو آلية القفل المخصصة لتحرير مقبض التشغيل.',
      },
      {
        num: '04',
        title: 'اتخاذ المسافة المناسبة',
        desc: 'ابدأ عادة من مسافة تتراوح بين 2 و3 أمتار بالنسبة لكثير من قارورات البودرة، مع الالتزام بالمسافة المحددة على ملصق القارورة، إذ تختلف حسب النوع والطراز.',
      },
      {
        num: '05',
        title: 'توجيه الخرطوم',
        desc: 'وجّه فوهة الخرطوم نحو قاعدة الحريق، أي مصدر المادة المشتعلة، وليس نحو قمم اللهب.',
      },
      {
        num: '06',
        title: 'الضغط على المقبض',
        desc: 'اضغط على مقبض التشغيل لإطلاق مادة الإطفاء.',
      },
      {
        num: '07',
        title: 'توزيع مادة الإطفاء',
        desc: 'حرّك الخرطوم يميناً ويساراً بحركة منتظمة لتغطية قاعدة الحريق بالكامل.',
      },
      {
        num: '08',
        title: 'التقدم بحذر',
        desc: 'إذا بدأ الحريق في الانخفاض، يمكنك الاقتراب تدريجياً مع المحافظة على مسافة آمنة وطريق هروب مفتوح.',
      },
      {
        num: '09',
        title: 'مراقبة الموقع',
        desc: 'بعد انطفاء اللهب، تراجع بحذر وراقب المكان لاحتمال تجدد الاشتعال.',
      },
    ],
    sec2Num: '02',
    sec2Title: 'تنبيه خاص بقارورات البودرة الجافة',
    powderBadge: 'تنبيه تقني هام',
    powderText:
      'قبل استعمال قارورة البودرة، يُنصح بإمالتها وتحريكها برفق عدة مرات، للمساعدة على تفكيك أي تكتلات محتملة وضمان انسيابية البودرة عند خروجها أثناء الإطفاء.',
    sec3Num: '03',
    sec3Title: 'مرجع سريع لاختيار نوع القارورة المناسب',
    types: [
      {
        code: 'POUDRE',
        title: 'قارورات البودرة الجافة',
        desc: 'متعددة الاستخدامات: حرائق المواد الصلبة، السوائل القابلة للاشتعال، الغازات والتجهيزات الكهربائية.',
      },
      {
        code: 'CO2',
        title: 'قارورات ثاني أكسيد الكربون',
        desc: 'مناسبة لحرائق التجهيزات الكهربائية والسوائل القابلة للاشتعال، ولا تترك أي بقايا بعد الاستعمال.',
      },
      {
        code: 'EAU',
        title: 'قارورات الماء',
        desc: 'مخصصة لحرائق المواد الصلبة العادية (خشب، ورق، كرتون). يُمنع استعمالها على الكهرباء أو الزيوت.',
      },
    ],
    footerTagline: 'الاحترافية في الخدمة، والدقة في المتابعة، والثقة في التعامل.',
    footerLocation: 'قسنطينة، الجزائر',
  },
  fr: {
    dir: 'ltr',
    lang: 'fr',
    docTag: 'FICHE TECHNIQUE OFFICIELLE · SÉCURITÉ INCENDIE',
    docCode: 'DOC-SEE-HSE-01',
    hqLabel: 'Siège social',
    hqValue: 'Constantine, Algérie',
    activityLabel: 'Domaine',
    activityValue: 'Maintenance, recharge et fourniture d’équipements de lutte contre l’incendie',
    phonesLabel: 'Téléphones',
    emailLabel: 'E-mail',
    mainTitle: 'Guide d’utilisation correcte et sécurisée des extincteurs',
    mainSubtitle:
      'Instructions essentielles pour garantir une utilisation efficace et sûre des extincteurs en cas de départ de feu.',
    sec1Num: '01',
    sec1Title: 'Étapes d’utilisation',
    steps: [
      {
        num: '01',
        title: 'Identifier la classe de feu',
        desc: 'Vérifiez que l’extincteur correspond bien au type de feu à éteindre selon la classification indiquée sur l’étiquette.',
      },
      {
        num: '02',
        title: 'Saisir l’extincteur',
        desc: 'Tenez-le fermement dans une position stable en gardant toujours une issue de secours dégagée derrière vous.',
      },
      {
        num: '03',
        title: 'Retirer la goupille de sécurité',
        desc: 'Tirez sur la goupille ou le dispositif de verrouillage afin de libérer la poignée de commande.',
      },
      {
        num: '04',
        title: 'Respecter la distance adaptée',
        desc: 'Commencez généralement à une distance de 2 à 3 mètres pour la plupart des extincteurs à poudre, tout en respectant la distance indiquée sur l’étiquette selon le modèle.',
      },
      {
        num: '05',
        title: 'Diriger la lance',
        desc: 'Visez la base des flammes, c’est-à-dire la source du combustible, et non le sommet des flammes.',
      },
      {
        num: '06',
        title: 'Actionner la poignée',
        desc: 'Appuyez sur la poignée de déclenchement pour diffuser l’agent extincteur.',
      },
      {
        num: '07',
        title: 'Balayer le foyer',
        desc: 'Effectuez un mouvement régulier de gauche à droite pour couvrir toute la base du feu.',
      },
      {
        num: '08',
        title: 'Avancer prudemment',
        desc: 'À mesure que le feu faiblit, avancez progressivement tout en conservant une distance sûre et une voie de repli libre.',
      },
      {
        num: '09',
        title: 'Surveiller la zone',
        desc: 'Une fois les flammes éteintes, reculez prudemment et surveillez la zone pour prévenir toute reprise de feu.',
      },
    ],
    sec2Num: '02',
    sec2Title: 'Attention particulière : extincteurs à poudre sèche',
    powderBadge: 'CONSIGNE TECHNIQUE IMPORTANTE',
    powderText:
      'Avant d’utiliser un extincteur à poudre, il est conseillé de l’incliner et de le secouer doucement plusieurs fois afin de dissoudre tout tassement éventuel et d’assurer une diffusion fluide de la poudre lors de l’extinction.',
    sec3Num: '03',
    sec3Title: 'Repère rapide de choix de l’extincteur',
    types: [
      {
        code: 'POUDRE',
        title: 'Extincteurs à poudre sèche',
        desc: 'Polyvalents : feux de solides, liquides inflammables, gaz et équipements électriques.',
      },
      {
        code: 'CO2',
        title: 'Extincteurs au CO2',
        desc: 'Idéals pour les équipements électriques et liquides inflammables ; ne laissent aucun résidu.',
      },
      {
        code: 'EAU',
        title: 'Extincteurs à eau',
        desc: 'Conçus pour les feux de solides (bois, papier, carton). Interdits sur l’électricité et les huiles.',
      },
    ],
    footerTagline: 'Professionnalisme dans le service, précision dans le suivi et confiance dans les échanges.',
    footerLocation: 'Constantine, Algérie',
  },
};

function renderHtml(lang) {
  const c = CONTENT[lang];
  const isAr = lang === 'ar';

  const stepCardsHtml = c.steps
    .map(
      (s, idx) => `
      <div class="step-item ${idx === 8 ? 'step-item-full' : ''}">
        <div class="step-num">${s.num}</div>
        <div class="step-body">
          <div class="step-title">${s.title}</div>
          <div class="step-desc">${s.desc}</div>
        </div>
      </div>`
    )
    .join('');

  const typeCardsHtml = c.types
    .map(
      (tp) => `
      <div class="type-item">
        <div class="type-top">
          <span class="type-code">${tp.code}</span>
          <span class="type-title">${tp.title}</span>
        </div>
        <div class="type-desc">${tp.desc}</div>
      </div>`
    )
    .join('');

  return `<!doctype html>
<html lang="${c.lang}" dir="${c.dir}">
<head>
  <meta charset="UTF-8" />
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Sans+Arabic:wght@400;500;600;700&family=JetBrains+Mono:wght@500;700&family=Outfit:wght@400;500;600;700;800&display=swap" rel="stylesheet" />
  <style>
    @page {
      size: A4 portrait;
      margin: 0;
    }

    * {
      box-sizing: border-box;
      margin: 0;
      padding: 0;
      -webkit-print-color-adjust: exact !important;
      print-color-adjust: exact !important;
    }

    html, body {
      width: 210mm;
      height: 297mm;
      overflow: hidden;
      background: #FFFFFF;
      color: #0B0B0D;
      font-family: ${
        isAr
          ? "'IBM Plex Sans Arabic', sans-serif"
          : "'Outfit', 'IBM Plex Sans Arabic', sans-serif"
      };
    }

    .page {
      position: relative;
      width: 210mm;
      height: 297mm;
      display: flex;
      flex-direction: column;
      background: #FFFFFF;
      overflow: hidden;
    }

    /* Top dual-tone structural bar (Black + Red only) */
    .top-accent {
      height: 4.5mm;
      width: 100%;
      display: flex;
      flex-shrink: 0;
    }
    .top-accent-red {
      width: 34%;
      background: #C8102E;
    }
    .top-accent-black {
      flex: 1;
      background: #0B0B0D;
    }

    /* Editorial Watermark Layer */
    .watermark {
      position: fixed;
      inset: 0;
      pointer-events: none;
      z-index: 0;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      overflow: hidden;
    }
    .watermark-inner {
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 6mm;
      transform: rotate(-28deg);
      opacity: 0.055;
      user-select: none;
    }
    .watermark-inner img {
      width: 72mm;
      height: 72mm;
      object-fit: contain;
      filter: grayscale(100%) contrast(1.2);
    }
    .watermark-text {
      font-family: 'Outfit', sans-serif;
      font-weight: 800;
      font-size: 29pt;
      letter-spacing: 0.16em;
      color: #0B0B0D;
      white-space: nowrap;
      text-transform: uppercase;
    }
    .watermark-sub {
      font-family: 'JetBrains Mono', monospace;
      font-weight: 700;
      font-size: 11pt;
      letter-spacing: 0.28em;
      color: #C8102E;
      text-transform: uppercase;
    }

    /* Main Content Canvas */
    .canvas {
      position: relative;
      z-index: 1;
      flex: 1;
      padding: 9mm 13.5mm 7.5mm 13.5mm;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
    }

    /* Official Header */
    .header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6mm;
      padding-bottom: 5.5mm;
      border-bottom: 1.8pt solid #0B0B0D;
    }

    .header-brand {
      display: flex;
      align-items: center;
      flex-shrink: 0;
    }

    .logo-frame {
      width: 60mm;
      height: 26mm;
      border-radius: 3mm;
      overflow: hidden;
      background: #0B0B0D;
      display: flex;
      align-items: center;
      justify-content: center;
    }
    .logo-frame img {
      width: 114%;
      height: 122%;
      object-fit: contain;
      display: block;
    }

    .header-meta {
      flex: 1;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      gap: 1.3mm;
      border-${isAr ? 'right' : 'left'}: 2.2pt solid #C8102E;
      padding-${isAr ? 'right' : 'left'}: 4.5mm;
    }

    .brand-overline {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 3mm;
      margin-bottom: 0.6mm;
    }
    .brand-name-inline {
      font-family: 'Outfit', sans-serif;
      font-size: 10.5pt;
      font-weight: 800;
      letter-spacing: 0.06em;
      color: #0B0B0D;
      direction: ltr;
    }
    .brand-name-inline span {
      color: #C8102E;
    }
    .doc-code {
      font-family: 'JetBrains Mono', monospace;
      font-size: 7.4pt;
      font-weight: 700;
      color: #C8102E;
      border: 0.9pt solid #C8102E;
      padding: 0.6mm 2.2mm;
      border-radius: 1.2mm;
      direction: ltr;
    }

    .meta-line {
      font-size: ${isAr ? '8.2pt' : '7.8pt'};
      font-weight: 400;
      line-height: 1.42;
      color: #27272A;
      display: flex;
      flex-wrap: nowrap;
      align-items: baseline;
      gap: 1.8mm;
    }
    .meta-label {
      font-weight: 700;
      color: #0B0B0D;
      white-space: nowrap;
    }
    .meta-sep {
      color: #C8102E;
      font-weight: 700;
    }
    .ltr-mono {
      direction: ltr;
      unicode-bidi: embed;
      font-family: 'JetBrains Mono', monospace;
      font-size: 7.9pt;
      font-weight: 600;
      color: #0B0B0D;
      white-space: nowrap;
    }

    /* Main Title Block */
    .title-block {
      margin-top: 5.5mm;
      padding: 4.8mm 5.5mm;
      border-${isAr ? 'right' : 'left'}: 3.8pt solid #C8102E;
      background: #FAFAFA;
      border-top: 0.6pt solid #E4E4E7;
      border-bottom: 0.6pt solid #E4E4E7;
      border-${isAr ? 'left' : 'right'}: 0.6pt solid #E4E4E7;
    }
    .doc-tag {
      font-size: 7.6pt;
      font-weight: 700;
      color: #C8102E;
      letter-spacing: ${isAr ? '0' : '0.07em'};
      margin-bottom: 1.4mm;
    }
    .main-title {
      font-size: ${isAr ? '17.2pt' : '15.8pt'};
      font-weight: 700;
      color: #0B0B0D;
      line-height: 1.26;
      margin-bottom: 1.4mm;
    }
    .main-subtitle {
      font-size: ${isAr ? '9.1pt' : '8.7pt'};
      font-weight: 400;
      color: #3F3F46;
      line-height: 1.48;
    }

    /* Secondary Section Headings */
    .sec-head {
      display: flex;
      align-items: center;
      gap: 2.8mm;
      margin-top: 6mm;
      margin-bottom: 3.4mm;
    }
    .sec-num {
      font-family: 'JetBrains Mono', monospace;
      font-size: 8.4pt;
      font-weight: 700;
      color: #FFFFFF;
      background: #0B0B0D;
      padding: 0.8mm 2.2mm;
      border-radius: 1.2mm;
      direction: ltr;
    }
    .sec-num-red {
      background: #C8102E;
    }
    .sec-title {
      font-size: ${isAr ? '11.2pt' : '10.6pt'};
      font-weight: 700;
      color: #0B0B0D;
    }
    .sec-rule {
      flex: 1;
      height: 0.9pt;
      background: #D4D4D8;
    }

    /* 9 Steps Clean Two-Column Editorial List (No Heavy Tables) */
    .steps-grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 3.4mm 5.2mm;
    }
    .step-item {
      display: flex;
      align-items: flex-start;
      gap: 3mm;
      padding: 2.6mm 0;
      border-bottom: 0.5pt solid #E4E4E7;
    }
    .step-item-full {
      grid-column: 1 / -1;
      border-bottom: none;
      padding-bottom: 0.8mm;
    }
    .step-num {
      flex-shrink: 0;
      width: 6.8mm;
      height: 6.8mm;
      border-radius: 1.5mm;
      background: #C8102E;
      color: #FFFFFF;
      font-family: 'JetBrains Mono', monospace;
      font-size: 8pt;
      font-weight: 700;
      display: flex;
      align-items: center;
      justify-content: center;
      margin-top: 0.3mm;
    }
    .step-body {
      flex: 1;
      min-width: 0;
    }
    .step-title {
      font-size: ${isAr ? '9.4pt' : '8.9pt'};
      font-weight: 700;
      color: #0B0B0D;
      line-height: 1.32;
      margin-bottom: 0.8mm;
    }
    .step-desc {
      font-size: ${isAr ? '8.4pt' : '7.9pt'};
      font-weight: 400;
      color: #27272A;
      line-height: 1.52;
    }

    /* Highlighted Dry Powder Technical Warning Box (Strict Black & Red) */
    .powder-box {
      margin-top: 5.5mm;
      border: 1.8pt solid #C8102E;
      border-radius: 2.6mm;
      overflow: hidden;
      background: #FFFFFF;
    }
    .powder-header {
      background: #C8102E;
      color: #FFFFFF;
      padding: 2.4mm 4.4mm;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 3mm;
    }
    .powder-header-left {
      display: flex;
      align-items: center;
      gap: 2.4mm;
    }
    .powder-num {
      font-family: 'JetBrains Mono', monospace;
      font-size: 7.8pt;
      font-weight: 700;
      color: #FFFFFF;
      background: #0B0B0D;
      padding: 0.5mm 1.8mm;
      border-radius: 1mm;
      direction: ltr;
    }
    .powder-icon {
      width: 4.6mm;
      height: 4.6mm;
      flex-shrink: 0;
    }
    .powder-title {
      font-size: ${isAr ? '10pt' : '9.4pt'};
      font-weight: 700;
      color: #FFFFFF;
    }
    .powder-badge {
      font-size: 7.2pt;
      font-weight: 700;
      color: #FFFFFF;
      border: 0.8pt solid rgba(255, 255, 255, 0.8);
      padding: 0.5mm 2.2mm;
      border-radius: 1mm;
      letter-spacing: ${isAr ? '0' : '0.06em'};
    }
    .powder-body {
      padding: 3.8mm 4.4mm;
      display: flex;
      align-items: flex-start;
      gap: 3mm;
      background: #FFF9F9;
    }
    .powder-bang {
      flex-shrink: 0;
      width: 5.2mm;
      height: 5.2mm;
      border-radius: 999px;
      background: #C8102E;
      color: #FFFFFF;
      font-family: 'Outfit', sans-serif;
      font-size: 9pt;
      font-weight: 800;
      display: flex;
      align-items: center;
      justify-content: center;
      margin-top: 0.4mm;
    }
    .powder-text {
      font-size: ${isAr ? '9.1pt' : '8.6pt'};
      font-weight: 600;
      color: #0B0B0D;
      line-height: 1.58;
    }

    /* Quick 3-Type Reference Strip (Black & Red Editorial Only) */
    .types-strip {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 4mm;
    }
    .type-item {
      border-top: 1.8pt solid #0B0B0D;
      padding-top: 2.4mm;
    }
    .type-top {
      display: flex;
      align-items: center;
      gap: 2mm;
      margin-bottom: 1.2mm;
    }
    .type-code {
      font-family: 'JetBrains Mono', monospace;
      font-size: 7pt;
      font-weight: 700;
      color: #C8102E;
      border: 0.8pt solid #C8102E;
      padding: 0.35mm 1.5mm;
      border-radius: 0.9mm;
      direction: ltr;
    }
    .type-title {
      font-size: ${isAr ? '8.6pt' : '8.2pt'};
      font-weight: 700;
      color: #0B0B0D;
    }
    .type-desc {
      font-size: ${isAr ? '7.8pt' : '7.4pt'};
      font-weight: 400;
      color: #3F3F46;
      line-height: 1.5;
    }

    /* Editorial Footer */
    .footer {
      margin-top: 5mm;
      padding-top: 3mm;
      border-top: 1.4pt solid #0B0B0D;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 4mm;
    }
    .footer-tagline {
      font-size: ${isAr ? '8.4pt' : '7.9pt'};
      font-weight: 600;
      color: #0B0B0D;
    }
    .footer-right {
      display: flex;
      align-items: center;
      gap: 2.5mm;
      font-size: 7.8pt;
      color: #3F3F46;
      white-space: nowrap;
    }
    .footer-brand {
      font-family: 'Outfit', sans-serif;
      font-weight: 800;
      color: #C8102E;
      direction: ltr;
    }

    /* Bottom micro accent */
    .bottom-accent {
      height: 2.5mm;
      width: 100%;
      display: flex;
      flex-shrink: 0;
    }
    .bottom-accent-black {
      flex: 1;
      background: #0B0B0D;
    }
    .bottom-accent-red {
      width: 24%;
      background: #C8102E;
    }
  </style>
</head>
<body>
  <div class="page">
    <div class="top-accent">
      <div class="top-accent-red"></div>
      <div class="top-accent-black"></div>
    </div>

    <div class="watermark" aria-hidden="true">
      <div class="watermark-inner">
        <img src="data:image/png;base64,${logoMarkB64}" alt="" />
        <div class="watermark-text">${CONTACT.brand}</div>
        <div class="watermark-sub">SAFETY DZ · CONSTANTINE</div>
      </div>
    </div>

    <div class="canvas">
      <div>
        <!-- Official Header -->
        <header class="header">
          <div class="header-brand">
            <div class="logo-frame">
              <img src="data:image/png;base64,${logoFullB64}" alt="${CONTACT.brand}" />
            </div>
          </div>

          <div class="header-meta">
            <div class="brand-overline">
              <div class="brand-name-inline">SERVICE EXTINCTEURS <span>EST</span> · ${CONTACT.subBrand}</div>
              <div class="doc-code">${c.docCode}</div>
            </div>
            <div class="meta-line">
              <span class="meta-label">${c.hqLabel}:</span>
              <span>${c.hqValue}</span>
            </div>
            <div class="meta-line">
              <span class="meta-label">${c.activityLabel}:</span>
              <span>${c.activityValue}</span>
            </div>
            <div class="meta-line">
              <span class="meta-label">${c.phonesLabel}:</span>
              <span class="ltr-mono">${CONTACT.phones[0]}</span>
              <span class="meta-sep">/</span>
              <span class="ltr-mono">${CONTACT.phones[1]}</span>
            </div>
            <div class="meta-line">
              <span class="meta-label">${c.emailLabel}:</span>
              <span class="ltr-mono">${CONTACT.email}</span>
            </div>
          </div>
        </header>

        <!-- Main Title -->
        <section class="title-block">
          <div class="doc-tag">${c.docTag}</div>
          <h1 class="main-title">${c.mainTitle}</h1>
          <p class="main-subtitle">${c.mainSubtitle}</p>
        </section>

        <!-- Section 01: 9 Steps -->
        <div class="sec-head">
          <span class="sec-num">${c.sec1Num}</span>
          <h2 class="sec-title">${c.sec1Title}</h2>
          <div class="sec-rule"></div>
        </div>

        <section class="steps-grid">
          ${stepCardsHtml}
        </section>

        <!-- Section 02: Powder Warning -->
        <section class="powder-box">
          <div class="powder-header">
            <div class="powder-header-left">
              <span class="powder-num">${c.sec2Num}</span>
              <svg class="powder-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round">
                <path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z"/>
                <line x1="12" y1="9" x2="12" y2="13"/>
                <line x1="12" y1="17" x2="12.01" y2="17"/>
              </svg>
              <span class="powder-title">${c.sec2Title}</span>
            </div>
            <span class="powder-badge">${c.powderBadge}</span>
          </div>
          <div class="powder-body">
            <span class="powder-bang">!</span>
            <p class="powder-text">${c.powderText}</p>
          </div>
        </section>

        <!-- Section 03: Quick Extinguisher Reference -->
        <div class="sec-head">
          <span class="sec-num sec-num-red">${c.sec3Num}</span>
          <h2 class="sec-title">${c.sec3Title}</h2>
          <div class="sec-rule"></div>
        </div>

        <section class="types-strip">
          ${typeCardsHtml}
        </section>
      </div>

      <!-- Footer -->
      <footer class="footer">
        <div class="footer-tagline">${c.footerTagline}</div>
        <div class="footer-right">
          <span class="footer-brand">${CONTACT.brand}</span>
          <span>·</span>
          <span>${c.footerLocation}</span>
        </div>
      </footer>
    </div>

    <div class="bottom-accent">
      <div class="bottom-accent-black"></div>
      <div class="bottom-accent-red"></div>
    </div>
  </div>
</body>
</html>`;
}

const outDir = path.join(ROOT, 'public/guides');
fs.mkdirSync(outDir, { recursive: true });
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'see-pdf-'));

try {
  for (const lang of ['ar', 'fr']) {
    const htmlPath = path.join(tmpDir, `guide-${lang}.html`);
    const pdfPath = path.join(outDir, `service-extincteurs-est-guide-${lang}.pdf`);
    fs.writeFileSync(htmlPath, renderHtml(lang), 'utf8');

    execFileSync(
      CHROME_BIN,
      [
        '--headless',
        '--disable-gpu',
        '--no-sandbox',
        '--disable-dev-shm-usage',
        '--virtual-time-budget=6000',
        '--no-pdf-header-footer',
        `--print-to-pdf=${pdfPath}`,
        `file://${htmlPath}`,
      ],
      { stdio: 'pipe' }
    );

    const sizeKb = Math.round(fs.statSync(pdfPath).size / 1024);
    console.log(`Generated ${pdfPath} (${sizeKb} KB)`);
  }
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
