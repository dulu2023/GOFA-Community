import { createGameEventId } from "./game-events.js";
import { readAlliedTechEventConfig } from "./allied-tech-event-config.js";
import { createHash, randomUUID } from "node:crypto";
import {readLaboratoryBlueprintSlots} from './laboratory-occupancy.js';
import { unionAll } from "drizzle-orm/pg-core";
import {
  PLANET_TYPES,
  maximumStructureLevel,
  PLAYER_SPECIES,
  speciesPlanetAffinity,
  type PlanetType,
  type PlayerSpecies,
  type StructureType
} from "@gofa/content/planet-base-rules";
import { getShipDefinition } from "@gofa/content/entity-catalog";
import {sliceStructureFunctionV5Rules,structureFunctionItemsV5} from '@gofa/content/structure-function-rules-v5';
import {GODSTONE_BY_CITADEL} from './relic-production.js';
import {
  BUILDABLE_CARRIER_MODELS,
  isOriginalProductionItem,
  STRUCTURE_FUNCTION_ITEM_KEYS,
  sliceStructureFunctionRules,
  structureFunctionItems
} from "@gofa/content/structure-function-rules";
import {
  sliceStructureFunctionV2Rules,
  structureFunctionItemsV2
} from "@gofa/content/structure-function-rules-v2";
import {
  sliceStructureFunctionV3Rules,
  structureFunctionItemsV3
} from "@gofa/content/structure-function-rules-v3";
import {
  sliceStructureFunctionV4Rules,
  structureFunctionItemsV4
} from "@gofa/content/structure-function-rules-v4";
import {
  StructureFunctionJobSchema,
  DevelopmentJobClaimEnvelopeSchema,
  type BlueprintType,
  type DevelopmentJobClaimEnvelope,
  type FrozenDevelopmentOutcome,
  type Planet,
  type PlanetTechnologyType,
  type RequirementGap,
  type ResourceTradeRequest,
  type StructureFunctionCommandRequest,
  type StructureFunctionJob
} from "@gofa/contracts";
import {
  applyCommanderMultiplier,
  alliedTechProductionPpm,
  quoteCreditAcceleration,
  quoteStructureFunction,
  quoteAdjustedStructureFunction,
  maximumAffordableFunctionQuantity,
  carrierHangarCapacity,
  calculatePlanetStructureModifiers,
  combinePlanetAndLocalEfficiencyPpm,
  commanderSkillModifiers,
  generateScanMission,
  isBlueprint,
  isGodstone,
  isPlanetTechnology,
  laboratorySlotCount,
  laboratoryTechnologyLevelCap,
  quoteResourceTrade,
  type StructureFunctionRuleVersion,
  validateStructureFunctionCommand
} from "@gofa/domain";
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Database } from "./db.js";
import {
  accrueLockedPlanetEconomy,
  calculateStoredPlanetProductionContributions,
  normalizePlanetEconomyRuleVersion,
  ensurePlanetEconomy,
  refreshLockedPlanetEconomyRates
} from "./planet-economy.js";
import { appendScanMissionChangedEvent, scanMissionFromRow } from "./scan-missions.js";
import { createDiscoveredMissionReport } from "./reports.js";
import { appendGameEvent, toGameEventEnvelope } from "./game-events.js";
import { retryPostgresTransaction } from "./fleet-dispatch-batches.js";
import {
  ACTIVE_DEVELOPMENT_JOB_STATUSES,
  readableDevelopmentJobReceipt,
  TERMINAL_DEVELOPMENT_JOB_STATUSES
} from "./development-job-lifecycle.js";
import {
  claimDevelopmentJob,
  DevelopmentJobClaimError
} from "./development-job-claims.js";
import { freezeDevelopmentXp } from "./development-xp-catalog.js";
import { prelockCommanderExperience } from "./commander-experience.js";
import { allocateFleetNames } from "./fleet-names.js";
import {
  lockFleetCapacityForProduction,
  readFleetCapacityForProductionOptions
} from "./fleet-capacity.js";
import {
  readCommanderSkillModifiers,
  readCommanderSkillState,
  type CommanderSkillLevels
} from "./commander-skill-modifiers.js";
import {
  dueJobs,
  fleets,
  fleetShips,
  planetEconomies,
  planetGarrisons,
  planetGarrisonShips,
  planetBlueprintIntegrations,
  planets,
  planetStructures,
  planetTechnologies,
  playerBlueprintItems,
  playerBlueprints,
  playerGodstones,
  playerVoidCrystals,
  players,
  processedCommands,
  scanMissions,
  structureFunctionJobs,
  structureJobs
} from "./schema.js";

type Transaction = Parameters<Parameters<Database["orm"]["transaction"]>[0]>[0];
type FunctionJobRow = typeof structureFunctionJobs.$inferSelect;
const RECENT_TERMINAL_FUNCTION_JOB_LIMIT = 5;
const VOID_CARRIER_BASE_CRYSTAL_COST = 50;

export function structureFunctionContentForVersion(version?: string) {
  const selectedVersion = version ?? process.env.STRUCTURE_FUNCTION_RULE_VERSION
    ?? sliceStructureFunctionRules.ruleVersion;
  if(selectedVersion===sliceStructureFunctionV5Rules.ruleVersion)return {rules:sliceStructureFunctionV5Rules,definitions:structureFunctionItemsV5};
  if (selectedVersion === sliceStructureFunctionV4Rules.ruleVersion) {
    return { rules: sliceStructureFunctionV4Rules, definitions: structureFunctionItemsV4 };
  }
  if (selectedVersion === sliceStructureFunctionV3Rules.ruleVersion) {
    return { rules: sliceStructureFunctionV3Rules, definitions: structureFunctionItemsV3 };
  }
  if (selectedVersion === sliceStructureFunctionV2Rules.ruleVersion) {
    return { rules: sliceStructureFunctionV2Rules, definitions: structureFunctionItemsV2 };
  }
  if (selectedVersion === sliceStructureFunctionRules.ruleVersion) {
    return { rules: sliceStructureFunctionRules, definitions: structureFunctionItems };
  }
  throw new Error(`Unsupported STRUCTURE_FUNCTION_RULE_VERSION: ${selectedVersion}`);
}

function validatedStructureFunctionRuleVersion(
  version?: string
): StructureFunctionRuleVersion {
  return structureFunctionContentForVersion(version).rules.ruleVersion as StructureFunctionRuleVersion;
}

function persistedRuleVersionForRequest(
  request: Pick<StructureFunctionCommandRequest, "kind" | "itemKey">,
  requestedVersion: StructureFunctionRuleVersion | undefined,
  technologyRows: readonly Pick<typeof planetTechnologies.$inferSelect, "type" | "ruleVersion">[],
  integrationRows: readonly Pick<typeof planetBlueprintIntegrations.$inferSelect, "blueprintType" | "ruleVersion">[]
): StructureFunctionRuleVersion {
  const configuredVersion = validatedStructureFunctionRuleVersion(requestedVersion);
  if (request.kind === "researchTechnology") {
    const savedTechnology = technologyRows.find((technology) => technology.type === request.itemKey);
    if (savedTechnology) return validatedStructureFunctionRuleVersion(savedTechnology.ruleVersion);
  }
  if (request.kind === "certifyBlueprint" || request.kind === "adaptBlueprint") {
    const savedIntegration = integrationRows.find((integration) => integration.blueprintType === request.itemKey);
    if (savedIntegration) return validatedStructureFunctionRuleVersion(savedIntegration.ruleVersion);
  }
  const definition = structureFunctionContentForVersion(configuredVersion).definitions[request.itemKey];
  if (request.kind === "buildShip" && "blueprint" in definition) {
    const savedIntegration = integrationRows.find((integration) => integration.blueprintType === definition.blueprint);
    if (savedIntegration) return validatedStructureFunctionRuleVersion(savedIntegration.ruleVersion);
  }
  return configuredVersion;
}

function isScanJobKind(kind: string): kind is "quickScan" | "deepScan" {
  return kind === "quickScan" || kind === "deepScan";
}

function occupiesStructureFunctionSlot(job: { kind: string; status: string }): boolean {
  return !isScanJobKind(job.kind) || job.status !== "readyToClaim";
}

function scanDroneCost(kind: string): number {
  if (kind === "quickScan") return 1;
  if (kind === "deepScan") return 5;
  throw new Error(`Unsupported scan job kind: ${kind}`);
}

async function readActorCommanderModifiers(tx: Transaction, actorId: string) {
  const [actor] = await tx.select({ seasonId: players.commanderSeasonId })
    .from(players)
    .where(eq(players.id, actorId));
  if (!actor) throw new Error(`Structure-function actor is missing: ${actorId}`);
  if (!actor.seasonId) throw new Error(`Structure-function actor season is missing: ${actorId}`);
  return readCommanderSkillModifiers(tx, actorId, actor.seasonId);
}

async function readActorSpeciesEfficiencyPpm(
  tx: Transaction,
  actorId: string,
  planetType: string
): Promise<10_000 | 11_000 | 12_000> {
  const [actor] = await tx.select({ species: players.species })
    .from(players)
    .where(eq(players.id, actorId));
  if (!actor) throw new Error(`Structure-function actor is missing: ${actorId}`);
  if (!PLANET_TYPES.includes(planetType as PlanetType)
    || !PLAYER_SPECIES.includes(actor.species as PlayerSpecies)) {
    return 10_000;
  }
  return speciesPlanetAffinity(
    planetType as PlanetType,
    actor.species as PlayerSpecies
  ).bonusPpm;
}

export class StructureFunctionCommandError extends Error {
  public constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string
  ) {
    super(message);
    this.name = "StructureFunctionCommandError";
  }
}

function commandError(code: string, statusCode = 409): never {
  throw new StructureFunctionCommandError(statusCode, code, code);
}

function mapJob(job: FunctionJobRow): StructureFunctionJob {
  if (!job.structureId) throw new Error(`Detached function job cannot appear in a planet snapshot: ${job.id}`);
  return StructureFunctionJobSchema.parse({
    id: job.id,
    structureId: job.structureId,
    structureType: job.structureType,
    kind: job.kind,
    itemKey: job.itemKey,
    quantity: job.quantity,
    targetLevel: job.targetLevel,
    status: job.status,
    paidCost: job.paidCost,
    submittedAt: job.submittedAt.toISOString(),
    completesAt: job.completesAt.toISOString(),
    readyAt: job.readyAt?.toISOString() ?? null,
    claimedAt: job.claimedAt?.toISOString() ?? null,
    xpAwardUnits: job.xpAwardUnits,
    invalidReason: job.invalidReason,
    claimReceipt: readableDevelopmentJobReceipt(job.claimReceipt),
    ruleVersion: job.ruleVersion
  });
}

function fingerprint(values: readonly unknown[]): string {
  return createHash("sha256").update(JSON.stringify(values)).digest("hex");
}

function claimConflict(code: string): never {
  throw new DevelopmentJobClaimError(code);
}

