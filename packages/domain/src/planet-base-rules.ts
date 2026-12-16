import {
  baseBuildCost,
  baseBuildDurationMs,
  slicePlanetBaseRules,
  STRUCTURE_TYPES,
  type ResourceCost,
  type StructureType
} from "@gofa/content/planet-base-rules";
import { slicePlanetBaseV2Rules } from "@gofa/content/planet-base-rules-v2";
import { slicePlanetBaseV3Rules } from "@gofa/content/planet-base-rules-v3";
import { slicePlanetBaseV4Rules } from "@gofa/content/planet-base-rules-v4";
import { slicePlanetBaseV5Rules } from "@gofa/content/planet-base-rules-v5";
import { radarUpgradeDurationRules } from "@gofa/content/radar-upgrade-duration-rules";
import { radarUpgradeCostRules } from "@gofa/content/radar-upgrade-cost-rules";
import type { BuildingDefinition } from "@gofa/content/entity-catalog";
import { applyCommanderMultiplier } from "./commander-skills.js";
import type { PlanetBaseResources } from "./planet-base.js";
import { ORIGINAL_PLANET_EFFICIENCY_PPM } from "./planet-efficiency.js";

export type PlanetBaseQuoteRules = {
  ruleVersion: string;
  maximumStructureLevel: number;
  efficiencyQuotePpm: readonly number[];
  levelDurationPpm: readonly number[];
  minimumStructureTaskDurationMs: number;
  removalDurationPpm: number;
  removalRefundPpm: number;
  baseBuildDurationMs: Readonly<Record<StructureType, number>>;
  costsByTargetLevel: Readonly<Record<StructureType, readonly ResourceCost[]>>;
  durationOverridesByTargetLevel?: Readonly<Partial<Record<StructureType, readonly (number | null)[]>>>;
};

export type PlanetBaseCapacityRules = {
  baseCapacity: Readonly<PlanetBaseResources>;
  capacityByTotalTradeCenterLevel: readonly number[];
  planetaryStorageCapacityPpmByLevel: readonly number[];
};

const v1CostsByTargetLevel = Object.fromEntries(STRUCTURE_TYPES.map((type) => [
  type,
  Array.from({ length: type === "citadelRelicCenter" ? 1 : slicePlanetBaseRules.maximumStructureLevel }, (_, index) => {
    const multiplier = slicePlanetBaseRules.levelCostPpm[index]! / 10_000;
    const base = baseBuildCost[type];
    return {
      metal: Math.ceil(base.metal * multiplier),
      gas: Math.ceil(base.gas * multiplier),
      crystal: Math.ceil(base.crystal * multiplier)
    };
  })
])) as unknown as Record<StructureType, readonly ResourceCost[]>;

export const v1PlanetBaseQuoteRules: PlanetBaseQuoteRules = {
  ruleVersion: slicePlanetBaseRules.ruleVersion,
  maximumStructureLevel: slicePlanetBaseRules.maximumStructureLevel,
  efficiencyQuotePpm: slicePlanetBaseRules.efficiencyQuotePpm,
  levelDurationPpm: slicePlanetBaseRules.levelDurationPpm,
  minimumStructureTaskDurationMs: slicePlanetBaseRules.minimumStructureTaskDurationMs,
  removalDurationPpm: slicePlanetBaseRules.removalDurationPpm,
  removalRefundPpm: slicePlanetBaseRules.removalRefundPpm,
  baseBuildDurationMs,
  costsByTargetLevel: v1CostsByTargetLevel
};

export const v2PlanetBaseQuoteRules: PlanetBaseQuoteRules = {
  ruleVersion: slicePlanetBaseV2Rules.ruleVersion,
  maximumStructureLevel: slicePlanetBaseV2Rules.maximumStructureLevel,
  efficiencyQuotePpm: slicePlanetBaseV2Rules.efficiencyQuotePpm,
  levelDurationPpm: slicePlanetBaseV2Rules.levelDurationPpm,
  minimumStructureTaskDurationMs: slicePlanetBaseRules.minimumStructureTaskDurationMs,
  removalDurationPpm: slicePlanetBaseRules.removalDurationPpm,
  removalRefundPpm: slicePlanetBaseRules.removalRefundPpm,
  baseBuildDurationMs: slicePlanetBaseV2Rules.baseBuildDurationMs,
  costsByTargetLevel: slicePlanetBaseV2Rules.costsByTargetLevel
};

export const v3PlanetBaseQuoteRules: PlanetBaseQuoteRules = {
  ruleVersion: slicePlanetBaseV3Rules.ruleVersion,
  maximumStructureLevel: slicePlanetBaseV3Rules.maximumStructureLevel,
  efficiencyQuotePpm: slicePlanetBaseV3Rules.efficiencyQuotePpm,
  levelDurationPpm: slicePlanetBaseV3Rules.levelDurationPpm,
  minimumStructureTaskDurationMs: slicePlanetBaseRules.minimumStructureTaskDurationMs,
  removalDurationPpm: slicePlanetBaseRules.removalDurationPpm,
  removalRefundPpm: slicePlanetBaseRules.removalRefundPpm,
  baseBuildDurationMs: slicePlanetBaseV3Rules.baseBuildDurationMs,
  costsByTargetLevel: slicePlanetBaseV3Rules.costsByTargetLevel
};

