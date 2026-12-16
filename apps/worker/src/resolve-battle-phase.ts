import { createGameEventId } from "@gofa/persistence";
import {lockAllianceGovernanceShared} from '@gofa/persistence';
import { randomUUID } from "node:crypto";
import { settleCarrierDestruction } from "./settle-carrier-destruction.js";
import { mothershipRules } from "@gofa/content/mothership-rules";
import { sliceBattleRules, usesCombatOnlyCasualties, usesWorkbookCombat } from "@gofa/content/battle-rules";
import { CARRIER_MODELS, type CarrierModel } from "@gofa/content/carrier-rules";
import { seasonXpRules } from "@gofa/content/season-xp-rules";
import { BattleReportSchema, type BattlePhase, type BattleReport } from "@gofa/contracts";
import {
  allocateSurvivors,
  BATTLE_WINDOW_MS,
  planBattlePlunder,
  isFreighterModel,
  isMothershipShieldEffectiveAt,
  resolveCarrierBattleShipPhase,
  resolveBattlePhase as resolveDomainBattlePhase,
  type CombatKillsByOwnerAndModel
} from "@gofa/domain";
import { calculateBattle, hashBattleSnapshot, type BattleSnapshot } from "@gofa/domain/battle-snapshot";
import {
  battleEngagementPhases,
  battleEngagements,
  battleEngagementParticipants,
  abandonedPlanetRetreats,
  coordinatedAttackEntries,
  coordinatedAttacks,
  awardCommanderExperience,
  awardVoidCombatCrystals,
  activeShieldPlanetIds,
  accrueLockedPlanetEconomy,
  cargoTonnageMultiplierPpm,
  dueJobs,
  degradeOccupiedPlanetBase,
  fleetOrders,
  fleets,
  fleetShips,
  effectiveFleetTonnageCapacity,
  markMothershipAnchorageLossPending,
  lockAllianceOwnerRelation,
  lockOccupationPlanetCapacity,
  motherships,
  outboxEvents,
  planetEconomies,
  planetGarrisons,
  planetGarrisonShips,
  planets,
  prelockCommanderExperience,
  reportParticipants,
  reports,
  readCommanderTravelSpeedMultiplier,
  systems,
  voidNpcPlayers,
  scheduleAutomaticFleetReturnsBatch,
  type Database
} from "@gofa/persistence";
import { and, asc, eq, gt, inArray, lte, notInArray, sql } from "drizzle-orm";
import { calculatePlaytestMk2BattleXpAwards } from "./battle-experience.js";
import { forceReturnAttack, interruptEngagement } from "./resolve-mothership-job.js";

const phases = ["ship", "bombardment", "ground", "occupation"] as const;

function chunks<T>(items: readonly T[], size: number): T[][] {
  const result: T[][] = [];
  for (let offset = 0; offset < items.length; offset += size) {
    result.push(items.slice(offset, offset + size));
  }
  return result;
}

function knownCarrierModel(value: string): CarrierModel | undefined {
  return CARRIER_MODELS.find((model) => model === value);
}

type PhaseCommit = ReturnType<typeof resolveDomainBattlePhase>;
type EvacuationRequest = { ownerId: string; lostPlanetId: string; eventId: string };
type PhaseWorkerResult = {
  phase: BattlePhase | null;
  report: BattleReport | null;
  evacuation: EvacuationRequest | null;
};

type OccupationCapacity = {
  ownedPlanets: number;
  total: number;
  targetExemptFromCapacity?: true;
};

function canOccupyTarget(capacity: OccupationCapacity): boolean {
  return capacity.targetExemptFromCapacity === true || capacity.ownedPlanets < capacity.total;
}

function effectiveLoss(losses: Record<string, number>): number {
  return Object.entries(losses).reduce((total, [unitType, count]) => total + count * (
    unitType === "troops"
      ? 1
      : sliceBattleRules.shipPower[unitType as keyof typeof sliceBattleRules.shipPower]
        ?? sliceBattleRules.unknownShipPower
  ), 0);
}

export function allocateEffectiveOutputAcrossParticipants(
  participants: Array<{ participantId: string; shipsAfter: Record<string, number>; troopsAfter: number }>,
  output: number
): Map<string, number> {
  const result = new Map(participants.map((participant) => [participant.participantId, 0]));
  if (output <= 0 || participants.length === 0) return result;
  const weights = participants.map((participant) => ({
    participant,
    weight: effectiveLoss({ ...participant.shipsAfter, troops: participant.troopsAfter })
  }));
  const totalWeight = weights.reduce((sum, item) => sum + item.weight, 0);
  if (totalWeight <= 0) return result;
  const amount = Math.floor(output);
  const allocations = weights.map((item) => {
    const numerator = amount * item.weight;
    return {
      participant: item.participant,
      base: Math.floor(numerator / totalWeight),
      remainder: numerator % totalWeight
    };
  });
  let assigned = 0;
  for (const allocation of allocations) {
    result.set(allocation.participant.participantId, allocation.base);
    assigned += allocation.base;
  }
  for (const allocation of allocations.sort((left, right) =>
    right.remainder - left.remainder
    || left.participant.participantId.localeCompare(right.participant.participantId)
  )) {
    if (assigned >= amount) break;
    result.set(
      allocation.participant.participantId,
      (result.get(allocation.participant.participantId) ?? 0) + 1
    );
    assigned += 1;
  }
  return result;
}

export function selectOccupationParticipant<T extends {
  participantId: string;
  playerId: string;
  orderId: string | null;
  troopsAfter: number;
  effectiveOutput: number;
  arrivalAt: Date;
}>(
  candidates: readonly T[],
  capacities: ReadonlyMap<string, OccupationCapacity>
): T | undefined {
  return selectOccupationPlayer(candidates, capacities)?.representative;
}

/**
 * Occupation strength belongs to a player, not to an individual fleet. A
 * coordinated attack can contribute several fleets for the same player, so
 * selecting the single largest participant would let another player's lone
 * fleet win despite having less combined effective output.
 */
export function selectOccupationPlayer<T extends {
  participantId: string;
  playerId: string;
  orderId: string | null;
  troopsAfter: number;
  effectiveOutput: number;
  arrivalAt: Date;
}>(
  candidates: readonly T[],
  capacities: ReadonlyMap<string, OccupationCapacity>
): { playerId: string; participants: T[]; representative: T } | undefined {
  const grouped = new Map<string, T[]>();
  for (const candidate of candidates) {
    if (candidate.orderId === null) continue;
    const group = grouped.get(candidate.playerId) ?? [];
    group.push(candidate);
    grouped.set(candidate.playerId, group);
  }

  return [...grouped.entries()]
    .map(([playerId, participants]) => {
      const ordered = [...participants].sort((left, right) =>
        left.arrivalAt.getTime() - right.arrivalAt.getTime()
        || left.participantId.localeCompare(right.participantId)
      );
      const troopCarriers = ordered.filter((participant) => participant.troopsAfter > 0);
      return {
        playerId,
        participants: ordered,
        representative: troopCarriers[0] ?? ordered[0]!,
        effectiveOutput: participants.reduce((sum, participant) => sum + participant.effectiveOutput, 0),
        arrivalAt: (troopCarriers[0] ?? ordered[0]!).arrivalAt,
        hasTroops: troopCarriers.length > 0
      };
    })
    .filter((group) => {
      if (!group.hasTroops) return false;
      const capacity = capacities.get(group.playerId);
      return capacity !== undefined && canOccupyTarget(capacity);
    })
    .sort((left, right) => right.effectiveOutput - left.effectiveOutput
      || left.arrivalAt.getTime() - right.arrivalAt.getTime()
      || left.playerId.localeCompare(right.playerId))
    .at(0);
}

async function awardTerminalBattleExperience(
  tx: Parameters<Parameters<Database["orm"]["transaction"]>[0]>[0],
  input: {
    engagement: typeof battleEngagements.$inferSelect;
    target: typeof planets.$inferSelect;
    committed: readonly BattlePhase[];
    occupied: boolean;
    occupationWinnerId?: string | null;
    combatKillsByOwnerAndModel?: CombatKillsByOwnerAndModel;
    xpRuleVersion?: string;
    occurredAt: Date;
  }
): Promise<void> {
  const playtestRules = seasonXpRules.battle.mk2PerKillCandidate;
  const usesPlaytestXp = input.xpRuleVersion === playtestRules.ruleVersion;
  if (input.xpRuleVersion !== undefined && !usesPlaytestXp) {
    throw new Error(`Unsupported battle XP rule version: ${input.xpRuleVersion}`);
  }
  let playtestKillAttribution: CombatKillsByOwnerAndModel | undefined;
  if (usesPlaytestXp) {
    if (!usesWorkbookCombat(input.engagement.ruleVersion)) {
      throw new Error(`Unsupported battle XP and combat rule combination: ${input.xpRuleVersion}/${input.engagement.ruleVersion}`);
    }
    if (input.combatKillsByOwnerAndModel === undefined) {
      throw new Error(`Workbook battle kill attribution is unavailable: ${input.engagement.id}`);
    }
    playtestKillAttribution = input.combatKillsByOwnerAndModel;
  }

  const attackerContribution = input.committed.reduce(
    (total, phase) => total + effectiveLoss(phase.defenderLosses),
    0
  );
  const defenderContribution = input.committed.reduce(
    (total, phase) => total + effectiveLoss(phase.attackerLosses),
    0
  );
  const totalDestroyed = attackerContribution + defenderContribution;
  if (totalDestroyed === 0 && !input.occupied) return;

  const participants = await tx.select({
    playerId: battleEngagementParticipants.playerId,
    side: battleEngagementParticipants.side
  })
    .from(battleEngagementParticipants)
    .where(eq(battleEngagementParticipants.engagementId, input.engagement.id));
  const attackerIds = [...new Set([
    input.engagement.attackerId,
    ...participants.filter((participant) => participant.side === "attacker")
      .map((participant) => participant.playerId)
  ])].sort();
  const xpParticipantIds = [...new Set([
    ...attackerIds,
    ...participants.map((participant) => participant.playerId),
    input.engagement.defenderId,
    input.occupationWinnerId
  ].filter((id): id is string => Boolean(id)))];
  const npcIds = new Set((await tx.select({ playerId: voidNpcPlayers.playerId }).from(voidNpcPlayers)
    .where(inArray(voidNpcPlayers.playerId, xpParticipantIds))).map(npc => npc.playerId));
  for (const attackerId of attackerIds) {
    if (await lockAllianceOwnerRelation(tx, attackerId, input.engagement.defenderId)) return;
  }

  if (playtestKillAttribution !== undefined) {
    const attackerIdSet = new Set(attackerIds);
    const rules = seasonXpRules.battle;
    const awards = calculatePlaytestMk2BattleXpAwards(
      playtestKillAttribution,
      new Set(xpParticipantIds),
      npcIds
    );
    for (const award of awards) {
      await awardCommanderExperience(tx, {
        playerId: award.playerId,
        eventId: `battle:${input.engagement.id}:${award.playerId}`,
        eventKind: "battle",
        repeatKey: `battle:${attackerIdSet.has(award.playerId)
          ? input.engagement.defenderId ?? input.target.id
          : input.engagement.attackerId}`,
        baseXp: award.baseXp,
        bandBaseXp: rules.repeatBandBaseXp,
        eligibleForCatchUp: false,
        occurredAt: input.occurredAt,
        xpRuleVersion: playtestRules.ruleVersion
      });
    }
  } else if (totalDestroyed > 0) {
    const rules = seasonXpRules.battle;
    const basePool = rules.basePoolXp + Math.floor(
      Math.min(totalDestroyed, rules.destroyedTonnageCap) / rules.destroyedTonnagePerXp
    );
    const winnerId = input.occupied
      ? input.occupationWinnerId ?? input.engagement.attackerId
      : input.engagement.defenderId;
    const loserId = input.occupied
      ? input.engagement.defenderId
      : input.engagement.attackerId;
    if (winnerId) {
      const loserContribution = input.occupied ? defenderContribution : attackerContribution;
      const proportionalLoserShare = Math.floor(basePool * loserContribution / totalDestroyed);
      const loserShare = Math.min(
        proportionalLoserShare,
        Math.floor(basePool * rules.loserShareCapPpm / 1_000_000)
      );
      const winnerShare = basePool - loserShare;
      const winnerBonus = Math.floor(basePool * rules.winnerBonusPpm / 1_000_000);
      const repeatKey = (playerId: string) => `battle:${
        playerId === input.engagement.attackerId
          ? input.engagement.defenderId ?? input.target.id
          : input.engagement.attackerId
      }`;
      const baseAwards = [
        ...(loserId && loserShare > 0 ? [{ playerId: loserId, baseXp: loserShare }] : []),
        { playerId: winnerId, baseXp: winnerShare }
      ].sort((left, right) => left.playerId.localeCompare(right.playerId));
      for (const award of baseAwards) {
        if (npcIds.has(award.playerId)) continue;
        await awardCommanderExperience(tx, {
          playerId: award.playerId,
          eventId: `battle:${input.engagement.id}:${award.playerId}`,
          eventKind: "battle",
          repeatKey: repeatKey(award.playerId),
          baseXp: award.baseXp,
          bandBaseXp: rules.repeatBandBaseXp,
          eligibleForCatchUp: false,
          occurredAt: input.occurredAt,
          xpRuleVersion: seasonXpRules.ruleVersion
        });
      }
      if (!npcIds.has(winnerId)) await awardCommanderExperience(tx, {
        playerId: winnerId,
        eventId: `battle:${input.engagement.id}:winner-bonus:${winnerId}`,
        eventKind: "battle-winner",
        repeatKey: repeatKey(winnerId),
        baseXp: winnerBonus,
        bandBaseXp: rules.repeatBandBaseXp,
        eligibleForCatchUp: false,
        occurredAt: input.occurredAt,
        xpRuleVersion: seasonXpRules.ruleVersion
      });
    }
  }

  if (input.occupied && !npcIds.has(input.occupationWinnerId ?? input.engagement.attackerId)) {
    const rules = seasonXpRules.occupation;
    const baseXp = rules.baseXp
      + rules.strategicLevelXp * rules.strategicLevelBySlots(input.target.slots);
    await awardCommanderExperience(tx, {
      playerId: input.occupationWinnerId ?? input.engagement.attackerId,
      eventId: `battle:${input.engagement.id}:occupation`,
      eventKind: "occupation",
      repeatKey: `occupation:${input.target.id}`,
      baseXp,
      bandBaseXp: baseXp,
      eligibleForCatchUp: false,
      occurredAt: input.occurredAt,
      xpRuleVersion: seasonXpRules.ruleVersion
    });
  }
}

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

