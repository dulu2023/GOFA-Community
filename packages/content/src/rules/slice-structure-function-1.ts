import type { StructureType } from "./slice-planet-base-1.js";

export const STRUCTURE_FUNCTION_KINDS = [
  "trainTroops",
  "buildShip",
  "buildCarrier",
  "researchTechnology",
  "researchBlueprint",
  "certifyBlueprint",
  "adaptBlueprint",
  "manufactureSpyDrones",
  "quickScan",
  "deepScan",
  "extractGodstone"
] as const;

export type StructureFunctionKind = (typeof STRUCTURE_FUNCTION_KINDS)[number];

export const PLANET_TECHNOLOGY_TYPES = [
  "metalExtraction",
  "gasExtraction",
  "crystalExtraction",
  "planetaryStorage",
  "shipDefense"
] as const;

export type PlanetTechnologyType = (typeof PLANET_TECHNOLOGY_TYPES)[number];

export const BLUEPRINT_TYPES = [
  "fighterMk2Blueprint",
  "bomberMk2Blueprint",
  "interceptorMk2Blueprint",
  "freighterMk2Blueprint",
  "carrierMk2Blueprint",
  "fighterMk3Blueprint",
  "bomberMk3Blueprint",
  "interceptorMk3Blueprint",
  "carrierMk3Blueprint"
] as const;

export type BlueprintType = (typeof BLUEPRINT_TYPES)[number];

/** Historical keys remain readable in saves/reports; ordinary MK III ships
 * were a reconstruction and are not offered for new production/research. */
export function isOriginalProductionItem(key: string): boolean {
  return !/^(fighter|bomber|interceptor)Mk3(?:Blueprint)?$/.test(key);
}

export const GODSTONE_TYPES = ["redGodstone", "yellowGodstone", "blueGodstone"] as const;
export type GodstoneType = (typeof GODSTONE_TYPES)[number];

export const BUILDABLE_CARRIER_MODELS = ["carrierMk1", "carrierMk2", "carrierMk3", "carrierVoid"] as const;

export type StructureFunctionItem = {
  kind: StructureFunctionKind;
  structureType: StructureType;
  minimumLevel: number;
  cost: { metal: number; gas: number; crystal: number };
  durationMs: number;
  blueprint?: BlueprintType;
  fleetCapacity?: number;
  freighterCapacity?: number;
};

export const STRUCTURE_FUNCTION_ITEM_KEYS = [
  "groundForces",
  "fighter", "bomber", "interceptor",
  "freighterMk1", "freighterMk2",
  "fighterMk2", "bomberMk2", "interceptorMk2",
  "fighterMk3", "bomberMk3", "interceptorMk3",
  ...BUILDABLE_CARRIER_MODELS,
  ...PLANET_TECHNOLOGY_TYPES,
  ...BLUEPRINT_TYPES,
  "spyDrone",
  "quickScan", "deepScan",
  ...GODSTONE_TYPES
] as const;

