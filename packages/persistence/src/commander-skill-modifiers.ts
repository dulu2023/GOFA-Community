import {
  commanderSkillModifiers,
  type CommanderSkillKey,
  type CommanderSkillModifiers
} from "@gofa/domain";
import { and, eq, gt, lte, sql } from "drizzle-orm";
import type { Database } from "./db.js";
import { commanderSeasons, commanderSkillAllocations } from "./schema.js";

export type CommanderSkillModifierTransaction = Parameters<
  Parameters<Database["orm"]["transaction"]>[0]
>[0];

export type CommanderSkillLevels = Partial<Record<CommanderSkillKey, number>>;

export type CommanderSkillState = {
  levels: CommanderSkillLevels;
  modifiers: CommanderSkillModifiers;
};

export async function readCommanderSkillState(
  tx: CommanderSkillModifierTransaction,
  playerId: string,
  seasonId: string
): Promise<CommanderSkillState> {
  const allocations = await tx.select({
    skillKey: commanderSkillAllocations.skillKey,
    points: commanderSkillAllocations.points
  }).from(commanderSkillAllocations).innerJoin(
    commanderSeasons,
    eq(commanderSeasons.id, commanderSkillAllocations.seasonId)
  ).where(and(
    eq(commanderSkillAllocations.playerId, playerId),
    eq(commanderSkillAllocations.seasonId, seasonId),
    eq(commanderSeasons.status, "active"),
    lte(commanderSeasons.startsAt, sql`clock_timestamp()`),
    gt(commanderSeasons.endsAt, sql`clock_timestamp()`)
  ));
  const levels = Object.fromEntries(allocations.map((allocation) => [
    allocation.skillKey,
    allocation.points
  ])) as CommanderSkillLevels;
  return { levels, modifiers: commanderSkillModifiers(levels) };
}

export async function readCommanderSkillModifiers(
  tx: CommanderSkillModifierTransaction,
  playerId: string,
  seasonId: string
): Promise<CommanderSkillModifiers> {
  return (await readCommanderSkillState(tx, playerId, seasonId)).modifiers;
}