function parseFunctionClaimReceipt(
  response: Record<string, unknown>,
  jobId: string
): DevelopmentJobClaimEnvelope {
  const requestFingerprint = fingerprint(["claim-structure-function", jobId]);
  const parsed = DevelopmentJobClaimEnvelopeSchema.safeParse(response.result);
  if (response.requestFingerprint !== requestFingerprint
    || !parsed.success || parsed.data.receipt.jobId !== jobId) claimConflict("IDEMPOTENCY_CONFLICT");
  return { ...parsed.data, appliedNow: false };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function lockOwnedPlanet(tx: Transaction, actorId: string, planetId: string) {
  const [planet] = await tx.select().from(planets).where(eq(planets.id, planetId)).for("no key update");
  if (!planet) commandError("PLANET_NOT_FOUND", 404);
  if (planet.ownerId !== actorId) commandError("PLANET_NOT_OWNED", 403);
  await ensurePlanetEconomy(tx, { planet, ownerId: actorId });
  return planet;
}

async function lockOwnedPlanetForFunctionJob(
  tx: Transaction,
  actorId: string,
  planetId: string
) {
  const [planet] = await tx.select().from(planets).where(eq(planets.id, planetId)).for("no key update");
  if (!planet || planet.ownerId !== actorId) {
    commandError("STRUCTURE_FUNCTION_JOB_NOT_FOUND", 404);
  }
  await ensurePlanetEconomy(tx, { planet, ownerId: actorId });
  return planet;
}

async function deductCost(
  tx: Transaction,
  planetId: string,
  cost: { metal: number; gas: number; crystal: number }
) {
  const [economy] = await tx.select().from(planetEconomies)
    .where(eq(planetEconomies.planetId, planetId)).for("update");
  if (!economy) throw new Error(`Planet economy is missing: ${planetId}`);
  if (economy.inventoryMetal < cost.metal
    || economy.inventoryGas < cost.gas
    || economy.inventoryCrystal < cost.crystal) {
    commandError("INSUFFICIENT_RESOURCES");
  }
  await tx.update(planetEconomies).set({
    inventoryMetal: economy.inventoryMetal - cost.metal,
    inventoryGas: economy.inventoryGas - cost.gas,
    inventoryCrystal: economy.inventoryCrystal - cost.crystal,
    stateVersion: sql`${planetEconomies.stateVersion} + 1`
  }).where(eq(planetEconomies.planetId, planetId));
}

function createIdentity(input: {
  planetId: string;
  structureId: string;
  request: StructureFunctionCommandRequest;
}) {
  return fingerprint([
    "create",
    input.planetId,
    input.structureId,
    input.request.kind,
    input.request.itemKey,
    input.request.quantity
  ]);
}

async function replayCreate(
  tx: Transaction,
  actorId: string,
  idempotencyKey: string,
  expectedFingerprint: string
): Promise<{ job: StructureFunctionJob } | null> {
  const [processed] = await tx.select().from(processedCommands)
    .where(eq(processedCommands.idempotencyKey, idempotencyKey));
  if (!processed) return null;
  if (processed.actorId !== actorId
    || processed.responseVersion !== "structure-function-create-1"
    || processed.response.requestFingerprint !== expectedFingerprint
    || !isRecord(processed.response.result)) {
    commandError("IDEMPOTENCY_CONFLICT");
  }
  const parsed = StructureFunctionJobSchema.safeParse(processed.response.result.job);
  if (!parsed.success) commandError("IDEMPOTENCY_CONFLICT");
  return { job: parsed.data };
}

export async function createStructureFunctionJob(
  database: Database,
  input: {
    actorId: string;
    planetId: string;
    structureId: string;
    request: StructureFunctionCommandRequest;
    submittedAt: Date;
    ruleVersion?: StructureFunctionRuleVersion;
  }
): Promise<{ job: StructureFunctionJob }> {
  return database.orm.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${input.request.idempotencyKey}, 0))`);
    const requestFingerprint = createIdentity(input);
    const replay = await replayCreate(
      tx,
      input.actorId,
      input.request.idempotencyKey,
      requestFingerprint
    );
    if (replay) return replay;

    // Old frozen jobs remain claimable; no client or persisted old integration
    // may open another production/certification for reconstructed MK III ships.
    if (!isOriginalProductionItem(input.request.itemKey)) commandError("FUNCTION_NOT_SUPPORTED");

    if (input.request.kind === "buildCarrier" || input.request.kind === "buildShip") {
      const capacity = await lockFleetCapacityForProduction(tx, input.actorId);
      if (capacity) {
        const track = input.request.kind === "buildCarrier" ? capacity.carrier : capacity.ship;
        if (track.committed + input.request.quantity > track.total) {
          commandError(input.request.kind === "buildCarrier"
            ? "CARRIER_CAPACITY_EXCEEDED"
            : "SHIP_CAPACITY_EXCEEDED");
        }
      }
    }

    const planet = await lockOwnedPlanet(tx, input.actorId, input.planetId);
    await accrueLockedPlanetEconomy(tx, planet.id, input.submittedAt);
    const [structure] = await tx.select().from(planetStructures)
      .where(and(
        eq(planetStructures.id, input.structureId),
        eq(planetStructures.planetId, planet.id)
      )).for("update");
    if (!structure) commandError("STRUCTURE_NOT_FOUND", 404);
    if (structure.type === "citadelRelicCenter" && (!Number.isInteger(structure.level) || structure.level < 1 || structure.level > 20)) {
      commandError("STRUCTURE_LEVEL_REQUIRED");
    }
    const activeConstructionJobs = await tx.select().from(structureJobs).where(and(
      eq(structureJobs.planetId, planet.id),
      inArray(structureJobs.status, [...ACTIVE_DEVELOPMENT_JOB_STATUSES])
    )).for("update");
    if (activeConstructionJobs.some((job) =>
      (job.structureId === structure.id && (job.kind === "remove" || structure.type === "citadelRelicCenter"))
        || (job.kind === "remove" && job.type === "headquarters")
    )) commandError("STRUCTURE_FUNCTION_BUSY");
    const activePlanetJobs = await tx.select().from(structureFunctionJobs)
      .where(and(
        eq(structureFunctionJobs.planetId, planet.id),
        inArray(structureFunctionJobs.status, [...ACTIVE_DEVELOPMENT_JOB_STATUSES])
      )).for("update");
    const isScanRequest = isScanJobKind(input.request.kind);
    const activeStructureJobs = activePlanetJobs.filter((job) =>
      job.structureId === structure.id && occupiesStructureFunctionSlot(job)
    );
    const hasBlockingFunctionJob = activeStructureJobs.length > 0;
    // The planet/structure lock serializes new manual starts against legacy
    // claims. Do not lock the due row here: the legacy resolver takes it first.
    const [legacyRelicJob]=structure.type==='citadelRelicCenter'?await tx.select({id:dueJobs.id}).from(dueJobs).where(and(eq(dueJobs.entityId,structure.id),eq(dueJobs.kind,'relic_production'),inArray(dueJobs.status,[...ACTIVE_DEVELOPMENT_JOB_STATUSES]))).limit(1):[];
    const hasActiveResearchTarget = (input.request.kind === "researchTechnology"
      || input.request.kind === "certifyBlueprint" || input.request.kind === "adaptBlueprint")
      ? activePlanetJobs.some((job) => job.kind === input.request.kind
          && job.itemKey === input.request.itemKey)
      : false;
    const [blueprintRows, blueprintItemRows, integrationRows, technologyRows] = await Promise.all([
      tx.select().from(playerBlueprints).where(eq(playerBlueprints.playerId, input.actorId)),
      tx.select().from(playerBlueprintItems).where(eq(playerBlueprintItems.playerId, input.actorId)),
      tx.select().from(planetBlueprintIntegrations).where(eq(planetBlueprintIntegrations.planetId, planet.id)),
      tx.select().from(planetTechnologies).where(eq(planetTechnologies.planetId, planet.id))
    ]);
    const technologyLevels = Object.fromEntries(
      technologyRows.map((technology) => [technology.type, technology.level])
    ) as Partial<Record<PlanetTechnologyType, number>>;
    const researchedBlueprints = blueprintRows.map((blueprint) => blueprint.type as BlueprintType);
    const blueprintItemCounts = Object.fromEntries(
      blueprintItemRows.map((blueprint) => [blueprint.type, blueprint.count])
    ) as Partial<Record<BlueprintType, number>>;
    // The inventory belongs to the account, while planet locks are independent.
    // Lock only this blueprint row before validating to serialize cross-planet starts.
    if (input.request.kind === "certifyBlueprint" && isBlueprint(input.request.itemKey)) {
      const [item] = await tx.select().from(playerBlueprintItems).where(and(
        eq(playerBlueprintItems.playerId, input.actorId),
        eq(playerBlueprintItems.type, input.request.itemKey)
      )).for("update");
      blueprintItemCounts[input.request.itemKey] = item?.count ?? 0;
    }
    const blueprintIntegrations = Object.fromEntries(
      integrationRows.map((integration) => [integration.blueprintType, integration.status])
    ) as Partial<Record<BlueprintType, "certifying" | "certified" | "adapting" | "adapted">>;
    const blueprintIntegrationLevels = Object.fromEntries(
      integrationRows.map((integration) => [integration.blueprintType, integration.level ?? (integration.status === "certifying" ? 0 : 1 + integration.efficiencyBonusPpm / 100)])
    ) as Partial<Record<BlueprintType, number>>;
    const effectiveRuleVersion = persistedRuleVersionForRequest(
      input.request,
      input.ruleVersion,
      technologyRows,
      integrationRows
    );
    const technologyAssignments = Object.fromEntries(
      technologyRows.map((technology) => [technology.type, technology.structureId])
    ) as Partial<Record<PlanetTechnologyType, string>>;
    const blueprintSlots = await readLaboratoryBlueprintSlots(tx, planet.id);
    if(input.request.kind === 'adaptBlueprint' && blueprintSlots.some(b=>b.blueprintType===input.request.itemKey && b.structureId!==structure.id)) commandError('TECHNOLOGY_ASSIGNED_TO_OTHER_LAB');
    const validation = validateStructureFunctionCommand({
      blueprintIntegrationCount: blueprintSlots.filter(b=>b.structureId===structure.id).length,
      structureType: structure.type as Parameters<typeof validateStructureFunctionCommand>[0]["structureType"],
      structureLevel: structure.level,
      hasActiveJob: hasBlockingFunctionJob || hasActiveResearchTarget || Boolean(legacyRelicJob),
      isCitadelPlanet: planet.planetType === "citadel",
      citadelType:planet.citadelType as 'red'|'yellow'|'blue'|null,
      researchedBlueprints,
      technologyLevels,
      technologyAssignments,
      technologySlots: technologyRows.map((technology) => ({
        type: technology.type as PlanetTechnologyType,
        structureId: technology.structureId,
        slotIndex: technology.slotIndex
      })),
      structureId: structure.id,
      blueprintItemCounts,
      blueprintIntegrations,
      blueprintIntegrationLevels,
      ruleVersion: effectiveRuleVersion,
      command: input.request
    });
    if (!validation.ok) commandError(validation.code);

    if (input.request.kind === "certifyBlueprint" && isBlueprint(input.request.itemKey)) {
      const remaining = blueprintItemCounts[input.request.itemKey]! - 1;
      if (remaining === 0) {
        await tx.delete(playerBlueprintItems).where(and(
          eq(playerBlueprintItems.playerId, input.actorId), eq(playerBlueprintItems.type, input.request.itemKey)
        ));
      } else {
        await tx.update(playerBlueprintItems).set({ count: remaining }).where(and(
          eq(playerBlueprintItems.playerId, input.actorId), eq(playerBlueprintItems.type, input.request.itemKey)
        ));
      }
    }

    if (isScanRequest) {
      const [garrison] = await tx.select().from(planetGarrisons)
        .where(eq(planetGarrisons.planetId, planet.id)).for("update");
      const droneCost = scanDroneCost(input.request.kind);
      if (!garrison || garrison.spyDrones < droneCost) commandError("INSUFFICIENT_SPY_DRONES");
      await tx.update(planetGarrisons).set({
        spyDrones: garrison.spyDrones - droneCost
      }).where(eq(planetGarrisons.planetId, planet.id));
    }

    const { rules, definitions } = structureFunctionContentForVersion(effectiveRuleVersion);
    const definition = definitions[input.request.itemKey];
    const targetLevel = definition.kind === "researchTechnology"
      ? (technologyLevels[input.request.itemKey as PlanetTechnologyType] ?? 0) + 1
      : input.request.kind === "adaptBlueprint" && isBlueprint(input.request.itemKey)
        ? (blueprintIntegrationLevels[input.request.itemKey] ?? 0) + 1
        : null;
    const quoteInput = {
      ...input.request,
      structureLevel: structure.level,
      targetLevel: targetLevel ?? undefined,
      ruleVersion: rules.ruleVersion,
      speciesEfficiencyPpm: await readActorSpeciesEfficiencyPpm(
        tx,
        input.actorId,
        planet.planetType
      )
    };
    const localIntegration = "blueprint" in definition
      ? integrationRows.find((row) => row.blueprintType === definition.blueprint)
      : undefined;
    const blueprintEfficiencyPpm = localIntegration && localIntegration.level >= 1
      ? 10_000 - localIntegration.efficiencyBonusPpm : 10_000;
    const localEfficiencyPpm = combinePlanetAndLocalEfficiencyPpm(
      blueprintEfficiencyPpm,
      input.request.kind,
      planet.efficiency
    );
    const commanderModifiers = await readActorCommanderModifiers(tx, input.actorId);
    const productionEventPpm = alliedTechProductionPpm({
      config: await readAlliedTechEventConfig(tx),
      submittedAt: input.submittedAt,
      kind: input.request.kind
    });
    if ((input.request.kind === "buildShip" || input.request.kind === "buildCarrier")
      && input.request.expectedProductionEventPpm !== undefined
      && input.request.expectedProductionEventPpm !== productionEventPpm) {
      commandError("PRODUCTION_QUOTE_CHANGED");
    }
    const quote = quoteAdjustedStructureFunction({...quoteInput,localEfficiencyPpm,
      engineeringDurationMultiplierPpm:commanderModifiers.engineeringDurationMultiplierPpm,
      productionEventPpm});
    if (input.request.itemKey === "carrierVoid") {
      // A conditional UPDATE serializes account-wide spending across planets.
      // Rollback includes this deduction if resource payment or job creation fails.
      const cost = input.request.quantity * VOID_CARRIER_BASE_CRYSTAL_COST;
      const spent = await tx.update(playerVoidCrystals).set({
        count: sql`${playerVoidCrystals.count} - ${cost}`, updatedAt: input.submittedAt
      }).where(and(eq(playerVoidCrystals.playerId, input.actorId), sql`${playerVoidCrystals.count} >= ${cost}`))
        .returning({ playerId: playerVoidCrystals.playerId });
      if (!spent.length) commandError("INSUFFICIENT_VOID_CRYSTALS");
      await appendGameEvent(tx,toGameEventEnvelope({id: createGameEventId(),type:"mothership.changed",entityId:input.actorId,eventVersion:"mothership-changed-1",payload:{ownerId:input.actorId}}));
    }
    await deductCost(tx, planet.id, quote.cost);
    const durationMs = quote.durationMs;
    const completesAt = new Date(input.submittedAt.getTime() + durationMs);
    const frozenXp = freezeDevelopmentXp({
      family: "function",
      kind: input.request.kind,
      itemKey: input.request.itemKey,
      quantity: input.request.quantity,
      targetLevel
    });
    const [created] = await tx.insert(structureFunctionJobs).values({
      id: randomUUID(),
      planetId: planet.id,
      actorId: input.actorId,
      structureId: structure.id,
      structureType: structure.type,
      kind: input.request.kind,
      itemKey: input.request.itemKey,
      quantity: input.request.quantity,
      targetLevel,
      status: "scheduled",
      paidCost: quote.cost,
      submittedAt: input.submittedAt,
      completesAt,
      xpAwardUnits: frozenXp.xpBaseXp,
      ...frozenXp,
      sourceStructureLevel: structure.level,
      idempotencyKey: input.request.idempotencyKey,
      ruleVersion: quote.ruleVersion
    }).returning();
    if (!created) throw new Error("Structure function job was not created");
    if ((input.request.kind === "certifyBlueprint" || input.request.kind === "adaptBlueprint")
      && isBlueprint(input.request.itemKey)) {
      await tx.insert(planetBlueprintIntegrations).values({
        planetId: planet.id,
        blueprintType: input.request.itemKey,
        status: input.request.kind === "certifyBlueprint" ? "certifying" : "adapting",
        level: input.request.kind === "certifyBlueprint" ? 0 : (blueprintIntegrationLevels[input.request.itemKey] ?? 1),
        efficiencyBonusPpm: 0,
        certifiedAt: null,
        adaptedAt: null,
        ruleVersion: quote.ruleVersion
      }).onConflictDoUpdate({
        target: [planetBlueprintIntegrations.planetId, planetBlueprintIntegrations.blueprintType],
        set: { status: input.request.kind === "certifyBlueprint" ? "certifying" : "adapting" }
      });
    }
    await tx.insert(dueJobs).values({
      id: randomUUID(),
      kind: "structure_function",
      entityId: created.id,
      dueAt: completesAt,
      status: "scheduled"
    });
    const result = { job: mapJob(created) };
    await tx.insert(processedCommands).values({
      idempotencyKey: input.request.idempotencyKey,
      actorId: input.actorId,
      responseVersion: "structure-function-create-1",
      response: { requestFingerprint, result }
    });
    return result;
  });
}

function cancelIdentity(planetId: string, jobId: string): string {
  return fingerprint(["cancel", planetId, jobId]);
}

async function resolveOwnedFunctionJobPlanetId(
  tx: Transaction,
  actorId: string,
  jobId: string
): Promise<string> {
  const [job] = await tx.select({
    actorId: structureFunctionJobs.actorId,
    planetId: structureFunctionJobs.planetId
  }).from(structureFunctionJobs)
    .where(eq(structureFunctionJobs.id, jobId));
  if (!job || job.actorId !== actorId || job.planetId === null) {
    commandError("STRUCTURE_FUNCTION_JOB_NOT_FOUND", 404);
  }
  return job.planetId;
}

export async function cancelStructureFunctionJob(
  database: Database,
  input: {
    actorId: string;
    planetId?: string;
    jobId: string;
    idempotencyKey: string;
    cancelledAt: Date;
  }
): Promise<{ jobId: string; refunded: { metal: number; gas: number; crystal: number } }> {
  return database.orm.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${input.idempotencyKey}, 0))`);
    const planetId = input.planetId
      ?? await resolveOwnedFunctionJobPlanetId(tx, input.actorId, input.jobId);
    const requestFingerprint = cancelIdentity(planetId, input.jobId);
    const [processed] = await tx.select().from(processedCommands)
      .where(eq(processedCommands.idempotencyKey, input.idempotencyKey));
    if (processed) {
      if (processed.actorId !== input.actorId
        || processed.responseVersion !== "structure-function-cancel-1"
        || processed.response.requestFingerprint !== requestFingerprint
        || !isRecord(processed.response.result)) commandError("IDEMPOTENCY_CONFLICT");
      const refunded = processed.response.result.refunded;
      if (!isRecord(refunded)) commandError("IDEMPOTENCY_CONFLICT");
      return {
        jobId: String(processed.response.result.jobId),
        refunded: {
          metal: Number(refunded.metal),
          gas: Number(refunded.gas),
          crystal: Number(refunded.crystal)
        }
      };
    }

    await lockOwnedPlanetForFunctionJob(tx, input.actorId, planetId);
    const [job] = await tx.select().from(structureFunctionJobs)
      .where(and(
        eq(structureFunctionJobs.id, input.jobId),
        eq(structureFunctionJobs.planetId, planetId)
      )).for("update");
    if (!job || job.actorId !== input.actorId || job.planetId === null) {
      commandError("STRUCTURE_FUNCTION_JOB_NOT_FOUND", 404);
    }
    if (job.status !== "scheduled") commandError("STRUCTURE_FUNCTION_NOT_CANCELLABLE");
    if (job.kind === "buildCarrier" && job.itemKey === "carrierVoid") {
      // Only an owned, scheduled production job can refund; terminal/invalidated
      // jobs never reach this branch. Command replay returns its stored receipt.
      const refund = job.quantity * VOID_CARRIER_BASE_CRYSTAL_COST;
      await tx.insert(playerVoidCrystals).values({playerId:input.actorId,count:refund,updatedAt:input.cancelledAt})
        .onConflictDoUpdate({target:playerVoidCrystals.playerId,set:{
          count:sql`${playerVoidCrystals.count} + ${refund}`,updatedAt:input.cancelledAt
        }});
      await appendGameEvent(tx,toGameEventEnvelope({id: createGameEventId(),type:"mothership.changed",entityId:input.actorId,eventVersion:"mothership-changed-1",payload:{ownerId:input.actorId}}));
    }
    const jobPlanetId = job.planetId;
    const economy = await accrueLockedPlanetEconomy(tx, jobPlanetId, input.cancelledAt);
    const refund = (amount: number) => Math.floor(
      amount * sliceStructureFunctionRules.cancellationRefundPpm / 10_000
    );
    const refunded = {
      metal: Math.min(refund(job.paidCost.metal), Math.max(0, economy.capacityMetal - economy.inventoryMetal)),
      gas: Math.min(refund(job.paidCost.gas), Math.max(0, economy.capacityGas - economy.inventoryGas)),
      crystal: Math.min(refund(job.paidCost.crystal), Math.max(0, economy.capacityCrystal - economy.inventoryCrystal))
    };
    await tx.update(planetEconomies).set({
      inventoryMetal: sql`${planetEconomies.inventoryMetal} + ${refunded.metal}`,
      inventoryGas: sql`${planetEconomies.inventoryGas} + ${refunded.gas}`,
      inventoryCrystal: sql`${planetEconomies.inventoryCrystal} + ${refunded.crystal}`,
      stateVersion: sql`${planetEconomies.stateVersion} + 1`
    }).where(eq(planetEconomies.planetId, jobPlanetId));
    await tx.update(structureFunctionJobs).set({
      status: "cancelled",
      terminalAt: input.cancelledAt
    })
      .where(eq(structureFunctionJobs.id, job.id));
    await tx.update(dueJobs).set({ status: "resolved", leaseUntil: null })
      .where(and(
        eq(dueJobs.kind, "structure_function"),
        eq(dueJobs.entityId, job.id)
      ));
    if (job.kind === "certifyBlueprint" || job.kind === "adaptBlueprint") {
      if (isBlueprint(job.itemKey)) {
        if (job.kind === "certifyBlueprint") {
          await tx.delete(planetBlueprintIntegrations).where(and(
            eq(planetBlueprintIntegrations.planetId, jobPlanetId),
            eq(planetBlueprintIntegrations.blueprintType, job.itemKey)
          ));
        } else {
          await tx.update(planetBlueprintIntegrations).set({ status: sql`CASE WHEN ${planetBlueprintIntegrations.level} > 1 THEN 'adapted' ELSE 'certified' END` })
            .where(and(
              eq(planetBlueprintIntegrations.planetId, jobPlanetId),
              eq(planetBlueprintIntegrations.blueprintType, job.itemKey)
            ));
        }
      }
    }
    const result = { jobId: job.id, refunded };
    await tx.insert(processedCommands).values({
      idempotencyKey: input.idempotencyKey,
      actorId: input.actorId,
      responseVersion: "structure-function-cancel-1",
      response: { requestFingerprint, result }
    });
    return result;
  });
}

