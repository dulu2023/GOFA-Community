import { createGameEventId } from "./game-events.js";
import { createHash } from "node:crypto";
import {
  CarrierUpgradeResultSchema,
  type CarrierUpgradeRequest,
  type CarrierUpgradeResult
} from "@gofa/contracts";
import { CARRIER_MODELS, carrierRules, type CarrierModel } from "@gofa/content/carrier-rules";
import { getShipDefinition } from "@gofa/content/entity-catalog";
import { carrierHangarCapacity, carrierUpgradeGodstoneCost } from "@gofa/domain";
import { and, eq, inArray, or, sql } from "drizzle-orm";
import type { Database } from "./db.js";
import { lockFleetCommand, type DatabaseTransaction } from "./fleet-travel.js";
import { appendGameEvent, toGameEventEnvelope } from "./game-events.js";
import {
  allianceMembers,
  battleEngagements,
  fleets,
  planets,
  playerGodstones,
  processedCommands
} from "./schema.js";

export type CarrierUpgradeErrorCode =
  | "FLEET_NOT_FOUND"
  | "FLEET_NOT_OWNED"
  | "FLEET_NOT_IDLE"
  | "FLEET_WRONG_LOCATION"
  | "FLEET_DOCKED"
  | "FLEET_IN_SYSTEM_SPACE"
  | "FLEET_AT_ALLIANCE_PLANET"
  | "FLEET_IN_ACTIVE_BATTLE"
  | "CARRIER_LEVEL_STALE"
  | "CARRIER_MAXIMUM_LEVEL"
  | "CARRIER_GODSTONE_COLOR_LOCKED"
  | "CARRIER_MODEL_UNKNOWN"
  | "GODSTONE_INSUFFICIENT"
  | "IDEMPOTENCY_CONFLICT";

export class CarrierUpgradeCommandError extends Error {
  public constructor(
    public readonly statusCode: number,
    public readonly code: CarrierUpgradeErrorCode,
    message = code
  ) {
    super(message);
    this.name = "CarrierUpgradeCommandError";
  }
}

function fail(code: CarrierUpgradeErrorCode, statusCode = 409): never {
  throw new CarrierUpgradeCommandError(statusCode, code);
}

