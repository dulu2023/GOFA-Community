import {
  CarrierUpgradeCommandError,
  applyFleetLoadoutBatch,
  applyFleetLoadoutMultiBatch,
  createFleetDispatchBatch,
  createFleetOrder,
  deleteFleetGroup,
  retireFleet,
  FleetCommandError,
  FleetLoadoutCommandError,
  FleetLoadoutMultiCommandError,
  listFleetGroups,
  listPlayerFleetPage,
  listPlayerFleets,
  listFleetDispatchCandidates,
  previewFleetTravel,
  readFleetLoadout,
  readFleetLoadouts,
  fleetLoadoutRevisionForSnapshot,
  recallFleetOrder,
  recallFleetDispatchBatch,
  findFleetDispatchBatchForOrder,
  saveFleetGroup,
  setFleetGroupMembership,
  setFleetGroupMemberships,
  transferFleetLoadoutAsset,
  setFleetAvoidCombat,
  readPlayerFleetAvoidance,
  upgradeCarrier,
  type Database
} from "@gofa/persistence";

export {
  retireFleet,
  CarrierUpgradeCommandError,
  applyFleetLoadoutBatch,
  applyFleetLoadoutMultiBatch,
  createFleetDispatchBatch,
  createFleetOrder,
  deleteFleetGroup,
  FleetCommandError,
  FleetLoadoutCommandError,
  FleetLoadoutMultiCommandError,
  listFleetGroups,
  previewFleetTravel,
  readFleetLoadout,
  readFleetLoadouts,
  fleetLoadoutRevisionForSnapshot,
  recallFleetOrder,
  recallFleetDispatchBatch,
  findFleetDispatchBatchForOrder,
  saveFleetGroup,
  setFleetGroupMembership,
  setFleetGroupMemberships,
  transferFleetLoadoutAsset,
  setFleetAvoidCombat,
  readPlayerFleetAvoidance,
  upgradeCarrier
};
export type { Database };

export function readPlayerFleets(
  db: Database,
  input: { playerId: string; status?: "idle" | "traveling"; limit?: number }
) {
  return listPlayerFleets(db, input.playerId, input.status, { limit: input.limit });
}

export function readPlayerFleetPage(
  db: Database,
  input: {
    playerId: string;
    status?: "idle" | "traveling";
    pageSize: number;
    cursor?: { createdAt: Date | null; id: string };
  }
) {
  return listPlayerFleetPage(db, input.playerId, input.status, {
    pageSize: input.pageSize,
    cursor: input.cursor
  });
}

export function readFleetDispatchCandidates(
  db: Database,
  input: { playerId: string; targetPlanetId: string; kind: "attack" | "transfer" | "station" | "transport" }
) {
  return listFleetDispatchCandidates(db, {
    actorId: input.playerId,
    targetPlanetId: input.targetPlanetId,
    kind: input.kind
  });
}

// Compatibility exports for routes that have not migrated to the read* names yet.
export { listPlayerFleets, listFleetDispatchCandidates };