export async function accelerateStructureFunctionJob(
  database: Database,
  input: {
    actorId: string;
    planetId?: string;
    jobId: string;
    idempotencyKey: string;
    acceleratedAt: Date;
  }
): Promise<{
  jobId: string;
  creditsSpent: number;
  creditsRemaining: number;
  completesAt: string;
}> {
  return database.orm.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${input.idempotencyKey}, 0))`);
    const planetId = input.planetId
      ?? await resolveOwnedFunctionJobPlanetId(tx, input.actorId, input.jobId);
    const requestFingerprint = fingerprint(["accelerate", planetId, input.jobId]);
    const [processed] = await tx.select().from(processedCommands)
      .where(eq(processedCommands.idempotencyKey, input.idempotencyKey));
    if (processed) {
      if (processed.actorId !== input.actorId
        || processed.responseVersion !== "structure-function-accelerate-1"
        || processed.response.requestFingerprint !== requestFingerprint
        || !isRecord(processed.response.result)) commandError("IDEMPOTENCY_CONFLICT");
      return processed.response.result as {
        jobId: string;
        creditsSpent: number;
        creditsRemaining: number;
        completesAt: string;
      };
    }

    // Production starts take the account row before the planet row. Credit
    // acceleration follows the same global order so the two commands cannot
    // form a player <-> planet lock cycle.
    const [player] = await tx.select().from(players)
      .where(eq(players.id, input.actorId)).for("no key update");
    if (!player) commandError("PLAYER_NOT_FOUND", 404);
    await lockOwnedPlanetForFunctionJob(tx, input.actorId, planetId);
    const [job] = await tx.select().from(structureFunctionJobs)
      .where(and(
        eq(structureFunctionJobs.id, input.jobId),
        eq(structureFunctionJobs.planetId, planetId)
      )).for("update");
    if (!job || job.planetId === null) commandError("STRUCTURE_FUNCTION_JOB_NOT_FOUND", 404);
    if (job.actorId !== input.actorId || job.status !== "scheduled") {
      commandError("STRUCTURE_FUNCTION_NOT_ACCELERATABLE");
    }
    const [dueJob] = await tx.select().from(dueJobs).where(and(
      eq(dueJobs.kind, "structure_function"),
      eq(dueJobs.entityId, job.id)
    )).for("update");
    if (!dueJob || dueJob.status !== "scheduled" || dueJob.leaseUntil !== null) {
      commandError("STRUCTURE_FUNCTION_NOT_ACCELERATABLE");
    }
    const remainingMs = job.completesAt.getTime() - input.acceleratedAt.getTime();
    if (remainingMs <= 0) commandError("STRUCTURE_FUNCTION_NOT_ACCELERATABLE");
    const creditsSpent = quoteCreditAcceleration(remainingMs);
    if (player.credits < creditsSpent) commandError("INSUFFICIENT_CREDITS");

    await tx.update(players).set({ credits: player.credits - creditsSpent })
      .where(eq(players.id, player.id));
    await tx.update(structureFunctionJobs).set({ completesAt: input.acceleratedAt })
      .where(eq(structureFunctionJobs.id, job.id));
    await tx.update(dueJobs).set({
      status: "scheduled",
      dueAt: input.acceleratedAt,
      retryAfter: null,
      attempts: 0,
      leaseUntil: null
    }).where(eq(dueJobs.id, dueJob.id));
    const result = {
      jobId: job.id,
      creditsSpent,
      creditsRemaining: player.credits - creditsSpent,
      completesAt: input.acceleratedAt.toISOString()
    };
    await tx.insert(processedCommands).values({
      idempotencyKey: input.idempotencyKey,
      actorId: input.actorId,
      responseVersion: "structure-function-accelerate-1",
      response: { requestFingerprint, result }
    });
    await appendGameEvent(tx, {
      eventId: randomUUID(),
      aggregateType: "planet",
      aggregateId: job.planetId,
      action: "changed",
      phase: "completed",
      ruleVersion: "planet-changed-1",
      requestId: input.idempotencyKey,
      occurredAt: input.acceleratedAt.toISOString(),
      payload: { planetId: job.planetId }
    });
    return result;
  });
}

async function applyFrozenFunctionOutcome(
  tx: Transaction,
  input: {
    job: FunctionJobRow & { planetId: string; structureId: string };
    planet: typeof planets.$inferSelect;
    structure: typeof planetStructures.$inferSelect;
    frozen: FrozenDevelopmentOutcome;
    claimedAt: Date;
  }
): Promise<void> {
  const { job, planet, structure, frozen, claimedAt } = input;
  const { rules, definitions } = structureFunctionContentForVersion(job.ruleVersion);
  const definition = definitions[job.itemKey as keyof typeof definitions];
  const localBlueprint = (job.kind === "certifyBlueprint" || job.kind === "adaptBlueprint")
    && definition?.kind === "researchBlueprint";
  if (!definition || (!localBlueprint && definition.kind !== job.kind) || definition.structureType !== structure.type) {
    claimConflict("DEVELOPMENT_JOB_FROZEN_RESULT_INVALID");
  }

  if (frozen.kind === "production") {
    if (job.kind === "trainTroops") {
      await tx.insert(planetGarrisons).values({
        planetId: planet.id,
        troops: frozen.value.quantity,
        carriers: 0,
        spyDrones: 0,
        scanLevel: 1
      }).onConflictDoUpdate({
        target: planetGarrisons.planetId,
        set: { troops: sql`${planetGarrisons.troops} + ${frozen.value.quantity}` }
      });
      await tx.update(planetEconomies).set({
        stateVersion: sql`${planetEconomies.stateVersion} + 1`
      }).where(eq(planetEconomies.planetId, planet.id));
      return;
    }
    if (job.kind === "buildShip") {
      getShipDefinition(frozen.value.itemKey);
      await tx.insert(planetGarrisonShips).values({
        planetId: planet.id,
        shipModel: frozen.value.itemKey,
        count: frozen.value.quantity
      }).onConflictDoUpdate({
        target: [planetGarrisonShips.planetId, planetGarrisonShips.shipModel],
        set: { count: sql`${planetGarrisonShips.count} + ${frozen.value.quantity}` }
      });
      await tx.update(planetEconomies).set({
        stateVersion: sql`${planetEconomies.stateVersion} + 1`
      }).where(eq(planetEconomies.planetId, planet.id));
      return;
    }
    if (job.kind === "buildCarrier") {
      const carrierModel = BUILDABLE_CARRIER_MODELS.find((model) => model === frozen.value.itemKey);
      if (!carrierModel) claimConflict("DEVELOPMENT_JOB_FROZEN_RESULT_INVALID");
      // claimStructureFunctionJob already holds the actor's player lock, so
      // concurrent claims on different planets cannot allocate the same name.
      const existingFleets = await tx.select({ name: fleets.name }).from(fleets)
        .where(eq(fleets.ownerId, job.actorId));
      const names = allocateFleetNames(existingFleets.map((fleet) => fleet.name), frozen.value.quantity);
      const createdFleets = names.map((name) => ({
        id: randomUUID(),
        ownerId: job.actorId,
        name,
        carrierModel,
        carrierLevel: 0,
        carrierGodstoneType: null,
        capacity: carrierHangarCapacity(carrierModel, 0),
        systemId: planet.systemId,
        stationedPlanetId: planet.id,
        status: "idle",
        troops: 0,
        cargoMetal: 0,
        cargoGas: 0,
        cargoCrystal: 0,
        currentTargetId: null,
        dueAt: null,
        harborOwnerId: null,
        harborBerthCost: null,
        harborRuleVersion: null
      }));
      await tx.insert(fleets).values(createdFleets);
      for (const fleet of createdFleets) {
        await appendGameEvent(tx, toGameEventEnvelope({
          id: createGameEventId(),
          type: "fleet.changed",
          entityId: fleet.id,
          eventVersion: "fleet-created-1",
          payload: { fleetId: fleet.id }
        }));
      }
      return;
    }
    if (job.kind === "manufactureSpyDrones") {
      await tx.insert(planetGarrisons).values({
        planetId: planet.id,
        troops: 0,
        carriers: 0,
        spyDrones: frozen.value.quantity,
        scanLevel: 1
      }).onConflictDoUpdate({
        target: planetGarrisons.planetId,
        set: { spyDrones: sql`${planetGarrisons.spyDrones} + ${frozen.value.quantity}` }
      });
      return;
    }
    if (job.kind === "extractGodstone" && planet.planetType === "citadel"
      && Number.isInteger(structure.level) && structure.level >= 1 && structure.level <= 20
      && planet.citadelType && GODSTONE_BY_CITADEL[planet.citadelType as keyof typeof GODSTONE_BY_CITADEL]===frozen.value.itemKey
      && frozen.value.quantity===1 && isGodstone(frozen.value.itemKey)) {
      await tx.insert(playerGodstones).values({
        playerId: job.actorId,
        type: frozen.value.itemKey,
        count: frozen.value.quantity,
        ruleVersion: job.ruleVersion
      }).onConflictDoUpdate({
        target: [playerGodstones.playerId, playerGodstones.type],
        set: { count: sql`${playerGodstones.count} + ${frozen.value.quantity}` }
      });
      return;
    }
    claimConflict("DEVELOPMENT_JOB_FROZEN_RESULT_INVALID");
  }

  if (frozen.kind === "research") {
    const functionKind = job.kind as string;
    if ((functionKind === "certifyBlueprint" || functionKind === "adaptBlueprint")
      && isBlueprint(frozen.value.itemKey)) {
      const [existing] = await tx.select().from(planetBlueprintIntegrations).where(and(
        eq(planetBlueprintIntegrations.planetId, planet.id),
        eq(planetBlueprintIntegrations.blueprintType, frozen.value.itemKey)
      )).for("update");
      if (functionKind === "certifyBlueprint") {
        if (!existing || existing.status !== "certifying") claimConflict("STRUCTURE_FUNCTION_TARGET_CHANGED");
        const slots=await readLaboratoryBlueprintSlots(tx,planet.id);
        const slot=slots.find(b=>b.blueprintType===frozen.value.itemKey);
        if(!slot || slot.structureId!==structure.id || slot.slotIndex>=laboratorySlotCount(structure.level)) claimConflict('TECHNOLOGY_SLOTS_FULL');
        await tx.update(planetBlueprintIntegrations).set({
          status: "certified",
          level: 1,
          certifiedAt: claimedAt
        }).where(and(
          eq(planetBlueprintIntegrations.planetId, planet.id),
          eq(planetBlueprintIntegrations.blueprintType, frozen.value.itemKey)
        ));
      } else {
        if (!existing || existing.status !== "adapting") claimConflict("STRUCTURE_FUNCTION_TARGET_CHANGED");
        const legacyAdaptation = job.targetLevel === null || job.targetLevel === 1;
        const nextLevel = legacyAdaptation ? 6 : job.targetLevel!;
        const maxLevel = rules.laboratory.blueprintAdaptation.maximumLevel;
        if (nextLevel < 1 || nextLevel > maxLevel) claimConflict("TECHNOLOGY_LEVEL_CAP");
        if (!legacyAdaptation && (nextLevel !== existing.level + 1 || frozen.value.targetLevel !== nextLevel)) claimConflict("STRUCTURE_FUNCTION_TARGET_CHANGED");
        await tx.update(planetBlueprintIntegrations).set({
          status: "adapted",
          level: nextLevel,
          efficiencyBonusPpm: (nextLevel - 1) * 100,
          adaptedAt: claimedAt
        }).where(and(
          eq(planetBlueprintIntegrations.planetId, planet.id),
          eq(planetBlueprintIntegrations.blueprintType, frozen.value.itemKey)
        ));
      }
      return;
    }
    if (job.kind === "researchTechnology" && isPlanetTechnology(frozen.value.itemKey)) {
      await accrueLockedPlanetEconomy(tx, planet.id, claimedAt);
      const [existing] = await tx.select().from(planetTechnologies).where(and(
        eq(planetTechnologies.planetId, planet.id),
        eq(planetTechnologies.type, frozen.value.itemKey)
      )).for("update");
      const occupiedSlots = await tx.select().from(planetTechnologies)
        .where(eq(planetTechnologies.structureId, structure.id)).for("update");
      if ((existing?.level ?? 0) !== frozen.value.targetLevel - 1
        || (existing && existing.structureId !== structure.id)) {
        claimConflict("STRUCTURE_FUNCTION_TARGET_CHANGED");
      }
      const occupied = new Set(occupiedSlots.map((technology) => technology.slotIndex));
      for(const blueprint of await readLaboratoryBlueprintSlots(tx,planet.id)) {
        if(blueprint.structureId===structure.id)occupied.add(blueprint.slotIndex);
      }
      const slotIndex = existing?.slotIndex ?? Array.from(
        { length: laboratorySlotCount(structure.level, rules.ruleVersion as StructureFunctionRuleVersion) },
        (_, index) => index
      ).find((index) => !occupied.has(index));
      if (slotIndex === undefined) claimConflict("TECHNOLOGY_SLOTS_FULL");
      await tx.insert(planetTechnologies).values({
        planetId: planet.id,
        structureId: structure.id,
        slotIndex,
        type: frozen.value.itemKey,
        level: frozen.value.targetLevel,
        ruleVersion: job.ruleVersion
      }).onConflictDoUpdate({
        target: [planetTechnologies.planetId, planetTechnologies.type],
        set: {
          structureId: structure.id,
          slotIndex,
          level: frozen.value.targetLevel,
          ruleVersion: job.ruleVersion
        }
      });
      await refreshLockedPlanetEconomyRates(tx, {
        planet,
        ownerId: job.actorId,
        now: claimedAt
      });
      return;
    }
    if (job.kind === "researchBlueprint" && isBlueprint(frozen.value.itemKey)) {
      const [existing] = await tx.select().from(playerBlueprints).where(and(
        eq(playerBlueprints.playerId, job.actorId),
        eq(playerBlueprints.type, frozen.value.itemKey)
      )).for("update");
      if (existing) claimConflict("STRUCTURE_FUNCTION_TARGET_CHANGED");
      await tx.insert(playerBlueprints).values({
        playerId: job.actorId,
        type: frozen.value.itemKey,
        acquiredAt: claimedAt,
        ruleVersion: job.ruleVersion
      });
      return;
    }
    claimConflict("DEVELOPMENT_JOB_FROZEN_RESULT_INVALID");
  }

  if (frozen.kind === "scanDiscovery"
    && (job.kind === "quickScan" || job.kind === "deepScan")) {
    const generated = generateScanMission({
      scanType: frozen.value.scanType,
      seed: frozen.value.seed,
      scanLevel: frozen.value.sourceStructureLevel
    });
    await tx.insert(scanMissions).values({
      id: frozen.value.seed,
      planetId: planet.id,
      actorId: job.actorId,
      scanningArrayId: structure.id,
      scanType: frozen.value.scanType,
      missionType: generated.kind,
      status: "discovered",
      fleetId: null,
      reward: generated.reward,
      catalog: generated.catalog,
      discoveredAt: claimedAt,
      completesAt: null,
      reservationStatus: "consumed",
      reservedAt: job.submittedAt,
      ruleVersion: job.ruleVersion
    });
    await createDiscoveredMissionReport(tx, {
      missionId: frozen.value.seed,
      actorId: job.actorId,
      ruleVersion: job.ruleVersion,
      discoveredAt: claimedAt,
      catalog: generated.catalog
    });
    await appendScanMissionChangedEvent(tx, frozen.value.seed, claimedAt);
    return;
  }

  claimConflict("DEVELOPMENT_JOB_FROZEN_RESULT_INVALID");
}

export async function claimStructureFunctionJob(
  database: Database,
  input: {
    actorId: string;
    jobId: string;
    claimedAt: Date;
    idempotencyKey: string;
  }
): Promise<DevelopmentJobClaimEnvelope> {
  const responseVersion = "structure-function-claim-1";
  const requestFingerprint = fingerprint(["claim-structure-function", input.jobId]);
  return retryPostgresTransaction(() => database.orm.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${input.idempotencyKey}, 0))`);
    const [processed] = await tx.select().from(processedCommands)
      .where(eq(processedCommands.idempotencyKey, input.idempotencyKey));
    if (processed) {
      if (processed.actorId !== input.actorId || processed.responseVersion !== responseVersion) {
        claimConflict("IDEMPOTENCY_CONFLICT");
      }
      return parseFunctionClaimReceipt(processed.response, input.jobId);
    }

    const [hint] = await tx.select().from(structureFunctionJobs)
      .where(eq(structureFunctionJobs.id, input.jobId));
    if (!hint) claimConflict("DEVELOPMENT_JOB_NOT_FOUND");
    if (hint.actorId !== input.actorId) claimConflict("DEVELOPMENT_JOB_FORBIDDEN");
    if (hint.status === "claimed") {
      const receipt = await claimDevelopmentJob(tx, {
        table: structureFunctionJobs,
        jobId: input.jobId,
        actorId: input.actorId,
        claimedAt: input.claimedAt,
        apply: async () => undefined
      });
      await tx.insert(processedCommands).values({
        idempotencyKey: input.idempotencyKey,
        actorId: input.actorId,
        responseVersion,
        response: { requestFingerprint, result: receipt }
      });
      return receipt;
    }
    if (hint.status !== "claimed") await prelockCommanderExperience(tx, input.actorId);
    if (!hint.planetId || !hint.structureId) claimConflict("DEVELOPMENT_JOB_NOT_ATTACHED");
    const planet = await lockOwnedPlanet(tx, input.actorId, hint.planetId);
    const [structure] = await tx.select().from(planetStructures).where(and(
      eq(planetStructures.id, hint.structureId),
      eq(planetStructures.planetId, hint.planetId)
    )).for("update");
    if (!structure || structure.type !== hint.structureType) {
      claimConflict("STRUCTURE_FUNCTION_TARGET_CHANGED");
    }
    const attachedHint = { ...hint, planetId: hint.planetId, structureId: hint.structureId };

    const receipt = await claimDevelopmentJob(tx, {
      table: structureFunctionJobs,
      jobId: input.jobId,
      actorId: input.actorId,
      claimedAt: input.claimedAt,
      apply: async (claimTx, frozen, claimedAt) => {
        await applyFrozenFunctionOutcome(claimTx, {
          job: attachedHint,
          planet,
          structure,
          frozen,
          claimedAt
        });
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
      responseVersion,
      response: { requestFingerprint, result: receipt }
    });
    return receipt;
  }));
}

