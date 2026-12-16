import {
  sliceStructureFunctionV2Rules,
  structureFunctionItemsV2,
  type StructureFunctionItem
} from "./slice-structure-function-2.js";

/**
 * v3 keeps the existing item costs and durations where the source material
 * has no replacement value, while applying the reported original unlocks.
 */
export const structureFunctionItemsV3 = {
  ...structureFunctionItemsV2,
  fighter: { ...structureFunctionItemsV2.fighter, minimumLevel: 1 },
  carrierMk1: { ...structureFunctionItemsV2.carrierMk1, minimumLevel: 1 },
  freighterMk1: { ...structureFunctionItemsV2.freighterMk1, minimumLevel: 2 },
  bomber: { ...structureFunctionItemsV2.bomber, minimumLevel: 4 },
  interceptor: { ...structureFunctionItemsV2.interceptor, minimumLevel: 7 },
  carrierMk2: { ...structureFunctionItemsV2.carrierMk2, minimumLevel: 10 },
  fighterMk2: { ...structureFunctionItemsV2.fighterMk2, minimumLevel: 12 },
  freighterMk2: { ...structureFunctionItemsV2.freighterMk2, minimumLevel: 14 },
  bomberMk2: { ...structureFunctionItemsV2.bomberMk2, minimumLevel: 16 },
  interceptorMk2: { ...structureFunctionItemsV2.interceptorMk2, minimumLevel: 18 },
  carrierMk3: { ...structureFunctionItemsV2.carrierMk3, minimumLevel: 20 },
  fighterMk2Blueprint: { ...structureFunctionItemsV2.fighterMk2Blueprint, minimumLevel: 12 },
  freighterMk2Blueprint: { ...structureFunctionItemsV2.freighterMk2Blueprint, minimumLevel: 14 },
  bomberMk2Blueprint: { ...structureFunctionItemsV2.bomberMk2Blueprint, minimumLevel: 16 },
  interceptorMk2Blueprint: { ...structureFunctionItemsV2.interceptorMk2Blueprint, minimumLevel: 18 },
  carrierMk2Blueprint: { ...structureFunctionItemsV2.carrierMk2Blueprint, minimumLevel: 10 },
  carrierMk3Blueprint: { ...structureFunctionItemsV2.carrierMk3Blueprint, minimumLevel: 20 }
} as const satisfies Record<string, StructureFunctionItem>;

/**
 * The guide reports a level-10 technology ceiling. The user-confirmed
 * three-slot maximum retains slot unlocks at 1/5/9; stages 13/17 only
 * increase the technology level ceiling, not the number of slots.
 */
const laboratoryV3 = {
  ...sliceStructureFunctionV2Rules.laboratory,
  stages: [
    { minimumLevel: 1, slotCount: 1, technologyLevelCap: 2 },
    { minimumLevel: 5, slotCount: 2, technologyLevelCap: 4 },
    { minimumLevel: 9, slotCount: 3, technologyLevelCap: 6 },
    { minimumLevel: 13, slotCount: 3, technologyLevelCap: 8 },
    { minimumLevel: 17, slotCount: 3, technologyLevelCap: 10 }
  ] as const
};

export const sliceStructureFunctionV3Rules = {
  ...sliceStructureFunctionV2Rules,
  ruleVersion: "slice-structure-function-3",
  definitions: structureFunctionItemsV3,
  extractionTechnologyPpmPerLevel: 1_000,
  siloTechnologyCapacityPerLevel: 1_000,
  laboratory: laboratoryV3,
  technologyEffects: {
    metalExtraction: { kind: "production", resource: "metal", ppmPerLevel: 1_000 },
    gasExtraction: { kind: "production", resource: "gas", ppmPerLevel: 1_000 },
    crystalExtraction: { kind: "production", resource: "crystal", ppmPerLevel: 1_000 },
    planetaryStorage: { kind: "capacity", ppmPerLevel: 1_000 }
  },
  provenance: {
    shipCosts: "reported",
    shipDurations: "assumption",
    technologyCosts: "assumption",
    troopCosts: "assumption",
    droneCosts: "assumption",
    relicCosts: "assumption",
    tradeYield: "assumption",
    laboratoryStageCaps: "assumption"
  },
  assumptions: {
    unknownDurations: "沿用当前运行时队列时长；拿到原作时长后仅替换 definitions",
    unknownFunctionalCosts: "沿用 v2 候选成本并保持三资源正整数报价",
    tradeYield: "基础 70%，每个贸易中心等级 +1%，上限 90%",
    batchLimit: "沿用 PostgreSQL integer 上限，不人为恢复旧版 100/1000 限制"
  }
} as const;

export type StructureFunctionV3ItemKey = keyof typeof structureFunctionItemsV3;
