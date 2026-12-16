import { travelRules } from "@gofa/content/travel-rules";
import { readCommanderTravelSpeedMultiplier } from "./commander-travel.js";
import { activeShieldPlanetIds } from "./dispatch-shield.js";
import { CARRIER_MODELS, type CarrierModel } from "@gofa/content/carrier-rules";
import type { FleetDispatchCandidates, FleetOrderRequest, TravelPlan } from "@gofa/contracts";
import { carrierTravelDurationPpm, planFleetTravel, type CarrierGodstoneType } from "@gofa/domain";
import { calculatePlanetStructureModifiers } from "@gofa/domain";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { Database } from "./db.js";
import { FleetCommandError } from "./fleet-command-error.js";
import { textArrayIncludes, textArrayParameter } from "./postgres-bulk.js";
import { cargoTonnageMultiplierPpm, mapFleet } from "./fleet-snapshots.js";
import {
  allianceMembers,
  allianceRelations,
  fleets,
  fleetShips,
  planets,
  planetEconomies,
  planetStructures,
  players,
  systems
} from "./schema.js";

export type DatabaseTransaction = Parameters<
  Parameters<Database["orm"]["transaction"]>[0]
>[0];

const FLEET_COMMAND_LOCK_NAMESPACE = 1_179_402_053;
const FLEET_OWNER_LOCK_NAMESPACE = 1_179_402_054;
const FLEET_COMMAND_LOCK_STRIPES = 32;

export async function lockFleetCommand(
  tx: DatabaseTransaction,
  fleetId: string
): Promise<void> {
  await lockFleetCommands(tx, [fleetId]);
}

export async function lockFleetCommands(
  tx: DatabaseTransaction,
  fleetIds: readonly string[]
): Promise<void> {
  if (fleetIds.length === 0) return;
  const orderedFleetIds = [...new Set(fleetIds)].sort();
  // Compatibility bridge: older processes take these same 32 locks exclusively.
  // Shared locks keep rolling releases safe without serializing new callers.
  await tx.execute(sql`
    select pg_advisory_xact_lock_shared(
      ${FLEET_COMMAND_LOCK_NAMESPACE}::integer,
      lock_stripe
    )
    from (
      select distinct (
        (hashtext(fleet_id)::bigint + 2147483648) % ${FLEET_COMMAND_LOCK_STRIPES}
      )::integer as lock_stripe
      from unnest(${textArrayParameter(orderedFleetIds)}::text[])
        as fleet_locks(fleet_id)
    ) as fleet_lock_stripes
    order by lock_stripe
  `);
  // Fleet ownership is immutable: transfers change location, never owner_id.
  // Keep at most 32 exclusive stripes per participating owner instead of 32
  // for the whole game. Row locks remain after mothership locks in callers.
  // Missing IDs are rejected by the existing locked-row validation below.
  await tx.execute(sql`
    select pg_advisory_xact_lock(${FLEET_OWNER_LOCK_NAMESPACE}::integer, lock_key)
    from (
      select distinct hashtext(f.owner_id || ':' || (
        (hashtext(f.id)::bigint + 2147483648) % ${FLEET_COMMAND_LOCK_STRIPES}
      )::text) as lock_key
      from ${fleets} f
      where f.id=any(${textArrayParameter(orderedFleetIds)}::text[])
    ) as owner_lock_keys
    order by lock_key
  `);
}

export async function alliancePlayerIds(
  tx: DatabaseTransaction,
  actorId: string
): Promise<Set<string>> {
  const [membership] = await tx
    .select()
    .from(allianceMembers)
    .where(eq(allianceMembers.playerId, actorId));
  if (!membership) return new Set([actorId]);

  const members = await tx
    .select()
    .from(allianceMembers)
    .where(eq(allianceMembers.allianceId, membership.allianceId));
  return new Set([actorId, ...members.map((member) => member.playerId)]);
}

