export const MOTHERSHIP_MODULE_TYPES = [
  "core",
  "harbor",
  "shield",
  "defenseSupport",
  "blueprintResearch"
] as const;

export type MothershipModuleType = (typeof MOTHERSHIP_MODULE_TYPES)[number];

export const mothershipRules = {
  ruleVersion: "slice-mothership-2",
  maximumLevel: 20,
  voluntaryJumpCooldownMs: 24 * 60 * 60_000,
  harborPostureTransitionMs: 15 * 60_000,
  shieldPreparationMs: 60 * 60_000,
  shieldPreparationReductionPerLevelMs: 2 * 60_000,
  shieldMaximumActiveMs: 8 * 60 * 60_000,
  shieldCooldownMs: 8 * 60 * 60_000,
  recoveryProtectionMs: 8 * 60 * 60_000,
  forcedReturnSpeedMultiplier: 5,
  battlePhaseIntervalMs: 2_000,
  recoveryExclusionRadius: 1_500,
  recoveryExclusionDurationMs: 72 * 60 * 60_000,
  harborCapacity: { quadratic: 2, linear: 6, constant: 4 },
  defenseSupportPpmPerLevel: 20_000,
  blueprintDurationReductionPpmPerLevel: 25_000,
  blueprintQueues: [
    { minimumLevel: 1, count: 1 },
    { minimumLevel: 10, count: 2 },
    { minimumLevel: 20, count: 3 }
  ],
  blueprintMinimumModuleLevel: {
    fighterMk2Blueprint: 1,
    bomberMk2Blueprint: 1,
    interceptorMk2Blueprint: 1,
    freighterMk2Blueprint: 1,
    carrierMk2Blueprint: 1,
    fighterMk3Blueprint: 10,
    bomberMk3Blueprint: 10,
    interceptorMk3Blueprint: 10,
    carrierMk3Blueprint: 10
  },
  refit: {
    core: { metal: 400, gas: 300, crystal: 200, durationSeconds: 120, godstones: "all" },
    harbor: { metal: 300, gas: 180, crystal: 100, durationSeconds: 90, godstones: "yellowGodstone" },
    shield: { metal: 250, gas: 250, crystal: 200, durationSeconds: 120, godstones: "blueGodstone" },
    defenseSupport: { metal: 350, gas: 200, crystal: 150, durationSeconds: 120, godstones: "redGodstone" },
    blueprintResearch: { metal: 200, gas: 300, crystal: 350, durationSeconds: 150, godstones: "blueGodstone" }
  },
  carrierBaseBerthCost: { "MK 1": 2, "MK 2": 3, "MK 3": 4, "MK 4": 5 },
  unknownCarrierBaseBerthCost: 5
} as const;
