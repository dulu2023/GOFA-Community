import type { Fleet } from "@gofa/contracts";
import { effectiveFleetTonnageCapacity, fleetTonnageCapacity, isFreighterModel } from "@gofa/domain";

/** Derive the effective cargo capacity for a draft ship composition. */
export function fleetCargoCapacityForShips(
  fleet: Fleet,
  selectedShips: Readonly<Record<string, number>>,
  cargoTonnageMultiplierPpm?: number
): number {
  const currentTonnageCapacity = fleetTonnageCapacity(fleet.ships);
  const capacityShips = { ...selectedShips };
  for (const [model, count] of Object.entries(fleet.ships)) {
    if (isFreighterModel(model) && capacityShips[model] === undefined) {
      capacityShips[model] = count;
    }
  }
  const selectedTonnageCapacity = fleetTonnageCapacity(capacityShips);
  if (fleet.status === "destroyed") return 0;
  const freightersChanged = (["freighterMk1", "freighterMk2"] as const).some(
    (model) => (capacityShips[model] ?? 0) !== (fleet.ships[model] ?? 0)
  );

  // The snapshot is authoritative until the draft changes a freighter. This
  // preserves explicit server capacity on legacy snapshots whose ship map did
  // not include the transport ship that supplied it.
  if (!freightersChanged && fleet.cargoCapacity > 0) return fleet.cargoCapacity;

  // Batch editors know the player-wide commander multiplier even when this
  // particular carrier did not previously hold a freighter. Use that explicit
  // value instead of losing the smuggler bonus while moving transports between
  // carriers.
  if (cargoTonnageMultiplierPpm !== undefined) {
    return effectiveFleetTonnageCapacity(selectedTonnageCapacity, cargoTonnageMultiplierPpm);
  }

  // New fleets and legacy snapshots with a missing/zero capacity have no
  // usable baseline multiplier, so derive the changed draft from ship rules.
  if (currentTonnageCapacity <= 0 || fleet.cargoCapacity <= 0) {
    return selectedTonnageCapacity;
  }
  return Math.floor(selectedTonnageCapacity * fleet.cargoCapacity / currentTonnageCapacity);
}

export function fleetForComposition(
  fleet: Fleet,
  selectedShips: Readonly<Record<string, number>>
): Fleet {
  return {
    ...fleet,
    ships: { ...selectedShips },
    cargoCapacity: fleetCargoCapacityForShips(fleet, selectedShips)
  };
}
