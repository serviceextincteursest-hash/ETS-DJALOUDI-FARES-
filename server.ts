import 'dotenv/config';
import { spawn } from 'child_process';
import crypto from 'crypto';
import express, { type NextFunction, type Request, type Response } from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import zlib from 'zlib';
import {
  authenticateToken,
  cleanupExpiredSessions,
  createRateLimiter,
  csrfProtectionMiddleware,
  extractTokenFromRequest,
  isRequestHttps,
  type UserRole,
} from './server/auth.ts';
import { closeDatabase, createDatabaseBackup, initDatabase, pingDatabase } from './server/db.ts';
import {
  getPreviewTraces,
  previewTraceMiddleware,
  recordBackgroundError,
  recordServerError,
  requestMonitoringMiddleware,
} from './server/monitoring.ts';
import {
  checkOverduePrivatePayments,
  checkPeriodicMaintenanceDue,
  setupWebSocketServer,
} from './server/realtime.ts';
import { adminRoutes } from './server/routes/adminRoutes.ts';
import { authRoutes } from './server/routes/authRoutes.ts';
import { companyRoutes } from './server/routes/companyRoutes.ts';
import { employeeRoutes } from './server/routes/employeeRoutes.ts';

const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';
const isPlatformOffline =
  isProduction && (process.env.PLATFORM_OFFLINE ?? 'false').trim().toLowerCase() === 'true';

const SERVER_BOOT_ID = crypto.randomBytes(6).toString('hex');

const SELF_DESTRUCT_SW_JS = `
self.addEventListener('install', () => { self.skipWaiting(); });
self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    try {
      const keys = await caches.keys();
      await Promise.all(keys.map((k) => caches.delete(k)));
    } catch {}
    try {
      await self.registration.unregister();
    } catch {}
  })());
});
`.trim();

const OFFLINE_HTML = `<!doctype html>
<html lang="ar" dir="rtl">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="robots" content="noindex, nofollow, noarchive" />
    <title>غير متاح حالياً</title>
    <style>
      html, body {
        margin: 0;
        padding: 0;
        min-height: 100vh;
        min-height: 100dvh;
        background: #0A0A0C;
        color: #E4E4E7;
        font-family: system-ui, -apple-system, sans-serif;
        display: flex;
        align-items: center;
        justify-content: center;
        text-align: center;
      }
      .box {
        padding: 32px 24px;
        max-width: 380px;
      }
      h1 {
        font-size: 1.15rem;
        font-weight: 700;
        margin: 0 0 8px 0;
        color: #FFFFFF;
      }
      p {
        font-size: 0.9rem;
        margin: 0;
        color: #A1A1AA;
        line-height: 1.6;
      }
    </style>
  </head>
  <body>
    <div class="box">
      <h1>الموقع غير متاح حالياً</h1>
      <p>Ce site est actuellement indisponible.</p>
    </div>
    <script>
      try {
        if ('serviceWorker' in navigator) {
          navigator.serviceWorker.getRegistrations().then(function (regs) {
            regs.forEach(function (r) { r.unregister(); });
          }).catch(function () {});
        }
        if ('caches' in window) {
          caches.keys().then(function (keys) {
            keys.forEach(function (k) { caches.delete(k); });
          }).catch(function () {});
        }
      } catch (e) {}
    </script>
  </body>
</html>`;

const AI_SCRAPER_OR_CLONER_UA_RE =
  /(?:GPTBot|ChatGPT-User|OAI-SearchBot|ClaudeBot|Claude-Web|anthropic-ai|Google-Extended|CCBot|PerplexityBot|Bytespider|Applebot-Extended|Amazonbot|Meta-ExternalAgent|cohere-ai|Diffbot|YouBot|HTTrack|WebCopier|SiteSucker|Scrapy|Wget\/|nikto|sqlmap|nuclei|gobuster|dirbuster)/i;

const PUBLIC_SOCIAL_PREVIEW_PATHS = new Set([
  '/og-card-v2.jpg',
  '/og-image.png',
  '/logo.png',
  '/logo-mark.png',
]);

// Never gzip text/html in Node so reverse proxies (e.g. AI Studio nginx sub_filter) can inject iframe bootstrap scripts cleanly.
const COMPRESSIBLE_CT_RE =
  /^(text\/(css|javascript|plain|xml)|application\/(json|javascript|ecmascript|xml|manifest\+json)|image\/svg\+xml)/i;

const JS_OR_CSS_CT_RE = /^(text\/(javascript|css)|application\/(javascript|ecmascript))/i;

const STATIC_ASSET_EXT_RE =
  /\.(?:js|mjs|cjs|ts|tsx|jsx|css|map|json|webmanifest|svg|png|jpe?g|webp|gif|ico|woff2?|ttf|eot|mp3|wav|pdf|wasm)$/i;

function isStaticAssetOrModulePath(reqPath: string): boolean {
  if (
    reqPath.startsWith('/assets/') ||
    reqPath.startsWith('/src/') ||
    reqPath.startsWith('/@vite/') ||
    reqPath === '/@react-refresh' ||
    reqPath.startsWith('/@fs/') ||
    reqPath.startsWith('/@id/') ||
    reqPath.startsWith('/node_modules/')
  ) {
    return true;
  }
  return STATIC_ASSET_EXT_RE.test(reqPath);
}

function isNonHtmlFetchDestination(req: Request): boolean {
  const dest = String(req.headers['sec-fetch-dest'] || '').toLowerCase();
  return (
    dest === 'script' ||
    dest === 'style' ||
    dest === 'worker' ||
    dest === 'sharedworker' ||
    dest === 'font' ||
    dest === 'image'
  );
}

function stripInlineSourceMap(body: Buffer, ct: string): Buffer {
  if (isProduction || !JS_OR_CSS_CT_RE.test(ct)) return body;
  const marker = body.lastIndexOf('sourceMappingURL=data:');
  if (marker === -1) return body;
  const lineCommentStart = body.lastIndexOf('//#', marker);
  const blockCommentStart = body.lastIndexOf('/*#', marker);
  const commentStart = Math.max(lineCommentStart, blockCommentStart);
  if (commentStart === -1) return body;
  // Only strip genuine trailing sourceMappingURL comments near EOF
  const afterMarker = body.subarray(marker).toString('utf8');
  if (!/^sourceMappingURL=data:[^\r\n*]*(?:\*\/)?[\r\n\s]*$/i.test(afterMarker)) {
    return body;
  }
  const trimPos =
    commentStart > 0 && body[commentStart - 1] === 0x0a ? commentStart - 1 : commentStart;
  return body.subarray(0, trimPos);
}