export const structureFunctionItems = {
  groundForces: {
    kind: "trainTroops", structureType: "barracks", minimumLevel: 1,
    cost: { metal: 12, gas: 6, crystal: 2 }, durationMs: 20_000
  },
  fighter: {
    kind: "buildShip", structureType: "shipyard", minimumLevel: 1,
    cost: { metal: 40, gas: 15, crystal: 10 }, durationMs: 30_000
  },
  bomber: {
    kind: "buildShip", structureType: "shipyard", minimumLevel: 3,
    cost: { metal: 55, gas: 35, crystal: 15 }, durationMs: 45_000
  },
  interceptor: {
    kind: "buildShip", structureType: "shipyard", minimumLevel: 5,
    cost: { metal: 60, gas: 25, crystal: 20 }, durationMs: 40_000
  },
  fighterMk2: {
    kind: "buildShip", structureType: "shipyard", minimumLevel: 8,
    cost: { metal: 95, gas: 50, crystal: 35 }, durationMs: 55_000,
    blueprint: "fighterMk2Blueprint"
  },
  bomberMk2: {
    kind: "buildShip", structureType: "shipyard", minimumLevel: 10,
    cost: { metal: 120, gas: 90, crystal: 45 }, durationMs: 70_000,
    blueprint: "bomberMk2Blueprint"
  },
  interceptorMk2: {
    kind: "buildShip", structureType: "shipyard", minimumLevel: 12,
    cost: { metal: 135, gas: 70, crystal: 60 }, durationMs: 65_000,
    blueprint: "interceptorMk2Blueprint"
  },
  freighterMk1: {
    kind: "buildShip", structureType: "shipyard", minimumLevel: 2,
    cost: { metal: 70, gas: 45, crystal: 20 }, durationMs: 45_000,
    freighterCapacity: 100
  },
  freighterMk2: {
    kind: "buildShip", structureType: "shipyard", minimumLevel: 10,
    cost: { metal: 160, gas: 110, crystal: 75 }, durationMs: 90_000,
    blueprint: "freighterMk2Blueprint", freighterCapacity: 250
  },
  fighterMk3: {
    kind: "buildShip", structureType: "shipyard", minimumLevel: 14,
    cost: { metal: 190, gas: 100, crystal: 70 }, durationMs: 110_000,
    blueprint: "fighterMk3Blueprint"
  },
  bomberMk3: {
    kind: "buildShip", structureType: "shipyard", minimumLevel: 16,
    cost: { metal: 240, gas: 180, crystal: 90 }, durationMs: 140_000,
    blueprint: "bomberMk3Blueprint"
  },
  interceptorMk3: {
    kind: "buildShip", structureType: "shipyard", minimumLevel: 18,
    cost: { metal: 270, gas: 140, crystal: 120 }, durationMs: 130_000,
    blueprint: "interceptorMk3Blueprint"
  },
  carrierMk1: {
    kind: "buildCarrier", structureType: "shipyard", minimumLevel: 1,
    cost: { metal: 400, gas: 300, crystal: 150 }, durationMs: 120_000,
    fleetCapacity: 250
  },
  carrierMk2: {
    kind: "buildCarrier", structureType: "shipyard", minimumLevel: 8,
    cost: { metal: 900, gas: 650, crystal: 400 }, durationMs: 240_000,
    blueprint: "carrierMk2Blueprint", fleetCapacity: 400
  },
  carrierMk3: {
    kind: "buildCarrier", structureType: "shipyard", minimumLevel: 14,
    cost: { metal: 1_800, gas: 1_350, crystal: 900 }, durationMs: 420_000,
    blueprint: "carrierMk3Blueprint", fleetCapacity: 600
  },
  // Void production: historical resource table + user-confirmed 50 crystals,
  // level-20 shipyard and 24h baseline. Crystals are account-wide, not resources.
  carrierVoid: {
    kind: "buildCarrier", structureType: "shipyard", minimumLevel: 20,
    cost: { metal: 1_000_000, gas: 1_000_000, crystal: 1_000_000 }, durationMs: 86_400_000,
    fleetCapacity: 800
  },
  metalExtraction: {
    kind: "researchTechnology", structureType: "laboratory", minimumLevel: 1,
    cost: { metal: 80, gas: 120, crystal: 160 }, durationMs: 90_000
  },
  gasExtraction: {
    kind: "researchTechnology", structureType: "laboratory", minimumLevel: 1,
    cost: { metal: 140, gas: 110, crystal: 190 }, durationMs: 120_000
  },
  crystalExtraction: {
    kind: "researchTechnology", structureType: "laboratory", minimumLevel: 1,
    cost: { metal: 180, gas: 140, crystal: 220 }, durationMs: 150_000
  },
  planetaryStorage: {
    kind: "researchTechnology", structureType: "laboratory", minimumLevel: 5,
    cost: { metal: 120, gas: 210, crystal: 260 }, durationMs: 180_000
  },
  shipDefense: {
    kind: "researchTechnology", structureType: "laboratory", minimumLevel: 9,
    cost: { metal: 180, gas: 180, crystal: 260 }, durationMs: 180_000
  },
  fighterMk2Blueprint: {
    kind: "researchBlueprint", structureType: "laboratory", minimumLevel: 6,
    cost: { metal: 300, gas: 400, crystal: 600 }, durationMs: 240_000
  },
  bomberMk2Blueprint: {
    kind: "researchBlueprint", structureType: "laboratory", minimumLevel: 8,
    cost: { metal: 400, gas: 550, crystal: 750 }, durationMs: 300_000
  },
  interceptorMk2Blueprint: {
    kind: "researchBlueprint", structureType: "laboratory", minimumLevel: 10,
    cost: { metal: 450, gas: 650, crystal: 900 }, durationMs: 360_000
  },
  freighterMk2Blueprint: {
    kind: "researchBlueprint", structureType: "laboratory", minimumLevel: 8,
    cost: { metal: 420, gas: 520, crystal: 720 }, durationMs: 300_000
  },
  carrierMk2Blueprint: {
    kind: "researchBlueprint", structureType: "laboratory", minimumLevel: 8,
    cost: { metal: 600, gas: 800, crystal: 1_000 }, durationMs: 420_000
  },
  fighterMk3Blueprint: {
    kind: "researchBlueprint", structureType: "laboratory", minimumLevel: 13,
    cost: { metal: 1_000, gas: 1_300, crystal: 1_700 }, durationMs: 600_000
  },
  bomberMk3Blueprint: {
    kind: "researchBlueprint", structureType: "laboratory", minimumLevel: 15,
    cost: { metal: 1_300, gas: 1_600, crystal: 2_000 }, durationMs: 720_000
  },
  interceptorMk3Blueprint: {
    kind: "researchBlueprint", structureType: "laboratory", minimumLevel: 17,
    cost: { metal: 1_500, gas: 1_900, crystal: 2_300 }, durationMs: 840_000
  },
  carrierMk3Blueprint: {
    kind: "researchBlueprint", structureType: "laboratory", minimumLevel: 14,
    cost: { metal: 1_800, gas: 2_200, crystal: 2_700 }, durationMs: 900_000
  },
  spyDrone: {
    kind: "manufactureSpyDrones", structureType: "scanningArray", minimumLevel: 1,
    cost: { metal: 15, gas: 20, crystal: 25 }, durationMs: 15_000
  },
  quickScan: {
    kind: "quickScan", structureType: "scanningArray", minimumLevel: 1,
    cost: { metal: 0, gas: 0, crystal: 0 }, durationMs: 30_000
  },
  deepScan: {
    kind: "deepScan", structureType: "scanningArray", minimumLevel: 5,
    cost: { metal: 0, gas: 0, crystal: 0 }, durationMs: 120_000
  },
  redGodstone: {
    kind: "extractGodstone", structureType: "citadelRelicCenter", minimumLevel: 1,
    cost: { metal: 500, gas: 350, crystal: 450 }, durationMs: 300_000
  },
  yellowGodstone: {
    kind: "extractGodstone", structureType: "citadelRelicCenter", minimumLevel: 5,
    cost: { metal: 450, gas: 500, crystal: 350 }, durationMs: 360_000
  },
  blueGodstone: {
    kind: "extractGodstone", structureType: "citadelRelicCenter", minimumLevel: 10,
    cost: { metal: 350, gas: 450, crystal: 500 }, durationMs: 420_000
  }
} as const satisfies Record<string, StructureFunctionItem>;

