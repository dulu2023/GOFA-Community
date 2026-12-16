import { createGameEventId } from "./game-events.js";
import { randomUUID } from "node:crypto";
import { mothershipRules } from "@gofa/content/mothership-rules";
import {
  determineSystemController,
  filterRecoveryCandidates,
  selectRecoveryCandidate
} from "@gofa/domain";
import type { StarSystem } from "@gofa/contracts";
import { and, asc, eq, inArray, or, sql } from "drizzle-orm";
import type { Database } from "./db.js";
import { hasCurrentJobLease } from "./due-jobs.js";
import { lockOccupationPlanetCapacity } from "./expansion-licenses.js";
import type { DatabaseTransaction } from "./fleet-travel.js";
import { ensurePlanetEconomy, initializeNewHeadquartersResources } from "./planet-economy.js";
import { configuredPlaytestPlanetBaseRuleVersion } from "./playtest-identity.js";
import { appendGameEvent, appendGameEvents, toGameEventEnvelope } from "./game-events.js";
import { failActiveScanMissionsForDestroyedFleets } from "./scan-missions.js";
import {
  allianceMembers,
  battleEngagements,
  dueJobs,
  espionageOrders,
  fleetOrders,
  fleets,
  fleetShips,
  motherships,
  planets,
  planetStructures,
  processedCommands,
  reportParticipants,
  reports,
  scanMissions,
  systems
} from "./schema.js";

type MothershipRow = typeof motherships.$inferSelect;
type FleetRow = typeof fleets.$inferSelect;
type PlanetRow = typeof planets.$inferSelect;
type SystemRow = typeof systems.$inferSelect;

type RecoveryErrorCode =
  | "MOTHERSHIP_NOT_ANCHORED"
  | "MOTHERSHIP_SOURCE_NOT_OWNED"
  | "MOTHERSHIP_NOT_EXILED"
  | "MOTHERSHIP_RECOVERY_OWNED_PLANETS"
  | "MOTHERSHIP_RECOVERY_POOL_EMPTY"
  | "MOTHERSHIP_STALE_VERSION"
  | "IDEMPOTENCY_CONFLICT";

export type EvacuationResult = {
  outcome: "anchored" | "evacuation_wait" | "exiled";
  anchoragePlanetId: string | null;
  destroyedFleetIds: string[];
  replayed: boolean;
};

export type RecoveryConfirmation = {
  version: "mothership-recovery-1";
  planetId: string;
  protectionEndsAt: string;
  replayed: boolean;
};

export class MothershipRecoveryError extends Error {
  public constructor(
    public readonly statusCode: number,
    public readonly code: RecoveryErrorCode,
    message: string,
    public readonly retryable = false
  ) {
    super(message);
    this.name = "MothershipRecoveryError";
  }
}

function fail(code: RecoveryErrorCode, message: string, retryable = false): never {
  throw new MothershipRecoveryError(409, code, message, retryable);
}

async function lockMothership(tx: DatabaseTransaction, ownerId: string): Promise<MothershipRow> {
  const [row] = await tx.select().from(motherships)
    .where(eq(motherships.ownerId, ownerId))
    .for("update");
  if (!row) return fail("MOTHERSHIP_NOT_ANCHORED", "Mothership not found");
  return row;
}

async function lockOwnerFleets(tx: DatabaseTransaction, ownerId: string): Promise<FleetRow[]> {
  return tx.select().from(fleets)
    .where(eq(fleets.ownerId, ownerId))
    .orderBy(asc(fleets.id))
    .for("update");
}

async function prelockOwnerScanAndReturnTasks(
  tx: DatabaseTransaction,
  ownerId: string
): Promise<void> {
  const fleetIds = (await tx.select({ id: fleets.id }).from(fleets)
    .where(eq(fleets.ownerId, ownerId)).orderBy(asc(fleets.id))).map((fleet) => fleet.id);
  if (fleetIds.length === 0) return;
  const taskOrders = await tx.select({ id: fleetOrders.id }).from(fleetOrders).where(and(
    inArray(fleetOrders.fleetId, fleetIds),
    inArray(fleetOrders.kind, ["exploration", "return"])
  )).orderBy(asc(fleetOrders.id));
  const taskOrderIds = taskOrders.map((order) => order.id);
  const jobs = taskOrderIds.length === 0
    ? []
    : await tx.select({ entityId: dueJobs.entityId }).from(dueJobs).where(and(
        inArray(dueJobs.entityId, taskOrderIds),
        inArray(dueJobs.kind, ["scan_mission", "return"]),
        inArray(dueJobs.status, ["scheduled", "resolving"])
      )).orderBy(asc(dueJobs.id)).for("update");
  const lockedOrderIds = [...new Set(jobs.map((job) => job.entityId))].sort();
  if (lockedOrderIds.length > 0) {
    await tx.select({ id: fleetOrders.id }).from(fleetOrders)
      .where(inArray(fleetOrders.id, lockedOrderIds))
      .orderBy(asc(fleetOrders.id)).for("update");
  }
  await tx.select({ id: scanMissions.id }).from(scanMissions).where(and(
    inArray(scanMissions.fleetId, fleetIds),
    inArray(scanMissions.status, ["outbound", "executing", "returning"])
  )).orderBy(asc(scanMissions.id)).for("update");
}