async function readRecentTerminalFunctionJobs(tx: Transaction, planetId: string, structureIds: readonly string[]) {
  const queries = [...new Set(structureIds)].map((structureId) => tx.select().from(structureFunctionJobs).where(and(
    eq(structureFunctionJobs.planetId, planetId),
    eq(structureFunctionJobs.structureId, structureId),
    inArray(structureFunctionJobs.status, [...TERMINAL_DEVELOPMENT_JOB_STATUSES])
  )).orderBy(
    desc(sql`coalesce(${structureFunctionJobs.terminalAt}, ${structureFunctionJobs.claimedAt}, ${structureFunctionJobs.completesAt})`),
    desc(structureFunctionJobs.id)
  ).limit(RECENT_TERMINAL_FUNCTION_JOB_LIMIT));
  if (queries.length === 0) return [];
  if (queries.length === 1) return queries[0]!;
  // A global top N can only contain a structure's own top N. Bound every
  // indexed scan before merging, rather than sorting the planet's entire history.
  const recent = unionAll(queries[0]!, queries[1]!, ...queries.slice(2)).as("recent_function_jobs");
  return tx.select().from(recent).orderBy(
    desc(sql`coalesce(${recent.terminalAt}, ${recent.claimedAt}, ${recent.completesAt})`),
    desc(recent.id)
  ).limit(RECENT_TERMINAL_FUNCTION_JOB_LIMIT);
}

