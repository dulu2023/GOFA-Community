import { createGameEventId } from "./game-events.js";
import { createHash } from "node:crypto";
import {
  FleetLoadoutMultiResultSchema,
  FleetLoadoutSnapshotSchema,
  type FleetLoadoutBatchRequest,
  type FleetLoadoutMultiIssue,
  type FleetLoadoutMultiRequest,
  type FleetLoadoutMultiResult,
  type FleetLoadoutSnapshot,
  type FleetLoadoutTransferRequest
} from "@gofa/contracts";
import {
  ASSIGNABLE_FLEET_SHIP_MODELS,
  isOriginalProductionItem,
  type AssignableFleetShipModel
} from "@gofa/content/structure-function-rules";
import {
  allocateCapacityTieredTotals,
  carrierHangarCapacity,
  effectiveFleetTonnageCapacity,
  fleetHangarLoad,
  fleetTonnageCapacity,
  fleetTonnageLoad
} from "@gofa/domain";
import { CARRIER_MODELS, type CarrierModel } from "@gofa/content/carrier-rules";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { Database } from "./db.js";
import { readCommanderSkillModifiers } from "./commander-skill-modifiers.js";
import { lockFleetCommand, lockFleetCommands, type DatabaseTransaction } from "./fleet-travel.js";
import { accrueLockedPlanetEconomy } from "./planet-economy.js";
import { appendGameEvents } from "./game-events.js";
import { retryPostgresTransaction } from "./fleet-dispatch-batches.js";
import { jsonbTextArrayOverlaps, textArrayIncludes } from "./postgres-bulk.js";
import {
  fleetLoadoutRevision,
  fleetLoadoutRevisionForSnapshotFleet
} from "./fleet-loadout-revision.js";
import {
  allianceMembers,
  battleEngagements,
  fleetShips,
  fleets,
  planetEconomies,
  planetGarrisonShips,
  planetGarrisons,
  planets,
  players,
  playerGodstones,
  processedCommands
} from "./schema.js";

type ShipTransferRequest = Omit<
  Extract<FleetLoadoutTransferRequest, { assetKind: "ship" }>,
  "expectedStateVersion"
> & { expectedStateVersion?: number };
type ResourceTransferRequest = Omit<
  Extract<FleetLoadoutTransferRequest, { assetKind: "resource" }>,
  "expectedStateVersion"
> & { expectedStateVersion?: number };
type TroopTransferRequest = Omit<
  Extract<FleetLoadoutTransferRequest, { assetKind: "troops" }>,
  "expectedStateVersion"
> & { expectedStateVersion?: number };

export type FleetLoadoutTransferCommand =
  | ShipTransferRequest
  | ResourceTransferRequest
  | TroopTransferRequest;

export type FleetLoadoutErrorCode =
  | "CARRIER_MODEL_UNKNOWN"
  | "FLEET_AT_ALLIANCE_PLANET"
  | "FLEET_DOCKED"
  | "FLEET_HANGAR_CAPACITY_EXCEEDED"
  | "FLEET_IN_ACTIVE_BATTLE"
  | "FLEET_IN_SYSTEM_SPACE"
  | "FLEET_LOADOUT_VERSION_STALE"
  | "FLEET_NOT_FOUND"
  | "FLEET_NOT_IDLE"
  | "FLEET_NOT_OWNED"
  | "FLEETS_NOT_COLOCATED"
  | "FLEET_RESOURCE_INSUFFICIENT"
  | "FLEET_SHIP_INSUFFICIENT"
  | "FLEET_TONNAGE_CAPACITY_EXCEEDED"
  | "FLEET_TROOPS_INSUFFICIENT"
  | "FLEET_WRONG_LOCATION"
  | "IDEMPOTENCY_CONFLICT"
  | "PLANET_ECONOMY_NOT_FOUND"
  | "PLANET_GARRISON_NOT_FOUND"
  | "PLANET_RESOURCE_INSUFFICIENT"
  | "PLANET_SHIP_INSUFFICIENT"
  | "PLANET_STORAGE_CAPACITY_EXCEEDED"
  | "PLANET_TROOPS_INSUFFICIENT"
  | "PLANET_SPY_DRONES_INSUFFICIENT"
  | "SHIP_MODEL_NOT_ASSIGNABLE";

export class FleetLoadoutCommandError extends Error {
  public constructor(
    public readonly statusCode: number,
    public readonly code: FleetLoadoutErrorCode,
    message = code
  ) {
    super(message);
    this.name = "FleetLoadoutCommandError";
  }
}

export class FleetLoadoutMultiCommandError extends Error {
  public readonly statusCode = 409;
  public readonly code = "FLEET_MULTI_LOADOUT_REJECTED" as const;

  public constructor(public readonly issues: readonly FleetLoadoutMultiIssue[]) {
    super("所选航母无法统一装配");
    this.name = "FleetLoadoutMultiCommandError";
  }
}

function fail(code: FleetLoadoutErrorCode, statusCode = 409): never {
  throw new FleetLoadoutCommandError(statusCode, code);
}

function fingerprint(values: readonly unknown[]): string {
  return createHash("sha256").update(JSON.stringify(values)).digest("hex");
}

function transferFingerprint(input: {
  fleetId: string;
  expectedPlanetId?: string;
  request: FleetLoadoutTransferCommand;
}): string {
  const asset = input.request.assetKind === "ship"
    ? input.request.model
    : input.request.assetKind === "resource"
      ? input.request.resource
      : null;
  return fingerprint([
    "fleet-loadout-transfer-1",
    input.fleetId,
    input.expectedPlanetId ?? null,
    input.request.assetKind,
    asset,
    input.request.quantity,
    input.request.direction,
    input.request.expectedStateVersion ?? null
  ]);
}

function batchFingerprint(input: { fleetId: string; request: FleetLoadoutBatchRequest }): string {
  const shipEntries = Object.entries(input.request.shipCounts ?? {});
  const shipCounts = shipEntries.length > 0
    ? shipEntries.sort(([left], [right]) => left.localeCompare(right))
    : null;
  const cargo = input.request.cargo
    ? [input.request.cargo.metal, input.request.cargo.gas, input.request.cargo.crystal]
    : null;
  return fingerprint([
    "fleet-loadout-batch-1",
    input.fleetId,
    input.request.expectedStateVersion,
    shipCounts,
    cargo,
    input.request.troops ?? null,
    // Preserve pre-drone receipts exactly when the new field is omitted.
    ...(input.request.spyDrones === undefined ? [] : ["spyDrones", input.request.spyDrones])
  ]);
}

function multiBatchFingerprint(request: FleetLoadoutMultiRequest): string {
  const fleets = [...request.fleets]
    .sort((left, right) => left.fleetId.localeCompare(right.fleetId))
    .map(entry => entry.expectedLoadoutRevision === undefined
      ? [entry.fleetId, entry.expectedStateVersion]
      : [entry.fleetId, entry.expectedStateVersion, entry.expectedLoadoutRevision]);
  const shipEntries = Object.entries(request.shipCounts ?? {});
  const shipCounts = shipEntries.length > 0
    ? shipEntries.sort(([left], [right]) => left.localeCompare(right))
    : null;
  return fingerprint([
    "fleet-multi-loadout-1",
    fleets,
    shipCounts,
    request.cargo ? [request.cargo.metal, request.cargo.gas, request.cargo.crystal] : null,
    request.troops ?? null,
    request.spyDrones ?? null,
    // Keep the literal in the receipt so retries from both legacy balanced
    // clients and current capacity-tiered clients remain conflict-safe.
    ...(request.distribution === undefined ? [] : ["distribution", request.distribution])
  ]);
}

function shipMap(rows: readonly { shipModel: string; count: number }[]): Record<string, number> {
  return Object.fromEntries(rows.filter((row) => row.count > 0)
    .map((row) => [row.shipModel, row.count]));
}

function chunks<T>(items: readonly T[], size: number): T[][] {
  const result: T[][] = [];
  for (let index = 0; index < items.length; index += size) result.push(items.slice(index, index + size));
  return result;
}

function balancedShare(total: number, index: number, count: number, offset = 0): number {
  const remainderIndex = (index - offset % count + count) % count;
  return Math.floor(total / count) + (remainderIndex < total % count ? 1 : 0);
}

async function cargoTonnageMultiplierPpm(
  tx: DatabaseTransaction,
  playerId: string
): Promise<number> {
  const [player] = await tx.select({ commanderSeasonId: players.commanderSeasonId })
    .from(players)
    .where(eq(players.id, playerId));
  if (!player?.commanderSeasonId) return 1_000_000;
  return (await readCommanderSkillModifiers(tx, playerId, player.commanderSeasonId))
    .cargoTonnageMultiplierPpm;
}

async function isSameAlliance(
  tx: DatabaseTransaction,
  actorId: string,
  ownerId: string | null
): Promise<boolean> {
  if (ownerId === null || ownerId === actorId) return false;
  const memberships = await tx.select().from(allianceMembers)
    .where(inArray(allianceMembers.playerId, [actorId, ownerId]));
  const actorAllianceId = memberships.find((row) => row.playerId === actorId)?.allianceId;
  return actorAllianceId !== undefined
    && actorAllianceId === memberships.find((row) => row.playerId === ownerId)?.allianceId;
}

export async function readPlayerFleetAvoidance(database:Database,actorId:string) {
  // Separate endpoint: the deployed legacy client uses strict Fleet schemas.
  return database.orm.select({fleetId:fleets.id,avoidCombat:fleets.avoidCombat}).from(fleets).where(eq(fleets.ownerId,actorId));
}