async function lockWorld(tx: DatabaseTransaction): Promise<{
  systemRows: SystemRow[];
  planetRows: PlanetRow[];
  activePlanetIds: Set<string>;
}> {
  const systemRows = await tx.select().from(systems).orderBy(asc(systems.id));
  const planetRows = await tx.select().from(planets)
    .orderBy(asc(planets.systemId), asc(planets.id))
    .for("update");
  const engagements = await tx.select().from(battleEngagements)
    .where(eq(battleEngagements.status, "active"))
    .orderBy(asc(battleEngagements.targetPlanetId), asc(battleEngagements.id))
    .for("update");
  return {
    systemRows,
    planetRows,
    activePlanetIds: new Set(engagements.map((engagement) => engagement.targetPlanetId))
  };
}

async function lockOwnerJobs(tx: DatabaseTransaction, ownerId: string) {
  return tx.select().from(dueJobs)
    .where(eq(dueJobs.entityId, ownerId))
    .orderBy(asc(dueJobs.kind), asc(dueJobs.id))
    .for("update");
}

async function resolveJobs(
  tx: DatabaseTransaction,
  jobs: readonly (typeof dueJobs.$inferSelect)[],
  kinds: readonly string[]
): Promise<void> {
  const ids = jobs.filter((job) => kinds.includes(job.kind)).map((job) => job.id);
  if (ids.length === 0) return;
  await tx.update(dueJobs).set({ status: "resolved", leaseUntil: null })
    .where(inArray(dueJobs.id, ids));
}