export type TargetRelation = "own" | "alliance-member" | "friendly" | "neutral" | "other";

export async function lockFleetDispatchAuthorization(
  tx: DatabaseTransaction,
  input: { actorId: string; targetPlanetId: string; originPlanetId?: string | null }
): Promise<{
  relayPlanetIds: string[];
  target: typeof planets.$inferSelect;
  origin: typeof planets.$inferSelect | null;
  targetRelation: TargetRelation;
}> {
  const prospectiveRelayOwnerIds = [...await alliancePlayerIds(tx, input.actorId)];
  const prospectiveRelayPlanets = await tx
    .select({ id: planets.id })
    .from(planets)
    .where(inArray(planets.ownerId, prospectiveRelayOwnerIds));
  // Relay planets are only used to calculate the route. They do not take part
  // in the authorization decision for this command and locking every allied
  // planet here made large dispatch batches deadlock with worker arrivals and
  // structure jobs. Lock only the rows whose ownership/location is validated;
  // the relay candidate list remains a consistent read for route planning.
  const relevantPlanetIds = [...new Set([
    input.targetPlanetId,
    ...(input.originPlanetId ? [input.originPlanetId] : [])
  ])];
  // Keep this global order aligned with station resolution: planets, players, memberships.
  const lockedPlanets = await tx
    .select()
    .from(planets)
    .where(inArray(planets.id, relevantPlanetIds))
    .orderBy(asc(planets.systemId), asc(planets.id))
    .for("no key update");
  const target = lockedPlanets.find((planet) => planet.id === input.targetPlanetId);
  if (!target) throw new FleetCommandError(404, "TARGET_NOT_FOUND", "Target not found");

  const currentAlliancePlayerIds = await alliancePlayerIds(tx, input.actorId);
  const origin = input.originPlanetId
    ? lockedPlanets.find((planet) => planet.id === input.originPlanetId)
    : undefined;
  const playerIds = [...new Set([
    ...currentAlliancePlayerIds,
    ...(target.ownerId ? [target.ownerId] : []),
    ...(origin?.ownerId ? [origin.ownerId] : [])
  ])].sort();
  await tx
    .select({ id: players.id })
    .from(players)
    .where(inArray(players.id, playerIds))
    .orderBy(asc(players.id))
    .for("key share");
  const memberships = await tx
    .select()
    .from(allianceMembers)
    .where(inArray(allianceMembers.playerId, playerIds))
    .orderBy(asc(allianceMembers.playerId))
    // Dispatch only reads membership. Shared row locks still block membership
    // changes, while allowing allied players to dispatch at the same time.
    .for("share");
  const targetRelation = await lockAllianceDiplomacyRelation(tx,input.actorId,target.ownerId);
  return {
    // The relay query is intentionally a consistent read rather than a lock:
    // locking every allied planet made large batches deadlock with arrivals.
    // Preserve the full candidate set for the route planner, while the target
    // and origin rows above remain the only planet rows locked for auth.
    relayPlanetIds: prospectiveRelayPlanets.map((planet) => planet.id),
    target,
    origin: origin ?? null,
    targetRelation
  };
}

export function assertFleetOrderTargetAllowed(input: {
  kind: FleetOrderRequest["kind"];
  relation: TargetRelation;
  originPlanetId: string | null;
  targetPlanetId: string;
}): void {
  if (input.kind === "attack" && !["other", "neutral"].includes(input.relation)) {
    throw new FleetCommandError(409, "TARGET_PROTECTED", "Target belongs to the fleet alliance");
  }
  if (input.kind === "transfer" && input.relation !== "own") {
    throw new FleetCommandError(409, "TRANSFER_NOT_ALLOWED", "Target is not owned by actor");
  }
  if (input.kind === "station" && input.relation !== "alliance-member" && input.relation !== "friendly") {
    throw new FleetCommandError(409, "STATION_NOT_ALLOWED", "Target is not owned by an alliance member");
  }
  if (input.kind === "transport" && input.relation === "other") {
    throw new FleetCommandError(409, "TRANSPORT_NOT_ALLOWED", "Target cannot receive alliance transport");
  }
  if (input.kind !== "attack" && input.originPlanetId === input.targetPlanetId) {
    throw new FleetCommandError(409, "TARGET_CHANGED", "Target matches the fleet origin");
  }
}

