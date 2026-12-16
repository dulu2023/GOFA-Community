import {
  BLUEPRINT_TYPES,
  isOriginalProductionItem,
  GODSTONE_TYPES,
  PLANET_TECHNOLOGY_TYPES,
  sliceStructureFunctionRules,
  type BlueprintType,
  type PlanetTechnologyType,
  type StructureFunctionItemKey,
  type StructureFunctionKind
} from "@gofa/content/structure-function-rules";
import {
  sliceStructureFunctionV2Rules
} from "@gofa/content/structure-function-rules-v2";
import {
  sliceStructureFunctionV3Rules
} from "@gofa/content/structure-function-rules-v3";
import {
  sliceStructureFunctionV4Rules
} from "@gofa/content/structure-function-rules-v4";
import type { StructureType } from "@gofa/content/planet-base-rules";
import {sliceStructureFunctionV5Rules} from '@gofa/content/structure-function-rules-v5';
import { getShipDefinition } from "@gofa/content/entity-catalog";
import type { PlanetBaseResources } from "./planet-base.js";
import {applyCommanderMultiplier} from './commander-skills.js';
import {resourceTradeRate,resourceTradeProceeds,resourceTradeYieldBasisPoints} from './resource-trade.js';

/** Keep rounding order identical for read quotes and authoritative submissions. */
export function quoteAdjustedStructureFunction(input: Parameters<typeof quoteStructureFunction>[0] & {
  localEfficiencyPpm?: number;
  engineeringDurationMultiplierPpm?: number;
  /** Frozen event multiplier supplied by the authoritative quote caller. */
  productionEventPpm?: number;
}) {
  const base = quoteStructureFunction(input);
  if ((input.ruleVersion === 'slice-structure-function-4' || input.ruleVersion === 'slice-structure-function-5') && (input.kind === "quickScan" || input.kind === "deepScan")) return base;
  const local = input.localEfficiencyPpm ?? 10_000;
  const duration = local === 10_000 ? base.durationMs : Math.max(1_000, Math.floor(base.durationMs * local / 10_000));
  const adjusted = {...base, cost: local === 10_000 ? base.cost : {
    metal: Math.floor(base.cost.metal * local / 10_000),
    gas: Math.floor(base.cost.gas * local / 10_000),
    crystal: Math.floor(base.cost.crystal * local / 10_000)
  }, durationMs: Math.max(1_000, applyCommanderMultiplier(duration, input.engineeringDurationMultiplierPpm ?? 1_000_000))};
  const eventPpm = input.productionEventPpm ?? 10_000;
  if (!Number.isInteger(eventPpm) || eventPpm < 1 || eventPpm > 10_000) {
    throw new RangeError("Production event multiplier must be between 1 and 10000 ppm");
  }
  if (eventPpm === 10_000 || (input.kind !== "buildShip" && input.kind !== "buildCarrier")) return adjusted;
  return {
    ...adjusted,
    cost: {
      metal: Math.floor(adjusted.cost.metal * eventPpm / 10_000),
      gas: Math.floor(adjusted.cost.gas * eventPpm / 10_000),
      crystal: Math.floor(adjusted.cost.crystal * eventPpm / 10_000)
    },
    durationMs: Math.max(1_000, Math.floor(adjusted.durationMs * eventPpm / 10_000))
  };
}

/** Monotonic integer quote, including zero-cost units and every discount floor. */
export function maximumAffordableFunctionQuantity(inventory: PlanetBaseResources, cap: number, quote: (quantity: number) => {cost: PlanetBaseResources}) {
  let low = 0, high = cap;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2), cost = quote(middle).cost;
    if (cost.metal <= inventory.metal && cost.gas <= inventory.gas && cost.crystal <= inventory.crystal) low = middle;
    else high = middle - 1;
  }
  return low;
}

export type StructureFunctionCommand = {
  kind: StructureFunctionKind;
  itemKey: StructureFunctionItemKey;
  quantity: number;
  targetLevel?: number;
};

export type StructureFunctionRuleVersion =
  | "slice-structure-function-1"
  | "slice-structure-function-2"
  | "slice-structure-function-3"
  | "slice-structure-function-4"
  | "slice-structure-function-5";

