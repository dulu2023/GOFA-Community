import { createHash, randomUUID } from "node:crypto";
import { protocolSeason1Rules } from "@gofa/content/protocol-season-rules";
import { planetCapacityAtLevel, quoteMixedPayment, voidRules } from "@gofa/domain";
import { readCommanderSkillModifiers } from "./commander-skill-modifiers.js";
import { and, asc, eq, sql } from "drizzle-orm";
import type { Database } from "./db.js";
import type { DatabaseTransaction } from "./fleet-travel.js";
import {
  accountPermanentExpansionLicenses,
  commanderSeasons,
  expansionLicensePurchaseReceipts,
  planets,
  playerSeasonStates,
  players,
  seasonalExpansionLicenses,
  systems,
  voidNpcPlayers
} from "./schema.js";

type Transaction = Parameters<Parameters<Database["orm"]["transaction"]>[0]>[0];
export type ExpansionLicenseKind = "permanent" | "seasonal";

export type PlanetCapacitySnapshot = ReturnType<typeof planetCapacityAtLevel> & {
  skillBonus: number;
  playerId: string;
  seasonId: string;
  seasonEndsAt: Date;
  commanderLevel: number;
  ownedPlanets: number;
  ownedPermanent: number;
  ownedSeasonal: number;
  nextUnlockLevel: number | null;
  /** The current occupation target does not consume the player's normal planet capacity. */
  targetExemptFromCapacity?: true;
};

export type ExpansionLicenseQuote = {
  kind: ExpansionLicenseKind;
  quoteVersion: string;
  quoteFingerprint: string;
  creditPrice: number;
  credentialPrice: number;
  creditsDue: number;
  credentialsDue: number;
};

export type PurchaseExpansionLicenseInput = {
  playerId: string;
  kind: ExpansionLicenseKind;
  credentialsToUse: number;
  quoteVersion: string;
  quoteFingerprint: string;
  maxCreditsToSpend: number;
  idempotencyKey: string;
  now?: Date;
};

export type ExpansionLicenseReceipt = {
  id: string;
  kind: ExpansionLicenseKind;
  seasonId: string | null;
  ordinal: number;
  creditsSpent: number;
  credentialsSpent: number;
  acquiredAt: string;
};

export type SeasonEconomySnapshot = {
  credits: number;
  credentials: number;
  capacity: PlanetCapacitySnapshot;
};

export type PurchaseExpansionLicenseResult = {
  appliedNow: boolean;
  receipt: ExpansionLicenseReceipt;
  economy: SeasonEconomySnapshot;
};

export class ExpansionLicensePersistenceError extends Error {
  constructor(
    readonly code: string,
    readonly details: Record<string, string | number | null> = {}
  ) {
    super(code);
    this.name = "ExpansionLicensePersistenceError";
  }
}

function fail(code: string, details: Record<string, string | number | null> = {}): never {
  throw new ExpansionLicensePersistenceError(code, details);
}

