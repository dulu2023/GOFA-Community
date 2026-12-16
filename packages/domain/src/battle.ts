import {
  getBattleRules,
  sliceBattleRules,
  sliceBattleRulesV2,
  sliceBattleRulesV3,
  sliceBattleRulesV5,
  sliceBattleRulesV6,
  sliceBattleRulesV7,
  usesWorkbookCombat,
  usesCombatOnlyCasualties
} from "@gofa/content/battle-rules";
import { CARRIER_MODELS, type CarrierModel } from "@gofa/content/carrier-rules";
import { getShipDefinition } from "@gofa/content/entity-catalog";
import { resolveCarrierStats, type CarrierGodstoneType } from "./carrier.js";
import { createRandom } from "./random.js";
import {
  simulateWorkbookCombat,
  type CombatKillsByOwnerAndModel,
  type WorkbookFleet
} from "./workbook-combat.js";

export type { CombatKillsByOwner, CombatKillsByOwnerAndModel } from "./workbook-combat.js";

export type BattleSide = Record<string, number>;

export type BattleInput = {
  ruleVersion: string;
  seed: string;
  attacker: BattleSide;
  defender: BattleSide;
  groundAttack: number;
  groundDefense: number;
  defenderDefensePpm?: number;
  defenderMothershipDefensePpm?: number;
};

export type BattlePhase = {
  phase: "ship" | "bombardment" | "ground" | "occupation";
  attackerLosses: BattleSide;
  defenderLosses: BattleSide;
  outcome: string;
};

export type BattleResolution = {
  ruleVersion: string;
  seed: string;
  attackerBefore: BattleSide;
  attackerAfter: BattleSide;
  defenderBefore: BattleSide;
  defenderAfter: BattleSide;
  groundAttackBefore: number;
  groundAttackAfter: number;
  groundDefenseBefore: number;
  groundDefenseAfter: number;
  spaceWinner: "attacker" | "defender";
  occupied: boolean;
  phases: BattlePhase[];
};

export type BattlePhaseState = {
  attacker: BattleSide;
  defender: BattleSide;
  groundAttack: number;
  groundDefense: number;
  defenderDefensePpm?: number;
  spaceWinner: "attacker" | "defender" | null;
};

export type BattlePhaseCommit = {
  phase: BattlePhase;
  state: BattlePhaseState;
  occupied: boolean;
};

export type CarrierLossInput = {
  ruleVersion?: string;
  seed: string;
  participantId: string;
  side: "attacker" | "defender";
  spaceWinner: "attacker" | "defender" | null;
  carrierLevel: number;
  carrierModel?: CarrierModel;
  shipsBefore: BattleSide;
  shipsAfter: BattleSide;
  pve?: boolean;
};

export type CarrierBattleFleet = {
  fleetId: string;
  rewardOwnerId?: string;
  carrierEffectVersion?: 'void-red65-1' | 'void-red65-blue65-2';
  ships: BattleSide;
  carrierModel?: CarrierModel;
  carrierLevel?: number;
  carrierGodstoneType?: CarrierGodstoneType | null;
  /** Frozen harbor-only support multiplier; 1_000_000 means no bonus. */
  mothershipDefensePpm?: number;
  /** Frozen temporary multiplier for combat-role output and durability. */
  combatStrengthPpm?: number;
};

export type CarrierBattleShipPhase = {
  commit: BattlePhaseCommit;
  survivorsByFleetId: Record<string, BattleSide>;
  combatKillsByOwner?: Record<string, Record<string, number>>;
  combatKillsByOwnerAndModel?: CombatKillsByOwnerAndModel;
};

/** Deterministic hull-loss roll for an eligible participant's carrier. */
export function carrierDestroyed(input: CarrierLossInput): boolean {
  const chance = carrierLossChance(input);
  return chance > 0
    && createRandom(`${input.seed}:${input.participantId}:carrier-loss`).next() < chance;
}

