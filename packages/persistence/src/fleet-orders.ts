import { createHash, randomUUID } from "node:crypto";
import { originHasActiveShield } from "./dispatch-shield.js";
import {assertAttackWindowOpen} from './battle-windows.js';
import {lockAllianceGovernanceShared} from './alliance-lock.js';
import {
  FleetOrderSchema,
  TravelPlanSchema,
  type Fleet,
  type FleetComposition,
  type FleetOrder,
  type FleetOrderRequest,
  type TravelPlan
} from "@gofa/contracts";
import { currentBattleRules } from "@gofa/content/battle-rules";
import { ASSIGNABLE_FLEET_SHIP_MODELS, isOriginalProductionItem } from "@gofa/content/structure-function-rules";
import { getShipDefinition } from "@gofa/content/entity-catalog";
import { travelRules } from "@gofa/content/travel-rules";
import {
  accruePlanetEconomy,
  battleWindowAt,
  fleetHangarLoad,
  fleetTonnageLoad,
  isFreighterModel,
  travelPlanAtSpeed
} from "@gofa/domain";
import { and, asc, eq, inArray, sql, type SQL } from "drizzle-orm";
import type { Database } from "./db.js";
import {
  battleEngagements,
  dueJobs,
  fleetOrderLegs,
  fleetOrders,
  fleetOrderUnits,
  fleets,
  fleetShips,
  planetEconomies,
  planetGarrisons,
  planetGarrisonShips,
  planets,
  processedCommands,
  systems
} from "./schema.js";
export { FleetCommandError } from "./fleet-command-error.js";
import { FleetCommandError } from "./fleet-command-error.js";
import { appendGameEvent, appendGameEvents, createGameEventId, toGameEventEnvelope } from "./game-events.js";
import { createTimeOrderedId } from "./time-ordered-id.js";
import {
  assertFleetCarrierAllowedForMapRegion,
  assertFleetOrderTargetAllowed,
  lockAllianceDiplomacyRelation,
  lockFleetCommand,
  lockFleetDispatchAuthorization,
  planFleetTravelInTransaction,
  type DatabaseTransaction
} from "./fleet-travel.js";
import {
  endRecoveryProtectionForHostileCommand,
  isRecoveryProtectedTarget,
  lockMothershipsForHostileCommand
} from "./mothership-recovery.js";
import { accrueLockedPlanetEconomy } from "./planet-economy.js";
import { chunksByBindBudget, textArrayIncludes, textArrayParameter } from "./postgres-bulk.js";
import { fleetLoadoutRevision } from "./fleet-loadout-revision.js";
import {
  cargoTonnageMultiplierPpm,
  effectiveFleetTonnageCapacity,
  mapFleet,
  type FleetRow
} from "./fleet-snapshots.js";
export { listPlayerFleets } from "./fleet-snapshots.js";

type FleetOrderTiming = {
  kind: FleetOrderRequest["kind"];
  totalMs: number;
  poolWaitMs: number;
  transactionWorkMs: number;
  stagesMs: Record<string, number>;
};

export type FleetOrderBatchMutation = {
  orderRow: typeof fleetOrders.$inferInsert;
  legRows: (typeof fleetOrderLegs.$inferInsert)[];
  unitRows: (typeof fleetOrderUnits.$inferInsert)[];
  jobRow: typeof dueJobs.$inferInsert;
  fleetState: {
    id: string;
    status: typeof fleets.$inferSelect.status;
    stationedPlanetId: string | null;
    currentTargetId: string | null;
    dueAt: Date | null;
    cargoMetal: number;
    cargoGas: number;
    cargoCrystal: number;
    cargoSpyDrones: number;
    troops: number;
  };
  event: ReturnType<typeof toGameEventEnvelope>;
  receiptRow: typeof processedCommands.$inferInsert;
};

type PlanetEconomyRow = typeof planetEconomies.$inferSelect;
type PlanetGarrisonRow = typeof planetGarrisons.$inferSelect;

export type FleetOrderBatchState = {
  economyByPlanetId: Map<string, PlanetEconomyRow>;
  reviewedEconomyStateVersionByPlanetId: ReadonlyMap<string, number>;
  garrisonByPlanetId: Map<string, PlanetGarrisonRow>;
  fleetShipsByFleetId: Map<string, Map<string, number>>;
  hangarShipsByPlanetId: Map<string, Map<string, number>>;
  dirtyEconomyPlanetIds: Set<string>;
  dirtyGarrisonPlanetIds: Set<string>;
  dirtyFleetIds: Set<string>;
  dirtyHangarPlanetIds: Set<string>;
  planetEvents: ReturnType<typeof toGameEventEnvelope>[];
};

export function createFleetOrderBatchState(input: {
  economies: readonly PlanetEconomyRow[];
  garrisons: readonly PlanetGarrisonRow[];
  fleetShipRows: readonly (typeof fleetShips.$inferSelect)[];
  hangarShipRows: readonly (typeof planetGarrisonShips.$inferSelect)[];
  accruePlanetIds: ReadonlySet<string>;
  now: Date;
}): FleetOrderBatchState {
  const reviewedEconomyStateVersionByPlanetId = new Map(
    input.economies.map((economy) => [economy.planetId, economy.stateVersion])
  );
  const dirtyEconomyPlanetIds = new Set<string>();
  const economyByPlanetId = new Map(input.economies.map((stored) => {
    const economy = { ...stored };
    if (input.accruePlanetIds.has(economy.planetId)) {
      const elapsedMs = Math.max(0, input.now.getTime() - economy.lastAccruedAt.getTime());
      if (elapsedMs > 0) {
        const accrued = accruePlanetEconomy({
          inventory: {
            metal: economy.inventoryMetal,
            gas: economy.inventoryGas,
            crystal: economy.inventoryCrystal
          },
          remainderMilli: {
            metal: economy.remainderMetalMilli,
            gas: economy.remainderGasMilli,
            crystal: economy.remainderCrystalMilli
          },
          perHour: {
            metal: economy.perHourMetal,
            gas: economy.perHourGas,
            crystal: economy.perHourCrystal
          },
          capacity: {
            metal: Math.max(economy.capacityMetal, economy.inventoryMetal),
            gas: Math.max(economy.capacityGas, economy.inventoryGas),
            crystal: Math.max(economy.capacityCrystal, economy.inventoryCrystal)
          },
          elapsedMs
        });
        economy.inventoryMetal = accrued.inventory.metal;
        economy.inventoryGas = accrued.inventory.gas;
        economy.inventoryCrystal = accrued.inventory.crystal;
        economy.remainderMetalMilli = accrued.remainderMilli.metal;
        economy.remainderGasMilli = accrued.remainderMilli.gas;
        economy.remainderCrystalMilli = accrued.remainderMilli.crystal;
        economy.lastAccruedAt = input.now;
        economy.stateVersion += 1;
        dirtyEconomyPlanetIds.add(economy.planetId);
      }
    }
    return [economy.planetId, economy] as const;
  }));
  const fleetShipsByFleetId = new Map<string, Map<string, number>>();
  for (const row of input.fleetShipRows) {
    const ships = fleetShipsByFleetId.get(row.fleetId) ?? new Map<string, number>();
    ships.set(row.shipModel, row.count);
    fleetShipsByFleetId.set(row.fleetId, ships);
  }
  const hangarShipsByPlanetId = new Map<string, Map<string, number>>();
  for (const row of input.hangarShipRows) {
    const ships = hangarShipsByPlanetId.get(row.planetId) ?? new Map<string, number>();
    ships.set(row.shipModel, row.count);
    hangarShipsByPlanetId.set(row.planetId, ships);
  }
  return {
    economyByPlanetId,
    reviewedEconomyStateVersionByPlanetId,
    garrisonByPlanetId: new Map(input.garrisons.map((row) => [row.planetId, { ...row }])),
    fleetShipsByFleetId,
    hangarShipsByPlanetId,
    dirtyEconomyPlanetIds,
    dirtyGarrisonPlanetIds: new Set(),
    dirtyFleetIds: new Set(),
    dirtyHangarPlanetIds: new Set(),
    planetEvents: []
  };
}

