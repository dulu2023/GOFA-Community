import { createGameEventId } from "@gofa/persistence";
import {
  activeShieldPlanetIds,
  lockAllianceGovernanceShared,
  originHasActiveShield,
  readCommanderTravelSpeedMultiplier
} from '@gofa/persistence';
import {
  dueJobs,
  fleetDispatchBatches,
  fleetDispatchBatchOrders,
  fleetOrders,
  fleets,
  lockAllianceOwnerRelation,
  outboxEvents,
  planets,
  scheduleAutomaticFleetReturnsBatch,
  systems,
  type Database
} from "@gofa/persistence";
import {
  and,
  asc,
  eq,
  inArray,
  isNull,
  lte,
  or,
  sql,
  type SQLWrapper
} from "drizzle-orm";

export type TransferResolution = "transferred" | "ownership-lost" | "shield-blocked";

type TransferTransaction = Parameters<Parameters<Database["orm"]["transaction"]>[0]>[0];

function textArrayIncludes(column: SQLWrapper, values: readonly string[]) {
  return values.length === 0
    ? sql`false`
    : sql`${column} = any(${sql.param([...values])}::text[])`;
}

function chunks<T>(items: readonly T[], size: number): T[][] {
  const result: T[][] = [];
  for (let offset = 0; offset < items.length; offset += size) {
    result.push(items.slice(offset, offset + size));
  }
  return result;
}

async function transferBatchMemberOrderIds(
  tx: TransferTransaction,
  seedOrder: typeof fleetOrders.$inferSelect
): Promise<string[]> {
  const [normalizedBatch] = await tx.select({
    id: fleetDispatchBatches.id,
    actorId: fleetDispatchBatches.actorId,
    kind: fleetDispatchBatches.kind,
    targetPlanetId: fleetDispatchBatches.targetPlanetId,
    orderIds: fleetDispatchBatches.orderIds
  }).from(fleetDispatchBatchOrders)
    .innerJoin(fleetDispatchBatches, eq(fleetDispatchBatches.id, fleetDispatchBatchOrders.batchId))
    .where(eq(fleetDispatchBatchOrders.orderId, seedOrder.id))
    .orderBy(asc(fleetDispatchBatches.id))
    .limit(1);
  const [legacyBatch] = normalizedBatch ? [] : await tx.select({
    id: fleetDispatchBatches.id,
    actorId: fleetDispatchBatches.actorId,
    kind: fleetDispatchBatches.kind,
    targetPlanetId: fleetDispatchBatches.targetPlanetId,
    orderIds: fleetDispatchBatches.orderIds
  }).from(fleetDispatchBatches)
    .where(sql`${fleetDispatchBatches.orderIds} ? ${seedOrder.id}`)
    .orderBy(asc(fleetDispatchBatches.id))
    .limit(1);
  const batch = normalizedBatch ?? legacyBatch;
  if (!batch
    || batch.actorId !== seedOrder.actorId
    || batch.kind !== "transfer"
    || batch.targetPlanetId !== seedOrder.targetPlanetId) {
    return [seedOrder.id];
  }
  const normalizedMembers = await tx.select({ orderId: fleetDispatchBatchOrders.orderId })
    .from(fleetDispatchBatchOrders)
    .where(eq(fleetDispatchBatchOrders.batchId, batch.id))
    .orderBy(asc(fleetDispatchBatchOrders.orderId));
  return [...new Set([
    seedOrder.id,
    ...batch.orderIds,
    ...normalizedMembers.map((member) => member.orderId)
  ])].sort();
}