export function carrierLossChance(input: CarrierLossInput): number {
  if (input.spaceWinner === null) return 0;
  if (!Number.isInteger(input.carrierLevel) || input.carrierLevel < 0) {
    throw new RangeError("Carrier level must be a non-negative integer");
  }
  assertCounts(input.shipsBefore);
  assertCounts(input.shipsAfter);
  const combatBefore = combatShipCount(input.shipsBefore);
  const combatAfter = combatShipCount(input.shipsAfter);
  const isWinningParticipant = input.spaceWinner === input.side;
  const usesCombatOnly = usesCombatOnlyCasualties(input.ruleVersion);
  // In PvE, entering combat with any combat-capable ship guarantees that the
  // carrier hull survives, even when every carried combat ship is destroyed.
  // Empty carriers and carriers carrying transports only keep their original
  // hull-loss curve.
  if (input.pve && combatBefore > 0) return 0;
  if (usesCombatOnly
    ? isWinningParticipant || combatAfter > 0
    : isWinningParticipant && (combatBefore === 0 || combatAfter > 0)) return 0;
  const before = usesCombatOnly ? combatBefore : totalUnits(input.shipsBefore);
  const after = usesCombatOnly ? combatAfter : totalUnits(input.shipsAfter);
  const lostFraction = before === 0 ? 1 : Math.min(1, Math.max(0, (before - after) / before));
  if ((input.ruleVersion === sliceBattleRulesV5.ruleVersion
    || input.ruleVersion === sliceBattleRulesV6.ruleVersion
    || input.ruleVersion === sliceBattleRulesV7.ruleVersion) && combatBefore > 0) {
    // Transport ships count as ships carried before combat, but cannot fight.
    const model = input.carrierModel && input.carrierModel in sliceBattleRulesV5.loadedCarrierLoss
      ? input.carrierModel : "carrierMk1";
    const [start, end] = sliceBattleRulesV5.loadedCarrierLoss[model];
    const loadedChance = start + (end - start) * Math.min(input.carrierLevel, 20) / 20;
    return loadedChance;
  }
  const rules = sliceBattleRules.carrierLoss;
  const chance = Math.min(
    rules.maximumChance,
    Math.max(
      rules.minimumChance,
      rules.baseChance + Math.min(rules.lossFractionChance, lostFraction * rules.lossFractionChance)
        + (combatAfter === 0 ? rules.allCombatShipsLostChance : 0)
        - Math.min(rules.maximumLevelProtection, input.carrierLevel * rules.protectionPerLevel)
        - carrierModelProtection(rules.modelProtection, input.carrierModel)
    )
  );
  return chance;
}

function combatShipCount(counts: BattleSide): number {
  return Object.entries(counts)
    .filter(([model]) => !model.startsWith("freighter"))
    .reduce((sum, [, count]) => sum + count, 0);
}

function carrierModelProtection(
  protections: typeof sliceBattleRules.carrierLoss.modelProtection,
  model: CarrierLossInput["carrierModel"]
): number {
  if (model === "carrierMk2") return protections.carrierMk2;
  if (model === "carrierMk3") return protections.carrierMk3;
  if (model === "carrierVoid") return protections.carrierVoid;
  return protections.carrierMk1;
}

function assertCounts(counts: BattleSide): void {
  for (const count of Object.values(counts)) {
    if (!Number.isInteger(count) || count < 0) {
      throw new Error("Battle counts must be non-negative integers");
    }
  }
}

function totalUnits(counts: BattleSide): number {
  return Object.values(counts).reduce((total, count) => total + count, 0);
}

function power(counts: BattleSide): number {
  return Object.entries(counts).reduce((total, [model, count]) => {
    let catalogKnown = false;
    try {
      getShipDefinition(model);
      catalogKnown = true;
    } catch {
      // Legacy snapshots can contain unknown models; preserve their fallback weight.
    }
    const weight = catalogKnown
      ? sliceBattleRules.shipPower[model as keyof typeof sliceBattleRules.shipPower]
        ?? sliceBattleRules.unknownShipPower
      : sliceBattleRules.unknownShipPower;
    return total + count * weight;
  }, 0);
}

function aggregateCarrierBattleFleets(fleets: readonly CarrierBattleFleet[]): BattleSide {
  const result: BattleSide = {};
  for (const fleet of fleets) {
    for (const [model, count] of Object.entries(fleet.ships)) {
      result[model] = (result[model] ?? 0) + count;
    }
  }
  return result;
}

function carrierStatsForFleet(fleet: CarrierBattleFleet, carrierRuleVersion: string) {
  if (carrierRuleVersion !== "slice-carrier-2" || !fleet.carrierModel
    || !CARRIER_MODELS.includes(fleet.carrierModel)) return undefined;
  const stats = resolveCarrierStats({
    ruleVersion: "slice-carrier-2",
    model: fleet.carrierModel,
    level: fleet.carrierLevel ?? 0,
    godstoneType: fleet.carrierGodstoneType ?? null
  });
  // Frozen battles created before the screenshot calibration used the old
  // reconstructed Void red25 curve. Never silently reinterpret their JSON.
  const usesVoidRed65 = fleet.carrierEffectVersion === 'void-red65-1'
    || fleet.carrierEffectVersion === 'void-red65-blue65-2';
  if (fleet.carrierModel === 'carrierVoid' && fleet.carrierGodstoneType === 'redGodstone'
    && !usesVoidRed65) {
    const bonus = Math.floor(250_000 * (fleet.carrierLevel ?? 0) / 20);
    return { ...stats, effectBonusPpm: bonus, attackPpmByShipRole: { fighter: 1_000_000 + bonus, bomber: 1_000_000 + bonus } };
  }
  // Void blue was calibrated after red. Keep already-frozen battles on the
  // former 25% curve; only snapshots carrying the combined marker use 65%.
  if (fleet.carrierModel === 'carrierVoid' && fleet.carrierGodstoneType === 'blueGodstone'
    && fleet.carrierEffectVersion !== 'void-red65-blue65-2') {
    const bonus = Math.floor(250_000 * (fleet.carrierLevel ?? 0) / 20);
    return { ...stats, effectBonusPpm: bonus, defensePpmByShipRole: { fighter: 1_000_000 + bonus, interceptor: 1_000_000 + bonus } };
  }
  return stats;
}