export async function persistFleetOrderBatchState(
  tx: DatabaseTransaction,
  state: FleetOrderBatchState
): Promise<void> {
  const economies = [...state.dirtyEconomyPlanetIds].map((planetId) => state.economyByPlanetId.get(planetId)!);
  for (const economyBatch of chunksByBindBudget(economies, 9, 1_000)) {
    const rows = sql.join(economyBatch.map((economy) => sql`(
      ${economy.planetId}::text,
      ${economy.inventoryMetal}::integer,
      ${economy.inventoryGas}::integer,
      ${economy.inventoryCrystal}::integer,
      ${economy.remainderMetalMilli}::double precision,
      ${economy.remainderGasMilli}::double precision,
      ${economy.remainderCrystalMilli}::double precision,
      ${economy.lastAccruedAt.toISOString()}::timestamptz,
      ${economy.stateVersion}::integer
    )`), sql`, `);
    await tx.execute(sql`
      update ${planetEconomies}
      set inventory_metal=next_state.inventory_metal,
          inventory_gas=next_state.inventory_gas,
          inventory_crystal=next_state.inventory_crystal,
          remainder_metal_milli=next_state.remainder_metal_milli,
          remainder_gas_milli=next_state.remainder_gas_milli,
          remainder_crystal_milli=next_state.remainder_crystal_milli,
          last_accrued_at=next_state.last_accrued_at,
          state_version=next_state.state_version
      from (values ${rows}) as next_state(
        planet_id,inventory_metal,inventory_gas,inventory_crystal,
        remainder_metal_milli,remainder_gas_milli,remainder_crystal_milli,
        last_accrued_at,state_version
      )
      where ${planetEconomies.planetId}=next_state.planet_id
    `);
  }

  const garrisons = [...state.dirtyGarrisonPlanetIds].map((planetId) => state.garrisonByPlanetId.get(planetId)!);
  for (const garrisonBatch of chunksByBindBudget(garrisons, 3, 1_000)) {
    const rows = sql.join(garrisonBatch.map((garrison) => sql`(
      ${garrison.planetId}::text,
      ${garrison.troops}::integer,
      ${garrison.spyDrones}::integer
    )`), sql`, `);
    await tx.execute(sql`
      update ${planetGarrisons}
      set troops=next_state.troops,
          spy_drones=next_state.spy_drones
      from (values ${rows}) as next_state(planet_id,troops,spy_drones)
      where ${planetGarrisons.planetId}=next_state.planet_id
    `);
  }

  const dirtyFleetIds = [...state.dirtyFleetIds];
  if (dirtyFleetIds.length > 0) {
    await tx.delete(fleetShips).where(textArrayIncludes(fleetShips.fleetId, dirtyFleetIds));
    const rows = dirtyFleetIds.flatMap((fleetId) => [...(state.fleetShipsByFleetId.get(fleetId) ?? [])]
      .filter(([, count]) => count > 0)
      .map(([shipModel, count]) => ({ fleetId, shipModel, count })));
    for (const batch of chunksByBindBudget(rows, 3, 2_000)) {
      await tx.insert(fleetShips).values(batch);
    }
  }

  const dirtyHangarPlanetIds = [...state.dirtyHangarPlanetIds];
  if (dirtyHangarPlanetIds.length > 0) {
    await tx.delete(planetGarrisonShips)
      .where(textArrayIncludes(planetGarrisonShips.planetId, dirtyHangarPlanetIds));
    const rows = dirtyHangarPlanetIds.flatMap((planetId) => [...(state.hangarShipsByPlanetId.get(planetId) ?? [])]
      .filter(([, count]) => count > 0)
      .map(([shipModel, count]) => ({ planetId, shipModel, count })));
    for (const batch of chunksByBindBudget(rows, 3, 2_000)) {
      await tx.insert(planetGarrisonShips).values(batch);
    }
  }

  await appendGameEvents(tx, state.planetEvents);
}

/**
 * Build one INSERT for an arbitrary number of order rows. Each column is a
 * single bound PostgreSQL array, so a dispatch no longer pays one round trip
 * per small VALUES chunk while every constraint and column type stays intact.
 */
export function buildFleetOrderRowsInsert(
  orderRows: readonly (typeof fleetOrders.$inferInsert)[]
): SQL {
  return sql`
    insert into ${fleetOrders} (
      id, fleet_id, actor_id, kind, origin_planet_id, target_planet_id,
      submitted_at, due_at, status, idempotency_key,
      rule_version, travel_rule_version, seed
    )
    select
      source.id,
      source.fleet_id,
      source.actor_id,
      source.kind,
      source.origin_planet_id,
      source.target_planet_id,
      source.submitted_at,
      source.due_at,
      source.status,
      source.idempotency_key,
      source.rule_version,
      source.travel_rule_version,
      source.seed
    from unnest(
      ${textArrayParameter(orderRows.map((row) => row.id))}::text[],
      ${textArrayParameter(orderRows.map((row) => row.fleetId))}::text[],
      ${textArrayParameter(orderRows.map((row) => row.actorId))}::text[],
      ${textArrayParameter(orderRows.map((row) => row.kind))}::text[],
      ${sql.param(orderRows.map((row) => row.originPlanetId))}::text[],
      ${textArrayParameter(orderRows.map((row) => row.targetPlanetId))}::text[],
      ${sql.param(orderRows.map((row) => row.submittedAt.toISOString()))}::timestamptz[],
      ${sql.param(orderRows.map((row) => row.dueAt.toISOString()))}::timestamptz[],
      ${textArrayParameter(orderRows.map((row) => row.status))}::text[],
      ${textArrayParameter(orderRows.map((row) => row.idempotencyKey))}::text[],
      ${textArrayParameter(orderRows.map((row) => row.battleRuleVersion))}::text[],
      ${textArrayParameter(orderRows.map((row) => row.travelRuleVersion))}::text[],
      ${textArrayParameter(orderRows.map((row) => row.seed))}::text[]
    ) as source(
      id, fleet_id, actor_id, kind, origin_planet_id, target_planet_id,
      submitted_at, due_at, status, idempotency_key,
      rule_version, travel_rule_version, seed
    )
  `;
}

export async function persistFleetOrderBatchMutations(
  tx: DatabaseTransaction,
  mutations: readonly FleetOrderBatchMutation[],
  mark: (stage: string) => void = () => {}
): Promise<void> {
  if (mutations.length === 0) return;
  // A large batch used to issue one multi-row INSERT per 32 orders. Bind the
  // same rows as parallel arrays and let PostgreSQL unnest them in a single
  // statement, matching the batch-write path below without weakening any
  // constraint or changing row contents.
  const orderRows = mutations.map((mutation) => mutation.orderRow);
  await tx.execute(buildFleetOrderRowsInsert(orderRows));
  mark("ordersWrite");
  const legRows = mutations.flatMap((mutation) => mutation.legRows);
  for (const batch of chunksByBindBudget(legRows, 12, 1_000)) {
    await tx.insert(fleetOrderLegs).values(batch);
  }
  mark("legsWrite");
  const unitRows = mutations.flatMap((mutation) => mutation.unitRows);
  for (const batch of chunksByBindBudget(unitRows, 12, 1_000)) {
    await tx.insert(fleetOrderUnits).values(batch);
  }
  mark("unitsWrite");
  for (const batch of chunksByBindBudget(mutations.map((mutation) => mutation.jobRow), 16, 1_000)) {
    await tx.insert(dueJobs).values(batch);
  }
  mark("jobsWrite");

  for (const mutationBatch of chunksByBindBudget(mutations, 10, 1_000)) {
    const fleetStateRows = sql.join(mutationBatch.map(({ fleetState }) => sql`(
      ${fleetState.id}::text,
      ${fleetState.status}::text,
      ${fleetState.stationedPlanetId}::text,
      ${fleetState.currentTargetId}::text,
      ${fleetState.dueAt?.toISOString() ?? null}::timestamptz,
      ${fleetState.cargoMetal}::integer,
      ${fleetState.cargoGas}::integer,
      ${fleetState.cargoCrystal}::integer,
      ${fleetState.cargoSpyDrones}::integer,
      ${fleetState.troops}::integer
    )`), sql`, `);
    await tx.execute(sql`
      update ${fleets}
      set status=next_state.status,
          stationed_planet_id=next_state.stationed_planet_id,
          current_target_id=next_state.current_target_id,
          due_at=next_state.due_at,
          cargo_metal=next_state.cargo_metal,
          cargo_gas=next_state.cargo_gas,
          cargo_crystal=next_state.cargo_crystal,
          cargo_spy_drones=next_state.cargo_spy_drones,
          troops=next_state.troops
      from (values ${fleetStateRows}) as next_state(
        id,status,stationed_planet_id,current_target_id,due_at,
        cargo_metal,cargo_gas,cargo_crystal,cargo_spy_drones,troops
      )
      where ${fleets.id}=next_state.id
    `);
  }
  mark("fleetsWrite");
  await appendGameEvents(tx, mutations.map((mutation) => mutation.event));
  mark("eventsWrite");
  for (const batch of chunksByBindBudget(mutations.map((mutation) => mutation.receiptRow), 8, 1_000)) {
    await tx.insert(processedCommands).values(batch);
  }
  mark("receiptsWrite");
}

