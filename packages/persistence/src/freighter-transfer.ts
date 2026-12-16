import type { FreighterTransferRequest } from "@gofa/contracts";
import type { Database } from "./db.js";
import {
  FleetLoadoutCommandError,
  transferFleetLoadoutAsset
} from "./fleet-loadout.js";

export class FleetFreighterCommandError extends Error {
  public constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message = code
  ) {
    super(message);
    this.name = "FleetFreighterCommandError";
  }
}

type TransferResult = {
  model: FreighterTransferRequest["model"];
  hangarCount: number;
  fleetCount: number;
  cargoCapacity: number;
};

const legacyCodeByGenericCode: Readonly<Record<string, string>> = {
  FLEET_NOT_IDLE: "FREIGHTER_FLEET_NOT_IDLE",
  FLEET_IN_SYSTEM_SPACE: "FREIGHTER_FLEET_ORIGIN_CHANGED",
  FLEET_WRONG_LOCATION: "FREIGHTER_FLEET_ORIGIN_CHANGED",
  FLEET_AT_ALLIANCE_PLANET: "FREIGHTER_FLEET_ORIGIN_CHANGED",
  PLANET_SHIP_INSUFFICIENT: "FREIGHTER_HANGAR_UNAVAILABLE",
  FLEET_SHIP_INSUFFICIENT: "FREIGHTER_FLEET_UNAVAILABLE"
};

export async function transferFleetFreighters(
  database: Database,
  input: {
    actorId: string;
    planetId: string;
    fleetId: string;
    request: FreighterTransferRequest;
    submittedAt: Date;
  }
): Promise<TransferResult> {
  try {
    const snapshot = await transferFleetLoadoutAsset(database, {
      actorId: input.actorId,
      fleetId: input.fleetId,
      expectedPlanetId: input.planetId,
      submittedAt: input.submittedAt,
      request: {
        assetKind: "ship",
        model: input.request.model,
        quantity: input.request.quantity,
        direction: input.request.direction,
        expectedStateVersion: input.request.expectedStateVersion,
        idempotencyKey: input.request.idempotencyKey
      }
    });
    return {
      model: input.request.model,
      hangarCount: snapshot.planet?.ships[input.request.model] ?? 0,
      fleetCount: snapshot.fleet.ships[input.request.model] ?? 0,
      cargoCapacity: snapshot.fleet.cargoCapacity
    };
  } catch (cause) {
    if (cause instanceof FleetLoadoutCommandError) {
      throw new FleetFreighterCommandError(
        cause.statusCode,
        legacyCodeByGenericCode[cause.code] ?? cause.code,
        cause.message
      );
    }
    throw cause;
  }
}