function fleetCombatStrengthPpm(fleet: CarrierBattleFleet): number {
  const ppm = fleet.combatStrengthPpm ?? 1_000_000;
  if (!Number.isSafeInteger(ppm) || ppm < 1_000_000) {
    throw new RangeError("Fleet combat strength must be an integer multiplier >= 1000000");
  }
  return ppm;
}

function fleetAttackPpm(
  fleet: CarrierBattleFleet,
  carrierRuleVersion: string,
  role: CombatShipRole
): number {
  const base = carrierStatsForFleet(fleet, carrierRuleVersion)?.attackPpmByShipRole[role] ?? 1_000_000;
  return Math.floor(base * fleetCombatStrengthPpm(fleet) / 1_000_000);
}

function fleetDefensePpm(
  fleet: CarrierBattleFleet,
  carrierRuleVersion: string,
  role: CombatShipRole,
  includeCombatStrength = false
): number {
  const base = carrierStatsForFleet(fleet, carrierRuleVersion)?.defensePpmByShipRole[role] ?? 1_000_000;
  return includeCombatStrength
    ? Math.floor(base * fleetCombatStrengthPpm(fleet) / 1_000_000)
    : base;
}

function shipRole(model: string): "fighter" | "bomber" | "interceptor" | undefined {
  try {
    const role = getShipDefinition(model).role;
    return role === "fighter" || role === "bomber" || role === "interceptor" ? role : undefined;
  } catch {
    return undefined;
  }
}

type CombatShipRole = NonNullable<ReturnType<typeof shipRole>>;

function targetedLosses(
  targets: BattleSide,
  attackerFleets: readonly CarrierBattleFleet[],
  carrierRuleVersion: string,
  requestedLosses: number
): BattleSide {
  const amount = Math.min(totalUnits(targets), Math.max(0, requestedLosses));
  const losses: BattleSide = Object.fromEntries(Object.keys(targets).map((model) => [model, 0]));
  if (amount === 0) return losses;

  const attackerPowerByRole = new Map<CombatShipRole | "other", number>();
  for (const fleet of attackerFleets) {
    for (const [model, count] of Object.entries(fleet.ships)) {
      const role = shipRole(model) ?? "other";
      const attackPpm = role === "other" ? 1_000_000 : fleetAttackPpm(fleet, carrierRuleVersion, role);
      const output = power({ [model]: count }) * attackPpm / 1_000_000;
      attackerPowerByRole.set(role, (attackerPowerByRole.get(role) ?? 0) + output);
    }
  }
  const totalAttackerPower = [...attackerPowerByRole.values()].reduce((sum, value) => sum + value, 0);
  if (totalAttackerPower <= 0) return applyLosses(targets, amount).losses;

  const quotas = [...attackerPowerByRole.entries()].map(([role, rolePower]) => {
    const numerator = amount * rolePower;
    return { role, quota: Math.floor(numerator / totalAttackerPower), remainder: numerator % totalAttackerPower };
  });
  let allocated = quotas.reduce((sum, entry) => sum + entry.quota, 0);
  for (const entry of [...quotas].sort((left, right) =>
    right.remainder - left.remainder || left.role.localeCompare(right.role)
  )) {
    if (allocated >= amount) break;
    entry.quota += 1;
    allocated += 1;
  }

  const after = { ...targets };
  const roleOrder: readonly (CombatShipRole | "other")[] = ["fighter", "bomber", "interceptor", "other"];
  for (const attackerRole of roleOrder) {
    let remaining = quotas.find((entry) => entry.role === attackerRole)?.quota ?? 0;
    const preferredRoles: readonly CombatShipRole[] = attackerRole === "other"
      ? []
      : sliceBattleRulesV2.targetPriorityByAttackerRole[attackerRole];
    const modelOrder = Object.keys(after).sort((left, right) => {
      const leftRoleIndex = preferredRoles.indexOf(shipRole(left) as CombatShipRole);
      const rightRoleIndex = preferredRoles.indexOf(shipRole(right) as CombatShipRole);
      const normalizedLeft = leftRoleIndex < 0 ? Number.MAX_SAFE_INTEGER : leftRoleIndex;
      const normalizedRight = rightRoleIndex < 0 ? Number.MAX_SAFE_INTEGER : rightRoleIndex;
      return normalizedLeft - normalizedRight
        || power({ [right]: 1 }) - power({ [left]: 1 })
        || left.localeCompare(right);
    });
    for (const model of modelOrder) {
      if (remaining === 0) break;
      const removed = Math.min(after[model] ?? 0, remaining);
      after[model] = (after[model] ?? 0) - removed;
      losses[model] = (losses[model] ?? 0) + removed;
      remaining -= removed;
    }
  }
  return losses;
}

