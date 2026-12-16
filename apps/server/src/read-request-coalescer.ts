type ReadRequestCoalescerOptions = {
  successTtlMs: number;
  maxEntries?: number;
  now?: () => number;
};

type CacheEntry = {
  promise: Promise<unknown>;
  settled: boolean;
  expiresAt: number;
  scope: string | null;
  playerId: string | null;
};

export type ReadRequestInvalidation = {
  playerId?: string;
  scopes?: readonly string[];
};

export type ReadRequestCoalescer = {
  run<T>(key: string, read: () => Promise<T>): Promise<T>;
  invalidate(filter?: ReadRequestInvalidation): void;
  size(): number;
};

function metadataFromKey(key: string): Pick<CacheEntry, "scope" | "playerId"> {
  try {
    const parts: unknown = JSON.parse(key);
    if (Array.isArray(parts)) {
      return {
        scope: typeof parts[0] === "string" ? parts[0] : null,
        playerId: typeof parts[1] === "string" ? parts[1] : null
      };
    }
  } catch {
    // Some coalescers use opaque keys. They remain eligible for a full
    // invalidation but are intentionally untouched by player/domain filters.
  }
  return { scope: null, playerId: null };
}

export function createReadRequestCoalescer(
  options: ReadRequestCoalescerOptions
): ReadRequestCoalescer {
  if (!Number.isFinite(options.successTtlMs) || options.successTtlMs < 0) {
    throw new RangeError("successTtlMs must be a non-negative finite number");
  }
  const maxEntries = options.maxEntries ?? 4_096;
  if (!Number.isSafeInteger(maxEntries) || maxEntries < 1) {
    throw new RangeError("maxEntries must be a positive safe integer");
  }
  const now = options.now ?? Date.now;
  const entries = new Map<string, CacheEntry>();

  function removeExpired(at: number): void {
    for (const [key, entry] of entries) {
      if (entry.settled && entry.expiresAt <= at) entries.delete(key);
    }
  }

  function makeRoom(): boolean {
    if (entries.size < maxEntries) return true;
    for (const [key, entry] of entries) {
      if (!entry.settled) continue;
      entries.delete(key);
      return true;
    }
    return false;
  }

  return {
    run<T>(key: string, read: () => Promise<T>): Promise<T> {
      const at = now();
      removeExpired(at);
      const existing = entries.get(key);
      if (existing && (!existing.settled || existing.expiresAt > at)) {
        return existing.promise as Promise<T>;
      }
      if (existing) entries.delete(key);

      if (!makeRoom()) return Promise.resolve().then(read);

      const entry: CacheEntry = {
        promise: Promise.resolve().then(read),
        settled: false,
        expiresAt: Number.POSITIVE_INFINITY,
        ...metadataFromKey(key)
      };
      entries.set(key, entry);
      void entry.promise.then(
        () => {
          if (entries.get(key) !== entry) return;
          entry.settled = true;
          entry.expiresAt = now() + options.successTtlMs;
          if (options.successTtlMs === 0) entries.delete(key);
        },
        () => {
          if (entries.get(key) === entry) entries.delete(key);
        }
      );
      return entry.promise as Promise<T>;
    },
    invalidate(filter?: ReadRequestInvalidation): void {
      // An already-returned promise may still resolve for its original caller,
      // but it must never repopulate the cache or be shared with a read that
      // starts after authoritative state changed.
      if (!filter || (filter.playerId === undefined && filter.scopes === undefined)) {
        entries.clear();
        return;
      }
      const scopes = filter.scopes === undefined ? undefined : new Set(filter.scopes);
      for (const [key, entry] of entries) {
        if (filter.playerId !== undefined && entry.playerId !== filter.playerId) continue;
        if (scopes !== undefined && !scopes.has(entry.scope ?? "")) continue;
        entries.delete(key);
      }
    },
    size(): number {
      removeExpired(now());
      return entries.size;
    }
  };
}
