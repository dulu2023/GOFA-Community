import { createGameEventId } from "./game-events.js";
import {lockAllianceGovernanceShared} from './alliance-lock.js';
import { mothershipRules } from "@gofa/content/mothership-rules";
import { travelRules } from "@gofa/content/travel-rules";
import { TravelPlanSchema, type TravelPlan } from "@gofa/contracts";
import { activeShieldPlanetIds } from "./dispatch-shield.js";
import {
  degradeInvalidRelayLegs,
  resolveForcedReturnDestination,
  travelPositionAt
} from "@gofa/domain";
import { and, asc, eq, gt, inArray, or } from "drizzle-orm";
import type { Database } from "./db.js";
import { appendGameEvent, toGameEventEnvelope } from "./game-events.js";
import { buildCommanderReturnTravelPlan } from "./commander-travel.js";
import { appendScanMissionChangedEvent, failActiveScanMissionsForDestroyedFleets } from "./scan-missions.js";
import { lockFleetCommands } from "./fleet-travel.js";
import {
  allianceMembers,
  coordinatedAttackEntries,
  coordinatedAttacks,
  dueJobs,
  fleetOrderLegs,
  fleetOrders,
  fleetShips,
  fleets,
  planets,
  players,
  scanMissions,
  systems
} from "./schema.js";

function planFrom(legs: readonly (typeof fleetOrderLegs.$inferSelect)[]): TravelPlan {
  const mapped = legs.map((leg) => ({
    mode: leg.mode,
    fromSystemId: leg.fromSystemId,
    toSystemId: leg.toSystemId,
    viaPlanetId: leg.viaPlanetId,
    durationMs: leg.durationMs,
    startProgress: leg.startProgressPpm / 1_000_000,
    endProgress: leg.endProgressPpm / 1_000_000
  }));
  return TravelPlanSchema.parse({
    strategy: mapped.every((leg) => leg.mode === "local")
      ? "local"
      : mapped.some((leg) => leg.mode === "cruise")
        ? "jump-then-cruise"
        : "alliance-jump",
    legs: mapped,
    totalDurationMs: mapped.reduce((total, leg) => total + leg.durationMs, 0)
  });
}

type RouteValidation =
  | { valid: true; plan: TravelPlan }
  | { valid: false; reason: string };

type RouteValidationInput = {
  order: typeof fleetOrders.$inferSelect;
  fleet: typeof fleets.$inferSelect;
  systemsById: ReadonlyMap<string, typeof systems.$inferSelect>;
  planetsById: ReadonlyMap<string, typeof planets.$inferSelect>;
  fixedDeadline?: Date;
};

/**
 * Durable route rows are not protected by the contracts parser at write time.
 * Validate both the schema shape and the invariants needed by the transition
 * helpers before allowing one order to enter the worker's shared preflight.
 */