function carrierModifiedPower(
  fleets: readonly CarrierBattleFleet[],
  carrierRuleVersion: string
): number {
  return fleets.reduce((total, fleet) => {
    return total + Object.entries(fleet.ships).reduce((fleetTotal, [model, count]) => {
      const role = shipRole(model);
      const multiplierPpm = role ? fleetAttackPpm(fleet, carrierRuleVersion, role) : 1_000_000;
      return fleetTotal + power({ [model]: count }) * multiplierPpm / 1_000_000;
    }, 0);
  }, 0);
}

function shipLossTargetForCarrierFleets(
  own: readonly CarrierBattleFleet[],
  enemy: readonly CarrierBattleFleet[],
  carrierRuleVersion: string
): number {
  const ownCounts = aggregateCarrierBattleFleets(own);
  const ownPower = carrierModifiedPower(own, carrierRuleVersion);
  const enemyPower = carrierModifiedPower(enemy, carrierRuleVersion);
  if (enemyPower === 0 || totalUnits(ownCounts) === 0) return 0;
  const rate = Math.min(
    1,
    Math.max(
      sliceBattleRules.minimumShipLossRate,
      (enemyPower / Math.max(ownPower, 1)) * sliceBattleRules.shipExchangeFactor
    )
  );
  return Math.ceil(totalUnits(ownCounts) * rate);
}

function allocateCarrierFleetLosses(
  fleets: readonly CarrierBattleFleet[],
  requestedLosses: BattleSide,
  carrierRuleVersion: string
): Record<string, BattleSide> {
  const result = Object.fromEntries(fleets.map((fleet) => [fleet.fleetId, {} as BattleSide]));
  const ordered = [...fleets].sort((left, right) => left.fleetId.localeCompare(right.fleetId));
  for (const [model, requested] of Object.entries(requestedLosses)) {
    if (requested <= 0) continue;
    const total = ordered.reduce((sum, fleet) => sum + (fleet.ships[model] ?? 0), 0);
    if (total <= 0) continue;
    const amount = Math.min(requested, total);
    const shares = ordered.map((fleet) => {
      const numerator = amount * (fleet.ships[model] ?? 0);
      return { fleet, base: Math.floor(numerator / total), remainder: numerator % total };
    });
    let assigned = shares.reduce((sum, share) => sum + share.base, 0);
    for (const share of [...shares].sort((left, right) =>
      right.remainder - left.remainder || left.fleet.fleetId.localeCompare(right.fleet.fleetId)
    )) {
      if (assigned >= amount) break;
      share.base += 1;
      assigned += 1;
    }
    const role = shipRole(model);
    for (const share of shares) {
      const defensePpm = role ? fleetDefensePpm(share.fleet, carrierRuleVersion, role) : 1_000_000;
      const supportPpm = normalizeMothershipDefensePpm(share.fleet.mothershipDefensePpm);
      const divisor = BigInt(defensePpm) * BigInt(supportPpm);
      const numerator = BigInt(share.base) * 1_000_000_000_000n;
      const actual = Math.min(
        share.fleet.ships[model] ?? 0,
        share.fleet.mothershipDefensePpm === undefined
          ? Math.ceil(share.base * 1_000_000 / defensePpm)
          : Number((numerator + divisor - 1n) / divisor)
      );
      if (actual > 0) result[share.fleet.fleetId]![model] = actual;
    }
  }
  return result;
}

function survivorsAfterCarrierLosses(
  fleets: readonly CarrierBattleFleet[],
  lossesByFleetId: Record<string, BattleSide>
): Record<string, BattleSide> {
  return Object.fromEntries(fleets.map((fleet) => [fleet.fleetId, Object.fromEntries(
    Object.entries(fleet.ships)
      .map(([model, count]) => [model, count - (lossesByFleetId[fleet.fleetId]?.[model] ?? 0)] as const)
  )]));
}

function aggregateLosses(lossesByFleetId: Record<string, BattleSide>): BattleSide {
  const result: BattleSide = {};
  for (const losses of Object.values(lossesByFleetId)) {
    for (const [model, count] of Object.entries(losses)) result[model] = (result[model] ?? 0) + count;
  }
  return result;
}

function lossesToReach(before: BattleSide, after: BattleSide): BattleSide {
  return Object.fromEntries(Object.entries(before).map(([model, count]) => [
    model,
    Math.max(0, count - (after[model] ?? 0))
  ]));
}

function loserSideWipe(ruleVersion: string): boolean {
  return usesCombatOnlyCasualties(ruleVersion);
}

function combatShips(ships: BattleSide): BattleSide {
  return Object.fromEntries(Object.entries(ships).filter(([model]) => !model.startsWith("freighter")));
}

function freighters(ships: BattleSide): BattleSide {
  return Object.fromEntries(Object.entries(ships).filter(([model]) => model.startsWith("freighter")));
}