export type AssignableFleetShipModel = {
  [Model in keyof typeof structureFunctionItems]:
    (typeof structureFunctionItems)[Model]["kind"] extends "buildShip" ? Model : never;
}[keyof typeof structureFunctionItems];

export const ASSIGNABLE_FLEET_SHIP_MODELS = STRUCTURE_FUNCTION_ITEM_KEYS.filter(
  (model): model is AssignableFleetShipModel => structureFunctionItems[model].kind === "buildShip"
) as [AssignableFleetShipModel, ...AssignableFleetShipModel[]];

export type StructureFunctionItemKey = (typeof STRUCTURE_FUNCTION_ITEM_KEYS)[number];

export const sliceStructureFunctionRules = {
  ruleVersion: "slice-structure-function-1",
  maximumQuantity: 2_147_483_647,
  efficiencyPpmPerLevel: 150,
  maximumEfficiencyDiscountPpm: 2_500,
  technologyCostPpmPerTargetLevel: 2_500,
  extractionTechnologyPpmPerLevel: 500,
  siloTechnologyCapacityPerLevel: 1_500,
  // The source-game defense panel shows +130% at level 13 and +140% at
  // level 14, so each planetary-defense level contributes +10%.
  planetaryDefensePpmPerLevel: 1_000,
  fortificationTechnologyPpmPerLevel: 500,
  headquartersTravelReductionPpmPerLevel: 100,
  minimumHeadquartersTravelDurationPpm: 8_000,
  tradeBaseYieldPpm: 7_000,
  tradeYieldPpmPerLevel: 100,
  maximumTradeYieldPpm: 9_000,
  cancellationRefundPpm: 7_500,
  accelerationCreditsPerMinute: 1,
  definitions: structureFunctionItems,
  scanMissionCapacityStages: [
    { minimumLevel: 1, slotCount: 1 },
    { minimumLevel: 5, slotCount: 2 },
    { minimumLevel: 10, slotCount: 3 },
    { minimumLevel: 15, slotCount: 4 },
    { minimumLevel: 20, slotCount: 5 }
  ],
  scan: {
    droneCost: { quick: 1, deep: 5 }
  },
  freighterCapacity: { freighterMk1: 100, freighterMk2: 250 },
  scanMissionDurationMs: { resource: 60_000, pirate: 120_000, special: 180_000 },
  laboratory: {
    stages: [
      { minimumLevel: 1, slotCount: 1, technologyLevelCap: 1 },
      { minimumLevel: 5, slotCount: 2, technologyLevelCap: 2 },
      { minimumLevel: 9, slotCount: 3, technologyLevelCap: 3 },
      { minimumLevel: 13, slotCount: 3, technologyLevelCap: 4 },
      { minimumLevel: 17, slotCount: 3, technologyLevelCap: 5 }
    ],
    unlockLevel: {
      metalExtraction: 1,
      gasExtraction: 1,
      crystalExtraction: 1,
      planetaryStorage: 5,
      shipDefense: 9
    },
    blueprintCertification: {
      cost: { metal: 150, gas: 200, crystal: 300 },
      durationMs: 120_000
    },
    blueprintAdaptation: {
      cost: { metal: 250, gas: 300, crystal: 400 },
      durationMs: 180_000,
      efficiencyBonusPpm: 500,
      levelDiscountPpmPerLevel: 100,
      maximumLevel: 10
    }
  }
} as const;
