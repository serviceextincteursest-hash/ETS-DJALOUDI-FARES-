import type { NextFunction, Request, Response } from 'express';
import fs from 'fs';
import path from 'path';

export interface SlowQueryEntry {
  durationMs: number;
  sqlPreview: string;
  timestamp: string;
}

export interface ServerErrorEntry {
  method: string;
  path: string;
  status: number;
  message: string;
  timestamp: string;
}

export interface FailedLoginEntry {
  usernameMasked: string;
  reason: string;
  ipHash: string;
  timestamp: string;
}

const MAX_RING = 100;
const MAX_LATENCY_SAMPLES = 500;

const startedAt = Date.now();
let totalRequests = 0;
let activeRequests = 0;
let totalErrors5xx = 0;
let totalFailedLogins = 0;
let totalSlowRequests = 0;
let totalSlowQueries = 0;
let backgroundErrors = 0;
let activeWsClients = 0;

const MAX_TRACE_RING = 150;
const TRACE_LOG_PATH = path.join(process.cwd(), 'node_modules', '.cache', 'see-preview-trace.jsonl');

export interface PreviewTraceEntry {
  ts: string;
  method: string;
  path: string;
  status: number;
  outcome: 'finish' | 'aborted';
  ms: number;
  uaKind: 'mobile' | 'desktop' | 'other';
  dest: string;
  bytes: number | null;
}

const latencySamples: number[] = [];
const slowQueries: SlowQueryEntry[] = [];
const serverErrors: ServerErrorEntry[] = [];
const failedLogins: FailedLoginEntry[] = [];
const previewTraces: PreviewTraceEntry[] = [];
let traceWriteCount = 0;

function pushRing<T>(arr: T[], item: T, max = MAX_RING) {
  arr.unshift(item);
  if (arr.length > max) {
    arr.length = max;
  }
}

export function setActiveWsClients(count: number) {
  activeWsClients = count;
}

export function maskIdentifier(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return '***';
  if (trimmed.length <= 2) return `${trimmed[0]}*`;
  return `${trimmed.slice(0, 2)}***${trimmed.slice(-1)}`;
}

