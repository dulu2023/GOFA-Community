import { applyCommanderMultiplier } from "./commander-skills.js";
import {
  calculatePlanetStructureModifiers,
  type PlanetTechnologyLevels
} from "./structure-functions.js";
import type { PlanetBaseResources } from "./planet-base.js";
import type { ResourceBallEconomySimulation } from "./resource-ball-economy.js";

export type HistoricalResourceTechnology =
  | "siloTechnology"
  | "metalExtraction"
  | "gasExtraction"
  | "crystalExtraction";

export type HistoricalResourceTechnologyLevels =
  Partial<Record<HistoricalResourceTechnology, number>>;

export const historicalResourceTechnologyMapping = {
  siloTechnology: "planetaryStorage",
  metalExtraction: "metalExtraction",
  gasExtraction: "gasExtraction",
  crystalExtraction: "crystalExtraction"
} as const satisfies Record<HistoricalResourceTechnology, keyof PlanetTechnologyLevels>;

export type ResourceBallTechnologyShadow = {
  simulation: ResourceBallEconomySimulation;
  mappedTechnologyLevels: PlanetTechnologyLevels;
  resourceProductionModifierPpm: PlanetBaseResources;
  resourceSkillMultiplierPpm: PlanetBaseResources;
  technologyCapacityBonus: number;
  productionPerHour: PlanetBaseResources;
  unmappedHistoricalModifiers: readonly string[];
};

const DEFAULT_MULTIPLIER_PPM = 1_000_000;

function validateLevel(level: number, label: string): void {
  if (!Number.isSafeInteger(level) || level < 0) {
    throw new RangeError(`${label} must be a non-negative technology level`);
  }
}

function validateMultiplier(multiplier: number, resource: keyof PlanetBaseResources): void {
  if (!Number.isSafeInteger(multiplier) || multiplier < 0) {
    throw new RangeError(`Resource skill multiplier for ${resource} must be a non-negative integer multiplier`);
  }
}

export function applyResourceBallTechnologyShadow(input: {
  simulation: ResourceBallEconomySimulation;
  historicalTechnologies?: HistoricalResourceTechnologyLevels;
  resourceSkillMultiplierPpm?: PlanetBaseResources;
  unmappedHistoricalModifiers?: readonly string[];
}): ResourceBallTechnologyShadow {
  const mappedTechnologyLevels: PlanetTechnologyLevels = {};
  for (const [historicalType, level] of Object.entries(input.historicalTechnologies ?? {})) {
    if (level === undefined) continue;
    validateLevel(level, historicalType);
    const currentType = historicalResourceTechnologyMapping[historicalType as HistoricalResourceTechnology];
    if (!currentType) {
      throw new RangeError(`Unknown historical resource technology: ${historicalType}`);
    }
    mappedTechnologyLevels[currentType] = level;
  }

  const resourceSkillMultiplierPpm = {
    metal: input.resourceSkillMultiplierPpm?.metal ?? DEFAULT_MULTIPLIER_PPM,
    gas: input.resourceSkillMultiplierPpm?.gas ?? DEFAULT_MULTIPLIER_PPM,
    crystal: input.resourceSkillMultiplierPpm?.crystal ?? DEFAULT_MULTIPLIER_PPM
  };
  for (const resource of ["metal", "gas", "crystal"] as const) {
    validateMultiplier(resourceSkillMultiplierPpm[resource], resource);
  }

  const modifiers = calculatePlanetStructureModifiers({
    structures: input.simulation.structures,
    technologies: mappedTechnologyLevels
  });
  const productionAfterTechnology = {
    metal: Math.floor(
      input.simulation.productionPerHour.metal * modifiers.resourceProductionPpm.metal / 10_000
    ),
    gas: Math.floor(
      input.simulation.productionPerHour.gas * modifiers.resourceProductionPpm.gas / 10_000
    ),
    crystal: Math.floor(
      input.simulation.productionPerHour.crystal * modifiers.resourceProductionPpm.crystal / 10_000
    )
  };
  return {
    simulation: input.simulation,
    mappedTechnologyLevels,
    resourceProductionModifierPpm: modifiers.resourceProductionPpm,
    resourceSkillMultiplierPpm,
    technologyCapacityBonus: modifiers.technologyCapacityBonus,
    productionPerHour: {
      metal: applyCommanderMultiplier(productionAfterTechnology.metal, resourceSkillMultiplierPpm.metal),
      gas: applyCommanderMultiplier(productionAfterTechnology.gas, resourceSkillMultiplierPpm.gas),
      crystal: applyCommanderMultiplier(productionAfterTechnology.crystal, resourceSkillMultiplierPpm.crystal)
    },
    unmappedHistoricalModifiers: [...(input.unmappedHistoricalModifiers ?? [])]
  };
}
