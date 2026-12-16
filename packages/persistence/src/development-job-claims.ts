import { createHash, randomUUID } from "node:crypto";
import {
  DetachedReadyScanJobsResponseSchema,
  DevelopmentJobClaimEnvelopeSchema,
  DevelopmentJobReceiptSchema,
  FrozenDevelopmentOutcomeSchema,
  type DetachedReadyScanJobsResponse,
  type CommanderExperienceSnapshot,
  type DevelopmentJobClaimEnvelope,
  type DevelopmentJobReceipt,
  type FrozenDevelopmentOutcome
} from "@gofa/contracts";
import { generateScanMission } from "@gofa/domain";
import { and, asc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import type { Database } from "./db.js";
import {
  dueJobs,
  mothershipBlueprintJobs,
  mothershipRefitJobs,
  players,
  processedCommands,
  scanMissions,
  structureFunctionJobs,
  structureJobs
} from "./schema.js";
import {
  ACTIVE_DEVELOPMENT_JOB_STATUSES,
  OCCUPATION_PRESERVED_FUNCTION_KINDS,
  detachableReadyScanSource
} from "./development-job-lifecycle.js";
import { createDiscoveredMissionReport } from "./reports.js";
import { appendScanMissionChangedEvent } from "./scan-missions.js";
import { awardCommanderExperience, prelockCommanderExperience } from "./commander-experience.js";

export type Transaction = Parameters<Parameters<Database["orm"]["transaction"]>[0]>[0];

export type DevelopmentJobTable =
  | typeof structureJobs
  | typeof structureFunctionJobs
  | typeof mothershipRefitJobs
  | typeof mothershipBlueprintJobs;

type LockedDevelopmentJob =
  | { table: "structure"; row: typeof structureJobs.$inferSelect }
  | { table: "structureFunction"; row: typeof structureFunctionJobs.$inferSelect }
  | { table: "mothershipRefit"; row: typeof mothershipRefitJobs.$inferSelect }
  | { table: "mothershipBlueprint"; row: typeof mothershipBlueprintJobs.$inferSelect };

export class DevelopmentJobClaimError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "DevelopmentJobClaimError";
  }
}

function conflict(code: string): never {
  throw new DevelopmentJobClaimError(code);
}

export type ClaimApplication = (
  tx: Transaction,
  frozen: FrozenDevelopmentOutcome,
  claimedAt: Date
) => Promise<void>;

export type ClaimInput = {
  table: DevelopmentJobTable;
  jobId: string;
  actorId: string;
  claimedAt: Date;
  apply: ClaimApplication;
};

type MarkReadyInput = {
  table: DevelopmentJobTable;
  jobId: string;
  readyAt: Date;
  xpAwardUnits: number;
  frozenResult: FrozenDevelopmentOutcome;
};

type InvalidatePlanetDevelopmentJobsInput = {
  planetId: string;
  invalidatedAt: Date;
  invalidReason: string;
};

function typedTable(table: DevelopmentJobTable): typeof structureFunctionJobs {
  return table as typeof structureFunctionJobs;
}

async function lockJob(
  tx: Transaction,
  table: DevelopmentJobTable,
  jobId: string
): Promise<LockedDevelopmentJob | undefined> {
  if (table === structureJobs) {
    const [row] = await tx.select().from(structureJobs).where(eq(structureJobs.id, jobId)).for("update");
    return row ? { table: "structure", row } : undefined;
  }
  if (table === structureFunctionJobs) {
    const [row] = await tx.select().from(structureFunctionJobs)
      .where(eq(structureFunctionJobs.id, jobId)).for("update");
    return row ? { table: "structureFunction", row } : undefined;
  }
  if (table === mothershipRefitJobs) {
    const [row] = await tx.select().from(mothershipRefitJobs)
      .where(eq(mothershipRefitJobs.id, jobId)).for("update");
    return row ? { table: "mothershipRefit", row } : undefined;
  }
  const [row] = await tx.select().from(mothershipBlueprintJobs)
    .where(eq(mothershipBlueprintJobs.id, jobId)).for("update");
  return row ? { table: "mothershipBlueprint", row } : undefined;
}