export async function resolveTransfer(input: {
  db: Database;
  jobId: string;
  expectedLeaseUntil: Date;
  orderId: string;
  now: Date;
}): Promise<TransferResolution | null> {
  return input.db.orm.transaction(async (tx) => {
    // Reject stale workers before alliance or battle-window domain reads. The
    // locked read below remains the authoritative check after lock ordering.
    const [leasePeek] = await tx.select().from(dueJobs)
      .where(eq(dueJobs.id, input.jobId));
    const leaseBinding = { kind: "transfer", entityId: input.orderId };
    if (!hasCurrentJobLeaseFor(leasePeek, input.expectedLeaseUntil, input.now, leaseBinding)) return null;

    await lockAllianceGovernanceShared(tx);
    const admission=await prepareBattleWindowArrival(tx,input,"transfer");
    if(admission===null)return null;
    const admittedTarget=admission.targetPlanetId;
    const [admittedOrder] = await tx.select().from(fleetOrders)
      .where(eq(fleetOrders.id, input.orderId));
    if (!admittedOrder) throw new Error(`Fleet order not found: ${input.orderId}`);
    if (admittedOrder.kind !== "transfer") throw new Error(`Not a transfer order: ${admittedOrder.id}`);
    if(admittedOrder.targetPlanetId!==admittedTarget){await deferBattleJob(tx,input,undefined,leaseBinding);return null;}

    const memberOrderIds = await transferBatchMemberOrderIds(tx, admittedOrder);
    const runnableSiblingJob = and(
      inArray(dueJobs.status, ["scheduled", "resolving"]),
      or(eq(dueJobs.status, "scheduled"), lte(dueJobs.leaseUntil, input.now)),
      or(isNull(dueJobs.retryAfter), lte(dueJobs.retryAfter, input.now))
    );
    const candidates = await tx.select({ jobId: dueJobs.id, orderId: fleetOrders.id })
      .from(dueJobs)
      .innerJoin(fleetOrders, and(
        eq(fleetOrders.id, dueJobs.entityId),
        eq(fleetOrders.kind, dueJobs.kind)
      ))
      .where(and(
        textArrayIncludes(fleetOrders.id, memberOrderIds),
        or(eq(dueJobs.id, input.jobId), and(
          runnableSiblingJob,
          eq(dueJobs.kind, "transfer"),
          eq(dueJobs.dueAt, admittedOrder.dueAt),
          lte(dueJobs.dueAt, input.now),
          eq(fleetOrders.kind, "transfer"),
          eq(fleetOrders.actorId, admittedOrder.actorId),
          eq(fleetOrders.targetPlanetId, admittedOrder.targetPlanetId),
          eq(fleetOrders.dueAt, admittedOrder.dueAt),
          inArray(fleetOrders.status, ["scheduled", "resolving"])
        ))
      ))
      .orderBy(asc(dueJobs.id));
    const candidateJobIds = candidates.map((candidate) => candidate.jobId);
    const candidateOrderIds = [...new Set(candidates.map((candidate) => candidate.orderId))].sort();
    const lockedJobs = candidateJobIds.length === 0 ? [] : await tx.select().from(dueJobs)
      .where(textArrayIncludes(dueJobs.id, candidateJobIds))
      .orderBy(asc(dueJobs.id))
      .for("update");
    const lockedOrders = candidateOrderIds.length === 0 ? [] : await tx.select().from(fleetOrders)
      .where(textArrayIncludes(fleetOrders.id, candidateOrderIds))
      .orderBy(asc(fleetOrders.id))
      .for("update");
    const lockedSeedJob = lockedJobs.find((job) => job.id === input.jobId);
    if (!hasCurrentJobLeaseFor(lockedSeedJob, input.expectedLeaseUntil, input.now, leaseBinding)) return null;
    const orderById = new Map(lockedOrders.map((order) => [order.id, order]));
    const lockedSeedOrder = orderById.get(input.orderId);
    if (!lockedSeedOrder) return null;
    if (lockedSeedOrder.status === "resolved" || lockedSeedOrder.status === "failed") {
      await tx.update(dueJobs).set({ status: "resolved", leaseUntil: null })
        .where(eq(dueJobs.id, lockedSeedJob.id));
      return null;
    }

    const memberOrderIdSet = new Set(memberOrderIds);
    const cohort = lockedJobs.flatMap((job) => {
      const order = orderById.get(job.entityId);
      const siblingLeaseIsAvailable = job.status === "scheduled"
        || job.status === "resolving" && job.leaseUntil !== null && job.leaseUntil <= input.now;
      if (!order
        || !memberOrderIdSet.has(order.id)
        || job.kind !== "transfer"
        || job.entityId !== order.id
        || job.dueAt.getTime() !== admittedOrder.dueAt.getTime()
        || job.dueAt > input.now
        || job.retryAfter !== null && job.retryAfter > input.now
        || order.kind !== "transfer"
        || order.actorId !== admittedOrder.actorId
        || order.targetPlanetId !== admittedOrder.targetPlanetId
        || order.dueAt.getTime() !== admittedOrder.dueAt.getTime()
        || !["scheduled", "resolving"].includes(order.status)
        || job.id !== input.jobId && !siblingLeaseIsAvailable) {
        return [];
      }
      return [{ job, order }];
    });
    if (!cohort.some((row) => row.job.id === input.jobId)) return null;
    if (cohort.some((row) => row.order.targetPlanetId !== admittedTarget)) {
      await deferBattleJob(tx,input,undefined,leaseBinding);
      return null;
    }
    const fleetIds = cohort.map((row) => row.order.fleetId).sort();
    const fleetRows = await tx.select().from(fleets)
      .where(textArrayIncludes(fleets.id, fleetIds))
      .orderBy(asc(fleets.id))
      .for("update");
    const fleetById = new Map(fleetRows.map((fleet) => [fleet.id, fleet]));
    for (const { order } of cohort) {
      if (!fleetById.has(order.fleetId)) throw new Error(`Transfer fleet not found: ${order.fleetId}`);
    }
    const [target] = await tx.select().from(planets)
      .where(eq(planets.id, lockedSeedOrder.targetPlanetId))
      // Keep ownership stable without blocking other orders' FK KEY SHARE.
      .for("no key update");
    if (!target) throw new Error("Transfer state is incomplete");
    await lockAllianceOwnerRelation(tx, lockedSeedOrder.actorId, target.ownerId);

    const shielded = await originHasActiveShield(tx,target.id,input.now);
    const orderIds = cohort.map((row) => row.order.id);
    const jobIds = cohort.map((row) => row.job.id);
    if (target.ownerId !== lockedSeedOrder.actorId || shielded) {
      const [planetRows, systemRows, shieldedPlanetIds, travelSpeedMultiplierPpm] = await Promise.all([
        tx.select().from(planets).orderBy(asc(planets.systemId), asc(planets.id)),
        tx.select().from(systems).orderBy(asc(systems.id)),
        activeShieldPlanetIds(tx, input.now),
        readCommanderTravelSpeedMultiplier(tx, lockedSeedOrder.actorId)
      ]);
      await scheduleAutomaticFleetReturnsBatch(tx, {
        items: cohort.map(({ order }) => ({
          outboundOrder: order,
          fleet: { ...fleetById.get(order.fleetId)!, systemId: target.systemId },
          travelSpeedMultiplierPpm
        })),
        now: input.now,
        worldSnapshot: { planets: planetRows, systems: systemRows, shieldedPlanetIds }
      });
      await tx.update(fleetOrders).set({ status: "failed" })
        .where(textArrayIncludes(fleetOrders.id, orderIds));
      await tx.update(dueJobs).set({ status: "resolved", leaseUntil: null })
        .where(textArrayIncludes(dueJobs.id, jobIds));
      return shielded ? "shield-blocked" : "ownership-lost";
    }

    await tx.update(fleets).set({
      status: "idle",
      systemId: target.systemId,
      stationedPlanetId: target.id,
      currentTargetId: null,
      dueAt: null
    }).where(textArrayIncludes(fleets.id, fleetIds));
    await tx.update(fleetOrders).set({ status: "resolved" })
      .where(textArrayIncludes(fleetOrders.id, orderIds));
    await tx.update(dueJobs).set({ status: "resolved", leaseUntil: null })
      .where(textArrayIncludes(dueJobs.id, jobIds));
    for (const eventRows of chunks(fleetIds, 1_000)) {
      await tx.insert(outboxEvents).values(eventRows.map((fleetId) => ({
        id: createGameEventId(),
        type: "fleet.changed",
        entityId: fleetId,
        eventVersion: "fleet-changed-1",
        payload: { fleetId }
      })));
    }
    return "transferred";
  });
}
import {prepareBattleWindowArrival,deferBattleJob,hasCurrentJobLeaseFor} from './battle-windows.js';
