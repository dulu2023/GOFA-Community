import type {Fleet} from "@gofa/contracts";

// Economy reads advance stateVersion. Compare the editable fleet itself;
// inventory/capacity checks and the current version remain server-authoritative.
export function loadoutFleetFingerprint(fleet: Fleet): string {
  return JSON.stringify([fleet.id,fleet.ownerId,fleet.stationedPlanetId,fleet.systemId,fleet.status,
    fleet.carrierModel,fleet.carrierLevel,fleet.carrierGodstoneType,fleet.capacity,fleet.cargoCapacity,
    Object.entries(fleet.ships).filter(([,n])=>n>0).sort(([a],[b])=>a.localeCompare(b)),
    fleet.cargo.metal,fleet.cargo.gas,fleet.cargo.crystal,fleet.troops,fleet.spyDrones??0]);
}
