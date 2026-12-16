import { CARRIER_MODELS, type CarrierModel } from "@gofa/content/carrier-rules";
import { FleetSchema, type Fleet } from "@gofa/contracts";
import {
  applyCommanderMultiplier,
  carrierHangarCapacity,
  fleetTonnageCapacity
} from "@gofa/domain";
import { and, asc, eq, gt, isNotNull, isNull, or, sql } from "drizzle-orm";
import { readCommanderSkillModifiers } from "./commander-skill-modifiers.js";
import type { Database } from "./db.js";
import { FleetCommandError } from "./fleet-command-error.js";
import type { DatabaseTransaction } from "./fleet-travel.js";
import { textArrayIncludes } from "./postgres-bulk.js";
import { fleets, fleetShips, players } from "./schema.js";

export type FleetRow = typeof fleets.$inferSelect;

function carrierModel(value: string): CarrierModel {
  const model = CARRIER_MODELS.find((candidate) => candidate === value);
  if (!model) {
    throw new FleetCommandError(409, "CARRIER_MODEL_UNKNOWN", "Carrier model is unknown");
  }
  return model;
}

export function effectiveFleetTonnageCapacity(
  ships: Record<string, number>,
  multiplierPpm: number
): number {
  return applyCommanderMultiplier(fleetTonnageCapacity(ships), multiplierPpm);
}

export async function cargoTonnageMultiplierPpm(
  tx: DatabaseTransaction,
  playerId: string
): Promise<number> {
  const [player] = await tx.select({ commanderSeasonId: players.commanderSeasonId })
    .from(players)
    .where(eq(players.id, playerId));
  if (!player?.commanderSeasonId) return 1_000_000;
  return (await readCommanderSkillModifiers(tx, playerId, player.commanderSeasonId))
    .cargoTonnageMultiplierPpm;
}

export function mapFleet(
  row: FleetRow,
  ships: Record<string, number>,
  cargoTonnageMultiplier = 1_000_000
): Fleet {
  const model = carrierModel(row.carrierModel);
  const destroyed = row.status === "destroyed";
  return FleetSchema.parse({
    id: row.id,
    ownerId: row.ownerId,
    ...(row.name ? { name: row.name } : {}),
    carrierModel: model,
    carrierLevel: row.carrierLevel,
    carrierGodstoneType: row.carrierGodstoneType,
    capacity: destroyed ? 0 : carrierHangarCapacity(model, row.carrierLevel),
    cargoCapacity: destroyed ? 0 : effectiveFleetTonnageCapacity(ships, cargoTonnageMultiplier),
    systemId: row.systemId,
    stationedPlanetId: row.stationedPlanetId,
    status: row.status,
    ships,
    troops: row.troops,
    spyDrones: row.cargoSpyDrones,
    cargo: {
      metal: row.cargoMetal,
      gas: row.cargoGas,
      crystal: row.cargoCrystal
    }
  });
}

export type FleetListCursor = {
  createdAt: Date | null;
  id: string;
};

export type FleetListPage = {
  items: Fleet[];
  nextCursor: FleetListCursor | null;
};

function fleetOwnerStatusFilter(
  actorId: string,
  status?: "idle" | "traveling"
) {
  return status
    ? and(eq(fleets.ownerId, actorId), eq(fleets.status, status))
    : eq(fleets.ownerId, actorId);
}

async function mapFleetRows(
  tx: DatabaseTransaction,
  actorId: string,
  fleetRows: readonly FleetRow[]
): Promise<Fleet[]> {
  if (fleetRows.length === 0) return [];
  const [cargoTonnageMultiplier, shipRows] = await Promise.all([
    cargoTonnageMultiplierPpm(tx, actorId),
    tx.select().from(fleetShips)
      .where(textArrayIncludes(fleetShips.fleetId, fleetRows.map((fleet) => fleet.id)))
  ]);
  const shipsByFleet = Map.groupBy(shipRows, (ship) => ship.fleetId);
  return fleetRows.map((fleet) => mapFleet(
    fleet,
    Object.fromEntries((shipsByFleet.get(fleet.id) ?? []).map((ship) => [ship.shipModel, ship.count])),
    cargoTonnageMultiplier
  ));
}

export async function listPlayerFleets(
  database: Database,
  actorId: string,
  status?: "idle" | "traveling",
  options: { limit?: number } = {}
): Promise<Fleet[]> {
  return database.orm.transaction(async (tx) => {
    const query = tx
      .select()
      .from(fleets)
      .where(fleetOwnerStatusFilter(actorId, status))
      .orderBy(sql`${fleets.createdAt} asc nulls first`, asc(fleets.id));
    const fleetRows = options.limit === undefined
      ? await query
      : await query.limit(options.limit);
    return mapFleetRows(tx, actorId, fleetRows);
  });
}

export async function listPlayerFleetPage(
  database: Database,
  actorId: string,
  status: "idle" | "traveling" | undefined,
  options: { pageSize: number; cursor?: FleetListCursor }
): Promise<FleetListPage> {
  if (!Number.isInteger(options.pageSize) || options.pageSize < 1) {
    throw new RangeError("pageSize must be a positive integer");
  }
  return database.orm.transaction(async (tx) => {
    // JavaScript Date values carry millisecond precision while PostgreSQL
    // timestamps may contain microseconds. Compare and order at the precision
    // represented by the opaque cursor so a boundary row cannot repeat.
    const pageCreatedAt = sql`date_trunc('milliseconds', ${fleets.createdAt})`;
    const cursorCreatedAt = options.cursor?.createdAt?.toISOString();
    const cursorFilter = options.cursor === undefined
      ? undefined
      : options.cursor.createdAt === null
        ? or(
            and(isNull(pageCreatedAt), gt(fleets.id, options.cursor.id)),
            isNotNull(pageCreatedAt)
          )
        : or(
            sql`${pageCreatedAt} > ${cursorCreatedAt}::timestamptz`,
            and(
              sql`${pageCreatedAt} = ${cursorCreatedAt}::timestamptz`,
              gt(fleets.id, options.cursor.id)
            )
          );
    const rows = await tx
      .select()
      .from(fleets)
      .where(cursorFilter
        ? and(fleetOwnerStatusFilter(actorId, status), cursorFilter)
        : fleetOwnerStatusFilter(actorId, status))
      .orderBy(sql`${pageCreatedAt} asc nulls first`, asc(fleets.id))
      .limit(options.pageSize + 1);
    const pageRows = rows.slice(0, options.pageSize);
    const items = await mapFleetRows(tx, actorId, pageRows);
    const last = rows.length > options.pageSize ? pageRows.at(-1) : undefined;
    return {
      items,
      nextCursor: last ? { createdAt: last.createdAt, id: last.id } : null
    };
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}