export async function setFleetAvoidCombat(database: Database, input: {
  actorId: string; fleetId: string; avoidCombat: boolean; idempotencyKey: string;
}): Promise<{fleetId:string;avoidCombat:boolean}> {
  return database.orm.transaction(async tx => {
    await lockFleetCommand(tx,input.fleetId);
    const [fleet]=await tx.select().from(fleets).where(eq(fleets.id,input.fleetId)).for("update");
    if(!fleet) fail("FLEET_NOT_FOUND",404);
    if(fleet.ownerId!==input.actorId) fail("FLEET_NOT_OWNED",403);
    const requestFingerprint=fingerprint([input.fleetId,input.avoidCombat]);
    const [receipt]=await tx.select().from(processedCommands).where(eq(processedCommands.idempotencyKey,input.idempotencyKey));
    if(receipt){
      if(receipt.actorId!==input.actorId||receipt.responseVersion!=="fleet-avoid-combat-1"||receipt.response.requestFingerprint!==requestFingerprint)fail("IDEMPOTENCY_CONFLICT");
      return {fleetId:input.fleetId,avoidCombat:input.avoidCombat};
    }
    if(fleet.status!=="idle"&&fleet.status!=="docked")fail("FLEET_NOT_IDLE");
    if(await isActiveDefender(tx,fleet.id))fail("FLEET_IN_ACTIVE_BATTLE");
    await tx.update(fleets).set({avoidCombat:input.avoidCombat}).where(eq(fleets.id,fleet.id));
    await tx.insert(processedCommands).values({idempotencyKey:input.idempotencyKey,actorId:input.actorId,responseVersion:"fleet-avoid-combat-1",response:{requestFingerprint}});
    await appendGameEvents(tx,[{id: createGameEventId(),type:"fleet.changed",entityId:fleet.id,eventVersion:"fleet-changed-1",payload:{fleetId:fleet.id}}]);
    return {fleetId:fleet.id,avoidCombat:input.avoidCombat};
  });
}

async function isActiveDefender(tx: DatabaseTransaction, fleetId: string): Promise<boolean> {
  const [engagement] = await tx.select({ id: battleEngagements.id })
    .from(battleEngagements)
    .where(and(
      eq(battleEngagements.status, "active"),
      sql`${battleEngagements.defenderFleetIds} @> ${JSON.stringify([fleetId])}::jsonb`
    ));
  return engagement !== undefined;
}

type FleetRow = typeof fleets.$inferSelect;
type PlanetRow = typeof planets.$inferSelect;
type EconomyRow = typeof planetEconomies.$inferSelect;
type GarrisonRow = typeof planetGarrisons.$inferSelect;

export function fleetLoadoutRevisionForSnapshot(snapshot: FleetLoadoutSnapshot): string {
  return fleetLoadoutRevisionForSnapshotFleet(snapshot.fleet);
}

function carrierModel(value: string): CarrierModel {
  const model = CARRIER_MODELS.find((candidate) => candidate === value);
  if (!model) fail("CARRIER_MODEL_UNKNOWN");
  return model;
}

function godstoneCounts(rows: readonly { type: string; count: number }[]) {
  return {
    redGodstone: rows.find((row) => row.type === "redGodstone")?.count ?? 0,
    yellowGodstone: rows.find((row) => row.type === "yellowGodstone")?.count ?? 0,
    blueGodstone: rows.find((row) => row.type === "blueGodstone")?.count ?? 0
  };
}

function fleetSnapshot(
  row: FleetRow,
  ships: Record<string, number>,
  cargoTonnageMultiplier: number
) {
  const model = carrierModel(row.carrierModel);
  return {
    id: row.id,
    ownerId: row.ownerId,
    ...(row.name ? { name: row.name } : {}),
    carrierModel: model,
    carrierLevel: row.carrierLevel,
    carrierGodstoneType: row.carrierGodstoneType,
    capacity: carrierHangarCapacity(model, row.carrierLevel),
    cargoCapacity: effectiveFleetTonnageCapacity(
      fleetTonnageCapacity(ships),
      cargoTonnageMultiplier
    ),
    systemId: row.systemId,
    stationedPlanetId: row.stationedPlanetId,
    status: row.status as "idle" | "traveling" | "docked" | "destroyed",
    ships,
    troops: row.troops,
    spyDrones: row.cargoSpyDrones,
    cargo: {
      metal: row.cargoMetal,
      gas: row.cargoGas,
      crystal: row.cargoCrystal
    }
  };
}

function buildSnapshot(input: {
  now: Date;
  fleet: FleetRow;
  fleetShipRows: readonly { shipModel: string; count: number }[];
  planet: PlanetRow | null;
  economy: EconomyRow | null;
  garrison: GarrisonRow | null;
  hangarShipRows: readonly { shipModel: string; count: number }[];
  godstones: readonly { type: string; count: number }[];
  cargoTonnageMultiplier: number;
  editabilityReason: FleetLoadoutSnapshot["editabilityReason"];
}): FleetLoadoutSnapshot {
  const ships = shipMap(input.fleetShipRows);
  const fleet = fleetSnapshot(input.fleet, ships, input.cargoTonnageMultiplier);
  const exposePlanet = input.planet !== null && input.economy !== null && input.garrison !== null;
  return FleetLoadoutSnapshotSchema.parse({
    version: "fleet-loadout-1",
    stateVersion: input.economy?.stateVersion ?? 0,
    loadoutRevision: fleetLoadoutRevision(input.fleet, input.fleetShipRows),
    serverNow: input.now.toISOString(),
    fleet,
    planet: exposePlanet
      ? {
          id: input.planet!.id,
          ownerId: input.planet!.ownerId!,
          ships: shipMap(input.hangarShipRows),
          troops: input.garrison!.troops,
          spyDrones: input.garrison!.spyDrones,
          resources: {
            metal: input.economy!.inventoryMetal,
            gas: input.economy!.inventoryGas,
            crystal: input.economy!.inventoryCrystal
          },
          capacity: {
            metal: input.economy!.capacityMetal,
            gas: input.economy!.capacityGas,
            crystal: input.economy!.capacityCrystal
          }
        }
      : null,
    godstones: godstoneCounts(input.godstones),
    hangarLoad: fleetHangarLoad(ships),
    tonnageLoad: fleetTonnageLoad(fleet),
    combatShipLoad: fleetHangarLoad(ships),
    cargoLoad: fleetTonnageLoad(fleet),
    editable: input.editabilityReason === null,
    editabilityReason: input.editabilityReason
  });
}

async function readLockedLoadout(
  tx: DatabaseTransaction,
  input: { actorId: string; fleetId: string; now: Date }
): Promise<FleetLoadoutSnapshot> {
  const [fleet] = await tx.select().from(fleets)
    .where(eq(fleets.id, input.fleetId)).for("update");
  if (!fleet) fail("FLEET_NOT_FOUND", 404);
  if (fleet.ownerId !== input.actorId) fail("FLEET_NOT_OWNED", 403);

  let reason: FleetLoadoutSnapshot["editabilityReason"] = null;
  if (fleet.status === "docked") reason = "FLEET_DOCKED";
  else if (fleet.status !== "idle") reason = "FLEET_NOT_IDLE";
  else if (fleet.stationedPlanetId === null) reason = "FLEET_IN_SYSTEM_SPACE";

  const planet = fleet.stationedPlanetId === null
    ? null
    : (await tx.select().from(planets)
        .where(eq(planets.id, fleet.stationedPlanetId)).for("update"))[0] ?? null;
  if (reason === null && (!planet || fleet.systemId !== planet.systemId)) {
    reason = "FLEET_WRONG_LOCATION";
  }

  const alliancePlanet = planet
    ? await isSameAlliance(tx, input.actorId, planet.ownerId)
    : false;
  if (reason === null && alliancePlanet) reason = "FLEET_AT_ALLIANCE_PLANET";
  if (reason === null && planet?.ownerId !== input.actorId) reason = "FLEET_WRONG_LOCATION";
  if (reason === null && await isActiveDefender(tx, fleet.id)) {
    reason = "FLEET_IN_ACTIVE_BATTLE";
  }

  let economy: EconomyRow | null = null;
  let garrison: GarrisonRow | null = null;
  let hangarShipRows: { shipModel: string; count: number }[] = [];
  if (planet?.ownerId === input.actorId) {
    economy = await accrueLockedPlanetEconomy(tx, planet.id, input.now);
    [garrison] = await tx.select().from(planetGarrisons)
      .where(eq(planetGarrisons.planetId, planet.id)).for("update");
    if (!garrison) fail("PLANET_GARRISON_NOT_FOUND");
    hangarShipRows = await tx.select().from(planetGarrisonShips)
      .where(eq(planetGarrisonShips.planetId, planet.id)).for("update");
  }
  const fleetShipRows = await tx.select().from(fleetShips)
    .where(eq(fleetShips.fleetId, fleet.id)).for("update");
  const godstones = await tx.select().from(playerGodstones)
    .where(eq(playerGodstones.playerId, input.actorId));
  const cargoTonnageMultiplier = await cargoTonnageMultiplierPpm(tx, input.actorId);
  return buildSnapshot({
    now: input.now,
    fleet,
    fleetShipRows,
    planet: planet?.ownerId === input.actorId ? planet : null,
    economy,
    garrison,
    hangarShipRows,
    godstones,
    cargoTonnageMultiplier,
    editabilityReason: reason
  });
}

export async function readFleetLoadout(
  database: Database,
  input: { actorId: string; fleetId: string; readAt: Date }
): Promise<FleetLoadoutSnapshot> {
  return database.orm.transaction(async (tx) => {
    await lockFleetCommand(tx, input.fleetId);
    return readLockedLoadout(tx, {
      actorId: input.actorId,
      fleetId: input.fleetId,
      now: input.readAt
    });
  }, { isolationLevel: "read committed" });
}

