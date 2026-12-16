import { z } from "zod";
import { STRUCTURE_TYPES, type ResourceCost } from "./rules/slice-planet-base-1.js";
import type { BuildingDefinition } from "./entity-catalog.js";

const resourceCostSchema = z.object({
  metal: z.number().int().nonnegative(), gas: z.number().int().nonnegative(), crystal: z.number().int().nonnegative()
}).strict();
const buildingSchema = z.object({
  key: z.string().min(1), maxLevel: z.number().int().positive(), queueable: z.boolean(), citadelOnly: z.boolean(), costsByTargetLevel: z.array(resourceCostSchema)
}).strict();

export type BuildingRules = {
  maximumStructureLevel: number;
  baseBuildCost: Readonly<Record<(typeof STRUCTURE_TYPES)[number], ResourceCost>>;
  costsByTargetLevel: Readonly<Record<(typeof STRUCTURE_TYPES)[number], readonly ResourceCost[]>>;
};

export function createBuildingDefinitions(rules: BuildingRules): readonly BuildingDefinition[] {
  return STRUCTURE_TYPES.map((key) => {
    const citadelOnly = key === "citadelRelicCenter";
    const maxLevel = Math.min(rules.maximumStructureLevel, rules.costsByTargetLevel[key].length);
    return buildingSchema.parse({ key, maxLevel, queueable: key !== "headquarters", citadelOnly, costsByTargetLevel: rules.costsByTargetLevel[key].slice(0, maxLevel) });
  });
}
