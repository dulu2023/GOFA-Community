import {
  simulateResourceBallEconomy,
  type ExtractorLevels,
  type ResourceBallEconomySimulation
} from "./resource-ball-economy.js";
import type { PlanetBaseResources } from "./planet-base.js";

export type ResourceBallScenario = {
  scenarioKey: string;
  mode: "reported" | "sensitivity";
  slots: number;
  resourceStars: {
    metal: number | null;
    gas: number | null;
    crystal: number | null;
  };
  abundance: PlanetBaseResources | null;
  extractorLevels: ExtractorLevels | null;
  occupiedNonExtractorSlots: number | null;
  speciesEfficiencyPpm: PlanetBaseResources | null;
  assumptions: readonly string[];
  unknownFields: readonly string[];
  sourceFiles: readonly string[];
};

export type ResourceBallScenarioResult = {
  scenario: ResourceBallScenario;
  simulation: ResourceBallEconomySimulation | null;
};

const sourceFiles = [
  "Community rules",
  "Community rules"
] as const;

const sensitivityExtractorLevels = {
  metal: [1, 1, 1, 1],
  gas: [1, 1, 1, 1],
  crystal: [1, 1, 1, 1]
} as const;
const sensitivityAbundance = { metal: 5, gas: 4.5, crystal: 1 } as const;
const sensitivityLayoutExtractorLevels = {
  metal: [1, 1, 1, 1],
  gas: [1, 1, 1],
  crystal: [1, 1, 1]
} as const;

export const resourceBallScenarios = [
  {
    scenarioKey: "reported-12-slot",
    mode: "reported",
    slots: 12,
    resourceStars: { metal: 5, gas: 4.5, crystal: null },
    abundance: null,
    extractorLevels: null,
    occupiedNonExtractorSlots: null,
    speciesEfficiencyPpm: null,
    assumptions: ["资料明确提到 12 格和 4.5-5 星资源"],
    unknownFields: ["crystalAbundance", "extractorLevels", "speciesEfficiencyPpm"],
    sourceFiles
  },
  {
    scenarioKey: "sensitivity-neutral-12-slot",
    mode: "sensitivity",
    slots: 12,
    resourceStars: { metal: 5, gas: 4.5, crystal: 1 },
    abundance: sensitivityAbundance,
    extractorLevels: sensitivityExtractorLevels,
    occupiedNonExtractorSlots: 0,
    speciesEfficiencyPpm: { metal: 10_000, gas: 10_000, crystal: 10_000 },
    assumptions: ["每类资源使用 4 个 1 级采集建筑", "晶体丰度固定为 1", "种族效率为中性 0%"],
    unknownFields: [],
    sourceFiles
  },
  {
    scenarioKey: "sensitivity-affinity-12-slot",
    mode: "sensitivity",
    slots: 12,
    resourceStars: { metal: 5, gas: 4.5, crystal: 1 },
    abundance: sensitivityAbundance,
    extractorLevels: sensitivityExtractorLevels,
    occupiedNonExtractorSlots: 0,
    speciesEfficiencyPpm: { metal: 12_000, gas: 12_000, crystal: 12_000 },
    assumptions: ["沿用中性场景的 12 格和建筑配置", "种族效率统一为 20%"],
    unknownFields: [],
    sourceFiles
  },
  {
    scenarioKey: "sensitivity-hq-storage-12-slot",
    mode: "sensitivity",
    slots: 12,
    resourceStars: { metal: 5, gas: 4.5, crystal: 1 },
    abundance: sensitivityAbundance,
    extractorLevels: sensitivityLayoutExtractorLevels,
    occupiedNonExtractorSlots: 2,
    speciesEfficiencyPpm: { metal: 10_000, gas: 10_000, crystal: 10_000 },
    assumptions: ["2 个非采集建筑占用格位", "其余 10 格分配给 4 金属、3 燃气、3 水晶采集建筑", "种族效率为中性 0%"],
    unknownFields: ["非采集建筑具体类型和等级"],
    sourceFiles
  }
] as const satisfies readonly ResourceBallScenario[];

export function resourceBallScenarioByKey(
  scenarioKey: string
): ResourceBallScenario | undefined {
  return resourceBallScenarios.find((scenario) => scenario.scenarioKey === scenarioKey);
}

export function runResourceBallScenario(scenarioKey: string): ResourceBallScenarioResult {
  const scenario = resourceBallScenarioByKey(scenarioKey);
  if (!scenario) throw new RangeError(`Unknown resource ball scenario: ${scenarioKey}`);
  if (!scenario.abundance || !scenario.extractorLevels
    || scenario.occupiedNonExtractorSlots === null || !scenario.speciesEfficiencyPpm) {
    return { scenario, simulation: null };
  }
  return {
    scenario,
    simulation: simulateResourceBallEconomy({
      slots: scenario.slots,
      occupiedNonExtractorSlots: scenario.occupiedNonExtractorSlots,
      extractorLevels: scenario.extractorLevels,
      abundance: scenario.abundance,
      speciesEfficiencyPpm: scenario.speciesEfficiencyPpm
    })
  };
}