function requestFingerprint(input: {
  fleetId: string;
  request: CarrierUpgradeRequest;
}): string {
  return createHash("sha256").update(JSON.stringify([
    "carrier-upgrade-1",
    input.fleetId,
    input.request.godstoneType,
    input.request.expectedLevel
  ])).digest("hex");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

const carrierModels = new Set<string>(CARRIER_MODELS);

function requireCarrierModel(value: string): CarrierModel {
  if (!carrierModels.has(value)) {
    fail("CARRIER_MODEL_UNKNOWN");
  }
  getShipDefinition(value);
  return value as CarrierModel;
}

async function isSameAlliance(
  tx: DatabaseTransaction,
  actorId: string,
  ownerId: string | null
): Promise<boolean> {
  if (ownerId === null || ownerId === actorId) return false;
  const memberships = await tx.select().from(allianceMembers)
    .where(inArray(allianceMembers.playerId, [actorId, ownerId]));
  const actorAllianceId = memberships.find((row) => row.playerId === actorId)?.allianceId;
  return actorAllianceId !== undefined
    && actorAllianceId === memberships.find((row) => row.playerId === ownerId)?.allianceId;
}

export async function upgradeCarrier(
  database: Database,
  input: {
    actorId: string;
    fleetId: string;
    request: CarrierUpgradeRequest;
    submittedAt: Date;
  }
): Promise<CarrierUpgradeResult> {
  return database.orm.transaction(async (tx) => {
    const fingerprint = requestFingerprint(input);

    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${input.request.idempotencyKey}, 0))`);
    const [processed] = await tx.select().from(processedCommands)
      .where(eq(processedCommands.idempotencyKey, input.request.idempotencyKey)).for("update");
    if (processed) {
      const response = processed.response as unknown;
      const parsed = isRecord(response)
        ? CarrierUpgradeResultSchema.safeParse(response.result)
        : CarrierUpgradeResultSchema.safeParse(undefined);
      if (processed.actorId !== input.actorId
        || processed.responseVersion !== "carrier-upgrade-1"
        || !isRecord(response)
        || response.requestFingerprint !== fingerprint
        || !parsed.success) fail("IDEMPOTENCY_CONFLICT");
      return parsed.data;
    }

    await lockFleetCommand(tx, input.fleetId);
    const [fleet] = await tx.select().from(fleets)
      .where(eq(fleets.id, input.fleetId)).for("update");
    if (!fleet) fail("FLEET_NOT_FOUND", 404);
    if (fleet.ownerId !== input.actorId) fail("FLEET_NOT_OWNED", 403);
    if (fleet.status === "docked") fail("FLEET_DOCKED");
    if (fleet.status !== "idle") fail("FLEET_NOT_IDLE");
    if (fleet.stationedPlanetId === null) fail("FLEET_IN_SYSTEM_SPACE");

    const [activeBattle] = await tx.select({ id: battleEngagements.id })
      .from(battleEngagements)
      .where(and(
        eq(battleEngagements.status, "active"),
        or(
          eq(battleEngagements.attackerFleetId, fleet.id),
          sql`${battleEngagements.defenderFleetIds} @> ${JSON.stringify([fleet.id])}::jsonb`
        )
      ));
    if (activeBattle) fail("FLEET_IN_ACTIVE_BATTLE");

    const [planet] = await tx.select().from(planets)
      .where(eq(planets.id, fleet.stationedPlanetId)).for("no key update");
    if (!planet || planet.systemId !== fleet.systemId) fail("FLEET_WRONG_LOCATION");
    if (await isSameAlliance(tx, input.actorId, planet.ownerId)) {
      fail("FLEET_AT_ALLIANCE_PLANET");
    }
    if (planet.ownerId !== input.actorId) fail("FLEET_WRONG_LOCATION");

    const [godstone] = await tx.select().from(playerGodstones).where(and(
      eq(playerGodstones.playerId, input.actorId),
      eq(playerGodstones.type, input.request.godstoneType)
    )).for("update");

    if (fleet.carrierLevel !== input.request.expectedLevel) fail("CARRIER_LEVEL_STALE");
    if (fleet.carrierLevel >= carrierRules.maximumLevel) fail("CARRIER_MAXIMUM_LEVEL");
    if (fleet.carrierGodstoneType !== null
      && fleet.carrierGodstoneType !== input.request.godstoneType) {
      fail("CARRIER_GODSTONE_COLOR_LOCKED");
    }
    const carrierModel = requireCarrierModel(fleet.carrierModel);
    const carrierLevel = fleet.carrierLevel + 1;
    const cost = carrierUpgradeGodstoneCost(carrierLevel);
    if (!godstone || godstone.count < cost) fail("GODSTONE_INSUFFICIENT");
    const capacity = carrierHangarCapacity(carrierModel, carrierLevel);
    const result = CarrierUpgradeResultSchema.parse({
      version: "carrier-upgrade-1",
      fleetId: fleet.id,
      carrierModel,
      carrierLevel,
      carrierGodstoneType: input.request.godstoneType,
      capacity
    });

    await tx.update(playerGodstones).set({ count: godstone.count - cost }).where(and(
      eq(playerGodstones.playerId, input.actorId),
      eq(playerGodstones.type, input.request.godstoneType)
    ));
    await tx.update(fleets).set({
      carrierLevel,
      carrierGodstoneType: input.request.godstoneType,
      capacity
    }).where(eq(fleets.id, fleet.id));
    await tx.insert(processedCommands).values({
      idempotencyKey: input.request.idempotencyKey,
      actorId: input.actorId,
      responseVersion: "carrier-upgrade-1",
      response: { requestFingerprint: fingerprint, result },
      createdAt: input.submittedAt
    });
    await appendGameEvent(tx, toGameEventEnvelope({
      id: createGameEventId(),
      type: "fleet.changed",
      entityId: fleet.id,
      eventVersion: "fleet-changed-1",
      payload: { fleetId: fleet.id },
      createdAt: input.submittedAt
    }));
    return result;
  }, { isolationLevel: "read committed" });
}
