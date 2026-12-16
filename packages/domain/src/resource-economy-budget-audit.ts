import { normalizeEconomyV2Ratio } from "@gofa/content/economy-v2-candidate";
import {
  calculateEconomyV2CandidateProduction,
  type EconomyV2ResourceVector
} from "@gofa/content/economy-v2-candidate";
import {
  quoteHistoricalShipBatch,
  shipEconomyV2CandidateByModel,
  shipEconomyV2CandidateRules,
  shipEconomyV2Candidates
} from "@gofa/content/ship-economy-v2-candidate";
import { sliceStructureFunctionRules, structureFunctionItems } from "@gofa/content/structure-function-rules";
import {
  auditEconomyV2Reachability,
  standardEconomyV2FullStorageScenario,
  type EconomyV2ReachabilityRow
} from "@gofa/content/economy-v2-capacity-audit";
import { slicePlanetBaseV2Rules } from "@gofa/content/planet-base-rules-v2";
import {
  resourceBallScenarioByKey,
  runResourceBallScenario
} from "./resource-ball-scenarios.js";
import {
  calculateEconomyV3Capacity,
  calculateEconomyV3Production
} from "@gofa/content/economy-v3-rules";
import type { ResourceBallEconomySimulation } from "./resource-ball-economy.js";

export const RESOURCE_KEYS = ["metal", "gas", "crystal"] as const;
export type ResourceKey = (typeof RESOURCE_KEYS)[number];
export type ResourceVector = Record<ResourceKey, number>;

export type BudgetProvenance = {
  kind: "reported" | "derived" | "assumption";
  source: string;
  note: string;
};

export type ResourceBudgetScenario = {
  scenarioKey: string;
  ruleVersions: {
    economy: string;
    planetBase: string;
    structureFunction: string;
    shipEconomy?: string;
  };
  productionPerHour: ResourceVector | null;
  capacity: ResourceVector | null;
  buildingUpgrade?: {
    buildingType: string;
    fromLevel: number;
    toLevel: number;
    cost: ResourceVector;
  };
  shipBatch?: {
    model: string;
    quantity: number;
    cost: ResourceVector | null;
  };
  provenance: readonly BudgetProvenance[];
  missingInputs?: readonly string[];
};

export type ResourceBudgetAudit = {
  scenario: ResourceBudgetScenario;
  provenance: readonly BudgetProvenance[];
  normalizedRatio: ResourceVector | null;
  fullStorageHours: ResourceVector | null;
  upgradeHours: ResourceVector | null;
  upgradeFitsCapacity: boolean | null;
  shipBatchHours: ResourceVector | null;
  shipBatchFitsCapacity: boolean | null;
  missingInputs: readonly string[];
};

export type ResourceBallBudgetAudit = {
  scenario: ResourceBudgetScenario;
  audit: ResourceBudgetAudit;
  simulation: ResourceBallEconomySimulation | null;
};

export type HeadquartersUpgradeAuditRow = EconomyV2ReachabilityRow & {
  provenance: readonly BudgetProvenance[];
};

export type ShipBatchAuditMode = "historical" | "runtime";
export type ShipBatchBudgetAudit = {
  model: string;
  mode: ShipBatchAuditMode;
  audit: ResourceBudgetAudit;
};

function validateVector(vector: ResourceVector, label: string): void {
  for (const resource of RESOURCE_KEYS) {
    const value = vector[resource];
    if (!Number.isFinite(value) || value < 0) {
      throw new RangeError(`${label}.${resource} must be a finite non-negative number`);
    }
  }
}

function cloneVector(vector: ResourceVector): ResourceVector {
  return {
    metal: vector.metal,
    gas: vector.gas,
    crystal: vector.crystal
  };
}