function assertFleetCapacity(
  fleet: Fleet,
  cargo = fleet.cargo,
  spyDrones = fleet.spyDrones ?? 0
): void {
  if (fleetHangarLoad(fleet.ships) > fleet.capacity) {
    throw new FleetCommandError(409, "FLEET_HANGAR_CAPACITY_EXCEEDED", "Fleet hangar capacity exceeded");
  }
  if (fleetTonnageLoad({ troops: fleet.troops, cargo, spyDrones }) > fleet.cargoCapacity) {
    throw new FleetCommandError(409, "FLEET_TONNAGE_CAPACITY_EXCEEDED", "Fleet tonnage capacity exceeded");
  }
}

function assertCompositionAvailable(fleet: Fleet, composition: FleetComposition): void {
  const shipsAvailable = Object.entries(composition.ships).every(
    ([model, count]) => count <= (fleet.ships[model] ?? 0)
  );
  const cargoAvailable = composition.cargo.metal <= fleet.cargo.metal
    && composition.cargo.gas <= fleet.cargo.gas
    && composition.cargo.crystal <= fleet.cargo.crystal;
  if (!shipsAvailable || composition.troops > fleet.troops || !cargoAvailable) {
    throw new FleetCommandError(409, "COMPOSITION_UNAVAILABLE", "Fleet composition is unavailable");
  }
}

function assertCompositionMatchesFleet(fleet: Fleet, composition: FleetComposition): void {
  const shipModels = new Set(
    [...Object.keys(fleet.ships), ...Object.keys(composition.ships)]
      .filter((model) => !isFreighterModel(model) || composition.ships[model] !== undefined)
  );
  const shipsMatch = [...shipModels].every(
    (model) => (composition.ships[model] ?? 0) === (fleet.ships[model] ?? 0)
  );
  const cargoMatches = composition.cargo.metal === fleet.cargo.metal
    && composition.cargo.gas === fleet.cargo.gas
    && composition.cargo.crystal === fleet.cargo.crystal;
  if (!shipsMatch || composition.troops !== fleet.troops || !cargoMatches) {
    throw new FleetCommandError(
      409,
      "COMPOSITION_UNAVAILABLE",
      "A fleet stationed at an alliance planet cannot change its loadout"
    );
  }
}

export function assertKnownFleetShipModels(models: Iterable<string>): void {
  const assignableShipModels = new Set<string>(ASSIGNABLE_FLEET_SHIP_MODELS);
  if ([...models].some((model) => {
    try {
      getShipDefinition(model);
    } catch {
      return true;
    }
    return !assignableShipModels.has(model);
  })) {
    throw new FleetCommandError(
      409,
      "COMPOSITION_UNAVAILABLE",
      "Fleet composition contains an unknown ship model"
    );
  }
}

function planetChangedEvent(planetId: string) {
  return toGameEventEnvelope({
    id: createGameEventId(),
    type: "planet.changed",
    entityId: planetId,
    eventVersion: "planet-changed-1",
    payload: { planetId }
  });
}

function reconcileFleetLoadoutInBatch(input: {
  state: FleetOrderBatchState;
  actorId: string;
  fleetRow: FleetRow;
  originPlanetId: string;
  composition: FleetComposition;
  expectedLoadoutStateVersion?: number;
  cargoTonnageMultiplier: number;
}): { fleet: Fleet; changed: boolean } {
  const economy = input.state.economyByPlanetId.get(input.originPlanetId);
  if (!economy || economy.ownerId !== input.actorId) {
    throw new FleetCommandError(409, "CARGO_UNAVAILABLE", "Origin economy is unavailable");
  }
  const garrison = input.state.garrisonByPlanetId.get(input.originPlanetId);
  if (!garrison) {
    throw new FleetCommandError(409, "COMPOSITION_UNAVAILABLE", "Origin garrison is unavailable");
  }
  const fleetShipsByModel = input.state.fleetShipsByFleetId.get(input.fleetRow.id)
    ?? new Map<string, number>();
  const hangarShipsByModel = input.state.hangarShipsByPlanetId.get(input.originPlanetId)
    ?? new Map<string, number>();
  const allModels = new Set([
    ...fleetShipsByModel.keys(),
    ...hangarShipsByModel.keys(),
    ...Object.keys(input.composition.ships)
  ]);
  assertKnownFleetShipModels(allModels);
  const finalShips: Record<string, number> = {};
  let changed = input.composition.troops !== input.fleetRow.troops;
  for (const model of allModels) {
    const fleetCurrent = fleetShipsByModel.get(model) ?? 0;
    const hangarCurrent = hangarShipsByModel.get(model) ?? 0;
    const desired = input.composition.ships[model] ?? fleetCurrent;
    if (desired > fleetCurrent + hangarCurrent) {
      throw new FleetCommandError(409, "COMPOSITION_UNAVAILABLE", "Fleet composition is unavailable");
    }
    if (!isOriginalProductionItem(model) && desired > fleetCurrent) {
      throw new FleetCommandError(409, "COMPOSITION_UNAVAILABLE", "Historical Mk III ships cannot be newly assigned");
    }
    if (desired > 0) finalShips[model] = desired;
    if (desired !== fleetCurrent) changed = true;
  }
  const finalTroops = input.composition.troops;
  const availableTroops = input.fleetRow.troops + garrison.troops;
  if (finalTroops > availableTroops) {
    throw new FleetCommandError(409, "COMPOSITION_UNAVAILABLE", "Fleet composition is unavailable");
  }
  const cargoDelta = {
    metal: input.composition.cargo.metal - input.fleetRow.cargoMetal,
    gas: input.composition.cargo.gas - input.fleetRow.cargoGas,
    crystal: input.composition.cargo.crystal - input.fleetRow.cargoCrystal
  };
  if (cargoDelta.metal > economy.inventoryMetal
    || cargoDelta.gas > economy.inventoryGas
    || cargoDelta.crystal > economy.inventoryCrystal) {
    throw new FleetCommandError(409, "CARGO_UNAVAILABLE", "Origin cargo is unavailable");
  }
  if ((cargoDelta.metal < 0 && economy.inventoryMetal - cargoDelta.metal > economy.capacityMetal)
    || (cargoDelta.gas < 0 && economy.inventoryGas - cargoDelta.gas > economy.capacityGas)
    || (cargoDelta.crystal < 0 && economy.inventoryCrystal - cargoDelta.crystal > economy.capacityCrystal)) {
    throw new FleetCommandError(409, "PLANET_STORAGE_CAPACITY_EXCEEDED", "Returned cargo exceeds origin storage capacity");
  }
  if (cargoDelta.metal !== 0 || cargoDelta.gas !== 0 || cargoDelta.crystal !== 0) changed = true;
  const reviewedVersion = input.state.reviewedEconomyStateVersionByPlanetId.get(input.originPlanetId)
    ?? economy.stateVersion;
  if (changed && input.expectedLoadoutStateVersion !== reviewedVersion) {
    throw new FleetCommandError(409, "FLEET_LOADOUT_VERSION_STALE", "Fleet loadout changed after review");
  }
  const finalFleet = mapFleet({
    ...input.fleetRow,
    troops: finalTroops,
    cargoMetal: input.composition.cargo.metal,
    cargoGas: input.composition.cargo.gas,
    cargoCrystal: input.composition.cargo.crystal
  }, finalShips, input.cargoTonnageMultiplier);
  assertFleetCapacity(finalFleet, input.composition.cargo);
  if (!changed) return { fleet: finalFleet, changed: false };

  for (const model of allModels) {
    const fleetCurrent = fleetShipsByModel.get(model) ?? 0;
    const hangarCurrent = hangarShipsByModel.get(model) ?? 0;
    const desiredFleet = finalShips[model] ?? 0;
    const desiredHangar = fleetCurrent + hangarCurrent - desiredFleet;
    if (desiredFleet === 0) fleetShipsByModel.delete(model);
    else fleetShipsByModel.set(model, desiredFleet);
    if (desiredHangar === 0) hangarShipsByModel.delete(model);
    else hangarShipsByModel.set(model, desiredHangar);
  }
  input.state.fleetShipsByFleetId.set(input.fleetRow.id, fleetShipsByModel);
  input.state.hangarShipsByPlanetId.set(input.originPlanetId, hangarShipsByModel);
  input.state.dirtyFleetIds.add(input.fleetRow.id);
  input.state.dirtyHangarPlanetIds.add(input.originPlanetId);
  garrison.troops = availableTroops - finalTroops;
  input.state.dirtyGarrisonPlanetIds.add(input.originPlanetId);
  economy.inventoryMetal -= cargoDelta.metal;
  economy.inventoryGas -= cargoDelta.gas;
  economy.inventoryCrystal -= cargoDelta.crystal;
  economy.stateVersion += 1;
  input.state.dirtyEconomyPlanetIds.add(input.originPlanetId);
  input.state.planetEvents.push(planetChangedEvent(input.originPlanetId));
  return { fleet: finalFleet, changed: true };
}