export async function readPlanetStructureFunctionState(
  tx: Transaction,
  input: {
    includeRequirements?: boolean;
    now?: Date;
    actorId: string;
    planet: typeof planets.$inferSelect;
    structures: readonly (typeof planetStructures.$inferSelect)[];
    economy?: typeof planetEconomies.$inferSelect;
  }
) {
  const visibleStructureIds = input.structures.map((structure) => structure.id);
  const activityConfig = await readAlliedTechEventConfig(tx);
  const [jobRows, terminalJobRows, activeConstructionRows, technologyRows, blueprintRows, integrationRows, visibleMissionRows, godstoneRows, garrison, garrisonShipRows, stationed, owner, economy, blueprintItemRows] = await Promise.all([
    tx.select().from(structureFunctionJobs).where(and(
      eq(structureFunctionJobs.planetId, input.planet.id),
      inArray(structureFunctionJobs.status, [...ACTIVE_DEVELOPMENT_JOB_STATUSES])
    )).orderBy(asc(structureFunctionJobs.submittedAt)),
    readRecentTerminalFunctionJobs(tx, input.planet.id, visibleStructureIds),
    tx.select({
      structureId: structureJobs.structureId,
      kind: structureJobs.kind,
      type: structureJobs.type
    }).from(structureJobs).where(and(
      eq(structureJobs.planetId, input.planet.id),
      inArray(structureJobs.status, [...ACTIVE_DEVELOPMENT_JOB_STATUSES])
    )),
    tx.select().from(planetTechnologies)
      .where(eq(planetTechnologies.planetId, input.planet.id))
      .orderBy(asc(planetTechnologies.type)),
    tx.select().from(playerBlueprints)
      .where(eq(playerBlueprints.playerId, input.actorId))
      .orderBy(asc(playerBlueprints.type)),
    tx.select().from(planetBlueprintIntegrations)
      .where(eq(planetBlueprintIntegrations.planetId, input.planet.id))
      .orderBy(asc(planetBlueprintIntegrations.blueprintType)),
    tx.select().from(scanMissions).where(and(
      eq(scanMissions.planetId, input.planet.id),
      eq(scanMissions.actorId, input.actorId),
      inArray(scanMissions.reservationStatus, ["reserved", "consumed"]),
      isNull(scanMissions.acknowledgedAt)
    )).orderBy(asc(scanMissions.discoveredAt)),
    tx.select().from(playerGodstones)
      .where(eq(playerGodstones.playerId, input.actorId))
      .orderBy(asc(playerGodstones.type)),
    tx.select().from(planetGarrisons)
      .where(eq(planetGarrisons.planetId, input.planet.id)).then((rows) => rows[0]),
    tx.select().from(planetGarrisonShips)
      .where(eq(planetGarrisonShips.planetId, input.planet.id))
      .orderBy(asc(planetGarrisonShips.shipModel)),
    tx.select().from(fleets).where(and(
      eq(fleets.stationedPlanetId, input.planet.id),
      eq(fleets.status, "idle")
    )).orderBy(asc(fleets.id)),
    tx.select().from(players).where(eq(players.id, input.actorId)).then((rows) => rows[0]),
    input.economy
      ? Promise.resolve(input.economy)
      : tx.select().from(planetEconomies)
          .where(eq(planetEconomies.planetId, input.planet.id)).then((rows) => rows[0]),
    tx.select().from(playerBlueprintItems).where(eq(playerBlueprintItems.playerId, input.actorId))
  ]);
  if (!owner) throw new Error(`Planet owner is missing: ${input.actorId}`);
  if (!economy) throw new Error(`Planet economy is missing: ${input.planet.id}`);
  const [voidInventory] = await tx.select({count:playerVoidCrystals.count}).from(playerVoidCrystals)
    .where(eq(playerVoidCrystals.playerId,input.actorId));
  const voidCrystalInventory = voidInventory?.count ?? 0;
  const fleetCapacity = await readFleetCapacityForProductionOptions(tx, input.actorId);
  const commanderModifiers = owner.commanderSeasonId
    ? await readCommanderSkillModifiers(tx, input.actorId, owner.commanderSeasonId)
    : commanderSkillModifiers({});
  const stationedShipRows = stationed.length === 0 ? [] : await tx.select().from(fleetShips)
    .where(inArray(fleetShips.fleetId, stationed.map((fleet) => fleet.id)))
    .orderBy(asc(fleetShips.fleetId), asc(fleetShips.shipModel));
  const ownerRows = stationed.length === 0 ? [] : await tx.select().from(players)
    .where(inArray(players.id, [...new Set(stationed.map((fleet) => fleet.ownerId))]));
  const ownerNameById = new Map(ownerRows.map((owner) => [owner.id, owner.name]));
  const shipsByFleet = Map.groupBy(stationedShipRows, (ship) => ship.fleetId);
  const visibleStructureIdSet = new Set(visibleStructureIds);
  const visibleJobRows = jobRows.filter((job) =>
    job.kind !== "researchBlueprint"
      && job.structureId !== null
      && visibleStructureIdSet.has(job.structureId)
  );
  const activeJobsByStructure = Map.groupBy(
    visibleJobRows.filter(occupiesStructureFunctionSlot),
    (job) => job.structureId
  );
  const activeConstructionStructureIds = new Set(
    activeConstructionRows.filter((job) => job.kind === "remove" || job.type === "citadelRelicCenter").map((job) => job.structureId)
  );
  const hasActiveHeadquartersRemoval = activeConstructionRows.some((job) =>
    job.kind === "remove" && job.type === "headquarters"
  );
  const activeTechnologyTargets = new Set(
    visibleJobRows.filter((job) => job.kind === "researchTechnology").map((job) => job.itemKey)
  );
  const technologyLevels = Object.fromEntries(
    technologyRows.map((technology) => [technology.type, technology.level])
  ) as Partial<Record<PlanetTechnologyType, number>>;
  const researchedBlueprints = blueprintRows.map((blueprint) => blueprint.type as BlueprintType);
  const blueprintItemCounts = Object.fromEntries(blueprintItemRows.map(item => [item.type, item.count]));
  const blueprintIntegrations = Object.fromEntries(
    integrationRows.map((integration) => [integration.blueprintType, integration.status])
  ) as Partial<Record<BlueprintType, "certifying" | "certified" | "adapting" | "adapted">>;
  const blueprintIntegrationLevels = Object.fromEntries(
    integrationRows.map((integration) => [integration.blueprintType, integration.level ?? (integration.status === "certifying" ? 0 : 1 + integration.efficiencyBonusPpm / 100)])
  ) as Partial<Record<BlueprintType, number>>;
  const blueprintSlots = await readLaboratoryBlueprintSlots(tx,input.planet.id);
  const technologyAssignments = Object.fromEntries(
    technologyRows.map((technology) => [technology.type, technology.structureId])
  ) as Partial<Record<PlanetTechnologyType, string>>;
  const configuredRuleVersion = validatedStructureFunctionRuleVersion();
  const relicStructureIds=input.structures.filter(s=>s.type==='citadelRelicCenter').map(s=>s.id);
  const legacyRelicRows=relicStructureIds.length?await tx.select({structureId:dueJobs.entityId}).from(dueJobs).where(and(inArray(dueJobs.entityId,relicStructureIds),eq(dueJobs.kind,'relic_production'),inArray(dueJobs.status,[...ACTIVE_DEVELOPMENT_JOB_STATUSES]))):[];
  const legacyRelicActive=new Set(legacyRelicRows.map(j=>j.structureId));
  const speciesEfficiencyPpm = await readActorSpeciesEfficiencyPpm(
    tx,
    input.actorId,
    input.planet.planetType
  );
  const commanderSkillLevels: CommanderSkillLevels = owner.commanderSeasonId
    ? (await readCommanderSkillState(tx, input.actorId, owner.commanderSeasonId)).levels
    : {};

  const functionOptions = [
    ...input.structures.flatMap((structure) =>
    STRUCTURE_FUNCTION_ITEM_KEYS.flatMap((itemKey) => {
      if (!isOriginalProductionItem(itemKey)) return [];
      const configuredDefinition = structureFunctionContentForVersion(configuredRuleVersion).definitions[itemKey];
      const itemRuleVersion = persistedRuleVersionForRequest(
        { kind: configuredDefinition.kind, itemKey },
        configuredRuleVersion,
        technologyRows,
        integrationRows
      );
      const { rules, definitions } = structureFunctionContentForVersion(itemRuleVersion);
      const definition = definitions[itemKey];
      if (definition.structureType !== structure.type
        || definition.kind === "researchBlueprint") return [];
      if(definition.kind==='extractGodstone'&&(input.planet.planetType!=='citadel'||!input.planet.citadelType||itemKey!==`${input.planet.citadelType}Godstone`))return [];
      // Blueprint-locked ship and carrier entries remain visible in the
      // catalogue. Their requirement gap below keeps them disabled until the
      // local laboratory has certified/adapted the blueprint.
      const isScan = isScanJobKind(definition.kind);
      const activeStructureJobs = activeJobsByStructure.get(structure.id) ?? [];
      const hasBlockingFunctionJob = activeStructureJobs.length > 0;
      const hasBlockingJob = hasActiveHeadquartersRemoval
        || legacyRelicActive.has(structure.id)
        || activeConstructionStructureIds.has(structure.id)
        || hasBlockingFunctionJob
        || (definition.kind === "researchTechnology" && activeTechnologyTargets.has(itemKey));
      const validation = validateStructureFunctionCommand({
        structureType: structure.type as StructureType,
        structureLevel: structure.level,
        hasActiveJob: hasBlockingJob,
        isCitadelPlanet: input.planet.planetType === "citadel",
        citadelType:input.planet.citadelType as 'red'|'yellow'|'blue'|null,
        researchedBlueprints,
        blueprintIntegrations,
        blueprintIntegrationLevels,
        blueprintIntegrationCount: blueprintSlots.filter(b=>b.structureId===structure.id).length,
        technologyLevels,
        technologyAssignments,
        technologySlots: technologyRows.map((technology) => ({
          type: technology.type as PlanetTechnologyType,
          structureId: technology.structureId,
          slotIndex: technology.slotIndex
        })),
        structureId: structure.id,
        ruleVersion: itemRuleVersion,
        command: { kind: definition.kind, itemKey, quantity: 1 }
      });
      const targetLevel = definition.kind === "researchTechnology"
        ? (technologyLevels[itemKey as PlanetTechnologyType] ?? 0) + 1
        : undefined;
      const quoteAt = input.now ?? new Date();
      const productionEventPpm = alliedTechProductionPpm({
        config: activityConfig,
        submittedAt: quoteAt,
        kind: definition.kind
      });
      const batchQuote = {
        structureLevel: structure.level,
        targetLevel,
        speciesEfficiencyPpm,
        ruleVersion: itemRuleVersion,
        engineeringDurationMultiplierPpm: commanderModifiers.engineeringDurationMultiplierPpm,
        productionEventPpm
      };
      const localIntegration = "blueprint" in definition
        ? integrationRows.find((row) => row.blueprintType === definition.blueprint)
        : undefined;
      const blueprintEfficiencyPpm = localIntegration && localIntegration.level >= 1
        ? 10_000 - localIntegration.efficiencyBonusPpm : 10_000;
      const localEfficiencyPpm = combinePlanetAndLocalEfficiencyPpm(
        blueprintEfficiencyPpm,
        definition.kind,
        input.planet.efficiency
      );
      const quoteBatch = (quantity:number) => quoteAdjustedStructureFunction({...batchQuote,localEfficiencyPpm,kind:definition.kind,itemKey,quantity});
      const quote = quoteBatch(1);
      const requirementGaps: RequirementGap[] = [];
      if (structure.level < definition.minimumLevel) {
        requirementGaps.push({
          kind: "level",
          subject: "structure",
          current: structure.level,
          required: definition.minimumLevel
        });
      }
      if ("blueprint" in definition && (blueprintIntegrationLevels[definition.blueprint] ?? 0) < 1) {
        requirementGaps.push({ kind: "blueprint", blueprint: definition.blueprint });
      }
      if (definition.kind === "extractGodstone" && input.planet.planetType !== "citadel") {
        requirementGaps.push({
          kind: "planetType",
          current: input.planet.planetType as Planet["planetType"],
          required: "citadel"
        });
      }
      if (isScan) {
        const required = scanDroneCost(definition.kind);
        const current = garrison?.spyDrones ?? 0;
        if (current < required) requirementGaps.push({ kind: "spyDrones", current, required });
      }

      let hasSlotGap = hasBlockingJob;
      if (definition.kind === "researchTechnology") {
        const technology = itemKey as PlanetTechnologyType;
        const assignedStructureId = technologyAssignments[technology];
        const occupiedSlots = technologyRows.filter((row) => row.structureId === structure.id);
        hasSlotGap ||= Boolean(assignedStructureId && assignedStructureId !== structure.id)
          || (!assignedStructureId && occupiedSlots.length + blueprintSlots.filter(b=>b.structureId===structure.id).length >= laboratorySlotCount(structure.level, itemRuleVersion));
        const technologyLevel = technologyLevels[technology] ?? 0;
        const levelCap = laboratoryTechnologyLevelCap(structure.level, itemRuleVersion);
        if (technologyLevel + 1 > levelCap) {
          const nextLaboratoryStage = rules.laboratory.stages
            .find((stage) => stage.technologyLevelCap >= technologyLevel + 1);
          if (nextLaboratoryStage) {
            requirementGaps.push({
              kind: "level",
              subject: "laboratory",
              current: structure.level,
              required: nextLaboratoryStage.minimumLevel
            });
          }
        }
      }
      if (hasSlotGap) requirementGaps.push({ kind: "slot", current: 0, required: 1 });

      const inventory = {
        metal: economy.inventoryMetal,
        gas: economy.inventoryGas,
        crystal: economy.inventoryCrystal
      };
      const resources = ["metal", "gas", "crystal"] as const;
      for (const resource of resources) {
        if (inventory[resource] < quote.cost[resource]) {
          requirementGaps.push({
            kind: "resource",
            resource,
            current: inventory[resource],
            required: quote.cost[resource]
          });
        }
      }
      const quantityCap = definition.kind === "researchTechnology"
        || definition.kind === "extractGodstone"
        || definition.kind === "quickScan"
        || definition.kind === "deepScan"
        ? 1
        : rules.maximumQuantity;
      const voidCrystalCost = itemKey === "carrierVoid"
        ? VOID_CARRIER_BASE_CRYSTAL_COST
        : VOID_CARRIER_BASE_CRYSTAL_COST;
      const voidMaximum = itemKey === "carrierVoid"
        ? Math.max(0, Math.floor(voidCrystalInventory / voidCrystalCost))
        : quantityCap;
      const capacityRemaining = definition.kind === "buildCarrier" && fleetCapacity
        ? Math.max(0, fleetCapacity.carrier.total - fleetCapacity.carrier.committed)
        : definition.kind === "buildShip" && fleetCapacity
          ? Math.max(0, fleetCapacity.ship.total - fleetCapacity.ship.committed)
          : quantityCap;
      const resourceMaximum = maximumAffordableFunctionQuantity(
        inventory,
        Math.min(quantityCap, voidMaximum, capacityRemaining),
        quoteBatch
      );
      const hasNonResourceGap = requirementGaps.some((gap) => gap.kind !== "resource");
      const maximumQuantity = validation.ok && !hasNonResourceGap
        ? Math.min(quantityCap, resourceMaximum, voidMaximum, capacityRemaining)
        : 0;
      const capacityDisabledReason = fleetCapacity && capacityRemaining === 0
        ? definition.kind === "buildCarrier"
          ? "CARRIER_CAPACITY_EXCEEDED" as const
          : definition.kind === "buildShip"
            ? "SHIP_CAPACITY_EXCEEDED" as const
            : null
        : null;
      return [{
        structureId: structure.id,
        kind: definition.kind,
        itemKey,
        ...(itemKey === "carrierVoid" ? {voidCrystalCost,voidCrystalInventory} : {}),
        ...(input.includeRequirements ? {batchQuote:{...batchQuote,localEfficiencyPpm}} : {}),
        ...(input.includeRequirements && definition.kind === "extractGodstone" ? { nextLevelQuote: structure.level < 20
          ? (() => {
              const next = quoteAdjustedStructureFunction({ ...batchQuote, localEfficiencyPpm,
                structureLevel: structure.level + 1, kind: definition.kind, itemKey, quantity: 1 });
              return { cost: next.cost, durationMs: next.durationMs };
            })()
          : null } : {}),
        ...(input.includeRequirements ? {productionRequirements:{
          minimumLevel:definition.minimumLevel,ruleVersion:itemRuleVersion,
          ...('blueprint' in definition ? {blueprint:{type:definition.blueprint,satisfied:(blueprintIntegrationLevels[definition.blueprint]??0)>=1}} : {})
        }} : {}),
        available: maximumQuantity > 0,
        maximumQuantity,
        requirementGaps,
        disabledReason: validation.ok
          ? capacityDisabledReason
            ?? (itemKey === "carrierVoid" && voidMaximum === 0 ? "INSUFFICIENT_VOID_CRYSTALS" as const : null)
          : validation.code,
        unitCost: quote.cost,
        unitDurationMs: quote.durationMs
      }];
    })
  ),
    ...input.structures.filter((structure) => structure.type === "laboratory").flatMap((structure) =>
      Object.entries(structureFunctionContentForVersion(configuredRuleVersion).definitions)
        .filter(([key, definition]) => definition.kind === "researchBlueprint" && isOriginalProductionItem(key))
        .flatMap(([itemKey]) => {
          const blueprint = itemKey as BlueprintType;
          const status = blueprintIntegrations[blueprint];
          if(status && blueprintSlots.find(b=>b.blueprintType===blueprint)?.structureId!==structure.id)return [];
          const kind = status && status !== "certifying" ? "adaptBlueprint" : "certifyBlueprint";
          const itemRuleVersion = persistedRuleVersionForRequest(
            { kind, itemKey: blueprint }, configuredRuleVersion, technologyRows, integrationRows
          );
          const { definitions } = structureFunctionContentForVersion(itemRuleVersion);
          const definition = definitions[blueprint];
          const command = { kind, itemKey: itemKey as keyof typeof structureFunctionItems, quantity: 1 } as Parameters<typeof validateStructureFunctionCommand>[0]["command"];
          const validation = validateStructureFunctionCommand({
            structureType: "laboratory",
            structureLevel: structure.level,
            hasActiveJob: hasActiveHeadquartersRemoval
              || activeConstructionStructureIds.has(structure.id)
              || (activeJobsByStructure.get(structure.id)?.length ?? 0) > 0,
            isCitadelPlanet: input.planet.planetType === "citadel",
            researchedBlueprints,
            blueprintItemCounts,
            blueprintIntegrations,
            blueprintIntegrationLevels,
            blueprintIntegrationCount: blueprintSlots.filter(b=>b.structureId===structure.id).length,
            technologyLevels,
            technologyAssignments,
            technologySlots: technologyRows.map((technology) => ({
              type: technology.type as PlanetTechnologyType,
              structureId: technology.structureId,
              slotIndex: technology.slotIndex
            })),
            structureId: structure.id,
            ruleVersion: itemRuleVersion,
            command
          });
          const nextBlueprintLevel = kind === "adaptBlueprint" ? (blueprintIntegrationLevels[blueprint] ?? 0) + 1 : undefined;
          const batchQuote = {
            structureLevel: structure.level, speciesEfficiencyPpm, ruleVersion: itemRuleVersion,
            localEfficiencyPpm: combinePlanetAndLocalEfficiencyPpm(
              10_000,
              kind,
              input.planet.efficiency
            ), engineeringDurationMultiplierPpm: commanderModifiers.engineeringDurationMultiplierPpm,
            targetLevel: nextBlueprintLevel
          };
          const quote = quoteAdjustedStructureFunction({
            ...command,
            ...batchQuote
          });
          const requirementGaps: RequirementGap[] = [];
          if (structure.level < definition.minimumLevel) requirementGaps.push({
            kind: "level", subject: "structure", current: structure.level, required: definition.minimumLevel
          });
          if (!validation.ok && validation.code === "TECHNOLOGY_LEVEL_CAP" && nextBlueprintLevel && nextBlueprintLevel <= 10) {
            const stage = structureFunctionContentForVersion("slice-structure-function-5").rules.laboratory.stages.find(s => s.technologyLevelCap >= nextBlueprintLevel);
            if (stage) requirementGaps.push({kind:"level",subject:"laboratory",current:structure.level,required:stage.minimumLevel});
          }
          if (kind === "certifyBlueprint" && (blueprintItemCounts[blueprint] ?? 0) < 1) requirementGaps.push({ kind: "blueprint", blueprint });
          const inventory = { metal: economy.inventoryMetal, gas: economy.inventoryGas, crystal: economy.inventoryCrystal };
          for (const resource of ["metal", "gas", "crystal"] as const) {
            if (inventory[resource] < quote.cost[resource]) requirementGaps.push({
              kind: "resource", resource, current: inventory[resource], required: quote.cost[resource]
            });
          }
          if (!validation.ok && validation.code === "STRUCTURE_FUNCTION_BUSY") requirementGaps.push({ kind: "slot", current: 0, required: 1 });
          const available = validation.ok && requirementGaps.length === 0;
          return [{
            structureId: structure.id,
            kind,
            itemKey: itemKey as keyof typeof structureFunctionItems,
            ...(input.includeRequirements ? {batchQuote} : {}),
            available,
            maximumQuantity: available ? 1 : 0,
            requirementGaps,
            disabledReason: validation.ok ? null : validation.code,
            unitCost: quote.cost,
            unitDurationMs: quote.durationMs,
            ...(input.includeRequirements ? {blueprintLevel: blueprintIntegrationLevels[blueprint] ?? 0, nextBlueprintLevel} : {})
          }];
        })
    )
  ];
  const modifiers = calculatePlanetStructureModifiers({
    structures: input.structures.map((structure) => ({
      type: structure.type as StructureType,
      level: structure.level
    })),
    technologies: technologyLevels,
    bargainingMultiplierPpm: commanderModifiers.bargainingMultiplierPpm
  });
  const godstones = {
    redGodstone: 0,
    yellowGodstone: 0,
    blueGodstone: 0
  };
  for (const row of godstoneRows) {
    if (row.type in godstones) godstones[row.type as keyof typeof godstones] = row.count;
  }

  return {
    functionJobs: [...visibleJobRows, ...terminalJobRows]
      .filter((job) => job.kind !== "researchBlueprint")
      .map(mapJob),
    functionOptions,
    technologies: technologyRows.map((technology) => ({
      type: technology.type as PlanetTechnologyType,
      level: technology.level,
      structureId: technology.structureId,
      slotIndex: technology.slotIndex
    })),
    blueprints: researchedBlueprints,
    blueprintItems: blueprintItemRows.filter(item => item.count > 0).map(item => ({ type: item.type as BlueprintType, count: item.count })),
    blueprintIntegrations: blueprintSlots.map((integration) => ({
      blueprintType: integration.blueprintType as BlueprintType,
      structureId: integration.structureId,
      slotIndex: integration.slotIndex,
      status: integration.status as "certifying" | "certified" | "adapting" | "adapted",
      efficiencyBonusPpm: integration.efficiencyBonusPpm,
      level: integration.level ?? (integration.status === "certifying" ? 0 : 1 + integration.efficiencyBonusPpm / 100)
    })),
    scanMission: visibleMissionRows[0] ? scanMissionFromRow(visibleMissionRows[0]) : null,
    godstones,
    forces: {
      troops: garrison?.troops ?? 0,
      spyDrones: garrison?.spyDrones ?? 0,
      ships: Object.fromEntries(garrisonShipRows.map((ship) => [ship.shipModel, ship.count])),
      stationedFleets: stationed.map((fleet) => ({
        id: fleet.id,
        ownerId: fleet.ownerId,
        ownerName: ownerNameById.get(fleet.ownerId) ?? fleet.ownerId,
        ...(fleet.name ? { name: fleet.name } : {}),
        carrierModel: fleet.carrierModel,
        troops: fleet.troops,
        ships: Object.fromEntries(
          (shipsByFleet.get(fleet.id) ?? []).map((ship) => [ship.shipModel, ship.count])
        )
      }))
    },
    extractorProduction: calculateStoredPlanetProductionContributions({
      planet: input.planet,
      ownerSpecies: owner.species,
      structures: input.structures,
      ruleVersion: normalizePlanetEconomyRuleVersion(economy?.economyRuleVersion),
      technologies: technologyLevels,
      resourceSpecialistLevels: {
        metalSpecialist: commanderSkillLevels.metalSpecialist,
        gasSpecialist: commanderSkillLevels.gasSpecialist,
        crystalSpecialist: commanderSkillLevels.crystalSpecialist
      }
    }),
    modifiers,
    ...(input.includeRequirements ? {structureDetails:input.structures.map(structure=>({
      structureId:structure.id,
      nextModifiers:structure.level>=maximumStructureLevel(structure.type as StructureType)?null:calculatePlanetStructureModifiers({
        structures:input.structures.map(row=>({type:row.type as StructureType,level:row.level+(row.id===structure.id?1:0)})),
        technologies:technologyLevels,
        bargainingMultiplierPpm:commanderModifiers.bargainingMultiplierPpm
      })
    }))} : {})
  };
}