export function hoursForResourceVector(
  target: ResourceVector,
  ratePerHour: ResourceVector
): ResourceVector {
  validateVector(target, "target");
  validateVector(ratePerHour, "ratePerHour");
  for (const resource of RESOURCE_KEYS) {
    if (ratePerHour[resource] <= 0) {
      throw new RangeError(`${resource} production rate must be positive`);
    }
  }
  return {
    metal: target.metal / ratePerHour.metal,
    gas: target.gas / ratePerHour.gas,
    crystal: target.crystal / ratePerHour.crystal
  };
}

export function fitsCapacity(
  cost: ResourceVector,
  capacity: ResourceVector
): boolean {
  validateVector(cost, "cost");
  validateVector(capacity, "capacity");
  return RESOURCE_KEYS.every((resource) => cost[resource] <= capacity[resource]);
}

function normalizeMissingInputs(inputs: readonly string[] | undefined): string[] {
  return [...new Set(inputs ?? [])].sort();
}

function withOptionalHours(
  target: ResourceVector | null | undefined,
  ratePerHour: ResourceVector | null
): ResourceVector | null {
  if (!target || !ratePerHour) {
    return null;
  }
  validateVector(target, "target");
  validateVector(ratePerHour, "ratePerHour");
  return {
    metal: ratePerHour.metal > 0
      ? target.metal / ratePerHour.metal
      : target.metal === 0 ? 0 : Number.POSITIVE_INFINITY,
    gas: ratePerHour.gas > 0
      ? target.gas / ratePerHour.gas
      : target.gas === 0 ? 0 : Number.POSITIVE_INFINITY,
    crystal: ratePerHour.crystal > 0
      ? target.crystal / ratePerHour.crystal
      : target.crystal === 0 ? 0 : Number.POSITIVE_INFINITY
  };
}

export function auditResourceBudget(input: {
  scenario: ResourceBudgetScenario;
}): ResourceBudgetAudit {
  const source = input.scenario;
  if (source.productionPerHour) validateVector(source.productionPerHour, "productionPerHour");
  if (source.capacity) validateVector(source.capacity, "capacity");
  if (source.buildingUpgrade) validateVector(source.buildingUpgrade.cost, "buildingUpgrade.cost");
  if (source.shipBatch?.cost) validateVector(source.shipBatch.cost, "shipBatch.cost");

  const productionPerHour = source.productionPerHour
    ? cloneVector(source.productionPerHour)
    : null;
  const capacity = source.capacity ? cloneVector(source.capacity) : null;
  const buildingUpgrade = source.buildingUpgrade
    ? { ...source.buildingUpgrade, cost: cloneVector(source.buildingUpgrade.cost) }
    : undefined;
  const shipBatch = source.shipBatch
    ? {
      ...source.shipBatch,
      cost: source.shipBatch.cost ? cloneVector(source.shipBatch.cost) : null
    }
    : undefined;
  const provenance = source.provenance.map((entry) => ({ ...entry }));
  const missingInputs = normalizeMissingInputs(source.missingInputs);

  let normalizedRatio: ResourceVector | null = null;
  if (productionPerHour && RESOURCE_KEYS.every((resource) => productionPerHour[resource] > 0)) {
    normalizedRatio = normalizeEconomyV2Ratio(productionPerHour);
  }

  const fullStorageHours = withOptionalHours(capacity, productionPerHour);
  const upgradeHours = withOptionalHours(buildingUpgrade?.cost, productionPerHour);
  const upgradeFitsCapacity = buildingUpgrade && capacity
    ? fitsCapacity(buildingUpgrade.cost, capacity)
    : null;
  const shipBatchHours = withOptionalHours(shipBatch?.cost, productionPerHour);
  const shipBatchFitsCapacity = shipBatch?.cost && capacity
    ? fitsCapacity(shipBatch.cost, capacity)
    : null;

  const scenario: ResourceBudgetScenario = {
    ...source,
    ruleVersions: { ...source.ruleVersions },
    productionPerHour,
    capacity,
    buildingUpgrade,
    shipBatch,
    provenance,
    missingInputs
  };
  return {
    scenario,
    provenance,
    normalizedRatio,
    fullStorageHours,
    upgradeHours,
    upgradeFitsCapacity,
    shipBatchHours,
    shipBatchFitsCapacity,
    missingInputs
  };
}