/**
 * Read a coherent set of loadouts with one timestamp and one transaction.
 * Fleet advisory locks are taken in lexical order before any planet lock so
 * two overlapping selections cannot invert their lock order.
 */
export async function readFleetLoadouts(
  database: Database,
  input: { actorId: string; fleetIds: readonly string[]; readAt: Date }
): Promise<FleetLoadoutSnapshot[]> {
  return retryPostgresTransaction(() => database.orm.transaction(async tx => {
    const orderedIds = [...input.fleetIds].sort();
    await lockFleetCommands(tx, orderedIds);
    const lockedFleets = await tx.select().from(fleets)
      .where(textArrayIncludes(fleets.id, orderedIds)).orderBy(asc(fleets.id)).for("update");
    const fleetById = new Map(lockedFleets.map(fleet => [fleet.id, fleet]));
    for (const fleetId of orderedIds) {
      const fleet = fleetById.get(fleetId);
      if (!fleet) fail("FLEET_NOT_FOUND", 404);
      if (fleet.ownerId !== input.actorId) fail("FLEET_NOT_OWNED", 403);
    }
    const stationIds = new Set(lockedFleets.map(fleet => fleet.stationedPlanetId));
    if (stationIds.size !== 1 || stationIds.has(null)) fail("FLEETS_NOT_COLOCATED");
    const planetId = lockedFleets[0]!.stationedPlanetId!;
    const [planet] = await tx.select().from(planets).where(eq(planets.id, planetId)).for("update");

    const activeDefenderRows = await tx.select({ defenderFleetIds: battleEngagements.defenderFleetIds })
      .from(battleEngagements).where(and(
        eq(battleEngagements.status, "active"),
        jsonbTextArrayOverlaps(battleEngagements.defenderFleetIds, orderedIds)
      ));
    const activeDefenderIds = new Set(activeDefenderRows.flatMap(row =>
      Array.isArray(row.defenderFleetIds) ? row.defenderFleetIds.map(String) : []));
    let actorAllianceId: string | undefined;
    let planetOwnerAllianceId: string | undefined;
    if (planet?.ownerId && planet.ownerId !== input.actorId) {
      const memberships = await tx.select().from(allianceMembers)
        .where(inArray(allianceMembers.playerId, [input.actorId, planet.ownerId]));
      actorAllianceId = memberships.find(row => row.playerId === input.actorId)?.allianceId;
      planetOwnerAllianceId = memberships.find(row => row.playerId === planet.ownerId)?.allianceId;
    }

    const ownedPlanet = planet?.ownerId === input.actorId ? planet : null;
    const economy = ownedPlanet ? await accrueLockedPlanetEconomy(tx, ownedPlanet.id, input.readAt) : null;
    const [garrison] = ownedPlanet
      ? await tx.select().from(planetGarrisons).where(eq(planetGarrisons.planetId, ownedPlanet.id)).for("update")
      : [undefined];
    if (ownedPlanet && !garrison) fail("PLANET_GARRISON_NOT_FOUND");
    const [hangarShipRows, fleetShipRows, godstones, cargoTonnageMultiplier] = await Promise.all([
      ownedPlanet
        ? tx.select().from(planetGarrisonShips).where(eq(planetGarrisonShips.planetId, ownedPlanet.id)).for("update")
        : Promise.resolve([]),
      tx.select().from(fleetShips).where(textArrayIncludes(fleetShips.fleetId, orderedIds))
        .orderBy(asc(fleetShips.fleetId), asc(fleetShips.shipModel)).for("update"),
      tx.select().from(playerGodstones).where(eq(playerGodstones.playerId, input.actorId)),
      cargoTonnageMultiplierPpm(tx, input.actorId)
    ]);
    const shipsByFleetId = Map.groupBy(fleetShipRows, row => row.fleetId);
    const snapshots = new Map<string, FleetLoadoutSnapshot>();
    for (const fleet of lockedFleets) {
      let reason: FleetLoadoutSnapshot["editabilityReason"] = null;
      if (fleet.status === "docked") reason = "FLEET_DOCKED";
      else if (fleet.status !== "idle") reason = "FLEET_NOT_IDLE";
      else if (!planet || fleet.systemId !== planet.systemId) reason = "FLEET_WRONG_LOCATION";
      else if (planet.ownerId !== input.actorId) {
        reason = actorAllianceId !== undefined && actorAllianceId === planetOwnerAllianceId
          ? "FLEET_AT_ALLIANCE_PLANET"
          : "FLEET_WRONG_LOCATION";
      }
      if (reason === null && activeDefenderIds.has(fleet.id)) reason = "FLEET_IN_ACTIVE_BATTLE";
      snapshots.set(fleet.id, buildSnapshot({
        now: input.readAt,
        fleet,
        fleetShipRows: shipsByFleetId.get(fleet.id) ?? [],
        planet: ownedPlanet,
        economy,
        garrison: garrison ?? null,
        hangarShipRows,
        godstones,
        cargoTonnageMultiplier,
        editabilityReason: reason
      }));
    }
    return input.fleetIds.map(fleetId => snapshots.get(fleetId)!);
  }, { isolationLevel: "read committed" }));
}

function resourceColumns(resource: "metal" | "gas" | "crystal") {
  if (resource === "metal") {
    return {
      fleet: "cargoMetal" as const,
      inventory: "inventoryMetal" as const,
      capacity: "capacityMetal" as const
    };
  }
  if (resource === "gas") {
    return {
      fleet: "cargoGas" as const,
      inventory: "inventoryGas" as const,
      capacity: "capacityGas" as const
    };
  }
  return {
    fleet: "cargoCrystal" as const,
    inventory: "inventoryCrystal" as const,
    capacity: "capacityCrystal" as const
  };
}

async function writeShipCount(
  tx: DatabaseTransaction,
  input: {
    location: "fleet" | "planet";
    fleetId: string;
    planetId: string;
    model: AssignableFleetShipModel;
    current: number;
    next: number;
  }
): Promise<void> {
  if (input.location === "fleet") {
    if (input.next === 0) {
      await tx.delete(fleetShips).where(and(
        eq(fleetShips.fleetId, input.fleetId),
        eq(fleetShips.shipModel, input.model)
      ));
    } else if (input.current === 0) {
      await tx.insert(fleetShips).values({
        fleetId: input.fleetId,
        shipModel: input.model,
        count: input.next
      });
    } else {
      await tx.update(fleetShips).set({ count: input.next }).where(and(
        eq(fleetShips.fleetId, input.fleetId),
        eq(fleetShips.shipModel, input.model)
      ));
    }
    return;
  }
  if (input.next === 0) {
    await tx.delete(planetGarrisonShips).where(and(
      eq(planetGarrisonShips.planetId, input.planetId),
      eq(planetGarrisonShips.shipModel, input.model)
    ));
  } else if (input.current === 0) {
    await tx.insert(planetGarrisonShips).values({
      planetId: input.planetId,
      shipModel: input.model,
      count: input.next
    });
  } else {
    await tx.update(planetGarrisonShips).set({ count: input.next }).where(and(
      eq(planetGarrisonShips.planetId, input.planetId),
      eq(planetGarrisonShips.shipModel, input.model)
    ));
  }
}

async function writeShipCountsBatch(
  tx: DatabaseTransaction,
  input: {
    location: "fleet" | "planet";
    locationId: string;
    counts: Readonly<Record<string, number>>;
  }
): Promise<void> {
  const rows = Object.entries(input.counts).map(([shipModel, count]) => ({
    ship_model: shipModel,
    count
  }));
  const serializedRows = JSON.stringify(rows);
  if (input.location === "fleet") {
    await tx.execute(sql`
      with desired as (
        select ship_model, count
        from jsonb_to_recordset(${serializedRows}::jsonb)
          as desired_rows(ship_model text, count integer)
      ), deleted as (
        delete from ${fleetShips}
        using desired
        where ${fleetShips.fleetId} = ${input.locationId}
          and ${fleetShips.shipModel} = desired.ship_model
          and desired.count = 0
      )
      insert into ${fleetShips} ("fleet_id", "ship_model", "count")
      select ${input.locationId}, desired.ship_model, desired.count
      from desired
      where desired.count > 0
      on conflict ("fleet_id", "ship_model")
      do update set "count" = excluded."count"
      where ${fleetShips.count} is distinct from excluded."count"
    `);
    return;
  }
  await tx.execute(sql`
    with desired as (
      select ship_model, count
      from jsonb_to_recordset(${serializedRows}::jsonb)
        as desired_rows(ship_model text, count integer)
    ), deleted as (
      delete from ${planetGarrisonShips}
      using desired
      where ${planetGarrisonShips.planetId} = ${input.locationId}
        and ${planetGarrisonShips.shipModel} = desired.ship_model
        and desired.count = 0
    )
    insert into ${planetGarrisonShips} ("planet_id", "ship_model", "count")
    select ${input.locationId}, desired.ship_model, desired.count
    from desired
    where desired.count > 0
    on conflict ("planet_id", "ship_model")
    do update set "count" = excluded."count"
    where ${planetGarrisonShips.count} is distinct from excluded."count"
  `);
}

const assignableShipModels = new Set<string>(ASSIGNABLE_FLEET_SHIP_MODELS);

