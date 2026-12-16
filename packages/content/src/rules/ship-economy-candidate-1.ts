import { structureFunctionItems } from "./slice-structure-function-1.js";
import { historicalShipEconomySource } from "./ship-economy-source.js";

export type ShipEconomyCandidate = {
  model: string;
  historicalLabel: string;
  historicalBaseCost: { metal: number; gas: number; crystal: number };
  currentRuntimeCost: { metal: number; gas: number; crystal: number } | null;
  status: "mapped" | "future-gap";
  sourceFile: string;
  note: string;
};

export const shipEconomyCandidateRules = {
  ruleVersion: "ship-economy-candidate-1",
  runtimeRuleVersion: "slice-structure-function-1",
  sourceFile: "Community rules",
  assumptions: "生产 1 单位、效率 1、船坞 1、无种族和技能加成"
} as const;

function currentRuntimeCost(model: string): ShipEconomyCandidate["currentRuntimeCost"] {
  const item = structureFunctionItems[model as keyof typeof structureFunctionItems];
  if (!item || (item.kind !== "buildShip" && item.kind !== "buildCarrier")) return null;
  return { ...item.cost };
}

export const shipEconomyCandidates = historicalShipEconomySource.map(({ model, historicalLabel, historicalUnitCost }) => {
  const currentCost = currentRuntimeCost(model);
  return {
    model,
    historicalLabel,
    historicalBaseCost: historicalUnitCost,
    currentRuntimeCost: currentCost,
    status: currentCost ? "mapped" : "future-gap",
    sourceFile: shipEconomyCandidateRules.sourceFile,
    note: currentCost
      ? "候选历史成本；不得直接覆盖当前造舰规则"
      : "历史成本有记录，但当前没有可用造舰成本"
  } satisfies ShipEconomyCandidate;
}) as readonly ShipEconomyCandidate[];

export function shipEconomyCandidateByModel(model: string): ShipEconomyCandidate | undefined {
  return shipEconomyCandidates.find((entry) => entry.model === model);
}