function validateRoute(
  legs: readonly (typeof fleetOrderLegs.$inferSelect)[],
  input: RouteValidationInput
): RouteValidation {
  for (const [index, leg] of legs.entries()) {
    if (leg.sequence !== index) {
      return { valid: false, reason: "FLEET_ORDER_ROUTE_SEQUENCE_INVALID" };
    }
    if (!input.systemsById.has(leg.fromSystemId) || !input.systemsById.has(leg.toSystemId)) {
      return { valid: false, reason: "FLEET_ORDER_ROUTE_SYSTEM_INVALID" };
    }
    if (!Number.isInteger(leg.durationMs) || leg.durationMs <= 0) {
      return { valid: false, reason: "FLEET_ORDER_ROUTE_DURATION_INVALID" };
    }
    if (!Number.isInteger(leg.startProgressPpm) || !Number.isInteger(leg.endProgressPpm)
      || leg.startProgressPpm < 0 || leg.endProgressPpm > 1_000_000
      || leg.startProgressPpm > leg.endProgressPpm) {
      return { valid: false, reason: "FLEET_ORDER_ROUTE_PROGRESS_INVALID" };
    }
    if (leg.mode === "local" && leg.fromSystemId !== leg.toSystemId) {
      return { valid: false, reason: "FLEET_ORDER_ROUTE_LOCAL_SYSTEM_INVALID" };
    }
    if (leg.mode !== "local" && leg.fromSystemId === leg.toSystemId) {
      return { valid: false, reason: "FLEET_ORDER_ROUTE_INTERSYSTEM_INVALID" };
    }
    if (leg.mode === "cruise" && leg.viaPlanetId !== null) {
      return { valid: false, reason: "FLEET_ORDER_ROUTE_CRUISE_RELAY_INVALID" };
    }
    if (leg.mode === "jump" && leg.viaPlanetId === null) {
      return { valid: false, reason: "FLEET_ORDER_ROUTE_JUMP_RELAY_MISSING" };
    }
    if (leg.viaPlanetId !== null
      && input.planetsById.get(leg.viaPlanetId)?.systemId !== leg.toSystemId) {
      return { valid: false, reason: "FLEET_ORDER_ROUTE_VIA_PLANET_INVALID" };
    }
    if (index > 0) {
      const previous = legs[index - 1]!;
      const ordinaryContinuity = previous.toSystemId === leg.fromSystemId;
      // degradeInvalidRelayLegs deliberately cuts one in-flight leg into a
      // completed prefix and a slower suffix with the same endpoints.
      const splitContinuity = previous.fromSystemId === leg.fromSystemId
        && previous.toSystemId === leg.toSystemId
        && Math.abs(previous.endProgressPpm - leg.startProgressPpm) <= 1;
      if (!ordinaryContinuity && !splitContinuity) {
        return { valid: false, reason: "FLEET_ORDER_ROUTE_CONTINUITY_INVALID" };
      }
    }
  }
  try {
    const plan = planFrom(legs);
    const origin = input.order.originPlanetId
      ? input.planetsById.get(input.order.originPlanetId)
      : undefined;
    const target = input.planetsById.get(input.order.targetPlanetId);
    const first = legs[0]!;
    const last = legs.at(-1)!;
    if (input.order.originPlanetId && !origin) {
      return { valid: false, reason: "FLEET_ORDER_ORIGIN_PLANET_MISSING" };
    }
    if (!target) return { valid: false, reason: "FLEET_ORDER_TARGET_PLANET_MISSING" };
    const firstSystemMatches = input.order.kind === "return"
      ? (first.fromSystemId === input.fleet.systemId
        || (origin !== undefined && first.fromSystemId === origin.systemId))
      : origin
        ? first.fromSystemId === origin.systemId
        : first.fromSystemId === input.fleet.systemId;
    if (!firstSystemMatches) {
      return { valid: false, reason: "FLEET_ORDER_ROUTE_ORIGIN_INVALID" };
    }
    if (last.toSystemId !== target.systemId) {
      return { valid: false, reason: "FLEET_ORDER_ROUTE_TARGET_INVALID" };
    }
    const authoritativeDeadline = input.fixedDeadline ?? input.order.dueAt;
    if (authoritativeDeadline.getTime() <= input.order.submittedAt.getTime()) {
      return { valid: false, reason: "FLEET_ORDER_DEADLINE_INVALID" };
    }
    if (input.fixedDeadline) {
      if (input.order.submittedAt.getTime() + plan.totalDurationMs > input.fixedDeadline.getTime()) {
        return { valid: false, reason: "FLEET_ORDER_COORDINATED_ROUTE_TOO_SLOW" };
      }
    } else if (input.order.submittedAt.getTime() + plan.totalDurationMs !== input.order.dueAt.getTime()) {
      return { valid: false, reason: "FLEET_ORDER_ROUTE_DEADLINE_MISMATCH" };
    }
    return { valid: true, plan };
  } catch {
    return { valid: false, reason: "FLEET_ORDER_ROUTE_INVALID" };
  }
}

export type FleetRevalidationBatchResult = {
  changed: number;
  scanned: number;
  nextCursor: string | null;
};

