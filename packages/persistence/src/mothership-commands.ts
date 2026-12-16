import { createGameEventId } from "./game-events.js";
import { randomUUID } from "node:crypto";
import { enqueueShieldVisitors } from "./dispatch-shield.js";
import {
  MOTHERSHIP_MODULE_TYPES,
  mothershipRules
} from "@gofa/content/mothership-rules";
import { BLUEPRINT_TYPES, isOriginalProductionItem } from "@gofa/content/structure-function-rules";
import {
  MothershipPrivateSnapshotSchema,
  type HarborPosture,
  type MothershipPrivateSnapshot,
  type RequirementGap
} from "@gofa/contracts";
import {
  dockFleet,
  endShield,
  jumpMothership,
  mothershipBlueprintDurationPpm,
  mothershipBlueprintMinimumLevel,
  mothershipBlueprintQueueCount,
  mothershipCapacityForLevel,
  prepareShield,
  quoteMothershipBlueprintResearch,
  quoteMothershipUpgrade,
  reconcileMothershipShieldAt,
  type DockableFleet,
  type MothershipState
} from "@gofa/domain";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { Database } from "./db.js";
import { hasCurrentJobLease } from "./due-jobs.js";
import type { DatabaseTransaction } from "./fleet-travel.js";
import { appendGameEvent, appendGameEvents, toGameEventEnvelope } from "./game-events.js";
import { ACTIVE_DEVELOPMENT_JOB_STATUSES } from "./development-job-lifecycle.js";
import {
  battleEngagements,
  dueJobs,
  fleetOrders,
  fleets,
  fleetShips,
  mothershipBlueprintJobs,
  mothershipRefitJobs,
  motherships,
  planets,
  playerBlueprintItems,
  playerBlueprints,
  playerVoidCrystals,
  processedCommands
} from "./schema.js";

type MothershipRow = typeof motherships.$inferSelect;
type FleetRow = typeof fleets.$inferSelect;
type StableMothershipErrorCode =
  | "MOTHERSHIP_BLUEPRINT_RESEARCH_DISABLED"
  | "MOTHERSHIP_NOT_ANCHORED"
  | "MOTHERSHIP_SOURCE_NOT_OWNED"
  | "MOTHERSHIP_DESTINATION_SAME"
  | "MOTHERSHIP_DESTINATION_NOT_OWNED"
  | "MOTHERSHIP_SOURCE_IN_COMBAT"
  | "MOTHERSHIP_DESTINATION_IN_COMBAT"
  | "MOTHERSHIP_ACTIVE_COMBAT"
  | "MOTHERSHIP_JUMP_COOLDOWN"
  | "MOTHERSHIP_HARBOR_CAPACITY"
  | "MOTHERSHIP_HARBOR_STORAGE_ONLY"
  | "MOTHERSHIP_ILLEGAL_FLEET_STATE"
  | "MOTHERSHIP_SHIELD_RESTRICTED"
  | "MOTHERSHIP_STALE_VERSION"
  | "MOTHERSHIP_REFIT_BUSY"
  | "MOTHERSHIP_REFIT_NOT_FOUND"
  | "MOTHERSHIP_REFIT_NOT_CANCELLABLE"
  | "MOTHERSHIP_REFIT_NOT_ACCELERATABLE"
  | "MOTHERSHIP_MODULE_MAX_LEVEL"
  | "MOTHERSHIP_MODULE_EXCEEDS_CORE"
  | "INSUFFICIENT_RESOURCES"
  | "INSUFFICIENT_GODSTONES"
  | "INSUFFICIENT_CREDITS"
  | "MOTHERSHIP_BLUEPRINT_QUEUE_FULL"
  | "MOTHERSHIP_BLUEPRINT_MODULE_LEVEL_REQUIRED"
  | "MOTHERSHIP_BLUEPRINT_ITEM_REQUIRED"
  | "MOTHERSHIP_BLUEPRINT_ALREADY_RESEARCHED"
  | "MOTHERSHIP_BLUEPRINT_TARGET_ACTIVE"
  | "MOTHERSHIP_BLUEPRINT_NOT_FOUND"
  | "MOTHERSHIP_BLUEPRINT_NOT_CANCELLABLE"
  | "MOTHERSHIP_BLUEPRINT_NOT_ACCELERATABLE"
  | "IDEMPOTENCY_CONFLICT";

type CommandInput = {
  actorId: string;
  expectedVersion: number;
  idempotencyKey: string;
  now: Date;
};

type CommandResult = { snapshot: MothershipPrivateSnapshot; replayed: boolean };

export class MothershipCommandError extends Error {
  public readonly retryable: boolean;

  public constructor(
    public readonly statusCode: number,
    public readonly code: StableMothershipErrorCode,
    message: string,
    retryable = false
  ) {
    super(message);
    this.name = "MothershipCommandError";
    this.retryable = retryable;
  }
}

