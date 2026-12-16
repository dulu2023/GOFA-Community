import {
  candidateCostsByTargetLevel,
  slicePlanetBaseV2Rules
} from "./slice-planet-base-2.js";
import {
  tradeCenterCapacityAtLevelV3
} from "./slice-economy-3.js";

const {
  capacityByTotalTradeCenterLevel: legacyCapacityByTotalTradeCenterLevel,
  baseCapacity: legacyBaseCapacity,
  ...v3BaseRules
} = slicePlanetBaseV2Rules;
void legacyCapacityByTotalTradeCenterLevel;
void legacyBaseCapacity;

/**
 * v3 assumption layer for building economy inputs that the supplied original
 * material does not specify. Every value is inherited from the audited v2
 * candidate so it can be replaced without changing v3 consumers.
 */
export const slicePlanetBaseV3Rules = {
  ...v3BaseRules,
  ruleVersion: "slice-planet-base-3",
  costsByTargetLevel: candidateCostsByTargetLevel,
  capacityByTradeCenterLevel: Array.from(
    { length: 21 },
    (_, level) => tradeCenterCapacityAtLevelV3(level)
  ),
  planetaryStorageCapacityPpmByLevel: Array.from(
    { length: 11 },
    (_, level) => 10_000 + level * 1_000
  ),
  provenance: {
    buildingCosts: "assumption",
    buildingDurations: "assumption",
    source: "slice-planet-base-2"
  }
} as const;