async function readJobStatusHint(
  tx: Transaction,
  table: DevelopmentJobTable,
  jobId: string
): Promise<{ status: string } | undefined> {
  if (table === structureJobs) {
    const [row] = await tx.select({ status: structureJobs.status }).from(structureJobs)
      .where(eq(structureJobs.id, jobId));
    return row;
  }
  if (table === structureFunctionJobs) {
    const [row] = await tx.select({ status: structureFunctionJobs.status }).from(structureFunctionJobs)
      .where(eq(structureFunctionJobs.id, jobId));
    return row;
  }
  if (table === mothershipRefitJobs) {
    const [row] = await tx.select({ status: mothershipRefitJobs.status }).from(mothershipRefitJobs)
      .where(eq(mothershipRefitJobs.id, jobId));
    return row;
  }
  const [row] = await tx.select({ status: mothershipBlueprintJobs.status }).from(mothershipBlueprintJobs)
    .where(eq(mothershipBlueprintJobs.id, jobId));
  return row;
}

async function jobActorId(tx: Transaction, job: LockedDevelopmentJob): Promise<string> {
  if (job.table === "structureFunction") return job.row.actorId;
  if (job.table === "mothershipRefit" || job.table === "mothershipBlueprint") return job.row.ownerId;
  const [sourceCommand] = await tx.select({ actorId: processedCommands.actorId })
    .from(processedCommands).where(eq(processedCommands.idempotencyKey, job.row.idempotencyKey))
    .for("update");
  if (!sourceCommand) conflict("DEVELOPMENT_JOB_ACTOR_MISSING");
  return sourceCommand.actorId;
}

function parseFrozen(value: unknown): FrozenDevelopmentOutcome {
  const parsed = FrozenDevelopmentOutcomeSchema.safeParse(value);
  if (!parsed.success) conflict("DEVELOPMENT_JOB_FROZEN_RESULT_INVALID");
  return parsed.data;
}

function frozenOutcomeMatchesJob(
  job: LockedDevelopmentJob,
  frozen: FrozenDevelopmentOutcome
): boolean {
  if (job.table === "structure") {
    const structureJob = job.row;
    return frozen.kind === "structure"
      && frozen.value.structureId === structureJob.structureId
      && frozen.value.type === structureJob.type
      && frozen.value.slotIndex === structureJob.slotIndex
      && frozen.value.oldLevel === structureJob.oldLevel
      && frozen.value.targetLevel === structureJob.targetLevel
      && frozen.value.refund.metal === structureJob.refund.metal
      && frozen.value.refund.gas === structureJob.refund.gas
      && frozen.value.refund.crystal === structureJob.refund.crystal;
  }
  if (job.table === "structureFunction") {
    const functionJob = job.row;
    if (functionJob.kind === "researchTechnology" || functionJob.kind === "researchBlueprint"
      || functionJob.kind === "certifyBlueprint" || functionJob.kind === "adaptBlueprint") {
      return frozen.kind === "research"
        && frozen.value.structureId === functionJob.structureId
        && frozen.value.itemKey === functionJob.itemKey
        && (functionJob.targetLevel === null || frozen.value.targetLevel === functionJob.targetLevel);
    }
    if (functionJob.kind === "quickScan" || functionJob.kind === "deepScan") {
      return frozen.kind === "scanDiscovery"
        && frozen.value.scanningArrayId === (functionJob.structureId ?? functionJob.sourceStructureId)
        && frozen.value.scanType === (functionJob.kind === "quickScan" ? "quick" : "deep");
    }
    return frozen.kind === "production"
      && frozen.value.structureId === functionJob.structureId
      && frozen.value.itemKey === functionJob.itemKey
      && frozen.value.quantity === functionJob.quantity;
  }
  if (job.table === "mothershipRefit") {
    const refitJob = job.row;
    return frozen.kind === "mothership"
      && frozen.value.moduleType === refitJob.moduleType
      && frozen.value.blueprintType === null
      && frozen.value.targetLevel === refitJob.targetLevel;
  }
  const blueprintJob = job.row;
  return frozen.kind === "mothership"
    && frozen.value.moduleType === null
    && frozen.value.blueprintType === blueprintJob.blueprintType
    && frozen.value.targetLevel === null;
}

function assertFrozenOutcomeMatchesJob(
  job: LockedDevelopmentJob,
  frozen: FrozenDevelopmentOutcome
): void {
  if (!frozenOutcomeMatchesJob(job, frozen)) {
    conflict("DEVELOPMENT_JOB_FROZEN_RESULT_MISMATCH");
  }
}

function isMigratedLegacyClaimWithoutReceipt(job: LockedDevelopmentJob): boolean {
  const { row } = job;
  return row.xpAwardUnits === 0
    && row.claimReceipt === null
    && row.frozenResult === null
    && row.readyAt === null
    && row.claimedAt instanceof Date;
}