function reconcileTransportCargoInBatch(input: {
  state: FleetOrderBatchState;
  actorId: string;
  originPlanetId: string;
  fleet: Fleet;
  cargo: Extract<FleetOrderRequest, { kind: "transport" }>["cargo"];
}): void {
  const economy = input.state.economyByPlanetId.get(input.originPlanetId);
  const requestedSpyDrones = input.cargo.spyDrones ?? 0;
  const garrison = input.state.garrisonByPlanetId.get(input.originPlanetId);
  if (!economy || economy.ownerId !== input.actorId) {
    throw new FleetCommandError(409, "CARGO_UNAVAILABLE", "Origin cargo is unavailable");
  }
  if (!garrison && (requestedSpyDrones > 0 || (input.fleet.spyDrones ?? 0) > 0)) {
    throw new FleetCommandError(409, "CARGO_UNAVAILABLE", "Origin garrison is unavailable");
  }
  const cargoDelta = {
    metal: input.cargo.metal - input.fleet.cargo.metal,
    gas: input.cargo.gas - input.fleet.cargo.gas,
    crystal: input.cargo.crystal - input.fleet.cargo.crystal
  };
  const droneDelta = requestedSpyDrones - (input.fleet.spyDrones ?? 0);
  if (cargoDelta.metal > economy.inventoryMetal
    || cargoDelta.gas > economy.inventoryGas
    || cargoDelta.crystal > economy.inventoryCrystal) {
    throw new FleetCommandError(409, "CARGO_UNAVAILABLE", "Origin cargo is unavailable");
  }
  if (droneDelta > (garrison?.spyDrones ?? 0)) {
    throw new FleetCommandError(409, "CARGO_UNAVAILABLE", "Origin spy drones are unavailable");
  }
  if ((cargoDelta.metal < 0 && economy.inventoryMetal - cargoDelta.metal > economy.capacityMetal)
    || (cargoDelta.gas < 0 && economy.inventoryGas - cargoDelta.gas > economy.capacityGas)
    || (cargoDelta.crystal < 0 && economy.inventoryCrystal - cargoDelta.crystal > economy.capacityCrystal)) {
    throw new FleetCommandError(409, "PLANET_STORAGE_CAPACITY_EXCEEDED", "Returned cargo exceeds origin storage capacity");
  }
  if (cargoDelta.metal !== 0 || cargoDelta.gas !== 0 || cargoDelta.crystal !== 0) {
    economy.inventoryMetal -= cargoDelta.metal;
    economy.inventoryGas -= cargoDelta.gas;
    economy.inventoryCrystal -= cargoDelta.crystal;
    economy.stateVersion += 1;
    input.state.dirtyEconomyPlanetIds.add(input.originPlanetId);
    input.state.planetEvents.push(planetChangedEvent(input.originPlanetId));
  }
  if (droneDelta !== 0) {
    garrison!.spyDrones -= droneDelta;
    input.state.dirtyGarrisonPlanetIds.add(input.originPlanetId);
    input.state.planetEvents.push(planetChangedEvent(input.originPlanetId));
  }
}

function fleetOrderRequestFingerprint(request: FleetOrderRequest): string {
  const canonicalRequest = request.kind === "attack"
    ? {
        ...request,
        composition: {
          ...request.composition,
          ships: Object.fromEntries(Object.entries(request.composition.ships)
            .filter(([, count]) => count > 0)
            .sort(([left], [right]) => left.localeCompare(right)))
        }
      }
    : request;
  return createHash("sha256").update(JSON.stringify(canonicalRequest)).digest("hex");
}

