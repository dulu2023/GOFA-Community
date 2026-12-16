import { createGameEventId } from "./game-events.js";
import { createHash } from "node:crypto";
import { isOriginalProductionItem } from "@gofa/content/structure-function-rules";
import type {
  BlueprintType,
  DevelopmentJobClaimEnvelope,
  MothershipPrivateSnapshot
} from "@gofa/contracts";
import { DevelopmentJobClaimEnvelopeSchema } from "@gofa/contracts";
import {
  applyCommanderMultiplier,
  mothershipBlueprintMinimumLevel,
  mothershipBlueprintQueueCount,
  quoteCreditAcceleration,
  quoteMothershipBlueprintResearch
} from "@gofa/domain";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { Database } from "./db.js";
import type { DatabaseTransaction } from "./fleet-travel.js";
import { ACTIVE_DEVELOPMENT_JOB_STATUSES } from "./development-job-lifecycle.js";
import {
  claimDevelopmentJob,
  DevelopmentJobClaimError
} from "./development-job-claims.js";
import { freezeDevelopmentXp } from "./development-xp-catalog.js";
import { prelockCommanderExperience } from "./commander-experience.js";
import { readCommanderSkillModifiers } from "./commander-skill-modifiers.js";
import { appendGameEvent, toGameEventEnvelope } from "./game-events.js";
import {
  MothershipCommandError,
  readMothershipSnapshotInTransaction
} from "./mothership-commands.js";
import {
  dueJobs,
  mothershipBlueprintJobs,
  motherships,
  playerBlueprintItems,
  playerBlueprints,
  players,
  processedCommands
} from "./schema.js";

type BlueprintInput = {
  actorId: string;
  expectedVersion: number;
  idempotencyKey: string;
};

type CommandResult<T extends Record<string, unknown>> = T & {
  replayed: boolean;
  snapshot: MothershipPrivateSnapshot;
};

const MINIMUM_MOTHERSHIP_JOB_DURATION_MS = 1_000;

async function engineeringDurationMultiplierPpm(
  tx: DatabaseTransaction,
  actorId: string
): Promise<number> {
  const [actor] = await tx.select({ seasonId: players.commanderSeasonId })
    .from(players)
    .where(eq(players.id, actorId));
  if (!actor) throw new Error(`Mothership blueprint actor is missing: ${actorId}`);
  if (!actor.seasonId) throw new Error(`Mothership blueprint actor season is missing: ${actorId}`);
  return (await readCommanderSkillModifiers(tx, actorId, actor.seasonId))
    .engineeringDurationMultiplierPpm;
}

