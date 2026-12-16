import { createGameEventId } from "@gofa/persistence";
import {lockAllianceGovernanceShared,originHasActiveShield} from '@gofa/persistence';
import { randomUUID } from "node:crypto";
import { TransportReportSchema } from "@gofa/contracts";
import {
  eq,
  sql
} from "drizzle-orm";
import {
  dueJobs,
  accrueLockedPlanetEconomy,
  fleetOrders,
  fleets,
  lockAllianceDiplomacyRelation,
  outboxEvents,
  planetEconomies,
  planetGarrisons,
  planets,
  reportParticipants,
  reports,
  scheduleAutomaticFleetReturn,
  type Database
} from "@gofa/persistence";

export type TransportResolution = "delivered" | "permission-lost" | "capacity-blocked";

export async function resolveTransport(input: {
  db: Database;
  jobId: string;
  expectedLeaseUntil: Date;
  orderId: string;
  now: Date;
}): Promise<TransportResolution | null> {
  return input.db.orm.transaction(async (tx) => {
    // Reject stale workers before alliance or battle-window domain reads. The
    // locked read below remains the authoritative check after lock ordering.
    const [leasePeek] = await tx.select().from(dueJobs)
      .where(eq(dueJobs.id, input.jobId));
    const leaseBinding = { kind: "transport", entityId: input.orderId };
    if (!hasCurrentJobLeaseFor(leasePeek, input.expectedLeaseUntil, input.now, leaseBinding)) return null;

    await lockAllianceGovernanceShared(tx);
    const admission=await prepareBattleWindowArrival(tx,input,"transport");
    if(admission===null)return null;
    const admittedTarget=admission.targetPlanetId;
    const [job] = await tx.select().from(dueJobs).where(eq(dueJobs.id, input.jobId)).for("update");
    if (!hasCurrentJobLeaseFor(job, input.expectedLeaseUntil, input.now, leaseBinding)) return null;

    const [order] = await tx.select().from(fleetOrders)
      .where(eq(fleetOrders.id, input.orderId)).for("update");
    if (!order) throw new Error(`Fleet order not found: ${input.orderId}`);
    if (order.kind !== "transport") throw new Error(`Not a transport order: ${order.id}`);
    if(order.targetPlanetId!==admittedTarget){await deferBattleJob(tx,input,undefined,leaseBinding);return null;}
    if (order.status === "resolved" || order.status === "failed") {
      await tx.update(dueJobs).set({ status: "resolved", leaseUntil: null }).where(eq(dueJobs.id, job.id));
      return null;
    }

    const [fleet] = await tx.select().from(fleets).where(eq(fleets.id, order.fleetId)).for("update");
    const [target] = await tx.select().from(planets).where(eq(planets.id, order.targetPlanetId)).for("update");
    if (!fleet || !target || !order.originPlanetId) throw new Error("Transport state is incomplete");
    const relation = await lockAllianceDiplomacyRelation(tx, order.actorId, target.ownerId);
    const canTransport = relation !== "other" && !await originHasActiveShield(tx,target.id,input.now);
    const deliveredCargo = {metal: 0, gas: 0, crystal: 0};
    const returnedCargo = {metal: fleet.cargoMetal, gas: fleet.cargoGas, crystal: fleet.cargoCrystal};
    const writeTransportReport = async (outcome: TransportResolution) => {
      const id = randomUUID();
      const payload = TransportReportSchema.parse({
        id,
        orderId: order.id,
        senderId: order.actorId,
        recipientId: target.ownerId,
        originPlanetId: order.originPlanetId,
        targetPlanetId: target.id,
        targetPlanetName: target.name,
        cargo: {
          metal: fleet.cargoMetal,
          gas: fleet.cargoGas,
          crystal: fleet.cargoCrystal,
          spyDrones: fleet.cargoSpyDrones,
          troops: fleet.troops
        },
        outcome,
        deliveredCargo,
        returnedCargo,
        createdAt: input.now.toISOString()
      });
      await tx.insert(reports).values({
        id,
        category: "transport",
        orderId: order.id,
        ruleVersion: order.travelRuleVersion,
        payload,
        createdAt: input.now
      });
      const participantIds = [order.actorId];
      if (canTransport && target.ownerId && target.ownerId !== order.actorId) {
        participantIds.push(target.ownerId);
      }
      await tx.insert(reportParticipants).values(
        participantIds.map((playerId) => ({ reportId: id, playerId }))
      );
      await tx.insert(outboxEvents).values({
        id: createGameEventId(),
        type: "report.created",
        entityId: id,
        eventVersion: "report-created-1",
        payload: { reportId: id }
      });
    };
    if (!canTransport || target.ownerId === null) {
      const outcome = "permission-lost";
      await writeTransportReport(outcome);
      await tx.update(fleets).set({ systemId: target.systemId }).where(eq(fleets.id, fleet.id));
      await scheduleAutomaticFleetReturn(tx, { outboundOrderId: order.id, now: input.now });
      await tx.update(fleetOrders).set({ status: "failed" }).where(eq(fleetOrders.id, order.id));
      await tx.update(dueJobs).set({ status: "resolved", leaseUntil: null }).where(eq(dueJobs.id, job.id));
      return outcome;
    }

    // Settle natural production first: only genuinely free storage can receive cargo.
    const economy = await accrueLockedPlanetEconomy(tx, target.id, input.now);
    if (economy.ownerId !== target.ownerId) throw new Error("Transport economy ownership mismatch");
    deliveredCargo.metal = Math.min(fleet.cargoMetal, Math.max(0, economy.capacityMetal - economy.inventoryMetal));
    deliveredCargo.gas = Math.min(fleet.cargoGas, Math.max(0, economy.capacityGas - economy.inventoryGas));
    deliveredCargo.crystal = Math.min(fleet.cargoCrystal, Math.max(0, economy.capacityCrystal - economy.inventoryCrystal));
    returnedCargo.metal -= deliveredCargo.metal;
    returnedCargo.gas -= deliveredCargo.gas;
    returnedCargo.crystal -= deliveredCargo.crystal;
    await tx.update(planetEconomies).set({
      inventoryMetal: economy.inventoryMetal + deliveredCargo.metal,
      inventoryGas: economy.inventoryGas + deliveredCargo.gas,
      inventoryCrystal: economy.inventoryCrystal + deliveredCargo.crystal,
      stateVersion: economy.stateVersion + 1
    }).where(eq(planetEconomies.planetId, target.id));

    if (fleet.troops > 0 || fleet.cargoSpyDrones > 0) {
      const [targetGarrison] = await tx.select().from(planetGarrisons)
        .where(eq(planetGarrisons.planetId, target.id)).for("update");
      if (targetGarrison) {
        await tx.update(planetGarrisons).set({
          troops: sql`${planetGarrisons.troops} + ${fleet.troops}`,
          spyDrones: sql`${planetGarrisons.spyDrones} + ${fleet.cargoSpyDrones}`
        }).where(eq(planetGarrisons.planetId, target.id));
      } else {
        await tx.insert(planetGarrisons).values({
          planetId: target.id,
          troops: fleet.troops,
          spyDrones: fleet.cargoSpyDrones
        });
      }
    }

    await writeTransportReport("delivered");
    await tx.insert(outboxEvents).values({
      id: createGameEventId(),
      type: "planet.changed",
      entityId: target.id,
      eventVersion: "planet-changed-1",
      payload: { planetId: target.id }
    });
    await tx.update(fleets).set({
      systemId: target.systemId,
      troops: 0,
      cargoMetal: returnedCargo.metal,
      cargoGas: returnedCargo.gas,
      cargoCrystal: returnedCargo.crystal,
      cargoSpyDrones: 0
    }).where(eq(fleets.id, fleet.id));
    await scheduleAutomaticFleetReturn(tx, { outboundOrderId: order.id, now: input.now });
    await tx.update(fleetOrders).set({ status: "resolved" }).where(eq(fleetOrders.id, order.id));
    await tx.update(dueJobs).set({ status: "resolved", leaseUntil: null }).where(eq(dueJobs.id, job.id));
    return "delivered";
  });
}
import {prepareBattleWindowArrival,deferBattleJob,hasCurrentJobLeaseFor} from './battle-windows.js';
