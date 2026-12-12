export const AUTHORITATIVE_READ_CACHE = "gofa-authoritative-reads";

type CacheStoragePort = Pick<CacheStorage, "delete">;

export async function clearAuthoritativeReadCache(
  cacheStorage: CacheStoragePort | undefined = globalThis.caches
): Promise<void> {
  await cacheStorage?.delete(AUTHORITATIVE_READ_CACHE);
}
