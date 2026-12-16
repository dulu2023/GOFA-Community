export type EconomyV2ResourceVector = {
  metal: number;
  gas: number;
  crystal: number;
};

export type EconomyV2ExtractorLevels = {
  metal: readonly number[];
  gas: readonly number[];
  crystal: readonly number[];
};

export const economyV2CandidateRules = {
  ruleVersion: "economy-v2-candidate-1",
  runtimeRuleVersion: "slice-economy-1",
  // Calibrated against the maxed single-resource 12-slot anchor:
  // HQ20 + lab20 + trade center20 + nine level-20 extractors at abundance 5.
  baseProductionPerHour: 2_500,
  targetRatio: { metal: 4.55, gas: 3.19, crystal: 1 },
  extractorMarginalMultiplierPpmByLevel: [
    10_000, 10_000,
    5_000, 5_000, 5_000, 5_000,
    2_500, 2_500, 2_500, 2_500,
    2_000, 2_000, 2_000, 2_000, 2_000,
    1_000, 1_000, 1_000, 1_000, 1_000
  ] as const
} as const;

const RESOURCE_KEYS = ["metal", "gas", "crystal"] as const;

function validatePpm(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new RangeError(`${label} must be a positive integer ppm`);
  }
}

function validateResourceVector(vector: EconomyV2ResourceVector, label: string): void {
  for (const resource of RESOURCE_KEYS) validatePpm(vector[resource], `${label}.${resource}`);
}

export function extractorCumulativeMultiplierPpm(level: number): number {
  if (!Number.isInteger(level) || level < 1
    || level > economyV2CandidateRules.extractorMarginalMultiplierPpmByLevel.length) {
    throw new RangeError("Extractor level must be between 1 and 20");
  }
  return economyV2CandidateRules.extractorMarginalMultiplierPpmByLevel
    .slice(0, level)
    .reduce((sum, multiplier) => sum + multiplier, 0);
}

function validateResourceStars(resourceStars: EconomyV2ResourceVector): void {
  for (const resource of RESOURCE_KEYS) {
    const value = resourceStars[resource];
    if (!Number.isFinite(value) || value <= 0 || !Number.isInteger(value * 2)) {
      throw new RangeError(`Resource star for ${resource} must be a positive whole or half star`);
    }
  }
}

export function calculateEconomyV2CandidateProduction(input: {
  resourceStars: EconomyV2ResourceVector;
  extractorLevels: EconomyV2ExtractorLevels;
  speciesBonusPpm: EconomyV2ResourceVector;
  resourceSkillPpm: EconomyV2ResourceVector;
  resourceTechnologyPpm: EconomyV2ResourceVector;
  siloTechnologyPpm: EconomyV2ResourceVector;
}): EconomyV2ResourceVector {
  validateResourceStars(input.resourceStars);
  validateResourceVector(input.speciesBonusPpm, "speciesBonusPpm");
  validateResourceVector(input.resourceSkillPpm, "resourceSkillPpm");
  validateResourceVector(input.resourceTechnologyPpm, "resourceTechnologyPpm");
  validateResourceVector(input.siloTechnologyPpm, "siloTechnologyPpm");

  return Object.fromEntries(RESOURCE_KEYS.map((resource) => {
    const buildingMultiplierPpm = input.extractorLevels[resource]
      .reduce((sum, level) => sum + extractorCumulativeMultiplierPpm(level), 0);
    if (buildingMultiplierPpm <= 0) {
      return [resource, 0];
    }
    const production = economyV2CandidateRules.baseProductionPerHour
      * input.resourceStars[resource]
      * buildingMultiplierPpm / 10_000
      * input.speciesBonusPpm[resource] / 10_000
      * input.resourceSkillPpm[resource] / 1_000_000
      * input.resourceTechnologyPpm[resource] / 10_000
      * input.siloTechnologyPpm[resource] / 10_000;
    return [resource, Math.floor(production)];
  })) as EconomyV2ResourceVector;
}

export function normalizeEconomyV2Ratio(input: EconomyV2ResourceVector): EconomyV2ResourceVector {
  if (Object.values(input).some((value) => !Number.isFinite(value) || value <= 0)) {
    throw new RangeError("Economy v2 production values must be positive");
  }
  const round = (value: number) => Math.round(value * 100) / 100;
  return {
    metal: round(input.metal / input.crystal),
    gas: round(input.gas / input.crystal),
    crystal: 1
  };
}
