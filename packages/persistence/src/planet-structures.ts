import { createGameEventId } from "./game-events.js";
import { createHash, randomUUID } from "node:crypto";
import {
  PLANET_TYPES,
  PLAYER_SPECIES,
  RELIC_PRODUCTION_INTERVAL_MS,
  slicePlanetBaseRules,
  speciesPlanetAffinity,
  STRUCTURE_TYPES,
  type PlanetType,
  type PlayerSpecies,
  type StructureType
} from "@gofa/content/planet-base-rules";
import { slicePlanetBaseV2Rules } from "@gofa/content/planet-base-rules-v2";
import { slicePlanetBaseV3Rules } from "@gofa/content/planet-base-rules-v3";
import { slicePlanetBaseV4Rules } from "@gofa/content/planet-base-rules-v4";
import { getBuildingDefinition, getBuildingDefinitionV2, getBuildingDefinitionV5 } from "@gofa/content/entity-catalog";
import {slicePlanetBaseV5Rules} from '@gofa/content/planet-base-rules-v5';
import {manualRelicProductionEnabled} from './relic-production.js';
import {
  DevelopmentJobClaimEnvelopeSchema,
  PlanetBaseStructureJobSchema,
  PlanetBaseSnapshotSchema,
  type DevelopmentJobClaimEnvelope,
  type PlanetBaseSnapshot,
  type PlanetBaseStructureJob,
  type StructureCommandRequest
} from "@gofa/contracts";
import {
  applyCommanderMultiplier,
  commanderSkillModifiers,
  previewStructureRemovalCapacityLoss,
  quoteCreditAcceleration,
  quoteNewStructureRemovalWithRules,
  quoteNewStructureTaskWithRules,
  v1PlanetBaseQuoteRules,
  v2PlanetBaseQuoteRules,
  v3PlanetBaseQuoteRules,
  v4PlanetBaseQuoteRules,
  v5PlanetBaseQuoteRules,
  validateStructureCommand
} from "@gofa/domain";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import type { Database } from "./db.js";
import {
  accrueLockedPlanetEconomy,
  calculateStoredPlanetCapacity,
  ensurePlanetEconomy,
  initializeNewHeadquartersResources,
  refreshLockedPlanetEconomyRates,
  refreshLockedUnownedPlanetEconomyRates,
  projectPlanetEconomyAt,
  type PlanetEconomyTransaction
} from "./planet-economy.js";
import { markMothershipAnchorageLossPending } from "./mothership-recovery.js";
import { appendGameEvent, toGameEventEnvelope } from "./game-events.js";
import { prelockCommanderExperience } from "./commander-experience.js";
import {
  readCommanderSkillModifiers,
  readCommanderSkillState
} from "./commander-skill-modifiers.js";
import { claimDevelopmentJob, invalidatePlanetDevelopmentJobs, markDevelopmentJobReady } from "./development-job-claims.js";
import { freezeDevelopmentXp } from "./development-xp-catalog.js";
import {
  ACTIVE_DEVELOPMENT_JOB_STATUSES,
  readableDevelopmentJobReceipt,
  TERMINAL_DEVELOPMENT_JOB_STATUSES
} from "./development-job-lifecycle.js";
import { canMutateDevelopmentJob } from "./due-jobs.js";
import { readPlanetStructureFunctionState } from "./structure-functions.js";
import {
  dueJobs,
  motherships,
  planetEconomies,
  planetBlueprintIntegrations,
  planetGarrisons,
  planetStructures,
  planetTechnologies,
  planets,
  players,
  processedCommands,
  structureFunctionJobs,
  structureJobs
} from "./schema.js";

type StructureJobRow = typeof structureJobs.$inferSelect;
type DatabaseTransaction = PlanetEconomyTransaction;
type StructureCommandResult = {
  job: PlanetBaseStructureJob & { kind: "build" | "upgrade" };
};
type AccelerateStructureUpgradeResult = {
  jobId: string;
  creditsSpent: number;
  creditsRemaining: number;
  completesAt: string;
};
type CancelStructureBuildResult = {
  jobId: string;
  refunded: { metal: number; gas: number; crystal: number };
};
type ScheduledCommandIdentity =
  | { action: "build"; planetId: string; type: StructureType; slotIndex: number | null }
  | { action: "upgrade"; planetId: string; structureId: string };
type RemoveCommandIdentity = { action: "remove"; planetId: string; structureId: string };
type StructureCommandIdentity = ScheduledCommandIdentity | RemoveCommandIdentity;
export type PlanetBaseRuleVersion = "slice-planet-base-1" | "slice-planet-base-2" | "slice-planet-base-3" | "slice-planet-base-4" | "slice-planet-base-5";

function configuredPlanetBaseRuleVersion(): PlanetBaseRuleVersion {
  const value = process.env.PLANET_BASE_RULE_VERSION;
  if (value === undefined) return slicePlanetBaseRules.ruleVersion;
  if(value===slicePlanetBaseV5Rules.ruleVersion)return value;
  if (value === slicePlanetBaseV4Rules.ruleVersion) return value;
  if (value === slicePlanetBaseV3Rules.ruleVersion) return value;
  if (value === slicePlanetBaseV2Rules.ruleVersion) return value;
  if (value === slicePlanetBaseRules.ruleVersion) return value;
  throw new Error(`Unsupported PLANET_BASE_RULE_VERSION: ${value}`);
}

function normalizePlanetBaseRuleVersion(value: string | null | undefined): PlanetBaseRuleVersion {
  if (value === null || value === undefined) return slicePlanetBaseRules.ruleVersion;
  if(value===slicePlanetBaseV5Rules.ruleVersion)return value;
  if (value === slicePlanetBaseV4Rules.ruleVersion) return slicePlanetBaseV4Rules.ruleVersion;
  if (value === slicePlanetBaseV3Rules.ruleVersion) return slicePlanetBaseV3Rules.ruleVersion;
  if (value === slicePlanetBaseV2Rules.ruleVersion) return slicePlanetBaseV2Rules.ruleVersion;
  if (value === slicePlanetBaseRules.ruleVersion) return slicePlanetBaseRules.ruleVersion;
  throw new Error(`Unsupported PLANET_BASE_RULE_VERSION: ${value}`);
}

function quoteRulesForVersion(version: PlanetBaseRuleVersion) {
  if(version===slicePlanetBaseV5Rules.ruleVersion)return v5PlanetBaseQuoteRules;
  if (version === slicePlanetBaseV4Rules.ruleVersion) return v4PlanetBaseQuoteRules;
  if (version === slicePlanetBaseV3Rules.ruleVersion) return v3PlanetBaseQuoteRules;
  return version === slicePlanetBaseV2Rules.ruleVersion
    ? v2PlanetBaseQuoteRules
    : v1PlanetBaseQuoteRules;
}

export class PlanetStructureCommandError extends Error {
  public constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string
  ) {
    super(message);
    this.name = "PlanetStructureCommandError";
  }
}

function mapPlanet(planet: typeof planets.$inferSelect) {
  return {
    id: planet.id,
    systemId: planet.systemId,
    name: planet.name,
    ownerId: planet.ownerId,
    planetType: planet.planetType,
    speciesBonus: {
      species: planet.speciesBonusSpecies,
      value: planet.speciesBonusValue
    },
    slots: planet.slots,
    efficiency: planet.efficiency,
    abundance: {
      metal: planet.abundanceMetal,
      gas: planet.abundanceGas,
      crystal: planet.abundanceCrystal
    },
    citadelType: planet.citadelType
  };
}

function mapJob(job: StructureJobRow) {
  return {
    id: job.id,
    structureId: job.structureId,
    type: job.type as StructureType,
    kind: job.kind as "build" | "upgrade" | "remove",
    slotIndex: job.slotIndex,
    status: job.status as PlanetBaseStructureJob["status"],
    oldLevel: job.oldLevel,
    targetLevel: job.targetLevel,
    paidCost: job.paidCost,
    refund: job.refund,
    submittedAt: job.submittedAt.toISOString(),
    completesAt: job.completesAt.toISOString(),
    readyAt: job.readyAt?.toISOString() ?? null,
    claimedAt: job.claimedAt?.toISOString() ?? null,
    xpAwardUnits: job.xpAwardUnits,
    invalidReason: job.invalidReason,
    claimReceipt: readableDevelopmentJobReceipt(job.claimReceipt),
    ruleVersion: job.ruleVersion
  };
}

function toDomainStructures(rows: readonly (typeof planetStructures.$inferSelect)[]) {
  return rows.map((row) => ({
    id: row.id,
    type: row.type as StructureType,
    level: row.level,
    slotIndex: row.slotIndex
  }));
}

