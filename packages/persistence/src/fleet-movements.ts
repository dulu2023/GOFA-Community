import {
  FleetMovementSnapshotSchema,
  type FleetMovementSnapshot,
  type PlanetProtection,
  type ResourceSet,
  type TravelLeg,
  type TravelPlan
} from "@gofa/contracts";
import {
  classifyIncomingScale,
  coarseShipCount,
  incomingIntelRules
} from "@gofa/content/incoming-intel-rules";
import { and, asc, eq, inArray, or } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import {battleWindowAt} from '@gofa/domain';
import type { Database } from "./db.js";
import { jsonbTextArrayOverlaps, textArrayIncludes } from "./postgres-bulk.js";
import {
  allianceMembers,
  alliances,
  fleetOrderLegs,
  fleetOrders,
  fleetOrderUnits,
  fleetDispatchBatches,
  fleetDispatchBatchOrders,
  motherships,
  planetGarrisons,
  planetStructures,
  planets,
  players,
  systems
} from "./schema.js";

type OrderRow = typeof fleetOrders.$inferSelect;

export type ListFleetMovementsOptions = {
  /**
   * Read pre-0100 JSON batch membership while an application rollout still
   * overlaps the normalization migration. Completed rollouts should disable
   * this fallback because a miss otherwise scans the large legacy JSON index.
   */
  legacyBatchFallback?: boolean;
};

const NO_ACTIVE_PROTECTION: PlanetProtection = {
  activeShieldEndsAt: null,
  recoveryProtectionEndsAt: null
};

function activeProtectionFor(
  row: typeof motherships.$inferSelect,
  serverNow: Date
): PlanetProtection {
  return {
    activeShieldEndsAt: row.shieldState === "active"
      && row.shieldEndsAt !== null
      && row.shieldEndsAt.getTime() > serverNow.getTime()
      ? row.shieldEndsAt.toISOString()
      : null,
    recoveryProtectionEndsAt: row.recoveryProtectionEndsAt !== null
      && row.recoveryProtectionEndsAt.getTime() > serverNow.getTime()
      ? row.recoveryProtectionEndsAt.toISOString()
      : null
  };
}

function compositionFor(
  units: readonly (typeof fleetOrderUnits.$inferSelect)[]
): { ships: Record<string, number>; troops: number } {
  const ships: Record<string, number> = {};
  let troops = 0;
  for (const unit of units) {
    if (unit.unitType === "troops") troops = unit.count;
    else if (unit.unitType.startsWith("ship:")) {
      ships[unit.unitType.slice("ship:".length)] = unit.count;
    }
  }
  return { ships, troops };
}

function cargoFor(
  units: readonly (typeof fleetOrderUnits.$inferSelect)[]
): ResourceSet & { spyDrones?: number } {
  const cargo: ResourceSet & { spyDrones?: number } = { metal: 0, gas: 0, crystal: 0 };
  for (const unit of units) {
    if (unit.unitType === "cargo:metal") cargo.metal = unit.count;
    else if (unit.unitType === "cargo:gas") cargo.gas = unit.count;
    else if (unit.unitType === "cargo:crystal") cargo.crystal = unit.count;
    else if (unit.unitType === "cargo:spyDrones") cargo.spyDrones = unit.count;
  }
  return cargo;
}

function strategyFor(legs: readonly TravelLeg[]): TravelPlan["strategy"] {
  if (legs.every((leg) => leg.mode === "local")) return "local";
  if (legs.some((leg) => leg.mode === "cruise")) return "jump-then-cruise";
  return "alliance-jump";
}

function travelPlanFor(
  order: OrderRow,
  storedLegs: readonly (typeof fleetOrderLegs.$inferSelect)[]
): TravelPlan {
  if (storedLegs.length === 0) {
    throw new Error(`Fleet movement route legs missing for order ${order.id}`);
  }
  const legs: TravelLeg[] = storedLegs.map((leg) => ({
    mode: leg.mode as TravelLeg["mode"],
    fromSystemId: leg.fromSystemId,
    toSystemId: leg.toSystemId,
    viaPlanetId: leg.viaPlanetId,
    durationMs: leg.durationMs,
    startProgress: leg.startProgressPpm / 1_000_000,
    endProgress: leg.endProgressPpm / 1_000_000
  }));
  return {
    strategy: strategyFor(legs),
    legs,
    totalDurationMs: legs.reduce((total, leg) => total + leg.durationMs, 0)
  };
}