function configuredStructureFunctionRuleVersion(): StructureFunctionRuleVersion {
  const value = process.env.STRUCTURE_FUNCTION_RULE_VERSION;
  if (value === undefined) return sliceStructureFunctionRules.ruleVersion;
  if (value === sliceStructureFunctionV5Rules.ruleVersion) return value;
  if (value === sliceStructureFunctionV4Rules.ruleVersion) return value;
  if (value === sliceStructureFunctionV3Rules.ruleVersion) return value;
  if (value === sliceStructureFunctionV2Rules.ruleVersion) return value;
  if (value === sliceStructureFunctionRules.ruleVersion) return value;
  throw new Error(`Unsupported STRUCTURE_FUNCTION_RULE_VERSION: ${value}`);
}

function structureFunctionRulesForVersion(version: StructureFunctionRuleVersion) {
  if (version === sliceStructureFunctionV5Rules.ruleVersion) return sliceStructureFunctionV5Rules;
  if (version === sliceStructureFunctionV4Rules.ruleVersion) return sliceStructureFunctionV4Rules;
  if (version === sliceStructureFunctionV3Rules.ruleVersion) return sliceStructureFunctionV3Rules;
  if (version === sliceStructureFunctionV2Rules.ruleVersion) return sliceStructureFunctionV2Rules;
  if (version === sliceStructureFunctionRules.ruleVersion) return sliceStructureFunctionRules;
  throw new Error(`Unsupported STRUCTURE_FUNCTION_RULE_VERSION: ${version}`);
}

export type StructureFunctionValidation =
  | { ok: true }
  | { ok: false; code:
    | "FUNCTION_NOT_SUPPORTED"
    | "STRUCTURE_FUNCTION_BUSY"
    | "STRUCTURE_LEVEL_REQUIRED"
    | "BLUEPRINT_REQUIRED"
    | "BLUEPRINT_CERTIFICATION_REQUIRED"
    | "BLUEPRINT_CERTIFICATION_ALREADY_COMPLETE"
    | "BLUEPRINT_ADAPTATION_REQUIRED"
    | "CITADEL_REQUIRED"
    | "CITADEL_COLOR_MISMATCH"
    | "RELIC_PRODUCTION_AUTOMATIC"
    | "INVALID_QUANTITY"
    | "TECHNOLOGY_LEVEL_CAP"
    | "BLUEPRINT_ALREADY_RESEARCHED"
    | "BLUEPRINT_ITEM_REQUIRED"
    | "TECHNOLOGY_SLOT_OCCUPIED"
    | "TECHNOLOGY_SLOTS_FULL"
    | "TECHNOLOGY_ASSIGNED_TO_OTHER_LAB"
    | "BLUEPRINT_RESEARCH_MOVED_TO_MOTHERSHIP"
    | "SCAN_MISSION_ALREADY_PRESENT" };

export type PlanetTechnologyLevels = Partial<Record<PlanetTechnologyType, number>>;
export type PlanetTechnologySlot = {
  type: PlanetTechnologyType;
  structureId: string;
  slotIndex: number;
};
export type PlanetBlueprintIntegrationStatus = "certifying" | "certified" | "adapting" | "adapted";
export type PlanetBlueprintIntegrationLevels = Partial<Record<BlueprintType, number>>;

function laboratoryStage(level: number, rules = structureFunctionRulesForVersion(configuredStructureFunctionRuleVersion())) {
  if (!Number.isInteger(level) || level < 1 || level > 20) {
    throw new RangeError("Laboratory level must be between 1 and 20");
  }
  return [...rules.laboratory.stages]
    .reverse()
    .find((stage) => level >= stage.minimumLevel)!;
}

export function laboratorySlotCount(level: number): number;
export function laboratorySlotCount(level: number, ruleVersion: StructureFunctionRuleVersion): number;
export function laboratorySlotCount(
  level: number,
  ruleVersionOrMapIndex?: StructureFunctionRuleVersion | number
): number {
  const ruleVersion = typeof ruleVersionOrMapIndex === "string" ? ruleVersionOrMapIndex : undefined;
  return laboratoryStage(
    level,
    structureFunctionRulesForVersion(ruleVersion ?? configuredStructureFunctionRuleVersion())
  ).slotCount;
}