export function assertFleetCarrierAllowedForMapRegion(input: {
  carrierModel: string;
  mapRegion: typeof systems.$inferSelect.mapRegion | undefined;
}): void {
  if (input.mapRegion === "voidFortress"
    && input.carrierModel !== "carrierMk3"
    && input.carrierModel !== "carrierVoid") {
    throw new FleetCommandError(
      409,
      "FORTRESS_CARRIER_REQUIRED",
      "只有航母 MK III 或 VOID 航母可以进入 VOID 堡垒区"
    );
  }
}

export async function isSameAllianceOwner(
  tx: DatabaseTransaction,
  actorId: string,
  ownerId: string | null
): Promise<boolean> {
  if (ownerId === null) return false;
  return (await alliancePlayerIds(tx, actorId)).has(ownerId);
}

export async function lockAllianceOwnerRelation(
  tx: DatabaseTransaction,
  actorId: string,
  ownerId: string | null
): Promise<boolean> {
  const playerIds = [...new Set([actorId, ...(ownerId ? [ownerId] : [])])].sort();
  await tx
    .select({ id: players.id })
    .from(players)
    .where(inArray(players.id, playerIds))
    .orderBy(asc(players.id))
    // Identity only: arrivals already hold a planet lock. A player write lock
    // here inverts returns/XP claims (player then planet) and deadlocks them.
    // Online membership/diplomacy changes serialize through the caller's shared
    // alliance governance lock; retain identity and existing membership guards.
    .for("key share");
  const memberships = await tx
    .select()
    .from(allianceMembers)
    .where(inArray(allianceMembers.playerId, playerIds))
    .orderBy(asc(allianceMembers.playerId))
    .for("update");
  if (ownerId === null) return false;
  if (ownerId === actorId) return true;
  const allianceByPlayer = new Map(
    memberships.map((membership) => [membership.playerId, membership.allianceId])
  );
  const actorAllianceId = allianceByPlayer.get(actorId);
  if (actorAllianceId !== undefined && actorAllianceId === allianceByPlayer.get(ownerId)) return true;
  const ownerAllianceId = allianceByPlayer.get(ownerId);
  if (!actorAllianceId || !ownerAllianceId) return false;
  const [relation] = await tx.select({relation: allianceRelations.relation}).from(allianceRelations).where(and(eq(allianceRelations.fromAllianceId, actorAllianceId),eq(allianceRelations.toAllianceId, ownerAllianceId)));
  return relation?.relation === "friendly";
}

/** Shared relation for preview, locked submission and arrival. Callers performing
 * mutations retain their planet/player locks; read-only preview needs no locks.
 * As in the map, an owned target without a treaty is neutral, not hostile. */
export async function lockAllianceDiplomacyRelation(tx: DatabaseTransaction, actorId: string, ownerId: string | null): Promise<TargetRelation> {
  if (ownerId === actorId) return "own";
  const actorMembership = await tx.select().from(allianceMembers).where(eq(allianceMembers.playerId, actorId));
  const ownerMembership = ownerId ? await tx.select().from(allianceMembers).where(eq(allianceMembers.playerId, ownerId)) : [];
  const actorAlliance = actorMembership[0]?.allianceId;
  const ownerAlliance = ownerMembership[0]?.allianceId;
  if (actorAlliance && actorAlliance === ownerAlliance) return "alliance-member";
  if (!ownerId) return "other";
  if (actorAlliance && ownerAlliance) {
    const [row] = await tx.select({relation: allianceRelations.relation}).from(allianceRelations).where(and(eq(allianceRelations.fromAllianceId, actorAlliance),eq(allianceRelations.toAllianceId, ownerAlliance)));
    if (row?.relation === "friendly") return "friendly";
    if (row?.relation === "neutral") return "neutral";
    if (row?.relation === "hostile") return "other";
  }
  return "neutral";
}