export function resolveCarrierBattleShipPhase(input: {
  ruleVersion: string;
  carrierRuleVersion: "slice-carrier-2";
  seed: string;
  attackerFleets: readonly CarrierBattleFleet[];
  defenderFleets: readonly CarrierBattleFleet[];
  groundAttack: number;
  groundDefense: number;
  defenderDefensePpm?: number;
}): CarrierBattleShipPhase {
  getBattleRules(input.ruleVersion);
  if (usesWorkbookCombat(input.ruleVersion)) {
    const defenderDefensePpm = normalizeDefensePpm(input.defenderDefensePpm);
    const adapt = (fleets: readonly CarrierBattleFleet[], defense: number): WorkbookFleet[] => fleets.map(fleet => {
      const stats = carrierStatsForFleet(fleet, input.carrierRuleVersion);
      const combatStrengthPpm = fleetCombatStrengthPpm(fleet);
      const adjustedRolePpm = (kind: "attack" | "defense") => Object.fromEntries(
        (["fighter", "bomber", "interceptor"] as const).map((role) => [
          role,
          kind === "attack"
            ? fleetAttackPpm(fleet, input.carrierRuleVersion, role)
            : fleetDefensePpm(fleet, input.carrierRuleVersion, role, true)
        ])
      );
      return { fleetId: fleet.fleetId, rewardOwnerId: fleet.rewardOwnerId, ships: fleet.ships,
        attackPpmByRole: stats || combatStrengthPpm !== 1_000_000 ? adjustedRolePpm("attack") : undefined,
        defensePpmByRole: stats || combatStrengthPpm !== 1_000_000 ? adjustedRolePpm("defense") : undefined,
        supportDefensePpm: normalizeMothershipDefensePpm(fleet.mothershipDefensePpm),
        planetDefenseBasisPoints: defense };
    });
    const result = simulateWorkbookCombat({ attacker: adapt(input.attackerFleets, 10_000), defender: adapt(input.defenderFleets, defenderDefensePpm) });
    const after = (fleets: readonly CarrierBattleFleet[]) => aggregateCarrierBattleFleets(fleets.map(f => ({ ...f, ships: result.survivorsByFleetId[f.fleetId]! })));
    const attacker = after(input.attackerFleets);
    const defender = after(input.defenderFleets);
    return {
      survivorsByFleetId: result.survivorsByFleetId,
      combatKillsByOwner: result.combatKillsByOwner,
      combatKillsByOwnerAndModel: result.combatKillsByOwnerAndModel,
      commit: {
      phase: { phase: "ship", outcome: result.winner,
        attackerLosses: lossesToReach(aggregateCarrierBattleFleets(input.attackerFleets), attacker),
        defenderLosses: lossesToReach(aggregateCarrierBattleFleets(input.defenderFleets), defender) },
      state: { attacker, defender, groundAttack: input.groundAttack, groundDefense: input.groundDefense,
        defenderDefensePpm, spaceWinner: result.winner }, occupied: false
      }
    };
  }
  // Transports do not affect casualty quotas, targeting, or combat power.
  if (loserSideWipe(input.ruleVersion)) {
    for (const fleet of [...input.attackerFleets, ...input.defenderFleets]) assertCounts(fleet.ships);
    const resolved = resolveCarrierBattleShipPhase({
      ...input,
      ruleVersion: sliceBattleRulesV2.ruleVersion,
      attackerFleets: input.attackerFleets.map((fleet) => ({ ...fleet, ships: combatShips(fleet.ships) })),
      defenderFleets: input.defenderFleets.map((fleet) => ({ ...fleet, ships: combatShips(fleet.ships) }))
    });
    for (const [side, fleets] of [["attacker", input.attackerFleets], ["defender", input.defenderFleets]] as const) {
      const won = resolved.commit.state.spaceWinner === side;
      const before = aggregateCarrierBattleFleets(fleets);
      const afterFleets = fleets.map((fleet) => {
        const ships = {
          ...(won ? resolved.survivorsByFleetId[fleet.fleetId] : {}),
          ...freighters(fleet.ships)
        };
        resolved.survivorsByFleetId[fleet.fleetId] = ships;
        return { ...fleet, ships };
      });
      const after = aggregateCarrierBattleFleets(afterFleets);
      resolved.commit.state[side] = after;
      resolved.commit.phase[side === "attacker" ? "attackerLosses" : "defenderLosses"] = lossesToReach(before, after);
    }
    return resolved;
  }
  const attacker = aggregateCarrierBattleFleets(input.attackerFleets);
  const defender = aggregateCarrierBattleFleets(input.defenderFleets);
  assertCounts(attacker);
  assertCounts(defender);
  const defenderDefensePpm = normalizeDefensePpm(input.defenderDefensePpm);
  const attackerLossTarget = shipLossTargetForCarrierFleets(
    input.attackerFleets, input.defenderFleets, input.carrierRuleVersion
  );
  const defenderLossTarget = mitigateDefenderLosses(
    shipLossTargetForCarrierFleets(input.defenderFleets, input.attackerFleets, input.carrierRuleVersion),
    defenderDefensePpm
  );
  const usesWeightedTargeting = input.ruleVersion === sliceBattleRulesV2.ruleVersion
    || input.ruleVersion === sliceBattleRulesV3.ruleVersion;
  const requestedAttackerLosses = usesWeightedTargeting
    ? targetedLosses(attacker, input.defenderFleets, input.carrierRuleVersion, attackerLossTarget)
    : applyLosses(attacker, attackerLossTarget).losses;
  const requestedDefenderLosses = usesWeightedTargeting
    ? targetedLosses(defender, input.attackerFleets, input.carrierRuleVersion, defenderLossTarget)
    : applyLosses(defender, defenderLossTarget).losses;
  const attackerLossesByFleetId = allocateCarrierFleetLosses(
    input.attackerFleets, requestedAttackerLosses, input.carrierRuleVersion
  );
  const defenderLossesByFleetId = allocateCarrierFleetLosses(
    input.defenderFleets, requestedDefenderLosses, input.carrierRuleVersion
  );
  const attackerSurvivorsBeforeWipe = survivorsAfterCarrierLosses(input.attackerFleets, attackerLossesByFleetId);
  const defenderSurvivorsBeforeWipe = survivorsAfterCarrierLosses(input.defenderFleets, defenderLossesByFleetId);
  const attackerPowerAfter = carrierModifiedPower(
    input.attackerFleets.map((fleet) => ({ ...fleet, ships: attackerSurvivorsBeforeWipe[fleet.fleetId] ?? {} })),
    input.carrierRuleVersion
  );
  const defenderPowerAfter = carrierModifiedPower(
    input.defenderFleets.map((fleet) => ({ ...fleet, ships: defenderSurvivorsBeforeWipe[fleet.fleetId] ?? {} })),
    input.carrierRuleVersion
  );
  const spaceWinner = attackerPowerAfter === 0 && defenderPowerAfter === 0
    ? "attacker"
    : attackerPowerAfter === defenderPowerAfter
      ? (createRandom(`${input.seed}:ship-tie`).next() < 0.5 ? "attacker" : "defender")
      : attackerPowerAfter > defenderPowerAfter ? "attacker" : "defender";
  const attackerSurvivors = attackerSurvivorsBeforeWipe;
  const defenderSurvivors = defenderSurvivorsBeforeWipe;
  const finalAttacker = input.attackerFleets.map((fleet) => ({ ...fleet, ships: attackerSurvivors[fleet.fleetId] ?? {} }));
  const finalDefender = input.defenderFleets.map((fleet) => ({ ...fleet, ships: defenderSurvivors[fleet.fleetId] ?? {} }));
  const attackerLosses = aggregateLosses(attackerLossesByFleetId);
  const defenderLosses = aggregateLosses(defenderLossesByFleetId);
  return {
    commit: {
      phase: {
        phase: "ship",
        attackerLosses,
        defenderLosses,
        outcome: spaceWinner
      },
      state: {
        attacker: aggregateCarrierBattleFleets(finalAttacker),
        defender: aggregateCarrierBattleFleets(finalDefender),
        groundAttack: input.groundAttack,
        groundDefense: input.groundDefense,
        defenderDefensePpm,
        spaceWinner
      },
      occupied: false
    },
    survivorsByFleetId: { ...attackerSurvivors, ...defenderSurvivors }
  };
}

