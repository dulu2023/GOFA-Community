import { createHash } from "node:crypto";
import type { FleetCapacityKind } from "@gofa/contracts";
import {
  CARRIER_EXPANSION_SIZE,
  commanderSkillModifiers,
  fleetCapacityAtLevel,
  SHIP_EXPANSION_SIZE,
  type FleetCapacityTrack
} from "@gofa/domain";
import { and, eq, sql } from "drizzle-orm";
import type { Database } from "./db.js";
import type { DatabaseTransaction } from "./fleet-travel.js";
import { readCommanderSkillModifiers } from "./commander-skill-modifiers.js";
import {
  accountFleetCapacityExpansions,
  commanderSeasons,
  fleetShips,
  fleets,
  planetGarrisonShips,
  planets,
  playerSeasonStates,
  players,
  structureFunctionJobs,
  voidNpcPlayers
} from "./schema.js";

type Transaction = Parameters<Parameters<Database["orm"]["transaction"]>[0]>[0];
const QUOTE_VERSION = "fleet-capacity-expansion-1" as const;
const CREDIT_PRICE = 1_999;

export type FleetCapacityUsageTrack = FleetCapacityTrack & {
  owned: number;
  reserved: number;
  committed: number;
  overflow: number;
};

export type AuthoritativeFleetCapacity = {
  ruleVersion: "fleet-capacity-1";
  playerId: string;
  commanderLevel: number;
  carrier: FleetCapacityUsageTrack;
  ship: FleetCapacityUsageTrack;
};

export type FleetCapacityExpansionQuote = {
  kind: FleetCapacityKind;
  quoteVersion: typeof QUOTE_VERSION;
  quoteFingerprint: string;
  creditPrice: number;
  increment: number;
};

export type PurchaseFleetCapacityExpansionInput = {
  playerId: string;
  kind: FleetCapacityKind;
  quoteVersion: string;
  quoteFingerprint: string;
  maxCreditsToSpend: number;
  idempotencyKey: string;
  now?: Date;
};

export class FleetCapacityPersistenceError extends Error {
  constructor(
    readonly code: string,
    readonly details: Record<string, string | number | null> = {}
  ) {
    super(code);
    this.name = "FleetCapacityPersistenceError";
  }
}

function fail(code: string, details: Record<string, string | number | null> = {}): never {
  throw new FleetCapacityPersistenceError(code, details);
}

