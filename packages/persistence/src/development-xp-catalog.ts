import { seasonXpRules } from "@gofa/content/season-xp-rules";
import {sliceStructureFunctionV5Rules} from '@gofa/content/structure-function-rules-v5';
import type { StructureType } from "@gofa/content/planet-base-rules";
import type {
  BlueprintType,
  PlanetTechnologyType,
  StructureFunctionItemKey,
  StructureFunctionKind
} from "@gofa/content/structure-function-rules";
import type { MothershipModuleType } from "@gofa/content/mothership-rules";

export type FrozenDevelopmentXp = {
  xpRuleVersion: string;
  xpEventKind: string;
  xpRepeatKey: string;
  xpBaseXp: number;
  xpBandBaseXp: number;
  xpEligibleForCatchUp: boolean;
};

type CatalogInput =
  | { family: "structure"; kind: "build" | "upgrade" | "remove"; type: StructureType; targetLevel: number }
  | { family: "function"; kind: StructureFunctionKind; itemKey: StructureFunctionItemKey; quantity: number; targetLevel?: number | null }
  | { family: "mothershipRefit"; moduleType: MothershipModuleType; targetLevel: number }
  | { family: "mothershipBlueprint"; blueprintType: BlueprintType };

function frozen(
  xpEventKind: string,
  xpRepeatKey: string,
  xpBaseXp: number,
  xpEligibleForCatchUp = xpBaseXp > 0
): FrozenDevelopmentXp {
  return {
    xpRuleVersion: seasonXpRules.ruleVersion,
    xpEventKind,
    xpRepeatKey,
    xpBaseXp,
    xpBandBaseXp: xpBaseXp,
    xpEligibleForCatchUp
  };
}

function hasOwnKey<T extends object>(value: T, key: PropertyKey): key is keyof T {
  return Object.prototype.hasOwnProperty.call(value, key);
}

export function freezeDevelopmentXp(input: CatalogInput): FrozenDevelopmentXp {
  if (input.family === "structure") {
    const importance = seasonXpRules.structureImportance[input.type];
    const base = input.kind === "build"
      ? 80 + 30 * input.targetLevel + 10 * importance
      : input.kind === "upgrade"
        ? 100 + 35 * input.targetLevel + 10 * importance
        : 0;
    return frozen(`development.structure.${input.kind}`, `structure:${input.type}`, base);
  }
  if (input.family === "mothershipRefit") {
    return frozen(
      "development.mothership.refit",
      `module:${input.moduleType}`,
      240 + 70 * input.targetLevel
    );
  }
  if (input.family === "mothershipBlueprint") {
    return frozen(
      "development.mothership.blueprint",
      `blueprint:${input.blueprintType}`,
      300 + 80 * seasonXpRules.blueprintTier[input.blueprintType]
    );
  }
  if (input.kind === "quickScan" || input.kind === "deepScan") {
    return frozen("development.scan", `scan:${input.itemKey}`, 0, false);
  }
  if (input.kind === "researchTechnology") {
    const itemKey = input.itemKey as PlanetTechnologyType;
    const targetLevel = input.targetLevel;
    if (!targetLevel) throw new Error("Technology XP requires a target level");
    return frozen(
      "development.technology",
      `technology:${itemKey}`,
      180 + 55 * targetLevel + 20 * seasonXpRules.technologyTier[itemKey]
    );
  }
  if (input.kind === "researchBlueprint") {
    const itemKey = input.itemKey as BlueprintType;
    return frozen(
      "development.blueprint",
      `blueprint:${itemKey}`,
      300 + 80 * seasonXpRules.blueprintTier[itemKey]
    );
  }
  if (input.kind === "certifyBlueprint") {
    return frozen("development.blueprint.certification", `blueprint-certification:${input.itemKey}`, 220);
  }
  if (input.kind === "adaptBlueprint") {
    return frozen("development.blueprint.adaptation", `blueprint-adaptation:${input.itemKey}`, 260);
  }
  if (input.kind === "buildCarrier") {
    if (!hasOwnKey(seasonXpRules.carrierLevel, input.itemKey)) {
      throw new Error(`Carrier XP is missing a carrier level for ${input.itemKey}`);
    }
    const level = seasonXpRules.carrierLevel[input.itemKey];
    return frozen("development.production", `unit:${input.itemKey}`, input.quantity * (120 + 20 * level));
  }
  if(input.kind==='extractGodstone')return frozen('development.relic',`relic:${input.itemKey}`,input.quantity*sliceStructureFunctionV5Rules.relic.baseXp);
  if (!hasOwnKey(seasonXpRules.productionPerUnitXp, input.itemKey)) {
    throw new Error(`Production XP is missing a value for ${input.itemKey}`);
  }
  const perUnit = seasonXpRules.productionPerUnitXp[input.itemKey];
  return frozen("development.production", `unit:${input.itemKey}`, input.quantity * perUnit);
}
