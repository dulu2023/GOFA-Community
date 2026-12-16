type ServiceWorkerRegistrationLike = {
  unregister(): Promise<boolean>;
};

type OfflineDesktopBrowserStorage = {
  serviceWorker?: {
    getRegistrations(): Promise<readonly ServiceWorkerRegistrationLike[]>;
  };
  cacheStorage?: {
    keys(): Promise<readonly string[]>;
    delete(cacheName: string): Promise<boolean>;
  };
};

export async function clearOfflineDesktopBrowserStorage(
  storage: OfflineDesktopBrowserStorage = {
    serviceWorker: globalThis.navigator?.serviceWorker,
    cacheStorage: globalThis.caches
  }
): Promise<void> {
  const unregisterWorkers = async () => {
    const registrations = await storage.serviceWorker?.getRegistrations() ?? [];
    await Promise.all(registrations.map((registration) => registration.unregister()));
  };
  const deleteCaches = async () => {
    const names = await storage.cacheStorage?.keys() ?? [];
    await Promise.all(names.map((name) => storage.cacheStorage!.delete(name)));
  };
  await Promise.allSettled([unregisterWorkers(), deleteCaches()]);
}