function decodePersistedV1Receipt(
  value: unknown,
  commander: CommanderExperienceSnapshot
): DevelopmentJobReceipt | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const receipt = value as Record<string, unknown>;
  const legacyCommander = receipt.commander;
  if (typeof receipt.jobId !== "string" || receipt.jobId.length === 0
    || receipt.status !== "claimed" || typeof receipt.claimedAt !== "string"
    || !Number.isInteger(receipt.xpAwardUnits) || Number(receipt.xpAwardUnits) < 0
    || typeof legacyCommander !== "object" || legacyCommander === null || Array.isArray(legacyCommander)) {
    return undefined;
  }
  return DevelopmentJobReceiptSchema.parse({
    jobId: receipt.jobId,
    status: "claimed",
    claimedAt: receipt.claimedAt,
    xpAwardUnits: receipt.xpAwardUnits,
    displayXpAward: receipt.xpAwardUnits,
    commander
  });
}

async function readCommanderSnapshotLocked(
  tx: Transaction,
  actorId: string
): Promise<CommanderExperienceSnapshot> {
  const [commander] = await tx.select({
    seasonId: players.commanderSeasonId,
    stateVersion: players.commanderStateVersion,
    totalXpUnits: players.totalXpUnits,
    commanderLevel: players.commanderLevel,
    unspentCommanderPoints: players.unspentCommanderPoints
  }).from(players).where(eq(players.id, actorId)).for("update");
  if (!commander || !commander.seasonId) conflict("COMMANDER_SEASON_NOT_BOUND");
  return { ...commander, seasonId: commander.seasonId };
}

function awardInput(job: LockedDevelopmentJob, actorId: string, claimedAt: Date) {
  const { row } = job;
  const values = [
    row.xpRuleVersion,
    row.xpEventKind,
    row.xpRepeatKey,
    row.xpBaseXp,
    row.xpBandBaseXp,
    row.xpEligibleForCatchUp
  ];
  if (values.every((value) => value !== null)) {
    return {
      playerId: actorId,
      eventId: `development-job:${row.id}`,
      eventKind: row.xpEventKind!,
      repeatKey: row.xpRepeatKey!,
      baseXp: row.xpBaseXp!,
      bandBaseXp: row.xpBandBaseXp!,
      eligibleForCatchUp: row.xpEligibleForCatchUp!,
      occurredAt: claimedAt,
      xpRuleVersion: row.xpRuleVersion!
    };
  }
  if (!values.every((value) => value === null)) conflict("DEVELOPMENT_JOB_XP_METADATA_INVALID");
  // Queued before season-xp-1 has only its durable, nonnegative visible award.
  return {
    playerId: actorId,
    eventId: `development-job:${row.id}`,
    eventKind: "development.legacy",
    repeatKey: `legacy:${row.id}`,
    baseXp: row.xpAwardUnits,
    bandBaseXp: row.xpAwardUnits,
    eligibleForCatchUp: false,
    occurredAt: claimedAt,
    xpRuleVersion: "legacy-development-xp-0"
  };
}

async function persistClaim(
  tx: Transaction,
  table: DevelopmentJobTable,
  jobId: string,
  receipt: DevelopmentJobReceipt,
  claimedAt: Date
) {
  if (table === structureFunctionJobs) {
    await tx.update(structureFunctionJobs).set({
      status: "claimed",
      claimedAt,
      terminalAt: claimedAt,
      claimReceipt: receipt
    }).where(eq(structureFunctionJobs.id, jobId));
    return;
  }
  const jobTable = typedTable(table);
  await tx.update(jobTable).set({
    status: "claimed",
    claimedAt,
    claimReceipt: receipt
  }).where(eq(jobTable.id, jobId));
}

export async function markDevelopmentJobReady(
  tx: Transaction,
  input: MarkReadyInput
): Promise<void> {
  if (!Number.isInteger(input.xpAwardUnits) || input.xpAwardUnits < 0) {
    conflict("DEVELOPMENT_JOB_XP_AWARD_INVALID");
  }
  const frozenResult = FrozenDevelopmentOutcomeSchema.safeParse(input.frozenResult);
  if (!frozenResult.success) conflict("DEVELOPMENT_JOB_FROZEN_RESULT_INVALID");

  const job = await lockJob(tx, input.table, input.jobId);
  if (!job) conflict("DEVELOPMENT_JOB_NOT_FOUND");
  assertFrozenOutcomeMatchesJob(job, frozenResult.data);
  if (job.row.status === "readyToClaim") return;
  if (job.row.status !== "scheduled" && job.row.status !== "resolving") {
    conflict("DEVELOPMENT_JOB_NOT_RESOLVABLE");
  }

  const jobTable = typedTable(input.table);
  await tx.update(jobTable).set({
    status: "readyToClaim",
    readyAt: input.readyAt,
    xpAwardUnits: input.xpAwardUnits,
    frozenResult: frozenResult.data
  }).where(eq(jobTable.id, input.jobId));
}