async function lockOwnedPlanet(
  tx: DatabaseTransaction,
  actorId: string,
  planetId: string
) {
  const [planet] = await tx.select().from(planets).where(eq(planets.id, planetId)).for("update");
  if (!planet) throw new PlanetStructureCommandError(404, "PLANET_NOT_FOUND", "Planet not found");
  if (planet.ownerId !== actorId) {
    throw new PlanetStructureCommandError(403, "PLANET_NOT_OWNED", "Planet is not owned by actor");
  }
  await ensurePlanetEconomy(tx, { planet, ownerId: actorId });
  return planet;
}

async function lockPlanetState(tx: DatabaseTransaction, planetId: string) {
  const structures = await tx.select().from(planetStructures)
    .where(eq(planetStructures.planetId, planetId))
    .orderBy(asc(planetStructures.slotIndex))
    .for("update");
  const jobs = await tx.select().from(structureJobs)
    .where(and(eq(structureJobs.planetId, planetId), inArray(structureJobs.status, ["scheduled", "resolving", "readyToClaim"])))
    .orderBy(asc(structureJobs.submittedAt))
    .for("update");
  return { structures, jobs };
}

function validationError(code: string): never {
  throw new PlanetStructureCommandError(409, code, code);
}

async function requireOtherOwnedPlanet(tx: DatabaseTransaction, actorId: string, planetId: string, lock = false) {
  const query = tx.select({ id: planets.id }).from(planets)
    .where(and(eq(planets.ownerId, actorId), sql`${planets.id} <> ${planetId}`))
    .orderBy(asc(planets.id)).limit(1);
  if (!lock) {
    if (!(await query).length) validationError("LAST_OWNED_PLANET");
    return;
  }
  // Claims already serialize on the commander's XP/player lock. Keep one
  // other planet owned until this commit; skip combat-held rows to avoid
  // reversing combat's planet lock order.
  if (!(await query.for("share", { skipLocked: true })).length) {
    const [other] = await tx.select({ id: planets.id }).from(planets)
      .where(and(eq(planets.ownerId, actorId), sql`${planets.id} <> ${planetId}`)).limit(1);
    validationError(other ? "PLANET_OWNERSHIP_BUSY" : "LAST_OWNED_PLANET");
  }
}

function structureUpgradeAccelerationFingerprint(jobId: string): string {
  return createHash("sha256").update(JSON.stringify(["accelerate-upgrade", jobId])).digest("hex");
}

function structureBuildCancellationFingerprint(jobId: string): string {
  return createHash("sha256").update(JSON.stringify(["cancel-build", jobId])).digest("hex");
}

function parseStructureUpgradeAccelerationResult(
  response: Record<string, unknown>,
  jobId: string
): AccelerateStructureUpgradeResult {
  if (response.requestFingerprint !== structureUpgradeAccelerationFingerprint(jobId)
    || !isRecord(response.result)) validationError("IDEMPOTENCY_CONFLICT");
  const result = response.result;
  if (result.jobId !== jobId
    || !Number.isInteger(result.creditsSpent) || Number(result.creditsSpent) <= 0
    || !Number.isInteger(result.creditsRemaining) || Number(result.creditsRemaining) < 0
    || typeof result.completesAt !== "string" || !Number.isFinite(Date.parse(result.completesAt))) {
    validationError("IDEMPOTENCY_CONFLICT");
  }
  return {
    jobId,
    creditsSpent: Number(result.creditsSpent),
    creditsRemaining: Number(result.creditsRemaining),
    completesAt: result.completesAt
  };
}

function firstFreeSlot(total: number, occupied: ReadonlySet<number>): number | null {
  for (let slot = 0; slot < total; slot += 1) {
    if (!occupied.has(slot)) return slot;
  }
  return null;
}

function commandResponse(job: StructureJobRow): StructureCommandResult {
  const parsed = PlanetBaseStructureJobSchema.parse(mapJob(job));
  if (parsed.kind !== "build" && parsed.kind !== "upgrade") {
    throw new Error(`Unexpected persisted structure job kind: ${parsed.kind}`);
  }
  return { job: { ...parsed, kind: parsed.kind } };
}

function commandFingerprint(identity: StructureCommandIdentity): string {
  const values = identity.action === "build"
    ? [identity.action, identity.planetId, identity.type, identity.slotIndex]
    : [identity.action, identity.planetId, identity.structureId];
  return createHash("sha256").update(JSON.stringify(values)).digest("hex");
}

