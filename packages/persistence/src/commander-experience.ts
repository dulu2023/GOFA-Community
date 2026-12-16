import { createHash } from "node:crypto";
import { DEFERRED_COMMANDER_SKILLS } from "@gofa/content/commander-skill-rules";
import {
  CommanderSkillAllocationResultSchema,
  CommanderSkillSnapshotSchema,
  type CommanderExperienceSnapshot,
  type CommanderSkillAllocationResult,
  type CommanderSkillSnapshot
} from "@gofa/contracts";
import {
  COMMANDER_SKILL_KEYS,
  COMMANDER_MAX_LEVEL,
  applyCommanderXp,
  calculateCommanderXpAward,
  commanderSkillModifiers,
  commanderSkillQuote,
  type CommanderSkillKey
} from "@gofa/domain";
import { and, asc, eq, gt, lte, sql } from "drizzle-orm";
import type { Database } from "./db.js";
import {
  accrueLockedPlanetEconomy,
  refreshLockedPlanetEconomyRates
} from "./planet-economy.js";
import {
  commanderSeasonRecords,
  commanderSeasons,
  commanderSkillAllocationReceipts,
  commanderSkillAllocations,
  commanderXpEvents,
  planets,
  players
} from "./schema.js";

type Transaction = Parameters<Parameters<Database["orm"]["transaction"]>[0]>[0];

export type CommanderExperienceAwardFingerprintInput = {
  eventKind: string;
  repeatKey: string;
  baseXp: number;
  bandBaseXp: number;
  eligibleForCatchUp: boolean;
  occurredAt: Date;
  xpRuleVersion: string;
};

export type AwardCommanderExperienceInput = CommanderExperienceAwardFingerprintInput & {
  playerId: string;
  eventId: string;
  replayCompatibility?: readonly CommanderExperienceAwardFingerprintInput[];
};

export type AwardCommanderExperienceResult = {
  appliedNow: boolean;
  displayXpAward: number;
  commander: CommanderExperienceSnapshot;
};

export class CommanderExperiencePersistenceError extends Error {
  readonly required?: number;
  readonly available?: number;
  readonly missing?: number;

  constructor(
    readonly code: string,
    details: { required?: number; available?: number; missing?: number } = {}
  ) {
    super(code);
    this.name = "CommanderExperiencePersistenceError";
    Object.assign(this, details);
  }
}

function fail(
  code: string,
  details: { required?: number; available?: number; missing?: number } = {}
): never {
  throw new CommanderExperiencePersistenceError(code, details);
}

function nonempty(value: string): boolean {
  return value.trim().length > 0;
}

function validateAwardInput(input: AwardCommanderExperienceInput): void {
  if (!nonempty(input.playerId) || !nonempty(input.eventId) || !nonempty(input.eventKind)
    || !nonempty(input.repeatKey) || !nonempty(input.xpRuleVersion)
    || !Number.isInteger(input.baseXp) || input.baseXp < 0
    || !Number.isInteger(input.bandBaseXp) || input.bandBaseXp <= 0
    || typeof input.eligibleForCatchUp !== "boolean"
    || !(input.occurredAt instanceof Date) || !Number.isFinite(input.occurredAt.getTime())) {
    fail("COMMANDER_XP_INPUT_INVALID");
  }
  for (const replay of input.replayCompatibility ?? []) {
    if (!nonempty(replay.eventKind) || !nonempty(replay.repeatKey)
      || !nonempty(replay.xpRuleVersion)
      || !Number.isInteger(replay.baseXp) || replay.baseXp < 0
      || !Number.isInteger(replay.bandBaseXp) || replay.bandBaseXp <= 0
      || typeof replay.eligibleForCatchUp !== "boolean"
      || !(replay.occurredAt instanceof Date) || !Number.isFinite(replay.occurredAt.getTime())) {
      fail("COMMANDER_XP_INPUT_INVALID");
    }
  }
}

function inputFingerprint(input: CommanderExperienceAwardFingerprintInput): string {
  return createHash("sha256").update(JSON.stringify([
    input.eventKind,
    input.repeatKey,
    input.baseXp,
    input.bandBaseXp,
    input.eligibleForCatchUp,
    input.occurredAt.toISOString(),
    input.xpRuleVersion
  ])).digest("hex");
}