export async function claimDevelopmentJob(
  tx: Transaction,
  input: ClaimInput
): Promise<DevelopmentJobClaimEnvelope> {
  // The advisory key complements the row lock when callers use different request keys.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`claim:${input.jobId}`}, 0))`);
  const hint = await readJobStatusHint(tx, input.table, input.jobId);
  if (!hint) conflict("DEVELOPMENT_JOB_NOT_FOUND");
  if (hint.status !== "claimed") {
    await prelockCommanderExperience(tx, input.actorId);
  }
  const job = await lockJob(tx, input.table, input.jobId);
  if (!job) conflict("DEVELOPMENT_JOB_NOT_FOUND");
  if (await jobActorId(tx, job) !== input.actorId) conflict("DEVELOPMENT_JOB_FORBIDDEN");
  if (job.row.status === "claimed") {
    const parsed = DevelopmentJobReceiptSchema.safeParse(job.row.claimReceipt);
    if (parsed.success) return { receipt: parsed.data, appliedNow: false };
    const commander = await readCommanderSnapshotLocked(tx, input.actorId);
    const decodedV1 = decodePersistedV1Receipt(job.row.claimReceipt, commander);
    if (decodedV1) {
      await persistClaim(tx, input.table, job.row.id, decodedV1, job.row.claimedAt!);
      return { receipt: decodedV1, appliedNow: false };
    }
    if (!isMigratedLegacyClaimWithoutReceipt(job)) {
      conflict("DEVELOPMENT_JOB_RECEIPT_INVALID");
    }
    const claimedAt = job.row.claimedAt;
    if (!(claimedAt instanceof Date)) conflict("DEVELOPMENT_JOB_RECEIPT_INVALID");
    const legacyReceipt = DevelopmentJobReceiptSchema.parse({
      jobId: job.row.id,
      status: "claimed",
      claimedAt: claimedAt.toISOString(),
      xpAwardUnits: job.row.xpAwardUnits,
      displayXpAward: job.row.xpAwardUnits,
      commander
    });
    await persistClaim(tx, input.table, job.row.id, legacyReceipt, claimedAt);
    return { receipt: legacyReceipt, appliedNow: false };
  }
  if (job.row.status !== "readyToClaim") conflict("JOB_NOT_READY_TO_CLAIM");

  const frozen = parseFrozen(job.row.frozenResult);
  assertFrozenOutcomeMatchesJob(job, frozen);
  const metadata = awardInput(job, input.actorId, input.claimedAt);
  const award = metadata.baseXp === 0
    ? { displayXpAward: 0, commander: await readCommanderSnapshotLocked(tx, input.actorId) }
    : await awardCommanderExperience(tx, metadata);
  await input.apply(tx, frozen, input.claimedAt);
  const receipt = DevelopmentJobReceiptSchema.parse({
    jobId: job.row.id,
    status: "claimed",
    claimedAt: input.claimedAt.toISOString(),
    xpAwardUnits: award.displayXpAward,
    displayXpAward: award.displayXpAward,
    commander: award.commander
  });
  await persistClaim(tx, input.table, job.row.id, receipt, input.claimedAt);
  return DevelopmentJobClaimEnvelopeSchema.parse({ receipt, appliedNow: true });
}

