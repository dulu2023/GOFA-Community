import {lockAllianceGovernanceShared} from './alliance-lock.js';
import { randomUUID } from "node:crypto";
import { mothershipRules } from "@gofa/content/mothership-rules";
import { travelRules } from "@gofa/content/travel-rules";
import { activeShieldPlanetIds, originHasActiveShield } from "./dispatch-shield.js";
import {
  FleetOrderSchema,
  TravelPlanSchema,
  type FleetOrder,
  type TravelPlan
} from "@gofa/contracts";
import {
  battleWindowAt,
  buildReturnTravelPlan,
  resolveForcedReturnDestination,
  travelPositionAt
} from "@gofa/domain";
import { asc, eq, inArray, sql } from "drizzle-orm";
import type { Database } from "./db.js";
import type {DatabaseTransaction} from './fleet-travel.js';
import { FleetCommandError } from "./fleet-command-error.js";
import { retryPostgresTransaction } from "./fleet-dispatch-batches.js";
import { jsonbTextArrayOverlaps } from "./postgres-bulk.js";
import { buildCommanderReturnTravelPlan, readCommanderTravelSpeedMultiplier } from "./commander-travel.js";
import { appendGameEvents, createGameEventId, type LegacyOutboxEventInput } from "./game-events.js";
import { createTimeOrderedId } from "./time-ordered-id.js";
import {
  dueJobs,
  fleetOrderLegs,
  fleetOrders,
  fleetOrderUnits,
  fleetDispatchBatches,
  fleetDispatchBatchOrders,
  fleetShips,
  fleets,
  planets,
  processedCommands,
  systems
} from "./schema.js";

function createRecallWorldSnapshot(
  systemRows: readonly (typeof systems.$inferSelect)[],
  planetRows: readonly (typeof planets.$inferSelect)[],
  cached?: { shieldedPlanetIds?: ReadonlySet<string>; travelSpeedMultiplierPpm?: number }
) {
  const systemById = new Map(systemRows.map((system) => [system.id, system]));
  const planetById = new Map(planetRows.map((planet) => [planet.id, planet]));
  const travelSystems = systemRows.map((system) => ({ id: system.id, x: system.x, y: system.y }));
  const travelPlanets = planetRows.map((planet) => ({ id: planet.id, systemId: planet.systemId }));
  const destinationPlanets = planetRows.map((planet) => {
    const system = systemById.get(planet.systemId);
    if (!system) throw new Error(`System not found for planet ${planet.id}`);
    return { id: planet.id, ownerId: planet.ownerId, x: system.x, y: system.y, isEligible: true };
  });
  return {
    planetById,
    travelSystems,
    travelPlanets,
    destinationPlanets,
    lockedReturnTargetById: new Map<string, typeof planets.$inferSelect>(),
    ...cached
  };
}

type RecallWorldSnapshot = ReturnType<typeof createRecallWorldSnapshot>;
type RecallOrderPrefetch = {
  outboundJob?: typeof dueJobs.$inferSelect;
  outbound?: typeof fleetOrders.$inferSelect;
  fleet?: typeof fleets.$inferSelect;
  legRows?: readonly (typeof fleetOrderLegs.$inferSelect)[];
  unitRows?: readonly (typeof fleetOrderUnits.$inferSelect)[];
  world?: RecallWorldSnapshot;
};

type RecallMutation = {
  outboundOrderId: string;
  outboundJobId: string;
  returnOrder: typeof fleetOrders.$inferInsert;
  returnLegs: (typeof fleetOrderLegs.$inferInsert)[];
  returnUnits: (typeof fleetOrderUnits.$inferInsert)[];
  returnJob: typeof dueJobs.$inferInsert;
  fleetState: {
    id: string;
    status: "idle" | "traveling" | "destroyed";
    systemId: string | null;
    stationedPlanetId: string | null;
    currentTargetId: string | null;
    dueAt: Date | null;
  };
  event: LegacyOutboxEventInput;
};

function recallDeadline(order:typeof fleetOrders.$inferSelect):number{
  return order.kind==='attack'?battleWindowAt(order.dueAt.getTime()):order.dueAt.getTime();
}