function snapshot(
  player: {
    commanderSeasonId: string | null;
    commanderStateVersion: number;
    totalXpUnits: number;
    commanderLevel: number;
    unspentCommanderPoints: number;
  }
): CommanderExperienceSnapshot {
  if (!player.commanderSeasonId) fail("COMMANDER_SEASON_NOT_BOUND");
  return {
    seasonId: player.commanderSeasonId,
    stateVersion: player.commanderStateVersion,
    totalXpUnits: player.totalXpUnits,
    commanderLevel: player.commanderLevel,
    unspentCommanderPoints: player.unspentCommanderPoints
  };
}

const RESOURCE_PRODUCTION_SKILLS = new Set<CommanderSkillKey>([
  "metalSpecialist",
  "gasSpecialist",
  "crystalSpecialist"
]);

const PLANET_ECONOMY_SKILLS = new Set<CommanderSkillKey>([
  ...RESOURCE_PRODUCTION_SKILLS,
  "storageSpecialist"
]);

function isCommanderSkillKey(value: string): value is CommanderSkillKey {
  return (COMMANDER_SKILL_KEYS as readonly string[]).includes(value);
}

function allocationFingerprint(input: AllocateCommanderSkillInput): string {
  return createHash("sha256").update(JSON.stringify([
    input.expectedSeasonId,
    input.expectedStateVersion,
    input.skillKey,
    ...(input.expectedCost===undefined?[]:[input.expectedCost])
  ])).digest("hex");
}

function replayAllocationReceipt(
  receipt: typeof commanderSkillAllocationReceipts.$inferSelect,
  fingerprint: string
): CommanderSkillAllocationResult {
  if (receipt.inputFingerprint !== fingerprint) fail("IDEMPOTENCY_CONFLICT");
  const parsed = CommanderSkillAllocationResultSchema.safeParse(receipt.receipt);
  if (!parsed.success) fail("COMMANDER_SKILL_RECEIPT_INVALID");
  return { ...parsed.data, appliedNow: false };
}

async function findAllocationReceipt(
  query: Transaction,
  playerId: string,
  idempotencyKey: string
) {
  const [receipt] = await query.select().from(commanderSkillAllocationReceipts).where(and(
    eq(commanderSkillAllocationReceipts.playerId, playerId),
    eq(commanderSkillAllocationReceipts.idempotencyKey, idempotencyKey)
  ));
  return receipt;
}

async function readCommanderSkillSnapshot(
  query: Transaction,
  playerId: string
): Promise<CommanderSkillSnapshot> {
  const rows = await query.select({
    commanderSeasonId: players.commanderSeasonId,
    commanderStateVersion: players.commanderStateVersion,
    commanderLevel: players.commanderLevel,
    unspentCommanderPoints: players.unspentCommanderPoints,
    skillKey: commanderSkillAllocations.skillKey,
    skillPoints: commanderSkillAllocations.points
  }).from(players).leftJoin(
    commanderSkillAllocations,
    and(
      eq(commanderSkillAllocations.playerId, players.id),
      eq(commanderSkillAllocations.seasonId, players.commanderSeasonId)
    )
  ).where(eq(players.id, playerId));
  const player = rows[0];
  if (!player) fail("COMMANDER_NOT_FOUND");
  if (!player.commanderSeasonId) fail("COMMANDER_SEASON_NOT_BOUND");
  const levels = Object.fromEntries(COMMANDER_SKILL_KEYS.map((skillKey) => [
    skillKey,
    rows.find((row) => row.skillKey === skillKey)?.skillPoints ?? 0
  ])) as Record<CommanderSkillKey, number>;
  const skills = Object.fromEntries(COMMANDER_SKILL_KEYS.map((skillKey) => {
    const level = levels[skillKey];
    const currentMultiplierPpm = skillMultiplierPpm(skillKey, level);
    return [skillKey, {
      level,
      nextLevelCost: level === 10 ? null : commanderSkillQuote({
        skillKey,
        currentLevel: level,
        availablePoints: player.unspentCommanderPoints
      }).cost,
      currentMultiplierPpm,
      nextMultiplierPpm: level === 10 ? null : skillMultiplierPpm(skillKey, level + 1),
      ...(skillKey === "governance" ? {capacityBonus: level, available: true} : {}),
      ...(skillKey === "supremeCommand" ? {capacityBonus: level, available: true} : {}),
      ...(skillKey === "aquadron" ? {capacityBonus: level * 150, available: true} : {}),
      ...(skillKey === "cartography" ? {available: true} : {}),
      ...(DEFERRED_COMMANDER_SKILLS.includes(skillKey) ? {available: false} : {})
    }];
  }));
  const modifiers = commanderSkillModifiers(levels);
  return CommanderSkillSnapshotSchema.parse({
    version: "commander-skill-snapshot-1",
    ruleVersion: modifiers.ruleVersion,
    seasonId: player.commanderSeasonId,
    stateVersion: player.commanderStateVersion,
    commanderLevel: player.commanderLevel,
    unspentCommanderPoints: player.unspentCommanderPoints,
    nextCommanderPointLevel: player.commanderLevel >= COMMANDER_MAX_LEVEL ? null : player.commanderLevel + 1,
    skills,
    modifiers: {
      productionMultiplierPpm: modifiers.productionMultiplierPpm,
      bargainingMultiplierPpm: modifiers.bargainingMultiplierPpm,
      storageMultiplierPpm: modifiers.storageMultiplierPpm,
      cargoTonnageMultiplierPpm: modifiers.cargoTonnageMultiplierPpm,
      constructionDurationMultiplierPpm: modifiers.constructionDurationMultiplierPpm,
      engineeringDurationMultiplierPpm: modifiers.engineeringDurationMultiplierPpm,
      maximumTradeYieldBasisPoints: modifiers.maximumTradeYieldBasisPoints,
      planetCapacityBonus: modifiers.planetCapacityBonus,
      carrierCapacityBonus: modifiers.carrierCapacityBonus,
      shipCapacityBonus: modifiers.shipCapacityBonus,
      travelSpeedMultiplierPpm: modifiers.travelSpeedMultiplierPpm
    }
  });
}