function compositionWithTroops(ships: Record<string, number>, troops: number) {
  return { ...ships, troops };
}

function aggregateParticipantShips(
  participants: readonly typeof battleEngagementParticipants.$inferSelect[],
  side: "attacker" | "defender"
): Record<string, number> {
  const result: Record<string, number> = {};
  for (const participant of participants) {
    if (participant.side !== side) continue;
    for (const [shipModel, count] of Object.entries(participant.shipsAfter)) {
      result[shipModel] = (result[shipModel] ?? 0) + count;
    }
  }
  return result;
}

function mergeShipCounts(
  ...groups: readonly Readonly<Record<string, number>>[]
): Record<string, number> {
  const result: Record<string, number> = {};
  for (const group of groups) {
    for (const [shipModel, count] of Object.entries(group)) {
      if (count > 0) result[shipModel] = (result[shipModel] ?? 0) + count;
    }
  }
  return result;
}

function aggregateParticipantTroops(
  participants: readonly typeof battleEngagementParticipants.$inferSelect[],
  side: "attacker" | "defender"
): number {
  return participants.reduce(
    (total, participant) => total + (participant.side === side ? participant.troopsAfter : 0),
    0
  );
}

function sameUnitCounts(
  left: Readonly<Record<string, number>>,
  right: Readonly<Record<string, number>>
): boolean {
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  for (const key of keys) {
    if ((left[key] ?? 0) !== (right[key] ?? 0)) return false;
  }
  return true;
}

async function replaceFleetShipsBatch(
  tx: Parameters<Parameters<Database["orm"]["transaction"]>[0]>[0],
  shipsByFleetId: ReadonlyMap<string, Record<string, number>>
): Promise<void> {
  const fleetIds = [...shipsByFleetId.keys()];
  if (fleetIds.length === 0) return;
  for (const fleetIdBatch of chunks(fleetIds, 1_000)) {
    await tx.delete(fleetShips).where(inArray(fleetShips.fleetId, fleetIdBatch));
  }
  const rows = [...shipsByFleetId.entries()].flatMap(([fleetId, ships]) =>
    Object.entries(ships)
      .filter(([, count]) => count > 0)
      .map(([shipModel, count]) => ({ fleetId, shipModel, count }))
  );
  for (const rowBatch of chunks(rows, 1_000)) {
    await tx.insert(fleetShips).values(rowBatch);
  }
}


function addShipLosses(
  after: Record<string, number>,
  committed: readonly BattlePhase[],
  side: "attackerLosses" | "defenderLosses"
): Record<string, number> {
  const before = { ...after };
  for (const phase of committed) {
    for (const [unitType, count] of Object.entries(phase[side])) {
      if (unitType === "troops") continue;
      before[unitType] = (before[unitType] ?? 0) + count;
    }
  }
  return before;
}

function troopLosses(
  committed: readonly BattlePhase[],
  side: "attackerLosses" | "defenderLosses"
): number {
  return committed.reduce((total, phase) => total + (phase[side].troops ?? 0), 0);
}

function allocateLossesAcrossParticipants(
  participants: Array<{ participantId: string; units: Record<string, number> }>,
  losses: Record<string, number>
): Map<string, Record<string, number>> {
  const result = new Map<string, Record<string, number>>(
    participants.map((participant) => [participant.participantId, {}])
  );
  for (const [unitType, requested] of Object.entries(losses)) {
    if (unitType === "troops" || requested <= 0) continue;
    const total = participants.reduce((sum, participant) => sum + (participant.units[unitType] ?? 0), 0);
    if (total <= 0) continue;
    const amount = Math.min(requested, total);
    const remainders = participants.map((participant) => {
      const available = participant.units[unitType] ?? 0;
      const numerator = amount * available;
      const base = Math.floor(numerator / total);
      return { participant, base, remainder: numerator % total };
    });
    let assigned = remainders.reduce((sum, item) => sum + item.base, 0);
    for (const item of remainders) {
      result.get(item.participant.participantId)![unitType] = item.base;
    }
    for (const item of remainders.sort((left, right) =>
      right.remainder - left.remainder || left.participant.participantId.localeCompare(right.participant.participantId)
    )) {
      if (assigned >= amount) break;
      result.get(item.participant.participantId)![unitType] += 1;
      assigned += 1;
    }
  }
  const troopAmount = losses.troops ?? 0;
  if (troopAmount > 0) {
    const total = participants.reduce((sum, participant) => sum + (participant.units.troops ?? 0), 0);
    const amount = Math.min(troopAmount, total);
    const remainders = participants.map((participant) => {
      const available = participant.units.troops ?? 0;
      const numerator = amount * available;
      return { participant, base: Math.floor(numerator / Math.max(1, total)), remainder: numerator % Math.max(1, total) };
    });
    let assigned = 0;
    for (const item of remainders) {
      result.get(item.participant.participantId)!.troops = item.base;
      assigned += item.base;
    }
    for (const item of remainders.sort((left, right) =>
      right.remainder - left.remainder || left.participant.participantId.localeCompare(right.participant.participantId)
    )) {
      if (assigned >= amount) break;
      result.get(item.participant.participantId)!.troops += 1;
      assigned += 1;
    }
  }
  return result;
}

