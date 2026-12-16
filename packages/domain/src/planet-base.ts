import {
  slicePlanetBaseRules,
  type StructureType
} from "@gofa/content/planet-base-rules";
import { getBuildingDefinition, getBuildingDefinitionV5 } from "@gofa/content/entity-catalog";

export type PlanetBaseResources = {
  metal: number;
  gas: number;
  crystal: number;
};

export type PlanetStructure = {
  id: string;
  type: StructureType;
  level: number;
  slotIndex?: number;
};

export type PlanetStructureProductionContribution = {
  structureId: string;
  resource: keyof PlanetBaseResources;
  currentPerHour: number;
  nextLevelPerHour: number | null;
  currentPlanetPerHour: number;
  nextPlanetPerHour: number | null;
};

export type StructureCommand = {
  action: "build" | "upgrade" | "remove";
  type: StructureType;
  structureId?: string;
  slotIndex?: number;
};

export type StructureCommandValidation =
  | { ok: true }
  | {
    ok: false;
    code:
      | "LEVEL_CAP_REACHED"
      | "HQ_LEVEL_REQUIRED"
      | "SLOT_UNAVAILABLE"
      | "DUPLICATE_STRUCTURE"
      | "CITADEL_REQUIRED"
      | "HEADQUARTERS_IMMUTABLE"
      | "STRUCTURE_NOT_FOUND";
  };

const RESOURCE_TYPES = ["metal", "gas", "crystal"] as const;
const EXTRACTOR_RESOURCE: Partial<Record<StructureType, keyof PlanetBaseResources>> = {
  metalExtractor: "metal",
  gasExtractor: "gas",
  crystalExtractor: "crystal"
};
const HOUR_MS = 3_600_000;

export const planetBasePresentationRules = Object.freeze({
  maximumStructureLevel: getBuildingDefinition("headquarters").maxLevel,
  storageCapacityPerLevel: slicePlanetBaseRules.storageCapacityPerLevel
});

export function getPlanetBuildingDefinition(type: StructureType) {
  return getBuildingDefinitionV5(type);
}

function invalidStructureLevel(level: number, type: StructureType = "headquarters"): boolean {
  return !Number.isInteger(level) || level < 1 || level > getBuildingDefinition(type).maxLevel;
}

function currentStructure(
  structures: readonly PlanetStructure[],
  command: StructureCommand
): PlanetStructure | undefined {
  return structures.find((structure) => structure.id === command.structureId && structure.type === command.type);
}

export function calculatePlanetProduction<T extends Pick<PlanetStructure, "type" | "level">>(
  input: {
    structures: readonly T[];
    abundance: PlanetBaseResources;
    speciesEfficiencyPpm: PlanetBaseResources;
  }
): PlanetBaseResources {
  const production: PlanetBaseResources = { metal: 0, gas: 0, crystal: 0 };
  for (const resource of RESOURCE_TYPES) {
    const abundance = input.abundance[resource];
    const speciesEfficiencyPpm = input.speciesEfficiencyPpm[resource];
    if (!Number.isFinite(abundance) || abundance <= 0
      || !Number.isInteger(abundance * 2)
      || !Number.isInteger(speciesEfficiencyPpm) || speciesEfficiencyPpm <= 0) {
      throw new Error("Production abundance and species efficiency must use valid integer ppm inputs");
    }
    const abundancePpm = Math.round(abundance * 10_000);
    production[resource] = Math.floor(
      (slicePlanetBaseRules.baseProductionPerHour * abundancePpm * speciesEfficiencyPpm)
      / 100_000_000
    );
  }

  for (const structure of input.structures) {
    const resource = EXTRACTOR_RESOURCE[structure.type];
    if (!resource) continue;
    if (invalidStructureLevel(structure.level, structure.type)) {
      throw new Error("Structure level must be within the building catalog level cap");
    }
    const levelPpm = slicePlanetBaseRules.levelProductionPpm[structure.level - 1]!;
    const baseProduction = Math.floor(
      (slicePlanetBaseRules.baseProductionPerHour
        * Math.round(input.abundance[resource] * 10_000)
        * input.speciesEfficiencyPpm[resource])
      / 100_000_000
    );
    production[resource] += Math.floor((baseProduction * levelPpm) / 10_000);
  }

  return production;
}