export async function planFleetTravelInTransaction(
  tx: DatabaseTransaction,
  input: {
    actorId: string;
    fleetId: string;
    targetPlanetId: string;
    relayPlanetIds?: readonly string[];
    now?: Date;
    preloaded?: {
      fleet: typeof fleets.$inferSelect;
      target: typeof planets.$inferSelect;
      headquartersDurationPpm: number;
      speedMultiplierPpm?: number;
      shieldedPlanetIds?: ReadonlySet<string>;
    };
    world?: {
      systems: readonly {
        id: string;
        x: number;
        y: number;
        mapRegion: typeof systems.$inferSelect.mapRegion;
      }[];
      planets: readonly { id: string; systemId: string; ownerId?: string | null }[];
    };
  }
): Promise<TravelPlan> {
  const fleet = input.preloaded?.fleet.id === input.fleetId
    ? input.preloaded.fleet
    : (await tx.select().from(fleets).where(eq(fleets.id, input.fleetId)))[0];
  if (!fleet) throw new FleetCommandError(404, "FLEET_NOT_FOUND", "Fleet not found");
  if (fleet.ownerId !== input.actorId) {
    throw new FleetCommandError(403, "FLEET_NOT_OWNED", "Fleet is not owned by actor");
  }
  if (fleet.systemId === null) {
    throw new FleetCommandError(409, "FLEET_LOCATION_UNAVAILABLE", "Fleet has no travel location");
  }

  const target = input.preloaded?.target.id === input.targetPlanetId
    ? input.preloaded.target
    : (await tx.select().from(planets).where(eq(planets.id, input.targetPlanetId)))[0];
  if (!target) throw new FleetCommandError(404, "TARGET_NOT_FOUND", "Target not found");

  const [systemRows, planetRows] = input.world
    ? [input.world.systems, input.world.planets] as const
    : await Promise.all([
        tx.select({ id: systems.id, x: systems.x, y: systems.y, mapRegion: systems.mapRegion })
          .from(systems).orderBy(asc(systems.id)),
        tx.select({ id: planets.id, systemId: planets.systemId, ownerId: planets.ownerId })
          .from(planets).orderBy(asc(planets.systemId), asc(planets.id))
      ]);
  const carrierModel = CARRIER_MODELS.find((model) => model === fleet.carrierModel) as CarrierModel | undefined;
  if (!carrierModel) throw new FleetCommandError(409, "CARRIER_MODEL_UNKNOWN", "Carrier model is unknown");
  assertFleetCarrierAllowedForMapRegion({
    carrierModel,
    mapRegion: systemRows.find((system) => system.id === target.systemId)?.mapRegion
  });
  let relayPlanetIds: readonly string[];
  if (input.relayPlanetIds) {
    relayPlanetIds = input.relayPlanetIds;
  } else {
    const relayOwners = await alliancePlayerIds(tx, input.actorId);
    relayPlanetIds = planetRows
      .filter((planet) => planet.ownerId !== null && planet.ownerId !== undefined && relayOwners.has(planet.ownerId))
      .map((planet) => planet.id);
  }

  const shielded = input.preloaded?.shieldedPlanetIds ?? await activeShieldPlanetIds(tx, input.now ?? new Date());
  relayPlanetIds = relayPlanetIds.filter(id=>!shielded.has(id));
  const plan = planFleetTravel({
    systems: systemRows,
    planets: planetRows,
    fleetSystemId: fleet.systemId,
    stationedPlanetId: fleet.stationedPlanetId,
    targetPlanetId: target.id,
    relayPlanetIds,
    travelRules
  });
  const carrierDurationPpm = carrierTravelDurationPpm(
    carrierModel,
    fleet.carrierLevel,
    fleet.carrierGodstoneType as CarrierGodstoneType | null
  );
  let headquartersDurationPpm = input.preloaded?.fleet.id === fleet.id
    ? input.preloaded.headquartersDurationPpm
    : undefined;
  if (headquartersDurationPpm === undefined) {
    if (!fleet.stationedPlanetId) {
      headquartersDurationPpm = 10_000;
    } else {
      const headquarters = await tx.select({
        type: planetStructures.type,
        level: planetStructures.level
      }).from(planetStructures).where(and(
        eq(planetStructures.planetId, fleet.stationedPlanetId),
        eq(planetStructures.type, "headquarters")
      )).then((rows) => rows[0]);
      headquartersDurationPpm = headquarters
        ? calculatePlanetStructureModifiers({
            structures: [{ type: "headquarters", level: headquarters.level }]
          }).headquartersTravelDurationPpm
        : 10_000;
    }
  }
  const durationPpm = Math.ceil(carrierDurationPpm * headquartersDurationPpm / 10_000);
  const speedMultiplierPpm = input.preloaded?.speedMultiplierPpm ?? await readCommanderTravelSpeedMultiplier(tx, input.actorId);
  const legs = plan.legs.map((leg) => ({
    ...leg,
    durationMs: Math.max(1_000, Math.ceil(leg.durationMs * durationPpm / speedMultiplierPpm / 1_000) * 1_000)
  }));
  return {
    ...plan,
    legs,
    totalDurationMs: legs.reduce((total, leg) => total + leg.durationMs, 0)
  };
}

