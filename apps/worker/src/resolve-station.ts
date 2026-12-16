import { createGameEventId } from "@gofa/persistence";
import {activeShieldPlanetIds,lockAllianceGovernanceShared,originHasActiveShield,readCommanderTravelSpeedMultiplier} from '@gofa/persistence';
import {
  dueJobs,
  fleetOrders,
  fleets,
  lockAllianceDiplomacyRelation,
  outboxEvents,
  planets,
  scheduleAutomaticFleetReturnsBatch,
  systems,
  type Database
} from "@gofa/persistence";
import { and, asc, eq, inArray, isNull, lte, ne, or, sql, type SQLWrapper } from "drizzle-orm";

export type StationResolution = "stationed" | "relation-lost" | "shield-blocked";

function textArrayIncludes(column: SQLWrapper, values: readonly string[]) {
  return values.length === 0 ? sql`false` : sql`${column} = any(${sql.param([...values])}::text[])`;
}

export async function resolveStation(input: {
  db: Database;
  jobId: string;
  expectedLeaseUntil: Date;
  orderId: string;
  now: Date;
}): Promise<StationResolution | null> {
  return input.db.orm.transaction(async (tx) => {
    // Reject stale workers before alliance or battle-window domain reads. The
    // locked read below remains the authoritative check after lock ordering.
    const [leasePeek] = await tx.select().from(dueJobs)
      .where(eq(dueJobs.id, input.jobId));
    const leaseBinding = { kind: "station", entityId: input.orderId };
    if (!hasCurrentJobLeaseFor(leasePeek, input.expectedLeaseUntil, input.now, leaseBinding)) return null;

    await lockAllianceGovernanceShared(tx);
    const admission=await prepareBattleWindowArrival(tx,input,"station");
    if(admission===null)return null;
    const admittedTarget=admission.targetPlanetId;
    const [admittedOrder] = await tx.select().from(fleetOrders)
      .where(eq(fleetOrders.id, input.orderId));
    if (!admittedOrder || admittedOrder.kind !== "station") throw new Error(`Not a station order: ${input.orderId}`);
    if(admittedOrder.targetPlanetId!==admittedTarget){await deferBattleJob(tx,input,undefined,leaseBinding);return null;}

    // The scheduler leases one representative per battle target. Resolving
    // just that carrier makes a 279-carrier arrival wait for 279 poll rounds.
    // Land due siblings with identical actor/target/time under the same target
    // admission, retaining each order's independent terminal record.
    const candidates = await tx.select({ jobId: dueJobs.id, orderId: fleetOrders.id })
      .from(dueJobs)
      .innerJoin(fleetOrders, and(eq(fleetOrders.id, dueJobs.entityId), eq(fleetOrders.kind, dueJobs.kind)))
      .where(and(
        ne(dueJobs.id, input.jobId),
        eq(dueJobs.kind, "station"), eq(fleetOrders.kind, "station"),
        eq(fleetOrders.actorId, admittedOrder.actorId),
        eq(fleetOrders.targetPlanetId, admittedTarget),
        eq(fleetOrders.dueAt, admittedOrder.dueAt), eq(dueJobs.dueAt, admittedOrder.dueAt),
        inArray(fleetOrders.status, ["scheduled", "resolving"]),
        inArray(dueJobs.status, ["scheduled", "resolving"]),
        or(eq(dueJobs.status, "scheduled"), lte(dueJobs.leaseUntil, input.now)),
        or(isNull(dueJobs.retryAfter), lte(dueJobs.retryAfter, input.now)),
        lte(dueJobs.dueAt, input.now)
      ))
      .orderBy(asc(dueJobs.id))
      .limit(999);
    candidates.push({ jobId: input.jobId, orderId: input.orderId });
    const lockedJobs = await tx.select().from(dueJobs)
      .where(textArrayIncludes(dueJobs.id, candidates.map(row => row.jobId)))
      .orderBy(asc(dueJobs.id)).for("update");
    const lockedOrders = await tx.select().from(fleetOrders)
      .where(textArrayIncludes(fleetOrders.id, candidates.map(row => row.orderId)))
      .orderBy(asc(fleetOrders.id)).for("update");
    const job = lockedJobs.find(row => row.id === input.jobId);
    if (!hasCurrentJobLeaseFor(job, input.expectedLeaseUntil, input.now, leaseBinding)) return null;
    const ordersById = new Map(lockedOrders.map(order => [order.id, order]));
    const order = ordersById.get(input.orderId);
    if (!order) return null;
    if (order.status === "resolved" || order.status === "failed") {
      await tx.update(dueJobs).set({ status: "resolved", leaseUntil: null }).where(eq(dueJobs.id, job.id));
      return null;
    }
    const cohort = lockedJobs.flatMap(candidateJob => {
      const candidate = ordersById.get(candidateJob.entityId);
      const available = candidateJob.status === "scheduled"
        || candidateJob.status === "resolving" && candidateJob.leaseUntil !== null && candidateJob.leaseUntil <= input.now;
      if (!candidate || candidate.kind !== "station" || candidateJob.kind !== "station"
        || candidate.actorId !== admittedOrder.actorId || candidate.targetPlanetId !== admittedTarget
        || candidate.dueAt.getTime() !== admittedOrder.dueAt.getTime()
        || candidateJob.dueAt.getTime() !== admittedOrder.dueAt.getTime()
        || candidateJob.dueAt > input.now || candidateJob.retryAfter !== null && candidateJob.retryAfter > input.now
        || !["scheduled", "resolving"].includes(candidate.status)
        || candidateJob.id !== input.jobId && !available) return [];
      return [{ job: candidateJob, order: candidate }];
    });
    if (!cohort.some(row => row.job.id === input.jobId)) return null;
    const fleetIds = cohort.map(row => row.order.fleetId).sort();
    const orderIds = cohort.map(row => row.order.id);
    const jobIds = cohort.map(row => row.job.id);

    const fleetRows = await tx.select().from(fleets).where(textArrayIncludes(fleets.id, fleetIds))
      .orderBy(asc(fleets.id)).for("update");
    const fleetById = new Map(fleetRows.map(fleet => [fleet.id, fleet]));
    for (const member of cohort) {
      const fleet = fleetById.get(member.order.fleetId);
      if (!fleet || fleet.ownerId !== member.order.actorId || fleet.status !== "traveling") {
        throw new Error(`Station fleet state is incomplete: ${member.order.fleetId}`);
      }
    }
    const [target] = await tx.select().from(planets).where(eq(planets.id, admittedTarget)).for("no key update");
    if (!target) throw new Error("Station target is missing");

    const relation = await lockAllianceDiplomacyRelation(tx, order.actorId, target.ownerId);
    const canStation = relation === "alliance-member" || relation === "friendly";
    const shielded = await originHasActiveShield(tx,target.id,input.now);
    if (!canStation || shielded) {
      const [planetRows, systemRows, shieldedPlanetIds, travelSpeedMultiplierPpm] = await Promise.all([
        tx.select().from(planets).orderBy(asc(planets.systemId), asc(planets.id)),
        tx.select().from(systems).orderBy(asc(systems.id)),
        activeShieldPlanetIds(tx, input.now),
        readCommanderTravelSpeedMultiplier(tx, order.actorId)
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
      await tx.update(fleetOrders).set({ status: "failed" }).where(textArrayIncludes(fleetOrders.id, orderIds));
      await tx.update(dueJobs).set({ status: "resolved", leaseUntil: null }).where(textArrayIncludes(dueJobs.id, jobIds));
      return shielded ? "shield-blocked" : "relation-lost";
    }
    await tx.update(fleets).set({
      status: "idle",
      systemId: target.systemId,
      stationedPlanetId: target.id,
      currentTargetId: null,
      dueAt: null
    }).where(textArrayIncludes(fleets.id, fleetIds));
    await tx.update(fleetOrders).set({ status: "resolved" }).where(textArrayIncludes(fleetOrders.id, orderIds));
    await tx.insert(outboxEvents).values(fleetIds.map(fleetId => ({
      id: createGameEventId(),
      type: "fleet.changed",
      entityId: fleetId,
      eventVersion: "fleet-changed-1",
      payload: { fleetId }
    })));
    await tx
      .update(dueJobs)
      .set({ status: "resolved", leaseUntil: null })
      .where(textArrayIncludes(dueJobs.id, jobIds));
    return "stationed";
  });
}
import {prepareBattleWindowArrival,deferBattleJob,hasCurrentJobLeaseFor} from './battle-windows.js';
