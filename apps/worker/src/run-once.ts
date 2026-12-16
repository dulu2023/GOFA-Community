import type { AuditEvent } from "@gofa/contracts";
import {
  claimDueJobs,
  battleEngagements,
  coordinatedAttacks,
  type DueJob,
  espionageOrders,
  fleetOrders,
  mothershipBlueprintJobs,
  mothershipRefitJobs,
  planetStructures,
  planets,
  revalidateActiveFleetOrders,
  renewDueJobLease,
  rescheduleDueJob,
  quarantineDueJob,
  resolveRelicProduction,
  resolveStructureJob,
  structureFunctionJobs,
  structureJobs,
  scanMissions,
  expireScanMissions,
  settleDeferredAllianceRetreats,
  settleAbandonedPlanetRetreats,
  resolveCoordinatedAttackJob,
  type Database
} from "@gofa/persistence";
import { eq, inArray } from "drizzle-orm";
import { resolveAttack } from "./resolve-attack.js";
import { resolveBattlePhase } from "./resolve-battle-phase.js";
import { isMothershipJobKind, resolveMothershipJob } from "./resolve-mothership-job.js";
import { resolveEspionage } from "./resolve-espionage.js";
import { resolveReturnCohort } from "./resolve-return.js";
import { resolveStation } from "./resolve-station.js";
import { resolveTransfer } from "./resolve-transfer.js";
import { resolveTransport } from "./resolve-transport.js";
import { resolveStructureFunction } from "./resolve-structure-function.js";
import { resolveScanMission } from "./resolve-scan-mission.js";
import {settleScanConfirmations} from './settle-scan-confirmations.js';
import { resolveMothershipRefit } from "./resolve-mothership-refit.js";
import { resolveMothershipBlueprintResearch } from "./resolve-mothership-blueprint.js";
import { createJobDispatcher, sanitizeFailureCode, type JobHandler } from "./job-dispatcher.js";
import { configuredDispatchConcurrency } from "./worker-capacity.js";

const DEFAULT_MAX_ATTEMPTS = 8;
const DEFAULT_WORKER_MAINTENANCE_INTERVAL_MS = 5_000;
const MIN_WORKER_MAINTENANCE_INTERVAL_MS = 1_000;
const MAX_WORKER_MAINTENANCE_INTERVAL_MS = 30_000;
const BATTLE_TARGET_SERIALIZED_KINDS = new Set([
  "attack",
  "station",
  "transfer",
  "transport",
  "return"
]);

export async function loadBattleTargetSerializationKeys(
  db: Database,
  jobs: readonly DueJob[]
): Promise<Map<string, string>> {
  const orderEntityIds = jobs
    .filter((job) => BATTLE_TARGET_SERIALIZED_KINDS.has(job.kind))
    .map((job) => job.entityId);
  const engagementEntityIds = jobs
    .filter((job) => job.kind === "battle_phase")
    .map((job) => job.entityId);
  if (orderEntityIds.length === 0 && engagementEntityIds.length === 0) return new Map();
  const [orders, engagements] = await Promise.all([
    orderEntityIds.length === 0
      ? Promise.resolve([])
      : db.orm.select({ id: fleetOrders.id, targetPlanetId: fleetOrders.targetPlanetId })
          .from(fleetOrders)
          .where(inArray(fleetOrders.id, orderEntityIds)),
    engagementEntityIds.length === 0
      ? Promise.resolve([])
      : db.orm.select({ id: battleEngagements.id, targetPlanetId: battleEngagements.targetPlanetId })
          .from(battleEngagements)
          .where(inArray(battleEngagements.id, engagementEntityIds))
  ]);
  const targetByEntityId = new Map([
    ...orders.map((order) => [order.id, order.targetPlanetId] as const),
    ...engagements.map((engagement) => [engagement.id, engagement.targetPlanetId] as const)
  ]);
  return new Map(jobs.flatMap((job) => {
    const targetPlanetId = targetByEntityId.get(job.entityId);
    return targetPlanetId ? [[job.id, `battle-target:${targetPlanetId}`] as const] : [];
  }));
}