export async function revalidateActiveFleetOrdersBatch(
  database: Database,
  now: Date,
  options: { limit: number; afterId?: string | null }
): Promise<FleetRevalidationBatchResult> {
  if (!Number.isInteger(options.limit) || options.limit < 1 || options.limit > 2_000) {
    throw new RangeError("Fleet revalidation batch limit must be between 1 and 2000");
  }
  return database.orm.transaction(async (tx) => {
    await lockAllianceGovernanceShared(tx);
    const candidates = await tx
      .select({ id: fleetOrders.id })
      .from(fleetOrders)
      .where(and(
        eq(fleetOrders.status, "scheduled"),
        options.afterId ? gt(fleetOrders.id, options.afterId) : undefined
      ))
      .orderBy(asc(fleetOrders.id))
      .limit(options.limit);
    if (candidates.length === 0) return { changed: 0, scanned: 0, nextCursor: null };

    const nextCursor = candidates.length < options.limit
      ? null
      : candidates.at(-1)!.id;

    const candidateIds = candidates.map((candidate) => candidate.id);
    const preliminaryOrders = await tx.select({ id: fleetOrders.id, fleetId: fleetOrders.fleetId })
      .from(fleetOrders)
      .where(and(
        inArray(fleetOrders.id, candidateIds),
        eq(fleetOrders.status, "scheduled")
      ))
      .orderBy(asc(fleetOrders.id));
    if (preliminaryOrders.length === 0) {
      return { changed: 0, scanned: candidates.length, nextCursor };
    }

    // Maintenance participates in the same lock hierarchy as API commands:
    // fleet advisory -> fleet row -> ordered route planets -> job/order rows.
    // Jobs already claimed by a resolver are skipped and revisited next pass.
    const fleetIds = [...new Set(preliminaryOrders.map((order) => order.fleetId))].sort();
    await lockFleetCommands(tx, fleetIds);
    const fleetRows = await tx
      .select()
      .from(fleets)
      .where(inArray(fleets.id, fleetIds))
      .orderBy(asc(fleets.id))
      .for("update");
    const ordersSnapshot = await tx.select().from(fleetOrders)
      .where(and(
        inArray(fleetOrders.id, candidateIds),
        eq(fleetOrders.status, "scheduled")
      ))
      .orderBy(asc(fleetOrders.id));
    if (ordersSnapshot.length === 0) {
      return { changed: 0, scanned: candidates.length, nextCursor };
    }

    const legSnapshots = await tx.select().from(fleetOrderLegs)
      .where(inArray(fleetOrderLegs.orderId, ordersSnapshot.map((order) => order.id)))
      .orderBy(asc(fleetOrderLegs.orderId), asc(fleetOrderLegs.sequence));
    const jobSnapshots = await tx.select().from(dueJobs)
      .where(and(
        inArray(dueJobs.entityId, ordersSnapshot.map((order) => order.id)),
        inArray(dueJobs.status, ["scheduled", "resolving"])
      ))
      .orderBy(asc(dueJobs.id));

    const returnOrdersSnapshot = ordersSnapshot.filter((order) => order.kind === "return");
    const returnActorIds = [...new Set(returnOrdersSnapshot.map((order) => order.actorId))].sort();
    const routePlanetIds = new Set<string>();
    for (const order of ordersSnapshot) {
      if (order.originPlanetId) routePlanetIds.add(order.originPlanetId);
      routePlanetIds.add(order.targetPlanetId);
    }
    for (const leg of legSnapshots) {
      if (leg.viaPlanetId) routePlanetIds.add(leg.viaPlanetId);
    }

    const planetLockCondition = routePlanetIds.size > 0 && returnActorIds.length > 0
      ? or(
          inArray(planets.id, [...routePlanetIds]),
          inArray(planets.ownerId, returnActorIds)
        )
      : routePlanetIds.size > 0
        ? inArray(planets.id, [...routePlanetIds])
        : returnActorIds.length > 0
          ? inArray(planets.ownerId, returnActorIds)
          : undefined;
    const relevantPlanetSnapshots = planetLockCondition
      ? await tx.select().from(planets).where(planetLockCondition)
          .orderBy(asc(planets.systemId), asc(planets.id))
      : [];
    const lockedRelevantPlanets = planetLockCondition
      ? await tx.select().from(planets).where(planetLockCondition)
          .orderBy(asc(planets.systemId), asc(planets.id))
          .for("no key update", { skipLocked: true })
      : [];
    const lockedPlanetIds = new Set(lockedRelevantPlanets.map((planet) => planet.id));
    const routeIdsByOrder = new Map<string, Set<string>>();
    for (const order of ordersSnapshot) {
      const ids = new Set<string>([order.targetPlanetId]);
      if (order.originPlanetId) ids.add(order.originPlanetId);
      for (const leg of legSnapshots) {
        if (leg.orderId === order.id && leg.viaPlanetId) ids.add(leg.viaPlanetId);
      }
      if (order.kind === "return") {
        for (const planet of relevantPlanetSnapshots) {
          if (planet.ownerId === order.actorId) ids.add(planet.id);
        }
      }
      routeIdsByOrder.set(order.id, ids);
    }
    const planetEligibleOrderIds = new Set(ordersSnapshot
      .filter((order) => [...(routeIdsByOrder.get(order.id) ?? [])]
        .every((planetId) => lockedPlanetIds.has(planetId)))
      .map((order) => order.id));

    const lockedJobs = jobSnapshots.length > 0
      ? await tx.select().from(dueJobs)
          .where(inArray(dueJobs.id, jobSnapshots.map((job) => job.id)))
          .orderBy(asc(dueJobs.id))
          .for("update", { skipLocked: true })
      : [];
    const lockedJobIds = new Set(lockedJobs.map((job) => job.id));
    const jobContendedOrderIds = new Set(jobSnapshots
      .filter((job) => !lockedJobIds.has(job.id))
      .map((job) => job.entityId));
    const lockedOrders = planetEligibleOrderIds.size > 0
      ? await tx.select().from(fleetOrders)
          .where(and(
            inArray(fleetOrders.id, [...planetEligibleOrderIds]),
            eq(fleetOrders.status, "scheduled")
          ))
          .orderBy(asc(fleetOrders.id))
          .for("update", { skipLocked: true })
      : [];
    const lockedOrderIds = new Set(lockedOrders.map((order) => order.id));
    const relevantLegSnapshots = legSnapshots.filter((leg) => lockedOrderIds.has(leg.orderId));
    const lockedLegRows = relevantLegSnapshots.length > 0
      ? await tx.select().from(fleetOrderLegs)
          .where(inArray(fleetOrderLegs.orderId, [...lockedOrderIds]))
          .orderBy(asc(fleetOrderLegs.orderId), asc(fleetOrderLegs.sequence))
          .for("update", { skipLocked: true })
      : [];
    const lockedLegIds = new Set(lockedLegRows.map((leg) => `${leg.orderId}:${leg.sequence}`));
    const legContendedOrderIds = new Set(relevantLegSnapshots
      .filter((leg) => !lockedLegIds.has(`${leg.orderId}:${leg.sequence}`))
      .map((leg) => leg.orderId));
    const orders = lockedOrders.filter((order) =>
      !jobContendedOrderIds.has(order.id) && !legContendedOrderIds.has(order.id));
    if (orders.length === 0) return { changed: 0, scanned: candidates.length, nextCursor };
    const eligibleOrderIds = new Set(orders.map((order) => order.id));
    const jobs = lockedJobs.filter((job) => eligibleOrderIds.has(job.entityId));
    const legRows = lockedLegRows.filter((leg) => eligibleOrderIds.has(leg.orderId));

    // Re-read active orders only after fleet row locks. This closes the race
    // where another command is inserted between the initial candidate scan
    // and malformed-order quarantine.
    const activeOrders = await tx
      .select({ id: fleetOrders.id, fleetId: fleetOrders.fleetId })
      .from(fleetOrders)
      .where(and(
        inArray(fleetOrders.fleetId, fleetIds),
        inArray(fleetOrders.status, ["scheduled", "resolving"])
      ))
      .orderBy(asc(fleetOrders.fleetId), asc(fleetOrders.id));
    const returnOrders = orders.filter((order) => order.kind === "return");
    const lockedRoutePlanets = lockedRelevantPlanets.filter((planet) => routePlanetIds.has(planet.id));
    const lockedReturnPlanetIds = new Set(lockedRelevantPlanets
      .filter((planet) => planet.ownerId !== null && returnActorIds.includes(planet.ownerId))
      .map((planet) => planet.id));
    const relayPlanets = returnOrders.length > 0
      ? await tx.select().from(planets).orderBy(asc(planets.systemId), asc(planets.id))
      : lockedRoutePlanets;
    const shieldedPlanetIds = await activeShieldPlanetIds(tx, now);
    // Route validation and relay transitions both need the authoritative
    // system catalog, even when no return order is currently in the batch.
    const systemRows = await tx.select().from(systems).orderBy(asc(systems.id));
    const playerIds = [...new Set([
      ...orders.map((order) => order.actorId),
      ...lockedRoutePlanets.flatMap((planet) => planet.ownerId ? [planet.ownerId] : [])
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
      .for("update");

    const planetById = new Map(relayPlanets.map((planet) => [planet.id, planet]));
    const systemsById = new Map(systemRows.map((system) => [system.id, system]));
    // This locked world/shield snapshot is shared by the entire batch. Build
    // eligible coordinates once per owner instead of walking every planet and
    // linearly searching its system for each returning fleet while holding locks.
    const returnPlanetsByOwner = Map.groupBy(
      relayPlanets.filter((planet) => planet.ownerId !== null && lockedReturnPlanetIds.has(planet.id)),
      (planet) => planet.ownerId!
    );
    const returnDestinationsByOwner = new Map([...returnPlanetsByOwner].map(([ownerId, ownedPlanets]) => {
      const hasOpenOwnedPlanet = ownedPlanets.some((planet) => !shieldedPlanetIds.has(planet.id));
      return [ownerId, ownedPlanets.map((planet) => {
        const system = systemsById.get(planet.systemId)!;
        return {
          id: planet.id,
          ownerId,
          x: system.x,
          y: system.y,
          isEligible: !hasOpenOwnedPlanet || !shieldedPlanetIds.has(planet.id)
        };
      })] as const;
    }));
    const allianceByPlayer = new Map(
      memberships.map((membership) => [membership.playerId, membership.allianceId])
    );
    const legsByOrder = Map.groupBy(legRows, (leg) => leg.orderId);
    const jobsByOrder = Map.groupBy(jobs, (job) => job.entityId);
    const coordinatedEntryRows = await tx
      .select()
      .from(coordinatedAttackEntries)
      .where(inArray(coordinatedAttackEntries.orderId, orders.map((order) => order.id)));
    const coordinatedAttackIds = [...new Set(coordinatedEntryRows.map((entry) => entry.attackId))];
    const coordinatedAttackRows = coordinatedAttackIds.length > 0
      ? await tx.select().from(coordinatedAttacks)
        .where(inArray(coordinatedAttacks.id, coordinatedAttackIds))
      : [];
    const coordinatedEntriesByOrder = Map.groupBy(
      coordinatedEntryRows.filter((entry) => entry.orderId !== null),
      (entry) => entry.orderId!
    );
    const coordinatedByOrder = new Map<string, {
      entry: typeof coordinatedAttackEntries.$inferSelect;
      attack: typeof coordinatedAttacks.$inferSelect;
    }>();
    for (const [orderId, entries] of coordinatedEntriesByOrder) {
      const attack = coordinatedAttackRows.find((candidate) => candidate.id === entries[0]!.attackId);
      if (attack && entries.length === 1) coordinatedByOrder.set(orderId, { entry: entries[0]!, attack });
    }
    const missionRows = fleetIds.length > 0
      ? await tx.select().from(scanMissions)
        .where(and(
          inArray(scanMissions.fleetId, fleetIds),
          inArray(scanMissions.status, ["outbound", "executing", "returning", "withdrawn"])
        ))
      : [];
    const missionById = new Map(missionRows.map((mission) => [mission.id, mission]));
    const activeOrderIdsByFleet = new Map<string, Set<string>>();
    for (const activeOrder of activeOrders) {
      const orderIds = activeOrderIdsByFleet.get(activeOrder.fleetId) ?? new Set<string>();
      orderIds.add(activeOrder.id);
      activeOrderIdsByFleet.set(activeOrder.fleetId, orderIds);
    }
    const fleetById = new Map(fleetRows.map((fleet) => [fleet.id, fleet]));
    const recoveredFleetIds = new Set<string>();
    let changed = 0;

    const expectedJobKind = (kind: string): string | null => {
      switch (kind) {
        case "exploration": return "scan_mission";
        case "attack":
        case "station":
        case "transfer":
        case "transport":
        case "return": return kind;
        default: return null;
      }
    };

    const syncMissionDeadline = async (
      order: typeof fleetOrders.$inferSelect,
      dueAt: Date
    ): Promise<boolean> => {
      const outboundPrefix = "scan-mission-outbound:";
      let mission = order.kind === "exploration" && order.idempotencyKey.startsWith(outboundPrefix)
        ? missionById.get(order.idempotencyKey.slice(outboundPrefix.length))
        : undefined;
      if (!mission && order.kind === "exploration") {
        mission = missionRows.find((candidate) =>
          candidate.fleetId === order.fleetId
          && candidate.planetId === order.targetPlanetId
          && ["outbound", "executing"].includes(candidate.status)
        );
      }
      if (!mission && order.kind === "return") {
        const candidates = missionRows.filter((candidate) =>
          candidate.fleetId === order.fleetId
          && ["returning", "withdrawn"].includes(candidate.status)
          && (candidate.returnPlanetId === order.targetPlanetId || candidate.returnPlanetId === null)
        );
        mission = candidates.sort((left, right) => left.id.localeCompare(right.id))[0];
      }
      if (!mission || ["completed", "failed"].includes(mission.status)) return false;
      const returnPlanetChanged = order.kind === "return"
        && mission.returnPlanetId !== order.targetPlanetId;
      if (mission.completesAt?.getTime() === dueAt.getTime() && !returnPlanetChanged) return false;
      await tx.update(scanMissions).set({
        completesAt: dueAt,
        ...(order.kind === "return" ? { returnPlanetId: order.targetPlanetId } : {})
      }).where(eq(scanMissions.id, mission.id));
      await appendScanMissionChangedEvent(tx, mission.id, now);
      mission.completesAt = dueAt;
      if (order.kind === "return") mission.returnPlanetId = order.targetPlanetId;
      return true;
    };

    /**
     * Keep malformed durable orders from aborting this whole preflight. The
     * worker runs revalidation before claiming due jobs, so one orphaned
     * record must be quarantined independently of healthy movement/battle
     * work in the same poll. If its fleet has no other active command, clear
     * stale movement state so it does not remain indefinitely "traveling".
     */
    const quarantineMalformedOrder = async (
      order: typeof fleetOrders.$inferSelect,
      orderJobs: readonly (typeof dueJobs.$inferSelect)[],
      reason: string,
      fleet: typeof fleets.$inferSelect | undefined
    ): Promise<void> => {
      await tx.update(fleetOrders)
        .set({ status: "failed" })
        .where(eq(fleetOrders.id, order.id));
      activeOrderIdsByFleet.get(order.fleetId)?.delete(order.id);
      if (orderJobs.length > 0) {
        await tx.update(dueJobs)
          .set({
            status: "failed",
            leaseUntil: null,
            retryAfter: null,
            invalidReason: reason
          })
          .where(inArray(dueJobs.id, orderJobs.map((job) => job.id)));
      }

      if (!fleet || fleet.status === "docked" || fleet.status === "destroyed") return;
      if (recoveredFleetIds.has(fleet.id)) return;
      const hasAnotherActiveOrder = (activeOrderIdsByFleet.get(fleet.id)?.size ?? 0) > 0;
      if (hasAnotherActiveOrder) return;

      const recoveryPlanetId = order.kind === "return"
        ? order.targetPlanetId
        : order.originPlanetId;
      const recoveryPlanet = recoveryPlanetId
        ? planetById.get(recoveryPlanetId)
        : undefined;
      const stationedPlanetId = recoveryPlanet?.ownerId === order.actorId
        && recoveryPlanet.systemId === fleet.systemId
        && !shieldedPlanetIds.has(recoveryPlanet.id)
        ? recoveryPlanet.id
        : null;
      const nextSystemId = fleet.systemId;
      const shouldClearMovement = fleet.status === "traveling"
        || fleet.currentTargetId !== null
        || fleet.dueAt !== null;
      if (!shouldClearMovement) return;

      await tx.update(fleets).set({
        status: "idle",
        systemId: nextSystemId,
        stationedPlanetId,
        currentTargetId: null,
        dueAt: null
      }).where(eq(fleets.id, fleet.id));
      fleet.status = "idle";
      fleet.stationedPlanetId = stationedPlanetId;
      fleet.currentTargetId = null;
      fleet.dueAt = null;
      recoveredFleetIds.add(fleet.id);
      await appendGameEvent(tx, toGameEventEnvelope({
        id: createGameEventId(),
        type: "fleet.changed",
        entityId: fleet.id,
        eventVersion: "fleet-changed-1",
        payload: { fleetId: fleet.id }
      }));
    };

    for (const order of orders) {
      const orderJobs = jobsByOrder.get(order.id) ?? [];
      const fleet = fleetById.get(order.fleetId);
      // A worker may currently own a live lease for this order. Revalidation
      // must not rewrite its route or deadline until that lease has expired.
      if (orderJobs.some((candidate) =>
        candidate.status === "resolving"
        && candidate.leaseUntil !== null
        && candidate.leaseUntil.getTime() > now.getTime()
      )) continue;
      if (orderJobs.some((candidate) =>
        candidate.status === "resolving" && candidate.leaseUntil === null
      )) {
        await quarantineMalformedOrder(order, orderJobs, "FLEET_ORDER_DUE_JOB_LEASE_INVALID", fleet);
        changed += 1;
        continue;
      }
      if (orderJobs.length > 1) {
        await quarantineMalformedOrder(
          order,
          orderJobs,
          "FLEET_ORDER_DUE_JOBS_DUPLICATE",
          fleet
        );
        changed += 1;
        continue;
      }
      if (!fleet) {
        await quarantineMalformedOrder(order, orderJobs, "FLEET_ORDER_FLEET_MISSING", undefined);
        changed += 1;
        continue;
      }
      const orderLegs = legsByOrder.get(order.id) ?? [];
      if (orderLegs.length === 0) {
        await quarantineMalformedOrder(
          order,
          orderJobs,
          "FLEET_ORDER_ROUTE_LEGS_MISSING",
          fleet
        );
        changed += 1;
        continue;
      }
      const job = orderJobs[0];
      if (!job) {
        await quarantineMalformedOrder(order, orderJobs, "FLEET_ORDER_DUE_JOB_MISSING", fleet);
        changed += 1;
        continue;
      }
      const expectedKind = expectedJobKind(order.kind);
      if (expectedKind === null || job.kind !== expectedKind) {
        await quarantineMalformedOrder(order, orderJobs, "FLEET_ORDER_DUE_JOB_KIND_INVALID", fleet);
        changed += 1;
        continue;
      }
      const coordinatedEntries = coordinatedEntriesByOrder.get(order.id) ?? [];
      if (coordinatedEntries.length > 1) {
        await quarantineMalformedOrder(order, orderJobs, "FLEET_ORDER_COORDINATED_ENTRY_DUPLICATE", fleet);
        changed += 1;
        continue;
      }
      const coordinated = coordinatedByOrder.get(order.id);
      const fixedDeadline = coordinated
        && ["scheduled", "locked", "resolving"].includes(coordinated.attack.status)
        && ["joined", "locked", "resolving"].includes(coordinated.entry.status)
        ? coordinated.attack.combatAt
        : undefined;
      const route = validateRoute(orderLegs, {
        order,
        fleet,
        systemsById,
        planetsById: planetById,
        fixedDeadline
      });
      if (!route.valid) {
        await quarantineMalformedOrder(order, orderJobs, route.reason, fleet);
        changed += 1;
        continue;
      }

      let orderChanged = false;
      if (fixedDeadline) {
        const deadlineChanged = order.dueAt.getTime() !== fixedDeadline.getTime()
          || job.dueAt.getTime() !== fixedDeadline.getTime()
          || fleet.dueAt?.getTime() !== fixedDeadline.getTime();
        if (deadlineChanged) {
          await tx.update(fleetOrders).set({ dueAt: fixedDeadline })
            .where(eq(fleetOrders.id, order.id));
          await tx.update(fleets).set({ dueAt: fixedDeadline })
            .where(eq(fleets.id, fleet.id));
          await tx.update(dueJobs).set({
            dueAt: fixedDeadline,
            status: "scheduled",
            leaseUntil: null,
            retryAfter: null,
            attempts: 0
          }).where(eq(dueJobs.id, job.id));
          order.dueAt = fixedDeadline;
          job.dueAt = fixedDeadline;
          job.status = "scheduled";
          job.leaseUntil = null;
          fleet.dueAt = fixedDeadline;
          orderChanged = true;
        }
      }
      if (await syncMissionDeadline(order, fixedDeadline ?? order.dueAt)) orderChanged = true;

      if (order.kind === "return") {
        if (order.dueAt.getTime() <= now.getTime()) continue;
        const currentPosition = travelPositionAt(
          route.plan,
          now.getTime() - order.submittedAt.getTime(),
          systemRows
        );
        const destination = resolveForcedReturnDestination({
          ownerId: order.actorId,
          originPlanetId: order.targetPlanetId,
          currentPosition,
          planets: returnDestinationsByOwner.get(order.actorId) ?? []
        });
        if (destination.kind === "soft_destroy") {
          const dockedInHarbor = fleet.status === "docked"
            && fleet.harborOwnerId === order.actorId;
          if (!dockedInHarbor) {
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
            }).where(eq(fleets.id, fleet.id));
            await tx.delete(fleetShips).where(eq(fleetShips.fleetId, fleet.id));
          }
          await tx.update(fleetOrders).set({ status: "failed" })
            .where(eq(fleetOrders.id, order.id));
          await tx.update(dueJobs).set({ status: "resolved", leaseUntil: null })
            .where(eq(dueJobs.id, job.id));
          if (!dockedInHarbor) {
            await failActiveScanMissionsForDestroyedFleets(tx, {
              fleetIds: [fleet.id],
              failedAt: now
            });
            await appendGameEvent(tx, toGameEventEnvelope({
              id: createGameEventId(),
              type: "fleet.changed",
              entityId: fleet.id,
              eventVersion: "fleet-changed-1",
              payload: { fleetId: fleet.id }
            }));
          }
          changed += 1;
          continue;
        }
        if (destination.destinationPlanetId === order.targetPlanetId) {
          if (orderChanged) {
            await appendGameEvent(tx, toGameEventEnvelope({
              id: createGameEventId(),
              type: "fleet.changed",
              entityId: fleet.id,
              eventVersion: "fleet-changed-1",
              payload: { fleetId: fleet.id }
            }));
            changed += 1;
          }
          continue;
        }

        const transitionPlan = await buildCommanderReturnTravelPlan(tx, fleet.ownerId, {
          currentPosition,
          targetPlanetId: destination.destinationPlanetId,
          systems: systemRows,
          planets: relayPlanets.map((planet) => ({ id: planet.id, systemId: planet.systemId })),
          travelRules,
          returnSpeedMultiplier: mothershipRules.forcedReturnSpeedMultiplier
        });
        const dueAt = new Date(now.getTime() + transitionPlan.totalDurationMs);
        await tx.delete(fleetOrderLegs).where(eq(fleetOrderLegs.orderId, order.id));
        await tx.insert(fleetOrderLegs).values(transitionPlan.legs.map((leg, sequence) => ({
          orderId: order.id,
          sequence,
          mode: leg.mode,
          fromSystemId: leg.fromSystemId,
          toSystemId: leg.toSystemId,
          viaPlanetId: leg.viaPlanetId,
          durationMs: leg.durationMs,
          startProgressPpm: Math.round(leg.startProgress * 1_000_000),
          endProgressPpm: Math.round(leg.endProgress * 1_000_000)
        })));
        await tx.update(fleetOrders).set({
          targetPlanetId: destination.destinationPlanetId,
          submittedAt: now,
          dueAt
        }).where(eq(fleetOrders.id, order.id));
        await tx.update(fleets).set({
          systemId: currentPosition.systemId,
          currentTargetId: destination.destinationPlanetId,
          dueAt
        }).where(eq(fleets.id, fleet.id));
        await tx.update(dueJobs).set({ dueAt, status: "scheduled", leaseUntil: null, retryAfter: null, attempts: 0 })
          .where(eq(dueJobs.id, job.id));
        order.targetPlanetId = destination.destinationPlanetId;
        order.submittedAt = now;
        order.dueAt = dueAt;
        fleet.systemId = currentPosition.systemId;
        fleet.currentTargetId = destination.destinationPlanetId;
        fleet.dueAt = dueAt;
        job.dueAt = dueAt;
        job.status = "scheduled";
        job.leaseUntil = null;
        await syncMissionDeadline(order, dueAt);
        await appendGameEvent(tx, toGameEventEnvelope({
          id: createGameEventId(),
          type: "fleet.changed",
          entityId: fleet.id,
          eventVersion: "fleet-changed-1",
          payload: { fleetId: fleet.id }
        }));
        changed += 1;
        continue;
      }

      const invalidRelays = new Set(shieldedPlanetIds);
      const actorAllianceId = allianceByPlayer.get(order.actorId);
      for (const leg of orderLegs) {
        if (leg.mode !== "jump" || !leg.viaPlanetId) continue;
        const ownerId = planetById.get(leg.viaPlanetId)?.ownerId ?? null;
        const eligible = ownerId === order.actorId
          || (actorAllianceId !== undefined && allianceByPlayer.get(ownerId ?? "") === actorAllianceId);
        if (!eligible) invalidRelays.add(leg.viaPlanetId);
      }
      if (invalidRelays.size === 0) {
        if (orderChanged) {
          await appendGameEvent(tx, toGameEventEnvelope({
            id: createGameEventId(),
            type: "fleet.changed",
            entityId: fleet.id,
            eventVersion: "fleet-changed-1",
            payload: { fleetId: fleet.id }
          }));
          changed += 1;
        }
        continue;
      }

      const transition = degradeInvalidRelayLegs(
        route.plan,
        now.getTime() - order.submittedAt.getTime(),
        invalidRelays,
        travelRules.jumpSpeedMultiplier
      );
      if (!transition.changed) continue;

      const dueAt = fixedDeadline ?? new Date(order.submittedAt.getTime() + transition.plan.totalDurationMs);
      if (fixedDeadline && order.submittedAt.getTime() + transition.plan.totalDurationMs > fixedDeadline.getTime()) {
        await quarantineMalformedOrder(order, orderJobs, "FLEET_ORDER_COORDINATED_ROUTE_TOO_SLOW", fleet);
        changed += 1;
        continue;
      }
      await tx.delete(fleetOrderLegs).where(eq(fleetOrderLegs.orderId, order.id));
      await tx.insert(fleetOrderLegs).values(transition.plan.legs.map((leg, sequence) => ({
        orderId: order.id,
        sequence,
        mode: leg.mode,
        fromSystemId: leg.fromSystemId,
        toSystemId: leg.toSystemId,
        viaPlanetId: leg.viaPlanetId,
        durationMs: leg.durationMs,
        startProgressPpm: Math.round(leg.startProgress * 1_000_000),
        endProgressPpm: Math.round(leg.endProgress * 1_000_000)
      })));
      await tx.update(fleetOrders).set({ dueAt }).where(eq(fleetOrders.id, order.id));
      await tx.update(fleets).set({ dueAt }).where(eq(fleets.id, fleet.id));
      await tx.update(dueJobs).set({ dueAt, status: "scheduled", leaseUntil: null, retryAfter: null, attempts: 0 })
        .where(eq(dueJobs.id, job.id));
      order.dueAt = dueAt;
      fleet.dueAt = dueAt;
      job.dueAt = dueAt;
      job.status = "scheduled";
      job.leaseUntil = null;
      await syncMissionDeadline(order, dueAt);
      await appendGameEvent(tx, toGameEventEnvelope({
        id: createGameEventId(),
        type: "fleet.changed",
        entityId: fleet.id,
        eventVersion: "fleet-changed-1",
        payload: { fleetId: fleet.id }
      }));
      changed += 1;
    }
    return { changed, scanned: candidates.length, nextCursor };
  }, { isolationLevel: "read committed" });
}

export async function revalidateActiveFleetOrders(
  database: Database,
  now: Date
): Promise<number> {
  let afterId: string | null = null;
  let changed = 0;
  do {
    const result = await revalidateActiveFleetOrdersBatch(database, now, {
      limit: 2_000,
      afterId
    });
    changed += result.changed;
    afterId = result.nextCursor;
  } while (afterId !== null);
  return changed;
}