export async function invalidatePlanetDevelopmentJobs(
  tx: Transaction,
  input: InvalidatePlanetDevelopmentJobsInput
): Promise<void> {
  const [structureRows, functionRows] = await Promise.all([
    tx.select({ id: structureJobs.id }).from(structureJobs).where(and(
      eq(structureJobs.planetId, input.planetId),
      inArray(structureJobs.status, [...ACTIVE_DEVELOPMENT_JOB_STATUSES])
    )).for("update"),
    tx.select().from(structureFunctionJobs).where(and(
      eq(structureFunctionJobs.planetId, input.planetId),
      inArray(structureFunctionJobs.status, [...ACTIVE_DEVELOPMENT_JOB_STATUSES])
    )).for("update")
  ]);
  const structureIds = structureRows.map((job) => job.id);
  const detachableScanRows = functionRows.flatMap((job) => {
    const source = detachableReadyScanSource(job);
    return source ? [{ job, source }] : [];
  });
  const detachedIds = new Set(detachableScanRows.map(({ job }) => job.id));
  const functionIds = functionRows.filter((job) => !detachedIds.has(job.id)).map((job) => job.id);

  for (const { job, source } of detachableScanRows) {
    await tx.update(structureFunctionJobs).set({
      planetId: null,
      structureId: null,
      sourcePlanetId: source.sourcePlanetId,
      sourceStructureId: source.sourceStructureId,
      detachedAt: input.invalidatedAt
    }).where(eq(structureFunctionJobs.id, job.id));
  }

  if (structureIds.length > 0 && functionIds.length > 0) {
    await tx.select({ id: dueJobs.id }).from(dueJobs).where(and(
      eq(dueJobs.status, "scheduled"),
      sql`(${and(eq(dueJobs.kind, "structure"), inArray(dueJobs.entityId, structureIds))}
        or ${and(eq(dueJobs.kind, "structure_function"), inArray(dueJobs.entityId, functionIds))})`
    )).for("update");
  } else if (structureIds.length > 0) {
    await tx.select({ id: dueJobs.id }).from(dueJobs).where(and(
      eq(dueJobs.status, "scheduled"),
      eq(dueJobs.kind, "structure"),
      inArray(dueJobs.entityId, structureIds)
    )).for("update");
  } else if (functionIds.length > 0) {
    await tx.select({ id: dueJobs.id }).from(dueJobs).where(and(
      eq(dueJobs.status, "scheduled"),
      eq(dueJobs.kind, "structure_function"),
      inArray(dueJobs.entityId, functionIds)
    )).for("update");
  }
  if (structureIds.length > 0) {
    await tx.update(structureJobs).set({
      status: "invalidated",
      invalidReason: input.invalidReason
    }).where(inArray(structureJobs.id, structureIds));
  }
  if (functionIds.length > 0) {
    await tx.update(structureFunctionJobs).set({
      status: "invalidated",
      terminalAt: input.invalidatedAt,
      invalidReason: input.invalidReason
    }).where(inArray(structureFunctionJobs.id, functionIds));
  }
  if (structureIds.length > 0 && functionIds.length > 0) {
    await tx.update(dueJobs).set({ status: "resolved", leaseUntil: null }).where(sql`(
      (${eq(dueJobs.kind, "structure")} and ${inArray(dueJobs.entityId, structureIds)})
      or (${eq(dueJobs.kind, "structure_function")} and ${inArray(dueJobs.entityId, functionIds)})
    )`);
  } else if (structureIds.length > 0) {
    await tx.update(dueJobs).set({ status: "resolved", leaseUntil: null }).where(and(
      eq(dueJobs.kind, "structure"),
      inArray(dueJobs.entityId, structureIds)
    ));
  } else if (functionIds.length > 0) {
    await tx.update(dueJobs).set({ status: "resolved", leaseUntil: null }).where(and(
      eq(dueJobs.kind, "structure_function"),
      inArray(dueJobs.entityId, functionIds)
    ));
  }
}

export async function readPlayerReadyScanJobs(
  database: Database,
  actorId: string
): Promise<DetachedReadyScanJobsResponse> {
  const rows = await database.orm.select().from(structureFunctionJobs).where(and(
    eq(structureFunctionJobs.actorId, actorId),
    inArray(structureFunctionJobs.status, ["readyToClaim", "claimed"]),
    inArray(structureFunctionJobs.kind, [...OCCUPATION_PRESERVED_FUNCTION_KINDS]),
    isNull(structureFunctionJobs.planetId),
    isNull(structureFunctionJobs.structureId),
    isNotNull(structureFunctionJobs.sourcePlanetId),
    isNotNull(structureFunctionJobs.sourceStructureId),
    isNotNull(structureFunctionJobs.detachedAt)
  )).orderBy(asc(structureFunctionJobs.readyAt), asc(structureFunctionJobs.id)).limit(20);

  return DetachedReadyScanJobsResponseSchema.parse({
    jobs: rows.map((row) => {
      const source = row.sourcePlanetId && row.sourceStructureId
        ? { sourcePlanetId: row.sourcePlanetId, sourceStructureId: row.sourceStructureId }
        : null;
      const frozen = FrozenDevelopmentOutcomeSchema.safeParse(row.frozenResult);
      if (!source || !row.readyAt || !row.detachedAt
        || !frozen.success || frozen.data.kind !== "scanDiscovery"
        || frozen.data.value.scanningArrayId !== source.sourceStructureId
        || frozen.data.value.sourceStructureLevel !== row.sourceStructureLevel) {
        conflict("DEVELOPMENT_JOB_FROZEN_RESULT_INVALID");
      }
      return {
        id: row.id,
        ...source,
        scanType: frozen.data.value.scanType,
        readyAt: row.readyAt.toISOString(),
        detachedAt: row.detachedAt.toISOString(),
        xpAwardUnits: row.xpAwardUnits,
        status: row.status,
        claimReceipt: row.claimReceipt
      };
    })
  });
}