function fail(
  code: ConstructorParameters<typeof MothershipCommandError>[1],
  message: string,
  statusCode = 409,
  retryable = false
): never {
  throw new MothershipCommandError(statusCode, code, message, retryable);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function claimFingerprint(jobId: string): string {
  return createHash("sha256").update(JSON.stringify(["claim-mothership-blueprint", jobId])).digest("hex");
}

function claimConflict(code: string): never {
  throw new DevelopmentJobClaimError(code);
}

function parseClaimReceipt(response: Record<string, unknown>, jobId: string): DevelopmentJobClaimEnvelope {
  const parsed = DevelopmentJobClaimEnvelopeSchema.safeParse(response.result);
  if (response.requestFingerprint !== claimFingerprint(jobId)
    || !parsed.success || parsed.data.receipt.jobId !== jobId) claimConflict("IDEMPOTENCY_CONFLICT");
  return { ...parsed.data, appliedNow: false };
}

async function lockCommand(
  tx: DatabaseTransaction,
  input: BlueprintInput,
  responseVersion: string,
  requestFingerprint: string
): Promise<Record<string, unknown> | null> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${input.idempotencyKey}, 0))`);
  const [processed] = await tx.select().from(processedCommands)
    .where(eq(processedCommands.idempotencyKey, input.idempotencyKey));
  if (!processed) return null;
  if (processed.actorId !== input.actorId
    || processed.responseVersion !== responseVersion
    || processed.response.requestFingerprint !== requestFingerprint
    || !isRecord(processed.response.result)) {
    fail("IDEMPOTENCY_CONFLICT", "Idempotency key is already in use");
  }
  return processed.response.result;
}

async function lockMothership(tx: DatabaseTransaction, input: BlueprintInput) {
  const [mothership] = await tx.select().from(motherships)
    .where(eq(motherships.ownerId, input.actorId)).for("update");
  if (!mothership) fail("MOTHERSHIP_NOT_ANCHORED", "Mothership not found", 404);
  if (mothership.stateVersion !== input.expectedVersion) {
    fail("MOTHERSHIP_STALE_VERSION", "Mothership state version is stale", 409, true);
  }
  return mothership;
}

async function publishMothershipChange(tx: DatabaseTransaction, ownerId: string): Promise<void> {
  await appendGameEvent(tx, toGameEventEnvelope({
    id: createGameEventId(),
    type: "mothership.changed",
    entityId: ownerId,
    eventVersion: "mothership-changed-1",
    payload: { ownerId }
  }));
}

async function storeProcessed(
  tx: DatabaseTransaction,
  input: BlueprintInput,
  responseVersion: string,
  requestFingerprint: string,
  result: Record<string, unknown>
): Promise<void> {
  await tx.insert(processedCommands).values({
    idempotencyKey: input.idempotencyKey,
    actorId: input.actorId,
    responseVersion,
    response: { requestFingerprint, result }
  });
}

export async function startMothershipBlueprintResearch(
  database: Database,
  input: BlueprintInput & { blueprintType: BlueprintType; submittedAt: Date }
): Promise<CommandResult<{ jobId: string }>> {
  const responseVersion = "mothership-blueprint-start-1";
  const requestFingerprint = `start:${input.blueprintType}`;
  return database.orm.transaction(async (tx) => {
    const replay = await lockCommand(tx, input, responseVersion, requestFingerprint);
    if (replay) return {
      jobId: String(replay.jobId),
      replayed: true,
      snapshot: replay.snapshot as MothershipPrivateSnapshot
    };

    await lockMothership(tx, input);
    fail("MOTHERSHIP_BLUEPRINT_RESEARCH_DISABLED", "蓝图研究已移至星球实验室，请在对应等级的实验室使用图纸");
  });
}

export async function claimMothershipBlueprint(
  database: Database,
  input: {
    actorId: string;
    jobId: string;
    claimedAt: Date;
    idempotencyKey: string;
  }
): Promise<DevelopmentJobClaimEnvelope> {
  const responseVersion = "mothership-blueprint-claim-1";
  return database.orm.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${input.idempotencyKey}, 0))`);
    const [processed] = await tx.select().from(processedCommands)
      .where(eq(processedCommands.idempotencyKey, input.idempotencyKey));
    if (processed) {
      if (processed.actorId !== input.actorId || processed.responseVersion !== responseVersion) {
        claimConflict("IDEMPOTENCY_CONFLICT");
      }
      return parseClaimReceipt(processed.response, input.jobId);
    }

    const [hint] = await tx.select().from(mothershipBlueprintJobs)
      .where(eq(mothershipBlueprintJobs.id, input.jobId));
    if (!hint) claimConflict("DEVELOPMENT_JOB_NOT_FOUND");
    if (hint.status === "claimed") {
      const receipt = await claimDevelopmentJob(tx, {
        table: mothershipBlueprintJobs,
        jobId: input.jobId,
        actorId: input.actorId,
        claimedAt: input.claimedAt,
        apply: async () => undefined
      });
      await tx.insert(processedCommands).values({
        idempotencyKey: input.idempotencyKey,
        actorId: input.actorId,
        responseVersion,
        response: { requestFingerprint: claimFingerprint(input.jobId), result: receipt }
      });
      return receipt;
    }
    if (hint.status !== "claimed") await prelockCommanderExperience(tx, input.actorId);
    const [mothership] = await tx.select().from(motherships)
      .where(eq(motherships.ownerId, hint.ownerId)).for("update");
    if (!mothership) claimConflict("DEVELOPMENT_JOB_NOT_FOUND");

    const receipt = await claimDevelopmentJob(tx, {
      table: mothershipBlueprintJobs,
      jobId: input.jobId,
      actorId: input.actorId,
      claimedAt: input.claimedAt,
      apply: async (claimTx, frozen, claimedAt) => {
        if (frozen.kind !== "mothership" || frozen.value.moduleType !== null
          || frozen.value.blueprintType === null || frozen.value.targetLevel !== null) {
          claimConflict("DEVELOPMENT_JOB_FROZEN_RESULT_INVALID");
        }
        const [existing] = await claimTx.select().from(playerBlueprints).where(and(
          eq(playerBlueprints.playerId, input.actorId),
          eq(playerBlueprints.type, frozen.value.blueprintType)
        )).for("update");
        if (existing) claimConflict("MOTHERSHIP_BLUEPRINT_TARGET_CHANGED");
        await claimTx.insert(playerBlueprints).values({
          playerId: input.actorId,
          type: frozen.value.blueprintType,
          acquiredAt: claimedAt,
          ruleVersion: hint.ruleVersion
        });
        await claimTx.update(motherships).set({
          stateVersion: sql`${motherships.stateVersion} + 1`
        }).where(eq(motherships.ownerId, input.actorId));
        await publishMothershipChange(claimTx, input.actorId);
      }
    });
    await tx.insert(processedCommands).values({
      idempotencyKey: input.idempotencyKey,
      actorId: input.actorId,
      responseVersion,
      response: { requestFingerprint: claimFingerprint(input.jobId), result: receipt }
    });
    return receipt;
  });
}

