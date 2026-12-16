import {
  currentEspionageRules,
  espionageRulesFor,
  type EspionageRules
} from "@gofa/content/espionage-rules";
import { slicePlanetBaseRules } from "@gofa/content/planet-base-rules";
import type { Exposure, IntelCategory, IntelResult, ResourceSet } from "@gofa/contracts";
import { createRandom } from "./random.js";

const INTEL_CATEGORIES = [
  "resources",
  "buildings",
  "troops",
  "carriers",
  "ships"
] as const satisfies readonly IntelCategory[];

export type EspionageTargetSnapshot = {
  resources: ResourceSet;
  troops: number;
  carriers: number;
  ships: Record<string, number>;
  buildings: Record<string, number>;
};

export type EspionageInput = {
  ruleVersion: string;
  seed: string;
  droneCount: number;
  attackerScanLevel: number;
  distanceEfficiencyPpm: number;
  defenderScanLevel: number;
  target: EspionageTargetSnapshot;
};

export type EspionageResolution = {
  intelResult: IntelResult;
  exposure: Exposure;
  leakSummary: IntelCategory[];
  effectiveDroneStrength: number;
  intelTier: 0 | 1 | 2 | 3 | 4 | 5;
  categoryCapacities: Record<IntelCategory, number>;
};

export type ExposureThresholds = {
  attributedBelow: number;
  anonymousBelow: number;
};

export function classifyExposure(roll: number, thresholds: ExposureThresholds): Exposure {
  if (roll < thresholds.attributedBelow) return "attributed";
  if (roll < thresholds.anonymousBelow) return "anonymous";
  return "none";
}

function assertPositiveInteger(value: number, name: string): void {
  if (!Number.isInteger(value) || value <= 0) throw new Error(`${name} must be a positive integer`);
}