async function applyCommittedUnits(
  tx: Parameters<Parameters<Database["orm"]["transaction"]>[0]>[0],
  input: {
    target: typeof planets.$inferSelect;
    attacker: typeof fleets.$inferSelect;
    defenders: Array<typeof fleets.$inferSelect>;
    garrison: typeof planetGarrisons.$inferSelect | undefined;
    defenderShipRows: Array<typeof planetGarrisonShips.$inferSelect>;
    defenderFleetShipRows: Array<typeof fleetShips.$inferSelect>;
    engagementId: string;
    commit: PhaseCommit;
    shipSurvivorsByFleetId?: Record<string, Record<string, number>>;
    harborDefenderIds: ReadonlySet<string>;
    wipeLosingSideShips: boolean;
  }
): Promise<void> {
  const attackerParticipants = await tx.select().from(battleEngagementParticipants)
    .where(and(
      eq(battleEngagementParticipants.engagementId, input.engagementId),
      eq(battleEngagementParticipants.side, "attacker")
    ))
    .orderBy(asc(battleEngagementParticipants.participantId))
    .for("update");
  const participants: Array<{
    participantId: string;
    fleetId: string;
    shipsAfter: Record<string, number>;
    troopsAfter: number;
  }> = attackerParticipants.length > 0
    ? attackerParticipants
    : [{ participantId: input.attacker.id, fleetId: input.attacker.id, shipsAfter: Object.fromEntries(
        (await tx.select().from(fleetShips).where(eq(fleetShips.fleetId, input.attacker.id)))
          .map((ship) => [ship.shipModel, ship.count])
      ), troopsAfter: input.attacker.troops }];
  const allocations = allocateLossesAcrossParticipants(
    participants.map((participant) => ({
      participantId: participant.participantId,
      units: { ...participant.shipsAfter, troops: participant.troopsAfter }
    })),
    input.commit.phase.attackerLosses
  );
  const attackerLosesShipPhase = input.wipeLosingSideShips
    && input.commit.phase.phase === "ship"
    && input.commit.phase.outcome === "defender";
  const effectiveOutputAllocations = allocateEffectiveOutputAcrossParticipants(
    participants,
    effectiveLoss(input.commit.phase.defenderLosses)
  );
  const participantFleetIds = [...new Set(participants.map((participant) => participant.fleetId))].sort();
  const [participantFleetRows, participantShipRows] = await Promise.all([
    tx.select().from(fleets).where(inArray(fleets.id, participantFleetIds))
      .orderBy(asc(fleets.id)).for("update"),
    tx.select().from(fleetShips).where(inArray(fleetShips.fleetId, participantFleetIds))
  ]);
  const participantFleetById = new Map(participantFleetRows.map((fleet) => [fleet.id, fleet]));
  const participantShipsByFleetId = Map.groupBy(participantShipRows, (ship) => ship.fleetId);
  const nextAttackerShips = new Map<string, Record<string, number>>();
  const attackerFleetUpdates: Array<{ id: string; troops: number }> = [];
  const attackerParticipantUpdates: Array<{
    participantId: string;
    shipsAfter: Record<string, number>;
    troopsAfter: number;
    effectiveOutput: number;
  }> = [];
  const persistedAttackerParticipantIds = new Set(
    attackerParticipants.map((participant) => participant.participantId)
  );
  const persistedAttackerParticipantById = new Map(
    attackerParticipants.map((participant) => [participant.participantId, participant])
  );
  for (const participant of participants) {
    const participantFleet = participantFleetById.get(participant.fleetId);
    if (!participantFleet) continue;
    const currentShips = Object.fromEntries((participantShipsByFleetId.get(participant.fleetId) ?? [])
      .map((ship) => [ship.shipModel, ship.count]));
    const directShipsAfter = input.shipSurvivorsByFleetId?.[participant.fleetId];
    const losses = directShipsAfter
      ? Object.fromEntries(Object.entries(participant.shipsAfter).map(([model, count]) => [
          model, Math.max(0, count - (directShipsAfter[model] ?? 0))
        ]))
      : allocations.get(participant.participantId) ?? {};
    const nextShips = attackerLosesShipPhase
      ? Object.fromEntries(Object.entries(currentShips).filter(([model]) => isFreighterModel(model)))
      : { ...currentShips };
    for (const [model, loss] of Object.entries(losses)) {
      if (model !== "troops") nextShips[model] = Math.max(0, (nextShips[model] ?? 0) - loss);
    }
    if (!sameUnitCounts(currentShips, nextShips)) {
      nextAttackerShips.set(participant.fleetId, nextShips);
    }
    const nextTroops = Math.max(0, participantFleet.troops - (losses.troops ?? 0));
    if (nextTroops !== participantFleet.troops) {
      attackerFleetUpdates.push({ id: participant.fleetId, troops: nextTroops });
    }
    const participantShipsAfter = attackerLosesShipPhase
      ? Object.fromEntries(Object.entries(participant.shipsAfter).filter(([model]) => isFreighterModel(model)))
      : directShipsAfter ?? Object.fromEntries(
      Object.entries(participant.shipsAfter).map(([model, count]) => [
        model, Math.max(0, count - (losses[model] ?? 0))
      ])
    );
    if (persistedAttackerParticipantIds.has(participant.participantId)) {
      const persisted = persistedAttackerParticipantById.get(participant.participantId)!;
      const participantTroopsAfter = Math.max(0, participant.troopsAfter - (losses.troops ?? 0));
      const participantEffectiveOutput = persisted.effectiveOutput
        + (effectiveOutputAllocations.get(participant.participantId) ?? 0);
      if (!sameUnitCounts(persisted.shipsAfter, participantShipsAfter)
        || persisted.troopsAfter !== participantTroopsAfter
        || persisted.effectiveOutput !== participantEffectiveOutput) {
        attackerParticipantUpdates.push({
        participantId: participant.participantId,
        shipsAfter: participantShipsAfter,
        troopsAfter: participantTroopsAfter,
        effectiveOutput: participantEffectiveOutput
        });
      }
    }
  }
  for (const batch of chunks(attackerFleetUpdates, 1_000)) {
    const rows = sql.join(batch.map((update) => sql`(
      ${update.id}::text,
      ${update.troops}::integer
    )`), sql`, `);
    await tx.execute(sql`
      update ${fleets} as fleet set troops = next_state.troops
      from (values ${rows}) as next_state(id, troops)
      where fleet.id = next_state.id
    `);
  }
  for (const batch of chunks(attackerParticipantUpdates, 1_000)) {
    const rows = sql.join(batch.map((update) => sql`(
      ${update.participantId}::text,
      ${JSON.stringify(update.shipsAfter)}::jsonb,
      ${update.troopsAfter}::integer,
      ${update.effectiveOutput}::integer
    )`), sql`, `);
    await tx.execute(sql`
      update ${battleEngagementParticipants} as participant set
        ships_after = next_state.ships_after,
        troops_after = next_state.troops_after,
        effective_output = next_state.effective_output
      from (values ${rows}) as next_state(
        participant_id, ships_after, troops_after, effective_output
      )
      where participant.participant_id = next_state.participant_id
    `);
  }
  await replaceFleetShipsBatch(tx, nextAttackerShips);

  const defenderFleetShipsByFleet = Map.groupBy(
    input.defenderFleetShipRows,
    (ship) => ship.fleetId
  );
  const defenseSources = [
    {
      id: `planet:${input.target.id}`,
      units: compositionWithTroops(
        Object.fromEntries(input.defenderShipRows
          .filter((ship) => !isFreighterModel(ship.shipModel))
          .map((ship) => [ship.shipModel, ship.count])),
        input.garrison?.troops ?? 0
      )
    },
    ...input.defenders.map((defender) => ({
      id: defender.id,
      units: compositionWithTroops(
        Object.fromEntries(
          (defenderFleetShipsByFleet.get(defender.id) ?? [])
            .filter((ship) => !isFreighterModel(ship.shipModel))
            .map((ship) => [ship.shipModel, ship.count])
        ),
        defender.troops
      )
    }))
  ];
  const allocated = allocateSurvivors(
    defenseSources,
    compositionWithTroops(
      Object.fromEntries(Object.entries(input.commit.state.defender).filter(([model]) => !isFreighterModel(model))),
      input.commit.state.groundDefense
    )
  );
  const planetAfter = input.shipSurvivorsByFleetId
    ? compositionWithTroops(
        input.shipSurvivorsByFleetId[`garrison:${input.target.id}`] ?? {},
        input.commit.phase.phase === "ship" ? input.garrison?.troops ?? 0 : allocated.get(`planet:${input.target.id}`)?.troops ?? 0
      )
    : allocated?.get(`planet:${input.target.id}`) ?? {};
  const nextPlanetTroops = planetAfter.troops ?? 0;
  if (input.garrison) {
    if (input.garrison.troops !== nextPlanetTroops) {
      await tx.update(planetGarrisons).set({ troops: nextPlanetTroops })
        .where(eq(planetGarrisons.planetId, input.target.id));
    }
  } else {
    await tx.insert(planetGarrisons).values({
      planetId: input.target.id,
      troops: nextPlanetTroops
    });
  }
  const defenderLosesShipPhase = input.wipeLosingSideShips
    && input.commit.phase.phase === "ship"
    && input.commit.phase.outcome === "attacker";
  const planetFreighters = input.commit.occupied ? {} : Object.fromEntries(
    input.defenderShipRows
      .filter((ship) => isFreighterModel(ship.shipModel))
      .map((ship) => [ship.shipModel, ship.count])
  );
  const planetShips = Object.entries({ ...planetFreighters, ...planetAfter })
    .filter(([unitType, count]) => unitType !== "troops" && count > 0)
    .map(([shipModel, count]) => ({ planetId: input.target.id, shipModel, count }));
  const currentPlanetShips = Object.fromEntries(
    input.defenderShipRows.map((ship) => [ship.shipModel, ship.count])
  );
  const nextPlanetShips = Object.fromEntries(
    planetShips.map((ship) => [ship.shipModel, ship.count])
  );
  if (!sameUnitCounts(currentPlanetShips, nextPlanetShips)) {
    await tx.delete(planetGarrisonShips)
      .where(eq(planetGarrisonShips.planetId, input.target.id));
    if (planetShips.length > 0) await tx.insert(planetGarrisonShips).values(planetShips);
  }
  const defenderParticipantRows = input.defenders.length === 0
    ? []
    : await tx.select().from(battleEngagementParticipants)
        .where(and(
          eq(battleEngagementParticipants.engagementId, input.engagementId),
          eq(battleEngagementParticipants.side, "defender"),
          inArray(battleEngagementParticipants.fleetId, input.defenders.map((defender) => defender.id))
        ));
  const defenderParticipantByFleetId = new Map(
    defenderParticipantRows.map((participant) => [participant.fleetId, participant])
  );
  const nextDefenderShips = new Map<string, Record<string, number>>();
  const defenderFleetUpdates: Array<{
    id: string;
    troops: number;
    stationedPlanetId: string | null;
  }> = [];
  const defenderParticipantUpdates: Array<{
    participantId: string;
    shipsAfter: Record<string, number>;
    troopsAfter: number;
  }> = [];
  for (const defender of input.defenders) {
    const after = defenderLosesShipPhase
      ? compositionWithTroops({}, input.commit.phase.phase === "ship" ? defender.troops : allocated.get(defender.id)?.troops ?? 0)
      : input.shipSurvivorsByFleetId
      ? compositionWithTroops(
          input.shipSurvivorsByFleetId[defender.id] ?? {},
          input.commit.phase.phase === "ship" ? defender.troops : allocated.get(defender.id)?.troops ?? 0
        )
      : allocated?.get(defender.id) ?? {};
    const preservedFreighters = !input.wipeLosingSideShips && input.commit.occupied && !input.harborDefenderIds.has(defender.id) ? {} : Object.fromEntries(
      (defenderFleetShipsByFleet.get(defender.id) ?? [])
        .filter((ship) => isFreighterModel(ship.shipModel))
        .map((ship) => [ship.shipModel, ship.count])
    );
    const nextDefenderTroops = after.troops ?? 0;
    const nextStationedPlanetId = input.commit.occupied ? null : defender.stationedPlanetId;
    if (nextDefenderTroops !== defender.troops
      || nextStationedPlanetId !== defender.stationedPlanetId) {
      defenderFleetUpdates.push({
        id: defender.id,
        troops: nextDefenderTroops,
        stationedPlanetId: nextStationedPlanetId
      });
    }
    const currentDefenderShips = Object.fromEntries(
      (defenderFleetShipsByFleet.get(defender.id) ?? [])
        .map((ship) => [ship.shipModel, ship.count])
    );
    const defenderShipsAfter = {
      ...preservedFreighters,
      ...Object.fromEntries(
        Object.entries(after).filter(([unitType]) => unitType !== "troops")
      )
    };
    if (!sameUnitCounts(currentDefenderShips, defenderShipsAfter)) {
      nextDefenderShips.set(defender.id, defenderShipsAfter);
    }
    const defenderParticipant = defenderParticipantByFleetId.get(defender.id);
    if (defenderParticipant) {
      const participantShipsAfter = {
          ...(input.wipeLosingSideShips ? preservedFreighters : {}),
          ...Object.fromEntries(Object.entries(after)
            .filter(([unitType, count]) => unitType !== "troops" && count > 0))
      };
      if (!sameUnitCounts(defenderParticipant.shipsAfter, participantShipsAfter)
        || defenderParticipant.troopsAfter !== nextDefenderTroops) {
        defenderParticipantUpdates.push({
          participantId: defenderParticipant.participantId,
          shipsAfter: participantShipsAfter,
          troopsAfter: nextDefenderTroops
        });
      }
    }
  }
  for (const batch of chunks(defenderFleetUpdates, 1_000)) {
    const rows = sql.join(batch.map((update) => sql`(
      ${update.id}::text,
      ${update.troops}::integer,
      ${update.stationedPlanetId}::text
    )`), sql`, `);
    await tx.execute(sql`
      update ${fleets} as fleet set
        troops = next_state.troops,
        stationed_planet_id = next_state.stationed_planet_id
      from (values ${rows}) as next_state(id, troops, stationed_planet_id)
      where fleet.id = next_state.id
    `);
  }
  for (const batch of chunks(defenderParticipantUpdates, 1_000)) {
    const rows = sql.join(batch.map((update) => sql`(
      ${update.participantId}::text,
      ${JSON.stringify(update.shipsAfter)}::jsonb,
      ${update.troopsAfter}::integer
    )`), sql`, `);
    await tx.execute(sql`
      update ${battleEngagementParticipants} as participant set
        ships_after = next_state.ships_after,
        troops_after = next_state.troops_after
      from (values ${rows}) as next_state(participant_id, ships_after, troops_after)
      where participant.participant_id = next_state.participant_id
    `);
  }
  await replaceFleetShipsBatch(tx, nextDefenderShips);
}