export async function cancelMothershipBlueprintResearch(
  database: Database,
  input: BlueprintInput & { jobId: string; cancelledAt: Date }
): Promise<CommandResult<{ jobId: string }>> {
  const responseVersion = "mothership-blueprint-cancel-1";
  const requestFingerprint = `cancel:${input.jobId}`;
  return database.orm.transaction(async (tx) => {
    const replay = await lockCommand(tx, input, responseVersion, requestFingerprint);
    if (replay) return {
      jobId: String(replay.jobId),
      replayed: true,
      snapshot: replay.snapshot as MothershipPrivateSnapshot
    };
    await lockMothership(tx, input);
    const [job] = await tx.select().from(mothershipBlueprintJobs).where(and(
      eq(mothershipBlueprintJobs.id, input.jobId),
      eq(mothershipBlueprintJobs.ownerId, input.actorId)
    )).for("update");
    if (!job) fail("MOTHERSHIP_BLUEPRINT_NOT_FOUND", "Blueprint research job not found", 404);
    if (job.status !== "scheduled") {
      fail("MOTHERSHIP_BLUEPRINT_NOT_CANCELLABLE", "Blueprint research cannot be cancelled");
    }
    const [dueJob] = await tx.select().from(dueJobs).where(and(
      eq(dueJobs.kind, "mothership_blueprint"),
      eq(dueJobs.entityId, job.id)
    )).for("update");
    if (!dueJob || dueJob.status !== "scheduled" || dueJob.leaseUntil !== null) {
      fail("MOTHERSHIP_BLUEPRINT_NOT_CANCELLABLE", "Blueprint research cannot be cancelled");
    }
    await tx.update(mothershipBlueprintJobs).set({
      status: "cancelled",
      terminalAt: input.cancelledAt
    }).where(eq(mothershipBlueprintJobs.id, job.id));
    await tx.update(dueJobs).set({ status: "resolved", leaseUntil: null })
      .where(eq(dueJobs.id, dueJob.id));
    const [updated] = await tx.update(motherships).set({
      stateVersion: sql`${motherships.stateVersion} + 1`
    }).where(eq(motherships.ownerId, input.actorId)).returning();
    if (!updated) throw new Error("Mothership disappeared during blueprint cancellation");
    await publishMothershipChange(tx, input.actorId);
    const snapshot = await readMothershipSnapshotInTransaction(tx, updated, input.cancelledAt);
    const result = { jobId: job.id, snapshot };
    await storeProcessed(tx, input, responseVersion, requestFingerprint, result);
    return { ...result, replayed: false };
  });
}

