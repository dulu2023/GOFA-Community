import type { PlanetType, PlayerSpecies } from "./slice-planet-base-1.js";

export const RESOURCE_KEYS = ["metal", "gas", "crystal"] as const;
export type ResourceKey = (typeof RESOURCE_KEYS)[number];

export type ResourceVector = Readonly<Record<ResourceKey, number>>;

export type ResourceEconomyRuleVersion =
  | "slice-economy-1"
  | "slice-economy-2"
  | "economy-v2-candidate-1"
  | "slice-economy-3";

export type ResourceQuote = {
  resourceVector: ResourceVector;
  durationMs: number | null;
  durationKnown: boolean;
  ruleVersion: "slice-economy-3";
};

export type ResourceQuoteInput = Omit<ResourceQuote, "ruleVersion">;

export const HISTORICAL_TECHNOLOGY_LEVEL_CAP = 10;

/**
 * The source workbook reports cumulative extractor multipliers through level
 * 10. Levels 11-20 are derived from the tutorial's +0.2/+0.1 marginal steps.
 */
export const EXTRACTOR_MARGINAL_MULTIPLIER_PPM_BY_LEVEL = [
  10_000, 10_000, 10_000,
  6_000, 6_000, 6_000,
  3_000, 3_000, 3_000, 3_000,
  2_000, 2_000, 2_000, 2_000, 2_000,
  1_000, 1_000, 1_000, 1_000, 1_000
] as const;

export const PLANETARY_STORAGE_CAPACITY_PPM_BY_LEVEL = Array.from(
  { length: HISTORICAL_TECHNOLOGY_LEVEL_CAP + 1 },
  (_, level) => 10_000 + level * 1_000
) as readonly number[];

export const HEADQUARTERS_CAPACITY_PER_LEVEL = Array.from(
  { length: 20 },
  (_, index) => index < 8 ? 25_000 : 50_000
) as readonly number[];

export const TRADE_CENTER_CAPACITY_PER_LEVEL_SQUARED_V3 = 4_000;
export const RESOURCE_SPECIALIST_PRODUCTION_PPM_PER_LEVEL_V3 = 50_000;
export const STORAGE_SPECIALIST_CAPACITY_PPM_PER_LEVEL_V3 = 50_000;
const COMMANDER_MULTIPLIER_DENOMINATOR = 1_000_000;

export const RESOURCE_SPECIES_BONUS_PPM_V3: Readonly<
  Record<PlanetType, Readonly<Record<PlayerSpecies, 10_000 | 11_000 | 12_000>>>
> = {
  oceanic: { terran: 12_000, nivelian: 10_000, vossk: 10_000 },
  icy: { terran: 10_000, nivelian: 12_000, vossk: 10_000 },
  volcanic: { terran: 10_000, nivelian: 10_000, vossk: 12_000 },
  rocky: { terran: 11_000, nivelian: 11_000, vossk: 10_000 },
  desert: { terran: 11_000, nivelian: 10_000, vossk: 11_000 },
  jungle: { terran: 10_000, nivelian: 11_000, vossk: 11_000 },
  citadel: { terran: 12_000, nivelian: 12_000, vossk: 12_000 }
};

export function resourceSpeciesBonusV3Ppm(
  planetType: PlanetType,
  species: PlayerSpecies
): 10_000 | 11_000 | 12_000 {
  return RESOURCE_SPECIES_BONUS_PPM_V3[planetType][species];
}

export function tradeCenterCapacityAtLevelV3(level: number): number {
  if (!Number.isInteger(level) || level < 0 || level > 20) {
    throw new RangeError("Trade-center level must be between 0 and 20");
  }
  return TRADE_CENTER_CAPACITY_PER_LEVEL_SQUARED_V3 * level ** 2;
}

export function storageSpecialistMultiplierV3Ppm(level: number): number {
  if (!Number.isInteger(level) || level < 0 || level > HISTORICAL_TECHNOLOGY_LEVEL_CAP) {
    throw new RangeError(`Storage Specialist level must be between 0 and ${HISTORICAL_TECHNOLOGY_LEVEL_CAP}`);
  }
  return COMMANDER_MULTIPLIER_DENOMINATOR
    + level * STORAGE_SPECIALIST_CAPACITY_PPM_PER_LEVEL_V3;
}