export async function previewFleetTravel(
  database: Database,
  input: {
    actorId: string;
    fleetId: string;
    targetPlanetId: string;
    kind: FleetOrderRequest["kind"];
  }
): Promise<TravelPlan> {
  return database.orm.transaction(
    async (tx) => {
      const [fleet] = await tx.select().from(fleets).where(eq(fleets.id, input.fleetId));
      if (!fleet) throw new FleetCommandError(404, "FLEET_NOT_FOUND", "Fleet not found");
      if (fleet.ownerId !== input.actorId) {
        throw new FleetCommandError(403, "FLEET_NOT_OWNED", "Fleet is not owned by actor");
      }
      if (fleet.systemId === null) {
        throw new FleetCommandError(409, "FLEET_LOCATION_UNAVAILABLE", "Fleet has no travel location");
      }
      if (fleet.status !== "idle") {
        throw new FleetCommandError(409, "FLEET_NOT_IDLE", "Fleet is not idle");
      }
      const [target] = await tx
        .select()
        .from(planets)
        .where(eq(planets.id, input.targetPlanetId));
      if (!target) throw new FleetCommandError(404, "TARGET_NOT_FOUND", "Target not found");
      const relation = await lockAllianceDiplomacyRelation(tx,input.actorId,target.ownerId);
      assertFleetOrderTargetAllowed({
        kind: input.kind,
        relation,
        originPlanetId: fleet.stationedPlanetId,
        targetPlanetId: target.id
      });
      if (input.kind === "attack" && fleet.stationedPlanetId === null) {
        throw new FleetCommandError(409, "ORIGIN_CHANGED", "Attack fleet is not stationed");
      }
      if (input.kind === "attack") {
        const [origin] = await tx.select().from(planets)
          .where(eq(planets.id, fleet.stationedPlanetId!));
        const originRelation = origin?.ownerId === input.actorId
          ? "own"
          : origin?.ownerId
            ? await lockAllianceDiplomacyRelation(tx, input.actorId, origin.ownerId)
            : "other";
        const originIsAvailable = origin !== undefined
          && origin.systemId === fleet.systemId
          && ["own", "alliance-member", "friendly"].includes(originRelation);
        if (!originIsAvailable) {
          throw new FleetCommandError(409, "ORIGIN_CHANGED", "Attack origin is no longer available");
        }
      }
      if (input.kind === "transport") {
        if (fleet.stationedPlanetId === null) {
          throw new FleetCommandError(409, "ORIGIN_CHANGED", "Transport fleet is not stationed");
        }
        const [origin] = await tx.select().from(planets)
          .where(eq(planets.id, fleet.stationedPlanetId));
        if (origin?.ownerId !== input.actorId) {
          throw new FleetCommandError(409, "ORIGIN_CHANGED", "Transport origin is not owned by actor");
        }
      }
      return planFleetTravelInTransaction(tx, input);
    },
    { isolationLevel: "repeatable read", accessMode: "read only" }
  );
}

