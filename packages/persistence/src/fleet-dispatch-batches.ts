import { createHash, randomUUID } from "node:crypto";
import {lockAllianceGovernanceShared} from './alliance-lock.js';
import {
  FleetDispatchBatchRequestSchema,
  FleetDispatchBatchSchema,
  FleetOrderSchema,
  TravelPlanSchema,
  type FleetDispatchBatch,
  type FleetOrder,
  type FleetOrderRequest,
  type TravelPlan
} from "@gofa/contracts";
import { travelPlanAtSpeed } from "@gofa/domain";
import { calculatePlanetStructureModifiers } from "@gofa/domain";
import { and, asc, eq, sql } from "drizzle-orm";
import type { Database } from "./db.js";
import { readCommanderTravelSpeedMultiplier } from "./commander-travel.js";
import { activeShieldPlanetIds } from "./dispatch-shield.js";
import { FleetCommandError } from "./fleet-command-error.js";
import { assertAttackWindowOpen } from "./battle-windows.js";
import {
  createFleetOrderInTransaction,
  createFleetOrderBatchState,
  persistFleetOrderBatchState,
  persistFleetOrderBatchMutations,
  type FleetOrderBatchMutation
} from "./fleet-orders.js";
import {
  fleetDispatchBatches,
  fleetDispatchBatchOrders,
  allianceMembers,
  allianceRelations,
  battleEngagements,
  fleetShips,
  fleets,
  planetEconomies,
  planetGarrisons,
  planetGarrisonShips,
  planetStructures,
  planets,
  players,
  processedCommands,
  systems
} from "./schema.js";
import {
  lockFleetCommands,
  alliancePlayerIds,
  planFleetTravelInTransaction,
  type TargetRelation,
  type DatabaseTransaction
} from "./fleet-travel.js";
import { isRecoveryProtectedTarget, lockMothershipsForHostileCommand } from "./mothership-recovery.js";
import { cargoTonnageMultiplierPpm } from "./fleet-snapshots.js";
import { jsonbTextArrayOverlaps, textArrayIncludes, textArrayParameter } from "./postgres-bulk.js";

export type BatchInput = {
  actorId: string;
  orders: readonly FleetOrderRequest[];
  syncMode: "slowest" | "independent";
  idempotencyKey: string;
  submittedAt: Date;
  validateLockedTarget?: (target: typeof planets.$inferSelect) => Promise<boolean | void>;
  onTiming?: (timing: { fleetCount: number; transactionWorkMs: number; stagesMs: Record<string, number> }) => void;
};

export type BatchResult = {
  batch: FleetDispatchBatch;
  orders: FleetOrder[];
  replayed: boolean;
};

type BatchDispatchAuthorization = {
  relayPlanetIds: string[];
  target: typeof planets.$inferSelect;
  origin: typeof planets.$inferSelect | null;
  targetRelation: TargetRelation;
};

function fingerprint(input: Pick<BatchInput, "orders" | "syncMode" | "idempotencyKey">): string {
  return createHash("sha256").update(JSON.stringify([
    "fleet-dispatch-batch-1",
    input.syncMode,
    input.idempotencyKey,
    input.orders
  ])).digest("hex");
}

function failInvalid(message = "Invalid fleet dispatch batch"): never {
  throw new FleetCommandError(400, "BATCH_INVALID", message);
}

function relationForOwner(
  actorId: string,
  ownerId: string | null,
  allianceByPlayerId: ReadonlyMap<string, string>,
  relationByAllianceId: ReadonlyMap<string, string>
): TargetRelation {
  if (ownerId === actorId) return "own";
  const actorAllianceId = allianceByPlayerId.get(actorId);
  const ownerAllianceId = ownerId ? allianceByPlayerId.get(ownerId) : undefined;
  if (actorAllianceId && actorAllianceId === ownerAllianceId) return "alliance-member";
  if (!ownerId) return "other";
  if (actorAllianceId && ownerAllianceId) {
    const relation = relationByAllianceId.get(ownerAllianceId);
    if (relation === "friendly") return "friendly";
    if (relation === "neutral") return "neutral";
    if (relation === "hostile") return "other";
  }
  return "neutral";
}

