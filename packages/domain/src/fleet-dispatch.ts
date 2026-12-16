import type { Fleet, FleetComposition } from "@gofa/contracts";
import { calculateCombatShipLoad } from "./fleet-logistics.js";

export type FleetDispatchValidation =
  | { ok: true }
  | { ok: false; message: string };

function assertCount(value: number): void {
  if (!Number.isInteger(value) || value < 0) {
    throw new Error("Composition counts must be non-negative integers");
  }
}

export function calculateLoad(composition: FleetComposition): number {
  const counts = [
    ...Object.values(composition.ships),
    composition.troops,
    composition.cargo.metal,
    composition.cargo.gas,
    composition.cargo.crystal
  ];
  counts.forEach(assertCount);
  return calculateCombatShipLoad(composition.ships);
}

export function validateFleetDispatch(input: {
  fleet: Fleet;
  actorId: string;
  requestedLoad: number;
}): FleetDispatchValidation {
  if (input.fleet.ownerId !== input.actorId) {
    return { ok: false, message: "Fleet is not owned by actor" };
  }
  if (input.fleet.status !== "idle") {
    return { ok: false, message: "Fleet is not idle" };
  }
  if (input.requestedLoad > input.fleet.capacity) {
    return { ok: false, message: "Fleet capacity exceeded" };
  }
  return { ok: true };
}
