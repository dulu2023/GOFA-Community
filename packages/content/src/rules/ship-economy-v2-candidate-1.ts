import {
  sliceStructureFunctionRules,
  structureFunctionItems
} from "./slice-structure-function-1.js";
import {
  historicalShipEconomySource,
  shipEconomySource,
  type ResourceCost
} from "./ship-economy-source.js";

export type ShipEconomyV2Record = {
  model: string;
  historicalLabel: string;
  historicalUnitCost: ResourceCost;
  runtimeUnitCost: ResourceCost | null;
  status: "mapped" | "future-gap";
  source: typeof shipEconomySource;
};

export type ShipEconomyV2Comparison = ShipEconomyV2Record & {
  delta: ResourceCost | null;
  ratioPpm: ResourceCost | null;
};

export const shipEconomyV2CandidateRules = {
  ruleVersion: "ship-economy-v2-candidate-1",
  runtimeRuleVersion: "slice-structure-function-1",
  source: shipEconomySource
} as const;

function runtimeCostFor(model: string): ResourceCost | null {
  const definition = structureFunctionItems[model as keyof typeof structureFunctionItems];
  if (!definition || (definition.kind !== "buildShip" && definition.kind !== "buildCarrier")) {
    return null;
  }
  return { ...definition.cost };
}

export const shipEconomyV2Candidates = historicalShipEconomySource.map((entry) => {
  const runtimeUnitCost = runtimeCostFor(entry.model);
  return {
    model: entry.model,
    historicalLabel: entry.historicalLabel,
    historicalUnitCost: { ...entry.historicalUnitCost },
    runtimeUnitCost,
    status: runtimeUnitCost ? "mapped" : "future-gap",
    source: shipEconomySource
  } satisfies ShipEconomyV2Record;
}) as readonly ShipEconomyV2Record[];

export function shipEconomyV2CandidateByModel(model: string): ShipEconomyV2Record | undefined {
  return shipEconomyV2Candidates.find((entry) => entry.model === model);
}

export function quoteHistoricalShipBatch(model: string, quantity: number): ResourceCost {
  if (!Number.isInteger(quantity)
    || quantity < 1
    || quantity > sliceStructureFunctionRules.maximumQuantity) {
    throw new RangeError(
      `Historical ship quantity must be between 1 and ${sliceStructureFunctionRules.maximumQuantity}`
    );
  }
  const entry = shipEconomyV2CandidateByModel(model);
  if (!entry) throw new Error(`Unknown historical ship model: ${model}`);
  return {
    metal: entry.historicalUnitCost.metal * quantity,
    gas: entry.historicalUnitCost.gas * quantity,
    crystal: entry.historicalUnitCost.crystal * quantity
  };
}

export function compareShipEconomyCosts(model: string): ShipEconomyV2Comparison | undefined {
  const entry = shipEconomyV2CandidateByModel(model);
  if (!entry) return undefined;
  if (!entry.runtimeUnitCost) {
    return { ...entry, delta: null, ratioPpm: null };
  }
  return {
    ...entry,
    delta: {
      metal: entry.historicalUnitCost.metal - entry.runtimeUnitCost.metal,
      gas: entry.historicalUnitCost.gas - entry.runtimeUnitCost.gas,
      crystal: entry.historicalUnitCost.crystal - entry.runtimeUnitCost.crystal
    },
    ratioPpm: {
      metal: Math.round(entry.historicalUnitCost.metal * 1_000_000 / entry.runtimeUnitCost.metal),
      gas: Math.round(entry.historicalUnitCost.gas * 1_000_000 / entry.runtimeUnitCost.gas),
      crystal: Math.round(entry.historicalUnitCost.crystal * 1_000_000 / entry.runtimeUnitCost.crystal)
    }
  };
}
