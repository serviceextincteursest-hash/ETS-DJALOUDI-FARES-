import crypto from 'crypto';
import nodemailer, { type Transporter } from 'nodemailer';
import { db } from './db.ts';

export interface CredentialEmailPayload {
  recipientEmail: string;
  companyName: string;
  username: string;
  password: string;
  isRegeneration?: boolean;
}

export interface EmailDeliveryResult {
  deliveryMode: 'smtp' | 'logged';
  status: string;
}

const EMAIL_SPACED_NUMBER_RE =
  /(?<![\dA-Za-z])(?:\+\d{2,}(?:[\s.-]+\d{2,}){1,}|\d{2,}(?:[\s.-]+\d{2,}){2,})(?![\dA-Za-z])/g;

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function formatEmailBidiField(value: string): string {
  const raw = String(value ?? '');
  if (!raw) return '';
  EMAIL_SPACED_NUMBER_RE.lastIndex = 0;
  let out = '';
  let lastIdx = 0;
  let match: RegExpExecArray | null;
  while ((match = EMAIL_SPACED_NUMBER_RE.exec(raw)) !== null) {
    if (match.index > lastIdx) {
      out += escapeHtml(raw.slice(lastIdx, match.index));
    }
    out += `<bdi dir="ltr" style="unicode-bidi: isolate; direction: ltr;">${escapeHtml(match[0])}</bdi>`;
    lastIdx = match.index + match[0].length;
  }
  if (lastIdx < raw.length) {
    out += escapeHtml(raw.slice(lastIdx));
  }
  return `<bdi dir="auto" style="unicode-bidi: isolate;">${out}</bdi>`;
}

let cachedTransporterKey = '';
let cachedTransporter: Transporter | null = null;

function getSmtpTransporter(host: string, port: number, user: string, pass: string) {
  const passDigest = crypto.createHash('sha256').update(pass).digest('hex').slice(0, 12);
  const key = `${host}:${port}:${user}:${passDigest}`;
  if (!cachedTransporter || cachedTransporterKey !== key) {
    cachedTransporter = nodemailer.createTransport({
      pool: true,
      maxConnections: 3,
      maxMessages: 50,
      host,
      port,
      secure: port === 465,
      connectionTimeout: 6000,
      greetingTimeout: 6000,
      socketTimeout: 8000,
      auth: {
        user,
        pass,
      },
    });
    cachedTransporterKey = key;
  }
  return cachedTransporter;
}

interface ResolvedSmtpConfig {
  smtpUser: string | undefined;
  smtpPass: string | undefined;
  smtpHost: string;
  smtpPort: number;
  smtpFrom: string;
  replyTo: string | undefined;
}