function skillMultiplierPpm(skillKey: CommanderSkillKey, level: number): number {
  const modifiers = commanderSkillModifiers({ [skillKey]: level });
  switch (skillKey) {
    case "metalSpecialist": return modifiers.productionMultiplierPpm.metal;
    case "gasSpecialist": return modifiers.productionMultiplierPpm.gas;
    case "crystalSpecialist": return modifiers.productionMultiplierPpm.crystal;
    case "bargaining": return modifiers.bargainingMultiplierPpm;
    case "storageSpecialist": return modifiers.storageMultiplierPpm;
    case "smuggler": return modifiers.cargoTonnageMultiplierPpm;
    case "planetaryConstruction": return modifiers.constructionDurationMultiplierPpm;
    case "engineer": return modifiers.engineeringDurationMultiplierPpm;
    case "cartography": return modifiers.travelSpeedMultiplierPpm;
    // Additive/deferred skills have no multiplicative runtime effect.
    case "governance": case "supremeCommand": case "aquadron": case "sharpShooter": return 1_000_000;
  }
}

export function getCommanderSkillSnapshot(
  database: Database["orm"],
  playerId: string
): Promise<CommanderSkillSnapshot> {
  if (!nonempty(playerId)) fail("COMMANDER_SKILL_INPUT_INVALID");
  return readCommanderSkillSnapshot(database as unknown as Transaction, playerId);
}

export type AllocateCommanderSkillInput = {
  playerId: string;
  skillKey: string;
  expectedSeasonId: string;
  expectedStateVersion: number;
  expectedCost?: number;
  idempotencyKey: string;
};

function validateAllocationInput(input: AllocateCommanderSkillInput): asserts input is
  AllocateCommanderSkillInput & { skillKey: CommanderSkillKey } {
  if (!nonempty(input.playerId) || !nonempty(input.expectedSeasonId)
    || input.idempotencyKey.length < 8 || input.idempotencyKey.length > 128
    || !Number.isInteger(input.expectedStateVersion) || input.expectedStateVersion < 0
    || !isCommanderSkillKey(input.skillKey)
    || (input.expectedCost!==undefined&&(!Number.isInteger(input.expectedCost)||input.expectedCost<1||input.expectedCost>10))) {
    fail("COMMANDER_SKILL_INPUT_INVALID");
  }
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error
    && (error as { code?: unknown }).code === "23505";
}

