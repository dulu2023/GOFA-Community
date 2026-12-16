import { AuditEventSchema, type AuditEvent } from "@gofa/contracts";
import { createDatabase, revalidateActiveFleetOrdersBatch } from "@gofa/persistence";
import {
  createWorkerHealth,
  createWorkerHealthServer,
  monotonicProcessNow
} from "./health.js";
import {
  createRunOnceWithMaintenanceCadence,
  configuredWorkerMaintenanceIntervalMs,
  type RunOnceMetrics
} from "./run-once.js";
import { createJobDispatcher } from "./job-dispatcher.js";
import { loadVoidConfiguration, startVoidLoop } from './void-loop.js';
import { startAutonomousPlayerLoop } from './autonomous-player-loop.js';
import { createMaintenanceSchedule } from "./maintenance-schedule.js";
import { startReportRetentionLoop } from './report-retention-loop.js';
import { startStorageMaintenanceLoop } from './storage-maintenance-loop.js';
import {
  configuredMaxDispatchBatchesPerPoll,
  configuredWorkerDatabasePoolSize
} from "./worker-capacity.js";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is required");

const db = createDatabase(databaseUrl, { max: configuredWorkerDatabasePoolSize() });
const pollIntervalMs = Number(process.env.WORKER_POLL_INTERVAL_MS ?? "500");
const runWorkerTick = createRunOnceWithMaintenanceCadence({
  intervalMs: configuredWorkerMaintenanceIntervalMs(),
  monotonicClock: monotonicProcessNow
});
const fleetMaintenanceIntervalMs = Number(process.env.FLEET_MAINTENANCE_INTERVAL_MS ?? "30000");
const fleetMaintenanceBatchSize = Number(process.env.FLEET_MAINTENANCE_BATCH_SIZE ?? "200");
const fleetMaintenance = createMaintenanceSchedule(fleetMaintenanceIntervalMs);
let fleetMaintenanceCursor: string | null = null;
const health = createWorkerHealth({ staleAfterMs: Math.max(pollIntervalMs * 20, 30_000) });
const healthServer = createWorkerHealthServer({ health });
let stopping = false;

function writeAudit(event: AuditEvent): void {
  process.stdout.write(`${JSON.stringify(AuditEventSchema.parse(event))}\n`);
}

function writeRunMetrics(metrics: RunOnceMetrics): void {
  process.stdout.write(`${JSON.stringify({ type: "worker.run_metrics", ...metrics })}\n`);
}

function writeLoopError(cause: unknown): void {
  process.stderr.write(`${JSON.stringify({
    type: "worker.loop_error",
    result: cause instanceof Error ? cause.name : "unknown"
  })}\n`);
}

function stop(): void {
  stopping = true;
}

process.once("SIGINT", stop);
process.once("SIGTERM", stop);

await loadVoidConfiguration();
const voidDb=createDatabase(databaseUrl,{max:2});
const stopVoid=startVoidLoop(voidDb,event=>process.stdout.write(`${JSON.stringify(event)}\n`));
const stopAutonomousPlayer=startAutonomousPlayerLoop(voidDb,event=>process.stdout.write(`${JSON.stringify(event)}\n`));
const reportDb=createDatabase(databaseUrl,{max:1});
const stopReportRetention=startReportRetentionLoop(reportDb,event=>process.stdout.write(`${JSON.stringify(event)}\n`));
const storageDb=createDatabase(databaseUrl,{max:1});
const stopStorageMaintenance=startStorageMaintenanceLoop(storageDb,event=>process.stdout.write(`${JSON.stringify(event)}\n`));

try {
  await healthServer.listen({
    host: process.env.WORKER_HEALTH_HOST ?? "0.0.0.0",
    port: Number(process.env.WORKER_HEALTH_PORT ?? "3001")
  });
  while (!stopping) {
    try {
      const pollNow = new Date();
      await runWorkerTick({
        db,
        now: pollNow,
        audit: writeAudit,
        metrics: writeRunMetrics,
        throwOnJobFailure: false,
        dispatcherFactory: createJobDispatcher,
        skipFleetRevalidation: true,
        maxDispatchBatches: configuredMaxDispatchBatchesPerPoll(),
        onProgress: () => health.markPollSucceeded(monotonicProcessNow()),
        executionClock: () => new Date()
      });
      health.markPollSucceeded(monotonicProcessNow());
      const maintenanceNow = new Date();
      if (fleetMaintenance.shouldRun(maintenanceNow)) {
        try {
          const maintenance = await revalidateActiveFleetOrdersBatch(db, maintenanceNow, {
            limit: fleetMaintenanceBatchSize,
            afterId: fleetMaintenanceCursor
          });
          fleetMaintenanceCursor = maintenance.nextCursor;
          process.stdout.write(`${JSON.stringify({
            type: "worker.fleet_maintenance",
            scanned: maintenance.scanned,
            changed: maintenance.changed,
            nextCursor: maintenance.nextCursor
          })}\n`);
        } catch (cause) {
          writeLoopError(cause);
        }
      }
    } catch (cause) {
      health.markPollFailed(monotonicProcessNow());
      writeLoopError(cause);
    }
    await new Promise((resolvePromise) => setTimeout(resolvePromise, pollIntervalMs));
  }
} finally {
  await stopStorageMaintenance();
  await storageDb.close();
  await stopReportRetention();
  await reportDb.close();
  await stopVoid();
  await stopAutonomousPlayer();
  await voidDb.close();
  await healthServer.close();
  await db.close();
}
