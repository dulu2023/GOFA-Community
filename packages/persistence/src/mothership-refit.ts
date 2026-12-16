import { createGameEventId } from "./game-events.js";
import { createHash, randomUUID } from "node:crypto";
import {
  DevelopmentJobClaimEnvelopeSchema,
  type DevelopmentJobClaimEnvelope,
  type MothershipModuleType,
  type MothershipPrivateSnapshot
} from "@gofa/contracts";
import { applyCommanderMultiplier, quoteCreditAcceleration, quoteMothershipUpgrade } from "@gofa/domain";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { Database } from "./db.js";
import type { DatabaseTransaction } from "./fleet-travel.js";
import { appendGameEvents } from "./game-events.js";
import { ACTIVE_DEVELOPMENT_JOB_STATUSES } from "./development-job-lifecycle.js";
import {
  claimDevelopmentJob,
  DevelopmentJobClaimError
} from "./development-job-claims.js";
import { freezeDevelopmentXp } from "./development-xp-catalog.js";
import { prelockCommanderExperience } from "./commander-experience.js";
import { readCommanderSkillModifiers } from "./commander-skill-modifiers.js";
import {
  MothershipCommandError,
  readMothershipSnapshotInTransaction
} from "./mothership-commands.js";
import { accrueLockedPlanetEconomy } from "./planet-economy.js";
import {
  dueJobs,
  mothershipRefitJobs,
  motherships,
  planetEconomies,
  planets,
  playerGodstones,
  players,
  processedCommands
} from "./schema.js";

type RefitInput = {
  actorId: string;
  expectedVersion: number;
  idempotencyKey: string;
};

type CommandResult<T extends Record<string, unknown>> = T & {
  replayed: boolean;
  snapshot: MothershipPrivateSnapshot;
};

const REFUND_PPM = 7_500;
const MINIMUM_MOTHERSHIP_JOB_DURATION_MS = 1_000;