function prepareRecallRoute(input:{
  actorId:string;
  outbound:typeof fleetOrders.$inferSelect;
  legRows:readonly (typeof fleetOrderLegs.$inferSelect)[];
  world:RecallWorldSnapshot;
  recalledAt:Date;
}){
  if(input.legRows.length===0)throw new Error(`Fleet movement route legs missing for order ${input.outbound.id}`);
  const outboundPlan=travelPlanFrom(input.legRows);
  const elapsedMs=input.recalledAt.getTime()-input.outbound.submittedAt.getTime();
  const currentPosition=travelPositionAt(outboundPlan,elapsedMs,input.world.travelSystems);
  const destination=resolveForcedReturnDestination({
    ownerId:input.actorId,
    originPlanetId:input.outbound.originPlanetId,
    currentPosition,
    planets:input.world.destinationPlanets
  });
  const softDestroyed=destination.kind==='soft_destroy';
  const returnTargetPlanetId=destination.kind==='return'
    ? destination.destinationPlanetId
    : input.outbound.originPlanetId??input.outbound.targetPlanetId;
  return {outboundPlan,elapsedMs,currentPosition,destination,softDestroyed,returnTargetPlanetId};
}

/** Recall the remaining outbound members atomically and persist a batch receipt. */
export async function recallFleetDispatchBatch(database: Database, input: {actorId:string; batchId:string; idempotencyKey:string; recalledAt:Date}) {
 return retryPostgresTransaction(() => database.orm.transaction(async tx=>{
    await lockAllianceGovernanceShared(tx);
  const recallBatchLockKey=`recall-batch:${input.batchId}`;
  const commandLockKeys=[...new Set([input.idempotencyKey,recallBatchLockKey])].sort();
  await tx.execute(sql`
    select pg_advisory_xact_lock(hashtextextended(command_key,0))
    from unnest(array[${sql.join(commandLockKeys.map(key=>sql`${key}`),sql`, `)}]::text[])
      as recall_command_locks(command_key)
    order by command_key
  `);
  const [processed]=await tx.select().from(processedCommands).where(eq(processedCommands.idempotencyKey,input.idempotencyKey));
  if(processed){
    const response=processed.response as {batchId?:string;orders?:unknown};
    if(processed.actorId!==input.actorId||processed.responseVersion!=='fleet-batch-recall-1'||response.batchId!==input.batchId)throw new FleetCommandError(409,'IDEMPOTENCY_CONFLICT','Idempotency key is already in use');
    return {batchId:input.batchId,orders:FleetOrderSchema.array().parse(response.orders)};
  }
  const rows = await tx.select({orderIds: fleetDispatchBatches.orderIds, actorId: fleetDispatchBatches.actorId})
    .from(fleetDispatchBatches).where(eq(fleetDispatchBatches.id, input.batchId));
  const batch = rows[0];
  if (!batch) throw new FleetCommandError(404, "ORDER_NOT_FOUND", "Fleet dispatch batch not found");
  if (batch.actorId !== input.actorId) throw new FleetCommandError(403, "ORDER_NOT_OWNED", "Fleet dispatch batch is not owned by actor");
  const orderIds = Array.isArray(batch.orderIds) ? [...batch.orderIds].map(String).sort() : [];
  // Workers lock their job before touching a planet. Acquire all member jobs
  // before any recall can acquire planet locks, avoiding job/planet inversion.
  let prefetchedByOrderId = new Map<string, RecallOrderPrefetch>();
  if(orderIds.length){
    const jobs=await tx.select().from(dueJobs).where(inArray(dueJobs.entityId,orderIds)).orderBy(asc(dueJobs.id)).for('update');
    const outbound=await tx.select().from(fleetOrders).where(inArray(fleetOrders.id,orderIds)).orderBy(asc(fleetOrders.id)).for('update');
    const jobsByOrderId=new Map<string,typeof dueJobs.$inferSelect>();
    for(const job of jobs)if(!jobsByOrderId.has(job.entityId))jobsByOrderId.set(job.entityId,job);
    const outboundById=new Map(outbound.map(order=>[order.id,order]));
    const recallable=outbound.filter(o=>o.status==='scheduled'&&['attack','station','transfer','transport'].includes(o.kind)
      &&o.submittedAt<=input.recalledAt&&recallDeadline(o)>input.recalledAt.getTime()
      &&jobsByOrderId.get(o.id)?.status==='scheduled');
    // Historical members can already be on another order; do not lock their
    // current fleet while a worker on that new order may hold a planet.
    const lockedFleetRows=recallable.length
      ? await tx.select().from(fleets).where(inArray(fleets.id,recallable.map(o=>o.fleetId))).orderBy(asc(fleets.id)).for('update')
      : [];
    const fleetById=new Map(lockedFleetRows.map(fleet=>[fleet.id,fleet]));
    let world:RecallWorldSnapshot|undefined;
    let legsByOrderId=new Map<string,(typeof fleetOrderLegs.$inferSelect)[]>();
    let unitsByOrderId=new Map<string,(typeof fleetOrderUnits.$inferSelect)[]>();
    if(recallable.length){
      const recallableIds=recallable.map(order=>order.id);
      const legRows=await tx.select().from(fleetOrderLegs).where(inArray(fleetOrderLegs.orderId,recallableIds))
        .orderBy(asc(fleetOrderLegs.orderId),asc(fleetOrderLegs.sequence)).for('update');
      const unitRows=await tx.select().from(fleetOrderUnits).where(inArray(fleetOrderUnits.orderId,recallableIds))
        .orderBy(asc(fleetOrderUnits.orderId),asc(fleetOrderUnits.unitType));
      const systemRows=await tx.select().from(systems).orderBy(asc(systems.id));
      const planetRows=await tx.select().from(planets).orderBy(asc(planets.systemId),asc(planets.id));
      const travelSpeedMultiplierPpm=await readCommanderTravelSpeedMultiplier(tx,input.actorId);
      legsByOrderId=Map.groupBy(legRows,row=>row.orderId);
      unitsByOrderId=Map.groupBy(unitRows,row=>row.orderId);
      world=createRecallWorldSnapshot(systemRows,planetRows,{travelSpeedMultiplierPpm});
      const preparedTargets=recallable.map(outbound=>prepareRecallRoute({
        actorId:input.actorId,
        outbound,
        legRows:legsByOrderId.get(outbound.id)??[],
        world:world!,
        recalledAt:input.recalledAt
      }));
      const returnTargetIds=[...new Set(preparedTargets.map(route=>route.returnTargetPlanetId))];
      const lockedReturnTargets=await tx.select().from(planets)
        .where(inArray(planets.id,returnTargetIds))
        .orderBy(asc(planets.systemId),asc(planets.id))
        .for('no key update');
      const lockedReturnTargetById=new Map(lockedReturnTargets.map(planet=>[planet.id,planet]));
      for(const route of preparedTargets){
        const snapshot=world.planetById.get(route.returnTargetPlanetId);
        const locked=lockedReturnTargetById.get(route.returnTargetPlanetId);
        if(!snapshot||!locked
          ||locked.systemId!==snapshot.systemId
          ||locked.ownerId!==snapshot.ownerId
          ||route.destination.kind==='return'&&locked.ownerId!==input.actorId){
          throw new FleetCommandError(409,'TARGET_CHANGED','Return target changed while recall was being prepared',{
            planet:route.returnTargetPlanetId,
            system:locked?.systemId??null
          });
        }
      }
      for(const [planetId,planet] of lockedReturnTargetById)world.lockedReturnTargetById.set(planetId,planet);
      // Shield transitions serialize on their anchorage planet. Read the
      // shield set only after all return targets are locked so this snapshot
      // remains valid until the batch transaction commits.
      world.shieldedPlanetIds=await activeShieldPlanetIds(tx,input.recalledAt);
    }
    prefetchedByOrderId=new Map(orderIds.map(orderId=>{
      const order=outboundById.get(orderId);
      return [orderId,{
        outboundJob:jobsByOrderId.get(orderId),
        outbound:order,
        fleet:order?fleetById.get(order.fleetId):undefined,
        legRows:legsByOrderId.get(orderId)??[],
        unitRows:unitsByOrderId.get(orderId)??[],
        world
      }];
    }));
  }
  const orders: FleetOrder[] = [];
  const mutations: RecallMutation[] = [];
  for (let i=0;i<orderIds.length;i++) {
    try {
      const orderId=String(orderIds[i]);
      const result = await recallFleetOrderInTransaction(tx, {actorId: input.actorId, orderId, idempotencyKey: randomUUID(), recalledAt: input.recalledAt},false,prefetchedByOrderId.get(orderId),mutations);
      orders.push(result.order);
    } catch (cause) {
      if (!(cause instanceof FleetCommandError) || !["ORDER_NOT_RECALLABLE","ORDER_ALREADY_DUE","ORDER_NOT_STARTED"].includes(cause.code)) throw cause;
    }
  }
  if(!orders.length)throw new FleetCommandError(409,'ORDER_NOT_RECALLABLE','No outbound fleet remains in this batch');
  await persistRecallMutations(tx,mutations);
  const response={batchId: input.batchId, orders};
  await tx.insert(processedCommands).values({idempotencyKey:input.idempotencyKey,actorId:input.actorId,responseVersion:'fleet-batch-recall-1',response});
  return response;
 },{isolationLevel:'read committed'}));
}