async function createTerminalReport(
  tx: Parameters<Parameters<Database["orm"]["transaction"]>[0]>[0],
  input: {
    engagement: typeof battleEngagements.$inferSelect;
    order: typeof fleetOrders.$inferSelect;
    target: typeof planets.$inferSelect;
    defenders: Array<typeof fleets.$inferSelect>;
    committed: BattlePhase[];
    state: PhaseCommit["state"];
    occupied: boolean;
    now: Date;
    participants: Array<typeof battleEngagementParticipants.$inferSelect>;
    battleSnapshot?: BattleSnapshot;
    snapshotHash?: string;
    plunder?: NonNullable<BattleReport["plunder"]>;
  }
): Promise<BattleReport> {
  const attackerAfter = aggregateParticipantShips(input.participants, "attacker");
  const [planetGarrison, planetShipRows] = await Promise.all([
    tx.select().from(planetGarrisons)
      .where(eq(planetGarrisons.planetId, input.target.id))
      .then((rows) => rows[0]),
    tx.select().from(planetGarrisonShips)
      .where(eq(planetGarrisonShips.planetId, input.target.id))
  ]);
  const defenderAfter = mergeShipCounts(
    aggregateParticipantShips(input.participants, "defender"),
    Object.fromEntries(planetShipRows
      .filter((ship) => !isFreighterModel(ship.shipModel))
      .map((ship) => [ship.shipModel, ship.count]))
  );
  const carrierModelByFleetId = new Map(
    (input.battleSnapshot?.sides ?? []).flatMap((side) => side.fleets)
      .filter((fleet) => fleet.carrierModel)
      .map((fleet) => [fleet.fleetId, fleet.carrierModel!] as const)
  );
  const report = BattleReportSchema.parse({
    id: randomUUID(),
    orderId: input.order.id,
    attackerId: input.order.actorId,
    defenderId: input.engagement.defenderId,
    targetPlanetId: input.target.id,
    targetPlanetName: input.target.name,
    createdAt: input.now.toISOString(),
    ruleVersion: input.engagement.ruleVersion,
    seed: input.engagement.seed,
    ...(input.snapshotHash ? { snapshotHash: input.snapshotHash } : {}),
    attackerBefore: addShipLosses(input.state.attacker, input.committed, "attackerLosses"),
    attackerAfter,
    defenderBefore: addShipLosses(input.state.defender, input.committed, "defenderLosses"),
    defenderAfter,
    groundAttackBefore: input.state.groundAttack
      + troopLosses(input.committed, "attackerLosses"),
    groundAttackAfter: aggregateParticipantTroops(input.participants, "attacker"),
    groundDefenseBefore: input.state.groundDefense
      + troopLosses(input.committed, "defenderLosses"),
    groundDefenseAfter: aggregateParticipantTroops(input.participants, "defender")
      + (planetGarrison?.troops ?? 0),
    spaceWinner: input.committed[0]?.outcome,
    ...(input.plunder ? { plunder: input.plunder } : {}),
    ...(input.battleSnapshot?.combatEventVersion === "allied-tech-void-offense-2026-10" ? {
      activityModifiers: [{
        kind: "alliedTechVoidOffense" as const,
        side: input.battleSnapshot.combatEventSide??"attacker",
        combatStrengthPpm: 2_000_000 as const
      }]
    } : {}),
    occupied: input.occupied,
    phases: input.committed,
    participants: input.participants.map((participant) => ({
      fleetId: participant.fleetId,
      playerId: participant.playerId,
      side: participant.side as "attacker" | "defender",
      shipsBefore: participant.shipsBefore,
      shipsAfter: participant.shipsAfter,
      troopsBefore: participant.troopsBefore,
      troopsAfter: participant.troopsAfter,
      effectiveOutput: participant.effectiveOutput,
      ...(carrierModelByFleetId.has(participant.fleetId)
        ? { carrierModel: carrierModelByFleetId.get(participant.fleetId) }
        : {}),
      carrierDestroyed: participant.terminalAction === "destroyed",
      terminalAction: participant.terminalAction as "stationed" | "returning" | "destroyed" | "spent" | "rejected" | null
    }))
  });
  await tx.insert(reports).values({
    id: report.id,
    category: "battle",
    orderId: input.order.id,
    ruleVersion: report.ruleVersion,
    payload: report,
    createdAt: input.now
  });
  const participantIds = [...new Set([
    input.order.actorId,
    input.engagement.defenderId,
    ...input.defenders.map((defender) => defender.ownerId),
    ...input.participants.map((participant) => participant.playerId)
  ].filter((id): id is string => Boolean(id)))];
  for (const batch of chunks(participantIds, 1_000)) {
    await tx.insert(reportParticipants).values(batch.map((playerId) => ({ reportId: report.id, playerId })));
  }
  return report;
}

type PhaseWorkerInput = {
  db: Database;
  jobId: string;
  expectedLeaseUntil: Date;
  engagementId: string;
  now: Date;
  afterDomainResolve?: (commit: PhaseCommit) => void;
  afterExperiencePrelock?: () => Promise<void>;
};
type BattleTx = Parameters<Parameters<Database['orm']['transaction']>[0]>[0];

async function resolvingAttackOrdersInCombatWindow(
  tx: BattleTx,
  targetPlanetId: string,
  combatAt: Date
) {
  return tx.select().from(fleetOrders).where(and(
    eq(fleetOrders.targetPlanetId, targetPlanetId),
    eq(fleetOrders.kind, "attack"),
    eq(fleetOrders.status, "resolving"),
    gt(fleetOrders.dueAt, new Date(combatAt.getTime() - BATTLE_WINDOW_MS)),
    lte(fleetOrders.dueAt, combatAt)
  )).orderBy(asc(fleetOrders.id));
}

type ResolvingAttackOrder = Awaited<ReturnType<typeof resolvingAttackOrdersInCombatWindow>>[number];

type BattlePlunderSettlement = {
  report: NonNullable<BattleReport["plunder"]>;
  additionsByFleetId: Map<string, { metal: number; gas: number; crystal: number }>;
};

async function settleBattlePlunder(
  tx: BattleTx,
  input: {
    target: typeof planets.$inferSelect;
    spaceWinner: string | undefined;
    occupied: boolean;
    now: Date;
    participants: Array<typeof battleEngagementParticipants.$inferSelect>;
    fleetRows: Array<typeof fleets.$inferSelect>;
  }
): Promise<BattlePlunderSettlement | undefined> {
  if (input.spaceWinner !== "attacker" || input.occupied || input.target.ownerId === null) {
    return undefined;
  }
  const fleetById = new Map(input.fleetRows.map((fleet) => [fleet.id, fleet]));
  const eligibleParticipants = input.participants
    .filter((participant) => participant.side === "attacker"
      && participant.terminalAction === null
      && ((participant.shipsAfter.freighterMk1 ?? 0) > 0
        || (participant.shipsAfter.freighterMk2 ?? 0) > 0))
    .sort((left, right) => left.arrivalAt.getTime() - right.arrivalAt.getTime()
      || left.participantId.localeCompare(right.participantId))
    .filter((participant) => fleetById.get(participant.fleetId)?.status !== "destroyed");
  if (eligibleParticipants.length === 0) return undefined;

  const multiplierByPlayerId = new Map<string, number>();
  for (const playerId of [...new Set(eligibleParticipants.map((participant) => participant.playerId))].sort()) {
    multiplierByPlayerId.set(playerId, await cargoTonnageMultiplierPpm(tx, playerId));
  }
  const plunderFleets = eligibleParticipants.flatMap((participant) => {
    const fleet = fleetById.get(participant.fleetId);
    if (!fleet) return [];
    const capacity = effectiveFleetTonnageCapacity(
      participant.shipsAfter,
      multiplierByPlayerId.get(participant.playerId) ?? 1_000_000
    );
    const used = fleet.troops + fleet.cargoSpyDrones
      + fleet.cargoMetal + fleet.cargoGas + fleet.cargoCrystal;
    const availableTonnage = Math.max(0, capacity - used);
    return availableTonnage > 0
      ? [{ fleetId: fleet.id, playerId: participant.playerId, availableTonnage }]
      : [];
  });
  if (plunderFleets.length === 0) return undefined;

  const [storedEconomy] = await tx.select({ ownerId: planetEconomies.ownerId })
    .from(planetEconomies).where(eq(planetEconomies.planetId, input.target.id));
  // Historical or repair-in-progress saves may temporarily lack a matching
  // economy row. The battle remains authoritative; only optional plunder is
  // skipped until the planet state is repaired.
  if (!storedEconomy || storedEconomy.ownerId !== input.target.ownerId) return undefined;
  const economy = await accrueLockedPlanetEconomy(tx, input.target.id, input.now);
  const plan = planBattlePlunder({
    inventory: {
      metal: economy.inventoryMetal,
      gas: economy.inventoryGas,
      crystal: economy.inventoryCrystal
    },
    capacity: {
      metal: economy.capacityMetal,
      gas: economy.capacityGas,
      crystal: economy.capacityCrystal
    },
    fleets: plunderFleets
  });
  if (plan.total.metal + plan.total.gas + plan.total.crystal === 0) return undefined;

  await tx.update(planetEconomies).set({
    inventoryMetal: plan.planetAfter.metal,
    inventoryGas: plan.planetAfter.gas,
    inventoryCrystal: plan.planetAfter.crystal,
    stateVersion: sql`${planetEconomies.stateVersion} + 1`
  }).where(eq(planetEconomies.planetId, input.target.id));
  for (const fleetBatch of chunks(plan.fleets, 1_000)) {
    const rows = sql.join(fleetBatch.map((allocation) => sql`(
      ${allocation.fleetId}::text,
      ${allocation.resources.metal}::integer,
      ${allocation.resources.gas}::integer,
      ${allocation.resources.crystal}::integer
    )`), sql`, `);
    await tx.execute(sql`
      update fleets as fleet set
        cargo_metal = fleet.cargo_metal + plunder.metal,
        cargo_gas = fleet.cargo_gas + plunder.gas,
        cargo_crystal = fleet.cargo_crystal + plunder.crystal
      from (values ${rows}) as plunder(id, metal, gas, crystal)
      where fleet.id = plunder.id
    `);
  }

  const byPlayer: NonNullable<BattleReport["plunder"]>["byPlayer"] = {};
  const additionsByFleetId = new Map<string, { metal: number; gas: number; crystal: number }>();
  for (const allocation of plan.fleets) {
    additionsByFleetId.set(allocation.fleetId, allocation.resources);
    const current = byPlayer[allocation.playerId] ?? { metal: 0, gas: 0, crystal: 0 };
    byPlayer[allocation.playerId] = {
      metal: current.metal + allocation.resources.metal,
      gas: current.gas + allocation.resources.gas,
      crystal: current.crystal + allocation.resources.crystal
    };
  }
  return { report: { total: plan.total, byPlayer }, additionsByFleetId };
}