function fail(
  code: StableMothershipErrorCode,
  message: string,
  retryable = false
): never {
  throw new MothershipCommandError(409, code, message, retryable);
}

function mapDomainError(code: string): never {
  switch (code) {
    case "HARBOR_ACTIVE_COMBAT":
      return fail("MOTHERSHIP_ACTIVE_COMBAT", "Mothership anchorage is in active combat", true);
    case "HARBOR_CAPACITY_EXCEEDED":
      return fail("MOTHERSHIP_HARBOR_CAPACITY", "Mothership harbor capacity is exceeded");
    case "HARBOR_FLEET_NOT_OWNED":
    case "HARBOR_FLEET_NOT_AT_ANCHORAGE":
    case "HARBOR_FLEET_NOT_IDLE":
      return fail("MOTHERSHIP_ILLEGAL_FLEET_STATE", "Fleet cannot enter the mothership harbor");
    case "SHIELD_COOLDOWN":
    case "SHIELD_ALREADY_ACTIVE":
      return fail("MOTHERSHIP_SHIELD_RESTRICTED", "Mothership shield cannot change state", true);
    case "MOTHERSHIP_JUMP_COOLDOWN":
      return fail("MOTHERSHIP_JUMP_COOLDOWN", "Mothership jump is on cooldown", true);
    case "MOTHERSHIP_NOT_ANCHORED":
    case "MOTHERSHIP_SOURCE_NOT_OWNED":
    case "MOTHERSHIP_DESTINATION_SAME":
    case "MOTHERSHIP_DESTINATION_NOT_OWNED":
    case "MOTHERSHIP_SOURCE_IN_COMBAT":
    case "MOTHERSHIP_DESTINATION_IN_COMBAT":
      return fail(code, "Mothership command is no longer valid");
    default:
      throw new Error(`Unhandled mothership domain error: ${code}`);
  }
}

function locationFrom(row: MothershipRow): MothershipState["location"] {
  if (row.state === "anchored") {
    if (!row.anchoragePlanetId) throw new Error(`Anchored mothership has no planet: ${row.ownerId}`);
    return { kind: "anchored", anchoragePlanetId: row.anchoragePlanetId };
  }
  if (row.state === "jumping" || row.state === "evacuating"
    || row.state === "evacuation_wait" || row.state === "exiled") {
    return { kind: row.state };
  }
  throw new Error(`Unknown mothership state: ${row.state}`);
}

function shieldFrom(row: MothershipRow): MothershipState["shield"] {
  if (row.shieldState === "preparing") {
    if (!row.shieldActivatesAt) throw new Error(`Preparing shield has no activation time: ${row.ownerId}`);
    return { kind: "preparing", activatesAtMs: row.shieldActivatesAt.getTime() };
  }
  if (row.shieldState === "active") {
    if (!row.shieldEndsAt) throw new Error(`Active shield has no end time: ${row.ownerId}`);
    return { kind: "active", endsAtMs: row.shieldEndsAt.getTime() };
  }
  return { kind: "inactive", cooldownEndsAtMs: row.shieldCooldownEndsAt?.getTime() ?? null };
}

function stateFrom(row: MothershipRow, usedBerthPoints: number, nowMs: number): MothershipState {
  return {
    ownerId: row.ownerId,
    coreLevel: row.coreLevel,
    harborLevel: row.harborLevel,
    shieldLevel: row.shieldLevel,
    location: locationFrom(row),
    jumpCooldownEndsAtMs: row.jumpCooldownEndsAt?.getTime() ?? null,
    harbor: {
      posture: "sheltered",
      pendingTransition: null,
      usedBerthPoints
    },
    shield: reconcileMothershipShieldAt(shieldFrom(row), nowMs),
    recoveryProtectionEndsAtMs: row.recoveryProtectionEndsAt?.getTime() ?? null
  };
}

