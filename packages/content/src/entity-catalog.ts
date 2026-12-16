import { z } from "zod";
import { createBuildingDefinitions } from "./entity-catalog-factory.js";
import { sliceBattleRules } from "./rules/slice-battle-1.js";
import { CARRIER_MODELS } from "./rules/slice-carrier-2.js";
import { slicePlanetBaseRules, STRUCTURE_TYPES } from "./rules/slice-planet-base-1.js";
import { slicePlanetBaseV2Rules } from "./rules/slice-planet-base-2.js";
import { slicePlanetBaseV5Rules } from "./rules/slice-planet-base-5.js";
import { sliceStructureFunctionRules } from "./rules/slice-structure-function-1.js";

export type EntityCatalogVersion = "entity-catalog-1";

export type BuildingDefinition = {
  key: string;
  maxLevel: number;
  queueable: boolean;
  citadelOnly: boolean;
  costsByTargetLevel: readonly { metal: number; gas: number; crystal: number }[];
};

export type ShipDefinition = {
  model: string;
  role: "fighter" | "bomber" | "interceptor" | "freighter" | "carrier";
  carrierModel: string;
  attack: number;
  hp: number;
  shield: number;
  cargoCapacity: number;
  blueprintKey: string;
};

export const entityCatalogVersion: EntityCatalogVersion = "entity-catalog-1";

const shipSchema = z.object({
  model: z.string().min(1),
  role: z.enum(["fighter", "bomber", "interceptor", "freighter", "carrier"]),
  carrierModel: z.string().min(1),
  attack: z.number().int().nonnegative(),
  hp: z.number().int().positive(),
  shield: z.number().int().nonnegative(),
  cargoCapacity: z.number().int().nonnegative(),
  blueprintKey: z.string()
}).strict();

const buildingDefinitions = createBuildingDefinitions({
  maximumStructureLevel: slicePlanetBaseRules.maximumStructureLevel,
  baseBuildCost: slicePlanetBaseRules.baseBuildCost,
  costsByTargetLevel: Object.fromEntries(STRUCTURE_TYPES.map((key) => [key, Array.from({ length: key === "citadelRelicCenter" ? 1 : slicePlanetBaseRules.maximumStructureLevel }, (_, index) => {
    const multiplier = slicePlanetBaseRules.levelCostPpm[index]! / 10_000;
    const base = slicePlanetBaseRules.baseBuildCost[key];
    return { metal: Math.ceil(base.metal * multiplier), gas: Math.ceil(base.gas * multiplier), crystal: Math.ceil(base.crystal * multiplier) };
  })])) as unknown as typeof slicePlanetBaseV2Rules.costsByTargetLevel
});
const buildingDefinitionsV2 = createBuildingDefinitions(slicePlanetBaseV2Rules);
const buildingDefinitionsV5 = createBuildingDefinitions(slicePlanetBaseV5Rules);

const shipModels = [
  "fighter", "bomber", "interceptor", "freighterMk1", "freighterMk2",
  "fighterMk2", "bomberMk2", "interceptorMk2",
  "fighterMk3", "bomberMk3", "interceptorMk3",
  ...CARRIER_MODELS
] as const;
const carrierModels = new Set<string>(CARRIER_MODELS);
function shipRole(model: string): ShipDefinition["role"] {
  if (carrierModels.has(model)) return "carrier";
  if (model.startsWith("fighter")) return "fighter";
  if (model.startsWith("bomber")) return "bomber";
  if (model.startsWith("interceptor")) return "interceptor";
  return "freighter";
}
const shipDefinitions: readonly ShipDefinition[] = shipModels.map((model) => {
  const item = sliceStructureFunctionRules.definitions[model as keyof typeof sliceStructureFunctionRules.definitions];
  const attack = model in sliceBattleRules.shipPower
    ? sliceBattleRules.shipPower[model as keyof typeof sliceBattleRules.shipPower]
    : 0;
  return shipSchema.parse({
    model,
    role: shipRole(model),
    carrierModel: carrierModels.has(model) ? model : "carrierMk1",
    attack,
    hp: 100,
    shield: 0,
    cargoCapacity: item && "freighterCapacity" in item ? item.freighterCapacity ?? 0 : 0,
    blueprintKey: item && "blueprint" in item ? item.blueprint ?? "" : ""
  });
});

if (new Set(buildingDefinitions.map(({ key }) => key)).size !== buildingDefinitions.length
  || new Set(shipDefinitions.map(({ model }) => model)).size !== shipDefinitions.length) {
  throw new Error("Entity catalog contains duplicate keys");
}
if (buildingDefinitions.filter(({ citadelOnly }) => citadelOnly).some(({ key }) => key !== "citadelRelicCenter")) {
  throw new Error("Only citadelRelicCenter may be citadel-only");
}

const buildings = new Map(buildingDefinitions.map((definition) => [definition.key, definition]));
const buildingsV2 = new Map(buildingDefinitionsV2.map((definition) => [definition.key, definition]));
const buildingsV5 = new Map(buildingDefinitionsV5.map((definition) => [definition.key, definition]));
const ships = new Map(shipDefinitions.map((definition) => [definition.model, definition]));

export function getBuildingDefinition(key: string): BuildingDefinition {
  const definition = buildings.get(key);
  if (!definition) throw new Error(`Unknown building definition: ${key}`);
  return definition;
}

export function getBuildingDefinitionV2(key: string): BuildingDefinition {
  const definition = buildingsV2.get(key);
  if (!definition) throw new Error(`Unknown building definition: ${key}`);
  return definition;
}

/** Current definitions; historical catalog accessors retain their original caps. */
export function getBuildingDefinitionV5(key: string): BuildingDefinition {
  const definition = buildingsV5.get(key);
  if (!definition) throw new Error(`Unknown building definition: ${key}`);
  return definition;
}

export function getShipDefinition(model: string): ShipDefinition {
  const definition = ships.get(model);
  if (!definition) throw new Error(`Unknown ship definition: ${model}`);
  return definition;
}