export const v4PlanetBaseQuoteRules: PlanetBaseQuoteRules = {
  ruleVersion: slicePlanetBaseV4Rules.ruleVersion,
  maximumStructureLevel: slicePlanetBaseV4Rules.maximumStructureLevel,
  efficiencyQuotePpm: slicePlanetBaseV4Rules.efficiencyQuotePpm,
  levelDurationPpm: slicePlanetBaseV4Rules.levelDurationPpm,
  minimumStructureTaskDurationMs: slicePlanetBaseRules.minimumStructureTaskDurationMs,
  removalDurationPpm: slicePlanetBaseRules.removalDurationPpm,
  removalRefundPpm: slicePlanetBaseRules.removalRefundPpm,
  baseBuildDurationMs: slicePlanetBaseV4Rules.baseBuildDurationMs,
  costsByTargetLevel: slicePlanetBaseV4Rules.costsByTargetLevel,
  durationOverridesByTargetLevel: slicePlanetBaseV4Rules.durationOverridesByTargetLevel
};

export const v5PlanetBaseQuoteRules: PlanetBaseQuoteRules = {
  ...v4PlanetBaseQuoteRules,
  ruleVersion: slicePlanetBaseV5Rules.ruleVersion,
  costsByTargetLevel: slicePlanetBaseV5Rules.costsByTargetLevel
};

// Only new build/upgrade work uses the current radar policies. Historical
// quote accessors, frozen jobs/receipts, and removal quotes retain their
// original base-rule costs and durations.
export function quoteNewStructureTaskWithRules(
  input: Parameters<typeof quoteStructureTaskWithRules>[0],
  rules: PlanetBaseQuoteRules
): ReturnType<typeof quoteStructureTaskWithRules> {
  const currentEfficiencyRules = {
    ...rules,
    efficiencyQuotePpm: ORIGINAL_PLANET_EFFICIENCY_PPM
  };
  return quoteStructureTaskWithRules(input, input.type !== 'scanningArray' ? currentEfficiencyRules : {
    ...currentEfficiencyRules,
    costsByTargetLevel: {
      ...rules.costsByTargetLevel,
      scanningArray: radarUpgradeCostRules.costsByTargetLevel
    },
    durationOverridesByTargetLevel: {
      ...rules.durationOverridesByTargetLevel,
      scanningArray: radarUpgradeDurationRules.minutesByTargetLevel.map(minutes => minutes * 60_000)
    }
  });
}

export function quoteStructureTaskWithRules(input: {
  type: StructureType;
  targetLevel: number;
  efficiency: number;
  speciesEfficiencyPpm?: 10_000 | 11_000 | 12_000;
}, rules: PlanetBaseQuoteRules): {
  cost: PlanetBaseResources;
  durationMs: number;
  ruleVersion: string;
} {
  const costs = rules.costsByTargetLevel[input.type];
  if (!Number.isInteger(input.targetLevel) || input.targetLevel < 1
    || input.targetLevel > rules.maximumStructureLevel
    || !costs?.[input.targetLevel - 1]) {
    throw new Error("Target structure level must be within the building catalog level cap");
  }
  if (!Number.isInteger(input.efficiency) || input.efficiency < 1 || input.efficiency > 10) {
    throw new Error("Planet efficiency must be an integer between 1 and 10");
  }
  const speciesEfficiencyPpm = input.speciesEfficiencyPpm ?? 10_000;
  if (![10_000, 11_000, 12_000].includes(speciesEfficiencyPpm)) {
    throw new Error("Species efficiency must use the 0%, 10%, or 20% affinity tier");
  }
  const speciesCostPpm = 20_000 - speciesEfficiencyPpm;
  const efficiencyPpm = rules.efficiencyQuotePpm[input.efficiency - 1]!;
  const levelDurationPpm = rules.levelDurationPpm[input.targetLevel - 1]!;
  const baseCost = costs[input.targetLevel - 1]!;
  const quoteResource = (amount: number) => Math.ceil(
    ((amount * efficiencyPpm) / 10_000) * speciesCostPpm / 10_000
  );
  return {
    cost: {
      metal: quoteResource(baseCost.metal),
      gas: quoteResource(baseCost.gas),
      crystal: quoteResource(baseCost.crystal)
    },
    durationMs: (() => {
      const override = rules.durationOverridesByTargetLevel?.[input.type]?.[input.targetLevel - 1];
      if (override !== null && override !== undefined) {
        return Math.max(rules.minimumStructureTaskDurationMs, Math.ceil(
          (override * efficiencyPpm / 10_000) * speciesCostPpm / 10_000
        ));
      }
      return Math.max(rules.minimumStructureTaskDurationMs, Math.ceil(
        ((rules.baseBuildDurationMs[input.type]! * levelDurationPpm * efficiencyPpm)
          / 100_000_000) * speciesCostPpm / 10_000
      ));
    })(),
    ruleVersion: rules.ruleVersion
  };
}