async function scheduleOwnerJob(
  tx: DatabaseTransaction,
  jobs: readonly (typeof dueJobs.$inferSelect)[],
  input: { kind: string; ownerId: string; dueAt: Date }
): Promise<void> {
  const existing = jobs.find((job) => job.kind === input.kind);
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

function publicOwnedPlanets(
  world: { systemRows: SystemRow[]; planetRows: PlanetRow[] },
  ownerId: string
): PlanetRow[] {
  const publicSystemIds = new Set(
    world.systemRows.filter((system) => system.kind === "public").map((system) => system.id)
  );
  return world.planetRows.filter(
    (planet) => planet.ownerId === ownerId && publicSystemIds.has(planet.systemId)
  );
}

function selectPlanet<T extends { id: string }>(rows: readonly T[], seed: string): T {
  const selected = selectRecoveryCandidate(rows.map((row) => ({
    id: row.id,
    x: 0,
    y: 0,
    ownerId: null,
    isOrdinary: true,
    controllerAllianceId: null,
    isInActiveCombat: false,
    hasHostileInbound: false,
    hasEspionageInbound: false
  })), seed);
  if (!selected.ok) throw new Error("Cannot select from a non-empty evacuation pool");
  return rows.find((row) => row.id === selected.value.id)!;
}

function shieldAfterEmergency(row: MothershipRow, now: Date) {
  return {
    shieldState: "inactive",
    shieldActivatesAt: null,
    shieldEndsAt: null,
    shieldCooldownEndsAt: row.shieldState === "active"
      ? new Date(now.getTime() + mothershipRules.shieldCooldownMs)
      : row.shieldState === "preparing"
        ? null
        : row.shieldCooldownEndsAt
  } as const;
}

async function emitChangedEvents(
  tx: DatabaseTransaction,
  ownerId: string,
  fleetIds: readonly string[],
  planetId: string | null = null
): Promise<void> {
  await appendGameEvents(tx, [
    {
      id: createGameEventId(),
      type: "mothership.changed",
      entityId: ownerId,
      eventVersion: "mothership-changed-1",
      payload: { ownerId }
    },
    ...fleetIds.map((fleetId) => ({
      id: createGameEventId(),
      type: "fleet.changed",
      entityId: fleetId,
      eventVersion: "fleet-changed-1",
      payload: { fleetId }
    })),
    ...(planetId === null ? [] : [{
      id: createGameEventId(),
      type: "planet.changed",
      entityId: planetId,
      eventVersion: "planet-changed-1",
      payload: { planetId }
    }])
  ]);
}

export async function markMothershipAnchorageLossPending(
  tx: DatabaseTransaction,
  input: {
    ownerId: string;
    lostPlanetId: string;
    eventId: string;
    now: Date;
  }
): Promise<boolean> {
  const row = await lockMothership(tx, input.ownerId);
  if (row.state !== "anchored" || row.anchoragePlanetId !== input.lostPlanetId) return false;
  const [lostPlanet] = await tx.select().from(planets)
    .where(eq(planets.id, input.lostPlanetId));
  const [lostSystem] = lostPlanet
    ? await tx.select().from(systems).where(eq(systems.id, lostPlanet.systemId))
    : [];
  if (!lostSystem) throw new Error(`Lost mothership anchorage has no system: ${input.lostPlanetId}`);
  const ownerJobs = await lockOwnerJobs(tx, input.ownerId);
  await resolveJobs(tx, ownerJobs, [
    "mothership_harbor_posture",
    "mothership_shield_activation",
    "mothership_shield_end",
    "mothership_recovery_protection_end"
  ]);
  await tx.update(motherships).set({
    state: "evacuating",
    anchoragePlanetId: null,
    stateVersion: sql`${motherships.stateVersion} + 1`,
    evacuationEventId: input.eventId,
    harborPosture: "sheltered",
    pendingHarborPosture: null,
    harborPostureCompletesAt: null,
    recoveryProtectionEndsAt: null,
    lastLostAnchorageX: lostSystem.x,
    lastLostAnchorageY: lostSystem.y,
    lastLostAnchorageAt: input.now,
    ...shieldAfterEmergency(row, input.now)
  }).where(eq(motherships.ownerId, input.ownerId));
  await scheduleOwnerJob(tx, ownerJobs, {
    kind: "mothership_evacuation_retry",
    ownerId: input.ownerId,
    dueAt: input.now
  });
  await emitChangedEvents(tx, input.ownerId, []);
  return true;
}

async function softDestroyOutsideHarbor(
  tx: DatabaseTransaction,
  input: {
    ownerId: string;
    eventId: string;
    now: Date;
    fleets: readonly FleetRow[];
  }
): Promise<string[]> {
  const doomed = input.fleets.filter((fleet) => (
    fleet.status !== "destroyed"
    && (fleet.status !== "docked" || fleet.harborOwnerId !== input.ownerId)
  ));
  const doomedIds = doomed.map((fleet) => fleet.id);
  if (doomedIds.length > 0) {
    const orders = await tx.select().from(fleetOrders)
      .where(and(
        inArray(fleetOrders.fleetId, doomedIds),
        inArray(fleetOrders.status, ["scheduled", "resolving"])
      ))
      .orderBy(asc(fleetOrders.dueAt), asc(fleetOrders.id))
      .for("update");
    const orderIds = orders.map((order) => order.id);
    const engagements = orderIds.length === 0
      ? []
      : await tx.select().from(battleEngagements)
          .where(and(
            inArray(battleEngagements.orderId, orderIds),
            eq(battleEngagements.status, "active")
          ))
          .orderBy(asc(battleEngagements.id))
          .for("update");
    const engagementIds = engagements.map((engagement) => engagement.id);
    const jobEntityIds = [...orderIds, ...engagementIds];
    const jobs = jobEntityIds.length === 0
      ? []
      : await tx.select().from(dueJobs)
          .where(inArray(dueJobs.entityId, jobEntityIds))
          .orderBy(asc(dueJobs.id))
          .for("update");
    await tx.update(fleets).set({
      status: "destroyed",
      systemId: null,
      stationedPlanetId: null,
      troops: 0,
      cargoMetal: 0,
      cargoGas: 0,
      cargoCrystal: 0,
      cargoSpyDrones: 0,
      currentTargetId: null,
      dueAt: null,
      harborOwnerId: null,
      harborBerthCost: null,
      harborRuleVersion: null
    }).where(inArray(fleets.id, doomedIds));
    await tx.delete(fleetShips).where(inArray(fleetShips.fleetId, doomedIds));
    if (orderIds.length > 0) {
      await tx.update(fleetOrders).set({ status: "failed" })
        .where(inArray(fleetOrders.id, orderIds));
    }
    if (engagementIds.length > 0) {
      await tx.update(battleEngagements).set({
        status: "interrupted",
        nextPhaseAt: null,
        resolvedAt: input.now,
        version: sql`${battleEngagements.version} + 1`
      }).where(inArray(battleEngagements.id, engagementIds));
    }
    if (jobs.length > 0) {
      await tx.update(dueJobs).set({ status: "resolved", leaseUntil: null })
        .where(inArray(dueJobs.id, jobs.map((job) => job.id)));
    }
    await failActiveScanMissionsForDestroyedFleets(tx, {
      fleetIds: doomedIds,
      failedAt: input.now
    });
  }

  const reportId = randomUUID();
  await tx.insert(reports).values({
    id: reportId,
    category: "mothership",
    orderId: input.eventId,
    ruleVersion: mothershipRules.ruleVersion,
    payload: {
      kind: "final_planet_loss",
      ownerId: input.ownerId,
      destroyedFleetIds: doomedIds
    },
    createdAt: input.now
  });
  await tx.insert(reportParticipants).values({ reportId, playerId: input.ownerId });
  await appendGameEvent(tx, toGameEventEnvelope({
    id: createGameEventId(),
    type: "report.created",
    entityId: reportId,
    eventVersion: "report-created-1",
    payload: { reportId }
  }));
  return doomedIds;
}

type InitialEvacuationInput = {
  ownerId: string;
  lostPlanetId: string;
  eventId: string;
  now: Date;
  seed: string;
  retry: false;
};

type RetriedEvacuationInput = {
  ownerId: string;
  lostPlanetId: string;
  eventId: string;
  now: Date;
  seed: string;
  retry: true;
  dueJobId: string;
  expectedLeaseUntil: Date;
};

function runEvacuation(database: Database, input: InitialEvacuationInput): Promise<EvacuationResult>;
function runEvacuation(database: Database, input: RetriedEvacuationInput): Promise<EvacuationResult | null>;
async function runEvacuation(
  database: Database,
  input: InitialEvacuationInput | RetriedEvacuationInput
): Promise<EvacuationResult | null> {
  return database.orm.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${input.eventId}, 0))`);
    const row = await lockMothership(tx, input.ownerId);
    if (!input.retry && row.evacuationEventId === input.eventId
      && row.state !== "evacuation_wait"
      && row.state !== "evacuating") {
      return {
        outcome: row.state === "anchored" ? "anchored" : "exiled",
        anchoragePlanetId: row.anchoragePlanetId,
        destroyedFleetIds: [],
        replayed: true
      };
    }
    if (!input.retry && (row.state !== "anchored" || row.anchoragePlanetId !== input.lostPlanetId)) {
      return fail("MOTHERSHIP_NOT_ANCHORED", "Mothership anchorage changed before evacuation");
    }

    await prelockOwnerScanAndReturnTasks(tx, input.ownerId);
    const ownerFleets = await lockOwnerFleets(tx, input.ownerId);
    const world = await lockWorld(tx);
    const ownerJobs = await lockOwnerJobs(tx, input.ownerId);
    const retryJob = input.retry
      ? ownerJobs.find((job) => job.id === input.dueJobId)
      : null;
    if (input.retry && (!retryJob
      || retryJob.kind !== "mothership_evacuation_retry"
      || retryJob.entityId !== input.ownerId
      || !hasCurrentJobLease(retryJob, input.expectedLeaseUntil, input.now))) return null;
    if (input.retry && ((row.state !== "evacuation_wait" && row.state !== "evacuating")
      || row.evacuationEventId !== input.eventId)) {
      await tx.update(dueJobs).set({ status: "resolved", leaseUntil: null })
        .where(eq(dueJobs.id, retryJob!.id));
      return {
        outcome: row.state === "anchored" ? "anchored" : "exiled",
        anchoragePlanetId: row.anchoragePlanetId,
        destroyedFleetIds: [],
        replayed: true
      };
    }
    const lostPlanet = world.planetRows.find((planet) => planet.id === input.lostPlanetId);
    const lostSystem = lostPlanet
      ? world.systemRows.find((system) => system.id === lostPlanet.systemId)
      : undefined;
    if (!input.retry && lostPlanet?.ownerId === input.ownerId) {
      return fail("MOTHERSHIP_SOURCE_NOT_OWNED", "Mothership anchorage is still owned");
    }
    if (!lostSystem && row.lastLostAnchorageX === null) {
      throw new Error(`Lost mothership anchorage has no system: ${input.lostPlanetId}`);
    }

    const owned = publicOwnedPlanets(world, input.ownerId);
    const eligible = owned.filter((planet) => !world.activePlanetIds.has(planet.id));
    const shield = shieldAfterEmergency(row, input.now);
    const lossValues = input.retry
      ? {}
      : {
          lastLostAnchorageX: lostSystem!.x,
          lastLostAnchorageY: lostSystem!.y,
          lastLostAnchorageAt: input.now
        };
    await resolveJobs(tx, ownerJobs, [
      "mothership_harbor_posture",
      "mothership_shield_activation",
      "mothership_shield_end",
      "mothership_recovery_protection_end"
    ]);

    if (eligible.length > 0) {
      const destination = selectPlanet(eligible, input.seed);
      await tx.update(motherships).set({
        state: "anchored",
        anchoragePlanetId: destination.id,
        stateVersion: sql`${motherships.stateVersion} + 1`,
        evacuationEventId: input.eventId,
        jumpCooldownEndsAt: new Date(input.now.getTime() + mothershipRules.voluntaryJumpCooldownMs),
        harborPosture: "sheltered",
        pendingHarborPosture: null,
        harborPostureCompletesAt: null,
        recoveryProtectionEndsAt: null,
        ...shield,
        ...lossValues
      }).where(eq(motherships.ownerId, input.ownerId));
      const dockedIds = ownerFleets
        .filter((fleet) => fleet.status === "docked" && fleet.harborOwnerId === input.ownerId)
        .map((fleet) => fleet.id);
      if (dockedIds.length > 0) {
        await tx.update(fleets).set({ systemId: destination.systemId })
          .where(inArray(fleets.id, dockedIds));
      }
      await resolveJobs(tx, ownerJobs, ["mothership_evacuation_retry"]);
      await emitChangedEvents(tx, input.ownerId, dockedIds);
      return {
        outcome: "anchored",
        anchoragePlanetId: destination.id,
        destroyedFleetIds: [],
        replayed: false
      };
    }

    if (owned.length > 0) {
      const alreadyWaiting = row.state === "evacuation_wait";
      if (!alreadyWaiting) {
        await tx.update(motherships).set({
          state: "evacuation_wait",
          anchoragePlanetId: null,
          stateVersion: sql`${motherships.stateVersion} + 1`,
          evacuationEventId: input.eventId,
          harborPosture: "sheltered",
          pendingHarborPosture: null,
          harborPostureCompletesAt: null,
          recoveryProtectionEndsAt: null,
          ...shield,
          ...lossValues
        }).where(eq(motherships.ownerId, input.ownerId));
        await emitChangedEvents(tx, input.ownerId, []);
      }
      await scheduleOwnerJob(tx, ownerJobs, {
        kind: "mothership_evacuation_retry",
        ownerId: input.ownerId,
        dueAt: new Date(input.now.getTime() + mothershipRules.battlePhaseIntervalMs)
      });
      return {
        outcome: "evacuation_wait",
        anchoragePlanetId: null,
        destroyedFleetIds: [],
        replayed: alreadyWaiting
      };
    }

    const destroyedFleetIds = await softDestroyOutsideHarbor(tx, {
      ownerId: input.ownerId,
      eventId: input.eventId,
      now: input.now,
      fleets: ownerFleets
    });
    await tx.update(motherships).set({
      state: "exiled",
      anchoragePlanetId: null,
      stateVersion: sql`${motherships.stateVersion} + 1`,
      evacuationEventId: input.eventId,
      harborPosture: "sheltered",
      pendingHarborPosture: null,
      harborPostureCompletesAt: null,
      recoveryProtectionEndsAt: null,
      ...shield,
      ...lossValues
    }).where(eq(motherships.ownerId, input.ownerId));
    await resolveJobs(tx, ownerJobs, ["mothership_evacuation_retry"]);
    await emitChangedEvents(tx, input.ownerId, destroyedFleetIds);
    return {
      outcome: "exiled",
      anchoragePlanetId: null,
      destroyedFleetIds,
      replayed: false
    };
  }, { isolationLevel: "read committed" });
}

export function handleMothershipAnchorageLoss(
  database: Database,
  input: {
    ownerId: string;
    lostPlanetId: string;
    eventId: string;
    now: Date;
    seed: string;
  }
): Promise<EvacuationResult> {
  return runEvacuation(database, { ...input, retry: false });
}

export function retryMothershipEvacuation(
  database: Database,
  input: {
    ownerId: string;
    eventId: string;
    dueJobId: string;
    expectedLeaseUntil: Date;
    now: Date;
    seed: string;
  }
): Promise<EvacuationResult | null> {
  return runEvacuation(database, {
    ...input,
    lostPlanetId: "",
    retry: true
  });
}

function toStarSystem(system: SystemRow, planetRows: readonly PlanetRow[]): StarSystem {
  return {
    id: system.id,
    name: system.name,
    kind: system.kind as StarSystem["kind"],
    x: system.x,
    y: system.y,
    planets: planetRows.filter((planet) => planet.systemId === system.id).map((planet) => ({
      id: planet.id,
      systemId: planet.systemId,
      name: planet.name,
      ownerId: planet.ownerId,
      planetType: planet.planetType as StarSystem["planets"][number]["planetType"],
      speciesBonus: {
        species: planet.speciesBonusSpecies as StarSystem["planets"][number]["speciesBonus"]["species"],
        value: planet.speciesBonusValue
      },
      slots: planet.slots,
      efficiency: planet.efficiency,
      abundance: {
        metal: planet.abundanceMetal,
        gas: planet.abundanceGas,
        crystal: planet.abundanceCrystal
      },
      citadelType: planet.citadelType as StarSystem["planets"][number]["citadelType"]
    }))
  };
}

function parseRecoveryResponse(value: unknown): Omit<RecoveryConfirmation, "replayed"> {
  if (!value || typeof value !== "object") throw new Error("Invalid stored recovery response");
  const response = value as Record<string, unknown>;
  if (response.version !== "mothership-recovery-1"
    || typeof response.planetId !== "string"
    || typeof response.protectionEndsAt !== "string") {
    throw new Error("Invalid stored recovery response");
  }
  return {
    version: "mothership-recovery-1",
    planetId: response.planetId,
    protectionEndsAt: response.protectionEndsAt
  };
}

export async function confirmMothershipRecovery(
  database: Database,
  input: {
    actorId: string;
    expectedVersion: number;
    idempotencyKey: string;
    now: Date;
    seed: string;
  }
): Promise<RecoveryConfirmation> {
  const responseVersion = "mothership-recovery-1";
  return database.orm.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${input.idempotencyKey}, 0))`);
    const [processed] = await tx.select().from(processedCommands)
      .where(eq(processedCommands.idempotencyKey, input.idempotencyKey));
    if (processed) {
      if (processed.actorId !== input.actorId || processed.responseVersion !== responseVersion) {
        return fail("IDEMPOTENCY_CONFLICT", "Idempotency key is already in use");
      }
      return { ...parseRecoveryResponse(processed.response), replayed: true };
    }

    await lockOccupationPlanetCapacity(tx, input.actorId);
    const row = await lockMothership(tx, input.actorId);
    if (row.stateVersion !== input.expectedVersion) {
      return fail("MOTHERSHIP_STALE_VERSION", "Mothership state version is stale", true);
    }
    if (row.state !== "exiled") {
      return fail("MOTHERSHIP_NOT_EXILED", "Mothership is not exiled");
    }
    const ownerFleets = await lockOwnerFleets(tx, input.actorId);
    const world = await lockWorld(tx);
    if (publicOwnedPlanets(world, input.actorId).length > 0) {
      return fail(
        "MOTHERSHIP_RECOVERY_OWNED_PLANETS",
        "Recovery allocation requires the player to own no public planets"
      );
    }
    const activeFleetOrders = await tx.select().from(fleetOrders)
      .where(inArray(fleetOrders.status, ["scheduled", "resolving"]))
      .orderBy(asc(fleetOrders.targetPlanetId), asc(fleetOrders.id))
      .for("update");
    const activeSpyOrders = await tx.select().from(espionageOrders)
      .where(inArray(espionageOrders.status, ["scheduled", "resolving"]))
      .orderBy(asc(espionageOrders.targetPlanetId), asc(espionageOrders.id))
      .for("update");
    const membershipRows = await tx.select().from(allianceMembers)
      .orderBy(asc(allianceMembers.playerId))
      .for("update");
    const memberships = new Map(
      membershipRows.map((membership) => [membership.playerId, membership.allianceId])
    );
    const ownerJobs = await lockOwnerJobs(tx, input.actorId);
    const systemById = new Map(world.systemRows.map((system) => [system.id, system]));
    const controllerBySystem = new Map(world.systemRows.map((system) => [
      system.id,
      determineSystemController(toStarSystem(system, world.planetRows), memberships)
    ]));
    const activeFleetTargets = new Set(activeFleetOrders.map((order) => order.targetPlanetId));
    const activeSpyTargets = new Set(activeSpyOrders.map((order) => order.targetPlanetId));
    const filtered = filterRecoveryCandidates({
      candidates: world.planetRows
        .filter((planet) => systemById.get(planet.systemId)?.kind === "public")
        .map((planet) => ({
          id: planet.id,
          x: systemById.get(planet.systemId)!.x,
          y: systemById.get(planet.systemId)!.y,
          ownerId: planet.ownerId,
          isOrdinary: planet.planetType !== "citadel" && planet.citadelType === null,
          controllerAllianceId: controllerBySystem.get(planet.systemId) ?? null,
          isInActiveCombat: world.activePlanetIds.has(planet.id),
          hasHostileInbound: activeFleetTargets.has(planet.id),
          hasEspionageInbound: activeSpyTargets.has(planet.id)
        })),
      lastLostAnchorage: row.lastLostAnchorageX !== null
        && row.lastLostAnchorageY !== null
        && row.lastLostAnchorageAt !== null
        ? {
            x: row.lastLostAnchorageX,
            y: row.lastLostAnchorageY,
            lostAtMs: row.lastLostAnchorageAt.getTime()
          }
        : null,
      nowMs: input.now.getTime()
    });
    const selected = selectRecoveryCandidate(filtered, input.seed);
    if (!selected.ok) {
      return fail(
        "MOTHERSHIP_RECOVERY_POOL_EMPTY",
        "No eligible recovery planet is currently available",
        true
      );
    }
    const destination = world.planetRows.find((planet) => planet.id === selected.value.id)!;
    const protectionEndsAt = new Date(input.now.getTime() + mothershipRules.recoveryProtectionMs);
    await tx.update(planets).set({ ownerId: input.actorId })
      .where(eq(planets.id, destination.id));
    const structures = await tx.select().from(planetStructures)
      .where(eq(planetStructures.planetId, destination.id)).for("update");
    const establishesHeadquarters = !structures.some((structure) => structure.type === "headquarters");
    if (establishesHeadquarters) {
      const slots = new Set(structures.map((structure) => structure.slotIndex));
      let slotIndex = 0;
      while (slots.has(slotIndex)) slotIndex += 1;
      await tx.insert(planetStructures).values({
        id: randomUUID(), planetId: destination.id, slotIndex,
        type: "headquarters", level: 1, ruleVersion: configuredPlaytestPlanetBaseRuleVersion()
      });
    }
    await ensurePlanetEconomy(tx, {
      planet: destination,
      ownerId: input.actorId,
      now: input.now
    });
    if (establishesHeadquarters) await initializeNewHeadquartersResources(tx, destination.id);
    await tx.update(motherships).set({
      state: "anchored",
      anchoragePlanetId: destination.id,
      stateVersion: sql`${motherships.stateVersion} + 1`,
      jumpCooldownEndsAt: new Date(input.now.getTime() + mothershipRules.voluntaryJumpCooldownMs),
      harborPosture: "sheltered",
      pendingHarborPosture: null,
      harborPostureCompletesAt: null,
      shieldState: "inactive",
      shieldActivatesAt: null,
      shieldEndsAt: null,
      recoveryProtectionEndsAt: protectionEndsAt
    }).where(eq(motherships.ownerId, input.actorId));
    const dockedIds = ownerFleets
      .filter((fleet) => fleet.status === "docked" && fleet.harborOwnerId === input.actorId)
      .map((fleet) => fleet.id);
    if (dockedIds.length > 0) {
      await tx.update(fleets).set({ systemId: destination.systemId })
        .where(inArray(fleets.id, dockedIds));
    }
    await scheduleOwnerJob(tx, ownerJobs, {
      kind: "mothership_recovery_protection_end",
      ownerId: input.actorId,
      dueAt: protectionEndsAt
    });
    const response = {
      version: "mothership-recovery-1" as const,
      planetId: destination.id,
      protectionEndsAt: protectionEndsAt.toISOString()
    };
    await tx.insert(processedCommands).values({
      idempotencyKey: input.idempotencyKey,
      actorId: input.actorId,
      responseVersion,
      response
    });
    await emitChangedEvents(tx, input.actorId, dockedIds, destination.id);
    return { ...response, replayed: false };
  }, { isolationLevel: "read committed" });
}

