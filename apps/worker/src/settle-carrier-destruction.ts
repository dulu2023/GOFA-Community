import { createGameEventId } from "@gofa/persistence";
import { CARRIER_MODELS } from "@gofa/content/carrier-rules";
import { carrierDestroyed } from "@gofa/domain";
import { battleEngagementParticipants, fleetOrders, fleetShips, fleets, outboxEvents, type Database } from "@gofa/persistence";
import { and, asc, eq, inArray, sql } from "drizzle-orm";

function chunks<T>(items: readonly T[], size: number): T[][] {
  const result: T[][] = [];
  for (let offset = 0; offset < items.length; offset += size) {
    result.push(items.slice(offset, offset + size));
  }
  return result;
}

export async function settleCarrierDestruction(
  tx: Parameters<Parameters<Database["orm"]["transaction"]>[0]>[0],
  input: {
    engagementId: string;
    seed: string;
    ruleVersion: string;
    spaceWinner: "attacker" | "defender" | null;
  }
): Promise<void> {
  if (input.spaceWinner === null) return;
  const [snapshotEvent] = await tx.select({ payload: outboxEvents.payload })
    .from(outboxEvents)
    .where(eq(outboxEvents.id, `battle-snapshot-${input.engagementId}`));
  const pve = snapshotEvent?.payload
    && typeof snapshotEvent.payload === "object"
    && snapshotEvent.payload !== null
    && "snapshot" in snapshotEvent.payload
    && typeof snapshotEvent.payload.snapshot === "object"
    && snapshotEvent.payload.snapshot !== null
    && (snapshotEvent.payload.snapshot as { pve?: unknown }).pve === true;
  const participants = await tx.select().from(battleEngagementParticipants)
    .where(and(
      eq(battleEngagementParticipants.engagementId, input.engagementId),
      sql`${battleEngagementParticipants.terminalAction} is null`
    ))
    .orderBy(asc(battleEngagementParticipants.participantId))
    .for("update");
  const fleetIds = [...new Set(participants.map((participant) => participant.fleetId))].sort();
  const fleetRows = fleetIds.length === 0
    ? []
    : await tx.select().from(fleets)
        .where(inArray(fleets.id, fleetIds))
        .orderBy(asc(fleets.id))
        .for("update");
  const fleetById = new Map(fleetRows.map((fleet) => [fleet.id, fleet]));
  const destroyedParticipants: typeof participants = [];
  for (const participant of participants) {
    const fleet = fleetById.get(participant.fleetId);
    if (!fleet || fleet.status === "destroyed") continue;
    const carrierModel = CARRIER_MODELS.find((model) => model === fleet.carrierModel);
    const destroyed = carrierDestroyed({
      ruleVersion: input.ruleVersion,
      seed: input.seed,
      participantId: participant.fleetId,
      side: participant.side as "attacker" | "defender",
      spaceWinner: input.spaceWinner,
      carrierLevel: fleet.carrierLevel,
      carrierModel,
      shipsBefore: participant.shipsBefore,
      shipsAfter: participant.shipsAfter,
      pve
    });
    if (!destroyed) continue;
    destroyedParticipants.push(participant);
  }
  if (destroyedParticipants.length === 0) return;
  const destroyedFleetIds = destroyedParticipants.map((participant) => participant.fleetId);
  for (const fleetIdBatch of chunks(destroyedFleetIds, 1_000)) {
    await tx.update(fleets).set({
      status: "destroyed",
      carrierLevel: 0,
      carrierGodstoneType: null,
      capacity: 0,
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
    }).where(inArray(fleets.id, fleetIdBatch));
    await tx.delete(fleetShips).where(inArray(fleetShips.fleetId, fleetIdBatch));
  }
  const participantIds = destroyedParticipants.map((participant) => participant.participantId);
  for (const participantIdBatch of chunks(participantIds, 1_000)) {
    await tx.update(battleEngagementParticipants).set({
      shipsAfter: {},
      troopsAfter: 0,
      terminalAction: "destroyed"
    }).where(inArray(battleEngagementParticipants.participantId, participantIdBatch));
  }
  const orderIds = destroyedParticipants
    .flatMap((participant) => participant.orderId ? [participant.orderId] : []);
  for (const orderIdBatch of chunks(orderIds, 1_000)) {
    await tx.update(fleetOrders).set({ status: "resolved" })
      .where(inArray(fleetOrders.id, orderIdBatch));
  }
  for (const fleetIdBatch of chunks(destroyedFleetIds, 1_000)) {
    await tx.insert(outboxEvents).values(fleetIdBatch.map((fleetId) => ({
      id: createGameEventId(),
      type: "fleet.changed",
      entityId: fleetId,
      eventVersion: "fleet-changed-1",
      payload: { fleetId }
    })));
  }
}
