import type { StructureFunctionKind } from "@gofa/content/structure-function-rules";

/**
 * Archived GOFA planet-efficiency multipliers, rounded to the nearest basis
 * point where the source gives a repeating decimal. Lower is faster/cheaper.
 */
export const ORIGINAL_PLANET_EFFICIENCY_PPM = [
  10_000, 9_000, 8_500, 8_200, 8_000, 7_854, 7_750, 7_667, 7_600, 7_552
] as const;

export function originalPlanetEfficiencyPpm(efficiency: number): number {
  if (!Number.isInteger(efficiency) || efficiency < 1 || efficiency > 10) {
    throw new RangeError("Planet efficiency must be an integer between 1 and 10");
  }
  return ORIGINAL_PLANET_EFFICIENCY_PPM[efficiency - 1]!;
}

const PLANET_EFFICIENCY_FUNCTION_KINDS = new Set<StructureFunctionKind>([
  "trainTroops",
  "buildShip",
  "buildCarrier",
  "researchTechnology",
  "researchBlueprint",
  "certifyBlueprint",
  "adaptBlueprint",
  "manufactureSpyDrones"
]);

export function planetEfficiencyPpmForStructureFunction(
  kind: StructureFunctionKind,
  efficiency: number
): number {
  const efficiencyPpm = originalPlanetEfficiencyPpm(efficiency);
  return PLANET_EFFICIENCY_FUNCTION_KINDS.has(kind) ? efficiencyPpm : 10_000;
}

/** Fold the planet modifier into the existing wire-level local modifier. */
export function combinePlanetAndLocalEfficiencyPpm(
  localEfficiencyPpm: number,
  kind: StructureFunctionKind,
  planetEfficiency: number
): number {
  if (!Number.isInteger(localEfficiencyPpm) || localEfficiencyPpm < 0 || localEfficiencyPpm > 10_000) {
    throw new RangeError("Local efficiency must be an integer between 0 and 10000 ppm");
  }
  return Math.floor(
    localEfficiencyPpm * planetEfficiencyPpmForStructureFunction(kind, planetEfficiency) / 10_000
  );
}
