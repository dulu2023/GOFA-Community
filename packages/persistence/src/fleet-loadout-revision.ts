import { createHash } from "node:crypto";

type RevisionFleet = {
  id: string;
  ownerId: string;
  carrierModel: string;
  carrierLevel: number;
  carrierGodstoneType: string | null;
  systemId: string | null;
  stationedPlanetId: string | null;
  status: string;
  troops: number;
  cargoSpyDrones: number;
  cargoMetal: number;
  cargoGas: number;
  cargoCrystal: number;
};

type RevisionSnapshotFleet = {
  id: string;
  ownerId: string;
  carrierModel: string;
  carrierLevel: number;
  carrierGodstoneType?: string | null;
  systemId: string | null;
  stationedPlanetId: string | null;
  status: string;
  troops: number;
  spyDrones?: number;
  cargo: { metal: number; gas: number; crystal: number };
  ships: Record<string, number>;
};

function digest(values: readonly unknown[]): string {
  return createHash("sha256").update(JSON.stringify(values)).digest("hex");
}

export function fleetLoadoutRevision(
  fleet: RevisionFleet,
  fleetShipRows: readonly { shipModel: string; count: number }[]
): string {
  return digest([
    "fleet-loadout-revision-1",
    fleet.id,
    fleet.ownerId,
    fleet.carrierModel,
    fleet.carrierLevel,
    fleet.carrierGodstoneType,
    fleet.systemId,
    fleet.stationedPlanetId,
    fleet.status,
    fleet.troops,
    fleet.cargoSpyDrones,
    fleet.cargoMetal,
    fleet.cargoGas,
    fleet.cargoCrystal,
    [...fleetShipRows]
      .filter((row) => row.count > 0)
      .sort((left, right) => left.shipModel.localeCompare(right.shipModel))
      .map((row) => [row.shipModel, row.count])
  ]);
}

export function fleetLoadoutRevisionForSnapshotFleet(fleet: RevisionSnapshotFleet): string {
  return digest([
    "fleet-loadout-revision-1",
    fleet.id,
    fleet.ownerId,
    fleet.carrierModel,
    fleet.carrierLevel,
    fleet.carrierGodstoneType ?? null,
    fleet.systemId,
    fleet.stationedPlanetId,
    fleet.status,
    fleet.troops,
    fleet.spyDrones ?? 0,
    fleet.cargo.metal,
    fleet.cargo.gas,
    fleet.cargo.crystal,
    Object.entries(fleet.ships)
      .filter(([, count]) => count > 0)
      .sort(([left], [right]) => left.localeCompare(right))
  ]);
}
