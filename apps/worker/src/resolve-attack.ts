import { createGameEventId } from "@gofa/persistence";
import { readAlliedTechEventConfig } from "@gofa/persistence";
import {lockAllianceGovernanceShared} from '@gofa/persistence';
import { createHash, randomUUID } from "node:crypto";
import { usesCombatOnlyCasualties, usesWorkbookCombat } from "@gofa/content/battle-rules";
import { CARRIER_MODELS, carrierRules, type CarrierModel } from "@gofa/content/carrier-rules";
import { seasonXpRules } from "@gofa/content/season-xp-rules";
import type { StructureType } from "@gofa/content/planet-base-rules";
import type { PlanetTechnologyType } from "@gofa/contracts";
import {
  BATTLE_WINDOW_MS,
  ALLIED_TECH_COMBAT_MODIFIER,
  alliedTechPlayerCombatStrengthPpm,
  calculatePlanetStructureModifiers,
  combineDefenderDefensePpm,
  isFreighterModel,
  isMothershipShieldEffectiveAt,
  mothershipDefensePpm
} from "@gofa/domain";
import { hashBattleSnapshot, type BattleSnapshot } from "@gofa/domain/battle-snapshot";
import {
  allianceMembers,
  allianceRelations,
  battleEngagements,
  battleEngagementParticipants,
  dueJobs,
  fleetOrders,
  fleetOrderUnits,
  fleets,
  fleetShips,
  lockAllianceDiplomacyRelation,
  motherships,
  outboxEvents,
  appendGameEvent,
  planetGarrisons,
  planetGarrisonShips,
  planetStructures,
  planetTechnologies,
  planets,
  voidHostilityEvents,
  voidNpcPlayers,
  type Database
} from "@gofa/persistence";
import { and, asc, eq, gt, inArray, lte, or, sql } from "drizzle-orm";
import { forceReturnAttack } from "./resolve-mothership-job.js";

function chunks<T>(items: readonly T[], size: number): T[][] {
  const result: T[][] = [];
  for (let offset = 0; offset < items.length; offset += size) {
    result.push(items.slice(offset, offset + size));
  }
  return result;
}

// A common 48-bit prefix keeps one engagement's inserts on nearby B-tree
// pages. Every participant retains 74 independent CSPRNG bits after the UUIDv4
// version/variant bits, so same-arrival tie ordering stays random within the
// engagement, including late arrivals. The persisted marker keeps legacy
// active battles on their original, fully random identity scheme.
function createBattleParticipantId(engagementId: string): string {
  const prefix = createHash("sha256").update(engagementId).digest("hex");
  return `${prefix.slice(0, 8)}-${prefix.slice(8, 12)}-${randomUUID().slice(14)}`;
}

function selectedComposition(rows: Array<typeof fleetOrderUnits.$inferSelect>) {
  const ships: Record<string, number> = {};
  let troops = 0;
  for (const row of rows) {
    if (row.unitType.startsWith("ship:")) ships[row.unitType.slice(5)] = row.count;
    if (row.unitType === "troops") troops = row.count;
  }
  return { ships, troops };
}

function knownCarrierModel(value: string): CarrierModel | undefined {
  return CARRIER_MODELS.find((model) => model === value);
}

export type AttackArrival = {
  engagementId: string | null;
  status: "active" | "queued" | "forced_return";
};

function shieldIsEffectiveAt(
  mothership: typeof motherships.$inferSelect | undefined,
  now: Date
): boolean {
  return mothership !== undefined && isMothershipShieldEffectiveAt({
    state: mothership.shieldState as "inactive" | "preparing" | "active",
    activatesAtMs: mothership.shieldActivatesAt?.getTime() ?? null,
    endsAtMs: mothership.shieldEndsAt?.getTime() ?? null
  }, now.getTime());
}