function fingerprint(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function expansionSize(kind: FleetCapacityKind): number {
  return kind === "carrier" ? CARRIER_EXPANSION_SIZE : SHIP_EXPANSION_SIZE;
}

export function quoteFleetCapacityExpansion(kind: FleetCapacityKind): FleetCapacityExpansionQuote {
  const increment = expansionSize(kind);
  return {
    kind,
    quoteVersion: QUOTE_VERSION,
    quoteFingerprint: fingerprint([QUOTE_VERSION, kind, CREDIT_PRICE, increment]),
    creditPrice: CREDIT_PRICE,
    increment
  };
}

function withUsage(track: FleetCapacityTrack, owned: number, reserved: number): FleetCapacityUsageTrack {
  const committed = owned + reserved;
  return {
    ...track,
    owned,
    reserved,
    committed,
    overflow: Math.max(0, committed - track.total)
  };
}

function usageCount(value: unknown, label: string): number {
  const count = Number(value);
  if (!Number.isSafeInteger(count) || count < 0) {
    throw new Error(`Invalid fleet capacity ${label}: ${String(value)}`);
  }
  return count;
}

async function readFleetCapacity(
  query: Transaction,
  playerId: string
): Promise<AuthoritativeFleetCapacity> {
  const [player] = await query.select({
    id: players.id,
    seasonId: players.commanderSeasonId,
    legacyLevel: players.commanderLevel,
    seasonLevel: playerSeasonStates.commanderLevel
  }).from(players)
    .leftJoin(playerSeasonStates, and(
      eq(playerSeasonStates.playerId, players.id),
      eq(playerSeasonStates.seasonId, players.commanderSeasonId)
    ))
    .where(eq(players.id, playerId));
  if (!player) fail("PLAYER_NOT_FOUND");

  const [expansions, modifiers, usageRows] = await Promise.all([
    query.select({ kind: accountFleetCapacityExpansions.kind })
      .from(accountFleetCapacityExpansions)
      .where(eq(accountFleetCapacityExpansions.playerId, playerId)),
    player.seasonId
      ? readCommanderSkillModifiers(query, playerId, player.seasonId)
      : Promise.resolve(commanderSkillModifiers({})),
    // Ownership can move between a planet garrison and a fleet in one
    // transaction. Keep every owned/reserved counter in one SQL statement so
    // READ COMMITTED cannot observe the asset before neither side, or on both.
    query.execute(sql<{
      carrierOwned: number;
      shipOwned: number;
      carrierReserved: number;
      shipReserved: number;
    }>`
      select
        (select count(*)::integer
          from ${fleets}
          where ${fleets.ownerId} = ${playerId}
            and ${fleets.status} <> 'destroyed') as "carrierOwned",
        (
          (select coalesce(sum(${fleetShips.count}), 0)
            from ${fleetShips}
            inner join ${fleets} on ${fleets.id} = ${fleetShips.fleetId}
            where ${fleets.ownerId} = ${playerId}
              and ${fleets.status} <> 'destroyed')
          +
          (select coalesce(sum(${planetGarrisonShips.count}), 0)
            from ${planetGarrisonShips}
            inner join ${planets} on ${planets.id} = ${planetGarrisonShips.planetId}
            where ${planets.ownerId} = ${playerId})
        )::integer as "shipOwned",
        (select coalesce(sum(${structureFunctionJobs.quantity}), 0)::integer
          from ${structureFunctionJobs}
          where ${structureFunctionJobs.actorId} = ${playerId}
            and ${structureFunctionJobs.kind} = 'buildCarrier'
            and ${structureFunctionJobs.status} in ('scheduled', 'resolving', 'readyToClaim'))
          as "carrierReserved",
        (select coalesce(sum(${structureFunctionJobs.quantity}), 0)::integer
          from ${structureFunctionJobs}
          where ${structureFunctionJobs.actorId} = ${playerId}
            and ${structureFunctionJobs.kind} = 'buildShip'
            and ${structureFunctionJobs.status} in ('scheduled', 'resolving', 'readyToClaim'))
          as "shipReserved"
    `)
  ]);
  const purchasedCarrierExpansions = expansions.filter((row) => row.kind === "carrier").length;
  const purchasedShipExpansions = expansions.filter((row) => row.kind === "ship").length;
  const commanderLevel = player.seasonLevel ?? player.legacyLevel;
  const capacity = fleetCapacityAtLevel({
    commanderLevel,
    supremeCommandLevel: modifiers.carrierCapacityBonus,
    aquadronLevel: modifiers.shipCapacityBonus / SHIP_EXPANSION_SIZE,
    purchasedCarrierExpansions,
    purchasedShipExpansions
  });
  const usage = usageRows[0];
  if (!usage) throw new Error(`Fleet capacity usage query returned no row: ${playerId}`);
  const carrierOwned = usageCount(usage.carrierOwned, "carrier owned count");
  const carrierReserved = usageCount(usage.carrierReserved, "carrier reservation count");
  const shipOwned = usageCount(usage.shipOwned, "ship owned count");
  const shipReserved = usageCount(usage.shipReserved, "ship reservation count");
  return {
    ruleVersion: capacity.ruleVersion,
    playerId,
    commanderLevel,
    carrier: withUsage(capacity.carrier, carrierOwned, carrierReserved),
    ship: withUsage(capacity.ship, shipOwned, shipReserved)
  };
}

export function getFleetCapacity(
  database: Database["orm"],
  playerId: string
): Promise<AuthoritativeFleetCapacity> {
  if (!playerId.trim()) fail("PLAYER_ID_INVALID");
  return readFleetCapacity(database as unknown as Transaction, playerId);
}

export async function lockFleetCapacityForProduction(
  query: DatabaseTransaction,
  playerId: string
): Promise<AuthoritativeFleetCapacity | null> {
  const [npc] = await query.select({ playerId: voidNpcPlayers.playerId })
    .from(voidNpcPlayers).where(eq(voidNpcPlayers.playerId, playerId));
  if (npc) return null;
  const [player] = await query.select({ id: players.id }).from(players)
    .where(eq(players.id, playerId)).for("no key update");
  if (!player) fail("PLAYER_NOT_FOUND");
  return readFleetCapacity(query as unknown as Transaction, playerId);
}

export async function readFleetCapacityForProductionOptions(
  query: DatabaseTransaction,
  playerId: string
): Promise<AuthoritativeFleetCapacity | null> {
  const [npc] = await query.select({ playerId: voidNpcPlayers.playerId })
    .from(voidNpcPlayers).where(eq(voidNpcPlayers.playerId, playerId));
  if (npc) return null;
  return readFleetCapacity(query as unknown as Transaction, playerId);
}

function purchaseFingerprint(input: PurchaseFleetCapacityExpansionInput): string {
  return fingerprint([
    input.kind,
    input.quoteVersion,
    input.quoteFingerprint,
    input.maxCreditsToSpend
  ]);
}

function receipt(row: typeof accountFleetCapacityExpansions.$inferSelect) {
  return {
    id: `${row.playerId}:${row.kind}:${row.ordinal}`,
    kind: row.kind as FleetCapacityKind,
    ordinal: row.ordinal,
    increment: expansionSize(row.kind as FleetCapacityKind),
    creditsSpent: row.creditsSpent,
    acquiredAt: row.acquiredAt.toISOString()
  };
}

export async function purchaseFleetCapacityExpansion(
  database: Database,
  input: PurchaseFleetCapacityExpansionInput
) {
  if (!input.playerId.trim() || !input.idempotencyKey.trim()
    || !Number.isSafeInteger(input.maxCreditsToSpend) || input.maxCreditsToSpend < 0) {
    fail("FLEET_CAPACITY_EXPANSION_INPUT_INVALID");
  }
  const expectedQuote = quoteFleetCapacityExpansion(input.kind);
  const inputFingerprint = purchaseFingerprint(input);
  const acquiredAt = input.now ?? new Date();
  return database.orm.transaction(async (tx) => {
    const [replayed] = await tx.select().from(accountFleetCapacityExpansions).where(and(
      eq(accountFleetCapacityExpansions.playerId, input.playerId),
      eq(accountFleetCapacityExpansions.idempotencyKey, input.idempotencyKey)
    ));
    if (replayed) {
      if (replayed.inputFingerprint !== inputFingerprint) fail("IDEMPOTENCY_CONFLICT");
      return {
        appliedNow: false,
        receipt: receipt(replayed),
        capacity: await readFleetCapacity(tx, input.playerId)
      };
    }
    const [playerHint] = await tx.select({ seasonId: players.commanderSeasonId })
      .from(players).where(eq(players.id, input.playerId));
    if (!playerHint) fail("PLAYER_NOT_FOUND");
    if (!playerHint.seasonId) fail("ACTIVE_PLAYER_SEASON_NOT_FOUND");
    // Season lifecycle stays stable; credits and limits serialize on this player below.
    const [season] = await tx.select({ id: commanderSeasons.id, status: commanderSeasons.status })
      .from(commanderSeasons).where(eq(commanderSeasons.id, playerHint.seasonId)).for("share");
    if (!season || season.status !== "active") fail("ACTIVE_PLAYER_SEASON_NOT_FOUND");
    const [player] = await tx.select({
      id: players.id,
      credits: players.credits,
      seasonId: players.commanderSeasonId
    }).from(players).where(eq(players.id, input.playerId)).for("update");
    if (!player || player.seasonId !== season.id) fail("ACTIVE_PLAYER_SEASON_NOT_FOUND");
    const [previous] = await tx.select().from(accountFleetCapacityExpansions).where(and(
      eq(accountFleetCapacityExpansions.playerId, input.playerId),
      eq(accountFleetCapacityExpansions.idempotencyKey, input.idempotencyKey)
    ));
    if (previous) {
      if (previous.inputFingerprint !== inputFingerprint) fail("IDEMPOTENCY_CONFLICT");
      return {
        appliedNow: false,
        receipt: receipt(previous),
        capacity: await readFleetCapacity(tx, input.playerId)
      };
    }
    if (input.quoteVersion !== expectedQuote.quoteVersion
      || input.quoteFingerprint !== expectedQuote.quoteFingerprint) fail("QUOTE_STALE");
    if (input.maxCreditsToSpend < expectedQuote.creditPrice) fail("MAX_CREDITS_EXCEEDED");
    const capacity = await readFleetCapacity(tx, input.playerId);
    const track = capacity[input.kind];
    if (track.purchasedExpansions >= track.maximumPurchasableExpansions) {
      fail("FLEET_CAPACITY_EXPANSION_LIMIT_REACHED");
    }
    if (player.credits < expectedQuote.creditPrice) fail("CREDITS_INSUFFICIENT");
    const [charged] = await tx.update(players).set({
      credits: sql`${players.credits} - ${expectedQuote.creditPrice}`
    }).where(and(
      eq(players.id, input.playerId),
      sql`${players.credits} >= ${expectedQuote.creditPrice}`
    )).returning({ id: players.id });
    if (!charged) fail("CREDITS_INSUFFICIENT");
    const [created] = await tx.insert(accountFleetCapacityExpansions).values({
      playerId: input.playerId,
      kind: input.kind,
      ordinal: track.purchasedExpansions + 1,
      idempotencyKey: input.idempotencyKey,
      inputFingerprint,
      creditPrice: expectedQuote.creditPrice,
      creditsSpent: expectedQuote.creditPrice,
      acquiredAt
    }).returning();
    if (!created) throw new Error("Fleet capacity expansion was not created");
    return {
      appliedNow: true,
      receipt: receipt(created),
      capacity: await readFleetCapacity(tx, input.playerId)
    };
  });
}
