import { slicePlanetBaseV3Rules } from "./slice-planet-base-3.js";

const scanningArrayCosts = [...slicePlanetBaseV3Rules.costsByTargetLevel.scanningArray];
scanningArrayCosts[5] = { metal: 0, gas: 22_800, crystal: 11_400 };
const scanningArrayDurations = Array.from({ length: scanningArrayCosts.length }, () => null as number | null);
scanningArrayDurations[5] = 4 * 60 * 60_000 + 45 * 60_000;

/** v4 replaces the measured scanning-array level 5 -> 6 quote only. */
export const slicePlanetBaseV4Rules = {
  ...slicePlanetBaseV3Rules,
  ruleVersion: "slice-planet-base-4",
  costsByTargetLevel: {
    ...slicePlanetBaseV3Rules.costsByTargetLevel,
    scanningArray: scanningArrayCosts
  },
  durationOverridesByTargetLevel: {
    scanningArray: scanningArrayDurations
  },
  provenance: {
    ...slicePlanetBaseV3Rules.provenance,
    scanningArrayUpgrade56: "reported"
  }
} as const;