export async function reconcileFleetLoadout(
  tx: DatabaseTransaction,
  input: {
    actorId: string;
    fleetRow: FleetRow;
    originPlanetId: string;
    composition: FleetComposition;
    expectedLoadoutStateVersion?: number;
    expectedLoadoutRevision?: string;
    reviewedLoadoutStateVersion?: number;
    submittedAt: Date;
    cargoTonnageMultiplier: number;
  }
): Promise<{ fleet: Fleet; changed: boolean }> {
  const [origin] = await tx.select().from(planets)
    .where(eq(planets.id, input.originPlanetId)).for("no key update");
  if (!origin || origin.ownerId !== input.actorId) {
    throw new FleetCommandError(409, "ORIGIN_CHANGED", "Fleet origin is no longer available");
  }
  const [economyBeforeAccrual] = await tx.select().from(planetEconomies)
    .where(eq(planetEconomies.planetId, origin.id)).for("update");
  if (!economyBeforeAccrual) {
    throw new FleetCommandError(409, "CARGO_UNAVAILABLE", "Origin economy is unavailable");
  }
  const reviewedVersionChanged = input.expectedLoadoutStateVersion
    !== (input.reviewedLoadoutStateVersion ?? economyBeforeAccrual.stateVersion);
  // Accrual or another planet operation can advance the broad economy version
  // without changing this fleet. Accept an unchanged composition in that case,
  // but never let an older reviewed composition overwrite a newer loadout.
  const economy = await accrueLockedPlanetEconomy(tx, origin.id, input.submittedAt);
  const [garrison] = await tx.select().from(planetGarrisons)
    .where(eq(planetGarrisons.planetId, origin.id)).for("update");
  if (!garrison) {
    throw new FleetCommandError(409, "COMPOSITION_UNAVAILABLE", "Origin garrison is unavailable");
  }
  const fleetShipRows = await tx.select().from(fleetShips)
    .where(eq(fleetShips.fleetId, input.fleetRow.id)).for("update");
  const currentLoadoutRevision = fleetLoadoutRevision(input.fleetRow, fleetShipRows);
  if (input.expectedLoadoutRevision !== undefined
    && input.expectedLoadoutRevision !== currentLoadoutRevision) {
    throw new FleetCommandError(409, "FLEET_LOADOUT_VERSION_STALE", "Fleet loadout changed after review");
  }
  const hangarShipRows = await tx.select().from(planetGarrisonShips)
    .where(eq(planetGarrisonShips.planetId, origin.id)).for("update");
  const fleetShipsByModel = new Map(fleetShipRows.map((row) => [row.shipModel, row.count]));
  const hangarShipsByModel = new Map(hangarShipRows.map((row) => [row.shipModel, row.count]));
  const allModels = new Set([
    ...fleetShipsByModel.keys(),
    ...hangarShipsByModel.keys(),
    ...Object.keys(input.composition.ships)
  ]);
  assertKnownFleetShipModels(allModels);
  const finalShips: Record<string, number> = {};
  let changed = input.composition.troops !== input.fleetRow.troops;
  for (const model of allModels) {
    const available = (fleetShipsByModel.get(model) ?? 0) + (hangarShipsByModel.get(model) ?? 0);
    // Missing ship keys preserve the current carrier loadout for backwards
    // compatibility; an explicit zero is how the client unloads a model.
    const desired = input.composition.ships[model] ?? (fleetShipsByModel.get(model) ?? 0);
    if (desired > available) {
      throw new FleetCommandError(409, "COMPOSITION_UNAVAILABLE", "Fleet composition is unavailable");
    }
    if (!isOriginalProductionItem(model) && desired > (fleetShipsByModel.get(model) ?? 0)) {
      throw new FleetCommandError(409, "COMPOSITION_UNAVAILABLE", "Historical Mk III ships cannot be newly assigned");
    }
    if (desired > 0) finalShips[model] = desired;
    if (desired !== (fleetShipsByModel.get(model) ?? 0)) changed = true;
  }
  const finalTroops = input.composition.troops;
  const availableTroops = input.fleetRow.troops + garrison.troops;
  if (finalTroops > availableTroops) {
    throw new FleetCommandError(409, "COMPOSITION_UNAVAILABLE", "Fleet composition is unavailable");
  }
  const cargoDelta = {
    metal: input.composition.cargo.metal - input.fleetRow.cargoMetal,
    gas: input.composition.cargo.gas - input.fleetRow.cargoGas,
    crystal: input.composition.cargo.crystal - input.fleetRow.cargoCrystal
  };
  if (cargoDelta.metal > economy.inventoryMetal
    || cargoDelta.gas > economy.inventoryGas
    || cargoDelta.crystal > economy.inventoryCrystal) {
    throw new FleetCommandError(409, "CARGO_UNAVAILABLE", "Origin cargo is unavailable");
  }
  if ((cargoDelta.metal < 0 && economy.inventoryMetal - cargoDelta.metal > economy.capacityMetal)
    || (cargoDelta.gas < 0 && economy.inventoryGas - cargoDelta.gas > economy.capacityGas)
    || (cargoDelta.crystal < 0 && economy.inventoryCrystal - cargoDelta.crystal > economy.capacityCrystal)) {
    throw new FleetCommandError(409, "PLANET_STORAGE_CAPACITY_EXCEEDED", "Returned cargo exceeds origin storage capacity");
  }
  if (cargoDelta.metal !== 0 || cargoDelta.gas !== 0 || cargoDelta.crystal !== 0) changed = true;
  if (changed && input.expectedLoadoutRevision === undefined && reviewedVersionChanged) {
    throw new FleetCommandError(409, "FLEET_LOADOUT_VERSION_STALE", "Fleet loadout changed after review");
  }
  const finalFleet = mapFleet({
    ...input.fleetRow,
    troops: finalTroops,
    cargoMetal: input.composition.cargo.metal,
    cargoGas: input.composition.cargo.gas,
    cargoCrystal: input.composition.cargo.crystal
  }, finalShips, input.cargoTonnageMultiplier);
  assertFleetCapacity(finalFleet, input.composition.cargo);
  if (!changed) return { fleet: finalFleet, changed: false };

  for (const model of allModels) {
    const fleetCurrent = fleetShipsByModel.get(model) ?? 0;
    const hangarCurrent = hangarShipsByModel.get(model) ?? 0;
    const desiredFleet = finalShips[model] ?? 0;
    const desiredHangar = (fleetCurrent + hangarCurrent) - desiredFleet;
    if (desiredFleet === 0) {
      await tx.delete(fleetShips).where(and(eq(fleetShips.fleetId, input.fleetRow.id), eq(fleetShips.shipModel, model)));
    } else if (fleetCurrent === 0) {
      await tx.insert(fleetShips).values({ fleetId: input.fleetRow.id, shipModel: model, count: desiredFleet });
    } else if (fleetCurrent !== desiredFleet) {
      await tx.update(fleetShips).set({ count: desiredFleet }).where(and(eq(fleetShips.fleetId, input.fleetRow.id), eq(fleetShips.shipModel, model)));
    }
    if (desiredHangar === 0) {
      await tx.delete(planetGarrisonShips).where(and(eq(planetGarrisonShips.planetId, origin.id), eq(planetGarrisonShips.shipModel, model)));
    } else if (hangarCurrent === 0) {
      await tx.insert(planetGarrisonShips).values({ planetId: origin.id, shipModel: model, count: desiredHangar });
    } else if (hangarCurrent !== desiredHangar) {
      await tx.update(planetGarrisonShips).set({ count: desiredHangar }).where(and(eq(planetGarrisonShips.planetId, origin.id), eq(planetGarrisonShips.shipModel, model)));
    }
  }
  await tx.update(planetGarrisons).set({ troops: availableTroops - finalTroops })
    .where(eq(planetGarrisons.planetId, origin.id));
  await tx.update(fleets).set({
    troops: finalTroops,
    cargoMetal: input.composition.cargo.metal,
    cargoGas: input.composition.cargo.gas,
    cargoCrystal: input.composition.cargo.crystal
  }).where(eq(fleets.id, input.fleetRow.id));
  if (cargoDelta.metal !== 0 || cargoDelta.gas !== 0 || cargoDelta.crystal !== 0) {
    await tx.update(planetEconomies).set({
      inventoryMetal: economy.inventoryMetal - cargoDelta.metal,
      inventoryGas: economy.inventoryGas - cargoDelta.gas,
      inventoryCrystal: economy.inventoryCrystal - cargoDelta.crystal
    }).where(eq(planetEconomies.planetId, origin.id));
  }
  await tx.update(planetEconomies).set({ stateVersion: sql`${planetEconomies.stateVersion} + 1` })
    .where(eq(planetEconomies.planetId, origin.id));
  await appendGameEvent(tx, toGameEventEnvelope({
    id: createGameEventId(),
    type: "planet.changed",
    entityId: origin.id,
    eventVersion: "planet-changed-1",
    payload: { planetId: origin.id }
  }));
  return { fleet: finalFleet, changed: true };
}

function unitRows(orderId: string, composition: FleetComposition) {
  return [
    ...Object.entries(composition.ships).map(([model, count]) => ({
      orderId,
      unitType: `ship:${model}`,
      count
    })),
    { orderId, unitType: "troops", count: composition.troops },
    { orderId, unitType: "cargo:metal", count: composition.cargo.metal },
    { orderId, unitType: "cargo:gas", count: composition.cargo.gas },
    { orderId, unitType: "cargo:crystal", count: composition.cargo.crystal }
  ].filter((unit) => unit.count > 0);
}