export function synchronizedPlan(plan: TravelPlan, speedPercent: number, targetDurationMs: number): TravelPlan {
  const scaled = travelPlanAtSpeed(plan, speedPercent);
  const legs = scaled.legs.map(leg=>({...leg}));
  let remainder=targetDurationMs-scaled.totalDurationMs;
  // Per-leg second rounding can exceed a short final leg. Distribute the
  // correction backwards without removing any leg's minimum travel time.
  for(let index=legs.length-1;index>=0&&remainder!==0;index--){
    const leg=legs[index]!;
    const adjustment=remainder>0?remainder:-Math.min(-remainder,leg.durationMs-1000);
    leg.durationMs+=adjustment;
    remainder-=adjustment;
  }
  if (remainder!==0) {
    throw new FleetCommandError(409, "BATCH_SPEED_BELOW_MINIMUM", "Fleet group cannot synchronize at the minimum speed");
  }
  return TravelPlanSchema.parse({
    ...scaled,
    legs,
    totalDurationMs: targetDurationMs,
    speedPercent
  });
}

async function replayBatch(
  processed: typeof processedCommands.$inferSelect,
  requestFingerprint: string,
  actorId: string
): Promise<BatchResult> {
  if (processed.actorId !== actorId || processed.responseVersion !== "fleet-dispatch-batch-1") {
    throw new FleetCommandError(409, "IDEMPOTENCY_CONFLICT", "Idempotency key is already in use");
  }
  const response = (processed.response && typeof processed.response === "object"
    ? processed.response
    : {}) as {
    requestFingerprint?: unknown;
    batch?: unknown;
    orders?: unknown;
  };
  const batch = FleetDispatchBatchSchema.safeParse(response.requestFingerprint === requestFingerprint ? response.batch : undefined);
  const orders = FleetOrderSchema.array().safeParse(response.requestFingerprint === requestFingerprint ? response.orders : undefined);
  if (!batch.success || !orders.success) {
    throw new FleetCommandError(409, "IDEMPOTENCY_CONFLICT", "Idempotency key is already in use");
  }
  return { batch: batch.data, orders: orders.data, replayed: true };
}

async function createInTransaction(tx: DatabaseTransaction, input: BatchInput): Promise<BatchResult> {
  if (!input.onTiming) return createInTransactionBody(tx, input, () => {});
  const started = performance.now();
  let previous = started;
  const stagesMs: Record<string, number> = {};
  const mark = (stage: string) => {
    const now = performance.now();
    stagesMs[stage] = Math.round((now - previous) * 100) / 100;
    previous = now;
  };
  try {
    return await createInTransactionBody(tx, input, mark);
  } finally {
    mark("remaining");
    // Diagnostics must not change whether the game transaction commits.
    try {
      input.onTiming({ fleetCount: input.orders.length,
        transactionWorkMs: Math.round((performance.now() - started) * 100) / 100, stagesMs });
    } catch {}
  }
}