export function calculatePlanetStructureProductionContributions<
  T extends Pick<PlanetStructure, "id" | "type" | "level">
>(input: {
  structures: readonly T[];
  abundance: PlanetBaseResources;
  speciesEfficiencyPpm: PlanetBaseResources;
  productionPpm: number | PlanetBaseResources;
}): PlanetStructureProductionContribution[] {
  const productionPpm = typeof input.productionPpm === "number"
    ? { metal: input.productionPpm, gas: input.productionPpm, crystal: input.productionPpm }
    : input.productionPpm;
  if (Object.values(productionPpm).some((value) => !Number.isInteger(value) || value < 10_000)) {
    throw new Error("Production modifiers must be integers of at least 10000 ppm");
  }
  const applyProductionModifier = (resource: keyof PlanetBaseResources, value: number) =>
    Math.floor((value * productionPpm[resource]) / 10_000);
  const currentPlanetProduction = calculatePlanetProduction(input);

  return input.structures.flatMap<PlanetStructureProductionContribution>((structure) => {
    const resource = EXTRACTOR_RESOURCE[structure.type];
    if (!resource) return [];
    const withoutStructure = input.structures.filter((candidate) => candidate.id !== structure.id);
    const withoutProduction = calculatePlanetProduction({
      structures: withoutStructure,
      abundance: input.abundance,
      speciesEfficiencyPpm: input.speciesEfficiencyPpm
    });
    const currentPlanetPerHour = applyProductionModifier(resource, currentPlanetProduction[resource]);
    const withoutPerHour = applyProductionModifier(resource, withoutProduction[resource]);
    if (structure.level >= getBuildingDefinition(structure.type).maxLevel) {
      return [{
        structureId: structure.id,
        resource,
        currentPerHour: currentPlanetPerHour - withoutPerHour,
        nextLevelPerHour: null,
        currentPlanetPerHour,
        nextPlanetPerHour: null
      }];
    }
    const upgradedProduction = calculatePlanetProduction({
      structures: input.structures.map((candidate) => candidate.id === structure.id
        ? { ...candidate, level: candidate.level + 1 }
        : candidate),
      abundance: input.abundance,
      speciesEfficiencyPpm: input.speciesEfficiencyPpm
    });
    const nextPlanetPerHour = applyProductionModifier(resource, upgradedProduction[resource]);
    return [{
      structureId: structure.id,
      resource,
      currentPerHour: currentPlanetPerHour - withoutPerHour,
      nextLevelPerHour: nextPlanetPerHour - withoutPerHour,
      currentPlanetPerHour,
      nextPlanetPerHour
    }];
  });
}

export function accruePlanetEconomy(input: {
  inventory: PlanetBaseResources;
  remainderMilli: PlanetBaseResources;
  perHour: PlanetBaseResources;
  capacity: PlanetBaseResources;
  elapsedMs: number;
}): { inventory: PlanetBaseResources; remainderMilli: PlanetBaseResources } {
  if (!Number.isInteger(input.elapsedMs) || input.elapsedMs < 0) {
    throw new Error("Elapsed time must be a non-negative integer number of milliseconds");
  }

  const inventory = { ...input.inventory };
  const remainderMilli = { ...input.remainderMilli };
  for (const resource of RESOURCE_TYPES) {
    const values = [
      input.inventory[resource],
      input.remainderMilli[resource],
      input.perHour[resource],
      input.capacity[resource]
    ];
    if (values.some((value) => !Number.isFinite(value) || value < 0)) {
      throw new Error("Planet economy resources must be non-negative finite numbers");
    }

    const producedMilli = (input.perHour[resource] * input.elapsedMs * 1_000) / HOUR_MS;
    const totalMilli = input.remainderMilli[resource] + producedMilli;
    const accrued = Math.floor(totalMilli / 1_000);
    inventory[resource] = Math.min(input.capacity[resource], input.inventory[resource] + accrued);
    remainderMilli[resource] = inventory[resource] === input.capacity[resource]
      ? 0
      : totalMilli - accrued * 1_000;
  }

  return { inventory, remainderMilli };
}