function detachedScanClaimFingerprint(jobId: string): string {
  return createHash("sha256").update(JSON.stringify(["claim-detached-scan", jobId])).digest("hex");
}

export async function claimDetachedReadyScanJob(
  database: Database,
  input: {
    actorId: string;
    jobId: string;
    claimedAt: Date;
    idempotencyKey: string;
  }
): Promise<DevelopmentJobClaimEnvelope> {
  return database.orm.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${input.idempotencyKey}, 0))`);
    const requestFingerprint = detachedScanClaimFingerprint(input.jobId);
    const [processed] = await tx.select().from(processedCommands)
      .where(eq(processedCommands.idempotencyKey, input.idempotencyKey));
    if (processed) {
      const parsed = DevelopmentJobClaimEnvelopeSchema.safeParse(processed.response.result);
      if (processed.actorId !== input.actorId
        || processed.responseVersion !== "detached-scan-claim-1"
        || processed.response.requestFingerprint !== requestFingerprint
        || !parsed.success || parsed.data.receipt.jobId !== input.jobId) conflict("IDEMPOTENCY_CONFLICT");
      return { ...parsed.data, appliedNow: false };
    }

    const [hint] = await tx.select().from(structureFunctionJobs)
      .where(eq(structureFunctionJobs.id, input.jobId));
    if (!hint) conflict("DEVELOPMENT_JOB_NOT_FOUND");
    if (hint.planetId !== null || hint.structureId !== null
      || !hint.sourcePlanetId || !hint.sourceStructureId || !hint.detachedAt
      || !hint.sourceStructureLevel
      || (hint.kind !== "quickScan" && hint.kind !== "deepScan")) {
      conflict("DEVELOPMENT_JOB_NOT_DETACHED_SCAN");
    }

    const receipt = await claimDevelopmentJob(tx, {
      table: structureFunctionJobs,
      jobId: input.jobId,
      actorId: input.actorId,
      claimedAt: input.claimedAt,
      apply: async (claimTx, frozen) => {
        if (frozen.kind !== "scanDiscovery"
          || frozen.value.scanningArrayId !== hint.sourceStructureId
          || frozen.value.sourceStructureLevel !== hint.sourceStructureLevel) {
          conflict("DEVELOPMENT_JOB_FROZEN_RESULT_MISMATCH");
        }
        const generated = generateScanMission({
          scanType: frozen.value.scanType,
          seed: frozen.value.seed,
          scanLevel: frozen.value.sourceStructureLevel
        });
        const missionId = randomUUID();
        await claimTx.insert(scanMissions).values({
          id: missionId,
          planetId: hint.sourcePlanetId,
          actorId: input.actorId,
          scanningArrayId: null,
          scanType: frozen.value.scanType,
          missionType: generated.kind,
          status: "discovered",
          fleetId: null,
          reward: generated.reward,
          catalog: generated.catalog,
          discoveredAt: input.claimedAt,
          completesAt: null,
          reservationStatus: "released",
          ruleVersion: hint.ruleVersion
        });
        await createDiscoveredMissionReport(claimTx, {
          missionId,
          actorId: input.actorId,
          ruleVersion: hint.ruleVersion,
          discoveredAt: input.claimedAt,
          catalog: generated.catalog
        });
        await appendScanMissionChangedEvent(claimTx, missionId, input.claimedAt);
      }
    });
    await tx.insert(processedCommands).values({
      idempotencyKey: input.idempotencyKey,
      actorId: input.actorId,
      responseVersion: "detached-scan-claim-1",
      response: { requestFingerprint, result: receipt }
    });
    return receipt;
  });
}