async function reconstructLegacyFleetOrder(
  tx: DatabaseTransaction,
  idempotencyKey: string
): Promise<FleetOrder> {
  const [stored] = await tx
    .select()
    .from(fleetOrders)
    .where(eq(fleetOrders.idempotencyKey, idempotencyKey));
  if (!stored) throw new Error(`Legacy fleet order not found: ${idempotencyKey}`);

  const storedLegs = await tx
    .select()
    .from(fleetOrderLegs)
    .where(eq(fleetOrderLegs.orderId, stored.id))
    .orderBy(asc(fleetOrderLegs.sequence));
  let travelPlan;
  if (storedLegs.length > 0) {
    const legs = storedLegs.map((leg) => ({
      mode: leg.mode,
      fromSystemId: leg.fromSystemId,
      toSystemId: leg.toSystemId,
      viaPlanetId: leg.viaPlanetId,
      durationMs: leg.durationMs,
      startProgress: leg.startProgressPpm / 1_000_000,
      endProgress: leg.endProgressPpm / 1_000_000
    }));
    travelPlan = TravelPlanSchema.parse({
      strategy: legs.every((leg) => leg.mode === "local")
        ? "local"
        : legs.some((leg) => leg.mode === "cruise")
          ? "jump-then-cruise"
          : "alliance-jump",
      legs,
      totalDurationMs: legs.reduce((total, leg) => total + leg.durationMs, 0),
      speedPercent: 100
    });
  } else {
    const [target, origin] = await Promise.all([
      tx.select().from(planets).where(eq(planets.id, stored.targetPlanetId)).then((rows) => rows[0]),
      stored.originPlanetId
        ? tx.select().from(planets).where(eq(planets.id, stored.originPlanetId)).then((rows) => rows[0])
        : Promise.resolve(undefined)
    ]);
    if (!target) throw new Error(`Legacy fleet order target not found: ${stored.targetPlanetId}`);
    const fromSystemId = origin?.systemId ?? target.systemId;
    const durationMs = Math.max(0, stored.dueAt.getTime() - stored.submittedAt.getTime());
    travelPlan = TravelPlanSchema.parse({
      strategy: fromSystemId === target.systemId ? "local" : "jump-then-cruise",
      legs: [{
        mode: fromSystemId === target.systemId ? "local" : "cruise",
        fromSystemId,
        toSystemId: target.systemId,
        viaPlanetId: null,
        durationMs,
        startProgress: 0,
        endProgress: 1
      }],
      totalDurationMs: durationMs,
      speedPercent: 100
    });
  }

  return FleetOrderSchema.parse({
    id: stored.id,
    fleetId: stored.fleetId,
    actorId: stored.actorId,
    kind: stored.kind,
    originPlanetId: stored.originPlanetId,
    targetPlanetId: stored.targetPlanetId,
    submittedAt: stored.submittedAt.toISOString(),
    dueAt: stored.dueAt.toISOString(),
    ...(stored.kind==='attack'?{combatAt:new Date(battleWindowAt(stored.dueAt.getTime())).toISOString()}:{}),
    status: stored.status,
    travelPlan,
    idempotencyKey: stored.idempotencyKey
  });
}