export async function allocateCommanderSkill(
  database: Database,
  input: AllocateCommanderSkillInput
): Promise<CommanderSkillAllocationResult> {
  validateAllocationInput(input);
  const fingerprint = allocationFingerprint(input);
  const query = database.orm as unknown as Transaction;
  const preflight = await findAllocationReceipt(query, input.playerId, input.idempotencyKey);
  if (preflight) return replayAllocationReceipt(preflight, fingerprint);

  try {
    return await database.orm.transaction(async (tx) => {
      const season = await lockActiveSeason(tx);
      const player = await lockCommanderPlayer(tx, input.playerId);
      const secondReceipt = await findAllocationReceipt(tx, input.playerId, input.idempotencyKey);
      if (secondReceipt) return replayAllocationReceipt(secondReceipt, fingerprint);

      if (season.id !== input.expectedSeasonId) fail("COMMANDER_SEASON_NOT_ACTIVE");
      if (player.commanderSeasonId !== season.id) fail("COMMANDER_SEASON_RESET_REQUIRED");
      if (player.commanderStateVersion !== input.expectedStateVersion) {
        fail("COMMANDER_STATE_STALE");
      }
      if (DEFERRED_COMMANDER_SKILLS.includes(input.skillKey)) fail("COMMANDER_SKILL_NOT_AVAILABLE");

      const ownedPlanets = PLANET_ECONOMY_SKILLS.has(input.skillKey)
        ? await tx.select().from(planets)
          .where(eq(planets.ownerId, input.playerId))
          .orderBy(asc(planets.id))
          .for("update")
        : [];
      if (RESOURCE_PRODUCTION_SKILLS.has(input.skillKey)) {
        for (const planet of ownedPlanets) {
          await accrueLockedPlanetEconomy(tx, planet.id, player.awardedAt);
        }
      }

      const [allocation] = await tx.select().from(commanderSkillAllocations).where(and(
        eq(commanderSkillAllocations.playerId, input.playerId),
        eq(commanderSkillAllocations.seasonId, season.id),
        eq(commanderSkillAllocations.skillKey, input.skillKey)
      )).for("update");
      const currentLevel = allocation?.points ?? 0;
      if (currentLevel >= 10) fail("COMMANDER_SKILL_MAXIMUM");
      const quote = commanderSkillQuote({
        skillKey: input.skillKey,
        currentLevel,
        availablePoints: player.unspentCommanderPoints
      });
      // Old clients displayed capped-at-five costs. Never silently charge more
      // than their visible price. Receipt replays above retain the original cost.
      if ((input.expectedCost??Math.min(quote.targetLevel,5))!==quote.cost) fail('COMMANDER_SKILL_PRICE_CHANGED');
      if (!quote.affordable) fail("COMMANDER_POINTS_INSUFFICIENT", {
        required: quote.required,
        available: quote.available,
        missing: quote.missing
      });

      if (allocation) {
        await tx.update(commanderSkillAllocations).set({ points: quote.targetLevel }).where(and(
          eq(commanderSkillAllocations.playerId, input.playerId),
          eq(commanderSkillAllocations.seasonId, season.id),
          eq(commanderSkillAllocations.skillKey, input.skillKey)
        ));
      } else {
        await tx.insert(commanderSkillAllocations).values({
          playerId: input.playerId,
          seasonId: season.id,
          skillKey: input.skillKey,
          points: quote.targetLevel
        });
      }
      const [updatedPlayer] = await tx.update(players).set({
        unspentCommanderPoints: quote.remainingPoints,
        commanderStateVersion: player.commanderStateVersion + 1
      }).where(eq(players.id, input.playerId)).returning();
      if (!updatedPlayer) fail("COMMANDER_NOT_FOUND");

      for (const planet of ownedPlanets) {
        await refreshLockedPlanetEconomyRates(tx, {
          planet,
          ownerId: input.playerId,
          now: player.awardedAt
        });
      }

      const result = CommanderSkillAllocationResultSchema.parse({
        appliedNow: true,
        seasonId: season.id,
        skillKey: input.skillKey,
        targetLevel: quote.targetLevel,
        cost: quote.cost,
        snapshot: await readCommanderSkillSnapshot(tx, input.playerId)
      });
      await tx.insert(commanderSkillAllocationReceipts).values({
        playerId: input.playerId,
        idempotencyKey: input.idempotencyKey,
        inputFingerprint: fingerprint,
        seasonId: season.id,
        skillKey: input.skillKey,
        targetLevel: quote.targetLevel,
        cost: quote.cost,
        resultStateVersion: result.snapshot.stateVersion,
        receipt: result
      });
      return result;
    });
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    const racedReceipt = await findAllocationReceipt(query, input.playerId, input.idempotencyKey);
    if (!racedReceipt) throw error;
    return replayAllocationReceipt(racedReceipt, fingerprint);
  }
}

