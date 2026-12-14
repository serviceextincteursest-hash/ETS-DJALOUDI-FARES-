import { getStoredToken } from './api';

export interface PersistentStampMeta {
  configured: boolean;
  updatedAt: string | null;
  deletedAt?: string | null;
  sizeBytes: number | null;
  width: number | null;
  height: number | null;
  dataUrl?: string | null;
}

export interface StoredStampBackup {
  dataUrl: string;
  updatedAt: string;
  sizeBytes: number;
  width: number | null;
  height: number | null;
}

const IDB_NAME = 'see_admin_permanent_vault';
const IDB_STORE = 'kv';
const IDB_KEY = 'invoice_stamp_signature';
const LS_FALLBACK_KEY = 'see_invoice_stamp_signature_vault_v1';
const CACHE_NAME = 'see-permanent-stamp-vault-v1';
const CACHE_ENTRY_URL = '/__see_vault__/invoice-stamp-signature.json';
const MAX_LOCALSTORAGE_DATAURL_LEN = 3_500_000;

let inFlightStampSync: Promise<PersistentStampMeta | null> | null = null;
let storagePersistRequested = false;

function requestPersistentStorageBestEffort(): void {
  if (storagePersistRequested || typeof navigator === 'undefined') return;
  storagePersistRequested = true;
  try {
    const storageApi = navigator.storage as StorageManager | undefined;
    if (storageApi && typeof storageApi.persist === 'function') {
      void storageApi.persist().catch(() => undefined);
    }
  } catch {
    // Ignore storage persistence errors
  }
}

function isValidBackupEntry(val: unknown): val is StoredStampBackup {
  if (!val || typeof val !== 'object') return false;
  const parsed = val as Partial<StoredStampBackup>;
  return (
    typeof parsed.dataUrl === 'string' &&
    parsed.dataUrl.startsWith('data:image/png;base64,') &&
    typeof parsed.updatedAt === 'string'
  );
}

function normalizeBackupEntry(val: Partial<StoredStampBackup>): StoredStampBackup {
  return {
    dataUrl: val.dataUrl as string,
    updatedAt: val.updatedAt as string,
    sizeBytes: typeof val.sizeBytes === 'number' ? val.sizeBytes : 0,
    width: typeof val.width === 'number' ? val.width : null,
    height: typeof val.height === 'number' ? val.height : null,
  };
}

function openVaultDb(timeoutMs = 2000): Promise<IDBDatabase | null> {
  if (typeof window === 'undefined' || !('indexedDB' in window)) {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    let settled = false;
    const finish = (db: IDBDatabase | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      resolve(db);
    };
    const timer = window.setTimeout(() => finish(null), timeoutMs);
    try {
      const req = window.indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE);
        }
      };
      req.onsuccess = () => {
        if (settled) {
          try {
            req.result.close();
          } catch {
            // Ignore close error
          }
          return;
        }
        finish(req.result);
      };
      req.onerror = () => finish(null);
      req.onblocked = () => finish(null);
    } catch {
      finish(null);
    }
  });
}

function readLocalStorageBackup(): StoredStampBackup | null {
  try {
    const raw = window.localStorage.getItem(LS_FALLBACK_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredStampBackup>;
    if (isValidBackupEntry(parsed)) {
      return normalizeBackupEntry(parsed);
    }
  } catch {
    // Ignore storage read failure
  }
  return null;
}

function writeLocalStorageBackup(entry: StoredStampBackup): void {
  if (entry.dataUrl.length > MAX_LOCALSTORAGE_DATAURL_LEN) return;
  try {
    window.localStorage.setItem(LS_FALLBACK_KEY, JSON.stringify(entry));
  } catch {
    // Ignore quota exceeded on localStorage; IndexedDB & CacheStorage handle larger payloads
  }
}

async function readCacheStorageBackup(): Promise<StoredStampBackup | null> {
  if (typeof window === 'undefined' || !('caches' in window)) return null;
  try {
    const cache = await window.caches.open(CACHE_NAME);
    const match = await cache.match(CACHE_ENTRY_URL);
    if (!match) return null;
    const parsed = (await match.json()) as Partial<StoredStampBackup>;
    if (isValidBackupEntry(parsed)) {
      return normalizeBackupEntry(parsed);
    }
  } catch {
    // Ignore CacheStorage errors
  }
  return null;
}

async function writeCacheStorageBackup(entry: StoredStampBackup): Promise<void> {
  if (typeof window === 'undefined' || !('caches' in window)) return;
  try {
    const cache = await window.caches.open(CACHE_NAME);
    const response = new Response(JSON.stringify(entry), {
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      },
    });
    await cache.put(CACHE_ENTRY_URL, response);
  } catch {
    // Ignore CacheStorage write failure
  }
}