function bombardmentDamage(counts: BattleSide): number {
  return Object.entries(sliceBattleRules.bombardmentDamage)
    .reduce((total, [model, damage]) => total + (counts[model] ?? 0) * damage, 0);
}

function applyLosses(counts: BattleSide, requestedLosses: number): {
  after: BattleSide;
  losses: BattleSide;
} {
  let remaining = Math.min(totalUnits(counts), Math.max(0, requestedLosses));
  const after = { ...counts };
  const losses: BattleSide = Object.fromEntries(Object.keys(counts).map((model) => [model, 0]));
  const models = Object.keys(counts).sort((a, b) => {
    const powerDifference = power({ [b]: 1 }) - power({ [a]: 1 });
    return powerDifference || a.localeCompare(b);
  });
  while (remaining > 0) {
    let removed = false;
    for (const model of models) {
      if (remaining === 0) break;
      if ((after[model] ?? 0) === 0) continue;
      after[model] = (after[model] ?? 0) - 1;
      losses[model] = (losses[model] ?? 0) + 1;
      remaining -= 1;
      removed = true;
    }
    if (!removed) break;
  }
  return { after, losses };
}

function shipLossTarget(own: BattleSide, enemy: BattleSide): number {
  const ownPower = power(own);
  const enemyPower = power(enemy);
  if (enemyPower === 0 || totalUnits(own) === 0) return 0;
  const rate = Math.min(
    1,
    Math.max(
      sliceBattleRules.minimumShipLossRate,
      (enemyPower / Math.max(ownPower, 1)) * sliceBattleRules.shipExchangeFactor
    )
  );
  return Math.ceil(totalUnits(own) * rate);
}

