import {
  BUILDABLE_CARRIER_MODELS,
  STRUCTURE_FUNCTION_ITEM_KEYS,
  sliceStructureFunctionRules,
  structureFunctionItems,
  type StructureFunctionItem
} from "./slice-structure-function-1.js";
import { historicalShipEconomySource } from "./ship-economy-source.js";

const historicalCostByModel = new Map(
  historicalShipEconomySource.map((entry) => [entry.model, entry.historicalUnitCost])
);

export const structureFunctionItemsV2 = Object.fromEntries(
  STRUCTURE_FUNCTION_ITEM_KEYS.map((itemKey) => {
    const definition = structureFunctionItems[itemKey] as StructureFunctionItem;
    const historicalCost = definition.kind === "buildShip" || definition.kind === "buildCarrier"
      ? historicalCostByModel.get(itemKey)
      : undefined;
    return [itemKey, historicalCost
      ? { ...definition, cost: { ...historicalCost } }
      : definition];
  })
) as typeof structureFunctionItems;

export const sliceStructureFunctionV2Rules = {
  ...sliceStructureFunctionRules,
  ruleVersion: "slice-structure-function-2",
  definitions: structureFunctionItemsV2
} as const;

export {
  BUILDABLE_CARRIER_MODELS,
  STRUCTURE_FUNCTION_ITEM_KEYS
};
export type {
  StructureFunctionItem,
  StructureFunctionItemKey,
  StructureFunctionKind
} from "./slice-structure-function-1.js";