function chunkToBuffer(chunk: unknown, enc?: BufferEncoding): Buffer {
  if (Buffer.isBuffer(chunk)) return chunk;
  if (chunk instanceof Uint8Array || ArrayBuffer.isView(chunk)) {
    return Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
  }
  return Buffer.from(String(chunk), enc);
}

function lightweightCompressionMiddleware(req: Request, res: Response, next: NextFunction) {
  if (
    req.method === 'HEAD' ||
    req.path.startsWith('/assets/') ||
    req.path === '/api/admin/export-project' ||
    req.path.startsWith('/api/admin/backups/')
  ) {
    next();
    return;
  }

  const acceptEncoding = String(req.headers['accept-encoding'] || '');
  const wantsGzip = /\bgzip\b/i.test(acceptEncoding);
  if (!wantsGzip && isProduction) {
    next();
    return;
  }

  const origWriteHead = res.writeHead.bind(res);
  const origWrite = res.write.bind(res);
  const origEnd = res.end.bind(res);
  const chunks: Buffer[] = [];
  let decided = false;
  let passthrough = false;
  let pendingStatusCode: number | null = null;
  let pendingStatusMessage: string | undefined;

  const shouldBypass = (): boolean => {
    if (res.headersSent) return true;
    const ce = res.getHeader('Content-Encoding');
    if (ce) return true;
    const ct = String(res.getHeader('Content-Type') || '');
    if (!ct || !COMPRESSIBLE_CT_RE.test(ct)) return true;
    return false;
  };

  res.writeHead = ((
    statusCode: number,
    statusMessageOrHeaders?: string | http.OutgoingHttpHeaders | http.OutgoingHttpHeader[],
    headersArg?: http.OutgoingHttpHeaders | http.OutgoingHttpHeader[]
  ): Response => {
    let statusMessage: string | undefined;
    let headersObj: http.OutgoingHttpHeaders | http.OutgoingHttpHeader[] | undefined;
    if (typeof statusMessageOrHeaders === 'string') {
      statusMessage = statusMessageOrHeaders;
      headersObj = headersArg;
    } else {
      headersObj = statusMessageOrHeaders;
    }
    if (headersObj) {
      if (Array.isArray(headersObj)) {
        if (headersObj.length > 0 && Array.isArray(headersObj[0])) {
          for (const pair of headersObj as Array<[string, string | number | readonly string[]]>) {
            if (pair[0] && pair[1] !== undefined) res.setHeader(pair[0], pair[1]);
          }
        } else {
          for (let i = 0; i + 1 < headersObj.length; i += 2) {
            const key = String(headersObj[i]);
            const val = headersObj[i + 1];
            if (key && val !== undefined) res.setHeader(key, val as string | number);
          }
        }
      } else {
        for (const [k, v] of Object.entries(headersObj)) {
          if (v !== undefined) res.setHeader(k, v);
        }
      }
    }
    if (!decided) {
      decided = true;
      passthrough = shouldBypass();
    }
    if (passthrough) {
      if (statusMessage !== undefined) {
        return origWriteHead(statusCode, statusMessage);
      }
      return origWriteHead(statusCode);
    }
    pendingStatusCode = statusCode;
    pendingStatusMessage = statusMessage;
    res.statusCode = statusCode;
    if (statusMessage !== undefined) {
      res.statusMessage = statusMessage;
    }
    res.removeHeader('Content-Length');
    return res;
  }) as Response['writeHead'];

  res.write = ((
    chunk: unknown,
    encodingOrCb?: BufferEncoding | ((error: Error | null | undefined) => void),
    cb?: (error: Error | null | undefined) => void
  ): boolean => {
    if (!decided) {
      decided = true;
      passthrough = shouldBypass();
    }
    if (passthrough) {
      res.writeHead = origWriteHead;
      return origWrite(
        chunk as string,
        encodingOrCb as BufferEncoding,
        cb as (error: Error | null | undefined) => void
      );
    }
    if (chunk) {
      const enc = typeof encodingOrCb === 'string' ? encodingOrCb : undefined;
      chunks.push(chunkToBuffer(chunk, enc));
    }
    if (typeof encodingOrCb === 'function') encodingOrCb(null);
    else if (typeof cb === 'function') cb(null);
    return true;
  }) as Response['write'];

  res.end = ((
    chunk?: unknown,
    encodingOrCb?: BufferEncoding | (() => void),
    cb?: () => void
  ): Response => {
    if (!decided) {
      decided = true;
      passthrough = shouldBypass();
    }
    if (passthrough) {
      res.writeHead = origWriteHead;
      return origEnd(
        chunk as string,
        encodingOrCb as BufferEncoding,
        cb as (() => void) | undefined
      );
    }

    if (chunk) {
      const enc = typeof encodingOrCb === 'string' ? encodingOrCb : undefined;
      chunks.push(chunkToBuffer(chunk, enc));
    }

    const doneCb =
      typeof encodingOrCb === 'function' ? encodingOrCb : typeof cb === 'function' ? cb : undefined;
    const ct = String(res.getHeader('Content-Type') || '');
    const body = stripInlineSourceMap(Buffer.concat(chunks), ct);
    const finalStatus = pendingStatusCode ?? res.statusCode;

    const applyStatus = () => {
      if (pendingStatusCode !== null) {
        res.statusCode = finalStatus;
        if (pendingStatusMessage !== undefined) {
          res.statusMessage = pendingStatusMessage;
        }
      }
    };

    const finishRaw = (payload: Buffer) => {
      if (res.writableEnded) return;
      res.writeHead = origWriteHead;
      applyStatus();
      if (finalStatus === 204 || finalStatus === 304) {
        res.removeHeader('Content-Length');
        origEnd(doneCb as (() => void) | undefined);
        return;
      }
      res.removeHeader('Content-Length');
      res.setHeader('Content-Length', payload.length);
      origEnd(payload, doneCb as (() => void) | undefined);
    };

    // Skip gzip overhead for tiny payloads (< 1 KB), huge payloads (> 5 MB), or when client does not accept gzip
    if (
      !wantsGzip ||
      body.length < 1024 ||
      body.length > 5 * 1024 * 1024 ||
      finalStatus === 204 ||
      finalStatus === 304
    ) {
      finishRaw(body);
      return res;
    }

    zlib.gzip(body, { level: 4 }, (err, compressed) => {
      if (res.writableEnded) return;
      if (err) {
        finishRaw(body);
        return;
      }
      res.writeHead = origWriteHead;
      applyStatus();
      res.removeHeader('Content-Length');
      res.setHeader('Content-Encoding', 'gzip');
      res.setHeader('Vary', 'Accept-Encoding');
      res.setHeader('Content-Length', compressed.length);
      origEnd(compressed, doneCb as (() => void) | undefined);
    });
    return res;
  }) as Response['end'];

  next();
}