export async function createFleetOrderInTransaction(
  tx: DatabaseTransaction,
  input: {
    actorId: string;
    request: FleetOrderRequest;
    submittedAt: Date;
    travelPlanOverride?: TravelPlan;
    markStage?: (stage: string) => void;
    prelockedBatchContext?: {
      fleetRow: FleetRow;
      activeDefenseFleetIds: ReadonlySet<string>;
      reviewedLoadoutStateVersion?: number;
      shipRows: readonly (typeof fleetShips.$inferSelect)[];
      cargoTonnageMultiplier: number;
      shieldedPlanetIds: ReadonlySet<string>;
      hostileMotherships: Awaited<ReturnType<typeof lockMothershipsForHostileCommand>> | null;
      authorization: Awaited<ReturnType<typeof lockFleetDispatchAuthorization>>;
      originRelation: Awaited<ReturnType<typeof lockAllianceDiplomacyRelation>>;
      targetMapRegion: typeof systems.$inferSelect.mapRegion;
      targetRecoveryProtected: boolean;
      battleWindowOpenVerified: boolean;
      batchState?: FleetOrderBatchState;
    };
    mutationBuffer?: FleetOrderBatchMutation[];
    /** Internal strategy guard, run after normal military target/origin locks. */
    validateLockedTarget?: (target: typeof planets.$inferSelect) => Promise<void>;
  }
): Promise<{ order: FleetOrder; replayed: boolean }> {
  if (!input.prelockedBatchContext) await lockAllianceGovernanceShared(tx);
  input.markStage?.("governance");
  const request = input.request;
  const requestFingerprint = fleetOrderRequestFingerprint(request);
  if (!input.prelockedBatchContext) await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${request.idempotencyKey}, 0))`);

    const processed = input.prelockedBatchContext
      ? undefined
      : (await tx.select().from(processedCommands).where(eq(processedCommands.idempotencyKey, request.idempotencyKey)))[0];
    if (processed) {
      if (processed.actorId !== input.actorId) {
        throw new FleetCommandError(409, "IDEMPOTENCY_CONFLICT", "Idempotency key is already in use");
      }
      let order: FleetOrder;
      if (processed.responseVersion === "fleet-order-1") {
        order = await reconstructLegacyFleetOrder(tx, request.idempotencyKey);
      } else if (processed.responseVersion === "fleet-order-2") {
        const current = FleetOrderSchema.safeParse(processed.response);
        if (!current.success) {
          throw new FleetCommandError(409, "IDEMPOTENCY_CONFLICT", "Idempotency key is already in use");
        }
        order = current.data;
      } else if (processed.responseVersion === "fleet-order-3") {
        const current = FleetOrderSchema.safeParse(processed.response.order);
        if (processed.response.requestFingerprint !== requestFingerprint || !current.success) {
          throw new FleetCommandError(409, "IDEMPOTENCY_CONFLICT", "Idempotency key is already in use");
        }
        order = current.data;
      } else {
        throw new FleetCommandError(409, "IDEMPOTENCY_CONFLICT", "Idempotency key is already in use");
      }
      return { order, replayed: true };
    }

    input.markStage?.("idempotency");
    if (!input.prelockedBatchContext) await lockFleetCommand(tx, request.fleetId);
    input.markStage?.("fleetLock");
    const hostileMotherships = request.kind === "attack"
      ? input.prelockedBatchContext
        ? input.prelockedBatchContext.hostileMotherships
        : await lockMothershipsForHostileCommand(tx, {
            actorId: input.actorId,
            targetPlanetId: request.targetPlanetId
          })
      : null;
    const actorMothership = hostileMotherships?.actor ?? null;
    input.markStage?.("mothershipLocks");

    const fleetRow = input.prelockedBatchContext?.fleetRow
      ?? (await tx.select().from(fleets).where(eq(fleets.id, request.fleetId)).for("update"))[0];
    if (!fleetRow) throw new FleetCommandError(404, "FLEET_NOT_FOUND", "Fleet not found");
    if (fleetRow.ownerId !== input.actorId) {
      throw new FleetCommandError(403, "FLEET_NOT_OWNED", "Fleet is not owned by actor");
    }
    if (request.kind === "attack" && fleetRow.avoidCombat) {
      throw new FleetCommandError(409, "FLEET_AVOIDING_COMBAT", "避战状态的航母不能参与战斗");
    }
    const activeDefense = input.prelockedBatchContext
      ? input.prelockedBatchContext.activeDefenseFleetIds.has(request.fleetId)
      : Boolean((await tx.select({ id: battleEngagements.id })
          .from(battleEngagements)
          .where(and(
            eq(battleEngagements.status, "active"),
            sql`${battleEngagements.defenderFleetIds} @> ${JSON.stringify([request.fleetId])}::jsonb`
          )))[0]);
    if (activeDefense) {
      throw new FleetCommandError(409, "FLEET_NOT_IDLE", "Fleet is participating in active combat");
    }

    const shipRows = input.prelockedBatchContext?.shipRows
      ?? await tx.select().from(fleetShips).where(eq(fleetShips.fleetId, fleetRow.id));
    const cargoTonnageMultiplier = input.prelockedBatchContext?.cargoTonnageMultiplier
      ?? await cargoTonnageMultiplierPpm(tx, input.actorId);
    const fleet = mapFleet(fleetRow, Object.fromEntries(
      shipRows.map((ship) => [ship.shipModel, ship.count])
    ), cargoTonnageMultiplier);
    if (fleet.ownerId !== input.actorId) {
      throw new FleetCommandError(403, "FLEET_NOT_OWNED", "Fleet is not owned by actor");
    }
    if (fleet.status !== "idle") {
      throw new FleetCommandError(409, "FLEET_NOT_IDLE", "Fleet is not idle");
    }
    if (request.kind !== "attack") assertFleetCapacity(fleet);

    input.markStage?.("fleetState");
    const authorization = input.prelockedBatchContext?.authorization
      ?? await lockFleetDispatchAuthorization(tx, {
          actorId: input.actorId,
          targetPlanetId: request.targetPlanetId,
          originPlanetId: request.originPlanetId
        });
    const { relayPlanetIds, target, targetRelation } = authorization;
    input.markStage?.("authorization");
    await input.validateLockedTarget?.(target);
    const targetMapRegion = input.prelockedBatchContext?.targetMapRegion
      ?? (await tx.select({ mapRegion: systems.mapRegion })
        .from(systems)
        .where(eq(systems.id, target.systemId)))[0]?.mapRegion;
    assertFleetCarrierAllowedForMapRegion({
      carrierModel: fleetRow.carrierModel,
      mapRegion: targetMapRegion
    });
    const origin = input.prelockedBatchContext
      ? authorization.origin
      : request.originPlanetId === null
      ? null
      : await tx.select().from(planets)
          .where(eq(planets.id, request.originPlanetId))
          .then((rows) => rows[0] ?? null);
    if (input.prelockedBatchContext && (
      fleetRow.id !== request.fleetId
      || target.id !== request.targetPlanetId
      || (origin?.id ?? null) !== request.originPlanetId
    )) throw new Error("Fleet batch prelock context does not match request");
    const originChanged = request.originPlanetId === null
      ? fleet.stationedPlanetId !== null
      : origin === null || fleet.stationedPlanetId !== origin.id || origin.systemId !== fleet.systemId;
    if (originChanged) {
      throw new FleetCommandError(409, "ORIGIN_CHANGED", "Fleet origin is no longer available");
    }
    if (input.prelockedBatchContext
      ? Boolean(fleet.stationedPlanetId && input.prelockedBatchContext.shieldedPlanetIds.has(fleet.stationedPlanetId))
      : await originHasActiveShield(tx, fleet.stationedPlanetId, input.submittedAt)) {
      throw new FleetCommandError(409, "SHIELD_RESTRICTED", "出发星球的母舰护盾已开启，暂时无法派遣");
    }
    assertFleetOrderTargetAllowed({
      kind: request.kind,
      relation: targetRelation,
      originPlanetId: request.originPlanetId,
      targetPlanetId: target.id
    });
    if (input.prelockedBatchContext
      ? input.prelockedBatchContext.shieldedPlanetIds.has(target.id)
      : await originHasActiveShield(tx, target.id, input.submittedAt)) {
      throw new FleetCommandError(409, "TARGET_SHIELDED", "Target is protected by an active shield");
    }
    if (request.kind === "attack"
      && (input.prelockedBatchContext
        ? input.prelockedBatchContext.targetRecoveryProtected
        : await isRecoveryProtectedTarget(tx, target.id, input.submittedAt))) {
      throw new FleetCommandError(409, "TARGET_PROTECTED", "Target is under recovery protection");
    }
    input.markStage?.("protection");
    const originRelation = input.prelockedBatchContext?.originRelation ?? (origin?.ownerId === input.actorId
      ? "own"
      : origin?.ownerId
        ? await lockAllianceDiplomacyRelation(tx, input.actorId, origin.ownerId)
        : "other");
    if (request.kind === "attack") {
      if (!origin || fleet.stationedPlanetId !== origin.id
        || fleet.systemId !== origin.systemId) {
        throw new FleetCommandError(409, "ORIGIN_CHANGED", "Fleet origin is no longer available");
      }
      assertKnownFleetShipModels([
        ...Object.keys(fleet.ships),
        ...Object.keys(request.composition.ships)
      ]);
      if (origin.ownerId === input.actorId) {
        if (request.expectedLoadoutStateVersion === undefined) {
          throw new FleetCommandError(409, "FLEET_LOADOUT_VERSION_STALE", "Fleet loadout review is required");
        }
        const reconciled = input.prelockedBatchContext?.batchState
          ? reconcileFleetLoadoutInBatch({
              state: input.prelockedBatchContext.batchState,
              actorId: input.actorId,
              fleetRow,
              originPlanetId: origin.id,
              composition: request.composition,
              expectedLoadoutStateVersion: request.expectedLoadoutStateVersion,
              cargoTonnageMultiplier
            })
          : await reconcileFleetLoadout(tx, {
              actorId: input.actorId,
              fleetRow,
              originPlanetId: origin.id,
              composition: request.composition,
              expectedLoadoutStateVersion: request.expectedLoadoutStateVersion,
              reviewedLoadoutStateVersion: input.prelockedBatchContext?.reviewedLoadoutStateVersion,
              submittedAt: input.submittedAt,
              cargoTonnageMultiplier
            });
        Object.assign(fleet, reconciled.fleet);
      } else if (originRelation === "alliance-member" || originRelation === "friendly") {
        assertCompositionMatchesFleet(fleet, request.composition);
        assertFleetCapacity(fleet, request.composition.cargo);
      } else {
        throw new FleetCommandError(409, "ORIGIN_CHANGED", "Fleet origin is no longer available");
      }
    }
    if (request.kind === "transport") {
      if (!origin || origin.ownerId !== input.actorId) {
        throw new FleetCommandError(409, "ORIGIN_CHANGED", "Transport origin is not owned by actor");
      }
      const requestedSpyDrones = request.cargo.spyDrones ?? 0;
      if (fleet.troops + request.cargo.metal + request.cargo.gas + request.cargo.crystal + requestedSpyDrones <= 0) {
        throw new FleetCommandError(409, 'TRANSPORT_CARGO_EMPTY', '运输至少需要装载一种货物：金属、燃气、水晶、登陆兵或间谍无人机');
      }
      if (fleetTonnageLoad({ troops: fleet.troops, cargo: request.cargo, spyDrones: requestedSpyDrones })
        > effectiveFleetTonnageCapacity(fleet.ships, cargoTonnageMultiplier)) {
        throw new FleetCommandError(
          409,
          "FLEET_TONNAGE_CAPACITY_EXCEEDED",
          "Fleet tonnage capacity exceeded"
        );
      }
      if (input.prelockedBatchContext?.batchState) {
        reconcileTransportCargoInBatch({
          state: input.prelockedBatchContext.batchState,
          actorId: input.actorId,
          originPlanetId: origin.id,
          fleet,
          cargo: request.cargo
        });
      } else {
        const economy = await accrueLockedPlanetEconomy(tx, origin.id, input.submittedAt);
        const [originGarrison] = await tx.select().from(planetGarrisons)
          .where(eq(planetGarrisons.planetId, origin.id)).for("update");
        if (!economy || economy.ownerId !== input.actorId) {
          throw new FleetCommandError(409, "CARGO_UNAVAILABLE", "Origin cargo is unavailable");
        }
        if (!originGarrison && (requestedSpyDrones > 0 || (fleet.spyDrones ?? 0) > 0)) {
          throw new FleetCommandError(409, "CARGO_UNAVAILABLE", "Origin garrison is unavailable");
        }
        const cargoDelta = {
          metal: request.cargo.metal - fleet.cargo.metal,
          gas: request.cargo.gas - fleet.cargo.gas,
          crystal: request.cargo.crystal - fleet.cargo.crystal
        };
        const droneDelta = requestedSpyDrones - (fleet.spyDrones ?? 0);
        if (cargoDelta.metal > economy.inventoryMetal
          || cargoDelta.gas > economy.inventoryGas
          || cargoDelta.crystal > economy.inventoryCrystal) {
          throw new FleetCommandError(409, "CARGO_UNAVAILABLE", "Origin cargo is unavailable");
        }
        if (droneDelta > (originGarrison?.spyDrones ?? 0)) {
          throw new FleetCommandError(409, "CARGO_UNAVAILABLE", "Origin spy drones are unavailable");
        }
        if ((cargoDelta.metal < 0
            && economy.inventoryMetal - cargoDelta.metal > economy.capacityMetal)
          || (cargoDelta.gas < 0
            && economy.inventoryGas - cargoDelta.gas > economy.capacityGas)
          || (cargoDelta.crystal < 0
            && economy.inventoryCrystal - cargoDelta.crystal > economy.capacityCrystal)) {
          throw new FleetCommandError(
            409,
            "PLANET_STORAGE_CAPACITY_EXCEEDED",
            "Returned cargo exceeds origin storage capacity"
          );
        }
        if (cargoDelta.metal !== 0 || cargoDelta.gas !== 0 || cargoDelta.crystal !== 0) {
          await tx.update(planetEconomies).set({
            inventoryMetal: economy.inventoryMetal - cargoDelta.metal,
            inventoryGas: economy.inventoryGas - cargoDelta.gas,
            inventoryCrystal: economy.inventoryCrystal - cargoDelta.crystal,
            stateVersion: sql`${planetEconomies.stateVersion} + 1`
          }).where(eq(planetEconomies.planetId, origin.id));
          await appendGameEvent(tx, planetChangedEvent(origin.id));
        }
        if (droneDelta !== 0) {
          await tx.update(planetGarrisons).set({
            spyDrones: (originGarrison?.spyDrones ?? 0) - droneDelta
          }).where(eq(planetGarrisons.planetId, origin.id));
          await appendGameEvent(tx, planetChangedEvent(origin.id));
        }
      }
    }
    if (request.kind === "attack") assertCompositionAvailable(fleet, request.composition);
    assertFleetCapacity(
      fleet,
      request.kind === "transport" ? request.cargo : fleet.cargo,
      request.kind === "transport" ? request.cargo.spyDrones ?? 0 : fleet.spyDrones ?? 0
    );
    input.markStage?.("loadout");
    const normalTravelPlan = input.travelPlanOverride
      ? null
      : await planFleetTravelInTransaction(tx, {
          actorId: input.actorId,
          fleetId: fleet.id,
            targetPlanetId: target.id,
            now: input.submittedAt,
            relayPlanetIds
        });
    const travelPlan = input.travelPlanOverride
      ?? travelPlanAtSpeed(normalTravelPlan!, request.speedPercent ?? 100);
    if (request.kind === "attack") {
      const recoveryEnded = await endRecoveryProtectionForHostileCommand(tx, {
        mothership: actorMothership,
        originPlanetId: request.originPlanetId,
        actorId: input.actorId,
        now: input.submittedAt
      });
      if (recoveryEnded && input.prelockedBatchContext?.hostileMotherships?.actor) {
        input.prelockedBatchContext.hostileMotherships.actor.recoveryProtectionEndsAt = null;
      }
    }
    input.markStage?.("travel");
    const orderId = createTimeOrderedId();
    const dueAt = new Date(input.submittedAt.getTime() + travelPlan.totalDurationMs);
    if (!input.prelockedBatchContext?.battleWindowOpenVerified) {
      await assertAttackWindowOpen(tx,target.id,dueAt,request.kind);
    }
    const order = FleetOrderSchema.parse({
      id: orderId,
      fleetId: fleet.id,
      actorId: input.actorId,
      kind: request.kind,
      originPlanetId: origin?.id ?? null,
      targetPlanetId: target.id,
      submittedAt: input.submittedAt.toISOString(),
      dueAt: dueAt.toISOString(),
      ...(request.kind==='attack'?{combatAt:new Date(battleWindowAt(dueAt.getTime())).toISOString()}:{}),
      status: "scheduled",
      travelPlan,
      idempotencyKey: request.idempotencyKey
    });

    const orderRow:typeof fleetOrders.$inferInsert={
      id: order.id,
      fleetId: order.fleetId,
      actorId: order.actorId,
      kind: order.kind,
      originPlanetId: order.originPlanetId,
      targetPlanetId: order.targetPlanetId,
      submittedAt: input.submittedAt,
      dueAt,
      status: order.status,
      idempotencyKey: order.idempotencyKey,
      battleRuleVersion: currentBattleRules.ruleVersion,
      travelRuleVersion: travelRules.ruleVersion,
      seed: randomUUID()
    };
    const legRows=travelPlan.legs.map((leg, sequence) => ({
      orderId,
      sequence,
      mode: leg.mode,
      fromSystemId: leg.fromSystemId,
      toSystemId: leg.toSystemId,
      viaPlanetId: leg.viaPlanetId,
      durationMs: leg.durationMs,
      startProgressPpm: Math.round(leg.startProgress * 1_000_000),
      endProgressPpm: Math.round(leg.endProgress * 1_000_000)
    }));
    const units = request.kind === "attack"
      // Freeze transports for reports and hull destruction; v3 excludes them from combat.
      ? unitRows(orderId, { ...request.composition, ships: {
          ...request.composition.ships,
          ...Object.fromEntries(Object.entries(fleet.ships).filter(([model]) => isFreighterModel(model)))
        } })
      : request.kind === "transport"
        ? [
            { orderId, unitType: "troops", count: fleet.troops },
            { orderId, unitType: "cargo:metal", count: request.cargo.metal },
            { orderId, unitType: "cargo:gas", count: request.cargo.gas },
            { orderId, unitType: "cargo:crystal", count: request.cargo.crystal },
            { orderId, unitType: "cargo:spyDrones", count: request.cargo.spyDrones ?? 0 }
          ]
        : [];
    const jobRow:typeof dueJobs.$inferInsert={
      id: createTimeOrderedId(),
      kind: request.kind,
      entityId: orderId,
      dueAt,
      status: "scheduled"
    };
    const event=toGameEventEnvelope({
      id: createGameEventId(),
      type: "fleet.changed",
      entityId: fleet.id,
      eventVersion: "fleet-changed-1",
      payload: { fleetId: fleet.id }
    });
    const receiptRow:typeof processedCommands.$inferInsert={
      idempotencyKey: request.idempotencyKey,
      actorId: input.actorId,
      responseVersion: "fleet-order-3",
      response: { requestFingerprint, order }
    };
    if(input.mutationBuffer){
      if(!input.prelockedBatchContext)throw new Error("Fleet order mutation buffering requires a prelocked batch context");
      input.mutationBuffer.push({
        orderRow,
        legRows,
        unitRows:units,
        jobRow,
        fleetState:{
          id:fleet.id,
          status:"traveling",
          stationedPlanetId:null,
          currentTargetId:target.id,
          dueAt,
          cargoMetal:request.kind==="transport"?request.cargo.metal:fleet.cargo.metal,
          cargoGas:request.kind==="transport"?request.cargo.gas:fleet.cargo.gas,
          cargoCrystal:request.kind==="transport"?request.cargo.crystal:fleet.cargo.crystal,
          cargoSpyDrones:request.kind==="transport"?request.cargo.spyDrones??0:fleet.spyDrones??0,
          troops:fleet.troops
        },
        event,
        receiptRow
      });
    }else{
      await tx.insert(fleetOrders).values(orderRow);
      await tx.insert(fleetOrderLegs).values(legRows);
      if (units.length > 0) await tx.insert(fleetOrderUnits).values(units);
      await tx.insert(dueJobs).values(jobRow);
      await tx.update(fleets).set({
        status:"traveling",stationedPlanetId:null,currentTargetId:target.id,dueAt,
        ...(request.kind==="transport"?{
          cargoMetal:request.cargo.metal,cargoGas:request.cargo.gas,
          cargoCrystal:request.cargo.crystal,cargoSpyDrones:request.cargo.spyDrones??0
        }:{})
      }).where(eq(fleets.id,fleet.id));
      await appendGameEvent(tx,event);
      await tx.insert(processedCommands).values(receiptRow);
    }
  input.markStage?.("persistence");
  return { order, replayed: false };
}

export async function createFleetOrder(
  database: Database,
  input: {
    actorId: string;
    request: FleetOrderRequest;
    submittedAt: Date;
    onTiming?: (timing: FleetOrderTiming) => void;
  }
): Promise<{ order: FleetOrder; replayed: boolean }> {
  const started = performance.now();
  let poolWaitMs = 0;
  let transactionWorkMs = 0;
  const stagesMs: Record<string, number> = {};
  try {
    return await database.orm.transaction(async tx => {
      const transactionStarted = performance.now();
      poolWaitMs = transactionStarted - started;
      let previous = transactionStarted;
      const markStage = (stage: string) => {
        const now = performance.now();
        stagesMs[stage] = Math.round((now - previous) * 100) / 100;
        previous = now;
      };
      try {
        return await createFleetOrderInTransaction(tx, { ...input, markStage });
      } finally {
        markStage("remaining");
        transactionWorkMs = performance.now() - transactionStarted;
      }
    }, { isolationLevel: "read committed" });
  } finally {
    // Operational logging must never affect the command's result.
    try {
      input.onTiming?.({
        kind: input.request.kind,
        totalMs: Math.round(performance.now() - started),
        poolWaitMs: Math.round(poolWaitMs),
        transactionWorkMs: Math.round(transactionWorkMs),
        stagesMs
      });
    } catch {}
  }
}
