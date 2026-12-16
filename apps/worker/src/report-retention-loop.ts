import { pruneReportInboxBatch, type Database } from '@gofa/persistence';

/** Separate connection and loop so inbox maintenance cannot hold settlement. */
export function startReportRetentionLoop(db: Database, log: (event: Record<string, unknown>) => void) {
  let stopping = false;
  let cursor: string | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let active: Promise<void> | undefined;
  let deletedThisPass = 0;
  const run = () => {
    if (stopping) return;
    active = (async () => {
      let delay = 60_000;
      try {
        const result = await pruneReportInboxBatch(db, cursor, new Date());
        cursor = result.nextCursor;
        deletedThisPass += result.deleted;
        if (result.done) {
          if (deletedThisPass > 0) log({ type: 'worker.report_retention', deleted: deletedThisPass });
          deletedThisPass = 0;
          delay = 60_000;
        } else {
          delay = 5000;
        }
      } catch {
        log({ type: 'worker.report_retention_error', result: 'retry-next-pass' });
      } finally {
        if (!stopping) { timer = setTimeout(run, delay); timer.unref(); }
      }
    })();
  };
  run();
  return async () => { stopping = true; clearTimeout(timer); await active; };
}