function normalizeDefensePpm(value: number | undefined): number {
  const defensePpm = value ?? 10_000;
  if (!Number.isInteger(defensePpm) || defensePpm < 10_000) {
    throw new Error("Defender defense modifier must be an integer of at least 10000 ppm");
  }
  return defensePpm;
}

function normalizeMothershipDefensePpm(value: number | undefined): number {
  const defensePpm = value ?? 1_000_000;
  if (!Number.isInteger(defensePpm) || defensePpm < 1_000_000) {
    throw new Error("Defender mothership defense modifier must be an integer of at least 1000000 ppm");
  }
  return defensePpm;
}

export function combineDefenderDefensePpm(
  defenderDefensePpm: number | undefined,
  defenderMothershipDefensePpm: number | undefined
): number {
  return Math.floor(
    normalizeDefensePpm(defenderDefensePpm)
    * normalizeMothershipDefensePpm(defenderMothershipDefensePpm)
    / 1_000_000
  );
}

function mitigateDefenderLosses(losses: number, defensePpm: number): number {
  if (defensePpm === 10_000) return losses;
  return Math.ceil(losses * 10_000 / defensePpm);
}

function ceilPpm(value: number, ppm: number): number {
  const scale = 1_000_000n;
  const numerator = BigInt(value) * BigInt(ppm);
  return Number((numerator + scale - 1n) / scale);
}

function requireSpaceWinner(
  winner: BattlePhaseState["spaceWinner"],
  phase: BattlePhase["phase"]
): "attacker" | "defender" {
  if (winner === null) throw new Error(`Battle ${phase} phase requires a committed ship winner`);
  return winner;
}