function configuredMaxAttempts(): number {
  const value = Number(process.env.WORKER_MAX_ATTEMPTS ?? DEFAULT_MAX_ATTEMPTS);
  return Number.isInteger(value) && value >= 1 && value <= 100 ? value : DEFAULT_MAX_ATTEMPTS;
}

export function configuredWorkerMaintenanceIntervalMs(
  environment: NodeJS.ProcessEnv = process.env
): number {
  const value = Number(environment.WORKER_MAINTENANCE_INTERVAL_MS);
  return Number.isInteger(value)
    && value >= MIN_WORKER_MAINTENANCE_INTERVAL_MS
    && value <= MAX_WORKER_MAINTENANCE_INTERVAL_MS
    ? value
    : DEFAULT_WORKER_MAINTENANCE_INTERVAL_MS;
}

export type DueJobAuditBase = {
  requestId: string;
  actorId: string;
  commandType: string;
  entityId: string;
  idempotencyKey: string;
  ruleVersion: string;
};

export type RunOnceMetrics = {
  batches: number;
  claimed: number;
  resolved: number;
  skipped: number;
  failed: number;
  handlerErrors: number;
  retryScheduled: number;
  quarantined: number;
  oldestDueAgeMs: number | null;
  durationMs: number;
};

function postgresErrorCode(cause: unknown): string | null {
  const visited = new Set<object>();
  let current = cause;
  while (current !== null && typeof current === "object" && !visited.has(current)) {
    visited.add(current);
    if ("code" in current && typeof current.code === "string") return current.code;
    current = "cause" in current ? current.cause : null;
  }
  return null;
}

const transientFleetSettlementKinds = new Set([
  "attack", "battle_phase", "station", "transfer", "transport", "return", "coordinated_attack", "espionage", "scan_mission"
]);

export async function loadDueJobAuditBase(
  db: Database,
  job: DueJob
): Promise<DueJobAuditBase> {
  const [order] = job.kind === "attack" || job.kind === "station" || job.kind === "return"
    || job.kind === "transfer" || job.kind === "transport" || job.kind === "scan_mission"
    ? await db.orm.select().from(fleetOrders).where(eq(fleetOrders.id, job.entityId))
    : [];
  const [espionageOrder] = job.kind === "espionage"
    ? await db.orm.select().from(espionageOrders).where(eq(espionageOrders.id, job.entityId))
    : [];
  const [engagement] = job.kind === "battle_phase"
    ? await db.orm.select().from(battleEngagements).where(eq(battleEngagements.id, job.entityId))
    : [];
  const [coordinatedAttack] = job.kind === "coordinated_attack"
    ? await db.orm.select().from(coordinatedAttacks).where(eq(coordinatedAttacks.id, job.entityId))
    : [];
  const [structureJob] = job.kind === "structure"
    ? await db.orm.select().from(structureJobs).where(eq(structureJobs.id, job.entityId))
    : [];
  const [structureFunctionJob] = job.kind === "structure_function"
    ? await db.orm.select().from(structureFunctionJobs).where(eq(structureFunctionJobs.id, job.entityId))
    : [];
  const [relicStructure] = job.kind === "relic_production"
    ? await db.orm.select().from(planetStructures).where(eq(planetStructures.id, job.entityId))
    : [];
  const [scanMission] = job.kind === "scan_mission"
    ? await db.orm.select().from(scanMissions).where(eq(scanMissions.id, job.entityId))
    : [];
  const [mothershipRefit] = job.kind === "mothership_refit"
    ? await db.orm.select().from(mothershipRefitJobs).where(eq(mothershipRefitJobs.id, job.entityId))
    : [];
  const [mothershipBlueprint] = job.kind === "mothership_blueprint"
    ? await db.orm.select().from(mothershipBlueprintJobs)
      .where(eq(mothershipBlueprintJobs.id, job.entityId))
    : [];
  const [structurePlanet] = structureJob ?? structureFunctionJob ?? relicStructure
    ? await db.orm.select().from(planets)
      .where(eq(planets.id, (structureJob ?? structureFunctionJob ?? relicStructure)!.planetId))
    : [];
  const [battleOrder] = engagement
    ? await db.orm.select().from(fleetOrders).where(eq(fleetOrders.id, engagement.orderId))
    : [];
  return {
    requestId: job.id,
    actorId: job.actorId ?? coordinatedAttack?.creatorId ?? order?.actorId ?? espionageOrder?.actorId ?? battleOrder?.actorId
      ?? scanMission?.actorId
      ?? structureFunctionJob?.actorId ?? mothershipRefit?.ownerId ?? mothershipBlueprint?.ownerId
      ?? structurePlanet?.ownerId ?? "unknown",
    commandType: `${job.kind}.resolve`,
    entityId: job.entityId,
    idempotencyKey: order?.idempotencyKey ?? coordinatedAttack?.idempotencyKey ?? espionageOrder?.idempotencyKey
      ?? battleOrder?.idempotencyKey ?? structureJob?.idempotencyKey
        ?? structureFunctionJob?.idempotencyKey ?? mothershipRefit?.idempotencyKey
        ?? mothershipBlueprint?.idempotencyKey
        ?? (scanMission ? `scan-mission:${scanMission.id}` : "unknown"),
    ruleVersion: order
      ? job.kind === "station" || job.kind === "return" || job.kind === "transfer"
        || job.kind === "transport" || order.kind === "exploration"
        ? order.travelRuleVersion
        : order.battleRuleVersion
      : coordinatedAttack?.ruleVersion ?? espionageOrder?.ruleVersion ?? engagement?.ruleVersion
        ?? structureJob?.ruleVersion ?? structureFunctionJob?.ruleVersion
        ?? scanMission?.ruleVersion ?? mothershipRefit?.ruleVersion
        ?? mothershipBlueprint?.ruleVersion ?? relicStructure?.ruleVersion ?? "unknown"
  };
}

