import { buildForcedReturnTravelPlan } from "@gofa/domain";
import { eq } from "drizzle-orm";
import { readCommanderSkillModifiers, type CommanderSkillModifierTransaction } from "./commander-skill-modifiers.js";
import { players } from "./schema.js";

export async function readCommanderTravelSpeedMultiplier(tx: CommanderSkillModifierTransaction, playerId: string) {
  const [owner] = await tx.select({seasonId: players.commanderSeasonId}).from(players).where(eq(players.id, playerId));
  return owner?.seasonId
    ? (await readCommanderSkillModifiers(tx, playerId, owner.seasonId)).travelSpeedMultiplierPpm
    : 1_000_000;
}

/** Apply current skills only when creating a new return route. Persisted legs
 * and reversed outbound routes already contain their departure-time speed. */
export async function buildCommanderReturnTravelPlan(
  tx: CommanderSkillModifierTransaction,
  playerId: string,
  input: Parameters<typeof buildForcedReturnTravelPlan>[0],
  cachedTravelSpeedMultiplierPpm?: number
) {
  const plan = buildForcedReturnTravelPlan(input);
  const multiplier = cachedTravelSpeedMultiplierPpm
    ?? await readCommanderTravelSpeedMultiplier(tx, playerId);
  if (multiplier === 1_000_000) return plan;
  const legs = plan.legs.map(leg => ({...leg, durationMs: Math.ceil(leg.durationMs * 1_000_000 / multiplier)}));
  return {...plan, legs, totalDurationMs: legs.reduce((sum, leg) => sum + leg.durationMs, 0)};
}
