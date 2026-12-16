type ServiceWorkerUpdateSource = {
  addEventListener?(type: "controllerchange", listener: () => void): void;
  removeEventListener?(type: "controllerchange", listener: () => void): void;
  controller?: unknown;
  getRegistration?(): Promise<{ update(): Promise<unknown> } | undefined>;
};

export function updateServiceWorkerInBackground(
  serviceWorker: ServiceWorkerUpdateSource,
  reload: () => void = () => globalThis.location?.reload()
): () => void {
  // A first visit has no controller yet, so do not reload during boot. Existing
  // controlled pages reload once when a newer worker takes over their assets.
  let reloadRequested = false;
  let checking = false;
  const onControllerChange = () => {
    if (reloadRequested) return;
    reloadRequested = true;
    reload();
  };
  const watchController = Boolean(serviceWorker.controller);
  if (watchController) serviceWorker.addEventListener?.("controllerchange", onControllerChange);

  const check = () => {
    if (checking || reloadRequested || !serviceWorker.getRegistration) return;
    checking = true;
    void serviceWorker.getRegistration()
      .then((registration) => registration?.update())
      .catch(() => undefined)
      .finally(() => { checking = false; });
  };
  const page = globalThis.document;
  const onVisible = () => { if (page.visibilityState === "visible") check(); };
  const timer = setInterval(check, 60_000);
  page?.addEventListener("visibilitychange", onVisible);
  check();
  return () => {
    clearInterval(timer);
    page?.removeEventListener("visibilitychange", onVisible);
    if (watchController) serviceWorker.removeEventListener?.("controllerchange", onControllerChange);
  };
}
