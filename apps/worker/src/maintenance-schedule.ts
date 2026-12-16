export function createMaintenanceSchedule(intervalMs: number): {
  shouldRun(now: Date): boolean;
} {
  if (!Number.isFinite(intervalMs) || intervalMs <= 0) {
    throw new RangeError("Maintenance interval must be positive");
  }
  let nextRunAtMs: number | null = null;
  return {
    shouldRun(now) {
      const nowMs = now.getTime();
      if (nextRunAtMs !== null && nowMs < nextRunAtMs) return false;
      nextRunAtMs = nowMs + intervalMs;
      return true;
    }
  };
}