export function laboratoryTechnologyLevelCap(level: number): number;
export function laboratoryTechnologyLevelCap(level: number, ruleVersion: StructureFunctionRuleVersion): number;
export function laboratoryTechnologyLevelCap(
  level: number,
  ruleVersionOrMapIndex?: StructureFunctionRuleVersion | number
): number {
  const ruleVersion = typeof ruleVersionOrMapIndex === "string" ? ruleVersionOrMapIndex : undefined;
  return laboratoryStage(
    level,
    structureFunctionRulesForVersion(ruleVersion ?? configuredStructureFunctionRuleVersion())
  ).technologyLevelCap;
}

function validQuantity(quantity: number, rules = structureFunctionRulesForVersion(configuredStructureFunctionRuleVersion())): boolean {
  return Number.isInteger(quantity)
    && quantity > 0
    && quantity <= rules.maximumQuantity;
}

function efficiencyPpm(level: number, rules = structureFunctionRulesForVersion(configuredStructureFunctionRuleVersion())): number {
  if (!Number.isInteger(level) || level < 1 || level > 20) {
    throw new RangeError("Structure level must be between 1 and 20");
  }
  const discount = Math.min(
    rules.maximumEfficiencyDiscountPpm,
    (level - 1) * rules.efficiencyPpmPerLevel
  );
  return 10_000 - discount;
}

export function quoteStructureFunction(input: {
  kind: StructureFunctionKind;
  itemKey: StructureFunctionItemKey;
  quantity: number;
  structureLevel: number;
  targetLevel?: number;
  speciesEfficiencyPpm?: 10_000 | 11_000 | 12_000;
  ruleVersion?: StructureFunctionRuleVersion;
}): { cost: PlanetBaseResources; durationMs: number; ruleVersion: string } {
  const rules = structureFunctionRulesForVersion(input.ruleVersion ?? configuredStructureFunctionRuleVersion());
  const definitions = rules.definitions;
  const definition = definitions[input.itemKey];
  if (definition.kind === "buildShip") getShipDefinition(input.itemKey);
  const blueprintCommand = (input.kind === "certifyBlueprint" || input.kind === "adaptBlueprint")
    && definition.kind === "researchBlueprint";
  if (definition.kind !== input.kind && !blueprintCommand) throw new Error("Function item does not match function kind");
  if (!validQuantity(input.quantity, rules)) {
    throw new RangeError(`Function quantity must be between 1 and ${rules.maximumQuantity}`);
  }
  const speciesEfficiencyPpm = input.speciesEfficiencyPpm ?? 10_000;
  if (![10_000, 11_000, 12_000].includes(speciesEfficiencyPpm)) {
    throw new RangeError("Species efficiency must use the 0%, 10%, or 20% affinity tier");
  }
  const speciesCostPpm = 20_000 - speciesEfficiencyPpm;
  const ordinaryLevelPpm = efficiencyPpm(input.structureLevel, rules);
  const levelPpm = definition.kind==='extractGodstone'&&rules.ruleVersion===sliceStructureFunctionV5Rules.ruleVersion
    ? 10_000-(input.structureLevel-1)*sliceStructureFunctionV5Rules.relic.efficiencyPpmPerLevel : ordinaryLevelPpm;
  if (input.kind === "certifyBlueprint" || (input.kind === "adaptBlueprint" && input.targetLevel !== undefined)) {
    // lab-blueprint-direct-1: user-authorized reconstruction, not original prices.
    // New research consumes an item and replaces the old lightweight certification.
    // Existing jobs retain their frozen paidCost and completesAt.
    const base = {
      cost: { metal: definition.cost.metal * 10, gas: definition.cost.gas * 10, crystal: definition.cost.crystal * 10 },
      durationMs: definition.durationMs * 60
    };
    const researchMultiplier = 1 + Math.max(0, (input.targetLevel ?? 1) - 1) * 0.25;
    const scale = (value: number) => Math.floor(Math.floor(value * researchMultiplier * levelPpm / 10_000) * speciesCostPpm / 10_000);
    return {
      cost: { metal: scale(base.cost.metal), gas: scale(base.cost.gas), crystal: scale(base.cost.crystal) },
      durationMs: Math.max(1_000, scale(base.durationMs)),
      ruleVersion: rules.ruleVersion
    };
  }
  if (input.kind === "adaptBlueprint") {
    const base = rules.laboratory.blueprintAdaptation;
    // Historical one-off adaptation quotes remain unchanged.
    const scale = (value: number) => Math.floor(Math.floor(value * levelPpm / 10_000) * speciesCostPpm / 10_000);
    return {
      cost: { metal: scale(base.cost.metal), gas: scale(base.cost.gas), crystal: scale(base.cost.crystal) },
      durationMs: Math.max(1_000, scale(base.durationMs)),
      ruleVersion: rules.ruleVersion
    };
  }
  const researchTargetPpm = definition.kind === "researchTechnology"
    ? 10_000 + Math.max(0, (input.targetLevel ?? 1) - 1)
      * rules.technologyCostPpmPerTargetLevel
    : 10_000;
  const scale = (value: number) => Math.floor(
    Math.floor(value * input.quantity * levelPpm * researchTargetPpm / 100_000_000)
      * speciesCostPpm / 10_000
  );
  if (definition.kind === "quickScan" || definition.kind === "deepScan") {
    return {
      cost: { metal: 0, gas: 0, crystal: 0 },
      durationMs: definition.durationMs,
      ruleVersion: rules.ruleVersion
    };
  }
  return {
    cost: {
      metal: scale(definition.cost.metal),
      gas: scale(definition.cost.gas),
      crystal: scale(definition.cost.crystal)
    },
    durationMs: Math.max(1_000, scale(definition.durationMs)),
    ruleVersion: rules.ruleVersion
  };
}

