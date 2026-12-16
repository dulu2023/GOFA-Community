import {
  calculatePlanetProduction,
  getPlanetBuildingDefinition,
  type PlanetBaseResources,
  type PlanetStructure
} from "./planet-base.js";

export type ExtractorLevels = {
  metal: readonly number[];
  gas: readonly number[];
  crystal: readonly number[];
};

export type ResourceBallEconomySimulation = {
  slots: number;
  extractorSlots: number;
  occupiedNonExtractorSlots: number;
  usedSlots: number;
  freeSlots: number;
  structures: readonly PlanetStructure[];
  productionPerHour: PlanetBaseResources;
};

const extractorDefinitions = [
  ["metal", "metalExtractor"],
  ["gas", "gasExtractor"],
  ["crystal", "crystalExtractor"]
] as const;

export function simulateResourceBallEconomy(input: {
  slots: number;
  occupiedNonExtractorSlots?: number;
  extractorLevels: ExtractorLevels;
  abundance: PlanetBaseResources;
  speciesEfficiencyPpm: PlanetBaseResources;
}): ResourceBallEconomySimulation {
  if (!Number.isInteger(input.slots) || input.slots < 1) {
    throw new RangeError("Resource ball slots must be a positive integer");
  }

  const occupiedNonExtractorSlots = input.occupiedNonExtractorSlots ?? 0;
  if (!Number.isInteger(occupiedNonExtractorSlots) || occupiedNonExtractorSlots < 0) {
    throw new RangeError("Non-extractor occupied slots must be a non-negative integer");
  }
  const extractorSlots = extractorDefinitions.reduce(
    (total, [resource]) => total + input.extractorLevels[resource].length,
    0
  );
  const usedSlots = extractorSlots + occupiedNonExtractorSlots;
  if (usedSlots > input.slots) {
    throw new RangeError("Extractor buildings exceed available slots");
  }

  const structures: PlanetStructure[] = [];
  let slotIndex = 0;
  for (const [resource, type] of extractorDefinitions) {
    const maxLevel = getPlanetBuildingDefinition(type).maxLevel;
    for (const [index, level] of input.extractorLevels[resource].entries()) {
      if (!Number.isInteger(level) || level < 1 || level > maxLevel) {
        throw new RangeError(`Extractor level for ${resource} is outside the building catalog`);
      }
      structures.push({
        id: `resource-ball-${resource}-${index + 1}`,
        type,
        level,
        slotIndex: slotIndex++
      });
    }
  }

  return {
    slots: input.slots,
    extractorSlots,
    occupiedNonExtractorSlots,
    usedSlots,
    freeSlots: input.slots - usedSlots,
    structures,
    productionPerHour: calculatePlanetProduction({
      structures,
      abundance: input.abundance,
      speciesEfficiencyPpm: input.speciesEfficiencyPpm
    })
  };
}
