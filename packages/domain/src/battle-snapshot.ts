import { createHash } from "node:crypto";
import { usesCombatOnlyCasualties } from "@gofa/content/battle-rules";
import type { CarrierModel } from "@gofa/content/carrier-rules";
import {
  carrierDestroyed,
  resolveBattle,
  resolveBattlePhase,
  resolveCarrierBattleShipPhase,
  type BattlePhaseState,
  type BattleSide,
  type CombatKillsByOwnerAndModel
} from "./battle.js";
import type { CarrierGodstoneType } from "./carrier.js";

export type FleetCombatSnapshot = {
  fleetId: string;
  rewardOwnerId?: string;
  carrierEffectVersion?: 'void-red65-1' | 'void-red65-blue65-2';
  ships: BattleSide;
  groundUnits: number;
  carrierId?: string;
  carrierLevel?: number;
  carrierModel?: CarrierModel;
  carrierGodstoneType?: CarrierGodstoneType | null;
  mothershipDefensePpm?: number;
  /** Frozen temporary multiplier for combat-role output and durability. */
  combatStrengthPpm?: number;
};

export type BattleSnapshot = {
  ruleVersion: string;
  combatEventVersion?: "allied-tech-void-offense-2026-10";
  /** Absent on historical event snapshots, which always boosted attackers. */
  combatEventSide?: "attacker" | "defender";
  /** Absent only on snapshots created before reward-rule versioning. */
  xpRuleVersion?: string;
  carrierRuleVersion?: "slice-carrier-2";
  defenderDefensePpm?: number;
  seed: string;
  targetPlanetId: string;
  pve?: boolean;
  sides: readonly {
    sideId: string;
    allianceId: string | null;
    fleets: readonly FleetCombatSnapshot[];
    groundUnits: number;
  }[];
};

export type BattleCalculationResult = {
  snapshotHash: string;
  phases: ReturnType<typeof resolveBattle>["phases"];
  survivorsByFleetId: Record<string, BattleSide>;
  destroyedCarrierIds: string[];
  occupied: boolean;
  combatKillsByOwner?: Record<string, Record<string, number>>;
  combatKillsByOwnerAndModel?: CombatKillsByOwnerAndModel;
};

export type BattleCalculationOptions = {
  /**
   * Authoritative persistence identity for reward attribution. It is excluded
   * from the combat snapshot hash and cannot affect combat math.
   */
  rewardOwnerByFleetId?: ReadonlyMap<string, string>;
};

function assertSnapshot(snapshot: BattleSnapshot): void {
  if (snapshot.sides.length === 0) throw new Error("Battle snapshot requires at least one side");
  const sideIds = new Set<string>();
  const fleetIds = new Set<string>();
  for (const side of snapshot.sides) {
    if (sideIds.has(side.sideId)) throw new Error(`Duplicate battle side: ${side.sideId}`);
    sideIds.add(side.sideId);
    if (!Number.isInteger(side.groundUnits) || side.groundUnits < 0) {
      throw new RangeError("Battle ground units must be non-negative integers");
    }
    for (const fleet of side.fleets) {
      if (fleet.mothershipDefensePpm !== undefined
        && (!Number.isSafeInteger(fleet.mothershipDefensePpm) || fleet.mothershipDefensePpm < 1_000_000)) {
        throw new RangeError("Fleet mothership defense must be an integer multiplier >= 1000000");
      }
      if (fleet.combatStrengthPpm !== undefined
        && (!Number.isSafeInteger(fleet.combatStrengthPpm) || fleet.combatStrengthPpm < 1_000_000)) {
        throw new RangeError("Fleet combat strength must be an integer multiplier >= 1000000");
      }
      if (fleetIds.has(fleet.fleetId)) throw new Error(`Duplicate battle fleet: ${fleet.fleetId}`);
      fleetIds.add(fleet.fleetId);
      if (!Number.isInteger(fleet.groundUnits) || fleet.groundUnits < 0) {
        throw new RangeError("Fleet ground units must be non-negative integers");
      }
      for (const count of Object.values(fleet.ships)) {
        if (!Number.isInteger(count) || count < 0) {
          throw new RangeError("Battle ship counts must be non-negative integers");
        }
      }
    }
  }
}

