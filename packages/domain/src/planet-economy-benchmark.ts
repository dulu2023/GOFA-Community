import {
  economyBenchmarkByKey,
  normalizeResourceMix,
  type ResourceVector
} from "@gofa/content/economy-benchmark";
import {
  calculatePlanetProduction,
  type PlanetBaseResources,
  type PlanetStructure
} from "./planet-base.js";

export type PlanetEconomyBenchmarkComparison = {
  benchmarkKey: string;
  slots: number | null;
  currentPerHour: PlanetBaseResources;
  historicalPerHour: ResourceVector;
  currentRatio: ResourceVector;
  historicalRatio: ResourceVector;
  historicalToCurrentFactor: ResourceVector;
  sourceFiles: readonly string[];
};

const round = (value: number) => Math.round(value * 100) / 100;

export function comparePlanetProductionToBenchmark<T extends Pick<PlanetStructure, "type" | "level">>(input: {
  benchmarkKey: string;
  structures: readonly T[];
  abundance: PlanetBaseResources;
  speciesEfficiencyPpm: PlanetBaseResources;
}): PlanetEconomyBenchmarkComparison {
  const benchmark = economyBenchmarkByKey(input.benchmarkKey);
  if (!benchmark) throw new RangeError(`Unknown economy benchmark: ${input.benchmarkKey}`);

  const currentPerHour = calculatePlanetProduction(input);
  const historicalPerHour = benchmark.reportedPerHour;
  return {
    benchmarkKey: benchmark.benchmarkKey,
    slots: benchmark.slots,
    currentPerHour,
    historicalPerHour,
    currentRatio: normalizeResourceMix(currentPerHour),
    historicalRatio: normalizeResourceMix(historicalPerHour),
    historicalToCurrentFactor: {
      metal: round(historicalPerHour.metal / currentPerHour.metal),
      gas: round(historicalPerHour.gas / currentPerHour.gas),
      crystal: round(historicalPerHour.crystal / currentPerHour.crystal)
    },
    sourceFiles: benchmark.sourceFiles
  };
}