export function validateStructureFunctionCommand(input: {
  structureType: StructureType;
  structureLevel: number;
  hasActiveJob: boolean;
  isCitadelPlanet: boolean;
  citadelType?: 'red'|'yellow'|'blue'|null;
  researchedBlueprints: readonly BlueprintType[];
  blueprintIntegrationLevels?: PlanetBlueprintIntegrationLevels;
  technologyLevels?: PlanetTechnologyLevels;
  technologyAssignments?: Partial<Record<PlanetTechnologyType, string>>;
  technologySlots?: readonly PlanetTechnologySlot[];
  /** Blueprint certifications are permanent occupants of the same lab slots. */
  blueprintIntegrationCount?: number;
  structureId?: string;
  slotTechnology?: PlanetTechnologyType | null;
  blueprintItemCounts?: Partial<Record<BlueprintType, number>>;
  blueprintIntegrations?: Partial<Record<BlueprintType, PlanetBlueprintIntegrationStatus>>;
  /** @deprecated Fleet missions never block an array; only hasActiveJob does. */
  hasActiveScanMission?: boolean;
  ruleVersion?: StructureFunctionRuleVersion;
  command: StructureFunctionCommand;
}): StructureFunctionValidation {
  const rules = structureFunctionRulesForVersion(input.ruleVersion ?? configuredStructureFunctionRuleVersion());
  if (rules.ruleVersion === "slice-structure-function-5" && !isOriginalProductionItem(input.command.itemKey)) {
    return { ok: false, code: "FUNCTION_NOT_SUPPORTED" };
  }
  const definition = rules.definitions[input.command.itemKey];
  if (definition?.kind === "buildShip") getShipDefinition(input.command.itemKey);
  const blueprintCommand = (input.command.kind === "certifyBlueprint" || input.command.kind === "adaptBlueprint")
    && definition?.kind === "researchBlueprint";
  if (!definition || (!blueprintCommand && definition.kind !== input.command.kind)
    || definition.structureType !== input.structureType) {
    return { ok: false, code: "FUNCTION_NOT_SUPPORTED" };
  }
  if (input.hasActiveJob) return { ok: false, code: "STRUCTURE_FUNCTION_BUSY" };
  if (!validQuantity(input.command.quantity, rules)) return { ok: false, code: "INVALID_QUANTITY" };
  // The shared wallet is an int32 count; no payable Void batch can exceed this.
  // Bound before quoting so a forged giant quantity cannot overflow 24h math.
  if (input.command.itemKey === "carrierVoid" && input.command.quantity > Math.floor(2_147_483_647 / 50)) {
    return {ok:false,code:"INVALID_QUANTITY"};
  }
  if ((definition.kind === "researchTechnology" || definition.kind === "researchBlueprint"
    || input.command.kind === "certifyBlueprint" || input.command.kind === "adaptBlueprint")
    && input.command.quantity !== 1) {
    return { ok: false, code: "INVALID_QUANTITY" };
  }
  if (input.structureLevel < definition.minimumLevel) {
    return { ok: false, code: "STRUCTURE_LEVEL_REQUIRED" };
  }
  if ("blueprint" in definition && input.blueprintIntegrations === undefined
    && !input.researchedBlueprints.includes(definition.blueprint)) {
    return { ok: false, code: "BLUEPRINT_REQUIRED" };
  }
  const blueprintType = (input.command.kind === "certifyBlueprint" || input.command.kind === "adaptBlueprint")
    ? input.command.itemKey as BlueprintType
    : "blueprint" in definition ? definition.blueprint : null;
  if (input.command.kind === "certifyBlueprint") {
    if (!blueprintType) return { ok: false, code: "FUNCTION_NOT_SUPPORTED" };
    if (input.blueprintIntegrations?.[blueprintType] !== undefined) {
      return { ok: false, code: "BLUEPRINT_CERTIFICATION_ALREADY_COMPLETE" };
    }
    if ((input.blueprintItemCounts?.[blueprintType] ?? 0) < 1) {
      return { ok: false, code: "BLUEPRINT_ITEM_REQUIRED" };
    }
    const occupiedTechnologySlots = input.technologySlots?.filter((slot) => slot.structureId === input.structureId).length ?? 0;
    if (occupiedTechnologySlots + (input.blueprintIntegrationCount ?? 0) >= laboratorySlotCount(input.structureLevel)) {
      return { ok: false, code: "TECHNOLOGY_SLOTS_FULL" };
    }
    return { ok: true };
  }
  if (input.command.kind === "adaptBlueprint") {
    if (!blueprintType) return { ok: false, code: "FUNCTION_NOT_SUPPORTED" };
    const status = input.blueprintIntegrations?.[blueprintType];
    if (status !== "certified" && status !== "adapted") {
      return { ok: false, code: "BLUEPRINT_ADAPTATION_REQUIRED" };
    }
    const currentLevel = input.blueprintIntegrationLevels?.[blueprintType] ?? (status === "adapted" ? 6 : 1);
    const maximumLevel = structureFunctionRulesForVersion(input.ruleVersion ?? configuredStructureFunctionRuleVersion()).laboratory.blueprintAdaptation.maximumLevel;
    // New level upgrades use the current lab progression even when the initial
    // blueprint was learned under v1/v2. Historical jobs keep frozen prices.
    if (currentLevel + 1 > Math.min(maximumLevel, laboratoryTechnologyLevelCap(input.structureLevel, sliceStructureFunctionV5Rules.ruleVersion))) return { ok: false, code: "TECHNOLOGY_LEVEL_CAP" };
    return { ok: true };
  }
  if ((definition.kind === "buildShip" || definition.kind === "buildCarrier") && "blueprint" in definition
    && input.blueprintIntegrations !== undefined
    && (!blueprintType || !["certified", "adapted", "adapting"].includes(input.blueprintIntegrations[blueprintType] ?? "")
      || (input.blueprintIntegrationLevels?.[blueprintType] ?? 1) < 1)) {
    return { ok: false, code: "BLUEPRINT_CERTIFICATION_REQUIRED" };
  }
  if (definition.kind === "extractGodstone") {
    if(rules.ruleVersion!==sliceStructureFunctionV5Rules.ruleVersion)return {ok:false,code:'RELIC_PRODUCTION_AUTOMATIC'};
    if(!input.isCitadelPlanet)return {ok:false,code:'CITADEL_REQUIRED'};
    if(!input.citadelType||input.command.itemKey!==`${input.citadelType}Godstone`)return {ok:false,code:'CITADEL_COLOR_MISMATCH'};
    if(input.command.quantity!==1)return {ok:false,code:'INVALID_QUANTITY'};
  }
  if (definition.kind === "researchTechnology") {
    const technology = input.command.itemKey as PlanetTechnologyType;
    const assignedStructureId = input.technologyAssignments?.[technology];
    if (assignedStructureId && assignedStructureId !== input.structureId) {
      return { ok: false, code: "TECHNOLOGY_ASSIGNED_TO_OTHER_LAB" };
    }
    const occupiedSlots = input.technologySlots?.filter((slot) => slot.structureId === input.structureId) ?? [];
    const legacySlotOccupied = !input.technologySlots
      && input.slotTechnology !== undefined
      && input.slotTechnology !== null
      && input.slotTechnology !== technology;
    if (!assignedStructureId
      && (occupiedSlots.length + (input.blueprintIntegrationCount ?? 0) >= laboratorySlotCount(input.structureLevel) || legacySlotOccupied)) {
      return { ok: false, code: "TECHNOLOGY_SLOTS_FULL" };
    }
    const targetLevel = (input.technologyLevels?.[technology] ?? 0) + 1;
    if (targetLevel > laboratoryStage(input.structureLevel, rules).technologyLevelCap) {
      return { ok: false, code: "TECHNOLOGY_LEVEL_CAP" };
    }
  }
  if (definition.kind === "researchBlueprint") {
    return { ok: false, code: "BLUEPRINT_RESEARCH_MOVED_TO_MOTHERSHIP" };
  }
  return { ok: true };
}