export function resourceSpecialistMultiplierV3Ppm(level: number): number {
  if (!Number.isInteger(level) || level < 0 || level > HISTORICAL_TECHNOLOGY_LEVEL_CAP) {
    throw new RangeError(`Resource Specialist level must be between 0 and ${HISTORICAL_TECHNOLOGY_LEVEL_CAP}`);
  }
  return COMMANDER_MULTIPLIER_DENOMINATOR
    + level * RESOURCE_SPECIALIST_PRODUCTION_PPM_PER_LEVEL_V3;
}

export function extractorCumulativeMultiplierV3Ppm(level: number): number {
  if (!Number.isInteger(level) || level < 1 || level > EXTRACTOR_MARGINAL_MULTIPLIER_PPM_BY_LEVEL.length) {
    throw new RangeError("Extractor level must be between 1 and 20");
  }
  return EXTRACTOR_MARGINAL_MULTIPLIER_PPM_BY_LEVEL
    .slice(0, level)
    .reduce((sum, multiplier) => sum + multiplier, 0);
}

export function headquartersCapacityAtLevel(level: number): number {
  if (!Number.isInteger(level) || level < 0 || level > HEADQUARTERS_CAPACITY_PER_LEVEL.length) {
    throw new RangeError("Headquarters level must be between 0 and 20");
  }
  return HEADQUARTERS_CAPACITY_PER_LEVEL
    .slice(0, level)
    .reduce((sum, capacity) => sum + capacity, 0);
}

export function resourceTechnologyMultiplierPpm(level: number): number {
  if (!Number.isInteger(level) || level < 0 || level > HISTORICAL_TECHNOLOGY_LEVEL_CAP) {
    throw new RangeError(`Resource technology level must be between 0 and ${HISTORICAL_TECHNOLOGY_LEVEL_CAP}`);
  }
  return 10_000 + level * 1_000;
}

function validateResourceStars(resourceStars: ResourceVector): void {
  for (const resource of RESOURCE_KEYS) {
    const value = resourceStars[resource];
    if (!Number.isFinite(value) || value <= 0 || !Number.isInteger(value * 2)) {
      throw new RangeError(`Resource star for ${resource} must be a positive whole or half star`);
    }
  }
}

function validateMultiplier(value: number, label: string, minimum: number): void {
  if (!Number.isSafeInteger(value) || value < minimum) {
    throw new RangeError(`${label} must be an integer multiplier`);
  }
}

export function calculateEconomyV3Production(input: {
  resourceStars: ResourceVector;
  extractorLevels: Readonly<Record<ResourceKey, readonly number[]>>;
  speciesBonusPpm: ResourceVector;
  resourceSkillPpm: ResourceVector;
  resourceTechnologyLevel: Readonly<Record<ResourceKey, number>>;
}): ResourceVector {
  validateResourceStars(input.resourceStars);
  const returnResource = { metal: 0, gas: 0, crystal: 0 };
  for (const resource of RESOURCE_KEYS) {
    validateMultiplier(input.speciesBonusPpm[resource], `speciesBonusPpm.${resource}`, 1);
    validateMultiplier(input.resourceSkillPpm[resource], `resourceSkillPpm.${resource}`, 1);
    const technologyLevel = input.resourceTechnologyLevel[resource];
    const extractorLevels = input.extractorLevels[resource];
    const buildingMultiplierPpm = extractorLevels.length === 0
      ? 10_000
      : (() => {
          const multipliers = extractorLevels.map(extractorCumulativeMultiplierV3Ppm);
          // Mixed-level reconstruction: retain the strongest implicit baseline.
          // Averaging it made a new low-level extractor reduce total production.
          // Equal-level layouts retain the published (count + 1) anchor.
          return multipliers.reduce((sum, multiplier) => sum + multiplier, 0)
            + Math.max(...multipliers);
        })();
    const production = 200
      * input.resourceStars[resource]
      * buildingMultiplierPpm / 10_000
      * input.speciesBonusPpm[resource] / 10_000
      * input.resourceSkillPpm[resource] / 1_000_000
      * resourceTechnologyMultiplierPpm(technologyLevel) / 10_000;
    returnResource[resource] = Math.floor(production);
  }
  return returnResource;
}

