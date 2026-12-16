import {
  COMMANDER_SKILL_KEYS,
  commanderSkillRules,
  type CommanderSkillKey
} from "@gofa/content/commander-skill-rules";

export { COMMANDER_SKILL_KEYS } from "@gofa/content/commander-skill-rules";
export type { CommanderSkillKey } from "@gofa/content/commander-skill-rules";

export type CommanderSkillRuleErrorCode =
  | "UNKNOWN_SKILL"
  | "INVALID_SKILL_LEVEL"
  | "SKILL_LEVEL_CAP"
  | "INVALID_COMMANDER_POINT_BALANCE";

export class CommanderSkillRuleError extends Error {
  constructor(readonly code: CommanderSkillRuleErrorCode) {
    super(code);
    this.name = "CommanderSkillRuleError";
  }
}

export type CommanderSkillQuote = {
  skillKey: CommanderSkillKey;
  currentLevel: number;
  targetLevel: number;
  cost: number;
  required: number;
  available: number;
  missing: number;
  affordable: boolean;
  remainingPoints: number;
};

export type CommanderSkillModifiers = {
  ruleVersion: typeof commanderSkillRules.ruleVersion;
  productionMultiplierPpm: { metal: number; gas: number; crystal: number };
  bargainingMultiplierPpm: number;
  storageMultiplierPpm: number;
  cargoTonnageMultiplierPpm: number;
  constructionDurationMultiplierPpm: number;
  engineeringDurationMultiplierPpm: number;
  maximumTradeYieldBasisPoints: number;
  planetCapacityBonus: number;
  carrierCapacityBonus: number;
  shipCapacityBonus: number;
  travelSpeedMultiplierPpm: number;
};

function isCommanderSkillKey(value: string): value is CommanderSkillKey {
  return (COMMANDER_SKILL_KEYS as readonly string[]).includes(value);
}

function requireSkillKey(value: string): CommanderSkillKey {
  if (!isCommanderSkillKey(value)) throw new CommanderSkillRuleError("UNKNOWN_SKILL");
  return value;
}

function requireSkillLevel(level: number, allowMaximum: boolean): number {
  if (!Number.isInteger(level) || level < 0 || level > commanderSkillRules.maximumLevel) {
    throw new CommanderSkillRuleError("INVALID_SKILL_LEVEL");
  }
  if (!allowMaximum && level === commanderSkillRules.maximumLevel) {
    throw new CommanderSkillRuleError("SKILL_LEVEL_CAP");
  }
  return level;
}

function requireNonNegativeInteger(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${label} must be a non-negative safe integer`);
  }
  return value;
}

function positiveMultiplier(level: number, perLevel: number): number {
  return commanderSkillRules.multiplierDenominator + level * perLevel;
}

function durationMultiplier(level: number, perLevel: number): number {
  return commanderSkillRules.multiplierDenominator - level * perLevel;
}

export function commanderSkillQuote(input: {
  skillKey: string;
  currentLevel: number;
  availablePoints: number;
}): CommanderSkillQuote {
  const skillKey = requireSkillKey(input.skillKey);
  const currentLevel = requireSkillLevel(input.currentLevel, false);
  if (!Number.isSafeInteger(input.availablePoints) || input.availablePoints < 0) {
    throw new CommanderSkillRuleError("INVALID_COMMANDER_POINT_BALANCE");
  }
  const cost = commanderSkillRules.allocationCosts[currentLevel]!;
  const affordable = input.availablePoints >= cost;
  return {
    skillKey,
    currentLevel,
    targetLevel: currentLevel + 1,
    cost,
    required: cost,
    available: input.availablePoints,
    missing: Math.max(0, cost - input.availablePoints),
    affordable,
    remainingPoints: affordable ? input.availablePoints - cost : input.availablePoints
  };
}

export function commanderSkillModifiers(
  levels: Readonly<Partial<Record<CommanderSkillKey, number>>>
): CommanderSkillModifiers {
  for (const [skillKey, level] of Object.entries(levels)) {
    requireSkillKey(skillKey);
    requireSkillLevel(Number(level), true);
  }
  const level = (skillKey: CommanderSkillKey) => levels[skillKey] ?? 0;
  const definitions = commanderSkillRules.definitions;
  return {
    ruleVersion: commanderSkillRules.ruleVersion,
    productionMultiplierPpm: {
      metal: positiveMultiplier(level("metalSpecialist"), definitions.metalSpecialist.multiplierPpmPerLevel),
      gas: positiveMultiplier(level("gasSpecialist"), definitions.gasSpecialist.multiplierPpmPerLevel),
      crystal: positiveMultiplier(level("crystalSpecialist"), definitions.crystalSpecialist.multiplierPpmPerLevel)
    },
    bargainingMultiplierPpm: positiveMultiplier(
      level("bargaining"),
      definitions.bargaining.multiplierPpmPerLevel
    ),
    storageMultiplierPpm: positiveMultiplier(
      level("storageSpecialist"),
      definitions.storageSpecialist.multiplierPpmPerLevel
    ),
    cargoTonnageMultiplierPpm: positiveMultiplier(
      level("smuggler"),
      definitions.smuggler.multiplierPpmPerLevel
    ),
    constructionDurationMultiplierPpm: durationMultiplier(
      level("planetaryConstruction"),
      definitions.planetaryConstruction.reductionPpmPerLevel
    ),
    engineeringDurationMultiplierPpm: durationMultiplier(
      level("engineer"),
      definitions.engineer.reductionPpmPerLevel
    ),
    maximumTradeYieldBasisPoints: commanderSkillRules.maximumTradeYieldBasisPoints,
    planetCapacityBonus: level("governance") * definitions.governance.capacityPerLevel,
    carrierCapacityBonus: level("supremeCommand") * definitions.supremeCommand.capacityPerLevel,
    shipCapacityBonus: level("aquadron") * definitions.aquadron.capacityPerLevel,
    travelSpeedMultiplierPpm: positiveMultiplier(level("cartography"), definitions.cartography.multiplierPpmPerLevel)
  };
}

export function applyCommanderMultiplier(base: number, multiplierPpm: number): number {
  requireNonNegativeInteger(base, "Base value");
  requireNonNegativeInteger(multiplierPpm, "Multiplier PPM");
  return Math.floor(base * multiplierPpm / commanderSkillRules.multiplierDenominator);
}

export function applyTradeYieldBasisPoints(
  baseYieldBasisPoints: number,
  bargainingMultiplierPpm: number
): number {
  requireNonNegativeInteger(baseYieldBasisPoints, "Trade yield basis points");
  requireNonNegativeInteger(bargainingMultiplierPpm, "Bargaining multiplier PPM");
  if (baseYieldBasisPoints > commanderSkillRules.tradeYieldDenominator) {
    throw new RangeError("Trade yield basis points cannot exceed the denominator");
  }
  return Math.min(
    commanderSkillRules.maximumTradeYieldBasisPoints,
    applyCommanderMultiplier(baseYieldBasisPoints, bargainingMultiplierPpm)
  );
}