const v2Capacity = (storageTechnologyLevel = 0): ResourceVector => {
  const value = slicePlanetBaseV2Rules.capacityByTotalTradeCenterLevel[20];
  if (value === undefined) throw new Error("Missing v2 level-20 capacity");
  const multiplier = slicePlanetBaseV2Rules.planetaryStorageCapacityPpmByLevel[storageTechnologyLevel];
  if (multiplier === undefined) throw new Error("Missing v2 storage technology level");
  const capacity = Math.floor(value * multiplier / 10_000);
  return { metal: capacity, gas: capacity, crystal: capacity };
};

function scenarioProvenance(input: {
  sourceFiles: readonly string[];
  assumptions: readonly string[];
}): BudgetProvenance[] {
  return [
    ...input.sourceFiles.map((source) => ({
      kind: "reported" as const,
      source,
      note: "历史资料来源；不代表当前运行时规则"
    })),
    ...input.assumptions.map((note) => ({
      kind: "assumption" as const,
      source: "resource-ball-scenarios",
      note
    })),
    {
      kind: "derived" as const,
      source: "@gofa/content/planet-base-rules-v2",
      note: "使用总贸易中心等级 20 的显式容量表"
    }
  ];
}

export function auditResourceBallScenario(scenarioKey: string): ResourceBallBudgetAudit {
  const source = resourceBallScenarioByKey(scenarioKey);
  if (!source) throw new RangeError(`Unknown resource ball scenario: ${scenarioKey}`);
  const result = runResourceBallScenario(scenarioKey);
  const simulation = result.simulation;
  const budgetScenario: ResourceBudgetScenario = {
    scenarioKey,
    ruleVersions: {
      economy: "economy-v2-candidate-1",
      planetBase: "slice-planet-base-2",
      structureFunction: "slice-structure-function-1"
    },
    productionPerHour: simulation ? { ...simulation.productionPerHour } : null,
    capacity: simulation ? v2Capacity() : null,
    provenance: scenarioProvenance({
      sourceFiles: source.sourceFiles,
      assumptions: source.assumptions
    }),
    missingInputs: [...source.unknownFields]
  };
  return { scenario: budgetScenario, audit: auditResourceBudget({ scenario: budgetScenario }), simulation };
}

export function auditHeadquartersUpgradeEnvelope(): HeadquartersUpgradeAuditRow[] {
  const provenance: readonly BudgetProvenance[] = [
    {
      kind: "derived",
      source: "@gofa/content/economy-v2-capacity-audit",
      note: "委托现有 HQ 1-20 成本包络审计"
    },
    {
      kind: "assumption",
      source: "2026-08-25-economy-v2-capacity-and-building-cost-design.md",
      note: "单贸易中心、当前 HQ 等级、每项资源保留 0.85 容量余量"
    }
  ];
  return auditEconomyV2Reachability().map((row) => ({
    ...row,
    capacity: { ...row.capacity },
    maximumCost: { ...row.maximumCost },
    provenance
  }));
}