function assertNonNegativeInteger(value: number, name: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${name} must be a non-negative safe integer`);
  }
}

export function calculateEspionageDistanceEfficiency(effectiveDistance: number): number {
  if (!Number.isFinite(effectiveDistance) || effectiveDistance < 0) {
    throw new Error("Effective distance must be a finite non-negative number");
  }
  if (effectiveDistance === 0) return slicePlanetBaseRules.sameSystemDistanceEfficiencyPpm;
  const raw = Math.round(
    slicePlanetBaseRules.sameSystemDistanceEfficiencyPpm
      * slicePlanetBaseRules.distanceEfficiencyFalloffUnits
      / (slicePlanetBaseRules.distanceEfficiencyFalloffUnits + effectiveDistance)
  );
  return Math.max(slicePlanetBaseRules.minimumDistanceEfficiencyPpm, raw);
}

function exposureThresholds(
  rules: EspionageRules,
  droneCount: number,
  defenderScanLevel: number
): ExposureThresholds {
  const detectedBelow = Math.min(
    rules.exposure.maximumDetection,
    droneCount * rules.exposure.droneContribution
      + defenderScanLevel * rules.exposure.defenderScanContribution
  );
  return {
    attributedBelow: detectedBelow * rules.exposure.attributedShare,
    anonymousBelow: detectedBelow
  };
}

export function calculateEspionageEffectiveDroneStrength(input: {
  droneCount: number;
  scanLevel: number;
  distanceEfficiencyPpm: number;
}): number {
  assertNonNegativeInteger(input.droneCount, "Drone count");
  const arrayEfficiencyPpm = arrayEfficiencyPpmFor(currentEspionageRules, input);
  const strength = BigInt(input.droneCount) * BigInt(arrayEfficiencyPpm) / 1_000_000n;
  return strength > BigInt(Number.MAX_SAFE_INTEGER) ? Number.MAX_SAFE_INTEGER : Number(strength);
}

export function calculateEspionageArrayEfficiencyPpm(input: {
  scanLevel: number;
  distanceEfficiencyPpm: number;
}): number {
  return arrayEfficiencyPpmFor(currentEspionageRules, input);
}

function arrayEfficiencyPpmFor(
  rules: EspionageRules,
  input: { scanLevel: number; distanceEfficiencyPpm: number }
): number {
  assertPositiveInteger(input.scanLevel, "Scan level");
  if (!Number.isInteger(input.distanceEfficiencyPpm)
    || input.distanceEfficiencyPpm < slicePlanetBaseRules.minimumDistanceEfficiencyPpm
    || input.distanceEfficiencyPpm > slicePlanetBaseRules.sameSystemDistanceEfficiencyPpm) {
    throw new Error("Distance efficiency is outside the supported range");
  }
  const arrayBonusPpm = 1_000_000 + (input.scanLevel - 1)
    * Math.round(rules.coverage.arrayCapacityBonusPerLevel * 1_000_000);
  return arrayBonusPpm * input.distanceEfficiencyPpm / 10_000;
}

export function espionageIntelTier(effectiveDroneStrength: number): 0 | 1 | 2 | 3 | 4 | 5 {
  return espionageIntelTierFor(currentEspionageRules, effectiveDroneStrength);
}

function espionageIntelTierFor(
  rules: EspionageRules,
  effectiveDroneStrength: number
): 0 | 1 | 2 | 3 | 4 | 5 {
  assertNonNegativeInteger(effectiveDroneStrength, "Effective drone strength");
  const thresholds = rules.coverage.intelligenceTierMinimumEffectiveDrones;
  if (effectiveDroneStrength >= thresholds[5]) return 5;
  if (effectiveDroneStrength >= thresholds[4]) return 4;
  if (effectiveDroneStrength >= thresholds[3]) return 3;
  if (effectiveDroneStrength >= thresholds[2]) return 2;
  return effectiveDroneStrength >= thresholds[1] ? 1 : 0;
}

export function calculateEspionageDetectionProbabilityPpm(input: {
  droneCount: number;
  defenderScanLevel: number;
}): number {
  assertPositiveInteger(input.droneCount, "Drone count");
  assertPositiveInteger(input.defenderScanLevel, "Defender scan level");
  return Math.round(
    exposureThresholds(
      currentEspionageRules,
      input.droneCount,
      input.defenderScanLevel
    ).anonymousBelow * 10_000
  );
}

function categoryCapacity(
  rules: EspionageRules,
  category: (typeof INTEL_CATEGORIES)[number],
  scanLevel: number,
  droneCount: number,
  distanceEfficiencyPpm: number
): number {
  if (droneCount === 0) return 0;
  const arrayBonus = 1 + (scanLevel - 1)
    * rules.coverage.arrayCapacityBonusPerLevel;
  return Math.min(Number.MAX_SAFE_INTEGER, Math.max(1, Math.floor(
    rules.coverage.capacityPerDrone[category]
      * droneCount
      * arrayBonus
      * distanceEfficiencyPpm / 10_000
  )));
}

function cappedQuantity(value: number, capacity: number): number | `${number}+` {
  return value > capacity ? `${capacity}+` : value;
}

function cappedRecord(
  values: Record<string, number>,
  capacity: number,
  capValues: boolean
): Record<string, number | `${number}+`> {
  const entries = Object.entries(values).sort(([left], [right]) => left.localeCompare(right));
  return Object.fromEntries(entries.slice(0, capacity).map(([key, value]) => [
    key,
    capValues ? cappedQuantity(value, capacity) : value
  ]));
}

function copyIntel(
  rules: EspionageRules,
  target: EspionageTargetSnapshot,
  categories: readonly (typeof INTEL_CATEGORIES)[number][],
  scanLevel: number,
  droneCount: number,
  distanceEfficiencyPpm: number
): IntelResult {
  const result: IntelResult = {};
  for (const category of categories) {
    const capacity = categoryCapacity(
      rules,
      category,
      scanLevel,
      droneCount,
      distanceEfficiencyPpm
    );
    if (capacity <= 0) continue;
    if (category === "resources") result.resources = {
      metal: cappedQuantity(target.resources.metal, capacity),
      gas: cappedQuantity(target.resources.gas, capacity),
      crystal: cappedQuantity(target.resources.crystal, capacity)
    };
    else if (category === "troops") result.troops = cappedQuantity(target.troops, capacity);
    else if (category === "carriers") result.carriers = cappedQuantity(target.carriers, capacity);
    else if (category === "ships") result.ships = cappedRecord(target.ships, capacity, true);
    else result.buildings = cappedRecord(target.buildings, capacity, false);
  }
  return result;
}

function intelligenceCategoriesFor(
  rules: EspionageRules,
  tier: 0 | 1 | 2 | 3 | 4 | 5
): readonly (typeof INTEL_CATEGORIES)[number][] {
  const coverage = rules.coverage;
  if (!("categoryMinimumTier" in coverage)) return INTEL_CATEGORIES;
  return INTEL_CATEGORIES.filter(
    (category) => tier >= coverage.categoryMinimumTier[category]
  );
}

export function resolveEspionage(input: EspionageInput): EspionageResolution {
  const rules = espionageRulesFor(input.ruleVersion);
  assertNonNegativeInteger(input.droneCount, "Drone count");
  assertPositiveInteger(input.attackerScanLevel, "Attacker scan level");
  if (!Number.isInteger(input.distanceEfficiencyPpm)
    || input.distanceEfficiencyPpm < slicePlanetBaseRules.minimumDistanceEfficiencyPpm
    || input.distanceEfficiencyPpm > slicePlanetBaseRules.sameSystemDistanceEfficiencyPpm) {
    throw new Error("Distance efficiency is outside the supported range");
  }
  assertPositiveInteger(input.defenderScanLevel, "Defender scan level");

  if (input.droneCount === 0) {
    return {
      intelResult: {},
      exposure: "none",
      leakSummary: [],
      effectiveDroneStrength: 0,
      intelTier: 0,
      categoryCapacities: { resources: 0, buildings: 0, troops: 0, carriers: 0, ships: 0 }
    };
  }

  const arrayEfficiencyPpm = arrayEfficiencyPpmFor(rules, {
    scanLevel: input.attackerScanLevel,
    distanceEfficiencyPpm: input.distanceEfficiencyPpm
  });
  const effectiveStrength = BigInt(input.droneCount) * BigInt(arrayEfficiencyPpm) / 1_000_000n;
  const effectiveDroneStrength = effectiveStrength > BigInt(Number.MAX_SAFE_INTEGER)
    ? Number.MAX_SAFE_INTEGER
    : Number(effectiveStrength);
  const intelTier = espionageIntelTierFor(rules, effectiveDroneStrength);
  const categoryCapacities = Object.fromEntries(INTEL_CATEGORIES.map((category) => [
    category,
    categoryCapacity(
      rules,
      category,
      input.attackerScanLevel,
      input.droneCount,
      input.distanceEfficiencyPpm
    )
  ])) as Record<IntelCategory, number>;

  const obtained = intelligenceCategoriesFor(rules, intelTier).filter((category) => (
    categoryCapacity(
      rules,
      category,
      input.attackerScanLevel,
      input.droneCount,
      input.distanceEfficiencyPpm
    ) > 0
  ));
  const exposureRoll = createRandom(`${input.seed}:exposure`).next();
  const exposure = classifyExposure(
    exposureRoll,
    exposureThresholds(rules, input.droneCount, input.defenderScanLevel)
  );
  return {
    intelResult: copyIntel(
      rules,
      input.target,
      obtained,
      input.attackerScanLevel,
      input.droneCount,
      input.distanceEfficiencyPpm
    ),
    exposure,
    leakSummary: [...obtained],
    effectiveDroneStrength,
    intelTier,
    categoryCapacities
  };
}

function previewEffectiveDroneStrength(input: {
  droneCount: number;
  attackerScanLevel: number;
  distanceEfficiencyPpm: number;
}): number {
  return calculateEspionageEffectiveDroneStrength({
    droneCount: input.droneCount,
    scanLevel: input.attackerScanLevel,
    distanceEfficiencyPpm: input.distanceEfficiencyPpm
  });
}

export function espionagePreview(input: {
  droneCount: number;
  attackerScanLevel: number;
  distanceEfficiencyPpm?: number;
}): {
  maximumCategories: IntelCategory[];
  categoryCapacities: Partial<Record<IntelCategory, number>>;
  riskBand: "low" | "medium" | "high";
} {
  assertPositiveInteger(input.droneCount, "Drone count");
  assertPositiveInteger(input.attackerScanLevel, "Attacker scan level");
  const distanceEfficiencyPpm = input.distanceEfficiencyPpm
    ?? slicePlanetBaseRules.sameSystemDistanceEfficiencyPpm;
  const tier = espionageIntelTier(previewEffectiveDroneStrength({
    droneCount: input.droneCount,
    attackerScanLevel: input.attackerScanLevel,
    distanceEfficiencyPpm
  }));
  const categoryCapacities: Partial<Record<IntelCategory, number>> = {};
  for (const category of intelligenceCategoriesFor(currentEspionageRules, tier)) {
    const capacity = categoryCapacity(
      currentEspionageRules,
      category,
      input.attackerScanLevel,
      input.droneCount,
      distanceEfficiencyPpm
    );
    if (capacity > 0) categoryCapacities[category] = capacity;
  }
  const maximumCategories = INTEL_CATEGORIES.filter(
    (category) => categoryCapacities[category] !== undefined
  );
  const detection = exposureThresholds(
    currentEspionageRules,
    input.droneCount,
    currentEspionageRules.previewDefenderScanLevel
  ).anonymousBelow;
  return {
    maximumCategories: [...maximumCategories],
    categoryCapacities,
    riskBand: detection < 0.45 ? "low" : detection < 0.75 ? "medium" : "high"
  };
}