export async function resolveBattlePhase(input: PhaseWorkerInput): Promise<PhaseWorkerResult | null> {
  return input.db.orm.transaction(async tx=>{
    // A reclaimed or expired worker must not observe engagement state. Keep
    // this non-locking fence ahead of the established battle lock order, then
    // recheck the lease under lock below.
    const [leasePeek]=await tx.select().from(dueJobs).where(eq(dueJobs.id,input.jobId));
    const leaseBinding={kind:'battle_phase',entityId:input.engagementId};
    if(!hasCurrentJobLeaseFor(leasePeek,input.expectedLeaseUntil,input.now,leaseBinding))return null;

    await lockAllianceGovernanceShared(tx);
    const [peek]=await tx.select().from(battleEngagements).where(eq(battleEngagements.id,input.engagementId));
    if(peek)await lockBattleTarget(tx,peek.targetPlanetId);
    const [lease]=await tx.select().from(dueJobs).where(eq(dueJobs.id,input.jobId)).for('update');
    if(!hasCurrentJobLeaseFor(lease,input.expectedLeaseUntil,input.now,leaseBinding))return null;
    let preparedCohortOrders: ResolvingAttackOrder[] | undefined;
    if(peek?.combatAt&&peek.status==='active'){
      // Full-battle settlement acquires terminal account locks before any
      // planet writes. The individual phase implementation reuses these locks.
      const members=await tx.select().from(battleEngagementParticipants).where(eq(battleEngagementParticipants.engagementId,peek.id));
      const cohortOrders=await resolvingAttackOrdersInCombatWindow(tx,peek.targetPlanetId,peek.combatAt);
      preparedCohortOrders=cohortOrders;
      const memberOrders=[...new Set([
        ...members.flatMap(p=>p.orderId?[p.orderId]:[]),
        ...cohortOrders.map(order=>order.id)
      ])];
      const coordination=memberOrders.length?await tx.select({attackId:coordinatedAttackEntries.attackId}).from(coordinatedAttackEntries).where(inArray(coordinatedAttackEntries.orderId,memberOrders)):[];
      const coordinationIds=[...new Set(coordination.map(e=>e.attackId))].sort();
      if(coordinationIds.length)await tx.select({id:coordinatedAttacks.id}).from(coordinatedAttacks).where(inArray(coordinatedAttacks.id,coordinationIds)).orderBy(asc(coordinatedAttacks.id)).for('update',{noWait:true});
      const ids=[...new Set([peek.attackerId,...(peek.defenderId?[peek.defenderId]:[]),...members.map(p=>p.playerId)])].sort();
      const npcIds=new Set((await tx.select().from(voidNpcPlayers).where(inArray(voidNpcPlayers.playerId,ids))).map(p=>p.playerId));
      for(const id of ids)if(!npcIds.has(id))await prelockCommanderExperience(tx,id);
      const attackers=[...new Set([peek.attackerId,...members.filter(p=>p.side==='attacker').map(p=>p.playerId)])].sort();
      for(const id of attackers)await lockOccupationPlanetCapacity(tx,id,peek.targetPlanetId);
    }
    let result=await resolveBattlePhaseInTransaction(tx,input,preparedCohortOrders);
    if(!peek?.combatAt||!result)return result; // Historical active battles retain old pacing.
    for(let remaining=3;remaining>0&&result?.phase&&result.phase.phase!=='occupation'&&!result.report;remaining--){
      const [next]=await tx.select().from(dueJobs).where(and(eq(dueJobs.kind,'battle_phase'),eq(dueJobs.entityId,input.engagementId),eq(dueJobs.status,'scheduled'))).orderBy(asc(dueJobs.dueAt)).for('update');
      if(!next)break; // Interrupted/shielded engagement.
      if(next.dueAt>input.now)throw new Error('Battle window phase unexpectedly deferred');
      await tx.update(dueJobs).set({status:'resolving',leaseUntil:input.expectedLeaseUntil,attempts:sql`${dueJobs.attempts}+1`}).where(eq(dueJobs.id,next.id));
      result=await resolveBattlePhaseInTransaction(tx,{...input,jobId:next.id},preparedCohortOrders);
    }
    return result;
  },{isolationLevel:'read committed'});
}

