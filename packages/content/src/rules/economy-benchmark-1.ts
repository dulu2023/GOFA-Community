export type ResourceVector = {
  metal: number;
  gas: number;
  crystal: number;
};

export type EconomyBenchmarkScenario = {
  benchmarkKey: string;
  slots: number | null;
  reportedPerHour: ResourceVector;
  reportedRecruitmentDays: number | null;
  sourceFiles: readonly string[];
  note: string;
};

export const economyBenchmarkRules = {
  ruleVersion: "economy-benchmark-1",
  runtimeRuleVersion: "slice-economy-1",
  ratioBaseline: "crystal"
} as const;

const resourceTableSource = "Community rules";
const resourceBallSource = "Community rules";

export const resourceEconomyBenchmarks = [
  {
    benchmarkKey: "resource-ball-production",
    slots: 12,
    reportedPerHour: { metal: 917_280, gas: 642_240, crystal: 201_600 },
    reportedRecruitmentDays: null,
    sourceFiles: [resourceTableSource, resourceBallSource],
    note: "资源球组合的时产能示例；依赖格位、等级、建筑和种族假设"
  },
  {
    benchmarkKey: "summary-production",
    slots: null,
    reportedPerHour: { metal: 1_371, gas: 1_076, crystal: 323 },
    reportedRecruitmentDays: 1.388,
    sourceFiles: [resourceTableSource],
    note: "汇总页样例；爆兵周期是手工模型输出，不是服务端结算规则"
  }
] as const satisfies readonly EconomyBenchmarkScenario[];

export function economyBenchmarkByKey(
  benchmarkKey: string
): EconomyBenchmarkScenario | undefined {
  return resourceEconomyBenchmarks.find((entry) => entry.benchmarkKey === benchmarkKey);
}

export function normalizeResourceMix(input: ResourceVector): ResourceVector {
  if (Object.values(input).some((value) => !Number.isFinite(value) || value <= 0)) {
    throw new RangeError("Resource production values must be positive");
  }
  const round = (value: number) => Math.round(value * 100) / 100;
  return {
    metal: round(input.metal / input.crystal),
    gas: round(input.gas / input.crystal),
    crystal: 1
  };
}