export async function transferFleetLoadoutAsset(
  database: Database,
  input: {
    actorId: string;
    fleetId: string;
    request: FleetLoadoutTransferCommand;
    submittedAt: Date;
    expectedPlanetId?: string;
    afterFleetLock?: () => void | Promise<void>;
  }
): Promise<FleetLoadoutSnapshot> {
  return database.orm.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${input.request.idempotencyKey}, 0))`);
    const requestFingerprint = transferFingerprint(input);
    const [processed] = await tx.select().from(processedCommands)
      .where(eq(processedCommands.idempotencyKey, input.request.idempotencyKey));
    if (processed) {
      const parsed = FleetLoadoutSnapshotSchema.safeParse(processed.response.snapshot);
      if (processed.actorId !== input.actorId
        || processed.responseVersion !== "fleet-loadout-transfer-1"
        || processed.response.requestFingerprint !== requestFingerprint
        || !parsed.success) fail("IDEMPOTENCY_CONFLICT");
      return parsed.data;
    }

    await lockFleetCommand(tx, input.fleetId);
    const [fleet] = await tx.select().from(fleets)
      .where(eq(fleets.id, input.fleetId)).for("update");
    if (!fleet) fail("FLEET_NOT_FOUND", 404);
    await input.afterFleetLock?.();
    if (fleet.ownerId !== input.actorId) fail("FLEET_NOT_OWNED", 403);
    if (fleet.status === "docked") fail("FLEET_DOCKED");
    if (fleet.status !== "idle") fail("FLEET_NOT_IDLE");
    if (fleet.stationedPlanetId === null) fail("FLEET_IN_SYSTEM_SPACE");
    if (await isActiveDefender(tx, fleet.id)) fail("FLEET_IN_ACTIVE_BATTLE");

    const [planet] = await tx.select().from(planets)
      .where(eq(planets.id, fleet.stationedPlanetId)).for("update");
    if (!planet || planet.systemId !== fleet.systemId) fail("FLEET_WRONG_LOCATION");
    if (input.expectedPlanetId !== undefined && planet.id !== input.expectedPlanetId) {
      fail("FLEET_WRONG_LOCATION");
    }
    if (await isSameAlliance(tx, input.actorId, planet.ownerId)) {
      fail("FLEET_AT_ALLIANCE_PLANET");
    }
    if (planet.ownerId !== input.actorId) fail("FLEET_WRONG_LOCATION");

    const [economyBeforeAccrual] = await tx.select().from(planetEconomies)
      .where(eq(planetEconomies.planetId, planet.id)).for("update");
    if (!economyBeforeAccrual) fail("PLANET_ECONOMY_NOT_FOUND");
    let economy = await accrueLockedPlanetEconomy(tx, planet.id, input.submittedAt);
    if (economy.ownerId !== input.actorId) fail("FLEET_WRONG_LOCATION");
    if (input.request.expectedStateVersion !== undefined
      && economyBeforeAccrual.stateVersion !== input.request.expectedStateVersion) {
      fail("FLEET_LOADOUT_VERSION_STALE");
    }
    const [garrison] = await tx.select().from(planetGarrisons)
      .where(eq(planetGarrisons.planetId, planet.id)).for("update");
    if (!garrison) fail("PLANET_GARRISON_NOT_FOUND");
    let hangarShipRows = await tx.select().from(planetGarrisonShips)
      .where(eq(planetGarrisonShips.planetId, planet.id)).for("update");
    let fleetShipRows = await tx.select().from(fleetShips)
      .where(eq(fleetShips.fleetId, fleet.id)).for("update");

    const fleetShipCounts = shipMap(fleetShipRows);
    const capacity = carrierHangarCapacity(carrierModel(fleet.carrierModel), fleet.carrierLevel);
    const cargoTonnageMultiplier = await cargoTonnageMultiplierPpm(tx, input.actorId);
    const tonnageCapacity = effectiveFleetTonnageCapacity(
      fleetTonnageCapacity(fleetShipCounts),
      cargoTonnageMultiplier
    );
    const tonnageLoad = fleetTonnageLoad({
      troops: fleet.troops,
      spyDrones: fleet.cargoSpyDrones,
      cargo: { metal: fleet.cargoMetal, gas: fleet.cargoGas, crystal: fleet.cargoCrystal }
    });
    if (input.request.direction === "embark") {
      if (fleetHangarLoad(fleetShipCounts) > capacity) fail("FLEET_HANGAR_CAPACITY_EXCEEDED");
      if (tonnageLoad > tonnageCapacity) fail("FLEET_TONNAGE_CAPACITY_EXCEEDED");
    }
    if (input.request.assetKind === "ship") {
      if (!assignableShipModels.has(input.request.model)) fail("SHIP_MODEL_NOT_ASSIGNABLE");
      if (input.request.direction === "embark" && !isOriginalProductionItem(input.request.model)) fail("SHIP_MODEL_NOT_ASSIGNABLE");
      const model = input.request.model as AssignableFleetShipModel;
      const hangarCount = shipMap(hangarShipRows)[model] ?? 0;
      const fleetCount = fleetShipCounts[model] ?? 0;
      if (input.request.direction === "embark" && hangarCount < input.request.quantity) {
        fail("PLANET_SHIP_INSUFFICIENT");
      }
      if (input.request.direction === "disembark" && fleetCount < input.request.quantity) {
        fail("FLEET_SHIP_INSUFFICIENT");
      }
      const nextHangarCount = input.request.direction === "embark"
        ? hangarCount - input.request.quantity
        : hangarCount + input.request.quantity;
      const nextFleetCount = input.request.direction === "embark"
        ? fleetCount + input.request.quantity
        : fleetCount - input.request.quantity;
      const nextFleetShips = { ...fleetShipCounts, [model]: nextFleetCount };
      if (input.request.direction === "embark" && fleetHangarLoad(nextFleetShips) > capacity) {
        fail("FLEET_HANGAR_CAPACITY_EXCEEDED");
      }
      const nextTonnageCapacity = effectiveFleetTonnageCapacity(
        fleetTonnageCapacity(nextFleetShips),
        cargoTonnageMultiplier
      );
      if (input.request.direction === "disembark"
        && nextTonnageCapacity < tonnageCapacity
        && tonnageLoad > nextTonnageCapacity) {
        fail("FLEET_TONNAGE_CAPACITY_EXCEEDED");
      }
      await writeShipCount(tx, {
        location: "planet",
        fleetId: fleet.id,
        planetId: planet.id,
        model,
        current: hangarCount,
        next: nextHangarCount
      });
      await writeShipCount(tx, {
        location: "fleet",
        fleetId: fleet.id,
        planetId: planet.id,
        model,
        current: fleetCount,
        next: nextFleetCount
      });
    } else if (input.request.assetKind === "resource") {
      const columns = resourceColumns(input.request.resource);
      const planetCount = economy[columns.inventory];
      const fleetCount = fleet[columns.fleet];
      if (input.request.direction === "embark" && planetCount < input.request.quantity) {
        fail("PLANET_RESOURCE_INSUFFICIENT");
      }
      if (input.request.direction === "disembark" && fleetCount < input.request.quantity) {
        fail("FLEET_RESOURCE_INSUFFICIENT");
      }
      const nextPlanetCount = input.request.direction === "embark"
        ? planetCount - input.request.quantity
        : planetCount + input.request.quantity;
      const nextFleetCount = input.request.direction === "embark"
        ? fleetCount + input.request.quantity
        : fleetCount - input.request.quantity;
      if (nextPlanetCount > economy[columns.capacity]) fail("PLANET_STORAGE_CAPACITY_EXCEEDED");
      const nextFleet = { ...fleet, [columns.fleet]: nextFleetCount };
      if (input.request.direction === "embark" && fleetTonnageLoad({
          troops: nextFleet.troops,
          spyDrones: nextFleet.cargoSpyDrones,
          cargo: {
            metal: nextFleet.cargoMetal,
            gas: nextFleet.cargoGas,
            crystal: nextFleet.cargoCrystal
          }
        }) > effectiveFleetTonnageCapacity(
          fleetTonnageCapacity(fleetShipCounts),
          cargoTonnageMultiplier
        )) fail("FLEET_TONNAGE_CAPACITY_EXCEEDED");
      await tx.update(fleets).set({ [columns.fleet]: nextFleetCount })
        .where(eq(fleets.id, fleet.id));
      economy = (await tx.update(planetEconomies).set({
        [columns.inventory]: nextPlanetCount,
        stateVersion: sql`${planetEconomies.stateVersion} + 1`
      }).where(eq(planetEconomies.planetId, planet.id)).returning())[0]!;
    } else {
      if (input.request.direction === "embark" && garrison.troops < input.request.quantity) {
        fail("PLANET_TROOPS_INSUFFICIENT");
      }
      if (input.request.direction === "disembark" && fleet.troops < input.request.quantity) {
        fail("FLEET_TROOPS_INSUFFICIENT");
      }
      const nextPlanetTroops = input.request.direction === "embark"
        ? garrison.troops - input.request.quantity
        : garrison.troops + input.request.quantity;
      const nextFleetTroops = input.request.direction === "embark"
        ? fleet.troops + input.request.quantity
        : fleet.troops - input.request.quantity;
      if (input.request.direction === "embark" && fleetTonnageLoad({
        troops: nextFleetTroops,
        spyDrones: fleet.cargoSpyDrones,
        cargo: { metal: fleet.cargoMetal, gas: fleet.cargoGas, crystal: fleet.cargoCrystal }
      }) > effectiveFleetTonnageCapacity(
        fleetTonnageCapacity(fleetShipCounts),
        cargoTonnageMultiplier
      )) fail("FLEET_TONNAGE_CAPACITY_EXCEEDED");
      await tx.update(planetGarrisons).set({ troops: nextPlanetTroops })
        .where(eq(planetGarrisons.planetId, planet.id));
      await tx.update(fleets).set({ troops: nextFleetTroops }).where(eq(fleets.id, fleet.id));
    }

    if (input.request.assetKind !== "resource") {
      economy = (await tx.update(planetEconomies).set({
        stateVersion: sql`${planetEconomies.stateVersion} + 1`
      }).where(eq(planetEconomies.planetId, planet.id)).returning())[0]!;
    }

    const [updatedFleet] = await tx.select().from(fleets)
      .where(eq(fleets.id, fleet.id));
    const [updatedGarrison] = await tx.select().from(planetGarrisons)
      .where(eq(planetGarrisons.planetId, planet.id));
    hangarShipRows = await tx.select().from(planetGarrisonShips)
      .where(eq(planetGarrisonShips.planetId, planet.id));
    fleetShipRows = await tx.select().from(fleetShips)
      .where(eq(fleetShips.fleetId, fleet.id));
    const godstones = await tx.select().from(playerGodstones)
      .where(eq(playerGodstones.playerId, input.actorId));
    const snapshot = buildSnapshot({
      now: input.submittedAt,
      fleet: updatedFleet!,
      fleetShipRows,
      planet,
      economy,
      garrison: updatedGarrison!,
      hangarShipRows,
      godstones,
      cargoTonnageMultiplier,
      editabilityReason: null
    });
    await tx.insert(processedCommands).values({
      idempotencyKey: input.request.idempotencyKey,
      actorId: input.actorId,
      responseVersion: "fleet-loadout-transfer-1",
      response: { requestFingerprint, snapshot }
    });
    await appendGameEvents(tx, [
      {
        id: createGameEventId(),
        type: "fleet.changed",
        entityId: fleet.id,
        eventVersion: "fleet-changed-1",
        payload: { fleetId: fleet.id, planetId: planet.id }
      },
      {
        id: createGameEventId(),
        type: "planet.changed",
        entityId: planet.id,
        eventVersion: "planet-changed-1",
        payload: { planetId: planet.id, fleetId: fleet.id }
      }
    ]);
    return snapshot;
  }, { isolationLevel: "read committed" });
}

export async function applyFleetLoadoutBatch(
  database: Database,
  input: {
    actorId: string;
    fleetId: string;
    request: FleetLoadoutBatchRequest;
    submittedAt: Date;
  }
): Promise<FleetLoadoutSnapshot> {
  return retryPostgresTransaction(() => database.orm.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${input.request.idempotencyKey}, 0))`);
    const requestFingerprint = batchFingerprint(input);
    const [processed] = await tx.select().from(processedCommands)
      .where(eq(processedCommands.idempotencyKey, input.request.idempotencyKey));
    if (processed) {
      const parsed = FleetLoadoutSnapshotSchema.safeParse(processed.response.snapshot);
      if (processed.actorId !== input.actorId
        || processed.responseVersion !== "fleet-loadout-batch-1"
        || processed.response.requestFingerprint !== requestFingerprint
        || !parsed.success) fail("IDEMPOTENCY_CONFLICT");
      return parsed.data;
    }

    await lockFleetCommand(tx, input.fleetId);
    const [fleet] = await tx.select().from(fleets).where(eq(fleets.id, input.fleetId)).for("update");
    if (!fleet) fail("FLEET_NOT_FOUND", 404);
    if (fleet.ownerId !== input.actorId) fail("FLEET_NOT_OWNED", 403);
    if (fleet.status === "docked") fail("FLEET_DOCKED");
    if (fleet.status !== "idle") fail("FLEET_NOT_IDLE");
    if (fleet.stationedPlanetId === null) fail("FLEET_IN_SYSTEM_SPACE");
    if (await isActiveDefender(tx, fleet.id)) fail("FLEET_IN_ACTIVE_BATTLE");

    const [planet] = await tx.select().from(planets)
      .where(eq(planets.id, fleet.stationedPlanetId)).for("update");
    if (!planet || planet.systemId !== fleet.systemId || planet.ownerId !== input.actorId) fail("FLEET_WRONG_LOCATION");
    const [economyBeforeAccrual] = await tx.select().from(planetEconomies)
      .where(eq(planetEconomies.planetId, planet.id)).for("update");
    if (!economyBeforeAccrual) fail("PLANET_ECONOMY_NOT_FOUND");
    let economy = await accrueLockedPlanetEconomy(tx, planet.id, input.submittedAt);
    if (economy.ownerId !== input.actorId) fail("FLEET_WRONG_LOCATION");
    if (economyBeforeAccrual.stateVersion !== input.request.expectedStateVersion) fail("FLEET_LOADOUT_VERSION_STALE");
    const [garrison] = await tx.select().from(planetGarrisons)
      .where(eq(planetGarrisons.planetId, planet.id)).for("update");
    if (!garrison) fail("PLANET_GARRISON_NOT_FOUND");
    const hangarRows = await tx.select().from(planetGarrisonShips)
      .where(eq(planetGarrisonShips.planetId, planet.id)).for("update");
    const fleetRows = await tx.select().from(fleetShips)
      .where(eq(fleetShips.fleetId, fleet.id)).for("update");
    const currentFleetShips = shipMap(fleetRows);
    const cargoTonnageMultiplier = await cargoTonnageMultiplierPpm(tx, input.actorId);
    const currentHangarShips = shipMap(hangarRows);
    const requestedShipCounts = input.request.shipCounts as Record<string, number> | undefined;
    const targetFleetShips = { ...currentFleetShips, ...(requestedShipCounts ?? {}) };
    const shipModels = new Set([...Object.keys(currentFleetShips), ...Object.keys(currentHangarShips), ...Object.keys(targetFleetShips)]);
    const targetHangarShips: Record<string, number> = {};
    for (const model of shipModels) {
      const currentFleetCount = currentFleetShips[model] ?? 0;
      const currentHangarCount = currentHangarShips[model] ?? 0;
      const targetFleetCount = targetFleetShips[model] ?? 0;
      if (targetFleetCount > currentFleetCount + currentHangarCount) fail("PLANET_SHIP_INSUFFICIENT");
      targetHangarShips[model] = currentFleetCount + currentHangarCount - targetFleetCount;
    }
    const targetCargo = input.request.cargo ?? {
      metal: fleet.cargoMetal, gas: fleet.cargoGas, crystal: fleet.cargoCrystal
    };
    const targetTroops = input.request.troops ?? fleet.troops;
    const targetSpyDrones = input.request.spyDrones ?? fleet.cargoSpyDrones;
    const targetPlanetSpyDrones = garrison.spyDrones + fleet.cargoSpyDrones - targetSpyDrones;
    if (targetPlanetSpyDrones < 0) fail("PLANET_SPY_DRONES_INSUFFICIENT");
    const targetResources = {
      metal: economy.inventoryMetal + fleet.cargoMetal - targetCargo.metal,
      gas: economy.inventoryGas + fleet.cargoGas - targetCargo.gas,
      crystal: economy.inventoryCrystal + fleet.cargoCrystal - targetCargo.crystal
    };
    if (targetResources.metal < 0 || targetResources.gas < 0 || targetResources.crystal < 0) {
      fail("PLANET_RESOURCE_INSUFFICIENT");
    }
    if ((targetResources.metal > economy.inventoryMetal && targetResources.metal > economy.capacityMetal)
      || (targetResources.gas > economy.inventoryGas && targetResources.gas > economy.capacityGas)
      || (targetResources.crystal > economy.inventoryCrystal && targetResources.crystal > economy.capacityCrystal)) fail("PLANET_STORAGE_CAPACITY_EXCEEDED");
    const targetPlanetTroops = garrison.troops + fleet.troops - targetTroops;
    if (targetPlanetTroops < 0) fail("PLANET_TROOPS_INSUFFICIENT");
    if (fleetHangarLoad(targetFleetShips) > carrierHangarCapacity(carrierModel(fleet.carrierModel), fleet.carrierLevel)) {
      fail("FLEET_HANGAR_CAPACITY_EXCEEDED");
    }
    if (fleetTonnageLoad({
      troops: targetTroops,
      cargo: targetCargo,
      spyDrones: targetSpyDrones
    })
      > effectiveFleetTonnageCapacity(
        fleetTonnageCapacity(targetFleetShips),
        cargoTonnageMultiplier
      )) {
      fail("FLEET_TONNAGE_CAPACITY_EXCEEDED");
    }
    for (const model of shipModels) {
      if (!assignableShipModels.has(model)) fail("SHIP_MODEL_NOT_ASSIGNABLE");
      if (!isOriginalProductionItem(model)
        && (targetFleetShips[model] ?? 0) > (currentFleetShips[model] ?? 0)) fail("SHIP_MODEL_NOT_ASSIGNABLE");
    }
    await writeShipCountsBatch(tx, {
      location: "fleet", locationId: fleet.id, counts: targetFleetShips
    });
    await writeShipCountsBatch(tx, {
      location: "planet", locationId: planet.id, counts: targetHangarShips
    });
    await tx.update(fleets).set({
      cargoMetal: targetCargo.metal, cargoGas: targetCargo.gas, cargoCrystal: targetCargo.crystal, troops: targetTroops,
      cargoSpyDrones: targetSpyDrones
    }).where(eq(fleets.id, fleet.id));
    await tx.update(planetGarrisons).set({ troops: targetPlanetTroops, spyDrones: targetPlanetSpyDrones })
      .where(eq(planetGarrisons.planetId, planet.id));
    economy = (await tx.update(planetEconomies).set({
      inventoryMetal: targetResources.metal, inventoryGas: targetResources.gas, inventoryCrystal: targetResources.crystal,
      stateVersion: economyBeforeAccrual.stateVersion + 1
    }).where(eq(planetEconomies.planetId, planet.id)).returning())[0]!;
    const updatedFleet = {
      ...fleet,
      cargoMetal: targetCargo.metal,
      cargoGas: targetCargo.gas,
      cargoCrystal: targetCargo.crystal,
      troops: targetTroops,
      cargoSpyDrones: targetSpyDrones
    };
    const updatedGarrison = {
      ...garrison,
      troops: targetPlanetTroops,
      spyDrones: targetPlanetSpyDrones
    };
    const updatedFleetRows = Object.entries(targetFleetShips)
      .filter(([, count]) => count > 0)
      .map(([shipModel, count]) => ({ shipModel, count }));
    const updatedHangarRows = Object.entries(targetHangarShips)
      .filter(([, count]) => count > 0)
      .map(([shipModel, count]) => ({ shipModel, count }));
    const godstones = await tx.select().from(playerGodstones).where(eq(playerGodstones.playerId, input.actorId));
    const snapshot = buildSnapshot({ now: input.submittedAt, fleet: updatedFleet, fleetShipRows: updatedFleetRows,
      planet, economy, garrison: updatedGarrison, hangarShipRows: updatedHangarRows, godstones,
      cargoTonnageMultiplier, editabilityReason: null });
    await tx.insert(processedCommands).values({ idempotencyKey: input.request.idempotencyKey, actorId: input.actorId,
      responseVersion: "fleet-loadout-batch-1", response: { requestFingerprint, snapshot } });
    await appendGameEvents(tx, [
      { id: createGameEventId(), type: "fleet.changed", entityId: fleet.id, eventVersion: "fleet-changed-1", payload: { fleetId: fleet.id, planetId: planet.id } },
      { id: createGameEventId(), type: "planet.changed", entityId: planet.id, eventVersion: "planet-changed-1", payload: { planetId: planet.id, fleetId: fleet.id } }
    ]);
    return snapshot;
  }, { isolationLevel: "read committed" }));
}