async function resolveBattlePhaseInTransaction(
  tx:BattleTx,
  input:PhaseWorkerInput,
  preparedCohortOrders?:readonly ResolvingAttackOrder[]
):Promise<PhaseWorkerResult|null>{
    const leaseBinding={kind:'battle_phase',entityId:input.engagementId};
    await lockAllianceGovernanceShared(tx);
    const [windowPeek]=await tx.select().from(battleEngagements).where(eq(battleEngagements.id,input.engagementId));
    if(windowPeek)await lockBattleTarget(tx,windowPeek.targetPlanetId);
    const [job] = await tx.select().from(dueJobs)
      .where(eq(dueJobs.id, input.jobId))
      .for("update");
    if (!hasCurrentJobLeaseFor(job, input.expectedLeaseUntil, input.now, leaseBinding)) return null;
    if(windowPeek?.status==='active'&&windowPeek.combatAt){
      if(windowPeek.combatAt>input.now){await deferBattleJob(tx,input,windowPeek.combatAt,leaseBinding);return null;}
    }
    const [peek] = await tx.select().from(battleEngagements)
      .where(eq(battleEngagements.id, input.engagementId));
    if (!peek) throw new Error(`Battle engagement not found: ${input.engagementId}`);
    const isTerminalSettlement = peek.status === "active" && peek.currentPhase === "occupation";
    const terminalCapacities = new Map<string, Awaited<ReturnType<typeof lockOccupationPlanetCapacity>>>();
    if (isTerminalSettlement) {
      const participants = await tx.select({
        playerId: battleEngagementParticipants.playerId,
        side: battleEngagementParticipants.side
      }).from(battleEngagementParticipants)
        .where(eq(battleEngagementParticipants.engagementId, peek.id));
      const participantIds = [...new Set([
        peek.attackerId,
        ...(peek.defenderId ? [peek.defenderId] : []),
        ...participants.map((participant) => participant.playerId)
      ])].sort();
      const npcIds = new Set((await tx.select({ playerId: voidNpcPlayers.playerId }).from(voidNpcPlayers)
        .where(inArray(voidNpcPlayers.playerId, participantIds))).map(npc => npc.playerId));
      for (const playerId of participantIds) {
        if (!npcIds.has(playerId)) await prelockCommanderExperience(tx, playerId);
      }
      const attackerIds = [...new Set(participants
        .filter((participant) => participant.side === "attacker")
        .map((participant) => participant.playerId))];
      if (!attackerIds.includes(peek.attackerId)) attackerIds.push(peek.attackerId);
      for (const playerId of attackerIds.sort()) {
        terminalCapacities.set(playerId, await lockOccupationPlanetCapacity(tx, playerId, peek.targetPlanetId));
      }
      await input.afterExperiencePrelock?.();
    }
    const [anchoredMothership] = isTerminalSettlement || peek.combatAt!==null
      ? await tx.select().from(motherships)
          .where(eq(motherships.anchoragePlanetId, peek.targetPlanetId))
          .for("update", { noWait: true })
      : await tx.select().from(motherships)
          .where(eq(motherships.anchoragePlanetId, peek.targetPlanetId))
          .for("update");
    const [engagement] = await tx.select().from(battleEngagements)
      .where(eq(battleEngagements.id, input.engagementId))
      .for("update");
    if (!engagement) throw new Error(`Battle engagement not found: ${input.engagementId}`);
    const [target] = isTerminalSettlement || peek.combatAt!==null
      ? await tx.select().from(planets)
          .where(eq(planets.id, engagement.targetPlanetId))
          .for("update", { noWait: true })
      : await tx.select().from(planets)
          .where(eq(planets.id, engagement.targetPlanetId))
          .for("update");
    if (!target) throw new Error("Battle target is missing");
    // Check after the target row lock so an in-flight dispatch commit is visible.
    if(engagement.status==='active'&&engagement.currentPhase==='ship'&&engagement.combatAt){
      const pending=await hasPendingTargetArrival(tx,engagement.targetPlanetId,['attack'],engagement.combatAt);
      if(pending){await deferBattleJob(tx,input,undefined,leaseBinding);return null;}
    }
    if (engagement.status !== "active") {
      await tx.update(dueJobs).set({ status: "resolved", leaseUntil: null })
        .where(eq(dueJobs.id, job.id));
      return { phase: null, report: null, evacuation: null };
    }
    if (shieldIsEffectiveAt(anchoredMothership, input.now)) {
      if (usesCombatOnlyCasualties(engagement.ruleVersion)) {
        const [shipPhase] = await tx.select().from(battleEngagementPhases).where(and(
          eq(battleEngagementPhases.engagementId, engagement.id),
          eq(battleEngagementPhases.phase, "ship")
        ));
        await settleCarrierDestruction(tx, {
          engagementId: engagement.id, seed: engagement.seed, ruleVersion: engagement.ruleVersion,
          spaceWinner: shipPhase?.outcome === "attacker" || shipPhase?.outcome === "defender" ? shipPhase.outcome : null
        });
      }
      const shieldedParticipants = await tx.select().from(battleEngagementParticipants)
        .where(and(
          eq(battleEngagementParticipants.engagementId, engagement.id),
          eq(battleEngagementParticipants.side, "attacker"),
          sql`${battleEngagementParticipants.terminalAction} is null`
        ))
        .for("update");
      for (const participant of shieldedParticipants) {
        if (!participant.orderId) continue;
        const [shieldedOrder] = await tx.select().from(fleetOrders)
          .where(eq(fleetOrders.id, participant.orderId))
          .for("update");
        if (shieldedOrder) await forceReturnAttack(tx, shieldedOrder, input.now);
        await tx.update(battleEngagementParticipants).set({ terminalAction: "returning" })
          .where(eq(battleEngagementParticipants.participantId, participant.participantId));
      }
      await interruptEngagement(tx, engagement, target, input.now);
      return { phase: null, report: null, evacuation: null };
    }

    const [order] = await tx.select().from(fleetOrders)
      .where(eq(fleetOrders.id, engagement.orderId))
      .for("update");
    const [attacker] = await tx.select().from(fleets)
      .where(eq(fleets.id, engagement.attackerFleetId))
      .for("update");
    const attackerParticipants = await tx.select().from(battleEngagementParticipants)
      .where(and(
        eq(battleEngagementParticipants.engagementId, engagement.id),
        eq(battleEngagementParticipants.side, "attacker"),
        sql`${battleEngagementParticipants.terminalAction} is null`
      ))
      .orderBy(
        asc(battleEngagementParticipants.arrivalAt),
        asc(battleEngagementParticipants.orderId),
        asc(battleEngagementParticipants.participantId)
      )
      .for("update");
    const participantFleetIds = attackerParticipants.map((participant) => participant.fleetId);
    const participantFleets = participantFleetIds.length === 0
      ? []
      : await tx.select().from(fleets)
          .where(inArray(fleets.id, participantFleetIds))
          .orderBy(asc(fleets.id));
    const liveParticipantFleets = participantFleets.filter((participantFleet) =>
      participantFleet.status !== "destroyed"
    );
    if (!order || !attacker || (
      (order.status !== "resolving" && attackerParticipants.length <= 1 && attacker.status === "destroyed")
      || (attacker.status === "destroyed" && liveParticipantFleets.length === 0)
    )) {
      await tx.update(battleEngagements).set({
        status: "interrupted",
        nextPhaseAt: null,
        resolvedAt: input.now,
        version: sql`${battleEngagements.version} + 1`
      }).where(eq(battleEngagements.id, engagement.id));
      if (order && order.status !== "failed") {
        await tx.update(fleetOrders).set({ status: "failed" })
          .where(eq(fleetOrders.id, order.id));
      }
      await tx.update(dueJobs).set({ status: "resolved", leaseUntil: null })
        .where(eq(dueJobs.id, job.id));
      return { phase: null, report: null, evacuation: null };
    }
    const defenders = engagement.defenderFleetIds.length === 0
      ? []
      : await tx.select().from(fleets)
          .where(inArray(fleets.id, engagement.defenderFleetIds))
          .orderBy(asc(fleets.id))
          .for("update");
    const [garrison, defenderShipRows, defenderFleetShipRows, previousRows] = await Promise.all([
      tx.select().from(planetGarrisons).where(eq(planetGarrisons.planetId, target.id))
        .for("update").then((rows) => rows[0]),
      tx.select().from(planetGarrisonShips).where(eq(planetGarrisonShips.planetId, target.id)),
      defenders.length === 0
        ? Promise.resolve([])
        : tx.select().from(fleetShips).where(inArray(
            fleetShips.fleetId,
            defenders.map((defender) => defender.id)
          )),
      tx.select().from(battleEngagementPhases)
        .where(eq(battleEngagementPhases.engagementId, engagement.id))
        .orderBy(asc(battleEngagementPhases.sequence))
    ]);
    const sequence = previousRows.length;
    const expectedPhase = phases[sequence];
    if (!expectedPhase || expectedPhase !== engagement.currentPhase) {
      throw new Error(`Battle phase sequence mismatch for ${engagement.id}`);
    }
    const shipOutcome = previousRows.find((row) => row.phase === "ship")?.outcome;
    const [snapshotEvent] = await tx.select().from(outboxEvents)
      .where(eq(outboxEvents.id, `battle-snapshot-${engagement.id}`))
      .for("update");
    let storedSnapshotHash = typeof snapshotEvent?.payload.snapshotHash === "string"
      ? snapshotEvent.payload.snapshotHash
      : undefined;
    let battleSnapshot = snapshotEvent?.payload.snapshot as BattleSnapshot | undefined;
    const participantRoster = snapshotEvent?.payload.attackerRosterSource === "participants-v1";
    const materializedCount = snapshotEvent?.payload.attackerRosterMaterializedCount;
    if (expectedPhase === "ship" && participantRoster && snapshotEvent && battleSnapshot
      && materializedCount !== attackerParticipants.length) {
      const fleetById = new Map(participantFleets.map((participantFleet) => [participantFleet.id, participantFleet]));
      const attackerSide = battleSnapshot.sides[0];
      const combatEventVersion = battleSnapshot.combatEventVersion;
      if (!attackerSide) throw new Error(`Battle snapshot attacker side is unavailable: ${engagement.id}`);
      const attackerCombatStrengthByFleetId = new Map(
        attackerSide.fleets.map((snapshotFleet) => [
          snapshotFleet.fleetId,
          snapshotFleet.combatStrengthPpm
        ] as const)
      );
      const revisedSnapshot: BattleSnapshot = {
        ...battleSnapshot,
        sides: [
          {
            ...attackerSide,
            groundUnits: attackerParticipants.reduce((total, participant) => total + participant.troopsBefore, 0),
            fleets: attackerParticipants.map((participant) => {
              const participantFleet = fleetById.get(participant.fleetId);
              if (!participantFleet) {
                throw new Error(`Battle participant fleet is unavailable: ${participant.fleetId}`);
              }
              const carrierModel = knownCarrierModel(participantFleet.carrierModel);
              return {
                ...(carrierModel ? {
                  carrierModel,
                  carrierEffectVersion: "void-red65-blue65-2" as const,
                  carrierGodstoneType: participantFleet.carrierGodstoneType as "redGodstone" | "yellowGodstone" | "blueGodstone" | null
                } : {}),
                fleetId: participant.fleetId,
                ships: participant.shipsBefore,
                groundUnits: participant.troopsBefore,
                carrierId: participant.fleetId,
                 carrierLevel: participantFleet.carrierLevel,
                 ...(combatEventVersion === "allied-tech-void-offense-2026-10"
                   && attackerCombatStrengthByFleetId.get(participant.fleetId) !== undefined
                   ? { combatStrengthPpm: attackerCombatStrengthByFleetId.get(participant.fleetId)! }
                   : {})
              };
            })
          },
          ...battleSnapshot.sides.slice(1)
        ]
      };
      const revisedHash = hashBattleSnapshot(revisedSnapshot);
      await tx.update(outboxEvents).set({
        payload: {
          ...snapshotEvent.payload,
          snapshot: revisedSnapshot,
          snapshotHash: revisedHash,
          attackerRosterMaterializedCount: attackerParticipants.length
        }
      }).where(eq(outboxEvents.id, snapshotEvent.id));
      battleSnapshot = revisedSnapshot;
      storedSnapshotHash = revisedHash;
    }
    const rewardParticipants = isTerminalSettlement
      ? await tx.select({
          fleetId: battleEngagementParticipants.fleetId,
          playerId: battleEngagementParticipants.playerId
        }).from(battleEngagementParticipants)
          .where(eq(battleEngagementParticipants.engagementId, engagement.id))
      : [];
    const rewardOwnerByFleetId = new Map(
      rewardParticipants.map((participant) => [participant.fleetId, participant.playerId])
    );
    if (isTerminalSettlement && engagement.defenderId) {
      rewardOwnerByFleetId.set(`garrison:${target.id}`, engagement.defenderId);
    }
    // Intermediate phases only need validated snapshot integrity. The full
    // frozen replay supplies terminal XP attribution and used to be repeated
    // for all four phases, in addition to the actual ship-phase resolution.
    const battleCalculation = battleSnapshot && isTerminalSettlement
      ? calculateBattle(battleSnapshot, { rewardOwnerByFleetId })
      : undefined;
    const snapshotHash = battleCalculation?.snapshotHash
      ?? (battleSnapshot ? hashBattleSnapshot(battleSnapshot) : undefined);
    if (storedSnapshotHash && snapshotHash !== storedSnapshotHash) {
      throw new Error(`Battle snapshot hash mismatch: ${engagement.id}`);
    }
    let shipSurvivorsByFleetId: Record<string, Record<string, number>> | undefined;
    let combatKillsByOwner: Record<string, Record<string, number>> | undefined;
    let voidWinningPlayerIds: ReadonlySet<string> | undefined;
    const harborDefenderIds = new Set(battleSnapshot?.sides.slice(1)
      .flatMap((side) => side.fleets)
      .filter((fleet) => fleet.mothershipDefensePpm !== undefined)
      .map((fleet) => fleet.fleetId) ?? []);
    const retainedDefenderShips: Record<string, number> = {};
    for (const ship of defenderFleetShipRows) {
      if (!harborDefenderIds.has(ship.fleetId) || isFreighterModel(ship.shipModel)) continue;
      retainedDefenderShips[ship.shipModel] = (retainedDefenderShips[ship.shipModel] ?? 0) + ship.count;
    }
    let domainCommit: PhaseCommit;
    if (expectedPhase === "ship" && battleSnapshot?.carrierRuleVersion === "slice-carrier-2") {
      const attackerSide = battleSnapshot.sides[0]!;
      // Ownership comes from durable battle participants, not a current fleet
      // owner or arbitrary snapshot label; even a destroyed participant retains credit.
      const rewardParticipants = await tx.select({ fleetId: battleEngagementParticipants.fleetId, playerId: battleEngagementParticipants.playerId })
        .from(battleEngagementParticipants).where(eq(battleEngagementParticipants.engagementId, engagement.id));
      const rewardOwnerByFleet = new Map(rewardParticipants.map(participant => [participant.fleetId, participant.playerId]));
      if (engagement.defenderId) rewardOwnerByFleet.set(`garrison:${target.id}`, engagement.defenderId);
      const withRewardOwner = (fleet: BattleSnapshot['sides'][number]['fleets'][number]) => ({
        ...fleet, rewardOwnerId: rewardOwnerByFleet.get(fleet.fleetId)
      });
      const defenderFleets = battleSnapshot.sides.slice(1)
        .filter((side) => side.allianceId === null || side.allianceId !== attackerSide.allianceId)
        .flatMap((side) => side.fleets).map(withRewardOwner);
      const attackerFleets = attackerSide.fleets.map(withRewardOwner);
      const carrierPhase = resolveCarrierBattleShipPhase({
        ruleVersion: engagement.ruleVersion,
        carrierRuleVersion: battleSnapshot.carrierRuleVersion,
        seed: engagement.seed,
        attackerFleets,
        defenderFleets,
        groundAttack: engagement.groundAttack,
        groundDefense: engagement.groundDefense,
        defenderDefensePpm: engagement.defenderDefensePpm
      });
      domainCommit = carrierPhase.commit;
      shipSurvivorsByFleetId = carrierPhase.survivorsByFleetId;
      combatKillsByOwner = carrierPhase.combatKillsByOwner;
      const attackerPlayerIds = new Set(attackerFleets.map((fleet) => fleet.rewardOwnerId).filter((id): id is string => Boolean(id)));
      const defenderPlayerIds = new Set(defenderFleets.map((fleet) => fleet.rewardOwnerId).filter((id): id is string => Boolean(id)));
      voidWinningPlayerIds = carrierPhase.commit.phase.outcome === "attacker"
        ? attackerPlayerIds
        : carrierPhase.commit.phase.outcome === "defender"
          ? defenderPlayerIds
          : new Set<string>();
    } else {
      domainCommit = resolveDomainBattlePhase({
        ruleVersion: engagement.ruleVersion,
        seed: engagement.seed,
        phase: expectedPhase,
        retainedDefenderShips,
        attacker: engagement.attackerShips,
        defender: engagement.defenderShips,
        groundAttack: engagement.groundAttack,
        groundDefense: engagement.groundDefense,
        defenderDefensePpm: engagement.defenderDefensePpm,
        spaceWinner: shipOutcome === "attacker" || shipOutcome === "defender" ? shipOutcome : null
      });
    }
    let occupationCandidateId: string | null = null;
    if (domainCommit.occupied && isTerminalSettlement) {
      const occupationCandidates = await tx.select({
        participantId: battleEngagementParticipants.participantId,
        playerId: battleEngagementParticipants.playerId,
        orderId: battleEngagementParticipants.orderId,
        troopsAfter: battleEngagementParticipants.troopsAfter,
        effectiveOutput: battleEngagementParticipants.effectiveOutput,
        arrivalAt: battleEngagementParticipants.arrivalAt
        }).from(battleEngagementParticipants)
        .where(and(
          eq(battleEngagementParticipants.engagementId, engagement.id),
          eq(battleEngagementParticipants.side, "attacker")
        ))
        .orderBy(
          sql`${battleEngagementParticipants.effectiveOutput} desc`,
          asc(battleEngagementParticipants.arrivalAt),
          asc(battleEngagementParticipants.participantId)
        );
      const winner = selectOccupationPlayer(occupationCandidates, terminalCapacities);
      occupationCandidateId = winner?.representative.participantId ?? null;
    }
    const hasOccupationCapacity = !isTerminalSettlement
      || [...terminalCapacities.values()].some((capacity) => canOccupyTarget(capacity));
    const capacityReached = domainCommit.occupied && (!hasOccupationCapacity || occupationCandidateId === null);
    const commit: PhaseCommit = capacityReached
      ? {
          ...domainCommit,
          occupied: false,
          phase: { ...domainCommit.phase, outcome: "capacity-reached" }
        }
      : domainCommit;
    if (expectedPhase !== "ship" && !domainCommit.occupied && harborDefenderIds.size > 0) {
      // Ground losses must not redistribute each fleet's independently mitigated ship survivors.
      shipSurvivorsByFleetId = Object.fromEntries([
        [`garrison:${target.id}`, Object.fromEntries(defenderShipRows
          .filter((ship) => !isFreighterModel(ship.shipModel)).map((ship) => [ship.shipModel, ship.count]))],
        ...defenders.map((defender) => [defender.id, Object.fromEntries(defenderFleetShipRows
          .filter((ship) => ship.fleetId === defender.id && !isFreighterModel(ship.shipModel))
          .map((ship) => [ship.shipModel, ship.count]))])
      ]);
    }
    if (domainCommit.occupied && harborDefenderIds.size > 0) {
      shipSurvivorsByFleetId = Object.fromEntries(defenders.map((defender) => [
        defender.id, harborDefenderIds.has(defender.id) ? Object.fromEntries(
          defenderFleetShipRows.filter((ship) => ship.fleetId === defender.id && !isFreighterModel(ship.shipModel))
            .map((ship) => [ship.shipModel, ship.count])
        ) : {}
      ]));
    }
    input.afterDomainResolve?.(commit);
    await applyCommittedUnits(tx, {
      target,
      attacker,
      defenders,
      garrison,
      defenderShipRows,
      defenderFleetShipRows,
      engagementId: engagement.id,
      commit,
      shipSurvivorsByFleetId,
      harborDefenderIds,
      wipeLosingSideShips: usesCombatOnlyCasualties(engagement.ruleVersion)
    });
    await tx.update(planetEconomies).set({
      stateVersion: sql`${planetEconomies.stateVersion} + 1`
    }).where(inArray(
      planetEconomies.planetId,
      [target.id, order.originPlanetId].filter((planetId): planetId is string => planetId !== null)
    ));
    await tx.insert(battleEngagementPhases).values({
      engagementId: engagement.id,
      sequence,
      phase: commit.phase.phase,
      attackerLosses: commit.phase.attackerLosses,
      defenderLosses: commit.phase.defenderLosses,
      outcome: commit.phase.outcome,
      committedAt: input.now
    });
    if (expectedPhase === 'ship' && combatKillsByOwner) {
      await awardVoidCombatCrystals(tx, {
        engagementId: engagement.id,
        combatKillsByOwner,
        winningPlayerIds: voidWinningPlayerIds,
        now: input.now
      });
    }
    const committed = [
      ...previousRows.map((row) => ({
        phase: row.phase,
        attackerLosses: row.attackerLosses,
        defenderLosses: row.defenderLosses,
        outcome: row.outcome
      }) as BattlePhase),
      commit.phase
    ];
    const nextPhase = phases[sequence + 1];
    if (nextPhase) {
      const nextPhaseAt = engagement.combatAt ?? new Date(input.now.getTime() + mothershipRules.battlePhaseIntervalMs);
      await tx.update(battleEngagements).set({
        currentPhase: nextPhase,
        nextPhaseAt,
        attackerShips: commit.state.attacker,
        defenderShips: commit.state.defender,
        groundAttack: commit.state.groundAttack,
        groundDefense: commit.state.groundDefense,
        version: sql`${battleEngagements.version} + 1`
      }).where(eq(battleEngagements.id, engagement.id));
      await tx.update(dueJobs).set({
        status: "scheduled",
        dueAt: nextPhaseAt,
        retryAfter: null,
        attempts: 0,
        leaseUntil: null
      }).where(eq(dueJobs.id, job.id));
      if (engagement.combatAt === null) {
        // Historical active battles retain their original multi-tick pacing,
        // so clients still need an invalidation after each visible phase.
        const activeAttackers = await tx.select({ fleetId: battleEngagementParticipants.fleetId })
          .from(battleEngagementParticipants)
          .where(and(
            eq(battleEngagementParticipants.engagementId, engagement.id),
            eq(battleEngagementParticipants.side, "attacker")
          ));
        const intermediateFleetIds = [...new Set([
          ...activeAttackers.map((participant) => participant.fleetId),
          ...defenders.map((defender) => defender.id)
        ])];
        const intermediateEvents = [
          ...intermediateFleetIds.map((fleetId) => ({
            id: createGameEventId(),
            type: "fleet.changed",
            entityId: fleetId,
            eventVersion: "fleet-changed-1",
            payload: { fleetId }
          })),
          {
            id: createGameEventId(),
            type: "planet.changed",
            entityId: target.id,
            eventVersion: "planet-changed-1",
            payload: { planetId: target.id }
          }
        ];
        for (const batch of chunks(intermediateEvents, 1_000)) {
          await tx.insert(outboxEvents).values(batch);
        }
      }
      // Five-minute-window battles commit all phases in this transaction. They
      // emit only the terminal entity invalidations below.
      return { phase: commit.phase, report: null, evacuation: null };
    }

    const terminalSpaceWinner = committed.find((phase) => phase.phase === "ship")?.outcome;
    await settleCarrierDestruction(tx, {
      engagementId: engagement.id,
      seed: engagement.seed,
      ruleVersion: engagement.ruleVersion,
      spaceWinner: terminalSpaceWinner === "attacker" || terminalSpaceWinner === "defender"
        ? terminalSpaceWinner
        : null
    });

    let occupationWinner: {
      playerId: string;
      participants: Array<typeof battleEngagementParticipants.$inferSelect>;
    } | null = null;
    if (commit.occupied) {
      const occupationCandidates = await tx.select().from(battleEngagementParticipants)
        .where(and(
          eq(battleEngagementParticipants.engagementId, engagement.id),
          eq(battleEngagementParticipants.side, "attacker"),
          sql`${battleEngagementParticipants.terminalAction} is null`
        ))
        .orderBy(
          sql`${battleEngagementParticipants.effectiveOutput} desc`,
          asc(battleEngagementParticipants.arrivalAt),
          asc(battleEngagementParticipants.participantId)
        )
        .for("update");
      const winner = selectOccupationPlayer(occupationCandidates, terminalCapacities);
      if (winner) {
        const stationablePlayerIds = new Set<string>();
        for (const playerId of [...new Set(occupationCandidates.map((participant) => participant.playerId))].sort()) {
          if (await lockAllianceOwnerRelation(tx, playerId, winner.playerId)) {
            stationablePlayerIds.add(playerId);
          }
        }
        occupationWinner = {
          playerId: winner.playerId,
          // Every surviving attacker that can share the captured planet with
          // the new owner stays there, including same-alliance and friendly
          // fleets. Unrelated participants are returned below.
          participants: occupationCandidates.filter((participant) =>
            stationablePlayerIds.has(participant.playerId)
          )
        };
      }
      if (occupationWinner) {
        await degradeOccupiedPlanetBase(tx, target.id, occupationWinner.playerId, input.now);
        const survivingDefenders = engagement.defenderFleetIds.length === 0
          ? []
          : await tx.select({ id: fleets.id }).from(fleets)
              .where(and(
                inArray(fleets.id, engagement.defenderFleetIds),
                eq(fleets.status, "idle")
              ))
              .orderBy(asc(fleets.id));
        if (survivingDefenders.length) {
          for (const batch of chunks(survivingDefenders, 1_000)) {
            await tx.insert(abandonedPlanetRetreats).values(batch.map((fleet) => ({
              fleetId: fleet.id,
              planetId: target.id,
              createdAt: input.now
            }))).onConflictDoNothing();
          }
        }
        // Use the frozen participant list, not the mutable avoidance setting:
        // a nonparticipant may turn avoidance off while this battle is running.
        // Preserve its ships/payload and detach it only when the new owner is
        // not in the same alliance and has no friendly treaty with its owner.
        const disengaged = await tx.update(fleets)
          .set({ stationedPlanetId: null, systemId: target.systemId })
          .where(and(
            eq(fleets.stationedPlanetId, target.id),
            eq(fleets.status, "idle"),
            notInArray(fleets.id, engagement.defenderFleetIds),
            sql`${fleets.ownerId} <> ${occupationWinner.playerId}`,
            sql`not exists (
              select 1 from alliance_members fleet_member
              join alliance_members winner_member on winner_member.player_id=${occupationWinner.playerId}
              left join alliance_relations relation
                on relation.from_alliance_id=fleet_member.alliance_id
                and relation.to_alliance_id=winner_member.alliance_id
              where fleet_member.player_id=${fleets.ownerId}
                and (fleet_member.alliance_id=winner_member.alliance_id or relation.relation='friendly')
            )`
          ))
          .returning({ id: fleets.id });
        if (disengaged.length) {
          for (const batch of chunks(disengaged, 1_000)) {
            await tx.insert(abandonedPlanetRetreats).values(batch.map((fleet) => ({
              fleetId: fleet.id,
              planetId: target.id,
              createdAt: input.now
            }))).onConflictDoNothing();
          }
          for (const batch of chunks(disengaged, 1_000)) {
            await tx.insert(outboxEvents).values(batch.map(fleet => ({
              id: createGameEventId(), type: "fleet.changed", entityId: fleet.id,
              eventVersion: "fleet-changed-1", payload: { fleetId: fleet.id }
            })));
          }
        }
        if (anchoredMothership?.ownerId === engagement.defenderId) {
          await markMothershipAnchorageLossPending(tx, {
            ownerId: anchoredMothership.ownerId,
            lostPlanetId: target.id,
            eventId: `battle:${engagement.id}:occupation`,
            now: input.now
          });
        }
        const occupationParticipantByFleetId = new Map(
          occupationWinner.participants.map((participant) => [participant.fleetId, participant])
        );
        const stationedFleetIds: string[] = [];
        for (const fleetIds of chunks([...occupationParticipantByFleetId.keys()].sort(), 1_000)) {
          const stationed = await tx.update(fleets).set({
            status: "idle",
            systemId: target.systemId,
            stationedPlanetId: target.id,
            currentTargetId: null,
            dueAt: null
          }).where(and(
            inArray(fleets.id, fleetIds),
            sql`${fleets.status} <> 'destroyed'`
          )).returning({ id: fleets.id });
          stationedFleetIds.push(...stationed.map((fleet) => fleet.id));
        }
        const stationedParticipantIds = stationedFleetIds.flatMap((fleetId) => {
          const participant = occupationParticipantByFleetId.get(fleetId);
          return participant ? [participant.participantId] : [];
        });
        for (const participantIds of chunks(stationedParticipantIds, 1_000)) {
          await tx.update(battleEngagementParticipants).set({ terminalAction: "stationed" })
            .where(inArray(battleEngagementParticipants.participantId, participantIds));
        }
      }
    }
    const allAttackParticipants = await tx.select().from(battleEngagementParticipants)
      .where(and(
        eq(battleEngagementParticipants.engagementId, engagement.id),
        eq(battleEngagementParticipants.side, "attacker")
      ))
      .for("update");
    const terminalParticipants = allAttackParticipants.filter(
      (participant) => participant.terminalAction === null
    );
    const participantOrderIdSet = new Set(allAttackParticipants
      .flatMap((participant) => participant.orderId ? [participant.orderId] : []));
    const omittedCohortOrders = engagement.combatAt
      ? (preparedCohortOrders
          ?? await resolvingAttackOrdersInCombatWindow(tx, engagement.targetPlanetId, engagement.combatAt))
          .filter((cohortOrder) => !participantOrderIdSet.has(cohortOrder.id))
      : [];
    const hasReturningCandidates = terminalParticipants.length > 0 || omittedCohortOrders.length > 0;
    const [returnPlanets, returnSystems, returnShieldedPlanetIds] = hasReturningCandidates
      ? await Promise.all([
          tx.select().from(planets).orderBy(asc(planets.systemId), asc(planets.id)),
          tx.select().from(systems).orderBy(asc(systems.id)),
          activeShieldPlanetIds(tx, input.now)
        ])
      : [[], [], new Set<string>()];
    const returnWorldSnapshot = {
      planets: returnPlanets,
      systems: returnSystems,
      shieldedPlanetIds: returnShieldedPlanetIds
    };
    const terminalFleetIds = [...new Set([
      ...terminalParticipants.map((participant) => participant.fleetId),
      ...omittedCohortOrders.map((cohortOrder) => cohortOrder.fleetId)
    ])].sort();
    const terminalOrderIds = [...new Set(terminalParticipants
      .map((participant) => participant.orderId)
      .filter((id): id is string => id !== null)
      .concat(omittedCohortOrders.map((cohortOrder) => cohortOrder.id)))].sort();
    const [terminalFleetRows, terminalOrderRows] = terminalFleetIds.length > 0
      ? await Promise.all([
          tx.select().from(fleets).where(inArray(fleets.id, terminalFleetIds))
            .orderBy(asc(fleets.id)).for("update"),
          terminalOrderIds.length > 0
            ? tx.select().from(fleetOrders).where(inArray(fleetOrders.id, terminalOrderIds))
              .orderBy(asc(fleetOrders.id)).for("update")
            : []
        ])
      : [[], []];
    const battlePlunder = await settleBattlePlunder(tx, {
      target,
      spaceWinner: terminalSpaceWinner,
      occupied: occupationWinner !== null,
      now: input.now,
      participants: terminalParticipants,
      fleetRows: terminalFleetRows
    });
    const settledTerminalFleetRows = terminalFleetRows.map((fleet) => {
      const addition = battlePlunder?.additionsByFleetId.get(fleet.id);
      return addition ? {
        ...fleet,
        cargoMetal: fleet.cargoMetal + addition.metal,
        cargoGas: fleet.cargoGas + addition.gas,
        cargoCrystal: fleet.cargoCrystal + addition.crystal
      } : fleet;
    });
    const terminalFleetById = new Map(settledTerminalFleetRows.map((fleet) => [fleet.id, fleet]));
    const terminalOrderById = new Map(terminalOrderRows.map((terminalOrder) => [terminalOrder.id, terminalOrder]));
    const returnPlanetById = new Map(returnPlanets.map((planet) => [planet.id, planet]));
    // The accepted attack order is the durable record of where the fleet
    // departed. Always route the first return leg there; resolveReturnCohort
    // revalidates ownership/diplomacy at arrival and diverts safely if access
    // has genuinely changed. Rechecking diplomacy here caused large batches
    // to fall back to the nearest owned planet when a relation read missed.
    const preferredReturnPlanetByOrderId = new Map(terminalOrderRows.flatMap((terminalOrder) => {
      if (terminalOrder.kind !== "attack" || terminalOrder.originPlanetId === null) return [];
      return returnPlanetById.has(terminalOrder.originPlanetId)
        ? [[terminalOrder.id, terminalOrder.originPlanetId] as const]
        : [];
    }));
    const travelSpeedMultiplierByPlayerId = new Map<string, number>();
    for (const playerId of [...new Set([
      ...terminalParticipants.map((participant) => participant.playerId),
      ...omittedCohortOrders.map((cohortOrder) => cohortOrder.actorId)
    ])].sort()) {
      travelSpeedMultiplierByPlayerId.set(
        playerId,
        await readCommanderTravelSpeedMultiplier(tx, playerId)
      );
    }
    const participantReturnItems = terminalParticipants.flatMap((participant) => {
      const participantFleet = terminalFleetById.get(participant.fleetId);
      const participantOrder = participant.orderId === null
        ? undefined
        : terminalOrderById.get(participant.orderId);
      if (participantFleet && participantOrder && participantFleet.status !== "destroyed") {
        return [{
          outboundOrder: participantOrder,
          fleet: { ...participantFleet, systemId: target.systemId, stationedPlanetId: null },
          travelSpeedMultiplierPpm: travelSpeedMultiplierByPlayerId.get(participant.playerId) ?? 1_000_000,
          // After a successful occupation, unrelated participating fleets no
          // longer have access to the captured planet and regroup at their
          // nearest usable owned planet instead of retracing the outbound leg.
          nearestOwnedPlanet: occupationWinner !== null,
          preferredReturnPlanetId: preferredReturnPlanetByOrderId.get(participantOrder.id)
        }];
      }
      return [];
    });
    const omittedReturnItems = omittedCohortOrders.flatMap((cohortOrder) => {
      const cohortFleet = terminalFleetById.get(cohortOrder.fleetId);
      const lockedOrder = terminalOrderById.get(cohortOrder.id);
      if (cohortFleet && lockedOrder && cohortFleet.status !== "destroyed") {
        return [{
          outboundOrder: lockedOrder,
          fleet: { ...cohortFleet, systemId: target.systemId, stationedPlanetId: null },
          travelSpeedMultiplierPpm: travelSpeedMultiplierByPlayerId.get(cohortOrder.actorId) ?? 1_000_000,
          preferredReturnPlanetId: preferredReturnPlanetByOrderId.get(cohortOrder.id)
        }];
      }
      return [];
    });
    const returnBatchItems = [...participantReturnItems, ...omittedReturnItems];
    const returnResults = await scheduleAutomaticFleetReturnsBatch(tx, {
      items: returnBatchItems,
      now: input.now,
      worldSnapshot: returnWorldSnapshot
    });
    const softDestroyedOutboundOrderIds = new Set(returnResults
      .filter((result) => result.order.status === "failed")
      .map((result) => result.outboundOrderId));
    const destroyedParticipantIds = terminalParticipants
      .filter((participant) => terminalFleetById.get(participant.fleetId)?.status === "destroyed"
        || (participant.orderId !== null && softDestroyedOutboundOrderIds.has(participant.orderId)))
      .map((participant) => participant.participantId);
    const destroyedParticipantIdSet = new Set(destroyedParticipantIds);
    const returningParticipantIds = terminalParticipants
      .filter((participant) => !destroyedParticipantIdSet.has(participant.participantId))
      .map((participant) => participant.participantId);
    if (destroyedParticipantIds.length > 0) {
      await tx.update(battleEngagementParticipants).set({ terminalAction: "destroyed" })
        .where(inArray(battleEngagementParticipants.participantId, destroyedParticipantIds));
    }
    if (returningParticipantIds.length > 0) {
      await tx.update(battleEngagementParticipants).set({ terminalAction: "returning" })
        .where(inArray(battleEngagementParticipants.participantId, returningParticipantIds));
    }
    const participantOrderIds = [...new Set([
      order.id,
      ...allAttackParticipants
        .map((participant) => participant.orderId)
        .filter((id): id is string => id !== null),
      ...omittedCohortOrders.map((cohortOrder) => cohortOrder.id)
    ])];
    await tx.update(fleetOrders).set({ status: "resolved" })
      .where(inArray(fleetOrders.id, participantOrderIds));
    // An attack order normally resolves when it is admitted into the battle,
    // but older/coordinated rows can still retain their outbound due job.
    // Close every participant job with the terminal battle transaction so a
    // stale resolving lease cannot resurrect an already-settled attack.
    await tx.update(dueJobs).set({ status: "resolved", leaseUntil: null })
      .where(and(
        eq(dueJobs.kind, "attack"),
        inArray(dueJobs.entityId, participantOrderIds),
        inArray(dueJobs.status, ["scheduled", "resolving"])
      ));
    await tx.update(battleEngagements).set({
      status: "resolved",
      currentPhase: "occupation",
      nextPhaseAt: null,
      attackerShips: commit.state.attacker,
      defenderShips: commit.state.defender,
      groundAttack: commit.state.groundAttack,
      groundDefense: commit.state.groundDefense,
      version: sql`${battleEngagements.version} + 1`,
      resolvedAt: input.now
    }).where(eq(battleEngagements.id, engagement.id));
    await tx.update(dueJobs).set({ status: "resolved", leaseUntil: null })
      .where(eq(dueJobs.id, job.id));
    const coordinatedEntries = await tx.select().from(coordinatedAttackEntries)
      .where(inArray(coordinatedAttackEntries.orderId, participantOrderIds));
    for (const entry of coordinatedEntries) {
      await tx.update(coordinatedAttackEntries).set({ status: "completed", version: sql`${coordinatedAttackEntries.version} + 1` })
        .where(eq(coordinatedAttackEntries.id, entry.id));
      const remaining = await tx.select({ id: coordinatedAttackEntries.id })
        .from(coordinatedAttackEntries)
        .where(and(
          eq(coordinatedAttackEntries.attackId, entry.attackId),
          inArray(coordinatedAttackEntries.status, ["joined", "locked", "resolving"])
        ));
      if (remaining.length === 0) {
        await tx.update(coordinatedAttacks).set({ status: "completed", version: sql`${coordinatedAttacks.version} + 1` })
          .where(and(eq(coordinatedAttacks.id, entry.attackId), inArray(coordinatedAttacks.status, ["scheduled", "resolving", "locked"])));
      }
    }
    await awardTerminalBattleExperience(tx, {
      engagement,
      target,
      committed,
      occupied: occupationWinner !== null,
      occupationWinnerId: occupationWinner?.playerId ?? null,
      combatKillsByOwnerAndModel: battleCalculation?.combatKillsByOwnerAndModel,
      xpRuleVersion: battleSnapshot?.xpRuleVersion,
      occurredAt: input.now
    });
    const report = await createTerminalReport(tx, {
      engagement,
      order,
      target,
      defenders,
      committed,
      state: commit.state,
      occupied: occupationWinner !== null,
      participants: await tx.select().from(battleEngagementParticipants)
        .where(eq(battleEngagementParticipants.engagementId, engagement.id))
        .orderBy(asc(battleEngagementParticipants.participantId)),
      battleSnapshot,
      snapshotHash,
      plunder: battlePlunder?.report,
      now: input.now
    });
    const terminalAttackers = await tx.select({ fleetId: battleEngagementParticipants.fleetId })
      .from(battleEngagementParticipants)
      .where(and(eq(battleEngagementParticipants.engagementId, engagement.id), eq(battleEngagementParticipants.side, "attacker")));
    const autoReturnFleetIds = new Set(returnBatchItems.map((item) => item.fleet.id));
    const notificationFleetIds = [...new Set([
      ...terminalAttackers.map((participant) => participant.fleetId),
      ...omittedCohortOrders.map((cohortOrder) => cohortOrder.fleetId),
      ...defenders.map((defender) => defender.id)
    ])].filter((fleetId) => !autoReturnFleetIds.has(fleetId));
    const terminalEvents = [
      {
        id: createGameEventId(),
        type: "report.created",
        entityId: report.id,
        eventVersion: "report-created-1",
        payload: { reportId: report.id }
      },
      ...notificationFleetIds.map((fleetId) => ({
        id: createGameEventId(),
        type: "fleet.changed",
        entityId: fleetId,
        eventVersion: "fleet-changed-1",
        payload: { fleetId }
      })),
      {
        id: createGameEventId(),
        type: "planet.changed",
        entityId: target.id,
        eventVersion: "planet-changed-1",
        payload: { planetId: target.id }
      }
    ];
    for (const batch of chunks(terminalEvents, 1_000)) {
      await tx.insert(outboxEvents).values(batch);
    }
    return { phase: commit.phase, report, evacuation: null };
}
import {lockBattleTarget,deferBattleJob,hasCurrentJobLeaseFor,hasPendingTargetArrival} from './battle-windows.js';