export async function readMothershipSnapshotInTransaction(
  tx: DatabaseTransaction,
  row: MothershipRow,
  now: Date
): Promise<MothershipPrivateSnapshot> {
  const docked = await tx
    .select()
    .from(fleets)
    .where(eq(fleets.harborOwnerId, row.ownerId))
    .orderBy(asc(fleets.id));
  const shipRows = docked.length === 0
    ? []
    : await tx
        .select()
        .from(fleetShips)
        .where(inArray(fleetShips.fleetId, docked.map((fleet) => fleet.id)))
        .orderBy(asc(fleetShips.fleetId), asc(fleetShips.shipModel));
  const shipsByFleet = Map.groupBy(shipRows, (ship) => ship.fleetId);
  const refitRows = await tx.select().from(mothershipRefitJobs)
    .where(and(
      eq(mothershipRefitJobs.ownerId, row.ownerId),
      inArray(mothershipRefitJobs.status, [...ACTIVE_DEVELOPMENT_JOB_STATUSES])
    ))
    .orderBy(asc(mothershipRefitJobs.submittedAt), asc(mothershipRefitJobs.id));
  const blueprintItemRows = await tx.select().from(playerBlueprintItems)
    .where(eq(playerBlueprintItems.playerId, row.ownerId))
    .orderBy(asc(playerBlueprintItems.type));
  const blueprintRows = await tx.select().from(playerBlueprints)
    .where(eq(playerBlueprints.playerId, row.ownerId))
    .orderBy(asc(playerBlueprints.type));
  const blueprintJobRows = await tx.select().from(mothershipBlueprintJobs)
    .where(and(
      eq(mothershipBlueprintJobs.ownerId, row.ownerId),
      inArray(mothershipBlueprintJobs.status, [...ACTIVE_DEVELOPMENT_JOB_STATUSES])
    ))
    .orderBy(asc(mothershipBlueprintJobs.completesAt), asc(mothershipBlueprintJobs.id));
  const state = stateFrom(
    row,
    docked.reduce((total, fleet) => total + (fleet.harborBerthCost ?? 0), 0),
    now.getTime()
  );
  const moduleLevels = {
    core: row.coreLevel,
    harbor: row.harborLevel,
    shield: row.shieldLevel,
    defenseSupport: row.defenseSupportLevel,
    blueprintResearch: row.blueprintResearchLevel
  } as const;
  const quotes = MOTHERSHIP_MODULE_TYPES.flatMap((moduleType) => {
    if (moduleType === "blueprintResearch") return [];
    const currentLevel = moduleLevels[moduleType];
    if (currentLevel >= mothershipRules.maximumLevel
      || (moduleType !== "core" && currentLevel >= row.coreLevel)) return [];
    return [quoteMothershipUpgrade({ moduleType, currentLevel, coreLevel: row.coreLevel })];
  });
  const blueprintItems = blueprintItemRows
    .filter((item) => item.count > 0)
    .map((item) => ({ type: item.type, count: item.count }));
  const [voidInventory] = await tx.select({count:playerVoidCrystals.count}).from(playerVoidCrystals)
    .where(eq(playerVoidCrystals.playerId,row.ownerId));
  const blueprints = blueprintRows.map((blueprint) => blueprint.type);
  const queueCapacity = mothershipBlueprintQueueCount(row.blueprintResearchLevel);
  const durationPpm = mothershipBlueprintDurationPpm(row.blueprintResearchLevel);
  const blueprintItemCountByType = new Map(
    blueprintItemRows.map((item) => [item.type, item.count])
  );
  const permanentBlueprints = new Set(blueprintRows.map((blueprint) => blueprint.type));
  const activeBlueprintTargets = new Set(blueprintJobRows.map((job) => job.blueprintType));
  const blueprintOptions = BLUEPRINT_TYPES.filter(isOriginalProductionItem).map((blueprintType) => {
    const minimumModuleLevel = mothershipBlueprintMinimumLevel(blueprintType);
    const quote = quoteMothershipBlueprintResearch({
      blueprintType,
      moduleLevel: Math.max(row.blueprintResearchLevel, minimumModuleLevel)
    });
    const disabledReason = permanentBlueprints.has(blueprintType)
      ? "BLUEPRINT_ALREADY_RESEARCHED" as const
      : activeBlueprintTargets.has(blueprintType)
        ? "BLUEPRINT_TARGET_ACTIVE" as const
        : row.blueprintResearchLevel < minimumModuleLevel
          ? "BLUEPRINT_MODULE_LEVEL_REQUIRED" as const
          : blueprintJobRows.length >= queueCapacity
            ? "BLUEPRINT_QUEUE_FULL" as const
            : (blueprintItemCountByType.get(blueprintType) ?? 0) <= 0
              ? "BLUEPRINT_ITEM_REQUIRED" as const
              : null;
    const requirementGaps: RequirementGap[] = [];
    if (row.blueprintResearchLevel < minimumModuleLevel) {
      requirementGaps.push({
        kind: "level",
        subject: "module",
        current: row.blueprintResearchLevel,
        required: minimumModuleLevel
      });
    }
    if (!permanentBlueprints.has(blueprintType)
      && !activeBlueprintTargets.has(blueprintType)
      && (blueprintItemCountByType.get(blueprintType) ?? 0) <= 0) {
      requirementGaps.push({ kind: "blueprint", blueprint: blueprintType });
    }
    if (activeBlueprintTargets.has(blueprintType)) {
      requirementGaps.push({ kind: "slot", current: 0, required: 1 });
    } else if (blueprintJobRows.length >= queueCapacity) {
      requirementGaps.push({
        kind: "slot",
        current: Math.max(0, queueCapacity - blueprintJobRows.length),
        required: 1
      });
    }
    const maximumQuantity = disabledReason === null ? 1 : 0;
    return {
      blueprintType,
      minimumModuleLevel,
      available: maximumQuantity > 0,
      maximumQuantity,
      requirementGaps,
      disabledReason,
      durationMs: quote.durationMs
    };
  });
  return MothershipPrivateSnapshotSchema.parse({
    version: "mothership-2",
    stateVersion: row.stateVersion,
    serverNow: now.toISOString(),
    ownerId: row.ownerId,
    coreLevel: row.coreLevel,
    modules: {
      harborLevel: row.harborLevel,
      shieldLevel: row.shieldLevel,
      defenseSupportLevel: row.defenseSupportLevel,
      blueprintResearchLevel: row.blueprintResearchLevel
    },
    location: state.location.kind === "anchored"
      ? { kind: "anchored", anchoragePlanetId: state.location.anchoragePlanetId }
      : { kind: state.location.kind },
    jumpCooldownEndsAt: row.jumpCooldownEndsAt?.toISOString() ?? null,
    harbor: {
      posture: state.harbor.posture,
      capacityBerthPoints: mothershipCapacityForLevel(row.harborLevel),
      usedBerthPoints: state.harbor.usedBerthPoints,
      pendingTransition: state.harbor.pendingTransition
        ? {
            targetPosture: state.harbor.pendingTransition.targetPosture,
            completesAt: new Date(state.harbor.pendingTransition.dueAtMs).toISOString()
          }
        : null,
      fleets: docked.map((fleet) => ({
        id: fleet.id,
        ...(fleet.name ? { name: fleet.name } : {}),
        carrierModel: fleet.carrierModel,
        berthCost: fleet.harborBerthCost,
        ships: Object.fromEntries(
          (shipsByFleet.get(fleet.id) ?? []).map((ship) => [ship.shipModel, ship.count])
        ),
        troops: fleet.troops
      }))
    },
    shield: state.shield.kind === "inactive"
      ? {
          kind: "inactive",
          cooldownEndsAt: state.shield.cooldownEndsAtMs === null
            ? null
            : new Date(state.shield.cooldownEndsAtMs).toISOString()
        }
      : state.shield.kind === "preparing"
        ? { kind: "preparing", activatesAt: new Date(state.shield.activatesAtMs).toISOString() }
        : { kind: "active", endsAt: new Date(state.shield.endsAtMs).toISOString() },
    recoveryProtectionEndsAt: row.recoveryProtectionEndsAt?.toISOString() ?? null,
    refit: {
      activeJob: refitRows[0]
        ? {
            id: refitRows[0].id,
            moduleType: refitRows[0].moduleType,
            targetLevel: refitRows[0].targetLevel,
            status: refitRows[0].status,
            paidResources: refitRows[0].paidResources,
            paidGodstones: refitRows[0].paidGodstones,
            submittedAt: refitRows[0].submittedAt.toISOString(),
            completesAt: refitRows[0].completesAt.toISOString(),
            terminalAt: refitRows[0].terminalAt?.toISOString() ?? null,
            ruleVersion: refitRows[0].ruleVersion
          }
        : null,
      quotes
    },
    blueprintItems,
    voidCrystals: voidInventory?.count ?? 0,
    blueprints,
    blueprintResearch: {
      queueCapacity,
      durationPpm,
      jobs: blueprintJobRows.map((job) => ({
        id: job.id,
        blueprintType: job.blueprintType,
        status: job.status,
        submittedAt: job.submittedAt.toISOString(),
        completesAt: job.completesAt.toISOString(),
        terminalAt: job.terminalAt?.toISOString() ?? null,
        ruleVersion: job.ruleVersion
      })),
      options: []
    }
  });
}