type TradeResource = ResourceTradeRequest["soldResource"];

export async function removePlanetTechnology(
  database: Database,
  input: {
    actorId: string;
    planetId: string;
    technologyType: PlanetTechnologyType;
    idempotencyKey: string;
    removedAt: Date;
  }
): Promise<{ removed: true }> {
  return database.orm.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${input.idempotencyKey}, 0))`);
    const requestFingerprint = fingerprint(["remove-technology", input.planetId, input.technologyType]);
    const [processed] = await tx.select().from(processedCommands)
      .where(eq(processedCommands.idempotencyKey, input.idempotencyKey));
    if (processed) {
      if (processed.actorId !== input.actorId
        || processed.responseVersion !== "planet-technology-remove-1"
        || processed.response.requestFingerprint !== requestFingerprint
        || !isRecord(processed.response.result)
        || processed.response.result.removed !== true) commandError("IDEMPOTENCY_CONFLICT");
      return { removed: true };
    }
    const planet = await lockOwnedPlanet(tx, input.actorId, input.planetId);
    const [technology] = await tx.select().from(planetTechnologies).where(and(
      eq(planetTechnologies.planetId, input.planetId),
      eq(planetTechnologies.type, input.technologyType)
    )).for("update");
    if (!technology) commandError("TECHNOLOGY_NOT_FOUND", 404);
    const [activeJob] = await tx.select({ id: structureFunctionJobs.id })
      .from(structureFunctionJobs).where(and(
        eq(structureFunctionJobs.planetId, input.planetId),
        eq(structureFunctionJobs.structureId, technology.structureId),
        inArray(structureFunctionJobs.status, ["scheduled", "resolving"])
      )).for("update");
    if (activeJob) commandError("TECHNOLOGY_BUSY");
    await tx.delete(planetTechnologies).where(and(
      eq(planetTechnologies.planetId, input.planetId),
      eq(planetTechnologies.type, input.technologyType)
    ));
    await refreshLockedPlanetEconomyRates(tx, {
      planet,
      ownerId: input.actorId,
      now: input.removedAt
    });
    const result = { removed: true as const };
    await tx.insert(processedCommands).values({
      idempotencyKey: input.idempotencyKey,
      actorId: input.actorId,
      responseVersion: "planet-technology-remove-1",
      response: { requestFingerprint, result }
    });
    await appendGameEvent(tx, toGameEventEnvelope({
      id: createGameEventId(),
      type: "planet.changed",
      entityId: input.planetId,
      eventVersion: "planet-changed-1",
      payload: { planetId: input.planetId }
    }));
    return result;
  });
}

export async function removePlanetBlueprintIntegration(
  database: Database,
  input: {
    actorId: string;
    planetId: string;
    blueprintType: BlueprintType;
    idempotencyKey: string;
    removedAt: Date;
  }
): Promise<{ removed: true }> {
  return database.orm.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${input.idempotencyKey}, 0))`);
    const requestFingerprint = fingerprint(["remove-blueprint-integration", input.planetId, input.blueprintType]);
    const [processed] = await tx.select().from(processedCommands)
      .where(eq(processedCommands.idempotencyKey, input.idempotencyKey));
    if (processed) {
      if (processed.actorId !== input.actorId
        || processed.responseVersion !== "planet-blueprint-integration-remove-1"
        || processed.response.requestFingerprint !== requestFingerprint
        || !isRecord(processed.response.result)
        || processed.response.result.removed !== true) commandError("IDEMPOTENCY_CONFLICT");
      return { removed: true };
    }

    await lockOwnedPlanet(tx, input.actorId, input.planetId);
    const [integration] = await tx.select().from(planetBlueprintIntegrations).where(and(
      eq(planetBlueprintIntegrations.planetId, input.planetId),
      eq(planetBlueprintIntegrations.blueprintType, input.blueprintType)
    )).for("update");
    if (!integration) commandError("BLUEPRINT_INTEGRATION_NOT_FOUND", 404);

    const [activeJob] = await tx.select({ id: structureFunctionJobs.id })
      .from(structureFunctionJobs).where(and(
        eq(structureFunctionJobs.planetId, input.planetId),
        eq(structureFunctionJobs.itemKey, input.blueprintType),
        inArray(structureFunctionJobs.kind, ["certifyBlueprint", "adaptBlueprint"]),
        inArray(structureFunctionJobs.status, ACTIVE_DEVELOPMENT_JOB_STATUSES)
      )).for("update");
    if (activeJob || integration.status === "certifying" || integration.status === "adapting") {
      commandError("BLUEPRINT_INTEGRATION_BUSY");
    }

    await tx.delete(planetBlueprintIntegrations).where(and(
      eq(planetBlueprintIntegrations.planetId, input.planetId),
      eq(planetBlueprintIntegrations.blueprintType, input.blueprintType)
    ));
    const result = { removed: true as const };
    await tx.insert(processedCommands).values({
      idempotencyKey: input.idempotencyKey,
      actorId: input.actorId,
      responseVersion: "planet-blueprint-integration-remove-1",
      response: { requestFingerprint, result }
    });
    await appendGameEvent(tx, toGameEventEnvelope({
      id: createGameEventId(),
      type: "planet.changed",
      entityId: input.planetId,
      eventVersion: "planet-changed-1",
      payload: { planetId: input.planetId }
    }));
    return result;
  });
}