export function calculatePlanetStructureModifiers(input: {
  structures: readonly { type: StructureType; level: number }[];
  technologies?: PlanetTechnologyLevels;
  bargainingMultiplierPpm?: number;
}) {
  const rules = structureFunctionRulesForVersion(configuredStructureFunctionRuleVersion());
  const technologies = input.technologies ?? {};
  const sumLevels = (type: StructureType) => input.structures
    .filter((structure) => structure.type === type)
    .reduce((sum, structure) => sum + structure.level, 0);
  const maximumLevel = (type: StructureType) => input.structures
    .filter((structure) => structure.type === type)
    .reduce((maximum, structure) => Math.max(maximum, structure.level), 0);
  const headquartersLevel = maximumLevel("headquarters");
  const tradeCenterLevels = sumLevels("storageTradeCenter");
  const tradeRate = resourceTradeRate(tradeCenterLevels,input.bargainingMultiplierPpm);
  return {
    productionPpm: 10_000,
    resourceProductionPpm: {
      metal: 10_000 + (technologies.metalExtraction ?? 0)
        * rules.extractionTechnologyPpmPerLevel,
      gas: 10_000 + (technologies.gasExtraction ?? 0)
        * rules.extractionTechnologyPpmPerLevel,
      crystal: 10_000 + (technologies.crystalExtraction ?? 0)
        * rules.extractionTechnologyPpmPerLevel
    },
    technologyCapacityBonus: (technologies.planetaryStorage ?? 0)
      * rules.siloTechnologyCapacityPerLevel,
    defensePpm: 10_000
      + sumLevels("planetaryDefense") * rules.planetaryDefensePpmPerLevel
      + (technologies.shipDefense ?? 0)
        * rules.fortificationTechnologyPpmPerLevel,
    scanLevel: maximumLevel("scanningArray"),
    headquartersTravelDurationPpm: Math.max(
      rules.minimumHeadquartersTravelDurationPpm,
      10_000 - headquartersLevel
        * rules.headquartersTravelReductionPpmPerLevel
    ),
    tradeYieldPpm: resourceTradeYieldBasisPoints(tradeRate),
    tradeRate
  };
}