async function lockMothership(
  tx: DatabaseTransaction,
  actorId: string
): Promise<MothershipRow> {
  const [row] = await tx
    .select()
    .from(motherships)
    .where(eq(motherships.ownerId, actorId))
    .for("update");
  if (!row) return fail("MOTHERSHIP_NOT_ANCHORED", "Mothership not found");
  return row;
}

async function lockFleets(
  tx: DatabaseTransaction,
  ownerId: string,
  extraFleetIds: readonly string[] = []
): Promise<FleetRow[]> {
  const dockedIds = await tx
    .select({ id: fleets.id })
    .from(fleets)
    .where(eq(fleets.harborOwnerId, ownerId));
  const ids = [...new Set([...dockedIds.map((fleet) => fleet.id), ...extraFleetIds])].sort();
  if (ids.length === 0) return [];
  return tx
    .select()
    .from(fleets)
    .where(inArray(fleets.id, ids))
    .orderBy(asc(fleets.id))
    .for("update");
}

async function lockPlanetsAndCombat(
  tx: DatabaseTransaction,
  planetIds: readonly string[]
): Promise<{
  planets: (typeof planets.$inferSelect)[];
  activePlanetIds: Set<string>;
}> {
  const ids = [...new Set(planetIds)].sort();
  if (ids.length === 0) return { planets: [], activePlanetIds: new Set() };
  const planetRows = await tx
    .select()
    .from(planets)
    .where(inArray(planets.id, ids))
    .orderBy(asc(planets.systemId), asc(planets.id))
    .for("update");
  const engagements = await tx
    .select()
    .from(battleEngagements)
    .where(inArray(battleEngagements.targetPlanetId, ids))
    .orderBy(asc(battleEngagements.targetPlanetId), asc(battleEngagements.id))
    .for("update");
  const orderIds = [...new Set(engagements.map((engagement) => engagement.orderId))].sort();
  if (orderIds.length > 0) {
    await tx
      .select()
      .from(fleetOrders)
      .where(inArray(fleetOrders.id, orderIds))
      .orderBy(asc(fleetOrders.id))
      .for("update");
  }
  return {
    planets: planetRows,
    activePlanetIds: new Set(
      engagements
        .filter((engagement) => engagement.status === "active")
        .map((engagement) => engagement.targetPlanetId)
    )
  };
}