function parseCancelResponse(value: unknown): { ended: boolean } {
  if (!value || typeof value !== "object" || typeof (value as { ended?: unknown }).ended !== "boolean") {
    throw new Error("Invalid stored recovery cancellation response");
  }
  return { ended: (value as { ended: boolean }).ended };
}

export async function cancelMothershipRecoveryProtection(
  database: Database,
  input: {
    actorId: string;
    expectedVersion: number;
    idempotencyKey: string;
    now: Date;
  }
): Promise<{ ended: boolean; replayed: boolean }> {
  const responseVersion = "mothership-recovery-cancel-1";
  return database.orm.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${input.idempotencyKey}, 0))`);
    const [processed] = await tx.select().from(processedCommands)
      .where(eq(processedCommands.idempotencyKey, input.idempotencyKey));
    if (processed) {
      if (processed.actorId !== input.actorId || processed.responseVersion !== responseVersion) {
        return fail("IDEMPOTENCY_CONFLICT", "Idempotency key is already in use");
      }
      return { ...parseCancelResponse(processed.response), replayed: true };
    }
    const row = await lockMothership(tx, input.actorId);
    if (row.stateVersion !== input.expectedVersion) {
      return fail("MOTHERSHIP_STALE_VERSION", "Mothership state version is stale", true);
    }
    const jobs = await lockOwnerJobs(tx, input.actorId);
    const ended = row.recoveryProtectionEndsAt !== null;
    if (ended) {
      await tx.update(motherships).set({
        recoveryProtectionEndsAt: null,
        stateVersion: sql`${motherships.stateVersion} + 1`
      }).where(eq(motherships.ownerId, input.actorId));
      await resolveJobs(tx, jobs, ["mothership_recovery_protection_end"]);
      await emitChangedEvents(tx, input.actorId, []);
    }
    const response = { ended };
    await tx.insert(processedCommands).values({
      idempotencyKey: input.idempotencyKey,
      actorId: input.actorId,
      responseVersion,
      response
    });
    return { ...response, replayed: false };
  }, { isolationLevel: "read committed" });
}

export async function expireMothershipRecoveryProtection(
  database: Database,
  input: {
    ownerId: string;
    dueJobId: string;
    expectedLeaseUntil: Date;
    now: Date;
  }
): Promise<boolean> {
  return database.orm.transaction(async (tx) => {
    const row = await lockMothership(tx, input.ownerId);
    const jobs = await lockOwnerJobs(tx, input.ownerId);
    const job = jobs.find((candidate) => candidate.id === input.dueJobId);
    if (!job
      || job.kind !== "mothership_recovery_protection_end"
      || job.entityId !== input.ownerId
      || !hasCurrentJobLease(job, input.expectedLeaseUntil, input.now)) return false;
    if (row.recoveryProtectionEndsAt === null) {
      await tx.update(dueJobs).set({ status: "resolved", leaseUntil: null })
        .where(eq(dueJobs.id, job.id));
      return false;
    }
    if (row.recoveryProtectionEndsAt.getTime() > input.now.getTime()) {
      await tx.update(dueJobs).set({
        status: "scheduled",
        dueAt: row.recoveryProtectionEndsAt,
        retryAfter: null,
        attempts: 0,
        leaseUntil: null
      }).where(eq(dueJobs.id, job.id));
      return false;
    }
    await tx.update(motherships).set({
      recoveryProtectionEndsAt: null,
      stateVersion: sql`${motherships.stateVersion} + 1`
    }).where(eq(motherships.ownerId, input.ownerId));
    await tx.update(dueJobs).set({ status: "resolved", leaseUntil: null })
      .where(eq(dueJobs.id, job.id));
    await emitChangedEvents(tx, input.ownerId, []);
    return true;
  }, { isolationLevel: "read committed" });
}

export async function lockMothershipForHostileCommand(
  tx: DatabaseTransaction,
  actorId: string
): Promise<MothershipRow | null> {
  const [row] = await tx.select().from(motherships)
    .where(eq(motherships.ownerId, actorId))
    .for("update");
  return row ?? null;
}

export async function lockMothershipsForHostileCommand(
  tx: DatabaseTransaction,
  input: { actorId: string; targetPlanetId: string }
): Promise<{ actor: MothershipRow | null; target: MothershipRow | null }> {
  const rows = await tx.select().from(motherships)
    .where(or(
      eq(motherships.ownerId, input.actorId),
      eq(motherships.anchoragePlanetId, input.targetPlanetId)
    ))
    .orderBy(asc(motherships.ownerId))
    .for("update");
  return {
    actor: rows.find((row) => row.ownerId === input.actorId) ?? null,
    target: rows.find((row) => row.anchoragePlanetId === input.targetPlanetId) ?? null
  };
}

export async function isRecoveryProtectedTarget(
  tx: DatabaseTransaction,
  targetPlanetId: string,
  now: Date
): Promise<boolean> {
  const [row] = await tx.select({
    recoveryProtectionEndsAt: motherships.recoveryProtectionEndsAt
  }).from(motherships).where(eq(motherships.anchoragePlanetId, targetPlanetId));
  return (row?.recoveryProtectionEndsAt?.getTime() ?? 0) > now.getTime();
}

export async function endRecoveryProtectionForHostileCommand(
  tx: DatabaseTransaction,
  input: {
    mothership: MothershipRow | null;
    originPlanetId: string | null;
    actorId: string;
    now: Date;
  }
): Promise<boolean> {
  const row = input.mothership;
  if (!row || row.anchoragePlanetId !== input.originPlanetId
    || (row.recoveryProtectionEndsAt?.getTime() ?? 0) <= input.now.getTime()) return false;
  const jobs = await lockOwnerJobs(tx, input.actorId);
  await tx.update(motherships).set({
    recoveryProtectionEndsAt: null,
    stateVersion: sql`${motherships.stateVersion} + 1`
  }).where(eq(motherships.ownerId, input.actorId));
  await resolveJobs(tx, jobs, ["mothership_recovery_protection_end"]);
  await emitChangedEvents(tx, input.actorId, []);
  return true;
}