export async function findFleetDispatchBatchForOrder(database: Database, orderId: string) {
  const [batch] = await database.orm.select({ id: fleetDispatchBatchOrders.batchId })
    .from(fleetDispatchBatchOrders)
    .where(eq(fleetDispatchBatchOrders.orderId, orderId))
    .limit(1);
  if (batch) return batch.id;
  const [legacyBatch] = await database.orm.select({ id: fleetDispatchBatches.id })
    .from(fleetDispatchBatches)
    .where(jsonbTextArrayOverlaps(fleetDispatchBatches.orderIds, [orderId]))
    .orderBy(asc(fleetDispatchBatches.id))
    .limit(1);
  return legacyBatch?.id ?? null;
}

function travelPlanFrom(
  legs: readonly (typeof fleetOrderLegs.$inferSelect)[]
): TravelPlan {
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

function persistedLegs(orderId: string, plan: TravelPlan) {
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

async function persistRecallMutations(tx:DatabaseTransaction,mutations:readonly RecallMutation[]):Promise<void>{
  if(mutations.length===0)return;
  await tx.update(fleetOrders).set({status:"recalled"})
    .where(inArray(fleetOrders.id,mutations.map(mutation=>mutation.outboundOrderId)));
  await tx.update(dueJobs).set({status:"resolved",leaseUntil:null})
    .where(inArray(dueJobs.id,mutations.map(mutation=>mutation.outboundJobId)));
  await tx.insert(fleetOrders).values(mutations.map(mutation=>mutation.returnOrder));
  await tx.insert(fleetOrderLegs).values(mutations.flatMap(mutation=>mutation.returnLegs));
  const returnUnits=mutations.flatMap(mutation=>mutation.returnUnits);
  if(returnUnits.length)await tx.insert(fleetOrderUnits).values(returnUnits);
  await tx.insert(dueJobs).values(mutations.map(mutation=>mutation.returnJob));

  const stateRows=sql.join(mutations.map(({fleetState})=>sql`(
    ${fleetState.id}::text,
    ${fleetState.status}::text,
    ${fleetState.systemId}::text,
    ${fleetState.stationedPlanetId}::text,
    ${fleetState.currentTargetId}::text,
    ${fleetState.dueAt?.toISOString()??null}::timestamptz
  )`),sql`, `);
  await tx.execute(sql`
    update ${fleets}
    set status=next_state.status,
        system_id=next_state.system_id,
        stationed_planet_id=next_state.stationed_planet_id,
        current_target_id=next_state.current_target_id,
        due_at=next_state.due_at
    from (values ${stateRows}) as next_state(id,status,system_id,stationed_planet_id,current_target_id,due_at)
    where ${fleets.id}=next_state.id
  `);
  const destroyedFleetIds=mutations
    .filter(mutation=>mutation.fleetState.status==="destroyed")
    .map(mutation=>mutation.fleetState.id);
  if(destroyedFleetIds.length){
    await tx.update(fleets).set({
      troops:0,cargoMetal:0,cargoGas:0,cargoCrystal:0,cargoSpyDrones:0,
      harborOwnerId:null,harborBerthCost:null,harborRuleVersion:null
    }).where(inArray(fleets.id,destroyedFleetIds));
    await tx.delete(fleetShips).where(inArray(fleetShips.fleetId,destroyedFleetIds));
  }
  await appendGameEvents(tx,mutations.map(mutation=>mutation.event));
}

export async function recallFleetOrder(
  database: Database,
  input: {
    actorId: string;
    orderId: string;
    idempotencyKey: string;
    recalledAt: Date;
  }
): Promise<{ order: FleetOrder; replayed: boolean }> {
  return retryPostgresTransaction(() => database.orm.transaction(async tx=>{
    await lockAllianceGovernanceShared(tx);
    return recallFleetOrderInTransaction(tx,input);
  },{isolationLevel:'read committed'}));
}

async function recallFleetOrderInTransaction(tx:DatabaseTransaction,input:{actorId:string;orderId:string;idempotencyKey:string;recalledAt:Date},useReceipt=true,prefetched?:RecallOrderPrefetch,mutationBuffer?:RecallMutation[]):Promise<{order:FleetOrder;replayed:boolean}>{
   if(useReceipt){
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${input.idempotencyKey}, 0))`);

    const [processed] = await tx
      .select()
      .from(processedCommands)
      .where(eq(processedCommands.idempotencyKey, input.idempotencyKey));
    if (processed) {
      if (processed.actorId !== input.actorId || processed.responseVersion !== "fleet-recall-1") {
        throw new FleetCommandError(
          409,
          "IDEMPOTENCY_CONFLICT",
          "Idempotency key is already in use"
        );
      }
      return { order: FleetOrderSchema.parse(processed.response), replayed: true };
    }
   }

    const outboundJob = prefetched
      ? prefetched.outboundJob
      : (await tx.select().from(dueJobs).where(eq(dueJobs.entityId, input.orderId)).orderBy(asc(dueJobs.id)).for("update"))[0];
    const outbound = prefetched
      ? prefetched.outbound
      : (await tx.select().from(fleetOrders).where(eq(fleetOrders.id, input.orderId)).for("update"))[0];
    if (!outbound) {
      throw new FleetCommandError(404, "ORDER_NOT_FOUND", "Fleet order not found");
    }
    if (outbound.actorId !== input.actorId) {
      throw new FleetCommandError(403, "ORDER_NOT_OWNED", "Fleet order is not owned by actor");
    }
    if (
      (outbound.kind !== "attack"
        && outbound.kind !== "station"
        && outbound.kind !== "transfer"
        && outbound.kind !== "transport")
      || outbound.status !== "scheduled"
      || !outboundJob
      || outboundJob.status !== "scheduled"
    ) {
      throw new FleetCommandError(409, "ORDER_NOT_RECALLABLE", "Fleet order cannot be recalled");
    }
    if (input.recalledAt.getTime() < outbound.submittedAt.getTime()) {
      throw new FleetCommandError(409, "ORDER_NOT_STARTED", "Fleet order has not started");
    }
    if (input.recalledAt.getTime() >= recallDeadline(outbound)) {
      throw new FleetCommandError(409, "ORDER_ALREADY_DUE", "Fleet order is already due");
    }
    const fleet = prefetched
      ? prefetched.fleet
      : (await tx.select().from(fleets).where(eq(fleets.id, outbound.fleetId)).for("update"))[0];
    if (!fleet) throw new Error(`Fleet not found for order ${outbound.id}`);

    const [legRows, unitRows] = prefetched?.legRows&&prefetched.unitRows
      ? [prefetched.legRows,prefetched.unitRows]
      : [
          await tx.select().from(fleetOrderLegs).where(eq(fleetOrderLegs.orderId, outbound.id)).orderBy(asc(fleetOrderLegs.sequence)).for("update"),
          await tx.select().from(fleetOrderUnits).where(eq(fleetOrderUnits.orderId, outbound.id))
        ];
    let world=prefetched?.world;
    if(!world){
      const systemRows=await tx.select().from(systems).orderBy(asc(systems.id));
      // The world is only used to choose the nearest legal return target.
      // Locking every planet here made a large recall contend with dispatch
      // and worker arrivals. The selected landing planet is locked below
      // immediately before the state-changing writes.
      const planetRows=await tx.select().from(planets).orderBy(asc(planets.systemId), asc(planets.id));
      world=createRecallWorldSnapshot(systemRows,planetRows);
    }
    const {outboundPlan,elapsedMs,currentPosition,destination,softDestroyed,returnTargetPlanetId}=prepareRecallRoute({
      actorId:input.actorId,outbound,legRows,world,recalledAt:input.recalledAt
    });
    const returnTargetSnapshot = world.planetById.get(returnTargetPlanetId);
    if (!returnTargetSnapshot) {
      throw new FleetCommandError(409, "TARGET_CHANGED", "Return target is no longer available", {
        planet: returnTargetPlanetId
      });
    }
    let returnTarget = world.lockedReturnTargetById.get(returnTargetPlanetId);
    if (!returnTarget) {
      [returnTarget] = await tx
        .select()
        .from(planets)
        .where(eq(planets.id, returnTargetPlanetId))
        .for("no key update");
      if (returnTarget) world.lockedReturnTargetById.set(returnTargetPlanetId, returnTarget);
    }
    if (
      !returnTarget
      || returnTarget.systemId !== returnTargetSnapshot.systemId
      || returnTarget.ownerId !== returnTargetSnapshot.ownerId
      || (destination.kind === "return" && returnTarget.ownerId !== input.actorId)
    ) {
      throw new FleetCommandError(409, "TARGET_CHANGED", "Return target changed while recall was being prepared", {
        planet: returnTargetPlanetId,
        system: returnTarget?.systemId ?? null
      });
    }
    const returningToOrigin = returnTargetPlanetId === outbound.originPlanetId;
    const reversed = softDestroyed
      ? null
      : returningToOrigin
      ? buildReturnTravelPlan(
          outboundPlan,
          elapsedMs,
          travelRules.jumpSpeedMultiplier,
          mothershipRules.forcedReturnSpeedMultiplier
        )
      : await buildCommanderReturnTravelPlan(tx, input.actorId, {
          currentPosition,
          targetPlanetId: returnTargetPlanetId,
          systems: world.travelSystems,
          planets: world.travelPlanets,
          travelRules,
          returnSpeedMultiplier: mothershipRules.forcedReturnSpeedMultiplier
        },world.travelSpeedMultiplierPpm);
    const shieldedLanding=world.shieldedPlanetIds
      ? world.shieldedPlanetIds.has(returnTarget.id)
      : await originHasActiveShield(tx,returnTarget.id,input.recalledAt);
    const returnPlan = reversed ?? TravelPlanSchema.parse({
      strategy: "local",
      legs: [{
        mode: "local",
        fromSystemId: returnTarget.systemId,
        toSystemId: returnTarget.systemId,
        viaPlanetId: null,
        durationMs: shieldedLanding ? 1000 : 0,
        startProgress: 0,
        endProgress: shieldedLanding ? 1 : 0
      }],
      totalDurationMs: shieldedLanding ? 1000 : 0
    });
    const returnOrderId = createTimeOrderedId();
    const dueAt = new Date(input.recalledAt.getTime() + returnPlan.totalDurationMs);
    const immediatelyResolved = reversed === null && !shieldedLanding;
    const order = FleetOrderSchema.parse({
      id: returnOrderId,
      fleetId: outbound.fleetId,
      actorId: outbound.actorId,
      kind: "return",
      originPlanetId: outbound.originPlanetId ? outbound.targetPlanetId : null,
      targetPlanetId: returnTargetPlanetId,
      submittedAt: input.recalledAt.toISOString(),
      dueAt: dueAt.toISOString(),
      status: softDestroyed ? "failed" : immediatelyResolved ? "resolved" : "scheduled",
      travelPlan: returnPlan,
      idempotencyKey: input.idempotencyKey
    });

    const mutation:RecallMutation={
      outboundOrderId:outbound.id,
      outboundJobId:outboundJob.id,
      returnOrder:{
        id: order.id,
        fleetId: order.fleetId,
        actorId: order.actorId,
        kind: order.kind,
        originPlanetId: order.originPlanetId,
        targetPlanetId: order.targetPlanetId,
        submittedAt: input.recalledAt,
        dueAt,
        status: order.status,
        idempotencyKey: order.idempotencyKey,
        battleRuleVersion: outbound.battleRuleVersion,
        travelRuleVersion: outbound.travelRuleVersion,
        seed: randomUUID()
      },
      returnLegs:persistedLegs(returnOrderId, returnPlan),
      returnUnits:unitRows.map((unit) => ({orderId:returnOrderId,unitType:unit.unitType,count:unit.count})),
      returnJob:{
        id:createTimeOrderedId(),kind:"return",entityId:returnOrderId,dueAt,
        status:immediatelyResolved?"resolved":"scheduled"
      },
      fleetState:{
        id:fleet.id,
        status:softDestroyed?"destroyed":immediatelyResolved?"idle":"traveling",
        systemId:softDestroyed?null:immediatelyResolved?returnTarget.systemId:returnPlan.legs[0]!.fromSystemId,
        stationedPlanetId:softDestroyed||!immediatelyResolved?null:returnTarget.ownerId===input.actorId?returnTarget.id:null,
        currentTargetId:softDestroyed||immediatelyResolved?null:returnTargetPlanetId,
        dueAt:softDestroyed||immediatelyResolved?null:dueAt
      },
      event:{
      id: createGameEventId(),
      type: "fleet.changed",
      entityId: fleet.id,
      eventVersion: "fleet-changed-1",
      payload: { fleetId: fleet.id }
      }
    };
    if(mutationBuffer)mutationBuffer.push(mutation);
    else await persistRecallMutations(tx,[mutation]);
    if(useReceipt)await tx.insert(processedCommands).values({
      idempotencyKey: input.idempotencyKey,
      actorId: input.actorId,
      responseVersion: "fleet-recall-1",
      response: order
    });
    return { order, replayed: false };
}
