import {lockAllianceGovernanceShared,lockAllianceDiplomacyRelation,activeShieldPlanetIds,accrueLockedPlanetEconomy} from '@gofa/persistence';
import { createGameEventId } from "@gofa/persistence";
import { mothershipRules } from "@gofa/content/mothership-rules";
import { travelRules } from "@gofa/content/travel-rules";
import { resolveForcedReturnDestination, loseScanMissionResources } from "@gofa/domain";
import { buildCommanderReturnTravelPlan } from "@gofa/persistence";
import {
  dueJobs,
  fleetOrderLegs,
  fleetOrders,
  fleetShips,
  fleets,
  outboxEvents,
  planetEconomies,
  planetGarrisons,
  planets,
  players,
  scanMissions,
  appendScanMissionChangedEvent,
  systems,
  updateMissionReport,
  type Database
} from "@gofa/persistence";
import { and, asc, eq, inArray, lte, or, sql, type SQLWrapper } from "drizzle-orm";

export type ReturnResolution = "stationed" | "diverted" | "destroyed" | "harbor-preserved" | "shield-wait";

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

type ReturnCargoFleet = Pick<typeof fleets.$inferSelect, "id" | "cargoMetal" | "cargoGas" | "cargoCrystal">;
type ReturnCargoPlan = {
  inventory: { metal: number; gas: number; crystal: number };
  remainingByFleet: Array<{ fleetId: string; metal: number; gas: number; crystal: number }>;
  unloaded: { metal: number; gas: number; crystal: number };
};

function planReturnCargoUnload(
  economy: Pick<typeof planetEconomies.$inferSelect,
    "inventoryMetal" | "inventoryGas" | "inventoryCrystal" | "capacityMetal" | "capacityGas" | "capacityCrystal">,
  fleetRows: readonly ReturnCargoFleet[]
): ReturnCargoPlan {
  const inventory = {
    metal: economy.inventoryMetal,
    gas: economy.inventoryGas,
    crystal: economy.inventoryCrystal
  };
  const capacity = {
    metal: economy.capacityMetal,
    gas: economy.capacityGas,
    crystal: economy.capacityCrystal
  };
  const unloaded = { metal: 0, gas: 0, crystal: 0 };
  const remainingByFleet = fleetRows.map((fleet) => {
    const remaining = {
      fleetId: fleet.id,
      metal: fleet.cargoMetal,
      gas: fleet.cargoGas,
      crystal: fleet.cargoCrystal
    };
    for (const resource of ["metal", "gas", "crystal"] as const) {
      const available = Math.max(0, capacity[resource] - inventory[resource]);
      const amount = Math.min(remaining[resource], available);
      inventory[resource] += amount;
      unloaded[resource] += amount;
      remaining[resource] -= amount;
    }
    return remaining;
  });
  return { inventory, remainingByFleet, unloaded };
}

type ReturnTransaction = Parameters<Parameters<Database["orm"]["transaction"]>[0]>[0];

async function lockReturnLandingPlanets(tx: ReturnTransaction, actorId: string, targetId: string) {
  const needsDiversion = new Error("Return needs owned landing candidates");
  try {
    return await tx.transaction(async targetTx => {
      const [target] = await targetTx.select().from(planets)
        .where(eq(planets.id, targetId)).for("no key update");
      if (!target) throw new Error("Return landing planet is unavailable");
      const relation = await lockAllianceDiplomacyRelation(targetTx, actorId, target.ownerId);
      if (!["own", "alliance-member", "friendly"].includes(relation)) throw needsDiversion;
      return { planets: [target], relation };
    });
  } catch (cause) {
    if (cause !== needsDiversion) throw cause;
  }
  // Rolling back the savepoint releases its target/relation locks before
  // acquiring the full fallback set in the original global order. Keeping
  // the target lock here would invert that order and allow a lock cycle.
  const candidates = await tx.select().from(planets)
    .where(or(eq(planets.ownerId, actorId), eq(planets.id, targetId)))
    .orderBy(asc(planets.systemId), asc(planets.id)).for("no key update");
  const target = candidates.find(planet => planet.id === targetId);
  if (!target) throw new Error("Return landing planet is unavailable");
  return { planets: candidates, relation: await lockAllianceDiplomacyRelation(tx, actorId, target.ownerId) };
}

/**
 * A return cohort is every due carrier owned by one player that reaches the
 * same planet at the same instant.  Resolve the cohort in one transaction so
 * the fleet list can never expose a partially landed battle/recall group.
 */