function fingerprint(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function priceFor(kind: ExpansionLicenseKind) {
  return protocolSeason1Rules.expansionLicensePrices[kind];
}

export function quoteExpansionLicense(
  kind: ExpansionLicenseKind,
  credentialsToUse: number
): ExpansionLicenseQuote {
  const price = priceFor(kind);
  const payment = quoteMixedPayment(price, credentialsToUse);
  const quoteVersion = protocolSeason1Rules.expansionQuoteVersion;
  return {
    kind,
    quoteVersion,
    quoteFingerprint: fingerprint([
      quoteVersion,
      kind,
      price.creditPrice,
      price.credentialPrice
    ]),
    ...price,
    ...payment
  };
}

function nextCapacityMilestone(level: number): number | null {
  return protocolSeason1Rules.planetCapacityMilestones
    .find((milestone) => milestone.minimumLevel > level)?.minimumLevel ?? null;
}

async function readPlanetCapacity(
  query: Transaction,
  playerId: string,
  targetPlanetId?: string
): Promise<PlanetCapacitySnapshot> {
  const [npc]=await query.select({id:voidNpcPlayers.playerId}).from(voidNpcPlayers).where(eq(voidNpcPlayers.playerId,playerId));
  if(npc){
    const [owned]=await query.select({count:sql<number>`count(*)::integer`}).from(planets)
      .innerJoin(systems,eq(systems.id,planets.systemId))
      .where(and(eq(planets.ownerId,playerId),eq(systems.mapRegion,"main")));
    const [target]=targetPlanetId?await query.select({mapRegion:systems.mapRegion}).from(planets)
      .innerJoin(systems,eq(systems.id,planets.systemId)).where(eq(planets.id,targetPlanetId)):[];
    return {...planetCapacityAtLevel(1,0,0),playerId,seasonId:'void-unseasoned',seasonEndsAt:new Date('2100-01-01T00:00:00Z'),
      commanderLevel:20,ownedPlanets:owned?.count??0,ownedPermanent:0,ownedSeasonal:0,skillBonus:0,total:voidRules.maximumOutposts,nextUnlockLevel:null,
      ...(target?.mapRegion==="voidFortress"?{targetExemptFromCapacity:true as const}:{})};
  }
  const [player] = await query.select({
    id: players.id,
    seasonId: players.commanderSeasonId,
    legacyLevel: players.commanderLevel,
    seasonLevel: playerSeasonStates.commanderLevel,
    seasonEndsAt: commanderSeasons.endsAt
  }).from(players)
    .leftJoin(playerSeasonStates, and(
      eq(playerSeasonStates.playerId, players.id),
      eq(playerSeasonStates.seasonId, players.commanderSeasonId)
    ))
    .leftJoin(commanderSeasons, eq(commanderSeasons.id, players.commanderSeasonId))
    .where(eq(players.id, playerId));
  if (!player) fail("PLAYER_NOT_FOUND");
  if (!player.seasonId || !player.seasonEndsAt) fail("ACTIVE_PLAYER_SEASON_NOT_FOUND");

  const [ownedPlanetRow] = await query.select({ count: sql<number>`count(*)::integer` })
    .from(planets).where(eq(planets.ownerId, playerId));
  const [permanentRow] = await query.select({ count: sql<number>`count(*)::integer` })
    .from(accountPermanentExpansionLicenses)
    .where(eq(accountPermanentExpansionLicenses.playerId, playerId));
  const [seasonalRow] = await query.select({ count: sql<number>`count(*)::integer` })
    .from(seasonalExpansionLicenses).where(and(
      eq(seasonalExpansionLicenses.playerId, playerId),
      eq(seasonalExpansionLicenses.seasonId, player.seasonId)
    ));
  const commanderLevel = player.seasonLevel ?? player.legacyLevel;
  const ownedPermanent = permanentRow?.count ?? 0;
  const ownedSeasonal = seasonalRow?.count ?? 0;
  const baseCapacity = planetCapacityAtLevel(commanderLevel, ownedPermanent, ownedSeasonal);
  const skillBonus = (await readCommanderSkillModifiers(query, playerId, player.seasonId)).planetCapacityBonus;
  return {
    playerId,
    seasonId: player.seasonId,
    seasonEndsAt: player.seasonEndsAt,
    commanderLevel,
    ownedPlanets: ownedPlanetRow?.count ?? 0,
    ownedPermanent,
    ownedSeasonal,
    ...baseCapacity,
    skillBonus,
    total: baseCapacity.total + skillBonus,
    nextUnlockLevel: nextCapacityMilestone(commanderLevel)
  };
}

export function getPlanetCapacity(
  database: Database["orm"],
  playerId: string
): Promise<PlanetCapacitySnapshot> {
  if (!playerId.trim()) fail("PLAYER_ID_INVALID");
  return readPlanetCapacity(database as unknown as Transaction, playerId);
}

export function getPlanetCapacityInTransaction(
  query: DatabaseTransaction,
  playerId: string,
  targetPlanetId?: string
): Promise<PlanetCapacitySnapshot> {
  return readPlanetCapacity(query as unknown as Transaction, playerId, targetPlanetId);
}

export async function lockOccupationPlanetCapacity(
  query: DatabaseTransaction,
  attackerId: string,
  targetPlanetId?: string
): Promise<PlanetCapacitySnapshot> {
  await query.select({ id: players.id }).from(players)
    // Capacity changes need writer exclusion, not a key-changing lock that
    // conflicts with concurrent dispatch authorization/FK KEY SHARE locks.
    .where(eq(players.id, attackerId)).for("no key update");
  await query.select({ playerId: playerSeasonStates.playerId }).from(playerSeasonStates)
    .where(eq(playerSeasonStates.playerId, attackerId))
    .orderBy(asc(playerSeasonStates.playerId), asc(playerSeasonStates.seasonId))
    .for("update");
  // The player lock serializes every gain for this attacker. Locking owned planets
  // would invert the planet -> player order used by construction commands.
  return readPlanetCapacity(query as unknown as Transaction, attackerId, targetPlanetId);
}

export async function getSeasonEconomy(
  database: Database["orm"],
  playerId: string
): Promise<SeasonEconomySnapshot> {
  const query = database as unknown as Transaction;
  const [player] = await query.select({
    credits: players.credits,
    credentials: playerSeasonStates.credentialBalance
  }).from(players).leftJoin(playerSeasonStates, and(
    eq(playerSeasonStates.playerId, players.id),
    eq(playerSeasonStates.seasonId, players.commanderSeasonId)
  )).where(eq(players.id, playerId));
  if (!player || player.credentials === null) fail("ACTIVE_PLAYER_SEASON_NOT_FOUND");
  return {
    credits: player.credits,
    credentials: player.credentials,
    capacity: await readPlanetCapacity(query, playerId)
  };
}

function inputFingerprint(input: PurchaseExpansionLicenseInput): string {
  return fingerprint([
    input.kind,
    input.credentialsToUse,
    input.quoteVersion,
    input.quoteFingerprint,
    input.maxCreditsToSpend
  ]);
}

async function replayReceipt(
  query: Transaction,
  playerId: string,
  receipt: typeof expansionLicensePurchaseReceipts.$inferSelect,
  expectedFingerprint: string
): Promise<PurchaseExpansionLicenseResult> {
  if (receipt.inputFingerprint !== expectedFingerprint) fail("IDEMPOTENCY_CONFLICT");
  return {
    appliedNow: false,
    receipt: {
      id: receipt.id,
      kind: receipt.kind as ExpansionLicenseKind,
      seasonId: receipt.seasonId,
      ordinal: receipt.ordinal,
      creditsSpent: receipt.creditsSpent,
      credentialsSpent: receipt.credentialsSpent,
      acquiredAt: receipt.createdAt.toISOString()
    },
    economy: await getSeasonEconomy(query as unknown as Database["orm"], playerId)
  };
}

export async function purchaseExpansionLicense(
  database: Database,
  input: PurchaseExpansionLicenseInput
): Promise<PurchaseExpansionLicenseResult> {
  if (!input.playerId.trim() || !input.idempotencyKey.trim()
    || !Number.isSafeInteger(input.maxCreditsToSpend) || input.maxCreditsToSpend < 0) {
    fail("EXPANSION_LICENSE_INPUT_INVALID");
  }
  const expectedInputFingerprint = inputFingerprint(input);
  return database.orm.transaction(async (tx) => {
    const [existing] = await tx.select().from(expansionLicensePurchaseReceipts).where(and(
      eq(expansionLicensePurchaseReceipts.playerId, input.playerId),
      eq(expansionLicensePurchaseReceipts.idempotencyKey, input.idempotencyKey)
    )).for("update");
    if (existing) return replayReceipt(tx, input.playerId, existing, expectedInputFingerprint);

    const [playerHint] = await tx.select({ seasonId: players.commanderSeasonId })
      .from(players).where(eq(players.id, input.playerId));
    if (!playerHint) fail("PLAYER_NOT_FOUND");
    if (!playerHint.seasonId) fail("ACTIVE_PLAYER_SEASON_NOT_FOUND");
    // Season lifecycle stays stable; independent players may purchase concurrently.
    const [season] = await tx.select().from(commanderSeasons)
      .where(eq(commanderSeasons.id, playerHint.seasonId)).for("share");
    if (!season || season.status !== "active") fail("ACTIVE_PLAYER_SEASON_NOT_FOUND");
    const [player] = await tx.select().from(players)
      .where(eq(players.id, input.playerId)).for("update");
    const [seasonState] = await tx.select().from(playerSeasonStates).where(and(
      eq(playerSeasonStates.playerId, input.playerId),
      eq(playerSeasonStates.seasonId, season.id)
    )).for("update");
    if (!player || !seasonState) fail("ACTIVE_PLAYER_SEASON_NOT_FOUND");

    const permanentRows = await tx.select().from(accountPermanentExpansionLicenses)
      .where(eq(accountPermanentExpansionLicenses.playerId, input.playerId)).for("update");
    const seasonalRows = await tx.select().from(seasonalExpansionLicenses).where(and(
      eq(seasonalExpansionLicenses.playerId, input.playerId),
      eq(seasonalExpansionLicenses.seasonId, season.id)
    )).for("update");

    const quote = quoteExpansionLicense(input.kind, input.credentialsToUse);
    if (input.quoteVersion !== quote.quoteVersion
      || input.quoteFingerprint !== quote.quoteFingerprint
      || quote.creditsDue > input.maxCreditsToSpend) fail("QUOTE_STALE");
    if (seasonState.credentialBalance < quote.credentialsDue) {
      fail("EXPLORATION_CREDENTIALS_INSUFFICIENT", {
        required: quote.credentialsDue,
        available: seasonState.credentialBalance
      });
    }
    if (player.credits < quote.creditsDue) {
      fail("CREDITS_INSUFFICIENT", { required: quote.creditsDue, available: player.credits });
    }

    const now = input.now ?? new Date();
    if (input.kind === "seasonal"
      && now.getTime() >= season.endsAt.getTime()
        - protocolSeason1Rules.seasonalLicenseSalesCloseDays * 24 * 60 * 60_000) {
      fail("SEASONAL_LICENSE_SALES_CLOSED", { seasonEndsAt: season.endsAt.toISOString() });
    }
    const owned = input.kind === "permanent" ? permanentRows.length : seasonalRows.length;
    const maximumOwned = input.kind === "permanent"
      ? protocolSeason1Rules.maximumOwnedPermanentExpansionLicenses
      : protocolSeason1Rules.maximumOwnedSeasonalExpansionLicenses;
    if (owned >= maximumOwned) {
      fail("EXPANSION_LICENSE_LIMIT_REACHED", { maximum: maximumOwned });
    }

    await tx.update(players).set({ credits: player.credits - quote.creditsDue })
      .where(eq(players.id, input.playerId));
    await tx.update(playerSeasonStates).set({
      credentialBalance: seasonState.credentialBalance - quote.credentialsDue,
      stateVersion: seasonState.stateVersion + 1
    }).where(and(
      eq(playerSeasonStates.playerId, input.playerId),
      eq(playerSeasonStates.seasonId, season.id)
    ));

    const receiptId = randomUUID();
    const ordinal = owned + 1;
    const receiptValues: typeof expansionLicensePurchaseReceipts.$inferInsert = {
      id: receiptId,
      playerId: input.playerId,
      idempotencyKey: input.idempotencyKey,
      inputFingerprint: expectedInputFingerprint,
      kind: input.kind,
      seasonId: input.kind === "seasonal" ? season.id : null,
      ordinal,
      quoteVersion: quote.quoteVersion,
      quoteFingerprint: quote.quoteFingerprint,
      creditPrice: quote.creditPrice,
      credentialPrice: quote.credentialPrice,
      creditsSpent: quote.creditsDue,
      credentialsSpent: quote.credentialsDue,
      maxCreditsToSpend: input.maxCreditsToSpend,
      createdAt: now
    };
    const [receipt] = await tx.insert(expansionLicensePurchaseReceipts)
      .values(receiptValues).returning();
    if (input.kind === "permanent") {
      await tx.insert(accountPermanentExpansionLicenses).values({
        playerId: input.playerId,
        ordinal,
        receiptId,
        acquiredAt: now
      });
    } else {
      await tx.insert(seasonalExpansionLicenses).values({
        playerId: input.playerId,
        seasonId: season.id,
        ordinal,
        receiptId,
        acquiredAt: now
      });
    }
    return {
      appliedNow: true,
      receipt: {
        id: receipt!.id,
        kind: input.kind,
        seasonId: receipt!.seasonId,
        ordinal,
        creditsSpent: quote.creditsDue,
        credentialsSpent: quote.credentialsDue,
        acquiredAt: now.toISOString()
      },
      economy: await getSeasonEconomy(tx as unknown as Database["orm"], input.playerId)
    };
  });
}
