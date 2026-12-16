import { useEffect, useRef } from "react";

// Commands and WebSocket invalidations refresh immediately. This is only a
// missed-event safety poll; keeping it infrequent avoids every active player
// running the multi-query planet overview twice per minute.
const ECONOMY_REFRESH_INTERVAL_MS = 120_000;

function pageIsActive(): boolean {
  if (typeof document === "undefined") return true;
  return document.visibilityState !== "hidden"
    && (typeof document.hasFocus !== "function" || document.hasFocus());
}

export function useAuthoritativeEconomyRefresh(
  active: boolean,
  refresh: () => void | Promise<void>,
  intervalMs = ECONOMY_REFRESH_INTERVAL_MS
): void {
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;

  useEffect(() => {
    if (!active) return;
    let disposed = false;
    let inFlight = false;
    let refreshQueued = false;
    let wasPageActive = pageIsActive();
    let lastRefreshAt = Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const clearTimer = () => {
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
    };
    const scheduleNext = () => {
      clearTimer();
      if (disposed || !pageIsActive()) return;
      const delay = Math.max(0, intervalMs - (Date.now() - lastRefreshAt));
      timer = setTimeout(() => {
        timer = undefined;
        run();
      }, delay);
    };
    const run = () => {
      if (disposed || !pageIsActive()) return;
      if (inFlight) {
        refreshQueued = true;
        return;
      }
      lastRefreshAt = Date.now();
      scheduleNext();
      inFlight = true;
      void Promise.resolve(refreshRef.current())
        .catch(() => undefined)
        .finally(() => {
          inFlight = false;
          if (disposed) return;
          if (refreshQueued && pageIsActive()) {
            refreshQueued = false;
            run();
          } else {
            refreshQueued = false;
          }
        });
    };
    const handleActivityChange = () => {
      const pageActive = pageIsActive();
      if (pageActive && !wasPageActive) {
        if (Date.now() - lastRefreshAt >= intervalMs) run();
        else scheduleNext();
      }
      if (!pageActive && wasPageActive) {
        clearTimer();
        refreshQueued = false;
      }
      wasPageActive = pageActive;
    };
    if (wasPageActive) scheduleNext();
    window.addEventListener("focus", handleActivityChange);
    window.addEventListener("blur", handleActivityChange);
    document.addEventListener("visibilitychange", handleActivityChange);
    return () => {
      disposed = true;
      clearTimer();
      window.removeEventListener("focus", handleActivityChange);
      window.removeEventListener("blur", handleActivityChange);
      document.removeEventListener("visibilitychange", handleActivityChange);
    };
  }, [active, intervalMs]);
}