export async function resolveAttack(input: {
  db: Database;
  jobId: string;
  expectedLeaseUntil: Date;
  orderId: string;
  now: Date;
  afterDomainResolve?: (arrival: AttackArrival) => void;
  afterDefenderCommandLocks?: () => void | Promise<void>;
}): Promise<AttackArrival | null> {
  return input.db.orm.transaction(async (tx) => {
    // Fence stale workers before any domain reads or locks. The later locked
    // read remains the authoritative check after the domain lock order is
    // established.
    const [leasePeek] = await tx.select().from(dueJobs)
      .where(eq(dueJobs.id, input.jobId));
    const leaseBinding = { kind: "attack", entityId: input.orderId };
    if (!hasCurrentJobLeaseFor(leasePeek, input.expectedLeaseUntil, input.now, leaseBinding)) return null;

    await lockAllianceGovernanceShared(tx);
    const admission=await prepareBattleWindowArrival(tx,input,"attack");
    if(admission===null)return null;
    const admittedTarget=admission.targetPlanetId;

    const [orderPeek] = await tx.select().from(fleetOrders)
      .where(eq(fleetOrders.id, input.orderId));
    const [targetMothership] = orderPeek
      ? await tx.select().from(motherships)
          .where(eq(motherships.anchoragePlanetId, orderPeek.targetPlanetId))
          .for("update")
      : [];
    // Fleet commands already lock the affected fleet row after their bounded
    // advisory stripe. Locking every defender stripe here made a large planet
    // (32+ fleets) a global fleet-command barrier. Row locks preserve the
    // snapshot/loadout/dispatch exclusion without blocking unrelated fleets.
    // Keep the mothership-before-fleet order aligned with hostile dispatches.
    const defenderFleetCommandCandidates = orderPeek
      ? await tx.select({ id: fleets.id }).from(fleets)
          .where(and(
            eq(fleets.stationedPlanetId, orderPeek.targetPlanetId),
            eq(fleets.status, "idle")
          ))
          .orderBy(asc(fleets.id))
          .for("update")
      : [];
    await input.afterDefenderCommandLocks?.();
    const [job] = await tx.select().from(dueJobs)
      .where(eq(dueJobs.id, input.jobId))
      .for("update");
    if (!hasCurrentJobLeaseFor(job, input.expectedLeaseUntil, input.now, leaseBinding)) return null;

    const [order] = await tx.select().from(fleetOrders)
      .where(eq(fleetOrders.id, input.orderId))
      .for("update");
    if (!order) throw new Error(`Fleet order not found: ${input.orderId}`);
    if (order.kind !== "attack") throw new Error(`Not an attack order: ${order.id}`);
    if(order.targetPlanetId!==admittedTarget){await deferBattleJob(tx,input,undefined,leaseBinding);return null;}
    if (order.status === "resolved" || order.status === "failed" || order.status === "recalled") {
      await tx.update(dueJobs).set({ status: "resolved", leaseUntil: null })
        .where(eq(dueJobs.id, job.id));
      return null;
    }
    const attackBatchContext=admission.attackContext;
    if(!attackBatchContext)throw new Error(`Attack batch context is unavailable: ${order.id}`);
    const combatAt=attackBatchContext.combatAt;
    let activityConfig = await readAlliedTechEventConfig(tx);
    const [target] = await tx.select().from(planets)
      .where(eq(planets.id, order.targetPlanetId))
      .for("update");
    if (!target) throw new Error("Attack target is missing");
    const combatantIds=[order.actorId,...(target.ownerId?[target.ownerId]:[])];
    const voidCombatants=await tx.select({playerId:voidNpcPlayers.playerId}).from(voidNpcPlayers)
      .where(inArray(voidNpcPlayers.playerId,combatantIds));
    const voidCombatantIds=new Set(voidCombatants.map(combatant=>combatant.playerId));
    const isVoidAttacker=voidCombatantIds.has(order.actorId);
    const isVoidTarget=target.ownerId!==null&&voidCombatantIds.has(target.ownerId);
    const voidDefender=isVoidTarget?{playerId:target.ownerId!}:undefined;
    let defenderCombatStrengthPpm = alliedTechPlayerCombatStrengthPpm({
      config: activityConfig,
      combatAt,
      playerIsVoid:isVoidTarget,
      opponentIsVoid:isVoidAttacker
    });
    // A friendly dispatch can have committed after the pre-lock dependency
    // check. Recheck under the target row lock before freezing the defenders.
    const pendingDefenders=await hasPendingTargetArrival(tx,target.id,['station','transfer','transport','return'],combatAt);
    if(pendingDefenders){await deferBattleJob(tx,input,undefined,leaseBinding);return null;}
    const currentAllianceRows = target.ownerId === null
      ? []
      : await tx.select({ playerId: allianceMembers.playerId, allianceId: allianceMembers.allianceId })
          .from(allianceMembers)
          .where(inArray(allianceMembers.playerId, [order.actorId, target.ownerId]));
    const currentAllianceByPlayer = new Map(
      currentAllianceRows.map((membership) => [membership.playerId, membership.allianceId])
    );
    const sameOwner = target.ownerId === order.actorId;
    const sameAlliance = target.ownerId !== null
      && currentAllianceByPlayer.get(order.actorId) !== undefined
      && currentAllianceByPlayer.get(order.actorId) === currentAllianceByPlayer.get(target.ownerId);
    const diplomacy = await lockAllianceDiplomacyRelation(tx,order.actorId,target.ownerId);
    const [active] = await tx.select().from(battleEngagements)
      .where(and(
        eq(battleEngagements.targetPlanetId, target.id),
        eq(battleEngagements.status, "active")
      ))
      .orderBy(asc(battleEngagements.createdAt), asc(battleEngagements.id))
      .for("update");
    if (active) {
      const [lateFleet] = await tx.select().from(fleets)
        .where(eq(fleets.id, order.fleetId))
        .for("update");
      if (!lateFleet) throw new Error("Attacking fleet is missing");
      // A target can change hands while the order is in flight. Once it is
      // owned by the attacker, an alliance member, or a diplomatic friend,
      // the arriving fleet must return and must never join the engagement.
      if (sameOwner || sameAlliance || diplomacy === "friendly"
        || lateFleet.avoidCombat || shieldIsEffectiveAt(targetMothership, input.now)) {
        await forceReturnAttack(tx, order, input.now);
        const arrival = { engagementId: null, status: "forced_return" as const };
        input.afterDomainResolve?.(arrival);
        return arrival;
      }
      if (active.currentPhase !== "ship") {
        await forceReturnAttack(tx, order, input.now);
        const arrival = { engagementId: null, status: "forced_return" as const };
        input.afterDomainResolve?.(arrival);
        return arrival;
      }
      if (active.ruleVersion !== order.battleRuleVersion) {
        await forceReturnAttack(tx, order, input.now);
        const arrival = { engagementId: null, status: "forced_return" as const };
        input.afterDomainResolve?.(arrival);
        return arrival;
      }
      const lateUnitRows = await tx.select().from(fleetOrderUnits)
        .where(eq(fleetOrderUnits.orderId, order.id));
      const lateSelected = selectedComposition(lateUnitRows);
      const [snapshotEvent] = await tx.select().from(outboxEvents)
        .where(eq(outboxEvents.id, `battle-snapshot-${active.id}`))
        .for("update");
      const snapshot = snapshotEvent?.payload.snapshot as BattleSnapshot | undefined;
      if (!snapshot || snapshot.ruleVersion !== active.ruleVersion || !snapshot.sides[0]) {
        throw new Error(`Battle snapshot is unavailable for active engagement: ${active.id}`);
      }
      // Late arrivals use the activity schedule frozen when this battle began.
      activityConfig = (snapshotEvent.payload.activityConfig as typeof activityConfig | undefined)
        ?? { enabled: true, startsAt: "2026-10-05T16:00:00.000Z", endsAt: "2026-10-07T16:00:00.000Z", revision: 0 };
      defenderCombatStrengthPpm = alliedTechPlayerCombatStrengthPpm({
        combatAt, config: activityConfig, playerIsVoid: isVoidTarget, opponentIsVoid: isVoidAttacker
      });
      const activeDefenderSide = snapshot.sides[1];
      const activeDefenderFleetIds = activeDefenderSide?.fleets
        .map((defenderFleet) => defenderFleet.fleetId)
        .filter((fleetId) => !fleetId.startsWith("garrison:")) ?? [];
      const activeDefenderRows = activeDefenderFleetIds.length === 0
        ? []
        : await tx.select({ id: fleets.id, ownerId: fleets.ownerId }).from(fleets)
            .where(inArray(fleets.id, activeDefenderFleetIds));
      const activeDefenderOwnerByFleet = new Map(
        activeDefenderRows.map((defenderFleet) => [defenderFleet.id, defenderFleet.ownerId])
      );
      const activeDefenderOwnerIds = [...new Set([
        target.ownerId,
        ...activeDefenderRows.map((defenderFleet) => defenderFleet.ownerId)
      ].filter((ownerId): ownerId is string => ownerId !== null))];
      const activeVoidDefenders = activeDefenderOwnerIds.length === 0
        ? []
        : await tx.select({ playerId: voidNpcPlayers.playerId }).from(voidNpcPlayers)
            .where(inArray(voidNpcPlayers.playerId, activeDefenderOwnerIds));
      const activeVoidDefenderIds = new Set(activeVoidDefenders.map((defender) => defender.playerId));
      const lateAttackerCombatStrengthPpm = alliedTechPlayerCombatStrengthPpm({
      config: activityConfig,
        combatAt,
        playerIsVoid: isVoidAttacker,
        opponentIsVoid: activeVoidDefenderIds.size > 0
      });
      let revisedSnapshot = (isVoidAttacker || activeVoidDefenderIds.size > 0) && snapshot.pve !== true
        ? { ...snapshot, pve: true }
        : snapshot;
      if (defenderCombatStrengthPpm > 1_000_000) {
        const defenderSide = revisedSnapshot.sides[1];
        if (!defenderSide) {
          throw new Error(`Battle snapshot defender side is unavailable: ${active.id}`);
        }
        revisedSnapshot = {
          ...revisedSnapshot,
          combatEventVersion: ALLIED_TECH_COMBAT_MODIFIER,
          combatEventSide: "defender",
          sides: [
            revisedSnapshot.sides[0]!,
            {
              ...defenderSide,
              fleets: defenderSide.fleets.map((defenderFleet) => {
                const ownerId = defenderFleet.fleetId === `garrison:${target.id}`
                  ? target.ownerId
                  : activeDefenderOwnerByFleet.get(defenderFleet.fleetId);
                const playerCombatStrengthPpm = alliedTechPlayerCombatStrengthPpm({
      config: activityConfig,
                  combatAt,
                  playerIsVoid: ownerId !== undefined && ownerId !== null
                    && activeVoidDefenderIds.has(ownerId),
                  opponentIsVoid: true
                });
                const { combatStrengthPpm: _oldCombatStrengthPpm, ...baseFleet } = defenderFleet;
                return playerCombatStrengthPpm > 1_000_000
                  ? { ...baseFleet, combatStrengthPpm: playerCombatStrengthPpm }
                  : baseFleet;
              })
            },
            ...revisedSnapshot.sides.slice(2)
          ]
        };
      }
      // Append the late fleet even for participant-roster snapshots so its
      // frozen per-owner event strength remains available when the ship phase
      // rematerializes the complete attacker roster below.
      const lateCarrierModel = knownCarrierModel(lateFleet.carrierModel);
      const attackerSide = revisedSnapshot.sides[0]!;
      revisedSnapshot = {
        ...revisedSnapshot,
        ...(lateAttackerCombatStrengthPpm > 1_000_000 ? {
          combatEventVersion: ALLIED_TECH_COMBAT_MODIFIER,
          combatEventSide: "attacker" as const
        } : {}),
        sides: [
          {
            ...attackerSide,
            groundUnits: attackerSide.groundUnits + lateSelected.troops,
            fleets: [
              ...attackerSide.fleets,
              {
                ...(lateCarrierModel ? {
                  carrierModel: lateCarrierModel,
                  carrierEffectVersion: 'void-red65-blue65-2' as const,
                  carrierGodstoneType: lateFleet.carrierGodstoneType as "redGodstone" | "yellowGodstone" | "blueGodstone" | null
                } : {}),
                fleetId: lateFleet.id,
                ships: lateSelected.ships,
                groundUnits: lateSelected.troops,
                carrierId: lateFleet.id,
                carrierLevel: lateFleet.carrierLevel,
                ...(lateAttackerCombatStrengthPpm > 1_000_000
                  ? { combatStrengthPpm: lateAttackerCombatStrengthPpm }
                  : {})
              }
            ]
          },
          ...revisedSnapshot.sides.slice(1)
        ]
      };
      if (revisedSnapshot !== snapshot) {
        const snapshotHash = hashBattleSnapshot(revisedSnapshot);
        await tx.update(outboxEvents).set({
          payload: {
            ...snapshotEvent.payload,
            snapshot: revisedSnapshot,
            snapshotHash
          }
        }).where(eq(outboxEvents.id, snapshotEvent.id));
      }
      await tx.update(fleetOrders).set({ status: "resolving" })
        .where(eq(fleetOrders.id, order.id));
      await tx.update(dueJobs).set({ status: "resolved", leaseUntil: null })
        .where(eq(dueJobs.id, job.id));
      await tx.update(fleets).set({
        status: "traveling",
        systemId: target.systemId,
        stationedPlanetId: null,
        currentTargetId: target.id,
        dueAt: null
      })
        .where(eq(fleets.id, order.fleetId));
      const mergedShips = { ...active.attackerShips };
      for (const [model, count] of Object.entries(lateSelected.ships)) {
        mergedShips[model] = (mergedShips[model] ?? 0) + count;
      }
      await tx.update(battleEngagements).set({
        attackerShips: mergedShips,
        groundAttack: sql`${battleEngagements.groundAttack} + ${lateSelected.troops}`,
        version: sql`${battleEngagements.version} + 1`
      }).where(eq(battleEngagements.id, active.id));
      await tx.insert(battleEngagementParticipants).values({
        participantId: snapshotEvent.payload.participantIdGrouping === "engagement-v1"
          ? createBattleParticipantId(active.id) : randomUUID(),
        engagementId: active.id,
        orderId: order.id,
        fleetId: order.fleetId,
        playerId: order.actorId,
        allianceId: currentAllianceByPlayer.get(order.actorId) ?? null,
        side: "attacker",
        arrivalAt: order.dueAt,
        shipsBefore: lateSelected.ships,
        troopsBefore: lateSelected.troops,
        shipsAfter: lateSelected.ships,
        troopsAfter: lateSelected.troops,
        effectiveOutput: 0,
        terminalAction: null
      }).onConflictDoNothing();
      if (voidDefender && order.actorId !== voidDefender.playerId) {
        await tx.insert(voidHostilityEvents).values({
          orderId: order.id,
          engagementId: active.id,
          attackerPlayerId: order.actorId,
          defenderVoidPlayerId: voidDefender.playerId,
          targetPlanetId: target.id,
          occurredAt: input.now
        }).onConflictDoNothing({ target: voidHostilityEvents.orderId });
      }
      const arrival = { engagementId: active.id, status: "active" as const };
      input.afterDomainResolve?.(arrival);
      return arrival;
    }

    const cohortOrders = await tx.select().from(fleetOrders)
      .where(and(
        eq(fleetOrders.kind, "attack"),
        eq(fleetOrders.targetPlanetId, target.id),
        inArray(fleetOrders.status, ["scheduled", "resolving"]),
        lte(fleetOrders.dueAt, combatAt),
        or(
          gt(fleetOrders.dueAt, new Date(combatAt.getTime() - BATTLE_WINDOW_MS)),
          inArray(fleetOrders.id,attackBatchContext.memberOrderIds)
        )
      ))
      .orderBy(asc(fleetOrders.dueAt), asc(fleetOrders.id))
      .for("update");
    const cohortOrderIds = cohortOrders.map((candidate) => candidate.id);
    const cohortJobs = cohortOrderIds.length === 0
      ? []
      : await tx.select().from(dueJobs)
          .where(and(
            eq(dueJobs.kind, "attack"),
            inArray(dueJobs.entityId, cohortOrderIds),
            inArray(dueJobs.status, ["scheduled", "resolving"]),
            lte(dueJobs.dueAt, combatAt)
          ))
          .orderBy(asc(dueJobs.id))
          .for("update");
    const cohortJobByOrderId = new Map(cohortJobs.map((candidate) => [candidate.entityId, candidate]));
    const jobBackedOrders = cohortOrders.filter((candidate) => cohortJobByOrderId.has(candidate.id));
    const cohortFleetIds = [...new Set(jobBackedOrders.map((candidate) => candidate.fleetId))].sort();
    const cohortFleets = cohortFleetIds.length === 0
      ? []
      : await tx.select().from(fleets)
          .where(inArray(fleets.id, cohortFleetIds))
          .orderBy(asc(fleets.id))
          .for("update");
    const cohortFleetById = new Map(cohortFleets.map((candidate) => [candidate.id, candidate]));
    const relationByActorId = new Map<string, Awaited<ReturnType<typeof lockAllianceDiplomacyRelation>>>();
    relationByActorId.set(order.actorId, diplomacy);
    for (const actorId of [...new Set(jobBackedOrders.map((candidate) => candidate.actorId))].sort()) {
      if (!relationByActorId.has(actorId)) {
        relationByActorId.set(actorId, await lockAllianceDiplomacyRelation(tx, actorId, target.ownerId));
      }
    }
    const targetShielded = shieldIsEffectiveAt(targetMothership, input.now);
    const batchRuleVersion = jobBackedOrders.find((candidate) => {
      const candidateFleet = cohortFleetById.get(candidate.fleetId);
      const relation = relationByActorId.get(candidate.actorId);
      return candidateFleet !== undefined
        && candidateFleet.status !== "destroyed"
        && !candidateFleet.avoidCombat
        && !targetShielded
        && relation !== "own"
        && relation !== "alliance-member"
        && relation !== "friendly";
    })?.battleRuleVersion;
    const admittedOrders: Array<typeof fleetOrders.$inferSelect> = [];
    for (const candidate of jobBackedOrders) {
      const candidateFleet = cohortFleetById.get(candidate.fleetId);
      const relation = relationByActorId.get(candidate.actorId);
      const cannotJoin = batchRuleVersion === undefined
        || candidate.battleRuleVersion !== batchRuleVersion
        || !candidateFleet
        || candidateFleet.status === "destroyed"
        || candidateFleet.avoidCombat
        || targetShielded
        || relation === "own"
        || relation === "alliance-member"
        || relation === "friendly";
      if (!cannotJoin) {
        admittedOrders.push(candidate);
        continue;
      }
      if (candidateFleet && candidateFleet.status !== "destroyed") {
        await forceReturnAttack(tx, candidate, input.now);
      } else {
        await tx.update(fleetOrders).set({ status: "failed" })
          .where(eq(fleetOrders.id, candidate.id));
        await tx.update(dueJobs).set({ status: "resolved", leaseUntil: null })
          .where(and(eq(dueJobs.kind, "attack"), eq(dueJobs.entityId, candidate.id)));
      }
    }
    const battleOrder = admittedOrders[0];
    if (!battleOrder) {
      const arrival = { engagementId: null, status: "forced_return" as const };
      input.afterDomainResolve?.(arrival);
      return arrival;
    }
    const fleet = cohortFleetById.get(battleOrder.fleetId)!;
    const admittedActorIds=[...new Set(admittedOrders.map(candidate=>candidate.actorId))];
    const admittedVoidAttackers=admittedActorIds.length===0?[]:await tx.select({playerId:voidNpcPlayers.playerId})
      .from(voidNpcPlayers).where(inArray(voidNpcPlayers.playerId,admittedActorIds));
    const admittedVoidAttackerIds = new Set(
      admittedVoidAttackers.map((attacker) => attacker.playerId)
    );
    defenderCombatStrengthPpm=alliedTechPlayerCombatStrengthPpm({
      config: activityConfig,
      combatAt,
      playerIsVoid:isVoidTarget,
      opponentIsVoid:admittedVoidAttackers.length>0
    });
    const admittedOrderIds = admittedOrders.map((candidate) => candidate.id);
    const admittedUnitRows = await tx.select().from(fleetOrderUnits)
      .where(inArray(fleetOrderUnits.orderId, admittedOrderIds))
      .orderBy(asc(fleetOrderUnits.orderId), asc(fleetOrderUnits.unitType));
    const unitsByOrderId = Map.groupBy(admittedUnitRows, (unit) => unit.orderId);
    const selectedByOrderId = new Map(admittedOrders.map((candidate) => [
      candidate.id,
      selectedComposition(unitsByOrderId.get(candidate.id) ?? [])
    ]));
    const attackerMemberships = await tx.select().from(allianceMembers)
      .where(inArray(allianceMembers.playerId, [...new Set(admittedOrders.map((candidate) => candidate.actorId))]))
      .orderBy(asc(allianceMembers.playerId));
    const attackerAllianceByPlayer = new Map(
      attackerMemberships.map((membership) => [membership.playerId, membership.allianceId])
    );
    const stationedDefenderCandidates = defenderFleetCommandCandidates.length === 0
      ? []
      : await tx.select().from(fleets)
          .where(and(
            inArray(fleets.id, defenderFleetCommandCandidates.map((candidate) => candidate.id)),
            eq(fleets.stationedPlanetId, target.id),
            eq(fleets.avoidCombat, false),
            eq(fleets.status, "idle")
          ))
          .orderBy(asc(fleets.id))
          .for("update");
    const defenderOwnerIds = [...new Set([
      target.ownerId,
      ...stationedDefenderCandidates.map((candidate) => candidate.ownerId)
    ].filter((ownerId): ownerId is string => ownerId !== null))];
    const defenderMemberships = defenderOwnerIds.length === 0
      ? []
      : await tx.select().from(allianceMembers)
          .where(inArray(allianceMembers.playerId, defenderOwnerIds))
          .orderBy(asc(allianceMembers.playerId));
    const allianceByPlayer = new Map([
      ...attackerAllianceByPlayer,
      ...defenderMemberships.map((membership) => [membership.playerId, membership.allianceId] as const)
    ]);
    const targetAllianceId = target.ownerId === null
      ? undefined
      : allianceByPlayer.get(target.ownerId);
    const candidateDefenderAllianceIds = targetAllianceId === undefined
      ? []
      : [...new Set(stationedDefenderCandidates.flatMap((candidate) => {
          const allianceId = allianceByPlayer.get(candidate.ownerId);
          return allianceId && allianceId !== targetAllianceId ? [allianceId] : [];
        }))].sort();
    const friendlyDefenderAllianceRows = targetAllianceId === undefined || candidateDefenderAllianceIds.length === 0
      ? []
      : await tx.select({ allianceId: allianceRelations.fromAllianceId }).from(allianceRelations)
          .where(and(
            inArray(allianceRelations.fromAllianceId, candidateDefenderAllianceIds),
            eq(allianceRelations.toAllianceId, targetAllianceId),
            eq(allianceRelations.relation, "friendly")
          ))
          .orderBy(asc(allianceRelations.fromAllianceId));
    const friendlyDefenderAllianceIds = new Set(
      friendlyDefenderAllianceRows.map((relation) => relation.allianceId)
    );
    const stationedDefenders = stationedDefenderCandidates.filter((candidate) =>
      candidate.ownerId === target.ownerId
      || (targetAllianceId !== undefined && allianceByPlayer.get(candidate.ownerId) === targetAllianceId)
      || friendlyDefenderAllianceIds.has(allianceByPlayer.get(candidate.ownerId) ?? "")
    );
    // Harbor defense is automatic; the retired posture switch has no effect.
    const harborDefenders = targetMothership && targetMothership.ownerId === target.ownerId
      ? await tx.select().from(fleets).where(and(
          eq(fleets.harborOwnerId, targetMothership.ownerId),
          eq(fleets.avoidCombat, false),
          eq(fleets.status, "docked")
        )).orderBy(asc(fleets.id)).for("update")
      : [];
    const harborDefenderIds = new Set(harborDefenders.map((defender) => defender.id));
    const defenderCandidates = [...stationedDefenders, ...harborDefenders];
    const [
      garrison,
      defenderShipRows,
      defenderFleetShipRows,
      defenseStructureRows,
      defenseTechnologyRows
    ] = await Promise.all([
      tx.select().from(planetGarrisons).where(eq(planetGarrisons.planetId, target.id))
        .for("update").then((rows) => rows[0]),
      tx.select().from(planetGarrisonShips).where(eq(planetGarrisonShips.planetId, target.id)),
      defenderCandidates.length === 0
        ? Promise.resolve([])
        : tx.select().from(fleetShips).where(inArray(
            fleetShips.fleetId,
            defenderCandidates.map((defender) => defender.id)
          )),
      tx.select({ type: planetStructures.type, level: planetStructures.level })
        .from(planetStructures)
        .where(eq(planetStructures.planetId, target.id))
        .for("share"),
      tx.select({ type: planetTechnologies.type, level: planetTechnologies.level })
        .from(planetTechnologies)
        .where(eq(planetTechnologies.planetId, target.id))
        .for("share")
    ]);
    const fleetsWithShips = new Set(
      defenderFleetShipRows
        .filter((ship) => ship.count > 0)
        .map((ship) => ship.fleetId)
    );
    const defenderFleets = defenderCandidates.filter((defender) =>
      usesCombatOnlyCasualties(battleOrder.battleRuleVersion) || defender.troops > 0 || fleetsWithShips.has(defender.id)
    );
    const participatingDefenderOwnerIds = [...new Set([
      target.ownerId,
      ...defenderFleets.map((defender) => defender.ownerId)
    ].filter((ownerId): ownerId is string => ownerId !== null))];
    const voidDefenderRows = participatingDefenderOwnerIds.length === 0
      ? []
      : await tx.select({ playerId: voidNpcPlayers.playerId }).from(voidNpcPlayers)
          .where(inArray(voidNpcPlayers.playerId, participatingDefenderOwnerIds));
    const voidDefenderIds = new Set(voidDefenderRows.map((defender) => defender.playerId));
    const attackerShips: Record<string, number> = {};
    let groundAttack = 0;
    const attackerSnapshotFleets = admittedOrders.map((candidate) => {
      const candidateFleet = cohortFleetById.get(candidate.fleetId)!;
      const candidateSelected = selectedByOrderId.get(candidate.id)!;
      const playerCombatStrengthPpm = alliedTechPlayerCombatStrengthPpm({
      config: activityConfig,
        combatAt,
        playerIsVoid: admittedVoidAttackerIds.has(candidate.actorId),
        opponentIsVoid: voidDefenderIds.size > 0
      });
      groundAttack += candidateSelected.troops;
      for (const [model, count] of Object.entries(candidateSelected.ships)) {
        attackerShips[model] = (attackerShips[model] ?? 0) + count;
      }
      const carrierModel = knownCarrierModel(candidateFleet.carrierModel);
      return {
        ...(carrierModel ? {
          carrierModel,
          carrierEffectVersion: "void-red65-blue65-2" as const,
          carrierGodstoneType: candidateFleet.carrierGodstoneType as "redGodstone" | "yellowGodstone" | "blueGodstone" | null
        } : {}),
        fleetId: candidateFleet.id,
        ships: candidateSelected.ships,
        groundUnits: candidateSelected.troops,
        carrierId: candidateFleet.id,
        carrierLevel: candidateFleet.carrierLevel,
        ...(playerCombatStrengthPpm > 1_000_000 ? { combatStrengthPpm: playerCombatStrengthPpm } : {})
      };
    });
    const defenderFleetIds = defenderFleets.map((defender) => defender.id).sort();
    const participatingFleetIds = new Set(defenderFleetIds);
    const participatingFleetShipRows = defenderFleetShipRows.filter((ship) =>
      participatingFleetIds.has(ship.fleetId)
    );
    const defenderShips: Record<string, number> = {};
    for (const ship of [...defenderShipRows, ...participatingFleetShipRows]) {
      if (isFreighterModel(ship.shipModel)
        && (!usesCombatOnlyCasualties(battleOrder.battleRuleVersion) || !("fleetId" in ship))) continue;
      defenderShips[ship.shipModel] = (defenderShips[ship.shipModel] ?? 0) + ship.count;
    }
    const groundDefense = (garrison?.troops ?? 0)
      + defenderFleets.reduce((total, defender) => total + defender.troops, 0);
    const defenderDefensePpm = combineDefenderDefensePpm(
      calculatePlanetStructureModifiers({
      structures: defenseStructureRows.map((structure) => ({
        type: structure.type as StructureType,
        level: structure.level
      })),
      technologies: Object.fromEntries(
        defenseTechnologyRows.map((technology) => [technology.type, technology.level])
      ) as Partial<Record<PlanetTechnologyType, number>>
      }).defensePpm, undefined
    );
    const engagementId = randomUUID();
    const defenderShipsByFleet = new Map<string, Record<string, number>>();
    for (const row of participatingFleetShipRows) {
      if (isFreighterModel(row.shipModel) && !usesCombatOnlyCasualties(battleOrder.battleRuleVersion)) continue;
      const ships = defenderShipsByFleet.get(row.fleetId) ?? {};
      ships[row.shipModel] = (ships[row.shipModel] ?? 0) + row.count;
      defenderShipsByFleet.set(row.fleetId, ships);
    }
    const battleSnapshot: BattleSnapshot = {
      ruleVersion: battleOrder.battleRuleVersion,
      ...(attackerSnapshotFleets.some((fleet) => fleet.combatStrengthPpm !== undefined)
        || defenderCombatStrengthPpm>1_000_000
        ? {combatEventVersion:ALLIED_TECH_COMBAT_MODIFIER,
          combatEventSide:attackerSnapshotFleets.some((fleet) => fleet.combatStrengthPpm !== undefined)
            ?'attacker' as const:'defender' as const} : {}),
      ...(usesWorkbookCombat(battleOrder.battleRuleVersion) ? {
        xpRuleVersion: seasonXpRules.battle.mk2PerKillCandidate.ruleVersion
      } : {}),
      carrierRuleVersion: carrierRules.ruleVersion,
      defenderDefensePpm,
      seed: battleOrder.seed,
      targetPlanetId: target.id,
      pve: voidDefenderIds.size > 0 || admittedVoidAttackerIds.size > 0,
      sides: [
        {
          sideId: `attacker:${battleOrder.actorId}`,
          allianceId: attackerAllianceByPlayer.get(battleOrder.actorId) ?? null,
          groundUnits: groundAttack,
          fleets: attackerSnapshotFleets
        },
        {
          sideId: `defender:${target.ownerId ?? "neutral"}`,
          allianceId: targetAllianceId ?? null,
          groundUnits: groundDefense,
          fleets: [
            {
              fleetId: `garrison:${target.id}`,
              ships: Object.fromEntries(defenderShipRows
                .filter((row) => !isFreighterModel(row.shipModel))
                .map((row) => [row.shipModel, row.count])),
              groundUnits: garrison?.troops ?? 0,
              ...(defenderCombatStrengthPpm>1_000_000
                && target.ownerId !== null && !voidDefenderIds.has(target.ownerId)
                ?{combatStrengthPpm:defenderCombatStrengthPpm}:{})
            },
            ...defenderFleets.map((defender) => {
              const model = knownCarrierModel(defender.carrierModel);
              const playerCombatStrengthPpm = alliedTechPlayerCombatStrengthPpm({
      config: activityConfig,
                combatAt,
                playerIsVoid: voidDefenderIds.has(defender.ownerId),
                opponentIsVoid: admittedVoidAttackerIds.size > 0
              });
              return {
                ...(model ? {
                  carrierModel: model,
                  carrierEffectVersion: 'void-red65-blue65-2' as const,
                  carrierGodstoneType: defender.carrierGodstoneType as "redGodstone" | "yellowGodstone" | "blueGodstone" | null
                } : {}),
                fleetId: defender.id,
                ...(harborDefenderIds.has(defender.id) && targetMothership ? {
                  mothershipDefensePpm: mothershipDefensePpm(targetMothership.defenseSupportLevel)
                } : {}),
                ships: defenderShipsByFleet.get(defender.id) ?? {},
                groundUnits: defender.troops,
                carrierId: defender.id,
                carrierLevel: defender.carrierLevel,
                ...(playerCombatStrengthPpm>1_000_000?{combatStrengthPpm:playerCombatStrengthPpm}:{})
              };
            })
          ]
        }
      ]
    };
    const snapshotHash = hashBattleSnapshot(battleSnapshot);
    await tx.insert(battleEngagements).values({
      id: engagementId,
      orderId: battleOrder.id,
      targetPlanetId: target.id,
      attackerFleetId: fleet.id,
      attackerId: battleOrder.actorId,
      defenderId: target.ownerId,
      status: "active",
      currentPhase: "ship",
      combatAt,
      nextPhaseAt: combatAt,
      attackerShips,
      defenderShips,
      defenderFleetIds,
      groundAttack,
      groundDefense,
      defenderDefensePpm,
      ruleVersion: battleOrder.battleRuleVersion,
      seed: battleOrder.seed,
      createdAt: input.now
    });
    await appendGameEvent(tx, {
      eventId: `battle-snapshot-${engagementId}`,
      aggregateType: "battle",
      aggregateId: engagementId,
      action: "snapshot",
      phase: "started",
      ruleVersion: battleOrder.battleRuleVersion,
      requestId: battleOrder.idempotencyKey,
      occurredAt: input.now.toISOString(),
      payload: {
        snapshot: battleSnapshot,
        snapshotHash,
        activityConfig,
        participantIdGrouping: "engagement-v1",
        attackerRosterSource: "participants-v1",
        attackerRosterMaterializedCount: admittedOrders.length
      }
    });
    const attackerParticipants = admittedOrders.map((candidate) => {
      const candidateSelected = selectedByOrderId.get(candidate.id)!;
      return {
        participantId: createBattleParticipantId(engagementId),
        engagementId,
        orderId: candidate.id,
        fleetId: candidate.fleetId,
        playerId: candidate.actorId,
        allianceId: attackerAllianceByPlayer.get(candidate.actorId) ?? null,
        side: "attacker" as const,
        arrivalAt: candidate.dueAt,
        shipsBefore: candidateSelected.ships,
        troopsBefore: candidateSelected.troops,
        shipsAfter: candidateSelected.ships,
        troopsAfter: candidateSelected.troops,
        effectiveOutput: 0,
        terminalAction: null
      };
    });
    for (const batch of chunks(attackerParticipants, 1_000)) {
      await tx.insert(battleEngagementParticipants).values(batch);
    }
    if (voidDefender) {
      const hostilityRows = admittedOrders
        .filter((candidate) => candidate.actorId !== voidDefender.playerId)
        .map((candidate) => ({
          orderId: candidate.id,
          engagementId,
          attackerPlayerId: candidate.actorId,
          defenderVoidPlayerId: voidDefender.playerId,
          targetPlanetId: target.id,
          occurredAt: input.now
        }));
      for (const batch of chunks(hostilityRows, 1_000)) {
        await tx.insert(voidHostilityEvents).values(batch)
          .onConflictDoNothing({ target: voidHostilityEvents.orderId });
      }
    }
    if (defenderFleets.length > 0) {
      const shipsByFleet = new Map<string, Record<string, number>>();
      for (const row of defenderFleetShipRows) {
        if (isFreighterModel(row.shipModel) && !usesCombatOnlyCasualties(battleOrder.battleRuleVersion)) continue;
        const ships = shipsByFleet.get(row.fleetId) ?? {};
        ships[row.shipModel] = row.count;
        shipsByFleet.set(row.fleetId, ships);
      }
      for (const batch of chunks(defenderFleets, 1_000)) {
        await tx.insert(battleEngagementParticipants).values(batch.map((defender) => ({
          participantId: createBattleParticipantId(engagementId),
          engagementId,
          orderId: null,
          fleetId: defender.id,
          playerId: defender.ownerId,
          allianceId: allianceByPlayer.get(defender.ownerId) ?? null,
          side: "defender" as const,
          arrivalAt: input.now,
          shipsBefore: shipsByFleet.get(defender.id) ?? {},
          troopsBefore: defender.troops,
          shipsAfter: shipsByFleet.get(defender.id) ?? {},
          troopsAfter: defender.troops,
          effectiveOutput: 0,
          terminalAction: null
        })));
      }
    }
    await tx.insert(dueJobs).values({
      id: randomUUID(),
      kind: "battle_phase",
      entityId: engagementId,
      dueAt: combatAt,
      status: "scheduled"
    });
    await tx.update(fleetOrders).set({ status: "resolving" })
      .where(inArray(fleetOrders.id, admittedOrderIds));
    await tx.update(dueJobs).set({ status: "resolved", leaseUntil: null })
      .where(and(eq(dueJobs.kind, "attack"), inArray(dueJobs.entityId, admittedOrderIds)));
    await tx.update(fleets).set({
      status: "traveling",
      systemId: target.systemId,
      stationedPlanetId: null,
      currentTargetId: target.id,
      dueAt: null
    }).where(inArray(fleets.id, admittedOrders.map((candidate) => candidate.fleetId)));
    for (const batch of chunks(admittedOrders, 1_000)) {
      await tx.insert(outboxEvents).values(batch.map((candidate) => ({
        id: createGameEventId(),
        type: "fleet.changed",
        entityId: candidate.fleetId,
        eventVersion: "fleet-changed-1",
        payload: { fleetId: candidate.fleetId }
      })));
    }
    const arrival = admittedOrderIds.includes(order.id)
      ? { engagementId, status: "active" as const }
      : { engagementId: null, status: "forced_return" as const };
    input.afterDomainResolve?.(arrival);
    return arrival;
  }, { isolationLevel: "read committed" });
}
import {prepareBattleWindowArrival,deferBattleJob,hasCurrentJobLeaseFor,hasPendingTargetArrival} from './battle-windows.js';