async function createInTransactionBody(
  tx: DatabaseTransaction, input: BatchInput, mark: (stage: string) => void
): Promise<BatchResult> {
  await lockAllianceGovernanceShared(tx);
  const parsed = FleetDispatchBatchRequestSchema.safeParse({
    orders: input.orders,
    syncMode: input.syncMode,
    idempotencyKey: input.idempotencyKey
  });
  if (!parsed.success) failInvalid();
  const requestFingerprint = fingerprint(input);
  const orders = [...parsed.data.orders];
  // Match the single-order lock hierarchy before touching any route planet:
  // child command receipt -> fleet advisory -> mothership -> fleet row -> planet.
  // Pre-locking every member prevents a batch from holding one origin planet
  // while it waits for a fleet that a worker already holds.
  const childIdempotencyKeys = [...new Set(orders.map((order) => order.idempotencyKey))].sort();
  if (childIdempotencyKeys.length !== orders.length) {
    throw new FleetCommandError(409, "IDEMPOTENCY_CONFLICT", "Batch member idempotency keys must be unique");
  }
  if (childIdempotencyKeys.includes(input.idempotencyKey)) {
    throw new FleetCommandError(409, "IDEMPOTENCY_CONFLICT", "Batch and member idempotency keys must be unique");
  }
  const commandIdempotencyKeys=[input.idempotencyKey,...childIdempotencyKeys].sort();
  await tx.execute(sql`
    select pg_advisory_xact_lock(hashtextextended(idempotency_key, 0))
    from unnest(${textArrayParameter(commandIdempotencyKeys)}::text[])
      as command_locks(idempotency_key)
    order by idempotency_key
  `);
  const [processed] = await tx.select().from(processedCommands)
    .where(eq(processedCommands.idempotencyKey, input.idempotencyKey));
  if (processed) return replayBatch(processed, requestFingerprint, input.actorId);
  const existingChildCommands = await tx.select({ idempotencyKey: processedCommands.idempotencyKey })
    .from(processedCommands)
    .where(textArrayIncludes(processedCommands.idempotencyKey, childIdempotencyKeys));
  if (existingChildCommands.length > 0) {
    throw new FleetCommandError(409, "IDEMPOTENCY_CONFLICT", "Batch member idempotency key is already in use");
  }
  mark("receiptChecks");
  const fleetIds = [...new Set(orders.map((order) => order.fleetId))].sort();
  await lockFleetCommands(tx, fleetIds);
  const hostileMotherships = orders[0]?.kind === "attack"
    ? await lockMothershipsForHostileCommand(tx, {
      actorId: input.actorId,
      targetPlanetId: orders[0].targetPlanetId
    })
    : null;
  const lockedFleetRows = await tx.select().from(fleets)
    .where(textArrayIncludes(fleets.id, fleetIds))
    .orderBy(asc(fleets.id))
    .for("update");
  const activeDefenseRows = await tx.select({ defenderFleetIds: battleEngagements.defenderFleetIds })
    .from(battleEngagements)
    .where(and(
      eq(battleEngagements.status, "active"),
      jsonbTextArrayOverlaps(battleEngagements.defenderFleetIds, fleetIds)
    ));
  const activeDefenseFleetIds = new Set(activeDefenseRows.flatMap((row) => row.defenderFleetIds));
  const originIds = [...new Set(orders
    .map((order) => order.originPlanetId)
    .filter((id): id is string => id !== null))].sort();
  const authorizationPlanetIds = [...new Set([orders[0]!.targetPlanetId, ...originIds])];
  const lockedAuthorizationPlanets = await tx.select().from(planets)
    .where(textArrayIncludes(planets.id, authorizationPlanetIds))
    .orderBy(asc(planets.systemId), asc(planets.id))
    .for("no key update");
  const lockedAuthorizationPlanetById = new Map(
    lockedAuthorizationPlanets.map((planet) => [planet.id, planet])
  );
  const target = lockedAuthorizationPlanetById.get(orders[0]!.targetPlanetId);
  if (!target) throw new FleetCommandError(404, "TARGET_NOT_FOUND", "Target not found");
  if(await input.validateLockedTarget?.(target)===false){
    throw new FleetCommandError(409,"BATCH_TARGET_REJECTED","Dispatch target changed before orders were created");
  }
  let lockedOriginEconomies:(typeof planetEconomies.$inferSelect)[]=[];
  if (originIds.length > 0) {
    lockedOriginEconomies=await tx.select().from(planetEconomies)
      .where(textArrayIncludes(planetEconomies.planetId, originIds)).orderBy(asc(planetEconomies.planetId)).for("update");
  }
  const loadoutStateVersionByPlanetId=new Map(lockedOriginEconomies.map(economy=>[
    economy.planetId,economy.stateVersion
  ]));

  // Travel planning is read-only. Loading the world once avoids issuing a
  // full systems/planets query for every member of a large batch and keeps
  // the transaction short enough that normal worker arrivals do not deadlock
  // with it.
  const worldSystems = await tx.select({
    id: systems.id,
    x: systems.x,
    y: systems.y,
    mapRegion: systems.mapRegion
  })
    .from(systems).orderBy(asc(systems.id));
  const worldPlanets = await tx.select({ id: planets.id, systemId: planets.systemId, ownerId: planets.ownerId }).from(planets)
    .orderBy(asc(planets.systemId), asc(planets.id));
  const world = { systems: worldSystems, planets: worldPlanets };
  const targetMapRegion = worldSystems.find((system) => system.id === target.systemId)?.mapRegion;
  if (!targetMapRegion) throw new FleetCommandError(404, "TARGET_NOT_FOUND", "Target system not found");
  const fleetById = new Map(lockedFleetRows.map((fleet) => [fleet.id, fleet]));
  const originPlanetIds = [...new Set(lockedFleetRows.flatMap((fleet) => fleet.stationedPlanetId ? [fleet.stationedPlanetId] : []))];
  const relayOwnerIds = await alliancePlayerIds(tx, input.actorId);
  const authorizationPlayerIds = [...new Set([
    ...relayOwnerIds,
    ...lockedAuthorizationPlanets.flatMap((planet) => planet.ownerId ? [planet.ownerId] : [])
  ])].sort();
  await tx.select({ id: players.id }).from(players)
    .where(textArrayIncludes(players.id, authorizationPlayerIds))
    .orderBy(asc(players.id))
    .for("key share");
  const lockedMemberships = await tx.select().from(allianceMembers)
    .where(textArrayIncludes(allianceMembers.playerId, authorizationPlayerIds))
    .orderBy(asc(allianceMembers.playerId))
    // Membership is read-only here; keep authorization stable without making
    // every allied player's dispatch wait for the same exclusive row locks.
    .for("share");
  const allianceByPlayerId = new Map(
    lockedMemberships.map((membership) => [membership.playerId, membership.allianceId])
  );
  const actorAllianceId = allianceByPlayerId.get(input.actorId);
  const ownerAllianceIds = [...new Set(lockedAuthorizationPlanets.flatMap((planet) => {
    const allianceId = planet.ownerId ? allianceByPlayerId.get(planet.ownerId) : undefined;
    return allianceId && allianceId !== actorAllianceId ? [allianceId] : [];
  }))].sort();
  const relationRows = actorAllianceId && ownerAllianceIds.length > 0
    ? await tx.select().from(allianceRelations)
        .where(and(
          eq(allianceRelations.fromAllianceId, actorAllianceId),
          textArrayIncludes(allianceRelations.toAllianceId, ownerAllianceIds)
        ))
        .orderBy(asc(allianceRelations.toAllianceId))
    : [];
  const relationByAllianceId = new Map(
    relationRows.map((relation) => [relation.toAllianceId, relation.relation])
  );
  const targetRelation = relationForOwner(
    input.actorId,
    target.ownerId,
    allianceByPlayerId,
    relationByAllianceId
  );
  const shieldedPlanetIds = await activeShieldPlanetIds(tx, input.submittedAt);
  const speedMultiplierPpm = await readCommanderTravelSpeedMultiplier(tx, input.actorId);
  const headquartersRows = originPlanetIds.length > 0
    ? await tx.select({ planetId: planetStructures.planetId, level: planetStructures.level })
        .from(planetStructures)
        .where(and(
          eq(planetStructures.type, "headquarters"),
          textArrayIncludes(planetStructures.planetId, originPlanetIds)
        ))
    : [];
  const needsOriginState = orders[0]?.kind === "attack" || orders[0]?.kind === "transport";
  const garrisonRows = needsOriginState && originIds.length > 0
    ? await tx.select().from(planetGarrisons)
        .where(textArrayIncludes(planetGarrisons.planetId, originIds))
        .orderBy(asc(planetGarrisons.planetId))
        .for("update")
    : [];
  const shipRows = await tx.select().from(fleetShips)
    .where(textArrayIncludes(fleetShips.fleetId, fleetIds))
    .orderBy(asc(fleetShips.fleetId), asc(fleetShips.shipModel))
    .for("update");
  const hangarShipRows = orders[0]?.kind === "attack" && originIds.length > 0
    ? await tx.select().from(planetGarrisonShips)
        .where(textArrayIncludes(planetGarrisonShips.planetId, originIds))
        .orderBy(asc(planetGarrisonShips.planetId), asc(planetGarrisonShips.shipModel))
        .for("update")
    : [];
  const accruePlanetIds = new Set(needsOriginState
    ? worldPlanets
        .filter((planet) => planet.ownerId === input.actorId && originIds.includes(planet.id))
        .map((planet) => planet.id)
    : []);
  const batchState = createFleetOrderBatchState({
    economies: lockedOriginEconomies,
    garrisons: garrisonRows,
    fleetShipRows: shipRows,
    hangarShipRows,
    accruePlanetIds,
    now: input.submittedAt
  });
  const cargoTonnageMultiplier = await cargoTonnageMultiplierPpm(tx, input.actorId);
  const targetRecoveryProtected = orders[0]?.kind === "attack" && target
    ? await isRecoveryProtectedTarget(tx, target.id, input.submittedAt)
    : false;
  const shipsByFleet = Map.groupBy(shipRows, (ship) => ship.fleetId);
  const relayPlanetIds = worldPlanets
    .filter((planet) => planet.ownerId !== null && relayOwnerIds.has(planet.ownerId))
    .map((planet) => planet.id);
  const headquartersByPlanetId = new Map(headquartersRows.map((row) => [
    row.planetId,
    calculatePlanetStructureModifiers({ structures: [{ type: "headquarters", level: row.level }] })
      .headquartersTravelDurationPpm
  ]));

  const normalPlans: TravelPlan[] = [];
  mark("locksAndWorld");
  const normalPlanByTravelProfile = new Map<string, TravelPlan>();
  for (const order of orders) {
    const fleet = fleetById.get(order.fleetId);
    const headquartersDurationPpm = fleet
      ? headquartersByPlanetId.get(fleet.stationedPlanetId ?? "") ?? 10_000
      : 10_000;
    // Route search walks the complete world graph. Carriers with the same
    // location, carrier modifiers and headquarters modifier have the same
    // normal-speed route; only the requested speed is applied below. Large
    // dispatches commonly contain hundreds of exactly this profile, so do the
    // graph search once without weakening any per-fleet command validation.
    const travelProfile = fleet ? JSON.stringify([
      fleet.ownerId,
      fleet.systemId,
      fleet.stationedPlanetId,
      fleet.carrierModel,
      fleet.carrierLevel,
      fleet.carrierGodstoneType,
      headquartersDurationPpm,
      speedMultiplierPpm,
      order.targetPlanetId
    ]) : null;
    let normalPlan = travelProfile === null
      ? undefined
      : normalPlanByTravelProfile.get(travelProfile);
    if (!normalPlan) {
      normalPlan = await planFleetTravelInTransaction(tx, {
        now: input.submittedAt,
        actorId: input.actorId,
        fleetId: order.fleetId,
        targetPlanetId: order.targetPlanetId,
        relayPlanetIds,
        ...(fleet && target ? { preloaded: {
          fleet,
          target,
          headquartersDurationPpm,
          speedMultiplierPpm,
          shieldedPlanetIds
        }} : {}),
        world
      });
      if (travelProfile !== null) normalPlanByTravelProfile.set(travelProfile, normalPlan);
    }
    normalPlans.push(normalPlan);
  }
  const requestedPlans=normalPlans.map((plan,index)=>travelPlanAtSpeed(plan,orders[index]!.speedPercent??100));
  const targetDurationMs = requestedPlans.reduce(
    (maximum, plan) => Math.max(maximum, plan.totalDurationMs),
    0
  );
  const synchronized = input.syncMode === "independent" ? requestedPlans : normalPlans.map((plan) => {
    const required = plan.totalDurationMs === targetDurationMs
      ? 100
      : Math.floor(plan.totalDurationMs * 100 / targetDurationMs);
    if (required < 1) {
      throw new FleetCommandError(409, "BATCH_SPEED_BELOW_MINIMUM", "舰队同步抵达所需速度低于 1%，请选择偏移抵达");
    }
    return synchronizedPlan(plan, required, targetDurationMs);
  });

  const authorizationByOrigin = new Map<string,{
    authorization:BatchDispatchAuthorization;
    originRelation:TargetRelation;
  }>();
  for (const originPlanetId of [...new Set(orders.map((order) => order.originPlanetId))].sort((left,right)=>(left??'').localeCompare(right??''))) {
    const origin = originPlanetId === null
      ? null
      : lockedAuthorizationPlanetById.get(originPlanetId) ?? null;
    const authorization:BatchDispatchAuthorization = {
      relayPlanetIds,
      target,
      origin,
      targetRelation
    };
    const originRelation = relationForOwner(
      input.actorId,
      origin?.ownerId ?? null,
      allianceByPlayerId,
      relationByAllianceId
    );
    authorizationByOrigin.set(originPlanetId??'',{authorization,originRelation});
  }

  // Every member shares the target and order kind. The existing per-order
  // predicate is monotonic in arrival time, so validating the earliest
  // arrival rejects exactly the same batches with one locked-target read.
  const earliestDurationMs = synchronized.reduce(
    (minimum, plan) => Math.min(minimum, plan.totalDurationMs),
    Number.POSITIVE_INFINITY
  );
  const earliestArrivalAt=new Date(input.submittedAt.getTime()+earliestDurationMs);
  await assertAttackWindowOpen(tx,orders[0]!.targetPlanetId,earliestArrivalAt,orders[0]!.kind);

  const createdOrders: FleetOrder[] = [];
  mark("planning");
  const mutations:FleetOrderBatchMutation[]=[];
  for (let index = 0; index < orders.length; index += 1) {
    const request=orders[index]!;
    const fleetRow=fleetById.get(request.fleetId);
    const authorization=authorizationByOrigin.get(request.originPlanetId??'');
    if(!fleetRow||!authorization)throw new FleetCommandError(404,"FLEET_NOT_FOUND","Fleet not found");
    const result = await createFleetOrderInTransaction(tx, {
      actorId: input.actorId,
      request: { ...request, speedPercent: synchronized[index]!.speedPercent },
      submittedAt: input.submittedAt,
      travelPlanOverride: synchronized[index],
      prelockedBatchContext:{
        fleetRow,
        activeDefenseFleetIds,
        reviewedLoadoutStateVersion:request.originPlanetId===null
          ? undefined
          : loadoutStateVersionByPlanetId.get(request.originPlanetId),
        shipRows:shipsByFleet.get(fleetRow.id)??[],
        cargoTonnageMultiplier,
        shieldedPlanetIds,
        hostileMotherships,
        authorization:authorization.authorization,
        originRelation:authorization.originRelation,
        targetMapRegion,
        targetRecoveryProtected,
        battleWindowOpenVerified:true,
        batchState
      },
      mutationBuffer:mutations
    });
    if (result.replayed) {
      throw new FleetCommandError(409, "IDEMPOTENCY_CONFLICT", "Batch member idempotency key is already in use");
    }
    createdOrders.push(result.order);
  }
  mark("members");
  await persistFleetOrderBatchState(tx,batchState);
  mark("inventoryWrite");
  await persistFleetOrderBatchMutations(tx,mutations, mark);
  const batch = FleetDispatchBatchSchema.parse({
    id: randomUUID(),
    actorId: input.actorId,
    kind: orders[0]!.kind,
    targetPlanetId: orders[0]!.targetPlanetId,
    syncMode: input.syncMode,
    status: "scheduled",
    orderIds: createdOrders.map((order) => order.id)
  });
  await tx.insert(fleetDispatchBatches).values({
    id: batch.id,
    actorId: batch.actorId,
    kind: batch.kind,
    targetPlanetId: batch.targetPlanetId,
    syncMode: batch.syncMode,
    status: batch.status,
    orderIds: batch.orderIds,
    idempotencyKey: input.idempotencyKey
  });
  await tx.execute(sql`
    insert into ${fleetDispatchBatchOrders} (batch_id, order_id)
    select ${batch.id}, member.order_id
    from unnest(${textArrayParameter(batch.orderIds)}::text[]) as member(order_id)
  `);
  await tx.insert(processedCommands).values({
    idempotencyKey: input.idempotencyKey,
    actorId: input.actorId,
    responseVersion: "fleet-dispatch-batch-1",
    response: { requestFingerprint, batch, orders: createdOrders }
  });
  mark("batchWrite");
  return { batch, orders: createdOrders, replayed: false };
}

