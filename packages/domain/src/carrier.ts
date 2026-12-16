import type { Fleet } from "@gofa/contracts";
import { carrierRules, type CarrierModel } from "@gofa/content/carrier-rules";
import { getShipDefinition, type ShipDefinition } from "@gofa/content/entity-catalog";
import { applyCommanderMultiplier } from "./commander-skills.js";

export type { CarrierModel } from "@gofa/content/carrier-rules";

export type CarrierGodstoneType = "redGodstone" | "yellowGodstone" | "blueGodstone";

const BASE_MULTIPLIER_PPM = 1_000_000;
type CombatShipRole = Extract<ShipDefinition["role"], "fighter" | "bomber" | "interceptor">;

export type CarrierStats = {
  ruleVersion: "slice-carrier-1" | "slice-carrier-2";
  model: CarrierModel;
  level: number;
  godstoneType: CarrierGodstoneType | null;
  hangarCapacity: number;
  speed: number;
  travelDurationPpm: number;
  attackPpmByShipRole: Partial<Record<CombatShipRole, number>>;
  defensePpmByShipRole: Partial<Record<CombatShipRole, number>>;
  effectBonusPpm: number;
  effectEvidence: string;
};

function assertCarrierLevel(level: number): void {
  if (!Number.isInteger(level) || level < 0 || level > carrierRules.maximumLevel) {
    throw new RangeError(`Carrier level must be an integer from 0 to ${carrierRules.maximumLevel}`);
  }
}

function assertShipCounts(ships: Readonly<Record<string, number>>): void {
  for (const count of Object.values(ships)) {
    if (!Number.isInteger(count) || count < 0) {
      throw new RangeError("Ship count must be a non-negative integer");
    }
  }
}

export function carrierHangarCapacity(model: CarrierModel, level: number): number {
  assertCarrierLevel(level);
  const rules = carrierRules.models[model];
  return rules.baseHangar + rules.hangarPerLevel * level;
}

/** Original upgrade quotes charge one godstone per target level. */
export function carrierUpgradeGodstoneCost(targetLevel: number): number {
  assertCarrierLevel(targetLevel);
  if (targetLevel === 0) throw new RangeError("Upgrade target level must be positive");
  return targetLevel;
}

function reconstructedBonusPpm(maximumBonusPpm: number, level: number): number {
  assertCarrierLevel(level);
  return Math.floor(maximumBonusPpm * level / carrierRules.maximumLevel);
}

export function resolveCarrierStats(input: {
  ruleVersion: "slice-carrier-1" | "slice-carrier-2";
  model: CarrierModel;
  level: number;
  godstoneType: CarrierGodstoneType | null;
}): CarrierStats {
  assertCarrierLevel(input.level);
  const modelRules = carrierRules.models[input.model];
  const hangarCapacity = modelRules.baseHangar + modelRules.hangarPerLevel * input.level;
  if (input.ruleVersion === "slice-carrier-1") return {
    ...input,
    hangarCapacity,
    speed: carrierRules.referenceSpeed,
    travelDurationPpm: BASE_MULTIPLIER_PPM,
    attackPpmByShipRole: {},
    defensePpmByShipRole: {},
    effectBonusPpm: 0,
    effectEvidence: "legacy-no-color-effect"
  };
  const effect = input.godstoneType === null ? null : modelRules.effectsAtMaximum[input.godstoneType];
  const bonusPpm = effect ? reconstructedBonusPpm(effect.bonusPpm, input.level) : 0;
  const speed = input.godstoneType === "yellowGodstone"
    ? Math.round(modelRules.baseSpeed * (BASE_MULTIPLIER_PPM + bonusPpm) / BASE_MULTIPLIER_PPM)
    : modelRules.baseSpeed;
  return {
    ...input,
    hangarCapacity,
    speed,
    travelDurationPpm: Math.ceil(carrierRules.referenceSpeed * BASE_MULTIPLIER_PPM / speed),
    attackPpmByShipRole: input.godstoneType === "redGodstone"
      ? { fighter: BASE_MULTIPLIER_PPM + bonusPpm, bomber: BASE_MULTIPLIER_PPM + bonusPpm }
      : {},
    defensePpmByShipRole: input.godstoneType === "blueGodstone"
      ? { fighter: BASE_MULTIPLIER_PPM + bonusPpm, interceptor: BASE_MULTIPLIER_PPM + bonusPpm }
      : {},
    effectBonusPpm: bonusPpm,
    effectEvidence: effect?.evidence ?? "none"
  };
}

export function carrierSpeed(
  model: CarrierModel,
  level: number,
  godstoneType: CarrierGodstoneType | null
): number {
  return resolveCarrierStats({ ruleVersion: "slice-carrier-2", model, level, godstoneType }).speed;
}

export function carrierTravelDurationPpm(
  model: CarrierModel,
  level: number,
  godstoneType: CarrierGodstoneType | null
): number {
  return resolveCarrierStats({ ruleVersion: "slice-carrier-2", model, level, godstoneType }).travelDurationPpm;
}

export function carrierAttackMultiplierPpm(
  model: CarrierModel,
  shipModel: string,
  level: number,
  godstoneType: CarrierGodstoneType | null
): number {
  const role = getShipDefinition(shipModel).role as CombatShipRole;
  return resolveCarrierStats({ ruleVersion: "slice-carrier-2", model, level, godstoneType })
    .attackPpmByShipRole[role] ?? BASE_MULTIPLIER_PPM;
}

export function carrierDefenseMultiplierPpm(
  model: CarrierModel,
  shipModel: string,
  level: number,
  godstoneType: CarrierGodstoneType | null
): number {
  const role = getShipDefinition(shipModel).role as CombatShipRole;
  return resolveCarrierStats({ ruleVersion: "slice-carrier-2", model, level, godstoneType })
    .defensePpmByShipRole[role] ?? BASE_MULTIPLIER_PPM;
}

export function fleetHangarLoad(ships: Readonly<Record<string, number>>): number {
  assertShipCounts(ships);
  return Object.values(ships).reduce((sum, count) => sum + count, 0);
}

export function fleetTonnageCapacity(ships: Readonly<Record<string, number>>): number {
  assertShipCounts(ships);
  return carrierRules.baseTonnage
    + (ships.freighterMk1 ?? 0) * carrierRules.freighterTonnage.freighterMk1
    + (ships.freighterMk2 ?? 0) * carrierRules.freighterTonnage.freighterMk2;
}

export function effectiveFleetTonnageCapacity(
  baseTonnage: number,
  cargoTonnageMultiplierPpm: number
): number {
  return applyCommanderMultiplier(baseTonnage, cargoTonnageMultiplierPpm);
}

export function spyDroneTonnage(count: number | undefined): number {
  const drones = count ?? 0;
  if (!Number.isInteger(drones) || drones < 0) throw new RangeError("Spy drone count must be a non-negative integer");
  return drones;
}

export function fleetTonnageLoad(input: Pick<Fleet, "troops" | "cargo"> & { spyDrones?: number }): number {
  return input.troops + input.cargo.metal + input.cargo.gas + input.cargo.crystal + spyDroneTonnage(input.spyDrones);
}

export function availableTonnageCapacity(
  input: Pick<Fleet, "cargoCapacity" | "troops" | "cargo"> & { spyDrones?: number }
): number {
  return Math.max(0, input.cargoCapacity - fleetTonnageLoad(input));
}