async function lockActiveSeason(tx: Transaction) {
  const rows = await tx.select().from(commanderSeasons)
    .where(and(
      eq(commanderSeasons.status, "active"),
      lte(commanderSeasons.startsAt, sql`clock_timestamp()`),
      gt(commanderSeasons.endsAt, sql`clock_timestamp()`)
    ))
    // The season is read-only here. Share its lifecycle guard across players;
    // rewards and allocations serialize on each player's row below.
    .for("share");
  if (rows.length !== 1) fail("ACTIVE_COMMANDER_SEASON_NOT_FOUND");
  return rows[0]!;
}

async function lockCommanderPlayer(tx: Transaction, playerId: string) {
  const [player] = await tx.select({
    id: players.id,
    name: players.name,
    nameKey: players.nameKey,
    species: players.species,
    scanLevel: players.scanLevel,
    credits: players.credits,
    experienceProgressPpm: players.experienceProgressPpm,
    totalXpUnits: players.totalXpUnits,
    commanderLevel: players.commanderLevel,
    unspentCommanderPoints: players.unspentCommanderPoints,
    commanderSeasonId: players.commanderSeasonId,
    commanderStateVersion: players.commanderStateVersion,
    recoveryVersion: players.recoveryVersion,
    recoveryAcknowledgedVersion: players.recoveryAcknowledgedVersion,
    createdAt: players.createdAt,
    awardedAt: sql<Date>`clock_timestamp()`.mapWith(commanderSeasons.startsAt)
  }).from(players).where(eq(players.id, playerId)).for("no key update");
  if (!player) fail("COMMANDER_NOT_FOUND");
  return player;
}

export async function prelockCommanderExperience(
  tx: Transaction,
  playerId: string
) {
  if (!nonempty(playerId)) fail("COMMANDER_XP_INPUT_INVALID");
  const season = await lockActiveSeason(tx);
  let player = await lockCommanderPlayer(tx, playerId);
  if (player.awardedAt < season.startsAt || player.awardedAt >= season.endsAt) {
    fail("ACTIVE_COMMANDER_SEASON_OUT_OF_WINDOW");
  }
  if (player.commanderSeasonId === null) {
    const [bound] = await tx.update(players).set({ commanderSeasonId: season.id })
      .where(eq(players.id, player.id)).returning();
    if (!bound) fail("COMMANDER_NOT_FOUND");
    player = { ...bound, awardedAt: player.awardedAt };
  }
  return { season, player };
}

async function archiveAndResetLocked(
  tx: Transaction,
  player: typeof players.$inferSelect,
  seasonId: string,
  archivedAt: Date
): Promise<typeof players.$inferSelect> {
  if (player.commanderSeasonId === seasonId) return player;

  if (player.commanderSeasonId) {
    await tx.insert(commanderSeasonRecords).values({
      playerId: player.id,
      seasonId: player.commanderSeasonId,
      finalLevel: player.commanderLevel,
      finalTotalXpUnits: player.totalXpUnits,
      finalStateVersion: player.commanderStateVersion,
      memorialData: {},
      archivedAt
    }).onConflictDoNothing();
    await tx.delete(commanderSkillAllocations).where(and(
      eq(commanderSkillAllocations.playerId, player.id),
      eq(commanderSkillAllocations.seasonId, player.commanderSeasonId)
    ));
  }

  const [updated] = await tx.update(players).set({
    commanderSeasonId: seasonId,
    commanderStateVersion: player.commanderStateVersion + 1,
    totalXpUnits: 0,
    commanderLevel: 1,
    unspentCommanderPoints: 0
  }).where(eq(players.id, player.id)).returning();
  if (!updated) fail("COMMANDER_NOT_FOUND");
  return updated;
}