async function lockOwnerJobs(tx: DatabaseTransaction, ownerId: string) {
  return tx
    .select()
    .from(dueJobs)
    .where(eq(dueJobs.entityId, ownerId))
    .orderBy(asc(dueJobs.kind), asc(dueJobs.id))
    .for("update");
}

async function scheduleOwnerJob(
  tx: DatabaseTransaction,
  lockedJobs: readonly (typeof dueJobs.$inferSelect)[],
  input: { kind: string; ownerId: string; dueAt: Date }
): Promise<void> {
  const existing = lockedJobs.find((job) => job.kind === input.kind);
  if (existing) {
    await tx.update(dueJobs).set({
      dueAt: input.dueAt,
      status: "scheduled",
      retryAfter: null,
      attempts: 0,
      leaseUntil: null
    }).where(eq(dueJobs.id, existing.id));
    return;
  }
  await tx.insert(dueJobs).values({
    id: randomUUID(),
    kind: input.kind,
    entityId: input.ownerId,
    dueAt: input.dueAt,
    status: "scheduled"
  });
}

async function resolveOwnerJob(
  tx: DatabaseTransaction,
  lockedJobs: readonly (typeof dueJobs.$inferSelect)[],
  kind: string
): Promise<void> {
  const ids = lockedJobs.filter((job) => job.kind === kind).map((job) => job.id);
  if (ids.length === 0) return;
  await tx.update(dueJobs).set({ status: "resolved", leaseUntil: null })
    .where(inArray(dueJobs.id, ids));
}

async function storeResult(
  tx: DatabaseTransaction,
  input: CommandInput,
  responseVersion: string,
  snapshot: MothershipPrivateSnapshot,
  changedFleetIds: readonly string[] = [],
  changed = true
): Promise<CommandResult> {
  if (changed) {
    await appendGameEvents(tx, [
      {
        id: createGameEventId(),
        type: "mothership.changed",
        entityId: input.actorId,
        eventVersion: "mothership-changed-1",
        payload: { ownerId: input.actorId }
      },
      ...changedFleetIds.map((fleetId) => ({
        id: createGameEventId(),
        type: "fleet.changed",
        entityId: fleetId,
        eventVersion: "fleet-changed-1",
        payload: { fleetId }
      }))
    ]);
  }
  await tx.insert(processedCommands).values({
    idempotencyKey: input.idempotencyKey,
    actorId: input.actorId,
    responseVersion,
    response: snapshot
  });
  return { snapshot, replayed: false };
}