export function hashClientIp(ip: string | undefined): string {
  const raw = ip || 'unknown';
  let hash = 2166136261;
  for (let i = 0; i < raw.length; i++) {
    hash ^= raw.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

export function recordSlowQuery(durationMs: number, sql: string) {
  totalSlowQueries += 1;
  const compactSql = sql.replace(/\s+/g, ' ').trim().slice(0, 140);
  const entry: SlowQueryEntry = {
    durationMs: Math.round(durationMs * 100) / 100,
    sqlPreview: compactSql,
    timestamp: new Date().toISOString(),
  };
  pushRing(slowQueries, entry);
  if (process.env.NODE_ENV !== 'test') {
    console.warn(`[SLOW_SQL ${entry.durationMs}ms] ${entry.sqlPreview}`);
  }
}

export function recordFailedLogin(username: string, reason: string, ip: string | undefined) {
  totalFailedLogins += 1;
  const entry: FailedLoginEntry = {
    usernameMasked: maskIdentifier(username),
    reason,
    ipHash: hashClientIp(ip),
    timestamp: new Date().toISOString(),
  };
  pushRing(failedLogins, entry);
}

export function recordBackgroundError(context: string, err: unknown) {
  backgroundErrors += 1;
  const message = err instanceof Error ? err.message : String(err);
  pushRing(serverErrors, {
    method: 'BACKGROUND',
    path: context,
    status: 500,
    message: message.slice(0, 200),
    timestamp: new Date().toISOString(),
  });
  console.error(`[BG_ERROR ${context}]`, message);
}

export function recordServerError(method: string, reqPath: string, status: number, err: unknown) {
  totalErrors5xx += 1;
  const message = err instanceof Error ? err.message : String(err);
  pushRing(serverErrors, {
    method,
    path: reqPath.split('?')[0],
    status,
    message: message.slice(0, 200),
    timestamp: new Date().toISOString(),
  });
  console.error(`[HTTP_${status}] ${method} ${reqPath.split('?')[0]}:`, message);
}

export function requestMonitoringMiddleware(req: Request, res: Response, next: NextFunction) {
  if (!req.path.startsWith('/api/')) {
    next();
    return;
  }

  const start = performance.now();
  totalRequests += 1;
  activeRequests += 1;
  let finalized = false;

  const finalize = () => {
    if (finalized) return;
    finalized = true;
    activeRequests = Math.max(0, activeRequests - 1);
    const durationMs = performance.now() - start;

    latencySamples.push(durationMs);
    if (latencySamples.length > MAX_LATENCY_SAMPLES) {
      latencySamples.shift();
    }

    if (durationMs > 500) {
      totalSlowRequests += 1;
      console.warn(`[SLOW_HTTP ${Math.round(durationMs)}ms] ${req.method} ${req.path}`);
    }
    if (res.statusCode >= 500) {
      totalErrors5xx += 1;
      pushRing(serverErrors, {
        method: req.method,
        path: req.path,
        status: res.statusCode,
        message: `HTTP ${res.statusCode}`,
        timestamp: new Date().toISOString(),
      });
    }
  };

  res.on('finish', finalize);
  res.on('close', finalize);
  next();
}

export function getMonitoringSnapshot() {
  const sorted = [...latencySamples].sort((a, b) => a - b);
  const count = sorted.length;
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const avgMs = count > 0 ? Math.round((sum / count) * 100) / 100 : 0;
  const p95Ms = count > 0 ? Math.round(sorted[Math.min(count - 1, Math.floor(count * 0.95))] * 100) / 100 : 0;
  const maxMs = count > 0 ? Math.round(sorted[count - 1] * 100) / 100 : 0;
  const mem = process.memoryUsage();

  return {
    uptimeSec: Math.round((Date.now() - startedAt) / 1000),
    requests: {
      total: totalRequests,
      active: activeRequests,
      slowCount: totalSlowRequests,
      errors5xx: totalErrors5xx,
      avgLatencyMs: avgMs,
      p95LatencyMs: p95Ms,
      maxLatencyMs: maxMs,
    },
    database: {
      slowQueryCount: totalSlowQueries,
      recentSlowQueries: slowQueries.slice(0, 20),
    },
    security: {
      failedLoginCount: totalFailedLogins,
      recentFailedLogins: failedLogins.slice(0, 20),
    },
    realtime: {
      activeWebSocketClients: activeWsClients,
    },
    background: {
      errorCount: backgroundErrors,
      recentErrors: serverErrors.slice(0, 20),
    },
    resources: {
      rssMb: Math.round((mem.rss / (1024 * 1024)) * 10) / 10,
      heapUsedMb: Math.round((mem.heapUsed / (1024 * 1024)) * 10) / 10,
      heapTotalMb: Math.round((mem.heapTotal / (1024 * 1024)) * 10) / 10,
    },
  };
}

function shouldTracePreviewPath(reqPath: string): boolean {
  if (
    reqPath === '/' ||
    reqPath === '/index.html' ||
    reqPath === '/sw.js' ||
    reqPath === '/registerSW.js' ||
    reqPath === '/api/health' ||
    reqPath === '/api/auth/me' ||
    reqPath === '/api/wilayas' ||
    reqPath.startsWith('/assets/')
  ) {
    return true;
  }
  return !reqPath.startsWith('/api/') && !reqPath.includes('.');
}

function classifyUa(uaHeader: string): 'mobile' | 'desktop' | 'other' {
  if (!uaHeader) return 'other';
  if (/Mobi|Android|iPhone|iPad|iPod|Mobile/i.test(uaHeader)) return 'mobile';
  if (/Mozilla|Chrome|Safari|Firefox|Edg/i.test(uaHeader)) return 'desktop';
  return 'other';
}

function persistTraceLine(entry: PreviewTraceEntry) {
  try {
    const dir = path.dirname(TRACE_LOG_PATH);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    traceWriteCount += 1;
    if (traceWriteCount % 40 === 0 && fs.existsSync(TRACE_LOG_PATH)) {
      const st = fs.statSync(TRACE_LOG_PATH);
      if (st.size > 48 * 1024) {
        const lines = fs.readFileSync(TRACE_LOG_PATH, 'utf8').trim().split('\n').slice(-100);
        fs.writeFileSync(TRACE_LOG_PATH, lines.join('\n') + '\n', 'utf8');
      }
    }
    fs.appendFileSync(TRACE_LOG_PATH, JSON.stringify(entry) + '\n', 'utf8');
  } catch {
    // Non-fatal diagnostic trace write failure
  }
}

export function previewTraceMiddleware(req: Request, res: Response, next: NextFunction) {
  const cleanPath = (req.originalUrl || req.path || '/').split('?')[0].slice(0, 120);
  if (cleanPath === '/__diag/preview-trace' || !shouldTracePreviewPath(cleanPath)) {
    next();
    return;
  }

  const start = performance.now();
  const uaKind = classifyUa(String(req.headers['user-agent'] || ''));
  const dest = String(req.headers['sec-fetch-dest'] || '-').slice(0, 24);
  let recorded = false;

  const record = (outcome: 'finish' | 'aborted') => {
    if (recorded) return;
    recorded = true;
    const rawLen = res.getHeader('Content-Length');
    const parsedLen = typeof rawLen === 'number' ? rawLen : typeof rawLen === 'string' ? Number(rawLen) : NaN;
    const entry: PreviewTraceEntry = {
      ts: new Date().toISOString(),
      method: req.method,
      path: cleanPath,
      status: res.statusCode,
      outcome,
      ms: Math.round((performance.now() - start) * 10) / 10,
      uaKind,
      dest,
      bytes: Number.isFinite(parsedLen) ? parsedLen : null,
    };
    pushRing(previewTraces, entry, MAX_TRACE_RING);
    persistTraceLine(entry);
  };

  res.on('finish', () => record('finish'));
  res.on('close', () => {
    if (!res.writableEnded) {
      record('aborted');
    }
  });
  next();
}

export function getPreviewTraces() {
  let diskTail: PreviewTraceEntry[] = [];
  try {
    if (fs.existsSync(TRACE_LOG_PATH)) {
      const lines = fs.readFileSync(TRACE_LOG_PATH, 'utf8').trim().split('\n').filter(Boolean);
      diskTail = lines.slice(-60).map((line) => JSON.parse(line) as PreviewTraceEntry);
    }
  } catch {
    diskTail = [];
  }
  return {
    memoryRecent: previewTraces.slice(0, 60),
    diskTail,
  };
}