/**
 * Reuses the bulk dispatch path inside a caller-owned transaction. This keeps
 * NPC and administrative batches on the same bounded-query implementation as
 * player batches without nesting another transaction or retry loop.
 */
export function createFleetDispatchBatchInTransaction(
  tx: DatabaseTransaction,
  input: BatchInput
): Promise<BatchResult> {
  return createInTransaction(tx, input);
}

export async function createFleetDispatchBatch(database: Database, input: BatchInput): Promise<BatchResult> {
  return retryPostgresTransaction(
    () => database.orm.transaction((tx) => createInTransaction(tx, input), { isolationLevel: "read committed" })
  );
}

/**
 * A large batch holds many fleet and planet locks while each member is
 * authorized. Worker arrivals and structure claims can legitimately acquire
 * one of those rows in the opposite order. PostgreSQL rolls back only the
 * deadlocked transaction, so retry the complete idempotent batch instead of
 * surfacing a generic 500 to the dispatch screen.
 */
export async function retryPostgresTransaction<T>(operation: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      const candidate = error as { code?: string; cause?: { code?: string } };
      const code = candidate.cause?.code ?? candidate.code;
      if ((code !== "40P01" && code !== "40001") || attempt >= 3) throw error;
      await new Promise((resolve) => setTimeout(resolve, 25 * (attempt + 1)));
    }
  }
}