function storedCommandResponse(
  identity: StructureCommandIdentity,
  result: Record<string, unknown>
): Record<string, unknown> {
  return { requestFingerprint: commandFingerprint(identity), result };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function versionedResult(
  response: Record<string, unknown>,
  identity: StructureCommandIdentity
): Record<string, unknown> {
  if (response.requestFingerprint !== commandFingerprint(identity) || !isRecord(response.result)) {
    validationError("IDEMPOTENCY_CONFLICT");
  }
  return response.result;
}

function parseScheduledResult(response: Record<string, unknown>): StructureCommandResult {
  const job = PlanetBaseStructureJobSchema.safeParse(response.job);
  if (!job.success || (job.data.kind !== "build" && job.data.kind !== "upgrade")) {
    validationError("IDEMPOTENCY_CONFLICT");
  }
  return { job: { ...job.data, kind: job.data.kind } };
}

type ScheduledRemoveStructureResult = {
  job: PlanetBaseStructureJob & { kind: "remove" };
  planetAbandoned: false;
};
type ImmediateRemoveStructureResult = { removedStructureId: string; planetAbandoned: boolean };
type RemoveStructureResult = ScheduledRemoveStructureResult | ImmediateRemoveStructureResult;

function parseImmediateRemoveResult(response: Record<string, unknown>): ImmediateRemoveStructureResult {
  if (typeof response.removedStructureId !== "string" || response.removedStructureId.length === 0) {
    validationError("IDEMPOTENCY_CONFLICT");
  }
  return {
    removedStructureId: response.removedStructureId,
    planetAbandoned: response.planetAbandoned === true
  };
}

function parseScheduledRemoveResult(response: Record<string, unknown>): ScheduledRemoveStructureResult {
  const job = PlanetBaseStructureJobSchema.safeParse(response.job);
  if (!job.success || job.data.kind !== "remove" || response.planetAbandoned !== false) {
    validationError("IDEMPOTENCY_CONFLICT");
  }
  return { job: { ...job.data, kind: "remove" }, planetAbandoned: false };
}

async function replayScheduledCommand(
  tx: DatabaseTransaction,
  actorId: string,
  idempotencyKey: string,
  identity: ScheduledCommandIdentity
): Promise<StructureCommandResult | null> {
  const [processed] = await tx.select().from(processedCommands)
    .where(eq(processedCommands.idempotencyKey, idempotencyKey));
  if (!processed) return null;
  if (processed.actorId !== actorId) validationError("IDEMPOTENCY_CONFLICT");
  const responseVersion = identity.action === "build" ? "structure-build-2" : "structure-upgrade-2";
  if (processed.responseVersion === responseVersion) {
    return parseScheduledResult(versionedResult(processed.response, identity));
  }
  if (processed.responseVersion !== "structure-command-1") {
    validationError("IDEMPOTENCY_CONFLICT");
  }
  if (identity.action === "build") {
    // Legacy build rows do not reveal whether the client selected or omitted the slot.
    validationError("IDEMPOTENCY_CONFLICT");
  }

  const [legacyJob] = await tx.select().from(structureJobs)
    .where(eq(structureJobs.idempotencyKey, idempotencyKey));
  const matchesLegacy = legacyJob?.kind === "upgrade"
    && legacyJob.planetId === identity.planetId
    && legacyJob.structureId === identity.structureId;
  if (!matchesLegacy) validationError("IDEMPOTENCY_CONFLICT");
  return parseScheduledResult(processed.response);
}

async function replayRemoveCommand(
  tx: DatabaseTransaction,
  actorId: string,
  idempotencyKey: string,
  identity: RemoveCommandIdentity
): Promise<RemoveStructureResult | null> {
  const [processed] = await tx.select().from(processedCommands)
    .where(eq(processedCommands.idempotencyKey, idempotencyKey));
  if (!processed) return null;
  if (processed.actorId !== actorId) validationError("IDEMPOTENCY_CONFLICT");
  if (processed.responseVersion === "structure-remove-3") {
    return parseScheduledRemoveResult(versionedResult(processed.response, identity));
  }
  if (processed.responseVersion === "structure-remove-2") {
    return parseImmediateRemoveResult(versionedResult(processed.response, identity));
  }
  if (processed.responseVersion !== "structure-remove-1") {
    validationError("IDEMPOTENCY_CONFLICT");
  }
  // Legacy remove rows do not persist the planet, so their full identity cannot be proven.
  validationError("IDEMPOTENCY_CONFLICT");
}

async function deductCost(
  tx: DatabaseTransaction,
  planetId: string,
  cost: { metal: number; gas: number; crystal: number }
) {
  const [economy] = await tx.select().from(planetEconomies)
    .where(eq(planetEconomies.planetId, planetId))
    .for("update");
  if (!economy) throw new Error(`Planet economy is missing: ${planetId}`);
  if (economy.inventoryMetal < cost.metal
    || economy.inventoryGas < cost.gas
    || economy.inventoryCrystal < cost.crystal) {
    validationError("INSUFFICIENT_RESOURCES");
  }
  await tx.update(planetEconomies).set({
    inventoryMetal: economy.inventoryMetal - cost.metal,
    inventoryGas: economy.inventoryGas - cost.gas,
    inventoryCrystal: economy.inventoryCrystal - cost.crystal,
    stateVersion: sql`${planetEconomies.stateVersion} + 1`
  }).where(eq(planetEconomies.planetId, planetId));
}

async function constructionDurationMultiplierPpm(
  tx: DatabaseTransaction,
  actorId: string
): Promise<number> {
  const [actor] = await tx.select({ seasonId: players.commanderSeasonId })
    .from(players)
    .where(eq(players.id, actorId));
  if (!actor) throw new Error(`Structure actor is missing: ${actorId}`);
  if (!actor.seasonId) throw new Error(`Structure actor season is missing: ${actorId}`);
  return (await readCommanderSkillModifiers(tx, actorId, actor.seasonId))
    .constructionDurationMultiplierPpm;
}

async function structureSpeciesEfficiencyPpm(
  tx: DatabaseTransaction,
  actorId: string,
  planetType: string
): Promise<10_000 | 11_000 | 12_000> {
  const [actor] = await tx.select({ species: players.species })
    .from(players)
    .where(eq(players.id, actorId));
  if (!actor) throw new Error(`Structure actor is missing: ${actorId}`);
  if (!PLANET_TYPES.includes(planetType as PlanetType)
    || !PLAYER_SPECIES.includes(actor.species as PlayerSpecies)) {
    return 10_000;
  }
  return speciesPlanetAffinity(
    planetType as PlanetType,
    actor.species as PlayerSpecies
  ).bonusPpm;
}

async function scheduleJob(
  tx: DatabaseTransaction,
  input: {
    actorId: string;
    planetId: string;
    structureId: string;
    slotIndex: number;
    type: StructureType;
    kind: "build" | "upgrade";
    oldLevel: number;
    targetLevel: number;
    idempotencyKey: string;
    submittedAt: Date;
    efficiency: number;
    planetType: string;
    ruleVersion: PlanetBaseRuleVersion;
    identity: ScheduledCommandIdentity;
  }
) {
  const rules = quoteRulesForVersion(input.ruleVersion);
  if (input.ruleVersion === slicePlanetBaseV2Rules.ruleVersion) getBuildingDefinitionV2(input.type);
  else getBuildingDefinition(input.type);
  const speciesEfficiencyPpm = await structureSpeciesEfficiencyPpm(
    tx,
    input.actorId,
    input.planetType
  );
  const quote = quoteNewStructureTaskWithRules({
    type: input.type,
    targetLevel: input.targetLevel,
    efficiency: input.efficiency,
    speciesEfficiencyPpm
  }, rules);
  await deductCost(tx, input.planetId, quote.cost);
  const durationMs = Math.max(
    slicePlanetBaseRules.minimumStructureTaskDurationMs,
    applyCommanderMultiplier(
      quote.durationMs,
      await constructionDurationMultiplierPpm(tx, input.actorId)
    )
  );
  const completesAt = new Date(input.submittedAt.getTime() + durationMs);
  const frozenXp = freezeDevelopmentXp({
    family: "structure", kind: input.kind, type: input.type, targetLevel: input.targetLevel
  });
  const [job] = await tx.insert(structureJobs).values({
    id: randomUUID(),
    planetId: input.planetId,
    structureId: input.structureId,
    slotIndex: input.slotIndex,
    type: input.type,
    kind: input.kind,
    status: "scheduled",
    oldLevel: input.oldLevel,
    targetLevel: input.targetLevel,
    paidCost: quote.cost,
    refund: { metal: 0, gas: 0, crystal: 0 },
    submittedAt: input.submittedAt,
    completesAt,
    xpAwardUnits: frozenXp.xpBaseXp,
    ...frozenXp,
    idempotencyKey: input.idempotencyKey,
    ruleVersion: quote.ruleVersion
  }).returning();
  if (!job) throw new Error("Structure job was not created");
  await tx.insert(dueJobs).values({
    id: randomUUID(),
    kind: "structure",
    entityId: job.id,
    dueAt: completesAt,
    status: "scheduled"
  });
  const response = commandResponse(job);
  await tx.insert(processedCommands).values({
    idempotencyKey: input.idempotencyKey,
    actorId: input.actorId,
    responseVersion: input.identity.action === "build" ? "structure-build-2" : "structure-upgrade-2",
    response: storedCommandResponse(input.identity, { ...response })
  });
  await appendGameEvent(tx, toGameEventEnvelope({
    id: createGameEventId(),
    type: "planet.changed",
    entityId: input.planetId,
    eventVersion: "planet-changed-1",
    payload: { planetId: input.planetId }
  }));
  return response;
}

async function scheduleRemovalJob(
  tx: DatabaseTransaction,
  input: {
    actorId: string;
    planetId: string;
    structure: typeof planetStructures.$inferSelect;
    idempotencyKey: string;
    submittedAt: Date;
    efficiency: number;
    planetType: string;
    identity: RemoveCommandIdentity;
  }
): Promise<ScheduledRemoveStructureResult> {
  const ruleVersion = normalizePlanetBaseRuleVersion(input.structure.ruleVersion);
  const quote = quoteNewStructureRemovalWithRules({
    type: input.structure.type as StructureType,
    currentLevel: input.structure.level,
    efficiency: input.efficiency,
    speciesEfficiencyPpm: await structureSpeciesEfficiencyPpm(
      tx,
      input.actorId,
      input.planetType
    )
  }, quoteRulesForVersion(ruleVersion));
  const durationMs = Math.max(
    quoteRulesForVersion(ruleVersion).minimumStructureTaskDurationMs,
    applyCommanderMultiplier(
      quote.durationMs,
      await constructionDurationMultiplierPpm(tx, input.actorId)
    )
  );
  const completesAt = new Date(input.submittedAt.getTime() + durationMs);
  const frozenXp = freezeDevelopmentXp({
    family: "structure", kind: "remove", type: input.structure.type as StructureType, targetLevel: 0
  });
  const [job] = await tx.insert(structureJobs).values({
    id: randomUUID(),
    planetId: input.planetId,
    structureId: input.structure.id,
    slotIndex: input.structure.slotIndex,
    type: input.structure.type,
    kind: "remove",
    status: "scheduled",
    oldLevel: input.structure.level,
    targetLevel: 0,
    paidCost: { metal: 0, gas: 0, crystal: 0 },
    refund: quote.refund,
    submittedAt: input.submittedAt,
    completesAt,
    xpAwardUnits: frozenXp.xpBaseXp,
    ...frozenXp,
    idempotencyKey: input.idempotencyKey,
    ruleVersion: quote.ruleVersion
  }).returning();
  if (!job) throw new Error("Structure removal job was not created");
  await tx.insert(dueJobs).values({
    id: randomUUID(),
    kind: "structure",
    entityId: job.id,
    dueAt: completesAt,
    status: "scheduled"
  });
  const parsed = PlanetBaseStructureJobSchema.parse(mapJob(job));
  if (parsed.kind !== "remove") throw new Error(`Unexpected removal job kind: ${parsed.kind}`);
  const response: ScheduledRemoveStructureResult = {
    job: { ...parsed, kind: "remove" },
    planetAbandoned: false
  };
  await tx.insert(processedCommands).values({
    idempotencyKey: input.idempotencyKey,
    actorId: input.actorId,
    responseVersion: "structure-remove-3",
    response: storedCommandResponse(input.identity, response)
  });
  await appendGameEvent(tx, toGameEventEnvelope({
    id: createGameEventId(),
    type: "planet.changed",
    entityId: input.planetId,
    eventVersion: "planet-changed-1",
    payload: { planetId: input.planetId }
  }));
  return response;
}

export async function createPlanetStructure(
  database: Database,
  input: {
    actorId: string;
    planetId: string;
    request: StructureCommandRequest;
    submittedAt: Date;
    ruleVersion?: PlanetBaseRuleVersion;
  }
): Promise<StructureCommandResult> {
  return database.orm.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${input.request.idempotencyKey}, 0))`);
    const identity: ScheduledCommandIdentity = {
      action: "build",
      planetId: input.planetId,
      type: input.request.type,
      slotIndex: input.request.slotIndex ?? null
    };
    const replay = await replayScheduledCommand(
      tx,
      input.actorId,
      input.request.idempotencyKey,
      identity
    );
    if (replay) return replay;
    const planet = await lockOwnedPlanet(tx, input.actorId, input.planetId);
    await accrueLockedPlanetEconomy(tx, planet.id, input.submittedAt);
    const state = await lockPlanetState(tx, planet.id);
    if (state.jobs.length > 0) validationError("STRUCTURE_BUSY");
    const occupied = new Set([
      ...state.structures.map((structure) => structure.slotIndex),
      ...state.jobs.filter((job) => job.kind === "build").map((job) => job.slotIndex)
    ]);
    const slotIndex = input.request.slotIndex ?? firstFreeSlot(planet.slots, occupied);
    if (slotIndex === null) validationError("SLOT_UNAVAILABLE");
    const virtualStructures = [
      ...toDomainStructures(state.structures),
      ...state.jobs.filter((job) => job.kind === "build").map((job) => ({
        id: job.structureId,
        type: job.type as StructureType,
        level: job.targetLevel,
        slotIndex: job.slotIndex
      }))
    ];
    const validation = validateStructureCommand({
      structures: virtualStructures,
      slots: planet.slots,
      isCitadel: planet.planetType === "citadel",
      command: { action: "build", type: input.request.type, slotIndex }
    });
    if (!validation.ok) validationError(validation.code);
    return scheduleJob(tx, {
      actorId: input.actorId,
      planetId: planet.id,
      structureId: randomUUID(),
      slotIndex,
      type: input.request.type,
      kind: "build",
      oldLevel: 0,
      targetLevel: 1,
      idempotencyKey: input.request.idempotencyKey,
      submittedAt: input.submittedAt,
      efficiency: planet.efficiency,
      planetType: planet.planetType,
      ruleVersion: input.ruleVersion ?? configuredPlanetBaseRuleVersion(),
      identity
    });
  });
}

export async function upgradePlanetStructure(
  database: Database,
  input: {
    actorId: string;
    planetId: string;
    structureId: string;
    idempotencyKey: string;
    submittedAt: Date;
  }
): Promise<StructureCommandResult> {
  return database.orm.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${input.idempotencyKey}, 0))`);
    const identity: ScheduledCommandIdentity = {
      action: "upgrade",
      planetId: input.planetId,
      structureId: input.structureId
    };
    const replay = await replayScheduledCommand(tx, input.actorId, input.idempotencyKey, identity);
    if (replay) return replay;
    const planet = await lockOwnedPlanet(tx, input.actorId, input.planetId);
    await accrueLockedPlanetEconomy(tx, planet.id, input.submittedAt);
    const state = await lockPlanetState(tx, planet.id);
    if (state.jobs.length > 0) validationError("STRUCTURE_BUSY");
    const structure = state.structures.find((candidate) => candidate.id === input.structureId);
    if (!structure) validationError("STRUCTURE_NOT_FOUND");
    // Same planet-first lock as manual starts: whichever command acquires it
    // first reserves the fortress. Legacy automatic due jobs are preserved.
    if (structure.type === "citadelRelicCenter") {
      const [manualJob] = await tx.select({ id: structureFunctionJobs.id }).from(structureFunctionJobs)
        .where(and(eq(structureFunctionJobs.structureId, structure.id),
          inArray(structureFunctionJobs.status, [...ACTIVE_DEVELOPMENT_JOB_STATUSES]))).limit(1);
      if (manualJob) validationError("STRUCTURE_BUSY");
    }
    const validation = validateStructureCommand({
      structures: toDomainStructures(state.structures),
      slots: planet.slots,
      isCitadel: planet.planetType === "citadel",
      command: {
        action: "upgrade",
        type: structure.type as StructureType,
        structureId: structure.id
      }
    });
    if (!validation.ok) validationError(validation.code);
    return scheduleJob(tx, {
      actorId: input.actorId,
      planetId: planet.id,
      structureId: structure.id,
      slotIndex: structure.slotIndex,
      type: structure.type as StructureType,
      kind: "upgrade",
      oldLevel: structure.level,
      targetLevel: structure.level + 1,
      idempotencyKey: input.idempotencyKey,
      submittedAt: input.submittedAt,
      efficiency: planet.efficiency,
      planetType: planet.planetType,
      ruleVersion: structure.type==='citadelRelicCenter'?slicePlanetBaseV5Rules.ruleVersion:normalizePlanetBaseRuleVersion(structure.ruleVersion),
      identity
    });
  });
}

