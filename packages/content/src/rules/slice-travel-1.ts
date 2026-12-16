export const travelRules = {
  ruleVersion: "slice-travel-1",
  localBaseMs: 30_000,
  localPerOrbitMs: 15_000,
  spaceLocalMs: 60_000,
  normalBaseMs: 8 * 60_000,
  normalPerDistanceUnitMs: 22 * 60_000 / Math.hypot(1000, 600),
  jumpSpeedMultiplier: 5
} as const;
