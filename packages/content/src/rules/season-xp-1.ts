import type { StructureType } from "./slice-planet-base-1.js";
import type {
  BlueprintType,
  PlanetTechnologyType,
  StructureFunctionItemKey
} from "./slice-structure-function-1.js";
import type { MothershipModuleType } from "./slice-mothership-1.js";

type XpImportanceOrTier = 1 | 2 | 3 | 4 | 5;

function strategicLevelBySlots(slots: number): XpImportanceOrTier {
  const boundedSlots = Math.max(5, Math.min(12, slots));
  return (1 + Math.floor((boundedSlots - 5) * 4 / 7)) as XpImportanceOrTier;
}

export const seasonXpRules = {
  ruleVersion: "season-xp-1",
  exploration: {
    baseXp: 220,
    tierXp: 80,
    missionTier: { resource: 1, pirate: 2, special: 3 }
  },
  battle: {
    // Partial screenshot evidence supports these values, but not a complete
    // original-game formula. Keep the playtest contract explicitly versioned.
    mk2PerKillCandidate: {
      ruleVersion: "playtest-mk2-per-kill-xp-1",
      perDestroyedShipXp: {
        fighterMk2: 30,
        bomberMk2: 45,
        interceptorMk2: 130
      }
    },
    basePoolXp: 500,
    destroyedTonnageCap: 5_000,
    destroyedTonnagePerXp: 5,
    loserShareCapPpm: 300_000,
    winnerBonusPpm: 200_000,
    repeatBandBaseXp: 1_500
  },
  occupation: {
    baseXp: 600,
    strategicLevelXp: 150,
    strategicLevelBySlots
  },
  freshIntelligence: {
    baseXp: 30,
    tierXp: 10,
    maximumTier: 5,
    repeatBandBaseXp: 80
  },
  structureImportance: {
    headquarters: 5,
    metalExtractor: 1,
    gasExtractor: 2,
    crystalExtractor: 2,
    barracks: 3,
    shipyard: 4,
    laboratory: 4,
    scanningArray: 3,
    planetaryDefense: 4,
    storageTradeCenter: 2,
    citadelRelicCenter: 5
  } satisfies Record<StructureType, XpImportanceOrTier>,
  technologyTier: {
    metalExtraction: 1,
    gasExtraction: 1,
    crystalExtraction: 1,
    planetaryStorage: 2,
    shipDefense: 3
  } satisfies Record<PlanetTechnologyType, XpImportanceOrTier>,
  blueprintTier: {
    fighterMk2Blueprint: 2,
    bomberMk2Blueprint: 2,
    interceptorMk2Blueprint: 2,
    freighterMk2Blueprint: 2,
    carrierMk2Blueprint: 2,
    fighterMk3Blueprint: 3,
    bomberMk3Blueprint: 3,
    interceptorMk3Blueprint: 3,
    carrierMk3Blueprint: 3
  } satisfies Record<BlueprintType, XpImportanceOrTier>,
  productionPerUnitXp: {
    groundForces: 2,
    spyDrone: 3,
    freighterMk1: 5,
    freighterMk2: 5,
    fighter: 8,
    bomber: 8,
    interceptor: 8,
    fighterMk2: 18,
    bomberMk2: 18,
    interceptorMk2: 18,
    fighterMk3: 40,
    bomberMk3: 40,
    interceptorMk3: 40
  } satisfies Partial<Record<StructureFunctionItemKey, number>>,
  carrierLevel: {
    carrierMk1: 1,
    carrierMk2: 2,
    carrierMk3: 3,
    carrierVoid: 4
  },
  refitModuleTypes: ["core", "harbor", "shield", "defenseSupport", "blueprintResearch"] satisfies MothershipModuleType[]
} as const;