export async function awardCommanderExperience(
  tx: Transaction,
  input: AwardCommanderExperienceInput
): Promise<AwardCommanderExperienceResult> {
  validateAwardInput(input);

  const { season, player: lockedPlayer } = await prelockCommanderExperience(tx, input.playerId);

  const xpRuleVersion = input.xpRuleVersion;
  const fingerprint = inputFingerprint(input);
  const [existing] = await tx.select().from(commanderXpEvents).where(and(
    eq(commanderXpEvents.playerId, input.playerId),
    eq(commanderXpEvents.eventId, input.eventId)
  ));
  if (existing) {
    const acceptedFingerprints = new Set([
      fingerprint,
      ...(input.replayCompatibility ?? []).map(inputFingerprint)
    ]);
    if (!acceptedFingerprints.has(existing.inputFingerprint)) fail("IDEMPOTENCY_CONFLICT");
    return {
      appliedNow: false,
      displayXpAward: existing.awardedXp,
      commander: snapshot(lockedPlayer)
    };
  }

  let current = lockedPlayer;
  if (current.commanderSeasonId === null) {
    const [bound] = await tx.update(players).set({ commanderSeasonId: season.id })
      .where(eq(players.id, current.id)).returning();
    if (!bound) fail("COMMANDER_NOT_FOUND");
    current = { ...bound, awardedAt: lockedPlayer.awardedAt };
  } else if (current.commanderSeasonId !== season.id) {
    fail("COMMANDER_SEASON_RESET_REQUIRED");
  }

  const seasonDay = Math.floor(
    (lockedPlayer.awardedAt.getTime() - season.startsAt.getTime()) / (24 * 60 * 60 * 1_000)
  ) + 1;
  // Frozen original mission catalogue rewards must not be changed by the
  // playtest's repeat/catch-up multipliers; the existing level cap still applies.
  const calculatedAward = input.xpRuleVersion === 'scan-mission-catalog-2' ? input.baseXp : input.baseXp === 0 ? 0 : calculateCommanderXpAward({
    event: { kind: input.eventKind, baseXp: input.baseXp },
    consumedBaseXp: 0,
    bandBaseXp: input.bandBaseXp,
    seasonDay,
    playerXp: current.totalXpUnits,
    eligibleForCatchUp: input.eligibleForCatchUp
  });
  const applied = applyCommanderXp(current, calculatedAward);
  const displayXpAward = applied.totalXpUnits - current.totalXpUnits;

  await tx.insert(commanderXpEvents).values({
    playerId: input.playerId,
    seasonId: season.id,
    eventId: input.eventId,
    inputFingerprint: fingerprint,
    xpRuleVersion,
    eventKind: input.eventKind,
    repeatKey: input.repeatKey,
    baseXp: input.baseXp,
    bandBaseXp: input.bandBaseXp,
    eligibleForCatchUp: input.eligibleForCatchUp,
    awardedXp: displayXpAward,
    occurredAt: input.occurredAt,
    awardedAt: lockedPlayer.awardedAt
  });
  const updated = displayXpAward === 0
    ? current
    : (await tx.update(players).set({
      commanderSeasonId: season.id,
      commanderStateVersion: current.commanderStateVersion + 1,
      totalXpUnits: applied.totalXpUnits,
      commanderLevel: applied.commanderLevel,
      unspentCommanderPoints: applied.unspentCommanderPoints
    }).where(eq(players.id, input.playerId)).returning())[0];
  if (!updated) fail("COMMANDER_NOT_FOUND");

  return {
    appliedNow: true,
    displayXpAward,
    commander: snapshot(updated)
  };
}

export async function resetCommanderSeason(
  tx: Transaction,
  input: { playerId: string; seasonId: string }
): Promise<CommanderExperienceSnapshot> {
  if (!nonempty(input.playerId) || !nonempty(input.seasonId)) {
    fail("COMMANDER_SEASON_RESET_INPUT_INVALID");
  }
  const season = await lockActiveSeason(tx);
  if (season.id !== input.seasonId) fail("COMMANDER_SEASON_NOT_ACTIVE");
  const [player] = await tx.select({
    id: players.id,
    name: players.name,
    nameKey: players.nameKey,
    species: players.species,
    scanLevel: players.scanLevel,
    credits: players.credits,
    experienceProgressPpm: players.experienceProgressPpm,
    totalXpUnits: players.totalXpUnits,
    commanderLevel: players.commanderLevel,
    unspentCommanderPoints: players.unspentCommanderPoints,
    commanderSeasonId: players.commanderSeasonId,
    commanderStateVersion: players.commanderStateVersion,
    recoveryVersion: players.recoveryVersion,
    recoveryAcknowledgedVersion: players.recoveryAcknowledgedVersion,
    createdAt: players.createdAt,
    archivedAt: sql<Date>`clock_timestamp()`.mapWith(commanderSeasons.startsAt)
  }).from(players).where(eq(players.id, input.playerId)).for("no key update");
  if (!player) fail("COMMANDER_NOT_FOUND");
  const reset = await archiveAndResetLocked(tx, player, season.id, player.archivedAt);
  return snapshot(reset);
}