async function beginCommand(
  tx: DatabaseTransaction,
  input: CommandInput,
  responseVersion: string
): Promise<CommandResult | null> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${input.idempotencyKey}, 0))`);
  const [processed] = await tx
    .select()
    .from(processedCommands)
    .where(eq(processedCommands.idempotencyKey, input.idempotencyKey));
  if (!processed) return null;
  if (processed.actorId !== input.actorId || processed.responseVersion !== responseVersion) {
    return fail("IDEMPOTENCY_CONFLICT", "Idempotency key is already in use");
  }
  return { snapshot: MothershipPrivateSnapshotSchema.parse(processed.response), replayed: true };
}

function assertVersion(row: MothershipRow, expectedVersion: number): void {
  if (row.stateVersion !== expectedVersion) {
    fail("MOTHERSHIP_STALE_VERSION", "Mothership state version is stale", true);
  }
}

async function updatedMothership(
  tx: DatabaseTransaction,
  ownerId: string,
  values: Partial<typeof motherships.$inferInsert>
): Promise<MothershipRow> {
  const [row] = await tx.update(motherships).set({
    ...values,
    stateVersion: sql`${motherships.stateVersion} + 1`
  }).where(eq(motherships.ownerId, ownerId)).returning();
  if (!row) throw new Error(`Mothership disappeared during command: ${ownerId}`);
  return row;
}

export async function readMothershipSnapshot(
  database: Database,
  input: { actorId: string; now: Date }
): Promise<MothershipPrivateSnapshot> {
  return database.orm.transaction(async (tx) => {
    const [row] = await tx.select().from(motherships)
      .where(eq(motherships.ownerId, input.actorId));
    if (!row) return fail("MOTHERSHIP_NOT_ANCHORED", "Mothership not found");
    return readMothershipSnapshotInTransaction(tx, row, input.now);
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}

export async function dockFleetInHarbor(
  database: Database,
  input: CommandInput & { fleetId: string }
): Promise<CommandResult> {
  const responseVersion = "mothership-dock-1";
  return database.orm.transaction(async (tx) => {
    const replay = await beginCommand(tx, input, responseVersion);
    if (replay) return replay;
    const row = await lockMothership(tx, input.actorId);
    assertVersion(row, input.expectedVersion);
    const lockedFleets = await lockFleets(tx, input.actorId, [input.fleetId]);
    const fleet = lockedFleets.find((candidate) => candidate.id === input.fleetId);
    if (!fleet) return fail("MOTHERSHIP_ILLEGAL_FLEET_STATE", "Fleet not found");
    const anchorageId = row.anchoragePlanetId;
    const combat = await lockPlanetsAndCombat(tx, anchorageId ? [anchorageId] : []);
    const anchorage = combat.planets.find((planet) => planet.id === anchorageId);
    const lockedJobs = await lockOwnerJobs(tx, input.actorId);
    void lockedJobs;
    const shipRows = await tx.select().from(fleetShips).where(eq(fleetShips.fleetId, fleet.id));
    const ships = Object.fromEntries(shipRows.map((ship) => [ship.shipModel, ship.count]));
    const domainFleet: DockableFleet = {
      id: fleet.id,
      ownerId: fleet.ownerId,
      planetId: fleet.stationedPlanetId,
      status: fleet.status as DockableFleet["status"],
      carrierModel: fleet.carrierModel,
      fighters: ships.fighter ?? 0,
      bombers: ships.bomber ?? 0,
      troops: fleet.troops,
      unknownShips: Object.entries(ships)
        .filter(([model]) => model !== "fighter" && model !== "bomber")
        .reduce((total, [, count]) => total + count, 0)
    };
    const state = stateFrom(row, lockedFleets.reduce(
      (total, candidate) => total + (candidate.harborBerthCost ?? 0), 0
    ), input.now.getTime());
    const result = dockFleet({
      mothership: state,
      fleet: domainFleet,
      isAnchorageInCombat: anchorageId !== null && combat.activePlanetIds.has(anchorageId)
    });
    if (!result.ok) return mapDomainError(result.code);
    if (!anchorage) return fail("MOTHERSHIP_NOT_ANCHORED", "Mothership anchorage is unavailable");
    await tx.update(fleets).set({
      status: "docked",
      systemId: anchorage.systemId,
      stationedPlanetId: null,
      harborOwnerId: input.actorId,
      harborBerthCost: result.value.berthCost,
      harborRuleVersion: result.value.ruleVersion
    }).where(eq(fleets.id, fleet.id));
    const updated = await updatedMothership(tx, input.actorId, {});
    const snapshot = await readMothershipSnapshotInTransaction(tx, updated, input.now);
    return storeResult(tx, input, responseVersion, snapshot, [fleet.id]);
  }, { isolationLevel: "read committed" });
}

export async function undockFleetFromHarbor(
  database: Database,
  input: CommandInput & { fleetId: string }
): Promise<CommandResult> {
  const responseVersion = "mothership-undock-1";
  return database.orm.transaction(async (tx) => {
    const replay = await beginCommand(tx, input, responseVersion);
    if (replay) return replay;
    const row = await lockMothership(tx, input.actorId);
    assertVersion(row, input.expectedVersion);
    const lockedFleets = await lockFleets(tx, input.actorId, [input.fleetId]);
    const fleet = lockedFleets.find((candidate) => candidate.id === input.fleetId);
    const anchorageId = row.anchoragePlanetId;
    const combat = await lockPlanetsAndCombat(tx, anchorageId ? [anchorageId] : []);
    const anchorage = combat.planets.find((planet) => planet.id === anchorageId);
    await lockOwnerJobs(tx, input.actorId);
    if (!anchorageId || !anchorage) return fail("MOTHERSHIP_NOT_ANCHORED", "Mothership anchorage is unavailable");
    if (combat.activePlanetIds.has(anchorageId)) {
      return fail("MOTHERSHIP_ACTIVE_COMBAT", "Mothership anchorage is in active combat", true);
    }
    if (!fleet || fleet.ownerId !== input.actorId || fleet.status !== "docked"
      || fleet.harborOwnerId !== input.actorId) {
      return fail("MOTHERSHIP_ILLEGAL_FLEET_STATE", "Fleet is not docked in this harbor");
    }
    await tx.update(fleets).set({
      status: "idle",
      systemId: anchorage.systemId,
      stationedPlanetId: anchorage.id,
      harborOwnerId: null,
      harborBerthCost: null,
      harborRuleVersion: null
    }).where(eq(fleets.id, fleet.id));
    const updated = await updatedMothership(tx, input.actorId, {});
    const snapshot = await readMothershipSnapshotInTransaction(tx, updated, input.now);
    return storeResult(tx, input, responseVersion, snapshot, [fleet.id]);
  }, { isolationLevel: "read committed" });
}

// Retain the old command boundary so cached clients receive an explicit error.
export async function requestMothershipPosture(
  _database: Database,
  _input: CommandInput & { targetPosture: HarborPosture }
): Promise<CommandResult> {
  return fail("MOTHERSHIP_HARBOR_STORAGE_ONLY", "港内舰队自动参加防守，无需切换");
}

// Drain historical toggle jobs; harbor defense is now automatic regardless of this legacy field.
export async function completeHarborPostureTransition(
  database: Database,
  input: { ownerId: string; dueJobId: string; expectedLeaseUntil: Date; now: Date }
): Promise<MothershipPrivateSnapshot | null> {
  return database.orm.transaction(async tx => {
    // Legacy posture jobs still obey the worker lease fence: a stale worker
    // must not lock or read mothership domain state.
    const [leasePeek] = await tx.select().from(dueJobs)
      .where(eq(dueJobs.id,input.dueJobId));
    if (!leasePeek || leasePeek.kind !== "mothership_harbor_posture"
      || leasePeek.entityId !== input.ownerId
      || !hasCurrentJobLease(leasePeek,input.expectedLeaseUntil,input.now)) return null;

    const row = await lockMothership(tx,input.ownerId);
    const jobs = await lockOwnerJobs(tx,input.ownerId);
    const job = jobs.find(candidate => candidate.id === input.dueJobId);
    if (!job || job.kind !== "mothership_harbor_posture"
      || !hasCurrentJobLease(job,input.expectedLeaseUntil,input.now)) return null;
    const current = await updatedMothership(tx,row.ownerId,{
      harborPosture:"sheltered",pendingHarborPosture:null,harborPostureCompletesAt:null
    });
    await tx.update(dueJobs).set({status:"resolved",leaseUntil:null}).where(eq(dueJobs.id,job.id));
    await appendGameEvent(tx,toGameEventEnvelope({id: createGameEventId(),type:"mothership.changed",
      entityId:row.ownerId,eventVersion:"mothership-changed-1",payload:{ownerId:row.ownerId}}));
    return readMothershipSnapshotInTransaction(tx,current,input.now);
  });
}

async function runShieldCommand(
  database: Database,
  input: CommandInput,
  command: "prepare" | "cancel" | "stop"
): Promise<CommandResult> {
  const responseVersion = `mothership-shield-${command}-1`;
  return database.orm.transaction(async (tx) => {
    const replay = await beginCommand(tx, input, responseVersion);
    if (replay) return replay;
    const row = await lockMothership(tx, input.actorId);
    assertVersion(row, input.expectedVersion);
    const lockedFleets = await lockFleets(tx, input.actorId);
    const anchorageId = row.anchoragePlanetId;
    await lockPlanetsAndCombat(tx, anchorageId ? [anchorageId] : []);
    const lockedJobs = await lockOwnerJobs(tx, input.actorId);
    const state = stateFrom(row, lockedFleets.reduce(
      (total, fleet) => total + (fleet.harborBerthCost ?? 0), 0
    ), input.now.getTime());
    if (command === "cancel" && state.shield.kind !== "preparing") {
      return fail("MOTHERSHIP_SHIELD_RESTRICTED", "Shield is not preparing");
    }
    if (command === "stop" && state.shield.kind !== "active") {
      return fail("MOTHERSHIP_SHIELD_RESTRICTED", "Shield is not active");
    }
    if (state.shield.kind === "active" && anchorageId) {
      await enqueueShieldVisitors(tx, anchorageId, input.actorId, input.now);
    }
    const result = command === "prepare"
      ? prepareShield({ mothership: state, nowMs: input.now.getTime() })
      : endShield({ mothership: state, nowMs: input.now.getTime() });
    if (!result.ok) return mapDomainError(result.code);
    const changed = result.value.shield.kind !== state.shield.kind
      || (result.value.shield.kind === "preparing" && state.shield.kind === "preparing"
        && result.value.shield.activatesAtMs !== state.shield.activatesAtMs)
      || (result.value.shield.kind === "inactive" && state.shield.kind === "inactive"
        && result.value.shield.cooldownEndsAtMs !== state.shield.cooldownEndsAtMs);
    let current = row;
    if (changed) {
      const shield = result.value.shield;
      current = await updatedMothership(tx, input.actorId, {
        shieldState: shield.kind,
        shieldActivatesAt: shield.kind === "preparing" ? new Date(shield.activatesAtMs) : null,
        shieldEndsAt: shield.kind === "active" ? new Date(shield.endsAtMs) : null,
        shieldCooldownEndsAt: shield.kind === "inactive" && shield.cooldownEndsAtMs !== null
          ? new Date(shield.cooldownEndsAtMs)
          : null
      });
    }
    if (result.value.shield.kind === "preparing") {
      await scheduleOwnerJob(tx, lockedJobs, {
        kind: "mothership_shield_activation",
        ownerId: input.actorId,
        dueAt: new Date(result.value.shield.activatesAtMs)
      });
    } else {
      await resolveOwnerJob(tx, lockedJobs, "mothership_shield_activation");
      if (command === "stop") await resolveOwnerJob(tx, lockedJobs, "mothership_shield_end");
    }
    const snapshot = await readMothershipSnapshotInTransaction(tx, current, input.now);
    return storeResult(tx, input, responseVersion, snapshot, [], changed);
  }, { isolationLevel: "read committed" });
}

export function prepareMothershipShield(database: Database, input: CommandInput): Promise<CommandResult> {
  return runShieldCommand(database, input, "prepare");
}

export function cancelMothershipShieldPreparation(
  database: Database,
  input: CommandInput
): Promise<CommandResult> {
  return runShieldCommand(database, input, "cancel");
}

export function stopMothershipShield(database: Database, input: CommandInput): Promise<CommandResult> {
  return runShieldCommand(database, input, "stop");
}

export async function jumpMothershipToPlanet(
  database: Database,
  input: CommandInput & { destinationPlanetId: string }
): Promise<CommandResult> {
  const responseVersion = "mothership-jump-1";
  return database.orm.transaction(async (tx) => {
    const replay = await beginCommand(tx, input, responseVersion);
    if (replay) return replay;
    const row = await lockMothership(tx, input.actorId);
    assertVersion(row, input.expectedVersion);
    const lockedFleets = await lockFleets(tx, input.actorId);
    const sourceId = row.anchoragePlanetId;
    const combat = await lockPlanetsAndCombat(
      tx,
      sourceId ? [sourceId, input.destinationPlanetId] : [input.destinationPlanetId]
    );
    const lockedJobs = await lockOwnerJobs(tx, input.actorId);
    const state = stateFrom(row, lockedFleets.reduce(
      (total, fleet) => total + (fleet.harborBerthCost ?? 0), 0
    ), input.now.getTime());
    const result = jumpMothership({
      mothership: state,
      destinationPlanetId: input.destinationPlanetId,
      nowMs: input.now.getTime(),
      planets: combat.planets.map((planet) => ({
        id: planet.id,
        ownerId: planet.ownerId,
        isInActiveCombat: combat.activePlanetIds.has(planet.id)
      }))
    });
    if (!result.ok) return mapDomainError(result.code);
    const destination = combat.planets.find((planet) => planet.id === input.destinationPlanetId);
    if (!destination) {
      return fail("MOTHERSHIP_DESTINATION_NOT_OWNED", "Mothership destination is unavailable");
    }
    if (state.shield.kind === "active" && sourceId) {
      await enqueueShieldVisitors(tx, sourceId, input.actorId, input.now);
    }
    if (lockedFleets.length > 0) {
      await tx.update(fleets).set({ systemId: destination.systemId })
        .where(inArray(fleets.id, lockedFleets.map((fleet) => fleet.id)));
    }
    const shield = result.value.shield;
    const current = await updatedMothership(tx, input.actorId, {
      anchoragePlanetId: destination.id,
      state: "anchored",
      jumpCooldownEndsAt: result.value.jumpCooldownEndsAtMs === null
        ? null
        : new Date(result.value.jumpCooldownEndsAtMs),
      harborPosture: result.value.harbor.posture,
      pendingHarborPosture: null,
      harborPostureCompletesAt: null,
      shieldState: shield.kind,
      shieldActivatesAt: shield.kind === "preparing" ? new Date(shield.activatesAtMs) : null,
      shieldEndsAt: shield.kind === "active" ? new Date(shield.endsAtMs) : null,
      shieldCooldownEndsAt: shield.kind === "inactive" && shield.cooldownEndsAtMs !== null
        ? new Date(shield.cooldownEndsAtMs)
        : null,
      recoveryProtectionEndsAt: null
    });
    await resolveOwnerJob(tx, lockedJobs, "mothership_harbor_posture");
    await resolveOwnerJob(tx, lockedJobs, "mothership_shield_activation");
    await resolveOwnerJob(tx, lockedJobs, "mothership_shield_end");
    await resolveOwnerJob(tx, lockedJobs, "mothership_recovery_protection_end");
    const snapshot = await readMothershipSnapshotInTransaction(tx, current, input.now);
    return storeResult(
      tx,
      input,
      responseVersion,
      snapshot,
      lockedFleets.map((fleet) => fleet.id)
    );
  }, { isolationLevel: "read committed" });
}
