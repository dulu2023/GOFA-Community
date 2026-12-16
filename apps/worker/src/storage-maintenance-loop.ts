import { compactCommandReceiptBatch, databaseStorageMetrics, type Database } from '@gofa/persistence';

/** One dedicated connection; never holds up the settlement poll. */
export function startStorageMaintenanceLoop(db: Database, log: (event: Record<string, unknown>) => void) {
  let stopping = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let active: Promise<void> | undefined;
  let nextMetricsAt = 0;
  let nextProgressAt = 0;
  let capacityPressure = true;
  let batchSize = 25;
  let scanned = 0; let compacted = 0; let savedBytes = 0;
  const enabled = process.env.GOFA_RECEIPT_COMPACTION_ENABLED === 'true'
    && process.env.GOFA_RECEIPT_COMPRESSION_WRITE === 'true';
  const run = () => {
    if (stopping) return;
    active = (async () => {
      let delay = enabled ? 1000 : 60_000;
      try {
        const now = new Date();
        if (now.getTime() >= nextMetricsAt) {
          const metrics = await databaseStorageMetrics(db);
          const capacityBytes = 200 * 1024 ** 3;
          // Reserve headroom for WAL, maintenance MVCC versions and non-DB files.
          const severity = metrics.databaseBytes >= capacityBytes * .75 ? 'critical'
            : metrics.databaseBytes >= capacityBytes * .6 ? 'warning' : 'normal';
          log({ type: 'worker.database_storage', ...metrics, capacityBytes, severity });
          nextMetricsAt = now.getTime() + 300_000;
          capacityPressure = severity !== 'normal';
        }
        // Retain the pause between capacity checks, not just on the metrics tick.
        if (capacityPressure) { delay = 60_000; return; }
        if (enabled) {
          const started = performance.now();
          const result = await compactCommandReceiptBatch(db, now, batchSize);
          const durationMs = Math.round(performance.now() - started);
          if (result.scanned > 0) {
            if (durationMs > 1000) batchSize = Math.max(10, Math.floor(batchSize / 2));
            else if (durationMs < 300) batchSize = Math.min(250, batchSize + 25);
          }
          scanned += result.scanned; compacted += result.compacted; savedBytes += result.savedBytes;
          if (result.done || result.busy) delay = 60_000;
          if (now.getTime() >= nextProgressAt && scanned > 0) {
            log({ type: 'worker.receipt_compaction', scanned, compacted, savedBytes, done: result.done, batchSize, durationMs });
            scanned = 0; compacted = 0; savedBytes = 0;
            nextProgressAt = now.getTime() + 60_000;
          }
        }
      } catch (cause) {
        batchSize = Math.max(10, Math.floor(batchSize / 2));
        log({ type: 'worker.storage_maintenance_error', result: cause instanceof Error ? cause.name : 'unknown' });
        delay = 30_000;
      } finally {
        if (!stopping) { timer = setTimeout(run, delay); timer.unref(); }
      }
    })();
  };
  run();
  return async () => { stopping = true; clearTimeout(timer); await active; };
}