export function resolveBattlePhase(input: {
  ruleVersion: string;
  seed: string;
  phase: BattlePhase["phase"];
  retainedDefenderShips?: BattleSide;
} & BattlePhaseState): BattlePhaseCommit {
  getBattleRules(input.ruleVersion);
  assertCounts(input.attacker);
  assertCounts(input.defender);
  assertCounts({ groundAttack: input.groundAttack, groundDefense: input.groundDefense });
  const defenderDefensePpm = normalizeDefensePpm(input.defenderDefensePpm);

  if (input.phase === "ship") {
    if (usesWorkbookCombat(input.ruleVersion)) {
      return resolveCarrierBattleShipPhase({ ...input, carrierRuleVersion: "slice-carrier-2",
        attackerFleets: [{ fleetId: "attacker", ships: input.attacker }],
        defenderFleets: [{ fleetId: "defender", ships: input.defender }] }).commit;
    }
    if (loserSideWipe(input.ruleVersion)) {
      const resolved = resolveBattlePhase({
        ...input, ruleVersion: sliceBattleRulesV2.ruleVersion,
        attacker: combatShips(input.attacker), defender: combatShips(input.defender)
      });
      for (const side of ["attacker", "defender"] as const) {
        const after = {
          ...(resolved.state.spaceWinner === side ? resolved.state[side] : {}),
          ...freighters(input[side])
        };
        resolved.state[side] = after;
        resolved.phase[side === "attacker" ? "attackerLosses" : "defenderLosses"] = lossesToReach(input[side], after);
      }
      return resolved;
    }
    const attackerResult = applyLosses(
      input.attacker,
      shipLossTarget(input.attacker, input.defender)
    );
    const defenderResult = applyLosses(
      input.defender,
      mitigateDefenderLosses(
        shipLossTarget(input.defender, input.attacker),
        defenderDefensePpm
      )
    );
    const attackerPowerAfter = power(attackerResult.after);
    const defenderPowerAfter = power(defenderResult.after);
    const spaceWinner = attackerPowerAfter === 0 && defenderPowerAfter === 0
      ? "attacker"
      : attackerPowerAfter === defenderPowerAfter
        ? (createRandom(`${input.seed}:ship-tie`).next() < 0.5 ? "attacker" : "defender")
        : attackerPowerAfter > defenderPowerAfter ? "attacker" : "defender";
    const attackerAfter = attackerResult.after;
    const defenderAfter = defenderResult.after;
    return {
      phase: {
        phase: "ship",
        attackerLosses: attackerResult.losses,
        defenderLosses: defenderResult.losses,
        outcome: spaceWinner
      },
      state: {
        attacker: attackerAfter,
        defender: defenderAfter,
        groundAttack: input.groundAttack,
        groundDefense: input.groundDefense,
        defenderDefensePpm,
        spaceWinner
      },
      occupied: false
    };
  }

  const spaceWinner = requireSpaceWinner(input.spaceWinner, input.phase);
  if (input.phase === "bombardment") {
    const damage = spaceWinner === "attacker"
      ? Math.min(
          input.groundDefense,
          input.ruleVersion === sliceBattleRulesV7.ruleVersion
            ? mitigateDefenderLosses(bombardmentDamage(input.attacker), defenderDefensePpm)
            : bombardmentDamage(input.attacker)
        )
      : 0;
    return {
      phase: {
        phase: "bombardment",
        attackerLosses: {},
        defenderLosses: { troops: damage },
        outcome: damage > 0 ? "bombarded" : "no-bombardment"
      },
      state: {
        attacker: input.attacker,
        defender: input.defender,
        groundAttack: input.groundAttack,
        groundDefense: input.groundDefense - damage,
        defenderDefensePpm,
        spaceWinner
      },
      occupied: false
    };
  }

  if (input.phase === "ground") {
    const defenderFirst = input.ruleVersion === sliceBattleRulesV6.ruleVersion
      || input.ruleVersion === sliceBattleRulesV7.ruleVersion;
    const attackerLosses = spaceWinner === "attacker"
      ? Math.min(
          input.groundAttack,
          defenderFirst
            ? ceilPpm(input.groundDefense, sliceBattleRulesV6.groundAttackerLossPpm)
            : Math.ceil(input.groundDefense * sliceBattleRules.groundAttackerLossFactor)
        )
      : 0;
    const retaliatingAttackers = defenderFirst
      ? input.groundAttack - attackerLosses
      : input.groundAttack;
    const defenderLosses = spaceWinner === "attacker"
      ? Math.min(
          input.groundDefense,
          mitigateDefenderLosses(
            defenderFirst
              ? ceilPpm(retaliatingAttackers, sliceBattleRulesV6.groundDefenderLossPpm)
              : Math.ceil(retaliatingAttackers * sliceBattleRules.groundDefenderLossFactor),
            defenderDefensePpm
          )
        )
      : 0;
    const groundAttack = input.groundAttack - attackerLosses;
    const groundDefense = input.groundDefense - defenderLosses;
    return {
      phase: {
        phase: "ground",
        attackerLosses: { troops: attackerLosses },
        defenderLosses: { troops: defenderLosses },
        outcome: groundDefense === 0 ? "defense-broken" : "defense-held"
      },
      state: {
        attacker: input.attacker,
        defender: input.defender,
        groundAttack,
        groundDefense,
        defenderDefensePpm,
        spaceWinner
      },
      occupied: false
    };
  }

  const occupied = spaceWinner === "attacker"
    && input.groundAttack > 0
    && input.groundDefense === 0;
  const retained = loserSideWipe(input.ruleVersion) ? freighters(input.defender) : Object.fromEntries(Object.entries(input.defender).map(([model, count]) => [
    model, Math.min(count, Math.max(0, input.retainedDefenderShips?.[model] ?? 0))
  ]));
  const routedDefenders = occupied ? Object.fromEntries(Object.entries(input.defender)
    .map(([model, count]) => [model, count - (retained[model] ?? 0)])) : {};
  return {
    phase: {
      phase: "occupation",
      attackerLosses: {},
      defenderLosses: routedDefenders,
      outcome: occupied ? "occupied" : "not-occupied"
    },
    state: {
      attacker: input.attacker,
      defender: occupied
        ? retained
        : input.defender,
      groundAttack: input.groundAttack,
      groundDefense: input.groundDefense,
      defenderDefensePpm,
      spaceWinner
    },
    occupied
  };
}

export function resolveBattle(input: BattleInput): BattleResolution {
  getBattleRules(input.ruleVersion);
  assertCounts(input.attacker);
  assertCounts(input.defender);
  assertCounts({ groundAttack: input.groundAttack, groundDefense: input.groundDefense });

  const attackerBefore = { ...input.attacker };
  const defenderBefore = { ...input.defender };
  let state: BattlePhaseState = {
    attacker: attackerBefore,
    defender: defenderBefore,
    groundAttack: input.groundAttack,
    groundDefense: input.groundDefense,
    defenderDefensePpm: combineDefenderDefensePpm(
      input.defenderDefensePpm,
      input.defenderMothershipDefensePpm
    ),
    spaceWinner: null
  };
  const phases: BattlePhase[] = [];
  let occupied = false;
  for (const phase of ["ship", "bombardment", "ground", "occupation"] as const) {
    const committed = resolveBattlePhase({
      ruleVersion: input.ruleVersion,
      seed: input.seed,
      phase,
      ...state
    });
    phases.push(committed.phase);
    state = committed.state;
    occupied = committed.occupied;
  }

  return {
    ruleVersion: input.ruleVersion,
    seed: input.seed,
    attackerBefore,
    attackerAfter: state.attacker,
    defenderBefore,
    defenderAfter: state.defender,
    groundAttackBefore: input.groundAttack,
    groundAttackAfter: state.groundAttack,
    groundDefenseBefore: input.groundDefense,
    groundDefenseAfter: state.groundDefense,
    spaceWinner: state.spaceWinner!,
    occupied,
    phases
  };
}