export function quoteResourceTrade(input: {
  tradeCenterLevels: number;
  soldResource: keyof PlanetBaseResources;
  boughtResource: keyof PlanetBaseResources;
  soldAmount: number;
  bargainingMultiplierPpm?: number;
}) {
  if (input.soldResource === input.boughtResource) {
    throw new Error("Resource trade requires different resources");
  }
  if (!Number.isSafeInteger(input.tradeCenterLevels) || input.tradeCenterLevels < 1) {
    throw new RangeError("Resource trade requires a trade center");
  }
  if (!Number.isSafeInteger(input.soldAmount) || input.soldAmount <= 0) {
    throw new RangeError("Sold amount must be a positive integer");
  }
  const tradeRate=resourceTradeRate(input.tradeCenterLevels,input.bargainingMultiplierPpm);
  return {
    boughtAmount: resourceTradeProceeds(input.soldAmount,tradeRate),
    yieldPpm: resourceTradeYieldBasisPoints(tradeRate),
    tradeRate
  };
}

export function isPlanetTechnology(value: string): value is PlanetTechnologyType {
  return (PLANET_TECHNOLOGY_TYPES as readonly string[]).includes(value);
}

export function isBlueprint(value: string): value is BlueprintType {
  return (BLUEPRINT_TYPES as readonly string[]).includes(value);
}

export function isGodstone(value: string): boolean {
  return (GODSTONE_TYPES as readonly string[]).includes(value);
}
