import type { Fleet } from "@gofa/contracts";
import { sliceStructureFunctionRules } from "@gofa/content/structure-function-rules";
import { spyDroneTonnage } from "./carrier.js";

export function isFreighterModel(model: string): model is "freighterMk1" | "freighterMk2" {
  return model === "freighterMk1" || model === "freighterMk2";
}

export function calculateFreighterCapacity(ships: Readonly<Record<string, number>>): number {
  return (ships.freighterMk1 ?? 0) * sliceStructureFunctionRules.freighterCapacity.freighterMk1
    + (ships.freighterMk2 ?? 0) * sliceStructureFunctionRules.freighterCapacity.freighterMk2;
}

export function calculateCombatShipLoad(ships: Readonly<Record<string, number>>): number {
  return Object.entries(ships).reduce(
    (sum, [model, count]) => sum + (isFreighterModel(model) ? 0 : count),
    0
  );
}

export function fleetEmbarkedLoad(input: Pick<Fleet, "ships" | "troops" | "cargo"> & { spyDrones?: number }): number {
  return input.troops + input.cargo.metal + input.cargo.gas + input.cargo.crystal + spyDroneTonnage(input.spyDrones);
}

export function availableCargoCapacity(
  input: Pick<Fleet, "cargoCapacity" | "troops" | "cargo"> & { spyDrones?: number }
): number {
  return Math.max(
    0,
    input.cargoCapacity - input.troops
      - input.cargo.metal - input.cargo.gas - input.cargo.crystal
      - spyDroneTonnage(input.spyDrones)
  );
}

export function classifyFriendlyTarget(input: {
  actorId: string;
  actorAllianceId: string | null;
  targetOwnerId: string | null;
  targetAllianceId: string | null;
}): "own" | "alliance-member" | "other" {
  if (input.actorId === input.targetOwnerId) return "own";
  if (input.actorAllianceId !== null && input.actorAllianceId === input.targetAllianceId) {
    return "alliance-member";
  }
  return "other";
}
