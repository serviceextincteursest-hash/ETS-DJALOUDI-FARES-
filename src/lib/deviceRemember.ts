import { apiFetch } from './api';

const IDB_NAME = 'see_device_auth_db';
const IDB_VERSION = 1;
const IDB_STORE = 'device_keys';
const ACTIVE_KEY_SLOT = 'active_device';

export interface StoredDeviceKeyRecord {
  deviceKeyId: string;
  role: 'admin' | 'company' | 'employee';
  privateKey: CryptoKey;
  autoResume: boolean;
}

export interface DeviceAuthPayload {
  token: string;
  user: {
    id: string;
    username: string;
    role: 'admin' | 'company' | 'employee';
    full_name: string;
    is_active: number;
    company_id: string | null;
  };
  company?: Record<string, unknown> | null;
}

function isWebCryptoAvailable(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.indexedDB !== 'undefined' &&
    typeof window.crypto !== 'undefined' &&
    typeof window.crypto.subtle !== 'undefined'
  );
}

function openKeyDb(timeoutMs = 2000): Promise<IDBDatabase | null> {
  if (!isWebCryptoAvailable()) return Promise.resolve(null);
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
      const req = window.indexedDB.open(IDB_NAME, IDB_VERSION);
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

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return window.btoa(binary);
}

/**
 * Generates an ECDSA P-256 device keypair whose private key is non-extractable (extractable: false).
 * Only the public JWK is exported to send to the server; the private key stays sealed inside IndexedDB.
 */
export async function createNonExtractableDeviceKeyPair(): Promise<{
  privateKey: CryptoKey;
  publicKeyJwk: JsonWebKey;
} | null> {
  if (!isWebCryptoAvailable()) return null;
  try {
    const keyPair = await window.crypto.subtle.generateKey(
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['sign', 'verify']
    );
    const rawPublicJwk = await window.crypto.subtle.exportKey('jwk', keyPair.publicKey);
    const publicKeyJwk: JsonWebKey = {
      kty: rawPublicJwk.kty,
      crv: rawPublicJwk.crv,
      x: rawPublicJwk.x,
      y: rawPublicJwk.y,
    };
    return { privateKey: keyPair.privateKey, publicKeyJwk };
  } catch {
    return null;
  }
}

export async function saveDeviceKeyRecord(record: StoredDeviceKeyRecord): Promise<void> {
  const db = await openKeyDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(record, ACTIVE_KEY_SLOT);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}

export async function getDeviceKeyRecord(): Promise<StoredDeviceKeyRecord | null> {
  const db = await openKeyDb(2000);
  if (!db) return null;
  return new Promise((resolve) => {
    let settled = false;
    const finish = (val: StoredDeviceKeyRecord | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      try {
        db.close();
      } catch {
        // Ignore close error
      }
      resolve(val);
    };
    const timer = window.setTimeout(() => finish(null), 2000);
    try {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(ACTIVE_KEY_SLOT);
      req.onsuccess = () => {
        const val = req.result as StoredDeviceKeyRecord | undefined;
        if (
          val &&
          typeof val.deviceKeyId === 'string' &&
          (val.role === 'admin' || val.role === 'company' || val.role === 'employee') &&
          val.privateKey instanceof CryptoKey
        ) {
          finish(val);
          return;
        }
        finish(null);
      };
      req.onerror = () => finish(null);
      tx.onabort = () => finish(null);
    } catch {
      finish(null);
    }
  });
}

export async function setDeviceKeyAutoResume(autoResume: boolean): Promise<void> {
  const existing = await getDeviceKeyRecord();
  if (!existing) return;
  await saveDeviceKeyRecord({ ...existing, autoResume });
}

export async function clearDeviceKeyRecord(): Promise<void> {
  const db = await openKeyDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).delete(ACTIVE_KEY_SLOT);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}

export async function performDeviceKeyLogin(
  expectedRole?: 'admin' | 'company' | 'employee'
): Promise<DeviceAuthPayload | null> {
  const record = await getDeviceKeyRecord();
  if (!record) return null;
  if (expectedRole && record.role !== expectedRole) return null;

  try {
    const challengeRes = await apiFetch<{ challengeId: string; challenge: string }>(
      '/api/auth/device-remember-challenge',
      {
        method: 'POST',
        timeoutMs: 5000,
        body: JSON.stringify({
          deviceKeyId: record.deviceKeyId,
          ...(expectedRole ? { expectedRole } : {}),
        }),
      }
    );

    const payloadBytes = new TextEncoder().encode(
      `see-device-auth:${record.deviceKeyId}:${challengeRes.challenge}`
    );
    const sigBuffer = await window.crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' },
      record.privateKey,
      payloadBytes
    );
    const signature = arrayBufferToBase64(sigBuffer);

    const authData = await apiFetch<DeviceAuthPayload>('/api/auth/device-remember-verify', {
      method: 'POST',
      timeoutMs: 5000,
      body: JSON.stringify({
        deviceKeyId: record.deviceKeyId,
        challengeId: challengeRes.challengeId,
        signature,
        ...(expectedRole ? { expectedRole } : {}),
      }),
    });

    await saveDeviceKeyRecord({ ...record, autoResume: true });
    return authData;
  } catch (err) {
    const status = (err as { status?: number }).status;
    if (status === 401 || status === 403) {
      await clearDeviceKeyRecord();
    }
    return null;
  }
}