export async function resolveReturnCohort(input: {
  db: Database;
  jobId: string;
  expectedLeaseUntil: Date;
  orderId: string;
  now: Date;
  afterReturnCohortAdmission?: () => void | Promise<void>;
}): Promise<ReturnResolution | null> {
  const leaseBinding = { kind: "return", entityId: input.orderId };
  return input.db.orm.transaction(async (tx) => {
    const [leasePeek] = await tx.select().from(dueJobs).where(eq(dueJobs.id, input.jobId));
    if (!hasCurrentJobLeaseFor(leasePeek, input.expectedLeaseUntil, input.now, leaseBinding)) return null;

    await lockAllianceGovernanceShared(tx);
    const admission = await prepareBattleWindowArrival(tx, input, "return");
    if (admission === null) return null;
    const admittedTarget = admission.targetPlanetId;
    await input.afterReturnCohortAdmission?.();

    const [admittedOrder] = await tx.select().from(fleetOrders)
      .where(eq(fleetOrders.id, input.orderId));
    if (!admittedOrder || admittedOrder.kind !== "return") {
      throw new Error(`Not a return order: ${input.orderId}`);
    }
    if (admittedOrder.targetPlanetId !== admittedTarget) {
      await deferBattleJob(tx, input, undefined, leaseBinding);
      return null;
    }
    const cohortPredicate = and(
      eq(dueJobs.kind, "return"),
      eq(fleetOrders.kind, "return"),
      eq(fleetOrders.actorId, admittedOrder.actorId),
      eq(fleetOrders.targetPlanetId, admittedOrder.targetPlanetId),
      eq(fleetOrders.dueAt, admittedOrder.dueAt),
      inArray(fleetOrders.status, ["scheduled", "resolving"]),
      inArray(dueJobs.status, ["scheduled", "resolving"]),
      lte(fleetOrders.dueAt, input.now)
    );
    const candidates = await tx.select({ jobId: dueJobs.id, orderId: fleetOrders.id })
      .from(dueJobs)
      .innerJoin(fleetOrders, and(
        eq(fleetOrders.id, dueJobs.entityId),
        eq(fleetOrders.kind, dueJobs.kind)
      ))
      .where(cohortPredicate)
      .orderBy(asc(dueJobs.id));
    // The seed is already bound by leasePeek and admittedOrder, and is checked
    // again under the row locks below. An OR(seed id) in the join forces reads
    // of every player's active returns before filtering to this one cohort.
    if (!candidates.some((row) => row.jobId === input.jobId)) {
      candidates.push({ jobId: input.jobId, orderId: input.orderId });
    }
    const candidateJobIds = candidates.map((row) => row.jobId);
    const candidateOrderIds = [...new Set(candidates.map((row) => row.orderId))].sort();
    const lockedJobs = await tx.select().from(dueJobs)
      .where(textArrayIncludes(dueJobs.id, candidateJobIds))
      .orderBy(asc(dueJobs.id))
      .for("update");
    const lockedOrders = await tx.select().from(fleetOrders)
      .where(textArrayIncludes(fleetOrders.id, candidateOrderIds))
      .orderBy(asc(fleetOrders.id))
      .for("update");
    const orderById = new Map(lockedOrders.map((order) => [order.id, order]));
    const lockedSeedJob = lockedJobs.find((job) => job.id === input.jobId);
    const lockedSeedOrder = orderById.get(input.orderId);
    if (!hasCurrentJobLeaseFor(lockedSeedJob, input.expectedLeaseUntil, input.now, leaseBinding)
      || !lockedSeedOrder) {
      return null;
    }
    if (["resolved", "failed"].includes(lockedSeedOrder.status)) {
      await tx.update(dueJobs).set({ status: "resolved", leaseUntil: null })
        .where(eq(dueJobs.id, lockedSeedJob.id));
      return null;
    }
    const cohort = lockedJobs.flatMap((job) => {
      const order = orderById.get(job.entityId);
      if (!order
        || job.kind !== "return"
        || order.kind !== "return"
        || order.actorId !== admittedOrder.actorId
        || order.targetPlanetId !== admittedOrder.targetPlanetId
        || order.dueAt.getTime() !== admittedOrder.dueAt.getTime()
        || !["scheduled", "resolving"].includes(order.status)
        || !["scheduled", "resolving"].includes(job.status)) {
        return [];
      }
      return [{ job, order }];
    });
    const lockedSeed = cohort.find((row) => row.job.id === input.jobId);
    if (!lockedSeed) return null;
    if (cohort.some((row) => row.order.targetPlanetId !== admittedTarget)) {
      await deferBattleJob(tx, input, undefined, leaseBinding);
      return null;
    }

    await tx.select({ id: players.id }).from(players)
      .where(eq(players.id, lockedSeed.order.actorId)).for("no key update");
    const fleetIds = cohort.map((row) => row.order.fleetId);
    const fleetRows = await tx.select().from(fleets)
      .where(textArrayIncludes(fleets.id, fleetIds))
      .orderBy(asc(fleets.id))
      .for("update");
    const fleetById = new Map(fleetRows.map((fleet) => [fleet.id, fleet]));
    for (const row of cohort) {
      if (!fleetById.has(row.order.fleetId)) throw new Error(`Return fleet not found: ${row.order.fleetId}`);
    }

    const harborRows = cohort.filter(({ order }) => {
      const fleet = fleetById.get(order.fleetId)!;
      return fleet.status === "docked" && fleet.harborOwnerId === order.actorId;
    });
    if (harborRows.length > 0) {
      const harborOrderIds = harborRows.map((row) => row.order.id);
      const harborJobIds = harborRows.map((row) => row.job.id);
      await tx.update(fleetOrders).set({ status: "failed" })
        .where(textArrayIncludes(fleetOrders.id, harborOrderIds));
      await tx.update(dueJobs).set({ status: "resolved", leaseUntil: null })
        .where(textArrayIncludes(dueJobs.id, harborJobIds));
    }
    const landingRows = cohort.filter((row) => !harborRows.includes(row));
    if (landingRows.length === 0) return "harbor-preserved";

    const { planets: lockedLandingRows, relation: targetRelation } = await lockReturnLandingPlanets(
      tx, lockedSeed.order.actorId, lockedSeed.order.targetPlanetId
    );
    const lockedLandingById = new Map(lockedLandingRows.map((planet) => [planet.id, planet]));
    const targetSnapshot = lockedLandingById.get(lockedSeed.order.targetPlanetId);
    if (!targetSnapshot) throw new Error("Return landing planet is unavailable");
    // A planetary shield rejects hostile arrivals, not an authorized return.
    // Keeping the original friendly destination also keeps one battle cohort
    // on one route instead of diverting subsets as their jobs are retried.
    const canLandAtTarget = ["own", "alliance-member", "friendly"].includes(targetRelation);
    // A friendly landing needs only the locked destination, not the entire
    // starmap. Keep the existing player/fleet/planet lock order; load routing
    // data only when a lost destination actually requires a diversion.
    const systemRows = canLandAtTarget ? []
      : await tx.select().from(systems).orderBy(asc(systems.id));
    const systemById = new Map(systemRows.map((system) => [system.id, system]));
    const targetSystem = systemById.get(targetSnapshot.systemId);
    if (!canLandAtTarget && !targetSystem) throw new Error("Return target system is unavailable");
    const shielded = canLandAtTarget ? new Set<string>() : await activeShieldPlanetIds(tx, input.now);
    const lockedOwnedPlanetIds = new Set(lockedLandingRows
      .filter((planet) => planet.ownerId === lockedSeed.order.actorId)
      .map((planet) => planet.id));
    const owned = lockedLandingRows.filter((planet) => lockedOwnedPlanetIds.has(planet.id));
    const landingJobIds = landingRows.map((row) => row.job.id);
    if (!canLandAtTarget && owned.length > 0 && owned.every((planet) => shielded.has(planet.id))) {
      const retryAt = new Date(input.now.getTime() + 30_000);
      await tx.update(dueJobs).set({
        status: "scheduled",
        leaseUntil: null,
        dueAt: retryAt,
        retryAfter: null,
        attempts: 0
      }).where(textArrayIncludes(dueJobs.id, landingJobIds));
      return "shield-wait";
    }

    const destination = canLandAtTarget
      ? { kind: "return" as const, destinationPlanetId: targetSnapshot.id }
      : resolveForcedReturnDestination({
          ownerId: lockedSeed.order.actorId,
          originPlanetId: lockedSeed.order.targetPlanetId,
          currentPosition: { x: targetSystem!.x, y: targetSystem!.y },
          planets: lockedLandingRows.map((planet) => {
            const system = systemById.get(planet.systemId)!;
            const isLockedOwned = lockedOwnedPlanetIds.has(planet.id);
            return {
              id: planet.id,
              ownerId: isLockedOwned ? lockedSeed.order.actorId : planet.ownerId === lockedSeed.order.actorId ? null : planet.ownerId,
              x: system.x,
              y: system.y,
              isEligible: isLockedOwned && !shielded.has(planet.id)
            };
          })
        });
    const landingOrderIds = landingRows.map((row) => row.order.id);
    const landingFleetIds = landingRows.map((row) => row.order.fleetId);
    const landingFleets = landingRows.map((row) => fleetById.get(row.order.fleetId)!);

    if (destination.kind === "soft_destroy") {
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
      }).where(textArrayIncludes(fleets.id, landingFleetIds));
      await tx.delete(fleetShips).where(textArrayIncludes(fleetShips.fleetId, landingFleetIds));
      await tx.update(fleetOrders).set({ status: "failed" })
        .where(textArrayIncludes(fleetOrders.id, landingOrderIds));
      await tx.update(dueJobs).set({ status: "resolved", leaseUntil: null })
        .where(textArrayIncludes(dueJobs.id, landingJobIds));
      const missions = await tx.select().from(scanMissions).where(and(
        textArrayIncludes(scanMissions.fleetId, landingFleetIds),
        eq(scanMissions.status, "returning")
      )).orderBy(asc(scanMissions.id)).for("update");
      for (const mission of missions) {
        const rewardOutcome = loseScanMissionResources(mission.rewardOutcome);
        await tx.update(scanMissions).set({
          status: "failed",
          terminalAt: input.now,
          reservationStatus: "invalidated",
          rewardOutcome
        }).where(eq(scanMissions.id, mission.id));
        await updateMissionReport(tx, {
          missionId: mission.id,
          status: "failed",
          updatedAt: input.now,
          rewardOutcome
        });
        await appendScanMissionChangedEvent(tx, mission.id, input.now);
      }
      for (const rows of chunks(landingFleetIds, 500)) {
        await tx.insert(outboxEvents).values(rows.map((fleetId) => ({
          id: createGameEventId(),
          type: "fleet.changed",
          entityId: fleetId,
          eventVersion: "fleet-changed-1",
          payload: { fleetId }
        })));
      }
      return "destroyed";
    }

    if (destination.destinationPlanetId !== lockedSeed.order.targetPlanetId) {
      const plan = await buildCommanderReturnTravelPlan(tx, lockedSeed.order.actorId, {
        currentPosition: { systemId: targetSnapshot.systemId, x: targetSystem!.x, y: targetSystem!.y },
        targetPlanetId: destination.destinationPlanetId,
        systems: systemRows,
        planets: await tx.select({ id: planets.id, systemId: planets.systemId }).from(planets)
          .orderBy(asc(planets.systemId), asc(planets.id)),
        travelRules,
        returnSpeedMultiplier: mothershipRules.forcedReturnSpeedMultiplier
      });
      const dueAt = new Date(input.now.getTime() + plan.totalDurationMs);
      await tx.delete(fleetOrderLegs).where(textArrayIncludes(fleetOrderLegs.orderId, landingOrderIds));
      const legRows = landingOrderIds.flatMap((orderId) => plan.legs.map((leg, sequence) => ({
        orderId,
        sequence,
        mode: leg.mode,
        fromSystemId: leg.fromSystemId,
        toSystemId: leg.toSystemId,
        viaPlanetId: leg.viaPlanetId,
        durationMs: leg.durationMs,
        startProgressPpm: Math.round(leg.startProgress * 1_000_000),
        endProgressPpm: Math.round(leg.endProgress * 1_000_000)
      })));
      for (const rows of chunks(legRows, 1_000)) await tx.insert(fleetOrderLegs).values(rows);
      await tx.update(fleetOrders).set({
        originPlanetId: targetSnapshot.id,
        targetPlanetId: destination.destinationPlanetId,
        submittedAt: input.now,
        dueAt,
        status: "scheduled"
      }).where(textArrayIncludes(fleetOrders.id, landingOrderIds));
      await tx.update(fleets).set({
        status: "traveling",
        systemId: targetSnapshot.systemId,
        stationedPlanetId: null,
        currentTargetId: destination.destinationPlanetId,
        dueAt
      }).where(textArrayIncludes(fleets.id, landingFleetIds));
      await tx.update(dueJobs).set({
        status: "scheduled",
        leaseUntil: null,
        dueAt,
        retryAfter: null,
        attempts: 0
      }).where(textArrayIncludes(dueJobs.id, landingJobIds));
      for (const rows of chunks(landingFleetIds, 500)) {
        await tx.insert(outboxEvents).values(rows.map((fleetId) => ({
          id: createGameEventId(),
          type: "fleet.changed",
          entityId: fleetId,
          eventVersion: "fleet-changed-1",
          payload: { fleetId }
        })));
      }
      return "diverted";
    }

    const cargoSpyDrones = landingFleets.reduce((sum, fleet) => sum + fleet.cargoSpyDrones, 0);
    const hasResourceCargo = landingFleets.some((fleet) => fleet.cargoMetal + fleet.cargoGas + fleet.cargoCrystal > 0);
    const unloadAtOwnedTarget = targetRelation === "own";
    let cargoPlan: ReturnCargoPlan | null = null;
    if (unloadAtOwnedTarget && hasResourceCargo) {
      const economy = await accrueLockedPlanetEconomy(tx, targetSnapshot.id, input.now);
      if (economy.ownerId !== lockedSeed.order.actorId) {
        throw new Error(`Return landing economy is unavailable: ${targetSnapshot.id}`);
      }
      // Fleet ids were locked in ascending order. Use the same stable order to
      // decide which carrier fills the last available unit in a shared cohort.
      const orderedFleets = [...landingFleets].sort((left, right) => left.id.localeCompare(right.id));
      cargoPlan = planReturnCargoUnload(economy, orderedFleets);
      if (cargoPlan.unloaded.metal + cargoPlan.unloaded.gas + cargoPlan.unloaded.crystal > 0) {
        await tx.update(planetEconomies).set({
          inventoryMetal: cargoPlan.inventory.metal,
          inventoryGas: cargoPlan.inventory.gas,
          inventoryCrystal: cargoPlan.inventory.crystal,
          stateVersion: sql`${planetEconomies.stateVersion} + 1`
        }).where(and(
          eq(planetEconomies.planetId, targetSnapshot.id),
          eq(planetEconomies.ownerId, lockedSeed.order.actorId)
        ));
      }
    }
    if (unloadAtOwnedTarget && cargoSpyDrones > 0) {
      const [garrison] = await tx.select().from(planetGarrisons)
        .where(eq(planetGarrisons.planetId, targetSnapshot.id)).for("update");
      if (garrison) {
        await tx.update(planetGarrisons).set({
          spyDrones: sql`${planetGarrisons.spyDrones} + ${cargoSpyDrones}`
        }).where(eq(planetGarrisons.planetId, targetSnapshot.id));
      } else {
        await tx.insert(planetGarrisons).values({
          planetId: targetSnapshot.id,
          troops: 0,
          spyDrones: cargoSpyDrones
        });
      }
    }
    const unloadedResourceTotal = cargoPlan
      ? cargoPlan.unloaded.metal + cargoPlan.unloaded.gas + cargoPlan.unloaded.crystal
      : 0;
    if (unloadedResourceTotal + (unloadAtOwnedTarget ? cargoSpyDrones : 0) > 0) {
      await tx.insert(outboxEvents).values({
        id: createGameEventId(),
        type: "planet.changed",
        entityId: targetSnapshot.id,
        eventVersion: "planet-changed-1",
        payload: { planetId: targetSnapshot.id }
      });
    }
    const remainingByFleet = new Map(cargoPlan?.remainingByFleet.map((row) => [row.fleetId, row]) ?? []);
    for (const fleetBatch of chunks(landingFleets, 500)) {
      const rows = sql.join(fleetBatch.map((fleet) => {
        const remaining = remainingByFleet.get(fleet.id);
        return sql`(
          ${fleet.id}::text,
          ${remaining?.metal ?? fleet.cargoMetal}::integer,
          ${remaining?.gas ?? fleet.cargoGas}::integer,
          ${remaining?.crystal ?? fleet.cargoCrystal}::integer,
          ${unloadAtOwnedTarget ? 0 : fleet.cargoSpyDrones}::integer
        )`;
      }), sql`, `);
      await tx.execute(sql`
        update fleets as fleet set
          status = 'idle',
          system_id = ${targetSnapshot.systemId},
          stationed_planet_id = ${targetSnapshot.id},
          cargo_metal = landed.cargo_metal,
          cargo_gas = landed.cargo_gas,
          cargo_crystal = landed.cargo_crystal,
          cargo_spy_drones = landed.cargo_spy_drones,
          current_target_id = null,
          due_at = null
        from (values ${rows}) as landed(id, cargo_metal, cargo_gas, cargo_crystal, cargo_spy_drones)
        where fleet.id = landed.id
      `);
    }
    await tx.update(fleetOrders).set({ status: "resolved" })
      .where(textArrayIncludes(fleetOrders.id, landingOrderIds));
    await tx.update(dueJobs).set({ status: "resolved", leaseUntil: null })
      .where(textArrayIncludes(dueJobs.id, landingJobIds));
    for (const rows of chunks(landingFleetIds, 500)) {
      await tx.insert(outboxEvents).values(rows.map((fleetId) => ({
        id: createGameEventId(),
        type: "fleet.changed",
        entityId: fleetId,
        eventVersion: "fleet-changed-1",
        payload: { fleetId }
      })));
    }
    const missions = await tx.select().from(scanMissions).where(and(
      textArrayIncludes(scanMissions.fleetId, landingFleetIds),
      eq(scanMissions.status, "returning")
    )).orderBy(asc(scanMissions.id)).for("update");
    if (missions.length > 0) {
      await tx.update(scanMissions).set({
        status: "completed",
        completedAt: input.now,
        terminalAt: input.now,
        completesAt: input.now
      }).where(textArrayIncludes(scanMissions.id, missions.map((mission) => mission.id)));
      for (const mission of missions) {
        await updateMissionReport(tx, {
          missionId: mission.id,
          status: "completed",
          updatedAt: input.now,
          rewardOutcome: mission.rewardOutcome
        });
        await appendScanMissionChangedEvent(tx, mission.id, input.now);
      }
    }
    return "stationed";
  });
}