function aggregateFleets(fleets: readonly FleetCombatSnapshot[]): { ships: BattleSide; groundUnits: number } {
  const ships: BattleSide = {};
  let groundUnits = 0;
  for (const fleet of fleets) {
    groundUnits += fleet.groundUnits;
    for (const [model, count] of Object.entries(fleet.ships)) {
      ships[model] = (ships[model] ?? 0) + count;
    }
  }
  return { ships, groundUnits };
}

function distributeSurvivors(
  fleets: readonly FleetCombatSnapshot[],
  survivors: BattleSide
): Record<string, BattleSide> {
  const result: Record<string, BattleSide> = {};
  for (const fleet of fleets) result[fleet.fleetId] = {};
  for (const model of Object.keys(survivors).sort()) {
    let remaining = survivors[model] ?? 0;
    for (const fleet of [...fleets].sort((a, b) => a.fleetId.localeCompare(b.fleetId))) {
      const available = fleet.ships[model] ?? 0;
      const kept = Math.min(available, remaining);
      if (kept > 0) result[fleet.fleetId]![model] = kept;
      remaining -= kept;
    }
    if (remaining !== 0) throw new Error(`Battle survivors exceed snapshotted fleet count for ${model}`);
  }
  return result;
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function snapshotHash(snapshot: BattleSnapshot): string {
  return createHash("sha256").update(stableJson(snapshot)).digest("hex");
}

export function hashBattleSnapshot(snapshot: BattleSnapshot): string {
  assertSnapshot(snapshot);
  return snapshotHash(snapshot);
}

export function calculateBattle(
  snapshot: BattleSnapshot,
  options: BattleCalculationOptions = {}
): BattleCalculationResult {
  assertSnapshot(snapshot);
  const attackerSide = snapshot.sides[0]!;
  const hostileSides = snapshot.sides.slice(1).filter((side) =>
    side.allianceId === null || side.allianceId !== attackerSide.allianceId
  );
  const attacker = aggregateFleets(attackerSide.fleets);
  const defenderFleets = hostileSides.flatMap((side) => side.fleets);
  const defender = aggregateFleets(defenderFleets);
  const survivorsByFleetId: Record<string, BattleSide> = {};
  let resolution: ReturnType<typeof resolveBattle>;
  let hostileSurvivors: Record<string, BattleSide>;
  let combatKillsByOwner: Record<string, Record<string, number>> | undefined;
  let combatKillsByOwnerAndModel: CombatKillsByOwnerAndModel | undefined;
  if (snapshot.carrierRuleVersion === "slice-carrier-2") {
    const withRewardOwner = (fleet: FleetCombatSnapshot): FleetCombatSnapshot => {
      const rewardOwnerId = options.rewardOwnerByFleetId?.get(fleet.fleetId);
      return rewardOwnerId === undefined ? fleet : { ...fleet, rewardOwnerId };
    };
    const attackerFleets = attackerSide.fleets.map(withRewardOwner);
    const attributedDefenderFleets = defenderFleets.map(withRewardOwner);
    const shipPhase = resolveCarrierBattleShipPhase({
      ruleVersion: snapshot.ruleVersion,
      carrierRuleVersion: snapshot.carrierRuleVersion,
      seed: snapshot.seed,
      attackerFleets,
      defenderFleets: attributedDefenderFleets,
      groundAttack: attacker.groundUnits,
      groundDefense: defender.groundUnits,
      defenderDefensePpm: snapshot.defenderDefensePpm
    });
    combatKillsByOwner = shipPhase.combatKillsByOwner;
    combatKillsByOwnerAndModel = shipPhase.combatKillsByOwnerAndModel;
    let state: BattlePhaseState = shipPhase.commit.state;
    const retainedDefenderShips: BattleSide = {};
    for (const fleet of defenderFleets.filter((fleet) => fleet.mothershipDefensePpm !== undefined)) {
      for (const [model, count] of Object.entries(shipPhase.survivorsByFleetId[fleet.fleetId] ?? {})) {
        retainedDefenderShips[model] = (retainedDefenderShips[model] ?? 0) + count;
      }
    }
    const phases = [shipPhase.commit.phase];
    let occupied = false;
    for (const phase of ["bombardment", "ground", "occupation"] as const) {
      const committed = resolveBattlePhase({
        ruleVersion: snapshot.ruleVersion,
        seed: snapshot.seed,
        phase,
        retainedDefenderShips,
        ...state
      });
      phases.push(committed.phase);
      state = committed.state;
      occupied = committed.occupied;
    }
    resolution = {
      ruleVersion: snapshot.ruleVersion,
      seed: snapshot.seed,
      attackerBefore: attacker.ships,
      attackerAfter: state.attacker,
      defenderBefore: defender.ships,
      defenderAfter: state.defender,
      groundAttackBefore: attacker.groundUnits,
      groundAttackAfter: state.groundAttack,
      groundDefenseBefore: defender.groundUnits,
      groundDefenseAfter: state.groundDefense,
      spaceWinner: state.spaceWinner!,
      occupied,
      phases
    };
    Object.assign(survivorsByFleetId, Object.fromEntries(attackerSide.fleets.map((fleet) => [
      fleet.fleetId, shipPhase.survivorsByFleetId[fleet.fleetId] ?? {}
    ])));
    hostileSurvivors = Object.fromEntries(defenderFleets.map((fleet) => [
      fleet.fleetId,
      occupied && !usesCombatOnlyCasualties(snapshot.ruleVersion) && fleet.mothershipDefensePpm === undefined ? {} : shipPhase.survivorsByFleetId[fleet.fleetId] ?? {}
    ]));
  } else {
    resolution = resolveBattle({
      ruleVersion: snapshot.ruleVersion,
      seed: snapshot.seed,
      attacker: attacker.ships,
      defender: defender.ships,
      groundAttack: attacker.groundUnits,
      groundDefense: defender.groundUnits,
      defenderDefensePpm: snapshot.defenderDefensePpm
    });
    Object.assign(survivorsByFleetId, distributeSurvivors(attackerSide.fleets, resolution.attackerAfter));
    hostileSurvivors = distributeSurvivors(defenderFleets, resolution.defenderAfter);
  }
  const destroyedCarrierIds = [
    ...attackerSide.fleets
      .filter((fleet) => fleet.carrierId && carrierDestroyed({
        ruleVersion: snapshot.ruleVersion,
        seed: snapshot.seed,
        participantId: fleet.fleetId,
        side: "attacker",
        spaceWinner: resolution.spaceWinner,
        carrierLevel: fleet.carrierLevel ?? 0,
        carrierModel: fleet.carrierModel,
        shipsBefore: fleet.ships,
        shipsAfter: survivorsByFleetId[fleet.fleetId] ?? {},
        pve: snapshot.pve
      }))
      .map((fleet) => fleet.carrierId!),
    ...defenderFleets
      .filter((fleet) => fleet.carrierId && carrierDestroyed({
        ruleVersion: snapshot.ruleVersion,
        seed: snapshot.seed,
        participantId: fleet.fleetId,
        side: "defender",
        spaceWinner: resolution.spaceWinner,
        carrierLevel: fleet.carrierLevel ?? 0,
        carrierModel: fleet.carrierModel,
        shipsBefore: fleet.ships,
        shipsAfter: hostileSurvivors[fleet.fleetId] ?? {},
        pve: snapshot.pve
      }))
      .map((fleet) => fleet.carrierId!)
  ];
  for (const side of snapshot.sides.slice(1)) {
    const isHostile = hostileSides.includes(side);
    Object.assign(survivorsByFleetId, isHostile
      ? Object.fromEntries(side.fleets.map((fleet) => [fleet.fleetId, hostileSurvivors[fleet.fleetId] ?? {}]))
      : Object.fromEntries(side.fleets.map((fleet) => [fleet.fleetId, { ...fleet.ships }])));
  }
  if (usesCombatOnlyCasualties(snapshot.ruleVersion)) {
    for (const fleet of [...attackerSide.fleets, ...defenderFleets]) {
      if (fleet.carrierId && destroyedCarrierIds.includes(fleet.carrierId)) survivorsByFleetId[fleet.fleetId] = {};
    }
  }
  return {
    snapshotHash: snapshotHash(snapshot),
    phases: resolution.phases,
    survivorsByFleetId,
    destroyedCarrierIds,
    ...(combatKillsByOwner ? { combatKillsByOwner } : {}),
    ...(combatKillsByOwnerAndModel ? { combatKillsByOwnerAndModel } : {}),
    occupied: resolution.occupied
  };
}
