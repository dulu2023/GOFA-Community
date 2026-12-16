import { slicePlanetBaseRules } from "./slice-planet-base-1.js";
import { slicePlanetBaseV4Rules } from "./slice-planet-base-4.js";

/**
 * Fortress levels 1–20 are confirmed by the user and original building views.
 * Missing upgrade economics are explicitly reconstructed, not original values:
 * level 1 keeps the historical quote; levels 2–20 reuse the v1 1.55 cost curve,
 * with zero metal and gas:crystal 1:2 inspired by the observed upgrade view.
 * Durations retain the existing 30-minute base and 1.35 progression.
 * See docs/research/2026-09-14-citadel-level-economy-reconstruction.md.
 * Earlier rule objects/tables remain untouched for receipt/job replay.
 */
export const slicePlanetBaseV5Rules = {
  ...slicePlanetBaseV4Rules,
  ruleVersion: "slice-planet-base-5",
  costsByTargetLevel: {
    ...slicePlanetBaseV4Rules.costsByTargetLevel,
    citadelRelicCenter: Array.from({ length: 20 }, (_, index) => {
      if (index === 0) return { ...slicePlanetBaseV4Rules.costsByTargetLevel.citadelRelicCenter[0]! };
      const multiplier = slicePlanetBaseRules.levelCostPpm[index]! / 10_000;
      return { metal: 0, gas: Math.ceil(500 * multiplier), crystal: Math.ceil(1_000 * multiplier) };
    })
  },
  provenance: {
    ...slicePlanetBaseV4Rules.provenance,
    citadelLevelCap: "user-confirmed-20",
    citadelUpgradeCosts: "reconstructed-v1-progression-not-original",
    citadelUpgradeDurations: "reconstructed-inherited-v1-not-original",
    citadelEvidence: "2026-09-14-citadel-level-economy-reconstruction.md"
  }
} as const;