function inventoryFromEconomy(economy: typeof planetEconomies.$inferSelect) {
  return {
    metal: economy.inventoryMetal,
    gas: economy.inventoryGas,
    crystal: economy.inventoryCrystal
  };
}

function capacityFromEconomy(economy: typeof planetEconomies.$inferSelect) {
  return {
    metal: economy.capacityMetal,
    gas: economy.capacityGas,
    crystal: economy.capacityCrystal
  };
}

export async function tradePlanetResources(
  database: Database,
  input: {
    actorId: string;
    planetId: string;
    request: ResourceTradeRequest;
    submittedAt: Date;
  }
) {
  return database.orm.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${input.request.idempotencyKey}, 0))`);
    const requestFingerprint = fingerprint([
      "trade",
      input.planetId,
      input.request.soldResource,
      input.request.boughtResource,
      input.request.soldAmount
    ]);
    const [processed] = await tx.select().from(processedCommands)
      .where(eq(processedCommands.idempotencyKey, input.request.idempotencyKey));
    if (processed) {
      if (processed.actorId !== input.actorId
        || processed.responseVersion !== "planet-resource-trade-1"
        || processed.response.requestFingerprint !== requestFingerprint
        || !isRecord(processed.response.result)) commandError("IDEMPOTENCY_CONFLICT");
      return processed.response.result as {
        soldResource: TradeResource;
        boughtResource: TradeResource;
        soldAmount: number;
        boughtAmount: number;
        yieldPpm: number;
        tradeRate?: ResourceTradeRequest["tradeRate"];
        inventory: { metal: number; gas: number; crystal: number };
      };
    }

    const planet = await lockOwnedPlanet(tx, input.actorId, input.planetId);
    const economy = await accrueLockedPlanetEconomy(tx, planet.id, input.submittedAt);
    const tradeCenters = await tx.select().from(planetStructures).where(and(
      eq(planetStructures.planetId, planet.id),
      eq(planetStructures.type, "storageTradeCenter")
    )).for("update");
    const tradeCenterLevels = tradeCenters.reduce((sum, center) => sum + center.level, 0);
    if (tradeCenterLevels === 0) commandError("TRADE_CENTER_REQUIRED");
    const commanderModifiers = await readActorCommanderModifiers(tx, input.actorId);
    const quote = quoteResourceTrade({
      tradeCenterLevels,
      bargainingMultiplierPpm: commanderModifiers.bargainingMultiplierPpm,
      soldResource: input.request.soldResource,
      boughtResource: input.request.boughtResource,
      soldAmount: input.request.soldAmount
    });
    const offered = input.request.tradeRate;
    if (!offered || offered.ruleVersion !== quote.tradeRate.ruleVersion
      || offered.numerator !== quote.tradeRate.numerator
      || offered.denominator !== quote.tradeRate.denominator) commandError("TRADE_QUOTE_STALE");
    const boughtAmount = quote.boughtAmount;
    const inventory = inventoryFromEconomy(economy);
    const capacity = capacityFromEconomy(economy);
    if (inventory[input.request.soldResource] < input.request.soldAmount) {
      commandError("INSUFFICIENT_RESOURCES");
    }
    if (inventory[input.request.boughtResource] + boughtAmount
      > capacity[input.request.boughtResource]) {
      commandError("RESOURCE_CAPACITY_EXCEEDED");
    }
    inventory[input.request.soldResource] -= input.request.soldAmount;
    inventory[input.request.boughtResource] += boughtAmount;
    await tx.update(planetEconomies).set({
      inventoryMetal: inventory.metal,
      inventoryGas: inventory.gas,
      inventoryCrystal: inventory.crystal,
      stateVersion: sql`${planetEconomies.stateVersion} + 1`
    }).where(eq(planetEconomies.planetId, planet.id));
    const result = {
      soldResource: input.request.soldResource,
      boughtResource: input.request.boughtResource,
      soldAmount: input.request.soldAmount,
      boughtAmount,
      yieldPpm: quote.yieldPpm,
      tradeRate: quote.tradeRate,
      inventory
    };
    await tx.insert(processedCommands).values({
      idempotencyKey: input.request.idempotencyKey,
      actorId: input.actorId,
      responseVersion: "planet-resource-trade-1",
      response: { requestFingerprint, result }
    });
    await appendGameEvent(tx, toGameEventEnvelope({
      id: createGameEventId(),
      type: "planet.changed",
      entityId: planet.id,
      eventVersion: "planet-changed-1",
      payload: { planetId: planet.id }
    }));
    return result;
  });
}