function multiIssueMessage(code: FleetLoadoutErrorCode): string {
  return ({
    FLEET_NOT_FOUND: "找不到这支舰队",
    FLEET_NOT_OWNED: "这支舰队不属于当前玩家",
    FLEET_NOT_IDLE: "舰队当前不在待命状态",
    FLEET_DOCKED: "舰队停泊于母舰",
    FLEET_IN_SYSTEM_SPACE: "舰队位于星系空间",
    FLEET_IN_ACTIVE_BATTLE: "舰队正在参与战斗",
    FLEET_WRONG_LOCATION: "舰队位置或所属星球已经变化",
    FLEET_LOADOUT_VERSION_STALE: "舰队所在星球的配置版本已经变化",
    FLEET_HANGAR_CAPACITY_EXCEEDED: "目标飞船数量超过航母机库容量",
    FLEET_TONNAGE_CAPACITY_EXCEEDED: "目标载荷超过运输舰吨位",
    PLANET_SHIP_INSUFFICIENT: "所在星球的舰船库存不足",
    PLANET_RESOURCE_INSUFFICIENT: "所在星球的资源库存不足",
    PLANET_TROOPS_INSUFFICIENT: "所在星球的地面部队不足",
    PLANET_SPY_DRONES_INSUFFICIENT: "所在星球的间谍无人机不足",
    PLANET_STORAGE_CAPACITY_EXCEEDED: "卸载后将超过所在星球仓储容量",
    PLANET_ECONOMY_NOT_FOUND: "所在星球缺少经济资料",
    PLANET_GARRISON_NOT_FOUND: "所在星球缺少驻军资料",
    FLEETS_NOT_COLOCATED: "所选航母不在同一星球",
    SHIP_MODEL_NOT_ASSIGNABLE: "目标舰船不能装配到航母"
  } as Partial<Record<FleetLoadoutErrorCode, string>>)[code] ?? code;
}