export async function listFleetDispatchCandidates(
  database: Database,
  input: { actorId: string; targetPlanetId: string; kind: FleetOrderRequest["kind"] }
): Promise<FleetDispatchCandidates> {
  const candidates = await database.orm.transaction(async (tx) => {
    // Fleet rows, carried ships and origin economy versions must be one MVCC
    // snapshot. Reading the public fleets list before this transaction could
    // otherwise pair an old composition with a newer review version.
    const cargoTonnageMultiplier = await cargoTonnageMultiplierPpm(tx, input.actorId);
    const fleetRows = await tx.select().from(fleets).where(and(
      eq(fleets.ownerId, input.actorId),
      eq(fleets.status, "idle"),
      input.kind === "attack" ? eq(fleets.avoidCombat, false) : undefined
    )).orderBy(sql`${fleets.createdAt} asc nulls first`, asc(fleets.id));
    if (fleetRows.length === 0) return [];
    const shipRows = await tx.select().from(fleetShips)
      .where(textArrayIncludes(fleetShips.fleetId, fleetRows.map(fleet => fleet.id)));
    const shipsByFleet = Map.groupBy(shipRows, ship => ship.fleetId);
    const idleFleets = fleetRows.map(fleet => mapFleet(
      fleet,
      Object.fromEntries((shipsByFleet.get(fleet.id) ?? []).map(ship => [ship.shipModel, ship.count])),
      cargoTonnageMultiplier
    ));
    const [target] = await tx.select().from(planets).where(eq(planets.id, input.targetPlanetId));
    // The former per-fleet preview path filtered a missing target as an
    // unavailable candidate for every fleet, yielding an empty collection.
    if (!target) return [];
    const relation = await lockAllianceDiplomacyRelation(tx, input.actorId, target.ownerId);
    // Target relation is shared by every candidate, but the origin is fleet-specific.
    const fleetById = new Map(fleetRows.map(fleet => [fleet.id, fleet]));
    const originPlanetIds = [...new Set(fleetRows.flatMap(fleet => fleet.stationedPlanetId ? [fleet.stationedPlanetId] : []))];
    const [systemRows, planetRows, economyRows] = await Promise.all([
      tx.select().from(systems).orderBy(asc(systems.id)),
      tx.select().from(planets).orderBy(asc(planets.systemId), asc(planets.id)),
      originPlanetIds.length > 0
        ? tx.select({ planetId: planetEconomies.planetId, stateVersion: planetEconomies.stateVersion })
            .from(planetEconomies).where(textArrayIncludes(planetEconomies.planetId, originPlanetIds))
        : Promise.resolve([])
    ]);
    const economyVersionByPlanetId = new Map(economyRows.map(row => [row.planetId, row.stateVersion]));
    const relayOwners = await alliancePlayerIds(tx, input.actorId);
    const relayPlanetIds = planetRows.filter(planet => planet.ownerId !== null && relayOwners.has(planet.ownerId)).map(planet => planet.id);
    const shieldedPlanetIds = await activeShieldPlanetIds(tx, new Date());
    const speedMultiplierPpm = await readCommanderTravelSpeedMultiplier(tx, input.actorId);
    const headquartersRows = await tx.select({ planetId: planetStructures.planetId, level: planetStructures.level })
      .from(planetStructures).where(and(eq(planetStructures.type, "headquarters"),
        textArrayIncludes(planetStructures.planetId, originPlanetIds)));
    const headquartersByPlanetId = new Map(headquartersRows.map(row => [row.planetId,
      calculatePlanetStructureModifiers({ structures: [{ type: "headquarters", level: row.level }] }).headquartersTravelDurationPpm]));
    const world = {
      systems: systemRows.map(system => ({
        id: system.id,
        x: system.x,
        y: system.y,
        mapRegion: system.mapRegion
      })),
      planets: planetRows.map(planet => ({
        id: planet.id,
        systemId: planet.systemId,
        ownerId: planet.ownerId
      }))
    };
    const planetById = new Map(planetRows.map(planet => [planet.id, planet]));
    const relationByOwner = new Map<string, TargetRelation>();
    const planByProfile = new Map<string, TravelPlan>();
    const out: FleetDispatchCandidates = [];
    for (const fleet of idleFleets) {
      const row = fleetById.get(fleet.id);
      if (!row) continue;
      try {
        assertFleetOrderTargetAllowed({ kind: input.kind, relation, originPlanetId: row.stationedPlanetId, targetPlanetId: target.id });
        if (input.kind === "attack" && row.stationedPlanetId === null) throw new FleetCommandError(409, "ORIGIN_CHANGED", "Attack origin is no longer available");
        if (input.kind === "attack" && row.stationedPlanetId !== null) {
          const origin = planetById.get(row.stationedPlanetId);
          const originRelation = origin?.ownerId === input.actorId
            ? "own"
            : origin?.ownerId
              ? relationByOwner.get(origin.ownerId) ?? await lockAllianceDiplomacyRelation(tx, input.actorId, origin.ownerId)
              : "other";
          if(origin?.ownerId)relationByOwner.set(origin.ownerId,originRelation);
          if (!origin || origin.systemId !== row.systemId || !["own", "alliance-member", "friendly"].includes(originRelation)) {
            throw new FleetCommandError(409, "ORIGIN_CHANGED", "Attack origin is no longer available");
          }
        }
        if (input.kind === "transport" && (row.stationedPlanetId === null || planetById.get(row.stationedPlanetId)?.ownerId !== input.actorId)) throw new FleetCommandError(409, "ORIGIN_CHANGED", "Transport origin is not owned by actor");
        const headquartersDurationPpm=headquartersByPlanetId.get(row.stationedPlanetId ?? "") ?? 10_000;
        // All authorization checks remain per fleet. Only the pure graph search
        // is shared, within this one repeatable-read snapshot, by identical
        // locations and travel modifiers (as on the batch command path).
        const profile=JSON.stringify([row.ownerId,row.systemId,row.stationedPlanetId,
          row.carrierModel,row.carrierLevel,row.carrierGodstoneType,headquartersDurationPpm]);
        let travelPlan=planByProfile.get(profile);
        if(!travelPlan){
          travelPlan=await planFleetTravelInTransaction(tx, { actorId: input.actorId, fleetId: row.id, targetPlanetId: target.id, relayPlanetIds, preloaded: { fleet: row, target, headquartersDurationPpm, speedMultiplierPpm, shieldedPlanetIds }, world });
          planByProfile.set(profile,travelPlan);
        }
        out.push({
          fleet,
          travelPlan,
          loadoutStateVersion: row.stationedPlanetId === null
            ? 0
            : economyVersionByPlanetId.get(row.stationedPlanetId) ?? 0
        });
      } catch (cause) { if (!(cause instanceof FleetCommandError) || cause.statusCode >= 500) throw cause; }
    }
    return out;
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
  return candidates.sort((left, right) =>
      left.travelPlan.totalDurationMs - right.travelPlan.totalDurationMs
      || left.fleet.id.localeCompare(right.fleet.id)
  );
}