export function previewStructureRemovalCapacityLoss(input: {
  inventory: PlanetBaseResources;
  refund: PlanetBaseResources;
  capacityAfterRemoval: PlanetBaseResources;
}): { inventoryAfterRemoval: PlanetBaseResources; lost: PlanetBaseResources } {
  const inventoryAfterRemoval = { metal: 0, gas: 0, crystal: 0 };
  const lost = { metal: 0, gas: 0, crystal: 0 };
  for (const resource of RESOURCE_TYPES) {
    const values = [input.inventory[resource], input.refund[resource], input.capacityAfterRemoval[resource]];
    if (values.some((value) => !Number.isInteger(value) || value < 0)) {
      throw new RangeError("Removal capacity preview resources must be nonnegative integers");
    }
    const total = input.inventory[resource] + input.refund[resource];
    inventoryAfterRemoval[resource] = Math.min(total, input.capacityAfterRemoval[resource]);
    lost[resource] = total - inventoryAfterRemoval[resource];
  }
  return { inventoryAfterRemoval, lost };
}

export function quoteStructureTask(input: {
  type: StructureType;
  targetLevel: number;
  efficiency: number;
  speciesEfficiencyPpm?: 10_000 | 11_000 | 12_000;
}): {
  cost: PlanetBaseResources;
  durationMs: number;
  ruleVersion: typeof slicePlanetBaseRules.ruleVersion;
} {
  if (!Number.isInteger(input.targetLevel) || invalidStructureLevel(input.targetLevel, input.type)) {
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
  const efficiencyPpm = slicePlanetBaseRules.efficiencyQuotePpm[input.efficiency - 1]!;
  const levelCostPpm = slicePlanetBaseRules.levelCostPpm[input.targetLevel - 1]!;
  const levelDurationPpm = slicePlanetBaseRules.levelDurationPpm[input.targetLevel - 1]!;
  getBuildingDefinition(input.type);
  const baseCost = slicePlanetBaseRules.baseBuildCost[input.type];
  const quoteResource = (amount: number) => Math.ceil(
    ((amount * levelCostPpm * efficiencyPpm) / 100_000_000)
      * speciesCostPpm / 10_000
  );
  return {
    cost: {
      metal: quoteResource(baseCost.metal),
      gas: quoteResource(baseCost.gas),
      crystal: quoteResource(baseCost.crystal)
    },
    durationMs: Math.max(slicePlanetBaseRules.minimumStructureTaskDurationMs, Math.ceil(
      ((slicePlanetBaseRules.baseBuildDurationMs[input.type]
        * levelDurationPpm
        * efficiencyPpm)
      / 100_000_000) * speciesCostPpm / 10_000
    )),
    ruleVersion: slicePlanetBaseRules.ruleVersion
  };
}

export function quoteStructureRemoval(input: {
  type: StructureType;
  currentLevel: number;
  efficiency: number;
  speciesEfficiencyPpm?: 10_000 | 11_000 | 12_000;
}): {
  refund: PlanetBaseResources;
  durationMs: number;
  ruleVersion: typeof slicePlanetBaseRules.ruleVersion;
} {
  if (!Number.isInteger(input.currentLevel) || invalidStructureLevel(input.currentLevel, input.type)) {
    throw new Error("Current structure level must be within the building catalog level cap");
  }

  const currentLevelQuote = quoteStructureTask({
    type: input.type,
    targetLevel: input.currentLevel,
    efficiency: input.efficiency,
    speciesEfficiencyPpm: input.speciesEfficiencyPpm
  });
  const cumulativeCost: PlanetBaseResources = { metal: 0, gas: 0, crystal: 0 };
  for (let level = 1; level <= input.currentLevel; level += 1) {
    const quote = quoteStructureTask({
      type: input.type,
      targetLevel: level,
      efficiency: input.efficiency,
      speciesEfficiencyPpm: input.speciesEfficiencyPpm
    });
    for (const resource of RESOURCE_TYPES) cumulativeCost[resource] += quote.cost[resource];
  }
  const refundResource = (amount: number) =>
    Math.floor((amount * slicePlanetBaseRules.removalRefundPpm) / 10_000);

  return {
    refund: {
      metal: refundResource(cumulativeCost.metal),
      gas: refundResource(cumulativeCost.gas),
      crystal: refundResource(cumulativeCost.crystal)
    },
    durationMs: Math.max(slicePlanetBaseRules.minimumStructureTaskDurationMs, Math.ceil(
      (currentLevelQuote.durationMs * slicePlanetBaseRules.removalDurationPpm) / 10_000
    )),
    ruleVersion: slicePlanetBaseRules.ruleVersion
  };
}

export function validateStructureCommand(input: {
  structures: readonly PlanetStructure[];
  slots: number;
  isCitadel: boolean;
  command: StructureCommand;
}): StructureCommandValidation {
  if (input.command.type === "citadelRelicCenter" && !input.isCitadel) {
    return { ok: false, code: "CITADEL_REQUIRED" };
  }

  const existing = currentStructure(input.structures, input.command);
  if (input.command.action === "upgrade") {
    if (!existing) return { ok: false, code: "STRUCTURE_NOT_FOUND" };
    if (existing.level >= getBuildingDefinitionV5(existing.type).maxLevel) {
      return { ok: false, code: "LEVEL_CAP_REACHED" };
    }
    const headquartersLevel = input.structures.find(
      (structure) => structure.type === "headquarters"
    )?.level ?? 0;
    if (input.command.type !== "headquarters" && headquartersLevel < existing.level + 1) {
      return { ok: false, code: "HQ_LEVEL_REQUIRED" };
    }
    return { ok: true };
  }

  if (input.command.action === "remove") {
    return existing ? { ok: true } : { ok: false, code: "STRUCTURE_NOT_FOUND" };
  }

  if ((input.command.type === "headquarters" || input.command.type === "citadelRelicCenter")
    && input.structures.some((structure) => structure.type === input.command.type)) {
    return { ok: false, code: "DUPLICATE_STRUCTURE" };
  }
  const occupiedSlots = new Set(input.structures.map((structure) => structure.slotIndex));
  const slotIndex = input.command.slotIndex;
  if (!Number.isInteger(input.slots) || input.slots < 1
    || (slotIndex !== undefined && (slotIndex < 0 || slotIndex >= input.slots || occupiedSlots.has(slotIndex)))
    || (slotIndex === undefined && input.structures.length >= input.slots)) {
    return { ok: false, code: "SLOT_UNAVAILABLE" };
  }
  const headquartersLevel = input.structures.find(
    (structure) => structure.type === "headquarters"
  )?.level ?? 0;
  if (input.command.type !== "headquarters" && headquartersLevel < 1) {
    return { ok: false, code: "HQ_LEVEL_REQUIRED" };
  }
  return { ok: true };
}

export function degradeStructuresAfterOccupation<T extends Pick<PlanetStructure, "level">>(
  structures: readonly T[]
): T[] {
  return structures.map((structure) => ({
    ...structure,
    level: Math.max(1, structure.level - 1)
  }));
}