type MultiFleetPlan = {
  fleet: FleetRow;
  currentShips: Record<string, number>;
  targetShips: Record<string, number>;
  targetCargo: { metal: number; gas: number; crystal: number };
  targetTroops: number;
  targetSpyDrones: number;
};

/**
 * Apply either one exact per-fleet template (clients without a distribution),
 * the stable equal-share aggregate used by balanced-total-v1, or the
 * capacity-tiered aggregate used by the current multi-select UI. All selected
 * carriers must be idle on the same owned planet, and all validation completes
 * before the first loadout write. Any rejection rolls back economy accrual
 * together with the batch.
 */
export async function applyFleetLoadoutMultiBatch(
  database: Database,
  input: { actorId: string; request: FleetLoadoutMultiRequest; submittedAt: Date }
): Promise<FleetLoadoutMultiResult> {
  return retryPostgresTransaction(() => database.orm.transaction(async tx => {
    const requestFingerprint = multiBatchFingerprint(input.request);
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${input.request.idempotencyKey}, 0))`);
    const [processed] = await tx.select().from(processedCommands)
      .where(eq(processedCommands.idempotencyKey, input.request.idempotencyKey));
    if (processed) {
      const parsed = FleetLoadoutMultiResultSchema.safeParse(processed.response.result);
      if (processed.actorId !== input.actorId
        || processed.responseVersion !== "fleet-multi-loadout-1"
        || processed.response.requestFingerprint !== requestFingerprint
        || !parsed.success) fail("IDEMPOTENCY_CONFLICT");
      return parsed.data;
    }

    const requestedByFleetId = new Map(input.request.fleets.map(entry => [entry.fleetId, entry]));
    const orderedFleetIds = [...requestedByFleetId.keys()].sort();
    await lockFleetCommands(tx, orderedFleetIds);
    const fleetRows = await tx.select().from(fleets)
      .where(textArrayIncludes(fleets.id, orderedFleetIds)).orderBy(asc(fleets.id)).for("update");
    const fleetById = new Map(fleetRows.map(fleet => [fleet.id, fleet]));
    const issues: FleetLoadoutMultiIssue[] = [];
    const issueKeys = new Set<string>();
    const addIssue = (fleetId: string, code: FleetLoadoutErrorCode, message = multiIssueMessage(code)) => {
      const key = `${fleetId}\u0000${code}\u0000${message}`;
      if (!issueKeys.has(key)) {
        issueKeys.add(key);
        issues.push({ fleetId, code, message });
      }
    };
    const reject = () => { throw new FleetLoadoutMultiCommandError(issues); };

    const activeDefenderRows = await tx.select({ defenderFleetIds: battleEngagements.defenderFleetIds })
      .from(battleEngagements).where(and(
        eq(battleEngagements.status, "active"),
        jsonbTextArrayOverlaps(battleEngagements.defenderFleetIds, orderedFleetIds)
      ));
    const activeDefenderIds = new Set(activeDefenderRows.flatMap(row =>
      Array.isArray(row.defenderFleetIds) ? row.defenderFleetIds.map(String) : []));
    for (const fleetId of orderedFleetIds) {
      const fleet = fleetById.get(fleetId);
      if (!fleet) { addIssue(fleetId, "FLEET_NOT_FOUND"); continue; }
      if (fleet.ownerId !== input.actorId) { addIssue(fleetId, "FLEET_NOT_OWNED"); continue; }
      if (fleet.status === "docked") addIssue(fleetId, "FLEET_DOCKED");
      else if (fleet.status !== "idle") addIssue(fleetId, "FLEET_NOT_IDLE");
      else if (fleet.stationedPlanetId === null) addIssue(fleetId, "FLEET_IN_SYSTEM_SPACE");
      if (activeDefenderIds.has(fleetId)) addIssue(fleetId, "FLEET_IN_ACTIVE_BATTLE");
    }

    const candidateFleets = fleetRows.filter(fleet =>
      fleet.ownerId === input.actorId && fleet.status === "idle" && fleet.stationedPlanetId !== null);
    if (new Set(candidateFleets.map(fleet => fleet.stationedPlanetId)).size !== 1) {
      for (const fleet of candidateFleets) addIssue(fleet.id, "FLEETS_NOT_COLOCATED");
    }
    if (issues.length > 0) reject();
    const planetIds = [...new Set(candidateFleets.map(fleet => fleet.stationedPlanetId!))];
    const planetRows = planetIds.length > 0
      ? await tx.select().from(planets).where(inArray(planets.id, planetIds))
          .orderBy(asc(planets.systemId), asc(planets.id)).for("update")
      : [];
    const planetById = new Map(planetRows.map(planet => [planet.id, planet]));
    for (const fleet of candidateFleets) {
      const planet = planetById.get(fleet.stationedPlanetId!);
      if (!planet || planet.ownerId !== input.actorId || planet.systemId !== fleet.systemId) {
        addIssue(fleet.id, "FLEET_WRONG_LOCATION");
      }
    }
    if (issues.length > 0) reject();

    const economyBeforeRows = await tx.select().from(planetEconomies)
      .where(inArray(planetEconomies.planetId, planetIds))
      .orderBy(asc(planetEconomies.planetId)).for("update");
    const economyBeforeByPlanetId = new Map(economyBeforeRows.map(economy => [economy.planetId, economy]));
    for (const fleet of candidateFleets) {
      const before = economyBeforeByPlanetId.get(fleet.stationedPlanetId!);
      if (!before) addIssue(fleet.id, "PLANET_ECONOMY_NOT_FOUND");
      else if (requestedByFleetId.get(fleet.id)!.expectedLoadoutRevision === undefined
        && before.stateVersion !== requestedByFleetId.get(fleet.id)!.expectedStateVersion) {
        addIssue(fleet.id, "FLEET_LOADOUT_VERSION_STALE");
      }
    }
    if (issues.length > 0) reject();

    const economyRows: EconomyRow[] = [];
    for (const planetId of [...planetIds].sort()) {
      economyRows.push(await accrueLockedPlanetEconomy(tx, planetId, input.submittedAt));
    }
    const economyByPlanetId = new Map(economyRows.map(economy => [economy.planetId, economy]));
    const garrisonRows = await tx.select().from(planetGarrisons)
      .where(inArray(planetGarrisons.planetId, planetIds))
      .orderBy(asc(planetGarrisons.planetId)).for("update");
    const garrisonByPlanetId = new Map(garrisonRows.map(garrison => [garrison.planetId, garrison]));
    for (const fleet of candidateFleets) {
      if (!garrisonByPlanetId.has(fleet.stationedPlanetId!)) addIssue(fleet.id, "PLANET_GARRISON_NOT_FOUND");
    }
    if (issues.length > 0) reject();

    const hangarRows = await tx.select().from(planetGarrisonShips)
      .where(inArray(planetGarrisonShips.planetId, planetIds))
      .orderBy(asc(planetGarrisonShips.planetId), asc(planetGarrisonShips.shipModel)).for("update");
    const fleetShipRows = await tx.select().from(fleetShips)
      .where(textArrayIncludes(fleetShips.fleetId, orderedFleetIds))
      .orderBy(asc(fleetShips.fleetId), asc(fleetShips.shipModel)).for("update");
    const currentFleetShipRows = Map.groupBy(fleetShipRows, row => row.fleetId);
    for (const fleet of candidateFleets) {
      const expectedRevision = requestedByFleetId.get(fleet.id)!.expectedLoadoutRevision;
      if (expectedRevision !== undefined
        && fleetLoadoutRevision(fleet, currentFleetShipRows.get(fleet.id) ?? []) !== expectedRevision) {
        addIssue(fleet.id, "FLEET_LOADOUT_VERSION_STALE");
      }
    }
    if (issues.length > 0) reject();
    const currentHangarRows = Map.groupBy(hangarRows, row => row.planetId);
    const cargoTonnageMultiplier = await cargoTonnageMultiplierPpm(tx, input.actorId);
    const balancedTotal = input.request.distribution === "balanced-total-v1";
    const capacityTiered = input.request.distribution === "capacity-tiered-v1";
    const fleetIndexById = new Map(orderedFleetIds.map((fleetId, index) => [fleetId, index]));
    const fleetCount = orderedFleetIds.length;
    const requestedShipEntries = ASSIGNABLE_FLEET_SHIP_MODELS.flatMap((model) => {
      const count = input.request.shipCounts?.[model];
      return count === undefined ? [] : [[model, count] as const];
    });
    const plans: MultiFleetPlan[] = candidateFleets.map(fleet => {
      const currentShips = shipMap(currentFleetShipRows.get(fleet.id) ?? []);
      return {
        fleet,
        currentShips,
        targetShips: { ...currentShips },
        targetCargo: { metal: fleet.cargoMetal, gas: fleet.cargoGas, crystal: fleet.cargoCrystal },
        targetTroops: fleet.troops,
        targetSpyDrones: fleet.cargoSpyDrones
      };
    });

    if (capacityTiered) {
      for (const [model, requestedCount] of requestedShipEntries) {
        if (!isOriginalProductionItem(model)) {
          const currentTotal = plans.reduce((sum, plan) => sum + (plan.currentShips[model] ?? 0), 0);
          if (requestedCount !== currentTotal) {
            for (const plan of plans) addIssue(plan.fleet.id, "SHIP_MODEL_NOT_ASSIGNABLE", `不能重新分配历史舰船 ${model}`);
          }
          continue;
        }
        for (const plan of plans) plan.targetShips[model] = 0;
      }
      const assignableShipEntries = requestedShipEntries
        .filter((entry): entry is readonly [AssignableFleetShipModel, number] => isOriginalProductionItem(entry[0]));
      const shipAllocation = allocateCapacityTieredTotals({
        items: plans.map(plan => ({
          id: plan.fleet.id,
          capacity: Math.max(0,
            carrierHangarCapacity(carrierModel(plan.fleet.carrierModel), plan.fleet.carrierLevel)
              - fleetHangarLoad(plan.targetShips))
        })),
        keys: assignableShipEntries.map(([model]) => model),
        totals: Object.fromEntries(assignableShipEntries) as Record<AssignableFleetShipModel, number>
      });
      for (const plan of plans) {
        const targets = shipAllocation.targetsById.get(plan.fleet.id)!;
        for (const [model] of assignableShipEntries) plan.targetShips[model] = targets[model];
      }
      if (Object.values(shipAllocation.remaining).some(count => count > 0)) {
        for (const plan of plans) addIssue(plan.fleet.id, "FLEET_HANGAR_CAPACITY_EXCEEDED");
      }
    } else if (balancedTotal) {
      for (const plan of plans) {
        const fleetIndex = fleetIndexById.get(plan.fleet.id)!;
        for (const [model, requestedCount] of requestedShipEntries) {
          const targetCount = balancedShare(
            requestedCount,
            fleetIndex,
            fleetCount,
            ASSIGNABLE_FLEET_SHIP_MODELS.indexOf(model)
          );
          if (!isOriginalProductionItem(model) && targetCount > (plan.currentShips[model] ?? 0)) {
            addIssue(plan.fleet.id, "SHIP_MODEL_NOT_ASSIGNABLE", `不能增加历史舰船 ${model}`);
          }
          plan.targetShips[model] = targetCount;
        }
      }
    } else {
      for (const plan of plans) {
        for (const [model, requestedCount] of requestedShipEntries) {
          if (!isOriginalProductionItem(model) && requestedCount > (plan.currentShips[model] ?? 0)) {
            addIssue(plan.fleet.id, "SHIP_MODEL_NOT_ASSIGNABLE", `不能增加历史舰船 ${model}`);
          }
          plan.targetShips[model] = requestedCount;
        }
      }
    }

    type CargoKey = "metal" | "gas" | "crystal" | "troops" | "spyDrones";
    const cargoDistributionOffsets: Record<CargoKey, number> = {
      metal: 0,
      gas: 1,
      crystal: 2,
      troops: 3,
      spyDrones: 4
    };
    const requestedCargoEntries: readonly (readonly [CargoKey, number])[] = [
      ...(input.request.cargo ? [
        ["metal", input.request.cargo.metal] as const,
        ["gas", input.request.cargo.gas] as const,
        ["crystal", input.request.cargo.crystal] as const
      ] : []),
      ...(input.request.troops === undefined ? [] : [["troops", input.request.troops] as const]),
      ...(input.request.spyDrones === undefined ? [] : [["spyDrones", input.request.spyDrones] as const])
    ];
    const setCargoTarget = (plan: MultiFleetPlan, key: CargoKey, count: number) => {
      if (key === "troops") plan.targetTroops = count;
      else if (key === "spyDrones") plan.targetSpyDrones = count;
      else plan.targetCargo[key] = count;
    };
    if (capacityTiered) {
      for (const plan of plans) for (const [key] of requestedCargoEntries) setCargoTarget(plan, key, 0);
      const cargoKeys = requestedCargoEntries.map(([key]) => key);
      const cargoAllocation = allocateCapacityTieredTotals({
        items: plans.map(plan => ({
          id: plan.fleet.id,
          capacity: Math.max(0,
            effectiveFleetTonnageCapacity(fleetTonnageCapacity(plan.targetShips), cargoTonnageMultiplier)
              - fleetTonnageLoad({ troops: plan.targetTroops, spyDrones: plan.targetSpyDrones, cargo: plan.targetCargo }))
        })),
        keys: cargoKeys,
        totals: Object.fromEntries(requestedCargoEntries) as Record<CargoKey, number>
      });
      for (const plan of plans) {
        const targets = cargoAllocation.targetsById.get(plan.fleet.id)!;
        for (const key of cargoKeys) setCargoTarget(plan, key, targets[key]);
      }
      if (Object.values(cargoAllocation.remaining).some(count => count > 0)) {
        for (const plan of plans) addIssue(plan.fleet.id, "FLEET_TONNAGE_CAPACITY_EXCEEDED");
      }
    } else if (balancedTotal) {
      for (const plan of plans) {
        const fleetIndex = fleetIndexById.get(plan.fleet.id)!;
        requestedCargoEntries.forEach(([key, total]) => {
          setCargoTarget(plan, key, balancedShare(
            total,
            fleetIndex,
            fleetCount,
            ASSIGNABLE_FLEET_SHIP_MODELS.length + cargoDistributionOffsets[key]
          ));
        });
      }
    } else {
      for (const plan of plans) {
        for (const [key, count] of requestedCargoEntries) setCargoTarget(plan, key, count);
      }
    }
    for (const plan of plans) {
      if (fleetHangarLoad(plan.targetShips)
        > carrierHangarCapacity(carrierModel(plan.fleet.carrierModel), plan.fleet.carrierLevel)) {
        addIssue(plan.fleet.id, "FLEET_HANGAR_CAPACITY_EXCEEDED");
      }
      if (fleetTonnageLoad({ troops: plan.targetTroops, spyDrones: plan.targetSpyDrones, cargo: plan.targetCargo })
        > effectiveFleetTonnageCapacity(fleetTonnageCapacity(plan.targetShips), cargoTonnageMultiplier)) {
        addIssue(plan.fleet.id, "FLEET_TONNAGE_CAPACITY_EXCEEDED");
      }
    }

    const plansByPlanetId = Map.groupBy(plans, plan => plan.fleet.stationedPlanetId!);
    const finalHangarByPlanetId = new Map<string, Record<string, number>>();
    const finalResourcesByPlanetId = new Map<string, { metal: number; gas: number; crystal: number }>();
    const finalTroopsByPlanetId = new Map<string, number>();
    const finalSpyDronesByPlanetId = new Map<string, number>();
    for (const [planetId, planetPlans] of plansByPlanetId) {
      const currentHangar = shipMap(currentHangarRows.get(planetId) ?? []);
      const finalHangar = { ...currentHangar };
      for (const [model] of requestedShipEntries) {
        const available = (currentHangar[model] ?? 0)
          + planetPlans.reduce((total, plan) => total + (plan.currentShips[model] ?? 0), 0);
        const required = planetPlans.reduce((total, plan) => total + (plan.targetShips[model] ?? 0), 0);
        if (required > available) {
          for (const plan of planetPlans) addIssue(plan.fleet.id, "PLANET_SHIP_INSUFFICIENT", `${model} 库存不足 ${required - available}`);
        } else finalHangar[model] = available - required;
      }
      finalHangarByPlanetId.set(planetId, finalHangar);

      const economy = economyByPlanetId.get(planetId)!;
      const resources = { metal: economy.inventoryMetal, gas: economy.inventoryGas, crystal: economy.inventoryCrystal };
      for (const resource of ["metal", "gas", "crystal"] as const) {
        const columns = resourceColumns(resource);
        const available = resources[resource]
          + planetPlans.reduce((total, plan) => total + plan.fleet[columns.fleet], 0);
        const required = planetPlans.reduce((total, plan) => total + plan.targetCargo[resource], 0);
        const final = available - required;
        if (final < 0) {
          for (const plan of planetPlans) addIssue(plan.fleet.id, "PLANET_RESOURCE_INSUFFICIENT", `${resource} 库存不足 ${-final}`);
        } else {
          const capacity = economy[columns.capacity];
          if (final > resources[resource] && final > capacity) {
            for (const plan of planetPlans) addIssue(plan.fleet.id, "PLANET_STORAGE_CAPACITY_EXCEEDED", `${resource} 将超出容量`);
          }
          resources[resource] = final;
        }
      }
      finalResourcesByPlanetId.set(planetId, resources);

      const garrison = garrisonByPlanetId.get(planetId)!;
      const finalTroops = garrison.troops
        + planetPlans.reduce((total, plan) => total + plan.fleet.troops - plan.targetTroops, 0);
      if (finalTroops < 0) {
        for (const plan of planetPlans) addIssue(plan.fleet.id, "PLANET_TROOPS_INSUFFICIENT", `地面部队不足 ${-finalTroops}`);
      }
      finalTroopsByPlanetId.set(planetId, finalTroops);
      const finalSpyDrones = garrison.spyDrones
        + planetPlans.reduce((total, plan) => total + plan.fleet.cargoSpyDrones - plan.targetSpyDrones, 0);
      if (finalSpyDrones < 0) {
        for (const plan of planetPlans) addIssue(plan.fleet.id, "PLANET_SPY_DRONES_INSUFFICIENT", `间谍无人机不足 ${-finalSpyDrones}`);
      }
      finalSpyDronesByPlanetId.set(planetId, finalSpyDrones);
    }
    if (issues.length > 0) reject();

    const requestedModels = requestedShipEntries.map(([model]) => model);
    if (requestedModels.length > 0) {
      await tx.delete(fleetShips).where(and(
        textArrayIncludes(fleetShips.fleetId, orderedFleetIds),
        inArray(fleetShips.shipModel, requestedModels)
      ));
      const targetFleetShipRows = plans.flatMap(plan => requestedModels.flatMap(model => {
        const count = plan.targetShips[model] ?? 0;
        return count > 0 ? [{ fleetId: plan.fleet.id, shipModel: model, count }] : [];
      }));
      for (const rows of chunks(targetFleetShipRows, 1_000)) await tx.insert(fleetShips).values(rows);
    }
    for (const planBatch of chunks(plans, 500)) {
      const targetRows = sql.join(planBatch.map(plan => sql`(
        ${plan.fleet.id}::text,
        ${plan.targetCargo.metal}::integer,
        ${plan.targetCargo.gas}::integer,
        ${plan.targetCargo.crystal}::integer,
        ${plan.targetTroops}::integer,
        ${plan.targetSpyDrones}::integer
      )`), sql`, `);
      await tx.execute(sql`
        update ${fleets} as fleet set
          cargo_metal = target.cargo_metal,
          cargo_gas = target.cargo_gas,
          cargo_crystal = target.cargo_crystal,
          troops = target.troops,
          cargo_spy_drones = target.cargo_spy_drones
        from (values ${targetRows})
          as target(id, cargo_metal, cargo_gas, cargo_crystal, troops, cargo_spy_drones)
        where fleet.id = target.id
      `);
    }
    for (const planetId of [...planetIds].sort()) {
      const finalHangar = finalHangarByPlanetId.get(planetId)!;
      if (requestedModels.length > 0) {
        await tx.delete(planetGarrisonShips).where(and(
          eq(planetGarrisonShips.planetId, planetId),
          inArray(planetGarrisonShips.shipModel, requestedModels)
        ));
        const targetHangarRows = requestedModels.flatMap(model => {
          const count = finalHangar[model] ?? 0;
          return count > 0 ? [{ planetId, shipModel: model, count }] : [];
        });
        if (targetHangarRows.length > 0) await tx.insert(planetGarrisonShips).values(targetHangarRows);
      }
      await tx.update(planetGarrisons).set({
        troops: finalTroopsByPlanetId.get(planetId)!,
        spyDrones: finalSpyDronesByPlanetId.get(planetId)!
      }).where(eq(planetGarrisons.planetId, planetId));
      const resources = finalResourcesByPlanetId.get(planetId)!;
      await tx.update(planetEconomies).set({
        inventoryMetal: resources.metal,
        inventoryGas: resources.gas,
        inventoryCrystal: resources.crystal,
        stateVersion: economyBeforeByPlanetId.get(planetId)!.stateVersion + 1
      }).where(eq(planetEconomies.planetId, planetId));
    }

    const [updatedFleets, updatedFleetShips, updatedEconomies, updatedGarrisons, updatedHangars, godstones] = await Promise.all([
      tx.select().from(fleets).where(textArrayIncludes(fleets.id, orderedFleetIds)).orderBy(asc(fleets.id)),
      tx.select().from(fleetShips).where(textArrayIncludes(fleetShips.fleetId, orderedFleetIds)).orderBy(asc(fleetShips.fleetId), asc(fleetShips.shipModel)),
      tx.select().from(planetEconomies).where(inArray(planetEconomies.planetId, planetIds)).orderBy(asc(planetEconomies.planetId)),
      tx.select().from(planetGarrisons).where(inArray(planetGarrisons.planetId, planetIds)).orderBy(asc(planetGarrisons.planetId)),
      tx.select().from(planetGarrisonShips).where(inArray(planetGarrisonShips.planetId, planetIds)).orderBy(asc(planetGarrisonShips.planetId), asc(planetGarrisonShips.shipModel)),
      tx.select().from(playerGodstones).where(eq(playerGodstones.playerId, input.actorId))
    ]);
    const updatedFleetById = new Map(updatedFleets.map(fleet => [fleet.id, fleet]));
    const updatedShipsByFleetId = Map.groupBy(updatedFleetShips, row => row.fleetId);
    const updatedEconomyByPlanetId = new Map(updatedEconomies.map(economy => [economy.planetId, economy]));
    const updatedGarrisonByPlanetId = new Map(updatedGarrisons.map(garrison => [garrison.planetId, garrison]));
    const updatedHangarByPlanetId = Map.groupBy(updatedHangars, row => row.planetId);
    const snapshots = input.request.fleets.map(entry => {
      const fleet = updatedFleetById.get(entry.fleetId)!;
      const planet = planetById.get(fleet.stationedPlanetId!)!;
      return buildSnapshot({
        now: input.submittedAt,
        fleet,
        fleetShipRows: updatedShipsByFleetId.get(fleet.id) ?? [],
        planet,
        economy: updatedEconomyByPlanetId.get(planet.id)!,
        garrison: updatedGarrisonByPlanetId.get(planet.id)!,
        hangarShipRows: updatedHangarByPlanetId.get(planet.id) ?? [],
        godstones,
        cargoTonnageMultiplier,
        editabilityReason: null
      });
    });
    const result = FleetLoadoutMultiResultSchema.parse({ version: "fleet-multi-loadout-1", snapshots });
    await tx.insert(processedCommands).values({
      idempotencyKey: input.request.idempotencyKey,
      actorId: input.actorId,
      responseVersion: "fleet-multi-loadout-1",
      response: { requestFingerprint, result }
    });
    const representativeFleet = plans[0]!.fleet;
    await appendGameEvents(tx, [
      {
        id: createGameEventId(), type: "fleet.changed" as const, entityId: representativeFleet.id,
        eventVersion: "fleet-changed-1", payload: {
          fleetId: representativeFleet.id,
          fleetIds: plans.map(plan => plan.fleet.id),
          planetId: representativeFleet.stationedPlanetId!
        }
      },
      ...planetIds.map(planetId => ({
        id: createGameEventId(), type: "planet.changed" as const, entityId: planetId,
        eventVersion: "planet-changed-1", payload: { planetId, fleetIds: plansByPlanetId.get(planetId)!.map(plan => plan.fleet.id) }
      }))
    ]);
    return result;
  }, { isolationLevel: "read committed" }));
}