async function engineeringDurationMultiplierPpm(
  tx: DatabaseTransaction,
  actorId: string
): Promise<number> {
  const [actor] = await tx.select({ seasonId: players.commanderSeasonId })
    .from(players)
    .where(eq(players.id, actorId));
  if (!actor) throw new Error(`Mothership refit actor is missing: ${actorId}`);
  if (!actor.seasonId) throw new Error(`Mothership refit actor season is missing: ${actorId}`);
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

function fingerprint(parts: readonly string[]): string {
  return parts.join(":");
}

function claimFingerprint(jobId: string): string {
  return createHash("sha256").update(JSON.stringify(["claim-mothership-refit", jobId])).digest("hex");
}

function claimConflict(code: string): never {
  throw new DevelopmentJobClaimError(code);
}

function parseClaimReceipt(
  response: Record<string, unknown>,
  jobId: string
): DevelopmentJobClaimEnvelope {
  const parsed = DevelopmentJobClaimEnvelopeSchema.safeParse(response.result);
  if (response.requestFingerprint !== claimFingerprint(jobId)
    || !parsed.success || parsed.data.receipt.jobId !== jobId) claimConflict("IDEMPOTENCY_CONFLICT");
  return { ...parsed.data, appliedNow: false };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function lockCommand(
  tx: DatabaseTransaction,
  input: RefitInput,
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

async function lockMothership(tx: DatabaseTransaction, input: RefitInput) {
  const [mothership] = await tx.select().from(motherships)
    .where(eq(motherships.ownerId, input.actorId)).for("update");
  if (!mothership) fail("MOTHERSHIP_NOT_ANCHORED", "Mothership not found", 404);
  if (mothership.stateVersion !== input.expectedVersion) {
    fail("MOTHERSHIP_STALE_VERSION", "Mothership state version is stale", 409, true);
  }
  return mothership;
}

function currentModuleLevel(
  mothership: typeof motherships.$inferSelect,
  moduleType: MothershipModuleType
): number {
  switch (moduleType) {
    case "core": return mothership.coreLevel;
    case "harbor": return mothership.harborLevel;
    case "shield": return mothership.shieldLevel;
    case "defenseSupport": return mothership.defenseSupportLevel;
    case "blueprintResearch": return mothership.blueprintResearchLevel;
  }
}

function moduleLevelUpdate(moduleType: MothershipModuleType, targetLevel: number) {
  switch (moduleType) {
    case "core": return { coreLevel: targetLevel };
    case "harbor": return { harborLevel: targetLevel };
    case "shield": return { shieldLevel: targetLevel };
    case "defenseSupport": return { defenseSupportLevel: targetLevel };
    case "blueprintResearch": return { blueprintResearchLevel: targetLevel };
  }
}

async function writeEvents(
  tx: DatabaseTransaction,
  input: { ownerId: string; planetId?: string }
): Promise<void> {
  await appendGameEvents(tx, [
    {
      id: createGameEventId(),
      type: "mothership.changed",
      entityId: input.ownerId,
      eventVersion: "mothership-changed-1",
      payload: { ownerId: input.ownerId }
    },
    ...(input.planetId ? [{
      id: createGameEventId(),
      type: "planet.changed",
      entityId: input.planetId,
      eventVersion: "planet-changed-1",
      payload: { planetId: input.planetId }
    }] : [])
  ]);
}

async function storeProcessed(
  tx: DatabaseTransaction,
  input: RefitInput,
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

export async function startMothershipRefit(
  database: Database,
  input: RefitInput & { moduleType: MothershipModuleType; submittedAt: Date }
): Promise<CommandResult<{ jobId: string }>> {
  const responseVersion = "mothership-refit-start-1";
  const requestFingerprint = fingerprint(["start", input.moduleType]);
  return database.orm.transaction(async (tx) => {
    const replay = await lockCommand(tx, input, responseVersion, requestFingerprint);
    if (replay) return {
      jobId: String(replay.jobId),
      replayed: true,
      snapshot: replay.snapshot as MothershipPrivateSnapshot
    };

    const mothership = await lockMothership(tx, input);
    if (input.moduleType === "blueprintResearch") {
      fail("MOTHERSHIP_BLUEPRINT_RESEARCH_DISABLED", "蓝图研究已移至星球实验室，母舰研究模块已停用");
    }
    const activeJobs = await tx.select().from(mothershipRefitJobs).where(and(
      eq(mothershipRefitJobs.ownerId, input.actorId),
      inArray(mothershipRefitJobs.status, [...ACTIVE_DEVELOPMENT_JOB_STATUSES])
    )).orderBy(asc(mothershipRefitJobs.id)).for("update");
    if (activeJobs.length > 0) fail("MOTHERSHIP_REFIT_BUSY", "Mothership refit queue is occupied", 409, true);
    if (mothership.state !== "anchored" || !mothership.anchoragePlanetId) {
      fail("MOTHERSHIP_NOT_ANCHORED", "Mothership must be anchored to start a refit");
    }
    const [planet] = await tx.select().from(planets)
      .where(eq(planets.id, mothership.anchoragePlanetId)).for("update");
    if (!planet || planet.ownerId !== input.actorId) {
      fail("MOTHERSHIP_SOURCE_NOT_OWNED", "Mothership anchorage is no longer owned");
    }
    const economy = await accrueLockedPlanetEconomy(tx, planet.id, input.submittedAt);
    const currentLevel = currentModuleLevel(mothership, input.moduleType);
    if (currentLevel >= 20) fail("MOTHERSHIP_MODULE_MAX_LEVEL", "Mothership module is at maximum level");
    if (input.moduleType !== "core" && currentLevel >= mothership.coreLevel) {
      fail("MOTHERSHIP_MODULE_EXCEEDS_CORE", "Mothership module cannot exceed core level");
    }
    const quote = quoteMothershipUpgrade({
      moduleType: input.moduleType,
      currentLevel,
      coreLevel: mothership.coreLevel
    });
    if (economy.inventoryMetal < quote.cost.metal
      || economy.inventoryGas < quote.cost.gas
      || economy.inventoryCrystal < quote.cost.crystal) {
      fail("INSUFFICIENT_RESOURCES", "Anchorage resources are insufficient");
    }
    const godstoneRows = await tx.select().from(playerGodstones)
      .where(eq(playerGodstones.playerId, input.actorId))
      .orderBy(asc(playerGodstones.type)).for("update");
    const godstones = new Map(godstoneRows.map((row) => [row.type, row]));
    for (const [type, count] of Object.entries(quote.godstones)) {
      if ((godstones.get(type)?.count ?? 0) < count) {
        fail("INSUFFICIENT_GODSTONES", "Mothership milestone godstones are insufficient");
      }
    }

    await tx.update(planetEconomies).set({
      inventoryMetal: economy.inventoryMetal - quote.cost.metal,
      inventoryGas: economy.inventoryGas - quote.cost.gas,
      inventoryCrystal: economy.inventoryCrystal - quote.cost.crystal,
      stateVersion: sql`${planetEconomies.stateVersion} + 1`
    }).where(eq(planetEconomies.planetId, planet.id));
    for (const [type, count] of Object.entries(quote.godstones)) {
      if (count === 0) continue;
      await tx.update(playerGodstones).set({ count: sql`${playerGodstones.count} - ${count}` })
        .where(and(
          eq(playerGodstones.playerId, input.actorId),
          eq(playerGodstones.type, type)
        ));
    }
    const durationMs = Math.max(
      MINIMUM_MOTHERSHIP_JOB_DURATION_MS,
      applyCommanderMultiplier(
        quote.durationMs,
        await engineeringDurationMultiplierPpm(tx, input.actorId)
      )
    );
    const completesAt = new Date(input.submittedAt.getTime() + durationMs);
    const frozenXp = freezeDevelopmentXp({
      family: "mothershipRefit", moduleType: input.moduleType, targetLevel: quote.targetLevel
    });
    const [job] = await tx.insert(mothershipRefitJobs).values({
      id: randomUUID(),
      ownerId: input.actorId,
      moduleType: input.moduleType,
      targetLevel: quote.targetLevel,
      status: "scheduled",
      paidResources: quote.cost,
      paidGodstones: quote.godstones,
      submittedAt: input.submittedAt,
      completesAt,
      xpAwardUnits: frozenXp.xpBaseXp,
      ...frozenXp,
      idempotencyKey: input.idempotencyKey,
      ruleVersion: quote.ruleVersion
    }).returning();
    if (!job) throw new Error("Mothership refit job was not created");
    await tx.insert(dueJobs).values({
      id: randomUUID(),
      kind: "mothership_refit",
      entityId: job.id,
      dueAt: completesAt,
      status: "scheduled"
    });
    const [updated] = await tx.update(motherships).set({
      stateVersion: sql`${motherships.stateVersion} + 1`
    }).where(eq(motherships.ownerId, input.actorId)).returning();
    if (!updated) throw new Error("Mothership disappeared during refit start");
    await writeEvents(tx, { ownerId: input.actorId, planetId: planet.id });
    const snapshot = await readMothershipSnapshotInTransaction(tx, updated, input.submittedAt);
    const result = { jobId: job.id, snapshot };
    await storeProcessed(tx, input, responseVersion, requestFingerprint, result);
    return { ...result, replayed: false };
  });
}

export async function claimMothershipRefit(
  database: Database,
  input: {
    actorId: string;
    jobId: string;
    claimedAt: Date;
    idempotencyKey: string;
  }
): Promise<DevelopmentJobClaimEnvelope> {
  const responseVersion = "mothership-refit-claim-1";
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

    const [hint] = await tx.select().from(mothershipRefitJobs)
      .where(eq(mothershipRefitJobs.id, input.jobId));
    if (!hint) claimConflict("DEVELOPMENT_JOB_NOT_FOUND");
    if (hint.status === "claimed") {
      const receipt = await claimDevelopmentJob(tx, {
        table: mothershipRefitJobs,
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
      table: mothershipRefitJobs,
      jobId: input.jobId,
      actorId: input.actorId,
      claimedAt: input.claimedAt,
      apply: async (claimTx, frozen) => {
        if (frozen.kind !== "mothership" || frozen.value.moduleType === null
          || frozen.value.blueprintType !== null || frozen.value.targetLevel === null) {
          claimConflict("DEVELOPMENT_JOB_FROZEN_RESULT_INVALID");
        }
        const update = moduleLevelUpdate(frozen.value.moduleType, frozen.value.targetLevel);
        if (!update
          || currentModuleLevel(mothership, frozen.value.moduleType) !== frozen.value.targetLevel - 1) {
          claimConflict("MOTHERSHIP_REFIT_TARGET_CHANGED");
        }
        await claimTx.update(motherships).set({
          ...update,
          stateVersion: sql`${motherships.stateVersion} + 1`
        }).where(eq(motherships.ownerId, input.actorId));
        await writeEvents(claimTx, { ownerId: input.actorId });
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

export async function cancelMothershipRefit(
  database: Database,
  input: RefitInput & { jobId: string; cancelledAt: Date }
): Promise<CommandResult<{
  jobId: string;
  refunded: { metal: number; gas: number; crystal: number };
}>> {
  const responseVersion = "mothership-refit-cancel-1";
  const requestFingerprint = fingerprint(["cancel", input.jobId]);
  return database.orm.transaction(async (tx) => {
    const replay = await lockCommand(tx, input, responseVersion, requestFingerprint);
    if (replay) return {
      jobId: String(replay.jobId),
      refunded: replay.refunded as { metal: number; gas: number; crystal: number },
      replayed: true,
      snapshot: replay.snapshot as MothershipPrivateSnapshot
    };
    const mothership = await lockMothership(tx, input);
    const [job] = await tx.select().from(mothershipRefitJobs).where(and(
      eq(mothershipRefitJobs.id, input.jobId),
      eq(mothershipRefitJobs.ownerId, input.actorId)
    )).for("update");
    if (!job) fail("MOTHERSHIP_REFIT_NOT_FOUND", "Mothership refit job not found", 404);
    if (job.status !== "scheduled") {
      fail("MOTHERSHIP_REFIT_NOT_CANCELLABLE", "Mothership refit cannot be cancelled");
    }
    if (mothership.state !== "anchored" || !mothership.anchoragePlanetId) {
      fail("MOTHERSHIP_NOT_ANCHORED", "Mothership must be anchored to refund a refit");
    }
    const [planet] = await tx.select().from(planets)
      .where(eq(planets.id, mothership.anchoragePlanetId)).for("update");
    if (!planet || planet.ownerId !== input.actorId) {
      fail("MOTHERSHIP_SOURCE_NOT_OWNED", "Mothership anchorage is no longer owned");
    }
    const economy = await accrueLockedPlanetEconomy(tx, planet.id, input.cancelledAt);
    const refund = (value: number) => Math.floor(value * REFUND_PPM / 10_000);
    const refunded = {
      metal: Math.min(refund(job.paidResources.metal), Math.max(0, economy.capacityMetal - economy.inventoryMetal)),
      gas: Math.min(refund(job.paidResources.gas), Math.max(0, economy.capacityGas - economy.inventoryGas)),
      crystal: Math.min(refund(job.paidResources.crystal), Math.max(0, economy.capacityCrystal - economy.inventoryCrystal))
    };
    await tx.update(planetEconomies).set({
      inventoryMetal: economy.inventoryMetal + refunded.metal,
      inventoryGas: economy.inventoryGas + refunded.gas,
      inventoryCrystal: economy.inventoryCrystal + refunded.crystal,
      stateVersion: sql`${planetEconomies.stateVersion} + 1`
    }).where(eq(planetEconomies.planetId, planet.id));
    await tx.update(mothershipRefitJobs).set({
      status: "cancelled",
      terminalAt: input.cancelledAt
    }).where(eq(mothershipRefitJobs.id, job.id));
    await tx.update(dueJobs).set({ status: "resolved", leaseUntil: null })
      .where(and(eq(dueJobs.kind, "mothership_refit"), eq(dueJobs.entityId, job.id)));
    const [updated] = await tx.update(motherships).set({
      stateVersion: sql`${motherships.stateVersion} + 1`
    }).where(eq(motherships.ownerId, input.actorId)).returning();
    if (!updated) throw new Error("Mothership disappeared during refit cancellation");
    await writeEvents(tx, { ownerId: input.actorId, planetId: planet.id });
    const snapshot = await readMothershipSnapshotInTransaction(tx, updated, input.cancelledAt);
    const result = { jobId: job.id, refunded, snapshot };
    await storeProcessed(tx, input, responseVersion, requestFingerprint, result);
    return { ...result, replayed: false };
  });
}

export async function accelerateMothershipRefit(
  database: Database,
  input: RefitInput & { jobId: string; acceleratedAt: Date }
): Promise<CommandResult<{
  jobId: string;
  creditsSpent: number;
  creditsRemaining: number;
}>> {
  const responseVersion = "mothership-refit-accelerate-1";
  const requestFingerprint = fingerprint(["accelerate", input.jobId]);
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
    const [job] = await tx.select().from(mothershipRefitJobs).where(and(
      eq(mothershipRefitJobs.id, input.jobId),
      eq(mothershipRefitJobs.ownerId, input.actorId)
    )).for("update");
    if (!job) fail("MOTHERSHIP_REFIT_NOT_FOUND", "Mothership refit job not found", 404);
    if (job.status !== "scheduled") {
      fail("MOTHERSHIP_REFIT_NOT_ACCELERATABLE", "Mothership refit cannot be accelerated");
    }
    const [dueJob] = await tx.select().from(dueJobs).where(and(
      eq(dueJobs.kind, "mothership_refit"),
      eq(dueJobs.entityId, job.id)
    )).for("update");
    const remainingMs = job.completesAt.getTime() - input.acceleratedAt.getTime();
    if (!dueJob || dueJob.status !== "scheduled" || dueJob.leaseUntil !== null || remainingMs <= 0) {
      fail("MOTHERSHIP_REFIT_NOT_ACCELERATABLE", "Mothership refit cannot be accelerated");
    }
    const [player] = await tx.select().from(players)
      .where(eq(players.id, input.actorId)).for("update");
    if (!player) fail("MOTHERSHIP_REFIT_NOT_FOUND", "Mothership owner not found", 404);
    const creditsSpent = quoteCreditAcceleration(remainingMs);
    if (player.credits < creditsSpent) fail("INSUFFICIENT_CREDITS", "Credits are insufficient");
    await tx.update(players).set({ credits: player.credits - creditsSpent })
      .where(eq(players.id, input.actorId));
    await tx.update(mothershipRefitJobs).set({ completesAt: input.acceleratedAt })
      .where(eq(mothershipRefitJobs.id, job.id));
    await tx.update(dueJobs).set({
      dueAt: input.acceleratedAt,
      status: "scheduled",
      retryAfter: null,
      attempts: 0,
      leaseUntil: null
    }).where(eq(dueJobs.id, dueJob.id));
    const [updated] = await tx.update(motherships).set({
      stateVersion: sql`${motherships.stateVersion} + 1`
    }).where(eq(motherships.ownerId, input.actorId)).returning();
    if (!updated) throw new Error("Mothership disappeared during refit acceleration");
    await writeEvents(tx, { ownerId: input.actorId });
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