export async function accelerateMothershipBlueprintResearch(
  database: Database,
  input: BlueprintInput & { jobId: string; acceleratedAt: Date }
): Promise<CommandResult<{
  jobId: string;
  creditsSpent: number;
  creditsRemaining: number;
}>> {
  const responseVersion = "mothership-blueprint-accelerate-1";
  const requestFingerprint = `accelerate:${input.jobId}`;
  return database.orm.transaction(async (tx) => {
    const replay = await lockCommand(tx, input, responseVersion, requestFingerprint);
    if (replay) return {
      jobId: String(replay.jobId),
      creditsSpent: Number(replay.creditsSpent),
      creditsRemaining: Number(replay.creditsRemaining),
      replayed: true,
      snapshot: replay.snapshot as MothershipPrivateSnapshot
    };
    await lockMothership(tx, input);
    const [job] = await tx.select().from(mothershipBlueprintJobs).where(and(
      eq(mothershipBlueprintJobs.id, input.jobId),
      eq(mothershipBlueprintJobs.ownerId, input.actorId)
    )).for("update");
    if (!job) fail("MOTHERSHIP_BLUEPRINT_NOT_FOUND", "Blueprint research job not found", 404);
    if (job.status !== "scheduled") {
      fail("MOTHERSHIP_BLUEPRINT_NOT_ACCELERATABLE", "Blueprint research cannot be accelerated");
    }
    const [dueJob] = await tx.select().from(dueJobs).where(and(
      eq(dueJobs.kind, "mothership_blueprint"),
      eq(dueJobs.entityId, job.id)
    )).for("update");
    const remainingMs = job.completesAt.getTime() - input.acceleratedAt.getTime();
    if (!dueJob || dueJob.status !== "scheduled" || dueJob.leaseUntil !== null || remainingMs <= 0) {
      fail("MOTHERSHIP_BLUEPRINT_NOT_ACCELERATABLE", "Blueprint research cannot be accelerated");
    }
    const [player] = await tx.select().from(players)
      .where(eq(players.id, input.actorId)).for("update");
    if (!player) fail("MOTHERSHIP_BLUEPRINT_NOT_FOUND", "Blueprint researcher not found", 404);
    const creditsSpent = quoteCreditAcceleration(remainingMs);
    if (player.credits < creditsSpent) fail("INSUFFICIENT_CREDITS", "Credits are insufficient");
    await tx.update(players).set({ credits: player.credits - creditsSpent })
      .where(eq(players.id, player.id));
    await tx.update(mothershipBlueprintJobs).set({ completesAt: input.acceleratedAt })
      .where(eq(mothershipBlueprintJobs.id, job.id));
    await tx.update(dueJobs).set({ dueAt: input.acceleratedAt, status: "scheduled", leaseUntil: null, retryAfter: null, attempts: 0 })
      .where(eq(dueJobs.id, dueJob.id));
    const [updated] = await tx.update(motherships).set({
      stateVersion: sql`${motherships.stateVersion} + 1`
    }).where(eq(motherships.ownerId, input.actorId)).returning();
    if (!updated) throw new Error("Mothership disappeared during blueprint acceleration");
    await publishMothershipChange(tx, input.actorId);
    const snapshot = await readMothershipSnapshotInTransaction(tx, updated, input.acceleratedAt);
    const result = {
      jobId: job.id,
      creditsSpent,
      creditsRemaining: player.credits - creditsSpent,
      snapshot
    };
    await storeProcessed(tx, input, responseVersion, requestFingerprint, result);
    return { ...result, replayed: false };
  });
}