function dominantShipModel(ships: Readonly<Record<string, number>>): string | undefined {
  return Object.entries(ships)
    .filter(([, count]) => count > 0)
    .sort(([leftModel, leftCount], [rightModel, rightCount]) =>
      rightCount - leftCount || leftModel.localeCompare(rightModel)
    )[0]?.[0];
}

export async function listFleetMovements(
  database: Database,
  viewerId: string,
  serverNow: Date,
  options: ListFleetMovementsOptions = {}
): Promise<FleetMovementSnapshot> {
  return database.client.begin("isolation level repeatable read read only", async (client) => {
    const transactionClient = Object.assign(client, { options: database.client.options });
    const tx = drizzle(transactionClient as unknown as Database["client"]);
    const ownPlanetRows = await tx
      .select({ id: planets.id })
      .from(planets)
      .where(eq(planets.ownerId, viewerId));
    const ownPlanetIds = ownPlanetRows.map((planet) => planet.id);
    const visibility = ownPlanetIds.length > 0
      ? or(eq(fleetOrders.actorId, viewerId), inArray(fleetOrders.targetPlanetId, ownPlanetIds))
      : eq(fleetOrders.actorId, viewerId);
    const orderRows = await tx
      .select()
      .from(fleetOrders)
      .where(and(inArray(fleetOrders.status, ["scheduled", "resolving"]), visibility))
      .orderBy(asc(fleetOrders.dueAt), asc(fleetOrders.id));

    if (orderRows.length === 0) {
      return FleetMovementSnapshotSchema.parse({
        version: "fleet-movement-1",
        serverNow: serverNow.toISOString(),
        ownMovements: [],
        incoming: []
      });
    }

    const orderIds = orderRows.map((order) => order.id);
    const relatedPlanetIds = [...new Set(orderRows.flatMap((order) => [
      order.targetPlanetId,
      ...(order.originPlanetId ? [order.originPlanetId] : [])
    ]))];
    const attackerIds = [...new Set(orderRows
      .filter((order) => order.actorId !== viewerId)
      .map((order) => order.actorId))];
    const [
      legRows,
      unitRows,
      relatedPlanets,
      garrisonRows,
      scanningArrayRows,
      attackerRows,
      membershipRows,
      mothershipRows
    ] = await Promise.all([
        tx.select().from(fleetOrderLegs).where(inArray(fleetOrderLegs.orderId, orderIds)).orderBy(asc(fleetOrderLegs.orderId), asc(fleetOrderLegs.sequence)),
        tx.select().from(fleetOrderUnits).where(inArray(fleetOrderUnits.orderId, orderIds)),
        tx.select().from(planets).where(inArray(planets.id, relatedPlanetIds)),
        relatedPlanetIds.length > 0
          ? tx.select().from(planetGarrisons).where(inArray(planetGarrisons.planetId, relatedPlanetIds))
          : Promise.resolve([]),
        relatedPlanetIds.length > 0
          ? tx.select().from(planetStructures).where(and(
              inArray(planetStructures.planetId, relatedPlanetIds),
              eq(planetStructures.type, "scanningArray")
            ))
          : Promise.resolve([]),
        attackerIds.length > 0
          ? tx.select().from(players).where(inArray(players.id, attackerIds))
          : Promise.resolve([]),
        attackerIds.length > 0
          ? tx.select().from(allianceMembers).where(inArray(allianceMembers.playerId, attackerIds))
          : Promise.resolve([]),
        tx.select().from(motherships)
          .where(inArray(motherships.anchoragePlanetId, relatedPlanetIds))
      ]);
    const allianceIds = [...new Set(membershipRows.map((membership) => membership.allianceId))];
    const allianceRows = allianceIds.length > 0
      ? await tx.select().from(alliances).where(inArray(alliances.id, allianceIds))
      : [];
    const originSystemIds = [...new Set(relatedPlanets.map((planet) => planet.systemId))];
    const systemRows = originSystemIds.length > 0
      ? await tx.select().from(systems).where(inArray(systems.id, originSystemIds))
      : [];

    const legsByOrder = Map.groupBy(legRows, (leg) => leg.orderId);
    const unitsByOrder = Map.groupBy(unitRows, (unit) => unit.orderId);
    const planetById = new Map(relatedPlanets.map((planet) => [planet.id, planet]));
    const garrisonByPlanet = new Map(garrisonRows.map((garrison) => [garrison.planetId, garrison]));
    const scanLevelByPlanet = new Map<string, number>();
    for (const structure of scanningArrayRows) {
      scanLevelByPlanet.set(
        structure.planetId,
        Math.max(scanLevelByPlanet.get(structure.planetId) ?? 1, structure.level)
      );
    }
    const attackerById = new Map(attackerRows.map((player) => [player.id, player]));
    const membershipByPlayer = new Map(membershipRows.map((membership) => [membership.playerId, membership]));
    const allianceById = new Map(allianceRows.map((alliance) => [alliance.id, alliance]));
    const systemById = new Map(systemRows.map((system) => [system.id, system]));
    const protectionByPlanet = new Map(mothershipRows.flatMap((mothership) =>
      mothership.anchoragePlanetId
        ? [[mothership.anchoragePlanetId, activeProtectionFor(mothership, serverNow)] as const]
        : []
    ));

    const ownOrders = orderRows
      .filter((order) => order.actorId === viewerId)
    const ownOrderIds = ownOrders.map((order) => order.id);
    const parentOrderIdByReturnOrderId = new Map(ownOrders.flatMap((order) => {
      if (order.kind !== "return") return [];
      const match = /^(?:auto-return|shield-forced-return):(.+)$/.exec(order.idempotencyKey);
      return match?.[1] ? [[order.id, match[1]] as const] : [];
    }));
    const batchLookupOrderIds = [...new Set([
      ...ownOrderIds,
      ...parentOrderIdByReturnOrderId.values()
    ])];
    const normalizedBatchRows = batchLookupOrderIds.length === 0
      ? []
      : await tx.select({
          batchId: fleetDispatchBatchOrders.batchId,
          orderId: fleetDispatchBatchOrders.orderId
        }).from(fleetDispatchBatchOrders)
          .where(textArrayIncludes(fleetDispatchBatchOrders.orderId, batchLookupOrderIds));
    const batchByOrder = new Map(normalizedBatchRows.map((batch) => [batch.orderId, batch.batchId] as const));
    const missingBatchOrderIds = batchLookupOrderIds.filter((orderId) => !batchByOrder.has(orderId));
    if (options.legacyBatchFallback !== false && missingBatchOrderIds.length > 0) {
      const legacyBatches = await tx.select({
        id: fleetDispatchBatches.id,
        orderIds: fleetDispatchBatches.orderIds
      }).from(fleetDispatchBatches)
        .where(jsonbTextArrayOverlaps(fleetDispatchBatches.orderIds, missingBatchOrderIds))
        .orderBy(asc(fleetDispatchBatches.id));
      const missingOrderIdSet = new Set(missingBatchOrderIds);
      for (const batch of legacyBatches) {
        for (const orderId of batch.orderIds) {
          if (missingOrderIdSet.has(orderId) && !batchByOrder.has(orderId)) {
            batchByOrder.set(orderId, batch.id);
          }
        }
      }
    }
    const ownMovements = orderRows
      .filter((order) => order.actorId === viewerId)
      .map((order) => {
        const units = unitsByOrder.get(order.id) ?? [];
        return {
          orderId: order.id,
          batchId: (() => {
            const directBatchId = batchByOrder.get(order.id);
            if (directBatchId) return directBatchId;
            const parentOrderId = parentOrderIdByReturnOrderId.get(order.id);
            const parentBatchId = parentOrderId ? batchByOrder.get(parentOrderId) : undefined;
            return parentBatchId ? `return:${parentBatchId}:${order.targetPlanetId}` : undefined;
          })(),
          fleetId: order.fleetId,
          kind: order.kind,
          originPlanetId: order.originPlanetId,
          targetPlanetId: order.targetPlanetId,
          targetProtection: protectionByPlanet.get(order.targetPlanetId) ?? NO_ACTIVE_PROTECTION,
          submittedAt: order.submittedAt.toISOString(),
          dueAt: order.dueAt.toISOString(),
          ...(order.kind==='attack'?{combatAt:new Date(battleWindowAt(order.dueAt.getTime())).toISOString()}:{}),
          travelPlan: travelPlanFor(order, legsByOrder.get(order.id) ?? []),
          composition: compositionFor(units),
          cargo: cargoFor(units)
        };
      });

    const incoming = orderRows
      .filter((order) => order.actorId !== viewerId && order.kind === "attack" && ownPlanetIds.includes(order.targetPlanetId))
      .map((order) => {
        const composition = compositionFor(unitsByOrder.get(order.id) ?? []);
        const intelLevel = scanLevelByPlanet.get(order.targetPlanetId) ?? 1;
        const disclosure = incomingIntelRules.forScanLevel(intelLevel);
        const projected: Record<string, unknown> = {
          orderId: order.id,
          targetPlanetId: order.targetPlanetId,
          targetProtection: protectionByPlanet.get(order.targetPlanetId) ?? NO_ACTIVE_PROTECTION,
          dueAt: order.dueAt.toISOString(),
          combatAt:new Date(battleWindowAt(order.dueAt.getTime())).toISOString(),
          intelLevel
        };
        if (disclosure.scale) {
          const totalShips = Object.values(composition.ships).reduce((total, count) => total + count, 0);
          projected.scale = classifyIncomingScale(totalShips);
          const dominant = dominantShipModel(composition.ships);
          if (dominant) projected.dominantShipModel = dominant;
        }
        if (disclosure.coarse) {
          projected.coarseComposition = {
            ships: Object.fromEntries(Object.entries(composition.ships).map(([model, count]) => [model, coarseShipCount(count)])),
            troopsPresent: composition.troops > 0
          };
        }
        if (disclosure.exact) projected.exactComposition = composition;
        if (disclosure.attacker) {
          const attacker = attackerById.get(order.actorId);
          if (attacker) {
            const membership = membershipByPlayer.get(attacker.id);
            const alliance = membership ? allianceById.get(membership.allianceId) : undefined;
            projected.attacker = {
              playerId: attacker.id,
              commanderName: attacker.name,
              alliance: alliance
                ? { id: alliance.id, name: alliance.name, tag: alliance.tag, color: alliance.color }
                : null
            };
          }
        }
        const originScanLevel = order.originPlanetId
          ? scanLevelByPlanet.get(order.originPlanetId) ?? 1
          : undefined;
        const originAllowed = disclosure.origin
          && originScanLevel !== undefined
          && incomingIntelRules.canDiscloseOrigin({
            targetScanLevel: intelLevel,
            sourceScanLevel: originScanLevel,
            defenderSpyDrones: garrisonByPlanet.get(order.targetPlanetId)?.spyDrones ?? 0
          });
        if (originAllowed && order.originPlanetId) {
          const origin = planetById.get(order.originPlanetId);
          const system = origin ? systemById.get(origin.systemId) : undefined;
          if (origin && system) {
            projected.origin = {
              planetId: origin.id,
              planetName: origin.name,
              systemId: system.id,
              systemName: system.name
            };
          }
        }
        return projected;
      });

    return FleetMovementSnapshotSchema.parse({
      version: "fleet-movement-1",
      serverNow: serverNow.toISOString(),
      ownMovements,
      incoming
    });
  });
}