export type RunOnceInput = {
  db: Database;
  now: Date;
  afterDomainResolve?: Parameters<typeof resolveAttack>[0]["afterDomainResolve"];
  afterEspionageDomainResolve?: Parameters<typeof resolveEspionage>[0]["afterDomainResolve"];
  afterBattlePhaseResolve?: Parameters<typeof resolveBattlePhase>[0]["afterDomainResolve"];
  afterStructureFunctionOutputSettled?: Parameters<typeof resolveStructureFunction>[0]["afterOutputSettled"];
  audit?: (event: AuditEvent) => void;
  loadAuditBase?: (db: Database, job: DueJob) => Promise<DueJobAuditBase>;
  metrics?: (metrics: RunOnceMetrics) => void;
  dispatcherFactory?: typeof createJobDispatcher;
  throwOnJobFailure?: boolean;
  skipFleetRevalidation?: boolean;
  runMaintenance?: boolean;
  maxDispatchBatches?: number;
  executionClock?: () => Date;
  onProgress?: () => void;
};

export async function runOnce(input: RunOnceInput): Promise<number> {
  const metricsStartedAt = performance.now();
  const claimedJobs: DueJob[] = [];
  let batchJobs: DueJob[] = [];
  let batches = 0;
  let resolved = 0;
  let skipped = 0;
  let failed = 0;
  let handlerErrors = 0;
  let retryScheduled = 0;
  let quarantined = 0;
  const maxAttempts = configuredMaxAttempts();
  const dispatchConcurrency = configuredDispatchConcurrency();
  const runMaintenance = input.runMaintenance ?? true;
  const maxDispatchBatches = input.maxDispatchBatches ?? 1;
  let batchSerializationKeys = new Map<string, string>();
  let dispatchNow = input.now;
  // Tests and one-shot callers remain deterministic when no clock is
  // supplied. The production loop injects the wall clock explicitly.
  const executionClock = input.executionClock ?? (() => input.now);
  if (!Number.isInteger(maxDispatchBatches) || maxDispatchBatches < 1 || maxDispatchBatches > 64) {
    throw new RangeError("maxDispatchBatches must be an integer between 1 and 64");
  }
  const failures: unknown[] = [];
  try {
    // Expiration maintenance must not starve normal fleet/job settlement.
    if (runMaintenance) {
      try { await expireScanMissions(input.db, input.now); }
      catch (cause) { handlerErrors++; failures.push(cause); }
    }
    if (!input.skipFleetRevalidation) {
      await revalidateActiveFleetOrders(input.db, input.now);
    }
    const handler: JobHandler = async (job, serverNow) => {
      const startedAt = performance.now();
      let auditBase: DueJobAuditBase = {
        requestId: job.id,
        actorId: "unknown",
        commandType: `${job.kind}.resolve`,
        entityId: job.entityId,
        idempotencyKey: "unknown",
        ruleVersion: "unknown"
      };
      try {
        auditBase = await (input.loadAuditBase ?? loadDueJobAuditBase)(input.db, job);
        if (!job.leaseUntil) throw new Error(`Claimed due job has no lease: ${job.id}`);
        const result = job.kind === "attack"
        ? await resolveAttack({
            db: input.db,
            jobId: job.id,
            orderId: job.entityId,
            expectedLeaseUntil: job.leaseUntil,
            now: serverNow,
            afterDomainResolve: input.afterDomainResolve
          })
        : job.kind === "coordinated_attack"
          ? await resolveCoordinatedAttackJob(input.db, {
              jobId: job.id, attackId: job.entityId, expectedLeaseUntil: job.leaseUntil, now: serverNow
            })
        : job.kind === "station"
          ? await resolveStation({
              db: input.db,
              jobId: job.id,
              orderId: job.entityId,
              expectedLeaseUntil: job.leaseUntil,
            now: serverNow
          })
          : job.kind === "transfer"
            ? await resolveTransfer({
                db: input.db,
                jobId: job.id,
                orderId: job.entityId,
                expectedLeaseUntil: job.leaseUntil,
                now: serverNow
              })
            : job.kind === "transport"
              ? await resolveTransport({
                  db: input.db,
                  jobId: job.id,
                  orderId: job.entityId,
                  expectedLeaseUntil: job.leaseUntil,
                  now: serverNow
                })
          : job.kind === "return"
            ? await resolveReturnCohort({
                db: input.db,
                jobId: job.id,
                orderId: job.entityId,
                expectedLeaseUntil: job.leaseUntil,
                now: serverNow
              })
          : job.kind === "espionage"
          ? await resolveEspionage({
              db: input.db,
              jobId: job.id,
              orderId: job.entityId,
              expectedLeaseUntil: job.leaseUntil,
              now: serverNow,
              afterDomainResolve: input.afterEspionageDomainResolve
            })
          : job.kind === "battle_phase"
            ? await resolveBattlePhase({
                db: input.db,
                jobId: job.id,
                engagementId: job.entityId,
                expectedLeaseUntil: job.leaseUntil,
                now: serverNow,
                afterDomainResolve: input.afterBattlePhaseResolve
              })
          : job.kind === "structure"
            ? job.leaseUntil
              ? await resolveStructureJob({
                  db: input.db,
                  jobId: job.entityId,
                  dueJobId: job.id,
                  expectedLeaseUntil: job.leaseUntil,
                  now: serverNow
                })
              : (() => { throw new Error(`Structure due job has no lease: ${job.id}`); })()
          : job.kind === "structure_function"
            ? job.leaseUntil
              ? await resolveStructureFunction({
                  db: input.db,
                  jobId: job.entityId,
                  dueJobId: job.id,
                  expectedLeaseUntil: job.leaseUntil,
                  now: serverNow,
                  afterOutputSettled: input.afterStructureFunctionOutputSettled
                })
              : (() => { throw new Error(`Structure function due job has no lease: ${job.id}`); })()
          : job.kind === "relic_production"
            ? job.leaseUntil
              ? await resolveRelicProduction({
                  db: input.db,
                  jobId: job.id,
                  structureId: job.entityId,
                  expectedLeaseUntil: job.leaseUntil,
                  now: serverNow
                })
              : (() => { throw new Error(`Relic production due job has no lease: ${job.id}`); })()
          : job.kind === "scan_mission"
            ? await resolveScanMission({ db: input.db, job, now: serverNow })
          : job.kind === "mothership_refit"
            ? job.leaseUntil
              ? await resolveMothershipRefit({
                  db: input.db,
                  jobId: job.entityId,
                  dueJobId: job.id,
                  expectedLeaseUntil: job.leaseUntil,
                  now: serverNow
                })
              : (() => { throw new Error(`Mothership refit due job has no lease: ${job.id}`); })()
          : job.kind === "mothership_blueprint"
            ? job.leaseUntil
              ? await resolveMothershipBlueprintResearch({
                  db: input.db,
                  jobId: job.entityId,
                  dueJobId: job.id,
                  expectedLeaseUntil: job.leaseUntil,
                  now: serverNow
                })
              : (() => { throw new Error(`Mothership blueprint due job has no lease: ${job.id}`); })()
          : isMothershipJobKind(job.kind)
            ? await resolveMothershipJob({ db: input.db, job, now: serverNow })
          : (() => { throw Object.assign(new Error("Unsupported due job kind"), {
              code: "UNSUPPORTED_JOB_KIND"
            }); })();
        if (result) resolved += 1;
        else skipped += 1;
        // Resolvers have committed before returning. Only actual completed
        // work refreshes readiness while other jobs in this batch are busy.
        if (result) input.onProgress?.();
        input.audit?.({
          ...auditBase,
          result: result ? "resolved" : "skipped",
          durationMs: performance.now() - startedAt
        });
        return { status: "resolved" };
      } catch (cause) {
        handlerErrors += 1;
        const errorCode = postgresErrorCode(cause);
        if (errorCode && ["55P03", "40P01", "40001"].includes(errorCode)) {
          input.audit?.({
            ...auditBase,
            result: "retry-scheduled",
            durationMs: performance.now() - startedAt
          });
          return {
            status: "rescheduled",
            failureCode: errorCode,
            transient: transientFleetSettlementKinds.has(job.kind)
          };
        }
        const failureCode = sanitizeFailureCode(errorCode ? { code: errorCode } : cause);
        input.audit?.({
          ...auditBase,
          result: `failed:${failureCode}`,
          durationMs: performance.now() - startedAt
        });
        failures.push(cause);
        return {
          status: failureCode === "UNSUPPORTED_JOB_KIND" || job.attempts >= maxAttempts
            ? "failed" : "rescheduled",
          failureCode
        };
      }
    };
    const handlers = new Proxy({} as Record<string, JobHandler>, {
      get: () => handler
    });
    const dispatcher = (input.dispatcherFactory ?? createJobDispatcher)({
      handlers,
      maxAttempts,
      // Due jobs keep independent leases and transactions. A small bounded
      // width prevents one slow battle/return from serially delaying every
      // completed structure while staying below the database pool size.
      concurrency: dispatchConcurrency,
      claim: async (now, limit) => {
        batchJobs = await claimDueJobs(input.db, now, { limit });
        batchSerializationKeys = await loadBattleTargetSerializationKeys(input.db, batchJobs);
        claimedJobs.push(...batchJobs);
        return batchJobs;
      },
      serializeBy: (job) => batchSerializationKeys.get(job.id),
      executionClock,
      refreshLease: async (job, serverNow) => {
        if (!job.leaseUntil) return null;
        const leaseUntil = await renewDueJobLease(
          input.db,
          job.id,
          job.leaseUntil,
          serverNow
        );
        return leaseUntil ? { ...job, leaseUntil } : null;
      },
      transition: async (job, result, serverNow) => {
        if (result.status === "rescheduled") {
          const applied = await rescheduleDueJob(
            input.db,
            job.id,
            result.nextDueAt ?? new Date(serverNow.getTime() + 1_000),
            job.leaseUntil!
          );
          if (applied) retryScheduled += 1;
        } else if (result.status === "failed") {
          const applied = await quarantineDueJob(
            input.db,
            job.id,
            result.failureCode === "UNSUPPORTED_JOB_KIND" ? result.failureCode
              : `WORKER_RETRY_EXHAUSTED:${result.failureCode ?? "UNKNOWN_ERROR"}`,
            job.leaseUntil!
          );
          if (applied) {
            quarantined += 1;
            failed += 1;
          }
        }
      }
    });
    // Claim only work that can enter a handler immediately. Claiming a larger
    // queue under one 30-second lease lets jobs waiting behind these workers
    // expire before they ever run, so another Worker can reclaim them and burn
    // an attempt without authoritative execution.
    for (let batch = 0; batch < maxDispatchBatches; batch += 1) {
      const observedNow = executionClock();
      if (observedNow.getTime() > dispatchNow.getTime()) dispatchNow = observedNow;
      batchJobs = [];
      await dispatcher.dispatchOnce(dispatchNow, dispatchConcurrency);
      input.onProgress?.();
      batches += 1;
      if (batchJobs.length === 0) break;
    }
    if (runMaintenance) {
      try {await settleDeferredAllianceRetreats(input.db,dispatchNow);}
      catch(cause){handlerErrors++;failures.push(cause);}
      try {await settleAbandonedPlanetRetreats(input.db,dispatchNow);}
      catch(cause){handlerErrors++;failures.push(cause);}
      try {await settleScanConfirmations(input.db,dispatchNow);}
      catch(cause){handlerErrors++;failures.push(cause);}
    }
    if (input.throwOnJobFailure !== false) {
      if (failures.length === 1) throw failures[0];
      if (failures.length > 1) throw new AggregateError(failures, `${failures.length} due jobs failed`);
    }
    return resolved;
  } finally {
    try {
      input.metrics?.({
        batches,
        claimed: claimedJobs.length,
        resolved,
        skipped,
        failed,
        handlerErrors,
        retryScheduled,
        quarantined,
        oldestDueAgeMs: claimedJobs.length === 0
          ? null
          : Math.max(0, dispatchNow.getTime() - Math.min(...claimedJobs.map((job) => job.dueAt.getTime()))),
        durationMs: Math.max(0, performance.now() - metricsStartedAt)
      });
    } catch {
      // Metrics are diagnostic and must not affect authoritative job processing.
    }
  }
}