async function writeIdbBackup(entry: StoredStampBackup): Promise<void> {
  const db = await openVaultDb();
  if (!db) return;
  try {
    await new Promise<void>((resolve) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(entry, IDB_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    });
  } catch {
    // Ignore IndexedDB error
  } finally {
    try {
      db.close();
    } catch {
      // Ignore close error
    }
  }
}

async function readIdbBackup(): Promise<StoredStampBackup | null> {
  const db = await openVaultDb();
  if (!db) return null;
  try {
    return await new Promise<StoredStampBackup | null>((resolve) => {
      const timer = window.setTimeout(() => resolve(null), 1500);
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(IDB_KEY);
      req.onsuccess = () => {
        window.clearTimeout(timer);
        const val = req.result as Partial<StoredStampBackup> | undefined;
        if (isValidBackupEntry(val)) {
          resolve(normalizeBackupEntry(val));
        } else {
          resolve(null);
        }
      };
      req.onerror = () => {
        window.clearTimeout(timer);
        resolve(null);
      };
    });
  } catch {
    return null;
  } finally {
    try {
      db.close();
    } catch {
      // Ignore close error
    }
  }
}

export async function saveStampToBrowserVault(meta: {
  dataUrl: string;
  updatedAt?: string | null;
  sizeBytes?: number | null;
  width?: number | null;
  height?: number | null;
}): Promise<void> {
  if (typeof window === 'undefined') return;
  if (!meta.dataUrl || !meta.dataUrl.startsWith('data:image/png;base64,')) return;

  requestPersistentStorageBestEffort();

  const entry: StoredStampBackup = {
    dataUrl: meta.dataUrl,
    updatedAt: meta.updatedAt || new Date().toISOString(),
    sizeBytes: typeof meta.sizeBytes === 'number' ? meta.sizeBytes : 0,
    width: typeof meta.width === 'number' ? meta.width : null,
    height: typeof meta.height === 'number' ? meta.height : null,
  };

  writeLocalStorageBackup(entry);
  await Promise.allSettled([writeIdbBackup(entry), writeCacheStorageBackup(entry)]);
}

export async function loadStampFromBrowserVault(): Promise<StoredStampBackup | null> {
  if (typeof window === 'undefined') return null;

  const idbEntry = await readIdbBackup();
  const lsEntry = readLocalStorageBackup();
  const cacheEntry = idbEntry && lsEntry ? null : await readCacheStorageBackup();

  const resolved = idbEntry ?? cacheEntry ?? lsEntry;
  if (!resolved) {
    return null;
  }

  // Self-heal any browser storage layer that was cleared independently
  if (!lsEntry) writeLocalStorageBackup(resolved);
  if (!idbEntry) void writeIdbBackup(resolved);
  if (!cacheEntry) void writeCacheStorageBackup(resolved);

  return resolved;
}

export function loadStampFromLocalStorageSync(): StoredStampBackup | null {
  if (typeof window === 'undefined') return null;
  return readLocalStorageBackup();
}

export async function clearStampBrowserVault(): Promise<void> {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(LS_FALLBACK_KEY);
  } catch {
    // Ignore localStorage failure
  }

  if ('caches' in window) {
    try {
      const cache = await window.caches.open(CACHE_NAME);
      await cache.delete(CACHE_ENTRY_URL);
    } catch {
      // Ignore CacheStorage failure
    }
  }

  const db = await openVaultDb();
  if (!db) return;
  try {
    await new Promise<void>((resolve) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).delete(IDB_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    });
  } catch {
    // Ignore IndexedDB error
  } finally {
    try {
      db.close();
    } catch {
      // Ignore close error
    }
  }
}

function pngDataUrlToUint8Array(dataUrl: string): Uint8Array | null {
  const prefix = 'data:image/png;base64,';
  if (!dataUrl.startsWith(prefix)) return null;
  try {
    const b64 = dataUrl.slice(prefix.length);
    const bin = window.atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) {
      bytes[i] = bin.charCodeAt(i);
    }
    if (
      bytes.length < 24 ||
      bytes[0] !== 0x89 ||
      bytes[1] !== 0x50 ||
      bytes[2] !== 0x4e ||
      bytes[3] !== 0x47
    ) {
      return null;
    }
    return bytes;
  } catch {
    return null;
  }
}

