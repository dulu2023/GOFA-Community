import { getBuildingDefinitionV2 } from "../entity-catalog.js";
import {
  calculateEconomyV2CandidateProduction,
  type EconomyV2ResourceVector
} from "./economy-v2-candidate-1.js";
import { slicePlanetBaseV2Rules } from "./slice-planet-base-2.js";
import { sliceStructureFunctionRules } from "./slice-structure-function-1.js";

const RESOURCES = ["metal", "gas", "crystal"] as const;
const AUDITED_BUILDINGS = [
  "headquarters", "metalExtractor", "gasExtractor", "crystalExtractor",
  "barracks", "shipyard", "laboratory", "scanningArray", "planetaryDefense",
  "storageTradeCenter"
] as const;

export type EconomyV2ReachabilityRow = {
  headquartersTargetLevel: number;
  tradeCenterLevel: number;
  capacity: EconomyV2ResourceVector;
  maximumCost: EconomyV2ResourceVector;
  pass: boolean;
};

const maximumLaboratoryTechnologyLevel = Math.max(
  ...sliceStructureFunctionRules.laboratory.stages.map((stage) => stage.technologyLevelCap)
);

/**
 * The single-resource full-storage anchor is intentionally explicit so that
 * capacity and production audits cannot silently drift back to a 10-extractor
 * or partially researched layout.
 */
export const standardEconomyV2FullStorageScenario = {
  slots: 12,
  headquartersLevel: slicePlanetBaseV2Rules.maximumStructureLevel,
  laboratoryLevel: slicePlanetBaseV2Rules.maximumStructureLevel,
  tradeCenterLevel: slicePlanetBaseV2Rules.maximumStructureLevel,
  extractorResource: "metal",
  extractorCount: 9,
  extractorLevel: slicePlanetBaseV2Rules.maximumStructureLevel,
  resourceStar: 5,
  planetEfficiency: 10,
  resourceTechnologyLevel: maximumLaboratoryTechnologyLevel,
  storageTechnologyLevel: slicePlanetBaseV2Rules.planetaryStorageCapacityPpmByLevel.length - 1,
  occupiedSlots: 3 + 9
} as const;

function maximumResourceTechnologyPpm(level: number): number {
  return 10_000 + level * sliceStructureFunctionRules.extractionTechnologyPpmPerLevel;
}

export function auditEconomyV2Reachability(
  rules = slicePlanetBaseV2Rules
): EconomyV2ReachabilityRow[] {
  return Array.from({ length: rules.maximumStructureLevel - 1 }, (_, index) => {
    const tradeCenterLevel = index + 1;
    const headquartersTargetLevel = tradeCenterLevel + 1;
    const capacityValue = rules.capacityByTotalTradeCenterLevel[tradeCenterLevel]!;
    const capacity = { metal: capacityValue, gas: capacityValue, crystal: capacityValue };
    const maximumCost = { metal: 0, gas: 0, crystal: 0 };
    for (const buildingType of AUDITED_BUILDINGS) {
      const definition = getBuildingDefinitionV2(buildingType);
      const cost = definition.costsByTargetLevel[headquartersTargetLevel - 1];
      if (!cost) continue;
      for (const resource of RESOURCES) {
        maximumCost[resource] = Math.max(maximumCost[resource], cost[resource]);
      }
    }
    const pass = RESOURCES.every((resource) => maximumCost[resource] <= Math.floor(capacity[resource] * 0.85));
    return { headquartersTargetLevel, tradeCenterLevel, capacity, maximumCost, pass };
  });
}

export function standardEconomyV2FullStorageHours(): number {
  const scenario = standardEconomyV2FullStorageScenario;
  const production = calculateEconomyV2CandidateProduction({
    resourceStars: {
      metal: scenario.resourceStar,
      gas: 1,
      crystal: 1
    },
    extractorLevels: {
      metal: Array.from({ length: scenario.extractorCount }, () => scenario.extractorLevel),
      gas: [],
      crystal: []
    },
    speciesBonusPpm: { metal: 10_000, gas: 10_000, crystal: 10_000 },
    resourceSkillPpm: { metal: 1_000_000, gas: 1_000_000, crystal: 1_000_000 },
    resourceTechnologyPpm: {
      metal: maximumResourceTechnologyPpm(scenario.resourceTechnologyLevel),
      gas: 10_000,
      crystal: 10_000
    },
    siloTechnologyPpm: { metal: 10_000, gas: 10_000, crystal: 10_000 }
  });
  if (production.metal <= 0) throw new Error("Standard economy scenario produced no metal");
  const capacity = slicePlanetBaseV2Rules.capacityByTotalTradeCenterLevel[scenario.tradeCenterLevel]!
    * slicePlanetBaseV2Rules.planetaryStorageCapacityPpmByLevel[scenario.storageTechnologyLevel]! / 10_000;
  return capacity / production.metal;
}