export async function acceleratePlanetStructureUpgrade(
  database: Database,
  input: {
    actorId: string;
    jobId: string;
    idempotencyKey: string;
    acceleratedAt: Date;
  }
): Promise<AccelerateStructureUpgradeResult> {
  return database.orm.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${input.idempotencyKey}, 0))`);
    const [processed] = await tx.select().from(processedCommands)
      .where(eq(processedCommands.idempotencyKey, input.idempotencyKey));
    if (processed) {
      if (processed.actorId !== input.actorId
        || processed.responseVersion !== "structure-upgrade-accelerate-1") {
        validationError("IDEMPOTENCY_CONFLICT");
      }
      return parseStructureUpgradeAccelerationResult(processed.response, input.jobId);
    }

    const [hint] = await tx.select().from(structureJobs)
      .where(eq(structureJobs.id, input.jobId));
    if (!hint) {
      throw new PlanetStructureCommandError(404, "STRUCTURE_UPGRADE_JOB_NOT_FOUND", "STRUCTURE_UPGRADE_JOB_NOT_FOUND");
    }
    // Ship production reserves account capacity under player -> planet locks.
    // Keep accelerations in that same order, then retain the established
    // planet -> construction job order for the remaining rows.
    const [player] = await tx.select().from(players)
      .where(eq(players.id, input.actorId)).for("update");
    if (!player) throw new PlanetStructureCommandError(404, "PLAYER_NOT_FOUND", "PLAYER_NOT_FOUND");
    await lockOwnedPlanet(tx, input.actorId, hint.planetId);
    const [job] = await tx.select().from(structureJobs)
      .where(eq(structureJobs.id, input.jobId)).for("update");
    if (!job || job.planetId !== hint.planetId) {
      throw new PlanetStructureCommandError(404, "STRUCTURE_UPGRADE_JOB_NOT_FOUND", "STRUCTURE_UPGRADE_JOB_NOT_FOUND");
    }
    const [sourceCommand] = await tx.select().from(processedCommands)
      .where(eq(processedCommands.idempotencyKey, job.idempotencyKey));
    if (!(["build", "upgrade", "remove"] as const).includes(job.kind as "build" | "upgrade" | "remove")
      || !canMutateDevelopmentJob(job, input.acceleratedAt)
      || !sourceCommand || sourceCommand.actorId !== input.actorId) {
      validationError("STRUCTURE_UPGRADE_NOT_ACCELERATABLE");
    }
    const [dueJob] = await tx.select().from(dueJobs).where(and(
      eq(dueJobs.kind, "structure"),
      eq(dueJobs.entityId, job.id)
    )).for("update");
    if (!dueJob || dueJob.status !== "scheduled" || dueJob.leaseUntil !== null) {
      validationError("STRUCTURE_UPGRADE_NOT_ACCELERATABLE");
    }
    const remainingMs = job.completesAt.getTime() - input.acceleratedAt.getTime();
    if (remainingMs <= 0) validationError("STRUCTURE_UPGRADE_NOT_ACCELERATABLE");
    const creditsSpent = quoteCreditAcceleration(remainingMs);
    if (player.credits < creditsSpent) validationError("INSUFFICIENT_CREDITS");

    await tx.update(players).set({ credits: player.credits - creditsSpent })
      .where(eq(players.id, player.id));
    await tx.update(structureJobs).set({ completesAt: input.acceleratedAt })
      .where(eq(structureJobs.id, job.id));
    await tx.update(dueJobs).set({
      status: "scheduled",
      dueAt: input.acceleratedAt,
      retryAfter: null,
      attempts: 0,
      leaseUntil: null
    }).where(eq(dueJobs.id, dueJob.id));
    const result: AccelerateStructureUpgradeResult = {
      jobId: job.id,
      creditsSpent,
      creditsRemaining: player.credits - creditsSpent,
      completesAt: input.acceleratedAt.toISOString()
    };
    await tx.insert(processedCommands).values({
      idempotencyKey: input.idempotencyKey,
      actorId: input.actorId,
      responseVersion: "structure-upgrade-accelerate-1",
      response: {
        requestFingerprint: structureUpgradeAccelerationFingerprint(job.id),
        result
      }
    });
    await appendGameEvent(tx, toGameEventEnvelope({
      id: createGameEventId(),
      type: "planet.changed",
      entityId: job.planetId,
      eventVersion: "planet-changed-1",
      payload: { planetId: job.planetId }
    }));
    return result;
  });
}

function parseStructureBuildCancellationResult(
  response: Record<string, unknown>,
  jobId: string
): CancelStructureBuildResult {
  if (response.requestFingerprint !== structureBuildCancellationFingerprint(jobId)
    || !isRecord(response.result)) validationError("IDEMPOTENCY_CONFLICT");
  const result = response.result;
  if (result.jobId !== jobId || !isRecord(result.refunded)) validationError("IDEMPOTENCY_CONFLICT");
  const refunded = result.refunded;
  const values = [refunded.metal, refunded.gas, refunded.crystal];
  if (!values.every((value) => Number.isInteger(value) && Number(value) >= 0)) {
    validationError("IDEMPOTENCY_CONFLICT");
  }
  return {
    jobId,
    refunded: {
      metal: Number(refunded.metal),
      gas: Number(refunded.gas),
      crystal: Number(refunded.crystal)
    }
  };
}

export async function cancelPlanetStructureBuild(
  database: Database,
  input: {
    actorId: string;
    jobId: string;
    idempotencyKey: string;
    cancelledAt: Date;
  }
): Promise<CancelStructureBuildResult> {
  return database.orm.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${input.idempotencyKey}, 0))`);
    const [processed] = await tx.select().from(processedCommands)
      .where(eq(processedCommands.idempotencyKey, input.idempotencyKey));
    if (processed) {
      if (processed.actorId !== input.actorId
        || processed.responseVersion !== "structure-build-cancel-1") {
        validationError("IDEMPOTENCY_CONFLICT");
      }
      return parseStructureBuildCancellationResult(processed.response, input.jobId);
    }

    const [hint] = await tx.select().from(structureJobs)
      .where(eq(structureJobs.id, input.jobId));
    if (!hint) {
      throw new PlanetStructureCommandError(404, "STRUCTURE_BUILD_JOB_NOT_FOUND", "STRUCTURE_BUILD_JOB_NOT_FOUND");
    }
    await lockOwnedPlanet(tx, input.actorId, hint.planetId);
    const [job] = await tx.select().from(structureJobs)
      .where(eq(structureJobs.id, input.jobId)).for("update");
    if (!job || job.planetId !== hint.planetId) {
      throw new PlanetStructureCommandError(404, "STRUCTURE_BUILD_JOB_NOT_FOUND", "STRUCTURE_BUILD_JOB_NOT_FOUND");
    }
    const [sourceCommand] = await tx.select().from(processedCommands)
      .where(eq(processedCommands.idempotencyKey, job.idempotencyKey));
    if ((job.kind !== "build" && job.kind !== "upgrade" && job.kind !== "remove")
      || !canMutateDevelopmentJob(job, input.cancelledAt)
      || !sourceCommand || sourceCommand.actorId !== input.actorId) {
      validationError("STRUCTURE_BUILD_NOT_CANCELLABLE");
    }
    const [dueJob] = await tx.select().from(dueJobs).where(and(
      eq(dueJobs.kind, "structure"),
      eq(dueJobs.entityId, job.id)
    )).for("update");
    if (!dueJob || dueJob.status !== "scheduled" || dueJob.leaseUntil !== null) {
      validationError("STRUCTURE_BUILD_NOT_CANCELLABLE");
    }

    const economy = await accrueLockedPlanetEconomy(tx, job.planetId, input.cancelledAt);
    const refund = (amount: number) => Math.floor(
      amount * slicePlanetBaseRules.constructionCancellationRefundPpm / 10_000
    );
    const refunded = job.kind !== "remove" ? {
      metal: Math.min(refund(job.paidCost.metal), Math.max(0, economy.capacityMetal - economy.inventoryMetal)),
      gas: Math.min(refund(job.paidCost.gas), Math.max(0, economy.capacityGas - economy.inventoryGas)),
      crystal: Math.min(refund(job.paidCost.crystal), Math.max(0, economy.capacityCrystal - economy.inventoryCrystal))
    } : { metal: 0, gas: 0, crystal: 0 };
    if (job.kind !== "remove") {
      await tx.update(planetEconomies).set({
        inventoryMetal: economy.inventoryMetal + refunded.metal,
        inventoryGas: economy.inventoryGas + refunded.gas,
        inventoryCrystal: economy.inventoryCrystal + refunded.crystal,
        stateVersion: sql`${planetEconomies.stateVersion} + 1`
      }).where(eq(planetEconomies.planetId, job.planetId));
    }
    await tx.update(structureJobs).set({ status: "cancelled" })
      .where(eq(structureJobs.id, job.id));
    await tx.update(dueJobs).set({ status: "resolved", leaseUntil: null })
      .where(eq(dueJobs.id, dueJob.id));

    const result: CancelStructureBuildResult = { jobId: job.id, refunded };
    await tx.insert(processedCommands).values({
      idempotencyKey: input.idempotencyKey,
      actorId: input.actorId,
      responseVersion: "structure-build-cancel-1",
      response: {
        requestFingerprint: structureBuildCancellationFingerprint(job.id),
        result
      }
    });
    await appendGameEvent(tx, toGameEventEnvelope({
      id: createGameEventId(),
      type: "planet.changed",
      entityId: job.planetId,
      eventVersion: "planet-changed-1",
      payload: { planetId: job.planetId }
    }));
    return result;
  });
}