export function standardCandidateEconomyAudit(): ResourceBallBudgetAudit {
  const scenarioAnchor = standardEconomyV2FullStorageScenario;
  const production: EconomyV2ResourceVector = calculateEconomyV2CandidateProduction({
    resourceStars: { metal: scenarioAnchor.resourceStar, gas: 1, crystal: 1 },
    extractorLevels: {
      metal: Array.from({ length: scenarioAnchor.extractorCount }, () => scenarioAnchor.extractorLevel),
      gas: [],
      crystal: []
    },
    speciesBonusPpm: { metal: 10_000, gas: 10_000, crystal: 10_000 },
    resourceSkillPpm: { metal: 1_000_000, gas: 1_000_000, crystal: 1_000_000 },
    resourceTechnologyPpm: {
      metal: 10_000 + scenarioAnchor.resourceTechnologyLevel
        * sliceStructureFunctionRules.extractionTechnologyPpmPerLevel,
      gas: 10_000,
      crystal: 10_000
    },
    siloTechnologyPpm: { metal: 10_000, gas: 10_000, crystal: 10_000 }
  });
  const scenario: ResourceBudgetScenario = {
    scenarioKey: "standard-hq-upgrade-envelope",
    ruleVersions: {
      economy: "economy-v2-candidate-1",
      planetBase: "slice-planet-base-2",
      structureFunction: "slice-structure-function-1"
    },
    productionPerHour: production,
    capacity: v2Capacity(scenarioAnchor.storageTechnologyLevel),
    provenance: [
      {
        kind: "derived",
        source: "@gofa/content/economy-v2-candidate",
        note: "12 格：总部 20、实验室 20、贸易中心 20、9 个 20 级金属采集建筑；金属丰度 5、效率 10、金属科技 5 级"
      },
      {
        kind: "assumption",
        source: "2026-08-25-economy-v2-capacity-and-building-cost-design.md",
        note: "发射井/行星仓储科技 5 级；只计算金属达到容量的时间"
      }
    ],
    missingInputs: []
  };
  return { scenario, audit: auditResourceBudget({ scenario }), simulation: null };
}

/**
 * Original-aligned v3 anchor. Historical values are kept in provenance so
 * callers can distinguish reported rules from the derived aggregate result.
 */
export function standardOriginalAlignedEconomyAudit(): ResourceBallBudgetAudit {
  const production = calculateEconomyV3Production({
    resourceStars: { metal: 5, gas: 1, crystal: 1 },
    extractorLevels: {
      metal: Array.from({ length: 8 }, () => 20),
      gas: [],
      crystal: []
    },
    speciesBonusPpm: { metal: 12_000, gas: 12_000, crystal: 12_000 },
    resourceSkillPpm: { metal: 1_000_000, gas: 1_000_000, crystal: 1_000_000 },
    resourceTechnologyLevel: { metal: 10, gas: 0, crystal: 0 }
  });
  const capacity = calculateEconomyV3Capacity({
    headquartersLevel: 20,
    tradeCenterLevels: [20, 20],
    storageTechnologyLevel: 10
  });
  const scenario: ResourceBudgetScenario = {
    scenarioKey: "original-aligned-v3-12-slot",
    ruleVersions: {
      economy: "slice-economy-3",
      planetBase: "slice-planet-base-2",
      structureFunction: "slice-structure-function-3"
    },
    productionPerHour: production,
    capacity,
    provenance: [
      {
        kind: "reported",
        source: "Community rules",
        note: "科技上限 10；Extraction 每级对应资源 +10%；Silo 每级容量 +10%"
      },
      {
        kind: "reported",
        source: "Community rules",
        note: "采集器 10 级累计倍率为 6"
      },
      {
        kind: "derived",
        source: "@gofa/content/economy-v3-rules",
        note: "11-20 级边际倍率延伸后，20 级累计倍率为 7.5；采集器数量按教程公式加 1；HQ20 + 双贸易中心 + Silo10"
      }
    ],
    missingInputs: []
  };
  return { scenario, audit: auditResourceBudget({ scenario }), simulation: null };
}