function backupToMeta(backup: StoredStampBackup): PersistentStampMeta {
  return {
    configured: true,
    updatedAt: backup.updatedAt,
    deletedAt: null,
    sizeBytes: backup.sizeBytes,
    width: backup.width,
    height: backup.height,
    dataUrl: backup.dataUrl,
  };
}

async function fetchWithRetry(
  url: string,
  init: RequestInit,
  attempts = 3
): Promise<Response> {
  let lastErr: unknown = null;
  for (let i = 0; i < attempts; i += 1) {
    try {
      const res = await fetch(url, init);
      if (res.status !== 502 && res.status !== 503 && res.status !== 504) {
        return res;
      }
      lastErr = { status: res.status };
    } catch (err) {
      lastErr = err;
    }
    if (i < attempts - 1) {
      await new Promise((r) => window.setTimeout(r, 400 * (i + 1)));
    }
  }
  throw lastErr ?? { status: 503, message: 'STAMP_FETCH_FAILED' };
}

async function performSyncOrRestore(): Promise<PersistentStampMeta | null> {
  const token = getStoredToken();
  const baseHeaders: Record<string, string> = {
    'X-Requested-With': 'SEE-Client',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };

  let res: Response;
  try {
    res = await fetchWithRetry(
      '/api/admin/invoices/stamp-signature',
      {
        method: 'GET',
        credentials: 'include',
        cache: 'no-store',
        headers: baseHeaders,
      },
      2
    );
  } catch (err) {
    const backup = await loadStampFromBrowserVault();
    if (backup) {
      return backupToMeta(backup);
    }
    throw err;
  }

  if (!res.ok) {
    const backup = await loadStampFromBrowserVault();
    if (backup && res.status >= 500) {
      return backupToMeta(backup);
    }
    throw { status: res.status, message: 'STAMP_FETCH_FAILED' };
  }

  const meta = (await res.json()) as PersistentStampMeta;

  if (meta.configured && meta.dataUrl) {
    await saveStampToBrowserVault({
      dataUrl: meta.dataUrl,
      updatedAt: meta.updatedAt,
      sizeBytes: meta.sizeBytes,
      width: meta.width,
      height: meta.height,
    });
    return meta;
  }

  // Server has no stamp configured (e.g., after container idle restart).
  // Check local triple vault; if not explicitly deleted after our cached timestamp, restore automatically.
  const backup = await loadStampFromBrowserVault();
  if (!backup) {
    return meta;
  }

  if (meta.deletedAt) {
    const deletedTs = Date.parse(meta.deletedAt);
    const backupTs = Date.parse(backup.updatedAt);
    if (Number.isFinite(deletedTs) && (!Number.isFinite(backupTs) || deletedTs >= backupTs)) {
      await clearStampBrowserVault();
      return meta;
    }
  }

  const bytes = pngDataUrlToUint8Array(backup.dataUrl);
  if (!bytes) {
    await clearStampBrowserVault();
    return meta;
  }

  try {
    const restoreRes = await fetchWithRetry(
      '/api/admin/invoices/stamp-signature',
      {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'image/png',
          'X-Requested-With': 'SEE-Client',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: new Blob([bytes.buffer as ArrayBuffer], { type: 'image/png' }),
      },
      3
    );

    if (!restoreRes.ok) {
      // Never wipe UI to empty if we have a valid non-deleted local vault copy
      return backupToMeta(backup);
    }

    const restored = (await restoreRes.json()) as PersistentStampMeta;
    if (restored.configured && restored.dataUrl) {
      await saveStampToBrowserVault({
        dataUrl: restored.dataUrl,
        updatedAt: restored.updatedAt,
        sizeBytes: restored.sizeBytes,
        width: restored.width,
        height: restored.height,
      });
      return restored;
    }
  } catch {
    return backupToMeta(backup);
  }

  return backupToMeta(backup);
}

/**
 * Synchronizes the server stamp & signature with the triple browser vault
 * (IndexedDB + CacheStorage + localStorage).
 * If the server container restarted fresh without the stamp, silently restores it automatically.
 */
export function syncOrRestoreServerStamp(): Promise<PersistentStampMeta | null> {
  if (!inFlightStampSync) {
    inFlightStampSync = performSyncOrRestore().finally(() => {
      inFlightStampSync = null;
    });
  }
  return inFlightStampSync;
}