export async function removePlanetStructure(
  database: Database,
  input: {
    actorId: string;
    planetId: string;
    structureId: string;
    idempotencyKey: string;
    submittedAt: Date;
  }
): Promise<RemoveStructureResult> {
  return database.orm.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${input.idempotencyKey}, 0))`);
    const identity: RemoveCommandIdentity = {
      action: "remove",
      planetId: input.planetId,
      structureId: input.structureId
    };
    const replay = await replayRemoveCommand(tx, input.actorId, input.idempotencyKey, identity);
    if (replay) return replay;
    const planet = await lockOwnedPlanet(tx, input.actorId, input.planetId);
    await accrueLockedPlanetEconomy(tx, planet.id, input.submittedAt);
    const state = await lockPlanetState(tx, planet.id);
    const structure = state.structures.find((candidate) => candidate.id === input.structureId);
    if (!structure) validationError("STRUCTURE_NOT_FOUND");
    if (structure.type === "headquarters") await requireOtherOwnedPlanet(tx, input.actorId, planet.id);
    const validation = validateStructureCommand({
      structures: toDomainStructures(state.structures),
      slots: planet.slots,
      isCitadel: planet.planetType === "citadel",
      command: {
        action: "remove",
        type: structure.type as StructureType,
        structureId: structure.id
      }
    });
    if (!validation.ok) validationError(validation.code);
    if (state.jobs.length > 0) validationError("STRUCTURE_BUSY");
    const activeFunctionJobs = await tx.select().from(structureFunctionJobs).where(and(
      structure.type === "headquarters"
        ? eq(structureFunctionJobs.planetId, planet.id)
        : eq(structureFunctionJobs.structureId, structure.id),
      inArray(structureFunctionJobs.status, [...ACTIVE_DEVELOPMENT_JOB_STATUSES])
    )).for("update");
    if (activeFunctionJobs.some(job=>job.status==='readyToClaim'&&(job.kind==='quickScan'||job.kind==='deepScan'))) validationError('SCAN_RESULT_UNCLAIMED');
    if (activeFunctionJobs.length > 0) validationError("STRUCTURE_BUSY");
    // Discovered missions are independent. Deletion only clears their nullable
    // source-array FK; it must not cancel discovery, execution or return travel.
    return scheduleRemovalJob(tx, {
      actorId: input.actorId,
      planetId: planet.id,
      structure,
      idempotencyKey: input.idempotencyKey,
      submittedAt: input.submittedAt,
      efficiency: planet.efficiency,
      planetType: planet.planetType,
      identity
    });
  });
}

async function readPlanetBaseInTransaction(
  tx: DatabaseTransaction,
  actorId: string,
  planetId: string,
  now: Date,
  includeRequirements=false
): Promise<PlanetBaseSnapshot> {
  const [planet] = await tx.select().from(planets).where(eq(planets.id, planetId));
  if (!planet) throw new PlanetStructureCommandError(404, "PLANET_NOT_FOUND", "Planet not found");
  if (planet.ownerId !== actorId) {
    throw new PlanetStructureCommandError(403, "PLANET_NOT_OWNED", "Planet is not owned by actor");
  }
  const [storedEconomy, structures, jobs] = await Promise.all([
    tx.select().from(planetEconomies)
      .where(eq(planetEconomies.planetId, planetId)).then((rows) => rows[0]),
    tx.select().from(planetStructures)
      .where(eq(planetStructures.planetId, planetId))
      .orderBy(asc(planetStructures.slotIndex)),
    tx.select().from(structureJobs)
      .where(and(
        eq(structureJobs.planetId, planetId),
        inArray(structureJobs.status, ["scheduled", "resolving", "readyToClaim"])
      ))
      .orderBy(asc(structureJobs.submittedAt))
  ]);
  if (!storedEconomy || storedEconomy.ownerId !== actorId) {
    throw new Error(`Planet economy is missing or stale: ${planetId}`);
  }
  const economy = projectPlanetEconomyAt(storedEconomy, now);
  const terminalJobs = await tx.select().from(structureJobs).where(and(
    eq(structureJobs.planetId, planetId),
    inArray(structureJobs.status, [...TERMINAL_DEVELOPMENT_JOB_STATUSES])
  )).orderBy(desc(structureJobs.completesAt), desc(structureJobs.id)).limit(10);
  const visibleStructures = structures.filter((structure) =>
    (structure.type !== "citadelRelicCenter" || planet.planetType === "citadel")
      && structure.level >= 1
      && structure.level <= getBuildingDefinitionV5(structure.type).maxLevel
  );
  const visibleJobs = jobs.filter((job) =>
    job.type !== "citadelRelicCenter" || planet.planetType === "citadel"
  );
  const visibleJobHistory = terminalJobs.filter((job) =>
    job.type !== "citadelRelicCenter" || planet.planetType === "citadel"
  );
  const functionState = await readPlanetStructureFunctionState(tx, {
    includeRequirements,
    now,
    actorId,
    planet,
    structures: visibleStructures,
    economy
  });
  const relicGodstone = planet.citadelType === "red" ? "redGodstone"
    : planet.citadelType === "yellow" ? "yellowGodstone"
      : planet.citadelType === "blue" ? "blueGodstone" : null;
  const relicStructure = planet.ownerId === actorId && planet.planetType === "citadel" && relicGodstone
    ? visibleStructures.find((structure) => structure.type === "citadelRelicCenter" && structure.level >= 1 && structure.level <= 20)
    : undefined;
  const [relicDueJob] = relicStructure ? await tx.select().from(dueJobs).where(and(
    eq(dueJobs.kind, "relic_production"),
    eq(dueJobs.entityId, relicStructure.id),
    eq(dueJobs.actorId, actorId),
    inArray(dueJobs.status, ["scheduled", "resolving", "readyToClaim"])
  )).orderBy(asc(dueJobs.dueAt)).limit(1) : [];
  const occupied = new Set([
    ...visibleStructures.map((structure) => structure.slotIndex),
    ...visibleJobs.filter((job) => job.kind === "build").map((job) => job.slotIndex)
  ]);
  const domainStructures = [
    ...toDomainStructures(visibleStructures),
    ...visibleJobs.filter((job) => job.kind === "build").map((job) => ({
      id: job.structureId,
      type: job.type as StructureType,
      level: job.targetLevel,
      slotIndex: job.slotIndex
    }))
  ];
  const firstSlot = firstFreeSlot(planet.slots, occupied);
  const planetaryStorage = functionState.technologies
    .find((technology) => technology.type === "planetaryStorage");
  const speciesEfficiencyPpm = await structureSpeciesEfficiencyPpm(
    tx,
    actorId,
    planet.planetType
  );
  const [actor] = await tx.select({ seasonId: players.commanderSeasonId })
    .from(players)
    .where(eq(players.id, actorId));
  if (!actor) throw new Error(`Structure actor is missing: ${actorId}`);
  const commanderState = actor.seasonId
    ? await readCommanderSkillState(tx, actorId, actor.seasonId)
    : { levels: {}, modifiers: commanderSkillModifiers({}) };
  const removalQuotes = visibleStructures
    .filter((structure) => structure.type !== "headquarters")
    .map((structure) => {
      const ruleVersion = normalizePlanetBaseRuleVersion(structure.ruleVersion);
      const quote = quoteNewStructureRemovalWithRules({
        type: structure.type as StructureType,
        currentLevel: structure.level,
        efficiency: planet.efficiency,
        speciesEfficiencyPpm
      }, quoteRulesForVersion(ruleVersion));
      const capacityAfterRemoval = calculateStoredPlanetCapacity(
        visibleStructures.filter((candidate) => candidate.id !== structure.id),
        {
          planetaryStorage: planetaryStorage?.structureId === structure.id
            ? 0
            : planetaryStorage?.level ?? 0
        },
        commanderState.modifiers.storageMultiplierPpm,
        economy.economyRuleVersion === "slice-economy-3"
          ? "slice-economy-3"
          : economy.economyRuleVersion === "slice-economy-2"
          || economy.economyRuleVersion === "economy-v2-candidate-1"
          ? "slice-economy-2"
          : "slice-economy-1",
        commanderState.levels.storageSpecialist ?? 0
      );
      return {
        structureId: structure.id,
        durationMs: quote.durationMs,
        refund: quote.refund,
        capacityAfterRemoval,
        ...previewStructureRemovalCapacityLoss({
          inventory: {
            metal: economy.inventoryMetal,
            gas: economy.inventoryGas,
            crystal: economy.inventoryCrystal
          },
          refund: quote.refund,
          capacityAfterRemoval
        }),
        ruleVersion: quote.ruleVersion
      };
    });
  const upgradeQuotes=visibleStructures.filter(s=>s.level<getBuildingDefinitionV5(s.type).maxLevel).map(s=>{
    const ruleVersion=s.type==='citadelRelicCenter'?slicePlanetBaseV5Rules.ruleVersion:normalizePlanetBaseRuleVersion(s.ruleVersion);
    const quote=quoteNewStructureTaskWithRules({type:s.type as StructureType,targetLevel:s.level+1,efficiency:planet.efficiency,speciesEfficiencyPpm},quoteRulesForVersion(ruleVersion));
    return {structureId:s.id,targetLevel:s.level+1,...quote,durationMs:Math.max(1000,applyCommanderMultiplier(quote.durationMs,commanderState.modifiers.constructionDurationMultiplierPpm))};
  });
  return PlanetBaseSnapshotSchema.parse({
    version: "planet-base-2",
    stateVersion: economy.stateVersion,
    serverNow: now.toISOString(),
    planet: mapPlanet(planet),
    economy: {
      perHour: {
        metal: economy.perHourMetal,
        gas: economy.perHourGas,
        crystal: economy.perHourCrystal
      },
      inventory: {
        metal: economy.inventoryMetal,
        gas: economy.inventoryGas,
        crystal: economy.inventoryCrystal
      },
      capacity: {
        metal: economy.capacityMetal,
        gas: economy.capacityGas,
        crystal: economy.capacityCrystal
      },
      ruleVersion: economy.economyRuleVersion
    },
    structures: visibleStructures.map((structure) => ({
      id: structure.id,
      type: structure.type,
      level: structure.level,
      slotIndex: structure.slotIndex,
      ruleVersion: structure.ruleVersion
    })),
    jobs: visibleJobs.map(mapJob),
    jobHistory: visibleJobHistory.map(mapJob),
    removalQuotes,
    ...(includeRequirements?{upgradeQuotes}:{}),
    ...functionState,
    relicProduction: relicDueJob && relicGodstone ? {
      jobId: relicDueJob.id,
      godstone: relicGodstone,
      status: relicDueJob.status,
      dueAt: relicDueJob.dueAt.toISOString(),
      readyAt: relicDueJob.readyAt?.toISOString() ?? null,
      intervalMs: RELIC_PRODUCTION_INTERVAL_MS
    } : null,
    slots: {
      total: planet.slots,
      used: occupied.size,
      available: planet.slots - occupied.size
    },
    buildOptions: STRUCTURE_TYPES
      .filter((type) => type !== "headquarters")
      .filter((type) => type !== "citadelRelicCenter" || planet.planetType === "citadel")
      .map((type) => {
      if (firstSlot === null) {
        return { type, available: false, disabledReason: "SLOT_UNAVAILABLE" as const };
      }
      const validation = validateStructureCommand({
        structures: domainStructures,
        slots: planet.slots,
        isCitadel: planet.planetType === "citadel",
        command: { action: "build", type, slotIndex: firstSlot }
      });
      return {
        type,
        available: validation.ok,
        disabledReason: validation.ok ? null : validation.code
      };
    })
  });
}

export function readPlanetBase(
  database: Database,
  actorId: string,
  planetId: string,
  now: Date,
  includeRequirements=false
): Promise<PlanetBaseSnapshot> {
  return database.orm.transaction(
    (tx) => readPlanetBaseInTransaction(tx, actorId, planetId, now, includeRequirements),
    { isolationLevel: "repeatable read", accessMode: "read only" }
  );
}

function ownsActiveDueJobLease(
  job: typeof dueJobs.$inferSelect,
  expectedLeaseUntil: Date,
  now: Date
): boolean {
  return job.dueAt.getTime() <= now.getTime()
    && job.status === "resolving"
    && job.leaseUntil !== null
    && job.leaseUntil.getTime() === expectedLeaseUntil.getTime()
    && job.leaseUntil.getTime() > now.getTime();
}

async function cancelStructureJob(
  tx: DatabaseTransaction,
  structureJobId: string,
  dueJobId: string
): Promise<void> {
  await tx.update(structureJobs).set({ status: "cancelled" })
    .where(eq(structureJobs.id, structureJobId));
  await tx.update(dueJobs).set({ status: "resolved", leaseUntil: null })
    .where(eq(dueJobs.id, dueJobId));
}

function structureClaimFingerprint(jobId: string): string {
  return createHash("sha256").update(JSON.stringify(["claim-structure", jobId])).digest("hex");
}

function parseStructureClaimReceipt(response: Record<string, unknown>, jobId: string): DevelopmentJobClaimEnvelope {
  if (response.requestFingerprint !== structureClaimFingerprint(jobId)) validationError("IDEMPOTENCY_CONFLICT");
  const parsed = DevelopmentJobClaimEnvelopeSchema.safeParse(response.result);
  if (!parsed.success || parsed.data.receipt.jobId !== jobId) validationError("IDEMPOTENCY_CONFLICT");
  return { ...parsed.data, appliedNow: false };
}

// Removal's SET NULL FK can meet a mission transaction holding locks in the
// opposite order. Retry only PostgreSQL-confirmed rollback; the existing receipt
// makes retries exactly-once, never retry ambiguous network failures.
export async function claimPlanetStructureJob(...args:Parameters<typeof claimPlanetStructureJobOnce>):Promise<DevelopmentJobClaimEnvelope>{
  for(let attempt=0;;attempt++){
    try{return await claimPlanetStructureJobOnce(...args);}catch(error){
      const e=error as {code?:string;cause?:{code?:string}};
      if((e.cause?.code??e.code)!=='40P01'||attempt>=2)throw error;
    }
  }
}
async function claimPlanetStructureJobOnce(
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
    const [processed] = await tx.select().from(processedCommands)
      .where(eq(processedCommands.idempotencyKey, input.idempotencyKey));
    if (processed) {
      if (processed.actorId !== input.actorId || processed.responseVersion !== "structure-claim-1") {
        validationError("IDEMPOTENCY_CONFLICT");
      }
      return parseStructureClaimReceipt(processed.response, input.jobId);
    }

    const [hint] = await tx.select().from(structureJobs).where(eq(structureJobs.id, input.jobId));
    if (!hint) validationError("DEVELOPMENT_JOB_NOT_FOUND");
    if (hint.status === "claimed") {
      const receipt = await claimDevelopmentJob(tx, {
        table: structureJobs,
        jobId: input.jobId,
        actorId: input.actorId,
        claimedAt: input.claimedAt,
        apply: async () => undefined
      });
      await tx.insert(processedCommands).values({
        idempotencyKey: input.idempotencyKey,
        actorId: input.actorId,
        responseVersion: "structure-claim-1",
        response: { requestFingerprint: structureClaimFingerprint(input.jobId), result: receipt }
      });
      return receipt;
    }
    if (hint.status !== "claimed") await prelockCommanderExperience(tx, input.actorId);
    if (hint.kind === "remove" && hint.type === "headquarters") {
      const [sourceCommand] = await tx.select({ actorId: processedCommands.actorId })
        .from(processedCommands)
        .where(eq(processedCommands.idempotencyKey, hint.idempotencyKey));
      await tx.select({ ownerId: motherships.ownerId }).from(motherships)
        .where(eq(motherships.ownerId, sourceCommand?.actorId ?? input.actorId))
        .for("update");
    }
    const [planet] = await tx.select().from(planets).where(eq(planets.id, hint.planetId)).for("update");
    if (!planet) validationError("PLANET_NOT_FOUND");

    const receipt = await claimDevelopmentJob(tx, {
      table: structureJobs,
      jobId: input.jobId,
      actorId: input.actorId,
      claimedAt: input.claimedAt,
      apply: async (claimTx, frozen, claimedAt) => {
        if (planet.ownerId !== input.actorId) validationError("PLANET_NOT_OWNED");
        if (frozen.kind !== "structure") validationError("DEVELOPMENT_JOB_FROZEN_RESULT_INVALID");
        const outcome = frozen.value;
        await accrueLockedPlanetEconomy(claimTx, planet.id, claimedAt);
        const structures = await claimTx.select().from(planetStructures)
          .where(eq(planetStructures.planetId, planet.id)).for("update");
        const structure = structures.find((candidate) => candidate.id === outcome.structureId);
        const matchesExisting = structure?.planetId === planet.id
          && structure.type === outcome.type
          && structure.slotIndex === outcome.slotIndex
          && structure.level === outcome.oldLevel;

        if (outcome.oldLevel === 0) {
          if (structure || structures.some((candidate) => candidate.slotIndex === outcome.slotIndex)) {
            validationError("STRUCTURE_CLAIM_TARGET_CHANGED");
          }
          if (outcome.type === "citadelRelicCenter"
            && (planet.planetType !== "citadel"
              || structures.some((candidate) => candidate.type === "citadelRelicCenter"))) {
            validationError(planet.planetType === "citadel" ? "DUPLICATE_STRUCTURE" : "CITADEL_REQUIRED");
          }
          await claimTx.insert(planetStructures).values({
            id: outcome.structureId,
            planetId: planet.id,
            slotIndex: outcome.slotIndex,
            type: outcome.type,
            level: outcome.targetLevel,
            ruleVersion: normalizePlanetBaseRuleVersion(hint.ruleVersion)
          });
          if (outcome.type === "citadelRelicCenter"&&!manualRelicProductionEnabled()) {
            await claimTx.insert(dueJobs).values({
              id: randomUUID(),
              kind: "relic_production",
              entityId: outcome.structureId,
              actorId: input.actorId,
              dueAt: new Date(claimedAt.getTime() + RELIC_PRODUCTION_INTERVAL_MS),
              status: "scheduled"
            });
          }
        } else if (outcome.targetLevel > 0) {
          if (!matchesExisting || outcome.targetLevel !== outcome.oldLevel + 1) {
            validationError("STRUCTURE_CLAIM_TARGET_CHANGED");
          }
          await claimTx.update(planetStructures).set({
            level: outcome.targetLevel,
            ruleVersion:normalizePlanetBaseRuleVersion(hint.ruleVersion),
            version: sql`${planetStructures.version} + 1`
          }).where(eq(planetStructures.id, outcome.structureId));
        } else {
          if (!matchesExisting) validationError("STRUCTURE_CLAIM_TARGET_CHANGED");
          if (outcome.type === "headquarters") {
            await requireOtherOwnedPlanet(claimTx, input.actorId, planet.id, true);
            const relicIds = structures.filter((candidate) => candidate.type === "citadelRelicCenter")
              .map((candidate) => candidate.id);
            if (relicIds.length > 0) {
              await claimTx.update(dueJobs).set({
                status: "invalidated",
                leaseUntil: null,
                invalidReason: "RELIC_PRODUCTION_SOURCE_INVALID"
              }).where(and(
                eq(dueJobs.kind, "relic_production"),
                inArray(dueJobs.entityId, relicIds),
                inArray(dueJobs.status, ["scheduled", "resolving", "readyToClaim"])
              ));
            }
            await claimTx.delete(planetStructures).where(eq(planetStructures.planetId, planet.id));
            await claimTx.delete(planetGarrisons).where(eq(planetGarrisons.planetId, planet.id));
            await claimTx.delete(planetTechnologies).where(eq(planetTechnologies.planetId, planet.id));
            await refreshLockedUnownedPlanetEconomyRates(claimTx, {
              planet,
              now: claimedAt
            });
            await claimTx.update(planets).set({ ownerId: null }).where(eq(planets.id, planet.id));
            // Durable intent only; worker takes fleet -> planet locks separately.
            // Includes defenders whose stationing may be cleared by battle settlement.
            await claimTx.execute(sql`insert into abandoned_planet_retreats(fleet_id,planet_id,created_at)
              select id, ${planet.id}, ${claimedAt.toISOString()}::timestamptz from fleets
              where stationed_planet_id=${planet.id} and status='idle'
              on conflict(fleet_id) do nothing`);
            const [mothership] = await claimTx.select({ anchoragePlanetId: motherships.anchoragePlanetId })
              .from(motherships).where(eq(motherships.ownerId, input.actorId));
            if (mothership?.anchoragePlanetId === planet.id) {
              await markMothershipAnchorageLossPending(claimTx, {
                ownerId: input.actorId,
                lostPlanetId: planet.id,
                eventId: `planet-abandoned:${input.jobId}`,
                now: claimedAt
              });
            }
          } else {
            if (outcome.type === "citadelRelicCenter") {
              await claimTx.update(dueJobs).set({
                status: "invalidated",
                leaseUntil: null,
                invalidReason: "RELIC_PRODUCTION_SOURCE_INVALID"
              }).where(and(
                eq(dueJobs.kind, "relic_production"),
                eq(dueJobs.entityId, outcome.structureId),
                inArray(dueJobs.status, ["scheduled", "resolving", "readyToClaim"])
              ));
            }
            await claimTx.delete(planetStructures).where(eq(planetStructures.id, outcome.structureId));
            const refreshed = await refreshLockedPlanetEconomyRates(claimTx, {
              planet,
              ownerId: input.actorId,
              now: claimedAt
            });
            await claimTx.update(planetEconomies).set({
              inventoryMetal: Math.min(refreshed.capacityMetal, refreshed.inventoryMetal + outcome.refund.metal),
              inventoryGas: Math.min(refreshed.capacityGas, refreshed.inventoryGas + outcome.refund.gas),
              inventoryCrystal: Math.min(refreshed.capacityCrystal, refreshed.inventoryCrystal + outcome.refund.crystal),
              stateVersion: sql`${planetEconomies.stateVersion} + 1`
            }).where(eq(planetEconomies.planetId, planet.id));
          }
        }

        if (outcome.targetLevel > 0) {
          await refreshLockedPlanetEconomyRates(claimTx, {
            planet,
            ownerId: input.actorId,
            now: claimedAt
          });
        }
        await appendGameEvent(claimTx, toGameEventEnvelope({
          id: createGameEventId(),
          type: "planet.changed",
          entityId: planet.id,
          eventVersion: "planet-changed-1",
          payload: { planetId: planet.id }
        }));
      }
    });
    await tx.insert(processedCommands).values({
      idempotencyKey: input.idempotencyKey,
      actorId: input.actorId,
      responseVersion: "structure-claim-1",
      response: { requestFingerprint: structureClaimFingerprint(input.jobId), result: receipt }
    });
    return receipt;
  });
}

export async function resolveStructureJob(input: {
  db: Database;
  jobId: string;
  dueJobId: string;
  expectedLeaseUntil: Date;
  now: Date;
}): Promise<boolean> {
  return input.db.orm.transaction(async (tx) => {
    const [hint] = await tx.select().from(structureJobs)
      .where(eq(structureJobs.id, input.jobId));
    if (!hint) return false;
    const [planet] = await tx.select().from(planets)
      .where(eq(planets.id, hint.planetId)).for("update");
    if (!planet) throw new Error(`Structure job planet is missing: ${hint.planetId}`);
    const [dueJob] = await tx.select().from(dueJobs)
      .where(eq(dueJobs.id, input.dueJobId))
      .for("update");
    if (!dueJob
      || dueJob.kind !== "structure"
      || dueJob.entityId !== input.jobId
      || !ownsActiveDueJobLease(dueJob, input.expectedLeaseUntil, input.now)) {
      return false;
    }
    const [job] = await tx.select().from(structureJobs)
      .where(eq(structureJobs.id, input.jobId)).for("update");
    if (!job || job.status === "resolved" || job.status === "cancelled") return false;
    if (job.completesAt.getTime() > input.now.getTime()
      || dueJob.dueAt.getTime() !== job.completesAt.getTime()) {
      await cancelStructureJob(tx, job.id, dueJob.id);
      return true;
    }
    const [processed] = await tx.select().from(processedCommands)
      .where(eq(processedCommands.idempotencyKey, job.idempotencyKey)).for("update");
    const structures = await tx.select().from(planetStructures)
      .where(eq(planetStructures.planetId, planet.id)).for("update");
    const structure = structures.find((candidate) => candidate.id === job.structureId);
    const matchesExistingStructure = structure?.planetId === job.planetId
      && structure.type === job.type
      && structure.slotIndex === job.slotIndex
      && structure.level === job.oldLevel;
    const validBuild = job.kind === "build"
      && job.oldLevel === 0
      && job.targetLevel === 1
      && structure === undefined
      && !structures.some((candidate) => candidate.slotIndex === job.slotIndex);
    const validUpgrade = job.kind === "upgrade"
      && job.targetLevel === job.oldLevel + 1
      && matchesExistingStructure;
    const validRemove = job.kind === "remove"
      && job.targetLevel === 0
      && matchesExistingStructure;
    if (!planet.ownerId || !processed || processed.actorId !== planet.ownerId
      || (!validBuild && !validUpgrade && !validRemove)) {
      await cancelStructureJob(tx, job.id, dueJob.id);
      return true;
    }
    await markDevelopmentJobReady(tx, {
      table: structureJobs,
      jobId: job.id,
      readyAt: input.now,
      xpAwardUnits: job.xpAwardUnits,
      frozenResult: {
        kind: "structure",
        value: {
          structureId: job.structureId,
          type: job.type as StructureType,
          slotIndex: job.slotIndex,
          oldLevel: job.oldLevel,
          targetLevel: job.targetLevel,
          refund: job.refund
        }
      }
    });
    await appendGameEvent(tx, toGameEventEnvelope({
      id: `structure-ready:${job.id}`,
      type: "planet.changed",
      entityId: planet.id,
      eventVersion: "planet-changed-1",
      payload: { planetId: planet.id }
    }));
    await tx.update(dueJobs).set({ status: "resolved", leaseUntil: null })
      .where(eq(dueJobs.id, dueJob.id));
    return true;
  });
}

async function degradeOccupiedPlanetBaseInTransaction(
  tx: DatabaseTransaction,
  planetId: string,
  newOwnerId: string,
  now: Date
) {
  const [planet] = await tx.select().from(planets).where(eq(planets.id, planetId)).for("update");
  if (!planet) throw new Error(`Occupied planet is missing: ${planetId}`);
  if (planet.ownerId === newOwnerId) return;
  await tx.update(planets).set({ ownerId: newOwnerId }).where(eq(planets.id, planetId));
  await ensurePlanetEconomy(tx, { planet, ownerId: newOwnerId, now });
  await accrueLockedPlanetEconomy(tx, planetId, now);
  await invalidatePlanetDevelopmentJobs(tx, {
    planetId,
    invalidatedAt: now,
    invalidReason: "PLANET_OCCUPIED"
  });
  await tx.delete(planetBlueprintIntegrations)
    .where(eq(planetBlueprintIntegrations.planetId, planetId));
  const relicIds = (await tx.select({ id: planetStructures.id }).from(planetStructures).where(and(
    eq(planetStructures.planetId, planetId),
    eq(planetStructures.type, "citadelRelicCenter")
  )).for("update")).map((structure) => structure.id);
  if (relicIds.length > 0) {
    await tx.update(dueJobs).set({
      status: "invalidated",
      leaseUntil: null,
      invalidReason: "RELIC_PRODUCTION_SOURCE_INVALID"
    }).where(and(
      eq(dueJobs.kind, "relic_production"),
      inArray(dueJobs.entityId, relicIds),
      inArray(dueJobs.status, ["scheduled", "resolving", "readyToClaim"])
    ));
  }
  await tx.update(planetStructures).set({
    level: sql`greatest(1, ${planetStructures.level} - 1)`,
    version: sql`${planetStructures.version} + 1`
  }).where(eq(planetStructures.planetId, planetId));
  const occupiedStructures = await tx.select().from(planetStructures)
    .where(eq(planetStructures.planetId, planetId)).for("update");
  const establishesHeadquarters = !occupiedStructures.some((structure) => structure.type === "headquarters");
  if (establishesHeadquarters) {
    const occupiedSlots = new Set(occupiedStructures.map((structure) => structure.slotIndex));
    let slotIndex = 0;
    while (occupiedSlots.has(slotIndex)) slotIndex += 1;
    await tx.insert(planetStructures).values({
      id: randomUUID(),
      planetId,
      slotIndex,
      type: "headquarters",
      level: 1,
      ruleVersion: configuredPlanetBaseRuleVersion()
    });
  }
  if (!manualRelicProductionEnabled() && relicIds.length > 0 && planet.planetType === "citadel"
    && (planet.citadelType === "red" || planet.citadelType === "yellow" || planet.citadelType === "blue")) {
    await tx.insert(dueJobs).values(relicIds.map((structureId) => ({
      id: randomUUID(),
      kind: "relic_production",
      entityId: structureId,
      actorId: newOwnerId,
      dueAt: new Date(now.getTime() + RELIC_PRODUCTION_INTERVAL_MS),
      status: "scheduled"
    })));
  }
  await tx.delete(planetTechnologies).where(eq(planetTechnologies.planetId, planetId));
  await refreshLockedPlanetEconomyRates(tx, { planet, ownerId: newOwnerId, now });
  if (establishesHeadquarters) await initializeNewHeadquartersResources(tx, planetId);
}

export async function degradeOccupiedPlanetBase(
  databaseOrTransaction: Database | DatabaseTransaction,
  planetId: string,
  newOwnerId: string,
  now: Date
): Promise<void> {
  if ("orm" in databaseOrTransaction) {
    await databaseOrTransaction.orm.transaction((tx) =>
      degradeOccupiedPlanetBaseInTransaction(tx, planetId, newOwnerId, now));
    return;
  }
  await degradeOccupiedPlanetBaseInTransaction(databaseOrTransaction, planetId, newOwnerId, now);
}
