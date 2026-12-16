import { inArray, sql } from 'drizzle-orm';
import type { Database } from './db.js';
import { playerVoidCrystals, voidBattleRewardReceipts, voidNpcPlayers } from './schema.js';
import { appendGameEvent, toGameEventEnvelope } from './game-events.js';

type Transaction = Parameters<Parameters<Database['orm']['transaction']>[0]>[0];

/** The input is actual combat fire attribution, never XP/effectiveOutput weights. */
export function calculateVoidCrystalAwards(
  combatKillsByOwner: Record<string, Record<string, number>>,
  npcIds: ReadonlySet<string>,
  winningPlayerIds: ReadonlySet<string> = new Set()
): Array<{ playerId: string; combatKills: number; crystals: number }> {
  return Object.entries(combatKillsByOwner).filter(([playerId]) => !npcIds.has(playerId))
    .map(([playerId, targets]) => {
      let combatKills = 0;
      for (const [targetId, kills] of Object.entries(targets)) {
        if (!Number.isSafeInteger(kills) || kills < 0) throw new Error('Invalid Void combat kill attribution');
        if (npcIds.has(targetId)) combatKills += kills;
      }
      if (!Number.isSafeInteger(combatKills) || combatKills > 2_147_483_647) throw new Error('Void combat kill count overflow');
      const threshold = winningPlayerIds.has(playerId) ? 1000 : 2000;
      return { playerId, combatKills, crystals: Math.floor(combatKills / threshold) };
    }).filter(award => award.combatKills > 0).sort((a, b) => a.playerId.localeCompare(b.playerId));
}

/** Called in the SAME transaction as the ship-phase casualty commit. A later
 * ground phase, defeat or shield interruption cannot discard an earned reward. */
export async function awardVoidCombatCrystals(tx: Transaction, input: {
  engagementId: string;
  combatKillsByOwner: Record<string, Record<string, number>>;
  winningPlayerIds?: ReadonlySet<string>;
  now: Date;
}) {
  const ids = [...new Set([...Object.keys(input.combatKillsByOwner), ...Object.values(input.combatKillsByOwner).flatMap(Object.keys)])];
  if (ids.length === 0) return [];
  const npcs = await tx.select({ playerId: voidNpcPlayers.playerId }).from(voidNpcPlayers).where(inArray(voidNpcPlayers.playerId, ids));
  const awards = calculateVoidCrystalAwards(input.combatKillsByOwner, new Set(npcs.map(npc => npc.playerId)), input.winningPlayerIds);
  for (const award of awards) {
    const [receipt] = await tx.insert(voidBattleRewardReceipts).values({ ...award, engagementId: input.engagementId, awardedAt: input.now })
      .onConflictDoNothing().returning({ playerId: voidBattleRewardReceipts.playerId });
    if (!receipt || award.crystals === 0) continue;
    await tx.insert(playerVoidCrystals).values({ playerId: award.playerId, count: award.crystals, updatedAt: input.now })
      .onConflictDoUpdate({ target: playerVoidCrystals.playerId, set: {
        count: sql`${playerVoidCrystals.count} + ${award.crystals}`, updatedAt: input.now
      } });
    await appendGameEvent(tx, toGameEventEnvelope({
      id: `void-crystals:${input.engagementId}:${award.playerId}`, type: 'mothership.changed', entityId: award.playerId,
      eventVersion: 'mothership-changed-1', payload: { ownerId: award.playerId, voidCrystalsAwarded: award.crystals }, createdAt: input.now
    }));
  }
  return awards;
}