export function calculateEconomyV3Capacity(input: {
  headquartersLevel: number;
  tradeCenterLevels: readonly number[];
  storageTechnologyLevel: number;
  storageSpecialistLevel?: number;
}): ResourceVector {
  const storageTechnologyPpm = PLANETARY_STORAGE_CAPACITY_PPM_BY_LEVEL[input.storageTechnologyLevel];
  if (storageTechnologyPpm === undefined) {
    throw new RangeError("Storage technology level is outside the v3 capacity table");
  }
  const tradeCenterCapacity = input.tradeCenterLevels
    .reduce((sum, level) => sum + tradeCenterCapacityAtLevelV3(level), 0);
  const storageSpecialistPpm = storageSpecialistMultiplierV3Ppm(input.storageSpecialistLevel ?? 0);
  const rawCapacity = (headquartersCapacityAtLevel(input.headquartersLevel)
      + tradeCenterCapacity)
    * storageTechnologyPpm / 10_000
    * storageSpecialistPpm / COMMANDER_MULTIPLIER_DENOMINATOR;
  const capacity = Math.floor(rawCapacity);
  return { metal: capacity, gas: capacity, crystal: capacity };
}

function assertResourceVector(vector: ResourceVector): void {
  for (const resource of RESOURCE_KEYS) {
    const value = vector[resource];
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new RangeError(`Resource vector values must be non-negative integer: ${resource}`);
    }
  }
}

export function createResourceQuote(input: ResourceQuoteInput): ResourceQuote {
  assertResourceVector(input.resourceVector);
  if (input.durationKnown) {
    if (input.durationMs === null
      || !Number.isSafeInteger(input.durationMs)
      || input.durationMs < 0) {
      throw new RangeError("Known duration must be a non-negative integer");
    }
  } else if (input.durationMs !== null) {
    throw new RangeError("Unknown duration must be null");
  }
  return {
    resourceVector: input.resourceVector,
    durationMs: input.durationMs,
    durationKnown: input.durationKnown,
    ruleVersion: "slice-economy-3"
  };
}

export const sliceEconomyV3Rules = {
  ruleVersion: "slice-economy-3",
  resourceKeys: RESOURCE_KEYS,
  provenance: {
    production: {
      speciesBonus: "reported",
      mixedLevelBaseline: "reconstructed-maximum-20260919"
    },
    storage: {
      blitzScenario: "reported",
      exactAnchorArithmetic: "derived",
      tradeCenterCurve: "assumption"
    }
  },
  technologyCaps: {
    maximum: HISTORICAL_TECHNOLOGY_LEVEL_CAP
  },
  technologyEffects: {
    metalExtraction: { kind: "production", resource: "metal", ppmPerLevel: 1_000 },
    gasExtraction: { kind: "production", resource: "gas", ppmPerLevel: 1_000 },
    crystalExtraction: { kind: "production", resource: "crystal", ppmPerLevel: 1_000 },
    planetaryStorage: { kind: "capacity", ppmPerLevel: 1_000 }
  },
  production: {
    extractorMarginalMultiplierPpmByLevel: EXTRACTOR_MARGINAL_MULTIPLIER_PPM_BY_LEVEL,
    resourceSpecialistProductionPpmPerLevel: RESOURCE_SPECIALIST_PRODUCTION_PPM_PER_LEVEL_V3
  },
  storage: {
    tradeCenterCapacityPerLevelSquared: TRADE_CENTER_CAPACITY_PER_LEVEL_SQUARED_V3,
    planetaryStorageCapacityPpmByLevel: PLANETARY_STORAGE_CAPACITY_PPM_BY_LEVEL,
    headquartersCapacityPerLevel: HEADQUARTERS_CAPACITY_PER_LEVEL,
    storageSpecialistCapacityPpmPerLevel: STORAGE_SPECIALIST_CAPACITY_PPM_PER_LEVEL_V3
  },
  standardAnchor: {
    slots: 12,
    headquartersLevel: 20,
    laboratoryLevel: 20,
    tradeCenterLevel: 20,
    tradeCenterCount: 2,
    extractorCount: 8,
    extractorLevel: 20,
    extractorMultiplierPpm: 75_000,
    resourceAbundance: 5,
    planetEfficiency: 10,
    extractionTechnologyLevel: HISTORICAL_TECHNOLOGY_LEVEL_CAP,
    storageTechnologyLevel: HISTORICAL_TECHNOLOGY_LEVEL_CAP,
    headquartersCapacity: 800_000
  },
  blitzAnchor: {
    slots: 12,
    headquartersLevel: 20,
    laboratoryLevel: 20,
    radarLevel: 20,
    tradeCenterLevel: 20,
    tradeCenterCount: 9,
    storageTechnologyLevel: HISTORICAL_TECHNOLOGY_LEVEL_CAP,
    storageSpecialistLevel: HISTORICAL_TECHNOLOGY_LEVEL_CAP,
    capacity: 45_600_000
  }
} as const;