async function bootstrap() {
  initDatabase();
  checkPeriodicMaintenanceDue();

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
    if (!PUBLIC_SOCIAL_PREVIEW_PATHS.has(req.path)) {
      res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive, nosnippet, noimageindex');
    }
    if (isProduction) {
      res.setHeader(
        'Content-Security-Policy',
        "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob:; media-src 'self' data: blob:; connect-src 'self' ws: wss:; object-src 'none'; base-uri 'self'; form-action 'self'"
      );
      if (isRequestHttps(req)) {
        res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
      }
    }
    next();
  });

  app.get('/robots.txt', (_req, res) => {
    const distRobots = path.resolve(process.cwd(), 'dist', 'robots.txt');
    const publicRobots = path.resolve(process.cwd(), 'public', 'robots.txt');
    const filePath = isProduction && fs.existsSync(distRobots) ? distRobots : publicRobots;
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    if (fs.existsSync(filePath)) {
      res.sendFile(filePath);
      return;
    }
    res.send('User-agent: *\nDisallow: /\n');
  });

  app.use((req, res, next) => {
    if (req.path === '/robots.txt') {
      next();
      return;
    }
    const ua = String(req.headers['user-agent'] || '');
    if (ua && AI_SCRAPER_OR_CLONER_UA_RE.test(ua)) {
      res.setHeader('Cache-Control', 'no-store');
      res.status(403).end();
      return;
    }
    if (/\.map$/i.test(req.path) || (/\/\.[^/]+/.test(req.path) && !req.path.startsWith('/.well-known/'))) {
      res.setHeader('Cache-Control', 'no-store');
      res.status(404).end();
      return;
    }
    if (isProduction && (req.path.startsWith('/src/') || /\.(?:ts|tsx)$/i.test(req.path))) {
      res.setHeader('Cache-Control', 'no-store');
      res.status(404).end();
      return;
    }
    next();
  });

  app.get('/__diag/preview-trace', (req, res, next) => {
    const remote = req.socket.remoteAddress || '';
    const isDirectLoopback =
      remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1';
    if (
      !isDirectLoopback ||
      req.headers['x-forwarded-for'] ||
      req.headers['x-real-ip'] ||
      req.headers['x-forwarded-host']
    ) {
      next();
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json(getPreviewTraces());
  });

  app.use(previewTraceMiddleware);
  app.use(requestMonitoringMiddleware);
  app.use(lightweightCompressionMiddleware);
  app.use(express.json({ limit: '256kb' }));

  const globalApiRateLimiter = createRateLimiter({
    windowMs: 60 * 1000,
    maxAttempts: 300,
    messageAr: 'تم إرسال عدد كبير جداً من الطلبات في وقت قصير. يرجى الانتظار لحظة.',
    messageFr: 'Trop de requêtes envoyées en peu de temps. Veuillez patienter un instant.',
  });

  app.use('/api', globalApiRateLimiter);

  app.get('/api/health', (_req, res) => {
    const dbOk = pingDatabase();
    let distStamp = 'vite';
    try {
      const idxPath = path.resolve(process.cwd(), 'dist', 'index.html');
      if (fs.existsSync(idxPath)) {
        distStamp = String(Math.round(fs.statSync(idxPath).mtimeMs));
      }
    } catch {
      distStamp = 'vite';
    }
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
    res.setHeader('Pragma', 'no-cache');
    res.status(dbOk ? 200 : 503).json({
      ok: dbOk,
      status: isPlatformOffline ? 'offline' : 'online',
      dbOk,
      buildId: `${SERVER_BOOT_ID}:${distStamp}`,
      uptimeSec: Math.round(process.uptime()),
    });
  });

  if (isPlatformOffline) {
    app.get(['/sw.js', '/registerSW.js'], (_req, res) => {
      res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
      res.setHeader('Pragma', 'no-cache');
      res.send(SELF_DESTRUCT_SW_JS);
    });

    app.use('/api', (_req, res) => {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
      res.status(503).json({
        error: 'PLATFORM_OFFLINE',
        messageAr: 'الموقع غير متاح حالياً.',
        messageFr: 'Ce site est actuellement indisponible.',
      });
    });

    app.use((_req, res) => {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
      res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.status(200).send(OFFLINE_HTML);
    });

    const offlineServer = http.createServer(app);
    offlineServer.on('upgrade', (_req, socket) => {
      socket.write('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
      socket.destroy();
    });
    offlineServer.listen(PORT, '0.0.0.0', () => {
      console.log(`Platform locked (OFFLINE 503 mode) on http://0.0.0.0:${PORT}`);
    });
    let offlineShuttingDown = false;
    const shutdownOffline = (signal: string) => {
      if (offlineShuttingDown) return;
      offlineShuttingDown = true;
      console.log(`Received ${signal} in offline mode, flushing database and shutting down...`);
      offlineServer.close(() => {
        closeDatabase();
        process.exit(0);
      });
      offlineServer.closeIdleConnections?.();
      setTimeout(() => {
        closeDatabase();
        process.exit(0);
      }, 5000).unref?.();
    };
    process.on('SIGTERM', () => shutdownOffline('SIGTERM'));
    process.on('SIGINT', () => shutdownOffline('SIGINT'));
    return;
  }

  app.use('/api', csrfProtectionMiddleware);
  app.use('/api', authRoutes);
  app.use('/api/admin', adminRoutes);
  app.use('/api/company', companyRoutes);
  app.use('/api/employee', employeeRoutes);
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'NOT_FOUND' });
  });

  // Safe Express error boundary: never leak SQL or stack details to clients
  app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
    recordServerError(req.method, req.originalUrl || req.path, 500, err);
    if (!res.headersSent) {
      res.status(500).json({
        error: 'INTERNAL_SERVER_ERROR',
        messageAr: 'حدث خطأ تقني غير متوقع في الخادم. يرجى المحاولة بعد لحظات.',
        messageFr: 'Une erreur technique est survenue sur le serveur. Veuillez réessayer.',
      });
    }
  });

  const server = http.createServer(app);
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;
  const wss = setupWebSocketServer(server);

  const GUIDE_PDF_ALLOWLIST: Record<string, string> = {
    'service-extincteurs-est-guide-ar.pdf': 'SERVICE-EXTINCTEURS-EST-Guide-Utilisation-AR.pdf',
    'service-extincteurs-est-guide-fr.pdf': 'SERVICE-EXTINCTEURS-EST-Guide-Utilisation-FR.pdf',
  };

  app.get('/guides/:filename', (req, res, next) => {
    const downloadName = GUIDE_PDF_ALLOWLIST[req.params.filename];
    if (!downloadName) {
      next();
      return;
    }
    const distFile = path.resolve(process.cwd(), 'dist', 'guides', req.params.filename);
    const publicFile = path.resolve(process.cwd(), 'public', 'guides', req.params.filename);
    const filePath = isProduction && fs.existsSync(distFile) ? distFile : publicFile;
    if (!fs.existsSync(filePath)) {
      res.status(404).end();
      return;
    }
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${downloadName}"`);
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.sendFile(filePath);
  });

  const rootDir = process.cwd();
  const distPath = path.resolve(rootDir, 'dist');
  const distStagingPath = path.resolve(rootDir, 'dist.__staging');
  const distOldPath = path.resolve(rootDir, 'dist.__old');
  const publicPath = path.resolve(rootDir, 'public');
  const distIndexPath = path.join(distPath, 'index.html');
  const distAssetsDir = path.join(distPath, 'assets');

  // Clean up any leftover atomic build staging folders from an interrupted shutdown
  for (const leftover of [distStagingPath, distOldPath]) {
    try {
      if (fs.existsSync(leftover)) {
        fs.rmSync(leftover, { recursive: true, force: true });
      }
    } catch {
      // Ignore cleanup error
    }
  }

  const getLatestSourceMtimeMs = (): number => {
    let latest = 0;
    const inspectPath = (target: string) => {
      try {
        const st = fs.statSync(target);
        if (st.mtimeMs > latest) latest = st.mtimeMs;
      } catch {
        // Ignore missing path
      }
    };
    const walkDir = (dir: string) => {
      try {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) {
            walkDir(full);
          } else {
            inspectPath(full);
          }
        }
      } catch {
        // Ignore unreadable dir
      }
    };
    inspectPath(path.join(rootDir, 'index.html'));
    inspectPath(path.join(rootDir, 'vite.config.ts'));
    inspectPath(path.join(rootDir, 'package.json'));
    walkDir(path.join(rootDir, 'src'));
    walkDir(publicPath);
    return latest;
  };

  const hasAllDistHtmlAssetsOnDisk = (): boolean => {
    try {
      const html = fs.readFileSync(distIndexPath, 'utf8');
      const assetRe = /\/assets\/([A-Za-z0-9._-]+\.(?:js|mjs|css))/g;
      let match: RegExpExecArray | null;
      let foundEntryAsset = false;
      while ((match = assetRe.exec(html)) !== null) {
        foundEntryAsset = true;
        const assetFile = path.join(distAssetsDir, match[1]);
        if (!fs.existsSync(assetFile)) {
          return false;
        }
      }
      return foundEntryAsset;
    } catch {
      return false;
    }
  };

  const computeIsDistFresh = (): boolean => {
    if (process.env.FORCE_VITE_DEV === 'true') return false;
    try {
      if (!fs.existsSync(distIndexPath) || !fs.existsSync(distAssetsDir)) return false;
      const distMtime = fs.statSync(distIndexPath).mtimeMs;
      const latestSrc = getLatestSourceMtimeMs();
      if (distMtime + 1500 < latestSrc) return false;
      return hasAllDistHtmlAssetsOnDisk();
    } catch {
      return false;
    }
  };

  // Enforce strict no-store on all HTML responses (including Vite dev middleware, which uses res.end without calling res.writeHead)
  const enforceHtmlNoCacheMiddleware = (req: Request, res: Response, next: NextFunction) => {
    if (
      (req.method === 'GET' || req.method === 'HEAD') &&
      !isViteDevRequestPath(req.path) &&
      !isStaticAssetOrModulePath(req.path) &&
      !req.path.startsWith('/api/')
    ) {
      delete req.headers['if-none-match'];
      delete req.headers['if-modified-since'];
    }

    const applyNoStoreIfHtml = () => {
      if (res.headersSent) return;
      const ct = String(res.getHeader('Content-Type') || '').toLowerCase();
      if (ct.includes('text/html')) {
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
        res.setHeader('Pragma', 'no-cache');
        res.setHeader('Expires', '0');
        res.removeHeader('ETag');
        res.removeHeader('Last-Modified');
      }
    };

    const origWriteHead = res.writeHead.bind(res);
    const origWrite = res.write.bind(res);
    const origEnd = res.end.bind(res);

    res.writeHead = ((
      statusCode: number,
      statusMessageOrHeaders?: string | http.OutgoingHttpHeaders | http.OutgoingHttpHeader[],
      headersArg?: http.OutgoingHttpHeaders | http.OutgoingHttpHeader[]
    ): Response => {
      let statusMessage: string | undefined;
      let headersObj: http.OutgoingHttpHeaders | http.OutgoingHttpHeader[] | undefined;
      if (typeof statusMessageOrHeaders === 'string') {
        statusMessage = statusMessageOrHeaders;
        headersObj = headersArg;
      } else {
        headersObj = statusMessageOrHeaders;
      }

      if (headersObj && !Array.isArray(headersObj)) {
        for (const [k, v] of Object.entries(headersObj)) {
          if (v !== undefined) res.setHeader(k, v);
        }
      } else if (Array.isArray(headersObj)) {
        for (let i = 0; i + 1 < headersObj.length; i += 2) {
          const key = String(headersObj[i]);
          const val = headersObj[i + 1];
          if (key && val !== undefined) res.setHeader(key, val as string | number);
        }
      }

      applyNoStoreIfHtml();
      return statusMessage !== undefined
        ? origWriteHead(statusCode, statusMessage)
        : origWriteHead(statusCode);
    }) as Response['writeHead'];

    res.write = ((
      chunk: unknown,
      encodingOrCb?: BufferEncoding | ((error: Error | null | undefined) => void),
      cb?: (error: Error | null | undefined) => void
    ): boolean => {
      applyNoStoreIfHtml();
      return origWrite(
        chunk as string,
        encodingOrCb as BufferEncoding,
        cb as (error: Error | null | undefined) => void
      );
    }) as Response['write'];

    res.end = ((
      chunk?: unknown,
      encodingOrCb?: BufferEncoding | (() => void),
      cb?: () => void
    ): Response => {
      applyNoStoreIfHtml();
      return origEnd(
        chunk as string,
        encodingOrCb as BufferEncoding,
        cb as (() => void) | undefined
      );
    }) as Response['end'];

    next();
  };

  // In-memory + disk-backed pre-gzip cache for immutable hashed /assets/* files and retired chunks across rebuilds/restarts
  const retiredAssetsDiskDir = path.join(rootDir, 'node_modules', '.cache', 'see-retired-assets');
  const RETIRED_ASSET_TTL_MS = 6 * 60 * 60 * 1000;
  const assetGzipCache = new Map<string, { mtimeMs: number; raw: Buffer; gz: Buffer; ct: string }>();
  const retiredAssetsCache = new Map<string, { raw: Buffer; gz: Buffer; ct: string; expiresAt: number }>();

  const getAssetContentType = (filePath: string): string | null => {
    const ext = path.extname(filePath).toLowerCase();
    if (ext === '.js' || ext === '.mjs') return 'application/javascript; charset=utf-8';
    if (ext === '.css') return 'text/css; charset=utf-8';
    if (ext === '.svg') return 'image/svg+xml';
    if (ext === '.json' || ext === '.webmanifest') return 'application/json; charset=utf-8';
    return null;
  };

  const pruneRetiredDiskCache = () => {
    try {
      if (!fs.existsSync(retiredAssetsDiskDir)) return;
      const now = Date.now();
      const entries: Array<{ name: string; fp: string; mtimeMs: number }> = [];
      for (const entry of fs.readdirSync(retiredAssetsDiskDir, { withFileTypes: true })) {
        if (!entry.isFile()) continue;
        const fp = path.join(retiredAssetsDiskDir, entry.name);
        try {
          const st = fs.statSync(fp);
          if (now - st.mtimeMs > RETIRED_ASSET_TTL_MS) {
            fs.unlinkSync(fp);
          } else {
            entries.push({ name: entry.name, fp, mtimeMs: st.mtimeMs });
          }
        } catch {
          // Ignore stat/unlink failure
        }
      }
      if (entries.length > 150) {
        entries.sort((a, b) => a.mtimeMs - b.mtimeMs);
        for (const old of entries.slice(0, entries.length - 150)) {
          try {
            fs.unlinkSync(old.fp);
          } catch {
            // Ignore unlink failure
          }
        }
      }
    } catch {
      // Ignore disk prune error
    }
  };

  const snapshotCurrentDistAssets = () => {
    try {
      if (!fs.existsSync(distAssetsDir)) return;
      fs.mkdirSync(retiredAssetsDiskDir, { recursive: true });
      const now = Date.now();
      for (const [k, v] of retiredAssetsCache.entries()) {
        if (v.expiresAt <= now) retiredAssetsCache.delete(k);
      }
      const expiresAt = now + RETIRED_ASSET_TTL_MS;
      for (const entry of fs.readdirSync(distAssetsDir, { withFileTypes: true })) {
        if (!entry.isFile()) continue;
        const fp = path.join(distAssetsDir, entry.name);
        const ct = getAssetContentType(fp);
        if (!ct) continue;
        const raw = fs.readFileSync(fp);
        const gz = zlib.gzipSync(raw, { level: 5 });
        if (retiredAssetsCache.size >= 300) {
          const oldestKey = retiredAssetsCache.keys().next().value;
          if (oldestKey) retiredAssetsCache.delete(oldestKey);
        }
        retiredAssetsCache.set(entry.name, { raw, gz, ct, expiresAt });
        try {
          fs.writeFileSync(path.join(retiredAssetsDiskDir, entry.name), raw);
        } catch {
          // Ignore disk cache write error
        }
      }
      pruneRetiredDiskCache();
    } catch {
      // Ignore snapshot error
    }
  };

  const portalAclPath = path.join(distPath, '.portal-acl.json');
  let cachedPortalAcl: { mtimeMs: number; map: Map<string, Set<UserRole>> } | null = null;
  const getPortalChunkAcl = (): Map<string, Set<UserRole>> => {
    try {
      const st = fs.statSync(portalAclPath);
      if (cachedPortalAcl && cachedPortalAcl.mtimeMs === st.mtimeMs) {
        return cachedPortalAcl.map;
      }
      const parsed = JSON.parse(fs.readFileSync(portalAclPath, 'utf8')) as Record<string, unknown>;
      const nextMap = new Map<string, Set<UserRole>>();
      if (parsed && typeof parsed === 'object') {
        for (const [fileBase, rawRoles] of Object.entries(parsed)) {
          if (!Array.isArray(rawRoles)) continue;
          const validRoles = new Set<UserRole>();
          for (const r of rawRoles) {
            if (r === 'admin' || r === 'company' || r === 'employee') {
              validRoles.add(r);
            }
          }
          if (validRoles.size > 0) {
            nextMap.set(fileBase, validRoles);
          }
        }
      }
      cachedPortalAcl = { mtimeMs: st.mtimeMs, map: nextMap };
      return nextMap;
    } catch {
      return new Map();
    }
  };

  const evaluatePortalAssetAccess = (
    req: Request
  ): { allowed: boolean; isProtected: boolean } => {
    if (!isProduction || !req.path.startsWith('/assets/')) {
      return { allowed: true, isProtected: false };
    }
    const rel = req.path.slice('/assets/'.length);
    if (!rel || rel.includes('..') || rel.includes('/') || rel.includes('\\')) {
      return { allowed: false, isProtected: false };
    }
    const acl = getPortalChunkAcl();
    const requiredRoles = acl.get(rel);
    if (!requiredRoles) {
      return { allowed: true, isProtected: false };
    }
    const authUser = authenticateToken(extractTokenFromRequest(req));
    if (authUser && requiredRoles.has(authUser.role)) {
      return { allowed: true, isProtected: true };
    }
    const reqHost = String(req.headers['x-forwarded-host'] || req.headers.host || '')
      .split(',')[0]
      .trim()
      .toLowerCase();
    const secFetchSite = String(req.headers['sec-fetch-site'] || '').toLowerCase();
    if (/^ais-(?:dev|pre)-/i.test(reqHost) && secFetchSite === 'cross-site') {
      return { allowed: true, isProtected: true };
    }
    return { allowed: false, isProtected: true };
  };

  const sendCachedAssetPayload = (
    req: Request,
    res: Response,
    entry: { raw: Buffer; gz: Buffer; ct: string },
    isPrivateProtected = false
  ) => {
    const wantsGzip = /\bgzip\b/i.test(String(req.headers['accept-encoding'] || ''));
    res.setHeader('Content-Type', entry.ct);
    if (isPrivateProtected) {
      res.setHeader('Cache-Control', 'private, no-store, max-age=0');
      res.setHeader('Vary', 'Cookie, Accept-Encoding');
    } else {
      res.setHeader('Cache-Control', 'public, max-age=31536000, no-transform, immutable');
      res.setHeader('Vary', 'Accept-Encoding');
    }
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const payload = wantsGzip && entry.gz.length < entry.raw.length ? entry.gz : entry.raw;
    if (payload === entry.gz) {
      res.setHeader('Content-Encoding', 'gzip');
    }
    res.setHeader('Content-Length', payload.length);
    if (req.method === 'HEAD') {
      res.status(200).end();
    } else {
      res.status(200).end(payload);
    }
  };

  const tryServeCachedAsset = (
    req: Request,
    res: Response,
    allowRetired = true,
    isPrivateProtected = false
  ): boolean => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return false;
    if (!req.path.startsWith('/assets/')) return false;
    const rel = req.path.slice('/assets/'.length);
    if (!rel || rel.includes('..') || rel.includes('/') || rel.includes('\\')) return false;
    const filePath = path.join(distAssetsDir, rel);
    const ct = getAssetContentType(filePath);
    if (!ct) return false;
    try {
      const st = fs.statSync(filePath);
      if (st.isFile()) {
        let entry = assetGzipCache.get(filePath);
        if (!entry || entry.mtimeMs !== st.mtimeMs) {
          const raw = fs.readFileSync(filePath);
          const gz = zlib.gzipSync(raw, { level: 6 });
          entry = { mtimeMs: st.mtimeMs, raw, gz, ct };
          if (assetGzipCache.size > 64) assetGzipCache.clear();
          assetGzipCache.set(filePath, entry);
        }
        sendCachedAssetPayload(req, res, entry, isPrivateProtected);
        return true;
      }
    } catch {
      // Fall through to brief retired-asset grace check
    }
    if (allowRetired && !isPrivateProtected) {
      const retired = retiredAssetsCache.get(rel);
      if (retired && retired.expiresAt > Date.now()) {
        sendCachedAssetPayload(req, res, retired, false);
        return true;
      }
      const diskBackupPath = path.join(retiredAssetsDiskDir, rel);
      try {
        const st = fs.statSync(diskBackupPath);
        if (st.isFile() && Date.now() - st.mtimeMs <= RETIRED_ASSET_TTL_MS) {
          const raw = fs.readFileSync(diskBackupPath);
          const gz = zlib.gzipSync(raw, { level: 5 });
          const restored = { raw, gz, ct, expiresAt: st.mtimeMs + RETIRED_ASSET_TTL_MS };
          retiredAssetsCache.set(rel, restored);
          sendCachedAssetPayload(req, res, restored, false);
          return true;
        }
      } catch {
        // Not in disk backup
      }
    }
    return false;
  };

  const setStaticFileHeaders = (res: Response, filePath: string) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const base = path.basename(filePath);
    if (
      base === 'og-card-v2.jpg' ||
      base === 'og-image.png' ||
      base === 'logo.png' ||
      base === 'logo-mark.png'
    ) {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    }
    if (
      base === 'index.html' ||
      base === 'sw.js' ||
      base === 'registerSW.js' ||
      base === 'manifest.webmanifest'
    ) {
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate, max-age=0');
    } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
      res.setHeader('Cache-Control', 'public, max-age=31536000, no-transform, immutable');
    } else {
      res.setHeader('Cache-Control', 'public, max-age=86400');
    }
  };

  const isViteDevRequestPath = (reqPath: string): boolean =>
    reqPath.startsWith('/src/') ||
    reqPath.startsWith('/@vite/') ||
    reqPath === '/@react-refresh' ||
    reqPath.startsWith('/@fs/') ||
    reqPath.startsWith('/@id/') ||
    reqPath.startsWith('/node_modules/');

  if (!isProduction) {
    // Always unregister any stale Service Worker in dev/preview so mobile browsers never get stuck on old caches
    app.get('/sw.js', (_req, res) => {
      res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
      res.setHeader('Pragma', 'no-cache');
      res.send(SELF_DESTRUCT_SW_JS);
    });
    app.get('/registerSW.js', (_req, res) => {
      res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
      res.send('/* Service worker disabled in preview mode */');
    });

    app.use(enforceHtmlNoCacheMiddleware);

    const enableHmr = process.env.ENABLE_HMR === 'true' && process.env.DISABLE_HMR !== 'true';
    let cachedDistHtml: { mtimeMs: number; raw: Buffer } | null = null;
    const readDevDistIndex = (): Buffer | null => {
      try {
        const st = fs.statSync(distIndexPath);
        if (cachedDistHtml && cachedDistHtml.mtimeMs === st.mtimeMs) {
          return cachedDistHtml.raw;
        }
        const html = fs
          .readFileSync(distIndexPath, 'utf8')
          .replace(/<script[^>]*id="vite-plugin-pwa:register-sw"[^>]*><\/script>/gi, '')
          .replace(/<link[^>]*rel="manifest"[^>]*>/gi, '')
          // Remove crossorigin attribute on same-origin /assets/* tags so Safari cross-site iframes never omit preview auth cookies
          .replace(/(<(?:script|link)\b[^>]*?)\s+crossorigin(?:="[^"]*")?(?=[^>]*?\/assets\/)/gi, '$1');
        const raw = Buffer.from(html, 'utf8');
        cachedDistHtml = { mtimeMs: st.mtimeMs, raw };
        return raw;
      } catch {
        return null;
      }
    };

    let distFresh = computeIsDistFresh();
    let lastFreshCheckAt = Date.now();
    let bgBuildInFlight = false;
    let bgBuildTimer: ReturnType<typeof setTimeout> | null = null;
    let lastBgBuildFinishedAt = 0;

    const scheduleBackgroundDistBuild = (delayMs = 500) => {
      if (process.env.FORCE_VITE_DEV === 'true' || bgBuildInFlight || bgBuildTimer) return;
      if (Date.now() - lastBgBuildFinishedAt < 2500) return;
      const viteBinPath = path.join(rootDir, 'node_modules', 'vite', 'bin', 'vite.js');
      if (!fs.existsSync(viteBinPath)) return;

      bgBuildTimer = setTimeout(() => {
        bgBuildTimer = null;
        if (bgBuildInFlight || computeIsDistFresh()) return;
        bgBuildInFlight = true;
        const buildStartedMs = Date.now();
        try {
          if (fs.existsSync(distStagingPath)) {
            fs.rmSync(distStagingPath, { recursive: true, force: true });
          }
        } catch {
          // Ignore staging pre-clean error
        }

        const child = spawn(
          process.execPath,
          [viteBinPath, 'build', '--outDir', 'dist.__staging'],
          {
            cwd: rootDir,
            env: { ...process.env, NODE_ENV: 'production' },
            stdio: 'ignore',
          }
        );

        child.on('error', (err) => {
          bgBuildInFlight = false;
          lastBgBuildFinishedAt = Date.now();
          recordBackgroundError('bg_dist_build_spawn', err);
        });

        child.on('exit', (code) => {
          bgBuildInFlight = false;
          lastBgBuildFinishedAt = Date.now();
          if (code !== 0) {
            try {
              if (fs.existsSync(distStagingPath)) {
                fs.rmSync(distStagingPath, { recursive: true, force: true });
              }
            } catch {
              // Ignore cleanup error
            }
            return;
          }
          try {
            const stagingIndex = path.join(distStagingPath, 'index.html');
            const stagingAssets = path.join(distStagingPath, 'assets');
            if (!fs.existsSync(stagingIndex) || !fs.existsSync(stagingAssets)) return;

            // Abort swap if source files were modified again while build was running
            if (getLatestSourceMtimeMs() > buildStartedMs + 500) {
              fs.rmSync(distStagingPath, { recursive: true, force: true });
              scheduleBackgroundDistBuild(300);
              return;
            }

            snapshotCurrentDistAssets();
            if (fs.existsSync(distOldPath)) {
              fs.rmSync(distOldPath, { recursive: true, force: true });
            }
            if (fs.existsSync(distPath)) {
              fs.renameSync(distPath, distOldPath);
            }
            fs.renameSync(distStagingPath, distPath);
            if (fs.existsSync(distOldPath)) {
              fs.rmSync(distOldPath, { recursive: true, force: true });
            }
            assetGzipCache.clear();
            cachedDistHtml = null;
            distFresh = computeIsDistFresh();
            lastFreshCheckAt = Date.now();
          } catch (swapErr) {
            recordBackgroundError('bg_dist_swap', swapErr);
            try {
              if (!fs.existsSync(distPath) && fs.existsSync(distOldPath)) {
                fs.renameSync(distOldPath, distPath);
              }
              if (fs.existsSync(distStagingPath)) {
                fs.rmSync(distStagingPath, { recursive: true, force: true });
              }
            } catch {
              // Ignore rollback error
            }
          }
        });
      }, delayMs);
      bgBuildTimer.unref?.();
    };

    const isFreshNow = (): boolean => {
      const now = Date.now();
      if (now - lastFreshCheckAt > 1000) {
        distFresh = computeIsDistFresh();
        lastFreshCheckAt = now;
        if (!distFresh) {
          scheduleBackgroundDistBuild(600);
        }
      }
      return distFresh;
    };

    const distStatic = express.static(distPath, {
      index: false,
      setHeaders: setStaticFileHeaders,
    });
    const publicStatic = express.static(publicPath, {
      index: false,
      setHeaders: setStaticFileHeaders,
    });

    let viteReadyPromise: Promise<import('vite').ViteDevServer> | null = null;
    const getViteServer = () => {
      if (!viteReadyPromise) {
        viteReadyPromise = import('vite')
          .then(({ createServer: createViteServer }) =>
            createViteServer({
              server: {
                middlewareMode: true,
                hmr: enableHmr ? { server } : false,
                ws: enableHmr ? { server } : false,
                allowedHosts: true,
                watch: enableHmr ? {} : null,
              },
              appType: 'spa',
            })
          )
          .then((vite) => {
            if (typeof vite.warmupRequest === 'function') {
              void vite.warmupRequest('/src/main.tsx').catch(() => {});
              void vite.warmupRequest('/src/App.tsx').catch(() => {});
              void vite.warmupRequest('/src/index.css').catch(() => {});
            }
            return vite;
          })
          .catch((err) => {
            viteReadyPromise = null;
            throw err;
          });
      }
      return viteReadyPromise;
    };

    if (!enableHmr) {
      app.get('/@vite/client', (_req, res) => {
        res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
        res.removeHeader('ETag');
        res.send(`const sheetsMap = new Map();
export function updateStyle(id, content) {
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement('style');
    style.setAttribute('type', 'text/css');
    style.setAttribute('data-vite-dev-id', id);
    style.textContent = content;
    document.head.appendChild(style);
    sheetsMap.set(id, style);
  } else if (style.textContent !== content) {
    style.textContent = content;
  }
}
export function removeStyle(id) {
  const style = sheetsMap.get(id);
  if (style) {
    style.remove();
    sheetsMap.delete(id);
  }
}
export function createHotContext() {
  return {
    data: {},
    accept() {},
    acceptExports() {},
    dispose() {},
    prune() {},
    invalidate() {},
    decline() {},
    on() {},
    off() {},
    send() {},
  };
}
export function injectQuery(url, queryToInject) {
  if (url[0] !== '.' && url[0] !== '/') return url;
  const pathname = url.replace(/[?#].*$/, '');
  const { search, hash } = new URL(url, 'http://vite.dev');
  return \`\${pathname}?\${queryToInject}\${search ? '&' + search.slice(1) : ''}\${hash || ''}\`;
}
export class ErrorOverlay extends HTMLElement {}
`);
      });
    }

    // Fast path: when dist/ is up to date, serve compact prebuilt minified immutable bundles (ideal for mobile cellular).
    // If source files are newer than dist/, seamlessly fall back to Vite dev middleware and rebuild dist/ in the background.
    // Open Vite-dev tabs requesting /src/* or /node_modules/* continue to work cleanly even after dist/ finishes building.
    app.use((req, res, next) => {
      if (isViteDevRequestPath(req.path)) {
        getViteServer()
          .then((vite) => vite.middlewares(req, res, next))
          .catch(next);
        return;
      }

      if (!isFreshNow()) {
        // Check brief retired asset grace cache before returning 404 for stale /assets/* hashes
        if (req.path.startsWith('/assets/')) {
          if (tryServeCachedAsset(req, res, true)) return;
          res.setHeader('Cache-Control', 'no-store');
          res.status(404).end();
          return;
        }
        getViteServer()
          .then((vite) => vite.middlewares(req, res, next))
          .catch(next);
        return;
      }

      if (tryServeCachedAsset(req, res, true)) {
        return;
      }

      distStatic(req, res, () => {
        publicStatic(req, res, () => {
          if (isStaticAssetOrModulePath(req.path) || isNonHtmlFetchDestination(req)) {
            res.setHeader('Cache-Control', 'no-store');
            res.status(404).end();
            return;
          }
          if (req.method !== 'GET' && req.method !== 'HEAD') {
            next();
            return;
          }
          const htmlRaw = readDevDistIndex();
          if (!htmlRaw) {
            getViteServer()
              .then((vite) => vite.middlewares(req, res, next))
              .catch(next);
            return;
          }
          // Send uncompressed text/html so AI Studio's nginx sub_filter can always inject /_aistudio-iframe.js cleanly
          res.setHeader('Content-Type', 'text/html; charset=utf-8');
          res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate, max-age=0');
          res.setHeader('Pragma', 'no-cache');
          res.setHeader('Expires', '0');
          res.setHeader('Content-Length', htmlRaw.length);
          if (req.method === 'HEAD') {
            res.status(200).end();
          } else {
            res.status(200).end(htmlRaw);
          }
        });
      });
    });

    // If dist/ is missing or stale at startup, warm Vite AND kick off an immediate atomic background build so mobile cellular gets a small bundle
    if (!distFresh) {
      setImmediate(() => {
        getViteServer().catch((err) => recordBackgroundError('vite_lazy_init', err));
        scheduleBackgroundDistBuild(1200);
      });
    } else {
      console.log('Preview fast-serve active: serving fresh prebuilt dist/ bundle (0ms Vite cold start)');
    }
  } else {
    const defaultOrigin = 'https://service-extincteurs-est.ai.studio';
    const rawCachedIndexHtml = fs.existsSync(distIndexPath)
      ? fs.readFileSync(distIndexPath, 'utf8')
      : null;

    const isInternalPreviewHost = (hostOrUrl: string): boolean => {
      const normalized = hostOrUrl.toLowerCase();
      return (
        normalized.includes('localhost') ||
        normalized.includes('127.0.0.1') ||
        normalized.includes('.run.app')
      );
    };

    const resolvePublicOrigin = (req: Request): string => {
      const explicitOrigin = (process.env.PUBLIC_APP_ORIGIN || '').trim().replace(/\/+$/, '');
      if (/^https?:\/\/[^/\s]+$/i.test(explicitOrigin) && !isInternalPreviewHost(explicitOrigin)) {
        return explicitOrigin;
      }
      const rawHost = String(req.headers['x-forwarded-host'] || req.headers.host || '')
        .split(',')[0]
        .trim();
      if (rawHost && !isInternalPreviewHost(rawHost)) {
        const proto = isRequestHttps(req) ? 'https' : 'http';
        return `${proto}://${rawHost}`;
      }
      return defaultOrigin;
    };

    app.use((req, res, next) => {
      const reqHost = String(req.headers['x-forwarded-host'] || req.headers.host || '').toLowerCase();
      if (isInternalPreviewHost(reqHost) && req.path === '/sw.js') {
        res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
        res.send(SELF_DESTRUCT_SW_JS);
        return;
      }
      const portalAccess = evaluatePortalAssetAccess(req);
      if (!portalAccess.allowed) {
        res.setHeader('Cache-Control', 'no-store');
        res.status(404).end();
        return;
      }
      if (tryServeCachedAsset(req, res, true, portalAccess.isProtected)) return;
      next();
    });

    app.use(
      express.static(distPath, {
        index: false,
        dotfiles: 'deny',
        setHeaders: setStaticFileHeaders,
      })
    );
    app.get('*', (req, res) => {
      if (isStaticAssetOrModulePath(req.path) || isNonHtmlFetchDestination(req)) {
        res.setHeader('Cache-Control', 'no-store');
        res.status(404).end();
        return;
      }
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate, max-age=0');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
      if (rawCachedIndexHtml) {
        const origin = resolvePublicOrigin(req);
        const reqHost = String(req.headers['x-forwarded-host'] || req.headers.host || '').toLowerCase();
        let rendered = rawCachedIndexHtml
          // Strip crossorigin from same-origin /assets/* tags so mobile Safari / preview iframes always include auth cookies
          .replace(/(<(?:script|link)\b[^>]*?)\s+crossorigin(?:="[^"]*")?(?=[^>]*?\/assets\/)/gi, '$1');
        if (isInternalPreviewHost(reqHost)) {
          rendered = rendered.replace(/<script[^>]*id="vite-plugin-pwa:register-sw"[^>]*><\/script>/gi, '');
        }
        if (origin !== defaultOrigin) {
          rendered = rendered.split(defaultOrigin).join(origin);
        }
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.send(rendered);
        return;
      }
      if (fs.existsSync(distIndexPath)) {
        res.sendFile(distIndexPath);
        return;
      }
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.status(503).send(
        '<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><body style="margin:0;min-height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;background:#0A0A0C;color:#F4F4F5;font-family:system-ui,sans-serif;text-align:center;padding:24px"><p style="margin:0;font-size:15px">يتم تجهيز المنصة حالياً. يرجى المحاولة بعد لحظات.</p><button onclick="location.reload()" style="background:#DC2626;color:#fff;border:0;border-radius:10px;padding:10px 20px;font-weight:700;cursor:pointer">إعادة التحميل</button></body></html>'
      );
    });
  }

  // Periodic checks: 6-month maintenance & 3-day unpaid private company alerts every 60s, expired sessions cleanup every 30m, DB backup every 12h
  const periodicAlertsTimer = setInterval(() => {
    try {
      checkPeriodicMaintenanceDue();
    } catch (err) {
      recordBackgroundError('periodic_maintenance', err);
    }
    try {
      checkOverduePrivatePayments();
    } catch (err) {
      recordBackgroundError('overdue_private_payments', err);
    }
  }, 60 * 1000);
  periodicAlertsTimer.unref?.();

  const sessionCleanupTimer = setInterval(() => {
    try {
      cleanupExpiredSessions();
    } catch (err) {
      recordBackgroundError('session_cleanup', err);
    }
  }, 30 * 60 * 1000);
  sessionCleanupTimer.unref?.();

  const dbBackupTimer = setInterval(() => {
    createDatabaseBackup().catch((err) => {
      recordBackgroundError('database_backup', err);
    });
  }, 12 * 60 * 60 * 1000);
  dbBackupTimer.unref?.();

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`SERVICE EXTINCTEURS EST server listening on http://0.0.0.0:${PORT}`);
  });

  // Flush SQLite WAL cleanly on server shutdown so zero sessions or data are lost
  let shuttingDown = false;
  const gracefulShutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`Received ${signal}, flushing database and shutting down cleanly...`);
    clearInterval(periodicAlertsTimer);
    clearInterval(sessionCleanupTimer);
    clearInterval(dbBackupTimer);
    for (const wsClient of wss.clients) {
      try {
        wsClient.close(1001, 'Server shutting down');
      } catch {
        // Ignore close error
      }
    }
    try {
      wss.close();
    } catch {
      // Ignore wss close error
    }
    server.close(() => {
      closeDatabase();
      process.exit(0);
    });
    server.closeIdleConnections?.();
    setTimeout(() => {
      closeDatabase();
      process.exit(0);
    }, 8000).unref?.();
  };

  process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
  process.on('SIGINT', () => gracefulShutdown('SIGINT'));
}

process.on('unhandledRejection', (err) => {
  recordBackgroundError('unhandledRejection', err);
});

process.on('uncaughtException', (err) => {
  recordBackgroundError('uncaughtException', err);
});

bootstrap().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
