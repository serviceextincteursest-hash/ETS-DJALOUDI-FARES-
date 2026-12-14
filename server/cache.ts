interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

const adminScopedCache = new Map<string, CacheEntry<unknown>>();

export function getAdminCache<T>(key: string): T | null {
  const entry = adminScopedCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    adminScopedCache.delete(key);
    return null;
  }
  return entry.value as T;
}

export function setAdminCache<T>(key: string, value: T, ttlMs = 10_000): void {
  adminScopedCache.set(key, {
    value,
    expiresAt: Date.now() + ttlMs,
  });
}

export function invalidateAdminCache(prefixes?: string[]): void {
  if (!prefixes || prefixes.length === 0) {
    adminScopedCache.clear();
    return;
  }
  for (const key of adminScopedCache.keys()) {
    if (prefixes.some((prefix) => key.startsWith(prefix))) {
      adminScopedCache.delete(key);
    }
  }
}
