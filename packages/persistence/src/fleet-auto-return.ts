import { randomUUID } from "node:crypto";
import { activeShieldPlanetIds } from "./dispatch-shield.js";
import { mothershipRules } from "@gofa/content/mothership-rules";
import { travelRules } from "@gofa/content/travel-rules";
import { FleetOrderSchema, TravelPlanSchema, type FleetOrder } from "@gofa/contracts";
import { resolveForcedReturnDestination } from "@gofa/domain";
import { buildCommanderReturnTravelPlan } from "./commander-travel.js";
import { asc, eq, inArray, sql } from "drizzle-orm";
import { FleetCommandError } from "./fleet-command-error.js";
import { appendGameEvent, createGameEventId, toGameEventEnvelope } from "./game-events.js";
import { createTimeOrderedId } from "./time-ordered-id.js";
import type { DatabaseTransaction } from "./fleet-travel.js";
import {
  dueJobs,
  fleetOrderLegs,
  fleetOrders,
  fleetOrderUnits,
  fleetShips,
  fleets,
  outboxEvents,
  planets,
  processedCommands,
  systems
} from "./schema.js";

function persistedLegs(orderId: string, plan: FleetOrder["travelPlan"]) {
  return plan.legs.map((leg, sequence) => ({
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
}

function chunks<T>(items: readonly T[], size: number): T[][] {
  const result: T[][] = [];
  for (let offset = 0; offset < items.length; offset += size) {
    result.push(items.slice(offset, offset + size));
  }
  return result;
}

export async function scheduleAutomaticFleetReturn(
  tx: DatabaseTransaction,
  input: {
    outboundOrderId: string;
    now: Date;
    nearestOwnedPlanet?: boolean;
    worldSnapshot?: {
      planets: readonly (typeof planets.$inferSelect)[];
      systems: readonly (typeof systems.$inferSelect)[];
      shieldedPlanetIds: ReadonlySet<string>;
    };
    lockedOutboundOrder?: typeof fleetOrders.$inferSelect;
    lockedFleet?: typeof fleets.$inferSelect;
    travelSpeedMultiplierPpm?: number;
    preferredReturnPlanetId?: string;
  }
): Promise<{ order: FleetOrder; replayed: boolean }> {
  const idempotencyKey = `auto-return:${input.outboundOrderId}`;
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${idempotencyKey}, 0))`);

  const [processed] = await tx
    .select()
    .from(processedCommands)
    .where(eq(processedCommands.idempotencyKey, idempotencyKey));
  if (processed) {
    if (processed.responseVersion !== "fleet-auto-return-1") {
      throw new FleetCommandError(409, "IDEMPOTENCY_CONFLICT", "Idempotency key is already in use");
    }
    return { order: FleetOrderSchema.parse(processed.response), replayed: true };
  }

  const [outbound] = input.lockedOutboundOrder
    ? [input.lockedOutboundOrder]
    : await tx
        .select()
        .from(fleetOrders)
        .where(eq(fleetOrders.id, input.outboundOrderId))
        .for("update");
  if (!outbound) throw new Error(`Fleet order not found: ${input.outboundOrderId}`);
  if (outbound.id !== input.outboundOrderId) {
    throw new Error(`Preloaded fleet order does not match ${input.outboundOrderId}`);
  }

  const [fleet] = input.lockedFleet
    ? [input.lockedFleet]
    : await tx
        .select()
        .from(fleets)
        .where(eq(fleets.id, outbound.fleetId))
        .for("update");
  if (!fleet || fleet.systemId === null) {
    throw new Error(`Fleet location is unavailable for order ${outbound.id}`);
  }
  if (fleet.id !== outbound.fleetId) {
    throw new Error(`Preloaded fleet does not match order ${outbound.id}`);
  }

  const [planetRows, systemRows] = input.worldSnapshot
    ? [input.worldSnapshot.planets, input.worldSnapshot.systems]
    : await Promise.all([
        tx.select().from(planets).orderBy(asc(planets.systemId), asc(planets.id)),
        tx.select().from(systems).orderBy(asc(systems.id))
      ]);
  const currentSystem = systemRows.find((system) => system.id === fleet.systemId);
  if (!currentSystem) throw new Error(`Fleet system not found: ${fleet.systemId}`);
  const shielded = input.worldSnapshot?.shieldedPlanetIds
    ?? await activeShieldPlanetIds(tx,input.now);
  const hasOpenOwnedPlanet=planetRows.some(p=>p.ownerId===outbound.actorId&&!shielded.has(p.id));
  const preferredReturnPlanet = !input.nearestOwnedPlanet && input.preferredReturnPlanetId
    ? planetRows.find((planet) => planet.id === input.preferredReturnPlanetId)
    : undefined;
  const destination = preferredReturnPlanet
    ? { kind: "return" as const, destinationPlanetId: preferredReturnPlanet.id }
    : resolveForcedReturnDestination({
        ownerId: outbound.actorId,
        originPlanetId: input.nearestOwnedPlanet ? null : outbound.originPlanetId,
        currentPosition: { x: currentSystem.x, y: currentSystem.y },
        planets: planetRows.map((planet) => {
          const system = systemRows.find((candidate) => candidate.id === planet.systemId)!;
          return { id: planet.id, ownerId: planet.ownerId, x: system.x, y: system.y, isEligible: !hasOpenOwnedPlanet || !shielded.has(planet.id) };
        })
      });
  const softDestroyed = destination.kind === "soft_destroy";
  const returnTargetPlanetId = destination.kind === "return"
    ? destination.destinationPlanetId
    : outbound.originPlanetId ?? outbound.targetPlanetId;
  const travelPlan = softDestroyed
    ? TravelPlanSchema.parse({
        strategy: "local",
        legs: [{
          mode: "local",
          fromSystemId: currentSystem.id,
          toSystemId: currentSystem.id,
          viaPlanetId: null,
          durationMs: 0,
          startProgress: 0,
          endProgress: 0
        }],
        totalDurationMs: 0
      })
    : await buildCommanderReturnTravelPlan(tx, outbound.actorId, {
        currentPosition: { systemId: currentSystem.id, x: currentSystem.x, y: currentSystem.y },
        targetPlanetId: returnTargetPlanetId,
        systems: systemRows,
        planets: planetRows.map((planet) => ({ id: planet.id, systemId: planet.systemId })),
        travelRules,
        returnSpeedMultiplier: mothershipRules.forcedReturnSpeedMultiplier
      }, input.travelSpeedMultiplierPpm);
  const orderId = createTimeOrderedId();
  const dueAt = new Date(input.now.getTime() + travelPlan.totalDurationMs);
  const order = FleetOrderSchema.parse({
    id: orderId,
    fleetId: fleet.id,
    actorId: outbound.actorId,
    kind: "return",
    originPlanetId: outbound.targetPlanetId,
    targetPlanetId: returnTargetPlanetId,
    submittedAt: input.now.toISOString(),
    dueAt: dueAt.toISOString(),
    status: softDestroyed ? "failed" : "scheduled",
    travelPlan,
    idempotencyKey
  });

  await tx.insert(fleetOrders).values({
    id: order.id,
    fleetId: order.fleetId,
    actorId: order.actorId,
    kind: order.kind,
    originPlanetId: order.originPlanetId,
    targetPlanetId: order.targetPlanetId,
    submittedAt: input.now,
    dueAt,
    status: order.status,
    idempotencyKey,
    battleRuleVersion: outbound.battleRuleVersion,
    travelRuleVersion: outbound.travelRuleVersion,
    seed: randomUUID()
  });
  await tx.insert(fleetOrderLegs).values(persistedLegs(orderId, travelPlan));
  if (fleet.cargoMetal + fleet.cargoGas + fleet.cargoCrystal + fleet.cargoSpyDrones > 0) {
    const returnCargoRows = Object.entries({metal: fleet.cargoMetal, gas: fleet.cargoGas,
      crystal: fleet.cargoCrystal, spyDrones: fleet.cargoSpyDrones})
      .filter(([, count]) => count > 0).map(([key, count]) => ({unitType: `cargo:${key}`, count}));
    if (returnCargoRows.length > 0) {
      await tx.insert(fleetOrderUnits).values(returnCargoRows.map((unit) => ({
        orderId,
        unitType: unit.unitType,
        count: unit.count
      })));
    }
  }
  await tx.insert(dueJobs).values({
    id: createTimeOrderedId(),
    kind: "return",
    entityId: order.id,
    dueAt,
    status: softDestroyed ? "resolved" : "scheduled"
  });
  await tx.update(fleets).set(softDestroyed
    ? {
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
      }
    : {
        status: "traveling",
        stationedPlanetId: null,
        currentTargetId: order.targetPlanetId,
        dueAt
      }).where(eq(fleets.id, fleet.id));
  if (softDestroyed) {
    await tx.delete(fleetShips).where(eq(fleetShips.fleetId, fleet.id));
  }
  await appendGameEvent(tx, toGameEventEnvelope({
    id: createGameEventId(),
    type: "fleet.changed",
    entityId: fleet.id,
    eventVersion: "fleet-changed-1",
    payload: { fleetId: fleet.id }
  }));
  await tx.insert(processedCommands).values({
    idempotencyKey,
    actorId: outbound.actorId,
    responseVersion: "fleet-auto-return-1",
    response: order
  });
  return { order, replayed: false };
}

export type AutomaticFleetReturnBatchItem = {
  outboundOrder: typeof fleetOrders.$inferSelect;
  fleet: typeof fleets.$inferSelect;
  travelSpeedMultiplierPpm: number;
  nearestOwnedPlanet?: boolean;
  preferredReturnPlanetId?: string;
};

/**
 * Terminal battles can settle hundreds of carriers at once. Scheduling every
 * return through the single-order command path turns that into thousands of
 * serial database round trips while the battle transaction holds its locks.
 * This variant preserves one idempotency receipt per outbound order but
 * computes the routes in memory and persists all return rows in bounded sets.
 */
export async function scheduleAutomaticFleetReturnsBatch(
  tx: DatabaseTransaction,
  input: {
    items: readonly AutomaticFleetReturnBatchItem[];
    now: Date;
    worldSnapshot: {
      planets: readonly (typeof planets.$inferSelect)[];
      systems: readonly (typeof systems.$inferSelect)[];
      shieldedPlanetIds: ReadonlySet<string>;
    };
  }
): Promise<Array<{ outboundOrderId: string; order: FleetOrder; replayed: boolean }>> {
  if (input.items.length === 0) return [];
  const orderedItems = [...input.items].sort((left, right) =>
    left.outboundOrder.id.localeCompare(right.outboundOrder.id)
  );
  const outboundIds = orderedItems.map((item) => item.outboundOrder.id);
  if (new Set(outboundIds).size !== outboundIds.length) {
    throw new Error("Automatic return batch contains duplicate outbound orders");
  }
  for (const item of orderedItems) {
    if (item.fleet.id !== item.outboundOrder.fleetId || item.fleet.systemId === null) {
      throw new Error(`Fleet location is unavailable for order ${item.outboundOrder.id}`);
    }
  }

  const idempotencyKeys = outboundIds.map((id) => `auto-return:${id}`);
  const idempotencyKeyValues = idempotencyKeys.map((key) => sql`${key}`);
  await tx.execute(sql`
    select pg_advisory_xact_lock(hashtextextended(key, 0))
    from unnest(array[${sql.join(idempotencyKeyValues, sql`, `)}]::text[]) as keys(key)
    order by key
  `);
  const existingReceipts = await tx.select().from(processedCommands)
    .where(inArray(processedCommands.idempotencyKey, idempotencyKeys));
  const existingByKey = new Map(existingReceipts.map((receipt) => [receipt.idempotencyKey, receipt]));
  const results: Array<{ outboundOrderId: string; order: FleetOrder; replayed: boolean }> = [];
  const pending: Array<{
    item: AutomaticFleetReturnBatchItem;
    order: FleetOrder;
    dueAt: Date;
    softDestroyed: boolean;
  }> = [];

  const systemById = new Map(input.worldSnapshot.systems.map((system) => [system.id, system]));
  const planetById = new Map(input.worldSnapshot.planets.map((planet) => [planet.id, planet]));
  const travelPlanPlanets = input.worldSnapshot.planets.map((planet) => ({
    id: planet.id,
    systemId: planet.systemId
  }));
  const travelPlanByRoute = new Map<string, FleetOrder["travelPlan"]>();
  type RoutePlanet = {
    id: string;
    ownerId: string | null;
    x: number;
    y: number;
    isEligible: boolean;
  };
  const routePlanetsByOwner = new Map<string, {
    planets: RoutePlanet[];
    byId: Map<string, RoutePlanet>;
  }>();
  const destinationByRoute = new Map<string,
    { kind: "return"; destinationPlanetId: string } | { kind: "soft_destroy" }>();
  for (const item of orderedItems) {
    const idempotencyKey = `auto-return:${item.outboundOrder.id}`;
    const existing = existingByKey.get(idempotencyKey);
    if (existing) {
      if (existing.responseVersion !== "fleet-auto-return-1") {
        throw new FleetCommandError(409, "IDEMPOTENCY_CONFLICT", "Idempotency key is already in use");
      }
      results.push({
        outboundOrderId: item.outboundOrder.id,
        order: FleetOrderSchema.parse(existing.response),
        replayed: true
      });
      continue;
    }

    const outbound = item.outboundOrder;
    const fleet = item.fleet;
    const currentSystem = systemById.get(fleet.systemId!);
    if (!currentSystem) throw new Error(`Fleet system not found: ${fleet.systemId}`);
    let routeWorld = routePlanetsByOwner.get(outbound.actorId);
    if (!routeWorld) {
      const hasOpenOwnedPlanet = input.worldSnapshot.planets.some((planet) =>
        planet.ownerId === outbound.actorId && !input.worldSnapshot.shieldedPlanetIds.has(planet.id)
      );
      const routePlanets = input.worldSnapshot.planets.map((planet) => {
        const system = systemById.get(planet.systemId);
        if (!system) throw new Error(`Planet system not found: ${planet.systemId}`);
        return {
          id: planet.id,
          ownerId: planet.ownerId,
          x: system.x,
          y: system.y,
          isEligible: !hasOpenOwnedPlanet || !input.worldSnapshot.shieldedPlanetIds.has(planet.id)
        };
      });
      routeWorld = {
        planets: routePlanets,
        byId: new Map(routePlanets.map((planet) => [planet.id, planet]))
      };
      routePlanetsByOwner.set(outbound.actorId, routeWorld);
    }
    const preferredReturnPlanet = !item.nearestOwnedPlanet && item.preferredReturnPlanetId
      ? planetById.get(item.preferredReturnPlanetId)
      : undefined;
    const originPlanet = !item.nearestOwnedPlanet && outbound.originPlanetId
      ? routeWorld.byId.get(outbound.originPlanetId)
      : undefined;
    const reusableOriginPlanet = originPlanet?.ownerId === outbound.actorId && originPlanet.isEligible
      ? originPlanet
      : undefined;
    const destinationKey = [
      outbound.actorId,
      currentSystem.id,
      preferredReturnPlanet
        ? `preferred:${preferredReturnPlanet.id}`
        : reusableOriginPlanet
          ? `origin:${reusableOriginPlanet.id}`
          : "nearest"
    ].join("\u0000");
    let destination = destinationByRoute.get(destinationKey);
    if (!destination) {
      destination = preferredReturnPlanet
        ? { kind: "return" as const, destinationPlanetId: preferredReturnPlanet.id }
        : reusableOriginPlanet
          ? { kind: "return" as const, destinationPlanetId: reusableOriginPlanet.id }
          : resolveForcedReturnDestination({
            ownerId: outbound.actorId,
            originPlanetId: null,
            currentPosition: { x: currentSystem.x, y: currentSystem.y },
            planets: routeWorld.planets
          });
      destinationByRoute.set(destinationKey, destination);
    }
    const softDestroyed = destination.kind === "soft_destroy";
    const returnTargetPlanetId = destination.kind === "return"
      ? destination.destinationPlanetId
      : outbound.originPlanetId ?? outbound.targetPlanetId;
    let travelPlan: FleetOrder["travelPlan"];
    if (softDestroyed) {
      travelPlan = TravelPlanSchema.parse({
          strategy: "local",
          legs: [{
            mode: "local",
            fromSystemId: currentSystem.id,
            toSystemId: currentSystem.id,
            viaPlanetId: null,
            durationMs: 0,
            startProgress: 0,
            endProgress: 0
          }],
          totalDurationMs: 0
        });
    } else {
      const routeKey = [
        outbound.actorId,
        currentSystem.id,
        returnTargetPlanetId,
        item.travelSpeedMultiplierPpm
      ].join("\u0000");
      const cachedTravelPlan = travelPlanByRoute.get(routeKey);
      travelPlan = cachedTravelPlan ?? await buildCommanderReturnTravelPlan(tx, outbound.actorId, {
          currentPosition: { systemId: currentSystem.id, x: currentSystem.x, y: currentSystem.y },
          targetPlanetId: returnTargetPlanetId,
          systems: input.worldSnapshot.systems,
          planets: travelPlanPlanets,
          travelRules,
          returnSpeedMultiplier: mothershipRules.forcedReturnSpeedMultiplier
        }, item.travelSpeedMultiplierPpm);
      if (!cachedTravelPlan) travelPlanByRoute.set(routeKey, travelPlan);
    }
    const orderId = createTimeOrderedId();
    const dueAt = new Date(input.now.getTime() + travelPlan.totalDurationMs);
    const order = FleetOrderSchema.parse({
      id: orderId,
      fleetId: fleet.id,
      actorId: outbound.actorId,
      kind: "return",
      originPlanetId: outbound.targetPlanetId,
      targetPlanetId: returnTargetPlanetId,
      submittedAt: input.now.toISOString(),
      dueAt: dueAt.toISOString(),
      status: softDestroyed ? "failed" : "scheduled",
      travelPlan,
      idempotencyKey
    });
    pending.push({ item, order, dueAt, softDestroyed });
    results.push({ outboundOrderId: outbound.id, order, replayed: false });
  }

  if (pending.length === 0) return results;
  const orderRows = pending.map(({ item, order, dueAt }) => ({
    id: order.id,
    fleetId: order.fleetId,
    actorId: order.actorId,
    kind: order.kind,
    originPlanetId: order.originPlanetId,
    targetPlanetId: order.targetPlanetId,
    submittedAt: input.now,
    dueAt,
    status: order.status,
    idempotencyKey: order.idempotencyKey,
    battleRuleVersion: item.outboundOrder.battleRuleVersion,
    travelRuleVersion: item.outboundOrder.travelRuleVersion,
    seed: randomUUID()
  }));
  for (const rows of chunks(orderRows, 1_000)) await tx.insert(fleetOrders).values(rows);
  const legRows = pending.flatMap(({ order }) => persistedLegs(order.id, order.travelPlan));
  for (const rows of chunks(legRows, 1_000)) await tx.insert(fleetOrderLegs).values(rows);
  const cargoRows = pending.flatMap(({ item, order }) => Object.entries({
    metal: item.fleet.cargoMetal,
    gas: item.fleet.cargoGas,
    crystal: item.fleet.cargoCrystal,
    spyDrones: item.fleet.cargoSpyDrones
  }).filter(([, count]) => count > 0).map(([key, count]) => ({
    orderId: order.id,
    unitType: `cargo:${key}`,
    count
  })));
  for (const rows of chunks(cargoRows, 1_000)) await tx.insert(fleetOrderUnits).values(rows);
  const dueJobRows = pending.map(({ order, dueAt, softDestroyed }) => ({
    id: createTimeOrderedId(),
    kind: "return",
    entityId: order.id,
    dueAt,
    status: softDestroyed ? "resolved" : "scheduled"
  }));
  for (const rows of chunks(dueJobRows, 1_000)) await tx.insert(dueJobs).values(rows);

  for (const fleetUpdateBatch of chunks(pending, 1_000)) {
    const fleetUpdates = fleetUpdateBatch.map(({ item, order, dueAt, softDestroyed }) => sql`(
      ${item.fleet.id}::text,
      ${softDestroyed ? "destroyed" : "traveling"}::text,
      ${softDestroyed ? null : item.fleet.systemId}::text,
      ${softDestroyed ? null : order.targetPlanetId}::text,
      ${softDestroyed ? null : dueAt.toISOString()}::timestamptz,
      ${softDestroyed}::boolean
    )`);
    await tx.execute(sql`
      update fleets as fleet set
        status = pending.status,
        system_id = pending.system_id,
        stationed_planet_id = null,
        current_target_id = pending.current_target_id,
        due_at = pending.due_at,
        troops = case when pending.soft_destroyed then 0 else fleet.troops end,
        cargo_metal = case when pending.soft_destroyed then 0 else fleet.cargo_metal end,
        cargo_gas = case when pending.soft_destroyed then 0 else fleet.cargo_gas end,
        cargo_crystal = case when pending.soft_destroyed then 0 else fleet.cargo_crystal end,
        cargo_spy_drones = case when pending.soft_destroyed then 0 else fleet.cargo_spy_drones end,
        harbor_owner_id = case when pending.soft_destroyed then null else fleet.harbor_owner_id end,
        harbor_berth_cost = case when pending.soft_destroyed then null else fleet.harbor_berth_cost end,
        harbor_rule_version = case when pending.soft_destroyed then null else fleet.harbor_rule_version end
      from (values ${sql.join(fleetUpdates, sql`, `)})
        as pending(id, status, system_id, current_target_id, due_at, soft_destroyed)
      where fleet.id = pending.id
    `);
  }
  const destroyedFleetIds = pending.filter((item) => item.softDestroyed).map((item) => item.item.fleet.id);
  if (destroyedFleetIds.length > 0) {
    await tx.delete(fleetShips).where(inArray(fleetShips.fleetId, destroyedFleetIds));
  }
  const eventRows = pending.map(({ item }) => {
    const id = createGameEventId();
    return {
      id,
      type: "fleet.changed",
      entityId: item.fleet.id,
      eventVersion: "fleet-changed-1",
      phase: "completed",
      requestId: id,
      ruleVersion: "fleet-changed-1",
      payload: { fleetId: item.fleet.id },
      createdAt: input.now
    };
  });
  for (const rows of chunks(eventRows, 1_000)) await tx.insert(outboxEvents).values(rows);
  const receiptRows = pending.map(({ item, order }) => ({
    idempotencyKey: order.idempotencyKey,
    actorId: item.outboundOrder.actorId,
    responseVersion: "fleet-auto-return-1",
    response: order
  }));
  for (const rows of chunks(receiptRows, 1_000)) await tx.insert(processedCommands).values(rows);
  return results;
}