export function maxedBlitzPlanetCapacityAudit(): ResourceBallBudgetAudit {
  const capacity = calculateEconomyV3Capacity({
    headquartersLevel: 20,
    tradeCenterLevels: Array.from({ length: 9 }, () => 20),
    storageTechnologyLevel: 10,
    storageSpecialistLevel: 10
  });
  const scenario: ResourceBudgetScenario = {
    scenarioKey: "reported-maxed-blitz-planet-v3",
    ruleVersions: {
      economy: "slice-economy-3",
      planetBase: "slice-planet-base-3",
      structureFunction: "slice-structure-function-3"
    },
    productionPerHour: null,
    capacity,
    provenance: [
      {
        kind: "reported",
        source: "Community rules",
        note: "满级暴兵球单项资源容量约为 45.6m"
      },
      {
        kind: "derived",
        source: "@gofa/content/economy-v3-rules",
        note: "800,000 HQ20 + 9 × (4,000 × 20²)，再乘 Silo10 2.0 和仓储专家10 1.5，得到 45.6m"
      }
    ],
    missingInputs: ["productionPerHour"]
  };
  return { scenario, audit: auditResourceBudget({ scenario }), simulation: null };
}

const SHIP_BURDEN_PRODUCTION_PER_HOUR: ResourceVector = {
  metal: 100,
  gas: 50,
  crystal: 25
};

const SHIP_BURDEN_CAPACITY: ResourceVector = {
  metal: 5_000,
  gas: 5_000,
  crystal: 5_000
};

function multiplyResourceVector(vector: ResourceVector, quantity: number): ResourceVector {
  return {
    metal: vector.metal * quantity,
    gas: vector.gas * quantity,
    crystal: vector.crystal * quantity
  };
}

export function auditShipBatch(
  model: string,
  quantity: number,
  mode: ShipBatchAuditMode
): ShipBatchBudgetAudit {
  if (!Number.isInteger(quantity)
    || quantity < 1
    || quantity > sliceStructureFunctionRules.maximumQuantity) {
    throw new RangeError(
      `Ship batch quantity must be between 1 and ${sliceStructureFunctionRules.maximumQuantity}`
    );
  }
  const candidate = shipEconomyV2CandidateByModel(model);
  if (!candidate) throw new Error(`Unknown ship economy model: ${model}`);

  const runtimeItem = structureFunctionItems[model as keyof typeof structureFunctionItems];
  const runtimeCost = runtimeItem
    && (runtimeItem.kind === "buildShip" || runtimeItem.kind === "buildCarrier")
    ? { ...runtimeItem.cost }
    : null;
  const cost = mode === "historical"
    ? (candidate.runtimeUnitCost ? quoteHistoricalShipBatch(model, quantity) : null)
    : runtimeCost ? multiplyResourceVector(runtimeCost, quantity) : null;
  const missingInputs = runtimeCost ? [] : ["runtimeShipDefinition"];
  const scenario: ResourceBudgetScenario = {
    scenarioKey: `ship-batch-${mode}-${model}-${quantity}`,
    ruleVersions: {
      economy: "economy-v2-candidate-1",
      planetBase: "slice-planet-base-2",
      structureFunction: sliceStructureFunctionRules.ruleVersion,
      shipEconomy: shipEconomyV2CandidateRules.ruleVersion
    },
    productionPerHour: { ...SHIP_BURDEN_PRODUCTION_PER_HOUR },
    capacity: { ...SHIP_BURDEN_CAPACITY },
    shipBatch: { model, quantity, cost },
    provenance: [
      {
        kind: "assumption",
        source: "resource-economy-budget-audit",
        note: "归一化资源小时负担基线 100/50/25；不代表历史产能或造舰时长"
      },
      {
        kind: mode === "historical" ? "reported" : "derived",
        source: mode === "historical"
          ? shipEconomyV2CandidateRules.source.file
          : "@gofa/content/structure-function-rules",
        note: mode === "historical"
          ? "历史单位成本乘以显式批量"
          : "当前试玩运行时单位成本乘以显式批量"
      }
    ],
    missingInputs
  };
  return { model, mode, audit: auditResourceBudget({ scenario }) };
}

export function auditMappedShipBatches(
  quantity: number,
  mode: ShipBatchAuditMode = "historical"
): ShipBatchBudgetAudit[] {
  return shipEconomyV2Candidates
    .filter((candidate) => candidate.status === "mapped")
    .map((candidate) => auditShipBatch(candidate.model, quantity, mode));
}