export function createRunOnceWithMaintenanceCadence(options: {
  intervalMs: number;
  monotonicClock?: () => number;
  execute?: (input: RunOnceInput) => Promise<number>;
}): (input: Omit<RunOnceInput, "runMaintenance">) => Promise<number> {
  if (!Number.isInteger(options.intervalMs)
    || options.intervalMs < MIN_WORKER_MAINTENANCE_INTERVAL_MS
    || options.intervalMs > MAX_WORKER_MAINTENANCE_INTERVAL_MS) {
    throw new RangeError(
      `Maintenance interval must be between ${MIN_WORKER_MAINTENANCE_INTERVAL_MS} and ${MAX_WORKER_MAINTENANCE_INTERVAL_MS} milliseconds`
    );
  }
  const monotonicClock = options.monotonicClock ?? (() => performance.now());
  const execute = options.execute ?? runOnce;
  let nextMaintenanceAtMs: number | null = null;

  return async (input) => {
    const runMaintenance = nextMaintenanceAtMs === null
      || monotonicClock() >= nextMaintenanceAtMs;
    const result = await execute({ ...input, runMaintenance });
    // Confirm only after runOnce reached the end of the maintenance pass.
    // A dispatch failure leaves it due so the next tick retries immediately.
    if (runMaintenance) nextMaintenanceAtMs = monotonicClock() + options.intervalMs;
    return result;
  };
}