function parseDisplayNameAndEmail(raw: string): { name: string; email: string } {
  const trimmed = raw.trim();
  const angleMatch = /^(.*?)\s*<([^<>@\s]+@[^<>@\s]+)>\s*$/.exec(trimmed);
  if (angleMatch) {
    return {
      name: angleMatch[1].replace(/^["']|["']$/g, '').trim(),
      email: angleMatch[2].trim(),
    };
  }
  const plainMatch = /^([^\s<>@]+@[^\s<>@]+)$/.exec(trimmed);
  if (plainMatch) {
    return { name: '', email: plainMatch[1].trim() };
  }
  return { name: '', email: '' };
}

function resolveSmtpConfig(): ResolvedSmtpConfig {
  const smtpUser = process.env.SMTP_USER?.trim() || undefined;
  const smtpPass = process.env.SMTP_PASS?.trim() || undefined;
  const smtpHost = process.env.SMTP_HOST?.trim() || 'smtp.gmail.com';
  const smtpPort = Number(process.env.SMTP_PORT || 587);
  const rawFrom = process.env.SMTP_FROM?.trim() || '';

  const parsedFrom = parseDisplayNameAndEmail(rawFrom);
  const isGmailTransport =
    /gmail\.com|googlemail\.com/i.test(smtpHost) ||
    Boolean(smtpUser && /@(?:gmail|googlemail)\.com$/i.test(smtpUser));

  // Keep sender display name natural (avoid ALL-CAPS shouting and spoofed/no-reply From addresses)
  const rawName = parsedFrom.name;
  const displayName =
    rawName && rawName.toUpperCase() !== rawName
      ? rawName
      : 'ETS Djaloudi Fares - Service Extincteurs';

  let fromEmail = parsedFrom.email || smtpUser || 'contact@service-extincteurs-est.dz';
  if (
    smtpUser &&
    isGmailTransport &&
    (fromEmail.toLowerCase() !== smtpUser.toLowerCase() || /^no-?reply@/i.test(fromEmail))
  ) {
    fromEmail = smtpUser;
  }

  return {
    smtpUser,
    smtpPass,
    smtpHost,
    smtpPort,
    smtpFrom: `${displayName} <${fromEmail}>`,
    replyTo: smtpUser || fromEmail,
  };
}

function wrapEmailDocument(innerHtml: string, lang: 'ar' | 'fr' = 'ar'): string {
  return `<!DOCTYPE html>
<html lang="${lang}">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
</head>
<body style="margin: 0; padding: 20px 12px; background-color: #f4f4f5; font-family: Tahoma, Arial, sans-serif; color: #0f172a;">
  ${innerHtml}
</body>
</html>`;
}

export async function sendCompanyCredentialsEmail(
  payload: CredentialEmailPayload
): Promise<EmailDeliveryResult> {
  const { smtpUser, smtpPass, smtpHost, smtpPort, smtpFrom, replyTo } = resolveSmtpConfig();

  const safeCompanyName = formatEmailBidiField(payload.companyName);
  const safeUsername = escapeHtml(payload.username);
  const safePassword = escapeHtml(payload.password);
  const credentialBoxStyle =
    "display: inline-block; background: #f8fafc; border: 1px solid #cbd5e1; border-radius: 6px; padding: 6px 12px; font-family: 'Courier New', Courier, monospace; font-size: 15px; font-weight: 700; color: #0f172a; letter-spacing: 0.8px; line-height: 1.4; white-space: nowrap; user-select: all; -webkit-user-select: all;";

  const isRegen = Boolean(payload.isRegeneration);

  const subject = isRegen
    ? `تحديث بيانات الدخول لحساب ${payload.companyName} | ETS Djaloudi Fares`
    : `بيانات الدخول إلى حساب ${payload.companyName} | ETS Djaloudi Fares`;

  const arabicIntro = isRegen
    ? `
          <p style="margin: 0 0 12px; font-size: 14px; font-weight: 700; color: #0f172a;">
            السادة إدارة مؤسسة ${safeCompanyName} المحترمين،
          </p>
          <p style="margin: 0 0 14px; font-size: 14px; color: #334155; line-height: 1.75;">
            نعلمكم أنه تم تحديث بيانات الدخول الخاصة بحساب مؤسستكم على منصة ETS Djaloudi Fares وإلغاء البيانات السابقة تلقائياً. يرجى استخدام البيانات التالية لتسجيل الدخول:
          </p>
    `
    : `
          <p style="margin: 0 0 12px; font-size: 14px; font-weight: 700; color: #0f172a;">
            السادة إدارة مؤسسة ${safeCompanyName} المحترمين،
          </p>
          <p style="margin: 0 0 14px; font-size: 14px; color: #334155; line-height: 1.75;">
            تم تفعيل حساب مؤسستكم بنجاح على منصة ETS Djaloudi Fares لمتابعة صيانة ومراقبة قارورات الإطفاء. يمكنكم الدخول إلى واجهة مؤسستكم باستخدام المعلومات التالية:
          </p>
    `;

  const frenchIntro = isRegen
    ? `
          <p style="margin: 0 0 10px; font-size: 14px; font-weight: 700; color: #0f172a;">
            Madame, Monsieur (${safeCompanyName}),
          </p>
          <p style="margin: 0 0 14px; font-size: 13.5px; color: #334155; line-height: 1.65;">
            Vos identifiants d'accès à la plateforme ETS Djaloudi Fares ont été mis à jour et les anciens accès ont été désactivés. Veuillez utiliser les informations suivantes pour vous connecter :
          </p>
    `
    : `
          <p style="margin: 0 0 10px; font-size: 14px; font-weight: 700; color: #0f172a;">
            Madame, Monsieur (${safeCompanyName}),
          </p>
          <p style="margin: 0 0 14px; font-size: 13.5px; color: #334155; line-height: 1.65;">
            Votre compte institutionnel sur la plateforme ETS Djaloudi Fares est désormais activé. Voici vos informations de connexion :
          </p>
    `;

  const arUserLabel = isRegen ? 'اسم المستخدم الجديد:' : 'اسم المستخدم:';
  const arPassLabel = isRegen ? 'كلمة المرور الجديدة:' : 'كلمة المرور:';
  const frUserLabel = isRegen ? 'Nouvel identifiant :' : "Nom d'utilisateur :";
  const frPassLabel = isRegen ? 'Nouveau mot de passe :' : 'Mot de passe :';

  const html = wrapEmailDocument(`
    <div style="max-width: 600px; margin: 0 auto; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 10px; overflow: hidden;">
      <div style="padding: 18px 24px; border-bottom: 2px solid #b91c1c; background: #ffffff;">
        <div style="font-size: 17px; font-weight: 700; color: #0f172a;">ETS Djaloudi Fares — Service Extincteurs Est</div>
        <div style="margin-top: 3px; font-size: 12px; color: #64748b;">El-Khroub, Constantine · Algérie</div>
      </div>
      <div style="padding: 24px; color: #0f172a; background: #ffffff;">
        <div dir="rtl" style="text-align: right; margin-bottom: 20px;">
          ${arabicIntro}
          <div style="background: #f8fafc; padding: 14px 16px; border-radius: 8px; margin: 12px 0; border: 1px solid #e2e8f0;">
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse: collapse;">
              <tr>
                <td style="padding: 6px 0; font-size: 13.5px; font-weight: 600; color: #334155; white-space: nowrap; vertical-align: middle;">${arUserLabel}</td>
                <td style="padding: 6px 10px; width: 100%; vertical-align: middle;">
                  <span dir="ltr" style="${credentialBoxStyle}">${safeUsername}</span>
                </td>
              </tr>
              <tr>
                <td style="padding: 6px 0; font-size: 13.5px; font-weight: 600; color: #334155; white-space: nowrap; vertical-align: middle;">${arPassLabel}</td>
                <td style="padding: 6px 10px; width: 100%; vertical-align: middle;">
                  <span dir="ltr" style="${credentialBoxStyle}">${safePassword}</span>
                </td>
              </tr>
            </table>
          </div>
          <p style="font-size: 12.5px; color: #475569; line-height: 1.7; margin: 12px 0 0;">
            يرجى حفظ هذه البيانات في مكان آمن وعدم مشاركتها مع غير المعنيين.
          </p>
        </div>
        <hr style="border: none; border-top: 1px solid #e2e8f0; margin: 20px 0;" />
        <div dir="ltr" style="text-align: left;">
          ${frenchIntro}
          <div style="background: #f8fafc; padding: 14px 16px; border-radius: 8px; margin: 12px 0; border: 1px solid #e2e8f0;">
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse: collapse;">
              <tr>
                <td style="padding: 6px 0; font-size: 13.5px; font-weight: 600; color: #334155; white-space: nowrap; vertical-align: middle;">${frUserLabel}</td>
                <td style="padding: 6px 10px; width: 100%; vertical-align: middle;">
                  <span dir="ltr" style="${credentialBoxStyle}">${safeUsername}</span>
                </td>
              </tr>
              <tr>
                <td style="padding: 6px 0; font-size: 13.5px; font-weight: 600; color: #334155; white-space: nowrap; vertical-align: middle;">${frPassLabel}</td>
                <td style="padding: 6px 10px; width: 100%; vertical-align: middle;">
                  <span dir="ltr" style="${credentialBoxStyle}">${safePassword}</span>
                </td>
              </tr>
            </table>
          </div>
        </div>
        <div style="margin-top: 20px; padding-top: 14px; border-top: 1px solid #e2e8f0; font-size: 12px; color: #64748b; line-height: 1.6;" dir="ltr">
          ETS Djaloudi Fares — Cité 312 logements, Bt A N° 04, El-Khroub, Constantine · Tél : 07 71 63 39 02
        </div>
      </div>
    </div>
  `);

  const text = [
    `السادة إدارة مؤسسة ${payload.companyName} المحترمين،`,
    '',
    isRegen
      ? 'تم تحديث بيانات الدخول الخاصة بحساب مؤسستكم على منصة ETS Djaloudi Fares وإلغاء البيانات السابقة:'
      : 'تم تفعيل حساب مؤسستكم بنجاح على منصة ETS Djaloudi Fares. فيما يلي بيانات الدخول الخاصة بكم:',
    `${arUserLabel} ${payload.username}`,
    `${arPassLabel} ${payload.password}`,
    'يرجى حفظ هذه البيانات في مكان آمن وعدم مشاركتها مع غير المعنيين.',
    '',
    '---',
    '',
    `Madame, Monsieur (${payload.companyName}),`,
    '',
    isRegen
      ? "Vos identifiants d'accès à la plateforme ETS Djaloudi Fares ont été mis à jour :"
      : 'Votre compte institutionnel sur la plateforme ETS Djaloudi Fares est activé. Voici vos identifiants :',
    `${frUserLabel} ${payload.username}`,
    `${frPassLabel} ${payload.password}`,
    '',
    'ETS Djaloudi Fares — Cité 312 logements, Bt A N° 04, El-Khroub, Constantine · Tél : 07 71 63 39 02',
  ].join('\n');

  let deliveryMode: 'smtp' | 'logged' = 'logged';
  let status = 'queued_local_log';

  if (smtpUser && smtpPass) {
    try {
      const transporter = getSmtpTransporter(smtpHost, smtpPort, smtpUser, smtpPass);

      await transporter.sendMail({
        from: smtpFrom,
        replyTo,
        to: payload.recipientEmail,
        subject,
        text,
        html,
        headers: {
          'X-Auto-Response-Suppress': 'All',
        },
      });

      deliveryMode = 'smtp';
      status = 'sent_via_smtp';
    } catch (err) {
      deliveryMode = 'logged';
      status = `smtp_fallback: ${err instanceof Error ? err.message : 'delivery error'}`;
    }
  }

  db.prepare(
    `INSERT INTO email_dispatches (
       id, recipient_email, company_name, subject, generated_username,
       delivery_mode, status, dispatch_category, operation_type, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    crypto.randomUUID(),
    payload.recipientEmail,
    payload.companyName,
    subject,
    payload.username,
    deliveryMode,
    status,
    isRegen ? 'credentials_regen' : 'credentials_send',
    null,
    new Date().toISOString()
  );

  return { deliveryMode, status };
}

export interface MaintenanceReportEmailPayload {
  recipientEmail: string;
  companyName: string;
  companyPhone: string;
  orderSerialNumber: string;
  reportDateDmy: string;
  pdfFilename: string;
  pdfBuffer: Buffer;
}

export async function sendMaintenanceReportEmail(
  payload: MaintenanceReportEmailPayload
): Promise<{ messageId: string }> {
  const { smtpUser, smtpPass, smtpHost, smtpPort, smtpFrom, replyTo } = resolveSmtpConfig();

  const subject = `تقرير الصيانة الرسمي (${payload.companyName}) | ETS Djaloudi Fares`;

  if (!smtpUser || !smtpPass) {
    db.prepare(
      `INSERT INTO email_dispatches (
         id, recipient_email, company_name, subject, generated_username,
         delivery_mode, status, dispatch_category, operation_type, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      crypto.randomUUID(),
      payload.recipientEmail,
      payload.companyName,
      subject,
      payload.orderSerialNumber,
      'smtp_error',
      'smtp_not_configured',
      'maintenance_report',
      null,
      new Date().toISOString()
    );
    const err = new Error('SMTP_NOT_CONFIGURED') as Error & { code?: string };
    err.code = 'SMTP_NOT_CONFIGURED';
    throw err;
  }

  const safeCompanyName = formatEmailBidiField(payload.companyName);
  const safeCompanyPhone = escapeHtml(payload.companyPhone);
  const safeSerial = escapeHtml(payload.orderSerialNumber);
  const safeDate = escapeHtml(payload.reportDateDmy);

  const html = wrapEmailDocument(`
    <div style="max-width: 600px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 10px; overflow: hidden; background: #ffffff;">
      <div style="padding: 18px 24px; border-bottom: 2px solid #b91c1c; background: #ffffff;">
        <h2 style="margin: 0; font-size: 17px; color: #0f172a;">ETS Djaloudi Fares — Service Extincteurs Est</h2>
        <p style="margin: 4px 0 0; font-size: 12px; color: #64748b;">El-Khroub, Constantine · Algérie</p>
      </div>
      <div style="padding: 24px; color: #18181b; background: #ffffff;">
        <div dir="rtl" style="margin-bottom: 20px;">
          <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-right: 4px solid #b91c1c; border-radius: 8px; padding: 14px 16px; margin-bottom: 16px;">
            <div style="font-size: 15px; font-weight: 700; color: #0f172a; margin-bottom: 6px;">
              تقرير الصيانة الرسمي — <span style="color: #b91c1c;">${safeCompanyName}</span>
            </div>
            <p style="margin: 0; font-size: 13px; color: #334155; line-height: 1.75;">
              تجدون رفقة هذه الرسالة ملف PDF الرسمي الخاص بتقرير صيانة قارورات الإطفاء لمؤسستكم (الطلب رقم <strong dir="ltr">${safeSerial}</strong> بتاريخ <strong dir="ltr">${safeDate}</strong>).
            </p>
          </div>
          <p style="margin: 0; font-size: 13px; color: #475569; line-height: 1.7;">
            رقم هاتف المؤسسة المسجل: <span dir="ltr" style="font-family: monospace; color: #0f172a; font-weight: 700;">${safeCompanyPhone}</span>
          </p>
        </div>
        <hr style="border: none; border-top: 1px solid #e2e8f0; margin: 18px 0;" />
        <div dir="ltr" style="font-size: 13px; color: #334155; line-height: 1.65;">
          <p style="margin: 0 0 8px;">
            Veuillez trouver ci-joint le rapport officiel de maintenance au format PDF pour <strong>${safeCompanyName}</strong> (Commande <strong>${safeSerial}</strong> — Date : <strong>${safeDate}</strong>).
          </p>
          <p style="margin: 0; font-size: 12px; color: #64748b;">
            ETS Djaloudi Fares · El-Khroub, Constantine · Tél : 07 71 63 39 02
          </p>
        </div>
      </div>
    </div>
  `);

  const text = [
    `تقرير الصيانة الرسمي — ${payload.companyName}`,
    `تجدون رفقة هذه الرسالة ملف PDF الرسمي لتقرير صيانة قارورات الإطفاء (الطلب رقم ${payload.orderSerialNumber} بتاريخ ${payload.reportDateDmy}).`,
    `رقم الهاتف المسجل: ${payload.companyPhone}`,
    '',
    `Veuillez trouver ci-joint le rapport officiel de maintenance PDF pour ${payload.companyName} (Commande ${payload.orderSerialNumber} — Date : ${payload.reportDateDmy}).`,
    'ETS Djaloudi Fares — El-Khroub, Constantine · Tél : 07 71 63 39 02',
  ].join('\n');

  try {
    const transporter = getSmtpTransporter(smtpHost, smtpPort, smtpUser, smtpPass);
    const info = await transporter.sendMail({
      from: smtpFrom,
      replyTo,
      to: payload.recipientEmail,
      subject,
      text,
      html,
      attachments: [
        {
          filename: payload.pdfFilename,
          content: payload.pdfBuffer,
          contentType: 'application/pdf',
        },
      ],
    });

    db.prepare(
      `INSERT INTO email_dispatches (
         id, recipient_email, company_name, subject, generated_username,
         delivery_mode, status, dispatch_category, operation_type, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      crypto.randomUUID(),
      payload.recipientEmail,
      payload.companyName,
      subject,
      payload.orderSerialNumber,
      'smtp',
      'sent_via_smtp',
      'maintenance_report',
      null,
      new Date().toISOString()
    );

    return { messageId: String(info.messageId || '') };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'delivery error';
    db.prepare(
      `INSERT INTO email_dispatches (
         id, recipient_email, company_name, subject, generated_username,
         delivery_mode, status, dispatch_category, operation_type, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      crypto.randomUUID(),
      payload.recipientEmail,
      payload.companyName,
      subject,
      payload.orderSerialNumber,
      'smtp_error',
      `smtp_failed: ${msg.slice(0, 220)}`,
      'maintenance_report',
      null,
      new Date().toISOString()
    );
    const deliveryErr = new Error(msg) as Error & { code?: string };
    deliveryErr.code = 'EMAIL_DELIVERY_FAILED';
    throw deliveryErr;
  }
}

export interface InvoiceEmailPayload {
  recipientEmail: string;
  companyName: string;
  invoiceNumber: string;
  operationType: 'maintenance' | 'sale';
  invoiceDateDmy: string;
  totalTtcFormatted: string;
  taxMode: 'ttc' | 'ht';
  orderSerialNumber: string;
  pdfFilename: string;
  pdfBuffer: Buffer;
}

export async function sendInvoiceEmail(
  payload: InvoiceEmailPayload
): Promise<{ messageId: string }> {
  const { smtpUser, smtpPass, smtpHost, smtpPort, smtpFrom, replyTo } = resolveSmtpConfig();

  const subject = `فاتورة رسمية N° ${payload.invoiceNumber} (${payload.companyName}) | ETS Djaloudi Fares`;

  if (!smtpUser || !smtpPass) {
    db.prepare(
      `INSERT INTO email_dispatches (
         id, recipient_email, company_name, subject, generated_username,
         delivery_mode, status, dispatch_category, operation_type, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      crypto.randomUUID(),
      payload.recipientEmail,
      payload.companyName,
      subject,
      payload.invoiceNumber,
      'smtp_error',
      'smtp_not_configured',
      'invoice',
      payload.operationType,
      new Date().toISOString()
    );
    const err = new Error('SMTP_NOT_CONFIGURED') as Error & { code?: string };
    err.code = 'SMTP_NOT_CONFIGURED';
    throw err;
  }

  const safeCompanyName = formatEmailBidiField(payload.companyName);
  const safeInvoiceNumber = escapeHtml(payload.invoiceNumber);
  const safeOrderSerial = escapeHtml(payload.orderSerialNumber);
  const safeDate = escapeHtml((payload.invoiceDateDmy || '').trim());
  const safeTotal = escapeHtml(payload.totalTtcFormatted);

  const opAr =
    payload.operationType === 'sale'
      ? 'بيع قارورات الإطفاء الجديدة'
      : 'صيانة قارورات الإطفاء';
  const opFr =
    payload.operationType === 'sale'
      ? 'Vente d’extincteurs neufs'
      : 'Maintenance des extincteurs';
  const taxNoteAr = payload.taxMode === 'ht' ? 'فاتورة دون رسوم (HT)' : 'فاتورة بالرسوم (TTC)';
  const taxNoteFr = payload.taxMode === 'ht' ? 'Hors Taxes (HT)' : 'Toutes Taxes Comprises (TTC)';
  const dateClauseAr = safeDate ? ` بتاريخ <strong dir="ltr">${safeDate}</strong>` : '';
  const dateClauseFr = safeDate ? ` — Date : <strong>${safeDate}</strong>` : '';

  const html = wrapEmailDocument(`
    <div style="max-width: 600px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 10px; overflow: hidden; background: #ffffff;">
      <div style="padding: 18px 24px; border-bottom: 2px solid #b91c1c; background: #ffffff;">
        <h2 style="margin: 0; font-size: 17px; color: #0f172a;">ETS Djaloudi Fares — Service Extincteurs Est</h2>
        <p style="margin: 4px 0 0; font-size: 12px; color: #64748b;">El-Khroub, Constantine · Algérie</p>
      </div>
      <div style="padding: 24px; color: #18181b; background: #ffffff;">
        <div dir="rtl" style="margin-bottom: 20px;">
          <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-right: 4px solid #b91c1c; border-radius: 8px; padding: 14px 16px; margin-bottom: 16px;">
            <div style="font-size: 15px; font-weight: 700; color: #0f172a; margin-bottom: 6px;">
              الفاتورة الرسمية رقم <span dir="ltr" style="color: #b91c1c;">${safeInvoiceNumber}</span> — ${safeCompanyName}
            </div>
            <p style="margin: 0; font-size: 13px; color: #334155; line-height: 1.75;">
              تجدون رفقة هذه الرسالة الفاتورة الرسمية بصيغة PDF الخاصة بالعملية (<strong>${opAr}</strong> — ${taxNoteAr}) للطلب المرجعي <strong dir="ltr">${safeOrderSerial}</strong>${dateClauseAr}.
            </p>
          </div>
          <p style="margin: 0; font-size: 14px; color: #0f172a;">
            المبلغ الإجمالي النهائي: <strong dir="ltr" style="font-family: monospace; color: #b91c1c;">${safeTotal} DZD</strong>
          </p>
        </div>
        <hr style="border: none; border-top: 1px solid #e2e8f0; margin: 18px 0;" />
        <div dir="ltr" style="font-size: 13px; color: #334155; line-height: 1.65;">
          <p style="margin: 0 0 8px;">
            Veuillez trouver ci-joint votre facture officielle <strong>N° ${safeInvoiceNumber}</strong> au format PDF pour <strong>${safeCompanyName}</strong> (${opFr} · ${taxNoteFr} — Commande <strong>${safeOrderSerial}</strong>${dateClauseFr}).
          </p>
          <p style="margin: 0 0 6px;">
            Montant net à payer : <strong style="color: #0f172a;">${safeTotal} DZD</strong>
          </p>
          <p style="margin: 0; font-size: 12px; color: #64748b;">
            ETS Djaloudi Fares · El-Khroub, Constantine · Tél : 07 71 63 39 02
          </p>
        </div>
      </div>
    </div>
  `);

  const text = [
    `الفاتورة الرسمية رقم ${payload.invoiceNumber} — ${payload.companyName}`,
    `تجدون رفقة هذه الرسالة الفاتورة الرسمية بصيغة PDF (${opAr} — ${taxNoteAr}) للطلب المرجعي ${payload.orderSerialNumber}${payload.invoiceDateDmy ? ` بتاريخ ${payload.invoiceDateDmy}` : ''}.`,
    `المبلغ الإجمالي النهائي: ${payload.totalTtcFormatted} DZD`,
    '',
    `Veuillez trouver ci-joint votre facture officielle N° ${payload.invoiceNumber} (PDF) pour ${payload.companyName} (${opFr} · ${taxNoteFr} — Commande ${payload.orderSerialNumber}).`,
    `Montant net à payer : ${payload.totalTtcFormatted} DZD`,
    'ETS Djaloudi Fares — El-Khroub, Constantine · Tél : 07 71 63 39 02',
  ].join('\n');

  try {
    const transporter = getSmtpTransporter(smtpHost, smtpPort, smtpUser, smtpPass);
    const info = await transporter.sendMail({
      from: smtpFrom,
      replyTo,
      to: payload.recipientEmail,
      subject,
      text,
      html,
      attachments: [
        {
          filename: payload.pdfFilename,
          content: payload.pdfBuffer,
          contentType: 'application/pdf',
        },
      ],
    });

    db.prepare(
      `INSERT INTO email_dispatches (
         id, recipient_email, company_name, subject, generated_username,
         delivery_mode, status, dispatch_category, operation_type, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      crypto.randomUUID(),
      payload.recipientEmail,
      payload.companyName,
      subject,
      payload.invoiceNumber,
      'smtp',
      'sent_via_smtp',
      'invoice',
      payload.operationType,
      new Date().toISOString()
    );

    return { messageId: String(info.messageId || '') };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'delivery error';
    db.prepare(
      `INSERT INTO email_dispatches (
         id, recipient_email, company_name, subject, generated_username,
         delivery_mode, status, dispatch_category, operation_type, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      crypto.randomUUID(),
      payload.recipientEmail,
      payload.companyName,
      subject,
      payload.invoiceNumber,
      'smtp_error',
      `smtp_failed: ${msg.slice(0, 220)}`,
      'invoice',
      payload.operationType,
      new Date().toISOString()
    );
    const deliveryErr = new Error(msg) as Error & { code?: string };
    deliveryErr.code = 'EMAIL_DELIVERY_FAILED';
    throw deliveryErr;
  }
}

export interface PaymentReminderEmailPayload {
  companyId: string;
  companyName: string;
  wilayaCode: string;
  wilayaNameAr: string;
  wilayaNameFr: string;
  companyPhone: string;
  recipientEmail: string;
  targetKind: 'maintenance' | 'cylinder';
  orderId: string;
  serialNumber: string;
  amountDzd: number | null;
  deliveredDateDmy: string;
  sentByName: string;
}

export interface PaymentReminderDispatchRecord {
  id: string;
  company_id: string;
  company_name: string;
  wilaya_code: string;
  company_phone: string;
  recipient_email: string;
  target_kind: 'maintenance' | 'cylinder';
  order_id: string;
  serial_number: string;
  amount_dzd: number | null;
  subject: string;
  delivery_mode: string;
  status: string;
  sent_by_name: string;
  created_at: string;
}

export async function sendPaymentReminderEmail(
  payload: PaymentReminderEmailPayload
): Promise<{ dispatch: PaymentReminderDispatchRecord; deliveryMode: 'smtp' | 'logged' }> {
  const { smtpUser, smtpPass, smtpHost, smtpPort, smtpFrom, replyTo } = resolveSmtpConfig();

  const isMaintenance = payload.targetKind === 'maintenance';
  const hasAmount = typeof payload.amountDzd === 'number' && Number.isFinite(payload.amountDzd) && payload.amountDzd > 0;
  const formattedAmountAr = hasAmount
    ? `${Math.round(payload.amountDzd!).toLocaleString('fr-FR')} دج`
    : 'حسب الفاتورة المسلمة';
  const formattedAmountFr = hasAmount
    ? `${Math.round(payload.amountDzd!).toLocaleString('fr-FR')} DZD`
    : 'Selon facture remise';

  const serviceLabelAr = isMaintenance
    ? 'صيانة وتعبئة قارورات إطفاء الحريق'
    : 'توريد وتوصيل قارورات إطفاء جديدة';
  const serviceLabelFr = isMaintenance
    ? 'Maintenance et recharge des extincteurs d’incendie'
    : 'Fourniture et livraison d’extincteurs neufs';

  const subject = `تذكير رسمي بتسوية المستحقات (${payload.serialNumber}) — ${payload.companyName} | ETS Djaloudi Fares`;

  const safeCompanyName = formatEmailBidiField(payload.companyName);
  const safeWilayaAr = formatEmailBidiField(payload.wilayaNameAr);
  const safeWilayaFr = formatEmailBidiField(payload.wilayaNameFr);
  const safePhone = escapeHtml(payload.companyPhone);
  const safeSerial = escapeHtml(payload.serialNumber);
  const safeDate = escapeHtml(payload.deliveredDateDmy);
  const safeAmountAr = escapeHtml(formattedAmountAr);
  const safeAmountFr = escapeHtml(formattedAmountFr);

  const html = wrapEmailDocument(`
    <div style="max-width: 640px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 10px; overflow: hidden; background: #ffffff;">
      <div style="padding: 18px 24px; border-bottom: 2px solid #b91c1c; background: #ffffff;">
        <div style="font-size: 17px; font-weight: 700; margin: 0; color: #0f172a;">ETS Djaloudi Fares — Service Extincteurs Est</div>
        <div style="margin-top: 4px; font-size: 12px; color: #64748b;">El-Khroub, Constantine · Algérie</div>
      </div>

      <div style="padding: 24px; color: #18181b; background: #ffffff;">
        <div dir="rtl" style="text-align: right;">
          <p style="margin: 0 0 12px; font-size: 15px; font-weight: 700; color: #0f172a;">
            السادة إدارة مؤسسة ${safeCompanyName} المحترمين،
          </p>

          <p style="margin: 0 0 14px; font-size: 14px; color: #334155; line-height: 1.8;">
            تحية طيبة وبعد، نشكركم جزيل الشكر على ثقتكم في خدمات <strong>ETS Djaloudi Fares</strong> وحرصكم الدائم على معايير السلامة والوقاية داخل مؤسستكم.
          </p>

          <p style="margin: 0 0 16px; font-size: 14px; color: #1e293b; line-height: 1.8;">
            نود تذكيركم بأن فترة المهلة المحددة لتسوية المستحقات المالية قد انتهت بخصوص العملية المنجزة والمسلَّمة لمؤسستكم وفق البيانات التالية:
          </p>

          <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-right: 4px solid #b91c1c; border-radius: 8px; padding: 14px 16px; margin-bottom: 16px;">
            <table style="width: 100%; border-collapse: collapse; font-size: 13px;">
              <tr>
                <td style="padding: 6px 0; color: #64748b; width: 40%;">طبيعة الخدمة:</td>
                <td style="padding: 6px 0; color: #0f172a; font-weight: 700;">${serviceLabelAr}</td>
              </tr>
              <tr>
                <td style="padding: 6px 0; color: #64748b;">الرقم المرجعي للعملية:</td>
                <td style="padding: 6px 0; color: #0f172a; font-weight: 700; font-family: monospace;" dir="ltr">${safeSerial}</td>
              </tr>
              <tr>
                <td style="padding: 6px 0; color: #64748b;">تاريخ التسليم:</td>
                <td style="padding: 6px 0; color: #0f172a; font-weight: 600; font-family: monospace;" dir="ltr">${safeDate}</td>
              </tr>
              <tr>
                <td style="padding: 6px 0; color: #64748b;">الولاية / الهاتف:</td>
                <td style="padding: 6px 0; color: #0f172a; font-weight: 600;">${safeWilayaAr} · <span dir="ltr" style="font-family: monospace;">${safePhone}</span></td>
              </tr>
              <tr>
                <td style="padding: 10px 0 4px; color: #64748b; border-top: 1px solid #e2e8f0;">المبلغ المستحق للدفع:</td>
                <td style="padding: 10px 0 4px; color: #b91c1c; font-size: 16px; font-weight: 800; border-top: 1px solid #e2e8f0;">${safeAmountAr}</td>
              </tr>
            </table>
          </div>

          <p style="margin: 0 0 12px; font-size: 14px; color: #1e293b; line-height: 1.8;">
            نرجو من سيادتكم تسوية المبلغ المستحق في أقرب الآجال الممكنة، وفي حال تم التسديد مؤخراً يرجى إعلامنا وتجاهل هذا التذكير.
          </p>

          <p style="margin: 0; font-size: 13px; font-weight: 700; color: #0f172a;">
            مع فائق الاحترام والتقدير،<br />
            <span style="color: #b91c1c;">الإدارة التجارية والمالية — ETS Djaloudi Fares</span>
          </p>
        </div>

        <hr style="border: none; border-top: 1px solid #e2e8f0; margin: 22px 0;" />

        <div dir="ltr" style="text-align: left; font-size: 13px; color: #334155; line-height: 1.7;">
          <p style="margin: 0 0 8px; font-weight: 700; color: #0f172a;">
            Objet : Rappel amiable de règlement — Réf. ${safeSerial} (${safeCompanyName})
          </p>
          <p style="margin: 0 0 10px;">
            Madame, Monsieur, la Direction de <strong>${safeCompanyName}</strong> (${safeWilayaFr}),
          </p>
          <p style="margin: 0 0 10px;">
            Nous vous informons que le délai de règlement accordé pour la prestation <strong>${serviceLabelFr}</strong> (Commande <strong>${safeSerial}</strong>, livrée le <strong>${safeDate}</strong>) d’un montant de <strong style="color: #b91c1c;">${safeAmountFr}</strong> est arrivé à échéance.
          </p>
          <p style="margin: 0 0 10px;">
            Nous vous prions de bien vouloir procéder au règlement de cette somme dans les plus brefs délais. Si votre paiement a déjà été effectué, veuillez ne pas tenir compte de ce rappel.
          </p>
          <p style="margin: 0; font-size: 12px; color: #64748b;">
            Cordialement, ETS Djaloudi Fares — El-Khroub, Constantine · Tél : 07 71 63 39 02
          </p>
        </div>
      </div>
    </div>
  `);

  const text = [
    `السادة إدارة مؤسسة ${payload.companyName} المحترمين،`,
    `تذكير رسمي بتسوية المستحقات المالية للعملية المرجعية ${payload.serialNumber} (تاريخ التسليم: ${payload.deliveredDateDmy}) بمبلغ: ${formattedAmountAr}.`,
    '',
    `Objet : Rappel amiable de règlement — Réf. ${payload.serialNumber} (${payload.companyName})`,
    `Prestation : ${serviceLabelFr} — Montant : ${formattedAmountFr}.`,
    'ETS Djaloudi Fares — El-Khroub, Constantine · Tél : 07 71 63 39 02',
  ].join('\n');

  let deliveryMode: 'smtp' | 'logged' = 'logged';
  let status = 'queued_local_log';

  if (smtpUser && smtpPass) {
    try {
      const transporter = getSmtpTransporter(smtpHost, smtpPort, smtpUser, smtpPass);
      await transporter.sendMail({
        from: smtpFrom,
        replyTo,
        to: payload.recipientEmail,
        subject,
        text,
        html,
      });
      deliveryMode = 'smtp';
      status = 'sent_via_smtp';
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'delivery error';
      deliveryMode = 'logged';
      status = `smtp_failed: ${msg.slice(0, 200)}`;
    }
  } else {
    deliveryMode = 'logged';
    status = 'smtp_not_configured';
  }

  const dispatchId = crypto.randomUUID();
  const createdAt = new Date().toISOString();

  db.prepare(
    `INSERT INTO payment_reminder_dispatches (
       id, company_id, company_name, wilaya_code, company_phone, recipient_email,
       target_kind, order_id, serial_number, amount_dzd, subject,
       delivery_mode, status, sent_by_name, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    dispatchId,
    payload.companyId,
    payload.companyName,
    payload.wilayaCode,
    payload.companyPhone,
    payload.recipientEmail,
    payload.targetKind,
    payload.orderId,
    payload.serialNumber,
    payload.amountDzd ?? null,
    subject,
    deliveryMode,
    status,
    payload.sentByName,
    createdAt
  );

  const dispatch = db
    .prepare('SELECT * FROM payment_reminder_dispatches WHERE id = ?')
    .get(dispatchId) as unknown as PaymentReminderDispatchRecord;

  if (deliveryMode !== 'smtp' && smtpUser && smtpPass) {
    const err = new Error(status) as Error & { code?: string; dispatch?: PaymentReminderDispatchRecord };
    err.code = 'EMAIL_DELIVERY_FAILED';
    err.dispatch = dispatch;
    throw err;
  }

  return { dispatch, deliveryMode };
}