export function quoteStructureRemovalWithRules(input: {
  type: StructureType;
  currentLevel: number;
  efficiency: number;
  speciesEfficiencyPpm?: 10_000 | 11_000 | 12_000;
}, rules: PlanetBaseQuoteRules): {
  refund: PlanetBaseResources;
  durationMs: number;
  ruleVersion: string;
} {
  const costs = rules.costsByTargetLevel[input.type];
  if (!Number.isInteger(input.currentLevel) || input.currentLevel < 1
    || input.currentLevel > rules.maximumStructureLevel
    || !costs?.[input.currentLevel - 1]) {
    throw new Error("Current structure level must be within the building catalog level cap");
  }

  const currentLevelQuote = quoteStructureTaskWithRules({
    type: input.type,
    targetLevel: input.currentLevel,
    efficiency: input.efficiency,
    speciesEfficiencyPpm: input.speciesEfficiencyPpm
  }, rules);
  const cumulativeCost: PlanetBaseResources = { metal: 0, gas: 0, crystal: 0 };
  for (let level = 1; level <= input.currentLevel; level += 1) {
    const quote = quoteStructureTaskWithRules({
      type: input.type,
      targetLevel: level,
      efficiency: input.efficiency,
      speciesEfficiencyPpm: input.speciesEfficiencyPpm
    }, rules);
    cumulativeCost.metal += quote.cost.metal;
    cumulativeCost.gas += quote.cost.gas;
    cumulativeCost.crystal += quote.cost.crystal;
  }
  const refundResource = (amount: number) =>
    Math.floor(amount * rules.removalRefundPpm / 10_000);

  return {
    refund: {
      metal: refundResource(cumulativeCost.metal),
      gas: refundResource(cumulativeCost.gas),
      crystal: refundResource(cumulativeCost.crystal)
    },
    durationMs: Math.max(
      rules.minimumStructureTaskDurationMs,
      Math.ceil(currentLevelQuote.durationMs * rules.removalDurationPpm / 10_000)
    ),
    ruleVersion: rules.ruleVersion
  };
}

/** New removal commands use the restored curve; historical quote replay stays versioned. */
export function quoteNewStructureRemovalWithRules(
  input: Parameters<typeof quoteStructureRemovalWithRules>[0],
  rules: PlanetBaseQuoteRules
): ReturnType<typeof quoteStructureRemovalWithRules> {
  return quoteStructureRemovalWithRules(input, {
    ...rules,
    efficiencyQuotePpm: ORIGINAL_PLANET_EFFICIENCY_PPM
  });
}

export function calculateTradeCenterCapacity(
  totalTradeCenterLevel: number,
  storageTechnologyLevel = 0,
  commanderStorageMultiplierPpm = 1_000_000,
  rules: PlanetBaseCapacityRules = slicePlanetBaseV2Rules
): PlanetBaseResources {
  if (!Number.isInteger(totalTradeCenterLevel) || totalTradeCenterLevel < 0
    || totalTradeCenterLevel >= rules.capacityByTotalTradeCenterLevel.length) {
    throw new RangeError("Total trade-center level must be within the capacity table");
  }
  if (!Number.isInteger(storageTechnologyLevel) || storageTechnologyLevel < 0
    || storageTechnologyLevel >= rules.planetaryStorageCapacityPpmByLevel.length) {
    throw new RangeError("Storage technology level must be within the capacity table");
  }
  if (!Number.isInteger(commanderStorageMultiplierPpm) || commanderStorageMultiplierPpm < 0) {
    throw new RangeError("Commander storage multiplier must be a non-negative integer");
  }
  const raw = rules.capacityByTotalTradeCenterLevel[totalTradeCenterLevel]!;
  const technologyPpm = rules.planetaryStorageCapacityPpmByLevel[storageTechnologyLevel]!;
  const capacity = Math.floor(raw * technologyPpm / 10_000);
  return {
    metal: applyCommanderMultiplier(capacity, commanderStorageMultiplierPpm),
    gas: applyCommanderMultiplier(capacity, commanderStorageMultiplierPpm),
    crystal: applyCommanderMultiplier(capacity, commanderStorageMultiplierPpm)
  };
}

export function getRuleBuildingDefinition(
  type: StructureType,
  rules: PlanetBaseQuoteRules
): Pick<BuildingDefinition, "key" | "maxLevel"> {
  const costs = rules.costsByTargetLevel[type];
  if (!costs) throw new Error(`Unknown building definition: ${type}`);
  return { key: type, maxLevel: costs.length };
}
