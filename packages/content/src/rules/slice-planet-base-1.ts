export const STRUCTURE_TYPES = [
  "headquarters", "metalExtractor", "gasExtractor", "crystalExtractor",
  "barracks", "shipyard", "laboratory", "scanningArray",
  "planetaryDefense", "storageTradeCenter", "citadelRelicCenter"
] as const;

export type StructureType = (typeof STRUCTURE_TYPES)[number];

export const PLANET_TYPES = [
  "oceanic", "rocky", "icy", "jungle", "volcanic", "desert", "citadel"
] as const;
export type PlanetType = (typeof PLANET_TYPES)[number];

export const PLAYER_SPECIES = ["terran", "nivelian", "vossk"] as const;
export type PlayerSpecies = (typeof PLAYER_SPECIES)[number];

export type SpeciesAffinityTier = 0 | 1 | 2;

const SPECIES_AFFINITY: Readonly<Record<PlanetType, Readonly<Record<PlayerSpecies, SpeciesAffinityTier>>>> = {
  rocky: { terran: 2, nivelian: 1, vossk: 0 },
  desert: { terran: 2, nivelian: 0, vossk: 1 },
  oceanic: { terran: 1, nivelian: 2, vossk: 0 },
  icy: { terran: 1, nivelian: 2, vossk: 0 },
  jungle: { terran: 0, nivelian: 1, vossk: 2 },
  volcanic: { terran: 1, nivelian: 0, vossk: 2 },
  citadel: { terran: 1, nivelian: 1, vossk: 1 }
};

export function speciesPlanetAffinity(
  planetType: PlanetType,
  species: PlayerSpecies
): { tier: SpeciesAffinityTier; bonusPpm: 10_000 | 11_000 | 12_000 } {
  const tier = SPECIES_AFFINITY[planetType][species];
  return {
    tier,
    bonusPpm: (10_000 + tier * 1_000) as 10_000 | 11_000 | 12_000
  };
}

export const RELIC_PRODUCTION_INTERVAL_MS = 11 * 60 * 60_000;

export function maximumStructureLevel(type: StructureType): number {
  // Presentation/current-state cap. Historical quote tables still cap fortress
  // levels at 1; new upgrade quotes must explicitly select planet-base v5.
  void type;
  return 20;
}

export type ResourceCost = { metal: number; gas: number; crystal: number };

export const baseBuildCost: Record<StructureType, ResourceCost> = {
  headquarters: { metal: 600, gas: 400, crystal: 200 },
  metalExtractor: { metal: 100, gas: 30, crystal: 20 },
  gasExtractor: { metal: 80, gas: 80, crystal: 20 },
  crystalExtractor: { metal: 80, gas: 30, crystal: 90 },
  barracks: { metal: 220, gas: 100, crystal: 60 },
  shipyard: { metal: 320, gas: 220, crystal: 140 },
  laboratory: { metal: 180, gas: 180, crystal: 220 },
  scanningArray: { metal: 160, gas: 220, crystal: 180 },
  planetaryDefense: { metal: 300, gas: 160, crystal: 120 },
  storageTradeCenter: { metal: 180, gas: 120, crystal: 80 },
  citadelRelicCenter: { metal: 500, gas: 500, crystal: 500 }
};

export const baseBuildDurationMs: Record<StructureType, number> = {
  headquarters: 30 * 60_000,
  metalExtractor: 5 * 60_000,
  gasExtractor: 5 * 60_000,
  crystalExtractor: 5 * 60_000,
  barracks: 10 * 60_000,
  shipyard: 15 * 60_000,
  laboratory: 15 * 60_000,
  scanningArray: 12 * 60_000,
  planetaryDefense: 15 * 60_000,
  storageTradeCenter: 8 * 60_000,
  citadelRelicCenter: 30 * 60_000
};

export const slicePlanetBaseRules = {
  ruleVersion: "slice-planet-base-1",
  maximumStructureLevel: 20,
  baseProductionPerHour: 30,
  minimumDistanceEfficiencyPpm: 2_500,
  sameSystemDistanceEfficiencyPpm: 10_000,
  distanceEfficiencyFalloffUnits: 600,
  levelProductionPpm: Array.from({ length: 20 }, (_, index) => (index + 1) * 10_000),
  levelCostPpm: Array.from({ length: 20 }, (_, index) => Math.round(10_000 * 1.55 ** index)),
  levelDurationPpm: Array.from({ length: 20 }, (_, index) => Math.round(10_000 * 1.35 ** index)),
  efficiencyQuotePpm: Array.from({ length: 10 }, (_, index) => 10_000 - index * 500),
  minimumStructureTaskDurationMs: 1_000,
  accelerationCreditsPerMinute: 1,
  constructionCancellationRefundPpm: 7_500,
  removalDurationPpm: 5_000,
  removalRefundPpm: 5_000,
  baseBuildCost,
  baseBuildDurationMs,
  baseCapacity: { metal: 5_000, gas: 5_000, crystal: 5_000 },
  storageCapacityPerLevel: 2_500
} as const;
