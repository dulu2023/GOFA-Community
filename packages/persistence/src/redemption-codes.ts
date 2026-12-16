import { and, eq, sql } from "drizzle-orm";
import type { Database } from "./db.js";
import { players, redemptionCodeClaims } from "./schema.js";

type RedemptionReward = Readonly<{ credits: number; availableFrom?: string; expiresAt?: string }>;

const REDEMPTION_REWARDS: Readonly<Record<string, RedemptionReward>> = Object.freeze(Object.create(null));

export class RedemptionCodeError extends Error {
  constructor(readonly code: "REDEMPTION_CODE_INVALID" | "PLAYER_NOT_FOUND") {
    super(code);
    this.name = "RedemptionCodeError";
  }
}

export async function redeemCode(
  database: Database,
  input: { playerId: string; code: string; now?: Date }
): Promise<{ code: string; appliedNow: boolean; rewardCredits: number; credits: number }> {
  const code = input.code.trim();
  const now = input.now ?? new Date();
  const reward = REDEMPTION_REWARDS[code];
  if (!reward
    || (reward.availableFrom !== undefined && now < new Date(reward.availableFrom))
    || (reward.expiresAt !== undefined && now >= new Date(reward.expiresAt))) {
    throw new RedemptionCodeError("REDEMPTION_CODE_INVALID");
  }
  const rewardCredits = reward.credits;

  return database.orm.transaction(async (tx) => {
    const [player] = await tx.select({ credits: players.credits })
      .from(players)
      .where(eq(players.id, input.playerId))
      .for("update");
    if (!player) throw new RedemptionCodeError("PLAYER_NOT_FOUND");

    const [existing] = await tx.select({ rewardCredits: redemptionCodeClaims.rewardCredits })
      .from(redemptionCodeClaims)
      .where(and(
        eq(redemptionCodeClaims.playerId, input.playerId),
        eq(redemptionCodeClaims.code, code)
      ));
    if (existing) {
      return {
        code,
        appliedNow: false,
        rewardCredits: existing.rewardCredits,
        credits: player.credits
      };
    }

    await tx.insert(redemptionCodeClaims).values({
      playerId: input.playerId,
      code,
      rewardCredits,
      redeemedAt: now
    });
    const [updated] = await tx.update(players)
      .set({ credits: sql`${players.credits} + ${rewardCredits}` })
      .where(eq(players.id, input.playerId))
      .returning({ credits: players.credits });
    if (!updated) throw new RedemptionCodeError("PLAYER_NOT_FOUND");
    return { code, appliedNow: true, rewardCredits, credits: updated.credits };
  });
}