export async function resolveReturn(input: {
  db: Database;
  jobId: string;
  expectedLeaseUntil: Date;
  orderId: string;
  now: Date;
  afterReturnRoutingSnapshot?: () => void | Promise<void>;
}): Promise<ReturnResolution | null> {
  return input.db.orm.transaction(async (tx) => {
    // Reject stale workers before battle-window admission or any other domain
    // access. The locked read below protects the actual settlement.
    const [leasePeek] = await tx.select().from(dueJobs)
      .where(eq(dueJobs.id, input.jobId));
    const leaseBinding = { kind: "return", entityId: input.orderId };
    if (!hasCurrentJobLeaseFor(leasePeek, input.expectedLeaseUntil, input.now, leaseBinding)) return null;

    await lockAllianceGovernanceShared(tx);
    const admission=await prepareBattleWindowArrival(tx,input,"return");
    if(admission===null)return null;
    const admittedTarget=admission.targetPlanetId;
    const [job] = await tx
      .select()
      .from(dueJobs)
      .where(eq(dueJobs.id, input.jobId))
      .for("update");
    if (!hasCurrentJobLeaseFor(job, input.expectedLeaseUntil, input.now, leaseBinding)) return null;

    const [order] = await tx
      .select()
      .from(fleetOrders)
      .where(eq(fleetOrders.id, input.orderId))
      .for("update");
    if (!order) throw new Error(`Fleet order not found: ${input.orderId}`);
    if(order.targetPlanetId!==admittedTarget){await deferBattleJob(tx,input,undefined,leaseBinding);return null;}
    if (order.kind !== "return") throw new Error(`Not a return order: ${order.id}`);
    if (order.status === "resolved" || order.status === "failed") {
      await tx
        .update(dueJobs)
        .set({ status: "resolved", leaseUntil: null })
        .where(eq(dueJobs.id, job.id));
      return null;
    }

    // Planet gains are serialized by the player's row during occupation. Keep
    // that guard while locking the much smaller set of current landing
    // candidates so a concurrent gain cannot turn a real return into a soft
    // destroy, and a concurrent loss/shield change cannot invalidate the
    // selected destination after routing.
    await tx.select({ id: players.id }).from(players)
      .where(eq(players.id, order.actorId)).for("no key update");
    const [fleet] = await tx
      .select()
      .from(fleets)
      .where(eq(fleets.id, order.fleetId))
      .for("update");
    if (!fleet) throw new Error("Return state is incomplete");

    if (fleet.status === "docked" && fleet.harborOwnerId === order.actorId) {
      await tx.update(fleetOrders).set({ status: "failed" }).where(eq(fleetOrders.id, order.id));
      await tx.update(dueJobs).set({ status: "resolved", leaseUntil: null })
        .where(eq(dueJobs.id, job.id));
      return "harbor-preserved";
    }

    await input.afterReturnRoutingSnapshot?.();
    const { planets: lockedLandingRows, relation: targetRelation } = await lockReturnLandingPlanets(
      tx, order.actorId, order.targetPlanetId
    );
    const lockedLandingById = new Map(lockedLandingRows.map((planet) => [planet.id, planet]));
    const targetSnapshot = lockedLandingById.get(order.targetPlanetId);
    if (!targetSnapshot) throw new Error("Return landing planet is unavailable");

    const canLandAtTarget = ["own", "alliance-member", "friendly"].includes(targetRelation);
    // A friendly landing needs only the locked destination, not the entire
    // starmap. Keep the existing player/fleet/planet lock order; load routing
    // data only when a lost destination actually requires a diversion.
    const systemRows = canLandAtTarget ? []
      : await tx.select().from(systems).orderBy(asc(systems.id));
    const systemById = new Map(systemRows.map((system) => [system.id, system]));
    const targetSystem = systemById.get(targetSnapshot.systemId);
    if (!canLandAtTarget && !targetSystem) throw new Error("Return target system is unavailable");
    const shielded = canLandAtTarget ? new Set<string>() : await activeShieldPlanetIds(tx, input.now);
    const lockedOwnedPlanetIds = new Set(lockedLandingRows
      .filter((planet) => planet.ownerId === order.actorId)
      .map((planet) => planet.id));
    const owned = lockedLandingRows.filter((planet) => lockedOwnedPlanetIds.has(planet.id));
    if (!canLandAtTarget && owned.length>0 && owned.every(p=>shielded.has(p.id))) {
      // Temporary shield closure must never turn a valid owner into asset loss.
      const retryAt=new Date(input.now.getTime()+30000);
      await tx.update(dueJobs).set({status:"scheduled",leaseUntil:null,dueAt:retryAt,retryAfter:null,attempts:0}).where(eq(dueJobs.id,job.id));
      return "shield-wait";
    }
    const destination = canLandAtTarget
      ? { kind: "return" as const, destinationPlanetId: targetSnapshot.id }
      : resolveForcedReturnDestination({
          ownerId: order.actorId,
          originPlanetId: order.targetPlanetId,
          currentPosition: { x: targetSystem!.x, y: targetSystem!.y },
          planets: lockedLandingRows.map((planet) => {
            const system = systemById.get(planet.systemId)!;
            const isLockedOwned = lockedOwnedPlanetIds.has(planet.id);
            return {
              id: planet.id,
              ownerId: isLockedOwned ? order.actorId : planet.ownerId === order.actorId ? null : planet.ownerId,
              x: system.x,
              y: system.y,
              isEligible: isLockedOwned && !shielded.has(planet.id)
            };
          })
        });
    if (destination.kind === "soft_destroy") {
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
      await tx.update(fleetOrders).set({ status: "failed" }).where(eq(fleetOrders.id, order.id));
      await tx.update(dueJobs).set({ status: "resolved", leaseUntil: null })
        .where(eq(dueJobs.id, job.id));
      const [mission] = await tx.select().from(scanMissions).where(and(
        eq(scanMissions.fleetId, fleet.id),
        eq(scanMissions.status, "returning")
      )).for("update");
      if (mission) {
        const rewardOutcome = loseScanMissionResources(mission.rewardOutcome);
        await tx.update(scanMissions).set({
          status: "failed",
          terminalAt: input.now,
          reservationStatus: "invalidated",
          rewardOutcome
        }).where(eq(scanMissions.id, mission.id));
        await updateMissionReport(tx, {
          missionId: mission.id,
          status: "failed",
          updatedAt: input.now,
          rewardOutcome
        });
        await appendScanMissionChangedEvent(tx, mission.id, input.now);
      }
      await tx.insert(outboxEvents).values({
        id: createGameEventId(),
        type: "fleet.changed",
        entityId: fleet.id,
        eventVersion: "fleet-changed-1",
        payload: { fleetId: fleet.id }
      });
      return "destroyed";
    }

    if (destination.destinationPlanetId !== order.targetPlanetId) {
      const plan = await buildCommanderReturnTravelPlan(tx, fleet.ownerId, {
        currentPosition: { systemId: targetSnapshot.systemId, x: targetSystem!.x, y: targetSystem!.y },
        targetPlanetId: destination.destinationPlanetId,
        systems: systemRows,
        planets: await tx.select({ id: planets.id, systemId: planets.systemId }).from(planets)
          .orderBy(asc(planets.systemId), asc(planets.id)),
        travelRules,
        returnSpeedMultiplier: mothershipRules.forcedReturnSpeedMultiplier
      });
      const dueAt = new Date(input.now.getTime() + plan.totalDurationMs);
      await tx.delete(fleetOrderLegs).where(eq(fleetOrderLegs.orderId, order.id));
      await tx.insert(fleetOrderLegs).values(plan.legs.map((leg, sequence) => ({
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
        originPlanetId: targetSnapshot.id,
        targetPlanetId: destination.destinationPlanetId,
        submittedAt: input.now,
        dueAt,
        status: "scheduled"
      }).where(eq(fleetOrders.id, order.id));
      await tx.update(fleets).set({
        status: "traveling",
        systemId: targetSnapshot.systemId,
        stationedPlanetId: null,
        currentTargetId: destination.destinationPlanetId,
        dueAt
      }).where(eq(fleets.id, fleet.id));
      await tx.update(dueJobs).set({ status: "scheduled", leaseUntil: null, dueAt, retryAfter: null, attempts: 0 })
        .where(eq(dueJobs.id, job.id));
      await tx.insert(outboxEvents).values({
        id: createGameEventId(),
        type: "fleet.changed",
        entityId: fleet.id,
        eventVersion: "fleet-changed-1",
        payload: { fleetId: fleet.id }
      });
      return "diverted";
    }

    const target = targetSnapshot;

    const unloadAtOwnedTarget = targetRelation === "own";
    let cargoPlan: ReturnCargoPlan | null = null;
    if (unloadAtOwnedTarget && fleet.cargoMetal + fleet.cargoGas + fleet.cargoCrystal > 0) {
      const economy = await accrueLockedPlanetEconomy(tx, target.id, input.now);
      if (economy.ownerId !== order.actorId) {
        throw new Error(`Return landing economy is unavailable: ${target.id}`);
      }
      cargoPlan = planReturnCargoUnload(economy, [fleet]);
      if (cargoPlan.unloaded.metal + cargoPlan.unloaded.gas + cargoPlan.unloaded.crystal > 0) {
        await tx.update(planetEconomies).set({
          inventoryMetal: cargoPlan.inventory.metal,
          inventoryGas: cargoPlan.inventory.gas,
          inventoryCrystal: cargoPlan.inventory.crystal,
          stateVersion: sql`${planetEconomies.stateVersion} + 1`
        }).where(and(
          eq(planetEconomies.planetId, target.id),
          eq(planetEconomies.ownerId, order.actorId)
        ));
      }
    }
    if (unloadAtOwnedTarget && fleet.cargoSpyDrones > 0) {
      const [garrison] = await tx.select().from(planetGarrisons)
        .where(eq(planetGarrisons.planetId, target.id)).for("update");
      if (garrison) {
        await tx.update(planetGarrisons).set({
          spyDrones: sql`${planetGarrisons.spyDrones} + ${fleet.cargoSpyDrones}`
        }).where(eq(planetGarrisons.planetId, target.id));
      } else {
        await tx.insert(planetGarrisons).values({
          planetId: target.id,
          troops: 0,
          spyDrones: fleet.cargoSpyDrones
        });
      }
    }
    const unloadedResourceTotal = cargoPlan
      ? cargoPlan.unloaded.metal + cargoPlan.unloaded.gas + cargoPlan.unloaded.crystal
      : 0;
    if (unloadedResourceTotal + (unloadAtOwnedTarget ? fleet.cargoSpyDrones : 0) > 0) {
      await tx.insert(outboxEvents).values({
        id: createGameEventId(),
        type: "planet.changed",
        entityId: target.id,
        eventVersion: "planet-changed-1",
        payload: { planetId: target.id }
      });
    }
    const remainingCargo = cargoPlan?.remainingByFleet[0];
    await tx
      .update(fleets)
      .set({
        status: "idle",
        systemId: target.systemId,
        stationedPlanetId: target.id,
        cargoMetal: remainingCargo?.metal ?? fleet.cargoMetal,
        cargoGas: remainingCargo?.gas ?? fleet.cargoGas,
        cargoCrystal: remainingCargo?.crystal ?? fleet.cargoCrystal,
        cargoSpyDrones: unloadAtOwnedTarget ? 0 : fleet.cargoSpyDrones,
        currentTargetId: null,
        dueAt: null
      })
      .where(eq(fleets.id, fleet.id));
    await tx
      .update(fleetOrders)
      .set({ status: "resolved" })
      .where(eq(fleetOrders.id, order.id));
    await tx.insert(outboxEvents).values({
      id: createGameEventId(),
      type: "fleet.changed",
      entityId: fleet.id,
      eventVersion: "fleet-changed-1",
      payload: { fleetId: fleet.id }
    });
    await tx
      .update(dueJobs)
      .set({ status: "resolved", leaseUntil: null })
      .where(eq(dueJobs.id, job.id));
    const [mission] = await tx.select().from(scanMissions).where(and(
      eq(scanMissions.fleetId, fleet.id),
      eq(scanMissions.status, "returning")
    )).for("update");
    if (mission) {
      await tx.update(scanMissions).set({
        status: "completed",
        completedAt: input.now,
        terminalAt: input.now,
        completesAt: input.now
      }).where(eq(scanMissions.id, mission.id));
      await updateMissionReport(tx, {
        missionId: mission.id,
        status: "completed",
        updatedAt: input.now,
        rewardOutcome: mission.rewardOutcome
      });
      await appendScanMissionChangedEvent(tx, mission.id, input.now);
    }
    return "stationed";
  });
}
import {prepareBattleWindowArrival,deferBattleJob,hasCurrentJobLeaseFor} from './battle-windows.js';
